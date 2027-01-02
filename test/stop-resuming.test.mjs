// private-stop.md: agent_stop cancels unwritten sends, and stops machine seats by their host's state.
import "./seat-env.mjs"; // 最初のimportに置く（ADR 0121）
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const skip = process.platform === "win32" || spawnSync("tmux", ["-V"]).status !== 0 ? "POSIX stand-in and tmux" : false;
const root = fs.mkdtempSync(path.join(os.tmpdir(), "sr-"));
Object.assign(process.env, { TMPDIR: root, XDG_RUNTIME_DIR: root, HOME: root, CLAUDE_BIN: path.join(root, "claude.mjs") });
const log = path.join(root, "received.jsonl");
// Answers initialize a second late, so a launch stays "starting" long enough to be stopped.
fs.writeFileSync(process.env.CLAUDE_BIN, `#!${process.execPath}
import fs from "node:fs"; import readline from "node:readline";
if (process.argv.includes("--version")) { console.log("2.1.332 (Claude Code)"); process.exit(0); }
const send = o => process.stdout.write(JSON.stringify(o) + "\\n");
readline.createInterface({ input: process.stdin }).on("line", line => {
  const m = JSON.parse(line);
  if (m.type === "control_request") return setTimeout(() => send({ type: "control_response", response: { subtype: "success", request_id: m.request_id,
    response: m.request.subtype === "get_settings" ? { applied: { model: "claude-opus-4-6", effort: "low" } } : { models: [], commands: [] } } }),
    m.request.subtype === "initialize" ? 1000 : 0);
  if (m.type !== "user") return;
  fs.appendFileSync(${JSON.stringify(log)}, line + "\\n"); send(m);
  setTimeout(() => send({ type: "result", subtype: "success", is_error: false, user_message_uuids: [m.uuid] }), 50);
});
`, { mode: 0o700 });

