// An idle completion wait reads when the seat's files change, not on a clock (docs/architecture/main-thread-waits.md "Completion waits").
import "./seat-env.mjs"; // 最初のimportに置く（ADR 0121）
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { core, skipAgentDone, readAgentMeta, markFakeAgentReady, invokeClaudeStopHook } from "./core-agent-support.mjs";
import { agentMetadataPath } from "../dist/agent-shared.js";
import { claudeSessionTranscriptPath } from "../dist/harnesses/claude.js";

const sleep = ms => new Promise(done => setTimeout(done, ms));

/** A running turn and one wait on it; rounds() counts the wait's looks at the seat's record. */
async function waiting(t, extra, run) {
  const [sid] = await core.openAgent("claude", { agent_done: true });
  try {
    await markFakeAgentReady(sid, "claude");
    const receipt = await core.dispatchAgentTurn(sid, "INPUT_S");
    const meta = readAgentMeta(sid);
    const record = agentMetadataPath(sid, meta.launch_id);
    const real = fs.existsSync;
    let looks = 0;
    t.mock.method(fs, "existsSync", file => { if (file === record) looks++; return real(file); });
    syncBuiltinESMExports();
    const abort = new AbortController();
    const done = core.observeAgentDone(sid, { cursor: receipt.event_cursor, signal: abort.signal, timeout: 20, ...extra(receipt) })
      .then(result => ({ result, at: performance.now() }), error => ({ error, at: performance.now() }));
    await sleep(500);
    const before = looks;
    await sleep(1000);
    assert.ok(looks - before <= 1, `an idle wait looked ${looks - before} times in one second`);
    const started = performance.now();
    await run({ sid, meta, receipt, abort });
    const end = await done;
    assert.ok(end.at - started < 10_000, "the change ended the wait, not the deadline");
    return end;
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    core.closeSession(sid);
  }
}
// agent_wait waits with a limit; the parent-delivery watch waits without one, with a signal.
const waits = { agent_wait: () => ({}), "parent-delivery": () => ({ timeout: Infinity }) };

for (const [label, extra] of Object.entries(waits)) {
  test(`${label}: an idle wait does not re-read, and a new event ends it`, { skip: skipAgentDone }, async t => {
    const end = await waiting(t, extra, ({ meta }) => { assert.equal(invokeClaudeStopHook(meta, "answer", meta.vendor_session_id).status, 0); });
    assert.equal(end.result.outcome, "done");
  });

  test(`${label}: a transcript error line ends an idle wait`, { skip: skipAgentDone }, async t => {
    const end = await waiting(t, extra, ({ meta }) => {
      const transcript = claudeSessionTranscriptPath(meta);
      fs.mkdirSync(transcript.slice(0, transcript.lastIndexOf("/")), { recursive: true });
      fs.appendFileSync(transcript, JSON.stringify({ type: "assistant", isApiErrorMessage: true, error: "server_error", apiErrorStatus: 500,
        sessionId: meta.vendor_session_id, uuid: "00000000-0000-4000-8000-000000000002", timestamp: new Date().toISOString(),
        message: { role: "assistant", content: [{ type: "text", text: "API Error: 500 boom" }] } }) + "\n");
    });
    assert.equal(end.result.outcome, "error");
  });

  test(`${label}: closing the seat ends an idle wait`, { skip: skipAgentDone }, async t => {
    const end = await waiting(t, extra, ({ sid }) => { core.closeSession(sid); });
    assert.equal(end.result.outcome, "closed");
  });

  test(`${label}: an abort ends an idle wait`, { skip: skipAgentDone }, async t => {
    const end = await waiting(t, extra, ({ abort }) => { abort.abort(); });
    assert.equal(end.error?.name, "AbortError");
  });
}

test("a replaced input ends an idle wait", { skip: skipAgentDone }, async t => {
  const end = await waiting(t, receipt => ({ input_id: receipt.input_id }), async ({ sid, meta }) => {
    assert.equal(invokeClaudeStopHook(meta, "answer", meta.vendor_session_id).status, 0);
    await core.sendAgentMessage(sid, "NEXT");
  });
  assert.ok(end.result?.outcome === "done" || end.error?.message.startsWith("AGENT_WAIT_INPUT_CHANGED"), String(end.error ?? end.result.outcome));
});
