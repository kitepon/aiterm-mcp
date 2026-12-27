// The grok-machine harness: Grok CLI run as one resident `grok agent stdio` (ACP v1 JSON-RPC over stdio)
// under the shared acp-machine-host. Uses cached subscription auth (`~/.grok/auth.json`, no API keys).
// Contract: docs/architecture/grok-machine-adapter.md and docs/architecture/acp-machine-stream.md.
import * as fs from "node:fs";
import * as path from "node:path";
import type { AgentMetadata } from "../agent-shared.js";
import { AitermError, launchInputRefusal } from "../errors.js";
import { buildAcpMachineHostArgv, formatAcpHostLaunchCmd } from "./acp-seat.js";
import { readCallerText } from "./caller-mcp.js";
import { realGrokHome } from "./grok.js";

export const GROK_MACHINE_HARNESS = "grok-machine" as const;

export const GROK_MACHINE_WRITE_SCOPE_UNSUPPORTED =
  "The grok-machine harness does not support effective enforcement of write_scope (grok agent stdio in grok 1.0.92 does not apply --sandbox read-only or GROK_SANDBOX=read-only, and ACP modes are not provided either). Remove write_scope or use grok-cli";

export const isGrokMachine = (meta: Pick<AgentMetadata, "kind" | "grok_harness"> | null | undefined): boolean =>
  meta?.kind === "grok" && meta.grok_harness === GROK_MACHINE_HARNESS;

function grokAcpChildArgv(bin: string): string[] {
  return [bin, "agent", "stdio"];
}

/**
 * Convert Aiterm's stored Grok caller MCP definition (`grok_caller_mcp_file`) into ACP v1
 * `mcpServers` entries: stdio (`env: [{ name, value }]`, no `type`) or HTTP (`headers: [{ name, value }]` + deferred `bearer_token_env_var` resolved
 * inside `acp-machine-host` from the seat's private environment). Fails closed if a configured
 * binding is missing, unreadable, or malformed.
 */
export function grokAcpCallerMcpServers(meta: Pick<AgentMetadata, "grok_caller_mcp_file">): Array<Record<string, unknown>> | null {
  if (!meta.grok_caller_mcp_file) return null;
  let raw: string;
  try {
    raw = fs.readFileSync(meta.grok_caller_mcp_file, "utf8");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code ?? "READ_ERROR";
    throw new AitermError(`AGENT_CALLER_MCP_INVALID: Cannot read the Grok caller MCP settings (${code})`, 2);
  }
  const match = /^mcpServers:\s*(\[[\s\S]*?\])\s*$/m.exec(raw);
  if (!match) {
    throw new AitermError("AGENT_CALLER_MCP_INVALID: The Grok caller MCP settings have no mcpServers", 2);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(match[1]);
  } catch {
    throw new AitermError("AGENT_CALLER_MCP_INVALID: Invalid JSON in the Grok caller MCP settings", 2);
  }
  if (!Array.isArray(parsed)) {
    throw new AitermError("AGENT_CALLER_MCP_INVALID: The Grok caller MCP settings must be an array", 2);
  }
  return parsed.map((item, idx) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new AitermError(`AGENT_CALLER_MCP_INVALID: Invalid Grok caller MCP entry [${idx}]`, 2);
    }
    const rec = item as Record<string, unknown>;
    const name = typeof rec.name === "string" ? rec.name.trim() : "";
    if (typeof rec.command === "string") {
      const args = Array.isArray(rec.args) ? rec.args : [];
      const env = Object.entries((rec.env ?? {}) as Record<string, unknown>);
      if (!name || !rec.command || args.some(arg => typeof arg !== "string") || env.some(([, value]) => typeof value !== "string"))
        throw new AitermError(`AGENT_CALLER_MCP_INVALID: Invalid stdio Grok caller MCP entry [${idx}]`, 2);
      return { name, command: rec.command, args, env: env.map(([key, value]) => ({ name: key, value })) };
    }
    const type = typeof rec.type === "string" ? rec.type : "http";
    const url = typeof rec.url === "string" ? rec.url.trim() : "";
    if (!name || !url || (type !== "http" && type !== "sse")) {
      throw new AitermError(`AGENT_CALLER_MCP_INVALID: Grok caller MCP entry [${idx}] requires name/url/http type`, 2);
    }
    const headers: Array<{ name: string; value: string }> = [];
    if (rec.headers !== undefined) {
      if (Array.isArray(rec.headers)) {
        for (const pair of rec.headers) {
          if (!pair || typeof pair !== "object" || typeof (pair as Record<string, unknown>).name !== "string" || typeof (pair as Record<string, unknown>).value !== "string") {
            throw new AitermError(`AGENT_CALLER_MCP_INVALID: Invalid headers in Grok caller MCP "${name}"`, 2);
          }
          headers.push({ name: (pair as Record<string, unknown>).name as string, value: (pair as Record<string, unknown>).value as string });
        }
      } else if (rec.headers && typeof rec.headers === "object") {
        for (const [k, v] of Object.entries(rec.headers as Record<string, unknown>)) {
          if (typeof v !== "string") {
            throw new AitermError(`AGENT_CALLER_MCP_INVALID: header "${k}" of Grok caller MCP "${name}" is not a string`, 2);
          }
          headers.push({ name: k, value: v });
        }
      } else {
        throw new AitermError(`AGENT_CALLER_MCP_INVALID: Invalid headers in Grok caller MCP "${name}"`, 2);
      }
    }
    const bearerEnv = typeof rec.bearer_token_env_var === "string" && rec.bearer_token_env_var.length > 0
      ? rec.bearer_token_env_var
      : undefined;
    return {
      type,
      name,
      url,
      headers,
      ...(bearerEnv ? { bearer_token_env_var: bearerEnv } : {}),
    };
  });
}

