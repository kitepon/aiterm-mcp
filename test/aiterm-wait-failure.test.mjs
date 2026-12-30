// aiterm-wait failure envelope: one closed "failure" object per kind (docs/architecture/observation-results.md).
import "./seat-env.mjs"; // keep first (ADR 0121)
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { waitFailure } from "../dist/aiterm-wait-cli.js";
import { AgentMetadataError, AgentWaitInputError, AitermError } from "../dist/errors.js";
import { ExecutionError } from "../dist/execution-wire.js";
import { ProcessProbeError } from "../dist/process-runtime.js";
import { PtyDiagnosticError } from "../dist/tmux-runtime.js";

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "dist", "aiterm-wait-cli.js");
const testUid = () => (typeof process.getuid === "function" ? process.getuid() : 0);

const F = (kind, o = {}) => ({ kind, probe: null, code: null, signal: null, ...o });

test("process_probe carries probe/code/signal only", () => {
  const e = new ProcessProbeError("ps failed /secret/path", { code: "ENOBUFS", status: null, signal: "SIGTERM", probe: "table" });
  assert.deepEqual(waitFailure(e), F("process_probe", { probe: "table", code: "ENOBUFS", signal: "SIGTERM" }));
});

test("process_probe maps an unlisted code to UNKNOWN and drops unsafe tokens", () => {
  const e = new ProcessProbeError("x", { code: "has space /p", status: 1, signal: null, probe: "bad probe" });
  assert.deepEqual(waitFailure(e), F("process_probe", { code: "UNKNOWN" }));
  assert.equal(waitFailure(new ProcessProbeError("x", { code: null, status: 1, signal: null, probe: "identity" })).code, "UNKNOWN");
});

test("tmux carries timeout/output_limit, other reasons are null", () => {
  assert.deepEqual(waitFailure(new PtyDiagnosticError("timeout")), F("tmux", { code: "timeout" }));
  assert.deepEqual(waitFailure(new PtyDiagnosticError("output_limit")), F("tmux", { code: "output_limit" }));
  assert.deepEqual(waitFailure(new PtyDiagnosticError("native_failure")), F("tmux"));
});

test("metadata", () => {
  assert.deepEqual(waitFailure(new AgentMetadataError("AGENT_METADATA_MISSING: /tmp/x", 2)), F("metadata"));
});

test("stale_generation", () => {
  assert.deepEqual(waitFailure(new ExecutionError("EXECUTION_STALE_GENERATION")), F("stale_generation"));
});

test("input_invalid", () => {
  assert.deepEqual(waitFailure(new AgentWaitInputError("AGENT_WAIT_INPUT_INVALID: input_id", 2)), F("input_invalid"));
});

test("other never leaks message text", () => {
  assert.deepEqual(waitFailure(new Error("boom /home/x secret")), F("other"));
  assert.deepEqual(waitFailure(new AitermError("SOME_CODE: detail", 2)), F("other"));
});

test("other carries the error's own string code and nothing else", () => {
  const coded = code => Object.assign(new Error("boom /home/x secret"), { code });
  for (const code of ["ENOENT", "ERR_STRING_TOO_LONG", "UNKNOWN"]) assert.deepEqual(waitFailure(coded(code)), F("other", { code }));
  assert.deepEqual(waitFailure(new ExecutionError("EXECUTION_BUSY")), F("other", { code: "EXECUTION_BUSY" }));
  for (const code of ["/home/x", "ENV=1", "ENOENT\n", "E1", "E" + "A".repeat(64), "boom", 2, undefined])
    assert.deepEqual(waitFailure(coded(code)), F("other"));
  assert.deepEqual(waitFailure(null), F("other"));
});

function runCli(args, base) {
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, XDG_RUNTIME_DIR: base, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, TEMP: process.env.TEMP,
      TMP: process.env.TMP, USERPROFILE: process.env.USERPROFILE, SYSTEMROOT: process.env.SYSTEMROOT },
  });
}

test("cli: unknown session -> metadata failure, exit 1, existing fields kept", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "aiterm-wait-f-"));
  try {
    const root = path.join(base, `aiterm-mcp-${testUid()}`);
    fs.mkdirSync(path.join(root, "agents"), { recursive: true, mode: 0o700 });
    const r = runCli(["--session", "nope", "--timeout", "0"], base);
    assert.equal(r.status, 1);
    const out = JSON.parse(r.stdout.trim());
    assert.equal(out.ok, false);
    assert.equal(out.code, "AITERM_WAIT_FAILED");
    assert.equal(typeof out.message, "string");
    assert.deepEqual(out.failure, { kind: "metadata", probe: null, code: null, signal: null });
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

test("cli: bad arguments -> input_invalid failure, exit 1", () => {
  const r = runCli(["--unknown"], os.tmpdir());
  assert.equal(r.status, 1);
  assert.equal(JSON.parse(r.stdout.trim()).failure.kind, "input_invalid");
});
