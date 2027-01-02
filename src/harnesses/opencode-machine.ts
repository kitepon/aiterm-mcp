// The opencode-machine harness: OpenCode run as one resident `opencode acp` under the shared acp-machine-host.
// Contract: docs/architecture/opencode-machine-adapter.md.
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { agentEventPath, agentLineageFields, callerFilePath, createEmpty0600, writeAgentMetadata, writeText0600,
  type AgentLineageContext, type AgentMetadata, type InitialPromptState } from "../agent-shared.js";
import { createInterface } from "node:readline";
import { resolveAcpChildSpawn } from "../acp-machine-host.js";
import type { AgentAuthPane, AgentAuthPlan, AgentAuthStatus } from "../agent-auth.js";
import { AitermError } from "../errors.js";
import { catalogUnavailable, checkedCatalog, type AgentModelCatalog } from "../model-catalog.js";
import { runAgentControlCommand } from "../agent-resolver.js";
import { launchEnvValue } from "../private-env.js";
import { acpConfigValue, acpTurnFailure, type AcpAdapter, type AcpConfigOption } from "./acp-seat.js";
import { assertCallerEnv, checkCallerInput, readCallerText, stdioEnvRefs, writeCallerJson, type CallerServer } from "./caller-mcp.js";

/** The names OpenCode reads a Google API key from. A seat gets one only when its env_vars name it. */
export const OPENCODE_GOOGLE_KEY_ENV = ["GOOGLE_GENERATIVE_AI_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY"] as const;

/** OpenCode's data directory (conversations and sign-ins), shared by the seats of one OS user. */
export function openCodeDataDir(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(env.XDG_DATA_HOME || path.join(env.HOME || os.homedir(), ".local", "share"), "opencode");
}

export function createOpenCodeAgentMetadata(name: string, cwd: string | null, initial: InitialPromptState, writeScope: string | undefined,
  lineage: AgentLineageContext): AgentMetadata {
  const launchId = randomBytes(16).toString("hex");
  const meta: AgentMetadata = { kind: "opencode", aiterm_session: name, launch_id: launchId, event_file: agentEventPath(name, launchId),
    created_at: new Date().toISOString(), cwd, vendor_session_id: null, initial_prompt: initial, hook_route: "opencode_acp_stream", ...agentLineageFields(lineage),
    ...(writeScope ? { write_scope: writeScope } : {}), node_platform: process.platform };
  createEmpty0600(meta.event_file);
  writeAgentMetadata(meta);
  return meta;
}

export function checkOpenCodeProviders(providers: readonly string[]): string[] {
  if (providers.length === 0 || providers.some(id => !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id)))
    throw new AitermError("allowed_providers must be a non-empty list of OpenCode provider IDs", 2);
  return [...new Set(providers)];
}

/** The project instruction files a seat without project settings would miss: up to home when under it, else up to the project root. */
export function projectInstructionFiles(cwd: string, home = os.homedir(), paths: typeof path.posix = path,
  exists: (file: string) => boolean = fs.existsSync): string[] {
  const repository = (dir: string): string | null => exists(paths.join(dir, ".git")) ? dir
    : paths.dirname(dir) === dir ? null : repository(paths.dirname(dir));
  const start = paths.resolve(cwd), fromHome = paths.relative(home, start);
  // On Windows another drive comes back absolute, and paths that differ only in letter case are the same folder.
  const underHome = !paths.isAbsolute(fromHome) && fromHome.split(paths.sep)[0] !== "..";
  const stop = underHome ? home : repository(start) ?? start;
  const files: string[] = [];
  for (let dir = start; ; dir = paths.dirname(dir)) {
    const found = ["AGENTS.md", "CLAUDE.md"].map(name => paths.join(dir, name)).find(file => exists(file));
    if (found) files.push(found);
    if (paths.relative(stop, dir) === "" || paths.dirname(dir) === dir) return files;
  }
}

