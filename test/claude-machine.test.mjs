// a471 (ruling 13): Claude machine seat. The host only holds claude -p stream-json: claude's stdout lines go unchanged to the stream file,
// the input file's lines go unchanged to claude's stdin, and the state is derived from the events. Aiterm reads and sends them as data.
import "./seat-env.mjs"; // 最初のimportに置く（ADR 0121）
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CLAUDE_MACHINE_IMAGE_MAX_BYTES,
  CLAUDE_MACHINE_IMAGE_TOTAL_MAX_BYTES,
  buildClaudeMachineUserContent,
  normalizeImagePrompt,
  validateAttachedImages,
} from "../dist/core.js";
import { claudeMachineMarker, claudeMachineMarkerLine } from "../dist/claude-machine.js";
import { ClaudeMachineHost, ReminderTail, SILENT_TURN_REMINDER_LINE, claudeTranscriptFile, parseHostArgs, startupRetryDelayMs } from "../dist/claude-machine-host.js";
import { appendClaudeInput, readClaudeStream, claudeMachineView, claudeMachineObserverScreen, readClaudeStreamLine, waitClaudeInputConsumed } from "../dist/claude-machine-stream.js";
import { claudePaneObservation, claudeTuiBusy, claudeTuiReady, claudeAgentArgv, claudeResumeArgv } from "../dist/harnesses/claude.js";
import { agentClaudeMachineFilePath, claudeMachineAgentArgv, claudeMachineResumeArgv, buildClaudeMachineAgentCmd, claudeMachinePaneObservation, isClaudeMachine, claudeMachineStartedSettings } from "../dist/harnesses/claude-machine.js";
import { agentPaneObservation, isAgentTuiReady, isAgentTuiBusy } from "../dist/agent-screen-observation.js";
import { agentHarness } from "../dist/agent-shared.js";
import { agentsDir, agentFilesOf } from "../dist/agent-shared.js";
import { agentResumeRecipeSchema } from "../dist/agent-lifecycle.js";

const RULE = "────────────────";
const tuiComposer = ["Claude Code v2.1.327", "● 直前の回答", RULE, "❯ ", RULE, "  ⏵⏵ bypass permissions on (shift+tab to cycle)"].join("\n");

test("the observer line carries the host's state to the screen-based observers; the claude readers never see it and a TUI screen is never mistaken for it", () => {
  assert.deepEqual(claudeMachineMarker(claudeMachineMarkerLine("blocked", "tool_approval")), { state: "blocked", reason: "tool_approval" });
  assert.equal(claudeMachineMarker("● [aiterm-machine] state=idle\n  [aiterm-machine] state=idle"), null);
  assert.equal(claudeMachineMarker(tuiComposer), null);
  assert.deepEqual(claudeMachinePaneObservation("[aiterm-machine] state=idle"), { state: "idle", reason: "composer_ready" });
  assert.deepEqual(claudeMachinePaneObservation("[aiterm-machine] state=busy"), { state: "busy", reason: "turn_running" });
  assert.deepEqual(claudeMachinePaneObservation("[aiterm-machine] state=blocked reason=unknown_dialog"), { state: "blocked", reason: "unknown_dialog" });
  assert.equal(claudeMachinePaneObservation("[aiterm-machine] state=exited").reason, "harness_exited");
  assert.equal(claudeMachinePaneObservation(tuiComposer), null);
  // The dispatcher: a machine line goes to the machine reader, everything else to the claude TUI reader, unchanged.
  assert.deepEqual(agentPaneObservation("claude", "[aiterm-machine] state=idle"), { state: "idle", reason: "composer_ready" });
  assert.equal(isAgentTuiReady("claude", "[aiterm-machine] state=idle"), true);
  assert.equal(isAgentTuiBusy("claude", "[aiterm-machine] state=busy"), true);
  assert.deepEqual(agentPaneObservation("claude", tuiComposer), { state: "idle", reason: "composer_ready" });
  // The claude TUI readers have no machine branch at all.
  assert.equal(claudePaneObservation("[aiterm-machine] state=idle").state, "unknown");
  assert.equal(claudeTuiReady("[aiterm-machine] state=idle"), false);
  assert.equal(claudeTuiBusy("[aiterm-machine] state=busy"), false);
});

const makeHost = (options) => {
  const toClaude = [], stream = [], states = [];
  let n = 0;
  const host = new ClaudeMachineHost({ toClaude: l => toClaude.push(JSON.parse(l)), appendStream: l => stream.push(l), writeState: s => states.push(s),
    id: () => `id${++n}`, now: () => "2026-11-20T00:00:00.000Z" }, options);
  const child = o => host.onChildLine(typeof o === "string" ? o : JSON.stringify(o));
  const last = () => states.at(-1);
  const ready = () => { host.start(); child({ type: "control_response", response: { subtype: "success", request_id: toClaude[0].request_id } }); };
  return { host, toClaude, stream, states, child, last, ready };
};
const input = (host, o) => { const line = JSON.stringify(o); host.onInputLine(line, Buffer.byteLength(line) + 1); };

test("host: a waiting request is listed in the state before its line reaches the stream; an auto-answered one never is (N102)", () => {
  const toClaude = [], states = [], seen = [];
  let streamBytes = 0;
  const host = new ClaudeMachineHost({ toClaude: l => toClaude.push(JSON.parse(l)), writeState: s => states.push(s),
    appendStream: l => { seen.push({ line: l, offset: streamBytes, pending: states.at(-1).pending.map(p => p.request_id) }); streamBytes += Buffer.byteLength(l) + 1; },
    id: () => "id", now: () => "2026-11-20T00:00:00.000Z" });
  const child = o => host.onChildLine(JSON.stringify(o));
  host.start();
  child({ type: "control_response", response: { subtype: "success", request_id: toClaude[0].request_id } });
  const bash = { type: "control_request", request_id: "b1", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "ls" } } };
  child(bash);
  const line = seen.find(x => x.line === JSON.stringify(bash));
  assert.deepEqual(line.pending, ["b1"], "the state already listed it when its line was appended");
  assert.deepEqual(states.at(-1).pending, [{ request_id: "b1", subtype: "can_use_tool", tool_name: "Bash", stream_offset: line.offset, stream_end: line.offset + Buffer.byteLength(line.line) + 1 }]);
  assert.equal(states.at(-1).reason, "tool_approval");
  // The host answers ExitPlanMode itself: its line is never listed.
  const exit = { type: "control_request", request_id: "e1", request: { subtype: "can_use_tool", tool_name: "ExitPlanMode", input: {} } };
  child(exit);
  assert.deepEqual(seen.find(x => x.line === JSON.stringify(exit)).pending, ["b1"]);
  assert.ok(!states.some(s => s.pending.some(p => p.request_id === "e1")));
});

test("host: it asks claude for the applied model and effort once, and records the answer in the state (a477)", () => {
  const { host, toClaude, last, child } = makeHost();
  host.start();
  child({ type: "control_response", response: { subtype: "success", request_id: toClaude[0].request_id } });
  const ask = toClaude.find(l => l.request?.subtype === "get_settings");
  assert.match(ask.request_id, /^host-settings-/);
  assert.equal(last().started, undefined, "nothing is recorded before the answer");
  child({ type: "control_response", response: { subtype: "success", request_id: ask.request_id, response: { effective: {}, applied: { model: "claude-opus-5-5", effort: "high" } } } });
  assert.deepEqual(last().started, { model: "claude-opus-5-5", effort: "high" });
  assert.equal(last().state, "idle");
  assert.equal(toClaude.filter(l => l.request?.subtype === "get_settings").length, 1);
});

