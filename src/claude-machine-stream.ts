// Claude machine seat (a471, ruling 13): reading claude's stream and sending it data, through the per-launch files the host keeps.
// Contract: docs/architecture/claude-machine-stream.md. Nothing here parses a screen; a line is only parsed to check what may be sent.
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import { AitermError } from "./errors.js";
import { readWhenChanged } from "./machine-stream-wait.js";
import { claudeMachineMarkerLine, type ClaudeMachinePending, type ClaudeMachineReason, type ClaudeMachineState, type ClaudeMachineStateFile } from "./claude-machine.js";
import { agentClaudeMachineFilePath, readClaudeMachineState } from "./harnesses/claude-machine.js";
import type { AgentMetadata } from "./agent-shared.js";

type Seat = Pick<AgentMetadata, "aiterm_session" | "launch_id">;
const sleep = (ms: number) => new Promise<void>(done => setTimeout(done, ms));

export const STREAM_READ_MAX_LINES = 1000;
export const STREAM_READ_MAX_WAIT_MS = 30_000;
const STREAM_READ_MAX_BYTES = 8 * 1024 * 1024;
const SEND_MAX_LINES = 20;
const CONTROL_SUBTYPES = new Set([
  "interrupt",
  "set_model",
  "apply_flag_settings",
  "set_permission_mode",
  "set_auto_approve",
  "set_max_thinking_tokens",
  "get_settings",
  "get_context_usage",
  "mcp_status",
  "mcp_reconnect",
  "mcp_toggle",
  "stop_task",
  "reload_plugins",
]);

const CLAUDE_AVAILABLE_MODES = ["default", "acceptEdits", "plan", "bypassPermissions"];

export interface ClaudeMachineEffective {
  model: string | null;
  effort: string | null;
  mode: string | null;
  auto_approve: boolean;
  available_modes: string[];
}

export interface ClaudeMachineView {
  state: ClaudeMachineState;
  reason: ClaudeMachineReason | null;
  pending: ClaudeMachinePending[];
  effective?: ClaudeMachineEffective;
}

function claudeEffective(file: ClaudeMachineStateFile): ClaudeMachineEffective | undefined {
  if (!file.started && !file.current) return undefined;
  const mode = file.current?.permission_mode ?? null;
  return {
    model: file.current?.model ?? file.started?.model ?? null,
    effort: file.current?.effort ?? file.started?.effort ?? null,
    mode,
    auto_approve: mode === "plan" ? (file.current?.plan_auto_approve ?? true) : mode === "bypassPermissions",
    available_modes: [...CLAUDE_AVAILABLE_MODES],
  };
}

/** The seat's state from the host's state file (derived from the events). No file yet = the host has not reported: starting. */
export function claudeMachineView(seat: Seat): ClaudeMachineView {
  const file = readClaudeMachineState(seat);
  if (!file) return { state: "starting", reason: null, pending: [] };
  const effective = claudeEffective(file);
  return { state: file.state, reason: file.reason, pending: file.pending, ...(effective ? { effective } : {}) };
}

/** The state in the one-line form Aiterm's own screen-based observers already read for every harness. Not drawn anywhere. */
export function claudeMachineObserverScreen(seat: Seat): string {
  const view = claudeMachineView(seat);
  return claudeMachineMarkerLine(view.state, view.reason);
}

export function parseStreamCursor(seat: Seat, cursor: string | undefined): number {
  if (cursor === undefined || cursor === "") return 0;
  const match = /^([a-f0-9]{32}):(\d{1,15})$/.exec(cursor);
  if (!match) throw new AitermError("STREAM_CURSOR_INVALID: cursor is the value stream_read returned", 2);
  if (match[1] !== seat.launch_id) throw new AitermError(`STREAM_CURSOR_STALE: the seat has a newer launch; read again from the start. launch_id=${seat.launch_id}`, 2);
  return Number(match[2]);
}

export interface ClaudeStreamRead { lines: string[]; cursor: string; at_end: boolean; state: ClaudeMachineView }

/** The stream bytes from `start`: up to 8 MiB, widened (doubling, to the file end) only while that window holds no newline, so one line longer than 8 MiB (an echoed user message with a large base64 image) is still returned whole instead of stalling the cursor. */
export function readStreamWindow(fd: number, start: number, size: number, first = STREAM_READ_MAX_BYTES): { buffer: Buffer; n: number } {
  let cap = Math.min(size - start, first);
  for (;;) {
    const buffer = Buffer.alloc(cap);
    const n = fs.readSync(fd, buffer, 0, cap, start);
    if (cap >= size - start || buffer.subarray(0, n).includes(10)) return { buffer, n };
    cap = Math.min(size - start, cap * 2);
  }
}

