#!/usr/bin/env node
import { createHash } from "node:crypto";
import { readProcessTableAhead, readProcessIdentitiesAsync } from "./process-runtime.js";
import { loadAgentMetadata } from "./agent-metadata-reader.js";
import { FORWARD_ID, forwardRemoteSchema, parseCompactArgument, remoteInputDescription, remoteInputSchema, terminalArgumentDescription, terminalArgumentSchema, type RemoteTarget, type TerminalArgument } from "./remote-contract.js";
import { boundTerminalTarget, bindTerminalSession, ensureForward, extractMcpHeaders, forwardStatus, storedIngress, ensureSeatForward, releaseForward, maintainSeatForwards, REMOTE_MINIMUM_VERSION, REMOTE_CLI_OPS_VERSION, ANTIGRAVITY_REMOTE_MINIMUM_VERSION,
  checkTerminalPlatform, closeEndsTerminalSeat, terminalRemoteTarget, unbindTerminalSession, versionAtLeast } from "./remote-terminal.js";
import { isAcpMachineSeat } from "./machine-seat.js";
import { terminalCwdFits } from "./remote-path.js";
import { launchEnvValue } from "./private-env.js";
import { registerAgentStop, relayedGoalOrigin, type StopDependencies } from "./agent-stop.js";
import { checkSettingsEnv } from "./settings-env.js";
import { AuthResponseError, authUiSchema, authBindingSchema, authResponseSchema } from "./agent-auth-ui.js";
import { configurationRequestSchema, configurationToolOutputSchema, applyConfigurationRequest, reconcileConfigurationRequest } from "./configure-request.js";
import { assertConfigurationKey, applyConfigurationLock, assertNoModelInput } from "./configuration-lock.js";
import { AitermError, AgentResumeUnavailableError, AgentResumeError, AgentResumePendingError, AgentResumeSecretsError, StreamLaunchMismatchError, launchInputRefusal } from "./errors.js";
/**
 * aiterm-mcp — AI が握るローカル永続端末を stdio MCP サーバとして公開する（Node/TS 版）。
 *
 * Linux/WSL2/mac/Windows native のローカルで動かし、握るのはローカル端末1個。リモートは
 * pty_send "ssh ..." で中に入る（ネスト）。バックエンドは tmux（Windows native は tmux CLI
 * 互換の psmux）。ロジックは core.ts に集約。
 *
 * 重要: stdio MCP は stdout が JSON-RPC 専用。診断は stderr/console.error のみ（console.log 禁止）。
 * 起動: npx -y aiterm-mcp（または mcp 登録のコマンドに同じ）。
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { readPrivateEnvLine, setPrivateEnv } from "./private-env.js";
import { consumedPrivateNames, postLaunchSchema, runPostLaunch, type PostLaunchResult } from "./post-launch.js";
import { IMAGE_CHUNK_BYTES, IMAGE_MAX_BYTES, imageReadRoots, putImage, readImage, readImagePiece, uploadImages, type PutResult } from "./remote-image.js";
import { withTerminalLaunchAction, withErrorCode, launchNeverStarted, launchNotStartedMeta, vendorLauncherMeta, ERROR_CODE_META } from "./terminal-launch-error.js";
import { distrustRemoteSendEffect, finalizePtySendError, type SendEffect } from "./send-effect.js";
import { watchSendIssuance, markNativeInputIssued } from "./tmux-runtime.js";
import { watchLoopStalls } from "./loop-stall-log.js";
import { readSeatTurnsOffLoop, observeSessionOffLoop } from "./seat-turns-worker.js";
import { createSeatWatches, type SeatWatchDeps } from "./seat-watch.js";
import { checkCallerApprove, parseCallerMcp, withoutReplaceKeys, type CallerLabel } from "./harnesses/caller-mcp.js";
import { CallToolRequestSchema, type JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { agentModelsResult } from "./model-catalog.js";
import { agentGoalWireResultSchema, agentGoalOutputSchema } from "./agent-goal-native-result.js";
import { agentGoalInputSchema, goalOriginFromHost, GOAL_ORIGIN_PRIVATE_ENV } from "./agent-goal.js";
import * as core from "./core.js";
import { runtimeErrorStoreDiagnostic } from "./runtime-error-store.js";
import { triggerRuntimeErrorReport } from "./runtime-error-report.js";
import { createRequire } from "node:module";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ParentDeliveryManager, deliveryKey } from "./parent-delivery.js";
import { failureObservationSchema } from "./parent-delivery-record.js";
import { acceptRemote, callRemoteTool, followFlagFor, observeRemoteAgentDone, remoteLabel, remoteWaitProcess, type BeforeIssue, type RemoteCallResult } from "./remote.js";
import { codexParentFromRequest, type CodexParent } from "./codex-parent-receiver.js";
import { claudeParentFromRequest, type ClaudeParent } from "./claude-parent-receiver.js";
import { parentDeliveryDiagnostic } from "./parent-hook-diagnostic.js";
import { defaultStateRoots, stateBasePinned } from "./state-root.js";
import { resolveStateRootAtStartup } from "./state-migration.js";
import { createRuntimeAdoption, RuntimeAdoptionError, type RuntimeAdoptionConfig, type RuntimeAdoption } from "./runtime-adoption.js";
import { cursorParentFromRequest, isCursorMcpClient, type CursorParent } from "./cursor-parent-receiver.js";
import { waitProcessCommandLine } from "./cursor-parent-receive.js";
import { INTERIM_RESULT_META_KEY, interimRequestFromMeta } from "./interim-words.js";
import { STEER_RESULT_META_KEY } from "./steer-follow.js";

// package.json の version を実行時に読み、MCP initialize で配るサーバ版と一致させる。
// createRequire を使うのは、import 属性 `with { type: "json" }` が Node 18.20+ 限定で
// engines "node >=18"（18.0〜18.19）を SyntaxError で壊し、旧 `assert` 構文は逆に Node 22 で
// 除去済み＝どちらの静的構文も 18〜22 全域を満たせないため（実行時 require が唯一全域で動く）。
const pkgRequire = createRequire(import.meta.url);
const pkg = pkgRequire("../package.json") as { version: string };

export const RUNTIME_ADOPTION_TOOL = "runtime_adoption";
// Ordinary tools declare outputSchema and SDK clients validate structuredContent even
// on isError, so their refusal is text-only; the control tool (no outputSchema) adds it.
function runtimeAdoptionFailure(e: unknown, structured = false) {
  const code = e instanceof RuntimeAdoptionError ? e.code : "RUNTIME_ADOPTION_UNAVAILABLE";
  return { content: [{ type: "text" as const, text: JSON.stringify({ error_code: code }) }], isError: true,
    ...(structured ? { structuredContent: { error_code: code } } : {}) };
}
/** Opt-in lifecycle control; absent from default tools/list. Generation/scope come from composition. */
function registerRuntimeAdoptionTool(server: McpServer, adoption: RuntimeAdoption): void {
  server.registerTool(RUNTIME_ADOPTION_TOOL, {
    description: "Host-only runtime generation lifecycle (aiterm.runtime-adoption.v1). Never stops seats.",
    inputSchema: {
      action: z.enum(["prepare", "activate", "status", "retire"]),
      job_id: z.string().optional(), expected: z.string().optional(),
      live: z.array(z.unknown()).max(32).optional(),
    },
  }, async (args) => {
    try {
      const result = args.action === "prepare" ? await adoption.prepare(args)
        : args.action === "activate" ? await adoption.activate(args)
        : args.action === "status" ? adoption.status(args) : await adoption.retire();
      return { content: [{ type: "text" as const, text: JSON.stringify(result) }], structuredContent: result as Record<string, unknown> };
    } catch (e) { return runtimeAdoptionFailure(e, true); }
  });
}

/** Constructor for isolated transport acceptance. Importing this module neither connects stdio nor runs diagnostics/reporters. */
export function createAitermServer(options: {
  // Authenticated host ingress supplies provenance. No tool argument can set it.
  goalOrigin?: (extra: { _meta?: unknown; requestId?: unknown }) => "user" | "automatic";
  // Trusted host composition only (never a tool argument). Absent = unchanged default server.
  runtimeAdoption?: RuntimeAdoptionConfig;
  // agent_stop's keys and goal pause: injectable for tests; the real ones when absent.
  stop?: StopDependencies;
  // Work that goes on after its request was answered (an expired or cancelled send). main() waits for it at stdin end.
  behind?: (work: Promise<unknown>) => void;
} = {}): McpServer {
const allowedProvidersSchema = z.array(z.string().min(1)).min(1).optional();
const server = new McpServer({ name: "aiterm", version: pkg.version });
// Assigned below once manager closure exists; the request wrapper only reads it.
let adoption: RuntimeAdoption | null = null;
// An early answer ends the handler, so retire and stdin end count the work itself.
const keepBehind = (work: Promise<unknown>) => { adoption?.track(work); options.behind?.(work); };
const goalOrigin = options.goalOrigin;
if (goalOrigin !== undefined && typeof goalOrigin !== "function") throw new Error("Invalid trusted goal provenance adapter");
// McpServerがtools/callのhandlerを置くのは最初のtool登録の時なので、その前に包む。
const setRequestHandler = server.server.setRequestHandler.bind(server.server) as (schema: unknown, handler: unknown) => void;
server.server.setRequestHandler = ((schema: unknown, handler: (request: unknown, extra: { _meta?: unknown }) => unknown) =>
  setRequestHandler(schema, schema !== CallToolRequestSchema ? handler : async (request: unknown, extra: { _meta?: unknown }) => {
    // Lifecycle control is not counted in its own drain; every other tool needs an active generation.
    if (adoption && (request as { params?: { name?: unknown } })?.params?.name !== RUNTIME_ADOPTION_TOOL) {
      try { adoption.admit(); } catch (e) { return runtimeAdoptionFailure(e); }
      return await adoption.track(handleTool(handler, request, extra));
    }
    return await handleTool(handler, request, extra);
  })) as typeof server.server.setRequestHandler;
const stalls = watchLoopStalls();
async function handleTool(handler: (request: unknown, extra: { _meta?: unknown }) => unknown, request: unknown, extra: { _meta?: unknown }) {
    const called = (request as { params?: { name?: unknown; arguments?: { session_id?: unknown; session_name?: unknown } } } | null)?.params;
    const ended = stalls.note(called?.name, called?.arguments?.session_id ?? called?.arguments?.session_name);
    try { return await answerTool(handler, request, extra); } finally { ended(); }
}
async function answerTool(handler: (request: unknown, extra: { _meta?: unknown }) => unknown, request: unknown, extra: { _meta?: unknown }) {
    // Every tool reads or writes state, so it waits for the startup to settle the state root; initialize, tools/list and ping do not.
    const ready = ensureStartup?.() ?? startupReady;
    if (ready && (request as { params?: { name?: unknown } })?.params?.name !== RUNTIME_ADOPTION_TOOL) await ready;
    let result = await handler(request, extra) as { isError?: boolean; content?: { type: string; text?: string }[] } | undefined;
    const params = (request as { params?: { name?: string; arguments?: { session_id?: unknown } } } | null)?.params;
    if (params?.name === "pty_send") result = finalizePtySendError(result, params.arguments?.session_id,
      result?.content?.[0]?.text?.includes("Input validation error") ? "not_started" : "possible");
    return result;
}
let startupReady: Promise<void> | null = null;
let closing = false;
// Starts this server's startup when it is active; a tool call can arrive before notifications/initialized has started it.
let ensureStartup: (() => Promise<void> | null) | null = null;
let parentDelivery: ParentDeliveryManager | null = null;
// 別端末の子の配送。記録の保存場所を分けるため、この端末の子とは別のmanagerにする。
let remoteParentDelivery: ParentDeliveryManager | null = null;
type DeliveryRequest = ReturnType<ParentDeliveryManager["request"]>;

function deliveryParentKind(clientName: string | undefined): "claude" | "cursor" | undefined {
  if (clientName === "claude-code") return "claude";
  if (isCursorMcpClient(clientName)) return "cursor";
  return undefined;
}

/** macOS: this process's identity, read without blocking before the first delivery manager is built. Elsewhere the manager reads it. */
let ownProcessRead: { pid: number; started_identity: string | null } | undefined;
async function ownDeliveryProcess(): Promise<typeof ownProcessRead> {
  if (process.platform !== "darwin") return undefined;
  return ownProcessRead ??= (await readProcessIdentitiesAsync([process.pid])).find(row => row.pid === process.pid);
}

async function deliveryForRequest(extra: { _meta?: unknown }, remote = false): Promise<DeliveryRequest | null> {
  const clientName = server.server.getClientVersion()?.name;
  const parent: CodexParent | ClaudeParent | CursorParent | null = codexParentFromRequest(clientName, extra._meta) ?? claudeParentFromRequest(clientName, extra._meta) ?? cursorParentFromRequest(clientName);
  if (!parent) return null;
  const own_process = await ownDeliveryProcess();
  const manager = remote
    ? (remoteParentDelivery ??= new ParentDeliveryManager({ parent_kind: deliveryParentKind(clientName), remote: true, own_process }))
    : (parentDelivery ??= new ParentDeliveryManager({ parent_kind: deliveryParentKind(clientName), own_process }));
  await manager.prepare(parent);
  return manager.request(parent);
}

function deliveryIdLine(delivery: DeliveryRequest | null): string {
  const id = delivery?.result()?.delivery_id;
  if (!id) return "";
  // Cursor CLIのmodelはtool結果のstructuredContentを見ないので、idle中に受け取る背景コマンドも本文に書く。
  const wait = delivery?.wait_process();
  return `\ndelivery_id=${id}` + (wait ? `\nwait_process (start in the background before ending your turn): ${waitProcessCommandLine(wait)}` : "");
}

function completionWait(delivery: DeliveryRequest | null, session: string, eventCursor: number | null, launchId?: string, inputId?: string): { wait_process: ReturnType<typeof core.agentWaitProcess> | null; wait_command: string | null } {
  if (eventCursor === null) return { wait_process: null, wait_command: null };
  if (delivery) return { wait_process: delivery.wait_process(), wait_command: null };
  return { wait_process: core.agentWaitProcess(session, eventCursor, { launchId, inputId }), wait_command: `aiterm-wait --session ${session} --cursor ${eventCursor}` + (inputId ? ` --input ${inputId}` : "") };
}

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean; structuredContent?: Record<string, unknown>; _meta?: Record<string, unknown> };

/**
 * dispatch 系の説明で共有する非ブロック規範。tool description は registerTool 時＝initialize 前に
 * 固定されるため親ホストを名指しできない（ホスト別の具体形は receipt 側が core.agentWaitLaunchForm で出す）。
 * ここでは「待つな」を断定形で先に置き、foreground 実行の禁止までを説明の側に含める。
 */
const NON_BLOCKING_RULE =
  "A dispatched child can be fire-and-forget: the parent does not wait here. " +
  "Aiterm automatically delivers the answer body to Codex parents and Claude Code parents. When parent_delivery is present, neither starting a wait nor the usual answer retrieval is needed. The parent continues working or ends its turn. " +
  "Cursor parents get parent_delivery and wait_process. If you keep working, the answer is injected into your next tool result; if you start wait_process in the background before ending your turn, a completion that happens while idle also wakes you. Polling and pty_read(agent_transcript:true) are unnecessary. " +
  "Other parents receive the completion notification by passing the receipt's `wait_process.executable` and `wait_process.args` as is to a separate process API that does not block the parent's turn, " +
  "and only for PowerShell 7 Start-Process, pass `windows_start_process_argument_list` as a single string. " +
  `Treat exit as the completion notification (${core.AITERM_WAIT_OUTCOME_NOTE}. No polling needed). ` +
  "`wait_command` is a human-readable compatibility display; do not use it at the process boundary. Do not block the parent's turn with foreground execution. ";

const waitProcessOutputSchema = z
  .object({
    executable: z.string(),
    args: z.array(z.string()),
    windows_start_process_argument_list: z.string().nullable(),
  })
  .nullable();

const parentDeliveryOutputSchema = z.object({
  delivery_id: z.string(), state: z.enum(["waiting", "ready", "sending", "submitted", "failed", "unknown"]),
  child_outcome: z.enum(["done", "closed", "rate_limited", "error"]).nullable(),
  child_turn_id: z.string().nullable(), queued_submission_id: z.string().nullable(), error_code: z.string().nullable(),
  child_failure: failureObservationSchema.optional(), child_error_kind: z.string().nullable().optional(), child_vendor_session_id: z.string().nullable().optional(),
});

/** configure-reconcile.md: the Claude picker's refusal code, and whether a launch with the model could apply it. */
function configureErrorMeta(e: unknown): { _meta?: Record<string, unknown> } {
  const refusal = e instanceof AitermError ? e.configureRefusal : undefined;
  return refusal ? { _meta: { "aiterm/configure_error": { code: refusal.code, relaunch: refusal.relaunch } } } : {};
}
function ok(s: string): ToolResult {
  return { content: [{ type: "text", text: s }] };
}
function fail(e: unknown): ToolResult {
  return withErrorCode(failResult(e));
}
function failResult(e: unknown): ToolResult {
  const msg = e instanceof Error ? e.message : String(e);
  if (e instanceof AgentResumeUnavailableError) return { content: [{ type: "text", text: "aiterm: " + msg }], isError: true,
    _meta: { "aiterm/resume_unavailable": { ...e.resumeUnavailable } } };
  // Typed failures outside a tool's declared outputSchema go in _meta, never structuredContent: a client that listed the
  // tools validates structuredContent against the success outputSchema even on isError -> -32602, code lost (Kiro, 2026-11-13).
  const typed = (key: string, payload: { code: string; [field: string]: unknown }): ToolResult => ({ content: [{ type: "text", text: "aiterm: " + msg }], isError: true,
    _meta: { [key]: payload, [ERROR_CODE_META]: { schema: "aiterm.error-code.v1", code: payload.code } } });
  if (e instanceof AgentResumeSecretsError) return typed("aiterm/resume_secrets", { ...e.resumeSecrets });
  if (e instanceof AgentResumePendingError) return typed("aiterm/resume_pending", { ...e.resumePending });
  if (e instanceof AgentResumeError) return typed("aiterm/resume_error", { ...e.resumeFailure });
  if (e instanceof StreamLaunchMismatchError) return typed("aiterm/stream_error", {
    schema: "aiterm.stream-error.v1", code: "STREAM_LAUNCH_MISMATCH", effect: "not_started",
    session_id: e.session_id, expected_launch_id: e.expected_launch_id, current_launch_id: e.current_launch_id,
  });
  const sendFailure = e instanceof AitermError ? e.sendFailure : undefined;
  if (sendFailure) return typed("aiterm/send_error", { ...sendFailure, wait_process: sendFailure.event_cursor !== null && sendFailure.input_ref
    ? core.agentWaitProcess(sendFailure.session_id, sendFailure.event_cursor, { launchId: sendFailure.launch_id }, sendFailure.input_ref) : null });
  const configurationFailure = e instanceof Error ? (e as AitermError).configurationFailure : undefined;
  if (configurationFailure) return {
    content: [{ type: "text", text: "aiterm: " + msg }], isError: true,
    structuredContent: { ...configurationFailure }, ...configureErrorMeta(e),
  };
  if (e instanceof AitermError && e.refusalCode) return { content: [{ type: "text", text: "aiterm: " + msg }], isError: true,
    _meta: { [ERROR_CODE_META]: { schema: "aiterm.error-code.v1", code: e.refusalCode } } };
  if (e instanceof AitermError && e.vendorLauncher) return { content: [{ type: "text", text: "aiterm: " + msg }], isError: true,
    _meta: vendorLauncherMeta(e.vendorLauncher, e.launchNotStarted !== undefined) };
  if (e instanceof AitermError && e.launchNotStarted) return { content: [{ type: "text", text: "aiterm: " + msg }], isError: true,
    _meta: launchNotStartedMeta(e.launchNotStarted.harness, e.launchNotStarted.phase, e.launchNotStarted.code, e.launchNotStarted.action, e.launchNotStarted.startup_screen_excerpt) };
  return { content: [{ type: "text", text: "aiterm: " + msg }], isError: true };
}

/**
 * 監視・自動化向けの read-only 診断。JSON の field は意図的に allowlist 制で、絶対 path、環境変数、
 * token、コマンド本文、PTY 出力、raw log、認証状態を公開しない。
 */
async function factoryDiagnostics(format: "v1" | "v2" = "v1"): Promise<string> {
  const ptyList = core.readOnlyPtyListDiagnostic(undefined, format === "v2");
  const claude = core.harnessLauncherDiagnostic("claude");
  const codex = core.harnessLauncherDiagnostic("codex");
  const grok = core.harnessLauncherDiagnostic("grok");
  const cursor = core.harnessLauncherDiagnostic("cursor");
  const antigravity = core.harnessLauncherDiagnostic("antigravity");
  const runtimeErrors = await runtimeErrorStoreDiagnostic();
  const overall = ptyList.status === "unverified" || runtimeErrors.status === "unverified" ? "unverified" : "ready";
  return JSON.stringify({
    diagnostic_schema: format === "v2" ? "aiterm-mcp.factory-diagnostics.v2" : "aiterm-mcp.factory-diagnostics.v1",
    version: pkg.version,
    overall,
    mcp: { transport: "stdio", initialize: "ready", tool_call: "ready" },
    pty_list: { access: "read_only", ...ptyList, ...(format === "v2" ? { timeout_ms: 5000 } : {}) },
    runtime_error_store: runtimeErrors,
    vendor_dependencies: {
      claude: {
        status: claude,
        optional: true,
        required_for: ["claude_agent"],
      },
      codex: {
        status: codex,
        optional: true,
        required_for: ["codex_agent"],
      },
      grok: {
        status: grok,
        optional: true,
        required_for: ["grok_agent"],
      },
      cursor: {
        status: cursor,
        optional: true,
        required_for: ["agent_launch"],
      },
      antigravity: {
        status: antigravity,
        optional: true,
        required_for: ["agent_launch"],
      },
    },
  });
}

