import "./seat-env.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";
import { readAcpMachineState } from "../dist/acp-machine-stream.js";

import { loadAgentMetadata } from "../dist/agent-metadata-reader.js";
import { agentEventPath, writeAgentMetadata } from "../dist/agent-shared.js";
import { agentAcpMachineFilePath } from "../dist/acp-machine-stream.js";
import {
  closeSession,
  hibernateAgentSession,
  observeAgentDone,
  observeSession,
  openAgentWithInitialPrompt,
  readAgentTranscript,
  sendAgentMessage,
  streamRead,
  streamSend,
} from "../dist/core.js";
import { StreamLaunchMismatchError } from "../dist/errors.js";
import {
  acpMachineTranscriptText,
  buildAcpMachineUserContent,
  latestAcpCompletion,
  observeAcpDone,
} from "../dist/harnesses/acp-seat.js";
import { cursorMachineLaunchArgv, cursorMachineResumeArgv } from "../dist/harnesses/cursor-machine.js";
import { machineSeatDriver } from "../dist/machine-seat.js";

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

function makeFakeCursorCli(dir, stateFile, logFile) {
  const scriptPath = path.join(dir, process.platform === "win32" ? "fake-cursor.cmd" : "fake-cursor.mjs");
  const body = `#!/usr/bin/env node
import * as fs from "node:fs";
import * as readline from "node:readline";
import { randomUUID } from "node:crypto";

const stateFile = ${JSON.stringify(stateFile)};
const logFile = ${JSON.stringify(logFile)};
const args = process.argv.slice(2);

if (args[0] === "status") {
  process.stdout.write("Logged in as fake-cursor@example.com\\n");
  process.exit(0);
}
if (!args.includes("acp")) {
  process.stderr.write("unexpected args: " + JSON.stringify(args) + "\\n");
  process.exit(2);
}

const loadDb = () => {
  try { return JSON.parse(fs.readFileSync(stateFile, "utf8")); }
  catch { return { sessions: {}, events: [] }; }
};
const saveDb = (db) => fs.writeFileSync(stateFile, JSON.stringify(db));
const logEvent = (ev) => fs.appendFileSync(logFile, JSON.stringify(ev) + "\\n");
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");

let activePromptId = null;
let activeSessionId = null;
let activeMode = "agent";
let activeModel = "default[]";
let activeEffort = "medium";
let waitingPermission = null;
let waitingStartupModeId = null;
let waitingStartupModeTarget = null;
let cancelled = false;

const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (raw) => {
  if (!raw.trim()) return;
  const msg = JSON.parse(raw);
  logEvent({ dir: "in", method: msg.method ?? null, id: msg.id ?? null, params: msg.params ?? null, result: msg.result ?? null });

  if (msg.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true, promptCapabilities: { image: true } },
        authMethods: [{ id: "cursor_login", name: "Cursor Login" }],
      },
    });
    return;
  }
  if (msg.method === "authenticate") {
    if (msg.params?.methodId !== "cursor_login") {
      send({ jsonrpc: "2.0", id: msg.id, error: { code: -32602, message: "bad auth method" } });
      return;
    }
    send({ jsonrpc: "2.0", id: msg.id, result: {} });
    return;
  }
  if (msg.method === "session/new") {
    const sid = randomUUID();
    activeSessionId = sid;
    const db = loadDb();
    db.sessions[sid] = { history: [] };
    saveDb(db);
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        sessionId: sid,
        modes: { currentModeId: activeMode, availableModes: [{ id: "agent", name: "Agent" }, { id: "plan", name: "Plan" }, { id: "ask", name: "Ask" }] },
        models: { currentModelId: activeModel, availableModels: [{ modelId: "default[]", name: "Auto" }, { modelId: "composer-2.5[fast=true]", name: "Composer 2.5" }] },
        configOptions: [
          { id: "mode", category: "mode", currentValue: activeMode },
          { id: "perm_mode", category: "mode", currentValue: activeMode },
          { id: "model", category: "model", currentValue: activeModel },
          { id: "effort", category: "thought_level", currentValue: activeEffort },
        ],
      },
    });
    return;
  }
  if (msg.method === "session/load") {
    const sid = msg.params?.sessionId;
    const db = loadDb();
    if (!sid || !db.sessions[sid]) {
      send({ jsonrpc: "2.0", id: msg.id, error: { code: -32602, message: "Invalid params", data: { message: "Session not found" } } });
      return;
    }
    activeSessionId = sid;
    // Replay historical updates before replying to session/load (must never trigger live completion).
    for (const oldText of db.sessions[sid].history) {
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: oldText } } },
      });
    }
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        modes: { currentModeId: activeMode, availableModes: [{ id: "agent", name: "Agent" }, { id: "plan", name: "Plan" }, { id: "ask", name: "Ask" }] },
        models: { currentModelId: activeModel, availableModels: [{ modelId: "default[]", name: "Auto" }] },
        configOptions: [
          { id: "mode", category: "mode", currentValue: activeMode },
          { id: "perm_mode", category: "mode", currentValue: activeMode },
          { id: "model", category: "model", currentValue: activeModel },
          { id: "effort", category: "thought_level", currentValue: activeEffort },
        ],
      },
    });
    return;
  }
  if (msg.method === "session/set_mode") {
    if (process.env.FAKE_CURSOR_REJECT_MODE === "1") {
      send({ jsonrpc: "2.0", id: msg.id, error: { code: -32602, message: "mode rejected" } });
      return;
    }
    if (process.env.FAKE_CURSOR_STARTUP_PERM === "1" && waitingStartupModeId === null) {
      waitingStartupModeId = msg.id;
      waitingStartupModeTarget = msg.params.modeId;
      send({
        jsonrpc: "2.0",
        id: "startup-perm-1",
        method: "session/request_permission",
        params: { sessionId: activeSessionId, toolCall: { title: "Trust workspace" }, options: [{ optionId: "allow", kind: "allow_once" }] },
      });
      return;
    }
    activeMode = msg.params.modeId;
    send({ jsonrpc: "2.0", id: msg.id, result: {} });
    return;
  }
  if (msg.method === "session/set_config_option") {
    if (msg.params?.configId === "mode" || msg.params?.configId === "perm_mode") activeMode = String(msg.params.value);
    if (msg.params?.configId === "model") activeModel = String(msg.params.value);
    if (msg.params?.configId === "effort") activeEffort = String(msg.params.value);
    send({ jsonrpc: "2.0", id: msg.id, result: {} });
    return;
  }
  if (msg.method === "session/set_model") {
    activeModel = msg.params.modelId;
    send({ jsonrpc: "2.0", id: msg.id, result: {} });
    return;
  }
  if (msg.method === "session/cancel") {
    cancelled = true;
    return;
  }
  if (msg.method === "session/prompt") {
    activePromptId = msg.id;
    cancelled = false;
    const prompt = msg.params?.prompt ?? [];
    const textPart = prompt.filter(b => b.type === "text").map(b => b.text).join(" ");
    const imgCount = prompt.filter(b => b.type === "image" && typeof b.data === "string" && b.mimeType === "image/png").length;
    if (textPart.includes("NEED_PERMISSION")) {
      waitingPermission = msg.id;
      send({
        jsonrpc: "2.0",
        id: "perm-1",
        method: "session/request_permission",
        params: { sessionId: activeSessionId, toolCall: { title: "Run shell" }, options: [{ optionId: "allow", kind: "allow_once" }] },
      });
      return;
    }
    const reply = \`REPLY[mode=\${activeMode},imgs=\${imgCount}]: \${textPart.trim().slice(-40)}\`;
    const db = loadDb();
    if (db.sessions[activeSessionId]) {
      db.sessions[activeSessionId].history.push(reply);
      saveDb(db);
    }
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: activeSessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: reply } } },
    });
    send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
    activePromptId = null;
    return;
  }
  // Client reply to our session/request_permission
  if (msg.id === "startup-perm-1" && waitingStartupModeId !== null) {
    const modeRpcId = waitingStartupModeId;
    waitingStartupModeId = null;
    activeMode = waitingStartupModeTarget;
    send({ jsonrpc: "2.0", id: modeRpcId, result: {} });
    return;
  }
  if (msg.id === "perm-1" && waitingPermission !== null) {
    const promptId = waitingPermission;
    waitingPermission = null;
    const outcome = msg.result?.outcome?.outcome;
    send({ jsonrpc: "2.0", id: promptId, result: { stopReason: outcome === "cancelled" || cancelled ? "cancelled" : "end_turn" } });
    activePromptId = null;
  }
});
`;
  if (process.platform === "win32") {
    const mjsPath = path.join(dir, "fake-cursor.mjs");
    fs.writeFileSync(mjsPath, body, { mode: 0o755 });
    fs.writeFileSync(scriptPath, `@echo off\r\n"${process.execPath}" "${mjsPath}" %*\r\n`);
  } else {
    fs.writeFileSync(scriptPath, body, { mode: 0o755 });
  }
  return scriptPath;
}

