# OpenCode ACP machine adapter (`opencode-machine`)

Harness identifier: `opencode-machine` (kind `opencode`, protocol `acp`), the one name for launch, configure, `agent_models` and `agent_auth`. There is no `opencode-cli`: OpenCode has no TUI harness in Aiterm. Status: design, audited by Eternity on 2026-12-31 (CONDITIONAL_PASS twice, conditions included here); probed with OpenCode 2.7.0 (`@opencode/cli`, Linux x64) on 2026-12-31 against a mock model.

Modules: `src/harnesses/opencode-machine.ts` (new: argv, environment, failure reading), `src/harnesses/acp-seat.ts`, `src/acp-machine-host.ts`, `src/machine-seat.ts` (driver entry). The [ACP host](acp-machine-host.md) keeps process, stream and cancel; this adapter adds no second host.

## Function diagram

```mermaid
flowchart LR
  C[Caller: agent_launch / pty_send / agent_configure / agent_models] --> A[opencode-machine adapter]
  A -->|"argv: opencode acp; child environment"| H[acp-machine-host]
  A -->|"model, effort, MCP servers, providers"| H
  H -->|"ACP v1 stdio"| O[opencode acp]
  O -->|"own private server, ends with acp"| S[OpenCode server]
  A -->|"agent_models / fuel check: stdin, ACP v1"| P[opencode-probe-reaper]
  P -->|"ACP v1 stdio; kills the tree at stdin EOF"| D[disposable opencode acp]
  D --> DS[its OpenCode server]
  H --> F[stream / input / state files]
  F --> R[observeAcpDone: answer or typed failure]
  R --> C
```

## Data flow

```mermaid
flowchart LR
  P[allowed_providers] -->|enabled_providers| E[OPENCODE_CONFIG_CONTENT]
  W[write_scope / auto_approve] -->|permission| E
  K[launch secret environment] --> CH[child environment]
  E --> CH --> O[opencode acp]
  M[model provider/model] -->|"set_config_option model"| O
  EF[reasoning_effort] -->|"set_config_option effort"| O
  MCP[caller MCP] -->|"session/new, session/load mcpServers"| O
  DB[("OpenCode data dir: conversations, sign-in")] <--> O
  O -->|"sessionId, updates, stopReason or error"| H[acp-machine-host] --> OUT[receipt / answer / failure]
  Q["cwd, providers, key names"] -->|"ACP requests through opencode-probe-reaper"| PD[disposable opencode acp]
  PD -->|"models and efforts, or method + redacted error output"| A[opencode-machine adapter]
```

| Port | Input | Output | State owner | Failure |
|---|---|---|---|---|
| launch | model, effort, `allowed_providers`, cwd, MCP, secret environment | launch receipt with `vendor_session_id` and the model read back | host state file; OpenCode owns the conversation | `session_open_failed`; no first prompt is sent |
| resume | saved recipe, unchanged or with one replacement set (see Changing the fuel) | same conversation | same | unknown session is an error from OpenCode; never a new conversation |
| send | text, images | answer of that prompt | host, one prompt at a time | busy seat: `AGENT_SEND_BUSY`, `send_effect: not_started`, nothing sent; otherwise a typed failure below |
| interrupt / stop | cancel / close | `cancelled` / exit | host | child exit ends in-flight prompts as transport errors |
| `agent_auth` | `allowed_providers` with exactly one provider | sign-in URL, then authenticated or not | OpenCode data directory | existing auth results |
| `agent_models` | cwd, `allowed_providers`, `env_vars` (names, for a provider that needs a key) | models and efforts OpenCode offers | none: the empty session is deleted with `session/delete` | catalog error |

## Contract

