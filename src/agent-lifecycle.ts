import fs from "node:fs";
import { launchEnvValue } from "./private-env.js";
import path from "node:path";
import { createHash } from "node:crypto";
import { z } from "zod";
import { agentMetadataPath, cachedRecord, isEmptyRecord, passLacks, writeJson0600, type AgentMetadata } from "./agent-shared.js";
import { AitermError } from "./errors.js";

const launchId = z.string().regex(/^[a-f0-9]{32}$/);
const absolute = z.string().min(1).refine(value => path.isAbsolute(value) && !value.includes("\0"));
const envName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/);
/** A credential-shaped name, or a header value the body moved to the private line for a terminal seat (remote-terminal R5). */
export function isSecretEnvName(name: string): boolean {
  return /(?:TOKEN|KEY|SECRET|PASSWORD|PASSWD|CREDENTIALS?|AUTH)$/i.test(name) || /^AITERM_MCP_HEADER_\d+$/.test(name);
}
export const agentResumeRecipeSchema = z.object({
  schema: z.literal("aiterm.agent-resume.v1"), launch_id: launchId,
  kind: z.enum(["claude", "codex", "cursor", "grok", "antigravity", "opencode"]), vendor_session_id: z.string().regex(/^[A-Za-z0-9._:-]{1,256}$/),
  executable: absolute, cwd: absolute, configuration_root: absolute, model: z.string().nullable(), reasoning_effort: z.string().nullable(), reasoning_effort_source: z.literal("vendor_default").optional(), fast: z.boolean(),
  environment: z.record(envName, z.string().refine(value => !value.includes("\0")).nullable()),
  // E8: names whose values a resume takes from its own launch; the values are never stored.
  secret_environment: z.array(envName).optional(),
  // a442f: values the launch caller put in the Claude settings env block; a resume writes the same block.
  settings_env: z.record(envName, z.string().refine(value => !value.includes("\0"))).optional(),
  // ACP adapters with native caller config files bind header references to the new launch.
  caller_mcp_template: z.record(z.string(), z.unknown()).optional(),
  // a471 (ruling 14): the machine harness of the seat; absent = TUI harness. A wake takes it from here unless the launch names the other.
  harness: z.enum(["claude-machine", "codex-machine", "cursor-machine", "grok-machine", "antigravity-machine", "opencode-machine"]).optional(),
  // opencode-machine: the providers the seat is limited to.
  allowed_providers: z.array(z.string().min(1)).min(1).optional(),
}).strict();
export type AgentResumeRecipe = z.infer<typeof agentResumeRecipeSchema>;
const identity = z.object({ pid: z.number().int().positive(), process_group_id: z.number().int().positive().nullable(),
  started_identity: z.string().min(1), argv_digest: z.string().regex(/^[a-f0-9]{64}$/) }).strict();