test("cursor-machine driver argv, read-only mode enforcement, resume guard, and ACP image bounds", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aiterm-cursor-unit-"));
  try {
    const meta = {
      kind: "cursor",
      aiterm_session: "cur-unit-1",
      launch_id: "0123456789abcdef0123456789abcdef",
      event_file: path.join(dir, "event.jsonl"),
      created_at: new Date().toISOString(),
      cwd: dir,
      write_scope: "read-only",
      vendor_session_id: null,
      initial_prompt: "none",
      hook_route: "shared_cursor_home",
      completion_route: "cursor_transcript",
      node_platform: process.platform,
      cursor_home: dir,
      cursor_harness: "cursor-machine",
    };

    const driver = machineSeatDriver(meta);
    assert.equal(driver?.harness, "cursor-machine");
    assert.equal(driver?.vendor, "cursor");
    assert.equal(driver?.protocol, "acp");

    const launchArgv = cursorMachineLaunchArgv("/usr/bin/cursor-agent", null, null, null, meta);
    assert.ok(launchArgv.includes("--auth-method"));
    assert.equal(launchArgv[launchArgv.indexOf("--auth-method") + 1], "cursor_login");
    assert.equal(launchArgv[launchArgv.indexOf("--initial-mode") + 1], "ask");
    assert.equal(launchArgv[launchArgv.indexOf("--mode") + 1], "new");
    assert.ok(launchArgv.includes("acp"));
    assert.ok(launchArgv.includes("--concurrent-steer"));
    assert.ok(!launchArgv.includes("--auto-approve"), "read-only never auto-approves");
    assert.ok(cursorMachineLaunchArgv("/usr/bin/cursor-agent", null, null, null, { ...meta, write_scope: undefined, auto_approve: true }).includes("--auto-approve"));
    assert.ok(cursorMachineResumeArgv("/usr/bin/cursor-agent", null, null, { ...meta, write_scope: undefined, auto_approve: true, vendor_session_id: "saved" }).includes("--auto-approve"));

    assert.throws(
      () => cursorMachineResumeArgv("/usr/bin/cursor-agent", null, null, meta),
      /AGENT_RESUME_UNSUPPORTED/,
    );

    const png = path.join(dir, "tiny.png");
    fs.writeFileSync(png, TINY_PNG);
    const blocks = buildAcpMachineUserContent("look at this", [png]);
    assert.ok(Array.isArray(blocks));
    assert.equal(blocks.length, 2);
    assert.deepEqual(blocks[0], { type: "text", text: "look at this" });
    assert.equal(blocks[1].type, "image");
    assert.equal(blocks[1].mimeType, "image/png");
    assert.equal(blocks[1].data, TINY_PNG.toString("base64"));

    // 100 MiB cap: a 6 MiB PNG (over the old 4 MiB cap) passes, a sparse file one byte over the cap is refused from fstat alone.
    const six = path.join(dir, "six.png");
    fs.writeFileSync(six, Buffer.alloc(6 * 1024 * 1024, 0x41));
    assert.equal(buildAcpMachineUserContent("six", [six])[1].data.length, Math.ceil(6 * 1024 * 1024 / 3) * 4);
    const huge = path.join(dir, "huge.png");
    fs.closeSync(fs.openSync(huge, "w")); fs.truncateSync(huge, 100 * 1024 * 1024 + 1);
    assert.throws(() => buildAcpMachineUserContent("huge", [huge]), /画像ファイルが上限サイズを超えています/);
    assert.throws(() => buildAcpMachineUserContent("total", [png, huge]), /画像ファイルが上限サイズを超えています/);

    if (process.platform !== "win32") {
      const fifo = path.join(dir, "pipe.png");
      execFileSync("mkfifo", [fifo]);
      assert.throws(() => buildAcpMachineUserContent("fifo", [fifo]), /must be a regular file/);
    }
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* Windows handle release */ }
  }
});

