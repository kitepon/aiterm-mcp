// Claude machine launch mode (a471, ruling 13). The pane runs claude-machine-host, which only holds one resident
// `claude -p --input-format stream-json --output-format stream-json` process: the stream is data in files, never a screen.
// Contract: docs/architecture/claude-machine-stream.md.
export type ClaudeMachineState = "starting" | "idle" | "busy" | "blocked" | "exited";
export type ClaudeMachineReason = "tool_approval" | "unknown_dialog";
/** A request waiting for an answer; `stream_offset` / `stream_end` are where its line sits in the stream file (bytes). */
export interface ClaudeMachinePending { request_id: string; subtype: string; tool_name: string | null; stream_offset: number; stream_end: number }
/** The settings the next turn of a machine seat runs, as the vendor reports them; the idle check compares these with the resume recipe. */
export interface MachineAppliedSettings { model: string; effort: string | null; fast: boolean | null }
/** What the host derives from the events (claude-machine-state.json). */
export interface ClaudeMachineStateFile {
  schema: "aiterm.claude-machine-state.v1";
  state: ClaudeMachineState;
  reason: ClaudeMachineReason | null;
  pending: ClaudeMachinePending[];
  input_bytes_consumed: number;
  /** `user_message_uuids`: the commands that result covered (claude's field, or those started since the previous result). Absent from a host older than the input correlation. */
  last_result: { at: string; subtype: unknown; terminal_reason: unknown; is_error: boolean; user_message_uuids?: string[] } | null;
  /** The command uuids claude reported started since the last result. Its presence says this host publishes the ids. */
  started_commands?: string[];
  /** The model and effort claude reports as applied (control_request get_settings, asked once at start); absent until answered. A default-launched seat's resume recipe is made from it (a477). */
  started?: { model: string; effort: string | null };
  /** Live effective model, effort, permission mode, and optional host plan auto-approve policy tracked from init/status/get_settings/control requests. */
  current?: { model: string | null; effort: string | null; permission_mode: string | null; plan_auto_approve?: boolean };
  /** Claude's latest get_settings report (asked again after every settings line and result); null while that report is owed. */
  applied?: MachineAppliedSettings | null;
  exited: boolean;
  at: string;
}

/** The uuid of the user line that carries a dispatched input: the marker's input_id, hyphenated. */
export const claudeInputUuid = (inputId: string): string => inputId.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");

/** True when the host publishes command ids and neither set names this input: the turn that is ending is not this input's. */
export function claudeMachineForeignTurn(state: Pick<ClaudeMachineStateFile, "started_commands" | "last_result"> | null, inputId: string | null | undefined): boolean {
  if (!inputId || !state?.started_commands) return false;
  const uuid = claudeInputUuid(inputId);
  return !state.started_commands.includes(uuid) && !state.last_result?.user_message_uuids?.includes(uuid);
}

/** Flags added to the TUI argv for the machine process. */
export const CLAUDE_MACHINE_FLAGS = [
  "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-hook-events",
  "--permission-prompt-tool", "stdio",
] as const;

// ---- Aiterm's own observers ----
// Aiterm's internal observers (pty_observe, the send gates, the wake and hibernate checks) read screen text for every harness. A machine
// seat has no screen to read: its state comes from the events (the state file), and this is the same state in the one-line form those
// observers already understand. Nothing is drawn by the host and nothing is parsed from a pane.
export const CLAUDE_MACHINE_PREFIX = "[aiterm-machine] state=";
const MARKER_RE = /^\[aiterm-machine\] state=(starting|idle|busy|blocked|exited)(?: reason=(tool_approval|unknown_dialog))?[ \t]*$/;
export interface ClaudeMachineMarker { state: ClaudeMachineState; reason: ClaudeMachineReason | null }

export function claudeMachineMarkerLine(state: ClaudeMachineState, reason: ClaudeMachineReason | null = null): string {
  return `${CLAUDE_MACHINE_PREFIX}${state}${reason ? ` reason=${reason}` : ""}`;
}

/** The state of a synthesized observer screen, or null when the text is not one. */
export function claudeMachineMarker(screen: string): ClaudeMachineMarker | null {
  const lines = screen.split(/\r?\n/u);
  for (let i = lines.length - 1; i >= 0; i--) {
    const match = MARKER_RE.exec(lines[i]);
    if (match) return { state: match[1] as ClaudeMachineState, reason: (match[2] as ClaudeMachineReason | undefined) ?? null };
  }
  return null;
}
