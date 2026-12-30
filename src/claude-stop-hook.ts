#!/usr/bin/env node
import * as fs from "node:fs";
import { completedTranscriptOffset } from "./transcript-offset.js";
import * as os from "node:os";
import * as path from "node:path";
import { currentUid as uid, runtimeStateBase } from "./state-root.js";
import { createHash, randomBytes } from "node:crypto";
import { requestAgentIdleClock } from "./agent-idle-clock.js";
import { recordAgentTurnEnd } from "./agent-activity.js";

const LAUNCH_ID_RE = /^[0-9a-f]{32}$/;
const SESSION_RE = /^[A-Za-z0-9_-]{1,64}$/;
import { parseClaudeOperationMarker } from "./claude-operation-marker.js";
import { claudeMachineForeignTurn, type ClaudeMachineStateFile } from "./claude-machine.js";
const MAX_STDIN_BYTES = 8 * 1024 * 1024;
const MAX_RESULT_BYTES = 4 * 1024 * 1024;

function fail(message: string): never {
  process.stderr.write(`aiterm claude-stop-hook: ${message}\n`);
  process.exit(0);
}

function noop(): never {
  process.exit(0);
}

function hasAitermEnv(): boolean {
  return !!(
    process.env.AITERM_AGENT_KIND ||
    process.env.AITERM_SESSION_ID ||
    process.env.AITERM_AGENT_SESSION_ID ||
    process.env.AITERM_AGENT_LAUNCH_ID
  );
}