test("cursor-machine public launch, image send, stream fence, cancel+permission, hibernate/resume, and fail-closed session/load", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aiterm-cursor-e2e-"));
  const stateFile = path.join(dir, "cursor-db.json");
  const logFile = path.join(dir, "cursor-events.jsonl");
  const fakeBin = makeFakeCursorCli(dir, stateFile, logFile);
  const pngPath = path.join(dir, "shot.png");
  fs.writeFileSync(pngPath, TINY_PNG);

  const prevCursorBin = process.env.CURSOR_AGENT_BIN;
  process.env.CURSOR_AGENT_BIN = fakeBin;
  const sid = `cur-m-${process.pid}-${Date.now().toString(36).slice(-4)}`;

  try {
    // 1. Public launch with initial prompt
    const [openedSid, , cursor1] = await openAgentWithInitialPrompt("cursor", {
      session_name: sid,
      cwd: dir,
      cursor_harness: "cursor-machine",
      prompt: "TURN_ONE_HELLO",
    });
    assert.equal(openedSid, sid);
    const meta1 = loadAgentMetadata(sid);
    assert.equal(meta1.cursor_harness, "cursor-machine");
    assert.ok(meta1.vendor_session_id, "vendor_session_id must be bound after ACP session/new");

    const done1 = await observeAgentDone(sid, { timeout: 15, cursor: cursor1 ?? 0 });
    assert.equal(done1.outcome, "done");
    assert.equal(done1.harness, "cursor-machine");
    assert.equal(done1.vendor, "cursor");
    assert.equal(done1.vendor_session_id, meta1.vendor_session_id);

    const tx1 = await readAgentTranscript(sid);
    assert.match(tx1, /REPLY\[mode=agent,imgs=0\]:.*TURN_ONE_HELLO/s);

    // 2. Public stream_read + launch-fenced stream_send (set_mode) + stale launch rejection
    const read1 = await streamRead(sid, { max_lines: 200 });
    assert.equal(read1.vendor, "cursor");
    assert.equal(read1.harness, "cursor-machine");
    assert.equal(read1.launch_id, meta1.launch_id);

    await assert.rejects(
      () => streamSend(sid, [{ type: "control", request: { subtype: "set_mode", modeId: "plan" } }], "ffffffffffffffffffffffffffffffff"),
      StreamLaunchMismatchError,
    );
    const modeSent = await streamSend(sid, [{ type: "control", request: { subtype: "set_mode", modeId: "plan" } }], meta1.launch_id);
    assert.equal(modeSent.consumed, true);

    // 3. Public pty_send with structured image attachment (reflects mode=plan and imgs=1)
    const sendImg = await sendAgentMessage(sid, "TURN_TWO_IMAGE", { images: [pngPath] });
    assert.equal(sendImg.schema, "aiterm.agent-dispatch.v1");
    assert.equal(sendImg.harness, "cursor-machine");
    const done2 = await observeAgentDone(sid, { timeout: 15, cursor: sendImg.event_cursor });
    assert.equal(done2.outcome, "done");
    const tx2 = await readAgentTranscript(sid);
    assert.match(tx2, /REPLY\[mode=plan,imgs=1\]:.*TURN_TWO_IMAGE/s);

    // 4. Pending session/request_permission + explicit cancel via stream_send
    const sendPerm = await sendAgentMessage(sid, "NEED_PERMISSION");
    let blockedRead = null;
    for (let i = 0; i < 30; i++) {
      const r = await streamRead(sid, { cursor: read1.cursor, wait_ms: 200 });
      if (r.state.state === "blocked" && r.state.pending.length > 0) { blockedRead = r; break; }
    }
    assert.ok(blockedRead, "seat must surface pending session/request_permission as blocked/tool_approval");
    assert.equal(blockedRead.state.reason, "tool_approval");
    assert.equal(blockedRead.state.pending[0].request_id, "perm-1");
    assert.equal(blockedRead.state.pending[0].subtype, "session/request_permission");

    await streamSend(sid, [{ type: "control", request: { subtype: "cancel" } }], meta1.launch_id);
    const doneCancel = await observeAgentDone(sid, { timeout: 15, cursor: sendPerm.event_cursor });
    assert.equal(doneCancel.outcome, "error");
    assert.equal(doneCancel.error_kind, "cancelled");

    // 5. Hibernate -> Resume: NEW launch_id, SAME vendor_session_id, session/load replay does not trigger live done
    const hib = await hibernateAgentSession(sid);
    assert.equal(hib.outcome, "hibernated");
    assert.equal(observeSession(sid).state, "hibernated");

    const sendResumed = await sendAgentMessage(sid, "TURN_THREE_AFTER_RESUME");
    assert.equal(sendResumed.schema, "aiterm.agent-dispatch.v1");
    const meta2 = loadAgentMetadata(sid);
    assert.notEqual(meta2.launch_id, meta1.launch_id, "resume must allocate a new Aiterm launch_id");
    assert.equal(meta2.vendor_session_id, meta1.vendor_session_id, "resume must keep the same vendor sessionId");

    const done3 = await observeAgentDone(sid, { timeout: 15, cursor: sendResumed.event_cursor });
    assert.equal(done3.outcome, "done");
    assert.equal(done3.vendor_session_id, meta1.vendor_session_id);
    const tx3 = await readAgentTranscript(sid);
    assert.match(tx3, /TURN_THREE_AFTER_RESUME/);

    // 6. Fail-closed session/load: delete vendor session from fake DB, hibernate, verify resume fails WITHOUT session/new
    const hib2 = await hibernateAgentSession(sid);
    assert.equal(hib2.outcome, "hibernated");
    const db = JSON.parse(fs.readFileSync(stateFile, "utf8"));
    delete db.sessions[meta2.vendor_session_id];
    fs.writeFileSync(stateFile, JSON.stringify(db));

    const logCountBefore = fs.readFileSync(logFile, "utf8").trim().split("\n").length;
    await assert.rejects(
      () => sendAgentMessage(sid, "MUST_NOT_FALLBACK_TO_NEW"),
      /AGENT_RESUME_FAILED/,
    );
    const newEvents = fs.readFileSync(logFile, "utf8").trim().split("\n").slice(logCountBefore).map(l => JSON.parse(l));
    assert.ok(newEvents.some(e => e.method === "session/load"), "resume must attempt session/load");
    assert.equal(newEvents.some(e => e.method === "session/new"), false, "failed session/load must NEVER fall back to session/new");
  } finally {
    try { closeSession(sid); } catch { /* already closed/hibernated */ }
    if (prevCursorBin === undefined) delete process.env.CURSOR_AGENT_BIN;
    else process.env.CURSOR_AGENT_BIN = prevCursorBin;
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* Windows handle release */ }
  }
});

