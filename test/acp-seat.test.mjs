// What every ACP harness does the same way, run over every ACP row of the table against one fake agent. A new row is tested by
// its entry in SEATS; what only one CLI does stays in that CLI's own test file.
import "./seat-env.mjs";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";

import { readAcpMachineState } from "../dist/acp-machine-stream.js";
import { loadAgentMetadata } from "../dist/agent-metadata-reader.js";
import {
  closeSession,
  configureAgent,
  hibernateAgentSession,
  observeAgentDone,
  openAgentWithInitialPrompt,
  readAgentTranscript,
  sendAgentMessage,
  streamSend,
} from "../dist/core.js";
import { HARNESS_IDS, harnessRow, kindRow } from "../dist/harness-table.js";
import { tmuxCommand } from "../dist/tmux-runtime.js";

/** What differs between the CLIs: the ACP id of the effort setting, and how the agent sees a model and an effort. */
const SEATS = {
  "grok-machine": { effort: "reasoning_effort" },
  "cursor-machine": { effort: null, seen: (model, effort) => `${model}-${effort},none` },
  "antigravity-machine": { effort: "thought_level" },
  "opencode-machine": { effort: "effort", launch: { allowed_providers: ["fake"] } },
};
const MODELS = ["fake/m1", "fake/m2", "fake/refused"];

/** An ACP agent that also answers the model lists of Cursor and Grok. It logs each request, and its answer names its settings. */
function fakeAgent(dir, effortId) {
  const log = path.join(dir, "events.jsonl"), sessions = path.join(dir, "sessions");
  const script = path.join(dir, "fake-agent.cjs");
  fs.writeFileSync(script, `#!/usr/bin/env node
const fs = require("node:fs");
const MODELS = ${JSON.stringify(MODELS)}, effortId = ${JSON.stringify(effortId)};
const args = process.argv.slice(2);
if (args.includes("models")) {
  console.log("Available models" + (args.length === 1 && effortId ? ":" : ""));
  for (const id of MODELS) console.log(effortId ? "  - " + id : ["", "-low", "-high"].map(tail => id + tail + " - " + id + tail).join("\\n"));
  process.exit(0);
}
if (!args.includes("acp") && !args.includes("stdio")) { console.log("Logged in"); process.exit(0); }
let model = MODELS[0], effort = "none", pending = null;
const send = message => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\\n");
const known = () => fs.existsSync(${JSON.stringify(sessions)}) ? fs.readFileSync(${JSON.stringify(sessions)}, "utf8").trim().split("\\n") : [];
const settings = () => ({ configOptions: [{ id: "model", category: "model", currentValue: model, options: MODELS.map(value => ({ value, name: value })) },
  ...(effortId ? [{ id: effortId, category: "thought_level", currentValue: effort }] : [])] });
require("node:readline").createInterface({ input: process.stdin }).on("line", raw => {
  const { id, method, params } = JSON.parse(raw);
  fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ method, params }) + "\\n");
  const reply = result => send({ id, result });
  const fail = message => send({ id, error: { code: -32603, message } });
  const set = value => { if (value.includes("refused")) return fail("refused"); model = value; reply(settings()); };
  switch (method) {
    case "initialize": return reply({ protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } } });
    case "session/new": {
      const sessionId = require("node:crypto").randomUUID();
      fs.appendFileSync(${JSON.stringify(sessions)}, sessionId + "\\n");
      return reply({ sessionId, ...settings() });
    }
    case "session/list": return reply({ sessions: known().map(sessionId => ({ sessionId })) });
    case "session/load": return known().includes(params.sessionId) ? reply(settings()) : fail("not found");
    case "session/set_model": return set(params.modelId);
    case "session/set_config_option":
      if (params.configId === "model") return set(params.value);
      effort = params.value;
      return reply(settings());
    case "session/cancel": return send({ id: pending, result: { stopReason: "cancelled" } });
    case "session/prompt": {
      const text = params.prompt.map(block => block.text).join(" ");
      if (text.includes("SLOW")) { pending = id; return; }
      if (text.includes("FAIL")) return fail("broken");
      send({ method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "RAN[" + model + "," + effort + "] " + text.slice(-20) } } } });
      return reply({ stopReason: "end_turn" });
    }
    default: if (id !== undefined && method) reply({});
  }
});
`, { mode: 0o755 });
  let bin = script;
  if (process.platform === "win32") {
    bin = path.join(dir, "fake-agent.cmd");
    fs.writeFileSync(bin, `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`);
  }
  return { bin, calls: method => fs.readFileSync(log, "utf8").trim().split("\n").map(JSON.parse).filter(event => event.method === method) };
}

test("every ACP harness of the table is in this file", () => {
  assert.deepEqual(Object.keys(SEATS).sort(), HARNESS_IDS.filter(id => harnessRow(id).protocol === "acp").sort());
});

