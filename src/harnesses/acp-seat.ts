// The ACP v1 machine seat: one driver for every ACP harness, built from what its adapter (harnesses/NAME-machine.ts) says.
// Contract: docs/architecture/acp-machine-host.md and docs/architecture/acp-machine-stream.md.
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { AitermError, launchInputRefusal } from "../errors.js";
import { harnessRefusal, harnessRow, type AcpHarness } from "../harness-table.js";
import type { MachineSeatDriver } from "../machine-seat.js";
import type { CompletedTurn, ConversationTurns } from "../completed-turns.js";
import {
  agentHarness,
  agentMetadataPath,
  fileLines,
  readFileRange,
  safeStatSize,
  scanLinesNewestFirst,
  shq,
  sleep,
  writeAgentMetadata,
  type AgentDoneEvent,
  type AgentMetadata,
  type AgentWaitObservation,
  type HarnessPaneObservation,
} from "../agent-shared.js";
import { fileChanges } from "../machine-stream-wait.js";
import { acpMachineMarker, type AcpMachineStateFile } from "../acp-machine.js";
import { acpMachineObserverScreen, agentAcpMachineFilePath, appendAcpInput, readAcpMachineState, readAcpStream, waitAcpInputConsumed } from "../acp-machine-stream.js";
import { resolveWinPaneShell, windowsAgentArgv } from "../agent-resolver.js";
import { hookNodeExecutable } from "./claude.js";

const ACP_IMAGE_MAX_BYTES = 100 * 1024 * 1024;
const ACP_IMAGE_TOTAL_MAX_BYTES = 100 * 1024 * 1024;
const ACP_IMAGE_MEDIA_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
};
const ACP_STREAM_READ_CHUNK_BYTES = 4 * 1024 * 1024;
const ACP_TRANSCRIPT_MAX_BYTES = 32 * 1024 * 1024;

/** What Aiterm's observers read of an ACP machine seat: the one-line form of the host's state, not a pane. */
export function acpMachinePaneObservation(screen: string): HarnessPaneObservation | null {
  const machine = acpMachineMarker(screen);
  if (!machine) return null;
  if (machine.state === "idle") return { state: "idle", reason: "composer_ready" };
  if (machine.state === "busy") return { state: "busy", reason: "turn_running" };
  if (machine.state === "blocked") return { state: "blocked", reason: machine.reason ?? "unknown_dialog" };
  return { state: "unknown", reason: machine.state === "exited" ? "harness_exited" : "machine_starting" };
}

/** Started model reported by the ACP session handshake, used to complete launch metadata & resume template. */
export function acpMachineStartedSettings(meta: Pick<AgentMetadata, "aiterm_session" | "launch_id">): { model: string; effort: null } | null {
  const model = readAcpMachineState(meta)?.started?.model;
  return typeof model === "string" && model.trim().length > 0 ? { model, effort: null } : null;
}

/** Bind meta.vendor_session_id from the ACP host's atomic state file once session/new or session/load succeeds. */
export function bindAcpMachineSession(meta: AgentMetadata): string | null {
  const sessionId = readAcpMachineState(meta)?.session_id;
  if (typeof sessionId !== "string" || !sessionId) return meta.vendor_session_id ?? null;
  if (meta.vendor_session_id !== sessionId) {
    meta.vendor_session_id = sessionId;
    writeAgentMetadata(meta);
  }
  return sessionId;
}

/** Monotonic completion cursor for an ACP machine seat: current byte size of its per-launch stream file. */
export function acpTurnBoundary(meta: Pick<AgentMetadata, "aiterm_session" | "launch_id">): number {
  return safeStatSize(agentAcpMachineFilePath(meta.aiterm_session, meta.launch_id, "stream"));
}

