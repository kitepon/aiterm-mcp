// Caller launch fields (launch-identity-input.md "Caller launch fields") shared by codex, grok, cursor and antigravity:
// one reading of `mcp_config` and the checks that decide, before any seat exists, whether a harness can carry it.
import * as fs from "node:fs";
import * as path from "node:path";
import { AitermError } from "../errors.js";
import { writeJson0600 } from "../agent-shared.js";

export type CallerLabel = "CODEX" | "GROK" | "CURSOR" | "ANTIGRAVITY" | "OPENCODE";
/** `bearer`: Authorization 'Bearer ${NAME}'. `env`: a header whose whole value is '${NAME}'. `literal`: the value as written. */
export interface CallerHeader { name: string; kind: "bearer" | "env" | "literal"; value: string }
/** `approve`: Codex only, its tools run without an approval (launch-identity-input.md "Pre-approved caller servers"). */
export interface CallerHttpServer { transport: "http"; name: string; url: string; headers: CallerHeader[]; replace: boolean; approve?: true }
/** An env value is a literal or exactly `${NAME}` with the key equal to NAME (a harness that forwards by name, Codex, can carry no other). */
export interface CallerStdioServer { transport: "stdio"; name: string; command: string; args: string[]; env: Record<string, string>; replace: boolean; approve?: true }
export type CallerServer = CallerHttpServer | CallerStdioServer;

// The text travels in one argv element (Linux caps one at 128 KiB) or the typed first prompt.
export const CALLER_PROMPT_MAX = 64 * 1024;
const MCP_SERVER_NAME = /^[A-Za-z0-9_-]{1,64}$/;
const HEADER_NAME = /^[A-Za-z0-9-]{1,128}$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
// Names every seat has whatever env_vars says (core.ts agentEnvEntries), known before the seat exists.
const SEAT_ENV_NAMES = new Set(["AITERM_SESSION_ID", "AITERM_AGENT_SESSION_ID", "AITERM_AGENT_LAUNCH_ID"]);

/** `mcp_config` -> servers. Refuses (<LABEL>_MCP_CONFIG_UNSUPPORTED) what every harness cannot say alike: an http server with
 * env-named headers, or a stdio server (`command`) whose env values are literals or `${NAME}` of the same name. */
