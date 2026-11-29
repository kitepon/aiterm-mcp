# Cursor ACP machine adapter (`cursor-machine`)

Harness identifier: `cursor-machine` (vendor `cursor`, protocol `acp`).
Modules: `src/harnesses/cursor-machine.ts`, `src/harnesses/acp-seat.ts`, `src/acp-machine-host.ts`, `src/acp-machine-stream.ts`, `src/machine-seat.ts`.

## Function and data-flow diagram

```mermaid
flowchart LR
  Caller["Public MCP / Core<br/>agent_launch / pty_send / stream_read / stream_send<br/>aiterm-wait / pty_read / pty_close(hibernate)"] --> Driver["MachineSeatDriver<br/>(cursor-machine)"]
  Driver --> Host["acp-machine-host.js<br/>--auth-method cursor_login<br/>--mode new | load<br/>--initial-mode / --initial-model"]
  Host -->|"stdio JSON-RPC 2.0 (ACP v1)"| CLI["cursor-agent --approve-mcps --trust<br/>[--plugin-dir <caller>] acp"]
  Host --> Stream["<session>.<launch>.acp-stream.jsonl<br/>(non-auth lines + session_opened + prompt_completed)"]
  Host --> State["<session>.<launch>.acp-machine-state.json<br/>(state, pending, session_id, started, last_result)"]
  Stream --> Wait["observeAcpDone / acpMachineTranscriptText"]
  State --> Obs["pty_observe / hibernate / resume"]
```

## Contract details

- **Authentication**: Subscription login only via ACP `authenticate({ methodId: "cursor_login" })` (no API keys). Auth exchange lines are redacted from the retained stream file.
- **Launch & MCP wiring**:
  - Spawns `cursor-agent --approve-mcps --trust [--plugin-dir <caller_plugin_dir>] acp` under `acp-machine-host`.
  - User/project Cursor MCP configuration and Aiterm caller `--plugin-dir` work alongside ACP `session/new`.
  - `write_scope: "read-only"` enforces `--initial-mode ask` via ACP `session/set_mode` before settling to `idle` (failing open if rejected; CLI `--mode` is ignored by `cursor-agent acp`).
  - Explicit `model` is enforced via ACP `session/set_model` before settling to `idle` (CLI `--model` is ignored by `cursor-agent acp`).
- **Structured image attachments**: Validated `image` paths passed to `pty_send` / `agent_launch` are read via non-blocking POSIX `O_RDONLY | O_NONBLOCK` + same-fd `fstatSync` + single fixed buffer (`4 MiB`/file, `5 MiB`/total) before turn/steer reservation and sent as ACP v1 `{ type: "image", data, mimeType }` blocks. Text prompts are never parsed for paths.
- **Completion & transcript**:
  - `acp-machine-host` emits `{ aiterm: "session_opened", mode, session_id }` after `session/new` or `session/load` finishes, and `{ aiterm: "prompt_completed", ... }` only on live `session/prompt` completion.
  - `observeAcpDone` watches `.acp-stream.jsonl` from the dispatch byte cursor for `prompt_completed` (`session/load` replay never triggers completion).
  - `acpMachineTranscriptText` extracts `session/update` `agent_message_chunk` text blocks for the latest live completed turn.
- **Resume & fail-closed `session/load`**:
  - `pty_close(hibernate: true)` records `.lifecycle.json` (`hibernated`) with the bound `vendor_session_id` and `harness: "cursor-machine"`.
  - Resuming opens a new Aiterm `launch_id` with `--mode load --session <vendor_session_id>`.
  - If `session/load` fails or `loadSession` is unadvertised, `acp-machine-host` emits `session_open_failed` and exits (`AGENT_RESUME_FAILED`), never falling back to `session/new`.
- **Stream controls & unsupported operations**:
  - `stream_read` returns unchanged stdout lines + normalized `state.pending`, `vendor: "cursor"`, `harness: "cursor-machine"`.
  - `stream_send` supports `user`, `control` (`cancel`, `set_mode`, `set_config_option`, `set_model`), and `response` (to pending server requests such as `session/request_permission`), with launch fencing via `expected_launch_id`.
  - **Unsupported on `cursor-machine`**: TUI screen approval (`agent_approval`), fork (`fork_from`), and `configuration_root`.
