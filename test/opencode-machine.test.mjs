// opencode-machine (docs/architecture/opencode-machine-adapter.md) against a fake `opencode`: no real OpenCode, no sign-in.
import "./seat-env.mjs";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";

import { loadAgentMetadata } from "../dist/agent-metadata-reader.js";
import {
  agentGoal,
  authenticateAgent,
  closeSession,
  configureAgent,
  hibernateAgentSession,
  listAgentModels,
  observeAgentDone,
  observeSession,
  openAgentWithInitialPrompt,
  pauseAgentGoalForStop,
  readAgentTranscript,
  sendAgentMessage,
  streamSend,
} from "../dist/core.js";
import { readCompletedTranscript } from "../dist/transcript-read.js";
import { classifyOpenCodeError, openCodeAuthPlan, openCodeChildEnv, openCodeControlEnv, projectInstructionFiles } from "../dist/harnesses/opencode-machine.js";

import { fakeOpenCode } from "./fake-opencode.mjs";

const KEY = "GEMINI_API_KEY";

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

test("the sign-in, auth list and model list children run without the config watcher; a seat keeps it", () => {
  assert.equal(openCodeControlEnv(["anthropic"], [], {}).OPENCODE_DISABLE_FILEWATCHER, "1");
  assert.equal(Object.fromEntries(openCodeAuthPlan("anthropic", []).env).OPENCODE_DISABLE_FILEWATCHER, "1");
  assert.equal(openCodeChildEnv(["anthropic"]).OPENCODE_DISABLE_FILEWATCHER, undefined);
});

test("launch, turn, configure: providers, model and effort reach OpenCode, and a key it was not given does not", () =>
  withFake("launch", async ({ dir, sid, events }) => {
    await launch(sid, dir, { reasoning_effort: "high" });
    const meta = loadAgentMetadata(sid);
    assert.equal(meta.vendor_session_id, "ses_fake1");
    const seat = events().find(e => e.argv);
    assert.deepEqual(seat.argv, ["acp"]);
    assert.deepEqual(seat.config, { enabled_providers: ["fake"], permission: { edit: "ask", bash: "ask", opencode_api: "ask" } });
    assert.equal(seat.key, null);
    assert.equal(seat.free, "1");
    assert.equal((await turn(sid, "T1")).outcome, "done");
    assert.match(await readAgentTranscript(sid), /OC\[fake\/m1,high,build\]:.*T1/s);
    const configured = await configureAgent(sid, { model: "fake/m2", reasoning_effort: "low" });
    assert.equal(configured.harness, "opencode-machine");
    assert.equal((await turn(sid, "T2")).outcome, "done");
    assert.match(await readAgentTranscript(sid), /OC\[fake\/m2,low,build\]:.*T2/s);
    await assert.rejects(() => configureAgent(sid, { model: "other/m9" }), /OPENCODE_ACP_CONFIG_REFUSED/);
  }));

