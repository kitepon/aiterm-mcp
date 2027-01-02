#!/usr/bin/env node
// Codex machine host (cm-aiterm-elegg). Runs in the seat's native session (tmux / psmux): it only holds one resident
// `codex app-server` (JSON-RPC over stdio) process and its pipes. It does not render the stream:
//   - every stdout line of app-server is appended, unchanged, to the stream file;
//   - the lines Aiterm appends to the input file are turned into JSON-RPC requests (the vocabulary is small and fixed, see
//     docs/architecture/codex-machine-stream.md): user -> turn/start or turn/steer, control -> interrupt / overrides / goal, response -> the answer
//     to a server request;
//   - a small state file (idle / busy / blocked ...) is derived from the events, for Aiterm's own observers.
// It never answers an approval or a question by itself and never times one out (ruling cm-rule-tronie b).
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import { createInterface } from "node:readline";
import { CODEX_MACHINE_ORIGINATOR, type CodexMachineStateFile, type CodexMachineState, type CodexMachineReason, type CodexMachinePending, type CodexMachineUntrustedHook } from "./codex-machine.js";
import { writeMachineStateFile } from "./machine-state-file.js";
import { loadMachine } from "./state-machine.js";

const seatNext = loadMachine(new URL("./codex-seat-state.machine.json", import.meta.url));
const inputNext = loadMachine(new URL("./codex-input.machine.json", import.meta.url));

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface CodexMachineHostPorts {
  /** One JSON-RPC line to app-server's stdin. */
  toCodex(line: string): void;
  /** One line appended to the stream file (app-server's own line unchanged, or a host control_response line). */
  appendStream(line: string): void;
  writeState(state: CodexMachineStateFile): void;
  now?: () => string;
  id?: () => string;
}

export interface CodexMachineHostOptions {
  mode: "new" | "resume" | "fork";
  /** resume: the thread to resume; fork: the thread to fork from. */
  thread: string | null;
  model: string | null;
  cwd: string;
  sandbox: string | null;
  developerInstructions?: string | null;
  denyQuestions?: boolean;
}

interface Overrides { model?: string; effort?: string; serviceTier?: string | null; mode?: "default" | "plan"; approvalPolicy?: "untrusted" | "on-request" | "never" | null }

const QUERY_METHODS = new Set([
  "model/list",
  "skills/list",
  "thread/read",
  "thread/turns/list",
  "collaborationMode/list",
  "mcpServerStatus/list",
  "account/rateLimits/read",
  "hooks/list",
]);
const THREAD_SCOPED_QUERY_METHODS = new Set(["thread/read", "thread/turns/list", "hooks/list", "mcpServerStatus/list"]);
const CWD_SCOPED_QUERY_METHODS = new Set(["skills/list"]);

export class CodexMachineHost {
  private state: CodexMachineState = "starting";
  private reason: CodexMachineReason | null = null;
  private pending: (CodexMachinePending & { rpcId: unknown })[] = [];
  private lastResult: CodexMachineStateFile["last_result"] = null;
  private inputBytes = 0;
  private turnCommands = new Set<string>(); // command items of the running turn
  private streamBytes = 0;
  private exited = false;
  private threadId: string | null = null;
  private turnId: string | null = null;
  private input = "opening"; // codex-input.machine.json
  private queue: Json[] = []; // user lines that arrived while the thread was not ready or a turn/start was out
  private pendingInterrupt: { endCommands: boolean } | null = null; // an interrupt that arrived before turn/start answered
  private started: CodexMachineStateFile["started"] | undefined;
  private startedApprovalPolicy: string | null = null;
  private startedServiceTier: string | null = null;
  private untrusted: CodexMachineUntrustedHook[] | undefined;
  private rolloutPath: string | null = null;
  private revertedRollout: CodexMachineStateFile["reverted_rollout"] | undefined;
  private overrides: Overrides = {};
  private nextId = 1;
  private readonly calls = new Map<string, (message: Json) => void>();
  private readonly id: () => string;
  private readonly now: () => string;
  firstPrompt: string | null = null;