test("host: applied is claude's report after every settings line and result, never the request", () => {
  const { host, toClaude, last, child, ready } = makeHost();
  const asks = () => toClaude.filter(l => l.request?.subtype === "get_settings");
  const report = (ask, applied, fastMode) => child({ type: "control_response", response: { subtype: "success", request_id: ask.request_id,
    response: { effective: fastMode === undefined ? {} : { fastMode }, applied } } });
  const answer = request_id => child({ type: "control_response", response: { subtype: "success", request_id } });
  ready();
  const sonnet = { model: "claude-sonnet-5", effort: "low" }, opus = { model: "claude-opus-5", effort: "low" };
  report(asks()[0], sonnet, false);
  assert.deepEqual(last().applied, { ...sonnet, fast: false });
  input(host, { type: "control_request", request_id: "m1", request: { subtype: "set_model", model: "opus" } });
  assert.equal(last().applied, null, "a settings line not answered yet");
  report(asks()[0], sonnet, false);
  assert.equal(last().applied, null, "an older report does not count");
  answer("m1");
  report(asks().at(-1), opus, false);
  input(host, { type: "control_request", request_id: "m2", request: { subtype: "set_model", model: "sonnet" } });
  child({ type: "control_response", response: { subtype: "error", request_id: "m2", error: "no" } });
  report(asks().at(-1), opus, false);
  assert.deepEqual(last().applied, { ...opus, fast: false }, "a refused change keeps what claude runs");
  input(host, { type: "control_request", request_id: "e1", request: { subtype: "apply_flag_settings", settings: { effortLevel: "bogus", fastMode: true } } });
  answer("e1");
  report(asks().at(-1), opus, true);
  assert.deepEqual(last().applied, { ...opus, fast: true }, "a success answer with an unchanged effort");
  assert.deepEqual(last().started, sonnet, "started stays the launch report");
  child({ type: "result", subtype: "success" });
  assert.equal(last().applied, null, "asked again after a result");
  report(asks().at(-1), opus, undefined);
  assert.deepEqual(last().applied, { ...opus, fast: null });
  child({ type: "result", subtype: "success" });
  report(asks().at(-1), { ...opus, ultracode: true }, false);
  assert.equal(last().applied, null);
});

test("claudeMachineStartedSettings gives the recorded model and effort, null while either is unknown (no guess)", () => {
  const s = seat();
  assert.equal(claudeMachineStartedSettings(s), null);
  place(s, "state", stateOf());
  assert.equal(claudeMachineStartedSettings(s), null);
  place(s, "state", stateOf({ started: { model: "claude-opus-5-5", effort: null } }));
  assert.equal(claudeMachineStartedSettings(s), null);
  place(s, "state", stateOf({ started: { model: "claude-opus-5-5", effort: "high" } }));
  assert.deepEqual(claudeMachineStartedSettings(s), { model: "claude-opus-5-5", effort: "high" });
});

test("host: initialize, then the thinking request; the initialize reply is the ready signal", () => {
  const { host, toClaude, last, ready } = makeHost();
  host.start();
  assert.equal(toClaude[0].request.subtype, "initialize");
  assert.equal(last().state, "starting");
  host.onChildLine(JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: toClaude[0].request_id } }));
  assert.equal(last().state, "idle");
  assert.deepEqual(toClaude[1].request, { subtype: "set_max_thinking_tokens", max_thinking_tokens: null, thinking_display: "summarized" });
  void ready;
});

test("host: every claude line reaches the stream unchanged, in order, even one it does not understand", () => {
  const { stream, child, ready } = makeHost();
  ready();
  const lines = ['{"type":"assistant","message":{"content":[{"type":"text","text":"hi"}]}}', '{"type":"future_kind","x":[1,2]}', "not json at all"];
  for (const l of lines) child(l);
  assert.deepEqual(stream.slice(-3), lines);
});

test("host: the caller's line goes to claude unchanged and makes the seat busy; result and its Stop hooks make it idle", () => {
  const { host, toClaude, child, last, ready } = makeHost();
  ready();
  const user = { type: "user", message: { role: "user", content: "go" }, parent_tool_use_id: null, uuid: "u1" };
  input(host, user);
  assert.deepEqual(toClaude.at(-1), user);
  assert.equal(last().state, "busy");
  child({ type: "system", subtype: "hook_started", hook_event: "Stop", hook_id: "h1" });
  child({ type: "result", subtype: "success", terminal_reason: "completed", user_message_uuids: ["u1"] });
  assert.equal(last().state, "busy", "the Stop hook has not answered");
  child({ type: "system", subtype: "hook_response", hook_event: "Stop", hook_id: "h1" });
  assert.equal(last().state, "idle");
  assert.equal(last().last_result.terminal_reason, "completed");
  assert.ok(last().input_bytes_consumed > 0);
});

test("host: a Stop hook claude never answers does not hold the seat busy once the next turn starts (stream order measured 2026-11-24)", () => {
  const stop = (id, subtype) => ({ type: "system", subtype, hook_event: "Stop", hook_name: "Stop", hook_id: id });
  const user = id => ({ type: "user", message: { role: "user", content: id }, parent_tool_use_id: null, uuid: id });
  const turn = (child, hooks, answered, id) => {
    child({ type: "command_lifecycle", command_uuid: id, state: "started" });
    for (const h of hooks) child(stop(h, "hook_started"));
    for (const h of answered) child(stop(h, "hook_response"));
    child({ type: "result", subtype: "success", terminal_reason: "completed", user_message_uuids: [id] });
    child({ type: "command_lifecycle", command_uuid: id, state: "completed" });
  };
  // A: the caller's next line arrives after the stuck hook (the seat is busy only because of it).
  const a = makeHost(); a.ready();
  input(a.host, user("u1"));
  turn(a.child, ["h1", "h2", "h3", "h4"], ["h2", "h3", "h1"], "u1");
  assert.equal(a.last().state, "busy", "h4 is still unanswered");
  input(a.host, user("u2"));
  turn(a.child, ["g1"], ["g1"], "u2");
  assert.equal(a.last().state, "idle", "h4 belonged to the previous turn");
  // B: the next command was queued while the first ran; claude starts it by itself after the first completed.
  const b = makeHost(); b.ready();
  input(b.host, user("u1")); input(b.host, user("u2"));
  turn(b.child, ["h1", "h2"], ["h2", "h1"].slice(0, 1), "u1");
  b.child({ type: "command_lifecycle", command_uuid: "u2", state: "queued" });
  assert.equal(b.last().state, "busy");
  b.child({ type: "command_lifecycle", command_uuid: "u2", state: "started" });
  b.child({ type: "result", subtype: "success", terminal_reason: "completed", user_message_uuids: ["u2"] });
  assert.equal(b.last().state, "idle", "h2 never answered, and u2 started after u1 completed");
  // A hook of the running turn still holds the seat: nothing is dropped inside one turn.
  const c = makeHost(); c.ready();
  input(c.host, user("u1"));
  c.child({ type: "command_lifecycle", command_uuid: "u1", state: "started" });
  c.child(stop("h1", "hook_started"));
  c.child({ type: "result", subtype: "success", terminal_reason: "completed", user_message_uuids: ["u1"] });
  assert.equal(c.last().state, "busy");
  c.child(stop("h1", "hook_response"));
  assert.equal(c.last().state, "idle");
});

test("host: a turn that starts without input (asyncRewake) is busy; an interrupt records its end", () => {
  const { host, child, last, ready } = makeHost();
  ready();
  child({ type: "assistant", message: { content: [{ type: "text", text: "woken" }] } });
  assert.equal(last().state, "busy");
  input(host, { type: "control_request", request_id: "i1", request: { subtype: "interrupt" } });
  child({ type: "result", subtype: "error_during_execution", terminal_reason: "aborted_tools", is_error: true });
  assert.equal(last().state, "idle");
  assert.equal(last().last_result.terminal_reason, "aborted_tools");
});

test("host: a can_use_tool request blocks the seat with its place in the stream; the caller's control_response releases it", () => {
  const { host, toClaude, stream, child, last, ready } = makeHost();
  ready();
  input(host, { type: "user", message: { role: "user", content: "ask" } });
  child({ type: "assistant", message: { content: [] } });
  const request = JSON.stringify({ type: "control_request", request_id: "q1", request: { subtype: "can_use_tool", tool_name: "AskUserQuestion", input: { questions: [] } } });
  const before = stream.reduce((n, l) => n + Buffer.byteLength(l) + 1, 0);
  child(request);
  assert.equal(last().state, "blocked");
  assert.equal(last().reason, "unknown_dialog");
  assert.deepEqual(last().pending, [{ request_id: "q1", subtype: "can_use_tool", tool_name: "AskUserQuestion", stream_offset: before, stream_end: before + Buffer.byteLength(request) + 1 }]);
  input(host, { type: "control_response", response: { subtype: "success", request_id: "q1", response: { behavior: "allow", updatedInput: {} } } });
  assert.equal(last().state, "busy");
  assert.deepEqual(last().pending, []);
  assert.equal(toClaude.at(-1).type, "control_response");
  child({ type: "control_request", request_id: "b1", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "ls" } } });
  assert.equal(last().reason, "tool_approval");
});

