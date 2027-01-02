import { z } from "zod";
import { callerFilePath } from "../agent-shared.js";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { randomBytes, createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { AitermError } from "../errors.js";
import { checkedCatalog, catalogInvalid, catalogUnavailable, type AgentModelCatalog } from "../model-catalog.js";
import { runAgentControlCommand } from "../agent-resolver.js";
import { liveNodeExecutable } from "../live-node.js";
import { powershellInvocation } from "../windows-powershell.js";
import { agentEventPath, agentLineageFields, agentsDir, createEmpty0600, writeText0600, readFileRange, fileRecords, safeStatSize, shq, writeAgentMetadata, writeJson0600, type AgentMetadata, type AgentLineageContext, type InitialPromptState, type HarnessPaneObservation, type AgentDoneEvent, type StartupAction } from "../agent-shared.js";
import { assertCallerEnv, checkCallerInput, resolveCallerHeader, resolveStdioEnv, writeCallerJson, type CallerServer } from "./caller-mcp.js";
import { authUrl, type AgentAuthPane, type AgentAuthStatus } from "../agent-auth.js";
import type { CompletedTurn, ConversationTurns } from "../completed-turns.js";

// The rows of `agy models` (effort-specific IDs). The TUI takes only these; agent_models lists ACP families instead.
export function antigravityCatalog(stdout: string): AgentModelCatalog {
  const rows = (text: string) => text.split(/\r?\n/).filter(line => line.trim()).map(line => {
    const fields = line.split("\t");
    if (fields.length !== 2 || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(fields[0]) || !fields[1].trim()) {
      throw catalogInvalid("Antigravity", "Cannot confirm the IDs and display names from agy models");
    }
    return { id: fields[0], display_name: fields[1] };
  });
  const models = rows(stdout).map(model => {
    const effort = EFFORT_SUFFIX.exec(model.id)?.[1] ?? null;
    return { ...model, efforts: effort ? [effort] : [], default_effort: effort, hidden: false, fast: false };
  });
  return checkedCatalog("Antigravity", {
    source: "agy models", harness_version: null, default_model: null, models, adapter_efforts: {},
  });
}

const EFFORT_SUFFIX = /-(low|medium|high|xhigh|max)$/;

/**
 * Turns a requested model (row ID or ACP family) and effort into the `agy models` row the TUI takes.
 * `current` is the seat's row on configure and null on launch; `families` is read only when the rows cannot answer.
 */
export async function resolveAntigravityModel(rows: AgentModelCatalog, model: string | null, effort: string | null, current: string | null,
  families: () => Promise<AgentModelCatalog>): Promise<string | null> {
  const row = (id: string) => rows.models.find(item => item.id === id);
  const found = (id: string) => {
    if (!row(id)) throw new AitermError("The combination of Antigravity model and effort is not in the catalog. Settings were not changed.", 2);
    return id;
  };
  if (model !== null) {
    const exact = row(model);
    if (exact) return !effort || exact.efforts.includes(effort) ? model : found(`${model.replace(EFFORT_SUFFIX, "")}-${effort}`);
    if (effort) return found(`${model}-${effort}`);
    const level = current === null ? null : row(current)?.default_effort ?? null;
    if (level && row(`${model}-${level}`)) return `${model}-${level}`;
    const fallback = (await families()).models.find(item => item.id === model)?.default_effort;
    return found(fallback ? `${model}-${fallback}` : model);
  }
  if (!effort) return current;
  const base = current !== null ? current.replace(EFFORT_SUFFIX, "") : (await families()).default_model;
  return found(`${base}-${effort}`);
}

export function realAntigravityHome(): string {
  return path.join(process.env.HOME ?? os.homedir(), ".gemini", "antigravity-cli");
}

const controlOptions = (cwd: string) => ({ kind: "antigravity" as const, cwd, env: process.env, timeout: 30_000, maxBuffer: 1024 * 1024, windowsHide: true });

async function runAgy(bin: string, cwd: string, args: string[]): Promise<string> {
  const r = await runAgentControlCommand(bin, args, controlOptions(cwd));
  if (r.error || r.status !== 0) throw catalogUnavailable("Antigravity", r.error?.message ?? r.stderr?.trim() ?? `exit=${r.status}`);
  return r.stdout;
}

export async function antigravityModelRows(bin: string, cwd: string): Promise<AgentModelCatalog> {
  return antigravityCatalog(await runAgy(bin, cwd, ["models"]));
}

/** The model families and their thought_level choices, read from the official ACP. */
export async function antigravityModelChoices(bin: string, cwd: string): Promise<AgentModelCatalog> {
  // The worker completes the sequential ACP handshake.
  const probe = fileURLToPath(new URL("../antigravity-catalog-probe.js", import.meta.url));
  const result = await runAgentControlCommand(liveNodeExecutable(), [probe, bin], { ...controlOptions(cwd), killSignal: "SIGKILL" });
  if (result.error || result.status !== 0) throw catalogUnavailable("Antigravity", "Cannot get the model list from agy acp");
  const { version, default_model, models } = JSON.parse(result.stdout) as
    { version: string | null; default_model: string | null; models: Pick<AgentModelCatalog["models"][number], "id" | "display_name" | "efforts" | "default_effort">[] };
  return checkedCatalog("Antigravity", {
    source: "agy acp", harness_version: version ?? (await runAgy(bin, cwd, ["--version"])).trim(), default_model,
    models: models.map(model => ({ ...model, hidden: false, fast: false })), adapter_efforts: {},
  });
}

export async function antigravityAuthStatus(bin: string, cwd: string, env = process.env): Promise<AgentAuthStatus> {
  const r = await runAgentControlCommand(bin, ["models"], { kind: "antigravity", cwd, env, timeout: 30000, maxBuffer: 1024 * 1024, windowsHide: true });
  if (!r.error && r.status === 0 && /^\S+\t.+/m.test(r.stdout)) return { status: "authenticated", message: null };
  if (/Please sign in to view available models/.test(r.stderr)) return { status: "unauthenticated", message: "Antigravity CLI requires Google sign-in" };
  return { status: "failed", message: "Cannot confirm the Antigravity CLI authentication status" };
}

/**
 * The empty composer under the `? for shortcuts` footer: a bare `>` line, or the mode hint agy 1.5.7 draws there until
 * the first key (`> Auto mode: edits & safe commands auto-approved (shift+tab to cycle)`; the hint may wrap at the pane edge).
 */
export function antigravityEmptyComposer(screen: string): boolean {
  return /\? for shortcuts/.test(screen)
    && /^\s*>\s*(?:[A-Z][\w-]* mode: [^\n]*(?:\n[^\n─>]*)?\(shift\+tab\s+to\s+cycle\)\s*)?$/m.test(screen);
}

export function antigravityAuthPane(screen: string, reloginCwd: string | null = null): AgentAuthPane {
  const trustPrompt = screen.includes("Do you trust the contents of this project?");
  if (reloginCwd && trustPrompt) {
    const title = "Antigravity working folder trust confirmation";
    const trustAction = antigravityStartupAction(screen, true, reloginCwd);
    const yes = /^\s*>\s*Yes, I trust this folder\s*$/m.test(screen);
    const no = /^\s*>\s*No, exit\s*$/m.test(screen);
    if (trustAction?.kind === "antigravity_trust" && yes !== no) {
      const message = `Antigravity CLI is asking whether to trust ${JSON.stringify(reloginCwd)}.` +
        " Proceed if you can trust the folder. Logout is confirmed on the next screen.";
      return { url: null, user_code: null, input_required: true, message,
        native_input: { kind: "workspace_trust", selected_id: yes ? "option-2" : "option-3" },
        ui: { stage: "select", title, message, input: "choice",
          choices: [{ id: "option-2", label: "Trust this folder and proceed" }] } };
    }
    const message = "Cannot confirm the target folder and the official CLI's choices. Cancel and check the Antigravity CLI screen.";
    return { url: null, user_code: null, input_required: false, message, onboarding_complete: true,
      ui: { stage: "waiting", title, message, input: null, choices: [] } };
  }
  if (reloginCwd && antigravityEmptyComposer(screen) && antigravityPaneObservation(screen).state === "idle") {
    const message = "The official CLI erases the shared Antigravity authentication and cache. Canceling after it runs does not restore the original authentication.";
    return { url: null, user_code: null, input_required: true, message,
      ui: { stage: "select", title: "Antigravity re-authentication", message, input: "choice",
        choices: [{ id: "option-1", label: "Log out and re-authenticate" }] } };
  }
  if (/\binvalid_grant\b/i.test(screen)) return { url: null, user_code: null, input_required: false,
    failed: true, message: "Antigravity CLI rejected the authentication (invalid_grant). Do not resend the same authentication code." };
  const lines = screen.split("\n"), start = lines.findIndex(line => line.includes("https://accounts.google.com/"));
  const urlLines: string[] = [];
  if (start >= 0) for (const line of lines.slice(start)) {
    if (!line.trim() || /^\s*─|After authenticating|authorization code/i.test(line)) break;
    urlLines.push(line.trim());
  }
  const url = authUrl(urlLines.join(""), ["accounts.google.com"]);
  const complete = trustPrompt || antigravityEmptyComposer(screen);
  const base: AgentAuthPane = { url, user_code: null, input_required: false, message: null, onboarding_complete: complete };
  if (complete) return base;
  if (/authorization code/i.test(screen)) {
    const acpPromptIdx = lines.findIndex(line => /Then paste the authorization code[^\n]*press Enter:/i.test(line));
    const empty = lines.some(line => /^\s*authorization code(?:\.{3}|…)?\s*$/.test(line))
      || (acpPromptIdx >= 0 && lines.slice(acpPromptIdx + 1).every(line => !line.trim()));
    return { ...base, input_required: true, native_input: { kind: "authorization_code", empty },
      ...(empty ? { ui: { stage: "paste_code" as const, title: "Antigravity authentication code", message: "Authenticate on the official page and enter the code shown.", input: "authorization_code" as const, choices: [] } } : {}) };
  }
  const rows: { id: string; label: string; selected: boolean }[] = [];
  let title = "";
  if (/Select login method:/.test(screen)) {
    title = "Antigravity login method";
    for (const line of lines) {
      const m = /^\s*(>)?\s*([12])\. (Google OAuth|Use a Google Cloud project)\s*$/.exec(line);
      if (m) rows.push({ id: `option-${m[2]}`, label: m[3], selected: !!m[1] });
    }
  } else if (/Choose your color scheme:/.test(screen)) {
    title = "Antigravity display theme";
    for (const line of lines) {
      const m = /^\s*(>)?\s*(terminal|light|solarized light|colorblind-friendly light|dark|solarized dark|colorblind-friendly dark|tokyo night)\s*(?:│.*)?$/.exec(line);
      if (m) rows.push({ id: `option-${rows.length + 1}`, label: m[2], selected: !!m[1] });
    }
  } else if (/Terms of Service & Data Use/.test(screen)) {
    title = "Antigravity data sharing setting";
    const checkbox = /^\s*(>)?\s*\[([ x])\] Yes, I agree/m.exec(screen);
    if (!checkbox) return base;
    rows.push({ id: "option-1", label: `Turn ${checkbox[2] === "x" ? "off" : "on"} optional conversation data sharing`, selected: !!checkbox[1] });
    rows.push({ id: "option-2", label: "Return to the previous screen", selected: />\s*Previous/.test(screen) });
    rows.push({ id: "option-3", label: "Finish with the current settings", selected: />\s*Done/.test(screen) });
  }
  const selected = rows.filter(row => row.selected);
  if (!rows.length || selected.length !== 1) return base;
  return { ...base, input_required: true, native_input: { kind: "choice", selected_id: selected[0].id },
    ui: { stage: "select", title, message: "Choose one of the official CLI's options.", input: "choice", choices: rows.map(({ id, label }) => ({ id, label })) } };
}

export function antigravityAuthChoiceKey(screen: string, target: string, reloginCwd: string | null = null): string {
  const pane = antigravityAuthPane(screen, reloginCwd);
  if (!pane.native_input || pane.native_input.kind === "authorization_code" || !pane.ui?.choices.some(item => item.id === target))
    throw new AitermError("Antigravity authentication choices changed", 2);
  const current = pane.native_input.selected_id;
  if (current === target) return "Enter";
  if (pane.native_input.kind === "workspace_trust") return "Up";
  if (!/Terms of Service & Data Use/.test(screen)) return "Down";
  if (current === "option-1") return "Down";
  if (target === "option-1") return "Up";
  return current === "option-2" ? "Right" : "Left";
}

export function antigravityPaneObservation(screen: string): HarnessPaneObservation {
  if (/esc to dismiss/.test(screen)) return { state: "blocked", reason: "vendor_notice" };
  if (/Select login method|authorization code|Choose your color scheme|Terms of Service|Do you trust|ask_permission|Always Allow|Allow for this session/i.test(screen))
    return { state: "blocked", reason: "vendor_action_required" };
  if (/(?:Generating|Working)(?:\.{3}|…)|esc to interrupt/i.test(screen)) return { state: "busy", reason: "vendor_generating" };
  // Any other spinner line ("⣾  Running command...", "⣻  Loading..." while the model reruns after a background task)
  // with "esc to cancel" in the footer is a turn in progress (1.5.8).
  if (/^\s*[^\p{L}\p{N}\s]{1,3}\s+\p{L}[^\n]*?(?:\.{3}|…)\s*$/mu.test(screen) && /^\s*esc to cancel\b/imu.test(screen)) return { state: "busy", reason: "vendor_generating" };
  if (antigravityEmptyComposer(screen)) return { state: "idle", reason: "composer_ready" };
  return { state: "unknown", reason: "vendor_state_unknown" };
}

export function antigravityStartupAction(screen: string, trust: boolean, cwd: string | null): StartupAction | null {
  if (/esc to dismiss/.test(screen)) return { kind: "antigravity_notice", keys: ["Escape"] };
  const heading = screen.indexOf("Do you trust the contents of this project?");
  const lines = heading < 0 ? [] : screen.slice(0, heading).trimEnd().split("\n");
  const normalize = (value: string) => value.replace(/\\/g, "/");
  const matches = cwd && lines.some((_, at) => normalize(lines.slice(at).map(line => line.trim()).join("")) === normalize(cwd));
  if (trust && matches)
    return { kind: "antigravity_trust", keys: ["Enter"], selected: /^>\s*Yes, I trust this folder/ };
  return null;
}

export function antigravityCurrentModel(screen: string, catalog: AgentModelCatalog): string | null {
  const header = screen.split("\n").slice(0, 10).map(line => line.trim());
  const footer = screen.split("\n").slice(-5).join("\n");
  const matches = catalog.models.filter(model => model.display_name && (header.some(line => line.endsWith(model.display_name!))
    || (model.default_effort && footer.includes(`${model.display_name.replace(/ \((?:Low|Medium|High|Xhigh|Max)\)$/, "")} · ${model.default_effort}`))));
  return matches.length === 1 ? matches[0].id : null;
}

export function antigravityHookFile(home = process.env.HOME ?? os.homedir()): string {
  return path.join(home, ".gemini", "config", "hooks.json");
}

export function mergeAntigravityHooks(file = antigravityHookFile(), node = liveNodeExecutable(), script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "antigravity-hook.js")): "configured" | "unchanged" {
  const target = fs.existsSync(file) ? fs.realpathSync(file) : file;
  let current: Record<string, unknown> = {};
  if (fs.existsSync(target)) current = z.record(z.string(), z.unknown()).parse(JSON.parse(fs.readFileSync(target, "utf8")));
  const previous = current["aiterm-native"];
  if (previous && typeof previous === "object" && (previous as Record<string, unknown>).enabled === false)
    throw new AitermError("ANTIGRAVITY_HOOK_DISABLED: The aiterm-native hook has been disabled by the user", 2);
  const command = (event: string) => process.platform === "win32"
    ? `pwsh.exe ${powershellInvocation(node, [script, event]).join(" ")}`
    : [node, script, event].map(shq).join(" ");
  const entry = { SessionStart: [{ type: "command", command: command("SessionStart"), timeout: 10 }], Stop: [{ type: "command", command: command("Stop"), timeout: 10 }] };
  if (isDeepStrictEqual(current["aiterm-native"], entry)) return "unchanged";
  fs.mkdirSync(path.dirname(target), { recursive: true });
  if (fs.existsSync(target)) fs.copyFileSync(target, `${target}.aiterm-backup`);
  writeJson0600(target, { ...current, "aiterm-native": entry });
  if (!isDeepStrictEqual(JSON.parse(fs.readFileSync(target, "utf8"))["aiterm-native"], entry)) throw new AitermError("ANTIGRAVITY_HOOK_READBACK_FAILED", 2);
  return "configured";
}

