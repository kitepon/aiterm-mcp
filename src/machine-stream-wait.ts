// A seat's waits (stream_read, completion): read again when a file of the seat changed, not on a clock.
// Contract and diagrams: docs/architecture/claude-machine-stream.md "Waiting", main-thread-waits.md "Completion waits". Measured on all three OSes: Linux reports appends to a
// directory watcher, macOS only to a watcher on the file itself, and Windows not at all for the host's open handle (so it compares sizes).
import * as fs from "node:fs";
import * as path from "node:path";
import { loadMachine } from "./state-machine.js";

const fileWatch = loadMachine(new URL("./file-watch.machine.json", import.meta.url));

/** `lost`: the watcher failed and reports nothing more. */
type DirListener = (file: string | null, lost?: boolean) => void;
/** One watcher per directory for every wait: all seats' files share one directory, and each wait is woken only by its own. */
const dirWatches = new Map<string, { watcher: fs.FSWatcher; listeners: Set<DirListener> }>();

function watchDir(dir: string, listener: DirListener): () => void {
  let entry = dirWatches.get(dir);
  if (!entry) {
    const listeners = new Set<DirListener>();
    const watcher = fs.watch(dir, (_event, file) => { for (const each of listeners) each(file === null ? null : String(file)); });
    watcher.on("error", () => { dirWatches.delete(dir); watcher.close(); for (const each of listeners) each(null, true); });
    dirWatches.set(dir, entry = { watcher, listeners });
  }
  const joined = entry;
  joined.listeners.add(listener);
  return () => {
    joined.listeners.delete(listener);
    if (joined.listeners.size || dirWatches.get(dir) !== joined) return;
    dirWatches.delete(dir);
    joined.watcher.close();
  };
}

export const fileStamp = (file: string): string => {
  try { const s = fs.statSync(file); return `${s.ino}:${s.size}:${s.mtimeMs}`; } catch { return ""; }
};
const nextTurn = () => new Promise<void>(done => setImmediate(done));

export interface FileChanges {
  /**
   * Resolves when a listed file changed since the last call returned, at `until` (performance.now(); Infinity for none), or on abort.
   * Call it after each read: a file listed for the first time returns at once, so that nothing changed before the watch is missed.
   */
  next(files: readonly (string | null | undefined)[], until: number): Promise<void>;
  close(): void;
}

/**
 * Where a file cannot be watched (Windows, a failed watcher, a directory that does not exist yet) its size and time are compared
 * every 100 ms.
 */
export function fileChanges(signal?: AbortSignal): FileChanges {
  interface Watched { mode: string; watch?: fs.FSWatcher; ino?: number; leave?: () => void; seen?: string }
  const watched = new Map<string, Watched>();
  let changed = false, resume: (() => void) | undefined, tick: NodeJS.Timeout | undefined;
  // Resumed a turn later: libuv re-arms a macOS file watcher only after its callback returned.
  const wake = () => { changed = true; if (resume) setImmediate(resume); };
  const compare = (file: string, entry: Watched) => {
    const mode = fileWatch(entry.mode, "WATCH_FAILED");
    if (!mode) return;
    entry.mode = mode;
    entry.seen = fileStamp(file);
    tick ??= setInterval(() => {
      for (const [path_, each] of watched) {
        if (each.seen === undefined) continue;
        const next = fileStamp(path_);
        if (next !== each.seen) { each.seen = next; wake(); }
      }
    }, 100);
  };
  /** True when a watcher was newly set, so the files are read again before waiting on it. */
  const watchFile = (file: string, entry: Watched): boolean => {
    if (entry.mode === "compared") return false;
    let ino: number | undefined;
    try { ino = fs.statSync(file).ino; } catch { /* gone or not created yet: the directory watcher reports it */ }
    if (entry.watch && entry.ino === ino) return false;
    entry.watch?.close();
    entry.watch = undefined;
    if (ino === undefined) return false;
    try {
      entry.watch = fs.watch(file, wake);
      entry.watch.on("error", () => { compare(file, entry); wake(); });
      entry.ino = ino;
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") compare(file, entry);
      return false;
    }
  };
  const add = (file: string): Watched => {
    const entry: Watched = { mode: "watched" };
    watched.set(file, entry);
    if (process.platform === "win32") compare(file, entry);
    else {
      const name = path.basename(file);
      try {
        entry.leave = watchDir(path.dirname(file), (changedName, lost) => {
          if (lost) compare(file, entry);
          if (changedName === null || changedName === name) wake();
        });
      } catch { compare(file, entry); }
    }
    return entry;
  };
  signal?.addEventListener("abort", wake);
  return {
    async next(files, until) {
      let fresh = false;
      for (const file of files) {
        if (!file) continue;
        let entry = watched.get(file);
        if (!entry) { entry = add(file); fresh = true; }
        if (watchFile(file, entry)) fresh = true;
      }
      // libuv registers a macOS file watcher at its next poll; two turns pass one, so a change made before that is read next.
      if (fresh) { await nextTurn(); await nextTurn(); }
      else if (!changed && !signal?.aborted) {
        let timer: NodeJS.Timeout | undefined;
        await new Promise<void>(done => {
          if (until !== Infinity) timer = setTimeout(done, Math.max(1, Math.min(until - performance.now(), 2 ** 31 - 1)));
          resume = done;
        });
        clearTimeout(timer);
        resume = undefined;
      }
      changed = false;
    },
    close() {
      resume = undefined;
      signal?.removeEventListener("abort", wake);
      for (const entry of watched.values()) { entry.watch?.close(); entry.leave?.(); entry.mode = fileWatch(entry.mode, "CLOSE") ?? entry.mode; }
      watched.clear();
      if (tick) clearInterval(tick);
    },
  };
}

/** Calls `read` now, and again each time the stream or state file changed or the deadline came, until it returns a value. */
export async function readWhenChanged<T>(streamFile: string, stateFile: string, deadline: number, read: () => T | undefined): Promise<T> {
  let answer = read();
  if (answer !== undefined) return answer;
  const changes = fileChanges();
  try {
    for (;;) {
      await changes.next([streamFile, stateFile], deadline);
      if ((answer = read()) !== undefined) return answer;
    }
  } finally { changes.close(); }
}
