// Shared ACP v1 machine seat stream/input/state file operations.
// Same cursor, state, and pending-request contract as claude-machine-stream.ts and codex-machine-stream.ts.
// Contract: docs/architecture/acp-machine-stream.md.
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { AitermError } from "./errors.js";
import { readWhenChanged } from "./machine-stream-wait.js";
import { agentsDir, assertSessionName, LAUNCH_ID_RE, type AgentMetadata } from "./agent-shared.js";
import {
  acpMachineMarkerLine,
  type AcpMachinePending,
  type AcpMachineReason,
  type AcpMachineState,
  type AcpMachineStateFile,
} from "./acp-machine.js";
import { parseStreamCursor, readStreamLines, STREAM_READ_MAX_LINES, STREAM_READ_MAX_WAIT_MS } from "./claude-machine-stream.js";

type Seat = Pick<AgentMetadata, "aiterm_session" | "launch_id">;
const sleep = (ms: number) => new Promise<void>(done => setTimeout(done, ms));

const STREAM_READ_MAX_BYTES = 8 * 1024 * 1024;
const SEND_MAX_LINES = 20;
const CONTROL_SUBTYPES = new Set(["cancel", "set_mode", "set_config_option", "set_model", "set_auto_approve", "goal"]);

export type AcpMachineFileKind = "stream" | "input" | "state";

export function agentAcpMachineFilePath(name: string, launchId: string, kind: AcpMachineFileKind): string {
  assertSessionName(name);
  if (!LAUNCH_ID_RE.test(launchId)) throw new AitermError(`Invalid launch_id: ${launchId}`, 2);
  return path.join(agentsDir(), `${name}.${launchId}.acp-${kind === "state" ? "machine-state.json" : `${kind}.jsonl`}`);
}

export function readAcpMachineState(seat: Seat): AcpMachineStateFile | null {
  try {
    const value = JSON.parse(fs.readFileSync(agentAcpMachineFilePath(seat.aiterm_session, seat.launch_id, "state"), "utf8"));
    return value?.schema === "aiterm.acp-machine-state.v1" ? value as AcpMachineStateFile : null;
  } catch { return null; }
}

export interface AcpMachineEffective {
  model: string | null;
  effort: string | null;
  mode: string | null;
  auto_approve: boolean;
  available_modes: string[];
}

export interface AcpMachineView {
  state: AcpMachineState;
  reason: AcpMachineReason | null;
  pending: AcpMachinePending[];
  effective?: AcpMachineEffective;
}

function acpEffective(file: AcpMachineStateFile): AcpMachineEffective | undefined {
  if (!file.started && !file.current) return undefined;
  return {
    model: file.current?.model ?? file.started?.model ?? null,
    effort: file.current?.effort ?? null,
    mode: file.current?.mode ?? file.started?.mode ?? null,
    auto_approve: file.current?.auto_approve ?? false,
    available_modes: file.started?.available_modes ?? [],
  };
}

export function acpMachineView(seat: Seat): AcpMachineView {
  const file = readAcpMachineState(seat);
  if (!file) return { state: "starting", reason: null, pending: [] };
  const effective = acpEffective(file);
  return { state: file.state, reason: file.reason, pending: file.pending, ...(effective ? { effective } : {}) };
}

export function acpMachineObserverScreen(seat: Seat): string {
  const view = acpMachineView(seat);
  return acpMachineMarkerLine(view.state, view.reason);
}

export interface AcpStreamRead { lines: string[]; cursor: string; at_end: boolean; state: AcpMachineView }

