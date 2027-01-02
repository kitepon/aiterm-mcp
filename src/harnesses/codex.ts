import { authUrl, authUserCode, type AgentAuthPlan, type AgentAuthStatus, type AgentAuthPane } from "../agent-auth.js";
// Codex 固有の制御。完了正本は root rollout transcript の task_complete（ADR 0022）。
// core 所有のサービス（transcript 行読取・rate limit 検知）は引数で注入し、
// 依存方向を core → harnesses → agent-shared の一方向に保つ。
import { callerFilePath } from "../agent-shared.js";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes, createHash } from "node:crypto";
import { z } from "zod";
import { AitermError } from "../errors.js";
import { CODEX_MACHINE_ORIGINATOR } from "../codex-machine.js";
import { runAgentControlCommand } from "../agent-resolver.js";
import * as steer from "aiterm-steer-delivery";
import { assertCallerEnv, parseCallerMcp, stdioEnvRefs } from "./caller-mcp.js";
import { AITERM_PROFILE } from "../steer-profile.js";
import { setupNodeExecutable } from "../setup-node.js";
import { catalogInvalid, catalogUnavailable, checkedCatalog, type AgentModelCatalog, type AgentModelChoice } from "../model-catalog.js";
import {
  shq,
  subagentInstruction,
  writeScopeLaunchNote,
  safeStatSize,
  readFileRange,
  sleep,
  agentMetadataPath,
  writeAgentMetadata,
  writeJson0600,
  agentEventPath,
  fileRecords,
  createEmpty0600,
  agentLineageFields,
  AGENT_DONE_POLL_MS,
  AGENT_EVENT_MAX_BYTES,
  AGENT_EVENT_TAIL_BYTES,
  AGENT_TURN_BOUNDARY_TAIL_BYTES,
  readTailLinesNewestFirst,
  scanLinesNewestFirst,
  CODEX_TRANSCRIPT_INCREMENT_MAX_BYTES,
  agentHarness,
  agentsDir,
} from "../agent-shared.js";
import { launchEnvValue } from "../private-env.js";
import { fileChanges } from "../machine-stream-wait.js";
import type { CompletedTurn, ConversationTurns } from "../completed-turns.js";
import type { AgentKind, AgentMetadata, AgentDoneEvent, AgentWaitObservation, InitialPromptState, AgentLineageContext, HarnessPaneObservation } from "../agent-shared.js";
import { confirmedAgentResumeRecoveryOrigin, readAgentLifecycle, readAgentResumeRecipe, agentResumeRecipeDigest } from "../agent-lifecycle.js";

export function realCodexHome(): string {
  return launchEnvValue("CODEX_HOME") || path.join(process.env.HOME ?? os.homedir(), ".codex");
}

// config.toml の top-level model / model_reasoning_effort ピンを起動報告用に読む。TOML パーサは
// 持ち込まず基本形（key = "値"）だけ解決する。行はあるが値を解析できない場合も「継承あり」として
// 正直に報告する（黙って CLI 既定扱いにしない）。
export type CodexConfigPin = { present: boolean; value: string | null };
export function readCodexConfigPins(configPath: string): { model: CodexConfigPin; effort: CodexConfigPin; service_tier: CodexConfigPin } {
  let body: string;
  try {
    body = fs.readFileSync(configPath, "utf8");
  } catch {
    return { model: { present: false, value: null }, effort: { present: false, value: null }, service_tier: { present: false, value: null } };
  }
  const rows = body.split(/\r?\n/);
  let firstTable = rows.findIndex((l) => /^\s*\[/.test(l));
  if (firstTable === -1) firstTable = rows.length;
  const pick = (key: string): CodexConfigPin => {
    for (const l of rows.slice(0, firstTable)) {
      const m = l.match(new RegExp(`^\\s*(?:"${key}"|'${key}'|${key})\\s*=\\s*(.*)$`));
      if (m) {
        const v = m[1].trim().match(/^"([^"\\]*)"\s*(?:#.*)?$/);
        return { present: true, value: v ? v[1] : null };
      }
    }
    return { present: false, value: null };
  };
  return { model: pick("model"), effort: pick("model_reasoning_effort"), service_tier: pick("service_tier") };
}

export function codexConfigSummary(configPath: string): string {
  let body: string;
  try {
    body = fs.readFileSync(configPath, "utf8");
  } catch {
    return "";
  }
  const rows = body.split(/\r?\n/);
  const mcpServers = rows.filter((line) => /^\s*\[mcp_servers\./.test(line)).length;
  const firstTable = rows.findIndex((line) => /^\s*\[/.test(line));
  const topLevel = rows.slice(0, firstTable === -1 ? rows.length : firstTable);
  const valueOf = (key: string): string | null => {
    const row = topLevel.find((line) => new RegExp(`^\\s*(?:"${key}"|'${key}'|${key})\\s*=\\s*(.+?)\\s*(?:#.*)?$`).test(line));
    if (!row) return null;
    const raw = row.match(/=\s*(.+?)(?:\s+#.*)?$/)?.[1].trim() ?? null;
    if (!raw) return null;
    const quoted = raw.match(/^(?:"([^"\\]*)"|'([^'\\]*)')$/);
    return quoted ? quoted[1] ?? quoted[2] : raw;
  };
  const bits = [`inherits ${mcpServers} mcp_servers`];
  const approvalPolicy = valueOf("approval_policy");
  const sandboxMode = valueOf("sandbox_mode");
  if (approvalPolicy) bits.push(`approval_policy=${approvalPolicy}`);
  if (sandboxMode) bits.push(`sandbox_mode=${sandboxMode}`);
  return `shared config: ${bits.join(" / ")}`;
}

export function findLatestCodexTranscript(
  codexHome: string,
  harnessSessionId: string,
  opts?: { exactSuffixOnly?: boolean },
): string | null {
  const sessionsDir = path.join(codexHome, "sessions");
  let latestVerified: string | null = null;
  let latestVerifiedMtime = -Infinity;
  let latestUnheaded: string | null = null;
  let latestUnheadedMtime = -Infinity;
  const exactSuffix = `-${harnessSessionId}.jsonl`;
  const exactOnly = opts?.exactSuffixOnly === true;
  const visit = (dir: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        visit(file);
        continue;
      }
      if (!entry.isFile() || !entry.name.startsWith("rollout-") || !entry.name.endsWith(".jsonl") || !entry.name.includes(harnessSessionId)) continue;
      if (exactOnly && !entry.name.endsWith(exactSuffix)) continue;
      let mtimeMs: number;
      try {
        mtimeMs = fs.statSync(file).mtimeMs;
      } catch {
        // 探索中に消えた transcript は候補にしない。候補が無ければ明示エラーにする。
        continue;
      }
      const sessionId = codexTranscriptSessionId(file);
      if (sessionId !== null) {
        if (sessionId !== harnessSessionId) continue;
        if (mtimeMs > latestVerifiedMtime) {
          latestVerified = file;
          latestVerifiedMtime = mtimeMs;
        }
      } else if (entry.name.endsWith(exactSuffix) && mtimeMs > latestUnheadedMtime) {
        latestUnheaded = file;
        latestUnheadedMtime = mtimeMs;
      }
    }
  };
  visit(sessionsDir);
  return latestVerified ?? latestUnheaded;
}

export function listCodexTranscripts(codexHome: string): string[] {
  const sessionsDir = path.join(codexHome, "sessions");
  const files: string[] = [];
  const visit = (dir: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) visit(file);
      else if (entry.isFile() && entry.name.startsWith("rollout-") && entry.name.endsWith(".jsonl")) files.push(file);
    }
  };
  visit(sessionsDir);
  return files.sort();
}

/** What the rollout's session_meta says about who started the conversation: the TUI (codex-tui / cli), or, for a seat of the codex-machine harness, its host's app-server client. */
function codexRootOrigin(payload: any, meta: Pick<AgentMetadata, "codex_harness">): boolean {
  if (meta.codex_harness === "codex-machine") return payload?.originator === CODEX_MACHINE_ORIGINATOR;
  return payload?.originator === "codex-tui" && payload?.source === "cli";
}

type CodexLaunchVerdict = "match" | "other" | "undecided";

/**
 * rolloutがこの起動のroot会話かを、頭の1MBから読む。
 * - match: Codex CLIのroot会話で、developerの文にこの起動の印がある。
 * - other: root会話でない。または、最初のturnの文脈（turn_context）まで書かれているのに印が無い。後から変わらない。
 * - undecided: 書いている途中などで、まだ決められない。
 * forkedは、ほかの会話から派生した会話（session_metaのforked_from_id）か。派生は元の会話の文を写すので、印だけでは持ち主を決められない。
 */
/** A fork's rollout carries no launch marker; it is this launch's when it forks the recorded main and holds the first input (ADR 0140). */
function codexForkInputSeen(record: any, meta: AgentMetadata): boolean {
  const key = meta.fork_of?.first_input;
  return !!key && record?.type === "response_item" && record?.payload?.type === "message" && record?.payload?.role === "user"
    && Array.isArray(record?.payload?.content) && record.payload.content.some((item: any) =>
      item?.type === "input_text" && typeof item?.text === "string" && item.text.replace(/\s+/gu, "").includes(key));
}

function codexLaunchVerdict(file: string, meta: AgentMetadata): { verdict: CodexLaunchVerdict; forked: boolean } {
  const createdAt = Date.parse(meta.created_at);
  try {
    const st = fs.statSync(file);
    if (Number.isFinite(createdAt) && st.mtimeMs + 5_000 < createdAt) return { verdict: "other", forked: false };
  } catch {
    return { verdict: "undecided", forked: false };
  }
  const size = Math.min(safeStatSize(file), 1024 * 1024);
  if (size === 0) return { verdict: "undecided", forked: false };
  const marker = `AITERM_AGENT_LAUNCH_ID=${meta.launch_id}`;
  let rootCli = false;
  let forked = false;
  let launchMarker = false;
  let firstTurnContext = false;
  for (const line of readFileRange(file, 0, size).toString("utf8").split("\n")) {
    if (!line.trim()) continue;
    let record: any;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    if (record?.type === "session_meta") {
      rootCli = codexRootOrigin(record?.payload, meta);
      if (!rootCli) return { verdict: "other", forked: false };
      forked = typeof record?.payload?.forked_from_id === "string" && record.payload.forked_from_id !== "";
      if (meta.fork_of && record.payload.forked_from_id !== meta.fork_of.vendor_session_id) return { verdict: "other", forked };
    }
    if (rootCli && forked && codexForkInputSeen(record, meta)) return { verdict: "match", forked };
    if (record?.type === "turn_context") firstTurnContext = true;
    if (
      record?.type === "response_item" &&
      record?.payload?.type === "message" &&
      record?.payload?.role === "developer" &&
      Array.isArray(record?.payload?.content)
    ) {
      launchMarker ||= record.payload.content.some(
        (item: any) =>
          (item?.type === "input_text" || item?.type === "output_text") &&
          typeof item?.text === "string" &&
          item.text.includes(marker),
      );
    }
    if (rootCli && launchMarker && !meta.fork_of) return { verdict: "match", forked };
  }
  // A fork of the recorded main stays undecided until its first input is written: "other" is memoized for good.
  if (meta.fork_of && rootCli && forked) return { verdict: "undecided", forked };
  return { verdict: rootCli && firstTurnContext ? "other" : "undecided", forked };
}

export function codexTranscriptMatchesLaunch(file: string, meta: AgentMetadata): boolean {
  return codexLaunchVerdict(file, meta).verdict === "match";
}

export function codexTranscriptSessionId(file: string): string | null {
  const size = Math.min(safeStatSize(file), AGENT_EVENT_TAIL_BYTES);
  if (size === 0) return null;
  const text = readFileRange(file, 0, size).toString("utf8");
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const record = JSON.parse(line);
      if (record?.type === "session_meta" && typeof record?.payload?.id === "string" && record.payload.id) {
        return record.payload.id;
      }
    } catch {
      // startup中の未完結行は後のpollで読み直す。
    }
  }
  return null;
}

