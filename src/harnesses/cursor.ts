import { authUrl, type AgentAuthPlan, type AgentAuthStatus, type AgentAuthPane } from "../agent-auth.js";
// Cursor Agent CLI 固有の制御。通常 ~/.cursor を共有し、完了正本は
// launch markerで一意にbindした agent transcript の turn_ended とする。
import { callerFilePath } from "../agent-shared.js";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { randomBytes } from "node:crypto";
import { AitermError, launchAuthRequired } from "../errors.js";
import { runAgentControlCommand } from "../agent-resolver.js";
import { checkedCatalog, type AgentModelCatalog } from "../model-catalog.js";
import { FastModeError } from "../fast-mode.js";
import {
  AGENT_DONE_POLL_MS,
  CURSOR_SCREEN_POLL_MS,
  pollGate,
  AGENT_EVENT_MAX_BYTES,
  agentEventPath,
  fileRecords,
  agentHarness,
  agentLineageFields,
  agentMetadataPath,
  createEmpty0600,
  readFileRange,
  safeStatSize,
  shq,
  sleep,
  subagentInstruction,
  writeAgentMetadata,
  writeScopeLaunchNote,
  writeText0600,
} from "../agent-shared.js";
import { fileChanges, fileStamp } from "../machine-stream-wait.js";
import type { CompletedTurn, ConversationTurns } from "../completed-turns.js";
import { assertCallerEnv, checkCallerInput, readCallerText, writeCallerJson, type CallerServer } from "./caller-mcp.js";
import type {
  AgentDoneEvent,
  AgentKind,
  AgentLineageContext,
  AgentMetadata,
  AgentWaitObservation,
  InitialPromptState,
} from "../agent-shared.js";

const CURSOR_TRANSCRIPT_MATCH_MAX_BYTES = 1024 * 1024;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// Cursor Agentはextended keyboard protocolを有効にするため、通常のtmux Enterではなく
// CSI-uのEnterを送る。呼び出し側へCursor固有の端末方言を漏らさない。
export const CURSOR_SUBMIT_SEQUENCE = "\x1b[13u";

export function realCursorHome(): string {
  return path.join(process.env.HOME ?? os.homedir(), ".cursor");
}

// Cursor公式CLIの workspace ID と同じ変換（utils/workspace-paths.js）。
export function cursorWorkspaceId(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9]/g, "-").replace(/-+/g, "-").replace(/^-+|-+$/g, "");
}

export function cursorTranscriptRoot(meta: AgentMetadata): string | null {
  if (meta.kind !== "cursor" || !meta.cursor_home) return null;
  return path.join(meta.cursor_home, "projects", cursorWorkspaceId(meta.cwd ?? process.cwd()), "agent-transcripts");
}

export function cursorTranscriptForSession(meta: AgentMetadata, harnessSessionId: string): string | null {
  const root = cursorTranscriptRoot(meta);
  if (!root || !UUID_RE.test(harnessSessionId)) return null;
  return path.join(root, harnessSessionId, `${harnessSessionId}.jsonl`);
}

export function listCursorTranscripts(meta: AgentMetadata): string[] {
  const root = cursorTranscriptRoot(meta);
  if (!root) return [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((entry) => entry.isDirectory() && UUID_RE.test(entry.name))
    .map((entry) => path.join(root, entry.name, `${entry.name}.jsonl`))
    .filter((file) => {
      try { return fs.statSync(file).isFile(); } catch { return false; }
    })
    .sort();
}

export function cursorTranscriptMatchesLaunch(file: string, meta: AgentMetadata): boolean {
  const createdAt = Date.parse(meta.created_at);
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || (Number.isFinite(createdAt) && st.mtimeMs + 5_000 < createdAt)) return false;
  } catch {
    return false;
  }
  const size = Math.min(safeStatSize(file), CURSOR_TRANSCRIPT_MATCH_MAX_BYTES);
  if (size === 0) return false;
  const marker = `AITERM_AGENT_LAUNCH_ID=${meta.launch_id}`;
  for (const line of readFileRange(file, 0, size).toString("utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const record = JSON.parse(line);
      if (
        record?.role === "user" &&
        Array.isArray(record?.message?.content) &&
        record.message.content.some((item: any) => item?.type === "text" && typeof item?.text === "string" && item.text.includes(marker))
      ) return true;
    } catch {
      // Cursorが末尾を書込み中なら次のpollで完結してから読む。
    }
  }
  return false;
}

export function cursorTranscript(meta: AgentMetadata): string | null {
  if (meta.kind !== "cursor") return null;
  if (meta.vendor_session_id) {
    const bound = cursorTranscriptForSession(meta, meta.vendor_session_id);
    return bound && fs.existsSync(bound) ? bound : null;
  }
  const matches = listCursorTranscripts(meta).filter((file) => cursorTranscriptMatchesLaunch(file, meta));
  if (matches.length > 1) {
    throw new AitermError("The shared Cursor home has multiple transcripts with the same launch marker. Close the session and launch again.", 2);
  }
  return matches[0] ?? null;
}

export function cursorTranscriptSessionId(file: string): string | null {
  const id = path.basename(path.dirname(file));
  return UUID_RE.test(id) ? id : null;
}

export function bindCursorTranscriptSession(meta: AgentMetadata): string | null {
  const transcript = cursorTranscript(meta);
  if (!transcript) return null;
  const harnessSessionId = cursorTranscriptSessionId(transcript);
  if (harnessSessionId && !meta.vendor_session_id) {
    meta.vendor_session_id = harnessSessionId;
    writeAgentMetadata(meta);
  }
  return transcript;
}

