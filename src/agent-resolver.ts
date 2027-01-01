// エージェント CLI（claude / codex / grok / cursor-agent）・Throughline・pane shell（Windows は PowerShell / Git Bash）の
// 実行ファイルをどう見つけ、どう起動するかの所有者（OS 分岐の所有者。tmux とは独立）。
import { spawn, spawnSync, type SpawnSyncReturns } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { AitermError } from "./errors.js";
import { resolveWindowsPowerShell7 } from "./windows-powershell.js";
import { isWin, runInMacGuiAsync } from "./tmux-runtime.js";
import { spawnCollect } from "./spawn-collect.js";
import type { AgentKind } from "./core.js";
import { powershellLiteral } from "./powershell-quote.js";
import { helperExecutable, whereOptions } from "./windows-exec.js";

export function isUsableExecutableFile(candidate: string): boolean {
  try {
    if (!fs.statSync(candidate).isFile()) return false;
    if (isWin) return /\.(?:exe|cmd|bat|com)$/i.test(candidate);
    fs.accessSync(candidate, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function isWindowsDrivePath(candidate: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(candidate);
}

export function isWindowsNativeExecutable(candidate: string): boolean {
  return isWindowsDrivePath(candidate) && /\.(?:exe|com|cmd|bat)$/i.test(candidate);
}

// Windows の bin 受入: native 実行ファイル（.exe/.cmd/.bat）に加え、pane shell
// （Git Bash）が shebang で実行できる script も実在すれば受け入れる。旧 WSL 側
// バイナリ検査への黙ったフォールバックは廃止（別 HOME・別 auth の subagent を
// 作るため）。native 実行ファイルの強制が要る harness（grok の実効
// sandbox 等）は openAgent 側の専用ゲートが明示エラーで担う。
export function isUsableAgentExecutableFile(candidate: string): boolean {
  if (!isWin) return isUsableExecutableFile(candidate);
  if (isWindowsNativeExecutable(candidate)) return isUsableExecutableFile(candidate);
  try {
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
}

export function resolveWindowsCodexShim(kind: AgentKind, candidate: string): string {
  if (!isWin || kind !== "codex" || !/\.(?:cmd|bat)$/i.test(candidate)) return candidate;
  const packageRoot = path.join(path.dirname(candidate), "node_modules", "@openai", "codex", "node_modules", "@openai");
  try {
    for (const platformPackage of fs.readdirSync(packageRoot).filter((name) => name.startsWith("codex-win32-"))) {
      const vendorRoot = path.join(packageRoot, platformPackage, "vendor");
      for (const target of fs.readdirSync(vendorRoot)) {
        const executable = path.join(vendorRoot, target, "bin", "codex.exe");
        if (isUsableExecutableFile(executable)) return executable;
      }
    }
  } catch {
    /* 下の明示エラーへ */
  }
  throw new AitermError(
    `Cannot resolve the Windows native codex.exe from the npm shim in CODEX_BIN: ${candidate}. ` +
      "Reinstall @openai/codex or set CODEX_BIN to codex.exe",
    2,
  );
}

// pane 内の POSIX shell（Windows は Git Bash 等）へ渡す bin パス。Git Bash は
// バックスラッシュをエスケープとして解釈しうるため、ドライブパスは forward slash 形へ。
export function agentBinForPaneShell(bin: string): string {
  return isWin && isWindowsDrivePath(bin) ? bin.replace(/\\/g, "/") : bin;
}

export type AgentControlOptions = {
  /** Commands of one kind run one after another: two at once can lose a stored login (main-thread-waits.md). */
  kind: AgentKind;
  cwd: string; env?: NodeJS.ProcessEnv; timeout: number; maxBuffer: number; windowsHide?: boolean; killSignal?: NodeJS.Signals;
};

const controlQueues = new Map<AgentKind, Promise<void>>();

export function runAgentControlCommand(bin: string, args: string[], options: AgentControlOptions): Promise<SpawnSyncReturns<string>> {
  const turn = (controlQueues.get(options.kind) ?? Promise.resolve()).then(() => {
    let gone!: () => void;
    const exited = new Promise<void>(done => { gone = done; });
    const result = startControlCommand(bin, args, options, gone);
    result.catch(gone);
    return { result, exited };
  });
  controlQueues.set(options.kind, turn.then(run => run.exited, () => {}));
  return turn.then(run => run.result);
}

// 受入（isUsableAgentExecutableFile）が「使える」と判定した bin は、control command
//（`claude auth status --json`／`grok models`）でも同じく実行できなければならない。
function windowsControlCommand(bin: string, args: string[]): { command: string; argv: string[]; shell: boolean } {
  if (!isWin || /\.(?:exe|com)$/i.test(bin)) return { command: bin, argv: args, shell: false };
  // Node は CVE-2024-27980 対処以降、.cmd/.bat の直接 spawn を EINVAL で拒否する。
  // 受入が .cmd/.bat を許す以上、control 経路は shell 経由で実行する（args は固定語彙とAiterm所有の一時path）。
  if (/\.(?:cmd|bat)$/i.test(bin)) return { command: bin, argv: windowsControlArgs(bin, args), shell: true };
  // 受入は pane shell（Git Bash）が shebang で実行できる script も許す。Windows の
  // CreateProcess は shebang を解さないため、control command も同じ Git Bash で実行する。
  // これを直接 spawn すると常に失敗し、「受入が通した bin で起動が必ず失敗する」矛盾になる。
  return { command: resolveWinPaneShell("bash"), argv: [bin, ...args], shell: false };
}

async function startControlCommand(bin: string, args: string[], options: AgentControlOptions, gone: () => void): Promise<SpawnSyncReturns<string>> {
  // A seat's saved path was taken before the switch.
  if (options.kind === "cursor") bin = cursorOwnBin(bin);
  const gui = await runInMacGuiAsync(bin, args, options);
  if (gui) { gone(); return gui; }
  const { command, argv, shell } = windowsControlCommand(bin, args);
  const result = await spawnCollect(command, argv, { env: options.env, cwd: options.cwd, shell, timeout: options.timeout,
    maxBuffer: options.maxBuffer, windowsHide: options.windowsHide, killSignal: options.killSignal ?? "SIGTERM", onGone: gone });
  // Callers put error.message into their answers: keep the words the synchronous run gave.
  if (result.error) result.error.message = `spawnSync ${command} ${(result.error as NodeJS.ErrnoException).code}`;
  return result;
}

function windowsControlArgs(bin: string, args: string[]): string[] {
  // shell経由ではNodeが引数を引用しないので、空白を含むpathだけ二重引用符でくくる。引用符とshell記号は受け付けない。
  if (args.some(arg => /["%^&|<>!]/.test(arg))) {
    throw new AitermError(`An argument contains characters that cannot be passed to the ${path.basename(bin)} control command`, 2);
  }
  return args.map(arg => /\s/.test(arg) ? `"${arg}"` : arg);
}

export interface AgentProtocolResult {
  status: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  error?: Error;
}

/**
 * 標準入出力で要求と応答をやりとりするcontrol command（`claude -p --input-format stream-json`、`grok agent stdio`）。
 * inputを書いた後、untilの文字列がstdoutに現れるまで標準入力を開けておき、現れたら閉じて終了を待つ。
 * 応答前に標準入力を閉じると、応答せずに正常終了するCLIがある（grok 1.0.41で実測）。
 * 起動方法のOS差はrunAgentControlCommandと同じ。macOSのAqua外はlaunchdの仕事の中で同じ待ち方をする。
 */
export async function runAgentProtocolCommand(
  bin: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; input: string; until: string; timeout: number; maxBuffer: number },
): Promise<AgentProtocolResult> {
  const gui = await runInMacGuiAsync(bin, args, options);
  if (gui) return { status: gui.status, signal: gui.signal, stdout: gui.stdout, stderr: gui.stderr, ...(gui.error ? { error: gui.error } : {}) };
  const { command, argv, shell } = windowsControlCommand(bin, args);
  return new Promise((resolve) => {
    const child = spawn(command, argv, { cwd: options.cwd, env: options.env, shell, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let error: Error | undefined;
    let settled = false;
    const finish = (status: number | null, signal: NodeJS.Signals | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ status, signal, stdout, stderr, ...(error ? { error } : {}) });
    };
    const stop = (reason: Error) => {
      error ??= reason;
      child.stdin.destroy();
      child.kill();
    };
    const timer = setTimeout(() => stop(Object.assign(new Error(`${path.basename(bin)} ${args.join(" ")} did not respond within ${options.timeout}ms`), { code: "ETIMEDOUT" })), options.timeout);
    child.on("error", (reason) => { error ??= reason; finish(null, null); });
    child.on("close", (status, signal) => finish(status, signal));
    child.stdin.on("error", () => { /* 終了済みprocessへの書込みはcloseの結果で扱う */ });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => { if (stderr.length < options.maxBuffer) stderr += chunk; });
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
      if (stdout.length > options.maxBuffer) return stop(new Error(`Output of ${path.basename(bin)} exceeded ${options.maxBuffer}bytes`));
      if (child.stdin.writable && stdout.includes(options.until)) child.stdin.end();
    });
    child.stdin.write(options.input);
  });
}

export function resolveWinPaneShell(shell: string): string {
  if (!isWin) return shell;
  if (["powershell", "powershell.exe", "pwsh", "pwsh.exe"].includes(path.basename(shell).toLowerCase())) {
    return resolveWindowsPowerShell7();
  }
  // Any other bare name would be looked up from the pane's working directory, the project folder.
  if (shell !== "bash") return /[\\/]/.test(shell) ? shell : helperExecutable(shell);
  const fromEnv = process.env.AITERM_BASH;
  if (fromEnv) {
    if (isUsableExecutableFile(fromEnv)) return fromEnv;
    throw new AitermError(`The bash specified in AITERM_BASH does not exist: ${fromEnv}`, 2);
  }
  const candidates = [
    path.join(process.env.ProgramFiles ?? "C:\\Program Files", "Git", "bin", "bash.exe"),
    path.join(process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "Git", "bin", "bash.exe"),
  ];
  const gitPath = spawnSync(helperExecutable("where.exe"), ["git.exe"], { encoding: "utf8", timeout: 5000, ...whereOptions() })
    .stdout?.split(/\r?\n/)
    .find(Boolean);
  if (gitPath) candidates.push(path.join(path.dirname(path.dirname(gitPath)), "bin", "bash.exe"));
  for (const cand of candidates) {
    if (isUsableExecutableFile(cand)) return cand;
  }
  throw new AitermError(
    "Git Bash not found. The Windows native pane shell requires bash.exe from Git for Windows" +
      " (System32 bash.exe is the WSL launcher, so it is not used). Install Git for Windows, or " +
      "set AITERM_BASH to the path of bash.exe.",
    2,
  );
}

/** Cursor's background update relinks `cursor-agent` to the Grok Build CLI (agent-host); its own CLI stays under versions/. */
export function cursorOwnBin(bin: string): string {
  const versions = path.join(process.env.HOME ?? os.homedir(), ".local", "share", "cursor-agent", "versions");
  let names: string[];
  try {
    if (!/^agent-host(-|$)/.test(path.basename(fs.realpathSync(bin)))) return bin;
    names = fs.readdirSync(versions);
  } catch {
    return bin;
  }
  const own = names.sort().reverse().map(name => path.join(versions, name, "cursor-agent")).find(isUsableExecutableFile);
  return own ?? bin;
}

export function resolveAgentBin(kind: AgentKind): string | null {
  const home = process.env.HOME ?? os.homedir();
  const [envVar, rel, name] =
    kind === "claude"
      ? ["CLAUDE_BIN", [".local", "bin", "claude"], "claude"]
      : kind === "codex"
      ? ["CODEX_BIN", [".local", "bin", "codex"], "codex"]
      : kind === "cursor"
      ? ["CURSOR_AGENT_BIN", [".local", "bin", "cursor-agent"], "cursor-agent"]
      : kind === "antigravity"
      ? ["ANTIGRAVITY_BIN", [".local", "bin", "agy"], "agy"]
      : kind === "opencode"
      ? ["OPENCODE_BIN", [".opencode", "bin", isWin ? "opencode.exe" : "opencode"], "opencode"]
      : ["GROK_BIN", [".grok", "bin", isWin ? "grok.exe" : "grok"], "grok"];
  const fromEnv = process.env[envVar as string];
  if (fromEnv) {
    // 明示指定 env は実在を検証する。存在しないパスを黙って返すと、session を作って
    // `'/typo' ...` を送信し bash が command not found を出すだけで openAgent は「起動した」と
    // 偽成功を返す（既定パス/PATH 経路は検証するのに env だけ無検証だった非対称の解消・A3）。
    if (isUsableAgentExecutableFile(fromEnv)) return resolveWindowsCodexShim(kind, fromEnv);
    throw new AitermError(`The ${name} specified in ${envVar} does not exist: ${fromEnv}`, 2);
  }
  const defaultCandidates = [path.join(home, ...(rel as string[]))];
  if (kind === "antigravity" && isWin && process.env.LOCALAPPDATA) {
    defaultCandidates.unshift(path.join(process.env.LOCALAPPDATA, "agy", "bin", "agy.exe"));
  }
  if (kind === "cursor" && isWin && process.env.LOCALAPPDATA) {
    // Cursor公式Windows installerは %LOCALAPPDATA%\cursor-agent をPATHへ追加し、
    // cursor-agent.exe/cmdを置く。GUI hostの古いPATHでも公式配置を直接解決する。
    defaultCandidates.unshift(
      path.join(process.env.LOCALAPPDATA, "cursor-agent", "cursor-agent.exe"),
      path.join(process.env.LOCALAPPDATA, "cursor-agent", "cursor-agent.cmd"),
    );
  }
  for (const cand of defaultCandidates) {
    if (isUsableAgentExecutableFile(cand)) return kind === "cursor" ? cursorOwnBin(cand) : resolveWindowsCodexShim(kind, cand);
  }
  const w = spawnSync(isWin ? helperExecutable("where.exe") : "which", [name as string], {
    encoding: "utf8",
    timeout: 5000,
    ...whereOptions(),
  });
  if (w.status === 0 && (w.stdout ?? "").trim()) {
    const found = w.stdout.trim().split(/\r?\n/).filter(Boolean);
    const ordered = isWin
      ? [...found.filter((p) => /\.(?:exe|com|cmd|bat)$/i.test(p)), ...found.filter((p) => !/\.(?:exe|com|cmd|bat)$/i.test(p))]
      : found;
    for (const resolved of ordered) {
      if (isUsableAgentExecutableFile(resolved)) return kind === "cursor" ? cursorOwnBin(resolved) : resolveWindowsCodexShim(kind, resolved);
    }
  }
  return null;
}

export function resolveThroughlineBin(): string | null {
  const fromEnv = process.env.THROUGHLINE_BIN;
  if (fromEnv) return isUsableExecutableFile(fromEnv) ? fromEnv : null;
  const resolved = spawnSync(isWin ? helperExecutable("where.exe") : "which", ["throughline"], {
    encoding: "utf8",
    ...whereOptions(),
  }).stdout?.split(/\r?\n/).find(candidate => isUsableExecutableFile(candidate)) ?? null;
  return resolved;
}

export function runThroughlineHandoffContext(
  bin: string,
  sessionId: string,
  supplementFile: string | null = null,
) {
  const args = ["handoff-context", "--session", sessionId, "--json"];
  if (supplementFile !== null) args.push("--supplement-file", supplementFile);
  if (isWin && /\.(?:cmd|bat)$/i.test(bin)) {
    const ps1 = path.join(path.dirname(bin), `${path.basename(bin, path.extname(bin))}.ps1`);
    if (fs.existsSync(ps1)) {
      return spawnSync(resolveWindowsPowerShell7(), [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        ps1,
        ...args,
      ], { encoding: "utf8" });
    }
  }
  return spawnSync(bin, args, {
    encoding: "utf8",
  });
}

/** The .exe an npm cmd-shim runs (`"%dp0%\\...\\x.exe"   %*`), when it exists; null for any other .cmd. */
// shortcut: only exe targets; a node-script shim still goes through cmd.exe, upgrade when a harness ships one with multi-line argv.
export function npmShimExecutable(shim: string): string | null {
  let text: string;
  try { text = fs.readFileSync(shim, "utf8"); } catch { return null; }
  const match = /^"%dp0%\\([^"%\r\n]+\.exe)"\s+%\*\s*$/im.exec(text);
  if (!match) return null;
  const exe = path.join(path.dirname(shim), ...match[1].split("\\"));
  return fs.existsSync(exe) ? exe : null;
}

