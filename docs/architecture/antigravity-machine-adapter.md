# Antigravity Machine Adapter (`antigravity-machine`)

`antigravity-machine` drives the Antigravity CLI (`agy`) over its native **ACP v1** JSON-RPC 2.0 stdio transport (`agy acp`), hosted inside Aiterm's shared `acp-machine-host` (`src/acp-machine-host.ts` + `src/harnesses/acp-seat.ts`).

## Verified CLI & Subscription Auth

- **Probed CLI**: `agy 1.5.8` (macOS Darwin 27.2.0 arm64)
- **Subscription authentication**: ACP `authenticate({ methodId: "oauth-personal" })` using the user's logged-in Google Antigravity account. Zero API keys or separate credit billing.
- **ACP handshake**:
  - `initialize` → `protocolVersion: 1`, `agentCapabilities: { loadSession: true, promptCapabilities: { image: true }, sessionCapabilities: { list: {} } }`, `authMethods: [{ id: "oauth-personal" }]`
  - `authenticate({ methodId: "oauth-personal" })`
  - Fresh launch: `session/new({ cwd, mcpServers: [] })` → assigns `sessionId` (recorded to `meta.vendor_session_id`)
  - Resume: `--verify-load-list` calls `session/list({ cwd })` BEFORE `session/load({ sessionId, cwd, mcpServers: [] })`

## Model catalog

Function flow: public `agent_models` → `listAgentModels` → Antigravity catalog adapter → bounded `agy acp` metadata probe. Both Antigravity harness names list model families (the `model` config option) with each family's `thought_level` choices. `default_model` is the family of the new session. CLI version comes from ACP `agentInfo`; `agy --version` runs only when `initialize` omits it.

Data flow: ACP `initialize` → empty `session/new` in the requested directory, reusing the CLI's cached authentication → for every family other than the initial one, set the session back to the initial model and level (`agy` carries the previous level over), switch with `session/set_config_option`, and read its `thought_level` options and current value (`efforts: []` when the family offers none) → `aiterm.agent-models.v1`. A family whose own switch is refused is left out. A failed initialize, session or reset, a timeout, or no model option returns the existing catalog error; there is no fallback to `agy models`. Notifications are skipped. The whole probe keeps the 15 s and 1 MiB limits and submits no prompts or sign-in requests.

Cleanup: `session/new` saves an empty conversation, and ACP offers no delete (agy 1.6.5). Once the `agy acp` child has closed, on success and on failure, the probe runs the official `agy conversations clean --yes <sessionId>` for the ID this child returned (UUID only; only when `agentInfo` says agy 1.5.19 or later, which added the command), then removes `brain/<sessionId>` with its `scratch` and `.user_uploaded` by `rmdir`, so only empty directories go. The output of `clean` is discarded because the probe's stdout is the catalog. A cleanup that fails never changes the catalog result; the conversation stays, as before. Limits: 15 s ACP + 0.5 s exit + 3 s cleanup must stay below the 30 s at which the caller kills the probe (that also leaves the conversation). The caller waits for the cleanup, about 1.3 s.

The TUI launcher and configure path keep `agy models` rows (effort-specific IDs) as an internal table and pass only the resolved row ID to `--model` / `/model`. `resolveAntigravityModel` maps the request onto a row:

| Request | Row |
| --- | --- |
| exact row, effort omitted or equal to its suffix | that row |
| exact row, other effort | the suffix replaced; must exist |
| family and effort | `<family>-<effort>` |
| family only | configure keeps the current level if that row exists; otherwise (and on launch) the family's `default_effort` from the ACP catalog |
| effort only | the current model (configure) or the default family (launch) with that effort |
| no matching row | refused; nothing changes |

Machine seats pass the requested ID to ACP unchanged, including older composite IDs: launch, resume and configure do no catalog lookup, and saved recipes are not migrated.

## Fail-Closed Resume (`--verify-load-list`)

Live probing of `agy 1.5.8` showed that `agy acp`'s `session/load` does **not** return a JSON-RPC error when given a nonexistent `sessionId` — it silently succeeds with an empty session.
To enforce Aiterm's fail-closed resume contract (never silently start a fresh conversation when the saved conversation is absent), `antigravity-machine` passes `--verify-load-list` on resume. `acp-machine-host` paginates `session/list({ cwd, cursor? })` across `nextCursor` until the target `sessionId` is found or a definitive end (or cursor cycle) is reached, and fails closed (`session_open_failed`, stage `session/load`, never calling `session/load` or `session/new`) if the target `sessionId` is absent.

