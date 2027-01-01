// The disposable model read leaves no process behind (opencode-machine-adapter.md "Disposable session states").
import "./seat-env.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";

const dist = new URL("../dist/harnesses/opencode-machine.js", import.meta.url).href;
const { openCodeModelChoices } = await import(dist);
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
// setInterval, because one test mocks setTimeout.
const pause = () => new Promise(resolve => { const timer = setInterval(() => { clearInterval(timer); resolve(); }, 50); });
const until = async (done, label) => { for (let i = 0; i < 600; i++, await pause()) if (done()) return; assert.fail(label); };

// A stand-in `opencode acp` whose own child sits in another process group and ignores stdin, as a stuck `opencode serve` would.
function fake(t, mode) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aiterm-probe-")), script = path.join(dir, "opencode.mjs"), pidFile = path.join(dir, "serve.pid");
  fs.writeFileSync(script, `#!/usr/bin/env node
import { spawn } from "node:child_process";
import fs from "node:fs";
import { createInterface } from "node:readline";
const serve = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });
fs.writeFileSync(${JSON.stringify(pidFile)}, String(serve.pid));
createInterface({ input: process.stdin }).on("line", line => {
  const { id, method } = JSON.parse(line);
  if (${JSON.stringify(mode)} === "hang" && method === "session/new") return fs.writeFileSync(2, "stuck with key test-secret-value\\n");
  // 2000 characters from the end falls inside the key.
  if (${JSON.stringify(mode)} === "edge" && method === "session/new") { fs.writeFileSync(2, "test-secret-value" + ".".repeat(1992)); process.exit(1); }
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result: method === "session/new" ? { sessionId: "s1", configOptions: [] } : {} }) + "\\n");
});
setInterval(() => {}, 1000);
`, { mode: 0o755 });
  let bin = script;
  if (process.platform === "win32") { bin = path.join(dir, "opencode.cmd"); fs.writeFileSync(bin, `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`); }
  const serve = () => fs.existsSync(pidFile) ? Number(fs.readFileSync(pidFile, "utf8")) : 0;
  t.after(() => { if (serve() && alive(serve())) process.kill(serve(), "SIGKILL"); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  return { dir, bin, serve };
}

test("a model read that ends normally leaves no child", { timeout: 60_000 }, async t => {
  const f = fake(t, "ok");
  await openCodeModelChoices(f.bin, f.dir, undefined, []).catch(error => assert.match(error.message, /MODEL_CATALOG/));
  await until(() => f.serve() && !alive(f.serve()), "opencode serve stayed");
});

test("a model read stopped at its limit leaves no child and says where it stopped", { timeout: 60_000 }, async t => {
  const f = fake(t, "hang");
  process.env.GEMINI_API_KEY = "test-secret-value";
  t.after(() => delete process.env.GEMINI_API_KEY);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const read = assert.rejects(openCodeModelChoices(f.bin, f.dir, undefined, ["GEMINI_API_KEY"]), error => {
    assert.match(error.message, /stopped answering at session\/new; its error output: stuck with key \[redacted\]/);
    return true;
  });
  await until(() => f.serve(), "the fake did not start");
  for (let i = 0; i < 20; i++) await pause();
  t.mock.timers.tick(60_000);
  await read;
  await until(() => !alive(f.serve()), "opencode serve stayed");
});

test("a key across the edge of the kept error output is not shown", { timeout: 60_000 }, async t => {
  const f = fake(t, "edge");
  process.env.GEMINI_API_KEY = "test-secret-value";
  t.after(() => delete process.env.GEMINI_API_KEY);
  await assert.rejects(openCodeModelChoices(f.bin, f.dir, undefined, ["GEMINI_API_KEY"]), error => {
    assert.match(error.message, /its error output: .*dacted\]\.{1992}/);
    assert.doesNotMatch(error.message, /value/);
    return true;
  });
});

test("a model read whose caller is killed leaves no child", { timeout: 60_000 }, async t => {
  const f = fake(t, "hang");
  const caller = spawn(process.execPath, ["--input-type=module", "-e",
    `const m = await import(${JSON.stringify(dist)}); await m.openCodeModelChoices(${JSON.stringify(f.bin)}, ${JSON.stringify(f.dir)}, undefined, []);`], { stdio: "ignore" });
  t.after(() => caller.kill("SIGKILL"));
  await until(() => f.serve(), "the fake did not start");
  caller.kill("SIGKILL");
  await until(() => !alive(f.serve()), "opencode serve stayed");
});
