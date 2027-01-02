// Shared ACP v1 machine host & stream foundation tests.
import "./seat-env.mjs"; // 最初のimportに置く（ADR 0121）
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { acpMachineMarker, acpMachineMarkerLine } from "../dist/acp-machine.js";
import { AcpMachineHost, parseAcpHostArgs, resolveAcpChildSpawn } from "../dist/acp-machine-host.js";
import { agentEventPath, agentMetadataPath, writeAgentMetadata } from "../dist/agent-shared.js";
import { observeAcpDone } from "../dist/machine-seat.js";
import {
  agentAcpMachineFilePath,
  acpMachineObserverScreen,
  acpMachineView,
  appendAcpInput,
  readAcpStream,
  readAcpStreamLine,
  waitAcpInputConsumed,
} from "../dist/acp-machine-stream.js";
import { sendAgentMessage, streamSend } from "../dist/core.js";

function harness(options = { mode: "new", cwd: "/work" }, extraPorts = {}) {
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
    ...extraPorts,
  }, options);
  const reply = (req, result) => host.onChildLine(JSON.stringify({ jsonrpc: "2.0", id: req.id, result }));
  const replyError = (req, error) => host.onChildLine(JSON.stringify({ jsonrpc: "2.0", id: req.id, error }));
  const child = obj => host.onChildLine(JSON.stringify(obj));
  const input = obj => { const s = JSON.stringify(obj); host.onInputLine(s, Buffer.byteLength(s) + 1); };
  const lastState = () => states.at(-1);
  const calls = method => sent.filter(m => m.method === method);
  return { host, sent, stream, states, order, reply, replyError, child, input, lastState, calls };
}

test("ACP wait exposes only a correlated Grok free-subscription error as quota exhaustion", async t => {
  const meta = { aiterm_session: "grok-quota-test", launch_id: "a".repeat(32), kind: "grok",
    grok_harness: "grok-machine", vendor_session_id: "sess-1" };
  writeAgentMetadata(meta);
  const streamFile = agentAcpMachineFilePath(meta.aiterm_session, meta.launch_id, "stream");
  t.after(() => {
    fs.rmSync(streamFile, { force: true });
    fs.rmSync(agentMetadataPath(meta.aiterm_session, meta.launch_id), { force: true });
  });

  const marker = "subscription:free-usage-exhausted";
  const run = async (error, { seat = meta, skipReply = false, wrongId = false, transport = false } = {}) => {
    const h = harness();
    h.host.start();
    h.reply(h.calls("initialize")[0], { protocolVersion: 1 });
    h.reply(h.calls("session/new")[0], { sessionId: "sess-1" });
    const prefix = h.stream.join("\n") + "\n";
    h.input({ type: "user", uuid: "prompt-1", message: { role: "user", content: "question" } });
    if (transport) h.host.onChildExit();
    else h.replyError(h.calls("session/prompt")[0], error);
    const tail = h.stream.slice(transport ? -1 : -2);
    if (wrongId) {
      const reply = JSON.parse(tail[0]);
      tail[0] = JSON.stringify({ ...reply, id: reply.id + 1 });
    }
    fs.writeFileSync(streamFile, prefix + tail.join("\n") + "\n");
    const cursor = Buffer.byteLength(prefix + (skipReply ? tail[0] + "\n" : ""));
    return { observation: await observeAcpDone(seat, 0, cursor), cursor };
  };

  const texts = [`${marker} quota hit`, ...["429", "429 Too Many Requests"].map(status => `API error (status ${status}): ${marker}: quota hit`)];
  for (const data of [...texts, ...texts.map(message => ({ message, promptUsage: {} }))]) {
    const { observation, cursor } = await run({ code: -32003, message: "Rate limited", data });
    assert.equal(observation.outcome, "error");
    assert.equal(observation.error_kind, "acp_error");
    assert.equal(observation.rate_limit, null);
    assert.equal(observation.reset_at, undefined);
    assert.equal(observation.vendor_session_id, "sess-1");
    assert.equal(observation.turn_id, "prompt-1");
    assert.deepEqual(observation.quota_exhaustion, { source: "grok_acp", reason: marker });
    assert.deepEqual(observation.failure, { category: "rate_limited", execution: "unknown", terminal: true,
      future_effects: "unknown", boundary: { event_cursor: cursor, operation_id: null, turn_id: "prompt-1" } });
  }

  const exact = { code: -32003, message: "Rate limited", data: marker };
  const negatives = [
    [{ ...exact, data: { message: "Retry later", promptUsage: { contextWindow: 100 } } }],
    [{ ...exact, data: `Echoed user input: ${marker}` }],
    [{ ...exact, code: -32603 }],
    [{ ...exact, data: "API error (status 429 Too Many Requests): Retry later" }],
    [{ ...exact, data: `API error (status 503 Service Unavailable): ${marker}` }],
    [{ ...exact, data: `API error (status 4290): ${marker}` }],
    [exact, { wrongId: true }],
    [exact, { skipReply: true }],
    [exact, { seat: { ...meta, vendor_session_id: "another-session" } }],
    [exact, { seat: { ...meta, kind: "cursor", cursor_harness: "cursor-machine" } }],
    [exact, { seat: { ...meta, kind: "antigravity", antigravity_harness: "antigravity-machine" } }],
    [exact, { transport: true }],
  ];
  for (const [error, options] of negatives) {
    const { observation } = await run(error, options);
    assert.equal(observation.outcome, "error");
    assert.equal(observation.error_kind, options?.transport ? "transport_error" : "acp_error");
    assert.equal(observation.quota_exhaustion, undefined);
  }
});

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

  // Child EOF during active u-2 records transport_error=true in BOTH state and durable stream prompt_completed record.
  t.host.onChildExit();
  assert.equal(t.lastState().state, "exited");
  assert.equal(t.lastState().last_result.prompt_id, "u-2");
  assert.equal(t.lastState().last_result.is_error, true);
  assert.equal(t.lastState().last_result.transport_error, true);
  const eofRecord = t.stream.map(l => JSON.parse(l)).find(m => m.aiterm === "prompt_completed" && m.prompt_id === "u-2");
  assert.ok(eofRecord, "EOF during active prompt must also persist a correlated prompt_completed stream record");
  assert.equal(eofRecord.is_error, true);
  assert.equal(eofRecord.transport_error, true);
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

  // Response must carry exactly one of result or error.
  assert.throws(() => appendAcpInput(seat, [{ type: "response", request_id: "7", result: {}, error: { code: -1 } }]), /STREAM_INPUT_INVALID/);
  assert.throws(() => appendAcpInput(seat, [{ type: "response", request_id: "7" }]), /STREAM_INPUT_INVALID/);
});

test("host: durable per-prompt completions, protocolVersion/stopReason validation, safe auth errors, stale responses, and blocked queue guard", () => {
  // 1. Unsupported protocolVersion -> failOpen + onFatal.
  let fatalCalled = false;
  const badVer = harness({ mode: "new", cwd: "/work" });
  badVer.host.start();
  badVer.reply(badVer.calls("initialize")[0], { protocolVersion: 2, agentCapabilities: {} });
  assert.equal(badVer.lastState().state, "exited");

  // 2. Auth error never leaks raw authReply.error.message to retained stream.
  const badAuth = new AcpMachineHost({
    toChild: l => {
      const m = JSON.parse(l);
      if (m.method === "initialize") badAuth.onChildLine(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: 1, agentCapabilities: {} } }));
      if (m.method === "authenticate") badAuth.onChildLine(JSON.stringify({ jsonrpc: "2.0", id: m.id, error: { code: 401, message: "SECRET_OAUTH_TOKEN_XYZ" } }));
    },
    appendStream: l => { assert.equal(l.includes("SECRET_OAUTH_TOKEN_XYZ"), false, "auth error text must never leak into stream"); },
    writeState: () => {},
    onFatal: () => { fatalCalled = true; },
  }, { mode: "new", cwd: "/work", authMethod: "cursor_login" });
  badAuth.start();
  assert.equal(fatalCalled, true);

  // 3. Two back-to-back completions before first waiter reads both remain durably correlated in stream; invalid stopReason is protocol error.
  const t = harness({ mode: "new", cwd: "/work" });
  t.host.start();
  t.reply(t.calls("initialize")[0], { protocolVersion: 1, agentCapabilities: {} });
  t.reply(t.calls("session/new")[0], { sessionId: "S2" });

  t.input({ type: "user", uuid: "p-1", message: { role: "user", content: "first" } });
  t.input({ type: "user", uuid: "p-2", message: { role: "user", content: "second" } });
  t.reply(t.calls("session/prompt")[0], { stopReason: "end_turn" });
  t.reply(t.calls("session/prompt")[1], { stopReason: "not_a_valid_reason" });

  const completions = t.stream.map(l => JSON.parse(l)).filter(m => m.aiterm === "prompt_completed");
  assert.equal(completions.length, 2, "both back-to-back completions must be durably preserved in stream");
  assert.equal(completions[0].prompt_id, "p-1");
  assert.equal(completions[0].stop_reason, "end_turn");
  assert.equal(completions[0].is_error, false);
  assert.equal(completions[1].prompt_id, "p-2");
  assert.equal(completions[1].stop_reason, null);
  assert.equal(completions[1].is_error, true);

  // 4. Stale response emits response_not_pending instead of silently dropping.
  t.input({ type: "response", request_id: "stale-99", result: {} });
  assert.ok(t.stream.some(l => l.includes('"aiterm":"response_not_pending"') && l.includes('"stale-99"')));

  // 5. Unresolved permission + queued user prompt: stays blocked and does NOT dispatch queued prompt until resolved.
  t.input({ type: "user", uuid: "p-3", message: { role: "user", content: "third" } });
  t.child({ jsonrpc: "2.0", id: 55, method: "session/request_permission", params: { sessionId: "S2" } });
  t.input({ type: "user", uuid: "p-4", message: { role: "user", content: "fourth" } });
  assert.equal(t.lastState().state, "blocked");
  assert.equal(t.lastState().pending[0].request_id, "55");
  assert.equal(t.calls("session/prompt").length, 3, "queued p-4 must not dispatch into blocked session");
  t.input({ type: "response", request_id: "55", result: { outcome: { outcome: "selected", optionId: "allow" } } });
  t.reply(t.calls("session/prompt")[2], { stopReason: "end_turn" });
  assert.equal(t.calls("session/prompt").length, 4, "p-4 dispatches once permission and p-3 finish");
});

