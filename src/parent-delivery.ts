import { recordSchema, readRecord, answerMessage, type DeliveryRecord } from "./parent-delivery-record.js";
import { type RemoteTarget } from "./remote-contract.js";
// Aitermが所有する、子の完了観測・回答本文の保存・親への配送。
import * as fs from "node:fs";
import * as path from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { z } from "zod";
import { deliveryChildGone, type readAgentTranscriptResult } from "./core.js";
import { ensureStateRoot, writeJson0600, type AgentTurnBoundary, type AgentWaitObservation } from "./agent-shared.js";
import { readProcessIdentities, readProcessIdentitiesAsync } from "./process-runtime.js";
import { defaultStateRoots, migratedFromMarker, pinStateBase, runtimeStateBase, stateBasePinned } from "./state-root.js";
import { acquireMigrationLock, migrateOrStampLocked, waitForMigrationCommit } from "./state-migration.js";
import { deliveryOwnerPrefix } from "./parent-delivery-owners.js";
import { CodexDeliveryError, submitCodexParentAnswer, verifyCodexParent, type CodexParent } from "./codex-parent-receiver.js";
import { ClaudeDeliveryError, bindClaudeParentDelivery, submitClaudeParentAnswer, verifyClaudeParent, type ClaudeParent } from "./claude-parent-receiver.js";
import { CursorDeliveryError, prepareCursorDelivery, submitCursorParentAnswer, verifyCursorParent, type CursorParent } from "./cursor-parent-receiver.js";
import { cursorReceiveProcess } from "./cursor-parent-receive.js";
import { AitermError } from "./errors.js";
import { codexHookDeliveryState } from "./codex-hook-state.js";
import { answerAnywhere, observeAnywhere, remoteKey } from "./remote.js";
import type { ExecutionRequest, ExecutionPoint } from "./execution-contract.js";
import { currentExecutionRequest } from "./execution-context.js";
import { ExecutionError } from "./execution-wire.js";
import { withExecutionPreparation } from "./execution-effect.js";
import { parentSourceSchema } from "./execution-parent-source.js";
import { writeExecutionCheckpoint, syncExecutionDirectories } from "./execution-checkpoint.js";
import { executionActorSchema } from "./execution-inventory.js";

export type DeliveryBoundary = AgentTurnBoundary & { remote?: RemoteTarget };

/** 子の予約と連続依頼の単位。別端末の子は接続先ごとに分け、この端末の同名sessionと衝突させない。 */
export function deliveryKey(sessionId: string, remote?: RemoteTarget): string {
  return remote ? `remote-${remoteKey(remote)}-${sessionId}` : sessionId;
}
const boundaryKey = (boundary: DeliveryRecord["boundary"]) => deliveryKey(boundary.session_id, boundary.remote);
export type ParentDeliveryReceipt = Pick<DeliveryRecord, "delivery_id" | "state" | "child_outcome" | "child_turn_id" | "queued_submission_id" | "child_failure" | "child_error_kind" | "child_vendor_session_id"> & { error_code: string | null };
type OwnedRecord = { record: DeliveryRecord; file: string; controller: AbortController; capture?: Promise<void>; task?: Promise<void>; delivery?: Promise<void>; checkpointUnknown?: boolean };
type Owner = {
  pid: number; started_identity: string; closed: boolean;
  // 他の持ち主の保存場所が消えても読める版の印。この印の無い生きた持ち主が居る間は、保存場所を消さない。
  removal_safe?: boolean;
  // 回収側が閉じた時の理由。持ち主が自分で閉じた時は付かない。
  closed_reason?: "pid_reused" | "process_gone";
};
// 回収の時点で見た、closeしていない持ち主の状態。
// gone: pidが無い。reused: pidは別のprocess。vanished: pidは居ると出るが、OSのprocess表に無い。
// unverified: process表にはあるが、開始時刻を読めない。
type OwnerFate = "alive" | "gone" | "reused" | "vanished" | "unverified";
type Parent = CodexParent | ClaudeParent | CursorParent;
const isClaude = (parent: Parent): parent is ClaudeParent => "kind" in parent && parent.kind === "claude";
const isCursor = (parent: Parent): parent is CursorParent => "kind" in parent && parent.kind === "cursor";
const isCodex = (parent: Parent): parent is CodexParent => !isClaude(parent) && !isCursor(parent);

async function verifyParent(parent: Parent): Promise<void> {
  if (isClaude(parent)) verifyClaudeParent(parent);
  else if (isCursor(parent)) verifyCursorParent(parent);
  else await verifyCodexParent(parent);
}

async function submitParentAnswer(parent: Parent, deliveryId: string, text: string): Promise<{ queued_submission_id: string | null }> {
  if (isClaude(parent)) return submitClaudeParentAnswer(parent, deliveryId, text);
  if (isCursor(parent)) return submitCursorParentAnswer(parent, deliveryId, text);
  return submitCodexParentAnswer(parent, deliveryId, text);
}

export interface ParentDeliveryDependencies {
  observe: typeof observeAnywhere;
  answer: (session: string, options: Parameters<typeof readAgentTranscriptResult>[1] & { remote?: RemoteTarget }) => Promise<{ text: string }>;
  submit: typeof submitParentAnswer;
  verify: typeof verifyParent;
  // 指定したpidのうち、今あるprocessの開始時刻を返す。全processの一覧は取らない。開始時刻を読めないprocessはnull。
  processes: (pids: number[]) => { pid: number; started_identity: string | null }[];
  /** The periodic owner check; asynchronous by default so that a stalled macOS ps does not block the server. */
  sweepProcesses: (pids: number[]) => { pid: number; started_identity: string | null }[] | Promise<{ pid: number; started_identity: string | null }[]>;
  // そのpidのprocessが今あるか。OSへ直接聞き、processを起動しない。
  exists: (pid: number) => boolean;
  now: () => number;
  // この端末の子が境界の完了をもう出せない理由（launchの置換、記録なし、休止、native席なし）。分からない時と別端末はnull。
  childGone: (boundary: DeliveryRecord["boundary"]) => string | null;
  // 子を確かめる間隔（ms）。2回続けて同じ答えなら待ちを終える。
  childCheckMs: number;
  // 壁時計（ms）。持ち主の「生きている印」（fileの時刻）と比べる。
  wall: () => number;
}

