// Official native control rendezvous. Resolve its protected socket alias;
// never create a directory, socket, worker, or daemon when one is missing.
import path from "node:path";
import { resolveRelaySocket } from "./codex-relay-config.js";
import { AgentGoalConnectionError } from "./agent-goal.js";

export function nativeCodexGoalSocket(home: string): string {
  if (process.platform === "win32") throw new AgentGoalConnectionError("unsupported", "windows_native_goal_transport_not_implemented");
  if (!path.isAbsolute(home)) throw new Error("Codex home must be absolute");
  return resolveRelaySocket(path.join(home, "app-server-control", "app-server-control.sock"));
}
