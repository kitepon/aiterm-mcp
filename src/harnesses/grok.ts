import { authUrl, type AgentAuthPlan, type AgentAuthStatus, type AgentAuthPane } from "../agent-auth.js";
// Grok 固有の制御。Composer は Cursor の model の一つであり、Grok CLI では扱わない
// （2026-09-27 grok 1.0.41 実測でcatalogに無い）。
// core 所有のサービス（transcript 行読取・rate limit 検知）は引数で注入し、
// 依存方向を core → harnesses → agent-shared の一方向に保つ。
import { callerFilePath } from "../agent-shared.js";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { AitermError } from "../errors.js";
import { runAgentProtocolCommand, runAgentControlCommand } from "../agent-resolver.js";
import { assertCallerEnv, checkCallerInput, readCallerText, resolveCallerHeader, resolveStdioEnv, type CallerServer } from "./caller-mcp.js";
import { catalogInvalid, catalogUnavailable, checkedCatalog, findJsonLine, processSummary, type AgentModelCatalog, type AgentModelChoice } from "../model-catalog.js";
import {
  shq,
  subagentInstruction,
  writeScopeLaunchNote,
  safeStatSize,
  readFileRange,
  sleep,
  agentMetadataPath,
  writeAgentMetadata,
  writeText0600,
  agentEventPath,
  fileRecords,
  createEmpty0600,
  agentLineageFields,
  AGENT_DONE_POLL_MS,
  AGENT_RATE_LIMIT_POLL_MS,
  pollGate,
  AGENT_EVENT_MAX_BYTES,
  AGENT_TURN_BOUNDARY_TAIL_BYTES,
  readTailLinesNewestFirst,
  GROK_TRANSCRIPT_INCREMENT_MAX_BYTES,
  agentHarness,
} from "../agent-shared.js";
import { launchEnvValue } from "../private-env.js";
import { fileChanges } from "../machine-stream-wait.js";
import type { CompletedTurn, ConversationTurns } from "../completed-turns.js";
import type { AgentKind, AgentMetadata, AgentDoneEvent, AgentWaitObservation, InitialPromptState, AgentLineageContext, HarnessPaneObservation } from "../agent-shared.js";

// ---- Caller launch fields (launch-identity-input.md "Caller launch fields"). The text joins the one --rules value;
// the servers are a per-seat agent definition passed as --agent. Both files live in Aiterm state (0600), never in ~/.grok or the project.

/** Grok does not expand ${VAR} in headers: 'Bearer ${NAME}' is bearer_token_env_var (read from the seat env at run time),
 * any other ${NAME} is written as the seat's value. `mcpServers` must be a LIST of entries (a map keyed by name silently
 * drops the whole file); the body stays empty so the default agent's prompt and tools are unchanged. YAML flow style is JSON. */
export function grokCallerAgentDefinition(servers: CallerServer[], valueOf: (name: string) => string | undefined): string {
  const entries = servers.map(server => {
    if (server.transport === "stdio") return { name: server.name, command: server.command, args: server.args, env: resolveStdioEnv("GROK", server, valueOf) };
    const headers: Record<string, string> = {};
    let bearer: string | undefined;
    for (const header of server.headers) {
      if (header.kind === "bearer") bearer = header.value;
      else headers[header.name] = resolveCallerHeader("GROK", header, valueOf);
    }
    return { name: server.name, type: "http", url: server.url, ...(Object.keys(headers).length ? { headers } : {}), ...(bearer ? { bearer_token_env_var: bearer } : {}) };
  });
  return `---\nname: aiterm-caller\ndescription: MCP servers Aiterm adds for this seat\nmcpServers: ${JSON.stringify(entries)}\n---\n`;
}

/** Pre-start check of the caller fields for a Grok launch (the servers, for the env check by the caller). */
export function checkGrokCallerInput(prompt: string | null | undefined, mcp: unknown): CallerServer[] {
  return checkCallerInput("GROK", prompt, mcp);
}

export function writeGrokCallerFiles(meta: AgentMetadata, prompt: string | null, mcp: Record<string, unknown> | null, valueOf: (name: string) => string | undefined): void {
  const servers = checkGrokCallerInput(prompt, mcp);
  assertCallerEnv("GROK", servers, valueOf);
  if (prompt !== null) {
    const file = callerFilePath("grok", "grok_caller_prompt_file", meta.aiterm_session);
    writeText0600(file, prompt);
    meta.grok_caller_prompt_file = file;
  }
  if (mcp !== null) {
    const file = callerFilePath("grok", "grok_caller_mcp_file", meta.aiterm_session);
    writeText0600(file, grokCallerAgentDefinition(servers, valueOf));
    meta.grok_caller_mcp_file = file;
  }
}

const GROK_MODELS_MAX_BYTES = 1024 * 1024;
const GROK_MODELS_TIMEOUT_MS = 15_000;

// grok CLI はモデル未指定だと端末側 default に従うため、ツール契約として既定 slug を固定する。
// codex は既定 slug を持たず端末 config／CLI 既定に委ねる（起動応答で実効値を報告する）。
// 製品既定は検証済みGrok catalog世代へ固定する。callerの明示modelはlive catalogで別途照合する。
export const GROK_MODEL_DEFAULTS: Record<"grok", string> = {
  grok: "grok-4.6",
};

export function realGrokHome(): string {
  return path.resolve(launchEnvValue("GROK_HOME") || path.join(process.env.HOME ?? os.homedir(), ".grok"));
}

export function resolveAndValidateGrokAuth(srcHome: string): string | null {
  const inheritedSet = Object.prototype.hasOwnProperty.call(process.env, "GROK_AUTH_PATH");
  const inherited = process.env.GROK_AUTH_PATH;
  if (inheritedSet && (!inherited || !path.isAbsolute(inherited))) throw new AitermError("Specify GROK_AUTH_PATH as a non-empty absolute path", 2);
  const authPath = inherited ?? path.join(srcHome, "auth.json");
  if (fs.existsSync(authPath)) return authPath;
  if (!inheritedSet && process.env.XAI_API_KEY) return null;
  throw new AitermError("Grok auth source of truth not found. Run grok login first", 2);
}

