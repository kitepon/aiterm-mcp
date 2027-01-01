// harness中立の共有プリミティブ。core と harnesses/ の両方が依存する最下層で、
// tmux-runtime / errors 以外の内部moduleへ依存しない（依存方向: core → harnesses → agent-shared）。
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { randomBytes } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { AitermError, NativeIdentityError } from "./errors.js";

/** 既存launcher／stateとの互換に残す内部profile名。新規公開APIの選択軸は AgentHarness。 */
export type AgentKind = "claude" | "codex" | "grok" | "cursor" | "antigravity" | "opencode";
export type AgentSeatRole = "delegated" | "resident";
export type AgentHarness = "claude-code" | "claude-machine" | "codex-cli" | "codex-machine" | "grok-cli" | "grok-machine" | "cursor-cli" | "cursor-machine" | "antigravity-cli" | "antigravity-machine" | "opencode-machine";
export type InitialPromptState = "none" | "not_sent" | "sent" | "pending" | "done" | "failed";

export interface HarnessPaneObservation {
  state: "busy" | "idle" | "blocked" | "unknown";
  reason: string;
  // blockedの原因が画面に書かれている時だけ、その本文（例: 利用者のhookが返した拒否の文言）。
  detail?: string;
}

export interface InitialPromptDelivery {
  status: "not_requested" | "not_sent" | "submitted_unconfirmed" | "started";
  reason: string;
  turn_started: boolean | null;
}

export interface StartupAction {
  kind: string;
  keys: string[];
  // 最後のEnterの前に、選択中の行がこれに合うことを画面で確かめる。合わなければEnterを送らない。
  // Claude Codeの確認画面は既定が「No, exit」なので、Downを取り落としたままEnterを押すとCLIが終了する。
  selected?: RegExp;
}

export interface AgentStartupResult {
  status: "ready" | "not_checked" | "blocked" | "pending";
  reason: string;
}

/** 子へ送る直前の相関情報。MCP親への配送方法は含めない。 */
export interface AgentTurnBoundary {
  session_id: string;
  launch_id: string;
  vendor: AgentKind;
  harness: AgentHarness;
  event_cursor: number;
  operation_id: string | null;
  input_id?: string;
}

export type BeforeAgentSend = (boundary: AgentTurnBoundary) => Promise<void>;

export interface AgentForkOf {
  session_id: string; vendor_session_id: string; fork_id?: string;
  // Every write inside this folder is refused for the whole CLI process tree (ADR 0140).
  write_ban: { path: string; method: "landlock" | "seatbelt" | "restricted-token" };
  // Codex only: whitespace-free head of the first input; binds the forked rollout (it carries no launch marker).
  first_input?: string;
}

export interface AgentMetadata {
  kind: AgentKind;
  aiterm_session: string;
  launch_id: string;
  event_file: string;
  created_at: string;
  cwd: string | null;
  // launcher の能力宣言。省略時は能力制限なし。
  write_scope?: string;
  // ACP machine seats only (antigravity-machine, cursor-machine, grok-machine).
  auto_approve?: true;
  // Read-only fork of another seat (ADR 0140). Present only on fork seats; argv and env derive from it.
  fork_of?: AgentForkOf;
  vendor_session_id: string | null;
  resumed_from?: string;
  initial_prompt: InitialPromptState;
  initial_prompt_delivery?: InitialPromptDelivery;
  initial_prompt_cursor?: number | null;
  agent_executable?: string;
  windows_launch_exit_tracked?: true;
  // Private guarded-launch provenance. Missing on legacy launches; never
  // infer it from a same-name native observation or a later PID snapshot.
  execution_native?: { schema: "aiterm.execution-native.v1"; native_id: string;
    server: { pid: number; started_identity: string } };
  launch_operation_id?: string | null;
  launch_request_digest?: string | null;
  hook_route: "shared_claude_settings" | "shared_codex_home" | "shared_grok_home" | "shared_cursor_home" | "shared_antigravity_home" | "opencode_acp_stream";
  completion_route?: "codex_transcript" | "grok_transcript" | "cursor_transcript";
  agent_role?: "subagent";
  /** Launch intent: absent/"delegated" keeps standalone subagent reporting text; "resident" (host-root/depth 1 only) defers reporting rules to the caller. */
  seat_role?: AgentSeatRole;
  parent_session_id?: string;
  delegation_depth?: number;
  lineage?: string;
  delegation_allowed?: true;
  node_platform: NodeJS.Platform;
  codex_home?: string;
  claude_settings?: string;
  // a471 (ruling 14): the seat is of the claude-machine harness (claude -p stream-json under claude-machine-host). Absent = the claude TUI harness.
  claude_harness?: "claude-machine";
  // cm-aiterm-elegg: the seat is of the codex-machine harness (codex app-server under codex-machine-host). Absent = the codex TUI harness.
  codex_harness?: "codex-machine";
  // ACP v1 machine seat for Cursor (`cursor-agent acp` under acp-machine-host). Absent = the cursor TUI harness.
  cursor_harness?: "cursor-machine";
  // ACP v1 machine seat for Grok (`grok agent stdio` under acp-machine-host). Absent = the grok TUI harness.
  grok_harness?: "grok-machine";
  // ACP v1 machine seat for Antigravity (`agy acp` under acp-machine-host). Absent = the antigravity TUI harness.
  antigravity_harness?: "antigravity-machine";
  // opencode seats (kind "opencode" is always opencode-machine). allowed_providers absent = OpenCode's own configuration decides.
  opencode_providers?: string[];
  opencode_env_vars?: string[];
  opencode_caller_prompt_file?: string;
  opencode_caller_mcp_file?: string;
  // Caller launch instructions / MCP servers kept in Aiterm's own state (remote-terminal.md R7), never in the project or home config.
  claude_caller_prompt_file?: string;
  claude_caller_mcp_file?: string;
  // Codex: the same two kept in Aiterm state; argv is built from them at every start and resume.
  codex_caller_prompt_file?: string;
  codex_caller_mcp_file?: string;
  // Grok: the prompt text (appended to --rules) and the per-seat agent definition (--agent) carrying mcpServers.
  grok_caller_prompt_file?: string;
  grok_caller_mcp_file?: string;
  // Cursor: the prompt text (joins the first-prompt block) and the per-seat plugin folder (--plugin-dir).
  cursor_caller_prompt_file?: string;
  cursor_caller_mcp_dir?: string;
  // Antigravity: the prompt text (prefixes the first prompt) and the per-seat folder (--add-dir) holding .agents/mcp_config.json.
  antigravity_caller_mcp_dir?: string;
  // Caller servers this launch dropped (the seat's own config defines the name) or replaced (`replace: true`).
  caller_mcp?: { dropped: string[]; replaced: string[] };
  claude_home?: string;
  result_file?: string;
  grok_home?: string;
  grok_auth_path?: string | null;
  cursor_home?: string;
  antigravity_home?: string;
  // 席のファストの状態（ADR 0114）。Aitermが起こした時・切り替えを確かめた時にだけ書く。無いのは、この項目より前の版が起こした席。
  fast?: boolean;
  // 起動・agent_configureで渡したmodel ID（fast版へ替える前の元のID）。省略して起こした席はnull。fastの対応を一覧で確かめるのに使う。
  model?: string | null;
  // 起動準備が完了した時点のprocess（pid:開始時刻）。pty_observeはこれ以外を起動後のprocessとして数える。
  startup_processes?: string[];
  // 上のprocessの親（pid:開始時刻）とargvのdigest。harnessが同じ親の下に同じargvで立て直したprocessを、控えの物として扱うために使う。
  startup_process_shapes?: StartupProcessShape[];
}