// Cursorは、turnが誤りで終わると、turn_endedへ status "error" と文を書く（普通の終わりは "success" で、errorは無い）。
// 実記録（2026-08-24〜09-28、macbook 23件・rabbit 1件）にあった文:
//   "[unavailable] Error" / "[resource_exhausted] Error"（サービスの誤り）
//   "You've hit your usage limit You've saved $… Your usage limits will reset when …" / "Other Models usage limit reached Switched to …"（利用上限）
//   "User aborted request"（席で止めたturn）
// 席で止めたturnは誤りに数えない（今までどおり完了として返す）。文は呼んだ側の画面にそのまま出るので、1行にしてURLを伏せ、長さを切る。
const CURSOR_ERROR_LINE_MAX = 200;
const CURSOR_LIMIT_LINE_MAX = 600;
export function cursorTurnError(record: any): { message: string; kind: string | null; limit: boolean } | null {
  if (record?.type !== "turn_ended" || record?.status !== "error") return null;
  const flat = typeof record.error === "string" ? record.error.replace(/\s+/g, " ").trim() : "";
  if (/^user aborted request\b/i.test(flat)) return null;
  const limit = /usage limit/i.test(flat);
  const text = flat.replace(/https?:\/\/[^\s)\]>"']+/gi, "…") || "The Cursor turn ended in error (the record has no reason text)";
  const max = limit ? CURSOR_LIMIT_LINE_MAX : CURSOR_ERROR_LINE_MAX;
  return {
    message: text.length > max ? `${text.slice(0, max - 1)}…` : text,
    kind: /^\[([a-z][a-z0-9_]*)\]/i.exec(flat)?.[1].toLowerCase() ?? null,
    limit,
  };
}

export function cursorCompletionEvent(
  meta: AgentMetadata,
  harnessSessionId: string | null,
  record: any,
  turnId: string,
): AgentDoneEvent | null {
  if (meta.kind !== "cursor" || record?.type !== "turn_ended" || typeof record?.status !== "string") return null;
  return {
    type: "agent_done",
    vendor: "cursor",
    aiterm_session: meta.aiterm_session,
    launch_id: meta.launch_id,
    vendor_session_id: harnessSessionId,
    turn_id: turnId,
    operation_id: null,
    reason: `Cursor transcript turn_ended:${record.status}`,
    done_status: cursorTurnError(record) ? "turn_error" : "turn_done",
    stop_hook_active: false,
    at: new Date().toISOString(),
  };
}

type CursorTranscriptState = {
  userTurns: number;
  terminalRecord: any | null;
  malformedEvents: number;
};

function cursorTranscriptState(file: string): CursorTranscriptState {
  let userTurns = 0;
  let terminalRecord: any | null = null;
  let malformedEvents = 0;
  let lastRecordWasTurnEnded = false;
  let body: string;
  try {
    body = fs.readFileSync(file, "utf8");
  } catch {
    return { userTurns, terminalRecord, malformedEvents };
  }
  for (const line of body.split("\n")) {
    if (!line.trim()) continue;
    if (Buffer.byteLength(line, "utf8") > AGENT_EVENT_MAX_BYTES) {
      malformedEvents++;
      lastRecordWasTurnEnded = false;
      continue;
    }
    let record: any;
    try { record = JSON.parse(line); } catch {
      malformedEvents++;
      lastRecordWasTurnEnded = false;
      continue;
    }
    if (record?.role === "user") userTurns++;
    lastRecordWasTurnEnded = record?.type === "turn_ended" && typeof record?.status === "string";
    terminalRecord = lastRecordWasTurnEnded ? record : null;
  }
  return { userTurns, terminalRecord: lastRecordWasTurnEnded ? terminalRecord : null, malformedEvents };
}

// Cursorは次turn開始時に直前の末尾 turn_ended 行を置換するため、byte EOFは安定境界にならない。
// transcriptに残り続けるuser record数を、Cursor harnessだけの単調なcompletion cursorとして使う。
export function cursorTurnBoundary(meta: AgentMetadata): number {
  const transcript = cursorTranscript(meta);
  return transcript ? cursorTranscriptState(transcript).userTurns : 0;
}

export function latestCursorCompletion(
  meta: AgentMetadata,
  readTranscriptLines: (file: string, from?: number) => Iterable<string>,
): AgentDoneEvent | null {
  const transcript = cursorTranscript(meta);
  if (!transcript) return null;
  const harnessSessionId = meta.vendor_session_id ?? cursorTranscriptSessionId(transcript);
  // callerとの共通signatureを保つ。Cursorのturn境界はbyte列でなくuser turn数を使う。
  void readTranscriptLines;
  const state = cursorTranscriptState(transcript);
  return state.terminalRecord
    ? cursorCompletionEvent(meta, harnessSessionId, state.terminalRecord, `cursor:${state.userTurns}`)
    : null;
}