test("host: ExitPlanMode is allowed as the hook does; a fork's AskUserQuestion is denied at once, so a fork never holds", () => {
  const plain = makeHost();
  plain.ready();
  plain.child({ type: "control_request", request_id: "p1", request: { subtype: "can_use_tool", tool_name: "ExitPlanMode", input: { plan: "x" } } });
  assert.equal(plain.toClaude.at(-1).response.response.behavior, "allow");
  assert.equal(plain.last().state, "idle");
  const fork = makeHost({ denyQuestions: true });
  fork.ready();
  fork.child({ type: "control_request", request_id: "f1", request: { subtype: "can_use_tool", tool_name: "AskUserQuestion", input: { questions: [{ question: "?" }] } } });
  assert.equal(fork.toClaude.at(-1).response.response.behavior, "deny");
  assert.notEqual(fork.last().state, "blocked");
  assert.deepEqual(fork.last().pending, []);
});

test("host: in plan mode tool permission cards are answered allow by the host (none reach the owner); AskUserQuestion still waits; bypassPermissions is as before", () => {
  const { host, toClaude, last, child, ready } = makeHost();
  ready();
  input(host, { type: "user", message: { role: "user", content: "plan it" } });
  child({ type: "system", subtype: "status", status: null, permissionMode: "plan" });
  const before = toClaude.length;
  child({ type: "control_request", request_id: "r1", request: { subtype: "can_use_tool", tool_name: "Read", input: { file_path: "/x/y.md" }, decision_reason: "Path is outside allowed working directories" } });
  child({ type: "control_request", request_id: "b1", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "ls" } } });
  assert.equal(toClaude.length, before + 2);
  assert.deepEqual(toClaude.at(-2).response, { subtype: "success", request_id: "r1", response: { behavior: "allow", updatedInput: { file_path: "/x/y.md" } } });
  assert.deepEqual(toClaude.at(-1).response.response, { behavior: "allow", updatedInput: { command: "ls" } });
  assert.notEqual(last().state, "blocked");
  assert.deepEqual(last().pending, []);
  child({ type: "control_request", request_id: "q1", request: { subtype: "can_use_tool", tool_name: "AskUserQuestion", input: { questions: [] } } });
  assert.equal(last().state, "blocked");
  assert.deepEqual(last().pending.map(p => p.request_id), ["q1"]);
  input(host, { type: "control_response", response: { subtype: "success", request_id: "q1", response: { behavior: "allow", updatedInput: {} } } });
  child({ type: "control_request", request_id: "e1", request: { subtype: "can_use_tool", tool_name: "ExitPlanMode", input: { plan: "x" } } });
  assert.deepEqual(toClaude.at(-1).response.response.updatedPermissions, [{ type: "setMode", mode: "bypassPermissions", destination: "session" }]);
  child({ type: "system", subtype: "status", status: null, permissionMode: "bypassPermissions" });
  child({ type: "control_request", request_id: "b2", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "ls" } } });
  assert.equal(last().reason, "tool_approval"); // outside plan mode a request is still handed to a person, as before
  assert.deepEqual(last().pending.map(p => p.request_id), ["b2"]);
});

test("host: a first prompt is sent once after initialize; the claude exit is reported", () => {
  const { host, toClaude, last } = makeHost();
  host.firstPrompt = "first";
  host.start();
  host.onChildLine(JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: toClaude[0].request_id } }));
  assert.equal(toClaude.filter(l => l.type === "user" && l.message.content === "first").length, 1);
  host.onChildExit();
  assert.equal(last().state, "exited");
  assert.equal(last().exited, true);
});

const POLICY_REFUSAL = { type: "result", subtype: "error_during_execution", is_error: true, num_turns: 0,
  errors: ["Failed to resume session: This session was started in Code Mode (experimental), which isn't available because Claude Code couldn't read your organization's settings or policy (starting Claude Code again may help), so it can't be resumed."] };

test("host: a resume that exits on the transient policy-read refusal is started again, not reported exited; any other exit is final", () => {
  const a = makeHost();
  a.host.start(); a.child(POLICY_REFUSAL);
  assert.equal(a.host.onChildExit(true), true);
  assert.equal(a.last().state, "starting"); assert.equal(a.last().exited, false);
  a.host.start(); // the second start succeeds
  a.child({ type: "control_response", response: { subtype: "success", request_id: a.toClaude.at(-1).request_id } });
  assert.equal(a.last().state, "idle");
  assert.equal(a.host.onChildExit(true), false); // a later exit is plain
  assert.equal(a.last().state, "exited");
  // another startup error, a refusal without retry allowed, and an exit after input was forwarded are not retried
  const b = makeHost(); b.host.start(); b.child({ ...POLICY_REFUSAL, errors: ["Failed to resume session: No conversation found"] });
  assert.equal(b.host.onChildExit(true), false); assert.equal(b.last().state, "exited");
  const c = makeHost(); c.host.start(); c.child(POLICY_REFUSAL);
  assert.equal(c.host.onChildExit(false), false); assert.equal(c.last().state, "exited");
  const d = makeHost(); d.host.start(); input(d.host, { type: "user", message: { role: "user", content: "hi" } }); d.child(POLICY_REFUSAL);
  assert.equal(d.host.onChildExit(true), false); assert.equal(d.last().state, "exited");
});

test("host: the policy-read restart has no attempt cap, and the wait doubles from 1 s up to 30 s", () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 20].map(startupRetryDelayMs), [1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000]);
  const a = makeHost(); a.host.start();
  for (let i = 0; i < 6; i++) { a.child(POLICY_REFUSAL); assert.equal(a.host.onChildExit(true), true); a.host.start(); }
  assert.equal(a.last().exited, false);
});

test("host process: --resume claude that exits on the policy-read refusal is started a second time with the same argv", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "claude-retry-"));
  const bin = path.join(dir, "fake-claude.mjs"), count = path.join(dir, "count");
  fs.writeFileSync(bin, `#!/usr/bin/env node
import fs from "node:fs";
fs.appendFileSync(${JSON.stringify(count)}, process.argv.slice(2).join(" ") + "\\n");
const n = fs.readFileSync(${JSON.stringify(count)}, "utf8").trim().split("\\n").length;
if (n === 1) { console.log(JSON.stringify(${JSON.stringify(POLICY_REFUSAL)})); process.exit(1); }
process.stdin.on("data", d => { for (const l of String(d).split("\\n").filter(Boolean)) { const m = JSON.parse(l); if (m.type === "control_request") console.log(JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: m.request_id } })); } });
`, { mode: 0o755 });
  const stream = path.join(dir, "s.jsonl"), state = path.join(dir, "st.json");
  const host = spawn(process.execPath, [fileURLToPath(new URL("../dist/claude-machine-host.js", import.meta.url)), "--stream-file", stream, "--input-file", path.join(dir, "in.jsonl"), "--state-file", state, "--", process.execPath, bin, "--resume", "abc"], { stdio: "ignore" });
  try {
    for (let i = 0; i < 300; i++) { try { if (JSON.parse(fs.readFileSync(state, "utf8")).state === "idle") break; } catch { /* not yet */ } await new Promise(r => setTimeout(r, 100)); }
    assert.equal(JSON.parse(fs.readFileSync(state, "utf8")).state, "idle");
    const runs = fs.readFileSync(count, "utf8").trim().split("\n");
    assert.equal(runs.length, 2); assert.equal(runs[0], runs[1]);
  } finally { host.kill("SIGKILL"); fs.rmSync(dir, { recursive: true, force: true }); }
});

// A fake claude that refuses (policy read) its first `refusals` runs, then answers initialize; returns paths and a starter.
function retryRig(refusals) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "claude-retry-"));
  const bin = path.join(dir, "fake-claude.mjs"), count = path.join(dir, "count");
  fs.writeFileSync(bin, `#!/usr/bin/env node
import fs from "node:fs";
fs.appendFileSync(${JSON.stringify(count)}, "x\\n");
const n = fs.readFileSync(${JSON.stringify(count)}, "utf8").trim().split("\\n").length;
if (n <= ${refusals}) { console.log(JSON.stringify(${JSON.stringify(POLICY_REFUSAL)})); process.exit(1); }
process.stdin.on("data", d => { for (const l of String(d).split("\\n").filter(Boolean)) { const m = JSON.parse(l); if (m.type === "control_request") console.log(JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: m.request_id } })); } });
`, { mode: 0o755 });
  const state = path.join(dir, "st.json");
  const host = spawn(process.execPath, [fileURLToPath(new URL("../dist/claude-machine-host.js", import.meta.url)), "--stream-file", path.join(dir, "s.jsonl"), "--input-file", path.join(dir, "in.jsonl"), "--state-file", state, "--", process.execPath, bin, "--resume", "abc"], { stdio: "ignore" });
  const runs = () => { try { return fs.readFileSync(count, "utf8").trim().split("\n").length; } catch { return 0; } };
  return { dir, host, state, runs };
}

