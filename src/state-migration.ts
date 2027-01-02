// One-time whole-root migration of the pre-0.70.184 state root (os.tmpdir()) to the durable default.
// docs/architecture/lifecycle-state-ownership.md "State-root migration". Until <newRoot>/.migrated-from/<hash of that root> exists, a legacy root is the only source of truth for its own records.
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { migratedFromMarker, pinStateBase, runtimeStateBase, stateBasePinned, type DefaultStateRoots, ownedPrivately, usableLegacyRoot } from "./state-root.js";
import { loadMachine } from "./state-machine.js";

const migrationState = loadMachine(new URL("./agent-state-migration.machine.json", import.meta.url));

const DELIVERY_DIRECTORIES = ["parent-deliveries", "claude-parent-deliveries", "cursor-parent-deliveries"];
const PREFIXES = ["", "remote-"];
// The path fields of *.agent.json that point into the agents directory. *.resume.json is never rewritten: its digest is pinned by *.lifecycle.json.
const AGENTS_DIR_FIELDS = ["event_file", "claude_settings", "result_file", "claude_caller_prompt_file", "claude_caller_mcp_file", "codex_caller_prompt_file",
  "codex_caller_mcp_file", "cursor_caller_prompt_file", "cursor_caller_mcp_dir", "grok_caller_prompt_file", "grok_caller_mcp_file", "antigravity_caller_mcp_dir"] as const;
const PROBE_COOLDOWN_MS = 8_000;
const RESIDENCY_REFRESH_MS = 15_000; // as the delivery owner's heartbeat
const FRESH_MS = 60_000;
const LOCK_WAIT_MS = 30_000;

/** The live reads the quiescence check needs. core installs them: importing tmux-runtime here would fix its socket directory
 * as soon as agent-shared loads. A process without them never migrates. */
export interface MigrationProbes {
  listSessions: () => { code: number; stdout: string; stderr: string };
  identities: (pids: number[]) => { pid: number; started_identity: string | null }[];
}
let probes: MigrationProbes | null = null;
export function setMigrationProbes(installed: MigrationProbes): void { probes = installed; }

const codeOf = (error: unknown) => (error as NodeJS.ErrnoException).code;
const log = (line: string) => { process.stderr.write(`aiterm: state migration: ${line}\n`); };

function entries(directory: string): fs.Dirent[] {
  try { return fs.readdirSync(directory, { withFileTypes: true }); }
  catch (error) { if (codeOf(error) === "ENOENT" || codeOf(error) === "ENOTDIR") return []; throw error; }
}

function readJson(file: string): any {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; }
}

function pidExists(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return codeOf(error) === "EPERM"; }
}

/** The recorded process itself, not a later one that was given the same pid. A start time that cannot be read counts as alive. */
function sameProcess(pid: number, started: unknown): boolean {
  if (!pidExists(pid)) return false;
  const actual = probes!.identities([pid]).find(row => row.pid === pid)?.started_identity;
  return typeof started !== "string" || !actual || actual === started;
}

/** `ps` prints start times in the reader's TZ, and the clients sharing the migration lock may differ: both sides use UTC. */
function inUtc<T>(read: () => T): T {
  const tz = process.env.TZ;
  process.env.TZ = "UTC";
  try { return read(); }
  finally { if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz; }
}

const mtimeFresh = (file: string) => { try { return Date.now() - fs.statSync(file).mtimeMs < FRESH_MS; } catch { return false; } };

/** "absent": no such file. "live": a holder is running, or the file cannot be read for any other reason (fails closed). "stale": its holder is gone. */
function lockState(file: string): "live" | "absent" | "stale" {
  let text: string;
  try { text = fs.readFileSync(file, "utf8"); } catch (error) { return codeOf(error) === "ENOENT" ? "absent" : "live"; }
  return lockTextHeld(text) ? "live" : "stale";
}
const lockIsLive = (file: string): boolean => lockState(file) === "live";

function lockTextHeld(text: string): boolean {
  let value: any = null;
  try { value = JSON.parse(text); } catch { /* a bare pid */ }
  const pid = typeof value === "object" && value ? Number(value.pid) : Number.parseInt(text, 10);
  // A lock recorded before this boot is held by nobody (remote-terminal forward keepers record the boot time).
  if (typeof value?.boot === "number" && Math.abs(value.boot - (Date.now() / 1000 - os.uptime())) > 60 && !pidExists(pid)) return false;
  // Only the migration lock records started_identity: a later process given the same pid does not hold it.
  if (probes && typeof value?.started_identity === "string") {
    try { return inUtc(() => sameProcess(pid, value.started_identity)); } catch { /* unreadable: the pid decides */ }
  }
  return pidExists(pid);
}

function ownerIsLive(directory: string): boolean {
  const file = path.join(directory, "owner.json");
  const owner = readJson(file);
  if (!owner) return mtimeFresh(directory); // being set up
  if (owner.closed !== false) return false;
  return mtimeFresh(path.join(directory, "alive")) || sameProcess(Number(owner.pid), owner.started_identity);
}

