// docs/architecture/main-thread-waits.md: external commands do not hold the main thread. Stand-ins only, no real sign-in.
import "./seat-env.mjs"; // 最初のimportに置く（ADR 0121）
import assert from "node:assert/strict";
import { after, test } from "node:test";
import childProcess, { spawnSync } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "mt-"));
process.env.TMPDIR = root;
process.env.XDG_RUNTIME_DIR = root;
process.env.HOME = root;
const skip = process.platform === "win32" || spawnSync("tmux", ["-V"]).status !== 0;
const opts = { skip: skip ? "POSIX stand-ins and tmux" : false };

// A tmux stand-in: when hook-<subcommand> exists, it runs first, then the real tmux answers.
const realTmux = skip ? "" : spawnSync("sh", ["-c", "command -v tmux"], { encoding: "utf8" }).stdout.trim();
const wrapper = path.join(root, "tmux");
fs.writeFileSync(wrapper, `#!/bin/bash
PREFIX=()
for a in "$@"; do
  if [ -f "${root}/hook-$a" ]; then REAL="${realTmux}"; . "${root}/hook-$a"; break; fi
  PREFIX+=("$a")
done
exec "${realTmux}" "$@"
`, { mode: 0o755 });
if (!skip) process.env.AITERM_TMUX = wrapper;
const hook = (command, body) => fs.writeFileSync(path.join(root, `hook-${command}`), body);
const unhook = command => fs.rmSync(path.join(root, `hook-${command}`), { force: true });

function cli(name, body) {
  const file = path.join(root, name);
  fs.writeFileSync(file, `#!/bin/bash\n${body}\n`, { mode: 0o755 });
  return file;
}

const core = await import("../dist/core.js");
const { createAitermServer } = await import("../dist/index.js");
const socket = ["-S", (await import("../dist/tmux-runtime.js")).SOCK];
const { runAgentControlCommand } = await import("../dist/agent-resolver.js");
const { observeSessionOffLoop } = await import("../dist/seat-turns-worker.js");
const { watchLoopStalls } = await import("../dist/loop-stall-log.js");
const sleep = ms => new Promise(done => setTimeout(done, ms));
after(() => { try { core.killAll(); } catch { /* nothing left */ } fs.rmSync(root, { recursive: true, force: true }); });

const control = (kind, bin, extra = {}) => runAgentControlCommand(bin, [], { kind, cwd: root, env: process.env, timeout: 10_000, maxBuffer: 1024, ...extra });

test("commands of one CLI kind do not overlap; two kinds do", opts, async () => {
  const log = path.join(root, "order.log");
  const bin = cli("ordered", `echo start >> ${log}; sleep 0.4; echo end >> ${log}`);
  await Promise.all([control("grok", bin), control("grok", bin)]);
  assert.equal(fs.readFileSync(log, "utf8"), "start\nend\nstart\nend\n");
  fs.rmSync(log);
  await Promise.all([control("grok", bin), control("cursor", bin)]);
  assert.equal(fs.readFileSync(log, "utf8"), "start\nstart\nend\nend\n");
});

test("a command that ignores SIGTERM is answered at its limit, and the next one starts only after it is gone", opts, async () => {
  const pidFile = path.join(root, "deaf.pid");
  const deaf = cli("deaf", `trap '' TERM; echo $$ > ${pidFile}; while :; do sleep 0.2; done`);
  const alive = cli("alive", `if kill -0 "$(cat ${pidFile})" 2>/dev/null; then echo overlap; else echo alone; fi`);
  const started = performance.now();
  const first = control("codex", deaf, { timeout: 300 });
  const second = control("codex", alive);
  const answer = await first;
  assert.equal(answer.error?.code, "ETIMEDOUT");
  assert.equal(answer.error.message, `spawnSync ${deaf} ETIMEDOUT`);
  assert.ok(performance.now() - started < 4900, "answered at the limit, before the old child is gone");
  assert.equal((await second).stdout, "alone\n");
  assert.ok(performance.now() - started >= 5000, "released by SIGKILL 5 s after the limit");
});

