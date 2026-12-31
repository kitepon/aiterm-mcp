import "./seat-env.mjs";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";
import { readAcpMachineState } from "../dist/acp-machine-stream.js";

import { loadAgentMetadata } from "../dist/agent-metadata-reader.js";
import { agentAcpMachineFilePath } from "../dist/acp-machine-stream.js";
import { resolveAcpMcpServers } from "../dist/acp-machine-host.js";
import { agentMetadataPath } from "../dist/agent-shared.js";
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
import { grokAcpCallerMcpServers, grokHomeConfigMcpServers, grokMachineLaunchArgv, grokMachineResumeArgv } from "../dist/harnesses/grok-machine.js";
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
    if (textPart.includes("GROK_QUOTA")) {
      send({ jsonrpc: "2.0", id: msg.id, error: { code: -32003, message: "Rate limited", data: "API error (status 429 Too Many Requests): subscription:free-usage-exhausted: quota" } });
      return;
    }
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
    // write_scope is explicitly refused on grok-machine (grok 1.0.92 grok agent stdio does not enforce read-only).
    assert.throws(
      () => grokMachineLaunchArgv("/usr/bin/grok", "grok-4.7", "xhigh", null, { ...meta, write_scope: "read-only" }),
      /write_scope/,
    );
    // Configured caller MCP file that is missing or corrupted fails closed (never silently returns null).
    assert.throws(
      () => grokAcpCallerMcpServers({ grok_caller_mcp_file: path.join(dir, "missing.md") }),
      /AGENT_CALLER_MCP_INVALID/,
    );
    const badFile = path.join(dir, "bad.md");
    fs.writeFileSync(badFile, "---\nname: bad\nmcpServers: [invalid json\n---\n");
    assert.throws(
      () => grokAcpCallerMcpServers({ grok_caller_mcp_file: badFile }),
      /AGENT_CALLER_MCP_INVALID/,
    );
    // resolveAcpMcpServers resolves bearer_token_env_var into ACP v1 {name, value} headers and fails closed if missing without leaking secrets.
    const resolved = resolveAcpMcpServers(
      [{ type: "http", name: "srv", url: "http://127.0.0.1:9999/mcp", headers: [{ name: "X-Custom", value: "v1" }], bearer_token_env_var: "MCP_TOK" }],
      { MCP_TOK: "SECRET_VAL_123" },
    );
    assert.deepEqual(resolved, [{
      type: "http",
      name: "srv",
      url: "http://127.0.0.1:9999/mcp",
      headers: [{ name: "X-Custom", value: "v1" }, { name: "Authorization", value: "Bearer SECRET_VAL_123" }],
    }]);
    assert.throws(
      () => resolveAcpMcpServers([{ type: "http", name: "srv", url: "http://127.0.0.1:9999/mcp", headers: [], bearer_token_env_var: "MISSING_TOK" }], {}),
      /MISSING_TOK/,
    );
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* ignore */ }
  }
});

test("grok-machine: the send receipt points into the ACP stream even when grok keeps an events.jsonl, so a later turn returns its own end", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aiterm-grok-cursor-"));
  const fakeBin = makeFakeGrokCli(dir, path.join(dir, "grok-db.json"), path.join(dir, "grok-log.jsonl"));
  const prevGrokBin = process.env.GROK_BIN;
  process.env.GROK_BIN = fakeBin;
  const grokHome = path.join(process.env.HOME, ".grok");
  fs.mkdirSync(grokHome, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(grokHome, "auth.json"), JSON.stringify({ access_token: "test-token" }), { mode: 0o600 });
  const sid = `grk-c-${process.pid}-${Date.now().toString(36).slice(-4)}`;
  try {
    const [, , cursor1] = await openAgentWithInitialPrompt("grok", { session_name: sid, cwd: dir, grok_harness: "grok-machine", prompt: "GROK_T1" });
    const done1 = await observeAgentDone(sid, { timeout: 15, cursor: cursor1 ?? 0 });
    assert.equal(done1.outcome, "done");

    // The real CLI writes its own, much smaller, events.jsonl beside the session.
    const meta = loadAgentMetadata(sid);
    const events = path.join(meta.grok_home, "sessions", encodeURIComponent(meta.cwd), meta.vendor_session_id, "events.jsonl");
    fs.mkdirSync(path.dirname(events), { recursive: true });
    fs.writeFileSync(events, "{}\n");

    const second = await sendAgentMessage(sid, "GROK_T2");
    const done2 = await observeAgentDone(sid, { timeout: 15, cursor: second.event_cursor });
    assert.equal(done2.outcome, "done");
    assert.notEqual(done2.turn_id, done1.turn_id);

    const third = await sendAgentMessage(sid, "GROK_QUOTA");
    const done3 = await observeAgentDone(sid, { timeout: 15, cursor: third.event_cursor });
    assert.deepEqual(done3.quota_exhaustion, { source: "grok_acp", reason: "subscription:free-usage-exhausted" });
  } finally {
    try { closeSession(sid); } catch { /* already closed */ }
    if (prevGrokBin === undefined) delete process.env.GROK_BIN;
    else process.env.GROK_BIN = prevGrokBin;
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* ignore */ }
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
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* ignore */ }
  }
});

