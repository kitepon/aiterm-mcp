// What the goal pause of a whole-app stop answers (lifecycle-state-ownership.md "Whole-app stop and the goal pause"). Fake CLIs only.
import "./seat-env.mjs"; // keep first (ADR 0121)
import assert from "node:assert/strict";
import childProcess, { spawnSync } from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import test from "node:test";

import { core, readAgentMeta, skipAgentDone } from "./core-agent-support.mjs";
import { claudeSessionTranscriptPath } from "../dist/harnesses/claude.js";
import { SOCK, resolveTmux } from "../dist/tmux-runtime.js";
import { fakeOpenCode } from "./fake-opencode.mjs";

const skip = skipAgentDone ?? (process.platform === "win32" ? "POSIX fake CLI" : false);
const pause = name => core.pauseAgentGoalForStop({ session_id: name, ...(core.interruptionLaunchId(name) ? { launch_id: core.interruptionLaunchId(name) } : {}) });
const killSeat = name => assert.equal(spawnSync(resolveTmux(), ["-S", SOCK, "kill-session", "-t", name]).status, 0);
const withEnv = (t, key, value) => {
  const saved = process.env[key];
  process.env[key] = value;
  t.after(() => { if (saved === undefined) delete process.env[key]; else process.env[key] = saved; });
};

test("a seat that was never launched has nothing to pause", { skip }, async () => {
  assert.deepEqual(await core.pauseAgentGoalForStop({ session_id: "goal_never_launched" }), { status: "already_inactive" });
});

test("a live seat whose goal state cannot be read stays unsupported; saved without a live session it has nothing to pause",
  { skip, timeout: 90000 }, async t => {
    const dir = fs.mkdtempSync(path.join(process.env.TMPDIR, "goal-oc-")), name = "goal_opencode";
    withEnv(t, "OPENCODE_BIN", fakeOpenCode(dir).bin);
    withEnv(t, "GEMINI_API_KEY", "test-value");
    t.after(() => { core.closeSession(name, true); fs.rmSync(dir, { recursive: true, force: true }); });
    await core.openAgentWithInitialPrompt("opencode", { session_name: name, cwd: dir, model: "fake/m1", allowed_providers: ["fake"] });
    const launch_id = core.interruptionLaunchId(name);
    assert.equal((await pause(name)).status, "unsupported");
    killSeat(name);
    assert.deepEqual(core.interruptSessionNow(name, launch_id), { session_id: name, outcome: "idle" });
    assert.deepEqual(await pause(name), { status: "already_inactive" });
    assert.deepEqual(await core.pauseAgentGoalForStop({ session_id: name, launch_id: "f".repeat(32) }), { status: "unavailable", reason: "generation_replaced" });
    assert.ok(launch_id);

    const original = childProcess.spawnSync;
    t.mock.method(childProcess, "spawnSync", function (bin, args, options) {
      if (Array.isArray(args) && args.includes("list-sessions")) return { status: 2, stdout: "", stderr: "fixture list unavailable" };
      return original(bin, args, options);
    });
    syncBuiltinESMExports();
    t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
    try { assert.equal((await pause(name)).status, "unavailable"); }
    finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
  });

test("a running goal that cannot be paused stays unsupported", { skip, timeout: 90000 }, async t => {
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR, "goal-clm-")), bin = path.join(dir, "fake-claude.mjs"), name = "goal_claude";
  fs.writeFileSync(bin, [`#!${process.execPath}`,
    `import readline from "node:readline";`,
    `const args = process.argv.slice(2);`,
    `if (args.includes("--version")) { console.log("2.1.332 (Claude Code)"); process.exit(0); }`,
    `if (args[0] === "auth") { console.log('{"loggedIn":true}'); process.exit(0); }`,
    `readline.createInterface({ input: process.stdin }).on("line", () => {});`,
  ].join("\n"), { mode: 0o700 });
  withEnv(t, "CLAUDE_BIN", bin);
  t.after(() => { core.closeSession(name); fs.rmSync(dir, { recursive: true, force: true }); });
  await core.openAgent("claude", { session_name: name, agent_done: true, cwd: dir, model: "fixture", reasoning_effort: "high", claude_harness: "claude-machine" });
  const meta = readAgentMeta(name), transcript = claudeSessionTranscriptPath(meta);
  assert.deepEqual(await pause(name), { status: "no_goal" });
  fs.mkdirSync(path.dirname(transcript), { recursive: true });
  fs.writeFileSync(transcript, JSON.stringify({ type: "attachment", sessionId: meta.vendor_session_id, isSidechain: false, version: "2.1.332",
    attachment: { type: "goal_status", condition: "Artificial condition", met: false, sentinel: true } }) + "\n");
  assert.deepEqual(await pause(name), { status: "unsupported", reason: "native_goal_pause_unsupported" });
});
