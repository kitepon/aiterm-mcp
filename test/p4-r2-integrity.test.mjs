import './seat-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import * as core from '../dist/core.js';

const posixOnly = process.platform === 'win32' ? 'POSIX state root' : false;
const dist = file => JSON.stringify(pathToFileURL(path.resolve('dist', file)).href);

/** A private HOME + TMPDIR: the default state roots of a child process live under it. */
function world(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'p4r2-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'h'), tmp = path.join(root, 't');
  fs.mkdirSync(home); fs.mkdirSync(tmp);
  return { home, tmp, env: { PATH: process.env.PATH, HOME: home, TMPDIR: tmp, TEMP: tmp }, durable: path.join(home, '.aiterm', 'state'), uid: process.getuid?.() ?? 0 };
}

// R2-D1: the lock of a dead or recycled holder is taken over by exactly one waiter, however many start together.
for (const holder of ['dead', 'recycled']) test(`R2-D1: four processes taking a ${holder} holder's migration lock never hold it together`, { skip: posixOnly }, async t => {
  for (let round = 0; round < 6; round++) {
    const w = world(t);
    fs.mkdirSync(w.durable, { recursive: true });
    const pid = holder === 'dead' ? spawnSync(process.execPath, ['-e', '']).pid : process.pid;
    // "recycled": the recorded pid is alive, but it is another process than the one that took the lock.
    fs.writeFileSync(path.join(w.durable, `.aiterm-mcp-${w.uid}.migrate.lock`), JSON.stringify({ pid, started_identity: 'recorded-by-a-process-that-is-gone', token: 'old' }));
    const go = Date.now() + 700;
    const body = `await import(${dist('core.js')});const sm=await import(${dist('state-migration.js')});const {defaultStateRoots}=await import(${dist('state-root.js')});
const roots=defaultStateRoots();while(Date.now()<${go});const release=sm.acquireMigrationLock(roots);const start=process.hrtime.bigint();
const until=Date.now()+30;while(Date.now()<until);console.log(JSON.stringify({got:release!==null,start:String(start),end:String(process.hrtime.bigint())}));release&&release();`;
    const rows = await Promise.all([1, 2, 3, 4].map(() => new Promise(resolve => {
      const child = spawn(process.execPath, ['--input-type=module', '-e', body], { env: w.env });
      let out = ''; child.stdout.on('data', chunk => out += chunk); child.on('close', () => resolve(JSON.parse(out.trim().split('\n').at(-1))));
    })));
    assert.ok(rows.every(row => row.got), 'every waiter eventually holds the lock in turn');
    rows.sort((a, b) => (BigInt(a.start) < BigInt(b.start) ? -1 : 1));
    rows.forEach((row, i) => { if (i) assert.ok(BigInt(row.start) >= BigInt(rows[i - 1].end), `round ${round}: two holders at once`); });
    assert.deepEqual(fs.readdirSync(w.durable).filter(name => name.includes('.migrate.lock')), [], 'no lock, own file or doorway is left behind');
  }
});

test('R2-D1: a lock that cannot be read is held, and only its token releases it', { skip: posixOnly }, async t => {
  const w = world(t);
  fs.mkdirSync(w.durable, { recursive: true });
  const lock = path.join(w.durable, `.aiterm-mcp-${w.uid}.migrate.lock`);
  const body = `await import(${dist('core.js')});const sm=await import(${dist('state-migration.js')});const {defaultStateRoots}=await import(${dist('state-root.js')});const fs=await import('node:fs');
const roots=defaultStateRoots();const release=sm.acquireMigrationLock(roots);const lock=${JSON.stringify(lock)};
const mine=JSON.parse(fs.readFileSync(lock,'utf8'));fs.writeFileSync(lock,JSON.stringify({pid:mine.pid,token:'someone-else'}));release();
console.log(JSON.stringify({kept:fs.existsSync(lock),token:JSON.parse(fs.readFileSync(lock,'utf8')).token,own:/^[0-9a-f]{32}$/.test(mine.token)}));`;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', body], { env: w.env, encoding: 'utf8', timeout: 20000 });
  assert.deepEqual(JSON.parse(run.stdout.trim()), { kept: true, token: 'someone-else', own: true }, run.stderr);
});

