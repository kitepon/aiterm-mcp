// The codex-machine harness (cm-aiterm-elegg, Owner ruling 2026-11-29): Codex run as one resident `codex app-server` (JSON-RPC over stdio) under
// codex-machine-host, its output passed through as data. It shares with the codex (TUI) harness only the binary, the login, the rollout files, the
// hooks and the transcript readers (files, never screens); everything that launches, observes, sends to or stops the seat is here.
// Contract: docs/architecture/codex-machine-stream.md. The codex harness (codex.ts) knows nothing of this module.
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { AitermError } from "../errors.js";
import { windowsAgentArgv, resolveWinPaneShell } from "../agent-resolver.js";
import { tryLoadAgentMetadata } from "../agent-metadata-reader.js";
import { agentsDir, assertSessionName, LAUNCH_ID_RE, shq, type AgentMetadata } from "../agent-shared.js";
import { codexMachineMarker, type CodexMachineStateFile } from "../codex-machine.js";
import { pidNamespaceFilter, readRuntimeProcesses, signalRuntimeProcess } from "../process-runtime.js";
import { codexAgentArgv } from "./codex.js";
import { hookNodeExecutable } from "./claude.js";

export const CODEX_MACHINE_HARNESS = "codex-machine" as const;

/** A seat of this harness: Codex's vendor identity (hooks, rollout, completion) with the machine driver. */
export const isCodexMachine = (meta: Pick<AgentMetadata, "kind" | "codex_harness"> | null | undefined): boolean =>
  meta?.kind === "codex" && meta.codex_harness === CODEX_MACHINE_HARNESS;

/** The seat's data files, one set per launch: app-server's stdout lines unchanged, the lines Aiterm sends to the host, the host's state. */
export function agentCodexMachineFilePath(name: string, launchId: string, kind: "stream" | "input" | "state"): string {
  assertSessionName(name);
  if (!LAUNCH_ID_RE.test(launchId)) throw new AitermError(`Invalid launch_id: ${launchId}`, 2);
  return path.join(agentsDir(), `${name}.${launchId}.codex-${kind === "state" ? "machine-state.json" : `${kind}.jsonl`}`);
}

/** The host's state file, or null before it exists or when it cannot be read whole (the host replaces it atomically). */
export function readCodexMachineState(meta: { aiterm_session: string; launch_id: string }): CodexMachineStateFile | null {
  try {
    const value = JSON.parse(fs.readFileSync(agentCodexMachineFilePath(meta.aiterm_session, meta.launch_id, "state"), "utf8"));
    return value?.schema === "aiterm.codex-machine-state.v1" ? value as CodexMachineStateFile : null;
  } catch { return null; }
}

export type CodexMachineMode = "new" | "resume" | "fork";

/** The pane runs codex-machine-host, which starts `codex [-c ...] app-server`. The launch overrides are the TUI's own (`codexAgentArgv`), minus what
 * the host sends as thread parameters: the model, the first prompt (a 0600 file the host reads once and deletes), the sandbox and the fork source. */
export function codexMachineAgentArgv(bin: string, model: string | null, effort: string | null, prompt: string | null, meta: AgentMetadata, mode: CodexMachineMode = "new"): string[] {
  const tui = codexAgentArgv(bin, null, effort, null, meta, { inlineInstructions: true });
  const overrides: string[] = [];
  let sandbox: string | null = null;
  let devInstructions: string | null = null;
  for (let i = 1; i < tui.length; i++) {
    if (tui[i] === "--sandbox") { sandbox = tui[++i] ?? null; continue; }
    if (tui[i] === "-c") {
      const value = tui[++i];
      if (typeof value === "string" && value.startsWith("developer_instructions=")) {
        devInstructions = value.slice("developer_instructions=".length);
        continue;
      }
      overrides.push("-c", value);
      continue;
    }
    // "fork <id>" (a fork's TUI argv) is the host's --mode fork
  }
  const statePath = agentCodexMachineFilePath(meta.aiterm_session, meta.launch_id, "state");
  let devInstructionsFile: string[] = [];
  if (devInstructions !== null) {
    // Pass developer_instructions via a 0600 file + app-server JSON-RPC developerInstructions (never in argv, avoiding Windows CreateProcessW 32,767-char limit).
    const file = `${statePath}.developer-instructions`;
    fs.writeFileSync(file, devInstructions, { mode: 0o600 });
    devInstructionsFile = ["--developer-instructions-file", file];
  }
  let promptFile: string[] = [];
  if (prompt) {
    const file = `${statePath}.first-prompt`;
    fs.writeFileSync(file, prompt, { mode: 0o600 });
    promptFile = ["--first-prompt-file", file];
  }
  const host = fileURLToPath(new URL("../codex-machine-host.js", import.meta.url));
  if (!fs.existsSync(host)) throw new AitermError(`AGENT_MACHINE_UNAVAILABLE: codex-machine-host not found. Run npm run build: ${host}`, 2);
  const server = process.platform === "win32" ? windowsAgentArgv([bin, ...overrides, "app-server"], () => resolveWinPaneShell("bash")) : [bin, ...overrides, "app-server"];
  const thread = mode === "fork" ? meta.fork_of?.vendor_session_id ?? null : mode === "resume" ? meta.vendor_session_id ?? null : null;
  if (mode !== "new" && !thread) throw new AitermError("AGENT_RESUME_UNSUPPORTED: Cannot confirm Codex's saved conversation ID.", 2);
  const files = (["stream", "input"] as const).map(kind => agentCodexMachineFilePath(meta.aiterm_session, meta.launch_id, kind));
  for (const file of files) fs.closeSync(fs.openSync(file, "a", 0o600)); // exist before the host and the first send
  return [hookNodeExecutable(), host, "--stream-file", files[0], "--input-file", files[1],
    "--state-file", statePath, "--mode", mode, "--cwd", meta.cwd ?? process.cwd(),
    ...(thread ? ["--thread", thread] : []), ...(model ? ["--model", model] : []), ...(sandbox ? ["--sandbox", sandbox] : []),
    ...devInstructionsFile, ...promptFile, "--", ...server];
}

