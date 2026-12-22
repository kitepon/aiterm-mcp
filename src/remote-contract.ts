import { z } from "zod";

// ssh_configの接続名、DNS名、IPv4/IPv6。先頭の`-`はsshのoptionとして解釈されるため受け付けない。
const hostPattern = /^(?!-)[A-Za-z0-9._%:\[\]-]{1,255}$/;
const sshOptionPattern = /^[A-Za-z][A-Za-z0-9]*=[^\r\n\0]*$/;
const envNamePattern = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Non-executing OpenSSH -o option keys allowed in unpinned remote.ssh_options (prevents ProxyCommand/LocalCommand/Include injection). */
export const ALLOWED_SSH_OPTION_KEYS: ReadonlySet<string> = new Set([
  "addressfamily",
  "batchmode",
  "bindaddress",
  "bindinterface",
  "checkhostip",
  "compression",
  "connecttimeout",
  "connectionattempts",
  "forwardagent",
  "gssapiauthentication",
  "hashknownhosts",
  "hostkeyalias",
  "hostname",
  "identitiesonly",
  "identityagent",
  "identityfile",
  "ipqos",
  "kbdinteractiveauthentication",
  "loglevel",
  "passwordauthentication",
  "port",
  "preferredauthentications",
  "proxyjump",
  "pubkeyauthentication",
  "serveralivecountmax",
  "serveraliveinterval",
  "stricthostkeychecking",
  "tcpkeepalive",
  "updatehostkeys",
  "user",
  "userknownhostsfile",
]);

// OpenSSH builds a shell ProxyCommand from ProxyJump, and ssh_config `Match exec`/KnownHostsCommand can expand %h/%r.
// Keep host and user values free of shell metacharacters here instead of relying on the local OpenSSH version to reject them.
const sshUserPattern = /^(?!-)[A-Za-z0-9._@\\-]{1,128}$/;
const jumpHopPattern = /^(?:ssh:\/\/)?(?:(?!-)[A-Za-z0-9._-]{1,128}@)?(?:\[[0-9A-Fa-f:.]{2,45}\]|(?!-)[A-Za-z0-9._-]{1,255})(?::[0-9]{1,5})?$/;
const SSH_OPTION_VALUE_PATTERNS: ReadonlyMap<string, (value: string) => boolean> = new Map([
  ["proxyjump", (value) => value.toLowerCase() === "none" || value.split(",").every((hop) => jumpHopPattern.test(hop))],
  ["user", (value) => sshUserPattern.test(value)],
  ["hostname", (value) => hostPattern.test(value)],
  ["hostkeyalias", (value) => hostPattern.test(value)],
]);

export function isAllowedSshOption(option: string): boolean {
  if (!sshOptionPattern.test(option)) return false;
  const eq = option.indexOf("=");
  if (eq <= 0) return false;
  const key = option.slice(0, eq).toLowerCase();
  if (!ALLOWED_SSH_OPTION_KEYS.has(key)) return false;
  const valueCheck = SSH_OPTION_VALUE_PATTERNS.get(key);
  return valueCheck ? valueCheck(option.slice(eq + 1)) : true;
}

