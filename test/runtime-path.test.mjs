// a535 (Anis, fox 11-28): a seat's hooks must survive the update that deletes the versioned runtime folder, and a machine turn whose
// Stop hook failed must still settle from the host's idle state.
import "./seat-env.mjs"; // 最初のimportに置く（ADR 0121）
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { stableRuntimePath, stabilizeClaudeSettingsHooks, pruneRuntimes } from "../dist/runtime-path.js";
import { settleMachineTurnWithoutStop } from "../dist/claude-machine-settle.js";
import { agentsDir } from "../dist/agent-shared.js";
import { agentClaudeMachineFilePath } from "../dist/harnesses/claude-machine.js";
import { agentClaudeOperationPath } from "../dist/harnesses/claude.js";

test("a hook path inside a versioned runtime folder is rewritten through current, and only then", () => {
  const exists = () => true;
  assert.equal(stableRuntimePath("C:\\Users\\kite_\\.aiterm\\runtime\\aiterm-runtime-0.70.118-win32-x64\\lib\\node_modules\\aiterm-mcp\\dist\\claude-stop-hook.js", exists),
    "C:\\Users\\kite_\\.aiterm\\runtime\\current\\lib\\node_modules\\aiterm-mcp\\dist\\claude-stop-hook.js");
  assert.equal(stableRuntimePath("/home/u/.aiterm/runtime/aiterm-runtime-0.70.118-linux-x64/node/bin/node", exists), "/home/u/.aiterm/runtime/active/node/bin/node", "POSIX: the active link");
  assert.equal(stableRuntimePath("/home/u/.aiterm/runtime/aiterm-runtime-0.70.118-linux-x64/node/bin/node", file => file.includes("/current/")), "/home/u/.aiterm/runtime/current/node/bin/node", "a terminal an older Aiterm provisioned");
  assert.equal(stableRuntimePath("/opt/homebrew/lib/node_modules/aiterm-mcp/dist/claude-stop-hook.js", exists), "/opt/homebrew/lib/node_modules/aiterm-mcp/dist/claude-stop-hook.js");
  assert.equal(stableRuntimePath("/home/u/.aiterm/runtime/current/x.js", exists), "/home/u/.aiterm/runtime/active/x.js", "a hook saved before follows active once it exists");
  assert.equal(stableRuntimePath("/home/u/.aiterm/runtime/current/x.js", () => false), "/home/u/.aiterm/runtime/current/x.js");
  assert.equal(stableRuntimePath("C:\\Users\\k\\.aiterm\\runtime\\current\\x.js", exists), "C:\\Users\\k\\.aiterm\\runtime\\current\\x.js", "Windows keeps its current junction");
  assert.equal(stableRuntimePath("/home/u/.aiterm/runtime/aiterm-runtime-1/x.js", () => false), "/home/u/.aiterm/runtime/aiterm-runtime-1/x.js", "no current file: keep the original");
});

