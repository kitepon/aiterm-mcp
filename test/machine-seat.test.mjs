import "./seat-env.mjs"; // 最初のimportに置く（ADR 0121）
import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { agentAcpMachineFilePath } from "../dist/acp-machine-stream.js";
import { agentEventPath, agentMetadataPath } from "../dist/agent-shared.js";
import {
  MACHINE_SEAT_DRIVERS,
  isMachineSeat,
  isMachineSeatArtifact,
  machineSeatDriver,
} from "../dist/machine-seat.js";
import { agentClaudeMachineFilePath } from "../dist/harnesses/claude-machine.js";
import { agentCodexMachineFilePath } from "../dist/harnesses/codex-machine.js";

test("machineSeatDriver resolves claude-machine, codex-machine, cursor-machine, grok-machine, antigravity-machine, and opencode-machine and returns null for TUI seats", () => {
  assert.equal(MACHINE_SEAT_DRIVERS.length, 6);
  assert.equal(machineSeatDriver({ kind: "opencode" }).harness, "opencode-machine");

  const claude = machineSeatDriver({ kind: "claude", claude_harness: "claude-machine" });
  assert.ok(claude);
  assert.equal(claude.harness, "claude-machine");
  assert.equal(claude.vendor, "claude");
  assert.equal(isMachineSeat({ kind: "claude", claude_harness: "claude-machine" }), true);

  const codex = machineSeatDriver({ kind: "codex", codex_harness: "codex-machine" });
  assert.ok(codex);
  assert.equal(codex.harness, "codex-machine");
  assert.equal(codex.vendor, "codex");
  assert.equal(isMachineSeat({ kind: "codex", codex_harness: "codex-machine" }), true);

  const cursor = machineSeatDriver({ kind: "cursor", cursor_harness: "cursor-machine" });
  assert.ok(cursor);
  assert.equal(cursor.harness, "cursor-machine");
  assert.equal(cursor.vendor, "cursor");
  assert.equal(isMachineSeat({ kind: "cursor", cursor_harness: "cursor-machine" }), true);

  const grok = machineSeatDriver({ kind: "grok", grok_harness: "grok-machine" });
  assert.ok(grok);
  assert.equal(grok.harness, "grok-machine");
  assert.equal(grok.vendor, "grok");
  assert.equal(isMachineSeat({ kind: "grok", grok_harness: "grok-machine" }), true);

  const antigravity = machineSeatDriver({ kind: "antigravity", antigravity_harness: "antigravity-machine" });
  assert.ok(antigravity);
  assert.equal(antigravity.harness, "antigravity-machine");
  assert.equal(antigravity.vendor, "antigravity");
  assert.equal(isMachineSeat({ kind: "antigravity", antigravity_harness: "antigravity-machine" }), true);

  // TUI seats and null/undefined metadata return null.
  assert.equal(machineSeatDriver(null), null);
  assert.equal(machineSeatDriver(undefined), null);
  assert.equal(machineSeatDriver({ kind: "claude" }), null);
  assert.equal(machineSeatDriver({ kind: "claude", claude_harness: "claude-code" }), null);
  assert.equal(machineSeatDriver({ kind: "codex" }), null);
  assert.equal(machineSeatDriver({ kind: "codex", codex_harness: "codex-cli" }), null);
  assert.equal(machineSeatDriver({ kind: "cursor" }), null);
  assert.equal(machineSeatDriver({ kind: "grok" }), null);
  assert.equal(isMachineSeat({ kind: "codex" }), false);
});

test("isMachineSeatArtifact recognizes all machine-seat artifact suffixes", () => {
  for (const name of [
    "seat.launch1.claude-stream.jsonl",
    "seat.launch1.claude-input.jsonl",
    "seat.launch1.claude-machine-state.json",
    "seat.launch1.claude-machine-end.json",
    "seat.launch1.codex-stream.jsonl",
    "seat.launch1.codex-input.jsonl",
    "seat.launch1.codex-machine-state.json",
    "seat.launch1.codex-machine-state.json.first-prompt",
  ]) {
    assert.equal(isMachineSeatArtifact(name), true, `expected artifact: ${name}`);
  }
  for (const name of [
    "seat.meta.json",
    "seat.launch1.events.jsonl",
    "seat.launch1.result.json",
  ]) {
    assert.equal(isMachineSeatArtifact(name), false, `expected non-artifact: ${name}`);
  }
});

