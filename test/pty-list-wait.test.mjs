// pty_list with wait_ms and cursor on real seats: a machine seat and a screen seat (docs/architecture/seat-changes.md "Proof").
import "./seat-env.mjs"; // 最初のimportに置く（ADR 0121）
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

const skip = process.platform === "win32" || spawnSync("tmux", ["-V"]).status !== 0 ? "POSIX stand-in and tmux" : false;
const root = fs.mkdtempSync(path.join(os.tmpdir(), "pw-"));
Object.assign(process.env, { TMPDIR: root, XDG_RUNTIME_DIR: root, HOME: root, CLAUDE_BIN: path.join(root, "claude.mjs") });
// A claude-machine stand-in: a turn ends after 50 ms; HOLD never ends, SLOW ends after 3 s, WORK leaves a child process running,
// SELF starts a turn of its own 2 s later and ends it 3 s after that.
fs.writeFileSync(process.env.CLAUDE_BIN, `#!${process.execPath}
import readline from "node:readline"; import { spawn } from "node:child_process";
if (process.argv.includes("--version")) { console.log("2.1.332 (Claude Code)"); process.exit(0); }
const send = o => process.stdout.write(JSON.stringify(o) + "\\n");
readline.createInterface({ input: process.stdin }).on("line", line => {
  const m = JSON.parse(line);
  if (m.type === "control_request") return send({ type: "control_response", response: { subtype: "success", request_id: m.request_id,
    response: m.request.subtype === "get_settings" ? { applied: { model: "claude-opus-4-6", effort: "low" } } : { models: [], commands: [] } } });
  if (m.type !== "user") return;
  send(m);
  if (line.includes("SELF")) setTimeout(() => { send({ type: "assistant", message: { role: "assistant", content: [] } });
    setTimeout(() => send({ type: "result", subtype: "success", is_error: false, user_message_uuids: [] }), 3000); }, 2000);
  if (line.includes("WORK")) spawn("bash", ["-c", "sleep 20; pwd > claude-abc123-cwd"], { stdio: "ignore" });
  if (!line.includes("HOLD")) setTimeout(() => send({ type: "result", subtype: "success", is_error: false, user_message_uuids: [m.uuid] }), line.includes("SLOW") ? 3000 : 50);
});
`, { mode: 0o700 });

const core = await import("../dist/core.js");
const { createAitermServer } = await import("../dist/index.js");
const { SOCK } = await import("../dist/tmux-runtime.js");
after(() => { try { core.killAll(); } catch { /* nothing left */ } fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });

