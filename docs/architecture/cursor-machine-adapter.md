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
  - The plugin's `mcp.json` holds http servers and (0.70.193) stdio servers `{command, args, env}` with `${env:NAME}`; a resume keeps the saved folder and ignores `mcp_config`.
  - `write_scope: "read-only"` passes `--write-scope read-only` and `--initial-mode ask` to `acp-machine-host` on both fresh and resumed launches. The host applies `session/set_mode("ask")` before marking `ready: true`, and refuses subsequent `set_mode` and mode-changing `set_config_option` controls (`WRITE_SCOPE_READ_ONLY`) while keeping non-mode controls (`set_model`, non-mode config options) and writable-seat controls available.
  - Explicit `model` is enforced via ACP `session/set_model` before marking `ready: true` (CLI `--model` is ignored by `cursor-agent acp`). Startup permission requests remain visible and answerable via `stream_read`/`stream_send`, while `ready` stays `false` and user prompts stay queued until all startup settings succeed. Any rejected startup setting fails open (`session_open_failed`) with no `session_opened`, no first prompt, and no launch receipt.
- **Mid-turn steer**: the host runs with `--concurrent-steer`; `cursor-agent acp` answers the running `session/prompt` with `stopReason: "cancelled"` and the new one carries the turn on ([acp-machine-host](acp-machine-host.md)).
- **`auto_approve`**: `agent_launch(harness: "cursor-machine", auto_approve: true)` makes the ACP host select the allow option of each `session/request_permission`. Defaults to off, is kept on resume unless the caller passes a value, and cannot be combined with `write_scope: "read-only"`. A remote terminal needs Aiterm 0.70.192 or later.
- **Structured image attachments**: Validated `image` paths passed to `pty_send` / `agent_launch` are read via non-blocking POSIX `O_RDONLY | O_NONBLOCK` + same-fd `fstatSync` + file-sized buffer (`100 MiB`/file, `100 MiB`/total) before turn/steer reservation and sent as ACP v1 `{ type: "image", data, mimeType }` blocks. Text prompts are never parsed for paths.
- **Completion & transcript**:
  - `acp-machine-host` emits `{ aiterm: "session_opened", mode, session_id }` only once handshake and initial settings succeed (`ready: true`), and `{ aiterm: "prompt_completed", ... }` only on live `session/prompt` completion.
  - `observeAcpDone` is a read-only observer watching `.acp-stream.jsonl` from the dispatch byte cursor for `prompt_completed` (`session/load` replay never triggers completion, and it never writes seat metadata). When a bound JSON-RPC error reply (`rpc_id` + `vendor_session_id` + dispatch cursor match, non-transport error) carries Cursor's explicit usage-limit text (`You've hit your usage limit` or `Other Models usage limit reached`), `observeAcpDone` returns `outcome: "rate_limited"` with `quota_exhaustion: { source: "cursor_acp", ...(otherModels ? { group: "Other Models" } : {}) }` and `failure.category: "rate_limited"`, symmetric with `cursor_transcript`. Generic ACP errors stay `outcome: "error"`.
  - `acpMachineTranscriptText` extracts `session/update` `agent_message_chunk` text blocks bound strictly to the selected completion's `prompt_id` so a concurrent subsequent completion cannot cross-pair text.
- **Resume & fail-closed `session/load`**:
  - `pty_close(hibernate: true)` records `.lifecycle.json` (`hibernated`) with the bound `vendor_session_id` and `harness: "cursor-machine"`.
  - Resuming opens a new Aiterm `launch_id` with `--mode load --session <vendor_session_id>`.
  - If `session/load` fails or `loadSession` is unadvertised, `acp-machine-host` emits `session_open_failed` and exits (`AGENT_RESUME_FAILED`), never falling back to `session/new`.
- **Stream controls & unsupported operations**:
  - `stream_read` returns unchanged stdout lines (over the answer limit: [Answer size](claude-machine-stream.md)) + normalized `state.pending`, `vendor: "cursor"`, `harness: "cursor-machine"`.
  - `stream_send` supports `user`, `control` (`cancel`, `set_mode`, `set_config_option`, `set_model`), and `response` (to pending server requests such as `session/request_permission`), with launch fencing via `expected_launch_id`.
  - **Unsupported on `cursor-machine`**: TUI screen approval (`agent_approval`), fork (`fork_from`), and `configuration_root`.