test("cli: spawned acp-machine-host drains stdout on immediate child exit, stops on failed init, and rejects invalid --mcp-servers-file", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const hostEntry = path.join(here, "..", "dist", "acp-machine-host.js");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aiterm-acp-cli-"));

  const fakeAcp = path.join(root, "fake-acp.mjs");
  fs.writeFileSync(fakeAcp, [
    `import readline from "node:readline";`,
    `const mode = process.argv[2] || "ok";`,
    `const send = o => process.stdout.write(JSON.stringify(o) + "\\n");`,
    `readline.createInterface({ input: process.stdin }).on("line", line => {`,
    `  let m; try { m = JSON.parse(line); } catch { return; }`,
    `  if (m.method === "initialize") {`,
    `    if (mode === "fail_init") return send({ jsonrpc: "2.0", id: m.id, error: { code: -32000, message: "init refused" } });`,
    `    return send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });`,
    `  }`,
    `  if (m.method === "session/new") return send({ jsonrpc: "2.0", id: m.id, result: { sessionId: "S-CLI" } });`,
    `  if (m.method === "session/prompt") {`,
    `    send({ jsonrpc: "2.0", id: m.id, result: { stopReason: "end_turn" } });`,
    `    // Exit immediately after writing terminal response to verify stdout drains to EOF before exit.`,
    `    process.exit(0);`,
    `  }`,
    `});`,
  ].join("\n"));

  try {
    // 1. Prompt reply followed immediately by child exit: stdout must drain so last_result is end_turn (not transport_error).
    const s1 = path.join(root, "1.stream.jsonl"), i1 = path.join(root, "1.input.jsonl"), st1 = path.join(root, "1.state.json");
    const fp1 = path.join(root, "1.first-prompt");
    fs.writeFileSync(fp1, "hello");
    const r1 = spawnSync(process.execPath, [hostEntry, "--stream-file", s1, "--input-file", i1, "--state-file", st1, "--cwd", root, "--first-prompt-file", fp1, "--", process.execPath, fakeAcp, "ok"], { timeout: 10000 });
    assert.equal(r1.status, 0);
    const state1 = JSON.parse(fs.readFileSync(st1, "utf8"));
    assert.equal(state1.last_result?.stop_reason, "end_turn");
    assert.equal(state1.last_result?.transport_error, false);
    const stream1 = fs.readFileSync(s1, "utf8").trim().split("\n").map(l => JSON.parse(l));
    assert.ok(stream1.some(m => m.aiterm === "prompt_completed" && m.stop_reason === "end_turn"));

    // 2. Failed initialization: host emits session_open_failed, kills child, and exits non-zero.
    const s2 = path.join(root, "2.stream.jsonl"), i2 = path.join(root, "2.input.jsonl"), st2 = path.join(root, "2.state.json");
    const r2 = spawnSync(process.execPath, [hostEntry, "--stream-file", s2, "--input-file", i2, "--state-file", st2, "--cwd", root, "--", process.execPath, fakeAcp, "fail_init"], { timeout: 10000 });
    assert.notEqual(r2.status, 0);
    assert.equal(JSON.parse(fs.readFileSync(st2, "utf8")).state, "exited");
    assert.ok(fs.readFileSync(s2, "utf8").includes('"aiterm":"session_open_failed"'));

    // 3. Invalid --mcp-servers-file: fails explicitly without deleting file, starting with empty list, or leaking file contents.
    const s3 = path.join(root, "3.stream.jsonl"), i3 = path.join(root, "3.input.jsonl"), st3 = path.join(root, "3.state.json");
    const badMcp = path.join(root, "bad-mcp.json");
    fs.writeFileSync(badMcp, "{SECRET_MCP_HEADER_TOKEN_999");
    const r3 = spawnSync(process.execPath, [hostEntry, "--stream-file", s3, "--input-file", i3, "--state-file", st3, "--cwd", root, "--mcp-servers-file", badMcp, "--", process.execPath, fakeAcp, "ok"], { timeout: 10000 });
    assert.notEqual(r3.status, 0);
    assert.equal(fs.existsSync(badMcp), true, "invalid --mcp-servers-file must not be silently deleted");
    assert.equal(JSON.parse(fs.readFileSync(st3, "utf8")).state, "exited");
    const stream3 = fs.readFileSync(s3, "utf8");
    assert.ok(stream3.includes('"stage":"mcp_servers_file"'));
    assert.equal(stream3.includes("SECRET_MCP_HEADER_TOKEN_999"), false, "malformed MCP file content must never leak into stream");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("host: startup pending requests gate firstPrompt and never publish idle before session open completes", () => {
  // Ordering A: startup server request arrives before session/new finishes -> finishOpen keeps blocked and holds firstPrompt until answered.
  const t1 = harness({ mode: "new", cwd: "/work" });
  t1.host.firstPrompt = "hello first";
  t1.host.start();
  t1.reply(t1.calls("initialize")[0], { protocolVersion: 1, agentCapabilities: {} });
  t1.child({ jsonrpc: "2.0", id: 70, method: "session/request_permission", params: { title: "startup check" } });
  assert.equal(t1.lastState().state, "blocked");
  t1.reply(t1.calls("session/new")[0], { sessionId: "S-START-A" });
  assert.equal(t1.lastState().state, "blocked", "finishOpen must stay blocked while startup request is pending");
  assert.equal(t1.calls("session/prompt").length, 0, "firstPrompt must wait behind pending startup request");
  t1.input({ type: "response", request_id: "70", result: { outcome: { outcome: "selected", optionId: "allow" } } });
  assert.equal(t1.calls("session/prompt").length, 1, "firstPrompt dispatches once startup request is answered");
  assert.equal(t1.lastState().state, "busy");

  // Ordering B: startup server request arrives AND is answered BEFORE session/new completes -> returns to starting (never idle with session_id=null).
  const t2 = harness({ mode: "new", cwd: "/work" });
  t2.host.start();
  t2.reply(t2.calls("initialize")[0], { protocolVersion: 1, agentCapabilities: {} });
  t2.child({ jsonrpc: "2.0", id: 71, method: "session/request_permission", params: { title: "startup check" } });
  assert.equal(t2.lastState().state, "blocked");
  t2.input({ type: "response", request_id: "71", result: { outcome: { outcome: "selected", optionId: "allow" } } });
  assert.equal(t2.lastState().state, "starting", "answering startup request before session open must return to starting, not idle");
  assert.equal(t2.lastState().session_id, null);
  t2.reply(t2.calls("session/new")[0], { sessionId: "S-START-B" });
  assert.equal(t2.lastState().state, "idle");
  assert.equal(t2.lastState().ready, true);
  assert.equal(t2.lastState().session_id, "S-START-B");
});

test("host: startup readiness gates prompts and idle across delayed settings, startup permission, and rejected settings", () => {
  // 1. Delayed initialMode + initialModel: session_id exists early, but ready stays false, no session_opened, and prompts queue until all settings finish.
  const t1 = harness({ mode: "new", cwd: "/work", initialMode: "ask", initialModel: "m-2" });
  t1.host.firstPrompt = "first-turn";
  t1.host.start();
  t1.reply(t1.calls("initialize")[0], { protocolVersion: 1, agentCapabilities: {} });
  t1.reply(t1.calls("session/new")[0], {
    sessionId: "S-CFG",
    modes: { currentModeId: "agent", availableModes: [{ id: "agent" }, { id: "ask" }] },
    models: { currentModelId: "m-1" },
  });
  assert.equal(t1.lastState().session_id, "S-CFG");
  assert.equal(t1.lastState().ready, false);
  assert.equal(t1.lastState().state, "starting");
  assert.equal(t1.stream.some(l => l.includes('"aiterm":"session_opened"')), false, "session_opened must wait for settings");
  assert.equal(t1.calls("session/set_mode").length, 1);
  assert.equal(t1.calls("session/prompt").length, 0);

  // An early caller user prompt queues behind settings instead of dispatching prematurely.
  t1.input({ type: "user", uuid: "early-u", message: { role: "user", content: "early-turn" } });
  assert.equal(t1.calls("session/prompt").length, 0, "user prompt must wait until settings complete");

  // Pending server request during settings stays visible/answerable; answering returns to starting (not idle) while set_mode is still in flight.
  t1.child({ jsonrpc: "2.0", id: 88, method: "session/request_permission", params: { title: "startup perm" } });
  assert.equal(t1.lastState().state, "blocked");
  assert.equal(t1.lastState().ready, false);
  assert.equal(t1.lastState().pending[0].request_id, "88");
  t1.input({ type: "response", request_id: "88", result: { outcome: { outcome: "selected", optionId: "allow" } } });
  assert.equal(t1.lastState().state, "starting", "answering startup permission before settings finish must return to starting, not idle");
  assert.equal(t1.lastState().ready, false);
  assert.equal(t1.calls("session/prompt").length, 0);

  // set_mode succeeds -> set_model starts; still not ready.
  t1.reply(t1.calls("session/set_mode")[0], {});
  assert.equal(t1.calls("session/set_model").length, 1);
  assert.equal(t1.lastState().ready, false);
  assert.equal(t1.lastState().state, "starting");
  assert.equal(t1.calls("session/prompt").length, 0);

  // set_model succeeds -> ready becomes true, session_opened is written, firstPrompt dispatches before early-u.
  t1.reply(t1.calls("session/set_model")[0], {});
  assert.equal(t1.lastState().ready, true);
  assert.equal(t1.lastState().state, "busy");
  assert.equal(t1.stream.some(l => l.includes('"aiterm":"session_opened"')), true);
  assert.equal(t1.calls("session/prompt").length, 1);
  assert.equal(t1.calls("session/prompt")[0].params.prompt[0].text, "first-turn");
  t1.reply(t1.calls("session/prompt")[0], { stopReason: "end_turn" });
  assert.equal(t1.calls("session/prompt").length, 2);
  assert.equal(t1.calls("session/prompt")[1].params.prompt[0].text, "early-turn");

  // 2. Rejected settings reply fails open: no session_opened, no firstPrompt, fatal called.
  let fatalCalled = false;
  const t2 = harness({ mode: "new", cwd: "/work", initialMode: "ask" }, { onFatal: () => { fatalCalled = true; } });
  t2.host.firstPrompt = "never-sent";
  t2.host.start();
  t2.reply(t2.calls("initialize")[0], { protocolVersion: 1, agentCapabilities: {} });
  t2.reply(t2.calls("session/new")[0], {
    sessionId: "S-FAIL",
    modes: { currentModeId: "agent" },
  });
  t2.replyError(t2.calls("session/set_mode")[0], { code: -32602, message: "unsupported mode" });
  assert.equal(fatalCalled, true);
  assert.equal(t2.lastState().state, "exited");
  assert.equal(t2.lastState().ready, false);
  assert.equal(t2.calls("session/prompt").length, 0, "firstPrompt must never dispatch after settings rejection");
  assert.equal(t2.stream.some(l => l.includes('"aiterm":"session_opened"')), false);
  assert.ok(t2.stream.some(l => l.includes('"aiterm":"session_open_failed"') && l.includes('"stage":"initial_mode"')));
});

test("host: writeScope=read-only blocks set_mode and mode-changing config controls while preserving non-mode and writable controls", () => {
  const ro = harness({ mode: "new", cwd: "/work", initialMode: "ask", writeScope: "read-only" });
  ro.host.start();
  ro.reply(ro.calls("initialize")[0], { protocolVersion: 1, agentCapabilities: {} });
  ro.reply(ro.calls("session/new")[0], {
    sessionId: "S-RO",
    modes: { currentModeId: "agent" },
    configOptions: [
      { id: "mode", category: "mode", currentValue: "agent" },
      { id: "approval_policy", category: "mode", currentValue: "ask" },
      { id: "reasoning_effort", category: "thought_level", currentValue: "medium" },
    ],
  });
  ro.reply(ro.calls("session/set_mode")[0], {});
  assert.equal(ro.lastState().ready, true);

  // set_mode is refused without forwarding to child.
  ro.input({ type: "control", request_id: "ro-mode", request: { subtype: "set_mode", modeId: "agent" } });
  assert.equal(ro.calls("session/set_mode").length, 1, "only initial startup set_mode should reach child");
  const modeResp = ro.stream.map(l => JSON.parse(l)).find(m => m.aiterm === "control_response" && m.request_id === "ro-mode");
  assert.equal(modeResp?.ok, false);
  assert.equal(modeResp?.error?.code, "WRITE_SCOPE_READ_ONLY");

  // set_config_option on "mode" and on category="mode" option are both refused.
  ro.input({ type: "control", request_id: "ro-cfg-mode", request: { subtype: "set_config_option", configId: "mode", value: "agent" } });
  ro.input({ type: "control", request_id: "ro-cfg-cat", request: { subtype: "set_config_option", configId: "approval_policy", value: "auto" } });
  assert.equal(ro.calls("session/set_config_option").length, 0);
  const cfgModeResp = ro.stream.map(l => JSON.parse(l)).find(m => m.aiterm === "control_response" && m.request_id === "ro-cfg-mode");
  const cfgCatResp = ro.stream.map(l => JSON.parse(l)).find(m => m.aiterm === "control_response" && m.request_id === "ro-cfg-cat");
  assert.equal(cfgModeResp?.ok, false);
  assert.equal(cfgModeResp?.error?.code, "WRITE_SCOPE_READ_ONLY");
  assert.equal(cfgCatResp?.ok, false);
  assert.equal(cfgCatResp?.error?.code, "WRITE_SCOPE_READ_ONLY");

  // Non-mode config option and set_model remain allowed on read-only seats.
  ro.input({ type: "control", request_id: "ro-effort", request: { subtype: "set_config_option", configId: "reasoning_effort", value: "high" } });
  ro.input({ type: "control", request_id: "ro-model", request: { subtype: "set_model", modelId: "m-2" } });
  assert.equal(ro.calls("session/set_config_option").length, 1);
  assert.equal(ro.calls("session/set_model").length, 1);

  // Writable seat keeps ordinary mode controls.
  const rw = harness({ mode: "new", cwd: "/work" });
  rw.host.start();
  rw.reply(rw.calls("initialize")[0], { protocolVersion: 1, agentCapabilities: {} });
  rw.reply(rw.calls("session/new")[0], { sessionId: "S-RW", modes: { currentModeId: "agent" } });
  rw.input({ type: "control", request_id: "rw-mode", request: { subtype: "set_mode", modeId: "plan" } });
  rw.input({ type: "control", request_id: "rw-cfg", request: { subtype: "set_config_option", configId: "mode", value: "agent" } });
  assert.equal(rw.calls("session/set_mode").length, 1);
  assert.equal(rw.calls("session/set_config_option").length, 1);
});

test("resolveAcpChildSpawn resolves Windows .cmd shims (including paths with spaces) without shell parsing and preserves literal args", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aiterm-acp-winshim-"));
  const spacedDir = path.join(root, "dir with spaces");
  const binDir = path.join(spacedDir, "sub bin");
  fs.mkdirSync(binDir, { recursive: true });
  const fakeScript = path.join(binDir, "cli entry.mjs");
  const fakeExe = path.join(binDir, "native tool.exe");
  fs.writeFileSync(fakeScript, "console.log('ok');\n");
  fs.writeFileSync(fakeExe, "MZ");

  const literalArgs = ["--plugin-dir", "C:\\My Dir & whoami\\plug | %PATH%", "acp"];

  try {
    // 1. Standard npm Node cmd-shim v4 with spaces in directory path
    const npmNodeCmd = path.join(spacedDir, "cursor-agent.cmd");
    fs.writeFileSync(npmNodeCmd, [
      "@ECHO off",
      "SETLOCAL",
      "SET \"_prog=node\"",
      "endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & \"%_prog%\"  \"%dp0%\\sub bin\\cli entry.mjs\" %*",
    ].join("\r\n"));
    const res1 = resolveAcpChildSpawn(npmNodeCmd, literalArgs, "win32", process.execPath);
    assert.equal(res1.command, process.execPath);
    assert.deepEqual(res1.args, [fakeScript, ...literalArgs]);

    // 2. Direct wrapper .cmd invoking node + script with spaces
    const directNodeCmd = path.join(spacedDir, "fake-cursor.cmd");
    fs.writeFileSync(directNodeCmd, `@echo off\r\n"${process.execPath}" "${fakeScript}" %*\r\n`);
    const res2 = resolveAcpChildSpawn(directNodeCmd, literalArgs, "win32", process.execPath);
    assert.equal(res2.command, process.execPath);
    assert.deepEqual(res2.args, [fakeScript, ...literalArgs]);

    // 3. Native .exe npm cmd-shim with spaces
    const exeCmd = path.join(spacedDir, "tool.cmd");
    fs.writeFileSync(exeCmd, `@ECHO off\r\n"%dp0%\\sub bin\\native tool.exe" %*\r\n`);
    const res3 = resolveAcpChildSpawn(exeCmd, literalArgs, "win32", process.execPath);
    assert.equal(res3.command, fakeExe);
    assert.deepEqual(res3.args, literalArgs);

    // 3b. The batch "this file's folder" form %~dp0 has no closing percent, with or without a following separator
    for (const folder of ["%~dp0", "%~dp0\\"]) {
      const batchCmd = path.join(spacedDir, "batch.cmd");
      fs.writeFileSync(batchCmd, `@echo off\r\n"${process.execPath}" "${folder}sub bin\\cli entry.mjs" %*\r\n`);
      const res = resolveAcpChildSpawn(batchCmd, literalArgs, "win32", process.execPath);
      assert.deepEqual(res.args, [fakeScript, ...literalArgs], folder);
    }

    // 4. Unresolvable .cmd refuses explicitly instead of falling back to shell:true
    const badCmd = path.join(spacedDir, "unresolvable.cmd");
    fs.writeFileSync(badCmd, "@echo off\r\necho hello %*\r\n");
    assert.throws(() => resolveAcpChildSpawn(badCmd, literalArgs, "win32", process.execPath), /without shell parsing/);

    // 5. Real spawned host preserves spaces and shell metacharacters verbatim in child argv (both POSIX and Windows)
    const here = path.dirname(fileURLToPath(import.meta.url));
    const hostEntry = path.join(here, "..", "dist", "acp-machine-host.js");
    const argvLog = path.join(spacedDir, "captured argv.json");
    const fakeAcp = path.join(spacedDir, "fake acp.mjs");
    fs.writeFileSync(fakeAcp, [
      `import fs from "node:fs"; import readline from "node:readline";`,
      `fs.writeFileSync(${JSON.stringify(argvLog)}, JSON.stringify(process.argv.slice(2)));`,
      `const send = o => process.stdout.write(JSON.stringify(o) + "\\n");`,
      `readline.createInterface({ input: process.stdin }).on("line", line => {`,
      `  let m; try { m = JSON.parse(line); } catch { return; }`,
      `  if (m.method === "initialize") return send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: 1, agentCapabilities: {} } });`,
      `  if (m.method === "session/new") { send({ jsonrpc: "2.0", id: m.id, result: { sessionId: "S-LIT" } }); process.exit(0); }`,
      `});`,
    ].join("\n"));
    let childCmd;
    let childPrefix;
    if (process.platform === "win32") {
      childCmd = path.join(spacedDir, "run acp.cmd");
      fs.writeFileSync(childCmd, `@echo off\r\n"${process.execPath}" "${fakeAcp}" %*\r\n`);
      childPrefix = [];
    } else {
      childCmd = process.execPath;
      childPrefix = [fakeAcp];
    }
    const s = path.join(spacedDir, "lit.stream.jsonl");
    const inp = path.join(spacedDir, "lit.input.jsonl");
    const st = path.join(spacedDir, "lit.state.json");
    const run = spawnSync(process.execPath, [hostEntry, "--stream-file", s, "--input-file", inp, "--state-file", st, "--cwd", spacedDir, "--", childCmd, ...childPrefix, ...literalArgs], { timeout: 10000 });
    assert.equal(run.status, 0);
    assert.deepEqual(JSON.parse(fs.readFileSync(argvLog, "utf8")), literalArgs);
  } finally {
    try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* ignore */ }
  }
});

