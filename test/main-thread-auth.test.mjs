// docs/architecture/main-thread-waits.md "An auth change beside a status read": other calls run while an official status is awaited.
import "./seat-env.mjs"; // 最初のimportに置く（ADR 0121）
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "ma-"));
process.env.TMPDIR = root;
process.env.XDG_RUNTIME_DIR = root;
process.env.HOME = root;
const opts = { skip: process.platform === "win32" || spawnSync("tmux", ["-V"]).status !== 0 ? "POSIX stand-ins and tmux" : false };
const core = await import("../dist/core.js");
const { tmuxCommand } = await import("../dist/tmux-runtime.js");
const sleep = ms => new Promise(done => setTimeout(done, ms));
after(() => { try { core.killAll(); } catch { /* nothing left */ } fs.rmSync(root, { recursive: true, force: true }); });

function cli(name, body) {
  const dir = fs.mkdtempSync(path.join(root, name + "-"));
  const file = path.join(dir, "cli");
  fs.writeFileSync(file, `#!/bin/bash\nd=${dir}\n${body}\n`, { mode: 0o755 });
  return { file, dir, flag: (flag) => fs.writeFileSync(path.join(dir, flag), "") };
}

// Claude: "auth login" ends when "go" exists; "auth status" takes a second; the bare CLI is the first-run onboarding.
function claude() {
  const fake = cli("claude", String.raw`
if [ "$1 $2" = "auth login" ]; then while [ ! -f "$d/go" ]; do sleep 0.05; done; exit 0; fi
if [ "$1 $2" = "auth status" ]; then [ -f "$d/go" ] || { printf '{"loggedIn":false}\n'; exit 1; }; touch "$d/asking"; sleep 1; printf '{"loggedIn":true}\n'; exit 0; fi
echo start >> "$d/onboarding"; printf 'Claude Code\nChoose the text style\n'; exec cat`);
  process.env.CLAUDE_BIN = fake.file;
  return fake;
}
const auth = (kind, action, extra = {}) => core.authenticateAgent(kind, { action, ...extra });
async function until(ready) {
  for (const end = Date.now() + 30_000; !ready(); await sleep(20)) assert.ok(Date.now() < end, "the stand-in did not get there");
}
/** Waits until the stand-in's slow answer has begun. */
const asking = fake => until(() => fs.existsSync(path.join(fake.dir, "asking")));
const dead = session => until(() => tmuxCommand(true, "display-message", "-p", "-t", `=${session}:`, "#{pane_dead}").stdout.trim() === "1");
async function finishedPane(kind, fake) {
  const { session_id } = await auth(kind, "start", { cwd: root });
  fake.flag("go");
  await dead(session_id);
  return session_id;
}

test("a cancel during the official status of a finished auth pane: lost, and nothing is respawned", opts, async () => {
  const fake = claude(), session_id = await finishedPane("claude", fake);
  const status = auth("claude", "status", { session_id });
  await asking(fake);
  await auth("claude", "cancel", { session_id });
  const answer = await status;
  assert.deepEqual([answer.status, answer.message], ["failed", "The authentication session was lost."]);
  assert.equal(fs.existsSync(path.join(fake.dir, "onboarding")), false);
});

test("a second status beside the first: one onboarding, the other answers waiting", opts, async () => {
  const fake = claude(), session_id = await finishedPane("claude", fake);
  const answers = await Promise.all([auth("claude", "status", { session_id }), auth("claude", "status", { session_id })]);
  assert.deepEqual(answers.map(answer => answer.status), ["waiting", "waiting"]);
  await sleep(300);
  assert.equal(fs.readFileSync(path.join(fake.dir, "onboarding"), "utf8"), "start\n");
  await auth("claude", "cancel", { session_id });
});