/** rolloutのfile名にある会話ID（UUIDv7）と、そこに入っている作成時刻（ms）。v7でなければnull。 */
function codexRolloutCreation(file: string): { id: string; ms: number } | null {
  const id = /-([0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.jsonl$/.exec(path.basename(file))?.[1];
  return id ? { id, ms: Number.parseInt(id.slice(0, 8) + id.slice(9, 13), 16) } : null;
}

// 起動ごとの、rolloutの判定の控え（file → この起動の会話か）。頭の読み直しを避ける。決められなかったfileは入れない。
const CODEX_LAUNCH_VERDICT_MEMO_MAX = 64;
const codexLaunchVerdictMemo = new Map<string, Map<string, boolean>>();

function codexLaunchVerdictMemoFor(launchId: string): Map<string, boolean> {
  let memo = codexLaunchVerdictMemo.get(launchId);
  if (!memo) {
    if (codexLaunchVerdictMemo.size >= CODEX_LAUNCH_VERDICT_MEMO_MAX) {
      codexLaunchVerdictMemo.delete(codexLaunchVerdictMemo.keys().next().value as string);
    }
    memo = new Map();
    codexLaunchVerdictMemo.set(launchId, memo);
  }
  return memo;
}

// 起動ごとの、「この起動の会話ではない」と決まったrollout。古いrollout、Codex CLIのroot会話でない物、最初のturnまでにこの起動の印が無い物。
const codexLaunchOthers = new Map<string, Set<string>>();

function codexLaunchOthersFor(launchId: string): Set<string> {
  let others = codexLaunchOthers.get(launchId);
  if (!others) {
    if (codexLaunchOthers.size >= CODEX_LAUNCH_VERDICT_MEMO_MAX) codexLaunchOthers.delete(codexLaunchOthers.keys().next().value as string);
    others = new Set();
    codexLaunchOthers.set(launchId, others);
  }
  return others;
}

type ValidatedRevertedRollout = {
  path: string;
  prev_path: string | null;
  base_cursor: number;
  history: Array<{ path: string; base_cursor: number; end_cursor: number }>;
};

type ValidatedCodexMachineRolloutState = {
  rollout_path: string | null;
  reverted: ValidatedRevertedRollout | null;
};

/** Single consistent snapshot of a codex-machine seat's rollout state (original rollout_path + optional reverted_rollout), validated against sessions root and session header. */
function readCodexMachineRolloutState(
  meta: AgentMetadata,
  readStateFile: (file: string) => string = file => fs.readFileSync(file, "utf8"),
): ValidatedCodexMachineRolloutState | null {
  if (meta.codex_harness !== "codex-machine" || !meta.codex_home || !meta.vendor_session_id) return null;
  let state: {
    schema?: unknown;
    rollout_path?: unknown;
    reverted_rollout?: { path?: unknown; prev_path?: unknown; thread_id?: unknown; base_cursor?: unknown; history?: unknown };
  } | null = null;
  try {
    state = JSON.parse(readStateFile(path.join(agentsDir(), `${meta.aiterm_session}.${meta.launch_id}.codex-machine-state.json`)));
  } catch { return null; }
  if (state?.schema !== "aiterm.codex-machine-state.v1") return null;
  const sessionsRoot = path.resolve(meta.codex_home, "sessions") + path.sep;
  const validateRolloutPath = (candidate: unknown): string | null => {
    if (typeof candidate !== "string" || !path.isAbsolute(candidate)) return null;
    const resolved = path.resolve(candidate);
    if (!resolved.startsWith(sessionsRoot)) return null;
    try { if (!fs.statSync(resolved).isFile()) return null; } catch { return null; }
    // Never switch by filename alone: the rollout's session header must name this seat's exact thread id.
    return codexTranscriptSessionId(resolved) === meta.vendor_session_id ? resolved : null;
  };
  const rolloutPath = validateRolloutPath(state.rollout_path);
  let reverted: ValidatedRevertedRollout | null = null;
  const rev = state.reverted_rollout;
  if (rev && rev.thread_id === meta.vendor_session_id) {
    const resolved = validateRolloutPath(rev.path);
    if (resolved) {
      const prevPath = validateRolloutPath(rev.prev_path);
      const rawBase = typeof rev.base_cursor === "number" && Number.isSafeInteger(rev.base_cursor) && rev.base_cursor >= 0
        ? rev.base_cursor : null;
      const baseCursor = rawBase ?? (prevPath ? safeStatSize(prevPath) + 1 : 0);
      const history: Array<{ path: string; base_cursor: number; end_cursor: number }> = [];
      if (Array.isArray(rev.history)) {
        for (const entry of rev.history) {
          if (!entry || typeof entry !== "object") continue;
          const gPath = validateRolloutPath((entry as { path?: unknown }).path);
          const gBase = (entry as { base_cursor?: unknown }).base_cursor;
          const gEnd = (entry as { end_cursor?: unknown }).end_cursor;
          if (!gPath || typeof gBase !== "number" || !Number.isSafeInteger(gBase) || gBase < 0
            || typeof gEnd !== "number" || !Number.isSafeInteger(gEnd) || gEnd < gBase || gEnd >= baseCursor) continue;
          history.push({ path: gPath, base_cursor: gBase, end_cursor: gEnd });
        }
      } else if (prevPath && baseCursor > 0) {
        history.push({ path: prevPath, base_cursor: 0, end_cursor: baseCursor - 1 });
      }
      reverted = { path: resolved, prev_path: prevPath, base_cursor: baseCursor, history };
    }
  }
  return { rollout_path: rolloutPath, reverted };
}

/** Convert a raw file byte offset in `transcript` to the seat's monotonic logical event_cursor. */
export function codexCursorAt(meta: AgentMetadata, transcript: string | null, fileOffset: number): number {
  if (!transcript) return fileOffset;
  const reverted = readCodexMachineRolloutState(meta)?.reverted ?? null;
  if (!reverted) return fileOffset;
  const resolved = path.resolve(transcript);
  if (resolved === reverted.path) return reverted.base_cursor + fileOffset;
  for (let i = reverted.history.length - 1; i >= 0; i--) {
    if (reverted.history[i].path === resolved) return reverted.history[i].base_cursor + fileOffset;
  }
  return fileOffset;
}

/** Resolve a logical event_cursor to its exact rollout file, raw byte offset, and whether it is pinned to that rollout for the duration of the wait. */
export function codexResolveCursor(
  meta: AgentMetadata,
  requestedCursor: number | null | undefined,
  readStateFile?: (file: string) => string,
): { transcript: string | null; offset: number; pinned: boolean } {
  const isMachine = meta.codex_harness === "codex-machine";
  // Read rollout state exactly once so rollout selection and cursor offset translation always come from one consistent snapshot.
  const snapshot = readCodexMachineRolloutState(meta, readStateFile);
  const reverted = snapshot?.reverted ?? null;
  if (reverted && requestedCursor != null) {
    if (requestedCursor >= reverted.base_cursor) {
      return { transcript: reverted.path, offset: requestedCursor - reverted.base_cursor, pinned: true };
    }
    for (let i = reverted.history.length - 1; i >= 0; i--) {
      const gen = reverted.history[i];
      if (requestedCursor >= gen.base_cursor) {
        return { transcript: gen.path, offset: requestedCursor - gen.base_cursor, pinned: true };
      }
    }
    const fallback = reverted.prev_path ?? codexResumedProof(meta)?.file ?? null;
    return { transcript: fallback, offset: requestedCursor, pinned: true };
  }
  const active = meta.vendor_session_id ? codexBoundTranscript(meta, snapshot) : codexRootTranscript(meta);
  // Explicit codex-machine cursors stay bound to their resolved rollout for the entire wait (no TUI /new switch path, no TOCTOU window).
  if (requestedCursor != null) return { transcript: active, offset: requestedCursor, pinned: isMachine };
  return { transcript: active, offset: active ? safeStatSize(active) : 0, pinned: false };
}

/** 結び付けた会話（vendor_session_id）のroot rollout。会話の切り替えは追わない。完了の読み位置（cursor）はこのfileの位置。 */
export function codexBoundTranscript(
  meta: AgentMetadata,
  snapshot?: ValidatedCodexMachineRolloutState | null,
): string | null {
  if (meta.kind !== "codex" || !meta.codex_home || !meta.vendor_session_id) return null;
  const machineState = snapshot === undefined ? readCodexMachineRolloutState(meta) : snapshot;
  if (machineState?.reverted) return machineState.reverted.path;
  const origin = codexResumedProof(meta);
  if (origin?.session_id === meta.vendor_session_id) return origin.file;
  if (machineState?.rollout_path) return machineState.rollout_path;
  // When no revert is published yet for a codex-machine seat, restrict fallback scanning to exact `-${threadId}.jsonl`
  // so an on-disk successor `-${threadId}_<revertId>.jsonl` cannot be picked before the host publishes its mapping.
  const file = findLatestCodexTranscript(meta.codex_home, meta.vendor_session_id, {
    exactSuffixOnly: meta.codex_harness === "codex-machine",
  });
  if (origin && (!file || codexTranscriptSessionId(file) !== meta.vendor_session_id
    || codexLaunchVerdict(file, meta).verdict !== "match" || (codexLaunchVerdict(file, meta).forked && !meta.fork_of))) throw resumeProofUnavailable();
  return file;
}

/**
 * 結び付けた会話より後に書かれた、この起動の別の会話のroot rollout。無ければnull（ADR 0105）。
 * Codexは、入力欄の /new・/clear で、processを生かしたまま新しい会話（別のrollout）へ移る。古いrolloutには何も書かない。
 * 新しい会話の候補は、次を全部満たすrolloutだけ。
 * - 会話IDがUUIDv7で、その作成時刻がこの席の起動より後。
 * - 結び付けた会話のrolloutより後に書かれている（mtime）。
 * - Codex CLIのroot会話で、派生（forked_from_id）でなく、developerの文にこの起動の印がある。
 *   印は起動時に渡したdeveloper_instructionsから来るので、派生でない会話が持つなら、この席のprocessが始めた会話。
 *   派生は元の会話の文を写すので、別の端末で派生させた会話を拾わないよう、追わない。
 * 候補が複数なら、最後に書かれた物。
 */
function codexSwitchedTranscript(meta: AgentMetadata, bound: string): string | null {
  if (!meta.codex_home || meta.hook_route !== "shared_codex_home") return null;
  const launchedAt = Date.parse(meta.created_at);
  if (!Number.isFinite(launchedAt)) return null;
  let boundMtime: number;
  try { boundMtime = fs.statSync(bound).mtimeMs; } catch { return null; }
  const memo = codexLaunchVerdictMemoFor(meta.launch_id);
  let latest: string | null = null;
  let latestMtime = boundMtime;
  for (const file of listCodexTranscripts(meta.codex_home)) {
    if (file === bound || memo.get(file) === false) continue;
    const creation = codexRolloutCreation(file);
    if (!creation || creation.ms + 5_000 < launchedAt) continue;
    let mtime: number;
    try { mtime = fs.statSync(file).mtimeMs; } catch { continue; }
    if (mtime <= latestMtime) continue;
    let own = memo.get(file);
    if (meta.resumed_from && own === true) own = undefined;
    if (own === undefined) {
      const { verdict, forked } = codexLaunchVerdict(file, meta);
      if (verdict === "undecided") continue;
      own = verdict === "match" && !forked;
      memo.set(file, own);
    }
    if (!own) continue;
    latest = file;
    latestMtime = mtime;
  }
  return latest;
}

/** この起動の、今の会話のroot rollout。結び付けた会話から、同じprocessの新しい会話へ移っていれば、新しい方。 */
export function codexRootTranscript(meta: AgentMetadata): string | null {
  if (meta.resumed_from !== undefined && !meta.vendor_session_id) throw resumeProofUnavailable();
  if (meta.kind !== "codex" || !meta.codex_home) return null;
  if (meta.vendor_session_id) {
    const bound = codexBoundTranscript(meta);
    return bound ? codexSwitchedTranscript(meta, bound) ?? bound : null;
  }
  if (meta.hook_route === "shared_codex_home") {
    // まだ会話を結び付けていない席（起こしてから、2つめの送信までの間）。この起動の印を持つrolloutを探す。
    // 「この起動の物でない」と決まったrolloutは、後から変わらないので覚えて読み直さない（席の今の番は、結び付く前の席も見回りで聞かれる。ADR 0122）。
    const others = codexLaunchOthersFor(meta.launch_id);
    const matches = listCodexTranscripts(meta.codex_home).filter((file) => {
      if (others.has(file)) return false;
      const { verdict } = codexLaunchVerdict(file, meta);
      if (verdict === "other") others.add(file);
      return verdict === "match";
    });
    if (matches.length > 1) {
      throw new AitermError("The shared CODEX_HOME has multiple root rollouts with the same launch marker. Close the session and launch again.", 2);
    }
    return matches[0] ?? null;
  }
  return listCodexTranscripts(meta.codex_home)[0] ?? null;
}

/** rolloutの会話ID。結び付けた会話のrolloutならそのID、会話が切り替わった後のrolloutなら、その頭に書かれたID。 */
export function codexRolloutSessionId(meta: AgentMetadata, transcript: string): string | null {
  if (meta.vendor_session_id && path.basename(transcript).includes(meta.vendor_session_id)) return meta.vendor_session_id;
  return codexTranscriptSessionId(transcript) ?? codexRolloutCreation(transcript)?.id ?? meta.vendor_session_id;
}

/**
 * 今の会話のroot rolloutを返し、席の登録の会話ID（vendor_session_id）をその会話へ合わせる。
 * 会話が切り替わっていた時は、ここで結び付け直す。呼ぶのは席の持ち主（送信の道）だけ。完了待ちは書かない。
 */
export function bindCodexTranscriptSession(meta: AgentMetadata): string | null {
  const transcript = codexRootTranscript(meta);
  if (!transcript) return null;
  const harnessSessionId = meta.vendor_session_id ? codexRolloutSessionId(meta, transcript) : codexTranscriptSessionId(transcript);
  if (harnessSessionId && meta.vendor_session_id !== harnessSessionId) {
    meta.vendor_session_id = harnessSessionId;
    writeAgentMetadata(meta);
  }
  return transcript;
}

export function codexCompletionEvent(
  meta: AgentMetadata,
  harnessSessionId: string | null,
  record: any,
): AgentDoneEvent | null {
  if (
    record?.type !== "event_msg" ||
    record?.payload?.type !== "task_complete" ||
    typeof record?.payload?.turn_id !== "string" ||
    !record.payload.turn_id
  ) return null;
  if (record.payload.turn_id === codexResumeTurnId(meta, harnessSessionId)) return null;
  return {
    type: "agent_done",
    vendor: "codex",
    aiterm_session: meta.aiterm_session,
    launch_id: meta.launch_id,
    vendor_session_id: harnessSessionId,
    turn_id: record.payload.turn_id,
    operation_id: null,
    reason: "Codex transcript task_complete",
    done_status: "turn_done",
    stop_hook_active: false,
    at: typeof record.timestamp === "string" ? record.timestamp : new Date().toISOString(),
  };
}

// Codexはturnがエラーで終わると、task_completeへ本文と種類を書く（macbookの実記録 2026-08-07、codex 0.158にも同じ欄）。
//   {"type":"task_complete","last_agent_message":null,
//    "error":{"message":"You've hit your usage limit. Visit … or try again at Aug 8th, 2026 12:35 PM.","codex_error_info":"usage_limit_exceeded"}}
// 種類は値の無いものが文字列、値を持つものが{"種類":{…}}になる。
export function codexTurnError(record: any): { message: string; info: string | null } | null {
  if (record?.type !== "event_msg" || record?.payload?.type !== "task_complete") return null;
  const error = record.payload.error;
  if (error === null || typeof error !== "object") return null;
  const raw = error.codex_error_info;
  const info = typeof raw === "string" ? raw
    : raw !== null && typeof raw === "object" && !Array.isArray(raw) ? Object.keys(raw)[0] ?? null : null;
  const message = typeof error.message === "string" ? error.message.trim() : "";
  if (!message && !info) return null;
  return { message: message || info!, info };
}

// 呼んだ側の画面にそのまま出る1行の文。Codexの文は、応答の本文・URLを含む事がある
// （実物 2026-10-07、codex 0.160.1: "unexpected status 401 Unauthorized: <応答の文>, url: http://…/v1/responses"）。
// 「unexpected status」はHTTPの状態までで切り、ほかの文はURLを伏せる。改行は畳み、長さを切る。
const CODEX_ERROR_LINE_MAX = 200;
export function codexTurnErrorLine(error: { message: string; info: string | null }): string {
  const flat = error.message.replace(/\s+/g, " ").trim();
  const status = /^unexpected status (\d{3}(?: [A-Za-z][A-Za-z' -]*)?)/.exec(flat);
  const text = status ? `unexpected status ${status[1].trim()}` : flat.replace(/https?:\/\/[^\s)\]>"']+/gi, "…");
  return text.length > CODEX_ERROR_LINE_MAX ? `${text.slice(0, CODEX_ERROR_LINE_MAX - 1)}…` : text;
}

// 利用上限はtask_completeのcodex_error_infoで見分ける。token_countのused_percentは100%のまま
// 返事が続くことがある（macbookの実記録で7千件以上）ので上限の印にしない。
// rate_limit_exceededは短い間の混雑で、Codexが自分で再試行するので上限に数えない。
export function codexUsageLimit(record: any): string | null {
  const error = codexTurnError(record);
  return error?.info === "usage_limit_exceeded" ? error.message : null;
}

export function codexFailureCategory(record: any): "capacity" | "rate_limited" | "transient" | "other" | null {
  const error = codexTurnError(record);
  if (!error) return null;
  if (error.info === "usage_limit_exceeded" || error.info === "rate_limit_exceeded") return "rate_limited";
  if (error.info === "server_overloaded"
    || error.message === "Selected model is at capacity. Please try a different model.") return "capacity";
  const status = record.payload.error.codex_error_info?.http_connection_failed?.http_status_code;
  if (status === 429) return "rate_limited";
  if (typeof status === "number" && status >= 400 && status < 500) return "other";
  return ["internal_server_error", "http_connection_failed", "response_stream_disconnected", "response_stream_connection_failed"].includes(error.info ?? "")
    ? "transient" : "other";
}

// 完了待ちが、会話の切り替えを確かめる間隔。送った文はすぐ記録へ書かれるので、普通のturnはここへ来ない。
const CODEX_SWITCH_CHECK_MS = 3_000;
// 完了待ちが、記録を1回に読む大きさ。
const CODEX_TRANSCRIPT_READ_CHUNK_BYTES = 4 * 1024 * 1024;

type CodexTurnBoundary = { type: "task_started" | "task_complete" | "turn_aborted"; turn_id: unknown; reason: unknown };

/** 1行がturnの境界ならその境界、境界でなければundefined、境界の語を含むのに読めない行ならnull。 */
function codexTurnBoundaryLine(line: string): CodexTurnBoundary | null | undefined {
  if (!line.includes("task_started") && !line.includes("task_complete") && !line.includes("turn_aborted")) return undefined;
  let record: any;
  try { record = JSON.parse(line); } catch { return null; }
  if (record?.type !== "event_msg") return undefined;
  const type = record?.payload?.type;
  return type === "task_started" || type === "task_complete" || type === "turn_aborted"
    ? { type, turn_id: record.payload.turn_id, reason: record.payload.reason } : undefined;
}

/**
 * この起動のroot rolloutの、末尾から見て最初のturnの境界。
 * Codexはturnの開始でtask_started、終わりでtask_complete、止めた時はturn_aborted（reasonはinterrupted）を書く（0.160.1の実記録）。
 * rolloutが無い、この起動に結び付かない、書いている途中、境界が読む範囲に無い時はnull。
 * 読む範囲は、`reach`が"tail"なら末尾の1MiB（終わった番の境界は末尾の近くにある。見回りで何度も呼ぶ所はこちら）、
 * "whole"なら境界に当たるまで先頭へさかのぼる（動いている番の開始は、番が長いと末尾の1MiBより前にある）。
 */
function codexLatestTurnBoundary(meta: AgentMetadata, reach: "tail" | "whole"): CodexTurnBoundary | null {
  let transcript: string | null;
  try { transcript = codexRootTranscript(meta); } catch { return null; }
  if (!transcript) return null;
  const floor = codexResumeCursor(meta, transcript);
  if (floor > 0) {
    const origin = codexResumedProof(meta)!;
    const minimum = Math.max(floor, reach === "tail" ? safeStatSize(transcript) - AGENT_TURN_BOUNDARY_TAIL_BYTES : 0);
    return scanLinesNewestFirst(transcript, (line, offset) => {
      if (offset < minimum) return null;
      const value = codexTurnBoundaryLine(line);
      return value?.turn_id === origin.last_turn_id ? undefined : value;
    }, AGENT_TURN_BOUNDARY_TAIL_BYTES) ?? null;
  }
  if (reach === "whole") return scanLinesNewestFirst(transcript, codexTurnBoundaryLine, AGENT_TURN_BOUNDARY_TAIL_BYTES) ?? null;
  const lines = readTailLinesNewestFirst(transcript, AGENT_TURN_BOUNDARY_TAIL_BYTES);
  if (!lines) return null;
  for (const line of lines) {
    const boundary = codexTurnBoundaryLine(line);
    if (boundary !== undefined) return boundary;
  }
  return null;
}

/** Private interruption evidence, not a generic idle/completion observation.
 * No cached vendor ID, latest-file selection or metadata binding is used.
 * Multiple launch-marked root conversations are deliberately unsupported:
 * neither their timestamps nor a cached vendor_session_id prove the live
 * harness endpoint after /new. A later native endpoint adapter may disambiguate.
 */
function codexNativeRootRecord(meta: AgentMetadata, requireBoundary: boolean) {
  if (meta.kind !== "codex" || meta.hook_route !== "shared_codex_home" || !meta.codex_home) return null;
  try {
    const origin = codexResumedProof(meta);
    // The ordinary browser skips unreadable directories. Such a partial list
    // cannot establish a unique native endpoint for interruption evidence.
    const listStrict = () => {
      const files: string[] = [];
      const visit = (dir: string): void => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          if (entry.isSymbolicLink()) throw new Error("ambiguous native transcript path");
          const file = path.join(dir, entry.name);
          if (entry.isDirectory()) visit(file);
          else if (entry.isFile() && entry.name.startsWith("rollout-") && entry.name.endsWith(".jsonl")) files.push(file);
        }
      };
      visit(path.join(meta.codex_home!, "sessions"));
      return files.sort();
    };
    const files = listStrict(), matches: string[] = [];
    const marker = `AITERM_AGENT_LAUNCH_ID=${meta.launch_id}`;
    const header = (file: string) => {
      const lines = readFileRange(file, 0, Math.min(safeStatSize(file), 1024 * 1024)).toString("utf8").split("\n");
      // The final split element may be incomplete. Never parse that fragment.
      lines.pop();
      let session: string | null = null, own = false, root = false, forkOwn = false;
      for (const line of lines) {
        if (!line.trim()) continue;
        let record: any;
        try { record = JSON.parse(line); } catch { return null; }
        if (record?.type === "session_meta") {
          if (session !== null || !codexRootOrigin(record.payload, meta)
            || (record.payload?.forked_from_id && record.payload.forked_from_id !== meta.fork_of?.vendor_session_id)) return null;
          const id = record.payload?.id;
          if (typeof id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)
            || !path.basename(file).endsWith(`-${id}.jsonl`)) return null;
          session = id; root = true;
        }
        if (record?.type === "response_item" && record.payload?.type === "message" && record.payload?.role === "developer"
          && Array.isArray(record.payload?.content)) own ||= record.payload.content.some((item: any) =>
            (item?.type === "input_text" || item?.type === "output_text") && typeof item.text === "string"
            && item.text.split(/\r?\n/).includes(marker));
        if (meta.fork_of) own = (forkOwn ||= codexForkInputSeen(record, meta));
        if (root && own && session) return session;
      }
      return null;
    };
    for (const file of files) {
      if (origin?.file === file) {
        if (origin.session_id === meta.vendor_session_id) matches.push(file);
        continue;
      }
      const verdict = codexLaunchVerdict(file, meta);
      if (verdict.verdict === "undecided") return null; // no guessing around partial endpoint evidence
      if (verdict.verdict === "match" && !verdict.forked) matches.push(file);
    }
    if (matches.length !== 1) return null;
    const file = matches[0], before = fs.statSync(file), session = origin?.file === file ? origin.session_id : header(file);
    if (!session || !before.isFile()) return null;
    const boundary = scanLinesNewestFirst(file, (line, offset) => {
      if (origin?.file === file && offset < origin.cursor) return null;
      const value = codexTurnBoundaryLine(line);
      if (origin?.file === file && value?.turn_id === origin.last_turn_id) return undefined;
      return value ? { ...value, event_cursor: offset } : value;
    }, AGENT_TURN_BOUNDARY_TAIL_BYTES);
    const after = fs.statSync(file);
    if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size
      || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs
      || (requireBoundary && !boundary)
      || (boundary && (!Number.isSafeInteger(boundary.event_cursor) || boundary.event_cursor < 0
        || typeof boundary.turn_id !== "string" || !boundary.turn_id || boundary.turn_id.length > 256
        || (boundary.type === "turn_aborted" && typeof boundary.reason !== "string")))) return null;
    // Re-resolve the candidate set, without the ordinary launch-verdict cache.
    const last = listStrict();
    if (JSON.stringify(last) !== JSON.stringify(files)) return null;
    for (const candidate of last) {
      if (origin?.file === candidate) continue;
      const verdict = codexLaunchVerdict(candidate, meta);
      if (verdict.verdict === "undecided" || (verdict.verdict === "match" && !verdict.forked && candidate !== file)) return null;
    }
    const final = fs.statSync(file);
    if (after.dev !== final.dev || after.ino !== final.ino || after.size !== final.size
      || after.mtimeMs !== final.mtimeMs || after.ctimeMs !== final.ctimeMs) return null;
    return { session_id: session, file: { device: before.dev, inode: before.ino }, path: file, end: final.size,
      inherited_last_turn_id: origin?.last_turn_id ?? null,
      event_cursor: boundary?.event_cursor ?? null,
      boundary: boundary ? { type: boundary.type, turn_id: boundary.turn_id as string,
        reason: typeof boundary.reason === "string" ? boundary.reason : null } : null };
  } catch { return null; }
}

/** Read configuration from the unique launch-bound working root without writing it. */
export function codexWorkingResumeConfiguration(meta: AgentMetadata): { session_id: string; model: string; effort: string | null } | null {
  const root = codexNativeRootRecord(meta, false);
  if (!root || !root.boundary || root.end < 1 || root.end > CODEX_TRANSCRIPT_INCREMENT_MAX_BYTES) return null;
  try {
    const before = fs.statSync(root.path), text = fs.readFileSync(root.path, "utf8");
    if (!text.endsWith("\n")) return null;
    let settings: { model: string; effort: string | null } | null = null;
    for (const line of text.trimEnd().split("\n")) {
      const record = JSON.parse(line);
      if (record.type === "session_meta" && record.payload?.cwd !== meta.cwd) return null;
      if (record.type !== "turn_context" || record.payload?.turn_id !== root.boundary.turn_id) continue;
      const context = record.payload, saved = context.collaboration_mode?.settings;
      const effort = saved && Object.hasOwn(saved, "reasoning_effort") ? saved.reasoning_effort
        : context.effort ?? null;
      if (context.cwd !== meta.cwd || typeof context.model !== "string" || !context.model
        || (saved?.model != null && saved.model !== context.model)
        || (effort !== null && (typeof effort !== "string" || !effort))
        || settings) return null;
      settings = { model: context.model, effort };
    }
    const after = fs.statSync(root.path);
    if (!settings || before.dev !== root.file.device || before.ino !== root.file.inode || before.size !== root.end
      || before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size
      || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) return null;
    return { session_id: root.session_id, ...settings };
  } catch { return null; }
}

/**
 * この起動のroot rolloutで、最後のturnが終わっていて、次のturnが始まっていないか。
 * 末尾から見て最初の境界が、task_completeか、止めた時のturn_abortedの時だけtrue。
 * rolloutが無い、この起動に結び付かない、書いている途中、境界が読む範囲に無い時はfalse（分からない時は「終わった」と数えない）。
 */
export function codexTurnSettled(meta: AgentMetadata): boolean {
  const boundary = codexLatestTurnBoundary(meta, "tail");
  if (boundary?.type === "task_complete") return typeof boundary.turn_id === "string" && boundary.turn_id !== "";
  // 見たのはEscで止めた時の形だけ。他の理由（別のturnへの置き換え等）は、次のturnが続くかも知れないので数えない。
  return boundary?.type === "turn_aborted" && boundary.reason === "interrupted";
}

/** An idle reaper must not borrow a previous reply's clock after a later interrupted turn. */
export function codexCompletedTurnId(meta: AgentMetadata): string | null {
  const boundary = codexLatestTurnBoundary(meta, "tail");
  return boundary?.type === "task_complete" && typeof boundary.turn_id === "string" && boundary.turn_id ? boundary.turn_id : null;
}

/**
 * この起動のroot rolloutの上で動いているturnのID。末尾から見て最初の境界がtask_startedの時だけ返す。
 * rolloutが無い、この起動に結び付かない、書いている途中、境界が1つも無い時はnull（分からない時は「動いている」と数えない）。
 * 開始の印は、境界に当たるまで記録をさかのぼって探す。末尾の1MiBだけを読むと、長い番（開始から1MiBより多く書いた番）を
 * 動いていると読めず、回答を流している間に届いた文が、新しいturnの道で入力待ちを30秒待って断られる（実被弾 2026-10-13）。
 * Codexは、processが生きている間、turnの終わりを必ず書く。書かずに終わるのは落ちた時なので、呼ぶ側はprocessの生死も見る。
 */
export function codexRunningTurn(meta: AgentMetadata): string | null {
  const boundary = codexLatestTurnBoundary(meta, "whole");
  return boundary?.type === "task_started" && typeof boundary.turn_id === "string" && boundary.turn_id !== "" ? boundary.turn_id : null;
}

export function latestCodexCompletion(
  meta: AgentMetadata,
  readTranscriptLines: (file: string, from?: number) => Iterable<string>,
): AgentDoneEvent | null {
  const transcript = codexRootTranscript(meta);
  if (!transcript) return null;
  const harnessSessionId = codexRolloutSessionId(meta, transcript);
  const floor = codexResumeCursor(meta, transcript);
  if (floor > 0) return scanLinesNewestFirst(transcript, (line, offset) => {
    if (offset < floor) return null;
    try { return codexCompletionEvent(meta, harnessSessionId, JSON.parse(line)) ?? undefined; } catch { return undefined; }
  }, AGENT_TURN_BOUNDARY_TAIL_BYTES) ?? null;
  let latest: AgentDoneEvent | null = null;
  for (const line of readTranscriptLines(transcript)) {
    if (!line.trim()) continue;
    try {
      latest = codexCompletionEvent(meta, harnessSessionId, JSON.parse(line)) ?? latest;
    } catch {
      // Codexが末尾を書込み中なら、その行は次の観測で完結してから読む。
    }
  }
  return latest;
}

export async function observeCodexDone(
  meta: AgentMetadata,
  timeout: number,
  requestedCursor: number | null | undefined,
  signal?: AbortSignal,
): Promise<AgentWaitObservation> {
  const metadataFile = agentMetadataPath(meta.aiterm_session, meta.launch_id);
  // 読み位置（cursor）は、送った時に結び付いていた会話のrolloutの位置。結び付けが済んだ席は、そのrolloutから読み始める。
  // Resolve logical cursor to its exact rollout generation; sealed pre-revert cursors stay pinned and never switch to a successor.
  const resolved = codexResolveCursor(meta, requestedCursor);
  const pinned = resolved.pinned;
  const anchored = (): string | null => requestedCursor != null
    ? codexResolveCursor(meta, requestedCursor).transcript
    : (meta.vendor_session_id ? codexBoundTranscript(meta) : codexRootTranscript(meta));
  let transcript = resolved.transcript;
  let startOffset = Math.max(resolved.offset, transcript ? codexResumeCursor(meta, transcript) : 0);
  let cursor = startOffset;
  let carry: Buffer = Buffer.alloc(0);
  let malformedEvents = 0;
  let sawExecution = false;
  let discardLeadingFragment = false;
  let initializedBoundary = false;
  // 待ち始めてからrolloutが1行も増えない時、会話が切り替わっていないかを見る時刻（ADR 0105）。
  let switchCheckAt = performance.now() + CODEX_SWITCH_CHECK_MS;
  // 切り替わった後の会話では、前の会話の最後の書き込みより後の完了だけを数える。
  let completedAfter: number | null = null;
  const deadline = performance.now() + timeout * 1000;
  const observation = (
    outcome: AgentWaitObservation["outcome"],
    ev: AgentDoneEvent | null = null,
    rateLimit: string | null = null,
    failed: { message: string; info: string | null } | null = null,
  ): AgentWaitObservation => ({
    schema: "aiterm.agent-wait-result.v1",
    session_id: meta.aiterm_session,
    launch_id: meta.launch_id,
    vendor: "codex",
    harness: agentHarness(meta),
    outcome,
    operation_id: null,
    vendor_session_id: ev?.vendor_session_id ?? meta.vendor_session_id ?? null,
    turn_id: ev?.turn_id ?? null,
    malformed_events: malformedEvents,
    at: ev?.at ?? null,
    rate_limit: rateLimit,
    error: failed ? codexTurnErrorLine(failed) : null,
    error_kind: failed?.info ?? null,
  });

  const changes = fileChanges(signal);
  try {
    for (;;) {
      signal?.throwIfAborted();
      if (!fs.existsSync(metadataFile)) return observation("closed");
      let behind = false;
      transcript ??= anchored();
      const floor = transcript ? codexResumeCursor(meta, transcript) : 0;
      if (cursor < floor) {
        cursor = startOffset = floor;
        carry = Buffer.alloc(0); initializedBoundary = false; discardLeadingFragment = false;
      }
      if (!pinned && transcript && meta.vendor_session_id && cursor === startOffset && performance.now() >= switchCheckAt) {
        switchCheckAt = performance.now() + CODEX_SWITCH_CHECK_MS;
        let current: string | null = null;
        try { current = codexRootTranscript(meta); } catch { /* 読めない時は、今のrolloutを見続ける */ }
        if (current && current !== transcript && safeStatSize(transcript) === cursor) {
          // 送った後に、同じprocessの新しい会話へ移っていた。送る時に無かった会話なので、前の会話の最後の書き込みより後の記録が今回の分。
          // 読み位置を指定せずに待ち始めた時は、今までどおり、今より後の完了を待つ。
          const size = safeStatSize(current);
          if (requestedCursor == null) {
            cursor = size;
          } else {
            try { completedAfter = fs.statSync(transcript).mtimeMs; } catch { completedAfter = null; }
            cursor = Math.max(0, size - CODEX_TRANSCRIPT_INCREMENT_MAX_BYTES);
          }
          transcript = current;
          startOffset = cursor;
          carry = Buffer.alloc(0);
          initializedBoundary = false;
          discardLeadingFragment = false;
        }
      }
      if (transcript) {
        if (!initializedBoundary) {
          if (cursor > 0) {
            const previous = readFileRange(transcript, cursor - 1, cursor).toString("utf8");
            discardLeadingFragment = previous !== "\n";
          }
          initializedBoundary = true;
        }
        const size = safeStatSize(transcript);
        if (size < cursor) {
          throw new AitermError("The Codex transcript got shorter while waiting for completion. Close that session and launch again.", 2);
        }
        if (size > cursor) {
          // 1回に読むのは決めた大きさまで。番の大きさには上限を置かない。前は、読み始めから16MiBを超えて書いた番で、待ちが誤りで止まった。
          // 席の今の番（ADR 0122）から待つ呼び手は、長く続いた番を頭から読む。
          const chunk = readFileRange(transcript, cursor, Math.min(size, cursor + CODEX_TRANSCRIPT_READ_CHUNK_BYTES));
          cursor += chunk.length;
          behind = chunk.length > 0 && cursor < size;
          const joined = carry.length ? Buffer.concat([carry, chunk]) : chunk;
          const last = joined.lastIndexOf(0x0a);
          const parts = last < 0 ? [] : joined.subarray(0, last).toString("utf8").split("\n");
          carry = last < 0 ? joined : joined.subarray(last + 1);
          if (discardLeadingFragment && parts.length > 0) {
            parts.shift();
            discardLeadingFragment = false;
          }
          // 改行が来ないまま上限を超えた行は、番の境界の行ではない。持たずに、その行の終わりまで読み飛ばす。
          if (carry.length > CODEX_TRANSCRIPT_INCREMENT_MAX_BYTES) {
            carry = Buffer.alloc(0);
            discardLeadingFragment = true;
            malformedEvents++;
          }
          const harnessSessionId = meta.vendor_session_id ? codexRolloutSessionId(meta, transcript) : codexTranscriptSessionId(transcript);
          for (const line of parts) {
            if (!line.trim()) continue;
            if (Buffer.byteLength(line, "utf8") > AGENT_EVENT_MAX_BYTES) {
              malformedEvents++;
              continue;
            }
            try {
              const record = JSON.parse(line);
              if (record.type === "response_item" && (record.payload?.role === "assistant"
                || ["function_call", "custom_tool_call", "local_shell_call", "reasoning"].includes(record.payload?.type))) sawExecution = true;
              const done = codexCompletionEvent(meta, harnessSessionId, record);
              if (done && completedAfter !== null) {
                const at = Date.parse(record.timestamp);
                if (Number.isFinite(at) && at <= completedAfter) continue;
              }
              if (done) {
                // 上限の知らせはこのturnの終わりにだけ書かれる。画面やpane logの文字は、上限が明けた後も
                // 残り、道具の出力や依頼文にも現れるので見ない（2026-09-28）。
                const limited = codexUsageLimit(record);
                const category = codexFailureCategory(record);
                const failure = category ? { category, execution: sawExecution ? "started" as const : "unknown" as const,
                  boundary: requestedCursor == null || completedAfter !== null ? null : {
                    event_cursor: requestedCursor, operation_id: null, turn_id: done.turn_id },
                  terminal: true, future_effects: "unknown" as const } : undefined;
                if (limited) return { ...observation("rate_limited", done, limited), failure,
                  ...(failure?.boundary && done.vendor_session_id && done.turn_id ? { quota_exhaustion: { source: "codex_rollout" } } : {}) };
                // サービスの誤りや通信の失敗で終わったturnも、Codexはtask_completeを書く（errorつき、回答は無い）。
                // 完了として返すと、失敗が空の回答に見える。Claude CodeのAPIエラーと同じく、typedな終了として返す（ADR 0103）。
                const failed = codexTurnError(record);
                return failed ? { ...observation("error", done, null, failed), failure } : observation("done", done);
              }
            } catch {
              malformedEvents++;
            }
          }
        }
      }
      // まだ読んでいない分が在る間は、待たずに読み進める（一度だけ見る照会も、今在る分は全部読んでから答える）。
      if (behind) continue;
      if (performance.now() >= deadline) return observation(timeout === 0 ? "running" : "timeout");
      // Until the rollout of the seat is known there is no file to watch.
      const switchDue = !pinned && meta.vendor_session_id && cursor === startOffset ? switchCheckAt : Infinity;
      await changes.next([metadataFile, transcript], Math.min(deadline, transcript ? switchDue : performance.now() + AGENT_DONE_POLL_MS));
    }
  } finally { changes.close(); }
}

// ---- Caller launch fields (launch-identity-input.md "Caller launch fields"): Codex has no file flags, so the two kept
// files feed `-c developer_instructions=` and `-c mcp_servers.NAME={...}`. Env values are never in them: headers are env names.

// The prompt travels in one argv element (Linux caps one at 128 KiB) and the typed launch line.
const CODEX_CALLER_PROMPT_MAX = 64 * 1024;
const toml = (value: string): string => JSON.stringify(value); // JSON strings are valid TOML basic strings
const tomlTable = (values: Record<string, string>): string => `{${Object.entries(values).map(([key, value]) => `${toml(key)}=${toml(value)}`).join(",")}}`;

/** `mcp_config` -> one `-c` value per server. Refuses (CODEX_MCP_CONFIG_UNSUPPORTED) what parseCallerMcp refuses.
 * A same-name user server reaches here only with `replace: true` (core.ts drops the others, launch-identity-input.md "Caller name precedence").
 * `user`: the transport of each server table in the user's config.toml. `-c` merges key by key into that table and
 * Codex refuses `command` + `url`, so: an http caller server over a user stdio one is taken over as stdio running Aiterm's relay to
 * the same url and headers (mcp-http-bridge.ts); a stdio caller server over a user stdio one also sets `cwd` to the seat's, so the
 * user's cwd cannot break it; a stdio caller server over a user http one is skipped (the user's stays; core.ts records it as dropped,
 * this covers a config.toml that changed since). The user's other keys of a replaced table (env, timeouts, enabled_tools) still apply. */
export function codexMcpOverrides(mcp: unknown, user: ReadonlyMap<string, "stdio" | "http"> = new Map(), cwd?: string): string[] {
  return parseCallerMcp(mcp, "CODEX").flatMap(server => {
    const name = server.name;
    const approval = server.approve ? `,default_tools_approval_mode="approve"` : "";
    if (server.transport === "stdio") {
      if (user.get(name) === "http") return [];
      const refs = stdioEnvRefs(server);
      const literals = Object.fromEntries(Object.entries(server.env).filter(([key]) => !refs.includes(key)));
      return [`mcp_servers.${name}={command=${toml(server.command)},args=[${server.args.map(toml).join(",")}],env=${tomlTable(literals)},env_vars=[${refs.map(toml).join(",")}],`
        + `${user.get(name) === "stdio" && cwd ? `cwd=${toml(cwd)},` : ""}enabled=true,disabled_tools=[]${approval}}`];
    }
    const fields = [`url=${toml(server.url)}`];
    const envHeaders: Record<string, string> = {}, literalHeaders: Record<string, string> = {}, bridgeArgs: string[] = [], envNames: string[] = [];
    let bearer: string | null = null;
    for (const header of server.headers) {
      if (header.kind === "literal") { literalHeaders[header.name] = header.value; bridgeArgs.push("--header", `${header.name}=${header.value}`); continue; }
      if (header.kind === "bearer") bearer = header.value; else envHeaders[header.name] = header.value;
      bridgeArgs.push(...(header.kind === "bearer" ? ["--bearer-env", header.value] : ["--env-header", `${header.name}=${header.value}`]));
      envNames.push(header.value);
    }
    if (user.get(name) === "stdio") {
      const args = [fileURLToPath(new URL("../mcp-http-bridge.js", import.meta.url)), server.url, ...bridgeArgs];
      return [`mcp_servers.${name}={command=${toml(setupNodeExecutable(process.execPath))},args=[${args.map(toml).join(",")}],env_vars=[${envNames.map(toml).join(",")}],enabled=true,disabled_tools=[]${approval}}`];
    }
    if (bearer !== null) fields.push(`bearer_token_env_var=${toml(bearer)}`);
    if (Object.keys(envHeaders).length) fields.push(`env_http_headers=${tomlTable(envHeaders)}`);
    if (Object.keys(literalHeaders).length) fields.push(`http_headers=${tomlTable(literalHeaders)}`);
    return [`mcp_servers.${name}={${fields.join(",")}${approval}}`];
  });
}

/** The transport of each server table in the user's config.toml (codexMcpOverrides and caller precedence).
 * shortcut: reads only `[mcp_servers.NAME]` section headers, an inline or dotted-key definition is not seen (Codex then refuses that seat's config at start); upgrade with a TOML parser. */
export function codexUserServers(codexHome: string): Map<string, "stdio" | "http"> {
  let body = "";
  try { body = fs.readFileSync(path.join(codexHome, "config.toml"), "utf8"); } catch { /* no user config: nothing to conflict with */ }
  let inside: string | null = null;
  const servers = new Map<string, "stdio" | "http">();
  for (const line of body.split(/\r?\n/)) {
    const header = /^\s*\[\s*mcp_servers\s*\.\s*(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_-]+))\s*\]\s*(?:#.*)?$/.exec(line);
    if (header) { inside = header[1] ?? header[2] ?? header[3]; continue; }
    if (/^\s*\[/.test(line)) { inside = null; continue; }
    const key = inside ? /^\s*(command|url)\s*=/.exec(line)?.[1] : undefined;
    if (key) servers.set(inside!, key === "command" ? "stdio" : "http");
  }
  return servers;
}

/** Pre-start check of the caller fields for a Codex launch: the text size and the server shapes. */
export function checkCodexCallerInput(prompt: string | null | undefined, mcp: unknown): void {
  if (prompt != null && (!prompt.trim() || Buffer.byteLength(prompt, "utf8") > CODEX_CALLER_PROMPT_MAX))
    throw new AitermError("append_system_prompt must be non-empty and at most 64 KiB for codex-cli (it travels in argv)", 2);
  if (mcp != null) codexMcpOverrides(mcp);
}

/** Both caller files, as Claude's writeClaudeCallerFiles: Aiterm state, 0600, never the project or the Codex home. */
export function writeCodexCallerFiles(meta: AgentMetadata, prompt: string | null, mcp: Record<string, unknown> | null): void {
  checkCodexCallerInput(prompt, mcp);
  if (prompt !== null) {
    const file = callerFilePath("codex", "codex_caller_prompt_file", meta.aiterm_session);
    fs.writeFileSync(file, prompt, { mode: 0o600 });
    fs.chmodSync(file, 0o600);
    meta.codex_caller_prompt_file = file;
  }
  if (mcp !== null) {
    const file = callerFilePath("codex", "codex_caller_mcp_file", meta.aiterm_session);
    writeJson0600(file, mcp);
    meta.codex_caller_mcp_file = file;
  }
}

/** Every `${NAME}` of a stdio server's env needs a value, or Codex would start the server without it (headers stay as before). */
export function assertCodexStdioEnv(mcp: unknown, valueOf: (name: string) => string | undefined, preStart = false): void {
  if (mcp != null) assertCallerEnv("CODEX", parseCallerMcp(mcp, "CODEX").filter(server => server.transport === "stdio"), valueOf, preStart);
}

const WINDOWS_INLINE_INSTRUCTIONS_MAX = 8192;

export function codexCallerProfileName(session: string): string {
  return `aiterm-seat-${createHash("sha256").update(session).digest("hex").slice(0, 16)}`;
}

export function codexCallerProfilePath(codexHome: string, session: string): string {
  return path.join(codexHome, `${codexCallerProfileName(session)}.config.toml`);
}

export function cleanupCodexCallerProfile(session: string, codexHome: string = realCodexHome()): void {
  fs.rmSync(codexCallerProfilePath(codexHome, session), { force: true });
}

export function codexAgentArgv(
  bin: string,
  model: string | null,
  effort: string | null,
  prompt: string | null,
  meta: AgentMetadata | null,
  opts?: { inlineInstructions?: boolean },
): string[] {
  // A fork (ADR 0140) starts from the main's conversation; codexResumeArgv drops this pair again.
  const parts: string[] = meta?.kind === "codex" && meta.fork_of ? [bin, "fork", meta.fork_of.vendor_session_id] : [bin];
  // `codex --help` で確認した実在フラグ。read-only 宣言だけはCLI sandboxへ落とし、
  // launcher自身が実効能力壁を作る。パス説明はCodex CLIに同等のallowlist引数がないため宣言のまま残す。
  if (meta?.kind === "codex" && meta.write_scope === "read-only") parts.push("--sandbox", "read-only");
  if (meta?.kind === "codex") parts.push("-c", "check_for_update_on_startup=false");
  // 席は必ず通常の速度で始める（ADR 0114）。何も渡さないと、利用者のconfigの値や、modelの既定の段（Fastのmodelがある）で流れる。
  // ここへfastは渡さない: 後で/fastで戻しても、番ごとの補助の問い合わせが起動時の値のまま残る（0.162.1で確かめた）。
  if (meta?.kind === "codex") parts.push("-c", "service_tier=default");
  // model/effort は共有configを書き換えず、CLI引数で明示して起動単位に優先する。
  if (model) parts.push("-m", model);
  if (effort) parts.push("-c", `model_reasoning_effort=${effort}`);
  if (meta?.kind === "codex" && meta.hook_route === "shared_codex_home") {
    // Aiterm's marker block stays first; the caller's text joins the same value (a second -c of the key would replace it).
    const instructions = `${subagentInstruction(meta)}${meta.codex_caller_prompt_file ? `\n\n${fs.readFileSync(meta.codex_caller_prompt_file, "utf8")}` : ""}`;
    // Windows CreateProcessW has a 32,767-char command-line limit; pass large developer_instructions via a per-seat -p profile layered over config.toml.
    if (!opts?.inlineInstructions && (meta.node_platform ?? process.platform) === "win32" && instructions.length > WINDOWS_INLINE_INSTRUCTIONS_MAX) {
      const codexHome = meta.codex_home ?? realCodexHome();
      const profileName = codexCallerProfileName(meta.aiterm_session);
      const profileFile = codexCallerProfilePath(codexHome, meta.aiterm_session);
      fs.mkdirSync(codexHome, { recursive: true });
      fs.writeFileSync(profileFile, `developer_instructions = ${toml(instructions)}\n`, { mode: 0o600 });
      fs.chmodSync(profileFile, 0o600);
      parts.push("-p", profileName);
    } else {
      parts.push("-c", `developer_instructions=${instructions}`);
    }
  }
  if (meta?.kind === "codex" && meta.codex_caller_mcp_file)
    for (const override of codexMcpOverrides(JSON.parse(fs.readFileSync(meta.codex_caller_mcp_file, "utf8")), codexUserServers(meta.codex_home ?? realCodexHome()), meta.cwd ?? undefined)) parts.push("-c", override);
  if (prompt) parts.push(prompt); // 初手プロンプト（任意）
  return parts;
}

/** Explicit cwd avoids the vendor's directory-choice prompt during same-thread resume. */
export function codexResumeArgv(bin: string, model: string | null, effort: string | null, meta: AgentMetadata, cwd: string): string[] {
  if (meta.kind !== "codex" || !meta.vendor_session_id || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(meta.vendor_session_id)
    || !path.isAbsolute(cwd) || cwd.includes("\0"))
    throw new AitermError("AGENT_RESUME_UNSUPPORTED: Cannot confirm Codex's saved conversation ID and cwd.", 2);
  return [bin, "resume", meta.vendor_session_id, ...codexAgentArgv(bin, model, effort, null, meta).slice(meta.fork_of ? 3 : 1), "--cd", cwd];
}

export function buildCodexAgentCmd(
  bin: string, model: string | null, effort: string | null,
  prompt: string | null, meta: AgentMetadata | null,
): string {
  const argv = codexAgentArgv(bin, model, effort, prompt, meta);
  return argv.map((arg, index) => {
    if (index === 0 || argv[index - 1] === "-m" || (prompt && index === argv.length - 1)) return shq(arg);
    if (argv[index - 1] === "-c") {
      if (arg.startsWith("mcp_servers.")) return shq(arg);
      for (const key of ["model_reasoning_effort=", "developer_instructions="]) {
        if (arg.startsWith(key)) return key + shq(arg.slice(key.length));
      }
    }
    return arg;
  }).join(" ");
}

// 起動応答にモデル/effort の実効値と出所を明示する。codex は端末 config のピン（model /
// model_reasoning_effort）が対話子へ波及する構造のため、引数・端末config継承・CLI既定の
// どれで起動したかを起動時点で可視化し、実効 effort=ultra は proactive 自動委譲 ON を警告する。
export function codexLaunchNote(
  model: string | null,
  effort: string | null,
  meta: AgentMetadata | null,
): string {
  const writeScopeNote = writeScopeLaunchNote("codex", meta?.write_scope);
  const configPath =
    meta?.kind === "codex" && meta.codex_home
      ? path.join(meta.codex_home, "config.toml")
      : path.join(realCodexHome(), "config.toml");
  const pins = readCodexConfigPins(configPath);
  const describePin = (arg: string | null, pin: CodexConfigPin): string =>
    arg
      ? `${arg} (argument)`
      : pin.present
        ? pin.value
          ? `${pin.value} (inherited from terminal config)`
          : "inherited from terminal config (value not parsed)"
        : "CLI default";
  const effectiveEffort = effort ?? (pins.effort.present ? pins.effort.value : null);
  const launch =
    `Launch settings: model=${describePin(model, pins.model)} effort=${describePin(effort, pins.effort)}. ` +
    (effectiveEffort === "ultra"
      ? "⚠ effort=ultra means max reasoning + proactive automatic delegation ON (automatic child agent creation; watch for a sharp rise in usage)."
      : "");
  const summary = meta?.kind === "codex" && meta.codex_home ? codexConfigSummary(configPath) : "";
  return (summary ? `${launch}\n${summary}\n` : launch) + writeScopeNote;
}

// 入力欄の行頭の印（「›」。古い描画では「>」）。番号つきの行（「› 1. …」）はmodalで選択中の選択肢。
// 起動の見出し（「>_ OpenAI Codex (v0.161.0)」）の「>_」は入力欄ではない。これを入力欄と数えると、見出しが残っている席で
// 入力欄が別の画面（F2で開いた警告の画面など）に置き換わっていても入力待ちと読み、文がその画面に吸われる
// （Codex 0.161.0の実物、2026-10-08。ADR 0107）。
const CODEX_COMPOSER_LINE = String.raw`(?:^|\n)[ \t]*[›>](?!_)(?![ \t]*\d+\.)`;

export function codexTuiReady(screen: string): boolean {
  if (codexStartupFailure(screen)) return false;
  // 起動直後は製品header、長寿命sessionでは常駐footerがCodex TUIの識別子になる。
  // capture-paneは直近45行だけなので、会話が進むとheaderは正常に画面外へ流れる。表示名の空白は行内で受ける。
  const codexFrontend = screen.includes("OpenAI Codex")
    || /^[ \t]*\S[^\r\n]*?[ \t]+(?:default|low|medium|high|xhigh|max|ultra)(?:[ \t]+[Ff]ast)?[ \t]+·[ \t]+\S[^\r\n]*\r?$/m.test(screen);
  return codexFrontend && new RegExp(CODEX_COMPOSER_LINE).test(screen);
}

// 0.155までは文章のfooter、0.157からは「enter select · esc back」のようなkey hint行になった。
// 足元の「⚠ N warnings · f2 to view」をF2で開いた警告の画面は、入力欄の場所に出て、鍵を自分で受ける
// （足元は「k keep & next · esc dismiss & close · ^o copy · ←/→ warning · ↓ scroll」、見出しは「Warnings · 1 of 3 · Startup」）。
// 開いている間に打った文は入力欄へ入らないので、応答の要るmodalと同じに数える。Aitermは閉じない（Escはその警告を消す）。
const CODEX_MODAL_FOOTER = /Press enter to confirm or esc to (?:cancel|go back)|enter to submit\s*\|\s*esc to cancel|(?<=^|\n)[ \t]*(?:[^\n]*· )?enter [a-z]+ · (?:[^\n]* · )?esc [a-z]+[ \t]*(?=\n|$)|(?<=^|\n)[ \t]*(?:[^\n]*· )?esc dismiss(?: & close)?(?: · [^\n]*)?[ \t]*(?=\n|$)/gi;
const CODEX_DIALOG_HEADING = /Would you like to run the following command\?|Allow the [^\n]+ MCP server to run tool|Hooks need review|Do you trust the contents of this directory|Trust this folder\?|Update available!|Approaching rate limits|(?<=^|\n)[ \t]*Warnings · \d+ of \d+(?= ·|[ \t]*(?:\n|$))/g;
const CODEX_MODAL_MARKER = new RegExp(`${CODEX_MODAL_FOOTER.source}|${CODEX_DIALOG_HEADING.source}`, "gi");

function currentCodexDialog(screen: string): string {
  const footers = [...screen.matchAll(CODEX_MODAL_FOOTER)];
  // 過去の完了footerより前の質問・選択番号を、現在のdialogへ持ち込まない。
  const previousFooter = footers.at(-2);
  const current = previousFooter ? screen.slice(previousFooter.index! + previousFooter[0].length) : screen;
  const heading = [...current.matchAll(CODEX_DIALOG_HEADING)].at(-1);
  return heading ? current.slice(heading.index) : current;
}

// Codexは道具を初めて使う時に補助process（code-mode-host）を立て、sessionの終わりまで残す。
// harnessの一部であって利用者の作業ではない。この下で動くprocessは作業として数える。
export function codexHelperProcess(command: string): boolean {
  const first = /^(?:"([^"]+)"|(\S+))/.exec(command);
  return path.posix.basename((first?.[1] ?? first?.[2] ?? "").replace(/\\/g, "/")).replace(/\.exe$/i, "") === "codex-code-mode-host";
}