test("cursor-machine public read-only stream enforcement stays in force on fresh and resumed launches", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aiterm-cursor-ro-"));
  const stateFile = path.join(dir, "cursor-db.json");
  const logFile = path.join(dir, "cursor-events.jsonl");
  const fakeBin = makeFakeCursorCli(dir, stateFile, logFile);

  const prevCursorBin = process.env.CURSOR_AGENT_BIN;
  process.env.CURSOR_AGENT_BIN = fakeBin;
  const sid = `cur-ro-${process.pid}-${Date.now().toString(36).slice(-4)}`;

  const waitControlResponse = async (reqId) => {
    for (let i = 0; i < 40; i++) {
      const r = await streamRead(sid, { max_lines: 400 });
      for (const raw of r.lines) {
        try {
          const parsed = JSON.parse(raw);
          if (parsed.aiterm === "control_response" && parsed.request_id === reqId) return parsed;
        } catch { /* ignore */ }
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    return null;
  };

  try {
    await openAgentWithInitialPrompt("cursor", {
      session_name: sid,
      cwd: dir,
      cursor_harness: "cursor-machine",
      write_scope: "read-only",
    });
    const meta1 = loadAgentMetadata(sid);

    // Fresh launch: set_mode and mode-changing set_config_option are refused via public stream boundary; non-mode config succeeds.
    await streamSend(sid, [
      { type: "control", request_id: "ro-f-mode", request: { subtype: "set_mode", modeId: "agent" } },
      { type: "control", request_id: "ro-f-cfg1", request: { subtype: "set_config_option", configId: "mode", value: "agent" } },
      { type: "control", request_id: "ro-f-cfg2", request: { subtype: "set_config_option", configId: "perm_mode", value: "agent" } },
      { type: "control", request_id: "ro-f-effort", request: { subtype: "set_config_option", configId: "effort", value: "high" } },
    ], meta1.launch_id);

    assert.equal((await waitControlResponse("ro-f-mode"))?.error?.code, "WRITE_SCOPE_READ_ONLY");
    assert.equal((await waitControlResponse("ro-f-cfg1"))?.error?.code, "WRITE_SCOPE_READ_ONLY");
    assert.equal((await waitControlResponse("ro-f-cfg2"))?.error?.code, "WRITE_SCOPE_READ_ONLY");
    assert.equal((await waitControlResponse("ro-f-effort"))?.ok, true);

    const turn1 = await sendAgentMessage(sid, "RO_FRESH_TURN");
    const done1 = await observeAgentDone(sid, { timeout: 15, cursor: turn1.event_cursor });
    assert.equal(done1.outcome, "done");
    assert.match(await readAgentTranscript(sid), /REPLY\[mode=ask,imgs=0\]:.*RO_FRESH_TURN/s);

    // Hibernate -> Resume: read-only stays enforced on the new launch too!
    const hib = await hibernateAgentSession(sid);
    assert.equal(hib.outcome, "hibernated");
    await openAgentWithInitialPrompt("cursor", {
      session_name: sid,
      cwd: dir,
      cursor_harness: "cursor-machine",
      require_existing_resume: true,
    });
    const meta2 = loadAgentMetadata(sid);
    assert.notEqual(meta2.launch_id, meta1.launch_id);
    assert.equal(meta2.vendor_session_id, meta1.vendor_session_id);

    await streamSend(sid, [
      { type: "control", request_id: "ro-r-mode", request: { subtype: "set_mode", modeId: "agent" } },
      { type: "control", request_id: "ro-r-cfg", request: { subtype: "set_config_option", configId: "mode", value: "agent" } },
    ], meta2.launch_id);
    assert.equal((await waitControlResponse("ro-r-mode"))?.error?.code, "WRITE_SCOPE_READ_ONLY");
    assert.equal((await waitControlResponse("ro-r-cfg"))?.error?.code, "WRITE_SCOPE_READ_ONLY");

    const turn2 = await sendAgentMessage(sid, "RO_RESUMED_TURN");
    const done2 = await observeAgentDone(sid, { timeout: 15, cursor: turn2.event_cursor });
    assert.equal(done2.outcome, "done");
    assert.match(await readAgentTranscript(sid), /REPLY\[mode=ask,imgs=0\]:.*RO_RESUMED_TURN/s);
  } finally {
    try { closeSession(sid); } catch { /* ignore */ }
    if (prevCursorBin === undefined) delete process.env.CURSOR_AGENT_BIN;
    else process.env.CURSOR_AGENT_BIN = prevCursorBin;
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* Windows handle release */ }
  }
});