const pinnedPath = z.string().regex(/^(\/|[A-Za-z]:[\\/])[^\s"'`]*$/, "must be an absolute path without spaces or quotes");

/** Caller-given pinned ssh options (remote-terminal.md "Generic remote surface"): strict host checking against one known_hosts file and one dedicated identity. */
export const pinnedSshSchema = z.object({
  known_hosts_file: pinnedPath,
  host_key_alias: z.string().regex(hostPattern).optional(),
  identity_agent: pinnedPath.optional(),
  identity_file: pinnedPath.optional(),
  strict_host_key: z.literal(true).optional(),
}).strict().refine(value => (value.identity_agent === undefined) !== (value.identity_file === undefined),
  { message: "give exactly one of identity_agent and identity_file" });
export type PinnedSsh = z.infer<typeof pinnedSshSchema>;

/** 記録に残してよい接続情報。パスフレーズ本文は含めない。 */
export const remoteTargetSchema = z.object({
  host: z.string().regex(hostPattern),
  user: z.string().regex(/^(?!-)[A-Za-z0-9._@\\-]{1,128}$/).optional(),
  port: z.number().int().min(1).max(65535).optional(),
  identity_file: z.string().min(1).optional(),
  passphrase_env: z.string().regex(envNamePattern).optional(),
  ssh_options: z.array(z.string().refine(isAllowedSshOption, {
    message: "ssh_options only allows safe non-executing OpenSSH options (ProxyCommand, LocalCommand, PermitLocalCommand, KnownHostsCommand, Include, etc. are forbidden), and ProxyJump, User, Hostname and HostKeyAlias values without shell metacharacters",
  })).max(32).optional(),
  ssh: pinnedSshSchema.optional().describe("Pinned ssh: {known_hosts_file, host_key_alias?, identity_agent | identity_file, strict_host_key?: true} (absolute paths). Strict host checking against that file with that one identity, no user ssh config. Not combinable with identity_file, ssh_options, passphrase or passphrase_env. Needs Aiterm 0.70.101 on the other computer."),
  // Set only by Aiterm from a terminal binding (remote-terminal.md); never accepted from tool input.
  trusted_ref: z.string().uuid().optional(),
}).strict();
export type RemoteTarget = z.infer<typeof remoteTargetSchema>;

export const remoteInputSchema = remoteTargetSchema.omit({ trusted_ref: true }).extend({
  passphrase: z.string().min(1).optional(),
}).strict().refine((value) => !(value.passphrase && value.passphrase_env), {
  message: "passphrase and passphrase_env cannot be specified together",
});
export type RemoteInput = z.infer<typeof remoteInputSchema>;

/** The target a forward keeper holds a reverse forward to: always pinned, never interactive (the keeper is a detached process). */
export const forwardRemoteSchema = z.object({
  host: z.string().regex(hostPattern),
  user: z.string().regex(/^(?!-)[A-Za-z0-9._@\\-]{1,128}$/),
  port: z.number().int().min(1).max(65535).optional(),
  ssh: pinnedSshSchema,
}).strict();
/** `aiterm-remote install-key`: where to log in and which host key file to check; no identity (a password login). */
export const keyInstallPeerSchema = z.object({
  host: z.string().regex(hostPattern),
  user: z.string().regex(/^(?!-)[A-Za-z0-9._@\\-]{1,128}$/),
  port: z.number().int().min(1).max(65535).optional(),
  known_hosts_file: pinnedPath,
  host_key_alias: z.string().regex(hostPattern).optional(),
}).strict();
export const FORWARD_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** Parses a compacted tool argument; a failure is one readable line (REMOTE_INVALID: remote.host: ...), not a raw ZodError JSON array. */
export function parseCompactArgument<S extends z.ZodType>(schema: S, value: unknown, label: string): z.infer<S> {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  throw new Error(`REMOTE_INVALID: ${parsed.error.issues.map(issue => `${[label, ...issue.path.map(String)].join(".")}: ${issue.message}`).join("; ")}`);
}

export const remoteInputDescription =
  "SSH connection information for running with Aiterm on another machine. If only host is given, it is used as an ssh_config connection name. " +
  "Aiterm does not save or manage connection information. Because passphrase remains in conversation records, ssh-agent or passphrase_env (environment variable name) is recommended.";


const revision = (field: string) => z.string().regex(/^sha256:[0-9a-f]{64}$/,
  `terminal.${field} must be the sha256:<hex> revision the terminal registry returned with this binding; pass it unchanged`);

/** A credential owner's handle for a key; the value itself never travels in an argument. */
export const credentialHandleSchema = z.object({
  handle: z.string().uuid("credential.handle must be the handle (UUID) the terminal registry gave, unchanged"),
  revision: z.number().int().positive("credential.revision must be the handle's positive integer revision, unchanged").max(Number.MAX_SAFE_INTEGER),
}).strict();

/** The terminal's operating system as BellTeam registers it; Aiterm compares it with what the terminal really is (R20). */
export const terminalOsSchema = z.enum(["macos", "linux", "windows"]);

/** The launch tools' terminal target (remote-terminal.md "One launch path"). Copied unchanged from BellTeam terminals. */
export const terminalArgumentSchema = z.object({
  ref: z.string().uuid("terminal.ref must be the binding ref (UUID) the terminal registry gave for this terminal"),
  target: z.object({
    host: z.string().min(1, "terminal.target.host is required"),
    user: z.string().min(1, "terminal.target.user is required"),
    port: z.number().int().min(1).max(65535),
  }).strict(),
  os: terminalOsSchema.optional(),
  trustRevision: revision("trustRevision"),
  credentialRevision: revision("credentialRevision").optional(),
  credential: credentialHandleSchema.optional(),
  sudoCredential: credentialHandleSchema.optional(),
}).strict().superRefine((value, context) => {
  if ((value.credential === undefined) === (value.credentialRevision === undefined)) context.addIssue({ code: "custom",
    message: "terminal needs exactly one key source: credential {handle, revision} from the registry, or credentialRevision for a native key" });
});
export type TerminalArgument = z.infer<typeof terminalArgumentSchema>;

export const terminalArgumentDescription =
  "Run this seat on another computer (a registered terminal) over SSH. Value: exactly the terminal value your host system's terminal registry hands over, " +
  "{ref, target:{host,user,port}, os?, trustRevision, and credentialRevision or credential {handle, revision}}; copy it unchanged, never invent or edit it, never use a host name or ssh command instead. " +
  "Omit it to launch on this computer. Give cwd in the same call: the absolute project folder on that terminal in its own form (a POSIX path starting with / on macOS and Linux, a drive path like C:\\folder with backslashes on Windows). Never launch locally and then cd or ssh. " +
  "Never put tokens, passwords or other secrets in any argument, prompt or typed text; pass secret values only by name in env_vars. " +
  "After launch, use session_id alone for pty_send, pty_observe, pty_read, pty_key, claude_turn, agent_stop and pty_close; Aiterm routes them to the terminal. " +
  "Errors and next step: TERMINAL_INVALID = malformed value, missing/relative cwd (or one in the other system's form), or combined with remote: pass the registry's value unchanged with cwd. " +
  "TARGET_MISMATCH / BINDING_UNKNOWN = the value is not this terminal's binding: ask the terminal registry again. " +
  "HOST_TRUST_STALE / CREDENTIAL_REVISION_STALE = the binding changed: get the current value from the terminal registry and launch again. " +
  "HOST_KEY_MISMATCH / HOST_TRUST_MISSING = the terminal's host key is not the trusted one: the Owner must confirm the new host key; do not retry. " +
  "CREDENTIAL_REQUIRED / CREDENTIAL_NOT_LOADED = this terminal's key comes from a credential handle that the registry must load first; never paste a key anywhere. " +
  "AUTH_FAILED = the terminal refused the key. UNREACHABLE = the terminal is offline; try later. CONNECTION_REFUSED = the terminal refused the SSH connection (SSH may be off there); try later. " +
  "REMOTE_AITERM_TOO_OLD = update Aiterm on the terminal. CWD_UNAVAILABLE = the folder does not exist there; do not pick another folder. " +
  "SEAT_FORWARD_UNAVAILABLE = the seat's MCP route back to this computer is not ready (launch again later), or the seat MCP URLs are not http://127.0.0.1:<one port>/api/seat-mcp. All five harnesses run on a terminal; REMOTE_AITERM_TOO_OLD names the Aiterm version the harness needs there (claude-code 0.65.0, codex-cli 0.70.7, grok-cli / cursor-cli / antigravity-cli 0.70.9). TERMINAL_HARNESS_UNSUPPORTED = the harness name is none of the five. AGENT_LAUNCH_NOT_STARTED with _meta aiterm/launch_error code AGENT_AUTH_REQUIRED = the CLI on the terminal is not logged in; the Owner logs it in there, then launch again. " +
  "TERMINAL_OS_MISMATCH = the terminal is not the operating system os says: the registry's os is wrong or the binding points at another machine; ask the terminal registry, do not retry. " +
  "TERMINAL_PLATFORM_UNSUPPORTED = the terminal is not a macOS, Linux or Windows system, so it cannot run seats.";