// Codexは動いている間、入力欄の上へ「◦ Working (5s • esc to interrupt)」の行を出す。見出しの文は作業の内容で変わるが、
// 括弧の中（経過時間、「•」、「esc to interrupt」）の形は変わらない。動作中の印として数えるのは、この形だけにする。
// 会話欄（回答・依頼文）に「esc to interrupt」の語があるだけの席を動作中と読むと、止まっている席への送信が
// 差し込みになり、その回の完了が呼び出し側へ届かない（Codex 0.160.1の実物、2026-10-06）。
// Codexは動作中の行と回答の行が同じ印（•）で始まるので、行頭の印では見分けられない。
const CODEX_INTERRUPT_HINT_RE = /\((?:\d+\s*[hms]\s*)+•\s*esc to interrupt\)/i;
export function codexTuiBusy(screen: string): boolean {
  return CODEX_INTERRUPT_HINT_RE.test(screen);
}

export function codexPaneObservation(screen: string): HarnessPaneObservation {
  const failure = codexStartupFailure(screen);
  if (failure) return { state: "blocked", reason: failure };
  // psmuxはmodalを画面上部へ描き、下の空行もcaptureへ含める。空行を落としてから末尾を取る。
  const tail = screen.replace(/\s+$/, "").split("\n").slice(-24).join("\n");
  // 現在のmodal footerがある時だけ、折返しで上へ出た質問を画面全体から探す。
  const lastComposer = [...tail.matchAll(new RegExp(CODEX_COMPOSER_LINE, "g"))].at(-1)?.index ?? -1;
  const lastDialog = [...tail.matchAll(CODEX_MODAL_MARKER)].at(-1)?.index ?? -1;
  const modal = lastDialog > lastComposer;
  if (!modal) {
    if (codexTuiBusy(tail)) return { state: "busy", reason: "turn_running" };
    if (codexTuiReady(tail)) return { state: "idle", reason: "composer_ready" };
  }
  const current = modal ? currentCodexDialog(screen) : tail;
  if (/Would you like to run the following command\?/.test(current))
    return { state: "blocked", reason: "command_approval" };
  if (/Allow the .+ MCP server to run tool/.test(current))
    return { state: "blocked", reason: "mcp_approval" };
  if (/Hooks need review/.test(current)) return { state: "blocked", reason: "hooks_review" };
  if (codexRateLimitModelSwitchDialog(current)) return { state: "blocked", reason: "rate_limit_model_switch" };
  if (codexLaunchBlockingDialog(current)) return { state: "blocked", reason: "startup_dialog" };
  if (modal) return { state: "blocked", reason: "unknown_dialog" };
  return { state: "unknown", reason: "unrecognized_screen" };
}

