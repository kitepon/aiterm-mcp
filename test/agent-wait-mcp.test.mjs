import "./seat-env.mjs";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aiterm-agent-wait-")));
delete process.env.AITERM_STATE_DIR;
process.env.TMPDIR = root;
process.env.XDG_RUNTIME_DIR = root;
process.env.HOME = root;

const core = await import("../dist/core.js");
const { agentMetadataPath, agentEventPath, writeAgentMetadata } = await import("../dist/agent-shared.js");
const { agentManagedClaudeSettingsPath, agentClaudeResultPath } = await import("../dist/harnesses/claude.js");
const sessions = [];

after(() => {
  for (const name of sessions) { try { core.closeSession(name); } catch {} }
  fs.rmSync(root, { recursive: true, force: true });
});

const posixPty = { skip: process.platform === "win32" || spawnSync("tmux", ["-V"]).status !== 0 ? "POSIX tmux fixture" : false };

test("agent_wait MCP tool returns normalized aiterm.agent-wait-result.v1 over stdio (running, timeout, done, stale generation, validation)", posixPty, async () => {
  const [session] = core.openSession(null, "bash", []);
  sessions.push(session);
  const launchId = "0123456789abcdef0123456789abcdef";
  const eventFile = agentEventPath(session, launchId);
  fs.mkdirSync(path.dirname(eventFile), { recursive: true });
  fs.writeFileSync(eventFile, "");
  writeAgentMetadata({
    schema: "aiterm.agent-metadata.v1",
    kind: "claude",
    aiterm_session: session,
    launch_id: launchId,
    hook_route: "shared_claude_settings",
    claude_settings: agentManagedClaudeSettingsPath(session, launchId),
    result_file: agentClaudeResultPath(session, launchId),
    vendor_session_id: "11111111-1111-4111-8111-111111111111",
    agent_role: "subagent",
    parent_session_id: "host-root",
    delegation_depth: 1,
    lineage: `host-root>claude:${session}`,
    delegation_allowed: true,
    cwd: root,
    event_file: eventFile,
    created_at: new Date().toISOString(),
    initial_prompt: "none",
  });

  const client = new Client({ name: "agent-wait-test", version: "1" });
  try {
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: [path.resolve("dist/index.js")],
      env: { ...process.env, TMPDIR: root, XDG_RUNTIME_DIR: root, HOME: root },
      stderr: "pipe",
    }));

    // wait_ms: 0 -> immediate running
    const running = await client.callTool({
      name: "agent_wait",
      arguments: { session_id: session, cursor: 0, expected_launch_id: launchId, wait_ms: 0 },
    });
    assert.ok(!running.isError, JSON.stringify(running));
    assert.equal(running.structuredContent.schema, "aiterm.agent-wait-result.v1");
    assert.equal(running.structuredContent.outcome, "running");
    assert.equal(running.structuredContent.session_id, session);
    assert.equal(running.structuredContent.launch_id, launchId);

    // wait_ms: 200 -> timeout
    const timedOut = await client.callTool({
      name: "agent_wait",
      arguments: { session_id: session, cursor: 0, expected_launch_id: launchId, wait_ms: 200 },
    });
    assert.ok(!timedOut.isError, JSON.stringify(timedOut));
    assert.equal(timedOut.structuredContent.outcome, "timeout");

    // Stale expected_launch_id -> error
    const stale = await client.callTool({
      name: "agent_wait",
      arguments: { session_id: session, cursor: 0, expected_launch_id: "fedcba9876543210fedcba9876543210", wait_ms: 0 },
    });
    assert.equal(stale.isError, true);
    assert.match(stale.content[0].text, /EXECUTION_STALE_GENERATION/);

    // Invalid argument combinations -> AGENT_WAIT_INVALID
    const badCombo = await client.callTool({
      name: "agent_wait",
      arguments: {
        session_id: session,
        operation_id: "sha256:" + "a".repeat(64),
        input_ref: "0123456789abcdef",
        wait_ms: 0,
      },
    });
    assert.equal(badCombo.isError, true);
    assert.match(badCombo.content[0].text, /AGENT_WAIT_INVALID/);

    const badInputId = await client.callTool({
      name: "agent_wait",
      arguments: { session_id: session, input_id: "0123456789abcdef0123456789abcdef", wait_ms: 0 },
    });
    assert.equal(badInputId.isError, true);
    assert.match(badInputId.content[0].text, /AGENT_WAIT_INVALID/);

    // Append a done event while agent_wait is waiting -> outcome: "done"
    const donePromise = client.callTool({
      name: "agent_wait",
      arguments: { session_id: session, cursor: 0, expected_launch_id: launchId, wait_ms: 5000 },
    });
    await new Promise(resolve => setTimeout(resolve, 150));
    const doneAt = new Date().toISOString();
    fs.appendFileSync(eventFile, JSON.stringify({
      type: "agent_done",
      vendor: "claude",
      aiterm_session: session,
      launch_id: launchId,
      vendor_session_id: "11111111-1111-4111-8111-111111111111",
      turn_id: "turn-1",
      operation_id: null,
      reason: "stop_hook",
      done_status: "turn_done",
      result_digest: "a".repeat(64),
      result_bytes: 12,
      at: doneAt,
    }) + "\n");
    const done = await donePromise;
    assert.ok(!done.isError, JSON.stringify(done));
    assert.equal(done.structuredContent.schema, "aiterm.agent-wait-result.v1");
    assert.equal(done.structuredContent.outcome, "done");
    assert.equal(done.structuredContent.turn_id, "turn-1");
    assert.equal(done.structuredContent.at, doneAt);
    assert.equal(fs.existsSync(agentMetadataPath(session, launchId)), true);
  } finally {
    await client.close();
  }
});
