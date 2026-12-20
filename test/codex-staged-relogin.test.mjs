import "./seat-env.mjs"; // 最初のimportに置く（ADR 0121）
// Codex relogin over a file login runs in a staged CODEX_HOME (codex login --device-auth wipes auth.json on start).
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "csr-"));
process.env.TMPDIR = root;
process.env.XDG_RUNTIME_DIR = root;
process.env.HOME = root;
const core = await import("../dist/core.js");
const sessions = [];
after(() => { for (const name of sessions) { try { core.closeSession(name); } catch { /* gone */ } } fs.rmSync(root, { recursive: true, force: true }); });
const posixPty = { skip: process.platform === "win32" || spawnSync("tmux", ["-V"]).status !== 0 ? "POSIXの偽CLI・tmuxで検証する" : false };

/** A fake codex whose login wipes $CODEX_HOME/auth.json on start (like codex-cli 0.177.3) and writes "NEW" after one input line. */
function fixture(original) {
  const home = fs.mkdtempSync(path.join(root, "home-"));
  const codexHome = path.join(home, "codex");
  fs.mkdirSync(codexHome);
  if (original !== null) fs.writeFileSync(path.join(codexHome, "auth.json"), original, { mode: 0o600 });
  fs.writeFileSync(path.join(codexHome, "config.toml"), 'cli_auth_credentials_store = "file"\n');
  const log = path.join(home, "log");
  const bin = path.join(home, "codex-bin");
  fs.writeFileSync(bin, `#!/bin/bash
if [ "$1" = login ] && [ "$2" = status ]; then
  if [ -s "$CODEX_HOME/auth.json" ] || [ -f "$CODEX_HOME/keyring" ]; then echo "Logged in using ChatGPT"; exit 0; fi
  echo "Not logged in"; exit 1
fi
if [ "$1" = app-server ]; then
  while IFS= read -r line; do
    id=$(printf '%s' "$line" | sed -n 's/^{"id":\\([0-9]*\\).*/\\1/p')
    [ -z "$id" ] && continue
    case "$line" in
      *'"method":"account/read"'*) if [ -s "$CODEX_HOME/auth.json" ] || [ -f "$CODEX_HOME/keyring" ]; then printf '{"id":%s,"result":{"account":{"type":"chatgpt"},"requiresOpenaiAuth":true}}\\n' "$id"; else printf '{"id":%s,"result":{"account":null,"requiresOpenaiAuth":true}}\\n' "$id"; fi;;
      *) printf '{"id":%s,"result":{}}\\n' "$id";;
    esac
  done
  exit 0
fi
if [ "$1" = login ]; then
  rm -f "$CODEX_HOME/auth.json"
  printf '%s config=%s\\n' "$CODEX_HOME" "$([ -f "$CODEX_HOME/config.toml" ] && echo yes || echo no)" >> ${JSON.stringify(log)}
  printf 'Open https://auth.openai.com/device\\nEnter this code: ABCD-EFGH\\n'
  IFS= read -r reply || exit 1
  printf NEW > "$CODEX_HOME/auth.json"
  exit 0
fi
`, { mode: 0o755 });
  process.env.CODEX_BIN = bin;
  process.env.CODEX_HOME = codexHome;
  return { home, codexHome, auth: path.join(codexHome, "auth.json"), log };
}
const stages = dir => fs.readdirSync(dir).filter(name => name.startsWith(".aiterm-relogin-"));

test("Codex relogin: cancel leaves the original auth.json intact and removes the staging dir", posixPty, async () => {
  const f = fixture("ORIGINAL");
  const start = await core.authenticateAgent("codex", { action: "start", cwd: f.home, relogin: true }); sessions.push(start.session_id);
  assert.equal(start.status, "waiting");
  assert.equal(stages(f.codexHome).length, 1);
  assert.equal((fs.statSync(path.join(f.codexHome, stages(f.codexHome)[0])).mode & 0o777), 0o700);
  assert.equal(fs.readFileSync(f.auth, "utf8"), "ORIGINAL");
  assert.match(fs.readFileSync(f.log, "utf8").trim(), new RegExp(`^${f.codexHome}/\\.aiterm-relogin-\\S+ config=yes$`));
  await core.authenticateAgent("codex", { action: "cancel", session_id: start.session_id });
  sessions.pop();
  assert.equal(fs.readFileSync(f.auth, "utf8"), "ORIGINAL");
  assert.deepEqual(stages(f.codexHome), []);
});