/**
 * 別端末への中継。remoteを受けたtoolは、同じtoolを現地のAitermへSSH越しにそのまま呼ぶ。
 * 接続情報は呼び出しごとに受け取り、Aitermは保存・管理しない。
 */
const remoteInputField = remoteInputSchema.optional().describe(remoteInputDescription);
// Every other tool advertises a compact reference; its handler parses with the full remoteInputSchema (remote-terminal.md).
const remoteCompactField = z.record(z.string(), z.unknown()).optional().describe("Remote SSH target (same schema as agent_launch.remote).");
const terminalCompactField = z.record(z.string(), z.unknown()).optional().describe("Registered terminal target (same schema as agent_launch.terminal): the terminal registry's value, copy it unchanged; give cwd in the same call.");

function remoteNote(target: RemoteTarget, result: RemoteCallResult): { type: "text"; text: string } {
  return { type: "text", text: `remote=${remoteLabel(target)} remote_aiterm=${result.remote_version ?? "unknown"}` };
}

/** Another machine's process command is never handed to a caller to run (remote-terminal.md): every wait_process / wait_command is emptied. */
function withoutRemoteCommands(value: any): any {
  if (Array.isArray(value)) return value.map(withoutRemoteCommands);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) =>
    [key, key === "wait_process" || key === "wait_command" ? null : withoutRemoteCommands(item)]));
}

function remoteMeta(result: RemoteCallResult): any {
  if (!result._meta) return undefined;
  const text: string = (result.content.find(item => item.type === "text") as { text?: string } | undefined)?.text ?? "";
  return distrustRemoteSendEffect(withoutRemoteCommands(result._meta), text);
}

/** The remote result as this tool's own (DESIGN.md 別端末の子). `local` holds the fields this machine builds itself. */
function remoteResult(target: RemoteTarget, result: RemoteCallResult, local?: Record<string, unknown>): any {
  const structuredContent = result.structuredContent ? { ...withoutRemoteCommands(result.structuredContent), ...local } : undefined;
  const meta = remoteMeta(result);
  return {
    content: [...result.content, remoteNote(target, result)],
    ...(structuredContent ? { structuredContent } : {}),
    ...(result.isError ? { isError: true } : {}),
    ...(meta ? { _meta: meta } : {}),
  };
}

// Values from another machine that go into a local command or local state.
const remoteCursor = (value: unknown): number | null => Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : null;
const remoteInputId = (value: unknown): string | undefined => typeof value === "string" && /^[a-f0-9]{32}$/.test(value) ? value : undefined;

// Sends forwarded to one terminal seat leave this process one at a time, as local seats do under withAgentSendLock.
// Process-local only: other processes forwarding to the same seat are the caller's to order (0.63.12).
const remoteSeatOrder = new Map<string, Promise<void>>();
function inRemoteSeatOrder<T>(target: RemoteTarget, session: unknown, run: () => Promise<T>): Promise<T> {
  const key = `${remoteLabel(target)}\0${String(session)}`;
  const mine = (remoteSeatOrder.get(key) ?? Promise.resolve()).then(run);
  const tail = mine.then(() => {}, () => {});
  remoteSeatOrder.set(key, tail);
  void tail.then(() => { if (remoteSeatOrder.get(key) === tail) remoteSeatOrder.delete(key); });
  return mine;
}

async function forwardRemote(target: RemoteTarget, name: string, args: Record<string, unknown>, extra?: any): Promise<any> {
  return remoteResult(target, await callRemoteTool(target, name, args, undefined, undefined, extra?._meta, undefined, undefined, extra?.signal));
}

type RemoteToolHandler = (target: RemoteTarget, args: any, extra: any) => Promise<any>;

function registerRemoteAwareTool(name: string, config: any, handler: (args: any, extra: any) => Promise<any>,
  remoteHandler: RemoteToolHandler = remoteToolHandler(name)): void {
  (server.registerTool as any)(name, { ...config, inputSchema: { ...config.inputSchema, remote: remoteCompactField } },
    async ({ remote, ...args }: any, extra: any) => {
      // Whether this call reached an input effect (local keys, machine append, or the remote pty_send).
      const sending = { issued: false };
      // Every pty_send error leaves here, so each carries the typed error code and send effect.
      const answer = (result: any, floor: SendEffect) => name === "pty_send" ? finalizePtySendError(result, args.session_id, floor) : result;
      return watchSendIssuance(sending, async () => {
        try {
          // A terminal seat is addressed by session alone, like a local one (remote-terminal.md T2).
          const target = remote ? acceptRemote(parseCompactArgument(remoteInputSchema, remote, "remote")) : boundTerminalTarget(args.session_id);
          if (!target) return await handler(args, extra);
          const result = await remoteHandler(target, args, extra);
          if (name === "pty_close" && !remote && closeEndsTerminalSeat(args, result)) {
            // The seat is closed whatever happens to the map: the answer stays the close's.
            try { unbindTerminalSession(args.session_id); }
            catch (e) { process.stderr.write(`aiterm: the binding of the closed session was not removed: ${(e as Error).message}\n`); }
          }
          return answer(remote ? result : withErrorCode(result), "possible");
        } catch (e) {
          return answer(fail(e), (e as AitermError | null)?.sendEffect ?? (sending.issued ? "possible" : "not_started"));
        }
      });
    });
}

/** 配送の登録や事前確保が要るtoolだけ専用の中継にし、他は同じtoolをそのまま現地へ呼ぶ。 */
function remoteToolHandler(name: string): RemoteToolHandler {
  switch (name) {
    case "agent_configure": return async (target, args, extra) => {
      // Older remote servers strip unknown input fields and could apply without tracking.
      if (args.request || args.action === "reconcile") throw new Error("REMOTE_UNSUPPORTED: tracked configuration requires the exact local connection; not issued");
      return forwardRemote(target, name, args, extra);
    };
    case "stream_read": case "stream_send": return async (target, args, extra) => {
      // Check the server that will receive the write. The pty_list probe uses a different SSH lane.
      const minimumVersion = name === "stream_send" && args.expected_launch_id !== undefined
        ? MACHINE_STREAM_LAUNCH_MINIMUM_VERSION : MACHINE_INTERFACE_MINIMUM_VERSION;
      return remoteResult(target, await callRemoteTool(target, name, args, undefined, undefined, extra?._meta, minimumVersion, undefined, extra?.signal));
    };
    case "agent_wait": return async (target, args, extra) => {
      const waitTimeout = Math.max(60_000, (typeof args.wait_ms === "number" ? args.wait_ms : 30_000) + 60_000);
      return remoteResult(target, await callRemoteTool(target, name, args, waitTimeout, undefined, extra?._meta, AGENT_WAIT_MINIMUM_VERSION, undefined, extra?.signal));
    };
    case "agent_auth": return async (target, args, extra) => {
      const minimumVersion = args.action === "input"
        ? AGENT_AUTH_LIVE_PTY_MINIMUM_VERSION
        : args.action === "logout"
        ? AGENT_AUTH_LOGOUT_MINIMUM_VERSION
        : (args.action === "respond" || (args.action === "start" && args.relogin === true && String(args.harness ?? "").startsWith("antigravity")))
          ? AGENT_AUTH_WIN_RESPOND_MINIMUM_VERSION
          : undefined;
      return remoteResult(target, await callRemoteTool(target, name, args, undefined, undefined, extra?._meta, minimumVersion, undefined, extra?.signal));
    };
    case "pty_read": return async (target, args, extra) => remoteResult(target,
      await callRemoteTool(target, name, args, undefined, undefined, extra?._meta, undefined, undefined, extra?.signal));
    case "pty_send": return sendRemote;
    case "image_read": return readRemoteImage;
    case "pty_close": return async (target, args, extra) => {
      await remoteParentDelivery?.beforeChange(deliveryKey(args.session_id, target));
      return forwardRemote(target, name, args, extra);
    };
    case "pty_observe": return async (target, args, extra) => {
      const result = await forwardRemote(target, name, args, extra);
      if (!remoteParentDelivery || !result.structuredContent) return result;
      return { ...result, structuredContent: { ...result.structuredContent, parent_deliveries: remoteParentDelivery.status(deliveryKey(args.session_id, target)) } };
    };
    case "claude_turn": return async (target, args, extra) => {
      if (args.action === "issue") throw new core.AitermError("REMOTE_UNSUPPORTED: issuing a claude_turn on another machine is not supported. Use pty_send", 2);
      return forwardRemote(target, name, args, extra);
    };
    default: return (target, args, extra) => forwardRemote(target, name, args, extra);
  }
}

/** The terminal's `image_put` for each image (in pieces over 5 MiB); the paths there replace the caller's (remote-terminal.md R23). */
async function uploadRemoteImages(target: RemoteTarget, images: string[], signal?: AbortSignal): Promise<string[]> {
  const unsupported = () => new AitermError("REMOTE_IMAGE_UNSUPPORTED: the terminal's Aiterm has no image_put (needs 0.70.96 or later). Nothing was typed.", 2);
  return uploadImages(images, async (args): Promise<PutResult> => {
    let result: RemoteCallResult;
    try { result = await callRemoteTool(target, "image_put", args, 600_000, undefined, undefined, undefined, undefined, signal); }
    catch (error) {
      // A terminal older than 0.70.96 has no such tool.
      const message = String(error instanceof Error ? error.message : error);
      if (/image_put/.test(message) && /not found|unknown tool|method not found/i.test(message)) throw unsupported();
      throw error;
    }
    const text = result.content.find(item => item.type === "text")?.text ?? "";
    if (result.isError || !result.structuredContent) {
      if (/image_put/i.test(text) && /not found|unknown tool/i.test(text)) throw unsupported();
      throw new AitermError(text.replace(/^aiterm: /, "") || "IMAGE_UPLOAD_FAILED: the terminal did not store the image", 2);
    }
    return result.structuredContent as PutResult;
  });
}

/** `image_read` on a terminal seat: the image comes in pieces under the message cap and is handed on as one MCP image (remote-terminal.md R24). */
async function readRemoteImage(target: RemoteTarget, args: any, extra: any): Promise<any> {
  if (args.length !== undefined) return forwardRemote(target, "image_read", args, extra); // the caller asked for a piece itself
  const first = await callRemoteTool(target, "image_read", { session_id: args.session_id, path: args.path, offset: 0, length: IMAGE_CHUNK_BYTES }, 600_000, undefined, extra?._meta, undefined, undefined, extra?.signal);
  const head = first.structuredContent as { chunk_base64?: unknown; total_bytes?: number; mime_type?: string; path?: string; sha256?: string } | undefined;
  // An error, or a terminal on 0.70.96 that answered the whole image in one message: unchanged.
  if (first.isError || typeof head?.chunk_base64 !== "string") return remoteResult(target, first);
  if (!Number.isSafeInteger(head.total_bytes) || head.total_bytes! > IMAGE_MAX_BYTES)
    throw new AitermError(`IMAGE_TOO_LARGE: an image is at most ${IMAGE_MAX_BYTES} bytes`, 2);
  const pieces = [Buffer.from(head.chunk_base64, "base64")];
  let have = pieces[0]!.length;
  while (have < head.total_bytes!) {
    const next = await callRemoteTool(target, "image_read", { session_id: args.session_id, path: args.path, offset: have, length: IMAGE_CHUNK_BYTES }, 600_000, undefined, extra?._meta, undefined, undefined, extra?.signal);
    const piece = (next.structuredContent as { chunk_base64?: unknown } | undefined)?.chunk_base64;
    if (next.isError || typeof piece !== "string") return remoteResult(target, next);
    const bytes = Buffer.from(piece, "base64");
    if (bytes.length === 0) throw new AitermError("IMAGE_NOT_FOUND: the terminal's file changed while it was read", 2);
    pieces.push(bytes); have += bytes.length;
  }
  const whole = Buffer.concat(pieces);
  if (whole.length !== head.total_bytes || createHash("sha256").update(whole).digest("hex") !== head.sha256)
    throw new AitermError("IMAGE_NOT_FOUND: the terminal's file changed while it was read", 2);
  return remoteResult(target, { content: [{ type: "image" as any, data: whole.toString("base64"), mimeType: head.mime_type } as any, { type: "text", text: `${head.path} ${head.mime_type} ${whole.length} bytes` }],
    structuredContent: { schema: "aiterm.image-read.v1", session_id: args.session_id, path: head.path, mime_type: head.mime_type, bytes: whole.length, sha256: head.sha256 },
    remote_version: first.remote_version });
}

async function sendRemote(target: RemoteTarget, args: any, extra: any): Promise<any> {
  const gate = new core.SendGate(String(args.session_id), core.sendLimitMs(extra?._meta?.["aiterm/send_limit_ms"]), extra?.signal);
  const work = relaySend(target, args, extra, gate);
  keepBehind(work);
  return gate.answer(work);
}

async function relaySend(target: RemoteTarget, args: any, extra: any, gate: core.SendGate): Promise<any> {
  if (args.image && args.image.length > 0) args = { ...args, image: await uploadRemoteImages(target, args.image, extra?.signal) };
  // 現地が古い版だと、知らない引数として前置きだけが黙って落ちる。届く形を確かめられるまで通さない。
  if (args.preface !== undefined) throw new core.AitermError("REMOTE_PREFACE_UNSUPPORTED: preface to another machine is not supported. No text was sent.", 2);
  const key = deliveryKey(args.session_id, target);
  const delivery = args.force ? null : await deliveryForRequest(extra, true);
  // 終わった依頼の回答は送る前に保存する。実行中の依頼は残る。現地が差し込みを選べばその依頼が回答を受け取る。
  if (delivery) await remoteParentDelivery!.beforeChange(key);
  const result = await inRemoteSeatOrder(target, args.session_id, () => {
    // A send that expired or was cancelled while it waited its turn has sent nothing.
    gate.check();
    // Issued only as tools/call is written: a failed shell probe or SSH connect before it has sent nothing.
    return callRemoteTool(target, "pty_send", args, undefined, undefined, extra?._meta, undefined, undefined, extra?.signal, () => {
      const left = gate.write();
      markNativeInputIssued();
      return { "aiterm/send_limit_ms": left };
    });
  });
  const structured = result.structuredContent as any;
  if (structured?.wait_process && (structured.mode === "agent_steer" || result.isError)) return relaySteerWait(target, args.session_id, result);
  if (result.isError || !structured || structured.mode !== "agent_dispatch") return remoteResult(target, result);
  try {
    // 現地がdispatchを選んだのは子がidleだった時なので、前の依頼はもう保存できる。残っていれば登録しない。
    if (delivery) await remoteParentDelivery!.beforeChange(key, true);
    const cursor = remoteCursor(structured.event_cursor);
    if (delivery && cursor !== null) await registerRemoteDelivery(delivery, target, args.session_id, cursor, null, remoteInputId(structured.input_id));
  } catch (e) {
    delivery?.failed(e);
    return fail(new Error(`Dispatch to the other machine succeeded, but answer delivery could not be registered: ${e instanceof Error ? e.message : String(e)}`));
  }
  const waited = await remoteCompletionWait(delivery, target, args.session_id, remoteCursor(structured.event_cursor), remoteInputId(structured.input_id));
  const relayed = remoteResult(target, result, { wait_process: waited.wait_process, ...(delivery?.result() ? { parent_delivery: delivery.result() } : {}) });
  return { ...relayed, content: [...relayed.content, { type: "text" as const, text: deliveryIdLine(delivery).trim() || "completion=wait_process" }] };
}

/** 現地の差し込みの返りのwait_processは現地のNodeとpathなので、ここで走らない。同じ差し込みの番の終わりをssh越しに待つものへ替える。 */
async function relaySteerWait(target: RemoteTarget, session: string, result: RemoteCallResult): Promise<any> {
  const structured = result.structuredContent as any;
  // A terminal older than 0.70.105 names it steer_id only; one from 0.70.107 names it input_ref only.
  const steerRef = (result._meta?.[STEER_RESULT_META_KEY] as any) ?? {};
  const steerId = structured.input_ref ?? structured.steer_id ?? steerRef.input_ref ?? steerRef.steer_id;
  const cursor = remoteCursor(structured.event_cursor);
  // 番を特定できない待ちは返さない。呼び手は追えない差し込みとして扱う（steer-refも外す）。
  if (cursor === null || typeof steerId !== "string" || !/^[0-9a-f]{16}$/.test(steerId)) {
    const { [STEER_RESULT_META_KEY]: _dropped, ...meta } = (result._meta ?? {}) as Record<string, unknown>;
    return remoteResult(target, { ...result, _meta: Object.keys(meta).length ? meta : undefined }, { event_cursor: null, wait_process: null });
  }
  return remoteResult(target, result, { wait_process: await remoteWaitProcess(target, session, cursor, undefined, steerId, followFlagFor(result.remote_version)) });
}

/** 別端末の子の依頼を、この端末の親への配送に登録する。launch_idは現地の完了観測から取る。 */
async function registerRemoteDelivery(delivery: DeliveryRequest, target: RemoteTarget, sessionId: string, eventCursor: number, operationId: string | null = null, inputId?: string): Promise<void> {
  const probe = await observeRemoteAgentDone(target, sessionId, { cursor: eventCursor, operation_id: operationId, timeout: 0, input_id: inputId });
  await delivery.before_send({ session_id: sessionId, launch_id: probe.launch_id, vendor: probe.vendor, harness: probe.harness,
    event_cursor: eventCursor, operation_id: operationId, ...(inputId ? { input_id: inputId } : {}), remote: target });
}

async function remoteCompletionWait(delivery: DeliveryRequest | null, target: RemoteTarget, sessionId: string, eventCursor: number | null, inputId?: string) {
  if (eventCursor === null) return { wait_process: null, wait_command: null };
  if (delivery) return { wait_process: delivery.wait_process(), wait_command: null };
  const waitProcess = await remoteWaitProcess(target, sessionId, eventCursor, inputId);
  return { wait_process: waitProcess, wait_command: `ssh ${remoteLabel(target)} aiterm-wait --session ${sessionId} --cursor ${eventCursor}` };
}

server.registerTool(
  "diagnostics",
  {
    description:
      "Read-only diagnostics for monitoring and automation. Returns only a safe state vocabulary as machine-readable JSON (no PTY contents, credentials, paths, or environment values). " +
      "The second text is the registration state of the parent delivery hooks (Claude Code, Cursor); when caller_status is setup_required, agent sends from the caller are refused. Run aiterm-setup.",
    inputSchema: { format: z.enum(["v1", "v2"]).optional().describe("The default v1 keeps the existing fixed fields. v2 includes a safe reason_code for PTY diagnostics.") },
  },
  // 1つ目は項目を固定したfactory向けの契約。親配送hookの状態は別のtextに分け、既存の読み手の形を変えない。
  async ({ format }) => ({ content: [
    { type: "text" as const, text: await factoryDiagnostics(format) },
    { type: "text" as const, text: JSON.stringify(parentDeliveryDiagnostic(deliveryParentKind(server.server.getClientVersion()?.name))) },
  ] }),
);

// remote-terminal.md R26 (a532b4, 0.70.101). A reverse forward kept alive by a detached process: "keep this computer's 127.0.0.1:D reachable at 127.0.0.1:P on that machine".
const forwardOutput = { schema: z.literal("aiterm.forward.v1"), id: z.string(), port: z.number().int().nullable(), ready: z.boolean().optional(), ready_at: z.string().nullable() };
const forwardId = z.string().regex(FORWARD_ID).describe("Opaque id of this forward (A-Z a-z 0-9 . _ -, 1-64). The id of a registered terminal binding joins that binding's own forward.");
const forwardReply = (value: { id: string; port?: number | null; ready?: boolean; ready_at: string | null; released?: boolean }) =>
  ({ content: [{ type: "text" as const, text: JSON.stringify(value) }], structuredContent: { schema: "aiterm.forward.v1" as const, port: null, ...value } });
server.registerTool("ensure_forward", {
  description: "Keep a reverse SSH forward alive for as long as it is needed, and return the port P on that machine that reaches this computer's 127.0.0.1:D. " +
    "A detached process holds it (it survives this process), re-establishes it when it drops, and keeps the same P while it can. Returns when the forward is ready (30 s, else SEAT_FORWARD_UNAVAILABLE). " +
    "Call again before the next use: every call keeps it needed for 120 s more, and a session bound to the id keeps it needed. remote.ssh pins the host key file and one identity (paths only; the detached process restarts ssh by itself, so the agent socket must stay stable).",
  inputSchema: {
    id: forwardId,
    remote: forwardRemoteSchema.optional().describe("The machine to forward on: {host, user, port?, ssh: {known_hosts_file, host_key_alias?, identity_agent | identity_file}}. Required for an id that is not a terminal binding; ignored for one"),
    to: z.object({ host: z.literal("127.0.0.1"), port: z.number().int().min(1).max(65535) }).strict().describe("Where the forward leads on this computer: 127.0.0.1 and the port D"),
    remote_port: z.number().int().min(1).max(65535).optional().describe("Ask for this port on that machine and never move to another (default: the machine's sshd picks one and it is kept)"),
  },
  outputSchema: forwardOutput,
}, async args => {
  try { return forwardReply({ ...(await ensureForward(args)), ready: true }); } catch (e) { return withErrorCode(fail(e)); }
});
server.registerTool("release_forward", {
  description: "Say this forward is not needed by you any more. It only drops the 120 s keep-alive; the holder ends itself once no session bound to the id and no keep-alive remain.",
  inputSchema: { id: forwardId },
  outputSchema: { ...forwardOutput, released: z.boolean().optional() },
}, async ({ id }) => {
  try { return forwardReply({ ...releaseForward(id), ready_at: null }); } catch (e) { return withErrorCode(fail(e)); }
});
server.registerTool("forward_status", {
  description: "Read-only: the port P of this forward, whether it is ready now, and when it became ready (ready_at changes when the route was rebuilt).",
  inputSchema: { id: forwardId },
  outputSchema: forwardOutput,
}, async ({ id }) => {
  try { return forwardReply(forwardStatus(id)); } catch (e) { return withErrorCode(fail(e)); }
});

