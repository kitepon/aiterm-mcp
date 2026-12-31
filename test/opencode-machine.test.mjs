// opencode-machine (docs/architecture/opencode-machine-adapter.md) against a fake `opencode`: no real OpenCode, no sign-in.
import "./seat-env.mjs";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";

import { loadAgentMetadata } from "../dist/agent-metadata-reader.js";
import {
  authenticateAgent,
  closeSession,
  configureAgent,
  hibernateAgentSession,
  listAgentModels,
  observeAgentDone,
  observeSession,
  openAgentWithInitialPrompt,
  readAgentTranscript,
  sendAgentMessage,
  streamSend,
} from "../dist/core.js";
import { classifyOpenCodeError, projectInstructionFiles } from "../dist/harnesses/opencode-machine.js";

const KEY = "GEMINI_API_KEY";

/** A fake `opencode`: `acp`, `auth list` and `auth login`. Everything it was asked is appended to the log. */
function fakeOpenCode(dir) {
  const logFile = path.join(dir, "events.jsonl");
  const authFile = path.join(dir, "signed-in");
  const body = `#!/usr/bin/env node
const fs = require("node:fs");
const readline = require("node:readline");
const log = event => fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify(event) + "\\n");
const args = process.argv.slice(2);
const config = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT || "{}");
log({ argv: args, config, key: process.env.GEMINI_API_KEY ? "present" : "absent", free: process.env.OPENCODE_DISABLE_FREE_MODELS,
  project: [process.env.OPENCODE_CONFIG_PROJECT_DISABLE, process.env.OPENCODE_DISABLE_PROJECT_CONFIG] });
if (args[0] === "auth" && args[1] === "list") {
  const signed = fs.existsSync(${JSON.stringify(authFile)});
  console.log(JSON.stringify(signed ? [{ id: "google-ai-plan", connections: [{ type: "credential", label: "me" }] }] : []));
  process.exit(0);
}
if (args[0] === "auth" && args[1] === "login") {
  console.log("https://ai.google.dev/terms");
  console.log("https://accounts.example/auth?client_id=x&redirect_uri=http%3A%2F%2F127.0.0.1%3A4000%2Fcb&response_type=code&state=s1");
  const io = readline.createInterface({ input: process.stdin, output: process.stdout });
  const ask = () => io.question("◇  Waiting for authorization...\\n◆  If the browser can't reach this machine, paste the URL it was redirected to\\n│  ", line => {
    if (line.includes("state=old")) { console.log("│\\n■  This URL belongs to a different sign-in\\n│"); return ask(); }
    log({ pasted: line.length });
    fs.writeFileSync(${JSON.stringify(authFile)}, "1");
    setTimeout(() => process.exit(0), 300);
  });
  ask();
} else if (args[0] === "acp") acp();
else process.exit(2);

function acp() {
  const send = message => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\\n");
  const providers = config.enabled_providers || ["fake", "google"];
  const offered = providers.flatMap(id => [id + "/m1", id + "/m2"]);
  let model = offered[0], effort = "default", mode = "build", pending = null;
  const options = () => [
    { id: "model", category: "model", currentValue: model, options: offered.map(value => ({ value, name: value })) },
    { id: "effort", category: "thought_level", currentValue: effort, options: ["low", "high", "default"].map(value => ({ value, name: value })) },
    { id: "mode", category: "mode", currentValue: mode, options: ["build", "plan"].map(value => ({ value, name: value })) },
  ];
  const opened = () => ({ configOptions: options(), modes: { currentModeId: mode, availableModes: [{ id: "build" }, { id: "plan" }] } });
  readline.createInterface({ input: process.stdin }).on("line", raw => {
    const msg = JSON.parse(raw);
    log({ method: msg.method, params: msg.params });
    const reply = result => send({ id: msg.id, result });
    const fail = (code, message, data) => send({ id: msg.id, error: { code, message, data } });
    if (msg.method === "initialize") return reply({ protocolVersion: 1, agentInfo: { version: "2.7.0" },
      agentCapabilities: { loadSession: true, promptCapabilities: { image: true }, sessionCapabilities: { delete: {} } } });
    if (msg.method === "session/new") {
      if (providers.length === 1 && providers[0] === "google" && !process.env.GEMINI_API_KEY)
        return fail(-32603, "Catalog is not ready", { errorName: "CatalogNotReady" });
      return reply({ sessionId: "ses_fake1", ...opened() });
    }
    if (msg.method === "session/load") {
      if (fs.existsSync(${JSON.stringify(path.join(dir, "load-fails"))})) return fail(-32000, "Authentication required");
      return reply(opened());
    }
    if (msg.method === "session/delete") return reply({});
    if (msg.method === "session/set_mode") { mode = msg.params.modeId; return reply({}); }
    if (msg.method === "session/set_config_option") {
      const { configId, value } = msg.params;
      if (configId === "model" && !offered.includes(value)) return fail(-32602, "Invalid model");
      if (configId === "model") model = value;
      if (configId === "effort") effort = value;
      if (configId === "mode") mode = value;
      return reply({ configOptions: options() });
    }
    if (msg.method === "session/cancel") { if (pending !== null) { send({ id: pending, result: { stopReason: "cancelled" } }); pending = null; } return; }
    if (msg.method === "session/prompt") {
      const text = msg.params.prompt.map(block => block.text || "").join(" ");
      if (text.includes("SLOW")) { pending = msg.id; return; }
      if (text.includes("RATE")) return fail(-32603, "Too many requests", { errorName: "provider.rate-limit" });
      if (text.includes("QUOTA")) return fail(-32003, "Quota exceeded", { errorName: "provider.quota" });
      send({ method: "session/update", params: { sessionId: msg.params.sessionId, update: { sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "OC[" + model + "," + effort + "," + mode + "]: " + text.slice(-30) } } } });
      return reply({ stopReason: "end_turn" });
    }
  });
}
`;
  const script = path.join(dir, "fake-opencode.cjs");
  fs.writeFileSync(script, body, { mode: 0o755 });
  let bin = script;
  if (process.platform === "win32") {
    bin = path.join(dir, "opencode.cmd");
    fs.writeFileSync(bin, `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`);
  }
  const events = () => fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8").trim().split("\n").map(JSON.parse) : [];
  return { bin, events, prompts: () => events().filter(e => e.method === "session/prompt").map(e => e.params.prompt.map(b => b.text).join(" ")) };
}

