// The antigravity-machine harness: Antigravity CLI run as one resident `agy acp` (ACP v1 JSON-RPC over stdio)
// under the shared acp-machine-host. Uses Google subscription OAuth (`oauth-personal`, no API keys).
// Contract: docs/architecture/antigravity-machine-adapter.md and docs/architecture/acp-machine-stream.md.
import type { AgentMetadata } from "../agent-shared.js";
import { buildAcpMachineHostArgv, formatAcpHostLaunchCmd } from "./acp-seat.js";

export const ANTIGRAVITY_MACHINE_HARNESS = "antigravity-machine" as const;

export const isAntigravityMachine = (
  meta: Pick<AgentMetadata, "kind" | "antigravity_harness"> | null | undefined,
): boolean => meta?.kind === "antigravity" && meta.antigravity_harness === ANTIGRAVITY_MACHINE_HARNESS;

function antigravityAcpChildArgv(bin: string, meta: AgentMetadata): string[] {
  const argv = [bin, "acp"];
  if (meta.antigravity_caller_mcp_dir) argv.push("--add-dir", meta.antigravity_caller_mcp_dir);
  if (meta.write_scope === "read-only") argv.push("--sandbox");
  else if (meta.antigravity_auto_approve === true) argv.push("--dangerously-skip-permissions");
  return argv;
}

export function antigravityMachineLaunchArgv(
  bin: string,
  model: string | null,
  effort: string | null,
  prompt: string | null,
  meta: AgentMetadata,
): string[] {
  return buildAcpMachineHostArgv({
    meta,
    mode: "new",
    childArgv: antigravityAcpChildArgv(bin, meta),
    authMethod: "oauth-personal",
    initialModel: model,
    initialMode: meta.write_scope === "read-only" ? "plan" : null,
    initialConfigs: effort ? [{ configId: "thought_level", value: effort }] : [],
    autoApprove: meta.antigravity_auto_approve === true && meta.write_scope !== "read-only",
    concurrentSteer: true,
    prompt,
  });
}

export function antigravityMachineResumeArgv(
  bin: string,
  model: string | null,
  effort: string | null,
  meta: AgentMetadata,
): string[] {
  // agy acp 1.5.8 silently creates an empty session when session/load receives an unknown ID;
  // verifyLoadViaList checks session/list first so a missing session fails closed without implicit creation.
  return buildAcpMachineHostArgv({
    meta,
    mode: "load",
    childArgv: antigravityAcpChildArgv(bin, meta),
    authMethod: "oauth-personal",
    initialModel: model,
    initialMode: meta.write_scope === "read-only" ? "plan" : null,
    initialConfigs: effort ? [{ configId: "thought_level", value: effort }] : [],
    autoApprove: meta.antigravity_auto_approve === true && meta.write_scope !== "read-only",
    verifyLoadViaList: true,
    concurrentSteer: true,
    prompt: null,
  });
}

export function buildAntigravityMachineAgentCmd(
  bin: string,
  model: string | null,
  effort: string | null,
  prompt: string | null,
  meta: AgentMetadata,
): string {
  return formatAcpHostLaunchCmd(antigravityMachineLaunchArgv(bin, model, effort, prompt, meta));
}
