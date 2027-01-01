// Shared dispatcher for machine-mode seats (claude-machine, codex-machine, and ACP v1 machine seats).
// Covers only the operations machine adapters expose identically; vendor-specific
// session identity, completion evidence, approval handling, configuration and goal stay in their own adapters.
import type { AgentMetadata } from "./agent-shared.js";
import {
  agentClaudeMachineFilePath,
  buildClaudeMachineAgentCmd,
  claudeMachineAgentArgv,
  claudeMachineResumeArgv,
  isClaudeMachine,
} from "./harnesses/claude-machine.js";
import {
  agentCodexMachineFilePath,
  buildCodexMachineAgentCmd,
  codexMachineLaunchArgv,
  codexMachineResumeArgv,
  isCodexMachine,
} from "./harnesses/codex-machine.js";
import {
  buildCursorMachineAgentCmd,
  cursorMachineLaunchArgv,
  cursorMachineResumeArgv,
  isCursorMachine,
} from "./harnesses/cursor-machine.js";
import {
  buildGrokMachineAgentCmd,
  grokMachineLaunchArgv,
  grokMachineResumeArgv,
  isGrokMachine,
} from "./harnesses/grok-machine.js";
import {
  antigravityMachineLaunchArgv,
  antigravityMachineResumeArgv,
  buildAntigravityMachineAgentCmd,
  isAntigravityMachine,
} from "./harnesses/antigravity-machine.js";
import {
  buildOpenCodeMachineAgentCmd,
  isOpenCodeMachine,
  openCodeMachineLaunchArgv,
  openCodeMachineResumeArgv,
} from "./harnesses/opencode-machine.js";
import {
  appendClaudeInput,
  claudeMachineObserverScreen,
  readClaudeStream,
  waitClaudeInputConsumed,
  type ClaudeStreamRead,
} from "./claude-machine-stream.js";
import {
  appendCodexInput,
  codexMachineObserverScreen,
  readCodexStream,
  waitCodexInputConsumed,
} from "./codex-machine-stream.js";
import {
  acpMachineObserverScreen,
  agentAcpMachineFilePath,
  appendAcpInput,
  readAcpStream,
  waitAcpInputConsumed,
  type AcpStreamSendItem,
} from "./acp-machine-stream.js";

export type MachineSeatRef = Pick<AgentMetadata, "aiterm_session" | "launch_id">;
export type MachineSeatFileKind = "stream" | "input" | "state";
export type MachineStreamRead = ClaudeStreamRead;
export type MachineStreamSendItem =
  | ReturnType<typeof appendClaudeInput>[number]
  | ReturnType<typeof appendCodexInput>[number]
  | AcpStreamSendItem;

export type MachineSeatMetaPick = Pick<AgentMetadata, "kind" | "claude_harness" | "codex_harness" | "cursor_harness" | "grok_harness" | "antigravity_harness">;

export interface MachineSeatDriver {
  readonly harness: "claude-machine" | "codex-machine" | "cursor-machine" | "grok-machine" | "antigravity-machine" | "opencode-machine";
  readonly vendor: "claude" | "codex" | "cursor" | "grok" | "antigravity" | "opencode";
  readonly protocol: "claude-stream" | "codex-app-server" | "acp";
  readonly artifactSuffixes: readonly string[];
  matches(meta: MachineSeatMetaPick | null | undefined): boolean;
  filePath(name: string, launchId: string, kind: MachineSeatFileKind): string;
  observerScreen(seat: MachineSeatRef): string;
  readStream(seat: MachineSeatRef, opts: { cursor?: string; max_lines?: number; wait_ms?: number; limit_bytes?: number }): Promise<MachineStreamRead>;
  appendInput(seat: MachineSeatRef, lines: unknown[]): MachineStreamSendItem[];
  waitInputConsumed(seat: MachineSeatRef, bytes: number, timeoutMs?: number): Promise<boolean>;
  /** `endCommands`: also end what the turn left running, where the harness can (agent_stop, not pty_key). */
  interrupt(seat: MachineSeatRef, endCommands?: boolean): void;
  launchArgv(bin: string, model: string | null, effort: string | null, prompt: string | null, meta: AgentMetadata): string[];
  buildLaunchCmd(bin: string, model: string | null, effort: string | null, prompt: string | null, meta: AgentMetadata): string;
  resumeArgv(bin: string, model: string | null, effort: string | null, meta: AgentMetadata): string[];
}

