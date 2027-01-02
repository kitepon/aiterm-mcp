// cm-aiterm-elegg: Codex machine seat. The host only holds one resident `codex app-server`: its lines go unchanged to the stream file, the input file's
// lines become JSON-RPC requests, and the state is derived from the events. Fact table: docs/cm-spike-facts-20261129.md.
import "./seat-env.mjs"; // 最初のimportに置く（ADR 0121）
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { codexMachineMarker, codexMachineMarkerLine } from "../dist/codex-machine.js";
import { CodexMachineHost, parseHostArgs } from "../dist/codex-machine-host.js";
import { appendCodexInput, readCodexStream, codexMachineView, codexMachineObserverScreen, readCodexStreamLine, waitCodexInputConsumed } from "../dist/codex-machine-stream.js";
import { agentCodexMachineFilePath, codexMachineAgentArgv, codexMachineResumeArgv, codexMachineLaunchArgv, buildCodexMachineAgentCmd, codexMachinePaneObservation, isCodexMachine, endOwnLeftoverTuiCodex } from "../dist/harnesses/codex-machine.js";
import { codexAgentArgv, codexBoundTranscript, codexCursorAt, codexPaneObservation, codexResolveCursor, observeCodexDone } from "../dist/harnesses/codex.js";
import { observeSteerDone } from "../dist/steer-follow.js";
import { agentPaneObservation, isAgentTuiReady, isAgentTuiBusy, parentPaneEvidence } from "../dist/agent-screen-observation.js";
import { agentHarness, agentMetadataPath, agentsDir } from "../dist/agent-shared.js";
import { buildCodexMachineUserContent, normalizeImagePrompt } from "../dist/core.js";
import { agentResumeRecipeSchema } from "../dist/agent-lifecycle.js";

test("the observer line carries the host's state to the screen-based observers; the codex readers never see it", () => {
  assert.deepEqual(codexMachineMarker(codexMachineMarkerLine("blocked", "tool_approval")), { state: "blocked", reason: "tool_approval" });
  assert.deepEqual(codexMachinePaneObservation("[aiterm-machine] state=idle"), { state: "idle", reason: "composer_ready" });
  assert.deepEqual(codexMachinePaneObservation("[aiterm-machine] state=busy"), { state: "busy", reason: "turn_running" });
  assert.equal(codexMachinePaneObservation("[aiterm-machine] state=exited").reason, "harness_exited");
  assert.equal(codexMachinePaneObservation("› ready"), null);
  assert.deepEqual(agentPaneObservation("codex", "[aiterm-machine] state=idle"), { state: "idle", reason: "composer_ready" });
  assert.equal(isAgentTuiReady("codex", "[aiterm-machine] state=idle"), true);
  assert.equal(isAgentTuiBusy("codex", "[aiterm-machine] state=busy"), true);
  assert.equal(codexPaneObservation("[aiterm-machine] state=idle").state === "idle", false);
  assert.equal(parentPaneEvidence("codex", "[aiterm-machine] state=idle"), "ready_machine");
  assert.equal(parentPaneEvidence("codex", "[aiterm-machine] state=busy"), "busy");
  assert.equal(parentPaneEvidence("codex", "anything else"), "unknown");
});

const makeHost = (options = {}) => {
  const out = [], stream = [], states = [];
  let n = 0;
  const host = new CodexMachineHost({ toCodex: l => out.push(JSON.parse(l)), appendStream: l => stream.push(l), writeState: s => states.push(s),
    id: () => `id${++n}`, now: () => "2026-11-29T00:00:00.000Z" }, { mode: "new", thread: null, model: "gpt-6-luna", cwd: "/w", sandbox: null, ...options });
  const child = o => host.onChildLine(typeof o === "string" ? o : JSON.stringify(o));
  const last = () => states.at(-1);
  const reply = (call, result) => child({ id: call.id, result });
  /** start, answer initialize, thread/start and hooks/list */
  const ready = (hooks = []) => {
    host.start();
    reply(out[0], { userAgent: "x" });
    const open = out.find(m => m.method === "thread/start" || m.method === "thread/resume" || m.method === "thread/fork");
    reply(open, { thread: { id: "T1" }, model: "gpt-6-luna", reasoningEffort: "low" });
    reply(out.find(m => m.method === "hooks/list"), { data: [{ cwd: "/w", hooks }] });
  };
  const input = o => { const line = JSON.stringify(o); host.onInputLine(line, Buffer.byteLength(line) + 1); };
  const calls = method => out.filter(m => m.method === method);
  return { host, out, stream, states, child, last, reply, ready, input, calls };
};

test("host: start opens a thread, reports the started settings and the hooks Codex will not run, then idle (ruling c: listed, never a refusal)", () => {
  const t = makeHost();
  t.host.start();
  assert.equal(t.last().state, "starting");
  assert.equal(t.out[0].method, "initialize");
  t.reply(t.out[0], {});
  assert.deepEqual(t.out[1], { method: "initialized" });
  assert.equal(t.out[2].method, "thread/start");
  assert.equal(t.out[2].params.model, "gpt-6-luna");
  t.reply(t.out[2], { thread: { id: "T1" }, model: "gpt-6-luna", reasoningEffort: "low" });
  assert.equal(t.last().state, "starting", "idle is published with the hook list");
  t.reply(t.calls("hooks/list")[0], { data: [{ hooks: [{ key: "a:stop:0:0", eventName: "stop", trustStatus: "untrusted", enabled: true }, { key: "a:pre:0:0", eventName: "preToolUse", trustStatus: "trusted", enabled: true }] }] });
  assert.equal(t.last().state, "idle");
  assert.equal(t.last().thread_id, "T1");
  assert.deepEqual(t.last().started, { model: "gpt-6-luna", effort: "low" });
  assert.deepEqual(t.last().untrusted_hooks, [{ key: "a:stop:0:0", event: "stop", status: "untrusted" }]);
});

test("host: applied reads priority as fast, default as standard and any other service tier as unconfirmed", () => {
  for (const [serviceTier, fast] of [["priority", true], ["default", false], ["flex", null], [null, null], [undefined, null]]) {
    const t = makeHost({ mode: "resume", thread: "OLD" });
    t.host.start(); t.reply(t.out[0], {});
    t.reply(t.out[2], { thread: { id: "OLD" }, model: "gpt-6-luna", reasoningEffort: "low", serviceTier });
    t.reply(t.calls("hooks/list")[0], { data: [] });
    assert.deepEqual(t.last().applied, { model: "gpt-6-luna", effort: "low", fast }, String(serviceTier));
  }
});

test("host: resume and fork name the thread; a failed open ends the seat as exited", () => {
  const r = makeHost({ mode: "resume", thread: "OLD", sandbox: "read-only" });
  r.host.start(); r.reply(r.out[0], {});
  assert.deepEqual([r.out[2].method, r.out[2].params.threadId, r.out[2].params.sandbox], ["thread/resume", "OLD", "read-only"]);
  const f = makeHost({ mode: "fork", thread: "MAIN" });
  f.host.start(); f.reply(f.out[0], {});
  assert.deepEqual([f.out[2].method, f.out[2].params.threadId], ["thread/fork", "MAIN"]);
  f.child({ id: f.out[2].id, error: { code: -32600, message: "thread already has an active writer" } });
  assert.equal(f.last().state, "exited");
  assert.ok(f.stream.some(l => l.includes("thread_open_failed")));
});