export function createAntigravityAgentMetadata(name: string, cwd: string | null, initial: InitialPromptState, writeScope: string | undefined, lineage: AgentLineageContext): AgentMetadata {
  const launchId = randomBytes(16).toString("hex");
  const meta: AgentMetadata = { kind: "antigravity", aiterm_session: name, launch_id: launchId, event_file: agentEventPath(name, launchId),
    created_at: new Date().toISOString(), cwd, vendor_session_id: null, initial_prompt: initial,
    hook_route: "shared_antigravity_home", antigravity_home: realAntigravityHome(), ...agentLineageFields(lineage),
    ...(writeScope ? { write_scope: writeScope } : {}), node_platform: process.platform };
  createEmpty0600(meta.event_file);
  writeAgentMetadata(meta);
  return meta;
}

// ---- Caller launch fields (launch-identity-input.md "Caller launch fields"). A per-seat folder passed as --add-dir holds the
// servers (.agents/mcp_config.json) and the text as an always-on rule (.agents/rules/aiterm.md; agy skips a rule without the
// trigger frontmatter). Both live in Aiterm state (0600 files), never in ~/.gemini or the project.

/** agy does not expand header or stdio env references, so every ${NAME} is written as the seat's value. */
export function antigravityCallerMcpJson(servers: CallerServer[], valueOf: (name: string) => string | undefined): { mcpServers: Record<string, unknown> } {
  return { mcpServers: Object.fromEntries(servers.map(server => [server.name, server.transport === "stdio" ? {
    command: server.command, args: server.args, env: resolveStdioEnv("ANTIGRAVITY", server, valueOf),
  } : {
    serverUrl: server.url,
    ...(server.headers.length ? { headers: Object.fromEntries(server.headers.map(header => [header.name, resolveCallerHeader("ANTIGRAVITY", header, valueOf)])) } : {}),
  }])) };
}

