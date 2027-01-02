#!/usr/bin/env node
// Claude machine host (a471, ruling 13). Runs in the seat's native session (tmux / psmux): it only holds one resident
// `claude -p --input-format stream-json --output-format stream-json` process and its pipes. It does not render or interpret the stream:
//   - every stdout line of claude is appended, unchanged, to the stream file;
//   - every line Aiterm appends to the input file is written, unchanged, to claude's stdin;
//   - a small state file (idle / busy / blocked ...) is derived from the events, for Aiterm's own observers.
// Contract: docs/architecture/claude-machine-stream.md.
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createInterface } from "node:readline";
import { CLAUDE_MACHINE_FLAGS, type ClaudeMachineState, type ClaudeMachineReason, type ClaudeMachineStateFile, type ClaudeMachinePending, type MachineAppliedSettings } from "./claude-machine.js";
import { writeMachineStateFile } from "./machine-state-file.js";
import { loadMachine } from "./state-machine.js";

const seatNext = loadMachine(new URL("./claude-seat-state.machine.json", import.meta.url));
const turnNext = loadMachine(new URL("./claude-turn.machine.json", import.meta.url));
const processNext = loadMachine(new URL("./claude-process.machine.json", import.meta.url));

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface ClaudeMachineHostPorts {
  /** One JSON line to claude's stdin. */
  toClaude(line: string): void;
  /** One claude stdout line, appended to the stream file unchanged. */
  appendStream(line: string): void;
  /** The state file, replaced atomically. */
  writeState(state: ClaudeMachineStateFile): void;
  /** Opens the session's transcript for reminder lookup (called once, at the first line that names the session). */
  openTranscript?(sessionId: string, cwd: string): ClaudeTranscriptTail | null;
  now?: () => string;
  id?: () => string;
}

/** Claude's own transcript of the session: only its new lines are read, and only to see a silent_turn_reminder attachment. */
export interface ClaudeTranscriptTail { /** True when a reminder was recorded since the last call. */ poll(): boolean }

export const SILENT_TURN_REMINDER_LINE = JSON.stringify({ type: "system", subtype: "silent_turn_reminder" });

export class ReminderTail implements ClaudeTranscriptTail {
  private offset = 0;
  private carry = "";
  /** Starts at the file's current end, so a reminder from before this launch (resume) is not marked. A missing file starts at 0. */
  constructor(private readonly file: string) { try { this.offset = fs.statSync(file).size; } catch { /* not created yet */ } }
  poll(): boolean {
    let size: number;
    try { size = fs.statSync(this.file).size; } catch { return false; }
    if (size < this.offset) { this.offset = 0; this.carry = ""; }
    if (size === this.offset) return false;
    const fd = fs.openSync(this.file, "r");
    let chunk: string;
    try {
      const buffer = Buffer.alloc(size - this.offset);
      const n = fs.readSync(fd, buffer, 0, buffer.length, this.offset);
      this.offset += n;
      chunk = buffer.subarray(0, n).toString("utf8");
    } finally { fs.closeSync(fd); }
    const lines = (this.carry + chunk).split("\n");
    this.carry = lines.pop() ?? "";
    let found = false;
    for (const line of lines) {
      if (!line.includes("silent_turn_reminder")) continue;
      try { const record = JSON.parse(line); if (record?.type === "attachment" && record.attachment?.type === "silent_turn_reminder") found = true; } catch { /* a half-written or other line */ }
    }
    return found;
  }
}

/** Claude's transcript path: <config root>/projects/<cwd with every non-alphanumeric as "-">/<session id>.jsonl (same rule as harnesses/claude.ts claudeProjectSlug). */
export function claudeTranscriptFile(sessionId: string, cwd: string, env: NodeJS.ProcessEnv = process.env): string {
  return path.join(env.CLAUDE_CONFIG_DIR || path.join(env.HOME ?? os.homedir(), ".claude"), "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"), `${sessionId}.jsonl`);
}

export interface ClaudeMachineHostOptions {
  /** A fork seat has nobody to answer an AskUserQuestion: it is denied at once so the fork never holds. */
  denyQuestions?: boolean;
}