export async function observeCursorDone(
  meta: AgentMetadata,
  timeout: number,
  requestedCursor: number | null | undefined,
  readScreen: (aitermSession: string) => string,
  signal?: AbortSignal,
): Promise<AgentWaitObservation> {
  const metadataFile = agentMetadataPath(meta.aiterm_session, meta.launch_id);
  let transcript = cursorTranscript(meta);
  const startBoundary = requestedCursor ?? (transcript ? cursorTranscriptState(transcript).userTurns : 0);
  let malformedEvents = 0;
  const deadline = performance.now() + timeout * 1000;
  // 画面を読むたびにtmuxを1回起動する。完了の見回りより間隔を空け、1回読んだ画面で利用上限とhook拒否の両方を見る。
  const screenDue = pollGate(CURSOR_SCREEN_POLL_MS);
  const observation = (
    outcome: AgentWaitObservation["outcome"],
    ev: AgentDoneEvent | null = null,
    rateLimit: string | null = null,
    error: string | null = null,
    errorKind: string | null = null,
  ): AgentWaitObservation => ({
    schema: "aiterm.agent-wait-result.v1",
    session_id: meta.aiterm_session,
    launch_id: meta.launch_id,
    vendor: "cursor",
    harness: agentHarness("cursor"),
    outcome,
    operation_id: null,
    vendor_session_id: ev?.vendor_session_id ?? meta.vendor_session_id ?? null,
    turn_id: ev?.turn_id ?? null,
    malformed_events: malformedEvents,
    at: ev?.at ?? null,
    rate_limit: rateLimit,
    error,
    error_kind: errorKind,
  });

  const changes = fileChanges(signal);
  let read: { stamp: string; state: CursorTranscriptState } | undefined;
  try {
    for (;;) {
      signal?.throwIfAborted();
      if (!fs.existsSync(metadataFile)) return observation("closed");
      transcript ??= cursorTranscript(meta);
      if (transcript) {
        // The whole transcript is parsed: only again when it changed, not at each look at the screen.
        const stamp = fileStamp(transcript);
        if (read?.stamp !== stamp) read = { stamp, state: cursorTranscriptState(transcript) };
        const state = read.state;
        malformedEvents = state.malformedEvents;
        if (state.userTurns > startBoundary && state.terminalRecord) {
          const harnessSessionId = meta.vendor_session_id ?? cursorTranscriptSessionId(transcript);
          const done = cursorCompletionEvent(meta, harnessSessionId, state.terminalRecord, `cursor:${state.userTurns}`);
          if (done) {
            // 誤りで終わったturnを完了として返すと、失敗が空の回答に見える。Codexと同じく、typedな終了として返す（ADR 0106）。
            const failed = cursorTurnError(state.terminalRecord);
            if (failed?.limit) {
              const observed = observation("rate_limited", done, failed.message);
              const otherModels = /^Other Models usage limit reached\b/.test(failed.message);
              const explicitQuota = otherModels || /^You've hit your usage limit(?:[ .·]|$)/.test(failed.message);
              if (explicitQuota && requestedCursor != null && state.userTurns === requestedCursor + 1 && harnessSessionId) {
                observed.quota_exhaustion = { source: "cursor_transcript", ...(otherModels ? { group: "Other Models" } : {}) };
                observed.failure = { category: "rate_limited", execution: "unknown",
                  boundary: { event_cursor: requestedCursor, operation_id: null, turn_id: done.turn_id },
                  terminal: true, future_effects: "unknown" };
              }
              return observed;
            }
            return failed ? observation("error", done, null, failed.message, failed.kind) : observation("done", done);
          }
        }
      }
      // 最初の周回では必ず読む（timeout=0の照会も1回は読む）。
      if (screenDue()) {
        const screen = readScreen(meta.aiterm_session);
        const providerFailure = cursorProviderFailure(screen);
        if (providerFailure) return observation("error", null, null, providerFailure.message, providerFailure.kind);
        const limited = cursorUsageLimit(screen)?.message ?? null;
        if (limited) return observation("rate_limited", null, limited);
        // 拒否されたpromptのturnは始まらず、完了も来ない。拒否の表示は数秒で消えるので、見えている間に終わらせる。
        const hookBlocked = cursorHookBlocked(screen);
        if (hookBlocked) return observation("error", null, null, `USER_HOOK_BLOCKED: ${hookBlocked.message}`);
      }
      if (performance.now() >= deadline) return observation(timeout === 0 ? "running" : "timeout");
      // Until the transcript of the seat is known there is no file to watch.
      await changes.next([metadataFile, transcript], Math.min(deadline, transcript ? screenDue.dueAt() : performance.now() + AGENT_DONE_POLL_MS));
    }
  } finally { changes.close(); }
}

export function cursorTranscriptText(
  meta: AgentMetadata,
  readTranscriptLines: (file: string, from?: number) => Iterable<string>,
  transcriptUnavailable: () => never,
): string | null {
  const transcript = cursorTranscript(meta);
  if (!transcript) transcriptUnavailable();
  // tool_useで区切った本文の塊を持つ。道具を呼ぶ前の文は作業途中の報告なので、回答は最後の塊だけにする。
  let current: string[][] = [[]];
  // 回答の場所が分かるturnか。assistant行があり、そのpartがtextとtool_useだけの時に限る（実記録にあるのはこの2種類）。
  // 知らないpartがあるturnは、本文がそこへ移ったのかもしれないので「回答が空」とは言わない。
  let assistantRows = 0;
  let unknownParts = false;
  let completed: { chunks: string[][]; located: boolean } | null = null;
  for (const line of readTranscriptLines(transcript)) {
    if (!line.trim()) continue;
    let record: any;
    try { record = JSON.parse(line); } catch { continue; }
    if (record?.role === "user") {
      current = [[]];
      assistantRows = 0;
      unknownParts = false;
    }
    if (record?.role === "assistant" && Array.isArray(record?.message?.content)) {
      assistantRows += 1;
      for (const part of record.message.content) {
        if (part?.type === "text" && typeof part?.text === "string") current.at(-1)!.push(part.text);
        else if (part?.type === "tool_use") { if (current.at(-1)!.length > 0) current.push([]); }
        else unknownParts = true;
      }
    }
    if (record?.type === "turn_ended") {
      completed = { chunks: current.map((chunk) => [...chunk]), located: assistantRows > 0 && !unknownParts };
    }
  }
  if (completed === null) transcriptUnavailable();
  const text = (completed.chunks.filter((chunk) => chunk.length > 0).at(-1) ?? []).join("\n");
  if (text.trim()) return text;
  return completed.located ? "" : null;
}

/** What was submitted, without what Cursor and the launch put around it. */
function cursorUserText(meta: AgentMetadata, record: any): string {
  const content = Array.isArray(record.message?.content) ? record.message.content : [];
  const text = content.flatMap((part: any) => part?.type === "text" && typeof part.text === "string" ? [part.text] : []).join("\n")
    .replace(/^<timestamp>[^<]*<\/timestamp>\s*/, "").replace(/^<user_query>\n?([\s\S]*?)\n?<\/user_query>\s*$/, "$1");
  const preface = `${cursorLineagePreface(meta)}\n\n`;
  // A turn of an earlier launch carries that launch's marker.
  return text.startsWith(preface) ? text.slice(preface.length) : text.replace(/^<aiterm_subagent_context>[\s\S]*?<\/aiterm_subagent_context>\s*/, "");
}

/** The conversation's turns that ended with an answer, numbered like the completion cursor: by user records. Cursor writes no time. */
export function cursorCompletedTurns(meta: AgentMetadata): ConversationTurns | null {
  const transcript = cursorTranscript(meta);
  const conversationId = transcript && cursorTranscriptSessionId(transcript);
  return conversationId ? { conversationId, turns: cursorTurns(meta, transcript!) } : null;
}

