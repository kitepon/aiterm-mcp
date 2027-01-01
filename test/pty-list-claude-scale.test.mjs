// pty_list with many saved Claude seats: an unchanged transcript is read once, not on every pass (bug-owner-first-20270101/k1-product12-list).
import './seat-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { writeAgentMetadata } from '../dist/agent-shared.js';
import { initializeAgentActivity, recordAgentInput } from '../dist/agent-activity.js';
import { claudeSessionTranscriptPath, createClaudeAgentMetadata } from '../dist/harnesses/claude.js';
import { listSessionsResult } from '../dist/core.js';

const SEATS = 300;
const lineage = { agentRole: 'subagent', parentSessionId: 'host-root', delegationDepth: 1, lineage: 'host-root>x', delegationAllowed: true };
const native = () => ({ code: 0, stdout: ['plain', 'bash', 0, 80, 24].join('\t') + '\n', stderr: '' });

test('the second pass over more than 256 Claude seats reads no transcript', t => {
  const transcripts = new Set();
  const old = new Date(Date.now() - 10_000);
  for (let i = 0; i < SEATS; i++) {
    const meta = createClaudeAgentMetadata('c' + i, process.cwd(), 'none', null, null, lineage, null, null);
    writeAgentMetadata(meta);
    initializeAgentActivity(meta);
    recordAgentInput(meta);
    const file = claudeSessionTranscriptPath(meta);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ type: 'user', sessionId: meta.vendor_session_id, message: { content: 'x' } }) + '\n');
    fs.utimesSync(file, old, old);
    transcripts.add(file);
  }
  const open = fs.openSync;
  let reads = 0;
  t.mock.method(fs, 'openSync', (file, ...rest) => { if (transcripts.has(file)) reads++; return open(file, ...rest); });
  syncBuiltinESMExports();
  const pass = () => listSessionsResult([], native, { vanished: true }).sessions.filter(row => row.session_id !== 'plain');
  const first = pass();
  assert.equal(first.length, SEATS);
  assert.equal(reads, SEATS);
  reads = 0;
  assert.deepEqual(pass(), first);
  assert.equal(reads, 0);
});
