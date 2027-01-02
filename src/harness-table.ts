// One row per CLI (kind) and one per harness. Data only and no import, so the host process, the hooks and the schemas can all
// read it. A new harness is a row here, its adapter and its registration (docs/architecture/harness-drivers.md).

/** How a harness is driven: its own screen, or one of the machine protocols. */
type HarnessProtocol = "tui" | "claude-stream" | "codex-app-server" | "acp";
/** What a harness may lack. Anything its row does not list in `without` is on. */
type HarnessFeature = "write_scope" | "auto_approve" | "fast" | "allowed_providers" | "settings_env" | "fork_from"
  /** Resume of a hibernated seat, or of one whose process vanished (a restart) before that. */
  | "resume";

interface RemoteCli {
  /** Official one-line installer, run inside `/bin/sh -c '...'` (no single quote) or PowerShell; null = none is known. */
  install: { posix: string | null; windows: string | null };
  /** The installer's place on Windows, as a PowerShell expression. */
  windows_path: string;
  /** Official non-interactive sign-in check. */
  auth: readonly string[];
}

export interface KindRow {
  /** Full name in messages. */
  label: string;
  /** Short product name. */
  name: string;
  binary: {
    /** On PATH. */
    command: string;
    env: string;
    /** The installer's place under HOME. */
    home: readonly string[];
    /** The HOME place has the .exe suffix on Windows. */
    home_exe?: true;
    /** The installer's places under LOCALAPPDATA on Windows. */
    local_app_data?: readonly (readonly string[])[];
  };
  /** Install, version and sign-in check on a terminal; null = not offered there. */
  remote_cli: RemoteCli | null;
  /** The harness of a seat whose record names no machine harness. */
  default_harness: string;
  /** What a seat record of this CLI must hold, read back by the metadata reader. */
  record: {
    hook_route: string;
    completion_route?: string;
    /** The field with the CLI's home; absent = the CLI has no per-seat home. */
    home_field?: string;
    /** The form of a conversation id; absent = any string. */
    conversation?: RegExp;
    /** The caller's launch text and servers: field -> what follows the session name in Aiterm's agents folder. A resume keeps them. */
    caller_files: Readonly<Record<string, string>>;
  };
}

export interface HarnessRow {
  kind: string;
  protocol: HarnessProtocol;
  /** The .agent.json field that names a machine harness; null when the CLI has one harness only. */
  record_field: string | null;
  /** First Aiterm version that runs it on a terminal. */
  since: string;
  /** First version that takes auto_approve, when later than `since`. */
  auto_approve_since?: string;
  /** The features it lacks, with the reason the refusal says; NOT_OFFERED = the refusal names the harnesses that have it. */
  without: Partial<Record<HarnessFeature, string>>;
}