export function checkAntigravityCallerInput(prompt: string | null | undefined, mcp: unknown): CallerServer[] {
  return checkCallerInput("ANTIGRAVITY", prompt, mcp);
}

// Antigravity truncates an individual rule file at 24,000 bytes (antigravity.google/docs/rules.md); split >24 KB caller prompts
// across aiterm.md, aiterm-2.md, ... (each <= 24,000 bytes including always_on frontmatter) so remote Bot instructions and tail
// remote-seat rules are never silently dropped.
const ANTIGRAVITY_RULE_FILE_MAX = 24_000;
const ANTIGRAVITY_RULE_HEADER = "---\ntrigger: always_on\n---\n\n";

export function splitAntigravityCallerRules(prompt: string): string[] {
  const limit = ANTIGRAVITY_RULE_FILE_MAX - Buffer.byteLength(ANTIGRAVITY_RULE_HEADER, "utf8");
  const parts: string[] = [];
  let rest = Buffer.from(prompt, "utf8");
  for (;;) {
    if (rest.length <= limit) {
      parts.push(ANTIGRAVITY_RULE_HEADER + rest.toString("utf8"));
      return parts;
    }
    const window = rest.subarray(0, limit);
    let cut = window.lastIndexOf("\nSECTION ") + 1;
    if (cut <= limit / 2) cut = window.lastIndexOf("\n# ") + 1;
    if (cut <= limit / 2) cut = window.lastIndexOf(0x0a) + 1;
    if (cut <= 0) for (cut = limit; cut > 0 && (rest[cut]! & 0xc0) === 0x80; cut--);
    parts.push(ANTIGRAVITY_RULE_HEADER + rest.subarray(0, cut).toString("utf8"));
    rest = rest.subarray(cut);
  }
}

