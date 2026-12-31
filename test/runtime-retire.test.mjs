import "./seat-env.mjs"; // 最初のimportに置く（ADR 0121）
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { activationMs, isAitermEntry, retireStale } from "../dist/runtime-retire.js";
import { parseRetireOutput } from "../dist/remote-provision.js";
import { windowsCommandLineArgv } from "../dist/core.js";
import { pidNamespaceFilter } from "../dist/process-runtime.js";

const since = Date.parse("2026-11-21T10:00:00Z");
const row = (pid, parent_pid, command, started) => ({ pid, parent_pid, command, process_group_id: pid, started_identity: started, argv_digest: String(pid) });
const OLD = "2026-11-19T10:00:00Z", NEW = "2026-11-21T11:00:00Z";

test("isAitermEntry: aiterm-mcp and the machine host, not a command that only names the path", () => {
  assert.equal(isAitermEntry("/home/u/.aiterm/runtime/current/node/bin/node /x/lib/node_modules/aiterm-mcp/dist/index.js"), true);
  assert.equal(isAitermEntry("/home/u/.aiterm/runtime/current/bin/aiterm-mcp"), true);
  assert.equal(isAitermEntry("node /x/aiterm-mcp/dist/claude-machine-host.js --stream-file f -- claude"), true);
  assert.equal(isAitermEntry("ls /home/u/repos/aiterm-mcp"), false);
  assert.equal(isAitermEntry("node /x/aiterm-mcp/dist/aiterm-wait-cli.js"), false);
});

test("isAitermEntry: quoted Windows command lines, judged by the Windows argv", () => {
  const is = command => isAitermEntry(command, windowsCommandLineArgv);
  assert.equal(is('"C:\\Users\\u\\.aiterm\\runtime\\current\\node\\node.exe" "C:\\Users\\u\\.aiterm\\runtime\\current\\node_modules\\aiterm-mcp\\dist\\claude-machine-host.js" --stream-file f -- claude'), true);
  assert.equal(is('"C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\u\\AppData\\Roaming\\npm\\\\node_modules\\aiterm-mcp\\dist\\index.js"'), true);
  assert.equal(is('"C:\\Program Files\\nodejs\\node.EXE" C:\\x\\aiterm-mcp\\dist\\index.js'), true);
  assert.equal(is('notepad.exe "C:\\Users\\u\\repos\\aiterm-mcp"'), false);
  assert.equal(is('"C:\\Program Files\\nodejs\\node.exe" "C:\\x\\aiterm-mcp\\dist\\aiterm-wait-cli.js"'), false);
});

test("retireStale on Windows rows: the server under a cmd.exe shim belongs to its seat and is not swept; an orphan is", async () => {
  const node = '"C:\\Program Files\\nodejs\\node.exe" "C:\\npm\\node_modules\\aiterm-mcp\\dist\\index.js"';
  const rows = [
    row(10, 1, '"C:\\Program Files\\PowerShell\\7\\pwsh.exe"', OLD), row(11, 10, "claude.exe", OLD),
    row(12, 11, 'C:\\WINDOWS\\system32\\cmd.exe /d /s /c ""C:\\npm\\aiterm-mcp.cmd" "', OLD), row(13, 12, node, OLD),
    row(60, 1, node, OLD),
  ];
  const { deps: d, ended } = deps(rows, [{ session_id: "s10", pane: { pid: 10 }, agent: true }], async () => {});
  const result = await retireStale(since, false, { ...d, argv: windowsCommandLineArgv });
  assert.deepEqual(result.seats, [{ session_id: "s10", outcome: "hibernated" }]);
  assert.deepEqual(ended, [60]);
});

function deps(rows, seats, hibernate, now = Date.parse(NEW) + 3_600_000) {
  const ended = [];
  return { ended, deps: { rows: () => rows, seats: () => seats, hibernate, signal: t => ended.push(t.pid), now: () => now, selfPid: 900, samePidNamespace: () => true } };
}
const mcp = "node /r/aiterm-mcp/dist/index.js", host = "node /r/aiterm-mcp/dist/claude-machine-host.js -- claude";

test("retireStale: idle old seat hibernated; busy, unavailable and fresh seats kept; the caller's own seat and fresh servers untouched", async () => {
  const rows = [
    row(10, 1, "bash", OLD), row(11, 10, host, OLD),                    // old machine seat
    row(20, 1, "bash", OLD), row(21, 20, "claude", OLD), row(22, 21, mcp, OLD), // old TUI seat, busy
    row(30, 1, "bash", OLD), row(31, 30, host, OLD),                    // old, no recipe
    row(40, 1, "bash", NEW), row(41, 40, host, NEW),                    // started after the swap
    row(50, 1, "bash", OLD), row(51, 50, mcp, OLD), row(52, 51, "bash", OLD), row(900, 52, "node retire", NEW), // the caller runs inside this seat
    row(60, 1, mcp, OLD),                                               // old orphan server
    row(61, 1, mcp, "2026-11-21T11:50:00Z"),                            // fresh (after the swap)
  ];
  const seats = [10, 20, 30, 40, 50].map(pid => ({ session_id: `s${pid}`, pane: { pid }, agent: true }));
  const calls = [];
  const { deps: d, ended } = deps(rows, seats, async name => {
    calls.push(name);
    if (name === "s20") throw new Error("AGENT_BUSY: turn_running: 席は作業中のため休止していません。");
    if (name === "s30") throw new Error("AGENT_HIBERNATE_UNAVAILABLE: resume_unavailable: 席は休止していません。");
  }, Date.parse("2026-11-21T12:30:00Z"));
  const result = await retireStale(since, false, d);
  assert.deepEqual(calls, ["s10", "s20", "s30"], "s40 is fresh, s50 holds the caller");
  assert.deepEqual(result.seats, [
    { session_id: "s10", outcome: "hibernated" },
    { session_id: "s20", outcome: "busy", reason: "turn_running" },
    { session_id: "s30", outcome: "unavailable", reason: "resume_unavailable" },
    { session_id: "s50", outcome: "caller_in_seat" },
  ]);
  assert.deepEqual(ended, [60]);
  assert.equal(result.ended_servers, 1);
});