test("a saved settings file from before is rewritten for the resume; the rest of the settings stay", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aiterm-a535-"));
  try {
    const runtime = path.join(root, ".aiterm", "runtime");
    fs.mkdirSync(path.join(runtime, "aiterm-runtime-0.70.118-linux-x64", "dist"), { recursive: true });
    fs.mkdirSync(path.join(runtime, "current", "dist"), { recursive: true });
    fs.mkdirSync(path.join(runtime, "active", "dist"), { recursive: true });
    for (const dir of ["aiterm-runtime-0.70.118-linux-x64", "current", "active"]) fs.writeFileSync(path.join(runtime, dir, "dist", "h.js"), "");
    const file = path.join(root, "settings.json");
    const old = path.join(runtime, "aiterm-runtime-0.70.118-linux-x64", "dist", "h.js");
    fs.writeFileSync(file, JSON.stringify({ model: "m", hooks: { Stop: [{ hooks: [{ type: "command", command: `'node' '${old}'`, timeout: 10 }] }] } }));
    assert.equal(stabilizeClaudeSettingsHooks(file), true);
    const next = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.equal(next.model, "m");
    assert.equal(next.hooks.Stop[0].hooks[0].command, `'node' '${path.join(runtime, process.platform === "win32" ? "current" : "active", "dist", "h.js")}'`);
    assert.equal(stabilizeClaudeSettingsHooks(file), false, "already stable");
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("prune keeps current, previous and any folder a seat's saved settings names; it removes the rest", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aiterm-a535-"));
  try {
    const runtime = path.join(root, "runtime"), agents = path.join(root, "agents");
    fs.mkdirSync(agents, { recursive: true });
    for (const name of ["aiterm-runtime-1", "aiterm-runtime-2", "aiterm-runtime-3", "aiterm-runtime-4", "aiterm-runtime-5"]) fs.mkdirSync(path.join(runtime, name), { recursive: true });
    fs.symlinkSync(path.join(runtime, "aiterm-runtime-5"), path.join(runtime, "current"), "junction");
    fs.symlinkSync(path.join(runtime, "aiterm-runtime-4"), path.join(runtime, "previous"), "junction");
    fs.writeFileSync(path.join(agents, "bot.0123.claude-settings.json"), JSON.stringify({ hooks: { Stop: [{ hooks: [{ command: "'node' '/x/.aiterm/runtime/aiterm-runtime-2/h.js'" }] }] } }));
    const result = pruneRuntimes(runtime, agents, { posix: false });
    assert.deepEqual(result.removed, ["aiterm-runtime-1", "aiterm-runtime-3"]);
    assert.deepEqual(result.kept.map(k => [k.dir, k.reason]).sort(), [["aiterm-runtime-2", "named_by_seat_settings"], ["aiterm-runtime-4", "active"], ["aiterm-runtime-5", "active"]]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

function machineSeat(tag, { state = "idle", resultAgoMs = 5000, stateAgoMs = 10_000, markerAgoMs = 20_000, withResult = true } = {}) {
  fs.mkdirSync(agentsDir(), { recursive: true, mode: 0o700 });
  const meta = { aiterm_session: `a535${tag}`, launch_id: "0123456789abcdef0123456789abcdef", kind: "claude", claude_harness: "claude-machine", vendor_session_id: "65e19932-0000-4000-8000-000000000000" };
  const iso = ms => new Date(Date.now() - ms).toISOString();
  fs.writeFileSync(agentClaudeMachineFilePath(meta.aiterm_session, meta.launch_id, "state"), JSON.stringify({ schema: "aiterm.claude-machine-state.v1", state, reason: null, pending: [],
    input_bytes_consumed: 0, last_result: { at: iso(resultAgoMs), subtype: "success", terminal_reason: null, is_error: false }, exited: false, at: iso(stateAgoMs) }));
  fs.writeFileSync(agentClaudeMachineFilePath(meta.aiterm_session, meta.launch_id, "stream"),
    (withResult ? JSON.stringify({ type: "result", subtype: "success", result: "the answer", session_id: meta.vendor_session_id }) + "\n" : ""));
  const marker = agentClaudeOperationPath(meta.aiterm_session, meta.launch_id);
  fs.writeFileSync(marker, JSON.stringify({ schema: "aiterm.claude-operation-marker.v1", operation_id: `sha256:${"b".repeat(64)}` }) + "\n", { mode: 0o600 });
  const at = new Date(Date.now() - markerAgoMs);
  fs.utimesSync(marker, at, at);
  return { meta, marker, events: path.join(agentsDir(), `${meta.aiterm_session}.${meta.launch_id}.events.jsonl`) };
}

test("a machine turn with result + idle and an open marker is settled through the Stop hook once; the marker is consumed", () => {
  const seat = machineSeat("ok");
  assert.equal(settleMachineTurnWithoutStop(seat.meta, () => false), true);
  assert.equal(fs.existsSync(seat.marker), false);
  const event = JSON.parse(fs.readFileSync(seat.events, "utf8").trim());
  assert.equal(event.type, "agent_done");
  assert.equal(event.operation_id, `sha256:${"b".repeat(64)}`);
  assert.equal(settleMachineTurnWithoutStop(seat.meta, () => false), false, "marker gone: nothing to settle");
});

test("a machine turn is not settled while it could still be a live Stop, a new turn, or has nothing to say", () => {
  for (const [tag, options] of [["busy", { state: "busy" }], ["grace", { stateAgoMs: 500 }], ["newturn", { resultAgoMs: 60_000, markerAgoMs: 20_000 }], ["noresult", { withResult: false }]]) {
    const seat = machineSeat(tag, options);
    assert.equal(settleMachineTurnWithoutStop(seat.meta, () => false), false, tag);
    assert.equal(fs.existsSync(seat.marker), true, tag);
  }
  const done = machineSeat("done");
  assert.equal(settleMachineTurnWithoutStop(done.meta, () => true), false, "the event already exists");
  const tui = machineSeat("tui");
  assert.equal(settleMachineTurnWithoutStop({ ...tui.meta, claude_harness: undefined }, () => false), false, "only machine seats");
});

// POSIX retention: an unlink of a used file succeeds there, so what is in use must be proven, and an incomplete read keeps everything.
function posixRuntime(names, { active = names.at(-1), legacy = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aiterm-prune-"));
  const runtime = path.join(root, "runtime"), agents = path.join(root, "agents");
  fs.mkdirSync(agents, { recursive: true });
  names.forEach((name, i) => {
    const dir = path.join(runtime, name);
    fs.mkdirSync(dir, { recursive: true });
    // ctime cannot be set; creating the folders in order, a tick apart, gives the order the retention rule sorts by
    const until = Date.now() + 12; while (Date.now() < until) { /* spin */ }
  });
  if (active) fs.symlinkSync(active, path.join(runtime, "active"));
  if (legacy) for (const dir of ["current", "previous"]) fs.mkdirSync(path.join(runtime, dir, "bin"), { recursive: true });
  return { root, runtime, agents };
}
const table = (...commands) => () => [{ pid: process.pid, command: "node prune" }, ...commands.map((command, i) => ({ pid: 100 + i, command }))];

test("POSIX prune keeps the active target, the newest three, seat-named and process-named folders; legacy current/previous are never touched", () => {
  const names = ["aiterm-runtime-1", "aiterm-runtime-2", "aiterm-runtime-3", "aiterm-runtime-4", "aiterm-runtime-5", "aiterm-runtime-6", "aiterm-runtime-7"];
  const { root, runtime, agents } = posixRuntime(names, { active: "aiterm-runtime-7" });
  try {
    fs.writeFileSync(path.join(agents, "bot.claude-settings.json"), JSON.stringify({ hooks: { Stop: [{ hooks: [{ command: "'node' '/x/.aiterm/runtime/aiterm-runtime-2/h.js'" }] }] } }));
    // A long-lived aiterm-mcp started from folder 1 (its command line names it).
    const processes = table(path.join(runtime, "aiterm-runtime-1", "node", "bin", "node") + " " + path.join(runtime, "aiterm-runtime-1", "lib", "main.js"));
    const result = pruneRuntimes(runtime, agents, { posix: true, processes });
    assert.deepEqual(result.removed, ["aiterm-runtime-3", "aiterm-runtime-4"], "only the idle old folders go");
    assert.deepEqual(Object.fromEntries(result.kept.map(k => [k.dir, k.reason])), {
      "aiterm-runtime-1": "in_use_process", "aiterm-runtime-2": "named_by_seat_settings", "aiterm-runtime-5": "recent", "aiterm-runtime-6": "recent", "aiterm-runtime-7": "active" });
    assert.ok(fs.existsSync(path.join(runtime, "current", "bin")) && fs.existsSync(path.join(runtime, "previous", "bin")), "legacy directories stay");
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("POSIX prune: a folder name that is only a prefix of another is not in use", () => {
  const { root, runtime, agents } = posixRuntime(["aiterm-runtime-1", "aiterm-runtime-1.1", "aiterm-runtime-2", "aiterm-runtime-3", "aiterm-runtime-4", "aiterm-runtime-5"], { active: "aiterm-runtime-5" });
  try {
    const result = pruneRuntimes(runtime, agents, { posix: true, processes: table(path.join(runtime, "aiterm-runtime-1.1", "bin", "aiterm-mcp")) });
    assert.deepEqual(result.removed, ["aiterm-runtime-1", "aiterm-runtime-2"]);
    assert.ok(result.kept.some(k => k.dir === "aiterm-runtime-1.1" && k.reason === "in_use_process"));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("POSIX prune removes nothing when the process table, the settings or the active link cannot be read completely", () => {
  const names = ["aiterm-runtime-1", "aiterm-runtime-2", "aiterm-runtime-3", "aiterm-runtime-4", "aiterm-runtime-5"];
  const cases = [
    ["ps fails", ({ runtime, agents }) => pruneRuntimes(runtime, agents, { posix: true, processes: () => { throw new Error("ps"); } })],
    ["a table without this process is partial", ({ runtime, agents }) => pruneRuntimes(runtime, agents, { posix: true, processes: () => [{ pid: 1, command: "init" }] })],
    ["an empty table", ({ runtime, agents }) => pruneRuntimes(runtime, agents, { posix: true, processes: () => [] })],
    ["an unreadable settings file", ({ runtime, agents }) => { fs.mkdirSync(path.join(agents, "bot.claude-settings.json")); return pruneRuntimes(runtime, agents, { posix: true, processes: table() }); }],
    ["an unreadable agents directory", ({ runtime, root }) => { const f = path.join(root, "notadir"); fs.writeFileSync(f, ""); return pruneRuntimes(runtime, f, { posix: true, processes: table() }); }],
    ["no active link", ({ runtime, agents }) => { fs.rmSync(path.join(runtime, "active")); return pruneRuntimes(runtime, agents, { posix: true, processes: table() }); }],
    ["a dangling active link", ({ runtime, agents }) => { fs.rmSync(path.join(runtime, "active")); fs.symlinkSync("gone", path.join(runtime, "active")); return pruneRuntimes(runtime, agents, { posix: true, processes: table() }); }],
  ];
  for (const [why, run] of cases) {
    const fixture = posixRuntime(names, { active: "aiterm-runtime-5" });
    try { const result = run(fixture); assert.deepEqual(result.removed, [], why); assert.ok(fs.existsSync(path.join(fixture.runtime, "aiterm-runtime-1")), why); }
    finally { fs.rmSync(fixture.root, { recursive: true, force: true }); }
  }
  const fixture = posixRuntime(names, { active: "aiterm-runtime-5" });
  try { assert.deepEqual(pruneRuntimes(fixture.runtime, fixture.agents, { posix: true, processes: table() }).removed, ["aiterm-runtime-1", "aiterm-runtime-2"], "control: a complete read prunes"); }
  finally { fs.rmSync(fixture.root, { recursive: true, force: true }); }
});

test("the runtime wrappers resolve their own folder physically, so a process started through the active link names the immutable folder", { skip: process.platform === "win32" }, async () => {
  const { spawnSync } = await import("node:child_process");
  for (const builder of ["build-linux-runtime.mjs", "build-macos-runtime.mjs"]) {
    const source = fs.readFileSync(path.join("scripts", builder), "utf8");
    const template = /const WRAPPER = \(script\) => `([\s\S]*?)`;/u.exec(source)[1];
    assert.match(template, /pwd -P\)/u, builder);
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "aiterm-wrap-"));
    try {
      const folder = path.join(root, "aiterm-runtime-1");
      fs.mkdirSync(path.join(folder, "bin"), { recursive: true });
      fs.mkdirSync(path.join(folder, "node", "bin"), { recursive: true });
      fs.writeFileSync(path.join(folder, "node", "bin", "node"), "#!/bin/sh\necho \"$1\"\n", { mode: 0o755 });
      fs.writeFileSync(path.join(folder, "bin", "aiterm-mcp"), template.replaceAll("${script}", "main.js"), { mode: 0o755 });
      fs.symlinkSync("aiterm-runtime-1", path.join(root, "active"));
      const out = spawnSync(path.join(root, "active", "bin", "aiterm-mcp"), { encoding: "utf8" }).stdout.trim();
      assert.equal(out, path.join(fs.realpathSync(folder), "lib", "node_modules", "aiterm-mcp", "main.js"), builder);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  }
});
