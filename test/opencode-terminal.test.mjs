// opencode-machine on a terminal: the real Aiterm behind a fake `ssh`, against a fake `opencode`. No network, no real OpenCode.
import "./seat-env.mjs";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { fakeOpenCode } from "./fake-opencode.mjs";

const { createAitermServer } = await import("../dist/index.js");
const { registerBinding } = await import("../dist/remote-terminal.js");

const skip = process.platform === "win32";
const KEY = "GEMINI_API_KEY";
const q = value => "'" + value + "'";

test("terminal seat: keys follow the caller, and an ended turn of any result can hibernate", { skip, timeout: 240_000 }, async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oct-"));
  const dir = name => { const d = path.join(tmp, name); fs.mkdirSync(d, { recursive: true, mode: 0o700 }); return d; };
  // The product prefers the runtime under the terminal's home over any other aiterm-mcp on PATH.
  const home = dir("h"), bin = dir("b"), remoteBin = dir("h/.aiterm/runtime/current/bin"), project = dir("h/proj");
  const fake = fakeOpenCode(tmp);
  // The terminal's Aiterm is this build, reporting a version new enough for the harness (the release bumps package.json).
  const root = fileURLToPath(new URL("..", import.meta.url)), pkg = dir("pkg");
  fs.cpSync(path.join(root, "dist"), path.join(pkg, "dist"), { recursive: true });
  fs.symlinkSync(path.join(root, "node_modules"), path.join(pkg, "node_modules"));
  fs.writeFileSync(path.join(pkg, "package.json"), JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")), version: "999.0.0" }));
  fs.chmodSync(path.join(pkg, "dist", "index.js"), 0o755);
  fs.symlinkSync(path.join(pkg, "dist", "index.js"), path.join(remoteBin, "aiterm-mcp"));
  // The terminal has keys of its own; none of them may reach a seat.
  const argvLog = path.join(tmp, "argv.log");
  const remoteEnv = { HOME: home, USER: "kite", SHELL: "/bin/sh", LANG: "C.UTF-8", TMPDIR: dir("h/tmp"), XDG_RUNTIME_DIR: dir("h/run"),
    PATH: [remoteBin, path.dirname(process.execPath), process.env.PATH].join(":"), AITERM_TMUX: process.env.AITERM_TMUX ?? "",
    OPENCODE_BIN: fake.bin, GEMINI_API_KEY: "terminal-own", GOOGLE_API_KEY: "terminal-own2" };
  fs.writeFileSync(path.join(bin, "ssh"), `#!/bin/sh
for last; do :; done
echo "$*" >> ${q(argvLog)}
exec env -i ${Object.entries(remoteEnv).map(([name, value]) => name + "=" + q(value)).join(" ")} sh -c "$last"
`, { mode: 0o755 });
  const savedPath = process.env.PATH;
  process.env.PATH = bin + path.delimiter + savedPath;

  const host = "10.9.9.1", identity = path.join(tmp, "id"), known = path.join(tmp, "known");
  assert.equal(spawnSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", identity]).status, 0);
  const [type, blob] = fs.readFileSync(identity + ".pub", "utf8").trim().split(/\s+/);
  fs.writeFileSync(known, `${host} ${type} ${blob}\n`);
  const binding = registerBinding({ target: { host, user: "kite", port: 22 }, keyFile: identity, knownHostsFile: known });
  const terminal = { ref: binding.ref, target: { host, user: "kite", port: 22 }, trustRevision: binding.trust.revision, credentialRevision: binding.credential.revision };

  const server = createAitermServer(), client = new Client({ name: "opencode-terminal-test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b); await client.connect(a);
  const sid = "octerm";
  const call = async (name, args, refused = false) => {
    const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 180_000 });
    assert.equal(!!result.isError, refused, `${name}: ${result.content.map(c => c.text).join(" | ")}`);
    return result;
  };
  t.after(async () => {
    await client.callTool({ name: "pty_close", arguments: { session_id: sid } }).catch(() => {});
    await client.close();
    spawnSync("pkill", ["-f", tmp]);
    process.env.PATH = savedPath;
    delete process.env[KEY];
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  // Keys seen by every OpenCode process started since the mark.
  const since = () => { const n = fake.events().length; return () => fake.events().slice(n).filter(e => e.argv).map(e => [e.key, ...e.google]); };
  const launch = async (provider, extra = {}) => {
    const seen = since();
    await call("agent_launch", { harness: "opencode-machine", terminal, cwd: project, session_name: sid,
      model: `${provider}/m1`, allowed_providers: [provider], ...extra });
    const keys = seen();
    assert.ok(keys.length > 0);
    return keys;
  };
  const send = async text => (await call("pty_send", { session_id: sid, text })).structuredContent.event_cursor ?? undefined;
  const ended = async cursor => {
    for (let i = 0; i < 60; i++) {
      const { outcome } = (await call("agent_wait", { session_id: sid, cursor, wait_ms: 1000 })).structuredContent;
      if (outcome !== "timeout") return outcome;
    }
    assert.fail("the turn did not end");
  };
  const slow = async () => {
    const before = fake.prompts().length, cursor = await send("SLOW");
    for (let i = 0; i < 100 && fake.prompts().length === before; i++) await new Promise(r => setTimeout(r, 100));
    return cursor;
  };
  const cancel = async cursor => {
    await call("stream_send", { session_id: sid, lines: [{ type: "control", request: { subtype: "cancel" } }] });
    await ended(cursor);
  };
  const hibernate = async () => assert.equal((await call("pty_close", { session_id: sid, hibernate: true })).structuredContent.outcome, "hibernated");

  const none = keys => keys.every(k => k.every(value => value === null));
  assert.ok(none(await launch("google-ai-plan")), "a trial seat got a key");
  await ended(await send("trial"));
  await hibernate();

  process.env[KEY] = "caller-key";
  const credit = async () => assert.deepEqual([...new Set((await launch("google", { env_vars: [KEY] })).map(String))], [String(["caller-key", null, null])]);

  await credit();
  await ended(await send("QUOTA")); // the first turn of this launch fails
  await hibernate();

  await credit();
  const first = await slow();
  await call("pty_close", { session_id: sid, hibernate: true }, true); // a running turn still refuses
  await cancel(first); // the first turn of this launch is cancelled
  await hibernate();

  await credit();
  await ended(await send("good"));
  await cancel(await slow()); // cancelled after a good turn
  await hibernate();

  assert.ok(none(await launch("google-ai-plan")), "a key was left on the seat after it went back to the trial");
  await ended(await send("trial again"));
  await call("pty_close", { session_id: sid });

  const leaked = spawnSync("grep", ["-rlE", "caller-key", tmp, process.env.HOME, os.tmpdir()], { encoding: "utf8" }).stdout
    .split("\n").filter(file => file && !file.endsWith("events.jsonl"));
  assert.deepEqual(leaked, []);
  assert.doesNotMatch(fs.readFileSync(argvLog, "utf8"), /caller-key/);
});