test("grok-machine refuses write_scope=read-only explicitly, and forwards authenticated ACP HTTP caller MCP on fresh launch and resume without leaking secrets", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aiterm-grok-mcp-"));
  const stateFile = path.join(dir, "grok-db.json");
  const logFile = path.join(dir, "grok-events.jsonl");
  const fakeBin = makeFakeGrokCli(dir, stateFile, logFile);

  const prevGrokBin = process.env.GROK_BIN;
  const prevSecret = process.env.GROK_TEST_MCP_TOKEN;
  const SECRET = "GROK_BEARER_SECRET_987654321";
  const RESUMED_SECRET = "GROK_BEARER_SECRET_ROTATED";
  process.env.GROK_BIN = fakeBin;
  process.env.GROK_TEST_MCP_TOKEN = SECRET;
  const grokHome = path.join(process.env.HOME, ".grok");
  fs.mkdirSync(grokHome, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(grokHome, "auth.json"), JSON.stringify({ access_token: "test-token" }), { mode: 0o600 });

  const sidRefused = `grk-ro-${process.pid}-${Date.now().toString(36).slice(-4)}`;
  const sidMcp = `grk-mcp-${process.pid}-${Date.now().toString(36).slice(-4)}`;

  try {
    // 1. write_scope=read-only returns typed refusal before creating any seat.
    await assert.rejects(
      () => openAgentWithInitialPrompt("grok", {
        session_name: sidRefused,
        cwd: dir,
        grok_harness: "grok-machine",
        write_scope: "read-only",
        prompt: "MUST_NOT_START",
      }),
      (err) => {
        assert.deepEqual(err?.launchNotStarted, { harness: "grok-machine", phase: "input" });
        assert.match(err.message, /AGENT_LAUNCH_NOT_STARTED.*write_scope/);
        return true;
      },
    );
    assert.equal(observeSession(sidRefused).exists, false, "refused write_scope must not create a seat");

    // 2. Fresh launch with authenticated HTTP caller MCP server (Bearer ${GROK_TEST_MCP_TOKEN} + X-Custom).
    const [, , cursor1] = await openAgentWithInitialPrompt("grok", {
      session_name: sidMcp,
      cwd: dir,
      grok_harness: "grok-machine",
      env_vars: ["GROK_TEST_MCP_TOKEN"],
      mcp_config: {
        mcpServers: {
          "auth-srv": {
            type: "http",
            url: "http://127.0.0.1:19876/mcp",
            headers: {
              Authorization: "Bearer ${GROK_TEST_MCP_TOKEN}",
              "X-Custom": "v1",
              "X-Launch": "${AITERM_AGENT_LAUNCH_ID}",
            },
          },
        },
      },
      prompt: "GROK_MCP_FRESH",
    });
    const meta1 = loadAgentMetadata(sidMcp);
    const done1 = await observeAgentDone(sidMcp, { timeout: 15, cursor: cursor1 ?? 0 });
    assert.equal(done1.outcome, "done");

    const expectedMcp = [{
      type: "http",
      name: "auth-srv",
      url: "http://127.0.0.1:19876/mcp",
      headers: [
        { name: "X-Custom", value: "v1" },
        { name: "X-Launch", value: meta1.launch_id },
        { name: "Authorization", value: `Bearer ${SECRET}` },
      ],
    }];
    const eventsAfterFresh = fs.readFileSync(logFile, "utf8").trim().split("\n").map(l => JSON.parse(l));
    const newCall = eventsAfterFresh.find(e => e.method === "session/new");
    assert.deepEqual(newCall?.params?.mcpServers, expectedMcp, "fresh session/new must carry pure ACP v1 HTTP mcpServers with resolved Bearer header");

    // Verify secret is excluded from stream, state, metadata, and caller MCP file.
    const sr1 = await streamRead(sidMcp, { max_lines: 200 });
    assert.equal(sr1.lines.join("\n").includes(SECRET), false, "stream must not contain secret");
    assert.equal(fs.readFileSync(agentAcpMachineFilePath(sidMcp, meta1.launch_id, "state"), "utf8").includes(SECRET), false, "state must not contain secret");
    assert.equal(fs.readFileSync(agentMetadataPath(sidMcp, meta1.launch_id), "utf8").includes(SECRET), false, "metadata must not contain secret");
    assert.equal(fs.readFileSync(meta1.grok_caller_mcp_file, "utf8").includes(SECRET), false, "caller MCP file must store env var name only, never secret value");

    // 3. Hibernate -> Resume (require_existing_resume with env_vars): session/load receives the exact same authenticated ACP v1 HTTP mcpServers!
    const hib = await hibernateAgentSession(sidMcp);
    assert.equal(hib.outcome, "hibernated");
    const logCountBeforeResume = eventsAfterFresh.length;
    process.env.GROK_TEST_MCP_TOKEN = RESUMED_SECRET;

    await openAgentWithInitialPrompt("grok", {
      session_name: sidMcp,
      cwd: dir,
      grok_harness: "grok-machine",
      require_existing_resume: true,
      env_vars: ["GROK_TEST_MCP_TOKEN"],
    });
    const meta2 = loadAgentMetadata(sidMcp);
    assert.notEqual(meta2.launch_id, meta1.launch_id);
    assert.equal(meta2.vendor_session_id, meta1.vendor_session_id);

    const eventsAfterResume = fs.readFileSync(logFile, "utf8").trim().split("\n").slice(logCountBeforeResume).map(l => JSON.parse(l));
    const loadCall = eventsAfterResume.find(e => e.method === "session/load");
    assert.deepEqual(loadCall?.params?.mcpServers, [{
      ...expectedMcp[0],
      headers: [
        { name: "X-Custom", value: "v1" },
        { name: "X-Launch", value: meta2.launch_id },
        { name: "Authorization", value: `Bearer ${RESUMED_SECRET}` },
      ],
    }]);

    const sr2 = await streamRead(sidMcp, { max_lines: 200 });
    assert.equal(sr2.lines.join("\n").includes(RESUMED_SECRET), false, "resumed stream must not contain secret");
    assert.equal(fs.readFileSync(agentAcpMachineFilePath(sidMcp, meta2.launch_id, "state"), "utf8").includes(SECRET), false, "resumed state must not contain secret");
  } finally {
    try { closeSession(sidRefused); } catch { /* ignore */ }
    try { closeSession(sidMcp); } catch { /* ignore */ }
    if (prevGrokBin === undefined) delete process.env.GROK_BIN;
    else process.env.GROK_BIN = prevGrokBin;
    if (prevSecret === undefined) delete process.env.GROK_TEST_MCP_TOKEN;
    else process.env.GROK_TEST_MCP_TOKEN = prevSecret;
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* ignore */ }
  }
});

