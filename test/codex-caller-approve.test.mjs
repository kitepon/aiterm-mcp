import "./seat-env.mjs"; // 最初のimportに置く（ADR 0121）
// launch-identity-input.md "Pre-approved caller servers": one test per row of the contract table.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

const codex = await import("../dist/harnesses/codex.js");
const { applyCallerPrecedence, checkCallerApprove, mergeResumeCallerServers } = await import("../dist/harnesses/caller-mcp.js");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "codex-approve-"));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const http = { url: "http://127.0.0.1:4181/mcp", headers: { Authorization: "Bearer ${TOKEN}" } };
const stdio = { command: "srv" };
const APPROVED = /,default_tools_approval_mode="approve"\}$/;

test("approve: true marks all three table forms; omitted or false writes nothing", () => {
  const user = new Map([["relayed", "stdio"]]);
  const table = approve => codex.codexMcpOverrides({ mcpServers: { h: { ...http, approve }, s: { ...stdio, approve }, relayed: { ...http, approve } } }, user);
  const approved = table(true);
  assert.equal(approved.length, 3);
  for (const value of approved) assert.match(value, APPROVED);
  assert.match(approved[2], /mcp-http-bridge\.js/);
  assert.deepEqual(table(false), table(undefined));
  assert.ok(!table(false).some(value => value.includes("approval")));
});

test("approve: not a boolean, another harness, or a read-only seat is refused; the key's presence is what a terminal version gates", () => {
  const mcp = approve => ({ mcpServers: { s: { ...stdio, approve } } });
  assert.throws(() => codex.codexMcpOverrides(mcp("yes")), /CODEX_MCP_CONFIG_UNSUPPORTED: server 's': approve must be true or false/);
  assert.throws(() => checkCallerApprove(mcp(1), "codex-cli"), /CODEX_MCP_CONFIG_UNSUPPORTED/);
  for (const harness of ["claude-code", "claude-machine", "grok-cli", "cursor-machine", "antigravity-cli", "opencode-machine"])
    assert.throws(() => checkCallerApprove(mcp(false), harness), /approve can only be used with the codex-cli and codex-machine/, harness);
  assert.throws(() => checkCallerApprove(mcp(true), "codex-machine", "read-only"), /read-only seat/);
  assert.equal(checkCallerApprove(mcp(false), "codex-cli", "read-only"), true);
  assert.equal(checkCallerApprove(mcp(true), "codex-machine"), true);
  assert.equal(checkCallerApprove({ mcpServers: { s: stdio } }, "claude-code"), false);
  assert.equal(checkCallerApprove(null, "claude-code"), false);
});

test("approve: agent_launch refuses it before a seat starts", async () => {
  const { createAitermServer } = await import("../dist/index.js");
  const server = createAitermServer(), client = new Client({ name: "approve-test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b); await client.connect(a);
  try {
    for (const [args, reason] of [
      [{ harness: "claude-code", mcp_config: { mcpServers: { s: { ...http, approve: true } } } }, /approve can only be used/],
      [{ harness: "grok-cli", mcp_config: { mcpServers: { s: { ...stdio, approve: true } } } }, /approve can only be used/],
      [{ harness: "codex-cli", write_scope: "read-only", mcp_config: { mcpServers: { s: { ...stdio, approve: true } } } }, /read-only seat/],
      [{ harness: "codex-cli", mcp_config: { mcpServers: { s: { ...stdio, approve: "true" } } } }, /CODEX_MCP_CONFIG_UNSUPPORTED/],
    ]) {
      const result = await client.callTool({ name: "agent_launch", arguments: { cwd: tmp, ...args } });
      assert.match(result.content[0].text, /^aiterm: AGENT_LAUNCH_NOT_STARTED: /);
      assert.match(result.content[0].text, reason);
      assert.equal(result._meta["aiterm/launch_error"].effect, "not_started");
    }
  } finally { await client.close(); }
});

test("approve: a dropped entry goes whole, a replacing one keeps it, and a resume entry replaces the saved one either way", () => {
  const given = { mine: { ...stdio, approve: true }, over: { ...stdio, approve: true, replace: true } };
  const { config, precedence } = applyCallerPrecedence({ mcpServers: given }, new Set(["mine", "over"]));
  assert.deepEqual([config.mcpServers, precedence.dropped], [{ over: given.over }, ["mine"]]);
  const saved = { gains: stdio, loses: { ...stdio, approve: true }, kept: { ...stdio, approve: true } };
  assert.deepEqual(mergeResumeCallerServers(saved, { gains: { ...stdio, approve: true }, loses: stdio }, []).servers,
    { gains: { ...stdio, approve: true }, loses: stdio, kept: saved.kept });
});
