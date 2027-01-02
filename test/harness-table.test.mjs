import "./seat-env.mjs"; // 最初のimportに置く（ADR 0121）
import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { AGENT_KINDS, HARNESS_IDS, harnessOf, harnessRefusal, harnessRow, isMachineHarness, kindRow } from "../dist/harness-table.js";
import { HARNESS_ADAPTERS } from "../dist/harness-adapters.js";
import { MACHINE_SEAT_DRIVERS } from "../dist/machine-seat.js";

const src = path.join(import.meta.dirname ?? path.dirname(new URL(import.meta.url).pathname), "..", "src");
const sources = fs.readdirSync(src, { recursive: true }).filter(file => file.endsWith(".ts") && file !== "harness-table.ts")
  .map(file => [file, fs.readFileSync(path.join(src, file), "utf8")]);

test("every harness row is reached from a seat record, and every machine harness has its driver", () => {
  for (const id of HARNESS_IDS) {
    const row = harnessRow(id);
    assert.equal(harnessOf({ kind: row.kind, ...(row.record_field ? { [row.record_field]: id } : {}) }), id);
  }
  for (const kind of AGENT_KINDS) assert.equal(harnessRow(kindRow(kind).default_harness).kind, kind);
  assert.deepEqual(MACHINE_SEAT_DRIVERS.map(driver => driver.harness).sort(), HARNESS_IDS.filter(isMachineHarness).sort());
});

test("no source outside the table lists harnesses or CLIs", () => {
  assert.deepEqual(Object.keys(HARNESS_ADAPTERS).sort(), [...AGENT_KINDS].sort());
  const list = (ids, run) => new RegExp(`(?:["'](?:${ids.join("|")})["'][\\s,|[\\]]*){${run}}`);
  // The set-up writes one configuration per CLI; the lists of three are the parents that take a pushed answer.
  const listsKinds = (file, text) => file !== "setup-integrations.ts" && list(AGENT_KINDS, 4).test(text);
  assert.deepEqual(sources.filter(([file, text]) => list(HARNESS_IDS, 3).test(text) || listsKinds(file, text)).map(([file]) => file), []);
});

test("the shared code names no OpenCode case", () => {
  const shared = sources.filter(([file]) => ["core.ts", "index.ts", "steer-follow.ts", "machine-seat.ts"].includes(file) || file.endsWith("acp-seat.ts"));
  assert.equal(shared.length, 5);
  assert.deepEqual(shared.filter(([, text]) => /[=!]== "opencode/.test(text)).map(([file]) => file), []);
});

test("a refusal of a feature few harnesses have names those that have it", () => {
  assert.equal(harnessRefusal("codex-cli", "allowed_providers"), "allowed_providers can only be used with the opencode-machine harness. Remove it");
  assert.equal(harnessRefusal("codex-cli", "settings_env"), "settings_env can only be used with the claude-code and claude-machine harnesses. Remove it");
  assert.equal(harnessRefusal("opencode-machine", "auto_approve"), null);
});
