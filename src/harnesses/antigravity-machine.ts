// The antigravity-machine harness: Antigravity CLI run as one resident `agy acp` (ACP v1 JSON-RPC over stdio)
// under the shared acp-machine-host. Uses Google subscription OAuth (`oauth-personal`, no API keys).
// Contract: docs/architecture/antigravity-machine-adapter.md and docs/architecture/acp-machine-stream.md.
import { AitermError } from "../errors.js";
import { acpConfigValue, acpQuotaReader, type AcpAdapter, type AcpConfigOption } from "./acp-seat.js";

function parseAgyResetDurationMs(spec: string | undefined): number | null {
  if (!spec) return null;
  const match = /^(?:(\d+)d)?(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(spec);
  if (!match || !match[0]) return null;
  const days = Number(match[1] ?? 0);
  const hours = Number(match[2] ?? 0);
  const minutes = Number(match[3] ?? 0);
  const seconds = Number(match[4] ?? 0);
  return (((days * 24 + hours) * 60 + minutes) * 60 + seconds) * 1000;
}

// agy account-quota banners reword between versions; match by shape, not exact sentence: one short "⚠" line naming a limit/quota being reached, with a reset time or the known switch/upgrade hint.
function matchAntigravityQuota(text: string): { message: string; individual: boolean; resetDurationMs: number | null } | null {
  const t = text.trim();
  if (!t.startsWith("\u26a0") || t.includes("\n") || t.length > 300) return null;
  if (/\bGemini\s+(?:\w+\s+)?(?:quota|limit)/i.test(t)) return null; // Gemini's own allowance is not a third-party exhaustion; falling back to Gemini would not help
  if (!/\b(?:limit|quota)\b/i.test(t) || !/\breach(?:ed|es|ing)?\b/i.test(t)) return null;
  const hasReset = /\bResets?\s+(?:in\s+(?:\d+d)?(?:\d+h)?(?:\d+m)?(?:\d+s)?|at\s+\S+)/i.test(t) || /\b\d{1,2}:\d{2}\b|\b20\d{2}-\d{2}-\d{2}\b/.test(t);
  if (!hasReset && !/\b(?:switch to Gemini|upgrade your subscription)\b/i.test(t)) return null;
  return {
    message: t.replace(/^\u26a0\s*/, ""),
    individual: /\bindividual\b/i.test(t),
    resetDurationMs: parseAgyResetDurationMs(/\bResets?\s+in\s+((?:\d+d)?(?:\d+h)?(?:\d+m)?(?:\d+s)?)\b/i.exec(t)?.[1]),
  };
}

function isAcpEndTurnReply(line: string, rpcId: number): boolean {
  try {
    const reply = JSON.parse(line);
    return reply?.jsonrpc === "2.0"
      && reply.id === rpcId
      && reply.method === undefined
      && reply.error === undefined
      && reply.result?.stopReason === "end_turn";
  } catch {
    return false;
  }
}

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
  turnReader(meta, cursor) {
    // agy ends a turn of a used-up plan as a normal one whose whole answer is the banner.
    let last = "", text = "", bannerOnly = true;
    return acpQuotaReader(meta, cursor, {
      line(line) {
        last = line;
        if (!bannerOnly || !line.includes("session/update")) return;
        try {
          const msg = JSON.parse(line);
          if (msg?.method !== "session/update" || msg.params?.sessionId !== meta.vendor_session_id) return;
          const update = msg.params.update;
          if (update?.sessionUpdate === "agent_message_chunk") {
            if (update.content?.type === "text" && typeof update.content.text === "string") text += update.content.text;
            else bannerOnly = false;
            if (text.length > 512) bannerOnly = false;
          } else if (["tool_call", "tool_call_update", "agent_thought_chunk"].includes(update?.sessionUpdate)) bannerOnly = false;
        } catch { /* ignore malformed update */ }
      },
      used(completed, rpcId) {
        if (completed.is_error || completed.stop_reason !== "end_turn" || !bannerOnly || !isAcpEndTurnReply(last, rpcId)) return null;
        const matched = matchAntigravityQuota(text);
        if (!matched) return null;
        const at = Date.parse(completed.at);
        return { outcome: "rate_limited", rate_limit: matched.message,
          reset_at: matched.resetDurationMs !== null && Number.isFinite(at) ? new Date(at + matched.resetDurationMs).toISOString() : null,
          quota_exhaustion: matched.individual
            ? { source: "antigravity_acp", group: "individual", reason: "individual_quota_reached" }
            : { source: "antigravity_acp", group: "third_party", reason: "third_party_quota_reached" } };
      },
    });
  },
};