- **Child**: `opencode acp`, no arguments. It starts its own private server and ends it at stdin EOF; no shared background service is used.
- **Providers (`allowed_providers`, non-empty list of provider IDs; `opencode-machine` only, refused elsewhere)**: passed as `enabled_providers`. OpenCode then neither lists nor accepts a model of another provider. The value is fixed for the life of the process; changing it needs a stop and a resume. Omitted on a new seat: OpenCode's own configuration decides. OpenCode's helper model (titles) and subagents are under the same list, so a one-provider list keeps every request of the seat on that provider; there is no separate helper-model input. Aiterm does not know fuels, prices or trials; the caller chooses the list.
- **Model**: required on a new seat, because OpenCode otherwise selects one itself (a third-party free model when nothing is configured). `<provider>/<model>`, passed unchanged and confirmed from the returned `model` option. A model that is not offered fails the launch, resume or configure. There is no fallback to another model or provider.
- **Changing the fuel**: a resume of a stopped seat may replace `allowed_providers`, `model`, `reasoning_effort` and `env_vars` as one set. Giving `allowed_providers` selects the replacement: `model` is then required, `env_vars` is the complete new list of names (omitted means none), and omitted `reasoning_effort` means the new model's default. Saved key names that are not in the new list are dropped and not asked for. Without `allowed_providers` the existing resume rule stays: the saved values, and any difference is `AGENT_RESUME_CONFLICT`. The new recipe is saved only when the session is open with the new model confirmed; a failure keeps the old recipe. Within one provider use `agent_configure`. Measured: a conversation started on one provider loads and continues with its history when only another provider is allowed.
- **Effort**: config option `effort` (category `thought_level`). The host must read this ID as effort like `reasoning_effort` and `thought_level`.
- **Send during a turn**: refused, never queued. The host decides when it reads the `user` line: with a prompt in flight, a pending request or before `ready`, it does not send the line to OpenCode and records the refusal for that prompt ID; `pty_send` and `stream_send` return it as `AGENT_SEND_BUSY` with `send_effect: not_started`. Checking in the host closes the gap between a caller looking and sending. Reason: a queued prompt would start later without the caller's fuel check. The caller keeps the message and sends it again. This is a host option used only by `opencode-machine`; the other harnesses keep their queue. OpenCode's own `_session/steering` extension is not used.
- **Approval**: normal seats set `permission` to ask for `edit`, `bash` and `opencode_api`; without the last one, `execute` can save a project start command through OpenCode's own API and create a worktree that runs it, with no request (measured). An agent the project or the user defines with its own allow rules is not asked; requests arrive as `session/request_permission` and use the host's pending path. `auto_approve: true` uses the host's existing auto-approval.
- **Read-only (`write_scope: "read-only"`)**: `permission` denies `edit`, `bash` and `opencode_api`, plus initial mode `plan` and the host's mode lock. The `edit`, `write` and `shell` tools are then not offered.
  - **Why `permission` is not enough**: an agent's own rules are applied after ours, so an agent defined with allow rules, used as a subagent, can write and run commands. Measured with an agent from the project's `opencode.json` or `.opencode/agent`. Two layers close this, on read-only seats only:
  - **Policy**: `policies` in `OPENCODE_CONFIG_CONTENT` denies `tool.use` for `edit:*`, `shell:*` and `opencode_api:*`. The third closes the start-command route above, which the built-in `general` subagent can use with no custom agent; that command is also saved in the shared data directory, where a later worktree of a normal seat would run it. OpenCode checks a policy deny before it uses an agent's allow, whichever file defines the agent (v2.7.0 source: `packages/core/src/permission.ts`, `managed-policy.ts`).
  - **No project settings**: `OPENCODE_CONFIG_PROJECT_DISABLE=1` and `OPENCODE_DISABLE_PROJECT_CONFIG=1`. OpenCode reads the first name first, so an inherited `0` there would undo the second alone. A project can otherwise start its own MCP commands and plugins, which no tool permission covers, and its own policy allow would win over ours because the policy loaded first wins.
  - **Visible difference**: such a seat loads no OpenCode settings, agents, MCP servers, plugins or skills of the project. Its instruction files are still read: Aiterm lists them in `instructions` as absolute paths (a relative path would resolve against the global config directory), from the seat's directory up to the home directory when the seat is under it, otherwise up to the project root (OpenCode's own rule), `AGENTS.md` or, in a directory without one, `CLAUDE.md`.
  - **Limit**: the OS user's own global OpenCode settings, and a file or directory named by an inherited `OPENCODE_CONFIG` or `OPENCODE_CONFIG_DIR`, stay in force. A global agent is under the policy deny; a policy there that allows `tool.use`, an MCP server or a plugin is the user's own choice and is not blocked.
