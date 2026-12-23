import './seat-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { selectSockDir, ensureOwnerSockDir, writePaneFile } from '../dist/sock-dir.js';

// SEC-300: the pane folder and files are the owner's only, and a link or another kind of thing at that name is never used.
const skip = process.platform === 'win32' && 'POSIX modes and owners';
const mode = file => fs.lstatSync(file).mode & 0o777;
const fresh = () => fs.mkdtempSync(path.join(process.env.TMPDIR ?? '/tmp', 'sd-'));
const inBase = (base, extra = {}) => ({ TMPDIR: base, HOME: base, XDG_RUNTIME_DIR: path.join(base, 'run'), ...extra });
const realBase = () => fs.mkdtempSync('/tmp/sd-');

test('SEC-300: a fresh folder is 0700 and pane files 0600', { skip }, () => {
  const base = fresh(), dir = ensureOwnerSockDir({ TMPDIR: base });
  assert.equal(dir, path.join(base, 'claude-tmux-sockets'));
  assert.equal(mode(dir), 0o700);
  writePaneFile(path.join(dir, 's.lastcmd'), 'x');
  assert.equal(mode(path.join(dir, 's.lastcmd')), 0o600);
});

test('SEC-300: an own 0755 folder with 0644 logs is tightened in place and its links removed', { skip }, () => {
  const base = fresh(), dir = path.join(base, 'claude-tmux-sockets'), outside = path.join(base, 'outside');
  fs.mkdirSync(dir, { mode: 0o755 }); fs.chmodSync(dir, 0o755);
  fs.writeFileSync(path.join(dir, 'a.log'), 'kept', { mode: 0o644 });
  fs.writeFileSync(outside, 'mine');
  fs.symlinkSync(outside, path.join(dir, 'b.lastcmd'));
  assert.equal(ensureOwnerSockDir({ TMPDIR: base }), dir);
  assert.equal(mode(dir), 0o700);
  assert.equal(mode(path.join(dir, 'a.log')), 0o600);
  assert.equal(fs.readFileSync(path.join(dir, 'a.log'), 'utf8'), 'kept');
  assert.equal(fs.existsSync(path.join(dir, 'b.lastcmd')), false);
  assert.equal(fs.readFileSync(outside, 'utf8'), 'mine');
  fs.symlinkSync(outside, path.join(dir, 'c.offset'));
  writePaneFile(path.join(dir, 'c.offset'), '1');
  assert.equal(fs.readFileSync(outside, 'utf8'), 'mine', 'never written through a link');
});

test('SEC-300: a link at the folder name is left alone and a private folder is used', { skip }, () => {
  const base = realBase(), target = path.join(base, 'target');
  try {
    fs.mkdirSync(target, { mode: 0o755 }); fs.chmodSync(target, 0o755);
    fs.symlinkSync(target, path.join(base, 'claude-tmux-sockets'));
    const env = inBase(base);
    fs.mkdirSync(env.XDG_RUNTIME_DIR);
    const dir = ensureOwnerSockDir(env);
    assert.equal(dir, path.join(env.XDG_RUNTIME_DIR, 'aiterm-tmux', 'claude-tmux-sockets'));
    assert.equal(selectSockDir(env), dir);
    assert.equal(mode(dir), 0o700);
    assert.equal(mode(path.dirname(dir)), 0o700);
    assert.equal(mode(target), 0o755);
    assert.deepEqual(fs.readdirSync(target), []);
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

test('SEC-300: the caller\'s own file at the name in a chosen TMPDIR still fails visibly', { skip }, () => {
  const base = fresh();
  fs.writeFileSync(path.join(base, 'claude-tmux-sockets'), '');
  assert.throws(() => ensureOwnerSockDir({ TMPDIR: base }), /EEXIST|ENOTDIR/);
});
