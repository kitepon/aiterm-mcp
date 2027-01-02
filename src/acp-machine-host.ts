#!/usr/bin/env node
// Shared ACP v1 machine host. Runs inside the seat's native session (tmux / psmux) and holds one resident
// ACP stdio child process (Cursor `cursor-agent acp`, Grok `grok agent stdio`, Antigravity `agy acp`).
//   - Every non-auth stdout JSON-RPC line from the child is appended unchanged to the stream file;
//   - Auth exchange lines are never written to the retained stream file;
//   - Caller input lines (user / control / response) are translated into ACP v1 JSON-RPC;
//   - Server-to-client requests (session/request_permission, etc.) are published to state.pending BEFORE their
//     line reaches the stream (N102 invariant), with no auto-answer and no timeout during normal operation;
//   - Explicit session/cancel replies { outcome: { outcome: "cancelled" } } to pending session/request_permission
//     requests per ACP v1 spec and awaits the original session/prompt terminal response;
//   - session/load replay is strictly separated from live turn activity and completion, and a failed or
//     unadvertised load never falls back to session/new.
// Contract: docs/architecture/acp-machine-host.md and docs/architecture/acp-machine-stream.md.
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { createInterface } from "node:readline";
import { writeMachineStateFile } from "./machine-state-file.js";
import { loadMachine } from "./state-machine.js";
import type {
  AcpMachinePending,
  AcpMachineReason,
  AcpMachineStarted,
  AcpMachineState,
  AcpMachineStateFile,
  AcpMachineTurnResult,
  AcpNativeGoal,
} from "./acp-machine.js";

const seatNext = loadMachine(new URL("./acp-seat-state.machine.json", import.meta.url));
const openNext = loadMachine(new URL("./acp-session-open.machine.json", import.meta.url));
const promptNext = loadMachine(new URL("./acp-prompt.machine.json", import.meta.url));
const steerNext = loadMachine(new URL("./acp-steer.machine.json", import.meta.url));
const goalCommandNext = loadMachine(new URL("./acp-goal-command.machine.json", import.meta.url));
const goalInterruptNext = loadMachine(new URL("./acp-goal-interrupt.machine.json", import.meta.url));

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type PendingEntry = AcpMachinePending & { rpcId: string | number };

const isEffortConfigId = (id: string): boolean => id === "reasoning_effort" || id === "thought_level" || id === "effort";

const VALID_STOP_REASONS = new Set(["end_turn", "max_tokens", "max_turn_requests", "refusal", "cancelled"]);

/** One `session/prompt` RPC that has no response yet (docs/architecture/acp-machine-host.md). */
interface InFlightPrompt {
  seq: number;
  rpcId: number;
  promptId: string;
  sessionId: string | null;
  replyTextSinceLastTool: boolean;
  usageSinceLastTool: boolean;
  supersededPromptIds: Array<{ seq: number; promptId: string }>;
  successorRpcId: number | null;
  /** acp-prompt.machine.json. "parked": the agent had finished answering when the successor was sent: its late end_turn is its own turn's end. */
  phase: string;
  /** `_session/steering`: the texts stored into this turn, in the order they were sent. */
  steers: SteerText[];
  /** Set by the cancel control only: a rejected approval also ends a turn as "cancelled". */
  callerCancelled: boolean;
  /** `_session/steering` was refused for this turn: the lines wait for its end. */
  noSteer: boolean;
  /** The texts this `prompt: []` turn was started for: none of them joined the turn before it. */
  wokenPromptIds: string[];
  outcome?: TurnOutcome;
}

interface SteerText {
  seq: number;
  promptId: string;
  /** The step running when the text was stored; a chunk of any other step means the agent has read it. */
  step: string | null;
  /** The step epoch when the text was stored; a newer epoch means a new tool-only step started after openTools drained. */
  epoch: number;
  /** acp-steer.machine.json: "unread" or "read". */
  phase: string;
}

/** A goal command on its way: a typed line (`entry`), a `goal` control (`reply`) or the read after a load (neither). */
interface GoalCommand {
  /** null: only the running goal is stopped (pause). */
  text: string | null;
  entry: InFlightPrompt | null;
  reply: ((error: Json | null) => void) | null;
  rpcId: number | null;
  /** acp-goal-command.machine.json. "accepted": the agent's state is pushed separately, before or after that answer. */
  phase: string;
  pushed: boolean;
  cancelled: boolean;
  /** The goal before the command: an objective is in force once another ID is pushed. */
  priorId: string | null;
}

type TurnOutcome = Pick<AcpMachineTurnResult, "stop_reason" | "error" | "is_error" | "transport_error">;

export type AcpSteerCall = "session/prompt" | "_session/steering";

export interface AcpMachineHostPorts {
  /** One JSON-RPC line to the ACP child's stdin. */
  toChild(line: string): void;
  /** One stdout line (or host synthetic line), appended to the stream file. */
  appendStream(line: string): void;
  /** The state file, replaced atomically. */
  writeState(state: AcpMachineStateFile): void;
  /** Called on unrecoverable startup failure so the CLI entry point stops polling and terminates the child. */
  onFatal?(): void;
  now?: () => string;
  id?: () => string;
}

export interface AcpMachineHostOptions {
  mode: "new" | "load";
  cwd: string;
  /** Required when mode === "load". */
  sessionId?: string | null;
  /** Optional ACP auth methodId (e.g. "cursor_login") to run between initialize and session open. */
  authMethod?: string | null;
  /** Optional MCP servers list passed to session/new or session/load. */
  mcpServers?: Json[];
  /** Optional initial model/mode/config options applied after session open (before idle). */
  initialModel?: string | null;
  initialMode?: string | null;
  /** Seat write-scope policy (e.g. "read-only"); when "read-only", mode-changing controls are refused. */
  writeScope?: string | null;
  initialConfigs?: Array<{ configId: string; value: string }>;
  /** When true, verify mode="load" target sessionId exists in session/list before calling session/load (guards agents like agy that silently create empty sessions on unknown load IDs). */
  verifyLoadViaList?: boolean;
  /** When true (and writeScope !== "read-only"), auto-approve session/request_permission requests without holding in state.pending. */
  autoApprove?: boolean;
  /**
   * How a user line during a turn reaches it (mid-turn steer): another `session/prompt` (agy acp, cursor-agent acp) or
   * `_session/steering` (opencode acp). Without it the line waits for the turn's end.
   */
  steerCall?: AcpSteerCall | null;
  /** opencode-machine: the initial model must be read back from the returned `model` option. */
  confirmModel?: boolean;
  /** The agent's own goal: its slash command, the `_meta` key it pushes the state under, and what the launch before this one last knew. */
  goal?: { command: string; meta: string; prior?: AcpNativeGoal | null } | null;
}

export class AcpMachineHost {
  private state: AcpMachineState = "starting";
  private reason: AcpMachineReason | null = null;
  private pending: PendingEntry[] = [];
  private lastResult: AcpMachineTurnResult | null = null;
  private inputBytes = 0;
  private streamBytes = 0;
  private exited = false;
  private sessionId: string | null = null;
  private session = "opening"; // acp-session-open.machine.json
  /** Insertion order is dispatch order; the last entry is the prompt the running turn answers. */
  private readonly inFlight = new Map<number, InFlightPrompt>();
  private promptSeq = 0;
  /** The one `_session/steering` call out: its text is still the host's to account for. */
  private asking: { line: Json; seq: number; promptId: string; turn: InFlightPrompt; phase: string } | null = null;
  /** Stored texts the ended turn did not read, held until the call out has answered. */
  private unread: SteerText[] = [];
  /** The running step: its message ID, whether it has produced a chunk, the tool calls still open, and epoch. */
  private step: string | null = null;
  private stepShown = false;
  private readonly openTools = new Set<string>();
  private stepEndedAfterTools = false;
  private stepEpoch = 0;
  private started: AcpMachineStarted | undefined;
  private autoApprove: boolean;
  private currentModel: string | null = null;
  private currentMode: string | null = null;
  private currentEffort: string | null = null;
  private readonly modeConfigIds = new Set<string>(["mode"]);
  /** Whether initialize advertised both sessionCapabilities.close and sessionCapabilities.resume. */
  private sessionCloseResume = false;
  /** undefined = not known (after a load, until the agent has said it). */
  private goal: AcpNativeGoal | null | undefined;
  private goalOffered = false;
  private goalUnread: boolean;
  private goalCommand: GoalCommand | null = null;
  /** Active goal run tracked via `_meta[goal.meta]` without sending `prompt: []`. */
  private goalRun: InFlightPrompt | null = null;
  /** acp-goal-interrupt.machine.json: `/goal pause` -> optional `session/close` -> `session/resume`. */
  private interrupt = "none";
  private goalPauseWaiter: (() => void) | null = null;
  private goalInterruptWaiters: Array<(error: Json | null) => void> = [];
  /** A cancelled goal command was accepted: the run it starts is stopped as soon as it shows. */
  private stopGoalRun = false;
  private queue: Json[] = [];
  private nextId = 1;
  private readonly calls = new Map<number, { handler: (message: Json) => void; redactStream?: boolean }>();
  private readonly id: () => string;
  private readonly now: () => string;
  firstPrompt: string | Json[] | null = null;
  /** What the caller wrote of it, without what the launch put in front. */
  firstPromptText: string | null = null;

  constructor(private readonly ports: AcpMachineHostPorts, private readonly options: AcpMachineHostOptions) {
    this.id = ports.id ?? (() => randomUUID());
    this.now = ports.now ?? (() => new Date().toISOString());
    this.autoApprove = options.autoApprove === true && options.writeScope !== "read-only";
    this.goalUnread = options.mode === "load";
    this.goal = this.goalUnread ? undefined : null;
  }

  private get ready(): boolean { return this.session === "ready"; }
  private get loading(): boolean { return this.session === "replaying"; }
  private get goalInterrupting(): boolean { return this.interrupt !== "none"; }