- **MCP**: caller servers go through `mcpServers` (stdio and HTTP). A stdio server gets its own `env` and also inherits the seat environment. OpenCode offers MCP tools through its `execute` tool.
- **Secrets**: an API key comes only through the existing `env_vars` (names; the value is read from the calling process) and is never written to argv, recipe, stream or an OpenCode file. For provider `google` OpenCode reads `GOOGLE_GENERATIVE_AI_API_KEY`, `GEMINI_API_KEY` or `GOOGLE_API_KEY`. The seat's own tools and MCP servers inherit the environment, so the agent on such a seat can read the key.
- **Config watcher**: the sign-in, `auth list` and model list children run with `OPENCODE_DISABLE_FILEWATCHER=1`. With no free inotify instance for the OS user, OpenCode 2.7.0's watcher blocks `acp`, and `session/new` and `auth list` never answer. Seats keep the watcher, and so the block, because without it an `AGENTS.md` edited during a session does not reach the next turn (measured on 2.7.0). A model read ends after 50 s, below the 60 s at which an MCP client gives up, so its error reaches the caller.
- **Updates and free models**: `OPENCODE_DISABLE_AUTOUPDATE=1` and `OPENCODE_DISABLE_FREE_MODELS=1`. The free models need no sign-in and would send the conversation to other vendors.
- **Sign-in (`agent_auth`)**: `opencode auth login <provider> --standalone` in the existing auth PTY; without `--standalone` it would leave a background service. The URL is Google's. After approval the browser goes to a 127.0.0.1 address; when that is another computer, the caller pastes the address with `action: "input"`. While OpenCode asks for it, `auth_ui` is stage `paste_code` with input `authorization_code`, so `action: "respond"` types the whole address too; a rejected address brings the field back with OpenCode's reason. That address holds a one-time code and is masked in every returned screen. Status comes from `opencode auth list --standalone`, which shows a saved sign-in, not that Google still accepts it; an expired one appears as `sign_in_required` on the next turn. Seats of one OS user share one OpenCode data directory. A refresh runs under a file lock across processes and reads the saved credential again first, so seats do not refresh the same token twice (OpenCode v2.7.0 source, `packages/core/src/credential.ts`). Run with a live Google sign-in on Linux: two seats sent to at the same time with an expired token both answered, with one credential update.

## Failures

Each failure keeps OpenCode's message unchanged. A caller branches on provider and `reason`. `failure.reason` is present only for `opencode-machine`; the failure object of every other harness keeps its exact keys. A session that cannot be opened has no failure object: the refusal text of a launch (`AGENT_MACHINE_UNAVAILABLE`) and of a resume (`AGENT_RESUME_FAILED`) carries `reason=provider_unavailable` or `reason=sign_in_required` directly after the error code (`AGENT_MACHINE_UNAVAILABLE: reason=provider_unavailable ...`), and none for any other cause. A caller reads it only there, because OpenCode's own message later in the text can contain anything.