/** The environment every OpenCode child of Aiterm gets (seat, sign-in and model list alike). */
export function openCodeChildEnv(providers: readonly string[] | undefined, readOnlyCwd: string | null = null): Record<string, string> {
  // opencode_api: through OpenCode's own API, `execute` can save a project start command and create a worktree that runs it.
  const rule = readOnlyCwd ? "deny" : "ask", permission = { edit: rule, bash: rule, opencode_api: rule };
  return {
    OPENCODE_CONFIG_CONTENT: JSON.stringify({ ...(providers ? { enabled_providers: providers } : {}), permission,
      // An agent's own allow rules outrank `permission`; a policy deny outranks them.
      ...(readOnlyCwd ? { policies: ["edit:*", "shell:*", "opencode_api:*"].map(resource => ({ action: "tool.use", effect: "deny", resource })),
        instructions: projectInstructionFiles(readOnlyCwd) } : {}) }),
    // A project's own MCP commands, plugins and policies are outside both denies. OpenCode reads the first name first.
    ...(readOnlyCwd ? { OPENCODE_CONFIG_PROJECT_DISABLE: "1", OPENCODE_DISABLE_PROJECT_CONFIG: "1" } : {}),
    OPENCODE_DISABLE_AUTOUPDATE: "1",
    // The free models need no sign-in and would send the conversation to other vendors.
    OPENCODE_DISABLE_FREE_MODELS: "1",
  };
}

export function checkOpenCodeCallerInput(prompt: string | null | undefined, mcp: unknown): CallerServer[] {
  return checkCallerInput("OPENCODE", prompt, mcp);
}

/** ACP `mcpServers` entries. Secrets stay references: the host expands headers, and a stdio server inherits the seat's environment. */
export function openCodeCallerMcpServers(servers: CallerServer[]): Array<Record<string, unknown>> {
  return servers.map(server => {
    if (server.transport === "stdio") {
      const inherited = new Set(stdioEnvRefs(server));
      return { name: server.name, command: server.command, args: server.args,
        env: Object.entries(server.env).filter(([name]) => !inherited.has(name)).map(([name, value]) => ({ name, value })) };
    }
    const bearer = server.headers.find(header => header.kind === "bearer");
    return { type: "http", name: server.name, url: server.url,
      headers: server.headers.filter(header => header.kind !== "bearer")
        .map(header => ({ name: header.name, value: header.kind === "env" ? `\${${header.value}}` : header.value })),
      ...(bearer ? { bearer_token_env_var: bearer.value } : {}) };
  });
}

export function writeOpenCodeCallerFiles(meta: AgentMetadata, prompt: string | null, mcp: Record<string, unknown> | null,
  valueOf: (name: string) => string | undefined): void {
  const servers = checkOpenCodeCallerInput(prompt, mcp);
  assertCallerEnv("OPENCODE", servers, valueOf);
  if (prompt !== null) {
    const file = callerFilePath("opencode", "opencode_caller_prompt_file", meta.aiterm_session);
    writeText0600(file, prompt);
    meta.opencode_caller_prompt_file = file;
  }
  if (mcp !== null) {
    const file = callerFilePath("opencode", "opencode_caller_mcp_file", meta.aiterm_session);
    writeCallerJson(file, openCodeCallerMcpServers(servers));
    meta.opencode_caller_mcp_file = file;
  }
}

function callerServers(meta: AgentMetadata): Array<Record<string, unknown>> | null {
  if (!meta.opencode_caller_mcp_file) return null;
  try { return JSON.parse(fs.readFileSync(meta.opencode_caller_mcp_file, "utf8")) as Array<Record<string, unknown>>; }
  catch { throw new AitermError("AGENT_CALLER_MCP_INVALID: Cannot read the OpenCode caller MCP settings", 2); }
}