/** Why the old root is still in use, or null when nothing lives on it. Anything that cannot be read is "in use". */
const reported = new Set<string>();
export function legacyRootBusy(legacyRoot: string): string | null {
  try {
    if (!probes) return "the terminal session list cannot be read";
    const listed = probes.listSessions();
    if (listed.code !== 0 && !/no server running|No such file or directory/i.test(listed.stderr)) return "the terminal session list cannot be read";
    if (listed.code === 0 && listed.stdout.trim() !== "") return "terminal sessions are running";
    for (const prefix of PREFIXES) for (const directory of DELIVERY_DIRECTORIES) {
      const active = path.join(legacyRoot, prefix + directory, "active");
      for (const owner of entries(active)) if (owner.isDirectory() && ownerIsLive(path.join(active, owner.name))) return "a parent delivery owner is running";
    }
    const walk = (directory: string): string | null => {
      for (const item of entries(directory)) {
        const file = path.join(directory, item.name);
        if (item.isDirectory()) { const found = walk(file); if (found) return found; continue; }
        const st = lstatOrNull(file);
        if (!st || !ownedPrivately(st)) continue; // another user's or a linked entry is not ours and never holds the old root
        if (item.name.endsWith(".lock") && lockIsLive(file)) return `a lock is held (${item.name})`;
        if (/^terminal-forward-.+\.launch$/.test(item.name)) {
          let until = 0;
          try { until = Number(fs.readFileSync(file, "utf8")); } catch { /* gone */ }
          if (until > Date.now()) return "a terminal launch is in flight";
        }
        if (item.name.endsWith(".idle-clock.json")) {
          const owner = readJson(file)?.owner;
          if (owner && sameProcess(Number(owner.pid), owner.started_identity)) return "an idle clock is sleeping";
        }
      }
      return null;
    };
    return walk(legacyRoot);
  } catch (error) {
    const reason = `the old state cannot be checked (${codeOf(error) ?? (error as Error).message})`;
    if (!reported.has(reason)) { reported.add(reason); log(`${reason}: staying on ${legacyRoot}`); }
    return reason;
  }
}

/** A step of the migration or of the lock wait: the yielded number is how long to pause, 0 only lets the event loop run. The same code
 * runs blocking (CLIs, ensureStateRoot) or without stopping the MCP server's ping and tools/list (startup). */
type Work<T> = Generator<number, T, void>;

// A step that throws or is abandoned still runs the generator's finally blocks (the reaper's doorway entries, the staging park).
function runSync<T>(work: Work<T>): T {
  const pause = new Int32Array(new SharedArrayBuffer(4));
  try {
    for (;;) {
      const step = work.next();
      if (step.done) return step.value;
      if (step.value > 0) Atomics.wait(pause, 0, 0, step.value);
    }
  } finally { work.return(undefined as never); }
}

async function runAsync<T>(work: Work<T>): Promise<T> {
  try {
    for (;;) {
      const step = work.next();
      if (step.done) return step.value;
      await new Promise<void>(resolve => { if (step.value > 0) setTimeout(resolve, step.value); else setImmediate(resolve); });
    }
  } finally { work.return(undefined as never); }
}

const YIELD_EVERY = 100;
// A filesystem that cannot hard link (or crosses devices) gets a copy instead.
const LINK_FALLBACK = new Set(["EXDEV", "EMLINK", "EPERM", "ENOTSUP", "ENOSYS", "EINVAL"]);

function lstatOrNull(file: string): fs.Stats | null {
  try { return fs.lstatSync(file); }
  catch (error) { if (codeOf(error) === "ENOENT" || codeOf(error) === "ENOTDIR") return null; throw error; }
}

/** Stages a file nothing rewrites: a hard link on the same filesystem, else a copy that a resumed migration recognises by size and time. */
function stageFile(source: string, target: string): void {
  const from = fs.lstatSync(source), to = lstatOrNull(target);
  if (to?.isFile()) {
    if (to.dev === from.dev && to.ino === from.ino) return;
    if (to.dev !== from.dev && to.size === from.size && Math.abs(to.mtimeMs - from.mtimeMs) < 1) return;
  }
  if (to) fs.rmSync(target, { recursive: true, force: true });
  try { fs.linkSync(source, target); return; }
  catch (error) { if (!LINK_FALLBACK.has(codeOf(error)!)) throw error; }
  const temp = `${target}.${process.pid}.tmp`;
  fs.copyFileSync(source, temp, fs.constants.COPYFILE_FICLONE);
  fs.utimesSync(temp, from.atime, from.mtime);
  fs.renameSync(temp, target);
}

/**
 * Stages the tree into `to`, which may hold what a killed attempt left: what the old root no longer has is removed, and every
 * file that is rewritten (seat records, delivery records, the terminal seat map) is written fresh, never linked.
 * One unreadable or corrupt file is skipped and named, every other failure is fatal. Returns the number skipped.
 */