  constructor(private readonly ports: CodexMachineHostPorts, private readonly options: CodexMachineHostOptions) {
    this.id = ports.id ?? (() => randomUUID());
    this.now = ports.now ?? (() => new Date().toISOString());
  }

  private get ready(): boolean { return this.input !== "opening"; }
  /** A turn/start request is out and has not answered yet. */
  private get starting(): boolean { return this.input === "starting" || this.input === "starting_stop"; }

  private moveInput(event: string): void { this.input = inputNext(this.input, event) ?? this.input; }

  /** Takes the next seat state from codex-seat-state.machine.json; an event it does not draw changes nothing. */
  private move(event: string, reason: CodexMachineReason | null = null): void {
    const next = seatNext(this.state, event) as CodexMachineState | undefined;
    if (next) this.set(next, reason);
  }

  private publish(): void {
    const hasCurrent = Boolean(this.started || Object.keys(this.overrides).length > 0 || this.startedApprovalPolicy !== null);
    this.ports.writeState({ schema: "aiterm.codex-machine-state.v1", state: this.state, reason: this.reason,
      pending: this.pending.map(({ rpcId: _rpcId, ...rest }) => rest), input_bytes_consumed: this.inputBytes, thread_id: this.threadId,
      turn_id: this.turnId, last_result: this.lastResult, exited: this.exited, at: this.now(),
      ...(this.started ? { started: this.started } : {}), applied: this.applied(),
      ...(hasCurrent ? { current: {
        model: this.overrides.model ?? this.started?.model ?? this.options.model ?? null,
        effort: this.overrides.effort ?? this.started?.effort ?? null,
        service_tier: this.overrides.serviceTier ?? null,
        mode: this.overrides.mode ?? "default",
        approval_policy: this.overrides.approvalPolicy !== undefined ? this.overrides.approvalPolicy : this.startedApprovalPolicy,
      } } : {}),
      ...(this.untrusted ? { untrusted_hooks: this.untrusted } : {}),
      ...(this.rolloutPath ? { rollout_path: this.rolloutPath } : {}),
      ...(this.revertedRollout ? { reverted_rollout: this.revertedRollout } : {}) });
  }

  private applied(): CodexMachineStateFile["applied"] {
    if (!this.started) return null;
    const tier = this.overrides.serviceTier !== undefined ? this.overrides.serviceTier : this.startedServiceTier;
    return { model: this.overrides.model ?? this.started.model, effort: this.overrides.effort ?? this.started.effort,
      fast: tier === "priority" ? true : tier === "default" ? false : null };
  }

  private set(state: CodexMachineState, reason: CodexMachineReason | null = null): void {
    if (this.state === state && this.reason === reason) return;
    this.state = state; this.reason = reason;
    this.publish();
  }

  private append(line: string): void {
    this.ports.appendStream(line);
    this.streamBytes += Buffer.byteLength(line) + 1;
  }

  /** A request of the host's own; `done` gets the whole reply message. */
  private call(method: string, params: Json, done?: (message: Json) => void): void {
    const id = `h${this.nextId++}`;
    if (done) this.calls.set(id, done);
    this.ports.toCodex(JSON.stringify({ id, method, params }));
  }

  start(): void {
    this.publish();
    this.call("initialize", { clientInfo: { name: CODEX_MACHINE_ORIGINATOR, title: "Aiterm codex-machine", version: "1" }, capabilities: { experimentalApi: true } }, reply => {
      if (reply.error) { this.fail(); return; }
      this.ports.toCodex(JSON.stringify({ method: "initialized" }));
      this.openThread();
    });
  }

  private fail(): void { this.exited = true; this.move("OPEN_FAILED"); }

