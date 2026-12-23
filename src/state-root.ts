// state root（`aiterm-mcp-<uid>`）の位置決めの唯一の置き場。node builtin 以外へ依存しない最下層で、
// 単体実行される stop hook 2本と agent-shared がここだけを共有する（campaign 32 の maintenance queue
// に積んだ uid()/runtimeStateBase() の三重実装を解消。stop hook の「内部 module へ依存しない」設計は、
// 本 module が builtin 依存だけであることで保たれる）。
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

export function currentUid(): number {
  // Windows(native)は process.getuid を持たない。以前はここで throw していたが、
  // agent metadata の存在確認経由で素の pty_send まで巻き込んで全 send を殺していた。
  // Windows の fs.Stats.uid は常に 0 なので、ここも 0 を返せば owner 比較
  // (st.uid !== currentUid()) は自然に通過する。Windows は POSIX owner 検証を
  // 持たない（NTFS ACL は別体系）という既知の制約の明示的受容であり、POSIX 側は
  // getuid をそのまま返すため挙動不変。
  if (typeof process.getuid !== "function") return 0;
  return process.getuid();
}

/** The choice the environment dictates, or null for the durable default. */
function configuredStateBase(): string | null {
  // 子のagentとそのhookは、起動したAitermと同じ置き場を使う。起動元（例: Codexが起動したMCP）と子のpaneとで
  // XDG_RUNTIME_DIR の有無が違うと置き場が割れ、子の完了記録が親に見えなくなる（rabbitで再現）。
  // 起動時に AITERM_STATE_BASE を子の環境へ渡し、それがあれば最優先で使う。
  const inherited = process.env.AITERM_STATE_BASE;
  if (inherited) {
    try {
      if (fs.statSync(inherited).isDirectory()) return inherited;
    } catch {
      /* 渡された置き場が無ければ通常の決め方へ戻す */
    }
  }
  // Windows Node の os.tmpdir() は TMPDIR を参照せず TEMP を返す。一方、psmux namespace は
  // tmux-runtime.ts で TMPDIR を最優先する。test／隔離processがTMPDIRだけを変えた時に
  // PTYは隔離されてもmanaged metadataが本番TEMPへ残ると、隔離側killAllが本番相関だけを
  // 消してしまう。Windowsだけ同じTMPDIR境界へ揃える。通常serverはTMPDIR未設定なので
  // 従来どおりos.tmpdir()（%TEMP%）を使う。
  if (process.platform === "win32" && process.env.TMPDIR) return process.env.TMPDIR;
  const xdg = process.env.XDG_RUNTIME_DIR;
  if (xdg) {
    try {
      if (fs.statSync(xdg).isDirectory()) return xdg;
    } catch {
      /* XDG_RUNTIME_DIR が壊れている CI/非 login 環境では次の候補（持ち越せる home 配下）へ進む */
    }
  }
  return null;
}

/**
 * SEC-301: whether something in the shared temp folder may be trusted: not a link, and on POSIX owned by this user and not writable by
 * group or others. Windows' temp folder is per user.
 */
export function ownedPrivately(st: fs.Stats): boolean {
  if (st.isSymbolicLink()) return false;
  return process.platform === "win32" || (st.uid === currentUid() && (st.mode & 0o022) === 0);
}

/** An old root that may be used and imported: a directory of this user's own. A missing one is false. */
export function usableLegacyRoot(dir: string): boolean {
  try { const st = fs.lstatSync(dir); return st.isDirectory() && ownedPrivately(st); } catch { return false; }
}

export interface DefaultStateRoots { durableBase: string; newRoot: string; legacyRoot: string }

const rootHashes = new Map<string, string>();
/** One spelling per root before and after it exists: the real path of its deepest existing ancestor (macOS /private/tmp, Windows 8.3 names). */
function rootHash(root: string): string {
  let hash = rootHashes.get(root);
  if (hash) return hash;
  const resolved = path.resolve(root);
  let ancestor = resolved;
  while (!fs.existsSync(ancestor) && path.dirname(ancestor) !== ancestor) ancestor = path.dirname(ancestor);
  let real = ancestor;
  try { real = fs.realpathSync.native(ancestor); }
  catch { try { real = fs.realpathSync(ancestor); } catch { /* keep the spelling given */ } }
  const normalized = path.join(real, path.relative(ancestor, resolved));
  hash = createHash("sha256").update(process.platform === "win32" ? normalized.toLowerCase() : normalized).digest("hex");
  rootHashes.set(root, hash);
  return hash;
}

/** "This legacy root has been moved into newRoot (or never existed when newRoot was first used)". One per legacy root: TMPDIR differs per client. */
export const migratedFromMarker = (newRoot: string, legacyRoot: string): string => path.join(newRoot, ".migrated-from", rootHash(legacyRoot));

/** The durable default and the pre-0.70.184 root it replaces; null when the environment chose a base or home is unusable. */
export function defaultStateRoots(): DefaultStateRoots | null {
  if (configuredStateBase()) return null;
  const durableBase = durableHomeStateBase({ requireWritable: true });
  if (!durableBase) return null;
  const name = `aiterm-mcp-${currentUid()}`;
  const roots = { durableBase, newRoot: path.join(durableBase, name), legacyRoot: path.join(os.tmpdir(), name) };
  return path.resolve(roots.newRoot) === path.resolve(roots.legacyRoot) ? null : roots;
}

let pinned: string | null = null;
/** A process that started delivering on a default root keeps it: a later fresh process migrates. */
export function pinStateBase(base?: string): void {
  if (defaultStateRoots()) pinned = base ?? runtimeStateBase();
}
export const stateBasePinned = (): boolean => pinned !== null;

export function runtimeStateBase(): string {
  const configured = configuredStateBase();
  if (configured) return configured;
  if (pinned) return pinned;
  // The default is durable: seat records must outlive the OS's temp cleaning. Read-pure: the old root stays the only source
  // of truth until a quiescent process has migrated it (state-migration.ts). os.tmpdir() is also the last resort.
  const roots = defaultStateRoots();
  if (!roots) return durableHomeStateBase({ requireWritable: true }) ?? os.tmpdir();
  return fs.existsSync(migratedFromMarker(roots.newRoot, roots.legacyRoot)) || !usableLegacyRoot(roots.legacyRoot) ? roots.durableBase : os.tmpdir();
}

/**
 * `<home>/.aiterm/state`. home is HOME when it is a non-empty absolute path (as agent-resolver does, so an isolated test HOME stays isolated),
 * else os.homedir(). Read-pure: nothing is created. With requireWritable, home must be an existing directory and the deepest existing ancestor
 * of the state directory must be writable, otherwise null.
 */
export function durableHomeStateBase(options: { requireWritable?: boolean } = {}): string | null {
  let home = process.env.HOME;
  if (!home || !path.isAbsolute(home)) {
    try { home = os.homedir(); } catch { return null; }
  }
  if (!home) return null;
  const base = path.join(home, ".aiterm", "state");
  if (!options.requireWritable) return base;
  try {
    if (!fs.statSync(home).isDirectory()) return null;
    let probe = base;
    while (!fs.existsSync(probe)) { const parent = path.dirname(probe); if (parent === probe) return null; probe = parent; }
    if (!fs.statSync(probe).isDirectory()) return null;
    fs.accessSync(probe, fs.constants.W_OK);
    return base;
  } catch { return null; }
}
