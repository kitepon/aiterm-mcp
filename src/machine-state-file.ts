// The machine hosts' state file, replaced atomically while observers in other processes read it.
import * as fs from "node:fs";

/** Windows refuses to replace a file that another process has open: the rename waits for that reader to close. */
const HELD_BY_A_READER = new Set(["EPERM", "EACCES", "EBUSY"]);
/** A read lasts milliseconds; a refusal that outlives this is a real permission fault and is thrown. */
const READER_WAIT_MS = 10_000;

export function writeMachineStateFile(file: string, state: unknown, stream: string): void {
  const temporary = `${file}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(state), { mode: 0o600 });
  const until = Date.now() + READER_WAIT_MS;
  // Synchronous on purpose: the host lists a pending request here before its line reaches the stream (N102).
  for (;;) {
    try { fs.renameSync(temporary, file); break; }
    catch (error) {
      if (process.platform !== "win32" || !HELD_BY_A_READER.has((error as NodeJS.ErrnoException).code ?? "") || Date.now() >= until) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    }
  }
  // A close removes the stream first, while the host is still ending: its late state must not stay behind.
  if (!fs.existsSync(stream)) fs.rmSync(file, { force: true });
}