async function withFake(name, run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aiterm-oc-"));
  const fake = fakeOpenCode(dir);
  const saved = { OPENCODE_BIN: process.env.OPENCODE_BIN, [KEY]: process.env[KEY] };
  process.env.OPENCODE_BIN = fake.bin;
  process.env[KEY] = "test-value";
  const sid = `oc-${name}-${process.pid}`;
  try { await run({ dir, sid, ...fake }); }
  finally {
    try { closeSession(sid, true); } catch { /* not opened */ }
    for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

const launch = (sid, dir, extra = {}) => openAgentWithInitialPrompt("opencode",
  { session_name: sid, cwd: dir, model: "fake/m1", allowed_providers: ["fake"], ...extra });
const turn = async (sid, text) => {
  const sent = await sendAgentMessage(sid, text);
  return observeAgentDone(sid, { timeout: 15, cursor: sent.event_cursor });
};

test("launch, turn, configure: providers, model and effort reach OpenCode, and a key it was not given does not", () =>
  withFake("launch", async ({ dir, sid, events }) => {
    await launch(sid, dir, { reasoning_effort: "high" });
    const meta = loadAgentMetadata(sid);
    assert.equal(meta.vendor_session_id, "ses_fake1");
    const seat = events().find(e => e.argv);
    assert.deepEqual(seat.argv, ["acp"]);
    assert.deepEqual(seat.config, { enabled_providers: ["fake"], permission: { edit: "ask", bash: "ask", opencode_api: "ask" } });
    assert.equal(seat.key, "absent");
    assert.equal(seat.free, "1");
    assert.equal((await turn(sid, "T1")).outcome, "done");
    assert.match(await readAgentTranscript(sid), /OC\[fake\/m1,high,build\]:.*T1/s);
    const configured = await configureAgent(sid, { model: "fake/m2", reasoning_effort: "low" });
    assert.equal(configured.harness, "opencode-machine");
    assert.equal((await turn(sid, "T2")).outcome, "done");
    assert.match(await readAgentTranscript(sid), /OC\[fake\/m2,low,build\]:.*T2/s);
    await assert.rejects(() => configureAgent(sid, { model: "other/m9" }), /OPENCODE_ACP_CONFIG_REFUSED/);
  }));

test("a send during a turn is refused with nothing sent, and the refused text never runs later", () =>
  withFake("busy", async ({ dir, sid, prompts }) => {
    await launch(sid, dir);
    await sendAgentMessage(sid, "SLOW one");
    const refused = error => /AGENT_SEND_BUSY/.test(error.message) && error.sendEffect === "not_started";
    await assert.rejects(() => sendAgentMessage(sid, "REFUSED_BY_PTY_SEND"), refused);
    await assert.rejects(() => streamSend(sid, [{ type: "user", message: { role: "user", content: "REFUSED_BY_STREAM_SEND" } }]), refused);
    await streamSend(sid, [{ type: "control", request: { subtype: "cancel" } }]);
    await observeAgentDone(sid, { timeout: 15, cursor: 0 });
    assert.equal((await turn(sid, "AFTER")).outcome, "done");
    assert.deepEqual(prompts().filter(text => /REFUSED/.test(text)), []);
  }));

test("provider failures carry the reason", () =>
  withFake("fail", async ({ dir, sid }) => {
    await launch(sid, dir);
    for (const [text, reason] of [["RATE", "rate_limit"], ["QUOTA", "quota_used"]]) {
      const done = await turn(sid, text);
      assert.equal(done.outcome, "rate_limited");
      assert.equal(done.failure.category, "rate_limited");
      assert.equal(done.failure.reason, reason);
    }
    const plan = message => classifyOpenCodeError({ code: -32003, message }).reason;
    assert.equal(plan("Your Google account doesn't have an eligible plan."), "plan_not_eligible");
    assert.equal(plan("You've reached your monthly Pro allowance in third-party apps."), "allowance_used");
    assert.deepEqual(classifyOpenCodeError({ code: -32000 }), { category: "auth_required", reason: "sign_in_required" });
    assert.deepEqual(classifyOpenCodeError({ code: -32602 }), { category: "error", reason: null });
  }));

test("a model that is not offered and a provider that cannot be used leave no seat", () =>
  withFake("refused", async ({ dir, sid }) => {
    await assert.rejects(() => launch(sid, dir, { model: "fake/nothing" }), /AGENT_MACHINE_UNAVAILABLE/);
    delete process.env[KEY];
    await assert.rejects(() => launch(sid, dir, { model: "google/m1", allowed_providers: ["google"] }), /AGENT_MACHINE_UNAVAILABLE: reason=provider_unavailable /);
    await assert.rejects(() => openAgentWithInitialPrompt("opencode", { session_name: sid, cwd: dir }), /requires model/);
  }));

test("read-only denies writing, running and the OpenCode API, loads no project settings and starts in plan", () =>
  withFake("ro", async ({ dir, sid, events }) => {
    fs.writeFileSync(path.join(dir, "CLAUDE.md"), "x");
    await launch(sid, dir, { write_scope: "read-only" });
    const seat = events().find(e => e.argv);
    assert.deepEqual(seat.config.permission, { edit: "deny", bash: "deny", opencode_api: "deny" });
    assert.deepEqual(seat.config.policies, ["edit:*", "shell:*", "opencode_api:*"].map(resource => ({ action: "tool.use", effect: "deny", resource })));
    assert.ok(seat.config.instructions.includes(path.join(path.resolve(dir), "CLAUDE.md")));
    assert.deepEqual(seat.project, ["1", "1"]);
    await turn(sid, "T1");
    assert.match(await readAgentTranscript(sid), /OC\[fake\/m1,default,plan\]/);
  }));

test("resume keeps the recipe; a replacement changes providers, model and key names as one set", () =>
  withFake("resume", async ({ dir, sid, events }) => {
    await launch(sid, dir, { model: "google/m1", allowed_providers: ["google"], env_vars: [KEY] });
    assert.equal(events().find(e => e.argv).key, "present");
    await turn(sid, "T1");
    assert.equal((await hibernateAgentSession(sid)).outcome, "hibernated");

    // A refused replacement changes nothing.
    await assert.rejects(() => openAgentWithInitialPrompt("opencode",
      { session_name: sid, cwd: dir, allowed_providers: ["fake"], model: "fake/nothing" }), /refused model=fake\/nothing/);
    assert.equal(observeSession(sid).state, "hibernated");
    await assert.rejects(() => openAgentWithInitialPrompt("opencode", { session_name: sid, cwd: dir, model: "fake/m1" }), /AGENT_RESUME_CONFLICT/);

    // A session that cannot be opened names why, for a replacement and for a plain resume.
    delete process.env[KEY];
    await assert.rejects(() => openAgentWithInitialPrompt("opencode",
      { session_name: sid, cwd: dir, allowed_providers: ["google"], model: "google/m1" }), /AGENT_RESUME_FAILED: reason=provider_unavailable /);
    assert.equal(observeSession(sid).state, "hibernated");
    process.env[KEY] = "test-value";
    fs.writeFileSync(path.join(dir, "load-fails"), "1");
    await assert.rejects(() => openAgentWithInitialPrompt("opencode", { session_name: sid, cwd: dir, env_vars: [KEY] }),
      /AGENT_RESUME_FAILED: reason=sign_in_required /);
  }));

test("resume with another provider set", () =>
  withFake("swap", async ({ dir, sid, events }) => {
    await launch(sid, dir, { model: "google/m1", allowed_providers: ["google"], env_vars: [KEY] });
    await turn(sid, "T1");
    await hibernateAgentSession(sid);
    // The new process has no key and no resume asks for it.
    delete process.env[KEY];
    const before = events().length;
    await openAgentWithInitialPrompt("opencode", { session_name: sid, cwd: dir, allowed_providers: ["fake"], model: "fake/m2" });
    const resumed = events().slice(before);
    assert.ok(resumed.filter(e => e.argv).every(e => e.key === "absent"));
    assert.ok(resumed.some(e => e.method === "session/load"));
    assert.equal((await turn(sid, "T2")).outcome, "done");
    assert.match(await readAgentTranscript(sid), /OC\[fake\/m2,default,build\]:.*T2/s);
    assert.equal((await hibernateAgentSession(sid)).outcome, "hibernated");
    assert.equal((await turn(sid, "T3")).outcome, "done");
    assert.deepEqual(loadAgentMetadata(sid).opencode_providers, ["fake"]);
  }));

test("agent_models lists what OpenCode offers for the providers and deletes its session", () =>
  withFake("models", async ({ dir, events }) => {
    const catalog = await listAgentModels("opencode", { cwd: dir, allowed_providers: ["fake"] });
    assert.deepEqual(catalog.models.map(model => model.id), ["fake/m1", "fake/m2"]);
    assert.deepEqual(catalog.models[0].efforts, ["low", "high", "default"]);
    assert.ok(events().some(e => e.method === "session/delete"));
  }));

test("instruction files on Windows: another drive than home, and a path in another letter case", () => {
  const read = (cwd, present) => {
    const known = new Set(present.map(file => file.toLowerCase()));
    return projectInstructionFiles(cwd, "C:\\Users\\a", path.win32, file => known.has(file.toLowerCase()));
  };
  assert.deepEqual(read("D:\\proj\\sub", ["D:\\proj\\.git", "D:\\proj\\sub\\CLAUDE.md", "D:\\proj\\AGENTS.md", "D:\\AGENTS.md"]),
    ["D:\\proj\\sub\\CLAUDE.md", "D:\\proj\\AGENTS.md"]);
  assert.deepEqual(read("c:\\users\\a\\x", ["C:\\Users\\a\\x\\AGENTS.md", "C:\\Users\\a\\AGENTS.md", "C:\\Users\\AGENTS.md"]),
    ["c:\\users\\a\\x\\AGENTS.md", "c:\\users\\a\\AGENTS.md"]);
});

for (const via of ["respond", "input"]) test(`sign-in shows a paste field and takes the redirect address by ${via}, masked`, () =>
  withFake(`auth-${via}`, async ({ dir, events }) => {
    await assert.rejects(() => authenticateAgent("opencode", { action: "start", cwd: dir }), /exactly one provider/);
    const options = { cwd: dir, allowed_providers: ["google-ai-plan"] };
    let state = await authenticateAgent("opencode", { action: "start", ...options });
    const session = state.session_id;
    try {
      // `status` does not wait for output, so the wait is by time: a loaded Windows runner starts the fake late.
      const screens = [state];
      const until = async done => {
        for (const end = Date.now() + 60_000; !done() && state.status !== "failed" && Date.now() < end; ) {
          await new Promise(resolve => setTimeout(resolve, 100));
          state = await authenticateAgent("opencode", { action: "status", session_id: session });
          screens.push(state);
        }
      };
      await until(() => state.auth_ui.stage === "paste_code" && state.url);
      assert.match(state.url ?? "", /^https:\/\/accounts\.example\/auth\?/, state.message + "\n" + state.terminal?.screen);
      assert.deepEqual([state.auth_ui.stage, state.auth_ui.input, state.auth_ui.url], ["paste_code", "authorization_code", state.url],
        state.terminal?.screen);
      const redirected = "http://127.0.0.1:4000/cb?state=s1&code=one-time-secret";
      const send = text => authenticateAgent("opencode", via === "input"
        ? { action: "input", session_id: session, text, submit: true }
        : { action: "respond", session_id: session, expected_binding: state.auth_ui.binding,
          expected_prompt_digest: state.auth_ui.prompt_digest, response: { kind: "authorization_code", value: text } });
      // A rejected address brings the paste field back with OpenCode's reason.
      state = await send(redirected.replace("state=s1", "state=old"));
      screens.push(state);
      await until(() => state.auth_ui.stage === "paste_code" && /different sign-in/.test(state.auth_ui.message));
      assert.match(state.auth_ui.message, /different sign-in/, state.terminal?.screen);
      state = await send(redirected);
      screens.push(state);
      await until(() => state.status === "authenticated");
      assert.equal(state.status, "authenticated", state.message + "\n" + state.terminal?.screen);
      assert.ok(!JSON.stringify(screens).includes("one-time-secret"));
      assert.equal(events().find(e => e.pasted !== undefined).pasted, redirected.length);
      assert.equal((await authenticateAgent("opencode", { action: "status", ...options })).status, "authenticated");
    } finally { try { closeSession(session, true); } catch { /* already closed */ } }
  }));