  private moveSession(event: string): void { this.session = openNext(this.session, event) ?? this.session; }
  private moveInterrupt(event: string): void { this.interrupt = goalInterruptNext(this.interrupt, event) ?? this.interrupt; }

  /** Takes the next seat state from acp-seat-state.machine.json; an event it does not draw changes nothing. */
  private move(event: string, reason: AcpMachineReason | null = null): void {
    const next = seatNext(this.state, event) as AcpMachineState | undefined;
    if (next) this.set(next, reason);
  }

  private latestPrompt(): InFlightPrompt | null {
    let latest: InFlightPrompt | null = null;
    for (const entry of this.inFlight.values()) latest = entry;
    return latest;
  }

  private activeTurn(): InFlightPrompt | null {
    return this.latestPrompt() ?? this.goalRun;
  }

  /** The prompt the running turn answers: the last text stored into it, else the latest prompt or goal run. */
  private activePromptId(): string | null {
    const turn = this.activeTurn();
    return turn ? turn.steers.at(-1)?.promptId ?? turn.promptId : this.asking?.promptId ?? this.goalCommand?.entry?.promptId ?? null;
  }

  private resetStep(): void {
    this.step = null;
    this.stepShown = false;
    this.openTools.clear();
    this.stepEndedAfterTools = false;
    this.stepEpoch += 1;
  }

  private publish(): void {
    this.ports.writeState({
      schema: "aiterm.acp-machine-state.v1",
      state: this.state,
      reason: this.reason,
      pending: this.pending.map(({ rpcId: _rpcId, ...rest }) => rest),
      input_bytes_consumed: this.inputBytes,
      session_id: this.sessionId,
      active_prompt_id: this.activePromptId(),
      loading: this.loading,
      ready: this.ready,
      last_result: this.lastResult,
      ...(this.started ? {
        started: this.started,
        current: {
          model: this.currentModel,
          mode: this.currentMode,
          effort: this.currentEffort,
          auto_approve: this.autoApprove,
        },
      } : {}),
      ...(this.options.goal ? { goal: { offered: this.goalOffered, ...(this.goal === undefined ? {} : { current: this.goal }) } } : {}),
      exited: this.exited,
      at: this.now(),
    });
  }

  private set(state: AcpMachineState, reason: AcpMachineReason | null = null): void {
    if (this.state === state && this.reason === reason) return;
    this.state = state;
    this.reason = reason;
    this.publish();
  }

  private append(line: string): void {
    this.ports.appendStream(line);
    this.streamBytes += Buffer.byteLength(line) + 1;
  }

  private call(method: string, params: Json, handler: (message: Json) => void, opts?: { redactStream?: boolean }): number {
    const id = this.nextId++;
    this.calls.set(id, { handler, redactStream: opts?.redactStream });
    this.ports.toChild(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
    return id;
  }

  private notify(method: string, params: Json): void {
    this.ports.toChild(JSON.stringify({ jsonrpc: "2.0", method, params }));
  }

  private failOpen(stage: string, detail: unknown): void {
    this.moveSession("OPEN_FAILED");
    this.pending = [];
    this.append(JSON.stringify({ aiterm: "session_open_failed", stage, error: detail }));
    this.exited = true;
    this.move("OPEN_FAILED");
    this.ports.onFatal?.();
  }

  /** ACP v1 handshake: initialize (advertising no unowned fs/terminal capabilities) -> optional authenticate -> session/new or session/load. */
  start(): void {
    this.publish();
    this.call("initialize", {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: "aiterm-acp-machine", version: "1.0.0" },
    }, initReply => {
      if (initReply.error) { this.failOpen("initialize", initReply.error); return; }
      if (initReply.result?.protocolVersion !== 1) {
        this.failOpen("initialize", { message: `unsupported ACP protocolVersion: ${String(initReply.result?.protocolVersion)}` });
        return;
      }
      const caps = (initReply.result?.agentCapabilities ?? {}) as Json;
      const loadSession = caps.loadSession === true || caps.load_session === true;
      const imageCapable = caps.promptCapabilities?.image === true;
      this.sessionCloseResume = caps.sessionCapabilities?.close != null && caps.sessionCapabilities?.close !== false
        && caps.sessionCapabilities?.resume != null && caps.sessionCapabilities?.resume !== false;

      const sanitizeOpenError = (stage: "session/new" | "session/load", err: unknown): Json => {
        const rec = err && typeof err === "object" ? (err as Json) : {};
        const code = typeof rec.code === "number" ? rec.code : null;
        // errorName is a fixed identifier (never message text), and tells the caller why no session could open.
        const errorName = typeof rec.data?.errorName === "string" && /^[A-Za-z][A-Za-z0-9._-]{0,63}$/.test(rec.data.errorName) ? rec.data.errorName : null;
        return { code, message: `${stage} failed`, ...(errorName ? { errorName } : {}) };
      };

      const openSession = () => {
        const mcpServers = this.options.mcpServers ?? [];
        if (this.options.mode === "load") {
          const targetId = this.options.sessionId;
          if (!targetId) { this.failOpen("session/load", { message: "load mode requires sessionId" }); return; }
          if (!loadSession) {
            this.failOpen("session/load", { message: "ACP agent does not advertise loadSession capability" });
            return;
          }
          const performLoad = () => {
            // Mark loading=true so historical session/update replay is never mistaken for a live turn.
            this.moveSession("LOAD_SENT");
            this.publish();
            // Redact raw session/load replies and sanitize failure diagnostics: mcpServers may carry resolved auth headers.
            this.call("session/load", { sessionId: targetId, cwd: this.options.cwd, mcpServers }, reply => {
              this.moveSession("LOAD_ANSWERED");
              if (reply.error) { this.failOpen("session/load", sanitizeOpenError("session/load", reply.error)); return; }
              this.finishOpen(targetId, reply.result ?? {}, loadSession, imageCapable);
            }, { redactStream: true });
          };
          if (this.options.verifyLoadViaList) {
            const seenCursors = new Set<string>();
            const checkListPage = (cursor?: string) => {
              const params: Json = cursor ? { cwd: this.options.cwd, cursor } : { cwd: this.options.cwd };
              // Redact raw session/list replies: internal resume evidence may contain unrelated session metadata or error details.
              this.call("session/list", params, listReply => {
                if (listReply.error) { this.failOpen("session/load", sanitizeOpenError("session/load", listReply.error)); return; }
                const sessions = Array.isArray(listReply.result?.sessions) ? listReply.result.sessions : [];
                if (sessions.some((s: Json) => s?.sessionId === targetId)) {
                  performLoad();
                  return;
                }
                const nextCursor = typeof listReply.result?.nextCursor === "string" && listReply.result.nextCursor.length > 0
                  ? listReply.result.nextCursor
                  : null;
                if (nextCursor && !seenCursors.has(nextCursor)) {
                  seenCursors.add(nextCursor);
                  checkListPage(nextCursor);
                  return;
                }
                this.failOpen("session/load", { message: `session ${targetId} not found in session/list` });
              }, { redactStream: true });
            };
            checkListPage();
            return;
          }
          performLoad();
          return;
        }
        // Redact raw session/new replies and sanitize failure diagnostics: mcpServers may carry resolved auth headers.
        this.call("session/new", { cwd: this.options.cwd, mcpServers }, reply => {
          if (reply.error || typeof reply.result?.sessionId !== "string" || !reply.result.sessionId) {
            this.failOpen("session/new", reply.error ? sanitizeOpenError("session/new", reply.error) : { code: null, message: "session/new returned no sessionId" });
            return;
          }
          this.finishOpen(reply.result.sessionId, reply.result, loadSession, imageCapable);
        }, { redactStream: true });
      };

      if (this.options.authMethod) {
        // Keep sensitive auth exchange and raw error text out of the retained stream file.
        this.call("authenticate", { methodId: this.options.authMethod }, authReply => {
          if (authReply.error) {
            const code = typeof authReply.error?.code === "number" ? authReply.error.code : null;
            this.failOpen("authenticate", { code, message: "authentication failed" });
            return;
          }
          openSession();
        }, { redactStream: true });
      } else {
        openSession();
      }
    });
  }

  private recordModeConfigIds(configOptions: unknown): void {
    if (!Array.isArray(configOptions)) return;
    for (const entry of configOptions) {
      if (!entry || typeof entry !== "object") continue;
      const opt = entry as Json;
      const id = typeof opt.id === "string" ? opt.id : "";
      if (!id) continue;
      if (opt.category === "mode" || /^(?:mode|(?:permission|approval|sandbox)[_-]?mode)$/i.test(id)) {
        this.modeConfigIds.add(id);
      }
    }
  }

  private isReadOnly(): boolean {
    return this.options.writeScope === "read-only";
  }

  private isModeConfigId(configId: string): boolean {
    return this.modeConfigIds.has(configId) || /^(?:mode|(?:permission|approval|sandbox)[_-]?mode)$/i.test(configId);
  }

