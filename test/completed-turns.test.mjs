// aiterm-transcript-read for every harness but Claude Code (remote-terminal.md "Completed turns"): each reader against the record its CLI writes.
import "./seat-env.mjs";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";

import { agentEventPath } from "../dist/agent-shared.js";
import { agentAcpMachineFilePath } from "../dist/acp-machine-stream.js";
import { readCompletedTurns } from "../dist/completed-turns.js";
import { antigravityBindingFile } from "../dist/harnesses/antigravity.js";
import { cursorPromptWithLineage, cursorTranscriptForSession } from "../dist/harnesses/cursor.js";
import { grokSessionDirectory } from "../dist/harnesses/grok.js";
import { readInterimWords } from "../dist/interim-words.js";

const LAUNCH = "0123456789abcdef0123456789abcdef", ID = "11111111-2222-4333-8444-555555555555";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aiterm-turns-"));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const put = (file, ...records) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, records.map(record => `${JSON.stringify(record)}\n`).join("")); };
const seat = (kind, extra = {}) => ({ kind, aiterm_session: `turns-${kind}-${process.pid}`, launch_id: LAUNCH, created_at: "2027-01-01T00:00:00.000Z", cwd: tmp,
  event_file: agentEventPath(`turns-${kind}-${process.pid}`, LAUNCH), vendor_session_id: ID, initial_prompt: "none", agent_role: "subagent", parent_session_id: "host-root",
  delegation_depth: 1, lineage: `host-root>${kind}:x`, delegation_allowed: true, ...extra });
const read = (meta, cursor = null, max = 1 << 20) => readCompletedTurns(meta, cursor, max);
const pairs = result => result.turns.map(turn => [turn.user, turn.assistant]);

test("ACP stream: the recorded questions, a steer inside its turn, no failed or cancelled turn, and pages", () => {
  const meta = seat("opencode");
  const stream = agentAcpMachineFilePath(meta.aiterm_session, LAUNCH, "stream");
  const asked = (prompt_id, text) => ({ aiterm: "prompt_text", prompt_id, text });
  const say = text => ({ method: "session/update", params: { update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } } });
  const tool = { method: "session/update", params: { update: { sessionUpdate: "tool_call", toolCallId: "t" } } };
  const end = (prompt_id, stream_cursor, extra = {}) => ({ aiterm: "prompt_completed", rpc_id: 1, at: "2027-01-02T03:04:05.000Z", prompt_id, stop_reason: "end_turn", is_error: false, stream_cursor, ...extra });
  put(stream, say("replayed"), tool, { aiterm: "session_opened" }, asked("a", "one"), say("look"), tool, asked("b", "and two"), say("both"), end("b", 10, { superseded_prompt_ids: ["a"] }),
    asked("c", "stop"), say("partial"), end("c", 20, { stop_reason: "cancelled" }), asked("d", "fail"), end("d", 30, { is_error: true }), say("old host"), end("x", 40), asked("e", "five"), say("5"), end("e", 50));
  const all = read(meta);
  assert.deepEqual(all, { schema: "aiterm.transcript-turns.v1", turns: [
    { turnNumber: 10, user: "one\n\nand two", assistant: "lookboth", completedAt: "2027-01-02T03:04:05.000Z" },
    { turnNumber: 50, user: "five", assistant: "5", completedAt: "2027-01-02T03:04:05.000Z" }], cursor: { conversationId: LAUNCH, offset: 50 }, more: false });
  const first = read(meta, null, 1);
  assert.deepEqual([first.turns.length, first.cursor.offset, first.more], [1, 10, true]);
  assert.deepEqual(pairs(read(meta, first.cursor, 1)), [["five", "5"]]);
  assert.deepEqual(read(meta, all.cursor), { ...all, turns: [] }, "nothing new is no error");
  assert.equal(read(meta, { conversationId: "another", offset: 50 }).turns.length, 2, "another conversation starts from its beginning");
  // The same stream gives the words before a tool, whatever harness the seat runs.
  for (const kind of [meta, { ...meta, kind: "grok", grok_harness: "grok-machine" }, { ...meta, kind: "cursor", cursor_harness: "cursor-machine" }])
    assert.deepEqual(readInterimWords({ ...kind, initial_prompt: "done" }, 0).words.map(word => word.text), ["look"]);
});

test("Codex rollout: numbers from the turn IDs, steers, no failed turn and none a fork copied", () => {
  const thread = "01a2d34e-b99c-7a20-b128-0e3bb9099eb2", turn = ms => `01a2d34e-${ms}-7e52-ba85-b308ee7ca46a`;
  const meta = seat("codex", { codex_home: path.join(tmp, "codex"), hook_route: "shared_codex_home", vendor_session_id: thread });
  const event = payload => ({ timestamp: "2027-01-01T22:12:05.000Z", type: "event_msg", payload });
  const user = text => event({ type: "item_completed", item: { type: "UserMessage", content: [{ type: "text", text }] } });
  const run = (ms, texts, last, extra = {}) => [event({ type: "task_started", turn_id: turn(ms) }), ...texts.map(user), event({ type: "task_complete", turn_id: turn(ms), last_agent_message: last, ...extra })];
  put(path.join(meta.codex_home, "sessions", "2027", "01", "01", `rollout-2027-01-01T22-11-21-${thread}.jsonl`), { type: "session_meta", payload: { id: thread } },
    ...run("0001", ["copied"], "old"), ...run("be35", ["do it", "faster"], "done"), ...run("be36", ["x"], null, { error: { message: "boom" } }), ...run("be37", ["next"], "fine"),
    event({ type: "task_started", turn_id: turn("be38") }), user("running"));
  const result = read(meta);
  assert.deepEqual(pairs(result), [["do it\n\nfaster", "done"], ["next", "fine"]]);
  assert.deepEqual(result.cursor, { conversationId: thread, offset: 0x01a2d34ebe37 });
  assert.equal(result.turns[0].completedAt, "2027-01-01T22:12:05.000Z");
});