async function caller(t) {
  const server = createAitermServer(), client = new Client({ name: "pty-list-wait", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b); await client.connect(a);
  t.after(() => client.close());
  const held = new Map();
  let cursor;
  /** One call, applied to the held table the way the design tells a caller to. */
  const call = async (wait_ms = 5000, signal) => {
    const result = await client.callTool({ name: "pty_list", arguments: { include: ["turn", "own_work"], wait_ms, ...(cursor ? { cursor } : {}) } }, undefined, { signal });
    assert.ok(!result.isError, JSON.stringify(result.content));
    const answer = result.structuredContent;
    cursor = answer.cursor;
    if (answer.full) held.clear();
    for (const row of answer.sessions) held.set(row.session_id, row);
    for (const name of answer.gone) held.delete(name);
    return answer;
  };
  /** Calls until `holds`; fails when it takes longer than `within`. */
  const until = async (holds, within = 5000, what = "the change") => {
    const started = performance.now();
    while (!holds()) {
      const left = within - (performance.now() - started);
      assert.ok(left > 0, `${what} did not arrive within ${within} ms: ${JSON.stringify([...held.values()].map(r => [r.session_id, r.current_command, r.turn, r.own_work?.processes]))}`);
      await call(Math.ceil(Math.min(left, 30000)));
    }
  };
  return { call, until, held, client };
}

const launch = name => core.openAgentWithInitialPrompt("claude", { session_name: name, cwd: root, claude_harness: "claude-machine", model: "claude-opus-4-6", reasoning_effort: "low", prompt: "FIRST" });

test("machine seat: appear, turn start and end, own work, a killed host, close, and an unchanged wait", { skip, timeout: 90_000 }, async t => {
  const c = await caller(t);
  assert.equal((await c.call()).full, true);
  const sid = "wait_machine";
  const launched = launch(sid);
  await c.until(() => c.held.has(sid), 15_000, "the launched seat");
  await launched;
  await c.until(() => c.held.get(sid)?.turn?.state === "idle", 10_000, "idle after the first prompt");
  // Let the seat settle, then nothing changes: no rows and the same cursor.
  let quiet;
  for (let i = 0; i < 20; i++) { quiet = await c.call(3000); if (!quiet.sessions.length) break; }
  assert.deepEqual([quiet.full, quiet.sessions, quiet.gone], [false, [], []]);

  await core.sendAgentMessage(sid, "SLOW");
  await c.until(() => c.held.get(sid)?.turn?.state === "running", 5000, "turn start");
  await c.until(() => c.held.get(sid)?.turn?.state === "idle", 3000 + 5000, "turn end");

  // A turn the seat starts by itself: no send, no input.
  await core.sendAgentMessage(sid, "SELF");
  await c.until(() => c.held.get(sid)?.turn?.state === "idle", 5000, "the prompt before the self-started turn");
  await c.until(() => c.held.get(sid)?.turn?.state === "running", 2000 + 5000, "the self-started turn");
  await c.until(() => c.held.get(sid)?.turn?.state === "idle", 3000 + 5000, "the end of the self-started turn");

  await core.sendAgentMessage(sid, "WORK");
  await c.until(() => c.held.get(sid)?.own_work?.processes >= 1, 10_000, "the seat's own work");

  // Closed and launched again under the same name between two calls: in sessions only, with the new launch.
  const before = c.held.get(sid).launch_id;
  core.closeSession(sid);
  await launch(sid);
  await new Promise(done => setTimeout(done, 2500));
  const again = await c.call();
  assert.ok(!again.gone.includes(sid));
  await c.until(() => c.held.get(sid)?.launch_id && c.held.get(sid).launch_id !== before, 5000, "the new launch");

  // The host is killed with nothing written.
  const pane = spawnSync("tmux", ["-S", SOCK, "display-message", "-p", "-t", `=${sid}:`, "#{pane_pid}"], { encoding: "utf8" }).stdout.trim();
  await c.until(() => c.held.get(sid)?.turn?.state === "idle", 10_000);
  process.kill(Number(pane), "SIGKILL");
  await c.until(() => !c.held.has(sid) || c.held.get(sid).current_command === "vanished", 5000, "the killed host");

  core.closeSession(sid);
  await c.until(() => !c.held.has(sid), 5000, "the closed seat");
});

test("a cancelled call leaves the cursor good, and an answer lost on the way is given again", { skip, timeout: 60_000 }, async t => {
  const c = await caller(t);
  await c.call();
  const sid = "wait_lost";
  await launch(sid);
  t.after(() => { try { core.closeSession(sid); } catch { /* closed */ } });
  await c.until(() => c.held.get(sid)?.turn?.state === "idle", 15_000);
  await new Promise(done => setTimeout(done, 4000));
  const { cursor } = await c.call(0);
  const abort = new AbortController();
  const cancelled = c.client.callTool({ name: "pty_list", arguments: { include: ["turn", "own_work"], wait_ms: 30_000, cursor } }, undefined, { signal: abort.signal });
  setTimeout(() => abort.abort(), 100);
  await assert.rejects(cancelled);
  await core.sendAgentMessage(sid, "HOLD");
  await new Promise(done => setTimeout(done, 3000));
  const ask = async () => (await c.client.callTool({ name: "pty_list", arguments: { include: ["turn", "own_work"], wait_ms: 0, cursor } })).structuredContent;
  const lost = await ask(), given = await ask();
  assert.equal(lost.sessions.find(row => row.session_id === sid)?.turn?.state, "running");
  assert.deepEqual(given.sessions.map(row => [row.session_id, row.turn?.state]), lost.sessions.map(row => [row.session_id, row.turn?.state]));
  // A seat put to sleep stays in the table, as hibernated; a plain listing carries no cursor.
  const asleep = "wait_asleep";
  await launch(asleep);
  t.after(() => { try { core.closeSession(asleep); } catch { /* closed */ } });
  await c.until(() => c.held.get(asleep)?.turn?.state === "idle", 15_000, "the seat to put to sleep");
  // A seat resumed with nothing sent since is the one that may sleep at once.
  assert.equal(spawnSync("tmux", ["-S", SOCK, "kill-session", "-t", asleep]).status, 0);
  await core.openAgentWithInitialPrompt("claude", { session_name: asleep, require_existing_resume: true, ready_timeout: 20000 });
  await c.until(() => c.held.get(asleep)?.turn?.state === "idle", 15_000, "the resumed seat");
  const closed = await c.client.callTool({ name: "pty_close", arguments: { session_id: asleep, hibernate: true } });
  assert.equal(closed.structuredContent?.outcome, "hibernated", JSON.stringify(closed.content));
  await c.until(() => c.held.get(asleep)?.current_command === "hibernated", 5000, "the hibernated seat");
  const plain = (await c.client.callTool({ name: "pty_list", arguments: {} })).structuredContent;
  assert.deepEqual(["cursor", "full", "gone"].filter(key => key in plain), []);

  // A process that does not know the cursor (restart, reconnect) answers the whole list.
  const unknown = (await c.client.callTool({ name: "pty_list", arguments: { include: ["turn", "own_work"], wait_ms: 0, cursor: "000000000000.1" } })).structuredContent;
  assert.equal(unknown.full, true);
  assert.ok(unknown.sessions.some(row => row.session_id === sid));
});