const lifecycleFields = {
  schema: z.literal("aiterm.agent-lifecycle.v1"), launch_id: launchId,
  socket: z.string().min(1).optional(), at: z.iso.datetime(), anchor: z.string().min(1),
  resume_proof_digest: z.string().regex(/^[a-f0-9]{64}$/).optional(), recipe_digest: z.string().regex(/^[a-f0-9]{64}$/),
};
export const agentLifecycleSchema = z.union([
  z.object({ ...lifecycleFields, state: z.enum(["stopping", "hibernated"]),
    native_id: z.string().regex(/^\$\d+$/), pane: identity }).strict(),
  z.object({ ...lifecycleFields, state: z.literal("hibernated"), origin: z.literal("restart") }).strict(),
]);
export type AgentLifecycle = z.infer<typeof agentLifecycleSchema>;
type Launch = Pick<AgentMetadata, "aiterm_session" | "launch_id">;
const file = (meta: Launch, suffix: string) => agentMetadataPath(meta.aiterm_session, meta.launch_id).replace(/\.agent\.json$/, suffix);
const unavailable = () => new AitermError("AGENT_LIFECYCLE_UNCONFIRMED: Cannot confirm the seat's hibernate/resume record.", 2);
const EMPTY_IS_ABSENT = new Set([".lifecycle.json", ".resume-attempt.json"]);
function read<T>(meta: Launch, suffix: string, schema: z.ZodType<T>): T | null {
  const path = file(meta, suffix);
  if (passLacks(path)) return null;
  try {
    const item = fs.lstatSync(path);
    if (!item.isFile() || item.isSymbolicLink() || item.size > 4 * 1024 * 1024) throw unavailable();
    return cachedRecord(path, item, () => {
      const text = fs.readFileSync(path, "utf8");
      return EMPTY_IS_ABSENT.has(suffix) && isEmptyRecord(text) ? null : schema.parse(JSON.parse(text));
    });
  } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw unavailable(); }
}
export function readAgentResumeRecipe(meta: Launch): AgentResumeRecipe | null {
  const value = read(meta, ".resume.json", agentResumeRecipeSchema);
  if (value && value.launch_id !== meta.launch_id) throw unavailable();
  return value;
}
export function writeAgentResumeRecipe(meta: AgentMetadata, input: AgentResumeRecipe): void {
  const value = agentResumeRecipeSchema.parse(input);
  if (value.launch_id !== meta.launch_id || value.vendor_session_id !== meta.vendor_session_id || value.kind !== meta.kind) throw unavailable();
  writeJson0600(file(meta, ".resume.json"), value);
}
/** Secret names of a recipe. A recipe from 0.70.40 or older may hold one in `environment`: its value is never used. */
export function recipeSecretNames(recipe: Pick<AgentResumeRecipe, "environment" | "secret_environment">): string[] {
  return [...new Set([...recipe.secret_environment ?? [], ...Object.keys(recipe.environment).filter(isSecretEnvName)])].sort();
}
/** The recipe as stored: secret names only, never their values. */
export function withoutSecretValues<T extends Pick<AgentResumeRecipe, "environment" | "secret_environment">>(recipe: T, secrets = recipeSecretNames(recipe)): T {
  const { secret_environment: _, ...rest } = recipe;
  return { ...rest, environment: Object.fromEntries(Object.entries(recipe.environment).filter(([name]) => !isSecretEnvName(name) && !secrets.includes(name))),
    ...(secrets.length ? { secret_environment: secrets } : {}) } as T;
}
export function agentResumeRecipeDigest(recipe: AgentResumeRecipe): string {
  return createHash("sha256").update(JSON.stringify(agentResumeRecipeSchema.parse(recipe))).digest("hex");
}
export function readAgentLifecycle(meta: Launch): AgentLifecycle | null {
  const value = read(meta, ".lifecycle.json", agentLifecycleSchema);
  if (value && value.launch_id !== meta.launch_id) throw unavailable();
  return value;
}
export function writeAgentLifecycle(meta: Launch, input: AgentLifecycle): void {
  const value = agentLifecycleSchema.parse(input);
  if (value.launch_id !== meta.launch_id) throw unavailable();
  writeJson0600(file(meta, ".lifecycle.json"), value);
}
/** The lifecycle file is there but a power cut left it empty: the seat had been stopping or hibernated. */
export function agentLifecycleEmptied(meta: Launch): boolean {
  try { return isEmptyRecord(fs.readFileSync(file(meta, ".lifecycle.json"), "utf8")); }
  catch { return false; }
}
export function cancelAgentStopping(meta: Launch, anchor: string): void {
  const value = readAgentLifecycle(meta);
  if (value === null) return;
  if (value.state !== "stopping" || value.anchor !== anchor) throw unavailable();
  fs.unlinkSync(file(meta, ".lifecycle.json"));
}

export const resumeAttemptSchema = z.object({ schema: z.literal("aiterm.agent-resume-attempt.v1"), launch_id: launchId,
  next_launch_id: launchId, state: z.enum(["resuming", "ready", "failed"]), at: z.iso.datetime(),
  recipe_digest: z.string().regex(/^[a-f0-9]{64}$/) }).strict();
export type AgentResumeAttempt = z.infer<typeof resumeAttemptSchema>;
export function readAgentResumeAttempt(meta: Launch): AgentResumeAttempt | null {
  const value = read(meta, ".resume-attempt.json", resumeAttemptSchema);
  if (value && value.launch_id !== meta.launch_id) throw unavailable();
  return value;
}
export function writeAgentResumeAttempt(meta: Launch, value: AgentResumeAttempt): void {
  if (value.launch_id !== meta.launch_id || value.next_launch_id === meta.launch_id) throw unavailable();
  writeJson0600(file(meta, ".resume-attempt.json"), resumeAttemptSchema.parse(value));
}

/**
 * a527: a `resuming` attempt whose process died. The attempt and the evidence move to `.resume-abandoned.json` (read by no one, for audit), read back,
 * and only then the attempt file is removed, so the seat is again a hibernated seat that never tried. A different attempt than the one given is left alone.
 */
