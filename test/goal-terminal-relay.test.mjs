import "./seat-env.mjs"; // 最初のimportに置く（ADR 0121）
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { spawnSync } from "node:child_process";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

const rt = await import("../dist/remote-terminal.js");
const { createAitermServer } = await import("../dist/index.js");

const skip = process.platform === "win32" || spawnSync("ssh-keygen", ["-?"]).error !== undefined;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "goal-relay-"));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

// Fake terminal Aiterm: records what agent_goal received (arguments, client, private line) and answers a v2 result.
const sdk = name => JSON.stringify(new URL(`../node_modules/@modelcontextprotocol/sdk/dist/esm/${name}`, import.meta.url).href);
const dist = name => JSON.stringify(new URL(`../dist/${name}`, import.meta.url).href);
const log = path.join(tmp, "calls.jsonl"), serverFile = path.join(tmp, "server.mjs");
fs.writeFileSync(serverFile, `import fs from "node:fs";
import { Server } from ${sdk("server/index.js")};
import { StdioServerTransport } from ${sdk("server/stdio.js")};
import { CallToolRequestSchema, ListToolsRequestSchema } from ${sdk("types.js")};
import { readPrivateEnvLine } from ${dist("private-env.js")};
const privateEnv = process.argv.includes("--private-env-stdin") ? await readPrivateEnvLine(process.stdin) : null;
const s = new Server({ name: "aiterm-mcp", version: "0.70.29" }, { capabilities: { tools: {} } });
s.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [] }));
s.setRequestHandler(CallToolRequestSchema, async request => {
  fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ name: request.params.name, args: request.params.arguments,
    meta: request.params._meta ?? null, client: s.getClientVersion()?.name, privateEnv }) + "\\n");
  if (request.params.name === "pty_observe" && request.params.arguments.session_id === "busy_seat")
    return { content: [{ type: "text", text: "busy" }], structuredContent: { state: "busy" } };
  const observed = { blocked_seat: { state: "blocked" }, resuming_seat: { state: "unknown", reason: "agent_resuming" },
    starting_seat: { state: "unknown", reason: "machine_starting" },
    failing_blocked: { state: "blocked" }, failing_resuming: { state: "unknown", reason: "agent_resuming" }, failing_starting: { state: "unknown", reason: "machine_starting" }, unread_seat: { state: "unknown", reason: "screen_unreadable" }, asleep_seat: { state: "hibernated" } }[request.params.arguments.session_id];
  if (request.params.name === "pty_observe" && observed)
    return { content: [{ type: "text", text: observed.state }], structuredContent: observed };
  if (request.params.name === "agent_stop" && request.params.arguments.session_id !== "old_seat" && !request.params.arguments.session_id.startsWith("failing_")) {
    const stopped = { session_id: request.params.arguments.session_id, status: "idle", targets: [{ session_id: request.params.arguments.session_id, status: "idle", goal_pause: "already_inactive" }] };
    return { content: [{ type: "text", text: JSON.stringify(stopped) }], structuredContent: stopped };
  }
  const result = { schema: "aiterm.agent-goal-result.v2", session_id: request.params.arguments.session_id, launch_id: request.params.arguments.launch_id,
    harness: "claude-code", binding: null, availability: "unsupported", capabilities: { inspect: false, create: false, edit: false, pause: false, resume: false, clear: false },
    outcome: "unsupported", mutation: "not_requested", readback: "not_attempted", reason: "claude_code_version_unverified:2.2.0", observed_at: "2026-11-12T00:00:00.000Z" };
  return { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result, isError: true };
});
await s.connect(new StdioServerTransport());
process.stdin.resume();
`);
const fakeBin = path.join(tmp, "bin");
fs.mkdirSync(fakeBin);
fs.writeFileSync(path.join(fakeBin, "ssh"), `#!/bin/sh
case "$*" in *aiterm-probe*) echo posix; exit 0;; esac
case "$*" in *--private-env-stdin*) exec ${JSON.stringify(process.execPath)} ${JSON.stringify(serverFile)} --private-env-stdin;; esac
exec ${JSON.stringify(process.execPath)} ${JSON.stringify(serverFile)}
`, { mode: 0o755 });