  private finishOpen(sessionId: string, result: Json, loadSession: boolean, imageCapable: boolean): void {
    this.sessionId = sessionId;
    const configOptions = Array.isArray(result.configOptions) ? result.configOptions : [];
    this.recordModeConfigIds(configOptions);
    const availableModes = Array.isArray(result.modes?.availableModes)
      ? result.modes.availableModes.map((m: Json) => String(m.id ?? "")).filter(Boolean)
      : [];
    const model = typeof result.models?.currentModelId === "string"
      ? result.models.currentModelId
      : (typeof configOptions.find((c: Json) => c.id === "model")?.currentValue === "string"
        ? configOptions.find((c: Json) => c.id === "model").currentValue : null);
    const mode = typeof result.modes?.currentModeId === "string"
      ? result.modes.currentModeId
      : (typeof configOptions.find((c: Json) => c.id === "mode")?.currentValue === "string"
        ? configOptions.find((c: Json) => c.id === "mode").currentValue : null);
    const effortOpt = configOptions.find((c: Json) => c.id === "reasoning_effort" || c.id === "thought_level" || c.category === "thought_level");
    const effort = typeof effortOpt?.currentValue === "string" ? effortOpt.currentValue : null;
    this.currentModel = model;
    this.currentMode = mode;
    this.currentEffort = effort;
    this.started = {
      session_id: sessionId,
      model,
      mode,
      load_session: loadSession,
      image_capable: imageCapable,
      config_option_ids: configOptions.map((c: Json) => String(c.id ?? "")).filter(Boolean),
      available_modes: availableModes,
    };

    const hasModelsObject = Boolean(result.models && typeof result.models === "object");
    const hasModelConfigOption = configOptions.some((c: Json) => c.id === "model");
    const steps: Array<() => void> = [];

    if (this.options.initialMode && this.options.initialMode !== this.started.mode) {
      const targetMode = this.options.initialMode;
      steps.push(() => {
        this.call("session/set_mode", { sessionId, modeId: targetMode }, reply => {
          if (reply.error) { this.failOpen("initial_mode", reply.error); return; }
          if (this.started) this.started.mode = targetMode;
          this.currentMode = targetMode;
          runNext();
        });
      });
    }

    if (this.options.initialModel && this.options.initialModel !== this.started.model) {
      const targetModel = this.options.initialModel;
      steps.push(() => {
        const method = !hasModelsObject && hasModelConfigOption ? "session/set_config_option" : "session/set_model";
        const params = method === "session/set_config_option"
          ? { sessionId, configId: "model", value: targetModel }
          : { sessionId, modelId: targetModel };
        this.call(method, params, reply => {
          if (reply.error) { this.failOpen("initial_model", reply.error); return; }
          const options = Array.isArray(reply.result?.configOptions) ? reply.result.configOptions as Json[] : [];
          const read = options.find(option => option.id === "model")?.currentValue;
          if (this.options.confirmModel && read !== targetModel) {
            this.failOpen("initial_model", { message: `the agent did not select ${targetModel} (model is ${String(read)})` });
            return;
          }
          if (this.options.confirmModel) this.syncConfigOptions(options);
          if (this.started) this.started.model = targetModel;
          this.currentModel = targetModel;
          runNext();
        });
      });
    }

    for (const cfg of this.options.initialConfigs ?? []) {
      steps.push(() => {
        this.call("session/set_config_option", { sessionId, configId: cfg.configId, value: cfg.value }, reply => {
          if (reply.error) { this.failOpen(`initial_config:${cfg.configId}`, reply.error); return; }
          if (isEffortConfigId(cfg.configId)) this.currentEffort = cfg.value;
          else if (cfg.configId === "model") this.currentModel = cfg.value;
          else if (cfg.configId === "mode") this.currentMode = cfg.value;
          runNext();
        });
      });
    }

    const complete = () => {
      if (this.exited) return;
      this.moveSession("SETTINGS_APPLIED");
      this.append(JSON.stringify({ aiterm: "session_opened", mode: this.options.mode, session_id: sessionId }));
      if (this.firstPrompt !== null) {
        const content = this.firstPrompt;
        this.firstPrompt = null;
        const line = { type: "user", message: { role: "user", content }, uuid: this.id() };
        this.recordPromptText(line.uuid, this.firstPromptText ?? this.promptText(line));
        this.queue.unshift(line);
      }
      this.settle();
      this.publish();
      this.drain();
    };

    const runNext = () => {
      const step = steps.shift();
      if (step) step();
      else complete();
    };

    if (steps.length > 0) this.publish();
    runNext();
  }

  onInputLine(raw: string, bytes: number): void {
    this.inputBytes += bytes;
    if (!raw.trim()) { this.publish(); return; }
    let line: Json;
    try { line = JSON.parse(raw); } catch {
      this.append(JSON.stringify({ aiterm: "input_invalid", raw }));
      this.publish();
      return;
    }
    if (line.type === "user") {
      if (typeof line.uuid !== "string" || !line.uuid) line.uuid = this.id();
      this.recordPromptText(line.uuid, this.promptText(line));
      this.queue.push(line);
      this.drain();
    } else if (line.type === "control") {
      this.control(line);
    } else if (line.type === "response") {
      this.answerPending(line);
    }
    this.publish();
  }

  private promptBlocks(line: Json): Json[] {
    const content = line.message?.content;
    if (typeof content === "string") return [{ type: "text", text: content }];
    return Array.isArray(content) ? content : [{ type: "text", text: String(content ?? "") }];
  }

  private promptText(line: Json): string {
    return this.promptBlocks(line).map(block => block?.type === "text" ? String(block.text ?? "") : `[${block?.type}]`).join("\n");
  }

  /** The agent's stream does not hold what was asked; the completed-turns reader needs it. */
  private recordPromptText(promptId: string, text: string): void {
    this.append(JSON.stringify({ aiterm: "prompt_text", prompt_id: promptId, text }));
  }

  private newPrompt(line: Json): InFlightPrompt {
    return {
      seq: ++this.promptSeq,
      rpcId: 0,
      promptId: typeof line.uuid === "string" && line.uuid ? line.uuid : this.id(),
      sessionId: this.sessionId,
      replyTextSinceLastTool: false,
      usageSinceLastTool: false,
      supersededPromptIds: [],
      successorRpcId: null,
      phase: "alone",
      steers: [],
      callerCancelled: false,
      noSteer: false,
      wokenPromptIds: [],
    };
  }

  private sendPrompt(line: Json): InFlightPrompt {
    const prompt = this.promptBlocks(line);
    const prior = this.latestPrompt();
    const entry = this.newPrompt(line);
    if (this.inFlight.size === 0) this.resetStep();
    if (this.pending.length === 0) this.move("WORK");
    entry.rpcId = this.call("session/prompt", { sessionId: entry.sessionId, prompt }, reply => this.onPromptReply(entry.rpcId, reply));
    if (prior) {
      prior.successorRpcId = entry.rpcId;
      const parked = this.pending.length === 0 && prior.replyTextSinceLastTool && prior.usageSinceLastTool;
      prior.phase = promptNext(prior.phase, parked ? "SUCCESSOR_SENT_WHILE_PARKED" : "SUCCESSOR_SENT") ?? prior.phase;
    }
    this.inFlight.set(entry.rpcId, entry);
    return entry;
  }

  private steer(line: Json): void {
    const promptId = typeof line.uuid === "string" && line.uuid ? line.uuid : this.id();
    this.asking = { line: { ...line, uuid: promptId }, seq: ++this.promptSeq, promptId, turn: this.activeTurn()!, phase: "asking" };
    this.call("_session/steering", { sessionId: this.sessionId, prompt: this.promptBlocks(line) }, reply => this.onSteerReply(reply));
  }

  /** The reply is a receipt, never a turn's end: only the running session/prompt's reply or goal completion is. */
  private onSteerReply(reply: Json): void {
    const asked = this.asking;
    if (!asked) return;
    this.asking = null;
    const injected = !reply.error && reply.result?.outcome === "injected";
    const text: SteerText = { seq: asked.seq, promptId: asked.promptId, step: this.step, epoch: this.stepEpoch, phase: "unread" };
    const outcome = asked.turn.outcome;
    const turnOpen = this.inFlight.has(asked.turn.rpcId) || this.goalRun === asked.turn;
    const next = steerNext(asked.phase, !injected ? "REFUSED" : turnOpen ? "INJECTED_TURN_RUNNING" : outcome?.is_error ? "INJECTED_TURN_FAILED" : "INJECTED_TURN_OVER");
    if (next === "unread") asked.turn.steers.push(text);
    else if (next === "cancelled") this.record(asked.promptId, { stop_reason: "cancelled", error: null, is_error: false, transport_error: false });
    else if (next === "failed") this.record(asked.promptId, outcome!);
    else if (next === "held") this.unread.push(text);
    else {
      asked.turn.noSteer = true;
      this.queue.unshift(asked.line);
    }
    if (this.inFlight.size === 0 && !this.goalRun) this.wake();
    this.drain();
    this.settle();
    this.publish();
  }

  /** One `prompt: []` turn for every stored text no turn read, before the rest of the queue. */
  private wake(): void {
    if (this.asking || this.unread.length === 0 || this.goal?.status === "active" || this.goalRun !== null || this.goalCommand !== null || this.goalInterrupting) return;
    const texts = this.unread.splice(0);
    const last = texts.pop()!;
    const entry = this.sendPrompt({ uuid: last.promptId, message: { content: [] } });
    entry.seq = last.seq;
    entry.supersededPromptIds = texts.map(({ seq, promptId }) => ({ seq, promptId }));
    entry.wokenPromptIds = [...texts, last].map(text => text.promptId);
  }

  /** The goal command a typed line is, or null. */
  private typedGoal(line: Json): string | null {
    const blocks = this.promptBlocks(line);
    const text = blocks.length === 1 && blocks[0].type === "text" ? String(blocks[0].text ?? "").trim() : "";
    return this.goalOffered && /^\S+/.exec(text)?.[0] === this.options.goal?.command ? text : null;
  }

  private startGoalCommand(command: Pick<GoalCommand, "text" | "entry" | "reply">): void {
    this.goalCommand = { ...command, rpcId: null, phase: "waiting", pushed: false, cancelled: false, priorId: null };
    this.advanceGoal();
  }

