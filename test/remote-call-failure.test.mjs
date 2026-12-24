import "./seat-env.mjs"; // 最初のimportに置く（ADR 0121）
// Failures after tools/call was sent, and the warm connect timeout (remote-terminal.md failure table).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const skip = process.platform === "win32";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "remote-call-"));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const log = path.join(tmp, "ssh.log"), server = path.join(tmp, "server.mjs"), bin = path.join(tmp, "bin"), mute = path.join(tmp, "mute");
const sdk = name => JSON.stringify(new URL(`../node_modules/@modelcontextprotocol/sdk/dist/esm/${name}`, import.meta.url).href);
fs.writeFileSync(server, `import { Server } from ${sdk("server/index.js")};
import { StdioServerTransport } from ${sdk("server/stdio.js")};
import { CallToolRequestSchema } from ${sdk("types.js")};
const s = new Server({ name: "aiterm-mcp", version: "0.70.185" }, { capabilities: { tools: {} } });
s.setRequestHandler(CallToolRequestSchema, async r => {
  if (r.params.name === "drop") process.exit(0);
  if (r.params.name === "hang") await new Promise(() => {});
  return { content: [{ type: "text", text: String(process.pid) }] };
});
await s.connect(new StdioServerTransport());
`);
fs.mkdirSync(bin);
fs.writeFileSync(path.join(bin, "ssh"), `#!/bin/sh
echo "$*" >> '${log}'
case "$*" in *"-O exit"*) exit 0;; *aiterm-probe*) echo posix; exit 0;; esac
[ -f '${mute}' ] && exec sleep 30
exec '${process.execPath}' '${server}'
`, { mode: 0o755 });
process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`;

const { callRemoteTool } = await import("../dist/remote.js");
const rt = await import("../dist/remote-terminal.js");
const key = path.join(tmp, "id");
fs.writeFileSync(key, "fixture", { mode: 0o600 });
const trusted = host => ({ host, user: "kite", port: 22, trusted_ref: rt.registerBinding({ target: { host, user: "kite", port: 22 }, keyFile: key }).ref });
const logged = () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8") : "");
const call = (target, name, timeout = 10_000, signal) => callRemoteTool(target, name, {}, timeout, undefined, undefined, undefined, undefined, signal);
const pid = async target => (await call(target, "ok")).content[0].text;
const sent = code => error => {
  assert.match(error.message, new RegExp(`^${code}: .*sent, its outcome is unknown and nothing was replayed`));
  assert.equal(error.sendEffect, undefined);
  assert.equal(error.launchNotStarted, undefined);
  return true;
};
const noEviction = async () => { await new Promise(r => setTimeout(r, 300)); assert.doesNotMatch(logged(), /-O exit/); };

test("cold call: timeout and disconnect after send are typed and evict nothing", { skip }, async () => {
  fs.rmSync(log, { force: true });
  const target = { host: "cold-for-test" };
  await assert.rejects(call(target, "hang", 500), sent("REMOTE_CALL_TIMEOUT"));
  await assert.rejects(call(target, "drop"), sent("CONNECTION_LOST"));
  await noEviction();
});

test("warm call: timeout and disconnect retire the session and evict nothing", { skip }, async () => {
  fs.rmSync(log, { force: true });
  const target = trusted("10.8.0.1");
  for (const [name, code] of [["hang", "REMOTE_CALL_TIMEOUT"], ["drop", "CONNECTION_LOST"]]) {
    const before = await pid(target);
    assert.equal(await pid(target), before, "the session is kept warm");
    await assert.rejects(call(target, name, 500), sent(code));
    assert.notEqual(await pid(target), before, "a new session after the failure");
  }
  await noEviction();
});

test("the caller's abort is passed through and keeps the warm session", { skip }, async () => {
  const target = trusted("10.8.0.2");
  const before = await pid(target);
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 300);
  await assert.rejects(call(target, "hang", 10_000, stop.signal), error => !/REMOTE_CALL_TIMEOUT|CONNECTION_LOST/.test(error.message));
  assert.equal(await pid(target), before);
});

test("a warm connect timeout evicts the ControlMaster", { skip }, async t => {
  fs.rmSync(log, { force: true });
  fs.writeFileSync(mute, "");
  t.after(() => fs.rmSync(mute, { force: true }));
  const target = trusted("10.8.0.3");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let settled = false;
  const failed = call(target, "ok").then(() => null, error => error).finally(() => { settled = true; });
  while (!settled) { await new Promise(r => setImmediate(r)); if (/mcp/.test(logged())) t.mock.timers.tick(1000); }
  t.mock.timers.reset();
  assert.ok(await failed);
  for (let i = 0; i < 50 && !/-O exit/.test(logged()); i++) await new Promise(r => setTimeout(r, 100));
  assert.match(logged(), /-O exit/);
});

test("errorDto keeps the post-send codes", async () => {
  const { errorDto } = await import("../dist/remote-terminal-cli.js");
  for (const code of ["REMOTE_CALL_TIMEOUT", "CONNECTION_LOST"]) assert.equal(errorDto(new Error(`${code}: text`), "s").code, code);
});