function* cursorTurns(meta: AgentMetadata, transcript: string): Generator<CompletedTurn> {
  let turnNumber = 0, asked: string[] = [], text: string[] = [], beforeTool: string[] = [];
  const finished = (answer = text): CompletedTurn[] => {
    const user = asked.filter(Boolean).join("\n\n"), assistant = answer.join("\n");
    if (!user || !assistant.trim()) return [];
    asked = [];
    return [{ turnNumber, user, assistant }];
  };
  for (const record of fileRecords(transcript)) {
    if (record.role === "user") {
      // The next turn replaces the end record of the one before it. Text a tool call followed is no answer: this message came during the turn.
      yield* finished();
      turnNumber++;
      asked.push(cursorUserText(meta, record));
      text = []; beforeTool = [];
    } else if (record.role === "assistant" && Array.isArray(record.message?.content)) {
      for (const part of record.message.content) {
        if (part?.type === "text" && typeof part.text === "string") text.push(part.text);
        else if (part?.type === "tool_use") { if (text.length > 0) beforeTool = text; text = []; }
      }
    } else if (record.type === "turn_ended") {
      if (record.status === "success") yield* finished(text.length > 0 ? text : beforeTool);
      asked = []; text = [];
    }
  }
}

export function createCursorAgentMetadata(
  name: string,
  cwd: string | null,
  initialPrompt: InitialPromptState,
  writeScope: string | undefined,
  lineage: AgentLineageContext,
): AgentMetadata {
  const launchId = randomBytes(16).toString("hex");
  const eventFile = agentEventPath(name, launchId);
  createEmpty0600(eventFile);
  const meta: AgentMetadata = {
    kind: "cursor",
    aiterm_session: name,
    launch_id: launchId,
    event_file: eventFile,
    created_at: new Date().toISOString(),
    cwd,
    ...(writeScope === undefined ? {} : { write_scope: writeScope }),
    vendor_session_id: null,
    initial_prompt: initialPrompt,
    hook_route: "shared_cursor_home",
    completion_route: "cursor_transcript",
    ...agentLineageFields(lineage),
    node_platform: process.platform,
    cursor_home: realCursorHome(),
  };
  writeAgentMetadata(meta);
  return meta;
}

export function validateCursorModelEffort(model: string | null, effort: string | null): void {
  if (!effort) return;
  if (!model) throw new AitermError("When specifying reasoning_effort for Cursor CLI, also specify model", 2);
  if (model.includes("[") || model.includes("]")) {
    throw new AitermError("The Cursor CLI model already has a parameter override. It cannot be specified together with reasoning_effort", 2);
  }
}

export function cursorModelArgument(model: string | null, effort: string | null, fast = false): string | null {
  if (!model) return null;
  // fastは完成形のIDの末尾（`<model>[-<effort>]-fast`）。そのIDが一覧にあるかは assertCursorModelAvailable が見る。
  return `${model}${effort ? `-${effort}` : ""}${fast ? "-fast" : ""}`;
}

/** modelへ直に書かれたIDが、fast版の完成形か（`composer-2.5-fast`、`gpt-5.3-codex-low-fast`）。 */
export function cursorModelIsFastVariant(model: string | null): boolean {
  return !!model && model.endsWith("-fast");
}

const CURSOR_AUTH_TIMEOUT_MS = 5_000;
const CURSOR_MODELS_TIMEOUT_MS = 5_000;
const CURSOR_MODELS_MAX_BYTES = 256 * 1024;

export async function cursorModelCatalog(bin: string, cwd: string): Promise<string[]> {
  return (await cursorModelLines(bin, cwd)).map((line) => line.id);
}

export async function cursorModelLines(bin: string, cwd: string): Promise<{ id: string; label: string }[]> {
  const result = await runAgentControlCommand(bin, ["models"], {
    kind: "cursor",
    cwd,
    env: process.env,
    timeout: CURSOR_MODELS_TIMEOUT_MS,
    maxBuffer: CURSOR_MODELS_MAX_BYTES,
    windowsHide: true,
  });
  if (result.error || result.status !== 0) {
    const detail = result.error?.message || result.stderr?.trim() || `exit=${result.status ?? "unknown"}`;
    throw new AitermError(`Cannot get the Cursor model catalog: ${detail}`, 2);
  }
  const text = result.stdout.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "");
  if (!/^Available models\s*$/m.test(text)) {
    throw new AitermError("Invalid output format of the Cursor model catalog (no Available models)", 2);
  }
  const models = text.split(/\r?\n/).flatMap((line) => {
    const match = line.match(/^([^\s]+)\s+-\s+(.+)$/);
    return match ? [{ id: match[1], label: match[2].replace(/[\u200b\s]+$/u, "") }] : [];
  });
  if (models.length === 0) throw new AitermError("The Cursor model catalog has no available models", 2);
  return models;
}

const CURSOR_EFFORT_LABELS: Readonly<Record<string, string>> = {
  none: "None",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra High",
  "extra-high": "Extra High",
  max: "Max",
};

// Cursorのcatalogは「素のmodel ID + effort（+ -fast）」を連結した完成形で並ぶ。Aitermは起動時にmodelとeffortを
// `${model}-${effort}` へ連結し、稼働中はparameter画面でeffortを選び直す。候補は素のIDとそのIDで作れるeffortにする。
// -fast版やeffortが途中に入るID（claude-4.6-sonnet-medium-thinking等）は連結で作れないので候補にしない
// （BellTeamの裁定 2026-09-03。使う時はeffortなしで完成形をmodelに指定する）。
const CURSOR_EFFORT_TOKENS = ["none", "minimal", "low", "medium", "high", "xhigh", "extra-high", "max"];
const CURSOR_EFFORT_SUFFIXES = [...CURSOR_EFFORT_TOKENS].sort((a, b) => b.length - a.length);
// parameter画面にラベルの無いminimalは稼働中に選び直せないので出さない（cursorEffortNavigation）。
const CURSOR_SELECTABLE_EFFORTS = CURSOR_EFFORT_TOKENS.filter((effort) => effort in CURSOR_EFFORT_LABELS);

