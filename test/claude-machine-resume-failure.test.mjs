import "./seat-env.mjs"; // keep first (ADR 0121)
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { core, readAgentMeta, skipAgentDone } from "./core-agent-support.mjs";
import { loadAgentMetadata } from "../dist/agent-metadata-reader.js";

const REFUSAL = { type: "result", subtype: "error_during_execution", is_error: true, num_turns: 0, terminal_reason: null,
  errors: ["Failed to resume session: This session was started in Code Mode (experimental), which isn't available because Claude Code couldn't read your organization's settings or policy (starting Claude Code again may help), so it can't be resumed."] };

// A fake claude: refuses the --resume for `refuseMs`, then either comes up (default) or ends with another error (`thenExit`).
function fakeClaude(dir, refuseMs, thenExit = false) {
  const bin = path.join(dir, "fake-claude.mjs"), first = path.join(dir, "first");
  fs.writeFileSync(bin, [`#!${process.execPath}`,
    `import fs from "node:fs";`,
    `import readline from "node:readline";`,
    `const args = process.argv.slice(2);`,
    `if (args.includes("--version")) { console.log("2.1.332 (Claude Code)"); process.exit(0); }`,
    `if (args[0] === "auth") { console.log('{"loggedIn":true}'); process.exit(0); }`,
    `const send = o => process.stdout.write(JSON.stringify(o) + "\\n");`,
    `if (args.includes("--resume")) { const f = ${JSON.stringify(first)}; if (!fs.existsSync(f)) fs.writeFileSync(f, String(Date.now()));`,
    `  if (Date.now() - Number(fs.readFileSync(f, "utf8")) < ${refuseMs}) { send(${JSON.stringify(REFUSAL)}); process.exit(1); }`,
    `  ${thenExit ? 'send({ type: "result", subtype: "error_during_execution", is_error: true, num_turns: 0, errors: ["some other failure"] }); process.exit(1);' : ""} }`,
    `readline.createInterface({ input: process.stdin }).on("line", line => { let m; try { m = JSON.parse(line); } catch { return; }`,
    `  if (m.type === "control_request") send({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response: m.request?.subtype === "get_settings" ? { applied: { model: "claude-opus-4-6", effort: "low" } } : {} } }); });`,
  ].join("\n"), { mode: 0o700 });
  return bin;
}

async function hibernatedSeat(t, name, refuseMs, thenExit) {
  const { spawnSync } = await import("node:child_process");
  const { SOCK, resolveTmux } = await import("../dist/tmux-runtime.js");
  const { agentMetadataPath } = await import("../dist/agent-shared.js");
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR, "clm-pending-"));
  const saved = process.env.CLAUDE_BIN;
  process.env.CLAUDE_BIN = fakeClaude(dir, refuseMs, thenExit);
  t.after(() => { if (saved === undefined) delete process.env.CLAUDE_BIN; else process.env.CLAUDE_BIN = saved; core.closeSession(name); fs.rmSync(dir, { recursive: true, force: true }); });
  await core.openAgent("claude", { session_name: name, agent_done: true, cwd: dir, model: "fixture", reasoning_effort: "high", claude_harness: "claude-machine" });
  const first = readAgentMeta(name);
  for (const until = Date.now() + 10000; Date.now() < until && !fs.existsSync(agentMetadataPath(name, first.launch_id)); ) await new Promise(r => setTimeout(r, 50));
  assert.equal(spawnSync(resolveTmux(), ["-S", SOCK, "kill-session", "-t", name]).status, 0);
  const attemptFile = agentMetadataPath(name, first.launch_id).replace(/\.agent\.json$/, ".resume-attempt.json");
  return { dir, first, attemptFile, attempt: () => JSON.parse(fs.readFileSync(attemptFile, "utf8")) };
}

async function until(cond, ms) { for (const end = Date.now() + ms; Date.now() < end; await new Promise(r => setTimeout(r, 250))) if (cond()) return true; return false; }
const skip = skipAgentDone ?? (process.platform === "win32" ? "POSIX fake CLI" : false);

test("a claude-machine resume still refused on the policy-read when the readiness wait ends is pending, not failed: seat open, attempt resuming, input refused, no prompt sent",
  { skip, timeout: 90000 }, async (t) => {
  const { agentMetadataPath } = await import("../dist/agent-shared.js");
  const name = "claude_machine_pending";
  const s = await hibernatedSeat(t, name, 3_600_000);
  const result = await core.openAgentWithInitialPrompt("claude", { session_name: name, require_existing_resume: true, ready_timeout: 6000 });
  assert.deepEqual(result[4], { status: "not_sent", reason: "resume_pending", turn_started: false });
  assert.deepEqual(result[5], { status: "pending", reason: "policy_refusal_retrying" });
  assert.equal(result[2], null); assert.equal(result[3], null);
  assert.equal(s.attempt().state, "resuming");
  assert.ok(core.sessionExists?.(name) ?? true);
  const next = loadAgentMetadata(name);
  assert.notEqual(next.launch_id, s.first.launch_id);
  await assert.rejects(core.dispatchAgentTurn(name, "NEVER_BODY", { raw: true, ready_timeout: 2000 }), error => {
    assert.match(error.message, /^AGENT_RESUME_PENDING: /);
    assert.deepEqual(error.resumePending, { schema: "aiterm.agent-resume-pending.v1", code: "AGENT_RESUME_PENDING", session_id: name, launch_id: next.launch_id,
      input: "not_sent", state: "pending", reason: "policy_refusal_retrying" });
    return true;
  });
  assert.equal(s.attempt().state, "resuming", "pending input does not fail the attempt");
  assert.equal(fs.existsSync(agentMetadataPath(name, next.launch_id).replace(/\.agent\.json$/, ".resume-failure.json")), false, "pending writes no failure record");
});

test("a pending claude-machine resume finishes itself when claude reads the policy: attempt ready, template saved, no second resume",
  { skip, timeout: 120000 }, async (t) => {
  const { agentMetadataPath } = await import("../dist/agent-shared.js");
  const name = "claude_machine_pending_done";
  const s = await hibernatedSeat(t, name, 20000);
  const result = await core.openAgentWithInitialPrompt("claude", { session_name: name, require_existing_resume: true, ready_timeout: 3000 });
  assert.equal(result[5].status, "pending");
  const next = loadAgentMetadata(name);
  assert.ok(await until(() => s.attempt().state === "ready", 90000), "the seat finished the resume by itself");
  assert.equal(loadAgentMetadata(name).launch_id, next.launch_id, "the same launch, no fresh resume");
  assert.ok(fs.existsSync(agentMetadataPath(name, next.launch_id).replace(/\.agent\.json$/, ".resume-template.json")));
  assert.equal(core.observeSession(name).state, "idle");
});

test("a pending claude-machine resume that ends on another error fails: attempt failed, failure record written",
  { skip, timeout: 120000 }, async (t) => {
  const { agentMetadataPath } = await import("../dist/agent-shared.js");
  const name = "claude_machine_pending_fail";
  const s = await hibernatedSeat(t, name, 8000, true);
  const result = await core.openAgentWithInitialPrompt("claude", { session_name: name, require_existing_resume: true, ready_timeout: 3000 });
  assert.equal(result[5].status, "pending");
  const next = loadAgentMetadata(name);
  assert.ok(await until(() => s.attempt().state === "failed", 90000), "another exit fails the attempt");
  const record = JSON.parse(fs.readFileSync(agentMetadataPath(name, next.launch_id).replace(/\.agent\.json$/, ".resume-failure.json"), "utf8"));
  assert.equal(record.phase, "readiness");
});