export function parseCallerMcp(mcp: unknown, label: CallerLabel): CallerServer[] {
  const refuse = (message: string): never => { throw new AitermError(`${label}_MCP_CONFIG_UNSUPPORTED: ${message}`, 2); };
  const servers = (mcp as { mcpServers?: unknown } | null)?.mcpServers;
  if (!mcp || typeof mcp !== "object" || Object.keys(mcp).some(key => key !== "mcpServers") || !servers || typeof servers !== "object" || Array.isArray(servers))
    return refuse("mcp_config must be {mcpServers: {...}}");
  return Object.entries(servers as Record<string, unknown>).map(([name, server]) => {
    if (!MCP_SERVER_NAME.test(name)) return refuse(`server name '${name}' must be letters, digits, '_' or '-'`);
    const spec = server as { type?: unknown; url?: unknown; headers?: unknown; command?: unknown; args?: unknown; env?: unknown; replace?: unknown; approve?: unknown } | null;
    if (!spec || typeof spec !== "object" || Array.isArray(spec)) return refuse(`server '${name}' must be an object`);
    if (spec.command !== undefined && spec.url !== undefined) return refuse(`server '${name}' has both command and url`);
    const stdio = spec.command !== undefined;
    const allowed = [...(stdio ? ["type", "command", "args", "env"] : ["type", "url", "headers"]), ...(label === "CODEX" ? ["approve"] : []), "replace"];
    if (Object.keys(spec).some(key => !allowed.includes(key))) return refuse(`server '${name}' may only have ${allowed.slice(0, -1).join(", ")} and replace`);
    if (spec.approve !== undefined && typeof spec.approve !== "boolean") return refuse(`server '${name}': approve must be true or false`);
    const approve = spec.approve === true ? { approve: true as const } : {};
    if (spec.replace !== undefined && typeof spec.replace !== "boolean") return refuse(`server '${name}': replace must be true or false`);
    const transport = stdio ? "stdio" : "http";
    if (spec.type !== undefined && spec.type !== transport) return refuse(`server '${name}': type must be '${transport}' or omitted (got '${String(spec.type)}')`);
    const replace = spec.replace === true;
    if (stdio) {
      const { command, args = [], env = {} } = spec;
      if (typeof command !== "string" || !command.trim()) return refuse(`server '${name}': command must be a non-empty string`);
      if (!Array.isArray(args) || !args.every(arg => typeof arg === "string")) return refuse(`server '${name}': args must be an array of strings`);
      if ([command, ...args as string[]].some(text => text.includes("${"))) return refuse(`server '${name}': command and args take no \${NAME}; pass values through env`);
      if (!env || typeof env !== "object" || Array.isArray(env)) return refuse(`server '${name}': env must be an object`);
      for (const [key, value] of Object.entries(env)) {
        if (!ENV_NAME.test(key) || typeof value !== "string") return refuse(`server '${name}': env '${key}' must be an environment variable name with a string value`);
        if (value.includes("${") && value !== `\${${key}}`) return refuse(`server '${name}': env '${key}' must be a literal or exactly \${${key}} (same name)`);
      }
      return { transport: "stdio", name, command, args: args as string[], env: env as Record<string, string>, replace, ...approve };
    }
    let url: URL | null = null;
    try { url = typeof spec.url === "string" ? new URL(spec.url) : null; } catch { /* refused below */ }
    if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) return refuse(`server '${name}': url must be an http(s) URL`);
    if (spec.headers !== undefined && (!spec.headers || typeof spec.headers !== "object" || Array.isArray(spec.headers))) return refuse(`server '${name}': headers must be an object`);
    const seen = new Set<string>();
    const headers = Object.entries((spec.headers ?? {}) as Record<string, unknown>).map(([header, value]): CallerHeader => {
      if (!HEADER_NAME.test(header) || typeof value !== "string") return refuse(`server '${name}': header '${header}' must be a plain name with a string value`);
      if (seen.has(header.toLowerCase())) return refuse(`server '${name}': header '${header}' is given twice`);
      seen.add(header.toLowerCase());
      const bearer = header.toLowerCase() === "authorization" ? /^Bearer \$\{([^}]*)\}$/.exec(value)?.[1] : undefined;
      const whole = /^\$\{([^}]*)\}$/.exec(value)?.[1];
      if (bearer !== undefined || whole !== undefined) {
        const envName = (bearer ?? whole)!;
        if (!ENV_NAME.test(envName)) return refuse(`server '${name}': header '${header}' names an invalid environment variable`);
        return { name: header, kind: bearer !== undefined ? "bearer" : "env", value: envName };
      }
      if (value.includes("${")) return refuse(`server '${name}': header '${header}' mixes text with \${NAME}; only the whole value or 'Bearer \${NAME}' can be given`);
      return { name: header, kind: "literal", value };
    });
    return { transport: "http", name, url: spec.url as string, headers, replace, ...approve };
  });
}

/** The `approve` key, refused from the arguments alone for a local and a terminal launch. True when any entry has it. */
export function checkCallerApprove(mcp: unknown, harness: string, writeScope: string | null | undefined): boolean {
  const entries = Object.entries((mcp as { mcpServers?: Record<string, { approve?: unknown } | null> } | null)?.mcpServers ?? {})
    .filter(([, server]) => server?.approve !== undefined);
  for (const [name, server] of entries) {
    if (harness !== "codex-cli" && harness !== "codex-machine") throw new AitermError(`mcp_config server '${name}': approve can only be used with the codex-cli and codex-machine harnesses. Remove it`, 2);
    if (typeof server!.approve !== "boolean") throw new AitermError(`CODEX_MCP_CONFIG_UNSUPPORTED: server '${name}': approve must be true or false`, 2);
    if (server!.approve && writeScope === "read-only") throw new AitermError(`mcp_config server '${name}': approve:true cannot be specified for a read-only seat.`, 2);
  }
  return entries.length > 0;
}