const ACP_ARTIFACT_SUFFIXES: readonly string[] = [
  ".acp-stream.jsonl",
  ".acp-input.jsonl",
  ".acp-machine-state.json",
  ".acp-machine-state.json.first-prompt",
  ".acp-machine-state.json.mcp-servers",
];

async function readAcpMachineStream(
  seat: MachineSeatRef,
  opts: { cursor?: string; max_lines?: number; wait_ms?: number; limit_bytes?: number },
): Promise<MachineStreamRead> {
  const res = await readAcpStream(seat, opts);
  return {
    lines: res.lines,
    cursor: res.cursor,
    at_end: res.at_end,
    state: {
      state: res.state.state,
      reason: res.state.reason,
      pending: res.state.pending.map(p => ({
        request_id: p.request_id,
        subtype: p.method,
        tool_name: null,
        stream_offset: p.stream_offset,
        stream_end: p.stream_end,
      })),
      ...(res.state.effective ? { effective: res.state.effective } : {}),
    },
  };
}

const CLAUDE_MACHINE_DRIVER: MachineSeatDriver = {
  harness: "claude-machine",
  vendor: "claude",
  protocol: "claude-stream",
  artifactSuffixes: [
    ".claude-stream.jsonl",
    ".claude-input.jsonl",
    ".claude-machine-state.json",
    ".claude-machine-end.json",
  ],
  matches: isClaudeMachine,
  filePath: agentClaudeMachineFilePath,
  observerScreen: claudeMachineObserverScreen,
  readStream: readClaudeStream,
  appendInput: appendClaudeInput,
  waitInputConsumed: waitClaudeInputConsumed,
  interrupt: seat => { appendClaudeInput(seat, [{ type: "control_request", request: { subtype: "interrupt" } }]); },
  launchArgv: claudeMachineAgentArgv,
  buildLaunchCmd: buildClaudeMachineAgentCmd,
  resumeArgv: claudeMachineResumeArgv,
};

const CODEX_MACHINE_DRIVER: MachineSeatDriver = {
  harness: "codex-machine",
  vendor: "codex",
  protocol: "codex-app-server",
  artifactSuffixes: [
    ".codex-stream.jsonl",
    ".codex-input.jsonl",
    ".codex-machine-state.json",
    ".codex-machine-state.json.first-prompt",
    ".codex-machine-state.json.developer-instructions",
  ],
  matches: isCodexMachine,
  filePath: agentCodexMachineFilePath,
  observerScreen: codexMachineObserverScreen,
  async readStream(seat, opts) {
    const result = await readCodexStream(seat, opts);
    return { ...result, state: { ...result.state, pending: result.state.pending.map(request => ({
      ...request, subtype: request.method, tool_name: null,
    })) } };
  },
  appendInput: appendCodexInput,
  waitInputConsumed: waitCodexInputConsumed,
  interrupt: (seat, endCommands) => { appendCodexInput(seat, [{ type: "control", request: { subtype: "interrupt", ...(endCommands ? { end_commands: true } : {}) } }]); },
  launchArgv: codexMachineLaunchArgv,
  buildLaunchCmd: buildCodexMachineAgentCmd,
  resumeArgv: codexMachineResumeArgv,
};

const CURSOR_MACHINE_DRIVER: MachineSeatDriver = {
  harness: "cursor-machine",
  vendor: "cursor",
  protocol: "acp",
  artifactSuffixes: ACP_ARTIFACT_SUFFIXES,
  matches: isCursorMachine,
  filePath: agentAcpMachineFilePath,
  observerScreen: acpMachineObserverScreen,
  readStream: readAcpMachineStream,
  appendInput: appendAcpInput,
  waitInputConsumed: waitAcpInputConsumed,
  interrupt: seat => { appendAcpInput(seat, [{ type: "control", request: { subtype: "cancel" } }]); },
  launchArgv: cursorMachineLaunchArgv,
  buildLaunchCmd: buildCursorMachineAgentCmd,
  resumeArgv: cursorMachineResumeArgv,
};

