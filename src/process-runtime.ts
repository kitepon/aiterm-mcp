import * as fs from "node:fs";
import os from "node:os";
import {processStartIdentity, safeErrorCode, windowsProcessHelper} from "./process-start.js";
// OSのprocess表とnative PIDの所有者。argvは相関にだけ使い、公開identityにはdigestだけを載せる。
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { freshShared, spawnCollect } from "./spawn-collect.js";
import { createHash } from "node:crypto";
import { AitermError } from "./errors.js";
import { isWin } from "./tmux-runtime.js";
import { resolveWindowsPowerShell7 } from "./windows-powershell.js";
import type { ExecutionActorObservation } from "./execution-inventory.js";
import { powershellLiteral } from "./powershell-quote.js";

export interface NativeProcessIdentity {
  pid: number;
  process_group_id: number | null;
  started_identity: string;
  argv_digest: string;
}

export interface RuntimeProcess extends NativeProcessIdentity {
  session_identity?: string | null;
  /** POSIX `ps` stat `s`; absent on Windows. */
  session_leader?: boolean;
  zombie?: boolean;
  executable?: string;
  parent_pid: number;
  cpu_seconds: number;
  command: string;
  stopped: boolean | null;
}

/**
 * The named variables of one live process's environment (null = unset), or null when this OS gives no way to read it.
 * Linux reads /proc/<pid>/environ; macOS reads `ps -wwE`, which prints the environment after the arguments.
 */
export function readProcessEnvironment(pid: number, names: string[], platform: NodeJS.Platform = process.platform,
  psOutput?: string): Record<string, string | null> | null {
  if (platform === "linux" && psOutput === undefined) {
    let raw: string;
    try { raw = fs.readFileSync(`/proc/${pid}/environ`, "utf8"); } catch { return null; }
    const env = new Map(raw.split("\0").filter(Boolean).map(entry => [entry.slice(0, entry.indexOf("=")), entry.slice(entry.indexOf("=") + 1)]));
    return Object.fromEntries(names.map(name => [name, env.get(name) ?? null]));
  }
  if (platform !== "darwin") return null;
  if (psOutput === undefined) {
    const ps = spawnSync("/bin/ps", ["-wwE", "-p", String(pid), "-o", "command="], { encoding: "utf8", timeout: 5000, env: { ...process.env, LC_ALL: "C" } });
    if (ps.error || ps.status !== 0 || !ps.stdout.trim()) return null;
    psOutput = ps.stdout;
  }
  // shortcut: ps joins entries with spaces, so a value with a space is cut there; Aiterm's values (token, root path) have none.
  return Object.fromEntries(names.map(name => [name, [...psOutput!.trimEnd().matchAll(new RegExp(`(?:^| )${name}=(\\S*)`, "gu"))].at(-1)?.[1] ?? null]));
}

export function processIdentity(process: RuntimeProcess): NativeProcessIdentity {
  return {
    pid: process.pid, process_group_id: process.process_group_id,
    started_identity: process.started_identity, argv_digest: process.argv_digest,
  };
}

export function parseCpuTime(value: string): number {
  const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$/.exec(value);
  if (!match) throw new AitermError("Unrecognized process CPU time format", 2);
  return Number(match[1] ?? 0) * 86400 + Number(match[2] ?? 0) * 3600
    + Number(match[3]) * 60 + Number(match[4]);
}