  /** Called on everything a goal command waits for. No timer: the agent's answer and state, a cancel or the child's exit end it. */
  private advanceGoal(): void {
    const command = this.goalCommand;
    if (!command) return;
    if (command.phase === "waiting") {
      // Wait for any in-flight prompt, active goal run, or ongoing goal interrupt before sending the next goal command.
      if (!command.cancelled && (this.inFlight.size > 0 || this.goal?.status === "active" || this.goalRun !== null || this.goalInterrupting)) return;
      if (command.cancelled || command.text === null) { this.endGoalCommand(command, null); return; }
      command.phase = goalCommandNext(command.phase, "SENT") ?? command.phase;
      command.priorId = this.goal?.id ?? null;
      const rpcId = this.call("session/prompt", { sessionId: this.sessionId, prompt: [{ type: "text", text: command.text }] }, reply => {
        if (this.goalCommand !== command) return;
        if (!command.entry && !command.reply) this.readGoalAnswer(reply);
        if (reply.error || (!command.entry && !command.reply)) this.endGoalCommand(command, reply.error ?? null);
        else { command.phase = goalCommandNext(command.phase, "ACCEPTED") ?? command.phase; this.advanceGoal(); }
        this.drain();
        this.settle();
        this.publish();
      }, { redactStream: !command.entry });
      command.rpcId = rpcId;
      if (command.entry) command.entry.rpcId = rpcId;
      return;
    }
    if (command.phase === "accepted" && (command.pushed || command.cancelled)) this.endGoalCommand(command, null);
  }

  private endGoalCommand(command: GoalCommand, error: Json | null): void {
    this.goalCommand = null;
    const sent = command.phase !== "waiting";
    command.phase = goalCommandNext(command.phase, "ENDED") ?? command.phase;
    if (error) {
      if (command.entry) this.complete(command.entry, { stop_reason: null, error: String(error.message ?? JSON.stringify(error)), is_error: true, transport_error: false });
      command.reply?.(error);
      return;
    }
    if (command.cancelled) {
      this.stopGoalRun = sent;
      if (command.entry) this.complete(command.entry, { stop_reason: "cancelled", error: null, is_error: false, transport_error: false });
      command.reply?.({ message: "cancelled", code: "goal_cancelled" });
      if (this.stopGoalRun && this.goal?.status === "active") {
        this.stopGoalRun = false;
        this.interruptGoalRun();
      }
      return;
    }
    if (!this.joinGoal(command.entry, command.rpcId) && command.entry)
      this.complete(command.entry, { stop_reason: "end_turn", error: null, is_error: false, transport_error: false });
    command.reply?.(null);
  }

  /**
   * OpenCode 2.7.0 runs an active goal autonomously outside `session/prompt` (and sending `prompt: []` injects an
   * empty user turn into `session_inbox`). Track the run directly via `_meta[goal.meta]` using the command's rpcId.
   */
  private joinGoal(line: InFlightPrompt | null = null, rpcId: number | null = null): boolean {
    if (this.goal?.status !== "active" || !this.ready || this.inFlight.size > 0 || this.goalRun !== null || this.asking || this.goalCommand || this.goalInterrupting) return false;
    const entry = line ?? this.newPrompt({});
    entry.rpcId = line?.rpcId || rpcId || 0;
    entry.sessionId = this.sessionId;
    if (!line) this.recordPromptText(entry.promptId, `[goal] ${this.goal.objective}`);
    this.resetStep();
    this.goalRun = entry;
    if (this.stopGoalRun) {
      this.stopGoalRun = false;
      this.interruptGoalRun();
    }
    return true;
  }

  /** Cancel pending permissions, send `/goal pause`, and when supported cycle `session/close` -> `session/resume`. */
  private interruptGoalRun(onDone?: (error: Json | null) => void): void {
    if (onDone) this.goalInterruptWaiters.push(onDone);
    if (this.goalInterrupting) return;
    if (this.exited || this.sessionId === null) {
      const waiters = this.goalInterruptWaiters.splice(0);
      for (const wait of waiters) wait({ message: "session exited" });
      return;
    }
    this.moveInterrupt("START");
    const kept: PendingEntry[] = [];
    for (const entry of this.pending) {
      if (entry.method === "session/request_permission") {
        this.ports.toChild(JSON.stringify({ jsonrpc: "2.0", id: entry.rpcId, result: { outcome: { outcome: "cancelled" } } }));
      } else {
        kept.push(entry);
      }
    }
    this.pending = kept;
    if (this.goalRun) this.goalRun.callerCancelled = true;
    this.settle();
    const sessionId = this.sessionId;
    const finish = (error: Json | null) => {
      if (this.exited) return;
      this.moveInterrupt("FINISHED");
      this.resetStep();
      if (this.goalRun) {
        const run = this.goalRun;
        this.goalRun = null;
        this.complete(run, { stop_reason: "cancelled", error: null, is_error: false, transport_error: false });
      }
      const waiters = this.goalInterruptWaiters.splice(0);
      for (const wait of waiters) wait(error);
      this.advanceGoal();
      this.drain();
      this.settle();
      this.publish();
    };
    const pauseCmd = `${this.options.goal?.command ?? "/goal"} pause`;
    this.call("session/prompt", { sessionId, prompt: [{ type: "text", text: pauseCmd }] }, pauseReply => {
      if (this.exited) return;
      const errMsg = String(pauseReply.error?.message ?? "");
      const tolerated = !pauseReply.error
        || /no goal to pause|not active|not running|no active goal|not paused/i.test(errMsg)
        || this.goal?.status !== "active";
      const pauseError = tolerated ? null : (pauseReply.error as Json);
      const afterPause = () => {
        if (this.exited) return;
        if (!this.sessionCloseResume) { finish(pauseError); return; }
        this.moveInterrupt("CLOSE_SENT");
        this.call("session/close", { sessionId }, closeReply => {
          if (this.exited) return;
          if (closeReply.error) { finish(closeReply.error as Json); return; }
          this.moveInterrupt("CLOSED");
          this.call("session/resume", { sessionId, cwd: this.options.cwd, mcpServers: this.options.mcpServers ?? [] }, resumeReply => {
            if (this.exited) return;
            if (resumeReply.error) {
              const resumeErrMsg = String(resumeReply.error.message ?? JSON.stringify(resumeReply.error));
              this.moveInterrupt("RESUME_FAILED");
              this.goalPauseWaiter = null;
              this.resetStep();
              if (this.goalRun) {
                const run = this.goalRun;
                this.goalRun = null;
                this.complete(run, { stop_reason: null, error: resumeErrMsg, is_error: true, transport_error: true });
              }
              const waiters = this.goalInterruptWaiters.splice(0);
              for (const wait of waiters) wait(resumeReply.error as Json);
              if (this.goalCommand) {
                const cmd = this.goalCommand;
                this.goalCommand = null;
                if (cmd.entry) this.complete(cmd.entry, { stop_reason: null, error: resumeErrMsg, is_error: true, transport_error: true });
                cmd.reply?.(resumeReply.error as Json);
              }
              this.failOpen("session/resume", resumeReply.error);
              return;
            }
            if (Array.isArray(resumeReply.result?.configOptions)) {
              this.recordModeConfigIds(resumeReply.result.configOptions);
              this.syncConfigOptions(resumeReply.result.configOptions);
            }
            finish(pauseError);
          }, { redactStream: true });
        }, { redactStream: true });
      };
      // OpenCode 2.7.0 replies to `/goal pause` before pushing `_meta["opencode/goal"]` status:"paused".
      // Wait for that push before `session/close` detaches the session and drops pending updates.
      if (!pauseReply.error && this.goal?.status === "active") {
        this.moveInterrupt("PAUSE_NOT_PUSHED_YET");
        this.goalPauseWaiter = afterPause;
        return;
      }
      afterPause();
    }, { redactStream: true });
  }

  private completeGoalRunIfEnded(): void {
    const run = this.goalRun;
    if (!run || this.goal?.status === "active" || this.goalInterrupting) return;
    this.goalRun = null;
    const status = this.goal?.status ?? null;
    const reason = this.goal?.reason ?? null;
    let outcome: TurnOutcome;
    if (status === "complete") {
      outcome = { stop_reason: "end_turn", error: null, is_error: false, transport_error: false };
    } else if (run.callerCancelled) {
      outcome = { stop_reason: "cancelled", error: null, is_error: false, transport_error: false };
    } else if (status === "paused" && reason && /^The (?:session failed:|goal stopped after an error\b)/i.test(reason)) {
      outcome = { stop_reason: null, error: reason, is_error: true, transport_error: false };
    } else {
      outcome = { stop_reason: "end_turn", error: null, is_error: false, transport_error: false };
    }
    if (!run.callerCancelled && !outcome.is_error) {
      this.unread.push(...run.steers.filter(text => text.phase !== "read"));
      run.steers = run.steers.filter(text => text.phase === "read");
    }
    this.complete(run, outcome);
    this.wake();
  }

  private onGoalPushed(value: unknown): void {
    const goal = value as Json | null;
    if (goal !== null && ![goal?.id, goal?.objective, goal?.status].every(field => typeof field === "string")) return;
    const number = (field: unknown) => typeof field === "number" ? field : null;
    this.goal = goal && { id: goal.id, objective: goal.objective, status: goal.status, reason: typeof goal.reason === "string" ? goal.reason : null,
      rounds: number(goal.rounds), maxRounds: number(goal.maxRounds), updatedAt: number(goal.updatedAt) };
    this.goalUnread = false;
    const command = this.goalCommand;
    if (command && command.phase !== "waiting") {
      const argument = command.text!.slice(this.options.goal!.command.length).trim();
      command.pushed = argument === "clear" ? this.goal === null : argument === "resume" ? this.goal?.status === "active"
        : argument === "pause" ? this.goal?.status === "paused" : this.goal !== null && this.goal.id !== command.priorId;
    }
    if (this.stopGoalRun && this.goal?.status !== "active") this.stopGoalRun = false;
    if (this.goalPauseWaiter && this.goal?.status !== "active") {
      const resume = this.goalPauseWaiter;
      this.goalPauseWaiter = null;
      resume();
    }
    this.advanceGoal();
    this.completeGoalRunIfEnded();
    this.joinGoal();
    this.drain();
    this.settle();
    this.publish();
  }