function* copyTree(from: string, to: string, legacyRoot: string, newRoot: string, count: { files: number }, top = true, delivery = false): Work<number> {
  let skipped = 0;
  const skip = (file: string, why: string) => { skipped++; log(`skipped ${file} (${why})`); };
  const existing = lstatOrNull(to);
  if (existing && !existing.isDirectory()) fs.rmSync(to, { force: true });
  if (!existing?.isDirectory()) fs.mkdirSync(to, { mode: 0o700 });
  let items: fs.Dirent[] = [];
  try { items = entries(from); }
  catch (error) { if (codeOf(error) !== "EACCES" && codeOf(error) !== "EPERM") throw error; skip(from, codeOf(error)!); }
  items = items.filter(({ name }) => !(name.endsWith(".lock") || name.endsWith(".tmp") || name.startsWith("idle-start-") || (top && name === "remote")));
  const wanted = new Set(items.map(item => item.name));
  for (const stale of entries(to)) if (!wanted.has(stale.name)) fs.rmSync(path.join(to, stale.name), { recursive: true, force: true });
  for (const item of items) {
    const name = item.name, source = path.join(from, name), target = path.join(to, name);
    if (++count.files % YIELD_EVERY === 0) yield 0;
    try {
      const origin = fs.lstatSync(source);
      // A link or an entry of another user (or one others may write) is not imported; the old root is then kept.
      if (origin.isSymbolicLink()) { fs.rmSync(target, { recursive: true, force: true }); skip(source, "symbolic link"); }
      else if (!ownedPrivately(origin)) { fs.rmSync(target, { recursive: true, force: true }); skip(source, "not this user's alone"); }
      else if (item.isDirectory()) skipped += yield* copyTree(source, target, legacyRoot, newRoot, count, false, delivery || (top && name.endsWith("parent-deliveries")));
      else if (!item.isFile()) continue;
      else if (name.endsWith(".agent.json")) {
        fs.rmSync(target, { recursive: true, force: true });
        const value = JSON.parse(fs.readFileSync(source, "utf8")) as Record<string, unknown>;
        if (!value || typeof value !== "object" || Array.isArray(value)) { skip(source, "not a JSON object"); continue; }
        const before = path.join(legacyRoot, "agents") + path.sep, after = path.join(newRoot, "agents") + path.sep;
        for (const field of AGENTS_DIR_FIELDS) {
          const current = value[field];
          if (typeof current === "string" && current.startsWith(before)) value[field] = after + current.slice(before.length);
        }
        replaceFile(target, JSON.stringify(value));
      } else if ((delivery && name.endsWith(".json")) || (top && name === "terminal-seats.json")) replaceFile(target, fs.readFileSync(source));
      else { stageFile(source, target); if (process.platform !== "win32") fs.chmodSync(target, 0o600); }
    } catch (error) {
      // Only the source vanishing under a live legacy root is a concurrent deletion; a missing target means our own staging was removed.
      if (codeOf(error) === "ENOENT" && lstatOrNull(source) === null && lstatOrNull(legacyRoot)?.isDirectory() === true) { fs.rmSync(target, { recursive: true, force: true }); continue; }
      if (error instanceof SyntaxError) skip(source, "not valid JSON");
      else if (codeOf(error) === "EACCES" || codeOf(error) === "EPERM") skip(source, codeOf(error)!);
      else throw error;
    }
  }
  return skipped;
}

/** Moves parent.hook_root of every delivery record to the new root and restores the claim hard links the copy split in two. */
function rewriteDeliveries(staging: string, legacyRoot: string, newRoot: string): void {
  const jsonFiles = (directory: string) => entries(directory).filter(item => item.isFile() && item.name.endsWith(".json") && item.name !== "owner.json")
    .map(item => path.join(directory, item.name));
  for (const prefix of PREFIXES) {
    const active = new Map<string, string>();
    const claims = path.join(staging, prefix + "parent-deliveries", "claims");
    for (const directory of DELIVERY_DIRECTORIES) {
      const root = path.join(staging, prefix + directory);
      const owned = entries(path.join(root, "active")).filter(item => item.isDirectory()).flatMap(item => jsonFiles(path.join(root, "active", item.name)));
      for (const file of [...owned, ...jsonFiles(path.join(root, "results")), ...jsonFiles(path.join(root, "claims"))]) {
        const record = readJson(file);
        const hookRoot = record?.parent?.hook_root;
        if (typeof hookRoot === "string" && hookRoot.startsWith(legacyRoot + path.sep)) {
          record.parent.hook_root = newRoot + hookRoot.slice(legacyRoot.length);
          replaceFile(file, JSON.stringify(record));
        }
        if (owned.includes(file) && typeof record?.delivery_id === "string") active.set(record.delivery_id, file);
      }
    }
    for (const claim of jsonFiles(claims)) {
      const source = active.get(readJson(claim)?.delivery_id);
      if (!source) continue;
      fs.rmSync(claim);
      fs.linkSync(source, claim);
    }
  }
}

const migrationLock = (roots: DefaultStateRoots) => path.join(roots.durableBase, `.${path.basename(roots.newRoot)}.migrate.lock`);
const NOOP = (): void => {};
// A synchronous holder cannot be interleaved with, so code it calls may take the lock again as a no-op.
let syncHeld = false;
// The startup resolution holds the lock across awaits; only its own synchronous `use()` may re-enter (resolving), never an interleaved caller.
let startupHeld = false;
let resolving = false; // the startup already tried the migration; the delivery owners it creates must not repeat it
let lockTimedOutAt = Number.NEGATIVE_INFINITY;
const reentrant = () => syncHeld || (resolving && startupHeld);