const GROK_MACHINE_DRIVER: MachineSeatDriver = {
  harness: "grok-machine",
  vendor: "grok",
  protocol: "acp",
  artifactSuffixes: ACP_ARTIFACT_SUFFIXES,
  matches: isGrokMachine,
  filePath: agentAcpMachineFilePath,
  observerScreen: acpMachineObserverScreen,
  readStream: readAcpMachineStream,
  appendInput: appendAcpInput,
  waitInputConsumed: waitAcpInputConsumed,
  interrupt: seat => { appendAcpInput(seat, [{ type: "control", request: { subtype: "cancel" } }]); },
  launchArgv: grokMachineLaunchArgv,
  buildLaunchCmd: buildGrokMachineAgentCmd,
  resumeArgv: grokMachineResumeArgv,
};

const ANTIGRAVITY_MACHINE_DRIVER: MachineSeatDriver = {
  harness: "antigravity-machine",
  vendor: "antigravity",
  protocol: "acp",
  artifactSuffixes: ACP_ARTIFACT_SUFFIXES,
  matches: isAntigravityMachine,
  filePath: agentAcpMachineFilePath,
  observerScreen: acpMachineObserverScreen,
  readStream: readAcpMachineStream,
  appendInput: appendAcpInput,
  waitInputConsumed: waitAcpInputConsumed,
  interrupt: seat => { appendAcpInput(seat, [{ type: "control", request: { subtype: "cancel" } }]); },
  launchArgv: antigravityMachineLaunchArgv,
  buildLaunchCmd: buildAntigravityMachineAgentCmd,
  resumeArgv: antigravityMachineResumeArgv,
};

const OPENCODE_MACHINE_DRIVER: MachineSeatDriver = {
  harness: "opencode-machine",
  vendor: "opencode",
  protocol: "acp",
  artifactSuffixes: ACP_ARTIFACT_SUFFIXES,
  matches: isOpenCodeMachine,
  filePath: agentAcpMachineFilePath,
  observerScreen: acpMachineObserverScreen,
  readStream: readAcpMachineStream,
  appendInput: appendAcpInput,
  waitInputConsumed: waitAcpInputConsumed,
  interrupt: seat => { appendAcpInput(seat, [{ type: "control", request: { subtype: "cancel" } }]); },
  launchArgv: openCodeMachineLaunchArgv,
  buildLaunchCmd: buildOpenCodeMachineAgentCmd,
  resumeArgv: openCodeMachineResumeArgv,
};

export const MACHINE_SEAT_DRIVERS: readonly MachineSeatDriver[] = [
  CLAUDE_MACHINE_DRIVER,
  CODEX_MACHINE_DRIVER,
  CURSOR_MACHINE_DRIVER,
  GROK_MACHINE_DRIVER,
  ANTIGRAVITY_MACHINE_DRIVER,
  OPENCODE_MACHINE_DRIVER,
];

/** Resolve the machine-seat driver for a seat metadata record, or null for non-machine (TUI) seats. */
export function machineSeatDriver(meta: MachineSeatMetaPick | null | undefined): MachineSeatDriver | null {
  if (!meta) return null;
  for (const driver of MACHINE_SEAT_DRIVERS) {
    if (driver.matches(meta)) return driver;
  }
  return null;
}

export const isMachineSeat = (meta: MachineSeatMetaPick | null | undefined): boolean =>
  machineSeatDriver(meta) !== null;

export const isAcpMachineSeat = (meta: MachineSeatMetaPick | null | undefined): boolean =>
  machineSeatDriver(meta)?.protocol === "acp";

export const isMachineSeatArtifact = (filename: string): boolean =>
  MACHINE_SEAT_DRIVERS.some(driver => driver.artifactSuffixes.some(suffix => filename.endsWith(suffix)));
