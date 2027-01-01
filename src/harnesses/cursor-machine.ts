// The cursor-machine harness: Cursor Agent run as one resident `cursor-agent acp` (ACP v1 JSON-RPC over stdio)
// under the shared acp-machine-host. Shares with cursor.ts only the binary, Cursor subscription login (`cursor_login`),
// and caller plugin MCP wiring; launch, stream, wait, transcript, and resume run through ACP v1 data contracts.
// Contract: docs/architecture/cursor-machine-adapter.md and docs/architecture/acp-machine-stream.md.
import { cursorOwnBin } from "../agent-resolver.js";
import type { AgentMetadata } from "../agent-shared.js";
import { buildAcpMachineHostArgv, formatAcpHostLaunchCmd } from "./acp-seat.js";
import { cursorModelArgument, cursorPromptWithLineage, validateCursorModelEffort } from "./cursor.js";

export const CURSOR_MACHINE_HARNESS = "cursor-machine" as const;

export const isCursorMachine = (meta: Pick<AgentMetadata, "kind" | "cursor_harness"> | null | undefined): boolean =>
  meta?.kind === "cursor" && meta.cursor_harness === CURSOR_MACHINE_HARNESS;

function cursorAcpChildArgv(bin: string, meta: AgentMetadata): string[] {
  // Pass Cursor's non-interactive MCP/workspace trust flags and caller plugin dir before the `acp` subcommand.
  // Model and mode are applied through ACP session/set_model and session/set_mode (CLI --model/--mode are ignored by `acp`).
  const argv = [cursorOwnBin(bin), "--approve-mcps", "--trust"];
  if (meta.cursor_caller_mcp_dir) argv.push("--plugin-dir", meta.cursor_caller_mcp_dir);
  argv.push("acp");
  return argv;
}

export function cursorMachineLaunchArgv(
  bin: string,
  model: string | null,
  effort: string | null,
  prompt: string | null,
  meta: AgentMetadata,
): string[] {
  validateCursorModelEffort(model, effort);
  const modelArg = cursorModelArgument(model, effort, meta.fast === true);
  return buildAcpMachineHostArgv({
    meta,
    mode: "new",
    childArgv: cursorAcpChildArgv(bin, meta),
    authMethod: "cursor_login",
    initialModel: modelArg,
    initialMode: meta.write_scope === "read-only" ? "ask" : null,
    autoApprove: meta.auto_approve === true && meta.write_scope !== "read-only",
    steerCall: "session/prompt",
    prompt: prompt ? cursorPromptWithLineage(meta, prompt) : null,
  });
}

export function cursorMachineResumeArgv(
  bin: string,
  model: string | null,
  effort: string | null,
  meta: AgentMetadata,
): string[] {
  validateCursorModelEffort(model, effort);
  const modelArg = cursorModelArgument(model, effort, meta.fast === true);
  return buildAcpMachineHostArgv({
    meta,
    mode: "load",
    childArgv: cursorAcpChildArgv(bin, meta),
    authMethod: "cursor_login",
    initialModel: modelArg,
    initialMode: meta.write_scope === "read-only" ? "ask" : null,
    autoApprove: meta.auto_approve === true && meta.write_scope !== "read-only",
    steerCall: "session/prompt",
    prompt: null,
  });
}

export function buildCursorMachineAgentCmd(
  bin: string,
  model: string | null,
  effort: string | null,
  prompt: string | null,
  meta: AgentMetadata,
): string {
  return formatAcpHostLaunchCmd(cursorMachineLaunchArgv(bin, model, effort, prompt, meta));
}
