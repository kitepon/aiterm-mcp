// aiterm のエラー基盤。AitermError と telemetry 所有の失敗経路だけを持つ末端モジュール。
import { recordRuntimeError, type RuntimeErrorCode } from "./runtime-error-store.js";

export class AitermError extends Error {
  code: number;
  sendFailure?: {
    schema: "aiterm.agent-send-error.v1";
    code: "STEER_NOT_QUEUED" | "STEER_STILL_QUEUED";
    outcome: "outcome_unknown";
    effect: "possible";
    session_id: string; launch_id: string; vendor: string; harness: string;
    event_cursor: number | null; input_ref: string | null; interim_from: string | null;
  };
  configurationFailure?: {
    schema: "aiterm.agent-configure-error.v1";
    session_id: string;
    outcome: "not_applied" | "outcome_unknown";
    effect: "not_started" | "possible";
  };
  /** Claudeの選ぶ画面での拒否。selection_excludedは、sを打つ前に断り、閉じた画面を読んだ時だけtrue。 */
  configureRefusal?: { code: string; relaunch: boolean; selection_excluded: boolean };
  /** Native setup failed and a complete listing then showed this session name absent (tmux-runtime). */
  nativeSessionAbsent?: string;
  /** A refusal whose code the caller reads from `_meta["aiterm/error_code"]` (a local seat's fail() adds it; the text keeps "CODE: ..."). */
  refusalCode?: string;
  /** Set at the throw site of a pty_send refusal that proves nothing of the body was typed (send-effect.ts). */
  sendEffect?: "not_started" | "possible";
  /** remote-terminal.md R18: a fresh launch that left no seat. */
  /** Closed-word cause of a vendor launcher failure, answered as _meta["aiterm/launch_error"] (terminal-launch-error.ts vendorLauncherMeta). */
  vendorLauncher?: VendorLauncherDetail;
  launchNotStarted?: { harness: string; phase?: "input"; code?: "AGENT_AUTH_REQUIRED" | "AGENT_STARTUP_BLOCKED"; action?: string; startup_screen_excerpt?: string };
  constructor(message: string, code = 1) {
    super(message);
    this.code = code;
  }
}

export class StreamLaunchMismatchError extends AitermError {
  constructor(readonly session_id: string, readonly expected_launch_id: string, readonly current_launch_id: string | null) {
    super("STREAM_LAUNCH_MISMATCH: the pending answer belongs to another launch; nothing was appended", 2);
  }
}

/** An input refusal decided from the launch arguments alone, before any native or process exists (remote-terminal.md R18, phase "input"). */
export function launchInputRefusal(harness: string, reason: string): AitermError {
  const error = new AitermError(`AGENT_LAUNCH_NOT_STARTED: ${reason}`, 2);
  error.launchNotStarted = { harness, phase: "input" };
  return error;
}

/** The launch stopped on a startup screen Aiterm does not answer and closed the seat it created (R18, AGENT_STARTUP_BLOCKED). */
export function launchStartupBlocked(harness: string, reason: string, action: string, screenExcerpt?: string | null): AitermError {
  const error = new AitermError(`AGENT_STARTUP_BLOCKED: Startup stopped at an intermediate screen, so the created seat was closed. No seat remains. reason=${reason}\n${action}`, 2);
  error.launchNotStarted = { harness, phase: "input", code: "AGENT_STARTUP_BLOCKED", action, ...(screenExcerpt ? { startup_screen_excerpt: screenExcerpt } : {}) };
  return error;
}

/** The harness CLI is not logged in; the launch is refused before any session exists (remote-terminal.md R18, code AGENT_AUTH_REQUIRED). */
export function launchAuthRequired(harness: string, reason: string): AitermError {
  const error = new AitermError(`AGENT_LAUNCH_NOT_STARTED: AGENT_AUTH_REQUIRED: ${reason}`, 2);
  error.launchNotStarted = { harness, phase: "input", code: "AGENT_AUTH_REQUIRED" };
  return error;
}

/** loadAgentMetadata could not give a usable launch record (missing, unreadable, invalid, generation mismatch). aiterm-wait names it `metadata`. */
export class AgentMetadataError extends AitermError {}
/** A wait argument the observation refuses (input_id, operation_id, cursor, steer, an unknown input ref). aiterm-wait names it `input_invalid`. */
export class AgentWaitInputError extends AitermError {}
/** The bound input's marker is gone or was released and it has no completion of its own. aiterm-wait names it `input_changed`. */
export class AgentWaitInputChangedError extends AitermError {}

