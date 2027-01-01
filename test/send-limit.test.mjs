import "./seat-env.mjs"; // 最初のimportに置く（ADR 0121）
// native-runtime.md "One time limit for a whole send": expired sends write nothing, written sends finish.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import childProcess, { spawnSync } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const skip = process.platform === "win32" ? "POSIX tmux fixture" : spawnSync("tmux", ["-V"]).status === 0 ? false : "tmux 未インストール";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aiterm-lim-"));
process.env.TMPDIR = process.env.XDG_RUNTIME_DIR = tmp;
process.env.HOME = path.join(tmp, "home");
process.env.XDG_CONFIG_HOME = path.join(process.env.HOME, ".config");
process.env.XDG_STATE_HOME = path.join(process.env.HOME, ".local", "state");
process.env.CODEX_HOME = path.join(tmp, "codex-home");
fs.mkdirSync(path.join(process.env.CODEX_HOME, "sessions"), { recursive: true, mode: 0o700 });
fs.mkdirSync(process.env.HOME, { mode: 0o700 });
fs.writeFileSync(path.join(process.env.CODEX_HOME, "auth.json"), "{}\n", { mode: 0o600 });
fs.writeFileSync(path.join(process.env.CODEX_HOME, "config.toml"),
  'model = "test-model"\napproval_policy = "never"\nsandbox_mode = "danger-full-access"\n', { mode: 0o600 });
// The fake Codex shows its screen only once `screen` exists and records every line it receives.
const screen = path.join(tmp, "screen"), received = path.join(tmp, "received");
process.env.CODEX_BIN = path.join(tmp, "codex.sh");
fs.writeFileSync(process.env.CODEX_BIN, `#!/bin/sh
while [ ! -f '${screen}' ]; do sleep 0.05; done
cat '${screen}'
while IFS= read -r line; do printf '%s\\n' "$line" >> '${received}'; printf '%s\\n' "$line"; done
`, { mode: 0o700 });
const IDLE = "OpenAI Codex\n› ready\n";

const core = await import("../dist/core.js");
const { ParentDeliveryManager } = await import("../dist/parent-delivery.js");
const { tmuxCommand } = await import("../dist/tmux-runtime.js");
const { codexRateLimitModelSwitchDialog } = await import("../dist/harnesses/codex.js");
const { createAitermServer } = await import("../dist/index.js");
const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
core.__testSetAgentTuiReadyStableSamples(1);
after(() => { core.killAll(); fs.rmSync(tmp, { recursive: true, force: true }); });

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const block = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const lines = () => (fs.existsSync(received) ? fs.readFileSync(received, "utf8") : "");
const count = body => lines().split(body).length - 1;
const delivered = async body => { for (let i = 0; i < 100 && !count(body); i++) await sleep(50); assert.equal(count(body), 1, lines()); };
const notStarted = error => /^AGENT_SEND_BUSY: agent session '.+' は/.test(error.message) && error.message.includes("文字列は送信していません。") && error.sendEffect === "not_started";