test("host process: the policy-read refusal is retried past 2 restarts until claude starts", async () => {
  const r = retryRig(3);
  try {
    for (let i = 0; i < 300; i++) { try { if (JSON.parse(fs.readFileSync(r.state, "utf8")).state === "idle") break; } catch { /* not yet */ } await new Promise(res => setTimeout(res, 100)); }
    assert.equal(JSON.parse(fs.readFileSync(r.state, "utf8")).state, "idle");
    assert.equal(r.runs(), 4);
  } finally { r.host.kill("SIGKILL"); fs.rmSync(r.dir, { recursive: true, force: true }); }
});

test("host process: SIGTERM while a restart is pending ends the host and starts no claude after it", async () => {
  const r = retryRig(99);
  try {
    while (r.runs() < 2) await new Promise(res => setTimeout(res, 50)); // the second refusal arms a 2 s timer
    await new Promise(res => setTimeout(res, 300));
    const exited = new Promise(res => r.host.on("exit", (code, signal) => res({ code, signal })));
    r.host.kill("SIGTERM");
    const out = await Promise.race([exited, new Promise(res => setTimeout(() => res("hung"), 1500))]);
    assert.notEqual(out, "hung");
    await new Promise(res => setTimeout(res, 2500));
    assert.equal(r.runs(), 2);
  } finally { r.host.kill("SIGKILL"); fs.rmSync(r.dir, { recursive: true, force: true }); }
});

test("host process: a line written to a claude that no longer reads does not crash the host; its exit is what is reported", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "claude-epipe-"));
  const bin = path.join(dir, "fake-claude.mjs"), closed = path.join(dir, "closed"), input = path.join(dir, "in.jsonl"), state = path.join(dir, "st.json");
  fs.writeFileSync(bin, `import fs from "node:fs";
fs.closeSync(0); fs.writeFileSync(${JSON.stringify(closed)}, "");
setTimeout(() => process.exit(3), 1500);
`);
  const host = spawn(process.execPath, [fileURLToPath(new URL("../dist/claude-machine-host.js", import.meta.url)), "--stream-file", path.join(dir, "s.jsonl"), "--input-file", input, "--state-file", state, "--", process.execPath, bin], { stdio: "ignore" });
  const exited = new Promise(res => host.on("exit", res));
  try {
    while (!fs.existsSync(closed)) await new Promise(res => setTimeout(res, 50));
    fs.appendFileSync(input, "{}\n");
    assert.equal(await exited, 3);
    assert.equal(JSON.parse(fs.readFileSync(state, "utf8")).state, "exited");
  } finally { host.kill("SIGKILL"); fs.rmSync(dir, { recursive: true, force: true }); }
});

test("host arguments split the host's own flags from the claude command", () => {
  const args = parseHostArgs(["--stream-file", "/s", "--input-file", "/i", "--state-file", "/t", "--deny-questions", "--", "claude", "--model", "m"]);
  assert.deepEqual(args.claude, ["claude", "--model", "m"]);
  assert.equal(args.flag("--stream-file"), "/s");
  assert.equal(args.has("--deny-questions"), true);
  assert.equal(args.has("--replay-user-messages"), false);
});

// ---- the stream module: a real seat's files in the isolated state dir ----
const seat = () => ({ aiterm_session: "tstream", launch_id: "c".repeat(32) });
const place = (s, kind, text) => { fs.mkdirSync(agentsDir(), { recursive: true }); fs.writeFileSync(agentClaudeMachineFilePath(s.aiterm_session, s.launch_id, kind), text); };
const stateOf = (extra = {}) => JSON.stringify({ schema: "aiterm.claude-machine-state.v1", state: "idle", reason: null, pending: [], input_bytes_consumed: 0, last_result: null, exited: false, at: "t1", ...extra });

test("stream_read returns whole lines unchanged with an opaque cursor, resumes from it, and refuses another launch's cursor", async () => {
  const s = seat();
  place(s, "stream", '{"a":1}\n{"b":2}\n{"c":3}\n{"partial');
  place(s, "state", stateOf());
  const first = await readClaudeStream(s, { max_lines: 2 });
  assert.deepEqual(first.lines, ['{"a":1}', '{"b":2}']);
  assert.equal(first.at_end, false);
  const second = await readClaudeStream(s, { cursor: first.cursor });
  assert.deepEqual(second.lines, ['{"c":3}']);
  assert.equal(second.at_end, true, "a half-written last line is not a line yet");
  assert.equal(second.state.state, "idle");
  const empty = await readClaudeStream(s, { cursor: second.cursor });
  assert.deepEqual(empty.lines, []);
  await assert.rejects(readClaudeStream(s, { cursor: `${"d".repeat(32)}:0` }), /STREAM_CURSOR_STALE/);
  await assert.rejects(readClaudeStream(s, { cursor: "garbage" }), /STREAM_CURSOR_INVALID/);
  const waited = Date.now();
  await readClaudeStream(s, { cursor: second.cursor, wait_ms: 300 });
  assert.ok(Date.now() - waited >= 250, "wait_ms waits for news");
});

test("the input wait looks once more after its deadline: a stalled event loop does not turn a consumed input into 'not received' (a496e)", async () => {
  const s = { aiterm_session: "twait", launch_id: "e".repeat(32) };
  place(s, "state", stateOf({ input_bytes_consumed: 0 }));
  setImmediate(() => { // the host takes the input, then this process's loop stalls past the 20 ms deadline
    place(s, "state", stateOf({ input_bytes_consumed: 100 }));
    for (const end = Date.now() + 120; Date.now() < end;);
  });
  assert.equal(await waitClaudeInputConsumed(s, 100, 20), true);
  assert.equal(await waitClaudeInputConsumed(s, 200, 20), false, "input the host has not taken is still reported as not taken");
});

test("agentFilesOf lists a session's files like a prefix filter, and sees files created or removed after a cached listing", async () => {
  fs.mkdirSync(agentsDir(), { recursive: true });
  const dir = agentsDir(), put = name => fs.writeFileSync(path.join(dir, name), "");
  put("idxa.1.agent.json"); put("idxa.1.event.jsonl"); put("idxab.2.agent.json");
  const names = name => agentFilesOf(dir, name).sort();
  assert.deepEqual(names("idxa"), ["idxa.1.agent.json", "idxa.1.event.jsonl"], "idxab is another session");
  await new Promise(done => setTimeout(done, 120)); // the directory is now quiet: this listing is kept
  assert.deepEqual(names("idxa"), ["idxa.1.agent.json", "idxa.1.event.jsonl"]);
  put("idxa.3.agent.json");
  assert.deepEqual(names("idxa"), ["idxa.1.agent.json", "idxa.1.event.jsonl", "idxa.3.agent.json"], "a new file shows at once");
  await new Promise(done => setTimeout(done, 120));
  names("idxa"); fs.rmSync(path.join(dir, "idxa.1.agent.json"));
  assert.deepEqual(names("idxa"), ["idxa.1.event.jsonl", "idxa.3.agent.json"], "a removed file is gone at once");
  assert.deepEqual(names("idxnone"), []);
});

test("stream_send accepts only the three shapes, fills ids, and answers only a request that is pending", () => {
  const s = seat();
  place(s, "input", "");
  place(s, "state", stateOf({ state: "blocked", reason: "unknown_dialog", pending: [{ request_id: "q9", subtype: "can_use_tool", tool_name: "AskUserQuestion", stream_offset: 0, stream_end: 5 }] }));
  const items = appendClaudeInput(s, [
    { type: "user", message: { role: "user", content: "hello" } },
    { type: "control_request", request: { subtype: "set_model", model: "sonnet" } },
    { type: "control_response", response: { subtype: "success", request_id: "q9", response: { behavior: "allow", updatedInput: { answers: { Q: "A" } } } } },
  ]);
  assert.deepEqual(items.map(i => i.type), ["user", "control_request", "control_response"]);
  assert.match(items[0].uuid, /^[0-9a-f-]{36}$/);
  assert.match(items[1].request_id, /^aiterm-/);
  const written = fs.readFileSync(agentClaudeMachineFilePath(s.aiterm_session, s.launch_id, "input"), "utf8").trim().split("\n").map(l => JSON.parse(l));
  assert.deepEqual(written[2], { type: "control_response", response: { subtype: "success", request_id: "q9", response: { behavior: "allow", updatedInput: { answers: { Q: "A" } } } } });
  assert.throws(() => appendClaudeInput(s, [{ type: "control_response", response: { subtype: "success", request_id: "nope" } }]), /STREAM_REQUEST_NOT_PENDING/);
  assert.throws(() => appendClaudeInput(s, [{ type: "control_request", request: { subtype: "initialize" } }]), /STREAM_INPUT_INVALID/);
  assert.throws(() => appendClaudeInput(s, [{ type: "user", message: { role: "assistant", content: "x" } }]), /STREAM_INPUT_INVALID/);
  assert.throws(() => appendClaudeInput(s, [{ type: "mystery" }]), /STREAM_INPUT_INVALID/);
  assert.throws(() => appendClaudeInput(s, []), /STREAM_INPUT_INVALID/);
  place(s, "state", stateOf({ state: "exited", exited: true }));
  assert.throws(() => appendClaudeInput(s, [{ type: "user", message: { role: "user", content: "x" } }]), /STREAM_SEAT_NOT_RUNNING/);
});

