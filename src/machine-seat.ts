// Shared dispatcher for machine-mode seats (claude-machine, codex-machine, and ACP v1 machine seats).
// Covers only the operations machine adapters expose identically; vendor-specific
// session identity, completion evidence, approval handling, configuration and goal stay in their own adapters.
import {
  agentClaudeMachineFilePath,
  buildClaudeMachineAgentCmd,
  claudeMachineAgentArgv,
  claudeMachineResumeArgv,
} from "./harnesses/claude-machine.js";
import {
  agentCodexMachineFilePath,
  buildCodexMachineAgentCmd,
  codexMachineLaunchArgv,
  codexMachineResumeArgv,
} from "./harnesses/codex-machine.js";
import { acpDriver, observeAcpTurn, type AcpAdapter } from "./harnesses/acp-seat.js";
import { cursorAcp } from "./harnesses/cursor-machine.js";
import { grokAcp } from "./harnesses/grok-machine.js";
import { antigravityAcp } from "./harnesses/antigravity-machine.js";
import { openCodeAcp } from "./harnesses/opencode-machine.js";
import {
  appendClaudeInput,
  claudeMachineObserverScreen,
  readClaudeStream,
  waitClaudeInputConsumed,
  type ClaudeStreamRead,
} from "./claude-machine-stream.js";
import { safeStatSize, type AgentMetadata } from "./agent-shared.js";
import { readClaudeMachineState } from "./harnesses/claude-machine.js";
import { readCodexMachineState } from "./harnesses/codex-machine.js";
import {
  appendCodexInput,
  codexMachineObserverScreen,
  readCodexStream,
  waitCodexInputConsumed,
} from "./codex-machine-stream.js";
import type { AcpStreamSendItem } from "./acp-machine-stream.js";
import { harnessOf, type AgentKind, type HarnessRecord, type MachineHarness } from "./harness-table.js";

export type MachineSeatRef = Pick<AgentMetadata, "aiterm_session" | "launch_id">;
export type MachineSeatState = "starting" | "idle" | "busy" | "blocked" | "exited";
export type MachineSeatFileKind = "stream" | "input" | "state";
export type MachineStreamRead = ClaudeStreamRead;
export type MachineStreamSendItem =
  | ReturnType<typeof appendClaudeInput>[number]
  | ReturnType<typeof appendCodexInput>[number]
  | AcpStreamSendItem;

export type MachineSeatMetaPick = HarnessRecord;

export interface MachineSeatDriver {
  readonly harness: MachineHarness;
  readonly vendor: AgentKind;
  readonly protocol: "claude-stream" | "codex-app-server" | "acp";
  readonly artifactSuffixes: readonly string[];
  /** What the harness of an ACP seat says of itself; absent for the other protocols. */
  readonly acp?: AcpAdapter;
  filePath(name: string, launchId: string, kind: MachineSeatFileKind): string;
  observerScreen(seat: MachineSeatRef): string;
  readStream(seat: MachineSeatRef, opts: { cursor?: string; max_lines?: number; wait_ms?: number; limit_bytes?: number }): Promise<MachineStreamRead>;
  appendInput(seat: MachineSeatRef, lines: unknown[]): MachineStreamSendItem[];
  waitInputConsumed(seat: MachineSeatRef, bytes: number, timeoutMs?: number): Promise<boolean>;
  /** The host's own state. Idle with input it has not read yet is "busy": that input may start a turn. */
  machineState(seat: MachineSeatRef): MachineSeatState;
  /** `endCommands`: also end what the turn left running, where the harness can (agent_stop, not pty_key). */
  interrupt(seat: MachineSeatRef, endCommands?: boolean): void;
  launchArgv(bin: string, model: string | null, effort: string | null, prompt: string | null, meta: AgentMetadata): string[];
  buildLaunchCmd(bin: string, model: string | null, effort: string | null, prompt: string | null, meta: AgentMetadata): string;
  resumeArgv(bin: string, model: string | null, effort: string | null, meta: AgentMetadata): string[];
}

/** The state file's answer, corrected for input the host has not read yet. */
function machineStateOf(state: MachineSeatState, consumedBytes: number | undefined, inputFile: string): MachineSeatState {
  return state === "idle" && safeStatSize(inputFile) > (consumedBytes ?? 0) ? "busy" : state;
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
  filePath: agentClaudeMachineFilePath,
  observerScreen: claudeMachineObserverScreen,
  readStream: readClaudeStream,
  appendInput: appendClaudeInput,
  waitInputConsumed: waitClaudeInputConsumed,
  machineState: seat => {
    const file = readClaudeMachineState(seat);
    return machineStateOf(file?.state ?? "starting", file?.input_bytes_consumed, agentClaudeMachineFilePath(seat.aiterm_session, seat.launch_id, "input"));
  },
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
  machineState: seat => {
    const file = readCodexMachineState(seat);
    return machineStateOf(file?.state ?? "starting", file?.input_bytes_consumed, agentCodexMachineFilePath(seat.aiterm_session, seat.launch_id, "input"));
  },
  interrupt: (seat, endCommands) => { appendCodexInput(seat, [{ type: "control", request: { subtype: "interrupt", ...(endCommands ? { end_commands: true } : {}) } }]); },
  launchArgv: codexMachineLaunchArgv,
  buildLaunchCmd: buildCodexMachineAgentCmd,
  resumeArgv: codexMachineResumeArgv,
};

export const MACHINE_SEAT_DRIVERS: readonly MachineSeatDriver[] = [
  CLAUDE_MACHINE_DRIVER,
  CODEX_MACHINE_DRIVER,
  acpDriver(cursorAcp),
  acpDriver(grokAcp),
  acpDriver(antigravityAcp),
  acpDriver(openCodeAcp),
];

/** Resolve the machine-seat driver for a seat metadata record, or null for non-machine (TUI) seats. */
export function machineSeatDriver(meta: MachineSeatMetaPick | null | undefined): MachineSeatDriver | null {
  if (!meta) return null;
  const harness = harnessOf(meta);
  return MACHINE_SEAT_DRIVERS.find(driver => driver.harness === harness) ?? null;
}

export const isMachineSeat = (meta: MachineSeatMetaPick | null | undefined): boolean =>
  machineSeatDriver(meta) !== null;

export const isAcpMachineSeat = (meta: MachineSeatMetaPick | null | undefined): boolean =>
  machineSeatDriver(meta)?.protocol === "acp";

/** Wait for the next end of a turn of an ACP seat after `cursor`. */
export const observeAcpDone = (meta: AgentMetadata, timeoutSeconds: number, cursor?: number | null, signal?: AbortSignal, targetPromptId?: string | null, outMeta?: { sameTurn: boolean }) =>
  observeAcpTurn(machineSeatDriver(meta)!.acp!, meta, timeoutSeconds, cursor, signal, targetPromptId, outMeta);

export const isMachineSeatArtifact = (filename: string): boolean =>
  MACHINE_SEAT_DRIVERS.some(driver => driver.artifactSuffixes.some(suffix => filename.endsWith(suffix)));
