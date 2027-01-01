import "./seat-env.mjs"; // 最初のimportに置く（ADR 0121）
// When a terminal seat's binding is written, undone and kept (remote-terminal.md "Terminal session binding").
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { spawn, spawnSync } from "node:child_process";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

const rt = await import("../dist/remote-terminal.js");
const { ensureStateRoot } = await import("../dist/agent-shared.js");
const { createAitermServer } = await import("../dist/index.js");

const skip = process.platform === "win32" || spawnSync("ssh-keygen", ["-?"]).error !== undefined;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "terminal-binding-"));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const seatsFile = path.join(ensureStateRoot(), "terminal-seats.json");
const seats = () => (fs.existsSync(seatsFile) ? JSON.parse(fs.readFileSync(seatsFile, "utf8")).seats : {});

// A fake terminal: it notes the binding map as it is when the launch call arrives, then answers by session_name.
const calls = path.join(tmp, "calls.jsonl");
const sdk = name => JSON.stringify(new URL(`../node_modules/@modelcontextprotocol/sdk/dist/esm/${name}`, import.meta.url).href);
const serverFile = path.join(tmp, "server.mjs");
fs.writeFileSync(serverFile, `import fs from "node:fs";
import { Server } from ${sdk("server/index.js")};
import { StdioServerTransport } from ${sdk("server/stdio.js")};
import { CallToolRequestSchema, ListToolsRequestSchema } from ${sdk("types.js")};
const s = new Server({ name: "aiterm-mcp", version: "0.70.190" }, { capabilities: { tools: {} } });
s.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [] }));
s.setRequestHandler(CallToolRequestSchema, async r => {
  if (r.params.name !== "agent_launch") return { content: [{ type: "text", text: "ok" }], structuredContent: { schema: "aiterm.pty-list-result.v1", sessions: [] } };
  const name = r.params.arguments.session_name ?? "unnamed";
  let bound = {};
  try { bound = JSON.parse(fs.readFileSync(${JSON.stringify(seatsFile)}, "utf8")).seats; } catch {}
  fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ name, bound: bound[name] ?? null }) + "\\n");
  if (name.startsWith("lost")) process.exit(0);
  const refuse = text => ({ isError: true, content: [{ type: "text", text }] });
  if (name.startsWith("refused")) return refuse("aiterm: AGENT_LAUNCH_NOT_STARTED: no seat was created");
  if (name.startsWith("conflict")) return refuse("aiterm: AGENT_RESUME_CONFLICT: resumes with its saved settings");
  if (name.startsWith("unsure")) return refuse("aiterm: AGENT_LAUNCH_UNCONFIRMED: could not confirm");
  return { content: [{ type: "text", text: "session_id: " + name }], structuredContent: { schema: "aiterm.agent-launch-result.v1", session_id: name,
    harness: "codex-cli", provider: "codex", managed_completion: true, event_cursor: null, wait_process: null, wait_command: null, submit_residue: null,
    startup: { status: "ready", reason: "" }, initial_prompt: { status: "not_requested", reason: "", turn_started: null } } };
});
await s.connect(new StdioServerTransport());
`);
const fakeBin = path.join(tmp, "bin");
fs.mkdirSync(fakeBin);
fs.writeFileSync(path.join(fakeBin, "ssh"), `#!/bin/sh
case "$*" in *uname*) printf 'aiterm-probe %%OS%%\\nDarwin\\n'; exit 0;; *aiterm-probe*) echo posix; exit 0;; esac
exec ${JSON.stringify(process.execPath)} ${JSON.stringify(serverFile)}
`, { mode: 0o755 });

