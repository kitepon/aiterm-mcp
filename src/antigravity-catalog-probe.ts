import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { z } from "zod";
import { resolveWinPaneShell } from "./agent-resolver.js";
import { resolveAcpChildSpawn } from "./acp-machine-host.js";

const replySchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.number(),
  error: z.unknown().optional(),
  result: z.object({
    protocolVersion: z.number().optional(),
    sessionId: z.string().optional(),
    models: z.object({ currentModelId: z.string().optional() }).nullable().optional(),
    configOptions: z.array(z.object({ id: z.string(), currentValue: z.unknown() })).nullable().optional(),
  }).optional(),
});

async function probe(bin: string): Promise<void> {
  const cwd = process.cwd();
  const target = process.platform === "win32" && !/\.(?:exe|com|cmd|bat)$/i.test(bin)
    ? { command: resolveWinPaneShell("bash"), args: [bin, "acp"] } : resolveAcpChildSpawn(bin, ["acp"]);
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
  let complete = false;
  const call = (id: number, method: string, params: object) => {
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  };
  try {
    let expected = 1;
    call(expected, "initialize", { protocolVersion: 1, clientCapabilities: {} });
    for await (const line of lines) {
      if (received > 1024 * 1024) break;
      const reply = replySchema.safeParse(JSON.parse(line));
      if (!reply.success || reply.data.id !== expected) continue;
      const { error, result } = reply.data;
      if (error || !result) break;
      if (expected === 1 && result.protocolVersion === 1) {
        call(++expected, "authenticate", { methodId: "oauth-personal" });
      } else if (expected === 2) {
        call(++expected, "session/new", { cwd, mcpServers: [] });
      } else if (expected === 3 && result.sessionId) {
        const option = (id: string) => {
          const value = result.configOptions?.find(item => item.id === id)?.currentValue;
          return typeof value === "string" ? value : null;
        };
        process.stdout.write(JSON.stringify({
          model: result.models?.currentModelId ?? null,
          family: option("model"),
          effort: option("thought_level"),
        }));
        complete = true;
        return;
      } else break;
    }
    process.exitCode = 1;
  } finally {
    clearTimeout(timer);
    lines.close();
    if (complete) child.stdin.end();
    else stop();
    const finish = setTimeout(stop, 500);
    await closed;
    clearTimeout(finish);
  }
}

probe(process.argv[2]).catch(() => { process.exitCode = 1; });