  private openThread(): void {
    const o = this.options;
    const base: Json = {
      cwd: o.cwd,
      ...(o.sandbox ? { sandbox: o.sandbox } : {}),
      ...(o.model ? { model: o.model } : {}),
      ...(o.developerInstructions ? { developerInstructions: o.developerInstructions } : {}),
    };
    const [method, params] = o.mode === "resume" ? ["thread/resume", { threadId: o.thread, ...base }]
      : o.mode === "fork" ? ["thread/fork", { threadId: o.thread, ...base }] : ["thread/start", base];
    this.call(method, params, reply => {
      const thread = reply.result?.thread;
      if (reply.error || typeof thread?.id !== "string") { this.append(JSON.stringify({ aiterm: "thread_open_failed", method, error: reply.error ?? null })); this.fail(); return; }
      this.threadId = thread.id;
      if (typeof thread.path === "string" && thread.path.length > 0) this.rolloutPath = thread.path;
      this.started = typeof reply.result.model === "string" ? { model: reply.result.model, effort: typeof reply.result.reasoningEffort === "string" ? reply.result.reasoningEffort : null } : undefined;
      if (typeof reply.result.serviceTier === "string") this.startedServiceTier = reply.result.serviceTier;
      if (typeof reply.result.approvalPolicy === "string") this.startedApprovalPolicy = reply.result.approvalPolicy;
      this.moveInput("THREAD_OPENED");
      // idle is published with the hook list, so the launch receipt always has it (ruling c: listed, never a refusal).
      this.call("hooks/list", { cwds: [o.cwd] }, hooks => {
        const rows: Json[] = (hooks.result?.data ?? []).flatMap((entry: Json) => entry.hooks ?? []);
        this.untrusted = rows.filter(row => row.trustStatus !== "trusted" || row.enabled === false)
          .map(row => ({ key: String(row.key), event: String(row.eventName), status: row.enabled === false ? "disabled" : String(row.trustStatus) }));
        this.move("THREAD_READY");
        this.publish();
      });
      if (this.firstPrompt !== null) { const text = this.firstPrompt; this.firstPrompt = null; this.sendUser({ message: { content: text } }); }
      this.drain();
    });
  }

  private drain(): void {
    while (this.ready && !this.starting && this.queue.length > 0) this.sendUser(this.queue.shift()!);
  }

  /** The caller's input line. The state is updated from what it is; a line the host cannot use is answered on the stream, never dropped silently. */
  onInputLine(raw: string, bytes: number): void {
    this.inputBytes += bytes;
    if (!raw.trim()) { this.publish(); return; }
    let line: Json | null = null;
    try { line = JSON.parse(raw); } catch { this.append(JSON.stringify({ aiterm: "input_invalid", reason: "not JSON" })); this.publish(); return; }
    if (line?.type === "user") {
      if (!this.ready || this.starting) this.queue.push(line!); else this.sendUser(line!);
    } else if (line?.type === "control") this.control(line!);
    else if (line?.type === "response") this.answer(line!);
    else this.append(JSON.stringify({ aiterm: "input_invalid", reason: "unknown type" }));
    this.publish();
  }

  private textInput(line: Json): Json[] {
    const content = line.message?.content;
    if (typeof content === "string") return [{ type: "text", text: content, text_elements: [] }];
    return Array.isArray(content) ? content : [{ type: "text", text: String(content ?? ""), text_elements: [] }];
  }

