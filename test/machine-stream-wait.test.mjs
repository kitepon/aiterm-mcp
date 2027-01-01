// A machine seat's stream wait reads when its files change, not on a clock (docs/architecture/claude-machine-stream.md "Waiting").
import "./seat-env.mjs"; // 最初のimportに置く（ADR 0121）
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { agentsDir } from "../dist/agent-shared.js";
import { readClaudeStream } from "../dist/claude-machine-stream.js";
import { agentClaudeMachineFilePath } from "../dist/harnesses/claude-machine.js";
import { writeMachineStateFile } from "../dist/machine-state-file.js";
import { readWhenChanged } from "../dist/machine-stream-wait.js";

const stateOf = at => ({ schema: "aiterm.claude-machine-state.v1", state: "idle", reason: null, pending: [], input_bytes_consumed: 0, last_result: null, exited: false, at });
/** A seat as its host leaves it: the stream held open for appending, the state replaced by rename. */
function seat(letter, t) {
  fs.mkdirSync(agentsDir(), { recursive: true });
  const s = { aiterm_session: `twait${letter}`, launch_id: letter.repeat(32) };
  const stream = agentClaudeMachineFilePath(s.aiterm_session, s.launch_id, "stream");
  const state = agentClaudeMachineFilePath(s.aiterm_session, s.launch_id, "state");
  const fd = fs.openSync(stream, "w");
  writeMachineStateFile(state, stateOf("t1"), stream);
  t.after(() => fs.closeSync(fd));
  return { s, stream, state, append: line => fs.writeSync(fd, `${line}\n`) };
}
const sleep = ms => new Promise(done => setTimeout(done, ms));

/** A wait that answers once the stream has bytes or the deadline passed, counting its reads. */
function waiting(files, ms) {
  const count = { reads: 0 }, deadline = performance.now() + ms;
  const done = readWhenChanged(files.stream, files.state, deadline, () => {
    count.reads++;
    const size = fs.statSync(files.stream).size;
    return size > 0 || performance.now() >= deadline ? size : undefined;
  });
  return { count, done };
}

test("an idle wait does not re-read, another seat's output does not wake it, and its own new line ends it", async t => {
  const own = seat("a", t), other = seat("b", t);
  const { count, done } = waiting(own, 20_000);
  await sleep(500);
  const idle = count.reads;
  for (let i = 0; i < 5; i++) { other.append(`{"n":${i}}`); await sleep(100); }
  await sleep(500);
  assert.equal(count.reads, idle, "nothing of this seat changed, so nothing was read");
  assert.ok(idle <= 4, `a wait on a clock would have read about five times by now, not ${idle}`);
  const written = performance.now();
  own.append('{"a":1}');
  assert.equal(await done, 8);
  assert.ok(performance.now() - written < 5000, "the new line ended the wait, not the deadline");
});

test("stream_read's wait ends on a line appended through the host's open handle, and on a state change", async t => {
  const files = seat("c", t);
  const first = readClaudeStream(files.s, { wait_ms: 20_000 });
  await sleep(300);
  files.append('{"a":1}');
  const line = await first;
  assert.deepEqual(line.lines, ['{"a":1}']);
  const second = readClaudeStream(files.s, { cursor: line.cursor, wait_ms: 20_000 });
  await sleep(300);
  files.append('{"b":2}');
  const next = await second;
  assert.deepEqual(next.lines, ['{"b":2}']);
  const started = performance.now();
  const third = readClaudeStream(files.s, { cursor: next.cursor, wait_ms: 20_000 });
  await sleep(300);
  writeMachineStateFile(files.state, { ...stateOf("t2"), state: "busy" }, files.stream);
  const changed = await third;
  assert.deepEqual(changed.lines, []);
  assert.equal(changed.state.state, "busy");
  assert.ok(performance.now() - started < 5000, "the state change ended the wait, not the deadline");
});
