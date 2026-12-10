import fs from "node:fs";
import { z } from "zod";
import { agentMetadataPath, writeJson0600 } from "./agent-shared.js";
import { AitermError } from "./errors.js";
import { ExecutionError, executionErrorCodeSchema } from "./execution-wire.js";
import { ProcessProbeError } from "./process-runtime.js";
import { agentClaudeMachineFilePath, isClaudeMachine, readClaudeMachineState } from "./harnesses/claude-machine.js";
import { TRANSIENT_POLICY_READ } from "./claude-machine-host.js";
import type { AgentMetadata } from "./agent-shared.js";

const VENDOR_ERRORS_MAX = 2000;
const VENDOR_TAIL_BYTES = 256 * 1024;
const launch = z.string().regex(/^[a-f0-9]{32}$/);
const systemCode = z.enum(["ETIMEDOUT", "ENOBUFS", "EAGAIN", "ENOENT", "EACCES", "ENOMEM", "EMFILE", "ENFILE", "E2BIG", "EPERM", "UNKNOWN"]);
const signal = z.enum(["SIGABRT", "SIGALRM", "SIGBUS", "SIGFPE", "SIGHUP", "SIGILL", "SIGINT", "SIGKILL", "SIGPIPE", "SIGQUIT", "SIGSEGV", "SIGTERM", "SIGTRAP", "SIGUSR1", "SIGUSR2"]);
const integer = z.number().int().safe();
const reason = z.enum(["composer_ready", "turn_running", "command_approval", "mcp_approval", "hooks_review", "rate_limit_model_switch",
  "startup_dialog", "unknown_dialog", "unrecognized_screen", "vendor_onboarding_required", "tool_approval", "project_mcp_consent",
  "session_missing", "pane_dead", "native_pane_process_unresolved", "harness_exited", "harness_start_unconfirmed",
  "harness_process_unresolved", "harness_process_ambiguous", "harness_stopped", "unknown"]);
const readiness = z.object({ status: z.enum(["ready", "blocked"]), reason }).strict();
export const resumeFailurePhaseSchema = z.enum(["recipe_validation", "generation_preparation", "attempt_save", "native_create", "native_identity",
  "environment_setup", "vendor_start", "generation_publish", "readiness", "configuration_restore", "ready_save"]);
export type ResumeFailurePhase = z.infer<typeof resumeFailurePhaseSchema>;
const cause = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("process_probe"), code: systemCode.nullable(), exit_code: integer.nullable(), signal: signal.nullable() }).strict(),
  z.object({ kind: z.literal("system"), code: systemCode.nullable(), exit_code: z.null(), signal: z.null() }).strict(),
  z.object({ kind: z.literal("execution"), code: executionErrorCodeSchema, exit_code: z.null(), signal: z.null() }).strict(),
  z.object({ kind: z.literal("aiterm"), code: integer, exit_code: z.null(), signal: z.null() }).strict(),
  z.object({ kind: z.literal("unknown"), code: z.null(), exit_code: z.null(), signal: z.null() }).strict(),
]);
/** What the vendor itself said before the launch was lost (pty_close deletes the stream). Claude machine only; other harnesses record null. */
export const vendorReasonSchema = z.object({
  harness: z.literal("claude-machine"),
  /** The stream's last result line; errors[] text joined and cut to VENDOR_ERRORS_MAX chars. */
  result: z.object({ subtype: z.string().nullable(), num_turns: integer.nullable(), terminal_reason: z.string().nullable(), errors: z.string().nullable() }).strict().nullable(),
  machine_state: z.string().nullable(), machine_exited: z.boolean().nullable(),
  /** Startup error_during_execution results with num_turns 0 in the stream = how many starts the host's retry used up. */
  startup_error_results: integer,
}).strict();
export type VendorReason = z.infer<typeof vendorReasonSchema>;
export const agentResumeFailureSchema = z.object({
  schema: z.literal("aiterm.agent-resume-failure.v1"), session_id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/), launch_id: launch,
  previous_launch_id: launch, next_launch_id: launch.nullable(), phase: resumeFailurePhaseSchema, readiness: readiness.nullable(), cause,
  vendor_reason: vendorReasonSchema.nullable().default(null),
  body_input: z.literal("not_sent"), native_outcome: z.literal("unknown"), attempt_record: z.enum(["failed", "unknown", "not_created"]),
  attempted_at: z.iso.datetime().nullable(), observed_at: z.iso.datetime(),
}).strict().refine(value => value.next_launch_id === null ? value.launch_id === value.previous_launch_id
  : value.next_launch_id !== value.previous_launch_id && value.launch_id === value.next_launch_id);
export type AgentResumeFailure = z.infer<typeof agentResumeFailureSchema>;