/** The text and servers of a caller input, or the refusal. `null` mcp -> no servers. */
export function checkCallerInput(label: CallerLabel, prompt: string | null | undefined, mcp: unknown): CallerServer[] {
  if (prompt != null && (!prompt.trim() || Buffer.byteLength(prompt, "utf8") > CALLER_PROMPT_MAX))
    throw new AitermError(`append_system_prompt must be non-empty and at most 64 KiB for ${label.toLowerCase()}`, 2);
  return mcp == null ? [] : parseCallerMcp(mcp, label);
}

/** The env names a stdio server takes from the seat (its `${NAME}` values). */
export function stdioEnvRefs(server: CallerStdioServer): string[] {
  return Object.entries(server.env).filter(([key, value]) => value === `\${${key}}`).map(([key]) => key);
}

/** Every `${NAME}` the servers name (headers, stdio env) must have a non-empty value at launch, or the seat would start with an empty secret. */
export function assertCallerEnv(label: CallerLabel, servers: CallerServer[], valueOf: (name: string) => string | undefined, preStart = false): void {
  for (const server of servers) {
    const refs = server.transport === "stdio" ? stdioEnvRefs(server).map(name => [`env '${name}'`, name] as const)
      : server.headers.filter(header => header.kind !== "literal").map(header => [`header '${header.name}'`, header.value] as const);
    for (const [where, name] of refs) {
      const value = valueOf(name);
      // A header keeps its earlier rule (only an unset name is refused); a stdio reference also refuses an empty value.
      const missing = value === undefined || (server.transport === "stdio" && value === "");
      if (missing && !(preStart && SEAT_ENV_NAMES.has(name)))
        throw new AitermError(`${label}_MCP_ENV_UNAVAILABLE: ${where} of server '${server.name}' uses \${${name}}, which has no value at launch; list ${name} in env_vars`, 2);
    }
  }
}

/** The stdio env with every `${NAME}` replaced by the seat's value (for a harness that does not expand them). */
export function resolveStdioEnv(label: CallerLabel, server: CallerStdioServer, valueOf: (name: string) => string | undefined): Record<string, string> {
  const refs = new Set(stdioEnvRefs(server));
  return Object.fromEntries(Object.entries(server.env).map(([key, literal]) => {
    if (!refs.has(key)) return [key, literal];
    const value = valueOf(key);
    if (value === undefined || value === "") throw new AitermError(`${label}_MCP_ENV_UNAVAILABLE: \${${key}} has no value at launch`, 2);
    return [key, value];
  }));
}

/** The header value with every `${NAME}` replaced by the seat's value (for a harness that does not expand them). */
export function resolveCallerHeader(label: CallerLabel, header: CallerHeader, valueOf: (name: string) => string | undefined): string {
  if (header.kind === "literal") return header.value;
  const value = valueOf(header.value);
  if (value === undefined || value === "") throw new AitermError(`${label}_MCP_ENV_UNAVAILABLE: \${${header.value}} has no value at launch`, 2);
  return header.kind === "bearer" ? `Bearer ${value}` : value;
}

/** 0600 file inside a seat folder (created 0700) of Aiterm's launch state. */
export function writeCallerJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeJson0600(file, value);
}

export function readCallerText(file: string | undefined): string | null {
  return file ? fs.readFileSync(file, "utf8") : null;
}

// ---------------------------------------------------------------- Caller name precedence (launch-identity-input.md)
export interface CallerMcpPrecedence { dropped: string[]; replaced: string[] }

/**
 * The caller config the seat gets: an entry whose name the seat's own harness config defines is dropped unless it says
 * `replace: true`. `httpOnly`: own http servers that no stdio entry can replace (Codex refuses `command` + `url` in one
 * table), so such an entry is dropped too. Not a refusal: the seat launches with the rest. Throws only on a `replace` that is not a boolean.
 */