export interface AcpPromptCompletedRecord {
  aiterm: "prompt_completed";
  at: string;
  rpc_id: number | null;
  prompt_id: string | null;
  session_id: string | null;
  stop_reason: string | null;
  error: string | null;
  is_error: boolean;
  transport_error: boolean;
  /** Byte offset of this record in the stream. */
  stream_cursor: number | null;
  superseded_prompt_ids?: string[];
  /** The stored texts the turn was woken for (`_session/steering`): each got a turn of its own. */
  next_turn_prompt_ids?: string[];
}

function parsePromptCompleted(line: string): AcpPromptCompletedRecord | null {
  if (!line.includes("\"prompt_completed\"")) return null;
  try {
    const parsed = JSON.parse(line) as Partial<AcpPromptCompletedRecord>;
    if (parsed?.aiterm !== "prompt_completed") return null;
    return {
      aiterm: "prompt_completed",
      at: typeof parsed.at === "string" ? parsed.at : new Date().toISOString(),
      rpc_id: typeof parsed.rpc_id === "number" ? parsed.rpc_id : null,
      prompt_id: typeof parsed.prompt_id === "string" ? parsed.prompt_id : null,
      session_id: typeof parsed.session_id === "string" ? parsed.session_id : null,
      stop_reason: typeof parsed.stop_reason === "string" ? parsed.stop_reason : null,
      error: typeof parsed.error === "string" ? parsed.error : null,
      is_error: parsed.is_error === true,
      transport_error: parsed.transport_error === true,
      stream_cursor: Number.isSafeInteger(parsed.stream_cursor) ? parsed.stream_cursor as number : null,
      ...(Array.isArray(parsed.superseded_prompt_ids)
        ? { superseded_prompt_ids: parsed.superseded_prompt_ids.filter((v): v is string => typeof v === "string" && v.length > 0) }
        : {}),
      ...(Array.isArray(parsed.next_turn_prompt_ids)
        ? { next_turn_prompt_ids: parsed.next_turn_prompt_ids.filter((v): v is string => typeof v === "string") }
        : {}),
    };
  } catch {
    return null;
  }
}

/**
 * Latest live prompt_completed record in the launch's ACP stream (session/load replay never emits prompt_completed).
 * A failed or cancelled prompt is not a completion (no answer); `anyResult` counts it as an ended turn, for idle and hibernate.
 */
export function latestAcpCompletion(meta: AgentMetadata, anyResult = false): AgentDoneEvent | null {
  const streamFile = agentAcpMachineFilePath(meta.aiterm_session, meta.launch_id, "stream");
  if (safeStatSize(streamFile) === 0) return null;
  const found = scanLinesNewestFirst(streamFile, (line, offset) => {
    const record = parsePromptCompleted(line);
    if (!record || (!anyResult && (record.is_error || record.stop_reason === "cancelled"))) return undefined;
    return { record, offset };
  }, ACP_STREAM_READ_CHUNK_BYTES);
  if (!found) return null;
  return {
    type: "agent_done",
    vendor: meta.kind,
    aiterm_session: meta.aiterm_session,
    launch_id: meta.launch_id,
    vendor_session_id: found.record.session_id ?? meta.vendor_session_id ?? null,
    turn_id: found.record.prompt_id,
    operation_id: null,
    reason: found.record.stop_reason ?? "end_turn",
    done_status: "turn_done",
    at: found.record.at,
  };
}

export function acpTurnSettled(meta: AgentMetadata): boolean {
  const state = readAcpMachineState(meta);
  return state?.state === "idle" && latestAcpCompletion(meta, true) !== null;
}

