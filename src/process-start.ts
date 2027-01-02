// OS process birth identity, shared by native ownership and runtime store.
import * as fs from "node:fs";
import {spawnSync, type SpawnSyncReturns} from "node:child_process";
import {fileURLToPath} from "node:url";
import {spawnCollect} from "./spawn-collect.js";

/** OS error code of a failed spawn or read, from a fixed list: native messages can contain argv and credentials. */
export function safeErrorCode(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code && ["ETIMEDOUT", "ENOBUFS", "EAGAIN", "ENOENT", "EACCES", "ENOMEM", "EMFILE", "ENFILE", "E2BIG", "EPERM"].includes(code) ? code : "UNKNOWN";
}

/** `detail` says why `start` is null (never argv, stderr or env). `unanswered`: the probe itself gave no reply (timeout, signal, spawn failure). */
export type ProcessStart = { start: string | null; detail: string | null; unanswered?: true };
const found = (start: string): ProcessStart => ({ start, detail: null });
const lost = (detail: string): ProcessStart => ({ start: null, detail });
const failed = (result: SpawnSyncReturns<string>): ProcessStart =>
  ({ ...lost(spawnDetail(result)), ...(result.error || result.signal ? { unanswered: true as const } : {}) });
const spawnDetail = (result: SpawnSyncReturns<string>): string => [
  result.error ? `code=${safeErrorCode(result.error)}` : null, result.signal ? `signal=${result.signal}` : null,
  result.status ? `status=${result.status}` : null, `stdout_bytes=${Buffer.byteLength(result.stdout ?? "")}`,
].filter(Boolean).join(" ");

// One ps for all pids. Absent pids are dropped first: macOS ps fails the whole list on an out-of-range pid.
const presentPids = (wanted: number[]) => wanted.filter(pid => {
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
});
const psStartArgs = (present: number[]) => ["-o", "pid=,lstart=", "-p", present.join(",")];
const psStartOptions = (timeoutMs: number) => ({ encoding: "utf8" as const, timeout: timeoutMs, maxBuffer: 64 * 1024, env: { ...process.env, LC_ALL: "C" } });
function posixStarts(pids: number[], platform: NodeJS.Platform, present: number[], listed: SpawnSyncReturns<string> | null): ProcessStart[] {
  const lines = (listed?.status === 0 ? listed.stdout ?? "" : "").split("\n").filter(line => line.trim());
  const births = new Map(lines.flatMap(line => {
    const match = /^\s*(\d+)\s+(.*\S)/.exec(line);
    return match ? [[Number(match[1]), `${platform}:${match[2]}`] as const] : [];
  }));
  return pids.map(pid => {
    const start = births.get(pid);
    if (start) return found(start);
    if (!listed || !present.includes(pid)) return lost("missing_pid");
    if (listed.status !== 0) return failed(listed);
    return lost(births.size < lines.length ? `parse_failed stdout_bytes=${Buffer.byteLength(listed.stdout)}` : "missing_pid");
  });
}

/** readProcessStarts without blocking the event loop on macOS; the other OSes read as before. */
export async function readProcessStartsAsync(pids: number[], platform: NodeJS.Platform, timeoutMs = 10000): Promise<ProcessStart[]> {
  if (platform !== "darwin") return readProcessStarts(pids, platform, timeoutMs);
  const present = presentPids([...new Set(pids.filter(pid => Number.isSafeInteger(pid) && pid > 0))]);
  const listed = present.length ? await spawnCollect("/bin/ps", psStartArgs(present), psStartOptions(timeoutMs)) : null;
  return posixStarts(pids, platform, present, listed);
}

/** The bundled helper that reads Windows processes, so no read waits for PowerShell to start. */
export function windowsProcessHelper(): string {
  return fileURLToPath(new URL(`../native/process-start/win32-${process.arch === "arm64" ? "arm64" : "x64"}/aiterm-process-start.exe`, import.meta.url));
}

export function readProcessStarts(pids: number[], platform: NodeJS.Platform, timeoutMs = 10000): ProcessStart[] {
  if (platform === "linux") return pids.map(pid => {
    if (!Number.isInteger(pid) || pid < 1) return lost("missing_pid");
    try {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      return fields[19] ? found(`linux:${fields[19]}`) : lost("parse_failed");
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      return lost(code === "ENOENT" || code === "ESRCH" ? "missing_pid" : `code=${safeErrorCode(error)}`);
    }
  });
  const wanted = [...new Set(pids.filter(pid => Number.isSafeInteger(pid) && pid > 0))];
  if (!wanted.length) return pids.map(() => lost("missing_pid"));
  if (platform !== "win32") {
    const present = presentPids(wanted);
    const listed = present.length ? spawnSync("/bin/ps", psStartArgs(present), psStartOptions(timeoutMs)) : null;
    return posixStarts(pids, platform, present, listed);
  }
  // Native helper instead of PowerShell: a cold pwsh start per read cost several seconds on every launch.
  const result = spawnSync(windowsProcessHelper(), wanted.map(String), { encoding: "utf8", timeout: timeoutMs, maxBuffer: 4096, windowsHide: true });
  if (result.status !== 0) return pids.map(() => failed(result));
  let rows: unknown;
  try { rows = JSON.parse(result.stdout ?? ""); } catch { rows = null; }
  if (!Array.isArray(rows) || rows.length !== wanted.length
    || rows.some((row, i) => !row || row.pid !== wanted[i]
      || row.code !== undefined && (row.start !== null || row.code !== "EACCES" && row.code !== "UNKNOWN")
      || row.start !== null && (typeof row.start !== "string" || !/^\d+$/.test(row.start))))
    return pids.map(() => lost(`parse_failed stdout_bytes=${Buffer.byteLength(result.stdout ?? "")}`));
  const byPid = new Map((rows as { pid: number; start: string | null; code?: string }[]).map(row => [row.pid, row]));
  return pids.map(pid => {
    const row = byPid.get(pid);
    return row?.start ? found(`win32:${row.start}`) : lost(row?.code ? `code=${row.code}` : "missing_pid");
  });
}

export function processStartIdentities(pids: number[], platform: NodeJS.Platform, timeoutMs = 10000): (string | null)[] {
  return readProcessStarts(pids, platform, timeoutMs).map(read => read.start);
}

export function processStartIdentity(pid: number, platform: NodeJS.Platform, timeoutMs = 10000): string | null {
  if (!Number.isInteger(pid) || pid < 1) return null;
  if (platform === "linux" || platform === "win32") return processStartIdentities([pid], platform, timeoutMs)[0];
  // lstart の日付書式は LC_TIME で変わり、locale の違う観測者間で identity が割れる
  // （caveat: ps-locale-lstart-lc-time-ascii-argv-lc-ctype-digest。Lattice 0.63.4 と同じ固定）
  const result = spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], {
    encoding: "utf8", timeout: timeoutMs, maxBuffer: 4096, env: { ...process.env, LC_ALL: "C" },
  });
  const value = result.status === 0 ? (result.stdout ?? "").trim() : "";
  return value ? `${platform}:${value}` : null;
}