export function safeResumeFailureCause(error: unknown): z.infer<typeof cause> {
  const unknown = { kind: "unknown", code: null, exit_code: null, signal: null } as const;
  try {
    if (error instanceof ProcessProbeError) return { kind: "process_probe", code: systemCode.safeParse(error.processFailure.code).data ?? null,
      exit_code: integer.safeParse(error.processFailure.status).data ?? null, signal: signal.safeParse(error.processFailure.signal).data ?? null };
    if (error instanceof ExecutionError) return cause.parse({ kind: "execution", code: error.code, exit_code: null, signal: null });
    if (error instanceof AitermError) return cause.parse({ kind: "aiterm", code: error.code, exit_code: null, signal: null });
    if (error instanceof Error && typeof (error as NodeJS.ErrnoException).code === "string") return {
      kind: "system", code: systemCode.safeParse((error as NodeJS.ErrnoException).code).data ?? "UNKNOWN", exit_code: null, signal: null };
  } catch { /* A broken error object must not replace the original failure. */ }
  return unknown;
}

export function safeResumeReadiness(value: { status: string; reason: string } | null): AgentResumeFailure["readiness"] {
  if (!value || (value.status !== "ready" && value.status !== "blocked")) return null;
  return { status: value.status, reason: reason.safeParse(value.reason).data ?? "unknown" };
}

const text = (value: unknown): string | null => typeof value === "string" ? value : null;

/** Read at failure time, before pty_close removes the launch's files. Never throws; null = not a claude machine launch or nothing readable. */
/** True while the machine host is restarting claude on the transient policy-read refusal: starting, not exited, and the last result is that refusal (the host's own test, claude-machine-host.ts). */
export function claudeMachineRestartingOnPolicyRefusal(meta: AgentMetadata): boolean {
  const reason = readClaudeMachineVendorReason(meta);
  return reason !== null && reason.machine_state === "starting" && reason.machine_exited === false
    && reason.result?.subtype === "error_during_execution" && reason.result.num_turns === 0 && TRANSIENT_POLICY_READ.test(reason.result.errors ?? "");
}

export function readClaudeMachineVendorReason(meta: AgentMetadata | null): VendorReason | null {
  try {
    if (!meta || !isClaudeMachine(meta)) return null;
    const state = readClaudeMachineState(meta);
    let results: Record<string, unknown>[] = [];
    try {
      const file = agentClaudeMachineFilePath(meta.aiterm_session, meta.launch_id, "stream");
      const fd = fs.openSync(file, "r");
      try {
        const size = fs.fstatSync(fd).size, start = Math.max(0, size - VENDOR_TAIL_BYTES), buffer = Buffer.alloc(size - start);
        fs.readSync(fd, buffer, 0, buffer.length, start);
        results = buffer.toString("utf8").split("\n").slice(start > 0 ? 1 : 0).filter(line => line.includes('"result"')).flatMap(line => {
          try { const event = JSON.parse(line); return event?.type === "result" ? [event] : []; } catch { return []; }
        });
      } finally { fs.closeSync(fd); }
    } catch { /* no stream file */ }
    if (!state && !results.length) return null;
    const last = results.at(-1);
    const errors = last && Array.isArray(last.errors) ? last.errors.map(e => String(e)).join("\n").slice(0, VENDOR_ERRORS_MAX) : null;
    return vendorReasonSchema.parse({ harness: "claude-machine",
      result: last ? { subtype: text(last.subtype), num_turns: integer.safeParse(last.num_turns).data ?? null, terminal_reason: text(last.terminal_reason), errors } : null,
      machine_state: state?.state ?? null, machine_exited: state ? state.exited : null,
      startup_error_results: results.filter(r => r.subtype === "error_during_execution" && r.num_turns === 0).length });
  } catch { return null; }
}

/** Caller holds the seat send admission. Keep the first saved failure, including invalid existing files. */
export function recordAgentResumeFailure(input: Omit<AgentResumeFailure, "schema" | "cause" | "body_input" | "native_outcome" | "observed_at" | "vendor_reason"> & { vendor_reason?: VendorReason | null }, error: unknown): void {
  try {
    const value = agentResumeFailureSchema.parse({ ...input, schema: "aiterm.agent-resume-failure.v1", cause: safeResumeFailureCause(error),
      body_input: "not_sent", native_outcome: "unknown", observed_at: new Date().toISOString() });
    const file = agentMetadataPath(value.session_id, value.launch_id).replace(/\.agent\.json$/, ".resume-failure.json");
    try { fs.lstatSync(file); return; } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") return; }
    writeJson0600(file, value);
  } catch { /* Diagnostics must not alter resume, its exception, or its attempt record. */ }
}
