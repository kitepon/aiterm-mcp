// OS process birth identity, shared by native ownership and runtime store.
import * as fs from "node:fs";
import {spawnSync, type SpawnSyncReturns} from "node:child_process";
import {resolveWindowsPowerShell7} from "./windows-powershell.js";

/** OS error code of a failed spawn or read, from a fixed list: native messages can contain argv and credentials. */
export function safeErrorCode(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code && ["ETIMEDOUT", "ENOBUFS", "EAGAIN", "ENOENT", "EACCES", "ENOMEM", "EMFILE", "ENFILE", "E2BIG", "EPERM"].includes(code) ? code : "UNKNOWN";
}

/** `detail` says why `start` is null (never argv, stderr or env). */
export type ProcessStart = { start: string | null; detail: string | null };
const found = (start: string): ProcessStart => ({ start, detail: null });
const lost = (detail: string): ProcessStart => ({ start: null, detail });
const spawnDetail = (result: SpawnSyncReturns<string>): string => [
  result.error ? `code=${safeErrorCode(result.error)}` : null, result.signal ? `signal=${result.signal}` : null,
  result.status ? `status=${result.status}` : null, `stdout_bytes=${Buffer.byteLength(result.stdout ?? "")}`,
].filter(Boolean).join(" ");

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
    // One ps for all pids. Absent pids are dropped first: macOS ps fails the whole list on an out-of-range pid.
    const present = wanted.filter(pid => {
      try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
    });
    const listed = present.length ? spawnSync("/bin/ps", ["-o", "pid=,lstart=", "-p", present.join(",")], {
      encoding: "utf8", timeout: timeoutMs, maxBuffer: 64 * 1024, env: { ...process.env, LC_ALL: "C" },
    }) : null;
    const lines = (listed?.status === 0 ? listed.stdout ?? "" : "").split("\n").filter(line => line.trim());
    const births = new Map(lines.flatMap(line => {
      const match = /^\s*(\d+)\s+(.*\S)/.exec(line);
      return match ? [[Number(match[1]), `${platform}:${match[2]}`] as const] : [];
    }));
    return pids.map(pid => {
      const start = births.get(pid);
      if (start) return found(start);
      if (!listed || !present.includes(pid)) return lost("missing_pid");
      if (listed.status !== 0) return lost(spawnDetail(listed));
      return lost(births.size < lines.length ? `parse_failed stdout_bytes=${Buffer.byteLength(listed.stdout)}` : "missing_pid");
    });
  }
  const script = "$rows=@(foreach($id in ($env:AITERMMCP_PROCESS_IDS -split ',')){ $start=$null; try { $p=Get-Process -Id ([int]$id) -ErrorAction Stop; $start=$p.StartTime.ToUniversalTime().Ticks.ToString() } catch {}; [ordered]@{pid=[int]$id;start=$start} }); ConvertTo-Json -InputObject $rows -Compress";
  const result = spawnSync(resolveWindowsPowerShell7(), ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], {
    encoding: "utf8", timeout: timeoutMs, maxBuffer: 4096, windowsHide: true,
    env: { ...process.env, AITERMMCP_PROCESS_IDS: wanted.join(",") },
  });
  if (result.status !== 0) return pids.map(() => lost(spawnDetail(result)));
  let rows: unknown;
  try { rows = JSON.parse(result.stdout ?? ""); } catch { rows = null; }
  if (!Array.isArray(rows) || rows.length !== wanted.length
    || rows.some((row, i) => !row || row.pid !== wanted[i]
      || row.start !== null && (typeof row.start !== "string" || !/^\d+$/.test(row.start))))
    return pids.map(() => lost(`parse_failed stdout_bytes=${Buffer.byteLength(result.stdout ?? "")}`));
  const starts = new Map(rows.map(row => [row.pid, row.start as string | null]));
  return pids.map(pid => { const start = starts.get(pid); return start ? found(`win32:${start}`) : lost("missing_pid"); });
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
