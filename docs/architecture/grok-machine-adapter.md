# Grok ACP machine adapter (`grok-machine`)

Harness identifier: `grok-machine` (vendor `grok`, protocol `acp`).
Modules: `src/harnesses/grok-machine.ts`, `src/harnesses/acp-seat.ts`, `src/acp-machine-host.ts`, `src/acp-machine-stream.ts`, `src/machine-seat.ts`.

## Function and data-flow diagram

```mermaid
flowchart LR
  Caller["Public MCP / Core<br/>agent_launch / pty_send / stream_read / stream_send<br/>aiterm-wait / pty_read / pty_close(hibernate)"] --> Driver["MachineSeatDriver<br/>(grok-machine)"]
  Driver --> Host["acp-machine-host.js<br/>--mode new | load<br/>--initial-model / --initial-config reasoning_effort=...<br/>--mcp-servers-file"]
  Host -->|"stdio JSON-RPC 2.0 (ACP v1)"| CLI["grok agent stdio<br/>(cached_token ~/.grok/auth.json)"]
  Host --> Stream["<session>.<launch>.acp-stream.jsonl"]
  Host --> State["<session>.<launch>.acp-machine-state.json"]
  Stream --> Wait["observeAcpDone / acpMachineTranscriptText"]
  State --> Obs["pty_observe / hibernate / resume"]
```

## Contract details

- **Authentication**: Cached Grok subscription token (`~/.grok/auth.json`, validated by `resolveAndValidateGrokAuth`; no API keys). `grok agent stdio` opens `session/new` directly using `cached_token`.
- **Model & reasoning effort**: Applied via ACP `session/set_config_option` (`configId: "model"` and `configId: "reasoning_effort"`) before settling to `idle` (failing open on error).
- **Caller & user-config MCP**: Because `grok 1.0.106 agent stdio` does not read `$HOME/.grok/config.toml` when `cwd != $HOME`, `grok-machine` reads enabled `[mcp_servers.<name>]` entries (both stdio `command`/`args`/`env` such as the canonical `aiterm` registration and HTTP/SSE `url`/`headers`/`bearer_token_env_var`) from `meta.grok_home ?? realGrokHome()/config.toml` and merges them with explicit caller MCP entries from `grok_caller_mcp_file` (caller overrides same-name user entries when present) on both `session/new` and `session/load`. Inside `acp-machine-host`, `bearer_token_env_var` and `${VAR}` header references are resolved in-memory from the seat's private environment (E8) before sending to `session/new` / `session/load`. Raw `session/new` and `session/load` replies are redacted from the retained stream and failure diagnostics are sanitized (`code` and fixed message only, omitting raw `data.code`/`message`) so resolved header values cannot leak even if an agent or proxy echoes request material. Missing/malformed caller MCP definitions or missing bearer credentials fail closed (never silently dropped, and secrets are never written to stream/state/recipe files). Verified live on `grok 1.0.106` (`mcpCapabilities.http: true` + stdio `tools/list`).
- **Steer**: queued and run as the next turn. `grok agent stdio` serializes prompts itself, so there is no mid-turn steer.
- **`auto_approve`**: applied by the ACP host only (it selects the allow option of each `session/request_permission` the CLI sends); `grok agent stdio` takes no launch flag for it. Defaults to off and is kept on resume unless the caller passes a value. A remote terminal needs Aiterm 0.70.192 or later.
- **Images**: Validated structured images passed to `pty_send` / `agent_launch` are encoded as ACP v1 `{ type: "image", data, mimeType }` blocks (`100 MiB`/file, `100 MiB`/total, POSIX `O_NONBLOCK` + same-fd `fstatSync`).
- **Resume & fail-closed `session/load`**: Hibernate records the Grok-assigned `vendor_session_id`; resume opens a new Aiterm `launch_id` with `--mode load --session <vendor_session_id>`. Unknown session IDs fail (`FS_NOT_FOUND` -> `AGENT_RESUME_FAILED`) without falling back to `session/new`.
- **Unsupported on `grok-machine`**:
  - `write_scope` (including `read-only`): live probing on `grok 1.0.92` proved `grok agent stdio` ignores both `--sandbox read-only` and `GROK_SANDBOX=read-only` (silently writing files to disk) and advertises no ACP `modes`. `agent_launch(harness: "grok-machine", write_scope: ...)` therefore returns an explicit typed refusal (`AGENT_LAUNCH_NOT_STARTED` / `aiterm.agent-launch-error.v1`, phase `"input"`) before creating a seat.
  - TUI screen `agent_approval`, `session/set_mode`, `fork_from`, and `configuration_root`.

Caller stdio entries (0.70.193) are read from the same agent file and sent as `{name, command, args, env: [{name, value}]}` with no `type`, on both `session/new` and `session/load`.

## Caller MCP on a new launch of a saved session

A resume uses the saved set and ignores `mcp_config` ([resume rule](launch-identity-input.md)).

    Caller MCP template (header references) → Aiterm resume recipe
    Resume recipe + new launch environment → vendor caller config → vendor process

The resume recipe retains the validated caller configuration with environment references intact. Before starting the resumed process, the adapter regenerates its caller config from the new seat environment. Seat and launch headers then describe the new Aiterm launch while the vendor session stays the same. Resolved environment values are excluded from the recipe and the ACP event stream.