function agentsDir(): string {
  // state root は AITERM_STATE_BASE／Windows隔離時TMPDIR／XDG_RUNTIME_DIR／持ち越せる<home>/.aiterm/state／os.tmpdir()（最後の手段）の順で選んだ基準の下にある。
  // 以前はここで symlink・owner・mode を検査していたが、共有 /tmp に敵対的な同居主体がいる
  // 前提の防御であり、対応 OS の既定配置では成立しない（オーナー裁定 2026-08-19）。
  // 経路の異常は open/stat の OS エラーとしてそのまま露出させる。
  const root = path.join(runtimeStateBase(), `aiterm-mcp-${uid()}`);
  return path.join(root, "agents");
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of process.stdin) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    total += bytes.length;
    if (total > MAX_STDIN_BYTES) fail("payload is too large");
    chunks.push(bytes);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function writeResult(file: string, value: unknown): void {
  const body = JSON.stringify(value) + "\n";
  if (Buffer.byteLength(body, "utf8") > MAX_STDIN_BYTES) fail("result file is too large");
  const tmp = `${file}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  const fd = fs.openSync(tmp, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY, 0o600);
  try {
    const expected = Buffer.byteLength(body, "utf8");
    const written = fs.writeSync(fd, body, undefined, "utf8");
    if (written !== expected) fail("Writing to the result file ended partway");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  try {
    fs.renameSync(tmp, file);
    fs.chmodSync(file, 0o600);
  } catch (error) {
    try { fs.unlinkSync(tmp); } catch { /* noop */ }
    throw error;
  }
}

function appendEvent(file: string, event: unknown): void {
  const line = JSON.stringify(event) + "\n";
  if (Buffer.byteLength(line, "utf8") > 64 * 1024) fail("event line is too large");
  const fd = fs.openSync(file, fs.constants.O_CREAT | fs.constants.O_APPEND | fs.constants.O_WRONLY, 0o600);
  try {
    // st は短書き込み時の巻き戻し（ftruncate）に使う。安全性検査としては使わない。
    const st = fs.fstatSync(fd);
    const expected = Buffer.byteLength(line, "utf8");
    const written = fs.writeSync(fd, line, undefined, "utf8");
    if (written !== expected) {
      fs.ftruncateSync(fd, st.size);
      fail(`Writing to the event file ended partway: ${file}`);
    }
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

interface OperationMarker {
  operationId: string | null;
  inputId?: string;
  transcript?: { device: string | null; inode: string | null; cursor: number };
  dev: number;
  ino: number;
}

function unchangedSince(file: unknown, reserved: OperationMarker["transcript"]): boolean {
  if (typeof file !== "string" || !reserved?.cursor) return false;
  try {
    const st = fs.statSync(file, { bigint: true });
    return st.dev.toString() === reserved.device && st.ino.toString() === reserved.inode && Number(st.size) <= reserved.cursor;
  } catch { return false; }
}

function readOperationMarker(file: string): OperationMarker | null {
  let fd: number;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    fail(`Cannot safely open the operation marker: ${file}`);
  }
  try {
    const st = fs.fstatSync(fd!);
    // parse する入力の上限だけ残す（owner・link 数・mode の検査は撤去した）。
    if (st.size > 1024) {
      fail(`operation marker is too large: ${file}`);
    }
    const body = fs.readFileSync(fd!, "utf8");
    const value = JSON.parse(body) as Record<string, unknown>;
    // v1/v2 remain readable. The v3 input ID correlates this reservation;
    // none of these markers proves native interruption or a producer fence.
    const marker = parseClaudeOperationMarker(value);
    return { operationId: marker.operationId, ...(marker.inputId ? { inputId: marker.inputId } : {}),
      ...(marker.transcript ? { transcript: marker.transcript } : {}), dev: st.dev, ino: st.ino };
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  } finally {
    fs.closeSync(fd!);
  }
}

/** The claude-machine host's state, or null (no such seat, or unreadable: the marker rule then stands as it was). */
function readMachineState(file: string): ClaudeMachineStateFile | null {
  try { return JSON.parse(fs.readFileSync(file, "utf8")) as ClaudeMachineStateFile; } catch { return null; }
}

function consumeOperationMarker(file: string, marker: OperationMarker): void {
  let st: fs.Stats;
  try {
    st = fs.lstatSync(file);
  } catch {
    fail("operation marker disappeared while recording completion");
  }
  // dev/ino は「先に stat したのと同じ実体か」という同一性の検査であり、operation 相関の
  // 正しさそのもの。撤去した安全設備（symlink・owner・link 数・mode）とは別物なので残す。
  if (st!.dev !== marker.dev || st!.ino !== marker.ino) {
    fail("operation marker was replaced while recording completion");
  }
  fs.unlinkSync(file);
}

/**
 * 席の会話ID。席の記録（Aitermが書く `…agent.json`）を先に読み、無い・読めない時だけ、起動時に環境へ入れた値を見る。
 * 記録を先にするのは、席の会話を後から結び直した時に、環境の値は起動時のまま残るため。
 * どちらも無い時は null（今までどおり、印だけで席の物と数える）。
 */
function seatVendorSessionId(agents: string, session: string, launchId: string): string | null {
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(agents, `${session}.${launchId}.agent.json`), "utf8")) as Record<string, unknown>;
    if (typeof meta.vendor_session_id === "string" && meta.vendor_session_id) return meta.vendor_session_id;
  } catch {
    // 席の記録が無い・読めない。
  }
  return process.env.AITERM_AGENT_VENDOR_SESSION_ID || null;
}

async function main(): Promise<void> {
  if (!hasAitermEnv()) noop();
  const kind = process.env.AITERM_AGENT_KIND;
  const session = process.env.AITERM_SESSION_ID || process.env.AITERM_AGENT_SESSION_ID || "";
  const launchId = process.env.AITERM_AGENT_LAUNCH_ID || "";
  if (kind !== "claude") fail(`AITERM_AGENT_KIND is not claude: ${kind ?? ""}`);
  if (!SESSION_RE.test(session)) fail(`Invalid session id: ${session}`);
  if (!LAUNCH_ID_RE.test(launchId)) fail(`Invalid launch id: ${launchId}`);

  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(await readStdin()) as Record<string, unknown>;
  } catch {
    fail("Stop payload is not JSON");
  }
  if (payload.hook_event_name !== "Stop") fail("A non-Stop payload cannot complete a turn");
  if (typeof payload.session_id !== "string" || !payload.session_id) fail("Claude session_id is missing");
  if (typeof payload.last_assistant_message !== "string") fail("last_assistant_message is missing");

  // 席の印（環境変数）は、席のprocessが起こした子や、Claude Codeの裏の常駐を通じて、席と関係の無い会話にも継がれる。
  // 席の会話と違う会話のStopは、席の記録（答え・event・番の印）に触らない（ADR 0119）。
  const agents = agentsDir();
  const seatConversation = seatVendorSessionId(agents, session, launchId);
  if (seatConversation !== null && seatConversation !== payload.session_id) noop();

  // The completed prefix of the native transcript (remote-terminal.md, Kiro C7): readers never pass this offset.
  const transcript = typeof payload.transcript_path === "string" && path.isAbsolute(payload.transcript_path)
    ? completedTranscriptOffset(payload.transcript_path) : null;
  const text = payload.last_assistant_message;
  const resultBytes = Buffer.byteLength(text, "utf8");
  if (resultBytes > MAX_RESULT_BYTES) fail(`assistant result exceeds ${MAX_RESULT_BYTES} bytes`);
  const resultDigest = createHash("sha256").update(text, "utf8").digest("hex");
  const resultFile = path.join(agents, `${session}.${launchId}.claude-result.json`);
  const eventFile = path.join(agents, `${session}.${launchId}.events.jsonl`);
  const operationFile = path.join(agents, `${session}.${launchId}.claude-operation.json`);
  const heldMarker = readOperationMarker(operationFile);
  // A machine turn that did not take the marker's input (claude started it by itself, or it is an earlier one) leaves the marker alone.
  const machine = readMachineState(path.join(agents, `${session}.${launchId}.claude-machine-state.json`));
  // A terminal seat has no host to say which input a Stop belongs to. When nothing was written to the transcript since
  // the marker's input was reserved, this is an earlier input's late Stop.
  const operationMarker = heldMarker && !claudeMachineForeignTurn(machine, heldMarker.inputId)
    && !(!machine && unchangedSince(payload.transcript_path, heldMarker.transcript)) ? heldMarker : null;
  const operationId = operationMarker?.operationId ?? null;

  writeResult(resultFile, {
    schema: "aiterm.claude-turn-result.v2",
    operation_id: operationId,
    vendor_session_id: payload.session_id,
    result_digest: resultDigest,
    result_bytes: resultBytes,
    text,
  });
  const endedAt = new Date().toISOString();
  appendEvent(eventFile, {
    type: "agent_done",
    vendor: "claude",
    aiterm_session: session,
    launch_id: launchId,
    vendor_session_id: payload.session_id,
    turn_id: null,
    operation_id: operationId,
    reason: "Stop",
    done_status: "turn_done",
    ...(operationMarker?.inputId ? { input_id: operationMarker.inputId } : {}),
    stop_hook_active: !!payload.stop_hook_active,
    result_digest: resultDigest,
    result_bytes: resultBytes,
    ...(transcript ? { transcript_path: transcript.path, transcript_offset: transcript.offset } : {}),
    at: endedAt,
  });
  try {
    recordAgentTurnEnd({ aiterm_session: session, launch_id: launchId }, { vendor: "claude",
      vendor_session_id: payload.session_id, turn_id: null, operation_id: operationId, at: endedAt });
  } catch { process.stderr.write("aiterm: AGENT_ACTIVITY_UNCONFIRMED: Cannot save the turn end time. The Stop result has been saved.\n"); }
  if (operationMarker) consumeOperationMarker(operationFile, operationMarker);
  requestAgentIdleClock(session, launchId);
}

main().catch((error) => fail(error instanceof Error ? error.message : String(error)));
