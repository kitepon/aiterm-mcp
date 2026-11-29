import "./seat-env.mjs";
import assert from "node:assert/strict";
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
import { grokMachineLaunchArgv, grokMachineResumeArgv } from "../dist/harnesses/grok-machine.js";
import { machineSeatDriver } from "../dist/machine-seat.js";

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

function makeFakeGrokCli(dir, stateFile, logFile) {
  const scriptPath = path.join(dir, process.platform === "win32" ? "fake-grok.cmd" : "fake-grok.mjs");
  const body = `#!/usr/bin/env node
import * as fs from "node:fs";
import * as readline from "node:readline";
import { randomUUID } from "node:crypto";

const stateFile = ${JSON.stringify(stateFile)};
const logFile = ${JSON.stringify(logFile)};
const args = process.argv.slice(2);
if (args[0] !== "agent" || args[1] !== "stdio") {
  process.stderr.write("unexpected args: " + JSON.stringify(args) + "\\n");
  process.exit(2);
}

const loadDb = () => { try { return JSON.parse(fs.readFileSync(stateFile, "utf8")); } catch { return { sessions: {} }; } };
const saveDb = (db) => fs.writeFileSync(stateFile, JSON.stringify(db));
const logEvent = (ev) => fs.appendFileSync(logFile, JSON.stringify(ev) + "\\n");
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");

let activeSessionId = null;
let currentModel = "grok-4.6";
let currentEffort = "high";

const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (raw) => {
  if (!raw.trim()) return;
  const msg = JSON.parse(raw);
  logEvent({ method: msg.method ?? null, id: msg.id ?? null, params: msg.params ?? null });

  if (msg.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true, promptCapabilities: { image: true } },
        authMethods: [{ id: "cached_token", name: "Cached Token" }],
      },
    });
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
        configOptions: [
          { id: "model", currentValue: currentModel, options: [{ value: "grok-4.6" }, { value: "grok-4.7" }] },
          { id: "reasoning_effort", currentValue: currentEffort, options: [{ value: "low" }, { value: "medium" }, { value: "high" }, { value: "xhigh" }] },
        ],
      },
    });
    return;
  }
  if (msg.method === "session/load") {
    const sid = msg.params?.sessionId;
    const db = loadDb();
    if (!sid || !db.sessions[sid]) {
      send({ jsonrpc: "2.0", id: msg.id, error: { code: -32603, message: "Path not found.", data: { code: "FS_NOT_FOUND" } } });
      return;
    }
    activeSessionId = sid;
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
        configOptions: [
          { id: "model", currentValue: currentModel },
          { id: "reasoning_effort", currentValue: currentEffort },
        ],
      },
    });
    return;
  }
  if (msg.method === "session/set_config_option") {
    if (msg.params?.configId === "model") currentModel = String(msg.params.value);
    if (msg.params?.configId === "reasoning_effort") currentEffort = String(msg.params.value);
    send({ jsonrpc: "2.0", id: msg.id, result: {} });
    return;
  }
  if (msg.method === "session/prompt") {
    const prompt = msg.params?.prompt ?? [];
    const textPart = prompt.filter(b => b.type === "text").map(b => b.text).join(" ");
    const imgCount = prompt.filter(b => b.type === "image" && typeof b.data === "string" && b.mimeType === "image/png").length;
    const reply = \`GROK[model=\${currentModel},effort=\${currentEffort},imgs=\${imgCount}]: \${textPart.trim().slice(-40)}\`;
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
  }
});
`;
  if (process.platform === "win32") {
    const mjsPath = path.join(dir, "fake-grok.mjs");
    fs.writeFileSync(mjsPath, body, { mode: 0o755 });
    fs.writeFileSync(scriptPath, `@echo off\r\n"${process.execPath}" "${mjsPath}" %*\r\n`);
  } else {
    fs.writeFileSync(scriptPath, body, { mode: 0o755 });
  }
  return scriptPath;
}

