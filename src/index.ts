#!/usr/bin/env node
import { createHash } from "node:crypto";
import { loadAgentMetadata } from "./agent-metadata-reader.js";
import { FORWARD_ID, forwardRemoteSchema, parseCompactArgument, remoteInputDescription, remoteInputSchema, terminalArgumentDescription, terminalArgumentSchema, type RemoteTarget, type TerminalArgument } from "./remote-contract.js";
import { boundTerminalTarget, bindTerminalSession, ensureForward, extractMcpHeaders, forwardStatus, releaseForward, maintainSeatForwards, REMOTE_MINIMUM_VERSION, REMOTE_CLI_OPS_VERSION, ANTIGRAVITY_REMOTE_MINIMUM_VERSION,
  checkTerminalPlatform, closeEndsTerminalSeat, terminalRemoteTarget, unbindTerminalSession, versionAtLeast } from "./remote-terminal.js";
import { terminalCwdFits } from "./remote-path.js";
import { launchEnvValue } from "./private-env.js";
import { registerAgentStop, type StopDependencies } from "./agent-stop.js";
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
import { readPrivateEnvLine, setPrivateEnv, privateEnvValue } from "./private-env.js";
import { consumedPrivateNames, postLaunchSchema, runPostLaunch, type PostLaunchResult } from "./post-launch.js";
import { IMAGE_CHUNK_BYTES, imageReadRoots, putImage, readImage, readImagePiece, uploadImages, type PutResult } from "./remote-image.js";
import { withTerminalLaunchAction, withErrorCode, launchNotStartedMeta, vendorLauncherMeta, ERROR_CODE_META } from "./terminal-launch-error.js";
import { readSeatTurnsOffLoop } from "./seat-turns-worker.js";
import { codexMcpOverrides } from "./harnesses/codex.js";
import { withoutReplaceKeys } from "./harnesses/caller-mcp.js";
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
import { acceptRemote, callRemoteTool, followFlagFor, REMOTE_CLIENT_NAME, observeRemoteAgentDone, remoteLabel, remoteWaitProcess, type RemoteCallResult } from "./remote.js";
import { codexParentFromRequest, type CodexParent } from "./codex-parent-receiver.js";
import { claudeParentFromRequest, discardClaudeHookRequest, type ClaudeParent } from "./claude-parent-receiver.js";
import { parentDeliveryDiagnostic } from "./parent-hook-diagnostic.js";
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
} = {}): McpServer {
const server = new McpServer({ name: "aiterm", version: pkg.version });
// Assigned below once manager closure exists; the request wrapper only reads it.
let adoption: RuntimeAdoption | null = null;
const goalOrigin = options.goalOrigin;
if (goalOrigin !== undefined && typeof goalOrigin !== "function") throw new Error("Invalid trusted goal provenance adapter");
// 誤りの返りでは、Claude Code親は受け口のPostToolUse hookを走らせず、配送を結ばなかった呼び出しの置き場が残る。
// 返す前にここで消す（ADR 0096）。McpServerは入力の検査の失敗やhandlerの例外も誤りの返りへ変えるので、
// toolごとのhandlerではなくtools/callの返りを見る。McpServerがそのhandlerを置くのは最初のtool登録の時で、その前に包む。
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
async function handleTool(handler: (request: unknown, extra: { _meta?: unknown }) => unknown, request: unknown, extra: { _meta?: unknown }) {
    const result = await handler(request, extra) as { isError?: boolean } | undefined;
    // 片付けの失敗で返りを変えない。残った置き場は、後の依頼のhookが見回って消す。
    if (result?.isError) try { await discardClaudeHookRequest(server.server.getClientVersion()?.name, extra._meta); } catch { /* 見回りへ回す */ }
    return result;
}
let parentDelivery: ParentDeliveryManager | null = null;
// 別端末の子の配送。記録の保存場所を分けるため、この端末の子とは別のmanagerにする。
let remoteParentDelivery: ParentDeliveryManager | null = null;
type DeliveryRequest = ReturnType<ParentDeliveryManager["request"]>;

function deliveryParentKind(clientName: string | undefined): "claude" | "cursor" | undefined {
  if (clientName === "claude-code") return "claude";
  if (isCursorMcpClient(clientName)) return "cursor";
  return undefined;
}

async function deliveryForRequest(extra: { _meta?: unknown }, remote = false): Promise<DeliveryRequest | null> {
  const clientName = server.server.getClientVersion()?.name;
  const parent: CodexParent | ClaudeParent | CursorParent | null = codexParentFromRequest(clientName, extra._meta) ?? claudeParentFromRequest(clientName, extra._meta) ?? cursorParentFromRequest(clientName);
  if (!parent) return null;
  const manager = remote
    ? (remoteParentDelivery ??= new ParentDeliveryManager({ parent_kind: deliveryParentKind(clientName), remote: true }))
    : (parentDelivery ??= new ParentDeliveryManager({ parent_kind: deliveryParentKind(clientName) }));
  await manager.prepare(parent);
  return manager.request(parent);
}

function deliveryIdLine(delivery: DeliveryRequest | null): string {
  const id = delivery?.result()?.delivery_id;
  if (!id) return "";
  // Cursor CLIのmodelはtool結果のstructuredContentを見ないので、idle中に受け取る背景コマンドも本文に書く。
  const wait = delivery?.wait_process();
  return `\ndelivery_id=${id}` + (wait ? `\nwait_process（ターンを終える前に背景で起動）: ${waitProcessCommandLine(wait)}` : "");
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
  "dispatch した子は投げっぱなしでよい＝親はここで待たない。" +
  "Codex親とClaude Code親にはAitermが回答本文を自動配送する。parent_deliveryがある場合はwait起動も通常の回答回収も不要。親は作業を続けるかターンを終える。" +
  "Cursor親にはparent_deliveryとwait_processが付く。作業を続ければ次のツール返りに回答が差し込まれ、ターンを終える前にwait_processを背景で起動するとidle中の完了でも起きられる。ポーリングとpty_read(agent_transcript:true)は不要。" +
  "その他の親では、完了通知をreceiptの `wait_process.executable` と `wait_process.args` をそのまま親のターンを塞がない別プロセスAPIへ渡して受け、" +
  "PowerShell 7のStart-Processだけは `windows_start_process_argument_list` を単一文字列として渡す。" +
  `exit を完了通知として扱う（${core.AITERM_WAIT_OUTCOME_NOTE}。ポーリング不要）。` +
  "`wait_command` は人間向け互換表示でありprocess境界へ使わない。foreground実行で親のターンを塞がない。";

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

/** The remote result as this tool's own: request and result _meta pass unchanged (DESIGN.md 別端末の子). */
function remoteResult(target: RemoteTarget, result: RemoteCallResult, structuredContent = result.structuredContent): any {
  return {
    content: [...result.content, remoteNote(target, result)],
    ...(structuredContent ? { structuredContent } : {}),
    ...(result.isError ? { isError: true } : {}),
    ...(result._meta ? { _meta: result._meta } : {}),
  };
}

// Writes forwarded to one terminal seat leave this process one at a time, as local seats do under withAgentSendLock.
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
  return remoteResult(target, await callRemoteTool(target, name, args, undefined, undefined, extra?._meta));
}

type RemoteToolHandler = (target: RemoteTarget, args: any, extra: any) => Promise<any>;

function registerRemoteAwareTool(name: string, config: any, handler: (args: any, extra: any) => Promise<any>,
  remoteHandler: RemoteToolHandler = remoteToolHandler(name)): void {
  (server.registerTool as any)(name, { ...config, inputSchema: { ...config.inputSchema, remote: remoteCompactField } },
    async ({ remote, ...args }: any, extra: any) => {
      try {
        // A terminal seat is addressed by session alone, like a local one (remote-terminal.md T2).
        const target = remote ? acceptRemote(parseCompactArgument(remoteInputSchema, remote, "remote")) : boundTerminalTarget(args.session_id);
        if (!target) return handler(args, extra);
        const result = await remoteHandler(target, args, extra);
        if (name === "pty_close" && !remote && closeEndsTerminalSeat(args, result)) unbindTerminalSession(args.session_id);
        return remote ? result : withErrorCode(result);
      } catch (e) { return remote ? fail(e) : withErrorCode(fail(e)); }
    });
}

/** 配送の登録や事前確保が要るtoolだけ専用の中継にし、他は同じtoolをそのまま現地へ呼ぶ。 */
function remoteToolHandler(name: string): RemoteToolHandler {
  switch (name) {
    case "agent_configure": return async (target, args, extra) => {
      // Older remote servers strip unknown input fields and could apply without tracking.
      if (args.request || args.action === "reconcile") throw new Error("REMOTE_UNSUPPORTED: tracked configuration requires the exact local connection; not issued");
      return inRemoteSeatOrder(target, args.session_id, () => forwardRemote(target, name, args, extra));
    };
    case "stream_read": case "stream_send": return async (target, args, extra) => {
      // Check the server that will receive the write. The pty_list probe uses a different SSH lane.
      const minimumVersion = name === "stream_send" && args.expected_launch_id !== undefined
        ? MACHINE_STREAM_LAUNCH_MINIMUM_VERSION : MACHINE_INTERFACE_MINIMUM_VERSION;
      return remoteResult(target, await callRemoteTool(target, name, args, undefined, undefined, extra?._meta, minimumVersion));
    };
    case "agent_wait": return async (target, args, extra) => {
      const waitTimeout = Math.max(60_000, (typeof args.wait_ms === "number" ? args.wait_ms : 30_000) + 60_000);
      return remoteResult(target, await callRemoteTool(target, name, args, waitTimeout, undefined, extra?._meta, AGENT_WAIT_MINIMUM_VERSION));
    };
    case "agent_auth": return async (target, args, extra) => {
      const minimumVersion = args.action === "input"
        ? AGENT_AUTH_LIVE_PTY_MINIMUM_VERSION
        : args.action === "logout"
        ? AGENT_AUTH_LOGOUT_MINIMUM_VERSION
        : (args.action === "respond" || (args.action === "start" && args.relogin === true && String(args.harness ?? "").startsWith("antigravity")))
          ? AGENT_AUTH_WIN_RESPOND_MINIMUM_VERSION
          : undefined;
      return remoteResult(target, await callRemoteTool(target, name, args, undefined, undefined, extra?._meta, minimumVersion));
    };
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
      if (args.action === "issue") throw new core.AitermError("REMOTE_UNSUPPORTED: 別端末のclaude_turn issueには未対応です。pty_sendを使ってください", 2);
      return forwardRemote(target, name, args, extra);
    };
    default: return (target, args, extra) => forwardRemote(target, name, args, extra);
  }
}