  /** After a load the agent pushes nothing. Its answer to the bare command is an error text: state word, objective, reason, usage. */
  private readGoalAnswer(reply: Json): void {
    const text = String(reply.error?.message ?? "").replace(/^Internal error: /, "");
    const prior = this.options.goal?.prior;
    const status = /^Goal (\S+): /.exec(text);
    if (text.startsWith("Usage:")) this.goal = null;
    else if (prior && status && text.slice(status[0].length).startsWith(`${prior.objective}\n`)) {
      const reason = text.slice(status[0].length + prior.objective.length).replace(/\nUsage:[^\n]*$/, "").trim();
      this.goal = { ...prior, status: status[1]!, reason: reason || null };
    }
  }

  private goalControl(request: Json, reply: (ok: boolean, body: Json) => void): void {
    const option = this.options.goal;
    const refuse = (code: string) => reply(false, { error: { code, message: code } });
    if (!option || !this.goalOffered) return refuse("native_goal_unsupported");
    const running = this.goal?.status === "active" || this.goalRun !== null;
    const { action, objective } = request;
    if (action === "create" && this.goal !== null) return refuse(this.goal ? "goal_already_exists" : "native_goal_state_unread");
    if (action === "pause" && !running) return refuse("goal_not_active");
    if (action !== "create" && this.goal === null) return refuse("goal_missing");
    if (action === "resume" && this.goal && this.goal.status !== "paused") return refuse("goal_not_paused");
    if (!this.ready || this.goalCommand || this.goalInterrupting || this.asking || this.queue.length > 0 || (this.inFlight.size > 0 && !running)) return refuse("goal_seat_busy");
    if (action === "pause") {
      if (this.inFlight.size > 0) this.control({ type: "control", request: { subtype: "cancel" } });
      this.interruptGoalRun(error => { this.publish(); error ? reply(false, { error }) : reply(true, { result: { goal: this.goal } }); });
      this.settle();
      return;
    }
    if (running) {
      if (this.inFlight.size > 0) this.control({ type: "control", request: { subtype: "cancel" } });
      this.interruptGoalRun(error => {
        if (error && this.goalCommand?.phase === "waiting") this.endGoalCommand(this.goalCommand, error);
      });
    }
    this.startGoalCommand({
      text: `${option.command} ${action === "create" || action === "edit" ? objective : action}`,
      entry: null,
      reply: error => { this.publish(); error ? reply(false, { error }) : reply(true, { result: { goal: this.goal } }); },
    });
    this.settle();
  }

  /** A line that ends without a prompt of its own. */
  private record(promptId: string | null, outcome: TurnOutcome): void {
    const record: AcpMachineTurnResult = { at: this.now(), prompt_id: promptId, session_id: this.sessionId, ...outcome, stream_cursor: this.streamBytes };
    this.append(JSON.stringify({ aiterm: "prompt_completed", rpc_id: null, ...record }));
  }

  private onPromptReply(rpcId: number, reply: Json): void {
    const entry = this.inFlight.get(rpcId);
    // Already absorbed into a successor that answered first.
    if (!entry) return;
    const rawStopReason = typeof reply.result?.stopReason === "string" ? reply.result.stopReason : null;
    const validStopReason = rawStopReason !== null && VALID_STOP_REASONS.has(rawStopReason) ? rawStopReason : null;
    const protocolError = !reply.error && validStopReason === null
      ? `ACP protocol error: missing or invalid stopReason (${String(reply.result?.stopReason)})`
      : null;
    const errMsg = reply.error ? String(reply.error.message ?? JSON.stringify(reply.error)) : protocolError;
    const isError = Boolean(reply.error || protocolError);
    const successor = entry.successorRpcId === null ? undefined : this.inFlight.get(entry.successorRpcId);
    const answered = !successor ? "ANSWERED_NO_SUCCESSOR" : validStopReason === "end_turn" && !isError ? "ANSWERED_END_TURN" : "ANSWERED_OTHERWISE";
    const phase = promptNext(entry.phase, answered) ?? entry.phase;
    if (successor && phase === "absorbed") {
      // Mid-turn steer: the successor carries this turn on and records its end.
      this.absorb(entry, successor);
    } else {
      // Predecessors that have not answered yet belong to this turn too (responses out of order).
      // Newest first, so a chain p1 -> p2 -> p3 is claimed link by link.
      let next = rpcId;
      for (const earlier of [...this.inFlight.values()].reverse()) {
        if (earlier.successorRpcId !== next || promptNext(earlier.phase, "SUCCESSOR_ANSWERED_FIRST") !== "absorbed") continue;
        next = earlier.rpcId;
        this.absorb(earlier, entry);
      }
      this.inFlight.delete(rpcId);
      if (!entry.callerCancelled && !isError) {
        this.unread.push(...entry.steers.filter(text => text.phase !== "read"));
        entry.steers = entry.steers.filter(text => text.phase === "read");
      }
      this.complete(entry, { stop_reason: validStopReason, error: errMsg, is_error: isError, transport_error: false });
      this.advanceGoal();
      this.wake();
    }
    // Drain first: a queued prompt keeps the state "busy", with no "idle" write between turns.
    this.drain();
    this.settle();
    this.publish();
  }

  private absorb(from: InFlightPrompt, into: InFlightPrompt): void {
    from.phase = "absorbed";
    into.supersededPromptIds = [...into.supersededPromptIds, ...from.supersededPromptIds, { seq: from.seq, promptId: from.promptId }]
      .sort((a, b) => a.seq - b.seq);
    this.inFlight.delete(from.rpcId);
  }

  /** Persist the durable per-prompt correlation in the stream BEFORE advancing state or draining the next queued prompt. */
  private complete(entry: InFlightPrompt, outcome: TurnOutcome): void {
    entry.outcome = outcome;
    entry.phase = "completed";
    // Chronological: the first id is the prompt that started the turn, the last one names its end.
    const ids = [...entry.supersededPromptIds, entry, ...entry.steers].sort((a, b) => a.seq - b.seq).map(p => p.promptId);
    const promptId = ids.pop()!;
    const record: AcpMachineTurnResult = {
      at: this.now(),
      prompt_id: promptId,
      session_id: entry.sessionId,
      ...outcome,
      stream_cursor: this.streamBytes,
      ...(ids.length > 0 ? { steered: true, superseded_prompt_ids: ids } : {}),
      ...(entry.wokenPromptIds.length > 0 ? { next_turn_prompt_ids: entry.wokenPromptIds } : {}),
    };
    this.append(JSON.stringify({ aiterm: "prompt_completed", rpc_id: entry.rpcId, ...record }));
    this.lastResult = { ...record, stream_cursor: this.streamBytes };
  }

  /** What the agent has done in the running turn since its last tool call: the basis of parked detection. */
  private trackTurnProgress(update: Json | undefined): void {
    const turn = this.latestPrompt();
    if (!turn || !update) return;
    const reset = () => { turn.replyTextSinceLastTool = false; turn.usageSinceLastTool = false; };
    switch (update.sessionUpdate) {
      case "tool_call":
      case "tool_call_update":
        // Open tool calls do not matter: agy keeps a background task's call in_progress after the turn has answered.
        reset();
        break;
      case "agent_thought_chunk":
        if (turn.usageSinceLastTool) reset();
        break;
      case "agent_message_chunk":
        if (update.content?.text) turn.replyTextSinceLastTool = true;
        break;
      case "usage_update":
        turn.usageSinceLastTool = true;
        break;
    }
  }

  /** opencode acp: what shows that a step is running and can no longer read a text stored from now on. */
  private trackStep(update: Json | undefined): void {
    if (update?.sessionUpdate === "agent_message_chunk" || update?.sessionUpdate === "agent_thought_chunk") {
      // A thought or text part's ID is its step's ID plus `:reasoning:<n>` or `:text:<n>`.
      const msgStep = typeof update.messageId === "string" ? update.messageId.replace(/:(?:reasoning|text):\d+$/, "") : null;
      if (this.stepEndedAfterTools || (msgStep !== null && msgStep !== this.step)) this.stepEpoch += 1;
      this.stepEndedAfterTools = false;
      this.step = msgStep;
      this.stepShown = true;
      for (const text of this.activeTurn()?.steers ?? []) {
        if (text.epoch < this.stepEpoch || (this.step !== null && this.step !== text.step)) text.phase = steerNext(text.phase, "STEP_MOVED_ON") ?? text.phase;
      }
    } else if ((update?.sessionUpdate === "tool_call" || update?.sessionUpdate === "tool_call_update") && typeof update.toolCallId === "string") {
      if (update.status === "completed" || update.status === "failed") {
        // The step ends with its last tool: the next one has shown nothing yet.
        if (this.openTools.delete(update.toolCallId) && this.openTools.size === 0) {
          this.stepShown = false;
          this.stepEndedAfterTools = true;
        }
      } else if (update.sessionUpdate === "tool_call" || update.status) {
        if (this.stepEndedAfterTools && this.openTools.size === 0) {
          // A new tool-only step started without a text/thought chunk: earlier steers were already read.
          this.stepEpoch += 1;
          this.stepEndedAfterTools = false;
          this.step = null;
          for (const text of this.activeTurn()?.steers ?? []) if (text.epoch < this.stepEpoch) text.phase = steerNext(text.phase, "STEP_MOVED_ON") ?? text.phase;
        }
        this.openTools.add(update.toolCallId);
      }
    }
  }

