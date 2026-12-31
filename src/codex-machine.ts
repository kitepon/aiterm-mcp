// Codex machine launch mode (cm-aiterm-elegg, ruling 2026-11-29). The pane runs codex-machine-host, which only holds one resident
// `codex app-server` (JSON-RPC over stdio) process: the app-server's lines are data in files, never a screen.
// Contract: docs/architecture/codex-machine-stream.md. Fact table: docs/cm-spike-facts-20261129.md (bot docs).
import { CLAUDE_MACHINE_PREFIX, claudeMachineMarker, claudeMachineMarkerLine } from "./claude-machine.js";
import type { ClaudeMachineMarker, MachineAppliedSettings } from "./claude-machine.js";

export type CodexMachineState = "starting" | "idle" | "busy" | "blocked" | "exited";
export type CodexMachineReason = "tool_approval" | "unknown_dialog";
/** A server request (approval, question, permission, elicitation) that holds the turn until it is answered. `stream_offset` / `stream_end` are where its line sits in the stream file (bytes). */
export interface CodexMachinePending { request_id: string; method: string; stream_offset: number; stream_end: number }
/** A hook that hooks/list reports but Codex will not run (trustStatus other than trusted); listed in the launch receipt, never a refusal. */
export interface CodexMachineUntrustedHook { key: string; event: string; status: string }
/** A sealed pre-revert rollout generation owning logical cursors [base_cursor, end_cursor] (inclusive). */
export interface CodexRolloutGeneration { path: string; base_cursor: number; end_cursor: number }
/** What the host derives from the events (codex-machine-state.json). */
export interface CodexMachineStateFile {
  schema: "aiterm.codex-machine-state.v1";
  state: CodexMachineState;
  reason: CodexMachineReason | null;
  pending: CodexMachinePending[];
  input_bytes_consumed: number;
  thread_id: string | null;
  turn_id: string | null;
  last_result: { at: string; status: string; error_info: string | null } | null;
  /** The model and effort the thread reports (thread/start or thread/resume reply). */
  started?: { model: string; effort: string | null };
  /** Live effective overrides and thread defaults (model, effort, service_tier, mode, approval_policy). */
  current?: { model: string | null; effort: string | null; service_tier: string | null; mode: "default" | "plan"; approval_policy: string | null };
  /** What the next turn runs: overrides over the thread reply, with the service tier read as fast (priority) or standard (default), else null. */
  applied?: MachineAppliedSettings | null;
  /** Set by hooks/list after the thread is ready; absent until asked. */
  untrusted_hooks?: CodexMachineUntrustedHook[];
  /** Authoritative rollout path reported by thread/start|resume|fork (updated on thread/revert). */
  rollout_path?: string | null;
  /** Authoritative successor rollout reported by a successful thread/revert response. */
  reverted_rollout?: {
    path: string;
    prev_path: string | null;
    thread_id: string;
    /** Starting logical cursor of `path` (strictly greater than every sealed pre-revert cursor). */
    base_cursor: number;
    /** Sealed pre-revert rollout generations in chronological order. */
    history: CodexRolloutGeneration[];
    at: string;
  };
  exited: boolean;
  at: string;
}

/** The app-server client name the host reports; the rollout's session_meta carries it as `originator`, which is how the rollout readers know a machine seat's conversation. */
export const CODEX_MACHINE_ORIGINATOR = "aiterm_codex_machine";

/** Aiterm's own observers read screen text for every harness: a machine seat hands them the same one-line state form the claude machine uses (nothing is drawn). */
export const CODEX_MACHINE_PREFIX = CLAUDE_MACHINE_PREFIX;
export const codexMachineMarkerLine = (state: CodexMachineState, reason: CodexMachineReason | null = null): string => claudeMachineMarkerLine(state, reason);
export const codexMachineMarker = (screen: string): ClaudeMachineMarker | null => claudeMachineMarker(screen);