export function writeAntigravityCallerFiles(meta: AgentMetadata, prompt: string | null, mcp: Record<string, unknown> | null, valueOf: (name: string) => string | undefined): void {
  const servers = checkAntigravityCallerInput(prompt, mcp);
  assertCallerEnv("ANTIGRAVITY", servers, valueOf);
  if (prompt === null && mcp === null) return;
  const dir = callerFilePath("antigravity", "antigravity_caller_mcp_dir", meta.aiterm_session);
  if (prompt !== null) {
    const rulesDir = path.join(dir, ".agents", "rules");
    fs.mkdirSync(rulesDir, { recursive: true, mode: 0o700 });
    const parts = splitAntigravityCallerRules(prompt);
    for (let i = 0; i < parts.length; i++) {
      const name = i === 0 ? "aiterm.md" : `aiterm-${i + 1}.md`;
      writeText0600(path.join(rulesDir, name), parts[i]!);
    }
    for (const existing of fs.readdirSync(rulesDir)) {
      const n = /^aiterm-([1-9][0-9]*)\.md$/u.exec(existing)?.[1];
      if (n && Number(n) > parts.length) fs.rmSync(path.join(rulesDir, existing), { force: true });
    }
  }
  if (mcp !== null) writeCallerJson(path.join(dir, ".agents", "mcp_config.json"), antigravityCallerMcpJson(servers, valueOf));
  meta.antigravity_caller_mcp_dir = dir;
}

