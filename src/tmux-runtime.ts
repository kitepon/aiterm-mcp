// 端末多重化 runtime の所有者。tmux（POSIX）/ psmux（Windows native）をどう見つけ、
// どの socket / namespace で、どの locale で叩くかはこのモジュールだけが知る。
// OS 分岐（isWin）と観測・起動規約の正本。
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { createHash, randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { AsyncLocalStorage } from "node:async_hooks";
import stringWidth from 'string-width';
import { AitermError, NativeIdentityError, PaneReadFailure, ptyDependencyError, setNativeIssuanceProbe } from "./errors.js";
import { freshShared, spawnCollect } from "./spawn-collect.js";
import { guardTmuxExecution, beforeExecutionEffect, hasExecutionCreationScope, prepareExecutionCreation, captureExecutionCreatedNative } from "./execution-effect.js";
import { ExecutionError } from "./execution-wire.js";

import { parseNativeSessionReceipt, nativePaneTarget, nativeSessionTarget, nativeSessionCondition, type NativeSessionReceipt } from "./native-session.js";
import { helperExecutable } from "./windows-exec.js";
import { psmuxDataDir } from "./psmux-data-dir.js";
import { ensureOwnerSockDir, selectSockDir } from "./sock-dir.js";
export type { NativeSessionReceipt } from "./native-session.js";
type NativeTarget = { session: string | null; target: NativeSessionReceipt | null; verify: () => void;
  created?: (receipt: NativeSessionReceipt) => void; checking?: boolean; allowExitedPane?: boolean;
  setup?: NativeSetup; completedSetup?: NativeSetup; creationCondition?: string; allowRefusal?: boolean;
  /** Shared by every nested frame of one send: set (never cleared) once an input command passed its identity check and ran unrefused, a direct worker send began, or a machine append began. */
  issuance: { issued: boolean };
  inputPending?: boolean };
type NativeSetup = { token: string; window: string; shell: string; target: NativeSessionReceipt | null };
const nativeTargets = new AsyncLocalStorage<NativeTarget>();
/** The send-level input record. It exists whether or not a native frame does (no receipt: the send runs frame-less), and every frame shares it. */
const sendIssuance = new AsyncLocalStorage<{ issued: boolean }>();
setNativeIssuanceProbe(() => (sendIssuance.getStore() ?? nativeTargets.getStore()?.issuance)?.issued);
// A second, outer record that only answers "did this tool call reach an input effect"; it never changes the send records above.
const sendWatch = new AsyncLocalStorage<{ issued: boolean }>();
export function watchSendIssuance<T>(record: { issued: boolean }, body: () => T): T { return sendWatch.run(record, body); }
function noteWatchedInput(): void { const watch = sendWatch.getStore(); if (watch) watch.issued = true; }
/** Runs one send with its input record (reusing the enclosing send's). The record is never cleared. */
export function withSendIssuance<T>(body: (record: { issued: boolean }) => T): T {
  const record = sendIssuance.getStore();
  return record ? body(record) : (() => { const fresh = { issued: false }; return sendIssuance.run(fresh, () => body(fresh)); })();
}
/** Call immediately BEFORE an input effect that does not pass through runTmux (machine append): from then on every refusal in this send is `unknown`. */
/** Whether input may already have been issued by the send this code runs in. */
export function nativeInputIssued(): boolean { return (sendIssuance.getStore() ?? nativeTargets.getStore()?.issuance)?.issued === true; }
export function markNativeInputIssued(): void { const record = sendIssuance.getStore() ?? nativeTargets.getStore()?.issuance; if (record && !unsubmittedInput) record.issued = true; noteWatchedInput(); }
let unsubmittedInput = false;
/** Synchronous writes of text that cannot run without a later Enter (a control-free launch line): they are not input issuance. */
export function withUnsubmittedInput<T>(body: () => T): T {
  unsubmittedInput = true;
  try { return body(); } finally { unsubmittedInput = false; }
}
function hasInputCommand(args: string[]): boolean { return args.some((word, i) => INPUT_COMMANDS.has(word) && (i === 0 || args[i - 1] === ";")); }
const nativeReads = new Set(["list-sessions", "list-commands", "list-panes", "list-windows", "has-session", "display-message", "capture-pane", "show-environment", "show-options"]);
const nativePanes = new Set(["send-keys", "paste-buffer", "pipe-pane", "capture-pane", "display-message", "list-panes", "rename-window", "set-window-option"]);
// Every site names itself: the same refusal text from fifteen places could not be traced (macbook 2026-11-10).
// Proven replacement only when tmux itself says the session/server is gone or its identity differs; any other read failure is identity_unknown.
const nativeTargetUnavailable = (reason: string) => new NativeIdentityError(`AGENT_RESUME_UNCONFIRMED: Cannot verify the identity of the native terminal. native_reason=${reason}`,
  /^native_identity_changed|^native_pane_exited|^native_creation_marker_changed|^native_pane_gone\(.*(can't find|no server running|no such session)/is.test(reason) ? "native_replaced" : "identity_unknown");
const tmuxFailure = (r: { code: number; stderr: string }) => `rc=${r.code} ${r.stderr.trim().split("\n")[0].slice(0, 160)}`.trim();
function verifyNativeTarget(frame: NativeTarget): void {
  if (frame.checking) return;
  frame.checking = true;
  try { frame.verify(); } catch (error) { if (error instanceof NativeIdentityError && frame.issuance.issued) error.inputIssued = true; throw error; } finally { frame.checking = false; }
}
const INPUT_COMMANDS = new Set(["send-keys", "paste-buffer", "load-buffer", "set-buffer"]);

/** Target routing only: guardTmuxExecution still owns every effect authorization. */
export function withNativeSessionTarget<T>(target: NativeSessionReceipt, verify: () => void, body: () => T, allowExitedPane = false): T {
  const enclosing = nativeTargets.getStore();
  if (enclosing && JSON.stringify(enclosing.target) !== JSON.stringify(target)) throw nativeTargetUnavailable("enclosing_target_differs");
  const frame: NativeTarget = { session: target.session_id, target, verify, allowExitedPane, issuance: sendIssuance.getStore() ?? enclosing?.issuance ?? { issued: false } };
  // A failure never downgrades: issued once, unknown for every later refusal, however it propagates.
  const stamp = (error: unknown): never => { if (error instanceof NativeIdentityError && frame.issuance.issued) error.inputIssued = true; throw error; };
  return nativeTargets.run(frame, () => {
    try {
      verifyNativeTarget(frame);
      const result = body();
      return typeof (result as { then?: unknown } | null)?.then === "function" ? (result as unknown as PromiseLike<unknown>).then(undefined, stamp) as T : result;
    } catch (error) { return stamp(error); }
  });
}
export function hasVerifiedNativeSessionTarget(name: string): boolean {
  const frame = nativeTargets.getStore();
  if (!frame?.target || frame.session !== name) return false;
  verifyNativeTarget(frame);
  return true;
}
export function withNativeSessionCreation<T>(session: string | null, created: (receipt: NativeSessionReceipt) => void,
  verify: () => void, body: () => T): T {
  if (nativeTargets.getStore()) throw nativeTargetUnavailable("nested_creation");
  return nativeTargets.run({ session, target: null, created, verify, issuance: { issued: false } }, body);
}

const CREATION_TOKEN_OPTION = "@aiterm_create_token";
export function hasNativeSessionSetupRollback(): boolean { return !!nativeTargets.getStore()?.setup; }

/** Only the native setup is transactional; later readiness may intentionally retain a live agent. */
export function withNativeSessionSetupRollback<T>(shell: string, body: () => T): T {
  const frame = nativeTargets.getStore();
  if (!frame?.created || frame.setup) return body();
  const token = randomBytes(16).toString("hex");
  const setup: NativeSetup = { token, window: `aiterm-create-${token}`, shell: path.basename(shell), target: null };
  frame.setup = setup;
  try {
    const result = body();
    frame.completedSetup = setup;
    return result;
  } catch (error) {
    const created = setup.target, name = created?.session_id ?? frame.session;
    const rows = killCreatedNative(setup, name);
    // Only a complete listing proves absence; an already absent native (the created callback may have closed it) is a finished rollback.
    if (rows && name !== null && !rows.some(row => row[1] === name)) { if (error instanceof AitermError) error.nativeSessionAbsent = name; }
    else if (created && (!rows || rows.some(row => row[0] === created.native_id)) && error instanceof Error)
      error.message += "\ncreation_rollback_unconfirmed: Cannot confirm cleanup of the created terminal.";
    throw error;
  } finally { delete frame.setup; }
}

/** Closes only the native this creation made (tuple + token, no OS birth read) and returns the listing taken after it. */
function killCreatedNative(setup: NativeSetup, name: string | null): string[][] | null {
  const created = setup.target;
  let rows: string[][] | null = null;
  try {
    if (created) creationCommand(setup, ["kill-session", "-t", created.session_id], true);
    rows = nativeSessionRows(name);
  } catch { /* an unavailable listing proves nothing */ }
  // psmux 3.3.8 delists a killed session at once, but its server holds the session name until it exits: a same-name
  // create in between fails with "failed to create session" (psmux 3b48a75). Wait for that exit, bounded.
  if (isWin && created && rows && !rows.some(row => row[1] === name)) waitForProcessExit(created.server_pid, PSMUX_EXIT_WAIT_MS);
  return rows;
}

/** The rollback of a setup that already succeeded, for a launch that fails before its command is submitted. Null without one. */
export function createdNativeRollback(): (() => void) | null {
  const setup = nativeTargets.getStore()?.completedSetup;
  if (!setup?.target) return null;
  // Outside the creation frame: its verify is what just failed.
  return () => nativeTargets.exit(() => { killCreatedNative(setup, setup.target!.session_id); });
}

const PSMUX_EXIT_WAIT_MS = 10_000;
function waitForProcessExit(pid: number, timeoutMs: number): void {
  const alive = () => { try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; } };
  for (const deadline = performance.now() + timeoutMs; alive() && performance.now() < deadline;)
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
}

/** [native id, name] of every session, or null when the listing is unavailable or `name` was not read. Reads absence as
 * core.listNativeSessionsResult does. */
function nativeSessionRows(name: string | null): string[][] | null {
  // Outside the creation frame: its verify would throw on the non-zero exit that proves the server is gone.
  const list = () => nativeTargets.exit(() => runTmux(false, undefined, ["list-sessions", "-F", "#{session_id}\t#{session_name}"]));
  let listed = list();
  // A server that just lost its last session answers this for a moment before "no server running" (macOS, 2026-10-23).
  for (const deadline = performance.now() + 500; listed.code !== 0 && /server exited unexpectedly/i.test(listed.stderr) && performance.now() < deadline;) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    listed = list();
  }
  for (let attempt = 1; ; attempt++, listed = list()) {
    if (listed.code !== 0 && !/no server running|No such file or directory/i.test(listed.stderr)) return null;
    let rows = listed.code === 0 ? listed.stdout.split(/\r?\n/) : [];
    if (rows.at(-1) === "") rows.pop();
    // psmux prints a blank row for a server it could not read; that name is found in its registry instead.
    if (hasPsmuxRegistry()) rows = rows.filter(Boolean);
    const split = rows.map(row => row.split(/[\t ]/));
    // tmux 3.7+ blanks the rest of a format that ran past its 100 ms budget: a blank row is unread, never absent.
    if (!split.some(row => row.length < 2 || !/^\$\d+$/.test(row[0]) || !row[1])) {
      try {
        if (name === null || !unreadPsmuxSessions(split.map(row => row[1])).includes(name)) return split;
      } catch { return null; }
    }
    if (attempt >= NATIVE_UNEVALUATED_TRIES) return null;
    pauseForStall();
  }
}

/** Is this session there: true, false, or null when it could not be read. */
export function nativeSessionPresence(name: string): boolean | null {
  const rows = nativeSessionRows(name);
  return rows === null ? null : rows.some(row => row[1] === name);
}

let psmuxRegistryOverride: boolean | null = null;
export function __testSetPsmuxRegistry(on: boolean | null): void { psmuxRegistryOverride = on; }
/** psmux runs one server per session and registers it as files; tmux is one server that prints every row. */
export function hasPsmuxRegistry(): boolean { return psmuxRegistryOverride ?? isWin; }

/** Sessions of this namespace that are registered (.port or .key) but have no row in `listed`: servers psmux did not read
 * (native-runtime.md "Windows psmux listings"). Throws PaneReadFailure when the registry cannot be read. */
export function unreadPsmuxSessions(listed: readonly string[]): string[] {
  if (!hasPsmuxRegistry()) return [];
  let files: string[];
  try { files = fs.readdirSync(psmuxDataDir()); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new PaneReadFailure(`Cannot get the session list: the psmux registry cannot be read (${error instanceof Error ? error.message : String(error)})`, 2);
  }
  const prefix = `${WIN_NS}__`, seen = new Set(listed), unread = new Set<string>();
  for (const file of files) {
    const name = file.startsWith(prefix) ? /^([A-Za-z0-9_-]{1,64})\.(?:port|key)$/.exec(file.slice(prefix.length))?.[1] : undefined;
    if (name && name !== "__warm__" && !seen.has(name)) unread.add(name);
  }
  return [...unread];
}

/** The blank -P receipt of a pinned creation, read back from the one session holding this call's witness window.
 * Unrelated blank rows do not matter: only the matched row binds. Null when it cannot be read. */
function witnessReceipt(window: string): string | null {
  for (let attempt = 1; attempt <= NATIVE_UNEVALUATED_TRIES; attempt++) {
    const listed = nativeTargets.exit(() => runTmux(false, undefined, ["list-sessions", "-F",
      "#{session_id}\t#{session_name}\t#{pid}\t#{pane_id}\t#{pane_pid}\t#{window_name}"]));
    const matched = listed.code === 0 ? listed.stdout.split(/\r?\n/).map(row => row.split("\t")).filter(row => row[5] === window) : [];
    if (matched.length === 1 && matched[0][0] && matched[0].slice(2, 5).every(Boolean)) return matched[0].slice(0, 5).join("\t") + "\n";
    pauseForStall();
  }
  return null;
}

// Fields expand left to right: an id, an empty name and a later value prove the name is literally empty, not unread.
const NAMELESS_RECEIPT = /^\$\d+\t\t[^\r\n]*[^\t\r\n]/;

/** Closes the nameless session this creation just printed. The receiving server re-checks it, so nothing else can match. */
function closeNameless(receipt: string, window?: string): boolean {
  const id = receipt.split("\t", 1)[0];
  const nameless = `#{&&:#{==:#{session_id},${id}},#{==:#{session_name},}}`;
  const condition = window ? `#{&&:${nameless},#{==:#{window_name},${window}}}` : nameless;
  return nativeTargets.exit(() => {
    for (let attempt = 1; attempt <= NATIVE_UNEVALUATED_TRIES; attempt++) {
      runTmux(false, undefined, ["if-shell", "-F", "-t", id, condition, `kill-session -t '${id}'`]);
      if (runTmux(false, undefined, ["has-session", "-t", id]).code !== 0) return true;
      pauseForStall();
    }
    return false;
  });
}

/** True only when a complete listing has no session of this name; an unavailable listing proves nothing. */
export function nativeSessionProvenAbsent(name: string): boolean {
  return nativeSessionPresence(name) === false;
}

// This scope is private to marker transfer and rollback; ordinary effects still require OS birth identity.
function creationCommand(setup: NativeSetup, args: string[], allowRefusal = false): { code: number; stdout: string; stderr: string } {
  const target = setup.target!;
  const creationCondition = `#{||:#{==:#{window_name},${setup.window}},#{==:#{${CREATION_TOKEN_OPTION}},${setup.token}}}`;
  return nativeTargets.run({ session: target.session_id, target, verify: () => {}, creationCondition, allowRefusal, issuance: sendIssuance.getStore() ?? nativeTargets.getStore()?.issuance ?? { issued: false } },
    () => runTmux(false, undefined, args));
}

const receiptUnparsed = (r: { code: number; stdout: string; stderr: string }) => `receipt_unparsed(stdout_bytes=${Buffer.byteLength(r.stdout)}; ${tmuxFailure(r)})`;
function captureNativeSessionReceipt(created: { code: number; stdout: string; stderr: string }): void {
  const frame = nativeTargets.getStore();
  if (!frame?.created || frame.target) throw nativeTargetUnavailable("receipt_not_expected");
  let target: NativeSessionReceipt;
  try { target = parseNativeSessionReceipt(created.stdout); } catch { throw nativeTargetUnavailable(receiptUnparsed(created)); }
  if (frame.session !== null && target.session_id !== frame.session) throw nativeTargetUnavailable("receipt_name_differs");
  frame.session = target.session_id;
  frame.target = target;
  if (frame.setup) {
    const setup = frame.setup;
    setup.target = { ...target };
    const commands = [["set-option", "-t", target.session_id, CREATION_TOKEN_OPTION, setup.token],
      ["rename-window", "-t", target.session_id, setup.shell]];
    if (isWin) {
      const inherited = creationCommand(setup, ["show-options", "-t", target.session_id, "-v", "automatic-rename"]);
      if (inherited.code !== 0 || !["on", "off"].includes(inherited.stdout.trim())) throw nativeTargetUnavailable(`automatic_rename_unread(${tmuxFailure(inherited)})`);
      commands.push(["set-window-option", "-t", target.session_id, "automatic-rename", inherited.stdout.trim()]);
    } else commands.push(["set-window-option", "-t", target.session_id, "-u", "automatic-rename"]);
    for (const command of commands) {
      const result = creationCommand(setup, command);
      if (result.code !== 0) throw nativeTargetUnavailable(`creation_command_failed(${command[0]}; ${tmuxFailure(result)})`);
    }
  }
  frame.created({ ...frame.target });
  verifyNativeTarget(frame);
}
function nativeSessionArgs(input: string[]): string[] {
  const frame = nativeTargets.getStore();
  if (!frame) return input;
  const args = [...input];
  let effect = false, targetedRead = false, inputCmd = false;
  for (let start = 0; start < args.length;) {
    let end = args.indexOf(";", start); if (end < 0) end = args.length;
    const command = args[start];
    if (INPUT_COMMANDS.has(command)) inputCmd = true;
    if (!nativeReads.has(command) && command !== "delete-buffer") effect = true;
    if (command === "new-session") {
      const named = args.findIndex((value, index) => index > start && index < end && value === "-s");
      if (frame.target || !frame.created || named < 0 || frame.session !== null && args[named + 1] !== frame.session) throw nativeTargetUnavailable("new_session_not_admitted");
    }
    const at = args.findIndex((value, index) => index > start && index < end && value === "-t");
    if (at >= 0) {
      if (frame.session === null && !frame.target && nativeReads.has(command)) { start = end + 1; continue; }
      targetedRead ||= nativeReads.has(command);
      const raw = args[at + 1], named = /^=?([A-Za-z0-9_-]{1,64})(?::(?:\d+(?:\.\d+)?)?)?$/.exec(raw);
      const own = named?.[1] === frame.session || raw === frame.target?.native_id || raw === frame.target?.pane_id
        || frame.target !== null && raw === nativePaneTarget(frame.target);
      if (!own || (!frame.target && !nativeReads.has(command))) throw nativeTargetUnavailable(`target_not_owned(${command})`);
      args[at + 1] = frame.target ? (nativePanes.has(command) ? nativePaneTarget(frame.target) : nativeSessionTarget(frame.target)) : `=${frame.session}`;
    }
    start = end + 1;
  }
  if (effect || (targetedRead && frame.target)) {
    if (frame.target) { verifyNativeTarget(frame); if (inputCmd) frame.inputPending = true; }
    else if (!args.includes("new-session") && !(args.length === 3 && args[0] === "set-option" && args[1] === "-gu" && args[2] === "update-environment")) throw nativeTargetUnavailable(`effect_before_creation(${args[0]})`);
  }
  return args;
}

const NATIVE_REFUSED = "__AITERM_NATIVE_GENERATION_REFUSED__";
export const NATIVE_PANE_FORMAT = "#{session_id}\t#{session_name}\t#{pid}\t#{pane_id}\t#{pane_pid}\t#{pane_dead}";
const NATIVE_UNEVALUATED_TRIES = 4, NATIVE_UNEVALUATED_PAUSE_MS = 50;
const pauseForStall = () => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, NATIVE_UNEVALUATED_PAUSE_MS); };
// tmux 3.7+ also expands option names and `new-session -s` as formats, so a stalled server loses either one.
const lostOptionName = (stderr: string) => stderr.trim() === "ambiguous option:";
/**
 * Why the receiving server took the refusal branch, read back from the pane. if-shell -t accepts a missing pane and
 * expands the condition empty; tmux 3.7+ also blanks a format that runs past 100 ms (a stalled server). null: every field
 * still matches (or the read itself was blanked), so tmux did not evaluate the condition and the effect did not run.
 */