  private sendUser(line: Json): void {
    const input = this.textInput(line);
    const clientUserMessageId = typeof line.uuid === "string" ? line.uuid : undefined;
    const startTurn = () => {
      this.moveInput("TURN_START_SENT");
      this.move("TURN_RUNNING");
      this.call("turn/start", { threadId: this.threadId, input, ...(clientUserMessageId ? { clientUserMessageId } : {}), ...this.turnOverrides() }, reply => {
        this.moveInput("TURN_START_ANSWERED");
        if (reply.error) {
          this.append(JSON.stringify({ aiterm: "turn_start_failed", error: reply.error }));
          if (this.turnId === null) this.move("TURN_ENDED");
        } else if (typeof reply.result?.turn?.id === "string" && this.turnId === null) this.turnId = reply.result.turn.id;
        const stop = this.pendingInterrupt;
        this.pendingInterrupt = null;
        if (stop && this.turnId !== null) this.interruptTurn(stop.endCommands);
        this.publish();
        this.drain();
      });
    };
    if (this.turnId === null) { startTurn(); return; }
    // A turn is running: the text goes into it (turn/steer). If the turn ended in between, the same text starts a turn.
    this.call("turn/steer", { threadId: this.threadId, expectedTurnId: this.turnId, input, ...(clientUserMessageId ? { clientUserMessageId } : {}) }, reply => {
      if (reply.error) startTurn();
    });
  }

  /** The turn/start fields the overrides stand for. Plan mode is a collaborationMode of the turn (it carries the model, so it is built here); it is what offers the question tool. */
  private turnOverrides(): Json {
    const { mode, approvalPolicy, ...rest } = this.overrides;
    const base: Json = { ...rest, ...(typeof approvalPolicy === "string" ? { approvalPolicy } : {}) };
    if (!mode) return base;
    const model = base.model ?? this.started?.model ?? this.options.model;
    return { ...base, collaborationMode: { mode, settings: { model, ...(base.effort ? { reasoning_effort: base.effort } : {}) } } };
  }

