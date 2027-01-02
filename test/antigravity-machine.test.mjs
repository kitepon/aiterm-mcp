import "./seat-env.mjs";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import { readAgentLifecycle, readAgentResumeAttempt } from "../dist/agent-lifecycle.js";
import { tmuxCommand } from "../dist/tmux-runtime.js";
import { loadAgentMetadata } from "../dist/agent-metadata-reader.js";
import {
  closeSession,
  hibernateAgentSession,
  interruptSessionNow,
  pauseAgentGoalForStop,
  observeAgentDone,
  observeSession,
  openAgentWithInitialPrompt,
  readAgentTranscript,
  sendAgentMessage,
  streamRead,
  streamSend,
} from "../dist/core.js";
import { StreamLaunchMismatchError } from "../dist/errors.js";
import { machineSeatDriver } from "../dist/machine-seat.js";

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

function makeFakeAntigravityCli(dir, stateFile, logFile) {
  const scriptPath = path.join(dir, process.platform === "win32" ? "fake-agy.cmd" : "fake-agy.mjs");
  const body = `#!/usr/bin/env node
import * as fs from "node:fs";
import * as readline from "node:readline";
import { randomUUID } from "node:crypto";

const stateFile = ${JSON.stringify(stateFile)};
const logFile = ${JSON.stringify(logFile)};
const args = process.argv.slice(2);
if (args[0] !== "acp") {
  process.stderr.write("unexpected args: " + JSON.stringify(args) + "\\n");
  process.exit(2);
}

const loadDb = () => { try { return JSON.parse(fs.readFileSync(stateFile, "utf8")); } catch { return { sessions: {} }; } };
const saveDb = (db) => fs.writeFileSync(stateFile, JSON.stringify(db));
const logEvent = (ev) => fs.appendFileSync(logFile, JSON.stringify(ev) + "\\n");
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");

logEvent({ childArgv: args });

let activeSessionId = null;
let currentMode = "default";
let currentModel = "gemini-3.5-pro";
let currentThought = "medium";
let authenticated = false;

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
        agentCapabilities: { loadSession: true, promptCapabilities: { image: true }, sessionCapabilities: { list: {} } },
        authMethods: [{ id: "oauth-personal", name: "Log in with Google" }],
      },
    });
    return;
  }
  if (msg.method === "authenticate") {
    if (msg.params?.methodId === "oauth-personal") {
      authenticated = true;
      send({ jsonrpc: "2.0", id: msg.id, result: {} });
    } else {
      send({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "unsupported auth" } });
    }
    return;
  }
  if (msg.method === "session/list") {
    const db = loadDb();
    // Simulate ACP cursor pagination: page 1 returns a decoy session + nextCursor, page 2 returns actual sessions.
    if (!msg.params?.cursor) {
      send({ jsonrpc: "2.0", id: msg.id, result: { sessions: [{ sessionId: "decoy-page-1", cwd: msg.params?.cwd ?? "" }], nextCursor: "page-2" } });
      return;
    }
    const sessions = Object.keys(db.sessions).map(sessionId => ({ sessionId, cwd: db.sessions[sessionId].cwd }));
    send({ jsonrpc: "2.0", id: msg.id, result: { sessions } });
    return;
  }
  if (msg.method === "session/new") {
    const sid = randomUUID();
    activeSessionId = sid;
    const db = loadDb();
    db.sessions[sid] = { cwd: msg.params?.cwd ?? "", history: [] };
    saveDb(db);
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        sessionId: sid,
        modes: { currentModeId: currentMode, availableModes: [{ id: "default" }, { id: "accept-edits" }, { id: "auto" }, { id: "plan" }] },
        configOptions: [
          { id: "model", currentValue: currentModel },
          { id: "thought_level", currentValue: currentThought },
          { id: "mode", currentValue: currentMode },
        ],
      },
    });
    return;
  }
  if (msg.method === "session/load") {
    // Reproduce real agy 1.5.8 behavior: session/load succeeds even for unknown IDs!
    // Fail-closed protection MUST come from acp-machine-host --verify-load-list checking session/list first.
    const sid = msg.params?.sessionId;
    activeSessionId = sid;
    const db = loadDb();
    for (const oldText of (db.sessions[sid]?.history ?? [])) {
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
        modes: { currentModeId: currentMode },
        configOptions: [
          { id: "model", currentValue: currentModel },
          { id: "thought_level", currentValue: currentThought },
          { id: "mode", currentValue: currentMode },
        ],
      },
    });
    return;
  }
  if (msg.method === "session/set_mode") {
    currentMode = String(msg.params?.modeId ?? currentMode);
    send({ jsonrpc: "2.0", id: msg.id, result: {} });
    return;
  }
  if (msg.method === "session/set_config_option") {
    if (msg.params?.configId === "model") currentModel = String(msg.params.value);
    if (msg.params?.configId === "thought_level") currentThought = String(msg.params.value);
    if (msg.params?.configId === "mode") currentMode = String(msg.params.value);
    send({ jsonrpc: "2.0", id: msg.id, result: {} });
    return;
  }
  if (msg.method === "session/prompt") {
    const prompt = msg.params?.prompt ?? [];
    const textPart = prompt.filter(b => b.type === "text").map(b => b.text).join(" ");
    const imgCount = prompt.filter(b => b.type === "image" && typeof b.data === "string" && b.mimeType === "image/png").length;
    const reply = \`AGY[auth=\${authenticated},mode=\${currentMode},model=\${currentModel},thought=\${currentThought},imgs=\${imgCount}]: \${textPart.trim().slice(-40)}\`;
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
    const mjsPath = path.join(dir, "fake-agy.mjs");
    fs.writeFileSync(mjsPath, body, { mode: 0o755 });
    fs.writeFileSync(scriptPath, `@echo off\r\n"${process.execPath}" "${mjsPath}" %*\r\n`);
  } else {
    fs.writeFileSync(scriptPath, body, { mode: 0o755 });
  }
  return scriptPath;
}

test("antigravity-machine driver argv wires oauth-personal, thought_level, sandbox/plan read-only, and verify-load-list", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aiterm-agy-unit-"));
  try {
    const meta = {
      kind: "antigravity",
      aiterm_session: "agy-unit-1",
      launch_id: "0123456789abcdef0123456789abcdef",
      event_file: path.join(dir, "event.jsonl"),
      created_at: new Date().toISOString(),
      cwd: dir,
      vendor_session_id: null,
      initial_prompt: "none",
      hook_route: "shared_antigravity_home",
      completion_route: "antigravity_transcript",
      node_platform: process.platform,
      write_scope: "read-only",
      antigravity_harness: "antigravity-machine",
    };

    const driver = machineSeatDriver(meta);
    assert.equal(driver?.harness, "antigravity-machine");
    assert.equal(driver?.vendor, "antigravity");
    assert.equal(driver?.protocol, "acp");

    const launchArgv = driver.launchArgv("/usr/bin/agy", "gemini-3.5-pro", "high", null, meta);
    assert.equal(launchArgv[launchArgv.indexOf("--auth-method") + 1], "oauth-personal");
    assert.equal(launchArgv[launchArgv.indexOf("--initial-mode") + 1], "plan");
    assert.equal(launchArgv[launchArgv.indexOf("--initial-model") + 1], "gemini-3.5-pro");
    assert.equal(launchArgv[launchArgv.indexOf("--initial-config") + 1], "thought_level=high");
    assert.ok(launchArgv.includes("acp"));
    assert.ok(launchArgv.includes("--sandbox"));

    assert.throws(
      () => driver.resumeArgv("/usr/bin/agy", "gemini-3.5-pro", "high", meta),
      /AGENT_RESUME_UNSUPPORTED/,
    );

    const resumeMeta = { ...meta, vendor_session_id: "saved-session-uuid" };
    const resumeArgv = driver.resumeArgv("/usr/bin/agy", "gemini-3.5-pro", "high", resumeMeta);
    assert.equal(resumeArgv[resumeArgv.indexOf("--session") + 1], "saved-session-uuid");
    assert.ok(resumeArgv.includes("--verify-load-list"));
    assert.ok(launchArgv.includes("--steer-call"));
    assert.ok(resumeArgv.includes("--steer-call"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("antigravity-machine public launch, thought_level, image send, hibernate/resume, and fail-closed session/list verification", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aiterm-agy-e2e-"));
  const stateFile = path.join(dir, "agy-db.json");
  const logFile = path.join(dir, "agy-events.jsonl");
  const fakeBin = makeFakeAntigravityCli(dir, stateFile, logFile);
  const pngPath = path.join(dir, "shot.png");
  fs.writeFileSync(pngPath, TINY_PNG);

  const prevBin = process.env.ANTIGRAVITY_BIN;
  process.env.ANTIGRAVITY_BIN = fakeBin;
  const sid = `agy-m-${process.pid}-${Date.now().toString(36).slice(-4)}`;

  try {
    const [openedSid, , cursor1] = await openAgentWithInitialPrompt("antigravity", {
      session_name: sid,
      cwd: dir,
      harness: "antigravity-machine",
      model: "gemini-3.5-pro",
      reasoning_effort: "high",
      mcp_config: { mcpServers: { fixture: { url: "http://127.0.0.1:19876/mcp",
        headers: { "X-Launch": "${AITERM_AGENT_LAUNCH_ID}" } } } },
      prompt: "AGY_T1",
    });
    assert.equal(openedSid, sid);
    const meta1 = loadAgentMetadata(sid);
    assert.equal(meta1.antigravity_harness, "antigravity-machine");
    assert.ok(meta1.vendor_session_id, "vendor_session_id must be bound from agy session/new");
    const callerLaunch = meta => JSON.parse(fs.readFileSync(path.join(meta.antigravity_caller_mcp_dir,
      ".agents", "mcp_config.json"), "utf8")).mcpServers.fixture.headers["X-Launch"];
    assert.equal(callerLaunch(meta1), meta1.launch_id);

    const done1 = await observeAgentDone(sid, { timeout: 15, cursor: cursor1 ?? 0 });
    assert.equal(done1.outcome, "done");
    assert.equal(done1.harness, "antigravity-machine");
    assert.equal(done1.vendor, "antigravity");
    const tx1 = await readAgentTranscript(sid);
    assert.match(tx1, /AGY\[auth=true,mode=default,model=gemini-3\.5-pro,thought=high,imgs=0\]:.*AGY_T1/s);

    const sr = await streamRead(sid, { max_lines: 200 });
    assert.equal(sr.vendor, "antigravity");
    assert.equal(sr.harness, "antigravity-machine");

    await assert.rejects(
      () => streamSend(sid, [{ type: "control", request: { subtype: "set_mode", modeId: "plan" } }], "ffffffffffffffffffffffffffffffff"),
      StreamLaunchMismatchError,
    );
    const modeRes = await streamSend(sid, [{ type: "control", request: { subtype: "set_mode", modeId: "plan" } }], meta1.launch_id);
    assert.equal(modeRes.consumed, true);

    const sendImg = await sendAgentMessage(sid, "AGY_T2_IMG", { images: [pngPath] });
    const done2 = await observeAgentDone(sid, { timeout: 15, cursor: sendImg.event_cursor });
    assert.equal(done2.outcome, "done");
    const tx2 = await readAgentTranscript(sid);
    assert.match(tx2, /AGY\[auth=true,mode=plan,model=gemini-3\.5-pro,thought=high,imgs=1\]:.*AGY_T2_IMG/s);

    // Hibernate -> Resume: new launch_id, same vendor_session_id
    const hib = await hibernateAgentSession(sid);
    assert.equal(hib.outcome, "hibernated");
    assert.equal(observeSession(sid).state, "hibernated");

    const sendResumed = await sendAgentMessage(sid, "AGY_T3_RESUMED");
    const meta2 = loadAgentMetadata(sid);
    assert.notEqual(meta2.launch_id, meta1.launch_id);
    assert.equal(callerLaunch(meta2), meta2.launch_id);
    assert.equal(meta2.vendor_session_id, meta1.vendor_session_id);
    const done3 = await observeAgentDone(sid, { timeout: 15, cursor: sendResumed.event_cursor });
    assert.equal(done3.outcome, "done");
    const tx3 = await readAgentTranscript(sid);
    assert.match(tx3, /AGY_T3_RESUMED/);

    // agent_stop during a resume: idle, the unwritten send is refused, the resume still finishes.
    assert.equal((await hibernateAgentSession(sid)).outcome, "hibernated");
    const asleep = loadAgentMetadata(sid);
    const stoppedSend = assert.rejects(sendAgentMessage(sid, "AGY_STOPPED"), error => /^AGENT_SEND_STOPPED:/.test(error.message) && error.sendEffect === "not_started");
    for (let i = 0; i < 1000 && readAgentResumeAttempt(asleep)?.state !== "resuming"; i++) await new Promise(done => setTimeout(done, 5));
    assert.equal(readAgentResumeAttempt(asleep)?.state, "resuming");
    assert.deepEqual(await pauseAgentGoalForStop({ session_id: sid, launch_id: asleep.launch_id }), { status: "already_inactive" });
    assert.equal(interruptSessionNow(sid, asleep.launch_id).outcome, "idle");
    await stoppedSend;
    for (let i = 0; i < 400 && readAgentResumeAttempt(asleep)?.state !== "ready"; i++) await new Promise(done => setTimeout(done, 50));
    assert.equal(readAgentResumeAttempt(asleep)?.state, "ready");
    const woken = loadAgentMetadata(sid);
    const inputFile = machineSeatDriver(woken).filePath(sid, woken.launch_id, "input");
    assert.doesNotMatch(fs.readFileSync(inputFile, "utf8"), /AGY_STOPPED/);
    // Right after the resume is saved as ready, the launch the caller saw still names this seat.
    assert.equal(interruptSessionNow(sid, asleep.launch_id).outcome, "idle");
    const after = await sendAgentMessage(sid, "AGY_T4_AFTER_STOP");
    assert.equal(after.schema, "aiterm.agent-dispatch.v1");
    assert.equal((await observeAgentDone(sid, { timeout: 15, cursor: after.event_cursor })).outcome, "done");

    // Fail-closed resume: even though fake agy's session/load silently succeeds for missing IDs,
    // --verify-load-list checks session/list first and MUST fail closed without calling session/new!
    const hib2 = await hibernateAgentSession(sid);
    assert.equal(hib2.outcome, "hibernated");
    fs.writeFileSync(stateFile, JSON.stringify({ sessions: {} }));

    const logCountBefore = fs.readFileSync(logFile, "utf8").trim().split("\n").length;
    await assert.rejects(
      () => openAgentWithInitialPrompt("antigravity", {
        session_name: sid,
        cwd: dir,
        harness: "antigravity-machine",
        require_existing_resume: true,
      }),
      /AGENT_RESUME|session_list_verify|not found|failed/i,
    );
    const logAfter = fs.readFileSync(logFile, "utf8").trim().split("\n").slice(logCountBefore).map(l => JSON.parse(l));
    const listCalls = logAfter.filter(e => e.method === "session/list");
    assert.equal(listCalls.length, 2, "expected paginated session/list to consume both pages before failing closed");
    assert.equal(listCalls[1].params?.cursor, "page-2");
    assert.ok(!logAfter.some(e => e.method === "session/load"), "session/load must not be called when session/list reports absent");
    assert.ok(!logAfter.some(e => e.method === "session/new"), "fail-closed resume must never fall back to session/new");
  } finally {
    try { closeSession(sid, true); } catch { /* ignore */ }
    if (prevBin === undefined) delete process.env.ANTIGRAVITY_BIN;
    else process.env.ANTIGRAVITY_BIN = prevBin;
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* ignore */ }
  }
});

test("Public Antigravity launch preserves Turbo and replaces caller MCP on the same saved conversation", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aiterm-agy-resume-"));
  const logFile = path.join(dir, "vendor-events.jsonl");
  const bin = makeFakeAntigravityCli(dir, path.join(dir, "vendor-state.json"), logFile);
  const sid = `agy-resume-${process.pid}`;
  const client = new Client({ name: "agy-resume-test", version: "1" });
  const launch = args => client.callTool({
    name: "agent_launch", arguments: { harness: "antigravity-machine", cwd: dir, session_name: sid, ...args },
  });
  const childArgv = () => fs.readFileSync(logFile, "utf8").trim().split("\n").map(JSON.parse).filter(row => row.childArgv).at(-1).childArgv;
  const callerServers = meta => JSON.parse(fs.readFileSync(path.join(meta.antigravity_caller_mcp_dir, ".agents", "mcp_config.json"), "utf8")).mcpServers;
  const turbo = "--dangerously-skip-permissions";
  try {
    await client.connect(new StdioClientTransport({
      command: process.execPath, args: [path.resolve("dist/index.js")],
      env: { ...process.env, ANTIGRAVITY_BIN: bin, AITERM_MCP_HEADER_0: "fixture-only" }, stderr: "pipe",
    }));
    const refused = await launch({ auto_approve: true, write_scope: "read-only" });
    assert.ok(refused.isError);
    assert.equal(fs.existsSync(logFile), false);
    const fresh = await launch({ auto_approve: true });
    assert.ok(!fresh.isError, JSON.stringify(fresh));
    assert.equal(fresh.structuredContent.auto_approve, true);
    assert.ok(childArgv().includes(turbo));
    const original = loadAgentMetadata(sid);
    assert.equal(original.antigravity_caller_mcp_dir, undefined);
    async function resume(args, expectedTurbo) {
      const turn = await sendAgentMessage(sid, "SAVE_CONVERSATION");
      assert.equal((await observeAgentDone(sid, { timeout: 15, cursor: turn.event_cursor })).outcome, "done");
      assert.equal((await hibernateAgentSession(sid)).outcome, "hibernated");
      const reply = await launch({ require_existing_resume: true, ...args });
      assert.ok(!reply.isError, JSON.stringify(reply));
      assert.equal(reply.structuredContent.auto_approve, expectedTurbo);
      assert.equal(childArgv().includes(turbo), expectedTurbo);
      const meta = loadAgentMetadata(sid);
      assert.notEqual(meta.launch_id, original.launch_id);
      assert.equal(meta.vendor_session_id, original.vendor_session_id);
      return meta;
    }
    const added = await resume({ env_vars: ["AITERM_MCP_HEADER_0"], mcp_config: { mcpServers: {
      fixture: { url: "http://127.0.0.1:19877/mcp", headers: { "X-Launch": "${AITERM_AGENT_LAUNCH_ID}", "X-Fixture": "${AITERM_MCP_HEADER_0}" } },
    } } }, true);
    assert.ok(childArgv().includes(added.antigravity_caller_mcp_dir));
    assert.equal(callerServers(added).fixture.headers["X-Launch"], added.launch_id);
    assert.equal(callerServers(added).fixture.headers["X-Fixture"], "fixture-only");
    const retained = await resume({ auto_approve: false }, false);
    assert.equal(callerServers(retained).fixture.headers["X-Launch"], retained.launch_id);
    const cleared = await resume({ env_vars: [], mcp_config: { mcpServers: {} } }, false);
    assert.deepEqual(callerServers(cleared), {});
    const events = fs.readFileSync(logFile, "utf8").trim().split("\n").map(JSON.parse);
    assert.equal(events.filter(row => row.method === "session/new").length, 1);
    assert.ok(events.filter(row => row.method === "session/load").every(row => row.params.sessionId === original.vendor_session_id));
  } finally {
    try { closeSession(sid, true); } finally {
      await client.close();
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  }
});


test("Public Antigravity recovery after native loss loads the same vendor conversation and sends once", async t => {
  for (const strict of [true, false]) await t.test(strict ? "strict launch then send" : "ordinary send", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aiterm-agy-lost-native-"));
    const logFile = path.join(dir, "vendor-events.jsonl");
    const bin = makeFakeAntigravityCli(dir, path.join(dir, "vendor-state.json"), logFile);
    const session = `agy-lost-native-${process.pid}-${strict ? "strict" : "send"}`;
    const client = new Client({ name: "agy-lost-native-test", version: "1" });
    const call = (name, args) => client.callTool({ name, arguments: args });
    const launch = args => call("agent_launch", { harness: "antigravity-machine", session_name: session, cwd: dir, ...args });
    const send = text => call("pty_send", { session_id: session, require_agent: true, text });
    const calls = () => fs.readFileSync(logFile, "utf8").trim().split("\n").map(JSON.parse);
    try {
      await client.connect(new StdioClientTransport({
        command: process.execPath, args: [path.resolve("dist/index.js")],
        env: { ...process.env, ANTIGRAVITY_BIN: bin }, stderr: "pipe",
      }));
      const fresh = await launch({ model: "gemini-3.5-pro", reasoning_effort: "high", prompt: "BEFORE-NATIVE-LOSS" });
      assert.ok(!fresh.isError, JSON.stringify(fresh));
      const original = loadAgentMetadata(session);
      assert.ok(original.vendor_session_id);
      assert.equal((await observeAgentDone(session, { timeout: 15, cursor: 0 })).outcome, "done");
      assert.equal(readAgentLifecycle(original), null);
      const removed = tmuxCommand(false, "kill-session", "-t", session);
      assert.equal(removed.code, 0, removed.stderr);
      assert.equal(observeSession(session).state, "missing");
      assert.equal(readAgentLifecycle(original), null);

      if (strict) {
        const wrongHarness = await launch({ harness: "antigravity-cli", require_existing_resume: true });
        assert.equal(wrongHarness._meta?.["aiterm/resume_unavailable"]?.effect, "not_started");
        assert.equal(readAgentLifecycle(original), null);
        const resumed = await launch({ require_existing_resume: true });
        assert.ok(!resumed.isError, JSON.stringify(resumed));
        assert.equal(resumed.structuredContent.startup.status, "ready");
        assert.equal(resumed.structuredContent.initial_prompt.status, "not_requested");
        assert.equal(calls().filter(row => row.method === "session/prompt").length, 1);
      }

      const submission = await send("AFTER-NATIVE-LOSS");
      assert.ok(!submission.isError, JSON.stringify(submission));
      const next = loadAgentMetadata(session);
      assert.notEqual(next.launch_id, original.launch_id);
      assert.equal(next.vendor_session_id, original.vendor_session_id);
      assert.equal((await observeAgentDone(session, { timeout: 15, cursor: 0 })).outcome, "done");
      const events = calls();
      assert.equal(events.filter(row => row.method === "session/new").length, 1);
      assert.deepEqual(events.filter(row => row.method === "session/load").map(row => row.params.sessionId), [original.vendor_session_id]);
      assert.deepEqual(events.filter(row => row.method === "session/prompt").map(row => row.params.prompt[0].text),
        ["BEFORE-NATIVE-LOSS", "AFTER-NATIVE-LOSS"]);
    } finally {
      await client.close();
      try { closeSession(session, true); } catch { /* native may be gone */ }
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });
});