test("grok-machine: forwards enabled ~/.grok/config.toml stdio (aiterm) and HTTP MCP servers with ${VAR} header expansion on launch and resume", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "grok-home-mcp-"));
  try {
    fs.writeFileSync(path.join(dir, "config.toml"), `
[ui]
permission_mode = "always-approve"

[mcp_servers.bellteam]
url = "http://127.0.0.1:4181/mcp"
headers = { "X-Bellteam-Seat" = "\${AITERM_SESSION_ID}", "X-Bellteam-Launch-Id" = "\${AITERM_AGENT_LAUNCH_ID}" }
enabled = true

[mcp_servers.aiterm]
command = "/usr/local/bin/mcp-lazy"
args = ["/usr/local/bin/node", "/usr/local/lib/node_modules/aiterm-mcp/dist/native-entry.js"]
env = { AITERM_STATE_BASE = "/srv/bellteam-aiterm", MCP_LAZY_IDLE_STOP = "0" }
enabled = true

[mcp_servers.disabled_one]
command = "node"
args = ["nope.js"]
enabled = false
`, "utf8");

    const parsed = grokHomeConfigMcpServers(dir);
    assert.equal(parsed.length, 2);
    assert.deepEqual(parsed[0], {
      type: "http",
      name: "bellteam",
      url: "http://127.0.0.1:4181/mcp",
      headers: [
        { name: "X-Bellteam-Seat", value: "${AITERM_SESSION_ID}" },
        { name: "X-Bellteam-Launch-Id", value: "${AITERM_AGENT_LAUNCH_ID}" },
      ],
    });
    assert.deepEqual(parsed[1], {
      name: "aiterm",
      command: "/usr/local/bin/mcp-lazy",
      args: ["/usr/local/bin/node", "/usr/local/lib/node_modules/aiterm-mcp/dist/native-entry.js"],
      env: [
        { name: "AITERM_STATE_BASE", value: "/srv/bellteam-aiterm" },
        { name: "MCP_LAZY_IDLE_STOP", value: "0" },
      ],
    });

    const resolved = resolveAcpMcpServers(parsed, { AITERM_SESSION_ID: "seat-123", AITERM_AGENT_LAUNCH_ID: "launch-456" });
    assert.deepEqual(resolved[0].headers, [
      { name: "X-Bellteam-Seat", value: "seat-123" },
      { name: "X-Bellteam-Launch-Id", value: "launch-456" },
    ]);
    assert.equal(resolved[1].command, "/usr/local/bin/mcp-lazy");

    // Verify caller MCP overrides same-name bellteam while preserving canonical local aiterm stdio on both launch and resume.
    const callerFile = path.join(dir, "caller-agent.md");
    fs.writeFileSync(callerFile, `---\nname: caller\nmcpServers: [{"type":"http","name":"bellteam","url":"http://127.0.0.1:9999/mcp","headers":[]}]\n---\n`, "utf8");
    const meta = {
      aiterm_session: "grok-home-merge",
      launch_id: "0123456789abcdef0123456789abcdef",
      kind: "grok",
      grok_harness: "grok-machine",
      grok_home: dir,
      grok_caller_mcp_file: callerFile,
      vendor_session_id: "v-sess-1",
      cwd: dir,
    };
    for (const build of [
      () => grokMachineLaunchArgv("grok", "grok-4.7", null, "hi", meta),
      () => grokMachineResumeArgv("grok", "grok-4.7", null, meta),
    ]) {
      const argv = build();
      const idx = argv.indexOf("--mcp-servers-file");
      assert.ok(idx > 0, "expected --mcp-servers-file");
      const file = argv[idx + 1];
      const merged = JSON.parse(fs.readFileSync(file, "utf8"));
      fs.rmSync(file, { force: true });
      assert.deepEqual(merged.map(s => s.name), ["aiterm", "bellteam"]);
      assert.equal(merged[0].command, "/usr/local/bin/mcp-lazy");
      assert.equal(merged[1].url, "http://127.0.0.1:9999/mcp");
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("grok-machine auto_approve is saved, reaches the host, and follows the caller's choice on resume", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aiterm-grok-approve-"));
  const bin = makeFakeGrokCli(dir, path.join(dir, "db.json"), path.join(dir, "events.jsonl"));
  const previous = process.env.GROK_BIN;
  process.env.GROK_BIN = bin;
  fs.mkdirSync(path.join(process.env.HOME, ".grok"), { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(process.env.HOME, ".grok", "auth.json"), JSON.stringify({ access_token: "test-token" }), { mode: 0o600 });
  const sid = `grok-approve-${process.pid}`;
  const open = extra => openAgentWithInitialPrompt("grok", { session_name: sid, cwd: dir, grok_harness: "grok-machine", ...extra });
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
    if (previous === undefined) delete process.env.GROK_BIN;
    else process.env.GROK_BIN = previous;
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* Windows handle release */ }
  }
});