/** Wait for the next durable live prompt_completed record after `cursor` in the launch's ACP stream file. */
export async function observeAcpTurn(
  adapter: AcpAdapter,
  meta: AgentMetadata,
  timeoutSeconds: number,
  cursor?: number | null,
  signal?: AbortSignal,
  targetPromptId?: string | null,
  outMeta?: { sameTurn: boolean },
): Promise<AgentWaitObservation> {
  const streamFile = agentAcpMachineFilePath(meta.aiterm_session, meta.launch_id, "stream");
  const metadataFile = agentMetadataPath(meta.aiterm_session, meta.launch_id);
  let offset = cursor ?? safeStatSize(streamFile);
  let carry: Buffer = Buffer.alloc(0);
  // A reader serves one turn and only when it read that turn from its start.
  let reader = adapter.turnReader?.(meta, cursor ?? null);
  const deadline = performance.now() + timeoutSeconds * 1000;

  const makeObservation = (outcome: AgentWaitObservation["outcome"], record: AcpPromptCompletedRecord | null = null): AgentWaitObservation => ({
    schema: "aiterm.agent-wait-result.v1",
    session_id: meta.aiterm_session,
    launch_id: meta.launch_id,
    vendor: meta.kind,
    harness: agentHarness(meta),
    outcome,
    operation_id: null,
    vendor_session_id: record?.session_id ?? meta.vendor_session_id ?? readAcpMachineState(meta)?.session_id ?? null,
    turn_id: record?.prompt_id ?? null,
    malformed_events: 0,
    at: record?.at ?? null,
    rate_limit: null,
    error: record?.is_error ? (record.error ?? "ACP turn error") : null,
    error_kind: record?.is_error ? (record.transport_error ? "transport_error" : "acp_error") : null,
  });

  const changes = fileChanges(signal);
  try {
    for (;;) {
      signal?.throwIfAborted();
      if (!fs.existsSync(metadataFile)) return makeObservation("closed");
      const size = safeStatSize(streamFile);
      if (size < offset) {
        offset = 0;
        carry = Buffer.alloc(0);
        cursor = null;
        reader = adapter.turnReader?.(meta, null);
      }
      if (size > offset) {
        const chunk = readFileRange(streamFile, offset, size);
        offset += chunk.length;
        const joined = carry.length ? Buffer.concat([carry, chunk]) : chunk;
        let start = 0;
        let nl: number;
        while ((nl = joined.indexOf(0x0a, start)) >= 0) {
          const line = joined.subarray(start, nl).toString("utf8");
          start = nl + 1;
          const completed = parsePromptCompleted(line);
          if (!completed) {
            reader?.line(line);
            continue;
          }
          // Read-only observer: never rewrite metadata from a waiter-captured snapshot.
          if (targetPromptId != null) {
            if (completed.prompt_id !== targetPromptId && !completed.superseded_prompt_ids?.includes(targetPromptId)) {
              reader = adapter.turnReader?.(meta, cursor ?? null);
              continue;
            }
            // Ids are chronological: only the prompt that started the turn has an answer of its own.
            if (outMeta) outMeta.sameTurn = targetPromptId !== (completed.superseded_prompt_ids?.[0] ?? completed.prompt_id)
              && !completed.next_turn_prompt_ids?.includes(targetPromptId);
          }
          if (!completed.is_error && completed.stop_reason === "cancelled")
            return { ...makeObservation("error", completed), error: "ACP turn cancelled", error_kind: "cancelled" };
          return { ...makeObservation(completed.is_error ? "error" : "done", completed), ...reader?.ended(completed) };
        }
        carry = joined.subarray(start);
      }
      if (timeoutSeconds === 0) return makeObservation("running");
      if (performance.now() >= deadline) return makeObservation("timeout");
      await changes.next([metadataFile, streamFile], deadline);
    }
  } finally { changes.close(); }
}

/** The agent text one stream line carries; null = none. */
function acpChunkText(line: string): string | null {
  if (!line.includes("agent_message_chunk")) return null;
  try {
    const msg = JSON.parse(line) as { method?: string; params?: { update?: { sessionUpdate?: string; content?: { type?: string; text?: string } } } };
    const update = msg?.params?.update;
    return msg?.method === "session/update" && update?.sessionUpdate === "agent_message_chunk" && update.content?.type === "text"
      && typeof update.content.text === "string" ? update.content.text : null;
  } catch { return null; }
}