/** The same for a resume of the saved conversation (thread/resume, no first prompt). A fork seat that wakes later resumes its own thread. */
export function codexMachineResumeArgv(bin: string, model: string | null, effort: string | null, meta: AgentMetadata): string[] {
  return codexMachineAgentArgv(bin, model, effort, null, meta, "resume");
}

/** A fresh launch: a fork starts from its source thread, any other seat starts a new thread. */
export function codexMachineLaunchArgv(bin: string, model: string | null, effort: string | null, prompt: string | null, meta: AgentMetadata): string[] {
  return codexMachineAgentArgv(bin, model, effort, prompt, meta, meta.fork_of ? "fork" : "new");
}

/** The typed launch line: every token after the host's own flags may be a path or text, so quote all that are not flags. */
export function buildCodexMachineAgentCmd(bin: string, model: string | null, effort: string | null, prompt: string | null, meta: AgentMetadata): string {
  return codexMachineLaunchArgv(bin, model, effort, prompt, meta).map(arg => (/^--?(?:[a-z][a-z-]*)?$/.test(arg) ? arg : shq(arg))).join(" ");
}

/** What Aiterm's observers read of a machine seat: the one-line form of the host's state, not a pane. */
export function codexMachinePaneObservation(screen: string): import("../agent-shared.js").HarnessPaneObservation | null {
  const machine = codexMachineMarker(screen);
  if (!machine) return null;
  if (machine.state === "idle") return { state: "idle", reason: "composer_ready" };
  if (machine.state === "busy") return { state: "busy", reason: "turn_running" };
  if (machine.state === "blocked") return { state: "blocked", reason: machine.reason ?? "unknown_dialog" };
  return { state: "unknown", reason: machine.state === "exited" ? "harness_exited" : "machine_starting" };
}

/** The host's last turn result is evidence of an interrupt (the rollout row of an interrupted turn is written too, but later). */
export function codexMachineInterruptedAfter(meta: { aiterm_session: string; launch_id: string }, sinceMs: number): boolean {
  const end = readCodexMachineState(meta)?.last_result;
  return end?.status === "interrupted" && Date.parse(end.at) >= sinceMs;
}

/** The running Codex machine seat that holds this thread, or null. A parent's thread id is the only thing a delivery knows; a machine seat has no native socket to find it by. */
export function findCodexMachineSeat(threadId: string): AgentMetadata | null {
  let names: string[];
  try { names = fs.readdirSync(agentsDir()); } catch { return null; }
  const seen = new Set<string>();
  for (const file of names) {
    const match = /^([A-Za-z0-9_-]{1,64})\.[a-f0-9]{32}\.agent\.json$/u.exec(file);
    if (!match || seen.has(match[1])) continue;
    seen.add(match[1]);
    const meta = tryLoadAgentMetadata(match[1]);
    if (isCodexMachine(meta) && meta!.vendor_session_id === threadId) return meta;
  }
  return null;
}

/**
 * Ruling (d): Codex's own writer lock stays; a seat is TUI or machine at a time. Before a machine launch resumes a thread, the seat's own
 * leftover TUI codex (a `codex resume <thread id>` process of an earlier launch) is ended, so the same thread opens without the lock held.
 * Only a codex process that names this exact thread id, in this PID namespace, is touched. Returns how many it ended.
 */
export function endOwnLeftoverTuiCodex(threadId: string | undefined | null, rows = readRuntimeProcesses(), signal: typeof signalRuntimeProcess = signalRuntimeProcess, samePidNamespace: (pid: number) => boolean = pidNamespaceFilter()): number {
  if (!threadId) return 0;
  let ended = 0;
  for (const row of rows) {
    if (row.pid === process.pid || !row.command.includes(threadId)) continue;
    const program = path.basename(row.command.trim().split(/\s+/u)[0] ?? "").toLowerCase().replace(/\.(exe|cmd)$/u, "");
    if (program !== "codex" || /\b(app-server|codex-machine-host)\b/u.test(row.command) || !samePidNamespace(row.pid)) continue;
    try { signal(row, "SIGTERM", false); ended++; } catch { /* already gone */ }
  }
  return ended;
}