/** One `stream_read` answer stays under the MCP receiver's 10 MiB (claude-machine-stream.md "Answer size"). */
export const STREAM_ANSWER_LIMIT = 10 * 1024 * 1024 - 256 * 1024;
const STREAM_SHORTEN_STRING_BYTES = 64 * 1024;

/** A line's size inside the answer: a JSON string in the `lines` array, plus its comma. */
const answerBytes = (line: string): number => Buffer.byteLength(JSON.stringify(line)) + 1;

/** The line with its longest strings over 64 KiB replaced until it fits; null = it cannot be shortened to fit. Throws on a line that is not JSON. */
function shortenStreamLine(line: string, limit: number): string | null {
  const holder: Record<string, unknown> = { root: JSON.parse(line) };
  // A caller answers "allow" with the input it read (updatedInput), so a shortened request would be written into the user's file.
  if ((holder.root as { type?: unknown } | null)?.type === "control_request") return null;
  const strings: { in: Record<string, unknown>; key: string; bytes: number }[] = [];
  const todo = [holder];
  for (let node = todo.pop(); node; node = todo.pop()) {
    for (const [key, value] of Object.entries(node)) {
      if (value && typeof value === "object") todo.push(value as Record<string, unknown>);
      else if (typeof value === "string") {
        const bytes = Buffer.byteLength(value);
        if (bytes > STREAM_SHORTEN_STRING_BYTES) strings.push({ in: node, key, bytes });
      }
    }
  }
  // What one string adds to the answer: escaped once in the line, and again inside `lines`.
  const cost = (value: unknown) => Buffer.byteLength(JSON.stringify(JSON.stringify(value)));
  let size = answerBytes(JSON.stringify(holder.root));
  for (const found of strings.sort((a, b) => b.bytes - a.bytes)) {
    if (size <= limit) break;
    const marker = `[aiterm: ${found.bytes} bytes omitted]`;
    size += cost(marker) - cost(found.in[found.key]);
    found.in[found.key] = marker;
  }
  return size <= limit ? JSON.stringify(holder.root) : null;
}

/** A first line that alone may pass the limit: kept, shortened, or named as omitted. Never throws, so the cursor always moves past it. */
function boundStreamLine(raw: Buffer, offset: number, limit: number): string {
  try {
    const line = raw.toString("utf8");
    if (answerBytes(line) <= limit) return line;
    const short = shortenStreamLine(line, limit);
    if (short !== null) return short;
  } catch { /* not decodable or not JSON */ }
  return JSON.stringify({ aiterm: "line_omitted", bytes: raw.length, stream_offset: offset });
}

/** Whole lines of a machine stream file from byte `start` (Claude, Codex and ACP). `limit` bounds the answer; readers inside the process pass none and get the original lines. */
export function readStreamLines(file: string, start: number, size: number, maxLines: number, limit?: number): { lines: string[]; offset: number; more: boolean } {
  if (size <= start) return { lines: [], offset: start, more: false };
  const fd = fs.openSync(file, "r");
  try {
    // BellTeam asks for one line on every interim read; 8 MiB on the main thread for it stalls other seats.
    const { buffer, n } = readStreamWindow(fd, start, size, maxLines === 1 ? 64 * 1024 : STREAM_READ_MAX_BYTES);
    const lines: string[] = [];
    let at = 0, next: number, total = 0, full = false;
    while (lines.length < maxLines && (next = buffer.indexOf(10, at)) >= 0 && next < n) {
      const raw = buffer.subarray(at, next);
      let line: string;
      if (limit === undefined) line = raw.toString("utf8");
      else {
        // The encoded line is never smaller than its bytes, so a line that cannot follow is not decoded.
        if (lines.length && total + raw.length > limit) { full = true; break; }
        line = lines.length ? raw.toString("utf8") : boundStreamLine(raw, start + at, limit);
        const bytes = answerBytes(line);
        if (lines.length && total + bytes > limit) { full = true; break; }
        total += bytes;
      }
      lines.push(line);
      at = next + 1;
    }
    // Another whole line is waiting beyond what this read returned.
    const more = full || size - start > buffer.length || (lines.length >= maxLines && buffer.subarray(at, n).includes(10));
    return { lines, offset: start + at, more };
  } finally { fs.closeSync(fd); }
}