export function parsePosixProcessTable(text: string, includeSession = false, platform: NodeJS.Platform = process.platform): RuntimeProcess[] {
  const leaders = new Set<number>();
  const rows: RuntimeProcess[] = text.split("\n").filter(line => line.trim()).map(line => {
    const match = (includeSession
      ? /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(\S+\s+\S+\s+\d+\s+\S+\s+\d+)\s+(\S+)\s+(.+)$/
      : /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+\s+\S+\s+\d+\s+\S+\s+\d+)\s+(\S+)\s+(.+)$/).exec(line);
    if (!match) throw new AitermError("Unrecognized process list format", 2);
    const offset = includeSession ? 1 : 0;
    const command = match[7 + offset].trim();
    if (match[4 + offset].includes("s")) leaders.add(Number(match[1]));
    return {
      pid: Number(match[1]), parent_pid: Number(match[2]), process_group_id: Number(match[3]),
      stopped: match[4 + offset].includes("T"), zombie: match[4 + offset].includes("Z"), session_leader: match[4 + offset].includes("s"),
      ...(includeSession ? { session_identity: match[4] } : {}),
      started_identity: match[5 + offset].trim(), cpu_seconds: parseCpuTime(match[6 + offset]), command,
      argv_digest: createHash("sha256").update(command).digest("hex"),
    };
  });
  // Darwin sess is a kernel pointer hidden as zero; stat's s is the actual session-leader flag.
  if (includeSession && platform === "darwin") {
    const byPid = new Map(rows.map(row => [row.pid, row]));
    for (const row of rows) {
      let leader: RuntimeProcess | undefined = Number.isFinite(Date.parse(row.started_identity)) ? row : undefined;
      const seen = new Set<number>();
      while (leader && !leaders.has(leader.pid) && !seen.has(leader.pid)) {
        seen.add(leader.pid);
        leader = leader.parent_pid <= 1 ? undefined : parentProcess(leader, byPid);
        if (leader && !Number.isFinite(Date.parse(leader.started_identity))) leader = undefined;
      }
      row.session_identity = leader && leaders.has(leader.pid) ? `${leader.pid}:${leader.started_identity}` : null;
    }
  }
  return rows;
}

// AitermがOSのprocess表を引く時のコマンドの形。
const POSIX_PS = "/bin/ps";
const POSIX_TABLE_ARGS = ["-axww", "-o", "pid=,ppid=,pgid=,stat=,lstart=,time=,command="];
const POSIX_SESSION_TABLE_ARGS = ["-axww", "-o", "pid=,ppid=,pgid=,sess=,stat=,lstart=,time=,command="];
const POSIX_IDENTITY_ARGS = ["-o", "pid=,lstart=", "-p"];
const POSIX_ELAPSED_ARGS = ["-o", "etime=", "-p"];
const POSIX_STATE_ARGS = ["-o", "pid=,stat=,lstart=", "-p"];

export class ProcessProbeError extends AitermError {
  constructor(message: string, readonly processFailure: Readonly<{ code: string | null; status: number | null; signal: NodeJS.Signals | null; probe?: string }>) {
    super(message, 2);
  }
}

function processReadError(probe: string, result: SpawnSyncReturns<string>): AitermError {
  // Native error messages and stderr can contain argv and credentials.
  const detail = { probe, code: result.error ? safeErrorCode(result.error) : null,
    status: result.status ?? null, signal: result.signal ?? null,
    stdout_bytes: Buffer.byteLength(result.stdout ?? ""), stderr_bytes: Buffer.byteLength(result.stderr ?? "") };
  return new ProcessProbeError(`Cannot get the ${isWin ? "Windows native process" : "OS process"} list ${JSON.stringify(detail)}`,
    Object.freeze({ code: detail.code, status: detail.status, signal: detail.signal, probe }));
}

export function posixTableRun(includeSession: boolean) {
  return [POSIX_PS, includeSession ? POSIX_SESSION_TABLE_ARGS : POSIX_TABLE_ARGS,
    { encoding: "utf8" as const, env: { ...process.env, LC_ALL: "C" }, maxBuffer: 16 * 1024 * 1024 }] as const; // no timeout: a slow ps on a starved host is slow, not refused
}
function windowsTableRun() {
  return [windowsProcessHelper(), ["--table"],
    { encoding: "utf8" as const, timeout: 15000, maxBuffer: 16 * 1024 * 1024, windowsHide: true }] as const;
}
function parseRuntimeTable(result: SpawnSyncReturns<string>, includeSession: boolean): RuntimeProcess[] {
  if (result.error || result.status !== 0) throw processReadError(includeSession ? "session_table" : "table", result);
  if (!isWin) return parsePosixProcessTable(result.stdout, includeSession);
  let rows: unknown;
  try { rows = JSON.parse(result.stdout); } catch { throw new AitermError("Cannot read the Windows process list JSON", 2); }
  if (!Array.isArray(rows)) throw new AitermError("Windows process list is not an array", 2);
  return rows.map(row => {
    if (!row || !Number.isSafeInteger(row.pid) || !Number.isSafeInteger(row.parent_pid)
      || typeof row.command !== "string" || !Number.isFinite(row.cpu_seconds)
      || typeof row.started_identity !== "string" || !Number.isFinite(Date.parse(row.started_identity)))
      throw new AitermError("Invalid fields in the Windows process list", 2);
    const command = row.command.trim();
    return {
      pid: row.pid, parent_pid: row.parent_pid, process_group_id: null, stopped: null,
      executable: row.executable,
      started_identity: new Date(row.started_identity).toISOString(),
      command, cpu_seconds: row.cpu_seconds, argv_digest: createHash("sha256").update(command).digest("hex"),
    };
  });
}