// R2-D2: a pinned process keeps its root; choosing again once is not a loop.
test('R2-D2: a second delivery owner in a process pinned to the old root finishes at once', { skip: posixOnly }, t => {
  const w = world(t);
  fs.mkdirSync(path.join(w.tmp, `aiterm-mcp-${w.uid}`, 'agents'), { recursive: true });
  const body = `import ${dist('core.js')};import {ParentDeliveryManager} from ${dist('parent-delivery.js')};import {migratedFromMarker,defaultStateRoots,runtimeStateBase} from ${dist('state-root.js')};import * as fs from 'node:fs';import * as path from 'node:path';
const r=defaultStateRoots();fs.writeFileSync(r.legacyRoot+'/x.lock',String(process.ppid));
const a=new ParentDeliveryManager({parent_kind:'claude'});console.log('pinned '+(runtimeStateBase()===path.dirname(r.legacyRoot)));
const m=migratedFromMarker(r.newRoot,r.legacyRoot);fs.mkdirSync(path.dirname(m),{recursive:true});fs.writeFileSync(m,'');
const b=new ParentDeliveryManager({parent_kind:'claude',remote:true});console.log('second manager constructed');process.exit(0);`;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', body], { env: w.env, encoding: 'utf8', timeout: 20000 });
  assert.equal(run.status, 0, `${run.signal ?? ''} ${run.stderr}`);
  assert.deepEqual(run.stdout.trim().split('\n'), ['pinned true', 'second manager constructed']);
});

// R2-D4: a staging left for an old root that has gone is removed under the lock.
test('R2-D4: the staging of a vanished old root is removed, a live process\'s work directory is not', { skip: posixOnly }, t => {
  const w = world(t);
  fs.mkdirSync(w.durable, { recursive: true });
  const live = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)']);
  t.after(() => live.kill());
  const dead = spawnSync(process.execPath, ['-e', '']).pid;
  const body = `await import(${dist('core.js')});const sm=await import(${dist('state-migration.js')});const {defaultStateRoots}=await import(${dist('state-root.js')});const fs=await import('node:fs');const {createHash}=await import('node:crypto');
const r=defaultStateRoots();const base=r.durableBase+'/.'+r.newRoot.split('/').pop()+'.migrate-stage-'+createHash('sha256').update(r.legacyRoot).digest('hex');
fs.mkdirSync(base+'/agents',{recursive:true});fs.mkdirSync(base+'.work-${dead}-aa/agents',{recursive:true});fs.mkdirSync(base+'.work-${live.pid}-bb/agents',{recursive:true});
const release=sm.acquireMigrationLock(r);sm.migrateOrStampLocked(r);release&&release();
console.log(JSON.stringify({base:fs.existsSync(base),dead:fs.existsSync(base+'.work-${dead}-aa'),live:fs.existsSync(base+'.work-${live.pid}-bb')}));`;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', body], { env: w.env, encoding: 'utf8', timeout: 20000 });
  assert.deepEqual(JSON.parse(run.stdout.trim()), { base: false, dead: false, live: true }, run.stderr);
});

// R2-PTY10M: the returned text is capped as serialized JSON, on a character boundary, and says what it left out.
const jsonBytes = value => Buffer.byteLength(JSON.stringify(value), 'utf8');
test('R2-PTY10M: capReturnedText keeps the serialized size under the limit and counts the omitted bytes', () => {
  assert.equal(core.capReturnedText('short', 1000), 'short');
  for (const unit of ['x', 'あ', '😀', '\n', '"', '\u0001']) {
    const text = unit.repeat(Math.ceil(2000 / Buffer.byteLength(unit)));
    const out = core.capReturnedText(text, 1000);
    assert.ok(jsonBytes(out) <= 1000, `${JSON.stringify(unit)}: ${jsonBytes(out)}`);
    const match = /^\[… first (\d+) bytes omitted \(over the size limit for one read\) …\]\n/.exec(out);
    assert.ok(match, JSON.stringify(out.slice(0, 80)));
    const kept = out.slice(match[0].length);
    assert.ok(text.endsWith(kept), 'only a prefix is dropped');
    assert.equal(Number(match[1]), Buffer.byteLength(text) - Buffer.byteLength(kept), 'the header counts every dropped byte');
    assert.ok(!/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(out), 'no lone surrogate');
  }
});
test('R2-PTY10M: an existing omitted-bytes header is extended, not repeated', () => {
  const text = '[… first 100 unread bytes omitted (over the size limit for one read; full:true shows the end of the log) …]\n' + 'y'.repeat(3000);
  const out = core.capReturnedText(text, 1000);
  assert.equal(out.match(/bytes omitted/g).length, 1);
  const match = /^\[… first (\d+) unread bytes omitted \(over the size limit for one read; full:true shows the end of the log\) …\]\n/.exec(out);
  assert.ok(match && Number(match[1]) > 100 && jsonBytes(out) <= 1000);
  assert.equal(Number(match[1]) - 100, 3000 - (out.length - match[0].length));
});