/**
 * Codexの利用上限接近modal（0.155.1で確認、0.157で切替先modelとfooterが変わった）。
 * agent_approvalの対象ではないため、選択肢は公開しない。
 * 1はmodel切替、3は今後の表示抑止なので、Aitermが選んでよいのは一時keepの2だけである。
 */
export function codexRateLimitModelSwitchDialog(screen: string): { keepCurrentIndex: 2; selectedIndex: 1 | 2 | 3 | null } | null {
  const current = currentCodexDialog(screen);
  const footer = [...current.matchAll(CODEX_MODAL_FOOTER)].at(-1)?.index ?? -1;
  const composer = [...current.matchAll(new RegExp(CODEX_COMPOSER_LINE, "g"))].at(-1)?.index ?? -1;
  // footerが無いか、現在のcomposerがmodal footerより後なら、scrollbackの古いmodalである。
  if (footer < 0 || composer > footer) return null;
  // 切替先modelは版とアカウントで変わる（gpt-5.6-luna、gpt-6-luna）。質問と選択肢1が同じmodelを指すことだけ確かめる。
  const target = current.match(/(?:^|\n)\s*Switch to (\S+) for lower credit usage\?\s*(?:\n|$)/)?.[1];
  if (!target) return null;
  const switchLabel = `Switch to ${target.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`;
  if (!/(?:^|\n)\s*Approaching rate limits\s*(?:\n|$)/.test(current)
    || !new RegExp(`(?:^|\\n)[ \\t]*(?:›[ \\t]*)?1\\. ${switchLabel}(?:[ \\t]{2,}[^\\n]*)?[ \\t]*(?:\\n|$)`).test(current)
    || !/(?:^|\n)[ \t]*(?:›[ \t]*)?2\. Keep current model[ \t]*(?:\n|$)/.test(current)
    || !/(?:^|\n)[ \t]*(?:›[ \t]*)?3\. Keep current model \(never show again\)(?:[ \t]{2,}[^\n]*)?[ \t]*(?:\n|$)/.test(current)) return null;
  const selected = current.match(new RegExp(`(?:^|\\n)[ \\t]*›[ \\t]*([123])\\. (?:${switchLabel}|Keep current model(?: \\(never show again\\))?)(?:[ \\t]{2,}[^\\n]*)?[ \\t]*(?:\\n|$)`))?.[1];
  return { keepCurrentIndex: 2, selectedIndex: selected ? Number(selected) as 1 | 2 | 3 : null };
}

