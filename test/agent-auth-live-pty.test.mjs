import "./seat-env.mjs"; // 最初のimportに置く（ADR 0121）
// Live-PTY agent_auth: additive `terminal`, action:"input", AU-02a/b/c redaction and version floor, TTL sweep, relogin_safety.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "alp-"));
process.env.TMPDIR = root;
process.env.XDG_RUNTIME_DIR = root;
process.env.HOME = root;
const core = await import("../dist/core.js");
const { agentsDir } = await import("../dist/agent-shared.js");
const { tmuxCommand } = await import("../dist/tmux-runtime.js");
const { createAitermServer } = await import("../dist/index.js");
const sessions = [];
after(() => { for (const name of sessions) { try { core.closeSession(name); } catch { /* gone */ } } fs.rmSync(root, { recursive: true, force: true }); });
const posixPty = { skip: process.platform === "win32" || spawnSync("tmux", ["-V"]).status !== 0 ? "POSIXの偽CLI・tmuxで検証する" : false };

/** A fake cursor-agent: login prints a prompt and reads one line; "good" logs in, anything else prints an error and exits 3. */
function cursor() {
  const home = fs.mkdtempSync(path.join(root, "cursor-"));
  const state = path.join(home, "state");
  const bin = path.join(home, "cursor-agent");
  fs.writeFileSync(bin, `#!/bin/bash
if [ "$1" = status ]; then
  if [ -f ${JSON.stringify(state)} ]; then echo "Logged in as x@example.com"; exit 0; fi
  echo "Not logged in"; exit 1
fi
printf 'Paste the code: '
IFS= read -r code || exit 1
if [ "$code" = good ]; then touch ${JSON.stringify(state)}; exit 0; fi
printf '\\nerror: bad code\\n'
exit 3
`, { mode: 0o755 });
  process.env.CURSOR_AGENT_BIN = bin;
  return { home, state };
}
const start = async f => { const out = await core.authenticateAgent("cursor", { action: "start", cwd: f.home }); sessions.push(out.session_id); return out; };
const input = (id, o) => core.authenticateAgent("cursor", { action: "input", session_id: id, ...o });
const code = c => error => error.reason_code === c || String(error.message).startsWith(c);

test("live PTY: start shows the real screen, input (text+submit, key) needs no prompt gate, a failed exit keeps the CLI's own error on screen", posixPty, async () => {
  const f = cursor();
  const first = await start(f);
  assert.equal(first.status, "waiting");
  const t = first.terminal;
  assert.match(t.screen, /Paste the code:/);
  assert.deepEqual([t.cols, t.rows, t.alive, t.redacted], [120, 40, true, false]);
  assert.ok(t.seq >= 1);
  assert.ok(t.screen.split("\n").every(line => line === line.trimEnd()), "right margin trimmed");
  const typed = await input(first.session_id, { text: "wrong" });
  assert.match(typed.terminal.screen, /Paste the code: wrong/);
  assert.ok(typed.terminal.seq > t.seq, "seq follows screen changes");
  assert.equal(typed.status, "waiting");
  const same = await core.authenticateAgent("cursor", { action: "status", session_id: first.session_id });
  assert.equal(same.terminal.seq, typed.terminal.seq, "an unchanged screen keeps its seq");
  const failed = await input(first.session_id, { key: "Enter" });
  assert.equal(failed.status, "failed");
  assert.equal(failed.terminal.alive, false);
  assert.match(failed.terminal.screen, /error: bad code/);
  // a second login completes with text + submit
  const second = await start(f);
  const done = await input(second.session_id, { text: "good", submit: true });
  assert.equal(done.status, "authenticated");
  assert.equal(fs.existsSync(f.state), true);
});

test("AU-02a/b: a wrapped Anthropic key and an echoed long input are redacted, bad input is refused before the pane is touched, the paste buffer is gone", posixPty, async () => {
  const f = cursor();
  const s = await start(f);
  const key = "sk-ant-oat01-" + "A".repeat(200); // wider than the 120-column pane: the terminal wraps it
  const wrapped = await input(s.session_id, { text: key });
  assert.equal(wrapped.terminal.redacted, true);
  assert.match(wrapped.terminal.screen, /\[REDACTED_TOKEN\]/);
  assert.ok(!wrapped.terminal.screen.includes("AAAAAAAAAA"), "no fragment of the wrapped key survives");
  const echoed = await input(s.session_id, { text: "zzTopSecretValue99" });
  assert.ok(!echoed.terminal.screen.includes("zzTopSecretValue99"));
  assert.ok(!echoed.terminal.screen.includes("TopSecret"));
  const short = await input(s.session_id, { text: "ab" });
  assert.match(short.terminal.screen, /ab/, "a short input is not a secret");
  const before = short.terminal.seq;
  for (const bad of [{ text: "a\u0001b" }, { text: "a\nb" }, { text: "" }, { text: "x".repeat(8193) }, { text: "x", key: "Enter" }, {}, { key: "F5" }, { key: "Enter", submit: true }])
    await assert.rejects(input(s.session_id, bad), code("AGENT_AUTH_INPUT_INVALID"), JSON.stringify(bad).slice(0, 40));
  await assert.rejects(core.authenticateAgent("cursor", { action: "input", session_id: "nope", text: "x" }), code("AGENT_AUTH_SESSION_NOT_FOUND"));
  assert.equal((await core.authenticateAgent("cursor", { action: "status", session_id: s.session_id })).terminal.seq, before, "refused input did not touch the pane");
  assert.ok(!/auth-/.test(tmuxCommand(false, "list-buffers").stdout), "no paste buffer is left");
  const max = await input(s.session_id, { text: "y".repeat(8192) });
  assert.equal(max.status, "waiting");
  // the echoed set is memory only
  const files = fs.readdirSync(agentsDir()).filter(name => name.startsWith(s.session_id));
  for (const name of files) assert.ok(!fs.readFileSync(path.join(agentsDir(), name), "utf8").includes("zzTopSecretValue99"), name);
});

