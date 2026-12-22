import './seat-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const skip = process.platform === 'win32' && 'POSIX temp and HOME layout';
const dist = name => pathToFileURL(join(process.cwd(), 'dist', name)).href;
const fresh = t => { const root = realpathSync(mkdtempSync(join(tmpdir(), 'at-sr-'))); t.after(() => rmSync(root, { recursive: true, force: true })); return root; };
// A child with a clean environment: only what the state root reads.
function child(env, body) {
  const out = spawnSync(process.execPath, ['--input-type=module', '-e',
    `import ${JSON.stringify(dist('core.js'))}; import * as sr from ${JSON.stringify(dist('state-root.js'))}; import * as as from ${JSON.stringify(dist('agent-shared.js'))}; ${body}`],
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

const LAUNCH = 'a'.repeat(32);
/** A 0.70.183 state under os.tmpdir() of an isolated HOME, with one seat per name. */
function legacyState(t, names = ['s1']) {
  const root = fresh(t), home = join(root, 'home'), tmp = join(root, 'tmp'), uid = process.getuid();
  mkdirSync(home); mkdirSync(tmp);
  const legacy = join(tmp, 'aiterm-mcp-' + uid), agents = join(legacy, 'agents'), newRoot = join(home, '.aiterm', 'state', 'aiterm-mcp-' + uid);
  mkdirSync(agents, { recursive: true });
  const file = (name, suffix) => join(agents, name + '.' + LAUNCH + suffix);
  for (const name of names) writeFileSync(file(name, '.agent.json'), JSON.stringify({ aiterm_session: name, launch_id: LAUNCH,
    event_file: file(name, '.events.jsonl'), cursor_caller_mcp_dir: file(name, '.cursor-plugin'), cwd: join(agents, 'not-a-field'), result_file: '/elsewhere/result.json' }));
  const run = () => {
    const out = spawnSync(process.execPath, ['--input-type=module', '-e',
      `import ${JSON.stringify(dist('core.js'))}; import * as as from ${JSON.stringify(dist('agent-shared.js'))}; const root = as.ensureStateRoot(); console.log(JSON.stringify({ root, again: as.ensureStateRoot() }))`],
    { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: home, TMPDIR: tmp } });
    assert.equal(out.status, 0, out.stderr);
    return { ...JSON.parse(out.stdout), stderr: out.stderr };
  };
  return { root, home, tmp, legacy, agents, newRoot, file, run };
}

test('state migration: a live 0.70.183 seat keeps the old root as the only source of truth', { skip }, t => {
  const s = legacyState(t);
  const owner = join(s.legacy, 'parent-deliveries', 'active', 'o1');
  const busy = [
    [s.file('s1', '.wait.lock'), JSON.stringify({ pid: process.pid })],
    [join(s.legacy, 'terminal-forward-r1.launch'), String(Date.now() + 60_000)],
    [join(owner, 'owner.json'), JSON.stringify({ pid: process.pid, closed: false })],
  ];
  for (const [path_, text] of busy) {
    mkdirSync(join(path_, '..'), { recursive: true });
    writeFileSync(path_, text);
    assert.equal(s.run().root, s.legacy, path_);
    assert.equal(existsSync(s.newRoot), false);
    rmSync(path_);
    if (path_.startsWith(owner)) rmSync(owner, { recursive: true });
  }
  assert.equal(s.run().root, s.newRoot, 'quiescent now');
});

test('state migration: a quiescent root moves whole, with paths, hook_root and claim links rewritten', { skip }, t => {
  const s = legacyState(t);
  const recipe = '{"recipe":"pinned by sha256 in lifecycle.json"}\n';
  writeFileSync(s.file('s1', '.resume.json'), recipe);
  writeFileSync(join(s.agents, 's1.agent-send.lock'), '999999999'); writeFileSync(s.file('s1', '.events.tmp'), 'tmp');
  mkdirSync(join(s.file('s1', '.cursor-plugin'), 'nested'), { recursive: true });
  writeFileSync(join(s.file('s1', '.cursor-plugin'), 'nested', 'mcp.json'), '{"k":1}');
  writeFileSync(join(s.legacy, 'terminal-seats.json'), '{"seats":[]}');
  const record = JSON.stringify({ delivery_id: 'd1', parent: { hook_root: join(s.legacy, 'claude-parent-hooks') } });
  const active = join(s.legacy, 'claude-parent-deliveries', 'active', 'o1'), claims = join(s.legacy, 'parent-deliveries', 'claims');
  mkdirSync(active, { recursive: true }); mkdirSync(claims, { recursive: true });
  writeFileSync(join(active, 'owner.json'), JSON.stringify({ pid: process.pid, closed: true }));
  writeFileSync(join(active, 'd1.json'), record);
  linkSync(join(active, 'd1.json'), join(claims, 's1.json'));
  const result = s.run();
  assert.equal(result.root, s.newRoot, result.stderr);
  assert.equal(result.again, s.newRoot);
  assert.ok(existsSync(join(s.newRoot, '.migrated')));
  assert.equal(existsSync(s.legacy), false, 'the old root is removed');
  const agents = join(s.newRoot, 'agents'), name = 's1.' + LAUNCH;
  const moved = JSON.parse(readFileSync(join(agents, name + '.agent.json'), 'utf8'));
  assert.equal(moved.event_file, join(agents, name + '.events.jsonl'));
  assert.equal(moved.cursor_caller_mcp_dir, join(agents, name + '.cursor-plugin'));
  assert.equal(moved.cwd, join(s.agents, 'not-a-field'), 'only the agents-directory fields are rewritten');
  assert.equal(moved.result_file, '/elsewhere/result.json');
  assert.equal(readFileSync(join(agents, name + '.resume.json'), 'utf8'), recipe);
  assert.equal(readFileSync(join(agents, name + '.cursor-plugin', 'nested', 'mcp.json'), 'utf8'), '{"k":1}');
  assert.deepEqual(readdirSync(agents).filter(f => f.endsWith('.lock') || f.endsWith('.tmp')), []);
  assert.equal(readFileSync(join(s.newRoot, 'terminal-seats.json'), 'utf8'), '{"seats":[]}');
  const owned = join(s.newRoot, 'claude-parent-deliveries', 'active', 'o1', 'd1.json'), claim = join(s.newRoot, 'parent-deliveries', 'claims', 's1.json');
  assert.equal(JSON.parse(readFileSync(owned, 'utf8')).parent.hook_root, join(s.newRoot, 'claude-parent-hooks'));
  assert.equal(statSync(claim).ino, statSync(owned).ino, 'the claim is a hard link again');
  assert.deepEqual(readdirSync(join(s.newRoot, '..')).filter(f => f.includes('.migrate')), [], 'no staging or lock is left');
});

test('state migration: one corrupt agent record is skipped and named; the healthy seats move and nothing is lost', { skip }, t => {
  const s = legacyState(t, ['s1', 's2', 's3']);
  writeFileSync(s.file('bad', '.agent.json'), '{"aiterm_session":');
  const result = s.run();
  assert.equal(result.root, s.newRoot, result.stderr);
  assert.equal(readdirSync(join(s.newRoot, 'agents')).filter(f => f.endsWith('.agent.json')).length, 3);
  assert.match(result.stderr, /skipped .*bad\.a+\.agent\.json \(not valid JSON\)/);
  assert.equal(readFileSync(s.file('bad', '.agent.json'), 'utf8'), '{"aiterm_session":', 'the skipped file is kept in the old root');
});

test('state migration: a fatal error keeps the old root and a later start retries', { skip }, t => {
  const s = legacyState(t);
  mkdirSync(join(s.newRoot, '..'), { recursive: true });
  writeFileSync(s.newRoot, 'not a directory');
  const failed = s.run();
  assert.equal(failed.root, s.legacy);
  assert.match(failed.stderr, /state migration: failed, staying on/);
  assert.deepEqual(readdirSync(join(s.newRoot, '..')), ['aiterm-mcp-' + process.getuid()], 'no staging or lock is left');
  rmSync(s.newRoot);
  assert.equal(s.run().root, s.newRoot);
});

test('state migration: a fresh durable root is stamped, so a later old-style root never pulls the state back', { skip }, t => {
  const s = legacyState(t);
  rmSync(s.legacy, { recursive: true });
  assert.equal(s.run().root, s.newRoot);
  assert.ok(existsSync(join(s.newRoot, '.migrated')));
  mkdirSync(s.agents, { recursive: true });
  assert.equal(s.run().root, s.newRoot);
});

test('state migration: another chosen base never migrates', { skip }, t => {
  const s = legacyState(t), xdg = join(s.root, 'xdg');
  mkdirSync(xdg);
  const root = child({ HOME: s.home, TMPDIR: s.tmp, XDG_RUNTIME_DIR: xdg }, 'console.log(JSON.stringify(as.ensureStateRoot()))');
  assert.deepEqual(readdirSync(join(root, 'agents')), []);
  assert.ok(existsSync(s.file('s1', '.agent.json')));
  assert.equal(existsSync(s.newRoot), false);
});