// R2-D3: a sweep lists the agents directory once; what it awaits sees the listed seat, nothing else does.
test('R2-D3: withSeatFilesListed serves the listed files to the async chain of one seat only', async t => {
  const { agentFilesOf, withSeatFilesListed } = await import('../dist/agent-shared.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p4r2-agents-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'seatA.1.x'), '');
  const listed = ['seatA.listed.x'];
  const inside = await withSeatFilesListed(dir, 'seatA', listed, async () => { await new Promise(resolve => setTimeout(resolve, 5)); return [agentFilesOf(dir, 'seatA'), agentFilesOf(dir, 'seatB')]; });
  assert.deepEqual(inside, [listed, []], 'the listed seat is served without reading the directory; another seat reads it');
  assert.deepEqual(agentFilesOf(dir, 'seatA'), ['seatA.1.x'], 'outside the chain the directory is read');
});

// R3-F2: a server whose client has no delivery owner settles its base at startup and leaves a residency file on an old root that is in use.
function startup(w, scenario) {
  const body = `await import(${dist('core.js')});const sm=await import(${dist('state-migration.js')});const {defaultStateRoots,stateBasePinned,runtimeStateBase}=await import(${dist('state-root.js')});const fs=await import('node:fs');const path=await import('node:path');
const r=defaultStateRoots();fs.mkdirSync(r.legacyRoot+'/agents',{recursive:true});
${scenario}
const detach=await sm.resolveStateRootAtStartup(r,()=>{},{aborted:()=>aborted});
const residency=()=>fs.existsSync(r.legacyRoot)?fs.readdirSync(r.legacyRoot).filter(n=>/^mcp-server-.+\\.lock$/.test(n)):[];
const out={pinned:stateBasePinned(),onLegacy:runtimeStateBase()===path.dirname(r.legacyRoot),onDurable:runtimeStateBase()===r.durableBase,residency:residency().length,legacyExists:fs.existsSync(r.legacyRoot)};
detach();out.afterDetach=residency().length;console.log(JSON.stringify(out));process.exit(0);`;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', body], { env: w.env, encoding: 'utf8', timeout: 30000 });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout.trim().split('\n').at(-1));
}
test('R3-F2: an old root in use is kept, pinned and marked by the server, and the mark goes when the server closes', { skip: posixOnly }, t => {
  const w = world(t);
  const out = startup(w, `fs.writeFileSync(r.legacyRoot+'/x.lock',String(process.ppid));let aborted=false;`);
  assert.deepEqual(out, { pinned: true, onLegacy: true, onDurable: false, residency: 1, legacyExists: true, afterDetach: 0 });
});
test('R3-F2: an idle old root is migrated at startup and nothing is left in it', { skip: posixOnly }, t => {
  const w = world(t);
  const out = startup(w, 'let aborted=false;');
  assert.deepEqual(out, { pinned: true, onLegacy: false, onDurable: true, residency: 0, legacyExists: false, afterDetach: 0 });
});
test('R3-F2: a server that is closing pins nothing and writes nothing', { skip: posixOnly }, t => {
  const w = world(t);
  const out = startup(w, `fs.writeFileSync(r.legacyRoot+'/x.lock',String(process.ppid));let aborted=true;`);
  assert.equal(out.pinned, false);
  assert.equal(out.residency, 0);
});
test('R3-F2: the commit fence holds a caller that could not take the lock until the mover is done', { skip: posixOnly }, async t => {
  const w = world(t);
  fs.mkdirSync(w.durable, { recursive: true });
  const committing = path.join(w.durable, `.aiterm-mcp-${w.uid}.migrate.lock.committing`);
  fs.writeFileSync(committing, JSON.stringify({ pid: process.pid }));
  // The mover finishes 400 ms after the waiting process says it has started waiting, however long its startup took.
  const body = `await import(${dist('core.js')});const sm=await import(${dist('state-migration.js')});const {defaultStateRoots}=await import(${dist('state-root.js')});
const r=defaultStateRoots();console.log('waiting');const t=Date.now();sm.waitForMigrationCommit(r);console.log(Date.now()-t);`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', body], { env: w.env });
  t.after(() => child.kill());
  let out = '', released = false;
  const waited = await new Promise((resolve, reject) => {
    child.stdout.on('data', chunk => {
      out += chunk;
      if (!released && out.includes('waiting')) { released = true; setTimeout(() => fs.rmSync(committing, { force: true }), 400); }
      const done = /\n(\d+)\n$/.exec(out); if (done) resolve(Number(done[1]));
    });
    child.on('close', () => reject(new Error(`no result: ${out}`)));
  });
  assert.ok(waited >= 350 && waited < 6000, `waited ${waited} ms`);
});

// R3-R1: one pass resolves the state root once.
test('R3-R1: withEnsuredStateRoot resolves the root once for the whole pass', async () => {
  const { withEnsuredStateRoot, ensureStateRoot } = await import('../dist/agent-shared.js');
  const base = process.env.AITERM_STATE_BASE;
  const other = fs.mkdtempSync(path.join(os.tmpdir(), 'p4r3-base-'));
  try {
    const first = ensureStateRoot();
    const seen = withEnsuredStateRoot(() => { const inside = ensureStateRoot(); process.env.AITERM_STATE_BASE = other; return [inside, ensureStateRoot()]; });
    assert.deepEqual(seen, [first, first], 'inside the pass the root does not move');
    assert.notEqual(ensureStateRoot(), first, 'after the pass it is resolved again');
  } finally {
    if (base === undefined) delete process.env.AITERM_STATE_BASE; else process.env.AITERM_STATE_BASE = base;
    fs.rmSync(other, { recursive: true, force: true });
  }
});

// R4-G1: the residency mark is kept fresh, written back only into a live old root, and stopped once the root has moved.
async function residencyWorld(t) {
  const { attachResidency } = await import('../dist/state-migration.js');
  const { migratedFromMarker } = await import('../dist/state-root.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'p4r4-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const roots = { durableBase: path.join(root, 'durable'), newRoot: path.join(root, 'durable', 'state'), legacyRoot: path.join(root, 'legacy') };
  fs.mkdirSync(roots.legacyRoot, { recursive: true });
  fs.mkdirSync(roots.newRoot, { recursive: true });
  const marks = () => (fs.existsSync(roots.legacyRoot) ? fs.readdirSync(roots.legacyRoot).filter(name => /^mcp-server-.+\.lock$/.test(name)) : []);
  const until = async (done, ms = 3000) => { for (const end = Date.now() + ms; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 20))) if (done()) return true; return done(); };
  return { attachResidency, roots, marks, until, marker: migratedFromMarker(roots.newRoot, roots.legacyRoot) };
}
test('R4-G1: the mark is touched on every tick and written back when a cleaner removed it', async t => {
  const w = await residencyWorld(t);
  const stop = w.attachResidency(w.roots, 50);
  t.after(() => stop());
  const [name] = w.marks();
  const file = path.join(w.roots.legacyRoot, name);
  const old = new Date(Date.now() - 10 * 86_400_000);
  fs.utimesSync(file, old, old);
  assert.ok(await w.until(() => Date.now() - fs.statSync(file).mtimeMs < 5000), 'an old mark is made fresh again');
  fs.rmSync(file);
  assert.ok(await w.until(() => w.marks().length === 1), 'a removed mark is written back into the existing old root');
});
test('R4-G1: the old root is never recreated, and a moved old root ends the refresh and removes the mark', async t => {
  const w = await residencyWorld(t);
  const stop = w.attachResidency(w.roots, 50);
  t.after(() => stop());
  assert.equal(w.marks().length, 1);
  fs.mkdirSync(path.dirname(w.marker), { recursive: true });
  fs.writeFileSync(w.marker, '');
  assert.ok(await w.until(() => w.marks().length === 0), 'a published marker stops the refresh and removes the mark');
  fs.rmSync(w.roots.legacyRoot, { recursive: true });
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal(fs.existsSync(w.roots.legacyRoot), false, 'the old root is not made again');
  stop(); stop();
});
test('R4-G1: a vanished old root stops the refresh without mkdir', async t => {
  const w = await residencyWorld(t);
  const stop = w.attachResidency(w.roots, 50);
  t.after(() => stop());
  fs.rmSync(w.roots.legacyRoot, { recursive: true });
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(fs.existsSync(w.roots.legacyRoot), false);
});
test('R4-G1: a new root gets no mark', async t => {
  const w = await residencyWorld(t);
  fs.rmSync(w.roots.legacyRoot, { recursive: true });
  assert.equal(w.attachResidency(w.roots, 50), null, 'an old root that is gone gives no residency');
});

