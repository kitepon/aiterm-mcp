// A machine seat takes a message without the seat lock or any process/terminal check; the seat is looked at only when it did not take it.
import "./seat-env.mjs"; // 最初のimportに置く（ADR 0121）
import assert from "node:assert/strict";
import { after, test } from "node:test";
import childProcess, { spawnSync } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const skip = process.platform === "win32" || spawnSync("tmux", ["-V"]).status !== 0 ? "POSIX stand-in and tmux" : false;
const root = fs.mkdtempSync(path.join(os.tmpdir(), "ds-"));
Object.assign(process.env, { TMPDIR: root, XDG_RUNTIME_DIR: root, HOME: root, CLAUDE_BIN: path.join(root, "claude.mjs") });
const log = path.join(root, "received.jsonl");
// Echoes what it gets; a turn whose text contains HOLD never ends.
fs.writeFileSync(process.env.CLAUDE_BIN, `#!${process.execPath}
import fs from "node:fs"; import readline from "node:readline";
if (process.argv.includes("--version")) { console.log("2.1.332 (Claude Code)"); process.exit(0); }
const send = o => process.stdout.write(JSON.stringify(o) + "\\n");
readline.createInterface({ input: process.stdin }).on("line", line => {
  const m = JSON.parse(line);
  if (m.type === "control_request") return send({ type: "control_response", response: { subtype: "success", request_id: m.request_id,
    response: m.request.subtype === "get_settings" ? { applied: { model: "claude-opus-4-6", effort: "low" } } : { models: [], commands: [] } } });
  if (m.type !== "user") return;
  fs.appendFileSync(${JSON.stringify(log)}, line + "\\n"); send(m);
  if (!line.includes("HOLD")) setTimeout(() => send({ type: "result", subtype: "success", is_error: false, user_message_uuids: [m.uuid] }), 50);
});
`, { mode: 0o700 });

const core = await import("../dist/core.js");
const sleep = ms => new Promise(done => setTimeout(done, ms));
after(() => { try { core.killAll(); } catch { /* nothing left */ } fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
const count = body => (fs.existsSync(log) ? fs.readFileSync(log, "utf8") : "").split(body).length - 1;
const arrived = async body => { for (let i = 0; i < 100 && !count(body); i++) await sleep(50); assert.ok(count(body) >= 1, `${body} did not arrive`); };
async function seat(name, prompt) {
  await core.openAgentWithInitialPrompt("claude", { session_name: name, cwd: root, claude_harness: "claude-machine", model: "claude-opus-4-6", reasoning_effort: "low", prompt });
  await arrived(prompt); await sleep(400);
  return name;
}
/** Names of the programs started while `body` runs. */
async function programs(t, body) {
  const started = [];
  for (const name of ["spawn", "spawnSync", "execFile", "execFileSync"]) {
    const real = childProcess[name];
    t.mock.method(childProcess, name, function (bin, ...rest) { started.push([bin, ...(Array.isArray(rest[0]) ? rest[0] : [])].join(" ")); return real.call(this, bin, ...rest); });
  }
  syncBuiltinESMExports();
  try { await body(); } finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
  return started;
}

test("a new turn and an injection start no external program", { skip, timeout: 60000 }, async t => {
  const sid = await seat("direct_plain", "FIRST");
  const schemas = [];
  const started = await programs(t, async () => {
    schemas.push((await core.sendAgentMessage(sid, "HOLD-TURN")).schema);
    await sleep(200);
    schemas.push((await core.sendAgentMessage(sid, "INJECTED", { follow: true })).schema);
  });
  assert.deepEqual(schemas, ["aiterm.agent-dispatch.v1", "aiterm.agent-steer.v1"]);
  await arrived("HOLD-TURN"); await arrived("INJECTED");
  assert.deepEqual(started, []);
});

test("sends at the same moment all arrive; one starts the turn and the others are injected", { skip, timeout: 60000 }, async () => {
  const sid = await seat("direct_burst", "FIRST-BURST");
  const bodies = [1, 2, 3, 4, 5].map(i => `HOLD-BURST-${i}`);
  const receipts = await Promise.all(bodies.map(body => core.sendAgentMessage(sid, body, { before_send: async () => { await sleep(20); } })));
  for (const body of bodies) await arrived(body);
  assert.equal(receipts.filter(r => r.schema === "aiterm.agent-dispatch.v1").length, 1);
});

test("a seat that is gone is looked at only then, woken, and gets the message", { skip, timeout: 60000 }, async () => {
  const sid = await seat("direct_gone", "FIRST-GONE");
  spawnSync("tmux", ["-S", (await import("../dist/tmux-runtime.js")).SOCK, "kill-session", "-t", sid]);
  // The host records its exit on the way down; a send before that takes another path.
  const exited = () => fs.readdirSync(root, { recursive: true }).map(String).filter(f => f.includes(sid) && f.endsWith("-state.json")).some(f => JSON.parse(fs.readFileSync(path.join(root, f), "utf8")).exited);
  for (let i = 0; i < 100 && !exited(); i++) await sleep(50);
  assert.ok(exited(), "the host recorded its exit");
  await core.sendAgentMessage(sid, "AFTER-GONE");
  await arrived("AFTER-GONE");
});

test("a message that arrives while the seat is being launched goes after the first prompt", { skip, timeout: 60000 }, async () => {
  const sid = "direct_launching";
  const launched = core.openAgentWithInitialPrompt("claude", { session_name: sid, cwd: root, claude_harness: "claude-machine", model: "claude-opus-4-6", reasoning_effort: "low", prompt: "LAUNCH-PROMPT" });
  let sent;
  for (let i = 0; i < 400 && !sent; i++) { try { core.isAgentSession(sid) && (sent = core.sendAgentMessage(sid, "DURING-LAUNCH")); } catch { /* not registered yet */ } await sleep(10); }
  await launched; await sent;
  await arrived("DURING-LAUNCH");
  assert.equal(count("LAUNCH-PROMPT"), 1);
});
