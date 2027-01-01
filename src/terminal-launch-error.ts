import { AitermError, SAFE_DIAG_TOKEN, vendorLauncherCause, type VendorLauncherDetail, type VendorLauncherStage } from "./errors.js";
// remote-terminal.md R18: a terminal launch refused before any seat exists, as a code plus a fixed plain Japanese
// sentence the Owner reads. Only codes raised before the seat exists are listed; anything else may have started.
const ACTIONS: Record<string, string> = {
  TERMINAL_INVALID: "起動の指定（端末の情報か作業フォルダ）が正しくありません。BellTeamの不具合の恐れがあります。",
  TARGET_INVALID: "起動の指定（端末の情報）が正しくありません。BellTeamの不具合の恐れがあります。",
  TERMINAL_OS_MISMATCH: "端末のOSが、登録されているOSと違います。別の機械を指している恐れがあり止めました。端末の登録（OS）を確かめてください。",
  TERMINAL_PLATFORM_UNSUPPORTED: "この端末のOSは、Mac・Linux・Windowsのどれとも確かめられず、席を起こせません。Mac、Linux、Windowsのどれかの端末を使ってください。",
  TERMINAL_HARNESS_UNSUPPORTED: "このAIの種類は、端末では起こせません。BellTeamの不具合の恐れがあります。",
  AGENT_AUTH_REQUIRED: "端末のこのAIにログインしていません。席は作られていません。端末でこのAIにログインしてから、起こし直してください。",
  REF_INVALID: "端末の登録が見つかりません。端末の登録を確かめてください。",
  BINDING_UNKNOWN: "端末の登録が見つかりません。端末の登録を確かめてください。",
  BINDING_STORE_UNREADABLE: "端末の登録を読めませんでした。端末の登録をやり直してください。",
  TARGET_MISMATCH: "端末の登録内容（宛先）が変わったため止めました。端末の登録を確かめてください。",
  HOST_TRUST_MISSING: "端末の本人確認（ホスト鍵の確認）が済んでいません。端末の画面でホスト鍵を確かめてください。",
  KNOWN_HOSTS_UNREADABLE: "端末の本人確認の記録を読めませんでした。端末の画面でホスト鍵を確かめ直してください。",
  HOST_KEY_MISMATCH: "端末が前と違うホスト鍵を示したため、別の機械の恐れがあり止めました。端末の画面でホスト鍵を確かめ直してください。",
  HOST_TRUST_STALE: "端末のホスト鍵の確認が新しくなりました。新しい登録内容で起こし直すまでお待ちください。",
  CREDENTIAL_REQUIRED: "端末へ入る鍵が登録されていません。端末の登録で鍵を設定してください。",
  CREDENTIAL_NOT_LOADED: "端末へ入る鍵がまだ読み込まれていません。読み込み直してから起こし直します。",
  CREDENTIAL_REVISION_STALE: "端末へ入る鍵が新しくなりました。新しい鍵で起こし直します。",
  CREDENTIAL_UNAVAILABLE: "端末へ入る鍵を使えません。端末の登録で鍵を確かめてください。",
  AUTH_FAILED: "端末が鍵を受け付けませんでした。端末の登録から、パスワードで鍵を許可し直してください。",
  CONNECTION_REFUSED: "端末がSSHの接続を断りました。端末のSSHサーバーが入になっているか確かめてください（Macは「リモートログイン」、Linuxはsshdの起動、WindowsはオプションのOpenSSHサーバーの追加とsshdサービスの起動）。",
  UNREACHABLE: "端末につながりません。電源とネットワークを確かめてください。つながれば起こし直します。",
  CONNECTION_FAILED: "端末へのSSH接続に失敗しました。端末の電源とSSHの設定を確かめてください。",
  REMOTE_AITERM_UNAVAILABLE: "端末にAitermが入っていません（またはsshで入った時のPATHにありません）。端末の準備（Aitermの導入）をやり直してください。",
  REMOTE_AITERM_TOO_OLD: "端末のAitermが古いため起こせません。端末のAitermを更新してください。",
  SEAT_FORWARD_UNAVAILABLE: "端末からBellTeamへ戻る通り道がまだ用意できていません。少し待ってから起こし直してください。",
  CWD_UNAVAILABLE: "端末に作業フォルダがありません。メンバーの作業フォルダを選び直すか、そのフォルダを作ってください。",
  AGENT_STARTUP_BLOCKED: "AIの起動の途中の画面（初回の案内や確認）で止まったため、席を閉じました。端末でそのAIを一度起動して画面を最後まで進めてから、起こし直してください。",
  AGENT_MACHINE_UNAVAILABLE: "AIをAitermの機械の口で起動できませんでした。席は残っていません。画面の起動で起こし直します。",
  AGENT_LAUNCH_NOT_STARTED: "席を作る途中で失敗しました。席は残っていません。もう一度起こし直します。",
  CLAUDE_AUTH_STATUS_UNCONFIRMED: "端末のClaude Codeのログイン状態を確かめられませんでした。少し待ってから起こし直してください。",
  CLAUDE_AUTH_STATUS_TIMEOUT: "端末のClaude Codeのログイン状態を時間内に確かめられませんでした。少し待ってから起こし直してください。",
};