export const resumeAbandonedSchema = z.object({ schema: z.literal("aiterm.agent-resume-abandoned.v1"), attempt: resumeAttemptSchema, abandoned_at: z.iso.datetime(),
  evidence: z.object({ generation: z.string().nullable(), native_sessions_known: z.literal(true), next_pane: z.string() }).strict() }).strict();
export function abandonAgentResumeAttempt(meta: Launch, attempt: AgentResumeAttempt, evidence: z.infer<typeof resumeAbandonedSchema>["evidence"]): void {
  const current = readAgentResumeAttempt(meta);
  if (!current || current.state !== "resuming" || current.next_launch_id !== attempt.next_launch_id || current.at !== attempt.at) throw unavailable();
  const record = resumeAbandonedSchema.parse({ schema: "aiterm.agent-resume-abandoned.v1", attempt: current, abandoned_at: new Date().toISOString(), evidence });
  writeJson0600(file(meta, ".resume-abandoned.json"), record);
  if (JSON.stringify(read(meta, ".resume-abandoned.json", resumeAbandonedSchema)) !== JSON.stringify(record)) throw unavailable();
  fs.unlinkSync(file(meta, ".resume-attempt.json"));
}

export const resumeNativeSchema = z.object({ schema: z.literal("aiterm.agent-resume-native.v1"), launch_id: launchId,
  native_id: z.string().regex(/^\$\d+$/), session_id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  server_pid: z.number().int().positive(), server_started_identity: z.string().min(1),
  pane_id: z.string().regex(/^%\d+$/), pane_pid: z.number().int().positive(), pane_started_identity: z.string().min(1),
}).strict();
export type AgentResumeNative = z.infer<typeof resumeNativeSchema>;
export function readAgentResumeNative(meta: Launch): AgentResumeNative | null {
  const value = read(meta, ".resume-native.json", resumeNativeSchema);
  if (value && (value.launch_id !== meta.launch_id || value.session_id !== meta.aiterm_session)) throw unavailable();
  return value;
}
export function writeAgentResumeNative(meta: Launch, value: AgentResumeNative): void {
  if (value.launch_id !== meta.launch_id || value.session_id !== meta.aiterm_session) throw unavailable();
  writeJson0600(file(meta, ".resume-native.json"), resumeNativeSchema.parse(value));
}


const idleClockSchema = z.object({ schema: z.literal("aiterm.agent-idle-clock.v1"), launch_id: launchId,
  token: launchId, owner: z.object({ pid: z.number().int().positive(), started_identity: z.string().min(1) }).strict(),
  anchor: z.string().nullable(), wake_at: z.iso.datetime() }).strict();
export type AgentIdleClock = z.infer<typeof idleClockSchema>;
export function readAgentIdleClock(meta: Launch): AgentIdleClock | null {
  const value = read(meta, ".idle-clock.json", idleClockSchema);
  if (value && value.launch_id !== meta.launch_id) throw unavailable();
  return value;
}
export function writeAgentIdleClock(meta: Launch, input: AgentIdleClock): void {
  const value = idleClockSchema.parse(input);
  if (value.launch_id !== meta.launch_id) throw unavailable();
  writeJson0600(file(meta, ".idle-clock.json"), value);
}
export function retireAgentIdleClock(meta: Launch, token?: string): void {
  const value = readAgentIdleClock(meta);
  if (value === null || (token !== undefined && value.token !== token)) return;
  fs.unlinkSync(file(meta, ".idle-clock.json"));
}