const core = await import("../dist/core.js");
const { finalizePtySendError, distrustRemoteSendEffect } = await import("../dist/send-effect.js");
const { loadAgentMetadata } = await import("../dist/agent-metadata-reader.js");
const { writeAgentMetadata } = await import("../dist/agent-shared.js");
const { writeAgentLifecycle, writeAgentResumeAttempt } = await import("../dist/agent-lifecycle.js");
const { machineSeatDriver } = await import("../dist/machine-seat.js");
const { SOCK } = await import("../dist/tmux-runtime.js");
const sleep = ms => new Promise(done => setTimeout(done, ms));
after(() => { try { core.killAll(); } catch { /* nothing left */ } fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
const count = body => (fs.existsSync(log) ? fs.readFileSync(log, "utf8") : "").split(body).length - 1;
const launch = (name, prompt) => core.openAgentWithInitialPrompt("claude",
  { session_name: name, cwd: root, harness: "claude-machine", model: "claude-opus-4-6", reasoning_effort: "low", ...(prompt ? { prompt } : {}) });
const stoppedRefusal = error => /^AGENT_SEND_STOPPED: agent session '.+' は/.test(error.message)
  && error.message.includes("文字列は送信していません。") && error.sendEffect === "not_started";

test("a stop answers an unwritten send on the next turn of the loop and leaves a written one alone", async () => {
  const open = new core.SendGate("gate-seat", 60_000), written = new core.SendGate("gate-seat", 60_000);
  let release;
  const work = new Promise(done => { release = done; });
  const openAnswer = open.answer(work), writtenAnswer = written.answer(work);
  written.write();
  core.cancelSessionSendGates("gate-seat");
  assert.throws(() => open.write(), stoppedRefusal);
  await assert.rejects(openAnswer, stoppedRefusal);
  release("done");
  assert.equal(await writtenAnswer, "done");
  assert.doesNotThrow(() => new core.SendGate("gate-seat", 60_000).check(), "a send that arrives after the stop is not stopped");
});

test("AGENT_SEND_STOPPED stays not_started, local and relayed", () => {
  const text = "AGENT_SEND_STOPPED: agent session 'x' は停止操作のため本文を書かずに送信を打ち切りました。";
  assert.equal(finalizePtySendError({ isError: true, content: [{ type: "text", text }] }, "x", "not_started")._meta["aiterm/send_effect"].effect, "not_started");
  const relayed = { "aiterm/send_effect": { effect: "not_started" } };
  assert.equal(distrustRemoteSendEffect(relayed, text)["aiterm/send_effect"].effect, "not_started");
});

test("a machine seat is stopped by its host's state, not by a TUI screen", { skip, timeout: 60000 }, async () => {
  const sid = "stop_states";
  await launch(sid);
  const meta = loadAgentMetadata(sid), driver = machineSeatDriver(meta);
  const stateFile = driver.filePath(sid, meta.launch_id, "state"), inputFile = driver.filePath(sid, meta.launch_id, "input");
  for (let i = 0; i < 100 && driver.machineState(meta) !== "idle"; i++) await sleep(50);
  const idle = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  // The idle host writes nothing by itself, so the state file can stand in for each state.
  const inState = state => fs.writeFileSync(stateFile, JSON.stringify({ ...idle, state, input_bytes_consumed: fs.statSync(inputFile).size }));
  const stop = () => core.interruptSessionNow(sid, meta.launch_id).outcome;
  const interrupts = () => fs.readFileSync(inputFile, "utf8").split('"interrupt"').length - 1;

  inState("starting");
  assert.equal(stop(), "idle", "starting without a prompt");
  inState("exited");
  assert.equal(stop(), "idle");
  assert.equal(interrupts(), 0);
  writeAgentMetadata({ ...meta, initial_prompt: "not_sent" });
  inState("starting");
  assert.equal(stop(), "accepted", "starting with a prompt still to send");
  writeAgentMetadata({ ...meta, initial_prompt: "none" });
  await sleep(300);
  inState("starting");
  assert.equal(stop(), "accepted", "starting with input already written");
  await sleep(300);
  inState("blocked");
  assert.equal(stop(), "accepted");
  assert.equal(interrupts(), 3);
  assert.throws(() => core.interruptSessionNow(sid, "f".repeat(32)), /EXECUTION_STALE_GENERATION/);

  writeAgentLifecycle(meta, { schema: "aiterm.agent-lifecycle.v1", launch_id: meta.launch_id, socket: SOCK, at: new Date().toISOString(),
    anchor: "test", recipe_digest: "a".repeat(64), state: "stopping", native_id: "$0",
    pane: { pid: 1, process_group_id: null, started_identity: "x", argv_digest: "a".repeat(64) } });
  assert.equal(stop(), "idle", "stopping");
  assert.deepEqual(await core.pauseAgentGoalForStop({ session_id: sid, launch_id: meta.launch_id }), { status: "already_inactive" });
  assert.deepEqual(await core.pauseAgentGoalForStop({ session_id: sid, launch_id: "f".repeat(32) }), { status: "unavailable", reason: "generation_replaced" });
});

test("a stop during a launch keeps the first prompt unwritten", { skip, timeout: 60000 }, async () => {
  const sid = "stop_launch";
  const launched = assert.rejects(launch(sid, "STOPPED-FIRST-PROMPT"), /AGENT_SEND_STOPPED/);
  for (let i = 0; i < 400; i++) { try { if (core.isAgentSession(sid)) break; } catch { /* not registered yet */ } await sleep(10); }
  core.interruptSessionNow(sid);
  await launched;
  await sleep(500);
  assert.equal(count("STOPPED-FIRST-PROMPT"), 0);
  assert.equal(loadAgentMetadata(sid).initial_prompt_delivery.status, "not_sent");
});

test("a stop between the gate's creation and answer() is still answered", async () => {
  const gate = new core.SendGate("early-seat", 60_000);
  core.cancelSessionSendGates("early-seat");
  await assert.rejects(gate.answer(new Promise(() => {})), stoppedRefusal);
});

test("a stop during a resume reaches the resuming generation before it is published", { skip, timeout: 60000 }, async () => {
  const sid = "stop_unpublished";
  await launch(sid);
  const meta = loadAgentMetadata(sid), driver = machineSeatDriver(meta), next = "e".repeat(32);
  for (let i = 0; i < 100 && driver.machineState(meta) !== "idle"; i++) await sleep(50);
  const idle = JSON.parse(fs.readFileSync(driver.filePath(sid, meta.launch_id, "state"), "utf8"));
  const nextInput = driver.filePath(sid, next, "input");
  fs.writeFileSync(nextInput, "");
  const inState = state => fs.writeFileSync(driver.filePath(sid, next, "state"), JSON.stringify({ ...idle, state, input_bytes_consumed: fs.statSync(nextInput).size }));
  writeAgentResumeAttempt(meta, { schema: "aiterm.agent-resume-attempt.v1", launch_id: meta.launch_id, next_launch_id: next,
    recipe_digest: "a".repeat(64), state: "resuming", at: new Date().toISOString() });
  inState("starting");
  assert.equal(core.interruptSessionNow(sid).outcome, "idle");
  assert.equal(fs.readFileSync(nextInput, "utf8"), "");
  for (const state of ["busy", "blocked"]) {
    inState(state);
    assert.equal(core.interruptSessionNow(sid).outcome, "accepted", state);
  }
  assert.equal(fs.readFileSync(nextInput, "utf8").split('"interrupt"').length - 1, 2);
  assert.doesNotMatch(fs.readFileSync(driver.filePath(sid, meta.launch_id, "input"), "utf8"), /interrupt/);
});