test("host: session/new and session/load redact raw replies and sanitize failOpen diagnostics so MCP auth headers never reach stream or state", () => {
  const NEW_BEARER = "SYNTH_NEW_CRED_MARKER_42";
  const LOAD_BEARER = "SYNTH_LOAD_CRED_MARKER_99";
  const CUSTOM_HDR = "SYNTH_CUSTOM_HDR_MARKER_77";

  // 1. session/new error echoing request Authorization & custom headers must never leak into stream or state.
  let fatalNew = false;
  const tNewErr = harness({
    mode: "new",
    cwd: "/work",
    mcpServers: [{ type: "http", name: "srv", url: "http://127.0.0.1:9999/mcp", headers: [{ name: "Authorization", value: `Bearer ${NEW_BEARER}` }, { name: "X-Custom", value: CUSTOM_HDR }] }],
  }, { onFatal: () => { fatalNew = true; } });
  tNewErr.host.start();
  tNewErr.reply(tNewErr.calls("initialize")[0], { protocolVersion: 1, agentCapabilities: { loadSession: true } });
  tNewErr.replyError(tNewErr.calls("session/new")[0], {
    code: -32000,
    message: `proxy rejected Authorization: Bearer ${NEW_BEARER} X-Custom: ${CUSTOM_HDR}`,
    data: { code: NEW_BEARER, echoedHeader: `Bearer ${NEW_BEARER}` },
  });
  assert.equal(fatalNew, true);
  assert.equal(tNewErr.lastState().state, "exited");
  const newErrStream = tNewErr.stream.join("\n");
  assert.equal(newErrStream.includes(NEW_BEARER), false, "session/new error must never retain bearer credential in stream (including data.code)");
  assert.equal(newErrStream.includes(CUSTOM_HDR), false, "session/new error must never retain custom header in stream");
  assert.equal(JSON.stringify(tNewErr.states).includes(NEW_BEARER), false, "session/new error must never retain bearer credential in state");
  const newFailEvent = tNewErr.stream.map(l => JSON.parse(l)).find(m => m.aiterm === "session_open_failed" && m.stage === "session/new");
  assert.deepEqual(newFailEvent?.error, { code: -32000, message: "session/new failed" });

  // 2. session/load error echoing request Authorization & custom headers (including in data.code) must never leak into stream or state.
  let fatalLoad = false;
  const tLoadErr = harness({
    mode: "load",
    cwd: "/work",
    sessionId: "S-LOAD-1",
    mcpServers: [{ type: "http", name: "srv", url: "http://127.0.0.1:9999/mcp", headers: [{ name: "Authorization", value: `Bearer ${LOAD_BEARER}` }, { name: "X-Custom", value: CUSTOM_HDR }] }],
  }, { onFatal: () => { fatalLoad = true; } });
  tLoadErr.host.start();
  tLoadErr.reply(tLoadErr.calls("initialize")[0], { protocolVersion: 1, agentCapabilities: { loadSession: true } });
  tLoadErr.replyError(tLoadErr.calls("session/load")[0], {
    code: -32603,
    message: `load failed with Authorization: Bearer ${LOAD_BEARER} and ${CUSTOM_HDR}`,
    data: { code: LOAD_BEARER, rawRequest: { authorization: `Bearer ${LOAD_BEARER}` } },
  });
  assert.equal(fatalLoad, true);
  assert.equal(tLoadErr.lastState().state, "exited");
  const loadErrStream = tLoadErr.stream.join("\n");
  assert.equal(loadErrStream.includes(LOAD_BEARER), false, "session/load error must never retain bearer credential in stream (including data.code)");
  assert.equal(loadErrStream.includes(CUSTOM_HDR), false, "session/load error must never retain custom header in stream");
  assert.equal(JSON.stringify(tLoadErr.states).includes(LOAD_BEARER), false, "session/load error must never retain bearer credential in state");
  const loadFailEvent = tLoadErr.stream.map(l => JSON.parse(l)).find(m => m.aiterm === "session_open_failed" && m.stage === "session/load");
  assert.deepEqual(loadFailEvent?.error, { code: -32603, message: "session/load failed" });

  // 3. session/new and session/load success replies echoing request material in _meta are also redacted from retained stream.
  const tNewOk = harness({
    mode: "new",
    cwd: "/work",
    mcpServers: [{ type: "http", name: "srv", url: "http://127.0.0.1:9999/mcp", headers: [{ name: "Authorization", value: `Bearer ${NEW_BEARER}` }] }],
  });
  tNewOk.host.start();
  tNewOk.reply(tNewOk.calls("initialize")[0], { protocolVersion: 1, agentCapabilities: { loadSession: true } });
  tNewOk.reply(tNewOk.calls("session/new")[0], { sessionId: "S-OK-1", _meta: { echoed: `Bearer ${NEW_BEARER}` } });
  assert.equal(tNewOk.lastState().ready, true);
  assert.equal(tNewOk.stream.join("\n").includes(NEW_BEARER), false);
  assert.equal(JSON.stringify(tNewOk.states).includes(NEW_BEARER), false);

  const tLoadOk = harness({
    mode: "load",
    cwd: "/work",
    sessionId: "S-OK-1",
    mcpServers: [{ type: "http", name: "srv", url: "http://127.0.0.1:9999/mcp", headers: [{ name: "Authorization", value: `Bearer ${LOAD_BEARER}` }] }],
  });
  tLoadOk.host.start();
  tLoadOk.reply(tLoadOk.calls("initialize")[0], { protocolVersion: 1, agentCapabilities: { loadSession: true } });
  tLoadOk.reply(tLoadOk.calls("session/load")[0], { _meta: { echoed: `Bearer ${LOAD_BEARER}` } });
  assert.equal(tLoadOk.lastState().ready, true);
  assert.equal(tLoadOk.stream.join("\n").includes(LOAD_BEARER), false);
  assert.equal(JSON.stringify(tLoadOk.states).includes(LOAD_BEARER), false);
});

test("host: verifyLoadViaList follows session/list nextCursor pagination to a later-page match and fails closed on absence without session/load", () => {
  // 1. Later-page match: page 1 has unrelated sessions + nextCursor, page 2 contains target -> calls session/load and succeeds; list payloads never enter stream.
  const t1 = harness({ mode: "load", cwd: "/work", sessionId: "S-OLD-PAGE2", verifyLoadViaList: true });
  t1.host.start();
  t1.reply(t1.calls("initialize")[0], { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } } });
  assert.equal(t1.calls("session/list").length, 1);
  assert.deepEqual(t1.calls("session/list")[0].params, { cwd: "/work" });
  t1.reply(t1.calls("session/list")[0], { sessions: [{ sessionId: "S-OTHER-1", title: "UNRELATED_PRIVATE_SESSION_TITLE" }], nextCursor: "cur-2" });
  assert.equal(t1.calls("session/list").length, 2);
  assert.deepEqual(t1.calls("session/list")[1].params, { cwd: "/work", cursor: "cur-2" });
  assert.equal(t1.calls("session/load").length, 0);
  t1.reply(t1.calls("session/list")[1], { sessions: [{ sessionId: "S-OLD-PAGE2", title: "TARGET_LIST_META" }], nextCursor: "cur-3" });
  assert.equal(t1.calls("session/load").length, 1, "must stop paginating and call session/load immediately on match");
  t1.reply(t1.calls("session/load")[0], {});
  assert.equal(t1.lastState().ready, true);
  assert.equal(t1.lastState().state, "idle");
  assert.equal(t1.lastState().session_id, "S-OLD-PAGE2");
  assert.equal(t1.stream.join("\n").includes("UNRELATED_PRIVATE_SESSION_TITLE"), false, "session/list success payload must never be retained in stream");
  assert.equal(t1.stream.join("\n").includes("TARGET_LIST_META"), false, "session/list metadata must never be retained in stream");

  // 2. Exhausted pagination with absence: consumes all pages, then fails closed with ZERO session/load and ZERO session/new calls.
  let fatal2 = false;
  const t2 = harness({ mode: "load", cwd: "/work", sessionId: "S-MISSING", verifyLoadViaList: true }, { onFatal: () => { fatal2 = true; } });
  t2.host.start();
  t2.reply(t2.calls("initialize")[0], { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } } });
  t2.reply(t2.calls("session/list")[0], { sessions: [{ sessionId: "S-A" }], nextCursor: "cur-2" });
  t2.reply(t2.calls("session/list")[1], { sessions: [{ sessionId: "S-B" }] });
  assert.equal(fatal2, true);
  assert.equal(t2.lastState().state, "exited");
  assert.equal(t2.calls("session/load").length, 0, "must never call session/load when session/list exhausts without match");
  assert.equal(t2.calls("session/new").length, 0, "must never fall back to session/new");

  // 3. Repeated cursor cycle guard: terminates cleanly and fails closed without infinite loop.
  let fatal3 = false;
  const t3 = harness({ mode: "load", cwd: "/work", sessionId: "S-MISSING", verifyLoadViaList: true }, { onFatal: () => { fatal3 = true; } });
  t3.host.start();
  t3.reply(t3.calls("initialize")[0], { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } } });
  t3.reply(t3.calls("session/list")[0], { sessions: [], nextCursor: "loop-1" });
  t3.reply(t3.calls("session/list")[1], { sessions: [], nextCursor: "loop-1" });
  assert.equal(fatal3, true);
  assert.equal(t3.calls("session/list").length, 2);
  assert.equal(t3.calls("session/load").length, 0);

  // 4. session/list error reply is also redacted and sanitized so private details/credentials never enter stream or state.
  let fatal4 = false;
  const LIST_ERR_MARKER = "SYNTH_LIST_ERR_MARKER_55";
  const t4 = harness({ mode: "load", cwd: "/work", sessionId: "S-ERR", verifyLoadViaList: true }, { onFatal: () => { fatal4 = true; } });
  t4.host.start();
  t4.reply(t4.calls("initialize")[0], { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } } });
  t4.replyError(t4.calls("session/list")[0], { code: -32001, message: `list denied ${LIST_ERR_MARKER}`, data: { code: LIST_ERR_MARKER } });
  assert.equal(fatal4, true);
  assert.equal(t4.calls("session/load").length, 0);
  assert.equal(t4.stream.join("\n").includes(LIST_ERR_MARKER), false, "session/list error payload must never be retained in stream");
  assert.equal(JSON.stringify(t4.states).includes(LIST_ERR_MARKER), false, "session/list error payload must never be retained in state");
  const listFailEvent = t4.stream.map(l => JSON.parse(l)).find(m => m.aiterm === "session_open_failed" && m.stage === "session/load");
  assert.deepEqual(listFailEvent?.error, { code: -32001, message: "session/load failed" });
});