export async function grokModelCatalog(bin: string, cwd: string): Promise<string[]> {
  const result = await runAgentControlCommand(bin, ["models"], {
    kind: "grok",
    cwd,
    env: process.env,
    timeout: GROK_MODELS_TIMEOUT_MS,
    maxBuffer: GROK_MODELS_MAX_BYTES,
    windowsHide: true,
  });
  if (result.error || result.status !== 0) {
    const detail = result.error?.message || result.stderr?.trim() || `exit=${result.status ?? "unknown"}`;
    throw new AitermError(`Cannot get the Grok model catalog: ${detail}`, 2);
  }
  const text = result.stdout.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "");
  const marker = "Available models:";
  const start = text.indexOf(marker);
  if (start < 0) throw new AitermError("Invalid output format of the Grok model catalog (no Available models)", 2);
  const models: string[] = [];
  for (const line of text.slice(start + marker.length).split(/\r?\n/)) {
    const match = line.match(/^\s{2}[-*]\s+(.+?)(?:\s+\(default\))?\s*$/);
    if (match?.[1]) models.push(match[1]);
  }
  if (models.length === 0) throw new AitermError("The Grok model catalog has no available models", 2);
  return models;
}

const GROK_AGENT_CATALOG_TIMEOUT_MS = 30_000;

/**
 * GrokのmodelとReasoning effortの候補。`grok models` はeffortを出さないため、公式のagent protocol（ACP）の
 * `initialize` 応答にある `_meta.modelState` を読む。`session/new` は同じ候補を返すがsessionを保存するので使わない。
 * promptもsessionも作らず、推論は起きない。
 */
export async function grokModelChoices(bin: string, cwd: string): Promise<AgentModelCatalog> {
  const request = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1, clientCapabilities: {} } };
  // 応答前に標準入力を閉じると、grok 1.0.41は応答せずに正常終了することがある。応答を読むまで開けておく。
  const result = await runAgentProtocolCommand(bin, ["agent", "--no-leader", "stdio"], {
    cwd,
    env: process.env,
    input: JSON.stringify(request) + "\n",
    until: '"id":1',
    timeout: GROK_AGENT_CATALOG_TIMEOUT_MS,
    maxBuffer: GROK_MODELS_MAX_BYTES,
  });
  if (result.error || result.status !== 0) {
    throw catalogUnavailable("Grok", result.error?.message || result.stderr?.trim() || `exit=${result.status ?? "unknown"}`);
  }
  return grokCatalogFromInitialize(result.stdout, processSummary(result));
}

/** `grok agent stdio` のinitialize応答（JSON Lines）からmodel候補を作る。 */
export function grokCatalogFromInitialize(stdout: string, summary = ""): AgentModelCatalog {
  const response = findJsonLine(stdout, (value) => value?.id === 1 && ("result" in value || "error" in value));
  if (!response) throw catalogInvalid("Grok", `No response to initialize${summary ? ` (${summary})` : ""}`);
  if (response.error) throw catalogUnavailable("Grok", `initialize was rejected: ${JSON.stringify(response.error)}`);
  const meta = response.result?._meta;
  const state = meta?.modelState;
  if (!state || !Array.isArray(state.availableModels)) throw catalogInvalid("Grok", "The initialize response has no _meta.modelState.availableModels");
  const models = state.availableModels.map((model: any) => {
    if (typeof model?.modelId !== "string") throw catalogInvalid("Grok", "There is a model without a modelId");
    const info = model._meta ?? {};
    const levels = info.supportsReasoningEffort === false ? [] : info.reasoningEfforts;
    if (!Array.isArray(levels)) throw catalogInvalid("Grok", `${model.modelId} has no reasoningEfforts`);
    const efforts = levels.map((level: any) => {
      const value = level?.value ?? level?.id;
      if (typeof value !== "string") throw catalogInvalid("Grok", `Cannot read the reasoning effort of ${model.modelId}`);
      return value;
    });
    const marked = levels.find((level: any) => level?.default === true);
    const defaultEffort = (marked?.value ?? marked?.id ?? info.reasoningEffort ?? null) as string | null;
    return {
      id: model.modelId,
      display_name: typeof model.name === "string" ? model.name : null,
      efforts,
      // 候補に無い既定値は黙って捨てず、checkedCatalogで形式異常にする。
      default_effort: efforts.length > 0 ? defaultEffort : null,
      hidden: false,
      fast: false,
    };
  });
  // Grokのfastは別のmodel（表示名が「<元の表示名> Fast」。1.0.50: Grok 4.7 と Grok 4.7 Fast＝grok-4.7-build-fast）。
  // fast版は別のmodelとして並べず、元のmodelの fast: true にまとめる。元のmodelが一覧に無いfast版は、そのまま1つのmodelとして残す。
  const fastIds = grokFastVariants(models);
  const variants = new Set(Object.values(fastIds));
  const current = typeof state.currentModelId === "string" ? state.currentModelId : null;
  const baseOf = (id: string | null) => Object.keys(fastIds).find((base) => fastIds[base] === id) ?? id;
  return checkedCatalog("Grok", {
    source: "grok agent stdio initialize (_meta.modelState)",
    harness_version: typeof meta.agentVersion === "string" ? meta.agentVersion : null,
    default_model: baseOf(current),
    adapter_efforts: {},
    models: models.filter((model: AgentModelChoice) => !variants.has(model.id))
      .map((model: AgentModelChoice) => ({ ...model, fast: model.id in fastIds })),
    fast_ids: fastIds,
  });
}

/** 元のmodel ID → fast版のmodel ID。表示名が「<元の表示名> Fast」のmodelを、その元のmodelのfast版と読む。 */
export function grokFastVariants(models: { id: string; display_name: string | null }[]): Record<string, string> {
  const byName = new Map(models.flatMap((model) => model.display_name ? [[model.display_name, model.id] as const] : []));
  const pairs: Record<string, string> = {};
  for (const model of models) {
    const match = model.display_name?.match(/^(.+) Fast$/);
    const base = match ? byName.get(match[1]) : undefined;
    if (base && base !== model.id) pairs[base] = model.id;
  }
  return pairs;
}

/** model IDが、一覧の上でほかのmodelのfast版なら、その元のmodel ID。 */
export function grokFastBase(catalog: AgentModelCatalog, model: string): string | null {
  return Object.keys(catalog.fast_ids ?? {}).find((base) => catalog.fast_ids?.[base] === model) ?? null;
}

export const GROK_FAST_CATALOG_RETRY_MS = 1_500;
/**
 * Grokの一覧（fast版の対を読むため）。Grokは、しばらく聞かれていないと最初の答えにfast版が入っていない事がある
 * （Windowsの1.0.50で見た。直後の聞き直しには入っている）。そのmodelのfast版が見えない時は、少し置いて1度だけ聞き直す。
 */