export interface StartupProcessShape {
  identity: string;
  parent: string | null;
  argv_digest: string;
}

export const sleep = (ms: number) => new Promise<void>((res) => setTimeout(res, ms));

import { currentUid, usableLegacyRoot, defaultStateRoots, durableHomeStateBase, runtimeStateBase, stateBasePinned } from "./state-root.js";
import { migrateStateRoot } from "./state-migration.js";
export { currentUid, runtimeStateBase };

export function safeStatSize(p: string): number {
  try {
    return fs.statSync(p).size;
  } catch {
    return 0;
  }
}

/**
 * 記録の末尾から、行を新しい順に返す。書いている途中の行（改行で終わっていない末尾）がある時はnullを返す。
 * 読む範囲の先頭で切れた行は捨てる。
 */
export function readTailLinesNewestFirst(file: string, maxBytes: number): string[] | null {
  const size = safeStatSize(file);
  if (size === 0) return [];
  const from = Math.max(0, size - maxBytes);
  const text = readFileRange(file, from, size).toString("utf8");
  if (!text.endsWith("\n")) return null;
  const lines = text.split("\n");
  if (from > 0) lines.shift();
  return lines.filter(line => line.trim() !== "").reverse();
}

/**
 * 記録を末尾から先頭へさかのぼり、行を新しい順に`visit`へ渡す。`visit`がundefined以外を返したら、そこで止めてその値を返す。
 * 先頭まで読んで何も返らなければundefined。書いている途中の行（改行で終わっていない末尾）がある時と、読めなかった時はnull。
 * 1回に読むのは`chunkBytes`ずつ。行が読む範囲に収まらない時は、収まるまで範囲を広げる（行の途中では切らない）。
 * `visit`の2つめは、その行の頭のbyte位置。
 */
export function scanLinesNewestFirst<T>(file: string, visit: (line: string, offset: number) => T | undefined, chunkBytes: number): T | undefined | null {
  let end = safeStatSize(file);
  for (let tail = true; end > 0; tail = false) {
    let span = chunkBytes;
    let start = Math.max(0, end - span);
    let chunk = readFileRange(file, start, end);
    // 範囲の先頭で切れた行は、次の回で読む。改行が範囲の最後の1つだけなら、その行は範囲に収まっていない。
    let cut = start === 0 ? 0 : chunk.indexOf(0x0a) + 1;
    while (chunk.length === end - start && start > 0 && (cut === 0 || cut === chunk.length)) {
      span *= 2;
      start = Math.max(0, end - span);
      chunk = readFileRange(file, start, end);
      cut = start === 0 ? 0 : chunk.indexOf(0x0a) + 1;
    }
    if (chunk.length !== end - start) return null;
    if (tail && chunk[chunk.length - 1] !== 0x0a) return null;
    const body = chunk.subarray(cut);
    for (let stop = body.length; stop > 0;) {
      if (body[stop - 1] === 0x0a) stop -= 1;
      const begin = stop === 0 ? 0 : body.lastIndexOf(0x0a, stop - 1) + 1;
      const line = body.subarray(begin, stop).toString("utf8");
      if (line.trim() !== "") {
        const found = visit(line, start + cut + begin);
        if (found !== undefined) return found;
      }
      stop = begin;
    }
    end = start + cut;
  }
  return undefined;
}

