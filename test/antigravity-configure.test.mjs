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
import { readAgentResumeTemplate, refreshAgentResumeRecipe } from "../dist/agent-lifecycle.js";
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
    // Real agy: a composite catalog id (<family>-<effort>) is accepted and read back as family-only model + thought_level.
    const composite = params.configId === "model" && /^(gemini-4-neon)-(high|medium|low)$/.exec(params.value);
    if (composite) { values.model = composite[1]; values.thought_level = composite[2]; }
    if (params.value === "gemini-4-skew-high") { values.model = "gemini-4-neon"; values.thought_level = "high"; } // family differs from the id
    if (params.value === "gemini-4-neon-xhigh") { values.model = "gemini-4-neon"; values.thought_level = "high"; } // effort differs from the id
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

    // Legacy composite ids: family-only readback confirms; the receipt keeps the requested id, meta.model holds the family.
    const readbackOf = async settings => {
      const body = { id: randomUUID(), launch_id, digest: configurationRequestDigest(settings) };
      return apply(body, settings);
    };
    // acp_readback is stored as the confirmed resume template (model = observed family, reasoning_effort = observed thought_level).
    const readback = () => { const t = readAgentResumeTemplate(loadAgentMetadata(session)); return { state: t.state, model: t.model, reasoning_effort: t.reasoning_effort }; };
    const same = await readbackOf({ model: "gemini-4-neon-high", reasoning_effort: "high" });
    assert.equal(same.structuredContent.outcome, "applied", JSON.stringify(same));
    assert.deepEqual(readback(), { state: "confirmed", model: "gemini-4-neon", reasoning_effort: "high" });
    assert.equal(same.structuredContent.result.model, "gemini-4-neon-high");
    assert.equal(loadAgentMetadata(session).model, "gemini-4-neon");
    assert.equal(refreshAgentResumeRecipe(loadAgentMetadata(session))?.model, "gemini-4-neon");
    const modelOnly2 = await readbackOf({ model: "gemini-4-neon-medium" });
    assert.equal(modelOnly2.structuredContent.outcome, "applied", JSON.stringify(modelOnly2));
    assert.deepEqual(readback(), { state: "confirmed", model: "gemini-4-neon", reasoning_effort: "medium" });
    assert.equal(loadAgentMetadata(session).model, "gemini-4-neon");
    assert.equal(refreshAgentResumeRecipe(loadAgentMetadata(session))?.model, "gemini-4-neon");
    const different = await readbackOf({ model: "gemini-4-neon-high", reasoning_effort: "low" });
    assert.equal(different.structuredContent.outcome, "applied", JSON.stringify(different));
    assert.deepEqual(readback(), { state: "confirmed", model: "gemini-4-neon", reasoning_effort: "low" });
    assert.equal(loadAgentMetadata(session).model, "gemini-4-neon");
    assert.equal(refreshAgentResumeRecipe(loadAgentMetadata(session))?.reasoning_effort, "low");
    // A readback that matches neither the id nor family-effort stays refused.
    for (const model of ["gemini-4-skew-high", "gemini-4-neon-xhigh"]) {
      const refused = await readbackOf({ model });
      assert.equal(refused.structuredContent.outcome, "outcome_unknown", model + JSON.stringify(refused));
    }
  } finally {
    await client.close();
    closeSession(session, true);
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});