// 開始時刻の照会はprocessの起動を伴い、processの多い端末では1回が重い（macOSのpsは-pでも全processを歩く）。
// 5秒おきの確認はpidの存在だけを見て、開始時刻は初めて見た持ち主とこの間隔でだけ照合する。
// 持ち主が終了した直後に同じpidが再利用された時だけ、回収が最長でこの間隔だけ遅れる。生きている持ち主の記録は引き取らない。
const OWNER_IDENTITY_RECHECK_MS = 60_000;
// owner.jsonの無い保存場所を、作っている途中の持ち主として扱う時間。
const OWNER_SETUP_GRACE_MS = 60_000;
// 持ち主が自分の保存場所へ付ける「生きている印」（ADR 0112）。中身は無く、最後に書いた時刻（mtime）だけを使う。
// 印が新しい持ち主は、OSへ聞かずに生きていると読む。pidを使い回した別のprocessは、この印を書かない。
// 印の無い持ち主（0.58.3までの版）と、印が古い持ち主だけ、今までどおり開始時刻で照合する。
// 名前は.jsonで終わらせない（回収は、保存場所の.jsonを配送の記録として引き取る）。
const OWNER_HEARTBEAT_FILE = "alive";
const OWNER_HEARTBEAT_MS = 15_000;
// 持ち主のprocessが同期の処理で塞がる間（最長で十数秒）も印を新しいと読めるよう、書く間隔の4倍にする。
const OWNER_HEARTBEAT_FRESH_MS = 60_000;

function ownerHeartbeatAt(directory: string): number | null {
  try { return fs.statSync(path.join(directory, OWNER_HEARTBEAT_FILE)).mtimeMs; }
  catch { return null; }
}

