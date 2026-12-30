#!/usr/bin/env node
// aiterm-wait — agent turn 完了eventの純リーダー観測CLI。
// 完了/timeout/close を1行のJSON receiptで返してexitする。lock・PTY・dispatch状態には一切触れない。
// 親AIホストのバックグラウンドタスクとして起動し、exitを「観測終了の通知」として使う。
// exit≠完了: exit code は outcome を映す（0=done / 5=running=未完了 / 3=timeout=未完了 / 4=closed / 6=rate_limited=harness利用上限 / 7=error=turnがエラー終了 / 8=not_taken=差し込んだ文が会話に入っていない / 1=waiter自身のエラー）。
// --input-ref は、差し込みの返り（ADR 0122）のwait_processが付ける。その差し込みを取った番の終わりを待つ。--steer は同じ意味の古い名前で、
// 返さず説明にも出さないが、版の差（古いコンテナが出した待ちを新しい端末が受ける）のために受け続ける。
// --timeout 0 は待たずに一度だけ観測する照会で、未完了は running（timeout と混同させない）。
// receipt の outcome が正で、done 以外は未完了。timeout の既定は core の DEFAULT_AGENT_DONE_TIMEOUT（600秒）。
import { fileURLToPath } from "node:url";
import * as fs from "node:fs";
import { AitermError, detectAgentRateLimit, observeAgentDone, type AgentWaitObservation } from "./core.js";
import { AgentMetadataError, AgentWaitInputError, AgentWaitInputChangedError, SAFE_DIAG_TOKEN } from "./errors.js";
import { ExecutionError } from "./execution-wire.js";
import { ProcessProbeError } from "./process-runtime.js";
import { PtyDiagnosticError } from "./tmux-runtime.js";

interface WaitCommand {
  session: string;
  operationId: string | null;
  timeout: number;
  cursor: number | null;
  steer: string | null;
  expectedLaunchId?: string;
  inputId?: string;
}

const SESSION_RE = /^[A-Za-z0-9_-]{1,64}$/;
const OPERATION_RE = /^sha256:[0-9a-f]{64}$/;
const STEER_RE = /^[0-9a-f]{16}$/;
const USAGE =
  "usage: aiterm-wait --session <name> [--cursor <event_cursor>] [--input <32hex>] [--operation sha256:<64hex>] [--timeout <sec>]" +
  " (--timeout 0 observes once without waiting; an unfinished turn is outcome=running / exit 5)" +
  "\nExit codes: 0 done, 3 timeout, 4 closed, 5 running, 6 rate_limited, 7 error, 8 not_taken, 1 waiter error. -h, --help prints this and exits 0.";

export function parseArgs(argv: string[]): WaitCommand {
  let session: string | null = null;
  let operationId: string | null = null;
  let timeout: number | null = null;
  let cursor: number | null = null;
  let steer: string | null = null;
  let expectedLaunchId: string | undefined;
  let inputId: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--session" || a === "--operation" || a === "--timeout" || a === "--cursor" || a === "--steer" || a === "--input-ref" || a === "--launch" || a === "--input") {
      const v = argv[i + 1];
      if (v === undefined) throw new Error(`${a} needs a value. ${USAGE}`);
      i++;
      if (a === "--input") {
        if (inputId !== undefined || !/^[0-9a-f]{32}$/.test(v)) throw new Error(`--input is invalid or duplicated. ${USAGE}`);
        inputId = v;
      } else if (a === "--launch") {
        if (expectedLaunchId !== undefined || !/^[0-9a-f]{32}$/.test(v)) throw new Error(`--launch is invalid or duplicated. ${USAGE}`);
        expectedLaunchId = v;
      } else if (a === "--session") {
        if (session !== null) throw new Error(`--session is duplicated. ${USAGE}`);
        if (!SESSION_RE.test(v)) throw new Error(`--session is invalid. ${USAGE}`);
        session = v;
      } else if (a === "--operation") {
        if (operationId !== null) throw new Error(`--operation is duplicated. ${USAGE}`);
        if (!OPERATION_RE.test(v)) throw new Error(`--operation is invalid. ${USAGE}`);
        operationId = v;
      } else if (a === "--cursor") {
        if (cursor !== null) throw new Error(`--cursor is duplicated. ${USAGE}`);
        if (!/^\d+$/.test(v)) throw new Error(`--cursor accepts only a non-negative integer completion boundary. ${USAGE}`);
        cursor = Number(v);
      } else if (a === "--steer" || a === "--input-ref") {
        // --input-ref is the neutral name of --steer (0.70.105): the same value, the same rules, one of them at most.
        if (steer !== null) throw new Error(`${a} is duplicated (--steer and --input-ref mean the same; give at most one). ${USAGE}`);
        if (!STEER_RE.test(v)) throw new Error(`${a} is invalid. ${USAGE}`);
        steer = v;
      } else {
        if (timeout !== null) throw new Error(`--timeout is duplicated. ${USAGE}`);
        if (!/^\d+$/.test(v)) throw new Error(`--timeout accepts only a non-negative integer number of seconds. ${USAGE}`);
        timeout = Number(v);
        if (timeout > 86400) throw new Error(`--timeout accepts at most 86400 seconds. ${USAGE}`);
      }
    } else {
      throw new Error(`Unknown argument: ${a}. ${USAGE}`);
    }
  }
  if (session === null) throw new Error(`--session is required. ${USAGE}`);
  if (steer !== null && operationId !== null) throw new Error(`--steer cannot be combined with --operation. ${USAGE}`);
  if (inputId && (steer !== null || cursor === null)) throw new Error(`--input requires --cursor without --steer. ${USAGE}`);
  return { session, operationId, timeout: timeout ?? 600, cursor, steer, ...(expectedLaunchId ? { expectedLaunchId } : {}), ...(inputId ? { inputId } : {}) };
}

