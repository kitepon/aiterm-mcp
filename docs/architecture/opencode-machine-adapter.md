# OpenCode ACP machine adapter (`opencode-machine`)

Harness identifier: `opencode-machine` (kind `opencode`, protocol `acp`). OpenCode has no TUI harness in Aiterm. Status: design; probed with OpenCode 2.7.0 (`@opencode/cli`, Linux x64) on 2026-12-31 against a mock model.

Modules: `src/harnesses/opencode-machine.ts` (new: argv, environment, failure reading), `src/harnesses/acp-seat.ts`, `src/acp-machine-host.ts`, `src/machine-seat.ts` (driver entry). The [ACP host](acp-machine-host.md) keeps process, stream, queue and cancel; this adapter adds no second host.

## Function diagram

```mermaid
flowchart LR
  C[Caller: agent_launch / pty_send / agent_configure / agent_models] --> A[opencode-machine adapter]
  A -->|"argv: opencode acp; child environment"| H[acp-machine-host]
  A -->|"model, effort, MCP servers, providers"| H
  H -->|"ACP v1 stdio"| O[opencode acp]
  O -->|"own private server, ends with acp"| S[OpenCode server]
  H --> F[stream / input / state files]
  F --> R[observeAcpDone: answer or typed failure]
  R --> C
```

## Data flow

```mermaid
flowchart LR
  P[opencode_providers] -->|enabled_providers| E[OPENCODE_CONFIG_CONTENT]
  W[write_scope / auto_approve] -->|permission| E
  K[launch secret environment] --> CH[child environment]
  E --> CH --> O[opencode acp]
  M[model provider/model] -->|"set_config_option model"| O
  EF[reasoning_effort] -->|"set_config_option effort"| O
  MCP[caller MCP] -->|"session/new, session/load mcpServers"| O
  DB[("OpenCode data dir: conversations, sign-in")] <--> O
  O -->|"sessionId, updates, stopReason or error"| H[acp-machine-host] --> OUT[receipt / answer / failure]
```

| Port | Input | Output | State owner | Failure |
|---|---|---|---|---|
| launch | model, effort, `opencode_providers`, cwd, MCP, secret environment | launch receipt with `vendor_session_id` and the model read back | host state file; OpenCode owns the conversation | `session_open_failed`; no first prompt is sent |
| resume | saved recipe; a given `opencode_providers` replaces the saved one, omitted keeps it | same conversation | same | unknown session is an error from OpenCode; never a new conversation |
| send | text, images | answer of that prompt | host queue | typed failure below |
| interrupt / stop | cancel / close | `cancelled` / exit | host | child exit ends in-flight prompts as transport errors |
| `agent_models` | cwd, `opencode_providers` | models and efforts OpenCode offers | none: the empty session is deleted with `session/delete` | catalog error |

## Contract

- **Child**: `opencode acp`, no arguments. It starts its own private server and ends it at stdin EOF; no shared background service is used.
- **Providers (`opencode_providers`, non-empty list of provider IDs)**: passed as `enabled_providers`. OpenCode then neither lists nor accepts a model of another provider. The value is fixed for the life of the process; changing it needs a resume. Omitted on a new seat: OpenCode's own configuration decides. Aiterm does not know fuels, prices or trials; the caller chooses the list.
- **Model**: `<provider>/<model>`, passed unchanged and confirmed from the returned `model` option. A model that is not offered fails the launch, resume or configure. There is no fallback to another model or provider.
- **Effort**: config option `effort` (category `thought_level`). The host must read this ID as effort like `reasoning_effort` and `thought_level`.
- **Send during a turn**: queued and run as the next turn, as for Grok. A second `session/prompt` is refused by OpenCode, so the host runs without `--concurrent-steer`. OpenCode's own `_session/steering` extension is not used.
- **Approval**: normal seats set `permission` to ask for `edit` and `bash`; requests arrive as `session/request_permission` and use the host's pending path. `auto_approve: true` uses the host's existing auto-approval.
- **Read-only (`write_scope: "read-only"`)**: `permission` denies `edit` and `bash`, plus initial mode `plan` and the host's mode lock. The `edit`, `write` and `shell` tools are then not offered.
- **MCP**: caller servers go through `mcpServers` (stdio and HTTP). A stdio server gets its own `env` and also inherits the seat environment. OpenCode offers MCP tools through its `execute` tool.
- **Secrets**: API keys come only through the existing launch secret environment and are never written to argv, recipe or stream.
- **Updates and free models**: `OPENCODE_DISABLE_AUTOUPDATE=1` and `OPENCODE_DISABLE_FREE_MODELS=1`. The free models need no sign-in and would send the conversation to other vendors.
- **Sign-in**: outside this adapter (`opencode auth login`). Seats of one OS user share one OpenCode data directory. A refresh runs under a file lock across processes and reads the saved credential again first, so seats do not refresh the same token twice (OpenCode v2.7.0 source, `packages/core/src/credential.ts`; not run with a live Google sign-in).

## Failures

| OpenCode answer | Meaning | Aiterm result |
|---|---|---|
| `session/new` -32603, `errorName: CatalogNotReady` | none of the allowed providers can be used, for example not signed in | launch fails; OpenCode's message is kept |
| -32000 | provider refuses the sign-in or key | `failure.category: auth_required` |
| -32003, `errorName: provider.quota` | plan or credit used up | `rate_limited`, `quota_exhaustion.source: opencode_acp`, message unchanged |
| other error | request failed | `error`, message unchanged |
| HTTP 429 from the provider | OpenCode waits and retries itself | seat stays `busy`; cancel ends it |

## Seat states

| State | Event | Next |
|---|---|---|
| starting | session opened, model and effort confirmed | idle |
| starting | error, refused model, child exit | exited (`session_open_failed`) |
| idle | send | busy |
| busy | send | busy, queued |
| busy | permission request | waiting for the answer; answer or cancel returns to busy |
| busy | `end_turn` or error | idle, or busy with the next queued prompt |
| busy | cancel | idle after OpenCode answers `cancelled`; the queue is dropped |
| any | stop or child exit | exited; the conversation stays in OpenCode's data directory |
| exited, after a restart too | resume | starting, with `session/load` |

## To prove in the implementation

- `execute` cannot write files or run commands on a read-only seat. If it can, deny it there.
- macOS and Windows: finding the binary (npm installs `bin/opencode.exe` on every OS; `postinstall.mjs` must have run) and child exit.
- A stop leaves no `opencode` process.
