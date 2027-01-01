// The antigravity-machine harness: Antigravity CLI run as one resident `agy acp` (ACP v1 JSON-RPC over stdio)
// under the shared acp-machine-host. Uses Google subscription OAuth (`oauth-personal`, no API keys).
// Contract: docs/architecture/antigravity-machine-adapter.md and docs/architecture/acp-machine-stream.md.
import type { AcpAdapter } from "./acp-seat.js";

export const antigravityAcp: AcpAdapter = {
  harness: "antigravity-machine",
  host: ({ mode, bin, model, effort, prompt, meta, readOnly }) => ({
    childArgv: [bin, "acp", ...(meta.antigravity_caller_mcp_dir ? ["--add-dir", meta.antigravity_caller_mcp_dir] : []),
      ...(readOnly ? ["--sandbox"] : meta.auto_approve === true ? ["--dangerously-skip-permissions"] : [])],
    authMethod: "oauth-personal",
    initialModel: model,
    initialMode: readOnly ? "plan" : null,
    initialConfigs: effort ? [{ configId: "thought_level", value: effort }] : [],
    steerCall: "session/prompt",
    // agy acp 1.5.8 silently creates an empty session when session/load receives an unknown ID;
    // checking session/list first makes a missing session fail closed without implicit creation.
    verifyLoadViaList: mode === "load",
    prompt,
  }),
};
