import "./seat-env.mjs"; // 最初のimportに置く（ADR 0121）
// Windows: agent_auth starts the official CLI as the pane's process. Typed input loses characters while MSYS2 bash starts.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const windows = { skip: process.platform !== "win32" || spawnSync("psmux", ["-V"]).status !== 0 ? "Windows psmux only" : false, timeout: 90_000 };
const root = fs.mkdtempSync(path.join(os.tmpdir(), "aws-"));
process.env.HOME = root;
const core = await import("../dist/core.js");
const { tmuxCommand } = await import("../dist/tmux-runtime.js");
const sessions = [];
after(() => {
  for (const name of sessions) { try { core.closeSession(name); } catch { /* gone */ } }
  fs.rmSync(root, { recursive: true, force: true });
});

/** A fake official CLI as a bash script, in a folder whose name has a space and "&". $d is that folder. */
function cli(envName, body) {
  const dir = path.join(fs.mkdtempSync(path.join(root, "cli-")), "a b&c");
  fs.mkdirSync(dir);
  const d = dir.replaceAll("\\", "/");
  const bin = path.join(dir, "cli");
  fs.writeFileSync(bin, `#!/bin/bash\nd='${d}'\n${body}\n`);
  process.env[envName] = bin;
  return { dir, has: file => fs.existsSync(path.join(dir, file)), flag: file => fs.writeFileSync(path.join(dir, file), "") };
}

const auth = async (kind, action, options = {}) => {
  const out = await core.authenticateAgent(kind, { action, ...options });
  if (out.session_id) sessions.push(out.session_id);
  return out;
};
async function until(kind, session_id, done, options = {}) {
  let out;
  for (const deadline = Date.now() + 30_000; Date.now() < deadline; await new Promise(next => setTimeout(next, 200))) {
    out = await core.authenticateAgent(kind, { action: "status", session_id, ...options });
    if (done(out)) return out;
  }
  assert.fail(JSON.stringify(out));
}
/** On a refused input, prints the pane process, its descendants and the CLI's parent chain. */
async function rows(binding, call) {
  try { return await call(); } catch (error) {
    const { readRuntimeProcesses, processSubtree } = await import("../dist/process-runtime.js");
    const all = readRuntimeProcesses(), byPid = new Map(all.map(row => [row.pid, row]));
    const line = row => [row.pid, row.parent_pid, row.command.slice(0, 90)];
    const chains = all.filter(row => /a b&c/.test(row.command) && !/psmux/.test(row.command)).map(row => {
      const chain = [];
      for (let at = row; at && chain.length < 8; at = byPid.get(at.parent_pid)) chain.push(line(at));
      return chain;
    });
    const pane = tmuxCommand(true, "display-message", "-p", "-t", binding.session_id, "#{pane_id} #{pane_pid} #{pid}").stdout.trim();
    console.log("ROWS " + JSON.stringify({ binding_pane_pid: binding.pane_pid, now: pane, pane_row: byPid.has(binding.pane_pid) ? line(byPid.get(binding.pane_pid)) : null,
      subtree: processSubtree(all, binding.pane_pid).map(line), children: all.filter(row => row.parent_pid === binding.pane_pid).map(line), chains }));
    throw error;
  }
}
const shown = pattern => out => pattern.test(out.terminal?.screen ?? "");
const panes = session => tmuxCommand(true, "list-panes", "-s", "-t", session, "-F", "#{pane_id}").stdout.trim().split(/\r?\n/).length;
/** input and respond need the binding; without it they are silently skipped. */
const bound = (out, session) => {
  assert.ok(out.auth_ui.binding, JSON.stringify(out));
  assert.equal(panes(session), 1);
};