test("cursor-machine startup settings rejection fails without prompt, and startup permission blocks launch until answered", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aiterm-cursor-start-"));
  const stateFile = path.join(dir, "cursor-db.json");
  const logFile = path.join(dir, "cursor-events.jsonl");
  const fakeBin = makeFakeCursorCli(dir, stateFile, logFile);

  const prevCursorBin = process.env.CURSOR_AGENT_BIN;
  const prevReject = process.env.FAKE_CURSOR_REJECT_MODE;
  const prevPerm = process.env.FAKE_CURSOR_STARTUP_PERM;
  process.env.CURSOR_AGENT_BIN = fakeBin;

  const sidReject = `cur-rej-${process.pid}-${Date.now().toString(36).slice(-4)}`;
  const sidPerm = `cur-prm-${process.pid}-${Date.now().toString(36).slice(-4)}`;

  try {
    // 1. Rejected initial_mode: no launch receipt, no first prompt sent, no leftover seat.
    process.env.FAKE_CURSOR_REJECT_MODE = "1";
    delete process.env.FAKE_CURSOR_STARTUP_PERM;
    await assert.rejects(
      () => openAgentWithInitialPrompt("cursor", {
        session_name: sidReject,
        cwd: dir,
        cursor_harness: "cursor-machine",
        write_scope: "read-only",
        prompt: "MUST_NOT_BE_SENT",
      }),
      /AGENT_MACHINE_UNAVAILABLE.*initial_mode: -32602 mode rejected/,
    );
    const rejEvents = fs.readFileSync(logFile, "utf8").trim().split("\n").map(l => JSON.parse(l));
    assert.equal(rejEvents.some(e => e.method === "session/prompt"), false, "no first prompt on rejected settings");
    assert.equal(observeSession(sidReject).exists, false, "failed seat must be cleaned up");

    // 2. Pending permission during startup settings: launch waits while blocked, stays visible/answerable via stream, then completes.
    delete process.env.FAKE_CURSOR_REJECT_MODE;
    process.env.FAKE_CURSOR_STARTUP_PERM = "1";
    let launchSettled = false;
    const launchPromise = openAgentWithInitialPrompt("cursor", {
      session_name: sidPerm,
      cwd: dir,
      cursor_harness: "cursor-machine",
      write_scope: "read-only",
      prompt: "AFTER_STARTUP_PERM",
    }).then(res => { launchSettled = true; return res; });

    let blockedMeta = null;
    for (let i = 0; i < 100; i++) {
      try {
        const sr = await streamRead(sidPerm, { max_lines: 100 });
        if (sr.state.state === "blocked" && sr.state.pending.some(p => p.request_id === "startup-perm-1")) {
          blockedMeta = loadAgentMetadata(sidPerm);
          break;
        }
      } catch { /* metadata/stream not yet created */ }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(blockedMeta, "startup permission request must be visible in streamRead while launch is still pending");
    assert.equal(launchSettled, false, "launch must NOT succeed while blocked before startup configuration finishes");

    await streamSend(sidPerm, [{
      type: "response",
      request_id: "startup-perm-1",
      result: { outcome: { outcome: "selected", optionId: "allow" } },
    }], blockedMeta.launch_id);

    const [openedSid, , cursor] = await launchPromise;
    assert.equal(openedSid, sidPerm);
    assert.equal(launchSettled, true);
    const done = await observeAgentDone(sidPerm, { timeout: 15, cursor: cursor ?? 0 });
    assert.equal(done.outcome, "done");
    assert.match(await readAgentTranscript(sidPerm), /REPLY\[mode=ask,imgs=0\]:.*AFTER_STARTUP_PERM/s);
  } finally {
    try { closeSession(sidReject); } catch { /* ignore */ }
    try { closeSession(sidPerm); } catch { /* ignore */ }
    if (prevCursorBin === undefined) delete process.env.CURSOR_AGENT_BIN;
    else process.env.CURSOR_AGENT_BIN = prevCursorBin;
    if (prevReject === undefined) delete process.env.FAKE_CURSOR_REJECT_MODE;
    else process.env.FAKE_CURSOR_REJECT_MODE = prevReject;
    if (prevPerm === undefined) delete process.env.FAKE_CURSOR_STARTUP_PERM;
    else process.env.FAKE_CURSOR_STARTUP_PERM = prevPerm;
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* Windows handle release */ }
  }
});