for (const [harness, { effort, seen = (model, level) => `${model},${level}`, launch = {} }] of Object.entries(SEATS)) {
  const { kind } = harnessRow(harness);
  const each = (name, run) => test(`${harness}: ${name}`, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aiterm-acp-seat-"));
    const fake = fakeAgent(dir, effort), { env } = kindRow(kind).binary, previous = process.env[env];
    process.env[env] = fake.bin;
    const grokHome = path.join(process.env.HOME, ".grok");
    fs.mkdirSync(grokHome, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(grokHome, "auth.json"), "{}", { mode: 0o600 });
    const sid = `acp-${kind}-${process.pid}-${path.basename(dir).slice(-6)}`;
    const open = extra => openAgentWithInitialPrompt(kind, { session_name: sid, cwd: dir, harness, ...extra });
    const done = cursor => observeAgentDone(sid, { timeout: 15, cursor });
    const turn = async text => done((await sendAgentMessage(sid, text)).event_cursor);
    const answers = async (text, settings) => {
      assert.equal((await turn(text)).outcome, "done");
      assert.ok((await readAgentTranscript(sid)).includes(`RAN[${settings}] ${text}`), await readAgentTranscript(sid));
    };
    try {
      await run({ sid, dir, open, done, turn, answers, ...fake, fresh: extra => open({ model: "fake/m1", reasoning_effort: "high", ...launch, ...extra }) });
    } finally {
      try { closeSession(sid, true); } catch { /* not opened */ }
      if (previous === undefined) delete process.env[env]; else process.env[env] = previous;
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  each("launch, a change of settings, a resume that keeps them, and a refused change", async ({ sid, fresh, open, answers, calls }) => {
    await fresh();
    const first = loadAgentMetadata(sid);
    await answers("T1", seen("fake/m1", "high"));
    const receipt = await configureAgent(sid, { model: "fake/m2", reasoning_effort: "low" });
    assert.deepEqual([receipt.provider, receipt.harness, receipt.model, receipt.reasoning_effort, receipt.applies_from], [kind, harness, "fake/m2", "low", "next_turn"]);
    await answers("T2", seen("fake/m2", "low"));
    assert.equal((await hibernateAgentSession(sid)).outcome, "hibernated");
    await answers("T3", seen("fake/m2", "low"));
    const resumed = loadAgentMetadata(sid);
    assert.notEqual(resumed.launch_id, first.launch_id);
    assert.equal(resumed.vendor_session_id, first.vendor_session_id);
    assert.equal(calls("session/new").length, 1);
    await assert.rejects(() => configureAgent(sid, { model: "fake/refused" }), new RegExp(`${kind.toUpperCase()}_ACP_CONFIG_REFUSED`));
    await answers("T4", seen("fake/m2", "low"));
    // A refused change left the saved settings as they were, so the seat still hibernates.
    assert.equal((await hibernateAgentSession(sid)).outcome, "hibernated");
    const screen = HARNESS_IDS.find(id => harnessRow(id).kind === kind && harnessRow(id).protocol === "tui");
    if (screen) await assert.rejects(() => open({ harness: screen }), /AGENT_RESUME_CONFLICT/);
    await answers("T5", seen("fake/m2", "low"));
  });

  each("a turn that fails, and one that is cancelled", async ({ sid, fresh, turn, done, answers }) => {
    await fresh();
    const failed = await turn("FAIL");
    assert.equal(failed.outcome, "error");
    const { event_cursor } = await sendAgentMessage(sid, "SLOW");
    await streamSend(sid, [{ type: "control", request: { subtype: "cancel" } }]);
    const cancelled = await done(event_cursor);
    assert.deepEqual([cancelled.outcome, cancelled.error_kind], ["error", "cancelled"]);
    await answers("AFTER", seen("fake/m1", "high"));
  });

  each("auto_approve is saved, reaches the host, and follows the caller's choice on resume", async ({ sid, fresh, open, turn }) => {
    await fresh({ auto_approve: true });
    for (const [extra, expected] of [[{}, true], [{ auto_approve: false }, false]]) {
      assert.equal((await turn("TURN")).outcome, "done");
      assert.equal((await hibernateAgentSession(sid)).outcome, "hibernated");
      await open({ require_existing_resume: true, ...extra });
      const meta = loadAgentMetadata(sid);
      assert.equal(meta.auto_approve === true, expected);
      assert.equal(readAcpMachineState(meta).current.auto_approve, expected);
    }
  });

  each("a seat whose process vanished is loaded again", async ({ sid, fresh, turn, calls }) => {
    await fresh();
    assert.equal((await turn("T1")).outcome, "done");
    assert.equal(tmuxCommand(false, "kill-session", "-t", sid).code, 0);
    assert.equal((await turn("T2")).outcome, "done");
    assert.equal(calls("session/load").length, 1);
    assert.equal(calls("session/new").length, 1);
  });
}