export async function grokCatalogForFast(bin: string, cwd: string, base: string): Promise<AgentModelCatalog> {
  const first = await grokModelChoices(bin, cwd);
  if (first.fast_ids?.[base]) return first;
  await sleep(GROK_FAST_CATALOG_RETRY_MS);
  return grokModelChoices(bin, cwd);
}

/** Grokのfast版は一覧の表示名で対にする（grokFastVariants）。一覧を引かずに済むよう、IDの末尾で見る。 */
export const grokModelIsFastVariant = (model: string): boolean => /-fast$/.test(model);

export async function assertGrokModelAvailable(bin: string, cwd: string, model: string): Promise<void> {
  const models = await grokModelCatalog(bin, cwd);
  if (!models.includes(model)) {
    throw new AitermError(
      `${JSON.stringify(model)} is not in the Grok model catalog. Available: ${models.join(", ")}. ` +
        "Launch was aborted without falling back to another model" +
        (/composer/i.test(model) ? ". Composer is a Cursor model: harness=cursor-cli, model=composer-2.5-fast" : ""),
      2,
    );
  }
}

export function grokSessionDirectory(meta: AgentMetadata): string | null {
  if (meta.kind !== "grok" || !meta.grok_home || !meta.vendor_session_id) return null;
  // Grok CLIは起動cwdをOSの絶対パスへ正規化して保存する。
  const cwd = path.resolve(meta.cwd ?? process.cwd());
  return path.join(meta.grok_home, "sessions", encodeURIComponent(cwd), meta.vendor_session_id);
}

export function grokEventsTranscript(meta: AgentMetadata): string | null {
  const dir = grokSessionDirectory(meta);
  return dir ? path.join(dir, "events.jsonl") : null;
}

export function grokCompletionEvent(meta: AgentMetadata, record: any): AgentDoneEvent | null {
  if (
    meta.kind !== "grok" ||
    record?.type !== "turn_ended" ||
    (record?.outcome !== "completed" && record?.outcome !== "cancelled" && record?.outcome !== "error")
  ) return null;
  // 実行中turnへの差し込み（pty_send）の「send now」は旧turnを閉じて同じ作業を新turnで続ける継ぎ目であり、完了ではない
  // （実測 grok 1.0.41: outcome=cancelled, cancellation_context.trigger=send_now の直後にturn_started）。
  if (record.outcome === "cancelled" && record.cancellation_context?.trigger === "send_now") return null;
  const turnId = typeof record?.ts === "string" || typeof record?.ts === "number" ? String(record.ts) : null;
  return {
    type: "agent_done",
    vendor: meta.kind,
    aiterm_session: meta.aiterm_session,
    launch_id: meta.launch_id,
    vendor_session_id: meta.vendor_session_id,
    turn_id: turnId,
    operation_id: null,
    reason: `Grok transcript turn_ended:${record.outcome}`,
    // Grok CLIはAPIエラー等でturnを打ち切る時も turn_ended を書き、outcome だけが error になる
    // （実測: 手元の events.jsonl に outcome=error が17件）。完了と同じ境界だが結果は無い。
    done_status: record.outcome === "error" ? "turn_error" : "turn_done",
    stop_hook_active: false,
    at: typeof record?.ts === "string" ? record.ts : new Date().toISOString(),
  };
}

export function latestGrokCompletion(
  meta: AgentMetadata,
  readTranscriptLines: (file: string, from?: number) => Iterable<string>,
): AgentDoneEvent | null {
  const transcript = grokEventsTranscript(meta);
  if (!transcript || !fs.existsSync(transcript)) return null;
  let latest: AgentDoneEvent | null = null;
  for (const line of readTranscriptLines(transcript)) {
    if (!line.trim()) continue;
    try {
      const record = JSON.parse(line);
      // 次のturn開始後は前の完了eventを現在の回答に結び付けない。
      latest = record?.type === "turn_started" ? null : grokCompletionEvent(meta, record) ?? latest;
    } catch {
      // 末尾書込み中のlineは次の観測で完結してから読む。
    }
  }
  return latest;
}

/**
 * この起動のevents.jsonlで、最後のturnが終わっていて、次のturnが始まっていないか。
 * 末尾から見て最初の境界が、完了と数えるturn_ended（grokCompletionEvent）の時だけtrue。差し込みの継ぎ目
 * （cancelledかつsend_now）とturn_startedはfalse。記録が無い、書いている途中、境界が読む範囲に無い時もfalse。
 */
export function grokTurnSettled(meta: AgentMetadata): boolean {
  const transcript = grokEventsTranscript(meta);
  if (!transcript || !fs.existsSync(transcript)) return false;
  const lines = readTailLinesNewestFirst(transcript, AGENT_TURN_BOUNDARY_TAIL_BYTES);
  if (!lines) return false;
  for (const line of lines) {
    if (!line.includes("turn_started") && !line.includes("turn_ended")) continue;
    let record: any;
    try { record = JSON.parse(line); } catch { return false; }
    if (record?.type === "turn_started") return false;
    if (record?.type === "turn_ended") return grokCompletionEvent(meta, record) !== null;
  }
  return false;
}

export function grokInitializationComplete(meta: AgentMetadata): boolean {
  const transcript = grokEventsTranscript(meta);
  if (!transcript || !fs.existsSync(transcript)) return false;
  const size = safeStatSize(transcript);
  const from = Math.max(0, size - GROK_TRANSCRIPT_INCREMENT_MAX_BYTES);
  const lines = readFileRange(transcript, from, size).toString("utf8").split("\n");
  if (from > 0) lines.shift();
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index].trim();
    if (!line) continue;
    try {
      const record = JSON.parse(line);
      if (record?.type === "mcp_init_completed") return true;
      if (record?.type === "mcp_init_started") return false;
    } catch {
      // 末尾書込み中や無関係な破損lineはready判定を進めない。
    }
  }
  return false;
}

