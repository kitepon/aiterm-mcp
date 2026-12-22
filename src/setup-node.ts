import { accessSync, constants } from "node:fs";
import { fileURLToPath } from "node:url";
import { SetupError } from "./setup-platform.js";

// HomebrewのCellar実体は更新で消える。保存する起動先には同じformulaのoptを使う。
export function setupNodeExecutable(executable = process.execPath): string {
  const brew = /^(.*)\/Cellar\/(node(?:@\d+)?)\/[^/]+\/bin\/node$/.exec(executable);
  if (!brew) return executable;
  const node = `${brew[1]}/opt/${brew[2]}/bin/node`;
  try { accessSync(node, constants.X_OK); }
  catch { throw new SetupError("node_runtime_unavailable", "Cannot run the Homebrew Node launcher. Check the Node installation"); }
  return node;
}

/** Public (bellteam-boundary.md): how to start this package's MCP server, the shape aiterm-setup writes. No npm call. */
export function mcpRegistration(): { command: string; args: string[] } {
  return { command: setupNodeExecutable(), args: [fileURLToPath(new URL("./index.js", import.meta.url))] };
}