/** Whole lines of the launch's stream from the cursor, as claude wrote them; only a line over `limit_bytes` differs. */
export async function readClaudeStream(seat: Seat, o: { cursor?: string; max_lines?: number; wait_ms?: number; limit_bytes?: number } = {}): Promise<ClaudeStreamRead> {
  const start = parseStreamCursor(seat, o.cursor);
  const maxLines = Math.min(Math.max(1, o.max_lines ?? 200), STREAM_READ_MAX_LINES);
  const deadline = performance.now() + Math.min(Math.max(0, o.wait_ms ?? 0), STREAM_READ_MAX_WAIT_MS);
  const file = agentClaudeMachineFilePath(seat.aiterm_session, seat.launch_id, "stream");
  const before = readClaudeMachineState(seat)?.at;
  return readWhenChanged(file, agentClaudeMachineFilePath(seat.aiterm_session, seat.launch_id, "state"), deadline, () => {
    let size = 0;
    try { size = fs.statSync(file).size; } catch { /* not created yet */ }
    if (start > size) throw new AitermError("STREAM_CURSOR_INVALID: the cursor is beyond the end of the stream", 2);
    const { lines, offset, more } = readStreamLines(file, start, size, maxLines, o.limit_bytes);
    const current = readClaudeMachineState(seat);
    const effective = current ? claudeEffective(current) : undefined;
    const state = current ? { state: current.state, reason: current.reason, pending: current.pending, ...(effective ? { effective } : {}) } : claudeMachineView(seat);
    const changed = current?.at !== before;
    if (lines.length > 0 || changed || performance.now() >= deadline)
      return { lines, cursor: `${seat.launch_id}:${offset}`, at_end: !more, state };
  });
}

/** The one stream line that starts at byte `offset` (a pending request's line), as claude wrote it; null if it is not whole yet. */
export function readClaudeStreamLine(seat: Seat, offset: number): string | null {
  const fd = fs.openSync(agentClaudeMachineFilePath(seat.aiterm_session, seat.launch_id, "stream"), "r");
  try {
    const buffer = Buffer.alloc(STREAM_READ_MAX_BYTES);
    const n = fs.readSync(fd, buffer, 0, buffer.length, offset);
    const end = buffer.subarray(0, n).indexOf(10);
    return end < 0 ? null : buffer.subarray(0, end).toString("utf8");
  } finally { fs.closeSync(fd); }
}

export interface ClaudeStreamSendItem { type: string; uuid?: string; request_id?: string; input_cursor: number }

function sendError(code: string, text: string): AitermError { return new AitermError(`${code}: ${text}`, 2); }

/** Check one object against the allowed shapes; only a missing uuid / request_id is filled in. The line itself is not rewritten. */
function checkStreamInput(line: unknown, pending: ClaudeMachinePending[]): { json: Record<string, unknown>; item: Omit<ClaudeStreamSendItem, "input_cursor"> } {
  if (!line || typeof line !== "object" || Array.isArray(line)) throw sendError("STREAM_INPUT_INVALID", "each line is a JSON object");
  const json = { ...(line as Record<string, unknown>) };
  if (json.type === "user") {
    const message = json.message as { role?: unknown; content?: unknown } | undefined;
    if (!message || message.role !== "user" || !(typeof message.content === "string" ? message.content.length > 0 : Array.isArray(message.content) && message.content.length > 0))
      throw sendError("STREAM_INPUT_INVALID", "user needs message {role:\"user\", content}");
    if (json.parent_tool_use_id === undefined) json.parent_tool_use_id = null;
    if (typeof json.uuid !== "string") json.uuid = randomUUID();
    return { json, item: { type: "user", uuid: json.uuid as string } };
  }
  if (json.type === "control_request") {
    const request = json.request as Record<string, unknown> | undefined;
    if (!request || typeof request.subtype !== "string" || !CONTROL_SUBTYPES.has(request.subtype))
      throw sendError("STREAM_INPUT_INVALID", `control_request subtype is one of ${[...CONTROL_SUBTYPES].join(", ")}`);
    const nonEmptyStr = (v: unknown) => typeof v === "string" && v.trim().length > 0;
    if (request.subtype === "mcp_reconnect" && !nonEmptyStr(request.serverName))
      throw sendError("STREAM_INPUT_INVALID", "mcp_reconnect requires non-empty string serverName");
    if (request.subtype === "mcp_toggle" && (!nonEmptyStr(request.serverName) || typeof request.enabled !== "boolean"))
      throw sendError("STREAM_INPUT_INVALID", "mcp_toggle requires non-empty string serverName and boolean enabled");
    if (request.subtype === "stop_task" && !nonEmptyStr(request.task_id))
      throw sendError("STREAM_INPUT_INVALID", "stop_task requires non-empty string task_id");
    if (request.subtype === "set_auto_approve" && typeof request.enabled !== "boolean")
      throw sendError("STREAM_INPUT_INVALID", "set_auto_approve requires boolean enabled");
    if (typeof json.request_id !== "string") json.request_id = `aiterm-${randomUUID()}`;
    return { json, item: { type: "control_request", request_id: json.request_id as string } };
  }
  if (json.type === "control_response") {
    const response = json.response as { subtype?: unknown; request_id?: unknown } | undefined;
    if (!response || (response.subtype !== "success" && response.subtype !== "error") || typeof response.request_id !== "string")
      throw sendError("STREAM_INPUT_INVALID", "control_response needs response {subtype: success|error, request_id}");
    if (!pending.some(p => p.request_id === response.request_id))
      throw sendError("STREAM_REQUEST_NOT_PENDING", `no request ${response.request_id} is waiting for an answer`);
    return { json, item: { type: "control_response", request_id: response.request_id } };
  }
  throw sendError("STREAM_INPUT_INVALID", "type is one of user, control_request, control_response");
}

