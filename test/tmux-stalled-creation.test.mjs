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
case " $* " in *" new-session "*)
  if [ -f '${fault}' ]; then
    kind=$(cat '${fault}'); rm -f '${fault}'
    # the option name of the first command in the chain expands to nothing: nothing runs
    if [ "$kind" = option-name ]; then echo 'ambiguous option: ' >&2; exit 1; fi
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

test('an agent terminal still opens when the creation receipt comes back blank once', { skip }, () => {
  fs.writeFileSync(fault, 'receipt');
  const [sid] = core.openAgent('claude', { session_name: 'stall_receipt', agent_done: true });
  core.closeSession(sid);
});