/** Text the agent wrote before a tool call of the same turn. What a loaded conversation replays is not of this launch. */
export function acpInterimTexts(lines: Iterable<string>): string[] {
  let words: string[] = [], pending = "";
  for (const line of lines) {
    const chunk = acpChunkText(line);
    if (chunk !== null) { pending += chunk; continue; }
    if (!/"(?:tool_call|prompt_completed|session_opened)"/.test(line)) continue;
    let record: { aiterm?: string; params?: { update?: { sessionUpdate?: string } } };
    try { record = JSON.parse(line); } catch { continue; }
    if (record?.params?.update?.sessionUpdate === "tool_call") {
      if (pending.trim()) words.push(pending.trim());
      pending = "";
    } else if (record?.aiterm === "session_opened") { words = []; pending = ""; }
    else if (record?.aiterm === "prompt_completed") pending = "";
  }
  return words;
}

/** The turns of this launch that ended with an answer. A turn whose question an older host did not record is left out. */
export function acpCompletedTurns(meta: AgentMetadata): ConversationTurns {
  return { conversationId: meta.launch_id, turns: acpTurns(agentAcpMachineFilePath(meta.aiterm_session, meta.launch_id, "stream")) };
}

function* acpTurns(streamFile: string): Generator<CompletedTurn> {
  if (safeStatSize(streamFile) === 0) return;
  const asked = new Map<string, string>();
  let chunks: string[] = [];
  for (const line of fileLines(streamFile)) {
    const chunk = acpChunkText(line);
    if (chunk !== null) { chunks.push(chunk); continue; }
    const completed = parsePromptCompleted(line);
    if (completed) {
      if (completed.rpc_id === null && completed.stop_reason === "cancelled") continue;
      const assistant = chunks.join("");
      chunks = [];
      const user = [...completed.superseded_prompt_ids ?? [], completed.prompt_id ?? ""].flatMap(id => asked.get(id) ?? []).join("\n\n");
      if (!completed.is_error && completed.stop_reason !== "cancelled" && completed.stream_cursor !== null && user && assistant.trim())
        yield { turnNumber: completed.stream_cursor, user, assistant, completedAt: completed.at };
      continue;
    }
    if (!/"(?:prompt_text|session_opened)"/.test(line)) continue;
    try {
      const record = JSON.parse(line) as { aiterm?: string; prompt_id?: string; text?: string };
      if (record?.aiterm === "session_opened") chunks = [];
      else if (record?.aiterm === "prompt_text" && typeof record.prompt_id === "string" && typeof record.text === "string") asked.set(record.prompt_id, record.text);
    } catch { /* unreadable stream line */ }
  }
}

/**
 * Extract the final assistant text of a completed live turn from the ACP stream file.
 * When `targetPromptId` is provided, extraction is bound strictly to that prompt's completion record
 * so a newer completion landing between completion lookup and transcript read cannot cross-pair text.
 */