// remote-terminal.md R23/R24 (a521). image_put is the relay's own call between two Aiterms; callers send images with pty_send image.
server.registerTool(
  "image_put",
  {
    description: "For relaying between Aiterm instances. Saves image bytes (base64, png/jpeg/gif/webp, up to 100 MiB in total) to this machine's temporary folder and returns the absolute path. " +
      "To keep each message under 10 MiB, send images over 5 MiB in order using upload_id (UUID), offset (bytes already received), and final. Callers use the image of pty_send and do not call this directly.",
    inputSchema: {
      data_base64: z.string().describe("Image bytes (base64). When sent in pieces, one piece"),
      upload_id: z.string().optional().describe("Marker (UUID) of the set when sending in pieces"),
      offset: z.number().int().optional().describe("When sending in pieces, the number of bytes received before this piece (IMAGE_UPLOAD_OFFSET if it does not match)"),
      final: z.boolean().optional().describe("When sending in pieces, true for the last piece (at this point it is checked to be an image and named)"),
    },
    outputSchema: { schema: z.literal("aiterm.image-put.v1"), path: z.string().optional(), mime_type: z.string().optional(), bytes: z.number().int().optional(),
      upload_id: z.string().optional(), received: z.number().int().optional() },
  },
  async ({ data_base64, upload_id, offset, final }) => {
    try {
      const stored = putImage(data_base64, upload_id === undefined ? undefined : { upload_id, offset: offset ?? 0, final: final ?? false });
      return { content: [{ type: "text" as const, text: stored.path ? `${stored.path} ${stored.mime_type} ${stored.bytes} bytes` : `received ${stored.received}` }],
        structuredContent: { schema: "aiterm.image-put.v1" as const, ...stored } };
    } catch (e) { return withErrorCode(fail(e)); }
  },
);

registerRemoteAwareTool(
  "image_read",
  {
    description:
      "Returns the bytes of one image file on the seat's machine (absolute path, png/jpeg/gif/webp, up to 100 MiB). For a seat on another machine, session_id alone reads the file there (to stay within the per-message limit, it is exchanged with that machine piece by piece and returned as one image). " +
      "Readable locations are only inside the seat's working folder and temporary folder (symlinks are resolved first). Error codes: IMAGE_PATH_INVALID / IMAGE_NOT_FOUND / IMAGE_PATH_NOT_ALLOWED / IMAGE_NOT_AN_IMAGE / IMAGE_TOO_LARGE. " +
      "With length, returns one piece of at most length bytes from offset as chunk_base64 (for relaying between Aiterm instances).",
    inputSchema: { session_id: z.string(), path: z.string().describe("Absolute path of the image file (path on the seat's machine)"),
      offset: z.number().int().optional().describe("Start byte when reading one piece"), length: z.number().int().optional().describe("Length when reading one piece (up to 6 MiB). If omitted, returns the whole image as image") },
    outputSchema: { schema: z.literal("aiterm.image-read.v1"), session_id: z.string(), path: z.string(), mime_type: z.string(), bytes: z.number().int().optional(), sha256: z.string(),
      total_bytes: z.number().int().optional(), offset: z.number().int().optional(), chunk_base64: z.string().optional() },
  },
  async ({ session_id, path: file, offset, length }) => {
    try {
      let cwd: string | null = null;
      try { cwd = loadAgentMetadata(session_id).cwd; } catch { /* a plain session has no working folder of its own */ }
      if (length !== undefined) {
        const piece = readImagePiece(file, imageReadRoots(cwd), offset ?? 0, length);
        return { content: [{ type: "text" as const, text: `${piece.path} ${piece.mime_type} ${piece.offset}+${piece.piece.length} of ${piece.total_bytes}` }],
          structuredContent: { schema: "aiterm.image-read.v1" as const, session_id, path: piece.path, mime_type: piece.mime_type, sha256: piece.sha256, total_bytes: piece.total_bytes,
            offset: piece.offset, chunk_base64: piece.piece.toString("base64") } };
      }
      const image = readImage(file, imageReadRoots(cwd));
      return {
        content: [{ type: "image" as const, data: image.bytes.toString("base64"), mimeType: image.mime_type }, { type: "text" as const, text: `${image.path} ${image.mime_type} ${image.bytes.length} bytes` }],
        structuredContent: { schema: "aiterm.image-read.v1" as const, session_id, path: image.path, mime_type: image.mime_type, bytes: image.bytes.length, sha256: createHash("sha256").update(image.bytes).digest("hex") },
      };
    } catch (e) { return withErrorCode(fail(e)); }
  },
);

const DEFAULT_PTY_SHELL = process.platform === "win32" ? "pwsh" : "bash";

registerRemoteAwareTool(
  "pty_open",
  {
    description:
      "Opens one local persistent terminal (tmux on POSIX, psmux 3.3.8 or later on native Windows) and returns session_id. Because the backend server stays resident, " +
      "the session survives restarts of this server or the client. There is no dedicated tool for remote operation; inside the opened terminal, " +
      'type pty_send(session_id, "ssh host") to log in.',
    inputSchema: {
      name: z.string().nullish().describe("Session name (if omitted, t1, t2... are numbered automatically)"),
      shell: z.string().default(DEFAULT_PTY_SHELL).describe(`Shell to start (default ${DEFAULT_PTY_SHELL})`),
      env_vars: z.array(z.string()).optional().describe("Environment variable names to register on the session (values are read from the current MCP process; readable via env_keys of pty_list). The terminal environment inherits the current MCP process environment even without naming them"),
    },
  },
  async ({ name, shell, env_vars }) => {
    try {
      const [sid, hint] = core.openSession(name ?? null, shell, env_vars);
      return ok(`session_id: ${sid}\n${hint}`);
    } catch (e) {
      return fail(e);
    }
  },
);

registerRemoteAwareTool(
  "pty_send",
  {
    description:
      "Sends text to a session. To a normal PTY it only sends (get output with pty_read). " +
      "Sending to an agent session (started by a launcher) is done only with this tool; Aiterm looks at the child's state at send time and routes accordingly. " +
      "If the child's turn is running, it is injected into the current turn using each harness's standard operation (mode=agent_steer), and completion arrives at the end of the work after the injection, " +
      "only once, for the original request. No new event_cursor or delivery is created. " +
      "Otherwise it is dispatched as a new turn (mode=agent_dispatch), goes through the TUI ready gate and submit separation, returns immediately, " +
      "and returns the receipt's event_cursor. " +
      NON_BLOCKING_RULE +
      "For result retrieval other than automatic delivery use pty_read(agent_transcript:true); for Claude durable turns use claude_turn. " +
      "require_agent:true does not type into a session without agent registration and returns unsent with AGENT_SESSION_REQUIRED. " +
      "preface is one line placed before the body when sending to an agent session. On Claude Code seats it is entered without the paste mark and only the body is pasted " +
      "(the preface ends up outside the paste wrapper). On other harnesses the preface, a blank line, and the body are pasted as one. " +
      "force:true is a raw send for manual intervention on non-Claude agent sessions. Use claude_approval for the approval UI of aiterm-correlated Claude.",
    inputSchema: {
      session_id: z.string(),
      text: z
        .string()
        .describe("Text to send (command/prompt). Up to 64KiB in UTF-8"),
      enter: z.boolean().default(true).describe("Send Enter at the end (agent dispatch always submits)"),
      mark: z
        .boolean()
        .default(false)
        .describe(
          "Wrap with a completion sentinel (with exit code). pty_read(wait:true) detects it automatically even without until and " +
            "confirms completion (supports POSIX shell and PowerShell. The current standard PS prompt at an SSH destination is also detected automatically. PowerShell rc is 0 on success / 1 on failure. " +
            "fish/csh/tcsh are unsupported and refused before sending)." +
            " Combined with enter:false, the sentinel is not executed and completion detection does not fire (it runs with pty_key(\"Enter\") after sending).",
        ),
      force: z
        .boolean()
        .default(false)
        .describe("On a non-Claude agent session, send raw without automatic dispatch. Cannot be used on an active turn of aiterm-correlated Claude"),
      require_agent: z.boolean().default(false).describe("Refuse before typing into a session without agent registration. Cannot be combined with force:true"),
      preface: z
        .string()
        .optional()
        .describe(
          "One line placed before the body when sending to an agent session (without force). The sent text is \"preface, blank line, text\" in that order. " +
            "On Claude Code seats the preface is entered without the paste mark and only text is pasted. On Codex/Grok/Cursor/Antigravity seats it is pasted as one. " +
            "A sentence on 1 line, within 200 characters, no control characters, not starting with a symbol or whitespace, and containing no @. When violated, and with normal PTY sends, force sends, or remote, " +
            "it is refused before typing",
        ),
      rtk: z.boolean().default(false).describe("Delegate known commands to the rtk form before sending (passed through if rtk is absent)"),
      raw: z.boolean().default(false).describe("Disable pre-send sanitization"),
      image: z
        .array(z.string())
        .optional()
        .describe(
          "Absolute path of the image file to attach (png/jpg/jpeg/gif/webp). Usable only in dispatch to an agent session; " +
            "aiterm absorbs the per-harness attachment procedure. Cannot be specified for normal PTY sends or force sends",
        ),
    },
    outputSchema: {
      schema: z.literal("aiterm.pty-send-result.v1"),
      mode: z.enum(["sent", "agent_dispatch", "agent_steer"]),
      session_id: z.string(),
      event_cursor: z.number().int().nullable(),
      input_id: z.string().regex(/^[a-f0-9]{32}$/).optional(),
      wait_process: waitProcessOutputSchema,
      parent_delivery: parentDeliveryOutputSchema.optional(),
      launch_id: z.string().nullable(),
      vendor: z.enum(["claude", "codex", "grok", "cursor", "antigravity", "opencode"]).nullable(),
      harness: z.enum(["claude-code", "claude-machine", "codex-cli", "codex-machine", "grok-cli", "grok-machine", "cursor-cli", "cursor-machine", "antigravity-cli", "antigravity-machine", "opencode-machine"]).nullable(),
      // dispatch後のsubmit座礁観測（additive）。true=composerに送信textの残存を確認（submit未成立の疑い）/
      // false=残存を観測せず（成立の保証ではない）/ null=通常送信・判定不能。
      submit_residue: z.boolean().nullable(),
      // dispatch前に行った pane 入力の回復（"fg" / "fg_stopped" / "stty_raw"）。通常送信では省略（additive）。
      pane_input_recovery: z.array(z.string()).optional(),
    },
  },
  async ({ session_id, text, enter, mark, force, require_agent, rtk, raw, image, preface }, extra) => {
    const arrived = performance.now();
    let delivery: DeliveryRequest | null = null;
    try {
      if (require_agent && force) {
        throw new Error("require_agent:true cannot be combined with force:true. No text was sent.");
      }
      assertNoModelInput(session_id, { text: (preface ?? "") + text });
      const agentSession = !force && core.isAgentSession(session_id);
      if (require_agent && !agentSession) {
        throw new Error(`AGENT_SESSION_REQUIRED: session '${session_id}' のagent登録がありません。文字列は送信していません。`);
      }
      if (preface !== undefined) {
        if (!agentSession) {
          throw new Error("preface can be used only when sending to an agent session (without force). No text was sent.");
        }
        core.assertAgentPreface(preface);
      }
      if (agentSession) {
        if (enter === false) throw new Error("dispatch to an agent session cannot be combined with enter:false (for manual intervention use force:true)");
        if (mark) throw new Error("dispatch to an agent session cannot be combined with mark:true");
        if (rtk) throw new Error("dispatch to an agent session cannot be combined with rtk:true");
        delivery = await deliveryForRequest(extra);
        // 差し込みになった時、その文を取った番の終わりを待つ手がかりを返す（ADR 0122）。どの呼び手にも返す（0.70.105: 呼び手の印による出し分けは外した）。
        const receipt = await core.sendAgentMessage(session_id, text, { raw, before_send: delivery?.before_send, preface,
          follow: true, images: image,
          limit_ms: core.sendLimitMs(extra?._meta?.["aiterm/send_limit_ms"]) - (performance.now() - arrived), signal: extra?.signal,
          unsent: e => delivery?.failed(e), behind: keepBehind });
        if (receipt.schema === "aiterm.agent-steer.v1") {
          const follow = receipt.follow ?? null;
          return {
            content: [
              {
                type: "text" as const,
                text:
                  `Injected into the running turn (harness=${receipt.harness}, vendor=${receipt.vendor}). ` +
                  "Completion arrives at the end of the work after the injection, only once, as a notification for the original request.",
              },
            ],
            structuredContent: {
              schema: "aiterm.pty-send-result.v1" as const,
              mode: "agent_steer" as const,
              session_id: receipt.session_id,
              event_cursor: follow ? follow.event_cursor : null,
              wait_process: follow ? core.agentWaitProcess(receipt.session_id, follow.event_cursor, { launchId: receipt.launch_id }, follow.steer_id) : null,
              launch_id: receipt.launch_id,
              vendor: receipt.vendor,
              harness: receipt.harness,
              submit_residue: null,
              pane_input_recovery: receipt.pane_input_recovery,
            },
            ...(follow ? { _meta: { [STEER_RESULT_META_KEY]: { schema: "aiterm.steer-ref.v1", input_ref: follow.steer_id, interim_from: follow.interim_from } } } : {}),
          };
        }
        const waited = completionWait(delivery, receipt.session_id, receipt.event_cursor, receipt.launch_id, receipt.input_id);
        return {
          content: [
            {
              type: "text" as const,
              text:
                `Dispatched (harness=${receipt.harness}, vendor=${receipt.vendor}).\n` +
                core.agentDispatchGuide(receipt.session_id, receipt.event_cursor) +
                core.agentSubmitResidueWarning(receipt.session_id, receipt.submit_residue) +
                deliveryIdLine(delivery),
            },
          ],
          structuredContent: {
            schema: "aiterm.pty-send-result.v1" as const,
            mode: "agent_dispatch" as const,
            session_id: receipt.session_id,
            event_cursor: receipt.event_cursor,
            ...(receipt.input_id ? { input_id: receipt.input_id } : {}),
            wait_process: waited.wait_process,
            ...(delivery?.result() ? { parent_delivery: delivery.result() } : {}),
            launch_id: receipt.launch_id,
            vendor: receipt.vendor,
            harness: receipt.harness,
            submit_residue: receipt.submit_residue,
            pane_input_recovery: receipt.pane_input_recovery,
          },
        };
      }
      if (image && image.length > 0) {
        throw new Error("image can be used only in dispatch to an agent session (without force). For normal PTY sends, write the path in the body");
      }
      const out = core.send(session_id, text, { enter, mark, force, rtk, raw });
      return {
        content: [{ type: "text" as const, text: out }],
        structuredContent: {
          schema: "aiterm.pty-send-result.v1" as const,
          mode: "sent" as const,
          session_id,
          event_cursor: null,
          wait_process: null,
          launch_id: null,
          vendor: null,
          harness: null,
          submit_residue: null,
        },
      };
    } catch (e) {
      delivery?.failed(e);
      throw e; // registerRemoteAwareTool answers every pty_send error in one place
    }
  },
);

registerRemoteAwareTool(
  "pty_read",
  {
    description:
      "Reads session output with token reduction (default is the increment since the last read position). " +
      "Reduction: control character removal / repetition compression / head+tail folding + restore hint + metadata. " +
      "agent_transcript:true returns, as plain text, the final assistant message of the agent session's most recently completed turn from the published harness records. " +
      "A turn that ended with an empty answer is not treated as an error; returns empty text and answer_empty:true. " +
      "For retrieval when a long answer was cut off by the screen tail.",
    inputSchema: {
      session_id: z.string(),
      wait: z
        .boolean()
        .default(false)
        .describe("Wait until completion (dead / mark sentinel auto-detection / until / output quiet and shell returned / timeout)"),
      until: z
        .string()
        .nullish()
        .describe("Treat as complete when this string appears (default is literal substring match. `$ ` or `[..]` can be searched as is)"),
      until_regex: z
        .boolean()
        .default(false)
        .describe("Treat until as a regular expression (default false = literal substring match. Set true only to use metacharacters)"),
      timeout: z.number().default(10).describe("Maximum seconds to wait"),
      screen: z.boolean().default(false).describe("Rendered screen (for TUI)"),
      full: z.boolean().default(false).describe("Full text, not the increment"),
      lines: z.number().int().nullish().describe("Last N lines only"),
      line_range: z.string().nullish().describe('Line range "A:B" from the full text'),
      raw: z.boolean().default(false).describe("Raw text without reduction"),
      rtk: z.boolean().default(false).describe("Condense with a built-in per-command reducer for the last command (git/grep/pytest etc.)"),
      agent_transcript: z
        .boolean()
        .default(false)
        .describe("Returns the final assistant message of the agent session's most recently completed turn. Claude uses the launch-correlated Stop hook result; other harnesses use the normal transcript / session history. For retrieval when a long answer was cut off by the screen tail"),
      operation_id: z
        .string()
        .regex(/^sha256:[0-9a-f]{64}$/)
        .nullish()
        .describe("Expected ID of the Claude operation. Specify only with agent_transcript:true; rejects results of another, older operation"),
      input_ref: z
        .string()
        .regex(/^[0-9a-f]{16}$/)
        .nullish()
        .describe("ID to read the answer of the turn started by an injection (the input_ref from that pty_send result). Specify only with agent_transcript:true"),
      input_id: z
        .string()
        .regex(/^[a-f0-9]{32}$/)
        .nullish()
        .describe("input_id from the Claude pty_send dispatch receipt. Specify only with agent_transcript:true; reads the answer of that input's turn. Not refused even if a later turn is running. AITERM_TRANSCRIPT_INPUT_PENDING if incomplete, AITERM_TRANSCRIPT_INPUT_REPLACED if superseded by a later turn's result"),
    },
    outputSchema: {
      schema: z.literal("aiterm.pty-read-result.v1"),
      mode: z.enum(["terminal", "agent_transcript"]),
      session_id: z.string(),
      text: z.string(),
      vendor: z.enum(["claude", "codex", "grok", "cursor", "antigravity", "opencode"]).nullable(),
      turn_id: z.string().nullable(),
      harness: z.enum(["claude-code", "claude-machine", "codex-cli", "codex-machine", "grok-cli", "grok-machine", "cursor-cli", "cursor-machine", "antigravity-cli", "antigravity-machine", "opencode-machine"]).nullable(),
      raw_chars: z.number().int().nonnegative().nullable(),
      // remote付きは現地の結果をそのまま返す。この項目が無い旧版（0.53.2以前）の結果も通すのでoptional。
      answer_empty: z
        .boolean()
        .nullable()
        .optional()
        .describe("With agent_transcript, true only when the answer of the completed turn was empty (text is an empty string). Returns an error if the answer could not be read. null for terminal"),
    },
  },
  async ({ session_id, wait, until, until_regex, timeout, screen, full, lines, line_range, raw, rtk, agent_transcript, operation_id, input_id, input_ref }, extra) => {
    try {
      const steer_id = input_ref;
      if (agent_transcript) {
        if (screen || full || rtk || wait || line_range != null) {
          throw new Error("agent_transcript:true cannot be combined with screen / full / rtk / line_range / wait. Only lines can be specified.");
        }
        // raw:trueは本文を削減せずに返す。別端末の回答配送が全文を受け取るために使う。
        const result = await core.readAgentTranscriptResult(session_id, {
          lines: lines ?? null,
          operation_id: operation_id ?? null,
          input_id: input_id ?? null,
          steer_id: steer_id ?? null,
          raw,
        });
        return {
          content: [{ type: "text" as const, text: result.display }],
          structuredContent: {
            schema: "aiterm.pty-read-result.v1" as const,
            mode: "agent_transcript" as const,
            session_id,
            text: result.text,
            vendor: result.vendor,
            turn_id: result.turn_id,
            harness: result.harness,
            raw_chars: result.raw_chars,
            answer_empty: result.answer_empty,
          },
        };
      }
      if (operation_id != null) throw new Error("operation_id can be specified only with agent_transcript:true");
      if (input_id != null) throw new Error("input_id can be specified only with agent_transcript:true");
      if (steer_id != null) throw new Error("input_ref can be specified only with agent_transcript:true");
      let range: [number, number | null] | null = null;
      if (line_range) {
        const idx = line_range.indexOf(":");
        const lo = idx < 0 ? line_range : line_range.slice(0, idx);
        const hi = idx < 0 ? "" : line_range.slice(idx + 1);
        // 不正/空/負の上端は「末尾まで」(null) に倒す。"5:abc" を空に潰さず "5:" と同じく 5 行目以降に。
        // 下端は負値を 0 にクランプする（"-3:5" が負 slice にならないように・C12）。
        const loN = Math.max(0, parseInt(lo, 10) || 0);
        const hiN = hi ? parseInt(hi, 10) : NaN;
        const upper = Number.isNaN(hiN) || hiN < 0 ? null : hiN;
        if (upper !== null && upper < loN) {
          throw new Error(`line_range ${JSON.stringify(line_range)} is invalid: the upper end is less than the lower end`);
        }
        range = [loN, upper];
      }
      const out = await core.readOutput(session_id, {
        wait,
        until: until ?? null,
        untilRegex: until_regex,
        timeout,
        screen,
        full,
        lines: lines ?? null,
        range,
        raw,
        rtk,
        signal: extra?.signal,
      });
      return {
        content: [{ type: "text" as const, text: out }],
        structuredContent: {
          schema: "aiterm.pty-read-result.v1" as const,
          mode: "terminal" as const,
          session_id,
          text: out,
          vendor: null,
          turn_id: null,
          harness: null,
          raw_chars: null,
          answer_empty: null,
        },
      };
    } catch (e) {
      return fail(e);
    }
  },
);

