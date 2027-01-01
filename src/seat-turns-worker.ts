// Seat reads on persistent worker threads, so the server keeps answering other calls meanwhile: core.readSeatTurns
// (observation-results.md readSeatTurns, 0.70.43; before, ~2.4 s of production seats blocked the whole server per poll)
// and pty_observe's core.observeSettledSession (main-thread-waits.md). Each has its own worker: a turns read can take seconds.
import { Worker, isMainThread, parentPort, workerData, SHARE_ENV } from "node:worker_threads";
import { AitermError } from "./errors.js";
import { ProcessProbeError, tableTimeoutError, type ProcessTable } from "./process-runtime.js";
import type { SeatTurnsResult, SessionObservation } from "./core.js";

const TURNS = "aiterm-seat-turns", OBSERVE = "aiterm-observe";
export const OBSERVE_LIMIT_MS = 60_000;

/** A probe error does not keep its class across the thread boundary, so it crosses as its two fields. */
type SentTable = Extract<ProcessTable, { rows: unknown }> | { message: string; failure?: ProcessProbeError["processFailure"] } | undefined;
type ObserveInput = { name: string; cursor: string | undefined; table: SentTable };
type Reply = { id: number; began?: true; result?: unknown; error?: string; code?: number };

if (!isMainThread && (workerData === TURNS || workerData === OBSERVE) && parentPort) {
  const port = parentPort;
  // Messages wait in the port until this listener is attached.
  void import("./core.js").then(core => port.on("message", ({ id, input }: { id: number; input: unknown }) => {
    port.postMessage({ id, began: true });
    let reply: Reply;
    try {
      if (workerData === TURNS) reply = { id, result: core.readSeatTurns(input as string[]) };
      else {
        const { name, cursor, table } = input as ObserveInput;
        const read: ProcessTable | undefined = table === undefined || "rows" in table ? table
          : { error: table.failure ? new ProcessProbeError(table.message, table.failure) : new AitermError(table.message, 2) };
        reply = { id, result: core.observeSettledSession(name, cursor, read) };
      }
    } catch (e) { reply = { id, error: e instanceof Error ? e.message : String(e), code: e instanceof AitermError ? e.code : undefined }; }
    port.postMessage(reply);
  }));
}

type Pending = { input: unknown; fallback: () => unknown; limitMs?: number; timer?: NodeJS.Timeout;
  resolve: (value: unknown) => void; reject: (error: Error) => void };
type Slot = { worker: Worker; pending: Map<number, Pending> };
const slots = new Map<string, Slot>();
let nextId = 0;

function settle(call: Pending, read: () => unknown): void {
  if (call.timer) clearTimeout(call.timer);
  try { call.resolve(read()); } catch (e) { call.reject(e as Error); }
}

function start(role: string): Slot | null {
  let worker: Worker;
  // execArgv []: a parent's --import preload (e.g. one that re-roots HOME/TMPDIR) must not run again on the shared env.
  try { worker = new Worker(new URL(import.meta.url), { workerData: role, env: SHARE_ENV, execArgv: [] }); }
  catch { return null; }
  worker.unref();
  const slot: Slot = { worker, pending: new Map() };
  worker.on("message", (reply: Reply) => {
    const call = slot.pending.get(reply.id);
    if (!call) return;
    if (reply.began) {
      if (call.limitMs !== undefined) call.timer = setTimeout(() => giveUp(role, slot, reply.id), call.limitMs);
      return;
    }
    slot.pending.delete(reply.id);
    if (!slot.pending.size) worker.unref();
    settle(call, () => {
      if (reply.error === undefined) return reply.result;
      throw role === TURNS ? new Error(reply.error) : new AitermError(reply.error, reply.code);
    });
  });
  const lost = () => {
    if (slots.get(role) === slot) slots.delete(role);
    for (const call of slot.pending.values()) settle(call, call.fallback);
    slot.pending.clear();
  };
  worker.on("error", lost);
  worker.on("exit", lost);
  slots.set(role, slot);
  return slot;
}

/** A read that never ends costs only itself: its worker is left to end with its command, the reads behind it go to a new one.
 * No synchronous read for it: that would stop the main thread on the same command. */
function giveUp(role: string, slot: Slot, id: number): void {
  const stuck = slot.pending.get(id)!;
  slot.pending.delete(id);
  const behind = [...slot.pending];
  slot.pending.clear();
  if (slots.get(role) === slot) slots.delete(role);
  void slot.worker.terminate();
  slot.worker.unref();
  stuck.reject(tableTimeoutError());
  for (const [next, call] of behind) post(role, next, call);
}

function post(role: string, id: number, call: Pending): void {
  const slot = slots.get(role) ?? start(role);
  if (!slot) { void Promise.resolve().then(() => settle(call, call.fallback)); return; }
  slot.pending.set(id, call);
  slot.worker.ref(); // an awaited read keeps the process alive; an idle worker does not
  slot.worker.postMessage({ id, input: call.input });
}

function offLoop<T>(role: string, input: unknown, fallback: () => T, limitMs?: number): Promise<T> {
  return new Promise((resolve, reject) => post(role, nextId++, { input, fallback, limitMs, resolve: resolve as (value: unknown) => void, reject }));
}

/** Reads in call order on the worker. A worker that dies answers its pending reads with `fallback` (the synchronous read). */
export function readSeatTurnsOffLoop(ids: string[], fallback: (ids: string[]) => SeatTurnsResult): Promise<SeatTurnsResult> {
  return offLoop(TURNS, ids, () => fallback(ids));
}

/** One observation after another, in call order. `fallback` is the synchronous observation, for a worker that died. */
export function observeSessionOffLoop(name: string, cursor: string | undefined, table: ProcessTable | undefined,
  fallback: (name: string, cursor?: string, table?: ProcessTable) => SessionObservation, limitMs = OBSERVE_LIMIT_MS): Promise<SessionObservation> {
  const sent: SentTable = table && "error" in table
    ? { message: table.error instanceof Error ? table.error.message : String(table.error),
      ...(table.error instanceof ProcessProbeError ? { failure: table.error.processFailure } : {}) }
    : table;
  return offLoop(OBSERVE, { name, cursor, table: sent }, () => fallback(name, cursor, table), limitMs);
}