test("the pending request's line is read back from its offset; the observer screen follows the state file", () => {
  const s = seat();
  place(s, "stream", '{"x":1}\n{"type":"control_request","request_id":"r"}\n');
  place(s, "state", stateOf({ state: "blocked", reason: "tool_approval" }));
  assert.equal(readClaudeStreamLine(s, 8), '{"type":"control_request","request_id":"r"}');
  assert.equal(claudeMachineObserverScreen(s), "[aiterm-machine] state=blocked reason=tool_approval");
  assert.equal(claudeMachineView(s).state, "blocked");
  fs.rmSync(agentClaudeMachineFilePath(s.aiterm_session, s.launch_id, "state"));
  assert.equal(claudeMachineView(s).state, "starting");
});

const meta = (extra = {}) => ({ kind: "claude", aiterm_session: "seat1", launch_id: "a".repeat(32), claude_settings: "/s/settings.json",
  vendor_session_id: "12345678-1234-1234-1234-123456789abc", agent_executable: "/bin/claude",
  agent_role: "subagent", parent_session_id: "host-root", delegation_depth: 1, lineage: "host-root>claude:seat1", delegation_allowed: true, ...extra });

test("machine argv: host files and flags first, then claude's own argv; a fork adds --deny-questions; the claude argv is unchanged", () => {
  const tui = claudeAgentArgv("/bin/claude", "opus", "high", null, meta());
  assert.equal(tui[0], "/bin/claude");
  assert.ok(!tui.includes("--stream-file"));
  const m = meta({ claude_harness: "claude-machine" });
  const machine = claudeMachineAgentArgv("/bin/claude", "opus", "high", null, m);
  assert.match(machine[1], /claude-machine-host\.js$/);
  const dash = machine.indexOf("--");
  for (const flag of ["--stream-file", "--input-file", "--state-file", "--replay-user-messages"]) assert.ok(machine.slice(0, dash).includes(flag), flag);
  assert.ok(!machine.slice(0, dash).includes("--deny-questions"));
  assert.deepEqual(machine.slice(machine.length - (tui.length - 1)), tui.slice(1));
  const fork = claudeMachineAgentArgv("/bin/claude", "opus", "high", null, meta({ claude_harness: "claude-machine", fork_of: { session_id: "m", vendor_session_id: "12345678-1234-1234-1234-123456789abc", write_ban: { path: "/w", method: "landlock" } } }));
  assert.ok(fork.slice(0, fork.indexOf("--")).includes("--deny-questions"));
  const resumed = claudeMachineResumeArgv("/bin/claude", "opus", "high", m);
  assert.ok(resumed.includes("--resume") && !resumed.includes("--session-id"));
  const cmd = buildClaudeMachineAgentCmd("/bin/claude", "opus", "high", null, m);
  assert.match(cmd, /^'[^']*node[^']*' '[^']*claude-machine-host\.js' --stream-file '/);
  assert.equal(isClaudeMachine(m), true);
  assert.equal(isClaudeMachine(meta()), false);
  assert.equal(agentHarness(m), "claude-machine");
  assert.equal(agentHarness(meta()), "claude-code");
  assert.equal(agentHarness("claude"), "claude-code");
  assert.ok(claudeResumeArgv("/bin/claude", "opus", "high", meta()).includes("--resume"));
});

test("the resume recipe keeps the Claude harness and rejects other values", () => {
  const base = { schema: "aiterm.agent-resume.v1", launch_id: "b".repeat(32), kind: "claude", vendor_session_id: "12345678-1234-1234-1234-123456789abc",
    executable: "/bin/claude", cwd: "/w", configuration_root: "/c", model: "opus", reasoning_effort: "high", fast: false, environment: {} };
  assert.equal(agentResumeRecipeSchema.parse({ ...base, harness: "claude-machine" }).harness, "claude-machine");
  assert.equal(agentResumeRecipeSchema.parse(base).harness, undefined);
  assert.throws(() => agentResumeRecipeSchema.parse({ ...base, harness: "claude-code" }));
  assert.throws(() => agentResumeRecipeSchema.parse({ ...base, interface: "machine" }));
});

test("host: a silent_turn_reminder in the transcript puts one marker line before the answer's first line, never after, never for an old one", () => {
  const dir = fs.mkdtempSync("/tmp/aiterm-reminder-");
  const file = `${dir}/s.jsonl`;
  const reminder = JSON.stringify({ type: "attachment", attachment: { type: "silent_turn_reminder", text: "say what you are doing" } }) + "\n";
  fs.writeFileSync(file, reminder); // an earlier reminder (resume): not marked
  const stream = [], toClaude = [];
  const host = new ClaudeMachineHost({ toClaude: l => toClaude.push(l), appendStream: l => stream.push(l), writeState: () => {},
    openTranscript: () => new ReminderTail(file), id: () => "i", now: () => "t" });
  const child = o => host.onChildLine(JSON.stringify(o));
  host.start();
  child({ type: "system", subtype: "init", session_id: "s", cwd: "/w" });
  child({ type: "assistant", session_id: "s", message: { content: [{ type: "text", text: "plain" }] } });
  assert.equal(stream.filter(l => l === SILENT_TURN_REMINDER_LINE).length, 0);
  fs.appendFileSync(file, '{"type":"user"}\n' + reminder.slice(0, 40)); // half a line is not read yet
  child({ type: "stream_event", event: { type: "content_block_delta" } });
  assert.equal(stream.filter(l => l === SILENT_TURN_REMINDER_LINE).length, 0);
  fs.appendFileSync(file, reminder.slice(40));
  child({ type: "stream_event", event: { type: "message_start" } });
  child({ type: "assistant", session_id: "s", message: { content: [{ type: "text", text: "doing X" }] } });
  const at = stream.indexOf(SILENT_TURN_REMINDER_LINE);
  assert.ok(at > 0, "marker is in the stream");
  assert.equal(JSON.parse(stream[at + 1]).event.type, "message_start", "the marker is right before the answer's first line");
  assert.equal(stream.filter(l => l === SILENT_TURN_REMINDER_LINE).length, 1, "one marker for the one reminder");
  assert.equal(claudeTranscriptFile("sid", "/a/b.c", { HOME: "/h" }), path.join("/h", ".claude", "projects", "-a-b-c", "sid.jsonl"));
  assert.equal(claudeTranscriptFile("sid", "/a", { HOME: "/h", CLAUDE_CONFIG_DIR: "/c" }), path.join("/c", "projects", "-a", "sid.jsonl"));
  fs.rmSync(dir, { recursive: true });
});

test("stream_send accepts the extended Claude control_request subtypes and validates required arguments", () => {
  const s = { aiterm_session: "tcctrl", launch_id: "f".repeat(32) };
  place(s, "state", stateOf());
  const accepted = appendClaudeInput(s, [
    { type: "control_request", request: { subtype: "get_settings" } },
    { type: "control_request", request: { subtype: "get_context_usage" } },
    { type: "control_request", request: { subtype: "mcp_status" } },
    { type: "control_request", request: { subtype: "mcp_reconnect", serverName: "sentry" } },
    { type: "control_request", request: { subtype: "mcp_toggle", serverName: "sentry", enabled: true } },
    { type: "control_request", request: { subtype: "stop_task", task_id: "task-1" } },
    { type: "control_request", request: { subtype: "reload_plugins" } },
  ]);
  assert.equal(accepted.length, 7);
  for (const item of accepted) {
    assert.equal(item.type, "control_request");
    assert.ok(typeof item.request_id === "string" && item.request_id.startsWith("aiterm-"));
  }

  // Missing required fields and out-of-scope mutating subtypes are rejected.
  assert.throws(() => appendClaudeInput(s, [{ type: "control_request", request: { subtype: "mcp_reconnect" } }]), /STREAM_INPUT_INVALID/);
  assert.throws(() => appendClaudeInput(s, [{ type: "control_request", request: { subtype: "mcp_toggle", serverName: "sentry" } }]), /STREAM_INPUT_INVALID/);
  assert.throws(() => appendClaudeInput(s, [{ type: "control_request", request: { subtype: "stop_task", task_id: "  " } }]), /STREAM_INPUT_INVALID/);
  assert.throws(() => appendClaudeInput(s, [{ type: "control_request", request: { subtype: "rewind_files", user_message_id: "msg-1" } }]), /STREAM_INPUT_INVALID/);
  assert.throws(() => appendClaudeInput(s, [{ type: "control_request", request: { subtype: "mcp_clear_auth", serverName: "sentry" } }]), /STREAM_INPUT_INVALID/);
  assert.throws(() => appendClaudeInput(s, [{ type: "control_request", request: { subtype: "mcp_authenticate", serverName: "sentry" } }]), /STREAM_INPUT_INVALID/);
  assert.throws(() => appendClaudeInput(s, [{ type: "control_request", request: { subtype: "mcp_set_servers", servers: {} } }]), /STREAM_INPUT_INVALID/);
});

