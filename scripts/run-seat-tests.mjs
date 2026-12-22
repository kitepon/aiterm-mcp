#!/usr/bin/env node
import '../test/seat-env.mjs';
import { spawnSync } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { readdirSync, statSync } from 'node:fs';

const args = process.argv.slice(2);
const valid = file => file === 'test/*.test.mjs'
  ? readdirSync('test').some(name => name.endsWith('.test.mjs'))
  : /^(?:test|scripts)\/(?:[\w-]+\/)*[\w.-]+\.test\.mjs$/.test(file) && statSync(file, { throwIfNoEntry: false })?.isFile();
if (args[0] !== '--test' || args.length < 2 || !args.slice(1).every(valid)) {
  throw new Error('test files must be explicit repository tests or test/*.test.mjs');
}
// node --test preloads only its workers; this parent owns their Windows temp tree.
// Windows: each seat test starts psmux + pwsh (+ Git bash); one worker per core starved them (fixture boot 6-10 s, run 49095807420). Half the cores.
// macOS: self-hosted mac-kite also carries production seats; 2 workers keep /dev/ttys* and tmux bounded.
const limit = process.platform === 'win32' ? Math.max(2, Math.floor(availableParallelism() / 2)) : process.platform === 'darwin' ? 2 : 0;
const concurrency = limit && !args.some((arg) => arg.startsWith('--test-concurrency')) ? [`--test-concurrency=${limit}`] : [];
const result = spawnSync(process.execPath, ['--import', './test/seat-env.mjs', ...concurrency, ...args], { stdio: 'inherit' });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
