// The grok-machine harness: Grok CLI run as one resident `grok agent stdio` (ACP v1 JSON-RPC over stdio)
// under the shared acp-machine-host. Uses cached subscription auth (`~/.grok/auth.json`, no API keys).
// Contract: docs/architecture/grok-machine-adapter.md and docs/architecture/acp-machine-stream.md.
import * as fs from "node:fs";
import type { AgentMetadata } from "../agent-shared.js";
import { buildAcpMachineHostArgv, formatAcpHostLaunchCmd } from "./acp-seat.js";
import { readCallerText } from "./caller-mcp.js";

export const GROK_MACHINE_HARNESS = "grok-machine" as const;

export const isGrokMachine = (meta: Pick<AgentMetadata, "kind" | "grok_harness"> | null | undefined): boolean =>
  meta?.kind === "grok" && meta.grok_harness === GROK_MACHINE_HARNESS;

function grokAcpChildArgv(bin: string): string[] {
  return [bin, "agent", "stdio"];
}

function grokAcpCallerMcpServers(meta: AgentMetadata): Array<Record<string, unknown>> | null {
  if (!meta.grok_caller_mcp_file || !fs.existsSync(meta.grok_caller_mcp_file)) return null;
  try {
    const raw = fs.readFileSync(meta.grok_caller_mcp_file, "utf8");
    const match = /^mcpServers:\s*(\[[\s\S]*?\])\s*$/m.exec(raw);
    if (!match) return null;
    const parsed = JSON.parse(match[1]);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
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
