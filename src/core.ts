import { claudeMachineRestartingOnPolicyRefusal, readClaudeMachineVendorReason, recordAgentResumeFailure, safeResumeReadiness, type VendorReason, type AgentResumeFailure, type ResumeFailurePhase } from "./agent-resume-diagnostic.js";
import { configureClaudeForSessionOnly } from "./harnesses/claude-configure.js";
import { configureCodexModel } from "./harnesses/codex-configure.js";
import { lineCounts, type AgentModelUi } from "./agent-model-ui.js";
import { stripControl, scanWindow, reduceOutput, estimateTokens, stripAnsi, CTRL_RE } from "./pty-output.js";
export { stripControl, reduceOutput } from "./pty-output.js";
import { loadAgentMetadata, tryLoadAgentMetadata } from "./agent-metadata-reader.js";
import { nativePaneTarget, type NativeSessionReceipt } from "./native-session.js";
import { AsyncLocalStorage } from "node:async_hooks";
import { inspectIdleSettings, inspectCodexResumeSettings, codexRecoveryComposer, type IdleSettings } from "./harnesses/idle-settings.js";
import { AGENT_TUI_READY_TIMEOUT_MS, AGENT_TUI_FIRST_DRAW_TIMEOUT_MS, AGENT_TUI_READY_POLL_MS,
  isAgentTuiReady, isAgentTuiBusy, isAgentTuiIdleReady, agentPaneObservation, parentPaneEvidence, waitAgentTuiReadyImpl,
  detectAgentSubmitResidueImpl, waitCursorPromptVisibleImpl, settleAgentDoneScreenImpl,
  type AgentScreenSample, type AgentScreenSettleResult, type AgentTuiReadyWaitResult,
  type AgentSubmitResidueResult, type CursorPromptVisibleResult } from "./agent-screen-observation.js";
export { launchEchoIsLastOnScreen, __testSetAgentTuiReadyStableSamples } from "./agent-screen-observation.js";
export type { AgentSubmitResidueResult, CursorPromptVisibleResult } from "./agent-screen-observation.js";
import { parseClaudeOperationMarker, type ClaudeOperationMarker } from "./claude-operation-marker.js";
import { claudeInputUuid, claudeMachineForeignTurn, claudeMachineMarker } from "./claude-machine.js";
import { machineSettleDueAt, releaseStaleMachineMarker, settleMachineTurnWithoutStop } from "./claude-machine-settle.js";
import { fileChanges } from "./machine-stream-wait.js";
import { isClaudeMachine, claudeMachineInterruptedAfter, claudeMachineStartedSettings, agentClaudeMachineFilePath, readClaudeMachineState } from "./harnesses/claude-machine.js";
import { agentCodexMachineFilePath, isCodexMachine, endOwnLeftoverTuiCodex, readCodexMachineState } from "./harnesses/codex-machine.js";
import { isCursorMachine } from "./harnesses/cursor-machine.js";
import { isGrokMachine } from "./harnesses/grok-machine.js";
import {
  assertOpenCodeOffers, checkOpenCodeCallerInput, checkOpenCodeProviders, openCodeAuthPane, openCodeAuthPlan, openCodeControlEnv, openCodeModelChoices, parseOpenCodeAuthList, OPENCODE_GOOGLE_KEY_ENV, classifyOpenCodeError, createOpenCodeAgentMetadata, openCodeDataDir, writeOpenCodeCallerFiles,
} from "./harnesses/opencode-machine.js";
import { GROK_MACHINE_WRITE_SCOPE_UNSUPPORTED } from "./harnesses/grok-machine.js";
import {
  acpMachineStartedSettings,
  acpMachineTranscriptText,
  acpTurnBoundary,
  acpTurnSettled,
  bindAcpMachineSession,
  buildAcpMachineUserContent,
  latestAcpCompletion,
  observeAcpDone,
} from "./harnesses/acp-seat.js";
import { acpSendRefused, acpStreamSize, agentAcpMachineFilePath, appendAcpInput, readAcpMachineState, waitAcpControlReply } from "./acp-machine-stream.js";
import { withCodexMachineGoal, codexControlRequest } from "./codex-machine-stream.js";
import { appendClaudeInput, claudeControlRequest, claudeMachineView, readClaudeStreamLine, STREAM_ANSWER_LIMIT, waitClaudeInputConsumed } from "./claude-machine-stream.js";
import { isAcpMachineSeat, isMachineSeat, isMachineSeatArtifact, machineSeatDriver, type MachineSeatDriver } from "./machine-seat.js";
import { harnessBackgroundTasks, type BackgroundTask } from "./background-tasks.js";
import { withManagedSpan, observeManagedSpan, closeManagedSpan, managedSpanSettling, MANAGED_SPAN_SETTLE_MS, SPAN_HELD, type ManagedSeatTurn } from "./managed-seat-turn.js";
/**
 * core — CLI/MCP が共有する端末操作とharness進行（Node/TS 版）。
 *
 * 1個のローカル専用 tmux セッションを握り、send でキーストロークを流し、read で画面/出力を
 * トークン削減して受け取る。SSH/docker は専用機能にせず send(id, "ssh host") で中に入る（ネスト）。
 * セッションは tmux サーバ常駐ゆえ、本プロセスが毎回終了しても次回 read で再接続できる。
 *
 * 現行設計: docs/DESIGN.md。旧planは docs/archive/、出力削減は rag/ の RTK を移植。
 */
import { spawn, spawnSync, type SpawnSyncOptionsWithStringEncoding, type SpawnSyncReturns } from "node:child_process";
import * as fs from "node:fs";
import { z } from "zod";
import * as path from "node:path";
import * as os from "node:os";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { launchEnvValue, privateEnvValue } from "./private-env.js";
import { applyCallerPrecedence, assertCallerEnv, jsonMcpServerNames, mergeResumeCallerServers, stdioEnvRefs, tomlMcpServerNames, type CallerMcpPrecedence } from "./harnesses/caller-mcp.js";
import { fileURLToPath } from "node:url";
import * as rtk from "./rtk.js";
import { manageClaudeAgentGoal, manageGrokAgentGoal, type AgentGoalWireResult } from "./agent-goal-native-result.js";
import {grokCurrentSessionOwner,readFreshGrokGoal,readSavedGrokGoal,clearGrokGoal,grokGoalClearReady} from './harnesses/grok-goal.js';
import {nativeGoalClickBytes} from './agent-goal-ui.js';
import { observeClaudeGoalRows, clearClaudeGoal, setClaudeGoalObjective, claudeCurrentSessionOwner } from "./harnesses/claude-goal.js";
import { AgentGoalNotIssuedError, manageAgentGoal, type AgentGoalInput, type AgentGoalResult, type GoalTarget } from "./agent-goal.js";
import { withCodexGoal } from "./harnesses/codex-goal.js";
import { configureWithPausedGoal } from "./configure-goal.js";
import { initializeAgentActivity, recordAgentInput, recordAgentTurnEnd, readAgentActivity, type AgentActivity } from "./agent-activity.js";
import { checkIdleSeat, decideIdleSeat, idleMinutes, type IdleSeatSnapshot, type IdleCheckResult } from "./agent-idle.js";
import { AGENT_IDLE_ENABLED, armAgentIdleClock, endAgentIdleClock, idleClockDeadline, isAgentIdleClockOwner, requestAgentIdleClock, requestAgentIdleClocks } from "./agent-idle-clock.js";
import { stopProcessTree } from "./process-tree-stop.js";
import { agentLifecycleSchema, abandonAgentResumeAttempt, readAgentResumeRecoveryOrigin, writeAgentResumeRecoveryOrigin, confirmedAgentResumeRecoveryOrigin, type AgentResumeRecoveryOrigin, readAgentResumeResolution, writeAgentResumeResolution, agentResumeRecordDigest, captureAgentResumeTemplate, readAgentResumeTemplate, writeAgentResumeTemplate, finishAgentResumeConfiguration, refreshAgentResumeRecipe, readAgentIdleClock, retireAgentIdleClock, readAgentResumeRecipe, writeAgentResumeRecipe, agentResumeRecipeDigest, isSecretEnvName, recipeSecretNames, withoutSecretValues, readAgentLifecycle, writeAgentLifecycle, cancelAgentStopping, agentLifecycleEmptied, readAgentResumeAttempt, writeAgentResumeAttempt, readAgentResumeNative, writeAgentResumeNative, type AgentResumeRecipe, type AgentLifecycle, type AgentResumeAttempt, type AgentResumeNative } from "./agent-lifecycle.js";
import { claudeBannerSettings } from "./started-settings.js";
import { checkSettingsEnv, wantsCodeMode } from "./settings-env.js";
import { createCodexGoalObjective, editCodexGoalObjective, submitCodexGoalCommand, type CodexGoalUi } from "./harnesses/codex-goal-editor.js";
import { closeExpectedExecution, parseExecutionNativeSessions, executionNativeBindingSchema, type ExecutionNativeSessions } from "./execution-close.js";
import { executionLaunchSchema, executionPointSchema, type ExecutionLaunch, type ExecutionPoint } from "./execution-contract.js";
import { withExecutionInterruptEffectScope, bindExecutionNativeTarget, beforeExecutionEffect, bindExecutionCreatedLaunch, executionCreatedNativeBinding, hasExecutionCreationScope, assertExecutionContext, assertExecutionResumeSupported, withExecutionPreparation, captureExecutionSendBoundary, readExecutionSendBoundary, executionManagementCloseTarget, withExecutionNativeAdmission } from "./execution-effect.js";
import { ExecutionError } from "./execution-wire.js";
import { readExecutionParentProcess } from "./execution-parent-process.js";
import { isCursorMcpClient } from "aiterm-steer-delivery";
import { antigravityBinding, antigravityAuthChoiceKey, antigravityCurrentModel, antigravityStartupAction, antigravityAgentArgv, resolveAntigravityModel, antigravityModelRows, writeAntigravityCallerFiles, checkAntigravityCallerInput, antigravityQuotaLimit, antigravityModelChoices, antigravityAuthStatus, antigravityAuthPane, antigravityTranscriptText, bindAntigravitySession, createAntigravityAgentMetadata, mergeAntigravityHooks } from "./harnesses/antigravity.js";
import { paneTokenHint } from "./harnesses/pane-tokens.js";
import { pendingChildResultsFor } from "./parent-delivery-owners.js";
import { readLinuxProcessRegistrationIdentity, readClaudeRegistrationIdentity, readProcessEnvironment, readRuntimeProcesses, readRuntimeProcessesShared, readRuntimeProcessesWithin, readProcessTableAhead, type ProcessTable, readProcessIdentities, processSubtree, parentProcess, processIdentity, signalRuntimeProcess, signalRuntimeProcesses, backgroundProcesses, processElapsedSeconds, ProcessProbeError, type NativeProcessIdentity, type RuntimeProcess } from "./process-runtime.js";
import { recordRuntimeError, type RuntimeErrorCode } from "./runtime-error-store.js";
import { liveNodeExecutable } from "./live-node.js";
import { resolveClaudeConfigurationRoot, withClaudeConfigRoot, withClaudeSlotLogin, type ClaudeConfigRoot } from "./claude-config-root.js";
import { probeWriteBan, writeBanPrefix, windowsWriteBanArgv, type WriteBan } from "./write-ban.js";
import { startupScreenExcerpt } from "./screen-excerpt.js";
import { vendorLauncherDetail } from "./terminal-launch-error.js";
import { AitermError, PaneReadFailure, AgentWaitInputError, AgentWaitInputChangedError, launchAuthRequired, launchInputRefusal, launchStartupBlocked, AgentResumeUnavailableError, AgentResumeError, AgentResumePendingError, AgentResumeSecretsError, NativeIdentityError, StreamLaunchMismatchError, TelemetryOwnedError, telemetryOwnedFailure, ownTelemetryFailure, ptyDependencyError, formatVendorLauncherDiagnostic, vendorLauncherFailureCode, type VendorLauncherStage } from "./errors.js";
import { helperExecutable } from "./windows-exec.js";
import { writePaneFile } from "./sock-dir.js";
import {
  isWin,
  SOCKDIR,
  SOCK,
  ensureSockDir,
  WIN_NS,
  tmuxSpawnEnv,
  tmuxCommand,
  readOnlyTmuxList, PtyDiagnosticError, type PtyDiagnosticFailure,
  tmuxCommandWithInput,
  sendPsmuxPayload,
  loadPtyBufferChunk,
  pasteBufferBaseArgs,
  pasteBufferSupportsNoSanitizeFlag,
  tmuxNewSession,
  withNativeSessionCreation, nativeSessionProvenAbsent, withNativeSessionTarget, hasVerifiedNativeSessionTarget, markNativeInputIssued, withSendIssuance, nativeInputIssued,
  withNativeSessionSetupRollback, hasNativeSessionSetupRollback,
  createdNativeRollback, withUnsubmittedInput,
  registeredSessionEnvironment,
  attachCommand,
  normalizePaneCommand,
  atomicShellMultiline,
  appendMarkSentinel,
  paneShellForSubmission,
  adaptShellSubmission,
  settlePaneLog,
  paneCwdArgument,
  sessionEnvironmentLaunch,
  paneCommandArgs,
  rememberPaneShell,
  sessionPaneAsync,
  sessionPaneReader,
  NATIVE_PANE_FORMAT,
  hasPsmuxRegistry,
  nativeSessionPresence,
  unreadPsmuxSessions,
} from "./tmux-runtime.js";
import {
  AGENT_DEFAULT_PREFACE,
  sleep,
  currentUid,
  runtimeStateBase,
  safeStatSize,
  readFileRange,
  fileLines,
  LineFollower,
  writeJson0600,
  writeText0600,
  createEmpty0600,
  shq,
  LAUNCH_ID_RE, AGENT_LINEAGE_RE,
  AGENT_DONE_POLL_MS,
  AGENT_RATE_LIMIT_POLL_MS,
  pollGate,
  AGENT_EVENT_MAX_BYTES,
  CODEX_TRANSCRIPT_INCREMENT_MAX_BYTES,
  GROK_TRANSCRIPT_INCREMENT_MAX_BYTES,
  assertSessionName,
  stateRoot,
  ensureStateRoot,
  agentsDir,
  agentFilesOf, agentFileIndex, isEmptyRecord,
  withSeatFilesListed,
  withEnsuredStateRoot,
  forgetRecord,
  readAgentGeneration, selectAgentMetadataFile, publishAgentGeneration,
  agentEventPath,
  agentMetadataPath,
  agentWaitLockPath,
  writeAgentMetadata,
  AGENT_EVENT_TAIL_BYTES,
  agentLabel,
  agentHarness,
  agentLineageFields,
  type AgentForkOf,
  type AgentSeatRole,
} from "./agent-shared.js";
import type {
  AgentKind,
  AgentHarness,
  AgentMetadata,
  StartupProcessShape,
  InitialPromptState,
  AgentDoneEvent,
  AgentWaitObservation,
  AgentLineageContext,
  InitialPromptDelivery,
  AgentStartupResult,
} from "./agent-shared.js";
import { AuthResponseError, authUi, authPromptDigest, authBindingSchema, authResponseSchema, type AuthBinding, type AuthResponse } from "./agent-auth-ui.js";
import { processStartIdentity } from "./runtime-error-os.js";
import { processStartIdentities, readProcessStarts, readProcessStartsAsync, type ProcessStart } from "./process-start.js";
import { spawnCollect } from "./spawn-collect.js";
import type { AgentAuthMetadata, AgentAuthResult, AgentAuthPlan, AgentAuthStatus, AgentAuthPane , AgentAuthTerminal } from "./agent-auth.js";
import { catalogUnavailable, type AgentModelCatalog } from "./model-catalog.js";
import { FastModeError, fastModeFailure, launchContinuesWithoutFast, type FastModeFailure } from "./fast-mode.js";
import { readFileOrNull, restoreJsonSetting, withUserConfigLock, restoreUserDefaults, keepingUserDefaults, USER_DEFAULT_SETTLE_MS } from "./user-config.js";
import { isDeepStrictEqual } from "node:util";
import {
  grokAuthPlan, grokAuthStatus, grokAuthPane,
  GROK_MODEL_DEFAULTS,
  realGrokHome,
  resolveAndValidateGrokAuth,
  assertGrokModelAvailable,
  grokModelChoices,
  grokModelFromFooter,
  grokFooterModelName,
  grokModelDefaultsFromBody,
  restoreGrokModelDefaults,
  grokEventsTranscript,
  grokSessionDirectory,
  grokCompletionEvent,
  latestGrokCompletion,
  grokTurnSettled,
  observeGrokDone,
  buildGrokAgentCmd,
  grokAgentArgv,
  writeGrokCallerFiles,
  checkGrokCallerInput,
  grokLaunchNote,
  grokEnvTokens,
  grokEnvEntries,
  grokTuiReady,
  grokPaneObservation,
  GROK_INTERRUPT_KEY,
  grokRateLimitDialog,
  grokPromptAwaitingAccept,
  grokUnacceptedPromptRestored,
  grokStartupAction,
  grokFooterHasConfiguration,
  grokTranscriptText,
  createGrokAgentMetadata,
} from "./harnesses/grok.js";
import {
  codexAuthPlan, codexAuthStatus, codexAuthPane,
  realCodexHome,
  readCodexConfigPins,
  bindCodexTranscriptSession,
  latestCodexCompletion,
  codexTurnSettled,
  codexCompletedTurnId,
  codexWorkingResumeConfiguration, captureCodexRecoveryProof, codexUntouchedSinceResume, captureCodexResumeProof, readCodexResumeProof, codexResumeProofDigest, codexRootTranscript, codexRolloutSessionId,
  codexCursorAt,
  codexRunningTurn,
  codexInterruptionRecord,
  observeCodexDone,
  buildCodexAgentCmd,
  codexAgentArgv,
  codexResumeArgv,
  writeCodexCallerFiles,
  cleanupCodexCallerProfile,
  refuseCodexCallerInput,
  assertCodexStdioEnv,
  codexUserServers,
  codexLaunchNote,
  codexPaneObservation,
  CODEX_INTERRUPT_KEY,
  codexHelperProcess,
  codexRateLimitModelSwitchDialog,
  codexApprovalDialog,
  codexStartupAction,
  codexModelChoice,
  codexEffortChoice,
  codexMoreReasoningChoice,
  codexTranscriptText,
  createCodexAgentMetadata,
  codexModelChoices,
  codexFastCommandOffered,
  codexFooterShowsFast,
  codexServiceTierNotices,
  restoreCodexDefaults,
  restoreCodexDefaultInFile,
  type CodexDefaultKey,
} from "./harnesses/codex.js";
import type { CodexConfigPin } from "./harnesses/codex.js";
import {
  claudeAuthPlan, claudeAuthStatus, claudeAuthPane, claudeOauthTokenFile, claudeSetupTokenPlan, claudeOauthToken, claudeOauthTokenPresent, writeClaudeOauthToken,
  OPERATION_ID_RE,
  CLAUDE_RESULT_MAX_BYTES,
  CLAUDE_EFFORTS,
  agentManagedClaudeSettingsPath,
  agentClaudeResultPath,
  agentClaudeOperationPath,
  agentClaudeApprovalReceiptPath,
  agentClaudeDispatchReceiptPath,
  validateOperationId,
  readClaudeResultText,
  claudeModelChoices,
  claudeConfigDir,
  claudeProjectSlug,
  claudeFastIndicatorShown,
  claudeFastResult,
  buildClaudeAgentCmd,
  claudeAgentArgv,
  claudeResumeArgv,
  claudeLaunchNote,
  claudePaneObservation,
  CLAUDE_INTERRUPT_KEY,
  claudeUsageLimit,
  claudeLiveSelectMenu,
  claudeModelPicker,
  claudeStartupAction,
  createClaudeAgentMetadata,
  writeClaudeCallerFiles,
  claudeSessionTranscriptPath,
  claudeApiErrorFromLine,
  claudeApiErrorAfter,
  claudeLimitEnd,
  claudeInterruptedAfter,
  claudeLimitResetAt,
  type ClaudeLimitEnd,
  claudeApiErrorEndingTurn,
  claudeFailureCategory,
  type ClaudeApiError,
  claudeOwnMcpNames,
  claudeModelSwitchResult,
  claudeModelSwitchConfirm,
} from "./harnesses/claude.js";
import {
  cursorAuthPlan, cursorAuthStatus, cursorAuthPane,
  bindCursorTranscriptSession,
  cursorTurnBoundary,
  latestCursorCompletion,
  cursorTranscript, cursorTranscriptSessionId,
  observeCursorDone,
  cursorTranscriptText,
  assertCursorAuthenticationReady,
  assertCursorModelAvailable,
  cursorModelChoices,
  cursorModelIsFastVariant,
  cursorFastParameter,
  cursorHeaderShowsFast,
  cursorPickerView,
  cursorEffortSelected,
  cursorParameterRows,
  cursorUserConfigPath,
  CURSOR_DEFAULT_MODEL_KEYS,
  realCursorHome,
  buildCursorAgentCmd,
  cursorAgentArgv,
  cursorPromptWithLineage,
  cursorLineagePreface,
  writeCursorCallerFiles,
  checkCursorCallerInput,
  createCursorAgentMetadata,
  cursorLaunchNote,
  cursorEffortNavigation,
  cursorTuiReady,
  cursorPaneObservation,
  CURSOR_INTERRUPT_KEY,
  cursorPromptHooksRunning,
  cursorUsageLimit,
  CURSOR_SUBMIT_SEQUENCE,
  cursorModelArgument,
  validateCursorModelEffort,
} from "./harnesses/cursor.js";
import { interimFromNow, interimFromToken, readInterimWords, recordInterimBoundary } from "./interim-words.js";
import type { InterimFrom, InterimWordsResult } from "./interim-words.js";
import { codexSeatAwaitingRollout, codexSeatTurn, grokSteerAcceptance, observeSteerDone, readSteerEntry, recordSteer } from "./steer-follow.js";
import type { SeatTurn } from "./steer-follow.js";
import { powershellLiteral } from "./powershell-quote.js";
import { resolveAgentBin, runAgentControlCommand, resolveThroughlineBin, runThroughlineHandoffContext, isUsableExecutableFile, isWindowsNativeExecutable, isUsableAgentExecutableFile, agentBinForPaneShell, resolveWinPaneShell, windowsAgentArgv, windowsAgentLaunchLine, windowsLaunchIndirection } from "./agent-resolver.js";
export { AitermError } from "./errors.js";
export { tmuxSpawnEnv } from "./tmux-runtime.js";
import { setMigrationProbes } from "./state-migration.js";
export { agentHarness } from "./agent-shared.js";


// 完了検出
export const DEFAULT_TIMEOUT = 10.0;
const POLL = 0.25;
const STABLE_POLLS = 2; // 連続でログサイズ不変ならば静止とみなす回数
const SHELLS = new Set(["bash", "sh", "zsh", "fish", "dash"]);
// mark の sentinel は POSIX シェル構文（; と "$?"）に依存する。これらの非 POSIX 対話シェルが
// 前面のときは "$?" が正しく展開されず sentinel が壊れるので mark を拒否する（B8）。ssh/docker で
// リモート POSIX シェルに入っている場合は前面が "ssh"/"docker" 等で本集合に含まれず＝許可される。
const NON_POSIX_MARK_SHELLS = new Set(["fish", "csh", "tcsh"]);

// mark:true が付ける完了 sentinel の検出正規表現。printf の実出力は rc=<数字>、コマンド行の
// エコーは rc=%d(リテラル)。数字アンカーでエコーに免疫化し、部分一致による早期誤完了を防ぐ（B1）。
// send の printf 書式（`rc=%d`）と対で保守すること。
const MARK_DONE_RE = /<<<AITERM_DONE rc=[0-9]+>>>/;
export type { AgentKind, AgentHarness } from "./agent-shared.js";
const AGENT_SUBMIT_DELAY_MS = 250;
const AGENT_METADATA_NEGATIVE_CACHE_TTL_MS = 2_000;
const AGENT_TUI_READY_LINES = 45;
const CLAUDE_APPROVAL_SCREEN_LINES = 80;

// full/range と増分の読取で一度にメモリへ載せる上限（B7）。4 MiBは公式MCP SDK stdio clientの受信上限10 MBより下: 本文はcontentとstructuredContentに2回入る。
const MAX_FULL_BYTES = 4 * 1024 * 1024;
const MAX_RETURNED_JSON_BYTES = 4 * 1024 * 1024;
// 完了待ちは増えた分だけを調べる。前の分は、境目をまたぐ一致のために末尾を残す。
const WAIT_SCAN_CHUNK_BYTES = 1024 * 1024;
const WAIT_SCAN_KEEP_BYTES = 64 * 1024;
// shortcut: a regular expression match longer than this is missed; widen it if a real wait needs more.
const WAIT_SCAN_REGEX_KEEP_BYTES = 1024 * 1024;
setMigrationProbes({ listSessions: () => {
  const listed = tmuxCommand(false, "list-sessions", "-F", "#{session_name}");
  if (listed.code !== 0 && !/no server running|No such file or directory/i.test(listed.stderr)) return listed;
  // An unread server still uses the old root.
  const unread = unreadPsmuxSessions(listed.code === 0 ? listed.stdout.split(/\r?\n/).filter(Boolean) : []);
  return unread.length ? { code: 0, stdout: unread.join("\n"), stderr: "" } : listed;
}, identities: readProcessIdentities });
const MAX_SEND_BYTES = 64 * 1024;
// PTY入力queueはOSを問わず、tmuxが長文を1回で流すと後半を落とすことがある。
// UTF-8境界を守って小さいtmux client roundtripに分け、各回にserver event loopがPTYへdrainできる境界を作る。
const PTY_PASTE_CHUNK_BYTES = 256;
const PTY_PASTE_CHUNK_PAUSE_MS = 10;
// 同期処理の中の短い間（paste chunkの間、server片付け中の一覧の読み直し）。eventループを進めずに待つ。
const SYNC_PAUSE_BUFFER = new Int32Array(new SharedArrayBuffer(4));
function pauseSync(ms: number): void { Atomics.wait(SYNC_PAUSE_BUFFER, 0, 0, ms); }
// A Claude seat saves its cwd as a realpath, so a caller's path through a symlink (macOS /tmp, a cloud-synced folder) is the same project.
function sameProjectFolder(given: string, saved: string): boolean {
  if (path.resolve(given) === saved) return true;
  try { return fs.realpathSync(given) === fs.realpathSync(saved); } catch { return false; }
}
const SESSION_SEND_LOCK_WAIT_MS = isWin ? 130_000 : 10_000;
const SESSION_SEND_LOCK_POLL_MS = 25;
// 同じagent sessionへの送信が重なった時に、前の1通を待つ上限（ADR 0088）。
// 起動から最初の描画を待つ上限と、貼り付けの上限の和。前の1通が正常に進んでいる間は待ち切れる長さにする。
const AGENT_SEND_LOCK_WAIT_MS = AGENT_TUI_FIRST_DRAW_TIMEOUT_MS + SESSION_SEND_LOCK_WAIT_MS;

const PASTE_MARKERS_RE = /\x1b\[20[01]~/g;

// よく使う制御キーの別名（tmux のキー名へ）
const KEYMAP: Record<string, string> = {
  "ctrl-c": "C-c", "c-c": "C-c", "ctrl-d": "C-d", "c-d": "C-d",
  "ctrl-z": "C-z", "c-z": "C-z", "ctrl-l": "C-l", "ctrl-r": "C-r",
  enter: "Enter", tab: "Tab", esc: "Escape", escape: "Escape",
  up: "Up", down: "Down", left: "Left", right: "Right",
  space: "Space", bspace: "BSpace", backspace: "BSpace",
};


function tmux(...args: string[]): { code: number; stdout: string; stderr: string } {
  return tmuxCommand(true, ...args);
}
function tmuxCleanup(...args: string[]): { code: number; stdout: string; stderr: string } {
  return tmuxCommand(false, ...args);
}

function sessionExists(name: string): boolean {
  // psmux: false only when absence is proven, so an unread seat can still be closed and its name is not reused.
  if (hasPsmuxRegistry()) return nativeSessionPresence(name) !== false;
  return tmux("has-session", "-t", name).code === 0;
}

function paneCurrentCommand(name: string): string {
  const r = tmux("display-message", "-p", "-t", name, "#{pane_current_command}");
  if (r.code !== 0) return "";
  return normalizePaneCommand(r.stdout.trim());
}

// ---- pane 入力の到達性（agent が tty の前面か・tty が raw か）----
// 打鍵が届く先は pane tty の前面プロセスグループだけであり、TUI は raw termios で読む。
// Codex 0.153 はツール実行のあと、①前面を子 shell（bash）へ返したまま agent が背面（STAT S）で
// 動き続ける、②前面へ戻っても termios を子 shell の cooked（icanon/echo）のまま残す、の2形を出す
// （実測 2026-09-04: Codex 席3つが順に該当。貼付本文が bash に落ちて `^[[200~` が生で残り、
// 打鍵が行バッファに溜まって `^L` が echo された）。どちらも PTY の状態であり aiterm が所有する。
// 停止（T）だけでなく背面で動く（S）agent も `fg` で前面へ戻せる。判定は OS が直接教える
// `ps -t <tty>` の STAT `+`／`T` と `stty -f <tty> -a` だけを使い、画面の文字列で推測しない。
const PANE_TTY_SHELLS = new Set([...SHELLS, "tcsh", "csh", "ksh"]);
const AGENT_FOREGROUND_RECOVERY_TIMEOUT_MS = 3_000;
const AGENT_FOREGROUND_RECOVERY_POLL_MS = 200;

export interface PaneTtyProcessState {
  agentPresent: boolean;
  agentForeground: boolean;
  agentStopped: boolean;
  /** agent 以外の非 shell プロセス（agent が起動したツール等）が前面（+）に居る。触らない合図。 */
  toolForeground: boolean;
  foregroundShell: string | null;
}

// harness の実プロセスを command 行から見分ける。agent が起動した子（bash -lc、ssh、git 等）は agent ではない。
export const AGENT_COMMAND_PATTERNS: Record<AgentKind, RegExp> = {
  antigravity: /(^|[\s/])agy(?:\.exe)?([\s]|$)/,
  opencode: /(^|[\s/])opencode(?:\.exe)?([\s]|$)/,
  codex: /(^|[\s/])codex([\s]|$)/,
  claude: /(^|[\s/])claude([\s]|$)/,
  grok: /(^|[\s/])grok(-[^\s/]+)?([\s]|$)/,
  // The second form is Cursor's own node on Windows (drive letter): a space in the profile path keeps the cmd.exe row from
  // matching. On POSIX it would also take Cursor's worker-server for the CLI.
  cursor: /(^|[\s/])(cursor-agent|agent)([\s]|$)|^[A-Za-z]:\/.*\/cursor-agent\/versions\/[^/\s]+\/node([\s]|$)/,
};

// The shell each harness starts to run a model's command (ADR 0141; fixtures in test/own-exec-processes.test.mjs).
// Hooks, MCP servers and helpers are started another way, so they never match. Matched on the table's command line.
const AGENT_EXEC_SHELLS: Record<AgentKind, (command: string) => boolean> = {
  // Bash tool and run_in_background (bash/zsh; Git Bash on Windows): the command ends by writing its cwd to claude-<hex>-cwd.
  // Hooks are `sh -c <hook>`, Git Bash or pwsh without that file.
  // Windows PowerShell tool (2.1.32x, fox 2026-11-14): cmd /d /s /c "chcp 65001 & pwsh … -Command "$__claudeCodeScript = $env:CLAUDE_CODE_SHELL_LAUNCHER_SCRIPT; …"".
  claude: command => /claude-[0-9a-f]+-cwd\b/.test(command) || command.includes("$__claudeCodeScript = $env:CLAUDE_CODE_SHELL_LAUNCHER_SCRIPT"),
  // exec / unified exec: POSIX [shell, -c|-lc, command]; Windows pwsh -Command starting with its UTF-8 console line.
  // Hooks and MCP servers are spawned with their own argv (Windows hooks: pwsh -NoProfile -Command "& ...").
  codex: command => /^\s*\S+\s+-l?c\s/.test(command)
    || command.includes(" -Command \"try { [Console]::OutputEncoding=[System.Text.Encoding]::UTF8 } catch {}"),
  // POSIX: the fd-5 wrapper. Windows: pwsh -ExecutionPolicy Bypass -Command <command>; hooks carry the $__grokExitCode tail.
  grok: command => command.includes("__grok_user_cmd") || (/ -ExecutionPolicy Bypass -Command /.test(command) && !command.includes("__grokExitCode")),
  // Cursor runs hooks through the same wrapper but passes them stdin (pipeStdin); a model's command gets none:
  // bash/zsh `builtin eval "$1"[ 3<&- 4>&-] < /dev/null`, Windows pwsh `-NonInteractive -File …ps-script-<uuid>.ps1`.
  // shortcut: a command run with the write-to-stdin tool also gets stdin and is not counted; read the script if that matters.
  cursor: command => /builtin eval "\$1"(?: 3<&- 4>&-)? < \/dev\/null/.test(command)
    || /-NonInteractive -File \S*ps-script-[0-9a-f-]+\.ps1/i.test(command),
  // POSIX: no shell marker (`bash -c <cmd>` on Linux, `zsh -c <cmd>` or the bare command on macOS, like its `sh -c` hooks);
  // agy runs each command in its own pty session (session-leader rule in ownExecProcesses).
  // Windows: pwsh -Command starting with its UTF-8 $OutputEncoding line; hooks are cmd /c "pwsh … -EncodedCommand".
  antigravity: command => command.includes(" -Command \"try { $OutputEncoding = [System.Text.UTF8Encoding]::new($false);"),
  // OpenCode's shell tool starts the user's shell with -c (-Command on Windows); MCP servers are spawned with their own argv.
  opencode: command => /^\s*\S+\s+-l?c\s/.test(command),
};
const EXEC_SHELL_NAMES = new Set([...SHELLS, "pwsh", "powershell", "cmd"]);
// Sandboxes a harness puts between itself and its exec shell.
const SANDBOX_WRAPPERS = new Set(["codex-linux-sandbox", "sandbox-exec"]);
// Windows OS console/ConPTY host plumbing spawned by the kernel under console processes (never user work).
const CONSOLE_PLUMBING = new Set(["conhost", "openconsole"]);
// Hosts that exist only to run the model's tools: each child is own work.
const toolHost = (kind: AgentKind, command: string): boolean => kind === "codex"
  && (codexHelperProcess(command) || /^codex-command-runner(?:-[\d.]+)?$/.test(commandExecutable(command)));

function commandExecutable(command: string): string {
  const first = /^(?:"([^"]+)"|(\S+))/.exec(command);
  return path.posix.basename((first?.[1] ?? first?.[2] ?? "").replace(/\\/g, "/")).replace(/\.exe$/i, "").replace(/^-/, "").toLowerCase();
}

/**
 * `ps -t <tty> -o stat=,command=` の出力を分類する（純粋関数）。
 * ログイン shell は command が `-zsh` のように先頭 `-` 付きで出るので剥がして判定する。
 */
export function classifyPaneTtyProcesses(psOutput: string, agentPattern: RegExp = /./): PaneTtyProcessState {
  const state: PaneTtyProcessState = {
    agentPresent: false, agentForeground: false, agentStopped: false, toolForeground: false, foregroundShell: null,
  };
  for (const raw of psOutput.split("\n")) {
    const m = raw.trim().match(/^(\S+)\s+(.*)$/);
    if (!m) continue;
    const stat = m[1];
    const command = m[2];
    const base = ((command.split(/\s+/, 1)[0] ?? "").split("/").pop() ?? "").replace(/^-/, "");
    if (PANE_TTY_SHELLS.has(base)) {
      // session leader（STAT の `s`）が pane の login shell。agent が起動した子 shell（`bash -lc …`）は
      // `s` を持たない。前面の子 shell は「ツール実行中」であり、fg も stty も触らない。
      if (stat.includes("+")) {
        if (stat.includes("s")) state.foregroundShell = base;
        else state.toolForeground = true;
      }
      continue;
    }
    if (!agentPattern.test(command)) {
      if (stat.includes("+")) state.toolForeground = true;
      continue;
    }
    state.agentPresent = true;
    if (stat.includes("+")) state.agentForeground = true;
    if (stat.startsWith("T")) state.agentStopped = true;
  }
  return state;
}

/** `stty -a` の出力が cooked（icanon または echo が有効）かを判定する（純粋関数）。 */
export function termiosIsCooked(sttyOutput: string): boolean {
  const tokens = sttyOutput.split(/[\s;]+/);
  return tokens.includes("icanon") || tokens.includes("echo");
}

/** Read-only ownership proof. A matching screen or another foreground CLI is
 * not evidence that this original process owns the pane input. */
export function paneTtyInputOwnerReady(psOutput: string, expectedPid: number, expectedGroup: number,
  sttyOutput: string, agentPattern: RegExp = AGENT_COMMAND_PATTERNS.codex): boolean {
  if (!Number.isSafeInteger(expectedPid) || expectedPid < 1 || !Number.isSafeInteger(expectedGroup) || expectedGroup < 1) return false;
  const rows: { pid: number; group: number; stat: string; command: string }[] = [];
  for (const line of psOutput.split("\n").filter(value => value.trim())) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/u.exec(line);
    if (!match) return false;
    rows.push({ pid: Number(match[1]), group: Number(match[2]), stat: match[3], command: match[4] });
  }
  const owners = rows.filter(row => row.pid === expectedPid);
  if (owners.length !== 1 || owners[0].group !== expectedGroup || !owners[0].stat.includes("+")
    || /[TtZ]/u.test(owners[0].stat) || rows.some(row => row.stat.includes("+") && row.group !== expectedGroup)) return false;
  const state = classifyPaneTtyProcesses(rows.filter(row => row.group === expectedGroup)
    .map(row => `${row.stat} ${row.command}`).join("\n"), agentPattern);
  const flags = new Set(sttyOutput.split(/[\s;]+/u));
  return state.agentPresent && state.agentForeground && !state.agentStopped
    && flags.has("-icanon") && flags.has("-echo") && !termiosIsCooked(sttyOutput);
}

function paneTtyOf(name: string): string | null {
  const r = tmux("display-message", "-p", "-t", `=${name}:`, "#{pane_tty}");
  if (r.code !== 0) return null;
  const tty = r.stdout.trim();
  return tty.startsWith("/dev/") ? tty : null;
}

/**
 * agent session への打鍵前に、agent が tty の前面で raw で読める状態にする。
 * 戻り値は行った回復（"fg" / "fg_stopped" / "stty_raw"）。何もしなければ空。
 * agent が tty 上に実在しない時は触らない（ready gate が入力受付不能として止める）。
 */
export async function ensureAgentOwnsPaneInput(name: string, kind: AgentKind): Promise<string[]> {
  // Startup resumes after native creation/readiness awaits. A short metadata
  // writer is not a reason to abandon that already created launch. Wait for
  // admission, then run the unchanged source/target/generation checks.
  await withExecutionNativeAdmission(name, () => assertExecutionContext(name));
  if (isWin) return [];
  const tty = paneTtyOf(name);
  if (!tty) return [];
  const ttyId = tty.replace(/^\/dev\//, "");
  const psEnv = { ...process.env, LC_ALL: "C" };
  const observe = async (): Promise<PaneTtyProcessState> =>
    classifyPaneTtyProcesses(
      (await spawnCollect("/bin/ps", ["-t", ttyId, "-o", "stat=,command="], { timeout: 5000, maxBuffer: 1024 * 1024, env: psEnv })).stdout,
      AGENT_COMMAND_PATTERNS[kind],
    );
  const recovery: string[] = [];
  let state = await observe();
  // agent が起動したツール／子 shell が前面なら、その tty 状態はツールの物。fg も stty も触らず ready gate に任せる。
  if (state.toolForeground) return [];
  if (state.agentPresent && !state.agentForeground) {
    const wasStopped = state.agentStopped;
    await withExecutionNativeAdmission(name, () => {
      tmux("send-keys", "-t", name, "C-u");
      tmux("send-keys", "-l", "-t", name, "fg");
      tmux("send-keys", "-t", name, "Enter");
    });
    const deadline = performance.now() + AGENT_FOREGROUND_RECOVERY_TIMEOUT_MS;
    for (;;) {
      await sleep(AGENT_FOREGROUND_RECOVERY_POLL_MS);
      state = await observe();
      if (state.agentForeground) break;
      if (performance.now() >= deadline) {
        throw Object.assign(new AitermError(
          `AGENT_TUI_BACKGROUNDED session=${name} foreground=${state.foregroundShell ?? "不明"}\n` +
            "pane tty 上に agent が実在するが前面プロセスグループでなく、fg でも前面へ戻りません。" +
            "打鍵は shell に落ちるため、文字列は送信していません。pty_read(screen:true) で画面を確認してください。",
          2,
        ), { sendEffect: "not_started" as const });
      }
    }
    recovery.push(wasStopped ? "fg_stopped" : "fg");
  }
  if (state.agentPresent && !state.toolForeground) {
    // 別 tty を指す flag は macOS/BSD が `-f`、Linux（coreutils）が `-F`。OS 差はここ一箇所で吸収する。
    const ttyFlag = process.platform === "linux" ? "-F" : "-f";
    const stty = spawnSync("/bin/stty", [ttyFlag, tty, "-a"], { encoding: "utf8", timeout: 5000, env: psEnv });
    if (stty.status === 0 && termiosIsCooked(stty.stdout ?? "")) {
      // stty is a native mutation outside tmux's command gate. Recheck the
      // captured device and the shared request generation/fence immediately
      // before dispatch; a replaced pane must not inherit the old tty repair.
      const set = await withExecutionNativeAdmission(name, () => {
        beforeExecutionEffect(name, () => {
          if (paneTtyOf(name) !== tty) throw new ExecutionError("EXECUTION_STALE_GENERATION");
        });
        return spawnSync("/bin/stty", [ttyFlag, tty, "raw", "-echo"], { encoding: "utf8", timeout: 5000, env: psEnv });
      });
      if (set.status !== 0) {
        throw Object.assign(new AitermError(
          `AGENT_TTY_COOKED session=${name}\n` +
            `tty が icanon/echo のままで raw へ戻せません: ${(set.stderr ?? "").trim() || `code=${set.status}`}。文字列は送信していません。`,
          2,
        ), { sendEffect: "not_started" as const });
      }
      recovery.push("stty_raw");
    }
  }
  return recovery;
}

function paneCurrentCommandForMark(name: string): string {
  return paneShellForSubmission(name);
}

function splitPtyText(text: string): string[] {
  const chunks: string[] = [];
  let chunk = "";
  let chunkBytes = 0;
  for (const codePoint of text) {
    const bytes = Buffer.byteLength(codePoint, "utf8");
    if (chunk && chunkBytes + bytes > PTY_PASTE_CHUNK_BYTES) {
      chunks.push(chunk);
      chunk = "";
      chunkBytes = 0;
    }
    chunk += codePoint;
    chunkBytes += bytes;
  }
  if (chunk) chunks.push(chunk);
  return chunks;
}

function assertSendTextSize(text: string, context = "Text to send"): void {
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes > MAX_SEND_BYTES) {
    throw new AitermError(`${context} exceeds ${MAX_SEND_BYTES} bytes (${bytes} bytes)`, 2);
  }
}

function existingAgentsDir(): string | null {
  // 既存の agents dir があればその path、無ければ null（作成はしない）。
  // 以前はここで symlink・owner・mode を検査していたが撤去した（オーナー裁定 2026-08-19）。
  // なお「Windows で常に null を返す」形だった頃は close/killAll の agent state 掃除が
  // 常に no-op になり、同名 session の再起動が「agent metadata が複数あります」で
  // 失敗していた（実被弾 2026-08-15）。存在判定だけに絞ることでその轍も踏まない。
  const dir = path.join(runtimeStateBase(), `aiterm-mcp-${currentUid()}`, "agents");
  try {
    return fs.statSync(dir).isDirectory() ? dir : null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error; // a directory that cannot be checked is not an empty one
  }
}

const AGENT_RECORD_RE = /^[A-Za-z0-9_-]{1,64}\.[a-f0-9]{32}\.agent\.json$/;
const savedNames = new WeakMap<Map<string, string[]>, string[]>(); // per listing: an unchanged directory is not matched again
function savedAgentSessionNames(): string[] {
  const dir = existingAgentsDir();
  if (!dir) return [];
  const index = agentFileIndex(dir);
  let names = savedNames.get(index);
  if (!names) savedNames.set(index, names = [...index].flatMap(([name, files]) => files.some(file => AGENT_RECORD_RE.test(file)) ? [name] : []));
  return names;
}

/**
 * A hibernated seat whose agent record is gone: the OS cleaned the state directory selectively and only *.lifecycle.json survived. It can never be
 * resumed, and nothing else tells it from a resume in progress, so every path used to answer AGENT_RESUME_UNCONFIRMED for ever. True only when
 * there is at least one lifecycle record, ALL of them are hibernated on this socket, no agent record and no resume attempt exist, and an
 * active-launch record, if present, is readable. Anything else (stopping, foreign socket, unreadable, a resume attempt) stays protected.
 * Callers must also have seen the native listing as known and without the name.
 */
function isTornHibernatedRecord(name: string): boolean {
  const dir = existingAgentsDir();
  if (!dir) return false;
  try {
    // An empty attempt or active-launch counts as absent; an empty lifecycle stays, as a torn lifecycle record.
    const files = agentFilesOf(dir, name).filter(file => !(/\.(?:resume-attempt|active-launch)\.json$/.test(file) && isEmptyRecordFile(path.join(dir, file))));
    const lifecycles = files.filter(file => file.endsWith(".lifecycle.json"));
    if (!lifecycles.length || files.some(file => file.endsWith(".agent.json") || file.endsWith(".resume-attempt.json"))) return false;
    for (const file of lifecycles) {
      const full = path.join(dir, file), item = fs.lstatSync(full);
      if (!item.isFile() || item.isSymbolicLink() || item.size > 4 * 1024 * 1024) return false;
      const text = fs.readFileSync(full, "utf8");
      if (isEmptyRecord(text)) continue; // no state or socket to check
      const lifecycle = agentLifecycleSchema.parse(JSON.parse(text));
      if (lifecycle.state !== "hibernated" || lifecycle.socket !== SOCK) return false;
    }
    if (files.includes(`${name}.active-launch.json`)) readAgentGeneration(name); // throws when malformed
    return true;
  } catch { return false; }
}
function isEmptyRecordFile(file: string): boolean {
  try { return isEmptyRecord(fs.readFileSync(file, "utf8")); } catch { return false; }
}
/** The native listing is known and has no session of this name (an unknown listing is never absence). */
function nativeKnownAbsent(name: string): boolean {
  const native = observeExecutionNativeSessions(name);
  return native.state === "known" && !native.sessions.some(row => row.session_id === name);
}

/** A live, hibernated or unfinished seat of this computer uses the name: another machine's answer must not take it over. */
export function localSeatHoldsName(name: string): boolean {
  return sessionExists(name) || !!tryLoadAgentMetadata(name) || isTornHibernatedRecord(name);
}

/** Windows: the full PowerShell launch command goes to a private file; only the short reader line is typed (and shown). */
export function windowsLaunchTyped(name: string, launchId: string, full: string): string {
  const file = agentMetadataPath(name, launchId) + ".launch.ps1";
  writeText0600(file, full);
  return windowsLaunchIndirection(file);
}

type ForkSource = { kind: "claude" | "codex"; cwd: string; vendor_session_id: string; claude_home?: string; rollout?: string };
const FORK_SOURCE_DAYS = 30; // Claude's own transcript retention default (cleanupPeriodDays)
function forkSourcePath(dir: string, name: string): string { return path.join(dir, `${name}.fork-source.json`); }

/** ADR 0140: a closed main's last conversation, so a fork never needs the main woken. Never a resume or send authority. */
function saveForkSource(dir: string, name: string): void {
  const meta = tryLoadAgentMetadata(name);
  if (!meta || (meta.kind !== "claude" && meta.kind !== "codex") || !meta.cwd) return;
  let rollout: string | null = null;
  try { rollout = meta.kind === "codex" ? codexRootTranscript(meta) : null; } catch { rollout = null; }
  const vendor = meta.kind === "codex" ? (rollout ? codexRolloutSessionId(meta, rollout) : null) : meta.vendor_session_id;
  if (!vendor) return;
  // A Claude launch that never ran has no conversation: it must not overwrite the copy an earlier close left.
  if (meta.kind === "claude" && (!meta.claude_home
    || !fs.existsSync(path.join(meta.claude_home, "projects", claudeProjectSlug(meta.cwd), `${vendor}.jsonl`)))) return;
  const source: ForkSource = { kind: meta.kind, cwd: meta.cwd, vendor_session_id: vendor,
    ...(meta.kind === "claude" ? { claude_home: meta.claude_home! } : { rollout: rollout! }) };
  writeText0600(forkSourcePath(dir, name), JSON.stringify(source));
  const stale = Date.now() - FORK_SOURCE_DAYS * 86_400_000;
  for (const f of fs.readdirSync(dir)) if (f.endsWith(".fork-source.json")) try {
    if (fs.statSync(path.join(dir, f)).mtimeMs < stale) fs.unlinkSync(path.join(dir, f));
  } catch { /* another close removed it */ }
}

function readForkSource(name: string): ForkSource | null {
  const dir = existingAgentsDir();
  try {
    const v = dir ? JSON.parse(fs.readFileSync(forkSourcePath(dir, name), "utf8")) : null;
    return v && (v.kind === "claude" || v.kind === "codex") && typeof v.cwd === "string" && typeof v.vendor_session_id === "string"
      && (v.kind === "claude" ? typeof v.claude_home === "string" : typeof v.rollout === "string") ? v : null;
  } catch { return null; }
}

function cleanupAgentState(name: string): void {
  assertSessionName(name);
  const codexHome = tryLoadAgentMetadata(name)?.codex_home;
  try { cleanupCodexCallerProfile(name, codexHome); } catch { /* best-effort */ }
  agentMetadataNegativeCache.delete(name);
  const dir = existingAgentsDir();
  if (!dir) return;
  try { saveForkSource(dir, name); } catch { /* best-effort like the cleanup below: a missing copy only refuses a later fork */ }
  const prefix = `${name}.`;
  try {
    // Streams go first: a machine host still ending drops its late state write once its stream is gone.
    const isStream = (f: string) => Number(f.endsWith("-stream.jsonl"));
    for (const f of fs.readdirSync(dir).sort((a, b) => isStream(b) - isStream(a))) {
      if (!f.startsWith(prefix)) continue;
      const p = path.join(dir, f);
      forgetRecord(p);
      if (f.endsWith(".idle-clock.json")) try {
        const clock = readAgentIdleClock({ aiterm_session: name, launch_id: f.slice(prefix.length, -".idle-clock.json".length) });
        if (clock) endAgentIdleClock(clock);
      } catch { /* an unended worker still exits at wake: its token is gone with the record below */ }
      try {
        if (
          f.endsWith(".agent.json") ||
          f.endsWith(".active-launch.json") ||
          f.endsWith(".launch-exited") ||
          f.endsWith(".launch.ps1") ||
          f.endsWith(".events.jsonl") ||
          f.endsWith(".activity.jsonl") ||
          f.endsWith(".resume.json") ||
          f.endsWith(".resume-attempt.json") ||
          f.endsWith(".resume-failure.json") ||
          f.endsWith(".resume-resolution.json") ||
          f.endsWith(".resume-recovery-origin.json") ||
          f.endsWith(".resume-restore.json") ||
          f.endsWith(".resume-native.json") ||
          f.endsWith(".resume-template.json") ||
          f.endsWith(".codex-resume.json") ||
          f.endsWith(".lifecycle.json") ||
          f.endsWith(".idle-check.json") ||
          f.endsWith(".idle-clock.json") ||
          f.endsWith(".wait.lock") ||
          f.endsWith(".claude-settings.json") ||
          isMachineSeatArtifact(f) ||
          f.endsWith(".claude-mcp.json") ||
          f.endsWith(".claude-caller-prompt.md") ||
          f.endsWith(".claude-caller-mcp.json") ||
          f.endsWith(".codex-caller-prompt.md") ||
          f.endsWith(".codex-caller-mcp.json") ||
          f.endsWith(".grok-caller-prompt.md") ||
          f.endsWith(".grok-caller-agent.md") ||
          f.endsWith(".cursor-caller-prompt.md") ||
          f.endsWith(".antigravity-caller-prompt.md") ||
          f.endsWith(".launch-env") ||
          f.endsWith(".claude-result.json") ||
          f.endsWith(".cursor-result.json") ||
          f.endsWith(".antigravity-session.json") ||
          /\.antigravity-result-\d+-\d+\.json$/.test(f) ||
          f.endsWith(".claude-operation.json") ||
          f.endsWith(".claude-approval.json") ||
          f.endsWith(".claude-plan-spec") ||
          f.endsWith(".claude-dispatch") ||
          f.endsWith(".interim.json") ||
          f.endsWith(".steers.jsonl") ||
          f.endsWith(".auth.json") ||
          f.endsWith(".auth-activity.json") ||
          f.endsWith(".configuration-lock.json")
        ) fs.unlinkSync(p);
        else if (f.endsWith(".seat-span.d") || f.endsWith(".codex-home") || f.endsWith(".grok-home") || f.endsWith(".cursor-plugin") || f.endsWith(".antigravity-caller") || f.endsWith(".home") || f.endsWith(".resume-restore.d")) {
          fs.rmSync(p, { recursive: true, force: true });
        }
      } catch {
        /* stale agent state cleanup is best-effort */
      }
    }
  } catch {
    /* stale agent state cleanup is best-effort */
  }
}

function logpath(name: string): string {
  return path.join(SOCKDIR, name + ".log");
}
function offsetpath(name: string): string {
  return path.join(SOCKDIR, name + ".offset");
}
function lastcmdpath(name: string): string {
  return path.join(SOCKDIR, name + ".lastcmd");
}
// mark:trueの送信ID。旧producerの"1"もpending flagとして読み取る。
function markpath(name: string): string {
  return path.join(SOCKDIR, name + ".mark");
}
function sendLockPath(name: string): string {
  assertSessionName(name);
  ensureSockDir();
  return path.join(SOCKDIR, name + ".send.lock");
}
// agent sessionへの送信1本（振り分け〜Enterの確認）を守るlock。貼り付け1回ぶんの`.send.lock`とは別に持つ。
function agentSendLockPath(name: string): string {
  assertSessionName(name);
  ensureSockDir();
  return path.join(SOCKDIR, name + ".agent-send.lock");
}
// 持ち主が終了した`.agent-send.lock`を片付ける役の印。
function agentSendReapPath(name: string): string {
  return agentSendLockPath(name) + ".reap";
}

function readOffset(name: string): number {
  try {
    const n = parseInt(fs.readFileSync(offsetpath(name), "utf8").trim(), 10);
    return Number.isNaN(n) ? 0 : n;
  } catch {
    return 0;
  }
}
function writeOffset(name: string, off: number): void {
  writePaneFile(offsetpath(name), String(off));
}
function writeLastcmd(name: string, cmd: string): void {
  try {
    writePaneFile(lastcmdpath(name), cmd);
  } catch {
    /* noop */
  }
}
function readLastcmd(name: string): string {
  try {
    return fs.readFileSync(lastcmdpath(name), "utf8");
  } catch {
    return "";
  }
}

export function attachHint(name: string): string {
  const cmd = attachCommand(name);
  return (
    `To view or intervene in this session yourself:\n` +
    `  ${cmd}\n` +
    `  (press Ctrl-b d to detach)`
  );
}

// ---------------------------------------------------------------- 出力削減

// ---------------------------------------------------------------- tmux 補助

function autoName(): string {
  const r = tmux("list-sessions", "-F", "#{session_name}");
  const existing = new Set(r.code === 0 ? r.stdout.split(/\s+/).filter(Boolean) : []);
  let i = 1;
  for (const name of savedAgentSessionNames()) existing.add(name);
  while (existing.has(`t${i}`)) i++;
  return `t${i}`;
}

// 衝突リトライ用の乱数名。線形 t{i} は高並行だと全員が同じ「最小の空き番号」を見て衝突し続ける
// （TOCTOU）ため、2回目以降は 1600万通りの nonce 名に切り替えてリトライ上限内で実質確実に確保する。
function nonceName(): string {
  return `t-${randomBytes(3).toString("hex")}`;
}

/** a471: a machine seat has no screen; its observers read the state the host derived from the events, in the one-line form they know. */
function machineSeatObserverScreen(name: string): string | null {
  const meta = tryLoadAgentMetadata(name);
  return machineSeatDriver(meta)?.observerScreen(meta!) ?? null;
}
function captureScreen(name: string, lines: number): string {
  const machine = machineSeatObserverScreen(name);
  if (machine !== null) return machine;
  const args = ["capture-pane", "-p", "-J", "-t", name];
  if (lines) args.push("-S", `-${lines}`);
  const r = tmux(...args);
  return r.code === 0 ? r.stdout : "";
}


/** 完了境界: dead / mark sentinel 一致 / until 一致 / (出力静止 ∧ シェル復帰)=quiescent / (ネスト中＋until/mark無しで出力静止)=nested(未確定・早期返却) / timeout。 */
async function waitCompletion(
  name: string,
  untilStr: string | null,
  untilRegex: boolean,
  timeout: number,
  signal?: AbortSignal,
): Promise<[boolean, string]> {
  // 締切は単調時計で測る。Date.now() は NTP 補正やサスペンドで巻き戻り、長時間待ちで誤判定する（Python は time.monotonic）。
  const deadline = performance.now() + timeout * 1000;
  const start = readOffset(name);
  let lastSize: number | null = null;
  let stable = 0;
  // until は既定でリテラル部分一致（`$ ` や `[sudo]` 等がメタ化して永遠に待つ footgun を避ける・B4）。
  // untilRegex:true のときだけ正規表現として解釈し、不正パターンは明示エラーにする（B13 の until 部分）。
  let until: ((s: string) => boolean) | null = null;
  if (untilStr) {
    if (untilRegex) {
      let re: RegExp;
      try {
        re = new RegExp(untilStr);
      } catch (e) {
        throw new AitermError(`Invalid until regular expression: ${JSON.stringify(untilStr)} (${(e as Error).message})`, 2);
      }
      until = (s) => re.test(s);
    } else {
      until = (s) => s.includes(untilStr);
    }
  }
  // mark:true 送信中なら sentinel 完了検出を有効化する。エコー（rc=%d）でなく実出力（rc=<数字>）だけに
  // 一致する数字アンカー MARK_DONE_RE を使うため、until のようにエコー部分一致で早期誤完了しない（B1）。
  let markId: string | null = null;
  try { markId = fs.readFileSync(markpath(name), "utf8").trim(); } catch { /* no pending mark */ }
  const markActive = markId !== null;
  // shortcut: legacy "1" lacks correlation; retire the fallback after legacy pending commands are gone.
  const markDone = markId === "1" ? MARK_DONE_RE : /^[0-9a-f]{32}$/.test(markId ?? "")
    ? new RegExp(`${MARK_DONE_RE.source} id=${markId}(?:\\r?\\n|$)`) : null;
  const keep = untilRegex && untilStr ? WAIT_SCAN_REGEX_KEEP_BYTES : WAIT_SCAN_KEEP_BYTES + Buffer.byteLength(untilStr ?? "");
  let scanned = start, carry: Buffer = Buffer.alloc(0), cut = false;
  for (;;) {
    signal?.throwIfAborted(); // a cancelled wait moves neither the read offset nor the mark
    let size = 0;
    try {
      size = fs.statSync(logpath(name)).size;
    } catch {
      size = 0;
    }
    while ((until || markActive) && size > scanned) {
      // 前に調べた所から先だけを読む。
      let chunk: Buffer | null = null;
      let fd: number | undefined;
      try {
        fd = fs.openSync(logpath(name), "r");
        const buf = Buffer.alloc(Math.min(size - scanned, WAIT_SCAN_CHUNK_BYTES));
        const n = fs.readSync(fd, buf, 0, buf.length, scanned);
        if (n > 0) chunk = buf.subarray(0, n);
      } catch {
        /* close 等でログが消えた: 次周回の !alive/statSync で決着させる */
      } finally {
        if (fd !== undefined) {
          try {
            fs.closeSync(fd);
          } catch {
            /* noop */
          }
        }
      }
      if (!chunk) break;
      scanned += chunk.length;
      const step = scanWindow(carry, chunk, keep, cut);
      carry = step.carry; cut = step.cut;
      // mark を until より先に判定（sentinel は確証つき完了。until はユーザ指定でエコー誤爆余地あり）。
      if (markActive && markDone?.test(step.text)) {
        await settlePaneLog(logpath(name), POLL);
        signal?.throwIfAborted();
        try {
          if (fs.readFileSync(markpath(name), "utf8").trim() === markId) fs.unlinkSync(markpath(name));
        } catch {
          /* noop */
        }
        return [true, "mark"];
      }
      if (until && until(step.text)) return [true, "until"];
      if (size > scanned) { await sleep(0); signal?.throwIfAborted(); }
    }
    // 出力が伸びている間は生存確認(tmux has-session の spawn)を省く＝伸長は生存の証（B6）。
    // 静止時のみ has-session を叩いて dead を判定する。dead 検出は最大 1 poll 遅れるだけ。
    const growing = lastSize !== null && size > lastSize;
    if (!growing && !sessionExists(name)) {
      await settlePaneLog(logpath(name), POLL);
      return [true, "dead"];
    }
    if (size === lastSize) {
      stable++;
      if (stable >= STABLE_POLLS) {
        const fg = paneCurrentCommand(name);
        // サイズ標本は過去・fg は今、の時間差 race を閉じる: fg 取得（サブプロセス spawn）の間に
        // 出力が伸びていたら「静止」は不成立として周回をやり直す。閉じないと、コマンド完了直後の
        // 出力＋シェル復帰が quiescent に誤帰属され、mark/until が帰属を取り損ねる
        // （macOS CI 実測: sleep 0.6 の mark 送信が via quiescent に化けた・B1 flake の根因）。
        // 次周回の先頭で新増分に対する mark/until 判定が走る。
        if (safeStatSize(logpath(name)) !== size) {
          stable = 0;
        } else if (!until && !markActive && SHELLS.has(fg) && size > start) {
          // A native pipe may stay empty before the submitted input runs.
          await settlePaneLog(logpath(name), POLL);
          return [true, "quiescent"]; // 出力静止 ∧ シェル復帰 ＝ 確証つき完了
        } else if (!until && !markActive && fg !== "" && !SHELLS.has(fg)) {
          // ネスト中（前面が ssh/docker/REPL 等でシェル集合外）は quiescence の「シェル復帰」条件を
          // 原理的に満たせない。until も mark も無ければこれ以上待っても確証は増えない（until/dead/
          // quiescent/mark のいずれも発火し得ない）ので、出力静止時点で「未確定」のまま早期返却する。
          // until/markActive のときは指定した証拠を待つべく早期返却せず、shell builtinや
          // 非シェル前面（sleep 等）でも待ち続ける。
          // fg==="" は前面コマンド取得失敗＝ネスト断定不可なので早期返却せず従来どおり timeout まで待つ。
          await settlePaneLog(logpath(name), POLL);
          return [false, "nested"];
        }
      }
    } else {
      stable = 0;
    }
    lastSize = size;
    if (performance.now() >= deadline) return [false, "timeout"];
    await sleep(POLL * 1000);
  }
}

// 完了ステータス → is_complete 表記。確証のある層のみ True（mark/until/dead/quiescent）。
// timeout と nested（ネスト中・出力静止だが確証なし）は False。nested は until/mark を促す注記を添える。
function completionSuffix(status: string): string {
  const complete =
    status === "mark" || status === "until" || status === "dead" || status === "quiescent";
  let s = ` [is_complete=${complete ? "True" : "False"} via ${status}]`;
  if (status === "nested")
    s +=
      " While nested (the foreground is ssh/docker/REPL etc.), quiet output alone cannot confirm completion. " +
      "Specify completion with until (a regular expression such as the remote prompt) or mark:true.";
  return s;
}

function rtkRewrite(text: string): string {
  if (text.trim().includes("\n")) return text;
  // timeout 無しだと rtk がハングしたとき send() ごと凍結する。Python は timeout=5。不在は素通し。
  const r = spawnSync(helperExecutable("rtk.exe"), ["rewrite", text], { encoding: "utf8", timeout: 5000, maxBuffer: 1024 * 1024 });
  if (r.error) return text; // rtk 不在（ENOENT）・タイムアウト（ETIMEDOUT）等は元テキストへ素通し
  if ((r.status === 0 || r.status === 3) && (r.stdout ?? "").trim()) return (r.stdout ?? "").replace(/\n+$/, "");
  return text;
}

// ---------------------------------------------------------------- 操作（return で返す / 失敗は AitermError）

// Windows native pane の既定 shell 解決。裸の "bash" は PATH 上で System32 の
// WSL launcher (bash.exe) に解決されてしまうため、Git for Windows の bash.exe を
// 明示解決する（WSL 非依存の裁定に従う）。AITERM_BASH で上書き可。

function assertNoDormantSession(name: string | null | undefined): void {
  if (!name) return;
  assertSessionName(name);
  const saved = tryLoadAgentMetadata(name);
  if (saved && (readAgentLifecycle(saved) || agentDormantState(saved)))
    throw new AitermError("AGENT_RESUME_REQUIRED: Resume a saved conversation seat with agent_launch or pty_send.", 2);
}

export function openSession(name?: string | null, shell = "bash", envVars: string[] = []): [string, string] {
  assertExecutionContext(name);
  assertNoDormantSession(name);
  return openSessionInternal(name, shell, envVars, false);
}

function openSessionInternal(name: string | null | undefined, shell: string, envVars: string[], preserveAgentState: boolean): [string, string] {
  assertExecutionContext(name);
  shell = resolveWinPaneShell(shell);
  return withNativeSessionSetupRollback(shell, () => {
  for (const key of envVars) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new AitermError("Invalid environment variable name in env_vars", 2);
  }
  try {
    ensureSockDir();
  } catch (error) {
    ownTelemetryFailure("AITERM.PERSISTENCE_WRITE_FAILED", error);
  }
  // macOS標準bashの移行bannerを抑止する。環境変数の注入方法はterminal runtimeが所有する。
  const banner =
    process.platform === "darwin" && path.basename(shell) === "bash"
      ? ["BASH_SILENCE_DEPRECATION_WARNING=1"]
      : [];
  // 並行性対策: 複数エージェントが同時に名前なし open すると autoName が同じ t{i} を返し得る（TOCTOU）。
  // 自動採番は初回のみ読みやすい t{i}、衝突したら乱数 nonce 名でリトライする（線形リトライは高並行で
  // 全員が同じ空き番号に殺到してスケールしない）。明示名は既存ならエラー（呼び手責任＝意図的共有と区別）。
  const explicit = !!name;
  let nm = name || autoName();
  assertSessionName(nm);
  for (let attempt = 0; ; attempt++) {
    if (attempt >= 20) throw new AitermError("openSession: reached the retry limit for automatic numbering (tmux new-session may keep failing for a reason other than a duplicate name)", 2);
    if (sessionExists(nm)) {
      if (explicit) throw new AitermError(`SESSION_EXISTS: session '${nm}' already exists (check with list)`, 2);
    } else {
      const environment = [...banner, ...envVars.filter(key => key !== "AITERM_SESSION_ID" && launchEnvValue(key) !== undefined)
        .map(key => `${key}=${launchEnvValue(key)}`), `AITERM_SESSION_ID=${nm}`];
      const launch = sessionEnvironmentLaunch(shell, environment);
      const r = tmuxNewSession(true, nm, launch, environment.map(entry => entry.slice(0, entry.indexOf("="))));
      if (r.code === 0) {
        if (launch.register_after_start) for (const entry of environment) {
          const at = entry.indexOf("=");
          const registered = tmux("set-environment", "-t", nm, entry.slice(0, at), entry.slice(at + 1));
          if (registered.code !== 0) {
            if (!hasNativeSessionSetupRollback()) tmux("kill-session", "-t", nm);
            throw new AitermError("Cannot register session environment variables", 2);
          }
        }
        break;
      }
      // 自動採番かつ「重複名」由来の失敗（他エージェントが同名を先に取った）なら次名でリトライ。
      const dup = /duplicate|already exists/i.test(r.stderr);
      if (explicit || !dup) throw new AitermError("tmux new-session failed: " + r.stderr.trim(), 2);
    }
    nm = nonceName();
    assertSessionName(nm);
  }
  // 新規セッションの .log は必ず truncate する。"a"（追記）だと外部 kill / killAll / クラッシュで
  // 同名 session だけ消えて .log が残った場合、offset=0 と相まって旧出力を新規として返す（B5）。
  // break は new-session 成功後にのみ到達＝作りたての空 session ゆえ切り詰めは安全。lastcmd/mark 残骸も掃除。
  try {
    writePaneFile(logpath(nm), "");
  } catch (error) {
    ownTelemetryFailure("AITERM.PERSISTENCE_WRITE_FAILED", error);
  }
  for (const p of [lastcmdpath(nm), markpath(nm)]) {
    try {
      fs.unlinkSync(p);
    } catch {
      /* noop */
    }
  }
  if (!preserveAgentState) cleanupAgentState(nm);
  // pipe-pane の引数は tmux 内部の /bin/sh -c で再解釈される（argv ではない）。パスは単一引用符で包み、
  // パス自身の ' は '\'' イディオムでエスケープする（名前は検証済みだが、Windows ユーザー名 O'Brien 等が
  // 一時パスに ' を持ち込み redirect を壊すのを防ぐ。空白対策も兼ねる）。
  // Windows の psmux は `cat > <path>` を in-process の直接ファイルsinkとして処理する
  // （psmux e3e4b71 以降）。パスは Windows 形のまま渡す。
  const pipeTarget = logpath(nm);
  const quoted = `'${pipeTarget.replace(/'/g, "'\\''")}'`;
  const pr = tmux("pipe-pane", "-t", nm, "-o", `cat >> ${quoted}`);
  if (pr.code !== 0) {
    // 配管に失敗した session は pty_read が永遠に空を返す＝成功を装わない。作った session を片付けて明示エラー。
    if (!hasNativeSessionSetupRollback()) {
      try { tmuxCleanup("kill-session", "-t", nm); } catch { /* cleanup failure is not a second observation */ }
      try {
        fs.unlinkSync(logpath(nm)); // B14: 直前に作った空 .log も残さない
      } catch {
        /* noop */
      }
    }
    ownTelemetryFailure(
      "AITERM.PERSISTENCE_WRITE_FAILED",
      new AitermError("tmux pipe-pane failed (discarding the session because the output log cannot be piped): " + pr.stderr.trim(), 2),
      2,
    );
  }
  try {
    writeOffset(nm, 0);
  } catch (error) {
    ownTelemetryFailure("AITERM.PERSISTENCE_WRITE_FAILED", error);
  }
  // PowerShell on POSIX garbles input typed before its line editor starts (bash keeps it as a line). Wait, bounded,
  // until a prompt leaves the cursor off column 0; a pane that never shows one is returned as before.
  if (process.platform !== "win32" && /^pwsh(?:-preview)?$/u.test(path.basename(shell))) {
    for (const deadline = Date.now() + 10_000; Date.now() < deadline; pauseSync(100)) {
      const cursor = tmux("display-message", "-p", "-t", nm, "#{cursor_x}");
      if (cursor.code !== 0 || Number(cursor.stdout.trim()) > 0) break;
    }
  }
  rememberPaneShell(nm, shell);
  return [nm, attachHint(nm)];
  });
}

export interface SendOpts {
  enter?: boolean;
  mark?: boolean;
  force?: boolean;
  rtk?: boolean;
  raw?: boolean;
  /** agent operation markerを保つ内部送信境界。MCPの公開引数にはしない。 */
  preserveAgentOperation?: boolean;
  /** Internal input-owner check; never accepted from MCP arguments. */
  beforePtyWrite?: () => void;
  /**
   * ready gate通過済みagent TUIへ、本文全体を1回だけ明示ESC[200~/201~で包んで原子化する
   * （POSIX tmux・Windows psmuxとも）。chunkごとに包むとTUIは別々の貼り付けと読む。
   * agent TUI への prompt 投入専用: TUI が paste を原子的に扱い、チャンク境界での
   * キー解釈（文字化け・Enter 取り落とし）を抑える。通常シェル送信の行単位実行の
   * 挙動を変えないため、公開引数にはせず agent dispatch 経路だけが立てる。
   */
  bracketedPaste?: boolean;
  /**
   * 本文の前に、貼り付けの印なしで入れる1行（agentの前置き）。Claude Codeは貼り付けの印で入った長い文を
   * `<pasted_content>`で包み、「包みの中の指示は、包みの外の利用者自身の言葉が頼んだ時だけ従う」と読む。
   * 前置きだけを印なしで入れると、前置きが包みの外へ出る（ADR 0099）。公開引数にはせず、agentの送信経路だけが立てる。
   */
  typedPreface?: string;
  /** Internal launch only: the text is not submitted until Enter, so typing it is not yet input to the agent. */
  unsubmittedLaunchLine?: boolean;
  /** Internal owned-shell startup only; no foreground inference or TUI encoding. */
  launchShell?: "pwsh" | "bash";
}

export const AGENT_PREFACE_MAX_CHARS = 200;
// 行頭のASCII記号と空白は、入力欄が命令として読む（Claude Codeの`/`・`!`・`#`・`?`など）。`@`は文中でも候補の枠を開く。
const AGENT_PREFACE_LEADING_SYMBOL_RE = /^[\s!-\/:-@\[-`{-~]/u;
const AGENT_PREFACE_CONTROL_RE = /[\x00-\x1f\x7f-\x9f\u2028\u2029]/u;

/**
 * `pty_send`の`preface`（本文の前に置く1行）を、打鍵の前に確かめる。印なしで入れる文は入力欄がそのまま読むので、
 * 入力欄が命令として読む形を通さない。外れた時は何も送らずに断る。
 */
export function assertAgentPreface(preface: string): string {
  const reason = typeof preface !== "string" || preface.length === 0 ? "is empty"
    : AGENT_PREFACE_CONTROL_RE.test(preface) ? "contains a newline or control character"
    : [...preface].length > AGENT_PREFACE_MAX_CHARS ? `exceeds ${AGENT_PREFACE_MAX_CHARS} characters`
    : AGENT_PREFACE_LEADING_SYMBOL_RE.test(preface) ? "starts with a symbol or whitespace"
    : /\s$/u.test(preface) ? "ends with whitespace"
    : preface.includes("@") ? "contains @"
    : null;
  if (reason) {
    throw new AitermError(
      `AGENT_PREFACE_INVALID: preface ${reason}. Make it a single line of at most ${AGENT_PREFACE_MAX_CHARS} characters with no control characters, ` +
        "that does not start with a symbol or whitespace and does not contain @. The text was not sent.",
      2,
    );
  }
  return preface;
}

// Claude Codeが、貼り付けの印で入った文を`<pasted_content>`で包む境目。2.1.296の実物の席で測った:
// 改行が3つ以上（4行以上）か、800字を超える文は包む。3行まで・800字以内は包まない。
const CLAUDE_PASTE_WRAP_NEWLINES = 3;
const CLAUDE_PASTE_WRAP_CHARS = 800;

/** Claude Codeが、この文を貼り付けとして包むか。境目ちょうど（800字）は包む側に倒す（前置きが余分に付くだけで済む）。 */
export function claudeWrapsPaste(text: string): boolean {
  return text.length >= CLAUDE_PASTE_WRAP_CHARS || (text.match(/\n/gu)?.length ?? 0) >= CLAUDE_PASTE_WRAP_NEWLINES;
}

export { AGENT_DEFAULT_PREFACE };

/**
 * 前置きつきの送信文を、harnessごとの形へ分ける。Claude Codeは前置きを印なしで入れ、空行と本文を貼る。
 * Codex・Grok・Cursorは貼り付けを包まないので、前置き・空行・本文を1つにつないで貼る（渡る文は前置きなしの時と同じ並び）。
 * `preface`が無い時、Claude Codeが包む長さの文には、Aitermの既定の1行を前置きにする（`defaultForWrapped`がtrueの時だけ）。
 */
function splitAgentPreface(
  kind: AgentKind, preface: string | null | undefined, text: string, o: { defaultForWrapped?: boolean } = {},
): { typedPreface?: string; body: string } {
  if (preface == null) {
    if (o.defaultForWrapped && kind === "claude" && claudeWrapsPaste(text)) {
      return { typedPreface: AGENT_DEFAULT_PREFACE, body: `\n\n${text}` };
    }
    return { body: text };
  }
  assertAgentPreface(preface);
  return kind === "claude" ? { typedPreface: preface, body: `\n\n${text}` } : { body: `${preface}\n\n${text}` };
}

function prepareSendText(text: string, o: Pick<SendOpts, "raw">): string {
  if (!o.raw) text = stripAnsi(text.replace(PASTE_MARKERS_RE, "")).replace(CTRL_RE, "");
  assertSendTextSize(text);
  return text;
}

export function send(name: string, text: string, o: SendOpts = {}): string {
  assertExecutionContext(name);
  assertSessionName(name);
  const enter = o.enter ?? true;
  if (!sessionExists(name)) throw new AitermError(`session '${name}' does not exist (open it first)`, 2);
  assertInitialPromptNotPendingForSend(name, !!o.force);
  text = prepareSendText(text, o);
  let fg = "";
  if (o.mark) {
    // mark の sentinel は POSIX シェル構文。前面が fish/csh/tcsh 等の非 POSIX 対話シェルだと "$?" が
    // 壊れて sentinel が成立しない。黙って壊れた完了検出を作らず、明示エラーで until を促す（B8）。
    fg = paneCurrentCommandForMark(name);
    if (NON_POSIX_MARK_SHELLS.has(fg)) {
      throw new AitermError(
        `mark requires a POSIX shell (bash/sh/zsh/dash). The foreground is ${fg}, so the sentinel's "$?" ` +
          `will not expand correctly. Specify the completion pattern with until.`,
        2,
      );
    }
  }
  const releaseSendLock = isAgentSession(name) ? () => {} : acquireSessionSendFileLock(name);
  try {
    // managed Claudeの通常送信は、lastcmd/mark/PTYのどれにも触れる前に拒否する。
    // 拒否した呼び出しが古いmarkを消したり偽のmarkを残すと、後続readが存在しない
    // sentinelを待つため、公開上の拒否は副作用ゼロでなければならない。
    if (!o.preserveAgentOperation && managedClaudeOperation(name) !== undefined) {
      throw new AitermError(
        "A normal send to an aiterm-correlated Claude agent session is refused because it would lose the turn boundary. " +
          "Use pty_send (without force = automatic dispatch), or to switch to normal interaction, close the session and start it manually again from pty_open.",
        2,
      );
    }
    return withAgentNativeOperation(name, true, () => {
      o.beforePtyWrite?.();
      writeLastcmd(name, o.launchShell ? atomicShellMultiline(text, o.launchShell) : text);
      if (o.rtk) text = rtkRewrite(text);
      const markId = o.mark ? randomBytes(16).toString("hex") : null;
      if (markId !== null) text = appendMarkSentinel(text, fg, markId);
      assertSendTextSize(text, o.rtk || o.mark ? "Converted text to send" : "Text to send");
      const reportedText = text;
      // Agent composer paste is literal text even if native foreground metadata
      // still reports the startup shell. Keep sanitization, but never encode TUI
      // text as an executable shell command.
      // Original text is validated above. OS queries, stale foreground handling
      // and shell encoding belong to the runtime; common send supplies intent.
      text = adaptShellSubmission(name, text, {
        raw: o.raw, literalPaste: o.bracketedPaste, launchShell: o.launchShell, shell: fg,
    });
    if (o.mark) {
      try {
        writePaneFile(markpath(name), markId!);
      } catch {
        throw new AitermError("Cannot save the send ID for the completion mark. The text was not sent.", 2);
      }
    } else {
      // 非 mark 送信は、未消化の古い mark 完了待ちを無効化する（前コマンドの sentinel を待ち続けない）。
      try {
        fs.unlinkSync(markpath(name));
      } catch {
        /* noop */
      }
    }
    // POSIX tmuxはUTF-8安全な256byte pasteへ分割する。Windows psmuxは認証済み
    // server commandでpayload全体を単一SendBytesへ変換し、別processとの交差を構造的に防ぐ。
    const writePty = (payload: string, bracketedPaste: boolean, what: string): void => {
      if (isWin) {
        o.beforePtyWrite?.();
        const sent = sendPsmuxPayload(true, name, payload, bracketedPaste);
        if (sent.code !== 0) {
          throw new AitermError(
            `Failed to send to the psmux PTY${what}: ${sent.stderr.trim() || `code=${sent.code}`}.`,
            2,
          );
        }
        return;
      }
      // tmuxの`paste-buffer -p`はchunkごとに包むため使わない。Claude Codeは貼り付け1回ごとに
      // 画像pathを探すので、chunk境界でpathが切れて画像を落とし、行もずれた（2026-10-01、
      // 画像4枚付きの約500byte）。全体を1回だけ包み、中身はchunkのまま流す。
      const chunks = splitPtyText(bracketedPaste ? `\x1b[200~${payload}\x1b[201~` : payload);
      const pasteSupportsNoSanitize = pasteBufferSupportsNoSanitizeFlag();
      const bufferBase = `aiterm-${process.pid}-${randomBytes(8).toString("hex")}`;
      for (let i = 0; i < chunks.length; i += 1) {
        const bufferName = `${bufferBase}-${i}`;
        const partial =
          i > 0
            ? " Earlier chunks are already in the PTY and Enter was not sent. Check and clear the input before resending."
            : "";
        const loaded = loadPtyBufferChunk(true, bufferName, chunks[i]);
        if (loaded.code !== 0) {
          tmuxCleanup("delete-buffer", "-b", bufferName);
          throw new AitermError(
            `Failed to prepare the send to the tmux buffer${what}` +
              ` (chunk ${i + 1}/${chunks.length}): ${loaded.stderr.trim() || `code=${loaded.code}`}.${partial}`,
            2,
          );
        }
        const pasteArgs = pasteBufferBaseArgs();
        if (pasteSupportsNoSanitize) pasteArgs.push("-S");
        pasteArgs.push("-b", bufferName, "-t", name);
        try { o.beforePtyWrite?.(); }
        catch (error) { tmuxCleanup("delete-buffer", "-b", bufferName); throw error; }
        const pasted = tmux(...pasteArgs);
        if (pasted.code !== 0) {
          tmuxCleanup("delete-buffer", "-b", bufferName);
          throw new AitermError(
            `Failed to send the tmux buffer to the PTY${what}` +
              ` (chunk ${i + 1}/${chunks.length}): ${pasted.stderr.trim() || `code=${pasted.code}`}.${partial}`,
            2,
          );
        }
        if (i + 1 < chunks.length) {
          pauseSync(PTY_PASTE_CHUNK_PAUSE_MS);
        }
      }
    };
    if (o.typedPreface !== undefined) {
      // 前置きは貼り付けの印なしで入れる。本文は続けて貼る。前置きだけが入って本文が失敗した時は、入力欄に前置きが残る。
      writePty(o.typedPreface, false, " (preamble)");
      pauseSync(PTY_PASTE_CHUNK_PAUSE_MS);
      try {
        writePty(text, !!o.bracketedPaste, "");
      } catch (error) {
        if (error instanceof AitermError) {
          throw new AitermError(`${error.message} The preamble is already in the PTY and Enter was not sent. Check and clear the input before resending.`, error.code);
        }
        throw error;
      }
    } else if (o.unsubmittedLaunchLine && !o.bracketedPaste && !/[\x00-\x1f\x7f]/.test(text)) {
      withUnsubmittedInput(() => writePty(text, false, ""));
    } else writePty(text, !!o.bracketedPaste, "");
    if (enter) {
      o.beforePtyWrite?.();
      const entered = tmux("send-keys", "-t", name, "Enter");
      if (entered.code !== 0) {
        throw new AitermError(
          `The text is already in the PTY, but Enter could not be sent to tmux: ` +
            `${entered.stderr.trim() || `code=${entered.code}`}. Check and clear the input before resending`,
          2,
        );
      }
    }
    // コードポイント数で数える（JS の .length は UTF-16 単位で絵文字等がズレる。Python は len()=コードポイント）。
    return `sent ${[...reportedText].length} chars to ${name}` + (enter ? " (+Enter)" : "");
    });
  } finally {
    releaseSendLock();
  }
}

export interface PtyKeyResult {
  schema: "aiterm.pty-key-result.v1"; session_id: string; key: string;
  outcome: "accepted"; interruption: "unconfirmed"; session_preserved: "unconfirmed";
}
export function sendKey(name: string, key: string, o: { preserveAgentOperation?: boolean } = {}): string {
  const result = sendKeyResult(name, key, o);
  return `sent key ${result.key} to ${result.session_id}`;
}
/** Native transport acknowledgement only. This does not observe a turn stop,
 * a launch/conversation identity, or permission to retry a failed delivery.
 */
/** a471: the stop button of a machine seat is the interrupt control request (no key, no signal: the same on every OS). */
function interruptMachineSeat(name: string): void {
  const meta = loadAgentMetadata(name);
  machineSeatDriver(meta)?.interrupt(meta);
}
function isMachineSeatByName(name: string): boolean {
  return isMachineSeat(tryLoadAgentMetadata(name));
}
export function sendKeyResult(name: string, key: string, o: { preserveAgentOperation?: boolean } = {}): PtyKeyResult {
  assertExecutionContext(name);
  assertSessionName(name);
  const k = KEYMAP[key.toLowerCase()] ?? key;
  // Protects a pending operation: another key (Enter, history, a menu choice) could submit other input whose Stop the hook would
  // file under that operation. Exits on its own at the turn's Stop, its API-error/limit record, or its interrupt record; close too.
  if (!o.preserveAgentOperation && k !== "C-c" && isAgentSession(name) && managedClaudeOperation(name)) {
    throw new AitermError(
      "Until the turn of an aiterm-correlated Claude agent session ends, pty_key can send only C-c, which does not break turn correlation. " +
        "Use pty_send (automatic dispatch) for other interaction and pty_close to terminate.",
      2,
    );
  }
  return withAgentNativeOperation(name, true, () => sendKeyResultInNative(name, key, o));
}
function sendKeyResultInNative(name: string, key: string, o: { preserveAgentOperation?: boolean }): PtyKeyResult {
  assertExecutionContext(name);
  assertSessionName(name);
  if (!sessionExists(name)) throw new AitermError(`session '${name}' does not exist`, 2);
  const k = KEYMAP[key.toLowerCase()] ?? key;
  const receipt = (): PtyKeyResult => ({ schema: "aiterm.pty-key-result.v1", session_id: name, key: k,
    outcome: "accepted", interruption: "unconfirmed", session_preserved: "unconfirmed" });
  const meta = tryLoadAgentMetadata(name);
  if (isMachineSeat(meta)) {
    // a471: a machine seat takes data, not keys: C-c / Escape stop the turn; everything else goes through stream_send.
    if (k !== "C-c" && k !== "Escape") throw new AitermError("STREAM_KEY_UNSUPPORTED: a machine seat takes data (stream_send), not keys; only C-c and Escape (interrupt) are accepted", 2);
    interruptMachineSeat(name);
    return receipt();
  }
  if (meta?.kind === "cursor" && k === "Enter") {
    send(name, CURSOR_SUBMIT_SEQUENCE, {
      enter: false,
      force: true,
      raw: true,
      preserveAgentOperation: o.preserveAgentOperation,
    });
    return receipt();
  }
  const result = tmux("send-keys", "-t", name, k);
  if (result.code !== 0) throw new AitermError("Cannot confirm that the control key was sent. It was not automatically resent, and no switch to close was made.", 2);
  return receipt();
}

// Interrupt needs the recorded harness/name/launch, not auth readiness or
// transcript/operation proof. An expired login must not block the cancel key.
function readInterruptionTarget(name: string): { kind: AgentKind; launch_id: string } | null {
  try {
    const files = agentFilesOf(agentsDir(), name).filter(file => file.endsWith(".agent.json"));
    if (files.length === 0) return null;
    const meta = JSON.parse(fs.readFileSync(path.join(agentsDir(), selectAgentMetadataFile(name, files)), "utf8"));
    return meta.aiterm_session === name && ["codex", "claude", "cursor", "grok", "antigravity", "opencode"].includes(meta.kind)
      && typeof meta.launch_id === "string" && LAUNCH_ID_RE.test(meta.launch_id) ? { kind: meta.kind, launch_id: meta.launch_id } : null;
  } catch { return null; }
}
/** Immediate stop-button operation. No run/actor/claim journal or completion
 * proof is required to send the harness's normal cancel key. The native session ID prevents a same-name
 * replacement from receiving the key. This never closes or clears a session. */
export function interruptSessionNow(name: string, expectedLaunchId?: string): PtyKeyResult | { session_id: string; outcome: "idle" } {
  assertSessionName(name);
  if (seatNotRunning(name, expectedLaunchId)) return { session_id: name, outcome: "idle" };
  // The stop button must remain immediate, including during a normal send.
  return withAgentNativeOperation(name, false, () => interruptSessionNowInNative(name, expectedLaunchId));
}
/** The one "not running" test of the stop key and the goal pause: confirmed hibernation, or a readable native list with no
 * session of that name. It runs before the native-target checks, which refuse a saved seat whose terminal is gone. */
function seatNotRunning(name: string, expectedLaunchId?: string): boolean {
  const meta = tryLoadAgentMetadata(name);
  const state = meta && agentDormantState(meta);
  if (meta && state === "hibernated") {
    const observed = observeSession(name);
    if (observed.state === "hibernated") {
      if (observed.launch_id !== meta.launch_id || expectedLaunchId && expectedLaunchId !== meta.launch_id)
        throw new ExecutionError("EXECUTION_STALE_GENERATION");
      return true;
    }
  }
  // A resume in progress may be about to create the session.
  return state !== "resuming" && state !== "unknown" && nativeKnownAbsent(name);
}
function interruptSessionNowInNative(name: string, expectedLaunchId?: string): PtyKeyResult | { session_id: string; outcome: "idle" } {
  assertSessionName(name);
  const listing = observeExecutionNativeSessions(name);
  if (listing.state !== "known") throw new ExecutionError("EXECUTION_UNCONFIRMED");
  const native = listing.sessions.find(session => session.session_id === name);
  if (!native) return { session_id: name, outcome: "idle" };
  const meta = readInterruptionTarget(name);
  if (!meta || !["codex", "claude", "cursor", "grok", "antigravity", "opencode"].includes(meta.kind)) throw new ExecutionError("EXECUTION_UNSUPPORTED");
  const key = meta.kind === "codex" ? CODEX_INTERRUPT_KEY : meta.kind === "claude" ? CLAUDE_INTERRUPT_KEY
    : meta.kind === "cursor" ? CURSOR_INTERRUPT_KEY : meta.kind === "antigravity" || meta.kind === "opencode" ? "C-c" : GROK_INTERRUPT_KEY;
  // A normal Ctrl+C can quit an idle CLI. Use its existing immediate pane
  // observation, never repeated Ctrl+C or kill as an escalation.
  if (key === "C-c") {
    const screen = captureScreen(name, AGENT_TUI_READY_LINES);
    const state = agentPaneObservation(meta.kind, screen).state;
    if (state === "idle") return { session_id: name, outcome: "idle" };
    if (state !== "busy") throw new ExecutionError("EXECUTION_UNCONFIRMED");
  }
  return withExecutionInterruptEffectScope(name, native.native_id, () => {
    if (expectedLaunchId && readInterruptionTarget(name)?.launch_id !== expectedLaunchId)
      throw new ExecutionError("EXECUTION_STALE_GENERATION");
  }, () => {
    bindExecutionNativeTarget(name, native.native_id);
    beforeExecutionEffect(name);
    if (isMachineSeatByName(name)) interruptMachineSeat(name);
    else {
      const result = tmux("send-keys", "-t", native.native_id, key);
      if (result.code !== 0) throw new ExecutionError("EXECUTION_UNCONFIRMED", "possible");
    }
    return { schema: "aiterm.pty-key-result.v1", session_id: name, key, outcome: "accepted",
      interruption: "unconfirmed", session_preserved: "unconfirmed" };
  }, key);
}
export function interruptionLaunchId(name: string): string | null {
  assertSessionName(name);
  return readInterruptionTarget(name)?.launch_id ?? null;
}

/** Private minimal harness primitive. The caller already owns the current
 * run's native admission frame. No public pty_key guard bypass is exposed to
 * Bridge/model args, and agent_stop remains disconnected until preservation
 * and interruption/fence evidence are implemented. Never close or retry.
 */
export function interruptExpectedAgentRun(input: ExecutionPoint): PtyKeyResult {
  const point = executionPointSchema.parse(input), name = point.launch.session_id;
  assertExecutionContext(name);
  if (!point.boundary) throw new ExecutionError("EXECUTION_UNSUPPORTED");
  const verifyRun = (meta: AgentMetadata) => {
    if (meta.kind === "codex") {
      if (!point.boundary!.turn_id) throw new ExecutionError("EXECUTION_UNSUPPORTED");
      const record = codexInterruptionRecord(meta);
      if (!record) throw new ExecutionError("EXECUTION_UNSUPPORTED");
      if (record.boundary.type !== "task_started" || record.boundary.turn_id !== point.boundary!.turn_id)
        throw new ExecutionError("EXECUTION_CONFLICT");
      return record;
    } else if (meta.kind === "claude") {
      const marker = readClaudeOperationMarker(meta);
      if (!matchesClaudeInterruptionMarker(marker, point)) throw new ExecutionError("EXECUTION_UNSUPPORTED");
      // Anonymous identity is the v2 marker's original reservation, not a
      // native turn. Keep its file identity stable through the physical gate.
      return marker!.operationId === null ? observeManagedClaudeInterruption(point) : marker;
    } else throw new ExecutionError("EXECUTION_UNSUPPORTED"); // no guessed C-c/Esc for Cursor/Grok
  };
  const current = () => {
    const observed = observeExecutionSessionGeneration(name);
    if (!observed.exists || !observed.launch_id) throw new ExecutionError("EXECUTION_UNSUPPORTED");
    if (observed.launch_id !== point.launch.launch_id) throw new ExecutionError("EXECUTION_STALE_GENERATION");
    const meta = loadAgentMetadata(name);
    if (meta.launch_id !== point.launch.launch_id) throw new ExecutionError("EXECUTION_STALE_GENERATION");
    const run = verifyRun(meta);
    const process = observeExecutionParentProcess(name) as { schema?: string; source?: ExecutionPoint;
      harness?: string; harness_process?: { pid: number; started_identity: string } } | null;
    const actor = process?.harness_process;
    if (process?.schema !== "aiterm.execution-parent-process.v1" || !isDeepStrictEqual(process.source?.launch, point.launch)
      || process.harness !== agentHarness(meta.kind) || !actor || !Number.isSafeInteger(actor.pid) || actor.pid < 1
      || !Number.isFinite(Date.parse(actor.started_identity)) || !meta.execution_native)
      throw new ExecutionError("EXECUTION_UNSUPPORTED");
    const after = observeExecutionSessionGeneration(name), last = loadAgentMetadata(name);
    if (!after.exists || after.launch_id !== point.launch.launch_id || last.kind !== meta.kind
      || !isDeepStrictEqual(last.execution_native, meta.execution_native)) throw new ExecutionError("EXECUTION_STALE_GENERATION");
    if (!isDeepStrictEqual(verifyRun(last), run)) throw new ExecutionError("EXECUTION_CONFLICT");
    return { actor, native: meta.execution_native, kind: meta.kind, run };
  };
  const before = current();
  bindExecutionNativeTarget(name, before.native.native_id);
  beforeExecutionEffect(name, () => {
    if (!isDeepStrictEqual(current(), before)) throw new ExecutionError("EXECUTION_STALE_GENERATION");
  });
  // This address came from the same expected-generation native stamp, rather
  // than a reusable name. Claude's operation marker is read, never cleared.
  if (isMachineSeatByName(name)) interruptMachineSeat(name);
  else {
    const result = tmux("send-keys", "-t", before.native.native_id, "Escape");
    if (result.code !== 0) throw new ExecutionError("EXECUTION_UNCONFIRMED", "possible");
  }
  return { schema: "aiterm.pty-key-result.v1", session_id: name, key: "Escape", outcome: "accepted",
    interruption: "unconfirmed", session_preserved: "unconfirmed" };
}

/** Private, read-only native record/identity evidence. This is deliberately not
 * an agent_stop result or finish proof. Even an exact native abort plus stable
 * observed identities does not establish the old invocation/parent-return
 * fence, or prevent a concurrent endpoint switch after these observations.
 */
export function observeExpectedAgentRunInterruption(input: ExecutionPoint) {
  const point = executionPointSchema.parse(input), name = point.launch.session_id;
  if (point.boundary && !point.boundary.turn_id && !point.boundary.steer_id
    && loadAgentMetadata(name).kind === "claude") return observeManagedClaudeInterruption(point);
  if (!point.boundary?.turn_id) throw new ExecutionError("EXECUTION_UNSUPPORTED");
  const snapshot = () => {
    const generation = observeExecutionSessionGeneration(name), meta = loadAgentMetadata(name);
    if (!generation.exists || !generation.launch_id || !meta.execution_native) throw new ExecutionError("EXECUTION_UNSUPPORTED");
    if (generation.launch_id !== point.launch.launch_id || meta.launch_id !== point.launch.launch_id)
      throw new ExecutionError("EXECUTION_STALE_GENERATION");
    if (meta.kind !== "codex") throw new ExecutionError("EXECUTION_UNSUPPORTED");
    const process = observeExecutionParentProcess(name) as { schema?: string; source?: ExecutionPoint; harness?: string;
      harness_process?: { pid: number; started_identity: string } } | null;
    const actor = process?.harness_process, record = codexInterruptionRecord(meta);
    if (process?.schema !== "aiterm.execution-parent-process.v1" || !isDeepStrictEqual(process.source?.launch, point.launch)
      || process.harness !== "codex-cli" || !actor || !Number.isSafeInteger(actor.pid) || actor.pid < 1
      || !Number.isFinite(Date.parse(actor.started_identity)) || !record) throw new ExecutionError("EXECUTION_UNSUPPORTED");
    const after = observeExecutionSessionGeneration(name), last = loadAgentMetadata(name);
    if (!after.exists || after.launch_id !== point.launch.launch_id || last.kind !== meta.kind
      || !isDeepStrictEqual(last.execution_native, meta.execution_native)) throw new ExecutionError("EXECUTION_STALE_GENERATION");
    return { native: meta.execution_native, actor, record };
  };
  const before = snapshot(), after = snapshot();
  if (!isDeepStrictEqual(before, after)) throw new ExecutionError("EXECUTION_CONFLICT");
  const boundary = after.record.boundary;
  const state = boundary.turn_id !== point.boundary.turn_id ? "other_run"
    : boundary.type === "turn_aborted" && boundary.reason === "interrupted" ? "interrupted"
    : boundary.type === "task_started" ? "running" : boundary.type === "task_complete" ? "completed" : "unconfirmed";
  return { schema: "aiterm.native-interruption-observation.v1" as const, run: point,
    native: after.native, harness: "codex-cli" as const, harness_process: after.actor,
    endpoint: { session_id: after.record.session_id, record_file: after.record.file },
    recorded_state: state, native_boundary: boundary,
    invocation_fence: "unknown" as const, session_preserved: "unconfirmed" as const };
}

/** Existing Aiterm managed-operation provenance, not a native processing-start
 * or interruption proof. Reservation/receipt creation precedes input sending;
 * neither a marker nor its removal proves the CLI accepted or aborted it.
 * Keep the caller's original Point/cursor, never the current event-file size,
 * cached vendor conversation ID, latest job or another managed operation.
 */
function matchesClaudeInterruptionMarker(marker: ClaudeOperationMarker | null, point: ExecutionPoint): boolean {
  const boundary = point.boundary;
  return !!marker && !!boundary && boundary.turn_id === null && boundary.steer_id === null
    && marker.operationId === boundary.operation_id
    && (marker.operationId !== null || marker.eventCursor !== null)
    && (marker.eventCursor === null || marker.eventCursor === boundary.event_cursor);
}
function observeManagedClaudeInterruption(point: ExecutionPoint) {
  const name = point.launch.session_id, operation = point.boundary?.operation_id;
  if (!point.boundary || point.boundary.turn_id !== null || point.boundary.steer_id !== null)
    throw new ExecutionError("EXECUTION_UNSUPPORTED");
  const files = (meta: AgentMetadata) => {
    const marker = agentClaudeOperationPath(name, point.launch.launch_id);
    const receipt = operation ? agentClaudeDispatchReceiptPath(name, point.launch.launch_id, operation) : null;
    const identity = (file: string, empty: boolean) => {
      const stat = fs.lstatSync(file, { bigint: true });
      if (!stat.isFile() || (empty && stat.size !== 0n) || !Number.isSafeInteger(Number(stat.dev)) || !Number.isSafeInteger(Number(stat.ino)))
        throw new ExecutionError("EXECUTION_UNSUPPORTED");
      return { device: Number(stat.dev), inode: Number(stat.ino), size: stat.size, mtime: stat.mtimeNs, ctime: stat.ctimeNs };
    };
    try {
      const before = { marker: identity(marker, false), receipt: receipt ? identity(receipt, true) : null };
      const parsed = readClaudeOperationMarker(meta);
      if (!matchesClaudeInterruptionMarker(parsed, point)) throw new ExecutionError("EXECUTION_UNSUPPORTED");
      const after = { marker: identity(marker, false), receipt: receipt ? identity(receipt, true) : null };
      if (!isDeepStrictEqual(before, after)) throw new ExecutionError("EXECUTION_CONFLICT");
      return { ...after, protocol: parsed?.inputId ? "aiterm.claude-operation-marker.v3" as const : "aiterm.claude-operation-marker.v2" as const };
    } catch (error) {
      if (error instanceof ExecutionError) throw error;
      throw new ExecutionError("EXECUTION_UNSUPPORTED");
    }
  };
  const snapshot = () => {
    const generation = observeExecutionSessionGeneration(name), meta = loadAgentMetadata(name);
    if (!generation.exists || !generation.launch_id || meta.kind !== "claude" || !meta.execution_native)
      throw new ExecutionError("EXECUTION_UNSUPPORTED");
    if (generation.launch_id !== point.launch.launch_id || meta.launch_id !== point.launch.launch_id)
      throw new ExecutionError("EXECUTION_STALE_GENERATION");
    const beforeFiles = files(meta);
    const process = observeExecutionParentProcess(name) as { schema?: string; source?: ExecutionPoint; harness?: string;
      harness_process?: { pid: number; started_identity: string } } | null;
    const actor = process?.harness_process;
    if (process?.schema !== "aiterm.execution-parent-process.v1" || !isDeepStrictEqual(process.source?.launch, point.launch)
      || process.harness !== "claude-code" || !actor || !Number.isSafeInteger(actor.pid) || actor.pid < 1
      || !Number.isFinite(Date.parse(actor.started_identity))) throw new ExecutionError("EXECUTION_UNSUPPORTED");
    const after = observeExecutionSessionGeneration(name), last = loadAgentMetadata(name);
    if (!after.exists || after.launch_id !== point.launch.launch_id || last.kind !== meta.kind
      || !isDeepStrictEqual(last.execution_native, meta.execution_native)) throw new ExecutionError("EXECUTION_STALE_GENERATION");
    const afterFiles = files(last);
    if (!isDeepStrictEqual(beforeFiles, afterFiles)) throw new ExecutionError("EXECUTION_CONFLICT");
    return { native: meta.execution_native, actor, files: afterFiles };
  };
  const before = snapshot(), after = snapshot();
  if (!isDeepStrictEqual(before, after)) throw new ExecutionError("EXECUTION_CONFLICT");
  const reference = (file: { device: number; inode: number }) => ({ device: file.device, inode: file.inode });
  const common = { run: point, native: after.native, harness: "claude-code" as const, harness_process: after.actor,
    recorded_state: "unconfirmed" as const, invocation_fence: "unknown" as const, session_preserved: "unconfirmed" as const };
  if (!operation) return { ...common, schema: "aiterm.claude-anonymous-interruption-observation.v1" as const,
    endpoint: { session_id: null, operation_marker: reference(after.files.marker), dispatch_receipt: null },
    native_boundary: { type: "anonymous_turn_reserved" as const, event_cursor: point.boundary.event_cursor },
    marker_protocol: after.files.protocol, loaded_hook: "unconfirmed" as const };
  return { ...common, schema: "aiterm.claude-managed-interruption-observation.v1" as const,
    endpoint: { session_id: null, operation_marker: reference(after.files.marker), dispatch_receipt: reference(after.files.receipt!) },
    native_boundary: { type: "managed_operation_reserved" as const, operation_id: operation } };
}

/** Select the current native run for an explicit expected launch. The cursor
 * is the existing native rollout's task_started byte boundary, NOT an alias for a
 * dispatch/before_send receipt. Callers must retain that distinction; the
 * cascade controller reports missing canonical aliases rather than rekeying.
 * No metadata update, native key, latest-job lookup or cached vendor fallback.
 */
export function selectExpectedAgentRunInterruption(input: ExecutionLaunch, candidates?: ExecutionPoint | readonly ExecutionPoint[] | null) {
  const launch = executionPointSchema.shape.launch.parse(input), name = launch.session_id;
  const generation = observeExecutionSessionGeneration(name), meta = loadAgentMetadata(name);
  if (!generation.exists || !generation.launch_id) throw new ExecutionError("EXECUTION_UNSUPPORTED");
  if (generation.launch_id !== launch.launch_id || meta.launch_id !== launch.launch_id) throw new ExecutionError("EXECUTION_STALE_GENERATION");
  if (meta.kind === "claude") {
    const marker = readClaudeOperationMarker(meta);
    if (!marker) throw new ExecutionError("EXECUTION_UNSUPPORTED");
    const references = executionPointSchema.array().parse(candidates ? Array.isArray(candidates) ? candidates : [candidates] : []);
    const point = references.find(value => isDeepStrictEqual(value.launch, launch) && matchesClaudeInterruptionMarker(marker, value));
    if (!point) throw new ExecutionError("EXECUTION_UNSUPPORTED");
    // An existing operation receipt can supply its own canonical boundary.
    // Pick a matching recorded reference, not a latest job or inferred native
    // alias. Other work/Points do not veto Esc; unresolved aliases stay open.
    // This managed reservation is still unconfirmed, never native running.
    return observeManagedClaudeInterruption(point);
  }
  if (meta.kind !== "codex") throw new ExecutionError("EXECUTION_UNSUPPORTED");
  const record = codexInterruptionRecord(meta);
  if (!record || record.boundary.type !== "task_started") throw new ExecutionError("EXECUTION_UNSUPPORTED");
  const point: ExecutionPoint = { launch, boundary: { event_cursor: record.event_cursor,
    turn_id: record.boundary.turn_id, operation_id: null, steer_id: null } };
  const observation = observeExpectedAgentRunInterruption(point);
  const last = codexInterruptionRecord(loadAgentMetadata(name));
  if (!isDeepStrictEqual(last, record) || observation.recorded_state !== "running")
    throw new ExecutionError("EXECUTION_CONFLICT");
  return observation;
}

export interface ReadOpts {
  wait?: boolean;
  until?: string | null;
  untilRegex?: boolean; // until を正規表現として扱う（既定 false＝リテラル部分一致）。B4。
  timeout?: number;
  screen?: boolean;
  full?: boolean;
  lines?: number | null;
  range?: [number, number | null] | null;
  raw?: boolean;
  rtk?: boolean;
  signal?: AbortSignal; // 呼び手の中断。待ちをやめ、読み位置も mark も進めない。
}

// end 以下で最大の UTF-8 文字境界を返す（B3）。末尾が不完全なマルチバイト列なら、その開始位置まで
// 戻す。pipe-pane が多バイト文字の途中でフラッシュした瞬間の増分読みで先頭/末尾が U+FFFD 化するのを防ぐ。
export function utf8SafeEnd(buf: Buffer, end: number): number {
  if (end <= 0) return 0;
  const isCont = (b: number) => (b & 0xc0) === 0x80; // 継続バイト 10xxxxxx
  let i = end - 1;
  let steps = 0;
  while (i >= 0 && isCont(buf[i]) && steps < 3) {
    i--;
    steps++;
  }
  if (i < 0) return end; // 継続バイトのみの異常列: そのまま
  const lead = buf[i];
  let need: number;
  if (lead < 0x80) need = 1;
  else if ((lead & 0xe0) === 0xc0) need = 2;
  else if ((lead & 0xf0) === 0xe0) need = 3;
  else if ((lead & 0xf8) === 0xf0) need = 4;
  else return end; // 不正な先行バイト: そのまま（stripControl 等に委ねる）
  return end - i >= need ? end : i; // 末尾文字が完結していれば end、不完全なら開始位置まで戻す
}

/** 途中 offset から読んだ Buffer の先頭にある UTF-8 継続バイトを最大3バイト捨てる。 */
export function utf8SafeSliceStart(buf: Buffer): Buffer {
  let start = 0;
  while (start < buf.length && start < 3 && (buf[start] & 0xc0) === 0x80) start++;
  return buf.subarray(start);
}

export async function readOutput(name: string, o: ReadOpts = {}): Promise<string> {
  return capReturnedText(await withAgentNativeOperation(name, false, () => readOutputInNative(name, o)));
}

const OMITTED_HEADER_RE = /^\[… first (\d+) (unread )?bytes omitted( \([^\n]*?\))? …\]\n/;
/**
 * A returned text field is JSON-serialized twice by the MCP reply, so its serialized UTF-8 size is capped (second layer next to MAX_FULL_BYTES:
 * escapes make the JSON larger than the text). The excess prefix is cut on a code point boundary and folded into the omitted-bytes header.
 */
export function capReturnedText(text: string, limit = MAX_RETURNED_JSON_BYTES): string {
  const jsonBytes = (value: string) => Buffer.byteLength(JSON.stringify(value), "utf8");
  if (jsonBytes(text) <= limit) return text;
  const prior = OMITTED_HEADER_RE.exec(text);
  const body = prior ? text.slice(prior[0].length) : text;
  const before = prior ? Number(prior[1]) : 0;
  const note = prior?.[3] ?? " (over the size limit for one read)";
  const unread = prior ? prior[2] ?? "" : "";
  const render = (cut: number) => `[… first ${before + Buffer.byteLength(body.slice(0, cut), "utf8")} ${unread}bytes omitted${note} …]\n${body.slice(cut)}`;
  const safeCut = (cut: number) => (cut > 0 && cut < body.length && /[\udc00-\udfff]/.test(body[cut]) ? cut + 1 : cut);
  let low = 0, high = body.length; // the least cut that fits: a longer cut only shortens the text
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (jsonBytes(render(safeCut(mid))) <= limit) high = mid; else low = mid + 1;
  }
  return render(safeCut(low));
}
async function readOutputInNative(name: string, o: ReadOpts): Promise<string> {
  assertSessionName(name);
  const timeout = o.timeout ?? DEFAULT_TIMEOUT;
  if (!sessionExists(name) && !fs.existsSync(logpath(name))) throw new AitermError(`session '${name}' does not exist`, 2);
  // a471: a machine seat's output is data in files; the pane is not an interface.
  if (isMachineSeatByName(name)) return "machine seat: no screen. Its output is data: read it with stream_read, answer with stream_send.\n";

  // wait は screen より先に処理する。従来 screen は wait ブロックの手前で return し、screen+wait で
  // 完了検出が黙殺されていた（B11）。先に待ってから最終スクリーンを撮る＝TUI の描画完了後に読める。
  let status: string | null = null;
  if (o.wait) {
    const [, st] = await waitCompletion(name, o.until ?? null, o.untilRegex ?? false, timeout, o.signal);
    status = st;
    o.signal?.throwIfAborted();
  }

  if (o.screen) {
    const rawTxt = captureScreen(name, o.lines || 0);
    if (o.raw) return rawTxt;
    const [body, meta] = reduceOutput(rawTxt, name, true);
    return body + "\n" + meta + agentReadMetadataSuffix(name, rawTxt) + (status ? completionSuffix(status) : "");
  }

  // ログ全体を毎回メモリに載せず、必要な範囲だけ fd で読む（B7）。size は statSync で取る。
  let size = 0;
  try {
    size = fs.statSync(logpath(name)).size;
  } catch {
    size = 0;
  }
  const readRange = (from: number, to: number): Buffer => {
    const len = Math.max(0, to - from);
    if (len === 0) return Buffer.alloc(0);
    let fd: number | undefined;
    try {
      fd = fs.openSync(logpath(name), "r");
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
  };

  let text: string;
  let nextOffset = size; // 既定/full は offset を末尾へ
  let omitted = ""; // 増分が上限を超えた時の知らせ。削減や lines で落ちないよう、返す直前に前へ付ける。
  if (o.full || o.range) {
    // full/range は全体が対象だが、巨大ログは末尾 MAX_FULL_BYTES に制限してメモリを守る（B7）。
    let from = 0;
    if (size > MAX_FULL_BYTES) from = size - MAX_FULL_BYTES;
    text = utf8SafeSliceStart(readRange(from, size)).toString("utf8");
    if (from > 0) text = `[… first ${from} bytes omitted (the log exceeded the size limit; it is discarded on close) …]\n` + text;
    if (o.range) {
      const [lo, hi] = o.range;
      text = text.split("\n").slice(lo, hi ?? undefined).join("\n");
    } else if (o.lines) {
      // full + lines は末尾 N 行にする（従来は full 経路で lines を黙殺していた footgun・B11）。
      text = text.split("\n").slice(-o.lines).join("\n");
    }
  } else {
    let off = readOffset(name);
    // psmux server 再起動等でログが作り直されると、残った旧 offset が新ログ長を超え、
    // 空を返して「何も読めない」状態になる。末尾越えは先頭から読み直す（POSIX では no-op）。
    if (off > size) off = 0;
    // 読んでいない分が大きい時は末尾だけを読み、読み位置は末尾へ進める。
    if (size - off > MAX_FULL_BYTES) {
      omitted = `[… first ${size - MAX_FULL_BYTES - off} unread bytes omitted (over the size limit for one read; full:true shows the end of the log) …]\n`;
      off = size - MAX_FULL_BYTES;
    }
    const initial = readRange(off, size); // 増分のみをメモリに載せる
    const buf = utf8SafeSliceStart(initial);
    // 先頭の継続バイトは捨て、末尾の不完全マルチバイト列は次回へ持ち越す（B3）。
    const safeLen = utf8SafeEnd(buf, buf.length);
    text = buf.subarray(0, safeLen).toString("utf8");
    nextOffset = off + (initial.length - buf.length) + safeLen;
    if (o.lines) text = text.split("\n").slice(-o.lines).join("\n");
  }

  if (!o.range) writeOffset(name, nextOffset);

  if (o.raw) return omitted + (text.endsWith("\n") ? text : text + "\n");

  if (o.rtk) {
    // コマンド別 reducer（自前移植）を観測出力へ適用
    const cmd = readLastcmd(name);
    if (cmd.trim()) {
      const framed = rtk.stripShellFrame(stripControl(text), cmd);
      const [reduced, rname] = rtk.reduce(cmd, framed);
      if (reduced !== null) {
        const meta = `[aiterm ${name}: rtk:${rname} applied / ~${estimateTokens(reduced)} tok (raw ~${estimateTokens(text)} tok)]`;
        const agentMeta = agentReadMetadataSuffix(name);
        if (status) return omitted + reduced + "\n" + meta + agentMeta + completionSuffix(status);
        return omitted + reduced + "\n" + meta + agentMeta;
      }
    }
    // reducer 非該当 → 汎用削減へフォールバック
  }

  const [body, meta] = reduceOutput(text, name, !o.range);
  const agentMeta = agentReadMetadataSuffix(name);
  if (status) return omitted + body + "\n" + meta + agentMeta + completionSuffix(status);
  return omitted + body + "\n" + meta + agentMeta;
}

export interface ListedSession {
  session_id: string;
  current_command: string;
  attached: boolean;
  width: number;
  height: number;
  harness: AgentHarness | null;
  launch_id: string | null;
  /** agent sessionのharness側の会話ID。Claude CodeとGrokは起動時に--session-idで渡した値、CodexとCursorは分かった後。 */
  vendor_session_id: string | null;
  environment: Record<string, string | null>;
  /** Claude agent rows only: the last input Aiterm typed into this launch (activity record). */
  last_input_at?: string | null;
  /** Claude agent rows only: the usage limit that ended the turn after last_input_at, from the transcript (0.70.26). */
  limit_end?: Omit<ClaudeLimitEnd, "text"> | null;
}

/** The usage limit that ended the turn after this launch's last input, or null. Transcript and activity only, no screen. */
function claudeSeatLimitEnd(meta: AgentMetadata, lastInputAt = readAgentActivity(meta).last_input_at): ClaudeLimitEnd | null {
  const input = Date.parse(lastInputAt ?? "");
  return Number.isFinite(input) ? claudeLimitEnd(meta, input) : null;
}

/** pty_list fields of a Claude agent row. */
function claudeListedFields(meta: AgentMetadata | null): Pick<ListedSession, "last_input_at" | "limit_end"> {
  if (meta?.kind !== "claude") return {};
  try {
    const { last_input_at } = readAgentActivity(meta);
    const end = claudeSeatLimitEnd(meta, last_input_at);
    return { last_input_at,
      limit_end: end && { at: end.at, reset_at: end.reset_at, continued: end.continued, hold: end.hold } };
  } catch { return { last_input_at: null, limit_end: null }; }
}

interface ActivitySample {
  session_id: string;
  pane_identity: string;
  screen_digest: string;
  processes: Record<string, number>;
  background_processes: Record<string, number>;
}

export interface SessionObservation {
  schema: "aiterm.pty-observe-result.v1";
  session_id: string;
  observed_at: string;
  exists: boolean;
  harness: AgentHarness | null;
  launch_id: string | null;
  state: "busy" | "idle" | "blocked" | "dead" | "missing" | "unknown" | "hibernated";
  reason: string;
  pane_alive: boolean | null;
  harness_alive: boolean | null;
  pane_process: NativeProcessIdentity | null;
  harness_process: NativeProcessIdentity | null;
  process_identity: NativeProcessIdentity | null;
  token_hint: number | null;
  pending_child_deliveries: number | null;
  activity: {
    cursor: string | null;
    output_changed: boolean | null;
    cpu_seconds: number | null;
    cpu_delta_seconds: number | null;
    cpu_delta_complete: boolean | null;
    background_cpu_seconds: number | null;
    background_cpu_delta_seconds: number | null;
    background_cpu_delta_complete: boolean | null;
    post_startup_process_count: number | null;
    /** a68: the harness's own count of unfinished background tasks (Claude transcript); null where the harness states none. */
    background_tasks: number | null;
  };
}

function decodeActivityCursor(cursor: string, name: string): ActivitySample {
  let value: any;
  try { value = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")); }
  catch { throw new AitermError("Cannot read the activity observation cursor", 2); }
  if (value?.session_id !== name || typeof value.pane_identity !== "string"
    || typeof value.screen_digest !== "string" || !value.processes || typeof value.processes !== "object"
    || Array.isArray(value.processes) || !Object.values(value.processes).every(cpu => typeof cpu === "number" && Number.isFinite(cpu) && cpu >= 0)
    || !value.background_processes || typeof value.background_processes !== "object" || Array.isArray(value.background_processes)
    || !Object.values(value.background_processes).every(cpu => typeof cpu === "number" && Number.isFinite(cpu) && cpu >= 0))
    throw new AitermError("The activity observation cursor does not match the format of the target session", 2);
  return value;
}

export function selectHarnessProcesses(meta: AgentMetadata, rows: RuntimeProcess[], subtree: RuntimeProcess[]): RuntimeProcess[] {
  const matches = (row: RuntimeProcess): boolean => {
    const executable = commandExecutable(row.command);
    const command = row.command.replace(/\\/g, "/").replace(/\.exe(?=["\s]|$)/gi, "").replace(/"/g, "");
    const tokens = row.command.match(/"[^"]*"|'[^']*'|\S+/g) ?? [];
    // native本体の先頭tokenと、sh/cmd経由で2番目以降に来るlauncherの両方を照合する。
    const launched = meta.agent_executable?.replace(/\\/g, "/");
    const sameFile = (value: string): boolean => /^[A-Za-z]:\//.test(launched!) ? value.toLowerCase() === launched!.toLowerCase() : value === launched;
    const launchedProcess = launched !== undefined
      && tokens.some(token => sameFile(token.replace(/^["']|["']$/g, "").replace(/\\/g, "/")));
    return launchedProcess || (!SHELLS.has(executable) && executable !== "pwsh" && AGENT_COMMAND_PATTERNS[meta.kind].test(command));
  };
  // WindowsのMSYS execでnative親子関係が切れる場合も、launch固有引数で相関する。
  // launch_idの部分一致は正規表現の照合より安いので先に絞る（席の数×processの数だけ呼ばれる）。
  const correlated = rows.filter(row => row.command.includes(meta.launch_id) && matches(row));
  const candidates = correlated.length ? correlated : subtree.filter(matches);
  const byPid = new Map(rows.map(row => [row.pid, row]));
  const candidatePids = new Set(candidates.map(row => row.pid));
  // npm shimとnative本体の間にNodeなどの非候補processがいても、同じ起動の祖先を辿る。
  const roots = candidates.filter(row => {
    const seen = new Set<number>();
    let parent = parentProcess(row, byPid);
    while (parent && !seen.has(parent.pid)) {
      if (candidatePids.has(parent.pid)) return false;
      seen.add(parent.pid);
      parent = parentProcess(parent, byPid);
    }
    return true;
  });
  return roots;
}

/** Own work (ADR 0141): each exec shell the harness started for a model's command, with everything below it. */
export function ownExecProcesses(meta: Pick<AgentMetadata, "kind" | "launch_id">, agent: RuntimeProcess, rows: RuntimeProcess[]): RuntimeProcess[] {
  const kind = meta.kind;
  const byPid = new Map(rows.map(row => [row.pid, row]));
  const children = new Map<number, RuntimeProcess[]>();
  for (const row of rows) if (parentProcess(row, byPid)) children.set(row.parent_pid, [...children.get(row.parent_pid) ?? [], row]);
  const roots: RuntimeProcess[] = [];
  const seen = new Set<number>();
  const walk = (parent: RuntimeProcess, hosted: boolean): void => {
    for (const child of children.get(parent.pid) ?? []) {
      if (seen.has(child.pid)) continue;
      seen.add(child.pid);
      const executable = commandExecutable(child.command);
      if (CONSOLE_PLUMBING.has(executable)) continue;
      if (hosted || (EXEC_SHELL_NAMES.has(executable) && AGENT_EXEC_SHELLS[kind](child.command))) roots.push(child);
      else if (toolHost(kind, child.command)) walk(child, true);
      // The harness itself again (e.g. Codex's native binary under its npm shim): its executable name, or the launch's own
      // arguments passed on (selectHarnessProcesses correlates the same way). A hook or server that merely names the harness is not.
      else if (SANDBOX_WRAPPERS.has(executable) || AGENT_COMMAND_PATTERNS[kind].test(executable)
        || (!EXEC_SHELL_NAMES.has(executable) && child.command.includes(meta.launch_id))) walk(child, false);
      // Codex (setsid) and Antigravity (a pty per command) start each exec in a new session; their servers and hooks stay in
      // the seat's session. This also catches a lone command its `-c` shell replaced itself with.
      else if ((kind === "codex" || kind === "antigravity") && child.session_leader) roots.push(child);
    }
  };
  walk(agent, false);
  return roots.flatMap(root => processSubtree(rows, root.pid)).filter(row => !CONSOLE_PLUMBING.has(commandExecutable(row.command)));
}

// ---- own_work (a41, observation-results.md): what a seat started itself and has not finished ----

const ownWorkExclusionsSchema = z.object({
  digest: z.string().min(1).max(128),
  entries: z.array(z.union([
    z.object({ id: z.string(), kind: z.literal("process"), exe: z.string().min(1), args: z.array(z.string()), sessions: z.array(z.string()) }),
    z.object({ id: z.string(), kind: z.literal("child"), harness: z.string().min(1), session: z.string().nullable(), sessions: z.array(z.string()) }),
  ])).max(256),
});
export type OwnWorkExclusions = z.infer<typeof ownWorkExclusionsSchema>;
export type OwnWork = { processes: number | null; excluded: number; child_results: number | null; exclusions_digest: string | null;
  oldest: { exe: string; args: string[]; since: string } | null;
  /** a68: the harness's own unfinished background tasks (Claude: async agents, background shells); null = no statement. */
  tasks: number | null; task: BackgroundTask | null };

/** Windows argv from one command line (CommandLineToArgvW rules: backslashes before a quote, doubled quotes). */
export function windowsCommandLineArgv(line: string): string[] {
  const argv: string[] = [];
  let at = 0;
  while (at < line.length) {
    while (line[at] === " " || line[at] === "\t") at++;
    if (at >= line.length) break;
    let token = "", quoted = false, first = argv.length === 0;
    for (; at < line.length; at++) {
      const char = line[at];
      if (!quoted && (char === " " || char === "\t")) break;
      if (first) { if (char === '"') quoted = !quoted; else token += char; continue; } // argv[0]: quotes only, no escapes
      if (char === "\\") {
        let slashes = 0;
        while (line[at] === "\\") { slashes++; at++; }
        if (line[at] === '"') { token += "\\".repeat(slashes >> 1); if (slashes % 2) token += '"'; else { at--; } }
        else { token += "\\".repeat(slashes); at--; }
        continue;
      }
      if (char === '"') { if (quoted && line[at + 1] === '"') { token += '"'; at++; } else quoted = !quoted; continue; }
      token += char;
    }
    argv.push(token);
  }
  return argv;
}

function processArgv(row: RuntimeProcess): string[] {
  if (process.platform === "linux") {
    try { const parts = fs.readFileSync(`/proc/${row.pid}/cmdline`, "utf8").split("\0"); if (parts.at(-1) === "") parts.pop(); if (parts.length) return parts; }
    catch { /* gone or unreadable: the table's command line */ }
  }
  if (isWin) return windowsCommandLineArgv(row.command);
  // shortcut: macOS ps gives only the joined command line, so an argument containing a space splits; exact argv needs a native call.
  return row.command.trim().split(/\s+/);
}

/** The descriptor an exclusion entry matches (raw argv never leaves this machine). */
export function processDescriptor(argv: string[], windows = isWin): { exe: string; args: string[] } {
  const base = (value: string) => value.replace(/^["']+|["']+$/g, "").split(/[\\/]/).filter(Boolean).pop() ?? "";
  // Judged on the whole token before it is shortened: a URL or user@host must not survive as its last path part.
  const secret = (value: string) => /=|:\/\/|@/.test(value);
  const token = (value: string) => { const short = base(value); return secret(value) || short.length > 40 ? "…" : short; };
  let exe = token(argv[0] ?? "").replace(/\.(?:exe|cmd)$/i, "");
  if (windows) exe = exe.toLowerCase();
  return { exe, args: argv.slice(1).filter(arg => !arg.startsWith("-")).slice(0, 2).map(token) };
}

/** own_work for each local agent seat, from one shared process table (seat_turns rows of an opted-in caller). */
export async function seatOwnWork(names: string[], requested: unknown): Promise<Map<string, OwnWork>> {
  const parsed = ownWorkExclusionsSchema.safeParse(requested);
  const list = parsed.success ? parsed.data : null;
  const result = new Map<string, OwnWork>();
  let rows: RuntimeProcess[] | null = null;
  try { rows = await readRuntimeProcessesWithin(OBSERVE_TABLE_WAIT_MS); } catch { /* table unreadable: processes null */ }
  const paneOf = sessionPaneReader();
  for (const name of names) {
    const meta = tryLoadAgentMetadata(name);
    if (!meta) continue;
    const entries = list?.entries.filter(entry => entry.sessions.includes(name)) ?? [];
    const childExcluded = (child: { session: string; harness: string | null }) => entries.some(entry => entry.kind === "child"
      && entry.harness === child.harness && (entry.session === null || entry.session === child.session));
    const work: OwnWork = { processes: null, excluded: 0, child_results: null, exclusions_digest: list?.digest ?? null, oldest: null, tasks: null, task: null };
    result.set(name, work);
    try {
      const state = agentDormantState(meta);
      if (state === "hibernated") { work.processes = 0; work.child_results = 0; work.tasks = 0; continue; }
      if (state !== null || !rows) continue;
      const pane = await paneOf(name);
      const [pidText, dead] = pane.code === 0 ? pane.stdout.trim().split("\t") : [];
      const root = dead === "0" ? rows.find(row => row.pid === Number(pidText)) : undefined;
      if (!root) continue;
      const subtree = processSubtree(rows, root.pid);
      const candidates = selectHarnessProcesses(meta, rows, subtree);
      const agent = candidates.length === 1 ? candidates[0] : null;
      if (!agent) continue;
      const activityRows = subtree.some(row => row.pid === agent.pid) ? subtree : [...subtree, ...processSubtree(rows, agent.pid)];
      work.child_results = pendingChildResultsFor(name, activityRows, childExcluded);
      const tasks = harnessBackgroundTasks(meta);
      work.tasks = tasks?.count ?? null; work.task = tasks?.oldest ?? null;
      const counted = ownExecProcesses(meta, agent, rows);
      const processEntries = entries.filter(entry => entry.kind === "process");
      const descriptors = new Map(counted.map(row => [row.pid, processDescriptor(processArgv(row))]));
      const byPid = new Map(rows.map(row => [row.pid, row]));
      const countedPids = new Set(counted.map(row => row.pid));
      const excluded = new Set<number>();
      for (const row of counted) {
        const descriptor = descriptors.get(row.pid)!;
        if (!processEntries.some(entry => entry.exe === descriptor.exe && entry.args.every((arg, at) => descriptor.args[at] === arg))) continue;
        // The match, its descendants and its post-startup ancestors (the bash -c wrappers CLIs put around commands).
        for (const below of processSubtree(rows, row.pid)) if (countedPids.has(below.pid)) excluded.add(below.pid);
        for (let up = parentProcess(row, byPid); up && countedPids.has(up.pid); up = parentProcess(up, byPid)) excluded.add(up.pid);
      }
      const remaining = counted.filter(row => !excluded.has(row.pid));
      work.processes = remaining.length; work.excluded = excluded.size;
      const first = (rows: RuntimeProcess[]) => rows.reduce<RuntimeProcess | null>((found, row) => !found || Date.parse(row.started_identity) < Date.parse(found.started_identity) ? row : found, null);
      // Names the command, not the shell around it: the oldest counted process with no counted child. Since = the wait's start.
      const parents = new Set(remaining.map(row => parentProcess(row, byPid)?.pid));
      const oldest = first(remaining), leaf = first(remaining.filter(row => !parents.has(row.pid)));
      work.oldest = oldest && leaf ? { ...descriptors.get(leaf.pid)!, since: new Date(oldest.started_identity).toISOString() } : null;
    } catch { /* this seat could not be read: nulls */ }
  }
  return result;
}

function emptySessionObservation(name: string, exists: boolean): SessionObservation {
  return {
    schema: "aiterm.pty-observe-result.v1", session_id: name, observed_at: new Date().toISOString(),
    exists, harness: null, launch_id: null, state: "missing", reason: "session_missing",
    pane_alive: false, harness_alive: null, pane_process: null, harness_process: null, process_identity: null,
    token_hint: null, pending_child_deliveries: null,
    activity: { cursor: null, output_changed: null, cpu_seconds: null, cpu_delta_seconds: null, cpu_delta_complete: null,
      background_cpu_seconds: null, background_cpu_delta_seconds: null, background_cpu_delta_complete: null,
      post_startup_process_count: null, background_tasks: null },
  };
}

function agentDormantState(meta: AgentMetadata): "hibernated" | "stopping" | "resuming" | "failed" | "unknown" | null {
  const lifecycle = readAgentLifecycle(meta);
  const origin = lifecycle ?? (meta.resumed_from ? readAgentLifecycle({ aiterm_session: meta.aiterm_session, launch_id: meta.resumed_from }) : null);
  if (origin && origin.socket !== SOCK) return null;
  const attempt = readAgentResumeAttempt(meta);
  if (attempt) return attempt.state === "ready" ? "unknown" : attempt.state;
  if (lifecycle) return lifecycle.state;
  if (meta.resumed_from) {
    const previous = readAgentResumeAttempt({ aiterm_session: meta.aiterm_session, launch_id: meta.resumed_from });
    // No old attempt (lost or emptied by a power cut): this launch is the published one, so it is the seat.
    if (previous && previous.next_launch_id !== meta.launch_id) return "unknown";
    if (previous && previous.state !== "ready" && !hasCompletedResumeRecovery(meta)) return previous.state;
  }
  return null;
}

export function observeSession(name: string, cursor?: string, table?: ProcessTable): SessionObservation {
  assertSessionName(name);
  const meta = tryLoadAgentMetadata(name);
  if (!meta) { isAgentSession(name); return observeNativeSession(name, cursor, false, table); }
  const state = agentDormantState(meta);
  if (!state) return observeNativeSession(name, cursor, false, table);
  if (cursor !== undefined) decodeActivityCursor(cursor, name);
  return observeDormantSeat(name, meta, state, () => nativeSessionExists(name));
}

/** observeSession on a worker thread (main-thread-waits.md): other calls run between its reads there, so one answer is
 * accepted only when the launch, its lifecycle state and its pane are the same before and after it. */
export function observeSettledSession(name: string, cursor?: string, table?: ProcessTable): SessionObservation {
  assertSessionName(name);
  const identity = () => {
    const meta = tryLoadAgentMetadata(name);
    const pane = tmux("display-message", "-p", "-t", `=${name}:`, "#{session_id}\t#{pane_id}\t#{pane_pid}\t#{pane_dead}");
    return JSON.stringify([meta?.launch_id ?? null, meta ? agentDormantState(meta) : null, pane.code === 0 ? pane.stdout.trim() : "absent"]);
  };
  let before = identity();
  for (let attempt = 1; ; attempt++) {
    let read: { result: SessionObservation } | { error: unknown };
    try { read = { result: observeSession(name, cursor, table) }; } catch (error) { read = { error }; }
    const after = identity();
    if (after === before) {
      if ("error" in read) throw read.error;
      return read.result;
    }
    if (attempt === 3) throw new AitermError("Cannot get the pane activity observation", 2);
    before = after;
  }
}

/** A dormant seat's answer. `nativeExists` is asked before and after the recipe check: observeSession reads the
 * multiplexer each time, readSeatTurns answers both from the one listing of its call. */
function observeDormantSeat(name: string, meta: AgentMetadata, state: NonNullable<ReturnType<typeof agentDormantState>>,
  nativeExists: () => boolean): SessionObservation {
  const result = emptySessionObservation(name, true);
  result.harness = agentHarness(meta); result.launch_id = meta.launch_id;
  result.state = "unknown"; result.reason = `agent_${state}`; result.pane_alive = null;
  const native = nativeExists();
  if (state !== "hibernated" || native) {
    if (native && state === "hibernated") result.reason = "resume_native_conflict";
    return result;
  }
  const lifecycle = readAgentLifecycle(meta)!;
  try { confirmedAgentResumeRecipe(meta, lifecycle); }
  catch { result.reason = "resume_unconfirmed"; return result; }
  // Discard the old pane's cursor; hibernation proves absence, not an activity delta.
  if (!isDeepStrictEqual(loadAgentMetadata(name), meta) || agentDormantState(meta) !== "hibernated"
    || nativeExists()) return result;
  // A seat whose native vanished (container replaced) and was adopted at send/launch is not an idle seat (Kiro, 2026-11-13).
  result.state = "hibernated"; result.reason = "origin" in lifecycle && lifecycle.origin === "restart" ? "native_vanished" : "idle_timeout";
  result.pane_alive = false; result.harness_alive = false; result.pending_child_deliveries = 0;
  result.activity.cpu_seconds = 0; result.activity.background_cpu_seconds = 0;
  result.activity.post_startup_process_count = 0; result.activity.background_tasks = 0;
  return result;
}

/** Native absence before the owned launcher returns does not prove CLI exit. */
export function absentHarnessAlive(meta: AgentMetadata, platform: NodeJS.Platform = process.platform): false | null {
  if (platform === "win32" && meta.windows_launch_exit_tracked === true) {
    try { return fs.readFileSync(agentMetadataPath(meta.aiterm_session, meta.launch_id) + ".launch-exited", "utf8") === meta.launch_id ? false : null; }
    catch { return null; }
  }
  return platform === "win32" && meta.kind === "cursor" ? null : false;
}

// Input admission needs the same native ownership proof, without activity capture or child-delivery scans.
/** The table an async caller read ahead on macOS; otherwise read in place. */
function tableRows(table?: ProcessTable): RuntimeProcess[] {
  if (table && "error" in table) throw table.error;
  return table ? table.rows : readRuntimeProcesses();
}

/** `table` is the macOS table read ahead by an async caller (readProcessTableAhead); without it the table is read in place. */
function observeSessionNative(name: string, tableUnknown = false, table?: ProcessTable) {
  assertSessionName(name);
  // A verified frame already proved this session, and the targeted read below verifies it again.
  const listed = hasVerifiedNativeSessionTarget(name) || nativeSessionExists(name);
  const result: SessionObservation = {
    schema: "aiterm.pty-observe-result.v1", session_id: name, observed_at: new Date().toISOString(),
    exists: listed, harness: null, launch_id: null, state: "missing", reason: "session_missing",
    pane_alive: false, harness_alive: null, pane_process: null, harness_process: null, process_identity: null,
    token_hint: null, pending_child_deliveries: null,
    activity: { cursor: null, output_changed: null, cpu_seconds: null, cpu_delta_seconds: null, cpu_delta_complete: null,
      background_cpu_seconds: null, background_cpu_delta_seconds: null, background_cpu_delta_complete: null,
      post_startup_process_count: null, background_tasks: null },
  };
  if (!listed) return { result, native: null };
  const pane = tmux("display-message", "-p", "-t", name, "#{pane_pid}\t#{pane_dead}");
  if (pane.code !== 0) throw new PaneReadFailure("Cannot get pane liveness information", 2);
  const [pidText, dead] = pane.stdout.trim().split("\t");
  const panePid = Number(pidText);
  if (!Number.isSafeInteger(panePid) || panePid < 1 || !["0", "1"].includes(dead)) {
    const failure = new PaneReadFailure("Unrecognized format of pane liveness information", 2);
    // A gone target reads as rc=0 blank fields. A pinned frame's verify refuses it by native id; without one only the name is known.
    if (!hasVerifiedNativeSessionTarget(name)) failure.sessionGone = nativeSessionPresence(name) === false;
    throw failure;
  }
  const meta = tryLoadAgentMetadata(name);
  result.harness = meta ? agentHarness(meta) : null;
  result.launch_id = meta?.launch_id ?? null;
  if (dead === "1") {
    result.state = "dead"; result.reason = "pane_dead"; result.harness_alive = meta ? false : null;
    return { result, native: null };
  }
  let rows: RuntimeProcess[];
  try { rows = tableRows(table); }
  catch (error) {
    // Input admission (b740c850): a process table that cannot be read in time is unknown, never a proven exit.
    if (!tableUnknown || !(error instanceof ProcessProbeError)) throw error;
    result.pane_alive = null; result.state = "unknown"; result.reason = "native_pane_process_unresolved";
    return { result, native: null };
  }
  const root = rows.find(row => row.pid === panePid);
  result.pane_alive = root ? true : null;
  result.state = "unknown"; result.reason = root ? "ordinary_pty" : "native_pane_process_unresolved";
  if (!root) return { result, native: null };
  result.pane_process = processIdentity(root);
  const subtree = processSubtree(rows, root.pid);
  const candidates = meta ? selectHarnessProcesses(meta, rows, subtree) : [];
  const agent = candidates.length === 1 ? candidates[0] : null;
  if (meta) {
    result.harness_process = agent ? processIdentity(agent) : null;
    // Cursorにはlaunch固有argvがない。Windowsでは切れた親子関係だけで死亡を断定せず、起動した側の終了記録で決める。
    result.harness_alive = candidates.length ? true : absentHarnessAlive(meta);
    if (result.harness_alive === false) { result.state = "dead"; result.reason = "harness_exited"; }
    else if (result.harness_alive === null) result.reason = isWin && meta.windows_launch_exit_tracked
      ? "harness_start_unconfirmed" : "harness_process_unresolved";
    else if (!agent) result.reason = "harness_process_ambiguous";
    result.process_identity = result.harness_process;
  } else {
    const leaders = subtree.filter(row => row.parent_pid === root.pid && (isWin || row.process_group_id === row.pid));
    result.process_identity = leaders.length > 1 ? null : processIdentity(leaders[0] ?? root);
    if (leaders.length > 1) result.reason = "process_identity_ambiguous";
  }
  return { result, native: { rows, root, subtree, meta, agent } };
}

function observeNativeSession(name: string, cursor?: string, tableUnknown = false, table?: ProcessTable): SessionObservation {
  assertSessionName(name);
  const previous = cursor === undefined ? null : decodeActivityCursor(cursor, name);
  const { result, native } = observeSessionNative(name, tableUnknown, table);
  if (!native) return result;
  const { rows, root, subtree, meta, agent } = native;
  const captured = tmux("capture-pane", "-p", "-J", "-t", name, "-S", "-200");
  if (captured.code !== 0) throw new AitermError("Cannot get the pane activity observation", 2);
  const screen = machineSeatDriver(meta)?.observerScreen(meta!) ?? captured.stdout;
  result.token_hint = meta ? paneTokenHint(screen) : null;
  if (meta && agent) {
    const observation = agentPaneObservation(meta.kind, screen);
    result.state = observation.state; result.reason = observation.reason;
    if (agent.stopped === true || processSubtree(rows, agent.pid).some(row =>
      row.process_group_id === agent.process_group_id && row.stopped === true)) {
      result.state = "blocked"; result.reason = "harness_stopped";
    }
  }
  const activityRows = agent && !subtree.some(row => row.pid === agent.pid)
    ? [...subtree, ...processSubtree(rows, agent.pid)] : subtree;
  const processes = Object.fromEntries(activityRows.map(row => [`${row.pid}:${row.started_identity}`, row.cpu_seconds]));
  const backgroundCpu = Object.fromEntries(backgroundProcesses(activityRows, root)
    .map(row => [`${row.pid}:${row.started_identity}`, row.cpu_seconds]));
  const sample: ActivitySample = {
    session_id: name, pane_identity: `${root.pid}:${root.started_identity}`,
    screen_digest: createHash("sha256").update(screen).digest("hex"), processes, background_processes: backgroundCpu,
  };
  const comparable = previous?.pane_identity === sample.pane_identity;
  // このsessionが親として待っている子の結果。子の記録が名指す親の席に数える（名指しが無ければ持ち主processで）。
  result.pending_child_deliveries = agent ? pendingChildResultsFor(name, activityRows) : null;
  result.activity = {
    cursor: Buffer.from(JSON.stringify(sample)).toString("base64url"),
    output_changed: comparable ? previous.screen_digest !== sample.screen_digest : null,
    cpu_seconds: Object.values(processes).reduce((sum, cpu) => sum + cpu, 0),
    cpu_delta_seconds: comparable ? Object.entries(processes).reduce((sum, [identity, cpu]) => sum + cpu - (previous.processes[identity] ?? 0), 0) : null,
    cpu_delta_complete: comparable ? Object.keys(previous.processes).every(identity => identity in processes) : null,
    background_cpu_seconds: Object.values(backgroundCpu).reduce((sum, cpu) => sum + cpu, 0),
    background_cpu_delta_seconds: comparable ? Object.entries(backgroundCpu).reduce((sum, [identity, cpu]) => sum + cpu - (previous.background_processes[identity] ?? 0), 0) : null,
    background_cpu_delta_complete: comparable ? Object.keys(previous.background_processes).every(identity => identity in backgroundCpu) : null,
    post_startup_process_count: meta && agent ? ownExecProcesses(meta, agent, rows).length : null,
    background_tasks: meta && agent ? harnessBackgroundTasks(meta)?.count ?? null : null,
  };
  return result;
}

/** Internal generation admission read: same strict session listing/managed
 * metadata as observeSession, without screen or OS-process activity sampling.
 * No public tool is added. Call synchronously immediately before an effect.
 */
export function observeSessionGeneration(name: string): Pick<SessionObservation, "schema" | "session_id" | "exists" | "launch_id"> {
  assertSessionName(name);
  const exists = listSessionsResult().sessions.some(session => session.session_id === name);
  if (!exists && unreadPsmuxSessions([]).includes(name)) throw new PaneReadFailure("Cannot get the session list: a session was not read", 2);
  return { schema: "aiterm.pty-observe-result.v1", session_id: name, exists,
    launch_id: exists ? tryLoadAgentMetadata(name)?.launch_id ?? null : null };
}

/** Internal lifecycle worker; not an MCP input route and never creates an effect scope. */
export async function checkAgentIdle(expectedInput: ExecutionLaunch, expectedAnchor?: string, immediate = false): Promise<IdleCheckResult> {
  const expected = executionLaunchSchema.parse(expectedInput), name = expected.session_id;
  assertExecutionContext(name);
  assertExecutionResumeSupported();
  const minutes = idleMinutes();
  let captured: AgentMetadata | null = null;
  let pinned: { native_id: string; pane_pid: number } | null = null;
  let root: NativeProcessIdentity | null = null;
  let recipeDigest: string | null = null;
  let configurationScreen: string | null = null;
  let configurationStartedAt = 0;
  let initialNative: AgentResumeNative | null = null;
  let preparation: AgentLifecycle | null = null;
  let effectIssued = false;
  const metadata = () => {
    assertExecutionContext(name);
    const meta = loadAgentMetadata(name);
    if (meta.launch_id !== expected.launch_id) throw new ExecutionError("EXECUTION_STALE_GENERATION");
    if (captured && (!isDeepStrictEqual(meta.execution_native, captured.execution_native) || meta.kind !== captured.kind
      || meta.vendor_session_id !== captured.vendor_session_id || meta.agent_executable !== captured.agent_executable
      || meta.cwd !== captured.cwd || meta.model !== captured.model || meta.fast !== captured.fast))
      throw new ExecutionError("EXECUTION_STALE_GENERATION");
    return meta;
  };
  const native = () => {
    const sessions = observeExecutionNativeSessions(name);
    if (sessions.state !== "known") throw new Error("native_session_unconfirmed");
    const current = sessions.sessions.find(item => item.session_id === name);
    if (!current) return null;
    const pane = tmux("display-message", "-p", "-t", isWin ? `=${name}:` : current.native_id, "#{pane_pid}\t#{session_attached}\t#{window_activity}\t#{?session_last_attached,#{session_last_attached},0}");
    const fields = pane.stdout.trim().split("\t"), pid = Number(fields[0]), attached = Number(fields[1]);
    if (pane.code !== 0 || fields.length !== 4 || !Number.isSafeInteger(pid) || pid < 1
      || !/^\d+$/.test(fields[1]) || !Number.isSafeInteger(attached)) throw new Error("native_pane_unconfirmed");
    if (pinned && (current.native_id !== pinned.native_id || pid !== pinned.pane_pid)) throw new Error("native_pane_replaced");
    return { native_id: current.native_id, pane_pid: pid, attached: attached > 0,
      window_activity_at: /^\d+$/.test(fields[2]) ? Number(fields[2]) * 1000 : null,
      last_attached_at: /^\d+$/.test(fields[3]) ? Number(fields[3]) * 1000 : null };
  };
  const snapshot = (): IdleSeatSnapshot => {
    try { recordStartedSettings(name, metadata(), ""); } catch { /* unreadable: the seat stays unable to hibernate */ }
    const meta = metadata();
    captured ??= meta;
    const receipt = readAgentResumeNative(meta);
    if (initialNative && !isDeepStrictEqual(receipt, initialNative)) throw new Error("native_creation_changed");
    initialNative ??= receipt;
    if (receipt && !effectIssued) verifyAgentResumeNative(meta, receipt);
    if (meta.kind === "codex" && readAgentResumeTemplate(meta)?.state === "confirmed") bindCodexTranscriptSession(meta);
    if (isAcpMachineSeat(meta) && readAgentResumeTemplate(meta)?.state === "confirmed") bindAcpMachineSession(meta);
    const recipe = refreshAgentResumeRecipe(meta);
    const digest = recipe && agentResumeRecipeDigest(recipe);
    if (recipeDigest && digest !== recipeDigest) throw new Error("resume_recipe_changed");
    const lifecycle = readAgentLifecycle(meta);
    if (lifecycle && !preparation) throw new Error("lifecycle_already_recorded");
    // settleInterruptedStop (pty_list, pty_close, another hibernate call, maybe another process) may record hibernated once our stop's effect left no pane and no native.
    if (preparation && (!lifecycle || (lifecycle.state !== "stopping" && !(effectIssued && lifecycle.state === "hibernated")) || lifecycle.anchor !== preparation.anchor
      || lifecycle.recipe_digest !== preparation.recipe_digest || lifecycle.resume_proof_digest !== preparation.resume_proof_digest
      || lifecycle.socket !== preparation.socket)) throw new Error("lifecycle_changed");
    if (preparation?.resume_proof_digest && codexResumeProofDigest(readCodexResumeProof(meta)) !== preparation.resume_proof_digest)
      throw new Error("resume_proof_changed");
    const live = observeNativeSession(name), slot = native();
    if (slot && live.pane_process) {
      if (slot.pane_pid !== live.pane_process.pid) throw new Error("pane_identity_changed");
      if (root && !isDeepStrictEqual(root, live.pane_process)) throw new Error("pane_identity_changed");
      pinned ??= { native_id: slot.native_id, pane_pid: slot.pane_pid };
      root ??= live.pane_process;
    }
    if (!effectIssued && meta.execution_native && observeExecutionSessionGeneration(name).launch_id !== expected.launch_id)
      throw new Error("native_creator_unconfirmed");
    const done = isAcpMachineSeat(meta) ? latestAcpCompletion(meta, true) : latestAgentDoneEvent(meta);
    if (!effectIssued && done) recordAgentTurnEnd(meta, {
      ...done, at: Number.isFinite(Date.parse(done.at)) ? done.at : new Date().toISOString(),
    });
    const resumeReady = !!receipt && !!recipe && recipe.kind === meta.kind && recipe.vendor_session_id === meta.vendor_session_id
      && recipe.executable === meta.agent_executable && recipe.cwd === (meta.cwd ?? recipe.cwd)
      && recipe.model === meta.model && recipe.fast === meta.fast;
    if (resumeReady) recipeDigest ??= digest;
    const activity = readAgentActivity(meta);
    const settled = meta.kind === "claude" ? done !== null && readClaudeOperationMarker(meta) === null
      : meta.kind === "codex" ? done?.turn_id != null && done.turn_id === codexCompletedTurnId(meta) : agentTurnSettled(meta);
    return { launch_id: meta.launch_id, created_at: meta.created_at, vendor_session_id: meta.vendor_session_id,
      resume_ready: resumeReady, resume_needs_launch_values: !!recipe && recipeSecretNames(recipe).length > 0,
      native_configuration_confirmed: isClaudeMachine(meta) || isCodexMachine(meta)
        ? !!recipe && (effectIssued || machineSettingsConfirmed(meta, recipe))
        : configurationScreen !== null && (effectIssued || (slot?.last_attached_at != null && slot.last_attached_at < configurationStartedAt
          && configurationScreen === captureScreen(name, AGENT_TUI_READY_LINES))), activity, state: live.state, reason: live.reason,
      attached: slot?.attached ?? (effectIssued ? false : null), turn_settled: settled,
      untouched_resume: done === null && resumedUntouched(meta, activity),
      pending_child_deliveries: live.pending_child_deliveries,
      post_startup_process_count: live.activity.post_startup_process_count,
      background_tasks: live.activity.background_tasks,
      window_activity_at: slot?.window_activity_at ?? null,
      ...(immediate && meta.kind === "claude" ? { rate_limited_at: claudeRateLimitedAt(meta) } : {}) };
  };
  return checkIdleSeat({
    exclusive: body => withAgentSendLock(name, async () => {
      try {
        const before = snapshot();
        if (decideIdleSeat(before, Date.now(), minutes, expectedAnchor, immediate).reason === "native_configuration_unconfirmed") {
          const meta = metadata(), recipe = refreshAgentResumeRecipe(meta);
          configurationStartedAt = Math.floor(Date.now() / 1000) * 1000;
          if (recipe && await inspectAgentIdleSettings(name, meta, recipe)) configurationScreen = captureScreen(name, AGENT_TUI_READY_LINES);
        }
      } catch { configurationScreen = null; }
      return body();
    }, AGENT_SEND_UNSENT, false), now: Date.now, snapshot,
    begin: (_seat, anchor) => withExecutionPreparation(name, () => {
      const meta = metadata();
      if (!pinned || !root || !recipeDigest || readAgentLifecycle(meta)) throw new Error("idle_preparation_unconfirmed");
      const proof = meta.kind === "codex" ? captureCodexResumeProof(meta) : null;
      preparation = { schema: "aiterm.agent-lifecycle.v1", launch_id: meta.launch_id, state: "stopping", socket: SOCK,
        at: new Date().toISOString(), anchor, native_id: pinned.native_id, pane: root, recipe_digest: recipeDigest,
        ...(proof ? { resume_proof_digest: codexResumeProofDigest(proof) } : {}) };
      writeAgentLifecycle(meta, preparation);
    }),
    stop: async (verify, didIssue) => {
      if (!root) throw new Error("pane_identity_unavailable");
      const stopped = await stopProcessTree(root, verify, {
        read: () => readRuntimeProcesses(true), now: () => performance.now(), pause: sleep,
        prepare: body => withExecutionPreparation(name, body),
        signal: (target, signal, group) => {
          beforeExecutionEffect(name);
          didIssue(); effectIssued = true;
          signalRuntimeProcess(target, signal, group);
        },
        signalMany: (items, signal) => {
          beforeExecutionEffect(name);
          didIssue(); effectIssued = true;
          signalRuntimeProcesses(items, signal);
        },
      });
      if (!stopped) return false;
      return withExecutionPreparation(name, () => {
        metadata(); verify();
        const remaining = native();
        if (remaining) {
          if (!initialNative) throw new Error("native_creation_unconfirmed");
          const proof = initialNative;
          withNativeSessionTarget(proof, () => verifyAgentResumeNative(metadata(), proof, expected.launch_id, true), () => {
            bindExecutionNativeTarget(name, remaining.native_id);
            beforeExecutionEffect(name);
            didIssue(); effectIssued = true;
            if (tmux("kill-session", "-t", remaining.native_id).code !== 0) throw new Error("native_close_unconfirmed");
          }, true);
        }
        return native() === null;
      });
    },
    finish: (_seat, anchor) => withExecutionPreparation(name, () => {
      const meta = metadata(), current = readAgentLifecycle(meta);
      if (native() !== null || !current || !["stopping", "hibernated"].includes(current.state) || current.anchor !== anchor
        || current.recipe_digest !== recipeDigest || !preparation) throw new Error("idle_finish_unconfirmed");
      if (current.state === "stopping") writeAgentLifecycle(meta, { ...preparation, state: "hibernated", at: new Date().toISOString() });
    }),
    cancel: (_seat, anchor) => withExecutionPreparation(name, () => cancelAgentStopping(metadata(), anchor)),
    record: result => {
      if (tryLoadAgentMetadata(name)?.launch_id === expected.launch_id)
        writeJson0600(agentMetadataPath(name, expected.launch_id).replace(/\.agent\.json$/, ".idle-check.json"), result);
    },
  }, expected.launch_id, minutes, expectedAnchor, immediate);
}

/** The rate_limited API error that ended the turn after the last input, as the wait result classifies it. */
function claudeRateLimitedAt(meta: AgentMetadata): string | null {
  const input = Date.parse(readAgentActivity(meta).last_input_at ?? "");
  const error = Number.isFinite(input) ? claudeApiErrorAfter(meta, input) : null;
  return error?.at && claudeFailureCategory(error) === "rate_limited" ? error.at : null;
}

const HIBERNATE_BUSY_REASONS = new Set(["turn_running", "turn_end_unconfirmed", "input_without_turn_end",
  "child_delivery_pending_or_unknown", "background_work_or_unknown"]);

/** pty_close with hibernate: stop the seat now through the idle lifecycle, keeping its conversation for resume. */
export async function hibernateAgentSession(name: string): Promise<{ schema: "aiterm.pty-close-result.v1"; session_id: string; outcome: "hibernated" }> {
  assertSessionName(name);
  const meta = loadAgentMetadata(name);
  const done = { schema: "aiterm.pty-close-result.v1" as const, session_id: name, outcome: "hibernated" as const };
  // Hibernated by an earlier call (a caller that gave up on the first one asks again): the same answer, nothing to stop.
  const hibernated = () => { const seen = observeSession(name); return seen.state === "hibernated" && seen.launch_id === meta.launch_id; };
  // An interrupted stop that already took effect: the seat is hibernated, nothing is left to stop.
  if (settleInterruptedStop(meta) || hibernated()) return done;
  const result = await checkAgentIdle({ session_id: name, launch_id: meta.launch_id }, undefined, true);
  // Another call finished the stop while this one waited for the seat's send lock.
  if (result.outcome === "hibernated" || hibernated()) return done;
  // Killing a running turn or its background work loses that work; the caller asks again at the turn end.
  if (HIBERNATE_BUSY_REASONS.has(result.reason)) throw new AitermError(`AGENT_BUSY: ${result.reason}: The seat was not hibernated because it is working.`, 2);
  if (result.outcome === "unconfirmed") throw new AitermError(`AGENT_HIBERNATE_UNCONFIRMED: ${result.reason}: Stopping has begun, but completion of hibernation cannot be confirmed.`, 2);
  throw new AitermError(`AGENT_HIBERNATE_UNAVAILABLE: ${result.reason}: The seat was not hibernated.`, 2);
}

/** One clock tick; native completion is refreshed even when no parent is waiting for the turn. */
export async function serviceAgentIdleClock(expectedInput: ExecutionLaunch, token?: string): Promise<IdleCheckResult> {
  const expected = executionLaunchSchema.parse(expectedInput), name = expected.session_id;
  assertExecutionContext(name);
  const clock = await withAgentSendLock(name, async () => {
    const meta = loadAgentMetadata(name);
    if (meta.launch_id !== expected.launch_id) throw new ExecutionError("EXECUTION_STALE_GENERATION");
    return readAgentIdleClock(meta);
  });
  if (token !== undefined && (clock?.token !== token || !isAgentIdleClockOwner(clock)))
    return { outcome: "skipped", reason: "superseded_timer", anchor: null, due_at: null, stalled: false };
  const result = await checkAgentIdle(expected, token === undefined ? undefined : clock?.anchor ?? undefined);
  await withAgentSendLock(name, async () => {
    const meta = loadAgentMetadata(name);
    if (meta.launch_id !== expected.launch_id) return;
    const deadline = idleClockDeadline(result, Date.now());
    if (deadline === null || readAgentLifecycle(meta) || (!["claude", "codex"].includes(meta.kind) && !isAcpMachineSeat(meta))) {
      retireAgentIdleClock(meta, token); return;
    }
    await armAgentIdleClock(meta, result.anchor, deadline, token);
  });
  return result;
}

/** Only public list/launch entries sweep; internal observation must never recurse into an idle check. */
const IDLE_SWEEP_MIN_INTERVAL_MS = 5000;
let lastIdleSweepAt = 0;
export async function maintainAgentIdleClocks(): Promise<void> {
  if (!AGENT_IDLE_ENABLED) return;
  // Every pty_list swept (tmux, a process read, a spawn per seat without a clock) on the one main thread: a clock owner is gone for
  // minutes at a time, so one sweep per few seconds loses nothing (a496e).
  if (Date.now() - lastIdleSweepAt < IDLE_SWEEP_MIN_INTERVAL_MS) return;
  lastIdleSweepAt = Date.now();
  // Only seats with a live terminal session: a hibernated, closed or dead seat retires its clock at once, so requesting
  // one on every list started a checker process per such seat per call (2026-11-11: ~30 per pty_list on the BellTeam host).
  let live: Set<string>;
  try {
    const listed = tmux("list-sessions", "-F", "#{session_name}");
    if (listed.code !== 0) return;
    live = new Set(listed.stdout.split(/\r?\n/).filter(Boolean));
  } catch { return; } // no usable tmux here: no live seat to time, and the list call itself must not fail
  const seats: { session: string; launchId: string }[] = [];
  for (const name of savedAgentSessionNames()) {
    if (!live.has(name)) continue;
    try {
      const meta = loadAgentMetadata(name);
      if (["claude", "codex"].includes(meta.kind)) seats.push({ session: name, launchId: meta.launch_id });
    } catch { process.stderr.write("aiterm: idle_clock_sweep_unconfirmed\n"); }
  }
  requestAgentIdleClocks(seats, { sweep: true });
}

/** Private guarded-runtime read. Legacy metadata without an original native
 * creator stamp remains a present but unverified generation, never enrolled
 * from a current same-name PID or cached vendor session.
 */
export function observeExecutionSessionGeneration(name: string): Pick<SessionObservation, "schema" | "session_id" | "exists" | "launch_id"> {
  assertSessionName(name);
  const result = (exists: boolean, launch_id: string | null) => ({ schema: "aiterm.pty-observe-result.v1" as const,
    session_id: name, exists, launch_id });
  const before = observeExecutionNativeCreationScope();
  if (before.state !== "known") throw new ExecutionError("EXECUTION_UNCONFIRMED");
  const native = before.sessions.find(value => value.session_id === name);
  if (!native) return result(false, null);
  const meta = tryLoadAgentMetadata(name) ?? readExecutionAuthMetadata(name), proof = meta?.execution_native;
  if (!meta || !proof || !before.server || proof.native_id !== native.native_id
    || !isDeepStrictEqual(proof.server, before.server)) return result(true, null);
  const after = observeExecutionNativeCreationScope(), last = tryLoadAgentMetadata(name) ?? readExecutionAuthMetadata(name);
  if (after.state !== "known" || !isDeepStrictEqual(after.server, proof.server)
    || after.sessions.find(value => value.session_id === name)?.native_id !== proof.native_id
    || last?.launch_id !== meta.launch_id || !isDeepStrictEqual(last?.execution_native, proof)) return result(true, null);
  return result(true, meta.launch_id);
}

/** Only native-stamped authentication PTYs qualify for host auth input. */
export function observeExecutionAuthSessionGeneration(name: string): ReturnType<typeof observeExecutionSessionGeneration> {
  const current = observeExecutionSessionGeneration(name), meta = readExecutionAuthMetadata(name);
  return { ...current, launch_id: current.launch_id && current.launch_id === meta?.launch_id && !tryLoadAgentMetadata(name)
    ? current.launch_id : null };
}
/** Allocate only a terminal name. The serving RPC then reserves it and the
 * actual native creation receipt supplies its identity; no existing seat is enrolled. */
export function selectExecutionAuthSessionName(): string { return "auth-" + randomBytes(12).toString("hex"); }

/** Read-only proof for reconciling a created, empty launch. Inspect raw prompt
 * state: legacy/default normalization must never prove that input was absent. */
export function observeExecutionCreatedLaunch(target: ExecutionLaunch): unknown {
  return observeEmptyCreatedLaunch(target, true);
}
/** Explicit management close only. No generation enrollment or acceptance of
 * the failed launch; an unknown/missing harness proof remains a refusal. */
export function observeExecutionExitedCreatedLaunch(target: ExecutionLaunch): unknown {
  return observeEmptyCreatedLaunch(target, false);
}
function observeEmptyCreatedLaunch(target: ExecutionLaunch, alive: boolean): unknown {
  target = executionLaunchSchema.parse(target);
  const unknown = () => { throw new ExecutionError("EXECUTION_UNCONFIRMED"); };
  const generation = () => {
    const value = observeExecutionSessionGeneration(target.session_id);
    if (!value.exists || value.launch_id !== target.launch_id) unknown();
  };
  const read = () => {
    let raw: Record<string, unknown>;
    try { raw = JSON.parse(fs.readFileSync(agentMetadataPath(target.session_id, target.launch_id), "utf8")); }
    catch { return unknown(); }
    const proof = executionNativeBindingSchema.safeParse(raw.execution_native);
    if (raw.aiterm_session !== target.session_id || raw.launch_id !== target.launch_id
      || raw.initial_prompt !== "none" || raw.initial_prompt_delivery != null || !proof.success) return unknown();
    return proof.data;
  };
  generation();
  const native = read(), live = observeSession(target.session_id);
  if (live.launch_id !== target.launch_id || live.harness_alive !== alive
    || (alive ? live.harness_process === null || live.state !== "idle"
      : live.harness_process !== null || live.state !== "dead" || live.reason !== "harness_exited")) unknown();
  generation();
  if (!isDeepStrictEqual(read(), native)) unknown();
  return { target, native, initial_prompt: "none", initial_prompt_delivery: null, harness_alive: alive, ready: alive };
}

/** Private source-provenance snapshot. It deliberately omits screen, argv,
 * environment and cached vendor_session_id. No public tool is added. The
 * consumer proves its native serving MCP process descends from this unique
 * harness in this same process table, and separately verifies the endpoint.
 */
export function observeExecutionParentProcess(name: string): unknown {
  assertSessionName(name);
  return readExecutionParentProcess(name, {
    present: () => nativeSessionExists(name),
    metadata: () => tryLoadAgentMetadata(name),
    pane: () => tmux("display-message", "-p", "-t", name, "#{pane_pid}\t#{pane_dead}"),
    processes: readRuntimeProcesses,
    select: (meta, rows, pid) => ({ harness: agentHarness(meta.kind), processes: selectHarnessProcesses(meta, rows, processSubtree(rows, pid)) }),
  });
}

// 最後の席を閉じた直後は、serverが自分の片付けを終える前に一覧を読むと「server exited unexpectedly」で返る
// （macOS、2026-10-23の全体試験で2件。「no server running」になるのは片付けの後）。一覧は読むだけの観測なので、
// この文言の時だけ短い間を置いて読み直す。読み直しても分からなければ、今までどおり誤りで返す（空へ丸めない）。
const SESSION_LIST_EXITING_RETRY_MS = 500;
const SESSION_LIST_EXITING_POLL_MS = 20;
const SESSION_LIST_SERVER_EXITING_RE = /server exited unexpectedly/i;

/** The native session rows, unenriched (each is [name, command, attached, width, height]), and on Windows the names whose
 * server was not read. */
function listNativeSessionRows(runTmux: typeof tmux = tmux): { rows: string[][]; unread: string[] } {
  const list = () => runTmux("list-sessions", "-F", "#{session_name}\t#{pane_current_command}\t#{session_attached}\t#{window_width}\t#{window_height}");
  for (let attempt = 1; ; attempt++) {
    let r = list();
    for (const deadline = performance.now() + SESSION_LIST_EXITING_RETRY_MS;
      r.code !== 0 && SESSION_LIST_SERVER_EXITING_RE.test(r.stderr) && performance.now() < deadline;) {
      pauseSync(SESSION_LIST_EXITING_POLL_MS);
      r = list();
    }
    if (r.code !== 0 && !/no server running|No such file or directory/i.test(r.stderr))
      throw new AitermError("Cannot get the session list: " + r.stderr.trim(), 2);
    // Not trim(): a blank first name must stay a blank column, not shift the next one into its place.
    let lines = r.code === 0 ? r.stdout.split(/\r?\n/) : [];
    if (lines.at(-1) === "") lines.pop();
    // psmux prints a blank row for a server it could not read; that name is found in its registry instead.
    if (hasPsmuxRegistry()) lines = lines.filter(Boolean);
    const rows = lines.map(line => line.split("\t"));
    // tmux 3.7+ blanks the rest of a format that ran past its 100 ms budget: a blank or cut row is unread, never absent.
    if (rows.every(row => row.length === 5 && row[0] && row.slice(2).every(value => /^\d+$/.test(value)))) {
      for (const [name] of rows) assertSessionName(name);
      return { rows, unread: unreadPsmuxSessions(rows.map(row => row[0])) };
    }
    if (attempt >= 4) throw new PaneReadFailure("Cannot get the session list: a row was not read", 2);
    pauseSync(50);
  }
}

/** Same listing and failure as pty_list, without loading every seat's metadata: one seat's existence check stays one
 * tmux call (2026-11-11: per-seat full lists made a CurrentWork pty_list take 10-27 s for ~140 members). */
/**
 * Why a parent delivery's local child can no longer complete its boundary (parent-delivery.md), or null while it still can
 * or when this cannot be told (tmux unreadable). Replaced launch, missing record, hibernated, or vanished native.
 */
export function deliveryChildGone(boundary: { session_id: string; launch_id: string; remote?: unknown }): string | null {
  if (boundary.remote) return null;
  try {
    const meta = tryLoadAgentMetadata(boundary.session_id);
    if (!meta) return "child_missing";
    if (meta.launch_id !== boundary.launch_id) return "child_replaced";
    const state = agentDormantState(meta);
    if (state === "hibernated") return "child_hibernated";
    return state === null && !nativeSessionExists(boundary.session_id) ? "child_vanished" : null;
  } catch { return null; }
}

// ---------------------------------------------------------------- saved-session retention (p12, diagrams/lifecycle-states.dot)

const SAVED_SESSION_GRACE_DAYS = 3;
const SAVED_SESSION_SWEEP_MIN_INTERVAL_MS = 300_000;
const SAVED_SESSION_SWEEP_BATCH = 50;
let lastSavedSessionSweepAt = 0;

/** Dormant saved names (no tmux session; hibernated or vanished) that no one will address again: a newer non-fork seat of the same
 * cwd/harness/parent replaced them, or they are past Claude's own transcript retention. Oldest first. A name that is not clearly
 * dormant and readable is never listed. */
export function savedSessionRetirees(live: ReadonlySet<string>, now = Date.now()): { name: string; launch_id: string; torn?: true }[] {
  return withEnsuredStateRoot(() => savedSessionRetireesIn(live, now));
}
function savedSessionRetireesIn(live: ReadonlySet<string>, now: number): { name: string; launch_id: string; torn?: true }[] {
  const seats: { name: string; launch_id: string; created: number; idle: number; key: string | null; dormant: boolean; fork: boolean }[] = [];
  for (const name of savedAgentSessionNames()) {
    try {
      const meta = tryLoadAgentMetadata(name);
      const created = meta ? Date.parse(meta.created_at) : NaN;
      if (!meta || !Number.isFinite(created)) continue;
      const state = live.has(name) ? "live" : agentDormantState(meta);
      const dormant = state === "hibernated" || state === null;
      const idle = !dormant ? 0 : Math.max(created, Date.parse(readAgentLifecycle(meta)?.at ?? "") || 0,
        Date.parse((() => { try { return readAgentActivity(meta).last_input_at; } catch { return null; } })() ?? "") || 0);
      seats.push({ name, launch_id: meta.launch_id, created, idle, dormant: dormant && !live.has(name), fork: Boolean(meta.fork_of),
        key: meta.cwd ? JSON.stringify([meta.cwd, agentHarness(meta), meta.parent_session_id ?? null]) : null });
    } catch { /* unreadable: keep it */ }
  }
  const newest = new Map<string, number>();
  for (const s of seats) if (s.key && !s.fork) newest.set(s.key, Math.max(newest.get(s.key) ?? 0, s.created));
  const day = 86_400_000;
  return seats.filter(s => s.dormant && now - s.idle >= SAVED_SESSION_GRACE_DAYS * day
    && (now - s.idle >= FORK_SOURCE_DAYS * day || (s.key !== null && (newest.get(s.key) ?? 0) > s.created)))
    .sort((a, b) => a.idle - b.idle).map(s => ({ name: s.name, launch_id: s.launch_id })).concat(tornHibernatedRetirees(live, now));
}

/** Names that have lifecycle records but no agent record (savedAgentSessionNames() lists agent records only), dormant past the grace period. */
function tornHibernatedRetirees(live: ReadonlySet<string>, now: number): { name: string; launch_id: string; torn: true }[] {
  const dir = existingAgentsDir();
  if (!dir) return [];
  const found = new Map<string, { launch_id: string; at: number }>();
  try {
    for (const file of fs.readdirSync(dir)) {
      const match = /^([A-Za-z0-9_-]{1,64})\.([a-f0-9]{32})\.lifecycle\.json$/.exec(file);
      if (!match || live.has(match[1])) continue;
      let at = 0;
      try {
        const full = path.join(dir, file), text = fs.readFileSync(full, "utf8");
        at = isEmptyRecord(text) ? fs.statSync(full).mtimeMs : Date.parse(JSON.parse(text).at) || 0;
      } catch { continue; }
      const seen = found.get(match[1]);
      if (!seen || at > seen.at) found.set(match[1], { launch_id: match[2], at });
    }
  } catch { return []; }
  return [...found].filter(([name, { at }]) => now - at >= SAVED_SESSION_GRACE_DAYS * 86_400_000 && isTornHibernatedRecord(name))
    .map(([name, { launch_id }]) => ({ name, launch_id, torn: true as const }));
}

/** Machine-seat files under a name that has no record and no native seat: nothing will read them again.
 * A launching seat has its native session and agent record before its host writes the first file. */
function removeUnownedMachineFiles(live: ReadonlySet<string>): void {
  const dir = existingAgentsDir();
  if (!dir) return;
  try {
    const owned = new Set(live);
    const machine: [string, string][] = [];
    for (const file of fs.readdirSync(dir)) {
      const name = file.slice(0, file.indexOf("."));
      if (/\.(?:agent|lifecycle|resume-attempt)\.json$/.test(file)) owned.add(name);
      else if (isMachineSeatArtifact(file.replace(/\.tmp$/, ""))) machine.push([name, file]);
    }
    for (const [name, file] of machine) if (!owned.has(name)) fs.rmSync(path.join(dir, file), { force: true });
  } catch { /* the next sweep tries again */ }
}

/** Closes the retirees' records the way pty_close does (fork-source kept 30 days, ADR 0140), each under its seat's send lock after a recheck. */
export async function retireSavedAgentSessions(live: ReadonlySet<string>, o: { now?: number; limit?: number } = {}): Promise<string[]> {
  removeUnownedMachineFiles(live);
  const retired: string[] = [];
  for (const { name, launch_id, torn } of savedSessionRetirees(live, o.now).slice(0, o.limit ?? SAVED_SESSION_SWEEP_BATCH)) {
    if (torn) {
      // No agent record to pin a generation to: take the seat lock, then re-prove the record is torn and the native seat is known absent.
      const token = tryCreateOwnedLock(agentSendLockPath(name));
      if (!token) continue;
      try {
        if (!live.has(name) && nativeKnownAbsent(name) && !tryLoadAgentMetadata(name) && isTornHibernatedRecord(name)) { cleanupAgentState(name); retired.push(name); }
      } catch { /* the next sweep decides again */ } finally { releaseOwnedLock(agentSendLockPath(name), token); }
      continue;
    }
    try {
      await withAgentSendLock(name, async () => {
        const meta = tryLoadAgentMetadata(name); // same generation, still dormant: a resume or close that raced us changes one of these
        const state = meta && agentDormantState(meta);
        if (meta?.launch_id === launch_id && !live.has(name) && (state === "hibernated" || state === null)) { cleanupAgentState(name); retired.push(name); }
      }, undefined, false); // no pin: a vanished seat must not be adopted and resumed just to be retired
    } catch { /* lock busy or a close raced: the next sweep decides again */ }
  }
  return retired;
}

/**
 * Removes a machine seat's stream, input and state files of launches older than the one before the current one. Anything unsure
 * (no generation pointer, an unfinished or failed resume, a live waiter) keeps them. The caller owns the seat's send admission.
 */
export function pruneMachineGenerations(name: string, files?: readonly string[]): void {
  const dir = existingAgentsDir();
  const generation = dir ? readAgentGeneration(name) : null;
  if (!dir || !generation) return;
  // Before the pointer moves, a resume in flight is recorded on the current launch; after it, on the previous one.
  for (const launch_id of [generation.launch_id, generation.previous_launch_id]) {
    const attempt = launch_id ? readAgentResumeAttempt({ aiterm_session: name, launch_id }) : null;
    if (attempt && attempt.state !== "ready") return;
  }
  for (const file of files ?? agentFilesOf(dir, name)) {
    const launch_id = file.slice(name.length + 1, name.length + 33);
    if (!LAUNCH_ID_RE.test(launch_id) || file[name.length + 33] !== "." || !isMachineSeatArtifact(file)) continue;
    if (launch_id === generation.launch_id || launch_id === generation.previous_launch_id) continue;
    const lock = agentWaitLockPath(name, launch_id);
    if (fs.existsSync(lock) && probeWaitLock(lock).live) continue; // probeWaitLock alone reads a missing lock as a fresh one
    fs.rmSync(path.join(dir, file), { force: true });
  }
}

async function pruneSavedMachineGenerations(): Promise<void> {
  const dir = existingAgentsDir();
  if (!dir) return;
  // One directory read for the whole sweep: re-reading it per seat stalled the server for seconds on a store with many generations.
  const buckets = new Map<string, string[]>();
  try {
    for (const file of fs.readdirSync(dir)) {
      const dot = file.indexOf(".");
      if (dot <= 0) continue;
      const key = file.slice(0, dot), list = buckets.get(key);
      if (list) list.push(file); else buckets.set(key, [file]);
    }
  } catch { return; }
  for (const name of savedAgentSessionNames()) {
    const files = buckets.get(name) ?? [];
    // Only launches older than the current and the previous one are removed, so a seat needs three distinct launches to have any.
    const launches = new Set<string>();
    for (const file of files) if (file[name.length + 33] === "." && isMachineSeatArtifact(file) && LAUNCH_ID_RE.test(file.slice(name.length + 1, name.length + 33))) launches.add(file.slice(name.length + 1, name.length + 33));
    if (launches.size < 3) continue;
    try {
      await withSeatFilesListed(dir, name, files, async () => {
        if (isMachineSeat(tryLoadAgentMetadata(name))) await withAgentSendLock(name, async () => pruneMachineGenerations(name, files), undefined, false);
      });
    } catch { /* lock busy or unreadable records: the next sweep decides again */ }
  }
}

/** pty_list entry: a bounded, rate-limited retirement. An unreadable tmux list retires nothing (the live set is unknown). */
export async function maintainSavedAgentSessions(): Promise<void> {
  if (!AGENT_IDLE_ENABLED || Date.now() - lastSavedSessionSweepAt < SAVED_SESSION_SWEEP_MIN_INTERVAL_MS) return;
  lastSavedSessionSweepAt = Date.now();
  await pruneSavedMachineGenerations();
  try {
    const native = observeExecutionNativeSessions();
    if (native.state !== "known") return;
    await retireSavedAgentSessions(new Set([...native.sessions.map(row => row.session_id), ...native.unread ?? []]));
  } catch { process.stderr.write("aiterm: saved_session_retention_unconfirmed\n"); }
}

/** Throws when the session could not be read: unread is never absent. */
function nativeSessionExists(name: string): boolean {
  const native = observeExecutionNativeSessions(name);
  if (native.state !== "known") throw new PaneReadFailure("Cannot get the session list: a session was not read", 2);
  return native.sessions.some(row => row.session_id === name);
}

function listNativeSessionsResult(envKeys: string[] = [], runTmux: typeof tmux = tmux): {
  schema: "aiterm.pty-list-result.v1"; observed_at: string; sessions: ListedSession[]; unreadable_sessions: string[];
} {
  for (const key of envKeys) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new AitermError("Invalid environment variable name in env_keys", 2);
  }
  const sessions: ListedSession[] = [];
  const { rows, unread } = listNativeSessionRows(runTmux);
  for (const [name, command, attached, width, height] of rows) {
    const environment: Record<string, string | null> = {};
    const meta = tryLoadAgentMetadata(name);
    const registered = envKeys.length ? registeredSessionEnvironment(name) : null;
    // A resumed seat's values never enter the multiplexer (its argv is listable): answer them from the 0600 saved recipe.
    const saved = envKeys.length && meta?.resumed_from ? readAgentResumeRecipe(meta)?.environment : undefined;
    for (const key of envKeys) {
      if (saved && key in saved) {
        environment[key] = isSecretEnvName(key) ? null : saved[key];
        continue;
      }
      // sessionの表には開いたprocessの環境も入っている。返すのは名指しで登録した値だけ。
      if (registered && !registered.includes(key)) {
        environment[key] = null;
        continue;
      }
      const value = tmux("show-environment", "-t", name, key);
      if (value.code !== 0 && !/unknown variable|not found|not set/i.test(value.stderr))
        throw new AitermError("Cannot query session environment variables", 2);
      // psmuxは指定以外の内部キーも出すため、要求されたキーと完全一致した行だけを返す。
      const selected = value.stdout.split(/\r?\n/).find(entry => entry.startsWith(`${key}=`));
      environment[key] = selected === undefined ? null : selected.slice(key.length + 1);
    }
    sessions.push({ session_id: name, current_command: normalizePaneCommand(command), attached: Number(attached) > 0,
      width: Number(width), height: Number(height), harness: meta ? agentHarness(meta) : null,
      launch_id: meta?.launch_id ?? null,
      vendor_session_id: meta?.vendor_session_id ?? null, environment, ...claudeListedFields(meta) });
    listedMeta.set(sessions[sessions.length - 1], meta);
  }
  return { schema: "aiterm.pty-list-result.v1", observed_at: new Date().toISOString(), sessions, unreadable_sessions: unread };
}

/** The conversation a seat holds: its record, completed by Aiterm's own binding or host state. Throws when they disagree or cannot be read. */
function heldConversation(meta: AgentMetadata): string | null {
  const known = <T>(file: string, state: T | null): T | null => {
    if (state === null && fs.existsSync(file)) throw new AitermError("The seat's host state cannot be read", 2);
    return state;
  };
  const { aiterm_session: name, launch_id } = meta;
  const own = (isAcpMachineSeat(meta) ? known(agentAcpMachineFilePath(name, launch_id, "state"), readAcpMachineState(meta))?.session_id
    : isCodexMachine(meta) ? known(agentCodexMachineFilePath(name, launch_id, "state"), readCodexMachineState(meta))?.thread_id
    : meta.kind === "antigravity" ? antigravityBinding(meta)?.conversation_id : null) || null;
  if (own && meta.vendor_session_id && own !== meta.vendor_session_id) throw new AitermError("The seat's record and binding name different conversations", 2);
  return meta.vendor_session_id ?? own;
}

// The record each listed row was built from, so that the listing text does not read it again.
const listedMeta = new WeakMap<ListedSession, AgentMetadata | null>();

/** `vanished` is the public pty_list's view only: generation existence (observeSessionGeneration) and lineage keep native + dormant.
 * `all` (include:["vanished"]) is the complete list of held conversations: vanished seats of every harness, IDs checked against the bindings. */
export function listSessionsResult(envKeys: string[] = [], runTmux: typeof tmux = tmux, o: { vanished?: boolean; all?: boolean } = {}): ReturnType<typeof listNativeSessionsResult> {
  return withEnsuredStateRoot(() => listSessionsResultIn(envKeys, runTmux, o));
}
function listSessionsResultIn(envKeys: string[], runTmux: typeof tmux, o: { vanished?: boolean; all?: boolean }): ReturnType<typeof listNativeSessionsResult> {
  const result = listNativeSessionsResult(envKeys, runTmux);
  const present = new Map(result.sessions.map(row => [row.session_id, row]));
  const unread = new Set(result.unreadable_sessions);
  for (const name of savedAgentSessionNames()) {
    if (unread.has(name)) continue; // its server is alive or unknown: no "vanished" row
    // An unreadable record, or one a close removed after the readdir, drops only that seat; the list still answers (BugHub d90f8b67).
    const meta = tryLoadAgentMetadata(name);
    if (!meta) {
      // Not this pass's listing: it still holds a seat closed during the pass.
      if (fs.readdirSync(agentsDir()).some(file => file.startsWith(name + ".") && AGENT_RECORD_RE.test(file))) result.unreadable_sessions.push(name);
      continue;
    }
    try {
      const row = present.get(name);
      const vendor_session_id = o.all ? heldConversation(meta) : meta.vendor_session_id ?? null;
      if (row && o.all) row.vendor_session_id = vendor_session_id;
      const state = agentDormantState(meta);
      // A Claude seat whose native session is gone with no lifecycle (e.g. it vanished with the container) stays listed as
      // "vanished": its last_input_at/limit_end survive, and the next dispatch adopts and resumes it (adoptVanishedAgentNative).
      if (!state && (!(o.vanished || o.all) || row || (meta.kind !== "claude" && !o.all))) continue;
      const environment: Record<string, string | null> = Object.fromEntries(envKeys.map(key => [key, null]));
      let command: string = state ?? "vanished";
      const recipe = envKeys.length ? readAgentResumeRecipe(meta) : null;
      if (recipe?.kind === meta.kind && recipe.vendor_session_id === meta.vendor_session_id)
        for (const key of envKeys) environment[key] = isSecretEnvName(key) ? null : recipe.environment[key] ?? null;
      if (state === "hibernated") {
        try { confirmedAgentResumeRecipe(meta, readAgentLifecycle(meta)!); }
        catch { command = "unknown"; }
      }
      if (row) {
        row.environment = environment;
        continue;
      }
      const saved: ListedSession = { session_id: name, launch_id: meta.launch_id, current_command: command, attached: false, width: 0, height: 0,
        harness: agentHarness(meta), vendor_session_id, environment, ...claudeListedFields(meta) };
      result.sessions.push(saved);
      listedMeta.set(saved, meta);
    } catch (error) {
      // Only the public view names a seat with damaged records and goes on; admission reads must not take it for an absent one.
      if (!o.vanished && !o.all) throw error;
      result.unreadable_sessions.push(name);
    }
  }
  return result;
}

export function listSessions(result = listSessionsResult()): string {
  return withEnsuredStateRoot(() => listSessionsIn(result));
}
function listSessionsIn(result: ReturnType<typeof listSessionsResult>): string {
  if (result.sessions.length) {
    return result.sessions
      .map((session) => {
        const name = session.session_id;
        const line = `${name}\t${session.current_command}\t${session.attached ? "attached" : "detached"}\t${session.width}x${session.height}`;
        const meta = listedMeta.has(session) ? listedMeta.get(session) : tryLoadAgentMetadata(name);
        if (!meta) return line;
        const agent = [
          `agent=${meta.kind}`,
          `harness=${agentHarness(meta)}`,
          "agent_done=true",
          meta.write_scope === undefined ? null : `write_scope=${JSON.stringify(meta.write_scope)}`,
          meta.vendor_session_id ? `vendor_session_id=${meta.vendor_session_id}` : null,
        ]
          .filter(Boolean)
          .join(" ");
        return `${line}\t${agent}`;
      })
      .join("\n");
  }
  return "(no sessions)";
}

/** Existing agent lineage is enough to forward a stop from leaves to parent.
 * This reads ordinary session metadata and never opens the execution graph. */
export function agentSessionChildren(): { parent: string; child: string }[] {
  const listed = listSessionsResult();
  // An unread seat is not absent: the stop tries it and reports failed if it still cannot be read.
  return [...listed.sessions.map(row => row.session_id), ...listed.unreadable_sessions].flatMap(session_id => {
    const parent = tryLoadAgentMetadata(session_id)?.parent_session_id;
    return parent ? [{ parent, child: session_id }] : [];
  });
}

// factory diagnostics 用の安全な状態語彙。通常の未設定と、状態を安全に確定できない失敗を混同しない。
export type DiagnosticStatus = "ready" | "not_applicable" | "unverified";

/**
 * `pty_list` 相当を read-only に照会し、内容を返さず session 件数だけを返す。
 * session 名・前面コマンド・PTY 出力を診断応答へ持ち出さないため、factory が安全に readiness を
 * 見られる。socket 不在は「セッション未設定」であって障害ではない。
 */
export function readOnlyPtyListDiagnostic(runTmux: typeof tmux = readOnlyTmuxList, detailed = false): {
  status: DiagnosticStatus; session_count: number | null;
  reason_code?: "listed" | "socket_absent" | PtyDiagnosticFailure;
} {
  const result = (status: DiagnosticStatus, session_count: number | null,
    reason_code: "listed" | "socket_absent" | PtyDiagnosticFailure) =>
    detailed ? { status, session_count, reason_code } : { status, session_count };
  try {
    const r = runTmux("list-sessions", "-F", "#{session_name}");
    if (r.code === 0 && r.stderr.trim() === "") {
      return result("ready", r.stdout.split(/\r?\n/).filter(Boolean).length, "listed");
    }
    if (absentExecutionServer(r)) {
      return result("not_applicable", null, "socket_absent");
    }
    if (r.code === 1 && r.stdout.trim() === "" && [
      `error connecting to ${SOCK} (Permission denied)`, `failed to connect to ${SOCK}: Permission denied`,
      `error connecting to ${SOCK} (Operation not permitted)`,
    ].includes(r.stderr.trim())) return result("unverified", null, "permission_denied");
  } catch (error) {
    return result("unverified", null, error instanceof PtyDiagnosticError ? error.reasonCode : "native_failure");
  }
  return result("unverified", null, "native_failure");
}

/** 別processが待機中・送信中のsessionは閉じない。閉じる前の操作（下のClaude Codeへの終了の鍵）より先に確かめる。 */
function assertSessionClosable(name: string): void {
  {
    // 別プロセスの待機は in-memory Set に映らない。生きた file lock があれば close で state を消さない
    const foreign = liveWaitLocks(name);
    if (foreign.length > 0) {
      const d = foreign[0];
      throw new AitermError(
        `Cannot close agent session '${name}' because another process${d.pid != null ? ` (pid ${d.pid})` : ""} is waiting for agent_done`,
        2,
      );
    }
  }
  {
    const sending = liveSendLocks(name);
    if (sending.length > 0) {
      const d = sending[0];
      throw new AitermError(
        `Cannot close session '${name}' because another process${d.pid != null ? ` (pid ${d.pid})` : ""} is sending`,
        2,
      );
    }
  }
}

// Windowsのpsmuxは、sessionを止める時に画面のprocessへ切断の合図を送らない（POSIXのtmuxはSIGHUPを送り、Claude Codeは
// 片付けて終わる）。合図なしで止められたClaude Codeは、会話終了のhook（SessionEnd）を走らせない。
// 止める前に、Claude Codeへ自分で終わる機会を与える（ADR 0100）。
// 動いている番を止めた後、入力待ちに戻るのを待つ上限。
const CLAUDE_EXIT_INTERRUPT_WAIT_MS = 1500;
// 終了の受付（「Press Ctrl-C again to exit」）は短い。実物では、間が0.3〜0.7秒の2回は通り、2.2秒の2回は切れた。
const CLAUDE_EXIT_KEY_GAP_MS = 200;
// 2回目の後、会話終了のhookを走らせて終わるのを待つ上限。実物（fox）では、hookが走ったのは2回目の約1秒後で、processはその
// 0.2〜0.3秒後に終わった。hookが遅い端末でも走り切れるように、余りを取る。
const CLAUDE_EXIT_WAIT_MS = 4000;
const CLAUDE_EXIT_POLL_MS = 100;

export interface ClaudeExitSteps {
  /** 画面が、入力欄の見える入力待ちか。 */
  idle(): boolean;
  /** C-cを1回送る。 */
  interrupt(): void;
  /** Claude Codeのprocessがまだ居るか。 */
  alive(): boolean;
  pause(ms: number): void;
  now(): number;
}

/**
 * Claude Codeへ終了を頼む鍵と待ちの順番。
 * 入力待ちでない席（動いている番など）へは、先にC-cを1回送って入力待ちに戻るのを待つ（そのC-cは番を止めるのに使われ、
 * 終了の受付にならない）。その後、C-cを間を空けずに2回送り、processが終わるのを待つ。
 * 終わらなかった時も、呼ぶ側は今までどおりsessionを止める。
 */
export function requestClaudeExit(steps: ClaudeExitSteps): "exited" | "still_running" {
  if (!steps.idle()) {
    steps.interrupt();
    const until = steps.now() + CLAUDE_EXIT_INTERRUPT_WAIT_MS;
    while (!steps.idle() && steps.now() < until) steps.pause(CLAUDE_EXIT_POLL_MS);
  }
  steps.interrupt();
  steps.pause(CLAUDE_EXIT_KEY_GAP_MS);
  steps.interrupt();
  const until = steps.now() + CLAUDE_EXIT_WAIT_MS;
  for (;;) {
    if (!steps.alive()) return "exited";
    if (steps.now() >= until) return "still_running";
    steps.pause(CLAUDE_EXIT_POLL_MS);
  }
}

let claudeExitBeforeCloseTestOverride: boolean | null = null;
/** 試験用: POSIXでも、閉じる前にClaude Codeへ終了を頼む（nullで既定へ戻す）。 */
export function __testSetClaudeExitBeforeClose(value: boolean | null): void {
  claudeExitBeforeCloseTestOverride = value;
}

/**
 * 閉じる席がWindowsのClaude Codeで、processが生きている時だけ、止める前に終了を頼む。
 * 待ちは同期のまま（最大で数秒）。待つ間にほかの呼び出しを通すと、閉じかけの席へ送信が入る。
 * 席の観測や鍵の送信に失敗した時は、何もせずに今までどおり止める（閉じる事を妨げない）。
 */
function letClaudeExitBeforeClose(name: string): void {
  if (!(claudeExitBeforeCloseTestOverride ?? isWin)) return;
  try {
    if (tryLoadAgentMetadata(name)?.kind !== "claude" || !sessionExists(name)) return;
    const seen = observeSession(name);
    if (seen.harness_alive !== true) return;
    const harness = seen.harness_process;
    const pause = new Int32Array(new SharedArrayBuffer(4));
    requestClaudeExit({
      idle: () => agentPaneObservation("claude", captureScreen(name, AGENT_TUI_READY_LINES)).state === "idle",
      interrupt: () => { tmux("send-keys", "-t", name, "C-c"); },
      // processが1つに決まらない席は、席の観測で見る（Windowsではprocessの一覧を引くので遅い）。
      alive: () => harness ? isPidAlive(harness.pid) : observeSession(name).harness_alive === true,
      pause: ms => { Atomics.wait(pause, 0, 0, ms); },
      now: () => performance.now(),
    });
  } catch { /* 終了を頼めなかった席は、今までどおり止める */ }
}

/** Every file and in-memory record of a session whose native terminal is gone. */
function removeSessionState(name: string): void {
  for (const p of [logpath(name), offsetpath(name), lastcmdpath(name), markpath(name), sendLockPath(name)]) {
    try {
      fs.unlinkSync(p);
    } catch {
      /* noop */
    }
  }
  cleanupAgentSendLock(name);
  cleanupAgentState(name);
  authEchoed.delete(name);
  agentLaunchLines.delete(name);
}

function closeSessionInternal(name: string, observeDependency = true, o: { letHarnessExit?: boolean } = {}): string {
  assertSessionName(name);
  assertSessionClosable(name);
  const finish = (native: boolean): string => {
    if (native && o.letHarnessExit) letClaudeExitBeforeClose(name);
    const killed = native ? (observeDependency ? tmux : tmuxCleanup)("kill-session", "-t", name) : { code: 0, stderr: "" };
    if (executionManagementCloseTarget(name) && killed.code !== 0) {
      // Recovery must not erase the old launch metadata or report closed when
      // its one pinned native close failed. Keep the original send uncertainty.
      throw new AitermError(`Could not close the tmux session: ${killed.stderr.trim() || `code=${killed.code}`}`, 2);
    }
    const proof = isWin && native && meta ? readAgentResumeNative(meta) : null;
    if (proof && killed.code === 0) {
      // psmux acknowledges shutdown before its children release their executable and cwd handles.
      const deadline = performance.now() + SESSION_LIST_EXITING_RETRY_MS;
      while (isPidAlive(proof.server_pid)) {
        if (performance.now() >= deadline) throw new AitermError("native_close_unconfirmed: Cannot confirm that psmux exited.", 2);
        pauseSync(SESSION_LIST_EXITING_POLL_MS);
      }
    }
    removeSessionState(name);
    return `closed ${name}`;
  };
  const refused = (reason: string) =>
    new AitermError(`AGENT_RESUME_UNCONFIRMED: Cannot confirm the close target of the hibernated seat. close_reason=${reason}`, 2);
  // A dead owner's lock is reaped first; a live one is refused at once (no wait).
  const lockForClose = (): string => {
    cleanupAgentSendLock(name);
    const token = tryCreateOwnedLock(agentSendLockPath(name));
    if (token) return token;
    const guard = agentSendReapPath(name);
    throw refused(fs.existsSync(guard) && agentSendReapMarkStuck(guard) ? "send_lock_stuck" : "send_lock_busy");
  };
  const assertNativeAbsent = (): void => {
    const current = observeExecutionNativeSessions(name);
    if (current.state !== "known") throw refused("native_list_unknown");
    if (current.sessions.some(row => row.session_id === name)) throw refused("native_session_present");
  };
  const meta = tryLoadAgentMetadata(name);
  if (!meta && isTornHibernatedRecord(name) && nativeKnownAbsent(name)) {
    const token = lockForClose();
    try {
      assertNativeAbsent();
      if (tryLoadAgentMetadata(name) || !isTornHibernatedRecord(name)) throw refused("torn_record_changed");
      return finish(false); // only the record is left: no native session to kill
    } finally { releaseOwnedLock(agentSendLockPath(name), token); }
  }
  if (meta) settleInterruptedResume(meta);
  const lifecycle = meta && (settleInterruptedStop(meta) ?? readAgentLifecycle(meta));
  const native = meta && !lifecycle && readAgentResumeNative(meta) ? observeExecutionNativeSessions(meta.aiterm_session) : null;
  const absent = native?.state === "known" && !native.sessions.some(row => row.session_id === name);
  if (meta && (lifecycle || absent)) {
    if (lifecycle) assertExecutionResumeSupported();
    // A logical close must never kill a new same-name native terminal.
    const attempt = readAgentResumeAttempt(meta);
    const token = lockForClose();
    try {
      if (lifecycle && lifecycle.state !== "hibernated") throw refused(`lifecycle_state:${lifecycle.state}`);
      if (lifecycle && lifecycle.socket !== SOCK) throw refused("lifecycle_socket_mismatch");
      // A failed resume is over; only a running or published one still owns the seat.
      if (attempt && attempt.state !== "failed") throw refused(`resume_attempt:${attempt.state}`);
      if (!isDeepStrictEqual(loadAgentMetadata(name), meta)) throw refused("metadata_changed");
      if (!isDeepStrictEqual(readAgentLifecycle(meta), lifecycle)) throw refused("lifecycle_changed");
      if (!isDeepStrictEqual(readAgentResumeAttempt(meta), attempt)) throw refused("resume_attempt_changed");
      assertNativeAbsent();
      return finish(false);
    } finally { releaseOwnedLock(agentSendLockPath(name), token); }
  }
  return meta ? withAgentResumeTarget(meta, () => finish(true), true) : finish(true);
}

export function closeSession(name: string): string {
  assertExecutionContext(name);
  return closeSessionInternal(name, true);
}

export type PtyCloseResult = {
  schema: "aiterm.pty-close-result.v1";
  session_id: string;
  outcome: "closed" | "already_closed";
};

/**
 * Durable caller向けのclose receipt。
 *
 * closeSessionInternalのidempotent cleanupは維持し、呼出時点でtmux session
 * または休止した論理席が存在したかを固定語彙で返す。MCP response loss後も同じsession IDで再試行すれば
 * already_closedとなり、close完了を文字列解析なしで確定できる。
 */
export function closeSessionResult(name: string): PtyCloseResult {
  assertExecutionContext(name);
  assertSessionName(name);
  const meta = tryLoadAgentMetadata(name);
  const existed = sessionExists(name) || !!(meta && agentDormantState(meta)) || (!meta && isTornHibernatedRecord(name) && nativeKnownAbsent(name));
  closeSessionInternal(name, true, { letHarnessExit: true });
  return {
    schema: "aiterm.pty-close-result.v1",
    session_id: name,
    outcome: existed ? "closed" : "already_closed",
  };
}

// A never-started POSIX server has no socket yet. Only the exact scoped tmux
// absence diagnostics prove that no native session exists.
function absentExecutionServer(result: ReturnType<typeof tmux>): boolean {
  const diagnostic = result.stderr.trim();
  return result.code === 1 && result.stdout.trim() === ""
    && (diagnostic === `no server running on ${SOCK}`
      || (!isWin && diagnostic === `error connecting to ${SOCK} (No such file or directory)`));
}

// Read-only settling within the caller's existing issued slot. Re-observing
// this exact teardown diagnostic never retries an effect or proves absence;
// only absentExecutionServer or a valid native listing can do that.
function readExecutionNativeSessionList(format: string): ReturnType<typeof tmux> {
  const read = () => tmux("list-sessions", "-F", format);
  let result = read();
  for (const deadline = performance.now() + SESSION_LIST_EXITING_RETRY_MS;
    result.code === 1 && result.stdout.trim() === "" && result.stderr.trim() === "server exited unexpectedly"
    && performance.now() < deadline;) {
    pauseSync(SESSION_LIST_EXITING_POLL_MS);
    result = read();
  }
  return result;
}

/** Native listing only; does not grant mutation authority. Callers retain
 * their existing admission and generation checks across re-observation.
 * A caller looking for one seat passes `name`: unknown when that seat was not read. Without it, handle `unread`.
 */
export function observeExecutionNativeSessions(name?: string): ExecutionNativeSessions {
  const registry = hasPsmuxRegistry();
  const read = () => readExecutionNativeSessionList("#{session_id}\t#{session_name}");
  let result = read();
  for (let attempt = 1; ; attempt++, result = read()) {
    // psmux 3.4.0 exits 1 when no server answered, live ones included.
    const none = result.code !== 0 && (absentExecutionServer(result) || (registry && result.code === 1 && /no server running/i.test(result.stderr)));
    if (result.code !== 0 && !none) return { state: "unknown" };
    // psmux prints a blank row for a server it could not read; that name is found in its registry instead.
    const text = none ? "" : registry ? result.stdout.split(/\r?\n/).filter(Boolean).join("\n") : result.stdout;
    const observed = parseExecutionNativeSessions(text);
    // A row tmux 3.7+ cut at its time budget is unread: read again, and keep unknown if it stays so.
    if (observed.state === "known") {
      if (!registry) return observed;
      let unread: string[];
      try { unread = unreadPsmuxSessions(observed.sessions.map(row => row.session_id)); }
      catch { return { state: "unknown" }; }
      if (name === undefined || !unread.includes(name)) return { ...observed, unread };
    }
    if (attempt >= 4) return { state: "unknown" };
    pauseSync(50);
  }
}

/** Existing POSIX server owner plus complete session listing. No screen,
 * cached generation, new process, server bootstrap or native mutation.
 */
export function observeExecutionNativeCreationScope(): ExecutionNativeSessions {
  if (isWin) return { state: "unknown" };
  try {
    const read = () => readExecutionNativeSessionList("#{pid}\t#{session_id}\t#{session_name}");
    const first = read();
    if (first.code !== 0) return absentExecutionServer(first)
      ? { state: "known", sessions: [], server: null } : { state: "unknown" };
    const rows = first.stdout.trim().split(/\r?\n/).filter(Boolean).map(line => line.split("\t"));
    if (!rows.length) return { state: "known", sessions: [], server: null };
    const pid = Number(rows[0][0]);
    if (!Number.isSafeInteger(pid) || pid < 1 || rows.some(row => row.length !== 3 || row[0] !== String(pid))) return { state: "unknown" };
    const parsed = parseExecutionNativeSessions(rows.map(row => `${row[1]}\t${row[2]}`).join("\n"));
    if (parsed.state !== "known") return parsed;
    const before = readProcessIdentities([pid]), afterListing = read(), after = readProcessIdentities([pid]);
    if (before.length !== 1 || before[0].pid !== pid || !before[0].started_identity || after.length !== 1
      || after[0].pid !== pid || after[0].started_identity !== before[0].started_identity
      || afterListing.code !== 0 || afterListing.stdout !== first.stdout) return { state: "unknown" };
    return { ...parsed, server: { pid, started_identity: before[0].started_identity } };
  } catch { return { state: "unknown" }; }
}

/** Own the shared issued close slot before calling this primitive. */
export function closeExpectedAgentSession(expected: ExecutionLaunch): void {
  assertExecutionContext(expected.session_id);
  const initial = observeExecutionSessionGeneration(expected.session_id);
  if (initial.exists && initial.launch_id === null) throw new ExecutionError("EXECUTION_UNSUPPORTED");
  if (initial.exists && initial.launch_id !== expected.launch_id) throw new ExecutionError("EXECUTION_STALE_GENERATION");
  closeExpectedExecution(expected, {
    sessions() {
      const current = observeExecutionSessionGeneration(expected.session_id);
      if (current.exists && current.launch_id !== expected.launch_id) throw new ExecutionError("EXECUTION_STALE_GENERATION");
      return observeExecutionNativeCreationScope();
    },
    launch(name) {
      const current = observeExecutionSessionGeneration(name);
      return current.exists && current.launch_id ? { session_id: name, launch_id: current.launch_id } : null;
    },
    kill(nativeId) {
      bindExecutionNativeTarget(expected.session_id, nativeId);
      return tmux("kill-session", "-t", nativeId);
    },
  });
}

export function killAll(): string {
  assertExecutionContext(null);
  // agentsはAITERM_STATE_BASEを共有する別socketの席も含み得る。終了対象はこのsocketから確定する。
  const sessions = new Set<string>();
  const listed = tmux("list-sessions", "-F", "#{session_name}");
  if (listed.code !== 0 && !/no server running|No such file or directory|failed to connect/i.test(listed.stderr)) {
    throw new AitermError("Cannot get the target sessions for killAll: " + listed.stderr.trim(), 2);
  }
  if (listed.code === 0) for (const name of listed.stdout.trim().split(/\r?\n/).filter(Boolean)) {
    assertSessionName(name);
    sessions.add(name);
  }
  for (const name of unreadPsmuxSessions([...sessions])) sessions.add(name);
  // serverが外から終了した時の控えも、このsocketの中に残る名前だけ片付ける。
  let socketFiles: string[] = [];
  try {
    socketFiles = fs.readdirSync(SOCKDIR);
  } catch {
    /* socketの置き場が無い */
  }
  for (const file of socketFiles) {
    const name = file.replace(/\.(?:log|offset|lastcmd|mark|send\.lock|agent-send\.lock(?:\.reap)?)$/, "");
    if (name !== file && /^[A-Za-z0-9_-]{1,64}$/.test(name)) sessions.add(name);
  }
  {
    // 別プロセスの待機（file lock が生きているもの）も巻き添えにしない
    const foreign = liveWaitLocks(null).filter((lock) => sessions.has(lock.session));
    if (foreign.length > 0) {
      const list = foreign.map((d) => `${d.session}${d.pid != null ? `(pid ${d.pid})` : ""}`).join(",");
      throw new AitermError(`Cannot killAll because some sessions are waiting for agent_done: ${list}`, 2);
    }
  }
  {
    const sending = liveSendLocks(null);
    if (sending.length > 0) {
      const list = sending.map((d) => `${d.session}${d.pid != null ? `(pid ${d.pid})` : ""}`).join(",");
      throw new AitermError(`Cannot killAll because some sessions are sending: ${list}`, 2);
    }
  }
  const killed = tmux("kill-server");
  if (killed.code !== 0 && !/no server running|No such file or directory|failed to connect/i.test(killed.stderr)) {
    throw new AitermError("Cannot terminate the server of this socket: " + killed.stderr.trim(), 2);
  }
  // B9: SOCKDIR 内の .log/.offset/.lastcmd/.mark/.send.lock/.agent-send.lock 残骸も掃除する。
  try {
    for (const f of fs.readdirSync(SOCKDIR)) {
      if (/\.(log|offset|lastcmd|mark)$/.test(f) || f.endsWith(".send.lock") || /\.agent-send\.lock(?:\.reap)?$/.test(f)) {
        try {
          fs.unlinkSync(path.join(SOCKDIR, f));
        } catch {
          /* noop */
        }
      }
    }
  } catch {
    /* SOCKDIR 不在等は無視 */
  }
  for (const name of sessions) cleanupAgentState(name);
  return "killed all sessions on this socket";
}

// ── agent_done: harness の構造化完了記録を PTY 送信の完了境界として使う ────
interface AgentLineageSeed {
  parentSessionId: string;
  delegationDepth: number;
  lineagePrefix: string;
}

function readAgentLineageSeed(): AgentLineageSeed {
  const role = process.env.AITERM_AGENT_ROLE;
  const session = process.env.AITERM_AGENT_SESSION_ID;
  const depthRaw = process.env.AITERM_AGENT_DEPTH;
  const lineage = process.env.AITERM_AGENT_LINEAGE;
  const delegationAllowed = process.env.AITERM_AGENT_DELEGATION_ALLOWED;
  const nested = [role, session, depthRaw, lineage, delegationAllowed].some((value) => value !== undefined);
  if (!nested) {
    return { parentSessionId: "host-root", delegationDepth: 1, lineagePrefix: "host-root" };
  }
  if (
    role !== "subagent" ||
    delegationAllowed !== "true" ||
    !session ||
    !/^[A-Za-z0-9_-]{1,64}$/.test(session) ||
    !depthRaw ||
    !/^\d+$/.test(depthRaw) ||
    !lineage ||
    lineage.length > 4096 ||
    !AGENT_LINEAGE_RE.test(lineage)
  ) {
    throw new AitermError("Invalid inherited AITERM sub-agent lineage environment", 2);
  }
  const parentDepth = Number(depthRaw);
  if (!Number.isSafeInteger(parentDepth) || parentDepth < 1 || parentDepth >= 1_000_000) {
    throw new AitermError("Invalid inherited AITERM_AGENT_DEPTH", 2);
  }
  return { parentSessionId: session, delegationDepth: parentDepth + 1, lineagePrefix: lineage };
}

function createAgentLineageContext(
  kind: AgentKind,
  sessionId: string,
  seed: AgentLineageSeed,
): AgentLineageContext {
  const lineage = `${seed.lineagePrefix}>${kind}:${sessionId}`;
  if (lineage.length > 4096 || !AGENT_LINEAGE_RE.test(lineage)) {
    throw new AitermError("AITERM sub-agent lineage violated the limit or format", 2);
  }
  return {
    agentRole: "subagent",
    parentSessionId: seed.parentSessionId,
    delegationDepth: seed.delegationDepth,
    lineage,
    delegationAllowed: true,
  };
}

export interface ClaudeOperationResult {
  schema: "aiterm.claude-operation-result.v1";
  action: "issue" | "recover";
  status: "accepted" | "pending" | "completed" | "unknown";
  session_id: string;
  operation_id: string;
  raw_output: string | null;
  reason: "operation_not_found" | "result_unknown" | null;
  // issue時のみdispatch由来のsubmit座礁観測を載せる（recover等はnull）。falseは成立の保証ではない。
  submit_residue: boolean | null;
}

export type ClaudeApprovalDecision = "approve_once" | "deny";

export interface AgentApprovalResult {
  schema: "aiterm.agent-approval-result.v1";
  action: "inspect" | "respond";
  status: "none" | "approval_required" | "submitted" | "blocked";
  session_id: string;
  harness: AgentHarness;
  launch_id: string;
  reason: string;
  kind: string | null;
  prompt: string | null;
  prompt_digest: string | null;
  choices: { decision: ClaudeApprovalDecision; label: string }[];
  selected_choice: ClaudeApprovalDecision | null;
  at: string;
}

export function runAgentApproval(options: Parameters<typeof runAgentApprovalInNative>[0]): AgentApprovalResult {
  if (options.action === "respond") assertExecutionContext(options.session_id);
  return withAgentNativeOperation(options.session_id, options.action === "respond", () => runAgentApprovalInNative(options));
}
function runAgentApprovalInNative(options: {
  action: "inspect" | "respond";
  session_id: string;
  approval_choice?: ClaudeApprovalDecision;
  observed_prompt_digest?: string;
}): AgentApprovalResult {
  const { action, session_id: name, approval_choice: selected, observed_prompt_digest: expected } = options;
  if (action === "respond") assertExecutionContext(name);
  assertSessionName(name);
  if (action === "inspect" && (selected !== undefined || expected !== undefined))
    throw new AitermError("inspect does not accept an approval choice or digest", 2);
  if (action === "respond" && (selected === undefined || expected === undefined))
    throw new AitermError("respond requires approval_choice and observed_prompt_digest", 2);
  const release = action === "respond" ? acquireSessionSendFileLock(name) : () => {};
  try {
    const meta = loadAgentMetadata(name);
    const result: AgentApprovalResult = {
      schema: "aiterm.agent-approval-result.v1", action, status: "blocked", session_id: name,
      harness: agentHarness(meta), launch_id: meta.launch_id, reason: "harness_unsupported",
      kind: null, prompt: null, prompt_digest: null, choices: [], selected_choice: null, at: new Date().toISOString(),
    };
    if (meta.kind !== "codex") return result;
    const captured = tmux("capture-pane", "-p", "-J", "-t", name, "-S", "-200");
    if (captured.code !== 0) throw new AitermError("Cannot get the current approval screen", 2);
    const screen = captured.stdout;
    const state = codexPaneObservation(screen);
    const dialog = codexApprovalDialog(screen);
    if (!dialog) {
      result.status = state.state === "blocked" || state.state === "unknown" || action === "respond" ? "blocked" : "none";
      result.reason = state.state === "blocked" ? state.reason : state.state === "unknown" ? "unrecognized_screen" : "no_current_dialog";
      return result;
    }
    result.kind = dialog.kind;
    result.prompt = dialog.prompt;
    result.prompt_digest = `sha256:${createHash("sha256").update(`${meta.launch_id}\n${dialog.canonical}`).digest("hex")}`;
    result.choices = dialog.choices.map(({ decision, label }) => ({ decision, label }));
    result.reason = "approval_required";
    result.status = "approval_required";
    if (dialog.selected_index === null || dialog.choices.length === 0) {
      result.status = "blocked"; result.reason = "unsupported_choices";
      return result;
    }
    if (action === "inspect") return result;
    if (expected !== result.prompt_digest) {
      result.status = "blocked"; result.reason = "dialog_changed";
      return result;
    }
    const choice = dialog.choices.find(entry => entry.decision === selected);
    if (!choice) { result.status = "blocked"; result.reason = "choice_unavailable"; return result; }
    const distance = choice.index - dialog.selected_index;
    const keys = [...Array(Math.abs(distance)).fill(distance > 0 ? "Down" : "Up"), "Enter"];
    const sent = tmux("send-keys", "-t", name, ...keys);
    if (sent.code !== 0) throw new AitermError("Could not send the Codex approval input", 2);
    result.status = "submitted"; result.reason = "choice_submitted"; result.selected_choice = selected ?? null;
    return result;
  } finally { release(); }
}

export interface ClaudeApprovalChoice {
  decision: ClaudeApprovalDecision;
  index: number;
  label: string;
}

export interface ClaudeApprovalResult {
  schema: "aiterm.claude-approval-result.v1";
  action: "inspect" | "respond";
  status: "none" | "approval_required" | "submitted";
  session_id: string;
  operation_id: string | null;
  prompt_digest: string | null;
  choices: ClaudeApprovalChoice[];
  selected_choice: ClaudeApprovalDecision | null;
  at: string;
}

interface AgentDoneParseResult {
  event: AgentDoneEvent | null;
  malformed: boolean;
}

interface AgentDoneWaitResult {
  event: AgentDoneEvent | null;
  malformedEvents: number;
}

interface AgentDoneScanResult extends AgentDoneWaitResult {
  ambiguousHarnessSession: boolean;
}


const DEFAULT_AGENT_DONE_TIMEOUT = 600;
const agentMetadataNegativeCache = new Map<string, number>();


function writeClaudeOperationMarker(meta: AgentMetadata, operationId: string | null, eventCursor?: number, inputId?: string): void {
  if (meta.kind !== "claude") throw new AitermError("operation_id can be used only with a Claude agent session", 2);
  const operation = operationId === null ? null : validateOperationId(operationId);
  // Private interruption retains its original request frame; v3 also captures
  // the public dispatch observation, never native input acceptance.
  const captured = operation === null ? readExecutionSendBoundary(meta.aiterm_session) : null;
  if (captured && (!isDeepStrictEqual(captured.launch, { session_id: meta.aiterm_session, launch_id: meta.launch_id })
    || !captured.boundary || captured.boundary.operation_id !== null || captured.boundary.turn_id !== null
    || captured.boundary.steer_id !== null)) throw new ExecutionError("EXECUTION_CONFLICT");
  if (captured && eventCursor !== undefined && captured.boundary!.event_cursor !== eventCursor) throw new ExecutionError("EXECUTION_CONFLICT");
  let transcript: ClaudeOperationMarker["transcript"] = null;
  const file = claudeSessionTranscriptPath(meta);
  if (eventCursor !== undefined && file && meta.vendor_session_id) {
    let stat: fs.BigIntStats | null;
    try { stat = fs.statSync(file, { bigint: true }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; stat = null; }
    if (stat && !stat.isFile()) throw new AitermError("CLAUDE_TRANSCRIPT_INVALID: input boundary is not a file", 2);
    if (stat && !Number.isSafeInteger(Number(stat.size))) throw new AitermError("CLAUDE_TRANSCRIPT_INVALID: input boundary is too large", 2);
    transcript = { session_id: meta.vendor_session_id, cursor: Number(stat?.size ?? 0), device: stat?.dev.toString() ?? null, inode: stat?.ino.toString() ?? null };
  }
  withExecutionPreparation(meta.aiterm_session, () => {
    // The marker names only the input that is open now. The reservation line keeps each input's boundary in the
    // launch's append-only event log, written first so a reader that sees a new marker also sees its line.
    if (eventCursor !== undefined && inputId) fs.appendFileSync(meta.event_file!, `${JSON.stringify({ type: "input_reserved", vendor: "claude",
      aiterm_session: meta.aiterm_session, launch_id: meta.launch_id, input_id: inputId, operation_id: operation, event_cursor: eventCursor,
      transcript, at: new Date().toISOString() })}\n`, { mode: 0o600 });
    writeJson0600(agentClaudeOperationPath(meta.aiterm_session, meta.launch_id), eventCursor !== undefined ? {
      schema: "aiterm.claude-operation-marker.v3", operation_id: operation, event_cursor: eventCursor, input_id: inputId, transcript,
    } : captured ? {
      schema: "aiterm.claude-operation-marker.v2", operation_id: null, event_cursor: captured.boundary!.event_cursor,
    } : { schema: "aiterm.claude-operation-marker.v1", operation_id: operation });
  });
}

function readClaudeOperationMarker(meta: AgentMetadata): ClaudeOperationMarker | null {
  if (meta.kind !== "claude") return null;
  const file = agentClaudeOperationPath(meta.aiterm_session, meta.launch_id);
  let fd: number;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new AitermError(`Cannot check the Claude operation marker: ${(error as Error).message}`, 2);
  }
  try {
    // parse する入力の上限だけ残す（owner・link 数・mode・O_NOFOLLOW の検査は撤去した）。
    const st = fs.fstatSync(fd);
    if (st.size > 1024) {
      throw new AitermError("The Claude operation marker is too large", 2);
    }
    let value: any;
    try {
      value = JSON.parse(fs.readFileSync(fd, "utf8"));
    } catch {
      throw new AitermError("Cannot read the Claude operation marker", 2);
    }
    try { return parseClaudeOperationMarker(value); }
    catch { throw new AitermError("Invalid Claude operation marker", 2); }
  } finally {
    fs.closeSync(fd);
  }
}

function reserveClaudeOperation(meta: AgentMetadata, operationId: string, eventCursor?: number, inputId?: string): void {
  const validated = validateOperationId(operationId);
  releaseStaleClaudeMachineTurn(meta);
  const active = readClaudeOperationMarker(meta);
  if (active?.operationId === validated) {
    throw new AitermError(
      `operation ${validated} has already been dispatched. It will not be resent. Retrieve it with pty_read(agent_transcript:true, operation_id:...).`,
      2,
    );
  }
  if (active) {
    throw new AitermError(
      `${active.operationId ? `Another operation ${active.operationId}` : "A Claude turn without operation_id"} is unresolved. ` +
        "Retrieve the Stop result, or if no Stop arrives even after C-c, close the session before sending the next operation.",
      2,
    );
  }
  const receipt = agentClaudeDispatchReceiptPath(meta.aiterm_session, meta.launch_id, validated);
  try {
    createEmpty0600(receipt);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    // EEXIST 自体が「この operation は既に dispatch 済み」を意味する。
    // receipt の owner・link 数・mode・symlink 検査は撤去した（オーナー裁定 2026-08-19）。
    throw new AitermError(`operation ${validated} has already been dispatched. It will not be resent.`, 2);
  }
  try {
    writeClaudeOperationMarker(meta, validated, eventCursor, inputId);
  } catch (error) {
    try { fs.unlinkSync(receipt); } catch { /* marker未作成時のrollback失敗は元エラーを優先 */ }
    throw error;
  }
}

/** A leftover marker on an idle claude-machine host would refuse every later send. */
function releaseStaleClaudeMachineTurn(meta: AgentMetadata): void {
  releaseStaleMachineMarker(meta, inputId => latestAgentDoneEvent(meta, null, inputId) !== null);
}

/** True when the machine seat's marker reserves an input that the turn now ending did not take. */
function claudeMarkerOfAnotherTurn(meta: AgentMetadata): boolean {
  return isClaudeMachine(meta) && claudeMachineForeignTurn(readClaudeMachineState(meta), readClaudeOperationMarker(meta)?.inputId);
}

function reserveAnonymousClaudeTurn(meta: AgentMetadata, eventCursor?: number, inputId?: string): void {
  releaseStaleClaudeMachineTurn(meta);
  const active = readClaudeOperationMarker(meta);
  if (active) {
    throw new AitermError(
      `${active.operationId ? `Operation ${active.operationId}` : "A Claude turn without operation_id"} is unresolved. ` +
        "The next turn cannot be sent until the Stop result is retrieved or the session is closed.",
      2,
    );
  }
  writeClaudeOperationMarker(meta, null, eventCursor, inputId);
}

function managedClaudeOperation(name: string): ClaudeOperationMarker | null | undefined {
  let meta: AgentMetadata;
  try {
    meta = loadAgentMetadata(name);
  } catch (error) {
    if (error instanceof AitermError && error.message.includes("is not an agent_done managed session")) return undefined;
    throw error;
  }
  if (meta.kind !== "claude") return undefined;
  return pendingClaudeOperation(meta);
}

/** The marker of a turn still pending. A turn its API error ended (a usage-limit hold included) or an interrupt ended may never
 * get a Stop: its marker is kept, so the original waiter can still bind its input and read that end, but it is not pending. */
function pendingClaudeOperation(meta: AgentMetadata): ClaudeOperationMarker | null {
  const marker = readClaudeOperationMarker(meta);
  if (!marker) return null;
  let at: number;
  try { at = fs.statSync(agentClaudeOperationPath(meta.aiterm_session, meta.launch_id)).mtimeMs; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
  if (claudeMarkerOfAnotherTurn(meta)) return marker;
  return claudeApiErrorAfter(meta, at) || claudeInterruptedAfter(meta, at) || (isClaudeMachine(meta) && claudeMachineInterruptedAfter(meta, at)) ? null : marker;
}

function clearClaudeApiErrorOperation(meta: AgentMetadata): void {
  const file = agentClaudeOperationPath(meta.aiterm_session, meta.launch_id);
  let marker: fs.Stats;
  try {
    marker = fs.statSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  if (!claudeApiErrorAfter(meta, marker.mtimeMs) || claudeMarkerOfAnotherTurn(meta)) return;
  // 読取中にStopや次のturnが印を置換した場合は、その新しい印を消さない。
  try {
    const current = fs.statSync(file);
    if (current.dev === marker.dev && current.ino === marker.ino) fs.unlinkSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

function canonicalClaudeApprovalScreen(screen: string): string {
  return stripControl(screen)
    .split("\n")
    .map((line) => line.replace(/^\s*[❯>]\s*/, "").replace(/\s+$/, ""))
    .join("\n")
    .trim();
}

function parseClaudeApprovalScreen(screen: string): {
  promptDigest: string;
  choices: ClaudeApprovalChoice[];
} {
  const canonical = canonicalClaudeApprovalScreen(screen);
  const lines = canonical.split("\n");
  let question = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].trim() === "Do you want to proceed?") question = i;
  }
  if (question < 0) {
    throw new AitermError("Cannot confirm the approval UI of the aiterm-correlated Claude on the current screen (Do you want to proceed? is missing)", 2);
  }

  const choices: ClaudeApprovalChoice[] = [];
  const seen = new Set<ClaudeApprovalDecision>();
  for (const line of lines.slice(question + 1)) {
    const match = line.trim().match(/^(\d+)\.\s+(.+?)\s*$/);
    if (!match) continue;
    const index = Number(match[1]);
    const label = match[2];
    const decision: ClaudeApprovalDecision | null = /^yes$/i.test(label)
      ? "approve_once"
      : /^no$/i.test(label)
        ? "deny"
        : null;
    // 「常に許可」等は意図的に公開しない。単発Yes/No以外を自動操作できる契約にしない。
    if (!decision) continue;
    if (!Number.isSafeInteger(index) || index < 1 || seen.has(decision)) {
      throw new AitermError("Cannot uniquely interpret the approval UI choices of the aiterm-correlated Claude", 2);
    }
    seen.add(decision);
    choices.push({ decision, index, label });
  }
  if (!seen.has("approve_once") || !seen.has("deny")) {
    throw new AitermError("Cannot confirm safe one-time Yes/No choices in the approval UI of the aiterm-correlated Claude", 2);
  }
  return {
    promptDigest: `sha256:${createHash("sha256").update(canonical, "utf8").digest("hex")}`,
    choices,
  };
}

function assertExpectedClaudeOperation(
  meta: AgentMetadata,
  expectedOperationId: string | null,
): ClaudeOperationMarker {
  const active = readClaudeOperationMarker(meta);
  if (!active) throw new AitermError("The aiterm-correlated Claude has no unresolved active operation", 2);
  if (active.operationId !== expectedOperationId) {
    const actual = active.operationId ?? "no operation_id";
    const expected = expectedOperationId ?? "no operation_id";
    throw new AitermError(`Active operation does not match (expected=${expected}, actual=${actual})`, 2);
  }
  return active;
}

/**
 * a471: a fresh machine seat is refused, and closed, unless its host reports a state. Protects: a seat that never came up in machine mode
 * must not stay as a half-made seat; the caller can launch the TUI instead. Self-exit: the host's state file says idle, blocked or exited;
 * the wait is the ordinary ready timeout, not a new one.
 */
async function assertClaudeMachineCameUp(sid: string): Promise<void> {
  const meta = loadAgentMetadata(sid);
  const deadline = performance.now() + AGENT_TUI_READY_TIMEOUT_MS;
  let reason = "the host reported no state";
  do {
    const view = claudeMachineView(meta);
    if (view.state === "idle" || view.state === "busy" || view.state === "blocked") return;
    if (view.state === "exited") { reason = "claude exited before it was ready"; break; }
    await sleep(200);
  } while (performance.now() < deadline);
  try { closeSessionInternal(sid, false); } catch { /* the refusal below is the answer */ }
  throw new AitermError(`AGENT_MACHINE_UNAVAILABLE: Claude Code did not start in machine mode (claude -p stream-json) (${reason}). No seat was left.`, 2);
}

/** The launch receipt line of a Codex machine seat: where the data is, and the hooks Codex will not run (ruling c: listed, never a refusal). */
function codexMachineLaunchHint(sid: string, meta: AgentMetadata): string {
  const untrusted = readCodexMachineState(meta)?.untrusted_hooks ?? [];
  const hooks = untrusted.length ? `\nUntrusted hooks (Codex will not run them; trust them in the seat's CODEX_HOME): ${untrusted.map(h => `${h.event}:${h.status}`).join(", ")}` : "";
  return `Machine-mode (codex app-server) seat. Output is data: read it with stream_read(${sid}) and answer with stream_send (there is no screen). Approvals and questions have no timeout and no automatic answer.${hooks}`;
}

/**
 * cm-aiterm-elegg: a fresh Codex machine seat is refused, and closed, unless its host reports a state (same protection as the Claude machine).
 * The launch receipt note lists the hooks Codex will not run (hooks/list), ruling (c): listed, never a refusal.
 */
/** The host's last session_open_failed line of this launch. */
function readAcpOpenFailure(meta: AgentMetadata): { stage: string | null; error: unknown } | null {
  let failure: { stage: string | null; error: unknown } | null = null;
  try {
    const driver = machineSeatDriver(meta);
    if (!driver) return null;
    const streamPath = driver.filePath(meta.aiterm_session, meta.launch_id, "stream");
    const size = safeStatSize(streamPath);
    const tailText = size > 0 ? readFileRange(streamPath, Math.max(0, size - 64 * 1024), size).toString("utf8") : "";
    for (const line of tailText.split("\n")) {
      if (!line.includes("\"session_open_failed\"")) continue;
      try {
        const parsed = JSON.parse(line) as { aiterm?: string; stage?: string; error?: unknown };
        if (parsed.aiterm === "session_open_failed") failure = { stage: typeof parsed.stage === "string" ? parsed.stage : null, error: parsed.error };
      } catch { /* ignore */ }
    }
  } catch { /* best effort */ }
  return failure;
}

/** The two causes of an unopened OpenCode session that a caller branches on; any other cause has no reason. */
function openCodeOpenReason(error: unknown): "provider_unavailable" | "sign_in_required" | null {
  const reason = classifyOpenCodeError(error as Parameters<typeof classifyOpenCodeError>[0]).reason;
  return reason === "provider_unavailable" || reason === "sign_in_required" ? reason : null;
}

/** `reason=<token> ` to put after the error code when an OpenCode session did not open, else empty. */
function openCodeReasonPrefix(error: unknown): string {
  const reason = openCodeOpenReason(error);
  return reason ? `reason=${reason} ` : "";
}
const openCodeResumePrefix = (meta: AgentMetadata | null): string =>
  meta?.kind === "opencode" ? openCodeReasonPrefix(readAcpOpenFailure(meta)?.error) : "";

async function assertAcpMachineCameUp(sid: string, label: string): Promise<void> {
  const meta = loadAgentMetadata(sid);
  const deadline = performance.now() + AGENT_TUI_READY_TIMEOUT_MS;
  let reason = "the host reported no state";
  do {
    const state = readAcpMachineState(meta);
    if (
      state
      && state.ready === true
      && typeof state.session_id === "string"
      && state.session_id.length > 0
      && (state.state === "idle" || state.state === "busy" || state.state === "blocked")
    ) {
      const latest = tryLoadAgentMetadata(sid);
      if (latest && latest.launch_id === meta.launch_id && latest.vendor_session_id !== state.session_id) {
        latest.vendor_session_id = state.session_id;
        writeAgentMetadata(latest);
      }
      return;
    }
    if (state?.state === "exited") { reason = `${label} exited before it was ready`; break; }
    await sleep(200);
  } while (performance.now() < deadline);
  let authFailed = false;
  const opened = readAcpOpenFailure(meta);
  const openFailedStage = opened?.stage ?? null;
  let openFailedError: string | null = null;
  const err = opened?.error;
  if (typeof err === "string") {
    openFailedError = err.replace(/\s+/g, " ").trim().slice(0, 200) || null;
  } else if (err && typeof err === "object") {
    const rec = err as { code?: unknown; message?: unknown };
    const parts = [
      typeof rec.code === "number" || typeof rec.code === "string" ? String(rec.code) : "",
      typeof rec.message === "string" ? rec.message : "",
    ].filter(Boolean);
    const text = parts.length > 0 ? parts.join(" ") : JSON.stringify(err);
    openFailedError = text.replace(/\s+/g, " ").trim().slice(0, 200) || null;
  }
  if (openFailedStage === "authenticate") authFailed = true;
  // Directly after the error code, the one place a caller reads it: OpenCode's own message can contain anything.
  const reasonPrefix = meta.kind === "opencode" ? openCodeReasonPrefix(err) : "";
  const harness = agentHarness(meta);
  try { closeSessionInternal(sid, false); } catch { /* the refusal below is the answer */ }
  if (authFailed) throw launchAuthRequired(harness, `ACP authentication for ${label} failed. Check the login state.`);
  const stageDetail = openFailedStage ? `${openFailedStage}${openFailedError ? `: ${openFailedError}` : ""}` : openFailedError;
  const detail = stageDetail ? `${reason} (${stageDetail})` : reason;
  throw new AitermError(`AGENT_MACHINE_UNAVAILABLE: ${reasonPrefix}${label} did not start in machine mode (ACP) (${detail}). No seat was left.`, 2);
}

async function assertCodexMachineCameUp(sid: string): Promise<void> {
  const meta = loadAgentMetadata(sid);
  const deadline = performance.now() + AGENT_TUI_READY_TIMEOUT_MS;
  let reason = "the host reported no state";
  do {
    const state = readCodexMachineState(meta);
    if (state && (state.state === "idle" || state.state === "busy" || state.state === "blocked")) {
      if (!meta.vendor_session_id && state.thread_id) {
        meta.vendor_session_id = state.thread_id;
        writeAgentMetadata(meta);
      }
      return;
    }
    if (state?.state === "exited") { reason = "codex exited before it was ready"; break; }
    if (isWin && absentHarnessAlive(meta) === false) { reason = "codex host exited before it was ready"; break; }
    await sleep(200);
  } while (performance.now() < deadline);
  let detailExtra: string | null = null;
  try {
    const streamPath = agentCodexMachineFilePath(meta.aiterm_session, meta.launch_id, "stream");
    if (fs.existsSync(streamPath)) {
      const lines = fs.readFileSync(streamPath, "utf8").split("\n").filter(Boolean);
      for (let i = lines.length - 1; i >= 0; i--) {
        try {
          const row = JSON.parse(lines[i]) as Record<string, unknown>;
          if (row.aiterm === "thread_open_failed") {
            const method = typeof row.method === "string" ? row.method : "thread_open";
            const err = row.error;
            const errText = typeof err === "string" ? err
              : err && typeof err === "object"
                ? [typeof (err as Record<string, unknown>).code === "number" || typeof (err as Record<string, unknown>).code === "string" ? String((err as Record<string, unknown>).code) : "",
                  typeof (err as Record<string, unknown>).message === "string" ? (err as Record<string, unknown>).message as string : ""].filter(Boolean).join(" ") || JSON.stringify(err)
                : "";
            detailExtra = `${method}${errText ? `: ${errText}` : ""}`.replace(/\s+/g, " ").trim().slice(0, 200) || null;
            break;
          }
        } catch { /* ignore */ }
      }
    }
  } catch { /* best effort */ }
  if (!detailExtra) {
    try {
      const captured = tmux("capture-pane", "-p", "-J", "-t", sid, "-S", "-40");
      if (captured.code === 0 && captured.stdout) {
        const tail = captured.stdout.split(/\r?\n/).map(l => l.trim()).filter(Boolean).slice(-3).join(" | ").replace(/\s+/g, " ").slice(0, 200);
        if (tail) detailExtra = `pane: ${tail}`;
      }
    } catch { /* best effort */ }
  }
  try { closeSessionInternal(sid, false); } catch { /* the refusal below is the answer */ }
  const detail = detailExtra ? `${reason} (${detailExtra})` : reason;
  throw new AitermError(`AGENT_MACHINE_UNAVAILABLE: Codex did not start in machine mode (codex app-server) (${detail}). No seat was left.`, 2);
}

/** a471: model / effort / fast of a machine seat are control requests; the answer is read from the stream. */
async function configureClaudeMachineSeat(name: string, want: { model: string | null; effort: string | null; fast: boolean | null }): Promise<void> {
  const meta = loadAgentMetadata(name);
  const steps: Record<string, unknown>[] = [
    ...(want.model ? [{ subtype: "set_model", model: want.model }] : []),
    ...(want.effort ? [{ subtype: "apply_flag_settings", settings: { effortLevel: want.effort } }] : []),
    ...(want.fast !== null ? [{ subtype: "apply_flag_settings", settings: { fastMode: want.fast } }] : []),
  ];
  for (const request of steps) {
    let answer: Record<string, unknown>;
    try { answer = await claudeControlRequest(meta, request); }
    catch (error) {
      throw new AitermError(`CLAUDE_MODEL_SWITCH_UNCONFIRMED vendor=claude session=${name}\n${error instanceof Error ? error.message : String(error)}. Do not resend.`, 2);
    }
    if (answer.subtype !== "success")
      throw new AitermError(`CLAUDE_MODEL_SWITCH_REFUSED vendor=claude session=${name}\nClaude Code did not accept the setting (${JSON.stringify(answer).slice(0, 200)}).`, 2);
  }
}

/**
 * a471: a machine seat's pending tool permission (Bash and the like), from the host's state and the request line in the stream.
 * An AskUserQuestion is not answered here: its answer is a control_response the caller sends with stream_send.
 */
function claudeMachineApproval(meta: AgentMetadata, action: "inspect" | "respond", operationId: string | null,
  choice?: ClaudeApprovalDecision, digest?: string): ClaudeApprovalResult {
  const base = { schema: "aiterm.claude-approval-result.v1" as const, action, session_id: meta.aiterm_session, operation_id: operationId };
  const pending = claudeMachineView(meta).pending.find(p => p.subtype === "can_use_tool" && p.tool_name !== "AskUserQuestion");
  const raw = pending ? readClaudeStreamLine(meta, pending.stream_offset) : null;
  if (!pending || raw === null) {
    if (action === "respond") throw new AitermError("There is currently no permission check to answer. Run inspect again", 2);
    return { ...base, status: "none", prompt_digest: null, choices: [], selected_choice: null, at: new Date().toISOString() };
  }
  const promptDigest = `sha256:${createHash("sha256").update(`${meta.launch_id}\n${pending.request_id}\n${raw}`, "utf8").digest("hex")}`;
  const choices: ClaudeApprovalChoice[] = [{ decision: "approve_once", index: 1, label: "Yes" }, { decision: "deny", index: 2, label: "No" }];
  if (action === "inspect") return { ...base, status: "approval_required", prompt_digest: promptDigest, choices, selected_choice: null, at: new Date().toISOString() };
  if (digest !== promptDigest) throw new AitermError("The approval changed after inspect. Inspect again before deciding", 2);
  const input = (JSON.parse(raw) as { request?: { input?: unknown } }).request?.input ?? {};
  const response = choice === "approve_once" ? { behavior: "allow", updatedInput: input } : { behavior: "deny", message: "Denied from the Aiterm seat" };
  const [item] = appendClaudeInput(meta, [{ type: "control_response", response: { subtype: "success", request_id: pending.request_id, response } }]);
  const result: ClaudeApprovalResult = { ...base, status: "submitted", prompt_digest: promptDigest, choices, selected_choice: choice ?? null, at: new Date().toISOString() };
  void waitClaudeInputConsumed(meta, item.input_cursor);
  writeJson0600(agentClaudeApprovalReceiptPath(meta.aiterm_session, meta.launch_id), result);
  return result;
}

export function runClaudeApproval(options: Parameters<typeof runClaudeApprovalInNative>[0]): ClaudeApprovalResult {
  if (options.action === "respond") assertExecutionContext(options.session_id);
  return withAgentNativeOperation(options.session_id, options.action === "respond", () => runClaudeApprovalInNative(options));
}
function runClaudeApprovalInNative({
  action,
  session_id: name,
  operation_id: operationIdInput,
  approval_choice: approvalChoice,
  observed_prompt_digest: observedPromptDigest,
}: {
  action: "inspect" | "respond";
  session_id: string;
  operation_id?: string | null;
  approval_choice?: ClaudeApprovalDecision;
  observed_prompt_digest?: string;
}): ClaudeApprovalResult {
  if (action === "respond") assertExecutionContext(name);
  assertSessionName(name);
  if (!sessionExists(name)) throw new AitermError(`session '${name}' does not exist`, 2);
  const meta = loadAgentMetadata(name);
  if (meta.kind !== "claude") throw new AitermError("claude_approval can be used only with an aiterm-correlated Claude agent session", 2);
  const operationId = operationIdInput == null ? null : validateOperationId(operationIdInput);

  if (action === "inspect") {
    if (approvalChoice != null || observedPromptDigest != null) {
      throw new AitermError("claude_approval inspect does not accept approval_choice / observed_prompt_digest", 2);
    }
    if (isClaudeMachine(meta)) return claudeMachineApproval(meta, action, operationId);
    assertExpectedClaudeOperation(meta, operationId);
    const observed = parseClaudeApprovalScreen(captureScreen(name, CLAUDE_APPROVAL_SCREEN_LINES));
    return {
      schema: "aiterm.claude-approval-result.v1",
      action,
      status: "approval_required",
      session_id: name,
      operation_id: operationId,
      prompt_digest: observed.promptDigest,
      choices: observed.choices,
      selected_choice: null,
      at: new Date().toISOString(),
    };
  }

  if (action !== "respond") throw new AitermError(`Invalid claude_approval action: ${action}`, 2);
  if (approvalChoice == null || observedPromptDigest == null) {
    throw new AitermError("claude_approval respond requires approval_choice and observed_prompt_digest", 2);
  }
  if (!OPERATION_ID_RE.test(observedPromptDigest)) {
    throw new AitermError("Specify observed_prompt_digest as sha256:<64 lowercase hex>", 2);
  }
  if (isClaudeMachine(meta)) return claudeMachineApproval(meta, action, operationId, approvalChoice, observedPromptDigest);

  const releaseSendLock = acquireSessionSendFileLock(name);
  try {
    // inspect後にoperationまたは画面が変わっていないことを、入力と同じsend lock内で再検証する。
    assertExpectedClaudeOperation(meta, operationId);
    const observed = parseClaudeApprovalScreen(captureScreen(name, CLAUDE_APPROVAL_SCREEN_LINES));
    if (observed.promptDigest !== observedPromptDigest) {
      throw new AitermError("The approval UI changed after inspect. Inspect again before deciding", 2);
    }
    const choice = observed.choices.find((entry) => entry.decision === approvalChoice);
    if (!choice) throw new AitermError(`The approval UI has no safe ${approvalChoice} choice`, 2);
    const sent = tmux("send-keys", "-t", name, String(choice.index), "Enter");
    if (sent.code !== 0) {
      throw new AitermError(`Could not send the Claude approval input: ${sent.stderr.trim() || `code=${sent.code}`}`, 2);
    }
    const at = new Date().toISOString();
    const result: ClaudeApprovalResult = {
      schema: "aiterm.claude-approval-result.v1",
      action,
      status: "submitted",
      session_id: name,
      operation_id: operationId,
      prompt_digest: observed.promptDigest,
      choices: observed.choices,
      selected_choice: approvalChoice,
      at,
    };
    // prompt本文は保存せず、相関ID・digest・選択だけをowner-only receiptへ残す。
    writeJson0600(agentClaudeApprovalReceiptPath(name, meta.launch_id), result);
    return result;
  } finally {
    releaseSendLock();
  }
}

function hasClaudeDispatchReceipt(meta: AgentMetadata, operationId: string): boolean {
  const file = agentClaudeDispatchReceiptPath(meta.aiterm_session, meta.launch_id, operationId);
  try {
    // receipt は createEmpty0600 が作る空ファイル。存在＝dispatch 済みで足りる。
    // owner・link 数・mode・symlink の検査は撤去した（オーナー裁定 2026-08-19）。
    return fs.statSync(file).isFile();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw new AitermError(`Cannot check the Claude dispatch receipt: ${(error as Error).message}`, 2);
  }
}


function setInitialPromptState(meta: AgentMetadata, state: InitialPromptState): void {
  meta.initial_prompt = state;
  writeAgentMetadata(meta);
}

// wait lock の鮮度猶予: lock は open(O_EXCL)→pid 書込みの2段なので、中身が読めない直後の lock を
// stale と誤判定しないための下限。これより古くて pid が読めない lock だけ残骸として回収する。
const WAIT_LOCK_FRESH_MS = 5_000;

interface WaitLockProbe {
  pid: number | null;
  at: string | null;
  live: boolean;
  // 同じ1回の読みで取ったlockの印と古さ。読めなかった時は無い。
  token?: string | null;
  ageMs?: number;
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // ESRCH=不在。EPERM 等の判定不能は生存扱い（誤回収より拒否に倒す）
    return (e as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

// wait lock が「生きた待機」か「消滅プロセスの残骸」かを判定する。
// 前提: 呼び出し側は in-memory agentWaitLocks を先に確認している。よって pid=自プロセスの lock は
// 例外経路で release が漏れた残骸と確定できる。
function probeWaitLock(p: string): WaitLockProbe {
  let pid: number | null = null;
  let at: string | null = null;
  let token: string | null = null;
  let ageMs = 0;
  try {
    const st = fs.lstatSync(p);
    if (!st.isFile() || st.isSymbolicLink()) return { pid: null, at: null, live: true };
    ageMs = Math.max(0, Date.now() - st.mtimeMs);
    const v = JSON.parse(fs.readFileSync(p, "utf8").split("\n", 1)[0]) as { pid?: unknown; at?: unknown; token?: unknown };
    if (typeof v.pid === "number" && Number.isInteger(v.pid) && v.pid > 0) pid = v.pid;
    if (typeof v.at === "string") at = v.at;
    if (typeof v.token === "string") token = v.token;
  } catch {
    /* pid 不明のまま鮮度判定に落ちる */
  }
  if (pid == null) return { pid: null, at, token, ageMs, live: ageMs < WAIT_LOCK_FRESH_MS };
  if (pid === process.pid) return { pid, at, token, ageMs, live: false };
  return { pid, at, token, ageMs, live: isPidAlive(pid) };
}

function unlinkStaleWaitLock(p: string): void {
  try {
    const st = fs.lstatSync(p);
    const uid = typeof process.getuid === "function" ? process.getuid() : null;
    if (st.isFile() && !st.isSymbolicLink() && (uid == null || st.uid === uid)) fs.unlinkSync(p);
  } catch {
    /* noop */
  }
}

function liveSendLocks(name: string | null): Array<{ session: string; pid: number | null; at: string | null }> {
  let files: string[];
  try {
    files = fs.readdirSync(SOCKDIR);
  } catch {
    return [];
  }
  const out: Array<{ session: string; pid: number | null; at: string | null }> = [];
  for (const f of files) {
    if (!f.endsWith(".send.lock")) continue;
    const session = f.slice(0, -".send.lock".length);
    if (name != null && session !== name) continue;
    const p = path.join(SOCKDIR, f);
    const probe = probeWaitLock(p);
    if (probe.live) out.push({ session, pid: probe.pid, at: probe.at });
    // dead send lockはここでunlinkしない。probe後に別processが同pathへ新しいlive lockを作る
    // ABAが起きると、そのlive lockを消して二重owner化できる。close/killAllがsessionを止めた後に掃除する。
  }
  return out;
}

function acquireSessionSendFileLock(name: string): () => void {
  const p = sendLockPath(name);
  const token = randomBytes(16).toString("hex");
  const nofollow = (fs.constants as Record<string, number>).O_NOFOLLOW ?? 0;
  const deadline = Date.now() + SESSION_SEND_LOCK_WAIT_MS;
  let fd: number | null = null;
  let lastProbe: WaitLockProbe = { pid: null, at: null, live: true };
  while (fd == null) {
    try {
      fd = fs.openSync(p, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | nofollow, 0o600);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      lastProbe = probeWaitLock(p);
      if (!lastProbe.live) {
        const detail = lastProbe.pid != null ? `pid ${lastProbe.pid}` : "owner unknown";
        throw new AitermError(
          `A stale lock from a previous send remains on session '${name}' (${detail}). ` +
            `It is not reclaimed automatically because that could interleave concurrent sends. ` +
            `Check the target with pty_list, close the session with pty_close, then recreate it with the same ID`,
          2,
        );
      }
      if (Date.now() >= deadline) {
        const detail = lastProbe.pid != null ? `pid ${lastProbe.pid}` : "owner unknown";
        throw new AitermError(
          `Another process is sending to session '${name}' (${detail}). Could not acquire the lock after waiting ${SESSION_SEND_LOCK_WAIT_MS}ms`,
          2,
        );
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, SESSION_SEND_LOCK_POLL_MS);
    }
  }
  try {
    fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, at: new Date().toISOString(), token }) + "\n", "utf8");
  } catch (error) {
    try {
      fs.closeSync(fd);
    } catch {
      /* noop */
    }
    // pathを再確認せずunlinkすると、外部置換後のlockを消し得る。書込失敗は残骸としてfail closedし、
    // close/killAllのsession停止後cleanupへ委ねる。
    throw error;
  }
  fs.closeSync(fd);
  try {
    fs.chmodSync(p, 0o600);
  } catch {
    /* Windows等でmode強制できなくてもOS user temp境界とO_EXCLは維持される */
  }
  return () => {
    try {
      const st = fs.lstatSync(p);
      if (!st.isFile() || st.isSymbolicLink()) return;
      const current = JSON.parse(fs.readFileSync(p, "utf8").split("\n", 1)[0]) as { token?: unknown };
      if (current.token === token) fs.unlinkSync(p);
    } catch {
      /* 別ownerのlockや置換済みpathは消さない */
    }
  };
}

// ── 同じagent sessionへの送信を1本ずつ通す（ADR 0088） ────
// 振り分け（差し込みか新しいturnか）から送り終えるまでの間に、入力受付待ちなどの待ちが挟まる。
// その間に次の1通が同じ状態を読むと、Claudeはturnの印の取り合いで後の1通が断られ、他のharnessは同じ入力欄へ2回貼る。
// Process-local order/ownership remains; independent MCP/remote clients serialize the same managed seat themselves.
const agentSendQueues = new Map<string, Promise<void>>();
const agentSendHeld = new Set<string>();
const agentSendOwner = new AsyncLocalStorage<symbol>();
const activeAgentSendOwner = new Map<string, symbol>();
let agentSendLockWaitMs = AGENT_SEND_LOCK_WAIT_MS;

export function __testSetAgentSendLockWaitMs(value: number | null): void {
  if (value !== null && (!Number.isSafeInteger(value) || value < 0)) throw new Error("wait must be a non-negative integer");
  agentSendLockWaitMs = value ?? AGENT_SEND_LOCK_WAIT_MS;
}

// `O_EXCL`で作れた時だけ持ち主になる。既に在れば null。
function tryCreateOwnedLock(p: string): string | null {
  const nofollow = (fs.constants as Record<string, number>).O_NOFOLLOW ?? 0;
  let fd: number;
  // A fresh container has no SOCKDIR until the first launch; close/send/resume/delete of a kept seat lock before that (a46 lab).
  fs.mkdirSync(path.dirname(p), { recursive: true, mode: 0o700 });
  try {
    fd = fs.openSync(p, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | nofollow, 0o600);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    // Windowsは、消している途中のfile（他のprocessがまだ開いている）と同じ名前を作るとEPERM／EACCESになる。
    if (code === "EEXIST" || (isWin && (code === "EPERM" || code === "EACCES"))) return null;
    throw e;
  }
  const token = randomBytes(16).toString("hex");
  try {
    // 書けなかったlockは中身が読めないまま残り、鮮度猶予の後に持ち主なしとして片付く。
    fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, at: new Date().toISOString(), token }) + "\n", "utf8");
  } finally {
    fs.closeSync(fd);
  }
  return token;
}

function releaseOwnedLock(p: string, token: string): void {
  try {
    const st = fs.lstatSync(p);
    if (!st.isFile() || st.isSymbolicLink()) return;
    const current = JSON.parse(fs.readFileSync(p, "utf8").split("\n", 1)[0]) as { token?: unknown };
    if (current.token === token) fs.unlinkSync(p);
  } catch {
    /* 別の持ち主のlockや置換済みpathは消さない */
  }
}

// 同じprocessの送信は待ち行列で1本になっているので、自分のpidのlockは外し損ねた残骸と読める（probeWaitLock）。
// このprocessが持っている最中のlockだけは、その読みから外す。
function probeAgentSendLock(name: string): WaitLockProbe {
  const probe = probeWaitLock(agentSendLockPath(name));
  return probe.pid === process.pid && agentSendHeld.has(name) ? { ...probe, live: true } : probe;
}

// 持ち主のpidが生きて見えても、lockより後に始まったprocessなら、終了した持ち主のpidを使い回した別のprocessである。
// 読みの粗さ（psの経過は1秒刻み）と小さな時計合わせで本人を別人と読まないよう、この秒数を越えて若い時だけ別人とする。
const AGENT_SEND_LOCK_OWNER_SLACK_S = 5;

function agentSendLockOwnerReplaced(probe: WaitLockProbe): boolean {
  if (!probe.live || probe.pid == null || probe.pid === process.pid) return false;
  const created = probe.at === null ? Number.NaN : Date.parse(probe.at);
  const lockAgeS = (Number.isFinite(created) ? Date.now() - created : probe.ageMs ?? 0) / 1000;
  let elapsed: number | null;
  try {
    elapsed = processElapsedSeconds(probe.pid);
  } catch {
    // 確かめられない時は、今まで通り生きていると読む（誤って片付けるより断る方に倒す）。
    return false;
  }
  return elapsed === null || elapsed + AGENT_SEND_LOCK_OWNER_SLACK_S < lockAgeS;
}

// 片付け役が印を持つのは一瞬。持ち主が終了しているか、鮮度猶予より古い印は、片付けの途中で残った物と読む。
// 古さでも読むのは、終了した片付け役のpidを別のprocessが使い回すと、pidだけでは生きて見えるため。
function agentSendReapMarkStuck(guard: string): boolean {
  const probe = probeWaitLock(guard);
  return !probe.live || (probe.ageMs ?? 0) >= WAIT_LOCK_FRESH_MS;
}

// 持ち主が終了したlockを片付ける。確かめてから消すまでの間に別のprocessが新しいlockを作ると生きたlockを消すので、
// 消す役を`.reap`の`O_EXCL`で1つに絞り、その中でもう一度確かめてから消す。lockが在る間は誰も新しいlockを作れない。
// replacedTokenは、持ち主が別人と確かめたlockの印。pidが生きて見えるので、確かめた時と同じlockの時だけ消す。
// done=片付けた（または片付ける物が無かった）／busy=別のprocessが片付け中／stuck=片付けの印が残っている
function reapDeadAgentSendLock(name: string, replacedToken: string | null = null): "done" | "busy" | "stuck" {
  const guard = agentSendReapPath(name);
  const token = tryCreateOwnedLock(guard);
  if (token === null) return agentSendReapMarkStuck(guard) ? "stuck" : "busy";
  try {
    const probe = probeAgentSendLock(name);
    if (!probe.live || (replacedToken !== null && probe.token === replacedToken)) {
      try {
        fs.unlinkSync(agentSendLockPath(name));
      } catch {
        /* 既に無い */
      }
    }
  } finally {
    releaseOwnedLock(guard, token);
  }
  return "done";
}

// ---- One time limit for a whole send (native-runtime.md, BugHub 8c23f7cd) ----
/** The whole send, from its arrival to the first write of its text. */
export const SEND_LIMIT_MS = 120_000;
/** Waiting for the process table without an answer: inside one send, and for a read outside a send that accepts unknown. */
export const SEND_TABLE_WAIT_MS = 10_000;
/** The table wait of pty_observe and of own_work. */
export const OBSERVE_TABLE_WAIT_MS = 30_000;

/** `aiterm/send_limit_ms` of a relaying Aiterm only shortens the limit; missing or invalid means our own. */
export function sendLimitMs(requested: unknown): number {
  return Number.isSafeInteger(requested) && (requested as number) > 0 ? Math.min(requested as number, SEND_LIMIT_MS) : SEND_LIMIT_MS;
}

/** State of one send call, in memory only: open -> written, or open -> expired. */
export class SendGate {
  private state: "open" | "written" | "expired" = "open";
  private readonly deadline: number;
  private tableWaitMs = SEND_TABLE_WAIT_MS;
  private tableUnknown: { error: unknown } | null = null;

  constructor(private readonly session: string, limitMs: number, private readonly signal?: AbortSignal) {
    this.deadline = performance.now() + limitMs;
  }

  get written(): boolean { return this.state === "written"; }

  private refusal(): AitermError {
    return Object.assign(new AitermError(
      `AGENT_SEND_BUSY: agent session '${this.session}' は送信の制限時間内に本文を書けなかったため、この送信を打ち切りました。` +
        AGENT_SEND_UNSENT, 2), { sendEffect: "not_started" as const });
  }

  /** A gate reads the clock itself: after a slow synchronous call it is reached before the overdue timer runs. */
  check(): void {
    if (this.state === "open" && (this.signal?.aborted || performance.now() >= this.deadline)) this.state = "expired";
    if (this.state === "expired") throw this.refusal();
  }

  /** The last gate, in the same synchronous step as the first write. Returns the milliseconds left. */
  write(): number {
    if (this.state === "written") return 0;
    const left = Math.floor(this.deadline - performance.now());
    if (left < 1) this.state = "expired";
    this.check();
    this.state = "written";
    return left;
  }

  /** Answers the caller as soon as the limit ends or the caller cancels; `work` goes on until its next gate. */
  answer<T>(work: Promise<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      const giveUp = () => {
        if (this.state === "written") return;
        this.state = "expired";
        reject(this.refusal());
      };
      const timer = setTimeout(giveUp, Math.max(0, this.deadline - performance.now()));
      this.signal?.addEventListener("abort", giveUp, { once: true });
      void work.then(resolve, reject).finally(() => {
        clearTimeout(timer);
        this.signal?.removeEventListener("abort", giveUp);
      });
    });
  }

  /** The process table for a check inside this send. Only waiting without an answer counts toward SEND_TABLE_WAIT_MS. */
  async table(): Promise<ProcessTable> {
    if (this.tableUnknown) return this.tableUnknown;
    const started = performance.now();
    const table = await readProcessTableAhead(this.tableWaitMs);
    if ("rows" in table) this.tableWaitMs = SEND_TABLE_WAIT_MS;
    else {
      this.tableWaitMs -= performance.now() - started;
      if (this.tableWaitMs <= 0 || (table.error as ProcessProbeError).processFailure?.code === "ETIMEDOUT") this.tableUnknown = table;
    }
    return table;
  }
}

const sendGate = new AsyncLocalStorage<SendGate>();
const sendProcessTable = (): Promise<ProcessTable | undefined> => sendGate.getStore()?.table() ?? readProcessTableAhead();

/** A limit dialog is closed with a key that must not reach another program, so an unknown table refuses the send. */
async function assertDialogTableKnown(name: string): Promise<ProcessTable | undefined> {
  const table = await sendProcessTable();
  if (table && "error" in table) throw Object.assign(new AitermError(
    `AGENT_SEND_BUSY: agent session '${name}' は利用上限の画面を閉じる前の確認（process表の読み取り）ができません。${AGENT_SEND_UNSENT}`, 2),
  { sendEffect: "not_started" as const });
  return table;
}

// 順番が来なかった時の断りの末尾。同じ行列に並ぶ設定替え（ADR 0120）は、何も変えていない事を書く。
const AGENT_SEND_UNSENT = "文字列は送信していません。少し後で再度 pty_send してください。";
const AGENT_CONFIGURE_UNCHANGED = "設定は変えていません。少し後で再度 agent_configure してください。";

// BellTeamのため: 先頭の「AGENT_SEND_BUSY: agent session '<名前>' は」と、文中の「文字列は送信していません。」で
// 未送信の断りを見分けている（2026-10-05）。この2か所を変える時は、変える前に知らせる。
function agentSendBusyError(name: string, pid: number | null, waitMs: number, untouched = AGENT_SEND_UNSENT): AitermError {
  return Object.assign(new AitermError(
    `AGENT_SEND_BUSY: agent session '${name}' は${pid != null ? `別プロセス（pid ${pid}）` : "先に受け付けた送信"}の処理中です。` +
      `${waitMs}ms待っても順番が来ませんでした。${untouched}`,
    2,
  ), { sendEffect: "not_started" as const });
}

function withAgentNativeOperation<T>(name: string, mutates: boolean, body: () => T): T {
  assertSessionName(name);
  if (!isAgentSession(name)) return body();
  let verified: boolean;
  try { verified = hasVerifiedNativeSessionTarget(name); }
  catch (error) { throw typedNativeIdentity(error, name, tryLoadAgentMetadata(name)?.launch_id ?? ""); }
  const owner = activeAgentSendOwner.get(name);
  const owns = owner !== undefined ? agentSendOwner.getStore() === owner : verified && agentSendHeld.has(name);
  // An actual pinned creation/resume may inspect its TUI before publication is ready.
  if (verified && (!mutates || owns)) return body();
  const unavailable = () => new AitermError("AGENT_RESUME_UNCONFIRMED: The seat is hibernating, stopping or resuming, or is processing other input. Nothing was done.", 2);
  const execute = () => {
    const meta = loadAgentMetadata(name);
    if (readAgentLifecycle(meta) || agentDormantState(meta)) throw unavailable();
    return withAgentResumeTarget(meta, body);
  };
  if (!mutates || owns) return execute();
  // Another same-process input owner holds this seat (the file lock removed in 0.63.12 used to refuse this).
  // A verified creation/resume frame is pinned to its own new native, so an older generation's owner does not block it.
  if (owner !== undefined && !verified) throw unavailable();
  const mine = Symbol(name);
  agentSendHeld.add(name); activeAgentSendOwner.set(name, mine);
  try { return agentSendOwner.run(mine, execute); }
  finally { activeAgentSendOwner.delete(name); agentSendHeld.delete(name); }
}

async function withAgentSendLock<T>(name: string, run: () => Promise<T>, untouched = AGENT_SEND_UNSENT, pinResume = true): Promise<T> {
  const launchId = tryLoadAgentMetadata(name)?.launch_id;
  const waitMs = agentSendLockWaitMs;
  const previous = agentSendQueues.get(name) ?? Promise.resolve();
  let leave!: () => void;
  const mine = new Promise<void>((resolve) => {
    leave = resolve;
  });
  // 待ち切れずに抜けた送信の後ろも、前の送信が終わるまで待つ。行列の控えは、ここまでの送信が全部終わってから消す。
  const tail = previous.then(() => mine);
  agentSendQueues.set(name, tail);
  void tail.then(() => {
    if (agentSendQueues.get(name) === tail) agentSendQueues.delete(name);
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const myTurn = await Promise.race([
      previous.then(() => true),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), waitMs);
      }),
    ]);
    clearTimeout(timer);
    if (!myTurn) throw agentSendBusyError(name, null, waitMs, untouched);
    const mine = Symbol(name);
    agentSendHeld.add(name); activeAgentSendOwner.set(name, mine);
    try {
      const current = tryLoadAgentMetadata(name);
      const resumed = launchId && current?.resumed_from === launchId
        && readAgentResumeAttempt({ aiterm_session: name, launch_id: launchId })?.next_launch_id === current.launch_id;
      if (current?.launch_id !== launchId && !resumed) throw new ExecutionError("EXECUTION_STALE_GENERATION");
      return await agentSendOwner.run(mine, async () => {
        const held = tryLoadAgentMetadata(name);
        try {
          if (held) settleInterruptedStop(held, readAgentLifecycle(held)?.state === "stopping" ? await readProcessTableAhead() : undefined);
        } catch (error) {
          // Kept (protects a live stop's pane from a wrong-target close): "stopping" stays until the table reads again, so not sent, try again.
          if (!(error instanceof ProcessProbeError)) throw error;
          throw Object.assign(new AitermError(`AGENT_SEND_BUSY: agent session '${name}' は止める処理の記録が残っていて、その片付けを確かめられません（${error.message}）。${untouched}`, 2), { sendEffect: "not_started" as const });
        }
        const meta = pinResume ? held : null;
        if (meta && !readAgentLifecycle(meta)) {
          const uncertain = () => new AgentResumeError("AGENT_RESUME_UNCONFIRMED", "復帰対象のnativeを確認できません。本文は送信していません。", name, meta.launch_id);
          let failed: boolean;
          try {
            failed = !!failedCodexResumeRecipe(meta);
            const old = meta.resumed_from ? readAgentResumeAttempt({ aiterm_session: name, launch_id: meta.resumed_from }) : null;
            if (old?.state === "failed" && old.next_launch_id === meta.launch_id && !hasCompletedResumeRecovery(meta) && !failed) throw uncertain();
          } catch { throw uncertain(); }
          if (failed) {
            const native = observeExecutionNativeSessions(name);
            if (native.state !== "known") throw uncertain();
            if (!native.sessions.some(row => row.session_id === name)) return await run();
            try { await verifyDarwinBirths(meta); } catch { throw uncertain(); }
            let entered = false;
            try { return await withAgentResumeTarget(meta, () => { entered = true; return run(); }); }
            catch (error) { if (entered) throw error; throw uncertain(); }
          }
          // A vanished native (e.g. container restart) is not pinned: adopt it as a restart hibernation, then resume.
          if (vanishedAgentNative(meta)) { adoptVanishedAgentNative(meta); return await run(); }
          try { await verifyDarwinBirths(meta); }
          catch (error) { throw typedNativeIdentity(error, name, meta.launch_id, false); }
          return await withAgentResumeTarget(meta, run);
        }
        return await run();
      });
    } finally {
      activeAgentSendOwner.delete(name); agentSendHeld.delete(name);
    }
  } finally {
    clearTimeout(timer);
    leave();
  }
}

// pty_closeの掃除。生きた持ち主のlockは残す（その送信はsessionが無くなった所で失敗し、自分のlockを外す）。
// 持ち主が終了したlock、pidを使い回されて生きて見えるlock、残った片付けの印は片付ける。
function cleanupAgentSendLock(name: string): void {
  const guard = agentSendReapPath(name);
  try {
    if (fs.existsSync(guard) && agentSendReapMarkStuck(guard)) fs.unlinkSync(guard);
    if (!fs.existsSync(agentSendLockPath(name))) return;
    const probe = probeAgentSendLock(name);
    reapDeadAgentSendLock(name, agentSendLockOwnerReplaced(probe) ? probe.token ?? null : null);
  } catch {
    /* 掃除の失敗で閉じる処理を止めない */
  }
}

// close/killAll 用: 生きた別プロセス待機の wait lock を列挙する（stale 残骸は数えない）。
function liveWaitLocks(name: string | null): Array<{ session: string; pid: number | null; at: string | null }> {
  const dir = existingAgentsDir();
  if (!dir) return [];
  let files: string[];
  try {
    files = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const out: Array<{ session: string; pid: number | null; at: string | null }> = [];
  for (const f of files) {
    if (!f.endsWith(".wait.lock")) continue;
    const session = f.slice(0, f.indexOf("."));
    if (name != null && session !== name) continue;
    const probe = probeWaitLock(path.join(dir, f));
    if (probe.live) out.push({ session, pid: probe.pid, at: probe.at });
  }
  return out;
}




function parseAgentDoneEvent(line: string, meta: AgentMetadata): AgentDoneParseResult {
  let obj: unknown;
  try {
    obj = JSON.parse(line);
  } catch {
    return { event: null, malformed: true };
  }
  const ev = obj as Partial<AgentDoneEvent>;
  if (
    ev.type !== "agent_done" ||
    ev.vendor !== meta.kind ||
    ev.aiterm_session !== meta.aiterm_session ||
    ev.launch_id !== meta.launch_id ||
    (ev.done_status !== "turn_done" && !(meta.kind === "antigravity" && ev.done_status === "turn_error"))
  ) {
    return { event: null, malformed: false };
  }
  if (meta.vendor_session_id && ev.vendor_session_id !== meta.vendor_session_id) {
    return { event: null, malformed: false };
  }
  if (
    meta.kind === "claude" &&
    (typeof ev.vendor_session_id !== "string" ||
      !ev.vendor_session_id ||
      (ev.operation_id != null &&
        (typeof ev.operation_id !== "string" || !OPERATION_ID_RE.test(ev.operation_id))) ||
      typeof ev.result_digest !== "string" ||
      !/^[0-9a-f]{64}$/.test(ev.result_digest) ||
      !Number.isInteger(ev.result_bytes) ||
      (ev.result_bytes as number) < 0 ||
      (ev.result_bytes as number) > CLAUDE_RESULT_MAX_BYTES)
  ) {
    return { event: null, malformed: true };
  }
  return {
    event: {
      type: "agent_done",
      vendor: meta.kind,
      aiterm_session: meta.aiterm_session,
      launch_id: meta.launch_id,
      vendor_session_id: typeof ev.vendor_session_id === "string" ? ev.vendor_session_id : null,
      turn_id: typeof ev.turn_id === "string" ? ev.turn_id : null,
      operation_id:
        typeof ev.operation_id === "string" && OPERATION_ID_RE.test(ev.operation_id) ? ev.operation_id : null,
      ...(typeof ev.input_id === "string" && /^[a-f0-9]{32}$/.test(ev.input_id) ? { input_id: ev.input_id } : {}),
      reason: typeof ev.reason === "string" ? ev.reason : "Stop",
      done_status: ev.done_status === "turn_error" ? "turn_error" : "turn_done",
      stop_hook_active: !!ev.stop_hook_active,
      result_digest: typeof ev.result_digest === "string" && /^[0-9a-f]{64}$/.test(ev.result_digest) ? ev.result_digest : undefined,
      result_bytes: Number.isInteger(ev.result_bytes) && (ev.result_bytes as number) >= 0 ? ev.result_bytes : undefined,
      ...(typeof ev.error === "string" && ev.error ? { error: ev.error.slice(0, 2000) } : {}),
      at: typeof ev.at === "string" ? ev.at : new Date().toISOString(),
    },
    malformed: false,
  };
}

type ClaudeInputTranscript = NonNullable<ClaudeOperationMarker["transcript"]>;
/** What the event log says about one input: its own reservation, the release of it, and the first input reserved after it. */
interface ClaudeInputBoundary {
  own: { event_cursor: number; operation_id: string | null; transcript: ClaudeInputTranscript | null; at: string } | null;
  released: { transcript_cursor?: number } | null;
  next: { transcript: ClaudeInputTranscript | null } | null;
}

function readClaudeInputLine(boundary: ClaudeInputBoundary, line: string, inputId: string): void {
  if (!line.includes('"input_re')) return;
  let record: any;
  try { record = JSON.parse(line); } catch { return; }
  if (record?.type === "input_reserved") {
    if (record.input_id === inputId) boundary.own = record;
    else if (boundary.own) boundary.next ??= record;
  } else if (record?.type === "input_released" && record.input_id === inputId) boundary.released = record;
}

/** Where this input's part of the transcript ends; `size` while nothing later bounds it. */
function claudeInputTranscriptEnd({ own, released, next }: ClaudeInputBoundary, size: number): number {
  let end = Math.min(size, released?.transcript_cursor ?? size);
  if (next) {
    const from = own!.transcript, to = next.transcript;
    // A later input without a comparable cursor (the file was replaced): nothing here can be told apart from its turn.
    end = from && to && from.session_id === to.session_id && (from.device === null || (from.device === to.device && from.inode === to.inode))
      && to.cursor >= from.cursor ? Math.min(end, to.cursor) : Math.min(end, from?.cursor ?? 0);
  }
  return end;
}

/** The record releaseStaleMachineMarker leaves for an input that will never complete. */
function isInputReleasedLine(line: string, inputId: string): boolean {
  if (!line.includes('"input_released"')) return false;
  try { const record = JSON.parse(line); return record?.type === "input_released" && record.input_id === inputId; } catch { return false; }
}

function scanAgentDoneLines(
  lines: string[],
  meta: AgentMetadata,
  expectedOperationId: string | null = null,
  expectedInputId?: string,
): AgentDoneScanResult {
  let malformedEvents = 0;
  let candidate: AgentDoneEvent | null = null;
  for (const line of lines) {
    if (!line.trim()) continue;
    if (Buffer.byteLength(line, "utf8") > 64 * 1024) {
      malformedEvents++;
      continue;
    }
    const parsed = parseAgentDoneEvent(line, meta);
    if (parsed.malformed) {
      malformedEvents++;
      continue;
    }
    const ev = parsed.event;
    if (!ev) continue;
    if (expectedOperationId && ev.operation_id !== expectedOperationId) continue;
    if (expectedInputId && ev.input_id !== expectedInputId) continue;
    if (meta.vendor_session_id) return { event: ev, malformedEvents, ambiguousHarnessSession: false };
    if (
      candidate?.vendor_session_id &&
      ev.vendor_session_id &&
      candidate.vendor_session_id !== ev.vendor_session_id
    ) {
      return { event: null, malformedEvents, ambiguousHarnessSession: true };
    }
    if (!candidate) candidate = ev;
  }
  return { event: candidate, malformedEvents, ambiguousHarnessSession: false };
}

function bindAgentHarnessSession(meta: AgentMetadata, ev: AgentDoneEvent): void {
  if (!meta.vendor_session_id && ev.vendor_session_id) {
    meta.vendor_session_id = ev.vendor_session_id;
  }
}

// 復旧案内の aiterm-wait は --cursor 0 を明示する: cursor 省略時の既定は waiter 起動時 EOF のため、
// 案内表示〜実行の間に done event が書かれていると読み飛ばして timeout まで座る。event file は
// per-launch 新規作成＋launch_id フィルタ付き走査なので、0 起点は取りこぼしゼロかつ安全。
function bindCompletedInitialPrompt(meta: AgentMetadata): void {
  if (meta.initial_prompt !== "pending" && meta.initial_prompt !== "sent") return;
  // An interrupted or failed startup turn on a machine seat ends without a Stop: once its marker is released, it is over.
  if (isClaudeMachine(meta)) {
    releaseStaleClaudeMachineTurn(meta);
    const state = readClaudeMachineState(meta);
    // An exited host can never end its startup turn, so there is nothing to wait for.
    if (state?.exited || (state?.started_commands && state.state === "idle" && state.last_result && !readClaudeOperationMarker(meta) && !latestAgentDoneEvent(meta))) {
      setInitialPromptState(meta, "done");
      return;
    }
  }
  if (meta.kind === "codex") {
    const done = latestCodexCompletion(meta, readTranscriptLines);
    if (!done) {
      throw new AitermError(
        `agent session '${meta.aiterm_session}' is waiting for the startup prompt to complete. ${agentWaitGuide(meta.aiterm_session)}`,
        2,
      );
    }
    bindAgentHarnessSession(meta, done);
    setInitialPromptState(meta, "done");
    return;
  }
  if (isAcpMachineSeat(meta)) {
    const done = latestAcpCompletion(meta);
    if (!done) {
      throw new AitermError(
        `agent session '${meta.aiterm_session}' is waiting for the startup prompt to complete. ${agentWaitGuide(meta.aiterm_session)}`,
        2,
      );
    }
    bindAgentHarnessSession(meta, done);
    setInitialPromptState(meta, "done");
    return;
  }
  if (meta.kind === "cursor" && meta.completion_route === "cursor_transcript") {
    const done = latestCursorCompletion(meta, readTranscriptLines);
    if (!done) {
      throw new AitermError(
        `agent session '${meta.aiterm_session}' is waiting for the startup prompt to complete. ${agentWaitGuide(meta.aiterm_session)}`,
        2,
      );
    }
    bindAgentHarnessSession(meta, done);
    setInitialPromptState(meta, "done");
    return;
  }
  if (meta.kind === "grok" && meta.completion_route === "grok_transcript") {
    if (!latestGrokCompletion(meta, readTranscriptLines)) {
      throw new AitermError(
        `agent session '${meta.aiterm_session}' is waiting for the startup prompt to complete. ${agentWaitGuide(meta.aiterm_session)}`,
        2,
      );
    }
    setInitialPromptState(meta, "done");
    return;
  }
  const size = safeStatSize(meta.event_file);
  if (size === 0) {
    throw new AitermError(
      `agent session '${meta.aiterm_session}' is waiting for the startup prompt to complete. ${agentWaitGuide(meta.aiterm_session)}`,
      2,
    );
  }
  const text = readFileRange(meta.event_file, 0, size).toString("utf8");
  const lines = text.split("\n");
  const tail = lines.pop() ?? "";
  const scanned = scanAgentDoneLines(lines, meta);
  if (scanned.ambiguousHarnessSession) {
    throw new AitermError("The agent event file mixes multiple vendor_session_id values. Close the session and start it again.", 2);
  }
  if (!scanned.event) {
    // Reservation lines alone mean the startup turn simply has not ended.
    if (!scanned.malformedEvents && !tail.trim()) {
      throw new AitermError(
        `agent session '${meta.aiterm_session}' is waiting for the startup prompt to complete. ${agentWaitGuide(meta.aiterm_session)}`,
        2,
      );
    }
    const malformed = scanned.malformedEvents ? ` malformed_events=${scanned.malformedEvents}` : "";
    const partial = tail.trim() ? " partial_event=true" : "";
    throw new AitermError(
      `Cannot yet confirm the startup prompt completion event of agent session '${meta.aiterm_session}'. ${agentWaitGuide(meta.aiterm_session)}${malformed}${partial}`,
      2,
    );
  }
  bindAgentHarnessSession(meta, scanned.event);
  setInitialPromptState(meta, "done");
}


function latestAgentDoneEvent(meta: AgentMetadata, expectedOperationId: string | null = null,
  expectedInputId: string | null = null): AgentDoneEvent | null {
  if (isAcpMachineSeat(meta)) return latestAcpCompletion(meta);
  if (meta.kind === "codex") return latestCodexCompletion(meta, readTranscriptLines);
  if (meta.kind === "cursor" && meta.completion_route === "cursor_transcript") {
    return latestCursorCompletion(meta, readTranscriptLines);
  }
  if (meta.kind === "grok" && meta.completion_route === "grok_transcript") {
    return latestGrokCompletion(meta, readTranscriptLines);
  }
  const size = safeStatSize(meta.event_file);
  if (size === 0) return null;
  const isTailRead = size > AGENT_EVENT_TAIL_BYTES;
  let text = readFileRange(meta.event_file, isTailRead ? size - AGENT_EVENT_TAIL_BYTES : 0, size).toString("utf8");
  if (isTailRead) {
    const firstNewline = text.indexOf("\n");
    if (firstNewline === -1) return null;
    text = text.slice(firstNewline + 1);
  }
  let latest: AgentDoneEvent | null = null;
  for (const line of text.split("\n")) {
    if (!line.trim() || Buffer.byteLength(line, "utf8") > 64 * 1024) continue;
    const parsed = parseAgentDoneEvent(line, meta);
    if (parsed.event && (!expectedOperationId || parsed.event.operation_id === expectedOperationId)
      && (!expectedInputId || parsed.event.input_id === expectedInputId)) latest = parsed.event;
  }
  return latest;
}

function completedClaudeOperationEvent(meta: AgentMetadata, operationId: string): AgentDoneEvent | null {
  const size = safeStatSize(meta.event_file);
  if (size === 0) return null;
  if (size > AGENT_EVENT_MAX_BYTES) {
    throw new AitermError("Cannot safely retrieve the Claude operation because the agent event file is too large", 2);
  }
  const text = readFileRange(meta.event_file, 0, size).toString("utf8");
  const lines = text.split("\n");
  const tail = lines.pop() ?? "";
  if (tail.length > 0) throw new AitermError("The Claude operation event file has an incomplete line", 2);
  let match: AgentDoneEvent | null = null;
  for (const line of lines) {
    if (!line.trim()) continue;
    if (Buffer.byteLength(line, "utf8") > 64 * 1024) {
      throw new AitermError("A Claude operation event line exceeds the limit", 2);
    }
    const parsed = parseAgentDoneEvent(line, meta);
    if (parsed.malformed) throw new AitermError("Invalid Claude operation event", 2);
    if (!parsed.event || parsed.event.operation_id !== operationId) continue;
    if (match !== null) throw new AitermError("Duplicate Claude operation completion event", 2);
    match = parsed.event;
  }
  return match;
}

function recoverAgentHarnessSession(meta: AgentMetadata): void {
  if (isAcpMachineSeat(meta)) {
    const sid = bindAcpMachineSession(meta);
    if (!sid) return;
    if (meta.initial_prompt === "pending" && latestAcpCompletion(meta)) setInitialPromptState(meta, "done");
    return;
  }
  if (meta.kind === "antigravity") { bindAntigravitySession(meta); return; }
  if (meta.vendor_session_id) return;
  if (meta.kind === "codex") {
    const transcript = bindCodexTranscriptSession(meta);
    if (!transcript) return;
    if (meta.initial_prompt === "pending" && latestCodexCompletion(meta, readTranscriptLines)) setInitialPromptState(meta, "done");
    return;
  }
  if (isAcpMachineSeat(meta)) {
    const sid = bindAcpMachineSession(meta);
    if (!sid) return;
    if (meta.initial_prompt === "pending" && latestAcpCompletion(meta)) setInitialPromptState(meta, "done");
    return;
  }
  if (meta.kind === "cursor") {
    const transcript = bindCursorTranscriptSession(meta);
    if (!transcript) return;
    if (meta.initial_prompt === "pending" && latestCursorCompletion(meta, readTranscriptLines)) setInitialPromptState(meta, "done");
    return;
  }
  const size = safeStatSize(meta.event_file);
  if (size === 0) return;
  if (size > AGENT_EVENT_MAX_BYTES) {
    throw new AitermError(
      "Cannot safely recover the session after timeout because the agent event file is too large. Close the session and start it again.",
      2,
    );
  }
  const text = readFileRange(meta.event_file, 0, size).toString("utf8");
  const lines = text.split("\n");
  lines.pop(); // hook は newline 完結eventだけを確定済みとして扱う。
  const scanned = scanAgentDoneLines(lines, meta);
  if (scanned.ambiguousHarnessSession) {
    throw new AitermError(
      "The agent event file mixes multiple vendor_session_id values. Close the session and start it again.",
      2,
    );
  }
  if (!scanned.event?.vendor_session_id) return;
  bindAgentHarnessSession(meta, scanned.event);
  writeAgentMetadata(meta);
}

function agentCompletionCursor(meta: AgentMetadata): number {
  // ACP first: a grok-machine seat also carries completion_route "grok_transcript", but its waiter reads the launch stream.
  if (isAcpMachineSeat(meta)) {
    bindAcpMachineSession(meta);
    return acpTurnBoundary(meta);
  }
  if (meta.kind === "grok" && meta.completion_route === "grok_transcript") {
    const transcript = grokEventsTranscript(meta);
    return transcript ? safeStatSize(transcript) : 0;
  }
  if (meta.kind === "cursor" && meta.completion_route === "cursor_transcript") {
    bindCursorTranscriptSession(meta);
    return cursorTurnBoundary(meta);
  }
  if (meta.kind !== "codex") return safeStatSize(meta.event_file);
  const transcript = bindCodexTranscriptSession(meta);
  if (meta.completion_route !== "codex_transcript") {
    meta.completion_route = "codex_transcript";
    writeAgentMetadata(meta);
  }
  return transcript ? codexCursorAt(meta, transcript, safeStatSize(transcript)) : 0;
}

function transcriptUnavailable(): never {
  throw new AitermError(`TRANSCRIPT_UNAVAILABLE: There is no transcript yet. Fetch it again after the turn completes. ${agentWaitGuide()}`, 2);
}

/** 完了したturnの回答が空だった時に、人とAIが読む表示へ出す文。機械はstructuredContentのanswer_emptyを見る。 */
const AGENT_ANSWER_EMPTY_NOTICE = "This turn completed, but the answer body was empty.";

function transcriptNotFound(vendor: AgentKind): never {
  throw new AitermError(
    `TRANSCRIPT_NOT_FOUND: Could not identify the final assistant message (harness=${agentHarness(vendor)}, vendor=${vendor}). Check with screen.`,
    2,
  );
}

function* readTranscriptLines(file: string, from = 0): Generator<string> {
  try {
    yield* fileLines(file, from);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") transcriptUnavailable();
    throw new AitermError(`Cannot read the transcript: ${(e as Error).message}`, 2);
  }
}

/** The parsed records of the lines holding `needle`; a half-written line is skipped. */
function readTranscriptRows(file: string, needle: string): unknown[] {
  const rows: unknown[] = [];
  for (const line of readTranscriptLines(file)) {
    if (!line.includes(needle)) continue;
    try { rows.push(JSON.parse(line)); } catch { /* not a whole record */ }
  }
  return rows;
}

const CLAUDE_COMPLETION_MARKER_SETTLE_TIMEOUT_MS = 1_000;

function claudeCompletionWasPublishedAfterMarker(
  meta: AgentMetadata,
  marker: ClaudeOperationMarker,
): boolean {
  let markerStat: fs.Stats;
  let resultStat: fs.Stats;
  try {
    markerStat = fs.lstatSync(agentClaudeOperationPath(meta.aiterm_session, meta.launch_id));
    resultStat = fs.lstatSync(meta.result_file ?? "");
  } catch {
    return false;
  }
  if (resultStat.mtimeMs < markerStat.mtimeMs) return false;
  const done = latestAgentDoneEvent(meta, marker.operationId);
  return done !== null && done.operation_id === marker.operationId;
}

async function settlePublishedClaudeCompletionMarker(
  meta: AgentMetadata,
  marker: ClaudeOperationMarker,
): Promise<ClaudeOperationMarker | null> {
  if (!claudeCompletionWasPublishedAfterMarker(meta, marker)) return marker;
  const deadline = performance.now() + CLAUDE_COMPLETION_MARKER_SETTLE_TIMEOUT_MS;
  let active: ClaudeOperationMarker | null = marker;
  while (active && performance.now() < deadline) {
    await sleep(AGENT_DONE_POLL_MS);
    active = readClaudeOperationMarker(meta);
  }
  return active;
}

export interface AgentTranscriptResult {
  text: string;
  display: string;
  vendor: AgentKind;
  turn_id: string | null;
  harness: string;
  raw_chars: number;
  /** 完了したturnの回答が空だった時だけtrue。その時textは空文字列。回答を読めなかった時は誤りを投げる。 */
  answer_empty: boolean;
}

/**
 * BellTeamのため: agent sessionの現在（または直前）のturnの合間の言葉。agent sessionでなければnull。
 * fromを渡した時は、その位置（差し込みの返りか、席の今の番が渡した位置）より後の言葉（ADR 0122）。
 */
export function readSessionInterimWords(name: string, after: number, from: InterimFrom | null = null): InterimWordsResult | null {
  assertSessionName(name);
  const dir = existingAgentsDir();
  if (!dir || !agentFilesOf(dir, name).some((f) => f.endsWith(".agent.json"))) return null;
  return readInterimWords(loadAgentMetadata(name), after, from);
}

export interface SeatTurnsResult {
  schema: "aiterm.seat-turns.v1";
  seats: Array<{
    session_id: string;
    launch_id: string;
    harness: AgentHarness;
    /** Codex native turn/tracking, or a live-observed managed parent span with null tracking. */
    turn: (Extract<SeatTurn, { state: "running" }> & { wait_process: AgentWaitProcess }) | ManagedSeatTurn | null;
  }>;
  /** Seats another live reader held this instant: no row, the caller keeps their last state. */
  unread: string[];
}

/**
 * Existing caller-only seat metadata. Codex keeps native tracking; other four
 * read current original-pane activity, with observation identity and no waiter.
 */
export function readSeatTurns(sessionIds: string[]): SeatTurnsResult {
  const seats: SeatTurnsResult["seats"] = [], unread: string[] = [];
  const observedAt = new Map<string, number>();
  let native: ReturnType<typeof listNativeSessionRows> | { error: unknown } | null = null;
  // One listing for the call, failed or not: it answers every hibernated seat, and every Claude seat with no lifecycle whose
  // native session vanished (pty_list "vanished"). Neither runs a turn.
  const vanished = (name: string) => {
    if (!native) try { native = listNativeSessionRows(); } catch (error) { native = { error }; }
    if ("error" in native) throw native.error;
    if (native.unread.includes(name)) throw new PaneReadFailure("Cannot get the session list: a session was not read", 2);
    return !native.rows.some(([listed]) => listed === name);
  };
  for (const name of sessionIds) {
    const meta = tryLoadAgentMetadata(name);
    if (!meta) continue;
    let turn: SeatTurn | ManagedSeatTurn | null | typeof SPAN_HELD = null;
    try {
      const state = agentDormantState(meta);
      turn = state ? (state === "hibernated" && observeDormantSeat(name, meta, state, () => !vanished(name)).state === "hibernated"
          ? { state: "idle" } : null)
        : meta.kind === "codex" ? codexSeatTurn(meta) ?? freshCodexSeatTurn(meta)
        : meta.kind === "claude" && vanished(name) ? { state: "idle" } : readManagedSeatTurn(meta);
    } catch { /* 読めない席は、分からないまま返す */ }
    if (turn === SPAN_HELD) { unread.push(name); continue; }
    if (meta.kind !== "codex") observedAt.set(name, performance.now());
    seats.push({ session_id: name, launch_id: meta.launch_id, harness: agentHarness(meta),
      turn: turn?.state === "running" && turn.event_cursor !== null
        ? { ...turn, wait_process: agentWaitProcess(name, turn.event_cursor) } : turn });
  }
  for (const seat of seats) if (seat.harness !== "codex-cli"
    && performance.now() - observedAt.get(seat.session_id)! >= 15_000) seat.turn = null;
  return { schema: "aiterm.seat-turns.v1", seats, unread };
}

/**
 * Codex writes no rollout before its first input, so codexSeatTurn has nothing to read for a fresh launch. A launch that
 * never took input (Aiterm records every input it types) and whose pane is a ready composer has no turn to hide: idle,
 * the rule the other harnesses got in 0.64.1 / 0.68.1. Any recorded input keeps the rollout as the only source.
 */
export function freshCodexSeatTurn(meta: AgentMetadata, paneState = () => observeSession(meta.aiterm_session).state): { state: "idle" } | null {
  if (!codexSeatAwaitingRollout(meta)) return null;
  const activity = readAgentActivity(meta);
  if (!activity.tracked || activity.last_input_at !== null) return null;
  return paneState() === "idle" ? { state: "idle" } : null;
}

function managedSeatConversation(meta: AgentMetadata): string | null {
  if (isAcpMachineSeat(meta)) {
    const id = readAcpMachineState(meta)?.session_id;
    return typeof id === "string" && id.length > 0 && (!meta.vendor_session_id || meta.vendor_session_id === id) ? id : null;
  }
  if (meta.kind === "antigravity") {
    const bound = antigravityBinding(meta);
    return bound && (!meta.vendor_session_id || meta.vendor_session_id === bound.conversation_id) ? bound.conversation_id : null;
  }
  if (meta.kind === "cursor") {
    const file = cursorTranscript(meta);
    const id = file ? cursorTranscriptSessionId(file) : null;
    return id && (!meta.vendor_session_id || meta.vendor_session_id === id) ? id : null;
  }
  return meta.vendor_session_id;
}

function managedSeatTerminal(meta: AgentMetadata): string | null {
  const acp = isAcpMachineSeat(meta);
  const file = acp ? agentAcpMachineFilePath(meta.aiterm_session, meta.launch_id, "stream")
    : meta.kind === "cursor" ? cursorTranscript(meta) : meta.kind === "grok" ? grokEventsTranscript(meta) : meta.event_file;
  if (!file) return null;
  try {
    const before = fs.statSync(file);
    if (!before.isFile() || before.size === 0 || readFileRange(file, before.size - 1, before.size).toString() !== "\n") return null;
    const done = latestAgentDoneEvent(meta);
    let identity: unknown = done ? (acp ? done : { ...done, at: null }) : null;
    if (done && !acp && (meta.kind === "claude" || meta.kind === "antigravity")) {
      identity = null;
      const tail = readFileRange(file, Math.max(0, before.size - AGENT_EVENT_TAIL_BYTES), before.size).toString("utf8");
      for (const line of tail.split("\n")) {
        try {
          const raw = JSON.parse(line), parsed = parseAgentDoneEvent(line, meta);
          if (parsed.event && typeof raw.at === "string" && Number.isFinite(Date.parse(raw.at))) identity = line;
        } catch { /* An incomplete/unrelated record is not a positive terminal. */ }
      }
    }
    const after = fs.statSync(file);
    if (!done || before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size
      || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) return null;
    // Cursor/Grok adapters supply read-time `at`; it is not a lifecycle boundary.
    return identity ? createHash("sha256").update(JSON.stringify(identity)).digest("hex") : null;
  } catch { return null; }
}

/** Where a later self-started turn's words begin. Cursor rewrites its tail at turn start and Antigravity has no word reader: null. */
function managedSpanStart(meta: AgentMetadata): string | null {
  if (meta.kind !== "claude" && meta.kind !== "grok") return null;
  try { return interimFromToken(interimFromNow(meta, agentCompletionCursor(meta))); } catch { return null; }
}

function readManagedSeatTurn(meta: AgentMetadata): ManagedSeatTurn | null | typeof SPAN_HELD {
  const started = performance.now();
  const result = withManagedSpan(meta, file => {
    const conversation = managedSeatConversation(meta);
    if (!conversation) return null;
    const proof = readAgentResumeNative(meta);
    if (proof) verifyAgentResumeNative(meta, proof);
    const before = observeSessionNative(meta.aiterm_session);
    const live = before.result;
    if (live.pane_alive !== true || live.harness_alive !== true || !live.pane_process || !live.harness_process
      || before.native?.agent?.stopped === true || live.launch_id !== meta.launch_id) return null;
    const look = (): ManagedSeatTurn | null => {
      const captured = tmux("capture-pane", "-p", "-J", "-t", proof ? nativePaneTarget(proof) : meta.aiterm_session);
      if (captured.code !== 0) return null;
      const evidence = parentPaneEvidence(meta.kind, machineSeatDriver(meta)?.observerScreen(meta) ?? captured.stdout);
      const terminal = managedSeatTerminal(meta);
      const observedAfter = observeSessionNative(meta.aiterm_session), after = observedAfter.result;
      if (proof) verifyAgentResumeNative(meta, proof);
      if (after.pane_alive !== true || after.harness_alive !== true || observedAfter.native?.agent?.stopped === true
        || !isDeepStrictEqual(after.pane_process, live.pane_process) || !isDeepStrictEqual(after.harness_process, live.harness_process)
        || !isDeepStrictEqual(loadAgentMetadata(meta.aiterm_session), meta)
        || managedSeatConversation(meta) !== conversation || agentDormantState(meta) !== null
        || performance.now() - started >= 15_000) return null;
      const binding = JSON.stringify([meta.aiterm_session, meta.launch_id, meta.kind, conversation, proof, live.pane_process, live.harness_process]);
      // Claude holds a limit-ended turn with no Stop and a busy-looking footer; its transcript says the turn ended.
      const limited = meta.kind === "claude" ? claudeSeatLimitEnd(meta) : null;
      if (limited && !limited.continued) {
        return closeManagedSpan(file, binding, `limit:${limited.at}`, () => managedSpanStart(meta));
      }
      return observeManagedSpan(file, binding, evidence, terminal, new Date().toISOString(), () => managedSpanStart(meta));
    };
    const first = look();
    // A first ready sighting only starts the settle clock (observeManagedSpan): look again past it in this same read, so a
    // caller polling every ~10 s does not see one unknown read at every turn end (Kiro/Trony a41, 0.70.49).
    if (first !== null || !managedSpanSettling(file)) return first;
    pauseSync(MANAGED_SPAN_SETTLE_MS + 50);
    return look();
  });
  return performance.now() - started < 15_000 ? result : null;
}

/**
 * pty_read steer_id: the Stop of the turn that a Claude steer started (aiterm-wait --steer, placement next_turn).
 * Same follower as the wait, one look; a steer the running turn took has no answer of its own.
 */
async function steeredTurnDone(name: string, meta: AgentMetadata, steerId: string, pending: () => never): Promise<AgentDoneEvent | null> {
  const entry = readSteerEntry(meta, steerId);
  if (!entry) throw new AitermError("STEER_NOT_FOUND: This seat has no record of that steer.", 2);
  const out: { done: AgentDoneEvent | null } = { done: null };
  const seen = await observeSteerDone(meta, entry, 0, {
    plain: async () => { throw new AitermError("AITERM_TRANSCRIPT_STEER_UNREADABLE: Cannot read the conversation record from the position of the steer.", 2); },
    parseDone: line => parseAgentDoneEvent(line, meta).event,
    rateLimit: () => null,
    turnIdle: () => { try { return isAgentTuiIdleReady(meta.kind, captureScreen(name, AGENT_TUI_READY_LINES)); } catch { return false; } },
  }, out);
  if (seen.steer?.placement === "same_turn") {
    throw new AitermError(`AITERM_TRANSCRIPT_STEER_SAME_TURN: steer ${steerId} was taken by the turn that was already running. There is no separate answer for this steer.`, 2);
  }
  if (seen.outcome === "not_taken") throw new AitermError(`AITERM_TRANSCRIPT_STEER_NOT_TAKEN: steer ${steerId} has not entered the conversation.`, 2);
  if (seen.outcome === "error") throw new AitermError(`AITERM_TRANSCRIPT_STEER_TURN_FAILED: The turn of steer ${steerId} ended in an error: ${seen.error ?? "unknown"}`, 2);
  if (seen.outcome === "closed") throw new AitermError(`TRANSCRIPT_UNAVAILABLE: The seat of steer ${steerId} is closed.`, 2);
  return seen.outcome === "done" ? out.done : pending();
}

/** agent harness の構造化 transcript から直近完了ターンの最終回答と相関情報を読む。 */
export async function readAgentTranscriptResult(
  name: string,
  o: { lines?: number | null; operation_id?: string | null; input_id?: string | null; steer_id?: string | null; completion?: AgentWaitObservation; raw?: boolean } = {},
): Promise<AgentTranscriptResult> {
  const meta = loadAgentMetadata(name);
  if (o.completion && (o.completion.outcome !== "done" || o.completion.launch_id !== meta.launch_id || o.completion.session_id !== name)) {
    throw new AitermError("The completion information to retrieve does not match the agent launch", 2);
  }
  const operationId = o.operation_id == null ? null : validateOperationId(o.operation_id);
  if (operationId && meta.kind !== "claude") {
    throw new AitermError("Retrieval with operation_id can be used only with a Claude agent session", 2);
  }
  const inputId = o.input_id ?? null;
  if (inputId !== null && (!/^[a-f0-9]{32}$/.test(inputId) || meta.kind !== "claude" || operationId || o.completion)) {
    throw new AitermError("Retrieval with input_id is only for Claude agent sessions; specify it as 32 lowercase hex digits, without combining it with operation_id", 2);
  }
  const steerId = o.steer_id ?? null;
  if (steerId !== null && (!/^[0-9a-f]{16}$/.test(steerId) || (meta.kind !== "claude" && !isAcpMachineSeat(meta)) || operationId || inputId !== null || o.completion)) {
    throw new AitermError("Retrieval with steer_id is only for Claude or ACP machine agent sessions; specify it as 16 lowercase hex digits, without combining it with operation_id or input_id", 2);
  }
  const bound = inputId !== null ? `input ${inputId}` : steerId !== null ? `steer ${steerId}` : null;
  const inputPending = (): never => {
    throw new AitermError(`AITERM_TRANSCRIPT_INPUT_PENDING: The turn for ${bound} has not completed yet. Fetch it again later with the same ${inputId !== null ? "input_id" : "steer_id"}. ${agentWaitGuide(name)}`, 2);
  };
  // 入力に束縛した回収は、その入力の完了だけを読む。後の番のmarkerはこの回収と無関係。
  if (meta.kind === "claude" && !o.completion && bound === null) {
    settleMachineTurnWithoutStop(meta, inputId => latestAgentDoneEvent(meta, null, inputId) !== null);
    let active = readClaudeOperationMarker(meta);
    if (active) active = await settlePublishedClaudeCompletionMarker(meta, active);
    if (active) {
      const label = active.operationId ? `operation ${active.operationId}` : "A Claude turn without operation_id";
      throw new AitermError(`TRANSCRIPT_TURN_ACTIVE: ${label} has not completed yet. Fetch it again from the same session after Stop completes. ${agentWaitGuide(name)}`, 2);
    }
  }
  // wait timeout は「失敗」ではなく状態不明。後着した同一launchの完了eventから
  // harness session をbindし、promptを再送せず結果だけ回収できるようにする。
  recoverAgentHarnessSession(meta);
  if (!meta.vendor_session_id) {
    if (bound) inputPending();
    throw new AitermError(
      `The turn of agent session '${name}' has not completed yet. Fetch it again after agent_done completes. ${agentWaitGuide(name)}`,
      2,
    );
  }

  const done = steerId !== null ? await steeredTurnDone(name, meta, steerId, inputPending) : latestAgentDoneEvent(meta, operationId, inputId);
  if (bound && !done) inputPending();
  if (o.completion && (isAcpMachineSeat(meta) || (meta.kind !== "codex" && meta.kind !== "grok"))
    && (!done || done.turn_id !== o.completion.turn_id || done.operation_id !== o.completion.operation_id)) {
    throw new AitermError("The completion information to retrieve was replaced. A different answer will not be delivered", 2);
  }
  if (operationId && !done) {
    throw new AitermError(`operation ${operationId} has not completed yet. Fetch it again later with the same operation_id. ${agentWaitGuide(name)}`, 2);
  }
  const turnId = o.completion?.turn_id ?? done?.turn_id ?? null;
  // 各harnessの読み取りは、回答の場所を見つけたら文字列（空でもよい）、見つからなければnullを返す。
  let text: string | null;

  if (isAcpMachineSeat(meta)) {
    if (!done && !o.completion) transcriptUnavailable();
    text = acpMachineTranscriptText(meta, turnId);
    if (text === null) transcriptUnavailable();
  } else if (meta.kind === "claude") {
    if (!done) transcriptUnavailable();
    text = readClaudeResultText(meta, done, operationId, transcriptUnavailable, bound ? () => {
      throw new AitermError(`AITERM_TRANSCRIPT_INPUT_REPLACED: The answer for ${bound} was replaced by the result of a later turn. The body for this input can no longer be read.`, 2);
    } : undefined);
  } else if (meta.kind === "antigravity") {
    if (!done || done.done_status !== "turn_done") transcriptUnavailable();
    text = antigravityTranscriptText(meta, done);
  } else if (meta.kind === "cursor") {
    text = cursorTranscriptText(meta, readTranscriptLines, transcriptUnavailable);
  } else if (meta.kind === "codex") {
    text = codexTranscriptText(meta, turnId, readTranscriptLines, transcriptUnavailable, o.completion !== undefined);
  } else {
    if (!done && !o.completion) transcriptUnavailable();
    text = grokTranscriptText(meta, readTranscriptLines, transcriptUnavailable, o.completion?.turn_id);
  }

  // 回答の場所が見つからない時だけ誤りにする。場所があって中身が空白だけのturnは「回答が空」として返す。
  if (text === null) transcriptNotFound(meta.kind);
  const answerEmpty = !text.trim();
  if (answerEmpty) text = "";
  else if (o.lines != null) text = text.split("\n").slice(-o.lines).join("\n");
  const rawChars = text.length;
  const [body, outputMeta] = answerEmpty || o.raw ? [text, ""] : reduceOutput(text, name, true);
  const transcriptMeta = [
    "agent_transcript",
    `vendor=${meta.kind}`,
    `turn_id=${turnId ?? "unknown"}`,
    `harness=${agentHarness(meta)}`,
    done?.operation_id ? `operation_id=${done.operation_id}` : null,
    `raw_chars=${rawChars}`,
    answerEmpty ? "answer_empty=true" : null,
  ].filter(Boolean).join(" ");
  return {
    text: capReturnedText(body),
    display: capReturnedText(`${answerEmpty ? AGENT_ANSWER_EMPTY_NOTICE : body}\n${outputMeta} [${transcriptMeta}]`),
    vendor: meta.kind,
    turn_id: turnId,
    harness: agentHarness(meta),
    raw_chars: rawChars,
    answer_empty: answerEmpty,
  };
}

/** 人間向け互換表示を維持する。機械利用は readAgentTranscriptResult の text を使う。 */
export async function readAgentTranscript(
  name: string,
  o: { lines?: number | null; operation_id?: string | null } = {},
): Promise<string> {
  return (await readAgentTranscriptResult(name, o)).display;
}

function inferAgentFrontend(name: string, meta: AgentMetadata, screen?: string): string {
  const fg = paneCurrentCommand(name);
  const view = screen ?? captureScreen(name, AGENT_TUI_READY_LINES);
  if (isAgentTuiReady(meta.kind, view)) return "agent_tui";
  if (SHELLS.has(fg)) {
    if (/(^|\n)\s*>\s/.test(view)) return "shell_continuation";
    return "shell";
  }
  return "unknown";
}

function agentReadMetadataSuffix(name: string, screen?: string): string {
  const now = Date.now();
  const negativeCacheUntil = agentMetadataNegativeCache.get(name);
  if (negativeCacheUntil && negativeCacheUntil > now) return "";
  let meta: AgentMetadata;
  try {
    meta = loadAgentMetadata(name);
  } catch (e) {
    if (e instanceof AitermError && e.message.includes("is not an agent_done managed session")) {
      agentMetadataNegativeCache.set(name, now + AGENT_METADATA_NEGATIVE_CACHE_TTL_MS);
    }
    return "";
  }
  agentMetadataNegativeCache.delete(name);
  const ev = latestAgentDoneEvent(meta);
  const bits = [
    "agent",
    `vendor=${meta.kind}`,
    `harness=${agentHarness(meta)}`,
    `initial_prompt=${meta.initial_prompt}`,
    `agent_event_seen=${ev ? "true" : "false"}`,
    "completion_attribution=none",
    ev?.turn_id ? `last_turn_id=${ev.turn_id}` : null,
    `frontend=${inferAgentFrontend(name, meta, screen)}`,
  ].filter(Boolean);
  return ` [${bits.join(" ")}]`;
}

function assertInitialPromptNotPendingForSend(name: string, force: boolean): void {
  if (force) return;
  const meta = tryLoadAgentMetadata(name);
  if (!meta) return;
  if (meta.initial_prompt !== "pending" && meta.initial_prompt !== "sent") return;
  throw new AitermError(
    `agent session '${name}' is waiting for the startup prompt to complete. A normal pty_send is not sent, to prevent mixing. ` +
      `${agentWaitGuide(name)} After it completes, pty_send again, or specify force:true explicitly only if manual intervention is needed.`,
    2,
  );
}


// aiterm-wait の exit 契約（CLI と各所の案内文で共有する正）。exit≠完了: outcome が done の時だけ完了。
export const AITERM_WAIT_OUTCOME_NOTE =
  `exit 0=done / 3=timeout (default ${DEFAULT_AGENT_DONE_TIMEOUT} seconds, not completed) / 4=closed / 7=error (the harness records show the turn was cut off by an API error etc.; there is no result). The receipt outcome is authoritative; anything other than done is not completed`;

export type AgentWaitProcess = {
  executable: string;
  args: string[];
  windows_start_process_argument_list: string | null;
};

function quoteWindowsProcessArgument(value: string): string {
  if (value !== "" && !/[\s"]/u.test(value)) return value;
  let quoted = '"';
  let backslashes = 0;
  for (const char of value) {
    if (char === "\\") {
      backslashes += 1;
    } else if (char === '"') {
      quoted += "\\".repeat(backslashes * 2 + 1) + '"';
      backslashes = 0;
    } else {
      quoted += "\\".repeat(backslashes) + char;
      backslashes = 0;
    }
  }
  return quoted + "\\".repeat(backslashes * 2) + '"';
}

export function windowsStartProcessArgumentList(args: string[]): string {
  return args.map(quoteWindowsProcessArgument).join(" ");
}

// npmのplatform別bin shimをcallerに解釈させず、現在稼働中のNodeと同梱CLIを直接起動する。
// Windowsでもbackendはpsmux、対話shellはPowerShell 7のまま。これはwaiter processの入口だけを所有する。
export function agentWaitProcess(
  session: string,
  cursor: number,
  runtime: { executable?: string; cliPath?: string; platform?: NodeJS.Platform; launchId?: string; inputId?: string } = {},
  steer: string | null = null,
): AgentWaitProcess {
  const executable = runtime.executable ?? liveNodeExecutable();
  const args = [
    runtime.cliPath ?? fileURLToPath(new URL("./aiterm-wait-cli.js", import.meta.url)),
    "--session",
    session,
    "--cursor",
    String(cursor),
    // 差し込みを取った番の終わりを待つ（ADR 0122）。
    ...(steer ? ["--input-ref", steer] : []),
    ...(runtime.launchId ? ["--launch", runtime.launchId] : []),
    ...(runtime.inputId ? ["--input", runtime.inputId] : []),
  ];
  return {
    executable,
    args,
    windows_start_process_argument_list:
      (runtime.platform ?? process.platform) === "win32"
        ? windowsStartProcessArgumentList(args)
        : null,
  };
}

// 親ホストの識別（MCP initialize の clientInfo.name）。配送の可否はMCP入口が検証し、ここは案内だけを作る。
let parentClientName: string | null = null;
function autoDeliveryParent(): string | null {
  if (parentClientName === "codex-mcp-client") return "Codex";
  if (parentClientName === "claude-code") return "Claude Code";
  if (isCursorMcpClient(parentClientName ?? undefined)) return "Cursor";
  return null;
}

export function setParentClient(name: string | null): void {
  const trimmed = typeof name === "string" ? name.trim() : "";
  parentClientName = trimmed === "" ? null : trimmed;
}

// 完了待ちを親のターンを塞がない形で起動する具体形。ホストが分かる時は実際の呼び出し形を名指しする
// （抽象名詞の「バックグラウンドで」だけでは親が foreground 実行へ落ちるため・ADR 0017）。
export function agentWaitLaunchForm(command: string): string {
  if (parentClientName === "claude-code") {
    return `Bash(command: ${JSON.stringify(command)}, run_in_background: true)`;
  }
  return `\`${command}\` launched as a separate process that does not block the parent's turn`;
}

// dispatch / 起動時 prompt 送信後の共通案内。第一文で「待たない」を宣言し、待ち方は後段に置く。
export function agentDispatchGuide(session: string, cursor: number): string {
  const parent = autoDeliveryParent();
  if (parent === "Cursor") {
    return "The answer arrives in this conversation automatically. If you keep working, it is inserted into the next tool return. " +
      "If you start this result's wait_process command in the background (block_until_ms: 0) before ending the turn, you can be woken even if it completes while idle. " +
      "No polling or pty_read(agent_transcript:true) is needed.";
  }
  if (parent) {
    return `Aiterm delivers the answer body to this ${parent} parent automatically. No wait launch, polling, or normal answer retrieval is needed. ` +
      "The parent continues working or ends its turn, and proceeds when the child's answer arrives from the queue.";
  }
  const cmd = `aiterm-wait --session ${session} --cursor ${cursor}`;
  return (
    `Fire and forget = do not wait here. The parent returns to its own work or ends this turn.\n` +
    `Completion notice: ${agentWaitLaunchForm(cmd)}. The exit is the completion notice (${AITERM_WAIT_OUTCOME_NOTE}).\n` +
    `Do not run it in the foreground, as that blocks the parent for up to ${DEFAULT_AGENT_DONE_TIMEOUT} seconds. Retrieve with: pty_read(agent_transcript:true)`
  );
}

// 未完了 session へ触った時の共通案内。ここでも待つのは waiter プロセスであって親ではない。
export function agentWaitGuide(session?: string): string {
  const parent = autoDeliveryParent();
  if (parent === "Cursor") return "The answer arrives in this conversation. Receive the completion notice by starting the receipt's wait_process in the background. No polling is needed.";
  if (parent) return `The answer body is delivered automatically to this ${parent} parent. The parent continues working or ends its turn.`;
  const cmd = `aiterm-wait --session ${session ?? "<session_id>"} --cursor 0`;
  return `Receive the completion notice via ${agentWaitLaunchForm(cmd)} (the parent does not wait here; no polling needed). Confirm the receipt's outcome=done before fetching again.`;
}

export type { AgentWaitObservation } from "./agent-shared.js";

// harness別の利用上限観測。Grokは現在の質問カード、CursorとClaudeは現在の画面を見る。
// Codexはturnの記録（task_completeのcodex_error_info）で完了待ちの中で見分けるので、ここでは見ない。
// Claude Code はリセット時に自動継続する設計なので、この報告は「今は上限で止まっている」の観測であり
// 恒久停止を意味しない。
export function detectAgentRateLimit(kind: AgentKind, aitermSession: string): string | null {
  if (kind === "grok") {
    return grokRateLimitDialog(captureScreen(aitermSession, 0))?.message ?? null;
  }
  if (kind === "cursor") return cursorUsageLimit(captureScreen(aitermSession, 0))?.message ?? null;
  // Claudeの知らせはpane logに上限が明けた後も残り、次のturnの最初の見回りで誤って拾っていた（2026-09-28）。
  // 足元の知らせは次のturnで消えるので、今の画面だけを見る。
  if (kind === "claude") return claudeUsageLimit(captureScreen(aitermSession, 0))?.message ?? null;
  return null;
}

// 外部waiterは完了の時刻だけを追記し、lock・PTY・metadata束縛・dispatch状態には触れない。
// Codex/Cursor/Grokは各harnessのtranscript、Claudeはevent fileを増分走査し、vendor_session_idのbind永続化を
// 行わない（waiterは観測者であって所有者でない）。
// steerを渡した時は、その差し込み（pty_sendの返りのsteer_id）を取った番の終わりを待つ（ADR 0122。steer-follow.ts）。
export async function observeAgentDone(
  name: string,
  o: { operation_id?: string | null; timeout?: number; cursor?: number | null; steer?: string | null; signal?: AbortSignal; expected_launch_id?: string; input_id?: string } = {},
): Promise<AgentWaitObservation> {
  if (o.expected_launch_id && !fs.existsSync(agentMetadataPath(name, o.expected_launch_id))) throw new ExecutionError("EXECUTION_STALE_GENERATION");
  const result = await observeAgentDoneInternal(name, o);
  // A rate_limited with `at` is a recorded end (Claude's limit record, Antigravity's quota Stop); a screen-read limit has none.
  if ((result.outcome === "done" || result.outcome === "error" || result.outcome === "rate_limited") && result.at !== null) {
    try {
      recordAgentTurnEnd({ aiterm_session: name, launch_id: result.launch_id }, {
        ...result, at: Number.isFinite(Date.parse(result.at)) ? result.at : new Date().toISOString(),
      });
      requestAgentIdleClock(name, result.launch_id);
    } catch { process.stderr.write("aiterm: AGENT_ACTIVITY_UNCONFIRMED: Cannot save the turn end time. The completion result is kept; recheck the record when judging hibernation.\n"); }
  }
  return result;
}

async function observeAgentDoneInternal(
  name: string,
  o: { operation_id?: string | null; timeout?: number; cursor?: number | null; steer?: string | null; signal?: AbortSignal; expected_launch_id?: string; input_id?: string } = {},
): Promise<AgentWaitObservation> {
  const meta = loadAgentMetadata(name);
  if (o.input_id !== undefined && (!/^[a-f0-9]{32}$/.test(o.input_id) || meta.kind !== "claude" || o.steer != null))
    throw new AgentWaitInputError("AGENT_WAIT_INPUT_INVALID: input_id requires a Claude dispatch boundary", 2);
  if (o.expected_launch_id && meta.launch_id !== o.expected_launch_id) throw new ExecutionError("EXECUTION_STALE_GENERATION");
  const operationId = o.operation_id == null ? null : validateOperationId(o.operation_id);
  if (operationId && meta.kind !== "claude") {
    throw new AgentWaitInputError("operation_id can be used only with a Claude agent session", 2);
  }
  if (o.cursor != null && (!Number.isInteger(o.cursor) || o.cursor < 0)) {
    throw new AgentWaitInputError("Specify cursor as an integer completion boundary of 0 or more", 2);
  }
  const timeout = o.timeout ?? DEFAULT_AGENT_DONE_TIMEOUT;
  if (o.steer != null) {
    if (operationId) throw new AgentWaitInputError("steer cannot be combined with operation_id", 2);
    const plain = async (cursor: number, timeoutSeconds: number): Promise<AgentWaitObservation> => {
      const { quota_exhaustion: _quota, ...result } = await observeAgentDone(name, {
        timeout: timeoutSeconds, cursor, signal: o.signal, expected_launch_id: meta.launch_id,
      });
      return result;
    };
    const entry = readSteerEntry(meta, o.steer);
    if (!entry) {
      if (meta.kind === "grok") throw new AgentWaitInputError("STEER_NOT_FOUND: There is no Grok steer record. The completion of an old turn is not used.", 2);
      // 控えが無い（古くて消えた）。位置が渡されていれば、今までの待ち（その位置より後の最初の完了）で返す。
      if (o.cursor == null) throw new AgentWaitInputError("STEER_NOT_FOUND: This seat has no record of that steer.", 2);
      return { ...await plain(o.cursor, timeout), steer: { placement: "unknown", taken_at: null } };
    }
    return observeSteerDone(meta, entry, timeout, {
      signal: o.signal, plain,
      parseDone: line => parseAgentDoneEvent(line, meta).event,
      rateLimit: () => detectAgentRateLimit(meta.kind, name),
      turnIdle: () => { try { return isAgentTuiIdleReady(meta.kind, captureScreen(name, AGENT_TUI_READY_LINES)); } catch { return false; } },
    });
  }
  if (meta.kind === "codex" && meta.completion_route === "codex_transcript") {
    return observeCodexDone(meta, timeout, o.cursor, o.signal);
  }
  if (isAcpMachineSeat(meta)) {
    return observeAcpDone(meta, timeout, o.cursor, o.signal);
  }
  if (meta.kind === "cursor" && meta.completion_route === "cursor_transcript") {
    return observeCursorDone(meta, timeout, o.cursor, (session) => captureScreen(session, 0), o.signal);
  }
  if (meta.kind === "grok" && meta.completion_route === "grok_transcript") {
    // 上限の知らせと、受け取られなかった文の知らせは、同じ見回りで読んだ1枚の画面から見る（画面を読むたびにtmuxを起動する）。
    let read = { at: -Infinity, screen: "" };
    const screen = (session: string): string => {
      if (performance.now() - read.at > AGENT_RATE_LIMIT_POLL_MS / 4) read = { at: performance.now(), screen: captureScreen(session, 0) };
      return read.screen;
    };
    return observeGrokDone(meta, timeout, o.cursor, (_kind, session) => grokRateLimitDialog(screen(session))?.message ?? null, o.signal,
      session => grokUnacceptedPromptRestored(screen(session)));
  }
  const metadataFile = agentMetadataPath(meta.aiterm_session, meta.launch_id);
  // 境界の優先順: dispatch receipt の event_cursor（起動順序に依存しない）→ operation相関
  // （operation_idの一意性で先頭から全走査できる）→ waiter起動時EOF（waiter先行起動が前提）。
  const startOffset = o.cursor ?? (operationId ? 0 : safeStatSize(meta.event_file));
  const deadline = performance.now() + timeout * 1000;
  let cursor = startOffset;
  let carry = "";
  let malformedEvents = 0;
  // New Claude input reservations retain the pre-submit transcript offset.
  // Legacy waits start at EOF and never acquire a missing input binding.
  const transcriptFile = claudeSessionTranscriptPath(meta);
  let marker = meta.kind === "claude" ? readClaudeOperationMarker(meta) : null;
  // A dispatch wait that carries only its cursor is bound to the input reserved at that cursor.
  const inputId = o.input_id ?? (isClaudeMachine(meta) && marker && o.cursor != null && marker.eventCursor === o.cursor
    && marker.operationId === operationId ? marker.inputId : undefined);
  let otherInputEnded = false;
  const boundary: ClaudeInputBoundary = { own: null, released: null, next: null };
  let ownApplied = false;
  let sawOwnRow = false;
  let capturedTranscript = marker?.transcript;
  let matchesBoundary = !!capturedTranscript && capturedTranscript.session_id === meta.vendor_session_id
    && marker!.operationId === operationId && (o.cursor != null ? marker!.eventCursor === o.cursor : operationId !== null);
  let transcriptCursor = matchesBoundary ? capturedTranscript!.cursor : transcriptFile ? safeStatSize(transcriptFile) : 0;
  // Made at the first read from transcriptCursor; dropped whenever the cursor is moved.
  let follower: LineFollower | null = null;
  let parentUuid: string | null = null;
  let sawUser = false;
  let sawExecution = false;
  let transcriptBound = matchesBoundary && (operationId !== null || (o.input_id !== undefined && marker?.inputId === o.input_id));
  let transcriptIdentity = capturedTranscript?.device === null ? null : capturedTranscript;
  // A fork's file did not exist at dispatch (cursor 0), and `claude --fork-session` copies the main's whole conversation into it under the fork's own
  // sessionId: a record stamped before this input was dispatched is copied history, not this turn (a533: a copied API error row ended a working fork).
  const dispatchedAtMs = (): number | null => { try { return fs.statSync(agentClaudeOperationPath(meta.aiterm_session, meta.launch_id)).mtimeMs; } catch { return null; } };
  let notBeforeMs: number | null = transcriptCursor === 0 && marker ? dispatchedAtMs() : null;
  // 利用上限の知らせは画面でしか分からない。画面を読むとtmuxを起動するので、完了の見回りより間隔を空ける。
  // 実被弾: 完了の見回り（100ms）のたびに読んでいて、待ち1本が1秒に約10回tmuxを起動していた（4本でコンテナのCPUが148%）。
  const rateLimitDue = pollGate(AGENT_RATE_LIMIT_POLL_MS);
  const observation = (
    outcome: AgentWaitObservation["outcome"],
    ev: AgentDoneEvent | null = null,
    rateLimit: string | null = null,
    apiError: ClaudeApiError | null = null,
  ): AgentWaitObservation => {
    const boundError = apiError && transcriptBound && sawUser && apiError.session_id === meta.vendor_session_id
      && parentUuid !== null && apiError.parent_uuid === parentUuid && apiError.uuid !== null;
    const certifiedQuota = boundError && apiError.quota_exhausted === true;
    return {
      schema: "aiterm.agent-wait-result.v1",
      session_id: meta.aiterm_session,
      launch_id: meta.launch_id,
      vendor: meta.kind,
      harness: agentHarness(meta),
      outcome,
      operation_id: ev?.operation_id ?? operationId,
      ...(o.input_id ? { input_id: o.input_id } : {}),
      vendor_session_id: ev?.vendor_session_id ?? meta.vendor_session_id ?? null,
      turn_id: ev?.turn_id ?? null,
      malformed_events: malformedEvents,
      at: ev?.at ?? apiError?.at ?? null,
      rate_limit: rateLimit ?? (outcome === "rate_limited" ? apiError?.text ?? null : null),
      ...(outcome === "rate_limited" && apiError?.at ? { reset_at: claudeLimitResetAt(apiError.text, Date.parse(apiError.at)) } : {}),
      error: outcome === "rate_limited" ? null : apiError?.text ?? null,
      error_kind: apiError?.status ? `http_${apiError.status}` : null,
      ...(apiError ? { failure: { category: claudeFailureCategory(apiError), execution: sawExecution ? "started" : "unknown",
        boundary: boundError ? { event_cursor: boundary.own?.event_cursor ?? marker!.eventCursor!, operation_id: operationId, turn_id: null,
          input_id: boundary.own ? inputId : marker!.inputId } : null,
        terminal: !!boundError, future_effects: "unknown" } } : {}),
      ...(certifiedQuota ? { quota_exhaustion: { source: "claude_transcript" } } : {}),
    };
  };
  // What no file reports is on a timer: the limit screen above and the settle of an idle machine turn.
  const waitFiles = [metadataFile, meta.event_file, transcriptFile, meta.kind === "claude" ? agentClaudeOperationPath(meta.aiterm_session, meta.launch_id) : null,
    isClaudeMachine(meta) ? agentClaudeMachineFilePath(meta.aiterm_session, meta.launch_id, "state") : null];
  const changes = fileChanges(o.signal);
  try {
    for (;;) {
      o.signal?.throwIfAborted();
      if (!fs.existsSync(metadataFile)) return observation("closed");
      if (marker && meta.kind === "claude") settleMachineTurnWithoutStop(meta, held => latestAgentDoneEvent(meta, operationId, held) !== null);
      if (o.input_id && !marker && !boundary.own) {
        marker = readClaudeOperationMarker(meta);
        capturedTranscript = marker?.transcript;
        matchesBoundary = !!capturedTranscript && capturedTranscript.session_id === meta.vendor_session_id
          && marker!.operationId === operationId && marker!.eventCursor === o.cursor && marker!.inputId === o.input_id;
        if (matchesBoundary) {
          transcriptCursor = capturedTranscript!.cursor; transcriptBound = true; follower = null;
          transcriptIdentity = capturedTranscript!.device === null ? null : capturedTranscript;
          if (transcriptCursor === 0 && notBeforeMs === null) notBeforeMs = dispatchedAtMs();
        }
      }
      const size = safeStatSize(meta.event_file);
      if (size < cursor) {
        cursor = 0;
        carry = "";
      }
      if (size > cursor) {
        if (size - cursor > AGENT_EVENT_MAX_BYTES) {
          throw new AitermError("The agent event file increment is too large. Close the session and start it again.", 2);
        }
        carry += readFileRange(meta.event_file, cursor, size).toString("utf8");
        cursor = size;
        const parts = carry.split("\n");
        carry = parts.pop() ?? "";
        if (inputId) for (const line of parts) readClaudeInputLine(boundary, line, inputId);
        const scanned = scanAgentDoneLines(parts, meta, operationId, inputId);
        malformedEvents += scanned.malformedEvents;
        if (scanned.ambiguousHarnessSession) {
          throw new AitermError("The agent event file mixes multiple vendor_session_id values. Close the session and start it again.", 2);
        }
        // A machine seat also ends turns it started by itself: those carry no input_id and say nothing about this input.
        if (inputId && !scanned.event) otherInputEnded ||= parts.some(line => {
          const other = parseAgentDoneEvent(line, meta).event;
          return (other !== null && (!isClaudeMachine(meta) || other.input_id !== undefined)) || isInputReleasedLine(line, inputId);
        });
        // 利用上限ではStopも走る。その番の最後の記録がAPIエラーなら、doneでなく誤りとして返す。
        const ended = scanned.event && meta.kind === "claude" ? claudeApiErrorEndingTurn(meta, scanned.event.at) : null;
        if (ended) return observation(claudeFailureCategory(ended) === "rate_limited" ? "rate_limited" : "error", null, null, ended);
        if (scanned.event?.done_status === "turn_error") {
          // agy ends a quota-stopped turn with ERROR; its Stop error names the limit (RESOURCE_EXHAUSTED, code 429).
          const limited = antigravityQuotaLimit(scanned.event.error);
          if (limited) return { ...observation("rate_limited", scanned.event, limited), failure: { category: "rate_limited", execution: "unknown",
            boundary: null, terminal: true, future_effects: "unknown" } };
          return { ...observation("error", scanned.event), error: `Antigravity execution ended: ${scanned.event.reason}${scanned.event.error ? `: ${scanned.event.error}` : ""}`,
            error_kind: scanned.event.reason };
        }
        if (scanned.event) return observation("done", scanned.event);
      }
      // With the input's own reservation line, its end is read from its part of the transcript even after it was replaced.
      const own = boundary.own && boundary.own.event_cursor === o.cursor && boundary.own.operation_id === operationId ? boundary.own : null;
      if (own && !ownApplied) {
        ownApplied = true;
        capturedTranscript = own.transcript;
        transcriptBound = !!own.transcript && own.transcript.session_id === meta.vendor_session_id
          && (operationId !== null || o.input_id !== undefined || matchesBoundary);
        if (own.transcript) {
          transcriptCursor = own.transcript.cursor; follower = null; parentUuid = null;
          transcriptIdentity = own.transcript.device === null ? null : own.transcript;
          notBeforeMs = transcriptCursor === 0 ? Date.parse(own.at) : null;
        }
      }
      let superseded = false;
      if (inputId) {
        const current = readClaudeOperationMarker(meta);
        superseded = !!((current && (current.inputId !== inputId || current.eventCursor !== o.cursor)) || (!current && (marker || otherInputEnded))
          || (own && (boundary.next || boundary.released)));
        // A marker replaced without a reservation line of its own came from an older Aiterm: the marker rule, as for an older A.
        if (superseded && (!own || (current && current.inputId !== inputId && !boundary.next))) {
          // Stop saves its event before consuming the marker; capture that event
          // if it arrived after this iteration's event-file read.
          if (safeStatSize(meta.event_file) > cursor) continue;
          throw new AgentWaitInputChangedError("AGENT_WAIT_INPUT_CHANGED: original input marker was replaced or released", 2);
        }
        if (!current && !own) {
          if (performance.now() >= deadline) return observation(timeout === 0 ? "running" : "timeout");
          await changes.next(waitFiles, Math.min(deadline, machineSettleDueAt(meta))); continue;
        }
      }
      let behind = false;
      if (transcriptFile && fs.existsSync(transcriptFile)) {
        const transcriptStat = fs.statSync(transcriptFile, { bigint: true });
        const transcriptSize = Number(transcriptStat.size);
        if (!transcriptStat.isFile() || !Number.isSafeInteger(transcriptSize)) throw new AitermError("CLAUDE_TRANSCRIPT_INVALID: cannot read input boundary", 2);
        if (transcriptBound && transcriptIdentity
          && (transcriptStat.dev.toString() !== transcriptIdentity.device || transcriptStat.ino.toString() !== transcriptIdentity.inode)) {
          transcriptBound = false; parentUuid = null; transcriptCursor = transcriptSize; follower = null;
        }
        if (transcriptBound && !transcriptIdentity) transcriptIdentity = { ...capturedTranscript!, device: transcriptStat.dev.toString(), inode: transcriptStat.ino.toString() };
        if (transcriptSize < transcriptCursor) {
          transcriptBound = false; parentUuid = null;
          transcriptCursor = transcriptSize;
          follower = null;
        }
        // A later input's line is in the event file before its turn can write here: read it before trusting these bytes.
        if (own && safeStatSize(meta.event_file) > cursor) continue;
        const end = own ? claudeInputTranscriptEnd(boundary, transcriptSize) : transcriptSize;
        if (end > transcriptCursor) {
          // One chunk per round: a wait started again on a long turn has more behind it than one string holds.
          follower ??= new LineFollower(transcriptFile, transcriptCursor, false);
          let at = follower.offset - follower.pending;
          const lines = follower.read() ?? [];
          behind = follower.offset > transcriptCursor && follower.offset < end;
          transcriptCursor = follower.offset;
          for (const line of lines) {
            if (own) {
              if (at >= end) { transcriptCursor = at; follower = null; break; }
              at += Buffer.byteLength(line) + 1;
            }
            if (notBeforeMs !== null) {
              let stamp = NaN;
              try { stamp = Date.parse(JSON.parse(line)?.timestamp); } catch { /* not a record: the checks below ignore it too */ }
              if (Number.isFinite(stamp) && stamp < notBeforeMs) continue;
            }
            if (boundary.released && !sawOwnRow) sawOwnRow = line.includes(claudeInputUuid(inputId!));
            const apiError = claudeApiErrorFromLine(line);
            // A released input with no row of its own never started here: the error belongs to a turn claude started by itself.
            if (apiError && (apiError.session_id === null || apiError.session_id === meta.vendor_session_id)
              && (!own || !boundary.released || !isClaudeMachine(meta) || sawOwnRow || sawUser && parentUuid === claudeInputUuid(inputId!)))
              return observation(claudeFailureCategory(apiError) === "rate_limited" ? "rate_limited" : "error", null, null, apiError);
            let record: any;
            try { record = JSON.parse(line); } catch { transcriptBound = false; continue; }
            if (record.isSidechain === true || (record.sessionId && record.sessionId !== meta.vendor_session_id)) continue;
            if (record.type === "user" || record.type === "assistant") {
              if (typeof record.uuid !== "string" || (parentUuid !== null && record.parentUuid !== parentUuid)) transcriptBound = false;
              if (!sawUser && record.type !== "user") transcriptBound = false;
              if (record.sessionId !== meta.vendor_session_id) transcriptBound = false;
              if (record.type === "user") {
                const content = record.message?.content;
                const toolResult = Array.isArray(content) && content.length > 0 && content.every((part: any) => part?.type === "tool_result");
                if (sawUser && !toolResult) transcriptBound = false;
                sawUser = true;
              }
              if (record.type === "assistant") sawExecution = true;
              parentUuid = typeof record.uuid === "string" ? record.uuid : null;
            }
          }
        }
      }
      // Read on without sleeping while there is a backlog; a timeout=0 look answers from all of it, as before.
      if (behind && (timeout === 0 || performance.now() < deadline)) continue;
      if (own && superseded && !behind) {
        if (safeStatSize(meta.event_file) > cursor) continue;
        throw new AgentWaitInputChangedError("AGENT_WAIT_INPUT_CHANGED: original input marker was replaced or released", 2);
      }
      // timeout=0 は「待たずに一度だけ見る」照会＝未完了は失敗ではなく running。
      // 1秒以上を指定した待機の未完了は従来どおり timeout で、待ち方の意味は変えない。
      // 最初の周回では必ず見る（timeout=0の照会も1回は見る）。
      if (rateLimitDue()) {
        const limited = detectAgentRateLimit(meta.kind, meta.aiterm_session);
        if (limited) return { ...observation("rate_limited", null, limited), failure: { category: "rate_limited", execution: "unknown",
          boundary: null, terminal: false, future_effects: "unknown" } };
      }
      if (performance.now() >= deadline) return observation(timeout === 0 ? "running" : "timeout");
      await changes.next(waitFiles, Math.min(deadline, rateLimitDue.dueAt(), machineSettleDueAt(meta)));
    }
  } finally { changes.close(); }
}

// 起動コマンドはopenAgentだけが知っている。同じprocess内のready待ちが、TUI未描画の判定に使う。
const agentLaunchLines = new Map<string, string>();

/**
 * A resumed launch that provably got no input and ran no turn (docs/architecture/lifecycle-state-ownership.md). The harness's
 * own record for this launch must have been read; anything unreadable is not "no input".
 */
function resumedUntouched(meta: AgentMetadata, activity: AgentActivity): boolean {
  if (!meta.resumed_from || !activity.tracked || activity.last_input_at !== null || activity.last_turn_end_at !== null) return false;
  try {
    const machine = isAcpMachineSeat(meta) ? { kind: "acp" as const, state: readAcpMachineState(meta) }
      : isClaudeMachine(meta) ? { kind: "claude" as const, state: readClaudeMachineState(meta) }
      : isCodexMachine(meta) ? { kind: "codex" as const, state: readCodexMachineState(meta) } : null;
    if (machine) {
      const state = machine.state;
      if (!state || state.state !== "idle" || state.pending.length > 0 || state.last_result !== null) return false;
      // Resume and settings changes write control lines into the same input file, so only a user line is an input.
      const path = machine.kind === "acp" ? agentAcpMachineFilePath(meta.aiterm_session, meta.launch_id, "input")
        : machine.kind === "claude" ? agentClaudeMachineFilePath(meta.aiterm_session, meta.launch_id, "input")
        : agentCodexMachineFilePath(meta.aiterm_session, meta.launch_id, "input");
      if (safeStatSize(path) > state.input_bytes_consumed) return false;
      if (fs.existsSync(path) && fs.readFileSync(path, "utf8").split("\n").some(line => line !== "" && JSON.parse(line).type === "user")) return false;
    }
    if (meta.kind === "codex") return codexUntouchedSinceResume(meta);
    if (machine) return true;
    // These two read completions from the inherited transcript, so a resumed seat already has its last turn end there.
    if (meta.completion_route === "grok_transcript" || meta.completion_route === "cursor_transcript") return false;
    return fs.existsSync(meta.event_file!) && (meta.kind !== "claude" || readClaudeOperationMarker(meta) === null);
  } catch { return false; }
}

/** The settings a machine seat runs, from one read of its host's state file, against the resume recipe. Anything unreadable is unconfirmed. */
function machineSettingsConfirmed(meta: AgentMetadata, recipe: IdleSettings): boolean {
  try {
    const claude = isClaudeMachine(meta);
    const state = claude ? readClaudeMachineState(meta) : readCodexMachineState(meta);
    if (!state || state.state !== "idle" || state.pending.length > 0 || !state.started || !state.applied) return false;
    const input = (claude ? agentClaudeMachineFilePath : agentCodexMachineFilePath)(meta.aiterm_session, meta.launch_id, "input");
    return safeStatSize(input) <= state.input_bytes_consumed && state.applied.model === recipe.model
      && state.applied.effort === recipe.reasoning_effort && state.applied.fast === recipe.fast;
  } catch { return false; }
}

/**
 * 席のharnessが、この起動でturnを1つ終えていて、次のturnを始めていない事を、自分の記録で示しているか。
 * 記録はこの起動に結び付いた物だけを読む（Codexはlaunch markerかsession ID、Grokは起動時に決めたsession、
 * Cursorは最初の文に入れたmarker）。起動直後の席は記録が無いのでfalse。読めない時もfalse。
 * Claudeはturnの印で差し込みか新しいturnかを決めていて、この確かめを通らない。
 */
function agentTurnSettled(meta: AgentMetadata): boolean {
  try {
    if (isAcpMachineSeat(meta)) return acpTurnSettled(meta);
    if (meta.kind === "codex") return codexTurnSettled(meta);
    if (meta.kind === "grok") return meta.completion_route === "grok_transcript" && grokTurnSettled(meta);
    if (meta.kind === "cursor") {
      return meta.completion_route === "cursor_transcript" && latestCursorCompletion(meta, readTranscriptLines) !== null;
    }
  } catch { /* 読めない時は、11回の確かめで決める */ }
  return false;
}

async function waitAgentTuiReady(
  name: string,
  meta: AgentMetadata,
  timeoutMs = AGENT_TUI_READY_TIMEOUT_MS,
  o: { settledTurn?: boolean; codexRateLimitRecovery?: boolean; checkInput?: (table?: ProcessTable) => boolean | void;
    selectSteer?: (screen: string) => boolean } = {},
): Promise<AgentTuiReadyWaitResult> {
  const result = await waitAgentTuiReadyImpl(
    meta.kind,
    !o.checkInput ? () => { sendGate.getStore()?.check(); return captureScreen(name, AGENT_TUI_READY_LINES); }
      : async () => {
        sendGate.getStore()?.check(); // an expired send must not hold the seat lock for another table wait
        const table = await sendProcessTable();
        sendGate.getStore()?.check();
        return o.checkInput!(table) === false ? "" : captureScreen(name, AGENT_TUI_READY_LINES);
      },
    sleep,
    { timeoutMs, codexRateLimitRecovery: o.codexRateLimitRecovery, selectSteer: o.selectSteer,
      launchLine: agentLaunchLines.get(name), ...(o.settledTurn ? { turnSettled: () => agentTurnSettled(meta) } : {}) },
  );
  if (result.ready) {
    agentLaunchLines.delete(name);
    try { recordStartedSettings(name, meta, result.lastScreen); } catch { /* the seat stays as it was: no resume template, not a failed ready */ }
  }
  return result;
}

/**
 * A seat launched with no model/effort (the caller's '' = CLI default) has no resume recipe, so it can neither hibernate nor resume (a442e).
 * Aiterm owns what the seat started with, so it records it in meta.model and the resume template:
 * Claude from the start banner (first ready), Codex from the first turn's turn_context in its own rollout (the model and effort it really ran).
 * Synchronous and file-only on purpose: the ready answer must never wait on a catalog or a process. Unreadable -> nothing written, no guess.
 */
function recordStartedSettings(name: string, meta: AgentMetadata, screen: string): void {
  if (isAcpMachineSeat(meta)) {
    const current = tryLoadAgentMetadata(name);
    if (!current || current.launch_id !== meta.launch_id) return;
    const bound = bindAcpMachineSession(current);
    if (bound) meta.vendor_session_id = bound;
    if (current.model !== null) { meta.model = current.model; return; }
    const template = readAgentResumeTemplate(current);
    if (!template || template.model !== null) return;
    const started = acpMachineStartedSettings(current);
    if (!started) return;
    withExecutionPreparation(name, () => {
      const latest = loadAgentMetadata(name);
      if (latest.launch_id !== current.launch_id || latest.model !== null) return;
      latest.model = started.model;
      meta.model = started.model;
      if (latest.vendor_session_id) meta.vendor_session_id = latest.vendor_session_id;
      writeAgentMetadata(latest);
      writeAgentResumeTemplate(latest, { ...template, model: started.model, reasoning_effort: null, state: "confirmed" });
    });
    return;
  }
  if ((meta.kind !== "claude" && meta.kind !== "codex") || meta.model !== null) return;
  const current = tryLoadAgentMetadata(name);
  if (!current || current.launch_id !== meta.launch_id || current.model !== null) return;
  const template = readAgentResumeTemplate(current);
  if (!template || template.model !== null) return;
  let started: { model: string; effort: string | null } | null;
  if (current.kind === "claude") started = isClaudeMachine(current) ? claudeMachineStartedSettings(current) : claudeBannerSettings(screen);
  else {
    const working = current.vendor_session_id ? codexWorkingResumeConfiguration(current) : null;
    started = working && working.session_id === current.vendor_session_id ? { model: working.model, effort: working.effort } : null;
  }
  if (!started) return;
  const { model, effort } = started;
  withExecutionPreparation(name, () => {
    const latest = loadAgentMetadata(name);
    if (latest.launch_id !== current.launch_id || latest.model !== null) return;
    latest.model = model;
    writeAgentMetadata(latest);
    writeAgentResumeTemplate(latest, { ...template, model, reasoning_effort: effort, state: "confirmed",
      ...(effort === null ? { reasoning_effort_source: "vendor_default" as const } : {}) });
  });
}

async function waitAgentTuiReadyByKind(
  name: string,
  kind: AgentKind,
  timeoutMs = AGENT_TUI_READY_TIMEOUT_MS,
): Promise<AgentTuiReadyWaitResult> {
  return waitAgentTuiReadyImpl(
    kind,
    () => captureScreen(name, AGENT_TUI_READY_LINES),
    sleep,
    { timeoutMs },
  );
}

async function detectAgentSubmitResidue(name: string, kind: AgentKind, text: string): Promise<AgentSubmitResidueResult> {
  if (isMachineSeatByName(name)) return { residue: null, samples: 0 };
  return detectAgentSubmitResidueImpl(kind, text, () => captureScreen(name, AGENT_TUI_READY_LINES), sleep);
}

async function retryCursorSubmitIfResidueImpl(
  kind: AgentKind,
  residue: AgentSubmitResidueResult,
  submit: () => void,
  inspect: () => Promise<AgentSubmitResidueResult>,
): Promise<AgentSubmitResidueResult> {
  if (kind !== "cursor" || residue.residue !== true) return residue;
  submit();
  return inspect();
}

async function retryCursorSubmitIfResidue(
  name: string,
  kind: AgentKind,
  text: string,
  residue: AgentSubmitResidueResult,
): Promise<AgentSubmitResidueResult> {
  return retryCursorSubmitIfResidueImpl(
    kind,
    residue,
    () => sendKey(name, "Enter", { preserveAgentOperation: true }),
    () => detectAgentSubmitResidue(name, kind, text),
  );
}

async function waitCursorPromptVisible(name: string, text: string): Promise<CursorPromptVisibleResult> {
  return waitCursorPromptVisibleImpl(
    text,
    () => captureScreen(name, AGENT_TUI_READY_LINES),
    sleep,
  );
}

// 起動時promptは入力欄を離れたが、確認時間の内にturnの開始を見られなかった時の案内。この返りは誤り（isError）にしない。
// 誤りで返すと、Claude Code親は受け口のhook（PostToolUse）を走らせず、登録済みの配送が届かない（ADR 0093）。
// 親が同じ依頼で起動し直すと子が2つ動くので、再送も再起動もしない事を先に書く。
export const INITIAL_PROMPT_UNCONFIRMED_MARK = "turn start unconfirmed";
export function initialPromptUnconfirmedNote(name: string, reason: string): string {
  return (
    `Note: ${INITIAL_PROMPT_UNCONFIRMED_MARK} (reason=${reason}). The prompt has left the input field, so neither resend it nor restart the agent. ` +
    `If the turn has started, the result arrives as described above. To check, look at the state with pty_observe(${name}).`
  );
}

// 起動そのものは普通に返り、初手の開始だけが未確認の返りか。送信の途中で失敗した起動も同じstatusを持つ
// （その時のstartup.reasonは失敗の理由になる）ので、起動が普通に返った形（ready／composer_ready）と組で見る。
export function launchStartUnconfirmed(structured: {
  initial_prompt?: { status?: unknown } | null; startup?: { status?: unknown; reason?: unknown } | null;
}): boolean {
  return structured.initial_prompt?.status === "submitted_unconfirmed"
    && structured.startup?.status === "ready" && structured.startup?.reason === "composer_ready";
}

export function agentSubmitResidueWarning(name: string, residue: boolean | null): string {
  if (residue !== true) return "";
  return (
    `\nWarning: submit_residue=true = the sent text remains in the composer and the submit may not have gone through ` +
    `(a queued message for the running turn may also be what is shown). ` +
    `Check the state with pty_read(${name}, screen:true); if it is stranded, resubmit with pty_key(${name}, "Enter"), ` +
    `or discard it with pty_key(${name}, "Escape"). Do not send Enter blindly (this prevents a double submit if it was queued).`
  );
}

function assertAgentSubmitDelivered(name: string, kind: AgentKind, residue: AgentSubmitResidueResult): void {
  if (kind !== "cursor" || residue.residue !== true) return;
  throw new AitermError(
    `submit_residue=true vendor=${kind} session=${name}\n` +
      "The sent text remained in the composer, and the turn could not be started.",
    2,
  );
}

export function __testAssertAgentSubmitDelivered(
  name: string,
  kind: AgentKind,
  residue: AgentSubmitResidueResult,
): void {
  assertAgentSubmitDelivered(name, kind, residue);
}


export async function __testSettleAgentDoneScreen(
  samples: AgentScreenSample[],
  opts: { minDelayMs?: number; pollMs?: number; maxPolls?: number; minSamples?: number } = {},
): Promise<AgentScreenSettleResult & { sleeps: number[] }> {
  if (samples.length === 0) throw new AitermError("screen settle test samples are empty", 2);
  let i = 0;
  const sleeps: number[] = [];
  const result = await settleAgentDoneScreenImpl(
    () => samples[Math.min(i++, samples.length - 1)],
    async (ms) => {
      sleeps.push(ms);
    },
    opts,
  );
  return { ...result, sleeps };
}

export function __testIsAgentTuiReady(kind: AgentKind, screen: string): boolean {
  return isAgentTuiReady(kind, screen);
}

export async function __testWaitAgentTuiReady(
  kind: AgentKind,
  samples: string[],
  opts: { timeoutMs?: number; pollMs?: number; stableSamples?: number; launchLine?: string; virtualClock?: boolean;
    // 画面を読むたびの「記録の上でturnが終わっているか」。足りない分は最後の値を使う。
    settled?: boolean[]; settledSamples?: number; settledPollMs?: number; codexRateLimitRecovery?: boolean } = {},
): Promise<AgentTuiReadyWaitResult & { sleeps: number[] }> {
  if (samples.length === 0) throw new AitermError("agent ready test samples are empty", 2);
  let i = 0;
  const sleeps: number[] = [];
  // virtualClockは待った分だけ進む時計。実時間を使わずに締切の扱いを確かめる。
  let clock = 0;
  const { virtualClock, settled, ...rest } = opts;
  let asked = 0;
  const waitOpts = settled && settled.length > 0
    ? { ...rest, turnSettled: () => settled[Math.min(asked++, settled.length - 1)] } : rest;
  const result = await waitAgentTuiReadyImpl(
    kind,
    () => samples[Math.min(i++, samples.length - 1)],
    async (ms) => {
      sleeps.push(ms);
      clock += ms;
    },
    virtualClock ? { ...waitOpts, now: () => clock } : waitOpts,
  );
  return { ...result, sleeps };
}

export function __testIsAgentTuiIdleReady(kind: AgentKind, screen: string): boolean {
  return isAgentTuiIdleReady(kind, screen);
}

export async function __testDetectAgentSubmitResidue(
  kind: AgentKind,
  text: string,
  samples: string[],
  opts: { delayMs?: number; pollMs?: number; maxSamples?: number } = {},
): Promise<AgentSubmitResidueResult & { sleeps: number[] }> {
  let i = 0;
  const sleeps: number[] = [];
  const result = await detectAgentSubmitResidueImpl(
    kind,
    text,
    () => samples[Math.min(i++, samples.length - 1)],
    async (ms) => {
      sleeps.push(ms);
    },
    opts,
  );
  return { ...result, sleeps };
}

export async function __testWaitCursorPromptVisible(
  text: string,
  samples: string[],
  opts: { pollMs?: number; maxSamples?: number } = {},
): Promise<CursorPromptVisibleResult & { sleeps: number[] }> {
  if (samples.length === 0) throw new AitermError("Cursor prompt visibility wait test samples are empty", 2);
  let i = 0;
  const sleeps: number[] = [];
  const result = await waitCursorPromptVisibleImpl(
    text,
    () => samples[Math.min(i++, samples.length - 1)],
    async (ms) => {
      sleeps.push(ms);
    },
    opts,
  );
  return { ...result, sleeps };
}

export async function __testRetryCursorSubmitIfResidue(
  kind: AgentKind,
  first: AgentSubmitResidueResult,
  second: AgentSubmitResidueResult,
): Promise<{ result: AgentSubmitResidueResult; submits: number }> {
  let submits = 0;
  const result = await retryCursorSubmitIfResidueImpl(
    kind,
    first,
    () => { submits++; },
    async () => second,
  );
  return { result, submits };
}


export interface InitialAgentPromptOpts {
  ready_timeout?: number;
  trust_project?: boolean;
  before_send?: import("./agent-shared.js").BeforeAgentSend;
  // 入力待ちになった後、起動時promptを送る前に呼ぶ（起動時のfastの切り替え）。
  after_ready?: (name: string, meta: AgentMetadata) => Promise<void>;
  /** 検証済みの構造化画像添付。 */
  images?: readonly string[];
}

/**
 * 入力欄へ本文を貼り、Enterで送る。起動時prompt（と設定の命令）・dispatch・差し込みの3つの送信口が、この1つの順序を使う。
 * Cursorは貼った本文が入力欄へ現れた実測をEnterの条件にする（冷間起動ではbracketed pasteの反映が250msを超える。
 * 未反映のままEnterだけを失う競合を作らない）。他のharnessは、貼付直後のEnterの取り落としを避ける短い間を置く。
 * 送った後の残存の確かめとCursorの一度の再送は、送信口ごとの順序（差し込みは待ち行列の操作の後）で呼ぶ側が行う。
 */
async function submitAgentComposerText(name: string, kind: AgentKind | undefined, body: string, o: {
  force?: boolean;
  raw?: boolean;
  typedPreface?: string;
  preserveAgentOperation: boolean;
  // 貼付とEnterを包む枠。dispatchと差し込みはnative admissionの枠の中で打つ。起動時promptと設定の命令は、
  // 起動の受付が返った後の打鍵なので枠に入れない（既存の受付とunknownの数え方を変えない）。
  admission: "native" | "none";
  // 貼付と同じ枠の中で、貼付の直前に行う控え（dispatchの送信境界の控えとClaudeの番の予約）。
  beforePaste?: () => void;
  inputMeta?: AgentMetadata;
  checkInput?: (inputStarted: boolean, table?: ProcessTable) => void;
  /** Written without the seat lock: a seat that does not take it answers DirectSendMissed. */
  direct?: boolean;
  /** 検証済みの構造化画像添付。 */
  images?: readonly string[];
  /** 予約・記録の前に読み込み済みとした claude-machine の user.message.content。 */
  preparedClaudeContent?: string | Array<Record<string, unknown>>;
  /** ACP machine seats: explicit prompt UUID so steer-follow correlates the exact queued prompt_completed. */
  promptUuid?: string;
  // Cursorの入力欄へ本文が現れなかった時の文言の主語。
  subject: string;
}): Promise<void> {
  const admit = async <T>(effect: () => T): Promise<T> =>
    o.admission === "native" ? withExecutionNativeAdmission(name, effect) : effect();
  // a471: a machine seat takes the text as one user message in its input file, not as typed keys.
  const machine = tryLoadAgentMetadata(name);
  const driver = machineSeatDriver(machine);
  if (machine && driver) {
    const text = `${o.typedPreface ?? ""}${body}`;
    const content = isCodexMachine(machine)
      ? buildCodexMachineUserContent(text, o.images)
      : isAcpMachineSeat(machine)
        ? o.preparedClaudeContent ?? buildAcpMachineUserContent(text, o.images)
        : o.preparedClaudeContent ?? buildClaudeMachineUserContent(text, o.images);
    const table = o.checkInput ? await sendProcessTable() : undefined;
    // opencode-machine refuses a send during a turn instead of queueing it; the host answers by the prompt ID.
    const promptUuid = machine.kind === "opencode" ? o.promptUuid ?? randomUUID() : o.promptUuid;
    let streamOffset = 0;
    const end = await admit(() => {
      o.checkInput?.(false, table);
      sendGate.getStore()?.write();
      o.beforePaste?.();
      if (o.inputMeta) recordAgentInput(o.inputMeta);
      markNativeInputIssued();
      if (machine.kind === "opencode") streamOffset = acpStreamSize(machine);
      try { return driver.appendInput(machine, [{ type: "user", ...(promptUuid ? { uuid: promptUuid } : {}), message: { role: "user", content } }])[0].input_cursor; }
      catch (error) { throw o.direct && /^STREAM_SEAT_NOT_RUNNING:/.test((error as Error).message) ? new DirectSendMissed() : error; }
    });
    const taken = await driver.waitInputConsumed(machine, end);
    if (!taken && o.direct) throw new DirectSendMissed();
    if (!taken)
      throw new AitermError(`vendor=${driver.vendor} session=${name}\n${o.subject}をmachine席のhostが受け取りませんでした（席の${driver.vendor}が終了している恐れ）。再送しないでください。`, 2);
    if (machine.kind === "opencode" && acpSendRefused(machine, streamOffset, promptUuid!)) throw openCodeBusy(name);
    return;
  }
  const beforePasteTable = o.checkInput ? await sendProcessTable() : undefined;
  await admit(() => {
    o.checkInput?.(false, beforePasteTable);
    sendGate.getStore()?.write();
    o.beforePaste?.();
    send(name, body, {
      enter: false,
      force: o.force,
      raw: o.raw,
      mark: false,
      rtk: false,
      preserveAgentOperation: o.preserveAgentOperation,
      bracketedPaste: true,
      typedPreface: o.typedPreface,
      ...(o.inputMeta ? { beforePtyWrite: () => recordAgentInput(o.inputMeta!) } : {}),
    });
  });
  if (kind === "cursor") {
    const visible = await waitCursorPromptVisible(name, body);
    if (!visible.visible) {
      throw new AitermError(
        `vendor=cursor session=${name}\n` +
          `Enter was not sent because it could not be confirmed that the ${o.subject} appeared in Cursor's input field.`,
        2,
      );
    }
  } else {
    await sleep(AGENT_SUBMIT_DELAY_MS);
  }
  const beforeEnterTable = o.checkInput ? await sendProcessTable() : undefined;
  await admit(() => {
    o.checkInput?.(true, beforeEnterTable);
    sendKey(name, "Enter", { preserveAgentOperation: o.preserveAgentOperation });
  });
}

async function sendAgentPromptText(
  name: string,
  text: string,
  kind?: AgentKind,
  inputMeta?: AgentMetadata,
  images?: readonly string[],
  preparedClaudeContent?: string | Array<Record<string, unknown>>,
  promptUuid?: string,
): Promise<void> {
  // 起動時の文にも、包みになる長さなら出所の1行を包みの外へ出す（ADR 0116）。
  const prefaced = kind === undefined ? { body: text } : splitAgentPreface(kind, null, text, { defaultForWrapped: true });
  await submitAgentComposerText(name, kind, prefaced.body, {
    force: true, raw: false, typedPreface: prefaced.typedPreface, preserveAgentOperation: true,
    admission: "none", subject: "prompt",
    inputMeta,
    images,
    preparedClaudeContent,
    promptUuid,
  });
}

export interface InitialAgentPromptResult {
  text: string;
  // 初回 prompt を dispatch した場合のharness完了正本境界。ready 失敗で未送信なら null。
  event_cursor: number | null;
  // submit座礁観測。true=composerに残存を確認（未submitの疑い）/ false=残存を観測せず / null=判定不能・未実施。
  submit_residue: boolean | null;
  initial_prompt: InitialPromptDelivery;
}

// 利用者が端末で済ませるしかない起動前の状態。reasonだけでは直し方が分からないので案内を添える。
function startupBlockedHint(reason: string): string {
  if (reason === "vendor_onboarding_required") {
    return "\nThe Claude Code first-run guidance (theme, login method choice, security notes) or the response to a terms of service update is not finished. Even if `claude auth status` shows you are logged in, " +
      "every launch stops at this screen until it is finished. The account owner chooses the response to the terms; Aiterm does not answer. " +
      "Launch `claude` once on the target machine and complete the on-screen guidance.";
  }
  return "";
}

/** A fresh launch blocked before any prompt byte closes the seat it created and refuses (launch-identity-input.md).
 * If the close fails, null: the caller keeps its refusal that leaves the seat. */
function startupBlockedRefusal(name: string, kind: AgentKind, reason: string, screen?: string): AitermError | null {
  const seat = tryLoadAgentMetadata(name);
  const harness = seat ? agentHarness(seat) : agentHarness(kind);
  try { closeSessionInternal(name, true); } catch { return null; }
  return launchStartupBlocked(harness, reason, startupBlockedHint(reason).trim()
    || `Stopped at a screen partway through startup (${reason}). Launch that AI once in a terminal, advance past the screen, then wake it again.`,
    startupScreenExcerpt(screen));
}

function setInitialDelivery(meta: AgentMetadata, value: InitialPromptDelivery, cursor: number | null): void {
  meta.initial_prompt_delivery = value;
  meta.initial_prompt_cursor = cursor;
  writeAgentMetadata(meta);
}

const STARTUP_SELECTION_POLL_MS = 100;
// agy's dismissible startup notice is answered again (Escape) at most this often while it stays on screen.
const AGENT_STARTUP_NOTICE_RESEND_MS = 1_000;
const STARTUP_SELECTION_MAX_SAMPLES = 30;

/** 起動時の確認画面で、選択中（❯）の行が目的の選択肢へ移ったことを確かめる。 */
async function waitStartupSelection(name: string, selected: RegExp): Promise<boolean> {
  for (let i = 0; i < STARTUP_SELECTION_MAX_SAMPLES; i++) {
    const marker = captureScreen(name, AGENT_TUI_READY_LINES).split("\n").slice(-32)
      .filter(line => /^\s*(?:❯|>)/u.test(line)).at(-1)?.trim() ?? "";
    if (selected.test(marker)) return true;
    await sleep(STARTUP_SELECTION_POLL_MS);
  }
  return false;
}

/** The raw last screen behind a blocked startup result; kept off the result itself, which is public. Read once, by the refusal. */
const startupScreens = new WeakMap<AgentStartupResult, string>();
const blockedStartup = (reason: string, screen: string): AgentStartupResult => {
  const result: AgentStartupResult = { status: "blocked", reason };
  startupScreens.set(result, screen);
  return result;
};

async function prepareAgentInput(name: string, meta: AgentMetadata, options: InitialAgentPromptOpts,
  acceptRunning = false): Promise<AgentStartupResult> {
  await ensureAgentOwnsPaneInput(name, meta.kind);
  // A resumed Codex can consume its native queue before the composer becomes idle. A resumed Claude can start a turn
  // from its own SessionStart hook (a469e); the process is checked below, so a pane that is busy is the turn.
  const runningScreen = (screen: string) => meta.kind === "codex"
    ? codexPaneObservation(screen).state === "busy" && codexRunningTurn(meta) !== null
    : meta.kind === "claude" && agentPaneObservation("claude", screen).state === "busy";
  const running = (screen: string) => acceptRunning && !!meta.resumed_from && runningScreen(screen);
  const budget = options.ready_timeout ?? AGENT_TUI_READY_TIMEOUT_MS, deadline = performance.now() + budget;
  const wait = (ms = budget) => waitAgentTuiReady(name, meta, ms, { selectSteer: running });
  // a442h: a caller that asked for Code Mode (settings_env, kept in the resume template) lets Aiterm answer its first-start confirm.
  let answerCodeMode = false;
  try { answerCodeMode = meta.kind === "claude" && wantsCodeMode(readAgentResumeTemplate(meta)?.settings_env); } catch { /* unreadable: do not answer */ }
  let ready = await wait();
  const answeredAt = new Map<string, number>();
  while (!ready.ready && !ready.steer) {
    const found = meta.kind === "codex" ? codexStartupAction(ready.lastScreen, options.trust_project === true)
      : meta.kind === "claude" ? claudeStartupAction(ready.lastScreen, options.trust_project === true, answerCodeMode)
      : meta.kind === "grok" ? grokStartupAction(ready.lastScreen, options.trust_project === true)
      : meta.kind === "antigravity" ? antigravityStartupAction(ready.lastScreen, options.trust_project === true, meta.cwd) : null;
    // A screen already answered is waited out like an unanswered one: the sample right after the key can still be the old
    // frame (Kiro rabbit-linux: agy's notice, one Escape, refused 0.84 s later). agy's notice is answered again while it stays.
    const last = found ? answeredAt.get(found.kind) : undefined;
    const action = found && (last === undefined
      || (found.kind === "antigravity_notice" && performance.now() - last >= AGENT_STARTUP_NOTICE_RESEND_MS)) ? found : null;
    // A screen Aiterm does not answer can leave by itself: agy drew its login screen for 3 s right after a login, then went on
    // (Centi train W F2). Look until the ready budget ends; only a screen that stays refuses. Claude's first-run steps never
    // leave without the account owner, so they refuse at once.
    const unanswered = agentPaneObservation(meta.kind, ready.lastScreen);
    if (!action && budget > 0 && performance.now() < deadline - AGENT_TUI_READY_POLL_MS
      && unanswered.state === "blocked" && unanswered.reason !== "vendor_onboarding_required") {
      await sleep(AGENT_TUI_READY_POLL_MS);
      ready = await wait(Math.max(1, deadline - performance.now()));
      continue;
    }
    if (!action) break;
    answeredAt.set(action.kind, performance.now());
    const keys = action.selected ? action.keys.slice(0, -1) : action.keys;
    for (const key of keys) {
      await withExecutionNativeAdmission(name, () => sendKey(name, key, { preserveAgentOperation: true }));
      await sleep(AGENT_SUBMIT_DELAY_MS);
    }
    if (action.selected) {
      // 起動直後のTUIは最初のキーを取り落とすことがある。選択が動いていなければ移動キーを一度だけ送り直す。
      let moved = await waitStartupSelection(name, action.selected);
      if (!moved && keys.length > 0) {
        for (const key of keys) {
          await withExecutionNativeAdmission(name, () => sendKey(name, key, { preserveAgentOperation: true }));
          await sleep(AGENT_SUBMIT_DELAY_MS);
        }
        moved = await waitStartupSelection(name, action.selected);
      }
      if (!moved) break;
      await withExecutionNativeAdmission(name, () => sendKey(name, action.keys.at(-1)!, { preserveAgentOperation: true }));
      await sleep(AGENT_SUBMIT_DELAY_MS);
    }
    ready = await wait();
  }
  if (!ready.ready && !ready.steer) return blockedStartup(agentPaneObservation(meta.kind, ready.lastScreen).reason, ready.lastScreen);
  const live = observeNativeSession(name, undefined, true, await readProcessTableAhead(SEND_TABLE_WAIT_MS));
  // The pane is alive and its screen ready; a harness process that cannot be resolved (an unreadable table) is unknown, not exited.
  const unresolved = live.state === "unknown" && live.reason === "native_pane_process_unresolved" && live.harness_alive === null;
  if (!unresolved && (live.harness_alive !== true || live.harness_process === null
    || (live.state !== "idle" && !(ready.steer && live.state === "busy" && (meta.kind === "claude" || codexRunningTurn(meta) !== null)))))
    return blockedStartup(live.reason, ready.lastScreen);
  return { status: "ready", reason: ready.steer ? "turn_running" : "composer_ready" };
}

export async function sendInitialAgentPrompt(
  name: string,
  text: string,
  o: InitialAgentPromptOpts = {},
): Promise<InitialAgentPromptResult> {
  assertExecutionContext(name);
  assertSessionName(name);
  loadAgentMetadata(name);
  // 起動時promptの準備中に届いたpty_sendは、起動時promptを送り終えてから振り分ける（ADR 0088）。
  return withAgentSendLock(name, () => sendInitialAgentPromptInLock(name, text, o));
}

async function sendInitialAgentPromptInLock(
  name: string,
  text: string,
  o: InitialAgentPromptOpts,
): Promise<InitialAgentPromptResult> {
  const meta = loadAgentMetadata(name);
  if (meta.initial_prompt === "done") {
    throw new AitermError(`The startup prompt of agent session '${name}' has already completed`, 2);
  }
  if (meta.initial_prompt === "pending" || meta.initial_prompt === "sent") {
    throw new AitermError(
      `agent session '${name}' is waiting for the startup prompt to complete. Try again after the first response completes.`,
      2,
    );
  }
  setInitialPromptState(meta, "not_sent");
  setInitialDelivery(meta, { status: "not_sent", reason: "preparing", turn_started: false }, null);
  const startup = await prepareAgentInput(name, meta, o);
  if (startup.status !== "ready") {
    setInitialDelivery(meta, { status: "not_sent", reason: startup.reason, turn_started: false }, null);
    throw Object.assign(new AitermError(
      `initial_prompt=not_sent vendor=${meta.kind} ready=false harness=${agentHarness(meta)}\n` +
        `The prompt was not sent because agent session '${name}' is not ready to start. reason=${startup.reason}` +
        startupBlockedHint(startup.reason),
      2,
    ), { startupBlocked: startup.reason, startupScreen: startupScreens.get(startup) });
  }
  await o.after_ready?.(name, meta);
  const promptText = meta.kind === "cursor" ? cursorPromptWithLineage(meta, text) : text;
  const startOffset = agentCompletionCursor(meta);
  const inputId = meta.kind === "claude" ? randomUUID().replaceAll("-", "") : undefined;
  try {
    prepareSendText(promptText, { raw: false });
    const machineImages = isMachineSeat(meta) ? o.images : undefined;
    const effectiveText = machineImages ? promptText : attachImages(promptText, o.images);
    // Prepare and size-check attachments BEFORE before_send / reserveAnonymousClaudeTurn / setInitialDelivery.
    const preparedClaudeContent = (isClaudeMachine(meta) || isAcpMachineSeat(meta)) && machineImages?.length
      ? (() => {
        const prefaced = splitAgentPreface(meta.kind, null, effectiveText, { defaultForWrapped: true });
        return isAcpMachineSeat(meta)
          ? buildAcpMachineUserContent(`${prefaced.typedPreface ?? ""}${prefaced.body}`, machineImages)
          : buildClaudeMachineUserContent(`${prefaced.typedPreface ?? ""}${prefaced.body}`, machineImages);
      })()
      : undefined;
    await o.before_send?.({ session_id: name, launch_id: meta.launch_id, vendor: meta.kind,
      harness: agentHarness(meta), event_cursor: startOffset, operation_id: null, ...(inputId ? { input_id: inputId } : {}) });
    captureExecutionSendBoundary({ launch: { session_id: name, launch_id: meta.launch_id }, boundary: {
      event_cursor: startOffset, operation_id: null, turn_id: null, steer_id: null } });
    if (meta.kind === "claude") {
      prepareSendText(text, { raw: false });
      reserveAnonymousClaudeTurn(meta, startOffset, inputId);
    }
    setInitialDelivery(meta, { status: "submitted_unconfirmed", reason: "dispatch_in_progress", turn_started: null }, startOffset);
    await sendAgentPromptText(name, effectiveText, meta.kind, meta, machineImages, preparedClaudeContent, inputId ? claudeInputUuid(inputId) : undefined);
    setInitialPromptState(meta, "pending");
  } catch (e) {
    setInitialPromptState(meta, "failed");
    throw e;
  }
  let residue = isMachineSeat(meta) ? { residue: null, samples: 0 } : await detectAgentSubmitResidue(name, meta.kind, promptText);
  // Cursor現行UIは長いbracketed pasteの直後のEnterを取り落とすことがある。本文が入力欄へ残り続ける実測がある時だけ、
  // dispatchと同じ一度の再送（同じEnter）を行う。再送後も残る時は、起動時promptの失敗として返す。
  residue = await retryCursorSubmitIfResidue(name, meta.kind, promptText, residue);
  if (meta.kind === "cursor" && residue.residue === true) {
    setInitialPromptState(meta, "failed");
    throw new AitermError(
      `initial_prompt=failed vendor=cursor harness=${agentHarness(meta)}\n` +
        `The startup prompt remained in Cursor's composer, and the turn could not be started even after resending Enter.`,
      2,
    );
  }
  let delivery: InitialPromptDelivery = { status: "submitted_unconfirmed", reason: "start_unconfirmed", turn_started: null };
  const deadline = performance.now() + 3000;
  const hookDeadline = performance.now() + CURSOR_PROMPT_HOOK_WAIT_MS;
  let screen = "";
  do {
    screen = captureScreen(name, AGENT_TUI_READY_LINES);
    const state = agentPaneObservation(meta.kind, screen);
    if (state.state === "busy") {
      delivery = { status: "started", reason: "turn_running", turn_started: true }; break;
    }
    if (state.state === "blocked" && ["command_approval", "mcp_approval", "tool_approval"].includes(state.reason)) {
      delivery = { status: "started", reason: "approval_required", turn_started: true }; break;
    }
    if (state.state === "blocked" && state.reason === "user_hook_blocked") {
      setInitialDelivery(meta, { status: "submitted_unconfirmed", reason: "user_hook_blocked", turn_started: false }, startOffset);
      setInitialPromptState(meta, "failed");
      throw new AitermError(userHookBlockedMessage(`initial_prompt=failed vendor=${meta.kind} harness=${agentHarness(meta)}`, "startup prompt", state.detail), 2);
    }
    const completed = await observeAgentDone(name, { cursor: startOffset, timeout: 0, input_id: inputId });
    if (completed.outcome === "done") {
      delivery = { status: "started", reason: "turn_completed", turn_started: true }; break;
    }
    if (state.state === "blocked" || completed.outcome === "error" || completed.outcome === "rate_limited") {
      delivery.reason = state.state === "blocked" ? state.reason : completed.outcome; break;
    }
    await sleep(100);
  } while (performance.now() < deadline || (meta.kind === "cursor" && performance.now() < hookDeadline && cursorPromptHooksRunning(screen)));
  setInitialDelivery(meta, delivery, startOffset);
  return {
    text:
      `initial_prompt=pending vendor=${meta.kind} event_cursor=${startOffset} harness=${agentHarness(meta)}\n` +
      `Sent the startup prompt. ${agentDispatchGuide(name, startOffset)}` +
      (delivery.status === "submitted_unconfirmed" ? `\n${initialPromptUnconfirmedNote(name, delivery.reason)}` : "") +
      agentSubmitResidueWarning(name, residue.residue),
    event_cursor: startOffset,
    submit_residue: residue.residue,
    initial_prompt: delivery,
  };
}

export function isAgentSession(name: string): boolean {
  assertSessionName(name);
  const dir = existingAgentsDir();
  const files = dir ? agentFilesOf(dir, name) : [];
  const lifecycle = files.some(file => /\.(?:lifecycle|resume-attempt)\.json$/.test(file) && !isEmptyRecordFile(path.join(dir!, file)))
    || files.some(file => file.endsWith(".resume-native.json")) && files.some(file => file.endsWith(".agent.json"));
  if (readAgentGeneration(name) || lifecycle) {
    try { loadAgentMetadata(name); }
    catch {
      // A confirmed torn hibernated record is no agent seat: callers see a missing session (observe), AGENT_SESSION_REQUIRED or a failed plain send.
      if (isTornHibernatedRecord(name) && nativeKnownAbsent(name)) return false;
      throw new AitermError("AGENT_RESUME_UNCONFIRMED: Cannot confirm the launch record of the saved conversation seat.", 2);
    }
    return true;
  }
  return tryLoadAgentMetadata(name) !== null;
}

export interface AgentDispatchReceipt {
  schema: "aiterm.agent-dispatch.v1";
  session_id: string;
  launch_id: string;
  vendor: AgentKind;
  harness: AgentHarness;
  // harness別完了正本の境界（byte offsetとは限らない。Cursorはuser turn数）。
  event_cursor: number;
  operation_id: string | null;
  input_id?: string;
  // submit座礁観測。true=composerに残存を確認（未submitの疑い）/ false=残存を観測せず
  // （submit成立の保証ではない）/ null=判定不能。
  submit_residue: boolean | null;
  // 打鍵前の入力回復（"fg" / "fg_stopped" / "stty_raw" / "grok_rate_limit_dialog_dismissed" / "codex_rate_limit_model_switch_kept_current"）。何もしなければ空。
  pane_input_recovery: string[];
}

export interface AgentConfigureResult {
  schema: "aiterm.agent-configure-result.v1";
  session_id: string;
  provider: AgentKind;
  harness: AgentHarness;
  model: string | null;
  reasoning_effort: string | null;
  /** 切り替えた後の、席のfastの状態。Aitermが確かめた事の無い席（前の版が起こした席）はnull。 */
  fast: boolean | null;
  /** codex-machine席だけ: 設定は次のturnから効く（動いているturnは始めのmodelのまま）。 */
  applies_from?: "next_turn";
}

async function waitForScreenText(name: string, text: string, timeoutMs = 3_000): Promise<string> {
  const deadline = performance.now() + timeoutMs;
  do {
    const screen = captureScreen(name, AGENT_TUI_READY_LINES);
    if (screen.includes(text)) return screen;
    await sleep(100);
  } while (performance.now() < deadline);
  throw new AitermError(`Cannot confirm the ${text} screen of ${agentLabel(loadAgentMetadata(name).kind)}`, 2);
}


async function waitForGrokConfigurationResult(
  name: string,
  before: string,
  model: string | null,
  effort: string | null,
  timeoutMs = 3_000,
): Promise<void> {
  const beforeCounts = lineCounts(before);
  const footerAlreadyMatched = grokFooterHasConfiguration(before, model, effort);
  const deadline = performance.now() + timeoutMs;
  do {
    const screen = captureScreen(name, AGENT_TUI_READY_LINES);
    const seen = new Map<string, number>();
    const added = screen.split("\n").map((value) => value.trim()).filter((line) => {
      if (!line) return false;
      const count = (seen.get(line) ?? 0) + 1;
      seen.set(line, count);
      return count > (beforeCounts.get(line) ?? 0);
    });
    const error = added.find((line) =>
      /^(?:Unknown model:|unknown effort level|Usage: \/(?:model|effort)\b|Invalid (?:model|reasoning effort)|.*does not support reasoning effort)/i.test(line));
    if (error) throw new AitermError(`Failed to change Grok settings: ${error}`, 2);
    if (added.some((line) => /^(?:Switched to |✓?\s*Default model:)/.test(line))) return;
    // Grok Build 1.0.3では成功通知が次の再描画で消えることがある。変更前には無かった
    // target model／effortが常駐footerへ現れた場合も、harness自身の最終状態として受理する。
    if (!footerAlreadyMatched && grokFooterHasConfiguration(screen, model, effort)) return;
    await sleep(100);
  } while (performance.now() < deadline);
  throw new AitermError(`Cannot confirm that the ${agentLabel(loadAgentMetadata(name).kind)} settings change completed`, 2);
}

function sendMenuChoice(name: string, ...choices: string[]): void {
  const sent = tmux("send-keys", "-t", name, ...choices);
  if (sent.code !== 0) {
    throw new AitermError(`Could not send the agent settings selection: ${sent.stderr.trim() || `code=${sent.code}`}`, 2);
  }
}

/** Codexの上限接近modalは承認APIへ出さず、一時keepの2だけを選んで共通ready gateへ戻す。 */
async function recoverCodexRateLimitModelSwitch(name: string, meta: AgentMetadata): Promise<boolean> {
  const dialog = meta.kind === "codex"
    ? codexRateLimitModelSwitchDialog(captureScreen(name, AGENT_TUI_READY_LINES))
    : null;
  if (!dialog) return false;
  const live = observeSession(name, undefined, await assertDialogTableKnown(name));
  if (live.harness_alive !== true) {
    throw new AitermError(
      `CODEX_RATE_LIMIT_MODEL_SWITCH_RECOVERY_BLOCKED: ${live.reason}. The text was not sent this time.`, 2,
    );
  }
  sendMenuChoice(name, String(dialog.keepCurrentIndex));
  return true;
}

/** ready待機中に現れたCodex利用上限modalも、同じ一時keep復旧へ戻す。 */
async function waitAgentTuiReadyAfterCodexRateLimitRecovery(
  name: string,
  meta: AgentMetadata,
  timeoutMs: number,
  o: { settledTurn?: boolean; checkInput?: (table?: ProcessTable) => boolean | void; selectSteer?: (screen: string) => boolean } = {},
): Promise<{ ready: AgentTuiReadyWaitResult; codexRateLimitModelSwitch: boolean }> {
  let codexRateLimitModelSwitch = o.checkInput?.(await sendProcessTable()) === false ? false : await recoverCodexRateLimitModelSwitch(name, meta);
  // 上限のmodalを閉じた直後は、画面が落ち着くのを11回の確かめで待つ。
  let ready = await waitAgentTuiReady(name, meta, timeoutMs, codexRateLimitModelSwitch ? { ...o, settledTurn: false, codexRateLimitRecovery: true } : o);
  if (!ready.ready && !ready.steer && !codexRateLimitModelSwitch) {
    codexRateLimitModelSwitch = await recoverCodexRateLimitModelSwitch(name, meta);
    if (codexRateLimitModelSwitch) ready = await waitAgentTuiReady(name, meta, timeoutMs, { ...o, settledTurn: false, codexRateLimitRecovery: true });
  }
  return { ready, codexRateLimitModelSwitch };
}

export type { AgentAuthResult } from "./agent-auth.js";

function authMetadataPath(name: string): string {
  assertSessionName(name);
  return path.join(agentsDir(), `${name}.auth.json`);
}

function authPlan(kind: AgentKind, phase: AgentAuthMetadata["phase"], login?: AgentAuthMetadata["login"], antigravityRelogin = false, provider?: string): AgentAuthPlan {
  if (login === "oauth_token") return claudeSetupTokenPlan();
  switch (kind) {
    case "claude": return claudeAuthPlan(phase === "onboarding");
    case "codex": return codexAuthPlan();
    case "grok": return grokAuthPlan();
    case "cursor": return cursorAuthPlan();
    case "antigravity": return antigravityRelogin ? { args: [], env: [] } : { args: ["acp", "--login"], env: [] };
    case "opencode": return openCodeAuthPlan(provider!, []);
  }
}

async function authStatus(kind: AgentKind, bin: string, cwd: string, env = process.env, provider?: string, envNames: string[] = []): Promise<AgentAuthStatus> {
  switch (kind) {
    case "claude": return claudeAuthStatus(bin, cwd, env);
    case "codex": return await codexAuthStatus(bin, cwd, env);
    case "grok": return await grokAuthStatus(bin, cwd, env);
    case "cursor": return cursorAuthStatus(bin, cwd, env);
    case "antigravity": return antigravityAuthStatus(bin, cwd, env);
    case "opencode": {
      const listed = await runAgentControlCommand(bin, ["auth", "list", "--standalone", "--format", "json"],
        { kind, cwd, env: openCodeControlEnv([provider!], envNames, env), timeout: 30000, maxBuffer: 1024 * 1024, windowsHide: true });
      if (listed.error || listed.status !== 0) return { status: "failed", message: "Cannot confirm the OpenCode sign-in status" };
      return parseOpenCodeAuthList(listed.stdout, provider!);
    }
  }
}

function authPane(meta: AgentAuthMetadata, screen: string): AgentAuthPane {
  switch (meta.kind) {
    case "claude": return claudeAuthPane(screen, meta.phase === "onboarding");
    case "codex": return codexAuthPane(screen);
    case "grok": return grokAuthPane(screen);
    case "cursor": return cursorAuthPane(screen);
    case "antigravity": return antigravityAuthPane(screen, meta.antigravity_relogin === "confirm" ? meta.cwd : null);
    case "opencode": return openCodeAuthPane(screen);
  }
}

function loadAuthMetadata(name: string, kind: AgentKind): AgentAuthMetadata | null {
  let source: string;
  try { source = fs.readFileSync(authMetadataPath(name), "utf8"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  let value: AgentAuthMetadata;
  try { value = JSON.parse(source); }
  catch (error) {
    if (error instanceof SyntaxError) throw new AitermError("AGENT_AUTH_STATE_INVALID: The authentication session record is invalid.", 2);
    throw error;
  }
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new AitermError("AGENT_AUTH_STATE_INVALID: The authentication session record is invalid.", 2);
  if (value.kind !== kind) throw new AitermError("AGENT_AUTH_HARNESS_MISMATCH: The harness of the authentication session does not match.", 2);
  if (typeof value.bin !== "string" || typeof value.cwd !== "string" || !path.isAbsolute(value.cwd)
    || !["login", "onboarding"].includes(value.phase) || !Array.isArray(value.env_vars)
    || value.env_vars.some(key => typeof key !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key))
    || (value.claude_root !== undefined && (kind !== "claude" || typeof value.claude_root?.root !== "string" || !path.isAbsolute(value.claude_root.root)
      || (value.claude_root.selector !== null && value.claude_root.selector !== value.claude_root.root)))
    || (value.login !== undefined && (kind !== "claude" || value.login !== "oauth_token" || typeof value.token_file !== "string"))
    || (value.login === undefined && (value.token_file !== undefined || value.token_written !== undefined))
    || (value.codex_stage_dir !== undefined && (kind !== "codex" || typeof value.codex_stage_dir !== "string" || typeof value.codex_real_home !== "string"
      || !path.isAbsolute(value.codex_real_home) || path.dirname(value.codex_stage_dir) !== value.codex_real_home
      || !path.basename(value.codex_stage_dir).startsWith(CODEX_STAGE_PREFIX)))
    || (value.antigravity_relogin !== undefined && (kind !== "antigravity"
      || !["confirm", "issued"].includes(value.antigravity_relogin)))
    || (kind === "opencode" && typeof value.provider !== "string")) {
    throw new AitermError("AGENT_AUTH_STATE_INVALID: The authentication session record is invalid.", 2);
  }
  return value;
}

function readExecutionAuthMetadata(name: string): (AgentAuthMetadata & { launch_id: string; execution_native: ReturnType<typeof executionCreatedNativeBinding> }) | null {
  try {
    const raw = JSON.parse(fs.readFileSync(authMetadataPath(name), "utf8"));
    if (!["claude", "codex", "grok", "cursor", "antigravity", "opencode"].includes(raw?.kind)) return null;
    const meta = loadAuthMetadata(name, raw.kind), launch = executionLaunchSchema.shape.launch_id.safeParse(meta?.launch_id);
    const native = executionNativeBindingSchema.safeParse(meta?.execution_native);
    return meta && launch.success && native.success ? { ...meta, launch_id: launch.data, execution_native: native.data } : null;
  } catch { return null; }
}

/** 一覧の取得失敗を端末の消失へ丸めず、正規PTY一覧で存在を確認する。 */
function authSessionExists(name: string): boolean {
  return nativeSessionExists(name);
}

function authSessionEnvironment(name: string, keys: string[]): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const key of keys) {
    const value = tmux("show-environment", "-t", name, key);
    if (value.code !== 0) throw new AitermError("AGENT_AUTH_ENV_UNAVAILABLE: Cannot read the authentication session environment.", 2);
    // psmux ignores the name and lists the whole table in no fixed order; tmux answers with the one value, which may span lines.
    const line = isWin ? value.stdout.split(/\r?\n/).find(entry => entry.startsWith(`${key}=`)) : value.stdout.replace(/\r?\n$/, "");
    if (value.stdout.trim() === `-${key}`) delete env[key];
    else if (line?.startsWith(`${key}=`)) env[key] = line.slice(key.length + 1);
    else throw new AitermError("AGENT_AUTH_ENV_INVALID: Invalid format of the authentication session environment.", 2);
  }
  return env;
}

/** Dedicated authentication panes never persist terminal output, including a CLI echo. */
function disableAuthLogging(name: string): void {
  if (tmux("pipe-pane", "-t", name).code !== 0)
    throw new AitermError("AGENT_AUTH_LOGGING_UNCONFIRMED: The authentication input was not sent.", 2);
}

function readAuthBinding(name: string, kind: AgentKind): AuthBinding | null {
  const meta = loadAuthMetadata(name, kind);
  if (!meta) return null;
  const stat = fs.statSync(authMetadataPath(name));
  const native = tmux("display-message", "-p", "-t", `=${name}:`, "#{pid}\t#{session_id}\t#{pane_id}\t#{pane_pid}\t#{pane_dead}");
  if (native.code !== 0) return null;
  const [server, session, pane, pid, dead] = native.stdout.trim().split("\t");
  if (dead !== "0" || !/^\$\d+$/.test(session ?? "") || !/^%\d+$/.test(pane ?? "")) return null;
  const serverStarted = processStartIdentity(Number(server), process.platform);
  const paneStarted = processStartIdentity(Number(pid), process.platform);
  if (!serverStarted || !paneStarted) return null;
  return authBindingSchema.parse({ session_id: name, launch_id: meta.launch_id ?? null,
    metadata_identity: `${stat.dev}:${stat.ino}:${stat.birthtimeMs}:${stat.mtimeMs}`, native_id: session, pane_id: pane,
    server_pid: Number(server), server_started: serverStarted, pane_pid: Number(pid), pane_started: paneStarted });
}

function codexAuthFileExists(): boolean {
  try { return fs.lstatSync(path.join(path.resolve(process.env.CODEX_HOME || realCodexHome()), "auth.json")).isFile(); } catch { return false; }
}

/** Whether a relogin leaves the current login usable until the new one is verified. Only a Codex keyring login and Antigravity are wiped at once. */
async function reloginSafetyOf(kind: AgentKind, bin: string, cwd: string, known?: AgentAuthStatus): Promise<"non_destructive" | "destructive"> {
  if (kind === "antigravity") return "destructive";
  if (kind !== "codex" || codexAuthFileExists()) return "non_destructive";
  return (known ?? await authStatus(kind, bin, cwd, process.env)).status === "authenticated" ? "destructive" : "non_destructive";
}

/**
 * Live-PTY input: typed text or one named key goes into the auth pane with no prompt gate. Only the session record, the live pane,
 * the official process in the foreground and disabled pane logging are verified. Returns the status read after the pane redrew.
 */
async function inputAgentAuth(kind: AgentKind, options: { session_id?: string; text?: string; submit?: boolean; key?: string }): Promise<AgentAuthResult> {
  const name = options.session_id;
  const invalid = (message: string) => new AuthResponseError("AGENT_AUTH_INPUT_INVALID", "not_issued", message);
  if (!name || (options.text === undefined) === (options.key === undefined)) throw invalid("session_id and exactly one of text or key are required. Nothing was sent.");
  if (options.key !== undefined && (options.submit !== undefined || !Object.hasOwn(AUTH_INPUT_KEYS, options.key))) throw invalid("key must be one of the allowed names and cannot be combined with submit. Nothing was sent.");
  if (options.text !== undefined && (options.text.length < 1 || options.text.length > 8192 || /[\x00-\x1f\x7f]/.test(options.text)))
    throw invalid("text must be 1 to 8192 characters and cannot contain control characters. Nothing was sent.");
  if (!loadAuthMetadata(name, kind) || !authSessionExists(name))
    throw new AuthResponseError("AGENT_AUTH_SESSION_NOT_FOUND", "not_issued", "Auth session not found. Nothing was sent.");
  const release = acquireSessionSendFileLock(name);
  let issued = false;
  try {
    // A dead pane gets nothing: the status below shows its final screen.
    const binding = readAuthBinding(name, kind);
    if (binding) {
      assertAuthProcessOwned(name, kind, binding);
      disableAuthLogging(binding.pane_id);
      const trimmed = options.text?.trim() ?? "";
      if (trimmed.length >= 12 && !/\s/.test(trimmed)) authEchoed.set(name, (authEchoed.get(name) ?? new Set()).add(trimmed));
      issued = true;
      if (options.text !== undefined) {
        const buffer = `auth-${process.pid}-${randomBytes(8).toString("hex")}`;
        try {
          if (loadPtyBufferChunk(true, buffer, options.text).code !== 0) { issued = false; throw new AitermError("AGENT_AUTH_INPUT_UNAVAILABLE: Cannot prepare the input.", 2); }
          if (tmux(...pasteBufferBaseArgs(), "-b", buffer, "-t", binding.pane_id).code !== 0) throw new Error("input unconfirmed");
          if (options.submit === true && tmux("send-keys", "-t", binding.pane_id, "Enter").code !== 0) throw new Error("submit unconfirmed");
        } finally { tmux("delete-buffer", "-b", buffer); }
      } else if (tmux("send-keys", "-t", binding.pane_id, AUTH_INPUT_KEYS[options.key!]).code !== 0) throw new Error("key unconfirmed");
      touchAuthActivity(name);
    }
  } catch (error) {
    if (issued) throw new AuthResponseError("AGENT_AUTH_RESPONSE_UNKNOWN", "unknown", "Cannot confirm the result after input. Do not automatically resend.");
    if (error instanceof AuthResponseError) throw error;
    throw new AuthResponseError(/^AGENT_AUTH_[A-Z_]+/.exec((error as Error).message)?.[0] ?? "AGENT_AUTH_INPUT_UNAVAILABLE", "not_issued", error instanceof AitermError ? error.message : "Cannot send input.");
  } finally { release(); }
  await sleep(150);
  return authenticateAgent(kind, { action: "status", session_id: name });
}

/** The official auth process, not a shell/background job, owns the pane's foreground tty (POSIX) or lives in the psmux pane subtree (Windows). */
function assertAuthProcessOwned(name: string, kind: AgentKind, binding: AuthBinding): void {
  if (!isWin) {
    const checkedProcess = spawnSync("/bin/ps", ["-p", String(binding.pane_pid), "-o", "stat="], { encoding: "utf8", timeout: 1000 });
    if (checkedProcess.status !== 0 || !checkedProcess.stdout.includes("+") || /^T/.test(checkedProcess.stdout.trim()))
      throw new AitermError("AGENT_AUTH_INPUT_UNAVAILABLE: The official authentication process is not in the terminal foreground.", 2);
  } else {
    const ownerMeta = loadAuthMetadata(name, kind);
    let rows: RuntimeProcess[];
    try { rows = readRuntimeProcesses(); } catch {
      throw new AitermError("AGENT_AUTH_INPUT_UNAVAILABLE: Cannot confirm ownership of the Windows authentication process.", 2);
    }
    const subtree = processSubtree(rows, binding.pane_pid);
    const binBase = ownerMeta ? path.basename(ownerMeta.bin).toLowerCase() : "";
    const matches = subtree.filter(row => {
      const exe = commandExecutable(row.command);
      return AGENT_COMMAND_PATTERNS[kind].test(exe) || (binBase !== "" && row.command.toLowerCase().includes(binBase));
    });
    if (!subtree.some(row => row.pid === binding.pane_pid) || matches.length === 0)
      throw new AitermError("AGENT_AUTH_INPUT_UNAVAILABLE: The official authentication process is not running in the Windows terminal pane.", 2);
  }
}

async function respondAgentAuth(kind: AgentKind, options: { session_id?: string; expected_binding?: AuthBinding; expected_prompt_digest?: string; response?: AuthResponse }): Promise<AgentAuthResult> {
  const name = options.session_id;
  const expected = authBindingSchema.safeParse(options.expected_binding);
  const response = authResponseSchema.safeParse(options.response);
  if (!name || !expected.success || !response.success || expected.data.session_id !== name || !/^[a-f0-9]{64}$/.test(options.expected_prompt_digest ?? ""))
    throw new AuthResponseError("AGENT_AUTH_RESPONSE_INVALID", "not_issued", "Invalid input and target specification. The input was not sent.");
  const release = acquireSessionSendFileLock(name);
  let issued = false;
  let logout = false;
  let workspaceTrust = false;
  try {
    const check = (metadataUpdated = false) => {
      const binding = readAuthBinding(name, kind);
      if (!binding || JSON.stringify(metadataUpdated ? { ...binding, metadata_identity: expected.data.metadata_identity } : binding)
        !== JSON.stringify(expected.data))
        throw new AitermError("AGENT_AUTH_STALE_BINDING: The authentication generation does not match.", 2);
      assertAuthProcessOwned(name, kind, binding);
      return binding;
    };
    const binding = check();
    const meta = loadAuthMetadata(name, kind)!;
    touchAuthActivity(name);
    let pane = authPane(meta, stripControl(captureScreen(name, 0)));
    const answer = response.data;
    if (authPromptDigest(pane) !== options.expected_prompt_digest)
      throw new AitermError("AGENT_AUTH_STAGE_MISMATCH: The input screen has changed.", 2);
    if (answer.kind === "authorization_code" && pane.ui?.input !== "authorization_code")
      throw new AitermError("AGENT_AUTH_STAGE_MISMATCH: Not waiting for an authentication code.", 2);
    if (answer.kind === "choice" && !pane.ui?.choices.some(choice => choice.id === answer.id))
      throw new AitermError("AGENT_AUTH_STAGE_MISMATCH: Does not match the displayed choices.", 2);
    disableAuthLogging(binding.pane_id);
    check();
    workspaceTrust = pane.native_input?.kind === "workspace_trust";
    if (meta.antigravity_relogin === "confirm" && !workspaceTrust) {
      const current = authPane(meta, stripControl(captureScreen(name, 0)));
      if (answer.kind !== "choice" || answer.id !== "option-1" || current.native_input
        || authPromptDigest(current) !== options.expected_prompt_digest)
        throw new AitermError("AGENT_AUTH_STAGE_MISMATCH: The re-authentication screen has changed.", 2);
      // Commit before the terminal effect so an uncertain submission is never repeated.
      withExecutionPreparation(name, () => writeJson0600(authMetadataPath(name), { ...meta, antigravity_relogin: "issued" }));
      check(true);
      issued = true;
      logout = true;
      if (tmux("send-keys", "-t", binding.pane_id, "-l", "/logout").code !== 0) throw new Error("native logout unconfirmed");
      check(true);
      if (tmux("send-keys", "-t", binding.pane_id, "Enter").code !== 0) throw new Error("native logout unconfirmed");
    } else if (answer.kind === "authorization_code") {
      const buffer = `auth-${process.pid}-${randomBytes(8).toString("hex")}`;
      try {
        if (loadPtyBufferChunk(true, buffer, answer.value).code !== 0)
          throw new AitermError("AGENT_AUTH_INPUT_UNAVAILABLE: Cannot prepare the input.", 2);
        check();
        // Fresh phase and empty field immediately before the first native input effect.
        pane = authPane(meta, stripControl(captureScreen(name, 0)));
        if (pane.ui?.input !== "authorization_code" || authPromptDigest(pane) !== options.expected_prompt_digest) throw new AitermError("AGENT_AUTH_STAGE_MISMATCH: The input stage has changed.", 2);
        issued = true;
        if (tmux(...pasteBufferBaseArgs(), "-b", buffer, "-t", binding.pane_id).code !== 0)
          throw new Error("native input unconfirmed");
        check();
        if (tmux("send-keys", "-t", binding.pane_id, "Enter").code !== 0) throw new Error("native submit unconfirmed");
      } finally { tmux("delete-buffer", "-b", buffer); }
    } else {
      // Move only over freshly observed choices. Never expose raw keys to the host UI.
      for (let step = 0; step < 8; step++) {
        check();
        const screen = stripControl(captureScreen(name, 0));
        pane = authPane(meta, screen);
        if (authPromptDigest(pane) !== options.expected_prompt_digest || !pane.ui?.choices.some(choice => choice.id === answer.id)) throw new Error("native choice changed");
        const native = pane.native_input;
        if (!native || native.kind === "authorization_code") throw new Error("native selection unknown");
        const current = native.selected_id;
        const key = meta.kind === "antigravity" ? antigravityAuthChoiceKey(screen, answer.id, workspaceTrust ? meta.cwd : null)
          : current === answer.id ? "Enter" : "Down";
        issued = true;
        if (tmux("send-keys", "-t", binding.pane_id, key).code !== 0)
          throw new Error("native choice unconfirmed");
        if (current === answer.id) break;
        if (step === 7) throw new Error("native choice unconfirmed");
        await sleep(80);
      }
    }
  } catch (error) {
    if (issued) throw new AuthResponseError("AGENT_AUTH_RESPONSE_UNKNOWN", "unknown", "Cannot confirm the result after input. Do not automatically resend.");
    if (error instanceof AitermError) throw new AuthResponseError(/^AGENT_AUTH_[A-Z_]+/.exec(error.message)?.[0] ?? "AGENT_AUTH_RESPONSE_NOT_ISSUED", "not_issued", error.message);
    throw new AuthResponseError("AGENT_AUTH_RESPONSE_NOT_ISSUED", "not_issued", "Cannot send input.");
  } finally { release(); }
  if (logout) {
    try {
      if (loadAuthMetadata(name, kind)?.launch_id !== expected.data.launch_id) throw new Error("auth session changed");
      const result = await authenticateAgent(kind, { action: "status", session_id: name });
      if (loadAuthMetadata(name, kind)?.launch_id !== expected.data.launch_id) throw new Error("auth session changed");
      return result;
    } catch {
      throw new AuthResponseError("AGENT_AUTH_RESPONSE_UNKNOWN", "unknown", "Cannot confirm the state after logout. Do not automatically resend.");
    }
  }
  try {
    const initialMeta = loadAuthMetadata(name, kind);
    const checkReadbackGeneration = (result?: AgentAuthResult) => {
      const current = loadAuthMetadata(name, kind);
      const stat = fs.lstatSync(authMetadataPath(name));
      const sameOnboardingLaunch = expected.data.launch_id !== null && initialMeta?.phase === "login" && current?.phase === "onboarding"
        && result?.status === "waiting" && result.auth_ui?.binding?.launch_id === expected.data.launch_id;
      if (!current || (current.launch_id ?? null) !== expected.data.launch_id
        || !sameOnboardingLaunch && !expected.data.metadata_identity.startsWith(`${stat.dev}:${stat.ino}:${stat.birthtimeMs}:`))
        throw new Error("native authentication generation changed");
    };
    const deadline = performance.now() + 3000;
    do {
      await sleep(100);
      checkReadbackGeneration();
      const result = await authenticateAgent(kind, { action: "status", session_id: name });
      checkReadbackGeneration(result);
      if (workspaceTrust && result.auth_ui?.prompt_digest === options.expected_prompt_digest) continue;
      // A different digest is a new asking (the CLI rejected the value), not the same field still waiting.
      if (result.auth_ui?.input !== "authorization_code" || response.data.kind !== "authorization_code"
        || result.auth_ui.prompt_digest !== options.expected_prompt_digest) return result;
      // Native input and its redraw are asynchronous; observe without submitting again.
    } while (performance.now() < deadline);
    throw new Error("native input consumption unconfirmed");
  } catch { throw new AuthResponseError("AGENT_AUTH_RESPONSE_UNKNOWN", "unknown", "Cannot confirm the state after input. Do not automatically resend."); }
}

const AUTH_IDLE_TTL_MS = 900_000;
const AUTH_MAX_TTL_MS = 3_600_000;
const AUTH_TERMINAL_MAX = 16 * 1024;
const AUTH_INPUT_KEYS: Record<string, string> = { Enter: "Enter", Up: "Up", Down: "Down", Left: "Left", Right: "Right", Escape: "Escape", Tab: "Tab", Backspace: "BSpace", "Ctrl+C": "C-c", Space: "Space" };
/** AU-02b: long single-token inputs sent through agent_auth input, kept in this process only (never on disk) so an echo can be redacted. */
const authEchoed = new Map<string, Set<string>>();
const AUTH_SECRET_PATTERNS: RegExp[] = [
  /sk-ant-[A-Za-z0-9_-]+/g, /sk-[A-Za-z0-9_-]{16,}/g, /xai-[A-Za-z0-9_-]+/g, /Bearer\s+\S+/g,
  /eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g,
  /(?:code|token|access_token|refresh_token|id_token|api_key|secret)=[^\s&"'<>]+/g,
  // The address a browser is redirected to after sign-in (pasted back by the caller) holds a one-time code.
  /https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?\/[^\s"'<>]*\?[^\s"'<>]*/g,
];

/** Idle clock and screen-change counter live beside the auth record: rewriting the record would change its binding identity (inode/mtime). */
function authActivityPath(name: string): string { return path.join(agentsDir(), `${name}.auth-activity.json`); }
function readAuthActivity(name: string): { last_activity_at?: string; seq?: number; hash?: string } {
  try { const v = JSON.parse(fs.readFileSync(authActivityPath(name), "utf8")); return v && typeof v === "object" ? v : {}; } catch { return {}; }
}
function writeAuthActivity(name: string, value: object): void {
  try { fs.writeFileSync(authActivityPath(name), JSON.stringify(value), { mode: 0o600 }); } catch { /* best-effort: a missing clock falls back to the record's own time */ }
}
function touchAuthActivity(name: string): void {
  writeAuthActivity(name, { ...readAuthActivity(name), last_activity_at: new Date().toISOString() });
}

/** Redacts echoed inputs and static secret shapes from a screen that tmux already joined across soft wraps (capture-pane -J). */
function redactAuthScreen(name: string, screen: string): { text: string; redacted: boolean } {
  let text = screen;
  let redacted = false;
  const hit = (pattern: RegExp) => { text = text.replace(pattern, () => { redacted = true; return "[REDACTED_TOKEN]"; }); };
  for (const secret of authEchoed.get(name) ?? []) {
    // A TUI may still break a token across rows: a newline and its indent between two characters is part of the match.
    let out = "";
    for (let at = 0; at < text.length;) {
      let end = text[at] === secret[0] ? at : -1;
      for (let k = 0; end >= 0 && k < secret.length; k++) {
        if (k > 0) while (text[end] === "\n") { end++; while (text[end] === " " || text[end] === "\t") end++; }
        if (text[end] !== secret[k]) { end = -1; break; }
        end++;
      }
      if (end >= 0) { out += "[REDACTED_TOKEN]"; redacted = true; at = end; } else out += text[at++];
    }
    text = out;
  }
  for (const pattern of AUTH_SECRET_PATTERNS) hit(pattern);
  return { text, redacted };
}

/** The live viewport of the auth pane for the caller to render (additive `terminal` field). */
function authTerminal(name: string): AgentAuthTerminal | undefined {
  // list-sessions, not display-message: the auth loop's own pane observation is a counted, single read.
  const observed = tmux("list-sessions", "-F", "#{session_name}\t#{pane_dead}\t#{pane_width}\t#{pane_height}");
  if (observed.code !== 0) return undefined;
  const row = observed.stdout.split("\n").map(line => line.trim().split("\t")).find(fields => fields[0] === name);
  if (!row) return undefined;
  const [, dead, width, height] = row;
  const cols = Number(width), rows = Number(height);
  if (!Number.isInteger(cols) || !Number.isInteger(rows)) return undefined;
  const shown = redactAuthScreen(name, stripControl(captureScreen(name, 0)));
  const screen = shown.text.split("\n").map(line => line.replace(/\s+$/, "")).join("\n").slice(-AUTH_TERMINAL_MAX);
  const activity = readAuthActivity(name);
  const hash = createHash("sha256").update(screen).digest("hex");
  let seq = activity.seq ?? 0;
  if (activity.hash !== hash) { seq += 1; writeAuthActivity(name, { ...activity, seq, hash }); }
  return { screen, cols, rows, seq: seq || 1, alive: dead === "0", redacted: shown.redacted };
}

/** Closes and forgets every auth record past its idle (15 min) or absolute (60 min) life. No daemon: called on the next agent_auth call. */
function sweepAuthSessions(): Set<string> {
  const swept = new Set<string>();
  let files: string[];
  try { files = fs.readdirSync(agentsDir()); } catch { return swept; }
  const now = Date.now();
  for (const file of files) {
    if (!file.endsWith(".auth.json")) continue;
    const name = file.slice(0, -".auth.json".length);
    const recordPath = path.join(agentsDir(), file);
    try {
      const stat = fs.statSync(recordPath);
      const meta = JSON.parse(fs.readFileSync(recordPath, "utf8")) as AgentAuthMetadata;
      const created = Date.parse(meta.created_at ?? "") || stat.birthtimeMs || stat.mtimeMs;
      const last = Date.parse(readAuthActivity(name).last_activity_at ?? "") || created;
      if (now - last <= AUTH_IDLE_TTL_MS && now - created <= AUTH_MAX_TTL_MS) continue;
      try { if (authSessionExists(name)) closeSession(name); } catch { /* the record goes either way */ }
      discardCodexStage(meta);
      for (const p of [recordPath, authActivityPath(name)]) { try { fs.unlinkSync(p); } catch { /* already gone */ } }
      authEchoed.delete(name);
      swept.add(name);
    } catch { /* an unreadable record is left to its owner's error */ }
  }
  return swept;
}

const CODEX_STAGE_PREFIX = ".aiterm-relogin-";

/** Removes a staged Codex relogin directory; never touches <real>/auth.json. */
function discardCodexStage(meta: AgentAuthMetadata): void {
  if (meta.codex_stage_dir) { try { fs.rmSync(meta.codex_stage_dir, { recursive: true, force: true }); } catch { /* best-effort */ } }
}

/** After a verified login: atomically replace <real>/auth.json with the staged one, then drop the stage. Returns a failure message or null. */
function promoteCodexStage(meta: AgentAuthMetadata, session: string): string | null {
  const stage = meta.codex_stage_dir!, real = meta.codex_real_home!;
  const src = path.join(stage, "auth.json");
  try {
    const st = fs.lstatSync(src);
    if (!st.isFile() || st.size === 0) throw new Error("staged auth.json missing");
    fs.chmodSync(src, 0o600);
    const fd = fs.openSync(src, "r+");
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(src, path.join(real, "auth.json"));
  } catch {
    discardCodexStage(meta);
    return "Confirmed the new Codex login, but could not apply it to the original login. The original login was not changed.";
  }
  if (!isWin) { try { const d = fs.openSync(real, "r"); try { fs.fsyncSync(d); } finally { fs.closeSync(d); } } catch { /* the rename already happened */ } }
  discardCodexStage(meta);
  delete meta.codex_stage_dir;
  delete meta.codex_real_home;
  withExecutionPreparation(session, () => writeJson0600(authMetadataPath(session), meta));
  return null;
}

function authProcessCommand(meta: AgentAuthMetadata): string {
  const plan = authPlan(meta.kind, meta.phase, meta.login, Boolean(meta.antigravity_relogin), meta.provider);
  const unset = meta.kind === "opencode" ? OPENCODE_GOOGLE_KEY_ENV.filter(key => !meta.env_vars.includes(key)).flatMap(key => ["-u", key]) : [];
  const root = meta.claude_root;
  const env = [...unset, ...(meta.codex_stage_dir ? [shq(`CODEX_HOME=${meta.codex_stage_dir}`)] : []),
    ...(!root ? [] : root.selector === null ? ["-u", "CLAUDE_CONFIG_DIR"] : [shq(`CLAUDE_CONFIG_DIR=${root.selector}`)]),
    ...plan.env.map(([key, value]) => shq(`${key}=${value}`))];
  const cmd = ["exec", "env", ...env, shq(agentBinForPaneShell(meta.bin)), ...plan.args.map(shq)].join(" ");
  return `cd ${shq(paneCwdArgument(meta.cwd))} && ${cmd}`;
}

type AuthPaneSize = [cols: string, rows: string, required: boolean];

/** AU-02a: the ~110-character Claude token must not wrap (400x50); AGY 1.4.12 hides its OAuth code field at 80x24 (120x60); the rest get 120x40.
 * The OpenCode sign-in address is one line of about 600 characters in a 400-column pane joined back by capture-pane -J. */
function authPaneSize(meta: Pick<AgentAuthMetadata, "kind" | "login">): AuthPaneSize {
  return meta.login || meta.kind === "opencode" ? ["400", "50", true] : meta.kind === "antigravity" ? ["120", "60", true] : ["120", "40", false];
}

function resizeAuthPane(session: string, [cols, rows, required]: AuthPaneSize): void {
  if (tmux("resize-window", "-t", session, "-x", cols, "-y", rows).code !== 0 && required)
    throw new AitermError("AGENT_AUTH_PANE_CONFIG_FAILED: Could not set the authentication screen size.", 2);
}

/**
 * On Windows the command is started as a new pane's process, never typed: input typed while MSYS2 bash is still starting
 * loses characters, and psmux 3.3.8 leaves #{pane_pid} empty after respawn-pane. psmux joins the words after "--" and
 * starts the program directly only without shell metacharacters, so the script travels as -EncodedCommand; the command
 * rides in a variable because bash.exe's command-line parsing would fold its backslashes.
 */
function startInAuthPane(session: string, command: string, size: AuthPaneSize): void {
  if (!isWin) {
    send(session, command, { enter: true, force: true, raw: true });
    return;
  }
  const failed = () => new AitermError("AGENT_AUTH_PANE_CONFIG_FAILED: Could not start the official CLI in the authentication pane.", 2);
  const [oldPane, oldWindow] = tmux("display-message", "-p", "-t", session, "#{pane_id}\t#{window_index}").stdout.trim().split("\t");
  if (!/^%\d+$/.test(oldPane ?? "") || !/^\d+$/.test(oldWindow ?? "")) throw failed();
  // -i as in the shell this replaces: ~/.bashrc PATH and settings reach the official CLI.
  const script = `$env:AITERM_AUTH_COMMAND = ${powershellLiteral(command)}; & ${powershellLiteral(resolveWinPaneShell("bash"))} -ic ` +
    `${powershellLiteral('c=$AITERM_AUTH_COMMAND; unset AITERM_AUTH_COMMAND; eval "$c"')}; exit $LASTEXITCODE`;
  const made = tmux("new-window", "-P", "-F", "#{pane_id}", "-t", session, "--", resolveWinPaneShell("pwsh"), "-NoProfile",
    "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64"));
  // On a spawn error psmux prints the previous window, so an unchanged id means nothing started.
  const pane = made.stdout.trim();
  if (made.code !== 0 || !/^%\d+$/.test(pane) || pane === oldPane) throw failed();
  resizeAuthPane(session, size);
  // The old window holds only the old pane; psmux 3.3.8 reaches a kill-pane target only by %id.
  tmux("kill-window", "-t", `${session}:${oldWindow}`);
  disableAuthLogging(session);
}

function launchAuthProcess(name: string, meta: AgentAuthMetadata): void {
  startInAuthPane(name, authProcessCommand(meta), authPaneSize(meta));
}

/**
 * 公式CLIの認証processを起動・観測・ログアウトする。資格情報の読取り・copy・直接削除・独自OAuthは行わない。
 * startは、公式の状態が認証済みなら何も起こさない。`relogin`は、認証済みに見えても公式ログインを始める
 * （別のアカウントへ入り直す時と、期限切れを状態から見抜けない時のため）。logoutは公式CLIにログインを削除させ、未認証を確認する。
 */
export async function authenticateAgent(kind: AgentKind, options: {
  action: "start" | "status" | "cancel" | "respond" | "input" | "logout"; session_id?: string; cwd?: string; env_vars?: string[]; relogin?: boolean;
  text?: string; submit?: boolean; key?: string;
  expected_binding?: AuthBinding; expected_prompt_digest?: string; response?: AuthResponse; configuration_root?: string;
  login?: "oauth_token"; token_file?: string; allowed_providers?: string[];
}): Promise<AgentAuthResult> {
  if (options.action !== "status" || options.session_id !== undefined) assertExecutionContext(options.session_id);
  if (options.configuration_root !== undefined && kind !== "claude")
    throw new AitermError("AGENT_CONFIGURATION_ROOT_REJECTED: configuration_root can be used only with the claude-code harness.", 2);
  const claudeRoot = options.configuration_root === undefined ? undefined : resolveClaudeConfigurationRoot(options.configuration_root);
  if ((options.login !== undefined || options.token_file !== undefined) && (kind !== "claude" || options.login !== "oauth_token" || options.token_file === undefined || options.action === "logout"))
    throw new AitermError("AGENT_AUTH_LOGIN_REJECTED: login:\"oauth_token\" can be used only with the claude-code harness, paired with token_file, for start/status/respond/cancel. Nothing was started.", 2);
  const tokenFile = options.token_file === undefined ? undefined : claudeOauthTokenFile(options.token_file);
  if (options.allowed_providers !== undefined && kind !== "opencode")
    throw new AitermError("allowed_providers can only be used with the opencode-machine harness. Nothing was started.", 2);
  // A session that already exists keeps the provider it was started with.
  const signInProvider = (): string => {
    const providers = options.allowed_providers === undefined ? [] : checkOpenCodeProviders(options.allowed_providers);
    if (providers.length !== 1) throw new AitermError("agent_auth for opencode-machine requires allowed_providers with exactly one provider. Nothing was started.", 2);
    return providers[0];
  };
  // The mode of an existing session is its own; a request naming another mode or file is refused like another root.
  // A broken or foreign record fails later at its usual place, in the usual order.
  let savedAuth: AgentAuthMetadata | null = null;
  try { if (options.session_id !== undefined && options.action !== "start" && options.action !== "logout") savedAuth = loadAuthMetadata(options.session_id, kind); } catch { /* below */ }
  if (savedAuth && tokenFile !== undefined && savedAuth.token_file !== tokenFile)
    throw new AitermError("AGENT_AUTH_LOGIN_REJECTED: The authentication session was started with a different login or token_file.", 2);
  const login = options.action === "start" || options.action === "logout" || !savedAuth ? options.login : savedAuth.login;
  if (claudeRoot && options.session_id !== undefined && options.action !== "start" && options.action !== "logout") {
    const saved = loadAuthMetadata(options.session_id, kind);
    if (saved && (saved.claude_root?.root !== claudeRoot.root || saved.claude_root.selector !== claudeRoot.selector))
      throw new AitermError("AGENT_CONFIGURATION_ROOT_REJECTED: The authentication session was started with a different configuration_root.", 2);
  }
  const rootEnv = (env: NodeJS.ProcessEnv, root = claudeRoot) => root ? withClaudeConfigRoot(env, root) : env;
  const sessionEnv = (session: string, saved: AgentAuthMetadata) => {
    const env = rootEnv(authSessionEnvironment(session, saved.env_vars), saved.claude_root);
    return saved.codex_stage_dir ? { ...env, CODEX_HOME: saved.codex_stage_dir } : env;
  };
  let reloginSafety: AgentAuthResult["relogin_safety"];
  const result = (status: AgentAuthResult["status"], session: string | null, message: string | null,
    pane?: AgentAuthPane, label?: string | null): AgentAuthResult => {
    const receipt: AgentAuthResult = { schema: "aiterm.agent-auth-result.v1", harness: agentHarness(kind), status,
      session_id: session, url: pane?.url ?? null, user_code: pane?.user_code ?? null,
      input_required: pane?.input_required ?? false, message: message ?? pane?.message ?? null,
      ...(kind === "claude" && status === "authenticated" && !login ? { account_label: label ?? null } : {}),
      ...(login ? { login } : {}) };
    if (reloginSafety) receipt.relogin_safety = reloginSafety;
    const terminal = session ? authTerminal(session) : undefined;
    if (terminal) receipt.terminal = terminal;
    receipt.auth_ui = authUi(receipt, pane, session ? readAuthBinding(session, kind) : null);
    return receipt;
  };
  const swept = options.action === "cancel" || options.action === "respond" ? new Set<string>() : sweepAuthSessions();
  if (options.session_id !== undefined && swept.has(options.session_id) && options.action !== "start" && options.action !== "logout")
    return result("blocked", null, "The authentication session expired after 15 minutes of inactivity or the 60-minute limit and was closed. Start with agent_auth start.");
  if (options.action === "respond") return respondAgentAuth(kind, options);
  if (options.action === "input") return inputAgentAuth(kind, options);
  if (options.action === "logout") {
    if (options.session_id !== undefined)
      throw new AitermError("AGENT_AUTH_LOGOUT_REJECTED: session_id cannot be specified for logout.", 2);
    if (kind === "opencode") throw new AitermError("AGENT_AUTH_LOGOUT_REJECTED: logout is not available for opencode-machine. Nothing was run.", 2);
    const cwd = options.cwd ?? process.cwd();
    if (!path.isAbsolute(cwd) || !fs.statSync(cwd).isDirectory()) throw new AitermError("Specify cwd as the absolute path of an existing directory.", 2);
    const bin = resolveAgentBin(kind);
    if (!bin) return result("failed", null, `The official CLI of ${agentLabel(kind)} was not found.`);
    const env = rootEnv(process.env);
    if (kind !== "antigravity") {
      const args = kind === "claude" ? ["auth", "logout"] : ["logout"];
      const ran = await runAgentControlCommand(bin, args, { kind, cwd, env, timeout: 15000, maxBuffer: 64 * 1024, windowsHide: true });
      if (ran.error) return result("failed", null, `Cannot run the official logout of ${agentLabel(kind)}.`);
      const checked = await authStatus(kind, bin, cwd, env);
      if (checked.status === "unauthenticated") return result("blocked", null, checked.message ?? `Logged out of ${agentLabel(kind)}.`);
      if (ran.status !== 0) return result("failed", null, `The official logout of ${agentLabel(kind)} failed.`);
      return result("failed", null, checked.status === "failed" ? checked.message : `Still authenticated after the official logout of ${agentLabel(kind)}.`);
    }
    const before = await authStatus("antigravity", bin, cwd, env);
    if (before.status === "unauthenticated") return result("blocked", null, before.message ?? "Antigravity CLI is already logged out.");
    if (before.status === "failed") return result("failed", null, before.message);
    // agy 1.6.1+ has an official `logout`; only an agy that does not know the subcommand needs the TUI /logout below.
    const direct = await runAgentControlCommand(bin, ["logout"], { kind, cwd, env, timeout: 15000, maxBuffer: 64 * 1024, windowsHide: true });
    const unsupported = !direct.error && direct.status !== 0
      && /unknown (sub)?command|unrecognized (sub)?command|no such (sub)?command|invalid (sub)?command|unknown (argument|option)|unexpected argument|not a valid (sub)?command|usage:/i
        .test(`${direct.stdout ?? ""}\n${direct.stderr ?? ""}`);
    if (!unsupported) {
      const checked = await authStatus("antigravity", bin, cwd, env);
      if (checked.status === "unauthenticated") return result("blocked", null, checked.message ?? "Logged out of Antigravity CLI.");
      return result("failed", null, checked.status === "failed" ? checked.message : "Cannot confirm the Antigravity logout.");
    }
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "aiterm-agy-logout-"));
    let logoutSession: string | null = null;
    try {
      const trusted = [...new Set([tmpDir, fs.realpathSync(tmpDir)])];
      const settings = JSON.stringify({ trustedWorkspaces: trusted });
      [logoutSession] = openSession(null, "bash", []);
      if (tmux("set-option", "-t", logoutSession, "remain-on-exit", "on").code !== 0)
        return result("failed", null, "AGENT_AUTH_PANE_CONFIG_FAILED: Cannot set up exit observation of the logout process.");
      disableAuthLogging(logoutSession);
      if (tmux("resize-window", "-t", logoutSession, "-x", "120", "-y", "60").code !== 0)
        return result("failed", null, "AGENT_AUTH_PANE_CONFIG_FAILED: Cannot set the Antigravity screen size.");
      const cmd = `cd ${shq(paneCwdArgument(tmpDir))} && exec env ${shq(agentBinForPaneShell(bin))} --settings ${shq(settings)}`;
      try { startInAuthPane(logoutSession, cmd, ["120", "60", true]); }
      catch (error) { return result("failed", null, error instanceof Error ? error.message : String(error)); }
      let issued = false;
      const readyDeadline = performance.now() + 15000;
      let afterDeadline = 0;
      while (performance.now() < (issued ? afterDeadline : readyDeadline)) {
        if (!authSessionExists(logoutSession)) break;
        const observed = tmux("display-message", "-p", "-t", logoutSession, "#{pane_dead}\t#{pane_id}");
        if (observed.code !== 0) break;
        const [dead, paneId] = observed.stdout.trim().split("\t");
        if (dead === "1") break;
        const screen = stripControl(captureScreen(logoutSession, 0));
        if (!issued) {
          const readyPane = antigravityAuthPane(screen, tmpDir);
          if (readyPane.ui?.title === "Antigravity re-authentication" && /^%\d+$/.test(paneId ?? "")) {
            issued = true;
            afterDeadline = performance.now() + 15000;
            if (tmux("send-keys", "-t", paneId, "-l", "/logout").code !== 0
              || tmux("send-keys", "-t", paneId, "Enter").code !== 0) break;
          }
        } else {
          const pane = antigravityAuthPane(screen, null);
          if (pane.url || pane.native_input?.kind === "authorization_code"
            || (pane.native_input?.kind === "choice" && /Select login method:/.test(screen))) break;
        }
        await sleep(100);
      }
    } finally {
      if (logoutSession) { try { closeSession(logoutSession); } catch { /* best-effort */ } }
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* best-effort */ }
    }
    const checked = await authStatus("antigravity", bin, cwd, env);
    if (checked.status === "unauthenticated") return result("blocked", null, checked.message ?? "Logged out of Antigravity CLI.");
    return result("failed", null, checked.status === "failed" ? checked.message : "Cannot confirm the Antigravity logout.");
  }
  if (options.action === "cancel") {
    if (!options.session_id) throw new AitermError("AGENT_AUTH_SESSION_REQUIRED: cancel requires session_id.", 2);
    const meta = loadAuthMetadata(options.session_id, kind);
    if (!authSessionExists(options.session_id)) {
      if (meta) discardCodexStage(meta);
      if (meta) withExecutionPreparation(options.session_id, () => fs.unlinkSync(authMetadataPath(options.session_id!)));
      return result("blocked", null, "The authentication session has already ended or been canceled.");
    }
    if (!meta) throw new AitermError("AGENT_AUTH_SESSION_NOT_FOUND: The specified session is not an Aiterm authentication session.", 2);
    closeSession(options.session_id);
    authEchoed.delete(options.session_id);
    discardCodexStage(meta);
    return result("blocked", null, "Canceled the authentication session.");
  }
  let name = options.session_id ?? null;
  let meta: AgentAuthMetadata;
  if (options.action === "start") {
    const cwd = options.cwd ?? process.cwd();
    if (!path.isAbsolute(cwd) || !fs.statSync(cwd).isDirectory()) throw new AitermError("Specify cwd as the absolute path of an existing directory.", 2);
    const bin = resolveAgentBin(kind);
    if (!bin) return result("failed", null, `The official CLI of ${agentLabel(kind)} was not found.`);
    const agyRelogin = kind === "antigravity" && options.relogin === true;
    // Antigravityは古いログインの存在を確かめてから、共有ログアウトの確認を出す。
    const envVars = options.env_vars ?? [];
    if (claudeRoot && envVars.includes("CLAUDE_CONFIG_DIR"))
      throw new AitermError("AGENT_CONFIGURATION_ROOT_REJECTED: CLAUDE_CONFIG_DIR in env_vars and configuration_root cannot be specified together.", 2);
    const provider = kind === "opencode" ? signInProvider() : undefined;
    const before: AgentAuthStatus = (!agyRelogin && options.relogin) || login ? { status: "unauthenticated", message: null } : await authStatus(kind, bin, cwd, rootEnv(process.env), provider, envVars);
    if (before.status === "failed") return result("failed", null, before.message);
    reloginSafety = await reloginSafetyOf(kind, bin, cwd, options.relogin === true ? undefined : before);
    if (!agyRelogin && before.status === "authenticated" && !before.verify_onboarding) return result("authenticated", null, null, undefined, before.account_label);
    // codex login --device-auth wipes auth.json on start: a relogin over a file login runs in a staged CODEX_HOME and swaps on success.
    const codexReal = kind === "codex" && options.relogin === true ? path.resolve(process.env.CODEX_HOME || realCodexHome()) : null;
    const staged = codexReal !== null && (() => { try { return fs.lstatSync(path.join(codexReal, "auth.json")).isFile(); } catch { return false; } })();
    [name] = openSession(name, "bash", envVars);
    meta = { kind, bin, cwd, created_at: new Date().toISOString(), phase: before.status === "authenticated" ? "onboarding" : "login",
      ...(staged ? { codex_stage_dir: path.join(codexReal!, `${CODEX_STAGE_PREFIX}${name}`), codex_real_home: codexReal! } : {}),
      env_vars: envVars.filter(key => process.env[key] !== undefined), ...(provider ? { provider } : {}), ...(claudeRoot ? { claude_root: claudeRoot } : {}),
      ...(login ? { login, token_file: tokenFile } : {}),
      ...(agyRelogin && before.status === "authenticated" ? { antigravity_relogin: "confirm" as const } : {}) };
    try {
      const kept = tmux("set-option", "-t", name, "remain-on-exit", "on");
      if (kept.code !== 0) throw new AitermError("AGENT_AUTH_PANE_CONFIG_FAILED: Could not set up exit observation for the authentication process.", 2);
      disableAuthLogging(name);
      resizeAuthPane(name, authPaneSize(meta));
      writeAuthActivity(name, { last_activity_at: meta.created_at });
      if (meta.codex_stage_dir) {
        fs.mkdirSync(meta.codex_stage_dir, { mode: 0o700 });
        fs.chmodSync(meta.codex_stage_dir, 0o700);
        const config = path.join(meta.codex_real_home!, "config.toml");
        if (fs.existsSync(config)) fs.copyFileSync(config, path.join(meta.codex_stage_dir, "config.toml"));
      }
      meta.launch_id = randomBytes(16).toString("hex");
      if (hasExecutionCreationScope()) {
        meta.execution_native = executionCreatedNativeBinding(name);
      }
      withExecutionPreparation(name, () => writeJson0600(authMetadataPath(name!), meta));
      if (meta.launch_id && hasExecutionCreationScope()) bindExecutionCreatedLaunch({ session_id: name, launch_id: meta.launch_id });
      launchAuthProcess(name, meta);
    } catch (error) { closeSession(name); discardCodexStage(meta); throw error; }
  } else if (!name) {
    const cwd = options.cwd ?? process.cwd();
    if (!path.isAbsolute(cwd) || !fs.statSync(cwd).isDirectory()) throw new AitermError("Specify cwd as the absolute path of an existing directory.", 2);
    const bin = resolveAgentBin(kind);
    if (!bin) return result("failed", null, `The official CLI for ${agentLabel(kind)} was not found.`);
    if (tokenFile) return claudeOauthTokenPresent(tokenFile) ? result("authenticated", null, null)
      : result("blocked", null, "token_file is missing. Start with agent_auth start.");
    const checked = await authStatus(kind, bin, cwd, rootEnv(process.env), kind === "opencode" ? signInProvider() : undefined, options.env_vars);
    reloginSafety = await reloginSafetyOf(kind, bin, cwd, checked);
    return result(checked.status === "authenticated" ? "authenticated" : checked.status === "failed" ? "failed" : "blocked",
      null, checked.message ?? (checked.status === "unauthenticated" ? "Official CLI authentication is required. Start with agent_auth start." : null),
      undefined, checked.account_label);
  } else {
    const loaded = loadAuthMetadata(name, kind);
    if (!authSessionExists(name)) {
      if (loaded) discardCodexStage(loaded);
      return result("failed", null, "The authentication session was lost. Start with agent_auth start.");
    }
    if (!loaded) throw new AitermError("AGENT_AUTH_SESSION_NOT_FOUND: The specified session is not an Aiterm authentication session.", 2);
    meta = loaded;
    touchAuthActivity(name);
  }
  const session = name as string;
  // The staged Codex login is promoted only on a verified authenticated result, and dropped on any end without one.
  const res: typeof result = (...a) => {
    const r = result(...a);
    if (!meta.codex_stage_dir) return r;
    if (r.status === "authenticated") { const failure = promoteCodexStage(meta, session); return failure ? result("failed", null, failure) : r; }
    if (r.status === "failed" || r.status === "blocked") discardCodexStage(meta);
    return r;
  };
  const exitDeadline = performance.now() + 3000;
  const deadline = options.action === "start" ? exitDeadline : performance.now();
  // The record as the file had it: other calls of this process run while an official status is awaited.
  const record = loadAuthMetadata(session, kind);
  let pendingExit = false;
  // These answers go through result(): res() would drop the staged login of a newer session with this name.
  const movedRefusal = (): AgentAuthResult | null => {
    const unconfirmed = pendingExit ? " The original exit state is unconfirmed." : "";
    const current = authSessionExists(session) ? loadAuthMetadata(session, kind) : null;
    if (!current) return result("failed", null, "The authentication session was lost." + unconfirmed);
    if ((current.launch_id ?? null) !== (record?.launch_id ?? null)) return result("failed", null, "The authentication session generation changed." + unconfirmed);
    return isDeepStrictEqual(current, record) ? null : result("waiting", session, null);
  };
  const pendingExitRefusal = (): AgentAuthResult | null => pendingExit ? movedRefusal() : null;
  for (;;) {
    if (!authSessionExists(session)) return res("failed", null, "The authentication session was lost. Start with agent_auth start.");
    const beforeExitRead = pendingExitRefusal();
    if (beforeExitRead) return beforeExitRead;
    const observePane = () => tmux("display-message", "-p", "-t", session,
      "#{pane_dead}\t#{pane_dead_status}\t#{pane_dead_signal}\t#{pid}\t#{session_id}\t#{pane_id}");
    const observed = observePane();
    if (observed.code !== 0) return res("failed", session, "Could not get the exit state of the authentication process.");
    const [dead, exit, signal, , , paneId] = observed.stdout.trim().split("\t");
    const screen = stripControl(captureScreen(session, 0));
    const pane = authPane(meta, screen);
    let token = meta.login ? claudeOauthToken(screen) : null;
    // While the CLI still runs, take the token only when a second look shows the same one (no half-drawn line).
    if (token && dead === "0") { await sleep(200); if (claudeOauthToken(stripControl(captureScreen(session, 0))) !== token) token = null; }
    if (token) {
      const tokenRefusal = pendingExitRefusal();
      if (tokenRefusal) return tokenRefusal;
      writeClaudeOauthToken(meta.token_file!, token);
      withExecutionPreparation(session, () => { meta.token_written = true; writeJson0600(authMetadataPath(session), meta); });
      // The token was only on this pane: clear its history and screen, leaving a dead pane that exited 0.
      const wiped = tmux("clear-history", "-t", session).code === 0
        && tmux("respawn-pane", "-k", "-t", session, ...(isWin ? ["--", helperExecutable("cmd.exe"), "/d", "/c", "exit 0"] : ["/bin/sh", "-c", "exit 0"])).code === 0;
      if (!wiped) closeSession(session);
      return res("authenticated", wiped ? session : null, null);
    }
    const afterExitRead = pendingExitRefusal();
    if (afterExitRead) return afterExitRead;
    if (pendingExit && dead === "0") return res("failed", null, "The authentication process was replaced during exit observation. The original exit state is unconfirmed.");
    const agySignIn = dead === "0" && (pane.url || pane.native_input?.kind === "authorization_code"
      || pane.native_input?.kind === "choice" && /Select login method:/.test(screen));
    if (meta.antigravity_relogin && (agySignIn || meta.antigravity_relogin === "issued" && dead === "1" && exit === "0")) {
      const before = loadAuthMetadata(session, kind);
      if (!before || before.launch_id !== meta.launch_id || before.antigravity_relogin !== meta.antigravity_relogin)
        return res("waiting", session, null);
      // Read before the file lock: another call of this process that met the lock would be told that it is stale.
      const checked = await authStatus(kind, before.bin, before.cwd, sessionEnv(session, before));
      const moved = movedRefusal();
      if (moved) return moved;
      const release = acquireSessionSendFileLock(session);
      try {
        const current = loadAuthMetadata(session, kind);
        if (!current || !isDeepStrictEqual(current, before)) return res("waiting", session, null);
        if (checked.status !== "unauthenticated") return res("failed", session,
          "Could not confirm the Antigravity logout. Nothing was resent.");
        const rechecked = observePane();
        if (!isDeepStrictEqual(loadAuthMetadata(session, kind), current) || rechecked.code !== 0 || rechecked.stdout !== observed.stdout
          || !/^%\d+$/.test(paneId ?? ""))
          return res("failed", null, "The authentication session generation changed.");
        delete current.antigravity_relogin;
        current.phase = "login";
        withExecutionPreparation(session, () => writeJson0600(authMetadataPath(session), current));
        if (dead === "0") return pane.input_required ? res("blocked", session, null, pane) : res("waiting", session, null, pane);
        const reauthFailed = "Could not start the official CLI for re-authentication.";
        if (isWin) {
          try { launchAuthProcess(session, current); }
          catch { return res("failed", session, reauthFailed); }
        } else if (tmux("respawn-pane", "-t", paneId, "/bin/sh", "-c", authProcessCommand(current)).code !== 0)
          return res("failed", session, reauthFailed);
        return res("waiting", session, null);
      } finally { release(); }
    }
    if (dead === "1") {
      // tmux can close the PTY before waitpid publishes either status or signal.
      if (!exit && !signal && performance.now() < exitDeadline) { pendingExit = true; await sleep(100); continue; }
      // psmux reports signal 0 for an ordinary exit; tmux leaves the field empty.
      if (signal && signal !== "0") return res("failed", session, `The official authentication process exited on a signal (signal=${/^[A-Z0-9]+$/.test(signal) ? signal : "unknown"}).`);
      if (exit !== "0") return res("failed", session, `The official authentication process failed (exit=${/^\d+$/.test(exit ?? "") ? exit : "unknown"}).`);
      if (meta.antigravity_relogin) return res("failed", session, "Could not start Antigravity re-authentication.");
      if (meta.login) return meta.token_written && claudeOauthTokenPresent(meta.token_file!) ? res("authenticated", session, null)
        : res("failed", session, "The official CLI exited, but the token could not be confirmed. token_file was not changed.");
      const checked = await authStatus(kind, meta.bin, meta.cwd, sessionEnv(session, meta), meta.provider, meta.env_vars);
      const moved = movedRefusal();
      if (moved) return moved;
      if (checked.status === "failed") return res("failed", session, checked.message);
      if (checked.status === "unauthenticated") return res("failed", session, "The official authentication process exited, but the official status is unauthenticated.");
      if (!checked.verify_onboarding) return res("authenticated", session, null, undefined, checked.account_label);
      if (meta.phase === "onboarding") return res("blocked", session, "Could not confirm that the official CLI's first-run onboarding completed.");
      withExecutionPreparation(session, () => {
        meta.phase = "onboarding";
        writeJson0600(authMetadataPath(session), meta);
      });
      // Windows needs no fresh shell first: launchAuthProcess itself replaces the pane's process.
      const restartFailed = "Could not start the official CLI's first-run onboarding.";
      if (!isWin && tmux("respawn-pane", "-k", "-t", session, ...paneCommandArgs(resolveWinPaneShell("bash"))).code !== 0)
        return res("failed", session, restartFailed);
      try { launchAuthProcess(session, meta); }
      catch { return res("failed", session, restartFailed); }
      return res("waiting", session, "Checking the official CLI's first-run onboarding.");
    }
    if (dead !== "0") return res("failed", session, "Unrecognized format of the authentication process liveness state.");
    if (pane.failed) return res("failed", session, null, pane);
    if (pane.onboarding_complete && meta.antigravity_relogin === "confirm") {
      return res("blocked", session, pane.message ?? "Could not confirm the Antigravity input box. Check the official CLI screen.", pane);
    }
    if (pane.onboarding_complete && !meta.antigravity_relogin) {
      const checked = await authStatus(kind, meta.bin, meta.cwd, sessionEnv(session, meta), meta.provider, meta.env_vars);
      const moved = movedRefusal();
      if (moved) return moved;
      if (checked.status === "authenticated") return res("authenticated", session, null, undefined, checked.account_label);
      return res("failed", session, checked.message ?? "The official CLI status is unauthenticated.");
    }
    if (pane.input_required) return res("blocked", session, null, pane);
    if (pane.url || performance.now() >= deadline) return res("waiting", session, null, pane);
    await sleep(100);
  }
}

/**
 * harnessが今返すmodelとreasoning effortの候補（agent_models）。各harnessの公式の一覧を読むだけで、
 * promptもturnも送らない。取得不能・形式異常はfallbackせずエラーにする。
 */
export async function listAgentModels(
  kind: AgentKind,
  options: { cwd?: string | null; include_hidden?: boolean; configuration_root?: string; claude_login?: string; allowed_providers?: string[]; env_vars?: string[] } = {},
): Promise<AgentModelCatalog> {
  if ((options.allowed_providers !== undefined || options.env_vars !== undefined) && kind !== "opencode")
    throw new AitermError("allowed_providers and env_vars can only be used with the opencode-machine harness", 2);
  const providers = options.allowed_providers === undefined ? undefined : checkOpenCodeProviders(options.allowed_providers);
  if ((options.configuration_root !== undefined || options.claude_login !== undefined) && kind !== "claude")
    throw new AitermError("AGENT_CONFIGURATION_ROOT_REJECTED: configuration_root and claude_login can only be used with the claude-code harness.", 2);
  const rooted = options.configuration_root === undefined ? process.env
    : withClaudeConfigRoot(process.env, resolveClaudeConfigurationRoot(options.configuration_root));
  const claudeEnv = options.claude_login === undefined ? rooted : withClaudeSlotLogin(rooted, options.claude_login, options.configuration_root !== undefined);
  const cwd = options.cwd ?? process.cwd();
  if (!path.isAbsolute(cwd)) throw new AitermError("Specify cwd as an absolute path", 2);
  if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) throw new AitermError(`cwd not found: ${cwd}`, 2);
  const bin = resolveAgentBin(kind);
  if (!bin) throw catalogUnavailable(agentLabel(kind), `The CLI for ${agentLabel(kind)} was not found`);
  switch (kind) {
    case "claude": return claudeModelChoices(bin, cwd, claudeEnv);
    case "codex": return codexModelChoices(bin, options.include_hidden === true);
    case "grok": return grokModelChoices(bin, cwd);
    case "cursor": return cursorModelChoices(bin, cwd);
    case "antigravity": return antigravityModelChoices(bin, cwd);
    case "opencode": return openCodeModelChoices(bin, cwd, providers, options.env_vars ?? []);
  }
}

async function inspectAgentIdleSettings(name: string, meta: AgentMetadata, expected: IdleSettings): Promise<boolean> {
  // A machine seat has no menu: a slash command typed here would reach the model as a user message.
  if (isMachineSeat(meta) || !readAgentResumeNative(meta)) return false;
  const live = observeNativeSession(name, undefined, false, await readProcessTableAhead());
  if (live.state !== "idle" || live.reason !== "composer_ready" || live.harness_alive !== true) return false;
  return withAgentResumeTarget(meta, () => inspectIdleSettings(meta.kind, expected, {
    screen: () => captureScreen(name, AGENT_TUI_READY_LINES),
    command: text => sendAgentPromptText(name, text),
    text: text => { send(name, text, { enter: false, force: true, raw: true, mark: false, rtk: false, preserveAgentOperation: true }); },
    key: (...keys) => sendMenuChoice(name, ...keys),
    ready: async () => (await waitAgentTuiReady(name, meta, AGENT_TUI_READY_TIMEOUT_MS, { selectSteer: screen => isAgentTuiBusy(meta.kind, screen) })).ready,
  }));
}

export async function __testInspectAgentIdleSettings(name: string): Promise<boolean> {
  return withAgentSendLock(name, async () => {
    const meta = loadAgentMetadata(name), template = readAgentResumeTemplate(meta);
    return !!template && typeof meta.fast === "boolean" && inspectAgentIdleSettings(name, meta, { ...template, fast: meta.fast });
  });
}


// ===================== ファスト（高速の応答）の切り替え（ADR 0114） =====================
// 席は必ず通常の速度で起こす。fast: true は、通常で起こしてから、その席で切り替える（Claude Code・Codex）。
// CursorとGrokはfastが別のmodel IDなので、起動時のIDをfast版にする。
// harnessの切り替えの命令は利用者の既定も書き換えるので（Cursorを除く）、切り替えの直前の値へ戻す。
// 読む→切り替える→戻すは、設定fileごとの鍵（withUserConfigLock）で、同じ端末の全てのAitermの間で1つずつにする。

const CLAUDE_FAST_RESULT_TIMEOUT_MS = 20_000;
const CODEX_FAST_OFFER_TIMEOUT_MS = 3_000;
const CODEX_FAST_NOTICE_TIMEOUT_MS = 8_000;
const CURSOR_FAST_ROW_TIMEOUT_MS = 3_000;
// Grokは起動して1秒もせずに既定を書く（1.0.50の記録で、起動完了の直後）。書かない時（同じ値、古い版）に起動を長く待たせない。
const LAUNCH_DEFAULT_WAIT_MS = 8_000;
// 既定が必ず書かれる見込みの時に、書かれるのを待つ上限（Cursorは、遅い起動で入力待ちの数秒後に書く）。
const LAUNCH_DEFAULT_MUST_WRITE_WAIT_MS = 25_000;
const LAUNCH_ALIVE_CHECK_MS = 1_000;

export interface AgentFastLaunchResult {
  /** 起こした後の、席の実際の状態 */
  fast: boolean;
  /** fastを頼まれたが、通常の速度で起こした時の訳 */
  fast_error: FastModeFailure | null;
}

interface LaunchFastPlan {
  /** harnessへ渡すmodel ID。Grokはfast版のIDへ替える。ほかは渡されたまま。 */
  model: string | null;
  /** Cursorの起動のIDへ -fast を付ける */
  cursor_fast: boolean;
  /** 起こした直後の席の状態（席の控えへ書く） */
  state: boolean;
  /** 通常で起こしてから、その席で切り替える（Claude Code・Codex） */
  switch_after_ready: boolean;
  /** 起動は続けるが、fastへは出来ない訳（アカウントの都合） */
  fast_error: FastModeFailure | null;
}

const GROK_FAST_CATALOG_RETRY_MS = 1_500;
const GROK_MODEL_SWITCH_TIMEOUT_MS = 10_000;

/**
 * Grokの一覧（fast版の対を読むため）。Grokは、しばらく聞かれていないと最初の答えにfast版が入っていない事がある
 * （Windowsの1.0.50で見た。直後の聞き直しには入っている）。そのmodelのfast版が見えない時は、少し置いて1度だけ聞き直す。
 */
async function grokCatalogForFast(bin: string, cwd: string, base: string): Promise<AgentModelCatalog> {
  const first = await grokModelChoices(bin, cwd);
  if (first.fast_ids?.[base]) return first;
  await sleep(GROK_FAST_CATALOG_RETRY_MS);
  return grokModelChoices(bin, cwd);
}

/** modelへ直に書かれたIDが、fast版のIDか（fastが別のmodel IDのharnessだけ）。 */
function modelIsFastVariant(kind: AgentKind, model: string | null): boolean {
  if (!model) return false;
  if (kind === "cursor") return cursorModelIsFastVariant(model);
  // Grokのfast版は一覧の表示名で対にする（grokFastVariants）。起動の前は一覧を引かずに済むよう、IDの末尾で見る。
  if (kind === "grok") return /-fast$/.test(model);
  return false;
}

/** Claude Codeの席のmodelがfastへ切り替えられるかを、一覧で確かめる。使えない時は断る。 */
async function assertClaudeFastSupported(bin: string, cwd: string, model: string | null, untouched: string, env = process.env): Promise<FastModeFailure | null> {
  const catalog = await claudeModelChoices(bin, cwd, env);
  const key = model ?? "default";
  if (!catalog.fast_ids?.[key]) {
    throw new FastModeError("FAST_MODE_NOT_SUPPORTED",
      `Claude Code ${key} does not support fast (supported: ${Object.keys(catalog.fast_ids ?? {}).join(", ") || "none"}). ${untouched}`);
  }
  return catalog.fast_unavailable ?? null;
}

/** Codexの席のmodel（省略時は利用者のconfig、無ければ一覧の既定）がfastへ切り替えられるかを、一覧で確かめる。 */
async function assertCodexFastSupported(bin: string, codexHome: string, model: string | null, untouched: string, env = process.env): Promise<void> {
  const catalog = await codexModelChoices(bin, true, codexHome, env);
  const effective = model ?? readCodexConfigPins(path.join(codexHome, "config.toml")).model.value ?? catalog.default_model;
  if (!effective || !catalog.fast_ids?.[effective]) {
    throw new FastModeError("FAST_MODE_NOT_SUPPORTED",
      `Codex ${effective ?? "(could not identify the model)"} does not support fast (supported: ${Object.keys(catalog.fast_ids ?? {}).join(", ") || "none"}). ${untouched}`);
  }
}

/** 起動の前の確かめ。設定の誤り（対応していないmodel、IDとの食い違い）はここで断り、席を作らない。 */
async function planLaunchFast(
  kind: AgentKind,
  o: { model: string | null; effort: string | null; fast: boolean | null; cwd: string | null },
): Promise<LaunchFastPlan> {
  const variant = modelIsFastVariant(kind, o.model);
  const plan: LaunchFastPlan = { model: o.model, cursor_fast: false, state: variant, switch_after_ready: false, fast_error: null };
  if (o.fast === false && variant) {
    throw new FastModeError("FAST_MODE_MODEL_CONFLICT",
      `model=${o.model} is a fast-version ID, but fast: false was passed. Pass the original model ID or omit fast. Nothing was launched.`);
  }
  if (o.fast !== true || variant) return plan;
  const untouched = "Nothing was launched.";
  const bin = resolveAgentBin(kind);
  // CLIが無い時は、後の起動が同じ訳で断る。ここでは先へ進める。
  if (!bin) return plan;
  const cwd = o.cwd ?? process.cwd();
  if (kind === "claude") {
    plan.fast_error = await assertClaudeFastSupported(bin, cwd, o.model, untouched);
    plan.switch_after_ready = plan.fast_error === null;
    return plan;
  }
  if (kind === "codex") {
    await assertCodexFastSupported(bin, realCodexHome(), o.model, untouched);
    plan.switch_after_ready = true;
    return plan;
  }
  if (kind === "cursor") {
    if (!o.model) {
      throw new FastModeError("FAST_MODE_NOT_SUPPORTED", `Cursor fast is per model. Specify model. ${untouched}`);
    }
    await assertCursorModelAvailable(bin, cwd, o.model, o.effort, true);
    return { ...plan, cursor_fast: true, state: true };
  }
  if (kind === "antigravity") throw new FastModeError("FAST_MODE_NOT_SUPPORTED", "Antigravity CLI has no official contract for switching to low-latency fast (/boost is a different execution mode). Nothing was launched.");
  if (kind === "opencode") throw new FastModeError("FAST_MODE_NOT_SUPPORTED", "OpenCode has no fast switch. Nothing was launched.");
  const base = o.model ?? GROK_MODEL_DEFAULTS[kind];
  const catalog = await grokCatalogForFast(bin, cwd, base);
  const fastId = catalog.fast_ids?.[base];
  if (!fastId) {
    throw new FastModeError("FAST_MODE_NOT_SUPPORTED",
      `Grok ${base} has no fast-version model (models with a fast version: ${Object.keys(catalog.fast_ids ?? {}).join(", ") || "none"}). ${untouched}`);
  }
  return { ...plan, model: fastId, state: true };
}


/**
 * 起動の --model の値を利用者の既定へ書くharness（Grok 1.0.50。Cursorは、既定のmodelを設定に持つ端末）を起こす。
 * 鍵を取り、起動の直前の中身を読み、起こして、既定が書かれるのを待ってから、直前の値へ戻す。
 * - written: 起動の直前の中身と今の中身で、既定の項目が変わったか（harnessは起動時に、既定と関係の無い控えも書く。fileの変化だけでは見ない）。
 * - mustWrite: この起動で、既定が必ず書かれる見込みか。trueなら、入力待ちになっても書かれるまで待つ（遅い起動では、入力待ちの後に書かれる）。
 */
async function launchKeepingUserDefaults<T extends [string, string]>(
  configPath: string,
  o: {
    restore: (before: Buffer | null) => void;
    written: (before: Buffer | null, now: Buffer | null) => boolean;
    mustWrite: (before: Buffer | null) => boolean;
    ready: (screen: string) => boolean;
  },
  launch: () => T | Promise<T>,
): Promise<T> {
  return withUserConfigLock(configPath, async () => {
    const before = readFileOrNull(configPath);
    const mustWrite = o.mustWrite(before);
    const launched = await launch();
    const started = performance.now();
    const deadline = started + (mustWrite ? LAUNCH_DEFAULT_MUST_WRITE_WAIT_MS : LAUNCH_DEFAULT_WAIT_MS);
    let aliveCheckedAt = started;
    do {
      await sleep(150);
      if (o.written(before, readFileOrNull(configPath))) break;
      if (!sessionExists(launched[0])) break;
      // 書かれる見込みが無い時は、入力待ちになった所で戻しへ進む（書かない端末・同じ値の時）。
      if (!mustWrite && o.ready(captureScreen(launched[0], AGENT_TUI_READY_LINES))) break;
      // harnessのprocessがもう居ない（起動に失敗した等）なら、書かれる事は無い。
      if (performance.now() - aliveCheckedAt >= LAUNCH_ALIVE_CHECK_MS) {
        aliveCheckedAt = performance.now();
        if (observeSession(launched[0], undefined, await readProcessTableAhead()).harness_alive === false) break;
      }
    } while (performance.now() < deadline);
    await restoreUserDefaults(() => o.restore(before));
    return launched;
  });
}

function parseJsonObject(body: Buffer | null): Record<string, unknown> | null {
  if (body === null) return null;
  try {
    const value = JSON.parse(body.toString("utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

/** Cursorのcli-config.jsonで、既定のmodelの項目（CURSOR_DEFAULT_MODEL_KEYS）が、前の中身から変わったか。 */
function cursorDefaultsWritten(before: Buffer | null, now: Buffer | null): boolean {
  const previous = parseJsonObject(before), current = parseJsonObject(now);
  if (current === null) return false;
  return CURSOR_DEFAULT_MODEL_KEYS.some((key) => !isDeepStrictEqual(previous?.[key], current[key]));
}

/** Grokのconfig.tomlで、[models] の既定（default・default_reasoning_effort）が、前の中身から変わったか。 */
function grokDefaultsWritten(before: Buffer | null, now: Buffer | null): boolean {
  if (now === null) return false;
  const previous = grokModelDefaultsFromBody(before === null ? null : before.toString("utf8"));
  const current = grokModelDefaultsFromBody(now.toString("utf8"));
  return (["default", "default_reasoning_effort"] as const).some((key) =>
    previous[key].present !== current[key].present || previous[key].value !== current[key].value);
}

const grokUserConfigPath = (grokHome: string): string => path.join(grokHome, "config.toml");
const restoreGrokDefaults = (configPath: string) => (before: Buffer | null): void =>
  restoreGrokModelDefaults(configPath, grokModelDefaultsFromBody(before === null ? null : before.toString("utf8")));
const restoreCursorDefaults = (configPath: string) => (before: Buffer | null): void => {
  // 前はfileが無かった時は、Cursorが作った物をそのまま残す（既定を持たない端末に、消す項目は無い）。
  if (before !== null) restoreJsonSetting(configPath, before, CURSOR_DEFAULT_MODEL_KEYS);
};

function recordAgentFast(meta: AgentMetadata, fast: boolean): void {
  withExecutionPreparation(meta.aiterm_session, () => {
    meta.fast = fast;
    writeAgentMetadata(meta);
  });
}

/** 動いている席のfastを切り替える。返りは切り替えた後の状態。席は入力待ちである事（呼び手が確かめる）。 */
async function switchAgentFast(name: string, meta: AgentMetadata, target: boolean, verified = false): Promise<boolean> {
  if (meta.kind === "antigravity") {
    if (target) throw new FastModeError("FAST_MODE_NOT_SUPPORTED", "Antigravity CLI has no official contract for switching to low-latency fast (/boost is a different execution mode)");
    recordAgentFast(meta, false); return false;
  }
  if (isClaudeMachine(meta)) {
    await configureClaudeMachineSeat(name, { model: null, effort: null, fast: target });
    recordAgentFast(meta, target);
    return target;
  }
  if (isCodexMachine(meta)) {
    const answer = await codexControlRequest(meta, { subtype: "set_overrides", serviceTier: target ? "priority" : "default" });
    if (answer.ok !== true) throw new FastModeError("FAST_MODE_UNCONFIRMED", `The Codex machine host did not accept the fast setting.`);
    recordAgentFast(meta, target);
    return target;
  }
  if (isCursorMachine(meta)) {
    const state = readAcpMachineState(meta);
    const rawModel = meta.model ?? state?.current?.model ?? state?.started?.model ?? null;
    const baseModel = rawModel ? rawModel.replace(/-fast$/, "") : null;
    if (!baseModel) {
      if (target) throw new FastModeError("FAST_MODE_UNCONFIRMED", "Could not confirm the current model of the Cursor machine seat.");
      recordAgentFast(meta, false); return false;
    }
    const modelArg = cursorModelArgument(baseModel, null, target)!;
    const offset = fs.statSync(agentAcpMachineFilePath(name, meta.launch_id, "stream")).size;
    const [item] = appendAcpInput(meta, [{ type: "control", request: { subtype: "set_model", modelId: modelArg } }]);
    const answer = await waitAcpControlReply(meta, item.request_id!, offset);
    if (answer.ok !== true) throw new FastModeError("FAST_MODE_UNCONFIRMED", "Cursor ACP did not accept the fast setting.");
    recordAgentFast(meta, target);
    return target;
  }
  if (isGrokMachine(meta)) {
    const bin = meta.agent_executable ?? resolveAgentBin("grok");
    const state = readAcpMachineState(meta);
    const currentModel = meta.model ?? state?.current?.model ?? state?.started?.model ?? null;
    if (bin && currentModel) {
      const fastIds = (await grokCatalogForFast(bin, meta.cwd ?? process.cwd(), currentModel)).fast_ids ?? {};
      const nextModel = target
        ? (modelIsFastVariant("grok", currentModel) ? currentModel : fastIds[currentModel] ?? null)
        : (Object.entries(fastIds).find(([, fastId]) => fastId === currentModel)?.[0] ?? currentModel);
      if (!nextModel) throw new FastModeError("FAST_MODE_NOT_SUPPORTED", `Grok ${currentModel} has no fast-version model.`);
      if (nextModel !== (state?.current?.model ?? state?.started?.model)) {
        const configIds = state?.started?.config_option_ids ?? [];
        const request: Record<string, unknown> = configIds.includes("model")
          ? { subtype: "set_config_option", configId: "model", value: nextModel }
          : { subtype: "set_model", modelId: nextModel };
        const offset = fs.statSync(agentAcpMachineFilePath(name, meta.launch_id, "stream")).size;
        const [item] = appendAcpInput(meta, [{ type: "control", request }]);
        const answer = await waitAcpControlReply(meta, item.request_id!, offset);
        if (answer.ok !== true) throw new FastModeError("FAST_MODE_UNCONFIRMED", "Grok ACP did not accept the fast setting.");
      }
    }
    recordAgentFast(meta, target);
    return target;
  }
  const state = meta.kind === "claude" ? await switchClaudeFast(name, meta, target, verified)
    : meta.kind === "codex" ? await switchCodexFast(name, meta, target, verified)
    : meta.kind === "cursor" ? await switchCursorFast(name, meta, target)
    : await switchGrokFast(name, meta, target);
  recordAgentFast(meta, state);
  return state;
}

/**
 * opusplan is in Claude Code's /model picker only while the seat already runs it (2.1.325), so `/model opusplan` switches
 * first. Claude Code also saves it as the user's default; the root's `model` goes back to its value before, as for fast
 * (model-configuration.md). The picker step after this selects the now-shown row for this session only.
 */
async function switchClaudeOpusPlan(name: string, meta: AgentMetadata, beforeChange: () => void): Promise<void> {
  const settings = path.join(meta.claude_home ?? claudeConfigDir(), "settings.json");
  beforeChange();
  const ui = agentModelUi(name);
  const seen = await keepingUserDefaults(settings, (before) => { restoreJsonSetting(settings, before, "model"); }, async () => {
    await sendAgentPromptText(name, "/model opusplan");
    const deadline = performance.now() + CLAUDE_FAST_RESULT_TIMEOUT_MS;
    let answered = false;
    do {
      await sleep(150);
      const screen = ui.screen();
      const confirm = claudeModelSwitchConfirm(screen);
      // A seat with a cached conversation asks "Switch model?" first: answer Yes once, as the picker path does.
      if (confirm === "yes_selected" && !answered) { answered = true; ui.key("Enter"); }
      if (confirm) continue;
      const result = claudeModelSwitchResult(screen);
      if (result) return result;
    } while (performance.now() < deadline);
    return null;
  });
  if (!seen) {
    // Close what is still open (the switch question, or a screen Aiterm cannot read) so the seat takes the next input.
    for (let i = 0; i < 3; i++) {
      const screen = ui.screen();
      if (!claudeModelSwitchConfirm(screen) && !claudeModelPicker(screen) && claudePaneObservation(screen).state !== "unknown") break;
      ui.key("Escape");
      await sleep(300);
    }
    const error = new AitermError(`CLAUDE_MODEL_SWITCH_UNCONFIRMED vendor=claude session=${name}\nSent /model opusplan to Claude Code, but could not confirm the result line. The model may have changed. Do not resend.`, 2);
    error.configureRefusal = { code: "CLAUDE_MODEL_SWITCH_UNCONFIRMED", relaunch: false, selection_excluded: false };
    throw error;
  }
  const ready = await waitAgentTuiReady(name, meta, AGENT_TUI_READY_TIMEOUT_MS);
  if (seen.scope !== "saved_as_default" && seen.scope !== "session_only")
    throw new AitermError(`CLAUDE_MODEL_SWITCH_REFUSED vendor=claude session=${name}\nClaude Code did not switch the model (${seen.line}).`, 2);
  if (!ready.ready) throw new AitermError("Could not confirm that the Claude model change completed", 2);
}

async function switchClaudeFast(name: string, meta: AgentMetadata, target: boolean, verified = false): Promise<boolean> {
  // もう通常の速度なら何も打たない（/fast off は、もう off でも利用者の設定を書き直す）。
  if (!target && meta.fast !== true && !claudeFastIndicatorShown(captureScreen(name, AGENT_TUI_READY_LINES))) return false;
  const untouched = "The seat's speed was not changed.";
  if (target && !verified) {
    // 対応していないmodelで /fast on を打つと、Claude Codeは勝手にOpusへ替える。送る前に一覧で確かめる。
    const bin = meta.agent_executable ?? resolveAgentBin("claude");
    if (!bin) throw new FastModeError("FAST_MODE_UNCONFIRMED", `The Claude Code CLI was not found, so fast support could not be checked. ${untouched}`);
    if (meta.model === undefined) {
      throw new FastModeError("FAST_MODE_UNCONFIRMED",
        `There is no record of this seat's model (the seat was started by an earlier version of Aiterm), so fast support could not be checked. Pass model to agent_configure as well. ${untouched}`);
    }
    const unavailable = await assertClaudeFastSupported(bin, meta.cwd ?? process.cwd(), meta.model, untouched,
      { ...process.env, CLAUDE_CONFIG_DIR: meta.claude_home ?? claudeConfigDir() });
    if (unavailable) throw new FastModeError("FAST_MODE_UNAVAILABLE", `${unavailable.message.replace(/^FAST_MODE_UNAVAILABLE: /, "")} ${untouched}`);
  }
  const settings = path.join(meta.claude_home ?? claudeConfigDir(), "settings.json");
  // Claude Codeは結果の行を出す前に、利用者の設定へ fastMode を書く（on は true、off は項目を消す）。切り替えの前の値へ戻す。
  const seen = await keepingUserDefaults(settings, (before) => { restoreJsonSetting(settings, before, "fastMode"); }, async () => {
    const beforeScreen = captureScreen(name, AGENT_TUI_READY_LINES);
    await sendAgentPromptText(name, target ? "/fast on" : "/fast off");
    const deadline = performance.now() + CLAUDE_FAST_RESULT_TIMEOUT_MS;
    let result = null;
    do {
      await sleep(150);
      result = claudeFastResult(beforeScreen, captureScreen(name, AGENT_TUI_READY_LINES));
    } while (!result && performance.now() < deadline);
    return result;
  });
  await waitAgentTuiReady(name, meta, AGENT_TUI_READY_TIMEOUT_MS);
  if (!seen) {
    throw new FastModeError("FAST_MODE_UNCONFIRMED",
      `Sent ${target ? "/fast on" : "/fast off"} to Claude Code, but could not confirm the result line. The seat's speed may have changed.`);
  }
  if (seen.state === "unavailable") throw new FastModeError("FAST_MODE_UNAVAILABLE", `Claude Code: ${seen.line}. ${untouched}`);
  if (seen.state === "unchanged") throw new FastModeError("FAST_MODE_UNCONFIRMED", `Claude Code: ${seen.line}`);
  if ((seen.state === "on") !== target) {
    throw new FastModeError("FAST_MODE_UNCONFIRMED", `Claude Code's result line does not match the requested direction (${seen.line}).`);
  }
  return target;
}

/** Codexの入力欄で `/fast` を1回打つ（入り切りの交互）。返りは、切り替えた後にfastかどうか。 */
async function toggleCodexFast(name: string): Promise<boolean> {
  const before = codexServiceTierNotices(captureScreen(name, AGENT_TUI_READY_LINES));
  send(name, "/fast", { enter: false, force: true, raw: false, mark: false, rtk: false, preserveAgentOperation: true, bracketedPaste: true });
  // 命令の候補に /fast が出ていない時にEnterを押すと、文として送られて番が始まる。出るのを見てから押す。
  let offered = false;
  for (const deadline = performance.now() + CODEX_FAST_OFFER_TIMEOUT_MS; performance.now() < deadline; await sleep(100)) {
    if (codexFastCommandOffered(captureScreen(name, AGENT_TUI_READY_LINES))) { offered = true; break; }
  }
  if (!offered) {
    for (let i = 0; i < "/fast".length; i++) sendMenuChoice(name, "BSpace");
    throw new FastModeError("FAST_MODE_NOT_SUPPORTED",
      "The /fast command does not appear in the Codex input box (the speed tier cannot be switched with this model or setting). The seat's speed was not changed.");
  }
  sendKey(name, "Enter", { preserveAgentOperation: true });
  for (const deadline = performance.now() + CODEX_FAST_NOTICE_TIMEOUT_MS; performance.now() < deadline; await sleep(120)) {
    const now = codexServiceTierNotices(captureScreen(name, AGENT_TUI_READY_LINES));
    if (now.length > before.length || (now.length > 0 && now.at(-1) !== before.at(-1))) return now.at(-1) === "fast";
  }
  throw new FastModeError("FAST_MODE_UNCONFIRMED",
    "Sent /fast to Codex, but could not confirm the \"Service tier set to …\" line after switching. The seat's speed may have changed.");
}

async function switchCodexFast(name: string, meta: AgentMetadata, target: boolean, verified = false): Promise<boolean> {
  // 席の控えが、Aitermの知る今の状態。足元に fast と出ている時（本物のログインの席は「GPT-5.6-Sol xhigh fast · …」と出す）は、
  // 控えより画面を信じる（席で人が切り替えた時に、fastのまま「通常」と返さない）。出ていない時は、通常か、段を出さない構成かを区別できない。
  const shownFast = codexFooterShowsFast(captureScreen(name, AGENT_TUI_READY_LINES)) === true;
  if (shownFast && target) return true;
  if (meta.fast === target && !shownFast) return target;
  const bin = meta.agent_executable ?? resolveAgentBin("codex");
  const codexHome = meta.codex_home ?? realCodexHome();
  if (target && !verified) {
    if (!bin) throw new FastModeError("FAST_MODE_UNCONFIRMED", "The Codex CLI was not found, so fast support could not be checked. The seat's speed was not changed.");
    await assertCodexFastSupported(bin, codexHome, meta.model ?? null, "The seat's speed was not changed.");
  }
  // /fast は切り替えのたびに、利用者のconfig.tomlへ service_tier を保存する。切り替えの直前の値へ戻す。
  return keepingCodexDefaults(bin, codexHome, ["service_tier"], async () => {
    let state = await toggleCodexFast(name);
    // 控えと実際が違っていた時（席で人が切り替えた等）は、1回で逆へ動く。もう1回打って頼まれた向きにする。
    if (state !== target) state = await toggleCodexFast(name);
    if (state !== target) {
      throw new FastModeError("FAST_MODE_UNCONFIRMED", "Pressing Codex /fast twice did not reach the requested direction.");
    }
    return target;
  });
}

/**
 * Codexの席の中の切り替え（/fast、/model の選択）を鍵の中で流し、Codexが利用者のconfig.tomlへ保存した項目を、切り替えの直前の値へ戻す。
 * 戻しは公式の口（App Serverの config/batchWrite）。戻せない時と、戻した後もfileが前の値でない時は、その1行だけをfileで直す
 * （戻さずに残すと、利用者の次のCodexが、席の値で始まる）。
 */
async function keepingCodexDefaults<T>(bin: string | null, codexHome: string, keys: CodexDefaultKey[], action: () => Promise<T>): Promise<T> {
  const configPath = path.join(codexHome, "config.toml");
  const pinKey = { service_tier: "service_tier", model: "model", model_reasoning_effort: "effort" } as const;
  return withUserConfigLock(configPath, async () => {
    const pins = readCodexConfigPins(configPath);
    const before = Object.fromEntries(keys.map((key) => [key, pins[pinKey[key]]])) as Record<CodexDefaultKey, CodexConfigPin>;
    const fixInFile = (): void => {
      const now = readCodexConfigPins(configPath);
      for (const key of keys) {
        const pin = now[pinKey[key]];
        if (pin.present === before[key].present && pin.value === before[key].value) continue;
        try { restoreCodexDefaultInFile(configPath, key, before[key]); } catch { /* 戻せなくても、切り替えの結果は返す */ }
      }
    };
    try {
      return await action();
    } finally {
      // Codexは切り替えの知らせを出した後に保存する。保存を待ってから戻す。
      await sleep(USER_DEFAULT_SETTLE_MS);
      try {
        if (!bin) throw new AitermError("The Codex CLI was not found", 2);
        await restoreCodexDefaults(bin, codexHome, before);
      } catch { /* 下で、fileのその行を直す */ }
      fixInFile();
      await sleep(USER_DEFAULT_SETTLE_MS);
      fixInFile();
    }
  });
}

const CURSOR_PICKER_CLOSE_MS = 600;

/**
 * Cursorの `/model` の選ぶ画面を閉じた後、入力欄を描き直させる。
 * 2026.10.01のCursorは、選ぶ画面を閉じても入力欄の行を描かず（選ぶ画面の「Filter:」の行が残る）、鍵が1つ入るまでそのまま。
 * そのままだとAitermは入力待ちと読めず、次の送信を断る。空白を1つ打って消すと、入力欄が描かれる（入力欄は空のまま）。
 */
async function redrawCursorComposer(name: string): Promise<void> {
  await sleep(CURSOR_PICKER_CLOSE_MS);
  sendMenuChoice(name, "Space");
  await sleep(150);
  sendMenuChoice(name, "BSpace");
  await sleep(150);
}

/** Cursorの `/model` の画面が、その姿（list＝選ぶ画面、parameters＝パラメータの画面、null＝閉じた）になるのを待つ。 */
async function waitCursorPickerView(name: string, view: "list" | "parameters" | null, timeoutMs = 4_000): Promise<string> {
  const deadline = performance.now() + timeoutMs;
  do {
    const screen = captureScreen(name, AGENT_TUI_READY_LINES);
    if (cursorPickerView(screen) === view) return screen;
    await sleep(100);
  } while (performance.now() < deadline);
  throw new AitermError(`Could not confirm the Cursor /model screen (${view === "list" ? "selection screen" : view === "parameters" ? "Edit Parameters" : "after closing"})`, 2);
}

const CURSOR_PARAMETER_STEP_TIMEOUT_MS = 800;

/**
 * Cursorのパラメータの画面で、選択中（→）の行を、目当ての名前の行まで動かす。
 * 矢印を続けて送ると鍵が落ちる事があり（2026.10.01で見た）、違う行でEnterを押すと別の値を選んでしまう。
 * 1歩ずつ、画面で矢印が動いたのを確かめる。目当ての行に着いた時だけtrueを返す。
 */
async function moveCursorParameterTo(name: string, label: string): Promise<boolean> {
  for (let step = 0; step < 24; step++) {
    const rows = cursorParameterRows(captureScreen(name, AGENT_TUI_READY_LINES));
    const at = rows.findIndex((row) => row.cursor);
    const target = rows.findIndex((row) => row.label === label);
    if (at < 0 || target < 0) return false;
    if (at === target) return true;
    sendMenuChoice(name, target > at ? "Down" : "Up");
    for (const deadline = performance.now() + CURSOR_PARAMETER_STEP_TIMEOUT_MS; performance.now() < deadline; await sleep(60)) {
      if (cursorParameterRows(captureScreen(name, AGENT_TUI_READY_LINES)).findIndex((row) => row.cursor) !== at) break;
    }
  }
  return false;
}

/** Cursorの `/model` の操作を流し、Cursorが利用者の既定（cli-config.jsonのmodelの項目）へ書いた分を、直前の値へ戻す。 */
function keepingCursorDefaults<T>(meta: AgentMetadata, action: () => Promise<T>): Promise<T> {
  const configPath = cursorUserConfigPath(meta.cursor_home ?? realCursorHome());
  return keepingUserDefaults(configPath, restoreCursorDefaults(configPath), action);
}

async function switchCursorFast(name: string, meta: AgentMetadata, target: boolean): Promise<boolean> {
  // 見出しのmodelの表示が、もう頼まれた向きなら、選ぶ画面を開かない（設定替えのたびに fast: false を渡す呼び手がいる）。
  if (cursorHeaderShowsFast(captureScreen(name, AGENT_TUI_READY_LINES)) === target) return target;
  return keepingCursorDefaults(meta, () => toggleCursorFast(name, meta, target));
}

async function toggleCursorFast(name: string, meta: AgentMetadata, target: boolean): Promise<boolean> {
  // 引数なしの /model は、今のmodelの行に印を付けて開く。Tabでそのmodelのパラメータの画面（Edit Parameters）。
  await sendAgentPromptText(name, "/model", meta.kind);
  await waitCursorPickerView(name, "list");
  sendMenuChoice(name, "Tab");
  /** 選ばずに閉じる。パラメータの画面ならEscで選ぶ画面へ戻り、もう一度Escで閉じる。 */
  const closeWithoutChange = async () => {
    for (let i = 0; i < 2 && cursorPickerView(captureScreen(name, AGENT_TUI_READY_LINES)) !== null; i++) {
      const view = cursorPickerView(captureScreen(name, AGENT_TUI_READY_LINES));
      sendMenuChoice(name, "Escape");
      await waitCursorPickerView(name, view === "parameters" ? "list" : null).catch(() => undefined);
    }
    await redrawCursorComposer(name);
    await waitAgentTuiReady(name, meta, AGENT_TUI_READY_TIMEOUT_MS);
  };
  let parameters: string;
  try {
    parameters = await waitCursorPickerView(name, "parameters");
  } catch {
    await closeWithoutChange();
    if (target) throw new FastModeError("FAST_MODE_NOT_SUPPORTED", "Cursor's current model has no parameter screen. The seat's speed was not changed.");
    return false;
  }
  const row = cursorFastParameter(parameters);
  if (!row) {
    await closeWithoutChange();
    if (target) throw new FastModeError("FAST_MODE_NOT_SUPPORTED", "The parameters of Cursor's current model have no Fast row. The seat's speed was not changed.");
    return false;
  }
  if (row.state === target) {
    await closeWithoutChange();
    return target;
  }
  if (!(await moveCursorParameterTo(name, "Fast"))) {
    await closeWithoutChange();
    throw new FastModeError("FAST_MODE_UNCONFIRMED", "Could not move to the Fast row on the Cursor parameter screen. Closed it without selecting. The seat's speed was not changed.");
  }
  sendMenuChoice(name, "Enter");
  let now = row;
  for (const deadline = performance.now() + CURSOR_FAST_ROW_TIMEOUT_MS; performance.now() < deadline; await sleep(100)) {
    now = cursorFastParameter(captureScreen(name, AGENT_TUI_READY_LINES)) ?? now;
    if (now.state === target) break;
  }
  if (now.state !== target) {
    await closeWithoutChange();
    throw new FastModeError("FAST_MODE_UNCONFIRMED", "The Fast row's mark did not change on the Cursor parameter screen. Closed it without selecting.");
  }
  sendMenuChoice(name, "Escape");
  await waitCursorPickerView(name, "list");
  sendMenuChoice(name, "Enter");
  await waitCursorPickerView(name, null);
  await redrawCursorComposer(name);
  const ready = await waitAgentTuiReady(name, meta, AGENT_TUI_READY_TIMEOUT_MS);
  const shown = cursorHeaderShowsFast(captureScreen(name, AGENT_TUI_READY_LINES));
  if (!ready.ready || (shown !== null && shown !== target)) {
    throw new FastModeError("FAST_MODE_UNCONFIRMED", "Could not confirm the state after switching from the model shown in the Cursor header. The seat's speed may have changed.");
  }
  return target;
}

/** Grokの `/model …`（`/effort …`）を打ち、Grokが利用者の既定（[models] の default・default_reasoning_effort）へ書いた分を、切り替えの直前の値へ戻す。 */
async function sendGrokModelCommand(
  name: string, meta: AgentMetadata, command: string, model: string | null, effort: string | null,
): Promise<void> {
  const configPath = grokUserConfigPath(meta.grok_home ?? realGrokHome());
  await keepingUserDefaults(configPath, restoreGrokDefaults(configPath), async () => {
    const before = captureScreen(name, AGENT_TUI_READY_LINES);
    await sendAgentPromptText(name, command);
    // modelの替えは、端末によって知らせが出るまで数秒かかる（Windowsで3秒を超えた）。
    await waitForGrokConfigurationResult(name, before, model, effort, model ? GROK_MODEL_SWITCH_TIMEOUT_MS : undefined);
  });
}

async function switchGrokFast(name: string, meta: AgentMetadata, target: boolean): Promise<boolean> {
  const untouched = "The seat's speed was not changed.";
  // 足元のmodelの表示（「Grok 4.7 Fast (high)」）が、もう頼まれた向きなら、一覧を引かない。
  const shown = grokFooterModelName(captureScreen(name, AGENT_TUI_READY_LINES));
  if (shown !== null && / Fast$/.test(shown) === target) return target;
  const bin = meta.agent_executable ?? resolveAgentBin(meta.kind);
  if (!bin) throw new FastModeError("FAST_MODE_UNCONFIRMED", `The Grok CLI was not found, so fast support could not be checked. ${untouched}`);
  let catalog = await grokModelChoices(bin, meta.cwd ?? process.cwd());
  let current = grokModelFromFooter(captureScreen(name, AGENT_TUI_READY_LINES), catalog);
  if (!current || (target && !catalog.fast_ids?.[current.base])) {
    // 一覧にfast版が見えない時（今のmodelがfast版だと、足元の表示も一覧と合わない）は、1度聞き直す。
    await sleep(GROK_FAST_CATALOG_RETRY_MS);
    catalog = await grokModelChoices(bin, meta.cwd ?? process.cwd());
    current = grokModelFromFooter(captureScreen(name, AGENT_TUI_READY_LINES), catalog);
  }
  if (!current) throw new FastModeError("FAST_MODE_UNCONFIRMED", `Could not read the current model from Grok's footer. ${untouched}`);
  if (current.fast === target) return target;
  const next = target ? catalog.fast_ids?.[current.base] : current.base;
  if (!next) {
    throw new FastModeError("FAST_MODE_NOT_SUPPORTED",
      `Grok ${current.base} has no fast-version model (models with a fast version: ${Object.keys(catalog.fast_ids ?? {}).join(", ") || "none"}). ${untouched}`);
  }
  // 切り替えの知らせを取り逃しても、足元のmodelの表示が頼んだ向きになっていれば、切り替わっている。
  let noticeError: unknown = null;
  try { await sendGrokModelCommand(name, meta, `/model ${next}`, next, null); } catch (error) { noticeError = error; }
  const after = grokModelFromFooter(captureScreen(name, AGENT_TUI_READY_LINES), catalog);
  if (after?.fast === target) return target;
  if (noticeError && after?.fast === current.fast) {
    throw new FastModeError("FAST_MODE_UNCONFIRMED",
      `Could not confirm that Grok accepted /model ${next} (${noticeError instanceof Error ? noticeError.message : String(noticeError)}). The model shown in the footer is unchanged.`);
  }
  throw new FastModeError("FAST_MODE_UNCONFIRMED", "Could not confirm the state after switching from the model shown in Grok's footer. The seat's speed may have changed.");
}

/** 起動の後、入力待ちになった席をfastへ切り替える。出来なかった訳は返りへ入れ、起動は続ける。 */
async function applyLaunchFast(name: string, meta: AgentMetadata): Promise<FastModeFailure | null> {
  try {
    // 対応は、起動の前（planLaunchFast）に一覧で確かめてある。
    await switchAgentFast(name, meta, true, true);
    return null;
  } catch (error) {
    const failure = fastModeFailure(error);
    if (failure) return failure;
    return {
      code: "FAST_MODE_UNCONFIRMED",
      message: `FAST_MODE_UNCONFIRMED: Switching after launch failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/** Goal operations share the existing seat admission and original launch ID. */
/** Same limits as the TUI path where they still apply: one plain line, not the reserved word clear. */
function validateClaudeMachineGoalObjective(objective: string): void {
  if (objective.trim().toLowerCase() === "clear") throw new AgentGoalNotIssuedError("native_goal_objective_reserved", "unsupported");
  if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(objective) || objective !== objective.trim())
    throw new AgentGoalNotIssuedError("native_goal_objective_not_representable", "unsupported");
}
/** A machine seat's /goal command is a user message (data) like any other, sent to an idle seat. */
async function submitClaudeMachineGoal(name: string, command: string): Promise<void> {
  const meta = loadAgentMetadata(name);
  if (claudeMachineView(meta).state !== "idle") throw new AgentGoalNotIssuedError("goal_input_not_empty_or_ready");
  const [item] = appendClaudeInput(meta, [{ type: "user", message: { role: "user", content: command } }]);
  if (!(await waitClaudeInputConsumed(meta, item.input_cursor))) throw new Error("native_goal_set_command_unconfirmed");
}

function currentMachineStreamSeat(meta: AgentMetadata | null): { meta: AgentMetadata; driver: MachineSeatDriver } {
  const driver = machineSeatDriver(meta);
  if (!meta || !driver) throw new AitermError("STREAM_UNSUPPORTED: the stream tools require a machine seat", 2);
  return { meta, driver };
}

function retainedMachineStreamDriver(name: string, launchId: string): MachineSeatDriver | null {
  try {
    const meta = JSON.parse(fs.readFileSync(agentMetadataPath(name, launchId), "utf8")) as AgentMetadata;
    if (meta?.aiterm_session !== name || meta.launch_id !== launchId) return null;
    return machineSeatDriver(meta);
  } catch {
    return null;
  }
}

export async function streamRead(name: string, o: { cursor?: string; max_lines?: number; wait_ms?: number }) {
  assertSessionName(name);
  const current = tryLoadAgentMetadata(name);
  if (!current) throw new AitermError("STREAM_UNSUPPORTED: the stream tools require a machine seat", 2);
  const retainedId = o.cursor ? /^([a-f0-9]{32}):[0-9]+$/.exec(o.cursor)?.[1] : undefined;
  let target: { seat: { aiterm_session: string; launch_id: string }; driver: MachineSeatDriver };
  if (retainedId && retainedId !== current.launch_id) {
    const driver = retainedMachineStreamDriver(name, retainedId);
    if (!driver || !fs.existsSync(driver.filePath(name, retainedId, "stream"))) {
      throw new AitermError(`STREAM_CURSOR_STALE: that launch's stream is gone; read again from the start. launch_id=${current.launch_id}`, 2);
    }
    target = { seat: { aiterm_session: name, launch_id: retainedId }, driver };
  } else {
    const { meta, driver } = currentMachineStreamSeat(current);
    target = { seat: meta, driver };
  }
  const { seat, driver } = target;
  const read = await driver.readStream(seat, { ...o, limit_bytes: STREAM_ANSWER_LIMIT });
  return { schema: "aiterm.stream-read.v1" as const, session_id: name, launch_id: seat.launch_id,
    current_launch_id: current.launch_id, vendor: driver.vendor, harness: driver.harness, ...read };
}

export async function streamSend(name: string, lines: unknown[], expectedLaunchId?: string) {
  assertExecutionContext(name);
  assertSessionName(name);
  const append = () => {
    const current = tryLoadAgentMetadata(name);
    if (expectedLaunchId !== undefined && current?.launch_id !== expectedLaunchId) {
      throw new StreamLaunchMismatchError(name, expectedLaunchId, current?.launch_id ?? null);
    }
    const { meta, driver } = currentMachineStreamSeat(current);
    // opencode-machine: each user line gets a prompt ID so the host's refusal of a send during a turn can be read back.
    let refusable: { offset: number; id: string } | null = null;
    let sent = lines;
    if (meta.kind === "opencode") {
      const users = lines.filter(line => (line as { type?: unknown } | null)?.type === "user");
      if (users.length > 1) throw new AitermError("STREAM_INPUT_INVALID: OpenCode takes one user line per send", 2);
      if (users.length === 1) {
        const id = String((users[0] as { uuid?: unknown }).uuid ?? randomUUID());
        sent = lines.map(line => line === users[0] ? { ...(line as object), uuid: id } : line);
        refusable = { offset: acpStreamSize(meta), id };
      }
    }
    markNativeInputIssued();
    return { meta, driver, refusable, items: driver.appendInput(meta, sent) };
  };
  const { meta, driver, refusable, items } = expectedLaunchId === undefined ? append() : await withExecutionNativeAdmission(name, append);
  const consumed = await driver.waitInputConsumed(meta, items[items.length - 1].input_cursor);
  if (refusable && acpSendRefused(meta, refusable.offset, refusable.id)) throw openCodeBusy(name);
  return { schema: "aiterm.stream-send.v1" as const, session_id: name, launch_id: meta.launch_id, accepted: items.length, consumed, items };
}

export async function agentGoal(input: AgentGoalInput, origin: "user" | "automatic" = "automatic",
  expectedGoal?: import("./agent-goal.js").NativeGoal): Promise<AgentGoalWireResult> {
  return agentGoalInContext(input, origin, expectedGoal);
}

async function agentGoalInContext(input: AgentGoalInput, origin: "user" | "automatic",
  expectedGoal?: import("./agent-goal.js").NativeGoal, sendHeld = false): Promise<AgentGoalWireResult> {
  if (sendHeld && (!agentSendHeld.has(input.session_id) || agentSendOwner.getStore() !== activeAgentSendOwner.get(input.session_id)))
    throw new ExecutionError("EXECUTION_STALE_GENERATION");
  assertSessionName(input.session_id);
  if (input.action !== "inspect") assertExecutionContext(input.session_id);
  // Goal binding needs a live native process, not screen/CPU/activity collection.
  const panePid = (pane: { code: number; stdout: string }): number | null => {
    if (pane.code !== 0) return null;
    const fields = pane.stdout.trim().split("\t"), pid = Number(fields[0]);
    return fields.length !== 2 || !Number.isSafeInteger(pid) || pid < 1 || fields[1] !== "0" ? null : pid;
  };
  const paneArgs = ["display-message", "-p", "-t", `=${input.session_id}:`, "#{pane_pid}\t#{pane_dead}"];
  // Right before an input effect (goalUi check) the binding is read synchronously, inside the admission.
  const resolve = (): GoalTarget | null => {
    const meta = tryLoadAgentMetadata(input.session_id);
    if (meta?.launch_id !== input.launch_id) return null;
    const pid = panePid(tmux(...paneArgs));
    return pid === null ? null : bindGoalTarget(meta, pid, readRuntimeProcesses());
  };
  // Every other binding check waits without blocking the event loop and shares one process table with the checks that arrive together.
  const resolveShared = async (): Promise<GoalTarget | null> => {
    const meta = tryLoadAgentMetadata(input.session_id);
    if (meta?.launch_id !== input.launch_id) return null;
    const pid = panePid(await sessionPaneAsync(input.session_id));
    return pid === null ? null : bindGoalTarget(meta, pid, await readRuntimeProcessesShared());
  };
  const bindGoalTarget = (meta: AgentMetadata, pid: number, rows: RuntimeProcess[]): GoalTarget | null => {
    if (!rows.some(row => row.pid === pid)) return null;
    const candidates = selectHarnessProcesses(meta, rows, processSubtree(rows, pid));
    if (candidates.length !== 1 || tryLoadAgentMetadata(input.session_id)?.launch_id !== input.launch_id) return null;
    return { session_id: input.session_id, launch_id: meta.launch_id, harness: agentHarness(meta),
      vendor_session_id: meta.vendor_session_id, codex_home: meta.codex_home, claude_home: meta.claude_home, grok_home:meta.grok_home, cwd:meta.cwd??process.cwd(), executable: meta.agent_executable,
      native_process: processIdentity(candidates[0]) };
  };
  const goalUi = (target: GoalTarget): CodexGoalUi => {
    let inputStarted = false;
    let pinnedTty: string | null = null;
    // The exact birth is read once; every check below re-proves the same pid, birth and argv through resolve().
    let claudeGeneration: {procStart:string;pidDomain:string} | null = null;
    const check = () => {
      const current = resolve();
      if (!current || current.vendor_session_id !== target.vendor_session_id
        || JSON.stringify(current.native_process) !== JSON.stringify(target.native_process))
        throw new ExecutionError("EXECUTION_STALE_GENERATION");
      const tty = paneTtyOf(input.session_id);
      const owner = target.native_process;
      const rejectOwner = (reason="goal_input_owner_unavailable", outcome?: "unsupported"): never => {
        if (!inputStarted) throw new AgentGoalNotIssuedError(reason, outcome);
        throw new Error("Goal input owner changed after input began");
      };
      if(target.harness==="claude-code"){
        const generation=owner?(claudeGeneration??=readClaudeRegistrationIdentity(owner.pid)):null;
        let registration:unknown;
        try{
          const file=path.join(target.claude_home ?? claudeConfigDir(),"sessions",`${owner?.pid}.json`);
          const st=fs.lstatSync(file);
          if(!st.isFile()||st.isSymbolicLink()||st.size>64*1024)throw new Error("native registration unavailable");
          registration=JSON.parse(fs.readFileSync(file,"utf8"));
        }catch{rejectOwner("goal_native_session_unavailable");}
        const ownership=generation&&owner?claudeCurrentSessionOwner(registration,{pid:owner.pid,sessionId:target.vendor_session_id!,...generation}):"unavailable";
        if(typeof ownership==="object")rejectOwner(`claude_code_version_unverified:${ownership.unsupported}`,"unsupported");
        if(ownership!=="match")rejectOwner(ownership==="mismatch"?"goal_native_session_mismatch":"goal_native_session_unavailable");
      }
      if(target.harness==='grok-cli'){
        const identity=owner?readLinuxProcessRegistrationIdentity(owner.pid):null;
        let record:unknown;
        try{
          if(!target.grok_home)throw Error('native home unavailable');
          const file=path.join(target.grok_home,'active_sessions.json'),st=fs.lstatSync(file);
          if(!st.isFile()||st.isSymbolicLink()||st.size>1024*1024)throw Error('native registration unavailable');
          record=JSON.parse(fs.readFileSync(file,'utf8'));
        }catch{rejectOwner('goal_native_session_unavailable');}
        const ownership=identity&&owner?grokCurrentSessionOwner(record,{pid:owner.pid,procStart:identity.procStart,sessionId:target.vendor_session_id!,cwd:target.cwd!}):'unavailable';
        if(ownership!=='match')rejectOwner(ownership==='mismatch'?'goal_native_session_mismatch':'goal_native_session_unavailable');
      }
      // shortcut: Windows consoles have no tty foreground group; the owner is the pane's harness process proven by resolve(). Upgrade if a console-input owner probe appears.
      if (isWin && target.harness === "claude-code") { if (!owner) rejectOwner(); return; }
      if (!tty || !owner?.process_group_id || pinnedTty !== null && pinnedTty !== tty) rejectOwner();
      const ps = spawnSync("/bin/ps", ["-t", tty!.replace(/^\/dev\//u, ""), "-o", "pid=,pgid=,stat=,command="],
        { encoding: "utf8", env: { ...process.env, LC_ALL: "C" }, timeout: 5000 });
      const stty = spawnSync("/bin/stty", [process.platform === "linux" ? "-F" : "-f", tty!, "-a"],
        { encoding: "utf8", env: { ...process.env, LC_ALL: "C" }, timeout: 5000 });
      if (ps.error || stty.error || ps.status !== 0 || stty.status !== 0 || paneTtyOf(input.session_id) !== tty
        || !paneTtyInputOwnerReady(ps.stdout, owner!.pid, owner!.process_group_id!, stty.stdout, AGENT_COMMAND_PATTERNS[target.harness === "claude-code" ? "claude" : target.harness==='grok-cli'?'grok':"codex"])) rejectOwner();
      pinnedTty = tty;
    };
    const checkRow = (row: number, text: string) => {
      if (!Number.isSafeInteger(row) || row < 1 || row > 10000) throw new AgentGoalNotIssuedError('native_goal_ui_changed');
      const screen = tmux('capture-pane', '-e', '-p', '-J', '-t', input.session_id);
      if (screen.code !== 0 || screen.stdout.split('\n')[row - 1] !== text) throw new AgentGoalNotIssuedError('native_goal_ui_changed');
    };
    return {
      read() { check(); const value = tmux("capture-pane", "-e", "-p", "-J", "-t", input.session_id); if (value.code !== 0) throw new Error("Goal input observation unavailable"); return value.stdout; },
      async paste(text) { await withExecutionNativeAdmission(input.session_id, () => { check(); send(input.session_id, text, { enter: false, force: true, mark: false, rtk: false, bracketedPaste: true, preserveAgentOperation: true,
        raw: true, beforePtyWrite: () => { check(); inputStarted = true; } }); }); },
      async keys(keys, expectedRow, confirm) { await withExecutionNativeAdmission(input.session_id, () => {
        check();
        if (expectedRow) checkRow(expectedRow.row, expectedRow.text);
        if (confirm) {
          const screen = tmux('capture-pane', '-e', '-p', '-J', '-t', input.session_id);
          if (screen.code !== 0 || !confirm(screen.stdout)) throw new AgentGoalNotIssuedError('native_goal_ui_changed');
        }
        if (expectedRow || confirm) check();
        inputStarted = true; const sent = tmux("send-keys", "-t", input.session_id, ...keys); if (sent.code !== 0) throw new Error("Goal input key unconfirmed");
      }); },
      async click(column, row, confirm) { await withExecutionNativeAdmission(input.session_id, () => {
        check();
        const size = tmux('display-message', '-p', '-t', input.session_id, '#{pane_width} #{pane_height}');
        if (size.code !== 0 || !/^\d+ \d+$/u.test(size.stdout.trim())) throw new AgentGoalNotIssuedError('native_goal_ui_changed');
        const [columns, rows] = size.stdout.trim().split(' ').map(Number);
        const bytes = nativeGoalClickBytes(column, row, columns, rows);
        const current = tmux('capture-pane', '-e', '-p', '-J', '-t', input.session_id);
        if (current.code !== 0 || !confirm(current.stdout)) throw new AgentGoalNotIssuedError('native_goal_ui_changed');
        check(); inputStarted = true;
        const sent = tmux('send-keys', '-t', input.session_id, '-H', ...Array.from(Buffer.from(bytes), byte => byte.toString(16).padStart(2, '0')));
        if (sent.code !== 0) throw new Error('Goal pointer input unconfirmed');
      }); },
      pause: sleep,
    };
  };
  const grokSavedState=(target:GoalTarget):unknown|null=>{
    const meta=tryLoadAgentMetadata(input.session_id);
    if(!meta||meta.launch_id!==target.launch_id||meta.vendor_session_id!==target.vendor_session_id)throw Error('generation_replaced');
    const directory=grokSessionDirectory(meta);
    if(!directory)throw Error('native session directory unavailable');
    const file=path.join(directory,'goal/state.json');
    let st:fs.Stats;
    try{st=fs.lstatSync(file);}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return null;throw error;}
    if(!st.isFile()||st.isSymbolicLink()||st.size>4*1024*1024)throw Error('native state unavailable');
    return JSON.parse(fs.readFileSync(file,'utf8'));
  };
  const grokPort=(target:GoalTarget)=>{
    const ui=goalUi(target);
    const read=(relative:string,optional=false)=>{
      ui.read();
      const meta=tryLoadAgentMetadata(input.session_id);
      if(!meta||meta.launch_id!==target.launch_id||meta.vendor_session_id!==target.vendor_session_id)throw Error('generation_replaced');
      const directory=grokSessionDirectory(meta);
      if(!directory)throw Error('native session directory unavailable');
      const file=path.join(directory,relative);
      let st:fs.Stats;
      try{st=fs.lstatSync(file);}catch(error){if(optional&&(error as NodeJS.ErrnoException).code==='ENOENT')return null;throw error;}
      if(!st.isFile()||st.isSymbolicLink()||st.size>4*1024*1024)throw Error('native state unavailable');
      return fs.readFileSync(file,'utf8');
    };
    return {ui,rows:()=>{const text=read('updates.jsonl',true);return text===null?[]:text.split('\n').filter(line=>line.trim()).map(line=>JSON.parse(line));},state:()=>{const text=read('goal/state.json',true);return text===null?null:JSON.parse(text);}};
  };
  const harness = (await resolveShared())?.harness;
  if (sendHeld && harness !== "codex-cli" && harness !== "codex-machine") throw new ExecutionError("EXECUTION_STALE_GENERATION");
  if(harness==='grok-cli'){
    // inspect reads the saved goal/state.json: no typing, no send lock. clear keeps the fresh UI status under the lock.
    const run=()=>manageGrokAgentGoal(input,{resolve:resolveShared,
      read:async target=>input.action==='inspect'?readSavedGrokGoal(grokSavedState(target)):readFreshGrokGoal(target.vendor_session_id!,grokPort(target)),
      canClear:target=>grokGoalClearReady(grokPort(target).ui),
      clear:(target,before)=>clearGrokGoal(target.vendor_session_id!,before,grokPort(target)),
    },origin);
    return input.action==='inspect'?run():withAgentSendLock(input.session_id,run);
  }
  if (harness === "claude-code" || harness === "claude-machine") {
    // Reading is the session transcript only: it writes nothing to the seat, so it needs no send lock,
    // composer, turn state, TTY owner or version check. Only a mutation types into the composer.
    const run = () => manageClaudeAgentGoal(input, {resolve: resolveShared,
      read: async target => {
        const meta=tryLoadAgentMetadata(input.session_id);
        if (!meta || meta.launch_id!==target.launch_id || meta.vendor_session_id!==target.vendor_session_id) throw new Error("generation_replaced");
        const file=claudeSessionTranscriptPath(meta);
        // No transcript yet (before the first turn) is a session without a goal. A half-written last line is skipped.
        const rows=!file || !fs.existsSync(file) ? [] : readTranscriptRows(file, '"goal_status"');
        return observeClaudeGoalRows(rows,target.vendor_session_id!);
      },
      // a471: a machine seat has no composer to read; its goal command is the same `/goal ...` line pasted into the host.
      clear: target => isClaudeMachine(tryLoadAgentMetadata(input.session_id)) ? submitClaudeMachineGoal(input.session_id, "/goal clear") : clearClaudeGoal(goalUi(target)),
      setObjective: (target,objective) => isClaudeMachine(tryLoadAgentMetadata(input.session_id))
        ? (validateClaudeMachineGoalObjective(objective), submitClaudeMachineGoal(input.session_id, `/goal ${objective}`))
        : setClaudeGoalObjective(goalUi(target),objective),
    }, origin);
    return input.action === "inspect" ? run() : withAgentSendLock(input.session_id, run);
  }
  const run = () => manageAgentGoal(input, { resolve: resolveShared,
    ...(expectedGoal ? { beforeMutation: (current: import("./agent-goal.js").NativeGoal | null) => JSON.stringify(current) === JSON.stringify(expectedGoal) } : {}),
    connect: (target, callback) => target.harness === "codex-machine" ? withCodexMachineGoal(loadAgentMetadata(input.session_id), (request, supported, fields) => callback((method, params) => {
      if (method === "thread/goal/get") return request(method, params);
      return withExecutionNativeAdmission(input.session_id, () => {
        beforeExecutionEffect(input.session_id, () => { if (tryLoadAgentMetadata(input.session_id)?.launch_id !== target.launch_id) throw new ExecutionError("EXECUTION_STALE_GENERATION"); });
        return request(method, params);
      });
    }, supported, fields))
    : withCodexGoal(target, (request, supported, fields) => callback((method, params) => {
    if (method !== "thread/goal/set" && method !== "thread/goal/clear") return request(method, params);
    return withExecutionNativeAdmission(input.session_id, () => {
      beforeExecutionEffect(input.session_id, () => {
        const current = resolve();
        if (!current || current.vendor_session_id !== target.vendor_session_id || current.codex_home !== target.codex_home
          || JSON.stringify(current.native_process) !== JSON.stringify(target.native_process))
          throw new ExecutionError("EXECUTION_STALE_GENERATION");
      });
      return request(method, params);
    });
  }, supported, fields), command => submitCodexGoalCommand(goalUi(target), command),
  (before, objective) => editCodexGoalObjective(goalUi(target), before, objective),
  objective => createCodexGoalObjective(goalUi(target), objective)) }, origin);
  return input.action === "inspect" || sendHeld ? run() : withAgentSendLock(input.session_id, run);
}

/** Whole-app stop uses native goal state, not the host's displayed snapshot. */
export async function pauseAgentGoalForStop(target: { session_id: string; launch_id?: string }): Promise<{
  status: "paused" | "already_inactive" | "no_goal" | "unsupported" | "unavailable" | "outcome_unknown"; reason?: string;
}> {
  const name = target.session_id;
  // A seat that is not running has no goal loop to pause. An unreadable state is not "not running".
  try {
    if (seatNotRunning(name, target.launch_id)) {
      if (target.launch_id && interruptionLaunchId(name) !== target.launch_id) return { status: "unavailable", reason: "generation_replaced" };
      return { status: "already_inactive" };
    }
  } catch { return { status: "unavailable", reason: "goal_seat_state_unavailable" }; }
  if (!target.launch_id) return { status: "unavailable", reason: "goal_launch_unavailable" };
  const input = { session_id: target.session_id, launch_id: target.launch_id };
  const before = await agentGoal({ ...input, action: "inspect" });
  if (before.availability !== "available") return { status: before.availability, reason: before.reason };
  if (before.goal === null) return { status: "no_goal" };
  if (before.schema === "aiterm.agent-goal-result.v2") return {status:"unsupported",reason:"native_goal_pause_unsupported"};
  if (before.goal?.status === "paused" || before.goal?.status === "complete") return { status: "already_inactive" };
  if (before.goal?.status !== "active") return { status: "unavailable", reason: "goal_not_explicitly_paused" };
  const result = await agentGoal({ ...input, action: "pause", expected_thread_id: before.binding!.thread_id }, "user");
  if (result.outcome === "applied" && result.readback === "confirmed" && result.schema === "aiterm.agent-goal-result.v1" && result.goal?.status === "paused") return { status: "paused" };
  return { status: result.availability === "unsupported" || result.outcome === "unsupported" ? "unsupported" : result.outcome === "outcome_unknown" ? "outcome_unknown" : "unavailable", reason: result.reason };
}

function agentConfigureNotReady(name: string): AitermError {
  return new AitermError(`agent session '${name}' is not waiting for input. If a turn or goal is continuing, stop or complete the goal before running agent_configure. Settings were not changed.`, 2);
}

export async function configureAgent(
  name: string,
  opts: { model?: string | null; reasoning_effort?: string | null; fast?: boolean | null },
  expectedLaunchId?: string,
): Promise<AgentConfigureResult> {
  let mayHaveChanged = false;
  const beforeChange = () => { mayHaveChanged = true; };
  try {
    assertExecutionContext(name);
    assertSessionName(name);
    const model = opts.model?.trim() || null;
    const effort = opts.reasoning_effort?.trim() || null;
    const fast = opts.fast ?? null;
    if (!model && !effort && fast === null) throw new AitermError("Specify one of model, reasoning_effort, or fast", 2);
    if ((model && /[\r\n]/.test(model)) || (effort && /[\r\n]/.test(effort))) {
      throw new AitermError("model / reasoning_effort cannot contain newlines", 2);
    }
    if (fast === false && modelIsFastVariant(loadAgentMetadata(name).kind, model)) {
      throw new FastModeError("FAST_MODE_MODEL_CONFLICT",
        `model=${model} is a fast-version ID, but fast: false was passed. Pass the original model ID or omit fast. Settings were not changed.`);
    }
    // 設定替えは席の入力欄へ命令を打つので、送信と同じ行列（ADR 0088）に並ぶ。替えている間に届いた文は、替え終えてから席へ入る（ADR 0120）。
    // 番が動いている席では、何も打たずにすぐ断る（ADR 0120の2026-11-07の直し）。待っても守る物が無く、呼び手の差し込みを止めていた。
    // 保留した設定は、呼び手が番の終わりを見てから頼み直す。goalの席だけは、goalを止めて番の終わりを待ち、次の番より前に替える（ADR 0137）。
    const meta = loadAgentMetadata(name);
    if (expectedLaunchId !== undefined && meta.launch_id !== expectedLaunchId) throw new ExecutionError("EXECUTION_STALE_GENERATION");
    const checkGeneration = () => {
      assertExecutionContext(name);
      if (tryLoadAgentMetadata(name)?.launch_id !== meta.launch_id || observeSessionGeneration(name).launch_id !== meta.launch_id)
        throw new ExecutionError("EXECUTION_STALE_GENERATION");
    };
    const configure = async () => {
      checkGeneration();
      const result = await withAgentSendLock(name, async () => {
        checkGeneration();
        const current = loadAgentMetadata(name), saved = readAgentResumeTemplate(current);
        if (readAgentLifecycle(current) || agentDormantState(current))
          throw new AitermError("AGENT_RESUME_REQUIRED: Resume the saved conversation seat with agent_launch before changing settings. Settings were not changed.", 2);
        let invalidated = false;
        const result = await configureAgentInLock(name, model, effort, fast, () => {
          if (saved && !invalidated) {
            withExecutionPreparation(name, () => writeAgentResumeTemplate(current, { ...saved, state: "unconfirmed" }));
            invalidated = true;
          }
          beforeChange();
        });
        if (!result) return null;
        const { acp_readback, ...receipt } = result;
        if (saved) withExecutionPreparation(name, () => {
          const configured = loadAgentMetadata(name);
          if (acp_readback) {
            if (configured.launch_id !== current.launch_id) throw new ExecutionError("EXECUTION_STALE_GENERATION");
            writeAgentResumeTemplate(configured, { ...saved, ...acp_readback, state: "confirmed" });
          } else finishAgentResumeConfiguration(configured, saved, model, effort);
        });
        return receipt;
      }, AGENT_CONFIGURE_UNCHANGED);
      if (!result) throw agentConfigureNotReady(name);
      return result;
    };
    if (meta.kind !== "codex") return await configure();
    return await configureWithPausedGoal({
      goal: (action, expected) => {
        checkGeneration();
        return agentGoal({ session_id: name, launch_id: meta.launch_id, action,
          ...(meta.vendor_session_id ? { expected_thread_id: meta.vendor_session_id } : {}) }, "user", expected);
      },
      waitForTurnEnd: async () => {
        const deadline = performance.now() + 30 * 60_000;
        for (;;) {
          checkGeneration();
          // 記録の終わりの後も、画面の作業中の行が一瞬残る。番の最中の設定替えはすぐ断るので、行が消えるまで待つ。
          if (codexTurnSettled(loadAgentMetadata(name)) && !isAgentTuiBusy("codex", captureScreen(name, AGENT_TUI_READY_LINES))) return;
          if (performance.now() >= deadline) throw new AitermError("GOAL_CONFIGURE_TURN_END_UNCONFIRMED: Could not confirm that the current turn ended within 30 minutes. Settings were not changed.", 2);
          await sleep(AGENT_TUI_READY_POLL_MS);
        }
      },
    }, configure);
  } catch (error) {
    const failure = error instanceof Error ? error : new AitermError(String(error), 2);
    if (!mayHaveChanged && failure.message.includes("AGENT_SEND_BUSY") && !failure.message.includes("設定は変えていません。"))
      failure.message += " 設定は変えていません。";
    Object.assign(failure, { configurationFailure: { schema: "aiterm.agent-configure-error.v1", session_id: name,
      outcome: mayHaveChanged ? "outcome_unknown" : "not_applied", effect: mayHaveChanged ? "possible" : "not_started" } });
    throw failure;
  }
}

/**
 * The env a Claude catalog read for this seat runs with: the seat's own root and login, read from its live native process
 * (model-configuration.md). null when the process or its environment cannot be read; callers then keep their own env.
 */
async function claudeSeatCatalogEnv(name: string, meta: AgentMetadata): Promise<NodeJS.ProcessEnv | null> {
  const pane = tmux("display-message", "-p", "-t", `=${name}:`, "#{pane_pid}");
  const pid = Number(pane.stdout.trim());
  if (pane.code !== 0 || !Number.isSafeInteger(pid) || pid < 1) return null;
  const rows = await readRuntimeProcessesShared();
  const candidates = selectHarnessProcesses(meta, rows, processSubtree(rows, pid));
  const seat = candidates.length === 1 ? readProcessEnvironment(candidates[0].pid, [CLAUDE_LOGIN_ENV, "CLAUDE_CONFIG_DIR"]) : null;
  if (!seat) return null;
  const env = { ...process.env };
  for (const [key, value] of Object.entries(seat)) if (value === null) delete env[key]; else env[key] = value;
  return env;
}

const IN_TURN_PANE_ROWS = 50;

/**
 * The lines of a running turn (spinner, a tool's block) plus the model picker are taller than the default 24-row pane: the picker's
 * foot ("Esc to cancel") is cut and the picker cannot be read (Z43 lab, reproduced on 2.1.325). The pane is made taller for the
 * switch; returns the undo (the original size), or null when nothing was changed.
 */
async function tallenPaneForPicker(name: string): Promise<(() => void) | null> {
  const size = tmux("display-message", "-p", "-t", `=${name}:`, "#{window_width} #{window_height}");
  const [width, height] = size.stdout.trim().split(/\s+/u).map(Number);
  if (size.code !== 0 || !(width > 0) || !(height > 0) || height >= IN_TURN_PANE_ROWS) return null;
  if (tmux("resize-window", "-t", name, "-x", String(width), "-y", String(IN_TURN_PANE_ROWS)).code !== 0) return null;
  await sleep(400); // Claude Code redraws to the new height
  return () => { tmux("resize-window", "-t", name, "-x", String(width), "-y", String(height)); };
}

/** Whether a Claude goal is running on the seat (inside the send lock). Unreadable counts as no goal: the picker path is harmless either way. */
async function claudeGoalActive(name: string, meta: AgentMetadata): Promise<boolean> {
  try {
    const result = await agentGoalInContext({ session_id: name, launch_id: meta.launch_id, action: "inspect" }, "automatic", undefined, true);
    return result.availability === "available" && (result.goal as { status?: unknown } | null)?.status === "active";
  } catch { return false; }
}

/**
 * cm-aiterm-elegg (ruling a): model / effort / fast of a Codex machine seat are overrides the host attaches to the NEXT turn/start; a turn in
 * flight keeps the model it began with (measured, docs/architecture/codex-machine-stream.md). No picker, no config.toml write, so no default to restore.
 * The receipt says so (`applies_from`). Checked against the catalog first: a wrong model or effort would otherwise only fail at the next turn.
 */
async function configureCodexMachineSeat(name: string, meta: AgentMetadata, model: string | null, effort: string | null, fast: boolean | null,
  beforeChange: () => void): Promise<AgentConfigureResult> {
  const bin = meta.agent_executable ?? resolveAgentBin("codex");
  const home = meta.codex_home ?? realCodexHome();
  if ((model || effort) && bin) {
    const catalog = await codexModelChoices(bin, true, home);
    const target = catalog.models.find(item => item.id === (model ?? meta.model ?? catalog.default_model));
    if (model && !target) throw new AitermError(`Codex model ${model} is not in the catalog. Settings were not changed.`, 2);
    if (effort && target && !target.efforts.includes(effort))
      throw new AitermError(`The reasoning_effort values selectable for Codex ${target.id} are ${target.efforts.join("/")}. Settings were not changed.`, 2);
  }
  if (fast === true) {
    if (!bin) throw new FastModeError("FAST_MODE_UNCONFIRMED", "The Codex CLI was not found, so fast support could not be checked. Settings were not changed.");
    await assertCodexFastSupported(bin, home, model ?? meta.model ?? null, "Settings were not changed.");
  }
  if (model || effort || fast !== null) {
    beforeChange();
    const answer = await codexControlRequest(meta, { subtype: "set_overrides", ...(model ? { model } : {}), ...(effort ? { effort } : {}),
      ...(fast !== null ? { serviceTier: fast ? "priority" : "default" } : {}) });
    if (answer.ok !== true) throw new AitermError(`CODEX_MODEL_SWITCH_REFUSED vendor=codex session=${name}\nThe host did not accept the setting (${JSON.stringify(answer).slice(0, 200)}).`, 2);
  }
  if (model) withExecutionPreparation(name, () => { meta.model = model; writeAgentMetadata(meta); });
  if (fast !== null) recordAgentFast(meta, fast);
  return { schema: "aiterm.agent-configure-result.v1", session_id: name, provider: meta.kind, harness: agentHarness(meta), model, reasoning_effort: effort,
    fast: typeof meta.fast === "boolean" ? meta.fast : null, applies_from: "next_turn" };
}


type ConfigureReceiptWithReadback = AgentConfigureResult & {
  acp_readback?: { model: string; reasoning_effort: string | null };
};

async function configureAntigravityMachineSeat(name: string, meta: AgentMetadata, model: string | null, effort: string | null, fast: boolean | null,
  beforeChange: () => void): Promise<ConfigureReceiptWithReadback | null> {
  if (fast === true) throw new FastModeError("FAST_MODE_NOT_SUPPORTED", "Antigravity CLI has no fast switch. Settings were not changed.");
  const idle = () => {
    if (tryLoadAgentMetadata(name)?.launch_id !== meta.launch_id || observeSessionGeneration(name).launch_id !== meta.launch_id)
      throw new ExecutionError("EXECUTION_STALE_GENERATION");
    const state = readAcpMachineState(meta);
    return state?.ready && state.state === "idle" && state.session_id === meta.vendor_session_id ? state : null;
  };
  const initial = idle();
  if (!initial) return null;
  let options = initial.started?.config_option_ids ?? [];
  let values: { id?: unknown; currentValue?: unknown }[] | undefined;
  let confirmedFamily: string | null = null;
  const current = (list: { id?: unknown; currentValue?: unknown }[], id: string) => list.find(option => option?.id === id)?.currentValue;
  for (const [configId, value] of [["model", model], ["thought_level", effort]] as const) {
    if (value === null) continue;
    if (!options.includes(configId))
      throw new AitermError(`ANTIGRAVITY_ACP_CONFIG_UNSUPPORTED: ${configId} is not among this seat's settings.`, 2);
    const issued = await withExecutionNativeAdmission(name, () => {
      if (!idle()) throw agentConfigureNotReady(name);
      const offset = fs.statSync(agentAcpMachineFilePath(name, meta.launch_id, "stream")).size;
      beforeChange();
      beforeExecutionEffect(name);
      const [item] = appendAcpInput(meta, [{ type: "control", request: { subtype: "set_config_option", configId, value } }]);
      return { requestId: item.request_id!, offset };
    });
    const answer = await waitAcpControlReply(meta, issued.requestId, issued.offset);
    if (answer.ok !== true) throw new AitermError(`ANTIGRAVITY_ACP_CONFIG_REFUSED: The official ACP did not accept the setting (${JSON.stringify(answer).slice(0, 200)}).`, 2);
    const reported = (answer.result as { configOptions?: unknown } | undefined)?.configOptions;
    // agy answers a composite catalog id (<family>-<effort>) with family-only model + thought_level, so the model step also accepts that readback.
    const family = Array.isArray(reported) ? current(reported, "model") : undefined;
    const level = Array.isArray(reported) ? current(reported, "thought_level") : undefined;
    const confirmed = !Array.isArray(reported) ? false : configId === "model"
      ? family === value || (typeof family === "string" && typeof level === "string" && level.length > 0 && value === `${family}-${level}`)
      : level === value && (confirmedFamily === null || family === confirmedFamily);
    if (!Array.isArray(reported) || !confirmed)
      throw new AitermError("ANTIGRAVITY_ACP_CONFIG_UNCONFIRMED: Could not confirm the current value from the official ACP.", 2);
    if (configId === "model") confirmedFamily = family as string;
    values = reported;
    options = reported.flatMap(option => typeof option?.id === "string" ? [option.id] : []);
  }
  const observedModel = values?.find(option => option?.id === "model")?.currentValue;
  const observedEffort = values?.find(option => option?.id === "thought_level")?.currentValue;
  const readbackModel = typeof observedModel === "string" ? observedModel : model;
  if (model !== null && observedModel !== confirmedFamily)
    throw new AitermError("ANTIGRAVITY_ACP_CONFIG_UNCONFIRMED: The official ACP's model does not match the request.", 2);
  // The resume recipe needs meta.model and the template to agree, so both hold the observed family, not the requested ID.
  if (readbackModel) withExecutionPreparation(name, () => {
    if (tryLoadAgentMetadata(name)?.launch_id !== meta.launch_id) throw new ExecutionError("EXECUTION_STALE_GENERATION");
    meta.model = readbackModel;
    writeAgentMetadata(meta);
  });
  return { schema: "aiterm.agent-configure-result.v1", session_id: name, provider: "antigravity", harness: "antigravity-machine",
    model, reasoning_effort: effort, fast: typeof meta.fast === "boolean" ? meta.fast : null, applies_from: "next_turn",
    ...(readbackModel && values ? { acp_readback: { model: readbackModel,
      reasoning_effort: typeof observedEffort === "string" ? observedEffort : null } } : {}) };
}

async function configureOpenCodeSeat(name: string, meta: AgentMetadata, model: string | null, effort: string | null, fast: boolean | null,
  beforeChange: () => void): Promise<ConfigureReceiptWithReadback | null> {
  if (fast === true) throw new FastModeError("FAST_MODE_NOT_SUPPORTED", "OpenCode has no fast switch. Settings were not changed.");
  const idle = () => {
    if (tryLoadAgentMetadata(name)?.launch_id !== meta.launch_id || observeSessionGeneration(name).launch_id !== meta.launch_id)
      throw new ExecutionError("EXECUTION_STALE_GENERATION");
    const state = readAcpMachineState(meta);
    return state?.ready && state.state === "idle" && state.session_id === meta.vendor_session_id ? state : null;
  };
  if (!idle()) return null;
  let values: { id?: unknown; currentValue?: unknown }[] = [];
  const current = (id: string): string | null => {
    const value = values.find(option => option?.id === id)?.currentValue;
    return typeof value === "string" ? value : null;
  };
  for (const [configId, value] of [["model", model], ["effort", effort]] as const) {
    if (value === null) continue;
    const issued = await withExecutionNativeAdmission(name, () => {
      if (!idle()) throw agentConfigureNotReady(name);
      const offset = fs.statSync(agentAcpMachineFilePath(name, meta.launch_id, "stream")).size;
      beforeChange();
      beforeExecutionEffect(name);
      const [item] = appendAcpInput(meta, [{ type: "control", request: { subtype: "set_config_option", configId, value } }]);
      return { requestId: item.request_id!, offset };
    });
    const answer = await waitAcpControlReply(meta, issued.requestId, issued.offset);
    if (answer.ok !== true) throw new AitermError(`OPENCODE_ACP_CONFIG_REFUSED: OpenCode did not accept ${configId}=${value} (${JSON.stringify(answer).slice(0, 200)}).`, 2);
    const reported = (answer.result as { configOptions?: unknown } | undefined)?.configOptions;
    values = Array.isArray(reported) ? reported : [];
    if (current(configId) !== value) throw new AitermError(`OPENCODE_ACP_CONFIG_UNCONFIRMED: Could not confirm ${configId}=${value} from OpenCode.`, 2);
  }
  const readbackModel = current("model");
  if (readbackModel) withExecutionPreparation(name, () => {
    if (tryLoadAgentMetadata(name)?.launch_id !== meta.launch_id) throw new ExecutionError("EXECUTION_STALE_GENERATION");
    meta.model = readbackModel;
    writeAgentMetadata(meta);
  });
  return { schema: "aiterm.agent-configure-result.v1", session_id: name, provider: "opencode", harness: "opencode-machine",
    model, reasoning_effort: effort, fast: typeof meta.fast === "boolean" ? meta.fast : null, applies_from: "next_turn",
    ...(readbackModel ? { acp_readback: { model: readbackModel, reasoning_effort: current("effort") } } : {}) };
}

async function configureCursorMachineSeat(name: string, meta: AgentMetadata, model: string | null, effort: string | null, fast: boolean | null,
  beforeChange: () => void): Promise<ConfigureReceiptWithReadback | null> {
  validateCursorModelEffort(model, effort);
  if (!model && effort) throw new AitermError("To change Cursor reasoning_effort, specify model as well", 2);
  const bin = meta.agent_executable ?? resolveAgentBin("cursor");
  if (model && bin) {
    await assertCursorModelAvailable(bin, meta.cwd ?? process.cwd(), model, effort);
    if (fast === true && !modelIsFastVariant("cursor", model)) {
      const fastIds = Object.keys((await cursorModelChoices(bin, meta.cwd ?? process.cwd())).fast_ids ?? {});
      if (!fastIds.some(key => key === model || key.startsWith(`${model}-`))) {
        throw new FastModeError("FAST_MODE_NOT_SUPPORTED", `Cursor ${model} has no fast version. Settings were not changed.`);
      }
    }
  }
  const idle = () => {
    if (tryLoadAgentMetadata(name)?.launch_id !== meta.launch_id || observeSessionGeneration(name).launch_id !== meta.launch_id)
      throw new ExecutionError("EXECUTION_STALE_GENERATION");
    const state = readAcpMachineState(meta);
    return state?.ready && state.state === "idle" && (!meta.vendor_session_id || state.session_id === meta.vendor_session_id) ? state : null;
  };
  const initial = idle();
  if (!initial) return null;
  const rawEffectiveModel = model ?? meta.model ?? initial.current?.model ?? initial.started?.model ?? null;
  const baseModel = rawEffectiveModel ? rawEffectiveModel.replace(/-fast$/, "") : null;
  const effectiveFast = fast ?? (meta.fast === true);
  const modelArg = baseModel ? cursorModelArgument(baseModel, effort, effectiveFast) : null;
  if (modelArg) {
    const issued = await withExecutionNativeAdmission(name, () => {
      if (!idle()) throw agentConfigureNotReady(name);
      const offset = fs.statSync(agentAcpMachineFilePath(name, meta.launch_id, "stream")).size;
      beforeChange();
      beforeExecutionEffect(name);
      const [item] = appendAcpInput(meta, [{ type: "control", request: { subtype: "set_model", modelId: modelArg } }]);
      return { requestId: item.request_id!, offset };
    });
    const answer = await waitAcpControlReply(meta, issued.requestId, issued.offset);
    if (answer.ok !== true)
      throw new AitermError(`CURSOR_ACP_CONFIG_REFUSED: The official ACP did not accept the model setting (${JSON.stringify(answer).slice(0, 200)}).`, 2);
  }
  if (model) withExecutionPreparation(name, () => {
    if (tryLoadAgentMetadata(name)?.launch_id !== meta.launch_id) throw new ExecutionError("EXECUTION_STALE_GENERATION");
    meta.model = model;
    writeAgentMetadata(meta);
  });
  if (fast !== null) recordAgentFast(meta, fast);
  return {
    schema: "aiterm.agent-configure-result.v1",
    session_id: name,
    provider: "cursor",
    harness: "cursor-machine",
    model,
    reasoning_effort: effort,
    fast: typeof meta.fast === "boolean" ? meta.fast : null,
    applies_from: "next_turn",
  };
}

async function configureGrokMachineSeat(name: string, meta: AgentMetadata, model: string | null, effort: string | null, fast: boolean | null,
  beforeChange: () => void): Promise<ConfigureReceiptWithReadback | null> {
  const bin = meta.agent_executable ?? resolveAgentBin("grok");
  let nextModel = model;
  if (model && bin) {
    await assertGrokModelAvailable(bin, meta.cwd ?? process.cwd(), model);
    if ((fast ?? (meta.fast === true)) && !modelIsFastVariant("grok", model)) {
      const fastIds = (await grokCatalogForFast(bin, meta.cwd ?? process.cwd(), model)).fast_ids ?? {};
      if (fastIds[model]) nextModel = fastIds[model];
      else if (fast === true) {
        throw new FastModeError("FAST_MODE_NOT_SUPPORTED",
          `Grok ${model} has no fast-version model (models with a fast version: ${Object.keys(fastIds).join(", ") || "none"}). Settings were not changed.`);
      }
    }
  }
  const idle = () => {
    if (tryLoadAgentMetadata(name)?.launch_id !== meta.launch_id || observeSessionGeneration(name).launch_id !== meta.launch_id)
      throw new ExecutionError("EXECUTION_STALE_GENERATION");
    const state = readAcpMachineState(meta);
    return state?.ready && state.state === "idle" && (!meta.vendor_session_id || state.session_id === meta.vendor_session_id) ? state : null;
  };
  const initial = idle();
  if (!initial) return null;
  if (!model && fast !== null && bin) {
    const currentModel = meta.model ?? initial.current?.model ?? initial.started?.model ?? null;
    if (currentModel) {
      const fastIds = (await grokCatalogForFast(bin, meta.cwd ?? process.cwd(), currentModel)).fast_ids ?? {};
      if (fast === true) {
        if (modelIsFastVariant("grok", currentModel)) nextModel = currentModel;
        else if (fastIds[currentModel]) nextModel = fastIds[currentModel];
        else throw new FastModeError("FAST_MODE_NOT_SUPPORTED", `Grok ${currentModel} has no fast-version model. Settings were not changed.`);
      } else {
        const base = Object.entries(fastIds).find(([, fastId]) => fastId === currentModel)?.[0];
        if (base) nextModel = base;
      }
    }
  }
  let configIds = initial.started?.config_option_ids ?? [];
  let confirmedModel: string | null = nextModel;
  let confirmedEffort: string | null = effort;
  if (nextModel) {
    const request: Record<string, unknown> = configIds.includes("model")
      ? { subtype: "set_config_option", configId: "model", value: nextModel }
      : { subtype: "set_model", modelId: nextModel };
    const issued = await withExecutionNativeAdmission(name, () => {
      if (!idle()) throw agentConfigureNotReady(name);
      const offset = fs.statSync(agentAcpMachineFilePath(name, meta.launch_id, "stream")).size;
      beforeChange();
      beforeExecutionEffect(name);
      const [item] = appendAcpInput(meta, [{ type: "control", request }]);
      return { requestId: item.request_id!, offset };
    });
    const answer = await waitAcpControlReply(meta, issued.requestId, issued.offset);
    if (answer.ok !== true)
      throw new AitermError(`GROK_ACP_CONFIG_REFUSED: The official ACP did not accept the model setting (${JSON.stringify(answer).slice(0, 200)}).`, 2);
    const reported = (answer.result as { configOptions?: unknown } | undefined)?.configOptions;
    if (Array.isArray(reported)) {
      configIds = reported.flatMap(option => typeof option?.id === "string" ? [option.id] : []);
      const found = reported.find(option => option?.id === "model")?.currentValue;
      if (typeof found === "string") confirmedModel = found;
    }
  }
  if (effort) {
    if (configIds.length > 0 && !configIds.includes("reasoning_effort"))
      throw new AitermError("GROK_ACP_CONFIG_UNSUPPORTED: reasoning_effort is not among this model's settings.", 2);
    const issued = await withExecutionNativeAdmission(name, () => {
      if (!idle()) throw agentConfigureNotReady(name);
      const offset = fs.statSync(agentAcpMachineFilePath(name, meta.launch_id, "stream")).size;
      beforeChange();
      beforeExecutionEffect(name);
      const [item] = appendAcpInput(meta, [{ type: "control", request: { subtype: "set_config_option", configId: "reasoning_effort", value: effort } }]);
      return { requestId: item.request_id!, offset };
    });
    const answer = await waitAcpControlReply(meta, issued.requestId, issued.offset);
    if (answer.ok !== true)
      throw new AitermError(`GROK_ACP_CONFIG_REFUSED: The official ACP did not accept the reasoning_effort setting (${JSON.stringify(answer).slice(0, 200)}).`, 2);
    const reported = (answer.result as { configOptions?: unknown } | undefined)?.configOptions;
    if (Array.isArray(reported)) {
      const found = reported.find(option => option?.id === "reasoning_effort")?.currentValue;
      if (typeof found === "string") confirmedEffort = found;
    }
  }
  if (model) withExecutionPreparation(name, () => {
    if (tryLoadAgentMetadata(name)?.launch_id !== meta.launch_id) throw new ExecutionError("EXECUTION_STALE_GENERATION");
    meta.model = model;
    writeAgentMetadata(meta);
  });
  if (fast !== null) recordAgentFast(meta, fast);
  else if (model) recordAgentFast(meta, nextModel !== model || modelIsFastVariant("grok", model));
  return {
    schema: "aiterm.agent-configure-result.v1",
    session_id: name,
    provider: "grok",
    harness: "grok-machine",
    model,
    reasoning_effort: effort,
    fast: typeof meta.fast === "boolean" ? meta.fast : null,
    applies_from: "next_turn",
    ...(confirmedModel ? { acp_readback: { model: confirmedModel, reasoning_effort: confirmedEffort } } : {}),
  };
}

/** 返りの null は、席の画面が番の最中を示していて、何も打っていない時。 */
async function configureAgentInLock(
  name: string,
  model: string | null,
  effort: string | null,
  fast: boolean | null,
  beforeChange: () => void,
): Promise<ConfigureReceiptWithReadback | null> {
  // 席の控えは、行列の順番が来てから読む（前の送信が書いた分を、古い控えで上書きしない）。
  const meta = loadAgentMetadata(name);
  bindCompletedInitialPrompt(meta);
  if (isCodexMachine(meta)) return configureCodexMachineSeat(name, meta, model, effort, fast, beforeChange);
  if (meta.kind === "antigravity" && meta.antigravity_harness === "antigravity-machine")
    return configureAntigravityMachineSeat(name, meta, model, effort, fast, beforeChange);
  if (isCursorMachine(meta)) return configureCursorMachineSeat(name, meta, model, effort, fast, beforeChange);
  if (isGrokMachine(meta)) return configureGrokMachineSeat(name, meta, model, effort, fast, beforeChange);
  if (meta.kind === "opencode") return configureOpenCodeSeat(name, meta, model, effort, fast, beforeChange);
  let seatEnv: NodeJS.ProcessEnv | null | undefined;
  const claudeSeatEnv = async () => seatEnv === undefined ? (seatEnv = await claudeSeatCatalogEnv(name, meta)) : seatEnv;
  // A close or relaunch can come during an awaited vendor check: nothing is changed on another launch.
  const sameLaunch = () => {
    if (tryLoadAgentMetadata(name)?.launch_id !== meta.launch_id) throw new ExecutionError("EXECUTION_STALE_GENERATION");
  };
  // Codexは回答を流している間、動作中の行を出さない（ADR 0101）。送信と同じく記録の番の開始を見て、動いている席へ命令を打たない。
  // A running Claude turn is changed in place only for model/effort(low-max), with no goal running (model-configuration.md, b8).
  let inTurn = false;
  if (isAgentTuiBusy(meta.kind, captureScreen(name, AGENT_TUI_READY_LINES))
    || (meta.kind === "codex" && codexRunningTurn(meta) !== null && observeSession(name, undefined, await readProcessTableAhead()).harness_alive === true)) {
    inTurn = meta.kind === "claude" && fast === null && (model !== null || effort !== null) && model?.toLowerCase() !== "opusplan"
      && (effort === null || CLAUDE_EFFORTS.has(effort)) && !(await claudeGoalActive(name, meta));
    if (!inTurn) return null;
  }
  const { ready, codexRateLimitModelSwitch } = inTurn ? { ready: { ready: true, lastScreen: "" }, codexRateLimitModelSwitch: false }
    : await waitAgentTuiReadyAfterCodexRateLimitRecovery(name, meta, AGENT_TUI_READY_TIMEOUT_MS);
  if (!ready.ready) {
    if (codexRateLimitModelSwitch) {
      throw new AitermError(
        `CODEX_RATE_LIMIT_MODEL_SWITCH_RECOVERY_FAILED: ${codexPaneObservation(ready.lastScreen).reason}. The setting change was not sent.`, 2,
      );
    }
    throw agentConfigureNotReady(name);
  }
  const configured = (): AgentConfigureResult => ({
    schema: "aiterm.agent-configure-result.v1",
    session_id: name,
    provider: meta.kind,
    harness: agentHarness(meta),
    model,
    reasoning_effort: effort,
    fast: typeof meta.fast === "boolean" ? meta.fast : null,
  });
  const rememberModel = (): void => {
    if (!model) return;
    withExecutionPreparation(name, () => {
      meta.model = model;
      writeAgentMetadata(meta);
    });
  };
  if (meta.kind === "antigravity") {
    if (fast === true) throw new FastModeError("FAST_MODE_NOT_SUPPORTED", "Antigravity CLI has no low-latency fast switch. Settings were not changed.");
    const bin = meta.agent_executable ?? resolveAgentBin(meta.kind);
    if (!bin) throw new AitermError("Antigravity CLI was not found", 2);
    const cwd = meta.cwd ?? process.cwd();
    const catalog = await antigravityModelRows(bin, cwd);
    const current = antigravityCurrentModel(captureScreen(name, AGENT_TUI_READY_LINES), catalog);
    if (!current) throw new AitermError("ANTIGRAVITY_CONFIGURATION_UNCONFIRMED: Could not confirm the seat's current model", 2);
    const requested = await resolveAntigravityModel(catalog, model, effort, current, () => antigravityModelChoices(bin, cwd));
    sameLaunch();
    const target = catalog.models.find(item => item.id === requested)!;
    if (target.id !== current) {
      const config = path.join(meta.antigravity_home!, "settings.json");
      await withUserConfigLock(config, async () => {
        const before = readFileOrNull(config) ?? Buffer.from("{}");
        try {
          beforeChange();
          await sendAgentPromptText(name, `/model ${target.id}`, meta.kind);
          const deadline = performance.now() + 10000;
          while (antigravityCurrentModel(captureScreen(name, AGENT_TUI_READY_LINES), catalog) !== target.id) {
            if (performance.now() >= deadline) throw new AitermError("ANTIGRAVITY_CONFIGURATION_UNCONFIRMED: Could not confirm the model after the change", 2);
            await sleep(100);
          }
        } finally { restoreJsonSetting(config, before, ["model"]); }
      });
    }
    withExecutionPreparation(name, () => { meta.model = target.id; meta.fast = false; writeAgentMetadata(meta); });
    return { ...configured(), model: target.id, reasoning_effort: target.default_effort };
  }
  // fast: true は、modelやeffortを替える前に対応を確かめる（断る時は何も変えない）。
  let fastVerified = false;
  if (fast === true && (meta.kind === "claude" || meta.kind === "codex")) {
    const untouched = "Settings were not changed.";
    const bin = meta.agent_executable ?? resolveAgentBin(meta.kind);
    if (!bin) throw new FastModeError("FAST_MODE_UNCONFIRMED", `The CLI for ${agentLabel(meta.kind)} was not found, so fast support could not be checked. ${untouched}`);
    if (meta.kind === "claude") {
      const target = model ?? meta.model;
      if (target === undefined) {
        throw new FastModeError("FAST_MODE_UNCONFIRMED",
          `There is no record of this seat's model (the seat was started by an earlier version of Aiterm), so fast support could not be checked. Pass model as well. ${untouched}`);
      }
      const unavailable = await assertClaudeFastSupported(bin, meta.cwd ?? process.cwd(), target, untouched,
        await claudeSeatEnv() ?? { ...process.env, CLAUDE_CONFIG_DIR: meta.claude_home ?? claudeConfigDir() });
      if (unavailable) throw new FastModeError("FAST_MODE_UNAVAILABLE", `${unavailable.message.replace(/^FAST_MODE_UNAVAILABLE: /, "")} ${untouched}`);
    } else {
      await assertCodexFastSupported(bin, meta.codex_home ?? realCodexHome(), model ?? meta.model ?? null, untouched);
    }
    fastVerified = true;
  }
  /** modelを替えた後、fastを省いた時: harnessは替えた先がfastに対応していなければfastを外す。席の控えを実際へ合わせる。 */
  const dropFastIfUnsupported = async (): Promise<void> => {
    if (fast !== null || !model || meta.fast !== true) return;
    const bin = meta.agent_executable ?? resolveAgentBin(meta.kind);
    if (!bin) return;
    const catalog = meta.kind === "claude" ? await claudeModelChoices(bin, meta.cwd ?? process.cwd(), await claudeSeatEnv() ?? process.env) : await codexModelChoices(bin, true);
    if (!catalog.fast_ids?.[model]) recordAgentFast(meta, false);
  };

  if (meta.kind === "claude") {
    // ultracodeはClaude Codeが自分で「this session only」と返すsession設定で、選ぶ画面には出ない。
    const level = effort && CLAUDE_EFFORTS.has(effort) ? effort : null;
    if (effort && !level && effort !== "ultracode") {
      throw new AitermError("Claude Code reasoning_effort must be one of low/medium/high/xhigh/max/ultracode. Settings were not changed.", 2);
    }
    if (isClaudeMachine(meta)) {
      // a471: the host turns these into set_model / apply_flag_settings control requests; no picker, no screen keys.
      if (model?.toLowerCase() === "opusplan")
        throw new AitermError(`CLAUDE_MODEL_NOT_SELECTABLE vendor=claude session=${name}\nA machine seat cannot select opusplan from inside the seat (specify it as the launch model). Settings were not changed.`, 2);
      if (model || level || fast !== null) { beforeChange(); await configureClaudeMachineSeat(name, { model, effort: level, fast }); }
      if (effort && !level) {
        beforeChange();
        await sendAgentPromptText(name, `/effort ${effort}`);
        if (!(await waitAgentTuiReady(name, meta, AGENT_TUI_READY_TIMEOUT_MS)).ready) throw new AitermError(`Could not confirm that the Claude effort change completed`, 2);
      }
      rememberModel();
      if (fast !== null) recordAgentFast(meta, fast);
      return configured();
    }
    if (model?.toLowerCase() === "opusplan") await switchClaudeOpusPlan(name, meta, beforeChange);
    if (model || level) {
      const restoreSize = inTurn ? await tallenPaneForPicker(name) : null;
      try {
        await configureClaudeForSessionOnly(name, meta, model, level, beforeChange, { ...agentModelUi(name), ready: () => waitAgentTuiReady(name, meta, AGENT_TUI_READY_TIMEOUT_MS) },
          await claudeSeatEnv() ?? process.env, inTurn);
      } finally { restoreSize?.(); }
    }
    if (effort && !level) {
      beforeChange();
      await sendAgentPromptText(name, `/effort ${effort}`);
      const effortReady = await waitAgentTuiReady(name, meta, AGENT_TUI_READY_TIMEOUT_MS);
      if (!effortReady.ready) throw new AitermError(`Could not confirm that the Claude effort change completed`, 2);
    }
    rememberModel();
    if (fast !== null) { beforeChange(); recordAgentFast(meta, await switchClaudeFast(name, meta, fast, fastVerified)); }
    else await dropFastIfUnsupported();
    return configured();
  }

  if (meta.kind === "cursor") {
    validateCursorModelEffort(model, effort);
    if (!model && effort) throw new AitermError("To change Cursor reasoning_effort, specify model as well", 2);
    if (model) {
      const bin = resolveAgentBin("cursor");
      if (!bin) throw new AitermError("The CLI for Cursor Agent CLI was not found", 2);
      await assertCursorModelAvailable(bin, meta.cwd ?? process.cwd(), model, effort);
      if (fast === true && !modelIsFastVariant("cursor", model)) {
        // そのmodelのどの組にもfast版が無ければ、modelを替える前に断る（組ごとの有無は、替えた後のパラメータの画面で分かる）。
        const fastIds = Object.keys((await cursorModelChoices(bin, meta.cwd ?? process.cwd())).fast_ids ?? {});
        if (!fastIds.some((key) => key === model || key.startsWith(`${model}-`))) {
          throw new FastModeError("FAST_MODE_NOT_SUPPORTED", `Cursor ${model} has no fast version. Settings were not changed.`);
        }
      }
    }
    sameLaunch();
    // Cursor TUIの `/model <base model>` はmodelを直接切り替える一方、flatten済みcatalog ID
    // （例: gpt-5.6-luna-high）を渡すとno matchesのfilter画面へ入る。effortは標準model pickerの
    // parameter editorで選び、同じsessionと会話contextを保つ。
    // Cursorは選んだmodelとパラメータを、利用者の既定（cli-config.json）へも書く版がある。席だけの替えにするため、直前の値へ戻す。
    if (model) await keepingCursorDefaults(meta, async () => {
      beforeChange();
      await sendAgentPromptText(name, `/model ${model}`, meta.kind);
      const modelReady = await waitAgentTuiReady(name, meta, AGENT_TUI_READY_TIMEOUT_MS);
      if (!modelReady.ready) throw new AitermError("Could not confirm that the Cursor model change completed", 2);
      if (!effort) return;
      await sendAgentPromptText(name, "/model", meta.kind);
      await waitCursorPickerView(name, "list");
      sendMenuChoice(name, "Tab");
      const parameterScreen = await waitCursorPickerView(name, "parameters");
      const navigation = cursorEffortNavigation(parameterScreen, effort);
      if (!(await moveCursorParameterTo(name, navigation.label))) {
        sendMenuChoice(name, "Escape");
        await waitCursorPickerView(name, "list").catch(() => undefined);
        sendMenuChoice(name, "Escape");
        await redrawCursorComposer(name);
        throw new AitermError(`Could not move to the ${navigation.label} row on the Cursor parameter screen. No reasoning effort was selected.`, 2);
      }
      sendMenuChoice(name, "Enter");
      let selected = false;
      for (const deadline = performance.now() + CURSOR_FAST_ROW_TIMEOUT_MS; !selected && performance.now() < deadline; await sleep(100)) {
        selected = cursorEffortSelected(captureScreen(name, AGENT_TUI_READY_LINES), navigation.label);
      }
      if (!selected) throw new AitermError(`Could not confirm the Cursor ${navigation.label} ✓ screen`, 2);
      sendMenuChoice(name, "Escape");
      await waitCursorPickerView(name, "list");
      sendMenuChoice(name, "Enter");
      await waitCursorPickerView(name, null);
      await redrawCursorComposer(name);
      const effortReady = await waitAgentTuiReady(name, meta, AGENT_TUI_READY_TIMEOUT_MS);
      if (!effortReady.ready) throw new AitermError("Could not confirm that the Cursor reasoning effort change completed", 2);
    });
    rememberModel();
    if (fast !== null) { beforeChange(); recordAgentFast(meta, await switchCursorFast(name, meta, fast)); }
    else if (model) {
      // modelを替えた後の実際の状態を、見出しのmodelの表示で読む。
      const shown = cursorHeaderShowsFast(captureScreen(name, AGENT_TUI_READY_LINES));
      if (shown !== null) recordAgentFast(meta, shown);
    }
    return configured();
  }

  if (meta.kind === "grok") {
    // Grokのfastは別のmodel ID。modelを替える時は、頼まれた（省略なら席の今の）fastに合わせて、渡すIDを決める。
    let next = model;
    if (model) {
      const bin = resolveAgentBin(meta.kind);
      if (!bin) throw new AitermError(`The CLI for ${agentLabel(meta.kind)} was not found`, 2);
      await assertGrokModelAvailable(bin, meta.cwd ?? process.cwd(), model);
      if ((fast ?? (meta.fast === true)) && !modelIsFastVariant("grok", model)) {
        const fastIds = (await grokCatalogForFast(bin, meta.cwd ?? process.cwd(), model)).fast_ids ?? {};
        if (fastIds[model]) next = fastIds[model];
        else if (fast === true) {
          throw new FastModeError("FAST_MODE_NOT_SUPPORTED",
            `Grok ${model} has no fast-version model (models with a fast version: ${Object.keys(fastIds).join(", ") || "none"}). Settings were not changed.`);
        }
      }
    }
    sameLaunch();
    if (model || effort) {
      // `/model` はGrokが利用者の既定（[models].default）へも書くので、切り替えの直前の値へ戻す。
      beforeChange();
      await sendGrokModelCommand(name, meta, next ? `/model ${next}${effort ? ` ${effort}` : ""}` : `/effort ${effort}`, next, effort);
      if (model) {
        rememberModel();
        recordAgentFast(meta, next !== model || modelIsFastVariant("grok", model));
      }
    }
    if (!model && fast !== null) { beforeChange(); recordAgentFast(meta, await switchGrokFast(name, meta, fast)); }
    return configured();
  }

  // `/model` の選択は、利用者のconfig.tomlへ model と model_reasoning_effort を既定として保存する。席だけの替えにするため、直前の値へ戻す。
  if (model || effort) {
    await keepingCodexDefaults(meta.agent_executable ?? resolveAgentBin("codex"), meta.codex_home ?? realCodexHome(),
      ["model", "model_reasoning_effort"], () => configureCodexModel(name, model, effort, beforeChange, { ...agentModelUi(name), waitForText: text => waitForScreenText(name, text) }));
  }
  rememberModel();
  if (fast !== null) { beforeChange(); recordAgentFast(meta, await switchCodexFast(name, meta, fast, fastVerified)); }
  else await dropFastIfUnsupported();
  return configured();
}



export function __testCodexConfigureChoices(screen: string, model: string, effort: string): {
  model: string | null;
  effort: string | null;
  more: string | null;
} {
  return {
    model: codexModelChoice(screen, model),
    effort: codexEffortChoice(screen, effort),
    more: codexMoreReasoningChoice(screen),
  };
}

// v0.16.0: 親をブロックする wait 経路は廃止した。send は ready gate と submit 分離を内蔵した
// dispatch として即返り、event_cursor（送信直前のharness完了正本境界）を receipt で返す。
// 完了通知は aiterm-wait（--cursor で境界を渡す）、回収は pty_read / claude_turn recover が担う。
export const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp"]);

const IMAGE_MEDIA_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
};

/**
 * 添付画像パスの境界検査。絶対パス・対応拡張子・既存ファイルであることを検証して返す。
 */
export function validateAttachedImages(images: readonly string[] | undefined): readonly string[] {
  if (!images || images.length === 0) return [];
  return images.map((image, index) => {
    if (typeof image !== "string" || !path.isAbsolute(image)) {
      throw new AitermError(`Specify image[${index}] as the absolute path of an image file: ${String(image)}`, 2);
    }
    if (!IMAGE_EXTENSIONS.has(path.extname(image).toLowerCase())) {
      throw new AitermError(`The extension of image[${index}] is not supported (png/jpg/jpeg/gif/webp): ${image}`, 2);
    }
    let st: fs.Stats;
    try {
      st = fs.statSync(image);
    } catch {
      throw new AitermError(`Cannot read image[${index}]: ${image}`, 2);
    }
    if (!st.isFile()) throw new AitermError(`image[${index}] is not a file: ${image}`, 2);
    return image;
  });
}

/** Build the Codex app-server user content from literal text and validated structured image paths (never parses prompt text). */
export function buildCodexMachineUserContent(
  text: string,
  images: readonly string[] | undefined,
): string | Array<{ type: "text"; text: string; text_elements: [] } | { type: "localImage"; path: string }> {
  if (!images || images.length === 0) return text;
  const body = text.trim().length > 0 ? text : "Please check the attached images.";
  return [
    { type: "text", text: body, text_elements: [] },
    ...images.map(image => ({ type: "localImage" as const, path: image })),
  ];
}

/** 画像添付がある時に省略・空白のみの prompt を既定文言へ正規化する。 */
export function normalizeImagePrompt(prompt: string | null | undefined, hasImages: boolean): string | null {
  if (typeof prompt === "string" && prompt.trim().length > 0) return prompt;
  return hasImages ? "Please check the attached images." : (prompt ?? null);
}

export const CLAUDE_MACHINE_IMAGE_MAX_BYTES = 100 * 1024 * 1024;
/** Aggregate raw image limit per user message (an out-of-memory ceiling only). stream_read returns a line longer than its 8 MiB window by widening the window. */
export const CLAUDE_MACHINE_IMAGE_TOTAL_MAX_BYTES = 100 * 1024 * 1024;
/** base64 (4/3x) of the total plus 1 MiB of JSON framing and text. */
const CLAUDE_MACHINE_USER_LINE_MAX_BYTES = Math.ceil(CLAUDE_MACHINE_IMAGE_TOTAL_MAX_BYTES / 3) * 4 + 1024 * 1024;

/** Read at most `maxBytes` from an already-opened regular file descriptor using non-blocking open on POSIX and one fixed buffer. */
function imageTooLarge(message: string): AitermError {
  return Object.assign(new AitermError(message, 2), { refusalCode: "IMAGE_TOO_LARGE", sendEffect: "not_started" as const });
}

function readBoundedImageFile(imagePath: string, maxBytes: number, errorMessage: () => string): Buffer {
  const openFlags = process.platform === "win32"
    ? fs.constants.O_RDONLY
    : fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0);
  let fd: number;
  try {
    fd = fs.openSync(imagePath, openFlags);
  } catch {
    throw new AitermError(`Cannot read the image file: ${imagePath}`, 2);
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) throw new AitermError(`The image path is not a file: ${imagePath}`, 2);
    if (st.size > maxBytes) throw imageTooLarge(errorMessage());
    // One buffer sized from the file (never the 100 MiB cap) plus 1 overflow byte; zero Buffer.concat.
    const limit = Math.min(st.size, maxBytes) + 1;
    const out = Buffer.allocUnsafe(limit);
    let total = 0;
    while (total < limit) {
      const n = fs.readSync(fd, out, total, Math.min(64 * 1024, limit - total), null);
      if (n === 0) break;
      total += n;
      if (total > maxBytes) throw imageTooLarge(errorMessage());
    }
    return out.subarray(0, total);
  } catch (e) {
    if (e instanceof AitermError) throw e;
    throw new AitermError(`Cannot read the image file: ${imagePath}`, 2);
  } finally {
    try { fs.closeSync(fd); } catch { /* ignore */ }
  }
}

/**
 * claude-machine の user.message.content を構築する。
 * 検証済みの構造化画像配列のみを Anthropic Messages API 形式の base64 image ブロックへ変換し、本文の文字列解析は一切行わない。
 * 個別・合計サイズの上限を送信予約前に同一 fd の上限付き読込で検査し、--replay-user-messages で stream_read (8 MiB) を詰まらせない。
 */
export function buildClaudeMachineUserContent(
  text: string,
  images?: readonly string[],
): string | Array<Record<string, unknown>> {
  if (!images || images.length === 0) return text;
  const blocks: Array<Record<string, unknown>> = [];
  if (text.trim().length > 0) blocks.push({ type: "text", text });
  let totalRawBytes = 0;
  for (const imagePath of images) {
    const mediaType = IMAGE_MEDIA_TYPES[path.extname(imagePath).toLowerCase()];
    if (!mediaType) throw new AitermError(`Unsupported image extension (png/jpg/jpeg/gif/webp): ${imagePath}`, 2);
    const remainingTotal = CLAUDE_MACHINE_IMAGE_TOTAL_MAX_BYTES - totalRawBytes;
    const budget = Math.min(CLAUDE_MACHINE_IMAGE_MAX_BYTES, remainingTotal);
    const isTotalCap = remainingTotal < CLAUDE_MACHINE_IMAGE_MAX_BYTES;
    const buf = readBoundedImageFile(imagePath, budget, () =>
      isTotalCap
        ? `画像ファイルが上限サイズを超えています（添付画像の合計の上限 ${CLAUDE_MACHINE_IMAGE_TOTAL_MAX_BYTES} bytes）`
        : `画像ファイルが上限サイズを超えています（上限 ${CLAUDE_MACHINE_IMAGE_MAX_BYTES} bytes）: ${imagePath}`,
    );
    totalRawBytes += buf.length;
    blocks.push({ type: "image", source: { type: "base64", media_type: mediaType, data: buf.toString("base64") } });
  }
  const serializedBytes = Buffer.byteLength(JSON.stringify(blocks), "utf8");
  if (serializedBytes > CLAUDE_MACHINE_USER_LINE_MAX_BYTES) {
    throw imageTooLarge(`画像ファイルが上限サイズを超えています（添付画像を含むメッセージの上限 ${CLAUDE_MACHINE_USER_LINE_MAX_BYTES} bytes）`);
  }
  return blocks.length > 0 ? blocks : text;
}

/**
 * 画像添付。Claude Code／Codex／Grok／Cursorの4 harnessは、本文に書かれた画像ファイルの絶対パスを
 * 自分のfile読取toolで開いて画像として見る（実測 2026-09-04: 赤青の試験画像を全harnessが正しく答えた）。
 * 入力欄へパスを先打鍵する等のharness別操作は不要であり、呼出し側にharnessの癖を覚えさせない。
 * 添付の表現とpath検査はこの1箇所だけが所有する。検査は外部入力（呼出し側が渡すpath）の境界。
 */
export function attachImages(text: string, images: readonly string[] | undefined): string {
  const valid = validateAttachedImages(images);
  if (valid.length === 0) return text;
  const lines = valid.map((image, index) => `[aiterm attached image ${index + 1}/${valid.length}] ${image}`);
  const body = text.trim().length > 0 ? text : "Please check the attached images.";
  return `${body}\n\n${lines.join("\n")}\nCheck the attached images by reading the files above.`;
}

function userHookBlockedMessage(head: string, what: string, detail: string | undefined): string {
  return `${head}\nUSER_HOOK_BLOCKED: A user hook rejected ${what}, so the turn did not start. No completion notice will arrive either. ` +
    `Fix or remove the hook, then send again. Hook output: ${detail ?? "(unknown)"}`;
}

const CURSOR_START_CONFIRM_MS = 3000;
// 送信前hookが動いている間は、確認時間を過ぎても結果を待つ。Windowsではhookごとの起動が遅く、数本続くと3秒を超える
// （fox実測 2026-09-27）。上限は利用者のhookに付く最長のtimeout（60秒）に合わせる。
const CURSOR_PROMPT_HOOK_WAIT_MS = 60_000;

// Cursorは送信前hookの実行中も「Working」だけを出し、拒否されると入力欄を空に戻す。入力欄の残留検査では
// 拒否を見分けられず、成功receiptを返すと親は来ない完了を待ち続ける。turnの開始か拒否の表示を確かめる。
// hookが上限を過ぎてから拒否した時は、完了待ち（observeCursorDone）がoutcome=errorで返す。
async function assertCursorPromptNotHookBlocked(name: string): Promise<void> {
  const deadline = performance.now() + CURSOR_START_CONFIRM_MS;
  const hookDeadline = performance.now() + CURSOR_PROMPT_HOOK_WAIT_MS;
  let screen = "";
  do {
    screen = captureScreen(name, AGENT_TUI_READY_LINES);
    const state = cursorPaneObservation(screen);
    if (state.state === "busy") return;
    if (state.state === "blocked" && state.reason === "user_hook_blocked") {
      throw new AitermError(userHookBlockedMessage(`vendor=cursor session=${name}`, "the sent text", state.detail), 2);
    }
    await sleep(100);
  } while (performance.now() < deadline || (performance.now() < hookDeadline && cursorPromptHooksRunning(screen)));
}

interface AgentDispatchOpts {
  operation_id?: string | null; ready_timeout?: number; force?: boolean; raw?: boolean;
  before_send?: import("./agent-shared.js").BeforeAgentSend;
  // sendAgentMessageが振り分け前に済ませた入力回復。二重に回復しない。
  pane_input_recovery?: string[];
  /** 本文の前に置く1行（`pty_send`の`preface`）。 */
  preface?: string | null;
  /** 検証済みの構造化画像添付。 */
  images?: readonly string[];
}

/** Caller holds the ordinary send admission for the entire resume and submission. */
function verifyAgentResumeNative(meta: AgentMetadata, native: AgentResumeNative, expectedLaunch = meta.launch_id, allowExitedPane = false): void {
  const unavailable = () => new NativeIdentityError("AGENT_RESUME_UNCONFIRMED: The resumed native generation has been replaced.", "native_replaced");
  if (loadAgentMetadata(meta.aiterm_session).launch_id !== expectedLaunch
    || !isDeepStrictEqual(readAgentResumeNative(meta), native)) throw unavailable();
  verifyCreatedNative(native, allowExitedPane);
}
function verifyCreatedNative(native: Omit<AgentResumeNative, "schema" | "launch_id">, allowExitedPane = false): void {
  // native_replaced only when proven; an unreadable listing, display-message failure or identity read is identity_unknown (BugHub 7681ba25).
  const unavailable = () => new NativeIdentityError("AGENT_RESUME_UNCONFIRMED: The created native terminal has been replaced.", "native_replaced");
  const unreadable = (nativeReason: string) => new NativeIdentityError(`AGENT_RESUME_UNCONFIRMED: Could not get the identity of the created native terminal. native_reason=${nativeReason}`, "identity_unknown");
  const listed = () => {
    const sessions = observeExecutionNativeSessions(native.session_id);
    if (sessions.state !== "known") throw unreadable("sessions_list_unreadable");
    if (!sessions.sessions.some(row => row.session_id === native.session_id && row.native_id === native.native_id)) throw unavailable();
  };
  listed();
  const read = () => tmux("display-message", "-p", "-t", nativePaneTarget(native), NATIVE_PANE_FORMAT);
  // tmux 3.7+ blanks a format past its 100 ms budget: an incomplete read is unknown, not a replaced native.
  const incomplete = (r: { code: number; stdout: string }) => {
    const f = r.stdout.replace(/\r?\n$/, "").split("\t");
    return r.code === 0 && (f.length !== 6 || f.slice(0, 4).some(field => !field) || !["0", "1"].includes(f[5]) || (f[4] === "" && f[5] === "0"));
  };
  let pane = read();
  for (let attempt = 1; incomplete(pane) && attempt < 4; attempt++) { pauseSync(50); pane = read(); }
  // A session closed after the listing also reads blank: list again before calling it unknown.
  if (incomplete(pane)) listed();
  if (incomplete(pane)) throw new NativeIdentityError("AGENT_RESUME_UNCONFIRMED: Could not get the identity of the created native. native_reason=display_message_incomplete", "identity_unknown");
  const fields = pane.stdout.trim().split("\t");
  const exited = allowExitedPane && fields[5] === "1";
  // macOS tmux clears pane_pid after exit; only the explicit dead-pane close admits that absence.
  // tmux itself saying the pane/session/server is gone is proof; any other failure (a busy server, a spawn error) is unknown.
  if (pane.code !== 0) throw /can't find|no server running|no such (?:session|pane)/i.test(pane.stderr) ? unavailable() : unreadable(`display_message_failed(status=${pane.code})`);
  if (fields.length !== 6 || fields.slice(0, 4).join("\t") !== [native.native_id, native.session_id, native.server_pid, native.pane_id].join("\t")
    || (fields[4] !== String(native.pane_pid) && !(exited && fields[4] === ""))
    || !["0", "1"].includes(fields[5])) throw unavailable();
  // macOS /bin/ps can stall uninterruptibly, and this runs inside synchronous tmux frames: the five ids are the check.
  // The births are compared once per send, before the frame opens (verifyDarwinBirths).
  if (process.platform === "darwin") return;
  compareBirths(native, readProcessStarts(exited ? [native.server_pid] : [native.server_pid, native.pane_pid], process.platform), exited);
}
/** A stalled macOS /bin/ps must not delay a send for the 10 s default; no answer proves nothing. */
const VERIFY_DARWIN_PS_TIMEOUT_MS = 1000;
async function verifyDarwinBirths(meta: AgentMetadata): Promise<void> {
  if (process.platform !== "darwin") return;
  let native: AgentResumeNative | null;
  try { native = readAgentResumeNative(meta); } catch { return; } // the frame's verify refuses an unreadable record
  if (!native) return;
  verifyAgentResumeNative(meta, native); // the ids first: a gone or replaced pane answers without ps
  compareBirths(native, await readProcessStartsAsync([native.server_pid, native.pane_pid], "darwin", VERIFY_DARWIN_PS_TIMEOUT_MS));
}
function compareBirths(native: Pick<AgentResumeNative, "server_started_identity" | "pane_started_identity">, births: ProcessStart[], exited = false): void {
  const [serverStarted, paneStarted] = births.map(birth => birth.start);
  if ((serverStarted !== null && serverStarted !== native.server_started_identity)
    || (!exited && paneStarted !== null && paneStarted !== native.pane_started_identity))
    throw new NativeIdentityError("AGENT_RESUME_UNCONFIRMED: The created native terminal has been replaced.", "native_replaced");
  // All five tmux ids matched above: a birth probe that did not answer proves nothing and does not refuse. A missing pid still does.
  const refused = births.find(birth => !birth.start && !birth.unanswered);
  if (refused)
    throw new NativeIdentityError(`AGENT_RESUME_UNCONFIRMED: Could not get the identity of the created native. native_reason=process_start_unreadable(${refused.detail})`, "identity_unknown");
}
/** A receipt whose births are still being read (macOS creation); verifyCreatedNative checks only its five ids there. */
const unbornNative = (receipt: NativeSessionReceipt) => ({ ...receipt, server_started_identity: "", pane_started_identity: "" });
/** A native-identity refusal on an input path is typed: input not_sent before the first input effect of the send, unknown after it (caller must never replay). The Japanese message is kept. */
function typedNativeIdentity(error: unknown, name: string, launchId: string, issued = nativeInputIssued()): unknown {
  if (!(error instanceof NativeIdentityError)) return error;
  return new AgentResumeError("AGENT_RESUME_UNCONFIRMED", error.message.replace(/^AGENT_RESUME_UNCONFIRMED: /, ""), name, launchId, null,
    { input: error.inputIssued || issued ? "unknown" : "not_sent", reason: error.nativeReason });
}
function withAgentResumeTarget<T>(meta: AgentMetadata, body: () => T, allowExitedPane = false): T {
  // The send-level record exists with or without a native frame: a frame-less send (no receipt) types its failures from it too.
  return withSendIssuance(record => {
    const typed = (error: unknown): never => { throw typedNativeIdentity(error, meta.aiterm_session, meta.launch_id, record.issued); };
    try {
      const result = withVerifiedAgentResumeTarget(meta, body, allowExitedPane);
      return result instanceof Promise ? result.catch(typed) as T : result;
    } catch (error) { return typed(error); }
  });
}
function withVerifiedAgentResumeTarget<T>(meta: AgentMetadata, body: () => T, allowExitedPane: boolean): T {
  if (hasVerifiedNativeSessionTarget(meta.aiterm_session)) return body();
  let native: AgentResumeNative | null;
  try { native = readAgentResumeNative(meta); }
  catch { throw new NativeIdentityError("AGENT_RESUME_UNCONFIRMED: Could not verify the identity record of the resumed native.", "identity_unknown"); }
  if (!native) {
    if (meta.resumed_from) throw new NativeIdentityError("AGENT_RESUME_UNCONFIRMED: There is no identity record of the resumed native.", "identity_unknown");
    return body();
  }
  return withNativeSessionTarget(native, () => verifyAgentResumeNative(meta, native, meta.launch_id, allowExitedPane), body, allowExitedPane);
}

function confirmedAgentResumeRecipe(meta: AgentMetadata, lifecycle: AgentLifecycle | AgentResumeRecoveryOrigin) {
  const unavailable = () => new AitermError("AGENT_RESUME_UNCONFIRMED: Could not verify the resume information of the saved hibernated conversation.", 2);
  const recipe = readAgentResumeRecipe(meta);
  const expectedRoot = meta.kind === "codex" ? meta.codex_home
    : meta.kind === "cursor" ? meta.cursor_home
    : meta.kind === "grok" ? meta.grok_home
    : meta.kind === "antigravity" ? meta.antigravity_home
    // OpenCode's data directory is the OS user's, not a per-seat record.
    : meta.kind === "opencode" ? recipe?.configuration_root
    : meta.claude_home ?? claudeConfigDir();
  if (lifecycle.socket !== SOCK || !recipe || recipe.launch_id !== meta.launch_id || recipe.kind !== meta.kind
    || recipe.vendor_session_id !== meta.vendor_session_id || lifecycle.recipe_digest !== agentResumeRecipeDigest(recipe)
    || recipe.model !== meta.model || recipe.fast !== meta.fast || recipe.cwd !== meta.cwd || recipe.executable !== meta.agent_executable
    || recipe.configuration_root !== expectedRoot
    || (!isAcpMachineSeat(meta) && (!recipe.model || (!recipe.reasoning_effort && !(meta.kind === "codex" && recipe.reasoning_effort === null && recipe.reasoning_effort_source === "vendor_default"))))
    || (recipe.reasoning_effort_source !== undefined && (meta.kind !== "codex" || recipe.reasoning_effort !== null)) || !isUsableAgentExecutableFile(recipe.executable)
    || !fs.statSync(recipe.cwd).isDirectory()) throw unavailable();
  if (meta.kind === "claude" && !Object.hasOwn(recipe.environment, "CLAUDE_CONFIG_DIR")) throw unavailable();
  if (meta.kind === "codex" && (!lifecycle.resume_proof_digest
    || codexResumeProofDigest(readCodexResumeProof(meta)) !== lifecycle.resume_proof_digest)) throw unavailable();
  return recipe;
}

/** A completion is historical: later legitimate configuration does not revoke it. */
function hasCompletedResumeRecovery(meta: AgentMetadata): boolean {
  const resolution = readAgentResumeResolution(meta);
  if (!resolution) return false;
  if (meta.kind !== "codex" || meta.resumed_from !== resolution.previous_launch_id) return false;
  const origin = previousResumeMetadata(meta);
  const attempt = readAgentResumeAttempt(origin), life = resumeSourceRecord(origin), recipe = readAgentResumeRecipe(origin);
  const native = readAgentResumeNative(meta);
  return !!attempt && attempt.state === "failed" && attempt.next_launch_id === meta.launch_id
    && agentResumeRecordDigest(attempt) === resolution.attempt_digest && !!life
    && (life.schema !== "aiterm.agent-lifecycle.v1" || life.state === "hibernated")
    && life.socket === SOCK && life.recipe_digest === resolution.recipe_digest
    && life.resume_proof_digest === resolution.resume_proof_digest && !!recipe
    && recipe.vendor_session_id === resolution.vendor_session_id && agentResumeRecipeDigest(recipe) === resolution.recipe_digest
    && !!native && agentResumeRecordDigest(native) === resolution.native_digest;
}

function previousResumeMetadata(meta: AgentMetadata): AgentMetadata {
  if (!meta.resumed_from || !/^[a-f0-9]{32}$/.test(meta.resumed_from) || meta.resumed_from === meta.launch_id)
    throw new ExecutionError("EXECUTION_STALE_GENERATION");
  const file = agentMetadataPath(meta.aiterm_session, meta.resumed_from), stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4 * 1024 * 1024) throw new ExecutionError("EXECUTION_STALE_GENERATION");
  const source = JSON.parse(fs.readFileSync(file, "utf8")) as AgentMetadata;
  if (source.kind !== meta.kind || source.aiterm_session !== meta.aiterm_session || source.launch_id !== meta.resumed_from
    || source.codex_home !== meta.codex_home || source.hook_route !== meta.hook_route
    || ["agent_role", "parent_session_id", "delegation_depth", "lineage", "delegation_allowed"].some(key => (source as any)[key] !== (meta as any)[key]))
    throw new ExecutionError("EXECUTION_STALE_GENERATION");
  return source;
}

function resumeSourceRecord(meta: AgentMetadata): AgentLifecycle | AgentResumeRecoveryOrigin | null {
  return readAgentLifecycle(meta) ?? confirmedAgentResumeRecoveryOrigin(meta);
}

function assertFailedCodexNativeAbsent(meta: AgentMetadata, table?: ProcessTable): void {
  const unavailable = () => new AgentResumeError("AGENT_RESUME_UNCONFIRMED", "元のnative不在を確認できません。本文は送信していません。", meta.aiterm_session, meta.launch_id);
  const current = observeExecutionNativeSessions(meta.aiterm_session), native = readAgentResumeNative(meta);
  if (!native || current.state !== "known" || current.sessions.some(row => row.session_id === meta.aiterm_session)) throw unavailable();
  const processes = tableRows(table);
  // Linux's normal resume argv retains the exact vendor UUID, including orphaned CLI processes.
  if (processes.some(row => row.command.includes(meta.vendor_session_id!))) throw unavailable();
  const pane = processes.find(row => row.pid === native.pane_pid);
  if (pane) {
    // The table's lstart is the same text the birth reader records.
    const identity = table ? `darwin:${pane.started_identity}` : processStartIdentities([native.pane_pid], process.platform)[0];
    if (!identity || identity === native.pane_started_identity) throw unavailable();
  }
}

async function prepareColdCodexRecovery(meta: AgentMetadata): Promise<AgentResumeRecoveryOrigin> {
  const recipe = failedCodexResumeRecipe(meta), native = readAgentResumeNative(meta);
  if (!recipe || !native || !meta.resumed_from) throw new AgentResumeError("AGENT_RESUME_UNCONFIRMED", "復帰元を確認できません。本文は送信していません。", meta.aiterm_session, meta.launch_id);
  assertFailedCodexNativeAbsent(meta, await readProcessTableAhead());
  const attempt = readAgentResumeAttempt({ aiterm_session: meta.aiterm_session, launch_id: meta.resumed_from })!;
  const proof = captureCodexRecoveryProof(meta);
  assertFailedCodexNativeAbsent(meta, await readProcessTableAhead());
  if (!isDeepStrictEqual(loadAgentMetadata(meta.aiterm_session), meta) || !isDeepStrictEqual(failedCodexResumeRecipe(meta), recipe))
    throw new ExecutionError("EXECUTION_STALE_GENERATION");
  const value: AgentResumeRecoveryOrigin = { schema: "aiterm.agent-resume-recovery-origin.v1", launch_id: meta.launch_id,
    previous_launch_id: meta.resumed_from, socket: SOCK, at: new Date().toISOString(), failed_attempt_digest: agentResumeRecordDigest(attempt),
    recipe_digest: agentResumeRecipeDigest(readAgentResumeRecipe(meta)!), resume_proof_digest: codexResumeProofDigest(proof),
    previous_native_digest: agentResumeRecordDigest(native) };
  writeAgentResumeRecoveryOrigin(meta, value);
  if (!isDeepStrictEqual(confirmedAgentResumeRecoveryOrigin(meta), value)) throw new ExecutionError("EXECUTION_STALE_GENERATION");
  return value;
}

function failedCodexResumeRecipe(meta: AgentMetadata) {
  if (process.platform !== "linux" || meta.kind !== "codex" || !meta.resumed_from || meta.fast !== false
    || readAgentLifecycle(meta) || readAgentResumeAttempt(meta)) return null;
  const source = previousResumeMetadata(meta);
  const attempt = readAgentResumeAttempt(source), life = resumeSourceRecord(source);
  if (attempt?.state !== "failed" || attempt.next_launch_id !== meta.launch_id || !life
    || (life.schema === "aiterm.agent-lifecycle.v1" && life.state !== "hibernated")) return null;
  const recipe = confirmedAgentResumeRecipe(source, life);
  const current = readAgentResumeRecipe(meta);
  if (!current || recipe.fast || current.launch_id !== meta.launch_id || meta.vendor_session_id !== recipe.vendor_session_id
    || meta.cwd !== recipe.cwd || meta.agent_executable !== recipe.executable || meta.model !== recipe.model || meta.codex_home !== recipe.configuration_root
    || !isDeepStrictEqual({ ...recipe, launch_id: meta.launch_id }, current)) return null;
  return recipe;
}


async function completeFailedCodexResume(meta: AgentMetadata, readyTimeout: number): Promise<AgentMetadata> {
  const name = meta.aiterm_session;
  const unavailable = () => new AgentResumeError("AGENT_RESUME_UNCONFIRMED",
    "同じ会話の復帰準備を確認できません。本文は送信していません。", name, meta.launch_id);
  const recipe = failedCodexResumeRecipe(meta), native = readAgentResumeNative(meta);
  if (!recipe || !native) throw unavailable();
  const source = previousResumeMetadata(meta);
  const attempt = readAgentResumeAttempt(source)!, life = resumeSourceRecord(source)!;
  const verify = () => {
    verifyAgentResumeNative(meta, native);
    if (!isDeepStrictEqual(loadAgentMetadata(name), meta) || !isDeepStrictEqual(readAgentResumeAttempt(source), attempt)
      || !isDeepStrictEqual(failedCodexResumeRecipe(meta), recipe)) throw unavailable();
    const proof = readCodexResumeProof(source);
    if (codexRootTranscript(meta) !== proof.file) throw unavailable();
  };
  const ready = async () => {
    const result = await waitAgentTuiReady(name, meta, readyTimeout);
    const live = observeNativeSession(name, undefined, false, await readProcessTableAhead());
    return result.ready && live.state === "idle" && live.reason === "composer_ready" && live.harness_alive === true;
  };
  return withAgentResumeTarget(meta, async () => {
    verify();
    const initial = observeNativeSession(name, undefined, false, await readProcessTableAhead());
    if (initial.harness_alive !== true || initial.state !== "idle" || initial.reason !== "composer_ready") throw unavailable();
    if (!await ready()) throw unavailable();
    const ui = {
      screen: () => captureScreen(name, AGENT_TUI_READY_LINES),
      command: async (command: string) => {
        await withExecutionNativeAdmission(name, () => {
          verify();
          const draft = codexRecoveryComposer(captureScreen(name, AGENT_TUI_READY_LINES));
          // shortcut: only the accepted native empty composer/placeholder layout; other layouts remain unknown.
          if (draft !== "" && draft !== "Ask Codex to do anything") throw unavailable();
          send(name, command, { enter: false, force: true, raw: true, mark: false, rtk: false, preserveAgentOperation: true });
        });
        await sleep(AGENT_SUBMIT_DELAY_MS);
        await withExecutionNativeAdmission(name, () => {
          verify();
          // Never submit a slash command concatenated with an existing draft.
          if (codexRecoveryComposer(captureScreen(name, AGENT_TUI_READY_LINES)) !== command) throw unavailable();
          sendKey(name, "Enter", { preserveAgentOperation: true });
        });
      },
      text: (text: string) => { verify(); send(name, text, { enter: false, force: true, raw: true, mark: false, rtk: false, preserveAgentOperation: true }); },
      key: (...keys: string[]) => { verify(); sendMenuChoice(name, ...keys); },
      ready,
    };
    let actual = await inspectCodexResumeSettings(recipe.vendor_session_id, ui);
    verify();
    if (!actual || actual.fast !== false) throw unavailable();
    const settingsDiffer = actual.model?.toLowerCase() !== recipe.model?.toLowerCase() || actual.reasoning_effort !== recipe.reasoning_effort;
    const complete = async () => {
      if (settingsDiffer) {
        if (!recipe.model || !recipe.reasoning_effort) throw unavailable();
        await keepingCodexDefaults(recipe.executable, recipe.configuration_root, ["model", "model_reasoning_effort"],
          () => configureCodexModel(name, recipe.model, recipe.reasoning_effort, verify,
            { ...ui, waitForText: text => waitForScreenText(name, text) }));
        verify();
        if (!await ready()) throw unavailable();
        actual = await inspectCodexResumeSettings(recipe.vendor_session_id, ui);
        verify();
      }
      if (!actual || actual.model?.toLowerCase() !== recipe.model?.toLowerCase()
        || actual.reasoning_effort !== recipe.reasoning_effort || actual.fast !== recipe.fast) throw unavailable();
      // Do not recapture startup processes: this same native may already own children.
      writeAgentResumeTemplate(meta, { schema: "aiterm.agent-resume-template.v1", launch_id: meta.launch_id,
        state: "confirmed", kind: "codex", executable: recipe.executable, cwd: recipe.cwd,
        configuration_root: recipe.configuration_root, model: recipe.model, reasoning_effort: recipe.reasoning_effort, environment: recipe.environment,
        ...(recipe.reasoning_effort_source ? { reasoning_effort_source: recipe.reasoning_effort_source } : {}) });
      verify();
      writeAgentResumeResolution(meta, { schema: "aiterm.agent-resume-resolution.v1", launch_id: meta.launch_id,
        previous_launch_id: source.launch_id, vendor_session_id: recipe.vendor_session_id,
        attempt_digest: agentResumeRecordDigest(attempt), recipe_digest: life.recipe_digest,
        resume_proof_digest: life.resume_proof_digest!, native_digest: agentResumeRecordDigest(native), at: new Date().toISOString() });
      if (!hasCompletedResumeRecovery(meta)) throw unavailable();
      return meta;
    };
    if (!settingsDiffer) return complete();
    return configureWithPausedGoal({
      goal: async (action, expected) => {
        verify();
        const result = await agentGoalInContext({ session_id: name, launch_id: meta.launch_id, action,
          expected_thread_id: recipe.vendor_session_id }, "user", expected, true);
        verify();
        if (action === "inspect" && (result.availability !== "available" || result.readback !== "confirmed"
          || result.schema !== "aiterm.agent-goal-result.v1" || result.goal === undefined)) throw unavailable();
        return result;
      },
      waitForTurnEnd: async () => {
        verify();
        // A paused goal may leave an idle-looking pane before its native turn ends.
        if (!codexTurnSettled(meta)) throw unavailable();
      },
    }, complete);
  });
}

/** Prepare only a retained conversation whose native session is confirmed absent. */
function prepareWorkingAgentResume(meta: AgentMetadata): AgentLifecycle {
  assertExecutionResumeSupported();
  const unavailable = () => new AgentResumeUnavailableError(meta.aiterm_session);
  const absent = () => {
    const native = observeExecutionNativeSessions(meta.aiterm_session);
    if (native.state !== "known" || native.sessions.some(row => row.session_id === meta.aiterm_session)) throw unavailable();
  };
  const machineAntigravity = meta.kind === "antigravity" && meta.antigravity_harness === "antigravity-machine";
  if ((meta.kind !== "claude" && meta.kind !== "codex" && meta.kind !== "opencode" && !machineAntigravity) || readAgentResumeAttempt(meta)) throw unavailable();
  absent();
  const template = readAgentResumeTemplate(meta);
  if (meta.kind === "codex" && (!meta.vendor_session_id || !template?.model || !template.reasoning_effort)) {
    const retained = codexWorkingResumeConfiguration(meta);
    if (!retained || !template || template.state !== "confirmed"
      || (meta.vendor_session_id && meta.vendor_session_id !== retained.session_id)
      || (meta.model && meta.model !== retained.model) || (template.model && template.model !== retained.model)
      || (template.reasoning_effort && template.reasoning_effort !== retained.effort) || template.cwd !== meta.cwd || template.executable !== meta.agent_executable
      || template.configuration_root !== meta.codex_home) throw unavailable();
    withExecutionPreparation(meta.aiterm_session, () => {
      bindCodexTranscriptSession(meta);
      if (meta.vendor_session_id !== retained.session_id) throw unavailable();
      meta.model = retained.model;
      writeAgentMetadata(meta);
      writeAgentResumeTemplate(meta, { ...template, model: retained.model, reasoning_effort: retained.effort,
        reasoning_effort_source: retained.effort === null ? "vendor_default" as const : undefined });
    });
  }
  if (!meta.vendor_session_id) throw unavailable();
  const recipe = refreshAgentResumeRecipe(meta);
  if (!recipe) throw unavailable();
  const proof = meta.kind === "codex" ? captureCodexRecoveryProof(meta) : null;
  const lifecycle: AgentLifecycle = { schema: "aiterm.agent-lifecycle.v1", state: "hibernated", origin: "restart",
    launch_id: meta.launch_id, socket: SOCK, at: new Date().toISOString(), anchor: `restart:${meta.launch_id}`,
    recipe_digest: agentResumeRecipeDigest(recipe), ...(proof ? { resume_proof_digest: codexResumeProofDigest(proof) } : {}) };
  confirmedAgentResumeRecipe(meta, lifecycle);
  absent();
  if (!isDeepStrictEqual(loadAgentMetadata(meta.aiterm_session), meta)) throw unavailable();
  return lifecycle;
}

/** Write a prepared restart lifecycle after rechecking native absence and unchanged metadata under the caller's lock. */
function commitWorkingAgentResume(previous: AgentMetadata, lifecycle: AgentLifecycle): void {
  const name = previous.aiterm_session, native = observeExecutionNativeSessions(name);
  if (native.state !== "known" || native.sessions.some(row => row.session_id === name)
    || !isDeepStrictEqual(loadAgentMetadata(name), previous) || readAgentLifecycle(previous))
    throw new AgentResumeUnavailableError(name);
  withExecutionPreparation(name, () => writeAgentLifecycle(previous, lifecycle));
}

// Far beyond a live stop (TERM grace 5 s, KILL wait 2 s, then the native close), also under a heavily loaded host.
const STOP_STALE_MS = 120_000;

/**
 * Volume/Viper on macbook (2026-12-03): the idle stop KILLed the agent host but its process ended before it closed the native,
 * leaving "stopping" with the recorded pane root (an interactive bash) alive and childless. Every send, close and hibernate refused
 * and nothing else would ever move it. Finish that last effect, only when the record is old, the native is the recorded one and its
 * pane is the recorded root with nothing left under it. Returns whether the native is now closed.
 */
function closeOrphanedStopPane(meta: AgentMetadata, lifecycle: AgentLifecycle, nativeId: string, table?: ProcessTable): boolean {
  if (!("pane" in lifecycle) || nativeId !== lifecycle.native_id || !(Date.now() - Date.parse(lifecycle.at) >= STOP_STALE_MS)) return false;
  const proof = readAgentResumeNative(meta);
  if (!proof) return false;
  const rows = tableRows(table), root = rows.find(row => row.pid === lifecycle.pane.pid && !row.zombie);
  if (!root || root.started_identity !== lifecycle.pane.started_identity || processSubtree(rows, root.pid).length !== 1) return false;
  try {
    withExecutionPreparation(meta.aiterm_session, () => {
      if (!isDeepStrictEqual(readAgentLifecycle(meta), lifecycle)) throw new AgentResumeUnavailableError(meta.aiterm_session);
      withNativeSessionTarget(proof, () => verifyAgentResumeNative(loadAgentMetadata(meta.aiterm_session), proof, meta.launch_id, true), () => {
        bindExecutionNativeTarget(meta.aiterm_session, nativeId);
        beforeExecutionEffect(meta.aiterm_session);
        if (tmux("kill-session", "-t", nativeId).code !== 0) throw new AgentResumeUnavailableError(meta.aiterm_session);
      }, true);
    });
  } catch { return false; } // not proven: the seat stays refused, never guessed
  const after = observeExecutionNativeSessions(meta.aiterm_session);
  return after.state === "known" && !after.sessions.some(row => row.session_id === meta.aiterm_session);
}

/**
 * An idle stop whose effect finished but whose process ended before it wrote hibernated leaves "stopping" behind, and
 * every send, close and hibernate refused on it (bot-632c5d04, 2026-11-15). When the recorded pane process is gone and
 * the native is confirmed absent, the stop did take effect: record it as finish() would. A live pane is left alone (a
 * stop may still be running in another process). Returns the hibernated record when it settled one.
 */
function settleInterruptedStop(meta: AgentMetadata, table?: ProcessTable): AgentLifecycle | null {
  const lifecycle = readAgentLifecycle(meta);
  if (lifecycle?.state !== "stopping" || lifecycle.socket !== SOCK || readAgentResumeAttempt(meta)) return null;
  const native = observeExecutionNativeSessions(meta.aiterm_session);
  if (native.state !== "known") return null;
  const pane = lifecycle.pane, current = native.sessions.find(row => row.session_id === meta.aiterm_session);
  if (current && !closeOrphanedStopPane(meta, lifecycle, current.native_id, table)) return null;
  if (!current && tableRows(table).some(row => row.pid === pane.pid && row.started_identity === pane.started_identity)) return null;
  const settled: AgentLifecycle = { ...lifecycle, state: "hibernated", at: new Date().toISOString() };
  withExecutionPreparation(meta.aiterm_session, () => {
    if (!isDeepStrictEqual(readAgentLifecycle(meta), lifecycle)) throw new AgentResumeUnavailableError(meta.aiterm_session);
    writeAgentLifecycle(meta, settled);
  });
  return settled;
}

// A live resume is still before its native creation or in its own failed-save path for a few seconds at most; this is far beyond that.
const RESUME_STALE_MS = 120_000;

/**
 * a527 (lifecycle-state-ownership.md "中断したresumingの放棄"): a `resuming` attempt whose process died blocked the seat for good. Abandon it, and only it, when the
 * files and the process table prove nothing is resuming: hibernated old launch, next never published, attempt old enough, no native session of this name,
 * and the next launch's pinned pane not running. Anything less changes nothing. Returns whether it abandoned.
 */
export function settleInterruptedResume(meta: AgentMetadata, pinnedBirth?: ProcessStart): boolean {
  try {
    const attempt = readAgentResumeAttempt(meta);
    if (attempt?.state !== "resuming") return false;
    const lifecycle = readAgentLifecycle(meta);
    if (lifecycle?.state !== "hibernated" || lifecycle.socket !== SOCK) return false;
    const generation = readAgentGeneration(meta.aiterm_session);
    if (generation && generation.launch_id !== meta.launch_id) return false;
    if (Date.now() - Date.parse(attempt.at) < RESUME_STALE_MS) return false;
    const native = observeExecutionNativeSessions(meta.aiterm_session);
    if (native.state !== "known" || native.sessions.some(row => row.session_id === meta.aiterm_session)) return false;
    const pinned = readAgentResumeNative({ aiterm_session: meta.aiterm_session, launch_id: attempt.next_launch_id });
    if (pinned) {
      // Only an absent pid or a proven different birth is "gone": a read that did not answer keeps the attempt.
      const read = pinnedBirth ?? readProcessStarts([pinned.pane_pid], process.platform)[0];
      if (read.detail !== "missing_pid" && (read.start === null || read.start === pinned.pane_started_identity)) return false;
    }
    withExecutionPreparation(meta.aiterm_session, () => abandonAgentResumeAttempt(meta, attempt,
      { generation: generation?.launch_id ?? null, native_sessions_known: true, next_pane: pinned ? `pid ${pinned.pane_pid} not running` : "never created" }));
    return true;
  } catch { return false; } // a record that cannot be read or proven stays as it is: the seat stays refused, never guessed
}

/** The pinned pane's birth for settleInterruptedResume, read without blocking on macOS. */
async function readPinnedResumeBirth(meta: AgentMetadata): Promise<ProcessStart | undefined> {
  if (process.platform !== "darwin") return undefined;
  try {
    const attempt = readAgentResumeAttempt(meta);
    if (attempt?.state !== "resuming") return undefined;
    const pinned = readAgentResumeNative({ aiterm_session: meta.aiterm_session, launch_id: attempt.next_launch_id });
    return pinned ? (await readProcessStartsAsync([pinned.pane_pid], "darwin"))[0] : undefined;
  } catch { return undefined; } // settleInterruptedResume fails on the same record and changes nothing
}

/** A current generation with no lifecycle/attempt state whose native is confirmed absent. */
function vanishedAgentNative(meta: AgentMetadata): boolean {
  if (agentDormantState(meta) !== null) return false;
  const native = observeExecutionNativeSessions(meta.aiterm_session);
  return native.state === "known" && !native.sessions.some(row => row.session_id === meta.aiterm_session);
}

function adoptVanishedAgentNative(meta: AgentMetadata): void {
  try { commitWorkingAgentResume(meta, prepareWorkingAgentResume(meta)); }
  catch (error) {
    if (error instanceof ExecutionError) throw error;
    const refused = new AitermError(`AGENT_SESSION_REQUIRED: session '${meta.aiterm_session}' のnative端末が無く、保存した会話へ再開できません。` +
      "文字列は送信していません。agent_launchで起動し直してください。", 2);
    refused.sendEffect = "not_started";
    throw refused;
  }
}

// Claude's login, not a recipe setting (lifecycle-state-ownership 4b): a resume through agent_launch may replace it.
const CLAUDE_LOGIN_ENV = "CLAUDE_CODE_OAUTH_TOKEN";

/**
 * `secretValues` (E8, lifecycle-state-ownership 4c): the values agent_launch brought for the recipe's secret names (null = unset,
 * only the Claude login). Without them (pty_send, dispatch, vanished adopt) a recipe naming a secret is refused before any effect.
 */
/** a471: the recipe with the Claude harness of this wake applied (the same conversation resumes in either; none named keeps the saved). */
function recipeWithHarness<T extends { kind: string; harness?: "claude-machine" | "codex-machine" | "cursor-machine" | "grok-machine" | "antigravity-machine" | "opencode-machine" }>(recipe: T, want?: "claude-code" | "claude-machine" | "codex-cli" | "codex-machine" | "cursor-cli" | "cursor-machine" | "grok-cli" | "grok-machine" | "antigravity-cli" | "antigravity-machine"): T {
  if (want === undefined) return recipe;
  const { harness: _saved, ...rest } = recipe;
  if (recipe.kind === "claude" && (want === "claude-code" || want === "claude-machine")) return (want === "claude-machine" ? { ...rest, harness: "claude-machine" } : rest) as T;
  if (recipe.kind === "codex" && (want === "codex-cli" || want === "codex-machine")) return (want === "codex-machine" ? { ...rest, harness: "codex-machine" } : rest) as T;
  if (recipe.kind === "cursor" && (want === "cursor-cli" || want === "cursor-machine")) return (want === "cursor-machine" ? { ...rest, harness: "cursor-machine" } : rest) as T;
  if (recipe.kind === "grok" && (want === "grok-cli" || want === "grok-machine")) return (want === "grok-machine" ? { ...rest, harness: "grok-machine" } : rest) as T;
  if (recipe.kind === "antigravity" && (want === "antigravity-cli" || want === "antigravity-machine")) return (want === "antigravity-machine" ? { ...rest, harness: "antigravity-machine" } : rest) as T;
  return recipe;
}

type AcpResumeOverrides = { auto_approve?: boolean; mcp_config?: Record<string, unknown>; retired_headers?: Set<string>; caller_mcp?: CallerMcpPrecedence;
  /** opencode-machine: the fuel replaced as one set (the saved recipe with these fields). */
  replacement?: Pick<AgentResumeRecipe, "allowed_providers" | "model" | "reasoning_effort" | "environment" | "secret_environment"> };

function antigravityCallerSecretNames(config: Record<string, unknown> | null | undefined): Set<string> {
  return new Set(checkAntigravityCallerInput(null, config).flatMap(server => server.transport === "stdio" ? stdioEnvRefs(server)
    : server.headers.filter(header => header.kind !== "literal").map(header => header.value)).filter(isSecretEnvName));
}

/** A claude-machine resume is pending while the host restarts claude on the policy-read refusal (docs/architecture/claude-machine-stream.md): no fixed window, the host retries until claude reads the policy. */
const pendingResumeWatchers = new Set<string>();
const PENDING_RESUME_POLL_MS = 5000;
function watchPendingResume(name: string): void {
  if (pendingResumeWatchers.has(name)) return;
  pendingResumeWatchers.add(name);
  void (async () => {
    try {
      for (;;) {
        await new Promise<void>(resolve => setTimeout(resolve, PENDING_RESUME_POLL_MS).unref());
        const settled = await withAgentSendLock(name, async () => {
          try { await resumeAgentInLock(name, 5000); return true; } catch (error) { return !(error instanceof AgentResumePendingError); }
        }, AGENT_SEND_UNSENT, false);
        if (settled) return;
      }
    } catch { /* the next launch/send/dispatch settles it */ } finally { pendingResumeWatchers.delete(name); }
  })();
}

/** The ready_save step of a resume: template, recipe, then attempt = ready. */
function saveResumeReady(old: Pick<AgentMetadata, "aiterm_session" | "launch_id">, resumed: AgentMetadata, saved: AgentResumeRecipe, attempt: AgentResumeAttempt): void {
  writeAgentResumeTemplate(resumed, { schema: "aiterm.agent-resume-template.v1", launch_id: resumed.launch_id, state: "confirmed",
    kind: saved.kind, executable: saved.executable, cwd: saved.cwd, configuration_root: saved.configuration_root,
    model: saved.model, reasoning_effort: saved.reasoning_effort, environment: saved.environment,
    ...(saved.secret_environment ? { secret_environment: saved.secret_environment } : {}),
    ...(saved.settings_env ? { settings_env: saved.settings_env } : {}),
    ...(saved.caller_mcp_template ? { caller_mcp_template: saved.caller_mcp_template } : {}),
    ...(saved.harness ? { harness: saved.harness } : {}),
    ...(saved.allowed_providers ? { allowed_providers: saved.allowed_providers } : {}),
    ...(saved.reasoning_effort_source ? { reasoning_effort_source: saved.reasoning_effort_source } : {}) });
  writeAgentResumeRecipe(resumed, { ...saved, launch_id: resumed.launch_id });
  writeAgentResumeAttempt(old, { ...attempt, state: "ready", at: new Date().toISOString() });
  try { pruneMachineGenerations(resumed.aiterm_session); } catch { /* the maintenance pass removes them later */ }
}

/** A published claude-machine resume whose attempt is still `resuming`: finish it when claude is up, keep it pending while the host retries the policy refusal, else fail it. */
async function settlePendingResume(name: string, current: AgentMetadata, attempt: AgentResumeAttempt, readyTimeout: number): Promise<AgentMetadata> {
  const old = { aiterm_session: name, launch_id: attempt.launch_id };
  const saved = readAgentResumeRecipe(current);
  if (!saved) throw new AgentResumeError("AGENT_RESUME_UNCONFIRMED", "前の復帰処理を確認できません。本文は送信していません。再送せず席の状態を確認してください。", name, current.launch_id);
  let phase: ResumeFailurePhase = "readiness", readiness: AgentResumeFailure["readiness"] = null;
  try {
    const ready = await prepareAgentInput(name, current, { ready_timeout: readyTimeout }, true);
    readiness = safeResumeReadiness(ready);
    if (ready.status !== "ready") {
      if (claudeMachineRestartingOnPolicyRefusal(current)) throw new AgentResumePendingError(name, current.launch_id);
      throw new AgentResumeError("AGENT_RESUME_UNCONFIRMED", "前の復帰処理を確認できません。本文は送信していません。再送せず席の状態を確認してください。", name, current.launch_id);
    }
    if (saved.fast && ready.reason !== "turn_running") {
      phase = "configuration_restore";
      const failed = await applyLaunchFast(name, current);
      if (failed || current.fast !== true) throw new AgentResumeError("AGENT_RESUME_UNCONFIRMED", "Could not restore fast.", name, current.launch_id);
    }
    phase = "ready_save";
    saveResumeReady(old, current, saved, attempt);
    return current;
  } catch (error) {
    if (error instanceof AgentResumePendingError) throw error;
    let attemptRecord: AgentResumeFailure["attempt_record"] = "unknown";
    try { writeAgentResumeAttempt(old, { ...attempt, state: "failed", at: new Date().toISOString() }); attemptRecord = "failed"; } catch { /* resuming also blocks replay */ }
    const vendorReason = readClaudeMachineVendorReason(current);
    recordAgentResumeFailure({ session_id: name, launch_id: current.launch_id, previous_launch_id: attempt.launch_id, next_launch_id: current.launch_id,
      phase, readiness, attempted_at: attempt.at, attempt_record: attemptRecord, vendor_reason: vendorReason }, error);
    throw new AgentResumeError("AGENT_RESUME_FAILED",
      `${openCodeResumePrefix(current)}同じ会話への復帰を確認できません。本文は送信していません。再送せず席の状態を確認してください。${error instanceof ExecutionError ? ` ${error.code}` : ""}`,
      name, current.launch_id, { phase, readiness, vendor_reason: vendorReason });
  }
}

async function resumeAgentInLock(name: string, readyTimeout?: number, claudeRoot?: ClaudeConfigRoot,
  secretValues?: Record<string, string | null>, claudeHarness?: "claude-code" | "claude-machine" | "codex-cli" | "codex-machine" | "cursor-cli" | "cursor-machine" | "grok-cli" | "grok-machine" | "antigravity-cli" | "antigravity-machine", antigravity?: AcpResumeOverrides, seatRole?: AgentSeatRole): Promise<AgentMetadata> {
  const previous = loadAgentMetadata(name);
  readyTimeout ??= previous.kind === "codex" ? AGENT_TUI_FIRST_DRAW_TIMEOUT_MS : AGENT_TUI_READY_TIMEOUT_MS;
  let lifecycle: AgentLifecycle | AgentResumeRecoveryOrigin | null = readAgentLifecycle(previous);
  const uncertain = () => new AgentResumeError("AGENT_RESUME_UNCONFIRMED",
    "前の復帰処理を確認できません。本文は送信していません。再送せず席の状態を確認してください。", name, previous.launch_id);
  const ownAttempt = readAgentResumeAttempt(previous);
  if (!lifecycle) {
    if (previous.resumed_from) {
      const attempt = readAgentResumeAttempt({ aiterm_session: name, launch_id: previous.resumed_from });
      if (attempt && attempt.next_launch_id !== previous.launch_id) throw uncertain();
      if (attempt?.state === "resuming" && !ownAttempt && isClaudeMachine(previous) && sessionExists(name)) {
        try { return await settlePendingResume(name, previous, attempt, readyTimeout); }
        catch (error) { if (error instanceof AgentResumePendingError) watchPendingResume(name); throw error; }
      }
      if (attempt && attempt.state !== "ready" && !hasCompletedResumeRecovery(previous)) {
        if (ownAttempt || attempt.state !== "failed") throw uncertain();
        try {
          const native = observeExecutionNativeSessions(name);
          if (native.state !== "known") throw uncertain();
          if (native.sessions.some(row => row.session_id === name)) return await completeFailedCodexResume(previous, readyTimeout);
          lifecycle = await prepareColdCodexRecovery(previous);
        } catch { throw uncertain(); }
      }
    }
    if (ownAttempt) throw uncertain();
    if (!lifecycle) return previous;
  }
  if ((lifecycle.schema === "aiterm.agent-lifecycle.v1" && lifecycle.state !== "hibernated") || ownAttempt) throw uncertain();
  const cold = lifecycle.schema === "aiterm.agent-resume-recovery-origin.v1";
  let phase: ResumeFailurePhase = "recipe_validation";
  let next: AgentMetadata | null = null, attempt: AgentResumeAttempt | null = null;
  let readiness: AgentResumeFailure["readiness"] = null, attemptedAt: string | null = null;
  let attemptRecord: AgentResumeFailure["attempt_record"] = "not_created", recorded = false;
  let vendorReason: VendorReason | null = null; // read at failure time: pty_close deletes the launch's stream and state
  const recordFailure = (error: unknown) => {
    if (recorded) return;
    recorded = true;
    recordAgentResumeFailure({ session_id: name, launch_id: next?.launch_id ?? previous.launch_id,
      previous_launch_id: previous.launch_id, next_launch_id: next?.launch_id ?? null, phase, readiness,
      attempted_at: attemptedAt, attempt_record: attemptRecord, vendor_reason: vendorReason }, error);
  };
  try {
  assertExecutionResumeSupported();
  const saveOnFailure = confirmedAgentResumeRecipe(previous, lifecycle);
  const replacement = antigravity?.replacement;
  const confirmed: AgentResumeRecipe = replacement
    ? { ...saveOnFailure, secret_environment: undefined, ...replacement, reasoning_effort_source: undefined } : saveOnFailure;
  const secretNames = [...new Set([...recipeSecretNames(confirmed).filter(key => !antigravity?.retired_headers?.has(key)), ...Object.keys(secretValues ?? {})])].sort();
  if (secretNames.length && !secretValues) {
    recorded = true; // a refusal before any effect, not a failed resume
    throw new AgentResumeSecretsError("AGENT_RESUME_SECRETS_REQUIRED", name, secretNames);
  }
  const stored = withoutSecretValues(confirmed, secretNames);
  // Same vendor session under another Claude root; the caller proved the transcript is there.
  const rooted = claudeRoot && stored.kind === "claude" ? { ...stored, configuration_root: claudeRoot.root,
    environment: { ...stored.environment, CLAUDE_CONFIG_DIR: claudeRoot.selector } } : stored;
  // a471: a wake that names the Claude harness takes it (the same conversation resumes in either); none named = the saved one.
  const interfaced = recipeWithHarness(rooted, claudeHarness);
  const caller = antigravity?.mcp_config === undefined ? null : applyCallerPrecedence(antigravity.mcp_config, ownMcpNames(previous, process.env));
  if (caller) interfaced.caller_mcp_template = caller.config;
  // Values of this launch only; null = unset in the seat (the Claude login: it resumes on the root's own login).
  const recipe = { ...interfaced, environment: { ...interfaced.environment, ...Object.fromEntries(secretNames.map(key => [key, secretValues![key] ?? null])) } };
  // The route back may have changed since the seat was saved. A recipe that holds the name (env_vars) takes the new P;
  // any other seat gets it for this process only (below), so it never enters the recipe.
  const seatForwardPort = privateEnvValue(SEAT_FORWARD_PORT_ENV)
    ?? (Object.hasOwn(recipe.environment, SEAT_FORWARD_PORT_ENV) ? launchEnvValue(SEAT_FORWARD_PORT_ENV) : undefined);
  if (seatForwardPort !== undefined && Object.hasOwn(recipe.environment, SEAT_FORWARD_PORT_ENV)) recipe.environment[SEAT_FORWARD_PORT_ENV] = seatForwardPort;
  // What goes to disk: the names still set, never their values.
  const saved = withoutSecretValues(recipe, secretNames.filter(key => recipe.environment[key] != null));
  if (sessionExists(name)) throw uncertain();
  const controlEnv = { ...process.env };
  for (const [key, value] of Object.entries(recipe.environment)) {
    if (value === null) delete controlEnv[key]; else controlEnv[key] = value;
  }
  if (recipe.kind === "codex") controlEnv.CODEX_HOME = recipe.configuration_root;
  if (recipe.fast) {
    if (recipe.kind === "claude") {
      if (await assertClaudeFastSupported(recipe.executable, recipe.cwd, recipe.model, "本文は送信していません。", controlEnv)) throw uncertain();
    } else await assertCodexFastSupported(recipe.executable, recipe.configuration_root, recipe.model, "本文は送信していません。", controlEnv);
  }
  const lineage: AgentLineageContext = { agentRole: "subagent", parentSessionId: previous.parent_session_id!,
    delegationDepth: previous.delegation_depth!, lineage: previous.lineage!, delegationAllowed: true };
  let native: AgentResumeNative | null = null, published = false;
  // macOS: the receipt is held in the synchronous creation callback; the births are read after it, before the command is typed.
  let held: NativeSessionReceipt | null = null;
  const record = (receipt: NativeSessionReceipt, births: ProcessStart[]) => {
    const [server, pane] = births.map(birth => birth.start);
    if (!next) throw uncertain();
    if (!server || !pane) {
      const refused = uncertain();
      refused.message += ` native_reason=resume_process_start_unreadable(${births.find(birth => !birth.start)?.detail})`;
      throw refused;
    }
    native = { schema: "aiterm.agent-resume-native.v1", launch_id: next.launch_id, ...receipt,
      server_started_identity: server, pane_started_identity: pane };
    writeAgentResumeNative(next, native);
  };
  const resume = () => withNativeSessionCreation(name, receipt => {
    phase = "native_identity";
    if (process.platform === "darwin") { held = receipt; return; }
    record(receipt, readProcessStarts([receipt.server_pid, receipt.pane_pid], process.platform));
  }, () => {
    if (held && !native) return verifyCreatedNative(unbornNative(held));
    if (!next || !native) throw uncertain();
    verifyAgentResumeNative(next, native, published ? next.launch_id : previous.launch_id);
  }, async () => {
  try {
    phase = "generation_preparation";
    const coldTable = cold ? await readProcessTableAhead() : undefined;
    const leftoverTable = recipe.harness === "codex-machine" ? await readProcessTableAhead() : undefined;
    await withExecutionNativeAdmission(name, () => {
      if (!isDeepStrictEqual(loadAgentMetadata(name), previous) || sessionExists(name)) throw uncertain();
      if (!isDeepStrictEqual(resumeSourceRecord(previous), lifecycle)
        || agentResumeRecipeDigest(readAgentResumeRecipe(previous)!) !== lifecycle.recipe_digest) throw uncertain();
      if (cold) assertFailedCodexNativeAbsent(previous, coldTable);
      if (previous.kind === "codex" && codexResumeProofDigest(readCodexResumeProof(previous)) !== lifecycle.resume_proof_digest) throw uncertain();
      publishAgentGeneration(previous);
      next = previous.kind === "claude"
        ? createClaudeAgentMetadata(name, recipe.cwd, "none", null, null, lineage, recipe.model, recipe.reasoning_effort, undefined, recipe.settings_env ?? null)
        : previous.kind === "cursor"
          ? createCursorAgentMetadata(name, recipe.cwd, "none", previous.write_scope, lineage)
          : previous.kind === "grok"
            ? createGrokAgentMetadata("grok", name, recipe.cwd, "none", previous.grok_auth_path ?? null, previous.write_scope, lineage)
            : previous.kind === "antigravity"
              ? createAntigravityAgentMetadata(name, recipe.cwd, "none", previous.write_scope, lineage)
              : previous.kind === "opencode"
              ? createOpenCodeAgentMetadata(name, recipe.cwd, "none", previous.write_scope, lineage)
              : createCodexAgentMetadata(name, recipe.cwd, "none", { model: recipe.model, effort: recipe.reasoning_effort }, previous.write_scope, lineage);
      next.vendor_session_id = previous.vendor_session_id; next.resumed_from = previous.launch_id;
      next.launch_operation_id = previous.launch_operation_id; next.launch_request_digest = previous.launch_request_digest;
      next.model = recipe.model; next.fast = false; next.agent_executable = recipe.executable;
      if (previous.seat_role === "resident" || (seatRole === "resident" && previous.parent_session_id === "host-root" && previous.delegation_depth === 1)) {
        next.seat_role = "resident";
      }
      if (recipe.harness === "claude-machine") next.claude_harness = "claude-machine";
      if (recipe.harness === "codex-machine") next.codex_harness = "codex-machine";
      if (recipe.harness === "cursor-machine") next.cursor_harness = "cursor-machine";
      if (recipe.harness === "grok-machine") next.grok_harness = "grok-machine";
      if (recipe.harness === "antigravity-machine") next.antigravity_harness = "antigravity-machine";
      const callerMcp = caller?.precedence ?? antigravity?.caller_mcp ?? previous.caller_mcp;
      if (callerMcp) next.caller_mcp = callerMcp;
      if (isAcpMachineSeat(next) && (antigravity?.auto_approve ?? previous.auto_approve) === true && previous.write_scope !== "read-only") next.auto_approve = true;
      if (previous.claude_caller_prompt_file) next.claude_caller_prompt_file = previous.claude_caller_prompt_file;
      if (previous.claude_caller_mcp_file) next.claude_caller_mcp_file = previous.claude_caller_mcp_file;
      if (previous.codex_caller_prompt_file) next.codex_caller_prompt_file = previous.codex_caller_prompt_file;
      if (previous.codex_caller_mcp_file) next.codex_caller_mcp_file = previous.codex_caller_mcp_file;
      if (previous.cursor_caller_prompt_file) next.cursor_caller_prompt_file = previous.cursor_caller_prompt_file;
      if (previous.cursor_caller_mcp_dir) next.cursor_caller_mcp_dir = previous.cursor_caller_mcp_dir;
      if (previous.grok_caller_prompt_file) next.grok_caller_prompt_file = previous.grok_caller_prompt_file;
      if (previous.grok_caller_mcp_file) next.grok_caller_mcp_file = previous.grok_caller_mcp_file;
      if (previous.antigravity_caller_mcp_dir) next.antigravity_caller_mcp_dir = previous.antigravity_caller_mcp_dir;
      if (isWin) next.windows_launch_exit_tracked = true;
      if (next.kind === "claude") next.claude_home = recipe.configuration_root;
      else if (next.kind === "cursor") next.cursor_home = recipe.configuration_root;
      else if (next.kind === "grok") next.grok_home = recipe.configuration_root;
      else if (next.kind === "antigravity") next.antigravity_home = recipe.configuration_root;
      else if (next.kind === "codex") next.codex_home = recipe.configuration_root;
      if (next.kind === "opencode") {
        if (recipe.allowed_providers) next.opencode_providers = recipe.allowed_providers;
        next.opencode_env_vars = Object.keys(recipe.environment);
        if (previous.opencode_caller_prompt_file) next.opencode_caller_prompt_file = previous.opencode_caller_prompt_file;
        if (previous.opencode_caller_mcp_file) next.opencode_caller_mcp_file = previous.opencode_caller_mcp_file;
      }
      if (previous.write_scope !== undefined) next.write_scope = previous.write_scope;
      // A resumed fork stays read-only (ADR 0140): argv and env derive from fork_of.
      if (previous.fork_of) next.fork_of = previous.fork_of;
      writeAgentMetadata(next); initializeAgentActivity(next);
      // A replaced fuel is saved only when the session is open with the new model (saveResumeReady).
      writeAgentResumeRecipe(next, { ...(replacement ? saveOnFailure : saved), launch_id: next.launch_id });
      attempt = { schema: "aiterm.agent-resume-attempt.v1", launch_id: previous.launch_id, next_launch_id: next.launch_id,
        state: "resuming", at: new Date().toISOString(), recipe_digest: lifecycle.recipe_digest };
      phase = "attempt_save"; attemptRecord = "unknown";
      writeAgentResumeAttempt(previous, attempt);
      const shell = isWin ? "pwsh" : "bash";
      phase = "native_create"; attemptedAt = new Date().toISOString();
      openSessionInternal(name, shell, [], true);
      if (!held) typeLaunch(next, shell);
    });
    if (held) {
      const receipt = held as NativeSessionReceipt;
      phase = "native_identity";
      const births = await readProcessStartsAsync([receipt.server_pid, receipt.pane_pid], process.platform);
      await withExecutionNativeAdmission(name, () => {
        try {
          verifyCreatedNative(unbornNative(receipt));
          record(receipt, births);
        } catch (error) {
          createdNativeRollback()?.();
          throw error;
        }
        typeLaunch(next!, isWin ? "pwsh" : "bash");
      });
    }
    function typeLaunch(next: AgentMetadata, shell: "pwsh" | "bash"): void {
      phase = "environment_setup";
      const environment: [string, string | null][] = [...Object.entries(recipe.environment),
        ...(next.kind === "codex" ? [["CODEX_HOME", recipe.configuration_root] as [string, string]] : []),
        ...(next.kind === "grok" ? grokEnvEntries(next) : []),
        ...agentEnvEntries(next, name),
        ...seatForwardEntries(Object.keys(recipe.environment))];
      if (recipe.caller_mcp_template && (next.kind === "grok" || next.kind === "antigravity")) {
        const seatEnv = new Map(environment);
        const write = next.kind === "grok" ? writeGrokCallerFiles : writeAntigravityCallerFiles;
        write(next, null, recipe.caller_mcp_template, key => seatEnv.get(key) ?? undefined);
        if (next.antigravity_caller_mcp_dir !== previous.antigravity_caller_mcp_dir) writeAgentMetadata(next);
      }
      phase = "vendor_start";
      if (isCodexMachine(next)) endOwnLeftoverTuiCodex(next.vendor_session_id, leftoverTable && tableRows(leftoverTable));
      const resumeDriver = machineSeatDriver(next);
      const cliArgv = resumeDriver ? resumeDriver.resumeArgv(recipe.executable, recipe.model, recipe.reasoning_effort, next)
        : next.kind === "claude" ? claudeResumeArgv(recipe.executable, recipe.model, recipe.reasoning_effort, next)
        : codexResumeArgv(recipe.executable, recipe.model, recipe.reasoning_effort, next, recipe.cwd);
      const argv = [...(next.fork_of && !isWin ? writeBanPrefix(next.fork_of.write_ban) : []), ...cliArgv];
      const forkBan = next.fork_of?.write_ban;
      const winArgv = () => (cli => forkBan ? windowsWriteBanArgv(forkBan, cli) : cli)(windowsAgentArgv(cliArgv, () => resolveWinPaneShell("bash")));
      const full = isWin ? windowsLaunchTyped(name, next.launch_id, windowsAgentLaunchLine(recipe.cwd, environment, winArgv(),
        { file: agentMetadataPath(name, next.launch_id) + ".launch-exited", launch_id: next.launch_id }))
        // Values only by the 0600 launch-env file, as in a fresh launch: typed into the pane they stayed on its screen and log.
        : `cd ${shq(recipe.cwd)} && ${launchEnvSource(name, environment.filter((entry): entry is [string, string] => entry[1] !== null))}`
          + `/usr/bin/env ${environment.filter(([, value]) => value === null).map(([key]) => `-u ${shq(key)}`).join(" ")} ${argv.map(shq).join(" ")}`;
      agentLaunchLines.set(name, atomicShellMultiline(full, shell));
      send(name, full, { enter: true, mark: false, force: true, rtk: false, raw: true, launchShell: shell, preserveAgentOperation: true });
      phase = "generation_publish";
      publishAgentGeneration(previous, next);
      published = true;
    }
    const resumed: AgentMetadata = next!;
    phase = "readiness";
    const ready = await prepareAgentInput(name, resumed, { ready_timeout: readyTimeout }, true);
    readiness = safeResumeReadiness(ready);
    // The host is still restarting claude on the policy-read refusal: not a failure. No fixed window; the attempt stays resuming and settlePendingResume finishes it.
    if (ready.status !== "ready" && isClaudeMachine(resumed) && claudeMachineRestartingOnPolicyRefusal(resumed)) throw new AgentResumePendingError(name, resumed.launch_id);
    if (ready.status !== "ready") throw uncertain();
    // Launch argv pins standard speed; restore fast only after the native composer is ready. A turn that was running when
    // the resume was accepted has no composer to type /fast into (it would steer the turn): fast stays off and the launch
    // result says so (a469f).
    if (recipe.fast && ready.reason !== "turn_running") {
      phase = "configuration_restore";
      const failed = await applyLaunchFast(name, resumed);
      if (failed || resumed.fast !== true) throw uncertain();
    }
    if (loadAgentMetadata(name).launch_id !== resumed.launch_id) throw uncertain();
    phase = "ready_save";
    saveResumeReady(previous, resumed, { ...saved, launch_id: resumed.launch_id }, attempt!);
    return resumed;
  } catch (error) {
    if (error instanceof AgentResumePendingError) throw error;
    const issued = attempt as AgentResumeAttempt | null;
    if (issued) try { writeAgentResumeAttempt(previous, { ...issued, state: "failed", at: new Date().toISOString() }); attemptRecord = "failed"; } catch { /* resuming also blocks replay */ }
    vendorReason = readClaudeMachineVendorReason(next);
    recordFailure(error);
    throw new AgentResumeError("AGENT_RESUME_FAILED",
      `${openCodeResumePrefix(next)}同じ会話への復帰を確認できません。本文は送信していません。再送せず席の状態を確認してください。${error instanceof ExecutionError ? ` ${error.code}` : ""}${
        error instanceof Error ? / native_reason=resume_process_start_unreadable\([^)]*\)/.exec(error.message)?.[0] ?? "" : ""}`,
      name, next?.launch_id ?? previous.launch_id, { phase, readiness, vendor_reason: vendorReason });
  }
  });
  return await (recipe.reasoning_effort_source === "vendor_default"
    ? keepingCodexDefaults(recipe.executable, recipe.configuration_root, ["model", "model_reasoning_effort"], resume)
    : resume());
  } catch (error) {
    if (error instanceof AgentResumePendingError) { watchPendingResume(name); throw error; }
    recordFailure(error); throw error;
  }
}

/** loadAgentMetadata for a send: a confirmed torn hibernated record is not an agent seat, so it says so instead of AGENT_RESUME_UNCONFIRMED. */
function loadAgentMetadataForSend(name: string): AgentMetadata {
  try { return loadAgentMetadata(name); }
  catch (error) {
    if (isTornHibernatedRecord(name) && nativeKnownAbsent(name)) {
      const refused = new AitermError(`AGENT_SESSION_REQUIRED: session '${name}' の保存した会話席の記録が失われ、再開できません。文字列は送信していません。closeで片付けてください。`, 2);
      refused.sendEffect = "not_started";
      throw refused;
    }
    throw error;
  }
}

export async function dispatchAgentTurn(
  name: string,
  text: string,
  o: AgentDispatchOpts = {},
): Promise<AgentDispatchReceipt> {
  assertExecutionContext(name);
  assertSessionName(name);
  loadAgentMetadataForSend(name);
  return withAgentSendLock(name, async () => {
    const meta = await resumeAgentInLock(name, o.ready_timeout);
    return withAgentResumeTarget(meta, () => dispatchAgentTurnInLock(name, text, o));
  });
}

/**
 * A seat launched without a prompt has no conversation yet at its first dispatch. Cursor gets Aiterm's launch context and the
 * caller text there (it has no instruction channel); later dispatches go to the bound conversation as plain text. A new launch
 * (restart) starts unbound again, so its own first dispatch carries them. Antigravity has its caller text as a rule instead.
 */
export function firstDispatchText(meta: AgentMetadata, body: string): string {
  if (meta.vendor_session_id) return body;
  return meta.kind === "cursor" ? `${cursorLineagePreface(meta)}\n\n${body}` : body;
}

function dispatchAgentTurnInLock(name: string, text: string, o: AgentDispatchOpts): Promise<AgentDispatchReceipt>;
function dispatchAgentTurnInLock(name: string, text: string, o: AgentDispatchOpts,
  pendingSend: { follow?: boolean; direct?: boolean }): Promise<AgentSendReceipt>;
async function dispatchAgentTurnInLock(
  name: string,
  text: string,
  o: AgentDispatchOpts,
  pendingSend?: { follow?: boolean; direct?: boolean },
): Promise<AgentSendReceipt> {
  const meta = loadAgentMetadata(name);
  const operationId = o.operation_id == null ? null : validateOperationId(o.operation_id);
  if (operationId && meta.kind !== "claude") {
    throw new AitermError("operation_id can only be used with a Claude agent session", 2);
  }
  bindCompletedInitialPrompt(meta);
  // Codex/Grokはbind済みのfollow-upでも毎回idleを確認してからtranscript境界を切る。
  // Grokはsession IDが起動前から既知でも、共有MCPの初期化完了前には送信しない。
  // 同じcursorへ複数turnを帰属させる余地や、初期化中TUIへの早送信を作らない。
  // Claudeはsession IDを起動時に採番するため「bind済み」では初回を区別できず、起動直後の
  // dispatchがready gateを素通りしていた。composer描画前に貼付とEnterが届くと起動時の一塊の
  // 入力として読まれ、本文だけがcomposerへ残る（実被弾 2026-09-02: 停止中Botへの初回配送）。
  // 完了eventも進行中turnもないClaude sessionだけを起動直後とみなし、他harnessと同じgateを通す。
  const claudeColdStart = meta.kind === "claude"
    && agentCompletionCursor(meta) === 0
    && readClaudeOperationMarker(meta) === null;
  const paneInputRecovery = o.pane_input_recovery ?? await ensureAgentOwnsPaneInput(name, meta.kind);
  let codexRateLimitModelSwitch = false;
  const limitDialog = meta.kind === "grok"
    ? grokRateLimitDialog(captureScreen(name, 0)) : null;
  if (limitDialog) {
    const live = observeSession(name, undefined, await assertDialogTableKnown(name));
    const done = latestAgentDoneEvent(meta);
    if (live.harness_alive !== true || done?.done_status !== "turn_error") {
      const reason = live.harness_alive !== true ? live.reason : "latest_turn_not_error";
      throw new AitermError(
        `GROK_RATE_LIMIT_RECOVERY_BLOCKED: ${reason}. Could not confirm it is a finished rate-limit panel. This text was not sent.`, 2,
      );
    }
    sendKey(name, limitDialog.dismissKey);
  }
  // Grokが受け取らずに入力欄へ戻した文が残っていると、次の文とつながって1通になる。送る前に消す。
  // 入力欄に文がある時のC-cは、入力欄を空にするだけ（Grok 1.0.46・1.0.50実測）。空の時に押すと終了の構えになるので、文がある時だけ押す。
  let grokRestoredPromptCleared = false;
  if (meta.kind === "grok" && !limitDialog && grokUnacceptedPromptRestored(captureScreen(name, 0))) {
    sendKey(name, "C-c");
    for (let i = 0; i < 20 && !grokRestoredPromptCleared; i++) {
      await sleep(100);
      grokRestoredPromptCleared = !grokUnacceptedPromptRestored(captureScreen(name, 0));
    }
    if (!grokRestoredPromptCleared) {
      throw new AitermError(
        `GROK_UNACCEPTED_PROMPT_NOT_CLEARED vendor=grok session=${name}\n` +
          "Could not clear the previous text that Grok did not accept and returned to the input box. The text was not sent. Check the input box with pty_read(screen:true).", 2,
      );
    }
  }
  if (meta.kind !== "claude" || claudeColdStart) {
    // 上限のpanelを閉じた直後（Grok）は、画面が落ち着くのを11回の確かめで待つ。
    const recovery = await waitAgentTuiReadyAfterCodexRateLimitRecovery(
      name, meta, o.ready_timeout ?? AGENT_TUI_READY_TIMEOUT_MS, { settledTurn: !limitDialog,
        ...(pendingSend ? { checkInput: pendingSend.direct ? undefined : (table?: ProcessTable) => assertAgentSendHarness(name, meta, false, true, table),
          // A Claude pane that shows its own running-turn marker is the turn, even with no operation marker yet: a resumed
          // seat continues its interrupted turn by itself (2026-12-19 refusal). A fresh seat has no marker before its composer.
          selectSteer: (screen: string) => agentPaneObservation(meta.kind, screen).state === "busy"
            && (meta.kind === "claude" || agentSendTurnRunning(meta, screen)) } : {}) },
    );
    codexRateLimitModelSwitch = recovery.codexRateLimitModelSwitch;
    const { ready } = recovery;
    if (ready.steer && pendingSend) return steerRunningTurn(name, meta, text, {
      raw: o.raw, pane_input_recovery: paneInputRecovery, preface: o.preface, follow: pendingSend.follow,
      before_send: o.before_send, images: o.images, direct: pendingSend.direct,
    });
    if (!ready.ready) {
      if (codexRateLimitModelSwitch) {
        throw new AitermError(
          `CODEX_RATE_LIMIT_MODEL_SWITCH_RECOVERY_FAILED: ${codexPaneObservation(ready.lastScreen).reason}. This text was not sent.`, 2,
        );
      }
      if (limitDialog) {
        const reason = grokPaneObservation(ready.lastScreen).reason;
        throw new AitermError(
          `GROK_RATE_LIMIT_RECOVERY_FAILED: ${reason}. Could not confirm input acceptance after dismissing the rate-limit panel. This text was not sent.`, 2,
        );
      }
      // 待たずに断るのは、応答が要る既知の画面（承認・確認のmodal）の時。どの画面で断ったかを残す。
      const state = agentPaneObservation(meta.kind, ready.lastScreen);
      const refused = new AitermError(
        `AGENT_INPUT_NOT_READY: agent session '${name}' の ${agentLabel(meta.kind)} TUI が入力受付状態になりません。文字列は送信していません。` +
          "少し後で pty_read(screen:true) を確認し、TUI が起動済みなら再度 pty_send してください。" +
          `\nstate=${state.state} reason=${state.reason}`,
        2,
      );
      refused.sendEffect = "not_started";
      throw refused;
    }
  }
  if (codexRateLimitModelSwitch) paneInputRecovery.push("codex_rate_limit_model_switch_kept_current");
  if (limitDialog) paneInputRecovery.push("grok_rate_limit_dialog_dismissed");
  if (grokRestoredPromptCleared) paneInputRecovery.push("grok_unaccepted_prompt_cleared");
  const startOffset = agentCompletionCursor(meta);
  // 画面の確かめを飛ばす送信（force）と、加工なしの送信（raw）には、既定の前置きを打たない（打った文は入力欄がそのまま読む）。
  const prefaced = splitAgentPreface(meta.kind, o.preface, text, { defaultForWrapped: !o.force && !o.raw });
  const dispatchText = firstDispatchText(meta, prefaced.body);
  prepareSendText(dispatchText, { raw: o.raw });
  const preparedClaudeContent = (isClaudeMachine(meta) || isAcpMachineSeat(meta)) && o.images?.length
    ? (isAcpMachineSeat(meta)
      ? buildAcpMachineUserContent(`${prefaced.typedPreface ?? ""}${dispatchText}`, o.images)
      : buildClaudeMachineUserContent(`${prefaced.typedPreface ?? ""}${dispatchText}`, o.images))
    : undefined;
  const inputId = meta.kind === "claude" ? randomUUID().replaceAll("-", "") : undefined;
  await o.before_send?.({ session_id: name, launch_id: meta.launch_id, vendor: meta.kind,
    harness: agentHarness(meta), event_cursor: startOffset, operation_id: operationId, ...(inputId ? { input_id: inputId } : {}) });
  await submitAgentComposerText(name, meta.kind, dispatchText, {
    inputMeta: meta,
    force: o.force, raw: o.raw, typedPreface: prefaced.typedPreface, preserveAgentOperation: meta.kind === "claude",
    admission: "native", subject: "prompt",
    promptUuid: inputId ? claudeInputUuid(inputId) : undefined,
    images: o.images,
    preparedClaudeContent,
    direct: pendingSend?.direct,
    ...(pendingSend && !pendingSend.direct ? { checkInput: (started: boolean, table?: ProcessTable) => assertAgentSendHarness(name, meta, started, false, table) } : {}),
    beforePaste: () => {
      // A marker on an idle host is an ended turn's leftover: the ordered path looks at the seat, then releases it.
      if (pendingSend?.direct && meta.kind === "claude" && readClaudeOperationMarker(meta)) {
        throw new DirectSendMissed(readClaudeMachineState(meta)?.state !== "idle");
      }
      captureExecutionSendBoundary({ launch: { session_id: name, launch_id: meta.launch_id }, boundary: {
        event_cursor: startOffset, operation_id: operationId, turn_id: null, steer_id: null } });
      recordInterimBoundary(meta, startOffset, operationId);
      if (meta.kind === "claude") {
        // durable／anonymousを分岐する前に同じsend preflightを通す。拒否されるpromptの
        // receipt／active markerだけを残して、来ないStopを待つ状態を作らない。
        prepareSendText(text, { raw: o.raw });
        if (operationId) {
          reserveClaudeOperation(meta, operationId, startOffset, inputId);
        } else reserveAnonymousClaudeTurn(meta, startOffset, inputId);
      }
    },
  });
  let residue = isMachineSeat(meta) ? { residue: null, samples: 0 } : await detectAgentSubmitResidue(name, meta.kind, dispatchText);
  // Cursorはcomposerへの貼付反映後でも最初のEnterを取り落とすことがある。本文残留を
  // 陽性観測した場合だけ同じEnterを一度再送し、再検査後も残る時は失敗として返す。
  residue = await retryCursorSubmitIfResidue(name, meta.kind, dispatchText, residue);
  assertAgentSubmitDelivered(name, meta.kind, residue);
  if (meta.kind === "cursor" && !isAcpMachineSeat(meta)) await assertCursorPromptNotHookBlocked(name);
  return {
    schema: "aiterm.agent-dispatch.v1",
    session_id: meta.aiterm_session,
    launch_id: meta.launch_id,
    vendor: meta.kind,
    harness: agentHarness(meta),
    event_cursor: startOffset,
    operation_id: operationId,
    ...(inputId ? { input_id: inputId } : {}),
    submit_residue: residue.residue,
    pane_input_recovery: paneInputRecovery,
  };
}

export interface AgentSteerReceipt {
  schema: "aiterm.agent-steer.v1";
  session_id: string;
  launch_id: string;
  vendor: AgentKind;
  harness: AgentHarness;
  // 打鍵前に行った pane 入力の回復（"fg" / "fg_stopped" / "stty_raw"）。何もしなければ空配列。
  pane_input_recovery: string[];
  // BellTeamのため（ADR 0122）: この差し込みを追う手がかり。頼まれた時（follow）だけ付く。控えを取れなかった時はnull。
  follow?: { steer_id: string; event_cursor: number; interim_from: string } | null;
}

export type AgentSendReceipt = AgentDispatchReceipt | AgentSteerReceipt;

// Grok CLIは実行中の送信を次turn用の待ち行列へ入れ、「Enter to send now」で現在turnへ差し込む。
const GROK_QUEUED_SEND_NOW_RE = /Queued · Enter to send now|Enter:send now/;
// 待ち行列の表示は入力欄の直上と操作案内に出る。scrollbackへ流れた古い表示を数えないよう、画面末尾だけを見る。
const grokSteerQueued = (screen: string): boolean =>
  GROK_QUEUED_SEND_NOW_RE.test(screen.split("\n").filter(line => line.trim()).slice(-10).join("\n"));
// Cursor Agentは実行中の送信を「follow-ups」枠へ入れ、「enter steer」で現在turnへ差し込む。
const CURSOR_FOLLOW_UP_STEER_RE = /enter steer · /;
const cursorSteerQueued = (screen: string): boolean =>
  CURSOR_FOLLOW_UP_STEER_RE.test(screen.split("\n").filter(line => line.trim()).slice(-30).join("\n"));
const STEER_SCREEN_POLL_MS = 100;
const STEER_SCREEN_MAX_SAMPLES = 50;
// 待ち行列の表示が遅い端末がある（fox 2026-10-03: Cursorへ送ってから表示まで8〜9秒。5秒で打ち切って3回とも失敗した）。
// 子のturnが続いている間は、文は待ち行列へ入るしかないので、ここまで待つ。
const STEER_SCREEN_RUNNING_MAX_SAMPLES = 300;
const STEER_RUNNING_CHECK_SAMPLES = 10;

async function waitSteerScreen(name: string, predicate: (screen: string) => boolean, stillRunning: () => boolean): Promise<boolean> {
  for (let i = 0; i < STEER_SCREEN_RUNNING_MAX_SAMPLES; i++) {
    if (predicate(captureScreen(name, AGENT_TUI_READY_LINES))) return true;
    // 短い待ちを過ぎたら、子のturnが続いている間だけ待ちを延ばす。終わっていれば、これ以上待っても表示は変わらない。
    if (i >= STEER_SCREEN_MAX_SAMPLES && i % STEER_RUNNING_CHECK_SAMPLES === 0 && !stillRunning()) return false;
    await sleep(STEER_SCREEN_POLL_MS);
  }
  return false;
}

export function __testSteerQueued(kind: AgentKind, screen: string): boolean {
  return kind === "cursor" ? cursorSteerQueued(screen) : grokSteerQueued(screen);
}

// 記録の上でturnが動いている席を、間を置いて見直すまでの待ち。回答を流している画面は、この間に必ず動く（実測で0.15秒ごと）。
const CODEX_RECORD_RUNNING_CONFIRM_MS = 400;

/**
 * Codexの席で、画面は入力待ちに見えるが、記録の上ではturnが動いているか（回答を流している間。Codex 0.160.1は、その間
 * 動作中の行を出さない）。
 * 止まっている席を動いていると読むと、文は新しいturnになるのに差し込みとして返り、その完了を誰も待たない。
 * 読み違えない方へ倒し、次を全部満たす時だけtrueにする。1つでも欠けたら、今までどおり新しいturnの道へ回す。
 * - 画面に入力欄が見えている（承認などの画面は、新しいturnの道が今までどおり打鍵前に断る）。
 * - この起動の記録の最後の境界がturnの開始で、harnessのprocessが生きている（Codexは、生きている間はturnの終わりを必ず書く）。
 * - 間を置いて見直しても、記録は同じturnの開始のままで、画面が動いている（止まっている席の画面は動かない）。
 */
async function codexTurnRunningBehindIdleScreen(name: string, meta: AgentMetadata, screen: string): Promise<boolean> {
  try {
    if (!isAgentTuiIdleReady("codex", screen)) return false;
    const turn = codexRunningTurn(meta);
    if (turn === null) return false;
    if (observeSession(name, undefined, await sendProcessTable()).harness_alive !== true) return false;
    await sleep(CODEX_RECORD_RUNNING_CONFIRM_MS);
    const later = captureScreen(name, AGENT_TUI_READY_LINES);
    if (codexRunningTurn(meta) !== turn) return false;
    // 見直す間に動作中の行が出た時は、画面の読みでも動いている。
    if (isAgentTuiBusy("codex", later)) return true;
    return later !== screen && isAgentTuiIdleReady("codex", later);
  } catch { return false; /* 読めない時は、動いていると数えない */ }
}

/** A refusal before any input: the text starts "CODE: " (so a terminal result's code is read from it) and fail() also types it for a local seat. */
function refusal(code: string, detail: string): AitermError {
  const error = new AitermError(`${code}: ${detail}`, 2);
  error.refusalCode = code;
  error.sendEffect = "not_started";
  return error;
}

const CLAUDE_SELECT_MENU_SETTLE_MS = 250;
const CLAUDE_SELECT_MENU_CLOSE_TIMEOUT_MS = 3000;

/**
 * Claudeの席へ打つ前に、入力欄の代わりに選ぶ画面が出ていないかを見る。
 * 選ぶ画面は貼り付けを捨ててEnterだけを読むので、そのまま送ると文は会話へ入らず、選択中の行が選ばれる
 * （実被弾 2026-10-13: 利用枠に当たった直後の3席で、指揮官氏の文が消えた）。打鍵の前置きは、数字や「j」が選択の操作になる。
 * 利用枠の選ぶ画面はEscで閉じてから送る（Escは何も選ばない。枠が解けていれば文は普通に入り、解けていなければ番がAPIエラーで返る）。
 * 見覚えの無い選ぶ画面は、何も打たずに断る。戻り値は行った回復。
 */
async function clearClaudeSelectMenuBeforeInput(name: string): Promise<string[]> {
  if (!claudeLiveSelectMenu(captureScreen(name, 0))) return [];
  // 描き直しの途中の1枚で打たない。少し置いた2枚目にも同じ画面がある時だけ、開いていると数える。
  await sleep(CLAUDE_SELECT_MENU_SETTLE_MS);
  const menu = claudeLiveSelectMenu(captureScreen(name, 0));
  if (!menu) return [];
  if (menu.kind !== "rate_limit_options") {
    throw refusal("CLAUDE_SELECT_MENU_OPEN",
      `vendor=claude session=${name}\n` +
        `Claude Codeの選ぶ画面が開いています（見出し: ${menu.heading ?? "不明"}）。打った文字は選択の操作として読まれるため、文字列は送信していません。` +
        "pty_read(screen:true) で画面を確かめてください。");
  }
  sendMenuChoice(name, "Escape");
  for (const deadline = performance.now() + CLAUDE_SELECT_MENU_CLOSE_TIMEOUT_MS; performance.now() < deadline;) {
    await sleep(100);
    if (!claudeLiveSelectMenu(captureScreen(name, 0))) return ["claude_rate_limit_menu_closed"];
  }
  throw refusal("CLAUDE_RATE_LIMIT_MENU_NOT_CLOSED",
    `vendor=claude session=${name}\n` +
      "Could not close the usage-limit selection screen (/rate-limit-options) with Esc. The text was not sent. " +
      "Check the screen with pty_read(screen:true).");
}

/** A machine seat did not take a direct send: its host is gone or has not read its input file in time, or (`turnStarted`, nothing written) another send started the turn first. */
class DirectSendMissed extends Error { constructor(readonly turnStarted = false) { super("direct send missed"); } }

/**
 * agent sessionへの唯一の送信口。呼び出し側は子の状態を知らないまま呼び、Aitermがこの時点の画面で振り分ける。
 * 実行中なら現在のturnへ差し込み（steer）、そうでなければ新しいturnとしてdispatchする。
 * 振り分けを呼び出し側へ任せると、状態を見てから呼ぶまでの間に子のturnが変わり、選んだ入口が外れる。
 * machine席へは、順番待ちも席の点検もせずに書く。席が受け取らなかった時だけ、席を確かめて送り直す（二重に届いてよい。オーナー裁定 2027-01-01）。
 * それ以外のsessionへの送信は1本ずつ通し、重なった後の1通は前の1通が終わってから振り分け直す（ADR 0088）。
 */
export async function sendAgentMessage(
  name: string,
  text: string,
  o: { raw?: boolean; before_send?: import("./agent-shared.js").BeforeAgentSend; preface?: string | null; follow?: boolean; images?: readonly string[];
    limit_ms?: number; signal?: AbortSignal;
    /** A send that stops with no text written after before_send ran: called while the seat lock is still held. */
    unsent?: (error: unknown) => void;
    /** The work itself, which outlives an early answer: shutdown waits for it, not for this call's result. */
    behind?: (work: Promise<unknown>) => void } = {},
): Promise<AgentSendReceipt> {
  assertExecutionContext(name);
  assertSessionName(name);
  loadAgentMetadataForSend(name);
  const images = validateAttachedImages(o.images);
  // 前置きは、順番待ちにも入力受付の待ちにも入る前に確かめる（外れた時に待たせない）。
  if (o.preface != null) assertAgentPreface(o.preface);
  const gate = new SendGate(name, o.limit_ms ?? SEND_LIMIT_MS, o.signal);
  let registered = false;
  const before_send = o.before_send && (async (boundary: Parameters<import("./agent-shared.js").BeforeAgentSend>[0]) => {
    gate.check();
    registered = true;
    await sendGate.exit(() => o.before_send!(boundary));
  });
  const direct = async (steer = false): Promise<AgentSendReceipt | null> => {
    const meta = loadAgentMetadata(name);
    // opencode refuses a send during a turn, so it keeps the ordered path. A sleeping seat has to be woken first.
    // The queue holds a launch's first prompt, a wake, a stop or a settings change (direct sends never enter it): this send goes after it.
    if (!isMachineSeat(meta) || meta.kind === "opencode" || agentSendQueues.has(name) || agentDormantState(meta) !== null) return null;
    try { return await sendGate.run(gate, () => sendAgentMessageInLock(name, text, { ...o, before_send, images, direct: true, steer })); }
    catch (error) {
      // A seat that refused before any text was written (a gone ACP seat reads as not ready) is looked at too.
      const missed = error instanceof DirectSendMissed || (!gate.written && (error as AitermError).sendEffect === "not_started");
      if (!missed) {
        if (registered && !gate.written) o.unsent?.(error);
        throw error;
      }
      // The seat did not take it. Only now look at the seat: wake it if it is gone, and send again (a duplicate is accepted).
      if (registered) o.unsent?.(error);
      registered = false;
      return error instanceof DirectSendMissed && error.turnStarted ? direct(true) : null; // the other send's turn is running now, so this one is injected into it
    }
  };
  const ordered = () => withAgentSendLock(name, () => sendGate.run(gate, async () => {
    try {
      gate.check();
      // A resume is finished, never abandoned half way: it runs outside the gate, and the gate after it stops the send.
      const meta = await sendGate.exit(() => resumeAgentInLock(name));
      gate.check();
      return await withAgentResumeTarget(meta, () => sendAgentMessageInLock(name, text, { ...o, before_send, images }));
    } catch (error) {
      if (registered && !gate.written) o.unsent?.(error);
      throw error;
    }
  }));
  const work = direct().then(receipt => receipt ?? ordered());
  o.behind?.(work);
  return gate.answer(work);
}

async function sendAgentMessageInLock(
  name: string,
  text: string,
  o: { raw?: boolean; before_send?: import("./agent-shared.js").BeforeAgentSend; preface?: string | null; follow?: boolean; images?: readonly string[]; direct?: boolean; steer?: boolean },
): Promise<AgentSendReceipt> {
  const meta = loadAgentMetadata(name);
  if (!o.direct) assertAgentSendHarness(name, meta, false, true, await sendProcessTable());
  const machineImages = isMachineSeat(meta) ? o.images : undefined;
  const effectiveText = machineImages
    ? normalizeImagePrompt(text, machineImages.length > 0) ?? text
    : attachImages(text, o.images);
  // 前面回復は busy 判定より先（bash 前面のままだと画面の実行中マーカーを読んでも打鍵が届かない）。
  const paneInputRecovery = o.direct ? [] : await ensureAgentOwnsPaneInput(name, meta.kind);
  if (meta.kind === "claude" && !o.direct) paneInputRecovery.push(...await clearClaudeSelectMenuBeforeInput(name));
  const screen = captureScreen(name, AGENT_TUI_READY_LINES);
  // The host's state speaks for the earlier sends only once it has taken their input.
  if (isClaudeMachine(meta) && !(await waitClaudeInputConsumed(meta, safeStatSize(agentClaudeMachineFilePath(meta.aiterm_session, meta.launch_id, "input"))))
    && o.direct) throw new DirectSendMissed();
  let running = o.steer || agentSendTurnRunning(meta, screen);
  // Codexは回答を流している間、画面に動作中の行を出さない。その間に届いた文を、Codexは動いているturnへ取り込む（ADR 0101）。
  if (!running && !o.direct && meta.kind === "codex" && await codexTurnRunningBehindIdleScreen(name, meta, screen)) running = true;
  if (running) {
    return steerRunningTurn(name, meta, effectiveText, { raw: o.raw, pane_input_recovery: paneInputRecovery, preface: o.preface, follow: o.follow, before_send: o.before_send, images: machineImages, direct: o.direct });
  }
  return dispatchAgentTurnInLock(name, effectiveText, { raw: o.raw, before_send: o.before_send, pane_input_recovery: paneInputRecovery, preface: o.preface, images: machineImages }, { follow: o.follow, direct: o.direct });
}

// The same generation and existing process must still own this pending input.
// Unknown native process observations remain unknown; only proven exit is a
// death refusal. This check runs before waiting and inside each input admission.
function assertAgentSendHarness(name: string, meta: AgentMetadata, inputStarted = false, waiting = false, table?: ProcessTable): boolean {
  let current;
  // An unreadable pane is unknown identity, never proof of absence: typed so the caller sees input not_sent/unknown instead of a plain error.
  try { current = observeSessionNative(name, true, table).result; }
  catch (error) { throw error instanceof PaneReadFailure ? new NativeIdentityError(`AGENT_RESUME_UNCONFIRMED: ${error.message}`, error.sessionGone ? "native_replaced" : "identity_unknown") : error; }
  if (current.exists && current.launch_id !== meta.launch_id) throw new ExecutionError("EXECUTION_STALE_GENERATION");
  const starting = current.reason === "harness_start_unconfirmed";
  if (!current.exists || current.harness_alive === false || (starting && !waiting)) {
    const refused = new AitermError(
      (inputStarted ? `agent session '${name}' の ${agentLabel(meta.kind)} への入力完了を確認できません。本文を再送しないでください。`
        : `AGENT_INPUT_TARGET_UNAVAILABLE: agent session '${name}' の ${agentLabel(meta.kind)} TUI が入力受付状態になりません。文字列は送信していません。`) +
        `\nstate=${current.state} reason=${current.reason}`, 2,
    );
    if (!inputStarted) refused.sendEffect = "not_started";
    throw refused;
  }
  return !starting;
}

function agentSendTurnRunning(meta: AgentMetadata, screen: string): boolean {
  // Claude's operation marker survives tool work without a busy indicator.
  if (meta.kind === "claude") {
    clearClaudeApiErrorOperation(meta);
    // A machine host also reports the turns claude started by itself, which reserve no marker.
    const state = isClaudeMachine(meta) ? readClaudeMachineState(meta)?.state : undefined;
    if (state === "busy" || state === "blocked") return true;
    if (state === "idle") return false;
    return readClaudeOperationMarker(meta) !== null;
  }
  const running = isAgentTuiBusy(meta.kind, screen);
  if (isAcpMachineSeat(meta)) return running;
  // An unaccepted Grok prompt has no running turn to receive another input.
  if (running && meta.kind === "grok" && grokPromptAwaitingAccept(screen)) {
    throw new AitermError(
      `GROK_PROMPT_NOT_ACCEPTED_YET vendor=grok session=${meta.aiterm_session}\n` +
        "Grok has not yet accepted the previous text (the screen shows \"Waiting for the agent to accept the prompt\"). The text was not sent. " +
        "Send again after the wait for the previous text to complete ends. If Grok cannot accept it for 120 seconds, it cancels the previous text on its own.", 2,
    );
  }
  // Cursor can retain a stale busy indicator after its recorded turn ended.
  return running && (meta.kind !== "cursor" || latestCursorCompletion(meta, readTranscriptLines) === null);
}

/**
 * 実行中turnへ追加の指示を渡す。各harnessの標準操作だけを使い、完了境界は1つに保つ。
 * - Codex: 次のtool呼出し後に同じturnへ入る（rolloutのturn_idが同じ）。
 * - Claude Code: 次のtool境界で同じturnへ入り、Stopは1回。
 * - Cursor: 「follow-ups」枠へ入れた後に「enter steer」で現在turnへ移す。turn_endedは最後に1回。
 * - Grok: 待ち行列へ入れた後に「send now」を押す。旧turnは`cancelled`（trigger=send_now）で閉じ、
 *   新turnが作業を継ぐ。完了判定はこの継ぎ目を完了と数えない（grokCompletionEvent）。
 */
/**
 * 差し込みを打つ直前の位置と、文の頭を控える（ADR 0122）。控えられなくても差し込みは止めない。
 * 完了の位置は、そこから今までの待ちを始めると「打った後の最初の完了」で返る位置。Cursorの位置はuser発話の数で、
 * 差し込みが新しいuser発話として書かれない時も今の番の終わりで返るよう、今の番の手前を指す。
 */
function recordSteerPosition(meta: AgentMetadata, body: string, promptId?: string): AgentSteerReceipt["follow"] {
  try {
    const completion = agentCompletionCursor(meta);
    const cursor = meta.kind === "cursor" ? Math.max(0, completion - 1) : completion;
    const entry = recordSteer(meta, interimFromNow(meta, cursor), body, promptId);
    return entry ? { steer_id: entry.steer_id, event_cursor: entry.event_cursor, interim_from: entry.interim_from } : null;
  } catch {
    return null;
  }
}

function openCodeBusy(name: string): AitermError {
  return Object.assign(new AitermError(`AGENT_SEND_BUSY: agent session '${name}' is running a turn or waiting for an answer. OpenCode takes no send during a turn; nothing was sent. Send it again after the turn ends.`, 2),
    { sendEffect: "not_started" as const });
}

async function steerRunningTurn(
  name: string,
  meta: AgentMetadata,
  text: string,
  o: { raw?: boolean; pane_input_recovery: string[]; preface?: string | null; follow?: boolean; before_send?: import("./agent-shared.js").BeforeAgentSend; images?: readonly string[]; direct?: boolean },
): Promise<AgentSendReceipt> {
  if (meta.kind === "opencode") throw openCodeBusy(name);
  const prefaced = splitAgentPreface(meta.kind, o.preface, text, { defaultForWrapped: !o.raw });
  text = prepareSendText(prefaced.body, { raw: o.raw });
  // Prepare and size-check attachments BEFORE recordSteerPosition writes a steer ledger entry.
  const preparedClaudeContent = (isClaudeMachine(meta) || isAcpMachineSeat(meta)) && o.images?.length
    ? (isAcpMachineSeat(meta)
      ? buildAcpMachineUserContent(`${prefaced.typedPreface ?? ""}${text}`, o.images)
      : buildClaudeMachineUserContent(`${prefaced.typedPreface ?? ""}${text}`, o.images))
    : undefined;
  const acpPromptId = isAcpMachineSeat(meta) && (o.follow || meta.kind === "grok") ? randomUUID() : undefined;
  sendGate.getStore()?.check();
  const receipt: AgentSteerReceipt = {
    schema: "aiterm.agent-steer.v1" as const,
    session_id: meta.aiterm_session,
    launch_id: meta.launch_id,
    vendor: meta.kind,
    harness: agentHarness(meta),
    pane_input_recovery: o.pane_input_recovery,
    ...(o.follow || meta.kind === "grok" ? { follow: recordSteerPosition(meta, text, acpPromptId) } : {}),
  };
  // Claudeのoperation相関は変えない。差し込みは実行中turnの一部であり、新しいturnを予約しない。
  await submitAgentComposerText(name, meta.kind, text, {
    force: true, raw: o.raw, typedPreface: prefaced.typedPreface, preserveAgentOperation: meta.kind === "claude",
    admission: "native", subject: "injected text",
    inputMeta: meta,
    images: o.images,
    preparedClaudeContent,
    promptUuid: acpPromptId,
    direct: o.direct,
    checkInput: o.direct ? undefined : (started, table) => assertAgentSendHarness(name, meta, started, false, table),
  });
  // GrokとCursorは実行中の送信を待ち行列へ入れる。そのままだと現在turnの完了後に別turnとして動き、
  // 完了通知が差し込み前の回答で届いてしまう。待ち行列へ入ったことを確かめ、標準の「今すぐ送る」で現在turnへ移す。
  const queued = !isMachineSeat(meta)
    ? (meta.kind === "grok" ? grokSteerQueued : meta.kind === "cursor" ? cursorSteerQueued : null)
    : null;
  if (queued) {
    const label = meta.kind === "cursor" ? "Cursor" : "Grok";
    // Native completion takes precedence over a stale busy indicator.
    const stillRunning = (): boolean => meta.kind === "cursor"
      ? latestCursorCompletion(meta, readTranscriptLines) === null
      : !grokTurnSettled(meta) && isAgentTuiBusy(meta.kind, captureScreen(name, AGENT_TUI_READY_LINES));
    const entry = meta.kind === "grok" && receipt.follow ? readSteerEntry(meta, receipt.follow.steer_id) : null;
    const accepted: { current: ReturnType<typeof grokSteerAcceptance> } = { current: null };
    const sawQueue = await waitSteerScreen(name, screen => {
      accepted.current = entry ? grokSteerAcceptance(meta, entry) : null;
      return accepted.current !== null || queued(screen);
    }, stillRunning);
    if (accepted.current) {
      if (accepted.current.placement === "same_turn") return receipt;
      const boundary = { session_id: name, launch_id: meta.launch_id, vendor: meta.kind,
        harness: agentHarness(meta), event_cursor: accepted.current.event_cursor, operation_id: null };
      try {
        // The native input already started a new turn; bind its delivery without submitting again.
        assertAgentSendHarness(name, meta, true, false, await sendProcessTable());
        await o.before_send?.(boundary);
        assertAgentSendHarness(name, meta, true, false, await sendProcessTable());
      } catch (cause) {
        const error = new AitermError(`STEER_NOT_QUEUED vendor=${meta.kind} session=${name}\n本文は新turnで受理されましたが、完了配送の登録を確認できません。本文を再送しないでください。`, 2);
        error.cause = cause;
        error.sendFailure = steerUnknownFailure(meta, "STEER_NOT_QUEUED", receipt.follow);
        throw error;
      }
      recordInterimBoundary(meta, accepted.current.event_cursor, null);
      return { schema: "aiterm.agent-dispatch.v1", ...boundary, submit_residue: null, pane_input_recovery: receipt.pane_input_recovery };
    }
    if (!sawQueue) {
      const error = new AitermError(
        `STEER_NOT_QUEUED vendor=${meta.kind} session=${name}\n` +
          `差し込む文が${label}の待ち行列へ入ったことを確認できません。子のturnが送る直前に終わっていた時は、` +
          `文が新しいturnとして始まった可能性があります。受理は不明です。本文を再送しないでください。`, 2,
      );
      error.sendFailure = steerUnknownFailure(meta, "STEER_NOT_QUEUED", receipt.follow);
      throw error;
    }
    const queuedTable = await sendProcessTable();
    await withExecutionNativeAdmission(name, () => {
      assertAgentSendHarness(name, meta, true, false, queuedTable);
      if (queued(captureScreen(name, AGENT_TUI_READY_LINES))) sendKey(name, "Enter");
    });
    if (!await waitSteerScreen(name, screen => !queued(screen), stillRunning)) {
      const error = new AitermError(
        `STEER_STILL_QUEUED vendor=${meta.kind} session=${name}\n` +
          `差し込む文が${label}の待ち行列に残っています。受理は不明です。本文を再送しないでください。`, 2,
      );
      error.sendFailure = steerUnknownFailure(meta, "STEER_STILL_QUEUED", receipt.follow);
      throw error;
    }
  }
  // Cursorだけは実行中でも入力欄の残留を確実に見分けられる（dispatchと同じ扱い）。Codex／Claudeは
  // 待ち行列に入った文が入力欄の近くへ表示されるため、残留判定で失敗にしない。
  if (meta.kind === "cursor" && !isMachineSeat(meta)) {
    let residue = await detectAgentSubmitResidue(name, meta.kind, text);
    residue = await retryCursorSubmitIfResidue(name, meta.kind, text, residue);
    if (residue.residue === true) {
      throw new AitermError(
        `submit_residue=true vendor=${meta.kind} session=${name}\n` +
          "The injected text remains in the Cursor input box and could not be passed to the running turn.", 2,
      );
    }
  }
  return receipt;
}

function steerUnknownFailure(meta: AgentMetadata, code: "STEER_NOT_QUEUED" | "STEER_STILL_QUEUED", follow: AgentSteerReceipt["follow"]): NonNullable<AitermError["sendFailure"]> {
  // Cursor has no proven acceptance reader yet; never expose an old-turn waiter for unknown input.
  const tracked = meta.kind === "grok" ? follow : null;
  return { schema: "aiterm.agent-send-error.v1", code, outcome: "outcome_unknown", effect: "possible",
    session_id: meta.aiterm_session, launch_id: meta.launch_id, vendor: meta.kind, harness: agentHarness(meta),
    event_cursor: tracked?.event_cursor ?? null, input_ref: tracked?.steer_id ?? null, interim_from: tracked?.interim_from ?? null };
}

export async function runClaudeOperation({
  session_id: name,
  action,
  operation_id: operationIdInput,
  text,
  before_send,
}: {
  session_id: string;
  action: "issue" | "recover";
  operation_id: string;
  text?: string | null;
  before_send?: import("./agent-shared.js").BeforeAgentSend;
}): Promise<ClaudeOperationResult> {
  if (action === "issue") assertExecutionContext(name);
  assertSessionName(name);
  if (action !== "issue" && action !== "recover") {
    throw new AitermError("Specify \"issue\" or \"recover\" for action", 2);
  }
  const operationId = validateOperationId(operationIdInput);
  const meta = loadAgentMetadata(name);
  if (meta.kind !== "claude") throw new AitermError("claude_turn can only be used with an aiterm-correlated Claude agent session", 2);

  let dispatchReceipt: AgentDispatchReceipt | null = null;
  if (action === "issue") {
    if (typeof text !== "string" || text.length === 0) {
      throw new AitermError("claude_turn issue requires a non-empty text", 2);
    }
    // v0.16.0: issue は dispatch-only。完了通知は aiterm-wait --operation、回収は recover が担う。
    dispatchReceipt = await dispatchAgentTurn(name, text, { operation_id: operationId, before_send });
  } else {
    if (text != null) throw new AitermError("text cannot be specified for claude_turn recover", 2);
  }

  const inspected = inspectClaudeOperation(meta, operationId, action);
  // issue は dispatch の submit 座礁観測を捨てずに返す（観測を払ったのに信号を返さない契約矛盾を作らない）。
  const result = dispatchReceipt ? { ...inspected, submit_residue: dispatchReceipt.submit_residue } : inspected;
  if (action === "issue" && result.status === "pending") {
    return { ...result, status: "accepted" };
  }
  return result;
}

function inspectClaudeOperation(
  meta: AgentMetadata,
  operationId: string,
  action: "issue" | "recover",
): ClaudeOperationResult {
  const base = {
    schema: "aiterm.claude-operation-result.v1" as const,
    action,
    session_id: meta.aiterm_session,
    operation_id: operationId,
    submit_residue: null as boolean | null,
  };
  const active = readClaudeOperationMarker(meta);
  if (active) {
    if (active.operationId !== operationId) {
      throw new AitermError(
        `${active.operationId ? `Another operation ${active.operationId}` : "A Claude turn without operation_id"} is unresolved`,
        2,
      );
    }
    return { ...base, status: "pending", raw_output: null, reason: null };
  }
  if (!hasClaudeDispatchReceipt(meta, operationId)) {
    return { ...base, status: "unknown", raw_output: null, reason: "operation_not_found" };
  }
  const done = completedClaudeOperationEvent(meta, operationId);
  if (!done) return { ...base, status: "unknown", raw_output: null, reason: "result_unknown" };
  if (!meta.vendor_session_id && done.vendor_session_id) {
    bindAgentHarnessSession(meta, done);
    writeAgentMetadata(meta);
  }
  const rawOutput = readClaudeResultText(meta, done, operationId, transcriptUnavailable);
  return { ...base, status: "completed", raw_output: rawOutput, reason: null };
}

// ── 対話型エージェント起動（Claude / Codex / Grok Build / Cursor）──────
// aiterm の永続端末に、指定モデルの対話エージェント TUI を起動する。以後は pty_read で画面を
// 読み、pty_send で操作する＝aiterm の対話パラダイムそのもの。モデルはツールごとに固定し、
// reasoning effort は引数で渡す。CLI 未導入環境は明示エラー（動くフリをしない）。

const THROUGHLINE_HANDOFF_CONTEXT_SCHEMA = "throughline.handoff_context.v1";
const PORTABLE_FORK_MISSION_SEPARATOR = "\n\n---\n\n## Portable fork mission\n\n";


export function composePortableForkPrompt(context: string, mission: string): string {
  return context + PORTABLE_FORK_MISSION_SEPARATOR + mission;
}

function portableForkPrompt(
  sourceSessionId: string,
  mission: string,
  supplementFile: string | null,
): string {
  const bin = resolveThroughlineBin();
  if (!bin) {
    throw new AitermError("Throughline CLI was not found. No portable fork session was created", 2);
  }
  const result = runThroughlineHandoffContext(bin, sourceSessionId, supplementFile);
  if (result.error || result.status !== 0) {
    throw new AitermError("Failed to get Throughline handoff-context. No portable fork session was created", 2);
  }

  let value: unknown;
  try {
    value = JSON.parse(result.stdout ?? "");
  } catch {
    value = null;
  }
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    (value as { schema?: unknown }).schema !== THROUGHLINE_HANDOFF_CONTEXT_SCHEMA ||
    (value as { status?: unknown }).status !== "ready" ||
    (value as { sessionId?: unknown }).sessionId !== sourceSessionId ||
    typeof (value as { context?: unknown }).context !== "string" ||
    !(value as { context: string }).context.trim()
  ) {
    throw new AitermError("Invalid response from Throughline handoff-context. No portable fork session was created", 2);
  }
  return composePortableForkPrompt((value as { context: string }).context, mission);
}

/** harness CLI の存在だけを安全に要約する。認証状態・実行出力・解決先 path は返さない。 */
export function harnessLauncherDiagnostic(kind: AgentKind): DiagnosticStatus {
  try {
    return resolveAgentBin(kind) ? "ready" : "not_applicable";
  } catch {
    return "unverified";
  }
}


function buildAgentCmd(
  kind: AgentKind,
  bin: string,
  model: string | null,
  effort: string | null,
  prompt: string | null,
  meta: AgentMetadata | null = null,
  cursorFast = false,
): string {
  const machineDriver = machineSeatDriver(meta);
  if (meta && machineDriver) return machineDriver.buildLaunchCmd(bin, model, effort, prompt, meta);
  if (kind === "claude") return buildClaudeAgentCmd(bin, model, effort, prompt, meta);
  if (kind === "codex") return buildCodexAgentCmd(bin, model, effort, prompt, meta);
  if (kind === "cursor") return buildCursorAgentCmd(bin, model, effort, prompt, meta, cursorFast);
  if (kind === "antigravity") return antigravityAgentArgv(bin, model, prompt, meta).map(shq).join(" ");
  if (kind === "opencode") throw new AitermError("OpenCode runs only as the opencode-machine harness", 2);
  return buildGrokAgentCmd(kind, bin, model, effort, prompt, meta);
}

/**
 * 席の会話ID（`--session-id`で起こすClaude CodeとGrokだけ、起動の時点で決まっている）。席のprocessが起こした子にも起動の印
 * （AITERM_AGENT_LAUNCH_ID）は継がれるので、hookなどが「席そのものの会話か」を見分ける時は、この値を自分の会話IDと比べる（ADR 0118）。
 */
function agentVendorSessionEnv(meta: AgentMetadata): [string, string][] {
  return meta.vendor_session_id ? [["AITERM_AGENT_VENDOR_SESSION_ID", meta.vendor_session_id]] : [];
}

/**
 * 席へ渡すAitermの環境変数（名前と値）の唯一の一覧。呼び手が指定した継承分を先に置き、席の控えが無い時は継承分だけ。
 * shell別の引用はここでは付けず、POSIXの前置き（agentEnvPrefix）とWindowsのPowerShell行（windowsAgentLaunchLine）が同じ一覧から作る。
 */
function agentEnvEntries(meta: AgentMetadata | null, sid: string, envVars: string[] = []): [string, string][] {
  const inherited = envVars.flatMap((name): [string, string][] => {
    const value = launchEnvValue(name);
    return value === undefined ? [] : [[name, value]];
  });
  if (!meta) return inherited;
  return [
    ...inherited,
    ["AITERM_AGENT_KIND", meta.kind],
    ["AITERM_SESSION_ID", sid],
    ["AITERM_AGENT_SESSION_ID", sid],
    ["AITERM_AGENT_LAUNCH_ID", meta.launch_id],
    ...agentVendorSessionEnv(meta),
    ["AITERM_AGENT_ROLE", meta.agent_role ?? "subagent"],
    ["AITERM_AGENT_PARENT_SESSION_ID", meta.parent_session_id ?? "host-root"],
    ["AITERM_AGENT_DEPTH", String(meta.delegation_depth ?? 1)],
    ["AITERM_AGENT_LINEAGE", meta.lineage ?? `host-root>${meta.kind}:${sid}`],
    ["AITERM_AGENT_DELEGATION_ALLOWED", meta.delegation_allowed === true ? "true" : "false"],
    ["AITERM_STATE_BASE", runtimeStateBase()],
    // Fork marker for transcript readers (ADR 0140): set before the CLI starts, so every hook inherits it.
    ...(meta.fork_of ? [["THROUGHLINE_SESSION_KIND", "fork"], ["THROUGHLINE_PARENT_SESSION_ID", meta.fork_of.vendor_session_id],
      ["THROUGHLINE_FORK_ID", meta.fork_of.fork_id ?? sid]] as [string, string][] : []),
  ];
}

const SEAT_FORWARD_PORT_ENV = "AITERM_SEAT_FORWARD_PORT";

/** A terminal-bound launch's route back (private line only). Passed by the 0600 launch file, never saved in the recipe;
 * a caller that lists the name in env_vars already has it through the inherited entries. */
function seatForwardEntries(envVars: string[]): [string, string][] {
  const port = privateEnvValue(SEAT_FORWARD_PORT_ENV);
  return port === undefined || envVars.includes(SEAT_FORWARD_PORT_ENV) ? [] : [[SEAT_FORWARD_PORT_ENV, port]];
}

/** POSIX shellの起動行に前置する環境変数。Grokは自分の認証の正本と自動更新停止の値を、共通の一覧の前に置く。 */
function agentEnvPrefix(meta: AgentMetadata | null, sid: string, envVars: string[] = []): string {
  const tokens = [
    ...(meta?.kind === "grok" ? grokEnvTokens(meta) : []),
    ...agentEnvEntries(meta, sid, envVars).map(([name, value]) => `${name}=${shq(value)}`),
  ];
  return tokens.length ? tokens.join(" ") + " " : "";
}

/** Inherited values are written to a 0600 file the launch line sources and deletes, so the typed
 * line and the pane log carry only its path (remote-terminal.md R7). Identity names stay inline. */
/** The env names a resume compares. Claude: the login is not a setting (lifecycle-state-ownership 4b), and every Claude
 * recipe carries CLAUDE_CONFIG_DIR, which Aiterm adds from the root (configuration_root decides it), not the caller. */
function resumeEnvNames(kind: AgentKind, names: string[]): string[] {
  return [...new Set(names)].filter(name => kind !== "claude" || (name !== CLAUDE_LOGIN_ENV && name !== "CLAUDE_CONFIG_DIR")).sort();
}

function launchEnvSource(sid: string, entries: [string, string][]): string {
  if (entries.length === 0) return "";
  const file = path.join(agentsDir(), `${sid}.${randomBytes(8).toString("hex")}.launch-env`);
  fs.writeFileSync(file, entries.map(([name, value]) => `export ${name}=${shq(value)}\n`).join(""), { mode: 0o600, flag: "wx" });
  return `. ${shq(file)} && rm -f ${shq(file)} && `;
}

function buildAgentLaunchNote(
  kind: AgentKind,
  model: string | null,
  effort: string | null,
  meta: AgentMetadata | null,
): string {
  if (kind === "claude") return claudeLaunchNote(model, effort, meta);
  if (kind === "cursor") return cursorLaunchNote(model, effort, meta);
  if (kind === "antigravity" || kind === "opencode") return `model=${model ?? "CLI default"} effort=${effort ?? "CLI default"}.`;
  if (kind !== "codex") return grokLaunchNote(kind, model, effort, meta);
  return codexLaunchNote(model, effort, meta);
}

function claudeLaunchRequestDigest({
  sessionName,
  model,
  effort,
  cwd,
  agentDone,
}: {
  sessionName: string;
  model: string | null;
  effort: string | null;
  cwd: string | null;
  agentDone: boolean;
}): string {
  const canonical = JSON.stringify({
    schema: "aiterm.claude-agent-launch-request.v1",
    provider: "claude",
    session_name: sessionName,
    model,
    reasoning_effort: effort,
    cwd,
    managed_completion: agentDone,
  });
  return `sha256:${createHash("sha256").update(canonical, "utf8").digest("hex")}`;
}

function requireMatchingClaudeLaunch(name: string, operationId: string, requestDigest: string): AgentMetadata {
  const meta = loadAgentMetadata(name);
  if (meta.kind !== "claude") {
    throw new AitermError(`session '${name}' is not the Claude agent session targeted for correlation`, 2);
  }
  if (meta.launch_operation_id !== operationId || meta.launch_request_digest !== requestDigest) {
    throw new AitermError(
      `The Claude launch identity of session '${name}' does not match. The existing session cannot be reused until it is closed`,
      2,
    );
  }
  return meta;
}

function existingAgentLaunchResult(
  kind: AgentKind,
  sid: string,
  model: string | null,
  effort: string | null,
): [string, string] {
  return [
    sid,
    `Recovered the correlated launch of ${agentLabel(kind)} from existing session ${sid}. ` +
      `${buildAgentLaunchNote(kind, model, effort, null)} The CLI was not resent.\n${attachHint(sid)}`,
  ];
}

export async function openAgent(
  kind: AgentKind,
  opts: {
    session_name?: string | null;
    model?: string | null;
    reasoning_effort?: string | null;
    cwd?: string | null;
    prompt?: string | null;
    agent_done?: boolean | null;
    launch_operation_id?: string | null;
    write_scope?: string;
    auto_approve?: boolean;
    env_vars?: string[];
    // ファスト（ADR 0114）。openAgentWithInitialPromptが起動の前に決めて渡す。
    // cursor_fast: 起動のmodel IDへ -fast を付ける。fast_state: 起こした直後の席の状態。base_model: fast版へ替える前の元のmodel ID。
    cursor_fast?: boolean;
    fast_state?: boolean;
    base_model?: string | null;
    claude_root?: ClaudeConfigRoot;
    append_system_prompt?: string | null;
    mcp_config?: Record<string, unknown> | null;
    settings_env?: Record<string, string> | null;
    claude_harness?: "claude-code" | "claude-machine" | null;
    codex_harness?: "codex-cli" | "codex-machine" | null;
    cursor_harness?: "cursor-cli" | "cursor-machine" | null;
    grok_harness?: "grok-cli" | "grok-machine" | null;
    antigravity_harness?: "antigravity-cli" | "antigravity-machine" | null;
    allowed_providers?: string[] | null;
    seat_role?: AgentSeatRole;
    fork_of?: AgentForkOf;
  } = {},
): Promise<[string, string]> {
  assertExecutionContext(opts.session_name);
  return (await prepareAgentLaunch(kind, opts))() as [string, string];
}

let launchTurn: Promise<unknown> = Promise.resolve();
/** Creation steps (about 1 s each) run one at a time with a turn of the event loop between them, so other calls are answered meanwhile. */
function takeLaunchTurn<T>(create: () => T | Promise<T>): Promise<T> {
  const run = launchTurn.then(create);
  const next = () => new Promise<void>(done => setImmediate(done));
  launchTurn = run.then(next, next);
  return run;
}

/** Resolve and validate the CLI before taking native admission. Only the
 * returned synchronous creation/metadata/CLI segment shares the graph mutex.
 * The vendor checks end here, before any native exists.
 */
async function prepareAgentLaunch(kind: AgentKind, opts: Parameters<typeof openAgent>[1] = {},
  // macOS: read the births of the created native without blocking; the closure then returns a promise.
  asyncBirths = false): Promise<() => [string, string] | Promise<[string, string]>> {
  assertNoDormantSession(opts.session_name);
  const label = agentLabel(kind);
  // 前提検証は session を作る前に全部済ませる（失敗の残骸 session を作らない）。
  // model/effort → bin → cwd の順: model/effort 検証は CLI 不在の端末でも同じ結果になる（テスト可能性）。
  let model: string | null = null;
  if (opts.model != null) {
    model = opts.model.trim();
    if (!model) throw new AitermError("model is an empty string (omit it or specify a valid model name)", 2);
  }
  const effort = opts.reasoning_effort ?? null;
  const writeScope = opts.write_scope;
  const envVars = opts.env_vars ?? [];
  for (const name of envVars) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
      throw new AitermError(`env_vars contains an invalid environment variable name: ${JSON.stringify(name)}`, 2);
    }
  }
  if (effort && kind === "claude" && !CLAUDE_EFFORTS.has(effort)) {
    throw new AitermError("Claude Code reasoning_effort must be one of low/medium/high/xhigh/max", 2);
  }
  if (kind === "cursor") validateCursorModelEffort(model, effort);
  const agentDone = !!opts.agent_done;
  if (kind === "opencode") {
    // OpenCode picks a model itself when none is given (a third-party free one when nothing is configured).
    if (!model || !/^[^/\s]+\/\S+$/.test(model)) throw new AitermError("OpenCode requires model as <provider>/<model>", 2);
    if (!agentDone) throw new AitermError("OpenCode runs only as the opencode-machine harness (agent_done:true)", 2);
  }
  const allowedProviders = opts.allowed_providers == null ? null : checkOpenCodeProviders(opts.allowed_providers);
  const launchOperationId = opts.launch_operation_id == null
    ? null
    : validateOperationId(opts.launch_operation_id);
  if (launchOperationId !== null) {
    if (kind !== "claude") {
      throw new AitermError("launch_operation_id can only be specified for a Claude agent", 2);
    }
    if (!opts.session_name) {
      throw new AitermError("launch_operation_id requires an explicit session_name", 2);
    }
    assertSessionName(opts.session_name);
    if (!agentDone) {
      throw new AitermError("launch_operation_id requires agent_done:true", 2);
    }
    if (opts.prompt != null) {
      throw new AitermError("prompt cannot be specified for a launch with launch_operation_id", 2);
    }
  }
  // 継承lineageの破損はsession作成前にfail loudする。root callerにはhost-root/depth 1を割り当てる。
  const lineageSeed = readAgentLineageSeed();
  if (opts.seat_role === "resident" && (lineageSeed.parentSessionId !== "host-root" || lineageSeed.delegationDepth !== 1)) {
    const requestedHarness = opts.claude_harness === "claude-machine" ? "claude-machine"
      : opts.codex_harness === "codex-machine" ? "codex-machine"
      : opts.cursor_harness === "cursor-machine" ? "cursor-machine"
      : opts.grok_harness === "grok-machine" ? "grok-machine"
      : opts.antigravity_harness === "antigravity-machine" ? "antigravity-machine"
      : agentHarness(kind);
    throw launchInputRefusal(requestedHarness, "seat_role:\"resident\" can only be used for a top-level host launch (host-root / depth 1). It cannot be specified for a nested delegated child seat.");
  }
  let bin: string | null;
  try {
    bin = resolveAgentBin(kind);
  } catch (error) {
    ownTelemetryFailure("AITERM.VENDOR_LAUNCHER_UNRESOLVED", error, 2);
  }
  if (!bin) {
    const where = kind === "claude"
      ? "~/.local/bin/claude"
      : kind === "opencode"
      ? "~/.opencode/bin/opencode"
      : kind === "codex"
        ? "~/.local/bin/codex"
        : kind === "cursor"
          ? "~/.local/bin/cursor-agent"
          : kind === "antigravity" ? "~/.local/bin/agy (on Windows, LOCALAPPDATA/agy/bin/agy.exe)" : "~/.grok/bin/grok";
    ownTelemetryFailure("AITERM.VENDOR_CLI_UNAVAILABLE", new AitermError(`The CLI for ${label} was not found (requires ${where} or PATH)`, 2), 2);
  }
  // cwd 検証（session を作る前に。cd 失敗はシェル内で静かに死に「起動した」と偽成功を返すため）。
  let cwd: string | null = null;
  if (opts.cwd != null) {
    if (!opts.cwd.trim()) {
      throw new AitermError("cwd is an empty string (omit it or specify a valid directory)", 2); // A6
    }
    if (opts.cwd.startsWith("~")) {
      // statSync は ~ を展開しない。「存在しません」でなく展開されない旨を正直に伝える（A6）。
      throw new AitermError(`~ in cwd is not expanded. Specify an absolute path: ${opts.cwd}`, 2);
    }
    let st: fs.Stats | null = null;
    try {
      st = fs.statSync(opts.cwd);
    } catch {
      st = null;
    }
    if (!st || !st.isDirectory()) {
      throw new AitermError(`CWD_UNAVAILABLE: cwd '${opts.cwd}' does not exist as a directory`, 2);
    }
    cwd = opts.cwd;
  }
  if (kind === "antigravity" && cwd === null) cwd = process.cwd();
  const launchRequestDigest = launchOperationId === null
    ? null
    : claudeLaunchRequestDigest({
        sessionName: opts.session_name as string,
        model,
        effort,
        cwd,
        agentDone,
      });
  if (launchOperationId !== null && sessionExists(opts.session_name as string)) {
    requireMatchingClaudeLaunch(opts.session_name as string, launchOperationId, launchRequestDigest as string);
    return () => existingAgentLaunchResult("claude", opts.session_name as string, model, effort);
  }
  const claudeRoot = kind === "claude" ? opts.claude_root : undefined;
  if (claudeRoot && envVars.includes("CLAUDE_CONFIG_DIR"))
    throw new AitermError("AGENT_CONFIGURATION_ROOT_REJECTED: CLAUDE_CONFIG_DIR in env_vars and configuration_root cannot be specified together.", 2);
  const claudeEnv = claudeRoot ? withClaudeConfigRoot(process.env, claudeRoot) : process.env;
  const claudeRootEntries: [string, string | null][] = claudeRoot ? [["CLAUDE_CONFIG_DIR", claudeRoot.selector]] : [];
  // No Claude pre-check (ADR 0020, 2026-11-11): it read this computer's login, not the seat's private-env credential; a logged-out Claude stops at its login screen.
  if (kind === "cursor" && opts.cursor_harness !== "cursor-machine") await assertCursorAuthenticationReady(bin);
  if (kind === "antigravity" && opts.antigravity_harness !== "antigravity-machine") {
    const auth = await antigravityAuthStatus(bin, cwd ?? process.cwd());
    if (auth.status === "unauthenticated") throw launchAuthRequired("antigravity-cli", `${auth.message}`);
    if (auth.status !== "authenticated") throw new AitermError(`ANTIGRAVITY_AUTH_REQUIRED: ${auth.message}`, 2);
    if (model !== null || effort !== null) {
      const at = cwd ?? process.cwd();
      model = await resolveAntigravityModel(await antigravityModelRows(bin, at), model, effort, null, () => antigravityModelChoices(bin, at));
    }
  }
  if (kind === "antigravity") mergeAntigravityHooks();
  // Windows agent launches run in a native PowerShell pane. Accepted shebang
  // wrappers use noninteractive Git Bash in that pane; there is no WSL bridge.
  // 未検証リスク: npm グローバル導入の codex.cmd/.bat シムの対話 TUI 描画は実 Windows でしか確認
  // できない（CI 非対象。docs/03_audit-sweep-2026-07.md 参照）。native .exe の TUI 描画は
  // grok.exe で実測済み（2026-08-15）。
  // Windows の grok は Windows native の grok.exe だけを起動する（オーナー裁定 2026-08-15:
  // WindowsネイティブはWindowsネイティブで完結させ、WSL2へ持ち込まない）。WSL 側 grok を起動すると
  // harness 実体が WSL process になり、auth・session 記録（events/chat_history）が WSL home 側へ分裂して
  // transcript／completion を回収できない（実被弾: 2026-08-15 olc-plan-review-grok2）。
  if (isWin && kind === "grok" && !isWindowsNativeExecutable(bin)) {
    ownTelemetryFailure(
      "AITERM.VENDOR_CLI_UNAVAILABLE",
      new AitermError(
        `The ${label} launcher on Windows can only start the Windows native grok.exe (currently resolved to: ${bin}). ` +
          "Install the Windows version of Grok CLI, or set GROK_BIN to the absolute path of grok.exe.",
        2,
      ),
      2,
    );
  }
  const binForCmd = agentBinForPaneShell(bin);
  const cwdForCmd = cwd ? paneCwdArgument(cwd) : cwd;
  const grokAuthPath = agentDone && kind === "grok" ? resolveAndValidateGrokAuth(realGrokHome()) : null;
  if (kind === "grok" && opts.grok_harness !== "grok-machine") {
    if (model) await assertGrokModelAvailable(bin, cwd ?? process.cwd(), model);
  }
  const cursorFast = kind === "cursor" && opts.cursor_fast === true;
  if (kind === "cursor" && model && opts.cursor_harness !== "cursor-machine") {
    await assertCursorModelAvailable(bin, cwd ?? process.cwd(), model, effort, cursorFast);
  }

  return () => {
    let initialNative: Omit<AgentResumeNative, "schema" | "launch_id"> | null = null;
    let initialLaunch: AgentMetadata | null = null, initialProof: AgentResumeNative | null = null;
    let initialAdmission: { name: string } | null = null;
    let held: NativeSessionReceipt | null = null;
    const admitCreated = (receipt: NativeSessionReceipt) => {
      try {
        initialAdmission = { name: receipt.session_id };
        agentSendHeld.add(receipt.session_id);
        // The old launch may have entered hibernation after the public precheck.
        assertNoDormantSession(receipt.session_id);
      } catch (error) {
        try { tmux("kill-session", "-t", receipt.session_id); } catch { /* Preserve old launch state and the original error. */ }
        throw error;
      }
    };
    const unreadableBirths = (births: ProcessStart[]) =>
      `AGENT_RESUME_UNCONFIRMED: Could not get the identity of the created native. native_reason=creation_process_start_unreadable(${births.find(birth => !birth.start)?.detail})`;
    const create = (): [string, string] | Promise<[string, string]> => {
      // The name can have been taken or gone dormant while the vendor check was awaited.
      assertNoDormantSession(opts.session_name);
      if (launchOperationId !== null && sessionExists(opts.session_name as string)) {
        requireMatchingClaudeLaunch(opts.session_name as string, launchOperationId, launchRequestDigest as string);
        return existingAgentLaunchResult("claude", opts.session_name as string, model, effort);
      }
      let sid: string;
      let hint: string;
      // Windows launches use native PowerShell input; never type an owned CLI
      // command through MSYS interactive select/console-master input handling.
      const paneShell = isWin ? "pwsh" : "bash";
      try {
        // env_vars values go only by the launch line's 0600 file: session -e would put them in the multiplexer's argv,
        // which any process can list (psmux server on Windows, fox 2026-11-11).
        [sid, hint] = openSession(opts.session_name ?? null, paneShell, []);
      } catch (error) {
        if (launchOperationId !== null && sessionExists(opts.session_name as string)) {
          requireMatchingClaudeLaunch(opts.session_name as string, launchOperationId, launchRequestDigest as string);
          return existingAgentLaunchResult("claude", opts.session_name as string, model, effort);
        }
        throw error;
      }
      let launchNote = "";
      let launchStage: VendorLauncherStage = "metadata_prepare";
      // The births of a held receipt are read before anything is typed or recorded.
      const launchCreated = (births?: ProcessStart[]): [string, string] => {
      try {
        if (held && births) {
          const [server, pane] = births.map(birth => birth.start);
          if (!server || !pane) throw new NativeIdentityError(unreadableBirths(births), "identity_unknown");
          verifyCreatedNative(unbornNative(held));
          initialNative = { ...held, server_started_identity: server, pane_started_identity: pane };
          held = null;
        }
        const lineageContext = createAgentLineageContext(kind, sid, lineageSeed);
        if (hasExecutionCreationScope()) beforeExecutionEffect(sid);
        const meta = withExecutionPreparation(sid, () => {
          const meta = agentDone
            ? kind === "claude"
              ? createClaudeAgentMetadata(
                  sid,
                  cwd,
                  opts.prompt ? "pending" : "none",
                  launchOperationId,
                  launchRequestDigest,
                  lineageContext,
                  model,
                  effort,
                  claudeRoot?.root,
                  opts.settings_env ?? null,
                )
              : kind === "codex"
              ? createCodexAgentMetadata(sid, cwd, opts.prompt ? "pending" : "none", { model, effort }, writeScope, lineageContext)
              : kind === "opencode"
                ? createOpenCodeAgentMetadata(sid, cwd ?? process.cwd(), opts.prompt ? "pending" : "none", writeScope, lineageContext)
              : kind === "antigravity"
                ? createAntigravityAgentMetadata(sid, cwd ?? process.cwd(), opts.prompt ? "pending" : "none", writeScope, lineageContext)
              : kind === "cursor"
                ? createCursorAgentMetadata(sid, cwd, opts.prompt ? "pending" : "none", writeScope, lineageContext)
                : createGrokAgentMetadata(kind, sid, cwd, opts.prompt ? "pending" : "none", grokAuthPath, writeScope, lineageContext)
            : null;
          if (meta) {
            // Metadata constructors publish their internally generated launch ID.
            // Stamp its exact native creator before binding and any later input.
            if (hasExecutionCreationScope()) meta.execution_native = executionCreatedNativeBinding(sid);
            meta.agent_executable = bin;
            // Caller name precedence: a server the seat's own config defines stays its own unless the entry says replace.
            let callerMcp = opts.mcp_config ?? null;
            if (callerMcp !== null) {
              const applied = applyCallerPrecedence(callerMcp, ownMcpNames(meta, claudeEnv), ownHttpOnlyNames(meta));
              callerMcp = applied.config;
              meta.caller_mcp = applied.precedence;
            }
            if (meta.kind === "claude") writeClaudeCallerFiles(meta, opts.append_system_prompt ?? null, callerMcp);
            if (meta.kind === "codex") {
              const seatEnv = new Map(agentEnvEntries(meta, sid, envVars));
              assertCodexStdioEnv(callerMcp, name => seatEnv.get(name));
              writeCodexCallerFiles(meta, opts.append_system_prompt ?? null, callerMcp);
            }
            if (meta.kind === "grok" || meta.kind === "cursor" || meta.kind === "antigravity") {
              // The seat's own environment: what ${NAME} in a header resolves to (and what a harness reads at run time).
              const seatEnv = new Map(agentEnvEntries(meta, sid, envVars));
              const write = meta.kind === "grok" ? writeGrokCallerFiles : meta.kind === "cursor" ? writeCursorCallerFiles : writeAntigravityCallerFiles;
              write(meta, opts.append_system_prompt ?? null, callerMcp, name => seatEnv.get(name));
            }
            if (meta.kind === "opencode") {
              if (allowedProviders) meta.opencode_providers = allowedProviders;
              meta.opencode_env_vars = envVars;
              const seatEnv = new Map(agentEnvEntries(meta, sid, envVars));
              writeOpenCodeCallerFiles(meta, opts.append_system_prompt ?? null, callerMcp, name => seatEnv.get(name));
            }
            if (opts.fork_of) meta.fork_of = opts.fork_of;
            if (opts.seat_role === "resident" && lineageContext.parentSessionId === "host-root" && lineageContext.delegationDepth === 1) {
              meta.seat_role = "resident";
            }
            if (opts.claude_harness === "claude-machine" && meta.kind === "claude") meta.claude_harness = "claude-machine";
            if (opts.codex_harness === "codex-machine" && meta.kind === "codex") meta.codex_harness = "codex-machine";
            if (opts.cursor_harness === "cursor-machine" && meta.kind === "cursor") meta.cursor_harness = "cursor-machine";
            if (opts.grok_harness === "grok-machine" && meta.kind === "grok") {
              meta.grok_harness = "grok-machine";
              // grok agent stdio assigns its own sessionId in session/new (unlike TUI --session-id).
              meta.vendor_session_id = null;
            }
            if (opts.antigravity_harness === "antigravity-machine" && meta.kind === "antigravity") {
              meta.antigravity_harness = "antigravity-machine";
            }
            if (opts.auto_approve === true && isAcpMachineSeat(meta)) meta.auto_approve = true;
            if (isWin) meta.windows_launch_exit_tracked = true;
            if (kind === "claude" || kind === "codex" || isAcpMachineSeat(meta)) meta.cwd = kind === "claude" ? fs.realpathSync(cwd ?? process.cwd()) : path.resolve(cwd ?? process.cwd());
            // 席は通常の速度で始まる（Claude Code・Codexは起動の引数で明示する）。fast版のmodel IDで起こした時だけtrue。
            meta.fast = opts.fast_state === true;
            meta.model = opts.base_model !== undefined ? opts.base_model : model;
            initializeAgentActivity(meta);
            // The new physical shell is already pinned by its actual create receipt.
            // Validate it before publishing metadata, then bind this internally
            // generated managed launch. Model arguments cannot select this ID.
            writeAgentMetadata(meta);
            if (initialNative) {
              const proof: AgentResumeNative = { schema: "aiterm.agent-resume-native.v1", launch_id: meta.launch_id, ...initialNative };
              writeAgentResumeNative(meta, proof);
              initialLaunch = meta; initialProof = proof;
            }
            const resumeRoot = kind === "claude" ? meta.claude_home!
              : kind === "cursor" ? meta.cursor_home!
              : kind === "grok" ? meta.grok_home!
              : kind === "antigravity" ? meta.antigravity_home!
              : kind === "opencode" ? openCodeDataDir(claudeEnv)
              : meta.codex_home!;
            try { captureAgentResumeTemplate(meta, effort, envVars, resumeRoot, claudeEnv, opts.settings_env ?? null, callerMcp); }
            catch { process.stderr.write("aiterm: resume_template_unconfirmed\n"); }
            agentMetadataNegativeCache.delete(sid);
          }
          return meta;
        });
        if (meta && hasExecutionCreationScope()) bindExecutionCreatedLaunch({ session_id: sid, launch_id: meta.launch_id });
        launchNote = buildAgentLaunchNote(kind, model, effort, meta);
        launchStage = "launch_argv";
        let full: string;
        if (paneShell === "pwsh") {
          const prompt = opts.prompt ?? null;
          const launchDriver = machineSeatDriver(meta);
          const argv = meta && launchDriver ? launchDriver.launchArgv(bin, model, effort, prompt, meta)
            : kind === "claude" ? claudeAgentArgv(bin, model, effort, prompt, meta)
            : kind === "codex" ? codexAgentArgv(bin, model, effort, prompt, meta)
            : kind === "cursor" ? cursorAgentArgv(bin, model, effort, prompt, meta, cursorFast)
            : kind === "antigravity" ? antigravityAgentArgv(bin, model, prompt, meta)
            : grokAgentArgv(kind as "grok", bin, model, effort, prompt, meta);
          full = windowsAgentLaunchLine(cwd, [
            ...claudeRootEntries, ...(meta?.kind === "grok" ? grokEnvEntries(meta) : []), ...agentEnvEntries(meta, sid, envVars), ...seatForwardEntries(envVars),
          ],
            (cli => meta?.fork_of ? windowsWriteBanArgv(meta.fork_of.write_ban, cli) : cli)(windowsAgentArgv(argv, () => resolveWinPaneShell("bash"))),
            meta?.windows_launch_exit_tracked ? { file: agentMetadataPath(sid, meta.launch_id) + ".launch-exited", launch_id: meta.launch_id } : undefined);
          if (meta) full = windowsLaunchTyped(sid, meta.launch_id, full);
        } else {
          const cmd = (meta?.fork_of ? writeBanPrefix(meta.fork_of.write_ban).map(shq).join(" ") + " " : "")
            + buildAgentCmd(kind, binForCmd, model, effort, opts.prompt ?? null, meta, cursorFast);
          const envPrefix = (!claudeRoot ? "" : claudeRoot.selector === null ? "unset CLAUDE_CONFIG_DIR && "
            : `CLAUDE_CONFIG_DIR=${shq(claudeRoot.selector)} `) + launchEnvSource(sid, [...agentEnvEntries(null, sid, envVars), ...seatForwardEntries(envVars)]) + agentEnvPrefix(meta, sid);
          const command = cwdForCmd ? `cd ${shq(cwdForCmd)} && ${envPrefix}${cmd}` : `${envPrefix}${cmd}`;
          // このpaneのbashはAitermが自分で選んだ。sub-agent instructionのLFを含む起動commandは、
          // 利用者のshell送信と同じknown-shell適合で1物理行にしてから打つ（sanitizeはしない）。
          // 対話shellの行編集が、埋め込みLFごとに1行ずつ受け付けて継続promptで繋ぐ形に依存しない。
          // agent TUIへの本文（bracketedPaste）は文字どおりのまま。argv・lineage・metadata・native
          // admission・receiptの契約は変えない。
          full = command;
        }
        if (meta) agentLaunchLines.set(sid, atomicShellMultiline(full, paneShell));
        launchStage = "pane_send";
        // force:true はagent sessionへの手動介入を表す。起動コマンド自体はAitermが組み立てて、sanitizeせずに送る。
        send(sid, full, {
          enter: true,
          mark: false,
          force: true,
          rtk: false,
          raw: true,
          launchShell: paneShell,
          unsubmittedLaunchLine: !opts.prompt,
          preserveAgentOperation: meta?.kind === "claude",
          ...(meta && opts.prompt ? { beforePtyWrite: () => recordAgentInput(meta) } : {}),
        });
      } catch (e) {
        if (!(e instanceof ExecutionError)) {
          process.stderr.write(formatVendorLauncherDiagnostic(kind, launchStage, e));
        }
        // Refused by the native identity check before any input: the vendor launcher never ran.
        const preInput = e instanceof AgentResumeError ? e.resumeFailure.input === "not_sent"
          : e instanceof NativeIdentityError && !nativeInputIssued();
        const failure = e instanceof ExecutionError || e instanceof AitermError && preInput ? e
          : telemetryOwnedFailure(vendorLauncherFailureCode(launchStage), e);
        if (failure instanceof TelemetryOwnedError) failure.vendorLauncher = vendorLauncherDetail(
          opts.claude_harness === "claude-machine" ? "claude-machine" : opts.codex_harness === "codex-machine" ? "codex-machine" : agentHarness(kind), launchStage, e);
        // 起動コマンドを投入できなかった session は空のまま残る＝残骸を作らない。片付けてから元エラーを伝える。
        // Nothing was submitted: close the created native by its creation token, so a failing identity read cannot block it.
        const rollback = preInput ? createdNativeRollback() : null;
        let absent = false;
        try {
          if (rollback) {
            rollback();
            absent = nativeSessionProvenAbsent(sid);
            // Still listed or unlisted: keep the metadata, the terminal may be running.
            if (absent) removeSessionState(sid);
          } else {
            closeSessionInternal(sid, false);
            absent = preInput && nativeSessionProvenAbsent(sid);
          }
        } catch {
          /* 片付け失敗より元エラーの伝達を優先 */
        }
        // R18: only a complete listing without this name turns the failure into "not started".
        if (absent && failure instanceof AitermError) failure.nativeSessionAbsent = sid;
        throw failure;
      }
      const launched = tryLoadAgentMetadata(sid);
      if (launched) requestAgentIdleClock(sid, launched.launch_id);
      const driveHint =
        agentDone
          ? (launched && isClaudeMachine(launched) ? "A machine-interface (claude -p stream-json) seat. Output is data; read it with stream_read(" + sid + ") and answer with stream_send (there is no screen)."
            : launched && isCodexMachine(launched) ? codexMachineLaunchHint(sid, launched)
            : launched && isAcpMachineSeat(launched) ? `A machine-interface (ACP v1: ${agentHarness(launched)}) seat. Output is data; read it with stream_read(${sid}) and answer with stream_send (there is no screen).`
            : `The TUI takes a few seconds to draw. Wait a moment, read the screen with pty_read(${sid}, screen:true), and `) +
            `send turns with pty_send(${sid}, "...") (dispatched non-blocking automatically; ${autoDeliveryParent() ? `the reply body is automatically delivered to the ${autoDeliveryParent()} parent` : "completion notice via aiterm-wait"}). Interrupt with pty_key(${sid}, "C-c"). ` +
            `If Stop does not arrive, release it with pty_close(${sid}). `
          : `The TUI takes a few seconds to draw. Wait a moment, read the screen with pty_read(${sid}, screen:true), ` +
            `then type with pty_send(${sid}, "...") and operate with pty_key(${sid}, "Enter"/"Up"/"C-c" etc.) (interactive).`;
      return [
        sid,
        `Started ${label} in session ${sid}. ${launchNote}${agentDone ? " agent_done waiting is enabled." : ""}` +
          `${agentDone ? " It shares the normal project/user environment and adds only aiterm-owned completion correlation and sub-agent lineage." : ""}\n${hint}\n` +
          driveHint +
          `Use screen:true, because an incremental pty_read right after launch can be empty or half-drawn.`,
      ];
      };
      if (!held) return launchCreated();
      const receipt: NativeSessionReceipt = held;
      return readProcessStartsAsync([receipt.server_pid, receipt.pane_pid], process.platform).then(launchCreated);
    };
    if (hasExecutionCreationScope() || !agentDone || (!["claude", "codex", "opencode"].includes(kind) && opts.cursor_harness !== "cursor-machine" && opts.grok_harness !== "grok-machine" && opts.antigravity_harness !== "antigravity-machine")) return create();
    const failed = (error: unknown) => freshLaunchFailure(error, opts.claude_harness === "claude-machine" ? "claude-machine" : opts.codex_harness === "codex-machine" ? "codex-machine" : agentHarness(kind));
    const release = () => { if (initialAdmission) agentSendHeld.delete(initialAdmission.name); };
    try {
      const result = withNativeSessionCreation(opts.session_name ?? null, receipt => {
        if (asyncBirths && process.platform === "darwin") {
          held = receipt;
          admitCreated(receipt);
          return;
        }
        const births = readProcessStarts([receipt.server_pid, receipt.pane_pid], process.platform);
        const [server, pane] = births.map(birth => birth.start);
        if (!server || !pane) throw new AitermError(unreadableBirths(births), 2);
        initialNative = { ...receipt, server_started_identity: server, pane_started_identity: pane };
        admitCreated(receipt);
      }, () => {
        if (held) return verifyCreatedNative(unbornNative(held));
        if (!initialNative) throw new AitermError("AGENT_RESUME_UNCONFIRMED: Could not confirm the result of native creation.", 2);
        if (initialLaunch && initialProof) verifyAgentResumeNative(initialLaunch, initialProof);
        else verifyCreatedNative(initialNative);
      }, create);
      // The send admission stays held until the awaited launch settles.
      if (result instanceof Promise) return result.catch((error: unknown) => { throw failed(error); }).finally(release);
      release();
      return result;
    } catch (error) {
      release();
      throw failed(error);
    }
  };
}


/** remote-terminal.md R18: a fresh launch never answers the resume code. A setup failure whose session name a
 * complete listing proved absent, with no dormant record under it, left no seat. */
function freshLaunchFailure(error: unknown, harness: string): unknown {
  if (!(error instanceof AitermError)) return error;
  const resume = "AGENT_RESUME_UNCONFIRMED: ";
  const cause = error.message.startsWith(resume) ? error.message.slice(resume.length) : error.message;
  let absent = error.nativeSessionAbsent !== undefined;
  if (absent) try { assertNoDormantSession(error.nativeSessionAbsent); } catch { absent = false; }
  if (absent) {
    error.message = `AGENT_LAUNCH_NOT_STARTED: Could not create a new terminal. No seat was created. ${cause}`;
    error.launchNotStarted = { harness };
  } else if (cause !== error.message) error.message = `AGENT_LAUNCH_UNCONFIRMED: Could not confirm the result of the new launch. ${cause}`;
  return error;
}

export class AgentLaunchPromptError extends AitermError {
  constructor(message: string, code: number, readonly session_id: string,
    readonly initial_prompt: InitialPromptDelivery, readonly event_cursor: number | null,
    readonly startup: AgentStartupResult = { status: "blocked", reason: initial_prompt.reason }) {
    super(message, code);
  }
}

/** Whitespace-free head of a fork's first input; binds a forked Codex rollout, which has no launch marker (ADR 0140). */
export function forkInputKey(text: string | null | undefined): string {
  return (text ?? "").replace(/\s+/gu, "").slice(0, 2000);
}

/**
 * Source of a fork (ADR 0140): the main seat's saved conversation, cwd and (Claude) configuration root, plus the
 * project write-ban proven on this machine. Refusals name what they protect: a fork must never start able to write
 * the project, and never on another account or conversation.
 */
export function resolveForkSource(kind: AgentKind, from: { session_id: string; fork_id?: string }, opts: {
  write_scope?: string; prompt?: string | null; cwd?: string | null; session_name?: string | null; require_existing_resume?: boolean;
  throughline_source_session?: string | null; launch_operation_id?: string | null; configuration_root?: string | null;
}, probe: (folder: string) => WriteBan = probeWriteBan): { fork_of: AgentForkOf; cwd: string; root?: ClaudeConfigRoot } {
  if (kind !== "claude" && kind !== "codex") throw new AitermError("FORK_UNSUPPORTED: fork_from is available for claude-code and codex-cli (ADR 0140)", 2);
  if (!opts.prompt?.trim()) throw new AitermError("FORK_INVALID: fork_from requires a prompt (the fork's first input)", 2);
  if (opts.write_scope !== undefined || opts.require_existing_resume || opts.throughline_source_session != null || opts.launch_operation_id != null
    || opts.configuration_root != null)
    throw new AitermError("FORK_INVALID: fork_from cannot be combined with write_scope, require_existing_resume, throughline_source_session, launch_operation_id or configuration_root", 2);
  if (opts.session_name && tryLoadAgentMetadata(opts.session_name)) throw new AitermError(`FORK_INVALID: session_name ${opts.session_name} already names a seat`, 2);
  assertSessionName(from.session_id);
  const unavailable = (why: string) => new AitermError(`FORK_SOURCE_UNAVAILABLE: ${from.session_id}: ${why}`, 2);
  const live = tryLoadAgentMetadata(from.session_id);
  // A closed main is read from the copy its close left; it is not woken (ADR 0140).
  const main = live ?? readForkSource(from.session_id);
  if (!main || main.kind !== kind || !main.cwd) throw unavailable("no managed seat of this harness and no saved conversation from its close");
  // Codex binds its conversation lazily and may switch it (/new): read the current one without writing the main's record.
  let rollout: string | null = null;
  if (live) try { rollout = live.kind === "codex" ? codexRootTranscript(live) : null; } catch { rollout = null; }
  else rollout = (main as ForkSource).rollout ?? null;
  const mainVendorId = !live ? main.vendor_session_id : live.kind === "codex" ? (rollout ? codexRolloutSessionId(live, rollout) : null) : live.vendor_session_id;
  if (!mainVendorId || (main.kind === "claude" ? !main.claude_home
      || !fs.existsSync(path.join(main.claude_home, "projects", claudeProjectSlug(main.cwd), `${mainVendorId}.jsonl`)) : !rollout || !fs.existsSync(rollout)))
    throw unavailable(live ? "the saved conversation file does not exist yet" : "the closed seat's saved conversation file no longer exists");
  if (opts.cwd != null && (!fs.existsSync(opts.cwd) || fs.realpathSync(opts.cwd) !== fs.realpathSync(main.cwd)))
    throw new AitermError("FORK_INVALID: a fork runs in its main seat's cwd; omit cwd", 2);
  // The main's cwd is the project folder the Owner forbade writing (ADR 0140).
  const write_ban = probe(main.cwd);
  let root: ClaudeConfigRoot | undefined;
  if (main.kind === "claude") {
    try { root = resolveClaudeConfigurationRoot(main.claude_home!); }
    catch { throw unavailable("its configuration root is not an accepted root here"); }
  }
  const first_input = kind === "codex" ? forkInputKey(opts.prompt) : undefined;
  return { fork_of: { session_id: from.session_id, vendor_session_id: mainVendorId, ...(from.fork_id ? { fork_id: from.fork_id } : {}),
    write_ban, ...(first_input ? { first_input } : {}) }, cwd: main.cwd, ...(root ? { root } : {}) };
}

/** Names the seat's own harness config defines (launch-identity-input.md "Caller name precedence"). Cursor runs a caller
 * server as plugin-aiterm-caller-<name> beside its own, so nothing collides there. */
function ownMcpNames(meta: AgentMetadata, claudeEnv: NodeJS.ProcessEnv): Set<string> {
  const cwd = meta.cwd ?? process.cwd();
  if (meta.kind === "claude") return claudeOwnMcpNames(claudeEnv, cwd);
  if (meta.kind === "codex") return new Set(tomlMcpServerNames(path.join(meta.codex_home ?? realCodexHome(), "config.toml")));
  if (meta.kind === "grok") return new Set(tomlMcpServerNames(grokUserConfigPath(meta.grok_home ?? realGrokHome())));
  if (meta.kind === "antigravity") return new Set([
    ...jsonMcpServerNames(path.join(process.env.HOME ?? os.homedir(), ".gemini", "config", "mcp_config.json")),
    ...jsonMcpServerNames(path.join(cwd, ".agents", "mcp_config.json")),
  ]);
  return new Set();
}

/** Own servers a stdio caller entry cannot replace: Codex merges `-c` into the user's table and refuses `command` + `url`. */
function ownHttpOnlyNames(meta: AgentMetadata): Set<string> | undefined {
  return meta.kind === "codex" ? new Set([...codexUserServers(meta.codex_home ?? realCodexHome())].flatMap(([name, transport]) => transport === "http" ? [name] : [])) : undefined;
}

/** Caller launch fields refused from the arguments alone, before any session or file exists (phase "input"). */
function refuseCallerInput(kind: AgentKind, opts: { append_system_prompt?: string | null; mcp_config?: Record<string, unknown> | null;
  prompt?: string | null; throughline_source_session?: string | null; env_vars?: string[]; settings_env?: Record<string, string> | null;
  write_scope?: string;
  auto_approve?: boolean;
  claude_harness?: "claude-code" | "claude-machine" | null; codex_harness?: "codex-cli" | "codex-machine" | null; cursor_harness?: "cursor-cli" | "cursor-machine" | null; grok_harness?: "grok-cli" | "grok-machine" | null; antigravity_harness?: "antigravity-cli" | "antigravity-machine" | null; allowed_providers?: string[] | null }): void {
  const harness = opts.claude_harness === "claude-machine" ? "claude-machine" as const
    : opts.codex_harness === "codex-machine" ? "codex-machine" as const
    : opts.cursor_harness === "cursor-machine" ? "cursor-machine" as const
    : opts.grok_harness === "grok-machine" ? "grok-machine" as const
    : opts.antigravity_harness === "antigravity-machine" ? "antigravity-machine" as const
    : agentHarness(kind);
  if (opts.claude_harness != null && kind !== "claude") throw launchInputRefusal(harness, "The claude-machine harness is for Claude Code only");
  if (opts.codex_harness != null && kind !== "codex") throw launchInputRefusal(harness, "The codex-machine harness is for Codex only");
  if (opts.cursor_harness != null && kind !== "cursor") throw launchInputRefusal(harness, "The cursor-machine harness is for Cursor only");
  if (opts.grok_harness != null && kind !== "grok") throw launchInputRefusal(harness, "The grok-machine harness is for Grok only");
  if (opts.antigravity_harness != null && kind !== "antigravity") throw launchInputRefusal(harness, "The antigravity-machine harness is for Antigravity only");
  if (opts.auto_approve !== undefined && !["antigravity-machine", "cursor-machine", "grok-machine", "opencode-machine"].includes(harness))
    throw launchInputRefusal(harness, "auto_approve can only be used with the antigravity-machine, cursor-machine, grok-machine and opencode-machine harnesses.");
  if (opts.allowed_providers != null) {
    if (kind !== "opencode") throw launchInputRefusal(harness, "allowed_providers can only be used with the opencode-machine harness. Remove it");
    try { checkOpenCodeProviders(opts.allowed_providers); } catch (e) { throw e instanceof AitermError ? launchInputRefusal(harness, e.message) : e; }
  }
  if (opts.auto_approve === true && opts.write_scope === "read-only")
    throw launchInputRefusal(harness, "auto_approve:true cannot be specified for a read-only seat.");
  if (opts.grok_harness === "grok-machine" && opts.write_scope !== undefined) {
    throw launchInputRefusal("grok-machine", GROK_MACHINE_WRITE_SCOPE_UNSUPPORTED);
  }
  if (opts.settings_env != null) {
    if (kind !== "claude") throw launchInputRefusal(harness, "settings_env can only be used with the Claude (claude-code, claude-machine) harnesses. Remove it");
    try { checkSettingsEnv(opts.settings_env); } catch (e) { throw e instanceof AitermError ? launchInputRefusal(harness, e.message) : e; }
  }
  const namedValue = (name: string) => opts.env_vars?.includes(name) ? launchEnvValue(name) : undefined;
  if (kind === "codex") return refuseCodexCallerInput(opts.append_system_prompt, opts.mcp_config, namedValue);
  if (kind === "claude" && opts.mcp_config != null) {
    try { applyCallerPrecedence(opts.mcp_config, new Set()); }
    catch (e) { throw e instanceof AitermError ? launchInputRefusal(harness, e.message) : e; }
  }
  if (kind !== "grok" && kind !== "cursor" && kind !== "antigravity" && kind !== "opencode") return;
  try {
    const servers = (kind === "grok" ? checkGrokCallerInput : kind === "cursor" ? checkCursorCallerInput
      : kind === "opencode" ? checkOpenCodeCallerInput : checkAntigravityCallerInput)(opts.append_system_prompt, opts.mcp_config);
    assertCallerEnv(kind.toUpperCase() as "GROK" | "CURSOR" | "ANTIGRAVITY" | "OPENCODE", servers, namedValue, true);
  } catch (e) { throw e instanceof AitermError ? launchInputRefusal(harness, e.message) : e; }
}

export async function openAgentWithInitialPrompt(
  kind: AgentKind,
  opts: {
    session_name?: string | null;
    require_existing_resume?: boolean;
    model?: string | null;
    reasoning_effort?: string | null;
    cwd?: string | null;
    prompt?: string | null;
    images?: readonly string[];
    ready_timeout?: number | null;
    launch_operation_id?: string | null;
    write_scope?: string;
    auto_approve?: boolean;
    throughline_source_session?: string | null;
    throughline_supplement_file?: string | null;
    env_vars?: string[];
    trust_project?: boolean;
    before_send?: import("./agent-shared.js").BeforeAgentSend;
    fast?: boolean | null;
    configuration_root?: string | null;
    append_system_prompt?: string | null;
    mcp_config?: Record<string, unknown> | null;
    settings_env?: Record<string, string> | null;
    claude_harness?: "claude-code" | "claude-machine" | null;
    codex_harness?: "codex-cli" | "codex-machine" | null;
    cursor_harness?: "cursor-cli" | "cursor-machine" | null;
    grok_harness?: "grok-cli" | "grok-machine" | null;
    antigravity_harness?: "antigravity-cli" | "antigravity-machine" | null;
    allowed_providers?: string[] | null;
    seat_role?: AgentSeatRole;
    fork_from?: { session_id: string; fork_id?: string } | null;
  } = {},
): Promise<[string, string, number | null, boolean | null, InitialPromptDelivery, AgentStartupResult, AgentFastLaunchResult]> {
  // Caller launch fields: refused from the arguments alone, before any session or file exists (phase "input").
  refuseCallerInput(kind, opts);
  const fork = opts.fork_from ? resolveForkSource(kind, opts.fork_from, opts) : null;
  if (opts.configuration_root != null && kind !== "claude")
    throw new AitermError("AGENT_CONFIGURATION_ROOT_REJECTED: configuration_root can only be used with the claude-code harness.", 2);
  const claudeRoot = fork ? fork.root : opts.configuration_root == null ? undefined : resolveClaudeConfigurationRoot(opts.configuration_root);
  if (opts.session_name) await withExecutionNativeAdmission(opts.session_name, () => assertExecutionContext(opts.session_name));
  else assertExecutionContext(opts.session_name);
  if (opts.require_existing_resume && (!opts.session_name || opts.prompt != null || (opts.images?.length ?? 0) > 0 || opts.throughline_source_session != null
    || opts.throughline_supplement_file != null))
    throw new AitermError("require_existing_resume requires session_name and no prompt or Throughline fork", 2);
  const validatedImages = validateAttachedImages(opts.images);
  const mission = normalizeImagePrompt(opts.prompt, validatedImages.length > 0);
  const sourceSessionId = opts.throughline_source_session ?? null;
  const supplementFile = opts.throughline_supplement_file ?? null;
  if (sourceSessionId !== null && !sourceSessionId.length) {
    throw new AitermError("throughline_source_session is an empty string", 2);
  }
  if (supplementFile !== null && !supplementFile.length) {
    throw new AitermError("throughline_supplement_file is an empty string", 2);
  }
  if (supplementFile !== null && sourceSessionId === null) {
    throw new AitermError("throughline_source_session is required when throughline_supplement_file is specified", 2);
  }
  if (sourceSessionId !== null && (mission === null || !mission.trim())) {
    throw new AitermError("prompt must contain the mission when throughline_source_session is specified", 2);
  }
  if (sourceSessionId !== null && opts.launch_operation_id != null) {
    throw new AitermError("throughline_source_session cannot be used with launch_operation_id", 2);
  }
  const prompt = sourceSessionId === null
    ? mission
    : portableForkPrompt(sourceSessionId, mission as string, supplementFile);
  if (opts.launch_operation_id != null && prompt !== null) {
    throw new AitermError("launch_operation_id can only be specified for a Claude correlated launch without a prompt", 2);
  }
  if (opts.session_name) {
    assertSessionName(opts.session_name);
    const name = opts.session_name, saved = opts.require_existing_resume ? null : tryLoadAgentMetadata(name);
    // A power cut emptied the lifecycle of a seat with no native: a plain launch resumes its conversation too, never drops it.
    const emptied = !!saved && agentLifecycleEmptied(saved) && nativeKnownAbsent(name);
    if (opts.require_existing_resume || (saved && (emptied || readAgentLifecycle(saved) || agentDormantState(saved)))) {
      const resumedSeat = await withAgentSendLock(name, async (): Promise<Awaited<ReturnType<typeof openAgentWithInitialPrompt>> | null> => {
        let previous: AgentMetadata, recipe: AgentResumeRecipe, preparedLifecycle: AgentLifecycle | null = null;
        try {
          previous = loadAgentMetadata(name);
          settleInterruptedResume(previous, await readPinnedResumeBirth(previous));
          let lifecycle = readAgentLifecycle(previous);
          if (opts.require_existing_resume && !lifecycle && kind === previous.kind && !readAgentResumeAttempt(previous)
            && !failedCodexResumeRecipe(previous)) lifecycle = preparedLifecycle = prepareWorkingAgentResume(previous);
          if (emptied && !lifecycle && !readAgentResumeAttempt(previous)) {
            try { lifecycle = preparedLifecycle = prepareWorkingAgentResume(previous); }
            catch (error) { if (error instanceof ExecutionError) throw error; return null; } // cannot be adopted: an ordinary fresh launch
          }
          // preparing may fill in a Codex seat's model; it rechecks the stored metadata itself
          if ((saved && !preparedLifecycle && !isDeepStrictEqual(previous, saved)) || (lifecycle?.state !== "hibernated" && !failedCodexResumeRecipe(previous)) || readAgentResumeAttempt(previous))
            throw new AitermError("AGENT_RESUME_UNCONFIRMED: Could not confirm the resume generation of the saved conversation seat.", 2);
          recipe = lifecycle ? confirmedAgentResumeRecipe(previous, lifecycle) : failedCodexResumeRecipe(previous)!;
        } catch (error) {
          if (opts.require_existing_resume) throw new AgentResumeUnavailableError(name);
          throw error;
        }
        // opencode-machine: giving allowed_providers replaces providers, model, effort and env_vars as one set.
        let replacement: AcpResumeOverrides["replacement"];
        const saved_recipe = recipe;
        if (previous.kind === "opencode" && kind === "opencode" && opts.allowed_providers != null) {
          const model = opts.model?.trim();
          if (!model || !/^[^/\s]+\/\S+$/.test(model)) throw new AitermError("Replacing allowed_providers requires model as <provider>/<model>", 2);
          const names = [...new Set(opts.env_vars ?? [])];
          const secrets = names.filter(isSecretEnvName).sort();
          replacement = { allowed_providers: checkOpenCodeProviders(opts.allowed_providers), model, reasoning_effort: opts.reasoning_effort ?? null,
            environment: Object.fromEntries(names.filter(key => !isSecretEnvName(key)).map(key => [key, launchEnvValue(key) ?? null])),
            ...(secrets.length ? { secret_environment: secrets } : {}) };
          recipe = { ...recipe, secret_environment: undefined, ...replacement };
        }
        const agyResume = opts.antigravity_harness === "antigravity-machine";
        const agyMcp = agyResume ? opts.mcp_config ?? undefined : undefined;
        const newHeaderSecrets = antigravityCallerSecretNames(agyMcp);
        const oldHeaderSecrets = agyMcp === undefined ? new Set<string>() : antigravityCallerSecretNames(recipe.caller_mcp_template);
        // The forwarded header names belong to the replacement config. Other saved credentials are
        // removed only if they belonged to that config and the caller explicitly drops their env names.
        const retiredHeaders = new Set([...oldHeaderSecrets].filter(key => !newHeaderSecrets.has(key)
          && (/^AITERM_MCP_HEADER_\d+$/.test(key) || (opts.env_vars !== undefined && !opts.env_vars.includes(key)))));
        const expectedEnv = [...Object.keys(recipe.environment), ...recipeSecretNames(recipe).filter(key => !retiredHeaders.has(key)),
          ...(opts.env_vars ?? []).filter(key => newHeaderSecrets.has(key))];
        if (kind !== previous.kind || sourceSessionId !== null
          || (recipe.harness === "antigravity-machine" && opts.antigravity_harness === "antigravity-cli")
          || (opts.allowed_providers != null && previous.kind !== "opencode")
          || (opts.model != null && opts.model.trim() !== recipe.model)
          || (opts.reasoning_effort != null && opts.reasoning_effort.trim() !== recipe.reasoning_effort)
          || (opts.fast != null && opts.fast !== recipe.fast)
          || (opts.cwd != null && !sameProjectFolder(opts.cwd, recipe.cwd))
          || (opts.write_scope !== undefined && opts.write_scope !== previous.write_scope)
          || (!replacement && opts.env_vars !== undefined && !isDeepStrictEqual(resumeEnvNames(kind, opts.env_vars), resumeEnvNames(kind, expectedEnv))))
          throw opts.require_existing_resume ? new AgentResumeUnavailableError(name) : new AitermError("AGENT_RESUME_CONFLICT: A hibernated seat of the same name resumes with its saved harness, settings, project, and explicit env. Make changes after resuming.", 2);
        if (opts.auto_approve === true && previous.write_scope === "read-only")
          throw launchInputRefusal(recipe.harness ?? agentHarness(previous), "auto_approve:true cannot be specified for a read-only seat.");
        // A Claude root can change when it holds this conversation's transcript.
        const rootChange = claudeRoot && (claudeRoot.root !== recipe.configuration_root
          || (recipe.environment.CLAUDE_CONFIG_DIR ?? null) !== claudeRoot.selector) ? claudeRoot : undefined;
        if (rootChange && !fs.existsSync(path.join(rootChange.root, "projects", claudeProjectSlug(recipe.cwd), `${recipe.vendor_session_id}.jsonl`)))
          throw opts.require_existing_resume ? new AgentResumeUnavailableError(name) : new AitermError("AGENT_RESUME_CONFLICT: The specified configuration_root has no record of this conversation.", 2);
        if (opts.launch_operation_id != null) requireMatchingClaudeLaunch(name, validateOperationId(opts.launch_operation_id),
          claudeLaunchRequestDigest({ sessionName: name, model: opts.model ?? null, effort: opts.reasoning_effort ?? null,
            cwd: opts.cwd ?? null, agentDone: true }));
        // E8: every secret name takes this launch's value (private line, then env). The Claude login keeps 4b: named or
        // env_vars omitted -> this launch's value, else unset (root login); every other name without a value refuses.
        const isLogin = (key: string) => kind === "claude" && key === CLAUDE_LOGIN_ENV;
        const secretNames = [...new Set([...recipeSecretNames(recipe).filter(key => !retiredHeaders.has(key)),
          ...(opts.env_vars ?? []).filter(key => newHeaderSecrets.has(key)),
          ...(kind === "claude" && opts.env_vars?.includes(CLAUDE_LOGIN_ENV) ? [CLAUDE_LOGIN_ENV] : [])])];
        const secretValues = Object.fromEntries(secretNames.map(key => [key,
          isLogin(key) && opts.env_vars !== undefined && !opts.env_vars.includes(key) ? null : launchEnvValue(key) ?? null]));
        const missing = secretNames.filter(key => secretValues[key] === null && !isLogin(key));
        if (missing.length) throw new AgentResumeSecretsError("AGENT_RESUME_SECRET_MISSING", name, missing);
        // Claude and Codex resume with the saved server set; a name the caller also gives takes its new definition (a terminal
        // seat's forward port P may have changed). Names the seat does not have are not added and are listed as dropped
        // (launch-identity-input.md "Resume and caller servers").
        let resumedCallerMcp: CallerMcpPrecedence | undefined;
        if (opts.mcp_config != null && (kind === "claude" || kind === "codex")) {
          const file = kind === "claude" ? previous.claude_caller_mcp_file : previous.codex_caller_mcp_file;
          const saved = (file ? JSON.parse(fs.readFileSync(file, "utf8")).mcpServers : {}) as Record<string, unknown>;
          const merged = mergeResumeCallerServers(saved, (opts.mcp_config.mcpServers ?? {}) as Record<string, unknown>,
            previous.caller_mcp?.dropped ?? [], ownHttpOnlyNames(previous));
          if (file) (kind === "claude" ? writeClaudeCallerFiles : writeCodexCallerFiles)({ ...previous }, null, { ...opts.mcp_config, mcpServers: merged.servers });
          resumedCallerMcp = { dropped: merged.dropped, replaced: previous.caller_mcp?.replaced ?? [] };
        }
        // Ask OpenCode before anything changes, so a refused model, provider or key leaves the seat stopped with its old recipe.
        if (replacement) {
          try {
            await assertOpenCodeOffers(saved_recipe.executable, saved_recipe.cwd, replacement.allowed_providers!, opts.env_vars ?? [],
              replacement.model!, replacement.reasoning_effort);
          } catch (error) {
            // The probe writes the token before OpenCode's message, so the first match is its own.
            const reason = /reason=(?:provider_unavailable|sign_in_required) /.exec((error as Error).message)?.[0];
            if (!reason) throw error;
            throw new AgentResumeError("AGENT_RESUME_FAILED", `${reason}OpenCode did not open a session, so nothing was changed.`, name, previous.launch_id);
          }
        }
        if (preparedLifecycle) commitWorkingAgentResume(previous, preparedLifecycle);
        let resumed: AgentMetadata;
        try {
          resumed = await resumeAgentInLock(name, opts.ready_timeout ?? undefined, rootChange, secretValues, opts.claude_harness ?? opts.codex_harness ?? opts.cursor_harness ?? opts.grok_harness ?? opts.antigravity_harness ?? undefined,
            // mcp_config and retired_headers are empty except for antigravity-machine.
            { auto_approve: opts.auto_approve, mcp_config: agyMcp, retired_headers: retiredHeaders, caller_mcp: resumedCallerMcp, replacement }, opts.seat_role);
        } catch (error) {
          // Not a failure: the seat stays open and finishes the resume itself; the prompt is not sent (docs/architecture/claude-machine-stream.md).
          if (error instanceof AgentResumePendingError) return [name, `Resuming ${agentLabel(kind)} is on hold until Claude can read the organization settings (the seat stays open and it continues automatically). The body was not sent. Send it after the seat is waiting for input.\n${attachHint(name)}`,
            null, null, { status: "not_sent", reason: "resume_pending", turn_started: false },
            { status: "pending", reason: "policy_refusal_retrying" }, { fast: false, fast_error: null }];
          throw error;
        }
        return withAgentResumeTarget(resumed, async () => {
          const hint = `Resumed ${agentLabel(kind)} into the same saved conversation.\n${attachHint(name)}`;
          const fastState: AgentFastLaunchResult = { fast: resumed.fast === true, fast_error: recipe.fast && resumed.fast !== true
            ? { code: "FAST_MODE_UNCONFIRMED", message: "FAST_MODE_UNCONFIRMED: A turn was running at resume, so fast was not restored. Switch fast with agent_configure after the seat is waiting for input." } : null };
          // A resumed seat that is already working (Claude's SessionStart hook, Codex's native queue) is a resume that
          // worked: input stays unsent, the turn runs on, and startup says so (a469e).
          if (!prompt) return [name, hint, null, null,
            { status: "not_requested", reason: "not_requested", turn_started: false },
            { status: "ready", reason: (resumed.kind === "claude" || resumed.kind === "codex") && observeNativeSession(name, undefined, false, await readProcessTableAhead()).state === "busy" ? "turn_running" : "composer_ready" }, fastState];
          try {
            const initial = await sendInitialAgentPromptInLock(name, prompt, {
              ready_timeout: opts.ready_timeout ?? undefined, before_send: opts.before_send,
              images: validatedImages.length > 0 ? validatedImages : undefined,
            });
            return [name, `${hint}\n${initial.text}`, initial.event_cursor, initial.submit_residue, initial.initial_prompt,
              { status: "ready", reason: "composer_ready" }, fastState];
          } catch (error) {
            const current = loadAgentMetadata(name);
            throw new AgentLaunchPromptError(`session_id: ${name}\n復帰後の初回promptの受理を確認できません。本文を再送しないでください。\n${error instanceof Error ? error.message : String(error)}`,
              error instanceof AitermError ? error.code : 1, name,
              current.initial_prompt_delivery ?? { status: "not_sent", reason: "startup_failed", turn_started: false },
              current.initial_prompt_cursor ?? null, { status: "blocked", reason: "startup_failed" });
          }
        });
      }, AGENT_SEND_UNSENT, !opts.require_existing_resume && !emptied);
      if (resumedSeat) return resumedSeat;
    }
  }
  // ファスト（ADR 0114）。設定の誤りは席を作る前に断る。fastへ出来ない訳がアカウントの都合なら、通常で起こして返りへ訳を入れる。
  const requestedModel = opts.model == null ? null : opts.model.trim() || null;
  const fastPlan = await planLaunchFast(kind, {
    model: requestedModel, effort: opts.reasoning_effort ?? null, fast: opts.fast ?? null, cwd: opts.cwd ?? null,
  });
  const fastResult: AgentFastLaunchResult = { fast: fastPlan.state, fast_error: fastPlan.fast_error };
  const openOptions = {
    session_name: opts.session_name ?? null,
    // modelは呼び手の渡した形のまま渡す（空文字の断りはopenAgentがする）。Grokのfastだけ、fast版のIDへ替える。
    model: fastPlan.model !== requestedModel ? fastPlan.model : opts.model ?? null,
    reasoning_effort: opts.reasoning_effort ?? null,
    cwd: fork ? fork.cwd : opts.cwd ?? null,
    prompt: null,
    agent_done: true,
    launch_operation_id: opts.launch_operation_id ?? null,
    write_scope: opts.write_scope,
    auto_approve: opts.auto_approve,
    env_vars: opts.env_vars,
    cursor_fast: fastPlan.cursor_fast,
    fast_state: fastPlan.state,
    base_model: requestedModel,
    claude_root: claudeRoot,
    append_system_prompt: opts.append_system_prompt ?? null,
    mcp_config: opts.mcp_config ?? null,
    settings_env: opts.settings_env ?? null,
    claude_harness: opts.claude_harness ?? null,
    codex_harness: opts.codex_harness ?? null,
    cursor_harness: opts.cursor_harness ?? null,
    grok_harness: opts.grok_harness ?? null,
    antigravity_harness: opts.antigravity_harness ?? null,
    allowed_providers: opts.allowed_providers ?? null,
    seat_role: opts.seat_role,
    ...(fork ? { fork_of: fork.fork_of } : {}),
  };
  // GrokとCursorは、起動の --model の値を利用者の既定へ書く（Cursorは版による）。起動の前後で、直前の値へ戻す。
  const launch = async (): Promise<[string, string]> => {
    // Before the user-config lock: it counts as abandoned after 120 s, and the wait in the CLI's queue must not use that up.
    const create = await prepareAgentLaunch(kind, openOptions, true);
    const admitted = async (): Promise<[string, string]> => {
      const created = await takeLaunchTurn(() => opts.session_name ? withExecutionNativeAdmission(opts.session_name, create) : create());
      if (openOptions.claude_harness === "claude-machine") await assertClaudeMachineCameUp(created[0]);
      if (openOptions.codex_harness === "codex-machine") await assertCodexMachineCameUp(created[0]);
      if (openOptions.cursor_harness === "cursor-machine") await assertAcpMachineCameUp(created[0], "Cursor");
      if (openOptions.grok_harness === "grok-machine") await assertAcpMachineCameUp(created[0], "Grok");
      if (openOptions.antigravity_harness === "antigravity-machine") await assertAcpMachineCameUp(created[0], "Antigravity");
      if (kind === "opencode") await assertAcpMachineCameUp(created[0], "OpenCode");
      return created;
    };
    if (kind === "grok" && openOptions.grok_harness !== "grok-machine") {
      const configPath = grokUserConfigPath(realGrokHome());
      // Grokは起動完了の直後に書く（入力待ちと読める頃には書き終えている）。
      return launchKeepingUserDefaults(configPath, {
        restore: restoreGrokDefaults(configPath), written: grokDefaultsWritten, mustWrite: () => false, ready: grokTuiReady,
      }, admitted);
    }
    if (kind === "cursor" && openOptions.model && openOptions.cursor_harness !== "cursor-machine") {
      const configPath = cursorUserConfigPath(realCursorHome());
      // Cursorは、既定のmodelを設定に持つ端末（selectedModel の項目がある）で、起動の --model を既定へ書く。書くのは、入力待ちになった後の事がある。
      return launchKeepingUserDefaults(configPath, {
        restore: restoreCursorDefaults(configPath), written: cursorDefaultsWritten,
        mustWrite: (before) => { const config = parseJsonObject(before); return config !== null && "selectedModel" in config; },
        ready: cursorTuiReady,
      }, admitted);
    }
    return admitted();
  };
  // 入力待ちになった席を、その席の中でfastへ切り替える（Claude Code・Codex）。出来なかった訳は返りへ入れ、起動は続ける。
  const switchAfterReady = async (name: string, meta: AgentMetadata): Promise<void> => {
    if (!fastPlan.switch_after_ready) return;
    fastResult.fast_error = await applyLaunchFast(name, meta);
    fastResult.fast = meta.fast === true;
  };
  // v0.16.0: launcher は常に managed（Stop hook つき）で立つ。手動運転したい場合は
  // pty_open で素の PTY を開き、harness CLI を自分で send する。
  // prompt無しはTUIを起動するだけ。prompt有りはharnessを問わず、TUI ready確認後の
  // sendInitialAgentPromptへ一本化する。Grokの--verbatim argvはCLIが本文をqueueへ置いただけで
  // turnを開始しない版があり、event_cursor=0を「実行中」と返すと利用側へ嘘をつく。
  if (!prompt) {
    const [sid, hint] = await launch();
    const delivery: InitialPromptDelivery = { status: "not_requested", reason: "not_requested", turn_started: false };
    let startup: AgentStartupResult = { status: "not_checked", reason: "startup_not_requested" };
    if (opts.trust_project !== true && fastPlan.switch_after_ready) {
      // 起動の準備待ちを頼まれていなくても、切り替えは入力待ちの席にしか打てない。待って、なれなければ通常のまま返す。
      const meta = loadAgentMetadata(sid);
      let ready: AgentStartupResult = { status: "blocked", reason: "startup_failed" };
      try { ready = await prepareAgentInput(sid, meta, { ready_timeout: opts.ready_timeout ?? undefined }); } catch { /* 訳は下の fast_error で返す */ }
      if (ready.status === "ready") {
        startup = ready;
        await switchAfterReady(sid, meta);
      } else {
        fastResult.fast_error = {
          code: "FAST_MODE_UNCONFIRMED",
          message: `FAST_MODE_UNCONFIRMED: The seat did not become ready for input (reason=${ready.reason}), so it was not switched to fast. The seat is at normal speed.`,
        };
      }
    }
    if (opts.trust_project === true) {
      try {
        startup = await prepareAgentInput(sid, loadAgentMetadata(sid), {
          trust_project: true, ready_timeout: opts.ready_timeout ?? undefined,
        });
      } catch (error) {
        throw new AgentLaunchPromptError(
          `session_id: ${sid}\nFailed during startup preparation. ${error instanceof Error ? error.message : String(error)}`,
          error instanceof AitermError ? error.code : 1, sid, delivery, null,
          { status: "blocked", reason: "startup_failed" },
        );
      }
      if (startup.status !== "ready") throw startupBlockedRefusal(sid, kind, startup.reason, startupScreens.get(startup)) ?? new AgentLaunchPromptError(
        `session_id: ${sid}\nCould not complete startup preparation. reason=${startup.reason}${startupBlockedHint(startup.reason)}`,
        2, sid, delivery, null, startup,
      );
      await switchAfterReady(sid, loadAgentMetadata(sid));
    }
    return [sid, hint, null, null, delivery, startup, fastResult];
  }
  const [sid, hint] = await launch();
  try {
    const initial = await sendInitialAgentPrompt(sid, prompt, {
      ready_timeout: opts.ready_timeout ?? undefined,
      trust_project: opts.trust_project,
      before_send: opts.before_send,
      after_ready: switchAfterReady,
      images: validatedImages.length > 0 ? validatedImages : undefined,
    });
    return [sid, `${hint}\n${initial.text}`, initial.event_cursor, initial.submit_residue, initial.initial_prompt,
      { status: "ready", reason: "composer_ready" }, fastResult];
  } catch (e) {
    const code = e instanceof AitermError ? e.code : 1;
    const message = e instanceof Error ? e.message : String(e);
    const meta = loadAgentMetadata(sid);
    // Blocked before any prompt byte: nothing of the caller's reached the seat, so the seat is closed and the launch refused.
    const blocked = (e as { startupBlocked?: string }).startupBlocked, blockedScreen = (e as { startupScreen?: string }).startupScreen;
    if (blocked && meta.initial_prompt_delivery?.status === "not_sent") {
      const refusal = startupBlockedRefusal(sid, kind, blocked, blockedScreen);
      if (refusal) throw refusal;
    }
    throw new AgentLaunchPromptError(
      `session_id: ${sid}\n` +
        `Processing of the first prompt after launch failed. The session is kept for investigation/recovery.\n${message}`,
      code, sid, meta.initial_prompt_delivery ?? { status: "not_sent", reason: "startup_failed", turn_started: false },
      meta.initial_prompt_cursor ?? null,
      { status: meta.initial_prompt_delivery?.status === "submitted_unconfirmed" ? "ready" : "blocked",
        reason: meta.initial_prompt_delivery?.reason ?? "startup_failed" },
    );
  }
}

function agentModelUi(name: string): AgentModelUi {
  return {
    screen: () => captureScreen(name, AGENT_TUI_READY_LINES),
    command: text => sendAgentPromptText(name, text),
    key: (...keys) => sendMenuChoice(name, ...keys),
  };
}
