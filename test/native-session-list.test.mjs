import './seat-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseExecutionNativeSessions } from '../dist/core.js';

const known = sessions => ({ state: 'known', sessions });
const native = () => ({ session_id: 'bot-a', native_id: '$7' });
test('native identity parser rejects missing, malformed and duplicate identities without a name fallback', () => {
  assert.deepEqual(parseExecutionNativeSessions('$7\tbot-a\n'), known([native()]));
  // tmux 3.7+ blanks rows past its 100 ms format budget: a blank or partial row is unread, never an absent session.
  for (const text of ['bot-a', '7\tbot-a', '$7\tbot-a\textra', '$7\tbot-a\n$8\tbot-a', '$7\tbot-a\n$7\tbot-b', '$7\tbot-a\n\n', '\n$7\tbot-a\n', '$7\t\n'])
    assert.deepEqual(parseExecutionNativeSessions(text), { state: 'unknown' });
});