test("retireStale: an unread seat keeps every server outside the read seats from being ended", async () => {
  const rows = [row(60, 1, mcp, OLD)];
  const { deps: d, ended } = deps(rows, [{ session_id: "stuck", pane: null, agent: false, unread: true }], async () => {});
  assert.equal((await retireStale(since, false, d)).ended_servers, 0);
  assert.deepEqual(ended, []);
});

test("retireStale --force ends the stale processes of a seat that could not be hibernated", async () => {
  const rows = [row(30, 1, "bash", OLD), row(31, 30, host, OLD)];
  const { deps: d, ended } = deps(rows, [{ session_id: "s30", pane: { pid: 30 }, agent: true }], async () => { throw new Error("AGENT_BUSY: turn_running: x"); });
  const result = await retireStale(since, true, d);
  assert.deepEqual(result.seats, [{ session_id: "s30", outcome: "ended" }]);
  assert.deepEqual(ended, [31]);
});

test("a young stale server outside every seat is left (it may serve a warm call)", async () => {
  const rows = [row(60, 1, mcp, OLD)];
  const { deps: d, ended } = deps(rows, [], async () => {}, Date.parse(OLD) + 60_000);
  assert.equal((await retireStale(since, false, d)).ended_servers, 0);
  assert.deepEqual(ended, []);
});

test("the sweep ends only servers of its own PID namespace, never a machine host outside every seat", async () => {
  const rows = [row(60, 1, mcp, OLD), row(70, 1, mcp, OLD), row(80, 1, mcp, OLD), row(90, 1, host, OLD)];
  const link = file => {
    if (file === "/proc/80/ns/pid") throw Object.assign(new Error("EACCES"), { code: "EACCES" });
    return file === "/proc/70/ns/pid" ? "pid:[2]" : "pid:[1]";
  };
  const { deps: d, ended } = deps(rows, [], async () => {});
  const result = await retireStale(since, false, { ...d, samePidNamespace: pidNamespaceFilter("linux", link) });
  assert.deepEqual(ended, [60]);
  assert.equal(result.ended_servers, 1);
});

test("pidNamespaceFilter: an unreadable own namespace matches nothing; other OS tables list no container", () => {
  const unreadable = () => { throw new Error("EACCES"); };
  assert.equal(pidNamespaceFilter("linux", unreadable)(60), false);
  assert.equal(pidNamespaceFilter("linux", file => { if (file === "/proc/self/ns/pid") throw new Error("EACCES"); return "pid:[1]"; })(60), false);
  assert.equal(pidNamespaceFilter("linux", () => "")(60), false);
  assert.equal(pidNamespaceFilter("darwin", unreadable)(60), true);
  assert.equal(pidNamespaceFilter("win32", unreadable)(60), true);
  if (process.platform === "linux") assert.equal(pidNamespaceFilter()(process.pid), true);
});

test("activationMs: ACTIVATED first, else the ctime of current", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "retire-"));
  fs.mkdirSync(path.join(root, "current"));
  assert.ok(Math.abs(activationMs(root) - fs.lstatSync(path.join(root, "current")).ctimeMs) < 1);
  if (process.platform !== "win32") {
    fs.mkdirSync(path.join(root, "aiterm-runtime-1"));
    fs.symlinkSync("aiterm-runtime-1", path.join(root, "active"));
    assert.ok(Math.abs(activationMs(root) - fs.lstatSync(path.join(root, "active")).ctimeMs) < 1, "the ctime of the active link wins over a legacy current");
  }
  fs.writeFileSync(path.join(root, "ACTIVATED"), "1763700000 aiterm-runtime-1.0.0-linux-x64\n");
  assert.equal(activationMs(root), 1763700000_000);
});

test("parseRetireOutput reads the line after the result line; garbage and the error line give null", () => {
  const json = '{"schema":"aiterm.retire-stale.v1","since":"s","seats":[],"ended_servers":0}';
  assert.equal(parseRetireOutput(`AITERM_PROVISION PROVISIONED 1.0.0 x64\nAITERM_PROVISION_RETIRE ${json}\n`).ended_servers, 0);
  assert.equal(parseRetireOutput("AITERM_PROVISION_RETIRE_ERROR\n"), null);
  assert.equal(parseRetireOutput("AITERM_PROVISION_RETIRE {not json}\n"), null);
});