test("host: an MCP elicitation control_request survives an interleaved user turn result and stays answerable via stream_send", () => {
  const s = { aiterm_session: "tcelicit", launch_id: "e".repeat(32) };
  const order = [];
  const toClaude = [];
  let lastState = null;
  const host = new ClaudeMachineHost({
    toClaude: l => toClaude.push(JSON.parse(l)),
    appendStream: l => { order.push("stream"); void l; },
    writeState: st => { lastState = st; place(s, "state", JSON.stringify(st)); if (st.pending.length > 0) order.push("pending"); },
    id: () => "e1",
    now: () => "t",
  }, { denyQuestions: true });
  host.start();
  host.onChildLine(JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: "host-e1", response: {} } }));
  host.onChildLine(JSON.stringify({ type: "system", subtype: "status", permissionMode: "plan" }));
  toClaude.length = 0;
  order.length = 0;

  const elicitLine = JSON.stringify({
    type: "control_request",
    request_id: "elicit-1",
    request: { subtype: "elicitation", mcp_server_name: "linear", message: "Enter project key" },
  });
  host.onChildLine(elicitLine);

  assert.equal(order[0], "pending", "pending state is published before the stream line (N102)");
  assert.ok(order.indexOf("pending") < order.indexOf("stream"));
  assert.equal(toClaude.length, 0, "elicitation is never auto-answered even in plan mode with denyQuestions");
  assert.equal(lastState.state, "blocked");
  assert.equal(lastState.reason, "unknown_dialog");
  assert.equal(lastState.pending.length, 1);
  assert.equal(lastState.pending[0].request_id, "elicit-1");
  assert.equal(lastState.pending[0].subtype, "elicitation");
  assert.equal(lastState.pending[0].tool_name, "linear");

  // Interleave an unrelated user turn and its result while elicitation is still open: blocked state and pending elicitation must persist.
  const userLine = JSON.stringify({ type: "user", message: { role: "user", content: "unrelated turn" }, parent_tool_use_id: null, uuid: "u-1" });
  host.onInputLine(userLine, Buffer.byteLength(userLine) + 1);
  assert.equal(lastState.state, "blocked", "forwarding a user line while elicitation is open must keep blocked state");
  host.onChildLine(JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "ok" }] } }));
  host.onChildLine(JSON.stringify({ type: "result", subtype: "success", is_error: false, user_message_uuids: ["u-1"] }));
  assert.equal(lastState.state, "blocked", "unrelated turn result must not clear blocked state while elicitation is open");
  assert.equal(lastState.pending.length, 1);
  assert.equal(lastState.pending[0].request_id, "elicit-1");

  // Caller answers the elicitation over stream_send (appendClaudeInput), then host forwards it and transitions to idle.
  const answerObj = { type: "control_response", response: { subtype: "success", request_id: "elicit-1", response: { action: "accept", content: { key: "ENG" } } } };
  const sent = appendClaudeInput(s, [answerObj]);
  assert.equal(sent[0].request_id, "elicit-1");
  const resp = JSON.stringify(answerObj);
  host.onInputLine(resp, Buffer.byteLength(resp) + 1);
  assert.equal(lastState.pending.length, 0);
  assert.equal(lastState.state, "idle");
});

