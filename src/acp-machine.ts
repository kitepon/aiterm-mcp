// Shared ACP v1 (Agent Client Protocol) machine launch foundation for resident stdio ACP agents
// (Cursor `cursor-agent acp`, Grok `grok agent stdio`, Antigravity `agy acp`, etc.).
// Contract: docs/architecture/acp-machine-host.md and docs/architecture/acp-machine-stream.md.
import { CLAUDE_MACHINE_PREFIX, claudeMachineMarker, claudeMachineMarkerLine } from "./claude-machine.js";
import type { ClaudeMachineMarker } from "./claude-machine.js";

export type AcpMachineState = "starting" | "idle" | "busy" | "blocked" | "exited";
export type AcpMachineReason = "tool_approval" | "unknown_dialog";

/** A pending ACP server-to-client request (e.g. session/request_permission) holding the seat until answered or cancelled. */
export interface AcpMachinePending {
  request_id: string;
  method: string;
  stream_offset: number;
  stream_end: number;
}

/** Terminal outcome of a live session/prompt call, retaining stopReason and transport failure distinctions. */
export interface AcpMachineTurnResult {
  at: string;
  prompt_id: string | null;
  session_id: string | null;
  stop_reason: string | null;
  error: string | null;
  is_error: boolean;
  transport_error: boolean;
  /** Byte offset in the stream file right after the terminal line was committed. */
  stream_cursor: number;
}

/** Session metadata reported by initialize + session/new or session/load. */
export interface AcpMachineStarted {
  session_id: string;
  model: string | null;
  mode: string | null;
  load_session: boolean;
  image_capable: boolean;
  config_option_ids: string[];
  available_modes: string[];
}

/** The agent's own goal as it last pushed it, in its own words (opencode: `_meta["opencode/goal"]`). */
export interface AcpNativeGoal {
  id: string;
  objective: string;
  status: string;
  reason: string | null;
  rounds: number | null;
  maxRounds: number | null;
  updatedAt: number | null;
}

/** Derived host state persisted atomically to <session>.<launch>.acp-machine-state.json. */
export interface AcpMachineStateFile {
  schema: "aiterm.acp-machine-state.v1";
  state: AcpMachineState;
  reason: AcpMachineReason | null;
  pending: AcpMachinePending[];
  input_bytes_consumed: number;
  session_id: string | null;
  active_prompt_id: string | null;
  /** True only while session/load is replaying historical updates (never counted as live turn/completion). */
  loading: boolean;
  /** True only after ACP handshake AND all requested initial settings (mode/model/config) complete. */
  ready?: boolean;
  last_result: AcpMachineTurnResult | null;
  started?: AcpMachineStarted;
  /** Current effective settings tracked live by the host (updated on set_mode/set_model/set_config_option/set_auto_approve and session/update). */
  current?: {
    model: string | null;
    mode: string | null;
    effort: string | null;
    auto_approve: boolean;
  };
  /** Only with an adapter that names a goal command. `current`: null = no goal, missing = not known. */
  goal?: { offered: boolean; current?: AcpNativeGoal | null };
  exited: boolean;
  at: string;
}

/** One-line observer marker shared with Aiterm's screen-based observers (nothing is drawn to a pane). */
export const ACP_MACHINE_PREFIX = CLAUDE_MACHINE_PREFIX;
export const acpMachineMarkerLine = (state: AcpMachineState, reason: AcpMachineReason | null = null): string =>
  claudeMachineMarkerLine(state, reason);
export const acpMachineMarker = (screen: string): ClaudeMachineMarker | null => claudeMachineMarker(screen);