/** Append checked lines to the seat's input file (one write). The host forwards them to claude unchanged, in order. */
export function appendClaudeInput(seat: Seat, lines: unknown[]): ClaudeStreamSendItem[] {
  if (lines.length < 1 || lines.length > SEND_MAX_LINES) throw sendError("STREAM_INPUT_INVALID", `send 1 to ${SEND_MAX_LINES} lines`);
  const view = claudeMachineView(seat);
  if (view.state === "exited") throw sendError("STREAM_SEAT_NOT_RUNNING", "the seat's claude has exited; wake the seat first");
  const checked = lines.map(line => checkStreamInput(line, view.pending));
  const file = agentClaudeMachineFilePath(seat.aiterm_session, seat.launch_id, "input");
  const text = checked.map(c => `${JSON.stringify(c.json)}\n`).join("");
  try { fs.appendFileSync(file, text, { mode: 0o600 }); }
  catch (error) { throw sendError("STREAM_SEND_FAILED", `the input file could not be written (${(error as NodeJS.ErrnoException).code ?? "error"})`); }
  const end = fs.statSync(file).size;
  return checked.map(c => ({ ...c.item, input_cursor: end }));
}

/** Wait until the host has taken the input up to `bytes` (its state file says so), so what was sent is in claude's hands. */
export async function waitClaudeInputConsumed(seat: Seat, bytes: number, timeoutMs = 5000): Promise<boolean> {
  const deadline = performance.now() + timeoutMs;
  const consumed = () => (readClaudeMachineState(seat)?.input_bytes_consumed ?? 0) >= bytes;
  do {
    if (consumed()) return true;
    await sleep(50);
  } while (performance.now() < deadline);
  // A busy event loop can carry the sleep past the deadline; the host may have taken the input meanwhile, so look once more (a496e).
  return consumed();
}

/** One control request and claude's answer to it, read from the stream (the answer line is the one with the same request_id). */
export async function claudeControlRequest(seat: Seat, request: Record<string, unknown>, timeoutMs = 15_000): Promise<Record<string, unknown>> {
  const file = agentClaudeMachineFilePath(seat.aiterm_session, seat.launch_id, "stream");
  let from = 0;
  try { from = fs.statSync(file).size; } catch { /* empty */ }
  const [item] = appendClaudeInput(seat, [{ type: "control_request", request }]);
  const deadline = performance.now() + timeoutMs;
  let cursor = from;
  do {
    const read = await readClaudeStream(seat, { cursor: `${seat.launch_id}:${cursor}`, max_lines: STREAM_READ_MAX_LINES });
    cursor = Number(read.cursor.split(":")[1]);
    for (const raw of read.lines) {
      if (!raw.includes(item.request_id!)) continue;
      try { const line = JSON.parse(raw); if (line.type === "control_response" && line.response?.request_id === item.request_id) return line.response; } catch { /* not JSON */ }
    }
    await sleep(100);
  } while (performance.now() < deadline);
  throw sendError("STREAM_RESPONSE_UNCONFIRMED", `no answer to ${item.request_id} within ${timeoutMs} ms`);
}