  private control(line: Json): void {
    const id = typeof line.request_id === "string" ? line.request_id : `aiterm-${this.id()}`;
    const request = (line.request ?? {}) as Json;
    const reply = (ok: boolean, body: Json) => this.append(JSON.stringify({ aiterm: "control_response", request_id: id, ok, ...body }));
    const forward = (method: string, params: Json) => this.call(method, params, message => message.error ? reply(false, { error: message.error }) : reply(true, { result: message.result ?? {} }));
    switch (request.subtype) {
      case "interrupt": {
        // What still waits to start a turn is dropped, whether or not one runs already.
        const dropped = this.firstPrompt !== null || this.queue.length > 0 || this.starting;
        this.firstPrompt = null; this.queue.splice(0);
        if (this.turnId !== null && this.threadId !== null) { this.interruptTurn(request.end_commands === true, reply); return; }
        // No turn yet: a turn/start already out is interrupted when it answers.
        const held = inputNext(this.input, "INTERRUPT");
        if (held) { this.input = held; this.pendingInterrupt = { endCommands: request.end_commands === true }; }
        reply(true, { result: dropped ? { interrupted: true } : { interrupted: false, reason: "no_active_turn" } }); return;
      }
      case "set_overrides": {
        // Stored for the next turn/start: a turn in flight keeps the model it began with (fact table row 8b).
        const next: Overrides = { ...this.overrides };
        if (typeof request.model === "string") next.model = request.model;
        if (typeof request.effort === "string") next.effort = request.effort;
        if (request.serviceTier === null || typeof request.serviceTier === "string") next.serviceTier = request.serviceTier;
        if (request.mode === "plan" || request.mode === "default") next.mode = request.mode;
        if (request.approvalPolicy === null || request.approvalPolicy === "untrusted" || request.approvalPolicy === "on-request" || request.approvalPolicy === "never")
          next.approvalPolicy = request.approvalPolicy;
        this.overrides = next;
        reply(true, { result: { applies_from: "next_turn", overrides: next } }); return;
      }
      case "goal": {
        // Only the goal methods, always on this host's thread: the caller cannot name another thread.
        const method = String(request.method);
        if (!["thread/goal/get", "thread/goal/set", "thread/goal/clear"].includes(method)) { reply(false, { error: { message: `goal method not allowed: ${method}` } }); return; }
        forward(method, { ...((request.params as Json | undefined) ?? {}), threadId: this.threadId }); return;
      }
      case "revert": {
        if (this.threadId === null) { reply(false, { error: { message: "thread not open" } }); return; }
        const beforeTurnId = typeof request.beforeTurnId === "string" ? request.beforeTurnId : "";
        if (!beforeTurnId) { reply(false, { error: { message: "revert requires beforeTurnId" } }); return; }
        this.call("thread/revert", { threadId: this.threadId, beforeTurnId }, message => {
          if (message.error) { reply(false, { error: message.error }); return; }
          const nextPath = message.result?.thread?.path;
          const tid = message.result?.thread?.id ?? this.threadId;
          if (typeof nextPath === "string" && nextPath.length > 0 && typeof tid === "string") {
            const switched = this.rolloutPath !== nextPath;
            const prevPath = this.rolloutPath && switched ? this.rolloutPath : (this.revertedRollout?.prev_path ?? null);
            const prevBase = this.revertedRollout?.base_cursor ?? 0;
            let prevSize = 0;
            if (prevPath) {
              try { prevSize = fs.statSync(prevPath).size; } catch { prevSize = 0; }
            }
            const prevEnd = prevBase + prevSize;
            const prevHistory = this.revertedRollout?.history ?? [];
            const history = switched && prevPath
              ? [...prevHistory, { path: prevPath, base_cursor: prevBase, end_cursor: prevEnd }]
              : prevHistory;
            const baseCursor = switched ? prevEnd + 1 : prevBase;
            this.revertedRollout = { path: nextPath, prev_path: prevPath, thread_id: tid, base_cursor: baseCursor, history, at: this.now() };
            this.rolloutPath = nextPath;
            this.publish();
          }
          reply(true, { result: message.result ?? {} });
        });
        return;
      }
      case "compact": {
        if (this.threadId === null) { reply(false, { error: { message: "thread not open" } }); return; }
        forward("thread/compact/start", { threadId: this.threadId }); return;
      }
      case "review": {
        if (this.threadId === null) { reply(false, { error: { message: "thread not open" } }); return; }
        const params: Json = { ...((request.params as Json | undefined) ?? {}), ...(request.target !== undefined ? { target: request.target } : {}), threadId: this.threadId };
        this.call("review/start", params, message => {
          if (message.error) { reply(false, { error: message.error }); return; }
          const tid = message.result?.turn?.id;
          if (typeof tid === "string" && this.turnId === null) {
            this.turnId = tid;
            if (this.pending.length === 0) this.move("TURN_RUNNING");
          }
          reply(true, { result: message.result ?? {} });
          this.publish();
        });
        return;
      }
      case "query": {
        const method = String(request.method);
        if (!QUERY_METHODS.has(method)) { reply(false, { error: { message: `query method not allowed: ${method}` } }); return; }
        if (THREAD_SCOPED_QUERY_METHODS.has(method) && this.threadId === null) { reply(false, { error: { message: "thread not open" } }); return; }
        const rawParams = ((request.params as Json | undefined) ?? {});
        const params: Json = { ...rawParams };
        if (THREAD_SCOPED_QUERY_METHODS.has(method)) params.threadId = this.threadId;
        if (method === "hooks/list") delete params.cwds;
        if (CWD_SCOPED_QUERY_METHODS.has(method)) params.cwds = [this.options.cwd];
        forward(method, params); return;
      }
      default: reply(false, { error: { message: `unknown control subtype ${String(request.subtype)}` } });
    }
  }

  /** Codex keeps the turn's command running as a background terminal of the thread after the interrupt (0.180.0), so the host ends those. */
  private interruptTurn(endCommands: boolean, reply: (ok: boolean, body: Json) => void = () => {}): void {
    const threadId = this.threadId, commands = new Set(this.turnCommands);
    this.call("turn/interrupt", { threadId, turnId: this.turnId }, message => {
      if (message.error) { reply(false, { error: message.error }); return; }
      reply(true, { result: message.result ?? {} });
      // A plain key interrupt (pty_key) ends the turn only; agent_stop asks for the commands too.
      if (!endCommands || commands.size === 0) return;
      this.call("thread/backgroundTerminals/list", { threadId, limit: 100 }, listed => {
        for (const row of (listed.result?.data ?? []) as Json[])
          if (commands.has(row.itemId)) this.call("thread/backgroundTerminals/terminate", { threadId, processId: row.processId });
      });
    });
  }

