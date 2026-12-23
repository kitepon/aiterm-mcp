import './seat-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { stripControl, dropStringEscapes } from '../dist/pty-output.js';

// SEC-305: the neutralization is linear, and C1 controls go with the 7-bit ones.
// The previous implementation, kept here as the reference for ordinary terminal text.
const OLD_ANSI = /\x1b\[[0-9;?]*[ -\/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[P^_X][\s\S]*?(?:\x07|\x1b\\)|\x1b[@-_]/g;
const OLD_CTRL = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g;
function oldStripControl(text) {
  text = text.replace(OLD_ANSI, sequence => sequence.startsWith('\x1b[') ? sequence : '');
  text = text.replace(/\r\n/g, '\n');
  const out = [];
  for (const line of text.split('\n')) {
    let visibleLine = '';
    for (const part of line.split('\r')) {
      const visible = part.replace(OLD_ANSI, '').replace(OLD_CTRL, '');
      if (visible !== '' || /\x1b\[[0-2]?K/.test(part)) visibleLine = visible;
    }
    out.push(visibleLine.replace(/\s+$/, ''));
  }
  return out.join('\n');
}

test('SEC-305: ordinary terminal text is neutralized exactly as before', () => {
  const samples = [
    'plain text\nsecond line   \n\ttabbed',
    '\x1b[31mred\x1b[0m done',
    '\x1b]0;title\x07body',
    '\x1b]8;;http://x\x1b\\link\x1b]8;;\x1b\\ end',
    'a\x1bPdcs payload\x1b\\b\x1b^pm\x07c\x1b_apc\x1b\\d\x1bXsos\x07e',
    'progress 10%\rprogress 50%\rprogress 100%\nnext',
    'line\r\nline2\r\n',
    'cleared\x1b[2K\rfinal',
    'unterminated \x1bP never ends and then text',
    'two \x1bP one \x1bP two\x07 tail',
    'bell\x07 and \x00 nul \x0b vt',
    'ESC then end\x1b',
    'x\x1b\\y',
  ];
  for (const sample of samples) assert.equal(stripControl(sample), oldStripControl(sample), JSON.stringify(sample));
  assert.equal(dropStringEscapes('no escapes'), 'no escapes');
});

test('SEC-305: C1 controls U+0080-U+009F are removed, including CSI and OSC', () => {
  assert.equal(stripControl('a\u009b31mb\u009d0;t\u0007c\u0080\u009fd'), 'a31mb0;tcd');
  assert.equal(stripControl('plain \u00a0 \u00e9 text'), 'plain \u00a0 \u00e9 text'.trimEnd());
});

const MiB = 1024 * 1024;
function within(ms, work) { const start = performance.now(); const out = work(); const took = performance.now() - start; assert.ok(took < ms, `took ${Math.round(took)} ms`); return out; }
test('SEC-305: 4 MiB of unterminated ESC P is linear', () => {
  const out = within(1000, () => stripControl('\x1bP'.repeat(2 * MiB)));
  assert.equal(out, '');
});
test('SEC-305: 4 MiB of spaces ending in a non-space is linear', () => {
  const out = within(1000, () => stripControl(' '.repeat(4 * MiB - 1) + 'x'));
  assert.equal(out.length, 4 * MiB);
});
test('SEC-305: 4 MiB of repeated ESC ^ and ESC _ and ESC X without terminators is linear', () => {
  for (const kind of ['^', '_', 'X']) assert.equal(within(1000, () => stripControl(`\x1b${kind}a`.repeat(1.3 * MiB))), 'a'.repeat(1.3 * MiB));
});

// SEC-302: one shared PowerShell single-quote literal.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { powershellLiteral } from '../dist/powershell-quote.js';
import { powershellInvocation, resolveWindowsPowerShell7 } from '../dist/windows-powershell.js';

const QUOTES = ["'", '\u2018', '\u2019', '\u201a', '\u201b'];
test('SEC-302: ASCII quotes are doubled as before and every PowerShell single-quote character is doubled', () => {
  assert.equal(powershellLiteral('plain'), "'plain'");
  assert.equal(powershellLiteral("it's"), "'it''s'");
  for (const quote of QUOTES) {
    assert.equal(powershellLiteral(`a${quote}b`), `'a${quote}${quote}b'`);
    assert.equal(powershellLiteral(`${quote}; marker`), `'${quote}${quote}; marker'`);
  }
  assert.throws(() => powershellLiteral('a\u0000b'), /POWERSHELL_LITERAL_INVALID/);
});
test('SEC-302: Windows: a value with a curly single quote, alone or followed by a second statement, arrives unchanged and runs nothing', { skip: process.platform !== 'win32' && 'PowerShell on Windows' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sec302-'));
  try {
    const marker = path.join(dir, 'ran.txt');
    for (const quote of QUOTES) for (const tail of ['', `"; Set-Content -LiteralPath '${marker}' -Value x; "`, `'; Set-Content -LiteralPath '${marker}' -Value x; '`]) {
      const value = `a${quote}${tail}b`;
      const run = spawnSync(resolveWindowsPowerShell7(), powershellInvocation(process.execPath, ['-e', 'process.stdout.write(process.argv[1])', value]), { encoding: 'utf8' });
      assert.equal(run.stdout, value, `${JSON.stringify(value)} ${run.stderr}`);
      assert.equal(fs.existsSync(marker), false, `second statement ran for ${JSON.stringify(value)}`);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// SEC-299: a Windows helper is found in trusted folders and absolute PATH entries only.
import { absolutePathEntries, resolveWindowsHelper, helperExecutable, whereOptions } from '../dist/windows-exec.js';
const present = (...files) => file => files.includes(file);
const winEnv = (PATH, extra = {}) => ({ SystemRoot: 'C:\\Windows', ProgramFiles: 'C:\\Program Files', Path: PATH, ...extra });

test('SEC-299: normal resolution through the system folder and absolute PATH entries is unchanged', () => {
  const env = winEnv('C:\\Tools;D:\\bin');
  assert.equal(resolveWindowsHelper('where.exe', env, present('C:\\Windows\\System32\\where.exe')), 'C:\\Windows\\System32\\where.exe');
  assert.equal(resolveWindowsHelper('ssh', env, present('C:\\Windows\\System32\\OpenSSH\\ssh.exe')), 'C:\\Windows\\System32\\OpenSSH\\ssh.exe');
  assert.equal(resolveWindowsHelper('rtk', env, present('D:\\bin\\rtk.exe')), 'D:\\bin\\rtk.exe');
  assert.equal(helperExecutable('taskkill.exe', env, 'win32', present('C:\\Windows\\System32\\taskkill.exe')), 'C:\\Windows\\System32\\taskkill.exe');
  assert.equal(resolveWindowsHelper('C:\\x\\psmux.exe', env, present('C:\\x\\psmux.exe')), 'C:\\x\\psmux.exe');
  assert.equal(helperExecutable('ssh', env, 'linux'), 'ssh', 'other platforms are untouched');
});
test('SEC-299: the working directory, empty, dot, relative and drive-relative PATH entries are never searched', () => {
  const env = winEnv(';.;tools;..\\bin;C:tools;\\\\;C:\\ok;"D:\\quoted"');
  assert.deepEqual(absolutePathEntries(env), ['C:\\ok', 'D:\\quoted']);
  const planted = present('.\\ssh.exe', 'ssh.exe', 'tools\\ssh.exe', '..\\bin\\ssh.exe', 'C:tools\\ssh.exe', 'C:\\Windows\\System32\\OpenSSH\\ssh.exe'.replace('System32', 'Nowhere'));
  assert.equal(resolveWindowsHelper('ssh', env, planted), null);
  for (const name of ['where.exe', 'rtk', 'ssh', 'taskkill', 'psmux']) assert.equal(resolveWindowsHelper(name, env, file => !/^[A-Za-z]:\\/.test(file)), null, name);
  assert.equal(resolveWindowsHelper('.\\ssh.exe', env, () => true), null);
  assert.equal(resolveWindowsHelper('sub\\ssh.exe', env, () => true), null);
});
test('SEC-299: where.exe runs in the system folder with absolute PATH entries only', () => {
  assert.deepEqual(whereOptions(winEnv('.;tools;C:\\ok'), 'win32'), { cwd: 'C:\\Windows\\System32', env: { SystemRoot: 'C:\\Windows', ProgramFiles: 'C:\\Program Files', Path: 'C:\\ok' } });
  assert.deepEqual(whereOptions(winEnv('.'), 'linux'), {});
});
test('SEC-299: a link stat cannot follow (an app execution alias) is still found', { skip: process.platform === 'win32' && 'the Windows test below meets real aliases' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sec299-alias-'));
  try {
    const alias = path.join(dir, 'winget.exe');
    fs.symlinkSync(path.join(dir, 'missing'), alias);
    assert.equal(resolveWindowsHelper(alias, {}), alias);
    assert.equal(resolveWindowsHelper(path.join(dir, 'absent.exe'), {}), null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
test('SEC-299: Windows: an app execution alias in WindowsApps resolves to itself', { skip: process.platform !== 'win32' && 'Windows' }, t => {
  const apps = path.join(process.env.LOCALAPPDATA ?? '', 'Microsoft', 'WindowsApps');
  const aliases = fs.existsSync(apps) ? fs.readdirSync(apps).filter(name => name.endsWith('.exe')) : [];
  if (!aliases.length) return t.skip('no app execution alias on this host');
  for (const name of aliases) assert.equal(resolveWindowsHelper(path.join(apps, name)), path.join(apps, name), name);
});
test('SEC-299: an uninstalled helper becomes an absolute system path that does not exist, never a bare name', () => {
  const env = winEnv('.;');
  for (const [name, expected] of [['ssh', 'C:\\Windows\\System32\\ssh.exe'], ['where', 'C:\\Windows\\System32\\where.exe'], ['rtk.exe', 'C:\\Windows\\System32\\rtk.exe']])
    assert.equal(helperExecutable(name, env, 'win32', () => false), expected);
});
test('SEC-299: Windows: a planted helper in the working directory and a relative PATH is not the one resolved', { skip: process.platform !== 'win32' && 'Windows' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sec299-'));
  try {
    for (const name of ['where.exe', 'rtk.exe', 'ssh.exe', 'taskkill.exe', 'psmux.exe']) fs.copyFileSync(process.execPath, path.join(dir, name));
    const previous = process.cwd(), previousPath = process.env.Path;
    process.chdir(dir); process.env.Path = `.;${dir.split('\\').pop()};${process.env.Path}`;
    try {
      for (const name of ['where.exe', 'rtk.exe', 'ssh.exe', 'taskkill.exe', 'psmux.exe']) {
        const resolved = helperExecutable(name);
        assert.ok(path.win32.isAbsolute(resolved), resolved);
        assert.notEqual(path.win32.dirname(resolved).toLowerCase(), dir.toLowerCase(), `${name} resolved into the working directory`);
      }
    } finally { process.chdir(previous); process.env.Path = previousPath; }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