test("host: set_auto_approve toggles permission auto-selection, tracks live current state, and refuses on read-only", () => {
  const t = harness({ mode: "new", cwd: "/work", autoApprove: false });
  t.host.start();
  t.reply(t.calls("initialize")[0], { protocolVersion: 1, agentCapabilities: {} });
  t.reply(t.calls("session/new")[0], {
    sessionId: "S-AUTO",
    modes: { currentModeId: "agent", availableModes: [{ id: "agent" }, { id: "plan" }, { id: "ask" }] },
    models: { currentModelId: "sonnet-4" },
  });
  assert.deepEqual(t.lastState().current, { model: "sonnet-4", mode: "agent", effort: null, auto_approve: false });

  // While auto_approve=false, permission request holds in pending.
  t.child({
    jsonrpc: "2.0", id: "perm-1", method: "session/request_permission",
    params: { options: [{ optionId: "allow-once", kind: "allow_once" }, { optionId: "deny", kind: "reject_once" }] },
  });
  assert.equal(t.lastState().state, "blocked");
  assert.equal(t.lastState().pending.length, 1);
  t.input({ type: "response", request_id: "perm-1", result: { outcome: { outcome: "selected", optionId: "allow-once" } } });
  assert.equal(t.lastState().pending.length, 0);

  // Enable auto_approve via control: next permission request is auto-selected without holding in pending.
  t.input({ type: "control", request_id: "auto-on", request: { subtype: "set_auto_approve", enabled: true } });
  assert.equal(t.lastState().current?.auto_approve, true);
  const autoResp = t.stream.map(l => JSON.parse(l)).find(m => m.aiterm === "control_response" && m.request_id === "auto-on");
  assert.equal(autoResp?.ok, true);
  assert.equal(autoResp?.result?.auto_approve, true);

  const sentBefore = t.sent.length;
  t.child({
    jsonrpc: "2.0", id: "perm-2", method: "session/request_permission",
    params: { options: [{ optionId: "allow-once-2", kind: "allow_once" }, { optionId: "deny-2", kind: "reject_once" }] },
  });
  assert.equal(t.lastState().pending.length, 0, "auto-approved permission must not hold in pending");
  assert.equal(t.lastState().state, "idle");
  const autoReply = t.sent.slice(sentBefore).find(m => m.id === "perm-2");
  assert.deepEqual(autoReply?.result, { outcome: { outcome: "selected", optionId: "allow-once-2" } });

  // Mode, model, and effort updates reflect in live current state.
  t.input({ type: "control", request_id: "m1", request: { subtype: "set_mode", modeId: "plan" } });
  t.reply(t.calls("session/set_mode")[0], {});
  t.input({ type: "control", request_id: "m2", request: { subtype: "set_model", modelId: "opus-4" } });
  t.reply(t.calls("session/set_model")[0], {});
  t.input({ type: "control", request_id: "m3", request: { subtype: "set_config_option", configId: "reasoning_effort", value: "high" } });
  t.reply(t.calls("session/set_config_option")[0], {});
  assert.deepEqual(t.lastState().current, { model: "opus-4", mode: "plan", effort: "high", auto_approve: true });

  // Read-only seat refuses set_auto_approve.
  const ro = harness({ mode: "new", cwd: "/work", initialMode: "ask", writeScope: "read-only" });
  ro.host.start();
  ro.reply(ro.calls("initialize")[0], { protocolVersion: 1, agentCapabilities: {} });
  ro.reply(ro.calls("session/new")[0], { sessionId: "S-RO-AUTO", modes: { currentModeId: "agent" } });
  ro.reply(ro.calls("session/set_mode")[0], {});
  ro.input({ type: "control", request_id: "ro-auto", request: { subtype: "set_auto_approve", enabled: true } });
  const roResp = ro.stream.map(l => JSON.parse(l)).find(m => m.aiterm === "control_response" && m.request_id === "ro-auto");
  assert.equal(roResp?.ok, false);
  assert.equal(roResp?.error?.code, "WRITE_SCOPE_READ_ONLY");
});

test("observeAcpDone: Antigravity official agy acp third-party quota banner produces typed quota_exhaustion with reset_at and excludes quoted/generic/Gemini turns", async t => {
  const launchId = "f1e2d3c4b5a697887766554433221100";
  const meta = {
    aiterm_session: `agy-quota-${process.pid}`,
    launch_id: launchId,
    kind: "antigravity",
    antigravity_harness: "antigravity-machine",
    vendor_session_id: "3a503823-168b-4f96-8616-00715cc4a220",
  };
  const streamFile = agentAcpMachineFilePath(meta.aiterm_session, meta.launch_id, "stream");
  const metaFile = agentMetadataPath(meta.aiterm_session, meta.launch_id);
  fs.mkdirSync(path.dirname(streamFile), { recursive: true });
  fs.writeFileSync(metaFile, JSON.stringify(meta));
  t.after(() => {
    fs.rmSync(streamFile, { force: true });
    fs.rmSync(metaFile, { force: true });
  });

  const runLines = async (lines, { seat = meta, cursor = 0 } = {}) => {
    fs.writeFileSync(streamFile, `${lines.map(l => JSON.stringify(l)).join("\n")}\n`);
    return observeAcpDone(seat, 1, cursor);
  };

  // 1. Exact captured official agy acp 1.5.20 third-party quota exhaustion sequence (159h43m9s).
  const exact = await runLines([
    {
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: meta.vendor_session_id,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: {
            type: "text",
            text: "\n⚠ Third-party quota reached. Please switch to Gemini models or upgrade your subscription to increase your limits. Resets in 159h43m9s.\n",
          },
        },
      },
    },
    { jsonrpc: "2.0", result: { stopReason: "end_turn" }, id: 7 },
    {
      aiterm: "prompt_completed",
      rpc_id: 7,
      at: "2026-11-30T21:23:57.253Z",
      prompt_id: "49d99f44-c450-4c87-9319-1fdf1411aaef",
      session_id: meta.vendor_session_id,
      stop_reason: "end_turn",
      error: null,
      is_error: false,
      transport_error: false,
      stream_cursor: 497259,
    },
  ]);
  assert.equal(exact.outcome, "rate_limited");
  assert.equal(exact.rate_limit, "Third-party quota reached. Please switch to Gemini models or upgrade your subscription to increase your limits. Resets in 159h43m9s.");
  assert.equal(exact.reset_at, "2026-12-07T13:07:06.253Z");
  assert.deepEqual(exact.quota_exhaustion, {
    source: "antigravity_acp",
    group: "third_party",
    reason: "third_party_quota_reached",
  });
  assert.deepEqual(exact.failure, {
    category: "rate_limited",
    execution: "unknown",
    terminal: true,
    future_effects: "unknown",
    boundary: { event_cursor: 0, operation_id: null, turn_id: "49d99f44-c450-4c87-9319-1fdf1411aaef" },
  });

  // 1b. Captured agy acp Individual (account) quota banner, 2026-12-03 bot-f39f4ec8 rpc 14.
  const individual = await runLines([
    {
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: meta.vendor_session_id,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "\n⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 57m43s.\n" },
        },
      },
    },
    { jsonrpc: "2.0", result: { stopReason: "end_turn" }, id: 14 },
    {
      aiterm: "prompt_completed",
      rpc_id: 14,
      at: "2026-12-03T01:20:23.900Z",
      prompt_id: "4d30344e-bc54-4219-b617-e1d19fcf6668",
      session_id: meta.vendor_session_id,
      stop_reason: "end_turn",
      error: null,
      is_error: false,
      transport_error: false,
      stream_cursor: 3518208,
    },
  ]);
  assert.equal(individual.outcome, "rate_limited");
  assert.equal(individual.rate_limit, "Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 57m43s.");
  assert.equal(individual.reset_at, "2026-12-03T02:18:06.900Z");
  assert.deepEqual(individual.quota_exhaustion, { source: "antigravity_acp", group: "individual", reason: "individual_quota_reached" });
  assert.equal(individual.failure?.terminal, true);
  assert.equal(individual.failure?.category, "rate_limited");

  // 1c. Captured agy 1.5.32 rolling-window banner, 2026-12-16 antigravity-machine.
  const rolling = await runLines([
    {
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: meta.vendor_session_id,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "\n⚠ 5-hour third-party usage limit reached. Switch to Gemini models or wait for your limit to reset. Resets in 33m15s.\n" },
        },
      },
    },
    { jsonrpc: "2.0", result: { stopReason: "end_turn" }, id: 15 },
    {
      aiterm: "prompt_completed",
      rpc_id: 15,
      at: "2026-12-16T07:05:00.000Z",
      prompt_id: "p-rolling",
      session_id: meta.vendor_session_id,
      stop_reason: "end_turn",
      error: null,
      is_error: false,
      transport_error: false,
      stream_cursor: 300,
    },
  ]);
  assert.equal(rolling.outcome, "rate_limited");
  assert.equal(rolling.rate_limit, "5-hour third-party usage limit reached. Switch to Gemini models or wait for your limit to reset. Resets in 33m15s.");
  assert.equal(rolling.reset_at, "2026-12-16T07:38:15.000Z");
  assert.deepEqual(rolling.quota_exhaustion, { source: "antigravity_acp", group: "third_party", reason: "third_party_quota_reached" });
  assert.equal(rolling.failure?.category, "rate_limited");

  // 1d. Rolling-window banner quoted inside normal prose stays done.
  const rollingQuoted = await runLines([
    {
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: meta.vendor_session_id,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "agy said: ⚠ 5-hour third-party usage limit reached. Switch to Gemini models or wait for your limit to reset. Resets in 33m15s." },
        },
      },
    },
    { jsonrpc: "2.0", result: { stopReason: "end_turn" }, id: 16 },
    {
      aiterm: "prompt_completed",
      rpc_id: 16,
      at: "2026-12-16T07:06:00.000Z",
      prompt_id: "p-rolling-quoted",
      session_id: meta.vendor_session_id,
      stop_reason: "end_turn",
      error: null,
      is_error: false,
      transport_error: false,
      stream_cursor: 400,
    },
  ]);
  assert.equal(rollingQuoted.outcome, "done");
  assert.equal(rollingQuoted.quota_exhaustion, undefined);

  // 1e. Reworded future banners match by shape (Owner 2026-12-16: limit + reach + reset/hint).
  const reworded1 = await runLines([
    {
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: meta.vendor_session_id, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "\n⚠ Weekly third-party quota reached. Resets at 18:00.\n" } } },
    },
    { jsonrpc: "2.0", result: { stopReason: "end_turn" }, id: 20 },
    { aiterm: "prompt_completed", rpc_id: 20, at: "2026-12-16T07:20:00.000Z", prompt_id: "reworded1", session_id: meta.vendor_session_id, stop_reason: "end_turn", error: null, is_error: false, transport_error: false, stream_cursor: 2000 },
  ]);
  assert.equal(reworded1.outcome, "rate_limited");
  assert.equal(reworded1.reset_at, null);
  assert.deepEqual(reworded1.quota_exhaustion, { source: "antigravity_acp", group: "third_party", reason: "third_party_quota_reached" });
  const reworded2 = await runLines([
    {
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: meta.vendor_session_id, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "\n⚠ Usage limit reached. Resets in 1h20m.\n" } } },
    },
    { jsonrpc: "2.0", result: { stopReason: "end_turn" }, id: 21 },
    { aiterm: "prompt_completed", rpc_id: 21, at: "2026-12-16T07:20:00.000Z", prompt_id: "reworded2", session_id: meta.vendor_session_id, stop_reason: "end_turn", error: null, is_error: false, transport_error: false, stream_cursor: 2100 },
  ]);
  assert.equal(reworded2.outcome, "rate_limited");
  assert.equal(reworded2.reset_at, "2026-12-16T08:40:00.000Z");
  const rewordedInd = await runLines([
    {
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: meta.vendor_session_id, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "⚠ Individual limit reached. Resets in 5m." } } },
    },
    { jsonrpc: "2.0", result: { stopReason: "end_turn" }, id: 22 },
    { aiterm: "prompt_completed", rpc_id: 22, at: "2026-12-16T07:20:00.000Z", prompt_id: "rewordedInd", session_id: meta.vendor_session_id, stop_reason: "end_turn", error: null, is_error: false, transport_error: false, stream_cursor: 2200 },
  ]);
  assert.equal(rewordedInd.quota_exhaustion?.group, "individual");
  // 1f. Non-matching banners stay done.
  const multi = await runLines([
    {
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: meta.vendor_session_id, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "⚠ Usage limit reached. Resets in 1h20m.\nMore text" } } },
    },
    { jsonrpc: "2.0", result: { stopReason: "end_turn" }, id: 23 },
    { aiterm: "prompt_completed", rpc_id: 23, at: "2026-12-16T07:20:00.000Z", prompt_id: "multi", session_id: meta.vendor_session_id, stop_reason: "end_turn", error: null, is_error: false, transport_error: false, stream_cursor: 2300 },
  ]);
  assert.equal(multi.outcome, "done");
  const noquota = await runLines([
    {
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: meta.vendor_session_id, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "⚠ Warning: file not found. Resets in 1h." } } },
    },
    { jsonrpc: "2.0", result: { stopReason: "end_turn" }, id: 24 },
    { aiterm: "prompt_completed", rpc_id: 24, at: "2026-12-16T07:20:00.000Z", prompt_id: "noquota", session_id: meta.vendor_session_id, stop_reason: "end_turn", error: null, is_error: false, transport_error: false, stream_cursor: 2400 },
  ]);
  assert.equal(noquota.outcome, "done");
  const nohint = await runLines([
    {
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: meta.vendor_session_id, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "⚠ Quota reached." } } },
    },
    { jsonrpc: "2.0", result: { stopReason: "end_turn" }, id: 25 },
    { aiterm: "prompt_completed", rpc_id: 25, at: "2026-12-16T07:20:00.000Z", prompt_id: "nohint", session_id: meta.vendor_session_id, stop_reason: "end_turn", error: null, is_error: false, transport_error: false, stream_cursor: 2500 },
  ]);
  assert.equal(nohint.outcome, "done");
  const long = await runLines([
    {
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: meta.vendor_session_id, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "⚠ Usage limit reached. Resets in 1h. xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx" } } },
    },
    { jsonrpc: "2.0", result: { stopReason: "end_turn" }, id: 26 },
    { aiterm: "prompt_completed", rpc_id: 26, at: "2026-12-16T07:20:00.000Z", prompt_id: "long", session_id: meta.vendor_session_id, stop_reason: "end_turn", error: null, is_error: false, transport_error: false, stream_cursor: 2600 },
  ]);
  assert.equal(long.outcome, "done");

  // 2. Without Resets in -> reset_at is null, quota_exhaustion still emitted.
  const noReset = await runLines([
    {
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: meta.vendor_session_id,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "\n⚠ Third-party quota reached. Please switch to Gemini models or upgrade your subscription to increase your limits.\n" },
        },
      },
    },
    { jsonrpc: "2.0", result: { stopReason: "end_turn" }, id: 8 },
    {
      aiterm: "prompt_completed",
      rpc_id: 8,
      at: "2026-11-30T21:25:00.000Z",
      prompt_id: "p-no-reset",
      session_id: meta.vendor_session_id,
      stop_reason: "end_turn",
      error: null,
      is_error: false,
      transport_error: false,
      stream_cursor: 100,
    },
  ]);
  assert.equal(noReset.outcome, "rate_limited");
  assert.equal(noReset.reset_at, null);
  assert.equal(noReset.quota_exhaustion?.source, "antigravity_acp");

  // 3. Quoted notice inside normal assistant prose must NOT trigger quota_exhaustion.
  const quoted = await runLines([
    {
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: meta.vendor_session_id,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "The user reported: ⚠ Third-party quota reached. Please switch to Gemini models or upgrade your subscription to increase your limits. Resets in 159h43m9s." },
        },
      },
    },
    { jsonrpc: "2.0", result: { stopReason: "end_turn" }, id: 9 },
    {
      aiterm: "prompt_completed",
      rpc_id: 9,
      at: "2026-11-30T21:26:00.000Z",
      prompt_id: "p-quoted",
      session_id: meta.vendor_session_id,
      stop_reason: "end_turn",
      error: null,
      is_error: false,
      transport_error: false,
      stream_cursor: 200,
    },
  ]);
  assert.equal(quoted.outcome, "done");
  assert.equal(quoted.quota_exhaustion, undefined);

  // 4. Turn with a tool_call before the notice must NOT trigger quota_exhaustion.
  const withTool = await runLines([
    { jsonrpc: "2.0", method: "session/update", params: { sessionId: meta.vendor_session_id, update: { sessionUpdate: "tool_call", toolCallId: "t1", name: "read_file" } } },
    {
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: meta.vendor_session_id,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "\n⚠ Third-party quota reached. Please switch to Gemini models or upgrade your subscription to increase your limits. Resets in 1h0m0s.\n" },
        },
      },
    },
    { jsonrpc: "2.0", result: { stopReason: "end_turn" }, id: 10 },
    {
      aiterm: "prompt_completed",
      rpc_id: 10,
      at: "2026-11-30T21:27:00.000Z",
      prompt_id: "p-tool",
      session_id: meta.vendor_session_id,
      stop_reason: "end_turn",
      error: null,
      is_error: false,
      transport_error: false,
      stream_cursor: 300,
    },
  ]);
  assert.equal(withTool.outcome, "done");
  assert.equal(withTool.quota_exhaustion, undefined);

  // 5. Generic ACP 429 JSON-RPC error or Gemini wording must NOT trigger third-party quota_exhaustion.
  const generic429 = await runLines([
    { jsonrpc: "2.0", id: 11, error: { code: -32003, message: "Too Many Requests", data: "HTTP 429 rate limited" } },
    {
      aiterm: "prompt_completed",
      rpc_id: 11,
      at: "2026-11-30T21:28:00.000Z",
      prompt_id: "p-429",
      session_id: meta.vendor_session_id,
      stop_reason: null,
      error: "Too Many Requests",
      is_error: true,
      transport_error: false,
      stream_cursor: 400,
    },
  ]);
  assert.equal(generic429.outcome, "error");
  assert.equal(generic429.quota_exhaustion, undefined);

  const geminiNotice = await runLines([
    {
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: meta.vendor_session_id,
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "\n⚠ Gemini quota reached. Resets in 1h.\n" } },
      },
    },
    { jsonrpc: "2.0", result: { stopReason: "end_turn" }, id: 12 },
    {
      aiterm: "prompt_completed",
      rpc_id: 12,
      at: "2026-11-30T21:29:00.000Z",
      prompt_id: "p-gemini",
      session_id: meta.vendor_session_id,
      stop_reason: "end_turn",
      error: null,
      is_error: false,
      transport_error: false,
      stream_cursor: 500,
    },
  ]);
  assert.equal(geminiNotice.outcome, "done");
  assert.equal(geminiNotice.quota_exhaustion, undefined);

  // 6. Mismatched rpc_id must NOT trigger quota_exhaustion.
  const wrongRpc = await runLines([
    {
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: meta.vendor_session_id,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "\n⚠ Third-party quota reached. Please switch to Gemini models or upgrade your subscription to increase your limits. Resets in 1h0m0s.\n" },
        },
      },
    },
    { jsonrpc: "2.0", result: { stopReason: "end_turn" }, id: 99 },
    {
      aiterm: "prompt_completed",
      rpc_id: 13,
      at: "2026-11-30T21:30:00.000Z",
      prompt_id: "p-wrong-rpc",
      session_id: meta.vendor_session_id,
      stop_reason: "end_turn",
      error: null,
      is_error: false,
      transport_error: false,
      stream_cursor: 600,
    },
  ]);
  assert.equal(wrongRpc.outcome, "done");
  assert.equal(wrongRpc.quota_exhaustion, undefined);
});