export function codexStartupFailure(screen: string): string | null {
  return /(?:^|\n)[ \t]*[›>]?[ \t]*Error loading config\.toml:/m.test(screen)
    ? "configuration_error" : null;
}

export interface CodexApprovalDialog {
  kind: "command_approval" | "mcp_approval";
  prompt: string;
  canonical: string;
  selected_index: number | null;
  choices: { decision: "approve_once" | "deny"; index: number; label: string }[];
}

export function codexApprovalDialog(screen: string): CodexApprovalDialog | null {
  const observation = codexPaneObservation(screen);
  if (observation.state !== "blocked" || !["command_approval", "mcp_approval"].includes(observation.reason)) return null;
  screen = currentCodexDialog(screen);
  const question = observation.reason === "command_approval"
    ? screen.lastIndexOf("Would you like to run the following command?")
    : [...screen.matchAll(/Allow the [^\n]+ MCP server to run tool[^\n]*\?/g)].at(-1)?.index ?? -1;
  const lines = screen.slice(question).split("\n");
  const choices: CodexApprovalDialog["choices"] = [];
  let selectedIndex: number | null = null;
  let firstChoice = lines.length;
  for (let index = 0; index < lines.length; index++) {
    const match = /^[ \t]*(›[ \t]*)?(\d+)\.[ \t]+(.+)$/.exec(lines[index]);
    if (!match) continue;
    firstChoice = Math.min(firstChoice, index);
    if (match[1]) selectedIndex = Number(match[2]);
    const label = match[3].trim().split(/\s{2,}/)[0];
    const decision = /^(?:Yes, proceed(?: \(y\))?|Allow)$/i.test(label) ? "approve_once"
      : /^(?:No, and tell Codex what to do differently(?: \(esc\))?|Cancel)$/i.test(label) ? "deny" : null;
    if (decision) choices.push({ decision, index: Number(match[2]), label });
  }
  if (new Set(choices.map(choice => choice.decision)).size !== choices.length)
    throw new AitermError("Duplicate one-time options in Codex approval", 2);
  return {
    kind: observation.reason as CodexApprovalDialog["kind"],
    prompt: lines.slice(0, firstChoice).join("\n").trim(),
    canonical: lines.map(line => line.replace(/^[ \t]*›[ \t]*/, "").trimEnd()).join("\n").trim(),
    selected_index: selectedIndex, choices,
  };
}

