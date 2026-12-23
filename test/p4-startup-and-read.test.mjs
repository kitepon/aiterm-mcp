// Stage-4 performance fixes F1–F7 (startup, state migration, replay, reads, pty_list).
import "./seat-env.mjs"; // 最初のimportに置く（ADR 0121）
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import * as core from "../dist/core.js";
import { AcpMachineHost } from "../dist/acp-machine-host.js";
import { agentsDir, agentWaitLockPath, cachedRecord, forgetRecord, writeJson0600 } from "../dist/agent-shared.js";
import { scanWindow } from "../dist/pty-output.js";

const skip = process.platform === "win32" && "POSIX temp and HOME layout";
const dist = name => pathToFileURL(path.join(process.cwd(), "dist", name)).href;
const fresh = t => { const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "at-p4-"))); t.after(() => fs.rmSync(root, { recursive: true, force: true })); return root; };
const LAUNCH = "a".repeat(32);

/** A legacy state under os.tmpdir() of an isolated HOME. */
function legacyState(t, files = 1) {
  const root = fresh(t), home = path.join(root, "home"), tmp = path.join(root, "tmp"), uid = process.getuid();
  fs.mkdirSync(home); fs.mkdirSync(tmp);
  const legacy = path.join(tmp, "aiterm-mcp-" + uid), agents = path.join(legacy, "agents");
  const durableBase = path.join(home, ".aiterm", "state"), newRoot = path.join(durableBase, "aiterm-mcp-" + uid);
  fs.mkdirSync(agents, { recursive: true });
  fs.writeFileSync(path.join(agents, "s1." + LAUNCH + ".agent.json"), JSON.stringify({ aiterm_session: "s1", launch_id: LAUNCH }));
  for (let i = 0; i < files; i++) fs.writeFileSync(path.join(agents, "s1." + LAUNCH + "." + i + ".codex-stream.jsonl"), "line " + i + "\n");
  const env = { PATH: process.env.PATH, HOME: home, TMPDIR: tmp };
  return { root, home, tmp, legacy, agents, durableBase, newRoot, env, roots: { durableBase, newRoot, legacyRoot: legacy } };
}
const script = (env, body) => spawn(process.execPath, ["--input-type=module", "-e",
  `import ${JSON.stringify(dist("core.js"))}; import * as as from ${JSON.stringify(dist("agent-shared.js"))};
   import * as sm from ${JSON.stringify(dist("state-migration.js"))}; import { defaultStateRoots } from ${JSON.stringify(dist("state-root.js"))}; ${body}`],
{ env, stdio: ["pipe", "pipe", "pipe"] });
const finished = child => new Promise(done => {
  let out = "", err = "";
  child.stdout.on("data", c => out += c); child.stderr.on("data", c => err += c);
  child.on("close", code => done({ code, out, err }));
});
async function holdLock(t, env) {
  const holder = script(env, "sm.acquireMigrationLock(defaultStateRoots()); console.log('held'); process.stdin.once('data', () => process.exit(0));");
  t.after(() => holder.kill());
  await new Promise(done => holder.stdout.once("data", done));
  const gone = new Promise(done => holder.on("close", done));
  return async () => { holder.stdin.write("go"); await gone; };
}

test("F1 / AP4-01: a resumed staging is pruned and refreshed, immutable files are hard-linked and records rewritten", { skip }, async t => {
  const s = legacyState(t, 2);
  const stream = i => path.join("agents", "s1." + LAUNCH + "." + i + ".codex-stream.jsonl");
  const stage = path.join(s.durableBase, "." + path.basename(s.newRoot) + ".migrate-stage-" + createHash("sha256").update(s.legacy).digest("hex"));
  fs.mkdirSync(path.join(stage, "agents"), { recursive: true });
  fs.mkdirSync(path.join(stage, ".migrated-from"));
  fs.writeFileSync(path.join(stage, ".migrated-from", "stale"), "");
  fs.writeFileSync(path.join(stage, "agents", "removed-since.jsonl"), "old");
  fs.writeFileSync(path.join(stage, "agents", "half.123.tmp"), "half");
  fs.writeFileSync(path.join(stage, stream(0)), "stale copy from the killed pass");
  const inode = fs.statSync(path.join(s.legacy, stream(1))).ino;
  const result = await finished(script(s.env, "console.log(as.ensureStateRoot())"));
  assert.equal(result.code, 0, result.err);
  assert.equal(result.out.trim(), s.newRoot, result.err);
  assert.equal(fs.readFileSync(path.join(s.newRoot, stream(0)), "utf8"), "line 0\n");
  assert.equal(fs.statSync(path.join(s.newRoot, stream(1))).ino, inode, "linked, not copied");
  assert.deepEqual(fs.readdirSync(path.join(s.newRoot, "agents")).filter(f => f.endsWith(".tmp") || f === "removed-since.jsonl"), []);
  assert.equal(fs.readdirSync(path.join(s.newRoot, ".migrated-from")).includes("stale"), false);
  assert.deepEqual(fs.readdirSync(s.durableBase), [path.basename(s.newRoot)], "no staging or lock is left");
});