export function classifyNativeRefusal(target: NativeSessionReceipt, read: { code: number; stdout: string; stderr: string },
  allowExitedPane = false, creation?: string): string | null {
  if (read.code !== 0) return `native_pane_gone(${tmuxFailure(read)})`;
  const fields = read.stdout.replace(/\r?\n$/, "").split(/\t/);
  if (fields.length !== (creation === undefined ? 6 : 7) || fields.slice(0, 4).some(field => !field)) return null;
  const [native, session, server, pane, panePid, dead] = fields;
  if (dead !== "0" && dead !== "1") return null;
  if (dead === "1" && !allowExitedPane) return "native_pane_exited";
  // macOS tmux clears pane_pid after exit; a live pane's blank pid is an unfinished expansion.
  if (!panePid && dead === "0") return null;
  const expected: [string, string, string][] = [["session_id", native, target.native_id], ["session_name", session, target.session_id],
    ["pid", server, String(target.server_pid)], ["pane_id", pane, target.pane_id]];
  if (panePid) expected.push(["pane_pid", panePid, String(target.pane_pid)]);
  const changed = expected.find(([, actual, wanted]) => actual !== wanted);
  if (changed) return `native_identity_changed(${changed[0]})`;
  if (creation !== undefined && fields[6] === "0") return "native_creation_marker_changed";
  return null;
}
/** Check on the receiving server too: a new server may recycle session and pane IDs. */
function nativeConditionalArgs(args: string[]): string[] {
  const target = nativeTargets.getStore()?.target;
  if (!target || nativeReads.has(args[0]) || args[0] === "delete-buffer") return args;
  const frame = nativeTargets.getStore()!;
  const nativeCondition = nativeSessionCondition(target, frame.allowExitedPane);
  const condition = frame.creationCondition ? `#{&&:${nativeCondition},${frame.creationCondition}}` : nativeCondition;
  const quote = (value: string) => isWin
    ? `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`
    : `'${value.replace(/'/g, "'\\''")}'`;
  const command = args.map(quote).join(" ");
  return ["if-shell", "-F", "-t", nativePaneTarget(target), condition, command, `display-message -p ${NATIVE_REFUSED}`];
}

