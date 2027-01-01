import "./seat-env.mjs"; // 最初のimportに置く（ADR 0121）
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { core, skipAgentDone } from "./core-agent-support.mjs";
import { agentFixtureShellCommand } from "./agent-fixture-shell.mjs";

const { resolveClaudeConfigurationRoot } = await import("../dist/claude-config-root.js");
const { setPrivateEnv } = await import("../dist/private-env.js");
const { readAgentResumeRecipe } = await import("../dist/agent-lifecycle.js");
const { loadAgentMetadata } = await import("../dist/agent-metadata-reader.js");

// remote-terminal.md R25: a terminal-bound seat reads its current route back from AITERM_SEAT_FORWARD_PORT.
const skip = skipAgentDone ?? (process.platform === "win32" ? "POSIX fake CLI" : false);
const NAME = "AITERM_SEAT_FORWARD_PORT";

async function launchAndResume(t, session, { envVars, ports }) {
  const { spawnSync } = await import("node:child_process");
  const { SOCK, resolveTmux } = await import("../dist/tmux-runtime.js");
  const base = fs.realpathSync(fs.mkdtempSync(path.join(process.env.TMPDIR, "seat-forward-port-")));
  const seen = path.join(base, "seen");
  const bin = path.join(base, "claude.sh");
  fs.writeFileSync(bin, ["#!/bin/sh",
    "if [ \"$1\" = auth ]; then printf '{\"loggedIn\":true}\\n'; exit 0; fi",
    `printf '%s\\n' "${"$"}{${NAME}-unset}" >> '${seen}'`,
    "case \"$*\" in *--resume*) printf 'Claude Code\\n\\n✻ Working… (esc to interrupt)\\n';; *) printf 'Claude Code\\n\\n────────────\\n❯ \\n────────────\\n';; esac",
    agentFixtureShellCommand, ":", ""].join("\n"), { mode: 0o700 });
  const saved = process.env.CLAUDE_BIN;
  process.env.CLAUDE_BIN = bin;
  t.after(() => { if (saved === undefined) delete process.env.CLAUDE_BIN; else process.env.CLAUDE_BIN = saved; fs.rmSync(base, { recursive: true, force: true }); });
  const lines = () => (fs.existsSync(seen) ? fs.readFileSync(seen, "utf8").trim().split("\n") : []);
  const waitFor = async count => { for (const until = Date.now() + 10000; Date.now() < until && lines().length < count;) await new Promise(r => setTimeout(r, 50)); };
  const recipes = [];
  const [first, ...later] = ports;
  if (first !== undefined) setPrivateEnv({ [NAME]: first });
  await core.openAgent("claude", { session_name: session, agent_done: true, cwd: base, model: "fixture", reasoning_effort: "high",
    ...(envVars ? { env_vars: envVars } : {}), claude_root: resolveClaudeConfigurationRoot(path.join(process.env.HOME, ".claude")) });
  try {
    await waitFor(1);
    for (const until = Date.now() + 10000; Date.now() < until && core.observeSession(session).state !== "idle";) await new Promise(r => setTimeout(r, 50));
    for (const [index, port] of later.entries()) {
      setPrivateEnv({ [NAME]: port });
      assert.equal(spawnSync(resolveTmux(), ["-S", SOCK, "kill-session", "-t", session]).status, 0);
      await core.openAgentWithInitialPrompt("claude", { session_name: session, require_existing_resume: true, ready_timeout: 5000,
        ...(envVars ? { env_vars: envVars } : {}) });
      await waitFor(index + 2);
      recipes.push(readAgentResumeRecipe(loadAgentMetadata(session)));
    }
    return { seen: lines(), recipes };
  } finally { core.closeSession(session); }
}

// Order matters: the private line of one process is only added to, so the seat without it comes first.
test("a seat saved without a route back gets the port at resume, and the new one when it changes; the recipe never holds it", { skip, timeout: 60000 }, async t => {
  const run = await launchAndResume(t, "seat_port_private", { ports: [undefined, "41001", "41002"] });
  assert.deepEqual(run.seen, ["unset", "41001", "41002"]);
  for (const recipe of run.recipes) assert.equal(Object.hasOwn(recipe.environment, NAME), false);
});

test("a fresh terminal-bound launch passes the port to the seat without saving it", { skip, timeout: 60000 }, async t => {
  const run = await launchAndResume(t, "seat_port_fresh", { ports: ["41003", "41004"] });
  assert.deepEqual(run.seen, ["41003", "41004"]);
  assert.equal(Object.hasOwn(run.recipes[0].environment, NAME), false);
});

test("R30: a seat that lists the name in env_vars keeps it in the recipe with the new value", { skip, timeout: 60000 }, async t => {
  const run = await launchAndResume(t, "seat_port_env_vars", { envVars: [NAME], ports: ["41005", "41006"] });
  assert.deepEqual(run.seen, ["41005", "41006"]);
  assert.equal(run.recipes[0].environment[NAME], "41006");
});
