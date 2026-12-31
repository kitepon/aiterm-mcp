import "./seat-env.mjs"; // 最初のimportに置く（ADR 0121）
// A relayed pty_send is "possible" only from the moment tools/call is written (external-contracts.md).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { spawnSync } from "node:child_process";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

const rt = await import("../dist/remote-terminal.js");
const { createAitermServer } = await import("../dist/index.js");

const skip = process.platform === "win32" || spawnSync("ssh-keygen", ["-?"]).error !== undefined;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "send-effect-"));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const sdk = name => JSON.stringify(new URL(`../node_modules/@modelcontextprotocol/sdk/dist/esm/${name}`, import.meta.url).href);
const serverFile = path.join(tmp, "server.mjs"), modeFile = path.join(tmp, "mode"), received = path.join(tmp, "received");
fs.writeFileSync(serverFile, `import fs from "node:fs";
import { Server } from ${sdk("server/index.js")};
import { StdioServerTransport } from ${sdk("server/stdio.js")};
import { CallToolRequestSchema } from ${sdk("types.js")};
const s = new Server({ name: "aiterm-mcp", version: "0.70.205" }, { capabilities: { tools: {} } });
s.setRequestHandler(CallToolRequestSchema, async () => {
  fs.writeFileSync(${JSON.stringify(received)}, "1");
  if (fs.readFileSync(${JSON.stringify(modeFile)}, "utf8") === "drop") process.exit(0);
  await new Promise(() => {});
});
await s.connect(new StdioServerTransport());
`);
const fakeBin = path.join(tmp, "bin");
fs.mkdirSync(fakeBin);
fs.writeFileSync(path.join(fakeBin, "ssh"), `#!/bin/sh
case "$*" in *"-O "*) exit 0;; esac
refused() { echo "ssh: connect to host fixture port 22: Connection refused" >&2; exit 255; }
mode=$(cat '${modeFile}')
[ "$mode" = probe ] && refused
case "$*" in *aiterm-probe*) echo posix; exit 0;; esac
[ "$mode" = connect ] && refused
exec '${process.execPath}' '${serverFile}'
`, { mode: 0o755 });
process.env.PATH = `${fakeBin}${path.delimiter}${process.env.PATH}`;
const key = path.join(tmp, "id"), known = path.join(tmp, "known");
if (!skip) assert.equal(spawnSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", key]).status, 0);

let hosts = 0;
// warm: a bound terminal seat (kept session). one-call: an explicit remote (one ssh per call).
function target(route) {
  const host = `10.8.2.${++hosts}`, session = `seat_${hosts}`;
  if (route === "one-call") return { session_id: session, remote: { host } };
  const [type, blob] = fs.readFileSync(`${key}.pub`, "utf8").trim().split(/\s+/);
  fs.appendFileSync(known, `${host} ${type} ${blob}\n`);
  rt.bindTerminalSession(session, rt.registerBinding({ target: { host, user: "kite", port: 22 }, keyFile: key, knownHostsFile: known }).ref);
  return { session_id: session };
}

async function send(t, route, mode) {
  fs.writeFileSync(modeFile, mode);
  fs.rmSync(received, { force: true });
  const server = createAitermServer(), client = new Client({ name: "send-effect-test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b); await client.connect(a);
  t.after(() => client.close());
  const args = { ...target(route), text: "hello", force: true };
  if (mode === "hang") t.mock.timers.enable({ apis: ["setTimeout"] });
  let settled = false;
  const call = client.callTool({ name: "pty_send", arguments: args, _meta: { "aiterm/caller": "BellTeam" } }, undefined, { timeout: 2_000_000_000 })
    .finally(() => { settled = true; });
  if (mode === "hang") {
    while (!settled && !fs.existsSync(received)) await new Promise(r => setImmediate(r));
    t.mock.timers.tick(600_001);
    t.mock.timers.reset();
  }
  const result = await call;
  assert.equal(result.isError, true, JSON.stringify(result));
  return { effect: result._meta["aiterm/send_effect"].effect, text: result.content[0].text, received: fs.existsSync(received) };
}

for (const route of ["warm", "one-call"]) {
  for (const [name, mode, effect] of [
    ["a failed shell probe", "probe", "not_started"],
    ["a refused connect", "connect", "not_started"],
    ["a connection lost after tools/call was written", "drop", "possible"],
    ["no answer in time", "hang", "possible"],
  ]) {
    test(`relayed pty_send, ${route}: ${name} is ${effect}`, { skip, timeout: 60_000 }, async t => {
      const got = await send(t, route, mode);
      assert.equal(got.received, effect === "possible", got.text);
      assert.equal(got.effect, effect, got.text);
    });
  }
}