function cursorBaseModel(id: string): { base: string; effort: string | null; fast: boolean } | null {
  const fast = id.endsWith("-fast");
  let rest = fast ? id.slice(0, -"-fast".length) : id;
  let effort: string | null = null;
  for (const token of CURSOR_EFFORT_SUFFIXES) {
    if (rest.endsWith(`-${token}`)) {
      rest = rest.slice(0, -(token.length + 1));
      effort = token;
      break;
    }
  }
  const parts = rest.split("-");
  const embedded = parts.some((part) => CURSOR_EFFORT_TOKENS.includes(part) || part === "fast") ||
    CURSOR_EFFORT_TOKENS.some((token) => token.includes("-") && rest.includes(`-${token}`));
  return embedded ? null : { base: rest, effort, fast };
}

export async function cursorModelChoices(bin: string, cwd: string): Promise<AgentModelCatalog> {
  return cursorCatalogFromLines(await cursorModelLines(bin, cwd));
}

/** `cursor-agent models` の各行（IDと表示名）から、素のmodel IDとeffortの候補を作る。 */
export function cursorCatalogFromLines(lines: { id: string; label: string }[]): AgentModelCatalog {
  const choices = new Map<string, { efforts: Set<string>; label: string | null }>();
  let defaultModel: string | null = null;
  // fast: true で起こす時に渡すID。鍵は `${model}` と `${model}-${effort}`、値は一覧にある `-fast` 付きの完成形。
  const fastIds: Record<string, string> = {};
  for (const line of lines) {
    const parsed = cursorBaseModel(line.id);
    if (!parsed) continue;
    const choice = choices.get(parsed.base) ?? { efforts: new Set<string>(), label: null };
    if (parsed.fast) fastIds[parsed.effort ? `${parsed.base}-${parsed.effort}` : parsed.base] = line.id;
    // -fast版だけにあるeffortは `${model}-${effort}` の連結で作れないので数えない。
    if (parsed.effort && !parsed.fast) choice.efforts.add(parsed.effort);
    if (line.id === parsed.base) {
      choice.label = line.label.replace(/\s*\([^)]*\)\s*$/, "");
      if (/\((?:[^)]*,\s*)?default\)\s*$/.test(line.label)) defaultModel = parsed.base;
    }
    choices.set(parsed.base, choice);
  }
  return checkedCatalog("Cursor", {
    source: "cursor-agent models",
    harness_version: null,
    default_model: defaultModel,
    adapter_efforts: {},
    models: [...choices].map(([id, choice]) => ({
      id,
      display_name: choice.label,
      efforts: CURSOR_SELECTABLE_EFFORTS.filter((effort) => choice.efforts.has(effort)),
      default_effort: null,
      hidden: false,
      // そのmodelのどれかの組（effortなし、またはeffort付き）にfast版がある。組ごとの有無は起動時に一覧で確かめる。
      fast: Object.keys(fastIds).some((key) => key === id || key.startsWith(`${id}-`)),
    })),
    fast_ids: fastIds,
  });
}

export async function assertCursorModelAvailable(bin: string, cwd: string, model: string, effort: string | null, fast = false): Promise<void> {
  const effective = cursorModelArgument(model, effort, fast) as string;
  const models = await cursorModelCatalog(bin, cwd);
  if (fast && !models.includes(effective)) {
    throw new FastModeError("FAST_MODE_NOT_SUPPORTED",
      `${JSON.stringify(effective)} is not in the Cursor list (fast version of model=${model}${effort ? `, reasoning_effort=${effort}` : ""}). Not launched.`);
  }
  const available = effort || fast ? models.includes(effective) : models.includes(model) || models.some(id => cursorBaseModel(id)?.base === model);
  if (!available) {
    throw new AitermError(
      `${JSON.stringify(effective)} is not in the Cursor model catalog. ` +
        "No canonical ID built from model and reasoning_effort exists, so launch was aborted without falling back to another model",
      2,
    );
  }
}

export function cursorEffortNavigation(screen: string, effort: string): { down: number; label: string } {
  const label = CURSOR_EFFORT_LABELS[effort.toLowerCase()];
  if (!label) throw new AitermError(`Cursor reasoning_effort ${JSON.stringify(effort)} is not supported`, 2);
  const choices = cursorParameterLines(screen).flatMap((line) => {
    const match = line.match(/^\s*(→\s*)?[●○◯]\s+(.+?)(?:\s+✓)?\s*$/);
    return match ? [{ selected: !!match[1], label: match[2] }] : [];
  });
  const current = choices.findIndex((choice) => choice.selected);
  const target = choices.findIndex((choice) => choice.label === label);
  if (current < 0 || target < 0) {
    throw new AitermError(`The Cursor model parameter screen has no reasoning effort ${label}`, 2);
  }
  return { down: (target - current + choices.length) % choices.length, label };
}

export async function assertCursorAuthenticationReady(bin: string): Promise<void> {
  const result = await runAgentControlCommand(bin, ["status"], {
    kind: "cursor",
    cwd: process.cwd(),
    timeout: CURSOR_AUTH_TIMEOUT_MS,
    maxBuffer: 64 * 1024,
  });
  const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  if (result.error == null && result.status === 0 && !/not logged in|unauthenticated|sign in/i.test(output)) return;
  if (/not logged in|unauthenticated|sign in/i.test(output)) {
    throw launchAuthRequired("cursor-cli", "Cursor Agent CLI is not authenticated. No session was created. Complete the official `agent login` once in a normal terminal.");
  }
  const timedOut = result.error && (result.error as NodeJS.ErrnoException).code === "ETIMEDOUT";
  throw new AitermError(
    `Cannot confirm the Cursor Agent CLI authentication status before launch${timedOut ? " (timed out after 5 seconds)" : ""}. No session was created. ` +
      "Confirm that `agent status` succeeds in a normal terminal.",
    2,
  );
}

// ---- Caller launch fields (launch-identity-input.md "Caller launch fields"). Cursor has no per-run instruction channel, so the
// text joins Aiterm's first-prompt block; the servers are a per-seat plugin folder passed as --plugin-dir. Both live in Aiterm state.

/** Cursor expands ${env:NAME} in headers and stdio env from the seat's environment, so no secret value is written. */
export function cursorCallerMcpJson(servers: CallerServer[]): { mcpServers: Record<string, unknown> } {
  return { mcpServers: Object.fromEntries(servers.map(server => [server.name, server.transport === "stdio" ? {
    command: server.command, args: server.args,
    env: Object.fromEntries(Object.entries(server.env).map(([key, value]) => [key, value === `\${${key}}` ? `\${env:${key}}` : value])),
  } : {
    url: server.url,
    ...(server.headers.length ? { headers: Object.fromEntries(server.headers.map(header => [header.name,
      header.kind === "bearer" ? `Bearer \${env:${header.value}}` : header.kind === "env" ? `\${env:${header.value}}` : header.value])) } : {}),
  }])) };
}