export const openCodeAcp: AcpAdapter = {
  harness: "opencode-machine",
  goal: { command: "/goal", meta: "opencode/goal" },
  host({ bin, model, effort, prompt, meta, readOnly }) {
    const caller = prompt && meta.opencode_caller_prompt_file ? readCallerText(meta.opencode_caller_prompt_file) : null;
    const named = new Set(meta.opencode_env_vars ?? []);
    return {
      childArgv: [bin, "acp"],
      childEnv: openCodeChildEnv(meta.opencode_providers, readOnly ? meta.cwd ?? process.cwd() : null),
      childEnvUnset: OPENCODE_GOOGLE_KEY_ENV.filter(name => !named.has(name)),
      initialModel: model,
      confirmModel: true,
      initialMode: readOnly ? "plan" : null,
      initialConfigs: effort ? [{ configId: "effort", value: effort }] : [],
      steerCall: "_session/steering",
      mcpServers: callerServers(meta),
      prompt: caller ? `${caller}\n\n${prompt}` : prompt,
    };
  },
  async configure({ model, effort }, seat) {
    if (!seat.idle()) return null;
    let options: AcpConfigOption[] | null = null;
    for (const [configId, value] of [["model", model], ["effort", effort]] as const) {
      if (value === null) continue;
      options = await seat.call({ subtype: "set_config_option", configId, value });
      if (acpConfigValue(options, configId) !== value)
        throw new AitermError(`OPENCODE_ACP_CONFIG_UNCONFIRMED: Could not confirm ${configId}=${value} from OpenCode.`, 2);
    }
    const observed = acpConfigValue(options, "model");
    return { model: observed, ...(observed ? { readback: { model: observed, reasoning_effort: acpConfigValue(options, "effort") } } : {}) };
  },
  turnReader(_meta, cursor) {
    let replyLine = "";
    return {
      line(line) { if (line.includes('"error"')) replyLine = line; },
      ended(completed) {
        if (!completed.is_error || completed.transport_error) return null;
        let reply: { id?: unknown; method?: unknown; error?: Parameters<typeof classifyOpenCodeError>[0] } | null = null;
        try { reply = JSON.parse(replyLine); } catch { /* not a reply */ }
        if (!reply?.error || reply.method !== undefined || reply.id !== completed.rpc_id) return null;
        const { category, reason } = classifyOpenCodeError(reply.error);
        return { failure: { ...acpTurnFailure(category, cursor ?? 0, completed), reason },
          ...(category === "rate_limited" ? { outcome: category, rate_limit: completed.error, error: null, error_kind: null } : {}) };
      },
    };
  },
  openFailure(error) {
    const { reason } = classifyOpenCodeError(error as Parameters<typeof classifyOpenCodeError>[0]);
    return reason === "provider_unavailable" || reason === "sign_in_required" ? reason : null;
  },
};

export type OpenCodeFailureReason = "provider_unavailable" | "sign_in_required" | "plan_not_eligible" | "allowance_used" | "quota_used" | "rate_limit";
export interface OpenCodeFailure { category: "auth_required" | "rate_limited" | "error"; reason: OpenCodeFailureReason | null }

