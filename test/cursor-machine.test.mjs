import "./seat-env.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";

import { loadAgentMetadata } from "../dist/agent-metadata-reader.js";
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
import { buildAcpMachineUserContent } from "../dist/harnesses/acp-seat.js";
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
let waitingPermission = null;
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
        configOptions: [{ id: "mode", currentValue: activeMode }, { id: "model", currentValue: activeModel }],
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
        configOptions: [{ id: "mode", currentValue: activeMode }, { id: "model", currentValue: activeModel }],
      },
    });
    return;
  }
  if (msg.method === "session/set_mode") {
    activeMode = msg.params.modeId;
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

    if (process.platform !== "win32") {
      const fifo = path.join(dir, "pipe.png");
      execFileSync("mkfifo", [fifo]);
      assert.throws(() => buildAcpMachineUserContent("fifo", [fifo]), /通常ファイル/);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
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
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