function parseTomlBasicString(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    try { return JSON.parse(trimmed) as string; } catch { return null; }
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return trimmed.slice(1, -1);
  }
  return null;
}

function parseTomlStringArray(raw: string): string[] | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) return null;
  try {
    const arr = JSON.parse(trimmed);
    return Array.isArray(arr) && arr.every(v => typeof v === "string") ? arr : null;
  } catch {
    return null;
  }
}

function parseTomlInlineStringMap(raw: string): Record<string, string> | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return null;
  const inner = trimmed.slice(1, -1).trim();
  if (!inner) return {};
  const result: Record<string, string> = {};
  const re = /(?:"([^"\\]*(?:\\.[^"\\]*)*)"|'([^']*)'|([A-Za-z0-9_.-]+))\s*=\s*("(?:[^"\\]|\\.)*"|'[^']*')\s*(?:,|$)/g;
  let pos = 0;
  while (pos < inner.length) {
    while (pos < inner.length && /\s/.test(inner[pos]!)) pos++;
    if (pos >= inner.length) break;
    re.lastIndex = pos;
    const m = re.exec(inner);
    if (!m || m.index !== pos) return null;
    const key = m[1] !== undefined ? JSON.parse(`"${m[1]}"`) as string : (m[2] ?? m[3]!);
    const val = parseTomlBasicString(m[4]!);
    if (val === null) return null;
    result[key] = val;
    pos = re.lastIndex;
  }
  return result;
}

/**
 * Parse enabled `[mcp_servers.<name>]` tables from `~/.grok/config.toml` into ACP v1 `mcpServers` entries
 * (both stdio `command`/`args`/`env` and HTTP/SSE `url`/`headers`/`bearer_token_env_var`).
 * `grok 1.0.106 agent stdio` does not load `$HOME/.grok/config.toml` when `cwd != $HOME`, so forwarding
 * user-configured servers into `session/new` and `session/load` restores canonical local registrations (such as `aiterm`).
 */
