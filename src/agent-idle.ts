import type { AgentActivity } from "./agent-activity.js";
import type { ProcessTable } from "./process-runtime.js";
import { loadMachine } from "./state-machine.js";

const seatState = loadMachine(new URL("./agent-seat-lifecycle.machine.json", import.meta.url));

export interface IdleSeatSnapshot {
  launch_id: string;
  created_at: string;
  vendor_session_id: string | null;
  resume_ready: boolean;
  native_configuration_confirmed: boolean;
  activity: AgentActivity;
  state: "busy" | "idle" | "blocked" | "dead" | "missing" | "unknown" | "hibernated";
  reason: string;
  attached: boolean | null;
  turn_settled: boolean | null;
  /** A resumed launch that provably received no input and ran no turn: its idle clock starts at created_at. */
  untouched_resume?: boolean;
  pending_child_deliveries: number | null;
  post_startup_process_count: number | null;
  /** a68: the harness's own unfinished background tasks (null = no statement; only > 0 holds the seat). */
  background_tasks?: number | null;
  window_activity_at: number | null;
  /** Claude only, read for an explicit hibernate: time of a rate_limited API error after the last input. */
  rate_limited_at?: string | null;
  /** E8: the recipe names a secret; only agent_launch can bring its value back, so the idle clock leaves the seat running. */
  resume_needs_launch_values?: boolean;
}
export interface IdleDecision {
  outcome: "ready" | "not_due" | "skipped";
  reason: string;
  anchor: string | null;
  due_at: number | null;
  stalled: boolean;
}

export function idleMinutes(value = process.env.AITERM_IDLE_MINUTES): number {
  if (value === undefined) return 30;
  const minutes = Number(value);
  if (!value.trim() || !Number.isFinite(minutes * 60_000) || minutes <= 0)
    throw new Error("AITERM_IDLE_MINUTES must be a positive finite duration");
  return minutes;
}

/**
 * `immediate` is an explicit hibernate request: no deadline, no attachment refusal and no screen settings check. A Claude turn that ended on a
 * rate limit (no Stop event; the CLI then waits in its limit footer or menu) counts as ended at that error.
 */
export function decideIdleSeat(seat: IdleSeatSnapshot, now: number, minutes = 30, expectedAnchor?: string, immediate = false): IdleDecision {
  const result: IdleDecision = { outcome: "skipped", reason: "observation_unconfirmed", anchor: null, due_at: null, stalled: false };
  if (!Number.isFinite(now) || (!immediate && (!Number.isFinite(minutes * 60_000) || minutes <= 0))) return result;
  const limited = immediate && seat.rate_limited_at ? seat.rate_limited_at : null;
  if (!limited && (seat.state !== "idle" || seat.reason !== "composer_ready")) return { ...result, reason: seat.state === "busy" ? "turn_running" : seat.state,
    stalled: seat.state === "busy" && seat.window_activity_at !== null && Number.isFinite(seat.window_activity_at)
      && now - seat.window_activity_at >= 60 * 60_000 };
  if (!immediate && seat.attached !== false) return { ...result, reason: seat.attached === true ? "attached" : "attachment_unconfirmed" };
  if (seat.pending_child_deliveries !== 0) return { ...result, reason: "child_delivery_pending_or_unknown" };
  if (seat.post_startup_process_count !== 0) return { ...result, reason: "background_work_or_unknown" };
  if ((seat.background_tasks ?? 0) > 0) return { ...result, reason: "background_work_or_unknown" };
  if (!seat.vendor_session_id) return { ...result, reason: "conversation_id_unavailable" };
  if (!seat.resume_ready) return { ...result, reason: "resume_unavailable" };
  if (!immediate && seat.resume_needs_launch_values) return { ...result, reason: "resume_needs_launch_values" };
  if (!limited && seat.turn_settled !== true && !seat.untouched_resume) return { ...result, reason: "turn_end_unconfirmed" };
  const anchor = limited ?? seat.activity.last_turn_end_at ?? (!seat.activity.tracked || seat.untouched_resume ? seat.created_at : null);
  if (anchor === null || !Number.isFinite(Date.parse(anchor))) return { ...result, reason: "turn_end_time_unavailable" };
  const input = seat.activity.last_input_at;
  if (input !== null && (!Number.isFinite(Date.parse(input)) || Date.parse(input) > Date.parse(anchor)))
    return { ...result, reason: "input_without_turn_end" };
  const due = Date.parse(anchor) + (immediate ? 0 : minutes * 60_000);
  if (!Number.isFinite(due)) return result;
  if (expectedAnchor !== undefined && expectedAnchor !== anchor) return { ...result, reason: "superseded_timer", anchor, due_at: due };
  // An explicit hibernate resumes with the saved recipe (no screen settings check; a model changed inside the seat is not kept).
  if (now >= due && !immediate && !seat.native_configuration_confirmed) return { ...result, reason: "native_configuration_unconfirmed", anchor, due_at: due };
  return { ...result, outcome: now < due ? "not_due" : "ready", reason: now < due ? "before_deadline" : "idle_timeout", anchor, due_at: due };
}