test("a send during a turn is steered into it, and an open approval is part of the turn", () =>
  withFake("steer", async ({ dir, sid, events, prompts }) => {
    await launch(sid, dir);
    const first = await sendAgentMessage(sid, "APPROVE one");
    for (const deadline = Date.now() + 15_000; observeSession(sid).state !== "blocked";) {
      assert.ok(Date.now() < deadline, "the approval opens");
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    const sent = await sendAgentMessage(sid, "STEERED");
    assert.equal(sent.schema, "aiterm.agent-steer.v1");
    await streamSend(sid, [{ type: "response", request_id: "ask-1", result: { outcome: { outcome: "selected", optionId: "once" } } }]);
    assert.equal((await observeAgentDone(sid, { timeout: 15, cursor: first.event_cursor })).outcome, "done");
    // The host writes the held text after the approval answer, and that answer ends the fake's turn: done can come first.
    const steered = () => events().filter(e => e.method === "_session/steering").map(e => e.params.prompt[0].text);
    for (const deadline = Date.now() + 15_000; !steered().length;) {
      assert.ok(Date.now() < deadline, "the held text is steered");
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.deepEqual(steered(), ["STEERED"]);
    assert.deepEqual(prompts().filter(text => /STEERED/.test(text)), []);
    // No step read it before the turn ended: OpenCode answers it in a turn of its own.
    await until("both turns are read", () => readCompletedTranscript(sid, null).turns.length === 2);
    const read = readCompletedTranscript(sid, null);
    assert.deepEqual(read.turns.map(turn => turn.user), ["APPROVE one", "STEERED"]);
    assert.deepEqual(readCompletedTranscript(sid, read.cursor).turns, []);
  }));

const goalOf = (sid, action, objective) => agentGoal({ session_id: sid, launch_id: loadAgentMetadata(sid).launch_id, action, ...(objective ? { objective } : {}) }, "user");
const until = async (what, done) => {
  for (const deadline = Date.now() + 15_000; !(await done()); await new Promise(resolve => setTimeout(resolve, 50))) assert.ok(Date.now() < deadline, what);
};

test("goal: create, pause, resume, edit and clear use OpenCode's own goal, and a run is a turn", () =>
  withFake("goal", async ({ dir, sid, events }) => {
    await launch(sid, dir);
    await until("the command is offered", async () => (await goalOf(sid, "inspect")).availability === "available");
    const empty = await goalOf(sid, "inspect");
    assert.deepEqual([empty.schema, empty.goal, empty.capabilities.pause], ["aiterm.agent-goal-result.v2", null, true]);
    assert.equal((await goalOf(sid, "clear")).reason, "goal_missing");
    assert.equal((await goalOf(sid, "create", "Resume")).reason, "native_goal_objective_reserved");
    const created = await goalOf(sid, "create", "LONG one");
    assert.deepEqual([created.outcome, created.mutation, created.goal.kind, created.goal.native.status, created.goal.native.reason],
      ["applied", "acknowledged", "opencode-machine", "active", null], JSON.stringify(created));
    assert.equal(observeSession(sid).state, "busy");
    assert.equal((await goalOf(sid, "create", "two")).reason, "goal_already_exists");
    assert.equal((await goalOf(sid, "resume")).reason, "goal_not_paused");
    assert.equal((await goalOf(sid, "pause")).goal.native.reason, "Paused by the user");
    assert.equal(observeSession(sid).state, "idle");
    assert.equal((await goalOf(sid, "pause")).reason, "goal_not_active");
    assert.equal((await goalOf(sid, "resume")).goal.native.status, "active");
    const edited = await goalOf(sid, "edit", "LONG two");
    assert.deepEqual([edited.outcome, edited.goal.native.objective, edited.goal.native.status], ["applied", "LONG two", "active"]);
    const target = { session_id: sid, launch_id: loadAgentMetadata(sid).launch_id };
    assert.deepEqual(await pauseAgentGoalForStop(target), { status: "paused" });
    assert.deepEqual(await pauseAgentGoalForStop(target), { status: "already_inactive" });
    // After a hibernation OpenCode pushes nothing; the host asks once, and it is no turn.
    await hibernateAgentSession(sid, target.launch_id);
    assert.equal((await turn(sid, "T1")).outcome, "done");
    const loaded = await goalOf(sid, "inspect");
    assert.deepEqual([loaded.goal.native.objective, loaded.goal.native.status, loaded.goal.native.reason], ["LONG two", "paused", "Paused by the user"]);
    assert.equal(events().filter(e => e.method === "session/prompt" && e.params.prompt.length === 0).length, 0, "no empty prompt:[] sent during goal lifecycle");
    assert.ok(events().some(e => e.method === "session/close") && events().some(e => e.method === "session/resume"), "pause/edit cycles session/close -> session/resume");
    assert.deepEqual(events().filter(e => e.method === "session/prompt").map(e => e.params.prompt[0]?.text).slice(-2), ["/goal", "T1"]);
    assert.equal((await goalOf(sid, "clear")).goal, null);
  }));

test("a typed /goal is answered by its run, and Stop ends the run", () =>
  withFake("typedgoal", async ({ dir, sid, events }) => {
    await launch(sid, dir);
    await until("the command is offered", async () => (await goalOf(sid, "inspect")).availability === "available");
    assert.equal((await turn(sid, "/goal QUICK")).outcome, "done");
    assert.match(await readAgentTranscript(sid), /^working on QUICK\n/);
    assert.equal((await goalOf(sid, "inspect")).goal.native.status, "complete");
    assert.deepEqual(readCompletedTranscript(sid, null).turns.map(turn => turn.user), ["/goal QUICK"]);
    const sent = await sendAgentMessage(sid, "/goal LONG");
    await until("the goal runs", async () => (await goalOf(sid, "inspect")).goal.native.status === "active");
    await streamSend(sid, [{ type: "control", request: { subtype: "cancel" } }]);
    assert.equal((await observeAgentDone(sid, { timeout: 15, cursor: sent.event_cursor })).error_kind, "cancelled");
    await until("OpenCode pauses it", async () => (await goalOf(sid, "inspect")).goal.native.status === "paused");
    assert.equal(events().filter(e => e.method === "session/prompt" && e.params.prompt.length === 0).length, 0, "no empty prompt:[] sent");
    assert.equal((await turn(sid, "/goal clear")).outcome, "done");
    assert.equal((await goalOf(sid, "inspect")).goal, null);
    assert.match((await turn(sid, "/goal")).error, /Usage:/);
  }));

test("logout removes the saved sign-in of the named provider, and a key of the environment is not one", () =>
  withFake("logout", async ({ dir, events }) => {
    fs.writeFileSync(path.join(dir, "signed-in"), "1");
    await assert.rejects(() => authenticateAgent("opencode", { action: "logout", cwd: dir }), /exactly one provider/);
    const options = { action: "logout", cwd: dir, allowed_providers: ["google-ai-plan"] };
    const out = await authenticateAgent("opencode", options);
    assert.deepEqual([out.status, out.session_id, out.message], ["blocked", null, "OpenCode has no saved sign-in for google-ai-plan"]);
    assert.equal((await authenticateAgent("opencode", options)).status, "blocked");
    assert.deepEqual(events().filter(e => e.argv?.[1] === "logout").map(e => e.argv), [["auth", "logout", "google-ai-plan", "cred_1", "--standalone"]]);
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
    assert.equal(events().find(e => e.argv).key, "test-value");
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
    assert.ok(resumed.filter(e => e.argv).every(e => e.key === null));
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