  private control(line: Json): void {
    const id = typeof line.request_id === "string" ? line.request_id : `aiterm-${this.id()}`;
    const request = (line.request ?? {}) as Json;
    const reply = (ok: boolean, body: Json) => this.append(JSON.stringify({ aiterm: "control_response", request_id: id, ok, ...body }));
    const forward = (method: string, params: Json) => this.call(method, params, message =>
      message.error ? reply(false, { error: message.error }) : reply(true, { result: message.result ?? {} }),
    );
    switch (request.subtype) {
      case "cancel": {
        const droppedFirst = this.firstPrompt !== null;
        this.firstPrompt = null; this.firstPromptText = null;
        const dropped = [...this.unread.splice(0), ...this.queue.splice(0).map(entry =>
          ({ promptId: typeof entry.uuid === "string" && entry.uuid ? entry.uuid : null }))];
        for (const { promptId } of dropped) this.record(promptId, { stop_reason: "cancelled", error: null, is_error: false, transport_error: false });
        if (this.asking) this.asking.phase = steerNext(this.asking.phase, "CANCEL") ?? this.asking.phase;
        const goalCommand = this.goalCommand?.entry || this.goalCommand?.reply ? this.goalCommand : null;
        if (goalCommand) { goalCommand.cancelled = true; this.advanceGoal(); }
        for (const entry of this.inFlight.values()) entry.callerCancelled = true;
        if (this.goalRun) this.goalRun.callerCancelled = true;
        if (this.sessionId === null || this.inFlight.size === 0) {
          if (this.goalRun && this.sessionId !== null) {
            const promptId = this.activePromptId();
            this.interruptGoalRun();
            reply(true, { result: { cancelled: true, prompt_id: promptId, ...(dropped.length > 0 ? { dropped_queued: dropped.length } : {}) } });
            return;
          }
          if (droppedFirst || dropped.length > 0 || this.asking || goalCommand || this.goalInterrupting) {
            reply(true, { result: { cancelled: true, prompt_id: null, dropped_queued: dropped.length } });
          } else {
            reply(true, { result: { cancelled: false, reason: "no_active_turn" } });
          }
          return;
        }
        // ACP v1 spec: send session/cancel notification AND respond with cancelled outcome to all pending
        // session/request_permission calls, then await the original session/prompt terminal response.
        this.notify("session/cancel", { sessionId: this.sessionId });
        const kept: PendingEntry[] = [];
        for (const entry of this.pending) {
          if (entry.method === "session/request_permission") {
            this.ports.toChild(JSON.stringify({ jsonrpc: "2.0", id: entry.rpcId, result: { outcome: { outcome: "cancelled" } } }));
          } else {
            kept.push(entry);
          }
        }
        this.pending = kept;
        this.settleAfterPendingChange();
        reply(true, { result: { cancelled: true, prompt_id: this.activePromptId(), ...(dropped.length > 0 ? { dropped_queued: dropped.length } : {}) } });
        return;
      }
      case "set_mode": {
        if (!this.ready || this.sessionId === null) { reply(false, { error: { message: "session not ready" } }); return; }
        if (this.isReadOnly()) {
          reply(false, { error: { code: "WRITE_SCOPE_READ_ONLY", message: "set_mode is forbidden on a read-only seat" } });
          return;
        }
        const modeId = typeof request.modeId === "string" ? request.modeId : "";
        if (!modeId) { reply(false, { error: { message: "set_mode requires modeId" } }); return; }
        this.call("session/set_mode", { sessionId: this.sessionId, modeId }, message => {
          if (message.error) { reply(false, { error: message.error }); return; }
          this.currentMode = modeId;
          this.publish();
          reply(true, { result: message.result ?? {} });
        });
        return;
      }
      case "set_config_option": {
        if (!this.ready || this.sessionId === null) { reply(false, { error: { message: "session not ready" } }); return; }
        const configId = typeof request.configId === "string" ? request.configId : "";
        if (!configId || request.value === undefined) { reply(false, { error: { message: "set_config_option requires configId and value" } }); return; }
        if (this.isReadOnly() && this.isModeConfigId(configId)) {
          reply(false, { error: { code: "WRITE_SCOPE_READ_ONLY", message: `set_config_option(${configId}) is forbidden on a read-only seat` } });
          return;
        }
        this.call("session/set_config_option", { sessionId: this.sessionId, configId, value: request.value }, message => {
          if (message.error) { reply(false, { error: message.error }); return; }
          const strVal = typeof request.value === "string" ? request.value : null;
          if (configId === "model" && strVal) this.currentModel = strVal;
          else if (configId === "mode" && strVal) this.currentMode = strVal;
          else if (isEffortConfigId(configId) && strVal) this.currentEffort = strVal;
          if (Array.isArray(message.result?.configOptions)) this.syncConfigOptions(message.result.configOptions);
          this.publish();
          reply(true, { result: message.result ?? {} });
        });
        return;
      }
      case "set_model": {
        if (!this.ready || this.sessionId === null) { reply(false, { error: { message: "session not ready" } }); return; }
        const modelId = typeof request.modelId === "string" ? request.modelId : "";
        if (!modelId) { reply(false, { error: { message: "set_model requires modelId" } }); return; }
        this.call("session/set_model", { sessionId: this.sessionId, modelId }, message => {
          if (message.error) { reply(false, { error: message.error }); return; }
          this.currentModel = modelId;
          this.publish();
          reply(true, { result: message.result ?? {} });
        });
        return;
      }
      case "set_auto_approve": {
        if (typeof request.enabled !== "boolean") { reply(false, { error: { message: "set_auto_approve requires boolean enabled" } }); return; }
        if (request.enabled && this.isReadOnly()) {
          reply(false, { error: { code: "WRITE_SCOPE_READ_ONLY", message: "set_auto_approve(true) is forbidden on a read-only seat" } });
          return;
        }
        this.autoApprove = request.enabled;
        this.publish();
        reply(true, { result: { auto_approve: this.autoApprove } });
        return;
      }
      case "goal":
        this.goalControl(request, reply);
        return;
      default:
        reply(false, { error: { message: `unknown control subtype: ${String(request.subtype)}` } });
    }
  }

  private answerPending(line: Json): void {
    const reqId = String(line.request_id);
    const index = this.pending.findIndex(p => p.request_id === reqId);
    if (index < 0) {
      // Emit a correlated stream notice so a caller never mistakes input_bytes_consumed for an accepted answer.
      this.append(JSON.stringify({ aiterm: "response_not_pending", request_id: reqId }));
      return;
    }
    const [entry] = this.pending.splice(index, 1);
    const body = line.error !== undefined ? { error: line.error } : { result: line.result ?? {} };
    this.ports.toChild(JSON.stringify({ jsonrpc: "2.0", id: entry.rpcId, ...body }));
    this.drain();
    this.settleAfterPendingChange();
  }

  private settleAfterPendingChange(): void {
    if (this.pending.length > 0) {
      const next = this.pending[0];
      this.move("REQUEST_WAITS", next.method === "session/request_permission" ? "tool_approval" : "unknown_dialog");
      return;
    }
    if (!this.ready || this.sessionId === null) {
      this.move("NOT_READY");
      return;
    }
    this.move(this.working() ? "WORK" : "NO_WORK");
  }

  /** The read after a load is no work of the seat's: it stays idle and only holds the queue. */
  private working(): boolean {
    return this.inFlight.size > 0 || this.goalRun !== null || this.goalInterrupting || this.asking !== null || Boolean(this.goalCommand?.entry || this.goalCommand?.reply);
  }

  private settle(): void {
    if (this.pending.length > 0) {
      const next = this.pending[0];
      this.move("REQUEST_WAITS", next.method === "session/request_permission" ? "tool_approval" : "unknown_dialog");
      return;
    }
    if (!this.ready || this.sessionId === null) {
      this.move("NOT_READY");
      return;
    }
    if (this.working()) {
      this.move("WORK");
      return;
    }
    this.move("NO_WORK");
  }

  private drain(): void {
    if (this.goalUnread && this.goalOffered && this.ready && this.inFlight.size === 0 && !this.goalRun && !this.asking && !this.goalCommand && !this.goalInterrupting) {
      this.goalUnread = false;
      this.startGoalCommand({ text: this.options.goal!.command, entry: null, reply: null });
    }
    // One steer call at a time, and nothing overtakes it: the texts keep the caller's order.
    while (this.ready && this.sessionId !== null && this.pending.length === 0 && this.queue.length > 0 && !this.asking && !this.goalCommand && !this.goalInterrupting) {
      const turn = this.activeTurn();
      const goal = turn ? null : this.typedGoal(this.queue[0]!);
      if (goal !== null) {
        this.startGoalCommand({ text: goal, entry: this.newPrompt(this.queue.shift()!), reply: null });
        this.settle();
      } else if (!turn || this.options.steerCall === "session/prompt") {
        if (this.goalRun) break;
        this.sendPrompt(this.queue.shift()!);
      } else if (this.options.steerCall === "_session/steering" && !turn.noSteer && (this.stepShown || this.openTools.size > 0)) this.steer(this.queue.shift()!);
      else break;
    }
  }

  private syncConfigOptions(configOptions: unknown): void {
    if (!Array.isArray(configOptions)) return;
    for (const entry of configOptions) {
      if (!entry || typeof entry !== "object") continue;
      const opt = entry as Json;
      if (typeof opt.currentValue !== "string") continue;
      if (opt.id === "model") this.currentModel = opt.currentValue;
      else if (opt.id === "mode") this.currentMode = opt.currentValue;
      else if (isEffortConfigId(String(opt.id)) || opt.category === "thought_level") this.currentEffort = opt.currentValue;
    }
  }

  private autoApproveOptionId(params: Json | undefined): string | null {
    const options = Array.isArray(params?.options) ? params.options : [];
    const allowOnce = options.filter((opt: Json) => opt?.kind === "allow_once" && typeof opt.optionId === "string" && opt.optionId.length > 0);
    if (allowOnce.length === 1) return allowOnce[0].optionId as string;
    const allowAlways = options.filter((opt: Json) => opt?.kind === "allow_always" && typeof opt.optionId === "string" && opt.optionId.length > 0);
    if (allowAlways.length === 1) return allowAlways[0].optionId as string;
    return null;
  }