test("F1: the startup migration lets the event loop run while it stages", { skip }, async t => {
  const s = legacyState(t, 600);
  const result = await finished(script(s.env, `
    sm.setMigrationProbes({ listSessions: () => ({ code: 0, stdout: "", stderr: "" }), identities: () => [] });
    let turns = 0, done = false; const tick = () => { turns++; if (!done) setImmediate(tick); }; setImmediate(tick);
    await sm.resolveStateRootAtStartup(defaultStateRoots(), () => {}); done = true;
    console.log(turns); process.exit(0);`));
  assert.equal(result.code, 0, result.err);
  assert.ok(Number(result.out) >= 5, `event loop turns: ${result.out}`);
  assert.equal(fs.existsSync(s.legacy), false);
});

test("F2 / AP4-03: one lock wait keeps the event loop free, and the next caller does not wait again", { skip, timeout: 120_000 }, async t => {
  const s = legacyState(t);
  fs.mkdirSync(s.durableBase, { recursive: true });
  const release = await holdLock(t, s.env);
  const result = await finished(script(s.env, `
    let ticks = 0; const timer = setInterval(() => ticks++, 100);
    await sm.resolveStateRootAtStartup(defaultStateRoots(), () => {}); clearInterval(timer);
    const from = Date.now(); const root = as.ensureStateRoot();
    console.log(JSON.stringify({ ticks, again: Date.now() - from, root })); process.exit(0);`));
  await release();
  assert.equal(result.code, 0, result.err);
  const seen = JSON.parse(result.out);
  assert.ok(seen.ticks > 200, `timer ran ${seen.ticks} times during the wait`);
  assert.ok(seen.again < 5_000, `second wait took ${seen.again} ms`);
  assert.equal(seen.root, s.legacy);
});

test("F1 / AP4-02: initialize, tools/list and ping answer during startup; a tool call waits for it", { skip, timeout: 60_000 }, async t => {
  const s = legacyState(t);
  fs.mkdirSync(s.durableBase, { recursive: true });
  const release = await holdLock(t, s.env);
  const client = new Client({ name: "p4", version: "0" });
  t.after(() => client.close());
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(process.cwd(), "dist", "index.js")], env: s.env }));
  const started = Date.now();
  assert.ok((await client.listTools()).tools.length > 0);
  await client.ping();
  assert.ok(Date.now() - started < 5_000, "not held by startup");
  let answered = false;
  const call = client.callTool({ name: "pty_list", arguments: {} }).then(r => { answered = true; return r; });
  await new Promise(done => setTimeout(done, 1_500));
  assert.equal(answered, false, "the tool call waits for the state root");
  await release();
  await call;
  assert.equal(fs.existsSync(s.newRoot), true);
});