export function readRuntimeProcesses(includeSession = false): RuntimeProcess[] {
  const [bin, args, options] = isWin ? windowsTableRun() : posixTableRun(includeSession);
  return parseRuntimeTable(spawnSync(bin, args, options), includeSession);
}

/** The process table without blocking the event loop; checks arriving together share one read that began after each call. */
export const readRuntimeProcessesShared = freshShared(() => {
  const [bin, args, options] = isWin ? windowsTableRun() : posixTableRun(false);
  // A missed deadline is "unknown" (ProcessProbeError), never "exited"; it also frees the shared slot.
  return spawnCollect(bin, args, { timeout: 60_000, ...options }).then(result => parseRuntimeTable(result, false));
});

/** The same with the session column (process-tree-stop needs it). */
export const readSessionTableShared = freshShared(() => {
  const [bin, args, options] = isWin ? windowsTableRun() : posixTableRun(true);
  return spawnCollect(bin, args, { timeout: 60_000, ...options }).then(result => parseRuntimeTable(result, true));
});

/** The process table was not read in time: unknown, never "exited". */
export function tableTimeoutError(): ProcessProbeError {
  return new ProcessProbeError(`Cannot get the OS process list {"probe":"table","code":"ETIMEDOUT"}`,
    Object.freeze({ code: "ETIMEDOUT", status: null, signal: null, probe: "table" }));
}

/** The shared read, given up on after waitMs (ETIMEDOUT = unknown). The run goes on for its other callers. */
export function readRuntimeProcessesWithin(waitMs?: number): Promise<RuntimeProcess[]> {
  const read = readRuntimeProcessesShared();
  if (waitMs === undefined) return read;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(tableTimeoutError()), waitMs);
    void read.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

/** One table read ahead for synchronous checks, so ps (or the helper) does not hold the main thread. */
export type ProcessTable = { rows: RuntimeProcess[] } | { error: unknown };
export async function readProcessTableAhead(waitMs?: number): Promise<ProcessTable> {
  return readRuntimeProcessesWithin(waitMs).then(rows => ({ rows }), error => ({ error }));
}

/** A held Process handle on Windows prevents a PID replacement from becoming the target. */
export function signalRuntimeProcess(target: NativeProcessIdentity, signal: "SIGTERM" | "SIGHUP" | "SIGKILL", group: boolean): void {
  signalRuntimeProcesses([{ target, group }], signal);
}