test("pty_list answers while a sign-in check, a model read and an observation are slow", opts, async t => {
  process.env.CLAUDE_BIN = cli("claude-slow", `sleep 3; echo '{"loggedIn":true}'`);
  process.env.CURSOR_AGENT_BIN = cli("cursor-slow", `sleep 3; printf 'Available models\n\nfixture-1 - Fixture\n'`);
  const [seat] = core.openSession("slow_observe");
  const server = createAitermServer(), client = new Client({ name: "main-thread-test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b); await client.connect(a);
  const call = (name, args) => client.callTool({ name, arguments: args });
  await call("pty_list", {});
  hook("capture-pane", "sleep 3");
  try {
    for (const [label, name, args] of [
      ["sign-in check", "agent_auth", { harness: "claude-code", action: "status" }],
      ["model read", "agent_models", { harness: "cursor-cli" }],
      ["observation", "pty_observe", { session_id: seat }],
    ]) {
      let done = false;
      const slow = call(name, args).then(result => { done = true; return result; });
      await sleep(500);
      const started = performance.now();
      const list = await call("pty_list", {});
      const ms = Math.round(performance.now() - started);
      t.diagnostic(`pty_list during a slow ${label}: ${ms} ms`);
      assert.ok(!list.isError);
      assert.equal(done, false, `the ${label} was still running`);
      const result = await slow;
      assert.ok(!result.isError, JSON.stringify(result));
    }
  } finally {
    unhook("capture-pane");
    delete process.env.CLAUDE_BIN; delete process.env.CURSOR_AGENT_BIN;
    await client.close(); await server.close();
    core.closeSession(seat);
  }
});

test("an observation that never ends costs only itself, and the main thread never stands still", opts, async () => {
  const [seat] = core.openSession("stuck_observe");
  const lines = [], watch = watchLoopStalls(line => lines.push(line));
  watch.start();
  try {
    await observeSessionOffLoop(seat, undefined, undefined, core.observeSession);
    hook("capture-pane", "sleep 4");
    const stuck = observeSessionOffLoop(seat, undefined, undefined, core.observeSession, 500);
    await assert.rejects(stuck, /Cannot get the OS process list \{"probe":"table","code":"ETIMEDOUT"\}/);
    unhook("capture-pane");
    assert.equal((await observeSessionOffLoop(seat, undefined, undefined, core.observeSession, 10_000)).exists, true);
    // The stuck command takes 4 s: no stall of that order.
    assert.ok(lines.every(line => Number(/ms=(\d+)/.exec(line)[1]) < 3000), lines.join(""));
  } finally { unhook("capture-pane"); watch.stop(); core.closeSession(seat); }
});

test("an observation error has the same text from the worker as from the direct call", opts, async () => {
  const [seat] = core.openSession("error_observe");
  hook("capture-pane", "exit 1");
  try {
    let direct;
    try { core.observeSettledSession(seat); } catch (e) { direct = e; }
    await assert.rejects(observeSessionOffLoop(seat, undefined, undefined, core.observeSession),
      e => e.message === direct.message && e.code === direct.code);
  } finally { unhook("capture-pane"); core.closeSession(seat); }
});

test("one observation never mixes two panes: a close answers missing, three changes in a row are an error", opts, () => {
  const [closed] = core.openSession("closed_observe");
  hook("capture-pane", `"$REAL" "\${PREFIX[@]}" kill-session -t =closed_observe`);
  try { assert.equal(core.observeSettledSession(closed).state, "missing"); }
  finally { unhook("capture-pane"); }
  const [moving] = core.openSession("moving_observe");
  hook("capture-pane", `"$REAL" "\${PREFIX[@]}" respawn-pane -k -t =moving_observe:`);
  try { assert.throws(() => core.observeSettledSession(moving), /Cannot get the pane activity observation/); }
  finally { unhook("capture-pane"); core.closeSession(moving); }
});

test("two equal Claude launch operations at once make one seat and give the same answer", opts, async () => {
  process.env.CLAUDE_BIN = "/bin/echo";
  const request = { session_name: "same_operation", agent_done: true, launch_operation_id: `sha256:${"a".repeat(64)}` };
  try {
    const [first, second] = await Promise.all([core.openAgent("claude", request), core.openAgent("claude", request)]);
    assert.equal(first[0], second[0]);
    assert.equal(core.listSessionsResult().sessions.filter(row => row.session_id === "same_operation").length, 1);
  } finally { delete process.env.CLAUDE_BIN; core.closeSession("same_operation"); }
});

test("a name taken during the vendor check refuses the launch and leaves no second seat", opts, async () => {
  process.env.CURSOR_AGENT_BIN = cli("cursor-status", "sleep 1; echo Logged in");
  try {
    const launch = core.openAgent("cursor", { session_name: "taken_name", agent_done: true });
    await sleep(200);
    core.openSession("taken_name");
    await assert.rejects(launch);
    assert.equal(core.listSessionsResult().sessions.filter(row => row.session_id === "taken_name").length, 1);
  } finally { delete process.env.CURSOR_AGENT_BIN; core.closeSession("taken_name"); }
});

test("a blocked main thread writes one stall line with the tool's name; a quiet one writes none", async () => {
  const lines = [], watch = watchLoopStalls(line => lines.push(line));
  watch.start();
  try {
    await sleep(400);
    assert.deepEqual(lines, []);
    const ended = watch.note("pty_observe", "bot-1a2b3c4d");
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 900);
    ended();
    await sleep(300);
    assert.equal(lines.length, 1);
    assert.match(lines[0], /^aiterm: loop stall start=\d{4}-\d\d-\d\dT[\d:.]+Z ms=\d+ running=pty_observe:bot-1a2b3c4d:\d+\n$/);
  } finally { watch.stop(); }
});

test("a send on Linux reads the process table without holding the main thread", { skip: skip || process.platform !== "linux" }, async () => {
  const bin = cli("claude-tui", `printf '❯ \n'; while IFS= read -r line; do printf '%s\n❯ \n' "$line"; done`);
  process.env.CLAUDE_BIN = bin;
  const [seat] = await core.openAgent("claude", { agent_done: true, session_name: "table_send" });
  const real = childProcess.spawnSync;
  let tables = 0;
  childProcess.spawnSync = function (command, args, options) {
    if (command === "/bin/ps" && args[0] === "-axww") tables++;
    return real.call(this, command, args, options);
  };
  syncBuiltinESMExports();
  try {
    await core.sendAgentMessage(seat, "hello", { limit_ms: 3000 }).catch(() => { /* the stand-in TUI may not confirm the turn */ });
    assert.equal(tables, 0);
    // A harness that exited before the paste is still refused.
    spawnSync(realTmux, [...socket, "send-keys", "-t", "=table_send:", "C-d"]);
    await sleep(500);
    await assert.rejects(core.sendAgentMessage(seat, "after exit", { limit_ms: 3000 }), e => e.sendEffect === "not_started");
    assert.equal(tables, 0);
  } finally { childProcess.spawnSync = real; syncBuiltinESMExports(); delete process.env.CLAUDE_BIN; core.closeSession(seat); }
});

test("two launches at once take turns: other calls are answered between them", opts, async () => {
  process.env.CLAUDE_BIN = cli("claude-idle", "printf '❯ \\n'; exec cat");
  const names = ["turn_a", "turn_b"];
  const count = () => core.listSessionsResult().sessions.filter(row => names.includes(row.session_id)).length;
  const seen = new Set();
  let done = false;
  const spin = () => { if (done) return; seen.add(count()); setImmediate(spin); };
  try {
    spin();
    await Promise.all(names.map(session_name => core.openAgentWithInitialPrompt("claude", { session_name, cwd: root })));
    done = true;
    assert.ok(seen.has(1), `seats seen between the creations: ${[...seen]}`);
  } finally { done = true; delete process.env.CLAUDE_BIN; for (const name of names) core.closeSession(name); }
});
