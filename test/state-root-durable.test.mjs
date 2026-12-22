import './seat-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const skip = process.platform === 'win32' && 'POSIX temp and HOME layout';
const dist = name => pathToFileURL(join(process.cwd(), 'dist', name)).href;
const fresh = t => { const root = realpathSync(mkdtempSync(join(tmpdir(), 'at-sr-'))); t.after(() => rmSync(root, { recursive: true, force: true })); return root; };
// A child with a clean environment: only what the state root reads.
function child(env, body) {
  const out = spawnSync(process.execPath, ['--input-type=module', '-e',
    `import * as sr from ${JSON.stringify(dist('state-root.js'))}; import * as as from ${JSON.stringify(dist('agent-shared.js'))}; ${body}`],
  { encoding: 'utf8', env: { PATH: process.env.PATH, ...env } });
  assert.equal(out.status, 0, out.stderr);
  return JSON.parse(out.stdout);
}

test('durable state root: the default is <HOME>/.aiterm/state, read-pure, and the old env choices keep their priority', { skip }, t => {
  const root = fresh(t), home = join(root, 'home'), tmp = join(root, 'tmp'), xdg = join(root, 'xdg'), base = join(root, 'base');
  for (const dir of [home, tmp, xdg, base]) mkdirSync(dir);
  const read = env => child({ HOME: home, TMPDIR: tmp, ...env }, 'console.log(JSON.stringify(sr.runtimeStateBase()))');
  assert.equal(read({}), join(home, '.aiterm', 'state'));
  assert.equal(existsSync(join(home, '.aiterm')), false, 'reading the state root creates nothing');
  assert.equal(read({ XDG_RUNTIME_DIR: xdg }), xdg);
  assert.equal(read({ XDG_RUNTIME_DIR: xdg, AITERM_STATE_BASE: base }), base);
  assert.equal(read({ XDG_RUNTIME_DIR: join(root, 'missing') }), join(home, '.aiterm', 'state'), 'a broken XDG_RUNTIME_DIR falls through to the durable default');
});

test('durable state root: HOME wins over os.homedir() only when absolute; an unusable home falls back to os.tmpdir()', { skip }, t => {
  const root = fresh(t), tmp = join(root, 'tmp'), home = join(root, 'home');
  mkdirSync(tmp); mkdirSync(home);
  const read = env => child({ TMPDIR: tmp, ...env }, 'console.log(JSON.stringify(sr.runtimeStateBase()))');
  assert.equal(read({ HOME: home }), join(home, '.aiterm', 'state'));
  assert.equal(read({ HOME: join(root, 'no-such-home') }), tmp, 'home is not an existing directory');
  const locked = join(root, 'locked'); mkdirSync(locked); chmodSync(locked, 0o500);
  t.after(() => { try { chmodSync(locked, 0o700); } catch { /* the temp root is already gone */ } });
  if (process.getuid?.() !== 0) assert.equal(read({ HOME: locked }), tmp, 'not writable');
  mkdirSync(join(home, '.aiterm'));
  assert.equal(read({ HOME: home }), join(home, '.aiterm', 'state'), 'the deepest existing ancestor decides');
  assert.equal(existsSync(join(home, '.aiterm', 'state')), false);
});

test('durable state root: stateRootCandidates lists the durable default beside XDG_RUNTIME_DIR', { skip }, t => {
  const root = fresh(t), home = join(root, 'home'), xdg = join(root, 'xdg');
  mkdirSync(home); mkdirSync(xdg);
  const candidates = child({ HOME: home, XDG_RUNTIME_DIR: xdg }, 'console.log(JSON.stringify(as.stateRootCandidates()))');
  assert.ok(candidates.some(candidate => candidate.startsWith(join(home, '.aiterm', 'state') + sep)));
  assert.ok(candidates.some(candidate => candidate.startsWith(xdg + sep)));
});

