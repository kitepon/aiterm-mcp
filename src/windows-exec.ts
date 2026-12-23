// Where a helper program comes from on Windows (SEC-299). CreateProcess and where.exe look in the current directory before PATH, and an MCP
// server started inside an opened project folder has that folder as its working directory: a bare name would run a file planted there.
// A helper is therefore found only in trusted system folders or in PATH entries that are absolute; never in the working directory, in an empty,
// `.`, relative or drive-relative entry. The answer is always an absolute path: a helper that is not installed gives the usual place of
// it, which does not exist, so the caller meets its ordinary "not available" failure (ENOENT) and never a bare-name start.
import * as fs from "node:fs";
import * as path from "node:path";

const WIN = path.win32;
const EXECUTABLE_EXTENSIONS = [".exe", ".com", ".cmd", ".bat"];
const ABSOLUTE_ENTRY = /^(?:[A-Za-z]:[\\/]|\\\\[^\\/])/u;

// An app execution alias (winget and Store pwsh under WindowsApps) cannot be followed by stat, yet CreateProcess starts it: lstat sees a link.
const isFile = (file: string): boolean => {
  try { return fs.statSync(file).isFile(); }
  catch { try { return fs.lstatSync(file).isSymbolicLink(); } catch { return false; } }
};

/** The PATH entries that name one folder unambiguously. */
export function absolutePathEntries(env: NodeJS.ProcessEnv = process.env): string[] {
  const raw = env.Path ?? env.PATH ?? "";
  return raw.split(";").map(entry => entry.trim().replace(/^"(.*)"$/u, "$1"))
    .filter(entry => entry !== "" && ABSOLUTE_ENTRY.test(entry) && WIN.isAbsolute(entry));
}

/** Trusted folders first (the system, Program Files, WinGet links), then the absolute PATH entries. */
export function trustedHelperFolders(env: NodeJS.ProcessEnv = process.env): string[] {
  const system = env.SystemRoot ?? env.windir ?? "C:\\Windows";
  const programFiles = env.ProgramFiles ?? "C:\\Program Files";
  const folders = [
    WIN.join(system, "System32"), WIN.join(system, "System32", "OpenSSH"), WIN.join(system, "System32", "WindowsPowerShell", "v1.0"), system,
    WIN.join(programFiles, "PowerShell", "7"), WIN.join(programFiles, "WinGet", "Links"),
    ...(env.LOCALAPPDATA ? [WIN.join(env.LOCALAPPDATA, "Microsoft", "WinGet", "Links")] : []),
    ...absolutePathEntries(env),
  ];
  return [...new Set(folders.filter(folder => ABSOLUTE_ENTRY.test(folder)))];
}

/** Spawn options for where.exe: it lists the working directory first and follows relative PATH entries, so it gets neither. */
export function whereOptions(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): { cwd?: string; env?: NodeJS.ProcessEnv } {
  if (platform !== "win32") return {};
  const child = Object.fromEntries(Object.entries(env).filter(([key]) => !/^path$/iu.test(key)));
  return { cwd: WIN.join(env.SystemRoot ?? env.windir ?? "C:\\Windows", "System32"), env: { ...child, Path: absolutePathEntries(env).join(";") } };
}

/** The absolute path of the helper `name` ("ssh", "where.exe", "taskkill"), or null when no trusted folder holds it. */
export function resolveWindowsHelper(name: string, env: NodeJS.ProcessEnv = process.env, exists: (file: string) => boolean = isFile): string | null {
  if (WIN.isAbsolute(name)) return exists(name) ? name : null; // an absolute name chosen by the caller or the user
  if (/[\\/]/u.test(name)) return null; // a relative path (.\x.exe, sub\x.exe) is searched nowhere
  const names = /\.[A-Za-z0-9]+$/u.test(name) ? [name] : EXECUTABLE_EXTENSIONS.map(extension => name + extension);
  for (const folder of trustedHelperFolders(env)) for (const candidate of names) {
    const file = WIN.join(folder, candidate);
    if (exists(file)) return file;
  }
  return null;
}

/**
 * The program to start for the helper `name`. Everywhere but Windows this is the name itself (the platform looks it up as before).
 * On Windows it is an absolute path: the resolved one, or the system folder's own place for it when it is not installed.
 */
export function helperExecutable(name: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, exists?: (file: string) => boolean): string {
  if (platform !== "win32") return name;
  const found = resolveWindowsHelper(name, env, exists);
  if (found) return found;
  const base = /\.[A-Za-z0-9]+$/u.test(name) || WIN.isAbsolute(name) ? name : `${name}.exe`;
  return WIN.isAbsolute(base) ? base : WIN.join(env.SystemRoot ?? env.windir ?? "C:\\Windows", "System32", base);
}