/**
 * The limit line of a quota-stopped turn, from agy's Stop `error` (agy 1.5.5:
 * "generating and executing: RESOURCE_EXHAUSTED (code 429): Individual quota reached. ... Resets in 73h4m30s.").
 */
export function antigravityQuotaLimit(error: string | null | undefined): string | null {
  const m = error ? /\bRESOURCE_EXHAUSTED\b[^:]*:\s*([\s\S]+)|\(code 429\):\s*([\s\S]+)/.exec(error) : null;
  return m ? (m[1] ?? m[2]).trim() : null;
}

export function antigravityAgentArgv(bin: string, model: string | null, prompt: string | null, meta?: AgentMetadata | null): string[] {
  // The seat folder and the cwd are trusted by --settings, or agy asks and then writes settings.json in ~/.gemini.
  const folder = meta?.antigravity_caller_mcp_dir;
  const trusted = folder ? [...new Set([meta.cwd, meta.cwd && fs.existsSync(meta.cwd) ? fs.realpathSync(meta.cwd) : null, folder].filter((item): item is string => !!item))] : [];
  const settings = JSON.stringify({ queuedMessages: "send-immediately", ...(folder ? { trustedWorkspaces: trusted } : {}) });
  return [bin, "--dangerously-skip-permissions", "--settings", settings, ...(folder ? ["--add-dir", folder] : []), ...(model ? ["--model", model] : []), ...(prompt ? ["--prompt-interactive", prompt] : [])];
}

