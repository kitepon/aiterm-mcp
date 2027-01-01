// The cursor-machine harness: Cursor Agent run as one resident `cursor-agent acp` (ACP v1 JSON-RPC over stdio)
// under the shared acp-machine-host. Shares with cursor.ts only the binary, Cursor subscription login (`cursor_login`),
// and caller plugin MCP wiring; launch, stream, wait, transcript, and resume run through ACP v1 data contracts.
// Contract: docs/architecture/cursor-machine-adapter.md and docs/architecture/acp-machine-stream.md.
import { cursorOwnBin } from "../agent-resolver.js";
import type { AcpAdapter } from "./acp-seat.js";
import { cursorModelArgument, cursorPromptWithLineage, validateCursorModelEffort } from "./cursor.js";

export const cursorAcp: AcpAdapter = {
  harness: "cursor-machine",
  host({ bin, model, effort, prompt, meta, readOnly }) {
    validateCursorModelEffort(model, effort);
    return {
      // Cursor's non-interactive MCP/workspace trust flags and the caller plugin dir go before the `acp` subcommand.
      // Model and mode are applied through ACP session/set_model and session/set_mode (CLI --model/--mode are ignored by `acp`).
      childArgv: [cursorOwnBin(bin), "--approve-mcps", "--trust",
        ...(meta.cursor_caller_mcp_dir ? ["--plugin-dir", meta.cursor_caller_mcp_dir] : []), "acp"],
      authMethod: "cursor_login",
      initialModel: cursorModelArgument(model, effort, meta.fast === true),
      initialMode: readOnly ? "ask" : null,
      steerCall: "session/prompt",
      prompt: prompt ? cursorPromptWithLineage(meta, prompt) : null,
    };
  },
};
