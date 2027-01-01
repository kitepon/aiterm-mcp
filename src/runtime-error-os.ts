// runtime-error-store の OS 依存部分の所有者: パス規約（LOCALAPPDATA / XDG）、
// Windows DACL（同梱の native helper）、host profile 判定、安全な bounded read、
// process start identity 観測、force kill。store 本体は OS 非依存ロジックに保つ。
import { spawn, spawnSync, type SpawnSyncReturns } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { safeErrorCode, windowsProcessHelper } from "./process-start.js";
import { helperExecutable } from "./windows-exec.js";

export function defaultRuntimeErrorPaths(options: {
  platform?: NodeJS.Platform; home?: string; localAppData?: string; xdgConfigHome?: string; xdgStateHome?: string;
} = {}): { configPath: string; storePath: string } {
  const platform = options.platform ?? process.platform;
  const home = options.home ?? os.homedir();
  if (platform === "win32") {
    const base = options.localAppData ?? process.env.LOCALAPPDATA ?? path.win32.join(home, "AppData", "Local");
    return {
      configPath: path.win32.join(base, "dotagents", "factory-reporter", "config.json"),
      storePath: path.win32.join(base, "aiterm-mcp", "runtime-errors.json"),
    };
  }
  const configHome = options.xdgConfigHome ?? process.env.XDG_CONFIG_HOME ?? path.join(home, ".config");
  const stateHome = options.xdgStateHome ?? process.env.XDG_STATE_HOME ?? path.join(home, ".local", "state");
  return {
    configPath: path.join(configHome, "dotagents", "factory-reporter.json"),
    storePath: path.join(stateHome, "aiterm-mcp", "runtime-errors.json"),
  };
}

// BugHubへの報告で使う場所。有効スイッチはAiterm自身の設定、合鍵はBugHubの持ち主が端末へ置くファイル。
export function defaultRuntimeErrorReportPaths(options: {
  platform?: NodeJS.Platform; home?: string; localAppData?: string; xdgConfigHome?: string; xdgStateHome?: string;
} = {}): { reportingConfigPath: string; credentialPath: string; reportStatePath: string; signingPath: string } {
  const platform = options.platform ?? process.platform;
  const home = options.home ?? os.homedir();
  if (platform === "win32") {
    const base = options.localAppData ?? process.env.LOCALAPPDATA ?? path.win32.join(home, "AppData", "Local");
    return {
      reportingConfigPath: path.win32.join(base, "aiterm-mcp", "runtime-error-reporting.json"),
      credentialPath: path.win32.join(base, "bughub", "product-credentials", "aiterm-mcp.json"),
      signingPath: path.win32.join(base, "aiterm-mcp", "runtime-error-signing.json"),
      reportStatePath: path.win32.join(base, "aiterm-mcp", "runtime-errors-report.json"),
    };
  }
  const configHome = options.xdgConfigHome ?? process.env.XDG_CONFIG_HOME ?? path.join(home, ".config");
  const stateHome = options.xdgStateHome ?? process.env.XDG_STATE_HOME ?? path.join(home, ".local", "state");
  return {
    reportingConfigPath: path.join(configHome, "aiterm-mcp", "runtime-error-reporting.json"),
    credentialPath: path.join(configHome, "bughub", "product-credentials", "aiterm-mcp.json"),
    signingPath: path.join(configHome, "aiterm-mcp", "runtime-error-signing.json"),
    reportStatePath: path.join(stateHome, "aiterm-mcp", "runtime-errors-report.json"),
  };
}

const MAX_REPORTING_CONFIG_BYTES = 4 * 1024;

/** 報告の有効スイッチの状態。ファイルが無ければ無効（既定）。形が違うファイルは有効とみなさない。 */
export function runtimeErrorReportingStatus(file: string, platform: NodeJS.Platform = process.platform): "enabled" | "disabled" | "malformed" {
  let text: string;
  try { text = readBoundedFile(file, MAX_REPORTING_CONFIG_BYTES, platform, false); }
  catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT" ? "disabled" : "malformed"; }
  try {
    const config: unknown = JSON.parse(text);
    if (typeof config !== "object" || config === null || Array.isArray(config)) return "malformed";
    const keys = Object.keys(config);
    const value = config as { schema_version?: unknown; enabled?: unknown };
    if (keys.length !== 2 || value.schema_version !== "1.0" || typeof value.enabled !== "boolean") return "malformed";
    return value.enabled ? "enabled" : "disabled";
  } catch { return "malformed"; }
}