export async function observeGrokDone(
  meta: AgentMetadata,
  timeout: number,
  requestedCursor: number | null | undefined,
  detectRateLimit: (kind: AgentKind, aitermSession: string) => string | null,
  signal?: AbortSignal,
  detectUnacceptedPrompt: (aitermSession: string) => boolean = () => false,
): Promise<AgentWaitObservation> {
  const metadataFile = agentMetadataPath(meta.aiterm_session, meta.launch_id);
  const transcript = grokEventsTranscript(meta);
  if (!transcript) throw new AitermError("No session correlation information in the Grok transcript", 2);
  const startOffset = requestedCursor ?? safeStatSize(transcript);
  let cursor = startOffset;
  let carry = "";
  let malformedEvents = 0;
  let discardLeadingFragment = false;
  let initializedBoundary = false;
  let turnStarted = false;
  let unacceptedSeen = 0;
  let pendingError: { event: AgentDoneEvent; until: number } | null = null;
  const deadline = performance.now() + timeout * 1000;
  const rateLimitDue = pollGate(AGENT_RATE_LIMIT_POLL_MS);
  const observation = (
    outcome: AgentWaitObservation["outcome"],
    ev: AgentDoneEvent | null = null,
    rateLimit: string | null = null,
    error: string | null = null,
  ): AgentWaitObservation => ({
    schema: "aiterm.agent-wait-result.v1",
    session_id: meta.aiterm_session,
    launch_id: meta.launch_id,
    vendor: meta.kind,
    harness: agentHarness(meta.kind),
    outcome,
    operation_id: null,
    vendor_session_id: meta.vendor_session_id,
    turn_id: ev?.turn_id ?? null,
    malformed_events: malformedEvents,
    at: ev?.at ?? null,
    rate_limit: rateLimit,
    error: error ?? (ev?.done_status === "turn_error" ? ev.reason : null),
    error_kind: null,
  });

  const changes = fileChanges(signal);
  try {
    for (;;) {
      signal?.throwIfAborted();
      if (!fs.existsSync(metadataFile)) return observation("closed");
      if (fs.existsSync(transcript)) {
        if (!initializedBoundary) {
          if (cursor > 0) {
            const previous = readFileRange(transcript, cursor - 1, cursor).toString("utf8");
            discardLeadingFragment = previous !== "\n";
          }
          initializedBoundary = true;
        }
        const size = safeStatSize(transcript);
        if (size < cursor) {
          throw new AitermError("The Grok transcript got shorter while waiting for completion. Close that session and launch again.", 2);
        }
        if (size - startOffset > GROK_TRANSCRIPT_INCREMENT_MAX_BYTES) {
          throw new AitermError("The turn increment of the Grok transcript is too large. Close that session and launch again.", 2);
        }
        if (size > cursor) {
          carry += readFileRange(transcript, cursor, size).toString("utf8");
          cursor = size;
          const parts = carry.split("\n");
          carry = parts.pop() ?? "";
          if (discardLeadingFragment && parts.length > 0) {
            parts.shift();
            discardLeadingFragment = false;
          }
          for (const line of parts) {
            if (!line.trim()) continue;
            if (Buffer.byteLength(line, "utf8") > AGENT_EVENT_MAX_BYTES) {
              malformedEvents++;
              continue;
            }
            try {
              const record = JSON.parse(line);
              if (record?.type === "turn_started") { turnStarted = true; pendingError = null; }
              const done = grokCompletionEvent(meta, record);
              if (done) {
                const limited = done.done_status === "turn_error"
                  ? detectRateLimit(meta.kind, meta.aiterm_session) : null;
                if (done.done_status === "turn_error" && !limited && timeout > 0 && performance.now() < deadline)
                  pendingError = { event: done, until: Math.min(deadline, performance.now() + AGENT_DONE_POLL_MS) };
                else return observation(limited ? "rate_limited" : done.done_status === "turn_error" ? "error" : "done", done, limited);
              }
            } catch {
              malformedEvents++;
            }
          }
        }
      }
      if (pendingError) {
        const remaining = pendingError.until - performance.now();
        // shortcut: settle one existing poll after the error event; extend only with evidence of a longer native redraw.
        if (remaining > 0) { await sleep(remaining); continue; }
        const limited = detectRateLimit(meta.kind, meta.aiterm_session);
        if (!fs.existsSync(metadataFile)) return observation("closed");
        if (safeStatSize(transcript) !== cursor) {
          if (performance.now() >= deadline) return observation("timeout");
          continue;
        }
        return observation(limited ? "rate_limited" : "error", pendingError.event, limited);
      }
      // 質問カードの確認は画面を読む（tmuxを起動する）。完了の見回りより間隔を空け、最初の周回では必ず見る。
      if (rateLimitDue()) {
        const limited = detectRateLimit(meta.kind, meta.aiterm_session);
        if (limited) return observation("rate_limited", null, limited);
        // Grokが文を受け取らずに入力欄へ戻した時は、記録に何も出ないので、画面の知らせで終わりを知る。
        // 送った直後は前の番の知らせがまだ画面に残っている事があるので、この待ちの間に番が始まっておらず、
        // 間を置いた2回の読みが続けて同じ時だけ、結果なしの終了として返す（1回だけの照会では返さない）。
        unacceptedSeen = !turnStarted && detectUnacceptedPrompt(meta.aiterm_session) ? unacceptedSeen + 1 : 0;
        if (unacceptedSeen >= 2) return observation("error", null, null, GROK_UNACCEPTED_PROMPT_ERROR);
      }
      if (performance.now() >= deadline) return observation(timeout === 0 ? "running" : "timeout");
      await changes.next([metadataFile, transcript], Math.min(deadline, rateLimitDue.dueAt()));
    }
  } finally { changes.close(); }
}

export function grokAgentArgv(
  kind: "grok",
  bin: string,
  model: string | null,
  effort: string | null,
  prompt: string | null,
  meta: AgentMetadata | null,
): string[] {
  const parts: string[] = [bin];
  parts.push("--no-auto-update");
  // 無人起動の対象cwdはCLIの公式folder trust指定で登録し、確認画面にpromptを消費させない。
  if (meta?.kind === "grok") parts.push("--no-alt-screen", "--trust");
  parts.push("--model", model ?? GROK_MODEL_DEFAULTS[kind]);
  if (effort) parts.push("--reasoning-effort", effort);
  if (meta?.kind === "grok" && meta.write_scope === "read-only") {
    // read-only は sandbox が実効書込み禁止を作るため、MCP ツール許可ダイアログの自動承認を
    // 付けても能力は増えない。無人 subagent が初回 MCP 使用の許可待ちで停止する実障害への対処。
    // read-only 以外の launch には付けない＝権限拡大しない。
    parts.push("--sandbox", "read-only", "--always-approve");
  }
  if (meta?.kind === "grok" && meta.hook_route === "shared_grok_home") {
    // Aiterm's lineage text stays first; the caller's text joins the same value (one --rules).
    parts.push("--session-id", meta.vendor_session_id ?? "", "--rules", subagentInstruction(meta) + (meta.grok_caller_prompt_file ? `\n\n${readCallerText(meta.grok_caller_prompt_file)}` : ""));
    if (meta.grok_caller_mcp_file) parts.push("--agent", meta.grok_caller_mcp_file);
  }
  if (meta?.kind === "grok" && prompt) parts.push("--verbatim");
  if (prompt) parts.push(prompt); // 初手プロンプト（任意）
  return parts;
}

