// One-time whole-root migration of the pre-0.70.184 state root (os.tmpdir()) to the durable default.
// docs/architecture/lifecycle-state-ownership.md "State-root migration". Until <newRoot>/.migrated-from/<hash of that root> exists, a legacy root is the only source of truth for its own records.
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { randomBytes } from "node:crypto";
import { migratedFromMarker, type DefaultStateRoots } from "./state-root.js";

const DELIVERY_DIRECTORIES = ["parent-deliveries", "claude-parent-deliveries", "cursor-parent-deliveries"];
const PREFIXES = ["", "remote-"];
// The path fields of *.agent.json that point into the agents directory. *.resume.json is never rewritten: its digest is pinned by *.lifecycle.json.
const AGENTS_DIR_FIELDS = ["event_file", "claude_settings", "result_file", "claude_caller_prompt_file", "claude_caller_mcp_file", "codex_caller_prompt_file",
  "codex_caller_mcp_file", "cursor_caller_prompt_file", "cursor_caller_mcp_dir", "grok_caller_prompt_file", "grok_caller_mcp_file", "antigravity_caller_mcp_dir"] as const;
const PROBE_COOLDOWN_MS = 8_000;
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

function lockIsLive(file: string): boolean {
  let text: string;
  try { text = fs.readFileSync(file, "utf8"); } catch { return false; }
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

/** Copies the tree; one unreadable or corrupt file is skipped and named, every other failure is fatal. Returns the number skipped. */
function copyTree(from: string, to: string, legacyRoot: string, newRoot: string, top = true): number {
  let skipped = 0;
  const skip = (file: string, why: string) => { skipped++; log(`skipped ${file} (${why})`); };
  fs.mkdirSync(to, { mode: 0o700 });
  let items: fs.Dirent[];
  try { items = entries(from); }
  catch (error) { if (codeOf(error) !== "EACCES" && codeOf(error) !== "EPERM") throw error; skip(from, codeOf(error)!); return skipped; }
  for (const item of items) {
    const name = item.name, source = path.join(from, name), target = path.join(to, name);
    if (name.endsWith(".lock") || name.endsWith(".tmp") || name.startsWith("idle-start-") || (top && name === "remote")) continue;
    try {
      if (item.isDirectory()) skipped += copyTree(source, target, legacyRoot, newRoot, false);
      else if (item.isSymbolicLink()) fs.symlinkSync(fs.readlinkSync(source), target);
      else if (!item.isFile()) continue;
      else if (name.endsWith(".agent.json")) {
        const value = JSON.parse(fs.readFileSync(source, "utf8")) as Record<string, unknown>;
        if (!value || typeof value !== "object" || Array.isArray(value)) { skip(source, "not a JSON object"); continue; }
        const before = path.join(legacyRoot, "agents") + path.sep, after = path.join(newRoot, "agents") + path.sep;
        for (const field of AGENTS_DIR_FIELDS) {
          const current = value[field];
          if (typeof current === "string" && current.startsWith(before)) value[field] = after + current.slice(before.length);
        }
        fs.writeFileSync(target, JSON.stringify(value), { mode: 0o600 });
      } else fs.copyFileSync(source, target);
    } catch (error) {
      if (codeOf(error) === "ENOENT") continue; // removed while copying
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
          fs.writeFileSync(file, JSON.stringify(record), { mode: 0o600 });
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
let held = false;

/**
 * The one lock under which a default root is stamped, migrated, or chosen by a delivery owner. Waits while a live process holds it.
 * Returns the release function, or null when it could not be taken (the holder stayed past the limit, or the home is unwritable).
 */
export function acquireMigrationLock(roots: DefaultStateRoots): (() => void) | null {
  const lock = migrationLock(roots), own = `${lock}.${process.pid}`;
  let started_identity: string | null | undefined;
  try {
    fs.mkdirSync(roots.durableBase, { recursive: true, mode: 0o700 });
    started_identity = inUtc(() => probes?.identities([process.pid]).find(row => row.pid === process.pid)?.started_identity);
    fs.writeFileSync(own, JSON.stringify({ pid: process.pid, started_identity }), { mode: 0o600 });
    const pause = new Int32Array(new SharedArrayBuffer(4)), deadline = performance.now() + LOCK_WAIT_MS;
    for (;;) {
      // link, not create-then-write: a waiter must never read a half-written lock and take it for a stale one.
      try { fs.linkSync(own, lock); break; }
      catch (error) { if (codeOf(error) !== "EEXIST") throw error; }
      if (!lockIsLive(lock)) { fs.rmSync(lock, { force: true }); continue; }
      if (performance.now() >= deadline) { log(`${lock} is still held`); return null; }
      Atomics.wait(pause, 0, 0, 15 + Math.floor(Math.random() * 10));
    }
  } catch (error) {
    log(`cannot take ${lock}: ${(error as Error).message}`);
    return null;
  } finally {
    try { fs.rmSync(own, { force: true }); } catch { /* left for the OS */ }
  }
  held = true;
  return () => {
    held = false;
    const current = readJson(lock);
    if (current?.pid === process.pid && (!started_identity || current.started_identity === started_identity)) fs.rmSync(lock, { force: true });
  };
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

/**
 * Caller holds the migration lock. Stamps a legacy root that does not exist, or moves a quiescent one into newRoot.
 * Never throws: on failure that legacy root stays in use.
 */
export function migrateOrStampLocked(roots: DefaultStateRoots): void {
  const { durableBase, newRoot, legacyRoot } = roots;
  let staging: string | null = null;
  const created: Created[] = [];
  try {
    if (fs.existsSync(migratedFromMarker(newRoot, legacyRoot))) return;
    if (!fs.existsSync(legacyRoot)) { stamp(newRoot, legacyRoot); return; }
    for (const item of entries(durableBase)) if (item.name.startsWith(`${path.basename(newRoot)}.migrate-`)) fs.rmSync(path.join(durableBase, item.name), { recursive: true, force: true });
    for (const item of entries(newRoot)) if (item.name.startsWith("agents.seed-")) fs.rmSync(path.join(newRoot, item.name), { recursive: true, force: true });
    if (legacyRootBusy(legacyRoot)) return;
    staging = `${newRoot}.migrate-${process.pid}-${randomBytes(4).toString("hex")}`;
    const skipped = copyTree(legacyRoot, staging, legacyRoot, newRoot);
    rewriteDeliveries(staging, legacyRoot, newRoot);
    // A seat that started while we copied wrote to the old root only: give up and take it next time.
    if (legacyRootBusy(legacyRoot)) return;
    let collisions = 0;
    // A marked new root holds another legacy root's seats (or fresh ones): merge into it, never set it aside.
    if (fs.existsSync(path.join(newRoot, ".migrated-from")) || fs.existsSync(path.join(newRoot, ".migrated"))) {
      collisions = mergeTree(staging, newRoot, created);
      if (legacyRootBusy(legacyRoot)) { removeCreated(created); return; }
      stamp(newRoot, legacyRoot);
    } else {
      stamp(staging, legacyRoot);
      clearUnmarkedRoot(newRoot);
      fs.renameSync(staging, newRoot);
      staging = null;
    }
    if (skipped || collisions) log(`${skipped} file(s) were not copied and ${collisions} already existed; the old state is kept at ${legacyRoot}`);
    else try { fs.rmSync(legacyRoot, { recursive: true, force: true }); } catch { /* ignored from now on: the marker decides */ }
  } catch (error) {
    removeCreated(created);
    log(`failed, staying on ${legacyRoot} (retried at a later start): ${(error as Error).message}`);
  } finally {
    if (staging) try { fs.rmSync(staging, { recursive: true, force: true }); } catch { /* the next attempt removes it */ }
  }
}

let lastProbe = Number.NEGATIVE_INFINITY;
const settled = new Set<string>();

/**
 * ensureStateRoot's entry: lock-free once this legacy root is stamped. While it is in use it is probed at most every few seconds,
 * but a live lock holder is always waited for, so no caller reads a root that is being moved away.
 */
export function migrateStateRoot(roots: DefaultStateRoots): void {
  const marker = migratedFromMarker(roots.newRoot, roots.legacyRoot);
  if (held || settled.has(marker)) return;
  if (!fs.existsSync(marker)) {
    if (fs.existsSync(roots.legacyRoot) && performance.now() - lastProbe < PROBE_COOLDOWN_MS && !(fs.existsSync(migrationLock(roots)) && lockIsLive(migrationLock(roots)))) return;
    lastProbe = performance.now();
    const release = acquireMigrationLock(roots);
    if (!release) return;
    try { migrateOrStampLocked(roots); } finally { release(); }
    if (!fs.existsSync(marker)) return;
  }
  settled.add(marker);
}