test("Grok history and events: wrappers off, send-now joined, an interrupted and a rewound turn left out", () => {
  const meta = seat("grok", { grok_home: path.join(tmp, "grok") });
  const dir = grokSessionDirectory(meta);
  const started = turn_number => ({ type: "turn_started", turn_number }), ended = (at, outcome = "completed", extra = {}) => ({ type: "turn_ended", ts: `2027-01-02T00:17:${at}.000Z`, outcome, ...extra });
  const user = (prompt_index, text) => ({ type: "user", prompt_index, content: [{ type: "text", text: `<user_query>\n${text}\n</user_query>` }] });
  put(path.join(dir, "events.jsonl"), started(0), ended("01"), started(1), ended("02", "cancelled", { cancellation_context: { trigger: "send_now" } }), started(2), ended("03"),
    started(3), ended("04"), started(3), ended("05"), started(4), ended("06", "interrupted"));
  put(path.join(dir, "chat_history.jsonl"), { type: "user", content: [{ type: "text", text: "<user_info>\nx" }] }, user(0, "one"), { type: "user", synthetic_reason: "system_reminder", content: [] },
    { type: "assistant", content: "ok" }, user(1, "two"), { type: "assistant", content: "" }, user(2, "now"), { type: "assistant", content: "both" }, user(3, "rewound"), { type: "assistant", content: "new" }, user(4, "stop"), { type: "assistant", content: "half" });
  const result = read(meta);
  assert.deepEqual(pairs(result), [["one", "ok"], ["two\n\nnow", "both"], ["rewound", "new"]]);
  assert.deepEqual(result.cursor, { conversationId: ID, offset: Date.parse("2027-01-02T00:17:05.000Z") });
});

test("Cursor transcript: launch marker and wrappers off, a message during the turn joined, the running turn waits", () => {
  const meta = seat("cursor", { cursor_home: path.join(tmp, "cursor") });
  const user = text => ({ role: "user", message: { content: [{ type: "text", text: `<timestamp>Friday</timestamp>\n<user_query>\n${text}\n</user_query>` }] } });
  const assistant = (...content) => ({ role: "assistant", message: { content: content.map(text => text === "TOOL" ? { type: "tool_use" } : { type: "text", text }) } });
  const file = cursorTranscriptForSession(meta, ID);
  const rows = [user(cursorPromptWithLineage(meta, "one")), assistant("look", "TOOL"), user("and two"), assistant("TOOL"), assistant("both"), { role: "user", message: { content: [{ type: "text", text: "<user_query>three</user_query>" }] } }, assistant("3")];
  put(file, ...rows);
  assert.deepEqual(read(meta).turns, [{ turnNumber: 2, user: "one\n\nand two", assistant: "both" }]);
  put(file, ...rows, { type: "turn_ended", status: "success" });
  assert.deepEqual(read(meta, { conversationId: ID, offset: 2 }).turns, [{ turnNumber: 3, user: "three", assistant: "3" }]);
  put(file, ...rows, { type: "turn_ended", status: "aborted" });
  assert.equal(read(meta).turns.length, 1);
});

test("Antigravity transcript: the last turn counts once the Stop hook has recorded it", () => {
  const meta = seat("antigravity", { antigravity_home: path.join(tmp, "agy") });
  const transcript = path.join(meta.antigravity_home, "brain", ID, ".system_generated", "logs", "transcript.jsonl");
  const user = (step_index, text) => ({ type: "USER_INPUT", step_index, content: `<USER_REQUEST>\n${text}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nx\n</ADDITIONAL_METADATA>` });
  const answer = (content, tool_calls) => ({ type: "PLANNER_RESPONSE", status: "DONE", created_at: "2027-01-02T00:00:00Z", content, ...(tool_calls ? { tool_calls } : {}) });
  put(transcript, user(0, "one"), answer("look", [{}]), user(2, "and two"), answer("both"), user(5, "three"), answer("3"));
  put(antigravityBindingFile(meta), { conversation_id: ID, transcript });
  put(meta.event_file);
  assert.deepEqual(read(meta).turns, [{ turnNumber: 3, user: "one\n\nand two", assistant: "both", completedAt: "2027-01-02T00:00:00Z" }]);
  put(meta.event_file, { type: "agent_done", turn_id: "5-0", done_status: "turn_done" });
  assert.deepEqual(pairs(read(meta, { conversationId: ID, offset: 3 })), [["three", "3"]]);
});
