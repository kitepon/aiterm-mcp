# Harness table and ACP drivers

Status: steps 1 to 4 built; step 5 ("Gaps this closes") is design. Contract: kitepon/BellTeam `docs/architecture/opencode-seat.md`, "Shared, not copied".

**Goal**: a new ACP harness is one table row, one adapter file and its two registrations. It then has every feature the other ACP harnesses have. `core.ts`, `index.ts`, the schemas and the observers are not edited for it. A feature it cannot have is a field of its row with the reason.

## Function diagram

```mermaid
flowchart TB
  T["harness-table.ts: one row per CLI and per harness. Data only, imports nothing"]
  A["harnesses/NAME.ts, harnesses/NAME-machine.ts: what this CLI says and expects"]
  F["harnesses/acp-seat.ts: one ACP driver factory, settings change, completion reader"]
  M["machine-seat.ts: MACHINE_SEAT_DRIVERS"]
  K["harness-adapters.ts: one adapter per CLI"]
  C["core.ts: order, locks, receipts"]
  I["index.ts, configure-request, agent-goal, parent-delivery-record, agent-lifecycle: schemas"]
  H["acp-machine-host.ts (own process): queue, prompts, receipts"]
  W["the steer call of each harness (from the steer change)"]
  T --> A & F & I & C
  A --> M & K
  F --> M
  M --> C
  K --> C
  C -->|"argv"| H
  W --> H
```

## Data flow

```mermaid
flowchart LR
  REQ["agent_launch harness"] --> ROW["row of the id"]
  ROW -->|"CLI, label, minimum version, exceptions"| CHECK["refuse, or go on"]
  CHECK --> AD["CLI adapter: caller files, seat record"]
  AD --> DR["ACP driver: host options"] --> HOST["acp-machine-host argv"]
  REC[(".agent.json, unchanged fields")] -->|"harnessOf(record)"| ROW
  ROW --> DRV["driver of the seat"] --> OPS["send, settings, completion, resume"]
```

No new store, no new process and no new state. The seat states stay as in the adapter documents; the in-flight prompt states stay in [ACP host](acp-machine-host.md).

## The table (`src/harness-table.ts`)

Data only and no import, so the host process, the hooks and the schemas can all read it. `AgentKind`, `AgentHarness`, `MachineHarness` and `AcpHarness` are types derived from it.

| Row | Field |
|---|---|
| CLI (`kind`) | `label`, `name`; `binary`: command name, environment name, home path, Windows places |
| CLI | `remote_cli`: installer, Windows place, sign-in check; null = not offered on a terminal (the function that reads the sign-in answer is in `remote-terminal.ts`, one per CLI, checked by type) |
| CLI | `default_harness`: the id of a seat that records no machine harness |
| CLI | `record`: what a seat record of this CLI must hold: routes, home field, form of a conversation id, caller file names |
| harness | id, `kind`, `protocol` (`tui`, `claude-stream`, `codex-app-server`, `acp`) |
| harness | `record_field`: `cursor_harness`, `grok_harness` ...; null when the CLI has one harness only |
| harness | `since`, `auto_approve_since`: first Aiterm version that has it on a terminal |
| harness | `without`: `{ feature: reason }`, see "Exceptions" |

Port: `AGENT_KINDS`, `HARNESS_IDS`, `MACHINE_HARNESS_IDS` (tuples for `z.enum`), `kindRow(kind)`, `callerFiles(kind)`, `harnessRow(id)`, `harnessOf(record)`, `isMachineHarness(id)`, `harnessRefusal(id, feature)`. Every schema uses these tuples. There is no list of harness names anywhere else.

## The CLI adapter (`src/harness-adapters.ts`)

`HARNESS_ADAPTERS`: `Record<AgentKind, CliAdapter>`, so the compiler refuses a CLI without one.

| Function | What it does |
|---|---|
| `createRecord` | makes the seat record, for a launch and a resume alike |
| `checkLaunch`, `checkSignIn` | refuse launch values or a sign-in file the CLI cannot use, before anything exists |
| `checkCaller`, `writeCaller`, `caller_template`, `ownMcpNames`, `ownHttpOnlyNames` | the caller's launch text and servers |
| `configurationRoot` | where the CLI keeps its conversations, when that is not a field of the record |
| `limitTo`, `replaceOnResume` | the providers of a seat, and their replacement on a resume (OpenCode) |
| `models`, `auth` (`plan`, `status`, `pane`, `logout`) | `agent_models` and `agent_auth` |

