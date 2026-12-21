import './seat-env.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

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
