import "./seat-env.mjs";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aiterm-b10c3-")));
delete process.env.AITERM_STATE_DIR;
process.env.TMPDIR = root;
process.env.XDG_RUNTIME_DIR = root;
process.env.HOME = root;

const core = await import("../dist/core.js");
const { agentEventPath, writeAgentMetadata } = await import("../dist/agent-shared.js");
const { agentManagedClaudeSettingsPath, agentClaudeResultPath } = await import("../dist/harnesses/claude.js");
const sessions = [];
after(() => {
  for (const name of sessions) { try { core.closeSession(name); } catch {} }
  fs.rmSync(root, { recursive: true, force: true });
});
const posixPty = { skip: process.platform === "win32" || spawnSync("tmux", ["-V"]).status !== 0 ? "POSIX tmux fixture" : false };
const connect = async () => {
  const client = new Client({ name: "b10c3-test", version: "1" });
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: [path.resolve("dist/index.js")],
    env: { ...process.env, TMPDIR: root, XDG_RUNTIME_DIR: root, HOME: root }, stderr: "pipe",
  }));
  return client;
};

test("agent_wait include_answer: done carries the answer, non-done omits it, an unreadable answer keeps the done receipt", posixPty, async () => {
  const [session] = core.openSession(null, "bash", []);
  sessions.push(session);
  const launchId = "0123456789abcdef0123456789abcdef", vendor = "11111111-1111-4111-8111-111111111111";
  const eventFile = agentEventPath(session, launchId), resultFile = agentClaudeResultPath(session, launchId);
  fs.mkdirSync(path.dirname(eventFile), { recursive: true });
  fs.writeFileSync(eventFile, "");
  writeAgentMetadata({
    schema: "aiterm.agent-metadata.v1", kind: "claude", aiterm_session: session, launch_id: launchId,
    hook_route: "shared_claude_settings", claude_settings: agentManagedClaudeSettingsPath(session, launchId), result_file: resultFile,
    vendor_session_id: vendor, agent_role: "subagent", parent_session_id: "host-root", delegation_depth: 1,
    lineage: "host-root>claude:" + session, delegation_allowed: true, cwd: root, event_file: eventFile,
    created_at: new Date().toISOString(), initial_prompt: "none",
  });
  const finish = (text, writeResult) => {
    const digest = createHash("sha256").update(text, "utf8").digest("hex");
    if (writeResult) fs.writeFileSync(resultFile, JSON.stringify({ schema: "aiterm.claude-turn-result.v2", operation_id: null,
      vendor_session_id: vendor, result_digest: digest, result_bytes: Buffer.byteLength(text, "utf8"), text }) + "\n", { mode: 0o600 });
    fs.appendFileSync(eventFile, JSON.stringify({ type: "agent_done", vendor: "claude", aiterm_session: session, launch_id: launchId,
      vendor_session_id: vendor, turn_id: null, operation_id: null, reason: "Stop", done_status: "turn_done",
      result_digest: digest, result_bytes: Buffer.byteLength(text, "utf8"), at: new Date().toISOString() }) + "\n");
  };
  const wait = (client, extra) => client.callTool({ name: "agent_wait", arguments: { session_id: session, cursor: 0, expected_launch_id: launchId, wait_ms: 0, ...extra } });
  const client = await connect();
  try {
    const running = await wait(client, { include_answer: true });
    assert.equal(running.structuredContent.outcome, "running");
    assert.equal("answer" in running.structuredContent, false, "non-done never reads or carries an answer");

    // The transcript read fails (no result file): the done receipt stays, answer null + answer_error.
    finish("lost", false);
    const failed = await wait(client, { include_answer: true });
    assert.ok(!failed.isError, JSON.stringify(failed));
    assert.equal(failed.structuredContent.outcome, "done");
    assert.equal(failed.structuredContent.answer, null);
    assert.equal(typeof failed.structuredContent.answer_error, "string");

    finish("最後の回答", true);
    const done = await wait(client, { include_answer: true });
    assert.equal(done.structuredContent.outcome, "done");
    assert.equal(done.structuredContent.answer, "最後の回答");
    assert.match(done.content[0].text, /最後の回答/);

    const plain = await wait(client, {});
    assert.equal(plain.structuredContent.outcome, "done");
    assert.equal("answer" in plain.structuredContent, false, "include_answer omitted: output unchanged");
    assert.equal("answer_error" in plain.structuredContent, false);
  } finally { await client.close(); }
});

test("tools/list: agent_launch keeps the full remote/terminal schema, the other tools carry a compact reference", async () => {
  const client = await connect();
  try {
    const { tools } = await client.listTools();
    const byName = Object.fromEntries(tools.map(t => [t.name, t]));
    const size = value => JSON.stringify(value).length;
    assert.ok(Object.keys(byName.agent_launch.inputSchema.properties.remote.properties ?? {}).includes("host"));
    assert.ok(Object.keys(byName.agent_launch.inputSchema.properties.terminal.properties ?? {}).includes("ref"));
    const compactRemote = tools.filter(t => t.name !== "agent_launch" && t.name !== "ensure_forward" && t.inputSchema.properties?.remote);
    assert.ok(compactRemote.length >= 18, "remote-aware tools: " + compactRemote.length);
    for (const t of compactRemote) {
      assert.equal(t.inputSchema.properties.remote.properties, undefined, t.name);
      assert.ok(size(t.inputSchema.properties.remote) < 300, t.name);
    }
    for (const name of ["claude_agent", "codex_agent", "grok_agent"]) {
      assert.equal(byName[name].inputSchema.properties.terminal.properties, undefined, name);
      assert.ok(size(byName[name].inputSchema.properties.terminal) < 300, name);
    }
    assert.ok(size(byName.agent_launch.inputSchema.properties.remote) > 1000);
    // The full schemas repeated on 18+ remote tools and 3 legacy tools measured 153,504 -> 116,932 bytes (-36.6 KB) on the whole tools/list.
    const saved = compactRemote.length * (size(byName.agent_launch.inputSchema.properties.remote) - 200)
      + 3 * (size(byName.agent_launch.inputSchema.properties.terminal) - 200);
    assert.ok(saved > 30_000, "saved ~" + saved + " of " + size(tools));
  } finally { await client.close(); }
});

test("compacted tools still refuse an invalid remote/terminal on the server", async () => {
  const client = await connect();
  try {
    const refused = async (name, args) => {
      const out = await client.callTool({ name, arguments: args }).catch(e => ({ isError: true, content: [{ text: String(e) }] }));
      assert.equal(out.isError, true, name + " " + JSON.stringify(args) + " " + JSON.stringify(out));
    };
    for (const remote of [{}, { host: "example.com", bogus: 1 }, { host: "example.com", ssh_options: ["ProxyCommand=sh"] }, { host: "-oProxyCommand=x" }]) {
      await refused("pty_list", { remote });
      await refused("agent_wait", { session_id: "s1", remote });
      await refused("agent_stop", { session_id: "s1", remote });
    }
    for (const name of ["claude_agent", "codex_agent", "grok_agent"]) {
      await refused(name, { cwd: root, terminal: { ref: "not-a-uuid" } });
      await refused(name, { cwd: root, terminal: { bogus: 1 } });
    }
  } finally { await client.close(); }
});
