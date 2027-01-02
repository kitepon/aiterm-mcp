// The goal of an ACP machine seat whose agent has one of its own (`AcpAdapter.goal`). The host runs the command and keeps the last pushed state.
// Contract: docs/architecture/opencode-machine-adapter.md "Goal".
import { z } from "zod";
import { AgentGoalNotIssuedError } from "../agent-goal.js";
import type { AgentMetadata } from "../agent-shared.js";
import { acpStreamSize, appendAcpInput, readAcpMachineState, waitAcpControlReply } from "../acp-machine-stream.js";

export const openCodeCurrentGoalSchema = z.object({
  kind: z.literal("opencode-machine"),
  native: z.object({
    id: z.string().min(1), objective: z.string(), status: z.string(), reason: z.string().nullable(),
    rounds: z.number().nullable(), maxRounds: z.number().nullable(), updatedAt: z.number().nullable(),
  }).strict(),
}).strict();
export type OpenCodeCurrentGoal = z.infer<typeof openCodeCurrentGoalSchema>;
/** undefined = the agent has a goal or none, and has not said which. */
type Observed = { current: OpenCodeCurrentGoal | null | undefined };

const observed = (native: unknown): Observed => ({
  current: native === undefined ? undefined : native === null ? null : openCodeCurrentGoalSchema.parse({ kind: "opencode-machine", native }),
});

export function readAcpGoal(meta: AgentMetadata): Observed {
  const state = readAcpMachineState(meta);
  if (!state) throw new AgentGoalNotIssuedError("native_goal_fresh_status_unavailable");
  if (!state.goal) throw new AgentGoalNotIssuedError("native_goal_host_outdated", "unsupported");
  if (!state.goal.offered) throw new AgentGoalNotIssuedError("native_goal_command_not_offered", "unsupported");
  return observed(state.goal.current);
}

/** One goal action through the host. Its answer carries the state the agent pushed after the command. */
export async function changeAcpGoal(meta: AgentMetadata, action: "create" | "edit" | "pause" | "resume" | "clear", objective?: string): Promise<Observed> {
  // The agent would run these words as its own command.
  if (objective !== undefined && ["pause", "resume", "clear"].includes(objective.trim().toLowerCase()))
    throw new AgentGoalNotIssuedError("native_goal_objective_reserved", "unsupported");
  const offset = acpStreamSize(meta);
  const [item] = appendAcpInput(meta, [{ type: "control", request: { subtype: "goal", action, ...(objective === undefined ? {} : { objective }) } }]);
  const reply = await waitAcpControlReply(meta, item!.request_id!, offset) as { ok?: boolean; result?: { goal?: unknown }; error?: { code?: unknown } };
  if (reply.ok === true) return observed(reply.result?.goal);
  const code = reply.error?.code;
  if (typeof code === "string" && code !== "goal_cancelled") throw new AgentGoalNotIssuedError(code);
  if (typeof code === "number") throw new AgentGoalNotIssuedError("native_goal_command_refused");
  throw new Error("native_goal_mutation_unconfirmed");
}