registerRemoteAwareTool(
  "pty_key",
  {
    description: "Sends a control key (supports aliases C-c, C-d, Enter, Tab, Up, Down...). accepted means the input was received, not that processing was interrupted or the conversation was preserved. On aiterm-correlated Claude only C-c is allowed; operate the approval UI with claude_approval.",
    inputSchema: {
      session_id: z.string(),
      key: z.string().describe('Key name (e.g. "C-c", "Enter", "Up")'),
    },
    // Additive local receipt: do not require outputSchema from an older remote
    // pty_key peer that still returns the existing text-only success.
  },
  async ({ session_id, key }) => {
    try {
      assertNoModelInput(session_id, { key });
      const result = core.sendKeyResult(session_id, key);
      return { ...ok(`sent key ${result.key} to ${result.session_id}`), structuredContent: { ...result } };
    } catch (e) {
      return fail(e);
    }
  },
);

registerRemoteAwareTool(
  "pty_close",
  {
    description:
      "Closes a session and discards the log / read position. Retrying on the same session_id is safe and " +
      "returns a structured closed / already_closed receipt. " +
      "hibernate:true hibernates a Claude or Codex agent seat right now (same procedure as the idle clock), keeps the conversation and resume information, and returns hibernated. " +
      "The next agent_launch (session_name) resumes the same conversation with the saved settings (launch-time model etc.; changes made inside the seat are not carried over). Refused with AGENT_BUSY while a turn, child process, or delivery to a child is active (call again after it finishes). " +
      "When a Claude seat has ended its turn at a usage limit (the conversation record after the last input is rate_limited), it can be hibernated even while still on the limit waiting screen. " +
      "When it cannot hibernate for other reasons, AGENT_HIBERNATE_UNAVAILABLE; the seat is not touched.",
    inputSchema: {
      session_id: z.string(),
      hibernate: z.boolean().optional().describe("true hibernates instead of closing (keeps the conversation and resume information). Default false"),
    },
    outputSchema: {
      schema: z.literal("aiterm.pty-close-result.v1"),
      session_id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
      outcome: z.enum(["closed", "already_closed", "hibernated"]),
    },
  },
  async ({ session_id, hibernate }) => {
    try {
      if (hibernate) {
        const result = await core.hibernateAgentSession(session_id);
        return { content: [{ type: "text" as const, text: `hibernated ${session_id}` }], structuredContent: { ...result } };
      }
      await parentDelivery?.beforeChange(session_id);
      const result = core.closeSessionResult(session_id);
      return {
        content: [{ type: "text" as const, text: `closed ${session_id}` }],
        structuredContent: { ...result },
      };
    } catch (e) {
      return fail(e);
    }
  },
);

registerRemoteAwareTool(
  "pty_list",
  {
    description: "List of held sessions (name / current foreground command / attach state / size / agent info). With wait_ms it waits until the row of an agent seat changes and returns only the changed rows (pass the cursor of the previous answer).",
    inputSchema: {
      env_keys: z.array(z.string()).optional().describe("Non-secret environment variable names for ownership checks. Returns only the specified keys"),
      wait_ms: z.number().int().min(0).max(30_000).optional().describe("Asks for a cursor in the answer. With a valid cursor, waits at most this long until an agent seat row or unreadable_sessions changes"),
      cursor: z.string().optional().describe("The cursor of the previous answer. Used only with wait_ms; without one the answer is the whole list"),
      include: z.array(z.enum(["turn", "own_work", "vanished"])).max(3).optional().describe(
        "Facts to add to agent seat rows. turn: the seat's current turn (running / idle / null when unreadable). own_work: work the seat started itself that has not finished (processes, child_results, tasks). vanished: also list the seats of every harness whose terminal is gone, with each conversation ID checked against Aiterm's own binding (without it only Claude seats are listed as vanished). Calls that omit this behave as before and do not compute it (so calls such as version checks do not get heavy)"),
    },
    outputSchema: {
      schema: z.literal("aiterm.pty-list-result.v1"),
      observed_at: z.string(),
      unreadable_sessions: z.array(z.string()).optional().describe(
        "Agent seats whose records cannot be read or contradict each other; with include:[\"vanished\"] also when the binding disagrees. What conversation they hold is unknown. Absent (older remote version) means unknown, not empty"),
      cursor: z.string().optional().describe("Only with wait_ms. Opaque; pass it to the next call"),
      full: z.boolean().optional().describe("Only with wait_ms. true: sessions is the whole list. false: sessions holds only the agent rows that changed"),
      gone: z.array(z.string()).optional().describe("With full:false: names of seats that left the list"),
      sessions: z.array(z.object({
        session_id: z.string(), current_command: z.string().describe(
          "Foreground command. Seats in states such as hibernation show the state name (hibernated etc.); a Claude seat (with include:[\"vanished\"], any agent seat) whose terminal is gone (container restart etc.) shows \"vanished\". Resumed by the next send"),
        attached: z.boolean(),
        width: z.number(), height: z.number(),
        harness: z.enum(["claude-code", "claude-machine", "codex-cli", "codex-machine", "grok-cli", "grok-machine", "cursor-cli", "cursor-machine", "antigravity-cli", "antigravity-machine", "opencode-machine"]).nullable(),
        launch_id: z.string().nullable().optional().describe(
          "Managed launch ID at listing time. null for normal PTYs or unknown metadata; older remote versions omit it. Not a substitute for fresh binding verification at operation time"),
        // 0.58.3より前の現地（remote）は返さないので、無い事も受ける。
        vendor_session_id: z.string().nullable().optional().describe(
          "Harness-side conversation ID of an agent session. For Claude Code and Grok, the value passed with --session-id at launch (moves to another conversation inside the seat are not followed), " +
            "for Codex and Cursor, the value once known. null for normal PTYs and seats where it is not yet known"),
        environment: z.record(z.string(), z.string().nullable()),
        // Claude agent rows only (0.70.26). Transcript and Aiterm's activity record, no screen; other rows omit both.
        last_input_at: z.string().nullable().optional().describe("Claude agent rows: the last input Aiterm typed into this launch"),
        limit_end: z.object({
          at: z.string(), reset_at: z.string().nullable(), continued: z.boolean(), hold: z.enum(["armed", "cancelled"]).nullable(),
        }).nullable().optional().describe(
          "Claude agent rows: the usage limit that ended the turn after last_input_at (that turn is over; no Stop follows). " +
            "continued: Claude recorded work after it. hold: Claude's automatic continue is armed, or was cancelled (pty_key Escape cancels an armed hold)"),
        // include: ["turn"] (0.70.108). null = not readable now (another reader holds the seat, or the harness gives no record).
        turn: z.union([
          z.object({ state: z.literal("running"), turn_id: z.string().nullable(), started_at: z.string().nullable(), event_cursor: z.number().nullable(), interim_from: z.string().nullable(),
            // 0.70.118: the command that waits for this turn's end (Codex rows; null when the turn has no cursor), same value as the seat_turns row.
            wait_process: z.object({ executable: z.string(), args: z.array(z.string()), windows_start_process_argument_list: z.string().nullable() }).nullable().optional() }),
          z.object({ state: z.literal("idle") }),
        ]).nullable().optional().describe("Only on agent rows with include:[\"turn\"]. The seat's current turn. null means unreadable now"),
        // include: ["own_work"] (0.70.108).
        own_work: z.object({
          processes: z.number().nullable(), excluded: z.number(), child_results: z.number().nullable(), exclusions_digest: z.string().nullable(),
          oldest: z.object({ exe: z.string(), args: z.array(z.string()), since: z.string() }).nullable(),
          tasks: z.number().nullable(), task: z.object({ kind: z.string(), label: z.string(), since: z.string() }).nullable(),
        }).optional().describe("Only on agent rows with include:[\"own_work\"]. Work the seat started itself that has not finished. null means there is no evidence"),
      })),
    },
  },
  async ({ env_keys, include, wait_ms, cursor }, extra) => {
    try {
      const exclusions = extra._meta && typeof extra._meta === "object" ? (extra._meta as Record<string, unknown>)["aiterm/own_work_exclusions"] : undefined;
      // A waiting caller asks again at once: the idle clock sweep starts programs, so it runs at most every 5 minutes for it.
      if (wait_ms === undefined || !cursor || Date.now() - lastWaitingSweep >= WAITING_SWEEP_MS) {
        if (wait_ms !== undefined) lastWaitingSweep = Date.now();
        await core.maintainAgentIdleClocks();
      }
      await core.maintainSavedAgentSessions();
      if (wait_ms === undefined) {
        const result = await readPtyList(env_keys, include, exclusions);
        return { ...ok(core.listSessions(result)), structuredContent: { ...result } };
      }
      const result = await seatWatches([include ? [...include].sort() : null, env_keys ?? null, exclusions ?? null],
        () => seatWatchDeps(env_keys, include, exclusions), { cursor, waitMs: wait_ms, signal: extra.signal });
      const answer = { schema: "aiterm.pty-list-result.v1" as const, ...result };
      return { ...ok(core.listSessions(answer)), structuredContent: { ...answer } };
    } catch (e) {
      return fail(e);
    }
  },
);

const WAITING_SWEEP_MS = 300_000;
let lastWaitingSweep = 0;
type ListInclude = Array<"turn" | "own_work" | "vanished"> | undefined;
type ListRow = ReturnType<typeof core.listSessionsResult>["sessions"][number] & Record<string, any>;
const seatWatches = createSeatWatches<ListRow>();

/** One read of the list with the asked facts; only reads just those seats. */
async function readPtyList(envKeys: string[] | undefined, include: ListInclude, exclusions: unknown, only?: ReadonlySet<string>) {
  const result = core.listSessionsResult(envKeys, undefined, { vanished: true, all: include?.includes("vanished"), only });
  // One read of each seat per call (two readers of one seat leave one without the span lock).
  const agents = result.sessions.filter(session => session.harness !== null).map(session => session.session_id);
  let turnsRead: Promise<core.SeatTurnsResult> | null = null, workRead: Promise<Map<string, core.OwnWork>> | null = null;
  const shared = { turns: () => (turnsRead ??= readSeatTurnsOffLoop(agents, core.readSeatTurns)), ownWork: () => (workRead ??= core.seatOwnWork(agents, exclusions)) };
  const sessions: ListRow[] = include?.length ? await withSeatFacts(result.sessions, include, shared) : result.sessions;
  return { ...result, sessions };
}

function seatWatchDeps(envKeys: string[] | undefined, include: ListInclude, exclusions: unknown): SeatWatchDeps<ListRow> {
  return {
    read: only => readPtyList(envKeys, include, exclusions, only),
    ownWork: include?.includes("own_work") ? async names => new Map([...await core.seatOwnWork(names, exclusions)]
      .map(([name, own]) => [name, ownWorkRow(own)])) : null,
    recordsStamp: core.seatRecordsStamp,
    records: core.seatRecords,
    files: core.seatFiles,
    processes: core.seatProcessIds,
  };
}

// Declared controller caller markers opt into current-turn metadata (ADR 0122).
// 説明と引数には出さない（steer-follow.ts の冒頭）。それ以外の呼び手には何も足さない。
type SharedSeatReads = { turns: () => Promise<core.SeatTurnsResult>; ownWork: () => Promise<Map<string, core.OwnWork>> };

const ownWorkRow = (own: core.OwnWork) => ({ processes: own.processes, excluded: own.excluded, child_results: own.child_results, exclusions_digest: own.exclusions_digest, oldest: own.oldest, tasks: own.tasks, task: own.task });

/** pty_list include (0.70.108): the seat's turn and own work as plain fields of its row, the same reads seat_turns uses. */
async function withSeatFacts<T extends { session_id: string; harness: string | null }>(sessions: T[], include: Array<"turn" | "own_work" | "vanished">, shared: SharedSeatReads): Promise<T[]> {
  const turns = include.includes("turn") ? await shared.turns() : null;
  const work = include.includes("own_work") ? await shared.ownWork().catch(() => new Map<string, core.OwnWork>()) : null;
  const byName = new Map((turns?.seats ?? []).map(seat => [seat.session_id, seat]));
  return sessions.map(session => {
    if (session.harness === null) return session;
    const extra: Record<string, unknown> = {};
    if (turns) {
      const turn: any = byName.get(session.session_id)?.turn ?? null;
      extra.turn = turn === null ? null : turn.state === "running"
        ? { state: "running", turn_id: turn.turn_id ?? null, started_at: turn.started_at ?? null, event_cursor: turn.event_cursor ?? null, interim_from: turn.interim_from ?? null, wait_process: turn.wait_process ?? null }
        : { state: "idle" };
    }
    const own = work?.get(session.session_id);
    if (own) extra.own_work = ownWorkRow(own);
    return { ...session, ...extra };
  });
}

const nativeProcessIdentitySchema = z.object({
  pid: z.number().int(), process_group_id: z.number().int().nullable(),
  started_identity: z.string(), argv_digest: z.string(),
});

registerRemoteAwareTool(
  "pty_observe",
  {
    description: "Observes the specified session's existence, liveness of the pane and harness, state and reason, native process identity, screen changes, and CPU activity in structured form. Does not return screen contents or raw argv.",
    inputSchema: {
      session_id: z.string(),
      cursor: z.string().optional().describe("The previous activity.cursor. When omitted or the session was recreated, the activity delta is returned as null"),
    },
    outputSchema: {
      schema: z.literal("aiterm.pty-observe-result.v1"), session_id: z.string(), observed_at: z.string(),
      exists: z.boolean(), harness: z.enum(["claude-code", "claude-machine", "codex-cli", "codex-machine", "grok-cli", "grok-machine", "cursor-cli", "cursor-machine", "antigravity-cli", "antigravity-machine", "opencode-machine"]).nullable(),
      launch_id: z.string().nullable(), state: z.enum(["busy", "idle", "blocked", "dead", "missing", "unknown", "hibernated"]),
      reason: z.string(), pane_alive: z.boolean().nullable(), harness_alive: z.boolean().nullable(),
      pane_process: nativeProcessIdentitySchema.nullable(), harness_process: nativeProcessIdentitySchema.nullable(),
      process_identity: nativeProcessIdentitySchema.nullable(),
      token_hint: z.number().nullable(),
      pending_child_deliveries: z.number().nullable().optional(),
      parent_deliveries: z.array(parentDeliveryOutputSchema).optional(),
      activity: z.object({ cursor: z.string().nullable(), output_changed: z.boolean().nullable(),
        cpu_seconds: z.number().nullable(), cpu_delta_seconds: z.number().nullable(), cpu_delta_complete: z.boolean().nullable(),
        background_cpu_seconds: z.number().nullable(), background_cpu_delta_seconds: z.number().nullable(), background_cpu_delta_complete: z.boolean().nullable(),
        post_startup_process_count: z.number().nullable().optional(), background_tasks: z.number().nullable().optional() }),
    },
  },
  async ({ session_id, cursor }, extra) => {
    try {
      // macOS reads the table ahead here; Linux and Windows read it on the worker, after the pane.
      const table = process.platform === "darwin" ? await readProcessTableAhead(core.OBSERVE_TABLE_WAIT_MS) : undefined;
      const observation = await observeSessionOffLoop(session_id, cursor, table, core.observeSession);
      const result = { ...observation, ...(parentDelivery ? { parent_deliveries: parentDelivery.status(session_id) } : {}) };
      return { ...ok(JSON.stringify(result)), structuredContent: { ...result }, ...interimWordsMeta(session_id, extra._meta) };
    } catch (e) { return fail(e); }
  },
);

// Declared controller caller markers opt into interim words.
// 説明と引数には出さない（interim-words.ts の冒頭）。それ以外の呼び手には何も足さない。
function interimWordsMeta(sessionId: string, requestMeta: unknown): { _meta?: Record<string, unknown> } {
  const request = interimRequestFromMeta(requestMeta, server.server.getClientVersion()?.name, server.server.getClientCapabilities());
  if (!request) return {};
  try {
    // 読み始める位置が付いているのに読めない時は、最後のdispatchの言葉を返さない（呼び手が別の番の言葉を出してしまう）。
    if (request.from_invalid) throw new Error("INTERIM_FROM_INVALID: cannot read the value of aiterm/interim_from");
    const words = core.readSessionInterimWords(sessionId, request.after, request.from ?? null);
    return words ? { _meta: { [INTERIM_RESULT_META_KEY]: words } } : {};
  } catch (e) {
    return { _meta: { [INTERIM_RESULT_META_KEY]: { schema: "aiterm.interim-words.v1", error: e instanceof Error ? e.message : String(e) } } };
  }
}

registerRemoteAwareTool(
  "agent_approval",
  {
    description: "Inspects Codex's current approval and responds with a one-time allow or deny bound to the digest. Never chooses permanent allow. For Claude use the existing claude_approval. Unknown dialogs are returned as a typed blocked error.",
    inputSchema: {
      action: z.enum(["inspect", "respond"]), session_id: z.string(),
      approval_choice: z.enum(["approve_once", "deny"]).optional(), observed_prompt_digest: z.string().optional(),
    },
    outputSchema: {
      schema: z.literal("aiterm.agent-approval-result.v1"), action: z.enum(["inspect", "respond"]),
      status: z.enum(["none", "approval_required", "submitted", "blocked"]), session_id: z.string(),
      harness: z.enum(["claude-code", "claude-machine", "codex-cli", "codex-machine", "grok-cli", "grok-machine", "cursor-cli", "cursor-machine", "antigravity-cli", "antigravity-machine", "opencode-machine"]), launch_id: z.string(),
      reason: z.string(), kind: z.string().nullable(), prompt: z.string().nullable(), prompt_digest: z.string().nullable(),
      choices: z.array(z.object({ decision: z.enum(["approve_once", "deny"]), label: z.string() })),
      selected_choice: z.enum(["approve_once", "deny"]).nullable(), at: z.string(),
    },
  },
  async (options) => {
    try {
      const result = core.runAgentApproval(options);
      return { ...ok(JSON.stringify(result)), structuredContent: { ...result }, ...(result.status === "blocked" ? { isError: true } : {}) };
    } catch (e) { return fail(e); }
  },
);

registerRemoteAwareTool(
  "claude_turn",
  {
    description:
      "A machine-caller-only surface for structured issue / recover of durable operations of an aiterm-correlated Claude session. " +
      "Returns pending / unknown / completed without parsing human-facing error strings, and has no Observer-specific logic.",
    inputSchema: {
      action: z.enum(["issue", "recover"]),
      session_id: z.string(),
      operation_id: z.string().regex(/^sha256:[0-9a-f]{64}$/),
      text: z.string().optional().describe("Bounded turn body specified only for issue"),
    },
    outputSchema: {
      schema: z.literal("aiterm.claude-operation-result.v1"),
      action: z.enum(["issue", "recover"]),
      status: z.enum(["accepted", "pending", "completed", "unknown"]),
      session_id: z.string(),
      operation_id: z.string().regex(/^sha256:[0-9a-f]{64}$/),
      raw_output: z.string().nullable(),
      reason: z.enum(["operation_not_found", "result_unknown"]).nullable(),
      // issue時のみdispatch由来のsubmit座礁観測（additive）。true=composerに残存を確認（submit未成立の疑い）/
      // false=残存を観測せず（成立の保証ではない）/ recover等はnull。
      submit_residue: z.boolean().nullable(),
      parent_delivery: parentDeliveryOutputSchema.optional(),
    },
  },
  async ({ action, session_id, operation_id, text }, extra) => {
    let delivery: DeliveryRequest | null = null;
    try {
      if (action === "issue") delivery = await deliveryForRequest(extra);
      const result = await core.runClaudeOperation({
        action,
        session_id,
        operation_id,
        text: text ?? undefined,
        before_send: delivery?.before_send,
      });
      return {
        content: [{ type: "text" as const, text: JSON.stringify(result) }],
        structuredContent: { ...result, ...(delivery?.result() ? { parent_delivery: delivery.result() } : {}) },
      };
    } catch (e) {
      delivery?.failed(e);
      return fail(e);
    }
  },
);

registerRemoteAwareTool(
  "claude_approval",
  {
    description:
      "A dedicated surface to inspect and respond to the permission confirmation UI shown during an active turn of aiterm-correlated Claude, while keeping the turn correlation. " +
      "inspect gets only the screen digest and a safe one-time Yes/No; respond sends only when the same operation and same digest are still displayed.",
    inputSchema: {
      action: z.enum(["inspect", "respond"]),
      session_id: z.string(),
      operation_id: z
        .string()
        .regex(/^sha256:[0-9a-f]{64}$/)
        .nullish()
        .describe("ID of the durable operation. Omit for anonymous turns from a normal pty_send"),
      approval_choice: z.enum(["approve_once", "deny"]).optional().describe("Specify only for respond"),
      observed_prompt_digest: z
        .string()
        .regex(/^sha256:[0-9a-f]{64}$/)
        .optional()
        .describe("The digest returned by the latest inspect. Specify only for respond"),
    },
    outputSchema: {
      schema: z.literal("aiterm.claude-approval-result.v1"),
      action: z.enum(["inspect", "respond"]),
      status: z.enum(["none", "approval_required", "submitted"]).describe("none: a machine-mode seat has no tool permission pending (an AskUserQuestion is answered with stream_send)"),
      session_id: z.string(),
      operation_id: z.string().regex(/^sha256:[0-9a-f]{64}$/).nullable(),
      prompt_digest: z.string().regex(/^sha256:[0-9a-f]{64}$/).nullable(),
      choices: z.array(z.object({
        decision: z.enum(["approve_once", "deny"]),
        index: z.number().int().positive(),
        label: z.string(),
      })),
      selected_choice: z.enum(["approve_once", "deny"]).nullable(),
      at: z.string(),
    },
  },
  async ({ action, session_id, operation_id, approval_choice, observed_prompt_digest }) => {
    try {
      const result = core.runClaudeApproval({
        action,
        session_id,
        operation_id: operation_id ?? null,
        approval_choice,
        observed_prompt_digest,
      });
      return {
        content: [{ type: "text" as const, text: JSON.stringify(result) }],
        structuredContent: { ...result },
      };
    } catch (e) {
      return fail(e);
    }
  },
);