function entryNames(directory: string): string[] { return entries(directory).map(item => item.name); }

/** Own files of processes that died while waiting: `<lock>.<pid>` or `<lock>.<pid>.<token>`. */
function sweepDeadLockFiles(lock: string): void {
  const prefix = `${path.basename(lock)}.`;
  for (const name of entryNames(path.dirname(lock))) {
    const pid = name.startsWith(prefix) ? /^(\d+)(?:\.[0-9a-f]+)?$/.exec(name.slice(prefix.length))?.[1] : undefined;
    if (pid !== undefined && !pidExists(Number(pid))) try { fs.rmSync(path.join(path.dirname(lock), name), { force: true }); } catch { /* the next start sweeps it */ }
  }
}

/**
 * Takes over a lock whose holder is gone. Exactly one waiter at a time may remove it, otherwise a second remover deletes the first one's
 * fresh lock (two holders). `<lock>.reap` is the doorway: w-<id> says "waiting", h-<id> "I am the sole reaper"; ids sort by time, then pid and token.
 * Returns true when this process now holds the lock.
 */
function* takeStaleLock(lock: string, token: string, identity: string | null | undefined, tryLink: () => boolean, deadline: number): Work<boolean> {
  const reapDir = `${lock}.reap`;
  const id = `${Date.now().toString(36).padStart(10, "0")}-${process.pid}-${token}`;
  const waiting = path.join(reapDir, `w-${id}.json`), holding = path.join(reapDir, `h-${id}.json`);
  const record = JSON.stringify({ pid: process.pid, started_identity: identity, token });
  const publish = (file: string) => { const temp = `${file}.tmp`; fs.writeFileSync(temp, record, { mode: 0o600 }); fs.renameSync(temp, file); };
  /** The other live entries; a dead one is removed. */
  const others = () => {
    const found = { w: [] as string[], h: [] as string[] };
    for (const name of entryNames(reapDir)) {
      const match = /^([wh])-(.+)\.json$/.exec(name);
      if (!match || match[2] === id) continue;
      const file = path.join(reapDir, name);
      if (!lockIsLive(file)) { try { fs.unlinkSync(file); } catch { /* gone already */ } continue; }
      found[match[1] as "w" | "h"].push(match[2]);
    }
    return found;
  };
  try {
    // A finishing reaper may remove the doorway between our mkdir and our write.
    for (let attempt = 0; ; attempt++) {
      try { fs.mkdirSync(reapDir, { recursive: true, mode: 0o700 }); publish(waiting); break; }
      catch (error) { if (codeOf(error) !== "ENOENT" || attempt >= 5) throw error; }
    }
    while (performance.now() < deadline) {
      const seen = others();
      if (seen.h.length === 0 && seen.w.every(other => id < other)) {
        publish(holding);
        const again = others();
        if (again.w.every(other => id < other) && again.h.every(other => id < other)) {
          // Sole reaper: the holder may have been replaced since we looked. Only a lock that is still stale is removed; an absent one is just taken.
          const state = lockState(lock);
          if (state === "live") return false;
          if (state === "stale") try { fs.unlinkSync(lock); } catch (error) { if (codeOf(error) !== "ENOENT") throw error; }
          return tryLink();
        }
        try { fs.unlinkSync(holding); } catch { /* gone already */ }
      }
      yield 15 + Math.floor(Math.random() * 10);
    }
    return false;
  } finally {
    for (const file of [holding, waiting]) try { fs.unlinkSync(file); } catch { /* not created */ }
    try { fs.rmdirSync(reapDir); } catch { /* others still wait there */ }
  }
}

/** Takes a lock file, waiting while its holder lives. Returns the release, or null when `stop` said so or the deadline passed. */
function* takeLock(lock: string, deadline: number, stop: () => boolean): Work<(() => void) | null> {
  const token = randomBytes(16).toString("hex");
  const own = `${lock}.${process.pid}.${token}`;
  let started_identity: string | null | undefined;
  // link, not create-then-write: a waiter must never read a half-written lock and take it for a stale one. `own` never outlives one attempt.
  const tryLink = (): boolean => {
    fs.writeFileSync(own, JSON.stringify({ pid: process.pid, started_identity, token }), { mode: 0o600 });
    try { fs.linkSync(own, lock); return true; }
    catch (error) {
      const code = codeOf(error);
      if (code === "EEXIST" || (process.platform === "win32" && (code === "EPERM" || code === "EACCES") && lstatOrNull(lock) !== null)) return false;
      throw error;
    } finally { try { fs.rmSync(own, { force: true }); } catch { /* swept by a later start */ } }
  };
  started_identity = inUtc(() => probes?.identities([process.pid]).find(row => row.pid === process.pid)?.started_identity);
  sweepDeadLockFiles(lock);
  for (;;) {
    if (tryLink()) break;
    if (lstatOrNull(lock) === null) continue;
    if (!lockIsLive(lock)) {
      if (yield* takeStaleLock(lock, token, started_identity, tryLink, deadline)) break;
      if (performance.now() < deadline) continue;
    }
    if (stop() || performance.now() >= deadline) return null;
    yield 15 + Math.floor(Math.random() * 10);
  }
  // Only the holder's own token releases it: a lock someone else replaced is never removed.
  return () => { if (readJson(lock)?.token === token) fs.rmSync(lock, { force: true }); };
}

