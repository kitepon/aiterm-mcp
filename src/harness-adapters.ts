// One adapter per CLI: what core asks of it, by the same names for every CLI (docs/architecture/harness-drivers.md).
// Order, locks and receipts stay in core.ts; what an ACP seat says on the wire is in its AcpAdapter (harnesses/NAME-machine.ts).
import * as os from "node:os";
import * as path from "node:path";
import type { AgentAuthMetadata, AgentAuthPane, AgentAuthPlan, AgentAuthStatus } from "./agent-auth.js";
import { isSecretEnvName, type AgentResumeRecipe } from "./agent-lifecycle.js";
import type { AgentLineageContext, AgentMetadata, InitialPromptState } from "./agent-shared.js";
import type { runAgentControlCommand } from "./agent-resolver.js";
import { AitermError } from "./errors.js";
import type { AgentKind } from "./harness-table.js";
import type { AgentModelCatalog } from "./model-catalog.js";
import { launchEnvValue } from "./private-env.js";
import { antigravityAuthPane, antigravityAuthStatus, antigravityModelChoices, checkAntigravityCallerInput, createAntigravityAgentMetadata,
  writeAntigravityCallerFiles } from "./harnesses/antigravity.js";
import { applyCallerPrecedence, assertCallerEnv, jsonMcpServerNames, tomlMcpServerNames } from "./harnesses/caller-mcp.js";
import { CLAUDE_EFFORTS, claudeAuthPane, claudeAuthPlan, claudeAuthStatus, claudeModelChoices, claudeOwnMcpNames, createClaudeAgentMetadata,
  writeClaudeCallerFiles } from "./harnesses/claude.js";
import { assertCodexStdioEnv, checkCodexCallerInput, codexAuthPane, codexAuthPlan, codexAuthStatus, codexModelChoices, codexUserServers,
  createCodexAgentMetadata, realCodexHome, writeCodexCallerFiles } from "./harnesses/codex.js";
import { checkCursorCallerInput, createCursorAgentMetadata, cursorAuthPane, cursorAuthPlan, cursorAuthStatus, cursorModelChoices,
  validateCursorModelEffort, writeCursorCallerFiles } from "./harnesses/cursor.js";
import { checkGrokCallerInput, createGrokAgentMetadata, grokAuthPane, grokAuthPlan, grokAuthStatus, grokModelChoices, realGrokHome,
  resolveAndValidateGrokAuth, writeGrokCallerFiles } from "./harnesses/grok.js";
import { assertOpenCodeOffers, checkOpenCodeCallerInput, checkOpenCodeProviders, createOpenCodeAgentMetadata, openCodeAuthPane, openCodeAuthPlan,
  openCodeAuthStatus, openCodeDataDir, openCodeLogout, openCodeModelChoices, writeOpenCodeCallerFiles } from "./harnesses/opencode-machine.js";

type ValueOf = (name: string) => string | undefined;
type McpConfig = Record<string, unknown>;

/** What a new seat record is made from, for a launch and a resume alike. */
export interface RecordInput {
  name: string;
  cwd: string | null;
  initial: InitialPromptState;
  model: string | null;
  effort: string | null;
  write_scope?: string;
  lineage: AgentLineageContext;
  /** The launch this record resumes. */
  previous?: AgentMetadata;
  /** Claude only. */
  operation?: { id: string; digest: string } | null;
  configuration_root?: string;
  settings_env?: Record<string, string> | null;
}

export interface LaunchInput { model: string | null; effort: string | null; agent_done: boolean }

/** The fields a resume replaces as one set (the saved recipe with these). */
export type FuelReplacement = Pick<AgentResumeRecipe, "allowed_providers" | "model" | "reasoning_effort" | "environment" | "secret_environment">;

export type AuthPaneSize = [cols: string, rows: string, required: boolean];
interface SignInScope { provider?: string; env_vars: readonly string[] }