export function checkCursorCallerInput(prompt: string | null | undefined, mcp: unknown): CallerServer[] {
  return checkCallerInput("CURSOR", prompt, mcp);
}

export function writeCursorCallerFiles(meta: AgentMetadata, prompt: string | null, mcp: Record<string, unknown> | null, valueOf: (name: string) => string | undefined): void {
  const servers = checkCursorCallerInput(prompt, mcp);
  assertCallerEnv("CURSOR", servers, valueOf);
  if (prompt !== null) {
    const file = callerFilePath("cursor", "cursor_caller_prompt_file", meta.aiterm_session);
    writeText0600(file, prompt);
    meta.cursor_caller_prompt_file = file;
  }
  if (mcp !== null) {
    const dir = callerFilePath("cursor", "cursor_caller_mcp_dir", meta.aiterm_session);
    writeCallerJson(path.join(dir, ".cursor-plugin", "plugin.json"), { name: "aiterm-caller", version: "1.0.0", description: "MCP servers Aiterm adds for this seat" });
    writeCallerJson(path.join(dir, "mcp.json"), cursorCallerMcpJson(servers));
    meta.cursor_caller_mcp_dir = dir;
  }
}

/** 起動argv（先頭が実行ファイル）。paneのshellに合わせた引用は呼び出し側が行う。 */
export function cursorAgentArgv(
  bin: string,
  model: string | null,
  effort: string | null,
  prompt: string | null,
  meta: AgentMetadata | null,
  fast = false,
): string[] {
  validateCursorModelEffort(model, effort);
  const parts = [bin];
  const modelArg = cursorModelArgument(model, effort, fast);
  if (modelArg) parts.push("--model", modelArg);
  // managed agentは人の対話承認を待てない。Cursor公式の無人運転フラグで
  // workspace・MCP server・各tool callの確認をadapter内に閉じ込める。
  parts.push("--force", "--approve-mcps", "--trust");
  if (meta?.kind === "cursor" && meta.cursor_caller_mcp_dir) parts.push("--plugin-dir", meta.cursor_caller_mcp_dir);
  if (meta?.kind === "cursor" && meta.write_scope === "read-only") parts.push("--mode", "ask");
  if (prompt) parts.push(meta ? cursorPromptWithLineage(meta, prompt) : prompt);
  return parts;
}

export function buildCursorAgentCmd(
  bin: string,
  model: string | null,
  effort: string | null,
  prompt: string | null,
  meta: AgentMetadata | null,
  fast = false,
): string {
  // 固定の語彙（--force、--mode ask等）は引用しない。実行ファイル、model、promptだけを引用する。
  const argv = cursorAgentArgv(bin, model, effort, prompt, meta, fast);
  return argv.map((part, index) =>
    index === 0 || argv[index - 1] === "--model" || argv[index - 1] === "--plugin-dir" || (prompt !== null && index === argv.length - 1) ? shq(part) : part,
  ).join(" ");
}

/**
 * Windows native paneのPowerShell 7で走らせる起動行。WindowsのCursor Agentは、Git Bash配下で起動すると
 * hookへ渡すJSONの先頭にUTF-8 BOMを付け、BOMを読めない利用者hookが送信を止める（fox実測 2026-09-26:
 * Git Bash配下は全てprompt_historyだけ残りstore.dbが作られず、PowerShell 7 paneからは同じhookで通る）。
 */
export { windowsAgentLaunchLine as cursorPwshLaunchLine, windowsAgentArgv as cursorPwshArgv } from "../agent-resolver.js";

/** Aiterm's lineage block, then the caller's text: the one block that precedes the first prompt (Cursor has no system channel). */
export function cursorLineagePreface(meta: AgentMetadata): string {
  const caller = readCallerText(meta.cursor_caller_prompt_file);
  return caller === null ? subagentInstruction(meta) : `${subagentInstruction(meta)}\n\n${caller}`;
}

export function cursorPromptWithLineage(meta: AgentMetadata, prompt: string): string {
  return `${cursorLineagePreface(meta)}\n\n${prompt}`;
}

export function cursorLaunchNote(model: string | null, effort: string | null, meta: AgentMetadata | null): string {
  const effective = cursorModelArgument(model, effort);
  const modelNote = effective ? ` model=${JSON.stringify(effective)} (argument)` : " model=Cursor CLI default";
  return `${modelNote}${writeScopeLaunchNote("cursor", meta?.write_scope)}`;
}

export const CURSOR_COMPOSER_MARKER_RE = /(?:^|\n)\s*(?:>|→|->)\s*(?:\n|$)/m;
// 送信後の残留検出では、本文が矢印と同じ行に残る現行UIもcomposerとして扱う。
// ready判定には使わない。本文入りcomposerを入力待ちと誤認させないため。
export const CURSOR_COMPOSER_CONTENT_MARKER_RE = /^\s*(?:->|>|→)(?:\s|$)/;
const CURSOR_FOLLOWUP_MARKER_RE = /(?:^|\n)\s*(?:→|->)\s*Add a follow-up\b/im;
const CURSOR_START_PROMPT_MARKER_RE = /(?:^|\n)\s*(?:→|->)\s*Plan,\s*search,\s*build anything\s*(?:\n|$)/im;

// Cursorは番が動いている間、足元に「ctrl+c to stop」を出す（実機採取）。動作中の印はこの1つの読みを、
// 入力欄の観測・上限とhook拒否の新旧の見分け・coreの動作中判定が共有する。
export function cursorTuiBusy(screen: string): boolean {
  return /ctrl\+c to stop/i.test(screen);
}

