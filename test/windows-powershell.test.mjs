import "./seat-env.mjs"; // 最初のimportに置く（ADR 0121）
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import {
  resolveWindowsPowerShell7,
  WINDOWS_POWERSHELL_7_INSTALL,
} from "../dist/windows-powershell.js";
import { resolveWinPaneShell } from "../dist/agent-resolver.js";

const probe = (major = 7, edition = "Core") => (command) => command === "where.exe"
  ? { status: 0, stdout: "C:\\Program Files\\PowerShell\\7\\pwsh.exe\r\n" }
  : { status: 0, stdout: `${JSON.stringify({ edition, major })}\r\n` };

test("Windows PowerShell resolverは実体のCore major 7以上だけを受理する", () => {
  assert.equal(resolveWindowsPowerShell7(probe()), "C:\\Program Files\\PowerShell\\7\\pwsh.exe");
  assert.throws(() => resolveWindowsPowerShell7(probe(6)), /PowerShell 7/u);
  assert.throws(() => resolveWindowsPowerShell7(probe(7, "Desktop")), /PowerShell 7/u);
  assert.throws(() => resolveWindowsPowerShell7(() => ({ status: 1, stdout: "" })),
    new RegExp(WINDOWS_POWERSHELL_7_INSTALL.replaceAll(".", "\\.")));
});

test("Windows paneのPowerShell指定は検証済みpwsh 7へ正規化する", { skip: process.platform !== "win32" }, () => {
  const expected = resolveWinPaneShell("pwsh");
  assert.match(expected, /pwsh\.exe$/iu);
  for (const shell of ["powershell", "powershell.exe", "pwsh.exe"]) {
    assert.equal(resolveWinPaneShell(shell), expected);
  }
});

test("Windows OS adapterはbare powershell.exeをspawnしない", async () => {
  const source = await readFile(resolve("src/agent-resolver.ts"), "utf8");
  assert.match(source, /resolveWindowsPowerShell7|windowsPowerShell7Command/u);
  assert.doesNotMatch(source, /spawnSync\(["']powershell\.exe["']/u);
  // the error store's DACL runs the bundled helper, no PowerShell at all
  assert.doesNotMatch(await readFile(resolve("src/runtime-error-os.ts"), "utf8"), /windowsPowerShell|powershell\.exe|pwsh/iu);
});

const memoryCache = (stat = { size: 10, mtimeMs: 100 }) => {
  const store = { value: null, identity: stat, writes: 0,
    locate: () => "C:\\Program Files\\PowerShell\\7\\pwsh.exe",
    stat: () => store.identity, read: () => store.value, write: value => { store.writes++; store.value = value; } };
  return store;
};
const counting = (inner) => { const calls = []; const fn = (command, args) => { calls.push(command); return inner(command, args); }; fn.calls = calls; return fn; };

test("一時的なprobe失敗は未導入と分類せず、cacheへ書かない", () => {
  for (const failure of [{ status: null, error: Object.assign(new Error("t"), { code: "ETIMEDOUT" }) }, { status: null, signal: "SIGTERM" }]) {
    const cache = memoryCache();
    assert.throws(() => resolveWindowsPowerShell7(() => failure, cache),
      error => /failed temporarily/u.test(error.message) && !/PowerShell 7 is required|winget/u.test(error.message));
    assert.equal(cache.writes, 0);
  }
  assert.throws(() => resolveWindowsPowerShell7(() => ({ status: null, error: Object.assign(new Error("n"), { code: "ENOENT" }) }), memoryCache()),
    /PowerShell 7 is required/u);
});

test("検証済みcacheはexecutable・size・mtimeMs一致で子processを起こさず、変化で再probeする", () => {
  const cache = memoryCache();
  const first = counting(probe());
  assert.equal(resolveWindowsPowerShell7(first, cache), "C:\\Program Files\\PowerShell\\7\\pwsh.exe");
  assert.equal(cache.writes, 1);
  const hit = counting(probe());
  resolveWindowsPowerShell7(hit, cache);
  assert.deepEqual(hit.calls, []);
  for (const changed of [{ size: 11, mtimeMs: 100 }, { size: 10, mtimeMs: 101 }]) {
    cache.identity = changed;
    const again = counting(probe());
    resolveWindowsPowerShell7(again, cache);
    assert.equal(again.calls.length, 1);
  }
  cache.identity = null;
  const gone = counting(probe());
  resolveWindowsPowerShell7(gone, cache);
  assert.equal(gone.calls.length, 1);
  assert.equal(cache.writes, 3);
});