/** Signal several processes in one call: on Windows one pwsh run for all of them (a pwsh start per process made a 30-process stop take 68 s). */
export function signalRuntimeProcesses(items: { target: NativeProcessIdentity; group: boolean }[], signal: "SIGTERM" | "SIGHUP" | "SIGKILL"): void {
  for (const { target, group } of items) {
    if (!Number.isSafeInteger(target.pid) || target.pid <= 1 || !Number.isFinite(Date.parse(target.started_identity))
      || (group && (!Number.isSafeInteger(target.process_group_id) || target.process_group_id! <= 1)))
      throw new Error("invalid_process_signal_target");
  }
  if (!isWin) {
    for (const { target, group } of items) {
      try { process.kill(group ? -target.process_group_id! : target.pid, signal); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error; }
    }
    return;
  }
  if (items.length === 0) return;
  // A process that is gone is fine; a replaced PID or a failed signal is reported after every target was tried.
  const script = [
    "$ErrorActionPreference='Stop'",
    "$failed=$false",
    // Two flat arrays: a one-element @(@(pid,ms)) is flattened by PowerShell.
    `$ids=@(${items.map(({ target }) => target.pid).join(",")})`,
    `$starts=@(${items.map(({ target }) => Date.parse(target.started_identity)).join(",")})`,
    "for ($i=0; $i -lt $ids.Count; $i++) {",
    "  try { $target=[Diagnostics.Process]::GetProcessById($ids[$i]) } catch [ArgumentException] { continue }",
    "  try {",
    "    [void]$target.Handle",
    "    if (([DateTimeOffset]$target.StartTime.ToUniversalTime()).ToUnixTimeMilliseconds() -ne $starts[$i]) { $failed=$true; continue }",
    signal === "SIGKILL" ? "    $target.Kill()" : "    [void]$target.CloseMainWindow()",
    "  } catch { $failed=$true } finally { $target.Dispose() }",
    "}",
    "if ($failed) { exit 4 }",
  ].join("\n");
  const result = spawnSync(resolveWindowsPowerShell7(), ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand",
    Buffer.from(script, "utf16le").toString("base64")], { encoding: "utf8", timeout: 10_000 + 200 * items.length, windowsHide: true });
  if (result.error || result.status !== 0) throw new Error("native_process_signal_unconfirmed");
}

