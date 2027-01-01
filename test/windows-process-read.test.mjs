import "./seat-env.mjs"; // 最初のimportに置く（ADR 0121）
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { once } from "node:events";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { readProcessIdentities, readProcessStates, readRuntimeProcesses, readRuntimeProcessesShared } from "../dist/process-runtime.js";

const windows = { skip: process.platform !== "win32" };
/** What the former PowerShell reads gave for these pids. */
function powershellRows(pids) {
  const script = [
    "$ErrorActionPreference='Stop'",
    "[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)",
    `@(Get-CimInstance Win32_Process | Where-Object { @(${pids.join(",")}) -contains $_.ProcessId } | ForEach-Object {`,
    "[ordered]@{ pid=[int]$_.ProcessId; parent_pid=[int]$_.ParentProcessId; executable=[string]$_.ExecutablePath; started_identity=$_.CreationDate.ToUniversalTime().ToString('o'); command=$_.CommandLine }",
    "}) | ConvertTo-Json -Compress",
  ].join("\n");
  const result = childProcess.spawnSync("pwsh", ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand",
    Buffer.from(script, "utf16le").toString("base64")], { encoding: "utf8", windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
  return new Map([JSON.parse(result.stdout)].flat().map(row => [row.pid, { ...row, started_identity: new Date(row.started_identity).toISOString() }]));
}

test("the native table and identities equal the PowerShell ones for the same processes", windows, async t => {
  const child = childProcess.spawn(process.execPath, ["-e", "setInterval(()=>{},1000)", "日本語 \"q\" 𠮷 a\\b"], { stdio: "ignore" });
  t.after(() => child.kill());
  await once(child, "spawn");
  const pids = [process.pid, child.pid];
  const table = readRuntimeProcesses(), expected = powershellRows([...pids, 4]);
  for (const pid of pids) {
    const row = table.find(entry => entry.pid === pid), want = expected.get(pid);
    assert.deepEqual([row.parent_pid, row.executable, row.started_identity, row.command],
      [want.parent_pid, want.executable, want.started_identity, want.command.trim()]);
    assert.ok(row.cpu_seconds >= 0);
  }
  // pid 4 (System) cannot be opened: it stays out of the table and keeps its identity.
  assert.equal(table.some(row => row.pid === 4), false);
  assert.deepEqual(readProcessIdentities([...pids, 4, 2147483600]),
    [...pids, 4].map(pid => ({ pid, started_identity: expected.get(pid).started_identity })));
});

test("the table, identity and state reads of a seat read start no PowerShell", windows, async t => {
  const ran = [], { spawnSync, spawn } = childProcess;
  t.mock.method(childProcess, "spawnSync", (bin, ...rest) => { ran.push(bin); return spawnSync(bin, ...rest); });
  t.mock.method(childProcess, "spawn", (bin, ...rest) => { ran.push(bin); return spawn(bin, ...rest); });
  syncBuiltinESMExports(); t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const own = readRuntimeProcesses().find(row => row.pid === process.pid);
  await readRuntimeProcessesShared();
  readProcessIdentities([process.pid]);
  assert.deepEqual(readProcessStates([own]), [{ stopped: false }]);
  assert.ok(ran.length >= 3);
  for (const bin of ran) assert.match(String(bin), /aiterm-process-start\.exe$/);
});

test("a PowerShell the test starts gets the user's own Temp, the test keeps its own", windows, async () => {
  const args = ["-NoProfile", "-Command", "$env:TEMP"], temp = join(process.env.LOCALAPPDATA, "Temp");
  assert.notEqual(process.env.TEMP, temp);
  assert.equal(childProcess.spawnSync("pwsh", args, { encoding: "utf8" }).stdout.trim(), temp);
  assert.equal(childProcess.execFileSync("pwsh", args, { encoding: "utf8", env: process.env }).trim(), temp);
  assert.equal((await promisify(childProcess.execFile)("pwsh", args)).stdout.trim(), temp);
});
