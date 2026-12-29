// The complete list of held conversations: pty_list unreadable_sessions and include:["vanished"] (docs/architecture/observation-results.md).
import './seat-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { agentMetadataPath, agentsDir, writeAgentMetadata } from '../dist/agent-shared.js';
import { antigravityBindingFile, createAntigravityAgentMetadata } from '../dist/harnesses/antigravity.js';
import { createCodexAgentMetadata } from '../dist/harnesses/codex.js';
import { agentAcpMachineFilePath } from '../dist/acp-machine-stream.js';
import { closeSessionResult, listSessionsResult } from '../dist/core.js';

const A = '11111111-2222-4333-8444-00000000000a', B = '11111111-2222-4333-8444-00000000000b';
const lineage = { agentRole: 'subagent', parentSessionId: 'host-root', delegationDepth: 1, lineage: 'host-root>x', delegationAllowed: true };
const cwd = process.cwd();
const agy = (name, id = null, extra = {}) => {
  const meta = Object.assign(createAntigravityAgentMetadata(name, cwd, 'none', undefined, lineage), { vendor_session_id: id }, extra);
  writeAgentMetadata(meta);
  return meta;
};
const bind = (meta, id) => fs.writeFileSync(antigravityBindingFile(meta), JSON.stringify({ conversation_id: id,
  transcript: path.join(meta.antigravity_home, 'brain', id, '.system_generated', 'logs', 'transcript.jsonl') }));
const native = (...names) => () => ({ code: 0, stdout: names.map(name => [name, 'agy', 0, 80, 24].join('\t')).join('\n') + '\n', stderr: '' });
const list = (o, ...names) => {
  const result = listSessionsResult([], native('plain', ...names), o);
  return { ids: Object.fromEntries(result.sessions.map(row => [row.session_id, row.vendor_session_id])), rows: result.sessions, unreadable: result.unreadable_sessions.sort() };
};
const open = { vanished: true }, all = { vanished: true, all: true };

test('held conversations: vanished seats of every harness, IDs from the binding, damaged seats named', async t => {
  agy('agy_recorded', A);
  bind(agy('agy_bound'), B);
  bind(agy('agy_disagrees', A), B);
  fs.writeFileSync(antigravityBindingFile(agy('agy_bad_binding', A)), '{');
  const codex = createCodexAgentMetadata('codex_gone', cwd, 'none', {}, undefined, lineage);
  codex.vendor_session_id = A; writeAgentMetadata(codex);

  await t.test('without include only Claude is listed as vanished', () => {
    assert.deepEqual(list(open).ids, { plain: null });
    assert.deepEqual(list(open).unreadable, []);
  });
  await t.test('with it every harness is, and a contradiction is named, never listed with one of its IDs', () => {
    const result = list(all);
    assert.deepEqual(result.ids, { plain: null, agy_recorded: A, agy_bound: B, codex_gone: A });
    assert.ok(result.rows.filter(row => row.session_id !== 'plain').every(row => row.current_command === 'vanished'));
    assert.deepEqual(result.unreadable, ['agy_bad_binding', 'agy_disagrees']);
  });
  await t.test('a live seat gets its bound ID too', () => {
    assert.equal(list(all, 'agy_bound').ids.agy_bound, B);
    assert.equal(list(open, 'agy_bound').ids.agy_bound, null);
  });
  await t.test('an ACP machine seat is compared with its host state', () => {
    const meta = agy('agy_machine', A, { antigravity_harness: 'antigravity-machine' });
    const file = agentAcpMachineFilePath(meta.aiterm_session, meta.launch_id, 'state');
    const state = session_id => fs.writeFileSync(file, JSON.stringify({ schema: 'aiterm.acp-machine-state.v1', session_id }));
    state(A); assert.equal(list(all).ids.agy_machine, A);
    state(B); assert.ok(list(all).unreadable.includes('agy_machine'));
    fs.writeFileSync(file, '{'); assert.ok(list(all).unreadable.includes('agy_machine'));
    state(null); assert.equal(list(all).ids.agy_machine, A);
  });
  await t.test('an unreadable record is named with and without a live terminal, by default too', () => {
    fs.writeFileSync(agentMetadataPath('torn', 'f'.repeat(32)), '{');
    for (const o of [open, all]) for (const names of [[], ['torn']]) assert.ok(list(o, ...names).unreadable.includes('torn'));
  });
  await t.test('one malformed lifecycle names its seat; admission reads still refuse', () => {
    const file = path.join(agentsDir(), `codex_gone.${codex.launch_id}.lifecycle.json`);
    fs.writeFileSync(file, '{');
    try {
      const result = list(all);
      assert.ok(result.unreadable.includes('codex_gone') && !('codex_gone' in result.ids) && result.ids.agy_recorded === A);
      assert.ok(list(open).unreadable.includes('codex_gone'));
      assert.throws(() => list({}));
    } finally { fs.rmSync(file); }
  });
  await t.test('the public tool takes include:["vanished"] beside the others', async () => {
    const { createAitermServer } = await import('../dist/index.js');
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'complete-list', version: '1' });
    await Promise.all([createAitermServer().connect(a), client.connect(b)]);
    try {
      const r = await client.callTool({ name: 'pty_list', arguments: { include: ['turn', 'own_work', 'vanished'] } });
      assert.equal(r.isError, undefined, JSON.stringify(r.content));
      assert.ok(r.structuredContent.sessions.some(row => row.session_id === 'agy_recorded' && row.vendor_session_id === A));
      assert.ok(r.structuredContent.unreadable_sessions.includes('torn'));
    } finally { await client.close(); }
  });
  await t.test('pty_close removes a damaged seat from the list', () => {
    for (const name of ['agy_disagrees', 'agy_bad_binding', 'torn']) { try { closeSessionResult(name); } catch { /* the list is the proof */ } }
    assert.deepEqual(list(all).unreadable, []);
  });
  await t.test('a record directory that cannot be read is an error, not an empty list', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, () => {
    const parent = path.dirname(agentsDir());
    fs.chmodSync(parent, 0o000);
    try { assert.throws(() => list(all)); } finally { fs.chmodSync(parent, 0o700); }
  });
});