// Windows ネイティブには tmux が無いため、tmux CLI 互換の native psmux を叩く
// （POSIX = Linux/WSL2/macOS は従来どおり tmux を直接叩く。WSL 橋は e3f5fc8 で全廃）。
export const isWin = process.platform === "win32";

// .log/.offset/.lastcmd を置くディレクトリ（Node が直接読み書きする）。
// POSIX は従来どおり。Windows は TMPDIR→TEMP→os.tmpdir() の順で Windows 側の一時領域に置く。
// Selected read-only at import (no folder is made); ensureSockDir() verifies it before every creation.
export let SOCKDIR = selectSockDir();
// tmux -S に渡すソケットパス（POSIX はログと同じツリーに置く）。
// Windows は native psmux を使い、-S でなく -L server namespace で隔離する
// （psmux の -S は黙って既定 namespace へ落ちるため使わない・実測 2026-08-16）。
// SOCKDIR から短い安定名を導出し、TMPDIR ごとの隔離（テスト）と再起動跨ぎ再接続を両立する。
export let SOCK = path.join(SOCKDIR, "claude.sock");
export function ensureSockDir(): void {
  SOCKDIR = ensureOwnerSockDir();
  SOCK = path.join(SOCKDIR, "claude.sock");
}
export const WIN_NS = `aiterm-${createHash("sha1").update(SOCKDIR).digest("hex").slice(0, 12)}`;

// Windows で最初の呼び出し前に一度だけ native psmux の可用性を確かめ、失敗は原因別に投げる。
// psmux は tmux CLI 互換の Windows ネイティブ実装（ConPTY・WSL 不要）。AITERM_PSMUX で
// バイナリを明示上書きできる（POSIX の AITERM_TMUX に対応）。
// PATHを固定したMCP登録（Cursor等）から起動されてもWinGetの導入先を見つけられるよう、利用者用と
// PC全体用（winget --scope machine）のLinksを先に見る。どちらも無ければPATHの psmux。
export function psmuxBin(env: NodeJS.ProcessEnv = process.env, exists: (file: string) => boolean = fs.existsSync): string {
  if (env.AITERM_PSMUX) return env.AITERM_PSMUX;
  const links = [
    env.LOCALAPPDATA && path.win32.join(env.LOCALAPPDATA, "Microsoft", "WinGet", "Links", "psmux.exe"),
    path.win32.join(env.ProgramFiles ?? "C:\\Program Files", "WinGet", "Links", "psmux.exe"),
  ].filter((file): file is string => !!file);
  return links.find(file => exists(file)) ?? helperExecutable("psmux.exe", env, process.platform, exists);
}
export function psmuxVersionSupported(output: string): boolean {
  const match = /^psmux (\d+)\.(\d+)\.(\d+)(?:\s|$)/mu.exec(output);
  if (!match) return false;
  const [major, minor, patch] = match.slice(1).map(Number);
  return major > 3 || (major === 3 && (minor > 3 || (minor === 3 && patch >= 8)));
}
let winPsmuxOk = false;
let winPsmuxVersion: string | null = null;
export const PTY_DIAGNOSTIC_TIMEOUT_MS = 5000;
export type PtyDiagnosticFailure = "dependency_unavailable" | "permission_denied" | "timeout" | "output_limit" | "signal" | "native_failure";
export class PtyDiagnosticError extends Error {
  constructor(readonly reasonCode: PtyDiagnosticFailure) { super("PTY diagnostic unavailable"); }
}
function diagnosticSpawnOptions(deadline?: number) {
  if (deadline === undefined) return {};
  const remaining = Math.ceil(deadline - performance.now());
  if (remaining <= 0) throw new PtyDiagnosticError("timeout");
  return { timeout: remaining, killSignal: "SIGKILL" as const, maxBuffer: 1024 * 1024 };
}
function diagnosticSpawnFailure(result: SpawnSyncReturns<string>, deadline?: number, dependency = false): void {
  if (deadline === undefined) return;
  const code = (result.error as NodeJS.ErrnoException | undefined)?.code;
  const reason = code === "ETIMEDOUT" ? "timeout" : code === "ENOBUFS" ? "output_limit"
    : code === "EACCES" || code === "EPERM" ? "permission_denied" : code === "ENOENT" ? "dependency_unavailable"
    : result.error ? "native_failure" : result.signal ? "signal" : dependency && result.status !== 0 ? "dependency_unavailable" : null;
  if (reason) throw new PtyDiagnosticError(reason);
}
export function ensureWinPsmux(observe = true, deadline?: number): void {
  if (winPsmuxOk) return;
  const r = spawnSync(psmuxBin(), ["-V"], { encoding: "utf8", timeout: 10000, ...diagnosticSpawnOptions(deadline) });
  diagnosticSpawnFailure(r, deadline, true);
  if (r.error) {
    const code = (r.error as NodeJS.ErrnoException).code;
    if (code === "ENOENT")
      ptyDependencyError(
        "psmux was not found. psmux is required on native Windows (to install, for example: winget install marlocarlo.psmux). To use an existing psmux, set its path in AITERM_PSMUX.",
        observe,
      );
    ptyDependencyError(`Could not start psmux (${code ?? "unknown"}).`, observe);
  }
  if (r.status !== 0)
    ptyDependencyError("psmux -V failed. Check that `psmux -V` succeeds.", observe);
  if (!psmuxVersionSupported(r.stdout ?? "")) {
    if (deadline !== undefined) throw new PtyDiagnosticError("dependency_unavailable");
    ptyDependencyError("psmux 3.3.8 or later is required. Update it with winget upgrade --id marlocarlo.psmux --source winget.", observe);
  }
  winPsmuxVersion = /^psmux (\d+\.\d+\.\d+)(?:\s|$)/mu.exec(r.stdout ?? "")?.[1] ?? null;
  winPsmuxOk = true;
}

// ---- psmux 3.3.8: 画面の無いlogonで立てた本体の控えが、画面のある側から消される（psmux #650）----
// sshで入った側やserviceの下（Terminal Servicesのsession 0）で立てたpsmuxの本体を、同じ利用者の、画面のある側の
// 普段の権限のprocessは開けない（OpenProcessがERROR_ACCESS_DENIED）。psmux 3.3.8は「開けない＝本体は終わっている」と
// 読み、画面のある側でpsmuxが1回呼ばれるたびに（`psmux -V`でも）、その端末の控え（~/.psmux の port・key・pid・sid）を消す。
// 本体が5秒以内に書き戻すまで端末は一覧から消え、その間にこちら側でpsmuxを呼ぶと、控えの無い本体として止められる
// （実被弾 2026-10-11 fox: sshの側で立てたGrokの席が、4回中2回、文を送った20秒ほど後に消えた）。
// 直しはpsmuxのmasterに入っているが、公開された版は3.3.8が最後。それまでの間、立てた本体へ
// 「同じ利用者が名前を問う権利（PROCESS_QUERY_LIMITED_INFORMATION）」だけを足す。画面のある側が本体を開けるようになり、控えは消されない。
const PSMUX_DESKTOP_ACCESS_VERSION = "3.3.8";
const PSMUX_SERVER_PID_WAIT_MS = 5500;
const PSMUX_REGISTRY_SETTLE_MS = 6000;
const PSMUX_DESKTOP_ACCESS_POLL_MS = 250;
let psmuxOnDesktop = false;

/** 手当てが要る見込みか。processを起こさずに決める。 */
export function psmuxDesktopAccessWanted(version: string | null, env: NodeJS.ProcessEnv = process.env): boolean {
  if (version !== PSMUX_DESKTOP_ACCESS_VERSION) return false;
  // SESSIONNAME（Console・RDP-Tcp#N）は画面のあるlogonの印。ある時は画面のある側で、手当ては要らない。
  // 無いのは、ssh・serviceの下か、画面のある側のタスク。どちらかは、手当てのscriptがsessionの番号で見分ける。
  return !env.SESSIONNAME;
}

/** 本体へ権利を足すPowerShellのscript。出力は1行: `ok`（足した）・`desktop`（画面のある側なので何もしない）・それ以外（失敗の理由）。 */
export function psmuxServerAccessScript(serverPid: number): string {
  return `$ErrorActionPreference = 'Stop'
if ([Diagnostics.Process]::GetCurrentProcess().SessionId -ne 0) { 'desktop'; exit 0 }
Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices;
public static class AitermPsmuxAccess {
  [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr p);
  [DllImport("advapi32.dll")] static extern uint GetSecurityInfo(IntPtr handle, int objectType, uint info, IntPtr owner, IntPtr group, out IntPtr dacl, IntPtr sacl, out IntPtr sd);
  [DllImport("advapi32.dll", CharSet=CharSet.Unicode)] static extern uint SetEntriesInAclW(uint count, ref EXPLICIT_ACCESS entries, IntPtr oldAcl, out IntPtr newAcl);
  [DllImport("advapi32.dll")] static extern uint SetSecurityInfo(IntPtr handle, int objectType, uint info, IntPtr owner, IntPtr group, IntPtr dacl, IntPtr sacl);
  [DllImport("advapi32.dll", SetLastError=true, CharSet=CharSet.Unicode)] static extern bool ConvertStringSidToSidW(string sid, out IntPtr psid);
  [StructLayout(LayoutKind.Sequential)] struct TRUSTEE { public IntPtr pMultipleTrustee; public int MultipleTrusteeOperation; public int TrusteeForm; public int TrusteeType; public IntPtr ptstrName; }
  [StructLayout(LayoutKind.Sequential)] struct EXPLICIT_ACCESS { public uint grfAccessPermissions; public int grfAccessMode; public uint grfInheritance; public TRUSTEE Trustee; }
  public static string Grant(uint pid, string sid, uint mask) {
    IntPtr h = OpenProcess(0x00060000, false, pid); // READ_CONTROL | WRITE_DAC
    if (h == IntPtr.Zero) return "OpenProcess " + Marshal.GetLastWin32Error();
    try {
      IntPtr dacl, sd, psid, newAcl;
      uint r = GetSecurityInfo(h, 6, 4, IntPtr.Zero, IntPtr.Zero, out dacl, IntPtr.Zero, out sd); // SE_KERNEL_OBJECT, DACL_SECURITY_INFORMATION
      if (r != 0) return "GetSecurityInfo " + r;
      if (!ConvertStringSidToSidW(sid, out psid)) return "ConvertStringSidToSid " + Marshal.GetLastWin32Error();
      EXPLICIT_ACCESS ea = new EXPLICIT_ACCESS();
      ea.grfAccessPermissions = mask; ea.grfAccessMode = 1; ea.grfInheritance = 0; // GRANT_ACCESS
      ea.Trustee.TrusteeForm = 0; ea.Trustee.TrusteeType = 1; ea.Trustee.ptstrName = psid; // TRUSTEE_IS_SID, TRUSTEE_IS_USER
      r = SetEntriesInAclW(1, ref ea, dacl, out newAcl);
      if (r != 0) return "SetEntriesInAcl " + r;
      r = SetSecurityInfo(h, 6, 4, IntPtr.Zero, IntPtr.Zero, newAcl, IntPtr.Zero);
      LocalFree(newAcl); LocalFree(psid); LocalFree(sd);
      return r == 0 ? "ok" : "SetSecurityInfo " + r;
    } finally { CloseHandle(h); }
  }
}
"@
[AitermPsmuxAccess]::Grant(${serverPid}, [Security.Principal.WindowsIdentity]::GetCurrent().User.Value, 0x1000)
`;
}