test('durable state root: the first run seeds agents from the old os.tmpdir() state, atomically and without touching the old one', { skip }, t => {
  const root = fresh(t), home = join(root, 'home'), tmp = join(root, 'tmp');
  mkdirSync(home); mkdirSync(tmp);
  const uid = process.getuid();
  const legacy = join(tmp, 'aiterm-mcp-' + uid), legacyAgents = join(legacy, 'agents'), launch = 'a'.repeat(32);
  mkdirSync(legacyAgents, { recursive: true });
  const agent = { aiterm_session: 's1', launch_id: launch, event_file: join(legacyAgents, 's1.' + launch + '.events.jsonl'),
    claude_settings: join(legacyAgents, 's1.' + launch + '.claude-settings.json'), cursor_caller_mcp_dir: join(legacyAgents, 's1.' + launch + '.cursor-plugin'),
    cwd: join(legacyAgents, 'not-an-agents-dir-field'), result_file: '/elsewhere/result.json' };
  writeFileSync(join(legacyAgents, 's1.' + launch + '.agent.json'), JSON.stringify(agent));
  const recipe = '{"recipe":"pinned by sha256 in lifecycle.json"}\n';
  writeFileSync(join(legacyAgents, 's1.' + launch + '.resume.json'), recipe);
  writeFileSync(join(legacyAgents, 's1.' + launch + '.lifecycle.json'), '{}');
  writeFileSync(join(legacyAgents, 's1.agent-send.lock'), 'lock'); writeFileSync(join(legacyAgents, 's1.' + launch + '.events.tmp'), 'tmp');
  mkdirSync(join(legacyAgents, 's1.' + launch + '.cursor-plugin', 'nested'), { recursive: true });
  writeFileSync(join(legacyAgents, 's1.' + launch + '.cursor-plugin', 'nested', 'mcp.json'), '{"k":1}');
  mkdirSync(join(legacyAgents, 's1.' + launch + '.other-dir'));
  writeFileSync(join(legacy, 'terminal-seats.json'), '{"seats":[]}');
  const result = child({ HOME: home, TMPDIR: tmp }, 'const root = as.ensureStateRoot(); console.log(JSON.stringify({ root, again: as.ensureStateRoot() }))');
  const agents = join(result.root, 'agents');
  assert.equal(result.root, join(home, '.aiterm', 'state', 'aiterm-mcp-' + uid));
  assert.equal(result.again, result.root);
  const moved = JSON.parse(readFileSync(join(agents, 's1.' + launch + '.agent.json'), 'utf8'));
  assert.equal(moved.event_file, join(agents, 's1.' + launch + '.events.jsonl'));
  assert.equal(moved.claude_settings, join(agents, 's1.' + launch + '.claude-settings.json'));
  assert.equal(moved.cursor_caller_mcp_dir, join(agents, 's1.' + launch + '.cursor-plugin'));
  assert.equal(moved.cwd, agent.cwd, 'only the agents-directory fields are rewritten');
  assert.equal(moved.result_file, '/elsewhere/result.json');
  assert.equal(readFileSync(join(agents, 's1.' + launch + '.resume.json'), 'utf8'), recipe, 'the recipe is copied byte for byte');
  assert.ok(existsSync(join(agents, 's1.' + launch + '.lifecycle.json')));
  assert.equal(readFileSync(join(agents, 's1.' + launch + '.cursor-plugin', 'nested', 'mcp.json'), 'utf8'), '{"k":1}');
  assert.deepEqual(readdirSync(agents).filter(f => f.endsWith('.lock') || f.endsWith('.tmp') || f.includes('other-dir')), []);
  assert.equal((statSync(join(agents, 's1.' + launch + '.agent.json')).mode & 0o777), 0o600);
  assert.equal(readFileSync(join(result.root, 'terminal-seats.json'), 'utf8'), '{"seats":[]}');
  assert.deepEqual(readdirSync(result.root).filter(f => f.startsWith('agents.seed-')), [], 'no staging directory is left');
  assert.equal(JSON.parse(readFileSync(join(legacyAgents, 's1.' + launch + '.agent.json'), 'utf8')).event_file, agent.event_file, 'the old state is untouched');
  assert.ok(existsSync(join(legacyAgents, 's1.agent-send.lock')));
});

test('durable state root: nothing is seeded when the new agents directory exists or another base is chosen', { skip }, t => {
  const root = fresh(t), home = join(root, 'home'), tmp = join(root, 'tmp'), xdg = join(root, 'xdg');
  for (const dir of [home, tmp, xdg]) mkdirSync(dir);
  const uid = process.getuid(), legacyAgents = join(tmp, 'aiterm-mcp-' + uid, 'agents');
  mkdirSync(legacyAgents, { recursive: true }); writeFileSync(join(legacyAgents, 'x.json'), '{}');
  const withXdg = child({ HOME: home, TMPDIR: tmp, XDG_RUNTIME_DIR: xdg }, 'console.log(JSON.stringify(as.ensureStateRoot()))');
  assert.deepEqual(readdirSync(join(withXdg, 'agents')), [], 'XDG_RUNTIME_DIR is not the durable default');
  mkdirSync(join(home, '.aiterm', 'state', 'aiterm-mcp-' + uid, 'agents'), { recursive: true });
  const durable = child({ HOME: home, TMPDIR: tmp }, 'console.log(JSON.stringify(as.ensureStateRoot()))');
  assert.deepEqual(readdirSync(join(durable, 'agents')), [], 'an existing agents directory is never overwritten');
});