export function grokHomeConfigMcpServers(grokHome: string): Array<Record<string, unknown>> {
  let body = "";
  try { body = fs.readFileSync(path.join(grokHome, "config.toml"), "utf8"); } catch { return []; }
  type Section = { name: string; kv: Record<string, string> };
  const sections: Section[] = [];
  let current: Section | null = null;
  for (const rawLine of body.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("[")) {
      const m = /^\[\s*mcp_servers\s*\.\s*(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_-]+))\s*\]\s*(?:#.*)?$/.exec(line);
      if (m) {
        current = { name: m[1] ?? m[2] ?? m[3]!, kv: {} };
        sections.push(current);
      } else {
        current = null;
      }
      continue;
    }
    if (!current) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1).trim();
    current.kv[key] = val;
  }
  const out: Array<Record<string, unknown>> = [];
  for (const sec of sections) {
    if (sec.kv.enabled === "false") continue;
    const cmd = sec.kv.command ? parseTomlBasicString(sec.kv.command) : null;
    if (cmd && cmd.trim().length > 0) {
      const args = sec.kv.args ? (parseTomlStringArray(sec.kv.args) ?? []) : [];
      const envMap = sec.kv.env ? (parseTomlInlineStringMap(sec.kv.env) ?? {}) : {};
      const env = Object.entries(envMap).map(([name, value]) => ({ name, value }));
      out.push({ name: sec.name, command: cmd, args, env });
      continue;
    }
    const url = sec.kv.url ? parseTomlBasicString(sec.kv.url) : null;
    if (url && url.trim().length > 0) {
      const type = (sec.kv.type ? parseTomlBasicString(sec.kv.type) : null) === "sse" ? "sse" : "http";
      const hdrMap = sec.kv.headers ? (parseTomlInlineStringMap(sec.kv.headers) ?? {}) : {};
      const headers = Object.entries(hdrMap).map(([name, value]) => ({ name, value }));
      const bearer = sec.kv.bearer_token_env_var ? parseTomlBasicString(sec.kv.bearer_token_env_var) : null;
      out.push({
        type,
        name: sec.name,
        url,
        headers,
        ...(bearer && bearer.length > 0 ? { bearer_token_env_var: bearer } : {}),
      });
    }
  }
  return out;
}

function grokMachineMcpServers(meta: Pick<AgentMetadata, "grok_caller_mcp_file" | "grok_home">): Array<Record<string, unknown>> | null {
  const caller = grokAcpCallerMcpServers(meta) ?? [];
  const callerNames = new Set(caller.map(s => String(s.name ?? "")));
  const user = grokHomeConfigMcpServers(meta.grok_home ?? realGrokHome()).filter(s => !callerNames.has(String(s.name ?? "")));
  const merged = [...user, ...caller];
  return merged.length > 0 ? merged : null;
}

function grokFirstPrompt(meta: AgentMetadata, prompt: string | null): string | null {
  if (!prompt) return null;
  const caller = meta.grok_caller_prompt_file ? readCallerText(meta.grok_caller_prompt_file) : "";
  return caller ? `${caller}\n\n${prompt}` : prompt;
}

export function grokMachineLaunchArgv(
  bin: string,
  model: string | null,
  effort: string | null,
  prompt: string | null,
  meta: AgentMetadata,
): string[] {
  if (meta.write_scope !== undefined) {
    throw launchInputRefusal(GROK_MACHINE_HARNESS, GROK_MACHINE_WRITE_SCOPE_UNSUPPORTED);
  }
  return buildAcpMachineHostArgv({
    meta,
    mode: "new",
    childArgv: grokAcpChildArgv(bin),
    authMethod: null,
    initialModel: model,
    initialMode: null,
    autoApprove: meta.auto_approve === true,
    initialConfigs: effort ? [{ configId: "reasoning_effort", value: effort }] : [],
    mcpServers: grokMachineMcpServers(meta),
    prompt: grokFirstPrompt(meta, prompt),
  });
}

export function grokMachineResumeArgv(
  bin: string,
  model: string | null,
  effort: string | null,
  meta: AgentMetadata,
): string[] {
  if (meta.write_scope !== undefined) {
    throw launchInputRefusal(GROK_MACHINE_HARNESS, GROK_MACHINE_WRITE_SCOPE_UNSUPPORTED);
  }
  return buildAcpMachineHostArgv({
    meta,
    mode: "load",
    childArgv: grokAcpChildArgv(bin),
    authMethod: null,
    initialModel: model,
    initialMode: null,
    autoApprove: meta.auto_approve === true,
    initialConfigs: effort ? [{ configId: "reasoning_effort", value: effort }] : [],
    mcpServers: grokMachineMcpServers(meta),
    prompt: null,
  });
}

export function buildGrokMachineAgentCmd(
  bin: string,
  model: string | null,
  effort: string | null,
  prompt: string | null,
  meta: AgentMetadata,
): string {
  return formatAcpHostLaunchCmd(grokMachineLaunchArgv(bin, model, effort, prompt, meta));
}