export type WaitFailureKind = "process_probe" | "tmux" | "metadata" | "stale_generation" | "input_invalid" | "input_changed" | "other";
/** Why the wait could not answer. Closed words only (no message text, path, argv or prompt); all four keys are always present (BellTeam contract, t00c1). */
export interface WaitFailure { kind: WaitFailureKind; probe: string | null; code: string | null; signal: string | null }

const PROBE_CODES = new Set(["ETIMEDOUT", "ENOBUFS", "EAGAIN", "ENOENT", "EACCES", "ENOMEM", "EMFILE", "ENFILE", "E2BIG", "EPERM", "UNKNOWN"]);
const TMUX_CODES = new Set(["timeout", "output_limit"]);
// An error's own string code is a word from Node or from our own fixed lists, never text read from a message or a record.
const ERROR_CODE = /^(?:E[A-Z0-9_]{2,63}|UNKNOWN)$/;
const token = (v: unknown): string | null => typeof v === "string" && SAFE_DIAG_TOKEN.test(v) ? v : null;
const failure = (kind: WaitFailureKind, f: Partial<Omit<WaitFailure, "kind">> = {}): WaitFailure => ({ kind, probe: f.probe ?? null, code: f.code ?? null, signal: f.signal ?? null });

export function waitFailure(e: unknown): WaitFailure {
  if (e instanceof ProcessProbeError) {
    const { code, probe, signal } = e.processFailure;
    return failure("process_probe", { probe: token(probe), code: code && PROBE_CODES.has(code) ? code : "UNKNOWN", signal: token(signal) });
  }
  if (e instanceof PtyDiagnosticError) return failure("tmux", { code: TMUX_CODES.has(e.reasonCode) ? e.reasonCode : null });
  if (e instanceof ExecutionError && e.code === "EXECUTION_STALE_GENERATION") return failure("stale_generation");
  if (e instanceof AgentMetadataError) return failure("metadata");
  if (e instanceof AgentWaitInputChangedError) return failure("input_changed");
  if (e instanceof AgentWaitInputError || (e instanceof Error && e.message.includes(USAGE))) return failure("input_invalid");
  const code = (e as { code?: unknown } | null)?.code;
  return failure("other", { code: typeof code === "string" && ERROR_CODE.test(code) ? code : null });
}

function emit(value: unknown): void {
  process.stdout.write(JSON.stringify(value) + "\n");
}

// outcome → exit code。exit status しか見えないホストでも done とそれ以外を誤読できないようにする。
// Record で全 outcome を型に強制する: 語を足して対応表を直し忘れると undefined→exit 0 になり、
// 「まだ終わっていない」が「完了」として親へ届く。その取りこぼしを compile error で止める。
const OUTCOME_EXIT_CODES: Record<AgentWaitObservation["outcome"], number> = {
  done: 0,
  running: 5,
  timeout: 3,
  closed: 4,
  rate_limited: 6,
  error: 7,
  not_taken: 8,
};

export async function main(argv: string[]): Promise<void> {
  if (argv.includes("--help") || argv.includes("-h")) { process.stdout.write(`${USAGE}\n`); return; }
  const cmd = parseArgs(argv);
  let result: AgentWaitObservation;
  try {
    result = await observeAgentDone(cmd.session, {
      operation_id: cmd.operationId,
      timeout: cmd.timeout,
      cursor: cmd.cursor,
      steer: cmd.steer,
      expected_launch_id: cmd.expectedLaunchId,
      input_id: cmd.inputId,
    });
  } catch (e) {
    // Grok は利用上限に達すると auth 正本を自壊させることがあり（2026-08-22 実測）、
    // metadata検証が認証不在で止まる。現在のviewportに上限パネルがある場合だけ
    // rate_limitedとして返し、古いlogで現在の認証エラーを置き換えない。
    if (!cmd.expectedLaunchId && e instanceof AitermError && /Grok auth source of truth/.test(e.message)) {
      const limited = detectAgentRateLimit("grok", cmd.session);
      if (limited) {
        emit({
          ok: false,
          code: "AGENT_RATE_LIMITED",
          vendor: "grok",
          rate_limit: limited,
          message:
            "Grok reached its usage limit. Switch to a model from another vendor. " +
            "(A missing auth source is a trace of the CLI wiping its auth at the limit; do not misread it as not logged in.)",
        });
        process.exitCode = 6;
        return;
      }
    }
    throw e;
  }
  emit(result);
  process.exitCode = OUTCOME_EXIT_CODES[result.outcome];
}

function isDirectExecution(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    const self = fileURLToPath(import.meta.url);
    const a = fs.realpathSync(entry);
    const b = fs.realpathSync(self);
    if (a === b) return true;
    return process.platform === "win32" && a.toLowerCase() === b.toLowerCase();
  } catch {
    return false;
  }
}

if (isDirectExecution()) {
  main(process.argv.slice(2)).catch((e: unknown) => {
    // 引数不正・相関エラーの文言は親AI向けに設計済みのため envelope に載せる。
    // 想定外の例外は raw を反映せず固定文言に落とす（privacy-safe）。
    const known = e instanceof AitermError || (e instanceof Error && e.message.includes(USAGE));
    emit({
      ok: false,
      code: "AITERM_WAIT_FAILED",
      message: known ? (e as Error).message : "aiterm-wait: operation failed",
      failure: waitFailure(e),
    });
    process.stderr.write("aiterm-wait: operation failed\n");
    process.exitCode = 1;
  });
}
