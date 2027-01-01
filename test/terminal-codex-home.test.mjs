import "./seat-env.mjs"; // 最初のimportに置く（ADR 0121）
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { core, skipAgentDone, markFakeAgentReady, readAgentMeta, appendCodexTranscript, scheduleCodexDone } from "./core-agent-support.mjs";

const { setPrivateEnv } = await import("../dist/private-env.js");

// remote-terminal.md "Harness home of a launch": a terminal hands CODEX_HOME over on the private line only.
test("a Codex home given only on the private line is recorded, and the wait ends on the rollout there", { skip: skipAgentDone }, async () => {
  const home = fs.mkdtempSync(path.join(process.env.TMPDIR, "private-codex-home-"));
  delete process.env.CODEX_HOME;
  setPrivateEnv({ CODEX_HOME: home });
  const [sid] = await core.openAgent("codex", { agent_done: true, env_vars: ["CODEX_HOME"] });
  try {
    const meta = readAgentMeta(sid);
    assert.equal(meta.codex_home, home);
    await markFakeAgentReady(sid, "codex");
    const receipt = await core.dispatchAgentTurn(sid, "echo AGENT_DONE_BODY");
    // Written where the seat was started, not where the record says.
    scheduleCodexDone({ ...meta, codex_home: home });
    const observation = await core.observeAgentDone(sid, { cursor: receipt.event_cursor, timeout: 3 });
    assert.equal(observation.outcome, "done");
  } finally { core.closeSession(sid); fs.rmSync(home, { recursive: true, force: true }); }
});

test("Claude and Grok homes given on the private line are read the same way", async () => {
  const { claudeConfigDir } = await import("../dist/harnesses/claude.js");
  const { realGrokHome } = await import("../dist/harnesses/grok.js");
  const claude = path.resolve(process.env.TMPDIR, "private-claude"), grok = path.resolve(process.env.TMPDIR, "private-grok");
  setPrivateEnv({ CLAUDE_CONFIG_DIR: claude, GROK_HOME: grok });
  assert.equal(claudeConfigDir(), claude);
  assert.equal(realGrokHome(), grok);
});
