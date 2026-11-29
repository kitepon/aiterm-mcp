// Shared ACP v1 machine host & stream foundation tests.
import "./seat-env.mjs"; // 最初のimportに置く（ADR 0121）
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { acpMachineMarker, acpMachineMarkerLine } from "../dist/acp-machine.js";
import { AcpMachineHost, parseAcpHostArgs } from "../dist/acp-machine-host.js";
import {
  agentAcpMachineFilePath,
  acpMachineObserverScreen,
  acpMachineView,
  appendAcpInput,
  readAcpStream,
  readAcpStreamLine,
  waitAcpInputConsumed,
} from "../dist/acp-machine-stream.js";

function harness(options = { mode: "new", cwd: "/work" }) {
  const sent = [];
  const stream = [];
  const states = [];
  const order = [];
  let seq = 0;
  const host = new AcpMachineHost({
    toChild: l => sent.push(JSON.parse(l)),
    appendStream: l => { stream.push(l); order.push("stream"); },
    writeState: st => { states.push(structuredClone(st)); if (st.pending.length > 0) order.push("pending"); },
    id: () => `id-${++seq}`,
    now: () => "2026-11-29T00:00:00.000Z",
  }, options);
  const reply = (req, result) => host.onChildLine(JSON.stringify({ jsonrpc: "2.0", id: req.id, result }));
  const replyError = (req, error) => host.onChildLine(JSON.stringify({ jsonrpc: "2.0", id: req.id, error }));
  const child = obj => host.onChildLine(JSON.stringify(obj));
  const input = obj => { const s = JSON.stringify(obj); host.onInputLine(s, Buffer.byteLength(s) + 1); };
  const lastState = () => states.at(-1);
  const calls = method => sent.filter(m => m.method === method);
  return { host, sent, stream, states, order, reply, replyError, child, input, lastState, calls };
}

test("host: initialize advertises no unowned fs/terminal capabilities, redacts authenticate from stream, and opens session/new", () => {
  const t = harness({ mode: "new", cwd: "/work", authMethod: "cursor_login" });
  t.host.start();
  const initReq = t.calls("initialize")[0];
  assert.deepEqual(initReq.params.clientCapabilities, {}, "never advertise unowned fs/terminal capabilities");
  t.reply(initReq, {
    protocolVersion: 1,
    agentCapabilities: { loadSession: true, promptCapabilities: { image: true } },
  });

  const authReq = t.calls("authenticate")[0];
  assert.equal(authReq.params.methodId, "cursor_login");
  t.reply(authReq, { secret_token: "SHOULD_NOT_APPEAR_IN_STREAM" });
  assert.equal(t.stream.some(l => l.includes("SHOULD_NOT_APPEAR_IN_STREAM")), false, "auth exchange is never retained in stream");

  const newReq = t.calls("session/new")[0];
  assert.deepEqual(newReq.params, { cwd: "/work", mcpServers: [] });
  t.reply(newReq, {
    sessionId: "sess-1",
    models: { currentModelId: "model-a" },
    modes: { currentModeId: "agent", availableModes: [{ id: "agent" }, { id: "plan" }] },
    configOptions: [{ id: "model", currentValue: "model-a" }, { id: "mode", currentValue: "agent" }],
  });

  assert.equal(t.lastState().state, "idle");
  assert.equal(t.lastState().session_id, "sess-1");
  assert.deepEqual(t.lastState().started, {
    session_id: "sess-1",
    model: "model-a",
    mode: "agent",
    load_session: true,
    image_capable: true,
    config_option_ids: ["model", "mode"],
    available_modes: ["agent", "plan"],
  });
});

test("host: session/load keeps replay separate from live completion and refuses fallback when unadvertised or failed", () => {
  // 1. Unadvertised loadSession -> exited, never falls back to session/new.
  const t1 = harness({ mode: "load", cwd: "/work", sessionId: "sess-old" });
  t1.host.start();
  t1.reply(t1.calls("initialize")[0], { protocolVersion: 1, agentCapabilities: { loadSession: false } });
  assert.equal(t1.calls("session/load").length, 0);
  assert.equal(t1.calls("session/new").length, 0, "must never silently fall back to session/new");
  assert.equal(t1.lastState().state, "exited");

  // 2. Failed session/load -> exited, never falls back to session/new.
  const t2 = harness({ mode: "load", cwd: "/work", sessionId: "sess-missing" });
  t2.host.start();
  t2.reply(t2.calls("initialize")[0], { protocolVersion: 1, agentCapabilities: { loadSession: true } });
  t2.replyError(t2.calls("session/load")[0], { code: -32000, message: "not found" });
  assert.equal(t2.calls("session/new").length, 0);
  assert.equal(t2.lastState().state, "exited");
  assert.equal(t2.lastState().loading, false);

  // 3. Successful session/load: replayed updates occur while loading=true and never set last_result.
  const t3 = harness({ mode: "load", cwd: "/work", sessionId: "sess-ok" });
  t3.host.start();
  t3.reply(t3.calls("initialize")[0], { protocolVersion: 1, agentCapabilities: { loadSession: true } });
  assert.equal(t3.lastState().loading, true);
  t3.child({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "sess-ok", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "old" } } } });
  assert.equal(t3.lastState().last_result, null, "session/load replay is never a live completion");
  t3.reply(t3.calls("session/load")[0], { models: { currentModelId: "grok-4.6" }, configOptions: [{ id: "model", currentValue: "grok-4.6" }] });
  assert.equal(t3.lastState().loading, false);
  assert.equal(t3.lastState().state, "idle");
  assert.equal(t3.lastState().session_id, "sess-ok");
  assert.equal(t3.lastState().last_result, null);
});