test("host: a user line starts a turn when idle and steers the running turn otherwise; a steer the server refuses starts a turn", () => {
  const t = makeHost();
  t.ready();
  t.input({ type: "user", message: { role: "user", content: "hello" }, uuid: "u1" });
  const start = t.calls("turn/start")[0];
  assert.deepEqual([start.params.threadId, start.params.input[0].text, start.params.clientUserMessageId], ["T1", "hello", "u1"]);
  assert.equal(t.last().state, "busy");
  t.reply(start, { turn: { id: "TURN1", status: "inProgress" } });
  t.child({ method: "turn/started", params: { turn: { id: "TURN1" } } });
  t.input({ type: "user", message: { role: "user", content: "also" } });
  const steer = t.calls("turn/steer")[0];
  assert.deepEqual([steer.params.expectedTurnId, steer.params.input[0].text], ["TURN1", "also"]);
  t.child({ id: steer.id, error: { code: -32600, message: "no active turn to steer" } });
  assert.equal(t.calls("turn/start").length, 2, "the refused steer is a new turn");
  // a line that arrives while a turn/start is still unanswered waits for it
  t.input({ type: "user", message: { role: "user", content: "third" } });
  assert.equal(t.calls("turn/steer").length, 1);
  t.reply(t.calls("turn/start")[1], { turn: { id: "TURN2" } });
  assert.deepEqual(t.calls("turn/steer").map(c => c.params.input[0].text), ["also", "third"]);
});

test("host: turn/completed ends the turn (idle), records the result; a failed turn carries the error info", () => {
  const t = makeHost();
  t.ready();
  t.input({ type: "user", message: { role: "user", content: "x" } });
  t.reply(t.calls("turn/start")[0], { turn: { id: "TURN1" } });
  t.child({ method: "turn/started", params: { turn: { id: "TURN1" } } });
  assert.equal(t.last().turn_id, "TURN1");
  t.child({ method: "turn/completed", params: { turn: { id: "TURN1", status: "failed", error: { message: "limit", codexErrorInfo: "usageLimitExceeded" } } } });
  assert.equal(t.last().state, "idle");
  assert.equal(t.last().turn_id, null);
  assert.deepEqual(t.last().last_result, { at: "2026-11-29T00:00:00.000Z", status: "failed", error_info: "usageLimitExceeded" });
  t.child({ method: "turn/completed", params: { threadId: "SUBAGENT", turn: { id: "OTHER", status: "completed" } } });
  assert.equal(t.last().last_result.status, "failed", "another thread's completion is not the seat's result");
});

test("host: a server request is listed before its line reaches the stream and holds the turn until the caller answers; nothing is auto-answered or timed out", () => {
  const states = [], seen = [], out = [];
  let bytes = 0;
  const host = new CodexMachineHost({ toCodex: l => out.push(JSON.parse(l)), writeState: s => states.push(s),
    appendStream: l => { seen.push({ line: l, offset: bytes, pending: states.at(-1).pending.map(p => p.request_id) }); bytes += Buffer.byteLength(l) + 1; },
    id: () => "id", now: () => "2026-11-29T00:00:00.000Z" }, { mode: "new", thread: null, model: null, cwd: "/w", sandbox: null });
  const child = o => host.onChildLine(JSON.stringify(o));
  host.start(); child({ id: "h1", result: {} }); child({ id: "h2", result: { thread: { id: "T1" } } }); child({ id: "h3", result: { data: [] } });
  const line = JSON.stringify({ id: 7, method: "item/commandExecution/requestApproval", params: { command: "touch x" } });
  child(JSON.parse(line));
  const item = seen.at(-1);
  assert.deepEqual(item.pending, ["7"], "listed first");
  assert.equal(states.at(-1).state, "blocked");
  assert.equal(states.at(-1).reason, "tool_approval");
  assert.deepEqual([states.at(-1).pending[0].stream_offset, states.at(-1).pending[0].stream_end], [item.offset, item.offset + Buffer.byteLength(line) + 1]);
  assert.equal(out.filter(m => m.id === 7).length, 0, "no answer by the host");
  const input = o => { const text = JSON.stringify(o); host.onInputLine(text, Buffer.byteLength(text) + 1); };
  input({ type: "response", request_id: "9", result: {} });
  assert.ok(seen.some(s => s.line.includes("no such pending request")));
  input({ type: "response", request_id: "7", result: { decision: "accept" } });
  assert.deepEqual(out.at(-1), { id: 7, result: { decision: "accept" } });
  assert.equal(states.at(-1).pending.length, 0);
  assert.equal(states.at(-1).state, "idle");
  child({ id: "q1", method: "item/tool/requestUserInput", params: { questions: [] } });
  assert.equal(states.at(-1).reason, "unknown_dialog");
  child({ method: "serverRequest/resolved", params: { requestId: "q1" } });
  assert.equal(states.at(-1).pending.length, 0);
});

test("host: interrupt, goal and overrides are control lines answered on the stream; overrides apply from the next turn (ruling a)", () => {
  const t = makeHost();
  t.ready();
  t.input({ type: "control", request_id: "c0", request: { subtype: "interrupt" } });
  assert.ok(t.stream.at(-1).includes('"no_active_turn"'), "nothing to interrupt is an answer, not a silence");
  t.input({ type: "control", request_id: "c1", request: { subtype: "set_overrides", model: "gpt-6-sol", effort: "high", serviceTier: "priority" } });
  assert.deepEqual(JSON.parse(t.stream.at(-1)), { aiterm: "control_response", request_id: "c1", ok: true, result: { applies_from: "next_turn", overrides: { model: "gpt-6-sol", effort: "high", serviceTier: "priority" } } });
  t.input({ type: "user", message: { role: "user", content: "go" } });
  const start = t.calls("turn/start")[0].params;
  assert.deepEqual([start.model, start.effort, start.serviceTier], ["gpt-6-sol", "high", "priority"]);
  t.reply(t.calls("turn/start")[0], { turn: { id: "TURN1" } });
  t.input({ type: "control", request_id: "c2", request: { subtype: "set_overrides", model: "gpt-6-luna" } });
  assert.equal(t.calls("turn/start").length, 1, "a running turn is not touched by an override");
  t.input({ type: "control", request_id: "c3", request: { subtype: "interrupt" } });
  assert.deepEqual(t.calls("turn/interrupt")[0].params, { threadId: "T1", turnId: "TURN1" });
  t.child({ id: t.calls("turn/interrupt")[0].id, result: {} });
  assert.deepEqual(JSON.parse(t.stream.at(-1)), { aiterm: "control_response", request_id: "c3", ok: true, result: {} });
  t.input({ type: "control", request_id: "g1", request: { subtype: "goal", method: "thread/goal/set", params: { objective: "o", status: "active", threadId: "OTHER" } } });
  assert.deepEqual(t.calls("thread/goal/set")[0].params, { objective: "o", status: "active", threadId: "T1" }, "the goal is always this host's thread");
  t.input({ type: "control", request_id: "g2", request: { subtype: "goal", method: "config/value/write", params: {} } });
  assert.equal(JSON.parse(t.stream.at(-1)).ok, false);
  t.input({ type: "control", request_id: "x", request: { subtype: "nope" } });
  assert.equal(JSON.parse(t.stream.at(-1)).ok, false);
});

test("host: an interrupt with end_commands terminates what that turn left running and nothing else; a plain one only interrupts", () => {
  for (const end of [false, true]) {
    const t = makeHost();
    t.ready();
    const started = (turnId, id) => t.child({ method: "item/started", params: { threadId: "T1", turnId, item: { type: "commandExecution", id } } });
    t.input({ type: "user", message: { role: "user", content: "go" } });
    t.reply(t.calls("turn/start")[0], { turn: { id: "TURN1" } });
    started("TURN1", "mine");
    t.input({ type: "control", request_id: "c", request: { subtype: "interrupt", ...(end ? { end_commands: true } : {}) } });
    t.reply(t.calls("turn/interrupt")[0], {});
    if (!end) { assert.equal(t.calls("thread/backgroundTerminals/list").length, 0); continue; }
    t.reply(t.calls("thread/backgroundTerminals/list")[0], { data: [{ itemId: "earlier", processId: "1" }, { itemId: "mine", processId: "2" }] });
    assert.deepEqual(t.calls("thread/backgroundTerminals/terminate").map(call => call.params), [{ threadId: "T1", processId: "2" }]);
  }
});

