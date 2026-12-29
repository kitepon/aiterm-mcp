import './seat-env.mjs'; // 最初のimportに置く（ADR 0121）
// native-runtime.md "Windows psmux listings: unread is never absent". POSIX stands in for psmux: the registry check is
// switched on, and a registry file without a row is a server that was not read.
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import * as core from '../dist/core.js';
import { writeAgentMetadata } from '../dist/agent-shared.js';
import { createCodexAgentMetadata } from '../dist/harnesses/codex.js';
import { interruptKnownSessions } from '../dist/execution-immediate-stop.js';
import { PaneReadFailure } from '../dist/errors.js';
import { psmuxDataDir } from '../dist/psmux-data-dir.js';
import { legacyRootBusy } from '../dist/state-migration.js';
import { WIN_NS, __testSetPsmuxRegistry, nativeSessionPresence, tmuxCommand, unreadPsmuxSessions } from '../dist/tmux-runtime.js';

const skip = process.platform === 'win32' ? 'POSIX stand-in' : false;
const data = path.join(process.env.HOME, 'psmux-registry');
const register = (name, ...kinds) => { for (const kind of kinds) fs.writeFileSync(path.join(data, `${WIN_NS}__${name}.${kind}`), '1'); };
function registry(t) {
  fs.rmSync(data, { recursive: true, force: true });
  fs.mkdirSync(data);
  process.env.PSMUX_DATA_DIR = data;
  __testSetPsmuxRegistry(true);
  t.after(() => { __testSetPsmuxRegistry(null); core.killAll(); delete process.env.PSMUX_DATA_DIR; });
}

test('the data dir is PSMUX_DATA_DIR, else .psmux in the user folder', () => {
  const saved = [process.env.PSMUX_DATA_DIR, process.env.USERPROFILE];
  delete process.env.PSMUX_DATA_DIR;
  process.env.USERPROFILE = '/users/u';
  try { assert.equal(psmuxDataDir(), path.join('/users/u', '.psmux')); }
  finally { for (const [i, key] of ['PSMUX_DATA_DIR', 'USERPROFILE'].entries()) if (saved[i] === undefined) delete process.env[key]; else process.env[key] = saved[i]; }
});

test('registered without a row is unread: .port or .key alone, never __warm__ or another namespace', { skip }, t => {
  registry(t);
  register('port-only', 'port'); register('key-only', 'key'); register('listed', 'port', 'key'); register('__warm__', 'port', 'key');
  fs.writeFileSync(path.join(data, 'other-ns__x.port'), '1');
  assert.deepEqual(unreadPsmuxSessions(['listed']).sort(), ['key-only', 'port-only']);
  fs.rmSync(data, { recursive: true });
  assert.deepEqual(unreadPsmuxSessions([]), [], 'a missing data dir has no servers');
  fs.writeFileSync(data, 'not a directory');
  assert.throws(() => unreadPsmuxSessions([]), PaneReadFailure);
  assert.equal(nativeSessionPresence('any'), null);
  assert.deepEqual(core.observeExecutionNativeSessions(), { state: 'unknown' });
  fs.rmSync(data);
});

for (const [label, server] of [['exit 0 (psmux 3.3.8)', true], ['exit 1, no server running (psmux 3.4.0)', false]]) {
  test(`listing ${label}: unread with an entry left, absent with none`, { skip }, t => {
    registry(t);
    if (server) core.openSession('live', 'bash');
    assert.equal(tmuxCommand(false, 'list-sessions').code === 0, server);
    assert.equal(nativeSessionPresence('ghost'), false);
    assert.equal(core.observeSession('ghost').exists, false);
    register('ghost', 'port', 'key');
    assert.equal(nativeSessionPresence('ghost'), null);
    assert.deepEqual(core.observeExecutionNativeSessions('ghost'), { state: 'unknown' });
    assert.deepEqual(core.observeExecutionNativeSessions().unread, ['ghost']);
    assert.throws(() => core.observeSession('ghost'), PaneReadFailure);
    assert.throws(() => core.observeSessionGeneration('ghost'), PaneReadFailure);
    const listed = core.listSessionsResult([], undefined, { vanished: true, all: true });
    assert.deepEqual(listed.unreadable_sessions, ['ghost']);
    assert.deepEqual(listed.sessions.map(row => row.session_id), server ? ['live'] : []);
    assert.equal(legacyRootBusy(path.join(process.env.HOME, 'no-legacy-root')), 'terminal sessions are running');
  });
}

test('one unread seat: the others take input, and the unread one can be closed', { skip }, async t => {
  registry(t);
  core.openSession('live', 'bash');
  register('ghost', 'port');
  assert.equal(nativeSessionPresence('live'), true);
  assert.equal(core.observeSession('live').exists, true);
  core.send('live', 'echo ok-$((1+1))', { mark: true });
  assert.match(await core.readOutput('live', { wait: true, timeout: 5 }), /ok-2/);
  assert.equal(core.closeSessionResult('ghost').outcome, 'closed', 'not already_closed: it was not proven absent');
});

test('agent_stop keeps an unread child of its parent and reports it failed, not a parent-only sent', { skip }, t => {
  registry(t);
  writeAgentMetadata(createCodexAgentMetadata('child', process.cwd(), 'none', {}, undefined,
    { agentRole: 'subagent', parentSessionId: 'parent', delegationDepth: 1, lineage: 'parent>x', delegationAllowed: true }));
  register('child', 'port');
  assert.deepEqual(core.agentSessionChildren(), [{ parent: 'parent', child: 'child' }]);
  const result = interruptKnownSessions({ session_id: 'parent' }, { children: core.agentSessionChildren,
    currentLaunchId: () => null, sendKey: (name, launch) => name === 'child' ? core.interruptSessionNow(name, launch) : { session_id: name, outcome: 'accepted' } });
  assert.deepEqual(result.targets.map(target => [target.session_id, target.status]), [['child', 'failed'], ['parent', 'sent']]);
  assert.equal(result.status, 'partial');
});

test('a blank row: Windows reads it from the registry, tmux stays unknown', { skip }, t => {
  registry(t);
  const blank = () => ({ code: 0, stdout: 'a\tbash\t0\t80\t24\n\n', stderr: '' });
  register('a', 'port'); register('stuck', 'port');
  const listed = core.listSessionsResult([], blank);
  assert.deepEqual(listed.sessions.map(row => row.session_id), ['a']);
  assert.deepEqual(listed.unreadable_sessions, ['stuck']);
  __testSetPsmuxRegistry(false);
  assert.throws(() => core.listSessionsResult([], blank), PaneReadFailure);
});