test("F3 / AP4-04: session/load replay notifications are not streamed; requests and mode tracking are kept", () => {
  const sent = [], stream = [], states = [];
  let seq = 0;
  const host = new AcpMachineHost({ toChild: l => sent.push(JSON.parse(l)), appendStream: l => stream.push(l),
    writeState: st => states.push(structuredClone(st)), id: () => `id-${++seq}`, now: () => "2026-12-23T00:00:00.000Z" },
  { mode: "load", cwd: "/work", sessionId: "s" });
  const child = obj => host.onChildLine(JSON.stringify(obj));
  host.start();
  child({ jsonrpc: "2.0", id: sent.find(m => m.method === "initialize").id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
  const update = u => child({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s", update: u } });
  update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "REPLAYED" } });
  update({ sessionUpdate: "current_mode_update", currentModeId: "plan" });
  child({ jsonrpc: "2.0", id: 991, method: "session/request_permission", params: { sessionId: "s", options: [], toolCall: { title: "SERVERREQUEST" } } });
  assert.equal(stream.some(l => l.includes("REPLAYED") || l.includes("current_mode_update")), false);
  assert.equal(stream.some(l => l.includes("SERVERREQUEST")), true);
  assert.equal(host.currentMode, "plan", "a replayed mode update is still tracked");
  child({ jsonrpc: "2.0", id: sent.find(m => m.method === "session/load").id, result: {} });
  update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "LIVE" } });
  assert.equal(stream.some(l => l.includes("LIVE")), true);
});

test("F3 / AP4-04: only machine artifacts two or more launches old are pruned, and unsettled resumes keep everything", t => {
  const name = "p4_generations", dir = agentsDir(), [old, previous, current] = ["1", "2", "3"].map(c => c.repeat(32));
  const file = f => path.join(dir, f);
  const made = [`${name}.${old}.claude-stream.jsonl`, `${name}.${old}.codex-input.jsonl`, `${name}.${old}.agent.json`, `${name}.claude-caller-x`,
    `${name}.${previous}.claude-stream.jsonl`, `${name}.${current}.claude-stream.jsonl`];
  t.after(() => { for (const f of fs.readdirSync(dir)) if (f.startsWith(name + ".")) fs.rmSync(file(f), { recursive: true, force: true }); });
  const seed = () => { for (const f of made) fs.writeFileSync(file(f), "{}"); };
  const left = () => made.filter(f => fs.existsSync(file(f)));
  seed();
  core.pruneMachineGenerations(name);
  assert.deepEqual(left(), made, "no generation pointer: fail closed");
  writeJson0600(file(`${name}.active-launch.json`), { schema: "aiterm.agent-generation.v1", launch_id: current, previous_launch_id: previous });
  writeJson0600(file(`${name}.${previous}.resume-attempt.json`), { schema: "aiterm.agent-resume-attempt.v1", launch_id: previous,
    next_launch_id: current, state: "resuming", at: "2026-12-23T00:00:00.000Z", recipe_digest: "0".repeat(64) });
  core.pruneMachineGenerations(name);
  assert.deepEqual(left(), made, "resume not settled");
  fs.rmSync(file(`${name}.${previous}.resume-attempt.json`));
  writeJson0600(agentWaitLockPath(name, old), { pid: process.pid, at: new Date().toISOString() });
  core.pruneMachineGenerations(name);
  assert.deepEqual(left(), made, "a live wait on the old launch");
  fs.rmSync(agentWaitLockPath(name, old));
  core.pruneMachineGenerations(name);
  assert.deepEqual(left(), made.slice(2));
});

const SOCKDIR = path.join(process.env.TMPDIR ?? (process.platform === "win32" ? process.env.TEMP ?? os.tmpdir() : "/tmp"), "claude-tmux-sockets");
function fab(t, name, text) {
  fs.mkdirSync(SOCKDIR, { recursive: true });
  const files = ["log", "offset", "mark"].map(x => path.join(SOCKDIR, name + "." + x));
  fs.writeFileSync(files[0], text); fs.writeFileSync(files[1], "0");
  t.after(() => { for (const f of files) fs.rmSync(f, { force: true }); });
  return { log: files[0], offset: () => Number(fs.readFileSync(files[1], "utf8")), mark: files[2] };
}

test("F4: one incremental read is capped at 4 MiB, says what it left out and reaches the end", async t => {
  const line = "あ".repeat(99) + "\n", text = line.repeat(Math.ceil(9 * 1024 * 1024 / Buffer.byteLength(line))) + "END\n";
  for (const raw of [false, true]) {
    const seat = fab(t, "p4_cap_" + raw, text);
    const out = await core.readOutput("p4_cap_" + raw, { raw });
    assert.match(out, /first \d+ unread bytes omitted/);
    assert.match(out, /END/);
    assert.ok(Buffer.byteLength(JSON.stringify(out)) <= 4 * 1024 * 1024, "the serialized text stays below the MCP SDK 10 MB ceiling twice over");
    assert.equal(seat.offset(), Buffer.byteLength(text));
  }
});