export function antigravityBindingFile(meta: AgentMetadata): string {
  return path.join(agentsDir(), `${meta.aiterm_session}.${meta.launch_id}.antigravity-session.json`);
}

const bindingSchema = z.object({ conversation_id: z.uuid(), transcript: z.string().min(1) }).strict();
export function antigravityBinding(meta: AgentMetadata): z.infer<typeof bindingSchema> | null {
  const file = antigravityBindingFile(meta);
  if (!fs.existsSync(file)) return null;
  const result = bindingSchema.parse(JSON.parse(fs.readFileSync(file, "utf8")));
  if (!meta.antigravity_home || !path.isAbsolute(result.transcript) || !path.relative(path.join(meta.antigravity_home, "brain", result.conversation_id), result.transcript).startsWith(".system_generated" + path.sep))
    throw new AitermError("ANTIGRAVITY_BINDING_INVALID", 2);
  return result;
}

export function bindAntigravitySession(meta: AgentMetadata): void {
  const binding = antigravityBinding(meta);
  if (!binding) return;
  if (meta.vendor_session_id && meta.vendor_session_id !== binding.conversation_id) throw new AitermError("ANTIGRAVITY_SESSION_MISMATCH", 2);
  if (!meta.vendor_session_id) { meta.vendor_session_id = binding.conversation_id; writeAgentMetadata(meta); }
}

export function antigravityResultPath(meta: AgentMetadata, turn: string): string {
  if (!/^\d{1,15}-\d{1,15}$/.test(turn)) throw new AitermError("ANTIGRAVITY_TURN_INVALID", 2);
  return path.join(agentsDir(), `${meta.aiterm_session}.${meta.launch_id}.antigravity-result-${turn}.json`);
}

