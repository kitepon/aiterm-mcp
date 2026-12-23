// The POSIX socket and pane-file folder (<TMPDIR or /tmp>/claude-tmux-sockets): owner-only, never another user's folder or a link
// (SEC-300, lifecycle-state-ownership.md). A refused place is left untouched and a private one is used in the same start.
// Windows keeps its per-user temp folder unchanged.
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { currentUid } from "./state-root.js";

const LEAF = "claude-tmux-sockets";
const SUN_PATH_LIMIT = 104; // the smallest sockaddr_un.sun_path (macOS)
const refused = new Set<string>();
const swept = new Set<string>();
let madeUp: string | null = null;

const lstat = (file: string): fs.Stats | null => { try { return fs.lstatSync(file); } catch { return null; } };
const ownFolder = (st: fs.Stats): boolean => st.isDirectory() && st.uid === currentUid();

function primary(env: NodeJS.ProcessEnv): string {
  const windows = process.platform === "win32";
  return path.join(env.TMPDIR ?? (windows ? env.TEMP ?? os.tmpdir() : "/tmp"), LEAF);
}

function usablePrimary(dir: string, env: NodeJS.ProcessEnv): boolean {
  if (refused.has(dir)) return false;
  const st = lstat(dir);
  if (!st || ownFolder(st)) return true; // absent: created on first use
  // A TMPDIR the caller chose, holding the caller's own file at that name, stays and fails visibly when a terminal is opened.
  return env.TMPDIR !== undefined && st.isFile() && st.uid === currentUid();
}

function usablePrivate(base: string): boolean {
  const dir = path.join(base, LEAF);
  if (refused.has(dir) || Buffer.byteLength(path.join(dir, "claude.sock")) >= SUN_PATH_LIMIT) return false;
  return [base, dir].every(folder => { const st = lstat(folder); return !st || ownFolder(st); });
}

function privateBases(env: NodeJS.ProcessEnv): string[] {
  const home = env.HOME && path.isAbsolute(env.HOME) ? env.HOME : os.homedir();
  return [
    ...(env.XDG_RUNTIME_DIR && path.isAbsolute(env.XDG_RUNTIME_DIR) ? [path.join(env.XDG_RUNTIME_DIR, "aiterm-tmux")] : []),
    `/tmp/aiterm-tmux-${currentUid()}`,
    ...(home ? [path.join(home, ".aiterm-tmux")] : []),
  ];
}

/** Read-only: the folder this process uses now. */
export function selectSockDir(env: NodeJS.ProcessEnv = process.env): string {
  const first = primary(env);
  if (process.platform === "win32" || usablePrimary(first, env)) return first;
  const base = privateBases(env).find(usablePrivate);
  if (base) return path.join(base, LEAF);
  return path.join(madeUp ??= fs.mkdtempSync("/tmp/at-s-"), LEAF);
}

/** Make `dir` owner-only and close what an older version left readable; false when it cannot be trusted. */
function tighten(dir: string): boolean {
  const st = lstat(dir);
  if (!st || !ownFolder(st)) return false;
  try { fs.chmodSync(dir, 0o700); } catch { return false; }
  if ((fs.lstatSync(dir).mode & 0o077) !== 0) return false;
  if (swept.has(dir)) return true;
  for (const name of fs.readdirSync(dir)) {
    const file = path.join(dir, name), item = lstat(file);
    if (!item) continue;
    if (item.isSymbolicLink() || item.uid !== currentUid()) {
      try { fs.unlinkSync(file); } catch { if (lstat(file)) return false; }
    } else if (item.isFile() || item.isSocket()) {
      try { fs.chmodSync(file, 0o600); } catch { /* gone meanwhile */ }
    }
  }
  swept.add(dir);
  return true;
}

/** Create and verify the folder before anything is written into it. Returns the one to use. */
export function ensureOwnerSockDir(env: NodeJS.ProcessEnv = process.env): string {
  for (;;) {
    const dir = selectSockDir(env);
    if (process.platform === "win32") { fs.mkdirSync(dir, { recursive: true }); return dir; }
    const fallback = dir !== primary(env);
    if (fallback) {
      const base = path.dirname(dir);
      fs.mkdirSync(base, { recursive: true, mode: 0o700 });
      if (!tighten(base)) { refused.add(dir); continue; }
    }
    try { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); }
    catch (error) {
      const st = lstat(dir);
      if (!st || usablePrimary(dir, env)) throw error; // no place can be made, or the caller's own file sits there
    }
    if (tighten(dir)) return dir;
    refused.add(dir);
  }
}

/** A pane file (.log / .offset / .lastcmd / .mark): owner-only, and never written through a link or into another user's file. */
export function writePaneFile(file: string, data: string): void {
  const st = lstat(file);
  if (st && (st.isSymbolicLink() || st.uid !== currentUid())) fs.unlinkSync(file);
  else if (st && process.platform !== "win32" && (st.mode & 0o077) !== 0) fs.chmodSync(file, 0o600);
  fs.writeFileSync(file, data, { mode: 0o600 });
}
