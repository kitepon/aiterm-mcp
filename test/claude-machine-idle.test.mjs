import "./seat-env.mjs"; // keep first (ADR 0121)
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { core, readAgentMeta, skipAgentDone } from "./core-agent-support.mjs";
import { loadAgentMetadata } from "../dist/agent-metadata-reader.js";
import { claudeControlRequest } from "../dist/claude-machine-stream.js";
import { agentMetadataPath } from "../dist/agent-shared.js";
import { SOCK, resolveTmux } from "../dist/tmux-runtime.js";
import { spawnSync } from "node:child_process";

const skip = skipAgentDone ?? (process.platform === "win32" ? "POSIX fake CLI" : false);

test("a resumed claude-machine seat is hibernated with control lines only, and kept once a user line was sent",
  { skip, timeout: 90000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR, "clm-idle-")), bin = path.join(dir, "fake-claude.mjs");
  fs.writeFileSync(bin, [`#!${process.execPath}`,
    `import readline from "node:readline";`,
    `const args = process.argv.slice(2);`,
    `if (args.includes("--version")) { console.log("2.1.332 (Claude Code)"); process.exit(0); }`,
    `if (args[0] === "auth") { console.log('{"loggedIn":true}'); process.exit(0); }`,
    `const send = o => process.stdout.write(JSON.stringify(o) + "\\n");`,
    `readline.createInterface({ input: process.stdin }).on("line", line => { const m = JSON.parse(line);`,
    `  if (m.type === "control_request") send({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response: m.request?.subtype === "get_settings" ? { applied: { model: "claude-opus-4-6", effort: "low" } } : {} } }); });`,
  ].join("\n"), { mode: 0o700 });
  const saved = process.env.CLAUDE_BIN, name = "claude_machine_resumed_idle";
  process.env.CLAUDE_BIN = bin;
  t.after(() => { if (saved === undefined) delete process.env.CLAUDE_BIN; else process.env.CLAUDE_BIN = saved; core.closeSession(name); fs.rmSync(dir, { recursive: true, force: true }); });
  core.openAgent("claude", { session_name: name, agent_done: true, cwd: dir, model: "fixture", reasoning_effort: "high", claude_harness: "claude-machine" });
  const first = readAgentMeta(name);
  for (const end = Date.now() + 10000; Date.now() < end && !fs.existsSync(agentMetadataPath(name, first.launch_id)); ) await new Promise(r => setTimeout(r, 50));
  const resume = async () => {
    await core.openAgentWithInitialPrompt("claude", { session_name: name, require_existing_resume: true, ready_timeout: 20000 });
    return loadAgentMetadata(name);
  };
  assert.equal(spawnSync(resolveTmux(), ["-S", SOCK, "kill-session", "-t", name]).status, 0);
  const resumed = await resume();
  assert.equal(resumed.resumed_from, first.launch_id);
  await claudeControlRequest(resumed, { subtype: "get_settings" });
  assert.equal((await core.hibernateAgentSession(name)).outcome, "hibernated");

  const again = await resume();
  assert.equal(again.resumed_from, resumed.launch_id);
  assert.equal(again.vendor_session_id, first.vendor_session_id);
  await core.streamSend(name, [{ type: "user", message: { role: "user", content: "hello" } }]);
  await assert.rejects(core.hibernateAgentSession(name), /AGENT_BUSY|AGENT_HIBERNATE_UNAVAILABLE/);
  assert.equal(loadAgentMetadata(name).launch_id, again.launch_id);
});