export function cursorTuiReady(screen: string): boolean {
  if (CURSOR_FOLLOWUP_MARKER_RE.test(screen)) return true;
  // 入力欄の案内（Plan, search, build anything）はCursorの入力欄だけが出す文なので、見出し（Cursor Agent）が画面の外へ流れた後も
  // 入力待ちと読む。まだ番を流していない席で `/model` の選ぶ画面を開いて閉じると、見出しは流れて戻らない（2026.10.01）。
  if (CURSOR_START_PROMPT_MARKER_RE.test(screen)) return true;
  return /Cursor Agent/i.test(screen) && CURSOR_COMPOSER_MARKER_RE.test(screen);
}

/** Current official billing refusal, not an idle/completed turn or an authentication error. */
export function cursorProviderFailure(screen: string): { kind: "prepaid_balance_exhausted"; message: string } | null {
  const clean = screen.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "");
  const heading = [...clean.matchAll(/^[ \t]*Error:[ \t]*[^\n]*/gim)].at(-1);
  if (!heading) return null;
  const current = clean.slice(heading.index!);
  const after = clean.slice(heading.index! + heading[0].length);
  if (cursorTuiBusy(after) || CURSOR_FOLLOWUP_MARKER_RE.test(after) || CURSOR_START_PROMPT_MARKER_RE.test(after)
    || after.split("\n").some(line => CURSOR_COMPOSER_CONTENT_MARKER_RE.test(line))) return null;
  try {
    const payload = JSON.parse(current.slice(current.indexOf(":") + 1).trim());
    if (payload?.error?.code !== "prepaid_balance_exhausted") return null;
  } catch { return null; }
  return { kind: "prepaid_balance_exhausted", message: "Cursor: prepaid_balance_exhausted" };
}