export const resumeTemplateSchema = agentResumeRecipeSchema.omit({ vendor_session_id: true, fast: true }).extend({
  schema: z.literal("aiterm.agent-resume-template.v1"), state: z.enum(["confirmed", "unconfirmed"]),
}).strict();
export type AgentResumeTemplate = z.infer<typeof resumeTemplateSchema>;
export function readAgentResumeTemplate(meta: Launch): AgentResumeTemplate | null {
  const value = read(meta, ".resume-template.json", resumeTemplateSchema);
  if (value && value.launch_id !== meta.launch_id) throw unavailable();
  return value;
}
export function writeAgentResumeTemplate(meta: AgentMetadata, input: AgentResumeTemplate): void {
  const value = resumeTemplateSchema.parse(input);
  if (value.launch_id !== meta.launch_id || value.kind !== meta.kind) throw unavailable();
  writeJson0600(file(meta, ".resume-template.json"), value);
}
export function captureAgentResumeTemplate(meta: AgentMetadata, effort: string | null, envNames: string[], configurationRoot: string, env = process.env,
  settingsEnv: Record<string, string> | null = null, callerMcpTemplate: Record<string, unknown> | null = null): void {
  if (meta.kind !== "claude" && meta.kind !== "codex"
    && !(meta.kind === "cursor" && meta.cursor_harness === "cursor-machine")
    && !(meta.kind === "grok" && meta.grok_harness === "grok-machine")
    && !(meta.kind === "antigravity" && meta.antigravity_harness === "antigravity-machine")
    && meta.kind !== "opencode") return;
  const isCursorMachine = meta.kind === "cursor" && meta.cursor_harness === "cursor-machine";
  const isGrokMachine = meta.kind === "grok" && meta.grok_harness === "grok-machine";
  const isAntigravityMachine = meta.kind === "antigravity" && meta.antigravity_harness === "antigravity-machine";
  const templateKind = meta.kind;
  // Secret names are kept without values (E8): a resume takes them from its own launch.
  const names = [...new Set([...envNames, ...(meta.kind === "claude" ? ["CLAUDE_CONFIG_DIR"] : [])])];
  const secrets = names.filter(isSecretEnvName).sort();
  writeAgentResumeTemplate(meta, { schema: "aiterm.agent-resume-template.v1", launch_id: meta.launch_id, kind: templateKind,
    executable: meta.agent_executable!, cwd: meta.cwd!, configuration_root: configurationRoot, model: meta.model ?? null, reasoning_effort: effort,
    environment: Object.fromEntries(names.filter(name => !isSecretEnvName(name)).map(name => [name, launchEnvValue(name, env) ?? null])),
    ...(secrets.length ? { secret_environment: secrets } : {}), ...(settingsEnv && meta.kind === "claude" ? { settings_env: settingsEnv } : {}),
    ...(meta.kind === "claude" && meta.claude_harness === "claude-machine" ? { harness: "claude-machine" as const } : {}),
    ...(meta.kind === "codex" && meta.codex_harness === "codex-machine" ? { harness: "codex-machine" as const } : {}),
    ...((isGrokMachine || isAntigravityMachine || meta.kind === "opencode") && callerMcpTemplate ? { caller_mcp_template: callerMcpTemplate } : {}),
    ...(isCursorMachine ? { harness: "cursor-machine" as const } : {}),
    ...(isGrokMachine ? { harness: "grok-machine" as const } : {}),
    ...(isAntigravityMachine ? { harness: "antigravity-machine" as const } : {}),
    ...(meta.kind === "opencode" ? { harness: "opencode-machine" as const,
      ...(meta.opencode_providers ? { allowed_providers: meta.opencode_providers } : {}) } : {}), state: "confirmed" });
}
export function finishAgentResumeConfiguration(meta: AgentMetadata, before: AgentResumeTemplate, model: string | null, effort: string | null): void {
  const complete = !!model && !!effort;
  const known = before.state === "confirmed" && (!model || model === before.model || effort !== null);
  writeAgentResumeTemplate(meta, { ...before, model: model ?? before.model, reasoning_effort: effort ?? before.reasoning_effort,
    state: complete || known ? "confirmed" : "unconfirmed",
    ...(effort ? { reasoning_effort_source: undefined } : {}) });
}
export function refreshAgentResumeRecipe(meta: AgentMetadata): AgentResumeRecipe | null {
  const template = readAgentResumeTemplate(meta);
  if (!template) {
    const stored = readAgentResumeRecipe(meta);
    if (!stored?.model || !stored.reasoning_effort || (meta.kind === "claude" && !Object.hasOwn(stored.environment, "CLAUDE_CONFIG_DIR"))) return null;
    // A 0.70.23-0.70.40 recipe may hold the Claude login value: keep its name only (E8).
    const recipe = withoutSecretValues(stored);
    if (agentResumeRecipeDigest(recipe) !== agentResumeRecipeDigest(stored)) writeAgentResumeRecipe(meta, recipe);
    return recipe;
  }
  const isAcpMachine = template.harness === "cursor-machine" || template.harness === "grok-machine" || template.harness === "antigravity-machine" || template.harness === "opencode-machine";
  if (template.state !== "confirmed" || (!isAcpMachine && !template.model)
    || (!isAcpMachine && !template.reasoning_effort && !(meta.kind === "codex" && template.reasoning_effort === null && template.reasoning_effort_source === "vendor_default"))
    || template.model !== meta.model
    || template.executable !== meta.agent_executable || template.cwd !== meta.cwd || typeof meta.fast !== "boolean") return null;
  if (meta.kind === "claude" && (!Object.hasOwn(template.environment, "CLAUDE_CONFIG_DIR")
    || !["low", "medium", "high", "xhigh", "max"].includes(template.reasoning_effort ?? ""))) return null;
  const { state, ...settings } = template;
  const candidate = agentResumeRecipeSchema.safeParse(withoutSecretValues({ ...settings, schema: "aiterm.agent-resume.v1",
    vendor_session_id: meta.vendor_session_id, fast: meta.fast }));
  if (!candidate.success) return null;
  const previous = readAgentResumeRecipe(meta);
  if (!previous || agentResumeRecipeDigest(previous) !== agentResumeRecipeDigest(candidate.data)) writeAgentResumeRecipe(meta, candidate.data);
  return candidate.data;
}

