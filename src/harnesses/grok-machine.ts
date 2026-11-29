// The grok-machine harness: Grok CLI run as one resident `grok agent stdio` (ACP v1 JSON-RPC over stdio)
// under the shared acp-machine-host. Uses cached subscription auth (`~/.grok/auth.json`, no API keys).
// Contract: docs/architecture/grok-machine-adapter.md and docs/architecture/acp-machine-stream.md.
import * as fs from "node:fs";
import type { AgentMetadata } from "../agent-shared.js";
import { AitermError, launchInputRefusal } from "../errors.js";
import { buildAcpMachineHostArgv, formatAcpHostLaunchCmd } from "./acp-seat.js";
import { readCallerText } from "./caller-mcp.js";

export const GROK_MACHINE_HARNESS = "grok-machine" as const;

export const GROK_MACHINE_WRITE_SCOPE_UNSUPPORTED =
  "grok-machine harnessはwrite_scopeの実効強制に対応していません（grok 1.0.92のgrok agent stdioは--sandbox read-only・GROK_SANDBOX=read-onlyを適用せずACP modesも未提供です）。write_scopeを外すかgrok-cliを使ってください";

export const isGrokMachine = (meta: Pick<AgentMetadata, "kind" | "grok_harness"> | null | undefined): boolean =>
  meta?.kind === "grok" && meta.grok_harness === GROK_MACHINE_HARNESS;

function grokAcpChildArgv(bin: string): string[] {
  return [bin, "agent", "stdio"];
}

/**
 * Convert Aiterm's stored Grok caller MCP definition (`grok_caller_mcp_file`) into ACP v1 HTTP
 * `mcpServers` entries (`headers: [{ name, value }]` + deferred `bearer_token_env_var` resolved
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
    throw new AitermError(`AGENT_CALLER_MCP_INVALID: Grok caller MCP 設定を読めません (${code})`, 2);
  }
  const match = /^mcpServers:\s*(\[[\s\S]*?\])\s*$/m.exec(raw);
  if (!match) {
    throw new AitermError("AGENT_CALLER_MCP_INVALID: Grok caller MCP 設定に mcpServers がありません", 2);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(match[1]);
  } catch {
    throw new AitermError("AGENT_CALLER_MCP_INVALID: Grok caller MCP 設定の JSON が不正です", 2);
  }
  if (!Array.isArray(parsed)) {
    throw new AitermError("AGENT_CALLER_MCP_INVALID: Grok caller MCP 設定は配列である必要があります", 2);
  }
  return parsed.map((item, idx) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new AitermError(`AGENT_CALLER_MCP_INVALID: Grok caller MCP 項目[${idx}]が不正です`, 2);
    }
    const rec = item as Record<string, unknown>;
    const name = typeof rec.name === "string" ? rec.name.trim() : "";
    const type = typeof rec.type === "string" ? rec.type : "http";
    const url = typeof rec.url === "string" ? rec.url.trim() : "";
    if (!name || !url || (type !== "http" && type !== "sse")) {
      throw new AitermError(`AGENT_CALLER_MCP_INVALID: Grok caller MCP 項目[${idx}]に name/url/http種別が必要です`, 2);
    }
    const headers: Array<{ name: string; value: string }> = [];
    if (rec.headers !== undefined) {
      if (Array.isArray(rec.headers)) {
        for (const pair of rec.headers) {
          if (!pair || typeof pair !== "object" || typeof (pair as Record<string, unknown>).name !== "string" || typeof (pair as Record<string, unknown>).value !== "string") {
            throw new AitermError(`AGENT_CALLER_MCP_INVALID: Grok caller MCP "${name}" の headers が不正です`, 2);
          }
          headers.push({ name: (pair as Record<string, unknown>).name as string, value: (pair as Record<string, unknown>).value as string });
        }
      } else if (rec.headers && typeof rec.headers === "object") {
        for (const [k, v] of Object.entries(rec.headers as Record<string, unknown>)) {
          if (typeof v !== "string") {
            throw new AitermError(`AGENT_CALLER_MCP_INVALID: Grok caller MCP "${name}" の header "${k}" が文字列ではありません`, 2);
          }
          headers.push({ name: k, value: v });
        }
      } else {
        throw new AitermError(`AGENT_CALLER_MCP_INVALID: Grok caller MCP "${name}" の headers が不正です`, 2);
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
    initialConfigs: effort ? [{ configId: "reasoning_effort", value: effort }] : [],
    mcpServers: grokAcpCallerMcpServers(meta),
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
    initialConfigs: effort ? [{ configId: "reasoning_effort", value: effort }] : [],
    mcpServers: grokAcpCallerMcpServers(meta),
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