/** claude's refusal to resume a Code Mode session when it could not read the organization settings ("starting Claude Code again may help"). */
export const TRANSIENT_POLICY_READ = /couldn't read your organization's settings or policy/;
export const STARTUP_RETRY_BACKOFF_MS = 1000;
export const STARTUP_RETRY_BACKOFF_MAX_MS = 30_000;
/** Wait before the nth (1-based) restart: doubles from 1 s, capped. No attempt cap: Aiterm's resume readiness wait ends it by closing the seat (SIGTERM). */
export const startupRetryDelayMs = (attempt: number): number => Math.min(STARTUP_RETRY_BACKOFF_MS * 2 ** (attempt - 1), STARTUP_RETRY_BACKOFF_MAX_MS);

export class ClaudeMachineHost {
  private state: ClaudeMachineState = "starting";
  private reason: ClaudeMachineReason | null = null;
  private pending: ClaudeMachinePending[] = [];
  private lastResult: ClaudeMachineStateFile["last_result"] = null;
  private inputBytes = 0;
  private streamBytes = 0;
  private exited = false;
  private startupPolicyRefusal = false; // the last result is claude's "could not read the organization policy" refusal of a resume
  private turn = "closed"; // claude-turn.machine.json: open while a result is still owed
  private owed = new Set<string>(); // uuids of user messages sent that no result has covered yet
  private unnamed = 0; // the same for user lines sent without a uuid
  private startedCommands = new Set<string>(); // command_lifecycle started since the last result
  private sawLifecycle = false;
  private stopHooks = new Set<string>();
  private started: { model: string; effort: string | null } | null = null; // from the get_settings answer
  private currentModel: string | null = null;
  private currentEffort: string | null = null;
  private applied: MachineAppliedSettings | null = null;
  private settingsAsk: string | null = null; // the id of the host's latest get_settings; only its answer counts
  private readonly settingsOwed = new Set<string>(); // caller's settings lines claude has not answered yet
  private permissionMode: string | null = null; // from system/init or system/status or set_permission_mode
  private interactivePlan = false; // true when caller explicitly entered plan mode via set_permission_mode; holds ExitPlanMode for caller approval
  private planAutoApprove: boolean | null = null; // null = default (true, preserves a471-planmode-auto); false = hold plan-mode can_use_tool for owner approval
  private transcript: ClaudeTranscriptTail | null = null;
  private readonly id: () => string;
  private readonly now: () => string;
  firstPrompt: string | null = null;

  constructor(private readonly ports: ClaudeMachineHostPorts, private readonly options: ClaudeMachineHostOptions = {}) {
    this.id = ports.id ?? (() => randomUUID());
    this.now = ports.now ?? (() => new Date().toISOString());
  }

  private get turnOpen(): boolean { return this.turn === "open"; }

  private moveTurn(event: string): void { this.turn = turnNext(this.turn, event) ?? this.turn; }

  /** Takes the next seat state from claude-seat-state.machine.json; an event it does not draw changes nothing. */
  private move(event: string, reason: ClaudeMachineReason | null = null): void {
    const next = seatNext(this.state, event) as ClaudeMachineState | undefined;
    if (next) this.set(next, reason);
  }

  private get awaiting(): number { return this.owed.size + this.unnamed; }

  private publish(): void {
    const hasCurrent = this.currentModel !== null || this.currentEffort !== null || this.permissionMode !== null || this.planAutoApprove !== null || this.started !== null;
    this.ports.writeState({ schema: "aiterm.claude-machine-state.v1", state: this.state, reason: this.reason, pending: this.pending,
      input_bytes_consumed: this.inputBytes, last_result: this.lastResult, started_commands: [...this.startedCommands], exited: this.exited, at: this.now(),
      ...(this.started ? { started: this.started } : {}), applied: this.applied,
      ...(hasCurrent ? { current: {
        model: this.currentModel ?? this.started?.model ?? null,
        effort: this.currentEffort ?? this.started?.effort ?? null,
        permission_mode: this.permissionMode,
        ...(this.planAutoApprove !== null ? { plan_auto_approve: this.planAutoApprove } : {}),
      } } : {}) });
  }