export function codexStartupAction(screen: string, trustProject: boolean): import("../agent-shared.js").StartupAction | null {
  if (codexPaneObservation(screen).state !== "blocked") return null;
  screen = currentCodexDialog(screen);
  let kind: string;
  let wanted: RegExp;
  if (screen.includes("Update available!") && screen.includes("Update now")) {
    kind = "update_deferred"; wanted = /^Not now\b/i;
  } else if (trustProject && screen.includes("Do you trust the contents of this directory")) {
    kind = "workspace_trusted"; wanted = /^Yes, continue\b/i;
  } else if (trustProject && screen.includes("Trust this folder?")) {
    // Codex 0.157 から、信頼の確認は「Folder access」画面になった。
    kind = "workspace_trusted"; wanted = /^Trust and continue\b/i;
  } else if (trustProject && screen.includes("Hooks need review")) {
    kind = "project_hooks_trusted"; wanted = /^Trust all\b/i;
  } else return null;
  const choices = [...screen.matchAll(/^[ \t]*(›[ \t]*)?(\d+)\.[ \t]+(.+)$/gm)];
  const selected = choices.filter(match => match[1]).at(-1);
  const target = choices.filter(match => wanted.test(match[3])).at(-1);
  if (!selected || !target) return null;
  const distance = Number(target[2]) - Number(selected[2]);
  return { kind, keys: [...Array(Math.abs(distance)).fill(distance > 0 ? "Down" : "Up"), "Enter"] };
}

// submit座礁観測のcomposer領域マーカー（ready判定と同じ記号を行頭基準で探す）。
export const CODEX_COMPOSER_MARKER_RE = /^\s*[›>](?!_)/;

// Codexの起動前modalダイアログ検知。表示中はheader/footerが描かれず codexTuiReady が
// 恒久falseになるため、ready gate失敗の原因究明用に画面から種別を特定する
// （実被弾 2026-08-25: update確認で初手prompt未送信のまま30秒timeout→40分停滞）。
// 文字列は実機captureの逐語。既知2種に一致しない「Press enter to continue」も
// 同型のmodalとして拾う（種別不明のまま握りつぶさない）。
export function codexLaunchBlockingDialog(screen: string): string | null {
  if (screen.includes("Update available!")
    && (/(^|\n)\s*›?\s*1\.\s+Update now\b/m.test(screen) || screen.includes("Press enter to continue")))
    return "update confirmation dialog";
  if (screen.includes("Do you trust the contents of this directory")) return "directory trust confirmation dialog";
  if (screen.includes("Trust this folder?")) return "folder trust confirmation dialog";
  // ログインが無い・期限が切れた時の最初の画面（Codex 0.160.0）。
  if (screen.includes("Sign in with ChatGPT") && screen.includes("Sign in with Device Code")) return "sign-in screen (login required)";
  if (screen.includes("Press enter to continue")) return "startup dialog (type unidentified)";
  return null;
}

export function codexModelChoice(screen: string, model: string, displayName: string | null = null): string | null {
  const choices: string[] = [];
  for (const line of screen.slice(screen.lastIndexOf("Select Model and Effort")).split("\n")) {
    const match = line.match(/^\s*(?:›\s*)?(\d+)\.\s+(.+?)\s*$/);
    if (!match) continue;
    // Native labels can contain spaces; descriptions and the current marker are not part of the label.
    const label = match[2].split(/\s{2,}/)[0].replace(/\s+\(current\)$/, "");
    if ([model, displayName].some(name => name !== null && label.toLowerCase() === name.toLowerCase())) choices.push(match[1]);
  }
  return choices.length === 1 ? choices[0] : null;
}

export function codexEffortChoice(screen: string, effort: string): string | null {
  const labels: Record<string, RegExp> = {
    low: /^Low\b/i,
    medium: /^Medium\b/i,
    high: /^High\b/i,
    xhigh: /^Extra high\b/i,
    max: /^Max\b/i,
    ultra: /^Ultra\b/i,
  };
  const wanted = labels[effort.toLowerCase()];
  if (!wanted) return null;
  for (const line of screen.slice(Math.max(0, screen.lastIndexOf("Select Reasoning Level"), screen.lastIndexOf("Advanced Reasoning"))).split("\n")) {
    const match = line.match(/^\s*(?:›\s*)?(\d+)\.\s+(.+?)\s{2,}/);
    if (match && wanted.test(match[2])) return match[1];
  }
  return null;
}