test("F5: scanWindow keeps a split character, escape sequence and line whole across steps", () => {
  const bytes = Buffer.from("first line\nreadyあ\x1b[31mred\x1b[0m");
  for (let at = 1; at < bytes.length; at++) {
    const one = scanWindow(Buffer.alloc(0), bytes.subarray(0, at), 4096, false);
    const two = scanWindow(one.carry, bytes.subarray(at), 4096, one.cut);
    assert.equal(two.text, "first line\nreadyあred", "split at " + at);
  }
  const cut = scanWindow(Buffer.alloc(0), Buffer.from("aaaa\nあいう"), 8, false);
  assert.equal(cut.carry.toString("utf8"), "いう");
  assert.equal(scanWindow(cut.carry, Buffer.from("!"), 64, cut.cut).text, "\u0000いう!");
});

test("F5: until text, a multibyte character and a mark across the 1 MiB read boundary are found", async t => {
  const MiB = 1024 * 1024, id = "1".repeat(32);
  for (const before of [1, 2, 5]) {
    const name = "p4_until_" + before;
    fab(t, name, "x".repeat(MiB - before) + "準備できた\n" + "y".repeat(100));
    assert.match(await core.readOutput(name, { wait: true, timeout: 0, until: "準備できた" }), /via until/);
  }
  const seat = fab(t, "p4_mark", "x".repeat(MiB - 12) + "\n<<<AITERM_DONE rc=0>>> id=" + id + "\n");
  fs.writeFileSync(seat.mark, id);
  assert.match(await core.readOutput("p4_mark", { wait: true, timeout: 0 }), /via mark/);
});

test("F6: a cancelled wait stops polling and consumes neither the read offset nor the mark", { skip: skip && "fake tmux is a POSIX script" }, t => {
  const root = fresh(t), backend = path.join(root, "tmux");
  fs.writeFileSync(backend, '#!/bin/sh\nfor arg do case "$arg" in -V) echo "tmux 3.6"; exit;; display-message) echo bash; exit;; esac; done\n', { mode: 0o700 });
  const body = `
    import fs from 'node:fs'; import path from 'node:path';
    const core = await import(${JSON.stringify(dist("core.js"))});
    const dir = path.join(process.env.TMPDIR, 'claude-tmux-sockets'); fs.mkdirSync(dir, { recursive: true });
    const at = x => path.join(dir, 'p.' + x);
    fs.writeFileSync(at('log'), 'still running\\n'); fs.writeFileSync(at('offset'), '0'); fs.writeFileSync(at('mark'), '1'.repeat(32));
    const cancel = new AbortController(); setTimeout(() => cancel.abort(), 300);
    const from = Date.now();
    const error = await core.readOutput('p', { wait: true, timeout: 30, signal: cancel.signal }).then(() => null, e => e.name);
    console.log(JSON.stringify({ error, ms: Date.now() - from, offset: fs.readFileSync(at('offset'), 'utf8'), mark: fs.existsSync(at('mark')) }));
  `;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", body], { encoding: "utf8",
    env: { ...process.env, TMPDIR: root, XDG_RUNTIME_DIR: root, AITERM_TMUX: backend } });
  assert.equal(result.status, 0, result.stderr);
  const seen = JSON.parse(result.stdout);
  assert.deepEqual([seen.error, seen.offset, seen.mark], ["AbortError", "0", true]);
  assert.ok(seen.ms < 10_000);
});

test("F7: a record is parsed again only after its file changes, and callers get their own copy", t => {
  const file = path.join(fresh(t), "r.json");
  let parses = 0;
  const load = () => cachedRecord(file, fs.statSync(file), () => { parses++; return JSON.parse(fs.readFileSync(file, "utf8")); });
  writeJson0600(file, { n: 1 });
  load().n = 9;
  assert.equal(load().n, 1);
  assert.equal(parses, 1);
  writeJson0600(file, { n: 2 });
  assert.equal(load().n, 2);
  forgetRecord(file);
  load();
  assert.equal(parses, 3);
});
