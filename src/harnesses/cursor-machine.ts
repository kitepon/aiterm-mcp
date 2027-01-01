// The cursor-machine harness: Cursor Agent run as one resident `cursor-agent acp` (ACP v1 JSON-RPC over stdio)
// under the shared acp-machine-host. Shares with cursor.ts only the binary, Cursor subscription login (`cursor_login`),
// and caller plugin MCP wiring; launch, stream, wait, transcript, and resume run through ACP v1 data contracts.
// Contract: docs/architecture/cursor-machine-adapter.md and docs/architecture/acp-machine-stream.md.
import { cursorOwnBin, resolveAgentBin } from "../agent-resolver.js";
import { AitermError } from "../errors.js";
import { FastModeError } from "../fast-mode.js";
import type { AcpAdapter } from "./acp-seat.js";
import { assertCursorModelAvailable, cursorModelArgument, cursorModelChoices, cursorModelIsFastVariant, cursorPromptWithLineage, validateCursorModelEffort } from "./cursor.js";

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
  async configure({ model, effort, fast }, seat) {
    const { meta } = seat;
    validateCursorModelEffort(model, effort);
    if (!model && effort) throw new AitermError("To change Cursor reasoning_effort, specify model as well", 2);
    const bin = meta.agent_executable ?? resolveAgentBin("cursor"), cwd = meta.cwd ?? process.cwd();
    if (model && bin) {
      await assertCursorModelAvailable(bin, cwd, model, effort);
      if (fast === true && !cursorModelIsFastVariant(model)) {
        const fastIds = Object.keys((await cursorModelChoices(bin, cwd)).fast_ids ?? {});
        if (!fastIds.some(key => key === model || key.startsWith(`${model}-`)))
          throw new FastModeError("FAST_MODE_NOT_SUPPORTED", `Cursor ${model} has no fast version. Settings were not changed.`);
      }
    }
    const state = seat.idle();
    if (!state) return null;
    const base = (model ?? meta.model ?? state.current?.model ?? state.started?.model)?.replace(/-fast$/, "");
    if (base) await seat.call({ subtype: "set_model", modelId: cursorModelArgument(base, effort, fast ?? meta.fast === true)! });
    else if (fast === true) throw new FastModeError("FAST_MODE_UNCONFIRMED", "Could not confirm the current model of the Cursor machine seat.");
    return { model, fast };
  },
};
