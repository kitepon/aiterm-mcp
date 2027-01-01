// pty_list with wait_ms on a screen seat, and what each harness's seat has watched (docs/architecture/seat-changes.md "Proof").
import "./seat-env.mjs"; // 最初のimportに置く（ADR 0121）
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import os from "node:os";
import { WIN_NS, __testSetPsmuxRegistry } from "../dist/tmux-runtime.js";
import { agentsDir, writeAgentMetadata } from "../dist/agent-shared.js";
import { claudeSessionTranscriptPath, createClaudeAgentMetadata } from "../dist/harnesses/claude.js";

const skip = process.platform === "win32" || spawnSync("tmux", ["-V"]).status !== 0 ? "POSIX stand-in and tmux" : false;
const root = fs.mkdtempSync(path.join(os.tmpdir(), "pws-"));
Object.assign(process.env, { TMPDIR: root, XDG_RUNTIME_DIR: root, HOME: root, CLAUDE_BIN: path.join(root, "claude-screen.sh") });
// A Claude screen stand-in: a line with "ready" draws the ready composer, any other line a busy footer.
const draw = path.join(root, "claude.mjs");
fs.writeFileSync(draw, `import readline from "node:readline"; import { spawn } from "node:child_process";
const show = text => process.stdout.write("\\x1b[2J\\x1b[H" + text + "\\n");
const composer = footer => "────────────\\n❯ \\n────────────\\n  " + footer;
show(composer("? for shortcuts"));
readline.createInterface({ input: process.stdin }).on("line", line => { if (line.includes("WORK")) spawn("bash", ["-c", "sleep 20; pwd > claude-abc123-cwd"], { stdio: "ignore" }); show(line.includes("ready") ? "✻ Worked for 1s\\n" + composer("? for shortcuts") : "✻ Working… (esc to interrupt)\\n" + composer("esc to interrupt")); });
`);
fs.writeFileSync(process.env.CLAUDE_BIN, `#!/bin/sh
if [ "$1" = auth ] && [ "$2" = status ]; then printf '%s\\n' '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty"}'; exit 0; fi
exec '${process.execPath}' '${draw}' "$0" "$@"
`, { mode: 0o700 });

const core = await import("../dist/core.js");
const { createAitermServer } = await import("../dist/index.js");
core.__testSetAgentTuiReadyStableSamples(1);
after(() => { try { core.killAll(); } catch { /* nothing left */ } fs.rmSync(root, { recursive: true, force: true }); });

test("screen seat: appear, a dispatched turn's start and end, a self-started turn, close", { skip, timeout: 90_000 }, async t => {
  const server = createAitermServer(), client = new Client({ name: "pty-list-wait-screen", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b); await client.connect(a);
  t.after(() => client.close());
  const held = new Map();
  let cursor, sid;
  const call = async wait_ms => {
    const result = await client.callTool({ name: "pty_list", arguments: { include: ["turn", "own_work"], wait_ms, ...(cursor ? { cursor } : {}) } });
    assert.ok(!result.isError, JSON.stringify(result.content));
    const answer = result.structuredContent;
    cursor = answer.cursor;
    if (answer.full) held.clear();
    for (const row of answer.sessions) held.set(row.session_id, row);
    for (const name of answer.gone) held.delete(name);
  };
  const until = async (holds, what, within = 5000) => {
    const started = performance.now();
    while (!holds()) {
      const left = within - (performance.now() - started);
      assert.ok(left > 0, `${what} did not arrive within ${within} ms: ${JSON.stringify(held.get(sid)?.turn)}`);
      await call(Math.ceil(left));
    }
  };
  await call(0);
  [sid] = await core.openAgent("claude", { agent_done: true });
  t.after(() => { try { core.closeSession(sid); } catch { /* closed */ } });
  await until(() => held.has(sid), "the launched seat");
  await until(() => held.get(sid).turn?.state === "idle", "idle", 15_000);
  const meta = JSON.parse(fs.readFileSync(path.join(agentsDir(), `${sid}.${held.get(sid).launch_id}.agent.json`), "utf8"));
  const transcript = claudeSessionTranscriptPath(meta);
  // Typed past Aiterm, as a turn the seat starts by itself: only the screen and the conversation show it.
  const type = line => core.send(sid, line, { enter: true, force: true, mark: false, rtk: false, preserveAgentOperation: true });
  const record = () => { fs.mkdirSync(path.dirname(transcript), { recursive: true }); fs.appendFileSync(transcript, "{}\n"); };
  const stop = () => assert.equal(spawnSync(process.execPath, [path.join(process.cwd(), "dist", "claude-stop-hook.js")], {
    input: JSON.stringify({ session_id: meta.vendor_session_id, hook_event_name: "Stop", stop_hook_active: false, last_assistant_message: "answer" }),
    env: { ...process.env, AITERM_AGENT_KIND: "claude", AITERM_SESSION_ID: sid, AITERM_AGENT_LAUNCH_ID: meta.launch_id },
  }).status, 0);

  type("go"); record();
  await until(() => held.get(sid).turn?.state === "running", "the self-started turn");
  type("ready"); record(); stop();
  await until(() => held.get(sid).turn?.state === "idle", "its end", 8000);

  await core.sendAgentMessage(sid, "INPUT_S", { raw: true });
  await until(() => held.get(sid).turn?.state === "running", "the turn of a typed input");
  type("ready"); stop();
  await until(() => held.get(sid).turn?.state === "idle", "the end of that turn", 8000);

  await core.sendAgentMessage(sid, "ready WORK", { raw: true });
  await until(() => held.get(sid).own_work?.processes >= 1, "the seat's own work", 10_000);

  core.closeSession(sid);
  await until(() => !held.has(sid), "the closed seat");
});

test("a new conversation is looked for where the harness makes it; a machine seat has its host's state", () => {
  const meta = createClaudeAgentMetadata("files_seat", root, "none", null, null,
    { agentRole: "subagent", parentSessionId: "host-root", delegationDepth: 1, lineage: "host-root>x", delegationAllowed: true }, null, null);
  const at = (kind, more) => { writeAgentMetadata({ ...meta, kind, ...more }); return core.seatFiles("files_seat"); };
  const now = new Date(), two = n => String(n).padStart(2, "0");
  const codex = at("codex", { codex_home: "/h/.codex", hook_route: "shared_codex_home", completion_route: "codex_transcript" });
  assert.equal(codex.folder(), path.join("/h/.codex", "sessions", String(now.getFullYear()), two(now.getMonth() + 1), two(now.getDate())));
  assert.equal(codex.polled, true);
  // Where psmux keeps its registry, the seat's files there are watched: its server ending takes them away.
  process.env.PSMUX_DATA_DIR = path.join(root, "psmux");
  __testSetPsmuxRegistry(true);
  try { assert.ok(at("codex", { codex_home: "/h/.codex", hook_route: "shared_codex_home", completion_route: "codex_transcript" }).state.includes(path.join(root, "psmux", `${WIN_NS}__files_seat.port`))); }
  finally { __testSetPsmuxRegistry(null); delete process.env.PSMUX_DATA_DIR; }
  assert.match(at("cursor", { cursor_home: "/h/.cursor", hook_route: "shared_cursor_home", completion_route: "cursor_transcript" }).folder(), /agent-transcripts$/);
});