export function acpMachineTranscriptText(
  meta: Pick<AgentMetadata, "aiterm_session" | "launch_id">,
  targetPromptId?: string | null,
): string | null {
  const streamFile = agentAcpMachineFilePath(meta.aiterm_session, meta.launch_id, "stream");
  const size = safeStatSize(streamFile);
  if (size === 0) return null;
  let targetEndOffset = -1;
  let turnStartOffset: number | null = null;
  let oversized = false;
  scanLinesNewestFirst(streamFile, (line, offset) => {
    if (targetEndOffset < 0) {
      const completed = parsePromptCompleted(line);
      if (!completed || completed.is_error || completed.stop_reason === "cancelled") return undefined;
      if (targetPromptId != null && completed.prompt_id !== targetPromptId) return undefined;
      targetEndOffset = offset;
      return undefined;
    }
    if (line.includes("\"prompt_completed\"") || line.includes("\"session_opened\"")) {
      try {
        const parsed = JSON.parse(line) as { aiterm?: string; rpc_id?: number | null; stop_reason?: string | null };
        if (parsed?.aiterm === "prompt_completed" && parsed.rpc_id === null && parsed.stop_reason === "cancelled") {
          return undefined;
        }
        if (parsed?.aiterm === "prompt_completed" || parsed?.aiterm === "session_opened") {
          turnStartOffset = Math.min(targetEndOffset, offset + Buffer.byteLength(line, "utf8") + 1);
          if (targetEndOffset - turnStartOffset > ACP_TRANSCRIPT_MAX_BYTES) oversized = true;
          return true;
        }
      } catch { /* ignore */ }
    }
    if (targetEndOffset - offset > ACP_TRANSCRIPT_MAX_BYTES) {
      oversized = true;
      return true;
    }
    return undefined;
  }, ACP_STREAM_READ_CHUNK_BYTES);
  if (targetEndOffset < 0) return null;
  const startOffset = turnStartOffset ?? 0;
  if (oversized || targetEndOffset - startOffset > ACP_TRANSCRIPT_MAX_BYTES) {
    throw new AitermError("The ACP stream file is too large to read the answer body", 2);
  }
  const lines = readFileRange(streamFile, startOffset, targetEndOffset).toString("utf8").split("\n");
  return lines.map(line => acpChunkText(line) ?? "").join("");
}

function readBoundedRegularImage(imagePath: string, maxBytes: number): Buffer {
  const openFlags = fs.constants.O_RDONLY | (typeof fs.constants.O_NONBLOCK === "number" ? fs.constants.O_NONBLOCK : 0);
  let fd: number;
  try { fd = fs.openSync(imagePath, openFlags); }
  catch { throw new AitermError(`Cannot read image file: ${imagePath}`, 2); }
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) throw new AitermError(`Image path must be a regular file: ${imagePath}`, 2);
    if (stat.size > maxBytes) throw Object.assign(new AitermError(`画像ファイルが上限サイズを超えています（上限 ${maxBytes} bytes）: ${imagePath}`, 2), { refusalCode: "IMAGE_TOO_LARGE", sendEffect: "not_started" as const });
    // Sized from the file, not the cap: a small image must not allocate 100 MiB. The +1 byte detects a file that grew past the cap.
    const buf = Buffer.allocUnsafe(Math.min(stat.size, maxBytes) + 1);
    let total = 0;
    while (total < buf.length) {
      const n = fs.readSync(fd, buf, total, buf.length - total, null);
      if (n === 0) break;
      total += n;
    }
    if (total > maxBytes) throw Object.assign(new AitermError(`画像ファイルが上限サイズを超えています（上限 ${maxBytes} bytes）: ${imagePath}`, 2), { refusalCode: "IMAGE_TOO_LARGE", sendEffect: "not_started" as const });
    return buf.subarray(0, total);
  } catch (e) {
    if (e instanceof AitermError) throw e;
    throw new AitermError(`Cannot read image file: ${imagePath}`, 2);
  } finally {
    try { fs.closeSync(fd); } catch { /* ignore */ }
  }
}

/**
 * Build ACP v1 user message content from validated structured images.
 * Uses non-blocking POSIX open + same-fd fstatSync + file-sized buffer (100 MiB/file, 100 MiB/total).
 * Never parses text for file paths.
 */
export function buildAcpMachineUserContent(
  text: string,
  images?: readonly string[],
): string | Array<Record<string, unknown>> {
  if (!images || images.length === 0) return text;
  const blocks: Array<Record<string, unknown>> = [];
  if (text.trim().length > 0) blocks.push({ type: "text", text });
  let totalRawBytes = 0;
  for (const imagePath of images) {
    const mimeType = ACP_IMAGE_MEDIA_TYPES[path.extname(imagePath).toLowerCase()];
    if (!mimeType) throw new AitermError(`Unsupported image extension (png/jpg/jpeg/gif/webp): ${imagePath}`, 2);
    const budget = Math.min(ACP_IMAGE_MAX_BYTES, ACP_IMAGE_TOTAL_MAX_BYTES - totalRawBytes);
    if (budget <= 0) throw new AitermError("The total size of attached images exceeds the limit (100 MiB)", 2);
    const raw = readBoundedRegularImage(imagePath, budget);
    totalRawBytes += raw.length;
    blocks.push({ type: "image", data: raw.toString("base64"), mimeType });
  }
  return blocks;
}

