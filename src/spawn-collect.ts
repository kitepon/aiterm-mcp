import { spawn, type SpawnSyncReturns } from "node:child_process";
import path from "node:path";
import { loadMachine } from "./state-machine.js";

const sharedNext = loadMachine(new URL("./spawn-collect.machine.json", import.meta.url));

/** spawnSync と同じ形の結果を、event loop を止めずに返す。timeout（省略なら無し）は ETIMEDOUT、出力の上限超えは ENOBUFS の error にする。
 * 期限は timer 自身が結果を確定する: macOSの止まった ps（U状態）は SIGKILL でも終わらず close が来ないので、待たない。
 * onGone は、子が終わった時に1度だけ呼ぶ。打ち切っても終わらない子は、5秒後に SIGKILL を送ってから呼ぶ。 */
export function spawnCollect(bin: string, args: readonly string[],
  options: { env?: NodeJS.ProcessEnv; cwd?: string; shell?: boolean; timeout?: number; maxBuffer: number; windowsHide?: boolean;
    killSignal?: NodeJS.Signals; onGone?: () => void }): Promise<SpawnSyncReturns<string>> {
  return new Promise(done => {
    let stdout = "", stderr = "", error: Error | undefined, settled = false, gone = false;
    let child: ReturnType<typeof spawn>;
    let grace: NodeJS.Timeout | undefined;
    const release = () => { if (gone) return; gone = true; if (grace) clearTimeout(grace); options.onGone?.(); };
    const finish = (status: number | null, signal: NodeJS.Signals | null) => {
      if (settled) return;
      settled = true; if (timer) clearTimeout(timer);
      done({ pid: child?.pid ?? 0, output: [null, stdout, stderr], stdout, stderr, status: error ? null : status, signal, ...(error ? { error } : {}) });
    };
    const stop = (code: string) => {
      if (settled) return;
      error ??= Object.assign(new Error(`${path.basename(bin)} ${code}`), { code });
      child.kill(options.killSignal ?? "SIGKILL");
      if (options.onGone && !gone) grace = setTimeout(() => { child.kill("SIGKILL"); release(); }, 5_000);
      child.stdout?.destroy(); child.stderr?.destroy(); child.unref();
      finish(null, null); // late output, close and error change nothing; the error listener stays attached
    };
    const timer = options.timeout === undefined ? undefined : setTimeout(() => stop("ETIMEDOUT"), options.timeout);
    try { child = spawn(bin, args, { env: options.env, cwd: options.cwd, shell: options.shell, windowsHide: options.windowsHide, stdio: ["ignore", "pipe", "pipe"] }); }
    catch (reason) { error = reason as Error; release(); finish(null, null); return; }
    child.on("error", reason => { error ??= reason; if (child.pid === undefined) release(); finish(null, null); });
    child.on("exit", release);
    child.on("close", (status, signal) => finish(status, signal));
    child.stdout!.setEncoding("utf8");
    child.stderr!.setEncoding("utf8");
    child.stdout!.on("data", (chunk: string) => { stdout += chunk; if (stdout.length > options.maxBuffer) stop("ENOBUFS"); });
    child.stderr!.on("data", (chunk: string) => { if (stderr.length < options.maxBuffer) stderr += chunk; });
  });
}

/**
 * Shares one run among the callers that arrive together, without serving a stale one:
 * a caller only receives a run that began after its call. Callers arriving while a run is in flight share the next run,
 * so a burst of N callers costs at most two runs.
 */
export function freshShared<T>(run: () => Promise<T>): () => Promise<T> {
  let running: Promise<T> | null = null, queued: Promise<T> | null = null;
  let state = "idle";
  const move = (event: string) => { state = sharedNext(state, event) ?? state; };
  const start = (): Promise<T> => {
    queued = null;
    move("start");
    let current: Promise<T>;
    try { current = running = run(); }
    catch (error) { move("ended"); throw error; }
    const clear = () => { if (running === current) { running = null; move("ended"); } };
    current.then(clear, clear);
    return current;
  };
  return () => {
    move("call");
    return state === "running" ? start() : (queued ??= running!.then(start, start));
  };
}