export function readFileRange(p: string, from: number, to: number): Buffer {
  const len = Math.max(0, to - from);
  if (len === 0) return Buffer.alloc(0);
  let fd: number | undefined;
  try {
    fd = fs.openSync(p, "r");
    const buf = Buffer.alloc(len);
    const n = fs.readSync(fd, buf, 0, len, from);
    return n === len ? buf : buf.subarray(0, Math.max(0, n));
  } catch {
    return Buffer.alloc(0);
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        /* noop */
      }
    }
  }
}

/** How much of a record file is read at once: a turn has no size limit, and one string stops at about 512 MiB. */
export const LINE_CHUNK_BYTES = 4 * 1024 * 1024;

/** Reads a record file one chunk at a time and hands back its whole lines. Bytes, not text, are carried over a chunk edge. */
export class LineFollower {
  private carry: Buffer = Buffer.alloc(0);
  private dropFirst: boolean;
  constructor(private readonly file: string, public offset: number, dropPartialFirst = true) {
    // 読み始めが行の途中なら、最初の切れ端は読まない。
    this.dropFirst = dropPartialFirst && offset > 0 && readFileRange(file, offset - 1, offset).toString("utf8") !== "\n";
  }
  /** 読める所まで読んで、そろった行を返す。fileが短くなった時はnull。 */
  read(): string[] | null {
    const size = safeStatSize(this.file);
    if (size < this.offset) return null;
    if (size === this.offset) return [];
    return this.push(readFileRange(this.file, this.offset, Math.min(size, this.offset + LINE_CHUNK_BYTES)));
  }
  /** The lines the next bytes of the file complete. */
  push(chunk: Buffer): string[] {
    this.offset += chunk.length;
    const joined = this.carry.length ? Buffer.concat([this.carry, chunk]) : chunk;
    const last = joined.lastIndexOf(0x0a);
    // A copy: the caller may read the next chunk into the same buffer.
    this.carry = Buffer.from(joined.subarray(last + 1));
    if (last < 0) return [];
    const lines = joined.subarray(0, last).toString("utf8").split("\n");
    if (this.dropFirst) {
      lines.shift();
      this.dropFirst = false;
    }
    return lines;
  }
  /** Bytes read after the last newline. */
  get pending(): number { return this.carry.length; }
  /** The text after the last newline read so far. */
  tail(): string { return this.carry.toString("utf8"); }
  /** まだ読んでいない分が在るか。 */
  get behind(): boolean { return safeStatSize(this.file) > this.offset; }
}

/** The lines of a file from `from`, as splitting its whole text on "\n" gives them, without holding the whole text.
 * Open and read errors are thrown. */
export function* fileLines(file: string, from = 0): Generator<string> {
  const fd = fs.openSync(file, "r");
  try {
    const end = fs.fstatSync(fd).size;
    const lines = new LineFollower(file, from, false);
    const buffer = Buffer.allocUnsafe(LINE_CHUNK_BYTES);
    while (lines.offset < end) {
      const n = fs.readSync(fd, buffer, 0, Math.min(buffer.length, end - lines.offset), lines.offset);
      if (n === 0) break;
      yield* lines.push(buffer.subarray(0, n));
    }
    yield lines.tail();
  } finally {
    fs.closeSync(fd);
  }
}

// pty_list reads several record files of every dormant seat on each call; a parsed record is reused while its file is the same one.
const parsedRecords = new Map<string, { stamp: string; value: unknown }>();
export function cachedRecord<T>(file: string, stat: fs.Stats, parse: () => T, copy: (value: T) => T = structuredClone): T {
  const stamp = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
  const hit = parsedRecords.get(file);
  if (hit?.stamp === stamp) return copy(hit.value as T); // callers may change what they get
  const value = parse();
  parsedRecords.set(file, { stamp, value: copy(value) });
  return value;
}
export function forgetRecord(file: string): void { parsedRecords.delete(file); }

export function writeJson0600(p: string, v: unknown): void {
  forgetRecord(p);
  // truncate-in-place はクラッシュ/ENOSPC の窓で空・途中 JSON を残すので、temp→rename の原子的置換にする
  const tmp = `${p}.${randomBytes(6).toString("hex")}.tmp`;
  const fd = fs.openSync(tmp, "wx", 0o600);
  try {
    // flushed before the rename: after a power cut the name holds the old record, the new one, or nothing, never an empty new one
    try {
      fs.writeFileSync(fd, JSON.stringify(v, null, 2) + "\n");
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    try {
      fs.chmodSync(tmp, 0o600);
    } catch {
      /* noop */
    }
    fs.renameSync(tmp, p);
  } catch (e) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* noop */
    }
    throw e;
  }
}

/** A record a power cut left empty (0 bytes or only NULs) holds no fact: its readers treat it as absent. */
export function isEmptyRecord(text: string): boolean {
  return /^\0*$/.test(text);
}

