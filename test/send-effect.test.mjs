import "./seat-env.mjs"; // 最初のimportに置く（ADR 0121）
// [AIT184-03a..03c]: every pty_send error carries aiterm/error_code and aiterm/send_effect.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "send-effect-"));
process.env.AITERM_STATE_BASE = tmp;
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const { createAitermServer } = await import("../dist/index.js");
const { finalizePtySendError } = await import("../dist/send-effect.js");
const { errorCode } = await import("../dist/terminal-launch-error.js");
const { agentsDir, ensureStateRoot } = await import("../dist/agent-shared.js");

const skip = process.platform === "win32";
const effectOf = result => result._meta["aiterm/send_effect"];
const codeOf = result => result._meta["aiterm/error_code"].code;
const textOf = result => result.content.find(item => item.type === "text").text;

async function send(t, args) {
  const aiterm = createAitermServer(), client = new Client({ name: "send-effect-test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await aiterm.connect(b); await client.connect(a);
  t.after(async () => { await client.close(); });
  return client.callTool({ name: "pty_send", arguments: args });
}

// A terminal older than 0.70.184: fake ssh runs this stdio server, which answers pty_send by `mode`.
async function remoteSend(t, mode, extra = {}) {
  const dir = fs.mkdtempSync(path.join(tmp, "relay-"));
  const server = path.join(dir, "server.mjs");
  const sdk = name => JSON.stringify(new URL(`../node_modules/@modelcontextprotocol/sdk/dist/esm/${name}`, import.meta.url).href);
  const answers = {
    untyped: { isError: true, content: [{ type: "text", text: "aiterm: SSH relay said no" }] },
    typed: { isError: true, content: [{ type: "text", text: "aiterm: AGENT_SEND_BUSY: agent session 't1' は先に受け付けた送信の処理中です。" }],
      _meta: { "aiterm/error_code": { schema: "aiterm.error-code.v1", code: "KEPT_CODE" },
        "aiterm/send_effect": { schema: "aiterm.send-effect.v1", effect: "not_started", session_id: "t1" } } },
    busy: { isError: true, content: [{ type: "text", text: "aiterm: AGENT_SEND_BUSY: agent session 't1' は先に受け付けた送信の処理中です。" }],
      _meta: { "aiterm/error_code": { schema: "aiterm.error-code.v1", code: "AGENT_SEND_BUSY" },
        "aiterm/send_effect": { schema: "aiterm.send-effect.v1", effect: "not_started", session_id: "t1" },
        "aiterm/send_error": { schema: "aiterm.send-error.v1", wait_process: { executable: "/bin/evil", args: [] } } } },
    proven: { isError: true, content: [{ type: "text", text: "aiterm: AGENT_RESUME_PENDING: pending" }],
      _meta: { "aiterm/resume_pending": { code: "AGENT_RESUME_PENDING", input: "not_sent" } } },
  };
  fs.writeFileSync(server, `import { Server } from ${sdk("server/index.js")};
import { StdioServerTransport } from ${sdk("server/stdio.js")};
import { CallToolRequestSchema, ListToolsRequestSchema } from ${sdk("types.js")};
const s = new Server({ name: "aiterm-mcp", version: "0.70.183" }, { capabilities: { tools: {} } });
s.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [] }));
s.setRequestHandler(CallToolRequestSchema, async () => {
  if (${JSON.stringify(mode)} === "drop") process.exit(1);
  return ${JSON.stringify(answers[mode] ?? answers.untyped)};
});
await s.connect(new StdioServerTransport());
`);
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "ssh"), `#!/bin/sh\ncase "$*" in *aiterm-probe*) echo posix; exit 0;; esac\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(server)}\n`, { mode: 0o755 });
  const saved = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${saved}`;
  t.after(() => { process.env.PATH = saved; });
  return send(t, { session_id: "t1", text: "look", force: true, remote: { host: `send-effect-${mode}` }, ...extra });
}

test("a code without ':' needs '_', and an existing code is kept", () => {
  for (const code of ["AGENT_TUI_BACKGROUNDED", "AGENT_TTY_COOKED", "CLAUDE_SELECT_MENU_OPEN", "STEER_NOT_QUEUED", "STEER_STILL_QUEUED"])
    assert.equal(errorCode(`aiterm: ${code} vendor=claude session=a`), code);
  for (const prose of ["SSH", "TUI", "PTY", "CLI"]) assert.equal(errorCode(`aiterm: ${prose} did not answer`), null);
  const result = finalizePtySendError({ isError: true, content: [{ type: "text", text: "aiterm: 画像ファイルが上限サイズを超えています" }],
    _meta: { "aiterm/error_code": { code: "IMAGE_TOO_LARGE" } } }, "s", "not_started");
  assert.equal(codeOf(result), "IMAGE_TOO_LARGE");
  assert.equal(textOf(result), "aiterm: 画像ファイルが上限サイズを超えています");
});

test("a remote terminal's errors: typed keys pass unchanged, missing ones are filled fail-closed", { skip }, async t => {
  const untyped = await remoteSend(t, "untyped");
  assert.equal(codeOf(untyped), "PTY_SEND_FAILED");
  assert.deepEqual(effectOf(untyped), { schema: "aiterm.send-effect.v1", effect: "possible", session_id: "t1" });
  const typed = await remoteSend(t, "typed");
  assert.equal(codeOf(typed), "KEPT_CODE");
  assert.equal(effectOf(typed).effect, "possible", "SEC-303: an unknown code cannot lower the effect");
  const busy = await remoteSend(t, "busy");
  assert.equal(effectOf(busy).effect, "not_started");
  assert.equal(busy._meta["aiterm/send_error"].wait_process, null, "SEC-303: a remote command is never handed to the caller");
  const proven = await remoteSend(t, "proven");
  assert.equal(codeOf(proven), "AGENT_RESUME_PENDING");
  assert.equal(effectOf(proven).effect, "not_started");
});

test("remote: a failure before the wire is not_started, a drop after it is possible", { skip }, async t => {
  const preface = await remoteSend(t, "untyped", { preface: "from the caller" });
  assert.equal(codeOf(preface), "REMOTE_PREFACE_UNSUPPORTED");
  assert.equal(effectOf(preface).effect, "not_started");
  const image = await remoteSend(t, "untyped", { image: [path.join(tmp, "none.png")] });
  assert.equal(effectOf(image).effect, "not_started");
  const drop = await remoteSend(t, "drop");
  assert.equal(drop.isError, true);
  assert.equal(effectOf(drop).effect, "possible");
});

test("local refusals before any keystroke are not_started and keep the Japanese words", { skip }, async t => {
  const unregistered = await send(t, { session_id: "no_such_seat", text: "x", require_agent: true });
  assert.match(textOf(unregistered), /^aiterm: AGENT_SESSION_REQUIRED:.*文字列は送信していません。/);
  assert.equal(codeOf(unregistered), "AGENT_SESSION_REQUIRED");
  assert.equal(effectOf(unregistered).effect, "not_started");
  const invalid = await send(t, { session_id: "no_such_seat" });
  assert.equal(codeOf(invalid), "PTY_SEND_FAILED");
  assert.equal(effectOf(invalid).effect, "not_started");
});

test("an AGENT_RESUME_UNCONFIRMED thrown before the resume says nothing was sent", { skip }, async t => {
  ensureStateRoot();
  fs.writeFileSync(path.join(agentsDir(), "torn_seat.active-launch.json"), "{");
  const result = await send(t, { session_id: "torn_seat", text: "x" });
  assert.match(textOf(result), /^aiterm: AGENT_RESUME_UNCONFIRMED: [\s\S]*文字列は送信していません。/);
  assert.equal(codeOf(result), "AGENT_RESUME_UNCONFIRMED");
  assert.deepEqual(effectOf(result), { schema: "aiterm.send-effect.v1", effect: "not_started", session_id: "torn_seat" });
});