/** The same lock for another small file that several processes rewrite: runs `action` alone, blocking while a live process holds it. */
export function withFileLock<T>(lock: string, action: () => T): T {
  const release = runSync(takeLock(lock, performance.now() + LOCK_WAIT_MS, () => false));
  if (!release) throw new Error(`${lock} is still held by a running process`);
  try { return action(); }
  finally { release(); }
}

function* lockWork(roots: DefaultStateRoots, aborted?: () => boolean): Work<(() => void) | null> {
  if (reentrant()) return NOOP;
  const lock = migrationLock(roots);
  try {
    fs.mkdirSync(roots.durableBase, { recursive: true, mode: 0o700 });
    const deadline = performance.now() + LOCK_WAIT_MS;
    // One full wait that failed is not repeated at once: the caller stays on the root the marker names.
    const release = yield* takeLock(lock, deadline, () => performance.now() - lockTimedOutAt < PROBE_COOLDOWN_MS || aborted?.() === true);
    if (!release && performance.now() >= deadline) { lockTimedOutAt = performance.now(); log(`${lock} is still held`); }
    return release;
  } catch (error) {
    log(`cannot take ${lock}: ${(error as Error).message}`);
    return null;
  }
}

/**
 * The one lock under which a default root is stamped, migrated, or chosen by a delivery owner. Waits while a live process holds it.
 * Returns the release function, or null when it could not be taken (the holder stayed past the limit, or the home is unwritable).
 */
export function acquireMigrationLock(roots: DefaultStateRoots): (() => void) | null {
  const release = runSync(lockWork(roots));
  if (!release || release === NOOP) return release;
  syncHeld = true;
  return () => { syncHeld = false; release(); };
}

/** An unmarked new root is either empty or left by a pre-release build: seat files are never deleted, only set aside. */
function clearUnmarkedRoot(newRoot: string): void {
  if (!fs.existsSync(newRoot) || !fs.statSync(newRoot).isDirectory()) return; // something else there: let the rename fail
  const hasFile = (directory: string): boolean => entries(directory).some(item => !item.isDirectory() || hasFile(path.join(directory, item.name)));
  if (!hasFile(newRoot)) { fs.rmSync(newRoot, { recursive: true, force: true }); return; }
  const aside = `${newRoot}.pre-migrate-${Date.now()}`;
  fs.renameSync(newRoot, aside);
  log(`an unmarked ${newRoot} was moved to ${aside}`);
}

/** What a rollback undoes: a path the merge added, or the earlier bytes of a file it rewrote. */
type Created = string | { file: string; bytes: Buffer };

function replaceFile(file: string, bytes: string | Buffer): void {
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, bytes, { mode: 0o600 });
  fs.renameSync(temp, file);
}

/** terminal-seats.json (remote-terminal T2) is one map shared by all seats, so it merges per session; the existing binding wins. */
function mergeTerminalSeats(source: string, target: string, created: Created[]): number {
  const parse = (bytes: Buffer): Record<string, unknown> | null => {
    try {
      const value = JSON.parse(bytes.toString("utf8"));
      return value?.schema === "aiterm.terminal-seats.v1" && value.seats && typeof value.seats === "object" && !Array.isArray(value.seats) ? value.seats : null;
    } catch { return null; }
  };
  let before = Buffer.alloc(0), incoming: Record<string, unknown> | null = null, existing: Record<string, unknown> | null = null;
  try { before = fs.readFileSync(target); incoming = parse(fs.readFileSync(source)); existing = parse(before); }
  catch { /* unreadable */ }
  if (!incoming || !existing) { log(`${target} was not merged (not a terminal seat map)`); return 1; }
  const merged = { ...existing };
  let added = 0, collisions = 0;
  for (const [session, ref] of Object.entries(incoming)) {
    if (typeof ref !== "string") continue;
    if (!Object.hasOwn(merged, session)) { merged[session] = ref; added++; }
    else if (merged[session] !== ref) collisions++;
  }
  if (added) {
    replaceFile(target, JSON.stringify({ schema: "aiterm.terminal-seats.v1", seats: merged }));
    created.push({ file: target, bytes: before });
  }
  if (collisions) log(`${target}: ${collisions} session(s) keep their existing terminal`);
  return collisions;
}