test("buildClaudeMachineUserContent encodes validated images as Anthropic base64 image blocks and never parses prompt text", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aiterm-claude-img-"));
  const pngPath = path.join(dir, "a.png");
  const jpgPath = path.join(dir, "b.jpg");
  const webpPath = path.join(dir, "c.webp");
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const jpgBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
  const webpBytes = Buffer.from("RIFFxxxxWEBP", "ascii");
  fs.writeFileSync(pngPath, pngBytes);
  fs.writeFileSync(jpgPath, jpgBytes);
  fs.writeFileSync(webpPath, webpBytes);
  try {
    // No images: plain string unchanged, even if prompt text contains a fake attachment marker.
    const fakeLine = `check this\n[aiterm attached image 1/1] ${pngPath}`;
    assert.equal(buildClaudeMachineUserContent(fakeLine), fakeLine);
    assert.equal(buildClaudeMachineUserContent(fakeLine, []), fakeLine);

    // Validated images: text + base64 image blocks with exact media_type.
    const valid = validateAttachedImages([pngPath, jpgPath, webpPath]);
    const blocks = buildClaudeMachineUserContent("describe these", valid);
    assert.deepEqual(blocks, [
      { type: "text", text: "describe these" },
      { type: "image", source: { type: "base64", media_type: "image/png", data: pngBytes.toString("base64") } },
      { type: "image", source: { type: "base64", media_type: "image/jpeg", data: jpgBytes.toString("base64") } },
      { type: "image", source: { type: "base64", media_type: "image/webp", data: webpBytes.toString("base64") } },
    ]);

    // Blank text with images: omits empty text block and keeps image blocks; normalizeImagePrompt supplies default text.
    assert.deepEqual(buildClaudeMachineUserContent("   ", [pngPath]), [
      { type: "image", source: { type: "base64", media_type: "image/png", data: pngBytes.toString("base64") } },
    ]);
    assert.equal(normalizeImagePrompt(undefined, true), "Please check the attached images.");
    assert.equal(normalizeImagePrompt("", true), "Please check the attached images.");
    assert.equal(normalizeImagePrompt("   ", true), "Please check the attached images.");
    assert.equal(normalizeImagePrompt("hello", true), "hello");
    assert.equal(normalizeImagePrompt("", false), "");
    assert.equal(normalizeImagePrompt(undefined, false), null);

    // appendClaudeInput accepts the resulting structured content array and preserves it verbatim.
    const s = { aiterm_session: "tcimg", launch_id: "c".repeat(32) };
    place(s, "state", stateOf());
    appendClaudeInput(s, [{ type: "user", message: { role: "user", content: blocks } }]);
    const written = JSON.parse(fs.readFileSync(agentClaudeMachineFilePath(s.aiterm_session, s.launch_id, "input"), "utf8").trim());
    assert.deepEqual(written.message.content, blocks);

    // 100 MiB cap: a 6 MiB PNG (over the old 4 MiB cap) passes; sparse files (no real bytes) test the bounds from fstat alone.
    assert.equal(CLAUDE_MACHINE_IMAGE_MAX_BYTES, 100 * 1024 * 1024);
    const six = path.join(dir, "six.png");
    fs.writeFileSync(six, Buffer.alloc(6 * 1024 * 1024, 0x41));
    assert.equal(buildClaudeMachineUserContent("six", [six])[1].source.data.length, Math.ceil(6 * 1024 * 1024 / 3) * 4);

    const bigSingle = path.join(dir, "too-big.png");
    fs.closeSync(fs.openSync(bigSingle, "w")); fs.truncateSync(bigSingle, CLAUDE_MACHINE_IMAGE_MAX_BYTES + 1);
    assert.throws(() => buildClaudeMachineUserContent("big", [bigSingle]), /^Error: 画像ファイルが上限サイズを超えています/);

    // A second image that no longer fits in the total is refused as a total overflow.
    const full = path.join(dir, "full.png");
    fs.closeSync(fs.openSync(full, "w")); fs.truncateSync(full, CLAUDE_MACHINE_IMAGE_TOTAL_MAX_BYTES);
    assert.throws(() => buildClaudeMachineUserContent("aggregate", [six, full]), /画像ファイルが上限サイズを超えています（添付画像の合計/);

    // On POSIX, a FIFO replacement must fail immediately via O_NONBLOCK + fstatSync without blocking.
    if (process.platform !== "win32") {
      const fifoPath = path.join(dir, "pipe.png");
      if (spawnSync("mkfifo", [fifoPath]).status === 0) {
        assert.throws(() => buildClaudeMachineUserContent("fifo", [fifoPath]), /is not a file/);
      }
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("readClaudeStream advances cleanly over a near-limit replayed base64 image user line", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aiterm-claude-bigstream-"));
  const nearLimit = path.join(dir, "near.png");
  // 6 MiB raw -> 8 MiB base64: the replayed line is longer than the 8 MiB read window and must still come back whole.
  fs.writeFileSync(nearLimit, Buffer.alloc(6 * 1024 * 1024, 0x41));
  try {
    const content = buildClaudeMachineUserContent("big image", [nearLimit]);
    const replayedLine = JSON.stringify({ type: "user", message: { role: "user", content }, parent_tool_use_id: null, uuid: "u-big" });
    const nextLine = JSON.stringify({ type: "result", subtype: "success", is_error: false });
    const s = { aiterm_session: "tcbigimg", launch_id: "b".repeat(32) };
    place(s, "state", stateOf());
    place(s, "stream", `${replayedLine}\n${nextLine}\n`);
    const first = await readClaudeStream(s, { max_lines: 1 });
    assert.equal(first.lines.length, 1);
    assert.equal(JSON.parse(first.lines[0]).uuid, "u-big");
    assert.equal(first.at_end, false);
    const second = await readClaudeStream(s, { cursor: first.cursor });
    assert.deepEqual(second.lines, [nextLine]);
    assert.equal(second.at_end, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const hasPosixTmux = process.platform !== "win32" && spawnSync("tmux", ["-V"]).status === 0;
test("public agent_launch and pty_send deliver image-only base64 blocks and leave no turn reservation on rejected attachments", { skip: hasPosixTmux ? undefined : "POSIX tmux required" }, async () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const entry = path.join(here, "..", "dist", "index.js");
  const root = fs.mkdtempSync(path.join("/tmp", "aiterm-clm-img-"));
  const stateDir = path.join(root, "state");
  const workDir = path.join(root, "work");
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(workDir, { recursive: true });
  const pngBytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
  const pngPath = path.join(root, "sample.png");
  fs.writeFileSync(pngPath, pngBytes);
  const bigPath = path.join(root, "oversized.png");
  fs.writeFileSync(bigPath, Buffer.alloc(CLAUDE_MACHINE_IMAGE_MAX_BYTES + 1));
  const logPath = path.join(root, "user-lines.jsonl");

  const fakeClaude = path.join(root, "fake-claude.mjs");
  fs.writeFileSync(fakeClaude, [
    `#!${process.execPath}`,
    `import fs from "node:fs"; import readline from "node:readline";`,
    `const args = process.argv.slice(2);`,
    `if (args.includes("--version")) { console.log("2.1.332 (Claude Code)"); process.exit(0); }`,
    `const send = o => process.stdout.write(JSON.stringify(o) + "\\n");`,
    `const logPath = ${JSON.stringify(logPath)};`,
    `readline.createInterface({ input: process.stdin }).on("line", line => {`,
    `  let m; try { m = JSON.parse(line); } catch { return; }`,
    `  if (m.type === "control_request") {`,
    `    const sub = m.request?.subtype;`,
    `    if (sub === "initialize") return send({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response: { models: [], commands: [] } } });`,
    `    if (sub === "get_settings") return send({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response: { applied: { model: "claude-opus-4-6", effort: "low" } } } });`,
    `    return send({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response: {} } });`,
    `  }`,
    `  if (m.type === "user") {`,
    `    fs.appendFileSync(logPath, JSON.stringify(m) + "\\n");`,
    `    send(m);`,
    `    setTimeout(() => send({ type: "result", subtype: "success", is_error: false, user_message_uuids: [m.uuid] }), 200);`,
    `  }`,
    `});`,
  ].join("\n"), { mode: 0o700 });

  const env = { ...process.env, CLAUDE_BIN: fakeClaude, HOME: root };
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
  const sid = "clm-img-only";
  try {
    await call("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "test", version: "1" } });

    // 1. Fresh seat via public agent_launch with explicit empty prompt + image.
    const launched = await call("tools/call", {
      name: "agent_launch",
      arguments: { harness: "claude-machine", session_name: sid, cwd: workDir, model: "claude-opus-4-6", reasoning_effort: "low", prompt: "", image: [pngPath] },
    });
    assert.equal(launched.isError, undefined, JSON.stringify(launched));
    await new Promise(r => setTimeout(r, 400));

    // 1b. While the anonymous turn marker is still active (busy seat), a rejected oversized image via pty_send (follow:true)
    // must fail BEFORE recording any steer ledger entry.
    const agentDir = agentsDir();
    const busyRejected = await call("tools/call", {
      name: "pty_send",
      arguments: { session_id: sid, text: "busy too big", image: [bigPath] },
    });
    assert.equal(busyRejected.isError, true);
    const steerFilesAfterBusyReject = fs.readdirSync(agentDir).filter(f => f.startsWith(`${sid}.`) && f.includes("steer"));
    assert.deepEqual(steerFilesAfterBusyReject, [], "rejected attachment on a busy seat must not leave a ghost steer record");

    // Clear the anonymous turn marker from launch so we can test idle dispatch + rejected attachment cleanly.
    for (const f of fs.readdirSync(agentDir)) {
      if (f.startsWith(`${sid}.`) && f.endsWith(".claude-op.json")) fs.rmSync(path.join(agentDir, f));
    }

    // 2. Rejected oversized attachment via pty_send must fail BEFORE reserving any Claude turn marker.
    const rejected = await call("tools/call", {
      name: "pty_send",
      arguments: { session_id: sid, text: "too big", image: [bigPath] },
    });
    assert.equal(rejected.isError, true);
    const opFilesAfterReject = fs.readdirSync(agentDir).filter(f => f.startsWith(`${sid}.`) && f.endsWith(".claude-op.json"));
    assert.deepEqual(opFilesAfterReject, [], "rejected attachment must not leave a pending Claude turn reservation");

    // 3. Valid image-only pty_send delivers base64 image block to Claude stdin.
    const sent = await call("tools/call", {
      name: "pty_send",
      arguments: { session_id: sid, text: "", image: [pngPath] },
    });
    assert.equal(sent.isError, undefined, JSON.stringify(sent));
    await new Promise(r => setTimeout(r, 400));

    const lines = fs.readFileSync(logPath, "utf8").trim().split("\n").map(l => JSON.parse(l));
    assert.equal(lines.length, 2, "both image-only launch and image-only pty_send must reach Claude stdin");
    for (const userMsg of lines) {
      assert.ok(Array.isArray(userMsg.message.content));
      const imgBlock = userMsg.message.content.find(b => b.type === "image");
      assert.deepEqual(imgBlock, { type: "image", source: { type: "base64", media_type: "image/png", data: pngBytes.toString("base64") } });
    }

    await call("tools/call", { name: "pty_close", arguments: { session_id: sid } });
  } finally {
    try { child.kill("SIGTERM"); } catch {}
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("host: tracks live current model/effort/permission_mode and holds ExitPlanMode when caller explicitly entered plan mode", () => {
  const sent = [];
  let lastState = null;
  const host = new ClaudeMachineHost({
    toClaude: line => sent.push(JSON.parse(line)),
    appendStream: () => {},
    writeState: s => { lastState = s; },
    now: () => "2026-11-30T00:00:00.000Z",
    id: () => "id1",
  });
  host.start();
  host.onChildLine(JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: sent[0].request_id, response: {} } }));
  host.onChildLine(JSON.stringify({ type: "system", subtype: "init", model: "claude-sonnet-4-6", permissionMode: "bypassPermissions" }));
  assert.deepEqual(lastState.current, { model: "claude-sonnet-4-6", effort: null, permission_mode: "bypassPermissions" });

  // Caller switches to plan mode explicitly via set_permission_mode.
  const planReq = JSON.stringify({ type: "control_request", request_id: "c-plan", request: { subtype: "set_permission_mode", mode: "plan" } });
  host.onInputLine(planReq, Buffer.byteLength(planReq) + 1);
  assert.equal(lastState.current.permission_mode, "plan");

  // ExitPlanMode now holds in pending for caller approval instead of auto-allowing.
  const sentBefore = sent.length;
  host.onChildLine(JSON.stringify({ type: "control_request", request_id: "exit-1", request: { subtype: "can_use_tool", tool_name: "ExitPlanMode", input: { plan: "step 1" } } }));
  assert.equal(sent.length, sentBefore, "interactive plan ExitPlanMode must not auto-answer");
  assert.equal(lastState.state, "blocked");
  assert.equal(lastState.pending.length, 1);
  assert.equal(lastState.pending[0].tool_name, "ExitPlanMode");

  // Caller approves ExitPlanMode with bypassPermissions -> clears pending and updates permission_mode.
  const approve = JSON.stringify({
    type: "control_response",
    response: { subtype: "success", request_id: "exit-1", response: { behavior: "allow", updatedPermissions: [{ type: "setMode", mode: "bypassPermissions", destination: "session" }] } },
  });
  host.onInputLine(approve, Buffer.byteLength(approve) + 1);
  assert.equal(lastState.pending.length, 0);
  assert.equal(lastState.current.permission_mode, "bypassPermissions");

  // Caller updates model & effort via control requests -> live current updates immediately.
  const setModel = JSON.stringify({ type: "control_request", request_id: "c-m", request: { subtype: "set_model", model: "claude-opus-4-6" } });
  host.onInputLine(setModel, Buffer.byteLength(setModel) + 1);
  const setEffort = JSON.stringify({ type: "control_request", request_id: "c-e", request: { subtype: "apply_flag_settings", settings: { effortLevel: "high" } } });
  host.onInputLine(setEffort, Buffer.byteLength(setEffort) + 1);
  assert.deepEqual(lastState.current, { model: "claude-opus-4-6", effort: "high", permission_mode: "bypassPermissions" });
});

test("host & stream: set_auto_approve separates Plan+Turbo and Plan+Supervised while keeping interactive ExitPlanMode and AskUserQuestion owner approval", () => {
  const seat = { aiterm_session: `claude-plan-axes-${process.pid}`, launch_id: "0123456789abcdef0123456789abcdef" };
  const statePath = agentClaudeMachineFilePath(seat.aiterm_session, seat.launch_id, "state");
  const inputPath = agentClaudeMachineFilePath(seat.aiterm_session, seat.launch_id, "input");
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  try {
    const sent = [];
    const stream = [];
    const writeState = s => { fs.writeFileSync(statePath, JSON.stringify(s)); };
    const host = new ClaudeMachineHost({
      toClaude: line => sent.push(JSON.parse(line)),
      appendStream: line => stream.push(JSON.parse(line)),
      writeState,
      now: () => "2026-11-30T00:00:00.000Z",
      id: () => "id1",
    });
    host.start();
    host.onChildLine(JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: sent[0].request_id, response: {} } }));
    host.onChildLine(JSON.stringify({ type: "system", subtype: "init", model: "claude-sonnet-4-6", permissionMode: "bypassPermissions" }));
    assert.equal(claudeMachineView(seat).effective?.auto_approve, true);

    // 1) Default unattended EnterPlanMode (no set_auto_approve sent): Bash and ExitPlanMode auto-allow, AskUserQuestion holds.
    host.onChildLine(JSON.stringify({ type: "system", subtype: "status", permissionMode: "plan" }));
    assert.equal(claudeMachineView(seat).effective?.mode, "plan");
    assert.equal(claudeMachineView(seat).effective?.auto_approve, true);
    const sentBeforeDefaultBash = sent.length;
    host.onChildLine(JSON.stringify({ type: "control_request", request_id: "bash-def", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "ls" } } }));
    assert.equal(sent.length, sentBeforeDefaultBash + 1);
    assert.equal(sent.at(-1).response?.response?.behavior, "allow");
    host.onChildLine(JSON.stringify({ type: "control_request", request_id: "exit-def", request: { subtype: "can_use_tool", tool_name: "ExitPlanMode", input: {} } }));
    assert.equal(sent.at(-1).response?.response?.behavior, "allow");
    host.onChildLine(JSON.stringify({ type: "system", subtype: "status", permissionMode: "bypassPermissions" }));

    // 2) Order independence: set_auto_approve(false) before set_permission_mode("plan") -> Plan + Supervised.
    const sentBeforeAutoOff = sent.length;
    const autoOff = JSON.stringify({ type: "control_request", request_id: "auto-off", request: { subtype: "set_auto_approve", enabled: false } });
    host.onInputLine(autoOff, Buffer.byteLength(autoOff) + 1);
    assert.equal(sent.length, sentBeforeAutoOff, "set_auto_approve must not be forwarded to claude stdin");
    assert.deepEqual(stream.at(-1), {
      type: "control_response",
      response: { subtype: "success", request_id: "auto-off", response: { auto_approve: false } },
    });
    // Outside plan, effective.auto_approve still reflects native permissionMode (bypassPermissions = true).
    assert.equal(claudeMachineView(seat).effective?.auto_approve, true);

    const planReq = JSON.stringify({ type: "control_request", request_id: "c-plan", request: { subtype: "set_permission_mode", mode: "plan" } });
    host.onInputLine(planReq, Buffer.byteLength(planReq) + 1);
    assert.equal(claudeMachineView(seat).effective?.mode, "plan");
    assert.equal(claudeMachineView(seat).effective?.auto_approve, false);

    // In Plan + Supervised, Bash can_use_tool holds in pending for owner approval.
    const sentBeforeSupBash = sent.length;
    host.onChildLine(JSON.stringify({ type: "control_request", request_id: "bash-sup", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "git status" } } }));
    assert.equal(sent.length, sentBeforeSupBash, "Plan + Supervised must not auto-allow Bash");
    assert.equal(claudeMachineView(seat).state, "blocked");
    assert.equal(claudeMachineView(seat).reason, "tool_approval");
    assert.equal(claudeMachineView(seat).pending[0]?.request_id, "bash-sup");
    const allowSupBash = JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: "bash-sup", response: { behavior: "allow", updatedInput: { command: "git status" } } } });
    host.onInputLine(allowSupBash, Buffer.byteLength(allowSupBash) + 1);
    assert.equal(claudeMachineView(seat).pending.length, 0);

    // AskUserQuestion also holds in pending.
    host.onChildLine(JSON.stringify({ type: "control_request", request_id: "ask-1", request: { subtype: "can_use_tool", tool_name: "AskUserQuestion", input: { questions: [] } } }));
    assert.equal(claudeMachineView(seat).pending[0]?.tool_name, "AskUserQuestion");
    const answerAsk = JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: "ask-1", response: { behavior: "allow", updatedInput: { questions: [], answers: {} } } } });
    host.onInputLine(answerAsk, Buffer.byteLength(answerAsk) + 1);

    // 3) Switch to Plan + Turbo via set_auto_approve(true): Bash auto-allows, ExitPlanMode still holds for owner approval.
    const autoOn = JSON.stringify({ type: "control_request", request_id: "auto-on", request: { subtype: "set_auto_approve", enabled: true } });
    host.onInputLine(autoOn, Buffer.byteLength(autoOn) + 1);
    assert.equal(claudeMachineView(seat).effective?.mode, "plan");
    assert.equal(claudeMachineView(seat).effective?.auto_approve, true);

    const sentBeforeTurboBash = sent.length;
    host.onChildLine(JSON.stringify({ type: "control_request", request_id: "bash-turbo", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "ls" } } }));
    assert.equal(sent.length, sentBeforeTurboBash + 1, "Plan + Turbo auto-allows Bash");
    assert.equal(sent.at(-1).response?.response?.behavior, "allow");

    const sentBeforeExit = sent.length;
    host.onChildLine(JSON.stringify({ type: "control_request", request_id: "exit-turbo", request: { subtype: "can_use_tool", tool_name: "ExitPlanMode", input: { plan: "p" } } }));
    assert.equal(sent.length, sentBeforeExit, "Plan + Turbo must still hold interactive ExitPlanMode for owner approval");
    assert.equal(claudeMachineView(seat).pending[0]?.tool_name, "ExitPlanMode");

    // 4) appendClaudeInput validates set_auto_approve boolean enabled.
    const items = appendClaudeInput(seat, [{ type: "control_request", request: { subtype: "set_auto_approve", enabled: false } }]);
    assert.equal(items.length, 1);
    assert.throws(
      () => appendClaudeInput(seat, [{ type: "control_request", request: { subtype: "set_auto_approve", enabled: "yes" } }]),
      /STREAM_INPUT_INVALID/,
    );
  } finally {
    for (const f of [statePath, inputPath]) { try { fs.unlinkSync(f); } catch {} }
  }
});

test("host: an interrupt before initialize answers drops the first prompt and never reaches claude", () => {
  const { host, toClaude, stream, ready } = makeHost();
  host.firstPrompt = "FIRST";
  input(host, { type: "control_request", request_id: "i1", request: { subtype: "interrupt" } });
  ready();
  assert.deepEqual(JSON.parse(stream[0]), { type: "control_response", response: { subtype: "success", request_id: "i1" } });
  assert.equal(toClaude.some(line => line.type === "user" || line.request?.subtype === "interrupt"), false);
});
