#!/usr/bin/env node
import { updateLocal, updateRemote, resolveTargetVersion, VERSION_RE, UpdateError, type UpdateResult } from "./update.js";
import { remoteTargetSchema } from "./remote-contract.js";

const usage = "Usage: aiterm-update [--version <version|latest>] [--host <ssh-name>]... [--no-local] [--check] [--json]\n" +
  "Updates Aiterm on this machine and on the given SSH hosts to the same version, then reruns aiterm-setup on each.\n" +
  "--host is a connection name from ~/.ssh/config or a host name; hosts are not saved. --check only reports the current and target versions without swapping anything.\n" +
  "An aiterm-mcp that was already running keeps the old version until the AI client (Claude Code, Codex, ...) restarts it. Terminal sessions are kept.\n" +
  "-h, --help prints this and exits 0.\n";

const args = process.argv.slice(2);
let spec = "latest";
let json = false;
let check = false;
let local = true;
const hosts: string[] = [];
try {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--help" || arg === "-h") { process.stdout.write(usage); process.exit(0); }
    else if (arg === "--json") json = true;
    else if (arg === "--check") check = true;
    else if (arg === "--no-local") local = false;
    else if (arg === "--version" && args[i + 1]) spec = args[++i];
    else if (arg === "--host" && args[i + 1]) hosts.push(args[++i]);
    else throw new UpdateError("usage", usage.trimEnd());
  }
  if (!local && hosts.length === 0) throw new UpdateError("usage", "--no-local requires --host");
  const targets = hosts.map((host) => {
    const parsed = remoteTargetSchema.safeParse({ host });
    if (!parsed.success) throw new UpdateError("host_invalid", `Invalid host: ${host}`);
    return parsed.data;
  });
  // 全端末を同じ版へ揃えるため、版の解決はこの端末で1回だけ行う。
  const version = VERSION_RE.test(spec) ? spec : resolveTargetVersion(spec);
  const results: UpdateResult[] = [];
  // この端末を先に更新する。失敗しても別端末の更新は続ける。
  if (local) results.push(updateLocal({ version, check }));
  results.push(...await Promise.all(targets.map((target) => updateRemote(target, version, check))));
  const ok = (r: UpdateResult) => ["updated", "already_current", "checked"].includes(r.status)
    && (r.status === "checked" || r.setup_status === "ready" || r.setup_status === "restart_required");
  const restart = results.some((r) => r.setup_status === "restart_required");
  if (json) {
    process.stdout.write(`${JSON.stringify({ schema: "aiterm.update-run.v1", version, results })}\n`);
  } else {
    for (const r of results) {
      const versions = r.from_version && r.to_version && r.from_version !== r.to_version ? `${r.from_version} → ${r.to_version}` : (r.to_version ?? r.from_version ?? "?");
      const setup = r.setup_status ? ` setup=${r.setup_status}${r.setup_reason_code ? `(${r.setup_reason_code})` : ""}` : "";
      // 入れ替えた時だけ、動いているaiterm-mcpは旧版のcodeで動いている。
      const servers = r.running_servers ? ` ${r.status === "updated" ? "old-version " : ""}running aiterm-mcp=${r.running_servers}` : "";
      const kept = r.retire?.seats.filter((seat) => seat.outcome !== "hibernated" && seat.outcome !== "ended") ?? [];
      const retire = r.retire ? ` hibernated seats=${r.retire.seats.filter((seat) => seat.outcome === "hibernated").length}${kept.length ? ` seats left on the old version=${kept.map((seat) => `${seat.session_id}(${seat.reason ?? seat.outcome})`).join(",")}` : ""}` : "";
      const reason = r.reason_code ? ` reason=${r.reason_code}` : "";
      process.stdout.write(`${r.target}: ${r.status} ${versions}${setup}${servers}${retire}${reason}${r.message ? `\n  ${r.message}` : ""}\n`);
    }
  }
  process.exitCode = results.every(ok) ? (restart ? 3 : 0) : 2;
} catch (error) {
  process.stderr.write(`aiterm-update: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 2;
}