With a confirmed missing native seat and a valid retained machine recipe, [strict launch or ordinary send](restart-resume-only.md) enters the same resume path. Strict launch submits no prompt. Ordinary send submits only the requested input after the original conversation loads. A recipe that names secrets needs strict launch with the current secret environment before send.

## Advertised Modes & Config Options (`agy 1.5.8`)

- **Modes** (`session/set_mode`): `default`, `accept-edits`, `auto`, `plan`
- **Config options** (`session/set_config_option`):
  - `model` (the families advertised by the logged-in account)
  - `thought_level` (`low`, `medium`, `high`, etc. — mapped from `reasoning_effort`)
  - `mode` (`default`, `accept-edits`, `auto`, `plan`)
- **`agent_configure` readback (composite catalog IDs)**: `agy acp` lists composite catalog IDs (`<family>-<effort>`, e.g. `gemini-4-neon-high`) in `models.availableModels`, but its `configOptions` report `model` as the family only (`gemini-4-neon`) paired with `thought_level` (`high`). Setting `model` to a composite ID is accepted and read back as family + effort, so `configureAntigravityMachineSeat` confirms the `model` step when `observedModel === value` OR (`observedEffort` is a non-empty string and `value === ${observedModel}-${observedEffort}`). That observed family is the confirmed family. A later `thought_level` step in the same call (a caller `effort` that differs from the ID's suffix) must read back `thought_level === effort` and the same `observedModel` as the confirmed family. Any other readback (different family or effort) is refused with `ANTIGRAVITY_ACP_CONFIG_UNCONFIRMED`. The receipt's `model` keeps the requested ID; `meta.model` holds the observed family, the same value as the resume template (the resume recipe needs both to match); `acp_readback` reports the final `{ model: observed family, reasoning_effort: observed thought_level }`.
- **Read-only (`write_scope: "read-only"`)**: passes `--sandbox` to `agy acp` and applies `--initial-mode plan` (plus host-side read-only mode/config enforcement).
- **Turbo**: `agent_launch(harness: "antigravity-machine", auto_approve: true)` starts `agy acp --dangerously-skip-permissions` (verified CLI flag in 1.5.20). The flag auto-approves all native tool permission requests. A new seat defaults to normal ACP approval. An omitted field on resume retains the saved choice, and `false` turns it off for the new process. `write_scope: "read-only"` and Turbo cannot be combined. Project trust, ACP response handling, and shared Antigravity settings are independent. The launch receipt returns the applied Boolean. The existing Antigravity machine and Turbo remote launch preflight requires Aiterm 0.70.130 or later. Mid-turn steer: the host runs with `--concurrent-steer` ([acp-machine-host](acp-machine-host.md)).
- **Caller system prompt / extra dirs**: passes `--add-dir <dir>` when Antigravity caller context dir is prepared.

## Public Operations & Unsupported Surface

- **Supported**: `agent_launch(harness: "antigravity-machine")`, `pty_send` (text + structured `image` blocks), `aiterm-wait` / `observeAgentDone`, `pty_read(agent_transcript: true)`, `stream_read`, launch-fenced `stream_send` (`control`, `response`, `user`), `pty_key("C-c")` / `interrupt`, `hibernate`, `resume` (new `launch_id`, same `vendor_session_id`), `pty_close`.
- **Unsupported**:
  - `fork_from`: restricted to `claude-code` / `codex-cli` (ADR 0140).
  - `settings_env` / `configuration_root`: Claude-only.
  - `fast`: Antigravity CLI has no fast-mode contract.
  - TUI screen capture (`pty_read(screen: true)`) and TUI `agent_approval` (use `stream_read` / `stream_send`).

## Caller MCP on a new launch of a saved session

    Caller MCP template (header references) → Aiterm resume recipe
    Resume recipe or explicit replacement + new launch environment → vendor caller config → vendor process

Servers may be http or (0.70.193) stdio `{command, args, env}`; stdio env references are resolved into the 0600 file and their secret names count like header names. An explicit `mcp_config` on Antigravity machine resume replaces the caller-owned set. Pass `{mcpServers: {}}` to remove that set. Omit the field to retain the saved set. The vendor account and session ID are unchanged. The resume recipe retains the validated caller configuration with environment references intact. Before starting the resumed process, the adapter regenerates its caller config from the new seat environment. Seat and launch headers then describe the new Aiterm launch while the vendor session stays the same. Resolved environment values are excluded from the recipe and the ACP event stream.