test("host: plan mode is a per-turn collaborationMode carrying the model; it is what offers the question tool", () => {
  const t = makeHost();
  t.ready();
  t.input({ type: "control", request_id: "m", request: { subtype: "set_overrides", mode: "plan", effort: "low" } });
  t.input({ type: "user", message: { role: "user", content: "ask" } });
  const p = t.calls("turn/start")[0].params;
  assert.deepEqual(p.collaborationMode, { mode: "plan", settings: { model: "gpt-6-luna", reasoning_effort: "low" } });
  assert.equal(p.mode, undefined);
});

test("host: the first prompt is the first turn once the thread is ready; a line sent before that waits", () => {
  const t = makeHost();
  t.host.firstPrompt = "first";
  t.host.start(); t.reply(t.out[0], {});
  t.input({ type: "user", message: { role: "user", content: "early" } });
  assert.equal(t.calls("turn/start").length, 0);
  t.reply(t.out[2], { thread: { id: "T1" } });
  assert.deepEqual(t.calls("turn/start").map(c => c.params.input[0].text), ["first"]);
  t.reply(t.calls("turn/start")[0], { turn: { id: "TURN1" } });
  assert.deepEqual(t.calls("turn/start").map(c => c.params.input[0].text), ["first"]);
  assert.deepEqual(t.calls("turn/steer").map(c => c.params.input[0].text), ["early"], "the waiting line joins the turn the first prompt started");
});

test("host: app-server's lines reach the stream unchanged, and the child exiting ends the seat", () => {
  const t = makeHost();
  t.ready();
  const odd = '{"method":"x","params":{"t":"日本語 ✓"}}';
  t.child(odd); t.child("not json");
  assert.ok(t.stream.includes(odd) && t.stream.includes("not json"));
  t.host.onChildExit();
  assert.equal(t.last().state, "exited");
  assert.equal(t.last().exited, true);
});

// ---- argv ----
const meta = (extra = {}) => ({ kind: "codex", aiterm_session: "cseat1", launch_id: "a".repeat(32), cwd: "/w", codex_home: "/home/x/.codex", hook_route: "shared_codex_home",
  vendor_session_id: "12345678-1234-1234-1234-123456789abc", agent_executable: "/bin/codex",
  agent_role: "subagent", parent_session_id: "host-root", delegation_depth: 1, lineage: "host-root>codex:cseat1", delegation_allowed: true, ...extra });

test("machine argv: host files and flags first, then codex's own -c overrides and app-server; the model goes to the thread, not to argv", () => {
  const m = meta({ codex_harness: "codex-machine" });
  const tui = codexAgentArgv("/bin/codex", "gpt-6-luna", "low", null, m);
  const machine = codexMachineAgentArgv("/bin/codex", "gpt-6-luna", "low", null, m);
  assert.match(machine[1], /codex-machine-host\.js$/);
  const dash = machine.indexOf("--");
  for (const flag of ["--stream-file", "--input-file", "--state-file", "--mode", "--cwd", "--model"]) assert.ok(machine.slice(0, dash).includes(flag), flag);
  assert.equal(machine[machine.indexOf("--mode") + 1], "new");
  assert.equal(machine[machine.indexOf("--model") + 1], "gpt-6-luna");
  const server = machine.slice(dash + 1);
  // Windows runs a script wrapper through its shell (windowsAgentArgv), so only the tokens are compared there.
  if (process.platform !== "win32") assert.equal(server[0], "/bin/codex");
  assert.equal(server.at(-1), "app-server");
  const has = text => server.some(token => token.includes(text));
  assert.ok(!server.includes("-m"));
  assert.ok(has("service_tier=default") && has("model_reasoning_effort=low"));
  // developer_instructions travels in a 0600 file -> JSON-RPC developerInstructions (never in argv, avoiding Windows CreateProcessW 32,767-char limit).
  assert.ok(!has("developer_instructions="), "developer_instructions must not be inlined in codex-machine argv");
  const devFileIdx = machine.indexOf("--developer-instructions-file");
  assert.ok(devFileIdx > 0 && devFileIdx < dash, "--developer-instructions-file must precede --");
  assert.ok(machine[devFileIdx + 1].endsWith(".codex-machine-state.json.developer-instructions"));
  const expectedDev = tui.find(a => a.startsWith("developer_instructions=")).slice("developer_instructions=".length);
  assert.equal(fs.readFileSync(machine[devFileIdx + 1], "utf8"), expectedDev);
  for (let i = 1; i < tui.length; i++) if (tui[i - 1] === "-c" && !tui[i].startsWith("developer_instructions=")) assert.ok(has(tui[i]), tui[i]);
  // Large 45 KiB caller prompt stays well under Windows CreateProcessW 32,767-char command-line limit.
  const bigPromptFile = path.join(os.tmpdir(), `aiterm-big-caller-${process.pid}.txt`);
  fs.writeFileSync(bigPromptFile, "A".repeat(45 * 1024), { mode: 0o600 });
  const bigCmd = buildCodexMachineAgentCmd("/bin/codex", "gpt-6-luna", "low", null, meta({ codex_harness: "codex-machine", codex_caller_prompt_file: bigPromptFile }));
  assert.ok(bigCmd.length < 4096, `expected short command line under 32,767 chars, got ${bigCmd.length}`);
  fs.rmSync(bigPromptFile, { force: true });
  const resumed = codexMachineResumeArgv("/bin/codex", "gpt-6-luna", "low", m);
  assert.equal(resumed[resumed.indexOf("--mode") + 1], "resume");
  assert.equal(resumed[resumed.indexOf("--thread") + 1], m.vendor_session_id);
  const fork = codexMachineLaunchArgv("/bin/codex", "gpt-6-luna", "low", null, meta({ codex_harness: "codex-machine", write_scope: "read-only", fork_of: { session_id: "m", vendor_session_id: "99999999-1234-1234-1234-123456789abc", write_ban: { path: "/w", method: "landlock" } } }));
  assert.equal(fork[fork.indexOf("--mode") + 1], "fork");
  assert.equal(fork[fork.indexOf("--thread") + 1], "99999999-1234-1234-1234-123456789abc");
  assert.equal(fork[fork.indexOf("--sandbox") + 1], "read-only");
  assert.match(buildCodexMachineAgentCmd("/bin/codex", "gpt-6-luna", "low", null, m), /^'[^']*node[^']*' '[^']*codex-machine-host\.js' --stream-file '/);
  assert.equal(isCodexMachine(m), true);
  assert.equal(isCodexMachine(meta()), false);
  assert.equal(agentHarness(m), "codex-machine");
  assert.equal(agentHarness(meta()), "codex-cli");
  assert.equal(agentHarness("codex"), "codex-cli");
  const parts = parseHostArgs(["--stream-file", "/s", "--", "codex", "app-server"]);
  assert.deepEqual([parts.flag("--stream-file"), parts.codex], ["/s", ["codex", "app-server"]]);
});

test("the resume recipe keeps the Codex machine harness and rejects other values", () => {
  const base = { schema: "aiterm.agent-resume.v1", launch_id: "b".repeat(32), kind: "codex", vendor_session_id: "12345678-1234-1234-1234-123456789abc",
    executable: "/bin/codex", cwd: "/w", configuration_root: "/c", model: "gpt-6-luna", reasoning_effort: "low", fast: false, environment: {} };
  assert.equal(agentResumeRecipeSchema.parse({ ...base, harness: "codex-machine" }).harness, "codex-machine");
  assert.equal(agentResumeRecipeSchema.parse(base).harness, undefined);
  assert.throws(() => agentResumeRecipeSchema.parse({ ...base, harness: "codex-cli" }));
});

