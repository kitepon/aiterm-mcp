import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readProcessIdentities, readProcessIdentitiesAsync, idleClockCommand, signalRuntimeProcess } from "./process-runtime.js";
import { resolveWindowsPowerShell7 } from "./windows-powershell.js";
import { liveNodeExecutable } from "./live-node.js";
import { readAgentIdleClock, readAgentResumeNative, writeAgentIdleClock, type AgentIdleClock } from "./agent-lifecycle.js";
import { ensureStateRoot, type AgentMetadata } from "./agent-shared.js";
import type { IdleCheckResult } from "./agent-idle.js";
import { powershellLiteral } from "./powershell-quote.js";
import { loadMachine } from "./state-machine.js";

const clockState = loadMachine(new URL("./agent-idle-clock.machine.json", import.meta.url));

// Test fixtures drive the controller explicitly, without arming unattended timers.
export const AGENT_IDLE_ENABLED = !process.env.NODE_TEST_CONTEXT;
const CLI = fileURLToPath(new URL("./agent-idle-cli.js", import.meta.url));
/**
 * A seat that is not due (turn running, attached, resume needs launch values...) is looked at again after this long. Every look starts
 * a Node checker (~0.5 CPU-second), so 60 s across ~60 seats cost ~0.3 core (incident runtime-supervisor-cpu, 2026-11-26).
 * Five minutes loses nothing: due_at is anchor + 30 min from the recorded turn end, so a late look still hibernates on time; only a
 * seat that becomes eligible for a non-time reason (detached, background work done) waits up to this long longer.
 */
export const IDLE_CLOCK_POLL_MS = 300_000;
export function idleClockDeadline(result: IdleCheckResult, now: number): number | null {
  if (result.outcome === "hibernated" || result.outcome === "unconfirmed" || ["dead", "missing"].includes(result.reason)) return null;
  return result.due_at !== null && result.due_at > now ? result.due_at : now + IDLE_CLOCK_POLL_MS;
}
async function detached(command: { executable: string; args: string[] }): Promise<AgentIdleClock["owner"]> {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith("AITERM_AGENT_")) delete env[key];
  if (process.platform === "win32") {
    // PowerShell needs CREATE_NO_WINDOW: DETACHED_PROCESS skips execution, inherited consoles die with the caller.
    const quote = powershellLiteral;
    const directory = mkdtempSync(join(ensureStateRoot(), "idle-start-")), receipt = join(directory, "owner.json");
    try {
      const script = `$ErrorActionPreference='Stop'; $s=[Diagnostics.ProcessStartInfo]::new(${quote(command.executable)}); $s.UseShellExecute=$false; $s.CreateNoWindow=$true; foreach($a in @(${command.args.map(quote).join(",")})){$s.ArgumentList.Add($a)}; $p=[Diagnostics.Process]::Start($s); try { $owner=[ordered]@{pid=$p.Id;started_identity=$p.StartTime.ToUniversalTime().ToString('o')} | ConvertTo-Json -Compress; [IO.File]::WriteAllText(${quote(receipt)},$owner) } catch { $p.Kill(); throw }`;
      // The sleeper must inherit null handles, not pipes that keep this one-shot launcher waiting.
      const result = spawnSync(resolveWindowsPowerShell7(), ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand",
        Buffer.from(script, "utf16le").toString("base64")], { stdio: "ignore", env, windowsHide: true, timeout: 10_000 });
      if (result.error || result.status !== 0) throw new Error("idle_clock_start_failed");
      const owner = JSON.parse(readFileSync(receipt, "utf8"));
      if (!Number.isSafeInteger(owner?.pid) || owner.pid <= 1 || typeof owner.started_identity !== "string"
        || !Number.isFinite(Date.parse(owner.started_identity))) throw new Error("idle_clock_owner_unconfirmed");
      return { pid: owner.pid, started_identity: new Date(owner.started_identity).toISOString() };
    } finally { rmSync(directory, { recursive: true, force: true }); }
  }
  const child = spawn(command.executable, command.args, { stdio: "ignore", detached: true, env });
  child.unref();
  await new Promise<void>((resolve, reject) => { child.once("spawn", resolve); child.once("error", reject); });
  const owner = child.pid === undefined ? undefined : (await readProcessIdentitiesAsync([child.pid])).find(row => row.pid === child.pid);
  if (!owner?.started_identity) { if (child.exitCode === null) child.kill(); throw new Error("idle_clock_owner_unconfirmed"); }
  return { pid: owner.pid, started_identity: owner.started_identity };
}
export function isAgentIdleClockOwner(clock: AgentIdleClock): boolean {
  return [process.pid, process.ppid].includes(clock.owner.pid) && readProcessIdentities([clock.owner.pid])
    .some(row => row.started_identity === clock.owner.started_identity);
}
/** A closed seat's sleep worker ends with it; the caller's own clock (its checker or that checker's sh) is left alone. */
export function endAgentIdleClock(clock: AgentIdleClock): void {
  const { pid, started_identity } = clock.owner;
  if ([process.pid, process.ppid].includes(pid)) return;
  const end = (rows: { started_identity: string | null }[]) => {
    if (!rows.some(row => row.started_identity === started_identity)) return;
    // POSIX workers are spawned detached (setsid), so the owner leads a group holding its sleep and any waking checker.
    const windows = process.platform === "win32";
    signalRuntimeProcess({ pid, started_identity, process_group_id: pid, argv_digest: "" }, windows ? "SIGKILL" : "SIGTERM", !windows);
  };
  if (process.platform !== "darwin") return end(readProcessIdentities([pid]));
  // Seat cleanup is synchronous; macOS reads the owner without blocking it. An unended worker exits at wake: its token is gone.
  void readProcessIdentitiesAsync([pid]).then(end).catch(() => { process.stderr.write("aiterm: idle_clock_state_unconfirmed\n"); });
}
/** Called under the existing seat send lock; the record is not an independent admission. */
export async function armAgentIdleClock(meta: AgentMetadata, anchor: string | null, wakeAt: number,
  replaceToken?: string): Promise<"armed" | "existing" | "superseded"> {
  const previous = readAgentIdleClock(meta);
  if (replaceToken !== undefined && previous?.token !== replaceToken) return "superseded";
  const state = !previous ? "absent" : replaceToken !== undefined || (await readProcessIdentitiesAsync([previous.owner.pid]))
    .some(row => row.started_identity === previous.owner.started_identity) ? "armed" : "orphaned";
  if (!clockState(state, replaceToken === undefined ? "ARM" : "REARM")) return "existing";
  const token = randomBytes(16).toString("hex");
  const owner = await detached(idleClockCommand(wakeAt - Date.now(), liveNodeExecutable(), [CLI,
    "--session", meta.aiterm_session, "--launch", meta.launch_id, "--clock", token]));
  try {
    const clock: AgentIdleClock = { schema: "aiterm.agent-idle-clock.v1", launch_id: meta.launch_id,
      token, owner: { pid: owner.pid, started_identity: owner.started_identity }, anchor, wake_at: new Date(wakeAt).toISOString() };
    writeAgentIdleClock(meta, clock);
    return "armed";
  } catch (error) {
    // Only this newly spawned sleeper is ours; an older or uncertain owner is never killed.
    if ((await readProcessIdentitiesAsync([owner.pid])).some(row => row.started_identity === owner.started_identity))
      signalRuntimeProcess({ ...owner, process_group_id: null, argv_digest: "" }, "SIGKILL", false);
    throw error;
  }
}
export function requestAgentIdleClock(session: string, launchId: string): void {
  requestAgentIdleClocks([{ session, launchId }]);
}
/**
 * A sweep must not start a checker per sweep for a seat whose check ends unarmed (a pane left at bash after its harness died: the
 * checker retires the clock, so the next sweep finds no owner again, a496e). Each seat waits twice as long as last time (1 min up to
 * 10 min) until an owner is alive again, and one sweep starts at most a few checkers so a restart does not spawn them all at once.
 */