test("machineSeatDriver.interrupt writes the vendor-specific interrupt line", () => {
  const prevRuntime = process.env.AITERM_RUNTIME_DIR;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "aiterm-machine-seat-test-"));
  process.env.AITERM_RUNTIME_DIR = tmpDir;
  try {
    const claude = machineSeatDriver({ kind: "claude", claude_harness: "claude-machine" });
    const codex = machineSeatDriver({ kind: "codex", codex_harness: "codex-machine" });
    assert.ok(claude && codex);

    const claudeLaunchId = "0123456789abcdef0123456789abcdef";
    const claudeSeat = { aiterm_session: "ms-claude", launch_id: claudeLaunchId };
    claude.interrupt(claudeSeat);
    const claudeParsed = JSON.parse(fs.readFileSync(agentClaudeMachineFilePath("ms-claude", claudeLaunchId, "input"), "utf8").trim());
    assert.equal(claudeParsed.type, "control_request");
    assert.deepEqual(claudeParsed.request, { subtype: "interrupt" });
    assert.equal(typeof claudeParsed.request_id, "string");

    const codexLaunchId = "fedcba9876543210fedcba9876543210";
    const codexSeat = { aiterm_session: "ms-codex", launch_id: codexLaunchId };
    codex.interrupt(codexSeat);
    const codexParsed = JSON.parse(fs.readFileSync(agentCodexMachineFilePath("ms-codex", codexLaunchId, "input"), "utf8").trim());
    assert.equal(codexParsed.type, "control");
    assert.deepEqual(codexParsed.request, { subtype: "interrupt" });
    assert.equal(typeof codexParsed.request_id, "string");
  } finally {
    if (prevRuntime === undefined) delete process.env.AITERM_RUNTIME_DIR;
    else process.env.AITERM_RUNTIME_DIR = prevRuntime;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("public streams bind answers and replay identity to the launch that owns them", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aiterm-stream-launch-"));
  const oldRuntime = process.env.AITERM_RUNTIME_DIR;
  process.env.AITERM_RUNTIME_DIR = root;
  const client = new Client({ name: "stream-launch-test", version: "1" });
  try {
    const session_id = "stream-launch";
    const old = "a".repeat(32);
    const current = "b".repeat(32);
    const request_id = "same-request";
    const metaFile = agentMetadataPath(session_id, current);
    const oldInput = agentClaudeMachineFilePath(session_id, old, "input");
    const newInput = agentCodexMachineFilePath(session_id, current, "input");
    const oldLine = JSON.stringify({ type: "control_request", request_id, request: {
      subtype: "can_use_tool", tool_name: "AskUserQuestion",
    } });
    const codexMethod = "item/tool/requestUserInput";
    const codexLine = JSON.stringify({ id: request_id, method: codexMethod });
    const acpMethod = "session/request_permission";
    const acpLine = JSON.stringify({ jsonrpc: "2.0", id: request_id, method: acpMethod });
    fs.mkdirSync(path.dirname(metaFile), { recursive: true });
    fs.writeFileSync(agentMetadataPath(session_id, old), JSON.stringify({
      kind: "claude", aiterm_session: session_id, launch_id: old, claude_harness: "claude-machine",
    }));
    fs.writeFileSync(agentClaudeMachineFilePath(session_id, old, "stream"), oldLine + "\n");
    const pendingAt = line => ({ request_id, stream_offset: 0, stream_end: Buffer.byteLength(line + "\n") });
    const claudePending = { ...pendingAt(oldLine), subtype: "can_use_tool", tool_name: "AskUserQuestion" };
    fs.writeFileSync(agentClaudeMachineFilePath(session_id, old, "state"), JSON.stringify({
      schema: "aiterm.claude-machine-state.v1", state: "blocked", reason: "unknown_dialog", pending: [claudePending],
    }));
    fs.writeFileSync(metaFile, JSON.stringify({
      kind: "codex", aiterm_session: session_id, launch_id: current, codex_harness: "codex-machine",
      event_file: agentEventPath(session_id, current), hook_route: "shared_codex_home",
      completion_route: "codex_transcript", codex_home: root,
      agent_role: "subagent", parent_session_id: "host-root", delegation_depth: 1,
      lineage: "host-root>codex:stream-launch", delegation_allowed: true,
    }));
    fs.writeFileSync(path.join(path.dirname(metaFile), session_id + ".active-launch.json"), JSON.stringify({
      schema: "aiterm.agent-generation.v1", launch_id: current, previous_launch_id: old,
    }));
    fs.writeFileSync(agentCodexMachineFilePath(session_id, current, "stream"), codexLine + "\n");
    fs.writeFileSync(agentCodexMachineFilePath(session_id, current, "state"), JSON.stringify({
      schema: "aiterm.codex-machine-state.v1", state: "blocked", reason: "unknown_dialog", input_bytes_consumed: 4096,
      pending: [{ ...pendingAt(codexLine), method: codexMethod }],
    }));
    const acpSession = "stream-permission";
    const acpLaunch = "c".repeat(32);
    fs.writeFileSync(agentMetadataPath(acpSession, acpLaunch), JSON.stringify({
      kind: "cursor", aiterm_session: acpSession, launch_id: acpLaunch, cursor_harness: "cursor-machine",
      event_file: agentEventPath(acpSession, acpLaunch), hook_route: "shared_cursor_home",
      completion_route: "cursor_transcript", cursor_home: root,
      agent_role: "subagent", parent_session_id: "host-root", delegation_depth: 1,
      lineage: "host-root>cursor:stream-permission", delegation_allowed: true,
    }));
    fs.writeFileSync(agentAcpMachineFilePath(acpSession, acpLaunch, "stream"), acpLine + "\n");
    fs.writeFileSync(agentAcpMachineFilePath(acpSession, acpLaunch, "state"), JSON.stringify({
      schema: "aiterm.acp-machine-state.v1", state: "blocked", reason: "tool_approval",
      pending: [{ ...pendingAt(acpLine), method: acpMethod }],
    }));
    await client.connect(new StdioClientTransport({
      command: process.execPath, args: [fileURLToPath(new URL("../dist/index.js", import.meta.url))],
      env: { ...process.env }, stderr: "pipe",
    }));
    const call = (name, args) => client.callTool({ name, arguments: { session_id, ...args } });
    const replayResult = await call("stream_read", { cursor: old + ":0" });
    assert.equal(replayResult.isError, undefined, JSON.stringify(replayResult));
    const replay = replayResult.structuredContent;
    assert.deepEqual(
      [replay.launch_id, replay.current_launch_id, replay.vendor, replay.harness, replay.lines],
      [old, current, "claude", "claude-machine", [oldLine]],
    );
    assert.deepEqual(replay.state.pending, [claudePending]);

    const acp = await call("stream_read", { session_id: acpSession });
    assert.equal(acp.isError, undefined, JSON.stringify(acp));
    assert.equal(acp.structuredContent.harness, "cursor-machine");
    assert.deepEqual(acp.structuredContent.lines, [acpLine]);
    assert.deepEqual(acp.structuredContent.state.pending, [
      { ...pendingAt(acpLine), subtype: acpMethod, tool_name: null },
    ]);

    const liveResult = await call("stream_read", {});
    assert.equal(liveResult.isError, undefined, JSON.stringify(liveResult));
    const live = liveResult.structuredContent;
    assert.deepEqual(live.lines, [codexLine]);
    assert.deepEqual(live.state.pending, [
      { ...pendingAt(codexLine), method: codexMethod, subtype: codexMethod, tool_name: null },
    ]);
    assert.deepEqual([live.launch_id, live.vendor, live.harness], [current, "codex", "codex-machine"]);
    // The public tool bounds its answer: a line over 10 MiB arrives shortened.
    fs.appendFileSync(agentCodexMachineFilePath(session_id, current, "stream"), JSON.stringify({ id: 9, big: "x".repeat(11 * 1024 * 1024) }) + "\n");
    const big = await call("stream_read", { cursor: live.cursor });
    assert.equal(big.isError, undefined, JSON.stringify(big.content));
    assert.deepEqual(big.structuredContent.lines, [JSON.stringify({ id: 9, big: `[aiterm: ${11 * 1024 * 1024} bytes omitted]` })]);
    const response = { type: "response", request_id, result: { decision: "decline" } };
    const stale = await call("stream_send", { expected_launch_id: old, lines: [response] });
    assert.equal(stale.isError, true);
    assert.deepEqual(stale._meta["aiterm/stream_error"], {
      schema: "aiterm.stream-error.v1", code: "STREAM_LAUNCH_MISMATCH", effect: "not_started",
      session_id, expected_launch_id: old, current_launch_id: current,
    });
    const wrong = await call("stream_send", {
      expected_launch_id: current, lines: [{ ...response, request_id: "different-request" }],
    });
    assert.equal(wrong.isError, true);
    assert.match(wrong.content[0].text, /STREAM_REQUEST_NOT_PENDING/);
    assert.equal(fs.existsSync(oldInput), false);
    assert.equal(fs.existsSync(newInput), false);
    for (const args of [{ expected_launch_id: current }, {}]) {
      const accepted = (await call("stream_send", { ...args, lines: [response] })).structuredContent;
      assert.deepEqual(
        [accepted.session_id, accepted.launch_id, accepted.items[0].request_id, accepted.consumed],
        [session_id, current, request_id, true],
      );
    }
    assert.deepEqual(fs.readFileSync(newInput, "utf8").trim().split("\n").map(JSON.parse), [response, response]);
  } finally {
    await client.close();
    if (oldRuntime === undefined) delete process.env.AITERM_RUNTIME_DIR;
    else process.env.AITERM_RUNTIME_DIR = oldRuntime;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
