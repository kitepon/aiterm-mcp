import "./seat-env.mjs"; // 最初のimportに置く（ADR 0121）
import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { AGENT_KINDS, HARNESS_IDS, harnessOf, harnessRefusal, harnessRow, isMachineHarness, kindRow } from "../dist/harness-table.js";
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

test("a refusal of a feature few harnesses have names those that have it", () => {
  assert.equal(harnessRefusal("codex-cli", "allowed_providers"), "allowed_providers can only be used with the opencode-machine harness. Remove it");
  assert.equal(harnessRefusal("codex-cli", "settings_env"), "settings_env can only be used with the claude-code and claude-machine harnesses. Remove it");
  assert.equal(harnessRefusal("opencode-machine", "auto_approve"), null);
});
