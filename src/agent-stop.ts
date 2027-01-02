// agent_stop (a532b2 stage 5, Tronie's ruling A via Kiro 2026-11-23): the stop key to a session and to what it called, leaf first, as a
// neutral public tool of the default server. Terminal seats (remote-terminal.md T2) take the same call: the key goes over their trusted SSH.
// Input {session_id | session_ids, pause_goals?}; pause_goals needs the user's goal origin (a trusted host, never a tool argument).
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import * as core from "./core.js";
import { goalOriginFromHost, GOAL_ORIGIN_PRIVATE_ENV } from "./agent-goal.js";
import { privateEnvValue } from "./private-env.js";
import { immediateStopInputSchema, immediateStopResultSchema, interruptKnownSessions, interruptKnownSessionsAndGoals } from "./execution-immediate-stop.js";
import { boundTerminalTarget } from "./remote-terminal.js";
import { acceptRemote, callRemoteTool, REMOTE_CLIENT_NAME } from "./remote.js";
import { parseCompactArgument, remoteInputSchema, type RemoteTarget } from "./remote-contract.js";

/** What the stop reads and does; every piece is injectable for tests and defaults to the real one. */
export interface StopDependencies {
  children?: () => { parent: string; child: string }[];
  currentLaunchId?: (session: string) => string | null;
  sendKey?: (session: string, expectedLaunchId?: string) => unknown;
  pauseGoal?: Parameters<typeof interruptKnownSessionsAndGoals>[1]["pauseGoal"];
  endCommands?: (session: string) => (() => Promise<void>) | null;
}
type Target = z.infer<typeof immediateStopResultSchema>["targets"][number];

/** The user's goal origin relayed by the Aiterm that holds this terminal's binding (private line only, remote-terminal.md R5). */
export const relayedGoalOrigin = (client: string | undefined): "user" | undefined =>
  client === REMOTE_CLIENT_NAME && privateEnvValue(GOAL_ORIGIN_PRIVATE_ENV) === "user" ? "user" : undefined;

const notStopped = (session: string): Target => ({ session_id: session, status: "failed", error: "TERMINAL_STOP_FAILED" });

/** One stop key to a terminal seat, only while it runs a turn (an idle Claude would take C-c as input). */
async function keyTerminalSeat(session: string, given?: RemoteTarget): Promise<Target> {
  try {
    const target = given ?? boundTerminalTarget(session)!;
    const seen = await observeTerminalSeat(target, session);
    // Blocked, resuming or starting takes no key, and is not idle either.
    if (seen.state !== "busy") return stoppable(seen) ? notStopped(session) : { session_id: session, status: "idle" };
    const sent = await callRemoteTool(target, "pty_key", { session_id: session, key: "C-c" }, 60_000);
    return sent.isError ? { session_id: session, status: "failed", error: "TERMINAL_STOP_FAILED" } : { session_id: session, status: "sent" };
  } catch (error) {
    return { session_id: session, status: "failed", error: /^([A-Z][A-Z0-9_]+):/.exec(error instanceof Error ? error.message : "")?.[1] ?? "TERMINAL_STOP_FAILED" };
  }
}

async function observeTerminalSeat(target: RemoteTarget, session: string): Promise<{ state?: string; reason?: string }> {
  const observed = await callRemoteTool(target, "pty_observe", { session_id: session }, 60_000);
  return (observed.structuredContent ?? {}) as { state?: string; reason?: string };
}
/** States in which the terminal's own agent_stop has something to stop. */
const stoppable = ({ state, reason }: { state?: string; reason?: string }): boolean =>
  state === "busy" || state === "blocked" || state === "unknown" && (reason === "agent_resuming" || reason === "machine_starting");

/** A terminal seat is stopped by that terminal's own agent_stop, so the same rules as here hold there: its callees, its goal
 * and the command a Codex turn left running. A terminal that cannot answer (unreachable, or too old to take the relayed
 * origin) still gets the stop key while busy; another state with something to stop is failed. An asked-for goal pause stays unconfirmed. */
async function stopTerminalSeat(session: string, given: RemoteTarget | undefined, pauseGoals: boolean): Promise<Target[]> {
  // A send this Aiterm has not issued yet is cancelled here; the terminal's agent_stop cancels its own.
  core.cancelSessionSendGates(session);
  let seen: { state?: string; reason?: string } | undefined;
  try {
    const target = given ?? boundTerminalTarget(session)!;
    if (!pauseGoals && !stoppable(seen = await observeTerminalSeat(target, session))) return [{ session_id: session, status: "idle" }];
    const answered = await callRemoteTool(target, "agent_stop", { session_id: session, ...(pauseGoals ? { pause_goals: true } : {}) }, 60_000,
      pauseGoals ? { [GOAL_ORIGIN_PRIVATE_ENV]: "user" } : undefined);
    if (!answered.isError) return immediateStopResultSchema.parse(answered.structuredContent).targets;
  } catch { /* the key below reports what this terminal can still do */ }
  const key = seen && seen.state !== "busy" ? notStopped(session) : await keyTerminalSeat(session, given);
  return [pauseGoals ? { ...key, goal_pause: "unavailable", goal_error: "TERMINAL_GOAL_UNCONFIRMED" } : key];
}

