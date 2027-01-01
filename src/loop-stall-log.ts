// One stderr line when the main thread stood still (main-thread-waits.md "Stall line"): the next cause search starts from it.
// Only tool names, session names and times; never arguments, paths or text.
const TICK_MS = 100, LATE_MS = 500, SHOWN = 8;
type Call = { name: string; session: string | null; began: number };

export function watchLoopStalls(write: (line: string) => void = line => { process.stderr.write(line); }) {
  const open = new Set<Call>();
  // Calls that ended since the last tick: a call that itself held the thread has ended before the late tick runs.
  let ended: Call[] = [], timer: NodeJS.Timeout | undefined, last = 0;
  const tick = () => {
    const now = performance.now(), late = Math.round(now - last - TICK_MS);
    last = now;
    if (late >= LATE_MS) {
      const running = [...open, ...ended].sort((a, b) => b.began - a.began).slice(0, SHOWN)
        .map(call => [call.name, ...(call.session ? [call.session] : []), Math.round(now - call.began)].join(":"));
      write(`aiterm: loop stall start=${new Date(Date.now() - late).toISOString()} ms=${late} running=${running.join(",") || "-"}\n`);
    }
    ended = [];
  };
  return {
    /** Notes one tool call; the returned function ends it. */
    note(name: unknown, session: unknown): () => void {
      const word = (value: unknown) => typeof value === "string" && /^[A-Za-z0-9_.-]{1,64}$/.test(value) ? value : null;
      const call = { name: word(name) ?? "unknown", session: word(session), began: performance.now() };
      open.add(call);
      return () => { if (open.delete(call) && timer) ended.push(call); };
    },
    start() {
      if (timer) return;
      last = performance.now();
      timer = setInterval(tick, TICK_MS);
      timer.unref();
    },
    stop() { clearInterval(timer); timer = undefined; ended = []; },
  };
}