function runPsmuxServerAccessScript(serverPid: number): string {
  const powershell = path.win32.join(process.env.SystemRoot ?? process.env.windir ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const encoded = Buffer.from(psmuxServerAccessScript(serverPid), "utf16le").toString("base64");
  const r = spawnSync(powershell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded],
    { encoding: "utf8", windowsHide: true, timeout: 15000 });
  if (r.error) return `powershell ${(r.error as NodeJS.ErrnoException).code ?? "error"}`;
  return (r.stdout ?? "").trim().split(/\r?\n/).pop() || `powershell exit ${r.status}`;
}

export type PsmuxDesktopAccess = "skipped" | "desktop" | "granted" | "failed";

/**
 * 立てたばかりの端末の本体を、画面のある側から問えるようにする（上の説明）。端末を作った直後に1回呼ぶ。
 * 失敗しても端末は使えるので、投げない。足せなかった時は、理由を1行だけstderrへ書く。
 */
export function openPsmuxServerToDesktop(
  session: string,
  o: {
    wanted?: boolean;
    tmux?: (...args: string[]) => { code: number; stdout: string };
    grant?: (serverPid: number) => string;
    pause?: (ms: number) => void;
  } = {},
): PsmuxDesktopAccess {
  if (o.wanted === undefined) {
    if (!isWin || psmuxOnDesktop) return "skipped";
    ensureWinPsmux(false);
  }
  if (!(o.wanted ?? psmuxDesktopAccessWanted(winPsmuxVersion))) return "skipped";
  // 問うだけの命令なので、窓を隠して起こす。consoleを持たないprocessから呼ばれた時に、この手当てで窓を増やさない。
  const tmux = o.tmux ?? ((...args: string[]) => {
    const r = spawnSync(psmuxBin(), ["-L", WIN_NS, ...args], { encoding: "utf8", windowsHide: true, env: tmuxSpawnEnv(), timeout: 10000 });
    return { code: r.status ?? 1, stdout: r.stdout ?? "" };
  });
  const pause = o.pause ?? ((ms: number) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); });
  // 立てた直後に控えを消されていると、本体のpidを問えない。本体が控えを書き戻す（5秒以内）まで待つ。
  // 立てて10秒以内の本体は、控えが無くても止められない。待ちは、足しても10秒より短くしてある。
  let serverPid = 0;
  for (let waited = 0; ; waited += PSMUX_DESKTOP_ACCESS_POLL_MS) {
    const r = tmux("display-message", "-p", "-t", session, "#{pid}");
    serverPid = r.code === 0 && /^\d+$/.test(r.stdout.trim()) ? Number(r.stdout.trim()) : 0;
    if (serverPid > 0 || waited >= PSMUX_SERVER_PID_WAIT_MS) break;
    pause(PSMUX_DESKTOP_ACCESS_POLL_MS);
  }
  const result = serverPid > 0 ? (o.grant ?? runPsmuxServerAccessScript)(serverPid) : "Cannot query the pid of the psmux process";
  if (result === "desktop") {
    // 画面のある側のprocessは、何度立てても同じ答えになる。以後は問わない。
    if (o.wanted === undefined) psmuxOnDesktop = true;
    return "desktop";
  }
  if (result !== "ok") {
    process.stderr.write(`aiterm: PSMUX_SERVER_ACCESS_NOT_GRANTED session=${session} ${result.slice(0, 200)}\n`);
    return "failed";
  }
  // 足す前に消された控えが戻るのを待ってから、端末を使い始める。
  for (let waited = 0; waited < PSMUX_REGISTRY_SETTLE_MS; waited += PSMUX_DESKTOP_ACCESS_POLL_MS) {
    const listed = tmux("list-sessions", "-F", "#{session_name}");
    if (listed.code === 0 && listed.stdout.split(/\r?\n/).includes(session)) break;
    pause(PSMUX_DESKTOP_ACCESS_POLL_MS);
  }
  return "granted";
}

// tmux が見つからないときの説明。macOS は tmux を同梱せず、Homebrew の bin は GUI 起動時の PATH に
// 入らないため、原因と対処（導入・自動探索・AITERM_TMUX 上書き）を正直に提示する。
function tmuxMissingMessage(): string {
  const head = "tmux was not found (it is not on PATH). aiterm requires tmux at runtime. ";
  const hint =
    process.platform === "darwin"
      ? "On macOS, install it with `brew install tmux`. When launched from a GUI, Homebrew's bin " +
        "(Apple Silicon: /opt/homebrew/bin, Intel: /usr/local/bin) may not be on PATH " +
        "(aiterm searches for it automatically in that case). "
      : "(For example, on Debian/Ubuntu: `sudo apt install tmux`.) ";
  const override = "To use a tmux located elsewhere, set AITERM_TMUX=/path/to/tmux.";
  return `${head}${hint}${override}`;
}

/** A spawn that failed for lack of resources or by a signal says nothing about tmux being installed. */
export function tmuxStartTransient(result: { error?: Error; signal?: NodeJS.Signals | null }): boolean {
  const code = (result.error as NodeJS.ErrnoException | undefined)?.code;
  return result.signal != null || ["ENOMEM", "EAGAIN", "EMFILE", "ENFILE"].includes(code ?? "");
}

// POSIX(Linux/WSL2/macOS) 用の tmux バイナリ解決。Windows の ensureWinBridge() に対応する事前確認。
// 解決順: AITERM_TMUX（明示指定）→ PATH 上の tmux → Homebrew 既定パス。一度だけ実行しキャッシュする。
// 見つからなければ tmuxMissingMessage で投げる（黙ってフォールバックせず、原因が見えるようにする）。
let tmuxBin: string | null = null;
// Capability probes, once per resolved binary (cleared with tmuxBin).
const noSanitizeByBin = new Map<string, boolean>();
const environmentFlagsByBin = new Map<string, boolean>();
export function resolveTmux(observe = true, deadline?: number): string {
  if (tmuxBin) return tmuxBin;
  const override = process.env.AITERM_TMUX;
  if (override) {
    const r = spawnSync(override, ["-V"], { encoding: "utf8", timeout: 5000, ...diagnosticSpawnOptions(deadline) });
    diagnosticSpawnFailure(r, deadline, true);
    if (!r.error && r.status === 0) return (tmuxBin = override);
    if (tmuxStartTransient(r)) throw new AitermError(`PTY_START_FAILED: tmux could not be started now (${(r.error as NodeJS.ErrnoException | undefined)?.code ?? r.signal}). Retry later.`, 2);
    ptyDependencyError(
      `Cannot start the tmux specified by AITERM_TMUX: ${override} (\`${override} -V\` does not succeed)`,
      observe,
    );
  }
  // CLI/開発時は PATH 上の tmux をそのまま使う（最優先）。
  const onPath = spawnSync("tmux", ["-V"], { encoding: "utf8", timeout: 5000, ...diagnosticSpawnOptions(deadline) });
  if (onPath.signal || ["ETIMEDOUT", "ENOBUFS"].includes((onPath.error as NodeJS.ErrnoException | undefined)?.code ?? ""))
    diagnosticSpawnFailure(onPath, deadline);
  if (!onPath.error && onPath.status === 0) return (tmuxBin = "tmux");
  // Out of memory or processes, or killed: tmux exists but could not run now. That is not a missing dependency.
  if (tmuxStartTransient(onPath)) throw new AitermError(`PTY_START_FAILED: tmux could not be started now (${(onPath.error as NodeJS.ErrnoException | undefined)?.code ?? onPath.signal}). Retry later.`, 2);
  // GUI 起動などで PATH に Homebrew の bin が無い場合、既定の場所を探す。
  // 使う場合は黙らず stderr へ告知する（stdout は JSON-RPC 専用＝index.ts の制約）。
  for (const cand of ["/opt/homebrew/bin/tmux", "/usr/local/bin/tmux"]) {
    try {
      fs.accessSync(cand, fs.constants.X_OK);
      if (deadline === undefined) console.error(`aiterm: tmux is not on PATH, so using ${cand}`);
      return (tmuxBin = cand);
    } catch {
      /* 次の候補へ */
    }
  }
  diagnosticSpawnFailure(onPath, deadline, true);
  ptyDependencyError(tmuxMissingMessage(), observe);
}

// tmux は locale が C/POSIX/未設定だと UTF-8 を扱えない: server は send-keys/paste のマルチバイト
// 入力を破壊し（文字消失・周辺バイトの並べ替えを実測）、client は format 出力のタブ等を "_" へ
// サニタイズする。GUI 起動の MCP client は LANG を持たないことが多く、その環境で立った tmux server は
// 以後すべての入力を壊すため、UTF-8 locale が確定しない場合だけ LC_CTYPE を明示注入する。
// 利用者が C/POSIX 以外を明示設定している場合はその選択を尊重して触らない。
export function tmuxSpawnEnv(): NodeJS.ProcessEnv | undefined {
  const effective = process.env.LC_ALL || process.env.LC_CTYPE || process.env.LANG || "";
  // 素の "C"/"POSIX" だけを壊れた既定とみなす。"C.UTF-8" を含む charset 付きの明示設定は尊重する。
  if (effective && !/^(C|POSIX)$/i.test(effective)) return undefined;
  const env: NodeJS.ProcessEnv = { ...process.env, LC_CTYPE: process.platform === "darwin" ? "UTF-8" : "C.UTF-8" };
  // LC_ALL は LC_CTYPE より優先されるため、C/POSIX の LC_ALL が残ると注入が無効になる
  delete env.LC_ALL;
  return env;
}

