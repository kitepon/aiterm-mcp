import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { createInterface } from "node:readline";
import { z } from "zod";
import { resolveWinPaneShell } from "./agent-resolver.js";
import { resolveAcpChildSpawn } from "./acp-machine-host.js";
import { realAntigravityHome } from "./harnesses/antigravity.js";

const optionSchema = z.object({
  id: z.string(), currentValue: z.unknown(),
  options: z.array(z.object({ value: z.string(), name: z.string().optional() })).optional(),
});
const replySchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.number(),
  error: z.unknown().optional(),
  result: z.object({
    protocolVersion: z.number().optional(),
    agentInfo: z.object({ version: z.string().optional() }).nullable().optional(),
    sessionId: z.string().optional(),
    configOptions: z.array(optionSchema).nullable().optional(),
  }).optional(),
});
type Result = NonNullable<z.infer<typeof replySchema>["result"]>;

const find = (result: Result, id: string) => result.configOptions?.find(item => item.id === id);
const currentValue = (result: Result, id: string) => {
  const value = find(result, id)?.currentValue;
  return typeof value === "string" ? value : null;
};

const agyTarget = (bin: string, args: string[]) => process.platform === "win32" && !/\.(?:exe|com|cmd|bat)$/i.test(bin)
  ? { command: resolveWinPaneShell("bash"), args: [bin, ...args] } : resolveAcpChildSpawn(bin, args);

/** Deletes the empty conversation this probe's session/new saved. Best effort: it never throws and never writes to stdout (the catalog). */
function removeProbeConversation(bin: string, id: string, version: string | null | undefined): void {
  // `conversations clean` exists since agy 1.5.19; what an older agy does with those arguments is unknown, so it is not asked.
  if (!z.uuid().safeParse(id).success || !version || version.localeCompare("1.5.19", undefined, { numeric: true }) < 0) return;
  try {
    const target = agyTarget(bin, ["conversations", "clean", "--yes", id]);
    // The caller kills the whole probe at 30 s: 15 s for ACP + 0.5 s for its exit + this limit must stay below that.
    const cleaned = spawnSync(target.command, target.args, { stdio: "ignore", windowsHide: true, timeout: 3_000, killSignal: "SIGKILL" });
    if (cleaned.status !== 0) return;
  } catch { return; }
  const brain = path.join(realAntigravityHome(), "brain", id);
  for (const dir of ["scratch", ".user_uploaded", ""]) try { fs.rmdirSync(path.join(brain, dir)); } catch { /* absent or not empty: keep */ }
}

// Reads the model families and each family's thought_level from a disposable ACP session. No prompt is ever sent.
async function probe(bin: string): Promise<void> {
  const cwd = process.cwd();
  const target = agyTarget(bin, ["acp"]);
  const child = spawn(target.command, target.args, { cwd, windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
  const closed = new Promise<void>(resolve => child.once("close", () => resolve()));
  const stop = () => { child.stdin.destroy(); child.kill("SIGKILL"); };
  let received = 0;
  child.stdout.on("data", (bytes: Buffer) => {
    received += bytes.length;
    if (received > 1024 * 1024) stop();
  });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  child.on("error", () => lines.close());
  child.stdin.on("error", () => lines.close());
  const timer = setTimeout(stop, 15_000);
  const replies = lines[Symbol.asyncIterator]();
  let id = 0;
  // Returns null when the agent refuses the request; throws when it stops answering.
  const call = async (method: string, params: object): Promise<Result | null> => {
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) + "\n");
    for (;;) {
      const line = await replies.next();
      if (line.done || received > 1024 * 1024) throw new Error("no reply");
      const reply = replySchema.safeParse(JSON.parse(line.value));
      if (!reply.success || reply.data.id !== id) continue;
      return reply.data.error ? null : reply.data.result ?? null;
    }
  };
  let complete = false;
  let created: string | null = null, version: string | null | undefined;
  try {
    const initialized = await call("initialize", { protocolVersion: 1, clientCapabilities: {} });
    if (initialized?.protocolVersion !== 1) throw new Error("initialize refused");
    version = initialized.agentInfo?.version;
    const session = await call("session/new", { cwd, mcpServers: [] });
    if (!session?.sessionId) throw new Error("session/new refused");
    created = session.sessionId;
    const set = (configId: string, value: string) => call("session/set_config_option", { sessionId: session.sessionId, configId, value });
    const initialModel = currentValue(session, "model");
    const initialEffort = currentValue(session, "thought_level");
    const models = [];
    for (const family of initialModel === null ? [] : find(session, "model")?.options ?? []) {
      let state: Result | null = session;
      if (family.value !== initialModel) {
        // agy carries the previous thought_level over, so every family is read from the initial model and level.
        if (!await set("model", initialModel!) || (initialEffort !== null && !await set("thought_level", initialEffort)))
          throw new Error("reset refused");
        state = await set("model", family.value);
        if (!state) continue;
        if (currentValue(state, "model") !== family.value) throw new Error("model switch unconfirmed");
      }
      const efforts = find(state, "thought_level")?.options?.map(option => option.value) ?? [];
      const level = currentValue(state, "thought_level");
      models.push({ id: family.value, display_name: family.name ?? null, efforts,
        default_effort: level !== null && efforts.includes(level) ? level : null });
    }
    process.stdout.write(JSON.stringify({ version: version ?? null, default_model: initialModel, models }));
    complete = true;
  } finally {
    clearTimeout(timer);
    lines.close();
    if (complete) child.stdin.end();
    else stop();
    const finish = setTimeout(stop, 500);
    await closed;
    clearTimeout(finish);
    if (created) removeProbeConversation(bin, created, version);
  }
}

probe(process.argv[2]).catch(() => { process.exitCode = 1; });