const posixInstall = (url: string, shell = "bash") => `curl -fsSL ${url} | ${shell} 2>&1`;
// A failure stops with exit 1 and its message (the official installers are `irm | iex`).
const windowsInstall = (url: string) => `& { $ErrorActionPreference = 'Stop'; try { irm ${url} | iex } catch { $_.Exception.Message; exit 1 } } *>&1; exit 0`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const KINDS = {
  claude: { label: "Claude Code", name: "Claude Code", default_harness: "claude-code",
    record: { hook_route: "shared_claude_settings", home_field: "claude_home",
      caller_files: { claude_caller_prompt_file: ".claude-caller-prompt.md", claude_caller_mcp_file: ".claude-caller-mcp.json" } },
    binary: { command: "claude", env: "CLAUDE_BIN", home: [".local", "bin", "claude"] },
    remote_cli: { install: { posix: posixInstall("https://claude.ai/install.sh"), windows: windowsInstall("https://claude.ai/install.ps1") },
      windows_path: "Join-Path $env:USERPROFILE '.local\\bin\\claude.exe'", auth: ["auth", "status", "--json"] } },
  codex: { label: "Codex", name: "Codex", default_harness: "codex-cli",
    record: { hook_route: "shared_codex_home", completion_route: "codex_transcript", home_field: "codex_home",
      caller_files: { codex_caller_prompt_file: ".codex-caller-prompt.md", codex_caller_mcp_file: ".codex-caller-mcp.json" } },
    binary: { command: "codex", env: "CODEX_BIN", home: [".local", "bin", "codex"] },
    remote_cli: { install: { posix: posixInstall("https://chatgpt.com/codex/install.sh", "CODEX_NON_INTERACTIVE=true sh"), windows: windowsInstall("https://chatgpt.com/codex/install.ps1") },
      windows_path: "Join-Path $env:LOCALAPPDATA 'Programs\\OpenAI\\Codex\\bin\\codex.exe'", auth: ["login", "status"] } },
  grok: { label: "Grok Build(Grok)", name: "Grok", default_harness: "grok-cli",
    record: { hook_route: "shared_grok_home", completion_route: "grok_transcript", home_field: "grok_home",
      caller_files: { grok_caller_prompt_file: ".grok-caller-prompt.md", grok_caller_mcp_file: ".grok-caller-agent.md" } },
    binary: { command: "grok", env: "GROK_BIN", home: [".grok", "bin", "grok"], home_exe: true },
    remote_cli: { install: { posix: posixInstall("https://x.ai/cli/install.sh"), windows: windowsInstall("https://x.ai/cli/install.ps1") },
      windows_path: "Join-Path $env:USERPROFILE '.grok\\bin\\grok.exe'", auth: ["models"] } },
  cursor: { label: "Cursor Agent CLI", name: "Cursor", default_harness: "cursor-cli",
    record: { hook_route: "shared_cursor_home", completion_route: "cursor_transcript", home_field: "cursor_home",
      // The plugin folder's name becomes part of each server's name (plugin-aiterm-caller-<name>), so it is fixed under a per-seat parent.
      caller_files: { cursor_caller_prompt_file: ".cursor-caller-prompt.md", cursor_caller_mcp_dir: ".cursor-plugin/aiterm-caller" } },
    binary: { command: "cursor-agent", env: "CURSOR_AGENT_BIN", home: [".local", "bin", "cursor-agent"],
      // The installer adds this folder to PATH; a GUI host with an older PATH still finds it here.
      local_app_data: [["cursor-agent", "cursor-agent.exe"], ["cursor-agent", "cursor-agent.cmd"]] },
    remote_cli: { install: { posix: "curl https://cursor.com/install -fsS | bash 2>&1", windows: windowsInstall("'https://cursor.com/install?win32=true'") },
      windows_path: "Join-Path $env:LOCALAPPDATA 'cursor-agent\\cursor-agent.cmd'", auth: ["status"] } },
  antigravity: { label: "Antigravity CLI", name: "Antigravity", default_harness: "antigravity-cli",
    record: { hook_route: "shared_antigravity_home", home_field: "antigravity_home", conversation: UUID,
      caller_files: { antigravity_caller_mcp_dir: ".antigravity-caller" } },
    binary: { command: "agy", env: "ANTIGRAVITY_BIN", home: [".local", "bin", "agy"], local_app_data: [["agy", "bin", "agy.exe"]] },
    remote_cli: { install: { posix: posixInstall("https://antigravity.google/cli/install.sh"), windows: windowsInstall("https://antigravity.google/cli/install.ps1") },
      windows_path: "Join-Path $env:LOCALAPPDATA 'agy\\bin\\agy.exe'", auth: ["models"] } },
  opencode: { label: "OpenCode", name: "OpenCode", default_harness: "opencode-machine",
    record: { hook_route: "opencode_acp_stream", conversation: /^[A-Za-z0-9_-]{1,256}$/,
      caller_files: { opencode_caller_prompt_file: ".opencode-caller-prompt.md", opencode_caller_mcp_file: ".opencode-caller-mcp.json" } },
    binary: { command: "opencode", env: "OPENCODE_BIN", home: [".opencode", "bin", "opencode"], home_exe: true },
    // OpenCode's shell installer does not run in PowerShell; of its two official Windows ways, npm is always there (Aiterm needs it).
    remote_cli: { install: { posix: posixInstall("https://opencode.ai/v2/install"), windows: "npm.cmd install -g @opencode/cli 2>&1; exit $LASTEXITCODE" },
      windows_path: "Join-Path $env:APPDATA 'npm\\opencode.cmd'", auth: ["auth", "list", "--standalone", "--format", "json"] } },
} as const satisfies Record<string, KindRow>;