const streamStateSchema = z.object({
  state: z.enum(["starting", "idle", "busy", "blocked", "exited"]),
  reason: z.enum(["tool_approval", "unknown_dialog"]).nullable(),
  pending: z.array(z.object({ request_id: z.string(), subtype: z.string(), tool_name: z.string().nullable(), method: z.string().optional(), stream_offset: z.number().int().nonnegative(), stream_end: z.number().int().nonnegative() })),
});

registerRemoteAwareTool(
  "agent_wait",
  {
    description:
      "Waits for a single seat's turn to end over the existing MCP connection (common to TUI seats, machine seats, and remote machines). Same input binding as the aiterm-wait CLI (cursor, operation_id, input_ref, expected_launch_id, input_id) and " +
      "returns the same normalized receipt (aiterm.agent-wait-result.v1: outcome=done/running/timeout/closed/rate_limited/error/not_taken). " +
      "wait_ms (0 to 600000, default 30000): 0 observes once without waiting and returns running if incomplete; a positive value returns timeout on expiry. " +
      "For remote machines it is relayed over a dedicated wait connection separate from pty_send and pty_list.",
    inputSchema: {
      session_id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).describe("Name of the agent session to wait for"),
      cursor: z.number().int().min(0).optional().describe("event_cursor of the completion boundary (integer 0 or greater)"),
      operation_id: z.string().regex(/^sha256:[0-9a-f]{64}$/).optional().describe("Claude operation_id correlation (cannot be combined with input_ref)"),
      input_ref: z.string().regex(/^[0-9a-f]{16}$/).optional().describe("input_ref that follows an injection (cannot be combined with operation_id)"),
      expected_launch_id: z.string().regex(/^[0-9a-f]{32}$/).optional().describe("Pin the target launch_id (a different generation gives EXECUTION_STALE_GENERATION)"),
      input_id: z.string().regex(/^[0-9a-f]{32}$/).optional().describe("Claude dispatch boundary input_id (cursor required; input_ref not allowed)"),
      wait_ms: z.number().int().min(0).max(600_000).optional().describe("Maximum wait in ms (0 to 600000, default 30000. 0 queries immediately)"),
      include_answer: z.boolean().optional().describe("When true and only for outcome=done, add the completed turn's answer to the receipt's answer (default false). If the answer cannot be read, the done receipt is unchanged and answer=null with answer_error."),
    },
    outputSchema: {
      schema: z.literal("aiterm.agent-wait-result.v1"),
      session_id: z.string(),
      launch_id: z.string(),
      vendor: z.enum(["claude", "codex", "grok", "cursor", "antigravity", "opencode"]),
      harness: z.enum(["claude-code", "claude-machine", "codex-cli", "codex-machine", "grok-cli", "grok-machine", "cursor-cli", "cursor-machine", "antigravity-cli", "antigravity-machine", "opencode-machine"]),
      outcome: z.enum(["done", "running", "timeout", "closed", "rate_limited", "error", "not_taken"]),
      operation_id: z.string().nullable(),
      input_id: z.string().optional(),
      vendor_session_id: z.string().nullable(),
      turn_id: z.string().nullable(),
      malformed_events: z.number().int().min(0),
      at: z.string().nullable(),
      rate_limit: z.string().nullable(),
      reset_at: z.string().nullable().optional(),
      quota_exhaustion: z.record(z.string(), z.unknown()).optional(),
      error: z.string().nullable(),
      error_kind: z.string().nullable(),
      answer: z.string().nullable().optional().describe("Only when include_answer=true and the outcome is done: the completed turn's answer (null if it cannot be read)."),
      answer_empty: z.boolean().optional().describe("true only when the answer of the completed turn was empty"),
      answer_error: z.string().optional().describe("Reason the answer could not be read. The done receipt does not change"),
      failure: z.object({
        category: z.enum(["capacity", "rate_limited", "transient", "authentication", "other", "auth_required", "error"]),
        reason: z.string().nullable().optional().describe("opencode-machine only"),
        execution: z.enum(["not_started", "started", "unknown"]),
        boundary: z.object({
          event_cursor: z.number().int().min(0),
          operation_id: z.string().nullable(),
          turn_id: z.string().nullable(),
          input_id: z.string().optional(),
        }).nullable(),
        terminal: z.boolean(),
        future_effects: z.literal("unknown"),
      }).optional(),
      steer: z.object({
        placement: z.enum(["same_turn", "next_turn", "unknown"]),
        taken_at: z.string().nullable(),
      }).optional(),
    },
  },
  async ({ session_id, cursor, operation_id, input_ref, expected_launch_id, input_id, wait_ms, include_answer }, extra) => {
    try {
      if (input_ref !== undefined && operation_id !== undefined)
        throw new core.AitermError("AGENT_WAIT_INVALID: input_ref and operation_id cannot be combined.", 2);
      if (input_id !== undefined && (input_ref !== undefined || cursor === undefined))
        throw new core.AitermError("AGENT_WAIT_INVALID: input_id requires cursor and cannot be combined with input_ref.", 2);
      const result = await core.observeAgentDone(session_id, {
        operation_id: operation_id ?? null,
        timeout: (wait_ms ?? 30_000) / 1000,
        cursor: cursor ?? null,
        steer: input_ref ?? null,
        expected_launch_id,
        input_id,
        signal: extra?.signal,
      });
      const receipt: Record<string, unknown> = { ...result };
      if (include_answer === true && result.outcome === "done") {
        try {
          const transcript = await core.readAgentTranscriptResult(session_id, {
            // input_id / steer_id bind the read to that input and cannot be combined with completion (core.readAgentTranscriptResult).
            ...(input_id !== undefined ? { input_id } : input_ref !== undefined ? { steer_id: input_ref } : { operation_id: operation_id ?? null, completion: result }),
          });
          receipt.answer = transcript.text;
          if (transcript.answer_empty) receipt.answer_empty = true;
        } catch (e) {
          receipt.answer = null;
          receipt.answer_error = e instanceof Error ? e.message : String(e);
        }
      }
      return { content: [{ type: "text" as const, text: JSON.stringify(receipt) }], structuredContent: receipt };
    } catch (e) { return fail(e); }
  },
);

registerRemoteAwareTool(
  "stream_read",
  {
    description:
      "Reads the output of a machine seat (a Claude seat from agent_launch harness:claude-machine, or a codex-machine Codex seat) as data. Returns the stdout lines of claude -p stream-json (for Codex, the JSON-RPC of codex app-server) as they are, without interpreting or formatting " +
      "(assistant, user, system, result, rate_limit_event, control_request (including can_use_tool and AskUserQuestion), etc.). " +
      "cursor is the cursor from the previous response (omit for the start of this launch's stream). With wait_ms, waits until a new line or a state change. " +
      "state.pending holds requests waiting for an answer; stream_offset/stream_end are the positions of that line in the stream (the cursor is `<launch_id>:<stream_end>`). " +
      "One answer stays under 10 MiB: it ends early (at_end: false) before a line that does not fit, and a single line too large by itself has its strings over 64 KiB replaced by `[aiterm: <n> bytes omitted]`, or becomes {aiterm:\"line_omitted\",bytes,stream_offset} (always so for a Claude control_request); the cursor moves past it either way. " +
      "resume and wake are new launches (launch_id); the cursor of the immediately preceding launch can also be read. Files of older launches are removed once a newer launch is ready, and all are removed when the seat is closed. Otherwise STREAM_CURSOR_STALE. vendor and harness are the values of the returned launch.",
    inputSchema: {
      session_id: z.string(),
      cursor: z.string().optional().describe("cursor from the previous response. Omit for the start"),
      max_lines: z.number().int().min(1).max(1000).optional().describe("Default 200"),
      wait_ms: z.number().int().min(0).max(30000).optional().describe("Wait until a new line or a state change (default 0)"),
    },
    outputSchema: {
      schema: z.literal("aiterm.stream-read.v1"),
      session_id: z.string(),
      launch_id: z.string(),
      current_launch_id: z.string(),
      vendor: z.enum(["claude", "codex", "cursor", "grok", "antigravity", "opencode"]).optional().describe("Vendor of the returned launch; absent on old remotes"),
      harness: z.string().optional().describe("Harness of the returned launch; absent on old remotes"),
      lines: z.array(z.string()).describe("The claude stdout line as is (JSON string); only a line too large for one answer is shortened or replaced by line_omitted"),
      cursor: z.string(),
      at_end: z.boolean(),
      state: streamStateSchema,
    },
  },
  async ({ session_id, cursor, max_lines, wait_ms }, extra) => {
    try {
      const result = await core.streamRead(session_id, { cursor, max_lines, wait_ms });
      return { content: [{ type: "text" as const, text: JSON.stringify({ ...result, lines: `${result.lines.length} lines` }) }], structuredContent: { ...result },
        ...interimWordsMeta(session_id, extra._meta) };
    } catch (e) { return fail(e); }
  },
);

registerRemoteAwareTool(
  "stream_send",
  {
    description:
      "Sends data to a machine seat's claude (for codex-machine seats, three forms: user, control{request.subtype: interrupt, set_overrides, goal}, response{request_id, result|error}. docs/architecture/codex-machine-stream.md). Claude allows only three forms, and the contents are not rewritten (only missing uuid / request_id are filled in): " +
      "user (message {role:user, content}. If running, it enters the same turn. /goal goes here too), " +
      "control_request (request.subtype is interrupt, set_model, apply_flag_settings, set_permission_mode, or set_max_thinking_tokens), " +
      "control_response (response {subtype:success|error, request_id, response}. Only when the request_id is in state.pending. If expected_launch_id is specified, nothing is written to any other launch. " +
      "Answer to can_use_tool: AskUserQuestion selections go in response.response.updatedInput.answers). 1 to 20 lines per call.",
    inputSchema: {
      session_id: z.string(),
      lines: z.array(z.record(z.string(), z.unknown())).min(1).max(20),
      expected_launch_id: z.string().regex(/^[a-f0-9]{32}$/).optional().describe("Bind this write to the launch that owns the pending answer"),
    },
    outputSchema: {
      schema: z.literal("aiterm.stream-send.v1"),
      session_id: z.string(),
      launch_id: z.string(),
      accepted: z.number().int(),
      consumed: z.boolean().describe("Whether the host finished passing it to claude's stdin"),
      items: z.array(z.object({ type: z.string(), uuid: z.string().optional(), request_id: z.string().optional(), input_cursor: z.number().int() })),
    },
  },
  async ({ session_id, lines, expected_launch_id }) => {
    try {
      const result = await core.streamSend(session_id, lines, expected_launch_id);
      return { content: [{ type: "text" as const, text: JSON.stringify(result) }], structuredContent: { ...result } };
    } catch (e) { return fail(e); }
  },
);

registerRemoteAwareTool(
  "agent_auth",
  {
    description: "Starts, checks, cancels, and logs out the official CLI authentication of each harness. Aiterm owns the per-CLI commands and extraction of the auth URL/code; only each CLI stores credentials. " +
      "Shows the auth_ui stage and the official URL and choices. Send input to the same binding with respond; do not pass auth codes to pty_send / pty_key. " +
      "authenticated is the authentication result, separate from agent_launch startup readiness. remote has standard support like other tools. " +
      "start does nothing and returns authenticated when the official status is already authenticated. With relogin:true, starts the official login even if it appears authenticated " +
      "(when re-logging into another account, or when login expiry cannot be detected from the status). logout has the official CLI delete the saved login and returns blocked after confirming unauthenticated via the official status (Aiterm itself does not directly delete credential files). " +
      "Codex's official login erases the previous login the moment it starts only with keyring storage (cancelling midway does not restore it); a file-stored auth.json is staged and survives a cancel. For Antigravity, the official CLI erases the shared authentication and cache after confirmation on the authentication screen.",
    inputSchema: {
      harness: z.enum(["claude-code", "claude-machine", "codex-cli", "codex-machine", "grok-cli", "grok-machine", "cursor-cli", "cursor-machine", "antigravity-cli", "antigravity-machine", "opencode-machine"]),
      action: z.enum(["start", "status", "cancel", "respond", "input", "logout"]),
      text: z.string().optional().describe("action:\"input\". String to paste into the auth PTY (1 to 8192 characters, no control characters). Cannot be specified together with key"),
      submit: z.boolean().optional().describe("With action:\"input\", send Enter after text. Default false"),
      key: z.enum(["Enter", "Up", "Down", "Left", "Right", "Escape", "Tab", "Backspace", "Ctrl+C", "Space"]).optional().describe("action:\"input\". One key to send to the auth PTY. Cannot be specified together with text"),
      expected_binding: authBindingSchema.optional(),
      expected_prompt_digest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
      response: authResponseSchema.optional(),
      session_id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional(),
      cwd: z.string().optional().describe("Absolute path of the working directory where the official CLI runs"),
      env_vars: z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/)).optional().describe("Environment variable names to carry over into the auth PTY at start. Values are not returned in the receipt"),
      allowed_providers: allowedProvidersSchema.describe("opencode-machine only: exactly one provider to sign in to (start, and status without session_id). After sign-in the browser goes to a 127.0.0.1 address; when the browser is on another computer, send that address with action:\"input\" and submit:true"),
      relogin: z.boolean().optional().describe("At start, begin the official login even if the official status is already authenticated. Default false. When true, never returns a result that is authenticated with session_id null"),
      configuration_root: z.string().min(1).optional().describe("claude-code harness only. Settings root (CLAUDE_CONFIG_DIR) to authenticate. The accepted range is the same as agent_launch. Specifying a root different from the one set at start gives AGENT_CONFIGURATION_ROOT_REJECTED"),
      login: z.enum(["oauth_token"]).optional().describe("claude-code harness only, paired with token_file. start always runs `claude setup-token` without asking the status, and Aiterm writes the resulting token to token_file (owned by the user, 0600, replaced). " +
        "status is authenticated only when token_file is a non-empty regular file owned by the user with 0600 (.credentials.json is not checked). Nothing is written on failure or cancel. The receipt returns login"),
      token_file: z.string().min(1).optional().describe("Destination for login:\"oauth_token\". Accepts only <slot>/oauth-token under an allowed folder (environment variable AITERM_CLAUDE_TOKEN_ROOTS; if unset, <HOME>/.aiterm/claude-accounts. Up to 0.70.99 the previous fixed location is also accepted); others give AGENT_AUTH_TOKEN_FILE_REJECTED (not started)"),
    },
    outputSchema: {
      schema: z.literal("aiterm.agent-auth-result.v1"),
      auth_ui: authUiSchema.optional(),
      harness: z.enum(["claude-code", "claude-machine", "codex-cli", "codex-machine", "grok-cli", "grok-machine", "cursor-cli", "cursor-machine", "antigravity-cli", "antigravity-machine", "opencode-machine"]),
      status: z.enum(["waiting", "authenticated", "blocked", "failed"]),
      session_id: z.string().nullable(),
      url: z.string().nullable(),
      user_code: z.string().nullable(),
      input_required: z.boolean(),
      message: z.string().nullable(),
      account_label: z.string().nullable().optional().describe("Only when authenticated on the claude-code harness. The e-mail from the official status (for display, not a credential). null when unreadable"),
      login: z.enum(["oauth_token"]).optional().describe("Only when handled with login:\"oauth_token\". If absent, this Aiterm does not know that mode"),
      terminal: z.object({ screen: z.string(), cols: z.number(), rows: z.number(), seq: z.number(), alive: z.boolean(), redacted: z.boolean() }).optional()
        .describe("Current screen of the auth PTY (secrets masked, up to 16KiB). Attached while there is an auth PTY for start/status/input, and when it exited unauthenticated. Operate with action:\"input\""),
      relogin_safety: z.enum(["non_destructive", "destructive"]).optional().describe("status and start without a session. destructive means the current login is erased the moment the official login starts (Antigravity, Codex with keyring storage)"),
    },
  },
  async ({ harness, ...options }: any) => {
    try {
      const result = await core.authenticateAgent(kindForHarness(harness), options);
      return { content: [{ type: "text" as const, text: JSON.stringify(result) }], structuredContent: { ...result } };
    } catch (error) {
      if (error instanceof AuthResponseError) return { ...fail(error), structuredContent: {
        schema: "aiterm.auth-response-error.v1", harness, session_id: options.session_id ?? null,
        code: error.reason_code, effect: error.effect, message: error.message,
      } };
      return fail(error);
    }
  },
);

// ファスト（高速の応答。ADR 0114）。断りの符号は各harnessで共通で、文の先頭に付く。
const fastModeErrorCodes = ["FAST_MODE_NOT_SUPPORTED", "FAST_MODE_UNAVAILABLE", "FAST_MODE_MODEL_CONFLICT", "FAST_MODE_UNCONFIRMED"] as const;
const fastModeFailureSchema = z.object({
  code: z.enum(fastModeErrorCodes),
  message: z.string(),
});
const fastModeDesc =
  "Fast (the harness's high-speed responses. Cost and usage increase). A seat always wakes at normal speed. true switches that seat to fast; false sets normal speed " +
  "(false is accepted even for models without fast support). The switch stays on the seat only; whatever the harness wrote to the user's defaults is restored to the value right before the switch. " +
  "Refusals are identified by the code at the start of the message: FAST_MODE_NOT_SUPPORTED (that model does not support it), FAST_MODE_UNAVAILABLE (unavailable due to account or plan), " +
  "FAST_MODE_MODEL_CONFLICT (a fast-version ID was written in model while passing false), FAST_MODE_UNCONFIRMED (the state after switching cannot be confirmed).";

server.registerTool("agent_goal", {
  description: "Read or manage the CLI's real goal for an exact session/launch. clear removes the goal without stopping its turn; resume requires a paused goal. Editing objective resets native usage accounting. User mutations require trusted host provenance. No goal store or worker is created.",
  inputSchema: agentGoalInputSchema,
  outputSchema: agentGoalOutputSchema,
}, async (args, extra) => {
  try {
    const client = server.server.getClientVersion()?.name;
    // A terminal's goal call from the Aiterm that holds its binding carries the caller's origin on the private line,
    // which only that Aiterm can send (remote-terminal.md R5).
    const origin = relayedGoalOrigin(client) ?? (goalOrigin ? goalOrigin(extra) : goalOriginFromHost(client, extra._meta, server.server.getClientCapabilities()));
    if (origin !== "user" && origin !== "automatic") throw new Error("Invalid trusted goal provenance");
    // A terminal seat is addressed by session alone, like agent_configure (remote-terminal.md T2).
    const terminal = boundTerminalTarget(args.session_id);
    if (terminal) {
      try {
        const call = () => callRemoteTool(terminal, "agent_goal", args, undefined,
          origin === "user" ? { [GOAL_ORIGIN_PRIVATE_ENV]: "user" } : undefined, extra?._meta as Record<string, unknown> | undefined, undefined, undefined, extra?.signal);
        const remote = await call();
        return withErrorCode(remoteResult(terminal, remote));
      } catch (e) { return withErrorCode(fail(e)); }
    }
    const result = agentGoalWireResultSchema.parse(await core.agentGoal(agentGoalInputSchema.parse(args), origin));
    return { content: [{ type: "text" as const, text: JSON.stringify(result) }], structuredContent: { ...result },
      ...(["rejected", "outcome_unknown", "unavailable", "unsupported"].includes(result.outcome) ? { isError: true } : {}) };
  } catch (error) { return fail(error); }
});

