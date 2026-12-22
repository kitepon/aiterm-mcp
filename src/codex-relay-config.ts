// Aitermの選択設定と、同じ親processが所有する公式socketの識別。
import * as fs from "node:fs";
import * as path from "node:path";
import { homedir } from "node:os";
import { z } from "zod";
import { readRuntimeProcesses, type RuntimeProcess } from "./process-runtime.js";
import { CodexDeliveryError } from "./codex-delivery-error.js";
import { findWindowsParentSocket } from "./windows-codex-connection.js";

export const relayConfigSchema = z.object({
  schema: z.literal("aiterm.codex-relay.v1"),
  enabled: z.boolean(),
  binary: z.string(), node: z.string(), launcher: z.string(), socket_root: z.string(),
  previous_cli_path: z.string().nullable(),
}).strict();
export type RelayConfig = z.infer<typeof relayConfigSchema>;

export function relayConfigDirectory(home = process.env.HOME ?? homedir()): string {
  return path.join(home, ".config", "aiterm-mcp", "codex-relay");
}

export function readRelayConfig(directory = relayConfigDirectory()): RelayConfig | null {
  const file = path.join(directory, "config.json");
  let text: string;
  try { text = fs.readFileSync(file, "utf8"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
  try { return relayConfigSchema.parse(JSON.parse(text)); }
  catch { throw new CodexDeliveryError("CODEX_RELAY_CONFIG_INVALID", "Cannot read the Steer settings. Check with aiterm-setup --codex-steer status"); }
}

export function prepareRelayDirectory(directory: string): void {
  if (!path.isAbsolute(directory)) throw new CodexDeliveryError("CODEX_RELAY_PATH_INVALID", "The socket directory is not an absolute path");
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o777) !== 0o700) {
    throw new CodexDeliveryError("CODEX_RELAY_PATH_INVALID", "The socket directory must be owned by the current user with mode 0700");
  }
}

export function verifyRelaySocket(socket: string): void {
  const directory = fs.lstatSync(path.dirname(socket));
  const stat = fs.lstatSync(socket);
  if (!directory.isDirectory() || directory.uid !== process.getuid?.() || (directory.mode & 0o777) !== 0o700
    || !stat.isSocket() || stat.uid !== process.getuid?.() || (stat.mode & 0o777) !== 0o600) {
    throw new CodexDeliveryError("CODEX_RELAY_PATH_INVALID", "Cannot confirm an official socket owned by the current user");
  }
}

export function parentRelaySocket(config: RelayConfig, processes?: RuntimeProcess[], pid = process.pid): string {
  if (process.platform === "win32") return findWindowsParentSocket(undefined, pid,
    config.launcher === config.previous_cli_path ? undefined : config.socket_root);
  processes ??= readRuntimeProcesses();
  const rows = new Map(processes.map(row => [row.pid, row]));
  const seen = new Set<number>();
  let current = rows.get(pid)?.parent_pid;
  while (current && !seen.has(current)) {
    seen.add(current);
    const socket = path.join(config.socket_root, `${current}.sock`);
    if (fs.existsSync(socket)) { verifyRelaySocket(socket); return socket; }
    current = rows.get(current)?.parent_pid;
  }
  throw new CodexDeliveryError("CODEX_STEER_RESTART_REQUIRED", "There is no parent connection from a Steer-enabled Codex Desktop. Check the aiterm-setup result and restart Codex");
}