export interface IdleCheckRuntime {
  exclusive<T>(body: () => Promise<T>): Promise<T>;
  now(): number;
  /** The process table for the next snapshot, read without holding the main thread; without it the snapshot reads its own. */
  table?(): Promise<ProcessTable>;
  snapshot(table?: ProcessTable): IdleSeatSnapshot;
  /** Synchronous compare-and-record under the serving runtime's existing admission. */
  begin(seat: IdleSeatSnapshot, anchor: string): void;
  /** `verify` compares the seat against the given table, without awaiting, so a signal can follow it at once. */
  stop(verify: (table?: ProcessTable) => void, didIssue: () => void): Promise<boolean>;
  cancel(seat: IdleSeatSnapshot, anchor: string): void;
  finish(seat: IdleSeatSnapshot, anchor: string): void;
  record(result: IdleCheckResult): void;
}
export type IdleCheckResult = Omit<IdleDecision, "outcome"> & { outcome: IdleDecision["outcome"] | "hibernated" | "unconfirmed" };

/** The owner supplies the same seat admission used by input; no independent queue is created. */
export async function checkIdleSeat(runtime: IdleCheckRuntime, expectedLaunch: string, minutes = 30,
  expectedAnchor?: string, immediate = false): Promise<IdleCheckResult> {
  return runtime.exclusive(async () => {
    let seat = "running";
    let preparation: { seat: IdleSeatSnapshot; anchor: string } | null = null;
    let result: IdleCheckResult;
    try {
      const first = await runtime.table?.();
      const before = runtime.snapshot(first);
      const lastInputAt = before.activity.last_input_at;
      result = before.launch_id !== expectedLaunch
        ? { outcome: "skipped", reason: "generation_replaced", anchor: null, due_at: null, stalled: false }
        : decideIdleSeat(before, runtime.now(), minutes, expectedAnchor, immediate);
      if (result.outcome === "ready") {
        const anchor = result.anchor!;
        const verify = (table?: ProcessTable) => {
          const current = runtime.snapshot(table);
          const decision = decideIdleSeat(current, runtime.now(), minutes, anchor, immediate);
          // After the stop signal, an explicit hibernate only requires that no new input arrived (the stopping CLI may redraw anything).
          if (current.launch_id !== expectedLaunch || current.activity.last_input_at !== lastInputAt
            || (seat === "effect_issued" ? !immediate && (current.attached === true || ["busy", "blocked"].includes(current.state)) : decision.outcome !== "ready"))
            throw new Error("idle_precondition_changed");
        };
        verify(first);
        preparation = { seat: before, anchor };
        seat = seatState(seat, "BEGIN")!;
        runtime.begin(before, anchor);
        const stopped = await runtime.stop(verify, () => { seat = seatState(seat, "EFFECT_ISSUED") ?? seat; });
        if (!stopped) throw new Error("process_tree_exit_unconfirmed");
        verify(await runtime.table?.());
        runtime.finish(before, anchor);
        seat = seatState(seat, "FINISH")!;
        result = { ...result, outcome: "hibernated" };
      }
    } catch {
      if (seat === "stopping" && preparation) {
        try { runtime.cancel(preparation.seat, preparation.anchor); seat = seatState(seat, "CANCEL")!; } catch { /* Keep an uncertain stopping record. */ }
      }
      const issued = seat !== "running";
      result = { outcome: issued ? "unconfirmed" : "skipped", reason: issued ? "stop_unconfirmed" : "observation_unconfirmed",
        anchor: null, due_at: null, stalled: false };
    }
    runtime.record(result);
    return result;
  });
}
