// The one finalizer of pty_send errors (external-contracts.md: aiterm/error_code and aiterm/send_effect).
import { ERROR_CODE_META, errorCode } from "./terminal-launch-error.js";

export const SEND_EFFECT_META = "aiterm/send_effect";
export type SendEffect = "not_started" | "possible";

/** The effect a typed answer in _meta already proves, or null. */
function provenEffect(meta: any): SendEffect | null {
  if (meta["aiterm/send_error"]) return "possible";
  if (meta["aiterm/resume_error"]) return meta["aiterm/resume_error"].input === "not_sent" ? "not_started" : "possible";
  return meta["aiterm/resume_pending"] || meta["aiterm/resume_unavailable"] || meta["aiterm/resume_secrets"] ? "not_started" : null;
}

// Refusals Aiterm only gives before any keystroke (external-contracts.md). Another machine's "not_started" counts with one of these.
const PRE_SEND_CODES = new Set(["AGENT_INPUT_NOT_READY", "AGENT_INPUT_TARGET_UNAVAILABLE", "AGENT_SEND_BUSY", "AGENT_SEND_STOPPED", "AGENT_SESSION_REQUIRED",
  "CLAUDE_SELECT_MENU_OPEN", "AGENT_TUI_BACKGROUNDED", "AGENT_TTY_COOKED", "REMOTE_IMAGE_UNSUPPORTED", "IMAGE_TOO_LARGE"]);

/** A remote reply's send effect is never lowered on its word alone: without a typed pre-send refusal it is "possible". */
export function distrustRemoteSendEffect(meta: any, text: string): any {
  const claimed = meta?.[SEND_EFFECT_META];
  if (claimed === undefined) return meta;
  const code = meta[ERROR_CODE_META]?.code ?? errorCode(text);
  if (claimed?.effect === "not_started" && (PRE_SEND_CODES.has(code) || provenEffect(meta) === "not_started")) return meta;
  return { ...meta, [SEND_EFFECT_META]: { ...claimed, effect: "possible" } };
}

/** Adds the two keys a pty_send error lacks. Keys already present (a remote terminal's) stay; floor applies when nothing typed proves the effect. */
export function finalizePtySendError(result: any, sessionId: unknown, floor: SendEffect): any {
  if (!result?.isError) return result;
  const meta = { ...result._meta };
  const text: string = result.content?.find((item: any) => item.type === "text")?.text ?? "";
  meta[ERROR_CODE_META] ??= { schema: "aiterm.error-code.v1", code: errorCode(text)
    ?? (text.includes(" TUI が入力受付状態になりません。") ? "AGENT_INPUT_NOT_READY" : "PTY_SEND_FAILED") };
  meta[SEND_EFFECT_META] ??= { schema: "aiterm.send-effect.v1", effect: provenEffect(meta) ?? floor, session_id: String(sessionId ?? "") };
  // BellTeam reads a resume refusal without these words as "outcome unknown".
  const unsentResume = meta[ERROR_CODE_META].code === "AGENT_RESUME_UNCONFIRMED" && meta[SEND_EFFECT_META].effect === "not_started"
    && !text.includes("文字列は送信していません。");
  const content = unsentResume ? result.content.map((item: any) => item.type === "text" && item.text === text
    ? { ...item, text: `${text}\n文字列は送信していません。` } : item) : result.content;
  return { ...result, content, _meta: meta };
}