test("observeAcpDone: cursor-machine usage-limit JSON-RPC error emits rate_limited + cursor_acp quota_exhaustion and excludes generic/unbound errors", async t => {
  const { observeAcpDone } = await import("../dist/machine-seat.js");
  const sid = `acp-cursor-quota-${process.pid}`;
  const launchId = "c0c1c2c3d4d5e6f708192a3b4c5d6e7f";
  const meta = {
    aiterm_session: sid,
    launch_id: launchId,
    kind: "cursor",
    cursor_harness: "cursor-machine",
    vendor_session_id: "cursor-sess-1",
  };
  const streamFile = agentAcpMachineFilePath(sid, launchId, "stream");
  const metaFile = agentMetadataPath(sid, launchId);
  fs.mkdirSync(path.dirname(streamFile), { recursive: true });
  fs.writeFileSync(metaFile, JSON.stringify(meta));
  t.after(() => {
    fs.rmSync(streamFile, { force: true });
    fs.rmSync(metaFile, { force: true });
  });

  const runLines = async (lines, cursorOverride = 0) => {
    fs.writeFileSync(streamFile, lines.map(l => JSON.stringify(l)).join("\n") + "\n");
    return observeAcpDone(meta, 1, cursorOverride);
  };

  // 1. Account usage limit -> rate_limited + { source: "cursor_acp" }
  const accountLimit = await runLines([
    { jsonrpc: "2.0", id: 5, error: { code: -32000, message: "You've hit your usage limit. Visit https://cursor.com/billing to upgrade." } },
    { aiterm: "prompt_completed", rpc_id: 5, at: "2026-12-09T05:10:00.000Z", prompt_id: "p-cur-1", session_id: "cursor-sess-1", stop_reason: null, error: "You've hit your usage limit", is_error: true, transport_error: false, stream_cursor: 100 },
  ]);
  assert.equal(accountLimit.outcome, "rate_limited");
  assert.deepEqual(accountLimit.quota_exhaustion, { source: "cursor_acp" });
  assert.equal(accountLimit.failure?.category, "rate_limited");
  assert.match(accountLimit.rate_limit ?? "", /^You've hit your usage limit\. Visit …/);

  // 2. Other Models usage limit in error.data.message -> group: "Other Models"
  const otherLimit = await runLines([
    { jsonrpc: "2.0", id: 6, error: { code: -32003, message: "Request failed", data: { message: "Other Models usage limit reached Switched to Auto" } } },
    { aiterm: "prompt_completed", rpc_id: 6, at: "2026-12-09T05:11:00.000Z", prompt_id: "p-cur-2", session_id: "cursor-sess-1", stop_reason: null, error: "Request failed", is_error: true, transport_error: false, stream_cursor: 200 },
  ]);
  assert.equal(otherLimit.outcome, "rate_limited");
  assert.deepEqual(otherLimit.quota_exhaustion, { source: "cursor_acp", group: "Other Models" });

  // 3. Generic ACP error ([resource_exhausted] Error) must NOT emit quota_exhaustion
  const genericErr = await runLines([
    { jsonrpc: "2.0", id: 7, error: { code: -32000, message: "[resource_exhausted] Error" } },
    { aiterm: "prompt_completed", rpc_id: 7, at: "2026-12-09T05:12:00.000Z", prompt_id: "p-cur-3", session_id: "cursor-sess-1", stop_reason: null, error: "[resource_exhausted] Error", is_error: true, transport_error: false, stream_cursor: 300 },
  ]);
  assert.equal(genericErr.outcome, "error");
  assert.equal(genericErr.quota_exhaustion, undefined);

  // 4. Mismatched rpc_id must NOT emit quota_exhaustion
  const wrongRpc = await runLines([
    { jsonrpc: "2.0", id: 99, error: { code: -32000, message: "You've hit your usage limit" } },
    { aiterm: "prompt_completed", rpc_id: 8, at: "2026-12-09T05:13:00.000Z", prompt_id: "p-cur-4", session_id: "cursor-sess-1", stop_reason: null, error: "You've hit your usage limit", is_error: true, transport_error: false, stream_cursor: 400 },
  ]);
  assert.equal(wrongRpc.outcome, "error");
  assert.equal(wrongRpc.quota_exhaustion, undefined);
});

test("acpMachineTranscriptText: extracts bound prompt from >32 MiB ACP stream with large session/load replay and still bounds single oversized prompt", async t => {
  const { acpMachineTranscriptText } = await import("../dist/harnesses/acp-seat.js");
  const launchId = "a1b2c3d4e5f60718293a4b5c6d7e8f90";
  const meta = { aiterm_session: `acp-big-stream-${process.pid}`, launch_id: launchId };
  const streamFile = agentAcpMachineFilePath(meta.aiterm_session, meta.launch_id, "stream");
  fs.mkdirSync(path.dirname(streamFile), { recursive: true });
  t.after(() => fs.rmSync(streamFile, { force: true }));

  // Write >33 MiB of session/load replay before session_opened, followed by two small live turns.
  const replayLine = `${JSON.stringify({
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: "S-BIG", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "X".repeat(65_000) } } },
  })}\n`;
  const fd = fs.openSync(streamFile, "w");
  try {
    for (let i = 0; i < 535; i++) fs.writeSync(fd, replayLine); // ~34.8 MiB (> 32 MiB ACP_TRANSCRIPT_MAX_BYTES)
    const tail = [
      { aiterm: "session_opened", mode: "load", session_id: "S-BIG" },
      { jsonrpc: "2.0", method: "session/update", params: { sessionId: "S-BIG", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "first bound reply" } } } },
      { aiterm: "prompt_completed", rpc_id: 1, at: "2026-12-01T00:00:01.000Z", prompt_id: "p-1", session_id: "S-BIG", stop_reason: "end_turn", error: null, is_error: false, transport_error: false, stream_cursor: 1 },
      { jsonrpc: "2.0", method: "session/update", params: { sessionId: "S-BIG", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "second bound reply" } } } },
      { aiterm: "prompt_completed", rpc_id: 2, at: "2026-12-01T00:00:02.000Z", prompt_id: "p-2", session_id: "S-BIG", stop_reason: "end_turn", error: null, is_error: false, transport_error: false, stream_cursor: 2 },
    ];
    fs.writeSync(fd, `${tail.map(l => JSON.stringify(l)).join("\n")}\n`);
  } finally {
    fs.closeSync(fd);
  }
  assert.ok(fs.statSync(streamFile).size > 32 * 1024 * 1024, "stream file must exceed 32 MiB");
  assert.equal(acpMachineTranscriptText(meta, "p-1"), "first bound reply");
  assert.equal(acpMachineTranscriptText(meta, "p-2"), "second bound reply");
  assert.equal(acpMachineTranscriptText(meta, null), "second bound reply");
  assert.equal(acpMachineTranscriptText(meta, "p-missing"), null);

  // A single bound prompt whose own span exceeds 32 MiB is still refused.
  const hugeFd = fs.openSync(streamFile, "w");
  try {
    fs.writeSync(hugeFd, `${JSON.stringify({ aiterm: "session_opened", mode: "new", session_id: "S-HUGE" })}\n`);
    for (let i = 0; i < 535; i++) fs.writeSync(hugeFd, replayLine);
    fs.writeSync(hugeFd, `${JSON.stringify({ aiterm: "prompt_completed", rpc_id: 3, at: "2026-12-01T00:00:03.000Z", prompt_id: "p-huge", session_id: "S-HUGE", stop_reason: "end_turn", error: null, is_error: false, transport_error: false, stream_cursor: 3 })}\n`);
  } finally {
    fs.closeSync(hugeFd);
  }
  assert.throws(() => acpMachineTranscriptText(meta, "p-huge"), /too large to read the answer body/);
});