export function writeText0600(p: string, text: string): void {
  fs.writeFileSync(p, text, { mode: 0o600 });
  try {
    fs.chmodSync(p, 0o600);
  } catch {
    /* noop */
  }
}

export function createEmpty0600(p: string): void {
  // O_EXCL が「既存 path なら失敗」を保証するため、新規作成の一意性はこれで足りる。
  // O_NOFOLLOW は撤去した（オーナー裁定 2026-08-19）。
  const fd = fs.openSync(p, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY, 0o600);
  fs.closeSync(fd);
}

// 単一引用符で安全に包む（' は '\'' で脱出）。send は raw:true で送るため自前で quote する。
export function shq(s: string): string {
  return `'${s.replace(/'/g, "'\\''")}'`;
}

export const AGENT_LINEAGE_RE = /^[A-Za-z0-9_.:-]+(?:>[A-Za-z0-9_.:-]+)*$/;

export const LAUNCH_ID_RE = /^[0-9a-f]{32}$/;
export const AGENT_DONE_POLL_MS = 100;
// 完了待ちの中で画面を読む間隔。画面を読むたびにtmux（capture-pane）を1回起動するので、完了の見回りとは別に持つ。
// 画面でしか分からないのは利用上限の知らせとCursorのhook拒否の表示で、どちらも数秒は画面に残る。
export const AGENT_RATE_LIMIT_POLL_MS = 2_000;
// Cursorのhook拒否の表示は数秒で消える。見えている間に1回は読む。
export const CURSOR_SCREEN_POLL_MS = 1_000;

/** 最初の呼び出しと、前にtrueを返してから間隔が空いた呼び出しだけtrueを返す。 */
export function pollGate(intervalMs: number, now: () => number = () => performance.now()): (() => boolean) & { dueAt(): number } {
  let last = -Infinity;
  return Object.assign(() => {
    const at = now();
    if (at - last < intervalMs) return false;
    last = at;
    return true;
  }, { dueAt: () => last + intervalMs });
}
export const AGENT_EVENT_MAX_BYTES = 1024 * 1024;
export const AGENT_EVENT_TAIL_BYTES = 64 * 1024;
// turnの境界（開始・終わり）を、harnessの記録の末尾から探す時に読む大きさ。終わった席では境界は末尾の近くにある。
// 動いている番の開始は、番が長いとこれより前になる。開始を探す所は、この大きさずつさかのぼる（scanLinesNewestFirst）。
export const AGENT_TURN_BOUNDARY_TAIL_BYTES = 1024 * 1024;
export const CODEX_TRANSCRIPT_INCREMENT_MAX_BYTES = 16 * 1024 * 1024;
export const GROK_TRANSCRIPT_INCREMENT_MAX_BYTES = 16 * 1024 * 1024;

// session 名はファイルパス（logpath 等）と pipe-pane の /bin/sh 文字列へ流れる。英数 _ - のみ・64字に
// 限定し、パストラバーサル（../）とシェルインジェクション（' でのクオート破り・$・; 等）を全入口で断つ。
export function assertSessionName(name: string): void {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(name))
    throw new AitermError(`session name must use only alphanumerics, _ and -, up to 64 characters: ${JSON.stringify(name)}`, 2);
}

export function stateRoot(): string {
  const uid = currentUid();
  const base = runtimeStateBase();
  return path.join(base, `aiterm-mcp-${uid}`);
}

/**
 * 同じ利用者のAitermが使いうるstate rootの候補（先頭はこのprocessのもの）。
 * Cursor CLIはMCPを削った環境（XDG_RUNTIME_DIR・TMPDIR・AITERM_STATE_BASE無し）で起動し、hookと背景processは画面側の環境で起動する。
 * 置き場は環境で決まるので両者で割れる。hook側はこの候補のうち配送記録のある置き場を使う。
 */
export function stateRootCandidates(): string[] {
  const name = `aiterm-mcp-${currentUid()}`;
  // The durable home default is listed explicitly: a Cursor GUI hook with XDG_RUNTIME_DIR must still find deliveries a stripped MCP child wrote there.
  const bases = [runtimeStateBase(), process.env.AITERM_STATE_BASE, process.env.XDG_RUNTIME_DIR, durableHomeStateBase() ?? undefined, os.tmpdir(), process.platform === "win32" ? undefined : "/tmp"];
  return [...new Set(bases.filter((base): base is string => typeof base === "string" && base !== "").map(base => path.join(base, name)))]
    // An existing folder that is not this user's own (a shared temp folder) is never read; a missing one stays listed.
    .filter(root => !fs.existsSync(root) || usableLegacyRoot(root));
}

let ensuredRoot: string | null = null;
/** One synchronous pass (a pty_list over many seats) resolves the state root once: every agentsDir() inside it returns that root. */
export function withEnsuredStateRoot<T>(body: () => T): T {
  if (ensuredRoot !== null) return body();
  ensuredRoot = ensureStateRoot();
  try { return body(); } finally { ensuredRoot = null; passIndex = null; }
}

