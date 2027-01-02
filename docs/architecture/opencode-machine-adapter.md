# OpenCode ACP machine adapter (`opencode-machine`)

Harness identifier: `opencode-machine` (kind `opencode`, protocol `acp`), the one name for launch, configure, `agent_models` and `agent_auth`. There is no `opencode-cli`: OpenCode has no TUI harness in Aiterm. Probed with OpenCode 2.7.0 (`@opencode/cli`, Linux x64) on 2026-12-31 against a mock model.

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
| send, also during a turn | text, images | answer of that prompt; during a turn the same steer receipt and completion record as the other ACP seats | host: queue, running prompt and its steers | a typed failure below |
| interrupt / stop | cancel / close | `cancelled` / exit | host | child exit ends in-flight prompts as transport errors |
| `agent_auth` | `allowed_providers` with exactly one provider | sign-in URL, then authenticated or not | OpenCode data directory | existing auth results |
| `agent_models` | cwd, `allowed_providers`, `env_vars` (names, for a provider that needs a key) | models and efforts OpenCode offers | none: the empty session is deleted with `session/delete` | catalog error |

## Contract

- **Child**: `opencode acp`, no arguments. It starts its own private server and ends it at stdin EOF; no shared background service is used.
- **Providers (`allowed_providers`, non-empty list of provider IDs; `opencode-machine` only, refused elsewhere)**: passed as `enabled_providers`. OpenCode then neither lists nor accepts a model of another provider. The value is fixed for the life of the process; changing it needs a stop and a resume. Omitted on a new seat: OpenCode's own configuration decides. OpenCode's helper model (titles) and subagents are under the same list, so a one-provider list keeps every request of the seat on that provider; there is no separate helper-model input. Aiterm does not know fuels, prices or trials; the caller chooses the list.
- **Model**: required on a new seat, because OpenCode otherwise selects one itself (a third-party free model when nothing is configured). `<provider>/<model>`, passed unchanged and confirmed from the returned `model` option. A model that is not offered fails the launch, resume or configure. There is no fallback to another model or provider.
- **Changing the fuel**: a resume of a stopped seat may replace `allowed_providers`, `model`, `reasoning_effort` and `env_vars` as one set. Giving `allowed_providers` selects the replacement: `model` is then required, `env_vars` is the complete new list of names (omitted means none), and omitted `reasoning_effort` means the new model's default. Saved key names that are not in the new list are dropped and not asked for. Without `allowed_providers` the existing resume rule stays: the saved values, and any difference is `AGENT_RESUME_CONFLICT`. The new recipe is saved only when the session is open with the new model confirmed; a failure keeps the old recipe. Within one provider use `agent_configure`. Measured: a conversation started on one provider loads and continues with its history when only another provider is allowed.
- **Effort**: config option `effort` (category `thought_level`). The host must read this ID as effort like `reasoning_effort` and `thought_level`.
- **Send during a turn**: steered, as on the other ACP seats. Queue, receipt and completion record are the [shared host's](acp-machine-host.md); OpenCode's own part is one driver value, the steer call `_session/steering`, because a second `session/prompt` during a turn is refused (`Session already has an active ACP prompt`). See "Steer" below. Aiterm makes no fuel check: the text joins a turn, or starts the next one, in the process that is already running.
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
- **Sign-out (`agent_auth` `logout`)**: `allowed_providers` with exactly one provider. Aiterm reads the saved sign-ins of that provider from `auth list` and runs `opencode auth logout <provider> <credential id> --standalone` for each; none saved answers `blocked` at once. It signs out every seat of the OS user. A key of the environment is no saved sign-in and is not touched. Measured on 2.7.0: the next request of a seat that is already running carries no credential any more.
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

## Steer

Measured on 2027-01-02 with OpenCode 2.7.0 (`opencode acp`, Linux x64) and a scripted local model; "source" means read in the shipped binary. `_session/steering {sessionId, prompt}` stores the text in the session's inbox and does not start anything (source: `resume: false`). OpenCode reads the inbox before each model step and when a step ends.

| Case | What OpenCode does |
|---|---|
| a command is running | `injected` after 8 ms; the next model step of the same turn reads it. Three texts sent together arrive in order |
| the last answer is being written | `injected`; the turn goes on with one more step that reads it |
| the last step has just ended, its `session/prompt` reply is not out yet (about 9 ms with the scripted model) | `injected`, 18 of 18 times, and **not read**: the turn ends and the text waits in the inbox. The next prompt delivers it first, also after a restart and `session/load`; neither the end nor the load starts a turn for it |
| the turn has ended, or a prompt was sent a moment ago and has not begun | `promptRequired`, `noRunningTurn`; nothing stored |
| cancel after an injection | the turn ends `cancelled`; the unread text comes with the next prompt |
| text and image | both reach the model as one user message |
| an open approval | `injected` while it is open; read by the first step after the approval. A rejection ends the turn as `cancelled` by itself and leaves the text unread |
| a block OpenCode cannot take | JSON-RPC error, nothing stored, the turn goes on |
| `session/prompt` with `prompt: []` | starts a turn on what is in the inbox; the model sees each waiting text once and no empty message. With an empty inbox it is a useless extra answer, so it is sent only for an unread text |

Nothing in ACP says that a stored text was read. What shows it is the next model step: every text or thought chunk carries its step's `messageId` (a thought adds `:reasoning:<n>`, a text part adds `:text:<n>`), or a new `tool_call` after the prior step's tools all finished. At each turn or goal start, the host resets `step`, `stepShown`, `openTools`, and `stepEndedAfterTools` and advances `stepEpoch`; `wake()` never runs while a goal is active, commanded, or interrupting.

```mermaid
stateDiagram-v2
  [*] --> Held: user line during a turn
  Held --> Asked: the step shows output or an open tool call
  Held --> Prompt: the turn ended
  Held --> Dropped: cancel
  Asked --> Stored: injected
  Asked --> Prompt: promptRequired or an error, and the turn ended
  Asked --> Dropped: promptRequired after a cancel
  Stored --> Read: a chunk of a later step
  Stored --> Woken: the turn ended, no cancel from the caller, no error
  Stored --> Ended: cancel, turn error or child exit
  Woken --> [*]: session/prompt with prompt [] answers it, next_turn
  Prompt --> [*]: session/prompt with the text, next_turn
  Read --> [*]: end of the turn, same_turn
  Ended --> [*]: recorded with that turn's end
  Dropped --> [*]: recorded as cancelled
```

- **Held**: the host injects only while the running step has shown a chunk or has an open tool call; else the line waits in the shared queue. Before that, OpenCode answers `promptRequired` for a turn that is about to begin, and the host could not tell the running step from the next. It costs no time: a step that has begun cannot read the text any more. It ends with the next update, the reply, cancel or child exit; there is no timer.
- **One steer call at a time**, so the order of the texts stays the caller's. Lines that arrive meanwhile stay in the queue.
- **Read**: a chunk whose step differs from the step known at the injection. Update events can be some milliseconds late; should a text pass as read wrongly for that reason, it is still in OpenCode's inbox and comes with the next prompt.
- **Woken**: one `session/prompt` with `prompt: []` for all unread texts of the turn, before the rest of the queue. Its prompt ID is the last unread text's, the earlier ones are in `superseded_prompt_ids`, so a waiter gets that turn's answer. A rejected approval is no cancel from the caller, so the text that came with it is answered.
- **Ended**: after a cancel, an error of the turn (for example a used-up fuel) or a child exit the host starts nothing. The stored text is not lost: it joins the next prompt of this conversation. A caller that sends it again shows it to the model twice.
- An error reply to the steer call is handled like `promptRequired`: the text becomes the next prompt, whose reply carries the real error.

## Goal

OpenCode 2.7.0 has a goal of its own: the built-in command `/goal <objective> | pause | resume | clear`, listed in `available_commands_update`. It works over `opencode acp`. Measured on 2027-01-02 (Linux x64, scripted local model, not with a real provider).

| Case | What OpenCode does |
|---|---|
| `session/prompt` with `/goal G` | answers `end_turn` at once, before any work; the goal then runs **outside every prompt** |
| state | pushed as `session_info_update` with `_meta["opencode/goal"]`: `id`, `objective`, `status`, `reason`, `rounds`, `maxRounds` (50), `updatedAt`; `null` after a clear. Usually some ms after the command's answer, once before it |
| rounds | after each turn a hidden reviewer call on the same model judges the conversation: done → `complete`; blocked → `paused` with its reason; otherwise the next round. Three "not yet" in a row ended as `paused`, "Not making progress: ...". What counts as progress, and the end at 50 rounds, were not measured |
| `session/cancel` while only the goal runs | **ignored**: the work goes on |
| `session/prompt` with `prompt: []` while the goal runs | **Do not send.** OpenCode 2.7.0 has no passive-attach mode: `prompt: []` enqueues an empty `{ type: "user", text: "", files: [], delivery: "steer" }` item into `session_inbox`. After Round 0/1 succeeds, promoting that empty item skips `GoalPlugin.judge` and leaves history ending on a model turn, which Google Interactions API rejects with HTTP 400 (`Requests ending with a model turn are not supported.`) |
| `/goal pause` and `session/close` → `session/resume` | `/goal pause` sets `status: "paused"`, reason `"Paused by the user"` without interrupting the background turn. `session/close` interrupts and detaches; `session/resume` (advertised via `sessionCapabilities.close` & `.resume`) re-attaches without replay, preserving model/config and re-registering MCP servers |
| `/goal ...` while a prompt is in flight | refused, `Session already has an active ACP prompt`; the goal is unchanged |
| `_session/steering` during the run | read in the same run, as in any turn |
| a normal prompt on a paused goal | an ordinary turn; the goal stays paused |
| `/goal G2` on a paused or complete goal | a new goal with a new `id` starts |
| refused credit (mock 402) in a work step | goal `paused`, "The session failed: insufficient credits"; the `[]` prompt gets the usual typed error |
| refused credit in the reviewer call | goal `paused`, "The goal stopped after an error"; the `[]` prompt ends as `end_turn` |
| process ended or killed, then `session/load` | goal `paused`, "The server restarted while the goal was active". Nothing runs and **nothing is pushed**. `/goal resume` continues it |
| `/goal` without an argument | no model call; an error whose text is `Goal paused: <objective>`, the reason and the usage line, or only the usage line when there is no goal |
| `pause`, `resume` or `clear` with nothing to act on | an error that says so |
| `session/fork` | the copy has no goal |
| mode `plan`; 4000 characters; several lines; an objective that begins with "clear " | work unchanged |

### In Aiterm

The goal stays OpenCode's. Aiterm stores and repeats nothing; the host keeps only the last state OpenCode pushed, in its state file. The driver gives the host one value, `goal: { command: "/goal", meta: "opencode/goal" }`; the rest is shared host code that other harnesses leave off by having no such value.

```mermaid
flowchart LR
  U[agent_goal] --> M["manageNativeGoal: checks, origin, readback (shared with Claude)"]
  M -->|inspect| S[("host state file: last pushed goal")]
  M -->|"create, edit, pause, resume, clear: goal control line"| H[acp-machine-host]
  T["a typed /goal line (pty_send)"] --> H
  H -->|"/goal command; on pause/stop: /goal pause, session/close, session/resume"| O[opencode acp]
  O -->|"_meta opencode/goal"| H --> S
```

```mermaid
stateDiagram-v2
  [*] --> NoGoal
  NoGoal --> Commanded: create
  Commanded --> NoGoal: error answer
  Commanded --> Running: pushed active (tracked by _meta, no prompt [])
  Running --> Complete: reviewer says done
  Running --> Paused: reviewer, error, or cancel/pause (/goal pause -> close -> resume)
  Running --> Paused: child exit, read after the next load
  Paused --> Commanded: resume or a new objective
  Complete --> Commanded: edit
  Paused --> NoGoal: clear
  Complete --> NoGoal: clear
```

- **A goal run is tracked directly (no `prompt: []`).** When a pushed goal is `active`, the host tracks an `ActiveGoalRun` using the `/goal` command's non-null `rpcId` (recording `[goal] <objective>` as `prompt_text` for control-started runs). `working()` stays `busy` while active, steers are allowed, and completion via `_meta["opencode/goal"]` emits `prompt_completed` with that `rpc_id`. Pause/cancel/edit/clear cancel pending permissions, send `/goal pause` (tolerating already-inactive errors), and when `sessionCapabilities.close` and `resume` are advertised, cycle `session/close` → `session/resume` (redacted, passing `cwd` and `mcpServers`, syncing `configOptions`), holding `busy` until settled and self-exiting on error or child exit.
- **Turn ID.** A successful `/goal` command is not a finished turn: the host waits for its pushed state, and the tracked goal run takes over the ID and `rpc_id` of the line. So a typed `/goal G` is answered by the run, not by an empty answer. The wait has no timer: the state follows every success, and child exit or cancel ends it. `pause` and `clear` end without a turn.
- **Actions.**

| `agent_goal` | Seat idle | The goal is running | Another turn is running |
|---|---|---|---|
| inspect | state file | state file | state file |
| create | `/goal <objective>`; with any goal, a complete one included, `goal_already_exists` (edit or clear it) | `goal_already_exists` | not issued, `goal_seat_busy` |
| edit (objective) | `/goal <objective>`: starts a paused goal again, rounds from 0 | cancel, wait for its answer, then the command | `goal_seat_busy` |
| pause | `goal_not_active` | cancel; OpenCode pauses the goal itself | `goal_not_active` |
| resume | `/goal resume` | `goal_not_paused` | `goal_seat_busy` |
| clear | `/goal clear` | cancel, wait, `/goal clear` | `goal_seat_busy` |

- Changes need the user origin and a readback from a state pushed after the command, as for the other harnesses. `token_budget` is unsupported: OpenCode has none. An objective that is exactly `pause`, `resume` or `clear` is refused before input (`native_goal_objective_reserved`), because OpenCode would run it as the command. A command OpenCode answers with an error is `native_goal_command_refused`, not issued.
- **Pause and clear stop the work at once**, because OpenCode takes no goal command while a prompt is in flight. A steer not yet read then follows "Ended" above.
- **Result**: `aiterm.agent-goal-result.v2` with `goal: { kind: "opencode-machine", native: { id, objective, status, reason, rounds, maxRounds, updatedAt } }`. `status` and `reason` are OpenCode's words, passed through. A limit, a blocked goal and a user's pause are all `paused`; only `reason` tells them apart, so a caller must show it. The turn's own typed failure stays as in the failure table.
- **After `session/load`** the host sends `/goal` once, before the first prompt, and does not append it as a turn. Only the usage line: no goal. Otherwise the text must begin with the state word and the objective last pushed to the previous launch, whose state file the resume reads; then that goal is shown with the new state and reason. If it does not match, the `goal` field is missing (unknown, not "none"), with reason `native_goal_state_unread`; `resume` and `clear` still work and their push makes it known.
- **Whole-app stop** (`pauseAgentGoalForStop`) decides by `capabilities.pause`, not by the result version, so an OpenCode goal is confirmed `paused`.
- **Older sides**: a host started before the update has no goal in its state file, and an older OpenCode lists no `goal` command. They answer `unsupported` with `native_goal_host_outdated` and `native_goal_command_not_offered`. A terminal with an older Aiterm answers `unsupported` as today. A caller that checks the `kind` of a v2 result must learn `opencode-machine` first.
- **Not covered**: `/goal pause` typed during a run reaches the model as text, like every steer. Use `agent_goal`.

Run through the host against OpenCode 2.7.0 with a scripted model (2027-01-02): every row of the table above, a typed `/goal G` answered by its run, Stop leaving the goal `paused`, a resume after the stop and after a resumed seat, and a steer answered in the run. The extra `[]` step writes the closing text a second time when the first step calls no tool.

## Seat states

| State | Event | Next |
|---|---|---|
| starting | session opened, model and effort confirmed | idle |
| starting | error, refused model, child exit | exited (`session_open_failed`) |
| idle | send | busy |
| starting, or waiting for an answer to a request | send | unchanged; the host queues the line and sends it when the seat takes input |
| busy | send | busy; steered ("Steer") |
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
- On the real CLI, through `pty_send`: a text sent while a command runs is answered in that same turn (`same_turn`); a text injected after the last step is answered in a turn of its own (`next_turn`), once; two sends in one input read arrive in order; a rejected approval with a queued text is followed by a turn that answers the text; after a cancel nothing runs until the next send.
- A replacement resume from a seat with a key to one without: the new process has no key and no resume asks for it.
- The end of the 429 retries, against the mock, maps to `rate_limit`.
- macOS and Windows: finding the binary (npm installs `bin/opencode.exe` on every OS; `postinstall.mjs` must have run) and child exit.
- A stop, and a finished or cancelled sign-in, leaves no `opencode` process.