/** Links the staged tree into an initialized new root without overwriting: the existing file wins. Returns the collisions; fills `created`. */
function mergeTree(from: string, to: string, created: Created[], top = true): number {
  let collisions = 0;
  for (const item of entries(from)) {
    if (top && (item.name === ".migrated-from" || item.name === ".migrated")) continue;
    const source = path.join(from, item.name), target = path.join(to, item.name);
    try {
      if (item.isDirectory()) {
        try { fs.mkdirSync(target, { mode: 0o700 }); created.push(target); }
        catch (error) { if (codeOf(error) !== "EEXIST" || !fs.statSync(target).isDirectory()) throw error; }
        collisions += mergeTree(source, target, created, false);
      } else {
        // A hard link fails on an existing name and keeps the inode a claim shares with its owner record.
        if (item.isSymbolicLink()) fs.symlinkSync(fs.readlinkSync(source), target);
        else fs.linkSync(source, target);
        created.push(target);
      }
    } catch (error) {
      if (codeOf(error) !== "EEXIST") throw error;
      collisions += top && item.name === "terminal-seats.json" ? mergeTerminalSeats(source, target, created) : 1;
    }
  }
  return collisions;
}

function removeCreated(created: Created[]): void {
  for (const target of created.reverse()) {
    try {
      if (typeof target !== "string") replaceFile(target.file, target.bytes);
      else if (fs.lstatSync(target).isDirectory()) fs.rmdirSync(target);
      else fs.unlinkSync(target);
    } catch { /* a newer writer put something inside */ }
  }
}

function stamp(newRoot: string, legacyRoot: string): void {
  const marker = migratedFromMarker(newRoot, legacyRoot), temp = `${marker}.${process.pid}.tmp`;
  fs.mkdirSync(path.dirname(marker), { recursive: true, mode: 0o700 });
  fs.writeFileSync(temp, "", { mode: 0o600 });
  fs.renameSync(temp, marker);
}

const committingFile = (roots: DefaultStateRoots) => `${migrationLock(roots)}.committing`;
const committingLive = (roots: DefaultStateRoots) => lockState(committingFile(roots)) === "live";

/** Waits (blocking, at most one probe cooldown) while a peer that holds the lock is moving the old root. For a constructor that cannot yield. */
export function waitForMigrationCommit(roots: DefaultStateRoots): void {
  const pause = new Int32Array(new SharedArrayBuffer(4)), until = performance.now() + PROBE_COOLDOWN_MS;
  while (committingLive(roots) && performance.now() < until) Atomics.wait(pause, 0, 0, 15 + Math.floor(Math.random() * 10));
}

/**
 * A running server is a user of the old root: this file makes legacyRootBusy see it, as it sees a delivery owner. Written in place with
 * no mkdir, so an old root that is already gone gives null. The returned function removes it.
 */
export function attachResidency(roots: DefaultStateRoots, refreshMs = RESIDENCY_REFRESH_MS): (() => void) | null {
  const { legacyRoot } = roots;
  if (!usableLegacyRoot(legacyRoot)) return null;
  const file = path.join(legacyRoot, `mcp-server-${process.pid}-${randomBytes(16).toString("hex")}.lock`);
  const body = JSON.stringify({ pid: process.pid, started_identity: inUtc(() => probes?.identities([process.pid]).find(row => row.pid === process.pid)?.started_identity) });
  try { replaceFile(file, body); }
  catch (error) { if (codeOf(error) === "ENOENT") return null; throw error; }
  let stopped = false;
  const migrated = () => fs.existsSync(migratedFromMarker(roots.newRoot, legacyRoot));
  // A cleaner of the temp directory removes files nobody touched for days: the mark is kept fresh while this server uses the old root.
  const refresh = () => {
    if (stopped || migrated()) { stop(); return; }
    try { const now = new Date(); fs.utimesSync(file, now, now); }
    catch (error) {
      if (codeOf(error) !== "ENOENT") return; // transient: the next tick tries again
      // The mark was removed. Write it back only into an old root that still exists and has not been moved: never mkdir it.
      if (!stopped && !migrated() && lstatOrNull(legacyRoot)?.isDirectory() === true) {
        try { replaceFile(file, body); } catch (writeError) { if (codeOf(writeError) === "ENOENT") stop(); return; }
        if (stopped || migrated()) stop();
      } else stop();
    }
  };
  const timer = setInterval(refresh, refreshMs);
  timer.unref();
  function stop(): void {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    for (const name of [file, `${file}.${process.pid}.tmp`]) try { fs.rmSync(name, { force: true }); } catch { /* a dead process's file is ignored (lockState) */ }
  }
  return stop;
}

/** The staging name of one legacy root. Only a process holding the lock moves it, so nobody else writes into a tree it works on. */
const stageBaseOf = ({ durableBase, newRoot, legacyRoot }: DefaultStateRoots) =>
  path.join(durableBase, `.${path.basename(newRoot)}.migrate-stage-${createHash("sha256").update(legacyRoot).digest("hex")}`);

/** `<stageBase>.work-<pid>-<token>` of a process that is gone. A live pid's work, or a name that does not parse, is never touched. */
function deadWorkDirs(stageBase: string): string[] {
  const directory = path.dirname(stageBase), prefix = `${path.basename(stageBase)}.work-`;
  return entryNames(directory).filter(name => {
    if (!name.startsWith(prefix)) return false;
    const pid = /^(\d+)-/.exec(name.slice(prefix.length))?.[1];
    return pid !== undefined && !pidExists(Number(pid));
  }).map(name => path.join(directory, name));
}

