// The antigravity-machine harness: Antigravity CLI run as one resident `agy acp` (ACP v1 JSON-RPC over stdio)
// under the shared acp-machine-host. Uses Google subscription OAuth (`oauth-personal`, no API keys).
// Contract: docs/architecture/antigravity-machine-adapter.md and docs/architecture/acp-machine-stream.md.
import { AitermError } from "../errors.js";
import { acpConfigValue, type AcpAdapter, type AcpConfigOption } from "./acp-seat.js";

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
  async configure({ model, effort }, seat) {
    const state = seat.idle();
    if (!state) return null;
    let offered = state.started?.config_option_ids ?? [];
    let options: AcpConfigOption[] | null = null, family: string | null = null;
    for (const [configId, value] of [["model", model], ["thought_level", effort]] as const) {
      if (value === null) continue;
      if (!offered.includes(configId)) throw new AitermError(`ANTIGRAVITY_ACP_CONFIG_UNSUPPORTED: ${configId} is not among this seat's settings.`, 2);
      options = await seat.call({ subtype: "set_config_option", configId, value });
      const now = acpConfigValue(options, "model"), level = acpConfigValue(options, "thought_level");
      // agy answers a composite catalog id (<family>-<effort>) with family-only model + thought_level, so the model step also accepts that readback.
      const confirmed = configId === "model" ? now === value || (now !== null && !!level && value === `${now}-${level}`)
        : level === value && (family === null || now === family);
      if (!options || !confirmed) throw new AitermError("ANTIGRAVITY_ACP_CONFIG_UNCONFIRMED: Could not confirm the current value from the official ACP.", 2);
      if (configId === "model") family = now;
      offered = options.flatMap(option => typeof option?.id === "string" ? [option.id] : []);
    }
    // The resume recipe needs the seat's model and the template to agree, so both hold the observed family, not the requested ID.
    const observed = acpConfigValue(options, "model");
    return { model: observed, ...(observed ? { readback: { model: observed, reasoning_effort: acpConfigValue(options, "thought_level") } } : {}) };
  },
};
