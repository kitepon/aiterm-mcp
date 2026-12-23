import './seat-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync, realpathSync } from 'node:fs';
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
  const stamps = () => { try { return readdirSync(join(newRoot, '.migrated-from')).length; } catch { return 0; } };
  return { root, home, tmp, legacy, agents, newRoot, file, run, stamps };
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

test('SEC-301: a legacy root that is a link or writable by others is neither used nor imported', { skip }, t => {
  for (const spoil of [s => { chmodSync(s.legacy, 0o777); }, s => { const away = join(s.root, 'away'); renameSync(s.legacy, away); symlinkSync(away, s.legacy); }]) {
    const s = legacyState(t);
    writeFileSync(join(s.legacy, 'planted.lock'), JSON.stringify({ pid: process.pid }));
    spoil(s);
    const out = s.run();
    assert.equal(out.root, s.newRoot, out.stderr);
    assert.deepEqual(readdirSync(join(s.newRoot, 'agents')), []);
    assert.equal(existsSync(join(s.legacy, 'planted.lock')), true, 'left as it was');
    assert.match(out.stderr, /neither used nor imported/);
  }
});

test('SEC-301: links and files others may write are not imported, and a planted lock of that kind does not hold the old root', { skip }, t => {
  const s = legacyState(t);
  const outside = join(s.root, 'outside'); writeFileSync(outside, JSON.stringify({ pid: process.pid }));
  symlinkSync(outside, join(s.legacy, 'agents', 'planted.lock'));
  symlinkSync(outside, join(s.legacy, 'agents', 'planted.json'));
  writeFileSync(join(s.legacy, 'agents', 'open.json'), '{}'); chmodSync(join(s.legacy, 'agents', 'open.json'), 0o666);
  const out = s.run();
  assert.equal(out.root, s.newRoot, out.stderr);
  const moved = readdirSync(join(s.newRoot, 'agents'));
  assert.ok(moved.some(name => name.endsWith('.agent.json')) && !moved.includes('planted.json') && !moved.includes('open.json'), moved.join());
  assert.equal(statSync(join(s.newRoot, 'agents', moved[0])).mode & 0o777, 0o600);
  assert.match(out.stderr, /symbolic link/);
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
  assert.equal(s.stamps(), 1);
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
  // The failed attempt parks its work as the resting staging for the next start; no lock, own file or work directory is left.
  const left = readdirSync(join(s.newRoot, '..')).filter(name => name !== 'aiterm-mcp-' + process.getuid());
  assert.equal(left.length, 1);
  assert.match(left[0], /^\.aiterm-mcp-\d+\.migrate-stage-[0-9a-f]{64}$/);
  rmSync(s.newRoot);
  assert.equal(s.run().root, s.newRoot);
  assert.deepEqual(readdirSync(join(s.newRoot, '..')), ['aiterm-mcp-' + process.getuid()], 'the resumed staging is gone once published');
});