// 利用上限に達したCursorは、入力欄も戻さずに説明を出して止まる（2026.09.26-dd393fe、macOSで実測）。
// transcriptには、user turnを残さずにturn_ended（status "error"）だけを書く事がある（実記録で8件）。その時は完了の条件
// （user turnが増えている）に当たらないので、画面で見る。user turnがある時は、完了待ちが記録から読む（cursorTurnError）。
//   Error: You've hit your usage limit
//   You've saved $766 ... Switch to a different model or set a Spend Limit to continue with Sonnet. ...
//   fallbackModel: / spendLimitHit: true / chatMessage: ...
// 説明は空行か「key: value」行の手前まで。後ろに入力欄や実行中表示があれば別モデルで続けた後の履歴なので上限にしない。
export function cursorUsageLimit(screen: string): { message: string } | null {
  const clean = screen.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "");
  const heading = [...clean.matchAll(/^[ \t]*Error:[ \t]*(You'?ve hit your usage limit)[ \t]*$/gim)].at(-1);
  if (!heading) return null;
  const after = clean.slice(heading.index! + heading[0].length);
  if (cursorTuiBusy(after) || CURSOR_FOLLOWUP_MARKER_RE.test(after) || CURSOR_START_PROMPT_MARKER_RE.test(after)
    || after.split("\n").some(line => CURSOR_COMPOSER_CONTENT_MARKER_RE.test(line))) return null;
  const detail: string[] = [];
  for (const line of after.split("\n").slice(1)) {
    if (!line.trim() || /^\s*[A-Za-z]+:(?:\s|$)/.test(line)) break;
    detail.push(line.trim());
  }
  return { message: [`${heading[1]}.`, ...detail].join(" ") };
}

// Cursor Agentはpromptを送る前のhook（beforeSubmitPromptと、互換読込したClaude CodeのUserPromptSubmit）が
// 拒否すると、promptを捨てて入力欄を空に戻し、その下に「Hook blocked with message:」を数秒だけ出す。turnは始まらず、
// transcriptにもuser turnは残らない（v2026.09.26、Windows実機採取 2026-09-27）。
const CURSOR_HOOK_BLOCKED_RE = /^[ \t]*Hook blocked with message:[ \t]*(.*)$/gim;
const CURSOR_HOOK_BLOCKED_MESSAGE_LIMIT = 600;

export function cursorHookBlocked(screen: string): { message: string } | null {
  const clean = screen.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "");
  const hit = [...clean.matchAll(CURSOR_HOOK_BLOCKED_RE)].at(-1);
  if (!hit) return null;
  const after = clean.slice(hit.index! + hit[0].length);
  // 拒否の後に新しいturnが動いている画面は、古い表示の名残として数えない。
  if (cursorTuiBusy(after) || CURSOR_FOLLOWUP_MARKER_RE.test(after)) return null;
  const lines = [hit[1].trim()];
  for (const line of after.split("\n").slice(1)) {
    if (!line.trim()) break;
    lines.push(line.trim());
  }
  // hookを動かしたNode自身の警告は拒否の理由ではない。
  const message = lines.filter(line => line && !/ExperimentalWarning|--trace-warnings|^any time$/.test(line)).join(" ");
  return { message: (message || "(the hook gave no reason)").slice(0, CURSOR_HOOK_BLOCKED_MESSAGE_LIMIT) };
}

// 送信前hookの実行中、Cursorは入力欄の上に「Working」の回転表示だけを出し、入力欄はまだ「Plan, search, build anything」の
// ままで「ctrl+c to stop」も無い（v2026.09.26、Windows実機採取 2026-09-27）。turnはまだ始まっておらず、hookが拒否すればここで終わる。
const CURSOR_SPINNER_WORKING_RE = /^[ \t]*[⠀-⣿]+[ \t]+Working\b/m;

export function cursorPromptHooksRunning(screen: string): boolean {
  const tail = screen.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").split("\n").slice(-32).join("\n");
  return CURSOR_SPINNER_WORKING_RE.test(tail) && CURSOR_START_PROMPT_MARKER_RE.test(tail) && !cursorTuiBusy(tail);
}

export function cursorPaneObservation(screen: string): import("../agent-shared.js").HarnessPaneObservation {
  const tail = screen.split("\n").slice(-32).join("\n");
  const providerFailure = cursorProviderFailure(tail);
  if (providerFailure) return { state: "blocked", reason: providerFailure.kind, detail: providerFailure.message };
  if (cursorUsageLimit(tail)) return { state: "blocked", reason: "rate_limited" };
  const hookBlocked = cursorHookBlocked(tail);
  if (hookBlocked) return { state: "blocked", reason: "user_hook_blocked", detail: hookBlocked.message };
  if (cursorTuiBusy(tail)) return { state: "busy", reason: "turn_running" };
  if (cursorTuiReady(tail)) return { state: "idle", reason: "composer_ready" };
  return { state: "unknown", reason: "unrecognized_screen" };
}


export function cursorAuthPlan(): AgentAuthPlan { return { args: ["login"], env: [["NO_OPEN_BROWSER", "1"]] }; }

export async function cursorAuthStatus(bin: string, cwd: string, env = process.env): Promise<AgentAuthStatus> {
  const result = await runAgentControlCommand(bin, ["status"],
    { kind: "cursor", cwd, env, timeout: 5000, maxBuffer: 64 * 1024 });
  const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  if (!result.error && /not logged in|unauthenticated|sign in/i.test(output)) return { status: "unauthenticated", message: null };
  // 無効なtoken（期限切れ等）の時、公式statusは「Logged in (unable to fetch user details)」と終了0で答える（2026-10-05）。
  // 期限切れか、通信できないだけかは、この答えからは分からない。認証済みとは返さない。
  if (!result.error && /unable to fetch user details/i.test(output)) {
    return { status: "failed", message: "Cannot confirm the Cursor login (expired, or communication is unavailable). To log in again, add relogin:true to agent_auth start." };
  }
  // launcherと同じ公式status契約。stderrやアカウント情報はreceiptへ載せない。
  if (!result.error && result.status === 0) return { status: "authenticated", message: null };
  return { status: "failed", message: "Cannot confirm Cursor Agent CLI's official authentication status." };
}

export function cursorAuthPane(screen: string): AgentAuthPane {
  return { url: authUrl(screen, ["cursor.com", "www.cursor.com", "auth.cursor.com"]),
    user_code: null, input_required: false, message: null };
}

/**
 * `/model` の画面の今の姿を、画面の最後の行（操作の案内）で読む。list は選ぶ画面、parameters はパラメータの画面、null は閉じている。
 * Cursorは選ぶ画面を閉じても前の行を消さないので（上に残る）、文字の有無では今の姿が分からない。
 */
export function cursorPickerView(screen: string): "list" | "parameters" | null {
  const last = screen.split("\n").map((line) => line.trim()).filter(Boolean).at(-1) ?? "";
  if (/Enter to select\s*•\s*Esc to go back/.test(last)) return "parameters";
  if (/Enter to select\s*•\s*Tab to edit/.test(last)) return "list";
  return null;
}

/** 今開いているパラメータの画面の行（最後の「Edit Parameters」の見出しより後）。見出しが無ければ画面の全部。 */
function cursorParameterLines(screen: string): string[] {
  const lines = screen.split("\n");
  let title = lines.length - 1;
  while (title >= 0 && !lines[title].includes("Edit Parameters")) title--;
  return lines.slice(title + 1);
}

/** 今開いているパラメータの画面の選べる行。cursor は選択中（→）の行、label は印と✓を除いた名前（Low・High・Fast 等）。 */
export function cursorParameterRows(screen: string): { label: string; cursor: boolean }[] {
  return cursorParameterLines(screen).flatMap((line) => {
    const match = line.trim().match(/^(→\s*)?[●○◯◉]\s+(.+?)(?:\s+✓)?\s*$/u);
    return match ? [{ label: match[2], cursor: !!match[1] }] : [];
  });
}

/** 今開いているパラメータの画面で、そのeffortの行に選択済みの印（✓）が付いているか。 */
export function cursorEffortSelected(screen: string, label: string): boolean {
  return cursorParameterLines(screen).some((line) => new RegExp(`[●○◯]\\s+${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s+✓\\s*$`).test(line));
}

// ---- ファスト。Cursorは `/model` のパラメータの画面（Edit Parameters）に「Fast」の行がある（2026.10.01）。
//   入っていない: 「◯ Fast」 / 入っている: 「◉ Fast」。行が無いmodelはfastへ切り替えられない。

/** パラメータの画面のFastの行。state は今の入り切り、down は選択中（→）の行からFastの行までの下矢印の数。 */
export function cursorFastParameter(screen: string): { state: boolean; down: number } | null {
  if (!screen.includes("Edit Parameters")) return null;
  // 画面は行ごとに横へずれて描かれる事がある。行の中身だけを見る。
  const rows = cursorParameterLines(screen).map((line) => line.trim()).filter((line) => /^(?:→\s*)?[●○◯◉]\s+\S/u.test(line));
  const fast = rows.findIndex((line) => /^(?:→\s*)?[◯◉]\s+Fast\s*$/u.test(line));
  const selected = rows.findIndex((line) => line.startsWith("→"));
  if (fast < 0 || selected < 0) return null;
  return { state: rows[fast].includes("◉"), down: fast - selected };
}

/** 見出しのmodelの表示（「Codex 5.3 Low Fast」）が、ファストが入っている形か。 */
export function cursorHeaderShowsFast(screen: string): boolean | null {
  // 見出しは「<modelの表示>   <権限の表示>」の1行。権限の表示は Run Everything／Ask 等（画面の幅で後ろが切れる事がある）。
  const header = screen.split("\n").map((line) => line.trim())
    .filter((line) => /\S\s{2,}(?:Run|Auto-Run|Ask|Plan|Manual)\b/.test(line)).at(-1);
  if (!header) return null;
  return /\bFast\s{2,}/.test(header);
}

/**
 * Cursorが、起動の --model と `/model` の選択のたびに、利用者の ~/.cursor/cli-config.json へ書く項目（次の会話の既定のmodelとパラメータ）。
 * 書く版と書かない版がある（2026.10.01-14929f9は書く。fastを入れた選択なら `selectedModel.parameters` に fast: true が残る）。
 * 席だけの切り替えにするため、切り替えの直前の値へ戻す。
 */
export const CURSOR_DEFAULT_MODEL_KEYS: readonly string[] = [
  "model", "hasChangedDefaultModel", "modelParameters", "selectedModel", "modelSelectionHistory", "maxMode",
];

export function cursorUserConfigPath(cursorHome: string): string {
  return path.join(cursorHome, "cli-config.json");
}

// The ordinary interactive cancel gesture; not a process termination signal.
export const CURSOR_INTERRUPT_KEY = "C-c" as const;