test("ruling d: only a TUI codex that names this exact thread is ended before a machine resume; the host, app-server and other threads are never touched", () => {
  const thread = "12345678-1234-1234-1234-123456789abc";
  const row = (pid, command) => ({ pid, process_group_id: pid, started_identity: "t", argv_digest: "d".repeat(64), parent_pid: 1, cpu_seconds: 0, command, stopped: false });
  assert.equal(endOwnLeftoverTuiCodex(undefined, []), 0);
  const rows = [row(900001, `/bin/codex resume ${thread} --cd /w`), row(900002, `node codex-machine-host.js --thread ${thread} -- /bin/codex app-server`),
    row(900003, `/bin/codex app-server --thread ${thread}`), row(900004, "/bin/codex resume 99999999-1234-1234-1234-123456789abc"), row(900005, `/usr/bin/vim ${thread}`)];
  const killed = [];
  rows.push(row(900006, `/bin/codex resume ${thread}`)); // the same thread inside a container (another PID namespace)
  assert.equal(endOwnLeftoverTuiCodex(thread, rows, target => killed.push(target.pid), pid => pid !== 900006), 1);
  assert.deepEqual(killed, [900001]);
});

// ---- the stream module: a real seat's files in the isolated state dir ----
const seat = () => ({ aiterm_session: "tcstream", launch_id: "c".repeat(32) });
const place = (s, kind, text) => { fs.mkdirSync(agentsDir(), { recursive: true }); fs.writeFileSync(agentCodexMachineFilePath(s.aiterm_session, s.launch_id, kind), text); };
const stateOf = (extra = {}) => JSON.stringify({ schema: "aiterm.codex-machine-state.v1", state: "idle", reason: null, pending: [], input_bytes_consumed: 0, thread_id: "T", turn_id: null, last_result: null, exited: false, at: "t1", ...extra });

test("stream_read returns whole lines unchanged with an opaque cursor and refuses another launch's cursor; the pending request's line is read back by byte offset", async () => {
  const s = seat();
  const odd = '{"t":"日本語"}';
  place(s, "stream", `{"a":1}\n${odd}\n{"partial`);
  place(s, "state", stateOf({ state: "blocked", reason: "tool_approval" }));
  const read = await readCodexStream(s, {});
  assert.deepEqual(read.lines, ['{"a":1}', odd]);
  assert.equal(read.at_end, true);
  await assert.rejects(readCodexStream(s, { cursor: `${"d".repeat(32)}:0` }), /STREAM_CURSOR_STALE/);
  assert.equal(readCodexStreamLine(s, 8), odd);
  assert.equal(codexMachineObserverScreen(s), "[aiterm-machine] state=blocked reason=tool_approval");
  assert.equal(codexMachineView(s).state, "blocked");
  fs.rmSync(agentCodexMachineFilePath(s.aiterm_session, s.launch_id, "state"));
  assert.equal(codexMachineView(s).state, "starting");
});

test("stream_send accepts only the three input shapes, fills a missing uuid / request_id, and answers only a request that is pending", async () => {
  const s = { aiterm_session: "tcsend", launch_id: "f".repeat(32) };
  place(s, "state", stateOf({ pending: [{ request_id: "7", method: "item/commandExecution/requestApproval", stream_offset: 0, stream_end: 1 }] }));
  place(s, "input", "");
  const items = appendCodexInput(s, [{ type: "user", message: { role: "user", content: "hi" } }, { type: "control", request: { subtype: "interrupt" } },
    { type: "response", request_id: "7", result: { decision: "decline" } }]);
  assert.match(items[0].uuid, /^[0-9a-f-]{36}$/);
  assert.match(items[1].request_id, /^aiterm-/);
  const written = fs.readFileSync(agentCodexMachineFilePath(s.aiterm_session, s.launch_id, "input"), "utf8").trim().split("\n").map(l => JSON.parse(l));
  assert.deepEqual(written.map(w => w.type), ["user", "control", "response"]);
  assert.throws(() => appendCodexInput(s, [{ type: "response", request_id: "8", result: {} }]), /STREAM_REQUEST_NOT_PENDING/);
  assert.throws(() => appendCodexInput(s, [{ type: "control", request: { subtype: "config" } }]), /STREAM_INPUT_INVALID/);
  assert.throws(() => appendCodexInput(s, [{ type: "control_request", request: { subtype: "interrupt" } }]), /STREAM_INPUT_INVALID/, "a Claude control line is not Codex's");
  assert.throws(() => appendCodexInput(s, [{ type: "user", message: { role: "user", content: "" } }]), /STREAM_INPUT_INVALID/);
  place(s, "state", stateOf({ state: "exited", exited: true }));
  assert.throws(() => appendCodexInput(s, [{ type: "user", message: { role: "user", content: "x" } }]), /STREAM_SEAT_NOT_RUNNING/);
  place(s, "state", stateOf({ input_bytes_consumed: 100 }));
  assert.equal(await waitCodexInputConsumed(s, 100, 20), true);
  assert.equal(await waitCodexInputConsumed(s, 200, 20), false);
});

test("observeCodexDone reports harness codex-machine for machine seats and codex-cli for TUI seats", async () => {
  const base = {
    schema: "aiterm.agent-session.v1",
    aiterm_session: "tcwait-absent",
    launch_id: "e".repeat(32),
    kind: "codex",
    cwd: "/w",
    started_at: "2026-11-29T00:00:00.000Z",
    codex_home: "/tmp/nonexistent-codex-home",
  };
  const machineObs = await observeCodexDone({ ...base, codex_harness: "codex-machine" }, 0, 0);
  assert.equal(machineObs.schema, "aiterm.agent-wait-result.v1");
  assert.equal(machineObs.vendor, "codex");
  assert.equal(machineObs.harness, "codex-machine");
  assert.equal(machineObs.outcome, "closed");

  const tuiObs = await observeCodexDone(base, 0, 0);
  assert.equal(tuiObs.vendor, "codex");
  assert.equal(tuiObs.harness, "codex-cli");
  assert.equal(tuiObs.outcome, "closed");
});