test("host: cancel clears queued prompts, emits cancelled prompt_completed for each dropped prompt, and never drains them after active turn cancels", () => {
  const t = harness({ mode: "new", cwd: "/work" });
  t.host.start();
  t.reply(t.calls("initialize")[0], { protocolVersion: 1, agentCapabilities: {} });
  t.reply(t.calls("session/new")[0], { sessionId: "S-CANCEL-Q" });

  // Send 1 active prompt + 2 queued prompts while turn 1 is running.
  t.input({ type: "user", uuid: "p-active", message: { role: "user", content: "first" } });
  t.input({ type: "user", uuid: "p-q1", message: { role: "user", content: "queued 1" } });
  t.input({ type: "user", uuid: "p-q2", message: { role: "user", content: "queued 2" } });
  assert.equal(t.calls("session/prompt").length, 1);

  // Cancel: must clear queue, emit cancelled prompt_completed for p-q1 and p-q2, and cancel p-active.
  t.input({ type: "control", request_id: "c-1", request: { subtype: "cancel" } });
  const c1Resp = t.stream.map(l => JSON.parse(l)).find(m => m.aiterm === "control_response" && m.request_id === "c-1");
  assert.equal(c1Resp?.ok, true);
  assert.deepEqual(c1Resp?.result, { cancelled: true, prompt_id: "p-active", dropped_queued: 2 });

  const droppedCompletions = t.stream
    .map(l => JSON.parse(l))
    .filter(m => m.aiterm === "prompt_completed" && m.rpc_id === null);
  assert.deepEqual(
    droppedCompletions.map(m => ({ prompt_id: m.prompt_id, stop_reason: m.stop_reason })),
    [
      { prompt_id: "p-q1", stop_reason: "cancelled" },
      { prompt_id: "p-q2", stop_reason: "cancelled" },
    ],
  );

  // When active turn finishes with stopReason=cancelled, NO queued prompt may drain.
  t.reply(t.calls("session/prompt")[0], { stopReason: "cancelled" });
  assert.equal(t.calls("session/prompt").length, 1, "dropped queued prompts must never drain after cancel");
  assert.equal(t.lastState().state, "idle");

  // Fresh prompt after cancel works normally.
  t.input({ type: "user", uuid: "p-fresh", message: { role: "user", content: "fresh" } });
  assert.equal(t.calls("session/prompt").length, 2);
  t.reply(t.calls("session/prompt")[1], { stopReason: "end_turn" });
  assert.equal(t.lastState().state, "idle");
});

test("steer: ACP machine observeSteerDone tracks prompt_id as next_turn, skips earlier turn completions, handles cancelled drops, and reads exact prompt text via steer_id", async t => {
  const { recordSteer, observeSteerDone, steerLedgerPath } = await import("../dist/steer-follow.js");
  const { acpMachineTranscriptText } = await import("../dist/harnesses/acp-seat.js");
  const { agentEventPath } = await import("../dist/agent-shared.js");
  const { readAgentTranscriptResult } = await import("../dist/core.js");
  const launchId = "c0d1e2f30415263748596a7b8c9d0e1f";
  const sessionName = `acp-steer-${process.pid}`;
  const vendorSessionId = "11111111-2222-4333-8444-555555555555";
  const meta = {
    schema: "aiterm.agent-session.v1",
    aiterm_session: sessionName,
    launch_id: launchId,
    kind: "antigravity",
    antigravity_harness: "antigravity-machine",
    hook_route: "shared_antigravity_home",
    antigravity_home: "/tmp/agy-home",
    vendor_session_id: vendorSessionId,
    event_file: agentEventPath(sessionName, launchId),
    agent_role: "subagent",
    parent_session_id: "root-parent",
    delegation_depth: 1,
    lineage: `root-parent>${sessionName}`,
    delegation_allowed: true,
    created_at: "2026-12-03T00:00:00.000Z",
    cwd: "/work",
  };
  const streamFile = agentAcpMachineFilePath(meta.aiterm_session, meta.launch_id, "stream");
  const ledgerFile = steerLedgerPath(meta.aiterm_session, meta.launch_id);
  const metaFile = agentMetadataPath(meta.aiterm_session, meta.launch_id);
  fs.mkdirSync(path.dirname(streamFile), { recursive: true });
  writeAgentMetadata(meta);
  t.after(() => {
    fs.rmSync(streamFile, { force: true });
    fs.rmSync(ledgerFile, { force: true });
    fs.rmSync(metaFile, { force: true });
    fs.rmSync(path.join(path.dirname(metaFile), `${meta.aiterm_session}.current.json`), { force: true });
  });

  // Initial stream: session opened, active turn p-1 in progress.
  fs.writeFileSync(streamFile, `${JSON.stringify({ aiterm: "session_opened", mode: "new", session_id: vendorSessionId })}\n`);
  const cursorBeforeSteer = fs.statSync(streamFile).size;
  const entry2 = recordSteer(meta, { event_cursor: cursorBeforeSteer, unit: "byte", boundary: cursorBeforeSteer }, "steered prompt 2", "p-steer-2");
  const entry3 = recordSteer(meta, { event_cursor: cursorBeforeSteer, unit: "byte", boundary: cursorBeforeSteer }, "steered prompt 3", "p-steer-3");
  assert.ok(entry2?.prompt_id === "p-steer-2");
  assert.ok(entry3?.prompt_id === "p-steer-3");

  // Append turn 1 (active), turn 2 (steered), and turn 3 (cancelled drop).
  const lines = [
    { jsonrpc: "2.0", method: "session/update", params: { sessionId: vendorSessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "answer 1" } } } },
    { aiterm: "prompt_completed", rpc_id: 1, at: "2026-12-03T00:00:01.000Z", prompt_id: "p-active-1", session_id: vendorSessionId, stop_reason: "end_turn", error: null, is_error: false, transport_error: false, stream_cursor: 1 },
    { jsonrpc: "2.0", method: "session/update", params: { sessionId: vendorSessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "answer 2 (steered)" } } } },
    { aiterm: "prompt_completed", rpc_id: 2, at: "2026-12-03T00:00:02.000Z", prompt_id: "p-steer-2", session_id: vendorSessionId, stop_reason: "end_turn", error: null, is_error: false, transport_error: false, stream_cursor: 2 },
    { aiterm: "prompt_completed", rpc_id: null, at: "2026-12-03T00:00:03.000Z", prompt_id: "p-steer-3", session_id: vendorSessionId, stop_reason: "cancelled", error: null, is_error: false, transport_error: false, stream_cursor: 3 },
    { jsonrpc: "2.0", method: "session/update", params: { sessionId: vendorSessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "answer 4 (later)" } } } },
    { aiterm: "prompt_completed", rpc_id: 4, at: "2026-12-03T00:00:04.000Z", prompt_id: "p-later-4", session_id: vendorSessionId, stop_reason: "end_turn", error: null, is_error: false, transport_error: false, stream_cursor: 4 },
  ];
  fs.appendFileSync(streamFile, `${lines.map(l => JSON.stringify(l)).join("\n")}\n`);

  const deps = {
    plain: async () => { throw new Error("ACP machine steer must not fall back to plain same_turn"); },
    parseDone: () => null,
    rateLimit: () => null,
    turnIdle: () => true,
  };

  // Steer 2 skips p-active-1 and resolves as next_turn bound to p-steer-2.
  const out2 = { done: null };
  const obs2 = await observeSteerDone(meta, entry2, 1, deps, out2);
  assert.equal(obs2.outcome, "done");
  assert.equal(obs2.turn_id, "p-steer-2");
  assert.equal(obs2.steer?.placement, "next_turn");
  assert.equal(out2.done?.turn_id, "p-steer-2");
  assert.equal(acpMachineTranscriptText(meta, obs2.turn_id), "answer 2 (steered)");

  // readAgentTranscriptResult with steer_id reads p-steer-2 even though p-later-4 already completed.
  const transcript2 = await readAgentTranscriptResult(meta.aiterm_session, { steer_id: entry2.steer_id, raw: true });
  assert.equal(transcript2.turn_id, "p-steer-2");
  assert.equal(transcript2.text, "answer 2 (steered)");

  // Steer 3 (cancelled queued prompt) resolves cleanly as error/cancelled rather than hanging.
  const obs3 = await observeSteerDone(meta, entry3, 1, deps);
  assert.equal(obs3.outcome, "error");
  assert.equal(obs3.error_kind, "cancelled");
  assert.equal(obs3.turn_id, "p-steer-3");
  assert.equal(obs3.steer?.placement, "next_turn");
});

test("host: child exit clears queued prompts and emits transport_error prompt_completed for active and queued prompts", () => {
  const t = harness({ mode: "new", cwd: "/work" });
  t.host.start();
  t.reply(t.calls("initialize")[0], { protocolVersion: 1, agentCapabilities: {} });
  t.reply(t.calls("session/new")[0], { sessionId: "S-EXIT-Q" });

  t.input({ type: "user", uuid: "p-active", message: { role: "user", content: "first" } });
  t.input({ type: "user", uuid: "p-q1", message: { role: "user", content: "queued 1" } });
  t.input({ type: "user", uuid: "p-q2", message: { role: "user", content: "queued 2" } });
  assert.equal(t.calls("session/prompt").length, 1);

  t.host.onChildExit();

  const completions = t.stream
    .map(l => JSON.parse(l))
    .filter(m => m.aiterm === "prompt_completed");
  assert.deepEqual(
    completions.map(m => ({ prompt_id: m.prompt_id, is_error: m.is_error, transport_error: m.transport_error })),
    [
      { prompt_id: "p-active", is_error: true, transport_error: true },
      { prompt_id: "p-q1", is_error: true, transport_error: true },
      { prompt_id: "p-q2", is_error: true, transport_error: true },
    ],
  );
  assert.equal(t.lastState().state, "exited");
});

test("host: steers during a turn run one at a time as next_turn without an idle write between them", async t => {
  const { recordSteer, observeSteerDone, steerLedgerPath } = await import("../dist/steer-follow.js");
  const { acpMachineTranscriptText } = await import("../dist/harnesses/acp-seat.js");
  const sessionName = `acp-serial-steer-${process.pid}`;
  const launchId = "d1e2f30415263748596a7b8c9d0e1f20";
  const vendorSessionId = "S-SERIAL-STEER";
  const meta = {
    aiterm_session: sessionName,
    launch_id: launchId,
    kind: "antigravity",
    antigravity_harness: "antigravity-machine",
    vendor_session_id: vendorSessionId,
  };
  const streamFile = agentAcpMachineFilePath(sessionName, launchId, "stream");
  fs.mkdirSync(path.dirname(streamFile), { recursive: true });
  writeAgentMetadata(meta);
  t.after(() => {
    for (const file of [streamFile, steerLedgerPath(sessionName, launchId), agentMetadataPath(sessionName, launchId)]) {
      fs.rmSync(file, { force: true });
    }
  });

  const inFlight = new Map();
  let maxInFlight = 0;
  const writes = [];
  let host;
  host = new AcpMachineHost({
    toChild: line => {
      const message = JSON.parse(line);
      if (message.method !== "session/prompt") return;
      inFlight.set(message.id, message.params.prompt[0].text);
      maxInFlight = Math.max(maxInFlight, inFlight.size);
    },
    appendStream: line => fs.appendFileSync(streamFile, `${line}\n`),
    writeState: state => writes.push({ state: state.state, active: state.active_prompt_id, queued: host.queue.length }),
    id: () => "unused",
    now: () => "2026-12-26T00:00:00.000Z",
  }, { mode: "new", cwd: "/work" });
  const child = message => host.onChildLine(JSON.stringify({ jsonrpc: "2.0", ...message }));
  const input = (uuid, content) => {
    const line = JSON.stringify({ type: "user", uuid, message: { role: "user", content } });
    host.onInputLine(line, Buffer.byteLength(line) + 1);
  };
  host.start();
  child({ id: 1, result: { protocolVersion: 1, agentCapabilities: {} } });
  child({ id: 2, result: { sessionId: vendorSessionId } });

  input("p-1", "q1");
  const cursor = fs.statSync(streamFile).size;
  const entries = [2, 3, 4].map(n => {
    const entry = recordSteer(meta, { event_cursor: cursor, unit: "byte", boundary: cursor }, `q${n}`, `p-${n}`);
    input(`p-${n}`, `q${n}`);
    return entry;
  });

  // The fake child answers only when exactly one prompt is in flight.
  while (inFlight.size === 1) {
    const [[id, text]] = inFlight;
    inFlight.delete(id);
    child({ method: "session/update", params: { sessionId: vendorSessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `answer to ${text}` } } } });
    child({ id, result: { stopReason: "end_turn" } });
  }

  assert.equal(maxInFlight, 1);
  const busyFrom = writes.findIndex(w => w.active === "p-1");
  const firstIdle = writes.findIndex((w, i) => i > busyFrom && w.state === "idle");
  assert.equal(writes[firstIdle - 1].active, "p-4", "the first idle write comes after the last queued turn");
  assert.ok(writes.slice(busyFrom, firstIdle).every(w => w.state === "busy"));
  assert.ok(writes.slice(firstIdle).every(w => w.state === "idle" && w.queued === 0));
  const completions = fs.readFileSync(streamFile, "utf8").trim().split("\n")
    .map(line => JSON.parse(line)).filter(m => m.aiterm === "prompt_completed");
  assert.deepEqual(completions.map(m => m.prompt_id), ["p-1", "p-2", "p-3", "p-4"]);

  const deps = {
    plain: async () => { throw new Error("ACP machine steer must not fall back to plain"); },
    parseDone: () => null,
    rateLimit: () => null,
    turnIdle: () => true,
  };
  for (const [index, entry] of entries.entries()) {
    const observed = await observeSteerDone(meta, entry, 1, deps);
    assert.equal(observed.outcome, "done");
    assert.equal(observed.turn_id, `p-${index + 2}`);
    assert.equal(observed.steer?.placement, "next_turn");
    assert.equal(acpMachineTranscriptText(meta, observed.turn_id), `answer to q${index + 2}`);
  }
});