export interface AcpHostLaunchOptions {
  meta: AgentMetadata;
  mode: "new" | "load";
  childArgv: string[];
  authMethod?: string | null;
  initialModel?: string | null;
  initialMode?: string | null;
  initialConfigs?: Array<{ configId: string; value: string }>;
  verifyLoadViaList?: boolean;
  autoApprove?: boolean;
  steerCall?: "session/prompt" | "_session/steering";
  prompt?: string | Array<Record<string, unknown>> | null;
  /** The caller's own part of `prompt`. */
  promptText?: string | null;
  mcpServers?: Array<Record<string, unknown>> | null;
  childEnv?: Record<string, string>;
  childEnvUnset?: readonly string[];
  confirmModel?: boolean;
  goal?: AcpAdapter["goal"];
}

export function buildAcpMachineHostArgv(opts: AcpHostLaunchOptions): string[] {
  const { meta, mode, childArgv } = opts;
  const host = fileURLToPath(new URL("../acp-machine-host.js", import.meta.url));
  if (!fs.existsSync(host)) {
    throw new AitermError(`AGENT_MACHINE_UNAVAILABLE: acp-machine-host not found. Run npm run build: ${host}`, 2);
  }
  const sessionId = mode === "load" ? meta.vendor_session_id ?? null : null;
  if (mode === "load" && !sessionId) {
    throw new AitermError(`AGENT_RESUME_UNSUPPORTED: Cannot confirm the saved conversation ID of ${meta.kind}.`, 2);
  }
  const streamFile = agentAcpMachineFilePath(meta.aiterm_session, meta.launch_id, "stream");
  const inputFile = agentAcpMachineFilePath(meta.aiterm_session, meta.launch_id, "input");
  const stateFile = agentAcpMachineFilePath(meta.aiterm_session, meta.launch_id, "state");
  for (const file of [streamFile, inputFile]) fs.closeSync(fs.openSync(file, "a", 0o600));

  const extraFlags: string[] = [];
  if (sessionId) extraFlags.push("--session", sessionId);
  if (opts.authMethod) extraFlags.push("--auth-method", opts.authMethod);
  if (opts.initialModel) extraFlags.push("--initial-model", opts.initialModel);
  if (opts.initialMode) extraFlags.push("--initial-mode", opts.initialMode);
  if (meta.write_scope) extraFlags.push("--write-scope", meta.write_scope);
  for (const cfg of opts.initialConfigs ?? []) {
    extraFlags.push("--initial-config", `${cfg.configId}=${cfg.value}`);
  }
  if (opts.verifyLoadViaList) extraFlags.push("--verify-load-list");
  if (opts.autoApprove) extraFlags.push("--auto-approve");
  if (opts.steerCall) extraFlags.push("--steer-call", opts.steerCall);
  if (opts.confirmModel) extraFlags.push("--confirm-model");
  if (opts.goal) extraFlags.push("--goal-command", opts.goal.command, "--goal-meta", opts.goal.meta);
  if (opts.goal && meta.resumed_from) extraFlags.push("--goal-prior-state", agentAcpMachineFilePath(meta.aiterm_session, meta.resumed_from, "state"));
  for (const [name, value] of Object.entries(opts.childEnv ?? {})) extraFlags.push("--child-env", `${name}=${value}`);
  for (const name of opts.childEnvUnset ?? []) extraFlags.push("--child-env-unset", name);

  if (opts.mcpServers && opts.mcpServers.length > 0) {
    const mcpFile = `${stateFile}.mcp-servers`;
    fs.writeFileSync(mcpFile, JSON.stringify(opts.mcpServers), { mode: 0o600 });
    extraFlags.push("--mcp-servers-file", mcpFile);
  }
  if (opts.prompt !== undefined && opts.prompt !== null && (typeof opts.prompt !== "string" || opts.prompt.length > 0)) {
    const promptFile = `${stateFile}.first-prompt`;
    fs.writeFileSync(promptFile, JSON.stringify({ content: opts.prompt, ...(opts.promptText ? { text: opts.promptText } : {}) }), { mode: 0o600 });
    extraFlags.push("--first-prompt-json-file", promptFile);
  }

  const server = process.platform === "win32"
    ? windowsAgentArgv(childArgv, () => resolveWinPaneShell("bash"))
    : childArgv;

  return [
    hookNodeExecutable(),
    host,
    "--stream-file", streamFile,
    "--input-file", inputFile,
    "--state-file", stateFile,
    "--mode", mode,
    "--cwd", meta.cwd ?? process.cwd(),
    ...extraFlags,
    "--",
    ...server,
  ];
}

