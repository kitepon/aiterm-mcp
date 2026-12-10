import "./seat-env.mjs"; // keep first (ADR 0121)
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { core, readAgentMeta, skipAgentDone } from "./core-agent-support.mjs";

const REFUSAL = { type: "result", subtype: "error_during_execution", is_error: true, num_turns: 0, terminal_reason: null,
  errors: ["Failed to resume session: This session was started in Code Mode (experimental), which isn't available because Claude Code couldn't read your organization's settings or policy (starting Claude Code again may help), so it can't be resumed."] };

test("a claude-machine resume that ends on the policy-read refusal answers AGENT_RESUME_FAILED with phase, readiness and the vendor reason, and writes the same reason to resume-failure.json",
  { skip: skipAgentDone ?? (process.platform === "win32" ? "POSIX fake CLI" : false), timeout: 90000 }, async (t) => {
  const { spawnSync } = await import("node:child_process");
  const { SOCK, resolveTmux } = await import("../dist/tmux-runtime.js");
  const { agentMetadataPath } = await import("../dist/agent-shared.js");
  const { loadAgentMetadata } = await import("../dist/agent-metadata-reader.js");
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR, "clm-resume-reason-"));
  const bin = path.join(dir, "fake-claude.mjs");
  fs.writeFileSync(bin, [`#!${process.execPath}`,
    `import readline from "node:readline";`,
    `const args = process.argv.slice(2);`,
    `if (args.includes("--version")) { console.log("2.1.332 (Claude Code)"); process.exit(0); }`,
    `if (args[0] === "auth") { console.log('{"loggedIn":true}'); process.exit(0); }`,
    `const send = o => process.stdout.write(JSON.stringify(o) + "\\n");`,
    `if (args.includes("--resume")) { send(${JSON.stringify(REFUSAL)}); process.exit(1); }`,
    `readline.createInterface({ input: process.stdin }).on("line", line => { let m; try { m = JSON.parse(line); } catch { return; }`,
    `  if (m.type === "control_request") send({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response: m.request?.subtype === "get_settings" ? { applied: { model: "claude-opus-4-6", effort: "low" } } : {} } }); });`,
  ].join("\n"), { mode: 0o700 });
  const saved = process.env.CLAUDE_BIN;
  process.env.CLAUDE_BIN = bin;
  t.after(() => { if (saved === undefined) delete process.env.CLAUDE_BIN; else process.env.CLAUDE_BIN = saved; });
  const name = "claude_machine_reason";
  core.openAgent("claude", { session_name: name, agent_done: true, cwd: dir, model: "fixture", reasoning_effort: "high", claude_harness: "claude-machine" });
  try {
    const first = readAgentMeta(name);
    for (const until = Date.now() + 10000; Date.now() < until && !fs.existsSync(agentMetadataPath(name, first.launch_id)); ) await new Promise(r => setTimeout(r, 50));
    assert.equal(spawnSync(resolveTmux(), ["-S", SOCK, "kill-session", "-t", name]).status, 0);
    await assert.rejects(core.openAgentWithInitialPrompt("claude", { session_name: name, require_existing_resume: true, ready_timeout: 20000 }), error => {
      assert.match(error.message, /^AGENT_RESUME_FAILED: /);
      const failure = error.resumeFailure;
      assert.equal(failure.code, "AGENT_RESUME_FAILED");
      assert.equal(failure.phase, "readiness");
      assert.equal(failure.readiness.status, "blocked"); // the host is still restarting claude when the readiness wait ends: not exited
      assert.equal(failure.vendor_reason.harness, "claude-machine");
      assert.equal(failure.vendor_reason.result.subtype, "error_during_execution");
      assert.equal(failure.vendor_reason.result.num_turns, 0);
      assert.equal(failure.vendor_reason.result.errors, REFUSAL.errors[0]);
      assert.equal(failure.vendor_reason.machine_state, "starting");
      assert.equal(failure.vendor_reason.machine_exited, false);
      assert.ok(failure.vendor_reason.startup_error_results >= 4, "the host kept restarting past the old 2-retry cap");
      return true;
    });
    const next = loadAgentMetadata(name);
    const record = JSON.parse(fs.readFileSync(agentMetadataPath(name, next.launch_id).replace(/\.agent\.json$/, ".resume-failure.json"), "utf8"));
    assert.equal(record.phase, "readiness");
    assert.equal(record.vendor_reason.result.errors, REFUSAL.errors[0]);
  } finally { core.closeSession(name); fs.rmSync(dir, { recursive: true, force: true }); }
});

test("a claude-machine resume with no ready_timeout keeps waiting past 30 s while the host restarts on the policy-read refusal (180 s window)",
  { skip: skipAgentDone ?? (process.platform === "win32" ? "POSIX fake CLI" : false), timeout: 120000 }, async (t) => {
  const { spawnSync } = await import("node:child_process");
  const { SOCK, resolveTmux } = await import("../dist/tmux-runtime.js");
  const { agentMetadataPath } = await import("../dist/agent-shared.js");
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR, "clm-resume-window-"));
  const bin = path.join(dir, "fake-claude.mjs"), first = path.join(dir, "first");
  // The resume is refused for its first 20 s; the host's restarts (1+2+4+8+16 s) reach the 31 s one, past the 30 s default wait.
  fs.writeFileSync(bin, [`#!${process.execPath}`,
    `import fs from "node:fs";`,
    `import readline from "node:readline";`,
    `const args = process.argv.slice(2);`,
    `if (args.includes("--version")) { console.log("2.1.332 (Claude Code)"); process.exit(0); }`,
    `if (args[0] === "auth") { console.log('{"loggedIn":true}'); process.exit(0); }`,
    `const send = o => process.stdout.write(JSON.stringify(o) + "\\n");`,
    `if (args.includes("--resume")) { const f = ${JSON.stringify(first)}; if (!fs.existsSync(f)) fs.writeFileSync(f, String(Date.now()));`,
    `  if (Date.now() - Number(fs.readFileSync(f, "utf8")) < 20000) { send(${JSON.stringify(REFUSAL)}); process.exit(1); } }`,
    `readline.createInterface({ input: process.stdin }).on("line", line => { let m; try { m = JSON.parse(line); } catch { return; }`,
    `  if (m.type === "control_request") send({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response: m.request?.subtype === "get_settings" ? { applied: { model: "claude-opus-4-6", effort: "low" } } : {} } }); });`,
  ].join("\n"), { mode: 0o700 });
  const saved = process.env.CLAUDE_BIN;
  process.env.CLAUDE_BIN = bin;
  t.after(() => { if (saved === undefined) delete process.env.CLAUDE_BIN; else process.env.CLAUDE_BIN = saved; });
  const name = "claude_machine_window";
  core.openAgent("claude", { session_name: name, agent_done: true, cwd: dir, model: "fixture", reasoning_effort: "high", claude_harness: "claude-machine" });
  try {
    const meta = readAgentMeta(name);
    for (const until = Date.now() + 10000; Date.now() < until && !fs.existsSync(agentMetadataPath(name, meta.launch_id)); ) await new Promise(r => setTimeout(r, 50));
    assert.equal(spawnSync(resolveTmux(), ["-S", SOCK, "kill-session", "-t", name]).status, 0);
    await core.openAgentWithInitialPrompt("claude", { session_name: name, require_existing_resume: true }); // rejects with AGENT_RESUME_FAILED after 30 s without the window
    assert.ok(Date.now() - Number(fs.readFileSync(first, "utf8")) > 30000, "the resume really took longer than the default 30 s wait");
  } finally { core.closeSession(name); fs.rmSync(dir, { recursive: true, force: true }); }
});