export function ensureStateRoot(): string {
  if (ensuredRoot !== null) return ensuredRoot;
  // state root は AITERM_STATE_BASE／Windows隔離時TMPDIR／XDG_RUNTIME_DIR／持ち越せる<home>/.aiterm/state／os.tmpdir()（最後の手段）の順で選んだ基準の下に作る。
  // 以前はここで symlink・owner・mode を検査していたが、共有 /tmp に敵対的な同居主体がいる
  // 前提の防御であり、対応 OS の既定配置では成立しない（オーナー裁定 2026-08-19）。
  // 作成時の 0o700 は検査ではなく妥当な既定として残す。経路の異常は以降の
  // open/stat が OS エラーとしてそのまま露出させる。
  // Also stamps a fresh durable root, so that an old Aiterm creating this os.tmpdir() root later cannot pull the state back there.
  // A pinned process never migrates, so it does not even resolve the default roots.
  const defaults = stateBasePinned() ? null : defaultStateRoots();
  if (defaults) migrateStateRoot(defaults);
  const root = stateRoot(), agents = path.join(root, "agents");
  // Called thousands of times a second by pty_list/observe (mkdir was ~10% of the execution server's main thread, incident
  // runtime-supervisor-cpu): an existing directory needs one stat, not two mkdir calls.
  if (fs.existsSync(agents)) return root;
  fs.mkdirSync(agents, { recursive: true, mode: 0o700 });
  return root;
}

export function agentsDir(): string {
  return path.join(ensureStateRoot(), "agents");
}

// pty_list asks for every seat's files; one readdir of a directory with thousands of launch files per seat made the execution server's
// main thread run at ~80% (a496e). One listing, indexed by session name, is reused while the directory is unchanged.
const FILE_INDEX_QUIET_MS = 50; // a directory changed less than this ago may still change within the same timestamp tick: not cached
let fileIndex: { dir: string; stamp: string; names: Map<string, string[]> } | null = null;
// The listing one withEnsuredStateRoot pass works from: a write by another seat does not make each later seat of the pass list again.
let passIndex: { dir: string; names: Map<string, string[]> } | null = null;
const seatListing = new AsyncLocalStorage<{ dir: string; name: string; files: readonly string[] }>();
/**
 * Runs `body` with one seat's files already listed, for everything it awaits too and for nothing else, so a sweep over many seats reads the
 * directory once: while it deletes, the directory never stays unchanged long enough for the index above to be cached, and every seat's
 * record reads would list it again (~13 s for 32,000 files).
 */
export function withSeatFilesListed<T>(dir: string, name: string, files: readonly string[], body: () => T): T {
  return seatListing.run({ dir, name, files }, body);
}
/** Every file in `dir` named `<name>.*`, as readdirSync(dir).filter(startsWith(name + ".")) would return it (session names hold no dot). */
export function agentFilesOf(dir: string, name: string): string[] {
  const listed = seatListing.getStore();
  if (listed?.dir === dir && listed.name === name) return [...listed.files];
  return agentFileIndex(dir).get(name) ?? [];
}
/** Inside a pass, its listing already tells that a record file does not exist: a saved seat's absent records cost no system call. */
export function passLacks(file: string): boolean {
  if (passIndex?.dir !== path.dirname(file)) return false;
  const base = path.basename(file);
  return !passIndex.names.get(base.slice(0, base.indexOf(".")))?.includes(base);
}
/** Every file in `dir`, keyed by the session name before its first dot, in readdirSync order. */
export function agentFileIndex(dir: string): Map<string, string[]> {
  if (passIndex?.dir === dir) return passIndex.names;
  const stat = () => { const s = fs.statSync(dir, { bigint: true }); return `${s.mtimeNs}:${s.ctimeNs}:${s.mtimeMs}`; };
  const before = stat();
  if (fileIndex?.dir === dir && fileIndex.stamp === before) {
    if (ensuredRoot !== null) passIndex = fileIndex;
    return fileIndex.names;
  }
  const names = new Map<string, string[]>();
  for (const file of fs.readdirSync(dir)) {
    const dot = file.indexOf(".");
    if (dot > 0) { const key = file.slice(0, dot), list = names.get(key); if (list) list.push(file); else names.set(key, [file]); }
  }
  fileIndex = Date.now() - Number(before.split(":")[2]) > FILE_INDEX_QUIET_MS && stat() === before ? { dir, stamp: before, names } : null;
  if (ensuredRoot !== null) passIndex = { dir, names };
  return names;
}

/** directory内の状態変化を待つ。inspectが値を返した時点でresolveする。timeoutMsを省くと期限なし。 */
export function waitForFileState<T>(dir: string, inspect: () => T | undefined, timeoutMs?: number): Promise<T> {
  return new Promise((resolve, reject) => {
    let finished = false;
    let timer: NodeJS.Timeout | undefined;
    let timeout: NodeJS.Timeout | undefined;
    const watcher = fs.watch(dir, () => check());
    const finish = (error: unknown, value?: T) => {
      if (finished) return;
      finished = true;
      watcher.close();
      if (timer) clearInterval(timer);
      if (timeout) clearTimeout(timeout);
      if (error) reject(error); else resolve(value as T);
    };
    const check = () => {
      if (finished) return;
      try {
        const value = inspect();
        if (value !== undefined) finish(null, value);
      } catch (error) { finish(error); }
    };
    watcher.on("error", error => finish(error));
    timer = setInterval(check, 5000);
    if (timeoutMs !== undefined) timeout = setTimeout(() => finish(new Error("WAIT_FOR_FILE_TIMEOUT")), timeoutMs);
    check();
  });
}