export function tmuxCommandWithInput(
  observe: boolean,
  input: string | undefined,
  ...args: string[]
): { code: number; stdout: string; stderr: string } {
  return runTmux(observe, input, args);
}

// session は、新しい session を作る呼び出しの時だけ渡す client の環境（POSIX のみ）。server を起こし得るのは
// この呼び出しだけなので、空 config の指定と macOS の gui domain での起動もここに限る。
function runTmux(
  observe: boolean,
  input: string | undefined,
  args: string[],
  session?: NodeJS.ProcessEnv,
  deadline?: number,
): { code: number; stdout: string; stderr: string } {
  // Authorize the logical/native session before routing it to its pinned pane.
  args = nativeSessionArgs(guardTmuxExecution(args));
  if (!isWin) args = exactTmuxTargets(args);
  // Setting (not appending) one option is idempotent, so a lost option name can be issued again.
  const optionSet = (args[0] === "set-option" || args[0] === "set-window-option") && !args.includes(";") && !args.includes("-a");
  args = nativeConditionalArgs(args);
  // maxBuffer は既定 1MiB。capture-pane（大きなスクロールバック）や多セッションの list-sessions で
  // 頭打ちになり stdout が切れる/空になる。Python の subprocess.run は無制限だったので 64MiB へ広げる。
  // Windows は tmux CLI 互換の native psmux を -L namespace 隔離で叩く（WSL 非依存）。
  const spawnOpts = () => ({ encoding: "utf8" as const, maxBuffer: 64 * 1024 * 1024, input, env: session ?? tmuxSpawnEnv(), ...diagnosticSpawnOptions(deadline) });
  const spawnOnce = () => {
    let r;
    if (isWin) {
      ensureWinPsmux(observe, deadline);
      r = spawnSync(psmuxBin(), ["-L", WIN_NS, ...args], spawnOpts());
    } else {
      // resolveTmux() は tmux を解決できなければ明確な AitermError を投げる（POSIX 版の事前確認）。
      const bin = resolveTmux(observe, deadline);
      if (session) ensureSockDir(); // a new-session starts the server on this socket
      // -u forces UTF-8 mode even under LC_ALL=C (tmux 3.8 otherwise replaces tabs with "_" in format output).
      // -f は tmux 本体の引数で、server を起こす時にだけ読まれる（new-session の -f は別物で、config を指さない）。
      const argv = session ? ["-u", "-f", TMUX_EMPTY_CONFIG, "-S", SOCK, ...args] : ["-u", "-S", SOCK, ...args];
      r = (session && macGuiServerWanted(bin) && startTmuxInMacGui(bin, argv, session))
        || spawnSync(bin, argv, spawnOpts());
    }
    diagnosticSpawnFailure(r, deadline);
    return r;
  };
  const frame = nativeTargets.getStore();
  // A frame-less send (no receipt) still records that an input command is about to run.
  if (!frame?.target && hasInputCommand(args)) markNativeInputIssued();
  else if (hasInputCommand(args)) noteWatchedInput();
  for (let attempt = 1, lost = 1; ; attempt++) {
    const r = spawnOnce();
    if (optionSet && r.status !== 0 && lostOptionName(String(r.stderr ?? "")) && lost < NATIVE_UNEVALUATED_TRIES) {
      lost++;
      pauseForStall();
      continue;
    }
    const refused = !!frame?.target && args[0] === "if-shell" && (r.stdout ?? "").trim() === NATIVE_REFUSED;
    if (frame?.inputPending) { frame.inputPending = false; if (!refused && !unsubmittedInput) frame.issuance.issued = true; }
    if (!refused) return finishTmux(r, args, observe);
    if (!frame?.target) throw new Error("unreachable: a refusal needs a native frame");
    // The refusal branch ran, so the effect did not: issuing the same conditional command again is not a second effect.
    const target = frame.target;
    // display-message -t, like if-shell -t, answers a missing pane with blank fields and rc=0; has-session fails instead.
    // Never has-session on psmux: 3.3.8 deletes a live server's .port after a connect timeout. Unread is unevaluated.
    const presence = hasPsmuxRegistry() ? nativeSessionPresence(target.session_id) : undefined;
    const present = presence === undefined ? nativeTargets.exit(() => runTmux(false, undefined, ["has-session", "-t", nativeSessionTarget(target)]))
      : { code: presence === false ? 1 : 0, stdout: "", stderr: presence === false ? "can't find session" : "" };
    const read = present.code !== 0 || presence === null ? present : nativeTargets.exit(() => runTmux(false, undefined, ["display-message", "-p", "-t",
      nativePaneTarget(target), NATIVE_PANE_FORMAT + (frame.creationCondition ? `\t${frame.creationCondition}` : "")]));
    const reason = classifyNativeRefusal(target, read, frame.allowExitedPane, frame.creationCondition);
    if (reason === null && attempt < NATIVE_UNEVALUATED_TRIES) {
      pauseForStall();
      continue;
    }
    if (frame.allowRefusal) return finishTmux(r, args, observe);
    throw reason === null ? new NativeIdentityError("AGENT_RESUME_UNCONFIRMED: tmux did not evaluate the native terminal match condition (server-side format timed out). "
      + "The terminal's identity matches on read. No operation was performed. native_reason=native_condition_unevaluated", "identity_unknown")
      : nativeTargetUnavailable(reason);
  }
}

// Commands whose -t does not name a target, or that never take one.
const UNTARGETED_COMMANDS = new Set(["new-session", "list-sessions", "list-commands", "load-buffer", "delete-buffer", "save-buffer"]);

/** POSIX tmux matches a bare session name by prefix ("t1" reaches "t10"): pin each command's -t to `=name:`. ids, window and
 * pane forms stay as they are. psmux already looks a name up exactly and does nothing for a trailing colon. */
export function exactTmuxTargets(args: string[]): string[] {
  const out = [...args];
  for (let start = 0; start < out.length; start++) {
    let end = out.indexOf(";", start);
    if (end < 0) end = out.length;
    if (!UNTARGETED_COMMANDS.has(out[start])) {
      // Only the first -t before "--": later arguments are payload (keys, text, shell commands).
      for (let i = start + 1; i + 1 < end && out[i] !== "--"; i++) {
        if (out[i] !== "-t") continue;
        const name = /^=?([A-Za-z0-9_-]{1,64})$/.exec(out[i + 1]);
        if (name) out[i + 1] = `=${name[1]}:`;
        break;
      }
    }
    start = end;
  }
  return out;
}