/** Whole lines of the launch's ACP stream from the cursor, unchanged. */
export async function readAcpStream(seat: Seat, o: { cursor?: string; max_lines?: number; wait_ms?: number; limit_bytes?: number } = {}): Promise<AcpStreamRead> {
  const start = parseStreamCursor(seat, o.cursor);
  const maxLines = Math.min(Math.max(1, o.max_lines ?? 200), STREAM_READ_MAX_LINES);
  const deadline = performance.now() + Math.min(Math.max(0, o.wait_ms ?? 0), STREAM_READ_MAX_WAIT_MS);
  const file = agentAcpMachineFilePath(seat.aiterm_session, seat.launch_id, "stream");
  const before = readAcpMachineState(seat)?.at;
  return readWhenChanged(file, agentAcpMachineFilePath(seat.aiterm_session, seat.launch_id, "state"), deadline, () => {
    let size = 0;
    try { size = fs.statSync(file).size; } catch { /* not created yet */ }
    if (start > size) throw new AitermError("STREAM_CURSOR_INVALID: the cursor is beyond the end of the stream", 2);
    const { lines, offset, more } = readStreamLines(file, start, size, maxLines, o.limit_bytes);
    const current = readAcpMachineState(seat);
    const effective = current ? acpEffective(current) : undefined;
    const state = current ? { state: current.state, reason: current.reason, pending: current.pending, ...(effective ? { effective } : {}) } : acpMachineView(seat);
    if (lines.length > 0 || current?.at !== before || performance.now() >= deadline)
      return { lines, cursor: `${seat.launch_id}:${offset}`, at_end: !more, state };
  });
}

export function readAcpStreamLine(seat: Seat, offset: number): string | null {
  const fd = fs.openSync(agentAcpMachineFilePath(seat.aiterm_session, seat.launch_id, "stream"), "r");
  try {
    const buffer = Buffer.alloc(STREAM_READ_MAX_BYTES);
    const n = fs.readSync(fd, buffer, 0, buffer.length, offset);
    const end = buffer.subarray(0, n).indexOf(10);
    return end < 0 ? null : buffer.subarray(0, end).toString("utf8");
  } finally { fs.closeSync(fd); }
}

export interface AcpStreamSendItem { type: string; uuid?: string; request_id?: string; input_cursor: number }
function sendError(code: string, text: string): AitermError { return new AitermError(`${code}: ${text}`, 2); }

function checkAcpInput(line: unknown, pending: AcpMachinePending[]): { json: Record<string, unknown>; item: Omit<AcpStreamSendItem, "input_cursor"> } {
  if (!line || typeof line !== "object" || Array.isArray(line)) throw sendError("STREAM_INPUT_INVALID", "each line is a JSON object");
  const json = { ...(line as Record<string, unknown>) };
  if (json.type === "user") {
    const message = json.message as { role?: unknown; content?: unknown } | undefined;
    if (!message || message.role !== "user" || !(typeof message.content === "string" ? message.content.length > 0 : Array.isArray(message.content) && message.content.length > 0))
      throw sendError("STREAM_INPUT_INVALID", "user needs message {role:\"user\", content}");
    if (typeof json.uuid !== "string" || !json.uuid) json.uuid = randomUUID();
    return { json, item: { type: "user", uuid: json.uuid as string } };
  }
  if (json.type === "control") {
    const request = json.request as Record<string, unknown> | undefined;
    if (!request || typeof request.subtype !== "string" || !CONTROL_SUBTYPES.has(request.subtype))
      throw sendError("STREAM_INPUT_INVALID", `control subtype is one of ${[...CONTROL_SUBTYPES].join(", ")}`);
    const nonEmptyStr = (v: unknown) => typeof v === "string" && v.trim().length > 0;
    if (request.subtype === "set_mode" && !nonEmptyStr(request.modeId))
      throw sendError("STREAM_INPUT_INVALID", "set_mode requires non-empty string modeId");
    if (request.subtype === "set_config_option" && (!nonEmptyStr(request.configId) || request.value === undefined))
      throw sendError("STREAM_INPUT_INVALID", "set_config_option requires non-empty string configId and value");
    if (request.subtype === "set_model" && !nonEmptyStr(request.modelId))
      throw sendError("STREAM_INPUT_INVALID", "set_model requires non-empty string modelId");
    if (request.subtype === "set_auto_approve" && typeof request.enabled !== "boolean")
      throw sendError("STREAM_INPUT_INVALID", "set_auto_approve requires boolean enabled");
    if (request.subtype === "goal" && (!["create", "edit", "pause", "resume", "clear"].includes(request.action as string)
      || ["create", "edit"].includes(request.action as string) !== nonEmptyStr(request.objective)))
      throw sendError("STREAM_INPUT_INVALID", "goal requires action create, edit (each with a non-empty string objective), pause, resume or clear");
    if (typeof json.request_id !== "string") json.request_id = `aiterm-${randomUUID()}`;
    return { json, item: { type: "control", request_id: json.request_id as string } };
  }
  if (json.type === "response") {
    const reqId = typeof json.request_id === "string" || typeof json.request_id === "number" ? String(json.request_id) : null;
    const hasResult = json.result !== undefined;
    const hasError = json.error !== undefined;
    if (!reqId || hasResult === hasError)
      throw sendError("STREAM_INPUT_INVALID", "response needs request_id and exactly one of result or error");
    if (!pending.some(p => p.request_id === reqId))
      throw sendError("STREAM_REQUEST_NOT_PENDING", `no request ${reqId} is waiting for an answer`);
    return { json: { ...json, request_id: reqId }, item: { type: "response", request_id: reqId } };
  }
  throw sendError("STREAM_INPUT_INVALID", "type is one of user, control, response");
}