export function formatAcpHostLaunchCmd(argv: string[]): string {
  return argv.map(arg => (/^--?(?:[a-z][a-z-]*)?$/.test(arg) ? arg : shq(arg))).join(" ");
}

export interface AcpHostContext {
  mode: "new" | "load";
  bin: string;
  model: string | null;
  effort: string | null;
  /** Always null for a load. */
  prompt: string | null;
  meta: AgentMetadata;
  /** The seat was launched with write_scope "read-only". */
  readOnly: boolean;
}

export interface AcpConfigOption { id?: unknown; currentValue?: unknown }

/** The value the agent reports for one of its settings; null = it named none. */
export function acpConfigValue(options: readonly AcpConfigOption[] | null | undefined, id: string): string | null {
  const value = options?.find(option => option?.id === id)?.currentValue;
  return typeof value === "string" ? value : null;
}

/** A change of settings; null = keep. */
export interface AcpSettings { model: string | null; effort: string | null; fast: boolean | null }

/** The running seat an adapter changes. */
export interface AcpConfigurableSeat {
  meta: AgentMetadata;
  /** Its state when it takes a change now; null = a turn runs. */
  idle(): AcpMachineStateFile | null;
  /** Sends one setting and returns the settings its answer reports (null = none); throws when the agent refuses it. */
  call(request: { subtype: "set_model"; modelId: string } | { subtype: "set_config_option"; configId: string; value: string }): Promise<AcpConfigOption[] | null>;
}

export interface AcpSettingsResult {
  /** The model the seat record takes; null = it keeps its own. */
  model: string | null;
  /** The fast state the seat record takes; null = it keeps its own. */
  fast?: boolean | null;
  /** What the agent reports it runs on, for the resume recipe. */
  readback?: { model: string; reasoning_effort: string | null };
}

/** Reads the stream lines of one turn for what its end record does not say. */
export interface AcpTurnReader {
  line(line: string): void;
  /** What the turn's end adds to the plain observation; null = nothing. */
  ended(completed: AcpPromptCompletedRecord): Partial<AgentWaitObservation> | null;
}

/** A failure seen at the end of a turn. What the turn did before it is not known. */
export function acpTurnFailure(category: "rate_limited" | "auth_required" | "error", eventCursor: number, completed: AcpPromptCompletedRecord): NonNullable<AgentWaitObservation["failure"]> {
  return { category, execution: "unknown", terminal: true, future_effects: "unknown",
    boundary: { event_cursor: eventCursor, operation_id: null, turn_id: completed.prompt_id } };
}

/** A reader of a used-up plan: only an answer of the agent itself, on the seat's own conversation, in a turn read from a known cursor proves one. */
export function acpQuotaReader(meta: AgentMetadata, cursor: number | null, reader: {
  line(line: string): void;
  used(completed: AcpPromptCompletedRecord, rpcId: number): Partial<AgentWaitObservation> | null;
}): AcpTurnReader | null {
  if (cursor === null) return null;
  return {
    line: reader.line,
    ended(completed) {
      if (completed.rpc_id === null || completed.transport_error || !completed.prompt_id || !completed.session_id || completed.session_id !== meta.vendor_session_id) return null;
      const used = reader.used(completed, completed.rpc_id);
      return used && { ...used, failure: acpTurnFailure("rate_limited", cursor, completed) };
    },
  };
}

