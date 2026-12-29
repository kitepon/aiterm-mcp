// The catalog probe deletes the empty conversation its own session/new saved, and nothing else.
import './seat-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ID = '11111111-2222-4333-8444-00000000000c';
const probe = path.resolve('dist/antigravity-catalog-probe.js');

function run({ id = ID, version = '1.6.5', clean = '', families = 1, file = false }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-probe-')), win = process.platform === 'win32';
  const log = path.join(dir, 'calls'), brain = path.join(dir, '.gemini', 'antigravity-cli', 'brain', ID);
  fs.mkdirSync(path.join(brain, 'scratch'), { recursive: true }); fs.mkdirSync(path.join(brain, '.user_uploaded'));
  if (file) fs.writeFileSync(path.join(brain, 'scratch', 'kept'), 'x');
  const script = path.join(dir, 'fake.cjs'), bin = path.join(dir, win ? 'agy.cmd' : 'agy');
  fs.writeFileSync(script, (win ? '' : `#!${process.execPath}\n`) + `
const args = process.argv.slice(2);
require('node:fs').appendFileSync(${JSON.stringify(log)}, args.join(' ') + '\\n');
if (args[0] === 'conversations') { ${clean} }
else require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const { id, method } = JSON.parse(line);
  const result = method === 'initialize' ? { protocolVersion: 1, agentInfo: { version: ${JSON.stringify(version)} } }
    : { sessionId: ${JSON.stringify(id)}, configOptions: [{ id: 'model', currentValue: 'm', options: [{ value: 'm' }, { value: 'n' }].slice(0, ${families}) }] };
  console.log(JSON.stringify({ jsonrpc: '2.0', id, result }));
});`, { mode: 0o755 });
  if (win) fs.writeFileSync(bin, `@echo off\r\n"${process.execPath}" "%~dp0fake.cjs" %*\r\n`); else fs.renameSync(script, bin);
  const r = spawnSync(process.execPath, [probe, bin], { cwd: dir, encoding: 'utf8', env: { ...process.env, HOME: dir } });
  const out = { status: r.status, stdout: r.stdout, cleaned: fs.readFileSync(log, 'utf8').trim().split('\n').slice(1), brain: fs.existsSync(brain), kept: fs.existsSync(path.join(brain, 'scratch', 'kept')) };
  fs.rmSync(dir, { recursive: true, force: true });
  return out;
}
const command = `conversations clean --yes ${ID}`;

test('the probe removes its own conversation and the empty folders it left', () => {
  const r = run({});
  assert.equal(r.status, 0);
  assert.deepEqual([r.cleaned, r.brain], [[command], false]);
  // The second family is answered with the first one's value, so that catalog is refused: the cleanup runs then too.
  const refused = run({ families: 2 });
  assert.deepEqual([refused.status, refused.cleaned, refused.brain], [1, [command], false]);
  const kept = run({ file: true });
  assert.deepEqual([kept.status, kept.kept], [0, true], 'a folder with a file stays');
});

test('a cleanup that prints, fails or hangs leaves the catalog as it is', () => {
  for (const clean of ["console.log('Deleted 1')", 'process.exitCode = 1', 'setInterval(() => {}, 1000)']) {
    const r = run({ clean });
    assert.equal(r.status, 0, clean);
    assert.equal(JSON.parse(r.stdout).default_model, 'm', clean);
    assert.equal(r.brain, !clean.startsWith('console'), clean);
  }
});

test('no cleanup without a UUID or with an agy that has no such command', () => {
  for (const o of [{ id: '--older-than=0s' }, { id: 'fixture' }, { version: '1.5.18' }, { version: '1.5.9' }]) assert.deepEqual(run(o).cleaned, [], JSON.stringify(o));
  assert.deepEqual(run({ version: '1.5.19' }).cleaned, [command]);
});
