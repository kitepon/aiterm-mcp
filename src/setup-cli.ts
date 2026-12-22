#!/usr/bin/env node
import { runSetup, runParentHooksSetup } from "./setup.js";
import { removeClaudeParentHooks, removeCursorParentHooks } from "./setup-integrations.js";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { configureCodexSteer, codexSteerSelected, type CodexSteerAction } from "./setup-codex-hooks.js";

const SETUP_USAGE = [
  "Usage: aiterm-setup [--json] [--codex-steer enable|disable|status]",
  "Prepares dependencies, registers Aiterm with AI clients, and checks that MCP and the terminal really work.",
  "In an interactive run you can choose Aiterm alone or Aiterm with Codex Desktop Steer. Codex Steer hooks work on macOS, Windows and Linux and need a Codex restart the first time (this prompt appears on macOS and Windows; on Linux use --codex-steer enable). Only auto-waking a sleeping Codex Desktop thread is limited to macOS and Windows.",
  "--codex-steer disable removes the dedicated hook; status checks the official hook registration, its approval and whether a restart is needed. The old relay is removed after the hook is installed.",
  "--json runs without prompts and keeps the current Steer choice.",
  "",
  "Other forms:",
  "  aiterm-setup --hooks-only [--json]                   Register only the Claude Code and Cursor parent-delivery hooks (does not touch MCP registration, dependencies or Codex Steer)",
  "  aiterm-setup --remove-claude-parent-hooks            Remove the Claude-only hook before going back to an older version",
  "  aiterm-setup --remove-cursor-parent-hooks            Remove the Cursor-only hook before going back to an older version",
  "  aiterm-setup hook-entries --json --home <p> --state-root <p> --socket <p> --steer-provider <p> [--codex-binary <p>] [--clients claude,cursor,codex]",
  "                                                       For a caller that writes the CLI config files itself: print only Aiterm's hook entries (writes no CLI files)",
  "  -h, --help                                           Show this help (exit 0)",
  "",
].join("\n");

const args = process.argv.slice(2);
if (args.length === 1 && args[0] === "--remove-claude-parent-hooks") {
  try {
    const status = removeClaudeParentHooks(join(process.env.CLAUDE_CONFIG_DIR ?? join(process.env.HOME ?? homedir(), ".claude"), "settings.json"));
    process.stdout.write(`${JSON.stringify({ schema: "aiterm.claude-parent-hooks-remove-result.v1", status })}\n`);
  } catch (error) {
    process.stderr.write(`aiterm-setup: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 2;
  }
} else if (args.length === 1 && args[0] === "--remove-cursor-parent-hooks") {
  try {
    const status = removeCursorParentHooks(join(process.env.CURSOR_HOME ?? join(process.env.HOME ?? homedir(), ".cursor"), "hooks.json"));
    process.stdout.write(`${JSON.stringify({ schema: "aiterm.cursor-parent-hooks-remove-result.v1", status })}\n`);
  } catch (error) {
    process.stderr.write(`aiterm-setup: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 2;
  }
} else if (args[0] === "hook-entries") {
  // bd14 (setup-update.md): print the hooks Aiterm needs; the caller writes the CLI files. Errors: exit 2, nothing on stdout.
  // aiterm.hook-entries.v1 (0.70.109). The old name harness-entries (bellteam.harness-entries.v1) is gone since the final drop (a532b2z).
  try {
    const flags = new Map<string, string>(); let json = false;
    for (let i = 1; i < args.length; i++) {
      if (args[i] === "--json" && !json) json = true;
      else if (["--home", "--state-root", "--socket", "--steer-provider", "--codex-binary", "--clients"].includes(args[i])
        && !flags.has(args[i]) && args[i + 1] !== undefined) flags.set(args[i], args[++i]);
      else throw new Error(`Usage: aiterm-setup ${args[0]} --json --home <p> --state-root <p> --socket <p> --steer-provider <p> [--codex-binary <p>] [--clients claude,cursor,codex]`);
    }
    if (!json || !flags.has("--home") || !flags.has("--state-root") || !flags.has("--socket") || !flags.has("--steer-provider"))
      throw new Error("--json, --home, --state-root, --socket and --steer-provider are required");
    const entries = await (await import("./native-setup.js")).nativeHookEntries(flags.get("--home")!, { stateRoot: flags.get("--state-root")!, socket: flags.get("--socket")!,
      providerFile: flags.get("--steer-provider")!, codexBinary: flags.get("--codex-binary"),
      clients: flags.get("--clients")?.split(",") as ("claude" | "cursor" | "codex")[] | undefined });
    process.stdout.write(`${JSON.stringify(entries)}\n`);
  } catch (error) {
    process.stderr.write(`aiterm-setup: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 2;
  }
} else if (args.includes("--hooks-only")) {
  // 利用者や他製品がMCP登録を所有する環境向け。hookの登録だけを行い、stdoutへは結果のJSONだけを出す。
  if (args.some(arg => !["--hooks-only", "--json"].includes(arg)) || new Set(args).size !== args.length) {
    process.stderr.write("aiterm-setup: Usage: aiterm-setup --hooks-only [--json]\n");
    process.exitCode = 2;
  } else {
    const result = runParentHooksSetup();
    process.stdout.write(`${JSON.stringify(result)}\n`);
    process.exitCode = result.status === "ready" ? 0 : 2;
  }
} else if (args.length === 1 && ["--help", "-h"].includes(args[0])) {
  process.stdout.write(SETUP_USAGE);
} else {
  try {
    let action: CodexSteerAction | undefined;
    let json = false;
    for (let i = 0; i < args.length; i++) {
      if (args[i] === "--json" && !json) json = true;
      else if (args[i] === "--codex-steer" && !action && ["enable", "disable", "status"].includes(args[i + 1])) action = args[++i] as CodexSteerAction;
      else throw new Error("Usage: aiterm-setup [--json] [--codex-steer enable|disable|status]");
    }
    const onlySteer = action === "disable" || action === "status";
    if (!action && !json && process.stdin.isTTY && process.stderr.isTTY && ["darwin", "win32"].includes(process.platform)) {
      const enabled = codexSteerSelected();
      const prompt = createInterface({ input: process.stdin, output: process.stderr });
      try {
        const answer = (await prompt.question(`Install mode: 1=Aiterm alone (official queue delivery), 2=enable Steer and resume-after-finish for Codex Desktop [${enabled ? "2" : "1"}]: `)).trim();
        if (answer && !["1", "2"].includes(answer)) throw new Error("Choose 1 or 2 for the install mode");
        action = (answer || (enabled ? "2" : "1")) === "2" ? "enable" : "disable";
      } finally { prompt.close(); }
    }
    const result = onlySteer
      ? { schema: "aiterm.codex-steer-result.v1", ...await configureCodexSteer(action) }
      : await runSetup({ codex_steer: action });
    process.stdout.write(`${JSON.stringify(result)}\n`);
    process.exitCode = ["ready", "disabled"].includes(result.status) ? 0 : result.status === "restart_required" ? 3 : 2;
  } catch (error) {
    process.stderr.write(`aiterm-setup: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 2;
  }
}
