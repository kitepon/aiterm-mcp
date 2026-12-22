import './seat-env.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { readFileSync, symlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const bin = name => fileURLToPath(new URL(`../dist/${name}.js`, import.meta.url));
const run = (name, ...args) => spawnSync(process.execPath, [bin(name), ...args], { encoding: 'utf8', env: { ...process.env, AITERM_STATE_ROOT: undefined } });

for (const [name, pattern] of [
  ['runtime-errors-cli', /Usage: aiterm-runtime-errors/],
  ['aiterm-wait-cli', /usage: aiterm-wait --session/],
  ['remote-terminal-cli', /usage: aiterm-remote-terminal serve/],
  ['setup-cli', /Usage: aiterm-setup/],
  ['update-cli', /Usage: aiterm-update/],
]) {
  test(`${name}: --help and -h print English usage on stdout and exit 0`, () => {
    for (const flag of ['--help', '-h']) {
      const result = run(name, flag);
      assert.equal(result.status, 0, `${flag}: ${result.stderr}`);
      assert.match(result.stdout, pattern);
      assert.doesNotMatch(result.stdout, /[\u3040-\u30ff\u4e00-\u9fff]/u);
    }
  });
}

test('aiterm-runtime-errors: a usage error prints usage and a usage code, not a store failure', () => {
  const result = run('runtime-errors-cli', 'ack', '--cursor');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Usage: aiterm-runtime-errors/);
  assert.equal(JSON.parse(result.stdout).code, 'AITERM_RUNTIME_ERRORS_USAGE');
});

test('aiterm-remote-terminal: no command still exits 64 with usage', () => {
  const result = run('remote-terminal-cli');
  assert.equal(result.status, 64);
  assert.match(result.stderr, /usage: aiterm-remote-terminal/);
});

test('compacted remote and terminal arguments fail as one readable line', async () => {
  const { parseCompactArgument, remoteInputSchema } = await import('../dist/remote-contract.js');
  assert.throws(() => parseCompactArgument(remoteInputSchema, { host: 5 }, 'remote'), error => {
    assert.match(error.message, /^REMOTE_INVALID: remote\.host: /);
    assert.doesNotMatch(error.message, /[\[\]{}"]|\n/);
    return true;
  });
});

test('every package.json bin answers --help and -h on stdout with exit 0', () => {
  const { bin: bins } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(Object.keys(bins).length, 13);
  for (const [command, target] of Object.entries(bins)) {
    for (const flag of ['--help', '-h']) {
      const result = run(target.replace(/^dist\/|\.js$/g, ''), flag);
      assert.equal(result.status, 0, `${command} ${flag}: ${result.stderr}`);
      assert.match(result.stdout, /usage/i, command);
    }
  }
});

test('aiterm-session-alive: bad arguments are "cannot tell" (2), never "absent" (1)', () => {
  for (const args of [[], ['--tmpdir', '/dir'], ['seat-1', '--tmp', '/custom/base'], ['-seat'], ['--helpp'], ['seat-1', '--tmpdir', 'relative'], ['seat-1', 'extra']]) {
    const result = run('session-alive-cli', ...args);
    assert.equal(result.status, 2, args.join(' '));
    assert.match(result.stderr, /usage: aiterm-session-alive/);
  }
});

test('unknown flags are refused instead of ignored', () => {
  const uuid = '00000000-0000-0000-0000-000000000000';
  const parent = run('parent-delivery-cli', 'codex', 'state', '--thread', uuid, '--delivery', uuid, '--codex_home', '/x');
  assert.equal(parent.status, 1);
  assert.equal(JSON.parse(parent.stdout).code, 'PARENT_DELIVERY_USAGE');
  const transcript = run('transcript-read-cli', '--session', 'a', '--max_bytes', '1');
  assert.equal(transcript.status, 2);
  assert.equal(JSON.parse(transcript.stdout).code, 'ARGUMENT_INVALID');
  const mcp = run('index', '--unknown');
  assert.equal(mcp.status, 2);
  assert.match(mcp.stderr, /Usage: aiterm-mcp/);
});

test('aiterm-remote help names the invoked command', { skip: process.platform === 'win32' }, () => {
  const link = join(mkdtempSync(join(tmpdir(), 'cli-help-')), 'aiterm-remote');
  symlinkSync(bin('remote-terminal-cli'), link);
  assert.match(spawnSync(process.execPath, [link, '--help'], { encoding: 'utf8' }).stdout, /^usage: aiterm-remote serve/);
});