test("grok-machine driver argv sets model/reasoning_effort via ACP config and guards resume without session ID", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aiterm-grok-unit-"));
  try {
    const meta = {
      kind: "grok",
      aiterm_session: "grk-unit-1",
      launch_id: "0123456789abcdef0123456789abcdef",
      event_file: path.join(dir, "event.jsonl"),
      created_at: new Date().toISOString(),
      cwd: dir,
      vendor_session_id: null,
      initial_prompt: "none",
      hook_route: "shared_grok_home",
      completion_route: "grok_transcript",
      node_platform: process.platform,
      grok_home: dir,
      grok_auth_path: null,
      grok_harness: "grok-machine",
    };

    const driver = machineSeatDriver(meta);
    assert.equal(driver?.harness, "grok-machine");
    assert.equal(driver?.vendor, "grok");
    assert.equal(driver?.protocol, "acp");

    const launchArgv = grokMachineLaunchArgv("/usr/bin/grok", "grok-4.7", "xhigh", null, meta);
    assert.equal(launchArgv[launchArgv.indexOf("--initial-model") + 1], "grok-4.7");
    assert.equal(launchArgv[launchArgv.indexOf("--initial-config") + 1], "reasoning_effort=xhigh");
    assert.ok(launchArgv.includes("agent") && launchArgv.includes("stdio"));

    assert.throws(
      () => grokMachineResumeArgv("/usr/bin/grok", "grok-4.7", "xhigh", meta),
      /AGENT_RESUME_UNSUPPORTED/,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("grok-machine public launch, config option, image send, hibernate/resume, and fail-closed session/load", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aiterm-grok-e2e-"));
  const stateFile = path.join(dir, "grok-db.json");
  const logFile = path.join(dir, "grok-events.jsonl");
  const fakeBin = makeFakeGrokCli(dir, stateFile, logFile);
  const pngPath = path.join(dir, "shot.png");
  fs.writeFileSync(pngPath, TINY_PNG);

  const prevGrokBin = process.env.GROK_BIN;
  process.env.GROK_BIN = fakeBin;
  const grokHome = path.join(process.env.HOME, ".grok");
  fs.mkdirSync(grokHome, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(grokHome, "auth.json"), JSON.stringify({ access_token: "test-token" }), { mode: 0o600 });
  const sid = `grk-m-${process.pid}-${Date.now().toString(36).slice(-4)}`;

  try {
    const [openedSid, , cursor1] = await openAgentWithInitialPrompt("grok", {
      session_name: sid,
      cwd: dir,
      grok_harness: "grok-machine",
      model: "grok-4.7",
      reasoning_effort: "xhigh",
      prompt: "GROK_T1",
    });
    assert.equal(openedSid, sid);
    const meta1 = loadAgentMetadata(sid);
    assert.equal(meta1.grok_harness, "grok-machine");
    assert.ok(meta1.vendor_session_id, "vendor_session_id must be bound from grok session/new");

    const done1 = await observeAgentDone(sid, { timeout: 15, cursor: cursor1 ?? 0 });
    assert.equal(done1.outcome, "done");
    assert.equal(done1.harness, "grok-machine");
    assert.equal(done1.vendor, "grok");
    const tx1 = await readAgentTranscript(sid);
    assert.match(tx1, /GROK\[model=grok-4\.7,effort=xhigh,imgs=0\]:.*GROK_T1/s);

    const sr = await streamRead(sid, { max_lines: 200 });
    assert.equal(sr.vendor, "grok");
    assert.equal(sr.harness, "grok-machine");

    await assert.rejects(
      () => streamSend(sid, [{ type: "control", request: { subtype: "set_config_option", configId: "reasoning_effort", value: "medium" } }], "ffffffffffffffffffffffffffffffff"),
      StreamLaunchMismatchError,
    );
    const cfgRes = await streamSend(sid, [{ type: "control", request: { subtype: "set_config_option", configId: "reasoning_effort", value: "medium" } }], meta1.launch_id);
    assert.equal(cfgRes.consumed, true);

    const sendImg = await sendAgentMessage(sid, "GROK_T2_IMG", { images: [pngPath] });
    const done2 = await observeAgentDone(sid, { timeout: 15, cursor: sendImg.event_cursor });
    assert.equal(done2.outcome, "done");
    const tx2 = await readAgentTranscript(sid);
    assert.match(tx2, /GROK\[model=grok-4\.7,effort=medium,imgs=1\]:.*GROK_T2_IMG/s);

    // Hibernate -> Resume: new launch_id, same vendor_session_id
    const hib = await hibernateAgentSession(sid);
    assert.equal(hib.outcome, "hibernated");
    assert.equal(observeSession(sid).state, "hibernated");

    const sendResumed = await sendAgentMessage(sid, "GROK_T3_RESUMED");
    const meta2 = loadAgentMetadata(sid);
    assert.notEqual(meta2.launch_id, meta1.launch_id);
    assert.equal(meta2.vendor_session_id, meta1.vendor_session_id);
    const done3 = await observeAgentDone(sid, { timeout: 15, cursor: sendResumed.event_cursor });
    assert.equal(done3.outcome, "done");
    const tx3 = await readAgentTranscript(sid);
    assert.match(tx3, /GROK_T3_RESUMED/);

    // Fail-closed session/load
    const hib2 = await hibernateAgentSession(sid);
    assert.equal(hib2.outcome, "hibernated");
    const db = JSON.parse(fs.readFileSync(stateFile, "utf8"));
    delete db.sessions[meta2.vendor_session_id];
    fs.writeFileSync(stateFile, JSON.stringify(db));

    const countBefore = fs.readFileSync(logFile, "utf8").trim().split("\n").length;
    await assert.rejects(() => sendAgentMessage(sid, "MUST_NOT_FALLBACK"), /AGENT_RESUME_FAILED/);
    const after = fs.readFileSync(logFile, "utf8").trim().split("\n").slice(countBefore).map(l => JSON.parse(l));
    assert.ok(after.some(e => e.method === "session/load"));
    assert.equal(after.some(e => e.method === "session/new"), false);
  } finally {
    try { closeSession(sid); } catch { /* already closed */ }
    if (prevGrokBin === undefined) delete process.env.GROK_BIN;
    else process.env.GROK_BIN = prevGrokBin;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