// R4-G2: a second server created later in a process that is already pinned to the old root marks it too.
test('R4-G2: sequential startups on a pinned old root each leave a mark, and each removes its own', { skip: posixOnly }, t => {
  const w = world(t);
  const body = `await import(${dist('core.js')});const sm=await import(${dist('state-migration.js')});const {defaultStateRoots}=await import(${dist('state-root.js')});const fs=await import('node:fs');
const r=defaultStateRoots();fs.mkdirSync(r.legacyRoot+'/agents',{recursive:true});fs.writeFileSync(r.legacyRoot+'/x.lock',String(process.ppid));
const marks=()=>fs.readdirSync(r.legacyRoot).filter(n=>/^mcp-server-.+\\.lock$/.test(n)).length;
const a=await sm.resolveStateRootAtStartup(r,()=>{});const one=marks();const b=await sm.resolveStateRootAtStartup(r,()=>{});const two=marks();a();const afterA=marks();b();console.log(JSON.stringify({one,two,afterA,afterB:marks()}));process.exit(0);`;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', body], { env: w.env, encoding: 'utf8', timeout: 30000 });
  assert.deepEqual(JSON.parse(run.stdout.trim().split('\n').at(-1)), { one: 1, two: 2, afterA: 1, afterB: 0 }, run.stderr);
});
