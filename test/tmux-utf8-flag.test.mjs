import "./seat-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { isWin } from "../dist/tmux-runtime.js";

const DIST_TMUX_RUNTIME = path.resolve("dist/tmux-runtime.js");

test("POSIX tmux wrappers pass -u so tab-delimited formats stay parseable against tmux 3.8 sanitization", { skip: isWin }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aiterm-tmux-u-fake-"));
  try {
    const fake = path.join(dir, "fake-tmux");
    const log = path.join(dir, "calls.log");
    fs.writeFileSync(fake, `#!/bin/sh
if [ "$1" = "-V" ]; then
  echo "tmux 3.8"
  exit 0
fi
printf '%s\\n' "$*" >> "${log}"
has_u=0
sub=""
for a in "$@"; do
  if [ "$a" = "-u" ]; then has_u=1; fi
  case "$a" in
    display-message|list-panes|list-sessions) sub="$a" ;;
  esac
done
sep="_"
[ "$has_u" = "1" ] && sep="$(printf '\\t')"
case "$sub" in
  display-message) printf '95459%s0\\n' "$sep" ;;
  list-panes) printf 'demo%s1%s1%s95459%s0\\n' "$sep" "$sep" "$sep" "$sep" ;;
  list-sessions) printf 'demo\\n' ;;
esac
exit 0
`, { mode: 0o755 });

    // Confirm the fake reproduces tmux 3.8's "_" replacement when -u is omitted.
    const withoutU = spawnSync(fake, ["-S", path.join(dir, "s"), "display-message", "-p", "#{pane_pid}\t#{pane_dead}"], { encoding: "utf8" });
    assert.equal(withoutU.stdout.trim(), "95459_0");

    const script = `
      const rt = await import(${JSON.stringify(DIST_TMUX_RUNTIME)});
      const syncMsg = rt.tmuxCommand(true, "display-message", "-p", "-t", "=demo:", "#{pane_pid}\\t#{pane_dead}");
      const asyncMsg = await rt.tmuxReadAsync("display-message", "-p", "-t", "=demo:", "#{pane_pid}\\t#{pane_dead}");
      const pane = await rt.sessionPaneAsync("demo");
      const list = rt.readOnlyTmuxList();
      console.log(JSON.stringify({ syncMsg, asyncMsg, pane, list }));
    `;
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      encoding: "utf8",
      env: { ...process.env, AITERM_TMUX: fake, XDG_RUNTIME_DIR: dir, TMPDIR: dir, LC_ALL: "C" },
      timeout: 15_000,
    });
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout.trim());
    assert.equal(out.syncMsg.stdout.trim(), "95459\t0");
    assert.equal(out.asyncMsg.stdout.trim(), "95459\t0");
    assert.equal(out.pane.code, 0);
    assert.equal(out.pane.stdout.trim(), "95459\t0");
    assert.equal(out.list.code, 0);
    assert.equal(out.list.stdout.trim(), "demo");

    const logged = fs.readFileSync(log, "utf8").trim().split("\n").slice(1); // skip the manual withoutU probe
    assert.ok(logged.length >= 4, `expected >=4 tmux calls, got ${logged.length}`);
    for (const line of logged) {
      assert.ok(line.startsWith("-u "), `expected -u first in tmux argv, got: ${line}`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("POSIX tmux tab-delimited display-message and sessionPaneAsync preserve tabs under LC_ALL=C", { skip: isWin }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aiterm-tmux-u-c-"));
  const name = `u8-${process.pid}-${Date.now()}`;
  const script = `
    const fs = await import("node:fs");
    const path = await import("node:path");
    const rt = await import(${JSON.stringify(DIST_TMUX_RUNTIME)});
    fs.mkdirSync(path.dirname(rt.SOCK), { recursive: true, mode: 0o700 });
    const name = ${JSON.stringify(name)};
    const created = rt.tmuxNewSession(false, name, { args: [], shell: "sleep 30" });
    try {
      const syncMsg = rt.tmuxCommand(true, "display-message", "-p", "-t", "=" + name + ":", "#{pane_pid}\\t#{pane_dead}");
      const pane = await rt.sessionPaneAsync(name);
      console.log(JSON.stringify({ created: created.code, syncMsg, pane }));
    } finally {
      rt.tmuxCommand(false, "kill-session", "-t", "=" + name);
      rt.tmuxCommand(false, "kill-server");
    }
  `;
  try {
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        HOME: dir,
        TMPDIR: dir,
        XDG_RUNTIME_DIR: dir,
        LC_ALL: "C",
        LANG: "C",
        LC_CTYPE: "C",
        AITERM_MACOS_GUI_SERVER: "0",
        ...(process.env.AITERM_TMUX ? { AITERM_TMUX: process.env.AITERM_TMUX } : {}),
      },
      timeout: 20_000,
    });
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout.trim());
    assert.equal(out.created, 0);
    assert.equal(out.syncMsg.code, 0);
    assert.match(out.syncMsg.stdout.trim(), /^\d+\t[01]$/);
    assert.equal(out.pane.code, 0);
    assert.match(out.pane.stdout.trim(), /^\d+\t[01]$/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