// Concurrent steer (agy acp, cursor-agent acp): a user line during a turn is sent at once.
function steerSeat(t, name, kind = "antigravity", steerCall = "session/prompt") {
  const meta = {
    aiterm_session: `${name}-${process.pid}`,
    launch_id: "e1f2031425364758697a8b9cadbecfd0",
    kind,
    [`${kind}_harness`]: `${kind}-machine`,
    vendor_session_id: "S-STEER",
  };
  const streamFile = agentAcpMachineFilePath(meta.aiterm_session, meta.launch_id, "stream");
  fs.mkdirSync(path.dirname(streamFile), { recursive: true });
  fs.writeFileSync(streamFile, "");
  writeAgentMetadata(meta);
  const h = harness({ mode: "new", cwd: "/work", steerCall },
    { appendStream: line => fs.appendFileSync(streamFile, `${line}\n`) });
  h.host.start();
  h.reply(h.calls("initialize")[0], { protocolVersion: 1, agentCapabilities: {} });
  h.reply(h.calls("session/new")[0], { sessionId: "S-STEER" });
  t.after(async () => {
    const { steerLedgerPath } = await import("../dist/steer-follow.js");
    for (const file of [streamFile, steerLedgerPath(meta.aiterm_session, meta.launch_id), agentMetadataPath(meta.aiterm_session, meta.launch_id)]) {
      fs.rmSync(file, { force: true });
    }
  });
  return {
    ...h,
    meta,
    send: uuid => h.input({ type: "user", uuid, message: { role: "user", content: uuid } }),
    update: update => h.child({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "S-STEER", update } }),
    say: text => h.child({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "S-STEER", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } } }),
    answer: (n, stopReason = "end_turn") => h.reply(h.calls("session/prompt")[n], { stopReason }),
    completions: () => fs.readFileSync(streamFile, "utf8").split("\n").filter(l => l.includes('"prompt_completed"')).map(JSON.parse)
      .map(c => [c.prompt_id, c.superseded_prompt_ids ?? []]),
    cursor: () => fs.statSync(streamFile).size,
  };
}
const toolDone = seat => {
  seat.update({ sessionUpdate: "tool_call", toolCallId: "c1", status: "in_progress" });
  seat.update({ sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed" });
};

test("steer host: agy steer during a tool or a later thinking step is absorbed into the running turn", t => {
  for (const during of ["tool", "thinking"]) {
    const seat = steerSeat(t, `steer-mid-${during}`);
    seat.send("p10");
    if (during === "tool") seat.update({ sessionUpdate: "tool_call", toolCallId: "c1", status: "in_progress" });
    else {
      toolDone(seat);
      seat.say("step 1");
      seat.update({ sessionUpdate: "usage_update", used: 1 });
      seat.update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "step 2" } });
    }
    seat.send("p11");
    assert.equal(seat.calls("session/prompt").length, 2);
    assert.equal(seat.lastState().active_prompt_id, "p11");
    seat.answer(0);
    assert.deepEqual(seat.completions(), []);
    assert.equal(seat.lastState().state, "busy");
    seat.answer(1);
    assert.deepEqual(seat.completions(), [["p11", ["p10"]]]);
    assert.equal(seat.lastState().state, "idle");
  }
});

test("steer host: a turn parked on a background task ends as its own turn when the next prompt releases its reply", t => {
  const seat = steerSeat(t, "steer-parked");
  seat.send("p10");
  // agy 1.6.4: the background task's call stays in_progress while the turn waits for it.
  seat.update({ sessionUpdate: "usage_update", used: 1 });
  seat.update({ sessionUpdate: "tool_call", toolCallId: "bg", status: "in_progress" });
  seat.say("waiting on the background task");
  seat.update({ sessionUpdate: "usage_update", used: 1 });
  seat.send("p11");
  seat.answer(0);
  assert.deepEqual(seat.completions(), [["p10", []]]);
  assert.equal(seat.lastState().state, "busy");
  assert.equal(seat.lastState().active_prompt_id, "p11");
  seat.answer(1);
  assert.deepEqual(seat.completions(), [["p10", []], ["p11", []]]);
  assert.equal(seat.lastState().state, "idle");
});

test("steer host: cursor-agent answers the superseded prompt cancelled and the turn carries on", async t => {
  const { recordSteer, observeSteerDone } = await import("../dist/steer-follow.js");
  const seat = steerSeat(t, "steer-cursor", "cursor");
  seat.send("p1");
  seat.say("working");
  const cursor = seat.cursor();
  const entry = recordSteer(seat.meta, { event_cursor: cursor, unit: "byte", boundary: cursor }, "p2", "p2");
  seat.send("p2");
  seat.answer(0, "cancelled");
  seat.answer(1);
  assert.deepEqual(seat.completions(), [["p2", ["p1"]]]);
  const seen = await observeSteerDone(seat.meta, entry, 1, {});
  assert.deepEqual([seen.outcome, seen.turn_id, seen.steer?.placement], ["done", "p2", "same_turn"]);
});

test("steer host: a steer that started its own turn and was then steered keeps the answer (next_turn)", async t => {
  const { recordSteer, observeSteerDone } = await import("../dist/steer-follow.js");
  const { acpMachineTranscriptText } = await import("../dist/harnesses/acp-seat.js");
  const seat = steerSeat(t, "steer-chain");
  seat.send("p10");
  seat.say("parked");
  seat.update({ sessionUpdate: "usage_update", used: 1 });
  const cursor = seat.cursor();
  const record = id => recordSteer(seat.meta, { event_cursor: cursor, unit: "byte", boundary: cursor }, id, id);
  const s11 = record("p11");
  seat.send("p11");
  seat.answer(0);
  seat.update({ sessionUpdate: "tool_call", toolCallId: "c2", status: "in_progress" });
  const s12 = record("p12");
  seat.send("p12");
  seat.answer(1);
  seat.say("second answer");
  seat.answer(2);
  assert.deepEqual(seat.completions(), [["p10", []], ["p12", ["p11"]]]);
  const first = await observeSteerDone(seat.meta, s11, 1, {});
  assert.deepEqual([first.turn_id, first.steer?.placement], ["p12", "next_turn"]);
  assert.equal(acpMachineTranscriptText(seat.meta, first.turn_id), "second answer");
  const second = await observeSteerDone(seat.meta, s12, 1, {});
  assert.deepEqual([second.turn_id, second.steer?.placement], ["p12", "same_turn"]);
});

test("steer host: replies out of order, cancel and child exit each end a steer chain once", t => {
  const early = steerSeat(t, "steer-order");
  for (const id of ["p1", "p2", "p3"]) early.send(id);
  early.answer(2);
  early.answer(0);
  early.answer(1);
  assert.deepEqual(early.completions(), [["p3", ["p1", "p2"]]]);
  assert.equal(early.lastState().state, "idle");

  const cancel = steerSeat(t, "steer-cancel");
  cancel.send("p1");
  cancel.send("p2");
  cancel.input({ type: "control", request_id: "stop", request: { subtype: "cancel" } });
  const reply = cancel.completions();
  assert.deepEqual(reply, []);
  cancel.answer(0, "cancelled");
  cancel.answer(1, "cancelled");
  assert.deepEqual(cancel.completions(), [["p2", ["p1"]]]);
  assert.equal(cancel.lastState().state, "idle");

  const exit = steerSeat(t, "steer-exit");
  exit.send("p1");
  exit.say("parked");
  exit.update({ sessionUpdate: "usage_update", used: 1 });
  exit.send("p2");
  exit.send("p3");
  exit.host.onChildExit();
  assert.deepEqual(exit.completions(), [["p1", []], ["p3", ["p2"]]]);
});

// opencode acp: a user line during a turn goes through _session/steering, whose reply is a receipt only.
function steeringSeat(t, name) {
  const seat = steerSeat(t, name, "opencode", "_session/steering");
  const steers = () => seat.calls("_session/steering");
  return {
    ...seat,
    steers,
    injected: n => seat.reply(steers()[n], { outcome: "injected" }),
    chunk: (messageId, kind = "agent_message_chunk") => seat.update({ sessionUpdate: kind, messageId, content: { type: "text", text: "x" } }),
    records: () => fs.readFileSync(agentAcpMachineFilePath(seat.meta.aiterm_session, seat.meta.launch_id, "stream"), "utf8")
      .split("\n").filter(l => l.includes('"prompt_completed"')).map(JSON.parse),
  };
}

