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
const { resolveWinPaneShell } = await import("../dist/agent-resolver.js");
const sessions = [];
after(() => {
  for (const name of sessions) { try { core.closeSession(name); } catch { /* gone */ } }
  fs.rmSync(root, { recursive: true, force: true });
});

/**
 * A fake official CLI as a bash script; $d is its folder. By default the CLI is the script itself, in a folder whose name
 * has a space and "&". Tests that send input use {cmd:true}: a .cmd that starts Git Bash with the script. A bare script is
 * an MSYS2 process, which "exec env" leaves without a parent, so the pane's owner check refuses its input; native CLIs
 * (.exe, .cmd) keep the chain. cmd.exe parses the path again, so that folder has no "&" and no space: the status check
 * runs a .cmd through a shell without quoting its own path.
 */
function cli(envName, body, { cmd = false } = {}) {
  const dir = path.join(fs.mkdtempSync(path.join(root, "cli-")), cmd ? "ab" : "a b&c");
  fs.mkdirSync(dir);
  const d = dir.replaceAll("\\", "/");
  let bin = path.join(dir, "cli");
  fs.writeFileSync(bin, `#!/bin/bash\nd='${d}'\n${body}\n`);
  if (cmd) {
    const script = bin.replaceAll("\\", "/");
    bin = path.join(dir, "cli.cmd");
    fs.writeFileSync(bin, `@echo off\r\n"${resolveWinPaneShell("bash")}" "${script}" %*\r\n`);
  }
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
  cli("CURSOR_AGENT_BIN", cursor, { cmd: true });
  process.env.AWS_TEST_MARK = 'a b&"c"';
  // Two names: psmux lists its whole table, so at most one of them can be the first line.
  process.env.AWS_TEST_MORE = "more";
  const start = async () => {
    const out = await auth("cursor", "start", { cwd: root, env_vars: ["AWS_TEST_MARK", "AWS_TEST_MORE"] });
    return until("cursor", out.session_id, shown(/Paste the code:/));
  };
  const input = (session_id, text) => auth("cursor", "input", { session_id, text, submit: true });

  const first = await start();
  assert.match(first.terminal.screen, /args=login/);
  assert.match(first.terminal.screen, /mark=a b&"c"/);
  // A typed command stays on the screen as the shell echoes it; a started one never appears.
  assert.doesNotMatch(first.terminal.screen, /exec env/);
  assert.deepEqual([first.terminal.cols, first.terminal.rows], [120, 40]);
  bound(first, first.session_id);
  await input(first.session_id, "wrong");
  const failed = await until("cursor", first.session_id, out => out.status === "failed");
  assert.match(failed.terminal.screen, /error: bad code/);

  const second = await start();
  bound(second, second.session_id);
  await input(second.session_id, "good");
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
  // The temporary working folder, and so the JSON argument, gets a space and "&" as well as the CLI path.
  const temp = path.join(root, "t m&p");
  fs.mkdirSync(temp);
  const saved = { TEMP: process.env.TEMP, TMP: process.env.TMP };
  Object.assign(process.env, { TEMP: temp, TMP: temp });
  let out;
  try { out = await auth("antigravity", "logout", { cwd: root }); }
  finally { Object.assign(process.env, saved); }
  assert.equal(out.status, "blocked", out.message);
  assert.equal(fake.has("account"), false);
  const argv = fs.readFileSync(path.join(fake.dir, "argv"), "utf8").split(/\r?\n/);
  const { trustedWorkspaces } = JSON.parse(argv[argv.indexOf("--settings") + 1]);
  assert.ok(trustedWorkspaces.some(folder => folder.includes("t m&p")), JSON.stringify(trustedWorkspaces));
});

test("Antigravity re-authentication really runs the CLI after the logout ended it", windows, async () => {
  const fake = cli("ANTIGRAVITY_BIN", agy, { cmd: true });
  fake.flag("account");
  fake.flag("exits");
  const start = await auth("antigravity", "start", { cwd: root, relogin: true });
  const ready = start.status === "blocked" ? start : await until("antigravity", start.session_id, out => out.status === "blocked");
  assert.ok(ready.auth_ui.binding && ready.auth_ui.choices.length, JSON.stringify(ready));
  await auth("antigravity", "respond", { session_id: start.session_id, expected_binding: ready.auth_ui.binding,
    expected_prompt_digest: ready.auth_ui.prompt_digest, response: { kind: "choice", id: ready.auth_ui.choices[0].id } });
  // respond reached the CLI: it read /logout and removed the account.
  const again = await until("antigravity", start.session_id, shown(/REAUTH started/));
  assert.equal(fake.has("account"), false);
  bound(again, start.session_id);
});
