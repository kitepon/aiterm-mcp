// A machine seat's stream_read wait (Claude, Codex and ACP): read again when the seat's stream or state file changed, not on a clock.
// Contract and diagrams: docs/architecture/claude-machine-stream.md "Waiting". Measured on all three OSes: Linux reports appends to a
// directory watcher, macOS only to a watcher on the file itself, and Windows not at all for the host's open handle (so it compares sizes).
import * as fs from "node:fs";
import * as path from "node:path";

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

const stamp = (file: string): string => {
  try { const s = fs.statSync(file); return `${s.ino}:${s.size}:${s.mtimeMs}`; } catch { return ""; }
};
const nextTurn = () => new Promise<void>(done => setImmediate(done));

/**
 * Calls `read` now, and again each time the stream or state file changed or the deadline came, until it returns a value
 * (`read` decides by the deadline itself). Where a file cannot be watched (Windows, a failed watcher) the size and time of both
 * files are compared every 100 ms, and they are read only when one differs.
 */
export async function readWhenChanged<T>(streamFile: string, stateFile: string, deadline: number, read: () => T | undefined): Promise<T> {
  let answer = read();
  if (answer !== undefined) return answer;
  const names = [path.basename(streamFile), path.basename(stateFile)];
  let changed = false, resume: (() => void) | undefined;
  let streamWatch: fs.FSWatcher | undefined, leaveDir: (() => void) | undefined, tick: NodeJS.Timeout | undefined;
  // Resumed a turn later: libuv re-arms a macOS file watcher only after its callback returned.
  const wake = () => { changed = true; if (resume) setImmediate(resume); };
  const compare = () => {
    if (tick) return;
    const now = () => `${stamp(streamFile)} ${stamp(stateFile)}`;
    let seen = now();
    tick = setInterval(() => { const next = now(); if (next !== seen) { seen = next; wake(); } }, 100);
  };
  /** True when the watcher was newly set, so the files are read again before waiting on it. */
  const watchStream = (): boolean => {
    if (streamWatch || tick) return false;
    try {
      streamWatch = fs.watch(streamFile, wake);
      streamWatch.on("error", () => { compare(); wake(); });
      return true;
    } catch (error) {
      // Not created yet: the directory watcher reports its creation.
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") compare();
      return false;
    }
  };
  try {
    if (process.platform === "win32") compare();
    else {
      try {
        leaveDir = watchDir(path.dirname(streamFile), (file, lost) => {
          if (lost) compare();
          if (file === null || names.includes(file)) wake();
        });
      } catch { compare(); }
      watchStream();
    }
    for (;;) {
      // libuv registers a macOS file watcher at its next poll; two turns pass one, so a change made before that is read below.
      await nextTurn(); await nextTurn();
      for (;;) {
        changed = false;
        if ((answer = read()) !== undefined) return answer;
        if (watchStream()) break;
        if (!changed) await new Promise<void>(done => {
          const timer = setTimeout(done, Math.max(1, deadline - performance.now()));
          resume = () => { clearTimeout(timer); done(); };
        });
        resume = undefined;
      }
    }
  } finally {
    resume = undefined;
    streamWatch?.close();
    leaveDir?.();
    if (tick) clearInterval(tick);
  }
}