test("Codex relogin: a verified login is swapped in atomically (0600) and the staging dir is removed", posixPty, async () => {
  const f = fixture("ORIGINAL");
  const start = await core.authenticateAgent("codex", { action: "start", cwd: f.home, relogin: true }); sessions.push(start.session_id);
  assert.equal(fs.readFileSync(f.auth, "utf8"), "ORIGINAL");
  core.send(start.session_id, "ok");
  let out;
  for (let i = 0; i < 100; i++) {
    out = await core.authenticateAgent("codex", { action: "status", session_id: start.session_id });
    if (out.status !== "waiting") break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.equal(out.status, "authenticated");
  assert.equal(fs.readFileSync(f.auth, "utf8"), "NEW");
  assert.equal(fs.statSync(f.auth).mode & 0o777, 0o600);
  assert.deepEqual(stages(f.codexHome), []);
  // The record no longer points at the removed stage: a later poll still reads the real home.
  assert.equal((await core.authenticateAgent("codex", { action: "status", session_id: start.session_id })).status, "authenticated");
});

test("Codex login without an auth.json runs directly in the real CODEX_HOME", posixPty, async () => {
  const f = fixture(null);
  const start = await core.authenticateAgent("codex", { action: "start", cwd: f.home, relogin: true }); sessions.push(start.session_id);
  assert.equal(start.status, "waiting");
  assert.deepEqual(stages(f.codexHome), []);
  assert.equal(fs.readFileSync(f.log, "utf8").trim(), `${f.codexHome} config=yes`);
  await core.authenticateAgent("codex", { action: "cancel", session_id: start.session_id });
  sessions.pop();
});

test("Codex relogin_safety: a file login is non_destructive, a keyring login destructive, no login non_destructive", posixPty, async () => {
  const file = fixture("ORIGINAL");
  assert.equal((await core.authenticateAgent("codex", { action: "status", cwd: file.home })).relogin_safety, "non_destructive");
  const keyring = fixture(null);
  fs.writeFileSync(path.join(keyring.codexHome, "keyring"), "");
  const kr = await core.authenticateAgent("codex", { action: "status", cwd: keyring.home });
  assert.equal(kr.status, "authenticated");
  assert.equal(kr.relogin_safety, "destructive");
  const none = fixture(null);
  assert.equal((await core.authenticateAgent("codex", { action: "status", cwd: none.home })).relogin_safety, "non_destructive");
  process.env.CODEX_HOME = keyring.codexHome;
  // start with relogin over a keyring login runs directly (nothing to stage) and says it is destructive
  const direct = await core.authenticateAgent("codex", { action: "start", cwd: keyring.home, relogin: true }); sessions.push(direct.session_id);
  assert.equal(direct.relogin_safety, "destructive");
  assert.deepEqual(stages(keyring.codexHome), []);
  await core.authenticateAgent("codex", { action: "cancel", session_id: direct.session_id });
  sessions.pop();
});

test("Codex relogin: an expired auth session is swept with its staging dir and the original auth.json stays", posixPty, async () => {
  const f = fixture("ORIGINAL");
  const start = await core.authenticateAgent("codex", { action: "start", cwd: f.home, relogin: true }); sessions.push(start.session_id);
  assert.equal(stages(f.codexHome).length, 1);
  const { agentsDir } = await import("../dist/agent-shared.js");
  fs.writeFileSync(path.join(agentsDir(), `${start.session_id}.auth-activity.json`), JSON.stringify({ last_activity_at: new Date(Date.now() - 16 * 60_000).toISOString() }));
  const out = await core.authenticateAgent("codex", { action: "status", session_id: start.session_id });
  assert.deepEqual([out.status, out.session_id], ["blocked", null]);
  assert.deepEqual(stages(f.codexHome), []);
  assert.equal(fs.readFileSync(f.auth, "utf8"), "ORIGINAL");
  sessions.pop();
});
