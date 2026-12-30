// A claude-machine turn's end belongs to the dispatched input only when the host saw that input's uuid in it
// (docs/architecture/claude-machine-stream.md, observation-results.md).
import "./seat-env.mjs"; // 最初のimportに置く（ADR 0121）
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { core, skipAgentDone, readAgentMeta, writeAgentMeta, markFakeAgentReady, invokeClaudeStopHook } from "./core-agent-support.mjs";
import { ClaudeMachineHost } from "../dist/claude-machine-host.js";
import { claudeInputUuid } from "../dist/claude-machine.js";
import { agentClaudeMachineFilePath } from "../dist/harnesses/claude-machine.js";
import { agentClaudeOperationPath, claudeSessionTranscriptPath } from "../dist/harnesses/claude.js";
import { waitFailure } from "../dist/aiterm-wait-cli.js";
import { fileLines, LINE_CHUNK_BYTES } from "../dist/agent-shared.js";
import { readInterimWords } from "../dist/interim-words.js";

const OTHER = "00000000-0000-4000-8000-000000000001";

async function seat(run) {
  const [sid] = core.openAgent("claude", { agent_done: true });
  try {
    await markFakeAgentReady(sid, "claude");
    const receipt = await core.dispatchAgentTurn(sid, "INPUT_S");
    const meta = { ...readAgentMeta(sid), claude_harness: "claude-machine" };
    writeAgentMeta(sid, meta);
    const uuid = claudeInputUuid(receipt.input_id);
    const state = (name, { started = [], covered = [], terminal = "completed", old = false } = {}) =>
      fs.writeFileSync(agentClaudeMachineFilePath(sid, meta.launch_id, "state"), JSON.stringify({ schema: "aiterm.claude-machine-state.v1",
        state: name, reason: null, pending: [], input_bytes_consumed: 1e12, exited: false, at: new Date().toISOString(),
        last_result: { at: new Date().toISOString(), subtype: "success", terminal_reason: terminal, is_error: false, ...(old ? {} : { user_message_uuids: covered }) },
        ...(old ? {} : { started_commands: started }) }));
    const marker = agentClaudeOperationPath(sid, meta.launch_id);
    const stop = text => { const hook = invokeClaudeStopHook(meta, text, meta.vendor_session_id); assert.equal(hook.status, 0, hook.stderr); };
    const events = () => fs.readFileSync(meta.event_file, "utf8").trim().split("\n").map(line => JSON.parse(line));
    const wait = (extra = {}) => core.observeAgentDone(sid, { cursor: receipt.event_cursor, input_id: receipt.input_id, timeout: 0, ...extra });
    await run({ sid, meta, receipt, uuid, state, marker, stop, events, wait });
  } finally { core.closeSession(sid); }
}

test("a foreign Stop leaves the marker and the waiter; the turn that took the input completes it", { skip: skipAgentDone }, () => seat(async s => {
  s.state("busy", { started: [OTHER] });
  s.stop("foreign answer");
  assert.equal(fs.existsSync(s.marker), true);
  assert.equal(s.events().at(-1).input_id, undefined);
  assert.equal((await s.wait()).outcome, "running");
  assert.equal((await s.wait({ input_id: undefined })).outcome, "running", "a cursor-only wait takes the marker's input");
  s.state("busy", { started: [OTHER, s.uuid] }); // absorbed into the running turn
  s.stop("own answer");
  assert.equal(fs.existsSync(s.marker), false);
  const done = await s.wait();
  assert.equal(done.outcome, "done");
  assert.equal(done.input_id, s.receipt.input_id);
}));

test("a host older than the correlation keeps the marker rule", { skip: skipAgentDone }, () => seat(async s => {
  s.state("busy", { old: true });
  s.stop("answer");
  assert.equal(fs.existsSync(s.marker), false);
  assert.equal(s.events().at(-1).input_id, s.receipt.input_id);
}));

test("a busy host takes the text into the running turn even without a marker", { skip: skipAgentDone }, () => seat(async s => {
  fs.unlinkSync(s.marker);
  s.state("busy", { started: [OTHER] });
  assert.equal((await core.sendAgentMessage(s.sid, "STEER")).schema, "aiterm.agent-steer.v1");
}));

test("after an interrupt the next send releases the leftover marker, and its waiter ends as input_changed", { skip: skipAgentDone }, () => seat(async s => {
  s.state("idle", { covered: [s.uuid], terminal: "aborted_streaming" });
  const next = await core.sendAgentMessage(s.sid, "NEXT");
  assert.equal(next.schema, "aiterm.agent-dispatch.v1");
  assert.notEqual(next.input_id, s.receipt.input_id);
  assert.ok(s.events().some(e => e.type === "input_released" && e.input_id === s.receipt.input_id));
  await assert.rejects(s.wait(), error => {
    assert.match(error.message, /AGENT_WAIT_INPUT_CHANGED/);
    assert.equal(waitFailure(error).kind, "input_changed");
    return true;
  });
}));