registerRemoteAwareTool(
  "agent_configure",
  {
    description:
      "Changes model / reasoning effort / fast of a running Claude/Codex/Grok/Cursor/Antigravity agent session without restarting it, keeping the conversation context. " +
      "Uses each harness's standard CLI model operation. Changing Cursor's reasoning_effort is specified together with model. " +
      "On Claude Code seats it switches via \"this session only\" (s) on the /model selection screen and does not rewrite the defaults in the machine's ~/.claude/settings.json. " +
      "Versions without that choice, models not on the selection screen, and efforts not selectable for that model are refused without changing anything. " +
      "Specifying only fast is also accepted. " + fastModeDesc,
    inputSchema: {
      action: z.enum(["apply", "reconcile"]).optional().describe("Omitted means apply, as before. reconcile reads only the saved result fixed to the request and performs no input or reapplication"),
      request: configurationRequestSchema.optional().describe("Original request for tracked new apply/reconcile. id is a UUID saved before first issue, launch_id is the expected generation, digest is the SHA256 of the normalized request values. Cannot be attached retroactively to past incidents"),
      session_id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
      model: z.string().min(1).nullish().describe("The new model. If omitted, the model is not changed"),
      reasoning_effort: z.string().min(1).nullish().describe("The new reasoning effort. If omitted, the effort is not changed"),
      fast: z.boolean().nullish().describe("The new fast setting. If omitted, the seat's current state is not changed"),
      configuration_lock: z.enum(["lock", "unlock"]).optional().describe("For launchers. Locks or unlocks the seat's model / effort. Requires configuration_lock_key and cannot be combined with model, reasoning_effort, fast, request, or action. While locked, model / effort changes arriving as AI tool calls, pty_send /model and /effort, and pty_key Alt+P are refused (fast is exempt)"),
      configuration_lock_key: z.string().optional().describe("Lock key (16 to 128 printable ASCII characters including symbols). Aiterm stores only its sha256. Calls that change model / effort of a locked seat require this key. Only the launcher holds the key; do not give it to the seat's AI"),
    },
    outputSchema: configurationToolOutputSchema,
  },
  async ({ action, request, session_id, model, reasoning_effort, fast, configuration_lock, configuration_lock_key }) => {
    try {
      if (configuration_lock) {
        if (action || request || model != null || reasoning_effort != null || fast != null) throw new AitermError("CONFIGURATION_LOCK_INVALID: configuration_lock cannot be combined with other settings or action.", 2);
        const lock = applyConfigurationLock(session_id, configuration_lock, configuration_lock_key);
        return { content: [{ type: "text" as const, text: JSON.stringify({ session_id, configuration_lock: lock }) }],
          structuredContent: { schema: "aiterm.agent-configure-lock.v1" as const, session_id, configuration_lock: lock } };
      }
      if (model != null || reasoning_effort != null) {
        try { assertConfigurationKey(session_id, configuration_lock_key); }
        catch (e) { (e as AitermError).configurationFailure = { schema: "aiterm.agent-configure-error.v1", session_id, outcome: "not_applied", effect: "not_started" }; throw e; }
      }
      if (action === "reconcile") {
        if (!request || model != null || reasoning_effort != null || fast != null) throw new Error("CONFIGURATION_RECONCILE_INVALID: request required; settings forbidden");
        const result = reconcileConfigurationRequest({ ...request, session_id });
        return { content: [{ type: "text" as const, text: JSON.stringify(result) }], structuredContent: { ...result } };
      }
      if (request) {
        const tracked = await applyConfigurationRequest({ ...request, session_id }, { model, reasoning_effort, fast },
          () => core.configureAgent(session_id, { model, reasoning_effort, fast }, request.launch_id));
        return { content: [{ type: "text" as const, text: tracked.error?.message ?? JSON.stringify(tracked.receipt) }],
          structuredContent: { ...tracked.receipt }, ...(tracked.error ? { isError: true, ...configureErrorMeta(tracked.error) } : {}) };
      }
      const result = await core.configureAgent(session_id, { model, reasoning_effort, fast });
      return {
        content: [{ type: "text" as const, text: JSON.stringify(result) }],
        structuredContent: { ...result },
      };
    } catch (e) {
      return fail(e);
    }
  },
);

const agentModelChoiceSchema = z.object({
  id: z.string().describe("ID to pass to model of agent_launch / agent_configure"),
  display_name: z.string().nullable(),
  efforts: z.array(z.string()).describe("reasoning_effort values selectable for this model. Empty means effort is unsupported"),
  default_effort: z.string().nullable(),
  hidden: z.boolean().describe("Model the harness hides from its list (true only with Codex include_hidden)"),
  fast: z.boolean().describe("Whether this harness and model can switch to fast (fast: true of agent_launch / agent_configure). " +
    "On harnesses where fast is a separate model ID (Cursor, Grok), the fast version is not listed as a separate model; this field of the original model is true"),
});

registerRemoteAwareTool(
  "agent_models",
  {
    description:
      "Gets the model and reasoning effort candidates the harness currently returns, from that harness's official list. Sends no prompt or turn and consumes no inference. " +
      "Codex uses app-server model/list, Claude Code uses the models of stream-json initialize, Grok uses the modelState of agent stdio initialize, " +
      "Cursor is cursor-agent models split into bare model ID and effort. Antigravity returns the model families and thought levels of agy acp (id is a family; older effort-including IDs stay accepted). OpenCode returns <provider>/<model> IDs and the effort levels of opencode acp. The returned id and efforts can be passed as is to agent_launch / agent_configure. " +
      "Per-model fast is whether that model can switch to fast (the value the harness returns). fast_unavailable is the reason when no model can use it due to the account. " +
      "Failure to retrieve returns a MODEL_CATALOG_UNAVAILABLE error and a malformed format returns MODEL_CATALOG_INVALID; there is no fallback to another list. " +
      "With remote, returns the candidates of the harness on another machine.",
    inputSchema: {
      harness: z.enum(["claude-code", "claude-machine", "codex-cli", "codex-machine", "grok-cli", "grok-machine", "cursor-cli", "cursor-machine", "antigravity-cli", "antigravity-machine", "opencode-machine"]).describe("Harness to get candidates from"),
      cwd: z.string().nullish().describe("Working directory where the CLI runs (absolute path, optional). For harnesses whose candidates vary by project settings"),
      include_hidden: z.boolean().optional().describe("Also return models Codex hides from its list (default false). Other harnesses have no hidden models"),
      configuration_root: z.string().min(1).optional().describe("claude-code harness only. Settings root (CLAUDE_CONFIG_DIR) of the account whose list is read. The accepted range is the same as agent_launch (the default root, or directly under a parent listed in AITERM_CLAUDE_CONFIG_ROOTS). Others give AGENT_CONFIGURATION_ROOT_REJECTED. Omitted means the default root"),
      allowed_providers: allowedProvidersSchema.describe("opencode-machine only. List only the models of these providers"),
      env_vars: z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/)).optional().describe("opencode-machine only. Names of environment variables (API keys) a provider needs; values are read from this process"),
      claude_login: z.string().min(1).optional().describe("claude-code harness only. Login whose list is read (slot name, e.g. 1st). Uses <slot>/oauth-token under AITERM_CLAUDE_CONFIG_ROOTS as CLAUDE_CODE_OAUTH_TOKEN, the same as seat launch. The token is not exposed outside Aiterm. CLAUDE_LOGIN_UNAVAILABLE when unreadable. Omitted means the login in this Aiterm's env"),
    },
    outputSchema: {
      schema: z.literal("aiterm.agent-models.v1"),
      harness: z.enum(["claude-code", "claude-machine", "codex-cli", "codex-machine", "grok-cli", "grok-machine", "cursor-cli", "cursor-machine", "antigravity-cli", "antigravity-machine", "opencode-machine"]),
      source: z.string().describe("The harness's official entry point used for retrieval"),
      harness_version: z.string().nullable(),
      default_model: z.string().nullable().describe("The model the harness uses when model is omitted. null if it cannot be expressed as a listed ID"),
      efforts: z.array(z.string()).describe("Union of the efforts of all models"),
      adapter_efforts: z.record(z.string(), z.string()).describe("Efforts not in the harness's list that Aiterm's adapter added, with the reason"),
      fast_unavailable: fastModeFailureSchema.nullable().optional().describe(
        "Reason why fast cannot be used with any model on this account and machine (only when the harness can answer in advance; currently Claude Code). null when usable or unknown"),
      models: z.array(agentModelChoiceSchema),
    },
  },
  async ({ harness, cwd, include_hidden, configuration_root, claude_login, allowed_providers, env_vars }: any) => {
    try {
      const catalog = await core.listAgentModels(kindForHarness(harness), { cwd, include_hidden, configuration_root, claude_login, allowed_providers, env_vars });
      const result = agentModelsResult(harness, catalog);
      return {
        content: [{ type: "text" as const, text: JSON.stringify(result) }],
        structuredContent: { ...result },
      };
    } catch (e) {
      return fail(e);
    }
  },
);

// 新規APIの選択軸はharness。旧4 launcher名は移行期間中の薄いaliasとして同じ実装へ流す。
const kindForHarness = (harness: core.AgentHarness): core.AgentKind =>
  harness === "claude-code" || harness === "claude-machine" ? "claude"
    : harness === "codex-cli" || harness === "codex-machine" ? "codex"
    : harness === "cursor-cli" || harness === "cursor-machine" ? "cursor"
    : harness === "antigravity-cli" || harness === "antigravity-machine" ? "antigravity"
    : harness === "opencode-machine" ? "opencode" : "grok";
const fastModeLaunchDesc =
  "Fast (the harness's high-speed responses. Cost and usage increase). Omitted and false wake at normal speed (normal even if fast remains in the user's settings). " +
  "true wakes at normal speed, then switches the seat to fast. Launch is refused when the model does not support fast (FAST_MODE_NOT_SUPPORTED) and " +
  "when a fast-version ID is written in model while passing false (FAST_MODE_MODEL_CONFLICT). When it is unavailable due to the account or cannot be confirmed, " +
  "launch is not refused: the seat wakes at normal speed, and the result has fast false with the reason in fast_error. " +
  "Only when a fast-version ID is written directly in model and fast is omitted, it wakes with that ID as is (the returned fast is true).";
const agentModelDesc = (kind: core.AgentKind) =>
  kind === "claude"
    ? "Launch model (e.g. claude-sonnet-4-6). Claude CLI default if omitted"
    : kind === "codex"
    ? "Launch model (e.g. gpt-5.6-sol / gpt-5.6-terra / gpt-5.6-luna). If omitted, inherits the machine config / CLI default " +
      "(the machine-side pin applies as is. The effective value is stated in the launch response)"
    : kind === "cursor"
      ? "Base model selected in Cursor Agent CLI (e.g. gpt-5.6-luna). GPT / Claude / Grok etc. can be chosen; effort is specified separately. Cursor default if omitted"
    : "Launch model. grok-4.6 if omitted. An explicit model is checked against the live catalog before launch; if absent, errors without fallback";
const agentEffortDesc = (kind: core.AgentKind) =>
  kind === "claude"
    ? "Claude Code reasoning effort. low/medium/high/xhigh/max. CLI default if omitted"
    : kind === "codex"
      ? "reasoning effort (thinking level). low/medium/high/xhigh/max/ultra (depends on CLI / model version). " +
        "ultra is max reasoning plus proactive automatic delegation ON = beware of a sharp usage increase (only on explicit request). If omitted, machine config / CLI default."
      : kind === "cursor"
        ? "Cursor catalog effort. When specified, model is required; the adapter converts to the canonical model-effort ID and checks it against the live catalog."
        : "Grok Build reasoning effort. Available values follow the CLI / model live catalog. CLI / model default if omitted.";
// 全launcher共通の完了受信ガイド。machine callerはreceiptのwait_processをそのまま別process APIへ渡す。
// wait_commandは人間向け互換表示。文型は NON_BLOCKING_RULE と同じく「待たない」が先。
const agentCompletionDesc = NON_BLOCKING_RULE + "For result retrieval other than automatic delivery use pty_read(agent_transcript:true). ";
const agentEnvironmentDesc =
  `Shares the same HOME, cwd, project/user/local settings, MCP, plugin, skill, and permission/trust as the normal CLI. ` +
  `aiterm owns only the completion correlation state, per launch. The launched agent is given sub-agent self-awareness, parent session, ` +
  `delegation depth/lineage, and delegation_allowed=true, and necessary further delegation is permitted. ` +
  `When launching on another computer (a registered terminal), add terminal (the value passed by the terminal's registration source, as is) and cwd (the project folder on that terminal) to this launch. ` +
  `Do not launch here and then cd or ssh. Do not write secret values in any argument, prompt, or sent text; write only the names in env_vars. `;

const initialPromptDeliverySchema = z.object({
  status: z.enum(["not_requested", "not_sent", "submitted_unconfirmed", "started"]),
  reason: z.string(), turn_started: z.boolean().nullable(),
});
const agentStartupSchema = z.object({ status: z.enum(["ready", "not_checked", "blocked", "pending"]), reason: z.string() });

async function launchRemoteAgent(target: RemoteTarget, harness: core.AgentHarness, args: any, extra: { _meta?: unknown; signal?: AbortSignal }, privateEnv?: Record<string, string>, beforeIssue?: BeforeIssue): Promise<any> {
  if (args.image && args.image.length > 0) throw new core.AitermError("REMOTE_IMAGE_UNSUPPORTED: attaching images to another machine is not supported", 2);
  const acpAutoApprove = harness === "cursor-machine" || harness === "grok-machine" || harness === "opencode-machine";
  if (args.allowed_providers !== undefined && harness !== "opencode-machine")
    throw launchInputRefusal(harness, "allowed_providers can only be used with the opencode-machine harness. Remove it");
  if (args.auto_approve !== undefined && harness !== "antigravity-machine" && !acpAutoApprove)
    throw launchInputRefusal(harness, "auto_approve can be used only with the antigravity-machine, cursor-machine, grok-machine and opencode-machine harnesses.");
  if (args.auto_approve === true && args.write_scope === "read-only")
    throw launchInputRefusal(harness, "auto_approve:true cannot be specified on a read-only seat.");
  if (args.write_scope !== undefined && harness === "grok-machine") {
    throw launchInputRefusal(harness, "The grok-machine harness does not support effective enforcement of write_scope (grok 1.0.92's grok agent stdio does not apply --sandbox read-only or GROK_SANDBOX=read-only, and ACP modes are not provided either). Remove write_scope or use grok-cli");
  }
  // Refuse a settings_env the seat could not take here, not on the remote after the private line went out (a442f).
  if (args.settings_env !== undefined) {
    if (harness !== "claude-code" && harness !== "claude-machine") throw launchInputRefusal(harness, "settings_env can be used only with the claude-code and claude-machine harnesses. Remove it");
    try { checkSettingsEnv(args.settings_env); } catch (e) { throw e instanceof AitermError ? launchInputRefusal(harness, e.message) : e; }
  }
  let approves = false;
  try { approves = checkCallerApprove(args.mcp_config, harness, args.write_scope); }
  catch (e) { throw e instanceof AitermError ? launchInputRefusal(harness, e.message) : e; }
  // An Aiterm without fork_from would drop it and start a writable seat (ADR 0140), and one without Codex caller fields
  // would drop or refuse them: check the version first.
  // A remote that does not know the harness cannot name the refusal itself (its schema rejects the value): say it here, before anything is sent.
  // Several requirements can apply at once; the highest one decides.
  const requirements = [
    args.seat_role === "resident" ? { minimum: SEAT_ROLE_MINIMUM_VERSION, what: "seat_role resident" } : null,
    args.auto_approve !== undefined ? { minimum: acpAutoApprove ? ACP_AUTO_APPROVE_MINIMUM_VERSION : ANTIGRAVITY_REMOTE_MINIMUM_VERSION, what: "auto_approve" } : null,
    harness === "opencode-machine" ? { minimum: OPENCODE_MACHINE_HARNESS_MINIMUM_VERSION, what: "harness opencode-machine" }
    : harness === "claude-machine" ? { minimum: CLAUDE_MACHINE_HARNESS_MINIMUM_VERSION, what: "harness claude-machine" }
    : harness === "codex-machine" ? { minimum: CODEX_MACHINE_HARNESS_MINIMUM_VERSION, what: "harness codex-machine" }
    : harness === "cursor-machine" ? { minimum: CURSOR_MACHINE_HARNESS_MINIMUM_VERSION, what: "harness cursor-machine" }
    : harness === "grok-machine" ? { minimum: GROK_MACHINE_HARNESS_MINIMUM_VERSION, what: "harness grok-machine" }
    : harness === "antigravity-machine" ? { minimum: ANTIGRAVITY_REMOTE_MINIMUM_VERSION, what: "harness antigravity-machine" } : null,
    args.fork_from ? { minimum: FORK_MINIMUM_VERSION, what: "fork_from" } : null,
    args.post_launch !== undefined ? { minimum: POST_LAUNCH_MINIMUM_VERSION, what: "post_launch" } : null,
    args.settings_env !== undefined ? { minimum: SETTINGS_ENV_MINIMUM_VERSION, what: "settings_env" } : null,
    harness === "codex-cli" && (args.append_system_prompt !== undefined || args.mcp_config !== undefined)
      ? { minimum: CODEX_REMOTE_MINIMUM_VERSION, what: "append_system_prompt / mcp_config for codex-cli" } : null,
    !harness.startsWith("claude-") && Object.values(args.mcp_config?.mcpServers ?? {}).some(server => (server as { command?: unknown } | null)?.command !== undefined)
      ? { minimum: CALLER_STDIO_MINIMUM_VERSION, what: "a stdio mcp_config server" } : null,
    approves ? { minimum: CALLER_APPROVE_MINIMUM_VERSION, what: "mcp_config approve" } : null,
  ].filter(entry => entry !== null);
  const needs = requirements.reduce<{ minimum: string; what: string } | null>(
    (highest, entry) => highest === null || !versionAtLeast(highest.minimum, entry.minimum) ? entry : highest, null);
  if (needs) {
    const version = (await callRemoteTool(target, "pty_list", {}, 60_000, undefined, undefined, undefined, undefined, extra?.signal)).remote_version ?? "0.0.0";
    if (!versionAtLeast(version, needs.minimum))
      throw new AitermError(`REMOTE_AITERM_TOO_OLD: the remote runs Aiterm ${version}; ${needs.what} needs ${needs.minimum} or later`, 2);
  }
  // An older remote does not know `replace` (Grok, Cursor, Antigravity and Codex refuse the key): it keeps its old
  // precedence, where every caller server replaces a same-name one, so the key carries nothing there.
  if (args.mcp_config && JSON.stringify(withoutReplaceKeys(args.mcp_config)) !== JSON.stringify(args.mcp_config)
    && !versionAtLeast((target.trusted_ref ? terminalVersions.get(target.trusted_ref) : undefined)
      ?? (await callRemoteTool(target, "pty_list", {}, 60_000, undefined, undefined, undefined, undefined, extra?.signal)).remote_version ?? "0.0.0", CALLER_REPLACE_MINIMUM_VERSION))
    args = { ...args, mcp_config: withoutReplaceKeys(args.mcp_config) };
  const delivery = args.prompt || args.throughline_source_session ? await deliveryForRequest(extra, true) : null;
  // A terminal's claude_agent takes append_system_prompt / mcp_config since 0.65.0; its agent_launch drops them until this release.
  // claude_agent has no fork_from, so a fork always goes through agent_launch.
  const result = (target.trusted_ref || target.ssh) && harness === "claude-code" && !args.fork_from && args.post_launch === undefined && args.seat_role === undefined
    ? await callRemoteTool(target, "claude_agent", args, 600_000, privateEnv, undefined, undefined, undefined, extra.signal, beforeIssue)
    : await callRemoteTool(target, "agent_launch", { harness, ...args }, 600_000, privateEnv, undefined, undefined, undefined, extra.signal, beforeIssue);
  const structured = result.structuredContent ? withoutRemoteCommands(result.structuredContent) : undefined;
  const meta = remoteMeta(result);
  // The terminal's own launch refusal (e.g. Claude authentication preflight) keeps its structure and stays an error.
  if (!structured || result.isError && structured.schema === "aiterm.agent-launch-error.v1")
    return { content: [...result.content, remoteNote(target, result)], ...(structured ? { structuredContent: structured } : {}), isError: true,
      ...(meta ? { _meta: meta } : {}) };
  // The terminal names the seat; that name becomes a local binding and a part of local commands (remote-terminal.md T2).
  const session = structured.session_id;
  if (session !== undefined && session !== null) {
    if (typeof session !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(session))
      return fail(new AitermError("REMOTE_SESSION_INVALID: the other machine answered an invalid session_id; nothing was bound here. Operate the seat with the same remote after pty_list", 2));
    if (target.trusted_ref && core.localSeatHoldsName(session))
      return fail(new AitermError(`REMOTE_SESSION_CONFLICT: a seat on this computer already holds the name '${session}', so the terminal's seat was not bound to it. Close it on the terminal (terminal + pty_close) and launch with another session_name`, 2));
  }
  const cursor = remoteCursor(structured.event_cursor), inputId = remoteInputId(structured.input_id);
  try {
    if (delivery && cursor !== null) await registerRemoteDelivery(delivery, target, structured.session_id, cursor, null, inputId);
  } catch (e) {
    delivery?.failed(e);
    return fail(new Error(`The agent was launched on the other machine, but answer delivery could not be registered (session_id=${structured.session_id}): ${e instanceof Error ? e.message : String(e)}`));
  }
  const waited = await remoteCompletionWait(delivery, target, structured.session_id, cursor, inputId);
  // 現地が開始未確認を誤りで返す版（0.54.0以前）でも、ここでは誤りにしない（ADR 0093）。案内が無ければ足す。
  const unconfirmed = core.launchStartUnconfirmed(structured);
  const noted = result.content.some(item => item.type === "text" && item.text.includes(core.INITIAL_PROMPT_UNCONFIRMED_MARK));
  return {
    content: [...result.content, remoteNote(target, result),
      ...(unconfirmed && !noted
        ? [{ type: "text" as const, text: core.initialPromptUnconfirmedNote(structured.session_id, structured.initial_prompt.reason) }] : []),
      { type: "text" as const, text: `${target.trusted_ref ? "From now on, call this session with session_id only (add neither terminal nor remote)." : "From now on, when operating this session, call it with the same remote."}${deliveryIdLine(delivery)}` }],
    structuredContent: { ...structured, ...waited, ...(delivery?.result() ? { parent_delivery: delivery.result() } : {}),
      remote_host: remoteLabel(target), remote_version: result.remote_version },
    ...(result.isError && !unconfirmed ? { isError: true } : {}),
  };
}

/** First release whose agent_launch knows post_launch (a532b1). An older terminal strips the unknown field silently, so it is refused here. */
const POST_LAUNCH_MINIMUM_VERSION = "0.70.100";
/** First release whose agent_launch knows fork_from (ADR 0140). */
const FORK_MINIMUM_VERSION = "0.70.6";
const callerMcpOutputSchema = z.object({ dropped: z.array(z.string()), replaced: z.array(z.string()) }).optional()
  .describe("mcp_config only: caller servers dropped because the seat's own harness config defines the name, and those that replaced it (replace: true). A terminal below 0.70.62 does not return it");