/** Under the lock: a staging that nothing will resume (the old root is gone or already moved). */
function sweepStages(stageBase: string): void {
  for (const dir of [stageBase, ...deadWorkDirs(stageBase)]) try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* the next start retries */ }
}

/** Takes a resting staging, else a dead process's work, as this process's private work directory (one atomic rename, so no two claim the same tree). */
function claimWork(stageBase: string, mine: string): void {
  for (const candidate of [stageBase, ...deadWorkDirs(stageBase)]) {
    try { fs.renameSync(candidate, mine); return; }
    catch (error) { if (codeOf(error) !== "ENOENT") throw error; }
  }
}

function* migrateWork(roots: DefaultStateRoots): Work<void> {
  const { durableBase, newRoot, legacyRoot } = roots;
  const stageBase = stageBaseOf(roots), mine = `${stageBase}.work-${process.pid}-${randomBytes(16).toString("hex")}`;
  const committing = committingFile(roots);
  let staging: string | null = null, phase = "legacy";
  const advance = (event: string) => { phase = migrationState(phase, event) ?? phase; };
  const created: Created[] = [];
  try {
    if (fs.existsSync(migratedFromMarker(newRoot, legacyRoot))) { sweepStages(stageBase); return; }
    // Not there, or not this user's own directory (SEC-301): nothing is read from it, and the durable root is used from this start.
    if (!usableLegacyRoot(legacyRoot)) {
      if (lstatOrNull(legacyRoot)) log(`${legacyRoot} is not a private directory of this user: it is neither used nor imported`);
      sweepStages(stageBase); stamp(newRoot, legacyRoot); advance("STAMP"); return;
    }
    yield 0;
    for (const item of entries(durableBase)) if (item.name.startsWith(`${path.basename(newRoot)}.migrate-`)) fs.rmSync(path.join(durableBase, item.name), { recursive: true, force: true });
    for (const item of entries(newRoot)) if (item.name.startsWith("agents.seed-")) fs.rmSync(path.join(newRoot, item.name), { recursive: true, force: true });
    // An attempt that was killed is resumed instead of starting over: its tree is claimed as this process's own.
    staging = mine;
    claimWork(stageBase, mine);
    advance("CLAIM");
    if (legacyRootBusy(legacyRoot)) { advance("GIVE_UP"); return; }
    const skipped = yield* copyTree(legacyRoot, staging, legacyRoot, newRoot, { files: 0 });
    rewriteDeliveries(staging, legacyRoot, newRoot);
    // A marked new root holds another legacy root's seats (or fresh ones): merge into it, never set it aside.
    const merge = fs.existsSync(path.join(newRoot, ".migrated-from")) || fs.existsSync(path.join(newRoot, ".migrated"));
    // Stamped before the last check: a delivery owner that appears after the check sees the marker as soon as the root moves.
    if (!merge) { stamp(staging, legacyRoot); clearUnmarkedRoot(newRoot); }
    // Dekker fence: a server that could not take the lock writes its residency to the old root and then looks at this file (for at most a
    // probe cooldown), we write this file and then look at the old root. Within that bound at least one of us sees the other; a commit
    // slower than the bound is covered by the late look before the old root is deleted. It stays until the old root is gone or kept.
    const commitStartedAt = performance.now();
    advance("COMMIT");
    replaceFile(committing, JSON.stringify({ pid: process.pid, started_identity: inUtc(() => probes?.identities([process.pid]).find(row => row.pid === process.pid)?.started_identity) }));
    // A seat that started while we copied wrote to the old root only: give up and take it next time.
    if (legacyRootBusy(legacyRoot)) { advance("GIVE_UP"); return; }
    let collisions = 0;
    if (merge) {
      collisions = mergeTree(staging, newRoot, created);
      if (legacyRootBusy(legacyRoot)) { removeCreated(created); advance("GIVE_UP"); return; }
      stamp(newRoot, legacyRoot);
    } else fs.renameSync(staging, newRoot);
    advance("PUBLISHED");
    if (skipped || collisions) log(`${skipped} file(s) were not copied and ${collisions} already existed; the old state is kept at ${legacyRoot}`);
    else {
      // A commit that took more than half a probe cooldown may have outlasted the wait of a server that could not take the lock and wrote
      // its residency late: look once more. The published marker stays; only the deletion of the old root is given up.
      const late = performance.now() - commitStartedAt >= PROBE_COOLDOWN_MS / 2 ? legacyRootBusy(legacyRoot) : null;
      if (late) log(`the old state is kept at ${legacyRoot} (${late})`);
      else try { fs.rmSync(legacyRoot, { recursive: true, force: true }); } catch { /* ignored from now on: the marker decides */ }
    }
  } catch (error) {
    removeCreated(created);
    advance("FAILED");
    log(`failed, staying on ${legacyRoot} (retried at a later start): ${(error as Error).message}`);
  } finally {
    try { fs.rmSync(committing, { force: true }); } catch { /* a dead process's file is ignored (lockState) */ }
    // A renamed staging is gone already. A killed process never gets here: its work directory is claimed by the next start.
    if (staging) {
      if (phase === "parked") try { fs.renameSync(staging, stageBase); } catch { try { fs.rmSync(staging, { recursive: true, force: true }); } catch { /* the next start claims it */ } }
      else try { fs.rmSync(staging, { recursive: true, force: true }); } catch { /* the next start claims it */ }
    }
    // Published or given up: a resting copy of an earlier attempt is stale.
    if (phase !== "parked" && staging) try { fs.rmSync(stageBase, { recursive: true, force: true }); } catch { /* the next start retries */ }
  }
}