`agent-metadata-reader.ts` checks a saved record. Antigravity, Cursor, OpenCode and any new CLI go through one reader that takes route, home field, conversation-id pattern and caller file names from `record` in the table; Claude, Codex and Grok keep theirs, because they check correlation files of their own. The reader cannot import the adapters (they import it through the Codex modules), so these values are in the table.

## The ACP driver

`acpDriver(adapter)` in `acp-seat.ts` builds the `MachineSeatDriver`. Shared and written once: file paths, artifact suffixes, observer line, stream read, input append, consumed wait, interrupt, launch and resume argv, launch command, start-up check (`assertAcpMachineCameUp` for every ACP seat, label from the table), steer receipt and record, answer text.

An adapter in `harnesses/<name>-machine.ts` gives only this:

| Field | What it says | Cursor | Grok | Antigravity | OpenCode |
|---|---|---|---|---|---|
| `host(ctx)` | child argv, child environment, sign-in method, model, mode, settings, MCP servers, first prompt; `ctx.mode` is new or load | `--approve-mcps --trust acp`, `cursor_login`, mode `ask` | `agent stdio`, MCP of the home config too | `acp`, `oauth-personal`, mode `plan`, checks the list before a load | `acp`, providers and permissions in the environment, mode `plan`, model read back |
| `host(ctx).steerCall` | how a text enters a running turn | second `session/prompt` | none: the host queues it | second `session/prompt` | `_session/steering` |
| `configure(want, seat)` | sends the calls for model, effort and fast in order through `seat.call`, checks what the answers confirm, and returns the model, fast state and readback to record | one `set_model` with effort and fast in the id | `set_model` or option `model`, then `reasoning_effort`; fast ids from the catalog | option `model`, then `thought_level`; also accepts family plus level for a joined id | option `model`, then `effort`; must read back equal |
| `goal` (step 5) | the goal command and the key of the pushed state; absent means no goal over ACP | none | none | none | `/goal`, `opencode/goal` ([design](opencode-machine-adapter.md#goal)) |
| `turnReader(meta, cursor)` | reads the lines of a turn and names a limit or failure when it ends | usage limit | free quota | quota text in the answer | typed failure with `reason` |
| `openFailure(error)` | the `reason=` of a session that did not open | none | none | none | `provider_unavailable`, `sign_in_required` |

- **Settings**: one `configureAcpSeat` in `core.ts` gives `configure` the seat, and alone does the idle check, `beforeChange`, append, wait for the reply, refusal, launch-id check, record and receipt. `switchAgentFast` for an ACP seat is the same function with only `fast`. Error codes: `<CLI>_ACP_CONFIG_REFUSED`, `_UNCONFIRMED`, `_UNSUPPORTED`.
- **Completion**: `observeAcpTurn` in `acp-seat.ts` takes the adapter; `observeAcpDone` in `machine-seat.ts` passes the one of the seat. It keeps offsets, prompt matching, timeouts and the order of checks. `acpQuotaReader` holds the conditions every used-up plan must meet (an answer of the agent itself, on the seat's own conversation, read from a known cursor).
- **Steer**: the host process makes the call; the adapter only names it, because the host imports neither `core.ts` nor an adapter.
- **Launch and resume**: one `harness` option. `allowed_providers` stays its own option.

## What stays OpenCode's own

| Item | Where | Why |
|---|---|---|
| Providers and key names (`allowed_providers`, `env_vars` as one set), the replacement on resume | `opencode-machine.ts`; `agent_launch` calls one adapter function `replaceOnResume` | the two fuels |
| Sign-in per provider, pasted address, key names removed from the child | its `auth` functions | the sign-in terms |
| Model required as `<provider>/<model>` | `checkLaunch` of its CLI adapter | OpenCode picks a third-party free model otherwise |
| Failure reasons, and `reason=` for a session that did not open | `turnReader`, `openFailure` | the failure texts |
| `_session/steering` | `host(ctx).steerCall` | the wire call |
| Read-only policies, no free models, no self-update | `host(ctx).childEnv` | how OpenCode is told what every harness is told in its own way |

The names `allowed_providers` and `opencode-machine` stay in the tool text of `index.ts`, taken from the row (`without` is absent only there).

## Exceptions (`without`)

The reason is what the refusal says. Anything not listed is on.

| Feature | Without it | Reason |
|---|---|---|
| `write_scope` | grok-machine; claude-code and claude-machine take none today | `grok agent stdio` enforces neither its sandbox nor a mode |
| `auto_approve` | harnesses whose protocol is not ACP | they have their own approval path |
| `settings_env` | all but claude-code and claude-machine | Claude Code's own settings |
| `resume` | grok-cli, cursor-cli, antigravity-cli | their terminal screen has no resume in Aiterm |
| `vanished_resume` | grok-machine, cursor-machine | the load after a lost process is not measured on the real CLI |
| `fast` | antigravity, opencode | the CLI has no fast switch |
| `allowed_providers` | all but opencode-machine | OpenCode's own |
| goal | cursor-cli, cursor-machine, antigravity-cli, antigravity-machine, grok-machine | Aiterm drives no goal of theirs (`native_goal_adapter_not_implemented`); it does not say that the CLI has none |
| goal: create, edit, pause, resume | grok-cli | its adapter reads the saved state and clears a paused goal, nothing more |
| goal: pause, resume | claude-code, claude-machine | Claude Code has no such goal command |
| goal: token budget | all but Codex | the CLI takes none through a path Aiterm uses |
| `fork_from` | all but Claude and Codex | the read-only fork is built on their conversation files (ADR 0140) |
| TUI resume of a machine conversation | antigravity | a saved Antigravity machine conversation needs the machine harness |
| count of background tasks | cursor, opencode | no source read yet: unknown is returned as null, never as zero |

## Gaps this closes

Found in the code on 2027-01-02. All but the last two are OpenCode only.

| Feature | Now | Becomes |
|---|---|---|
| CLI version, install, update and sign-in check on a terminal (`cli_*`) | OpenCode not in `CLI_HARNESSES` | a `remote_cli` value in its row. `opencode update` exists (2.7.0). The official installer line must be confirmed from OpenCode's own page before it is written in |
| `diagnostics` `vendor_dependencies` | OpenCode missing | built from the CLI rows |
| Goal (`agent_goal`) | refused for OpenCode | OpenCode's own `/goal`: [design](opencode-machine-adapter.md#goal). `manageClaudeAgentGoal` becomes `manageNativeGoal` with optional `pause` and `resume`, used by Claude and OpenCode; no third copy |
| Sign-out (`agent_auth` `logout`) | refused | OpenCode 2.7.0 has `opencode auth logout <provider> <credential> --standalone`. Without a terminal it needs the credential id or label and otherwise exits 1 (measured). To measure: the id in `auth list`, and what a running seat does afterwards. It signs out every seat of that OS user, as for the other CLIs. A key given by `env_vars` is not a saved sign-in and is not touched |
| Words during a turn (`interim words`) | Antigravity and OpenCode return none | one reader of `agent_message_chunk` in the ACP stream for every ACP seat |
| Seat whose process vanished (restart) resumes the same conversation | not for cursor-machine and grok-machine | every ACP harness, through the `session/load` they already use after hibernation. To measure on both real CLIs first; if one cannot, it becomes a `without` entry with the measured reason |

## Compatibility

- **Public tools**: the accepted harness values, fields, results and error codes of steps 1 to 4 are the same. The launch result and the resume recipe list the CLIs in another order today; only that order changes.
- **Saved records**: `.agent.json`, recipes, templates and delivery records keep their fields and values, so an older Aiterm reads them after a rollback and a seat started by the older one is resumed by the newer one.
- **Running hosts**: a host keeps the code and argv it was started with. Stream, input and state files do not change.
- **Terminals**: an older Aiterm there is refused by `since`, as now.
- **BellTeam**: nothing to change. Its own table stays separate, because each product runs alone.

## Build order

| Step | Content | Behaviour |
|---|---|---|
| 1 | table; schemas, types, labels, binaries, minimum versions, refusals read it | built |
| 2 | CLI adapters, `acpDriver`, one `harness` launch option; ladders in launch, resume, auth and models go | built |
| 3 | `configureAcpSeat`; the four functions and two fast branches go | built |
| 4 | `turnReader` and `openFailure`; names leave `observeAcpDone` | built |
| 5 | the gaps above, one commit per row | new, needs the audit as a public change |

Not done: the TUI ladders for Claude, Codex, Grok and Cursor in the screen readers and transcript readers stay. They are reached only after the driver was asked, and a new ACP harness never comes there. They change when a new TUI harness is added.

## Checks

- `test/harness-table.test.mjs`: every CLI has an adapter and every machine id a driver; `core.ts` and `index.ts` contain no `opencode` in a comparison, and no source outside the table writes a list of harness ids. This is what stops a new copy.
- The ACP tests (launch, cancel, settings, failure, `auto_approve`, resume, vanished seat) that every harness shares are in `test/acp-seat.test.mjs`, which runs over every ACP row against one fake agent. A new row is tested by its entry there; its own file tests only its adapter.
- Before and after steps 1 to 4, the tool schemas are equal when lists are compared as sets, and the host argv of every harness is equal for new and load.
- Records written by 0.70.216 for all 11 harnesses load and resume.