export interface CliAdapter {
  createRecord(input: RecordInput): AgentMetadata;
  /** Refuse launch values this CLI cannot take, before anything exists (the same answer on a machine without the CLI). */
  checkLaunch?(input: LaunchInput): void;
  /** Refuse a managed launch whose sign-in file cannot be used, after the CLI and the folder were found. */
  checkSignIn?(): void;
  /** Refuse the caller's launch text and servers from the arguments alone; `valueOf` gives the value a named variable has now. */
  checkCaller(prompt: string | null | undefined, mcp: McpConfig | null | undefined, valueOf: ValueOf): void;
  /** Keep them beside the seat's own state; `valueOf` reads the seat's own environment. */
  writeCaller(meta: AgentMetadata, prompt: string | null, mcp: McpConfig | null, valueOf: ValueOf): void;
  /** What a resume does with the caller servers of the recipe: write the files again with this launch's values, or keep the
   * files of the seat. Absent = the recipe does not hold them. */
  caller_template?: "rewritten" | "kept";
  /** Names the seat's own harness config defines (launch-identity-input.md "Caller name precedence"). */
  ownMcpNames(meta: AgentMetadata, env: NodeJS.ProcessEnv): Iterable<string>;
  /** Own servers a stdio caller entry cannot replace. */
  ownHttpOnlyNames?(meta: AgentMetadata): Set<string>;
  /** Where the CLI keeps its conversations, when that is the OS user's place and not a field of the record. */
  configurationRoot?(env: NodeJS.ProcessEnv): string;
  /** Record the providers the seat is limited to and the names of its environment. */
  limitTo?(meta: AgentMetadata, providers: string[] | null | undefined, env_vars: string[]): void;
  /** Giving allowed_providers on a resume replaces providers, model, effort and env_vars as one set. */
  replaceOnResume?: {
    fuel(opts: { allowed_providers: string[]; model?: string | null; reasoning_effort?: string | null; env_vars?: string[] }): FuelReplacement;
    /** Ask the CLI before anything changes. */
    check(saved: AgentResumeRecipe, fuel: FuelReplacement, env_vars: string[]): Promise<void>;
  };
  models(at: { bin: string; cwd: string; env: NodeJS.ProcessEnv; include_hidden: boolean; providers?: string[]; env_vars: string[] }): Promise<AgentModelCatalog>;
  auth: {
    /** Signs in one provider at a time, named by allowed_providers. */
    per_provider?: true;
    plan(meta: Pick<AgentAuthMetadata, "phase" | "antigravity_relogin"> & SignInScope): AgentAuthPlan & { unset?: string[] };
    status(bin: string, cwd: string, env: NodeJS.ProcessEnv, scope: SignInScope): AgentAuthStatus | Promise<AgentAuthStatus>;
    pane(screen: string, meta: AgentAuthMetadata): AgentAuthPane;
    pane_size?: AuthPaneSize;
    /** The official sign-out command, or what runs it when it first has to ask the CLI something. */
    logout: string[] | ((bin: string, cwd: string, env: NodeJS.ProcessEnv, provider: string) => ReturnType<typeof runAgentControlCommand>);
  };
}

/** The check of a CLI whose caller input is parsed by the shared parser. */
const checkedCaller = (label: Parameters<typeof assertCallerEnv>[0], check: typeof checkGrokCallerInput): CliAdapter["checkCaller"] =>
  (prompt, mcp, valueOf) => assertCallerEnv(label, check(prompt, mcp), valueOf, true);

