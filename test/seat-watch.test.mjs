// The seat watch against scripted reads (docs/architecture/seat-changes.md "Proof"): what is read again, and what an answer holds.
import "./seat-env.mjs"; // 最初のimportに置く（ADR 0121）
import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createSeatWatches } from "../dist/seat-watch.js";

const sleep = ms => new Promise(done => setTimeout(done, ms));
const idle = { state: "idle" }, running = id => ({ state: "running", turn_id: id });

/** Seats the watch reads: each has a state file, a conversation file and a folder; `reads` names what every later read asked for. */
function world(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sw-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const w = { rows: new Map(), unreadable: new Set(), reads: [], pids: new Map(), own: new Map(), records: 0, revision: new Map(), fail: false, during: null, polled: false };
  const file = (name, kind) => path.join(dir, `${name}.${kind}`);
  w.touch = (name, kind = "state") => fs.appendFileSync(file(name, kind), "x");
  w.newConversation = name => { fs.mkdirSync(file(name, "folder"), { recursive: true }); fs.writeFileSync(path.join(file(name, "folder"), "new"), ""); };
  w.set = (name, fields) => { w.rows.set(name, { session_id: name, harness: "claude-code", current_command: "node", attached: false, width: 80, height: 24, launch_id: "l1", turn: idle, ...fields }); };
  w.record = name => { w.revision.set(name, ++w.records); };
  w.add = (name, fields) => { w.set(name, fields); w.record(name); };
  w.remove = name => { w.rows.delete(name); w.unreadable.delete(name); w.revision.delete(name); w.records++; };
  const deps = {
    read: async only => {
      if (only && w.slow) await sleep(w.slow);
      if (w.fail) throw new Error("no list");
      if (only) w.reads.push(...only);
      const sessions = [...w.rows.values()].filter(row => (!only || only.has(row.session_id)) && !w.unreadable.has(row.session_id)).map(row => ({ ...row }));
      w.during?.(); w.during = null;
      return { observed_at: new Date().toISOString(), sessions, unreadable_sessions: [...w.unreadable].filter(name => !only || only.has(name)) };
    },
    ownWork: async names => new Map(names.map(name => [name, w.own.get(name) ?? { processes: 0, child_results: 0, tasks: 0 }])),
    recordsStamp: () => String(w.records),
    records: () => new Map([...w.revision].map(([name, revision]) => [name, String(revision)])),
    files: name => ({ state: [file(name, "state")], conversation: file(name, "conversation"), folder: () => file(name, "folder"), polled: w.polled, busy: null }),
    processes: async names => new Map(names.map(name => [name, w.pids.get(name) ?? []])),
  };
  const watches = createSeatWatches(20);
  w.caller = (watch = watches) => {
    const c = { cursor: undefined, held: new Map() };
    c.call = async (waitMs = 1000, signal) => {
      const answer = await watch("key", () => deps, { cursor: c.cursor, waitMs, signal });
      c.cursor = answer.cursor;
      if (answer.full) c.held.clear();
      for (const row of answer.sessions) c.held.set(row.session_id, row);
      for (const name of answer.gone) c.held.delete(name);
      return answer;
    };
    return c;
  };
  w.fresh = () => createSeatWatches(20);
  return w;
}
const names = answer => answer.sessions.map(row => row.session_id);

test("a changed seat alone comes back; nothing changed is an empty answer; window size is no change", { timeout: 20_000 }, async t => {
  const w = world(t); w.add("a"); w.add("b"); w.add("plain", { harness: null });
  const c = w.caller();
  const first = await c.call();
  assert.deepEqual([first.full, names(first).sort()], [true, ["a", "b", "plain"]]);
  w.set("a", { width: 100, attached: true }); w.touch("a");
  const quiet = await c.call(200);
  assert.deepEqual([quiet.full, quiet.sessions, quiet.gone, quiet.cursor], [false, [], [], first.cursor]);
  w.reads.length = 0;
  w.set("b", { turn: running("t1") }); w.touch("b");
  const changed = await c.call();
  assert.deepEqual([changed.full, names(changed), changed.sessions[0].turn.turn_id], [false, ["b"], "t1"]);
});

test("two turns back to back arrive as the latest row, and a lost answer is given again", { timeout: 20_000 }, async t => {
  const w = world(t); w.add("a", { turn: running("A") });
  const c = w.caller(); await c.call();
  const before = c.cursor;
  w.set("a", { turn: running("B") }); w.touch("a");
  const changed = await c.call();
  assert.equal(changed.sessions[0].turn.turn_id, "B");
  c.cursor = before;
  assert.deepEqual((await c.call(0)).sessions, changed.sessions);
});

test("a change during a read is seen at the next look", { timeout: 20_000 }, async t => {
  const w = world(t); w.add("a");
  const c = w.caller(); await c.call();
  w.during = () => { w.set("a", { turn: running("late") }); w.touch("a"); };
  w.set("a", { turn: running("early") }); w.touch("a");
  await c.call();
  if (c.held.get("a").turn.turn_id !== "late") await c.call();
  assert.equal(c.held.get("a").turn.turn_id, "late");
});

test("input that still reads idle is read at every look until the busy mark shows", { timeout: 20_000 }, async t => {
  const w = world(t); w.polled = true; w.add("a");
  const c = w.caller(); await c.call();
  w.touch("a");
  await sleep(200);
  w.set("a", { turn: running("late-mark") }); // no further file change
  await c.call();
  assert.equal(c.held.get("a").turn.turn_id, "late-mark");
});

