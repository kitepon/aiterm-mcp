// Shared dispatcher for machine-mode seats (claude-machine and codex-machine).
// Covers only the operations both adapters already expose identically; vendor-specific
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
  type CodexStreamRead,
} from "./codex-machine-stream.js";

export type MachineSeatRef = Pick<AgentMetadata, "aiterm_session" | "launch_id">;
export type MachineSeatFileKind = "stream" | "input" | "state";
export type MachineStreamRead = ClaudeStreamRead | CodexStreamRead;
export type MachineStreamSendItem =
  | ReturnType<typeof appendClaudeInput>[number]
  | ReturnType<typeof appendCodexInput>[number];

export interface MachineSeatDriver {
  readonly harness: "claude-machine" | "codex-machine";
  readonly vendor: "claude" | "codex";
  readonly artifactSuffixes: readonly string[];
  matches(meta: Pick<AgentMetadata, "kind" | "claude_harness" | "codex_harness"> | null | undefined): boolean;
  filePath(name: string, launchId: string, kind: MachineSeatFileKind): string;
  observerScreen(seat: MachineSeatRef): string;
  readStream(seat: MachineSeatRef, opts: { cursor?: string; max_lines?: number; wait_ms?: number }): Promise<MachineStreamRead>;
  appendInput(seat: MachineSeatRef, lines: unknown[]): MachineStreamSendItem[];
  waitInputConsumed(seat: MachineSeatRef, bytes: number, timeoutMs?: number): Promise<boolean>;
  interrupt(seat: MachineSeatRef): void;
  launchArgv(bin: string, model: string | null, effort: string | null, prompt: string | null, meta: AgentMetadata): string[];
  buildLaunchCmd(bin: string, model: string | null, effort: string | null, prompt: string | null, meta: AgentMetadata): string;
  resumeArgv(bin: string, model: string | null, effort: string | null, meta: AgentMetadata): string[];
}

const CLAUDE_MACHINE_DRIVER: MachineSeatDriver = {
  harness: "claude-machine",
  vendor: "claude",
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
  artifactSuffixes: [
    ".codex-stream.jsonl",
    ".codex-input.jsonl",
    ".codex-machine-state.json",
    ".codex-machine-state.json.first-prompt",
  ],
  matches: isCodexMachine,
  filePath: agentCodexMachineFilePath,
  observerScreen: codexMachineObserverScreen,
  readStream: readCodexStream,
  appendInput: appendCodexInput,
  waitInputConsumed: waitCodexInputConsumed,
  interrupt: seat => { appendCodexInput(seat, [{ type: "control", request: { subtype: "interrupt" } }]); },
  launchArgv: codexMachineLaunchArgv,
  buildLaunchCmd: buildCodexMachineAgentCmd,
  resumeArgv: codexMachineResumeArgv,
};

export const MACHINE_SEAT_DRIVERS: readonly MachineSeatDriver[] = [
  CLAUDE_MACHINE_DRIVER,
  CODEX_MACHINE_DRIVER,
];

/** Resolve the machine-seat driver for a seat metadata record, or null for non-machine (TUI) seats. */
export function machineSeatDriver(
  meta: Pick<AgentMetadata, "kind" | "claude_harness" | "codex_harness"> | null | undefined,
): MachineSeatDriver | null {
  if (!meta) return null;
  for (const driver of MACHINE_SEAT_DRIVERS) {
    if (driver.matches(meta)) return driver;
  }
  return null;
}

export const isMachineSeat = (
  meta: Pick<AgentMetadata, "kind" | "claude_harness" | "codex_harness"> | null | undefined,
): boolean => machineSeatDriver(meta) !== null;

export const isMachineSeatArtifact = (filename: string): boolean =>
  MACHINE_SEAT_DRIVERS.some(driver => driver.artifactSuffixes.some(suffix => filename.endsWith(suffix)));
