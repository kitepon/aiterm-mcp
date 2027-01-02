import "./seat-env.mjs"; // 最初のimportに置く（ADR 0121）
import * as fs from "node:fs";
import * as path from "node:path";

/** A fake `opencode`: `acp`, `auth list` and `auth login`. Everything it was asked is appended to the log. */
export function fakeOpenCode(dir) {
  const logFile = path.join(dir, "events.jsonl");
  const authFile = path.join(dir, "signed-in");
  const body = `#!/usr/bin/env node
const fs = require("node:fs");
const readline = require("node:readline");
const log = event => fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify(event) + "\\n");
const args = process.argv.slice(2);
const config = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT || "{}");
log({ argv: args, config, key: process.env.GEMINI_API_KEY || null, google: [process.env.GOOGLE_API_KEY || null, process.env.GOOGLE_GENERATIVE_AI_API_KEY || null], free: process.env.OPENCODE_DISABLE_FREE_MODELS,
  project: [process.env.OPENCODE_CONFIG_PROJECT_DISABLE, process.env.OPENCODE_DISABLE_PROJECT_CONFIG] });
if (args[0] === "auth" && args[1] === "list") {
  const signed = fs.existsSync(${JSON.stringify(authFile)});
  console.log(JSON.stringify(signed ? [{ id: "google-ai-plan", connections: [{ type: "credential", id: "cred_1", label: "me" }, { type: "env", name: "SOME_KEY" }].slice(0, process.env.GEMINI_API_KEY ? 2 : 1) }] : []));
  process.exit(0);
}
if (args[0] === "auth" && args[1] === "logout") {
  if (args[3] !== "cred_1" || args[4] !== "--standalone") process.exit(1);
  fs.rmSync(${JSON.stringify(authFile)}, { force: true });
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
  let model = offered[0], effort = "default", mode = "build", pending = null, approving = null;
  const options = () => [
    { id: "model", category: "model", currentValue: model, options: offered.map(value => ({ value, name: value })) },
    { id: "effort", category: "thought_level", currentValue: effort, options: ["low", "high", "default"].map(value => ({ value, name: value })) },
    { id: "mode", category: "mode", currentValue: mode, options: ["build", "plan"].map(value => ({ value, name: value })) },
  ];
  // The goal outlives the process, and a restart pauses it without a push.
  const goalFile = ${JSON.stringify(path.join(dir, "goal.json"))};
  let goal = fs.existsSync(goalFile) ? JSON.parse(fs.readFileSync(goalFile, "utf8")) : null;
  let goalTimer = null, inboxCount = 0;
  if (goal && goal.status === "active") goal = { ...goal, status: "paused", reason: "The server restarted while the goal was active" };
  const update = update => send({ method: "session/update", params: { sessionId: "ses_fake1", update } });
  const setGoal = next => {
    goal = next;
    fs.writeFileSync(goalFile, JSON.stringify(goal));
    update({ sessionUpdate: "session_info_update", _meta: { "opencode/goal": goal } });
  };
  const clearGoalTimer = () => { if (goalTimer) { clearTimeout(goalTimer); goalTimer = null; } };
  const startAutonomousGoal = next => {
    clearGoalTimer();
    setGoal(next);
    update({ sessionUpdate: "agent_message_chunk", messageId: "g1", content: { type: "text", text: "working on " + next.objective } });
    if (next.objective.includes("QUICK")) {
      goalTimer = setTimeout(() => {
        goalTimer = null;
        if (goal && goal.id === next.id && goal.status === "active") {
          setGoal({ ...goal, status: "complete", reason: "done" });
        }
      }, 20);
    }
  };
  const offerCommands = () => update({ sessionUpdate: "available_commands_update", availableCommands: [{ name: "goal", description: "" }] });
  const goalCommand = (argument, reply, fail) => {
    const usage = "Usage: /goal <objective> | pause | resume | clear";
    if (!argument) return fail(-32603, "Internal error: " + (goal ? "Goal " + goal.status + ": " + goal.objective + "\\n" + goal.reason + "\\n" : "") + usage);
    if (["pause", "resume", "clear"].includes(argument) && !goal) return fail(-32603, "Internal error: No goal to " + argument);
    if (argument === "pause" && goal.status !== "active") return fail(-32603, "Internal error: No active goal to pause");
    if (argument === "pause") {
      clearGoalTimer();
      reply({ stopReason: "end_turn" });
      setTimeout(() => {
        if (goal && goal.status === "active") setGoal({ ...goal, status: "paused", reason: "Paused by the user" });
      }, 20);
      return;
    }
    reply({ stopReason: "end_turn" });
    setTimeout(() => {
      if (argument === "clear") { clearGoalTimer(); return setGoal(null); }
      startAutonomousGoal(argument === "resume"
        ? { ...goal, status: "active", reason: undefined, rounds: goal.rounds + 1 }
        : { id: "goal_" + Math.random().toString(36).slice(2), objective: argument, status: "active", rounds: 1, maxRounds: 50, boot: "b", updatedAt: 1 });
    }, 20);
  };
  const opened = () => ({ configOptions: options(), modes: { currentModeId: mode, availableModes: [{ id: "build" }, { id: "plan" }] } });
  readline.createInterface({ input: process.stdin }).on("line", raw => {
    const msg = JSON.parse(raw);
    log({ method: msg.method, params: msg.params });
    // The answer to the approval: the step goes on, reads the steered text and ends the turn.
    if (msg.id === "ask-1" && !msg.method) {
      send({ method: "session/update", params: { sessionId: "ses_fake1", update: { sessionUpdate: "agent_message_chunk", messageId: "m2", content: { type: "text", text: "after approval" } } } });
      return send({ id: approving, result: { stopReason: "end_turn" } });
    }
    const reply = result => send({ id: msg.id, result });
    const fail = (code, message, data) => send({ id: msg.id, error: { code, message, data } });
    if (msg.method === "initialize") return reply({ protocolVersion: 1, agentInfo: { version: "2.7.0" },
      agentCapabilities: { loadSession: true, promptCapabilities: { image: true }, sessionCapabilities: { delete: {}, close: {}, resume: {} } } });
    if (msg.method === "session/new") {
      if (providers.length === 1 && providers[0] === "google" && !process.env.GEMINI_API_KEY)
        return fail(-32603, "Catalog is not ready", { errorName: "CatalogNotReady" });
      reply({ sessionId: "ses_fake1", ...opened() });
      return offerCommands();
    }
    if (msg.method === "session/load") {
      if (fs.existsSync(${JSON.stringify(path.join(dir, "load-fails"))})) return fail(-32000, "Authentication required");
      reply(opened());
      return offerCommands();
    }
    if (msg.method === "session/close") {
      clearGoalTimer();
      return reply({});
    }
    if (msg.method === "session/resume") {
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
    if (msg.method === "_session/steering") { inboxCount += 1; return reply({ outcome: "injected" }); }
    if (msg.method === "session/cancel") { if (pending !== null) { send({ id: pending, result: { stopReason: "cancelled" } }); pending = null; } return; }
    if (msg.method === "session/prompt") {
      const text = msg.params.prompt.map(block => block.text || "").join(" ");
      if (text.startsWith("/goal")) return goalCommand(text.slice(5).trim(), reply, fail);
      if (msg.params.prompt.length === 0) {
        if (inboxCount === 0) return fail(-32603, "Internal error: Requests ending with a model turn are not supported.");
        inboxCount = 0;
        send({ method: "session/update", params: { sessionId: msg.params.sessionId, update: { sessionUpdate: "agent_message_chunk", messageId: "w1", content: { type: "text", text: "woken" } } } });
        return reply({ stopReason: "end_turn" });
      }
      if (text.includes("SLOW")) { pending = msg.id; return; }
      if (text.includes("APPROVE")) {
        approving = msg.id;
        send({ method: "session/update", params: { sessionId: msg.params.sessionId, update: { sessionUpdate: "tool_call", toolCallId: "c1", status: "pending" } } });
        return send({ id: "ask-1", method: "session/request_permission", params: { sessionId: msg.params.sessionId, options: [{ optionId: "once", kind: "allow_once" }] } });
      }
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
