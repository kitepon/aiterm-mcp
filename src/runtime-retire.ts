// a482r: after a runtime swap or an npm update, seats whose aiterm-mcp / claude-machine-host started before it still run the old code.
// This hibernates the idle ones (the next delivery wakes them with the new code) and reports the rest. docs/architecture/setup-update.md.
import { lstatSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pidNamespaceFilter, processIdentity, processSubtree, readRuntimeProcesses, signalRuntimeProcess, type NativeProcessIdentity, type RuntimeProcess } from "./process-runtime.js";
import { isWin, unreadPsmuxSessions } from "./tmux-runtime.js";
import { PaneReadFailure } from "./errors.js";

export type SeatRetireOutcome = "hibernated" | "busy" | "unavailable" | "ended" | "caller_in_seat";
export interface RetireResult {
  schema: "aiterm.retire-stale.v1";
  since: string;
  seats: { session_id: string; outcome: SeatRetireOutcome; reason?: string }[];
  ended_servers: number;
}
export interface RetireDeps {
  rows(): RuntimeProcess[];
  /** Live native sessions with their pane process (null when unresolved). `unread`: the seat's server did not answer. */
  seats(): { session_id: string; pane: NativeProcessIdentity | null; agent: boolean; unread?: boolean }[];
  hibernate(session: string): Promise<void>;
  signal(target: NativeProcessIdentity): void;
  now(): number;
  selfPid: number;
  /** Whether the pid is in this process's PID namespace; a server that is not is never ended. */
  samePidNamespace(pid: number): boolean;
  /** How this OS splits a process command line. Absent: on whitespace (POSIX). */
  argv?(command: string): string[];
}

const SERVER_ENTRY = /(?:^|[/\\])(?:aiterm-mcp(?:\.cmd)?|aiterm-mcp[/\\]dist[/\\]index\.js)$/u;
const MACHINE_HOST_ENTRY = /(?:^|[/\\])claude-machine-host\.js$/u;
const posixArgv = (value: string) => value.trim().split(/\s+/u);

/** The program is the command itself, or node running it (POSIX: a path with spaces is never matched). */
function runsEntry(entries: RegExp[], command: string, argv: (command: string) => string[]): boolean {
  const tokens = argv(command);
  const entry = (token: string) => entries.some(pattern => pattern.test(token));
  return entry(tokens[0]) || (/(?:^|[/\\])node(?:\.[Ee][Xx][Ee])?$/u.test(tokens[0]) && tokens.slice(1, 5).some(entry));
}

/** An Aiterm server or machine host. */
export function isAitermEntry(command: string, argv: (command: string) => string[] = posixArgv): boolean {
  return runsEntry([SERVER_ENTRY, MACHINE_HOST_ENTRY], command, argv);
}

const WARM_MAX_AGE_MS = 15 * 60_000; // remote.ts keeps a warm session 10 minutes; an older server outside every seat is not serving a call

export async function retireStale(sinceMs: number, force: boolean, deps: RetireDeps): Promise<RetireResult> {
  const result: RetireResult = { schema: "aiterm.retire-stale.v1", since: new Date(sinceMs).toISOString(), seats: [], ended_servers: 0 };
  const rows = deps.rows();
  const byPid = new Map(rows.map(row => [row.pid, row]));
  const self = new Set<number>();
  for (let row = byPid.get(deps.selfPid); row && !self.has(row.pid); row = byPid.get(row.parent_pid)) self.add(row.pid);
  const stale = (row: RuntimeProcess) => isAitermEntry(row.command, deps.argv) && Date.parse(row.started_identity) < sinceMs;
  const owned = new Set<number>();
  let unread = false;
  for (const seat of deps.seats()) {
    if (seat.unread) unread = true;
    if (!seat.pane) continue;
    const subtree = processSubtree(rows, seat.pane.pid);
    for (const row of subtree) owned.add(row.pid);
    const old = subtree.filter(stale);
    if (!seat.agent || old.length === 0) continue;
    if (subtree.some(row => self.has(row.pid))) { result.seats.push({ session_id: seat.session_id, outcome: "caller_in_seat" }); continue; }
    try { await deps.hibernate(seat.session_id); result.seats.push({ session_id: seat.session_id, outcome: "hibernated" }); continue; }
    catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      const [, code, reason] = /^(AGENT_[A-Z_]+): ([a-z_]+)/u.exec(text) ?? [];
      const kept = { session_id: seat.session_id, outcome: (code === "AGENT_BUSY" ? "busy" : "unavailable") as SeatRetireOutcome, reason: reason ?? text.slice(0, 120) };
      if (!force) { result.seats.push(kept); continue; }
    }
    // --force: the stale processes end; a machine seat's host stops its claude too, and the seat is `exited` until the next delivery wakes it.
    for (const row of old) deps.signal(processIdentity(row));
    result.seats.push({ session_id: seat.session_id, outcome: "ended" });
  }
  // An unread seat's processes cannot be told from leftovers, so no server is ended this time.
  // Only servers: a machine host outside the listed seats may be a live seat of another multiplexer, and ending it loses the turn.
  for (const row of unread ? [] : rows) {
    if (owned.has(row.pid) || self.has(row.pid) || !stale(row) || deps.now() - Date.parse(row.started_identity) < WARM_MAX_AGE_MS) continue;
    if (!runsEntry([SERVER_ENTRY], row.command, deps.argv ?? posixArgv) || !deps.samePidNamespace(row.pid)) continue;
    deps.signal(processIdentity(row));
    result.ended_servers++;
  }
  return result;
}

/** When the running code became the active one: provision's ACTIVATED (epoch seconds first), else the ctime of the `active` link (POSIX), else of `current`. */
export function activationMs(root = path.join(os.homedir(), ".aiterm", "runtime")): number {
  try {
    const seconds = Number(readFileSync(path.join(root, "ACTIVATED"), "utf8").split(/\s+/u)[0]);
    if (Number.isFinite(seconds) && seconds > 0) return seconds * 1000;
  } catch { /* an older provision wrote none */ }
  try { return lstatSync(path.join(root, "active")).ctimeMs; } catch { /* a terminal provisioned by an older Aiterm, or Windows */ }
  return lstatSync(path.join(root, "current")).ctimeMs;
}

export async function retireStaleHere(sinceMs: number, force: boolean): Promise<RetireResult> {
  const core = await import("./core.js");
  return retireStale(sinceMs, force, {
    rows: () => readRuntimeProcesses(false),
    argv: isWin ? core.windowsCommandLineArgv : undefined,
    seats: () => {
      const listed = core.listSessionsResult().sessions.map(row => row.session_id);
      return [...listed.map(session_id => {
        // One seat that cannot be observed leaves only itself out; it is not a reason to skip the others.
        try { return { session_id, pane: core.observeSession(session_id).pane_process, agent: core.isAgentSession(session_id) }; }
        catch (error) { return { session_id, pane: null, agent: false, unread: isWin && error instanceof PaneReadFailure }; }
      }), ...unreadPsmuxSessions(listed).map(session_id => ({ session_id, pane: null, agent: false, unread: true }))];
    },
    hibernate: async session => { await core.hibernateAgentSession(session); },
    signal: target => signalRuntimeProcess(target, isWin ? "SIGKILL" : "SIGTERM", false),
    now: Date.now, selfPid: process.pid, samePidNamespace: pidNamespaceFilter(),
  });
}