export function buildGrokAgentCmd(
  kind: "grok", bin: string, model: string | null, effort: string | null,
  prompt: string | null, meta: AgentMetadata | null,
): string {
  const argv = grokAgentArgv(kind, bin, model, effort, prompt, meta);
  const values = new Set(["--model", "--reasoning-effort", "--session-id", "--rules", "--agent"]);
  return argv.map((arg, index) => index === 0 || values.has(argv[index - 1]) || (prompt && index === argv.length - 1)
    ? shq(arg) : arg).join(" ");
}

export function grokLaunchNote(
  kind: "grok",
  model: string | null,
  effort: string | null,
  meta: AgentMetadata | null,
): string {
  const writeScopeNote = writeScopeLaunchNote(kind, meta?.write_scope);
  return (
    `Launch settings: model=${model ?? GROK_MODEL_DEFAULTS[kind]} (${model ? "argument" : "tool default"}). ` +
    `effort=${effort ?? "CLI/model default"}.` + writeScopeNote
  );
}

// grok: 検証済み auth 正本をそのままの path 形で渡す。Windows では native 強制により
// harness は Windows process なので、Windows ドライブパスが正しい形（WSL 形への変換はしない）。
export function grokEnvTokens(meta: AgentMetadata): string[] {
  return grokEnvEntries(meta).map(([name, value]) => `${name}=${name === "GROK_AUTH_PATH" ? shq(value) : value}`);
}

export function grokEnvEntries(meta: AgentMetadata): [string, string][] {
  return [
    ...(meta.grok_auth_path ? [["GROK_AUTH_PATH", meta.grok_auth_path] as [string, string]] : []),
    ["GROK_DISABLE_AUTOUPDATER", "1"],
    ["GROK_PRIVACY_NOTICE_ROLLOUT", "0"],
  ];
}

export function assertGrokSandboxNotRejected(screen: string): void {
  // Grok 1.0.13はsandboxを適用できないと入力欄を作らず終了する。
  // CLIが確定した拒否だけを拾い、警告単独や入力欄の引用では判定しない。
  const failure = screen.match(/^[ \t]*error: could not apply the 'read-only' sandbox profile;[^\n]*/m);
  if (!failure) return;
  const warning = screen.match(/^[ \t]*warning: sandbox could not be applied:[\s\S]*?(?=\n[ \t]*error:)/m);
  throw new AitermError(
    "GROK_SANDBOX_STARTUP_FAILED: Grok CLI could not apply the read-only sandbox and refused to start. No string was sent.\n" +
      `${warning?.[0] ?? ""}\n${failure[0]}\n` +
      "Fix the settings problem reported by the CLI where those settings are managed. After fixing, close the session with pty_close and launch again with agent_launch.",
    2,
  );
}

export function grokLaunchBlockingDialog(screen: string): string | null {
  // ログインが無い・期限が切れた時、Grok 1.0.46は起動してすぐdevice codeのサインインを自分で始め、承認を待つ。
  const signInAt = screen.lastIndexOf("Approve in your browser to finish signing in");
  if (signInAt >= 0) {
    const afterSignIn = screen.slice(signInAt);
    if (afterSignIn.includes("Waiting for approval") && !/(?:^|\n)[ \t]*(?:│[ \t]*)?[❯>]/u.test(afterSignIn)) return "sign-in screen (login required)";
  }
  const trustAt = screen.lastIndexOf("Do you trust the contents of this directory?");
  if (trustAt < 0) return null;
  const afterTrust = screen.slice(trustAt);
  if (!afterTrust.includes("Yes, proceed") || !afterTrust.includes("No, quit")) return null;
  // 古い確認画面より後に現在の入力欄がある場合は、scrollbackだけを根拠に停止しない。
  if (/(?:^|\n)[ \t]*(?:│[ \t]*)?[❯>]/u.test(afterTrust)) return null;
  return "folder trust confirmation dialog";
}

export function grokTuiReady(screen: string): boolean {
  if (grokLaunchBlockingDialog(screen)) return false;
  // Grok Build 0.2.117 は起動完了後に製品名を消し、model footerだけを残す。
  // Windows native grok.exe（1.0.4 実測）は入力欄markerを `❯` でなく `>` で描画するため両方を受ける。
  const grokFrontend = screen.includes("Grok Build") || /\bGrok\s+[\w.()-]+/.test(screen);
  return grokFrontend && /(^|\n|\s)[❯>]/.test(screen);
}

export function grokTuiBusy(screen: string): boolean {
  // [hooks: 成功/失敗]は完了後も残る結果表示であり、実行中の根拠にはならない。
  return screen.includes("Waiting for response")
    || screen.includes("Responding…")
    || screen.includes("Responding...")
    || screen.includes("[stop]");
}

// Grok（1.0.50実測）は、送った文を中のagentが10秒受け取らないと、足元の表示を「Waiting for the agent to accept the prompt…」に変え、
// 120秒で自分から取り消して、文を入力欄へ戻す（「The agent did not accept your prompt within 120s. Your text is back in the input box; …」）。
// 会話の記録（events.jsonl）には、番の行が1つも出ない。
/** 動いている表示が「受け取り待ち」か。差し込む先の番は、まだ無い。 */
export function grokPromptAwaitingAccept(screen: string): boolean {
  const live = screen.split("\n").filter(line => /Waiting for|Responding|\[stop\]/u.test(line)).at(-1);
  return live?.includes("Waiting for the agent to accept the prompt") ?? false;
}

/**
 * 受け取られなかった文が、入力欄へ戻されたままか。
 * 知らせは次の番が始まった後も画面の上に残るので、知らせより後に動いている表示が無く、今の入力欄に文がある時だけtrue。
 */
export function grokUnacceptedPromptRestored(screen: string): boolean {
  const clean = screen.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "");
  const at = clean.lastIndexOf("The agent did not accept your prompt within");
  if (at < 0) return false;
  const after = clean.slice(at);
  if (grokTuiBusy(after)) return false;
  const composer = [...after.matchAll(/^[ \t]*│[ \t]*[❯>]([^\n]*?)│?[ \t]*$/gmu)].at(-1);
  return !!composer && composer[1].trim() !== "";
}

