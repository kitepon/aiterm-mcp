// The completed turns of a seat, read from the harness's own record by its driver (remote-terminal.md "Completed turns").
// Claude Code alone has none here: its native lines go out unchanged (transcript-read.ts).
import { AitermError } from "./errors.js";
import { agentHarness, type AgentMetadata } from "./agent-shared.js";
import { harnessRow, type AgentKind } from "./harness-table.js";
import { acpCompletedTurns } from "./harnesses/acp-seat.js";
import { antigravityCompletedTurns } from "./harnesses/antigravity.js";
import { codexCompletedTurns } from "./harnesses/codex.js";
import { cursorCompletedTurns } from "./harnesses/cursor.js";
import { grokCompletedTurns } from "./harnesses/grok.js";

export interface CompletedTurn {
  /** Rises within its conversation and is never given to another turn. */
  turnNumber: number;
  user: string;
  assistant: string;
  completedAt?: string;
}
export interface ConversationTurns { conversationId: string; turns: Iterable<CompletedTurn> }
export interface TurnsCursor { conversationId: string; offset: number }
export interface TurnsReadResult {
  schema: "aiterm.transcript-turns.v1";
  turns: CompletedTurn[];
  cursor: TurnsCursor;
  more: boolean;
}

const READERS: Record<Exclude<AgentKind, "claude">, (meta: AgentMetadata) => ConversationTurns | null> = {
  codex: codexCompletedTurns,
  grok: grokCompletedTurns,
  cursor: cursorCompletedTurns,
  antigravity: antigravityCompletedTurns,
  opencode: acpCompletedTurns,
};

export function readCompletedTurns(meta: AgentMetadata & { kind: Exclude<AgentKind, "claude"> }, cursor: TurnsCursor | null, maxBytes: number): TurnsReadResult {
  const conversation = (harnessRow(agentHarness(meta)).protocol === "acp" ? acpCompletedTurns : READERS[meta.kind])(meta);
  if (!conversation) throw new AitermError("TRANSCRIPT_UNAVAILABLE: the seat has no conversation yet", 2);
  const { conversationId } = conversation;
  let offset = cursor?.conversationId === conversationId ? cursor.offset : 0;
  const turns: CompletedTurn[] = [];
  let bytes = 0, more = false;
  for (const turn of conversation.turns) {
    if (turn.turnNumber <= offset) continue;
    bytes += Buffer.byteLength(JSON.stringify(turn));
    if (turns.length > 0 && bytes > maxBytes) { more = true; break; }
    turns.push(turn);
    offset = turn.turnNumber;
  }
  return { schema: "aiterm.transcript-turns.v1", turns, cursor: { conversationId, offset }, more };
}