test("host: session/prompt correlates result, queues overlapping user lines, and records child EOF as transport error", () => {
  const t = harness({ mode: "new", cwd: "/work" });
  t.host.start();
  t.reply(t.calls("initialize")[0], { protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: { image: true } } });
  t.reply(t.calls("session/new")[0], { sessionId: "S1" });

  // Send first prompt with image block + queue a second prompt while first is active.
  t.input({
    type: "user",
    uuid: "u-1",
    message: { role: "user", content: [{ type: "text", text: "hi" }, { type: "image", data: "AA==", mimeType: "image/png" }] },
  });
  t.input({ type: "user", uuid: "u-2", message: { role: "user", content: "second" } });
  assert.equal(t.calls("session/prompt").length, 1, "second user line is queued until active prompt completes");
  assert.equal(t.lastState().state, "busy");
  assert.equal(t.lastState().active_prompt_id, "u-1");

  // Updates alone never complete the turn.
  t.child({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "S1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "hello" } } } });
  assert.equal(t.lastState().state, "busy");
  assert.equal(t.lastState().last_result, null);

  // Terminal response for u-1 commits last_result and drains queued u-2.
  t.reply(t.calls("session/prompt")[0], { stopReason: "end_turn" });
  assert.equal(t.lastState().last_result.prompt_id, "u-1");
  assert.equal(t.lastState().last_result.stop_reason, "end_turn");
  assert.equal(t.lastState().last_result.is_error, false);
  assert.equal(t.lastState().last_result.transport_error, false);
  assert.ok(t.lastState().last_result.stream_cursor > 0);
  assert.equal(t.calls("session/prompt").length, 2, "queued u-2 starts after u-1 completes");
  assert.equal(t.lastState().active_prompt_id, "u-2");

  // Child EOF during active u-2 records transport_error=true, never successful completion.
  t.host.onChildExit();
  assert.equal(t.lastState().state, "exited");
  assert.equal(t.lastState().last_result.prompt_id, "u-2");
  assert.equal(t.lastState().last_result.is_error, true);
  assert.equal(t.lastState().last_result.transport_error, true);
});

test("host: session/request_permission is published before its stream line (N102), waits for caller, and receives cancelled outcome on explicit session/cancel", () => {
  const t = harness({ mode: "new", cwd: "/work" });
  t.host.start();
  t.reply(t.calls("initialize")[0], { protocolVersion: 1, agentCapabilities: {} });
  t.reply(t.calls("session/new")[0], { sessionId: "S1" });
  t.input({ type: "user", uuid: "u-1", message: { role: "user", content: "run tool" } });
  t.order.length = 0;

  // Incoming permission request: pending published before stream line, never auto-answered.
  const sentBefore = t.sent.length;
  t.child({ jsonrpc: "2.0", id: 99, method: "session/request_permission", params: { sessionId: "S1", toolCall: { title: "bash" } } });
  assert.equal(t.order[0], "pending", "pending state must be published before the stream line (N102)");
  assert.ok(t.order.indexOf("pending") < t.order.indexOf("stream"));
  assert.equal(t.sent.length, sentBefore, "permission request is never auto-answered");
  assert.equal(t.lastState().state, "blocked");
  assert.equal(t.lastState().reason, "tool_approval");
  assert.equal(t.lastState().pending[0].request_id, "99");

  // Explicit cancel: sends session/cancel notification, answers pending permission with cancelled outcome, and awaits original prompt's terminal response.
  t.input({ type: "control", request_id: "c-1", request: { subtype: "cancel" } });
  assert.equal(t.calls("session/cancel").length, 1);
  assert.deepEqual(t.calls("session/cancel")[0].params, { sessionId: "S1" });
  const permReply = t.sent.find(m => m.id === 99 && m.result);
  assert.deepEqual(permReply.result, { outcome: { outcome: "cancelled" } });
  assert.equal(t.lastState().pending.length, 0);
  assert.equal(t.lastState().state, "busy", "remains busy until original session/prompt returns its terminal response");

  t.reply(t.calls("session/prompt")[0], { stopReason: "cancelled" });
  assert.equal(t.lastState().state, "idle");
  assert.equal(t.lastState().last_result.stop_reason, "cancelled");
});

test("host: set_mode, set_config_option, and set_model pin sessionId to this host", () => {
  const t = harness({ mode: "new", cwd: "/work" });
  t.host.start();
  t.reply(t.calls("initialize")[0], { protocolVersion: 1, agentCapabilities: {} });
  t.reply(t.calls("session/new")[0], { sessionId: "S-OWN" });

  t.input({ type: "control", request_id: "m1", request: { subtype: "set_mode", modeId: "plan" } });
  assert.deepEqual(t.calls("session/set_mode")[0].params, { sessionId: "S-OWN", modeId: "plan" });
  t.reply(t.calls("session/set_mode")[0], {});

  t.input({ type: "control", request_id: "c1", request: { subtype: "set_config_option", configId: "reasoning_effort", value: "medium" } });
  assert.deepEqual(t.calls("session/set_config_option")[0].params, { sessionId: "S-OWN", configId: "reasoning_effort", value: "medium" });
  t.reply(t.calls("session/set_config_option")[0], {});

  t.input({ type: "control", request_id: "md1", request: { subtype: "set_model", modelId: "grok-4.6" } });
  assert.deepEqual(t.calls("session/set_model")[0].params, { sessionId: "S-OWN", modelId: "grok-4.6" });
  t.reply(t.calls("session/set_model")[0], {});

  const ctrlReplies = t.stream.map(l => JSON.parse(l)).filter(m => m.aiterm === "control_response");
  assert.equal(ctrlReplies.length, 3);
  assert.ok(ctrlReplies.every(r => r.ok === true));
});

test("stream/input/state helpers enforce cursor, pending responses, observer marker, and host args", async () => {
  assert.deepEqual(acpMachineMarker(acpMachineMarkerLine("blocked", "tool_approval")), { state: "blocked", reason: "tool_approval" });
  const parsed = parseAcpHostArgs(["--mode", "load", "--session", "S1", "--", "cursor-agent", "acp"]);
  assert.equal(parsed.flag("--mode"), "load");
  assert.equal(parsed.flag("--session"), "S1");
  assert.deepEqual(parsed.child, ["cursor-agent", "acp"]);

  const seat = { aiterm_session: "tacp", launch_id: "a".repeat(32) };
  const statePath = agentAcpMachineFilePath(seat.aiterm_session, seat.launch_id, "state");
  const streamPath = agentAcpMachineFilePath(seat.aiterm_session, seat.launch_id, "stream");
  const line0 = '{"jsonrpc":"2.0","id":7,"method":"session/request_permission"}\n';
  fs.writeFileSync(streamPath, line0 + '{"jsonrpc":"2.0","method":"session/update"}\n', { mode: 0o600 });
  fs.writeFileSync(statePath, JSON.stringify({
    schema: "aiterm.acp-machine-state.v1",
    state: "blocked",
    reason: "tool_approval",
    pending: [{ request_id: "7", method: "session/request_permission", stream_offset: 0, stream_end: Buffer.byteLength(line0) }],
    input_bytes_consumed: 0,
    session_id: "S1",
    active_prompt_id: "u1",
    loading: false,
    last_result: null,
    exited: false,
    at: "t1",
  }), { mode: 0o600 });

  assert.equal(acpMachineView(seat).state, "blocked");
  assert.equal(acpMachineObserverScreen(seat), "[aiterm-machine] state=blocked reason=tool_approval");
  assert.equal(readAcpStreamLine(seat, 0), line0.trim());

  const r1 = await readAcpStream(seat, { max_lines: 1 });
  assert.equal(r1.lines.length, 1);
  assert.equal(r1.at_end, false);
  const r2 = await readAcpStream(seat, { cursor: r1.cursor });
  assert.equal(r2.lines.length, 1);
  assert.equal(r2.at_end, true);

  const items = appendAcpInput(seat, [
    { type: "user", message: { role: "user", content: "hi" } },
    { type: "control", request: { subtype: "cancel" } },
    { type: "response", request_id: "7", result: { outcome: { outcome: "selected", optionId: "allow" } } },
  ]);
  assert.equal(items.length, 3);
  assert.throws(() => appendAcpInput(seat, [{ type: "response", request_id: "999", result: {} }]), /STREAM_REQUEST_NOT_PENDING/);
  assert.throws(() => appendAcpInput(seat, [{ type: "control", request: { subtype: "set_mode" } }]), /STREAM_INPUT_INVALID/);

  // Simulate host consuming input.
  fs.writeFileSync(statePath, JSON.stringify({
    ...JSON.parse(fs.readFileSync(statePath, "utf8")),
    input_bytes_consumed: items[2].input_cursor,
  }), { mode: 0o600 });
  assert.equal(await waitAcpInputConsumed(seat, items[2].input_cursor, 500), true);
});
