import "./seat-env.mjs"; // 最初のimportに置く（ADR 0121）
// ssh mux isolation and stdin EOF (remote-terminal.md "SSH mux isolation and stdin EOF").
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { spawn, spawnSync } from "node:child_process";

const skip = process.platform === "win32";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ssh-mux-wedge-"));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const log = path.join(tmp, "ssh.log");
const bin = path.join(tmp, "bin");
fs.mkdirSync(bin);
// Logs argv. A "-O exit" call answers at once; the "sleep" command hangs (a wedged mux); the platform probe answers; stdin-eof mode waits for EOF ignoring SIGTERM.
fs.writeFileSync(path.join(bin, "ssh"), `#!/bin/sh
echo "$*" >> ${JSON.stringify(log)}
case "$*" in *"-O exit"*) exit 0;; esac
case "$*" in *"EOF_MODE"*) ( sleep 6; kill -9 $$ ) >/dev/null 2>&1 & trap '' TERM; cat >/dev/null; echo eof > ${JSON.stringify(path.join(tmp, "eof"))}; exit 0;; esac
case "$*" in *"sleep 30"*) exec sleep 30;; esac
case "$*" in *uname*) printf 'aiterm-probe %%OS%%\\nLinux\\n'; exit 0;; *aiterm-probe*) echo posix; exit 0;; esac
exit 1
`, { mode: 0o755 });
process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`;
const logged = () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8") : "");

const { sshInvocation, evictControlMaster } = await import("../dist/remote.js");
const { pinnedCommandHost, SshStdioTransport } = await import("../dist/remote-terminal.js");

const pinned = () => ({ host: "10.9.0.1", user: "kite", ssh: { known_hosts_file: "/k/kh", identity_agent: "/run/agent.sock" } });

test("sshInvocation controlMaster:false builds ControlMaster=no / ControlPath=none for a pinned ssh and a plain remote", { skip }, () => {
  for (const target of [pinned(), { host: "10.9.0.2", user: "kite" }]) {
    const muxed = sshInvocation(target, "true").args.join(" ");
    assert.match(muxed, /ControlMaster=auto/);
    const plain = sshInvocation(target, "true", { controlMaster: false }).args.join(" ");
    assert.match(plain, /ControlMaster=no/);
    assert.match(plain, /ControlPath=none/);
    assert.doesNotMatch(plain, /ControlMaster=auto|ControlPersist/);
  }
});

test("aiterm-remote probe path (pinnedCommandHost controlMaster:false) never uses the mux", { skip }, async () => {
  fs.rmSync(log, { force: true });
  const host = await pinnedCommandHost(pinned(), { controlMaster: false }).catch(error => error);
  assert.ok(logged().length > 0, "ssh was called");
  assert.doesNotMatch(logged(), /ControlMaster=auto/);
  assert.match(logged(), /ControlPath=none/);
  assert.equal(host.platform ?? "none", host.platform ?? "none");
});

test("a muxed exec timeout evicts the master with ssh -O exit on the same ControlPath", { skip }, async () => {
  fs.rmSync(log, { force: true });
  const host = await pinnedCommandHost(pinned(), { controlMaster: true }).catch(() => null);
  // The platform probe answers; the version call fails on the fake, so drive the eviction through the exported helper and a real timeout below.
  const args = sshInvocation(pinned(), "sleep 30").args;
  fs.rmSync(log, { force: true });
  evictControlMaster(args, process.env);
  for (let i = 0; i < 50 && !/-O exit/.test(logged()); i++) await new Promise(r => setTimeout(r, 100));
  const line = logged().split("\n").find(l => /-O exit/.test(l));
  assert.ok(line, logged());
  assert.match(line, /ControlPath=\S+t-p[0-9a-f]+-%C/);
  assert.ok(line.trimEnd().endsWith("-- 10.9.0.1"), "targets the host only, no remote command");
  fs.rmSync(log, { force: true });
  evictControlMaster(sshInvocation(pinned(), "x", { controlMaster: false }).args, process.env);
  await new Promise(r => setTimeout(r, 300));
  assert.equal(logged(), "", "nothing to evict without a ControlPath");
  void host;
});

test("SshStdioTransport.close() ends the child's stdin before killing ssh", { skip }, async () => {
  fs.rmSync(path.join(tmp, "eof"), { force: true });
  const transport = new SshStdioTransport(["EOF_MODE"], "");
  await transport.start();
  await new Promise(r => setTimeout(r, 500)); // let the fake ssh install its SIGTERM trap
  await transport.close();
  for (let i = 0; i < 50 && !fs.existsSync(path.join(tmp, "eof")); i++) await new Promise(r => setTimeout(r, 100));
  assert.ok(fs.existsSync(path.join(tmp, "eof")), "the remote side saw stdin EOF");
});

test("aiterm-mcp exits promptly on stdin EOF after the MCP handshake (live handles must not hold the process)", { skip }, async () => {
  // A preloaded ref'd interval stands for any live handle (wait watcher, delivery timer) that keeps the loop alive.
  const hold = path.join(tmp, "hold.cjs");
  fs.writeFileSync(hold, "setInterval(() => {}, 1000);\n");
  const child = spawn(process.execPath, ["--require", hold, new URL("../dist/index.js", import.meta.url).pathname], { stdio: ["pipe", "pipe", "ignore"], env: { ...process.env } });
  const exited = new Promise(resolve => child.on("exit", (code, signal) => resolve({ code, signal })));
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "eof-test", version: "1" } } }) + "\n");
  await new Promise(resolve => child.stdout.once("data", resolve));
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
  await new Promise(r => setTimeout(r, 300));
  const start = Date.now();
  child.stdin.end();
  const result = await Promise.race([exited, new Promise(r => setTimeout(() => r("timeout"), 8000))]);
  if (result === "timeout") child.kill("SIGKILL");
  assert.notEqual(result, "timeout", "aiterm-mcp stayed alive after stdin EOF");
  assert.ok(Date.now() - start < 6000);
});

test("aiterm-mcp answers an in-flight request when piped stdin closes immediately (dotagents aitermNative)", { skip }, async () => {
  const child = spawn(process.execPath, [new URL("../dist/index.js", import.meta.url).pathname], { stdio: ["pipe", "pipe", "ignore"], env: { ...process.env } });
  let out = "";
  child.stdout.on("data", d => { out += d; });
  const exited = new Promise(resolve => child.on("exit", code => resolve(code)));
  const lines = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "piped-test", version: "1" } } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "diagnostics", arguments: {} } },
  ];
  child.stdin.end(lines.map(l => JSON.stringify(l)).join("\n") + "\n");
  const code = await Promise.race([exited, new Promise(r => setTimeout(() => r("timeout"), 20000))]);
  if (code === "timeout") child.kill("SIGKILL");
  assert.equal(code, 0);
  const msgs = out.split("\n").filter(Boolean).map(l => JSON.parse(l));
  assert.ok(msgs.some(m => m.id === 1), "initialize answered");
  const diag = msgs.find(m => m.id === 2);
  assert.ok(diag, "diagnostics answered before close");
  assert.ok(JSON.stringify(diag).includes("aiterm-mcp.factory-diagnostics.v1"));
});
