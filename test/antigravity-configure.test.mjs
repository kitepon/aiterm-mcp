import "./seat-env.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { configurationRequestDigest } from "../dist/configure-request.js";
import { readAgentResumeTemplate } from "../dist/agent-lifecycle.js";
import { closeSession } from "../dist/core.js";
import { loadAgentMetadata } from "../dist/agent-metadata-reader.js";

test("Tracked Antigravity ACP configure binds native settings, excludes stale input and does not replay", {
  skip: process.platform === "win32" || spawnSync("tmux", ["-V"]).status !== 0,
}, async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "agy-configure-"));
  const fake = path.join(cwd, "agy");
  const record = path.join(cwd, "requests.jsonl");
  fs.writeFileSync(fake, `#!${process.execPath}
const fs = require("node:fs");
const readline = require("node:readline");
const values = { model: "old-model", thought_level: "low" };
const configOptions = () => Object.entries(values).map(([id, currentValue]) => ({ id, currentValue }));
readline.createInterface({ input: process.stdin }).on("line", raw => {
  const { id, method, params } = JSON.parse(raw);
  let result = {};
  if (method === "initialize") result = { protocolVersion: 1, authMethods: [{ id: "oauth-personal" }] };
  if (method === "session/new") result = { sessionId: "f1d44ca9-a41b-47c1-b7eb-99ca95f7f2d7", configOptions: configOptions() };
  if (method === "session/set_config_option") {
    fs.appendFileSync(${JSON.stringify(record)}, JSON.stringify(params) + "\\n");
    if (params.value !== "unconfirmed") values[params.configId] = params.value;
    if (params.configId === "model" && params.value === "fixed-effort-model") values.thought_level = "low";
    result = { configOptions: configOptions() };
  }
  if (id !== undefined) console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
});
`, { mode: 0o755 });
  const client = new Client({ name: "agy-configure-test", version: "1" });
  const session = `agy-config-${randomUUID().slice(0, 8)}`;
  const apply = (request, settings) => client.callTool({ name: "agent_configure", arguments: { session_id: session, request, ...settings } });
  const received = () => fs.existsSync(record) ? fs.readFileSync(record, "utf8").trim().split("\n").map(JSON.parse) : [];
  try {
    await client.connect(new StdioClientTransport({
      command: process.execPath, args: [path.resolve("dist/index.js")],
      env: { ...process.env, ANTIGRAVITY_BIN: fake }, stderr: "pipe",
    }));
    const launched = await client.callTool({
      name: "agent_launch", arguments: { harness: "antigravity-machine", session_name: session, cwd },
    });
    assert.ok(!launched.isError, JSON.stringify(launched));
    const { launch_id, vendor_session_id } = loadAgentMetadata(session);
    const settings = { model: "new-model", reasoning_effort: "medium" };
    const request = { id: randomUUID(), launch_id, digest: configurationRequestDigest(settings) };
    const stale = await apply({ ...request, id: randomUUID(), launch_id: "f".repeat(32) }, settings);
    assert.equal(stale.structuredContent.outcome, "not_applied");
    assert.equal(stale.structuredContent.later_effect, "excluded");
    assert.deepEqual(received(), []);
    const result = await apply(request, settings);
    assert.equal(result.structuredContent.outcome, "applied", JSON.stringify(result));
    assert.deepEqual(received(), [
      { sessionId: vendor_session_id, configId: "model", value: "new-model" },
      { sessionId: vendor_session_id, configId: "thought_level", value: "medium" },
    ]);
    assert.equal(loadAgentMetadata(session).model, "new-model");
    const modelOnly = { model: "fixed-effort-model" };
    const modelRequest = { id: randomUUID(), launch_id, digest: configurationRequestDigest(modelOnly) };
    assert.equal((await apply(modelRequest, modelOnly)).structuredContent.outcome, "applied");
    const template = readAgentResumeTemplate(loadAgentMetadata(session));
    assert.deepEqual([template.state, template.model, template.reasoning_effort], ["confirmed", "fixed-effort-model", "low"]);
    const failedSettings = { model: "unconfirmed", reasoning_effort: "high" };
    const failedRequest = { id: randomUUID(), launch_id, digest: configurationRequestDigest(failedSettings) };
    const uncertain = await apply(failedRequest, failedSettings);
    assert.equal(uncertain.structuredContent.outcome, "outcome_unknown");
    assert.equal(received().length, 4);
    const duplicate = await apply(failedRequest, failedSettings);
    assert.equal(duplicate.structuredContent.outcome, "outcome_unknown");
    assert.equal(received().length, 4);
  } finally {
    await client.close();
    closeSession(session, true);
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});
