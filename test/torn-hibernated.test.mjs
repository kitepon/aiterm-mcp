import './seat-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { agentsDir } from '../dist/agent-shared.js';
import { writeAgentLifecycle } from '../dist/agent-lifecycle.js';
import { SOCK, resolveTmux } from '../dist/tmux-runtime.js';
import { closeSession, closeSessionResult, isAgentSession, openSession, observeSession, retireSavedAgentSessions, savedSessionRetirees, sendAgentMessage } from '../dist/core.js';

const DAY = 86_400_000, now = Date.now();
let n = 0;
const launchId = () => (++n).toString(16).padStart(32, '0');
const lifecycle = (launch, o = {}) => ({ schema: 'aiterm.agent-lifecycle.v1', launch_id: launch, state: 'hibernated', socket: SOCK, at: new Date(now - (o.days ?? 5) * DAY).toISOString(),
  anchor: new Date(now - 5 * DAY).toISOString(), native_id: '$1', recipe_digest: 'a'.repeat(64),
  pane: { pid: 1, process_group_id: null, started_identity: 'fixture', argv_digest: 'b'.repeat(64) }, ...o.override });
// The OS cleaned the state directory selectively: the lifecycle record of a hibernated seat is all that is left.
function torn(name, o = {}) {
  const launch = launchId();
  writeAgentLifecycle({ aiterm_session: name, launch_id: launch }, lifecycle(launch, o));
  return launch;
}
const files = name => fs.readdirSync(agentsDir()).filter(file => file.startsWith(name + '.'));
const unconfirmed = /AGENT_RESUME_UNCONFIRMED/;

test('a torn hibernated record is no agent seat: observe, send and close all answer it, close reports closed once', async () => {
  torn('torn_a');
  assert.equal(isAgentSession('torn_a'), false);
  assert.doesNotThrow(() => observeSession('torn_a').exists === false || true);
  try { observeSession('torn_a'); } catch (error) { assert.doesNotMatch(String(error.message), unconfirmed); }
  await assert.rejects(sendAgentMessage('torn_a', 'hello'), /AGENT_SESSION_REQUIRED/);
  assert.equal(closeSessionResult('torn_a').outcome, 'closed');
  assert.deepEqual(files('torn_a'), []);
  assert.equal(closeSessionResult('torn_a').outcome, 'already_closed');
});

test('a torn hibernated record is retired after the grace period, and never inside it', async () => {
  torn('torn_old', { days: 5 }); torn('torn_new', { days: 1 });
  const live = new Set();
  assert.deepEqual(savedSessionRetirees(live, now).filter(r => r.name.startsWith('torn_')).map(r => [r.name, r.torn]), [['torn_old', true]]);
  assert.deepEqual(await retireSavedAgentSessions(live, { now }), ['torn_old']);
  assert.deepEqual(files('torn_old'), []);
  assert.ok(files('torn_new').length > 0);
  assert.deepEqual(await retireSavedAgentSessions(new Set(['torn_new']), { now: now + 30 * DAY }), [], 'a live name is never retired');
  assert.ok(files('torn_new').length > 0);
});

// A power cut emptied the lifecycle record (Records damaged by a power cut): torn all the same, with or without a readable active-launch.
for (const [label, content, pointer] of [['0 bytes', '', false], ['NULs beside an active-launch record', '\0'.repeat(64), true], ['0 bytes beside an empty active-launch record', '', 'empty']]) {
  test('an emptied lifecycle record without an agent record is torn: ' + label, async () => {
    const name = 'emptied_' + (++n), launch = launchId();
    const record = () => {
      fs.writeFileSync(path.join(agentsDir(), name + '.' + launch + '.lifecycle.json'), content);
      if (pointer) fs.writeFileSync(path.join(agentsDir(), name + '.active-launch.json'), pointer === 'empty' ? '' : JSON.stringify({ schema: 'aiterm.agent-generation.v1', launch_id: launch, previous_launch_id: null }));
    };
    record();
    assert.equal(isAgentSession(name), false);
    await assert.rejects(sendAgentMessage(name, 'hello'), /AGENT_SESSION_REQUIRED/);
    assert.equal(closeSessionResult(name).outcome, 'closed');
    assert.deepEqual(files(name), []);
    record(); // the age of an empty record is its file time
    assert.ok(!(await retireSavedAgentSessions(new Set(), { now: Date.now() + DAY })).includes(name));
    assert.ok((await retireSavedAgentSessions(new Set(), { now: Date.now() + 4 * DAY })).includes(name));
    assert.deepEqual(files(name), []);
  });
}

const protectedCases = {
  'a resume attempt exists': name => fs.writeFileSync(path.join(agentsDir(), name + '.' + launchId() + '.resume-attempt.json'), '{}'),
  'a lifecycle is stopping': name => { const l = launchId(); writeAgentLifecycle({ aiterm_session: name, launch_id: l }, lifecycle(l, { override: { state: 'stopping' } })); },
  'a lifecycle belongs to another socket': name => { const l = launchId(); writeAgentLifecycle({ aiterm_session: name, launch_id: l }, lifecycle(l, { override: { socket: SOCK + '-other' } })); },
  'a lifecycle has no socket': name => { const l = launchId(); writeAgentLifecycle({ aiterm_session: name, launch_id: l }, lifecycle(l, { override: { socket: undefined } })); },
  'a lifecycle is unreadable': name => fs.writeFileSync(path.join(agentsDir(), name + '.' + launchId() + '.lifecycle.json'), '{not json'),
  'the active-launch record is corrupt': name => fs.writeFileSync(path.join(agentsDir(), name + '.active-launch.json'), '{not json'),
};
for (const [label, spoil] of Object.entries(protectedCases)) {
  test('a record stays protected (AGENT_RESUME_UNCONFIRMED, never closed or retired) when ' + label, async () => {
    const name = 'prot_' + (++n);
    torn(name, { days: 10 }); spoil(name);
    const before = files(name).sort();
    assert.throws(() => isAgentSession(name), unconfirmed);
    assert.ok(!(await retireSavedAgentSessions(new Set(), { now })).includes(name));
    assert.deepEqual(files(name).sort(), before);
    assert.equal(closeSessionResult(name).outcome, 'already_closed', 'an unconfirmed record is never reported as a closed hibernated seat');
  });
}

// A multiplexer (tmux, or psmux on Windows) must exist to start the native session; hosts without one cannot observe a live native either.
const multiplexer = (() => { try { resolveTmux(); return true; } catch { return false; } })();
test('a record stays protected while a native session of that name is alive', { skip: !multiplexer && 'no tmux/psmux on this host' }, async t => {
  const name = 'prot_live';
  openSession(name, process.platform === 'win32' ? 'powershell' : 'bash'); // first: a fresh open clears the name's old records
  torn(name, { days: 10 });
  t.after(() => { try { closeSession(name); } catch { /* the record is removed by the close itself */ } });
  const before = files(name).sort();
  assert.throws(() => isAgentSession(name), unconfirmed);
  assert.ok(!(await retireSavedAgentSessions(new Set(), { now })).includes(name));
  assert.deepEqual(files(name).sort(), before);
});