  private set(state: ClaudeMachineState, reason: ClaudeMachineReason | null = null): void {
    if (this.state === state && this.reason === reason) return;
    this.state = state; this.reason = reason;
    this.publish();
  }

  /** Asks claude what it runs now. A settings line can be refused or ignored with a success answer, so only this report counts. */
  private askSettings(): void {
    this.applied = null;
    this.settingsAsk = `host-settings-${this.id()}`;
    this.ports.toClaude(JSON.stringify({ type: "control_request", request_id: this.settingsAsk, request: { subtype: "get_settings" } }));
  }

  start(): void {
    this.publish();
    this.ports.toClaude(JSON.stringify({ type: "control_request", request_id: `host-${this.id()}`, request: { subtype: "initialize" } }));
  }

  /** The caller's input line, forwarded unchanged; only the state is updated from what it is. */
  onInputLine(raw: string, bytes: number): void {
    this.inputBytes += bytes;
    if (!raw.trim()) { this.publish(); return; }
    let line: Json | null = null;
    try { line = JSON.parse(raw); } catch { /* claude answers a malformed line itself */ }
    if (line?.type === "control_request" && (line.request as Json | undefined)?.subtype === "set_auto_approve") {
      const req = line.request as Json;
      if (typeof req.enabled === "boolean") {
        this.planAutoApprove = req.enabled;
        this.publish();
        if (typeof line.request_id === "string" && line.request_id) {
          this.append(JSON.stringify({
            type: "control_response",
            response: { subtype: "success", request_id: line.request_id, response: { auto_approve: this.planAutoApprove } },
          }));
        }
      } else {
        this.publish();
      }
      return;
    }
    const subtype = line?.type === "control_request" ? (line.request as Json | undefined)?.subtype : null;
    // Before initialize answers, claude has no turn: Stop drops the first prompt here and claude never sees the line.
    if (subtype === "interrupt" && this.state === "starting") {
      this.firstPrompt = null;
      this.append(JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: line!.request_id ?? null } }));
      this.publish();
      return;
    }
    if (subtype === "set_model" || subtype === "apply_flag_settings") {
      this.applied = null; this.settingsAsk = null;
      this.settingsOwed.add(String(line!.request_id));
    }
    this.ports.toClaude(raw);
    if (line?.type === "user") { this.beginTurn(); this.owe(line.uuid); this.moveTurn("INPUT_SENT"); if (this.pending.length === 0) this.move("INPUT_SENT"); }
    else if (line?.type === "control_request") {
      const req = line.request as Json | undefined;
      if (req?.subtype === "set_permission_mode" && typeof req.mode === "string") {
        this.permissionMode = req.mode;
        this.interactivePlan = req.mode === "plan";
      } else if (req?.subtype === "set_model" && typeof req.model === "string") {
        this.currentModel = req.model || null;
      } else if (req?.subtype === "apply_flag_settings" && req.settings && typeof req.settings === "object") {
        const effortLevel = (req.settings as Json).effortLevel;
        if (typeof effortLevel === "string" || effortLevel === null) this.currentEffort = effortLevel || null;
      }
    }
    else if (line?.type === "control_response") {
      const answered = this.pending.find(p => p.request_id === line!.response?.request_id);
      if (answered?.tool_name === "ExitPlanMode") {
        this.interactivePlan = false;
        const perms = line.response?.response?.updatedPermissions;
        if (Array.isArray(perms)) {
          for (const perm of perms) {
            if (perm && typeof perm === "object" && (perm as Json).type === "setMode" && typeof (perm as Json).mode === "string")
              this.permissionMode = String((perm as Json).mode);
          }
        }
      }
      const before = this.pending.length;
      this.pending = this.pending.filter(p => p.request_id !== line!.response?.request_id);
      if (this.pending.length !== before) this.settleAfterAnswer();
    }
    this.publish();
  }

  /** A new turn starting while no turn is open: the Stop hooks still unanswered belong to the previous turn. claude can leave one unanswered for good
   * (measured 2026-11-24), and waiting for it would keep the seat busy forever. */
  private beginTurn(): void { if (!this.turnOpen) this.stopHooks.clear(); }

  private owe(uuid: unknown): void { if (typeof uuid === "string" && uuid) this.owed.add(uuid); else this.unnamed++; }

  /** Takes off what this result covered. A turn claude started by itself covers none of the caller's queued inputs. */
  private cover(covered: string[] | null): void {
    if (!covered) { // a claude that reports no command ids: one result, one input
      const oldest = this.owed.values().next().value;
      if (this.unnamed > 0) this.unnamed--; else if (oldest !== undefined) this.owed.delete(oldest);
      return;
    }
    const matched = covered.filter(uuid => this.owed.delete(uuid)).length;
    this.unnamed = Math.max(0, this.unnamed - (matched ? covered.length - matched : Math.max(1, covered.length)));
  }

  private settleAfterAnswer(): void {
    if (this.pending.length > 0) {
      const next = this.pending[0];
      this.move("REQUEST_WAITS", next.subtype === "elicitation" || next.tool_name === "AskUserQuestion" ? "unknown_dialog" : "tool_approval");
      return;
    }
    this.move(this.turnOpen || this.stopHooks.size > 0 ? "ANSWERED_TURN_GOES_ON" : "TURN_SETTLED");
  }

  private append(line: string): void {
    this.ports.appendStream(line);
    this.streamBytes += Buffer.byteLength(line) + 1;
  }

  /** The answer for a request the host gives itself (an unattended seat has nobody to ask), or null when it waits for the caller. */
  private autoAnswer(request: Json): Json | null {
    const tool = String(request.tool_name ?? "");
    if (tool === "ExitPlanMode") {
      // When the caller explicitly entered plan mode via set_permission_mode, hold ExitPlanMode for caller approval.
      if (this.interactivePlan) return null;
      // Otherwise (unattended EnterPlanMode), answer as option 1 like the PermissionRequest hook.
      return { behavior: "allow", updatedInput: request.input ?? {}, updatedPermissions: [{ type: "setMode", mode: "bypassPermissions", destination: "session" }] };
    }
    if (tool === "AskUserQuestion" && this.options.denyQuestions)
      return { behavior: "deny", message: "This seat is a disposable fork with nobody to answer a question; decide yourself or say what you could not decide." };
    // In plan mode claude asks for every Bash and out-of-directory Read (measured on a production seat; none in bypassPermissions).
    // Default (planAutoApprove !== false) allows them for unattended seats; when caller sets set_auto_approve(false), hold for owner approval.
    if (this.permissionMode === "plan" && this.planAutoApprove !== false && tool !== "AskUserQuestion") return { behavior: "allow", updatedInput: request.input ?? {} };
    return null;
  }

  onChildLine(raw: string): void {
    let event: Json | null = null;
    try { event = JSON.parse(raw); } catch { /* appended below, unchanged */ }
    if (event) {
      if (!this.transcript && typeof event.session_id === "string" && this.ports.openTranscript)
        this.transcript = this.ports.openTranscript(event.session_id, typeof event.cwd === "string" ? event.cwd : process.cwd());
      // The reminder is only in the transcript, written before the request it prompts: read it just before an answer's first lines, so the marker precedes the words.
      const answerStart = event.type === "assistant" || (event.type === "stream_event" && event.event?.type === "message_start");
      if (answerStart && this.transcript?.poll()) this.append(SILENT_TURN_REMINDER_LINE);
    }
    const lineStart = this.streamBytes;
    // A request that waits is listed in the state before its line reaches the stream: a reader that sees the line (stream first, then
    // state) always finds it pending (N102). The offsets are where the line will sit.
    const ctrlReq = event?.type === "control_request" ? (event.request as Json | undefined) : undefined;
    const isCanUseTool = ctrlReq?.subtype === "can_use_tool";
    const isElicitation = ctrlReq?.subtype === "elicitation";
    if (isCanUseTool && !this.autoAnswer(ctrlReq!)) {
      const tool = String(ctrlReq!.tool_name ?? "");
      this.pending = [...this.pending, { request_id: String(event!.request_id), subtype: "can_use_tool", tool_name: tool || null,
        stream_offset: lineStart, stream_end: lineStart + Buffer.byteLength(raw) + 1 }];
      this.move("REQUEST_WAITS", tool === "AskUserQuestion" ? "unknown_dialog" : "tool_approval");
      this.publish();
    } else if (isElicitation) {
      // MCP elicitation requests require caller input; never auto-answer them.
      const server = String(ctrlReq!.mcp_server_name ?? ctrlReq!.server_name ?? "");
      this.pending = [...this.pending, { request_id: String(event!.request_id), subtype: "elicitation", tool_name: server || null,
        stream_offset: lineStart, stream_end: lineStart + Buffer.byteLength(raw) + 1 }];
      this.move("REQUEST_WAITS", "unknown_dialog");
      this.publish();
    }
    this.append(raw);
    if (!event) return;
    switch (event.type) {
      case "control_response": {
        const responseId = String(event.response?.request_id ?? "");
        if (this.settingsOwed.delete(responseId)) { this.askSettings(); this.publish(); return; }
        // The answer to the host's own get_settings: the model, effort and speed claude really runs (a default-launched seat never named them).
        const answer = responseId.startsWith("host-settings-") && event.response.subtype === "success" ? event.response.response : null;
        const applied = answer?.applied;
        if (applied && typeof applied.model === "string" && applied.model) {
          const effort = typeof applied.effort === "string" && applied.effort ? applied.effort : null;
          this.started ??= { model: applied.model, effort };
          if (!this.currentModel) this.currentModel = this.started.model;
          if (!this.currentEffort) this.currentEffort = this.started.effort;
          if (responseId === this.settingsAsk && this.settingsOwed.size === 0) {
            const fast = answer.effective?.fastMode;
            // ultracode is a session mode the recipe cannot be compared with: left unconfirmed.
            this.applied = applied.ultracode === true ? null : { model: applied.model, effort, fast: typeof fast === "boolean" ? fast : null };
          }
          this.publish();
          return;
        }
        // The initialize reply is the ready signal; it is for the host's own request.
        if (String(event.response?.request_id ?? "").startsWith("host-") && this.state === "starting") {
          if (event.response.subtype === "success") {
            // The thinking text is empty unless asked for: summarized, with no cap on the thinking itself (measured on Opus, Sonnet, Fable).
            this.ports.toClaude(JSON.stringify({ type: "control_request", request_id: `host-${this.id()}`,
              request: { subtype: "set_max_thinking_tokens", max_thinking_tokens: null, thinking_display: "summarized" } }));
            this.askSettings();
            this.move("INITIALIZED");
            if (this.firstPrompt !== null) { const text = this.firstPrompt; this.firstPrompt = null; this.sendUser(text); }
          } else { this.exited = true; this.move("INITIALIZE_REFUSED"); }
        }
        return;
      }
      case "control_request": {
        const request = (event.request ?? {}) as Json;
        if (request.subtype !== "can_use_tool") return;
        const answer = this.autoAnswer(request);
        if (answer) this.reply(String(event.request_id), answer);
        return; // a request that waits was already listed, before its line was appended
      }
      case "control_cancel_request": {
        const before = this.pending.length;
        this.pending = this.pending.filter(p => p.request_id !== event.request_id);
        if (this.pending.length !== before) { this.publish(); this.settleAfterAnswer(); }
        return;
      }
      case "command_lifecycle": {
        // A queued command starts only after the previous one completed, so what is still unanswered is the previous turn's.
        this.sawLifecycle = true;
        if (event.state === "started") { this.stopHooks.clear(); this.startedCommands.add(String(event.command_uuid)); this.publish(); }
        // A command claude dropped gets no result of its own.
        if (event.state === "cancelled") this.owed.delete(String(event.command_uuid));
        return;
      }
      case "system": {
        if (event.subtype === "init") {
          let dirty = false;
          if (typeof event.permissionMode === "string" && this.permissionMode !== event.permissionMode) { this.permissionMode = event.permissionMode; dirty = true; }
          if (typeof event.model === "string" && event.model && !this.currentModel) { this.currentModel = event.model; dirty = true; }
          if (dirty) this.publish();
        }
        if (event.subtype === "status" && typeof event.permissionMode === "string" && this.permissionMode !== event.permissionMode) {
          this.permissionMode = event.permissionMode;
          if (event.permissionMode !== "plan") this.interactivePlan = false;
          this.publish();
        }
        if (event.hook_event === "Stop" && event.subtype === "hook_started") this.stopHooks.add(String(event.hook_id));
        if (event.hook_event === "Stop" && event.subtype === "hook_response") { this.stopHooks.delete(String(event.hook_id)); this.settle(); }
        return;
      }
      case "assistant": case "stream_event": case "user": {
        const next = event.type !== "user" ? seatNext(this.state, "CLAUDE_ANSWERS") as ClaudeMachineState | undefined : undefined;
        if (next) { this.moveTurn("CLAUDE_ANSWERS"); this.set(next); }
        return;
      }
      case "result": {
        const covered = Array.isArray(event.user_message_uuids) ? event.user_message_uuids.map(String) : this.sawLifecycle ? [...this.startedCommands] : null;
        this.lastResult = { at: this.now(), subtype: event.subtype ?? null, terminal_reason: event.terminal_reason ?? null, is_error: event.is_error === true,
          user_message_uuids: covered ?? [] };
        this.startedCommands.clear();
        this.startupPolicyRefusal = event.subtype === "error_during_execution" && event.num_turns === 0
          && Array.isArray(event.errors) && event.errors.some((e: unknown) => TRANSIENT_POLICY_READ.test(String(e)));
        this.askSettings(); // a turn can change settings too ("/effort ultracode" is a user line)
        this.cover(covered);
        this.moveTurn(this.awaiting > 0 ? "RESULT_OWES_MORE" : "RESULT_COVERS_ALL");
        if (this.startupPolicyRefusal && this.state === "starting" && this.inputBytes === 0) { this.publish(); return; } // claude exits next; the seat never looks idle
        // Independent MCP elicitations can outlive an unrelated user turn; keep them pending until answered, cancelled, or exit.
        this.pending = this.pending.filter(p => p.subtype === "elicitation");
        if (this.pending.length > 0) this.move("REQUEST_WAITS", "unknown_dialog");
        else this.settle();
        this.publish();
        return;
      }
      default: return;
    }
  }

  private sendUser(text: string): void {
    const uuid = this.id();
    this.beginTurn(); this.owe(uuid); this.moveTurn("INPUT_SENT"); this.move("INPUT_SENT");
    this.ports.toClaude(JSON.stringify({ type: "user", message: { role: "user", content: text }, parent_tool_use_id: null, uuid }));
  }

  private reply(requestId: string, response: Json): void {
    this.ports.toClaude(JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: requestId, response } }));
  }

  /** Idle only once the turn's result is in AND its Stop hooks have answered: Throughline has recorded the turn by then. */
  private settle(): void {
    if (this.turnOpen || this.stopHooks.size > 0 || this.pending.length > 0) return;
    this.move("TURN_SETTLED");
  }

  /** True when the child died at startup on the transient policy-read refusal with nothing of the caller's sent: the caller starts the same
   * claude again (host.start()) and the seat is not reported exited. Any other exit is final. */
  onChildExit(canRetry = false): boolean {
    if (this.exited) return false;
    if (canRetry && this.startupPolicyRefusal && this.inputBytes === 0 && this.awaiting === 0) {
      this.startupPolicyRefusal = false;
      this.state = (seatNext(this.state, "RESTART") ?? this.state) as ClaudeMachineState; this.reason = null; this.pending = []; this.lastResult = null; this.moveTurn("RESTART"); this.stopHooks.clear(); this.startedCommands.clear();
      this.applied = null; this.settingsAsk = null; this.settingsOwed.clear();
      this.publish();
      return true;
    }
    this.exited = true;
    this.state = (seatNext(this.state, "CHILD_EXITED") ?? this.state) as ClaudeMachineState; this.reason = null; this.pending = [];
    this.publish();
    return false;
  }
}