export function codexCurrentEffort(screen: string): string | null {
  const current = screen.slice(Math.max(0, screen.lastIndexOf("Select Reasoning Level"), screen.lastIndexOf("Advanced Reasoning"))).split("\n").filter(line => line.includes("(current)"));
  if (current.length !== 1) return null;
  return ["low", "medium", "high", "xhigh", "max", "ultra"].find(effort => codexEffortChoice(current[0], effort) !== null) ?? null;
}

export function codexModelChangeNotices(screen: string, model: string | null, effort: string | null): string[] {
  return screen.split("\n").map(line => line.trim()).filter(line => {
    const match = line.match(/^(?:[•◦]\s*)?Model changed to (\S+)(?: (none|minimal|low|medium|high|xhigh|max|ultra)\b)?/);
    return match !== null && (!model || match[1].toLowerCase() === model.toLowerCase()) && (!effort || match[2] === effort);
  });
}

export function codexMoreReasoningChoice(screen: string): string | null {
  for (const line of screen.split("\n")) {
    const match = line.match(/^\s*(?:›\s*)?(\d+)\.\s+More reasoning/);
    if (match) return match[1];
  }
  return null;
}

// 回収対象turnの最終assistantメッセージをroot rollout transcriptから抽出する。
// 回答の場所が記録にあれば、中身が空でも文字列を返す。場所が見つからない時（記録の形が変わった時を含む）はnull。
// Codexは回答を空で終えたturnも、textが空のfinal_answerをturn ID付きで残す（0.160.1の実記録 2026-10-06。
// task_completeのlast_agent_messageはnull）。
export function codexTranscriptText(
  meta: AgentMetadata,
  turnId: string | null,
  readTranscriptLines: (file: string, from?: number) => Iterable<string>,
  transcriptUnavailable: () => never,
  exactCompletion = false,
): string | null {
  if (!meta.codex_home || !meta.vendor_session_id) transcriptUnavailable();
  // 完了待ちが切り替わった後の会話で完了を見つけた時も、同じ会話から回答を読む（ADR 0105）。
  const transcript = codexRootTranscript(meta);
  if (!transcript) transcriptUnavailable();
  const floor = codexResumeCursor(meta, transcript);
  if (turnId !== null && turnId === codexResumeTurnId(meta, meta.vendor_session_id)) transcriptUnavailable();
  const lines = readTranscriptLines(transcript, floor);
  if (exactCompletion) {
    // 同じturnの本文だけを使う。完了event内の本文と、turn ID付きoutput_textの両形式を扱う。
    const matching = codexTurnAnswer();
    for (const line of lines) {
      let record: any;
      try { record = JSON.parse(line); } catch { continue; }
      const payload = record?.payload;
      matching.add(record, turnId);
      if (record?.type === "event_msg" && payload?.type === "task_complete" && payload.turn_id === turnId) {
        if (typeof payload.last_agent_message === "string") return payload.last_agent_message;
        const text = matching.text();
        if (text !== null) return text;
        transcriptUnavailable();
      }
    }
    transcriptUnavailable();
  }
  const matching = codexTurnAnswer();
  let finalAnswer: string | null = null;
  for (const line of lines) {
    if (!line.trim()) continue;
    let record: any;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    const payload = record?.payload;
    matching.add(record, turnId);
    if (
      record?.type === "event_msg" &&
      payload?.type === "agent_message" &&
      payload?.phase === "final_answer" &&
      typeof payload?.message === "string"
    ) {
      finalAnswer = payload.message;
    }
  }
  // turnの本文が記録にあれば、空でもそれが回答。agent_message（turn IDの無い旧形式）は別turnの物かもしれないので、
  // turnの本文が見つからず、かつ空でない時だけ使う。
  return matching.text() ?? (finalAnswer?.trim() ? finalAnswer : null);
}

// turnのassistant本文を集める。Codexは作業途中の報告をphase=commentary、回答をphase=final_answerで残すので、
// final_answerがあるturnは途中の報告を回答に含めない。phaseの無い旧形式はturnの本文を全部つなぐ。
function codexTurnAnswer() {
  const all: string[] = [];
  const finals: string[] = [];
  return {
    add(record: any, turnId: string | null): void {
      const payload = record?.payload;
      if (record?.type !== "response_item" || payload?.type !== "message" || payload?.role !== "assistant"
        || payload?.internal_chat_message_metadata_passthrough?.turn_id !== turnId || !Array.isArray(payload?.content)) return;
      for (const item of payload.content) {
        if (item?.type !== "output_text" || typeof item.text !== "string") continue;
        all.push(item.text);
        if (payload.phase === "final_answer") finals.push(item.text);
      }
    },
    // turnのassistant本文が1つも無ければnull（回答の場所が見つからない）。
    text(): string | null {
      if (all.length === 0) return null;
      return (finals.length > 0 ? finals : all).join("\n");
    },
  };
}

/** The time in a UUIDv7, in ms: Codex names its threads and turns with them. null = another form. */
function uuidV7Ms(id: unknown): number | null {
  return typeof id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-7/i.test(id) ? Number.parseInt(id.replace("-", "").slice(0, 12), 16) : null;
}

/**
 * The thread's turns that ended with an answer. A turn's number is the time in its ID: a revert moves the thread to another
 * rollout file, where byte offsets start again. Turns older than the thread itself came with a fork.
 */
export function codexCompletedTurns(meta: AgentMetadata): ConversationTurns | null {
  const transcript = codexRootTranscript(meta);
  const conversationId = transcript && codexRolloutSessionId(meta, transcript);
  return conversationId ? { conversationId, turns: codexTurns(transcript!, uuidV7Ms(conversationId) ?? 0) } : null;
}

function* codexTurns(transcript: string, threadMs: number): Generator<CompletedTurn> {
  let asked: string[] = [], answer = codexTurnAnswer(), turnId: string | null = null;
  for (const record of fileRecords(transcript)) {
    const payload = record.payload;
    if (record.type === "event_msg" && payload?.type === "task_started") { asked = []; answer = codexTurnAnswer(); turnId = payload.turn_id ?? null; }
    else if (record.type === "event_msg" && payload?.type === "item_completed" && payload.item?.type === "UserMessage" && Array.isArray(payload.item.content))
      asked.push(payload.item.content.flatMap((part: any) => part?.type === "text" && typeof part.text === "string" ? [part.text] : []).join("\n"));
    else if (record.type === "event_msg" && payload?.type === "task_complete" && payload.turn_id === turnId) {
      const turnNumber = uuidV7Ms(turnId), user = asked.filter(Boolean).join("\n\n");
      const assistant = typeof payload.last_agent_message === "string" ? payload.last_agent_message : answer.text() ?? "";
      if (turnNumber !== null && turnNumber >= threadMs && user && assistant.trim() && !codexTurnError(record))
        yield { turnNumber, user, assistant, ...(typeof record.timestamp === "string" ? { completedAt: record.timestamp } : {}) };
    } else answer.add(record, turnId);
  }
}

export function createCodexAgentMetadata(
  name: string,
  cwd: string | null,
  initialPrompt: InitialPromptState,
  overrides: { model?: string | null; effort?: string | null } = {},
  writeScope?: string,
  lineageContext?: AgentLineageContext,
): AgentMetadata {
  const launchId = randomBytes(16).toString("hex");
  const eventFile = agentEventPath(name, launchId);
  createEmpty0600(eventFile);
  const codexHome = realCodexHome();
  const meta: AgentMetadata = {
    kind: "codex",
    aiterm_session: name,
    launch_id: launchId,
    event_file: eventFile,
    created_at: new Date().toISOString(),
    cwd,
    ...(writeScope === undefined ? {} : { write_scope: writeScope }),
    vendor_session_id: null,
    initial_prompt: initialPrompt,
    hook_route: "shared_codex_home",
    completion_route: "codex_transcript",
    ...(lineageContext ? agentLineageFields(lineageContext) : {}),
    node_platform: process.platform,
    codex_home: codexHome,
  };
  writeAgentMetadata(meta);
  return meta;
}

const CODEX_MODELS_TIMEOUT_MS = 30_000;
const CODEX_MODELS_PAGE_LIMIT = 100;
// model/listを無限に辿らない上限。1ページ100件で十分に余る。
const CODEX_MODELS_MAX_PAGES = 20;

/**
 * Codexのmodel候補。公式App Serverの `model/list` を読む（https://learn.chatgpt.com/docs/app-server#list-models-modellist）。
 * 親配送と同じ接続（aiterm-steer-deliveryのwithCodexReceiver）で、threadもturnも作らない。
 * `codex debug models` も同じ内容を返すが、debug用の命令なので使わない。
 */
export async function codexModelChoices(bin: string, includeHidden: boolean, codexHome = steer.realCodexHome(), env = process.env): Promise<AgentModelCatalog> {
  const parent = { thread_id: "00000000-0000-4000-8000-000000000000", codex_home: path.resolve(codexHome) };
  let pages: any[];
  try {
    pages = await steer.withCodexReceiver(AITERM_PROFILE, parent, async (request) => {
      const collected: any[] = [];
      let cursor: string | null = null;
      for (let page = 0; page < CODEX_MODELS_MAX_PAGES; page++) {
        const result = await request("model/list", { cursor, limit: CODEX_MODELS_PAGE_LIMIT, includeHidden });
        collected.push(result);
        if (result?.nextCursor === null || result?.nextCursor === undefined) return collected;
        if (typeof result.nextCursor !== "string" || result.nextCursor === cursor) throw catalogInvalid("Codex", "Invalid next page in model/list");
        cursor = result.nextCursor;
      }
      throw catalogInvalid("Codex", `model/list exceeded ${CODEX_MODELS_MAX_PAGES} pages`);
    }, { executable: bin, timeout_ms: CODEX_MODELS_TIMEOUT_MS, env });
  } catch (error) {
    if (error instanceof AitermError) throw error;
    throw catalogUnavailable("Codex", error instanceof Error ? error.message : String(error));
  }
  return codexCatalogFromPages(pages);
}

/** CodexのTUIの `/fast` と同じ見方: modelの速度の段（serviceTiers）に、名前が Fast の段がある。 */
function codexModelHasFastTier(model: any): boolean {
  return Array.isArray(model?.serviceTiers)
    && model.serviceTiers.some((tier: any) => typeof tier?.name === "string" && tier.name.toLowerCase() === "fast");
}

/** `model/list` の応答（全ページ）からmodel候補を作る。 */
export function codexCatalogFromPages(pages: any[]): AgentModelCatalog {
  let defaultModel: string | null = null;
  const models: AgentModelChoice[] = pages.flatMap((page) => {
    if (!Array.isArray(page?.data)) throw catalogInvalid("Codex", "The model/list response has no data");
    return page.data.map((model: any) => {
      if (typeof model?.id !== "string") throw catalogInvalid("Codex", "There is a model without an id");
      if (!Array.isArray(model.supportedReasoningEfforts)) throw catalogInvalid("Codex", `${model.id} has no supportedReasoningEfforts`);
      const efforts = model.supportedReasoningEfforts.map((level: any) => {
        if (typeof level?.reasoningEffort !== "string") throw catalogInvalid("Codex", `Cannot read the reasoning effort of ${model.id}`);
        return level.reasoningEffort;
      });
      if (model.isDefault === true) defaultModel = model.id;
      return {
        id: model.id,
        display_name: typeof model.displayName === "string" ? model.displayName : null,
        efforts,
        default_effort: typeof model.defaultReasoningEffort === "string" ? model.defaultReasoningEffort : null,
        hidden: model.hidden === true,
        fast: codexModelHasFastTier(model),
      };
    });
  });
  return checkedCatalog("Codex", {
    source: "codex app-server model/list",
    harness_version: null,
    default_model: defaultModel,
    adapter_efforts: {},
    models,
    fast_ids: Object.fromEntries(models.filter((model) => model.fast).map((model) => [model.id, model.id])),
  });
}


export function codexAuthPlan(): AgentAuthPlan { return { args: ["login", "--device-auth"], env: [] }; }

const CODEX_AUTH_CHECK_TIMEOUT_MS = 15_000;

/**
 * `codex login status`は`auth.json`があるかだけを見る。ログインの期限が切れた後（refresh tokenの失効）も「Logged in」と答える
 * （2026-10-05、Codex 0.160.0、ログインから30日後）。使えるログインかは、公式App Serverに聞く。
 * `getAuthStatus`（`refreshToken:false`）は、Codex自身が要ると判断した時だけtokenを取り直す。取り直しが恒久的に失敗していると、
 * 続く`account/read`が`account: null`を返す。Aitermは資格情報を読まず、生きているログインへ余計な取り直しもかけない。
 */
