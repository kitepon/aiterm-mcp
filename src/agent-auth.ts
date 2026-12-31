// 認証receiptの共通形。資格情報と生のCLI出力は保存・公開しない。
import type { AuthUi, AuthPaneUi } from "./agent-auth-ui.js";
import type { ExecutionNativeBinding } from "./execution-close.js";
import type { AgentHarness, AgentKind } from "./agent-shared.js";

export interface AgentAuthResult {
  schema: "aiterm.agent-auth-result.v1";
  auth_ui?: AuthUi;
  harness: AgentHarness;
  status: "waiting" | "authenticated" | "blocked" | "failed";
  session_id: string | null;
  url: string | null;
  user_code: string | null;
  input_required: boolean;
  message: string | null;
  /** Claude only: the logged-in account e-mail of the selected root. Display text, never a credential. */
  account_label?: string | null;
  /** Echo of the requested login mode, so a caller can refuse an Aiterm that does not know it. */
  login?: "oauth_token";
  /** Live view of the auth PTY (screen is redacted, at most 16 KiB). Present while an auth PTY exists. */
  terminal?: AgentAuthTerminal;
  /** Sessionless status and start: whether a relogin keeps the current login usable until the new one is verified. */
  relogin_safety?: "non_destructive" | "destructive";
}

export interface AgentAuthTerminal {
  screen: string;
  cols: number;
  rows: number;
  /** Increments whenever the rendered screen changes. */
  seq: number;
  alive: boolean;
  redacted: boolean;
}

export interface AgentAuthPlan {
  args: string[];
  env: [string, string][];
}

export interface AgentAuthStatus {
  status: "authenticated" | "unauthenticated" | "failed" | "unsupported";
  verify_onboarding?: boolean;
  message: string | null;
  account_label?: string | null;
}

export interface AgentAuthPane {
  /** Current harness-owned input parse. Never expose terminal cursor parsing to core. */
  native_input?: { kind: "choice" | "workspace_trust"; selected_id: string } | { kind: "authorization_code"; empty: boolean };
  ui?: AuthPaneUi;
  url: string | null;
  user_code: string | null;
  input_required: boolean;
  message: string | null;
  failed?: boolean;
  onboarding_complete?: boolean;
}

export interface AgentAuthMetadata {
  launch_id?: string;
  execution_native?: ExecutionNativeBinding;
  kind: AgentKind;
  bin: string;
  cwd: string;
  phase: "login" | "onboarding";
  env_vars: string[];
  antigravity_relogin?: "confirm" | "issued";
  /** OpenCode only: the one provider this session signs in to. */
  provider?: string;
  /** ISO time the auth PTY was created (idle/absolute TTL). The idle clock is a sidecar file, not part of this record. */
  created_at?: string;
  /** Codex relogin over a file login: login and status run with CODEX_HOME=codex_stage_dir (inside codex_real_home); auth.json is swapped in only once verified. */
  codex_stage_dir?: string;
  codex_real_home?: string;
  /** Claude only: the configuration root chosen at start (selector null = CLAUDE_CONFIG_DIR unset). */
  claude_root?: { root: string; selector: string | null };
  /** Claude only: `claude setup-token`, whose token Aiterm writes to token_file; token_written once it did. */
  login?: "oauth_token";
  token_file?: string;
  token_written?: boolean;
}

/** CLIが示した公式HTTPS URLだけを返す。tokenやOAuth callbackのcodeは公開しない。 */
export function authUrl(screen: string, hosts: readonly string[]): string | null {
  for (const match of screen.matchAll(/https:\/\/[^\s<>"']+/g)) {
    const candidate = match[0].replace(/[).,;]+$/, "");
    let url: URL;
    try { url = new URL(candidate); } catch { continue; }
    if (url.username || url.password || !hosts.includes(url.hostname) || url.hash) continue;
    if ([...url.searchParams.keys()].some(key => /^(?:access_token|refresh_token|id_token|token|code)$/i.test(key))) continue;
    return candidate;
  }
  return null;
}

/** 明示されたdevice code欄だけを読む。一般のtokenや認証情報は抽出しない。 */
export function authUserCode(screen: string): string | null {
  return /(?:enter (?:this|the following) (?:one[- ]time )?code|(?:one[- ]time |user |device |verification )?code\s*:)(?:\s*\([^\n]*\))?\s*:?[ \t]*(?:\n\s*)?([A-Z0-9]{4}-[A-Z0-9]{4,5})\b/i.exec(screen)?.[1] ?? null;
}