const NOT_OFFERED = "";
const NO_TUI_RESUME = "its terminal screen has no resume in Aiterm";
const ANTIGRAVITY_NO_FAST = "Antigravity CLI has no official contract for switching to low-latency fast (/boost is a different execution mode).";

const HARNESSES = {
  "claude-code": { kind: "claude", protocol: "tui", record_field: "claude_harness", since: "0.65.0",
    without: { write_scope: "The claude-code harness does not support write_scope. Remove it", auto_approve: NOT_OFFERED, allowed_providers: NOT_OFFERED } },
  "claude-machine": { kind: "claude", protocol: "claude-stream", record_field: "claude_harness", since: "0.70.85",
    without: { write_scope: "The claude-machine harness does not support write_scope. Remove it", auto_approve: NOT_OFFERED, allowed_providers: NOT_OFFERED } },
  "codex-cli": { kind: "codex", protocol: "tui", record_field: "codex_harness", since: "0.70.7",
    without: { auto_approve: NOT_OFFERED, allowed_providers: NOT_OFFERED, settings_env: NOT_OFFERED } },
  "codex-machine": { kind: "codex", protocol: "codex-app-server", record_field: "codex_harness", since: "0.70.124",
    without: { auto_approve: NOT_OFFERED, allowed_providers: NOT_OFFERED, settings_env: NOT_OFFERED } },
  "grok-cli": { kind: "grok", protocol: "tui", record_field: "grok_harness", since: "0.70.9",
    without: { auto_approve: NOT_OFFERED, allowed_providers: NOT_OFFERED, settings_env: NOT_OFFERED, fork_from: NOT_OFFERED, resume: NO_TUI_RESUME } },
  "grok-machine": { kind: "grok", protocol: "acp", record_field: "grok_harness", since: "0.70.126", auto_approve_since: "0.70.192",
    without: { write_scope: "The grok-machine harness does not support effective enforcement of write_scope (grok 1.0.92's grok agent stdio does not apply --sandbox read-only or GROK_SANDBOX=read-only, and ACP modes are not provided either). Remove write_scope or use grok-cli",
      allowed_providers: NOT_OFFERED, settings_env: NOT_OFFERED, fork_from: NOT_OFFERED } },
  "cursor-cli": { kind: "cursor", protocol: "tui", record_field: "cursor_harness", since: "0.70.9",
    without: { auto_approve: NOT_OFFERED, allowed_providers: NOT_OFFERED, settings_env: NOT_OFFERED, fork_from: NOT_OFFERED, resume: NO_TUI_RESUME } },
  "cursor-machine": { kind: "cursor", protocol: "acp", record_field: "cursor_harness", since: "0.70.126", auto_approve_since: "0.70.192",
    without: { allowed_providers: NOT_OFFERED, settings_env: NOT_OFFERED, fork_from: NOT_OFFERED } },
  "antigravity-cli": { kind: "antigravity", protocol: "tui", record_field: "antigravity_harness", since: "0.70.130",
    without: { auto_approve: NOT_OFFERED, fast: ANTIGRAVITY_NO_FAST, allowed_providers: NOT_OFFERED, settings_env: NOT_OFFERED, fork_from: NOT_OFFERED, resume: NO_TUI_RESUME } },
  "antigravity-machine": { kind: "antigravity", protocol: "acp", record_field: "antigravity_harness", since: "0.70.130",
    without: { fast: ANTIGRAVITY_NO_FAST, allowed_providers: NOT_OFFERED, settings_env: NOT_OFFERED, fork_from: NOT_OFFERED } },
  "opencode-machine": { kind: "opencode", protocol: "acp", record_field: null, since: "0.70.210",
    without: { fast: "OpenCode has no fast switch.", settings_env: NOT_OFFERED, fork_from: NOT_OFFERED } },
} as const satisfies Record<string, HarnessRow>;