export const GROK_UNACCEPTED_PROMPT_ERROR =
  "Grok did not accept the text (notice on the Grok screen: The agent did not accept your prompt). The text was not executed and has been returned to Grok's input field.";

// 現在の質問カードだけを認識する。選択肢が空でも操作欄は残る。
// footer後に描画があれば過去のカードなので、会話履歴からキー操作を起こさない。
export function grokRateLimitDialog(screen: string): { message: string; dismissKey: "X" } | null {
  const clean = screen.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "");
  const headings = [...clean.matchAll(/^[ \t]*[┃│]?[ \t]*You hit your weekly limit\.[ \t]*[┃│]?[ \t]*$/gm)];
  const heading = headings.at(-1);
  if (!heading) return null;
  const afterHeading = clean.slice(heading.index! + heading[0].length);
  const footer = /Tab\s*:\s*next\s+answer\s*[│┃]?\s*Esc\s*:\s*scrollback\s*[│┃]?\s*Shift\+x\s*:\s*dismiss/i.exec(afterHeading);
  if (!footer || afterHeading.slice(footer.index + footer[0].length).trim()) return null;
  const body = afterHeading.slice(0, footer.index);
  if (grokTuiBusy(body) || /(?:^|\n)[ \t]*(?:│[ \t]*)?[❯>]/u.test(body)) return null;
  return { message: "You hit your weekly limit.", dismissKey: "X" };
}

function grokFramedComposer(screen: string): boolean {
  return /^[ \t]*│[ \t]*[❯>][^\n]*\n(?:[ \t]*│[^\n]*\n)*[ \t]*╰[^\n]*\bGrok\s+[\w.()-]+[^\n]*╯[ \t]*(?:\n|$)/mu.test(screen);
}

export function grokPaneObservation(screen: string): HarnessPaneObservation {
  // 通信失敗後もWaitingが残る実画面を、稼働中として返さない。
  const tail = screen.split("\n").slice(-32).join("\n");
  if (/Connection failed|reqwest error stream|Check your network and try again/i.test(tail))
    return { state: "blocked", reason: "connection_failed" };
  if (grokRateLimitDialog(tail)) return { state: "blocked", reason: "rate_limited" };
  if (/Help improve Grok/.test(tail) && !grokFramedComposer(tail.slice(tail.lastIndexOf("Help improve Grok"))))
    return { state: "blocked", reason: "privacy_choice" };
  if (grokLaunchBlockingDialog(tail)) return { state: "blocked", reason: "startup_dialog" };
  if (grokTuiBusy(tail)) return { state: "busy", reason: "turn_running" };
  if (grokTuiReady(tail)) return { state: "idle", reason: "composer_ready" };
  return { state: "unknown", reason: "unrecognized_screen" };
}

export function grokStartupAction(screen: string, trustProject: boolean): import("../agent-shared.js").StartupAction | null {
  return trustProject && grokLaunchBlockingDialog(screen) ? { kind: "workspace_trusted", keys: ["y"] } : null;
}

// submit座礁観測のcomposer領域マーカー（Windows native描画の `>` も ready 判定と同様に受ける）。
export const GROK_COMPOSER_MARKER_RE = /(^|\s)[❯>]/;

export function grokFooterHasConfiguration(screen: string, model: string | null, effort: string | null): boolean {
  const modelMatch = model?.match(/^grok-(\d+(?:\.\d+)*)$/) ?? null;
  if (model && !modelMatch) return false;
  const modelLabel = modelMatch ? `Grok ${modelMatch[1]}` : null;
  return screen.split("\n").some((line) => {
    if (!line.includes("·")) return false;
    if (modelLabel && !line.includes(`${modelLabel} (`)) return false;
    if (effort && !line.includes(`(${effort})`)) return false;
    return modelLabel !== null || effort !== null;
  });
}

/** Native history wraps submitted text; accept only the observed complete wrappers. */
export function grokUserPrompt(record: any): string | null {
  if (record?.type !== "user" || "synthetic_reason" in record) return null;
  if (typeof record.content === "string") return record.content;
  if (!Array.isArray(record.content) || record.content.length !== 1) return null;
  const item = record.content[0];
  if (item?.type !== "text" || typeof item.text !== "string") return null;
  for (const [prefix, suffix] of [
    ["<user_query>\n", "\n</user_query>"],
    ["The user sent a message while you were working:\n<user_query>\n",
      "\n</user_query>\nIf the user is asking for a response, address the user first. After replying, complete any unfinished tasks from previous turns."],
  ]) {
    if (item.text.startsWith(prefix) && item.text.endsWith(suffix)) return item.text.slice(prefix.length, -suffix.length);
  }
  return null;
}

// 配送では完了eventのturn_numberと履歴のprompt_indexを相関する。通常照会は直近の実user発話を読む。
export function grokTranscriptText(
  meta: AgentMetadata,
  readTranscriptLines: (file: string, from?: number) => Iterable<string>,
  transcriptUnavailable: () => never,
  completedTurnId?: string | null,
): string | null {
  const directory = grokSessionDirectory(meta);
  if (!directory) transcriptUnavailable();
  const transcript = path.join(directory, "chat_history.jsonl");
  const lines = readTranscriptLines(transcript);
  let lastUser = -1;
  const records: any[] = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      const record = JSON.parse(line);
      records.push(record);
      if (record?.type === "user" && !("synthetic_reason" in record)) lastUser = records.length - 1;
    } catch {
      // 外部 transcript の壊れた1行は残りの完結行を読む妨げにしない。
    }
  }
  let end = records.length;
  if (completedTurnId !== undefined) {
    let activePrompt: number | null = null;
    let completedPrompt: number | null = null;
    for (const line of readTranscriptLines(path.join(directory, "events.jsonl"))) {
      if (!line.trim()) continue;
      let event: any;
      try { event = JSON.parse(line); } catch { continue; }
      if (event.type === "turn_started") activePrompt = Number.isSafeInteger(event.turn_number) && event.turn_number >= 0 ? event.turn_number : null;
      else if (completedTurnId !== null && grokCompletionEvent(meta, event)?.turn_id === completedTurnId) {
        completedPrompt = activePrompt;
        break;
      }
    }
    const starts = records.flatMap((record, index) => record.type === "user" && !("synthetic_reason" in record)
      && completedPrompt !== null && record.prompt_index === completedPrompt ? [index] : []);
    if (starts.length !== 1) throw new AitermError("GROK_TRANSCRIPT_TURN_UNAVAILABLE: Cannot confirm the correlation between the completed turn and the answer. Answers from another turn are not used", 2);
    lastUser = starts[0];
    const next = records.findIndex((record, index) => index > lastUser && record.type === "user" && !("synthetic_reason" in record));
    if (next >= 0) end = next;
  }
  const replies = records
    .slice(lastUser + 1, end)
    .filter((record) => record?.type === "assistant" && typeof record?.content === "string")
    .map((record) => record.content.trim());
  // contentが文字列のassistant行が1つも無ければnull（回答の場所が見つからない）。
  // 道具を呼ぶだけの行はcontentが空文字列で残るので、そういう行だけのturnは「回答が空」になる。
  if (replies.length === 0) return null;
  return replies.filter(Boolean).at(-1) ?? "";
}