/** そのpidのprocessが今あるか。OSへ直接聞き、processを起こさない。権限が無くて触れないprocessも「ある」と読む。 */
function pidExists(pid: number): boolean {
  if (pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
}

const posixIdentityOptions = () => ({ encoding: "utf8" as const, env: { ...process.env, LC_ALL: "C" }, timeout: 10000, maxBuffer: 1024 * 1024 });
function parsePosixIdentities(result: SpawnSyncReturns<string>): { pid: number; started_identity: string }[] {
  // 該当するprocessが一つも無い時、psは何も出さずstatus 1で終わる。
  if (result.error || (result.status !== 0 && !(result.status === 1 && !result.stdout.trim()))) {
    throw processReadError("identity", result);
  }
  return result.stdout.split("\n").filter(line => line.trim()).map(line => {
    const match = /^\s*(\d+)\s+(\S+\s+\S+\s+\d+\s+\S+\s+\d+)\s*$/.exec(line);
    if (!match) throw new AitermError("Unrecognized process list format", 2);
    return { pid: Number(match[1]), started_identity: match[2].trim() };
  });
}

function identityQuery(pids: number[]): number[] {
  if (pids.some(pid => !Number.isSafeInteger(pid) || pid < 0)) throw new AitermError("Invalid pid in process query", 2);
  // 居ないpidは、OSへ直接聞いて先に除く。全部居なければ、processを起こさない。
  // macOSのpsは、範囲の外のpidが1つ混ざると、居るprocessの分も出さずに誤りで終わる。
  return [...new Set(pids)].filter(pidExists);
}
// A process of another user keeps its row: its birth is what tells a reused pid apart.
function windowsIdentityRun(wanted: number[]) {
  return [windowsProcessHelper(), ["--identities", ...wanted.map(String)],
    { encoding: "utf8" as const, timeout: 15000, maxBuffer: 1024 * 1024, windowsHide: true }] as const;
}
function parseWindowsIdentities(result: SpawnSyncReturns<string>): { pid: number; started_identity: string | null }[] {
  if (result.error || result.status !== 0) throw processReadError("identity", result);
  let rows: unknown;
  try { rows = JSON.parse(result.stdout); } catch { throw new AitermError("Cannot read the Windows process list JSON", 2); }
  if (!Array.isArray(rows)) throw new AitermError("Windows process list is not an array", 2);
  return rows.map(row => {
    if (!row || !Number.isSafeInteger(row.pid)) throw new AitermError("Invalid fields in the Windows process list", 2);
    if (row.started_identity === null) return { pid: row.pid, started_identity: null };
    if (typeof row.started_identity !== "string" || !Number.isFinite(Date.parse(row.started_identity)))
      throw new AitermError("Invalid fields in the Windows process list", 2);
    return { pid: row.pid, started_identity: new Date(row.started_identity).toISOString() };
  });
}

/** readProcessIdentities without blocking the event loop. */
export async function readProcessIdentitiesAsync(pids: number[]): Promise<{ pid: number; started_identity: string | null }[]> {
  const wanted = identityQuery(pids);
  if (wanted.length === 0) return [];
  if (!isWin) return parsePosixIdentities(await spawnCollect(POSIX_PS, [...POSIX_IDENTITY_ARGS, wanted.join(",")], posixIdentityOptions()));
  return parseWindowsIdentities(await spawnCollect(...windowsIdentityRun(wanted)));
}

/**
 * 指定したpidの開始時刻だけを引く。readRuntimeProcessesと同じ開始時刻を返し、存在しないpidは結果に含めない。
 * process表にpidはあるが開始時刻を読めない時は、started_identityをnullで返す（pidが無いのとは区別する）。
 * 全processのargvを読む一覧取得は、processの多い端末で重い（定期実行から呼ばない）。
 */
export function readProcessIdentities(pids: number[]): { pid: number; started_identity: string | null }[] {
  const wanted = identityQuery(pids);
  if (wanted.length === 0) return [];
  if (!isWin) return parsePosixIdentities(spawnSync(POSIX_PS, [...POSIX_IDENTITY_ARGS, wanted.join(",")], posixIdentityOptions()));
  return parseWindowsIdentities(spawnSync(...windowsIdentityRun(wanted)));
}

/** `ps -o lstart=` of an epoch second in this process's time zone (C locale). */
function lstartText(seconds: number): string {
  const [weekday, month, day, year, time] = new Date(seconds * 1000).toString().split(" ");
  return `${weekday} ${month} ${day.replace(/^0/, " ")} ${time} ${year}`;
}

/** One pid from /proc: null = gone, undefined = cannot tell here (ps decides). */
function linuxProcessState(target: { pid: number; started_identity: string }): { stopped: boolean } | null | undefined {
  try {
    const stat = fs.readFileSync(`/proc/${target.pid}/stat`, "utf8");
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    if (fields[0] === "Z" || fields[0] === "X") return null;
    const boot = Number(/^btime (\d+)$/m.exec(fs.readFileSync("/proc/stat", "utf8"))?.[1]);
    // shortcut: USER_HZ is 100 on every Linux this runs on; elsewhere the text never matches and ps answers instead.
    const started = boot + Math.floor(Number(fields[19]) / 100);
    // ps rounds the same sum; a pid is not reused within a second.
    return Number.isFinite(started) && [0, -1, 1].some(shift => lstartText(started + shift) === target.started_identity)
      ? { stopped: fields[0] === "T" } : undefined;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ESRCH" ? null : undefined;
  }
}

/** Which of these processes, as a table read saw them, are still that process (null = ended or replaced), without reading
 * the whole table again. `stopped` is always false on Windows. */
export function readProcessStates(targets: { pid: number; started_identity: string }[]): ({ stopped: boolean } | null)[] {
  if (isWin) {
    const rows = readProcessIdentities(targets.map(target => target.pid));
    return targets.map(target => rows.some(row => row.pid === target.pid && row.started_identity === target.started_identity)
      ? { stopped: false } : null);
  }
  if (process.platform === "linux") {
    const states = targets.map(linuxProcessState);
    if (states.every(state => state !== undefined)) return states;
  }
  const wanted = identityQuery(targets.map(target => target.pid));
  if (wanted.length === 0) return targets.map(() => null);
  const result = spawnSync(POSIX_PS, [...POSIX_STATE_ARGS, wanted.join(",")], posixIdentityOptions());
  if (result.error || (result.status !== 0 && !(result.status === 1 && !result.stdout.trim()))) throw processReadError("identity", result);
  const rows = new Map(result.stdout.split("\n").filter(line => line.trim()).map(line => {
    const match = /^\s*(\d+)\s+(\S+)\s+(\S+\s+\S+\s+\d+\s+\S+\s+\d+)\s*$/.exec(line);
    if (!match) throw new AitermError("Unrecognized process list format", 2);
    return [Number(match[1]), { stat: match[2], started_identity: match[3] }] as const;
  }));
  return targets.map(target => {
    const row = rows.get(target.pid);
    return row && row.started_identity === target.started_identity && !row.stat.includes("Z")
      ? { stopped: row.stat.includes("T") } : null;
  });
}

/** Private metadata-lock recovery read, not actor/invocation termination proof.
 * An empty/failed identity read alone cannot prove absence: require ESRCH from
 * the native PID probe as well. EPERM/unknown errors remain unknown. No signal
 * other than the existing read-only signal 0 and no process termination.
 */
export function observeExecutionActor(pid: number): ExecutionActorObservation {
  if (!Number.isSafeInteger(pid) || pid < 1) throw new AitermError("Invalid pid in process query", 2);
  const unknown = { state: "unknown" as const, pid };
  try {
    const rows = readProcessIdentities([pid]);
    if (rows.length === 1 && rows[0].pid === pid && rows[0].started_identity
      && Number.isFinite(Date.parse(rows[0].started_identity)))
      return { state: "present", actor: { pid, started_identity: rows[0].started_identity } };
    if (rows.length) return unknown;
    try { process.kill(pid, 0); return unknown; }
    catch (error) { return (error as NodeJS.ErrnoException).code === "ESRCH" ? { state: "absent", pid } : unknown; }
  } catch { return unknown; }
}

/** `ps -o etime=`の「[[日-]時:]分:秒」を秒にする。 */
export function parsePosixElapsed(value: string): number | null {
  const match = /^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)$/.exec(value.trim());
  if (!match) return null;
  return Number(match[1] ?? 0) * 86400 + Number(match[2] ?? 0) * 3600 + Number(match[3]) * 60 + Number(match[4]);
}