/** 既存launcher／stateとの互換に残す内部profile名。新規公開APIの選択軸は AgentHarness。 */
export type AgentKind = keyof typeof KINDS;
export type AgentHarness = keyof typeof HARNESSES;
export type MachineHarness = { [H in AgentHarness]: (typeof HARNESSES)[H]["protocol"] extends "tui" ? never : H }[AgentHarness];
export type AcpHarness = { [H in AgentHarness]: (typeof HARNESSES)[H]["protocol"] extends "acp" ? H : never }[AgentHarness];
/** The CLIs a terminal can install, update and check. */
export type RemoteCliKind = { [K in AgentKind]: (typeof KINDS)[K]["remote_cli"] extends null ? never : K }[AgentKind];
/** The fields of a seat record that decide its harness. */
export type HarnessRecord = { kind: AgentKind } & { [F in NonNullable<(typeof HARNESSES)[AgentHarness]["record_field"]>]?: string };

type KindRecord = (typeof KINDS)[AgentKind]["record"];
type CallerField = { [K in AgentKind]: keyof (typeof KINDS)[K]["record"]["caller_files"] }[AgentKind];

// Tuples, as z.enum takes them.
const tuple = <T extends string>(values: string[]) => values as [T, ...T[]];
export const AGENT_KINDS = tuple<AgentKind>(Object.keys(KINDS));
export const HARNESS_IDS = tuple<AgentHarness>(Object.keys(HARNESSES));
export const MACHINE_HARNESS_IDS = tuple<MachineHarness>(HARNESS_IDS.filter(id => isMachineHarness(id)));

type TypedKindRow = Omit<KindRow, "default_harness" | "record"> & { default_harness: AgentHarness; record: Omit<KindRow["record"], "home_field" | "hook_route" | "completion_route" | "caller_files"> & {
  hook_route: KindRecord["hook_route"]; completion_route?: Extract<KindRecord, { completion_route: string }>["completion_route"];
  home_field?: Extract<KindRecord, { home_field: string }>["home_field"]; caller_files: { readonly [F in CallerField]?: string } } };
export const kindRow = (kind: AgentKind): TypedKindRow => KINDS[kind];
/** The caller files of a CLI as [record field, suffix]. */
export const callerFiles = (kind: AgentKind) => Object.entries(KINDS[kind].record.caller_files) as [CallerField, string][];
export const harnessRow = (id: AgentHarness): HarnessRow & { kind: AgentKind; record_field: Exclude<keyof HarnessRecord, "kind"> | null } => HARNESSES[id];

/** A machine seat has no terminal screen. */
export function isMachineHarness(id: AgentHarness): id is MachineHarness { return HARNESSES[id].protocol !== "tui"; }

/** The public harness id of a seat: a Claude seat of the machine driver is claude-machine; `kind` stays the vendor (claude). */
export function harnessOf(of: AgentKind | HarnessRecord): AgentHarness {
  if (typeof of === "string") return KINDS[of].default_harness;
  return MACHINE_HARNESS_IDS.find(id => {
    const row = harnessRow(id);
    return row.kind === of.kind && row.record_field !== null && of[row.record_field] === id;
  }) ?? KINDS[of.kind].default_harness;
}

/** Why the harness cannot take the feature, as its refusal says it; null = it can. */
export function harnessRefusal(id: AgentHarness, feature: HarnessFeature): string | null {
  const reason = harnessRow(id).without[feature];
  if (reason !== NOT_OFFERED) return reason ?? null;
  const offered = HARNESS_IDS.filter(other => harnessRow(other).without[feature] === undefined);
  const list = offered.length > 1 ? `${offered.slice(0, -1).join(", ")} and ${offered.at(-1)} harnesses` : `${offered[0]} harness`;
  return `${feature} can only be used with the ${list}. Remove it`;
}
