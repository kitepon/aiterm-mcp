// a535: a claude-machine turn whose Stop hook failed (the runtime folder it named was gone) has no agent_done, so every waiter and
// transcript reader waits for a Stop that never comes. The host's own state says the turn is over (result in, its Stop hooks answered,
// idle): run the same hook, from this code, with the stream's result text. docs/architecture/claude-machine-stream.md.
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { claudeInputUuid, claudeMachineForeignTurn } from "./claude-machine.js";
import { parseClaudeOperationMarker } from "./claude-operation-marker.js";
import { agentClaudeOperationPath, claudeHookScriptPath, claudeSessionTranscriptPath } from "./harnesses/claude.js";
import { agentClaudeMachineFilePath, isClaudeMachine, readClaudeMachineState } from "./harnesses/claude-machine.js";
import type { AgentMetadata } from "./agent-shared.js";

export const MACHINE_SETTLE_GRACE_MS = 3000;
const TAIL_BYTES = 4 * 1024 * 1024;

/** The last `result` event's text in the launch's stream, or null. */
function lastStreamResult(meta: AgentMetadata): { text: string; at: number } | null {
  const file = agentClaudeMachineFilePath(meta.aiterm_session, meta.launch_id, "stream");
  try {
    const size = fs.statSync(file).size;
    const fd = fs.openSync(file, "r");
    let text: string;
    try {
      const start = Math.max(0, size - TAIL_BYTES), buffer = Buffer.alloc(size - start);
      fs.readSync(fd, buffer, 0, buffer.length, start);
      text = buffer.toString("utf8");
    } finally { fs.closeSync(fd); }
    const lines = text.split("\n");
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!lines[i].startsWith("{") || !lines[i].includes('"type":"result"')) continue;
      try { const event = JSON.parse(lines[i]); if (event?.type === "result" && typeof event.result === "string") return { text: event.result, at: Date.now() }; } catch { /* a cut first line */ }
    }
  } catch { /* no stream */ }
  return null;
}

/** Where the released input's part of the transcript ends; unknown without a transcript. */
function transcriptSize(meta: AgentMetadata): number | undefined {
  const file = claudeSessionTranscriptPath(meta);
  try { return file ? fs.statSync(file).size : undefined; } catch { return undefined; }
}

/** The input the open marker reserves: null without a marker, inputId absent for the older marker forms or an unreadable file. */
function heldMarker(meta: AgentMetadata): { inputId?: string; mtimeMs: number } | null {
  const file = agentClaudeOperationPath(meta.aiterm_session, meta.launch_id);
  let mtimeMs: number;
  try { mtimeMs = fs.lstatSync(file).mtimeMs; } catch { return null; }
  try { return { inputId: parseClaudeOperationMarker(JSON.parse(fs.readFileSync(file, "utf8"))).inputId, mtimeMs }; } catch { return { mtimeMs }; }
}

/** True when it wrote the turn's completion. Only for a seat whose operation marker is still open while the host says idle.
 * `hasDone` is asked for the marker's own input, so an older turn's agent_done does not stand for it. */
export function settleMachineTurnWithoutStop(meta: AgentMetadata, hasDone: (inputId?: string) => boolean, now = Date.now()): boolean {
  if (!isClaudeMachine(meta) || !meta.vendor_session_id) return false;
  const state = readClaudeMachineState(meta);
  if (!state || state.state !== "idle" || state.exited || state.pending.length > 0 || !state.last_result) return false;
  if (now - Date.parse(state.at) < MACHINE_SETTLE_GRACE_MS) return false;
  // An interrupted turn has no answer: the stream's last text belongs to an earlier one.
  if (String(state.last_result.terminal_reason).startsWith("aborted")) return false;
  const marker = heldMarker(meta);
  if (!marker || claudeMachineForeignTurn(state, marker.inputId)) return false;
  if (Date.parse(state.last_result.at) < marker.mtimeMs || hasDone(marker.inputId)) return false;
  const result = lastStreamResult(meta);
  if (!result) return false;
  const run = spawnSync(process.execPath, [claudeHookScriptPath()], { timeout: 10_000, encoding: "utf8",
    input: JSON.stringify({ hook_event_name: "Stop", session_id: meta.vendor_session_id, last_assistant_message: result.text, stop_hook_active: false }),
    env: { ...process.env, AITERM_AGENT_KIND: "claude", AITERM_SESSION_ID: meta.aiterm_session, AITERM_AGENT_LAUNCH_ID: meta.launch_id } });
  return run.status === 0;
}

/** When a waiter has to look again although no file changes: the grace of an idle state ends (performance.now(); Infinity for none). */
export function machineSettleDueAt(meta: AgentMetadata): number {
  if (!isClaudeMachine(meta)) return Infinity;
  const state = readClaudeMachineState(meta);
  const left = state?.state === "idle" ? Date.parse(state.at) + MACHINE_SETTLE_GRACE_MS - Date.now() : 0;
  return left > 0 ? performance.now() + left : Infinity;
}

/** Before the next reservation: an idle host that neither owes nor runs the marker's input will never end it. Settle it when its
 * result is in, otherwise release it and record the release for its input_id, which ends any waiter bound to it. */
export function releaseStaleMachineMarker(meta: AgentMetadata, hasDone: (inputId?: string) => boolean): void {
  if (!isClaudeMachine(meta)) return;
  const state = readClaudeMachineState(meta);
  if (!state?.started_commands || state.state !== "idle" || state.exited) return;
  const inputId = heldMarker(meta)?.inputId;
  if (!inputId) return;
  // An input still in the file, not yet taken by the host, is about to be owed.
  let size = 0;
  try { size = fs.statSync(agentClaudeMachineFilePath(meta.aiterm_session, meta.launch_id, "input")).size; } catch { /* nothing was sent */ }
  if (size > state.input_bytes_consumed || state.started_commands.includes(claudeInputUuid(inputId))) return;
  settleMachineTurnWithoutStop(meta, hasDone, Infinity);
  if (heldMarker(meta)?.inputId !== inputId) return;
  if (!hasDone(inputId)) fs.appendFileSync(meta.event_file!, `${JSON.stringify({ type: "input_released", vendor: "claude", aiterm_session: meta.aiterm_session,
    launch_id: meta.launch_id, input_id: inputId, transcript_cursor: transcriptSize(meta), at: new Date().toISOString() })}\n`, { mode: 0o600 });
  fs.unlinkSync(agentClaudeOperationPath(meta.aiterm_session, meta.launch_id));
}