/**
 * processが始まってからの秒数。process表に無ければnull。OSへ照会できなかった時は例外にする。
 * 開始時刻でなく経過で返す。POSIXのpsが出す開始時刻は、time zoneの設定と時計合わせで読みが変わる。
 */
export function processElapsedSeconds(pid: number): number | null {
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new AitermError("Invalid pid in process query", 2);
  if (isWin) {
    const row = readProcessIdentities([pid])[0];
    if (!row) return null;
    if (row.started_identity === null) throw new AitermError("Cannot get the process start time", 2);
    return Math.max(0, (Date.now() - Date.parse(row.started_identity)) / 1000);
  }
  const result = spawnSync(POSIX_PS, [...POSIX_ELAPSED_ARGS, String(pid)], {
    encoding: "utf8", env: { ...process.env, LC_ALL: "C" }, timeout: 10000,
  });
  const text = (result.stdout ?? "").trim();
  // 該当するprocessが無い時、psは何も出さずstatus 1で終わる。
  if (result.error || (result.status !== 0 && !(result.status === 1 && !text))) throw processReadError("elapsed", result);
  if (!text) return null;
  const elapsed = parsePosixElapsed(text);
  if (elapsed === null) throw new AitermError("Unrecognized process elapsed time format", 2);
  return elapsed;
}

// Windowsの親PIDは親の終了後も残り、別processへ再利用される。子より後に始まったprocessは
// 本当の親ではないので、親子関係として辿らない（辿ると循環や無関係なprocessの混入が起きる）。
export function parentProcess(row: RuntimeProcess, byPid: Map<number, RuntimeProcess>): RuntimeProcess | undefined {
  const parent = byPid.get(row.parent_pid);
  if (!parent || parent.pid === row.pid) return undefined;
  const parentStart = Date.parse(parent.started_identity);
  const childStart = Date.parse(row.started_identity);
  return Number.isFinite(parentStart) && Number.isFinite(childStart) && parentStart > childStart ? undefined : parent;
}

export function processSubtree(rows: RuntimeProcess[], rootPid: number): RuntimeProcess[] {
  const byPid = new Map(rows.map(row => [row.pid, row]));
  const selected = new Set([rootPid]);
  for (let changed = true; changed;) {
    changed = false;
    for (const row of rows) {
      if (!selected.has(row.pid) && selected.has(row.parent_pid) && parentProcess(row, byPid)) {
        selected.add(row.pid);
        changed = true;
      }
    }
  }
  return rows.filter(row => selected.has(row.pid));
}

// Windows console plumbing that a shell's ConPTY can parent; it is never the command the user runs.
const CONSOLE_PLUMBING = new Set(["conhost", "openconsole", "csrss", "dwm", "services", "svchost", "wininit", "winlogon", "runtimebroker"]);

