import fs from "node:fs";
import { createHash } from "node:crypto";
import { agentMetadataPath, cachedRecord, type AgentMetadata, type AgentWaitObservation } from "./agent-shared.js";
import { AitermError } from "./errors.js";

type Launch = Pick<AgentMetadata, "aiterm_session" | "launch_id">;
type Completion = Pick<AgentWaitObservation, "vendor" | "vendor_session_id" | "turn_id" | "operation_id" | "at">;
type ActivityRecord = { kind: "created" | "input" | "turn_end"; at: string; key?: string };
export interface AgentActivity {
  tracked: boolean;
  last_input_at: string | null;
  last_turn_end_at: string | null;
}
export const agentActivityPath = (launch: Launch) => agentMetadataPath(launch.aiterm_session, launch.launch_id).replace(/\.agent\.json$/, ".activity.jsonl");
const validTime = (at: unknown): at is string => typeof at === "string" && at.length <= 40 && Number.isFinite(Date.parse(at));
const unreadable = () => new AitermError("AGENT_ACTIVITY_UNCONFIRMED: Cannot confirm the seat's record of last input and turn end.", 2);

function read(launch: Launch): { activity: AgentActivity; completed: Set<string> } {
  const file = agentActivityPath(launch);
  let stat: fs.Stats;
  try { stat = fs.statSync(file); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw unreadable(); return { activity: { tracked: false, last_input_at: null, last_turn_end_at: null }, completed: new Set() }; }
  // `completed` grows with every turn and is only looked up: copying it for each listed seat would cost more than reading the record.
  return cachedRecord(file, stat, () => parse(file), ({ activity, completed }) => ({ activity: { ...activity }, completed }));
}

function parse(file: string): { activity: AgentActivity; completed: Set<string> } {
  const activity: AgentActivity = { tracked: false, last_input_at: null, last_turn_end_at: null };
  const completed = new Set<string>();
  let text: string;
  try { text = fs.readFileSync(file, "utf8"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return { activity, completed }; throw unreadable(); }
  // A power cut can leave NULs or half a line: only that line is lost. The last piece is empty or an unterminated tail.
  for (const line of text.split("\n").slice(0, -1)) {
    let record: ActivityRecord;
    try { record = JSON.parse(line); } catch { continue; }
    if (!record || !["created", "input", "turn_end"].includes(record.kind) || !validTime(record.at)
      || (record.kind === "turn_end" && (typeof record.key !== "string" || !/^[a-f0-9]{64}$/.test(record.key)))) continue;
    activity.tracked = true;
    if (record.kind === "created") continue;
    if (record.kind === "turn_end") {
      if (completed.has(record.key!)) continue;
      completed.add(record.key!);
    }
    const field = record.kind === "input" ? "last_input_at" : "last_turn_end_at";
    if (activity[field] === null || Date.parse(record.at) > Date.parse(activity[field]!)) activity[field] = record.at;
  }
  return { activity, completed };
}

export function readAgentActivity(launch: Launch): AgentActivity { return read(launch).activity; }

/** A tail a power cut left without its newline: the next record must not be glued to it. */
function unterminated(file: string): boolean {
  let fd: number;
  try { fd = fs.openSync(file, "r"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; }
  try {
    const { size } = fs.fstatSync(fd), last = Buffer.alloc(1);
    return size > 0 && fs.readSync(fd, last, 0, 1, size - 1) === 1 && last[0] !== 10;
  } finally { fs.closeSync(fd); }
}

function append(launch: Launch, record: ActivityRecord): void {
  // Hook and sender must not overwrite each other's metadata snapshots.
  const file = agentActivityPath(launch);
  fs.appendFileSync(file, (unterminated(file) ? "\n" : "") + JSON.stringify(record) + "\n", { mode: 0o600 });
}

export function initializeAgentActivity(meta: AgentMetadata): void {
  if (!validTime(meta.created_at)) throw unreadable();
  fs.writeFileSync(agentActivityPath(meta), JSON.stringify({ kind: "created", at: meta.created_at }) + "\n", { mode: 0o600, flag: "wx" });
}

export function recordAgentInput(launch: Launch, at = new Date().toISOString()): void {
  if (!validTime(at)) throw unreadable();
  append(launch, { kind: "input", at });
}

export function recordAgentTurnEnd(launch: Launch, event: Completion): void {
  if (!validTime(event.at)) throw unreadable();
  const key = createHash("sha256").update(JSON.stringify([event.vendor, event.vendor_session_id,
    event.turn_id ?? event.operation_id ?? event.at])).digest("hex");
  if (!read(launch).completed.has(key)) append(launch, { kind: "turn_end", at: event.at, key });
}