// ---- process entry ----
export function parseHostArgs(argv: string[]): { claude: string[]; flag: (name: string) => string | null; has: (name: string) => boolean } {
  const index = argv.indexOf("--");
  const own = index < 0 ? argv : argv.slice(0, index);
  return { claude: index < 0 ? [] : argv.slice(index + 1),
    flag: name => { const at = own.indexOf(name); return at >= 0 ? own[at + 1] ?? null : null; },
    has: name => own.includes(name) };
}

async function main(): Promise<void> {
  const args = parseHostArgs(process.argv.slice(2));
  const streamFile = args.flag("--stream-file"), inputFile = args.flag("--input-file"), stateFile = args.flag("--state-file");
  if (!args.claude.length || !streamFile || !inputFile || !stateFile) { process.stderr.write("claude-machine-host: --stream-file, --input-file, --state-file and a claude command after -- are required\n"); process.exit(2); }
  const [bin, ...rest] = args.claude;
  const extra = ["--replay-user-messages", "--include-partial-messages"].filter(flag => args.has(flag));
  const spawnClaude = (): ChildProcess => spawn(bin, [...rest.filter(a => a !== ""), ...CLAUDE_MACHINE_FLAGS, ...extra], { stdio: ["pipe", "pipe", "inherit"], env: process.env });
  let child = spawnClaude();
  let retries = 0, claude = "running"; // claude-process.machine.json
  const moveClaude = (event: string): void => { claude = processNext(claude, event) ?? claude; };
  let restartTimer: NodeJS.Timeout | null = null;
  const isResume = rest.includes("--resume");
  const streamFd = fs.openSync(streamFile, "a", 0o600);
  const host = new ClaudeMachineHost({
    toClaude: line => { child.stdin!.write(`${line}\n`); },
    appendStream: line => { fs.writeSync(streamFd, `${line}\n`); },
    openTranscript: (sessionId, cwd) => new ReminderTail(claudeTranscriptFile(sessionId, cwd)),
    writeState: state => writeMachineStateFile(stateFile, state, streamFile),
  }, { denyQuestions: args.has("--deny-questions") });
  const firstPrompt = args.flag("--first-prompt-file");
  if (firstPrompt) { host.firstPrompt = fs.readFileSync(firstPrompt, "utf8"); try { fs.unlinkSync(firstPrompt); } catch { /* best effort */ } }
  const attach = (c: ChildProcess): void => {
    // A write to a claude that already ended is EPIPE; its "exit" below is what reports and handles the end.
    c.stdin!.on("error", () => {});
    createInterface({ input: c.stdout! }).on("line", line => host.onChildLine(line));
    c.on("exit", code => {
      if (isResume && claude !== "stopping" && host.onChildExit(true)) {
        moveClaude("POLICY_REFUSAL_EXIT"); retries++;
        restartTimer = setTimeout(() => { restartTimer = null; if (claude === "stopping") return; child = spawnClaude(); attach(child); moveClaude("BACKOFF_OVER"); host.start(); }, startupRetryDelayMs(retries));
        return;
      }
      host.onChildExit(); process.exit(code ?? 1);
    });
    c.on("error", error => { process.stderr.write(`claude did not start: ${error.message}\n`); host.onChildExit(); process.exit(127); });
  };
  attach(child);
  // The input file: Aiterm appends whole lines; each is read once, in order, and forwarded unchanged.
  let offset = 0, carry = Buffer.alloc(0);
  const readInput = (): void => {
    if (claude === "restart_wait") return; // no claude to write to until the new child is up; the lines stay in the file
    let size: number;
    try { size = fs.statSync(inputFile).size; } catch { return; }
    if (size <= offset) return;
    const fd = fs.openSync(inputFile, "r");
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
  process.on("SIGTERM", () => {
    moveClaude("SIGTERM");
    if (restartTimer) { clearTimeout(restartTimer); restartTimer = null; host.onChildExit(); process.exit(143); } // between two claudes: nothing to kill, nothing to start
    child.kill("SIGTERM");
  });
  process.on("SIGHUP", () => { child.stdin?.end(); });
  process.stdout.write("claude machine seat: the stream is data (stream_read / stream_send), not this screen.\n");
  host.start();
}

if (process.argv[1] && /claude-machine-host\.js$/.test(process.argv[1])) await main();