// The bundled helper applies and reads back the DACL: a PowerShell start per file took seconds and lost records under load.
function windowsDaclCommand(mode: "--dacl-apply" | "--dacl-verify", target: string, kind: "directory" | "file"):
  { command: string; args: string[]; env: NodeJS.ProcessEnv } {
  return { command: windowsProcessHelper(), args: [mode], env: { ...process.env, AITERMMCP_ACL_PATH: target, AITERMMCP_ACL_KIND: kind } };
}
export function windowsPrivateDaclCommand(target: string, kind: "directory" | "file" = "directory") {
  return windowsDaclCommand("--dacl-apply", target, kind);
}
export function windowsPrivateDaclVerifyCommand(target: string, kind: "directory" | "file" = "file") {
  return windowsDaclCommand("--dacl-verify", target, kind);
}

/** Why a helper run failed: a timeout and an ACL mismatch (status 9) stay distinguishable. Never stderr or the path. */
export function windowsDaclFailure(result: SpawnSyncReturns<string | Buffer>): string {
  return `code=${result.error ? safeErrorCode(result.error) : "none"} status=${result.status ?? "none"} signal=${result.signal ?? "none"}`;
}

export function expectedHostProfiles(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv = process.env,
  release: string = os.release(),
): readonly string[] {
  if (platform === "darwin") return ["mac"];
  if (platform === "win32") return ["windows-native"];
  return env.WSL_DISTRO_NAME || /microsoft/i.test(release) ? ["wsl"] : ["server", "linux"];
}

function assertPrivatePosixStat(info: fs.Stats, expectedMode: number, label: string): void {
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1) throw new Error(`${label} is not a safe regular file`);
  if (typeof process.getuid !== "function" || info.uid !== process.getuid()) throw new Error(`${label} has an invalid owner`);
  if ((info.mode & 0o777) !== expectedMode) throw new Error(`${label} has an invalid mode`);
}

export function readBoundedFile(file: string, maxBytes: number, platform: NodeJS.Platform, requirePrivate: boolean): string {
  if (platform === "win32") {
    const before = fs.lstatSync(file);
    if (!before.isFile() || before.isSymbolicLink() || before.size > maxBytes) throw new Error("Invalid file shape/size");
    if (requirePrivate) { const command = windowsPrivateDaclVerifyCommand(file); const verified = spawnSync(command.command, command.args, { encoding: "utf8", windowsHide: true, timeout: 5000, maxBuffer: 16 * 1024, env: command.env }); if (verified.error || verified.status !== 0) throw new Error(`Invalid file DACL (${windowsDaclFailure(verified)})`); }
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK); try { const after = fs.fstatSync(fd); if (before.dev !== after.dev || before.ino !== after.ino || after.size > maxBytes) throw new Error("file was replaced during read"); return fs.readFileSync(fd, "utf8"); } finally { fs.closeSync(fd); }
  }
  const before = fs.lstatSync(file);
  if (requirePrivate) assertPrivatePosixStat(before, 0o600, "runtime store/config");
  else if (!before.isFile() || before.isSymbolicLink()) throw new Error("file is not regular");
  if (before.size > maxBytes) throw new Error("file is too large");
  const noFollow = fs.constants.O_NOFOLLOW ?? 0;
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | noFollow);
  try {
    const after = fs.fstatSync(fd);
    if (before.dev !== after.dev || before.ino !== after.ino) throw new Error("file was replaced during read");
    if (requirePrivate) assertPrivatePosixStat(after, 0o600, "runtime store/config");
    return fs.readFileSync(fd, "utf8");
  } finally { fs.closeSync(fd); }
}

export {processStartIdentity} from "./process-start.js";

export function forceKill(child: ReturnType<typeof spawn>): void {
  if (!Number.isSafeInteger(child.pid) || !child.pid) return;
  if (process.platform !== "win32") {
    try { child.kill("SIGKILL"); } catch { /* already exited */ }
    return;
  }
  // taskkill 自体の起動が混雑した Windows runner で遅れても、deadline を越えた
  // worker 本体の副作用を許さない。まず Node のハンドルから即時停止し、その後に
  // taskkill /T で worker が残した子孫だけを回収する。
  try { child.kill("SIGKILL"); } catch { /* already exited */ }
  const killer = spawn(helperExecutable("taskkill.exe"), ["/pid", String(child.pid), "/T", "/F"], {
    stdio: "ignore", windowsHide: true,
  });
  killer.once("error", () => { /* parent は上で停止済み。子孫回収失敗は記録側の固定診断へ集約する */ });
  killer.unref();
}