test("host: revert, compact, review and read-only query controls forward on this thread only and reject disallowed methods", () => {
  const t = makeHost();
  t.ready();

  // revert requires beforeTurnId
  t.input({ type: "control", request_id: "rv-bad", request: { subtype: "revert" } });
  assert.equal(JSON.parse(t.stream.at(-1)).ok, false);
  t.input({ type: "control", request_id: "rv-ok", request: { subtype: "revert", beforeTurnId: "turn-9" } });
  const rv = t.calls("thread/revert").at(-1);
  assert.deepEqual(rv.params, { threadId: "T1", beforeTurnId: "turn-9" });
  t.reply(rv, {});
  assert.equal(JSON.parse(t.stream.at(-1)).ok, true);

  // compact
  t.input({ type: "control", request_id: "cp-ok", request: { subtype: "compact" } });
  const cp = t.calls("thread/compact/start").at(-1);
  assert.deepEqual(cp.params, { threadId: "T1" });
  t.reply(cp, {});
  assert.equal(JSON.parse(t.stream.at(-1)).ok, true);

  // review pins threadId, marks seat busy, and preserves its turnId across nested/other-thread turn/started so turn/completed settles idle
  t.input({ type: "control", request_id: "rw-ok", request: { subtype: "review", target: { type: "uncommittedChanges" }, params: { threadId: "OTHER" } } });
  const rw = t.calls("review/start").at(-1);
  assert.deepEqual(rw.params, { threadId: "T1", target: { type: "uncommittedChanges" } });
  t.reply(rw, { reviewThreadId: "R1", turn: { id: "rev-1" } });
  assert.equal(JSON.parse(t.stream.at(-1)).result.reviewThreadId, "R1");
  assert.equal(t.last().state, "busy");
  t.child({ method: "turn/started", params: { threadId: "SUB-THREAD", turn: { id: "sub-turn" } } });
  t.child({ method: "turn/started", params: { threadId: "T1", turn: { id: "rev-inner" } } });
  t.child({ method: "turn/completed", params: { threadId: "T1", turn: { id: "rev-1", status: "completed" } } });
  assert.equal(t.last().state, "idle");

  // query allow-list, threadId pinning (including hooks/list without cwds & mcpServerStatus/list), cwd pinning, and refusal
  t.input({ type: "control", request_id: "q-tr", request: { subtype: "query", method: "thread/read", params: { threadId: "OTHER" } } });
  assert.equal(t.calls("thread/read").at(-1).params.threadId, "T1");
  t.input({ type: "control", request_id: "q-sk", request: { subtype: "query", method: "skills/list", params: { cwds: ["/other"] } } });
  assert.deepEqual(t.calls("skills/list").at(-1).params, { cwds: ["/w"] });
  t.input({ type: "control", request_id: "q-hk", request: { subtype: "query", method: "hooks/list", params: { threadId: "OTHER", cwds: ["/other"] } } });
  assert.deepEqual(t.calls("hooks/list").at(-1).params, { threadId: "T1" });
  t.input({ type: "control", request_id: "q-mcp", request: { subtype: "query", method: "mcpServerStatus/list", params: { threadId: "OTHER" } } });
  assert.deepEqual(t.calls("mcpServerStatus/list").at(-1).params, { threadId: "T1" });
  t.input({ type: "control", request_id: "q-ml", request: { subtype: "query", method: "model/list" } });
  assert.equal(t.calls("model/list").length, 1);
  t.input({ type: "control", request_id: "q-deny", request: { subtype: "query", method: "thread/delete" } });
  assert.equal(JSON.parse(t.stream.at(-1)).ok, false);
  assert.equal(t.calls("thread/delete").length, 0);
});

test("stream_send accepts revert, compact, review and query control subtypes", () => {
  const s = { aiterm_session: "tcctrl", launch_id: "9".repeat(32) };
  place(s, "state", stateOf());
  place(s, "input", "");
  const items = appendCodexInput(s, [
    { type: "control", request: { subtype: "revert", beforeTurnId: "t1" } },
    { type: "control", request: { subtype: "compact" } },
    { type: "control", request: { subtype: "review", target: { type: "uncommittedChanges" } } },
    { type: "control", request: { subtype: "query", method: "model/list" } },
  ]);
  assert.equal(items.length, 4);
  assert.throws(() => appendCodexInput(s, [{ type: "control", request: { subtype: "delete_everything" } }]), /STREAM_INPUT_INVALID/);
});