/** Admission refusal before the requested resume starts. */
export class AgentResumeUnavailableError extends AitermError {
  readonly resumeUnavailable;
  constructor(sessionId: string) {
    super("AGENT_RESUME_UNAVAILABLE: Cannot confirm the saved resume target. Neither a new launch nor body send was performed.", 2);
    this.resumeUnavailable = { schema: "aiterm.agent-resume-unavailable.v1" as const,
      code: "AGENT_RESUME_UNAVAILABLE" as const, session_id: sessionId,
      outcome: "unavailable" as const, effect: "not_started" as const, input: "not_sent" as const };
  }
}

/** A native-identity refusal (docs/architecture/native-runtime.md). native_replaced = proven (gone from a complete listing, server/pane identity differs); identity_unknown = a listing or identity could not be read. A blank pane read stays unknown unless the frame's verify or a listing proves the target gone. */
export class NativeIdentityError extends AitermError {
  /** Whether an input effect of the enclosing send could already have been issued at the moment of failure (captured at construction from the native frame's shared record; undefined: no native frame). */
  inputIssued?: boolean;
  constructor(message: string, readonly nativeReason: "native_replaced" | "identity_unknown") { super(message, 2); this.inputIssued = nativeIssuanceProbe(); }
}
let nativeIssuanceProbe: () => boolean | undefined = () => undefined;
/** tmux-runtime installs the reader of the current native frame's shared input record. */
export function setNativeIssuanceProbe(probe: () => boolean | undefined): void { nativeIssuanceProbe = probe; }

/** A pane liveness read that failed (tmux rc!=0 or an unrecognised reply). Same message/code as a plain AitermError; input admission types it as identity_unknown, or native_replaced when sessionGone. */
export class PaneReadFailure extends AitermError {
  /** Set for a send without a receipt: a complete listing no longer has the name. */
  sessionGone = false;
}

/** Resume failures occur before the caller's body reaches the input path (`input: "unknown"` only for a native-identity refusal after the first input effect). */
export class AgentResumeError extends AitermError {
  readonly resumeFailure;
  constructor(code: "AGENT_RESUME_UNCONFIRMED" | "AGENT_RESUME_FAILED", message: string, sessionId: string, launchId: string,
    detail: { phase: string; readiness: { status: string; reason: string } | null; vendor_reason: unknown } | null = null,
    native: { input: "not_sent" | "unknown"; reason: "native_replaced" | "identity_unknown" } | null = null) {
    super(`${code}: ${message}`, 2);
    // The caller (the body) records the cause from this answer: pty_close deletes the launch's files.
    this.resumeFailure = { schema: "aiterm.agent-resume-error.v1" as const, code,
      session_id: sessionId, launch_id: launchId, input: native?.input ?? "not_sent" as "not_sent" | "unknown", recovery: "inspect_session" as const,
      ...(native ? { reason: native.reason } : {}),
      phase: detail?.phase ?? null, readiness: detail?.readiness ?? null, vendor_reason: detail?.vendor_reason ?? null };
  }
}

/** A claude-machine resume still waiting for Claude to read the org policy: not a failure, the seat stays open and finishes the resume itself. Input is not accepted meanwhile. */
export class AgentResumePendingError extends AitermError {
  readonly resumePending;
  constructor(sessionId: string, launchId: string) {
    super("AGENT_RESUME_PENDING: Resuming the same conversation is on hold until Claude can read the organization settings. The body was not sent. Do not close the seat or launch a new one; send after it is waiting for input.", 2);
    this.resumePending = { schema: "aiterm.agent-resume-pending.v1" as const, code: "AGENT_RESUME_PENDING" as const, session_id: sessionId, launch_id: launchId,
      input: "not_sent" as const, state: "pending" as const, reason: "policy_refusal_retrying" as const };
  }
}