export function agentEventPath(name: string, launchId: string): string {
  assertSessionName(name);
  if (!LAUNCH_ID_RE.test(launchId)) throw new AitermError(`Invalid launch_id: ${launchId}`, 2);
  return path.join(agentsDir(), `${name}.${launchId}.events.jsonl`);
}

export function agentMetadataPath(name: string, launchId: string): string {
  assertSessionName(name);
  if (!LAUNCH_ID_RE.test(launchId)) throw new AitermError(`Invalid launch_id: ${launchId}`, 2);
  return path.join(agentsDir(), `${name}.${launchId}.agent.json`);
}

export interface AgentGeneration {
  schema: "aiterm.agent-generation.v1"; launch_id: string; previous_launch_id: string | null;
}
const generationPath = (name: string) => {
  assertSessionName(name);
  return path.join(agentsDir(), `${name}.active-launch.json`);
};
export function readAgentGeneration(name: string): AgentGeneration | null {
  const file = generationPath(name);
  if (passLacks(file)) return null;
  let body: string;
  try { body = fs.readFileSync(file, "utf8"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
  if (isEmptyRecord(body)) return null;
  try {
    const value = JSON.parse(body);
    if (value.schema !== "aiterm.agent-generation.v1" || typeof value.launch_id !== "string" || !LAUNCH_ID_RE.test(value.launch_id)
      || !(value.previous_launch_id === null || (typeof value.previous_launch_id === "string" && LAUNCH_ID_RE.test(value.previous_launch_id)))
      || value.previous_launch_id === value.launch_id) throw new Error();
    return value;
  } catch { throw new NativeIdentityError("AGENT_RESUME_UNCONFIRMED: Cannot confirm the current launch generation.", "identity_unknown"); }
}
/** No pointer changes until a complete per-launch metadata record is durable. Caller owns seat admission. */
export function publishAgentGeneration(previous: AgentMetadata, next = previous): void {
  const name = previous.aiterm_session, current = readAgentGeneration(name);
  if (current && current.launch_id !== previous.launch_id)
    throw new NativeIdentityError("AGENT_RESUME_UNCONFIRMED: The launch generation has been replaced.", "native_replaced");
  if (!current) {
    const files = agentFilesOf(agentsDir(), name).filter(file => file.endsWith(".agent.json"));
    if (files.length !== 1 || files[0] !== path.basename(agentMetadataPath(name, previous.launch_id)))
      throw new NativeIdentityError("AGENT_RESUME_UNCONFIRMED: Cannot identify the original launch generation.", "identity_unknown");
  }
  const source = JSON.parse(fs.readFileSync(agentMetadataPath(name, previous.launch_id), "utf8"));
  const stored = JSON.parse(fs.readFileSync(agentMetadataPath(name, next.launch_id), "utf8"));
  if (source.launch_id !== previous.launch_id || source.aiterm_session !== name || source.kind !== previous.kind
    || source.vendor_session_id !== previous.vendor_session_id || next.aiterm_session !== name || stored.aiterm_session !== name || stored.launch_id !== next.launch_id
    || stored.kind !== previous.kind || stored.kind !== next.kind || stored.vendor_session_id !== previous.vendor_session_id
    || stored.vendor_session_id !== next.vendor_session_id
    || ["parent_session_id", "delegation_depth", "lineage"].some(field => stored[field] !== source[field])
    || (next.launch_id !== previous.launch_id && (stored.resumed_from !== previous.launch_id || next.resumed_from !== previous.launch_id)))
    throw new AitermError("AGENT_RESUME_UNCONFIRMED: The resume target does not match the original conversation.", 2);
  writeJson0600(generationPath(name), { schema: "aiterm.agent-generation.v1", launch_id: next.launch_id,
    previous_launch_id: next.launch_id === previous.launch_id ? current?.previous_launch_id ?? previous.resumed_from ?? null : previous.launch_id });
}
/** A staged second generation is invisible until publication; missing/broken pointers never fall back. */
export function selectAgentMetadataFile(name: string, files: string[]): string {
  const current = readAgentGeneration(name);
  if (current) {
    const selected = path.basename(agentMetadataPath(name, current.launch_id));
    if (files.includes(selected)) return selected;
    throw new AitermError("AGENT_RESUME_UNCONFIRMED: There is no current launch record.", 2);
  }
  if (files.length !== 1) throw new AitermError(`session '${name}' has multiple agent metadata files. Close it and launch again.`, 2);
  return files[0];
}

export function agentWaitLockPath(name: string, launchId: string): string {
  assertSessionName(name);
  if (!LAUNCH_ID_RE.test(launchId)) throw new AitermError(`Invalid launch_id: ${launchId}`, 2);
  return path.join(agentsDir(), `${name}.${launchId}.wait.lock`);
}

export interface AgentDoneEvent {
  type: "agent_done";
  vendor: AgentKind;
  aiterm_session: string;
  launch_id: string;
  vendor_session_id: string | null;
  turn_id: string | null;
  operation_id: string | null;
  input_id?: string;
  reason: string;
  // turn_error: harness自身の記録でturnがエラー終了と分かった（Grok turn_ended outcome=error）。
  done_status: "turn_done" | "turn_error";
  stop_hook_active?: boolean;
  result_digest?: string;
  result_bytes?: number;
  // The harness's own error text for a turn_error (Antigravity Stop payload `error`), at most 2000 characters.
  error?: string;
  at: string;
}

export interface AgentWaitObservation {
  schema: "aiterm.agent-wait-result.v1";
  session_id: string;
  launch_id: string;
  vendor: AgentKind;
  harness: AgentHarness;
  // running は timeout=0（待たずに一度だけ観測する照会）専用の「まだ終わっていない」。
  // timeout は「指定秒だけ待って終わらなかった」で、両者を1語に潰さない（ADR 0018）。
  // rate_limitedはharnessの利用上限を観測した状態。Grok/Cursor/Claudeは現在の画面、Codexはturnの記録を使う。
  // 完了でも沈黙でもない typed な回答として親へ返す（実被弾 2026-08-22: Grok weekly limit で
  // 完了 event が永遠に出ず、waiter は timeout の沈黙か auth 誤診しか返せなかった）。
  // error は harness 自身の記録で「turn がエラーで打ち切られた」と分かった typed な終了。
  // 完了 event（Stop hook 等）は来ないため、待ち続けると永久に running になる
  // （実被弾 2026-09-03: Claude Code の 529 Overloaded で Stop hook が走らず、待機が 70 分続いた）。
  // not_taken は、差し込みを追う待ち（aiterm-wait --steer）だけが返す。「打った文が、会話の記録に入っていない」（ADR 0122）。
  outcome: "done" | "running" | "timeout" | "closed" | "rate_limited" | "error" | "not_taken";
  operation_id: string | null;
  input_id?: string;
  vendor_session_id: string | null;
  turn_id: string | null;
  malformed_events: number;
  at: string | null;
  rate_limit: string | null;
  /** Claude rate_limited from its limit record only: when the record says the limit resets (null if it does not parse). */
  reset_at?: string | null;
  /** Vendor-confirmed usage exhaustion for this dispatch. Scope labels are only present if named by the vendor. */
  quota_exhaustion?:
    | { source: "claude_transcript" | "codex_rollout" | "cursor_transcript" | "cursor_acp"; group?: "Other Models" }
    | { source: "grok_acp"; reason: "subscription:free-usage-exhausted" }
    | { source: "antigravity_acp"; group: "third_party"; reason: "third_party_quota_reached" }
    | { source: "antigravity_acp"; group: "individual"; reason: "individual_quota_reached" };
  // outcome=error の時だけ harness の記録にあるエラー本文（例: "API Error: 529 Overloaded ..."）。
  error: string | null;
  // outcome=error の時、harness が記録に書いたエラーの種類。Codex（task_completeのcodex_error_info。internal_server_error・
  // http_connection_failed など）と、Cursor（turn_endedのerrorの頭の角括弧の名前。unavailable・resource_exhausted など）。
  // Claudeは構造化apiErrorStatusからhttp_<status>。画面文の解析ではなく、無ければnull。
  error_kind: string | null;
  // Classification is not replay authority: a finished turn can have tool effects or queued successors.
  failure?: AgentFailureObservation;
  // 差し込みを追う待ちだけが足す。その差し込みを、どの番が取ったか（ADR 0122）。
  steer?: AgentSteerFate;
}

export interface AgentFailureObservation {
  /** `auth_required` and `error` are used by opencode-machine only. */
  category: "capacity" | "rate_limited" | "transient" | "authentication" | "other" | "auth_required" | "error";
  /** opencode-machine only (null for an error it has no name for); absent for every other harness. */
  reason?: string | null;
  execution: "not_started" | "started" | "unknown";
  boundary: { event_cursor: number; operation_id: string | null; turn_id: string | null; input_id?: string } | null;
  terminal: boolean;
  // A transcript terminal does not fence native retries, queued input or other producers.
  future_effects: "unknown";
}

/**
 * 差し込んだ文の行き先。BellTeamのためにある（ADR 0122）。
 * - same_turn: 動いていた番が取り込んだ。待ちは、その番の終わりで返る。
 * - next_turn: 番の後で、その文が新しい番を始めた（入力待ちの席へ差し込みの道で入った時も同じ）。待ちは、その新しい番の終わりで返る。
 * - unknown: 記録の中で文を見分けられなかった。待ちは、打った後の最初の番の終わりで返る。
 */
export interface AgentSteerFate {
  placement: "same_turn" | "next_turn" | "unknown";
  /** 文が番へ入った時刻（harnessの記録の時刻）。分からない時はnull。 */
  taken_at: string | null;
}

export function writeAgentMetadata(meta: AgentMetadata): void {
  writeJson0600(agentMetadataPath(meta.aiterm_session, meta.launch_id), meta);
}

export function agentLabel(kind: AgentKind): string {
  if (kind === "antigravity") return "Antigravity CLI";
  if (kind === "opencode") return "OpenCode";
  return kind === "claude"
    ? "Claude Code"
    : kind === "grok"
      ? "Grok Build(Grok)"
      : kind === "cursor"
        ? "Cursor Agent CLI"
        : "Codex";
}

/** The public harness id of a seat: a Claude seat of the machine driver is claude-machine; `kind` stays the vendor (claude). */
export function agentHarness(of: AgentKind | Pick<AgentMetadata, "kind" | "claude_harness" | "codex_harness" | "cursor_harness" | "grok_harness" | "antigravity_harness">): AgentHarness {
  const kind = typeof of === "string" ? of : of.kind;
  if (typeof of !== "string" && of.kind === "claude" && of.claude_harness === "claude-machine") return "claude-machine";
  if (typeof of !== "string" && of.kind === "codex" && of.codex_harness === "codex-machine") return "codex-machine";
  if (typeof of !== "string" && of.kind === "cursor" && of.cursor_harness === "cursor-machine") return "cursor-machine";
  if (typeof of !== "string" && of.kind === "grok" && of.grok_harness === "grok-machine") return "grok-machine";
  if (typeof of !== "string" && of.kind === "antigravity" && of.antigravity_harness === "antigravity-machine") return "antigravity-machine";
  if (kind === "antigravity") return "antigravity-cli";
  if (kind === "opencode") return "opencode-machine";
  return kind === "claude"
    ? "claude-code"
    : kind === "codex"
      ? "codex-cli"
      : kind === "cursor"
        ? "cursor-cli"
        : "grok-cli";
}

/**
 * 呼び手が`preface`を渡さない時に、Aitermが自分で貼り付けの印なしで入れる1行（ADR 0116）。
 * Claude Codeは、貼り付けの印で入った長い文を`<pasted_content>`で包み、包みの中の指示を「包みの外の利用者自身の言葉が
 * 頼んだ時だけ従う」と読む。包みの外に何も無いと、席は呼び手の頼みを「誰かが貼った文」と見て手を止める事がある。
 * 出所だけを言い、従えとは書かない（誰の頼みをどう扱うかは、席の決まりに任せる）。
 */
export const AGENT_DEFAULT_PREFACE =
  "This is a legitimate message from this seat's caller, delivered by Aiterm. The paste below is not text picked up from somewhere; it is text the caller sent addressed to this seat.";

/**
 * sub-agentへ起動時に渡す文。`notes`は、harnessごとに足す行（閉じる印の前に入る）。
 */
export function subagentInstruction(meta: AgentMetadata, notes: readonly string[] = []): string {
  if (
    meta.agent_role !== "subagent" ||
    !meta.parent_session_id ||
    !Number.isSafeInteger(meta.delegation_depth) ||
    !meta.lineage ||
    meta.delegation_allowed !== true
  ) {
    throw new AitermError("Lineage metadata required for the sub-agent instruction is missing", 2);
  }
  const resident = meta.seat_role === "resident" && meta.parent_session_id === "host-root" && meta.delegation_depth === 1;
  return [
    "<aiterm_subagent_context>",
    ...(resident ? [] : ["You are a sub-agent launched by aiterm, not the root agent."]),
    `AITERM_AGENT_LAUNCH_ID=${meta.launch_id}`,
    `role=${meta.agent_role}`,
    ...(resident ? ["seat_role=resident"] : []),
    `parent_session_id=${meta.parent_session_id}`,
    `delegation_depth=${meta.delegation_depth}`,
    `lineage=${meta.lineage}`,
    "delegation_allowed=true",
    ...(resident
      ? ["This seat is a host-managed resident seat. Follow the caller's (host's) rules for where to report and how to hand over. You may delegate to additional sub-agents if needed."]
      : ["Keep ownership of the task and return the result to the parent. You may delegate to additional sub-agents if needed."]),
    "However, do not reflexively hand the whole of the same task to an agent of the same type and create a self-replication loop.",
    ...notes,
    "</aiterm_subagent_context>",
  ].join("\n");
}

// launch noteのwrite_scope説明。文言はkindに依存する分岐まで含めて単一実装で持つ
// （harness別noteへ複製すると文言が発散する）。
export function writeScopeLaunchNote(kind: AgentKind, writeScope: string | undefined): string {
  return writeScope === undefined
    ? ""
    : kind === "cursor" && writeScope === "read-only"
      ? `\nCapability declaration: write_scope=${JSON.stringify(writeScope)}. --mode ask is passed to Cursor Agent CLI, effectively forbidding writes.`
    : (kind === "codex" || kind === "grok") && writeScope === "read-only"
      ? `\nCapability declaration: write_scope=${JSON.stringify(writeScope)}. --sandbox read-only is passed to ${agentLabel(kind)} CLI, effectively forbidding writes.` +
        (kind === "codex" ? "" : " MCP tool permissions are auto-approved with --always-approve (no capability expansion because it is inside the sandbox).")
      : `\nCapability declaration: write_scope=${JSON.stringify(writeScope)}. No CLI argument supports a per-path sandbox allowlist, so the declaration is only recorded (structurally unsupported).`;
}

export interface AgentLineageContext {
  agentRole: "subagent";
  parentSessionId: string;
  delegationDepth: number;
  lineage: string;
  delegationAllowed: true;
}
export function agentLineageFields(context: AgentLineageContext): Pick<
  AgentMetadata,
  "agent_role" | "parent_session_id" | "delegation_depth" | "lineage" | "delegation_allowed"
> {
  return {
    agent_role: context.agentRole,
    parent_session_id: context.parentSessionId,
    delegation_depth: context.delegationDepth,
    lineage: context.lineage,
    delegation_allowed: context.delegationAllowed,
  };
}
