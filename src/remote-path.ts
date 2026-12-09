// Terminal-side fixed path operations (remote-terminal.md R15). Runs on the terminal as the SSH user.
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { RemoteTerminalError } from "./remote-terminal.js";
import type { RemotePlatform } from "./remote.js";

export interface PathStatus { schema: "aiterm.remote-path.v1"; exists: boolean; directory: boolean; writable: boolean }

const MISSING: PathStatus = { schema: "aiterm.remote-path.v1", exists: false, directory: false, writable: false };
const denied = (code: string | undefined) => code === "EACCES" || code === "EPERM";
const notPermitted = () => new RemoteTerminalError("FOLDER_NOT_PERMITTED", "the folder cannot be used by the terminal's SSH user (privacy consent, ACL or permissions)");

// Drive-absolute with backslashes: UNC (\\server), device (\\?\), drive-relative (C:x), `/` separators and the characters
// Windows forbids in a name (a second `:` would be an alternate data stream) are refused.
// eslint-disable-next-line no-control-regex
const WINDOWS_ABSOLUTE = /^[A-Za-z]:\\[^<>:"/|?*\x00-\x1f\x7f]*$/;
export type PathSystem = "posix" | "windows";

/** The native absolute form of a terminal's system: `/...` on macOS and Linux, `X:\...` on Windows. */
export function isNativeAbsolute(value: unknown, system: PathSystem): boolean {
  if (typeof value !== "string") return false;
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f]/.test(value)) return false;
  return system === "windows" ? WINDOWS_ABSOLUTE.test(value) : path.posix.isAbsolute(value);
}

/** A launch `cwd` in the form of the terminal's system; without a known system either native form passes (the probed one is checked later). */
export function terminalCwdFits(cwd: unknown, platform?: RemotePlatform): boolean {
  if (typeof cwd !== "string") return false;
  if (platform === "windows") return isNativeAbsolute(cwd, "windows");
  return cwd.startsWith("/") || (platform === undefined && isNativeAbsolute(cwd, "windows"));
}

/** The terminal's own system by default (this code runs on the terminal); the container side names the terminal's system. */
export function checkRemotePath(value: unknown, system: PathSystem = process.platform === "win32" ? "windows" : "posix"): asserts value is string {
  if (typeof value !== "string" || !isNativeAbsolute(value, system) || Buffer.byteLength(value) > 4096)
    throw new RemoteTerminalError("PATH_INVALID", system === "windows"
      ? "path must be a drive-absolute path like C:\\folder (backslashes, no UNC, no control characters)" : "path must be an absolute path without control characters");
}

function errno(error: unknown): string | undefined { return (error as NodeJS.ErrnoException)?.code; }

/** Can this directory be listed? A privacy-protected folder (macOS TCC) refuses it with EPERM. */
function listable(dir: string): boolean {
  try { fs.opendirSync(dir).closeSync(); return true; }
  catch (error) { if (denied(errno(error))) return false; throw error; }
}

/** writable = a probe directory could actually be created and removed now. */
function writable(dir: string): boolean {
  let probe: string;
  try { probe = fs.mkdtempSync(path.join(dir, ".aiterm-write-probe-")); } catch { return false; }
  fs.rmdirSync(probe);
  return true;
}

/** missing / file / a folder the SSH user can list; refusals throw FOLDER_NOT_PERMITTED, never read as missing. */
function folderState(target: string): "missing" | "file" | "directory" {
  let stat: fs.Stats;
  try { stat = fs.statSync(target); }
  catch (error) {
    const code = errno(error);
    if (denied(code)) throw notPermitted();
    if (code !== "ENOENT" && code !== "ENOTDIR") throw new RemoteTerminalError("PATH_UNAVAILABLE", `the path cannot be inspected (${code ?? "unknown"})`);
    // An inaccessible parent must not read as a missing folder.
    for (let parent = path.dirname(target); ; parent = path.dirname(parent)) {
      let parentStat: fs.Stats | null = null;
      try { parentStat = fs.statSync(parent); } catch (e) { if (denied(errno(e))) throw notPermitted(); }
      if (parentStat) { if (parentStat.isDirectory() && !listable(parent)) throw notPermitted(); break; }
      if (parent === path.dirname(parent)) break;
    }
    return "missing";
  }
  if (!stat.isDirectory()) return "file";
  if (!listable(target)) throw notPermitted();
  return "directory";
}

export function inspectPath(target: string): PathStatus {
  checkRemotePath(target);
  const state = folderState(target);
  if (state === "missing") return MISSING;
  if (state === "file") return { schema: "aiterm.remote-path.v1", exists: true, directory: false, writable: false };
  return { schema: "aiterm.remote-path.v1", exists: true, directory: true, writable: writable(target) };
}

export interface DirListing {
  schema: "aiterm.remote-dirs.v1"; home: string; path: string; exists: boolean; directory: boolean;
  entries: { name: string }[] | null; truncated: boolean;
}

export const LIST_DIRS_MAX = 500;
// Folders every drive root has: listing them raises access errors or shows system internals, never a project.
const WINDOWS_SYSTEM_FOLDERS = new Set(["$recycle.bin", "system volume information"]);