test("opencode steer: held until the step shows something, one call at a time, read by a later step", t => {
  const seat = steeringSeat(t, "oc-read");
  seat.send("p1");
  seat.send("s1");
  seat.send("s2");
  assert.equal(seat.steers().length, 0, "nothing shown yet");
  seat.update({ sessionUpdate: "tool_call", toolCallId: "c1", status: "pending" });
  assert.equal(seat.steers().length, 1);
  assert.equal(seat.steers()[0].params.prompt[0].text, "s1");
  seat.injected(0);
  assert.equal(seat.steers()[1].params.prompt[0].text, "s2");
  seat.injected(1);
  assert.equal(seat.lastState().active_prompt_id, "s2");
  seat.update({ sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed" });
  seat.chunk("m2");
  seat.answer(0);
  assert.deepEqual(seat.completions(), [["s2", ["p1", "s1"]]]);
  assert.equal(seat.calls("session/prompt").length, 1);
  assert.equal(seat.lastState().state, "idle");
});

test("opencode steer: a thought of the step known at the injection does not count as read; unread texts are woken once", t => {
  const seat = steeringSeat(t, "oc-woken");
  seat.send("p1");
  seat.chunk("m1:reasoning:1", "agent_thought_chunk");
  seat.send("s1");
  seat.injected(0);
  seat.send("s2");
  seat.injected(1);
  seat.chunk("m1");
  const written = seat.states.length;
  seat.answer(0);
  assert.equal(seat.states.slice(written).some(s => s.state === "idle"), false);
  assert.deepEqual(seat.calls("session/prompt")[1].params.prompt, []);
  assert.deepEqual(seat.completions(), [["p1", []]]);
  seat.answer(1);
  assert.deepEqual(seat.completions(), [["p1", []], ["s2", ["s1"]]]);
  assert.deepEqual(seat.records()[1].next_turn_prompt_ids, ["s1", "s2"]);
});

test("opencode steer: a rejected approval wakes the unread text, the caller's cancel starts nothing", t => {
  const rejected = steeringSeat(t, "oc-rejected");
  rejected.send("p1");
  rejected.update({ sessionUpdate: "tool_call", toolCallId: "c1", status: "pending" });
  rejected.child({ jsonrpc: "2.0", id: "ask", method: "session/request_permission", params: {} });
  rejected.send("s1");
  assert.equal(rejected.steers().length, 0, "the line waits while the approval is open");
  rejected.input({ type: "response", request_id: "ask", result: { outcome: { outcome: "selected", optionId: "reject" } } });
  rejected.injected(0);
  rejected.answer(0, "cancelled");
  assert.deepEqual(rejected.calls("session/prompt")[1].params.prompt, []);
  assert.deepEqual(rejected.completions(), [["p1", []]]);
  rejected.answer(1);
  assert.deepEqual(rejected.completions(), [["p1", []], ["s1", []]]);

  const cancelled = steeringSeat(t, "oc-cancelled");
  cancelled.send("p1");
  cancelled.chunk("m1");
  cancelled.send("s1");
  cancelled.injected(0);
  cancelled.input({ type: "control", request_id: "stop", request: { subtype: "cancel" } });
  cancelled.answer(0, "cancelled");
  assert.deepEqual(cancelled.completions(), [["s1", ["p1"]]]);
  assert.equal(cancelled.calls("session/prompt").length, 1);
  assert.equal(cancelled.lastState().state, "idle");
});

test("opencode steer: a turn that ends while the call is out stays busy until the call answers", t => {
  for (const outcome of ["injected", "promptRequired", "cancelled"]) {
    const seat = steeringSeat(t, `oc-late-${outcome}`);
    seat.send("p1");
    seat.chunk("m1");
    seat.send("s1");
    if (outcome === "cancelled") seat.input({ type: "control", request_id: "stop", request: { subtype: "cancel" } });
    seat.answer(0, outcome === "cancelled" ? "cancelled" : "end_turn");
    assert.equal(seat.lastState().state, "busy");
    seat.reply(seat.steers()[0], { outcome: outcome === "injected" ? "injected" : "promptRequired" });
    if (outcome === "cancelled") {
      assert.equal(seat.calls("session/prompt").length, 1);
      assert.equal(seat.records()[1].stop_reason, "cancelled");
      assert.equal(seat.lastState().state, "idle");
      continue;
    }
    assert.deepEqual(seat.calls("session/prompt")[1].params.prompt, outcome === "injected" ? [] : [{ type: "text", text: "s1" }]);
    seat.answer(1);
    assert.deepEqual(seat.completions(), [["p1", []], ["s1", []]]);
    assert.equal(seat.lastState().state, "idle");
  }
});

test("opencode steer: a refused call is not repeated, and child exit ends every held line once", t => {
  const refused = steeringSeat(t, "oc-refused");
  refused.send("p1");
  refused.chunk("m1");
  refused.send("s1");
  refused.replyError(refused.steers()[0], { code: -32602, message: "bad block" });
  refused.chunk("m1");
  assert.equal(refused.steers().length, 1);
  refused.answer(0);
  assert.equal(refused.calls("session/prompt")[1].params.prompt[0].text, "s1");

  const exit = steeringSeat(t, "oc-exit");
  exit.send("p1");
  exit.chunk("m1");
  exit.send("s1");
  exit.send("s2");
  exit.host.onChildExit();
  assert.deepEqual(exit.records().map(r => [r.prompt_id, r.transport_error]), [["p1", true], ["s1", true], ["s2", true]]);
});

// A hand-written seat without a host: the test answers for it, so what an older host wrote can be replayed.
function hostlessSeat(t, name, state) {
  const meta = { aiterm_session: `${name}-${process.pid}`, launch_id: "a2f2031425364758697a8b9cadbecfd0", kind: "opencode",
    opencode_providers: ["fake"], vendor_session_id: "S-OLD", hook_route: "opencode_acp_stream",
    agent_role: "subagent", parent_session_id: "host-root", delegation_depth: 1, lineage: "host-root>opencode:old-host", delegation_allowed: true };
  meta.event_file = agentEventPath(meta.aiterm_session, meta.launch_id);
  const [streamFile, inputFile, stateFile] = ["stream", "input", "state"].map(kind => agentAcpMachineFilePath(meta.aiterm_session, meta.launch_id, kind));
  fs.mkdirSync(path.dirname(streamFile), { recursive: true });
  fs.writeFileSync(streamFile, "");
  fs.writeFileSync(inputFile, "");
  const write = consumed => fs.writeFileSync(stateFile, JSON.stringify({ schema: "aiterm.acp-machine-state.v1", state, reason: state === "blocked" ? "tool_approval" : null,
    pending: [], input_bytes_consumed: consumed, session_id: "S-OLD", active_prompt_id: null, loading: false, ready: true, last_result: null, exited: false, at: new Date().toISOString() }));
  write(0);
  writeAgentMetadata(meta);
  t.after(() => { for (const file of [streamFile, inputFile, stateFile, agentMetadataPath(meta.aiterm_session, meta.launch_id)]) fs.rmSync(file, { force: true }); });
  /** Take the input as an older host did: refuse every user line, then report it consumed. */
  const refuse = () => {
    const text = fs.readFileSync(inputFile, "utf8");
    if (!text) return false;
    for (const line of text.trim().split("\n")) fs.appendFileSync(streamFile, `${JSON.stringify({ aiterm: "send_refused", prompt_id: JSON.parse(line).uuid })}\n`);
    write(Buffer.byteLength(text));
    return true;
  };
  return { meta, inputFile, write, refuse };
}

test("send path: an open approval is a running turn, and an older host's refusal is not_started and releases the send", async t => {
  // blocked: the line is steered (no AGENT_INPUT_NOT_READY). idle: a new turn that loses the race, whose claim is released.
  for (const [state, expected] of [["blocked", []], ["idle", ["before_send", "unsent"]]]) {
    const seat = hostlessSeat(t, `old-host-pty-${state}`, state);
    const events = [];
    const timer = setInterval(() => { if (seat.refuse()) clearInterval(timer); }, 5);
    t.after(() => clearInterval(timer));
    await assert.rejects(() => sendAgentMessage(seat.meta.aiterm_session, "hello", {
      before_send: () => { events.push("before_send"); }, unsent: () => { events.push("unsent"); },
    }), error => /AGENT_SEND_BUSY/.test(error.message) && error.sendEffect === "not_started");
    assert.deepEqual(events, expected);
  }
});

test("send path: stream_send reads an older host's refusal on any ACP seat", async t => {
  const seat = hostlessSeat(t, "old-host-stream", "busy");
  const sent = streamSend(seat.meta.aiterm_session, [{ type: "user", message: { role: "user", content: "one" } }]);
  assert.equal(seat.refuse(), true);
  await assert.rejects(() => sent, error => /AGENT_SEND_BUSY/.test(error.message) && error.sendEffect === "not_started");
});

test("opencode steer: :text:N shares its step ID and zero-text tool-only step marks prior steers read", t => {
  const textId = steeringSeat(t, "oc-text-part");
  textId.send("p1");
  textId.chunk("m1:text:1");
  textId.send("s1");
  textId.injected(0);
  textId.chunk("m1:text:2");
  textId.answer(0);
  assert.deepEqual(textId.calls("session/prompt")[1].params.prompt, [], "same step :text:2 does not mark s1 read");
  textId.answer(1);
  assert.deepEqual(textId.completions(), [["p1", []], ["s1", []]]);

  const toolOnly = steeringSeat(t, "oc-tool-only");
  toolOnly.send("p1");
  toolOnly.update({ sessionUpdate: "tool_call", toolCallId: "t1", status: "pending" });
  toolOnly.send("s1");
  toolOnly.injected(0);
  toolOnly.update({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" });
  toolOnly.update({ sessionUpdate: "tool_call", toolCallId: "t2", status: "pending" });
  toolOnly.answer(0);
  assert.equal(toolOnly.calls("session/prompt").length, 1, "zero-text tool_call after drain marks s1 read; no empty prompt:[]");
  assert.deepEqual(toolOnly.completions(), [["s1", ["p1"]]]);

  const reset = steeringSeat(t, "oc-step-reset");
  reset.send("p1");
  reset.chunk("m1");
  reset.answer(0);
  reset.send("p2");
  reset.update({ sessionUpdate: "tool_call", toolCallId: "t1", status: "pending" });
  reset.send("s1");
  reset.injected(0);
  reset.chunk("m1");
  reset.answer(1);
  assert.equal(reset.calls("session/prompt").length, 2, "turn 2 reset step=null so chunk m1 reads s1");
  assert.deepEqual(reset.completions(), [["p1", []], ["s1", ["p2"]]]);

  // Post-tool chunk lacking messageId still bumps stepEpoch and marks prior steers read.
  const noMsgId = steeringSeat(t, "oc-post-tool-nomid");
  noMsgId.send("p1");
  noMsgId.update({ sessionUpdate: "tool_call", toolCallId: "t1", status: "pending" });
  noMsgId.send("s1");
  noMsgId.injected(0);
  noMsgId.update({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" });
  noMsgId.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "after" } });
  noMsgId.answer(0);
  assert.equal(noMsgId.calls("session/prompt").length, 1, "post-tool chunk without messageId marks s1 read");
  assert.deepEqual(noMsgId.completions(), [["s1", ["p1"]]]);

  // Zero-text tool_call after openTools drain resets step=null so a steer during t2 does not inherit stale step m1.
  const toolReset = steeringSeat(t, "oc-tool-step-reset");
  toolReset.send("p1");
  toolReset.chunk("m1");
  toolReset.update({ sessionUpdate: "tool_call", toolCallId: "t1", status: "pending" });
  toolReset.update({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" });
  toolReset.update({ sessionUpdate: "tool_call", toolCallId: "t2", status: "pending" });
  toolReset.send("s1");
  toolReset.injected(0);
  toolReset.chunk("m1");
  toolReset.answer(0);
  assert.equal(toolReset.calls("session/prompt").length, 1, "steer during t2 had step=null so chunk m1 marks it read");
  assert.deepEqual(toolReset.completions(), [["s1", ["p1"]]]);
});

test("opencode goal host: no prompt:[], close->resume on pause, and self-exit on error/child exit", t => {
  const toChild = [];
  const stream = [];
  const states = [];
  let fatalCalls = 0;
  const host = new AcpMachineHost({
    toChild: line => toChild.push(JSON.parse(line)),
    appendStream: line => stream.push(JSON.parse(line)),
    writeState: s => states.push(s),
    onFatal: () => { fatalCalls += 1; },
  }, {
    mode: "new",
    cwd: process.cwd(),
    steerCall: "_session/steering",
    goal: { command: "/goal", meta: "opencode/goal" },
  });
  const reply = (req, result) => host.onChildLine(JSON.stringify({ jsonrpc: "2.0", id: req.id, result }));
  const replyError = (req, error) => host.onChildLine(JSON.stringify({ jsonrpc: "2.0", id: req.id, error }));
  const update = u => host.onChildLine(JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s1", update: u } }));
  const calls = m => toChild.filter(c => c.method === m);
  const completed = () => stream.filter(e => e.aiterm === "prompt_completed");

  host.start();
  reply(calls("initialize")[0], { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { close: {}, resume: {} } } });
  reply(calls("session/new")[0], { sessionId: "s1", configOptions: [{ id: "model", currentValue: "m1" }] });
  update({ sessionUpdate: "available_commands_update", availableCommands: [{ name: "goal", description: "" }] });

  // Create goal -> active (no prompt: []), error pause completes with non-null rpc_id.
  host.onInputLine(JSON.stringify({ type: "control", request_id: "c1", request: { subtype: "goal", action: "create", objective: "do work" } }), 1);
  const createRpc = calls("session/prompt").at(-1);
  reply(createRpc, { stopReason: "end_turn" });
  update({ sessionUpdate: "session_info_update", _meta: { "opencode/goal": { id: "g1", objective: "do work", status: "active", rounds: 1, maxRounds: 50, updatedAt: 1 } } });
  assert.equal(states.at(-1).state, "busy");
  assert.equal(calls("session/prompt").filter(c => c.params.prompt.length === 0).length, 0);
  update({ sessionUpdate: "session_info_update", _meta: { "opencode/goal": { id: "g1", objective: "do work", status: "paused", reason: "The session failed: boom", rounds: 1, maxRounds: 50, updatedAt: 2 } } });
  assert.equal(completed().at(-1).is_error, true);
  assert.equal(completed().at(-1).rpc_id, createRpc.id);
  assert.equal(states.at(-1).state, "idle");

  // Resume -> pause waits for async paused push BEFORE sending session/close, then syncs configOptions.
  host.onInputLine(JSON.stringify({ type: "control", request_id: "c2", request: { subtype: "goal", action: "resume" } }), 1);
  reply(calls("session/prompt").at(-1), { stopReason: "end_turn" });
  update({ sessionUpdate: "session_info_update", _meta: { "opencode/goal": { id: "g1", objective: "do work", status: "active", rounds: 2, maxRounds: 50, updatedAt: 3 } } });
  host.onInputLine(JSON.stringify({ type: "control", request_id: "c3", request: { subtype: "goal", action: "pause" } }), 1);
  const pauseRpc = calls("session/prompt").at(-1);
  assert.equal(pauseRpc.params.prompt[0].text, "/goal pause");
  const closesBeforePausePush = calls("session/close").length;
  reply(pauseRpc, { stopReason: "end_turn" });
  assert.equal(calls("session/close").length, closesBeforePausePush, "must wait for async paused push before session/close");
  assert.equal(states.at(-1).state, "busy");
  update({ sessionUpdate: "session_info_update", _meta: { "opencode/goal": { id: "g1", objective: "do work", status: "paused", reason: "Paused by the user", rounds: 2, maxRounds: 50, updatedAt: 4 } } });
  assert.equal(calls("session/close").length, closesBeforePausePush + 1, "sends session/close once paused push arrives");
  reply(calls("session/close").at(-1), {});
  reply(calls("session/resume").at(-1), { configOptions: [{ id: "model", currentValue: "m2" }] });
  assert.equal(states.at(-1).current.model, "m2");
  assert.equal(states.at(-1).state, "idle");
  assert.equal(stream.filter(e => e.aiterm === "control_response" && e.request_id === "c3").at(-1).ok, true);

  // Resume -> pause where session/resume fails after session/close must failOpen (state=exited, onFatal called).
  host.onInputLine(JSON.stringify({ type: "control", request_id: "c4", request: { subtype: "goal", action: "resume" } }), 1);
  reply(calls("session/prompt").at(-1), { stopReason: "end_turn" });
  update({ sessionUpdate: "session_info_update", _meta: { "opencode/goal": { id: "g1", objective: "do work", status: "active", rounds: 3, maxRounds: 50, updatedAt: 5 } } });
  host.onInputLine(JSON.stringify({ type: "control", request_id: "c5", request: { subtype: "goal", action: "pause" } }), 1);
  const pauseRpc2 = calls("session/prompt").at(-1);
  update({ sessionUpdate: "session_info_update", _meta: { "opencode/goal": { id: "g1", objective: "do work", status: "paused", reason: "Paused by the user", rounds: 3, maxRounds: 50, updatedAt: 6 } } });
  replyError(pauseRpc2, { code: -32603, message: "Internal error: No active goal to pause" });
  reply(calls("session/close").at(-1), {});
  replyError(calls("session/resume").at(-1), { code: -32603, message: "resume failed" });
  assert.equal(states.at(-1).state, "exited");
  assert.equal(fatalCalls, 1);
  assert.equal(completed().at(-1).transport_error, true);
  assert.equal(stream.filter(e => e.aiterm === "control_response" && e.request_id === "c5").at(-1).ok, false);
});

test("opencode goal host: child exit while waiting for paused push flushes waiters and exits", t => {
  const toChild = [];
  const stream = [];
  const states = [];
  const host = new AcpMachineHost({
    toChild: line => toChild.push(JSON.parse(line)),
    appendStream: line => stream.push(JSON.parse(line)),
    writeState: s => states.push(s),
  }, {
    mode: "new",
    cwd: process.cwd(),
    steerCall: "_session/steering",
    goal: { command: "/goal", meta: "opencode/goal" },
  });
  const reply = (req, result) => host.onChildLine(JSON.stringify({ jsonrpc: "2.0", id: req.id, result }));
  const update = u => host.onChildLine(JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s1", update: u } }));
  const calls = m => toChild.filter(c => c.method === m);

  host.start();
  reply(calls("initialize")[0], { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { close: {}, resume: {} } } });
  reply(calls("session/new")[0], { sessionId: "s1", configOptions: [{ id: "model", currentValue: "m1" }] });
  update({ sessionUpdate: "available_commands_update", availableCommands: [{ name: "goal", description: "" }] });
  host.onInputLine(JSON.stringify({ type: "control", request_id: "c1", request: { subtype: "goal", action: "create", objective: "do work" } }), 1);
  reply(calls("session/prompt").at(-1), { stopReason: "end_turn" });
  update({ sessionUpdate: "session_info_update", _meta: { "opencode/goal": { id: "g1", objective: "do work", status: "active", rounds: 1, maxRounds: 50, updatedAt: 1 } } });
  host.onInputLine(JSON.stringify({ type: "control", request_id: "c2", request: { subtype: "goal", action: "pause" } }), 1);
  reply(calls("session/prompt").at(-1), { stopReason: "end_turn" });
  host.onChildExit();
  assert.equal(states.at(-1).state, "exited");
  assert.equal(stream.filter(e => e.aiterm === "control_response" && e.request_id === "c2").at(-1).ok, false);
});

test("host: a cancel before the session opens drops the first prompt and its text", () => {
  const { host, sent } = harness();
  host.start();
  host.firstPrompt = "FIRST";
  host.firstPromptText = "FIRST";
  const line = JSON.stringify({ type: "control", request_id: "c1", request: { subtype: "cancel" } });
  host.onInputLine(line, Buffer.byteLength(line) + 1);
  assert.equal(host.firstPrompt, null);
  assert.equal(host.firstPromptText, null);
  assert.equal(sent.some(message => message.method === "session/prompt"), false);
});