export const HARNESS_ADAPTERS: Record<AgentKind, CliAdapter> = {
  claude: {
    createRecord: o => createClaudeAgentMetadata(o.name, o.cwd, o.initial, o.operation?.id ?? null, o.operation?.digest ?? null, o.lineage,
      o.model, o.effort, o.configuration_root, o.settings_env ?? null),
    checkLaunch({ effort }) {
      if (effort && !CLAUDE_EFFORTS.has(effort)) throw new AitermError("Claude Code reasoning_effort must be one of low/medium/high/xhigh/max", 2);
    },
    checkCaller(_prompt, mcp) { if (mcp != null) applyCallerPrecedence(mcp, new Set()); },
    writeCaller: writeClaudeCallerFiles,
    ownMcpNames: (meta, env) => claudeOwnMcpNames(env, meta.cwd ?? process.cwd()),
    models: ({ bin, cwd, env }) => claudeModelChoices(bin, cwd, env),
    auth: {
      plan: ({ phase }) => claudeAuthPlan(phase === "onboarding"),
      status: claudeAuthStatus,
      pane: (screen, { phase }) => claudeAuthPane(screen, phase === "onboarding"),
      logout: ["auth", "logout"],
    },
  },
  codex: {
    createRecord: o => createCodexAgentMetadata(o.name, o.cwd, o.initial, { model: o.model, effort: o.effort }, o.write_scope, o.lineage),
    checkCaller(prompt, mcp, valueOf) { checkCodexCallerInput(prompt, mcp); assertCodexStdioEnv(mcp, valueOf, true); },
    writeCaller(meta, prompt, mcp, valueOf) { assertCodexStdioEnv(mcp, valueOf); writeCodexCallerFiles(meta, prompt, mcp); },
    ownMcpNames: meta => tomlMcpServerNames(path.join(meta.codex_home ?? realCodexHome(), "config.toml")),
    // Codex merges `-c` into the user's table and refuses `command` + `url`.
    ownHttpOnlyNames: meta => new Set([...codexUserServers(meta.codex_home ?? realCodexHome())].flatMap(([name, transport]) => transport === "http" ? [name] : [])),
    models: ({ bin, include_hidden }) => codexModelChoices(bin, include_hidden),
    auth: { plan: codexAuthPlan, status: codexAuthStatus, pane: screen => codexAuthPane(screen), logout: ["logout"] },
  },
  grok: {
    createRecord: o => createGrokAgentMetadata("grok", o.name, o.cwd, o.initial,
      o.previous ? o.previous.grok_auth_path ?? null : resolveAndValidateGrokAuth(realGrokHome()), o.write_scope, o.lineage),
    checkSignIn() { resolveAndValidateGrokAuth(realGrokHome()); },
    checkCaller: checkedCaller("GROK", checkGrokCallerInput),
    writeCaller: writeGrokCallerFiles,
    caller_template: "rewritten",
    ownMcpNames: meta => tomlMcpServerNames(path.join(meta.grok_home ?? realGrokHome(), "config.toml")),
    models: ({ bin, cwd }) => grokModelChoices(bin, cwd),
    auth: { plan: grokAuthPlan, status: grokAuthStatus, pane: screen => grokAuthPane(screen), logout: ["logout"] },
  },
  cursor: {
    createRecord: o => createCursorAgentMetadata(o.name, o.cwd, o.initial, o.write_scope, o.lineage),
    checkLaunch: ({ model, effort }) => validateCursorModelEffort(model, effort),
    checkCaller: checkedCaller("CURSOR", checkCursorCallerInput),
    writeCaller: writeCursorCallerFiles,
    // Cursor runs a caller server as plugin-aiterm-caller-<name> beside its own, so nothing collides there.
    ownMcpNames: () => [],
    models: ({ bin, cwd }) => cursorModelChoices(bin, cwd),
    auth: { plan: cursorAuthPlan, status: cursorAuthStatus, pane: screen => cursorAuthPane(screen), logout: ["logout"] },
  },
  antigravity: {
    createRecord: o => createAntigravityAgentMetadata(o.name, o.cwd ?? process.cwd(), o.initial, o.write_scope, o.lineage),
    checkCaller: checkedCaller("ANTIGRAVITY", checkAntigravityCallerInput),
    writeCaller: writeAntigravityCallerFiles,
    caller_template: "rewritten",
    ownMcpNames: meta => [
      ...jsonMcpServerNames(path.join(process.env.HOME ?? os.homedir(), ".gemini", "config", "mcp_config.json")),
      ...jsonMcpServerNames(path.join(meta.cwd ?? process.cwd(), ".agents", "mcp_config.json")),
    ],
    models: ({ bin, cwd }) => antigravityModelChoices(bin, cwd),
    auth: {
      plan: ({ antigravity_relogin }) => antigravity_relogin ? { args: [], env: [] } : { args: ["acp", "--login"], env: [] },
      status: antigravityAuthStatus,
      pane: (screen, { antigravity_relogin, cwd }) => antigravityAuthPane(screen, antigravity_relogin === "confirm" ? cwd : null),
      // AGY 1.4.12 hides its OAuth code field at 80x24.
      pane_size: ["120", "60", true],
      logout: ["logout"],
    },
  },
  opencode: {
    createRecord: o => createOpenCodeAgentMetadata(o.name, o.cwd ?? process.cwd(), o.initial, o.write_scope, o.lineage),
    checkLaunch({ model, agent_done }) {
      // OpenCode picks a model itself when none is given (a third-party free one when nothing is configured).
      if (!model || !OPENCODE_MODEL.test(model)) throw new AitermError("OpenCode requires model as <provider>/<model>", 2);
      if (!agent_done) throw new AitermError("OpenCode runs only as the opencode-machine harness (agent_done:true)", 2);
    },
    checkCaller: checkedCaller("OPENCODE", checkOpenCodeCallerInput),
    writeCaller: writeOpenCodeCallerFiles,
    caller_template: "kept",
    ownMcpNames: () => [],
    configurationRoot: openCodeDataDir,
    limitTo(meta, providers, env_vars) {
      if (providers) meta.opencode_providers = providers;
      meta.opencode_env_vars = env_vars;
    },
    replaceOnResume: {
      fuel(opts) {
        const model = opts.model?.trim();
        if (!model || !OPENCODE_MODEL.test(model)) throw new AitermError("Replacing allowed_providers requires model as <provider>/<model>", 2);
        const names = [...new Set(opts.env_vars ?? [])];
        const secrets = names.filter(isSecretEnvName).sort();
        return { allowed_providers: checkOpenCodeProviders(opts.allowed_providers), model, reasoning_effort: opts.reasoning_effort ?? null,
          environment: Object.fromEntries(names.filter(key => !isSecretEnvName(key)).map(key => [key, launchEnvValue(key) ?? null])),
          ...(secrets.length ? { secret_environment: secrets } : {}) };
      },
      check: (saved, fuel, env_vars) =>
        assertOpenCodeOffers(saved.executable, saved.cwd, fuel.allowed_providers!, env_vars, fuel.model!, fuel.reasoning_effort),
    },
    models: ({ bin, cwd, providers, env_vars }) => openCodeModelChoices(bin, cwd, providers, env_vars),
    auth: {
      per_provider: true,
      plan: ({ provider, env_vars }) => openCodeAuthPlan(provider!, env_vars),
      status: (bin, cwd, env, { provider, env_vars }) => openCodeAuthStatus(bin, cwd, env, provider!, env_vars),
      pane: screen => openCodeAuthPane(screen),
      // The sign-in address is one line of about 600 characters in a 400-column pane joined back by capture-pane -J.
      pane_size: ["400", "50", true],
      logout: openCodeLogout,
    },
  },
};
const OPENCODE_MODEL = /^[^/\s]+\/\S+$/;