/** The JSON-RPC error of a session/prompt or session/new reply -> what the caller branches on. */
export function classifyOpenCodeError(error: { code?: unknown; message?: unknown; data?: unknown } | null | undefined): OpenCodeFailure {
  const data = (error?.data ?? {}) as { errorName?: unknown; message?: unknown };
  const text = [error?.message, data.message].filter(value => typeof value === "string").join(" ");
  // The host's sanitized open error carries errorName at the top level, a prompt reply under data.
  const errorName = data.errorName ?? (error as { errorName?: unknown } | null | undefined)?.errorName;
  if (errorName === "CatalogNotReady") return { category: "error", reason: "provider_unavailable" };
  if (error?.code === -32000) return { category: "auth_required", reason: "sign_in_required" };
  if (error?.code === -32003) {
    // Google AI plan's own wording (OpenCode 2.7.0, provider/google-ai-plan.ts).
    if (/doesn't have an eligible/i.test(text)) return { category: "rate_limited", reason: "plan_not_eligible" };
    if (/reached your monthly .*?allowance/i.test(text)) return { category: "rate_limited", reason: "allowance_used" };
    return { category: "rate_limited", reason: "quota_used" };
  }
  if (errorName === "provider.rate-limit") return { category: "rate_limited", reason: "rate_limit" };
  return { category: "error", reason: null };
}

// With no free inotify instance OpenCode's config watcher blocks `acp` and `auth list` for good. Not set on seats: without
// the watcher a running seat does not see an edited AGENTS.md (2.7.0).
const OPENCODE_NO_WATCHER = { OPENCODE_DISABLE_FILEWATCHER: "1" };

/** The environment of a sign-in or model-list child: a Google key only when the caller named it. */
export function openCodeControlEnv(providers: readonly string[] | undefined, envNames: readonly string[], base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base, ...openCodeChildEnv(providers), ...OPENCODE_NO_WATCHER };
  for (const name of OPENCODE_GOOGLE_KEY_ENV) delete env[name];
  for (const name of envNames) {
    const value = launchEnvValue(name, base);
    if (value !== undefined) env[name] = value;
  }
  return env;
}

// ---- Sign-in (`agent_auth`). Without --standalone `auth` would leave a background service.
export function openCodeAuthPlan(provider: string, envNames: readonly string[]): AgentAuthPlan & { unset: string[] } {
  return { args: ["auth", "login", provider, "--standalone"], env: Object.entries({ ...openCodeChildEnv([provider]), ...OPENCODE_NO_WATCHER }) as [string, string][],
    unset: OPENCODE_GOOGLE_KEY_ENV.filter(name => !envNames.includes(name)) };
}

/** Reads `auth list --standalone`: a saved sign-in or a named key, not that the provider still accepts it. */
export function parseOpenCodeAuthList(stdout: string, provider: string): AgentAuthStatus {
  let rows: unknown;
  try { rows = JSON.parse(stdout); } catch { rows = null; }
  if (!Array.isArray(rows)) return { status: "failed", message: "Cannot read the OpenCode sign-in list" };
  return rows.some(row => row?.id === provider && Array.isArray(row.connections) && row.connections.length > 0)
    ? { status: "authenticated", message: null }
    : { status: "unauthenticated", message: `OpenCode has no saved sign-in for ${provider}` };
}

const openCodeAuthList = (bin: string, cwd: string, env: NodeJS.ProcessEnv, provider: string, envNames: readonly string[]) =>
  runAgentControlCommand(bin, ["auth", "list", "--standalone", "--format", "json"],
    { kind: "opencode", cwd, env: openCodeControlEnv([provider], envNames, env), timeout: 30000, maxBuffer: 1024 * 1024, windowsHide: true });

/** `auth logout` asks which sign-in when it is not named, so every saved one of the provider is named. Keys from the environment stay. */
export async function openCodeLogout(bin: string, cwd: string, env: NodeJS.ProcessEnv, provider: string): ReturnType<typeof runAgentControlCommand> {
  let ran = await openCodeAuthList(bin, cwd, env, provider, []);
  if (ran.error || ran.status !== 0) return ran;
  let rows: Array<{ id?: unknown; connections?: Array<{ type?: unknown; id?: unknown }> }> = [];
  try { rows = JSON.parse(ran.stdout); } catch { /* the status check after this says so */ }
  const saved = Array.isArray(rows) ? rows.find(row => row?.id === provider)?.connections?.filter(connection => connection.type === "credential") ?? [] : [];
  for (const { id } of saved) {
    if (typeof id !== "string") continue;
    ran = await runAgentControlCommand(bin, ["auth", "logout", provider, id, "--standalone"],
      { kind: "opencode", cwd, env: openCodeControlEnv([provider], [], env), timeout: 30000, maxBuffer: 64 * 1024, windowsHide: true });
    if (ran.error || ran.status !== 0) return ran;
  }
  return ran;
}