/** One row of `aiterm-process-start.exe --foreground`: every live process, from the system list alone. */
export interface ForegroundRow { pid: number; parent_pid: number; create: bigint; name: string }

const imageName = (name: string) => name.replace(/^.*[\\/]/, "").replace(/\.exe$/i, "").toLowerCase();

/** The foreground command of a Windows pane: below pane_pid, the newest genuine non-plumbing child at each level.
 * A genuine child was born no earlier than its parent; an older one only names a recycled pid (psmux 3.3.8 fell for that).
 * "" when pane_pid is not in the list. */
export function windowsForegroundName(rows: ForegroundRow[], panePid: number): string {
  let current = rows.find(row => row.pid === panePid);
  const seen = new Set<number>();
  for (let depth = 0; current && depth < 64; depth++) {
    seen.add(current.pid);
    const at = current;
    const next = rows
      .filter(row => row.parent_pid === at.pid && row.pid !== at.pid && !seen.has(row.pid) && row.create >= at.create
        && !CONSOLE_PLUMBING.has(imageName(row.name)))
      .reduce<ForegroundRow | undefined>((best, row) =>
        !best || row.create > best.create || row.create === best.create && row.pid > best.pid ? row : best, undefined);
    if (!next) break;
    current = next;
  }
  return current ? imageName(current.name) : "";
}

export function parseForegroundRows(text: string): ForegroundRow[] {
  const rows: unknown = JSON.parse(text);
  if (!Array.isArray(rows)) throw new AitermError("Windows foreground list is not an array", 2);
  return rows.map(row => {
    if (!row || !Number.isSafeInteger(row.pid) || !Number.isSafeInteger(row.parent_pid)
      || typeof row.name !== "string" || typeof row.create !== "string" || !/^\d+$/.test(row.create))
      throw new AitermError("Invalid fields in the Windows foreground list", 2);
    return { pid: row.pid, parent_pid: row.parent_pid, create: BigInt(row.create), name: row.name };
  });
}

/** Foreground names of the given `#{pane_pid}` texts from one helper read (no PowerShell). "" for an empty/non-positive
 * pid or a failed read: never a guessed shell. */
export function windowsPaneForegrounds(panePids: string[]): string[] {
  const pids = panePids.map(text => /^\s*\d+\s*$/.test(text) ? Number(text) : 0);
  if (!pids.some(pid => pid > 0)) return pids.map(() => "");
  try {
    const result = spawnSync(windowsProcessHelper(), ["--foreground"],
      { encoding: "utf8", timeout: 15000, maxBuffer: 16 * 1024 * 1024, windowsHide: true });
    if (result.error || result.status !== 0) return pids.map(() => "");
    const rows = parseForegroundRows(result.stdout);
    return pids.map(pid => pid > 0 ? windowsForegroundName(rows, pid) : "");
  } catch { return pids.map(() => ""); }
}

export const windowsPaneForeground = (panePid: string): string => windowsPaneForegrounds([panePid])[0];

export function backgroundProcesses(rows: RuntimeProcess[], root: RuntimeProcess): RuntimeProcess[] {
  // 起動時の足場processを除く既存契約。pane開始から60秒以上後に生成された子孫だけを集計する。
  const rootStart = Date.parse(root.started_identity);
  if (!Number.isFinite(rootStart)) throw new AitermError("Cannot interpret the pane start time", 2);
  return rows.filter(row => {
    const started = Date.parse(row.started_identity);
    if (!Number.isFinite(started)) throw new AitermError("Cannot interpret the process start time", 2);
    return started - rootStart >= 60_000;
  });
}

/** Which pids share this process's PID namespace. A Linux process table also lists same-uid processes inside containers, which
 * belong to the Aiterm in there: a pid matches only when both namespaces are read and equal. Other OS tables never list them. */
export function pidNamespaceFilter(platform: NodeJS.Platform = process.platform, readlink: (file: string) => string = file => fs.readlinkSync(file)): (pid: number) => boolean {
  if (platform !== "linux") return () => true;
  const read = (pid: number | "self") => {
    try {
      const domain = readlink(`/proc/${pid}/ns/pid`);
      return /^pid:\[\d+\]$/u.test(domain) ? domain : null;
    } catch { return null; }
  };
  const own = read("self");
  return pid => own !== null && read(pid) === own;
}