const SWEEP_RETRY_MIN_MS = 60_000, SWEEP_RETRY_MAX_MS = 600_000, SWEEP_STARTS_PER_CALL = 4;
const sweepRetry = new Map<string, { until: number; wait: number }>();
/** Starts a checker for each seat whose clock owner is gone; every owner is confirmed with one process read. */
export function requestAgentIdleClocks(seats: { session: string; launchId: string }[], o: { sweep?: boolean } = {}): void {
  if (!AGENT_IDLE_ENABLED) return;
  const wanted: { session: string; launchId: string; clock: AgentIdleClock | null }[] = [];
  for (const { session, launchId } of seats) {
    try {
      if (!readAgentResumeNative({ aiterm_session: session, launch_id: launchId })) continue;
      wanted.push({ session, launchId, clock: readAgentIdleClock({ aiterm_session: session, launch_id: launchId }) });
    } catch { process.stderr.write("aiterm: idle_clock_state_unconfirmed\n"); }
  }
  const owners = wanted.flatMap(seat => seat.clock ? [seat.clock.owner.pid] : []);
  const start = (rows: { pid: number; started_identity: string | null }[]) => {
  const alive = new Set(rows.map(row => `${row.pid}:${row.started_identity}`));
  const now = Date.now(), seen = new Set<string>();
  let started = 0;
  for (const { session, launchId, clock } of wanted) {
    const key = `${session}:${launchId}`;
    seen.add(key);
    if (clock && alive.has(`${clock.owner.pid}:${clock.owner.started_identity}`)) { sweepRetry.delete(key); continue; }
    if (o.sweep) {
      const previous = sweepRetry.get(key);
      if (previous && now < previous.until || started >= SWEEP_STARTS_PER_CALL) continue;
      const wait = previous ? Math.min(previous.wait * 2, SWEEP_RETRY_MAX_MS) : SWEEP_RETRY_MIN_MS;
      sweepRetry.set(key, { until: now + wait, wait });
      started++;
    }
    void detached(idleClockCommand(0, liveNodeExecutable(), [CLI, "--session", session, "--launch", launchId]))
      .catch(() => { process.stderr.write("aiterm: idle_clock_start_failed\n"); });
  }
  if (o.sweep) for (const key of sweepRetry.keys()) if (!seen.has(key)) sweepRetry.delete(key);
  };
  const unconfirmed = () => { process.stderr.write("aiterm: idle_clock_state_unconfirmed\n"); };
  // macOS reads the owners without blocking the caller (pty_list and launch sweep from the server).
  if (process.platform === "darwin" && owners.length) { void readProcessIdentitiesAsync(owners).then(start).catch(unconfirmed); return; }
  let rows: { pid: number; started_identity: string | null }[];
  try { rows = owners.length ? readProcessIdentities(owners) : []; }
  catch { unconfirmed(); return; }
  start(rows);
}