test("an earlier turn's API error does not end a queued input", { skip: skipAgentDone }, () => seat(async s => {
  const transcript = claudeSessionTranscriptPath(s.meta);
  fs.mkdirSync(path.dirname(transcript), { recursive: true });
  fs.appendFileSync(transcript, JSON.stringify({ type: "assistant", isApiErrorMessage: true, sessionId: s.meta.vendor_session_id,
    timestamp: new Date(Date.now() + 1000).toISOString(), apiErrorStatus: 500, message: { content: [{ type: "text", text: "API Error" }] } }) + "\n");
  s.state("busy", { started: [OTHER] });
  // A machine seat refuses keys either way; which refusal answers says whether the turn still counts as pending.
  const refusal = () => { try { core.sendKey(s.sid, "Enter"); return ""; } catch (error) { return error.message; } };
  assert.doesNotMatch(refusal(), /STREAM_KEY_UNSUPPORTED/, "the marker is still pending");
  assert.equal(fs.existsSync(s.marker), true);
  s.state("busy", { started: [s.uuid] });
  assert.match(refusal(), /STREAM_KEY_UNSUPPORTED/);
}));

// Sparse 4 MiB+ lines: far past the longest JS string, a few blocks on disk.
function padPastStringLimit(file) {
  const fd = fs.openSync(file, "r+");
  try {
    let size = fs.fstatSync(fd).size;
    for (const end = size + 560 * 1024 * 1024; size < end;) { size += 4 * 1024 * 1024 + 12345; fs.writeSync(fd, "\n", size - 1); }
  } finally { fs.closeSync(fd); }
}

test("a wait started again on a turn longer than one string reads it in pieces and finds its API error", { skip: skipAgentDone }, t => seat(async s => {
  const transcript = claudeSessionTranscriptPath(s.meta);
  const row = text => JSON.stringify({ type: "assistant", isApiErrorMessage: true, sessionId: s.meta.vendor_session_id,
    timestamp: new Date(Date.now() + 1000).toISOString(), apiErrorStatus: 500, message: { content: [{ type: "text", text }] } }) + "\n";
  fs.mkdirSync(path.dirname(transcript), { recursive: true });
  fs.writeFileSync(transcript, "");
  padPastStringLimit(transcript);
  s.state("busy", { started: [s.uuid] });
  assert.equal((await s.wait()).outcome, "running", "a one-time look reads the whole backlog");
  fs.appendFileSync(transcript, row("API Error: 長い番"));
  const started = performance.now(), ended = await s.wait({ timeout: 600 });
  t.diagnostic(`restarted wait: ${fs.statSync(transcript).size} bytes in ${Math.round(performance.now() - started)} ms, peak RSS ${Math.round(process.resourceUsage().maxRSS / 1024)} MiB`);
  assert.equal(ended.outcome, "error");
  assert.equal(ended.error, "API Error: 長い番");
  assert.deepEqual(readInterimWords(s.meta, 0, { event_cursor: 0, unit: "byte", boundary: 0 }).words.map(word => word.text), ["API Error: 長い番"]);
  fs.rmSync(transcript);
}));

test("file lines read in pieces are the lines of the whole text", t => {
  const file = path.join(process.env.HOME, "file-lines.jsonl");
  t.after(() => fs.rmSync(file, { force: true }));
  // "あ" straddles the first chunk edge, and one line is longer than a chunk.
  for (const text of ["a".repeat(LINE_CHUNK_BYTES - 1) + "あ\nい\n" + "b".repeat(LINE_CHUNK_BYTES + 200_000) + "\ntail", "one\n\n", ""]) {
    fs.writeFileSync(file, text);
    for (const from of [0, Math.min(5, text.length)])
      assert.deepEqual([...fileLines(file, from)], fs.readFileSync(file).subarray(from).toString("utf8").split("\n"));
  }
});

test("host: a turn claude started by itself does not cover a queued input", () => {
  const toClaude = [], states = [];
  const host = new ClaudeMachineHost({ toClaude: l => toClaude.push(JSON.parse(l)), appendStream: () => {}, writeState: s => states.push(s), id: () => "host" });
  const child = o => host.onChildLine(JSON.stringify(o));
  const lifecycle = (id, state) => child({ type: "command_lifecycle", command_uuid: id, state });
  const send = uuid => host.onInputLine(JSON.stringify({ type: "user", uuid, message: { role: "user", content: "x" } }), 1);
  host.start();
  child({ type: "control_response", response: { subtype: "success", request_id: toClaude[0].request_id } });
  child({ type: "assistant" }); // self-started
  send("s");
  child({ type: "result", subtype: "success", user_message_uuids: [] });
  assert.equal(states.at(-1).state, "busy");
  lifecycle("s", "started");
  assert.deepEqual(states.at(-1).started_commands, ["s"]);
  child({ type: "result", subtype: "success" }); // no uuids field: the commands started since the last result
  assert.equal(states.at(-1).state, "idle");
  assert.deepEqual(states.at(-1).last_result.user_message_uuids, ["s"]);
  assert.deepEqual(states.at(-1).started_commands, []);
  send("a"); send("b");
  lifecycle("b", "cancelled");
  child({ type: "result", subtype: "success", user_message_uuids: ["a"] });
  assert.equal(states.at(-1).state, "idle");
});