export function appendAcpInput(seat: Seat, lines: unknown[]): AcpStreamSendItem[] {
  if (lines.length < 1 || lines.length > SEND_MAX_LINES) throw sendError("STREAM_INPUT_INVALID", `send 1 to ${SEND_MAX_LINES} lines`);
  const view = acpMachineView(seat);
  if (view.state === "exited") throw sendError("STREAM_SEAT_NOT_RUNNING", "the seat's ACP process has exited; wake the seat first");
  const checked = lines.map(line => checkAcpInput(line, view.pending));
  const file = agentAcpMachineFilePath(seat.aiterm_session, seat.launch_id, "input");
  const text = checked.map(c => `${JSON.stringify(c.json)}\n`).join("");
  try { fs.appendFileSync(file, text, { mode: 0o600 }); }
  catch (error) { throw sendError("STREAM_SEND_FAILED", `the input file could not be written (${(error as NodeJS.ErrnoException).code ?? "error"})`); }
  const end = fs.statSync(file).size;
  return checked.map(c => ({ ...c.item, input_cursor: end }));
}

export async function waitAcpInputConsumed(seat: Seat, bytes: number, timeoutMs = 5000): Promise<boolean> {
  const deadline = performance.now() + timeoutMs;
  const consumed = () => (readAcpMachineState(seat)?.input_bytes_consumed ?? 0) >= bytes;
  do {
    if (consumed()) return true;
    await sleep(50);
  } while (performance.now() < deadline);
  return consumed();
}

/** Did a host started before the update refuse this user line? It records that before it reports the line consumed. */
export function acpSendRefused(seat: Seat, offset: number, promptId: string): boolean {
  const bytes = fs.readFileSync(agentAcpMachineFilePath(seat.aiterm_session, seat.launch_id, "stream")).subarray(offset).toString("utf8");
  return bytes.split("\n").some(line => line.includes("\"send_refused\"") && line.includes(promptId));
}

export function acpStreamSize(seat: Seat): number {
  return fs.statSync(agentAcpMachineFilePath(seat.aiterm_session, seat.launch_id, "stream")).size;
}

export async function waitAcpControlReply(seat: Seat, requestId: string, offset: number, timeoutMs = 15_000): Promise<Record<string, unknown>> {
  const deadline = performance.now() + timeoutMs;
  let cursor = `${seat.launch_id}:${offset}`;
  do {
    const read = await readAcpStream(seat, { cursor, max_lines: STREAM_READ_MAX_LINES, wait_ms: 100 });
    cursor = read.cursor;
    for (const raw of read.lines) {
      if (!raw.includes(requestId)) continue;
      try {
        const reply = JSON.parse(raw);
        if (reply?.aiterm === "control_response" && reply.request_id === requestId) return reply;
      } catch { /* unreadable stream line */ }
    }
    if (read.at_end && read.state.state === "exited") break;
  } while (performance.now() < deadline);
  throw sendError("STREAM_RESPONSE_UNCONFIRMED", "the ACP control reply could not be confirmed");
}
