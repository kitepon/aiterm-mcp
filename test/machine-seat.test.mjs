import "./seat-env.mjs"; // 最初のimportに置く（ADR 0121）
import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  MACHINE_SEAT_DRIVERS,
  isMachineSeat,
  isMachineSeatArtifact,
  machineSeatDriver,
} from "../dist/machine-seat.js";
import { agentClaudeMachineFilePath } from "../dist/harnesses/claude-machine.js";
import { agentCodexMachineFilePath } from "../dist/harnesses/codex-machine.js";

test("machineSeatDriver resolves claude-machine and codex-machine and returns null for TUI seats", () => {
  assert.equal(MACHINE_SEAT_DRIVERS.length, 2);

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

  // TUI seats and null/undefined metadata return null.
  assert.equal(machineSeatDriver(null), null);
  assert.equal(machineSeatDriver(undefined), null);
  assert.equal(machineSeatDriver({ kind: "claude" }), null);
  assert.equal(machineSeatDriver({ kind: "claude", claude_harness: "claude-code" }), null);
  assert.equal(machineSeatDriver({ kind: "codex" }), null);
  assert.equal(machineSeatDriver({ kind: "codex", codex_harness: "codex-cli" }), null);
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
