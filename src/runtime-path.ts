// a535: a seat's hooks must not name the versioned runtime folder. On Windows `runtime\current` is a junction and node resolves it to
// `runtime\<name>`; the update deleted that folder while the seat still ran, so its Stop hook failed (Anis, fox, 11-28).
// POSIX: the folders are immutable and `runtime/active` is the one symlink an update repoints (rename(2)); an older Aiterm's `runtime/current` is a real directory that stays.
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { agentsDir } from "./agent-shared.js";
import { readRuntimeProcesses } from "./process-runtime.js";

const VERSIONED = /^(.*[\\/]\.aiterm[\\/]runtime)([\\/])(aiterm-runtime-[^\\/]+|current)([\\/].*)$/u;

/** The same file through the stable link (POSIX `active`, else the legacy `current`; Windows `current`), so a hook follows the active runtime; unchanged when it is no runtime path or the link lacks the file. */
export function stableRuntimePath(file: string, exists: (file: string) => boolean = fs.existsSync): string {
  const match = VERSIONED.exec(file);
  if (!match) return file;
  const [, root, sep, dir, rest] = match;
  const links = sep === "/" ? (dir === "current" ? ["active"] : ["active", "current"]) : (dir === "current" ? [] : ["current"]);
  for (const link of links) { const through = `${root}${sep}${link}${rest}`; if (exists(through)) return through; }
  return file;
}

/** Rewrite the hook commands of a saved claude settings file to stable-link paths (a hibernated seat resumes with it). Best effort: false when nothing changed. */
export function stabilizeClaudeSettingsHooks(file: string): boolean {
  try {
    const settings = JSON.parse(fs.readFileSync(file, "utf8"));
    let changed = false;
    const fix = (value: unknown): unknown => {
      if (typeof value === "string") {
        const next = value.replace(/'([^']*[\\/]\.aiterm[\\/]runtime[\\/](?:aiterm-runtime-|current[\\/])[^']*)'/gu, (whole, p: string) => { const s = stableRuntimePath(p); return s === p ? whole : `'${s}'`; });
        if (next !== value) changed = true;
        return next;
      }
      if (Array.isArray(value)) return value.map(fix);
      if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fix(v)]));
      return value;
    };
    const next = fix(settings.hooks);
    if (!changed) return false;
    fs.writeFileSync(file, JSON.stringify({ ...settings, hooks: next }, null, 2) + "\n", { mode: 0o600 });
    return true;
  } catch { return false; }
}

export interface PruneResult { schema: "aiterm.runtime-prune.v1"; removed: string[]; kept: { dir: string; reason: string }[] }
export interface PruneOptions {
  /** Default: not Windows. POSIX keeps what it cannot prove idle (an unlink of a used file succeeds there), Windows lets a held folder refuse the delete. */
  posix?: boolean;
  /** The process table; default the real one. */
  processes?: () => { pid: number; command: string }[];
}
const KEEP_NEWEST = 3;

/**
 * Delete the runtime folders nothing needs: not the active/current/previous target, not one a saved claude settings file still names (a live or hibernated seat's hooks).
 * POSIX also keeps the newest `KEEP_NEWEST` folders by ctime and any folder a running process's command line names, and removes NOTHING when the active link, the
 * process table or the seats' settings cannot be read completely. An older Aiterm's real `current`/`previous` directories are not `aiterm-runtime-*` and are never touched.
 * Windows: a folder in use stays because the delete fails and is ignored.
 */
export function pruneRuntimes(root = path.join(os.homedir(), ".aiterm", "runtime"), agents = agentsDir(), options: PruneOptions = {}): PruneResult {
  const posix = options.posix ?? process.platform !== "win32";
  const result: PruneResult = { schema: "aiterm.runtime-prune.v1", removed: [], kept: [] };
  const real = (link: string) => { try { return fs.realpathSync(link); } catch { return null; } };
  const active = new Set([real(path.join(root, "current")), real(path.join(root, "previous"))]);
  let unreadable = false; // POSIX: an incomplete read of what is in use means nothing can be proven unused
  if (posix) { const target = real(path.join(root, "active")); if (target) active.add(target); else unreadable = true; }
  let named = "";
  try {
    for (const name of fs.readdirSync(agents)) if (name.endsWith(".claude-settings.json")) {
      try { named += fs.readFileSync(path.join(agents, name), "utf8"); } catch { unreadable = true; }
    }
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") unreadable = true; /* no agents dir: no seat names a folder */ }
  let commands: string[] = [];
  if (posix) {
    try {
      const rows = (options.processes ?? readRuntimeProcesses)();
      if (rows.some(row => row.pid === process.pid)) commands = rows.map(row => row.command); else unreadable = true; // a table without this very process is partial
    } catch { unreadable = true; }
  } else unreadable = false;
  const entries = fs.readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory() && entry.name.startsWith("aiterm-runtime-"));
  const newest = new Set(posix ? entries.map(entry => ({ name: entry.name, ctime: fs.statSync(path.join(root, entry.name)).ctimeMs }))
    .sort((a, b) => b.ctime - a.ctime).slice(0, KEEP_NEWEST).map(entry => entry.name) : []);
  const roots = [root, real(root)].filter((value): value is string => !!value);
  for (const entry of entries) {
    const dir = path.join(root, entry.name);
    if (active.has(real(dir))) { result.kept.push({ dir: entry.name, reason: "active" }); continue; }
    if (named.includes(entry.name)) { result.kept.push({ dir: entry.name, reason: "named_by_seat_settings" }); continue; }
    if (posix) {
      if (unreadable) { result.kept.push({ dir: entry.name, reason: "state_unreadable" }); continue; }
      if (newest.has(entry.name)) { result.kept.push({ dir: entry.name, reason: "recent" }); continue; }
      if (commands.some(command => roots.some(r => command.includes(path.join(r, entry.name) + path.sep) || command.endsWith(path.join(r, entry.name))))) { result.kept.push({ dir: entry.name, reason: "in_use_process" }); continue; }
    }
    try { fs.rmSync(dir, { recursive: true, force: true }); result.removed.push(entry.name); } catch { result.kept.push({ dir: entry.name, reason: "in_use" }); }
  }
  return result;
}