/** The code of an Aiterm error text ("CODE: ..." or the terminal's "aiterm: CODE: ..."), or null. */
export function errorCode(text: string): string | null {
  // Without ":" the word needs "_", so prose such as "SSH ..." is not read as a code.
  const found = /^(?:aiterm: )?(?:([A-Z][A-Z0-9_]{2,63}):|([A-Z][A-Z0-9]*_[A-Z0-9_]+)(?=\s|$))/.exec(text);
  return found?.[1] ?? found?.[2] ?? null;
}

export function terminalLaunchAction(code: unknown): string | null {
  return typeof code === "string" && Object.hasOwn(ACTIONS, code) ? ACTIONS[code] : null;
}

export const LAUNCH_ERROR_META = "aiterm/launch_error";
export const ERROR_CODE_META = "aiterm/error_code";

/** A launch answer that proves no seat was started. Anything else, and no answer at all, may have started one. */
export function launchNeverStarted(result: any): boolean {
  if (!result?.isError) return false;
  if (result._meta?.[LAUNCH_ERROR_META]?.effect === "not_started") return true;
  // Refused before anything was started, but answered without a launch structure.
  return errorCode(result.content?.find((item: any) => item.type === "text")?.text ?? "") === "AGENT_RESUME_CONFLICT";
}

/** R18 for a local launch: the fresh native creation left no seat (core.freshLaunchFailure). */
export function launchNotStartedMeta(harness: string, phase: "native_create" | "input" = "native_create",
  code: "AGENT_LAUNCH_NOT_STARTED" | "AGENT_AUTH_REQUIRED" | "AGENT_STARTUP_BLOCKED" = "AGENT_LAUNCH_NOT_STARTED", action?: string,
  startupScreenExcerpt?: string): Record<string, unknown> {
  return { [LAUNCH_ERROR_META]: { schema: "aiterm.agent-launch-error.v1", harness, code, phase,
    effect: "not_started", session_created: false, action: action ?? (code !== "AGENT_LAUNCH_NOT_STARTED" || phase !== "input" ? ACTIONS[code] : INPUT_ACTION),
    // AGENT_STARTUP_BLOCKED only: the masked tail of the screen the seat stopped on (the seat is closed, so this is the only trace).
    ...(startupScreenExcerpt ? { startup_screen_excerpt: startupScreenExcerpt } : {}) } };
}
// phase "input": refused from the arguments alone; nothing was started, so launching again unchanged fails the same way.
const INPUT_ACTION = "起動の指定（追加の指示かMCPの設定）をこのAIでは使えません。席は作られていません。指定を見直してください。";

/** The vendor launcher catch (core.ts): the answer carries the cause in closed words, no prompt, argv, path or secret.
 * code is AGENT_LAUNCH_NOT_STARTED only when absence was proven (freshLaunchFailure), else AGENT_LAUNCH_UNCONFIRMED. */
