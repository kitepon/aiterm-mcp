// `pty_list` that waits: held agent rows, and which seat to read again (docs/architecture/seat-changes.md).
import { createHash, randomUUID } from "node:crypto";
import { fileStamp } from "./machine-stream-wait.js";
import { loadMachine } from "./state-machine.js";

const watchNext = loadMachine(new URL("./seat-watch.machine.json", import.meta.url));

export interface WatchRow { session_id: string; harness: string | null; current_command: string; turn?: { state: string } | null; own_work?: OwnWorkCounts; [key: string]: unknown }
interface OwnWorkCounts { processes: number | null; child_results: number | null; tasks: number | null }
/** What of one seat is looked at, looked up again at each of its reads. */
export interface SeatFiles {
  /** state, activity and event files */
  state: string[];
  conversation: string | null;
  /** Where the harness makes a new conversation file; live screen seats only. */
  folder: (() => string) | null;
  /** The turn is read from the screen or the rollout, so a running turn is read again every 5 s. */
  polled: boolean;
  /** The host's own busy / idle, to notice a held turn that contradicts it. */
  busy: boolean | null;
}
export interface SeatRead<R> { observed_at: string; sessions: R[]; unreadable_sessions: string[] }
export interface SeatWatchDeps<R extends WatchRow> {
  /** The list with the asked facts; `only` reads just those seats. */
  read(only?: ReadonlySet<string>): Promise<SeatRead<R>>;
  ownWork: ((names: string[]) => Promise<Map<string, OwnWorkCounts>>) | null;
  /** Stamp of the agents directory. */
  recordsStamp(): string;
  /** Per seat, what its record files are now. */
  records(): Map<string, string>;
  files(name: string): SeatFiles | null;
  /** Pane and host or CLI processes of the named seats. */
  processes(names: string[]): Promise<Map<string, number[]>>;
}
export interface WatchAnswer<R> extends SeatRead<R> { cursor: string; full: boolean; gone: string[] }

const LOOK_MS = 2_000;
const REREAD_MS = 5_000;
const FAST_MS = 15_000;
const IDLE_END_MS = 60_000;
const GONE_KEPT = 1_000;

interface Held<R> {
  row: R; key: string; rev: number;
  files: SeatFiles | null; stamps: string[]; pids: number[];
  readAt: number; fastUntil: number; nullOnce: boolean;
}

const rowKey = ({ attached: _a, width: _w, height: _h, ...rest }: Record<string, unknown>) => JSON.stringify(rest);
const dormant = (row: WatchRow) => row.current_command === "hibernated" || row.current_command === "vanished";
// The folder's path is part of its stamp: Codex's is today's, so the date turning is itself a change.
const watched = (files: SeatFiles | null) => files ? [...files.state, files.conversation, files.folder?.() ?? null] : [];
const stampsOf = (files: SeatFiles | null) => watched(files).map(file => file ? `${file}:${fileStamp(file)}` : "");
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code !== "ESRCH"; } };
const hasWork = (work: OwnWorkCounts | undefined) => !!work && (work.processes !== 0 || work.child_results !== 0 || work.tasks !== 0);

class SeatWatch<R extends WatchRow> {
  private readonly id = randomUUID().replaceAll("-", "").slice(0, 12);
  private seq = 0;
  private seats = new Map<string, Held<R>>();
  private unreadable = new Set<string>();
  private unreadableRev = 0;
  private gone = new Map<string, number>();
  private goneFloor = 0;
  private recordsStamp = "";
  private records = new Map<string, string>();
  private observedAt = "";
  private ownAt = 0;
  private waiters = new Set<(error?: unknown) => void>();
  private calls = 0;
  private lastCall = Date.now();
  private timer: NodeJS.Timeout | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private state = "none";
  get dead(): boolean { return this.state === "ended"; }
  private move(event: "READ_DONE" | "READ_FAILED" | "LOOK_FAILED" | "UNUSED"): void { this.state = watchNext(this.state, event) ?? this.state; }

  constructor(private readonly deps: SeatWatchDeps<R>, private readonly lookMs: number, private readonly end: () => void) {}