/** Owned Windows agent launch: PowerShell uses argv, without interactive MSYS input. */
export function windowsAgentLaunchLine(cwd: string | null, env: [string, string | null][], argv: string[],
  exited?: { file: string; launch_id: string }): string {
  const psq = powershellLiteral;
  const parts: string[] = [];
  if (cwd) parts.push(`Set-Location -LiteralPath ${psq(cwd)}`);
  for (const [name, value] of env) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new AitermError("Invalid environment variable name", 2);
    parts.push(value === null ? `Remove-Item -LiteralPath 'Env:${name}' -ErrorAction SilentlyContinue` : `$env:${name}=${psq(value)}`);
  }
  parts.push(`& ${argv.map(psq).join(" ")}`);
  const command = parts.join("; ");
  return exited ? `try { ${command} } finally { [IO.File]::WriteAllText(${psq(exited.file)}, ${psq(exited.launch_id)}) }` : command;
}

/**
 * The one short line typed into a Windows pane instead of the long launch command, which is read
 * from `file` (0600, Aiterm launch state), deleted, and run in the pane's own scope. The psmux
 * worker drains 300 ms per 256 bytes, so a multi-KB line cost 6 s (fox, 0.70.7). Invoke-Expression
 * is not subject to ExecutionPolicy, unlike running a .ps1.
 */
export function windowsLaunchIndirection(file: string): string {
  const f = powershellLiteral(file);
  return `$aitermLaunch=[IO.File]::ReadAllText(${f}); Remove-Item -LiteralPath ${f}; Invoke-Expression $aitermLaunch`;
}

/**
 * Keep accepted shebang wrappers in the same pane, as for control commands.
 * Invoking .sh directly in PowerShell uses its file association and can open a
 * separate Git Bash window whose process outlives the pane (fox, 2026-10-14).
 */
export function windowsAgentArgv(argv: string[], scriptShell: () => string): string[] {
  // cmd.exe ends %* at the first newline, so a multi-line --append-system-prompt dropped every later argument (fox 2026-11-11).
  const npmExe = /\.cmd$/i.test(argv[0]) ? npmShimExecutable(argv[0]) : null;
  if (npmExe) return [npmExe, ...argv.slice(1)];
  if (/\.(?:exe|com|cmd|bat|ps1)$/i.test(argv[0])) return argv;
  return [scriptShell(), argv[0].replace(/\\/g, "/"), ...argv.slice(1)];
}
