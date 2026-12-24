import "./seat-env.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import * as core from "../dist/core.js";
import { exactTmuxTargets, tmuxCommand } from "../dist/tmux-runtime.js";
import { sessionAliveExit } from "../dist/session-alive-cli.js";

test("only the first target of each command is pinned; ids, panes and payload stay", () => {
  assert.deepEqual(exactTmuxTargets(["send-keys", "-t", "t1", "-l", "-t", "t1"]), ["send-keys", "-t", "=t1:", "-l", "-t", "t1"]);
  assert.deepEqual(exactTmuxTargets(["kill-session", "-t", "=t1"]), ["kill-session", "-t", "=t1:"]);
  for (const target of ["$1", "%2", "@3", "=t1:", "t1:0.0"]) assert.equal(exactTmuxTargets(["has-session", "-t", target])[2], target);
  assert.deepEqual(exactTmuxTargets(["new-session", "-d", "-t", "group", ";", "set-option", "-t", "t1", "@k", "v"]),
    ["new-session", "-d", "-t", "group", ";", "set-option", "-t", "=t1:", "@k", "v"]);
});

test("with only t10 open, t1 does not exist for has-session, send, read and close", { timeout: 30000 }, async (t) => {
  core.openSession("t10");
  t.after(() => { try { core.closeSession("t10"); } catch { /* already closed */ } });
  assert.equal(tmuxCommand(false, "has-session", "-t", "t10").code, 0);
  assert.notEqual(tmuxCommand(false, "has-session", "-t", "t1").code, 0);
  await assert.rejects(async () => core.send("t1", "echo no", { enter: true }), /t1/);
  await assert.rejects(async () => core.readOutput("t1", {}), /t1/);
  assert.equal(core.closeSessionResult("t1").outcome, "already_closed"); // close is idempotent: it reports there was no t1
  assert.equal(tmuxCommand(false, "has-session", "-t", "t10").code, 0);
  core.send("t10", "echo yes", { enter: true });
});

test('aiterm-session-alive refuses "." and names over 64 characters', () => {
  for (const bad of [".", "..", "a.b", "x".repeat(65)]) assert.equal(sessionAliveExit(bad, () => 0), 2, bad);
  assert.equal(sessionAliveExit("x".repeat(64), () => 0), 0);
});