/** The session's turns that ended with an answer. The number is the time the turn ended: a rewind gives a prompt_index out again. */
export function grokCompletedTurns(meta: AgentMetadata): ConversationTurns | null {
  const directory = grokSessionDirectory(meta);
  return directory ? { conversationId: meta.vendor_session_id!, turns: grokTurns(directory) } : null;
}

function* grokTurns(directory: string): Generator<CompletedTurn> {
  const ended: Array<{ prompts: number[]; at: string }> = [];
  let prompts: number[] = [];
  for (const event of fileRecords(path.join(directory, "events.jsonl"))) {
    if (event.type === "turn_started") { if (Number.isSafeInteger(event.turn_number)) prompts.push(event.turn_number); }
    else if (event.type === "turn_ended") {
      // "Send now" ends the turn only to go on in the next one with the new text.
      if (event.outcome === "cancelled" && event.cancellation_context?.trigger === "send_now") continue;
      if (event.outcome === "completed" && typeof event.ts === "string" && Number.isFinite(Date.parse(event.ts))) ended.push({ prompts, at: event.ts });
      prompts = [];
    }
  }
  const asked = new Map<number, { user: string[]; assistant: string }>();
  let current: { user: string[]; assistant: string } | undefined, index = -1;
  for (const record of fileRecords(path.join(directory, "chat_history.jsonl"))) {
    const text = grokUserPrompt(record);
    if (text !== null) {
      if (Number.isSafeInteger(record.prompt_index) && record.prompt_index !== index) {
        index = record.prompt_index;
        asked.set(index, current = { user: [], assistant: "" });
      }
      current?.user.push(text);
    } else if (current && record.type === "assistant" && typeof record.content === "string" && record.content.trim()) current.assistant = record.content.trim();
  }
  // After a rewind the history holds only the newest turn of an index.
  const newest = new Map(ended.flatMap(turn => turn.prompts.map(prompt => [prompt, turn] as const)));
  for (const turn of ended) {
    const parts = turn.prompts.flatMap(prompt => newest.get(prompt) === turn ? asked.get(prompt) ?? [] : []);
    const user = parts.flatMap(part => part.user).join("\n\n"), assistant = parts.at(-1)?.assistant ?? "";
    if (user && assistant) yield { turnNumber: Date.parse(turn.at), user, assistant, completedAt: turn.at };
  }
}

export function createGrokAgentMetadata(
  kind: "grok",
  name: string,
  cwd: string | null,
  initialPrompt: InitialPromptState,
  authPath: string | null,
  writeScope?: string,
  lineageContext?: AgentLineageContext,
): AgentMetadata {
  const launchId = randomBytes(16).toString("hex");
  const eventFile = agentEventPath(name, launchId);
  createEmpty0600(eventFile);
  const grokHome = realGrokHome();
  const meta: AgentMetadata = {
    kind,
    aiterm_session: name,
    launch_id: launchId,
    event_file: eventFile,
    created_at: new Date().toISOString(),
    cwd,
    ...(writeScope === undefined ? {} : { write_scope: writeScope }),
    vendor_session_id: randomUUID(),
    initial_prompt: initialPrompt,
    hook_route: "shared_grok_home",
    completion_route: "grok_transcript",
    ...(lineageContext ? agentLineageFields(lineageContext) : {}),
    node_platform: process.platform,
    grok_home: grokHome,
    grok_auth_path: authPath,
  };
  writeAgentMetadata(meta);
  return meta;
}


export function grokAuthPlan(): AgentAuthPlan { return { args: ["login", "--device-auth"], env: [] }; }

const GROK_AUTH_RECHECK_MS = 1500;

/**
 * Grokには認証状態を答える公式commandが無い。`grok models`は、使えるログインが無い時に`You are not authenticated.`と答える
 * （1.0.46。ログイン無しと、期限切れ・無効なtokenの両方。後者ではGrokが`auth.json`を自分で消す）。auth fileの存在は見ない。
 * 生きているログインでも、古いtokenを取り直す回だけ「未認証」と答える事がある（2026-10-05 macbook。1回目は未認証、
 * 同じ時刻に`auth.json`が更新され、2回目からは認証済み）。1回の「未認証」では決めず、少し置いてもう1回聞く。
 */
export async function grokAuthStatus(bin: string, cwd: string, env = process.env): Promise<AgentAuthStatus> {
  for (let attempt = 0; ; attempt += 1) {
    const result = await runAgentControlCommand(bin, ["models"],
      { kind: "grok", cwd, env, timeout: 20000, maxBuffer: 256 * 1024 });
    const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
    if (!result.error && /You are not authenticated|Not signed in/i.test(output)) {
      if (attempt > 0) return { status: "unauthenticated", message: null };
      await new Promise(resolve => setTimeout(resolve, GROK_AUTH_RECHECK_MS));
      continue;
    }
    if (!result.error && result.status === 0 && /Available models/i.test(output)) return { status: "authenticated", message: null };
    return { status: "failed", message: "Cannot confirm the authentication status with Grok's official CLI." };
  }
}

export function grokAuthPane(screen: string): AgentAuthPane {
  const url = authUrl(screen, ["auth.x.ai", "accounts.x.ai", "grok.com"]);
  // Grok 1.0.46の公式device画面はverification_uri_completeだけを表示する。
  // 人へ見せるuser_codeは、その公式URLの同名parameterを読む。
  const embedded = url ? new URL(url).searchParams.get("user_code") : null;
  if (embedded !== null && !/^[A-Z0-9-]+$/.test(embedded)) {
    throw new AitermError("AGENT_AUTH_CHALLENGE_INVALID: Invalid format of the device code in Grok's official URL.", 2);
  }
  return { url, user_code: embedded, input_required: false, message: null };
}

