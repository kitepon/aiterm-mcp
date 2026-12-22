// 利用者の設定file（harnessが既定を保存するfile）を、席の切り替えの前後で元の値へ戻すための部品（ADR 0114）。
// harnessの切り替えの命令は、席だけでなく利用者の既定も書き換える（Claude Codeの /fast、Codexの /fast、Grokの --model と /model）。
// 席の切り替えを席だけに留めるため、「読む → 切り替える → 戻す」を、processをまたぐ鍵で1つずつにする。
import * as fs from "node:fs";
import * as path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { AitermError } from "./errors.js";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// 鍵を握ったままprocessが落ちた時に、後の人が引き取るまでの時間。1回の切り替え（画面の待ちと公式の口の呼び出し）より十分長く取る。
const LOCK_STALE_MS = 120_000;
const LOCK_WAIT_MS = 150_000;
const LOCK_POLL_MS = 120;

/**
 * 設定fileを触る切り替えを、同じ端末の全てのAitermの間で1つずつにする。鍵は設定fileの隣に作る
 * （Aitermの置き場はprocessごとに変えられるが、設定fileの場所は全員が同じに見る）。
 * 設定fileの置き場が無い・書けない時は、harnessも書けないので鍵なしで通す。
 */
export async function withUserConfigLock<T>(configPath: string, action: () => Promise<T>): Promise<T> {
  const lock = `${realPathOrSelf(configPath)}.aiterm-lock`;
  if (!fs.existsSync(path.dirname(configPath))) return action();
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      fs.mkdirSync(lock);
      break;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EEXIST") return action();
    }
    let age = 0;
    try { age = Date.now() - fs.lstatSync(lock).mtimeMs; } catch { await sleep(LOCK_POLL_MS); continue; }
    if (age > LOCK_STALE_MS) {
      try { fs.rmSync(lock, { recursive: true, force: true }); } catch { /* 先に誰かが片付けた */ }
      continue;
    }
    if (Date.now() > deadline) {
      throw new AitermError(`USER_CONFIG_LOCK_TIMEOUT: Another seat is still performing a switch that touches ${configPath}. Nothing was changed.`, 2);
    }
    await sleep(LOCK_POLL_MS + Math.floor(Math.random() * LOCK_POLL_MS));
  }
  try {
    try { fs.writeFileSync(path.join(lock, "owner"), `${process.pid}\n`); } catch { /* 持ち主の控えは調べる時のため。無くても動く */ }
    return await action();
  } finally {
    try { fs.rmSync(lock, { recursive: true, force: true }); } catch { /* 残っても、古くなれば次の人が引き取る */ }
  }
}

/** fileの今の中身。無い・読めない時はnull。 */
export function readFileOrNull(file: string): Buffer | null {
  try { return fs.readFileSync(file); } catch { return null; }
}

/** A root's settings.json can be a symlink to a shared file (BellTeam 2nd-account roots): lock and write the real file, never replace the link. */
function realPathOrSelf(file: string): string {
  try { return fs.realpathSync(file); } catch { return file; }
}

function writeInPlace(link: string, body: Buffer | string): void {
  const file = realPathOrSelf(link);
  let mode = 0o600;
  try { mode = fs.statSync(file).mode & 0o777; } catch { /* 無ければ0600で作る */ }
  const temp = `${file}.aiterm-restore-${process.pid}`;
  fs.writeFileSync(temp, body, { mode });
  try {
    fs.renameSync(temp, file);
  } catch (error) {
    // Windowsでは、ほかのprocessがfileを開いている間、置き換えに失敗する事がある。途中のfileを残さず、呼び手に次の回で試させる。
    try { fs.unlinkSync(temp); } catch { /* 残っても中身は前の値 */ }
    throw error;
  }
}

/**
 * JSONの設定fileの、最上位の項目（1つ、または複数）を、切り替えの前の値へ戻す。
 * - 項目が前と同じで、ほかの項目の値も同じ（harnessが書き直して並びが変わっただけ）なら、前の中身をそのまま書き戻す。
 * - ほかの項目が変わっていたら（ほかの人の書き込み、harnessの控えの更新）、その項目だけを直して、ほかは今のまま残す。
 * - 今のfileが無い・JSONとして読めない時、前の中身が読めない時は触らない。
 * 戻り値は、書き戻したかどうか。
 */
export function restoreJsonSetting(file: string, before: Buffer | null, key: string | readonly string[]): boolean {
  const keys = typeof key === "string" ? [key] : key;
  const now = readFileOrNull(file);
  if (now === null) return false;
  if (before !== null && now.equals(before)) return false;
  let current: Record<string, unknown>;
  let previous: Record<string, unknown> | null = null;
  try {
    current = JSON.parse(now.toString("utf8"));
    if (before !== null) previous = JSON.parse(before.toString("utf8"));
  } catch {
    return false;
  }
  if (!current || typeof current !== "object" || Array.isArray(current)) return false;
  if (previous !== null && (typeof previous !== "object" || Array.isArray(previous))) return false;
  const edited: Record<string, unknown> = { ...current };
  for (const name of keys) {
    if (previous !== null && Object.hasOwn(previous, name)) edited[name] = previous[name];
    else delete edited[name];
  }
  if (before !== null && isDeepStrictEqual(edited, previous)) {
    writeInPlace(file, before);
    return true;
  }
  if (isDeepStrictEqual(edited, current)) return false;
  writeInPlace(file, `${JSON.stringify(edited, null, 2)}\n`);
  return true;
}

export const USER_DEFAULT_SETTLE_MS = 400;
const USER_DEFAULT_RESTORE_PASSES = 3;

export async function restoreUserDefaults(restore: () => void): Promise<void> {
  for (let pass = 0; pass < USER_DEFAULT_RESTORE_PASSES; pass++) {
    await sleep(USER_DEFAULT_SETTLE_MS);
    try { restore(); } catch { /* 戻せなくても、切り替えの結果は返す */ }
  }
}

export async function keepingUserDefaults<T>(
  configPath: string, restore: (before: Buffer | null) => void, action: () => Promise<T>,
): Promise<T> {
  return withUserConfigLock(configPath, async () => {
    const before = readFileOrNull(configPath);
    try {
      return await action();
    } finally {
      await restoreUserDefaults(() => restore(before));
    }
  });
}