  private answer(line: Json): void {
    const entry = this.pending.find(p => p.request_id === String(line.request_id));
    if (!entry) { this.append(JSON.stringify({ aiterm: "input_invalid", reason: "no such pending request", request_id: line.request_id ?? null })); return; }
    this.ports.toCodex(JSON.stringify(line.error ? { id: entry.rpcId, error: line.error } : { id: entry.rpcId, result: line.result ?? {} }));
    this.pending = this.pending.filter(p => p !== entry);
    this.settle();
  }

  private settle(): void {
    if (this.pending.length > 0) return;
    this.move(this.turnId !== null || this.starting ? "TURN_RUNNING" : "TURN_ENDED");
  }

  onChildLine(raw: string): void {
    let event: Json | null = null;
    try { event = JSON.parse(raw); } catch { /* appended below, unchanged */ }
    const isServerRequest = event && event.id !== undefined && typeof event.method === "string" && event.result === undefined && event.error === undefined;
    if (isServerRequest) {
      // Listed in the state before its line reaches the stream: a reader that sees the line then reads the state always finds it pending.
      const lineStart = this.streamBytes;
      this.pending = [...this.pending, { request_id: String(event!.id), rpcId: event!.id, method: event!.method, stream_offset: lineStart, stream_end: lineStart + Buffer.byteLength(raw) + 1 }];
      this.move("REQUEST_WAITS", event!.method === "item/tool/requestUserInput" || event!.method === "mcpServer/elicitation/request" ? "unknown_dialog" : "tool_approval");
      this.publish();
    }
    this.append(raw);
    if (!event) return;
    if (event.id !== undefined && event.method === undefined) {
      const done = this.calls.get(String(event.id));
      if (done) { this.calls.delete(String(event.id)); done(event); }
      return;
    }
    switch (event.method) {
      case "turn/started": {
        if (typeof event.params?.threadId === "string" && event.params.threadId !== this.threadId) return;
        const id = event.params?.turn?.id;
        if (typeof id === "string") {
          if (this.turnId === null) this.turnId = id;
          if (this.pending.length === 0) this.move("TURN_RUNNING");
        }
        return;
      }
      case "item/started": {
        const item = event.params?.item;
        if (item?.type === "commandExecution" && event.params?.turnId === this.turnId && this.turnId !== null) this.turnCommands.add(item.id);
        return;
      }
      case "turn/completed": {
        const turn = event.params?.turn ?? {};
        if (typeof event.params?.threadId === "string" && event.params.threadId !== this.threadId) return; // another thread of the server (a sub-agent), not this seat's
        if (this.turnId !== null && turn.id !== undefined && turn.id !== this.turnId) return; // another thread's or an older turn's
        this.lastResult = { at: this.now(), status: String(turn.status ?? "unknown"), error_info: typeof turn.error?.codexErrorInfo === "string" ? turn.error.codexErrorInfo : (turn.error?.codexErrorInfo ? JSON.stringify(turn.error.codexErrorInfo) : null) };
        this.turnId = null; this.pending = []; this.turnCommands.clear();
        this.move(this.starting ? "TURN_RUNNING" : "TURN_ENDED");
        this.publish();
        this.drain();
        return;
      }
      case "serverRequest/resolved": {
        const rid = String(event.params?.requestId ?? "");
        const before = this.pending.length;
        this.pending = this.pending.filter(p => p.request_id !== rid);
        if (this.pending.length !== before) { this.publish(); this.settle(); }
        return;
      }
      default: return;
    }
  }

  onChildExit(): void {
    if (this.exited) return;
    this.exited = true;
    this.state = (seatNext(this.state, "CHILD_EXITED") ?? this.state) as CodexMachineState; this.reason = null; this.pending = []; this.turnId = null;
    this.publish();
  }
}

