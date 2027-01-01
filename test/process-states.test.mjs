import "./seat-env.mjs"; // 最初のimportに置く（ADR 0121）
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import childProcess from "node:child_process";
import { once } from "node:events";
import { syncBuiltinESMExports } from "node:module";
import test from "node:test";
import { readProcessStates, readRuntimeProcesses } from "../dist/process-runtime.js";

test("a process a table saw is confirmed, stopped, replaced or ended without reading the table again", async t => {
  const child = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: "ignore" });
  t.after(() => child.kill("SIGKILL"));
  await once(child, "spawn");
  const rows = readRuntimeProcesses();
  const targets = [process.pid, child.pid].map(pid => rows.find(row => row.pid === pid));
  const original = childProcess.spawnSync, ran = [];
  t.mock.method(childProcess, "spawnSync", (bin, args, options) => { ran.push(bin); return original(bin, args, options); });
  syncBuiltinESMExports(); t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  assert.deepEqual(readProcessStates(targets), [{ stopped: false }, { stopped: false }]);
  // Linux reads /proc: the start it computes equals the ps lstart text of the table.
  if (process.platform === "linux") assert.deepEqual(ran, []);
  assert.equal(readProcessStates([{ ...targets[1], started_identity: "Mon Jan  1 00:00:00 2001" }])[0], null, "same pid, another start");
  if (process.platform !== "win32") {
    child.kill("SIGSTOP");
    for (let i = 0; i < 100 && !readProcessStates([targets[1]])[0].stopped; i++) await new Promise(r => setTimeout(r, 20));
    assert.deepEqual(readProcessStates([targets[1]]), [{ stopped: true }]);
  }
  child.kill("SIGKILL");
  await once(child, "exit");
  assert.deepEqual(readProcessStates(targets), [{ stopped: false }, null]);
});