const cursor = `if [ "$1" = status ]; then
  if [ -f "$d/state" ]; then echo "Logged in as x@example.com"; exit 0; fi
  echo "Not logged in"; exit 1
fi
printf 'args=%s\\nmark=%s\\nPaste the code: ' "$*" "$AWS_TEST_MARK"
IFS= read -r code || exit 1
if [ "$code" = good ]; then touch "$d/state"; exit 0; fi
printf '\\nerror: bad code\\n'
exit 3`;

test("sign-in start: not typed, args and env_vars intact, screen size kept, input reaches the CLI", windows, async () => {
  cli("CURSOR_AGENT_BIN", cursor);
  process.env.AWS_TEST_MARK = 'a b&"c"';
  const start = async () => {
    const out = await auth("cursor", "start", { cwd: root, env_vars: ["AWS_TEST_MARK"] });
    return until("cursor", out.session_id, shown(/Paste the code:/));
  };
  const input = (out, text) => rows(out.auth_ui.binding, () => auth("cursor", "input", { session_id: out.session_id, text, submit: true }));

  const first = await start();
  assert.match(first.terminal.screen, /args=login/);
  assert.match(first.terminal.screen, /mark=a b&"c"/);
  // A typed command stays on the screen as the shell echoes it; a started one never appears.
  assert.doesNotMatch(first.terminal.screen, /exec env/);
  assert.deepEqual([first.terminal.cols, first.terminal.rows], [120, 40]);
  bound(first, first.session_id);
  await input(first, "wrong");
  const failed = await until("cursor", first.session_id, out => out.status === "failed");
  assert.match(failed.terminal.screen, /error: bad code/);

  const second = await start();
  await input(second, "good");
  await until("cursor", second.session_id, out => out.status === "authenticated");
});

// psmux 3.3.8 always reports pane_dead_status 0, so the official status decides, not the number.
test("a CLI that fails at once gives failed with its last screen readable", windows, async () => {
  cli("CURSOR_AGENT_BIN", `if [ "$1" = status ]; then echo "Not logged in"; exit 1; fi
echo 'boom: cannot start'
exit 3`);
  const out = await auth("cursor", "start", { cwd: root });
  const failed = out.status === "failed" ? out : await until("cursor", out.session_id, next => next.status === "failed");
  assert.match(failed.terminal.screen, /boom: cannot start/);
});

test("Claude onboarding restarts the CLI once in the same session", windows, async () => {
  cli("CLAUDE_BIN", `if [ "$1" = auth ] && [ "$2" = status ]; then
  if [ -f "$d/state" ]; then echo '{"loggedIn":true}'; exit 0; fi
  echo '{"loggedIn":false}'; exit 1
fi
if [ "$#" = 0 ]; then
  printf 'Claude Code\\nChoose the text style that looks best with your terminal\\n❯ 1. Dark mode\\n'
  while IFS= read -r reply; do printf '\\033[2J\\033[HClaude Code\\n❯\\n'; done
  exit 0
fi
printf 'Open https://claude.ai/device\\n'
IFS= read -r reply || exit 1
touch "$d/state"`);
  const start = await auth("claude", "start", { cwd: root });
  await until("claude", start.session_id, shown(/claude\.ai\/device/));
  core.send(start.session_id, "ok");
  const onboarding = await until("claude", start.session_id, out => out.status === "blocked");
  assert.equal(onboarding.input_required, true);
  bound(onboarding, start.session_id);
  core.sendKey(start.session_id, "Enter");
  const done = await until("claude", start.session_id, out => out.status === "authenticated");
  assert.equal(done.session_id, start.session_id);
});