function bind(host, sessions) {
  const key = path.join(tmp, `id_${host}`), known = path.join(tmp, `known_${host}`);
  assert.equal(spawnSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", key]).status, 0);
  const [type, blob] = fs.readFileSync(`${key}.pub`, "utf8").trim().split(/\s+/);
  fs.writeFileSync(known, `${host} ${type} ${blob}\n`);
  const { ref } = rt.registerBinding({ target: { host, user: "kite", port: 22 }, keyFile: key, knownHostsFile: known });
  for (const session of sessions) rt.bindTerminalSession(session, ref);
}

async function connect(options) {
  const server = createAitermServer(options), client = new Client({ name: "goal-relay-test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b); await client.connect(a);
  return client;
}

test("agent_goal on a terminal seat is forwarded by session; the terminal's result returns unchanged; only a user origin rides the private line", { skip }, async t => {
  const savedPath = process.env.PATH;
  process.env.PATH = `${fakeBin}${path.delimiter}${savedPath}`;
  t.after(() => { process.env.PATH = savedPath; });
  bind("10.9.0.1", ["goal_seat"]);
  const input = { session_id: "goal_seat", launch_id: "a".repeat(32), action: "inspect" };
  const automatic = await connect();
  try {
    const inspected = await automatic.callTool({ name: "agent_goal", arguments: input, _meta: { "aiterm/caller": "BellTeam" } });
    assert.equal(inspected.isError, true);
    assert.equal(inspected.structuredContent.reason, "claude_code_version_unverified:2.2.0");
    assert.equal(inspected.structuredContent.schema, "aiterm.agent-goal-result.v2");
    const cleared = await automatic.callTool({ name: "agent_goal", arguments: { ...input, action: "clear" } });
    assert.equal(cleared.structuredContent.availability, "unsupported");
  } finally { await automatic.close(); }
  const user = await connect({ goalOrigin: () => "user" });
  try { await user.callTool({ name: "agent_goal", arguments: { ...input, action: "clear" } }); } finally { await user.close(); }
  const calls = fs.readFileSync(log, "utf8").trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(calls.map(call => [call.name, call.args.action, call.privateEnv]),
    [["agent_goal", "inspect", null], ["agent_goal", "clear", null], ["agent_goal", "clear", { AITERM_GOAL_ORIGIN: "user" }]]);
  assert.deepEqual(calls[0].args, input, "same arguments");
  assert.equal(calls[0].meta?.["aiterm/caller"], "BellTeam", "request _meta passes through");
  assert.ok(calls.every(call => call.client === "aiterm-remote"));
});

test("agent_stop with pause_goals asks the terminal for its goal state; a terminal that cannot answer stays unconfirmed", { skip }, async t => {
  const savedPath = process.env.PATH;
  process.env.PATH = `${fakeBin}${path.delimiter}${savedPath}`;
  t.after(() => { process.env.PATH = savedPath; });
  bind("10.9.0.3", ["stop_seat", "old_seat"]);
  fs.rmSync(log, { force: true });
  const client = await connect({ goalOrigin: () => "user" });
  try {
    const stop = async id => (await client.callTool({ name: "agent_stop", arguments: { session_id: id, pause_goals: true } })).structuredContent;
    assert.deepEqual(await stop("stop_seat"), { session_id: "stop_seat", status: "idle", targets: [{ session_id: "stop_seat", status: "idle", goal_pause: "already_inactive" }] });
    assert.deepEqual(await stop("old_seat"), { session_id: "old_seat", status: "partial",
      targets: [{ session_id: "old_seat", status: "idle", goal_pause: "unavailable", goal_error: "TERMINAL_GOAL_UNCONFIRMED" }] });
  } finally { await client.close(); }
  const first = JSON.parse(fs.readFileSync(log, "utf8").split("\n")[0]);
  assert.deepEqual([first.name, first.args, first.privateEnv], ["agent_stop", { session_id: "stop_seat", pause_goals: true }, { AITERM_GOAL_ORIGIN: "user" }]);
});

test("agent_stop without pause_goals stops a busy terminal seat through the terminal's agent_stop, not by a key", { skip }, async t => {
  const savedPath = process.env.PATH;
  process.env.PATH = `${fakeBin}${path.delimiter}${savedPath}`;
  t.after(() => { process.env.PATH = savedPath; });
  bind("10.9.0.4", ["busy_seat"]);
  fs.rmSync(log, { force: true });
  const client = await connect();
  try { await client.callTool({ name: "agent_stop", arguments: { session_id: "busy_seat" } }); } finally { await client.close(); }
  const calls = fs.readFileSync(log, "utf8").trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(calls.map(call => [call.name, call.args, call.privateEnv]),
    [["pty_observe", { session_id: "busy_seat" }, null], ["agent_stop", { session_id: "busy_seat" }, null]]);
});

test("the terminal takes the relayed user origin only from the Aiterm client on the private line", { skip }, async t => {
  const { setPrivateEnv } = await import("../dist/private-env.js");
  t.after(() => setPrivateEnv({}));
  const stop = { children: () => [], currentLaunchId: () => null, pauseGoal: async () => ({ status: "already_inactive" }),
    sendKey: session_id => ({ session_id, outcome: "idle" }) };
  const call = async name => {
    const server = createAitermServer({ stop }), client = new Client({ name, version: "1" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b); await client.connect(a);
    try { return await client.callTool({ name: "agent_stop", arguments: { session_id: "local_seat", pause_goals: true } }); }
    finally { await client.close(); }
  };
  setPrivateEnv({ AITERM_GOAL_ORIGIN: "user" });
  assert.equal((await call("aiterm-remote")).structuredContent.targets[0].goal_pause, "already_inactive");
  assert.equal((await call("someone-else")).isError, true);
});

test("agent_stop on a terminal seat cancels the unissued relay send and forwards every state that has something to stop", { skip }, async t => {
  const core = await import("../dist/core.js");
  const savedPath = process.env.PATH;
  process.env.PATH = `${fakeBin}${path.delimiter}${savedPath}`;
  t.after(() => { process.env.PATH = savedPath; });
  const sessions = ["blocked_seat", "resuming_seat", "starting_seat", "unread_seat", "asleep_seat"];
  bind("10.9.0.9", sessions);
  const gate = new core.SendGate("blocked_seat", 60_000);
  const pending = assert.rejects(gate.answer(new Promise(() => {})), /AGENT_SEND_STOPPED/);
  fs.rmSync(log, { force: true });
  const client = await connect();
  try { for (const session_id of sessions) await client.callTool({ name: "agent_stop", arguments: { session_id } }); }
  finally { await client.close(); }
  await pending;
  const calls = fs.readFileSync(log, "utf8").trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(calls.filter(call => call.name === "agent_stop").map(call => call.args.session_id), ["blocked_seat", "resuming_seat", "starting_seat"]);
  assert.equal(calls.filter(call => call.name === "pty_key").length, 0);
});

test("a terminal that fails agent_stop on a blocked, resuming or starting seat is failed, never idle, and gets no key", { skip }, async t => {
  const savedPath = process.env.PATH;
  process.env.PATH = `${fakeBin}${path.delimiter}${savedPath}`;
  t.after(() => { process.env.PATH = savedPath; });
  const sessions = ["failing_blocked", "failing_resuming", "failing_starting"];
  bind("10.9.0.10", sessions);
  fs.rmSync(log, { force: true });
  const client = await connect({ goalOrigin: () => "user" });
  try {
    for (const pause_goals of [false, true]) for (const session_id of sessions) {
      const { structuredContent } = await client.callTool({ name: "agent_stop", arguments: { session_id, ...(pause_goals ? { pause_goals } : {}) } });
      assert.deepEqual(structuredContent.targets, [{ session_id, status: "failed", error: "TERMINAL_STOP_FAILED",
        ...(pause_goals ? { goal_pause: "unavailable", goal_error: "TERMINAL_GOAL_UNCONFIRMED" } : {}) }]);
    }
  } finally { await client.close(); }
  assert.equal(fs.readFileSync(log, "utf8").includes('"pty_key"'), false);
});