| OpenCode answer | `failure.category` | `failure.reason` | Evidence |
|---|---|---|---|
| `session/new` -32603, `errorName: CatalogNotReady` | launch fails | `provider_unavailable`: no allowed provider can be used, for example never signed in or no key | measured |
| -32000 | `auth_required` | `sign_in_required`: the provider refuses the sign-in or key; an expired Google sign-in arrives here too | code measured with a mock 401; the expiry path read from source |
| -32003 `provider.quota` on `google-ai-plan`, message says the account has no eligible plan | `rate_limited` | `plan_not_eligible`: the trial ended | text from source |
| -32003 `provider.quota` on `google-ai-plan`, message says the monthly allowance is reached | `rate_limited` | `allowance_used` | text from source |
| any other -32003 `provider.quota` | `rate_limited` | `quota_used`; on provider `google` this is the credit | code measured with a mock 402 |
| -32603, `errorName: provider.rate-limit` | `rate_limited` | `rate_limit`: OpenCode gave up after its own retries | measured with a mock 429 |
| other error | `error` | null | measured with a mock 400 |

HTTP 429: OpenCode retries by itself, at most 10 times and at most 15 minutes per wait (`packages/core/src/model-retry.ts`), then ends the turn with the `provider.rate-limit` row. Measured without a Retry-After: 10 retries, 83 s; with long ones it can take about 2.5 hours. The seat is `busy` meanwhile. Each wait is in the stream as `session_info_update` with `_meta["opencode/retry"]` (attempt, `nextRetryAt`, provider message), `null` when the retry starts; cancel ends it. Aiterm adds no limit. Whether Google reports a used-up credit as 429 or as a quota error is not known.

## Seat states

| State | Event | Next |
|---|---|---|
| starting | session opened, model and effort confirmed | idle |
| starting | error, refused model, child exit | exited (`session_open_failed`) |
| idle | send | busy |
| busy, waiting for an answer to a request, or starting | send | unchanged; the send is refused with `AGENT_SEND_BUSY`, nothing sent |
| busy | provider asks to wait (`opencode/retry`) | busy, retrying; the next try returns to busy, 10 failed retries end the turn as `rate_limit`, cancel ends it |
| busy | permission request | waiting for the answer; answer or cancel returns to busy |
| busy | `end_turn` or error | idle |
| busy | cancel | idle after OpenCode answers `cancelled` |
| any | stop or child exit | exited; the conversation stays in OpenCode's data directory |
| exited, after a restart too | resume, saved recipe | starting, with `session/load` |
| exited | resume with a replacement set | starting, with `session/load`, the new providers, key names and model; on failure exited with the old recipe |

## Disposable session states

```mermaid
stateDiagram-v2
  [*] --> Running: reaper starts opencode acp
  Running --> Ending: stdin EOF (read done, failed, limit reached, or caller gone)
  Ending --> [*]: child and descendants killed
  Running --> [*]: child exits by itself
```

- **Disposable session** (`agent_models`, the check before a fuel replacement): `opencode acp` runs under `opencode-probe-reaper`, a small detached process. When its stdin ends it ends the child and every descendant, `opencode serve` included, on all 3 OSes. It ends only what it started. A stopped read names the ACP method it waited on and the end of the error output, with key values removed.

## To prove in the implementation

- On a read-only seat neither `execute` nor the `subagent` tool can write files or run commands, with an allow-everything agent defined in the project and, separately, in the global configuration. The project's `AGENTS.md` or `CLAUDE.md` is still read. An inherited `OPENCODE_CONFIG_PROJECT_DISABLE=0` changes nothing. The `general` subagent calling `PATCH /api/project/<id>` and `POST /api/worktree` through `execute` is refused and no file appears.
- On a normal seat the same two calls ask first, and nothing runs after a reject.
- A send that reaches the host just after another turn started is refused with nothing sent, and a refused text never runs later.
- A replacement resume from a seat with a key to one without: the new process has no key and no resume asks for it.
- The end of the 429 retries, against the mock, maps to `rate_limit`.
- macOS and Windows: finding the binary (npm installs `bin/opencode.exe` on every OS; `postinstall.mjs` must have run) and child exit.
- A stop, and a finished or cancelled sign-in, leaves no `opencode` process.