test("reverted_rollout validates successor session header, keeps pre-revert cursor on pre-revert rollout, and observes post-revert turns on successor", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aiterm-revert-rollout-"));
  const sessionsDir = path.join(root, "sessions", "2026", "11", "29");
  fs.mkdirSync(sessionsDir, { recursive: true });
  const tid = "01a22500-0000-7000-8000-000000000104";
  const otherTid = "01a22500-0000-7000-8000-000000009999";
  const prevRollout = path.join(sessionsDir, `rollout-2026-11-29T10-00-00-${tid}.jsonl`);
  const fakeSuccessor = path.join(sessionsDir, `rollout-2026-11-29T10-01-00-${tid}_fake.jsonl`);
  const realSuccessor = path.join(sessionsDir, `rollout-2026-11-29T10-02-00-${tid}_real.jsonl`);

  const header = id => JSON.stringify({ type: "session_meta", payload: { id, cwd: root, originator: "aiterm_codex_machine", cli_version: "0.172.0" } }) + "\n";
  const doneLine = (turnId, msg) => JSON.stringify({ type: "event_msg", payload: { type: "task_complete", turn_id: turnId, last_agent_message: msg } }) + "\n";

  // Make prevRollout larger than initial realSuccessor, and give fakeSuccessor a strictly newer mtime than prevRollout.
  const pad = JSON.stringify({ type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "x".repeat(400) }] } }) + "\n";
  fs.writeFileSync(prevRollout, header(tid) + pad);
  const overlappingPreCursor = Buffer.byteLength(header(tid), "utf8");
  const preRevertCursor = fs.statSync(prevRollout).size;
  fs.writeFileSync(fakeSuccessor, header(otherTid) + doneLine("turn-wrong", "WRONG"));
  const tOld = new Date("2026-11-29T10:00:00.000Z");
  const tFuture = new Date("2026-11-29T10:05:00.000Z");
  fs.utimesSync(prevRollout, tOld, tOld);
  fs.utimesSync(fakeSuccessor, tFuture, tFuture);

  const s = { aiterm_session: "tcrev", launch_id: "a".repeat(32) };
  const m = {
    schema: "aiterm.agent-session.v1",
    aiterm_session: s.aiterm_session,
    launch_id: s.launch_id,
    kind: "codex",
    codex_harness: "codex-machine",
    hook_route: "shared_codex_home",
    cwd: root,
    created_at: "2026-11-29T00:00:00.000Z",
    started_at: "2026-11-29T00:00:00.000Z",
    codex_home: root,
    vendor_session_id: tid,
  };
  fs.mkdirSync(agentsDir(), { recursive: true });
  fs.writeFileSync(agentMetadataPath(m.aiterm_session, m.launch_id), JSON.stringify(m));

  try {
    // 1. Fresh seat (no resume proof): matching filename with mismatched session header and strictly newer mtime must be rejected,
    // and fallback must NOT rediscover fakeSuccessor.
    place(s, "state", stateOf({ reverted_rollout: { path: fakeSuccessor, prev_path: prevRollout, thread_id: tid, base_cursor: preRevertCursor + 1, history: [{ path: prevRollout, base_cursor: 0, end_cursor: preRevertCursor }], at: "t2" } }));
    assert.equal(codexBoundTranscript(m), prevRollout);

    // 2. Validated successor switches codexBoundTranscript, and a TUI seat is unaffected.
    fs.writeFileSync(realSuccessor, header(tid));
    place(s, "state", stateOf({
      reverted_rollout: {
        path: realSuccessor,
        prev_path: prevRollout,
        thread_id: tid,
        base_cursor: preRevertCursor + 1,
        history: [{ path: prevRollout, base_cursor: 0, end_cursor: preRevertCursor }],
        at: "t3",
      },
    }));
    assert.equal(codexBoundTranscript(m), realSuccessor);
    const postRevertCursor = codexCursorAt(m, realSuccessor, fs.statSync(realSuccessor).size);
    const tuiMeta = { ...m, codex_harness: undefined };
    assert.notEqual(codexBoundTranscript(tuiMeta), fakeSuccessor);

    // 3a. Overlapping byte offset (pre-revert cursor <= realSuccessor size) stays bound to prevRollout and does NOT read realSuccessor's completion.
    fs.appendFileSync(realSuccessor, doneLine("turn-post", "POST_OK"));
    assert.ok(overlappingPreCursor <= fs.statSync(realSuccessor).size);
    const overlapObs = await observeCodexDone(m, 0, overlappingPreCursor);
    assert.equal(overlapObs.outcome, "running", "overlapping pre-revert cursor must stay on prevRollout");

    // 3b. Pre-revert cursor initially > realSuccessor size stays bound to prevRollout even after realSuccessor grows past it.
    assert.ok(preRevertCursor > fs.statSync(realSuccessor).size);
    const preSmallObs = await observeCodexDone(m, 0, preRevertCursor);
    assert.equal(preSmallObs.outcome, "running");
    fs.appendFileSync(realSuccessor, pad + pad + doneLine("turn-post-2", "POST2_OK"));
    assert.ok(fs.statSync(realSuccessor).size > preRevertCursor);
    const preGrownObs = await observeCodexDone(m, 0, preRevertCursor);
    assert.equal(preGrownObs.outcome, "running", "growing successor must not flip a pre-revert cursor to the successor");

    // 3c. Timed switch-poll isolation: a pre-revert waiter running past CODEX_SWITCH_CHECK_MS (3s) at EOF stays pinned to prevRollout.
    const tNewer = new Date("2026-11-29T10:10:00.000Z");
    fs.utimesSync(realSuccessor, tNewer, tNewer);
    const preTimedObs = await observeCodexDone(m, 3.3, preRevertCursor);
    assert.equal(preTimedObs.outcome, "timeout", "pinned pre-revert waiter must not switch to successor after switchCheckAt");

    // 4. A post-revert waiter opened with the post-revert logical cursor observes the new turn completion on realSuccessor.
    const postObs = await observeCodexDone(m, 0, postRevertCursor);
    assert.equal(postObs.outcome, "done");
    assert.equal(postObs.turn_id, "turn-post");
    assert.equal(postObs.vendor, "codex");
  } finally {
    try { fs.rmSync(agentMetadataPath(m.aiterm_session, m.launch_id)); } catch {}
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("in-flight revert during observeCodexDone and observeSteerDone keeps explicit pre-revert cursors on the original rollout past the switch interval", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aiterm-codex-inflight-rev-"));
  const sessionsDir = path.join(root, "sessions", "2026", "11", "29");
  fs.mkdirSync(sessionsDir, { recursive: true });
  const tid = "01a22600-0000-7000-8000-000000000001";
  const prevRollout = path.join(sessionsDir, `rollout-2026-11-29T10-00-00-${tid}.jsonl`);
  const successor = path.join(sessionsDir, `rollout-2026-11-29T10-02-00-${tid}_rev1.jsonl`);

  const header = id => JSON.stringify({ type: "session_meta", payload: { id, cwd: root, originator: "aiterm_codex_machine", cli_version: "0.172.0" } }) + "\n";
  const startedLine = turnId => JSON.stringify({ type: "event_msg", payload: { type: "task_started", turn_id: turnId } }) + "\n";
  const doneLine = (turnId, msg) => JSON.stringify({ type: "event_msg", payload: { type: "task_complete", turn_id: turnId, last_agent_message: msg } }) + "\n";

  fs.writeFileSync(prevRollout, header(tid) + startedLine("turn-pre"));
  const preCursor = fs.statSync(prevRollout).size;

  const s = { aiterm_session: "tcifrev", launch_id: "b".repeat(32) };
  const m = {
    schema: "aiterm.agent-session.v1",
    aiterm_session: s.aiterm_session,
    launch_id: s.launch_id,
    kind: "codex",
    codex_harness: "codex-machine",
    hook_route: "shared_codex_home",
    cwd: root,
    created_at: "2026-11-29T00:00:00.000Z",
    started_at: "2026-11-29T00:00:00.000Z",
    codex_home: root,
    vendor_session_id: tid,
  };
  fs.mkdirSync(agentsDir(), { recursive: true });
  fs.writeFileSync(agentMetadataPath(m.aiterm_session, m.launch_id), JSON.stringify(m));
  // Start with NO reverted_rollout published yet: an explicit codex-machine cursor is pinned from wait start (zero TOCTOU window),
  // whereas an equivalent TUI seat keeps pinned=false so TUI /new conversation-switch behavior is preserved.
  place(s, "state", stateOf({ state: "busy", thread_id: tid, turn_id: "turn-pre" }));
  assert.deepEqual(codexResolveCursor(m, preCursor), { transcript: prevRollout, offset: preCursor, pinned: true });
  assert.deepEqual(codexResolveCursor({ ...m, codex_harness: undefined }, preCursor), { transcript: prevRollout, offset: preCursor, pinned: false });

  const steerEntry = {
    schema: "aiterm.agent-steer.v1",
    steer_id: "s".repeat(32),
    session_id: m.aiterm_session,
    launch_id: m.launch_id,
    at: new Date().toISOString(),
    event_cursor: preCursor,
    boundary: preCursor,
    unit: "byte",
    needle: "inflight steer",
  };
  let plainCalled = false;

  try {
    const doneWait = observeCodexDone(m, 3.4, preCursor);
    const steerWait = observeSteerDone(m, steerEntry, 5.4, {
      plain: async (cursor, remaining) => {
        plainCalled = true;
        return observeCodexDone(m, remaining, cursor);
      },
    });

    // While both waits are in flight, publish the revert and append a completion to the successor rollout.
    await new Promise(resolve => setTimeout(resolve, 200));
    fs.writeFileSync(successor, header(tid) + doneLine("turn-post-inflight", "POST_INFLIGHT"));
    const future = new Date("2026-11-29T10:10:00.000Z");
    fs.utimesSync(successor, future, future);
    place(s, "state", stateOf({
      state: "idle",
      thread_id: tid,
      turn_id: null,
      reverted_rollout: {
        path: successor,
        prev_path: prevRollout,
        thread_id: tid,
        base_cursor: preCursor + 1,
        history: [{ path: prevRollout, base_cursor: 0, end_cursor: preCursor }],
        at: "t-inflight",
      },
    }));

    const [doneObs, steerObs] = await Promise.all([doneWait, steerWait]);
    assert.equal(doneObs.outcome, "timeout", "in-flight observeCodexDone must not switch to successor after mid-flight revert");
    assert.equal(steerObs.outcome, "timeout", "in-flight observeSteerDone must not switch to successor after mid-flight revert");
    assert.equal(plainCalled, false, "in-flight observeSteerDone must not delegate to plain on successor rollout");
  } finally {
    try { fs.rmSync(agentMetadataPath(m.aiterm_session, m.launch_id)); } catch {}
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("startup cursor resolution uses one consistent state snapshot and ignores unpublished on-disk successors", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aiterm-codex-startup-rev-"));
  const sessionsDir = path.join(root, "sessions", "2026", "11", "29");
  fs.mkdirSync(sessionsDir, { recursive: true });
  const tid = "01a22700-0000-7000-8000-000000000001";
  const prevRollout = path.join(sessionsDir, `rollout-2026-11-29T10-00-00-${tid}.jsonl`);
  const successor = path.join(sessionsDir, `rollout-2026-11-29T10-02-00-${tid}_rev1.jsonl`);

  const header = id => JSON.stringify({ type: "session_meta", payload: { id, cwd: root, originator: "aiterm_codex_machine", cli_version: "0.172.0" } }) + "\n";
  const doneLine = (turnId, msg) => JSON.stringify({ type: "event_msg", payload: { type: "task_complete", turn_id: turnId, last_agent_message: msg } }) + "\n";

  fs.writeFileSync(prevRollout, header(tid));
  const preCursor = fs.statSync(prevRollout).size;
  // Successor with matching session header and strictly newer mtime is already on disk before host publishes reverted_rollout.
  fs.writeFileSync(successor, header(tid) + doneLine("turn-post-startup", "POST_STARTUP"));
  const tOld = new Date("2026-11-29T10:00:00.000Z");
  const tNewer = new Date("2026-11-29T10:10:00.000Z");
  fs.utimesSync(prevRollout, tOld, tOld);
  fs.utimesSync(successor, tNewer, tNewer);

  const s = { aiterm_session: "tcstartrev", launch_id: "c".repeat(32) };
  const statePath = agentCodexMachineFilePath(s.aiterm_session, s.launch_id, "state");
  const m = {
    schema: "aiterm.agent-session.v1",
    aiterm_session: s.aiterm_session,
    launch_id: s.launch_id,
    kind: "codex",
    codex_harness: "codex-machine",
    hook_route: "shared_codex_home",
    cwd: root,
    created_at: "2026-11-29T00:00:00.000Z",
    started_at: "2026-11-29T00:00:00.000Z",
    codex_home: root,
    vendor_session_id: tid,
  };
  fs.mkdirSync(agentsDir(), { recursive: true });
  fs.writeFileSync(agentMetadataPath(m.aiterm_session, m.launch_id), JSON.stringify(m));

  const revertedState = stateOf({
    state: "idle",
    thread_id: tid,
    rollout_path: successor,
    reverted_rollout: {
      path: successor,
      prev_path: prevRollout,
      thread_id: tid,
      base_cursor: preCursor + 1,
      history: [{ path: prevRollout, base_cursor: 0, end_cursor: preCursor }],
      at: "t-startup-race",
    },
  });

  try {
    // Case A: state has rollout_path=prevRollout and no reverted_rollout yet; publish revert right after the first state read.
    place(s, "state", stateOf({ state: "busy", thread_id: tid, rollout_path: prevRollout }));
    let stateReads = 0;
    const readAndPublishRevert = file => {
      const content = fs.readFileSync(file, "utf8");
      if (path.resolve(file) === path.resolve(statePath)) {
        stateReads++;
        if (stateReads === 1) place(s, "state", revertedState);
      }
      return content;
    };
    const resWithRolloutPath = codexResolveCursor(m, preCursor, readAndPublishRevert);
    assert.equal(stateReads, 1, "codexResolveCursor must read codex-machine-state.json exactly once");
    assert.deepEqual(resWithRolloutPath, { transcript: prevRollout, offset: preCursor, pinned: true });

    // Case B: even without rollout_path in pre-revert state, publishing revert during resolution must not pick successor.
    place(s, "state", stateOf({ state: "busy", thread_id: tid }));
    stateReads = 0;
    const resWithoutRolloutPath = codexResolveCursor(m, preCursor, readAndPublishRevert);
    assert.equal(stateReads, 1, "codexResolveCursor must still read state once without rollout_path");
    assert.deepEqual(resWithoutRolloutPath, { transcript: prevRollout, offset: preCursor, pinned: true });
  } finally {
    try { fs.rmSync(agentMetadataPath(m.aiterm_session, m.launch_id)); } catch {}
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("host and structured image builder keep attachment-looking prompt text literal and send only validated structured images as localImage", () => {
  const t = makeHost();
  t.ready();

  // Ordinary text containing an attachment-looking line must stay a literal text block (never parsed into localImage).
  const decoyText = "pasted log:\n[aiterm attached image 1/1] /tmp/decoy.png\nend";
  t.input({ type: "user", message: { role: "user", content: buildCodexMachineUserContent(decoyText, undefined) } });
  const start1 = t.calls("turn/start").at(-1);
  assert.deepEqual(start1.params.input, [{ type: "text", text: decoyText, text_elements: [] }]);
  t.reply(start1, { turn: { id: "turn-1" } });
  t.child({ method: "turn/completed", params: { threadId: "T1", turn: { id: "turn-1", status: "completed" } } });

  // When validated structured images are provided alongside attachment-looking text, only the structured paths become localImage blocks.
  const structured = buildCodexMachineUserContent(decoyText, ["/tmp/validated.png"]);
  t.input({ type: "user", message: { role: "user", content: structured } });
  const start2 = t.calls("turn/start").at(-1);
  assert.deepEqual(start2.params.input, [
    { type: "text", text: decoyText, text_elements: [] },
    { type: "localImage", path: "/tmp/validated.png" },
  ]);

  // Blank or omitted prompt with images normalizes to a non-empty prompt so launch branches never skip the first turn.
  assert.equal(normalizeImagePrompt("", true), "Please check the attached images.");
  assert.equal(normalizeImagePrompt("   ", true), "Please check the attached images.");
  assert.equal(normalizeImagePrompt(undefined, true), "Please check the attached images.");
  assert.equal(normalizeImagePrompt("", false), "");
  assert.equal(normalizeImagePrompt(undefined, false), null);
});

const hasPosixTmux = process.platform !== "win32" && spawnSync("tmux", ["-V"]).status === 0;
test("public agent_launch with explicit empty prompt and image submits localImage on both fresh and resumed codex-machine seats", { skip: hasPosixTmux ? undefined : "POSIX tmux required" }, async () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const entry = path.join(here, "..", "dist", "index.js");
  const coreEntry = path.join(here, "..", "dist", "core.js");
  const root = fs.mkdtempSync(path.join("/tmp", "aiterm-cm-img-"));
  const stateDir = path.join(root, "state");
  const codexHome = path.join(root, "codex-home");
  const workDir = path.join(root, "work");
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.join(codexHome, "sessions", "2026", "11", "29"), { recursive: true });
  fs.mkdirSync(workDir, { recursive: true });
  const pngPath = path.join(root, "sample.png");
  fs.writeFileSync(pngPath, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64"));
  const logPath = path.join(root, "turns.jsonl");
  const threadId = "01a22500-0000-7000-8000-000000000103";
  const rolloutPath = path.join(codexHome, "sessions", "2026", "11", "29", `rollout-2026-11-29T10-00-00-${threadId}.jsonl`);
  const fakeCodex = path.join(root, "fake-codex.mjs");
  fs.writeFileSync(fakeCodex, [
    `#!${process.execPath}`,
    `import fs from "node:fs"; import readline from "node:readline";`,
    `const args = process.argv.slice(2);`,
    `if (args.includes("--version")) { console.log("codex-cli 0.172.0"); process.exit(0); }`,
    `if (args.includes("login") && args.includes("status")) { console.log("Logged in"); process.exit(0); }`,
    `const tid = ${JSON.stringify(threadId)};`,
    `const rpath = ${JSON.stringify(rolloutPath)};`,
    `const logPath = ${JSON.stringify(logPath)};`,
    `let seq = 0;`,
    `const send = o => process.stdout.write(JSON.stringify(o) + "\\n");`,
    `let devInst = args.find(a => a.startsWith("developer_instructions=")) || "";`,
    `const ensureRollout = () => { if (!fs.existsSync(rpath)) fs.writeFileSync(rpath, JSON.stringify({ type: "session_meta", payload: { id: tid, cwd: ${JSON.stringify(workDir)}, originator: "aiterm_codex_machine", cli_version: "0.172.0", source: "vscode" } }) + "\\n" + JSON.stringify({ type: "response_item", payload: { type: "message", role: "developer", content: [{ type: "input_text", text: devInst }] } }) + "\\n"); };`,
    `readline.createInterface({ input: process.stdin }).on("line", line => {`,
    `  let m; try { m = JSON.parse(line); } catch { return; }`,
    `  if (m.method === "initialize") return send({ id: m.id, result: { userAgent: "aiterm_codex_machine/0.172.0" } });`,
    `  if (m.method === "thread/start" || m.method === "thread/resume") { if (typeof m.params?.developerInstructions === "string") devInst = m.params.developerInstructions; ensureRollout(); return send({ id: m.id, result: { thread: { id: tid, path: rpath, cwd: ${JSON.stringify(workDir)} }, model: "gpt-6.1-sol", reasoningEffort: "low" } }); }`,
    `  if (m.method === "hooks/list") return send({ id: m.id, result: { data: [] } });`,
    `  if (m.method === "turn/start") {`,
    `    const turnId = "turn-" + (++seq);`,
    `    fs.appendFileSync(logPath, JSON.stringify({ mode: m.params.threadId, input: m.params.input }) + "\\n");`,
    `    send({ id: m.id, result: { turn: { id: turnId, status: "inProgress" } } });`,
    `    send({ method: "turn/started", params: { threadId: tid, turn: { id: turnId } } });`,
    `    fs.appendFileSync(rpath, JSON.stringify({ type: "event_msg", payload: { type: "task_complete", turn_id: turnId, last_agent_message: "OK" } }) + "\\n");`,
    `    setTimeout(() => send({ method: "turn/completed", params: { threadId: tid, turn: { id: turnId, status: "completed" } } }), 350);`,
    `  }`,
    `});`,
  ].join("\n"), { mode: 0o700 });

  const sock = `aiterm-img-${process.pid}-${Date.now().toString(36)}`;
  const env = { ...process.env, CODEX_BIN: fakeCodex, CODEX_HOME: codexHome, AITERM_STATE_DIR: stateDir, AITERM_TMUX_SOCKET: sock, HOME: root };
  const child = spawn(process.execPath, [entry], { stdio: ["pipe", "pipe", "pipe"], env });
  child.stdout.setEncoding("utf8");
  let buf = "";
  const pending = new Map();
  child.stdout.on("data", chunk => {
    buf += chunk;
    let idx;
    while ((idx = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line.startsWith("{")) continue;
      const msg = JSON.parse(line);
      if (msg.id != null && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
    }
  });
  let rpcId = 0;
  const call = (method, params) => new Promise((resolve, reject) => {
    const id = ++rpcId;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`timeout on ${method}`)); }, 20000);
    pending.set(id, msg => { clearTimeout(timer); resolve(msg.result); });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
  const sid = "cm-img-only";
  try {
    await call("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "test", version: "1" } });
    // 1. Fresh seat with explicit empty prompt + image
    const fresh = await call("tools/call", { name: "agent_launch", arguments: { harness: "codex-machine", session_name: sid, cwd: workDir, model: "gpt-6.1-sol", reasoning_effort: "low", prompt: "", image: [pngPath],
      mcp_config: { mcpServers: { web: { url: "http://127.0.0.1:1/a" }, local: { command: "node", args: ["v1.mjs"] } } } } });
    assert.equal(fresh.isError, undefined, JSON.stringify(fresh));
    assert.equal(fresh.structuredContent.initial_prompt.status, "started");
    await new Promise(r => setTimeout(r, 500));

    // 2. Hibernate seat, then resume via public agent_launch with explicit empty prompt + image
    const hib = spawnSync(process.execPath, ["--input-type=module", "-e", `import * as c from ${JSON.stringify(coreEntry)}; console.log(JSON.stringify(await c.hibernateAgentSession(${JSON.stringify(sid)}, "idle")));`], { env, encoding: "utf8" });
    assert.equal(hib.status, 0, hib.stderr);
    const resumed = await call("tools/call", { name: "agent_launch", arguments: { harness: "codex-machine", session_name: sid, cwd: workDir, model: "gpt-6.1-sol", reasoning_effort: "low", prompt: "", image: [pngPath],
      mcp_config: { mcpServers: { local: { command: "node", args: ["v2.mjs"] }, extra: { command: "node" } } } } });
    assert.equal(resumed.isError, undefined, JSON.stringify(resumed));
    assert.equal(resumed.structuredContent.initial_prompt.status, "started");
    await new Promise(r => setTimeout(r, 500));
    // Resume rule: saved + given takes the new definition, saved only stays, given only is not added and is listed.
    assert.deepEqual(resumed.structuredContent.caller_mcp, { dropped: ["extra"], replaced: [] });
    const reader = pathToFileURL(path.join(here, "..", "dist", "agent-metadata-reader.js")).href;
    const file = spawnSync(process.execPath, ["--input-type=module", "-e", `import * as m from ${JSON.stringify(reader)}; process.stdout.write(m.loadAgentMetadata(${JSON.stringify(sid)}).codex_caller_mcp_file)`], { env, encoding: "utf8" }).stdout;
    const saved = JSON.parse(fs.readFileSync(file, "utf8")).mcpServers;
    assert.deepEqual(saved, { web: { url: "http://127.0.0.1:1/a" }, local: { command: "node", args: ["v2.mjs"] } });

    const recorded = fs.readFileSync(logPath, "utf8").trim().split("\n").map(l => JSON.parse(l));
    assert.equal(recorded.length, 2, "both fresh and resumed launches must submit a turn");
    for (const entryLog of recorded) {
      assert.deepEqual(entryLog.input, [
        { type: "text", text: "Please check the attached images.", text_elements: [] },
        { type: "localImage", path: pngPath },
      ]);
    }
  } finally {
    try { await call("tools/call", { name: "pty_close", arguments: { session_id: sid } }); } catch {}
    child.kill();
    spawnSync("tmux", ["-L", sock, "kill-server"]);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("host: set_overrides supports approvalPolicy and publishes live current state", () => {
  const t = makeHost();
  t.ready();
  assert.equal(t.last().current?.model, "gpt-6-luna");
  assert.equal(t.last().current?.mode, "default");

  // Switch to supervised (on-request) and plan mode.
  t.input({ type: "control", request_id: "ov-1", request: { subtype: "set_overrides", mode: "plan", approvalPolicy: "on-request" } });
  assert.equal(t.last().current?.mode, "plan");
  assert.equal(t.last().current?.approval_policy, "on-request");

  t.input({ type: "user", message: { role: "user", content: "plan this" } });
  const turn1 = t.calls("turn/start").at(-1);
  assert.equal(turn1.params.approvalPolicy, "on-request");
  assert.equal(turn1.params.collaborationMode?.mode, "plan");
  t.reply(turn1, { turn: { id: "t-ov-1" } });
  t.child({ method: "turn/completed", params: { threadId: "T1", turn: { id: "t-ov-1", status: "completed" } } });

  // Switch back to turbo (never) and default mode.
  t.input({ type: "control", request_id: "ov-2", request: { subtype: "set_overrides", mode: "default", approvalPolicy: "never" } });
  assert.equal(t.last().current?.mode, "default");
  assert.equal(t.last().current?.approval_policy, "never");

  t.input({ type: "user", message: { role: "user", content: "execute" } });
  const turn2 = t.calls("turn/start").at(-1);
  assert.equal(turn2.params.approvalPolicy, "never");
  assert.equal(turn2.params.collaborationMode?.mode, "default");
});

test("host: an interrupt before turn/start answers is latched and drops what still waits to start a turn", () => {
  const { host, out, ready, input, reply, calls, stream } = makeHost();
  ready();
  input({ type: "user", message: { content: "one" } });
  input({ type: "user", message: { content: "two" } });
  input({ type: "control", request_id: "c1", request: { subtype: "interrupt" } });
  assert.equal(JSON.parse(stream.at(-1)).result.interrupted, true);
  assert.equal(calls("turn/interrupt").length, 0);
  reply(calls("turn/start")[0], { turn: { id: "U1" } });
  assert.deepEqual(calls("turn/interrupt")[0].params, { threadId: "T1", turnId: "U1" });
  assert.equal(calls("turn/start").length, 1, "the queued line was dropped");
  assert.equal(host.firstPrompt, null);
  assert.ok(out.length > 0);
});

test("host: an interrupt while the thread opens drops the first prompt", () => {
  const { host, ready, input, calls } = makeHost();
  host.firstPrompt = "FIRST";
  input({ type: "control", request: { subtype: "interrupt" } });
  ready();
  assert.equal(calls("turn/start").length, 0);
});

test("host: an interrupt after turn/started but before the turn/start reply also drops the queued lines", () => {
  const { ready, input, reply, child, calls } = makeHost();
  ready();
  input({ type: "user", message: { content: "one" } });
  child({ method: "turn/started", params: { threadId: "T1", turn: { id: "U1" } } });
  input({ type: "user", message: { content: "two" } });
  input({ type: "control", request: { subtype: "interrupt" } });
  assert.equal(calls("turn/interrupt").length, 1);
  reply(calls("turn/start")[0], { turn: { id: "U1" } });
  assert.equal(calls("turn/start").length, 1);
  assert.equal(calls("turn/steer").length, 0);
});