test("TTL sweep: 15 min idle or a 60 min cap closes the PTY, deletes the record and answers blocked with no session", posixPty, async () => {
  const f = cursor();
  const idle = await start(f);
  const activity = path.join(agentsDir(), `${idle.session_id}.auth-activity.json`);
  fs.writeFileSync(activity, JSON.stringify({ last_activity_at: new Date(Date.now() - 16 * 60_000).toISOString() }));
  const out = await core.authenticateAgent("cursor", { action: "status", session_id: idle.session_id });
  assert.deepEqual([out.status, out.session_id], ["blocked", null]);
  assert.notEqual(tmuxCommand(false, "has-session", "-t", `=${idle.session_id}`).code, 0);
  assert.equal(fs.existsSync(path.join(agentsDir(), `${idle.session_id}.auth.json`)), false);
  const capped = await start(f);
  const record = path.join(agentsDir(), `${capped.session_id}.auth.json`);
  const meta = JSON.parse(fs.readFileSync(record, "utf8"));
  fs.writeFileSync(record, JSON.stringify({ ...meta, created_at: new Date(Date.now() - 61 * 60_000).toISOString() }));
  const cappedOut = await core.authenticateAgent("cursor", { action: "input", session_id: capped.session_id, text: "x" });
  assert.deepEqual([cappedOut.status, cappedOut.session_id], ["blocked", null]);
  assert.notEqual(tmuxCommand(false, "has-session", "-t", `=${capped.session_id}`).code, 0);
  // a live, recently used session survives a sweep triggered by another call
  const live = await start(f);
  await core.authenticateAgent("cursor", { action: "status" });
  assert.equal((await core.authenticateAgent("cursor", { action: "status", session_id: live.session_id })).status, "waiting");
});

test("relogin_safety: Cursor is non_destructive, Antigravity destructive, on sessionless status and start", posixPty, async () => {
  const f = cursor();
  fs.writeFileSync(f.state, "yes");
  assert.equal((await core.authenticateAgent("cursor", { action: "status" })).relogin_safety, "non_destructive");
  assert.equal((await core.authenticateAgent("cursor", { action: "start", cwd: f.home })).relogin_safety, "non_destructive");
  const agy = path.join(f.home, "agy");
  fs.writeFileSync(agy, "#!/bin/bash\nprintf 'fixture\\tFixture model\\n'\n", { mode: 0o755 });
  process.env.ANTIGRAVITY_BIN = agy;
  assert.equal((await core.authenticateAgent("antigravity", { action: "status", cwd: f.home })).relogin_safety, "destructive");
});

// AU-02c: a terminal older than 0.70.183 is refused before anything is sent.
async function relayInput(t, version) {
  const dir = fs.mkdtempSync(path.join(root, "relay-"));
  const record = path.join(dir, "calls.jsonl");
  const server = path.join(dir, "server.mjs");
  const sdk = name => JSON.stringify(new URL(`../node_modules/@modelcontextprotocol/sdk/dist/esm/${name}`, import.meta.url).href);
  fs.writeFileSync(server, `import fs from "node:fs";
import { Server } from ${sdk("server/index.js")};
import { StdioServerTransport } from ${sdk("server/stdio.js")};
import { CallToolRequestSchema, ListToolsRequestSchema } from ${sdk("types.js")};
const s = new Server({ name: "aiterm-mcp", version: ${JSON.stringify(version)} }, { capabilities: { tools: {} } });
s.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [] }));
s.setRequestHandler(CallToolRequestSchema, async r => {
  fs.appendFileSync(${JSON.stringify(record)}, JSON.stringify({ name: r.params.name, args: r.params.arguments }) + "\\n");
  return { content: [{ type: "text", text: "fake" }], isError: true };
});
await s.connect(new StdioServerTransport());
`);
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "ssh"), `#!/bin/sh\ncase "$*" in *aiterm-probe*) echo posix; exit 0;; esac\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(server)}\n`, { mode: 0o755 });
  const saved = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${saved}`;
  t.after(() => { process.env.PATH = saved; });
  const aiterm = createAitermServer(), client = new Client({ name: "auth-input-test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await aiterm.connect(b); await client.connect(a);
  t.after(async () => { await client.close(); });
  const result = await client.callTool({ name: "agent_auth", arguments: { harness: "claude-code", action: "input", session_id: "s1", text: "x", remote: { host: `auth-input-${version}` } } });
  const calls = fs.existsSync(record) ? fs.readFileSync(record, "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line)) : [];
  return { result, calls };
}

test("AU-02c: agent_auth input needs a 0.70.183 terminal and sends nothing to an older one", { skip: process.platform === "win32" }, async t => {
  const old = await relayInput(t, "0.70.182");
  assert.equal(old.result.isError, true);
  assert.match(old.result.content.map(item => item.text ?? "").join("\n"), /REMOTE_AITERM_TOO_OLD/);
  assert.equal(old.calls.length, 0);
  const current = await relayInput(t, "0.70.183");
  assert.equal(current.calls.find(call => call.name === "agent_auth")?.args.action, "input");
});