/** Official native registries use Linux boot ticks and a PID namespace.
 * Other OS registry birth formats require their own accepted adapter. */
export function readLinuxProcessRegistrationIdentity(pid:number): {procStart:string;pidDomain:string}|null {
  if(process.platform!=="linux")return null;
  try{
    const start=processStartIdentity(pid,"linux");
    const domain=fs.readlinkSync(`/proc/${pid}/ns/pid`);
    if(!start?.startsWith("linux:")||!/^pid:\[\d+\]$/u.test(domain))return null;
    return {procStart:start.slice(6),pidDomain:`linux::${domain}`};
  }catch{return null;}
}

/** Claude Code's sessions/<pid>.json birth and pid domain, measured on 2.1.322.
 * linux: the Linux registry identity above. darwin: `LC_ALL=C TZ=UTC ps -o lstart=` trimmed, domain "darwin".
 * win32: process creation FILETIME (UTC, 100 ns since 1601) as decimal, domain "win32:" + lower-case hostname. */
export function claudeRegistrationIdentity(platform: NodeJS.Platform, start: string | null, hostname: string): {procStart:string;pidDomain:string}|null {
  if (!start) return null;
  if (platform === "darwin") return {procStart:start,pidDomain:"darwin"};
  // processStartIdentity("win32") gives .NET UTC ticks (since 0001); FILETIME = ticks - ticks(1601-01-01).
  const ticks = /^win32:(\d+)$/u.exec(start)?.[1];
  if (platform === "win32" && ticks && hostname) {
    const filetime = BigInt(ticks) - 504911232000000000n;
    return filetime > 0n ? {procStart:filetime.toString(),pidDomain:`win32:${hostname.toLowerCase()}`} : null;
  }
  return null;
}
export function readClaudeRegistrationIdentity(pid: number): {procStart:string;pidDomain:string}|null {
  if (process.platform === "linux") return readLinuxProcessRegistrationIdentity(pid);
  if (process.platform === "win32") return claudeRegistrationIdentity("win32", processStartIdentity(pid, "win32"), os.hostname());
  if (process.platform !== "darwin" || !Number.isInteger(pid) || pid < 1) return null;
  const result = spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], {
    encoding: "utf8", timeout: 1000, maxBuffer: 4096, env: { ...process.env, LC_ALL: "C", TZ: "UTC" } });
  return claudeRegistrationIdentity("darwin", result.status === 0 ? (result.stdout ?? "").trim() : null, os.hostname());
}

/** A detached seat clock sleeps in the native shell; exit 75 retries admission without keeping Node resident. */
export function idleClockCommand(delayMs: number, executable: string, args: string[], windows = isWin): { executable: string; args: string[] } {
  if (!Number.isFinite(delayMs) || !executable || [executable, ...args].some(value => value.includes("\0")))
    throw new Error("invalid_delayed_process");
  const seconds = Math.min(86_400, Math.max(1, Math.ceil(delayMs / 1000)));
  if (!windows) return { executable: "/bin/sh", args: ["-c",
    'aiterm_delay=$1; shift; sleep "$aiterm_delay" || exit; while :; do "$@"; aiterm_status=$?; [ "$aiterm_status" -eq 75 ] || exit "$aiterm_status"; sleep 60 || exit; done',
    "aiterm-idle-clock", String(seconds), executable, ...args] };
  const quote = powershellLiteral;
  const script = `$ErrorActionPreference='Stop'; Start-Sleep -Seconds ${seconds}; do { & ${[executable, ...args].map(quote).join(" ")}; if ($null -eq $LASTEXITCODE) { exit 2 }; $aiterm_status=$LASTEXITCODE; if ($aiterm_status -eq 75) { Start-Sleep -Seconds 60 } } while ($aiterm_status -eq 75); exit $aiterm_status`;
  return { executable: resolveWindowsPowerShell7(), args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand",
    Buffer.from(script, "utf16le").toString("base64")] };
}