/** E8: a resume needs secret values only the caller's agent_launch carries; nothing was started or sent, the seat stays hibernated. */
export class AgentResumeSecretsError extends AitermError {
  readonly resumeSecrets;
  constructor(code: "AGENT_RESUME_SECRET_MISSING" | "AGENT_RESUME_SECRETS_REQUIRED", sessionId: string, names: string[]) {
    super(`${code}: ${code === "AGENT_RESUME_SECRET_MISSING"
      ? `This launch lacks secret values required to resume (${names.join(", ")}). `
      : `Resuming this seat requires secret values (${names.join(", ")}). Pass the values with agent_launch(session_name) to resume. `}Neither a new launch nor body send was performed.`, 2);
    this.resumeSecrets = { schema: "aiterm.agent-resume-secrets.v1" as const, code, session_id: sessionId, names,
      effect: "not_started" as const, input: "not_sent" as const, state: "hibernated" as const };
  }
}

export class TelemetryOwnedError extends AitermError {
  readonly telemetryCode: RuntimeErrorCode;
  constructor(message: string, code: number, telemetryCode: RuntimeErrorCode, cause?: unknown) {
    super(message, code);
    this.name = "TelemetryOwnedError";
    this.telemetryCode = telemetryCode;
    if (cause !== undefined) (this as Error & { cause?: unknown }).cause = cause;
  }
}

export function telemetryOwnedFailure(telemetryCode: RuntimeErrorCode, error: unknown, fallbackCode = 1): TelemetryOwnedError {
  if (error instanceof TelemetryOwnedError) return error;
  recordRuntimeError(telemetryCode);
  const message = error instanceof Error ? error.message : String(error);
  const code = error instanceof AitermError ? error.code : fallbackCode;
  return new TelemetryOwnedError(message, code, telemetryCode, error);
}
export function ownTelemetryFailure(telemetryCode: RuntimeErrorCode, error: unknown, fallbackCode = 1): never {
  throw telemetryOwnedFailure(telemetryCode, error, fallbackCode);
}

export type VendorLauncherStage = "metadata_prepare" | "launch_argv" | "pane_send";

export interface VendorLauncherDetail { harness: string; launch_stage: VendorLauncherStage; error_name: string; cause_code: string;
  /** ProcessProbeError only: the probe (table, session_table, identity...) and its system code (ETIMEDOUT...). */
  probe?: string; probe_code?: string;
  /** AitermError only: the leading symbolic code of its message. */
  leading_code?: string }

/** The recorded kind per launch stage; pane_send keeps AITERM.VENDOR_LAUNCHER_FAILED (and its fingerprint). */
export function vendorLauncherFailureCode(stage: VendorLauncherStage): RuntimeErrorCode {
  return stage === "metadata_prepare" ? "AITERM.VENDOR_LAUNCHER_PREPARE_FAILED"
    : stage === "launch_argv" ? "AITERM.VENDOR_LAUNCHER_ARGV_FAILED"
    : "AITERM.VENDOR_LAUNCHER_FAILED";
}

export const SAFE_DIAG_TOKEN = /^[A-Za-z0-9_.-]{1,64}$/;

/** The sanitized error name and code tokens the stderr line prints and the launch answer repeats. */
export function vendorLauncherCause(error: unknown): { error_name: string; cause_code: string } {
  const rawName = error instanceof Error ? error.name : "";
  const rawCode = error && typeof error === "object" ? (error as { code?: unknown }).code : undefined;
  return { error_name: SAFE_DIAG_TOKEN.test(rawName) ? rawName : "Error",
    cause_code: typeof rawCode === "string" && SAFE_DIAG_TOKEN.test(rawCode) ? rawCode
      : typeof rawCode === "number" && Number.isInteger(rawCode) ? String(rawCode) : "none" };
}

/** Sanitized single-line stderr diagnostic for a vendor launch failure (no prompt, argv, path, or secrets). */
export function formatVendorLauncherDiagnostic(kind: string, stage: VendorLauncherStage, error: unknown): string {
  const safeKind = SAFE_DIAG_TOKEN.test(kind) ? kind : "unknown";
  const { error_name, cause_code } = vendorLauncherCause(error);
  return `aiterm: vendor_launcher_failed kind=${safeKind} stage=${stage} error=${error_name} code=${cause_code}\n`;
}

export function ptyDependencyError(message: string, observe = true): never {
  const error = new AitermError(message, 2);
  if (observe) ownTelemetryFailure("AITERM.PTY_DEPENDENCY_UNAVAILABLE", error, 2);
  throw error;
}
