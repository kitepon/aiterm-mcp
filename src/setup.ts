import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { prepareBackend, runSetupCommand, SetupError, type SetupRun } from "./setup-platform.js";
import { configureIntegrations, configureParentHooks, type Registration, type IntegrationResult, type ParentHookResult } from "./setup-integrations.js";
import { configureCodexSteer, codexSteerSelected, type CodexSteerAction, type CodexSteerResult } from "./setup-codex-hooks.js";
import { writeDeliveryProvider } from "./delivery-provider.js";
import { setupNodeExecutable } from "./setup-node.js";

/** 実行中のNodeに付属するnpmの既定のglobal root。npmのprefixを環境変数や設定で別の場所へ向けていても変わらない。 */
export function nodeDefaultGlobalRoot(execPath = process.execPath, platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? join(dirname(execPath), "node_modules") : join(dirname(dirname(execPath)), "lib", "node_modules");
}

/**
 * 登録するのはglobal導入した当packageだけ。npmの現在のglobal rootに加え、実行中のNodeの既定のglobal rootも導入先と認める。
 * npmのprefixを利用者ごとの場所へ向けた環境では、PATH上のaiterm-setupが後者に属する（ADR 0077）。
 */
export function globalRegistration(run: SetupRun = runSetupCommand, options: { packageRoot?: string; defaultRoot?: string } = {}): Registration {
  const root = run(process.platform === "win32" ? "npm.cmd" : "npm", ["root", "-g"]).trim();
  if (!isAbsolute(root) || /[\r\n]/u.test(root)) throw new SetupError("global_package_required", "Cannot verify the npm global root");
  const packageRoot = options.packageRoot ?? dirname(dirname(fileURLToPath(import.meta.url)));
  const current = join(root, "aiterm-mcp");
  const same = (candidate: string) => { try { return realpathSync(candidate) === realpathSync(packageRoot); } catch { return false; } };
  const installedRoot = [current, join(options.defaultRoot ?? nodeDefaultGlobalRoot(), "aiterm-mcp")].find(same);
  if (!installedRoot) {
    // どちらにも当packageが無い時の失敗は従来のまま（導入先が無ければここで読めずに落ちる）。
    realpathSync(current);
    throw new SetupError("global_package_required", "Run aiterm-setup after npm install -g aiterm-mcp. A temporary npm cache or source checkout is not registered");
  }
  return { command: setupNodeExecutable(), args: [join(installedRoot, "dist", "index.js")] };
}

export async function verifySetupRuntime(registration: Registration): Promise<void> {
  const client = new Client({ name: "aiterm-setup", version: "1.0.0" });
  // The SDK default passes only HOME/PATH/SHELL/TERM/USER/LOGNAME; without TMPDIR the probe would use another socket directory.
  const transport = new StdioClientTransport({ ...registration, env: process.env as Record<string, string>, stderr: "pipe" });
  transport.stderr?.on("data", (chunk) => process.stderr.write(chunk));
  const name = `setup-${randomUUID().slice(0, 12)}`;
  const call = async (tool: string, args: Record<string, unknown>) => {
    const result = await client.request({ method: "tools/call", params: { name: tool, arguments: args } }, CallToolResultSchema, { timeout: 25_000 });
    if (result.isError) {
      const detail = result.content.filter((item) => item.type === "text").map((item) => item.text).join(" ").slice(0, 300);
      throw new SetupError("runtime_probe_failed", `${tool} failed${detail ? `: ${detail}` : ""}`);
    }
    return result;
  };
  await client.connect(transport);
  try {
    await call("pty_open", { name, shell: process.platform === "win32" ? "pwsh" : "bash" });
    try {
      const text = process.platform === "win32" ? "Write-Output ('aiterm-' + 'ready')" : "printf 'aiterm-%s\\n' ready";
      await call("pty_send", { session_id: name, text, mark: true });
      const result = await call("pty_read", { session_id: name, wait: true, until: "aiterm-ready", timeout: 15, raw: true });
      const output = result.content.filter((item) => item.type === "text").map((item) => item.text).join("\n");
      if (!output.includes("aiterm-ready")) throw new SetupError("runtime_probe_failed", "Cannot confirm the terminal execution result");
    } finally { await call("pty_close", { session_id: name }); }
  } finally { await client.close(); }
}

type SetupStatus = "ready" | "unsupported" | "failed" | "restart_required";
export type SetupResult = {
  schema: "aiterm.setup-result.v1";
  status: SetupStatus;
  backend: { kind: "psmux" | "tmux"; status: SetupStatus; reason_code?: string };
  integrations: Record<string, IntegrationResult>;
  codex_steer?: CodexSteerResult;
  reason_code?: string;
};