/** What one ACP harness says and expects. Everything else of its seat is in `acpDriver`. */
export interface AcpAdapter {
  harness: AcpHarness;
  /** The child and what the host applies to the session it opens. */
  host(ctx: AcpHostContext): Omit<AcpHostLaunchOptions, "meta" | "mode" | "autoApprove" | "goal" | "promptText">;
  /** The agent's own goal: its slash command and the `_meta` key of the state it pushes. Absent = none over ACP. */
  goal?: { command: string; meta: string };
  /** Change a running seat; null = a turn runs and nothing was sent. */
  configure(want: AcpSettings, seat: AcpConfigurableSeat): Promise<AcpSettingsResult | null>;
  /** Absent or null = the end record of a turn says all. `cursor` = where the turn is read from; null = not known. */
  turnReader?(meta: AgentMetadata, cursor: number | null): AcpTurnReader | null;
  /** The cause of a session that did not open, when it is one a caller branches on. */
  openFailure?(error: unknown): string | null;
}

export function acpDriver(adapter: AcpAdapter): MachineSeatDriver {
  const { harness } = adapter;
  const argv = (mode: "new" | "load", bin: string, model: string | null, effort: string | null, prompt: string | null, meta: AgentMetadata): string[] => {
    const refusal = meta.write_scope === undefined ? null : harnessRefusal(harness, "write_scope");
    if (refusal) throw launchInputRefusal(harness, refusal);
    const readOnly = meta.write_scope === "read-only";
    return buildAcpMachineHostArgv({ ...adapter.host({ mode, bin, model, effort, prompt, meta, readOnly }), meta, mode, goal: adapter.goal, promptText: prompt,
      autoApprove: meta.auto_approve === true && !readOnly });
  };
  return {
    harness,
    acp: adapter,
    vendor: harnessRow(harness).kind,
    protocol: "acp",
    artifactSuffixes: [
      ".acp-stream.jsonl",
      ".acp-input.jsonl",
      ".acp-machine-state.json",
      ".acp-machine-state.json.first-prompt",
      ".acp-machine-state.json.mcp-servers",
    ],
    filePath: agentAcpMachineFilePath,
    observerScreen: acpMachineObserverScreen,
    async readStream(seat, opts) {
      const { lines, cursor, at_end, state } = await readAcpStream(seat, opts);
      return { lines, cursor, at_end, state: { state: state.state, reason: state.reason,
        pending: state.pending.map(request => ({ request_id: request.request_id, subtype: request.method, tool_name: null,
          stream_offset: request.stream_offset, stream_end: request.stream_end })),
        ...(state.effective ? { effective: state.effective } : {}) } };
    },
    appendInput: appendAcpInput,
    waitInputConsumed: waitAcpInputConsumed,
    machineState: seat => {
      const file = readAcpMachineState(seat);
      const state = file?.state ?? "starting";
      return state === "idle" && safeStatSize(agentAcpMachineFilePath(seat.aiterm_session, seat.launch_id, "input")) > (file?.input_bytes_consumed ?? 0) ? "busy" : state;
    },
    interrupt: seat => { appendAcpInput(seat, [{ type: "control", request: { subtype: "cancel" } }]); },
    launchArgv: (bin, model, effort, prompt, meta) => argv("new", bin, model, effort, prompt, meta),
    buildLaunchCmd: (bin, model, effort, prompt, meta) => formatAcpHostLaunchCmd(argv("new", bin, model, effort, prompt, meta)),
    resumeArgv: (bin, model, effort, meta) => argv("load", bin, model, effort, null, meta),
  };
}