export function registerAgentStop(server: McpServer, options: { stop?: StopDependencies; goalOrigin?: (extra: { _meta?: unknown; requestId?: unknown }) => "user" | "automatic" } = {}): void {
  const dependencies = options.stop ?? {};
  const goalOrigin = (extra: any): "user" | "automatic" => {
    const client = server.server.getClientVersion()?.name;
    return relayedGoalOrigin(client) ?? (options.goalOrigin ? options.goalOrigin(extra) : goalOriginFromHost(client, extra._meta, server.server.getClientCapabilities()));
  };
  async function localStop(args: any, extra?: any) {
    const sendKey = dependencies.sendKey ?? core.interruptSessionNow;
    const endCommands = dependencies.endCommands ?? core.endInterruptedCodexCommands;
    const ends: { session: string; end: () => Promise<void> }[] = [];
    const stop = {
      children: dependencies.children ?? core.agentSessionChildren,
      currentLaunchId: dependencies.currentLaunchId ?? core.interruptionLaunchId,
      sendKey: (session: string, expectedLaunchId?: string) => {
        let end: (() => Promise<void>) | null = null;
        try { end = endCommands(session); } catch { /* the stop key goes out whatever this reads */ }
        const receipt = sendKey(session, expectedLaunchId);
        if (end) ends.push({ session, end });
        return receipt;
      },
    };
    const result = args.pause_goals
      ? await interruptKnownSessionsAndGoals(args, { ...stop, pauseGoal: dependencies.pauseGoal ?? core.pauseAgentGoalForStop }, goalOrigin(extra))
      : interruptKnownSessions(args, stop);
    const { targets } = result as { targets: Target[] };
    await Promise.all(ends.map(async ({ session, end }) => {
      const target = targets.find(item => item.session_id === session);
      if (target?.status !== "sent") return;
      try { await end(); } catch { target.error = "COMMAND_STOP_UNCONFIRMED"; }
    }));
    return result as { targets: Target[] };
  }
  server.registerTool("agent_stop", {
    description: "Sends the normal stop key to the specified session and its callees, starting from the leaves. sent is the result of sending the key, not proof of termination.",
    // remote: every listed id runs on that remote (a seat launched with remote+ssh is not in the terminal session map, R30).
    inputSchema: { ...immediateStopInputSchema.shape, remote: z.record(z.string(), z.unknown()).optional().describe("Remote SSH target (same schema as agent_launch.remote).") },
    outputSchema: immediateStopResultSchema.shape,
  }, async (args, extra) => {
    const ids = args.session_id !== undefined ? [args.session_id] : args.session_ids ?? [];
    const given = args.remote ? acceptRemote(parseCompactArgument(remoteInputSchema, args.remote, "remote")) : undefined;
    const terminal = given ? ids : ids.filter(id => boundTerminalTarget(id));
    if (terminal.length) {
      if (args.pause_goals && goalOrigin(extra) !== "user") throw new Error("GOAL_OWNER_ACTION_REQUIRED");
      const local = ids.filter(id => !terminal.includes(id));
      const localTargets = local.length ? (await localStop({ ...args, session_id: undefined, session_ids: local }, extra)).targets : [];
      const remoteTargets = (await Promise.all(terminal.map(id => stopTerminalSeat(id, given, Boolean(args.pause_goals))))).flat();
      const targets = [...localTargets, ...remoteTargets];
      const statuses = new Set(targets.map(target => target.status));
      const goalsConfirmed = targets.every(target => target.goal_pause === undefined || ["paused", "already_inactive", "no_goal"].includes(target.goal_pause));
      const status = !goalsConfirmed && !statuses.has("failed") ? "partial"
        : statuses.size === 1 ? [...statuses][0] : statuses.has("sent") ? "partial" : statuses.has("failed") ? "failed" : "idle";
      const result = { ...(args.session_id !== undefined ? { session_id: args.session_id } : {}), status, targets };
      return { content: [{ type: "text" as const, text: JSON.stringify(result) }], structuredContent: result };
    }
    const result = await localStop(args, extra);
    return { content: [{ type: "text" as const, text: JSON.stringify(result) }], structuredContent: result };
  });
}