test('state migration: a fresh durable root is stamped, so a later old-style root never pulls the state back', { skip }, t => {
  const s = legacyState(t);
  rmSync(s.legacy, { recursive: true });
  assert.equal(s.run().root, s.newRoot);
  assert.equal(s.stamps(), 1);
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

/** A second client's os.tmpdir() beside the one of legacyState: its own legacy root, the same HOME. */
function otherTmp(s, dir, seat) {
  const tmp = join(s.root, dir), legacy = join(tmp, 'aiterm-mcp-' + process.getuid());
  mkdirSync(tmp, { recursive: true });
  const run = () => {
    const out = spawnSync(process.execPath, ['--input-type=module', '-e',
      `import ${JSON.stringify(dist('core.js'))}; import * as as from ${JSON.stringify(dist('agent-shared.js'))}; console.log(JSON.stringify(as.ensureStateRoot()))`],
    { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: s.home, TMPDIR: tmp } });
    assert.equal(out.status, 0, out.stderr);
    return { root: JSON.parse(out.stdout), stderr: out.stderr };
  };
  if (seat) {
    mkdirSync(join(legacy, 'agents'), { recursive: true });
    writeFileSync(join(legacy, 'agents', seat + '.' + LAUNCH + '.agent.json'), JSON.stringify({ aiterm_session: seat, launch_id: LAUNCH }));
  }
  return { tmp, legacy, run };
}
function delivery(legacy, id, claim) {
  const active = join(legacy, 'claude-parent-deliveries', 'active', 'o-' + id), claims = join(legacy, 'parent-deliveries', 'claims');
  mkdirSync(active, { recursive: true }); mkdirSync(claims, { recursive: true });
  writeFileSync(join(active, 'owner.json'), JSON.stringify({ pid: 999999999, closed: true }));
  writeFileSync(join(active, id + '.json'), JSON.stringify({ delivery_id: id }));
  linkSync(join(active, id + '.json'), join(claims, claim + '.json'));
}
const seats = root => readdirSync(join(root, 'agents')).filter(f => f.endsWith('.agent.json')).map(f => f.split('.')[0]).sort();

test('state migration: a fresh TMPDIR does not hide the seats of another; both move in and claim links survive', { skip }, t => {
  const s = legacyState(t, ['one']), fresh2 = otherTmp(s, 'fresh2');
  delivery(s.legacy, 'd1', 'one');
  assert.equal(fresh2.run().root, s.newRoot);
  const lock = s.file('one', '.wait.lock');
  writeFileSync(lock, JSON.stringify({ pid: process.pid }));
  assert.equal(s.run().root, s.legacy, 'the live seat of the first TMPDIR stays visible');
  rmSync(lock);
  const two = otherTmp(s, 't2', 'two');
  delivery(two.legacy, 'd2', 'two');
  assert.equal(two.run().root, s.newRoot);
  const result = s.run();
  assert.equal(result.root, s.newRoot, result.stderr);
  assert.deepEqual(seats(s.newRoot), ['one', 'two']);
  for (const [id, claim] of [['d1', 'one'], ['d2', 'two']])
    assert.equal(statSync(join(s.newRoot, 'parent-deliveries', 'claims', claim + '.json')).ino,
      statSync(join(s.newRoot, 'claude-parent-deliveries', 'active', 'o-' + id, id + '.json')).ino, id);
  assert.equal(existsSync(s.legacy), false);
  assert.equal(existsSync(two.legacy), false);
  assert.equal(s.stamps(), 3);

  const three = otherTmp(s, 't3', 'one');
  const mine = join(s.newRoot, 'agents', 'one.' + LAUNCH + '.agent.json'), kept = readFileSync(mine, 'utf8');
  const collided = three.run();
  assert.equal(collided.root, s.newRoot, collided.stderr);
  assert.equal(readFileSync(mine, 'utf8'), kept, 'the existing file wins');
  assert.match(collided.stderr, /1 already existed; the old state is kept/);
  assert.ok(existsSync(join(three.legacy, 'agents', 'one.' + LAUNCH + '.agent.json')));
});

const seatMap = seats_ => JSON.stringify({ schema: 'aiterm.terminal-seats.v1', seats: seats_ });
/** A new root that already holds another root's state, and one quiescent legacy root to merge into it. */
async function terminalSeats(t, durable, incoming, probes = {}) {
  const sm = await import(dist('state-migration.js'));
  sm.setMigrationProbes({ listSessions: () => ({ code: 0, stdout: '', stderr: '' }), identities: () => [], ...probes });
  const durableBase = fresh(t), newRoot = join(durableBase, 'new'), legacyRoot = join(durableBase, 'legacy');
  mkdirSync(join(newRoot, '.migrated-from'), { recursive: true }); mkdirSync(legacyRoot);
  const target = join(newRoot, 'terminal-seats.json');
  writeFileSync(target, durable); writeFileSync(join(legacyRoot, 'terminal-seats.json'), incoming);
  sm.migrateOrStampLocked({ durableBase, newRoot, legacyRoot });
  return { newRoot, legacyRoot, target, seats: () => JSON.parse(readFileSync(target, 'utf8')).seats };
}

test('state migration: terminal seats of a second legacy root merge per session into an empty or disjoint map', async t => {
  const empty = await terminalSeats(t, seatMap({}), seatMap({ a: 'r1' }));
  assert.deepEqual(empty.seats(), { a: 'r1' });
  assert.equal(existsSync(empty.legacyRoot), false);
  const disjoint = await terminalSeats(t, seatMap({ b: 'r2' }), seatMap({ a: 'r1' }));
  assert.deepEqual(disjoint.seats(), { a: 'r1', b: 'r2' });
  assert.equal(existsSync(disjoint.legacyRoot), false);
});

test('state migration: the same terminal binding is no collision; a different one keeps the existing map entry and the old root', async t => {
  const same = await terminalSeats(t, seatMap({ a: 'r1' }), seatMap({ a: 'r1' }));
  assert.equal(existsSync(same.legacyRoot), false);
  const conflict = await terminalSeats(t, seatMap({ a: 'r1' }), seatMap({ a: 'r2', b: 'r3' }));
  assert.deepEqual(conflict.seats(), { a: 'r1', b: 'r3' });
  assert.ok(existsSync(conflict.legacyRoot));
  const broken = await terminalSeats(t, 'broken', seatMap({ a: 'r1' }));
  assert.equal(readFileSync(broken.target, 'utf8'), 'broken');
  assert.ok(existsSync(broken.legacyRoot));
});

test('state migration: a seat starting during the merge restores the exact terminal seat map', async t => {
  let calls = 0;
  const before = '{ "schema": "aiterm.terminal-seats.v1", "seats": { "b": "r2" } }\n';
  // The third session list is the one taken after the merge.
  const s = await terminalSeats(t, before, seatMap({ a: 'r1' }), { listSessions: () => ({ code: 0, stdout: ++calls > 2 ? 'x\n' : '', stderr: '' }) });
  assert.equal(calls, 3);
  assert.equal(readFileSync(s.target, 'utf8'), before);
  assert.ok(existsSync(s.legacyRoot));
  assert.deepEqual(readdirSync(s.newRoot).sort(), ['.migrated-from', 'terminal-seats.json']);
});

const lockOf = s => join(s.home, '.aiterm', 'state', '.aiterm-mcp-' + process.getuid() + '.migrate.lock');

test('state migration: a migration lock whose pid now belongs to another process is cleared at once', { skip }, t => {
  const s = legacyState(t);
  mkdirSync(join(lockOf(s), '..'), { recursive: true });
  writeFileSync(lockOf(s), JSON.stringify({ pid: process.pid, started_identity: 'Thu Jan  1 00:00:00 1970' }));
  const started = Date.now(), result = s.run();
  assert.equal(result.root, s.newRoot, result.stderr);
  assert.ok(Date.now() - started < 20_000, 'no 30 s wait');
});

test('state migration: a live holder in another TZ keeps its migration lock', { skip }, async t => {
  const s = legacyState(t);
  const node = (tz, body) => spawn(process.execPath, ['--input-type=module', '-e',
    `import ${JSON.stringify(dist('core.js'))}; import * as as from ${JSON.stringify(dist('agent-shared.js'))};
     import * as sm from ${JSON.stringify(dist('state-migration.js'))}; import { defaultStateRoots } from ${JSON.stringify(dist('state-root.js'))}; ${body}`],
  { env: { PATH: process.env.PATH, HOME: s.home, TMPDIR: s.tmp, TZ: tz } });
  const holder = node('UTC', `const release = sm.acquireMigrationLock(defaultStateRoots()); console.log('held');
    process.stdin.once('data', () => { release(); process.exit(0); });`);
  t.after(() => holder.kill());
  await new Promise(done => holder.stdout.once('data', done));
  const waiter = node('Asia/Tokyo', 'console.log(JSON.stringify(as.ensureStateRoot())); process.exit(0);');
  let out = '', released = false;
  waiter.stdout.on('data', chunk => out += chunk);
  const closed = new Promise(done => waiter.on('close', () => done(released)));
  await new Promise(done => setTimeout(done, 3000));
  released = true; holder.stdin.write('go');
  assert.equal(await closed, true, 'the waiter finished before the holder released');
  assert.equal(JSON.parse(out), s.newRoot);
});

test('state migration: a symlinked TMPDIR stamped while fresh stays stamped after the legacy root appears', { skip }, t => {
  const s = legacyState(t), real = join(s.root, 'real'), link = join(s.root, 'link');
  mkdirSync(real); symlinkSync(real, link);
  const client = otherTmp(s, 'link');
  assert.equal(client.run().root, s.newRoot);
  mkdirSync(join(client.legacy, 'agents'), { recursive: true });
  assert.equal(client.run().root, s.newRoot);
  assert.equal(otherTmp(s, 'real').run().root, s.newRoot, 'the same root by its real path');
});

test('state migration: delivery owners starting together all end on one root', { skip }, async t => {
  for (let round = 0; round < 6; round++) {
    const s = legacyState(t, Array.from({ length: 120 }, (_, i) => 'seat' + i));
    const body = `import ${JSON.stringify(dist('core.js'))}; import { ParentDeliveryManager } from ${JSON.stringify(dist('parent-delivery.js'))};
      import * as as from ${JSON.stringify(dist('agent-shared.js'))};
      const managers = [new ParentDeliveryManager({ parent_kind: 'claude' }), new ParentDeliveryManager({ parent_kind: 'claude', remote: true })];
      await new Promise(done => setTimeout(done, 700));
      console.log(JSON.stringify(as.ensureStateRoot())); process.exit(0);`;
    const roots = await Promise.all(Array.from({ length: 3 + round % 2 }, async (_, i) => {
      await new Promise(done => setTimeout(done, i * (round * 8 % 41)));
      const child = spawn(process.execPath, ['--input-type=module', '-e', body], { env: { PATH: process.env.PATH, HOME: s.home, TMPDIR: s.tmp } });
      let out = '', err = '';
      child.stdout.on('data', chunk => out += chunk); child.stderr.on('data', chunk => err += chunk);
      const code = await new Promise(done => child.on('close', done));
      assert.equal(code, 0, err);
      return JSON.parse(out);
    }));
    assert.equal(new Set(roots).size, 1, `round ${round}: ${roots.join(' ')}`);
    assert.equal(seats(roots[0]).length, 120, `round ${round}`);
    assert.equal(existsSync(roots[0] === s.newRoot ? s.legacy : join(s.newRoot, 'agents')), false, `round ${round}: one root only`);
  }
});

test('state migration: records that are not JSON objects are skipped one by one, and a dead holder lock is cleared', { skip }, t => {
  const s = legacyState(t);
  writeFileSync(s.file('nul', '.agent.json'), 'null');
  writeFileSync(s.file('arr', '.agent.json'), '[]');
  mkdirSync(join(s.newRoot, '..'), { recursive: true });
  writeFileSync(join(s.newRoot, '..', '.aiterm-mcp-' + process.getuid() + '.migrate.lock'), JSON.stringify({ pid: 999999999 }));
  const result = s.run();
  assert.equal(result.root, s.newRoot, result.stderr);
  assert.deepEqual(seats(s.newRoot), ['s1']);
  assert.equal(result.stderr.match(/\(not a JSON object\)/g)?.length, 2);
  assert.deepEqual(readdirSync(join(s.newRoot, '..')), ['aiterm-mcp-' + process.getuid()], 'no staging or lock is left');
});
