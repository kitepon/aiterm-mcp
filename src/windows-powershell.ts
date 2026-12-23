// Windows PowerShell実体の唯一の解決境界。5.1／cmd fallbackを持たず、検出したpwsh自身の
// edition／majorを実行時に検証してから絶対pathを返す。
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { AitermError } from "./errors.js";
import { runtimeStateBase } from "./state-root.js";
import { powershellLiteral } from "./powershell-quote.js";
import { absolutePathEntries, helperExecutable, whereOptions } from "./windows-exec.js";

export const WINDOWS_POWERSHELL_7_COMMAND = "pwsh.exe";
export const WINDOWS_POWERSHELL_7_INSTALL = "winget install --id Microsoft.PowerShell --source winget";
export const WINDOWS_POWERSHELL_7_FIXTURE = "C:\\Program Files\\PowerShell\\7\\pwsh.exe";

export function powershellInvocation(command: string, args: string[]): string[] {
  const literal = powershellLiteral;
  const script = `& ${[command, ...args].map(literal).join(" ")}; if ($null -eq $LASTEXITCODE) { exit 1 }; exit $LASTEXITCODE`;
  return ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")];
}

export type WindowsPowerShellProbe = (command: string, args: readonly string[]) => {
  status: number | null;
  stdout?: string | null;
  signal?: NodeJS.Signals | null;
  error?: NodeJS.ErrnoException;
};

// 実体の同一性（executable・size・mtimeMs）で引く検証済みcache。実probe経路だけが使う。
export type PowerShellIdentity = { size: number; mtimeMs: number };
export type WindowsPowerShellCache = {
  locate(): string | null;
  stat(executable: string): PowerShellIdentity | null;
  read(): unknown;
  write(value: unknown): void;
};

const TRANSIENT_CODES = new Set(["ETIMEDOUT", "EAGAIN", "ENOMEM", "EMFILE", "ENFILE"]);
const PROBE_TIMEOUT_MS = 15_000;

const defaultProbe: WindowsPowerShellProbe = (command, args) => spawnSync(helperExecutable(command), [...args], {
  encoding: "utf8", timeout: PROBE_TIMEOUT_MS, maxBuffer: 16 * 1024, windowsHide: true, ...(command === "where.exe" ? whereOptions() : {}),
});
let resolvedDefault: string | null = null;

const programFilesPwsh = () => path.win32.join(process.env.ProgramFiles ?? "C:\\Program Files", "PowerShell", "7", WINDOWS_POWERSHELL_7_COMMAND);
const defaultCache: WindowsPowerShellCache = {
  locate: () => [...absolutePathEntries().map(dir => path.win32.join(dir, WINDOWS_POWERSHELL_7_COMMAND)), programFilesPwsh()]
    .find(candidate => defaultCache.stat(candidate)) ?? null,
  stat: executable => {
    try {
      const st = fs.statSync(executable);
      return st.isFile() ? { size: st.size, mtimeMs: st.mtimeMs } : null;
    } catch { return null; }
  },
  read: () => {
    try { return JSON.parse(fs.readFileSync(path.join(runtimeStateBase(), "aiterm-pwsh7.json"), "utf8")); } catch { return null; }
  },
  write: value => {
    const file = path.join(runtimeStateBase(), "aiterm-pwsh7.json");
    const temporary = `${file}.${process.pid}.tmp`;
    // runtimeStateBase() reads and never creates, and the durable home default may not exist yet.
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(temporary, JSON.stringify(value));
    fs.renameSync(temporary, file);
  },
};

export function resolveWindowsPowerShell7(
  probe: WindowsPowerShellProbe = defaultProbe,
  cache: WindowsPowerShellCache | null = probe === defaultProbe ? defaultCache : null,
): string {
  if (probe === defaultProbe && resolvedDefault !== null) return resolvedDefault;
  const candidate = cache?.locate() ?? null;
  const resolved = candidate ?? probe("where.exe", [WINDOWS_POWERSHELL_7_COMMAND]).stdout?.split(/\r?\n/u)
    .find(entry => path.win32.isAbsolute(entry)
      && path.win32.basename(entry).toLowerCase() === WINDOWS_POWERSHELL_7_COMMAND)
    ?? programFilesPwsh();
  const fail = (): never => { throw new AitermError(
    `PowerShell 7 is required. Install it through the official Microsoft route: ${WINDOWS_POWERSHELL_7_INSTALL}`,
    2,
  ); };
  const executable = resolved as string;
  const identity0 = cache?.stat(executable) ?? null;
  const cached = cache?.read() as { executable?: unknown; size?: unknown; mtimeMs?: unknown; edition?: unknown; major?: unknown } | null | undefined;
  if (identity0 && cached?.executable === executable && cached.size === identity0.size && cached.mtimeMs === identity0.mtimeMs
    && cached.edition === "Core" && Number.isInteger(cached.major) && Number(cached.major) >= 7) {
    if (probe === defaultProbe) resolvedDefault = executable;
    return executable;
  }
  const version = probe(executable, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command",
    '[ordered]@{ edition = $PSVersionTable.PSEdition; major = $PSVersionTable.PSVersion.Major } | ConvertTo-Json -Compress']);
  const transient = version.signal ? version.signal : TRANSIENT_CODES.has(version.error?.code ?? "") ? version.error?.code : null;
  if (transient) throw new AitermError(
    `The PowerShell 7 check failed temporarily (${transient}). It has not been judged as not installed. Run again after the load drops`,
    2,
  );
  let identity: { edition?: unknown; major?: unknown } | null = null;
  try { identity = JSON.parse(version.stdout?.trim() ?? ""); } catch { /* typed failure below */ }
  if (version.status !== 0 || !identity || identity.edition !== "Core"
    || !Number.isInteger(identity.major) || Number(identity.major) < 7) fail();
  if (identity0) {
    try { cache?.write({ executable, ...identity0, edition: "Core", major: Number(identity?.major) }); } catch { /* cacheは任意。解決は失敗させない */ }
  }
  if (probe === defaultProbe) resolvedDefault = executable;
  return executable;
}

export function windowsPowerShell7Command(platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? resolveWindowsPowerShell7() : WINDOWS_POWERSHELL_7_FIXTURE;
}
