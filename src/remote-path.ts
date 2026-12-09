// Terminal-side fixed path operations (remote-terminal.md R15). Runs on the terminal as the SSH user.
import { spawnSync } from "node:child_process";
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

export interface WorkspaceRootStatus {
  schema: "aiterm.remote-workspace-root.v1";
  exists: boolean;
  directory: boolean;
  writable: boolean;
}

export interface BotDirProvisionResult {
  schema: "aiterm.remote-bot-dir.v1";
  workspaceRoot: string;
  botDir: string;
  sharedDir: string;
  created: boolean;
  gitInitialized: boolean;
}

const BOT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** Safe single-segment bot identifier (prevents path traversal across POSIX and Windows). */
export function checkBotId(value: unknown): asserts value is string {
  if (typeof value !== "string" || !BOT_ID_RE.test(value) || value === "." || value === "..")
    throw new RemoteTerminalError("BOT_ID_INVALID", "botId must be a single safe segment ([A-Za-z0-9][A-Za-z0-9._-]{0,63})");
}

/** Walk `target` and every ancestor for a `.git` entry (dir, file, or symlink); refuse with FOLDER_INSIDE_GIT_REPO. */
function assertNotInsideGitRepo(target: string): void {
  for (let cur = path.resolve(target); ; cur = path.dirname(cur)) {
    const dotGit = path.join(cur, ".git");
    let found = false;
    try { fs.lstatSync(dotGit); found = true; }
    catch (error) {
      const code = errno(error);
      if (denied(code)) throw notPermitted();
      if (code !== "ENOENT" && code !== "ENOTDIR")
        throw new RemoteTerminalError("PATH_UNAVAILABLE", `cannot inspect .git (${code ?? "unknown"})`);
    }
    if (found)
      throw new RemoteTerminalError("FOLDER_INSIDE_GIT_REPO", `workspace root lies inside an existing Git repository (${cur})`);
    const parent = path.dirname(cur);
    if (parent === cur) return;
  }
}

/** Verify workspaceRoot is outside any Git working tree and report its path status. */
export function checkWorkspaceRoot(target: string): WorkspaceRootStatus {
  checkRemotePath(target);
  assertNotInsideGitRepo(target);
  const status = inspectPath(target);
  return { schema: "aiterm.remote-workspace-root.v1", exists: status.exists, directory: status.directory, writable: status.writable };
}

const BOT_SUBDIRS = ["docs", "work", "environment", path.join("assets", "character-sheet")] as const;

/** Guard workspaceRoot against .git ancestors, idempotently create <workspaceRoot>/bots/<botId>/{...} + shared/, and run standalone `git init -q` in bots/<botId>. */
export function provisionBotDir(workspaceRoot: string, botId: string): BotDirProvisionResult {
  checkRemotePath(workspaceRoot);
  checkBotId(botId);
  assertNotInsideGitRepo(workspaceRoot);
  const resolvedRoot = path.resolve(workspaceRoot);
  const botDir = path.join(resolvedRoot, "bots", botId);
  const sharedDir = path.join(resolvedRoot, "shared");
  let existed = false;
  try { existed = fs.statSync(botDir).isDirectory(); }
  catch (error) {
    const code = errno(error);
    if (denied(code)) throw notPermitted();
    if (code !== "ENOENT" && code !== "ENOTDIR")
      throw new RemoteTerminalError("PATH_UNAVAILABLE", `cannot inspect bot directory (${code ?? "unknown"})`);
  }
  try {
    for (const sub of BOT_SUBDIRS) fs.mkdirSync(path.join(botDir, sub), { recursive: true });
    fs.mkdirSync(sharedDir, { recursive: true });
  } catch (error) {
    if (denied(errno(error))) throw notPermitted();
    throw new RemoteTerminalError("PATH_UNAVAILABLE", `cannot create bot workspace (${errno(error) ?? "unknown"})`);
  }
  let gitInitialized = false;
  const botGit = path.join(botDir, ".git");
  let hasGit = false;
  try { fs.lstatSync(botGit); hasGit = true; }
  catch (error) {
    const code = errno(error);
    if (denied(code)) throw notPermitted();
    if (code !== "ENOENT") throw new RemoteTerminalError("PATH_UNAVAILABLE", `cannot inspect bot .git (${code ?? "unknown"})`);
  }
  if (!hasGit) {
    const init = spawnSync("git", ["init", "-q"], { cwd: botDir, stdio: "pipe", encoding: "utf8" });
    if (init.error || init.status !== 0) {
      const detail = init.error?.message || (init.stderr || init.stdout || "").trim() || `exit ${init.status}`;
      throw new RemoteTerminalError("GIT_INIT_FAILED", `git init -q failed in ${botDir}: ${detail}`);
    }
    gitInitialized = true;
  }
  return { schema: "aiterm.remote-bot-dir.v1", workspaceRoot: resolvedRoot, botDir, sharedDir, created: !existed, gitInitialized };
}