export function applyCallerPrecedence(mcp: Record<string, unknown>, own: ReadonlySet<string>, httpOnly: ReadonlySet<string> = new Set()): { config: Record<string, unknown>; precedence: CallerMcpPrecedence } {
  const servers = (mcp.mcpServers ?? {}) as Record<string, unknown>;
  const kept: Record<string, unknown> = {};
  const precedence: CallerMcpPrecedence = { dropped: [], replaced: [] };
  for (const [name, server] of Object.entries(servers)) {
    const replace = (server as { replace?: unknown } | null)?.replace;
    if (replace !== undefined && typeof replace !== "boolean") throw new AitermError(`mcp_config server '${name}': replace must be true or false`, 2);
    const stdioOverHttp = httpOnly.has(name) && (server as { command?: unknown } | null)?.command !== undefined;
    const wins = !own.has(name) || (replace === true && !stdioOverHttp);
    if (own.has(name)) (wins ? precedence.replaced : precedence.dropped).push(name);
    if (wins) kept[name] = server;
  }
  return { config: { ...mcp, mcpServers: kept }, precedence };
}

/**
 * The server set a Claude or Codex seat resumes with (launch-identity-input.md "Resume and caller servers"): the saved names, each
 * taking the caller's new definition when the caller gives it. A name the seat does not have is not added and is listed as dropped.
 * `httpOnly` as in applyCallerPrecedence.
 */
export function mergeResumeCallerServers(saved: Record<string, unknown>, given: Record<string, unknown>,
  dropped: readonly string[], httpOnly: ReadonlySet<string> = new Set()): { servers: Record<string, unknown>; dropped: string[] } {
  const gone = new Set(dropped);
  const kept: [string, unknown][] = [];
  for (const [name, server] of Object.entries(saved)) {
    if (!Object.hasOwn(given, name)) {
      // This launch numbers AITERM_MCP_HEADER_n anew: an old reference would get another server's secret.
      if (/\$\{AITERM_MCP_HEADER_\d+\}/.test(JSON.stringify(server)))
        throw new AitermError(`AGENT_RESUME_CONFLICT: Saved MCP server '${name}' uses a forwarded header value; give it again in mcp_config.`, 2);
      kept.push([name, server]);
    } else if (httpOnly.has(name) && (given[name] as { command?: unknown } | null)?.command !== undefined) gone.add(name);
    else kept.push([name, given[name]]);
  }
  for (const name of Object.keys(given)) if (!Object.hasOwn(saved, name)) gone.add(name);
  return { servers: Object.fromEntries(kept), dropped: [...gone] };
}

/** The same config with every `replace` key removed (for a harness file that takes only its own keys). */
export function withoutReplaceKeys(mcp: Record<string, unknown>): Record<string, unknown> {
  const servers = (mcp.mcpServers ?? {}) as Record<string, unknown>;
  return { ...mcp, mcpServers: Object.fromEntries(Object.entries(servers).map(([name, server]) => {
    if (!server || typeof server !== "object" || Array.isArray(server)) return [name, server];
    const { replace: _replace, ...rest } = server as Record<string, unknown>;
    return [name, rest];
  })) };
}

/** Keys of `mcpServers` in a JSON file (Claude, Antigravity); a missing or unreadable file names nothing. */
export function jsonMcpServerNames(file: string, pick: (config: any) => unknown = config => config?.mcpServers): string[] {
  let config: unknown;
  try { config = JSON.parse(fs.readFileSync(file, "utf8")); } catch { return []; }
  const servers = pick(config);
  return servers && typeof servers === "object" && !Array.isArray(servers) ? Object.keys(servers) : [];
}

/** `[mcp_servers.NAME]` table names in a config.toml (Codex, Grok); a missing file names nothing.
 * shortcut: reads section headers only, an inline-table or dotted-key definition is not seen; upgrade with a TOML parser. */
export function tomlMcpServerNames(file: string): string[] {
  let body = "";
  try { body = fs.readFileSync(file, "utf8"); } catch { return []; }
  const names: string[] = [];
  for (const line of body.split(/\r?\n/)) {
    const header = /^\s*\[\s*mcp_servers\s*\.\s*(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_-]+))\s*\]\s*(?:#.*)?$/.exec(line);
    if (header) names.push(header[1] ?? header[2] ?? header[3]);
  }
  return names;
}
