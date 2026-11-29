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
- **Caller MCP**: Caller MCP servers from `grok_caller_mcp_file` are forwarded via `--mcp-servers-file` into ACP `session/new` / `session/load`.
- **Images**: Validated structured images passed to `pty_send` / `agent_launch` are encoded as ACP v1 `{ type: "image", data, mimeType }` blocks (`4 MiB`/file, `5 MiB`/total, POSIX `O_NONBLOCK` + same-fd `fstatSync`).
- **Resume & fail-closed `session/load`**: Hibernate records the Grok-assigned `vendor_session_id`; resume opens a new Aiterm `launch_id` with `--mode load --session <vendor_session_id>`. Unknown session IDs fail (`FS_NOT_FOUND` -> `AGENT_RESUME_FAILED`) without falling back to `session/new`.
- **Unsupported on `grok-machine`**: TUI screen `agent_approval`, `session/set_mode` (Grok `1.0.92` advertises `configOptions: [model, reasoning_effort]` and no `modes`), `fork_from`, and `configuration_root`.