/**
 * Caller holds the migration lock. Stamps a legacy root that does not exist, or moves a quiescent one into newRoot.
 * Never throws: on failure that legacy root stays in use.
 */
export function migrateOrStampLocked(roots: DefaultStateRoots): void {
  if (!resolving) runSync(migrateWork(roots));
}

/**
 * The MCP server's one startup resolution of the default root: waits for the lock and migrates without blocking the event loop, then runs
 * `use` (which creates the delivery owners) under the same lock, then pins the base for a server that has no delivery owner. A null roots
 * (another chosen base) only runs `use`. Returns the function that removes this server's residency in the old root (a no-op when there is none).
 * A server that is closing (`aborted`) pins nothing and leaves no file.
 */
export async function resolveStateRootAtStartup(roots: DefaultStateRoots | null, use: () => void, options: { aborted?: () => boolean } = {}): Promise<() => void> {
  const aborted = options.aborted ?? (() => false);
  const runUse = () => { resolving = true; try { use(); } finally { resolving = false; } };
  if (!roots) { runUse(); return NOOP; }
  // One startup resolution at a time per lock path inside this process: a second caller waits for the first one's whole hold.
  const key = migrationLock(roots), previous = startupQueue.get(key) ?? Promise.resolve();
  let done!: () => void;
  const tail = previous.then(() => new Promise<void>(resolve => { done = resolve; }));
  startupQueue.set(key, tail);
  await previous;
  let release: (() => void) | null = null, detach = NOOP;
  try {
    // An earlier server of this process settled the base: nothing is locked or migrated again, a server on the old root only adds its residency.
    if (stateBasePinned()) {
      if (!aborted() && runtimeStateBase() !== roots.durableBase) detach = attachResidency(roots) ?? NOOP;
      runUse();
      return detach;
    }
    release = await runAsync(lockWork(roots, aborted));
    if (release) { startupHeld = true; await runAsync(migrateWork(roots)); }
    runUse();
    if (!aborted() && !stateBasePinned()) detach = await settleBase(roots, release !== null, aborted);
    return detach;
  } finally {
    startupHeld = false;
    release?.();
    done();
    if (startupQueue.get(key) === tail) startupQueue.delete(key);
  }
}

/** Pins the base of a server that has no delivery owner to pin it, and registers its residency when that base is the old root. */
async function settleBase(roots: DefaultStateRoots, locked: boolean, aborted: () => boolean): Promise<() => void> {
  const migrated = () => fs.existsSync(migratedFromMarker(roots.newRoot, roots.legacyRoot)) || !usableLegacyRoot(roots.legacyRoot);
  if (migrated()) { pinStateBase(roots.durableBase); return NOOP; }
  const detach = attachResidency(roots);
  if (!detach) { pinStateBase(roots.durableBase); return NOOP; }
  if (!locked) {
    // The holder may be moving the old root right now: wait for its commit to end, then look again.
    for (const until = performance.now() + PROBE_COOLDOWN_MS; committingLive(roots) && performance.now() < until && !aborted();)
      await new Promise<void>(resolve => setTimeout(resolve, 15 + Math.floor(Math.random() * 10)));
    if (aborted()) { detach(); return NOOP; }
    if (migrated()) {
      detach();
      try { fs.rmdirSync(roots.legacyRoot); } catch { /* not empty or gone */ }
      pinStateBase(roots.durableBase);
      return NOOP;
    }
  }
  pinStateBase(path.dirname(roots.legacyRoot));
  return detach;
}
const startupQueue = new Map<string, Promise<void>>();

let lastProbe = Number.NEGATIVE_INFINITY;
const settled = new Set<string>();

/**
 * ensureStateRoot's entry: lock-free once this legacy root is stamped. While it is in use it is probed at most every few seconds,
 * but a live lock holder is always waited for, so no caller reads a root that is being moved away.
 */
export function migrateStateRoot(roots: DefaultStateRoots): void {
  const marker = migratedFromMarker(roots.newRoot, roots.legacyRoot);
  // startupHeld: this process's own startup holds the lock across awaits; a synchronous call here would wait for itself.
  if (reentrant() || startupHeld || settled.has(marker)) return;
  if (!fs.existsSync(marker)) {
    if (usableLegacyRoot(roots.legacyRoot) && performance.now() - lastProbe < PROBE_COOLDOWN_MS && !(fs.existsSync(migrationLock(roots)) && lockIsLive(migrationLock(roots)))) return;
    lastProbe = performance.now();
    const release = acquireMigrationLock(roots);
    if (!release) return;
    try { migrateOrStampLocked(roots); } finally { release(); }
    if (!fs.existsSync(marker)) return;
  }
  settled.add(marker);
}