function processExists(pid: number): boolean {
  // 0以下はprocess groupを指す。持ち主のpidにはならない。
  if (pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
}

function ownerSetupInProgress(directory: string): boolean {
  try { return Date.now() - fs.statSync(directory).mtimeMs < OWNER_SETUP_GRACE_MS; }
  catch { return false; }
}


function receipt(record: DeliveryRecord): ParentDeliveryReceipt {
  const hookState = isCodex(record.parent) && record.state === "submitted"
    ? codexHookDeliveryState(record.parent.codex_home, record.parent.thread_id, record.delivery_id) : null;
  return { delivery_id: record.delivery_id, state: hookState ?? record.state, child_outcome: record.child_outcome,
    child_turn_id: record.child_turn_id, queued_submission_id: record.queued_submission_id,
    ...(record.child_failure ? { child_failure: record.child_failure, child_error_kind: record.child_error_kind,
      child_vendor_session_id: record.child_vendor_session_id } : {}),
    error_code: hookState === "unknown" ? "CODEX_HOOK_DELIVERY_UNCONFIRMED"
      : record.error ? /^[A-Z][A-Z0-9_]+(?=:)/.exec(record.error)?.[0] ?? "PARENT_DELIVERY_FAILED" : null };
}


/** ownerごとのディレクトリ間renameで、再起動後の回収者を一つに決める。 */
/** The optional execution-tracking hooks of the manager. Nothing supplies them in production (the execution store is gone, 0.70.104);
 * the branches that read them stay until the dormant execution paths of parent delivery are stripped (a separate refactor). */
export interface ParentManagerExecution {
  observeOriginOwner?(pid: number): unknown;
  parentFromIngress?(): CodexParent | ClaudeParent | CursorParent | null;
  captureEndpointEvidence?(endpoint: unknown): unknown;
  bind(id: string, request: ExecutionRequest, child: ExecutionPoint, endpoint: unknown, evidence?: unknown): Promise<unknown>;
  verifyRecovery?(id: string, request: ExecutionRequest, child: ExecutionPoint, endpoint: unknown, evidence: unknown): Promise<true>;
  diagnoseClaim?(id: string, request: ExecutionRequest, child: ExecutionPoint, endpoint: unknown, evidence?: unknown): unknown;
  prepareCompanion?(id: string, parent: CodexParent | ClaudeParent | CursorParent, evidence?: unknown): void;
  submit(parent: CodexParent | ClaudeParent | CursorParent, id: string, text: string): Promise<{ queued_submission_id: string | null }>;
  outcomeUnknown?(error: unknown): boolean | null;
  recordChildCompletion?(id: string): Promise<unknown>;
}

export class ParentDeliveryManager {
  private readonly deps: ParentDeliveryDependencies;
  private readonly execution?: ParentManagerExecution;
  private readonly root: string;
  private readonly recordRoots: string[];
  private readonly active: string;
  private readonly results: string;
  private readonly claims: string;
  private readonly ownerDir: string;
  private readonly owner: Owner;
  private readonly jobs = new Map<string, OwnedRecord>();
  private readonly registering = new Map<string, Promise<void>>();
  private readonly timer: NodeJS.Timeout;
  private recovering: Promise<void> | null = null;
  // 他の持ち主の開始時刻を最後に照合した時刻と結果（持ち主の保存場所ごと）。照合できなかった結果も覚える。
  private readonly verifiedOwners = new Map<string, { pid: number; started_identity: string; at: number; alive: boolean }>();
  private serviceError: Error | null = null;
  private closing = false;
  private lastHeartbeat = Number.NEGATIVE_INFINITY;

  constructor(options: { root?: string; state_root?: string; parent_kind?: "claude" | "cursor"; remote?: boolean; execution?: ParentManagerExecution;
    /** This process's identity, read ahead by an async caller on macOS. */
    own_process?: { pid: number; started_identity: string | null };
    dependencies?: Partial<ParentDeliveryDependencies> } = {}) {
    this.execution = options.execution;
    this.deps = { observe: observeAnywhere, answer: answerAnywhere, submit: submitParentAnswer,
      verify: verifyParent, processes: readProcessIdentities,
      sweepProcesses: options.dependencies?.processes ?? readProcessIdentitiesAsync, exists: processExists, childGone: deliveryChildGone, childCheckMs: 30_000,
      now: () => performance.now(), wall: () => Date.now(), ...options.dependencies,
      ...(options.execution ? { submit: options.execution.submit } : {}) };
    if (options.state_root !== undefined && !path.isAbsolute(options.state_root))
      throw new AitermError("PARENT_DELIVERY_STATE_INVALID: Cannot confirm the delivery storage location", 2);
    const ownProcess = options.own_process ?? this.deps.processes([process.pid]).find((entry) => entry.pid === process.pid);
    if (!ownProcess || ownProcess.started_identity === null) throw new AitermError("PARENT_DELIVERY_OWNER_UNKNOWN: Cannot identify the delivery process", 2);
    this.owner = { pid: process.pid, started_identity: ownProcess.started_identity, closed: false, removal_safe: true };
    // Choosing the default root and announcing the owner on it are one step under the migration lock: a sibling that
    // migrates in between would delete the root this process then keeps using.
    const roots = options.state_root === undefined ? defaultStateRoots() : null;
    const first = roots !== null && !stateBasePinned();
    const release = roots && (first || runtimeStateBase() !== roots.durableBase) ? acquireMigrationLock(roots) : null;
    try {
      if (first && release) migrateOrStampLocked(roots);
      let stateRoot = options.state_root ?? ensureStateRoot();
      // 別端末の子の記録はremote-で始まる保存場所へ分け、boundary.remoteを知らない旧版のreaderへ渡さない。
      const prefix = options.remote ? "remote-" : "";
      const directory = options.parent_kind === "claude" ? "claude-parent-deliveries"
        : options.parent_kind === "cursor" ? "cursor-parent-deliveries" : "parent-deliveries";
      // The base is chosen again at most once, and only by a process that has not pinned it (`first`): a pinned process keeps its root.
      let pass = 0;
      do {
        pass++;
        this.root = options.root ?? path.join(stateRoot, prefix + directory);
        // 旧版のCodex／Claude readerへ未知のparentを渡さない。公開照会と子の予約だけは保存場所を横断する。
        this.recordRoots = options.root ? [options.root] : [
          path.join(stateRoot, prefix + "parent-deliveries"),
          path.join(stateRoot, prefix + "claude-parent-deliveries"),
          path.join(stateRoot, prefix + "cursor-parent-deliveries"),
        ];
        this.active = path.join(this.root, "active");
        this.results = path.join(this.root, "results");
        this.claims = path.join(options.root ?? path.join(stateRoot, prefix + "parent-deliveries"), "claims");
        this.ownerDir = path.join(this.active, `${deliveryOwnerPrefix(this.owner)}${randomUUID()}`);
        fs.mkdirSync(this.ownerDir, { recursive: true, mode: 0o700 });
        fs.mkdirSync(this.results, { recursive: true, mode: 0o700 });
        fs.mkdirSync(this.claims, { recursive: true, mode: 0o700 });
        if (this.execution) writeExecutionCheckpoint(path.join(this.ownerDir, "owner.json"), this.owner);
        else writeJson0600(path.join(this.ownerDir, "owner.json"), this.owner);
        // Without the lock (its holder outlived the wait) the other process may have moved the old root while this owner was announced on it.
        // The lock was not taken: its holder may be committing its move of the old root, so wait for that before looking at the marker.
        if (pass === 1 && first && !release) waitForMigrationCommit(roots!);
        if (pass > 1 || !first || stateRoot === roots!.newRoot || !fs.existsSync(migratedFromMarker(roots!.newRoot, roots!.legacyRoot))) break;
        fs.rmSync(this.ownerDir, { recursive: true, force: true });
        stateRoot = ensureStateRoot();
      } while (true);
      if (options.state_root === undefined) pinStateBase(); // never switch roots under a running delivery owner
    } finally {
      release?.();
    }
    // MCPの再接続と旧process終了の順序が前後しても、終了したownerの記録を回収する。
    this.timer = setInterval(() => { void this.recover().catch((error) => this.reportServiceError(error)); }, 5_000);
    this.timer.unref();
    void this.recover().catch((error) => this.reportServiceError(error));
  }

  private reportServiceError(error: unknown): void {
    this.serviceError = error instanceof Error ? error : new Error(String(error));
    process.stderr.write("aiterm: PARENT_DELIVERY_STATE_UNAVAILABLE (check the delivery state)\n");
  }

  async prepare(parent: Parent): Promise<void> {
    if (this.closing) throw new AitermError("PARENT_DELIVERY_CLOSED: The MCP connection is closed", 2);
    if (this.serviceError) throw this.serviceError;
    await this.recover();
    await this.deps.verify(parent);
  }

  request(parent: Parent): {
    before_send: (boundary: DeliveryBoundary) => Promise<void>;
    result: () => ParentDeliveryReceipt | null;
    failed: (error: unknown) => void;
    wait_process: () => ReturnType<typeof cursorReceiveProcess> | null;
  } {
    parent = structuredClone(parent);
    const request = this.execution ? currentExecutionRequest() : null;
    const evidence = structuredClone(this.execution?.captureEndpointEvidence?.(parent));
    const source = parentSourceSchema.safeParse(evidence);
    if (source.success && JSON.stringify(source.data.request) !== JSON.stringify(request)) throw new ExecutionError("EXECUTION_CONFLICT");
    const capturedOwner = executionActorSchema.safeParse({ pid: this.owner.pid, started_identity: this.owner.started_identity });
    const originOwner = this.execution && capturedOwner.success && source.success && request?.kind === "mcp"
      && request.process_pid === capturedOwner.data.pid && request.process_started_identity === capturedOwner.data.started_identity
      && JSON.stringify(source.data.mcp_process) === JSON.stringify(capturedOwner.data) ? capturedOwner.data : null;
    let job: OwnedRecord | null = null;
    return {
      before_send: async (boundary) => {
        boundary = structuredClone(boundary);
        if (this.execution && (!request || boundary.remote)) throw new ExecutionError("EXECUTION_UNSUPPORTED");
        if (this.execution && (isClaude(parent) || isCursor(parent)) && typeof this.execution.prepareCompanion !== "function")
          throw new ExecutionError("EXECUTION_UNSUPPORTED");
        const key = deliveryKey(boundary.session_id, boundary.remote);
        const previous = this.registering.get(key) ?? Promise.resolve();
        const registration = previous.then(async () => {
          await this.beforeChange(key, true);
          const now = new Date().toISOString();
          const record: DeliveryRecord = { schema: "aiterm.parent-delivery.v1", delivery_id: randomUUID(),
            created_at: now, updated_at: now, parent, boundary, state: this.execution ? "unknown" : "waiting", text: null,
            child_outcome: null, child_turn_id: null, error: this.execution ? "PARENT_DELIVERY_PREPARING" : null, queued_submission_id: null,
            ...(this.execution ? { execution: { request: request!, ...(source.success ? { source_evidence: source.data } : {}) } } : {}) };
          const created: OwnedRecord = { record, file: path.join(this.ownerDir, `${record.delivery_id}.json`), controller: new AbortController() };
          let reservationStarted = false;
          const reserve = () => {
            if (originOwner) {
              // Same original process, in the original synchronous preparation
              // frame. Missing/reused/ambiguous native identity cannot stamp it.
              const snapshot: unknown = this.deps.processes([originOwner.pid]);
              if (snapshot && typeof (snapshot as { then?: unknown }).then === "function") {
                void Promise.resolve(snapshot).catch(() => undefined);
                throw new ExecutionError("EXECUTION_UNCONFIRMED");
              }
              const parsed = z.array(z.object({ pid: z.number().int().positive(), started_identity: z.string().nullable() })).safeParse(snapshot);
              const observed = parsed.success ? parsed.data.filter(row => row.pid === originOwner.pid) : [];
              if (observed.length !== 1 || observed[0].started_identity !== originOwner.started_identity)
                throw new ExecutionError("EXECUTION_UNCONFIRMED");
              record.execution!.origin_owner = structuredClone(originOwner);
            }
            reservationStarted = true;
            this.save(created);
            // Same-filesystem hard link claims this child atomically.
            try { fs.linkSync(created.file, path.join(this.claims, `${key}.json`)); }
            catch (error) {
              if (this.execution) {
                if ((error as NodeJS.ErrnoException).code === "EEXIST") {
                  const claim = recordSchema.parse(JSON.parse(fs.readFileSync(path.join(this.claims, `${key}.json`), "utf8")));
                  if (claim.delivery_id !== created.record.delivery_id) throw new ExecutionError("EXECUTION_BUSY");
                }
                this.checkpointFailure(created);
              }
              fs.unlinkSync(created.file);
              if ((error as NodeJS.ErrnoException).code === "EEXIST")
                throw new AitermError("PARENT_RESULT_PENDING: Another request owns saving the answer of the same child", 2);
              throw error;
            }
            if (this.execution) {
              try { syncExecutionDirectories(this.claims); }
              catch { this.checkpointFailure(created); }
            }
          };
          if (!this.execution) reserve();
          job = created;
          let bound = false;
          try {
            if (this.execution) withExecutionPreparation(boundary.session_id, reserve);
            if (this.execution) await this.execution.bind(record.delivery_id, request!, { launch: {
              session_id: boundary.session_id, launch_id: boundary.launch_id,
            }, boundary: { event_cursor: boundary.event_cursor, operation_id: boundary.operation_id, turn_id: null, steer_id: null } }, parent, evidence);
            if (this.execution) {
              bound = true;
              withExecutionPreparation(boundary.session_id, () => this.execution!.prepareCompanion?.(record.delivery_id, parent, evidence));
              withExecutionPreparation(boundary.session_id, () => {
                record.state = "waiting"; record.error = null; this.save(created);
              });
            } else {
              if (isClaude(parent)) bindClaudeParentDelivery(parent, record.delivery_id);
              if (isCursor(parent)) prepareCursorDelivery(parent, record.delivery_id);
            }
          } catch (error) {
            if (!reservationStarted) { job = null; throw error; }
            if (job.checkpointUnknown) throw error; // original paths/claim/graph remain diagnostic only
            if (bound || (this.execution && !(error instanceof ExecutionError && error.effect === "not_started"))) {
              // A lost bind/checkpoint response may already have persisted the
              // original graph binding. Untyped RPC fields are not proof that
              // nothing happened. Preserve references without replay or watch.
              job.record.state = "unknown";
              job.record.error = bound ? "PARENT_DELIVERY_PREPARATION_UNCONFIRMED" : "PARENT_DELIVERY_BIND_UNCONFIRMED";
              this.finish(job);
            } else {
              this.releaseClaim(job);
              fs.unlinkSync(job.file);
              if (this.execution) {
                try { syncExecutionDirectories(path.dirname(job.file)); }
                catch { this.checkpointFailure(job); }
              }
              job = null;
            }
            throw error;
          }
          this.jobs.set(record.delivery_id, job);
          this.watch(job);
        });
        this.registering.set(key, registration);
        try { await registration; }
        finally { if (this.registering.get(key) === registration) this.registering.delete(key); }
      },
      result: () => job ? receipt(job.record) : null,
      wait_process: () => job && isCursor(parent) ? cursorReceiveProcess(job.record.delivery_id) : null,
      failed: (error) => {
        if (!job || job.record.state !== "waiting") return;
        job.controller.abort();
        job.record.state = "unknown";
        job.record.error = `AGENT_DISPATCH_UNCONFIRMED: ${error instanceof Error ? error.message : String(error)}`;
        this.finish(job);
      },
    };
  }

  private save(job: OwnedRecord): void {
    job.record.updated_at = new Date().toISOString();
    if (this.execution || job.record.execution) {
      try { writeExecutionCheckpoint(job.file, job.record); }
      catch { this.checkpointFailure(job); }
    } else writeJson0600(job.file, job.record);
  }

  private checkpointFailure(job: OwnedRecord): never {
    job.checkpointUnknown = true;
    job.record.state = "unknown";
    job.record.error = "PARENT_DELIVERY_CHECKPOINT_UNCONFIRMED";
    const error = new ExecutionError("EXECUTION_STATE_UNAVAILABLE", "possible");
    this.reportServiceError(error);
    // Preserve a visible original record if possible. This is one diagnostic
    // write, not a replay of rename/link/unlink or a native operation. Failure
    // to persist it remains unavailable; never invent a missing owner file.
    try {
      const saved = readRecord(job.file);
      if (saved.delivery_id === job.record.delivery_id && JSON.stringify([saved.execution, saved.parent, saved.boundary])
        === JSON.stringify([job.record.execution, job.record.parent, job.record.boundary]))
        writeExecutionCheckpoint(job.file, job.record);
    } catch { /* preserve every visible path and the original uncertain state */ }
    throw error;
  }

  private moveRecord(job: OwnedRecord, destination: string): void {
    if (job.file === destination) return;
    const original = job.file;
    if (!(this.execution || job.record.execution)) { fs.renameSync(original, destination); job.file = destination; return; }
    const identity = fs.lstatSync(original, { bigint: true });
    try {
      fs.renameSync(original, destination);
      job.file = destination;
      syncExecutionDirectories(path.dirname(original), path.dirname(destination));
    } catch {
      // A syscall wrapper may lose its response after acting. Track only the
      // same inode at the destination; no retry or same-name substitution.
      try {
        const moved = fs.lstatSync(destination, { bigint: true });
        if (moved.dev === identity.dev && moved.ino === identity.ino) job.file = destination;
      } catch { /* the original path remains the diagnosis reference */ }
      this.checkpointFailure(job);
    }
  }

  private finish(job: OwnedRecord): void {
    const privateRecord = Boolean(this.execution || job.record.execution);
    const retainClaim = privateRecord && job.record.state === "unknown"
      && job.record.error === "PARENT_DELIVERY_CHECKPOINT_UNCONFIRMED";
    if (!privateRecord) this.releaseClaim(job);
    this.save(job);
    const destination = path.join(this.results, `${job.record.delivery_id}.json`);
    this.moveRecord(job, destination);
    if (privateRecord && !retainClaim) this.releaseClaim(job);
    this.jobs.delete(job.record.delivery_id);
  }

  private releaseClaim(job: OwnedRecord): void {
    const file = path.join(this.claims, `${boundaryKey(job.record.boundary)}.json`);
    try {
      const claim = JSON.parse(fs.readFileSync(file, "utf8"));
      // 回収済みrecordを復旧している間に始まった、次の依頼の予約は触らない。
      if (claim.delivery_id === job.record.delivery_id) {
        fs.unlinkSync(file);
        if (this.execution || job.record.execution) syncExecutionDirectories(this.claims);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        if (this.execution || job.record.execution) this.checkpointFailure(job);
        throw error;
      }
    }
  }

  private watch(job: OwnedRecord): void {
    const boundary = job.record.boundary;
    // A child that can no longer complete this boundary (replaced, gone, hibernated) ends the wait: before 0.70.42 it never did.
    const childStop = new AbortController();
    let gone: string | null = null, seen: string | null = null;
    const check = setInterval(() => {
      const reason = this.deps.childGone(boundary);
      if (reason && reason === seen) { gone = reason; childStop.abort(); }
      seen = reason;
    }, this.deps.childCheckMs);
    check.unref?.();
    job.task = (async () => {
      try {
        const completion = await this.deps.observe(boundary.session_id, {
          cursor: boundary.event_cursor, operation_id: boundary.operation_id,
          ...(boundary.input_id ? { input_id: boundary.input_id } : {}),
          timeout: Infinity, signal: AbortSignal.any([job.controller.signal, childStop.signal]), ...(boundary.remote ? { remote: boundary.remote } : {}),
        });
        await this.capture(job, completion);
      } catch (error) {
        if (job.controller.signal.aborted) return;
        await this.captureFailure(job, gone ? new AitermError(`PARENT_DELIVERY_CHILD_GONE: ${gone}`, 2) : error);
      } finally { clearInterval(check); }
    })().catch((error) => this.reportServiceError(error));
  }

  private async capture(job: OwnedRecord, completion: AgentWaitObservation): Promise<void> {
    if (job.capture) return job.capture;
    if (job.record.state !== "waiting") return;
    job.capture = (async () => {
      if (completion.launch_id !== job.record.boundary.launch_id || completion.session_id !== job.record.boundary.session_id)
        throw new AitermError("PARENT_DELIVERY_LAUNCH_CHANGED: The child's launch was replaced", 2);
      if (job.record.boundary.input_id && completion.input_id !== job.record.boundary.input_id)
        throw new AitermError("PARENT_DELIVERY_INPUT_CHANGED: The completion does not correspond to the original input", 2);
      // not_takenは差し込みを追う待ちだけが返す。親配送の待ちは差し込みを追わないので、来ない。
      if (completion.outcome === "running" || completion.outcome === "timeout" || completion.outcome === "not_taken") throw new AitermError("PARENT_DELIVERY_NOT_COMPLETED: Cannot confirm the child's completion", 2);
      const record = job.record;
      if (completion.failure) recordSchema.parse({ ...record, child_failure: completion.failure, child_turn_id: completion.turn_id });
      record.child_outcome = completion.outcome;
      record.child_turn_id = completion.turn_id;
      if (completion.failure) {
        record.child_failure = structuredClone(completion.failure);
        record.child_error_kind = completion.error_kind ?? null;
        record.child_vendor_session_id = completion.vendor_session_id;
      }
      if (completion.outcome === "done") {
        const answer = await this.deps.answer(record.boundary.session_id, { completion, operation_id: completion.operation_id, raw: true,
          ...(record.boundary.remote ? { remote: record.boundary.remote } : {}) });
        if (record.state !== "waiting") return;
        // 回答を空で終えたturnも完了として届ける。親が完了を知る手段はこの配送だけなので、本文の代わりに知らせを入れる。
        record.text = answer.text.trim() ? answer.text : "The child's turn completed, but the answer body was empty.";
      } else {
        record.text = completion.error ?? completion.rate_limit ?? "There is no answer because the child session was closed.";
      }
      record.state = "ready";
      this.save(job);
      this.releaseClaim(job); // answer is durable; execution metadata may await its original receipt
      try { await this.execution?.recordChildCompletion?.(record.delivery_id); }
      catch { /* retain genuine answer; the execution graph stays unconfirmed */ }
      // 次の依頼へ進める時点は本文保存まで。親の受付を待たせない。
      job.delivery = this.deliver(job).catch((error) => this.reportServiceError(error));
    })();
    return job.capture;
  }

  private async captureFailure(job: OwnedRecord, error: unknown): Promise<void> {
    if (job.record.state !== "waiting") throw error;
    job.record.child_outcome = "error";
    job.record.error = `AGENT_RESULT_UNAVAILABLE: ${error instanceof Error ? error.message : String(error)}`;
    job.record.text = job.record.error;
    job.record.state = "ready";
    this.save(job);
    await this.deliver(job);
  }

  private async deliver(job: OwnedRecord): Promise<void> {
    if (this.execution && this.serviceError) {
      job.record.state = "unknown";
      job.record.error = "PARENT_DELIVERY_CHECKPOINT_UNCONFIRMED";
      this.save(job);
      throw this.serviceError;
    }
    this.releaseClaim(job);
    job.record.state = "sending";
    this.save(job);
    try {
      const result = await this.deps.submit(job.record.parent, job.record.delivery_id, answerMessage(job.record));
      job.record.queued_submission_id = result.queued_submission_id;
      job.record.state = "submitted";
    } catch (error) {
      const known = error instanceof CodexDeliveryError || error instanceof ClaudeDeliveryError || error instanceof CursorDeliveryError;
      const executionUnknown = this.execution?.outcomeUnknown?.(error);
      job.record.state = executionUnknown === false || (executionUnknown == null && known && !error.outcome_unknown) ? "failed" : "unknown";
      job.record.error = error instanceof Error ? error.message : String(error);
    }
    this.finish(job);
  }

  /** 次の入力・closeより先に、既に完了した前の本文を確保する。keyは`deliveryKey`（この端末の子はsession名）。 */
  async beforeChange(key: string, requireCaptured = false): Promise<void> {
    if (this.serviceError) throw this.serviceError;
    for (const job of this.jobs.values()) {
      if (boundaryKey(job.record.boundary) !== key || job.record.state !== "waiting") continue;
      const boundary = job.record.boundary;
      const completion = await this.deps.observe(boundary.session_id, { cursor: boundary.event_cursor, operation_id: boundary.operation_id, timeout: 0,
        ...(boundary.input_id ? { input_id: boundary.input_id } : {}),
        ...(boundary.remote ? { remote: boundary.remote } : {}) });
      if (completion.outcome !== "running" && completion.outcome !== "timeout") {
        await this.capture(job, completion);
      }
      if (requireCaptured && job.record.state === "waiting") {
        throw new AitermError("PARENT_RESULT_PENDING: Completion and answer saving of the previous request are not finished", 2);
      }
    }
    // 別のMCP processが同じ子の回答を保存中なら、入力で記録を上書きしない。
    if (requireCaptured && this.records().some((record) => boundaryKey(record.boundary) === key && record.state === "waiting")) {
      throw new AitermError("PARENT_RESULT_PENDING: Answer saving of another request is not finished", 2);
    }
  }

  private files(): string[] {
    const files: string[] = [];
    for (const root of this.recordRoots) {
      const results = path.join(root, "results");
      if (fs.existsSync(results)) files.push(...fs.readdirSync(results).filter((name) => name.endsWith(".json")).map((name) => path.join(results, name)));
      const active = path.join(root, "active");
      if (!fs.existsSync(active)) continue;
      for (const owner of fs.readdirSync(active, { withFileTypes: true })) {
        if (!owner.isDirectory()) continue;
        const directory = path.join(active, owner.name);
        let names: string[];
        // 一覧を取った後に、回収が終了した持ち主の保存場所を消す事がある。
        try { names = fs.readdirSync(directory); }
        catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") continue; throw error; }
        files.push(...names.filter((name) => name !== "owner.json" && name.endsWith(".json")).map((name) => path.join(directory, name)));
      }
    }
    return files;
  }

  private records(): DeliveryRecord[] {
    const records: DeliveryRecord[] = [];
    for (const file of this.files()) {
      try { records.push(readRecord(file)); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    }
    return records;
  }

  status(key: string): ParentDeliveryReceipt[] {
    if (this.serviceError) throw this.serviceError;
    return this.records().filter((record) => boundaryKey(record.boundary) === key)
      .sort((a, b) => a.created_at.localeCompare(b.created_at)).map(receipt);
  }

  /** Explicit private read, including after service failure. It never calls
   * recover(), changes owner/claim files or grants clearance. No answer text. */
  async diagnoseClaim(keyInput: string) {
    const key = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).parse(keyInput);
    const claim = recordSchema.parse(JSON.parse(fs.readFileSync(path.join(this.claims, `${key}.json`), "utf8")));
    if (boundaryKey(claim.boundary) !== key || claim.boundary.remote) throw new ExecutionError("EXECUTION_CONFLICT");
    const references = (record: DeliveryRecord) => JSON.stringify([record.delivery_id, record.parent, record.boundary, record.execution]);
    const files = this.files().flatMap(file => {
      try { const record = readRecord(file); return record.delivery_id === claim.delivery_id ? [{ file, record }] : []; }
      catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
    });
    const matched = files.length === 1 && references(files[0].record) === references(claim);
    const record = matched ? files[0].record : null;
    let storageOwner: { pid: number; started_identity: string; closed: boolean } | null = null;
    if (matched && path.basename(path.dirname(path.dirname(files[0].file))) === "active") {
      try {
        const value = z.object({ pid: z.number().int().positive(), started_identity: z.string().min(1), closed: z.boolean() })
          .parse(JSON.parse(fs.readFileSync(path.join(path.dirname(files[0].file), "owner.json"), "utf8")));
        storageOwner = value;
      } catch { /* no current-manager owner fallback */ }
    }
    const missing: string[] = [];
    if (!matched) missing.push(files.length ? "owner_record_mismatched_or_ambiguous" : "owner_record_missing");
    if (!storageOwner) missing.push("storage_owner_unrecorded");
    // Location after a recovery is not original producer provenance. Report
    // the actual source actor from the saved request/proof separately.
    const recordedOrigin = matched ? record?.execution?.origin_owner ?? null : null;
    if (!recordedOrigin) missing.push("original_storage_owner_unproven");
    const ref = claim.execution?.request;
    const requestActor = ref?.kind === "mcp" ? { pid: ref.process_pid, started_identity: ref.process_started_identity } : null;
    const ownerMatchesActor = storageOwner && requestActor
      ? storageOwner.pid === requestActor.pid && storageOwner.started_identity === requestActor.started_identity : null;
    let graph: Awaited<ReturnType<NonNullable<ParentManagerExecution["diagnoseClaim"]>>> | null = null;
    let graphError: string | null = null;
    if (!claim.execution || !this.execution?.diagnoseClaim) missing.push("execution_diagnosis_unavailable");
    else {
      const boundary = claim.boundary;
      try {
        graph = await this.execution.diagnoseClaim(claim.delivery_id, structuredClone(claim.execution.request), {
          launch: { session_id: boundary.session_id, launch_id: boundary.launch_id },
          boundary: { event_cursor: boundary.event_cursor, operation_id: boundary.operation_id, turn_id: null, steer_id: null },
        }, structuredClone(claim.parent), structuredClone(claim.execution.source_evidence));
      } catch (error) {
        graphError = error instanceof ExecutionError ? error.code : "EXECUTION_UNCONFIRMED";
        missing.push("graph_diagnosis_unavailable");
      }
    }
    // Native status is a bounded diagnostic of THIS saved origin, never a
    // cleanup permit. Keep it separate from the storage owner after recovery.
    let originState: "unproven" | "unknown" | "matched" | "replaced" | "absent" = recordedOrigin ? "unknown" : "unproven";
    let observations = 0, absentObservations = 0;
    if (recordedOrigin) {
      const unchanged = () => {
        try {
          return JSON.stringify(recordSchema.parse(JSON.parse(fs.readFileSync(path.join(this.claims, `${key}.json`), "utf8")))) === JSON.stringify(claim)
            && JSON.stringify(readRecord(files[0].file)) === JSON.stringify(record);
        } catch { return false; }
      };
      if (!unchanged()) missing.push("origin_owner_reference_changed");
      else if (typeof this.execution?.observeOriginOwner !== "function") missing.push("origin_owner_observer_unavailable");
      else {
        const observe = this.execution.observeOriginOwner.bind(this.execution);
        const sample = () => {
          observations++;
          try {
            const value = observe(recordedOrigin.pid);
            if (value && typeof (value as { then?: unknown }).then === "function") {
              void Promise.resolve(value).catch(() => undefined); return null;
            }
            const parsed = z.discriminatedUnion("state", [
              z.object({ state: z.literal("present"), actor: executionActorSchema }).strict(),
              z.object({ state: z.literal("absent"), pid: executionActorSchema.shape.pid }).strict(),
              z.object({ state: z.literal("unknown"), pid: executionActorSchema.shape.pid }).strict(),
            ]).safeParse(value);
            if (!parsed.success) return null;
            const row = parsed.data;
            if ((row.state === "present" ? row.actor.pid : row.pid) !== recordedOrigin.pid) return null;
            if (row.state === "unknown") return null;
            if (row.state === "absent") absentObservations++;
            return row;
          } catch { return null; }
        };
        const first = sample(), second = sample();
        if (first && second && JSON.stringify(first) === JSON.stringify(second)) {
          if (first.state === "absent") originState = "absent";
          else originState = first.actor.started_identity === recordedOrigin.started_identity ? "matched" : "replaced";
        }
        if (!unchanged()) { originState = "unknown"; missing.push("origin_owner_reference_changed"); }
      }
      if (originState === "unknown") missing.push("origin_owner_native_unconfirmed");
    }
    return { delivery_id: claim.delivery_id, request: structuredClone(claim.execution?.request ?? null),
      claim: "present" as const, owner_record: matched ? "matched" as const : "unconfirmed" as const,
      record_state: record?.state ?? null, storage_owner: storageOwner,
      original_storage_owner: recordedOrigin ? "recorded" as const : "unproven" as const,
      recorded_origin_owner: structuredClone(recordedOrigin),
      origin_owner_native: { state: originState, observations, absent_observations: absentObservations },
      original_request_actor: requestActor, storage_owner_matches_request_actor: ownerMatchesActor,
      graph, graph_error: graphError, missing, clearance: "retained" as const, retry: "none" as const };
  }

  recover(): Promise<void> {
    if (this.recovering) return this.recovering;
    if (this.closing) return Promise.resolve();
    if (this.serviceError) return Promise.reject(this.serviceError);
    this.recovering = this.recoverOrphans().finally(() => { this.recovering = null; });
    return this.recovering;
  }

  /** 自分の保存場所の「生きている印」を新しくする。書けない回は次の回へ回す（印が古くなれば、相手は開始時刻で照合する）。 */
  private heartbeat(): void {
    const wall = this.deps.wall();
    if (this.closing || Math.abs(wall - this.lastHeartbeat) < OWNER_HEARTBEAT_MS) return;
    const file = path.join(this.ownerDir, OWNER_HEARTBEAT_FILE);
    try {
      const at = new Date(wall);
      try { fs.utimesSync(file, at, at); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        fs.writeFileSync(file, "", { mode: 0o600 });
        fs.utimesSync(file, at, at);
      }
      // The same cleaner that removes untouched files must not find the owner record old either.
      try { fs.utimesSync(path.join(this.ownerDir, "owner.json"), at, at); } catch { /* a record being rewritten: the next round */ }
      this.lastHeartbeat = wall;
    } catch { /* 次の回 */ }
  }

  private async recoverOrphans(): Promise<void> {
    this.heartbeat();
    // 生存を確かめる相手は、closeしていない他の持ち主だけ。居なければOSへ問い合わせない。
    // この処理は5秒おきに全MCP processで回る。processを起こして確かめると、MCP processの数の掛け算で端末を重くする
    // （Windowsで、23個のMCP processがPowerShellを毎秒4回起こしていた。2026-10-12）。
    const directories = fs.readdirSync(this.active, { withFileTypes: true })
      .filter((directory) => directory.isDirectory() && path.join(this.active, directory.name) !== this.ownerDir);
    const now = this.deps.now();
    const wall = this.deps.wall();
    const fate = new Map<string, OwnerFate>();
    const unverified: { name: string; pid: number; started_identity: string }[] = [];
    // 前の照合を覚えている持ち主。誰かを照合する回に、まとめて照合し直す。
    const remembered: { name: string; pid: number; started_identity: string }[] = [];
    for (const directory of directories) {
      let owner: Partial<Owner>;
      try { owner = JSON.parse(fs.readFileSync(path.join(this.active, directory.name, "owner.json"), "utf8")); }
      catch { continue; /* 形式の検査と失敗の扱いは下の回収で行う */ }
      if (owner?.closed !== false || !Number.isSafeInteger(owner.pid) || typeof owner.started_identity !== "string") continue;
      const pid = owner.pid as number;
      if (!this.deps.exists(pid)) { fate.set(directory.name, "gone"); continue; }
      const beat = ownerHeartbeatAt(path.join(this.active, directory.name));
      if (beat !== null && Math.abs(wall - beat) < OWNER_HEARTBEAT_FRESH_MS) { fate.set(directory.name, "alive"); continue; }
      const verified = this.verifiedOwners.get(directory.name);
      if (verified && verified.pid === pid && verified.started_identity === owner.started_identity
        && now - verified.at < OWNER_IDENTITY_RECHECK_MS) {
        fate.set(directory.name, verified.alive ? "alive" : "unverified");
        remembered.push({ name: directory.name, pid, started_identity: owner.started_identity });
      } else unverified.push({ name: directory.name, pid, started_identity: owner.started_identity });
    }
    if (unverified.length > 0) {
      // 覚えた時刻が持ち主ごとにずれると、1分の間に何度もprocessを起こす。照合する回は、全員を1回で照合し直して時刻を揃える。
      unverified.push(...remembered);
      const read = this.deps.sweepProcesses([...new Set(unverified.map((entry) => entry.pid))]);
      const processes = Array.isArray(read) ? read : await read;
      if (this.closing) return;
      for (const entry of unverified) {
        const row = processes.find((candidate) => candidate.pid === entry.pid);
        // pidは居ると出たのにprocess表に無いのは、照会の直前に終了したか、終了したprocessの名残
        // （Windowsでは、誰かがhandleを握っている間、終了したprocessのpidが空かず、権限の低いprocessからは「居るが開けない」と見える）。
        const state: OwnerFate = !row ? "vanished" : row.started_identity === null ? "unverified"
          : row.started_identity === entry.started_identity ? "alive" : "reused";
        fate.set(entry.name, state);
        // 終了と分かった持ち主は下で閉じるので、照合の結果を覚えない。
        if (state === "alive" || state === "unverified") {
          this.verifiedOwners.set(entry.name, { pid: entry.pid, started_identity: entry.started_identity, at: now, alive: state === "alive" });
        }
      }
    }
    for (const name of this.verifiedOwners.keys()) {
      const state = fate.get(name);
      if (state !== "alive" && state !== "unverified") this.verifiedOwners.delete(name);
    }
    // 記録を引き取り終えた、終了した持ち主の保存場所。残すと、回収のたびに全部を読み直す。
    const finished: string[] = [];
    // pidが無いと分かった、closeしていない持ち主。保存場所を消せない回は、閉じた事だけを書く。
    const goneOwners: { file: string; owner: Owner }[] = [];
    // owner.jsonの無い、古い保存場所。
    const abandoned: string[] = [];
    // 旧版は、読んでいる最中に他の持ち主の保存場所が消えると回収が止まる。印の無い持ち主が生きている間は消さない。
    let removalBlocked = false;
    for (const directory of directories) {
      const oldDir = path.join(this.active, directory.name);
      const ownerFile = path.join(oldDir, "owner.json");
      let owner: Owner;
      try { owner = JSON.parse(fs.readFileSync(ownerFile, "utf8")); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new AitermError("PARENT_DELIVERY_OWNER_INVALID: Cannot read the delivery owner record", 2);
        // 作っている途中の持ち主は版が分からない。
        if (ownerSetupInProgress(oldDir)) removalBlocked = true;
        else abandoned.push(oldDir);
        continue;
      }
      if (!Number.isSafeInteger(owner.pid) || typeof owner.started_identity !== "string" || typeof owner.closed !== "boolean") {
        throw new AitermError("PARENT_DELIVERY_OWNER_INVALID: Invalid format of the delivery owner", 2);
      }
      const state = fate.get(directory.name);
      // 生死を確かめた後に現れた持ち主は、次の回で扱う。生きている持ち主の記録は引き取らない。
      if (!owner.closed && (state === undefined || state === "alive")) {
        if (owner.removal_safe !== true) removalBlocked = true;
        continue;
      }
      if (!owner.closed && state === "unverified" && owner.removal_safe !== true) removalBlocked = true;
      let names: string[];
      try { names = fs.readdirSync(oldDir); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") continue; throw error; }
      for (const name of names.filter((name) => name !== "owner.json" && name.endsWith(".json"))) {
        const oldFile = path.join(oldDir, name);
        const file = path.join(this.ownerDir, name);
        // 元のpathが消えるrenameを使うため、同じ旧recordを二つのprocessで回収できない。
        let record: DeliveryRecord;
        try { record = readRecord(oldFile); }
        catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") continue; throw error; }
        const job: OwnedRecord = { record, file: oldFile, controller: new AbortController() };
        try { this.moveRecord(job, file); }
        catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") continue; throw error; }
        record = job.record = readRecord(job.file);
        if (record.execution && record.state === "unknown" && record.error === "PARENT_DELIVERY_CHECKPOINT_UNCONFIRMED") {
          // A new manager may archive the original diagnosis, but cannot
          // clear its uncertain claim by merely reconstructing the process.
          this.finish(job);
        } else if (record.execution && !this.execution) {
          record.state = "unknown";
          record.error = "PARENT_EXECUTION_ADAPTER_UNAVAILABLE";
          this.finish(job);
        } else if (record.state === "sending") {
          record.state = "unknown";
          record.error = "PARENT_DELIVERY_INTERRUPTED: The MCP process exited while sending the answer. No automatic resend was performed";
          this.finish(job);
        } else if (record.state === "waiting" || record.state === "ready") {
          try {
            if (this.execution) {
              if (!record.execution?.source_evidence || record.boundary.remote || typeof this.execution.verifyRecovery !== "function")
                throw new ExecutionError("EXECUTION_UNSUPPORTED");
              const boundary = record.boundary;
              const admitted = await this.execution.verifyRecovery(record.delivery_id, structuredClone(record.execution.request), {
                launch: { session_id: boundary.session_id, launch_id: boundary.launch_id },
                boundary: { event_cursor: boundary.event_cursor, operation_id: boundary.operation_id, turn_id: null, steer_id: null },
              }, structuredClone(record.parent), structuredClone(record.execution.source_evidence));
              if (admitted !== true) throw new ExecutionError("EXECUTION_UNCONFIRMED");
            }
            // Pending recovery must not be visible to beforeChange/capture;
            // those could otherwise bypass the awaited receipt admission.
            this.jobs.set(record.delivery_id, job);
            if (record.state === "waiting") this.watch(job);
            else {
              if (!this.execution) await this.deps.verify(record.parent);
              job.delivery = this.deliver(job).catch((error) => this.reportServiceError(error));
            }
          } catch (error) {
            record.state = this.execution ? "unknown" : "failed";
            record.error = error instanceof Error ? error.message : String(error);
            this.finish(job);
          }
        } else this.finish(job);
      }
      if (!owner.closed && (state === "reused" || state === "vanished")) {
        // 同じpidと開始時刻の組は二度と現れない。閉じた事にして、どの版の回収にも照合を繰り返させない。
        // 書けなかった時は次の回でもう一度照合する。配送には影響しない。
        const reason = state === "reused" ? "pid_reused" : "process_gone";
        try { writeJson0600(ownerFile, { ...owner, closed: true, closed_reason: reason } satisfies Owner); }
        catch { /* 次の回 */ }
        continue;
      }
      // 持ち主が自分で閉じた保存場所と、pidがもう無い持ち主の保存場所だけを消す。
      // 回収側が閉じた保存場所は、そのpidが空くまで残す。
      const ended = owner.closed ? owner.closed_reason === undefined || !this.deps.exists(owner.pid) : state === "gone";
      if (ended) finished.push(oldDir);
      if (!owner.closed && state === "gone") goneOwners.push({ file: ownerFile, owner });
    }
    if (removalBlocked) {
      // 消せない間も、終了した持ち主は閉じておく。pidの有無は見る側の権限で変わる事があり（ADR 0086）、
      // 閉じていない持ち主は、前の版の回収が照会の相手にし続ける。
      for (const { file, owner } of goneOwners) {
        try { writeJson0600(file, { ...owner, closed: true, closed_reason: "process_gone" } satisfies Owner); }
        catch { /* 次の回 */ }
      }
      return;
    }
    // 片付けの失敗は配送に影響しない。残った保存場所は次の回でもう一度消す。
    for (const directory of finished) {
      try { fs.rmSync(directory, { recursive: true, force: true }); } catch { /* 次の回 */ }
    }
    for (const directory of abandoned) {
      try { fs.rmdirSync(directory); } catch { /* 空でない、または既に無い */ }
    }
  }

  async close(): Promise<void> {
    // 閉じた後の保存場所は、記録を引き取った他の持ち主が消す。二度目のcloseは何も書かない。
    if (this.owner.closed) return;
    this.closing = true;
    clearInterval(this.timer);
    await this.recovering;
    await Promise.allSettled(this.registering.values());
    const jobs = [...this.jobs.values()];
    for (const job of jobs) if (job.record.state === "waiting") job.controller.abort();
    await Promise.all(jobs.map((job) => job.task));
    await Promise.all(jobs.map((job) => job.delivery));
    this.owner.closed = true;
    if (this.execution) writeExecutionCheckpoint(path.join(this.ownerDir, "owner.json"), this.owner);
    else writeJson0600(path.join(this.ownerDir, "owner.json"), this.owner);
  }
}