export async function openCodeAuthStatus(bin: string, cwd: string, env: NodeJS.ProcessEnv, provider: string, envNames: readonly string[]): Promise<AgentAuthStatus> {
  const listed = await openCodeAuthList(bin, cwd, env, provider, envNames);
  if (listed.error || listed.status !== 0) return { status: "failed", message: "Cannot confirm the OpenCode sign-in status" };
  return parseOpenCodeAuthList(listed.stdout, provider);
}

export function openCodeAuthPane(screen: string): AgentAuthPane {
  const url = /https:\/\/[^\s│]+/g;
  // The terms notice also carries a link; the sign-in address is the OAuth authorization request.
  const link = [...screen.matchAll(url)].map(match => match[0]).find(value => /[?&]redirect_uri=/.test(value)) ?? null;
  const input = /paste the URL it was redirected to|Paste the authorization code|Enter your .*API key/i.test(screen);
  const redirect = [...screen.matchAll(/paste the URL it was redirected to/gi)].at(-1);
  // OpenCode asks again under its own "■" line when it rejects an address; the count tells one asking from the next.
  const rejected = [...screen.matchAll(/^■\s+(.+)$/gm)].map(match => match[1]!.trim());
  const message = redirect ? `${rejected.length ? `OpenCode: ${rejected.at(-1)}. ` : ""}Open the sign-in address. If the browser then stops at an address it cannot open, paste that whole address here.`
    : input ? "Open the sign-in address. Then send what the official CLI asks for with action:\"input\"." : null;
  const base: AgentAuthPane = { url: link, user_code: null, input_required: input, message };
  if (!redirect) return base;
  // Only an untouched field takes `respond`: once something is typed, the same prompt stays on screen.
  const empty = screen.slice(redirect.index).split("\n").slice(1).every(line => /^[\s│└—_]*$/.test(line));
  return { ...base, native_input: { kind: "authorization_code", empty },
    ...(empty ? { ui: { stage: "paste_code" as const, title: rejected.length ? `OpenCode sign-in address (try ${rejected.length + 1})` : "OpenCode sign-in address", message: message!, input: "authorization_code" as const, choices: [] } } : {}) };
}

// ---- Model list and the check before a fuel replacement: one disposable ACP session, deleted afterwards. No prompt is sent.
type Option = { id?: unknown; currentValue?: unknown; options?: Array<{ value: string; name?: string }> };
type Reply = { id?: unknown; result?: { sessionId?: string; agentInfo?: { version?: string }; configOptions?: Option[] };
  error?: { code?: unknown; message?: unknown; data?: unknown } };