/** The terminal's `image_put` for each image (in pieces over 5 MiB); the paths there replace the caller's (remote-terminal.md R23). */
async function uploadRemoteImages(target: RemoteTarget, images: string[]): Promise<string[]> {
  const unsupported = () => new AitermError("REMOTE_IMAGE_UNSUPPORTED: the terminal's Aiterm has no image_put (needs 0.70.96 or later). Nothing was typed.", 2);
  return uploadImages(images, async (args): Promise<PutResult> => {
    let result: RemoteCallResult;
    try { result = await callRemoteTool(target, "image_put", args, 600_000); }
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
  const first = await callRemoteTool(target, "image_read", { session_id: args.session_id, path: args.path, offset: 0, length: IMAGE_CHUNK_BYTES }, 600_000, undefined, extra?._meta);
  const head = first.structuredContent as { chunk_base64?: unknown; total_bytes?: number; mime_type?: string; path?: string; sha256?: string } | undefined;
  // An error, or a terminal on 0.70.96 that answered the whole image in one message: unchanged.
  if (first.isError || typeof head?.chunk_base64 !== "string") return remoteResult(target, first);
  const pieces = [Buffer.from(head.chunk_base64, "base64")];
  let have = pieces[0]!.length;
  while (have < head.total_bytes!) {
    const next = await callRemoteTool(target, "image_read", { session_id: args.session_id, path: args.path, offset: have, length: IMAGE_CHUNK_BYTES }, 600_000, undefined, extra?._meta);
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
  if (args.image && args.image.length > 0) args = { ...args, image: await uploadRemoteImages(target, args.image) };
  // 現地が古い版だと、知らない引数として前置きだけが黙って落ちる。届く形を確かめられるまで通さない。
  if (args.preface !== undefined) throw new core.AitermError("REMOTE_PREFACE_UNSUPPORTED: 別端末へのprefaceには未対応です。文字列は送信していません。", 2);
  const key = deliveryKey(args.session_id, target);
  const delivery = args.force ? null : await deliveryForRequest(extra, true);
  // 終わった依頼の回答は送る前に保存する。実行中の依頼は残る。現地が差し込みを選べばその依頼が回答を受け取る。
  if (delivery) await remoteParentDelivery!.beforeChange(key);
  const result = await inRemoteSeatOrder(target, args.session_id, () => callRemoteTool(target, "pty_send", args, undefined, undefined, extra?._meta));
  const structured = result.structuredContent as any;
  if (structured?.wait_process && (structured.mode === "agent_steer" || result.isError)) return relaySteerWait(target, result);
  if (result.isError || !structured || structured.mode !== "agent_dispatch") return remoteResult(target, result);
  try {
    // 現地がdispatchを選んだのは子がidleだった時なので、前の依頼はもう保存できる。残っていれば登録しない。
    if (delivery) await remoteParentDelivery!.beforeChange(key, true);
    if (delivery && structured.event_cursor !== null) await registerRemoteDelivery(delivery, target, structured.session_id, structured.event_cursor, null, structured.input_id);
  } catch (e) {
    delivery?.failed(e);
    return fail(new Error(`別端末へのdispatchは済みましたが、回答配送を登録できませんでした: ${e instanceof Error ? e.message : String(e)}`));
  }
  const waited = await remoteCompletionWait(delivery, target, structured.session_id, structured.event_cursor, structured.input_id);
  const relayed = remoteResult(target, result, { ...structured, wait_process: waited.wait_process, ...(delivery?.result() ? { parent_delivery: delivery.result() } : {}) });
  return { ...relayed, content: [...relayed.content, { type: "text" as const, text: deliveryIdLine(delivery).trim() || "completion=wait_process" }] };
}

/** 現地の差し込みの返りのwait_processは現地のNodeとpathなので、ここで走らない。同じ差し込みの番の終わりをssh越しに待つものへ替える。 */
async function relaySteerWait(target: RemoteTarget, result: RemoteCallResult): Promise<any> {
  const structured = result.structuredContent as any;
  // A terminal older than 0.70.105 names it steer_id only; one from 0.70.107 names it input_ref only.
  const steerRef = (result._meta?.[STEER_RESULT_META_KEY] as any) ?? {};
  const steerId = structured.input_ref ?? structured.steer_id ?? steerRef.input_ref ?? steerRef.steer_id;
  // 番を特定できない待ちは返さない。呼び手は追えない差し込みとして扱う（steer-refも外す）。
  if (structured.event_cursor === null || typeof steerId !== "string") {
    const { [STEER_RESULT_META_KEY]: _dropped, ...meta } = (result._meta ?? {}) as Record<string, unknown>;
    return remoteResult(target, { ...result, _meta: Object.keys(meta).length ? meta : undefined }, { ...structured, event_cursor: null, wait_process: null });
  }
  return remoteResult(target, result, { ...structured, wait_process: await remoteWaitProcess(target, structured.session_id, structured.event_cursor, undefined, steerId, followFlagFor(result.remote_version)) });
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
      "監視・自動化向けの read-only 診断。安全な状態語彙だけを機械可読 JSON で返す（PTY 内容・認証情報・path・環境値は返さない）。" +
      "2つ目のtextは親配送hook（Claude Code・Cursor）の登録状態で、caller_status が setup_required なら呼出元からのagent送信は拒否される。aiterm-setup を実行する。",
    inputSchema: { format: z.enum(["v1", "v2"]).optional().describe("既定v1は既存の固定fieldを維持。v2はPTY診断の安全なreason_codeを含む。") },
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
    description: "Aiterm同士の中継用。画像のバイト列（base64、png/jpeg/gif/webp、全体で100 MiBまで）をこの端末の一時フォルダへ保存し、その絶対パスを返す。" +
      "1通は10 MiB未満に収めるため、5 MiBを超える画像は upload_id（UUID）・offset（受け取り済みのバイト数）・final で順に送る。呼び手は pty_send の image を使い、直接は呼ばない。",
    inputSchema: {
      data_base64: z.string().describe("画像のバイト列（base64）。分けて送る時はその一片"),
      upload_id: z.string().optional().describe("分けて送る時の組の印（UUID）"),
      offset: z.number().int().optional().describe("分けて送る時、この一片の前までに受け取ったバイト数（一致しなければ IMAGE_UPLOAD_OFFSET）"),
      final: z.boolean().optional().describe("分けて送る時、最後の一片ならtrue（この時に画像かを見て名前を付ける）"),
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
      "席の端末にある画像ファイル1枚（絶対path、png/jpeg/gif/webp、100 MiBまで）のバイト列を返す。別端末の席はsession_idだけで現地のファイルを読む（1通の上限を超えないよう、現地とは一片ずつやり取りして1枚にして返す）。" +
      "読める場所は、席の作業フォルダと一時フォルダの中だけ（symlinkは解いてから見る）。誤りのcode: IMAGE_PATH_INVALID / IMAGE_NOT_FOUND / IMAGE_PATH_NOT_ALLOWED / IMAGE_NOT_AN_IMAGE / IMAGE_TOO_LARGE。" +
      "length を付けると、offsetから最大 length バイトの一片をchunk_base64で返す（Aiterm同士の中継用）。",
    inputSchema: { session_id: z.string(), path: z.string().describe("画像ファイルの絶対path（席の端末の上のpath）"),
      offset: z.number().int().optional().describe("一片で読む時の開始バイト"), length: z.number().int().optional().describe("一片で読む時の長さ（6 MiBまで）。省略すると画像1枚をimageで返す") },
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
      "ローカル永続端末（POSIXはtmux、Windows nativeはpsmux 3.3.8以上）を1個開き、session_id を返す。backend server常駐ゆえ本サーバや " +
      "クライアントが再起動してもセッションは生存する。リモート操作は専用ツールにせず、開いた端末の中で " +
      'pty_send(session_id, "ssh host") と打って入る。',
    inputSchema: {
      name: z.string().nullish().describe("セッション名（省略時は t1, t2... を自動採番）"),
      shell: z.string().default(DEFAULT_PTY_SHELL).describe(`起動シェル（既定 ${DEFAULT_PTY_SHELL}）`),
      env_vars: z.array(z.string()).optional().describe("sessionへ登録する環境変数名（値は現在のMCP processから読む。pty_listのenv_keysで読める）。端末の環境は、名指ししなくても現在のMCP processの環境を継ぐ"),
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
      "セッションへテキストを送る。通常PTYへは送信のみ（出力は pty_read で取得）。" +
      "agent session（launcher起動）への送信はこのtoolだけで行い、子の状態はAitermが送る時点で見て振り分ける。" +
      "子のturnが実行中なら各harness標準の操作で現在のturnへ差し込み（mode=agent_steer）、完了は差し込み後の作業の終わりに" +
      "元の依頼への1回だけ届く。新しいevent_cursorと配送は作らない。" +
      "それ以外は新しいturnとしてdispatchし（mode=agent_dispatch）、TUI の ready gate と submit 分離を通して即返り、" +
      "receipt の event_cursor を返す。" +
      NON_BLOCKING_RULE +
      "自動配送以外の結果回収は pty_read(agent_transcript:true)、Claude の durable turn は claude_turn を使う。" +
      "require_agent:true はagent登録が無いsessionへ打鍵せず、AGENT_SESSION_REQUIREDで未送信を返す。" +
      "preface はagent sessionへの送信で本文の前に置く1行。Claude Codeの席では貼り付けの印なしで入れ、本文だけを貼る" +
      "（前置きが貼り付けの包みの外へ出る）。他のharnessでは前置き・空行・本文を1つで貼る。" +
      "force:true は非Claude agent sessionへの手動介入用の素送信。aiterm相関付きClaudeの承認UIはclaude_approvalを使う。",
    inputSchema: {
      session_id: z.string(),
      text: z
        .string()
        .describe("送る文字列（コマンド／prompt）。UTF-8で最大64KiB"),
      enter: z.boolean().default(true).describe("末尾で Enter を送る（agent dispatch では常に submit）"),
      mark: z
        .boolean()
        .default(false)
        .describe(
          "完了 sentinel(終了コード付き)で包む。pty_read(wait:true) が until 無しでも自動検出して" +
            "完了確定する（POSIX shell と PowerShell に対応。SSH先の現在の標準PS promptも自動判定。PowerShell の rc は成功0／失敗1。" +
            "fish/csh/tcsh は未対応として送信前に拒否）。" +
            " enter:false と併用すると sentinel が実行されず完了検出が発火しない（送信後に pty_key(\"Enter\") で実行される）。",
        ),
      force: z
        .boolean()
        .default(false)
        .describe("非Claude agent sessionでは自動dispatchせず素送信する。aiterm相関付きClaudeのactive turnには使えない"),
      require_agent: z.boolean().default(false).describe("agent登録が無いsessionは打鍵前に拒否する。force:trueとは併用できない"),
      preface: z
        .string()
        .optional()
        .describe(
          "agent session への送信（forceなし）で、本文の前に置く1行。送る文は「preface・空行・text」の並びになる。" +
            "Claude Codeの席ではprefaceを貼り付けの印なしで入れ、textだけを貼る。Codex／Grok／Cursor／Antigravityの席では1つで貼る。" +
            "1行・200字以内・制御文字なしで、行頭が記号や空白でなく、@ を含まない文。外れた時と通常PTY送信・force送信・remote付きでは、" +
            "打鍵前に拒否する",
        ),
      rtk: z.boolean().default(false).describe("既知コマンドを rtk 形へ委譲して送る（rtk 不在なら素通し）"),
      raw: z.boolean().default(false).describe("送信前サニタイズを無効化"),
      image: z
        .array(z.string())
        .optional()
        .describe(
          "添付する画像ファイルの絶対パス（png/jpg/jpeg/gif/webp）。agent session への dispatch だけで使え、" +
            "harness別の添付手順はaitermが吸収する。通常PTY送信やforce送信では指定できない",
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
      vendor: z.enum(["claude", "codex", "grok", "cursor", "antigravity"]).nullable(),
      harness: z.enum(["claude-code", "claude-machine", "codex-cli", "codex-machine", "grok-cli", "grok-machine", "cursor-cli", "cursor-machine", "antigravity-cli", "antigravity-machine"]).nullable(),
      // dispatch後のsubmit座礁観測（additive）。true=composerに送信textの残存を確認（submit未成立の疑い）/
      // false=残存を観測せず（成立の保証ではない）/ null=通常送信・判定不能。
      submit_residue: z.boolean().nullable(),
      // dispatch前に行った pane 入力の回復（"fg" / "fg_stopped" / "stty_raw"）。通常送信では省略（additive）。
      pane_input_recovery: z.array(z.string()).optional(),
    },
  },
  async ({ session_id, text, enter, mark, force, require_agent, rtk, raw, image, preface }, extra) => {
    let delivery: DeliveryRequest | null = null;
    try {
      if (require_agent && force) {
        throw new Error("require_agent:true は force:true と併用できません。文字列は送信していません。");
      }
      assertNoModelInput(session_id, { text: (preface ?? "") + text });
      const agentSession = !force && core.isAgentSession(session_id);
      if (require_agent && !agentSession) {
        throw new Error(`AGENT_SESSION_REQUIRED: session '${session_id}' のagent登録がありません。文字列は送信していません。`);
      }
      if (preface !== undefined) {
        if (!agentSession) {
          throw new Error("preface は agent session への送信（forceなし）だけで使えます。文字列は送信していません。");
        }
        core.assertAgentPreface(preface);
      }
      if (agentSession) {
        if (enter === false) throw new Error("agent session への dispatch は enter:false と併用できません（手動介入は force:true）");
        if (mark) throw new Error("agent session への dispatch は mark:true と併用できません");
        if (rtk) throw new Error("agent session への dispatch は rtk:true と併用できません");
        delivery = await deliveryForRequest(extra);
        // 差し込みになった時、その文を取った番の終わりを待つ手がかりを返す（ADR 0122）。どの呼び手にも返す（0.70.105: 呼び手の印による出し分けは外した）。
        const receipt = await core.sendAgentMessage(session_id, text, { raw, before_send: delivery?.before_send, preface,
          follow: true, images: image });
        if (receipt.schema === "aiterm.agent-steer.v1") {
          const follow = receipt.follow ?? null;
          return {
            content: [
              {
                type: "text" as const,
                text:
                  `実行中のturnへ差し込んだ（harness=${receipt.harness}, vendor=${receipt.vendor}）。` +
                  "完了は差し込み後の作業の終わりに、元の依頼への通知として1回だけ届く。",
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
                `dispatchした（harness=${receipt.harness}, vendor=${receipt.vendor}）。\n` +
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
        throw new Error("image は agent session への dispatch（forceなし）だけで使えます。通常PTY送信では本文にpathを書いてください");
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
      return fail(e);
    }
  },
);

registerRemoteAwareTool(
  "pty_read",
  {
    description:
      "セッションの出力をトークン削減して読む（既定は前回読取位置からの増分）。" +
      "削減: 制御文字除去 / 反復圧縮 / head+tail 折りたたみ＋復元ヒント＋メタ併記。" +
      "agent_transcript:true は agent session の直近完了ターンの最終 assistant メッセージを公開されたharness記録から平文で返す。" +
      "回答が空で終わったターンは誤りにせず、空のtextとanswer_empty:trueを返す。" +
      "長い回答が screen tail で切れた時の回収用。",
    inputSchema: {
      session_id: z.string(),
      wait: z
        .boolean()
        .default(false)
        .describe("完了まで待つ（dead / mark sentinel 自動検出 / until / 出力静止∧シェル復帰 / timeout）"),
      until: z
        .string()
        .nullish()
        .describe("この文字列が出たら完了とみなす（既定はリテラル部分一致。`$ ` や `[..]` もそのまま探せる）"),
      until_regex: z
        .boolean()
        .default(false)
        .describe("until を正規表現として扱う（既定 false＝リテラル部分一致。メタ文字を使いたい時のみ true）"),
      timeout: z.number().default(10).describe("wait の最大待ち秒数"),
      screen: z.boolean().default(false).describe("描画済みスクリーン(TUI 向け)"),
      full: z.boolean().default(false).describe("増分でなく全文"),
      lines: z.number().int().nullish().describe("末尾 N 行のみ"),
      line_range: z.string().nullish().describe('全文からの行範囲 "A:B"'),
      raw: z.boolean().default(false).describe("削減せず生テキスト"),
      rtk: z.boolean().default(false).describe("直前コマンド別の自前 reducer(git/grep/pytest 等)で縮約"),
      agent_transcript: z
        .boolean()
        .default(false)
        .describe("agent session の直近完了ターンの最終 assistant メッセージを返す。Claudeはlaunch相関付きStop hook result、他harnessは通常transcript／session historyを使う。長い回答がscreen tailで切れた時の回収用"),
      operation_id: z
        .string()
        .regex(/^sha256:[0-9a-f]{64}$/)
        .nullish()
        .describe("Claude operationの期待ID。agent_transcript:true時だけ指定し、古い別operationの結果を拒否する"),
      input_ref: z
        .string()
        .regex(/^[0-9a-f]{16}$/)
        .nullish()
        .describe("差し込みが始めた番の回答を読むID。もう1つの同じ意味の引数と同じ値で、両方を渡す時は同じ値にする。agent_transcript:true時だけ指定する"),
      input_id: z
        .string()
        .regex(/^[a-f0-9]{32}$/)
        .nullish()
        .describe("Claudeのpty_send dispatch receiptのinput_id。agent_transcript:true時だけ指定し、その入力の番の回答を読む。後の番が動いていても拒否しない。未完了はAITERM_TRANSCRIPT_INPUT_PENDING、後の番の結果で置換済みはAITERM_TRANSCRIPT_INPUT_REPLACED"),
    },
    outputSchema: {
      schema: z.literal("aiterm.pty-read-result.v1"),
      mode: z.enum(["terminal", "agent_transcript"]),
      session_id: z.string(),
      text: z.string(),
      vendor: z.enum(["claude", "codex", "grok", "cursor", "antigravity"]).nullable(),
      turn_id: z.string().nullable(),
      harness: z.enum(["claude-code", "claude-machine", "codex-cli", "codex-machine", "grok-cli", "grok-machine", "cursor-cli", "cursor-machine", "antigravity-cli", "antigravity-machine"]).nullable(),
      raw_chars: z.number().int().nonnegative().nullable(),
      // remote付きは現地の結果をそのまま返す。この項目が無い旧版（0.53.2以前）の結果も通すのでoptional。
      answer_empty: z
        .boolean()
        .nullable()
        .optional()
        .describe("agent_transcriptで、完了したturnの回答が空だった時だけtrue（textは空文字列）。回答を読めなかった時は誤りを返す。terminalではnull"),
    },
  },
  async ({ session_id, wait, until, until_regex, timeout, screen, full, lines, line_range, raw, rtk, agent_transcript, operation_id, input_id, input_ref }) => {
    try {
      const steer_id = input_ref;
      if (agent_transcript) {
        if (screen || full || rtk || wait || line_range != null) {
          throw new Error("agent_transcript:true は screen / full / rtk / line_range / wait と併用できません。lines のみ指定できます。");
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
      if (operation_id != null) throw new Error("operation_idはagent_transcript:true時だけ指定できます");
      if (input_id != null) throw new Error("input_idはagent_transcript:true時だけ指定できます");
      if (steer_id != null) throw new Error("input_refはagent_transcript:true時だけ指定できます");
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
          throw new Error(`line_range ${JSON.stringify(line_range)} が不正です: 上端が下端より小さい`);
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
    description: "制御キーを送る（C-c, C-d, Enter, Tab, Up, Down... の別名に対応）。acceptedは入力受付であり処理中断/会話維持の確認ではない。aiterm相関付きClaudeではC-cだけを許可し、承認UIはclaude_approvalで操作する。",
    inputSchema: {
      session_id: z.string(),
      key: z.string().describe('キー名（例 "C-c", "Enter", "Up"）'),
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
      "セッションを閉じ、ログ／読取位置を破棄する。同じsession_idへの再試行は安全で、" +
      "closed／already_closedのstructured receiptを返す。" +
      "hibernate:trueはClaude・Codexのagent席を今すぐ休止し（idle時計と同じ手順）、会話と再開情報を残してhibernatedを返す。" +
      "次のagent_launch（session_name）が同じ会話へ、保存した設定（起動時のmodel等。席の中で替えた物は持ち越さない）で再開する。turn・子process・子への配送が動いている間はAGENT_BUSYで断る（終わってから呼び直す）。" +
      "Claudeの席が利用上限でturnを終えている時（最後の入力の後の会話記録がrate_limited）は、上限の待ち画面のままでも休止できる。" +
      "他の理由で休止できない時はAGENT_HIBERNATE_UNAVAILABLE、席は触らない。",
    inputSchema: {
      session_id: z.string(),
      hibernate: z.boolean().optional().describe("trueで閉じずに休止する（会話と再開情報を残す）。既定false"),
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
    description: "握っているセッション一覧（名前 / 現在の前面コマンド / attach 状態 / サイズ / agent 情報）。",
    inputSchema: {
      env_keys: z.array(z.string()).optional().describe("帰属確認用の非秘密環境変数名。指定したキーだけを返す"),
      include: z.array(z.enum(["turn", "own_work"])).max(2).optional().describe(
        "agent席の行へ足す事実。turn: 席の今の番（running／idle／読めない時はnull）。own_work: 席が自分で始めて終わっていない仕事（processes、child_results、tasks）。省略した呼び出しは従来どおりで、計算しない（版の確認などで呼ぶ時に重くしない）"),
    },
    outputSchema: {
      schema: z.literal("aiterm.pty-list-result.v1"),
      observed_at: z.string(),
      sessions: z.array(z.object({
        session_id: z.string(), current_command: z.string().describe(
          "前面コマンド。休止などの席は状態名（hibernated等）、端末が消えたClaudeの席（コンテナ再起動等）は\"vanished\"。次の送信で再開する"),
        attached: z.boolean(),
        width: z.number(), height: z.number(),
        harness: z.enum(["claude-code", "claude-machine", "codex-cli", "codex-machine", "grok-cli", "grok-machine", "cursor-cli", "cursor-machine", "antigravity-cli", "antigravity-machine"]).nullable(),
        launch_id: z.string().nullable().optional().describe(
          "一覧取得時のmanaged起動ID。通常PTYやmetadata不明時はnull、旧remote版は省略。操作時のfresh binding検証の代わりにはしない"),
        // 0.58.3より前の現地（remote）は返さないので、無い事も受ける。
        vendor_session_id: z.string().nullable().optional().describe(
          "agent sessionのharness側の会話ID。Claude CodeとGrokは起動時に--session-idで渡した値（席の中で会話を移した後は追わない）、" +
            "CodexとCursorは分かった後の値。通常PTYと、まだ分からない席はnull"),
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
        ]).nullable().optional().describe("include:[\"turn\"]のagent行だけ。席の今の番。nullは今は読めない"),
        // include: ["own_work"] (0.70.108).
        own_work: z.object({
          processes: z.number().nullable(), excluded: z.number(), child_results: z.number().nullable(), exclusions_digest: z.string().nullable(),
          oldest: z.object({ exe: z.string(), args: z.array(z.string()), since: z.string() }).nullable(),
          tasks: z.number().nullable(), task: z.object({ kind: z.string(), label: z.string(), since: z.string() }).nullable(),
        }).optional().describe("include:[\"own_work\"]のagent行だけ。席が自分で始めて終わっていない仕事。nullは根拠が無い"),
      })),
    },
  },
  async ({ env_keys, include }, extra) => {
    try {
      await core.maintainAgentIdleClocks();
      await core.maintainSavedAgentSessions();
      const result = core.listSessionsResult(env_keys, undefined, { vanished: true });
      // One read of each seat per call, shared by `include` and the caller-marked seat_turns meta (two readers of one seat leave one without the span lock).
      const agents = result.sessions.filter(session => session.harness !== null).map(session => session.session_id);
      const exclusions = extra._meta && typeof extra._meta === "object" ? (extra._meta as Record<string, unknown>)["aiterm/own_work_exclusions"] : undefined;
      let turnsRead: Promise<core.SeatTurnsResult> | null = null, workRead: Promise<Map<string, core.OwnWork>> | null = null;
      const shared = { turns: () => (turnsRead ??= readSeatTurnsOffLoop(agents, core.readSeatTurns)), ownWork: () => (workRead ??= core.seatOwnWork(agents, exclusions)) };
      let sessions = result.sessions;
      if (include?.length) sessions = await withSeatFacts(result.sessions, include, shared);
      return { ...ok(core.listSessions(result)), structuredContent: { ...result, sessions } };
    } catch (e) {
      return fail(e);
    }
  },
);

// Declared controller caller markers opt into current-turn metadata (ADR 0122).
// 説明と引数には出さない（steer-follow.ts の冒頭）。それ以外の呼び手には何も足さない。
type SharedSeatReads = { turns: () => Promise<core.SeatTurnsResult>; ownWork: () => Promise<Map<string, core.OwnWork>> };

/** pty_list include (0.70.108): the seat's turn and own work as plain fields of its row, the same reads seat_turns uses. */
async function withSeatFacts<T extends { session_id: string; harness: string | null }>(sessions: T[], include: Array<"turn" | "own_work">, shared: SharedSeatReads): Promise<T[]> {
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
    if (own) extra.own_work = { processes: own.processes, excluded: own.excluded, child_results: own.child_results, exclusions_digest: own.exclusions_digest, oldest: own.oldest, tasks: own.tasks, task: own.task };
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
    description: "指定sessionの存在、paneとharnessの生存、状態と理由、native process identity、画面変化とCPU活動を構造化して観測する。画面本文と生argvは返さない。",
    inputSchema: {
      session_id: z.string(),
      cursor: z.string().optional().describe("前回のactivity.cursor。省略・session再作成時は活動差分をnullで返す"),
    },
    outputSchema: {
      schema: z.literal("aiterm.pty-observe-result.v1"), session_id: z.string(), observed_at: z.string(),
      exists: z.boolean(), harness: z.enum(["claude-code", "claude-machine", "codex-cli", "codex-machine", "grok-cli", "grok-machine", "cursor-cli", "cursor-machine", "antigravity-cli", "antigravity-machine"]).nullable(),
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
      const observation = core.observeSession(session_id, cursor);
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
    if (request.from_invalid) throw new Error("INTERIM_FROM_INVALID: aiterm/interim_from の値を読めません");
    const words = core.readSessionInterimWords(sessionId, request.after, request.from ?? null);
    return words ? { _meta: { [INTERIM_RESULT_META_KEY]: words } } : {};
  } catch (e) {
    return { _meta: { [INTERIM_RESULT_META_KEY]: { schema: "aiterm.interim-words.v1", error: e instanceof Error ? e.message : String(e) } } };
  }
}

registerRemoteAwareTool(
  "agent_approval",
  {
    description: "Codexの現在の承認をinspectし、digestへ束縛した単発許可または拒否をrespondする。恒久許可は選ばない。Claudeは既存claude_approvalを使う。未知dialogはblockedのtyped errorで返す。",
    inputSchema: {
      action: z.enum(["inspect", "respond"]), session_id: z.string(),
      approval_choice: z.enum(["approve_once", "deny"]).optional(), observed_prompt_digest: z.string().optional(),
    },
    outputSchema: {
      schema: z.literal("aiterm.agent-approval-result.v1"), action: z.enum(["inspect", "respond"]),
      status: z.enum(["none", "approval_required", "submitted", "blocked"]), session_id: z.string(),
      harness: z.enum(["claude-code", "claude-machine", "codex-cli", "codex-machine", "grok-cli", "grok-machine", "cursor-cli", "cursor-machine", "antigravity-cli", "antigravity-machine"]), launch_id: z.string(),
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
      "aiterm相関付きClaude sessionのdurable operationを構造化issue／recoverするmachine-caller専用面。" +
      "pending／unknown／completedを人間向けerror文字列の解析なしで返し、Observer固有ロジックは持たない。",
    inputSchema: {
      action: z.enum(["issue", "recover"]),
      session_id: z.string(),
      operation_id: z.string().regex(/^sha256:[0-9a-f]{64}$/),
      text: z.string().optional().describe("issueだけに指定するbounded turn本文"),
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
      "aiterm相関付きClaudeのactive turn中に表示された権限確認UIを、turn相関を保ったまま検査・応答する専用面。" +
      "inspectで画面digestと安全な単発Yes/Noだけを取得し、respondは同じoperation・同じdigestが現在も表示中の場合だけ送信する。",
    inputSchema: {
      action: z.enum(["inspect", "respond"]),
      session_id: z.string(),
      operation_id: z
        .string()
        .regex(/^sha256:[0-9a-f]{64}$/)
        .nullish()
        .describe("durable operationのID。通常pty_send由来の匿名turnでは省略する"),
      approval_choice: z.enum(["approve_once", "deny"]).optional().describe("respondだけに指定する"),
      observed_prompt_digest: z
        .string()
        .regex(/^sha256:[0-9a-f]{64}$/)
        .optional()
        .describe("直前のinspectが返したdigest。respondだけに指定する"),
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
      "単一席のturn終了を既存MCP接続上で待つ（TUI席・machine席・remote端末共通）。aiterm-wait CLIと同じ入力束縛（cursor・operation_id・input_ref・expected_launch_id・input_id）と" +
      "同じ正規化receipt（aiterm.agent-wait-result.v1: outcome=done/running/timeout/closed/rate_limited/error/not_taken）を返す。" +
      "wait_ms（0〜600000、既定30000）の0は待たずに一度だけ観測し未完了ならrunning、正の値は期限切れでtimeoutを返す。" +
      "remote端末ではpty_send・pty_listと別の専用wait接続で中継する。",
    inputSchema: {
      session_id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).describe("待つ対象のagent session名"),
      cursor: z.number().int().min(0).optional().describe("完了境界のevent_cursor（0以上の整数）"),
      operation_id: z.string().regex(/^sha256:[0-9a-f]{64}$/).optional().describe("Claudeのoperation_id相関（input_refと併用不可）"),
      input_ref: z.string().regex(/^[0-9a-f]{16}$/).optional().describe("差し込みを追うinput_ref（operation_idと併用不可）"),
      expected_launch_id: z.string().regex(/^[0-9a-f]{32}$/).optional().describe("対象のlaunch_id固定（世代違いはEXECUTION_STALE_GENERATION）"),
      input_id: z.string().regex(/^[0-9a-f]{32}$/).optional().describe("Claudeのdispatch境界input_id（cursor必須・input_ref不可）"),
      wait_ms: z.number().int().min(0).max(600_000).optional().describe("待機上限ms（0〜600000、既定30000。0は即時照会）"),
      include_answer: z.boolean().optional().describe("When true and only for outcome=done, add the completed turn's answer to the receipt's answer (default false). If the answer cannot be read, the done receipt is unchanged and answer=null with answer_error."),
    },
    outputSchema: {
      schema: z.literal("aiterm.agent-wait-result.v1"),
      session_id: z.string(),
      launch_id: z.string(),
      vendor: z.enum(["claude", "codex", "grok", "cursor", "antigravity"]),
      harness: z.enum(["claude-code", "claude-machine", "codex-cli", "codex-machine", "grok-cli", "grok-machine", "cursor-cli", "cursor-machine", "antigravity-cli", "antigravity-machine"]),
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
      answer_empty: z.boolean().optional().describe("完了した番の回答が空だった時だけtrue"),
      answer_error: z.string().optional().describe("回答を読めなかった理由。done receiptは変わらない"),
      failure: z.object({
        category: z.enum(["capacity", "rate_limited", "transient", "authentication", "other"]),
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
        throw new core.AitermError("AGENT_WAIT_INVALID: input_ref と operation_id は併用できません。", 2);
      if (input_id !== undefined && (input_ref !== undefined || cursor === undefined))
        throw new core.AitermError("AGENT_WAIT_INVALID: input_id には cursor が必要で、input_ref とは併用できません。", 2);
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
      "machine席（agent_launch harness:claude-machine のClaude席、またはcodex-machineのCodex席）の出力をデータで読む。claude -p stream-json（Codexは codex app-server のJSON-RPC）のstdoutの行を、解釈も整形もせず、そのまま返す" +
      "（assistant・user・system・result・rate_limit_event・control_request（can_use_tool、AskUserQuestionを含む）など）。" +
      "cursorは前回の返りのcursor（省略はこの起動のstreamの先頭）。wait_msを付けると、新しい行か状態の変化まで待つ。" +
      "state.pendingは答えを待つ要求で、stream_offset/stream_endはその行のstream内の位置（cursorは`<launch_id>:<stream_end>`）。" +
      "resume・wakeは新しい起動（launch_id）で、前の起動のcursorも、その起動のfileが残る間（席をcloseするまで）は読める。無ければSTREAM_CURSOR_STALE。vendorとharnessは返した起動の値。",
    inputSchema: {
      session_id: z.string(),
      cursor: z.string().optional().describe("前回の返りのcursor。省略は先頭"),
      max_lines: z.number().int().min(1).max(1000).optional().describe("既定200"),
      wait_ms: z.number().int().min(0).max(30000).optional().describe("新しい行か状態の変化まで待つ（既定0）"),
    },
    outputSchema: {
      schema: z.literal("aiterm.stream-read.v1"),
      session_id: z.string(),
      launch_id: z.string(),
      current_launch_id: z.string(),
      vendor: z.enum(["claude", "codex", "cursor", "grok", "antigravity"]).optional().describe("Vendor of the returned launch; absent on old remotes"),
      harness: z.string().optional().describe("Harness of the returned launch; absent on old remotes"),
      lines: z.array(z.string()).describe("claudeのstdoutの行そのまま（JSON文字列）"),
      cursor: z.string(),
      at_end: z.boolean(),
      state: streamStateSchema,
    },
  },
  async ({ session_id, cursor, max_lines, wait_ms }) => {
    try {
      const result = await core.streamRead(session_id, { cursor, max_lines, wait_ms });
      return { content: [{ type: "text" as const, text: JSON.stringify({ ...result, lines: `${result.lines.length} lines` }) }], structuredContent: { ...result } };
    } catch (e) { return fail(e); }
  },
);

registerRemoteAwareTool(
  "stream_send",
  {
    description:
      "machine席のclaudeへデータを送る（codex-machine席は user・control{request.subtype: interrupt・set_overrides・goal}・response{request_id, result|error} の3つ。docs/architecture/codex-machine-stream.md）。Claudeの許す形は3つだけで、中身は書き換えない（無いuuid／request_idだけ補う）: " +
      "user（message {role:user, content}。実行中なら同じturnへ入る。/goal もここ）、" +
      "control_request（request.subtype は interrupt・set_model・apply_flag_settings・set_permission_mode・set_max_thinking_tokens）、" +
      "control_response（response {subtype:success|error, request_id, response}。state.pendingにあるrequest_idの時だけ。expected_launch_idを指定すれば、その起動以外には書き込まない。" +
      "can_use_toolへの答え: AskUserQuestionの選択は response.response.updatedInput.answers）。1回に1〜20行。",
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
      consumed: z.boolean().describe("hostがclaudeのstdinへ渡し終えたか"),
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
    description: "各harnessの公式CLI認証を開始・確認・取消・ログアウトする。CLIごとのコマンドと認証URL/codeの抽出はAitermが所有し、資格情報は各CLIだけが保存する。" +
      "auth_uiの段階と公式URL・選択肢を表示する。入力はrespondで同じbindingへ送り、pty_send／pty_keyへ認証コードを渡さない。" +
      "authenticatedは認証の結果であり、agent_launchの起動準備完了とは別。remoteは他toolと同じ標準対応。" +
      "startは公式の状態が認証済みなら何も起こさずauthenticatedを返す。relogin:trueを付けると、認証済みに見えても公式ログインを開始する" +
      "（別のアカウントへ入り直す時、ログインの期限切れを状態から見抜けない時）。logoutは公式CLIに保存済みのログインを削除させ、公式statusで未認証を確認してからblockedを返す（Aiterm自身は資格情報ファイルを直接消さない）。" +
      "Codexの公式ログインは、始めた時点で元のログインを消す（途中でcancelしても戻らない）。Antigravityは認証画面での確認後に公式CLIが共有認証とcacheを消去する。",
    inputSchema: {
      harness: z.enum(["claude-code", "claude-machine", "codex-cli", "codex-machine", "grok-cli", "grok-machine", "cursor-cli", "cursor-machine", "antigravity-cli", "antigravity-machine"]),
      action: z.enum(["start", "status", "cancel", "respond", "input", "logout"]),
      text: z.string().optional().describe("action:\"input\"。認証PTYへ貼り付ける文字列（1〜8192文字、制御文字なし）。keyとは同時に指定できない"),
      submit: z.boolean().optional().describe("action:\"input\"でtextの後にEnterを送る。既定false"),
      key: z.enum(["Enter", "Up", "Down", "Left", "Right", "Escape", "Tab", "Backspace", "Ctrl+C", "Space"]).optional().describe("action:\"input\"。認証PTYへ送る1つのキー。textとは同時に指定できない"),
      expected_binding: authBindingSchema.optional(),
      expected_prompt_digest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
      response: authResponseSchema.optional(),
      session_id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional(),
      cwd: z.string().optional().describe("公式CLIを実行する作業ディレクトリの絶対パス"),
      env_vars: z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/)).optional().describe("startで認証PTYへ引き継ぐ環境変数名。値はreceiptへ返さない"),
      relogin: z.boolean().optional().describe("startで、公式の状態が認証済みでも公式ログインを開始する。既定false。trueの時、authenticatedかつsession_idがnullの結果は返さない"),
      configuration_root: z.string().min(1).optional().describe("claude-code harnessだけ。認証する設定root（CLAUDE_CONFIG_DIR）。受ける範囲はagent_launchと同じ。startで決めたrootと違う指定はAGENT_CONFIGURATION_ROOT_REJECTED"),
      login: z.enum(["oauth_token"]).optional().describe("claude-code harnessだけ、token_fileと組。startは状態を聞かずに必ず `claude setup-token` を起こし、出たtokenをAitermがtoken_fileへ書く（本人・0600・置き換え）。" +
        "statusはtoken_fileが本人の0600の空でない通常fileの時だけauthenticated（.credentials.jsonは見ない）。失敗・取消では書かない。receiptはloginを返す"),
      token_file: z.string().min(1).optional().describe("login:\"oauth_token\"の書き先。許可したfolder（環境変数AITERM_CLAUDE_TOKEN_ROOTS。未設定なら<HOME>/.aiterm/claude-accounts。0.70.99までは従来の固定の置き場も受ける）の<slot>/oauth-tokenだけを受け、他はAGENT_AUTH_TOKEN_FILE_REJECTED（開始しない）"),
    },
    outputSchema: {
      schema: z.literal("aiterm.agent-auth-result.v1"),
      auth_ui: authUiSchema.optional(),
      harness: z.enum(["claude-code", "claude-machine", "codex-cli", "codex-machine", "grok-cli", "grok-machine", "cursor-cli", "cursor-machine", "antigravity-cli", "antigravity-machine"]),
      status: z.enum(["waiting", "authenticated", "blocked", "failed"]),
      session_id: z.string().nullable(),
      url: z.string().nullable(),
      user_code: z.string().nullable(),
      input_required: z.boolean(),
      message: z.string().nullable(),
      account_label: z.string().nullable().optional().describe("claude-code harnessでauthenticatedの時だけ。公式statusのe-mail（表示用、資格情報ではない）。読めない時はnull"),
      login: z.enum(["oauth_token"]).optional().describe("login:\"oauth_token\"で扱った時だけ。無ければ、このAitermはそのmodeを知らない"),
      terminal: z.object({ screen: z.string(), cols: z.number(), rows: z.number(), seq: z.number(), alive: z.boolean(), redacted: z.boolean() }).optional()
        .describe("認証PTYの今の画面（秘密は伏せ字、最大16KiB）。start/status/inputで認証PTYがある間と、未認証で終了した時に付く。action:\"input\"で操作する"),
      relogin_safety: z.enum(["non_destructive", "destructive"]).optional().describe("sessionなしのstatusとstart。destructiveは、公式ログインを始めた時点で今のログインが消えるもの（Antigravity、keyring保存のCodex）"),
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
  "ファスト（harnessの高速の応答。費用や利用量が増える）。席は必ず通常の速度で起きる。trueはその席をfastへ切り替え、falseは通常の速度にする" +
  "（fastに対応していないmodelでもfalseは受ける）。切り替えは席だけに留め、harnessが利用者の既定へ書いた分は切り替えの直前の値へ戻す。" +
  "断りは文の先頭の符号で分かる: FAST_MODE_NOT_SUPPORTED（そのmodelは対応していない）、FAST_MODE_UNAVAILABLE（アカウントや契約で使えない）、" +
  "FAST_MODE_MODEL_CONFLICT（modelへfast版のIDを書いてfalseを渡した）、FAST_MODE_UNCONFIRMED（切り替えた後の状態を確かめられない）。";

server.registerTool("agent_goal", {
  description: "Read or manage the CLI's real goal for an exact session/launch. clear removes the goal without stopping its turn; resume requires a paused goal. Editing objective resets native usage accounting. User mutations require trusted host provenance. No goal store or worker is created.",
  inputSchema: agentGoalInputSchema,
  outputSchema: agentGoalOutputSchema,
}, async (args, extra) => {
  try {
    const client = server.server.getClientVersion()?.name;
    // A terminal's goal call from the Aiterm that holds its binding carries the caller's origin on the private line,
    // which only that Aiterm can send (remote-terminal.md R5).
    const relayed = client === REMOTE_CLIENT_NAME && privateEnvValue(GOAL_ORIGIN_PRIVATE_ENV) === "user" ? "user" : undefined;
    const origin = relayed ?? (goalOrigin ? goalOrigin(extra) : goalOriginFromHost(client, extra._meta, server.server.getClientCapabilities()));
    if (origin !== "user" && origin !== "automatic") throw new Error("Invalid trusted goal provenance");
    // A terminal seat is addressed by session alone, like agent_configure (remote-terminal.md T2).
    const terminal = boundTerminalTarget(args.session_id);
    if (terminal) {
      try {
        const call = () => callRemoteTool(terminal, "agent_goal", args, undefined,
          origin === "user" ? { [GOAL_ORIGIN_PRIVATE_ENV]: "user" } : undefined, extra?._meta as Record<string, unknown> | undefined);
        // A read writes nothing and is not queued behind writes.
        const remote = await (args.action === "inspect" ? call() : inRemoteSeatOrder(terminal, args.session_id, call));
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
      "起動済みのClaude／Codex／Grok／Cursor／Antigravity agent sessionを再起動せず、会話contextを保ったままmodel／reasoning effort／fastを変更する。" +
      "各harnessのCLI標準model操作を使う。Cursorのreasoning_effort変更はmodelと同時指定する。" +
      "Claude Codeの席では /model の選ぶ画面の「この会話だけ」（s）で替え、端末の ~/.claude/settings.json の既定は書き換えない。" +
      "その選び方が無い版、選ぶ画面に無いmodel、そのmodelで選べないeffortは、何も変えずに断る。" +
      "fastだけの指定も受ける。" + fastModeDesc,
    inputSchema: {
      action: z.enum(["apply", "reconcile"]).optional().describe("省略は従来apply。reconcileはrequestへ固定した保存結果だけを読み、入力や再適用を行わない"),
      request: configurationRequestSchema.optional().describe("追跡する新規apply/reconcileの原要求。idは初回発行前に保存するUUID、launch_idは期待世代、digestは正規化した要求値のSHA256。旧事故への後付け不可"),
      session_id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
      model: z.string().min(1).nullish().describe("変更後のmodel。省略時はmodelを変更しない"),
      reasoning_effort: z.string().min(1).nullish().describe("変更後のreasoning effort。省略時はeffortを変更しない"),
      fast: z.boolean().nullish().describe("変更後のfast。省略時は、その席の今の状態を変えない"),
      configuration_lock: z.enum(["lock", "unlock"]).optional().describe("launcher用。席のmodel／effortを固定・解除する。configuration_lock_keyが要り、model・reasoning_effort・fast・request・actionとは併用できない。固定中は、AIのtool呼びとして来るmodel／effortの変更とpty_sendの/model・/effort、pty_keyのAlt+Pを断る（fastは対象外）"),
      configuration_lock_key: z.string().optional().describe("固定の鍵（記号を含む印字可能なASCII 16〜128文字）。Aitermはそのsha256だけを保存する。固定中の席のmodel／effortを変える呼びにはこの鍵が要る。鍵はlauncherだけが持ち、席のAIへ渡さない"),
    },
    outputSchema: configurationToolOutputSchema,
  },
  async ({ action, request, session_id, model, reasoning_effort, fast, configuration_lock, configuration_lock_key }) => {
    try {
      if (configuration_lock) {
        if (action || request || model != null || reasoning_effort != null || fast != null) throw new AitermError("CONFIGURATION_LOCK_INVALID: configuration_lockは他の設定・actionと併用できません。", 2);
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
  id: z.string().describe("agent_launch／agent_configureのmodelへ渡すID"),
  display_name: z.string().nullable(),
  efforts: z.array(z.string()).describe("このmodelで選べるreasoning_effort。空ならeffort非対応"),
  default_effort: z.string().nullable(),
  hidden: z.boolean().describe("harnessが一覧で隠すmodel（Codexのinclude_hidden時だけtrueがある）"),
  fast: z.boolean().describe("このharness・このmodelでfastへ切り替えられるか（agent_launch／agent_configureのfast: true）。" +
    "fastが別のmodel IDのharness（Cursor・Grok）は、fast版を別のmodelとして並べず、元のmodelのここがtrueになる"),
});

registerRemoteAwareTool(
  "agent_models",
  {
    description:
      "harnessが今返すmodelとreasoning effortの候補を、そのharnessの公式の一覧から取得する。promptもturnも送らず推論を消費しない。" +
      "Codexはapp-server model/list、Claude Codeはstream-json initializeのmodels、Grokはagent stdio initializeのmodelState、" +
      "Cursorはcursor-agent modelsを素のmodel IDとeffortへ分けたもの。Antigravityはagy modelsのeffortを含むIDをそのまま返す。返るidとeffortsはagent_launch／agent_configureへそのまま渡せる。" +
      "modelごとのfastは、そのmodelでfastへ切り替えられるか（harnessが返す値）。fast_unavailableは、アカウントの都合でどのmodelでも使えない時の訳。" +
      "取得不能はMODEL_CATALOG_UNAVAILABLE、形式異常はMODEL_CATALOG_INVALIDのエラーで返し、別の一覧へfallbackしない。" +
      "remoteを付けると別端末のharnessの候補を返す。",
    inputSchema: {
      harness: z.enum(["claude-code", "claude-machine", "codex-cli", "codex-machine", "grok-cli", "grok-machine", "cursor-cli", "cursor-machine", "antigravity-cli", "antigravity-machine"]).describe("候補を取得するharness"),
      cwd: z.string().nullish().describe("CLIを実行する作業ディレクトリ（絶対パス・任意）。project設定で候補が変わるharness向け"),
      include_hidden: z.boolean().optional().describe("Codexが一覧で隠すmodelも返す（既定false）。他のharnessには隠すmodelが無い"),
      configuration_root: z.string().min(1).optional().describe("claude-code harnessだけ。一覧を読むアカウントの設定root（CLAUDE_CONFIG_DIR）。受ける範囲はagent_launchと同じ（既定のroot、またはAITERM_CLAUDE_CONFIG_ROOTSに並べた親の直下）。他はAGENT_CONFIGURATION_ROOT_REJECTED。省略は既定のroot"),
      claude_login: z.string().min(1).optional().describe("claude-code harnessだけ。一覧を読むlogin（slot名、例 1st）。AITERM_CLAUDE_CONFIG_ROOTSの下の<slot>/oauth-tokenを、席の起動と同じCLAUDE_CODE_OAUTH_TOKENとして使う。tokenはAitermの外へ出さない。読めない時はCLAUDE_LOGIN_UNAVAILABLE。省略はこのAitermのenvのlogin"),
    },
    outputSchema: {
      schema: z.literal("aiterm.agent-models.v1"),
      harness: z.enum(["claude-code", "claude-machine", "codex-cli", "codex-machine", "grok-cli", "grok-machine", "cursor-cli", "cursor-machine", "antigravity-cli", "antigravity-machine"]),
      source: z.string().describe("取得に使ったharnessの公式の入口"),
      harness_version: z.string().nullable(),
      default_model: z.string().nullable().describe("model省略時にharnessが使うmodel。一覧のIDで表せなければnull"),
      efforts: z.array(z.string()).describe("全modelのeffortの和"),
      adapter_efforts: z.record(z.string(), z.string()).describe("harnessの一覧には無く、Aitermのadapterが足したeffortと理由"),
      fast_unavailable: fastModeFailureSchema.nullable().optional().describe(
        "このアカウント・この端末では、どのmodelでもfastを使えない時の訳（harnessが先に答えられる時だけ。今はClaude Code）。使える・分からない時はnull"),
      models: z.array(agentModelChoiceSchema),
    },
  },
  async ({ harness, cwd, include_hidden, configuration_root, claude_login }: any) => {
    try {
      const catalog = await core.listAgentModels(kindForHarness(harness), { cwd, include_hidden, configuration_root, claude_login });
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
    : harness === "antigravity-cli" || harness === "antigravity-machine" ? "antigravity" : "grok";
const fastModeLaunchDesc =
  "ファスト（harnessの高速の応答。費用や利用量が増える）。省略とfalseは通常の速度で起こす（利用者の設定にfastが残っていても通常）。" +
  "trueは通常で起こしてから、その席をfastへ切り替える。modelがfastに対応していない時（FAST_MODE_NOT_SUPPORTED）と、" +
  "modelへfast版のIDを書いてfalseを渡した時（FAST_MODE_MODEL_CONFLICT）は起動を断る。アカウントの都合で使えない時・確かめられない時は、" +
  "起動を断らずに通常の速度で起こし、返りの fast を false、fast_error に訳を入れる。" +
  "modelへfast版のIDを直に書いて省略した時だけ、そのIDのまま起こす（返りの fast は true）。";
const agentModelDesc = (kind: core.AgentKind) =>
  kind === "claude"
    ? "起動モデル（例: claude-sonnet-4-6）。省略時はClaude CLI既定"
    : kind === "codex"
    ? "起動モデル（例: gpt-5.6-sol / gpt-5.6-terra / gpt-5.6-luna）。省略時は端末 config／CLI 既定を継承" +
      "（端末側のピンがそのまま効く。実効値は起動応答に明示される）"
    : kind === "cursor"
      ? "Cursor Agent CLIで選ぶbase model（例: gpt-5.6-luna）。GPT／Claude／Grok等を選べ、effortは別指定。省略時はCursor既定"
    : "起動モデル。省略時は grok-4.6。explicit modelを起動前にlive catalogへ照合し、不在ならfallbackせずエラー";
const agentEffortDesc = (kind: core.AgentKind) =>
  kind === "claude"
    ? "Claude Code reasoning effort。low/medium/high/xhigh/max。省略時はCLI既定"
    : kind === "codex"
      ? "reasoning effort（思考レベル）。low/medium/high/xhigh/max/ultra（CLI／model 版依存）。" +
        "ultra は max 推論＋proactive 自動委譲 ON＝使用量急増注意（明示要求時のみ）。省略時は端末 config／CLI 既定。"
      : kind === "cursor"
        ? "Cursor catalogのeffort。指定時はmodel必須で、adapterが model-effort の正規IDへ変換してlive catalogに照合する。"
        : "Grok Build reasoning effort。利用可能値はCLI／modelのlive catalogに従う。省略時はCLI／model既定。";
// 全launcher共通の完了受信ガイド。machine callerはreceiptのwait_processをそのまま別process APIへ渡す。
// wait_commandは人間向け互換表示。文型は NON_BLOCKING_RULE と同じく「待たない」が先。
const agentCompletionDesc = NON_BLOCKING_RULE + "自動配送以外の結果回収は pty_read(agent_transcript:true)。";
const agentEnvironmentDesc =
  `通常CLIと同じHOME・cwd・project/user/local設定・MCP・plugin・skill・permission/trustを共有する。` +
  `aitermは完了相関stateだけをlaunch単位で所有する。起動されたagentにはsub-agent自己認識、親session、` +
  `delegation depth/lineage、delegation_allowed=trueを注入し、必要な追加委譲は許可する。` +
  `別のcomputer（登録済みの端末）で起こす時は、この起動にterminal（端末の登録元が渡す値をそのまま）とcwd（その端末のproject folder）を付ける。` +
  `ここで起こしてからcd・sshしない。秘密の値はどの引数・prompt・送信文にも書かず、env_varsに名前だけを書く。`;

const initialPromptDeliverySchema = z.object({
  status: z.enum(["not_requested", "not_sent", "submitted_unconfirmed", "started"]),
  reason: z.string(), turn_started: z.boolean().nullable(),
});
const agentStartupSchema = z.object({ status: z.enum(["ready", "not_checked", "blocked", "pending"]), reason: z.string() });

async function launchRemoteAgent(target: RemoteTarget, harness: core.AgentHarness, args: any, extra: { _meta?: unknown }, privateEnv?: Record<string, string>): Promise<any> {
  if (args.image && args.image.length > 0) throw new core.AitermError("REMOTE_IMAGE_UNSUPPORTED: 別端末への画像添付には未対応です", 2);
  if (args.auto_approve !== undefined && harness !== "antigravity-machine")
    throw launchInputRefusal(harness, "auto_approveはantigravity-machine harnessだけで使えます。");
  if (args.auto_approve === true && args.write_scope === "read-only")
    throw launchInputRefusal(harness, "読み取り専用席にauto_approve:trueは指定できません。");
  if (args.write_scope !== undefined && harness === "grok-machine") {
    throw launchInputRefusal(harness, "grok-machine harnessはwrite_scopeの実効強制に対応していません（grok 1.0.92のgrok agent stdioは--sandbox read-only・GROK_SANDBOX=read-onlyを適用せずACP modesも未提供です）。write_scopeを外すかgrok-cliを使ってください");
  }
  // Refuse a settings_env the seat could not take here, not on the remote after the private line went out (a442f).
  if (args.settings_env !== undefined) {
    if (harness !== "claude-code" && harness !== "claude-machine") throw launchInputRefusal(harness, "settings_envはclaude-code・claude-machine harnessだけで使えます。指定を外してください");
    try { checkSettingsEnv(args.settings_env); } catch (e) { throw e instanceof AitermError ? launchInputRefusal(harness, e.message) : e; }
  }
  // An Aiterm without fork_from would drop it and start a writable seat (ADR 0140), and one without Codex caller fields
  // would drop or refuse them: check the version first.
  // A remote that does not know the harness cannot name the refusal itself (its schema rejects the value): say it here, before anything is sent.
  const needs = args.seat_role === "resident" ? { minimum: SEAT_ROLE_MINIMUM_VERSION, what: "seat_role resident" }
    : args.auto_approve !== undefined ? { minimum: ANTIGRAVITY_REMOTE_MINIMUM_VERSION, what: "auto_approve" }
    : harness === "claude-machine" ? { minimum: CLAUDE_MACHINE_HARNESS_MINIMUM_VERSION, what: "harness claude-machine" }
    : harness === "codex-machine" ? { minimum: CODEX_MACHINE_HARNESS_MINIMUM_VERSION, what: "harness codex-machine" }
    : harness === "cursor-machine" ? { minimum: CURSOR_MACHINE_HARNESS_MINIMUM_VERSION, what: "harness cursor-machine" }
    : harness === "grok-machine" ? { minimum: GROK_MACHINE_HARNESS_MINIMUM_VERSION, what: "harness grok-machine" }
    : harness === "antigravity-machine" ? { minimum: ANTIGRAVITY_REMOTE_MINIMUM_VERSION, what: "harness antigravity-machine" }
    : args.fork_from ? { minimum: FORK_MINIMUM_VERSION, what: "fork_from" }
    : args.post_launch !== undefined ? { minimum: POST_LAUNCH_MINIMUM_VERSION, what: "post_launch" }
    : args.settings_env !== undefined ? { minimum: SETTINGS_ENV_MINIMUM_VERSION, what: "settings_env" }
    : harness === "codex-cli" && (args.append_system_prompt !== undefined || args.mcp_config !== undefined)
      ? { minimum: CODEX_REMOTE_MINIMUM_VERSION, what: "append_system_prompt / mcp_config for codex-cli" } : null;
  if (needs) {
    const version = (await callRemoteTool(target, "pty_list", {}, 60_000)).remote_version ?? "0.0.0";
    if (!versionAtLeast(version, needs.minimum))
      throw new AitermError(`REMOTE_AITERM_TOO_OLD: the remote runs Aiterm ${version}; ${needs.what} needs ${needs.minimum} or later`, 2);
  }
  // An older remote does not know `replace` (Grok, Cursor, Antigravity and Codex refuse the key): it keeps its old
  // precedence, where every caller server replaces a same-name one, so the key carries nothing there.
  if (args.mcp_config && JSON.stringify(withoutReplaceKeys(args.mcp_config)) !== JSON.stringify(args.mcp_config)
    && !versionAtLeast((target.trusted_ref ? terminalVersions.get(target.trusted_ref) : undefined)
      ?? (await callRemoteTool(target, "pty_list", {}, 60_000)).remote_version ?? "0.0.0", CALLER_REPLACE_MINIMUM_VERSION))
    args = { ...args, mcp_config: withoutReplaceKeys(args.mcp_config) };
  const delivery = args.prompt || args.throughline_source_session ? await deliveryForRequest(extra, true) : null;
  // A terminal's claude_agent takes append_system_prompt / mcp_config since 0.65.0; its agent_launch drops them until this release.
  // claude_agent has no fork_from, so a fork always goes through agent_launch.
  const result = (target.trusted_ref || target.ssh) && harness === "claude-code" && !args.fork_from && args.post_launch === undefined && args.seat_role === undefined
    ? await callRemoteTool(target, "claude_agent", args, 600_000, privateEnv)
    : await callRemoteTool(target, "agent_launch", { harness, ...args }, 600_000, privateEnv);
  const structured = result.structuredContent as any;
  // The terminal's own launch refusal (e.g. Claude authentication preflight) keeps its structure and stays an error.
  if (!structured || result.isError && structured.schema === "aiterm.agent-launch-error.v1")
    return { content: [...result.content, remoteNote(target, result)], ...(structured ? { structuredContent: structured } : {}), isError: true,
      ...(result._meta ? { _meta: result._meta } : {}) };
  try {
    if (delivery && structured.event_cursor !== null) await registerRemoteDelivery(delivery, target, structured.session_id, structured.event_cursor, null, structured.input_id);
  } catch (e) {
    delivery?.failed(e);
    return fail(new Error(`別端末でagentは起動しましたが、回答配送を登録できませんでした（session_id=${structured.session_id}）: ${e instanceof Error ? e.message : String(e)}`));
  }
  const waited = await remoteCompletionWait(delivery, target, structured.session_id, structured.event_cursor, structured.input_id);
  // 現地が開始未確認を誤りで返す版（0.54.0以前）でも、ここでは誤りにしない（ADR 0093）。案内が無ければ足す。
  const unconfirmed = core.launchStartUnconfirmed(structured);
  const noted = result.content.some(item => item.type === "text" && item.text.includes(core.INITIAL_PROMPT_UNCONFIRMED_MARK));
  return {
    content: [...result.content, remoteNote(target, result),
      ...(unconfirmed && !noted
        ? [{ type: "text" as const, text: core.initialPromptUnconfirmedNote(structured.session_id, structured.initial_prompt.reason) }] : []),
      { type: "text" as const, text: `${target.trusted_ref ? "以後このsessionは、session_idだけで呼ぶ（terminalもremoteも付けない）。" : "以後このsessionを操作する時は、同じremoteを付けて呼ぶ。"}${deliveryIdLine(delivery)}` }],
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
/** First release with the claude-machine harness (a471, ruling 14). An older Aiterm's agent_launch schema rejects the harness value. */
const CLAUDE_MACHINE_HARNESS_MINIMUM_VERSION = "0.70.85";
/** First release with the codex-machine harness (cm-aiterm-elegg). An older Aiterm's agent_launch schema rejects the harness value. */
const CODEX_MACHINE_HARNESS_MINIMUM_VERSION = "0.70.124";
/** First release with the cursor-machine ACP harness. An older Aiterm's agent_launch schema rejects the harness value. */
const CURSOR_MACHINE_HARNESS_MINIMUM_VERSION = "0.70.126";
/** First release with the grok-machine ACP harness. An older Aiterm's agent_launch schema rejects the harness value. */
const GROK_MACHINE_HARNESS_MINIMUM_VERSION = "0.70.126";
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
/** Oldest terminal Aiterm per harness, checked before the private line. */
const TERMINAL_MINIMUM_VERSION: Record<string, string> = {
  "claude-code": REMOTE_MINIMUM_VERSION, "claude-machine": CLAUDE_MACHINE_HARNESS_MINIMUM_VERSION, "codex-cli": CODEX_REMOTE_MINIMUM_VERSION, "codex-machine": CODEX_MACHINE_HARNESS_MINIMUM_VERSION,
  "grok-cli": REMOTE_CLI_OPS_VERSION, "grok-machine": GROK_MACHINE_HARNESS_MINIMUM_VERSION, "cursor-cli": REMOTE_CLI_OPS_VERSION, "cursor-machine": CURSOR_MACHINE_HARNESS_MINIMUM_VERSION, "antigravity-cli": ANTIGRAVITY_REMOTE_MINIMUM_VERSION, "antigravity-machine": ANTIGRAVITY_REMOTE_MINIMUM_VERSION,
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
    // Codex cannot say every header shape: refuse here, not on the remote after the private line was sent.
    if (harness === "codex-cli") try { codexMcpOverrides(mcpConfig); } catch (e) { throw launchInputRefusal(harness, (e as Error).message); }
  }
  return { privateEnv, mcpConfig };
}

/** A seat on a BellTeam terminal (remote-terminal.md "One launch path"). Same launch arguments plus terminal + cwd. */
async function launchTerminalAgent(harness: core.AgentHarness, terminal: TerminalArgument, args: any, extra: { _meta?: unknown }): Promise<any> {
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
      version = (await callRemoteTool(target, "pty_list", {}, 60_000)).remote_version ?? "0.0.0";
      terminalVersions.set(target.trusted_ref, version);
    }
    if (!versionAtLeast(version, minimum))
      throw new AitermError(`REMOTE_AITERM_TOO_OLD: the terminal runs Aiterm ${version}; ${minimum} or later is required (update Aiterm on the terminal)`, 2);
    const { privateEnv, mcpConfig: extractedConfig } = remotePrivateInputs(harness, args);
    const mcpConfig = extractedConfig;
    const envVars = [...new Set([...(args.env_vars ?? []), ...Object.keys(privateEnv)])];
    const result = await launchRemoteAgent(target, harness,
      { ...args, ...(envVars.length ? { env_vars: envVars } : {}), ...(mcpConfig ? { mcp_config: mcpConfig } : {}) }, extra,
      privateEnv);
    const session = result?.structuredContent?.session_id;
    if (typeof session === "string") bindTerminalSession(session, target.trusted_ref);
    return withErrorCode(withTerminalLaunchAction(result, harness));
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
  const { prompt, image, throughline_source_session, throughline_supplement_file, model, reasoning_effort, fast, env_vars, cwd, session_name, launch_operation_id, write_scope, auto_approve, trust_project, require_existing_resume, configuration_root, append_system_prompt, mcp_config, settings_env, fork_from, post_launch, seat_role } = args;
  const supportsWriteScope = kind !== "claude" && grokHarness !== "grok-machine";
  let delivery: DeliveryRequest | null = null;
  try {
    if (!supportsWriteScope && write_scope !== undefined) {
      if (grokHarness === "grok-machine") {
        throw launchInputRefusal("grok-machine", "grok-machine harnessはwrite_scopeの実効強制に対応していません（grok 1.0.92のgrok agent stdioは--sandbox read-only・GROK_SANDBOX=read-onlyを適用せずACP modesも未提供です）。write_scopeを外すかgrok-cliを使ってください");
      }
      throw launchInputRefusal(core.agentHarness(kind), "claude-code harnessはwrite_scopeに対応していません。指定を外してください");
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
    if (startup.status === "pending") delivery?.failed(new core.AitermError("AGENT_RESUME_PENDING: 復帰が保留中のため、初回promptは送っていません。", 2));
    const postResult = await postLaunchFor(sid, post_launch, { env_vars, mcp_config });
    const forkOf = fork_from ? loadAgentMetadata(sid).fork_of : undefined;
    const launched = loadAgentMetadata(sid);
    const structured = {
      schema: "aiterm.agent-launch-result.v1" as const,
      provider: kind,
      harness: core.agentHarness(launched),
      ...(launched.antigravity_harness === "antigravity-machine" ? { auto_approve: launched.antigravity_auto_approve === true } : {}),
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
      ? `\nfast: false（通常の速度で起こした）。${fastState.fast_error.message}`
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
        write_scope: z.string().min(1).optional().describe("能力宣言。read-only、または書込みを許可するパスの説明文字列。対応harnessのread-onlyはCLI標準のread-only面で実効禁止する"),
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
    correlatedLaunchSchema.configuration_root = z.string().min(1).optional().describe("Claude Codeの設定root（CLAUDE_CONFIG_DIR）の絶対パス。既定のroot（~/.claude、CLAUDE_CONFIG_DIRなし）か、AITERM_CLAUDE_CONFIG_ROOTSに並べた親の直下だけ。他はAGENT_CONFIGURATION_ROOT_REJECTED。休止席の再開では、新しいrootに同じ会話の記録がある時だけ替えられる");
    correlatedLaunchSchema.launch_operation_id = z
      .string()
      .regex(/^sha256:[0-9a-f]{64}$/)
      .optional()
      .describe("promptなしClaude launchのexact replay相関ID。session_name必須");
  }
  server.registerTool(
    toolName,
    {
      description: desc,
      inputSchema: {
        prompt: z.string().nullish().describe("起動時に渡す初手プロンプト（任意）。送信後は待たずに即返る"),
        throughline_source_session: z
          .string()
          .min(1)
          .optional()
          .describe("同一端末のThroughline sessionから所有権を変えずに記憶を読み、promptのmissionより前へ注入する"),
        throughline_supplement_file: z
          .string()
          .min(1)
          .optional()
          .describe("Throughline 0.10.8以降へそのまま渡すproject束縛済み長期記憶・知識の補足JSON path"),
        model: z.string().nullish().describe(agentModelDesc(kind)),
        // CLI／model側の値集合が版で変わるため公開enumでは縛らない（core側も同方針）。
        reasoning_effort: z.string().nullish().describe(agentEffortDesc(kind)),
        fast: z.boolean().nullish().describe(fastModeLaunchDesc),
        env_vars: z.array(z.string()).optional().describe("起動したagentへ現在のMCP processから継承する環境変数名。値はtool引数へ渡さない"),
        trust_project: z.boolean().optional().describe("対象projectを信頼し、既知のworkspace・project hooks・MCP初期同意を起動中に進める"),
        cwd: z.string().nullish().describe("作業ディレクトリ（対象リポのルート等・任意）。terminalを付ける時は必須で、その端末上のproject folderの絶対パス"),
        terminal: terminalCompactField,
        session_name: z.string().nullish().describe("セッション名（省略で自動採番）"),
        ...(kind === "claude" ? {
          append_system_prompt: z.string().min(1).optional().describe("Launch instructions added to the system prompt; kept in Aiterm state, not in the project or home"),
          mcp_config: z.object({ mcpServers: z.record(z.string(), z.unknown()) }).strict().optional().describe("Extra MCP servers for this seat; write secrets as ${ENV} names given in env_vars. A same-name server of the seat's own config wins and the entry is dropped (caller_mcp.dropped) unless it has replace: true"),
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
        managed_completion: z.boolean().describe("後方互換field。trueはaiterm完了相関が有効という意味で、project/user環境の隔離を意味しない"),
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
        fast: z.boolean().optional().describe("起こした後の、席のfastの状態"),
        fast_error: fastModeFailureSchema.nullable().optional().describe("fastを頼まれたが、通常の速度で起こした時の訳"),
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
      "エージェントを単一の標準入口から永続sessionへ起動する。harnessはagent loop・認証・hook・transcriptを所有する実行基盤、" +
      "modelはそのharnessが選ぶ推論モデルであり別軸。Cursor harnessからGPT／Claude／Grok等を選んでも完了相関はCursor方式のまま。" +
      "ComposerはCursorのmodelの一つで、harnessでもGrokのmodelでもない。harness=cursor-cli と model=composer-2.5-fast（またはcomposer-2.5）で指定する。" +
      "remoteを付けると、SSHで入った別端末のAitermで同じ起動を行い、完了は同じ形で親へ届く。" +
      agentEnvironmentDesc + agentCompletionDesc,
    inputSchema: {
      require_existing_resume: z.boolean().optional().describe("Resume an existing saved conversation only; missing or unsupported target never creates a new session. Requires session_name and no prompt; local-only."),
      configuration_root: z.string().min(1).optional().describe("Claude Codeの設定root（CLAUDE_CONFIG_DIR）の絶対パス。既定のroot（~/.claude、CLAUDE_CONFIG_DIRなし）か、AITERM_CLAUDE_CONFIG_ROOTSに並べた親の直下だけ。他はAGENT_CONFIGURATION_ROOT_REJECTED。休止席の再開では、新しいrootに同じ会話の記録がある時だけ替えられる" + "。claude-code harnessだけ"),
      harness: z.enum(["claude-code", "claude-machine", "codex-cli", "codex-machine", "grok-cli", "grok-machine", "cursor-cli", "cursor-machine", "antigravity-cli", "antigravity-machine"]).describe("agent loop・session・hook・transcript・認証を所有する実行基盤"),
      prompt: z.string().nullish().describe("起動時に渡す初手プロンプト（任意）。送信後は待たずに即返る"),
      image: z.array(z.string()).optional().describe("初手プロンプトへ添付する画像ファイルの絶対パス（png/jpg/jpeg/gif/webp）"),
      throughline_source_session: z.string().min(1).optional().describe("同一端末のThroughline sessionから読み取り専用contextを初手へ注入する"),
      throughline_supplement_file: z.string().min(1).optional().describe("Throughline 0.10.8以降へそのまま渡すproject束縛済み長期記憶・知識の補足JSON path"),
      model: z.string().nullish().describe("harnessが選ぶモデル。provider名ではなくlive catalog上のmodel ID"),
      reasoning_effort: z.string().nullish().describe("harness adapterが標準CLI表現へ変換する思考レベル。Cursorではmodel同時指定が必要"),
      fast: z.boolean().nullish().describe(fastModeLaunchDesc),
      auto_approve: z.boolean().optional().describe("Antigravity machine only. Auto-approve all native tool permissions. Defaults to false on a fresh seat; omit on resume to keep the saved choice. Incompatible with read-only."),
      env_vars: z.array(z.string()).optional().describe("現在のMCP processから継承する環境変数名"),
      trust_project: z.boolean().optional().describe("対象projectを信頼し、既知のworkspace・project hooks・MCP初期同意を起動中に進める"),
      cwd: z.string().nullish().describe("作業ディレクトリ（絶対パス・任意）。terminalを付ける時は必須で、その端末上のproject folderの絶対パス"),
      session_name: z.string().nullish().describe("Aiterm session名（省略で自動採番）"),
      write_scope: z.string().min(1).optional().describe("能力宣言。read-onlyは対応harnessの標準read-only面で実効禁止する"),
      launch_operation_id: z.string().regex(/^sha256:[0-9a-f]{64}$/).optional().describe("Claude Codeのpromptなしexact replay相関だけで使用"),
      remote: remoteInputField,
      terminal: terminalArgumentSchema.optional().describe(terminalArgumentDescription),
      append_system_prompt: z.string().min(1).optional().describe("Launch instructions added to the system prompt; kept in Aiterm state, not in the project or home. Never put secrets here. Codex: appended to developer_instructions after Aiterm's marker; Grok: appended to --rules; Antigravity: an always-on rule in the seat's own --add-dir folder; at most 64 KiB for these. Cursor has no system-prompt channel: the text goes in front of the first prompt, or of the first input sent to a promptless seat (at most 64 KiB)"),
      mcp_config: z.object({ mcpServers: z.record(z.string(), z.unknown()) }).strict().optional().describe("Extra MCP servers for this seat. Secret header values: write ${NAME} and list NAME in env_vars. Codex, Grok, Cursor and Antigravity take only http servers {type?: \"http\", url, headers, replace?: boolean}: a literal header, 'Authorization: Bearer ${NAME}' or a header whose whole value is ${NAME}; other shapes, and a ${NAME} with no value at launch, are refused before the seat starts. A server the seat's own harness config already defines under the same name is dropped for this seat (listed in caller_mcp.dropped) unless its entry has replace: true; then it replaces that server (Codex: a user stdio server of that name runs Aiterm's relay to the given url instead). Cursor runs a server as plugin-aiterm-caller-<name> beside a same-name user server, so nothing is dropped there"),
      settings_env: z.record(z.string(), z.string()).optional().describe("claude-code only. Environment values (name -> value) written into this seat's per-launch Claude settings `env` block on every machine, and again on resume. Nothing is set when omitted. Not for secrets: AITERM_*, CLAUDE_CONFIG_DIR and names ending TOKEN/KEY/SECRET/PASSWORD/CREDENTIAL/AUTH are refused (use env_vars by name). A remote below 0.70.76 refuses with REMOTE_AITERM_TOO_OLD"),
      post_launch: postLaunchSchema.optional().describe("A command {command: string[]} run once after every launch and resume of this seat, by the Aiterm that created the native seat (a terminal-bound launch: the terminal's), as the seat's user in its cwd, no shell, 10 s (argv[0] \"node\" = the Node this Aiterm runs on). Environment: AITERM_SESSION_ID, AITERM_HOOK_EVENT (launch/resume), AITERM_SEAT_FORWARD_PORT (terminal-bound, when the seat has a route back), AITERM_SESSION_ALIVE (JSON argv of aiterm-session-alive), and the private values this launch consumed (env_vars, ${NAME} header references): never argv. It never fails the launch; the result carries post_launch {status, exit_code}. Not saved: send it on every launch and resume. Needs Aiterm 0.70.100 on the terminal."),
      seat_role: z.enum(["delegated", "resident"]).optional().describe("起動席の役割。省略・\"delegated\"は従来のsub-agent向け報告指示を保つ。\"resident\"はトップレベルのホスト管理常駐席（host-root/depth 1）向けで、技術lineageと実委譲は保ちつつ親への報告指示を外して報告先の規定を呼び手（append_system_prompt）へ委ねる。ネスト委譲された子席（depth>=2）では拒否。別端末では0.70.134以上が必要"),
      fork_from: z.object({
        session_id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).describe("The main Aiterm seat on the same machine (the terminal or remote when given)"),
        fork_id: z.string().min(1).max(200).optional().describe("Caller's fork ID, passed to the seat as THROUGHLINE_FORK_ID"),
      }).strict().optional().describe("claude-code and codex-cli. Start a disposable fork of that seat's latest saved conversation, in its cwd, with the main's tools and MCP. Every write inside that cwd (the project folder) is refused below the tools for the whole process tree (Linux Landlock, macOS sandbox-exec, Windows restricted token + folder deny ACE); everything else is allowed. Requires a prompt; no write_scope. Close it after its answer"),
    },
    outputSchema: {
      schema: z.literal("aiterm.agent-launch-result.v1"),
      initial_prompt: initialPromptDeliverySchema,
      startup: agentStartupSchema,
      remote_host: z.string().optional().describe("別端末で起動した時の接続先"),
      remote_version: z.string().nullable().optional().describe("別端末のAiterm版"),
      harness: z.enum(["claude-code", "claude-machine", "codex-cli", "codex-machine", "grok-cli", "grok-machine", "cursor-cli", "cursor-machine", "antigravity-cli", "antigravity-machine"]),
      provider: z.enum(["claude", "codex", "grok", "cursor", "antigravity"]).describe("旧互換field。新規連携はharnessを使う"),
      session_id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
      managed_completion: z.boolean(),
      event_cursor: z.number().int().nullable(),
        input_id: z.string().regex(/^[a-f0-9]{32}$/).optional(),
      wait_process: waitProcessOutputSchema,
      wait_command: z.string().nullable(),
      parent_delivery: parentDeliveryOutputSchema.optional(),
      submit_residue: z.boolean().nullable(),
      fast: z.boolean().optional().describe("起こした後の、席のfastの状態（この項目を返さない版の別端末では無い）"),
      fast_error: fastModeFailureSchema.nullable().optional().describe("fastを頼まれたが、通常の速度で起こした時の訳"),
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
      const version = (await callRemoteTool(target, "pty_list", {}, 60_000)).remote_version ?? "0.0.0";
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
  "【旧互換alias。新規連携は agent_launch(harness=claude-code)】Claude Codeの対話エージェントTUIを永続端末に起動する。`claude -p`ではなく、" +
    "同じ利用者可視sessionへpty_sendで継続入力する。" +
    agentEnvironmentDesc +
    "通常settingsへlaunch固有Stop hook settingsを加算する。起動前に共有認証を構造化確認し、未認証ならsessionを作らない。" +
    agentCompletionDesc +
    "Claude の durable turn は claude_turn でも回収できる。",
);

registerAgentTool(
  "codex_agent",
  "codex",
  "【旧互換alias。新規連携は agent_launch(harness=codex-cli)】Codexの対話エージェント TUI を永続端末に起動する。実装・レビュー・調査を対話で回す。" +
    agentEnvironmentDesc +
    "委譲契約を使う完全な呼び出し例: " +
    '`codex_agent({"prompt":"<依頼>","model":"gpt-5.6-sol","reasoning_effort":"high",' +
    '"cwd":"/absolute/path/to/repo","write_scope":"read-only"})`。' +
    "turn は pty_send で送る（自動で非ブロック dispatch になる）。" +
    agentCompletionDesc +
    "model / reasoning_effort を引数で指定可" +
    "（省略時は端末 config／CLI 既定を継承。実効値は起動応答に明示）。",
);
registerAgentTool(
  "grok_agent",
  "grok",
  "【旧互換alias。新規連携は agent_launch(harness=grok-cli)】Grok BuildのGrokモデル（既定 grok-4.6）の対話エージェント TUIを永続端末に起動する。" +
    agentEnvironmentDesc +
    "turn は pty_send で送る（自動で非ブロック dispatch になる）。" +
    agentCompletionDesc +
    "model／reasoning_effortを引数で指定可。read-only sandboxとagent_configureに対応。",
);

  // 親ホストを initialize の clientInfo.name から確定させ、receipt の完了待ちコマンドを
  // そのホストの実際の起動形で名指しする（実測: claude-code は initialize → notifications/initialized
  // → tools/list の順で送るため、どの tool 呼び出しより先に確定する）。取れない時は汎用文へ落ちるだけ。
  const startParentManagers = () => {
    const name = server.server.getClientVersion()?.name;
    if (name === "codex-mcp-client" || name === "claude-code" || isCursorMcpClient(name)) {
      parentDelivery ??= new ParentDeliveryManager({ parent_kind: deliveryParentKind(name) });
      remoteParentDelivery ??= new ParentDeliveryManager({ parent_kind: deliveryParentKind(name), remote: true });
    }
  };
  server.server.oninitialized = () => {
    core.setParentClient(server.server.getClientVersion()?.name ?? null);
    // Standby must not start recovery/heartbeat timers or claim records; activation starts them.
    if (!adoption || adoption.state === "active") { startParentManagers(); maintainSeatForwards(); }
  };
  // One close per manager: retire awaits it, a later transport close reuses the same promise.
  let managersClosed: Promise<void> | null = null;
  const closeParentManagers = () => managersClosed ??= Promise.all([parentDelivery?.close(), remoteParentDelivery?.close()]).then(() => undefined);
  server.server.onclose = () => {
    void closeParentManagers().catch(() => process.stderr.write("aiterm: PARENT_DELIVERY_CLOSE_FAILED\n"));
  };
  if (options.runtimeAdoption) {
    adoption = createRuntimeAdoption(options.runtimeAdoption, {
      declaration: () => pkgRequire("../runtime-overlap.json"),
      onActivate: () => { if (server.server.getClientVersion()) startParentManagers(); },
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
  // A bound remote terminal sends its private values first (remote-terminal.md R5); never through argv or env.
  const privateLine = process.argv.includes("--private-env-stdin");
  if (privateLine) setPrivateEnv(await readPrivateEnvLine(process.stdin));
  const server = createAitermServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  // The private line reader paused stdin; the transport's listener is attached now, so nothing is lost.
  if (privateLine) process.stdin.resume();
  // The stdio transport ignores stdin EOF; without this a live handle (wait watcher, delivery interval) keeps the process and its sshd channel after the client left.
  // Piped batch callers close stdin right after writing requests: close only once every received request has written its response.
  const pending = new Set<string | number>();
  let stopping = false;
  let stdinEnded = false;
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
      if (stdinEnded && pending.size === 0) closeNow();
    }
  };
  const onStdinEnd = () => {
    stdinEnded = true;
    if (pending.size === 0) return closeNow();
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