  /** One look or full read at a time: each compares with what the one before it left. */
  private serial<T>(body: () => Promise<T>): Promise<T> {
    const run = this.queue.then(body);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private stop(event: "READ_FAILED" | "LOOK_FAILED" | "UNUSED", error?: unknown): void {
    this.move(event);
    clearTimeout(this.timer);
    this.end();
    for (const wake of [...this.waiters]) wake(error);
  }

  private schedule(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      if (!this.calls && Date.now() - this.lastCall >= IDLE_END_MS) { this.stop("UNUSED"); return; }
      this.serial(() => this.look()).then(() => { if (!this.dead) this.schedule(); }, error => this.stop("LOOK_FAILED", error));
    }, this.lookMs);
    this.timer.unref?.();
  }

  private wake(): void { for (const wake of [...this.waiters]) wake(); }

  private since(cursor: string | undefined): number | null {
    const match = /^([a-f0-9]{12})\.(\d+)$/.exec(cursor ?? "");
    if (!match || match[1] !== this.id) return null;
    const at = Number(match[2]);
    return at <= this.seq && at >= this.goneFloor ? at : null;
  }

  async answer(cursor: string | undefined, waitMs: number, signal?: AbortSignal): Promise<WatchAnswer<R>> {
    this.calls++;
    try {
      let at = this.since(cursor);
      if (at === null) {
        const whole = await this.serial(() => this.readAll()).catch(error => { this.stop("READ_FAILED", error); throw error; });
        this.move("READ_DONE");
        if (!this.timer) this.schedule();
        return { ...whole, cursor: `${this.id}.${this.seq}`, full: true, gone: [] };
      }
      const deadline = performance.now() + waitMs;
      for (;;) {
        const sessions = [...this.seats.values()].filter(seat => seat.rev > at!).map(seat => seat.row);
        const gone = [...this.gone].filter(([, rev]) => rev > at!).map(([name]) => name);
        const left = deadline - performance.now();
        if (sessions.length || gone.length || this.unreadableRev > at || left <= 0 || signal?.aborted)
          return { observed_at: this.observedAt, sessions, unreadable_sessions: [...this.unreadable], cursor: `${this.id}.${this.seq}`, full: false, gone };
        await new Promise<void>((resolve, reject) => {
          const done = (error?: unknown) => {
            clearTimeout(timer); signal?.removeEventListener("abort", abort); this.waiters.delete(done);
            if (error) reject(error); else resolve();
          };
          const abort = () => done();
          const timer = setTimeout(done, left);
          signal?.addEventListener("abort", abort, { once: true });
          this.waiters.add(done);
        });
        at = this.since(`${this.id}.${at}`) ?? at;
      }
    } finally { this.calls--; this.lastCall = Date.now(); }
  }

  /** The whole list, fresh: plain terminals are never held, so a full answer cannot come from what is held. */
  private async readAll(): Promise<SeatRead<R>> {
    const stamp = this.deps.recordsStamp(), records = this.deps.records();
    const before = new Map<string, { files: SeatFiles | null; stamps: string[] }>();
    for (const name of records.keys()) if (this.seats.has(name)) before.set(name, this.lookUp(name));
    const result = await this.deps.read();
    this.recordsStamp = stamp; this.records = records;
    const names = new Set([...this.seats.keys(), ...this.unreadable, ...result.sessions.filter(row => row.harness !== null).map(row => row.session_id), ...result.unreadable_sessions]);
    const fresh = await this.apply(names, result, before);
    this.wake(); // another caller may be waiting on this watch with an older cursor
    return { observed_at: result.observed_at, unreadable_sessions: result.unreadable_sessions,
      sessions: result.sessions.map(row => fresh.get(row.session_id)?.row ?? row) };
  }

  private lookUp(name: string): { files: SeatFiles | null; stamps: string[] } {
    const files = this.deps.files(name);
    return { files, stamps: stampsOf(files) };
  }

  /** Takes the rows of `names` from one read. `before` holds stamps taken before the read, so a change during it shows at the next look. */
  private async apply(names: Set<string>, result: SeatRead<R>, before: Map<string, { files: SeatFiles | null; stamps: string[] }>): Promise<Map<string, Held<R>>> {
    const rows = new Map(result.sessions.map(row => [row.session_id, row]));
    const unread = new Set(result.unreadable_sessions);
    const rev = this.seq + 1, now = performance.now();
    let changed = false;
    const live: string[] = [];
    for (const name of names) {
      const held = this.seats.get(name);
      let row = rows.get(name);
      if (unread.has(name)) {
        if (!this.unreadable.has(name)) { this.unreadable.add(name); this.unreadableRev = rev; changed = true; }
        if (held) held.readAt = now;
        continue;
      }
      const wasUnreadable = this.unreadable.delete(name);
      if (wasUnreadable) { this.unreadableRev = rev; changed = true; }
      if (!row) {
        if (this.seats.delete(name) || wasUnreadable) { this.gone.delete(name); this.gone.set(name, rev); changed = true; }
        continue;
      }
      this.gone.delete(name);
      if (row.harness === null) {
        // The record went and the terminal stayed: the row comes once more, then it is a plain terminal.
        if (held && held.row.harness !== null) { held.row = row; held.key = rowKey(row); held.rev = rev; held.files = null; held.stamps = []; held.pids = []; changed = true; }
        continue;
      }
      let nullOnce = false;
      if (row.turn === null && held?.row.turn && held.row.launch_id === row.launch_id && !held.nullOnce) { row = { ...row, turn: held.row.turn }; nullOnce = true; }
      const seen = before.get(name) ?? this.lookUp(name);
      const key = rowKey(row), differs = held?.key !== key;
      if (differs) changed = true;
      this.seats.set(name, { row, key, rev: differs ? rev : held!.rev, files: seen.files, stamps: seen.stamps, pids: held?.pids ?? [],
        readAt: now, fastUntil: held?.fastUntil ?? 0, nullOnce });
      if (!dormant(row)) live.push(name);
      else this.seats.get(name)!.pids = [];
    }
    for (const [name, at] of this.gone) {
      if (this.gone.size <= GONE_KEPT) break;
      this.gone.delete(name); this.goneFloor = Math.max(this.goneFloor, at);
    }
    this.observedAt = result.observed_at;
    if (changed) this.seq = rev;
    if (live.length) {
      const processes = await this.deps.processes(live);
      for (const name of live) { const seat = this.seats.get(name); if (seat) seat.pids = processes.get(name) ?? []; }
    }
    return this.seats;
  }

  private async look(): Promise<void> {
    const start = this.seq, now = performance.now();
    const reasons = new Set<string>();
    const stamp = this.deps.recordsStamp();
    let records = this.records;
    if (stamp !== this.recordsStamp) {
      records = this.deps.records();
      for (const name of new Set([...records.keys(), ...this.records.keys()])) if (records.get(name) !== this.records.get(name)) reasons.add(name);
    }
    for (const [name, seat] of this.seats) {
      if (seat.row.harness === null) { this.seats.delete(name); continue; }
      if (dormant(seat.row) || !seat.files) continue;
      const stamps = stampsOf(seat.files), conversationAt = seat.files.state.length;
      const turn = seat.row.turn?.state;
      let reason = false;
      stamps.forEach((value, at) => {
        if (value === seat.stamps[at]) return;
        seat.stamps[at] = value;
        if (at === conversationAt && turn === "running") return;
        reason = true;
        // Input typed or conversation written while the turn still reads idle: the screen may show busy a moment later.
        // A machine seat's own state file says busy, and that write is a reason by itself.
        if (seat.files!.polled && turn === "idle" && at <= conversationAt) seat.fastUntil = now + FAST_MS;
      });
      const live = seat.pids.filter(alive);
      if (live.length < seat.pids.length) { seat.pids = live; reason = true; }
      if (seat.fastUntil > now && turn !== "running") reason = true;
      const recheck = seat.nullOnce || seat.row.turn === null
        || (turn === "running" && (seat.files.polled || seat.files.busy === false)) || (turn === "idle" && seat.files.busy === true);
      if (recheck && now - seat.readAt >= REREAD_MS) reason = true;
      if (reason) reasons.add(name);
    }
    for (const name of this.unreadable) if (now - (this.seats.get(name)?.readAt ?? 0) >= REREAD_MS && now - this.ownAt >= REREAD_MS) reasons.add(name);
    const ownDue = !!this.deps.ownWork && now - this.ownAt >= REREAD_MS;
    const working = ownDue ? [...this.seats].filter(([name, seat]) => !reasons.has(name) && !dormant(seat.row) && (seat.row.turn?.state === "running" || hasWork(seat.row.own_work))).map(([name]) => name) : [];
    if (ownDue) this.ownAt = now;
    if (reasons.size) {
      const before = new Map([...reasons].map(name => [name, this.lookUp(name)] as const));
      const result = await this.deps.read(reasons);
      this.recordsStamp = stamp; this.records = records;
      await this.apply(reasons, result, before);
    } else this.recordsStamp = stamp;
    if (working.length) {
      const work = await this.deps.ownWork!(working);
      const rev = this.seq + 1;
      for (const name of working) {
        const seat = this.seats.get(name), own = work.get(name);
        if (!seat || !own) continue;
        const row = { ...seat.row, own_work: own }, key = rowKey(row);
        if (key === seat.key) continue;
        seat.row = row; seat.key = key; seat.rev = rev; this.seq = rev;
      }
    }
    if (this.seq !== start) this.wake();
  }
}

/** One watch per process and per set of asked facts, environment names and exclusion list. */
export function createSeatWatches<R extends WatchRow>(lookMs: number = LOOK_MS) {
  const watches = new Map<string, SeatWatch<R>>();
  return (asked: unknown, deps: () => SeatWatchDeps<R>, o: { cursor?: string; waitMs: number; signal?: AbortSignal }): Promise<WatchAnswer<R>> => {
    const key = createHash("sha256").update(JSON.stringify(asked)).digest("hex");
    let watch = watches.get(key);
    if (!watch) {
      const created: SeatWatch<R> = new SeatWatch(deps(), lookMs, () => { if (watches.get(key) === created) watches.delete(key); });
      watches.set(key, watch = created);
    }
    return watch.answer(o.cursor, o.waitMs, o.signal);
  };
}