export async function runSetup(options: {
  registration?: () => Registration;
  prepare?: () => void;
  verify?: (registration: Registration) => Promise<void>;
  configure?: (home: string, registration: Registration) => Record<string, IntegrationResult>;
  progress?: (message: string) => void;
  codex_steer?: CodexSteerAction;
  steer?: (action: CodexSteerAction) => Promise<CodexSteerResult>;
  provider?: (home: string, registration: Registration) => unknown;
} = {}): Promise<SetupResult> {
  const result: SetupResult = { schema: "aiterm.setup-result.v1", status: "failed", backend: { kind: process.platform === "win32" ? "psmux" : "tmux", status: "failed" }, integrations: {} };
  const progress = options.progress ?? ((message: string) => process.stderr.write(`aiterm-setup: ${message}\n`));
  let stage = "backend";
  try {
    progress("Checking the terminal dependencies");
    (options.prepare ?? prepareBackend)();
    // Windowsのnpm.cmd実行に必要なPowerShell 7も、global root照会より先に導入する。
    stage = "global_package";
    const registration = (options.registration ?? globalRegistration)();
    stage = "backend";
    progress("Opening a terminal via MCP and checking the execution result and exit");
    await (options.verify ?? verifySetupRuntime)(registration);
    result.backend.status = "ready";
    stage = "integrations";
    progress("Updating and verifying the aiterm registration of the detected AI clients");
    result.integrations = (options.configure ?? configureIntegrations)(process.env.HOME ?? homedir(), registration);
    if (Object.values(result.integrations).some((item) => item.status === "failed")) {
      result.reason_code = "integration_failed";
    } else if (!Object.values(result.integrations).some((item) => item.status === "ready")) {
      result.status = "unsupported";
      result.reason_code = "clients_not_detected";
    } else result.status = "ready";
    if (result.status === "ready") {
      // ほかの製品がAitermの親配送を頼む入口（aiterm-parent-delivery）の場所を残す。
      stage = "delivery_provider";
      (options.provider ?? writeDeliveryProvider)(process.env.HOME ?? homedir(), registration);
      stage = "codex_steer";
      result.codex_steer = await (options.steer ?? configureCodexSteer)(options.codex_steer ?? (codexSteerSelected() ? "enable" : "status"));
      if (["failed", "unsupported", "restart_required"].includes(result.codex_steer.status)) {
        result.status = result.codex_steer.status as SetupStatus;
        result.reason_code = result.codex_steer.reason_code;
      }
      if (result.codex_steer.status === "restart_required") progress("Saved the launch settings. Quit Codex completely, restart it, and check with aiterm-setup --codex-steer status");
      if (result.codex_steer.status === "unsupported") progress("Codex Desktop Steer is not supported on this OS. Aiterm can still be installed and used on its own");
    }
  } catch (error) {
    const code = error instanceof SetupError ? error.code : `${stage}_failed`;
    result.status = code === "platform_unsupported" ? "unsupported" : "failed";
    result.reason_code = code;
    if (stage === "backend") result.backend = { ...result.backend, status: result.status, reason_code: code };
    progress(error instanceof Error ? error.message : String(error));
  }
  return result;
}

export type ParentHooksSetupResult = {
  schema: "aiterm.parent-hooks-result.v1";
  status: "ready" | "unsupported" | "failed";
  hooks: Record<string, ParentHookResult>;
  reason_code?: string;
};

/** Claude Code・Cursorの親配送hookだけを登録する。依存準備、端末の実動作確認、MCP登録、Codex Steerには触れない。 */
export function runParentHooksSetup(options: {
  registration?: () => Registration;
  configure?: (home: string, registration: Registration) => Record<string, ParentHookResult>;
  progress?: (message: string) => void;
} = {}): ParentHooksSetupResult {
  const result: ParentHooksSetupResult = { schema: "aiterm.parent-hooks-result.v1", status: "failed", hooks: {} };
  const progress = options.progress ?? ((message: string) => process.stderr.write(`aiterm-setup: ${message}\n`));
  let stage = "global_package";
  try {
    const registration = (options.registration ?? globalRegistration)();
    stage = "hooks";
    progress("Registering and verifying the parent delivery hook of the detected AI clients");
    result.hooks = (options.configure ?? configureParentHooks)(process.env.HOME ?? homedir(), registration);
    if (Object.values(result.hooks).some((item) => item.status === "failed")) result.reason_code = "hook_registration_failed";
    else if (Object.values(result.hooks).every((item) => item.status === "not_detected")) {
      result.status = "unsupported";
      result.reason_code = "clients_not_detected";
    } else result.status = "ready";
  } catch (error) {
    result.reason_code = error instanceof SetupError ? error.code : `${stage}_failed`;
    progress(error instanceof Error ? error.message : String(error));
  }
  return result;
}