// Codex: a staged relogin. The App Server answers slowly once when "slow" exists.
function codex() {
  const fake = cli("codex", String.raw`
if [ "$1 $2" = "login status" ]; then echo 'Logged in'; exit 0; fi
if [ "$1" = login ]; then while [ ! -f "$d/go" ]; do sleep 0.05; done; echo '{"fresh":true}' > "$CODEX_HOME/auth.json"; exit 0; fi
if [ "$1" = app-server ]; then
 if [ -f "$d/slow" ]; then rm "$d/slow"; touch "$d/asking"; sleep 3; fi
 while IFS= read -r line; do
  id=$(printf '%s' "$line" | sed -n 's/^{"id":\([0-9]*\).*/\1/p'); [ -z "$id" ] && continue
  case "$line" in
   *'"method":"account/read"'*) printf '{"id":%s,"result":{"account":{"type":"chatgpt"},"requiresOpenaiAuth":true}}\n' "$id";;
   *) printf '{"id":%s,"result":{}}\n' "$id";;
  esac
 done
fi`);
  const home = fs.mkdtempSync(path.join(root, "codex-home-"));
  fs.writeFileSync(path.join(home, "auth.json"), '{"old":true}\n');
  process.env.CODEX_BIN = fake.file;
  process.env.CODEX_HOME = home;
  return { ...fake, home };
}
async function staged(fake) {
  const { session_id } = await auth("codex", "start", { cwd: root, relogin: true });
  fake.flag("go");
  await dead(session_id);
  return session_id;
}

test("a second status that promotes the staged Codex login while the first waits: the first answers waiting", opts, async () => {
  const fake = codex(), session_id = await staged(fake);
  fake.flag("slow");
  const first = auth("codex", "status", { session_id });
  await asking(fake);
  assert.equal((await auth("codex", "status", { session_id })).status, "authenticated");
  assert.equal((await first).status, "waiting");
  assert.match(fs.readFileSync(path.join(fake.home, "auth.json"), "utf8"), /fresh/);
  await auth("codex", "cancel", { session_id });
});

test("cancel and start with the same name during the wait: the new staged login stays", opts, async () => {
  const fake = codex(), session_id = await staged(fake);
  fake.flag("slow");
  const old = auth("codex", "status", { session_id });
  await asking(fake);
  await auth("codex", "cancel", { session_id });
  fs.rmSync(path.join(fake.dir, "go"));
  await auth("codex", "start", { cwd: root, relogin: true, session_id });
  const answer = await old;
  assert.deepEqual([answer.status, answer.message], ["failed", "The authentication session generation changed."]);
  assert.equal(fs.existsSync(path.join(fake.home, `.aiterm-relogin-${session_id}`)), true);
  await auth("codex", "cancel", { session_id });
});

test("Antigravity relogin: a status and an input during a slow model list give no stale-lock error", opts, async () => {
  const fake = cli("agy", String.raw`
if [ "$1" = models ]; then
  [ -f "$d/slow" ] && { touch "$d/asking"; sleep 2; }
  [ -f "$d/account" ] && { printf 'fixture\tFixture model\n'; exit 0; }
  printf 'Please sign in to view available models\n' >&2; exit 1
fi
if [ -f "$d/account" ]; then
  printf '>\n? for shortcuts\n'; IFS= read -r command; rm "$d/account"
  printf '\033[2J\033[H'
fi
printf 'Select login method:\n> 1. Google OAuth\n  2. Use a Google Cloud project\n'
exec cat`);
  fake.flag("account");
  process.env.ANTIGRAVITY_BIN = fake.file;
  const start = await auth("antigravity", "start", { cwd: root, relogin: true });
  assert.equal(start.status, "blocked");
  const session_id = start.session_id;
  fake.flag("slow");
  const calls = [auth("antigravity", "respond", { session_id, expected_binding: start.auth_ui.binding,
    expected_prompt_digest: start.auth_ui.prompt_digest, response: { kind: "choice", id: start.auth_ui.choices[0].id } })];
  await asking(fake);
  calls.push(auth("antigravity", "status", { session_id }), auth("antigravity", "input", { session_id, key: "Down" }));
  const answers = await Promise.allSettled(calls);
  for (const answer of answers) {
    assert.doesNotMatch(answer.reason?.message ?? answer.value.message ?? "", /stale lock/i);
    assert.notEqual(answer.value?.status, "failed", answer.value?.message);
  }
  assert.equal(answers[1].status, "fulfilled", answers[1].reason?.message);
  assert.equal(answers[2].status, "fulfilled", answers[2].reason?.message);
  await auth("antigravity", "cancel", { session_id });
});