export function antigravityTranscriptText(meta: AgentMetadata, done: AgentDoneEvent): string {
  const body = z.object({ text: z.string(), conversation_id: z.uuid(), user_step: z.number().int().nonnegative(), execution: z.number().int().nonnegative() }).strict()
    .parse(JSON.parse(fs.readFileSync(antigravityResultPath(meta, done.turn_id ?? ""), "utf8")));
  if (body.conversation_id !== done.vendor_session_id || `${body.user_step}-${body.execution}` !== done.turn_id || Buffer.byteLength(body.text) !== done.result_bytes
    || createHash("sha256").update(body.text).digest("hex") !== done.result_digest) throw new AitermError("ANTIGRAVITY_RESULT_MISMATCH", 2);
  return body.text;
}

/** The conversation's turns that ended with an answer, numbered by the step of their last message. */
export function antigravityCompletedTurns(meta: AgentMetadata): ConversationTurns | null {
  const binding = antigravityBinding(meta);
  return binding && { conversationId: binding.conversation_id, turns: antigravityTurns(meta, binding.transcript) };
}

function* antigravityTurns(meta: AgentMetadata, transcript: string): Generator<CompletedTurn> {
  let turnNumber = 0, asked: string[] = [], answer: { text: string; at: unknown } | null = null;
  const finished = (): CompletedTurn[] => {
    const user = asked.filter(Boolean).join("\n\n");
    if (!user || !answer) return [];
    asked = [];
    return [{ turnNumber, user, assistant: answer.text, ...(typeof answer.at === "string" ? { completedAt: answer.at } : {}) }];
  };
  for (const record of fileRecords(transcript)) {
    if (record.type === "USER_INPUT" && Number.isSafeInteger(record.step_index) && typeof record.content === "string") {
      yield* finished();
      turnNumber = record.step_index + 1; // a cursor of 0 is the beginning
      asked.push(/^<USER_REQUEST>\n([\s\S]*?)\n<\/USER_REQUEST>/.exec(record.content)?.[1] ?? record.content);
      answer = null;
    } else if (record.type === "PLANNER_RESPONSE") {
      // A response that calls a tool goes on.
      answer = record.status === "DONE" && typeof record.content === "string" && record.content.trim() && !record.tool_calls?.length
        ? { text: record.content, at: record.created_at } : null;
    }
  }
  // Nothing in the transcript says that the last turn has ended: the Stop hook does.
  for (const done of fileRecords(meta.event_file))
    if (done.type === "agent_done" && done.done_status === "turn_done" && String(done.turn_id).startsWith(`${turnNumber - 1}-`)) { yield* finished(); return; }
}

export function antigravityTurn(file: string, requireAnswer: boolean): { user_step: number; text: string } {
  const size = safeStatSize(file), limit = 4 * 1024 * 1024;
  if (!size) throw new AitermError("ANTIGRAVITY_TRANSCRIPT_UNAVAILABLE", 2);
  let text = readFileRange(file, Math.max(0, size - limit), size).toString("utf8");
  if (size > limit) text = text.slice(text.indexOf("\n") + 1);
  const lines = text.split("\n");
  if (lines.pop()?.trim()) throw new AitermError("ANTIGRAVITY_TRANSCRIPT_INCOMPLETE", 2);
  let answer: { step: number; text: string } | null = null;
  for (const line of lines.reverse()) {
    if (!line.trim()) continue;
    const row = JSON.parse(line);
    if (row.type === "USER_INPUT") {
      if (!Number.isSafeInteger(row.step_index) || row.step_index < 0 || (answer && answer.step <= row.step_index)) break;
      if (requireAnswer && !answer) break;
      return { user_step: row.step_index, text: requireAnswer ? answer!.text : "" };
    }
    if (!answer && row.type === "PLANNER_RESPONSE" && row.status === "DONE" && typeof row.content === "string"
      && Number.isSafeInteger(row.step_index)) answer = { step: row.step_index, text: row.content };
  }
  throw new AitermError("ANTIGRAVITY_FINAL_RESPONSE_UNAVAILABLE", 2);
}