export function vendorLauncherMeta(detail: VendorLauncherDetail, notStarted: boolean): Record<string, unknown> {
  return { [LAUNCH_ERROR_META]: { schema: "aiterm.agent-launch-error.v1", code: notStarted ? "AGENT_LAUNCH_NOT_STARTED" : "AGENT_LAUNCH_UNCONFIRMED",
    harness: detail.harness, phase: "vendor_launcher", launch_stage: detail.launch_stage, error_name: detail.error_name, cause_code: detail.cause_code,
    ...(detail.probe ? { probe: detail.probe } : {}), ...(detail.probe_code ? { probe_code: detail.probe_code } : {}),
    ...(detail.leading_code ? { leading_code: detail.leading_code } : {}) } };
}

/** The detail of a caught launcher failure: probe/code of a ProcessProbeError, the leading code of an AitermError. */
export function vendorLauncherDetail(harness: string, stage: VendorLauncherStage, error: unknown): VendorLauncherDetail {
  const token = (value: unknown): string | undefined => typeof value === "string" && SAFE_DIAG_TOKEN.test(value) ? value : undefined;
  const probe = (error as { processFailure?: { probe?: unknown; code?: unknown } } | null)?.processFailure;
  const leading = error instanceof AitermError ? token(errorCode(error.message)) : undefined;
  return { harness: token(harness) ?? "unknown", launch_stage: stage, ...vendorLauncherCause(error),
    ...(token(probe?.probe) ? { probe: token(probe?.probe) } : {}), ...(token(probe?.code) ? { probe_code: token(probe?.code) } : {}),
    ...(leading ? { leading_code: leading } : {}) };
}

/** R19: the leading symbolic code of a refused call, so the caller does not parse text. It claims no effect. */
export function withErrorCode(result: any): any {
  if (!result?.isError || result._meta?.[ERROR_CODE_META]) return result;
  const code = errorCode(result.content?.find((item: any) => item.type === "text")?.text ?? "");
  return code ? { ...result, _meta: { ...result._meta, [ERROR_CODE_META]: { schema: "aiterm.error-code.v1", code } } } : result;
}

/** Adds R18's `_meta` to a failed terminal launch result; a result whose code is not listed is returned unchanged.
 * `_meta`, not structuredContent: SDK clients that listed the tools validate structuredContent against the
 * success outputSchema even on isError, and would turn this refusal into a protocol error. */
export function withTerminalLaunchAction(result: any, harness = "claude-code"): any {
  if (!result?.isError || result._meta?.[LAUNCH_ERROR_META]) return result;
  const structured = result.structuredContent;
  const preflight = structured?.schema === "aiterm.agent-launch-error.v1";
  if (structured && !preflight) return result;
  const text = result.content?.find((item: any) => item.type === "text")?.text ?? "";
  // "Not logged in" is one code for every harness (0.70.9). A terminal on 0.70.1-0.70.8 answers Claude's only as the structured preflight code.
  if (preflight ? structured.code === "CLAUDE_AUTH_NOT_AUTHENTICATED" : /^(?:aiterm: )?AGENT_LAUNCH_NOT_STARTED: AGENT_AUTH_REQUIRED:/.test(text))
    return { ...result, _meta: { ...result._meta, ...launchNotStartedMeta(preflight ? structured.harness : harness, "input", "AGENT_AUTH_REQUIRED") } };
  const code = preflight ? structured.code : errorCode(text);
  const action = terminalLaunchAction(code);
  if (!action) return result;
  const failure = preflight
    ? { schema: structured.schema, harness: structured.harness, code, phase: structured.phase, effect: structured.effect, session_created: false, action }
    : { schema: "aiterm.agent-launch-error.v1", harness, code, phase: "terminal", effect: "not_started", session_created: false, action };
  return { ...result, _meta: { ...result._meta, [LAUNCH_ERROR_META]: failure } };
}