test("the token wipe leaves a dead pane and no token on screen or in history", windows, async () => {
  const token = "sk-ant-oat01-" + "Ab3_-".repeat(20) + "xyzAA";
  cli("CLAUDE_BIN", `if [ "$1" = auth ]; then echo '{"loggedIn":true}'; exit 0; fi
printf 'Browser did not open? Use the url below to sign in\\nhttps://claude.com/cai/oauth/authorize?code=true&client_id=x&response_type=code&scope=user%%3Ainference&code_challenge=${"c".repeat(43)}&code_challenge_method=S256\\n Paste code here if prompted > '
IFS= read -r reply || exit 1
printf '\\nLong-lived authentication token created successfully!\\n\\nYour OAuth token (valid for 1 year):\\n\\n${token}\\n\\nStore this token securely.\\n'`);
  const mode = { login: "oauth_token", token_file: path.join(root, ".bellteam-accounts", "claude", "2nd", "oauth-token") };
  const start = await auth("claude", "start", { cwd: root, ...mode });
  const prompt = await until("claude", start.session_id, shown(/Paste code here/), mode);
  assert.deepEqual([prompt.terminal.cols, prompt.terminal.rows], [400, 50]);
  bound(prompt, start.session_id);
  core.send(start.session_id, "code");
  const done = await until("claude", start.session_id, out => out.status === "authenticated", mode);
  assert.equal(fs.readFileSync(mode.token_file, "utf8").trim(), token);
  assert.equal(done.session_id, start.session_id);
  await new Promise(next => setTimeout(next, 1000));
  assert.equal(tmuxCommand(true, "display-message", "-p", "-t", start.session_id, "#{pane_dead}").stdout.trim(), "1");
  assert.doesNotMatch(tmuxCommand(true, "capture-pane", "-p", "-J", "-S", "-", "-t", start.session_id).stdout, /sk-ant-oat01-/);
});

// The old logout passes --settings JSON (double quotes); the re-auth runs after the CLI has exited.
const agy = `printf '%s\\n' "$@" >> "$d/argv"
if [ "$1" = models ]; then
  [ -f "$d/account" ] && { printf 'fixture\\tFixture model\\n'; exit 0; }
  echo 'Please sign in to view available models' >&2; exit 1
fi
if [ "$1" = logout ]; then echo 'unknown command "logout"' >&2; exit 1; fi
if [ "$1" = acp ]; then echo 'REAUTH started'; exec cat; fi
if [ -f "$d/account" ]; then
  printf '>\\n? for shortcuts\\n'; IFS= read -r command; rm "$d/account"
  [ -f "$d/exits" ] && exit 0
  printf '\\033[2J\\033[H'
fi
printf 'Select login method:\\n> 1. Google OAuth\\n  2. Use a Google Cloud project\\n'
exec cat`;

test("old Antigravity logout: the CLI is started with its JSON argument intact", windows, async () => {
  const fake = cli("ANTIGRAVITY_BIN", agy);
  fake.flag("account");
  const out = await auth("antigravity", "logout", { cwd: root });
  assert.equal(out.status, "blocked", out.message);
  assert.equal(fake.has("account"), false);
  const argv = fs.readFileSync(path.join(fake.dir, "argv"), "utf8").split(/\r?\n/);
  assert.ok(JSON.parse(argv[argv.indexOf("--settings") + 1]).trustedWorkspaces.length > 0);
});

test("Antigravity re-authentication really runs the CLI after the logout ended it", windows, async () => {
  const fake = cli("ANTIGRAVITY_BIN", agy);
  fake.flag("account");
  fake.flag("exits");
  const start = await auth("antigravity", "start", { cwd: root, relogin: true });
  const ready = start.status === "blocked" ? start : await until("antigravity", start.session_id, out => out.status === "blocked");
  assert.ok(ready.auth_ui.binding && ready.auth_ui.choices.length, JSON.stringify(ready));
  await rows(ready.auth_ui.binding, () => auth("antigravity", "respond", { session_id: start.session_id, expected_binding: ready.auth_ui.binding,
    expected_prompt_digest: ready.auth_ui.prompt_digest, response: { kind: "choice", id: ready.auth_ui.choices[0].id } }));
  // respond reached the CLI: it read /logout and removed the account.
  const again = await until("antigravity", start.session_id, shown(/REAUTH started/));
  assert.equal(fake.has("account"), false);
  bound(again, start.session_id);
});