async function seat(t, ready = true) {
  fs.rmSync(screen, { force: true }); fs.rmSync(received, { force: true });
  if (ready) fs.writeFileSync(screen, IDLE);
  const [sid] = await core.openAgent("codex", { agent_done: true });
  t.after(() => { try { core.closeSession(sid); } catch { /* a darwin-named seat closes with killAll */ } });
  return sid;
}
function mcp(t, options) {
  const server = createAitermServer(options), client = new Client({ name: "send-limit-test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  t.after(() => client.close());
  return server.connect(b).then(() => client.connect(a)).then(() => client);
}
/** Linux runs the macOS table path by naming itself darwin; the table ps (not the birth ps) is replaced. */
function darwin(t, table) {
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { ...platform, value: "darwin" });
  const spawn = childProcess.spawn, spawned = [];
  t.mock.method(childProcess, "spawn", function (binary, args, options) {
    if (!table || binary !== "/bin/ps" || args[0] !== "-axww") return spawn(binary, args, options);
    const child = spawn("/bin/sh", ["-c", table], options); spawned.push(child); return child;
  });
  syncBuiltinESMExports();
  t.after(() => { Object.defineProperty(process, "platform", platform); t.mock.restoreAll(); syncBuiltinESMExports(); spawned.forEach(child => child.kill("SIGKILL")); });
}

for (const how of ["limit", "cancel"]) {
  test(how + " during the queue and the ready wait: not_started, nothing written, the next send once", { skip, timeout: 60000 }, async t => {
    const sid = await seat(t, false);
    const stops = [new AbortController(), new AbortController()];
    const options = (i, ms) => how === "limit" ? { limit_ms: ms } : { signal: stops[i].signal };
    const waiting = assert.rejects(core.sendAgentMessage(sid, "WAITING-BODY", options(0, 2500)), notStarted);
    const queued = assert.rejects(core.sendAgentMessage(sid, "QUEUED-BODY", options(1, 300)), notStarted);
    await sleep(300);
    const at = performance.now();
    stops[1].abort();
    await queued;
    stops[0].abort();
    await waiting;
    assert.ok(performance.now() - at < 5000);
    fs.writeFileSync(screen, IDLE);
    await core.sendAgentMessage(sid, "NEXT-BODY");
    await delivered("NEXT-BODY");
    assert.equal(count("WAITING-BODY") + count("QUEUED-BODY"), 0);
  });

  test(how + " during before_send: unsent runs before the seat lock opens and the resend claims the child", { skip, timeout: 60000 }, async t => {
    const sid = await seat(t), events = [];
    const root = fs.mkdtempSync(path.join(tmp, "delivery-"));
    const manager = new ParentDeliveryManager({ root, dependencies: {
      processes: () => [{ pid: process.pid, started_identity: "fixture-parent" }], verify: async () => {},
      observe: async (session, options) => options.timeout === 0 ? { outcome: "running" }
        : new Promise((_, reject) => options.signal?.addEventListener("abort", () => reject(new Error("stopped")), { once: true })),
    } });
    t.after(() => manager.close());
    const parent = { thread_id: "11111111-2222-4333-8444-555555555551", codex_home: process.env.CODEX_HOME };
    const stop = new AbortController();
    const send = (body, extra, delay) => {
      const delivery = manager.request(parent);
      return core.sendAgentMessage(sid, body, { ...extra,
        before_send: async boundary => { events.push("before_send " + body); await delivery.before_send(boundary); await sleep(delay); },
        unsent: error => { events.push("unsent " + body); delivery.failed(error); } });
    };
    const first = assert.rejects(send("FIRST-BODY", how === "limit" ? { limit_ms: 2000 } : { signal: stop.signal }, 3000), notStarted);
    while (!events.length) await sleep(20);
    if (how === "cancel") stop.abort();
    await first;
    events.push("answered");
    await send("SECOND-BODY", {}, 0);
    await delivered("SECOND-BODY");
    assert.deepEqual(events, ["before_send FIRST-BODY", "answered", "unsent FIRST-BODY", "before_send SECOND-BODY"]);
    assert.equal(count("FIRST-BODY"), 0);
  });
}

test("the event loop blocked past the limit right before the last gate: nothing is written", { skip }, async t => {
  const sid = await seat(t);
  await assert.rejects(core.sendAgentMessage(sid, "BLOCKED-BODY", { limit_ms: 2000, before_send: async () => block(2100) }), notStarted);
  await sleep(300);
  assert.equal(count("BLOCKED-BODY"), 0);
});

test("the limit and a cancel after the first text are ignored: the submit is finished", { skip }, async t => {
  const sid = await seat(t), stop = new AbortController();
  const spawnSync_ = childProcess.spawnSync; let pasted = 0;
  t.mock.method(childProcess, "spawnSync", function (binary, args, options) {
    const out = spawnSync_(binary, args, options);
    if (Array.isArray(args) && args.join(" ").includes("paste-buffer")) { pasted++; stop.abort(); block(2100); }
    return out;
  });
  syncBuiltinESMExports(); t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const receipt = await core.sendAgentMessage(sid, "WRITTEN-BODY", { limit_ms: 2000, signal: stop.signal });
  assert.equal(receipt.schema, "aiterm.agent-dispatch.v1");
  assert.equal(pasted, 1);
  await delivered("WRITTEN-BODY");
});

test("pty_send reads aiterm/send_limit_ms; a missing or invalid value keeps its own limit", { skip }, async t => {
  assert.equal(core.sendLimitMs(undefined), core.SEND_LIMIT_MS);
  for (const bad of [0, -1, 1.5, "5", core.SEND_LIMIT_MS * 2]) assert.equal(core.sendLimitMs(bad), core.SEND_LIMIT_MS);
  assert.equal(core.sendLimitMs(5), 5);
  const sid = await seat(t, false), client = await mcp(t);
  const result = await client.callTool({ name: "pty_send", arguments: { session_id: sid, text: "META-BODY" }, _meta: { "aiterm/send_limit_ms": 500 } });
  assert.equal(result.isError, true);
  assert.equal(result._meta["aiterm/send_effect"].effect, "not_started");
  assert.equal(result._meta["aiterm/error_code"].code, "AGENT_SEND_BUSY");
});

test("a ps that never answers costs one 10 s wait and the send succeeds", { skip, timeout: 60000 }, async t => {
  darwin(t, "exec sleep 90"); // named before the launch: the seat's identities are macOS ones
  const sid = await seat(t);
  const at = performance.now();
  await core.sendAgentMessage(sid, "SLOW-PS-BODY");
  const took = performance.now() - at;
  assert.ok(took >= 10000 && took < 18000, String(took));
  await delivered("SLOW-PS-BODY");
});

// Regression (BugHub 8c23f7cd, probe.mjs): each read queued behind another caller's run, so 0.70.198 wrote the text minutes later.
test("a slow process table with other readers does not push a send past the caller's limit", { skip, timeout: 300000 }, async t => {
  darwin(t, "exec sleep 90");
  const sid = await seat(t), client = await mcp(t);
  const { readProcessTableAhead } = await import("../dist/process-runtime.js");
  let observing = true;
  t.after(() => { observing = false; });
  void (async () => { while (observing) { void readProcessTableAhead(); await sleep(500); } })();
  await sleep(1000);
  const at = performance.now();
  const result = await client.callTool({ name: "pty_send", arguments: { session_id: sid, text: "PROBE-BODY" } }, undefined, { timeout: 280000 });
  const took = performance.now() - at;
  assert.ok(!result.isError, JSON.stringify(result));
  assert.ok(took < 30000, "pty_send answered after " + Math.round(took) + " ms");
  await delivered("PROBE-BODY");
});

test("an unknown table at a limit dialog refuses with AGENT_SEND_BUSY and presses nothing", { skip, timeout: 60000 }, async t => {
  const dialog = ["OpenAI Codex", "  Approaching rate limits", "  Switch to gpt-6-luna for lower credit usage?", "",
    "› 1. Switch to gpt-6-luna", "  2. Keep current model", "  3. Keep current model (never show again)", "",
    "  Press enter to confirm or esc to go back", ""].join("\n");
  assert.ok(codexRateLimitModelSwitchDialog(dialog));
  darwin(t, "exec sleep 90");
  const sid = await seat(t, false);
  fs.writeFileSync(screen, dialog);
  await sleep(500);
  await assert.rejects(core.sendAgentMessage(sid, "DIALOG-BODY"), notStarted);
  assert.equal(lines(), "");
});

test("many fast table reads, then a harness that exits before the paste: refused", { skip, timeout: 60000 }, async t => {
  darwin(t);
  const sid = await seat(t, false);
  setTimeout(() => fs.writeFileSync(screen, IDLE), 2000); // several ready samples, each with a fast table read
  await assert.rejects(core.sendAgentMessage(sid, "DEAD-BODY", { before_send: async () => {
    assert.equal(tmuxCommand(true, "send-keys", "-t", sid, "C-d").code, 0);
    await sleep(1000);
  } }), error => /AGENT_INPUT_TARGET_UNAVAILABLE/.test(error.message) && error.sendEffect === "not_started");
  assert.equal(count("DEAD-BODY"), 0);
});

test("pty_observe answers with the process-list error and own_work with null within 30 s", { skip, timeout: 60000 }, async t => {
  darwin(t, "exec sleep 90");
  const sid = await seat(t), client = await mcp(t);
  const at = performance.now();
  const [observed, work] = await Promise.all([client.callTool({ name: "pty_observe", arguments: { session_id: sid } }), core.seatOwnWork([sid], null)]);
  assert.ok(performance.now() - at < 35000);
  assert.equal(observed.isError, true);
  assert.match(observed.content[0].text, /ETIMEDOUT/);
  assert.equal(work.get(sid).processes, null);
});

// ---- relay: fake ssh runs a terminal that records the pty_send _meta and answers after `delay` ms.
const relayLog = path.join(tmp, "relay.log"), delay = path.join(tmp, "delay"), probeDelay = path.join(tmp, "probe-delay");
const sdk = name => JSON.stringify(new URL("../node_modules/@modelcontextprotocol/sdk/dist/esm/" + name, import.meta.url).href);
const terminal = path.join(tmp, "terminal.mjs");
fs.writeFileSync(terminal, `import fs from "node:fs";
import { Server } from ${sdk("server/index.js")};
import { StdioServerTransport } from ${sdk("server/stdio.js")};
import { CallToolRequestSchema } from ${sdk("types.js")};
const s = new Server({ name: "aiterm-mcp", version: "0.70.198" }, { capabilities: { tools: {} } });
s.setRequestHandler(CallToolRequestSchema, async (r, extra) => {
  fs.appendFileSync(${JSON.stringify(relayLog)}, JSON.stringify(r.params._meta ?? {}) + "\\n");
  extra.signal.addEventListener("abort", () => fs.appendFileSync(${JSON.stringify(relayLog)}, "cancelled\\n"));
  await new Promise(done => setTimeout(done, Number(fs.readFileSync(${JSON.stringify(delay)}, "utf8"))));
  return { content: [{ type: "text", text: "terminal-answer" }], structuredContent: { schema: "aiterm.pty-send-result.v1", mode: "sent",
    session_id: "t1", event_cursor: null, wait_process: null, launch_id: null, vendor: null, harness: null, submit_residue: null } };
});
await s.connect(new StdioServerTransport());
`);
const bin = path.join(tmp, "bin");
fs.mkdirSync(bin);
fs.writeFileSync(path.join(bin, "ssh"), `#!/bin/sh
case "$*" in *"-O exit"*) exit 0;; *aiterm-probe*) [ -f '${probeDelay}' ] && sleep 1; echo posix; exit 0;; esac
exec '${process.execPath}' '${terminal}'
`, { mode: 0o755 });
process.env.PATH = bin + path.delimiter + process.env.PATH;
const relayed = () => (fs.existsSync(relayLog) ? fs.readFileSync(relayLog, "utf8").trim().split("\n") : []);
const pin = { known_hosts_file: "/k/known_hosts", identity_agent: "/run/agent.sock" };

for (const [kind, extra] of [["per-call", {}], ["warm", { user: "kite", ssh: pin }]]) {
  test("relay (" + kind + "): passes the remaining time, refuses before issue, and never not_started once issued", { skip, timeout: 60000 }, async t => {
    let working = 0;
    const client = await mcp(t, { behind: work => { working++; const done = () => { working--; }; work.then(done, done); } });
    const send = (host, limit, options) => client.callTool({ name: "pty_send", arguments: { session_id: "t1", text: "look", force: true, remote: { host: host + "-" + kind, ...extra } },
      _meta: { "aiterm/send_limit_ms": limit } }, undefined, options);
    fs.rmSync(relayLog, { force: true }); fs.writeFileSync(delay, "3500");
    const late = await send("late", 3000);
    assert.ok(!late.isError, JSON.stringify(late));
    assert.equal(late.content[0].text, "terminal-answer");
    const passed = JSON.parse(relayed()[0])["aiterm/send_limit_ms"];
    assert.ok(Number.isSafeInteger(passed) && passed > 0 && passed < 3000, String(passed));

    fs.rmSync(relayLog, { force: true }); fs.writeFileSync(delay, "0"); fs.writeFileSync(probeDelay, "");
    t.after(() => fs.rmSync(probeDelay, { force: true }));
    const refused = await send("slow", 300);
    assert.equal(working, 1, "the relay's work behind the early answer is still counted for shutdown");
    assert.equal(refused.isError, true);
    assert.equal(refused._meta["aiterm/send_effect"].effect, "not_started");
    assert.equal(refused._meta["aiterm/error_code"].code, "AGENT_SEND_BUSY");
    const stop = new AbortController();
    const cancelled = assert.rejects(send("stopped", 60000, { signal: stop.signal }));
    await sleep(200); stop.abort();
    await cancelled;
    await sleep(2500);
    assert.deepEqual(relayed(), [], "nothing was issued");

    fs.rmSync(probeDelay, { force: true }); fs.writeFileSync(delay, "20000");
    const forwarded = new AbortController();
    const issued = assert.rejects(send("forward", 60000, { signal: forwarded.signal }));
    for (let i = 0; i < 100 && !relayed().length; i++) await sleep(50);
    forwarded.abort();
    await issued;
    for (let i = 0; i < 100 && !relayed().includes("cancelled"); i++) await sleep(50);
    assert.ok(relayed().includes("cancelled"), "the caller's cancel reaches the terminal");
  });
}
