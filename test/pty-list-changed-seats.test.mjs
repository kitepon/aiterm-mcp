// pty_list over saved seats: a second pass re-reads only the seat that changed (aiterm-remove-guards-20270101/k2).
import './seat-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { agentsDir, writeAgentMetadata } from '../dist/agent-shared.js';
import { initializeAgentActivity, recordAgentInput } from '../dist/agent-activity.js';
import { claudeSessionTranscriptPath, createClaudeAgentMetadata } from '../dist/harnesses/claude.js';
import { listSessionsResult } from '../dist/core.js';

const lineage = { agentRole: 'subagent', parentSessionId: 'host-root', delegationDepth: 1, lineage: 'host-root>x', delegationAllowed: true };
const native = () => ({ code: 0, stdout: ['plain', 'bash', 0, 80, 24].join('\t') + '\n', stderr: '' });

test('an unchanged saved seat is not read again, and a changed one shows its new state at once', async t => {
  const old = new Date(Date.now() - 10_000);
  const seats = ['a', 'b', 'c'].map(name => {
    const meta = createClaudeAgentMetadata(name, process.cwd(), 'none', null, null, lineage, null, null);
    writeAgentMetadata(meta);
    initializeAgentActivity(meta);
    const file = claudeSessionTranscriptPath(meta);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{}\n');
    fs.utimesSync(file, old, old);
    recordAgentInput(meta);
    return meta;
  });
  await new Promise(done => setTimeout(done, 100)); // the directory listing is reused once the directory is quiet
  let reads = [], listings = 0;
  const { openSync, readFileSync, readdirSync } = fs;
  t.mock.method(fs, 'openSync', (file, ...rest) => { reads.push(path.basename(String(file))); return openSync(file, ...rest); });
  t.mock.method(fs, 'readFileSync', (file, ...rest) => { reads.push(path.basename(String(file))); return readFileSync(file, ...rest); });
  t.mock.method(fs, 'readdirSync', (dir, ...rest) => { if (dir === agentsDir()) listings++; return readdirSync(dir, ...rest); });
  syncBuiltinESMExports();
  const pass = () => listSessionsResult([], native, { vanished: true }).sessions.filter(row => row.session_id !== 'plain');
  const first = pass();
  assert.deepEqual(first.map(row => row.session_id), ['a', 'b', 'c']);
  reads = []; listings = 0;
  assert.deepEqual(pass(), first);
  assert.deepEqual(reads, []);
  assert.equal(listings, 0);

  // Appended in place: the directory does not change, the seat's row does.
  const at = new Date(Date.now() + 1000).toISOString();
  recordAgentInput(seats[1], at);
  reads = [];
  const second = pass();
  assert.equal(second[1].last_input_at, at);
  assert.deepEqual([second[0], second[2]], [first[0], first[2]]);
  assert.ok(reads.length > 0 && reads.every(file => file.startsWith('b.') || file.startsWith(seats[1].vendor_session_id)), reads.join());
});