export async function codexAuthStatus(bin: string, cwd: string, env = process.env): Promise<AgentAuthStatus> {
  const result = await runAgentControlCommand(bin, ["login", "status"],
    { kind: "codex", cwd, env, timeout: 5000, maxBuffer: 64 * 1024 });
  const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  if (!result.error && /Not logged in/i.test(output)) return { status: "unauthenticated", message: null };
  if (result.error || result.status !== 0 || !/Logged in/i.test(output)) return { status: "failed", message: "Cannot confirm Codex CLI's official authentication status." };
  const parent = { thread_id: "00000000-0000-4000-8000-000000000000", codex_home: path.resolve(env.CODEX_HOME || steer.realCodexHome()) };
  let read: any;
  try {
    read = await steer.withCodexReceiver(AITERM_PROFILE, parent, async (request) => {
      await request("getAuthStatus", { includeToken: false, refreshToken: false });
      return await request("account/read", { refreshToken: false });
    }, { executable: bin, timeout_ms: CODEX_AUTH_CHECK_TIMEOUT_MS, env });
  } catch (error) {
    // App Serverがこの問い合わせを知らない旧版は、今までどおり公式statusの答えに従う（期限切れは見抜けない）。
    if (error instanceof steer.CodexDeliveryError && error.delivery_code === "CODEX_RECEIVER_REJECTED") return { status: "authenticated", message: null };
    return { status: "failed", message: "Cannot confirm with the official App Server whether the Codex login is usable." };
  }
  if (read?.requiresOpenaiAuth === false || (read?.account !== null && typeof read?.account === "object")) return { status: "authenticated", message: null };
  if (read?.account === null) {
    return { status: "unauthenticated", message: "The Codex login has expired. Log in again with agent_auth start." };
  }
  return { status: "failed", message: "Unrecognized format of the authentication status returned by the official Codex App Server." };
}

export function codexAuthPane(screen: string): AgentAuthPane {
  return { url: authUrl(screen, ["auth.openai.com", "auth0.openai.com", "login.openai.com"]),
    user_code: authUserCode(screen), input_required: false, message: null };
}

// ---- ファスト（速度の段）。CodexのTUIの `/fast` は入り切りの交互で、切り替えた後に「Service tier set to …」を1行出す。
// 足元にも /status にも今の段は出ない（0.162.1）。

/** 画面にある「Service tier set to …」の行を、上から順に。priority は fast、default は通常の速度。 */
export function codexServiceTierNotices(screen: string): ("fast" | "standard")[] {
  return screen.split("\n").flatMap((line): ("fast" | "standard")[] => {
    const match = line.match(/^\s*[•◦]?\s*Service tier (?:set to (\S+)|cleared)\s*$/);
    if (!match) return [];
    return [match[1] === "priority" || match[1] === "fast" ? "fast" : "standard"];
  });
}

/**
 * 足元のmodelの表示（「GPT-5.6-Sol xhigh fast · ~/proj」）に fast と出ているか。出ていればtrue。
 * 出ていない時はnull: 通常の速度か、足元に段を出さない構成（独自のprovider等）かを、画面からは区別できない。
 */
export function codexFooterShowsFast(screen: string): true | null {
  return screen.split("\n").slice(-6).some((line) =>
    /^\s*\S+\s+(?:default|none|minimal|low|medium|high|xhigh|max|ultra)\s+[Ff]ast\s+·\s/.test(line)) ? true : null;
}

/** 入力欄へ `/fast` と打った時に、命令の候補として `/fast` が出ているか（出ていない時にEnterを押すと、文として送られる）。 */
export function codexFastCommandOffered(screen: string): boolean {
  return screen.split("\n").slice(-14).some((line) => /^\s*›?\s*\/fast\s{2,}\S/.test(line));
}

/** Codexが、席の中の切り替えのたびに利用者のconfig.tomlへ保存する、最上位の項目。 */
export type CodexDefaultKey = "service_tier" | "model" | "model_reasoning_effort";

/**
 * 利用者のconfig.tomlの最上位の項目を、公式の口（App Serverの config/batchWrite）で元の値へ戻す。
 * `/fast` は service_tier を、`/model` の選択は model と model_reasoning_effort を、利用者の既定として保存する。
 * 戻しても、切り替えた席の中の値は保たれる（0.162.1で確かめた）。
 */
export async function restoreCodexDefaults(bin: string, codexHome: string, before: Partial<Record<CodexDefaultKey, CodexConfigPin>>): Promise<void> {
  // 読めない書き方の値（表や複数行）は、元の値が分からないので触らない。
  const edits = Object.entries(before).filter(([, pin]) => pin && !(pin.present && pin.value === null))
    .map(([keyPath, pin]) => ({ keyPath, value: (pin as CodexConfigPin).present ? (pin as CodexConfigPin).value : null, mergeStrategy: "replace" }));
  if (edits.length === 0) return;
  const parent = { thread_id: "00000000-0000-4000-8000-000000000000", codex_home: path.resolve(codexHome) };
  await steer.withCodexReceiver(AITERM_PROFILE, parent, async (request) => {
    await request("config/batchWrite", { edits });
  }, { executable: bin, timeout_ms: CODEX_MODELS_TIMEOUT_MS });
}

/** 公式の口で戻せなかった時のための戻し。config.tomlの最上位の、その項目の1行だけを、元の値へ直す。 */
export function restoreCodexDefaultInFile(configPath: string, key: CodexDefaultKey, before: CodexConfigPin): void {
  if (before.present && before.value === null) return;
  let body: string;
  try { body = fs.readFileSync(configPath, "utf8"); } catch { return; }
  const eol = body.includes("\r\n") ? "\r\n" : "\n";
  const rows = body.split(/\r?\n/);
  let firstTable = rows.findIndex((row) => /^\s*\[/.test(row));
  if (firstTable === -1) firstTable = rows.length;
  const line = rows.slice(0, firstTable).findIndex((row) => new RegExp(`^\\s*${key}\\s*=`).test(row));
  const wanted = before.present ? `${key} = ${JSON.stringify(before.value)}` : null;
  if (line === -1 && wanted === null) return;
  if (line !== -1 && wanted !== null && rows[line].trim() === wanted) return;
  if (line === -1) rows.splice(firstTable, 0, wanted as string);
  else if (wanted === null) rows.splice(line, 1);
  else rows[line] = wanted;
  const temp = `${configPath}.aiterm-restore-${process.pid}`;
  fs.writeFileSync(temp, rows.join(eol), { mode: fs.statSync(configPath).mode & 0o777 });
  try {
    fs.renameSync(temp, configPath);
  } catch (error) {
    // Windowsでは、ほかのprocessがfileを開いている間、置き換えに失敗する事がある。途中のfileを残さず、呼び手に次の回で試させる。
    try { fs.unlinkSync(temp); } catch { /* 残っても中身は前の値 */ }
    throw error;
  }
}

// The ordinary interactive cancel gesture; not a process termination signal.
export const CODEX_INTERRUPT_KEY = "Escape" as const;


export const codexResumeProofSchema = z.object({ schema: z.literal("aiterm.codex-resume-proof.v1"),
  launch_id: z.string().regex(/^[a-f0-9]{32}$/), session_id: z.string().uuid(),
  file: z.string().refine(value => path.isAbsolute(value)), device: z.string().regex(/^\d+$/), inode: z.string().regex(/^\d+$/),
  cursor: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  prefix_bytes: z.number().int().positive().max(1024 * 1024), prefix_sha256: z.string().regex(/^[a-f0-9]{64}$/),
  last_turn_id: z.string().min(1).max(256),
}).strict();
export type CodexResumeProof = z.infer<typeof codexResumeProofSchema>;
const codexResumeProofPath = (meta: AgentMetadata) => agentMetadataPath(meta.aiterm_session, meta.launch_id).replace(/\.agent\.json$/, ".codex-resume.json");
const resumeProofUnavailable = () => new AitermError("AGENT_RESUME_UNCONFIRMED: Cannot confirm Codex's original conversation record.", 2);
/** A resumed launch inherits a proven native root, never the old launch marker. */
function codexResumedProof(meta: AgentMetadata): CodexResumeProof | null {
  if (meta.resumed_from === undefined) return null;
  try {
    if (!/^[a-f0-9]{32}$/.test(meta.resumed_from) || meta.resumed_from === meta.launch_id) throw resumeProofUnavailable();
    const file = agentMetadataPath(meta.aiterm_session, meta.resumed_from), stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > 4 * 1024 * 1024) throw resumeProofUnavailable();
    const previous: AgentMetadata = JSON.parse(fs.readFileSync(file, "utf8"));
    if (previous.kind !== "codex" || previous.aiterm_session !== meta.aiterm_session || previous.launch_id !== meta.resumed_from
      || previous.codex_home !== meta.codex_home || previous.hook_route !== meta.hook_route
      || ["agent_role", "parent_session_id", "delegation_depth", "lineage", "delegation_allowed"].some(key =>
        (previous as any)[key] !== (meta as any)[key])) throw resumeProofUnavailable();
    const life = readAgentLifecycle(previous), origin = life ? null : confirmedAgentResumeRecoveryOrigin(previous);
    const source = life?.state === "hibernated" ? life : origin;
    const recipe = readAgentResumeRecipe(previous), proof = readCodexResumeProof(previous);
    if (!source || !recipe || recipe.kind !== "codex" || recipe.vendor_session_id !== previous.vendor_session_id
      || recipe.configuration_root !== meta.codex_home || source.recipe_digest !== agentResumeRecipeDigest(recipe)
      || source.resume_proof_digest !== codexResumeProofDigest(proof)) throw resumeProofUnavailable();
    return proof;
  } catch { throw resumeProofUnavailable(); }
}

/** Byte floor for this launch on its inherited history; a new /new root starts at zero. */
export function codexResumeCursor(meta: AgentMetadata, transcript: string): number {
  const origin = codexResumedProof(meta);
  return origin?.file === transcript ? origin.cursor : 0;
}
export function codexResumeTurnId(meta: AgentMetadata, sessionId: string | null): string | null {
  const origin = codexResumedProof(meta);
  return origin?.session_id === sessionId ? origin.last_turn_id : null;
}
export function codexResumeProofDigest(proof: CodexResumeProof): string {
  return createHash("sha256").update(JSON.stringify(codexResumeProofSchema.parse(proof))).digest("hex");
}
export function readCodexResumeProof(meta: AgentMetadata): CodexResumeProof {
  try {
    const item = fs.lstatSync(codexResumeProofPath(meta));
    if (!item.isFile() || item.size > 4 * 1024 * 1024) throw resumeProofUnavailable();
    const proof = codexResumeProofSchema.parse(JSON.parse(fs.readFileSync(codexResumeProofPath(meta), "utf8")));
    const relative = path.relative(path.join(meta.codex_home!, "sessions"), proof.file), stat = fs.lstatSync(proof.file, { bigint: true });
    if (meta.kind !== "codex" || proof.launch_id !== meta.launch_id || proof.session_id !== meta.vendor_session_id
      || !stat.isFile() || path.isAbsolute(relative) || relative.startsWith("..") || stat.dev.toString() !== proof.device || stat.ino.toString() !== proof.inode
      || stat.size < BigInt(proof.cursor) || stat.size < BigInt(proof.prefix_bytes)
      || createHash("sha256").update(readFileRange(proof.file, 0, proof.prefix_bytes)).digest("hex") !== proof.prefix_sha256)
      throw resumeProofUnavailable();
    return proof;
  } catch { throw resumeProofUnavailable(); }
}
/** True when this launch resumed a conversation whose root record is readable and has no turn boundary since. */
export function codexUntouchedSinceResume(meta: AgentMetadata): boolean {
  const value = codexNativeRootRecord(meta, false);
  return !!value && value.session_id === meta.vendor_session_id && !value.boundary && !!value.inherited_last_turn_id;
}

/** Write the proof from one root observation; a root that changed since is refused. */
function pinCodexRoot(meta: AgentMetadata, value: NonNullable<ReturnType<typeof codexNativeRootRecord>>, turn: string): CodexResumeProof {
  if (value.session_id !== meta.vendor_session_id || value.end < 1
    || readFileRange(value.path, value.end - 1, value.end).toString() !== "\n") throw resumeProofUnavailable();
  const before = fs.statSync(value.path, { bigint: true }), bytes = Math.min(value.end, 1024 * 1024);
  if (Number(before.dev) !== value.file.device || Number(before.ino) !== value.file.inode || before.size !== BigInt(value.end)) throw resumeProofUnavailable();
  const digest = createHash("sha256").update(readFileRange(value.path, 0, bytes)).digest("hex"), after = fs.statSync(value.path, { bigint: true });
  if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs) throw resumeProofUnavailable();
  const proof = codexResumeProofSchema.parse({ schema: "aiterm.codex-resume-proof.v1", launch_id: meta.launch_id,
    session_id: value.session_id, file: value.path, device: before.dev.toString(), inode: before.ino.toString(), cursor: value.end,
    prefix_bytes: bytes, prefix_sha256: digest, last_turn_id: turn });
  writeJson0600(codexResumeProofPath(meta), proof);
  return readCodexResumeProof(meta);
}

/**
 * Pin a unique, completed native root before stopping; a cached vendor ID alone is insufficient.
 * A resumed launch without a turn of its own keeps the inherited completed turn.
 */
export function captureCodexResumeProof(meta: AgentMetadata): CodexResumeProof {
  try {
    const value = codexNativeRootRecord(meta, false);
    const turn = !value?.boundary ? value?.inherited_last_turn_id
      : value.boundary.type === "task_complete" ? value.boundary.turn_id : null;
    if (!value || !turn) throw resumeProofUnavailable();
    return pinCodexRoot(meta, value, turn);
  } catch { throw resumeProofUnavailable(); }
}

/** Freeze the inherited root at cold recovery; it does not assert task completion. */
export function captureCodexRecoveryProof(meta: AgentMetadata): CodexResumeProof {
  try {
    const value = codexNativeRootRecord(meta, false);
    const turn = value?.boundary?.turn_id ?? value?.inherited_last_turn_id;
    if (!value || !turn) throw resumeProofUnavailable();
    return pinCodexRoot(meta, value, turn);
  } catch { throw resumeProofUnavailable(); }
}