/** First release that reads `replace` in a caller server (launch-identity-input.md "Caller name precedence"). */
const CALLER_REPLACE_MINIMUM_VERSION = "0.70.62";
/** First release that reads `approve` in a caller server; an older one refuses or, on Claude's file, passes the key through. */
const CALLER_APPROVE_MINIMUM_VERSION = "0.70.220";
/** First release with the claude-machine harness (a471, ruling 14). An older Aiterm's agent_launch schema rejects the harness value. */
const CLAUDE_MACHINE_HARNESS_MINIMUM_VERSION = "0.70.85";
/** First release with the codex-machine harness (cm-aiterm-elegg). An older Aiterm's agent_launch schema rejects the harness value. */
const CODEX_MACHINE_HARNESS_MINIMUM_VERSION = "0.70.124";
/** First release with the cursor-machine ACP harness. An older Aiterm's agent_launch schema rejects the harness value. */
const CURSOR_MACHINE_HARNESS_MINIMUM_VERSION = "0.70.126";
/** First release with the grok-machine ACP harness. An older Aiterm's agent_launch schema rejects the harness value. */
const GROK_MACHINE_HARNESS_MINIMUM_VERSION = "0.70.126";
const ACP_AUTO_APPROVE_MINIMUM_VERSION = "0.70.192";
/** First release with the opencode-machine harness. */
const OPENCODE_MACHINE_HARNESS_MINIMUM_VERSION = "0.70.210";
/** First release with stream_read / stream_send (a471, ruling 13). */
const MACHINE_INTERFACE_MINIMUM_VERSION = "0.70.84";
/** First release with single-seat MCP agent_wait over the dedicated remote wait lane (F9). */
const AGENT_WAIT_MINIMUM_VERSION = "0.70.154";
/** First release with agent_auth action:"logout". */
const AGENT_AUTH_LOGOUT_MINIMUM_VERSION = "0.70.153";
/** First release with agent_auth action:"input" (live auth PTY, AU-02c). An older terminal would reject the action after the call, so it is refused before anything is sent. */
const AGENT_AUTH_LIVE_PTY_MINIMUM_VERSION = "0.70.183";
/** First release with Windows psmux agent_auth respond & official agy acp --login. */
const AGENT_AUTH_WIN_RESPOND_MINIMUM_VERSION = "0.70.155";
const MACHINE_STREAM_LAUNCH_MINIMUM_VERSION = "0.70.125";
/** First release whose claude_agent / agent_launch takes settings_env (a442f); an older one would drop it and start the seat without it. */
const SETTINGS_ENV_MINIMUM_VERSION = "0.70.76";
/** First release whose agent_launch takes seat_role ("delegated" | "resident"). */
const SEAT_ROLE_MINIMUM_VERSION = "0.70.134";
/** First release whose agent_launch takes append_system_prompt / mcp_config for codex-cli, and the first a terminal may run a Codex seat on. */
const CODEX_REMOTE_MINIMUM_VERSION = "0.70.7";
/** First release that takes a stdio (`command`) mcp_config server for the non-Claude harnesses. */
const CALLER_STDIO_MINIMUM_VERSION = "0.70.193";
/** Oldest terminal Aiterm per harness, checked before the private line. */
const TERMINAL_MINIMUM_VERSION: Record<string, string> = {
  "claude-code": REMOTE_MINIMUM_VERSION, "claude-machine": CLAUDE_MACHINE_HARNESS_MINIMUM_VERSION, "codex-cli": CODEX_REMOTE_MINIMUM_VERSION, "codex-machine": CODEX_MACHINE_HARNESS_MINIMUM_VERSION,
  "grok-cli": REMOTE_CLI_OPS_VERSION, "grok-machine": GROK_MACHINE_HARNESS_MINIMUM_VERSION, "cursor-cli": REMOTE_CLI_OPS_VERSION, "cursor-machine": CURSOR_MACHINE_HARNESS_MINIMUM_VERSION, "antigravity-cli": ANTIGRAVITY_REMOTE_MINIMUM_VERSION, "antigravity-machine": ANTIGRAVITY_REMOTE_MINIMUM_VERSION,
  "opencode-machine": OPENCODE_MACHINE_HARNESS_MINIMUM_VERSION,
};
const terminalVersions = new Map<string, string>();
/** The private side of a remote launch (R5): env_vars values read from this process, and mcp_config header values moved to the private line. */
function remotePrivateInputs(harness: core.AgentHarness, args: any): { privateEnv: Record<string, string>; mcpConfig: any } {
  const privateEnv: Record<string, string> = {};
  for (const name of args.env_vars ?? []) { const value = launchEnvValue(name); if (value !== undefined) privateEnv[name] = value; }
  let mcpConfig = args.mcp_config;
  if (mcpConfig) {
    const extracted = extractMcpHeaders(mcpConfig);
    Object.assign(privateEnv, extracted.env);
    mcpConfig = extracted.config;
    // Not every server shape can be carried: refuse here, not on the remote after the private line was sent (Claude reads its own).
    if (!harness.startsWith("claude-")) try { parseCallerMcp(mcpConfig, harness.split("-")[0]!.toUpperCase() as CallerLabel); }
    catch (e) { throw launchInputRefusal(harness, (e as Error).message); }
  }
  return { privateEnv, mcpConfig };
}

/** The terminal-local port of this binding's live route back, else undefined (R25: never a default port). */
async function terminalForwardPort(ref: string): Promise<number | undefined> {
  const status = forwardStatus(ref);
  if (status.ready && status.port !== null) return status.port;
  const ingress = storedIngress(ref);
  if (ingress === undefined) return undefined;
  // A route that does not come up leaves the seat without the variable; it never stops the launch.
  try { return await ensureSeatForward(ref, ingress); }
  catch (e) { process.stderr.write(`aiterm: AITERM_SEAT_FORWARD_PORT unset (${(e as Error).message})\n`); return undefined; }
}

/** A seat on a BellTeam terminal (remote-terminal.md "One launch path"). Same launch arguments plus terminal + cwd. */
async function launchTerminalAgent(harness: core.AgentHarness, terminal: TerminalArgument, args: any, extra: { _meta?: unknown; signal?: AbortSignal }): Promise<any> {
  try {
    if (args.remote) throw new AitermError("TERMINAL_INVALID: use terminal or remote, not both; for a registered terminal pass only terminal", 2);
    const minimum = TERMINAL_MINIMUM_VERSION[harness];
    // Every real harness is routed since 0.70.9; this only guards a name outside the five.
    if (!minimum) throw new AitermError(`TERMINAL_HARNESS_UNSUPPORTED: ${harness} is not a harness a terminal can run`, 2);
    const cwdForm = "TERMINAL_INVALID: cwd is required with terminal: the absolute project folder on that terminal in its own form (a POSIX path starting with / on macOS and Linux, X:\\folder with backslashes on Windows; never launch locally and cd)";
    if (!terminalCwdFits(args.cwd, terminal.os)) throw new AitermError(cwdForm, 2);
    if (args.require_existing_resume) throw new AitermError("TERMINAL_INVALID: require_existing_resume is local-only", 2);
    const target = terminalRemoteTarget(terminal);
    // Without a declared os the cwd form is checked against the probed system, still before any session.
    if (!terminalCwdFits(args.cwd, await checkTerminalPlatform(target, terminal.os))) throw new AitermError(cwdForm, 2);
    // The private line is sent before the server answers; check its version first so an old one never sees it.
    let version = terminalVersions.get(target.trusted_ref);
    if (!version) {
      version = (await callRemoteTool(target, "pty_list", {}, 60_000, undefined, undefined, undefined, undefined, extra?.signal)).remote_version ?? "0.0.0";
      terminalVersions.set(target.trusted_ref, version);
    }
    if (!versionAtLeast(version, minimum))
      throw new AitermError(`REMOTE_AITERM_TOO_OLD: the terminal runs Aiterm ${version}; ${minimum} or later is required (update Aiterm on the terminal)`, 2);
    const { privateEnv, mcpConfig: extractedConfig } = remotePrivateInputs(harness, args);
    const mcpConfig = extractedConfig;
    const envVars = [...new Set([...(args.env_vars ?? []), ...Object.keys(privateEnv)])];
    // After envVars: the port goes on the private line only, so the terminal never saves it in the resume recipe.
    const port = await terminalForwardPort(target.trusted_ref);
    // A named seat is bound right before the launch call is sent: an answer that never comes must not lose the seat. A name a
    // seat here holds waits for the answer (which refuses it), so its calls keep reaching this computer meanwhile.
    const name: unknown = args.session_name;
    let undo: (() => void) | undefined;
    const bindEarly = typeof name === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(name) && !core.localSeatHoldsName(name)
      ? () => { undo = bindTerminalSession(name, target.trusted_ref); return {}; } : undefined;
    const result = await launchRemoteAgent(target, harness,
      { ...args, ...(envVars.length ? { env_vars: envVars } : {}), ...(mcpConfig ? { mcp_config: mcpConfig } : {}) }, extra,
      port === undefined ? privateEnv : { ...privateEnv, AITERM_SEAT_FORWARD_PORT: String(port) }, bindEarly);
    const answered = withTerminalLaunchAction(result, harness);
    const session = result?.structuredContent?.session_id;
    // The answer is the caller's whatever happens to the map: a failed write is said, never swapped for the answer.
    try {
      if (undo && launchNeverStarted(answered)) undo();
      else if (typeof session === "string") bindTerminalSession(session, target.trusted_ref);
    } catch (e) {
      return withErrorCode({ ...answered, content: [...answered.content, { type: "text", text: `aiterm: the terminal binding of this session was not updated: ${(e as Error).message}` }] });
    }
    return withErrorCode(answered);
  } catch (e) { return withErrorCode(withTerminalLaunchAction(fail(e), harness)); }
}

/** a532b1: the caller's post_launch command after this seat was launched or resumed. Never fails the launch; undefined when none was given. */
async function postLaunchFor(session: string, spec: unknown, args: { env_vars?: string[]; mcp_config?: any }): Promise<PostLaunchResult | undefined> {
  if (spec === undefined || spec === null) return undefined;
  let meta: ReturnType<typeof loadAgentMetadata> | null = null;
  try { meta = loadAgentMetadata(session); } catch { /* the seat exists but its record is unreadable: still run the command as a launch */ }
  return runPostLaunch(spec as any, { session, event: meta?.resumed_from ? "resume" : "launch", cwd: meta?.cwd, names: consumedPrivateNames(args) });
}

async function launchAgent(
  kind: core.AgentKind,
  args: any,
  extra: { _meta?: unknown },
  claudeHarness?: "claude-code" | "claude-machine",
  codexHarness?: "codex-cli" | "codex-machine",
  cursorHarness?: "cursor-cli" | "cursor-machine",
  grokHarness?: "grok-cli" | "grok-machine",
  antigravityHarness?: "antigravity-cli" | "antigravity-machine",
): Promise<any> {
  const { prompt, image, throughline_source_session, throughline_supplement_file, model, reasoning_effort, fast, env_vars, cwd, session_name, launch_operation_id, write_scope, auto_approve, trust_project, require_existing_resume, configuration_root, append_system_prompt, mcp_config, settings_env, fork_from, post_launch, seat_role, allowed_providers } = args;
  const supportsWriteScope = kind !== "claude" && grokHarness !== "grok-machine";
  let delivery: DeliveryRequest | null = null;
  try {
    if (!supportsWriteScope && write_scope !== undefined) {
      if (grokHarness === "grok-machine") {
        throw launchInputRefusal("grok-machine", "The grok-machine harness does not support effective enforcement of write_scope (grok 1.0.92's grok agent stdio does not apply --sandbox read-only or GROK_SANDBOX=read-only, and ACP modes are not provided either). Remove write_scope or use grok-cli");
      }
      throw launchInputRefusal(core.agentHarness(kind), "The claude-code harness does not support write_scope. Remove it");
    }
    if (require_existing_resume && ((image?.length ?? 0) > 0 || prompt != null || throughline_source_session != null || throughline_supplement_file != null))
      throw launchInputRefusal(core.agentHarness(kind), "require_existing_resume is promptless");
    if (!require_existing_resume) await core.maintainAgentIdleClocks();
    const hasImages = Boolean(image && image.length > 0);
    if (hasImages) core.validateAttachedImages(image);
    const initialPrompt = core.normalizeImagePrompt(prompt, hasImages) ?? undefined;
    if (initialPrompt || throughline_source_session) delivery = await deliveryForRequest(extra);
    let inputId: string | undefined;
    const [sid, hint, eventCursor, submitResidue, initialDelivery, startup, fastState] = await core.openAgentWithInitialPrompt(kind, {
      prompt: initialPrompt,
      images: hasImages ? image : undefined,
      throughline_source_session,
      throughline_supplement_file,
      model: model ?? undefined,
      reasoning_effort: reasoning_effort ?? undefined,
      fast: fast ?? undefined,
      env_vars,
      trust_project,
      auto_approve,
      allowed_providers,
      seat_role,
      before_send: async boundary => { inputId = boundary.input_id; await delivery?.before_send(boundary); },
      cwd: cwd ?? undefined,
      session_name: session_name ?? undefined,
      require_existing_resume,
      configuration_root,
      append_system_prompt,
      mcp_config,
      settings_env,
      claude_harness: kind === "claude" ? claudeHarness : undefined,
      codex_harness: kind === "codex" ? codexHarness : undefined,
      cursor_harness: kind === "cursor" ? cursorHarness : undefined,
      grok_harness: kind === "grok" ? grokHarness : undefined,
      antigravity_harness: kind === "antigravity" ? antigravityHarness : undefined,
      launch_operation_id: launch_operation_id ?? undefined,
      ...(supportsWriteScope ? { write_scope } : {}),
      ...(fork_from ? { fork_from } : {}),
    });
    // A pending resume sent no prompt: its delivery request is not left waiting.
    if (startup.status === "pending") delivery?.failed(new core.AitermError("AGENT_RESUME_PENDING: the initial prompt was not sent because resume is pending.", 2));
    const postResult = await postLaunchFor(sid, post_launch, { env_vars, mcp_config });
    const forkOf = fork_from ? loadAgentMetadata(sid).fork_of : undefined;
    const launched = loadAgentMetadata(sid);
    const structured = {
      schema: "aiterm.agent-launch-result.v1" as const,
      provider: kind,
      harness: core.agentHarness(launched),
      ...(isAcpMachineSeat(launched) ? { auto_approve: launched.auto_approve === true } : {}),
      session_id: sid,
      managed_completion: true,
      event_cursor: eventCursor,
      ...completionWait(delivery, sid, eventCursor, undefined, inputId),
      ...(inputId ? { input_id: inputId } : {}),
      ...(delivery?.result() ? { parent_delivery: delivery.result() } : {}),
      submit_residue: submitResidue,
      initial_prompt: initialDelivery,
      startup,
      fast: fastState.fast,
      fast_error: fastState.fast_error,
      ...(supportsWriteScope && write_scope !== undefined
        ? {
            write_scope,
            write_scope_enforcement:
              write_scope === "read-only"
                ? "enforced_read_only" as const
                : "declaration_only_unsupported" as const,
          }
        : {}),
      ...(forkOf ? { fork_of: { session_id: forkOf.session_id, vendor_session_id: forkOf.vendor_session_id, write_ban: forkOf.write_ban } } : {}),
      ...(mcp_config != null ? { caller_mcp: loadAgentMetadata(sid).caller_mcp ?? { dropped: [], replaced: [] } } : {}),
      ...(postResult ? { post_launch: postResult } : {}),
    };
    // 開始未確認（submitted_unconfirmed）は誤りにしない。sessionは立ち、promptは入力欄を離れ、配送も登録済み。
    // 誤りで返すとClaude Code親は受け口のhookを走らせず、子の回答が届かない（ADR 0093）。状態はinitial_promptと本文で伝える。
    const fastLine = fastState.fast_error
      ? `\nfast: false (woke at normal speed). ${fastState.fast_error.message}`
      : fast === true ? `\nfast: ${fastState.fast}` : "";
    return {
      content: [{ type: "text" as const, text: `session_id: ${sid}\n${hint}${fastLine}${deliveryIdLine(delivery)}` }],
      structuredContent: structured,
    };
  } catch (e) {
    delivery?.failed(e);
    if (e instanceof core.AgentLaunchPromptError) {
      await postLaunchFor(e.session_id, post_launch, { env_vars, mcp_config });
      return {
        ...fail(e),
        structuredContent: {
          schema: "aiterm.agent-launch-result.v1", provider: kind, harness: core.agentHarness(kind),
          session_id: e.session_id, managed_completion: true, event_cursor: e.event_cursor,
          ...completionWait(delivery, e.session_id, e.event_cursor),
          ...(delivery?.result() ? { parent_delivery: delivery.result() } : {}),
          submit_residue: null, initial_prompt: e.initial_prompt, startup: e.startup,
        },
      };
    }
    return withErrorCode(fail(e));
  }
}

function registerAgentTool(
  toolName: string,
  kind: core.AgentKind,
  desc: string,
): void {
  const correlatedLaunchSchema: Record<string, z.ZodTypeAny> = {};
  const supportsWriteScope = kind !== "claude";
  const writeScopeInputSchema: Record<string, z.ZodTypeAny> = supportsWriteScope
    ? {
        write_scope: z.string().min(1).optional().describe("Capability declaration. read-only, or a description string of paths where writes are allowed. On supporting harnesses, read-only is effectively enforced by the CLI's standard read-only surface"),
      }
    : {};
  const writeScopeOutputSchema: Record<string, z.ZodTypeAny> = supportsWriteScope
    ? {
        // write_scope省略時は既存launch receiptを完全に保つため両fieldを出さない。
        write_scope: z.string().optional(),
        write_scope_enforcement: z.enum(["enforced_read_only", "declaration_only_unsupported"]).optional(),
      }
    : {};
  if (kind === "claude") {
    correlatedLaunchSchema.configuration_root = z.string().min(1).optional().describe("Absolute path of the Claude Code settings root (CLAUDE_CONFIG_DIR). Only the default root (~/.claude, without CLAUDE_CONFIG_DIR) or directly under a parent listed in AITERM_CLAUDE_CONFIG_ROOTS. Others give AGENT_CONFIGURATION_ROOT_REJECTED. When resuming a hibernated seat, it can be changed only if the new root has the record of the same conversation");
    correlatedLaunchSchema.launch_operation_id = z
      .string()
      .regex(/^sha256:[0-9a-f]{64}$/)
      .optional()
      .describe("Exact replay correlation ID for a Claude launch without prompt. session_name required");
  }
  server.registerTool(
    toolName,
    {
      description: desc,
      inputSchema: {
        prompt: z.string().nullish().describe("First prompt passed at launch (optional). Returns immediately after sending without waiting"),
        throughline_source_session: z
          .string()
          .min(1)
          .optional()
          .describe("Reads memory from a Throughline session on the same machine without changing ownership and injects it before the mission in prompt"),
        throughline_supplement_file: z
          .string()
          .min(1)
          .optional()
          .describe("Project-bound long-term memory / knowledge supplement JSON path passed as is to Throughline 0.10.8 or later"),
        model: z.string().nullish().describe(agentModelDesc(kind)),
        // CLI／model側の値集合が版で変わるため公開enumでは縛らない（core側も同方針）。
        reasoning_effort: z.string().nullish().describe(agentEffortDesc(kind)),
        fast: z.boolean().nullish().describe(fastModeLaunchDesc),
        env_vars: z.array(z.string()).optional().describe("Environment variable names the launched agent inherits from the current MCP process. Values are not passed in tool arguments"),
        trust_project: z.boolean().optional().describe("Trust the target project and proceed with the known workspace, project hooks, and initial MCP consent during launch"),
        cwd: z.string().nullish().describe("Working directory (target repository root etc., optional). Required when terminal is given: the absolute path of the project folder on that terminal"),
        terminal: terminalCompactField,
        session_name: z.string().nullish().describe("Session name (numbered automatically if omitted)"),
        ...(kind === "claude" ? {
          append_system_prompt: z.string().min(1).optional().describe("Launch instructions added to the system prompt; kept in Aiterm state, not in the project or home"),
          mcp_config: z.object({ mcpServers: z.record(z.string(), z.unknown()) }).strict().optional().describe("Extra MCP servers for this seat; write secrets as ${ENV} names given in env_vars, never as literals. A same-name server of the seat's own config wins and the entry is dropped (caller_mcp.dropped) unless it has replace: true"),
          settings_env: z.record(z.string(), z.string()).optional().describe("claude-code only. Environment values (name -> value) written into this seat's per-launch Claude settings `env` block on every machine, and again on resume. Nothing is set when omitted. Not for secrets: AITERM_*, CLAUDE_CONFIG_DIR and names ending TOKEN/KEY/SECRET/PASSWORD/CREDENTIAL/AUTH are refused (use env_vars by name). A remote below 0.70.76 refuses with REMOTE_AITERM_TOO_OLD"),
        } : {}),
        ...writeScopeInputSchema,
        ...correlatedLaunchSchema,
      },
      outputSchema: {
        schema: z.literal("aiterm.agent-launch-result.v1"),
        initial_prompt: initialPromptDeliverySchema,
        startup: agentStartupSchema,
        provider: z.literal(kind),
        harness: z.literal(core.agentHarness(kind)),
        session_id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
        managed_completion: z.boolean().describe("Backward-compatibility field. true means aiterm completion correlation is active, not that the project/user environment is isolated"),
        // 起動時promptでturnが走っている時だけ非null。wait_processがmachine向けprocess境界、
        // wait_commandは人間向け互換表示。
        event_cursor: z.number().int().nullable(),
        input_id: z.string().regex(/^[a-f0-9]{32}$/).optional(),
        wait_process: waitProcessOutputSchema,
        wait_command: z.string().nullable(),
        parent_delivery: parentDeliveryOutputSchema.optional(),
        // 初回prompt dispatch後のsubmit座礁観測（additive）。true=composerに残存を確認（submit未成立の疑い）/
        // false=残存を観測せず（submit成立の保証ではない）/ null=promptなし・判定不能。
        submit_residue: z.boolean().nullable(),
        fast: z.boolean().optional().describe("The seat's fast state after waking"),
        fast_error: fastModeFailureSchema.nullable().optional().describe("Reason it woke at normal speed although fast was requested"),
        ...writeScopeOutputSchema,
        caller_mcp: callerMcpOutputSchema,
      },
    },
    async ({ terminal, ...args }: any, extra) => terminal ? launchTerminalAgent(core.agentHarness(kind), parseCompactArgument(terminalArgumentSchema, terminal, "terminal"), args, extra) : launchAgent(kind, args, extra),
  );
}