/** Read-only folder picker listing (R15): subfolders only, no dot names, sorted, at most LIST_DIRS_MAX. */
export function listDirectories(target: string | undefined, home = os.homedir()): DirListing {
  const dir = target === undefined ? home : target;
  checkRemotePath(dir);
  const base = { schema: "aiterm.remote-dirs.v1" as const, home, path: path.resolve(dir) };
  const state = folderState(base.path);
  if (state !== "directory") return { ...base, exists: state === "file", directory: false, entries: null, truncated: false };
  let dirents: fs.Dirent[];
  try { dirents = fs.readdirSync(base.path, { withFileTypes: true }); }
  catch (error) { if (denied(errno(error))) throw notPermitted(); throw new RemoteTerminalError("PATH_UNAVAILABLE", `the folder cannot be listed (${errno(error) ?? "unknown"})`); }
  const names: string[] = [];
  for (const entry of dirents) {
    if (entry.name.startsWith(".") || (process.platform === "win32" && WINDOWS_SYSTEM_FOLDERS.has(entry.name.toLowerCase()))) continue;
    let folder = entry.isDirectory();
    if (!folder && entry.isSymbolicLink()) { try { folder = fs.statSync(path.join(base.path, entry.name)).isDirectory(); } catch { /* broken or refused link: not a folder */ } }
    if (folder) names.push(entry.name);
  }
  names.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return { ...base, exists: true, directory: true, entries: names.slice(0, LIST_DIRS_MAX).map(name => ({ name })), truncated: names.length > LIST_DIRS_MAX };
}

export function makeDirectory(target: string): PathStatus {
  checkRemotePath(target);
  try { fs.mkdirSync(target, { recursive: true }); }
  catch (error) { if (denied(errno(error))) throw notPermitted(); /* a file in the way shows in the inspection */ }
  return inspectPath(target);
}

export interface GitExcludeResult {
  schema: "aiterm.remote-git-exclude.v1";
  git: boolean;
  excluded: boolean;
  added: boolean;
}

/** A single-line gitignore pattern for .git/info/exclude (no control characters, <= 256 UTF-8 bytes). */
export function checkGitExcludePattern(value: unknown): asserts value is string {
  // eslint-disable-next-line no-control-regex
  if (typeof value !== "string" || !value.trim() || /[\x00-\x1f\x7f]/.test(value) || Buffer.byteLength(value, "utf8") > 256)
    throw new RemoteTerminalError("PATTERN_INVALID", "pattern must be a non-empty single-line gitignore pattern (at most 256 bytes)");
}

/** Resolve the enclosing git common dir (handles normal .git dirs, subdirectories, and linked worktrees with .git file + commondir), or null if non-git. */
function findGitCommonDir(startDir: string): string | null {
  for (let cur = path.resolve(startDir); ; cur = path.dirname(cur)) {
    const dotGit = path.join(cur, ".git");
    let stat: fs.Stats | null = null;
    try { stat = fs.statSync(dotGit); }
    catch (error) {
      const code = errno(error);
      if (denied(code)) throw notPermitted();
      if (code !== "ENOENT" && code !== "ENOTDIR") throw new RemoteTerminalError("PATH_UNAVAILABLE", `cannot inspect .git (${code ?? "unknown"})`);
    }
    if (stat?.isDirectory()) return dotGit;
    if (stat?.isFile()) {
      let content: string;
      try { content = fs.readFileSync(dotGit, "utf8"); }
      catch (error) { if (denied(errno(error))) throw notPermitted(); throw new RemoteTerminalError("PATH_UNAVAILABLE", `cannot read .git (${errno(error) ?? "unknown"})`); }
      const match = /^gitdir:\s*(.+)$/m.exec(content);
      if (!match) return null;
      const gitDir = path.resolve(cur, match[1].trim());
      const commonFile = path.join(gitDir, "commondir");
      try {
        if (fs.statSync(commonFile).isFile()) {
          const common = fs.readFileSync(commonFile, "utf8").trim();
          if (common) return path.resolve(gitDir, common);
        }
      } catch (error) { if (denied(errno(error))) throw notPermitted(); }
      return gitDir;
    }
    const parent = path.dirname(cur);
    if (parent === cur) return null;
  }
}

/** Idempotently append `pattern` to <gitCommonDir>/info/exclude (never .gitignore). Non-git directories succeed with git:false, excluded:false. */
export function ensureGitExclude(target: string, pattern: string): GitExcludeResult {
  checkRemotePath(target);
  checkGitExcludePattern(pattern);
  const state = folderState(target);
  if (state !== "directory") throw new RemoteTerminalError("PATH_UNAVAILABLE", "path is not an existing directory");
  const gitCommonDir = findGitCommonDir(target);
  if (!gitCommonDir) return { schema: "aiterm.remote-git-exclude.v1", git: false, excluded: false, added: false };
  const excludePath = path.join(gitCommonDir, "info", "exclude");
  try {
    fs.mkdirSync(path.dirname(excludePath), { recursive: true });
    let existing = "";
    try { existing = fs.readFileSync(excludePath, "utf8"); }
    catch (error) { if (errno(error) !== "ENOENT") throw error; }
    if (existing.split(/\r?\n/).includes(pattern))
      return { schema: "aiterm.remote-git-exclude.v1", git: true, excluded: true, added: false };
    const prefix = existing.length > 0 && !existing.endsWith("\n") ? "\n" : "";
    fs.appendFileSync(excludePath, `${prefix}${pattern}\n`, "utf8");
    return { schema: "aiterm.remote-git-exclude.v1", git: true, excluded: true, added: true };
  } catch (error) {
    if (denied(errno(error))) throw notPermitted();
    throw new RemoteTerminalError("PATH_UNAVAILABLE", `cannot update git exclude (${errno(error) ?? "unknown"})`);
  }
}