test("a machine seat is read once per change: its state file says busy", { timeout: 20_000 }, async t => {
  const w = world(t); w.add("a");
  const c = w.caller(); await c.call();
  w.reads.length = 0;
  w.touch("a");
  await sleep(300);
  assert.deepEqual(w.reads, ["a"]);
});

test("a new conversation file (first turn, /new, next day) is a reason to read", { timeout: 20_000 }, async t => {
  const w = world(t); w.add("a");
  const c = w.caller(); await c.call();
  w.set("a", { vendor_session_id: "second" }); w.newConversation("a");
  await c.call();
  assert.equal(c.held.get("a").vendor_session_id, "second");
});

test("a running turn on a screen or rollout seat ends without a file change within the 5 s re-read", { timeout: 20_000 }, async t => {
  const w = world(t); w.polled = true; w.add("a", { turn: running("A"), own_work: { processes: 0, child_results: 0, tasks: 0 } });
  const c = w.caller(); await c.call();
  w.set("a", { turn: idle }); // the rollout is written late
  for (let i = 0; i < 3 && c.held.get("a").turn.state !== "idle"; i++) await c.call(8000);
  assert.deepEqual(c.held.get("a").turn, idle);
});

test("a turn unreadable once keeps its row; unreadable again 5 s later it is null", { timeout: 20_000 }, async t => {
  const w = world(t); w.add("a", { turn: running("A") });
  const c = w.caller(); await c.call();
  w.set("a", { turn: null }); w.touch("a");
  const kept = await c.call(1000);
  assert.deepEqual([kept.sessions, c.held.get("a").turn.turn_id], [[], "A"]);
  w.slow = 100; // the own-work clock then comes due before the re-read's: an answer with the kept turn arrives first
  // The own-work count, read on its own 5 s beat, can answer first with the kept turn.
  for (let i = 0; i < 3 && c.held.get("a").turn !== null; i++) await c.call(8000);
  assert.equal(c.held.get("a").turn, null);
});

test("a turn not readable on a new launch of the same name is not filled from the old launch", { timeout: 20_000 }, async t => {
  const w = world(t); w.add("a", { turn: running("A") });
  const c = w.caller(); await c.call();
  w.remove("a"); w.add("a", { launch_id: "l2", turn: null });
  await c.call();
  assert.deepEqual([c.held.get("a").launch_id, c.held.get("a").turn], ["l2", null]);
});

test("a change first found by another caller's full read ends the wait", { timeout: 20_000 }, async t => {
  const w = world(t); w.add("a");
  const c = w.caller(); await c.call();
  const waiting = c.call(5000), from = performance.now();
  w.set("a", { current_command: "bash" }); // no file changes: only a full read shows it
  await w.caller().call();
  assert.deepEqual(names(await waiting), ["a"]);
  assert.ok(performance.now() - from < 2000);
});

test("own work that changes without a file is found, and a process that ends is a reason once", { timeout: 30_000 }, async t => {
  const w = world(t); w.add("a", { turn: running("A"), own_work: { processes: 0, child_results: 0, tasks: 0 } });
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"]);
  t.after(() => child.kill("SIGKILL"));
  w.pids.set("a", [child.pid]);
  const c = w.caller(); await c.call();
  w.own.set("a", { processes: 1, child_results: 0, tasks: 0 });
  await c.call(8000);
  assert.equal(c.held.get("a").own_work.processes, 1);
  w.set("a", { current_command: "vanished", turn: idle });
  w.pids.delete("a");
  child.kill("SIGKILL");
  await c.call(4000);
  assert.equal(c.held.get("a").current_command, "vanished");
  w.reads.length = 0;
  await c.call(300);
  assert.deepEqual(w.reads, []);
});

test("closed seats are gone, also an unreadable one; a name closed and launched again is in sessions only", { timeout: 20_000 }, async t => {
  const w = world(t); w.add("a"); w.add("b"); w.add("c");
  w.unreadable.add("b");
  const c = w.caller();
  assert.deepEqual((await c.call()).unreadable_sessions, ["b"]);
  w.remove("b");
  const left = await c.call();
  assert.deepEqual([left.gone, left.unreadable_sessions], [["b"], []]);
  w.remove("a"); w.add("a", { launch_id: "l2" });
  const again = await c.call();
  assert.deepEqual([names(again), again.gone, again.sessions[0].launch_id], [["a"], [], "l2"]);
  w.set("c", { harness: null }); w.record("c");
  const plain = await c.call();
  assert.deepEqual([names(plain), plain.sessions[0].harness], [["c"], null]);
});

test("a new Aiterm process or an unknown cursor answers the whole list; a cancelled call keeps the cursor", { timeout: 20_000 }, async t => {
  const w = world(t); w.add("a");
  const c = w.caller(); await c.call();
  const cursor = c.cursor;
  const abort = new AbortController(); setTimeout(() => abort.abort(), 100);
  assert.deepEqual((await c.call(30_000, abort.signal)).sessions, []);
  assert.equal(c.cursor, cursor);
  const restarted = w.caller(w.fresh()); restarted.cursor = cursor;
  const full = await restarted.call();
  assert.deepEqual([full.full, names(full)], [true, ["a"]]);
});

test("a list that cannot be read fails the waiting call, and the next one reads in full", { timeout: 20_000 }, async t => {
  const w = world(t); w.add("a");
  const c = w.caller(); await c.call();
  const waiting = c.call(10_000);
  w.fail = true; w.touch("a");
  await assert.rejects(waiting, /no list/);
  w.fail = false;
  assert.equal((await c.call()).full, true);
});