// ---- ファスト。Grokのfastは別のmodel。Grokは、起動の --model と、動いている席の `/model <ID> [effort]`・`/effort` で、
// 利用者のconfig.tomlの [models] の default と default_reasoning_effort を書き換える（1.0.50で確かめた。「✓ Default model: …」）。
// 席だけの切り替えにするため、切り替えの直前の値へ戻す。

const GROK_DEFAULT_KEYS = ["default", "default_reasoning_effort"] as const;
type GrokDefaultKey = typeof GROK_DEFAULT_KEYS[number];

/** 利用者の ~/.grok/config.toml の [models] の既定。present=false は行が無い。valueがnullは読めない書き方。 */
export interface GrokModelDefaults {
  /** 読んだ時のfileの中身。fileが無い・読めない時はnull（その時は戻さない）。 */
  body: string | null;
  default: { present: boolean; value: string | null };
  default_reasoning_effort: { present: boolean; value: string | null };
}

/** [models] の節の中の `<key> = …` の行の番号。節や行が無ければnull。 */
function grokModelsLine(rows: string[], key: GrokDefaultKey): number | null {
  const start = rows.findIndex((row) => /^\s*\[models\]\s*(?:#.*)?$/.test(row));
  if (start < 0) return null;
  for (let index = start + 1; index < rows.length && !/^\s*\[/.test(rows[index]); index++) {
    if (new RegExp(`^\\s*${key}\\s*=`).test(rows[index])) return index;
  }
  return null;
}

export function readGrokModelDefaults(configPath: string): GrokModelDefaults {
  let body: string | null;
  try { body = fs.readFileSync(configPath, "utf8"); } catch { body = null; }
  return grokModelDefaultsFromBody(body);
}

/** config.tomlの中身（読めなかった時はnull）から、[models] の既定を読む。 */
export function grokModelDefaultsFromBody(body: string | null): GrokModelDefaults {
  if (body === null) return { body: null, default: { present: false, value: null }, default_reasoning_effort: { present: false, value: null } };
  const rows = body.split(/\r?\n/);
  const pick = (key: GrokDefaultKey) => {
    const line = grokModelsLine(rows, key);
    if (line === null) return { present: false, value: null };
    const value = rows[line].match(/=\s*"([^"\\]*)"\s*(?:#.*)?$/);
    return { present: true, value: value ? value[1] : null };
  };
  return { body, default: pick("default"), default_reasoning_effort: pick("default_reasoning_effort") };
}

function withoutGrokDefaults(body: string): string {
  const rows = body.split(/\r?\n/);
  for (const key of GROK_DEFAULT_KEYS) {
    const line = grokModelsLine(rows, key);
    if (line !== null) rows.splice(line, 1);
  }
  return rows.join("\n");
}

/**
 * Grokがconfig.tomlへ書いた [models] の既定（default・default_reasoning_effort）を、切り替えの直前の値へ戻す。
 * 切り替えの前後で、ほかの行が同じなら前の中身をそのまま書き戻す。ほかの行も変わっていたら、既定の行だけを直す。
 * 前の中身を読めなかった時、元の値が読めない書き方だった時、今のfileに [models] の節が無い時は、その項目に触らない。
 */
export function restoreGrokModelDefaults(configPath: string, before: GrokModelDefaults): void {
  if (before.body === null) return;
  let now: string;
  try { now = fs.readFileSync(configPath, "utf8"); } catch { return; }
  if (now === before.body) return;
  const eol = now.includes("\r\n") ? "\r\n" : "\n";
  const rows = now.split(/\r?\n/);
  for (const key of GROK_DEFAULT_KEYS) {
    const pin = before[key];
    if (pin.present && pin.value === null) continue;
    const line = grokModelsLine(rows, key);
    if (pin.present) {
      const wanted = `${key} = ${JSON.stringify(pin.value)}`;
      if (line !== null) rows[line] = wanted;
      else {
        const header = rows.findIndex((row) => /^\s*\[models\]\s*(?:#.*)?$/.test(row));
        if (header >= 0) rows.splice(header + 1, 0, wanted);
      }
    } else if (line !== null) {
      rows.splice(line, 1);
    }
  }
  const edited = rows.join(eol);
  if (edited === now) return;
  // ほかの行が前と同じなら、前の中身（空白や並びもそのまま）を書き戻す。
  const next = withoutGrokDefaults(edited) === withoutGrokDefaults(before.body) ? before.body : edited;
  const temp = `${configPath}.aiterm-restore-${process.pid}`;
  fs.writeFileSync(temp, next, { mode: fs.statSync(configPath).mode & 0o777 });
  try {
    fs.renameSync(temp, configPath);
  } catch (error) {
    // Windowsでは、ほかのprocessがfileを開いている間、置き換えに失敗する事がある。途中のfileを残さず、呼び手に次の回で試させる。
    try { fs.unlinkSync(temp); } catch { /* 残っても中身は前の値 */ }
    throw error;
  }
}

/**
 * 足元の枠の行の「<modelの表示> (<effort>)」から、modelの表示（「Grok 4.7 Fast」）を読む。権限の表示（· always-approve）は、付く時と付かない時がある。
 * 切り替えの知らせ（Switched to Grok 4.7 Fast (high effort)）は、かっこの中に空白があるので拾わない。
 */
export function grokFooterModelName(screen: string): string | null {
  let name: string | null = null;
  for (const line of screen.split("\n")) {
    const match = line.match(/(Grok [^()·│╯╰─]+?) \([a-z-]+\)/);
    if (match) name = match[1].trim();
  }
  return name;
}

/** 足元の「Grok 4.7 Fast (high)」から、今のmodelを一覧のIDで返す。base は元のmodel、fast はfast版かどうか。 */
export function grokModelFromFooter(screen: string, catalog: AgentModelCatalog): { id: string; base: string; fast: boolean } | null {
  const name = grokFooterModelName(screen);
  if (!name) return null;
  const fastIds = catalog.fast_ids ?? {};
  for (const model of catalog.models) {
    if (model.display_name === name) return { id: model.id, base: model.id, fast: false };
    if (fastIds[model.id] && `${model.display_name} Fast` === name) return { id: fastIds[model.id], base: model.id, fast: true };
  }
  return null;
}

// The ordinary interactive cancel gesture; not a process termination signal.
export const GROK_INTERRUPT_KEY = "C-c" as const;