let counter = 0;
/** A registered binding on its own host, so the per-terminal version cache never crosses cases. */
function terminalFor() {
  const host = `10.11.0.${++counter}`, key = path.join(tmp, `id_${counter}`), known = path.join(tmp, `known_${counter}`);
  assert.equal(spawnSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", key]).status, 0);
  const [type, blob] = fs.readFileSync(`${key}.pub`, "utf8").trim().split(/\s+/);
  fs.writeFileSync(known, `${host} ${type} ${blob}\n`);
  const status = rt.registerBinding({ target: { host, user: "kite", port: 22 }, keyFile: key, knownHostsFile: known });
  return { ref: status.ref, target: { host, user: "kite", port: 22 }, trustRevision: status.trust.revision, credentialRevision: status.credential.revision };
}

async function withClient(run) {
  const server = createAitermServer(), client = new Client({ name: "terminal-binding-test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b); await client.connect(a);
  try { return await run(client); } finally { await client.close(); }
}
const recorded = () => (fs.existsSync(calls) ? fs.readFileSync(calls, "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line)) : []);
const text = result => result.content.map(item => item.text).join("\n");
const launchWith = (client, terminal, session_name) =>
  client.callTool({ name: "agent_launch", arguments: { harness: "codex-cli", terminal, cwd: "/Users/k/p", ...(session_name ? { session_name } : {}) } });

test("a named launch is bound before the call; a lost or unsure answer keeps it, a definite refusal restores the earlier state", { skip }, async t => {
  const savedPath = process.env.PATH;
  process.env.PATH = `${fakeBin}${path.delimiter}${savedPath}`;
  t.after(() => { process.env.PATH = savedPath; });
  await withClient(async client => {
    const terminal = terminalFor();
    for (const name of ["lost-one", "unsure-one", "ok-one"]) {
      const result = await launchWith(client, terminal, name);
      assert.equal(result.isError === true, name !== "ok-one", text(result));
      assert.equal(recorded().at(-1).bound, terminal.ref, `${name}: written before the call`);
      assert.equal(seats()[name], terminal.ref, name);
    }
    for (const name of ["refused-one", "conflict-one"]) {
      assert.equal((await launchWith(client, terminal, name)).isError, true);
      assert.equal(recorded().at(-1).bound, terminal.ref);
      assert.equal(seats()[name], undefined, `${name}: nothing was bound before`);
      rt.bindTerminalSession(name, "earlier-ref");
      assert.equal((await launchWith(client, terminal, name)).isError, true);
      assert.equal(seats()[name], "earlier-ref", `${name}: the earlier binding is back`);
    }
    // Without a name the answer binds, as before.
    assert.equal((await launchWith(client, terminal)).isError, undefined);
    assert.equal(recorded().at(-1).bound, null);
    assert.equal(seats().unnamed, terminal.ref);

    // A seat of this computer holds the name: its calls stay here while the launch runs and after it is refused.
    const opened = await client.callTool({ name: "pty_open", arguments: { name: "held-here" } });
    assert.match(text(opened), /held-here/);
    try {
      const result = await launchWith(client, terminal, "held-here");
      assert.match(text(result), /REMOTE_SESSION_CONFLICT/);
      assert.equal(recorded().at(-1).bound, null);
      assert.equal(seats()["held-here"], undefined);
    } finally { await client.callTool({ name: "pty_close", arguments: { session_id: "held-here" } }); }

    // A map that cannot be read is left as it is, and nothing is launched that could not be bound.
    const kept = fs.readFileSync(seatsFile);
    fs.writeFileSync(seatsFile, "{ broken");
    try {
      const before = recorded().length;
      const result = await launchWith(client, terminal, "ok-two");
      assert.match(text(result), /TERMINAL_SEATS_UNREADABLE/);
      assert.equal(recorded().length, before, "the launch call was not sent");
      assert.throws(() => rt.unbindTerminalSession("ok-one"), /TERMINAL_SEATS_UNREADABLE/);
      assert.equal(fs.readFileSync(seatsFile, "utf8"), "{ broken");
    } finally { fs.writeFileSync(seatsFile, kept); }
  });
});

test("an undo leaves a binding someone else rewrote", () => {
  const undo = rt.bindTerminalSession("raced", "ref-a");
  rt.bindTerminalSession("raced", "ref-b");
  undo();
  assert.equal(seats().raced, "ref-b");
});

test("processes binding and unbinding at once lose nothing, also past a lock whose holder died", async () => {
  const dead = spawnSync(process.execPath, ["-e", ""]).pid;
  fs.writeFileSync(`${seatsFile}.lock`, JSON.stringify({ pid: dead, token: "gone" }));
  const script = `const rt = await import(${JSON.stringify(new URL("../dist/remote-terminal.js", import.meta.url).href)});
    const me = process.argv[1];
    for (let i = 0; i < 40; i++) { rt.bindTerminalSession(me + "-" + i, "ref"); if (i % 2) rt.unbindTerminalSession(me + "-" + i); }`;
  const codes = await Promise.all([0, 1, 2, 3, 4, 5].map(n => new Promise(resolve =>
    spawn(process.execPath, ["--input-type=module", "-e", script, `p${n}`], { stdio: "inherit" }).on("exit", resolve))));
  assert.deepEqual(codes, [0, 0, 0, 0, 0, 0]);
  const mine = Object.keys(seats()).filter(name => /^p\d-/.test(name));
  assert.equal(mine.length, 6 * 20);
  assert.ok(mine.every(name => Number(name.split("-")[1]) % 2 === 0));
  assert.ok(!fs.existsSync(`${seatsFile}.lock`) && !fs.existsSync(`${seatsFile}.lock.reap`));
});
