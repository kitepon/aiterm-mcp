import "./seat-env.mjs"; // 最初のimportに置く（ADR 0121）
// tmux 3.7+ returns an empty string from any format expansion that runs past 100 ms. Each fault below is what tmux 3.8
// answers to session creation when that happens (measured with the budget forced to expire), injected once.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';

const skip = process.platform === 'win32' ? 'tmux only' : false;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stall-'));
const fault = path.join(root, 'fault');
const shim = path.join(root, 'tmux');
const claude = path.join(root, 'claude.sh');
if (!skip) {
  const real = execFileSync('sh', ['-c', 'command -v tmux'], { encoding: 'utf8' }).trim();
  fs.writeFileSync(shim, `#!/bin/sh
fault=$(cat '${fault}' 2>/dev/null)
# one list row whose name ran past the budget
case " $* " in *" list-sessions "*) if [ "$fault" = list-row ]; then rm -f '${fault}'; printf '$0\\t\\n'; exit 0; fi;; esac
# the idempotent option write after creation loses its option name
case " $* " in *" @aiterm_env_keys "*) if [ "$fault" = env-keys ]; then rm -f '${fault}'; echo 'ambiguous option: ' >&2; exit 1; fi;; esac
case " $* " in *" kill-session -t "*)
  # the self-heal condition "session name is empty" means the stand-in
  case " $* " in *'#{==:#{session_name},}'*)
    n=$#
    while [ $n -gt 0 ]; do
      a=$1; shift; set -- "$@" "$(printf '%s' "$a" | sed 's/#{==:#{session_name},}/#{==:#{session_name},nameless_standin}/')"; n=$((n-1))
    done;;
  esac;;
esac
case " $* " in *" new-session "*)
  if [ -f '${fault}' ] && [ "$fault" != env-keys ] && [ "$fault" != list-row ]; then
    kind=$(cat '${fault}'); rm -f '${fault}'
    # the option name of the first command in the chain expands to nothing: nothing runs
    if [ "$kind" = option-name ]; then echo 'ambiguous option: ' >&2; exit 1; fi
    # the session is made and the closing option name is lost
    if [ "$kind" = closing-name ]; then '${real}' "$@" || exit $?; echo 'ambiguous option: ' >&2; exit 1; fi
    # the -s name expands to nothing: tmux 3.8 then makes a nameless session. Older tmux refuses an empty name, so a
    # stand-in name is made and blanked in the receipt (and matched by the close condition below).
    if [ "$kind" = session-name ]; then
      n=$#; prev=
      while [ $n -gt 0 ]; do
        a=$1; shift
        if [ "$prev" = -s ]; then set -- "$@" nameless_standin; else set -- "$@" "$a"; fi
        prev=$a; n=$((n-1))
      done
      out=$('${real}' "$@") || exit $?
      printf '%s\\n' "$out" | sed "s/\tnameless_standin\t/\t\t/"; exit 0
    fi
    # the session is made, the -P receipt expands to nothing
    '${real}' "$@" >/dev/null || exit $?; echo; exit 0
  fi;;
esac
exec '${real}' "$@"
`, { mode: 0o700 });
  fs.writeFileSync(claude, '#!/bin/sh\nif [ "$1" = auth ]; then echo \'{"loggedIn":true}\'; exit 0; fi\nsleep 60\n', { mode: 0o700 });
  process.env.AITERM_TMUX = shim;
  process.env.CLAUDE_BIN = claude;
}
const core = await import('../dist/core.js');
after(() => fs.rmSync(root, { recursive: true, force: true }));

test('a terminal still opens when tmux loses an option name once', { skip }, () => {
  fs.writeFileSync(fault, 'option-name');
  const [sid] = core.openSession('stall_option');
  core.closeSession(sid);
});

test('an agent terminal still opens when the creation receipt comes back blank once', { skip }, async () => {
  fs.writeFileSync(fault, 'receipt');
  const [sid] = await core.openAgent('claude', { session_name: 'stall_receipt', agent_done: true });
  core.closeSession(sid);
});

for (const kind of ['closing-name', 'session-name', 'env-keys']) {
  test(`a terminal still opens, alone, after tmux loses the ${kind} once`, { skip }, () => {
    fs.writeFileSync(fault, kind);
    const [sid] = core.openSession(`stall_${kind}`);
    assert.deepEqual(core.observeExecutionNativeSessions().sessions.map(row => row.session_id), [sid]);
    core.closeSession(sid);
  });
}

test('an agent terminal whose name expands to nothing is replaced, not left behind', { skip }, async () => {
  fs.writeFileSync(fault, 'session-name');
  const [sid] = await core.openAgent('claude', { session_name: 'stall_nameless', agent_done: true });
  assert.deepEqual(core.observeExecutionNativeSessions().sessions.map(row => row.session_id), [sid]);
  core.closeSession(sid);
});

test('a session list row that comes back blank once is read again', { skip }, () => {
  const [sid] = core.openSession('stall_row');
  fs.writeFileSync(fault, 'list-row');
  assert.equal(core.observeExecutionNativeSessions().state, 'known');
  assert.equal(fs.existsSync(fault), false);
  core.closeSession(sid);
});