async function probeOpenCode<T>(bin: string, cwd: string, providers: readonly string[] | undefined, envNames: readonly string[],
  read: (session: NonNullable<Reply["result"]>, set: (configId: string, value: string) => Promise<Reply>, version: string | null) => Promise<T>): Promise<T> {
  const env = openCodeControlEnv(providers, envNames);
  const target = resolveAcpChildSpawn(bin, ["acp"]);
  // Detached, so that it outlives a caller that is killed and still ends what it started.
  const reaper = fileURLToPath(new URL("./opencode-probe-reaper.js", import.meta.url));
  const child = spawn(process.execPath, [reaper, target.command, ...target.args], { cwd, env, detached: true, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  const closed = new Promise<void>(resolve => child.once("close", () => resolve()));
  let errorOutput = "";
  const redact = (output: string) => [...OPENCODE_GOOGLE_KEY_ENV, ...envNames].map(name => env[name])
    .reduce<string>((text, secret) => secret ? text.replaceAll(secret, "[redacted]") : text, output);
  // Redacted before the cut: a key cut in half no longer matches.
  child.stderr.on("data", (chunk: Buffer) => { errorOutput = redact(errorOutput + chunk.toString("utf8")).slice(-2000); });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const replies = lines[Symbol.asyncIterator]();
  child.on("error", () => lines.close());
  child.stdin.on("error", () => lines.close());
  const stop = () => { child.stdin.destroy(); lines.close(); };
  // Below the 60 s at which an MCP client gives up (counting from earlier), so this error still reaches it.
  const timer = setTimeout(stop, 50_000);
  let id = 0;
  const call = async (method: string, params: object): Promise<Reply> => {
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) + "\n");
    for (;;) {
      const line = await replies.next();
      if (line.done) {
        const shown = errorOutput.trim();
        throw catalogUnavailable("OpenCode", `opencode acp stopped answering at ${method}${shown ? `; its error output: ${shown}` : ""}`);
      }
      const reply = JSON.parse(line.value) as Reply;
      if (reply.id === id && (reply.result !== undefined || reply.error !== undefined)) return reply;
    }
  };
  const refused = (reply: Reply) => {
    const { reason } = classifyOpenCodeError(reply.error);
    return `${reason ? `reason=${reason} ` : ""}${String(reply.error?.message ?? "refused")}`;
  };
  try {
    const initialized = await call("initialize", { protocolVersion: 1, clientCapabilities: {} });
    if (initialized.error) throw catalogUnavailable("OpenCode", refused(initialized));
    const opened = await call("session/new", { cwd, mcpServers: [] });
    const sessionId = opened.result?.sessionId;
    if (!sessionId) throw catalogUnavailable("OpenCode", refused(opened));
    try {
      return await read(opened.result!, async (configId, value) => {
        const reply = await call("session/set_config_option", { sessionId, configId, value });
        if (reply.error) throw new AitermError(`OpenCode refused ${configId}=${value}: ${refused(reply)}`, 2);
        return reply;
      }, initialized.result?.agentInfo?.version ?? null);
    } finally {
      await call("session/delete", { sessionId }).catch(() => {});
    }
  } finally {
    child.stdin.end();
    await closed;
    clearTimeout(timer);
    lines.close();
  }
}

const optionOf = (options: Option[] | undefined, id: string) => options?.find(option => option.id === id);
const currentOf = (options: Option[] | undefined, id: string): string | null => {
  const value = optionOf(options, id)?.currentValue;
  return typeof value === "string" ? value : null;
};

export function openCodeModelChoices(bin: string, cwd: string, providers: readonly string[] | undefined, envNames: readonly string[]): Promise<AgentModelCatalog> {
  return probeOpenCode(bin, cwd, providers, envNames, async (session, set, version) => {
    const models: AgentModelCatalog["models"] = [];
    for (const model of optionOf(session.configOptions, "model")?.options ?? []) {
      // Effort levels are listed for the selected model only.
      const state = (await set("model", model.value)).result?.configOptions;
      const efforts = optionOf(state, "effort")?.options?.map(option => option.value) ?? [];
      const level = currentOf(state, "effort");
      models.push({ id: model.value, display_name: model.name ?? null, efforts,
        default_effort: level !== null && efforts.includes(level) ? level : null, hidden: false, fast: false });
    }
    return checkedCatalog("OpenCode", { source: "opencode acp", harness_version: version,
      default_model: currentOf(session.configOptions, "model"), models, adapter_efforts: {} });
  });
}

export function assertOpenCodeOffers(bin: string, cwd: string, providers: readonly string[], envNames: readonly string[],
  model: string, effort: string | null): Promise<void> {
  return probeOpenCode(bin, cwd, providers, envNames, async (_session, set) => {
    const state = (await set("model", model)).result?.configOptions;
    if (currentOf(state, "model") !== model) throw new AitermError(`OpenCode does not offer model=${model}`, 2);
    if (effort) await set("effort", effort);
  });
}
