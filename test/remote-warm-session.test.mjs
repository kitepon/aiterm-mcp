import "./seat-env.mjs"; // 最初のimportに置く（ADR 0121）
// Warm sessions for a pinned ssh, the caller's abort, and bounded probes (remote-terminal.md failure table and "SSH mux isolation").
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

const skip = process.platform === "win32";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "remote-warm-"));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const log = path.join(tmp, "ssh.log"), calls = path.join(tmp, "calls.log"), server = path.join(tmp, "server.mjs"), bin = path.join(tmp, "bin");
// Marker files switch the fake: "mute" = the server never answers initialize, "wedge" = the probe hangs, "denied" = the key is refused.
const mark = name => path.join(tmp, name);
const sdk = name => JSON.stringify(new URL(`../node_modules/@modelcontextprotocol/sdk/dist/esm/${name}`, import.meta.url).href);
fs.writeFileSync(server, `import fs from "node:fs";
import { Server } from ${sdk("server/index.js")};
import { StdioServerTransport } from ${sdk("server/stdio.js")};
import { CallToolRequestSchema } from ${sdk("types.js")};
const s = new Server({ name: "aiterm-mcp", version: "0.70.194" }, { capabilities: { tools: {} } });
s.setRequestHandler(CallToolRequestSchema, async (r, extra) => {
  fs.appendFileSync(${JSON.stringify(calls)}, r.params.name + "\\n");
  if (r.params.name === "hang" || r.params.name === "pty_send") await new Promise(resolve => extra.signal.addEventListener("abort", () => { fs.appendFileSync(${JSON.stringify(calls)}, "cancelled\\n"); resolve(); }));
  return { content: [{ type: "text", text: String(process.pid) }] };
});
await s.connect(new StdioServerTransport());
`);
fs.mkdirSync(bin);
fs.writeFileSync(path.join(bin, "ssh"), `#!/bin/sh
echo "$*" >> '${log}'
case "$*" in *"-O exit"*) exit 0;; esac
case "$*" in *IGNORE_TERM*) trap '' TERM; echo $$ > '${mark("stubborn")}'; while :; do sleep 1; done;; esac
[ -f '${mark("denied")}' ] && case "$*" in *aiterm-probe*) ;; *) echo 'Permission denied (publickey).' >&2; exit 255;; esac
case "$*" in *aiterm-probe*) [ -f '${mark("wedge")}' ] && exec sleep 60; echo posix; exit 0;; esac
[ -f '${mark("mute")}' ] && exec sleep 5
exec '${process.execPath}' '${server}'
`, { mode: 0o755 });
process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`;

const { callRemoteTool } = await import("../dist/remote.js");
const { SshStdioTransport } = await import("../dist/remote-terminal.js");
const { createAitermServer } = await import("../dist/index.js");

const pin = { known_hosts_file: "/k/known_hosts", identity_agent: "/run/agent.sock" };
let counter = 0;
const pinned = () => ({ host: `10.6.0.${++counter}`, user: "kite", ssh: pin });
const call = (target, name, { signal, timeout = 10_000, controlMaster } = {}) => callRemoteTool(target, name, {}, timeout, undefined, undefined, undefined, controlMaster, signal);
const pid = async (target, options) => (await call(target, "ok", options)).content[0].text;
const read = file => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "");
const until = async check => { for (let i = 0; i < 100 && !check(); i++) await new Promise(r => setTimeout(r, 50)); assert.ok(check()); };
const marked = (t, name) => { fs.writeFileSync(mark(name), ""); t.after(() => fs.rmSync(mark(name), { force: true })); };
const connects = () => read(log).split("\n").filter(line => line && !/aiterm-probe|-O exit/.test(line)).length;

test("a pinned ssh keeps one warm session per lane; a different identity never shares it; controlMaster:false and ad-hoc stay cold", { skip }, async () => {
  const target = pinned();
  const first = await pid(target);
  assert.equal(await pid(target), first);
  assert.notEqual((await call(target, "pty_list")).content[0].text, first, "pty_list has its own lane");
  assert.notEqual(await pid({ ...target, ssh: { ...pin, identity_agent: "/run/other.sock" } }), first);
  assert.notEqual(await pid(target, { controlMaster: false }), await pid(target, { controlMaster: false }));
  const plain = { host: "plain-warm-test" };
  assert.notEqual(await pid(plain), await pid(plain));
});

test("a refused key on a pinned cold connect is classified like a binding's", { skip }, async t => {
  marked(t, "denied");
  await assert.rejects(call(pinned(), "ok", { controlMaster: false }), error => !/REMOTE_CONNECT_FAILED/.test(error.message) && /^[A-Z_]+: /.test(error.message));
  await assert.rejects(call({ host: "plain-denied-test" }, "ok"), /REMOTE_CONNECT_FAILED/);
});

test("an abort cancels the sent request on the warm session, which stays", { skip }, async () => {
  const target = pinned(), before = await pid(target), stop = new AbortController();
  fs.rmSync(calls, { force: true });
  const aborted = assert.rejects(call(target, "hang", { signal: stop.signal }), error => !/REMOTE_CALL_TIMEOUT|CONNECTION_LOST/.test(String(error.message ?? error)));
  await until(() => /hang/.test(read(calls)));
  stop.abort();
  await aborted;
  await until(() => /cancelled/.test(read(calls)));
  assert.equal(await pid(target), before);
});

test("an abort while connecting evicts nothing, warm or cold", { skip }, async t => {
  marked(t, "mute");
  for (const controlMaster of [undefined, false]) {
    fs.rmSync(log, { force: true });
    const stop = new AbortController();
    const aborted = assert.rejects(call(pinned(), "ok", { signal: stop.signal, controlMaster }), error => !/CONNECTION_FAILED|UNREACHABLE|REMOTE_CONNECT_FAILED/.test(String(error.message ?? error)));
    await until(() => connects() > 0);
    stop.abort();
    await aborted;
    await new Promise(r => setTimeout(r, 300));
    assert.doesNotMatch(read(log), /-O exit/);
  }
});

test("a wedged probe is bounded: killed, the master evicted, and probed again next time", { skip }, async t => {
  marked(t, "wedge");
  fs.rmSync(log, { force: true });
  const target = pinned(), stop = new AbortController();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const gaveUp = assert.rejects(call(target, "ok", { signal: stop.signal }));
  let settled = false;
  const failed = call(target, "ok").then(() => null, error => error).finally(() => { settled = true; });
  stop.abort();
  await gaveUp; // one caller's abort leaves the shared probe to the other
  while (!settled) { await new Promise(r => setImmediate(r)); if (/aiterm-probe/.test(read(log))) t.mock.timers.tick(1000); }
  t.mock.timers.reset();
  assert.match((await failed).message, /reached|UNREACHABLE/);
  await until(() => /-O exit/.test(read(log)));
  fs.rmSync(mark("wedge"));
  assert.ok(await pid(target));
});

test("pty_send cancelled by the caller reaches the terminal; one cancelled while queued sends nothing", { skip }, async () => {
  const mcp = createAitermServer(), client = new Client({ name: "remote-warm-test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await mcp.connect(b); await client.connect(a);
  try {
    fs.rmSync(calls, { force: true });
    const remote = pinned();
    const send = signal => client.callTool({ name: "pty_send", arguments: { session_id: "seat_a", text: "x", force: true, remote } }, undefined, { signal });
    const first = new AbortController(), queued = new AbortController();
    const one = assert.rejects(send(first.signal));
    await until(() => /pty_send/.test(read(calls)));
    const two = assert.rejects(send(queued.signal));
    await new Promise(r => setTimeout(r, 200));
    queued.abort(); await two;
    first.abort(); await one;
    await until(() => /cancelled/.test(read(calls)));
    await new Promise(r => setTimeout(r, 300));
    assert.equal(read(calls).match(/pty_send/g).length, 1);
  } finally { await client.close(); }
});

test("SshStdioTransport.close() kills an ssh that ignores SIGTERM", { skip }, async () => {
  const transport = new SshStdioTransport(["IGNORE_TERM"], "");
  await transport.start();
  await until(() => read(mark("stubborn")).trim());
  const stubborn = Number(read(mark("stubborn")));
  await transport.close();
  await until(() => { try { process.kill(stubborn, 0); return false; } catch { return true; } });
});