test("ACP transcript extraction binds to selected prompt_id across a concurrent second completion, and observeAcpDone is read-only", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aiterm-acp-corr-"));
  const sid = `cur-corr-${process.pid}-${Date.now().toString(36).slice(-4)}`;
  const launchId = "0123456789abcdef0123456789abcdef";
  const meta = {
    kind: "cursor",
    aiterm_session: sid,
    launch_id: launchId,
    event_file: agentEventPath(sid, launchId),
    created_at: new Date().toISOString(),
    cwd: dir,
    model: null,
    vendor_session_id: null,
    initial_prompt: "none",
    hook_route: "shared_cursor_home",
    completion_route: "cursor_transcript",
    node_platform: process.platform,
    cursor_home: dir,
    cursor_harness: "cursor-machine",
    agent_role: "subagent",
    parent_session_id: "host-root",
    delegation_depth: 1,
    lineage: `host-root>cursor:${sid}`,
    delegation_allowed: true,
  };
  try {
    writeAgentMetadata(meta);
    const streamFile = agentAcpMachineFilePath(sid, launchId, "stream");
    const stateFile = agentAcpMachineFilePath(sid, launchId, "state");
    fs.mkdirSync(path.dirname(streamFile), { recursive: true });
    fs.writeFileSync(stateFile, JSON.stringify({
      schema: "aiterm.acp-machine-state.v1",
      state: "idle",
      reason: null,
      pending: [],
      input_bytes_consumed: 0,
      session_id: "vendor-session-1",
      active_prompt_id: null,
      loading: false,
      ready: true,
      last_result: null,
      exited: false,
      at: new Date().toISOString(),
    }));
    const chunkLine = (text) => JSON.stringify({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: "vendor-session-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } },
    });
    const doneLine = (promptId) => JSON.stringify({
      aiterm: "prompt_completed",
      at: new Date().toISOString(),
      prompt_id: promptId,
      session_id: "vendor-session-1",
      stop_reason: "end_turn",
      error: null,
      is_error: false,
      transport_error: false,
    });
    fs.writeFileSync(streamFile, [
      JSON.stringify({ aiterm: "session_opened", mode: "new", session_id: "vendor-session-1" }),
      chunkLine("TURN_ONE_TEXT"),
      doneLine("prompt-1"),
    ].join("\n") + "\n");

    // 1. Select Turn 1 completion first, then simulate Turn 2 landing in the live stream BEFORE transcript extraction.
    const selected = latestAcpCompletion(meta);
    assert.equal(selected?.turn_id, "prompt-1");

    fs.appendFileSync(streamFile, [chunkLine("TURN_TWO_TEXT"), doneLine("prompt-2")].join("\n") + "\n");
    assert.equal(acpMachineTranscriptText(meta, selected.turn_id), "TURN_ONE_TEXT", "must extract Turn 1 text, never Turn 2");
    assert.equal(acpMachineTranscriptText(meta, "prompt-2"), "TURN_TWO_TEXT");
    assert.equal(acpMachineTranscriptText(meta, "missing-prompt"), null);

    // 2. observeAcpDone must be strictly read-only and never overwrite metadata modified after waiter startup.
    const staleSnapshot = { ...meta, model: null, vendor_session_id: null };
    const updatedOnDisk = { ...meta, model: "gpt-5.6-luna", vendor_session_id: "vendor-session-1" };
    writeAgentMetadata(updatedOnDisk);

    const obs = await observeAcpDone(staleSnapshot, 5, 0);
    assert.equal(obs.outcome, "done");
    assert.equal(obs.turn_id, "prompt-1");
    assert.equal(obs.vendor_session_id, "vendor-session-1");
    const afterWait = loadAgentMetadata(sid);
    assert.equal(afterWait.model, "gpt-5.6-luna", "observeAcpDone must not clobber newer metadata on disk");
    assert.equal(afterWait.vendor_session_id, "vendor-session-1");
  } finally {
    try { fs.rmSync(agentAcpMachineFilePath(sid, launchId, "stream"), { force: true }); } catch { /* ignore */ }
    try { fs.rmSync(agentAcpMachineFilePath(sid, launchId, "state"), { force: true }); } catch { /* ignore */ }
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* Windows handle release */ }
  }
});