  onChildLine(raw: string): void {
    let message: Json | null = null;
    try { message = JSON.parse(raw); } catch { /* appended below, unchanged */ }

    if (message?.method === "session/update") {
      const update = message.params?.update;
      // session/load replay is history, not live turn activity.
      if (!this.loading) { this.trackTurnProgress(update); this.trackStep(update); }
      if (update?.sessionUpdate === "config_option_update") {
        this.recordModeConfigIds(update.configOptions);
        this.syncConfigOptions(update.configOptions);
        this.publish();
      } else if (update?.sessionUpdate === "current_mode_update" && typeof update.currentModeId === "string") {
        this.currentMode = update.currentModeId;
        this.publish();
      }
    }

    // Check if this is a response to a redacted call (e.g. authenticate) before appending to stream.
    const isReply = message && message.id !== undefined && message.method === undefined;
    const callEntry = isReply && typeof message!.id === "number" ? this.calls.get(message!.id) : undefined;

    const lineStart = this.streamBytes;
    const isServerRequest = Boolean(message && message.id !== undefined && typeof message.method === "string");
    let autoApprovedOption: string | null = null;
    if (isServerRequest) {
      const method = String(message!.method);
      if (this.autoApprove && !this.isReadOnly() && method === "session/request_permission") {
        autoApprovedOption = this.autoApproveOptionId(message!.params as Json | undefined);
      }
      if (!autoApprovedOption) {
        // Publish pending BEFORE appending the line to the stream (N102 ordering invariant). No auto-answer, no timeout.
        const reason: AcpMachineReason = method === "session/request_permission" ? "tool_approval" : "unknown_dialog";
        this.pending = [...this.pending, {
          request_id: String(message!.id),
          rpcId: message!.id,
          method,
          stream_offset: lineStart,
          stream_end: lineStart + Buffer.byteLength(raw) + 1,
        }];
        this.move("REQUEST_WAITS", reason);
        this.publish();
      }
    }

    // session/load replays the whole conversation as session/update notifications; the earlier stream already has it.
    const replay = this.loading && message !== null && message.id === undefined && message.method === "session/update";
    if (!callEntry?.redactStream && !replay) {
      this.append(raw);
    }

    if (autoApprovedOption && message) {
      this.ports.toChild(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { outcome: { outcome: "selected", optionId: autoApprovedOption } } }));
      return;
    }

    if (!message) return;
    const update = message.method === "session/update" ? message.params?.update : null;
    if (this.options.goal && update?.sessionUpdate === "available_commands_update" && Array.isArray(update.availableCommands)) {
      this.goalOffered = update.availableCommands.some((command: Json) => `/${command?.name}` === this.options.goal!.command);
      this.drain();
      this.publish();
    }
    if (this.options.goal && !this.loading && update?._meta?.[this.options.goal.meta] !== undefined) this.onGoalPushed(update._meta[this.options.goal.meta]);
    // A line held until the step showed something can go now.
    if (message.method === "session/update" && this.options.steerCall === "_session/steering" && !this.loading) this.drain();
    if (isReply && typeof message.id === "number" && callEntry) {
      this.calls.delete(message.id);
      callEntry.handler(message);
    }
  }

  onChildExit(): void {
    if (this.exited) return;
    this.exited = true;
    this.moveSession("CHILD_EXITED");
    // Unfinished steer chains end as one turn; parked turns end on their own.
    for (const entry of [...this.inFlight.values()]) {
      const successor = entry.successorRpcId === null ? undefined : this.inFlight.get(entry.successorRpcId);
      if (successor && promptNext(entry.phase, "CHILD_EXITED") === "absorbed") this.absorb(entry, successor);
    }
    for (const entry of this.inFlight.values()) {
      this.complete(entry, { stop_reason: null, error: "ACP child process exited before session/prompt completed", is_error: true, transport_error: true });
    }
    this.inFlight.clear();
    const lost: TurnOutcome = { stop_reason: null, error: "ACP child process exited before queued prompt started", is_error: true, transport_error: true };
    if (this.goalRun) { this.complete(this.goalRun, lost); this.goalRun = null; }
    this.moveInterrupt("CHILD_EXITED");
    this.goalPauseWaiter = null;
    for (const wait of this.goalInterruptWaiters.splice(0)) wait({ message: lost.error });
    for (const text of this.unread.splice(0)) this.record(text.promptId, lost);
    if (this.asking) this.record(this.asking.promptId, lost);
    this.asking = null;
    if (this.goalCommand?.entry) this.complete(this.goalCommand.entry, lost);
    this.goalCommand?.reply?.({ message: lost.error });
    this.goalCommand = null;
    for (const entry of this.queue.splice(0)) this.record(typeof entry.uuid === "string" && entry.uuid ? entry.uuid : null, lost);
    this.state = (seatNext(this.state, "CHILD_EXITED") ?? this.state) as AcpMachineState;
    this.reason = null;
    this.pending = [];
    this.publish();
  }
}

export function parseAcpHostArgs(argv: string[]): { flag(name: string): string | null; flags(name: string): string[]; has(name: string): boolean; child: string[] } {
  const split = argv.indexOf("--");
  const own = split < 0 ? argv : argv.slice(0, split);
  return {
    flag: name => { const i = own.indexOf(name); return i >= 0 && i + 1 < own.length ? own[i + 1] : null; },
    flags: name => {
      const out: string[] = [];
      for (let i = 0; i < own.length - 1; i++) {
        if (own[i] === name) { out.push(own[i + 1]); i++; }
      }
      return out;
    },
    has: name => own.includes(name),
    child: split < 0 ? [] : argv.slice(split + 1),
  };
}

function tokenizeCmdInvocation(line: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "\"") {
      inQuotes = !inQuotes;
      continue;
    }
    if (!inQuotes && /\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }
  if (current.length > 0) tokens.push(current);
  return tokens;
}

/**
 * Resolve the ACP child command and argv without ever invoking `cmd.exe` / `{ shell: true }`.
 * On Windows, npm and wrapper `.cmd`/`.bat` shims are resolved to their underlying direct executable
 * (e.g. `node.exe` + script or native `.exe`) so caller-supplied arguments and paths with spaces or
 * shell metacharacters are passed verbatim via CreateProcess argv.
 */
export function resolveAcpChildSpawn(
  command: string,
  args: string[],
  platform: NodeJS.Platform = process.platform,
  execPath: string = process.execPath,
): { command: string; args: string[] } {
  if (platform !== "win32" || !/\.(?:cmd|bat)$/i.test(command)) {
    return { command, args };
  }
  let text: string;
  try {
    text = fs.readFileSync(command, "utf8");
  } catch {
    throw new Error(`Windows shim could not be read: ${command}`);
  }
  const shimDir = path.dirname(command);
  const expandToken = (token: string): string => {
    if (/^%_prog%$/i.test(token) || /^node(?:\.exe)?$/i.test(token)) return execPath;
    // %~dp0 takes no closing percent; %dp0% is the variable npm shims set from it.
    const shimFolder = /^%(?:~dp0%?|dp0%)[\\/]?/i;
    if (shimFolder.test(token)) {
      const rest = token.replace(shimFolder, "");
      const parts = rest.split(/[\\/]+/).filter(Boolean);
      return path.join(shimDir, ...parts);
    }
    return token;
  };
  for (const rawLine of text.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || /^(?:@?echo\b|rem\b|::|@?setlocal\b|@?if\b|@?set\b)/i.test(trimmed)) continue;
    // Standard npm cmd-shim v4 puts the real invocation after `&` on the final `endLocal & ... %*` line.
    const candidates = trimmed.includes("&") ? trimmed.split("&").map(s => s.trim()).reverse() : [trimmed];
    for (const candidate of candidates) {
      if (!/(?:^|\s)%\*(?:\s|$)/.test(candidate)) continue;
      const beforeStar = candidate.replace(/(?:^|\s)%\*(?:\s|$).*$/, "").trim();
      const rawTokens = tokenizeCmdInvocation(beforeStar);
      if (rawTokens.length === 0) continue;
      const expanded = rawTokens.map(expandToken);
      const targetExe = expanded[0];
      if (!targetExe || /\.(?:cmd|bat)$/i.test(targetExe)) continue;
      if (!fs.existsSync(targetExe)) continue;
      return { command: targetExe, args: [...expanded.slice(1), ...args] };
    }
  }
  throw new Error(`Windows .cmd/.bat shim could not be resolved to a direct executable without shell parsing: ${command}`);
}

const MCP_ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Validate and resolve ACP v1 `mcpServers` entries before passing them to `session/new` or `session/load`.
 * HTTP/SSE entries must carry ACP v1 `{ name, value }` header pairs; optional `bearer_token_env_var`
 * is resolved in-memory from the seat's private environment and stripped before writing to the wire.
 * Error messages never include secret values.
 */
export function resolveAcpMcpServers(entries: unknown, env: NodeJS.ProcessEnv = process.env): Json[] {
  if (!Array.isArray(entries)) throw new Error("--mcp-servers-file must contain a JSON array");
  return entries.map((raw, index) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new Error(`invalid MCP server entry at index ${index}`);
    }
    const entry = raw as Json;
    const type = typeof entry.type === "string" ? entry.type : "";
    const name = typeof entry.name === "string" ? entry.name.trim() : "";
    if (!name) throw new Error(`MCP server entry at index ${index} requires a non-empty name`);
    if (type === "http" || type === "sse") {
      const url = typeof entry.url === "string" ? entry.url.trim() : "";
      if (!url) throw new Error(`MCP server "${name}" requires a non-empty url`);
      const headers: Array<{ name: string; value: string }> = [];
      if (entry.headers !== undefined) {
        if (!Array.isArray(entry.headers)) {
          throw new Error(`MCP server "${name}" headers must be an array of {name, value} pairs`);
        }
        for (const h of entry.headers) {
          if (!h || typeof h !== "object" || typeof (h as Json).name !== "string" || typeof (h as Json).value !== "string") {
            throw new Error(`MCP server "${name}" contains an invalid header pair`);
          }
          const expandedValue = ((h as Json).value as string).replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (orig, varName: string) =>
            typeof env[varName] === "string" ? env[varName]! : orig,
          );
          headers.push({ name: (h as Json).name, value: expandedValue });
        }
      }
      if (entry.bearer_token_env_var !== undefined) {
        const envVar = typeof entry.bearer_token_env_var === "string" ? entry.bearer_token_env_var : "";
        if (!MCP_ENV_NAME_RE.test(envVar)) {
          throw new Error(`MCP server "${name}" has invalid bearer_token_env_var`);
        }
        const secret = env[envVar];
        if (typeof secret !== "string" || secret.length === 0) {
          throw new Error(`MCP server "${name}" requires private env var ${envVar}`);
        }
        const filtered = headers.filter(h => h.name.toLowerCase() !== "authorization");
        filtered.push({ name: "Authorization", value: `Bearer ${secret}` });
        return { type, name, url, headers: filtered };
      }
      return { type, name, url, headers };
    }
    if (typeof entry.command === "string" && entry.command.trim().length > 0) {
      // ACP v1 stdio server: exactly these keys, args and env always arrays.
      return { name, command: entry.command, args: entry.args ?? [], env: entry.env ?? [] };
    }
    throw new Error(`MCP server "${name}" has unsupported transport type "${type}"`);
  });
}