export const resumeResolutionSchema = z.object({ schema: z.literal("aiterm.agent-resume-resolution.v1"),
  launch_id: launchId, previous_launch_id: launchId, vendor_session_id: z.string().uuid(),
  attempt_digest: z.string().regex(/^[a-f0-9]{64}$/), recipe_digest: z.string().regex(/^[a-f0-9]{64}$/),
  resume_proof_digest: z.string().regex(/^[a-f0-9]{64}$/), native_digest: z.string().regex(/^[a-f0-9]{64}$/), at: z.iso.datetime(),
}).strict().refine(value => value.launch_id !== value.previous_launch_id);
export type AgentResumeResolution = z.infer<typeof resumeResolutionSchema>;
export function agentResumeRecordDigest(value: AgentResumeAttempt | AgentResumeNative): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
export function readAgentResumeResolution(meta: Launch): AgentResumeResolution | null {
  const value = read(meta, ".resume-resolution.json", resumeResolutionSchema);
  if (value && value.launch_id !== meta.launch_id) throw unavailable();
  return value;
}
export function writeAgentResumeResolution(meta: Launch, input: AgentResumeResolution): void {
  const value = resumeResolutionSchema.parse(input);
  if (value.launch_id !== meta.launch_id) throw unavailable();
  writeJson0600(file(meta, ".resume-resolution.json"), value);
}

export const recoveryOriginSchema = z.object({ schema: z.literal("aiterm.agent-resume-recovery-origin.v1"),
  launch_id: launchId, previous_launch_id: launchId, socket: z.string().min(1), at: z.iso.datetime(),
  failed_attempt_digest: z.string().regex(/^[a-f0-9]{64}$/), recipe_digest: z.string().regex(/^[a-f0-9]{64}$/),
  resume_proof_digest: z.string().regex(/^[a-f0-9]{64}$/), previous_native_digest: z.string().regex(/^[a-f0-9]{64}$/),
}).strict().refine(value => value.launch_id !== value.previous_launch_id);
export type AgentResumeRecoveryOrigin = z.infer<typeof recoveryOriginSchema>;
export function readAgentResumeRecoveryOrigin(meta: Launch): AgentResumeRecoveryOrigin | null {
  const value = read(meta, ".resume-recovery-origin.json", recoveryOriginSchema);
  if (value && value.launch_id !== meta.launch_id) throw unavailable();
  return value;
}
export function writeAgentResumeRecoveryOrigin(meta: Launch, input: AgentResumeRecoveryOrigin): void {
  const value = recoveryOriginSchema.parse(input);
  if (value.launch_id !== meta.launch_id) throw unavailable();
  writeJson0600(file(meta, ".resume-recovery-origin.json"), value);
}
/** This authorizes a cold resume source, never a successful stop or native liveness. */
export function confirmedAgentResumeRecoveryOrigin(meta: AgentMetadata): AgentResumeRecoveryOrigin | null {
  const origin = readAgentResumeRecoveryOrigin(meta);
  if (!origin) return null;
  const attempt = readAgentResumeAttempt({ aiterm_session: meta.aiterm_session, launch_id: origin.previous_launch_id });
  const recipe = readAgentResumeRecipe(meta), native = readAgentResumeNative(meta);
  if (meta.kind !== "codex" || meta.resumed_from !== origin.previous_launch_id || !attempt || attempt.state !== "failed"
    || attempt.next_launch_id !== meta.launch_id || agentResumeRecordDigest(attempt) !== origin.failed_attempt_digest
    || !recipe || recipe.vendor_session_id !== meta.vendor_session_id || agentResumeRecipeDigest(recipe) !== origin.recipe_digest
    || !native || agentResumeRecordDigest(native) !== origin.previous_native_digest) throw unavailable();
  return origin;
}