// ---- process entry ----
export function parseHostArgs(argv: string[]): { codex: string[]; flag: (name: string) => string | null; has: (name: string) => boolean } {
  const index = argv.indexOf("--");
  const own = index < 0 ? argv : argv.slice(0, index);
  return { codex: index < 0 ? [] : argv.slice(index + 1),
    flag: name => { const at = own.indexOf(name); return at >= 0 ? own[at + 1] ?? null : null; },
    has: name => own.includes(name) };
}

async function main(): Promise<void> {
  const args = parseHostArgs(process.argv.slice(2));
  const streamFile = args.flag("--stream-file"), inputFile = args.flag("--input-file"), stateFile = args.flag("--state-file");
  const mode = (args.flag("--mode") ?? "new") as "new" | "resume" | "fork";
  if (!args.codex.length || !streamFile || !inputFile || !stateFile || !["new", "resume", "fork"].includes(mode)) {
    process.stderr.write("codex-machine-host: --stream-file, --input-file, --state-file, --mode and a codex app-server command after -- are required\n"); process.exit(2);
  }
  const [bin, ...rest] = args.codex;
  const child: ChildProcess = spawn(bin, rest.filter(a => a !== ""), { stdio: ["pipe", "pipe", "inherit"], env: process.env });
  const streamFd = fs.openSync(streamFile!, "a", 0o600);
  const devInstrFile = args.flag("--developer-instructions-file");
  let developerInstructions: string | null = null;
  if (devInstrFile) { developerInstructions = fs.readFileSync(devInstrFile, "utf8"); try { fs.unlinkSync(devInstrFile); } catch { /* best effort */ } }
  const host = new CodexMachineHost({
    toCodex: line => { child.stdin!.write(`${line}\n`); },
    appendStream: line => { fs.writeSync(streamFd, `${line}\n`); },
    writeState: state => writeMachineStateFile(stateFile, state, streamFile!),
  }, { mode, thread: args.flag("--thread"), model: args.flag("--model"), cwd: args.flag("--cwd") ?? process.cwd(), sandbox: args.flag("--sandbox"), developerInstructions });
  const firstPrompt = args.flag("--first-prompt-file");
  if (firstPrompt) { host.firstPrompt = fs.readFileSync(firstPrompt, "utf8"); try { fs.unlinkSync(firstPrompt); } catch { /* best effort */ } }
  createInterface({ input: child.stdout! }).on("line", line => host.onChildLine(line));
  child.on("exit", code => { host.onChildExit(); process.exit(code ?? 1); });
  child.on("error", error => { process.stderr.write(`codex did not start: ${error.message}\n`); host.onChildExit(); process.exit(127); });
  let offset = 0, carry = Buffer.alloc(0);
  const readInput = (): void => {
    let size: number;
    try { size = fs.statSync(inputFile!).size; } catch { return; }
    if (size <= offset) return;
    const fd = fs.openSync(inputFile!, "r");
    try {
      const buffer = Buffer.alloc(size - offset);
      const n = fs.readSync(fd, buffer, 0, buffer.length, offset);
      offset += n;
      carry = Buffer.concat([carry, buffer.subarray(0, n)]);
    } finally { fs.closeSync(fd); }
    let at: number;
    while ((at = carry.indexOf(10)) >= 0) {
      const line = carry.subarray(0, at).toString("utf8");
      const bytes = at + 1;
      carry = carry.subarray(bytes);
      host.onInputLine(line, bytes);
    }
  };
  setInterval(readInput, 100);
  process.on("SIGTERM", () => { child.kill("SIGTERM"); });
  process.on("SIGHUP", () => { child.stdin?.end(); });
  process.stdout.write("codex machine seat: the stream is data (stream_read / stream_send), not this screen.\n");
  host.start();
}

if (process.argv[1] && /codex-machine-host\.js$/.test(process.argv[1])) await main();