/** The host's environment with an adapter's own settings (`NAME=VALUE`) added and names removed. */
function childEnvironment(set: string[], unset: string[]): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const name of unset) delete env[name];
  for (const spec of set) {
    const eq = spec.indexOf("=");
    if (eq > 0) env[spec.slice(0, eq)] = spec.slice(eq + 1);
  }
  return env;
}

/** The goal in the state file of the launch this one resumes; unreadable = not known. */
function priorGoal(stateFile: string | null): AcpNativeGoal | null {
  try { return (JSON.parse(fs.readFileSync(stateFile!, "utf8")) as AcpMachineStateFile).goal?.current ?? null; } catch { return null; }
}

function main(): void {
  const args = parseAcpHostArgs(process.argv.slice(2));
  const streamFile = args.flag("--stream-file"), inputFile = args.flag("--input-file"), stateFile = args.flag("--state-file");
  const cwd = args.flag("--cwd") ?? process.cwd();
  const mode = args.flag("--mode") === "load" ? "load" : "new";
  const [command, ...commandArgs] = args.child;
  if (!streamFile || !inputFile || !stateFile || !command) {
    process.stderr.write("acp-machine-host: --stream-file --input-file --state-file -- <acp-command...>\n");
    process.exit(2);
  }
  const streamFd = fs.openSync(streamFile, "a", 0o600);
  fs.closeSync(fs.openSync(inputFile, "a", 0o600));
  const writeState = (state: AcpMachineStateFile) => writeMachineStateFile(stateFile, state, streamFile);
  let mcpServers: Json[] = [];
  const mcpFile = args.flag("--mcp-servers-file");
  if (mcpFile) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(fs.readFileSync(mcpFile, "utf8"));
    } catch (err) {
      // Never copy raw JSON parser error messages (which may quote file snippets containing secrets) into the retained stream.
      const code = typeof (err as NodeJS.ErrnoException)?.code === "string" ? (err as NodeJS.ErrnoException).code : "JSON_PARSE_ERROR";
      fs.writeSync(streamFd, `${JSON.stringify({ aiterm: "session_open_failed", stage: "mcp_servers_file", error: { code, message: "invalid or unreadable --mcp-servers-file" } })}\n`);
      writeState({
        schema: "aiterm.acp-machine-state.v1",
        state: "exited",
        reason: null,
        pending: [],
        input_bytes_consumed: 0,
        session_id: null,
        active_prompt_id: null,
        loading: false,
        ready: false,
        last_result: null,
        exited: true,
        at: new Date().toISOString(),
      });
      process.exit(2);
    }
    try {
      mcpServers = resolveAcpMcpServers(parsed, process.env);
    } catch (err) {
      fs.writeSync(streamFd, `${JSON.stringify({ aiterm: "session_open_failed", stage: "mcp_servers_file", error: { message: err instanceof Error ? err.message : "invalid --mcp-servers-file" } })}\n`);
      writeState({
        schema: "aiterm.acp-machine-state.v1",
        state: "exited",
        reason: null,
        pending: [],
        input_bytes_consumed: 0,
        session_id: null,
        active_prompt_id: null,
        loading: false,
        ready: false,
        last_result: null,
        exited: true,
        at: new Date().toISOString(),
      });
      process.exit(2);
    }
    try { fs.unlinkSync(mcpFile); } catch { /* best effort after successful read */ }
  }
  // Inherit stderr so child diagnostics drain cleanly without blocking a piped stderr buffer.
  let spawnTarget: { command: string; args: string[] };
  try {
    spawnTarget = resolveAcpChildSpawn(command, commandArgs);
  } catch (err) {
    fs.writeSync(streamFd, `${JSON.stringify({ aiterm: "session_open_failed", stage: "spawn", error: { message: err instanceof Error ? err.message : String(err) } })}\n`);
    writeState({
      schema: "aiterm.acp-machine-state.v1",
      state: "exited",
      reason: null,
      pending: [],
      input_bytes_consumed: 0,
      session_id: null,
      active_prompt_id: null,
      loading: false,
      ready: false,
      last_result: null,
      exited: true,
      at: new Date().toISOString(),
    });
    process.exit(2);
  }
  const child: ChildProcess = spawn(spawnTarget.command, spawnTarget.args, {
    cwd,
    stdio: ["pipe", "pipe", "inherit"],
    env: childEnvironment(args.flags("--child-env"), args.flags("--child-env-unset")),
  });
  const goalCommand = args.flag("--goal-command"), goalMeta = args.flag("--goal-meta");
  let timer: ReturnType<typeof setInterval> | null = null;
  let rlClosed = false;
  let childClosed = false;
  let exitCode: number | null = null;
  let fatal = false;
  const finalizeExit = () => {
    if (!rlClosed || !childClosed) return;
    if (timer) { clearInterval(timer); timer = null; }
    host.onChildExit();
    try { fs.closeSync(streamFd); } catch { /* ignore */ }
    process.exit(fatal ? 1 : (exitCode ?? 1));
  };
  const host = new AcpMachineHost({
    toChild: line => { if (!child.killed && child.stdin && !child.stdin.destroyed) child.stdin.write(`${line}\n`); },
    appendStream: line => { fs.writeSync(streamFd, `${line}\n`); },
    writeState,
    onFatal: () => {
      fatal = true;
      if (timer) { clearInterval(timer); timer = null; }
      try { child.kill("SIGTERM"); } catch { /* ignore */ }
    },
  }, {
    mode,
    cwd,
    sessionId: args.flag("--session"),
    authMethod: args.flag("--auth-method"),
    mcpServers,
    initialModel: args.flag("--initial-model"),
    initialMode: args.flag("--initial-mode"),
    writeScope: args.flag("--write-scope"),
    initialConfigs: args.flags("--initial-config").flatMap(spec => {
      const eq = spec.indexOf("=");
      return eq > 0 ? [{ configId: spec.slice(0, eq), value: spec.slice(eq + 1) }] : [];
    }),
    verifyLoadViaList: args.has("--verify-load-list"),
    autoApprove: args.has("--auto-approve"),
    steerCall: args.flag("--steer-call") as AcpSteerCall | null,
    confirmModel: args.has("--confirm-model"),
    goal: goalCommand && goalMeta ? { command: goalCommand, meta: goalMeta, prior: priorGoal(args.flag("--goal-prior-state")) } : null,
  });
  const firstPromptJson = args.flag("--first-prompt-json-file");
  const firstPrompt = args.flag("--first-prompt-file");
  if (firstPromptJson) {
    try {
      const parsed = JSON.parse(fs.readFileSync(firstPromptJson, "utf8")) as { content?: string | Json[]; text?: string };
      if (typeof parsed?.content === "string" || Array.isArray(parsed?.content)) host.firstPrompt = parsed.content;
      if (typeof parsed?.text === "string") host.firstPromptText = parsed.text;
    } finally {
      try { fs.unlinkSync(firstPromptJson); } catch { /* best effort */ }
    }
  } else if (firstPrompt) {
    host.firstPrompt = fs.readFileSync(firstPrompt, "utf8");
    try { fs.unlinkSync(firstPrompt); } catch { /* best effort */ }
  }
  // Drain stdout through readline to EOF before finalizing child exit so no terminal JSON-RPC reply is lost.
  const rl = createInterface({ input: child.stdout! });
  rl.on("line", line => host.onChildLine(line));
  rl.on("close", () => { rlClosed = true; finalizeExit(); });
  child.on("close", code => { exitCode = code; childClosed = true; finalizeExit(); });
  child.on("error", error => {
    process.stderr.write(`acp child did not start: ${error.message}\n`);
    if (timer) { clearInterval(timer); timer = null; }
    host.onChildExit();
    try { fs.closeSync(streamFd); } catch { /* ignore */ }
    process.exit(127);
  });
  let offset = 0;
  let carry: Buffer = Buffer.alloc(0);
  const pollInput = () => {
    let size = 0;
    try { size = fs.statSync(inputFile).size; } catch { return; }
    if (size <= offset) return;
    const fd = fs.openSync(inputFile, "r");
    let chunk: Buffer;
    try {
      chunk = Buffer.alloc(size - offset);
      const n = fs.readSync(fd, chunk, 0, chunk.length, offset);
      offset += n;
      chunk = chunk.subarray(0, n);
    } finally { fs.closeSync(fd); }
    const joined = carry.length ? Buffer.concat([carry, chunk]) : chunk;
    let start = 0, nl: number;
    while ((nl = joined.indexOf(10, start)) >= 0) {
      host.onInputLine(joined.subarray(start, nl).toString("utf8"), nl + 1 - start);
      start = nl + 1;
    }
    carry = joined.subarray(start);
  };
  timer = setInterval(pollInput, 50);
  for (const sig of ["SIGTERM", "SIGINT"] as const) {
    process.on(sig, () => { if (timer) { clearInterval(timer); timer = null; } child.kill(sig); });
  }
  process.on("SIGHUP", () => { child.stdin?.end(); });
  host.start();
}

if (process.argv[1] && /acp-machine-host\.js$/i.test(process.argv[1])) main();