server.registerTool(
  "agent_launch",
  {
    description:
      "Launches an agent into a persistent session from a single standard entry point. harness is the execution base that owns the agent loop, authentication, hooks, and transcript; " +
      "model is the inference model that harness selects, a separate axis. Choosing GPT / Claude / Grok etc. from the Cursor harness keeps the Cursor method of completion correlation. " +
      "Composer is one of Cursor's models, neither a harness nor a Grok model. Specify with harness=cursor-cli and model=composer-2.5-fast (or composer-2.5). " +
      "With remote, the same launch is performed by Aiterm on another machine reached over SSH, and completion reaches the parent in the same form. " +
      agentEnvironmentDesc + agentCompletionDesc,
    inputSchema: {
      require_existing_resume: z.boolean().optional().describe("Resume an existing saved conversation only; missing or unsupported target never creates a new session. Requires session_name and no prompt; local-only."),
      configuration_root: z.string().min(1).optional().describe("Absolute path of the Claude Code settings root (CLAUDE_CONFIG_DIR). Only the default root (~/.claude, without CLAUDE_CONFIG_DIR) or directly under a parent listed in AITERM_CLAUDE_CONFIG_ROOTS. Others give AGENT_CONFIGURATION_ROOT_REJECTED. When resuming a hibernated seat, it can be changed only if the new root has the record of the same conversation" + ". claude-code harness only"),
      harness: z.enum(["claude-code", "claude-machine", "codex-cli", "codex-machine", "grok-cli", "grok-machine", "cursor-cli", "cursor-machine", "antigravity-cli", "antigravity-machine", "opencode-machine"]).describe("Execution base that owns the agent loop, session, hooks, transcript, and authentication"),
      prompt: z.string().nullish().describe("First prompt passed at launch (optional). Returns immediately after sending without waiting"),
      image: z.array(z.string()).optional().describe("Absolute paths of image files attached to the first prompt (png/jpg/jpeg/gif/webp)"),
      throughline_source_session: z.string().min(1).optional().describe("Injects read-only context from a Throughline session on the same machine into the first prompt"),
      throughline_supplement_file: z.string().min(1).optional().describe("Project-bound long-term memory / knowledge supplement JSON path passed as is to Throughline 0.10.8 or later"),
      model: z.string().nullish().describe("Model the harness selects. A model ID in the live catalog, not a provider name"),
      reasoning_effort: z.string().nullish().describe("Thinking level the harness adapter converts to the standard CLI expression. Cursor requires model to be specified too"),
      fast: z.boolean().nullish().describe(fastModeLaunchDesc),
      allowed_providers: allowedProvidersSchema.describe("opencode-machine only. OpenCode provider IDs the seat is limited to; other providers are neither listed nor accepted. Omitted on a new seat: OpenCode's own configuration decides. Giving it on a resume replaces providers, model (then required), reasoning_effort and env_vars (the complete new list) as one set"),
      auto_approve: z.boolean().optional().describe("antigravity-machine, cursor-machine, grok-machine and opencode-machine only. Auto-approve all native tool permissions. Defaults to false on a fresh seat; omit on resume to keep the saved choice. Incompatible with read-only."),
      env_vars: z.array(z.string()).optional().describe("Environment variable names inherited from the current MCP process"),
      trust_project: z.boolean().optional().describe("Trust the target project and proceed with the known workspace, project hooks, and initial MCP consent during launch"),
      cwd: z.string().nullish().describe("Working directory (absolute path, optional). Required when terminal is given: the absolute path of the project folder on that terminal"),
      session_name: z.string().nullish().describe("Aiterm session name (numbered automatically if omitted)"),
      write_scope: z.string().min(1).optional().describe("Capability declaration. read-only is effectively enforced by the standard read-only surface of supporting harnesses"),
      launch_operation_id: z.string().regex(/^sha256:[0-9a-f]{64}$/).optional().describe("Used only for Claude Code exact replay correlation without prompt"),
      remote: remoteInputField,
      terminal: terminalArgumentSchema.optional().describe(terminalArgumentDescription),
      append_system_prompt: z.string().min(1).optional().describe("Launch instructions added to the system prompt; kept in Aiterm state, not in the project or home. Never put secrets here. Codex: appended to developer_instructions after Aiterm's marker; Grok: appended to --rules; Antigravity: an always-on rule in the seat's own --add-dir folder; at most 64 KiB for these. Cursor has no system-prompt channel: the text goes in front of the first prompt, or of the first input sent to a promptless seat (at most 64 KiB)"),
      mcp_config: z.object({ mcpServers: z.record(z.string(), z.unknown()) }).strict().optional().describe("Extra MCP servers for this seat. Secrets: write ${NAME} and list NAME in env_vars, never a literal. Codex, Grok, Cursor and Antigravity take http servers {type?: \"http\", url, headers?, replace?: boolean} (a literal header, 'Authorization: Bearer ${NAME}' or a header whose whole value is ${NAME}) and stdio servers {type?: \"stdio\", command, args?: string[], env?: {NAME: string}, replace?: boolean} (an env value is a literal or exactly ${NAME} with the key NAME; no ${} in command or args; no cwd or other key). Other shapes, and a ${NAME} with no value at launch, are refused before the seat starts. A server the seat's own harness config already defines under the same name is dropped for this seat (listed in caller_mcp.dropped) unless its entry has replace: true; then it replaces that server (Codex: over a user stdio server of that name, an http entry runs Aiterm's relay to the given url and a stdio entry runs as given with cwd set to the seat's; a stdio entry over a user http server is dropped instead). Cursor runs a server as plugin-aiterm-caller-<name> beside a same-name user server, so nothing is dropped there. Codex only: an entry with approve: true has its tools run without an approval (a seat with approval_policy never refuses them otherwise); refused on other harnesses and on a read-only seat"),
      settings_env: z.record(z.string(), z.string()).optional().describe("claude-code only. Environment values (name -> value) written into this seat's per-launch Claude settings `env` block on every machine, and again on resume. Nothing is set when omitted. Not for secrets: AITERM_*, CLAUDE_CONFIG_DIR and names ending TOKEN/KEY/SECRET/PASSWORD/CREDENTIAL/AUTH are refused (use env_vars by name). A remote below 0.70.76 refuses with REMOTE_AITERM_TOO_OLD"),
      post_launch: postLaunchSchema.optional().describe("A command {command: string[]} run once after every launch and resume of this seat, by the Aiterm that created the native seat (a terminal-bound launch: the terminal's), as the seat's user in its cwd, no shell, 10 s (argv[0] \"node\" = the Node this Aiterm runs on). Environment: AITERM_SESSION_ID, AITERM_HOOK_EVENT (launch/resume), AITERM_SEAT_FORWARD_PORT (terminal-bound, when the seat has a route back; the seat itself has it too from terminal 0.70.191), AITERM_SESSION_ALIVE (JSON argv of aiterm-session-alive), and the private values this launch consumed (env_vars, ${NAME} header references): never argv. It never fails the launch; the result carries post_launch {status, exit_code}. Not saved: send it on every launch and resume. Needs Aiterm 0.70.100 on the terminal."),
      seat_role: z.enum(["delegated", "resident"]).optional().describe("Role of the launched seat. Omitted or \"delegated\" keeps the previous reporting instructions for sub-agents. \"resident\" is for top-level host-managed resident seats (host-root/depth 1): technical lineage and actual delegation are kept, the instructions to report to the parent are removed, and the reporting destination rules are left to the caller (append_system_prompt). Refused for nested delegated child seats (depth>=2). On another machine requires 0.70.134 or later"),
      fork_from: z.object({
        session_id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).describe("The main Aiterm seat on the same machine (the terminal or remote when given)"),
        fork_id: z.string().min(1).max(200).optional().describe("Caller's fork ID, passed to the seat as THROUGHLINE_FORK_ID"),
      }).strict().optional().describe("claude-code and codex-cli. Start a disposable fork of that seat's latest saved conversation, in its cwd, with the main's tools and MCP. Every write inside that cwd (the project folder) is refused below the tools for the whole process tree (Linux Landlock, macOS sandbox-exec, Windows restricted token + folder deny ACE); everything else is allowed. Requires a prompt; no write_scope. Close it after its answer"),
    },
    outputSchema: {
      schema: z.literal("aiterm.agent-launch-result.v1"),
      initial_prompt: initialPromptDeliverySchema,
      startup: agentStartupSchema,
      remote_host: z.string().optional().describe("Connection target when launched on another machine"),
      remote_version: z.string().nullable().optional().describe("Aiterm version of the other machine"),
      harness: z.enum(["claude-code", "claude-machine", "codex-cli", "codex-machine", "grok-cli", "grok-machine", "cursor-cli", "cursor-machine", "antigravity-cli", "antigravity-machine", "opencode-machine"]),
      provider: z.enum(["claude", "codex", "grok", "cursor", "antigravity", "opencode"]).describe("Legacy compatibility field. New integrations use harness"),
      session_id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
      managed_completion: z.boolean(),
      event_cursor: z.number().int().nullable(),
        input_id: z.string().regex(/^[a-f0-9]{32}$/).optional(),
      wait_process: waitProcessOutputSchema,
      wait_command: z.string().nullable(),
      parent_delivery: parentDeliveryOutputSchema.optional(),
      submit_residue: z.boolean().nullable(),
      fast: z.boolean().optional().describe("The seat's fast state after waking (absent for other machines on versions that do not return this field)"),
      fast_error: fastModeFailureSchema.nullable().optional().describe("Reason it woke at normal speed although fast was requested"),
      auto_approve: z.boolean().optional(),
      write_scope: z.string().optional(),
      write_scope_enforcement: z.enum(["enforced_read_only", "declaration_only_unsupported"]).optional(),
      caller_mcp: callerMcpOutputSchema,
      post_launch: z.object({ status: z.enum(["ok", "failed", "timeout"]), exit_code: z.number().int().nullable() }).optional().describe("The result of the caller's post_launch command (absent when none was given)"),
      fork_of: z.object({ session_id: z.string(), vendor_session_id: z.string(),
        write_ban: z.object({ path: z.string(), method: z.enum(["landlock", "seatbelt", "restricted-token"]) }) }).optional().describe("The seat this fork copies and the folder it cannot write"),
    },
  },
  async ({ harness, remote, terminal, ...args }: any, extra) => {
    if (terminal) return launchTerminalAgent(harness, terminal, { ...args, ...(remote ? { remote } : {}) }, extra);
    if (remote && args.require_existing_resume) return fail(typeof args.session_name === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(args.session_name)
      ? new AgentResumeUnavailableError(args.session_name)
      : launchInputRefusal(harness, "require_existing_resume requires session_name"));
    if (!remote) return launchAgent(
      kindForHarness(harness),
      args,
      extra,
      harness === "claude-code" || harness === "claude-machine" ? harness : undefined,
      harness === "codex-cli" || harness === "codex-machine" ? harness : undefined,
      harness === "cursor-cli" || harness === "cursor-machine" ? harness : undefined,
      harness === "grok-cli" || harness === "grok-machine" ? harness : undefined,
      harness === "antigravity-cli" || harness === "antigravity-machine" ? harness : undefined,
    );
    try {
      const target = acceptRemote(remote);
      // R30: a pinned ssh (verified host key) carries private values like a terminal does; the mcp_config is passed as the caller wrote it.
      if (!target.ssh || (!args.env_vars?.length && !args.mcp_config)) return withErrorCode(await launchRemoteAgent(target, harness, args, extra));
      const minimum = TERMINAL_MINIMUM_VERSION[harness];
      const version = (await callRemoteTool(target, "pty_list", {}, 60_000, undefined, undefined, undefined, undefined, extra?.signal)).remote_version ?? "0.0.0";
      if (minimum && !versionAtLeast(version, minimum))
        throw new AitermError(`REMOTE_AITERM_TOO_OLD: the remote runs Aiterm ${version}; ${minimum} or later is required (update Aiterm there)`, 2);
      const { privateEnv, mcpConfig } = remotePrivateInputs(harness, args);
      const envVars = [...new Set([...(args.env_vars ?? []), ...Object.keys(privateEnv)])];
      return withErrorCode(await launchRemoteAgent(target, harness,
        { ...args, ...(envVars.length ? { env_vars: envVars } : {}), ...(mcpConfig ? { mcp_config: mcpConfig } : {}) }, extra,
        Object.keys(privateEnv).length ? privateEnv : undefined));
    } catch (e) { return withErrorCode(fail(e)); }
  },
);

registerAgentTool(
  "claude_agent",
  "claude",
  "[Legacy compatibility alias. New integrations use agent_launch(harness=claude-code)] Launches the Claude Code interactive agent TUI in a persistent terminal. Not `claude -p`; " +
    "continue input with pty_send to the same user-visible session. " +
    agentEnvironmentDesc +
    "Adds launch-specific Stop hook settings to the normal settings. Authentication is not checked before launch; a logged-out Claude Code stops at its own login screen and the initial prompt is not sent. " +
    agentCompletionDesc +
    "Claude durable turns can also be retrieved with claude_turn.",
);

registerAgentTool(
  "codex_agent",
  "codex",
  "[Legacy compatibility alias. New integrations use agent_launch(harness=codex-cli)] Launches the Codex interactive agent TUI in a persistent terminal. Runs implementation, review, and investigation interactively. " +
    agentEnvironmentDesc +
    "Complete call example using the delegation contract: " +
    '`codex_agent({"prompt":"<request>","model":"gpt-5.6-sol","reasoning_effort":"high", ' +
    '"cwd":"/absolute/path/to/repo","write_scope":"read-only"})`. ' +
    "Send turns with pty_send (it automatically becomes non-blocking dispatch). " +
    agentCompletionDesc +
    "model / reasoning_effort can be specified as arguments" +
    " (if omitted, inherits the machine config / CLI default. The effective value is stated in the launch response).",
);
registerAgentTool(
  "grok_agent",
  "grok",
  "[Legacy compatibility alias. New integrations use agent_launch(harness=grok-cli)] Launches the interactive agent TUI of Grok Build's Grok model (default grok-4.6) in a persistent terminal. " +
    agentEnvironmentDesc +
    "Send turns with pty_send (it automatically becomes non-blocking dispatch). " +
    agentCompletionDesc +
    "model / reasoning_effort can be specified as arguments. Supports read-only sandbox and agent_configure.",
);

  // 親ホストを initialize の clientInfo.name から確定させ、receipt の完了待ちコマンドを
  // そのホストの実際の起動形で名指しする（実測: claude-code は initialize → notifications/initialized
  // → tools/list の順で送るため、どの tool 呼び出しより先に確定する）。取れない時は汎用文へ落ちるだけ。
  const startParentManagers = async () => {
    const name = server.server.getClientVersion()?.name;
    if (name === "codex-mcp-client" || name === "claude-code" || isCursorMcpClient(name)) {
      const own_process = await ownDeliveryProcess();
      if (closing) return;
      parentDelivery ??= new ParentDeliveryManager({ parent_kind: deliveryParentKind(name), own_process });
      remoteParentDelivery ??= new ParentDeliveryManager({ parent_kind: deliveryParentKind(name), remote: true, own_process });
    }
  };
  // Once per server: migrate the state root without blocking the event loop, then start the delivery owners and the forward upkeep.
  let removeResidency: () => void = () => {};
  const startUp = () => startupReady ??= resolveStateRootAtStartup(defaultStateRoots(), () => { if (!closing) void startParentManagers().catch(error => { process.stderr.write(`aiterm: parent delivery start failed: ${error instanceof Error ? error.message : String(error)}\n`); }); }, { aborted: () => closing })
    .then(detach => { removeResidency = detach; if (!closing) maintainSeatForwards(); })
    .catch(error => { process.stderr.write(`aiterm: startup failed: ${error instanceof Error ? error.message : String(error)}\n`); });
  ensureStartup = () => (!adoption || adoption.state === "active") && server.server.getClientVersion() ? startUp() : null;
  server.server.oninitialized = () => {
    stalls.start();
    core.setParentClient(server.server.getClientVersion()?.name ?? null);
    // Standby must not start recovery/heartbeat timers or claim records; activation starts them.
    if (!adoption || adoption.state === "active") void startUp();
  };
  // One close per manager: retire awaits it, a later transport close reuses the same promise.
  let managersClosed: Promise<void> | null = null;
  const closeAll = () => Promise.all([parentDelivery?.close(), remoteParentDelivery?.close()]).then(() => removeResidency());
  // A shutdown during the startup waits for it, so that no timer or owner record is left behind.
  const closeParentManagers = () => { closing = true; return managersClosed ??= startupReady ? startupReady.then(closeAll) : closeAll(); };
  server.server.onclose = () => {
    stalls.stop();
    void closeParentManagers().catch(() => process.stderr.write("aiterm: PARENT_DELIVERY_CLOSE_FAILED\n"));
  };
  if (options.runtimeAdoption) {
    adoption = createRuntimeAdoption(options.runtimeAdoption, {
      declaration: () => pkgRequire("../runtime-overlap.json"),
      onActivate: () => { if (server.server.getClientVersion()) void startUp(); },
      onRetire: closeParentManagers,
    });
    registerRuntimeAdoptionTool(server, adoption);
  }
  registerAgentStop(server, { stop: options.stop, goalOrigin: options.goalOrigin });
  return server;
}

async function main(): Promise<void> {
  // Sole --version/--help flags answer and exit before any stdin read (an ssh probe must not hang on the MCP transport).
  const [flag, ...rest] = process.argv.slice(2);
  if (flag !== undefined && rest.length === 0 && ["--version", "-v", "--help", "-h"].includes(flag)) {
    console.log(flag.includes("v") ? pkg.version
      : `aiterm-mcp ${pkg.version} (stdio MCP server)\nUsage: aiterm-mcp [--private-env-stdin | --version | --help]`);
    process.exit(0);
  }
  // Remote cli_auth_status: whether the Codex login is usable (an expired refresh token still passes `codex login status`). One JSON line, no credentials.
  if (flag === "--codex-auth-status" && rest.length === 0) {
    const { resolveAgentBin } = await import("./agent-resolver.js");
    const { codexAuthStatus } = await import("./harnesses/codex.js");
    const bin = resolveAgentBin("codex");
    console.log(JSON.stringify({ status: bin ? (await codexAuthStatus(bin, process.cwd())).status : "failed" }));
    process.exit(0);
  }
  if (process.argv.slice(2).some(arg => arg !== "--private-env-stdin")) {
    console.error(`aiterm-mcp: unknown arguments: ${process.argv.slice(2).join(" ")}\nUsage: aiterm-mcp [--private-env-stdin | --version | --help]`);
    process.exit(2);
  }
  // A bound remote terminal sends its private values first (remote-terminal.md R5); never through argv or env.
  const privateLine = process.argv.includes("--private-env-stdin");
  if (privateLine) setPrivateEnv(await readPrivateEnvLine(process.stdin));
  // Piped batch callers close stdin right after writing requests: close only once every received request has written its response
  // and no send is still working behind its answer.
  const pending = new Set<string | number>();
  const behind = new Set<Promise<unknown>>();
  let stopping = false;
  let stdinEnded = false;
  const drained = () => pending.size === 0 && behind.size === 0;
  const server = createAitermServer({ behind: work => {
    behind.add(work);
    const done = () => { behind.delete(work); if (stdinEnded && drained()) closeNow(); };
    work.then(done, done);
  } });
  const transport = new StdioServerTransport();
  await server.connect(transport);
  // The private line reader paused stdin; the transport's listener is attached now, so nothing is lost.
  if (privateLine) process.stdin.resume();
  // The stdio transport ignores stdin EOF; without this a live handle (wait watcher, delivery interval) keeps the process and its sshd channel after the client left.
  const closeNow = () => {
    if (stopping) return;
    stopping = true;
    setTimeout(() => process.exit(0), 2000).unref();
    void server.close().catch(() => {});
  };
  const origOnMessage = transport.onmessage;
  transport.onmessage = (msg: JSONRPCMessage) => {
    if ("id" in msg && msg.id !== undefined && "method" in msg) pending.add(msg.id);
    origOnMessage?.(msg);
  };
  const origSend = transport.send.bind(transport);
  transport.send = async (msg: JSONRPCMessage) => {
    try { await origSend(msg); } finally {
      if ("id" in msg && msg.id !== undefined && !("method" in msg)) pending.delete(msg.id);
      if (stdinEnded && drained()) closeNow();
    }
  };
  const onStdinEnd = () => {
    stdinEnded = true;
    if (drained()) return closeNow();
    setTimeout(closeNow, 15000).unref(); // abandoned long wait (agent_wait after the client left) must not hold the process
  };
  process.stdin.once("end", onStdinEnd);
  process.stdin.once("close", onStdinEnd);
  process.stdout.once("close", closeNow);
  process.stdout.once("error", closeNow);
  // 受け口がまだ受け取っていない実行時エラーがあれば、別processで送る（明示して有効にした端末だけ。既定では何も起動しない）。
  triggerRuntimeErrorReport();
}

// Canonicalize argv as npm's bin entry may be a symlink. A library import must
// never connect a real transport or start the opt-in runtime error reporter.
let entry = false;
try { entry = !!process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url); } catch { /* imported */ }
if (entry) main().catch((e) => {
  console.error("aiterm-mcp fatal:", e);
  process.exit(1);
});