/** A read-only tmux command (display-message and the like) that does not block the event loop. Same routing, guards and failures as tmux(). */
export async function tmuxReadAsync(...input: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const targeted = nativeSessionArgs(guardTmuxExecution(input));
  const args = nativeConditionalArgs(isWin ? targeted : exactTmuxTargets(targeted));
  let bin: string, argv: string[];
  if (isWin) { ensureWinPsmux(true); bin = psmuxBin(); argv = ["-L", WIN_NS, ...args]; }
  else { bin = resolveTmux(true); argv = ["-u", "-S", SOCK, ...args]; }
  const r = await spawnCollect(bin, argv, { env: tmuxSpawnEnv(), timeout: 60_000, maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  return finishTmux(r, args, true);
}

const listPanesShared = freshShared(() => tmuxReadAsync("list-panes", "-a", "-F", "#{session_name}\t#{window_active}\t#{pane_active}\t#{pane_pid}\t#{pane_dead}"));
/**
 * `display-message -p -t =<name>: "#{pane_pid}\t#{pane_dead}"` without blocking the event loop.
 * Outside a native target frame on POSIX, the checks arriving together share one `list-panes -a` read (the session's active window and pane).
 * A native target frame routes the session to its pinned pane, and psmux is not measured for `list-panes -a`: both keep the per-session read.
 */
export async function sessionPaneAsync(name: string): Promise<{ code: number; stdout: string; stderr: string }> {
  return sessionPaneReader()(name);
}

/** sessionPaneAsync for one pass over many seats: one `list-panes -a` read, made at the first seat asked, answers them all. */
export function sessionPaneReader(): (name: string) => Promise<{ code: number; stdout: string; stderr: string }> {
  let read: ReturnType<typeof listPanesShared> | undefined;
  return async name => {
    if (isWin || nativeTargets.getStore()) return tmuxReadAsync("display-message", "-p", "-t", `=${name}:`, "#{pane_pid}\t#{pane_dead}");
    guardTmuxExecution(["list-panes", "-a"]);
    return paneOf(await (read ??= listPanesShared()), name);
  };
}

function paneOf(all: { code: number; stdout: string; stderr: string }, name: string): { code: number; stdout: string; stderr: string } {
  if (all.code !== 0) return all;
  const row = all.stdout.split("\n").map(line => line.split("\t")).find(fields => fields[0] === name && fields[1] === "1" && fields[2] === "1");
  return row ? { code: 0, stdout: `${row[3]}\t${row[4]}\n`, stderr: "" } : { code: 1, stdout: "", stderr: `can't find session: ${name}` };
}

function finishTmux(r: SpawnSyncReturns<string>, args: string[], observe: boolean): { code: number; stdout: string; stderr: string } {
  // ENOBUFS（出力が 64MiB 超）を「code=1 の失敗」へ握り潰すと部分/空 stdout を正常扱いしてしまう。区別して投げる。
  // EXPECTED-FAILURE: 外部システム境界（tmux 出力過大）
  if (r.error && (r.error as NodeJS.ErrnoException).code === "ENOBUFS") {
    throw new AitermError(`tmux output exceeded 64MiB (${args[0]}). Narrow the range and read again.`, 2);
  }
  // 解決済み tmux が実行時に消えた（アンインストール等）場合の ENOENT を、空 stderr の code=1 へ握り潰さない。
  // 通常は resolveTmux() が事前に弾くため発火しないが、mid-run 消滅に対する正直な防御。
  if (!isWin && r.error && (r.error as NodeJS.ErrnoException).code === "ENOENT") {
    tmuxBin = null; // 次回 resolveTmux で再解決を許す
    noSanitizeByBin.clear();
    environmentFlagsByBin.clear();
    ptyDependencyError(tmuxMissingMessage(), observe);
  }
  const native = nativeTargets.getStore();
  if (native?.target && r.status !== 0) verifyNativeTarget(native);
  return { code: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

/** One read-only probe; resolution and listing consume the same subprocess budget. */
export function readOnlyTmuxList(): { code: number; stdout: string; stderr: string } {
  return runTmux(false, undefined, ["list-sessions", "-F", "#{session_name}"], undefined,
    performance.now() + PTY_DIAGNOSTIC_TIMEOUT_MS);
}

// macOS の login keychain は GUI（Aqua）の security session からしか読めない。SSH 等から立てた
// tmux server の pane では Claude Code・Cursor CLI がログイン済みでも未ログイン扱いになる。
// server が無く、自分が Aqua の外にいて、同じ利用者が画面にログインしている時だけ、最初の
// new-session を gui/<uid> の launchd domain で実行し、server ごと Aqua 側へ立てる。以後の
// session は既存 server から fork されるので同じ security session を継ぐ。AITERM_MACOS_GUI_SERVER=0 で無効。
let outsideAqua: boolean | undefined;
function macOutsideAqua(): boolean {
  if (process.platform !== "darwin" || process.env.AITERM_MACOS_GUI_SERVER === "0") return false;
  if (outsideAqua === undefined) {
    const manager = spawnSync("launchctl", ["managername"], { encoding: "utf8", timeout: 5000 });
    outsideAqua = !manager.error && manager.status === 0 && manager.stdout.trim() !== "Aqua";
  }
  return outsideAqua;
}

function macGuiServerWanted(bin: string): boolean {
  if (!macOutsideAqua()) return false;
  const running = spawnSync(bin, ["-u", "-S", SOCK, "list-sessions", "-F", "#{session_name}"], { encoding: "utf8", timeout: 5000 });
  return running.status !== 0;
}

function xmlText(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// launchd の一回限りの job。tmux client の終了コードと出力を dir へ残す。tmux server は
// daemon 化して job の process group を離れるが、念のため AbandonProcessGroup で job 終了時の kill を止める。
export function macGuiTmuxPlist(label: string, dir: string, argv: string[], env: NodeJS.ProcessEnv, cwd: string): string {
  const script = 'd=$1; shift; "$@" >"$d/out" 2>"$d/err"; echo $? >"$d/status.tmp" && mv "$d/status.tmp" "$d/status"';
  const program = ["/bin/sh", "-c", script, "aiterm-gui-tmux", dir, ...argv];
  const envEntries = Object.entries(env).filter((entry): entry is [string, string] => typeof entry[1] === "string");
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0"><dict>',
    `<key>Label</key><string>${xmlText(label)}</string>`,
    `<key>ProgramArguments</key><array>${program.map(v => `<string>${xmlText(v)}</string>`).join("")}</array>`,
    `<key>EnvironmentVariables</key><dict>${envEntries.map(([k, v]) => `<key>${xmlText(k)}</key><string>${xmlText(v)}</string>`).join("")}</dict>`,
    // 直接起動と同じく、呼んだ側の作業フォルダを最初の pane の開始位置にする。
    `<key>WorkingDirectory</key><string>${xmlText(cwd)}</string>`,
    "<key>RunAtLoad</key><true/>",
    // launchd's default limits run the job (and the tmux server it starts, with every seat under it) at background priority; a stalled server
    // overruns tmux's 100 ms format budget and blanks identity checks (macbook 2026-11-14).
    "<key>ProcessType</key><string>Interactive</string>",
    "<key>AbandonProcessGroup</key><true/>",
    "</dict></plist>",
    "",
  ].join("\n");
}

function startTmuxInMacGui(bin: string, argv: string[], env: NodeJS.ProcessEnv): SpawnSyncReturns<string> | null {
  return runInMacGui([bin, ...argv], env, process.cwd(), 30_000, "tmux startup via launchd did not finish within 30 seconds");
}

// 起動前の認証確認（`claude auth status`・`agent status` 等）も keychain を読むので、tmux server と同じく
// Aqua の外では gui domain で実行する。gui domain が無ければ null を返し、呼び出し側が直接実行する。
export async function runInMacGuiAsync(bin: string, args: string[], options: { env?: NodeJS.ProcessEnv; cwd?: string | URL; timeout?: number; input?: string | NodeJS.ArrayBufferView; until?: string }): Promise<SpawnSyncReturns<string> | null> {
  if (!macOutsideAqua()) return null;
  const timeout = options.timeout ?? 30_000;
  const input = options.input === undefined ? undefined : typeof options.input === "string" ? options.input : Buffer.from(options.input.buffer, options.input.byteOffset, options.input.byteLength);
  const job = startMacGuiJob([bin, ...args], options.env ?? process.env, String(options.cwd ?? process.cwd()), input, options.until);
  if (!job) return null;
  try {
    const deadline = Date.now() + timeout;
    while (!job.done() && Date.now() < deadline) await new Promise(wake => setTimeout(wake, 50));
    return job.finish(`${path.basename(bin)} ${args.join(" ")} via launchd did not finish within ${timeout}ms`);
  } finally { job.drop(); }
}

/** The tmux server start waits in place: nothing may come between it and the session it creates. */
function runInMacGui(argv: string[], env: NodeJS.ProcessEnv, cwd: string, timeoutMs: number, timeoutMessage: string): SpawnSyncReturns<string> | null {
  const job = startMacGuiJob(argv, env, cwd);
  if (!job) return null;
  try {
    const deadline = Date.now() + timeoutMs;
    const pause = new Int32Array(new SharedArrayBuffer(4));
    while (!job.done() && Date.now() < deadline) Atomics.wait(pause, 0, 0, 50);
    return job.finish(timeoutMessage);
  } finally { job.drop(); }
}

function startMacGuiJob(argv: string[], env: NodeJS.ProcessEnv, cwd: string, input?: string | Buffer, until?: string):
  { done(): boolean; finish(timeoutMessage: string): SpawnSyncReturns<string>; drop(): void } | null {
  const uid = process.getuid?.();
  if (uid === undefined) return null;
  let dir: string;
  try {
    ensureSockDir();
    dir = fs.mkdtempSync(path.join(SOCKDIR, "gui-"));
  } catch {
    return null;
  }
  const label = `dev.aiterm.gui-job.${process.pid}.${path.basename(dir)}`;
  const plist = path.join(dir, "job.plist");
  const drop = () => fs.rmSync(dir, { recursive: true, force: true });
  try {
    // launchdの仕事は標準入力を持たない。入力を渡す時はファイルに書き、同じ仕事の中でつなぐ。
    // untilを渡した時は、その文字列が出力に現れるまで標準入力を開けておく（閉じると応答前に終わるCLIがある）。
    if (input !== undefined) {
      const inputFile = path.join(dir, "in");
      fs.writeFileSync(inputFile, input, { mode: 0o600 });
      argv = until === undefined
        ? ["/bin/sh", "-c", 'f=$1; shift; exec "$@" <"$f"', "aiterm-gui-input", inputFile, ...argv]
        // CLIが応答前に終了した場合も入力の保持を終え、pipeline全体がCLIの終了コードを返す。
        : ["/bin/sh", "-c", 'f=$1; m=$2; o=$3; shift 3; { cat "$f"; while [ ! -e "$f.done" ] && ! grep -qF -- "$m" "$o" 2>/dev/null; do sleep 0.05; done; } | { "$@"; r=$?; touch "$f.done"; exit "$r"; }',
          "aiterm-gui-input", inputFile, until, path.join(dir, "out"), ...argv];
    }
    fs.writeFileSync(plist, macGuiTmuxPlist(label, dir, argv, env, cwd));
    const boot = spawnSync("launchctl", ["bootstrap", `gui/${uid}`, plist], { encoding: "utf8", timeout: 10000 });
    // 画面にログインしていない等で gui domain が無ければ、今までどおり直接実行する。
    if (boot.status !== 0) { drop(); return null; }
  } catch (error) { drop(); throw error; }
  const statusFile = path.join(dir, "status");
  const finish = (timeoutMessage: string): SpawnSyncReturns<string> => {
    spawnSync("launchctl", ["bootout", `gui/${uid}/${label}`], { encoding: "utf8", timeout: 10000 });
    if (!fs.existsSync(statusFile)) {
      const error = Object.assign(new Error(timeoutMessage), { code: "ETIMEDOUT" });
      return { pid: 0, output: [], stdout: "", stderr: timeoutMessage, status: null, signal: null, error };
    }
    const read = (name: string): string => { try { return fs.readFileSync(path.join(dir, name), "utf8"); } catch { return ""; } };
    const stdout = read("out");
    const stderr = read("err");
    return { pid: 0, output: [null, stdout, stderr], stdout, stderr, status: Number(read("status").trim()), signal: null };
  };
  return { done: () => fs.existsSync(statusFile), finish, drop };
}

export function tmuxCommand(observe: boolean, ...args: string[]): { code: number; stdout: string; stderr: string } {
  return tmuxCommandWithInput(observe, undefined, ...args);
}

export function sendPsmuxPayload(
  observe: boolean,
  sessionName: string,
  text: string,
  bracketedPaste: boolean,
): { code: number; stdout: string; stderr: string } {
  if (!isWin) return { code: 1, stdout: "", stderr: "psmux direct send is Windows-only" };
  ensureWinPsmux(observe);
  beforeExecutionEffect(sessionName);
  const frame = nativeTargets.getStore();
  if (frame && (!frame.target || frame.session !== sessionName)) throw nativeTargetUnavailable("send_target_differs");
  if (frame) verifyNativeTarget(frame);
  markNativeInputIssued();
  const target = frame?.target;
  const proof = target ? [target.native_id, target.session_id, target.server_pid, target.pane_id, target.pane_pid].join("\t") : null;
  const worker = fileURLToPath(new URL("./psmux-send-worker.js", import.meta.url));
  const body = bracketedPaste ? `\x1b[200~${text}\x1b[201~` : text;
  const result = spawnSync(process.execPath, [worker, `${WIN_NS}__${sessionName}`, ...(proof === null ? [] : [proof])], {
    encoding: "utf8",
    maxBuffer: 1024 * 1024,
    input: Buffer.from(body, "utf8"),
    env: tmuxSpawnEnv(),
    timeout: 120_000,
  });
  if (result.error) {
    return {
      code: 1,
      stdout: result.stdout ?? "",
      stderr: `${(result.error as NodeJS.ErrnoException).code ?? "worker error"}: ${result.error.message}`,
    };
  }
  return { code: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

// psmux の load-buffer は stdin (`-`) 非対応で path 位置引数だけを取る。
// Windows は owner-only の SOCKDIR 内へ一時ファイル経由で渡し、POSIX は stdin で渡す。
export function loadPtyBufferChunk(
  observe: boolean,
  bufferName: string,
  chunk: string,
): { code: number; stdout: string; stderr: string } {
  if (!isWin) return tmuxCommandWithInput(observe, chunk, "load-buffer", "-b", bufferName, "-");
  const chunkFile = path.join(SOCKDIR, `${bufferName}.chunk`);
  try {
    fs.writeFileSync(chunkFile, chunk, { encoding: "utf8" });
    return tmuxCommand(observe, "load-buffer", "-b", bufferName, chunkFile);
  } finally {
    try { fs.unlinkSync(chunkFile); } catch { /* noop */ }
  }
}

// -r: LF→CR 置換を無効化。psmux は -r 非対応（受理フラグは d/p/b/t のみ）のため Windows では付けない。
export function pasteBufferBaseArgs(): string[] {
  return isWin ? ["paste-buffer", "-d"] : ["paste-buffer", "-d", "-r"];
}

export function pasteBufferSupportsNoSanitizeFlag(): boolean {
  const bin = isWin ? psmuxBin() : resolveTmux();
  const known = noSanitizeByBin.get(bin);
  if (known !== undefined) return known;
  const listed = tmuxCommand(true, "list-commands");
  if (listed.code !== 0) {
    throw new AitermError(
      `Failed to check the tmux paste-buffer capability: ${listed.stderr.trim() || `code=${listed.code}`}`,
      2,
    );
  }
  // psmux の list-commands は行頭にインデントを持つため trim して突合する。
  const usage = listed.stdout.split("\n").find((line) => line.trim().startsWith("paste-buffer"));
  if (!usage) throw new AitermError("tmux list-commands does not include paste-buffer", 2);
  // tmux 3.4は制御文字を無変換でpasteし、-S自体が無い。3.7は既定でvis(3)変換し、
  // -Sが無変換を選ぶ。version文字比較で推測せず、実際のcommand usageにflagがあるかを見る。
  const supported = /\[-[^\]]*S[^\]]*\]/.test(usage);
  noSanitizeByBin.set(bin, supported);
  return supported;
}

// new-session -f 用の空 config（端末個人の設定ファイルを読まない）。Windows は NUL デバイス。
export const TMUX_EMPTY_CONFIG = isWin ? "NUL" : "/dev/null";

// A single POSIX command goes through the account's possibly non-login default-shell.
export function paneCommandArgs(shell: string): string[] {
  // A plain command name is exec'd so the pane's foreground is the requested shell: dash forks a lone -c command,
  // and pane_current_command would then read "sh" (macOS /bin/sh already execs it).
  return isWin ? [shell] : ["/bin/sh", "-c", /^[A-Za-z0-9_./+-]+$/u.test(shell) ? `exec ${shell}` : shell];
}

// tmux 3.2 で new-session -e と、update-environment のワイルドカードが入った。
function tmuxHasSessionEnvironmentFlags(version?: string): boolean {
  const bin = version === undefined ? resolveTmux() : null;
  const known = bin === null ? undefined : environmentFlagsByBin.get(bin);
  if (known !== undefined) return known;
  const observed = version ?? spawnSync(bin!, ["-V"], { encoding: "utf8", timeout: 5000 }).stdout;
  const match = /^tmux (\d+)\.(\d+)/.exec(observed ?? "");
  if (!match) throw new AitermError("Cannot determine tmux's environment variable support", 2);
  const supported = Number(match[1]) > 3 || (Number(match[1]) === 3 && Number(match[2]) >= 2);
  if (bin !== null) environmentFlagsByBin.set(bin, supported);
  return supported;
}

export function sessionEnvironmentLaunch(shell: string, environment: string[], version?: string): {
  shell: string; args: string[]; register_after_start: boolean;
} {
  // psmux 3.3.8 rebuilds PATH from the registry when creating a pane. Preserve
  // the caller's runtime additions (tool installs, activated environments),
  // without copying other environment values into command arguments.
  if (isWin && !environment.some(entry => /^path=/i.test(entry))) {
    const callerPath = process.env.PATH;
    if (callerPath !== undefined) environment = [...environment, `PATH=${callerPath}`];
  }
  const modern = isWin || tmuxHasSessionEnvironmentFlags(version);
  // tmux's argv parser treats even an environment value's trailing semicolon as a command separator.
  if (modern) return { shell, args: environment.flatMap(entry => ["-e", isWin ? entry : entry.replace(/;$/, "\\;")]), register_after_start: false };
  // tmux <3.2はnew-session -eを持たない。子への継承とsession台帳への登録を製品内で完結する。
  const quote = (value: string): string => `'${value.replace(/'/g, "'\\''")}'`;
  return { shell: `exec /usr/bin/env ${environment.map(quote).join(" ")} ${quote(shell)}`, args: [], register_after_start: true };
}

// Aiterm が端末ごとに付け直す名札と、呼んだ側の pane を指す値。新しい端末へは継がせない。
// AITERM_CLAUDE_CONFIG_ROOTS stays with the serving process: a seat's own Aiterm must not select other Claude roots.
const SESSION_OWN_ENV = /^(?:AITERM_SESSION_ID|AITERM_AGENT_[A-Z0-9_]+|AITERM_CLAUDE_CONFIG_ROOTS|TMUX|TMUX_PANE)$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function sessionCallerEnvironment(base: NodeJS.ProcessEnv = tmuxSpawnEnv() ?? process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(base)) {
    if (value !== undefined && !SESSION_OWN_ENV.test(key)) env[key] = value;
  }
  return env;
}

// update-environment へ渡す並び。3.2 以上は "*" で client の環境を丸ごと写す。それより前は名前を並べる。
// client に無い名前は、その session で「消す」印になる。
export function updateEnvironmentPatterns(caller: string[], others: string[], wildcard: boolean): string[] {
  const names = caller.filter(key => ENV_NAME.test(key));
  const known = new Set(names);
  const rest = [...new Set(others)].filter(key => ENV_NAME.test(key) && !known.has(key));
  return wildcard ? ["*", ...rest] : [...names, ...rest];
}

// `NAME=value` と、消す印の `-NAME` から名前を取り出す。server が無ければ null。
function tmuxEnvironmentNames(...scope: string[]): string[] | null {
  const r = runTmux(false, undefined, ["show-environment", ...scope]);
  if (r.code !== 0) return null;
  return r.stdout.split("\n").map(line => line.replace(/^-/, "").split("=", 1)[0]).filter(key => ENV_NAME.test(key));
}

// session の表には開いた process の環境が丸ごと入る。名指しで登録した名前は、session の option に控える。
const REGISTERED_ENV_OPTION = "@aiterm_env_keys";

// 控えが無ければ null（Windows と、この仕組みより前の版が開いた session）。
export function registeredSessionEnvironment(name: string): string[] | null {
  if (isWin) return null;
  const r = runTmux(false, undefined, ["show-options", "-t", `=${name}:`, "-v", REGISTERED_ENV_OPTION]);
  return r.code === 0 && r.stdout.trim() ? r.stdout.trim().split(" ") : null;
}

export function registerSessionEnvironment(observe: boolean, name: string, keys: string[]): { code: number; stdout: string; stderr: string } {
  if (keys.some(key => !ENV_NAME.test(key))) throw new AitermError("Invalid environment variable name in env_vars", 2);
  return runTmux(observe, undefined, ["set-option", "-t", `=${name}:`, REGISTERED_ENV_OPTION, [...new Set(keys)].join(" ")]);
}

// tmux は、server を起こした client の環境を共通環境として全 session へ配る。何もしないと、最初に端末を
// 開いた呼び出し元の値が、後から別の呼び出し元が開く端末へ入る。新しい端末の環境を「開いた process の環境」に
// するため、new-session の間だけ update-environment を差し替えて client の環境を session へ写し、共通環境に
// しか無い変数は session で消す（psmux は元から端末ごとに呼び出し元の環境を継ぐ）。共通環境そのものは
// 変えない。同じ server を使う旧版の process が、開く端末の環境をそこから受け取っている。
export function tmuxNewSession(
  observe: boolean,
  name: string,
  launch: { args: string[]; shell: string },
  registered: string[] = [],
): { code: number; stdout: string; stderr: string } {
  const guarded = hasExecutionCreationScope();
  const pinned = nativeTargets.getStore()?.created !== undefined;
  // Windows per-session server creation needs a separate native-owner proof.
  // The legacy public launcher is unchanged.
  let cold = false;
  if (guarded) { if (isWin) throw new ExecutionError("EXECUTION_UNSUPPORTED"); cold = prepareExecutionCreation(); }
  const printNative = pinned ? ["-P", "-F", "#{session_id}\t#{session_name}\t#{pid}\t#{pane_id}\t#{pane_pid}"]
    : guarded || !isWin ? ["-P", "-F", "#{session_id}\t#{session_name}\t#{pid}"] : [];
  const witness = nativeTargets.getStore()?.setup;
  if (witness) printNative.push("-n", witness.window);
  if (isWin) {
    const result = runTmux(observe, undefined, ["new-session", "-d", "-s", name, ...printNative, ...launch.args, "-f", TMUX_EMPTY_CONFIG, launch.shell]);
    if (result.code === 0) {
      if (pinned) {
        let receipt: NativeSessionReceipt;
        try { receipt = parseNativeSessionReceipt(result.stdout); } catch { throw nativeTargetUnavailable(receiptUnparsed(result)); }
        if (receipt.session_id !== name) throw nativeTargetUnavailable("receipt_name_differs");
        if (witness) witness.target = receipt;
      }
      // Existing psmux 3.3.8 registry protection must run before identity reads can trigger registry reaping.
      openPsmuxServerToDesktop(name);
    }
    if (guarded && (result.code === 0 || result.stdout)) captureExecutionCreatedNative(result.stdout);
    if (pinned && (result.code === 0 || result.stdout)) captureNativeSessionReceipt(result);
    return result;
  }
  const env = sessionCallerEnvironment();
  const command = paneCommandArgs(launch.shell);
  if (cold) {
    // With no server, there is no global environment to adjust. The first
    // new-session inherits this caller's environment and prints its native ID
    // and newly created server PID for the guarded receipt proof.
    const r = runTmux(observe, undefined, ["new-session", "-d", "-s", name, ...printNative, ...launch.args, ...command], env);
    if (r.code === 0 || r.stdout) captureExecutionCreatedNative(r.stdout);
    return r;
  }
  const wildcard = tmuxHasSessionEnvironmentFlags();
  // tmux は起動時に PWD を共通環境へ足す。
  const others = new Set(["PWD"]);
  for (let attempt = 0, stalls = 1; ; attempt++) {
    for (const key of tmuxEnvironmentNames("-g") ?? []) others.add(key);
    let r = runTmux(observe, undefined, [
      "set-option", "-g", "update-environment", updateEnvironmentPatterns(Object.keys(env), [...others], wildcard).join(" "), ";",
      "new-session", "-d", "-s", name, ...printNative, ...launch.args, ...command, ";",
      "set-option", "-gu", "update-environment",
    ], env);
    // A guarded creation has one issue slot, so it is never re-issued.
    if (!guarded) {
      const lost = r.code !== 0 && lostOptionName(r.stderr);
      // -P prints at least a newline: no output and a proven absent name mean the first command failed.
      if (lost && !r.stdout && stalls < NATIVE_UNEVALUATED_TRIES && nativeSessionProvenAbsent(name)) {
        stalls++; attempt--;
        pauseForStall();
        continue;
      }
      // With output the session exists and only the closing restore was lost.
      if (lost && r.stdout && runTmux(false, undefined, ["set-option", "-gu", "update-environment"]).code === 0)
        r = { code: 0, stdout: r.stdout, stderr: "" };
      if (r.code === 0) {
        if (witness && !NAMELESS_RECEIPT.test(r.stdout)) {
          try { parseNativeSessionReceipt(r.stdout); } catch { r = { ...r, stdout: witnessReceipt(witness.window) ?? r.stdout }; }
        }
        if (NAMELESS_RECEIPT.test(r.stdout)) {
          if (stalls < NATIVE_UNEVALUATED_TRIES && closeNameless(r.stdout, witness?.window)) {
            stalls++; attempt--;
            pauseForStall();
            continue;
          }
          return { code: 1, stdout: "", stderr: "tmux created the session without its name" };
        }
      }
    }
    // Bind only the ID printed by this exact create command. Target-specific
    // setup runs later through that native ID, never a fresh same-name lookup.
    if (guarded && (r.code === 0 || r.stdout)) captureExecutionCreatedNative(r.stdout);
    if (pinned && (r.code === 0 || r.stdout)) captureNativeSessionReceipt(r);
    if (r.code !== 0) {
      // 途中の命令が失敗すると、後続の命令は実行されない。差し替えた設定を戻す。
      runTmux(false, undefined, ["set-option", "-gu", "update-environment"]);
      return r;
    }
    const registeredResult = registerSessionEnvironment(observe, name, registered);
    if (registeredResult.code !== 0) {
      // A pinned or guarded creation is rolled back by its own owner.
      if (!guarded && !pinned) runTmux(false, undefined, ["kill-session", "-t", `=${name}`]);
      return registeredResult;
    }
    // 共通環境の名前が、どれも session 側で上書きか消去になっていることを確かめる。別の呼び出し元が同時に
    // server を起こした時は、消す対象を取り違えている。
    const shared = tmuxEnvironmentNames("-g");
    const own = new Set(tmuxEnvironmentNames("-t", `=${name}`) ?? []);
    const uncovered = shared?.filter(key => !own.has(key));
    if (uncovered?.length === 0) return r;
    runTmux(false, undefined, ["kill-session", "-t", `=${name}`]);
    if (guarded || pinned || !uncovered || attempt >= 2) {
      return { code: 1, stdout: "", stderr: "Destroyed the session because the shared environment variables could not be removed from it" };
    }
    for (const key of uncovered) others.add(key);
  }
}

// 人が同じ session を覗く/介入するための attach コマンド。
// Windows は native psmux（tmux CLI 互換）を -L namespace で叩く。
export function attachCommand(name: string): string {
  return isWin ? `psmux -L ${WIN_NS} attach -t ${name}` : `tmux -S ${SOCK} attach -t ${name}`;
}

// Windows（psmux）の #{pane_current_command} は "bash.exe" やフルパス形で報告しうる。
// SHELLS 等の POSIX 名集合と突合できるよう、basename・.exe 除去・小文字化へ正規化する
// （Windows の実行ファイル名は case-insensitive）。POSIX は従来どおり無加工。
export function normalizePaneCommand(cmd: string): string {
  if (!isWin) return cmd;
  return path.basename(cmd).replace(/\.exe$/i, "").toLowerCase();
}

// 完了マーカーの方言は実効shellで決める。SSH先のshellはhost OSやsshのprocess名と異なる。
const POWERSHELL_COMMANDS = new Set(["powershell", "pwsh"]);
const POSIX_ATOMIC_SHELLS = new Set(["bash", "sh", "zsh", "dash"]);

// shellにscript全体を取り込ませてから現在のscopeで実行する。生LFはWindowsの
// Console.ReadKeyでCtrl+Enterとなり、PSReadLineでは行が逆順に挿入される。
// OSで仕組みを変えず、同じ一括入力を各shellの構文へ適合させる。
export function atomicShellMultiline(text: string, foreground: string): string {
  if (POWERSHELL_COMMANDS.has(foreground)) {
    // A ConPTY PowerShell can start at CP437 even when its parent uses UTF-8.
    // Send ASCII until the submitted script establishes UTF-8; keep psmux's
    // interactive/profile/CWD initialization and execute in the current scope.
    const encoding = isWin
      ? "[Console]::InputEncoding = [Text.UTF8Encoding]::new($false); [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); $OutputEncoding = [Text.UTF8Encoding]::new($false); "
      : "";
    const encoded = Buffer.from(encoding + text, "utf8").toString("base64");
    return `. ([scriptblock]::Create([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encoded}'))))`;
  }
  if (!text.includes("\n")) return text;
  if (!POSIX_ATOMIC_SHELLS.has(foreground)) return text;
  // Quote-like and expanding bytes travel as %b octal: bash 3.2 (macOS) brace-expands a `{a,b}` in this word when the
  // payload holds a `"` (the old `'"'"'` quote included), and an interactive shell would history-expand a `!`.
  const quoted = text.replace(/\\/g, "\\\\").replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r").replace(/\t/g, "\\t").replace(/['"`$!{}]/g, c => `\\0${c.charCodeAt(0).toString(8).padStart(3, "0")}`);
  // printf %bで本文を復元する。末尾LFの除去はpty_sendのsubmit Enterと同値。
  return `eval "$(command printf '%b' '${quoted}')"`;
}

export function markShellCommand(foreground: string, screen: string, platform: NodeJS.Platform = process.platform, columns?: number): string {
  if (platform !== "win32" && foreground !== "ssh") return foreground;
  // psmuxの前面名はprocess snapshotやOSCの古い値を返しうる。
  // 現在のpromptだけを使い、PowerShell→Git Bashと逆向きの両方を補正する。
  const current = screen.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, "").trimEnd();
  if (/(?:^|\n)PS [^\r\n]*>$/.test(current)) return "pwsh";
  if (platform === "win32" && /(?:^|\n)[^\r\n]*\b(?:MINGW(?:32|64)|UCRT64|MSYS)\b[^\r\n]*\r?\n\$\s*$/.test(current)) return "bash";
  if (platform === "win32" && columns !== undefined && Number.isSafeInteger(columns) && columns > 0 && columns <= 10000) {
    const lines = current.split(/\r?\n/u);
    if (/^\$\s*$/u.test(lines.at(-1) ?? "")) {
      let at = lines.length - 2, header = lines[at] ?? "";
      // psmux may retain soft wraps even with capture-pane -J. Reconstruct
      // only this trailing prompt's full-width rows, stopping at any prior
      // command/prompt boundary. Never join arbitrary old output lines.
      while (at > 0 && !/\b(?:MINGW(?:32|64)|UCRT64|MSYS)\b/u.test(header)) {
        if ([lines[at], lines[at - 1]].some(line => /^\s*(?:[$>#❯]|PS\s)/u.test(line) || /[\x00-\x1f\x7f]/u.test(line)) || stringWidth(lines[at - 1]) !== columns) break;
        header = lines[--at] + header;
      }
      if (/^[^\r\n]*\b(?:MINGW(?:32|64)|UCRT64|MSYS)\b[^\r\n]*$/u.test(header)) return "bash";
    }
  }
  return foreground;
}

// Windows: the shell that last showed its prompt in each pane (seeded with the shell the pane was opened with).
// psmux's foreground name can be stale (pwsh for a Git Bash pane), so input typed while a command runs, or before the
// first prompt, would get the wrong dialect; the shell that reads it is the one whose prompt was last seen.
const windowsPromptShells = new Map<string, string>();
export function rememberPaneShell(name: string, shell: string): void {
  if (isWin) windowsPromptShells.set(name, normalizePaneCommand(shell));
}

/** The runtime owns platform foreground queries and shell-dialect reconciliation. */
export function paneShellForSubmission(name: string): string {
  const r = tmuxCommand(true, "display-message", "-p", "-t", name, "#{pane_current_command}");
  const foreground = r.code === 0 ? normalizePaneCommand(r.stdout.trim()) : "";
  if (!isWin && foreground !== "ssh") return foreground;
  const screen = tmuxCommand(true, "capture-pane", "-p", "-J", "-t", name, "-S", "-4");
  const text = screen.code === 0 ? screen.stdout : "";
  let selected = markShellCommand(foreground, text);
  if (isWin && selected === foreground && selected !== "bash" && /(?:^|\n)\$\s*$/u.test(text.trimEnd())) {
    const width = tmuxCommand(true, "display-message", "-p", "-t", name, "#{pane_width}");
    const columns = width.code === 0 && /^\d+\s*$/u.test(width.stdout) ? Number(width.stdout.trim()) : undefined;
    selected = markShellCommand(foreground, text, "win32", columns);
  }
  if (!isWin) return selected;
  const current = text.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, "").trimEnd();
  if (/(?:^|\n)PS [^\r\n]*>$/u.test(current) || /(?:^|\n)\$$/u.test(current)) {
    windowsPromptShells.set(name, selected);
    return selected;
  }
  return windowsPromptShells.get(name) ?? selected;
}

/** Common send code supplies intent; the runtime decides whether/how to encode it. */
export function adaptShellSubmission(name: string, text: string, options: {
  raw?: boolean; literalPaste?: boolean; launchShell?: string; shell?: string;
} = {}): string {
  if (options.launchShell) return atomicShellMultiline(text, options.launchShell);
  if (options.raw || options.literalPaste || (!isWin && !text.includes("\n"))) return text;
  return atomicShellMultiline(text, options.shell || paneShellForSubmission(name));
}

export function appendMarkSentinel(text: string, foreground: string, id?: string): string {
  // 複数行入力の末尾はheredoc／here-string終端になり得るため、独立した次行へ置く。
  const separator = text.includes("\n") ? "\n" : "; ";
  const suffix = id === undefined ? "" : ` id=${id}`;
  if (POWERSHELL_COMMANDS.has(foreground)) {
    // command echoに完成済みrc=<数字>を含めない。{0}を実行時formatして早期誤完了を防ぐ。
    return text + separator +
      `if ($?) { [Console]::WriteLine([Environment]::NewLine + ('<<<AITERM_DONE rc={0}>>>${suffix}' -f 0)) }` +
      ` else { [Console]::WriteLine([Environment]::NewLine + ('<<<AITERM_DONE rc={0}>>>${suffix}' -f 1)) }`;
  }
  return text + separator + `printf '\\n<<<AITERM_DONE rc=%d>>>${suffix}\\n' "$?"`;
}

// Windows の fs.Stats.mode は POSIX permission bit を持たず、常に 666/777 相当を報告する
// （NTFS ACL は別体系）。既知制約の明示的受容として、Windows では group/other bit 検証を
// 常に「問題なし」とする。isFile・nlink・owner・size 等の共通検証は呼び手が維持する。
export function modeBitsWorldAccessible(mode: number): boolean {
  return !isWin && (mode & 0o077) !== 0;
}

// pane 内で使う cwd 引数。Windows の起動コマンドは native psmux pane の Git Bash で走るため、
// Windows パスを forward slash 形へ変換して渡す（POSIX は無加工）。
export function paneCwdArgument(cwd: string): string {
  return isWin ? cwd.replace(/\\/g, "/") : cwd;
}

// Windows 専用: pipe-pane のログは psmux server 側の in-process sink が書く＝完了検知と
// 書き手が別 process のため、完了/セッション消滅の報告後も末尾数百バイトが遅れて現れうる。
// 完了と判定する直前にログサイズが伸びなくなるまで待ち、末尾欠けの出力を返さないようにする
// （POSIX の tmux は /bin/sh sink・同一 fs で実測上不要のため即返る）。
export async function settlePaneLog(logPath: string, pollSeconds: number): Promise<void> {
  if (!isWin) return;
  let prev = -1;
  for (let i = 0; i < 8; i++) {
    let sz = 0;
    try {
      sz = fs.statSync(logPath).size;
    } catch {
      sz = 0;
    }
    if (sz === prev) return;
    prev = sz;
    await new Promise<void>((res) => setTimeout(res, pollSeconds * 1000));
  }
}