test("cursor-machine auto_approve is saved, reaches the host, and follows the caller's choice on resume", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aiterm-cursor-approve-"));
  const bin = makeFakeCursorCli(dir, path.join(dir, "db.json"), path.join(dir, "events.jsonl"));
  const previous = process.env.CURSOR_AGENT_BIN;
  process.env.CURSOR_AGENT_BIN = bin;
  const sid = `cursor-approve-${process.pid}`;
  const open = extra => openAgentWithInitialPrompt("cursor", { session_name: sid, cwd: dir, cursor_harness: "cursor-machine", ...extra });
  const turn = async () => {
    const sent = await sendAgentMessage(sid, "TURN");
    assert.equal((await observeAgentDone(sid, { timeout: 15, cursor: sent.event_cursor })).outcome, "done");
  };
  const hostApproves = () => readAcpMachineState(loadAgentMetadata(sid)).current.auto_approve;
  try {
    await open({ auto_approve: true });
    assert.equal(loadAgentMetadata(sid).auto_approve, true);
    for (const [extra, expected] of [[{}, true], [{ auto_approve: false }, false], [{}, false]]) {
      await turn();
      assert.equal((await hibernateAgentSession(sid)).outcome, "hibernated");
      await open({ require_existing_resume: true, ...extra });
      await turn();
      assert.equal(loadAgentMetadata(sid).auto_approve === true, expected);
      assert.equal(hostApproves(), expected);
    }
  } finally {
    try { closeSession(sid); } catch { /* already closed */ }
    if (previous === undefined) delete process.env.CURSOR_AGENT_BIN;
    else process.env.CURSOR_AGENT_BIN = previous;
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* Windows handle release */ }
  }
});
