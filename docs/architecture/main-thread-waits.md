# External commands do not hold the main thread

Status: current contract of the sources (bellteam/bug-aiterm-main-thread-stall-20270101), in force from the version that contains them. The measurements below are of 0.70.209 (`2902d5e9`), before the change. Tests: `test/main-thread-waits.test.mjs`, `test/main-thread-auth.test.mjs`.

Aiterm answers every MCP call on one main thread. While that thread sits in `spawnSync`, it answers nothing. In production one stall lasted 13.76 s (`opencode auth list` 5.86 s, then 11 seat observations), and a plain `pty_list` waited for all of it (Enikk, `bug-bots-list-slow-20270101.md`).

Rule: on the path of an ordinary tool call, a vendor CLI, a whole process table or a seat observation runs outside the main thread. Public tools, answers, error codes and vendor time limits stay as they are. Differences are listed under "What a caller can notice".

## Measurement

Isolated Aiterm 0.70.209 on the production container (930 processes, load 35-55), its own tmux server with 4 stand-in Claude machine seats. "Held" is the time the event loop stood still during the call. Production has more sessions and was slower per command.

| Call | Held | What held it | Decision |
|---|---|---|---|
| `agent_auth`, `agent_models`, launch and configure checks | production: 4-6 s `opencode auth list`, about 3.5 s `agy models` | vendor CLI | changed (1) |
| `pty_observe`, agent seat | 0.1 s each; production 0.35-0.7 s | `ps` 70%, tmux | changed (2) |
| `pty_send` to an agent seat | 0.35-3.7 s in total, longest piece 0.75 s | whole `ps` before the paste, before Enter and on every ready sample | changed (3) |
| plain `pty_list` | 0.06 s once | `ps` of the delivery owners | changed (3) |
| `pty_list` with `turn`, `own_work` | 0 | already off the thread | none |
| `agent_launch` | 0.55-0.98 s in one piece | the creation step: about 80 tmux commands and 9 pauses of 10 ms; the launch line goes in 256-byte pieces, each with its own identity check | not changed, see below |
| `pty_open`, `pty_read`, `pty_close`, `agent_configure` | 0.11 s or less | single tmux commands | not changed: short |
| `agent_wait` | 0 | | none |

`agent_launch` creation stays synchronous. It is one admission step: no other call of this process can come between the native's creation, its metadata and its launch line. Splitting it would need a new state for a half-created seat. It holds the thread about a second per launch. Launches that arrive together would add up (16 seats after a restart: up to 16 s in one piece), so creation steps take turns: each waits for the one before it to end, with or without an error, and for one `setImmediate`. Calls that arrived meanwhile are answered between two launches. The stall line (4) shows a creation step by name.

Production also had about 60 s without any answer (2026-12-31 23:20:47-23:22:23 UTC); which commands ran is unknown. Of what is measured here, only sends (up to 3.7 s each) and launches add up to that when 16 or more seats start together. Sends no longer hold the thread for the table, and launches take turns. Single tmux commands (5-25 ms) stay; the stall line names them if they add up.

## Function diagram

```mermaid
flowchart LR
  subgraph main["main thread"]
    call["MCP call"] --> wrap["CallTool wrapper<br/>notes the running tool"]
    wrap --> list["pty_list"]
    wrap --> obs["pty_observe"]
    wrap --> auth["agent_auth / agent_models<br/>agent_launch / agent_configure"]
    wrap --> send["pty_send, resume, startup checks"]
    auth --> ctl["agent-resolver<br/>runAgentControlCommand"]
    ctl --> queue["one queue per CLI kind"]
    queue --> collect["spawn-collect spawnCollect"]
    send --> table["process-runtime<br/>readProcessTableAhead"]
    list --> ident["readProcessIdentitiesAsync"]
    table --> collect
    ident --> collect
    watch["loop-stall timer"] --> stderr["one stderr line"]
    wrap -.-> watch
  end
  obs -->|"name, cursor, macOS table"| worker["observe worker thread<br/>core.observeSettledSession"]
  worker --> sync["core.observeSession, unchanged, synchronous there"]
  collect --> child["child process"]
  sync --> tmux["tmux, ps"]
```

| Port | Owner | In / out | Failure |
|---|---|---|---|
| `runAgentControlCommand(bin, args, options)` | `agent-resolver` | same arguments and result shape as the synchronous `spawnAgentControlCommand`, which it replaces; a promise | `error` in the result: `ETIMEDOUT`, `ENOBUFS`, spawn error |
| `spawnCollect(bin, args, options)` | `spawn-collect` | adds `cwd`, `shell`, `killSignal` | as today: settles on its own deadline |
| `runInMacGuiAsync` | `tmux-runtime` | the launchd job of a control command outside Aqua, waiting with timers. `runAgentProtocolCommand` uses it too. The tmux server start keeps the synchronous form | null = no GUI domain, run directly |
| `observeSessionOffLoop(name, cursor, table, fallback, limitMs?)` | `seat-turns-worker` (the module now serves two workers, `turns` and `observe`) | `SessionObservation` | the same message, as `AitermError`; a lost worker answers with the synchronous read |
| `observeSettledSession(name, cursor, table)` | `core` | one observation of one launch | the observation's own error |
| `readProcessTableAhead(waitMs?)` | `process-runtime` | `readDarwinProcessTable` renamed and used on every OS | `{error}` = unknown, never "exited" |
| `watchLoopStalls` | new `loop-stall-log` | running tools in, one line out | none |

## Data flow

```mermaid
sequenceDiagram
  participant B as caller
  participant M as main thread
  participant Q as queue of one CLI
  participant C as vendor CLI
  participant W as observe worker
  B->>M: agent_auth status
  M->>Q: opencode auth list
  Q->>C: start (deadline begins here)
  B->>M: pty_observe seat
  M->>W: name, cursor
  B->>M: pty_list
  M-->>B: list, at once
  W->>W: identity, observe, identity
  W-->>M: observation
  M-->>B: observation + parent_deliveries (read on main)
  C-->>M: stdout, status
  M->>M: auth session still the one read?
  M-->>B: sign-in status
```

## 1. Vendor CLI commands

Calls that change from synchronous to awaited. All are `spawnAgentControlCommand` today:

| Function | Command | Limit, unchanged |
|---|---|---|
| `core.authStatus` (OpenCode) | `auth list` | 30 s |
| `claudeAuthStatus` | `auth status --json` | 5 s |
| `codexAuthStatus` | `login status` | 5 s |
| `grokAuthStatus`, `grokModelCatalog` (`assertGrokModelAvailable`) | `models` | 20 s, `GROK_MODELS_TIMEOUT_MS` |
| `cursorAuthStatus`, `assertCursorAuthenticationReady` | `status` | 5 s |
| `cursorModelLines` (`cursorModelCatalog`, `cursorModelChoices`, `assertCursorModelAvailable`) | `models` | 5 s |
| `antigravityAuthStatus`, `antigravityModelRows`, `antigravityModelChoices`; `resolveAntigravityModel` (its catalog callback) | `models`, ACP probe, `--version` | 30 s |
| `authenticateAgent` logout, two places | `logout`, `auth logout` | 15 s |

Their callers await them: `authenticateAgent`, `listAgentModels`, `configureAgentInLock`, `configureCursorMachineSeat`, `configureGrokMachineSeat`, `prepareAgentLaunch`. `prepareAgentLaunch` becomes async and still returns the synchronous creation step. `openAgent`, which only tests call, becomes async with it.

**One queue per CLI kind.** The caller names the kind (`opencode`, `claude`, `codex`, `grok`, `cursor`, `antigravity`); the executable is not the key, because the Antigravity probe runs `node` and a seat keeps the path of its launch time. Commands of one kind run one after another, in call order. Different kinds run side by side. Protects: the stored login. `grok models` renews an old token and deletes `auth.json` when the renewal fails, so two at once can lose a working login; and a logout keeps its place between two status reads. This is today's order within one Aiterm.

| state | event | next | effect |
|---|---|---|---|
| queued | the one before it releases the queue | running | spawn, deadline starts |
| running | child closes | released | caller gets status, stdout, stderr |
| running | spawn error | released | caller gets `error` |
| running | output cap | ending | caller gets `ENOBUFS`; child gets the kill signal |
| running | deadline | ending | caller gets `ETIMEDOUT` at once; child gets the kill signal |
| ending | child exits | released | late output is ignored |
| ending | 5 s passed | released | `SIGKILL` first, then release |
| any | the Aiterm process ends | gone | nothing is stored; a running child ends by itself |

The kill signal is `SIGTERM`, for the probe `SIGKILL`. The caller is answered at the deadline, but the next command starts only when the old child is gone or has been sent `SIGKILL`: two commands of one CLI never overlap on a stored login.

Self-exit: a command releases the queue at its deadline + 5 s at the latest, also when the child survives `SIGKILL`.

**An auth change beside a status read.** A status without a session is one official answer from between its call and its return; nothing else is mixed into it. In `authenticateAgent` with a session, the code acts on the answer: it promotes a staged Codex login, starts onboarding with `respawn-pane -k`, or answers `authenticated`. A cancel, a respond or a second status can now run during the wait. After every awaited status in the session loop (today's lines 7642 and 7664), before any effect:

| seat after the wait | answer | effect |
|---|---|---|
| session gone or no metadata | `failed`, "The authentication session was lost." (existing words) | none |
| other `launch_id` | `failed`, "generation changed" (existing words) | none |
| same launch, metadata differs (another call moved the phase) | `waiting` | none; the next status reads the new phase |
| unchanged | as today | as today |

The generation is the `launch_id` alone. Inode and birth time are no part of it: `writeJson0600` renames a new file into place, so every metadata write of the same sign-in changes them. "Metadata differs" compares with the record as it was read from the file, not with the object in memory.

These three answers go through `result()`, not `res()`. `res()` drops the staged Codex login on `failed`, and the stage path is made from the session name: an old status would delete the stage of a new login with the same name. The stage of a lost session is still removed by the cancel, by the next status or by the sweep.

`pendingExitRefusal` uses the same check in its 100 ms pauses; it has the same defect today.

The Antigravity relogin branch (lines 7611-7631) reads the official status before it takes the session file lock. Inside the lock it repeats its checks (launch, relogin phase, metadata and pane unchanged) and writes, without an await: a second call of the same Aiterm that met the lock would be told that it is stale and that the session must be closed. If another call has already made the move, the answer is `waiting`.

**Launch and configure.** The vendor check of a launch ends before the native admission, so no seat exists while it waits. Its place among the refusals does not move. For Grok and Cursor it also ends before `withUserConfigLock` is taken: that lock counts as abandoned after 120 s, and a wait in the queue must not use that time up. The checks on the name run once more at the start of the creation step, because the name can be taken or go dormant during the wait: `assertNoDormantSession`, and for a repeated Claude launch operation the existing-seat answer (`requireMatchingClaudeLaunch`), so that two equal launches still give one seat and the same answer. Configure holds the seat's send lock across the wait. After it, `configureAgentInLock` compares the current `launch_id` with the one it started from, as the machine seats' `idle()` does, and refuses with `EXECUTION_STALE_GENERATION` before `beforeChange()`.

## 2. Seat observation

`pty_observe` runs `core.observeSession` unchanged on its own worker thread, like `readSeatTurns` since 0.70.43. Rewriting it with awaits was rejected: `observeSession` has about 20 synchronous callers inside sends and resumes, and each await would be a new gap. A second worker, not the turns worker, because one turns read can take seconds and observations do not wait for it today. Observations keep running one after another, in call order.

Today no other call of the same process can come between the reads of one observation. On the worker it can. `observeSettledSession` therefore reads an identity before and after:

identity = `launch_id`, lifecycle state (`agentDormantState`), and `session_id, pane_id, pane_pid, pane_dead` from one `display-message` ("absent" when it fails).

| state | event | next | effect |
|---|---|---|---|
| reading (1-3) | result or error, identity equal | done | return it, or throw it |
| reading (1, 2) | result or error, identity differs | reading (+1) | the result is dropped, the later identity becomes the first one |
| reading (3) | identity differs again | done | throw the existing "Cannot get the pane activity observation" |
| any | worker died | done | synchronous read on the main thread, as for turns |
| any | 60 s since the worker began this observation | done | the existing process-table error (`ETIMEDOUT`, unknown); the worker is given up, and the observations behind it go to a new one. No synchronous read: it would stop the main thread on the same command |

What it guarantees:

- One answer never mixes two launches. Close, relaunch, resume, hibernation and pane exit each change the identity.
- A seat closed in the middle is answered as `missing`, not with a tmux read error, because the error is read again too.
- An observation called after a send, launch or close has returned sees its effect: those effects are in tmux and in files before their answer.
- One stuck `ps` or tmux costs one observation 60 s, never the ones after it for ever. The timer is on the main thread. A given-up worker ends when its command ends.
- Cost: two tmux commands per observation, about 12 ms, on the worker.

The macOS table is still read ahead on the main thread with its 30 s wait, and handed over as rows or as an error message. On Linux and Windows the worker reads the table in place, after the pane, as today. Not using the shared table there is deliberate: a table begun before a launch shows no harness, and the seat would read `dead`.

**Native target frames.** A frame lives in `AsyncLocalStorage` and does not reach a worker. `pty_observe` is called outside every frame, so it loses nothing. Callers inside a frame (send, resume, launch) keep `core.observeSession` on the main thread. Their frame survives the awaited table read, and every targeted tmux command still verifies the pinned native, so a replaced native is refused as today.

`parent_deliveries` and interim words stay on the main thread; they read this process's own state.

## 3. Process table outside observation

`readDarwinProcessTable` loses its macOS condition and its name. Its callers already pass the result on: `SendGate.table`, `sendProcessTable`, `assertDialogTableKnown`, `prepareAgentInput`, the resume and stop checks in `core`, and `codex-parent-receiver`. Linux and Windows then follow the macOS path that is in production: `readRuntimeProcessesShared`, where a caller only gets a table begun after its call, and calls that arrive together share it.

The table is now older than the pane read that follows it. That is safe here: these callers hold the seat's send lock, and a launch or resume in the same send ends before the table is begun. `pty_observe` has no lock and is excluded above.

`readProcessIdentitiesAsync` runs its existing commands through `spawnCollect` on every OS (Windows: the native helper of [native-runtime.md](native-runtime.md#windows-process-reads), 15 s).

`agent_configure` awaits the same table in its two places: the seat environment of a Claude catalog read, and the observation of a Codex seat in a turn.

Left synchronous: `runtime-retire`, `agent_stop`, the setup commands: they are not ordinary calls, or they signal processes right after the read. Also the binding check of `agent_goal` right before its input, because it runs inside the admission and nothing may come between it and the input (one `ps`, about 0.07 s measured).

### Hibernate

`pty_close {hibernate:true}` is an ordinary call (BellTeam's idle stop), so nothing on its way reads the whole process table on the main thread. The idle clock's check runs the same code. Each moment reads one table, and every reader of that moment uses it. `process-tree-stop` reads the table with the session column (`readSessionTableShared`).

The seat's send lock is held over the whole stop, as before. What the lock does not cover can change during an awaited read: the launch, the lifecycle record, the last input and the pane. So each table is followed, without an await, by the check of all four and then by the signal.

Measured on the Linux container (about 450 processes, one stand-in Codex seat, three runs): the longest hold of one hibernate was 391-426 ms before and 81-105 ms after. What is left are single tmux commands.

#### Hibernate parts

```mermaid
flowchart LR
  close["pty_close hibernate / idle clock"] --> check["checkAgentIdle (core)"]
  check --> idle["checkIdleSeat (agent-idle)"]
  idle -->|"table(), snapshot(table)"| read["readProcessTableAhead"]
  idle -->|"stop(verify(table))"| tree["stopProcessTree"]
  tree --> session["readSessionTableShared"]
  read --> collect["spawnCollect"]
  session --> collect
```

#### Hibernate data flow

```mermaid
sequenceDiagram
  participant S as stopProcessTree
  participant P as ps / PowerShell
  participant V as verify (core)
  S->>P: table (awaited)
  P-->>S: rows
  S->>V: rows
  V->>V: launch, lifecycle, last input, pane identity (no await)
  V-->>S: unchanged, or throw
  S->>S: signal the targets whose identity the same rows show
```

#### Hibernate states

```mermaid
stateDiagram-v2
  [*] --> reading: pass (TERM, HUP or KILL)
  reading --> checking: table read
  reading --> refused: table unreadable (unknown, never exited)
  checking --> signalled: seat unchanged
  checking --> refused: launch, lifecycle, input or pane changed
  signalled --> [*]
  refused --> [*]: no signal, stopping record cancelled or kept as today
```

## 4. Stall line

A 100 ms timer on the main thread. When it is 500 ms or more late, one line goes to stderr, which BellTeam's Body inherits into its log:

```text
aiterm: loop stall start=2026-12-31T23:16:15.820Z ms=13760 running=pty_observe:bot-1a2b3c4d:310,agent_auth:5870
```

`running` names up to 8 tool calls that were open during the stall, the newest first, with the session name and the milliseconds since each began; `-` when there was none. No arguments, paths or text. The timer starts with the connection, is `unref`'d and ends with the server. It changes nothing else. A computer that slept can also produce a line. Consumer: `r1-trony-live`, and the next cause search.

## What a caller can notice

- Answers can arrive in another order than the calls. MCP matches them by id.
- A vendor CLI that ignores `SIGTERM` is answered at its limit; before, Aiterm waited until it ended.
- Linux and Windows: a send waits at most 10 s for the process table and then goes on with "unknown", as macOS does ([native-runtime.md](native-runtime.md), "One time limit for a whole send"). Before, Linux had no limit and Windows 15 s, with the whole server standing still. Elsewhere one `ps` run ends as unknown after 60 s.
- An observation that hangs for 60 s ends as an error; before, it never ended.
- `stderr` of a vendor CLI above the output cap is cut, no longer an `ENOBUFS` failure.

## Tests

- A slow stand-in for a sign-in command, a model command and an observation: a plain `pty_list` in the middle answers without waiting for any of them.
- Two commands of one CLI kind do not overlap, the Antigravity probe included; two kinds do. A command that ignores `SIGTERM`: the caller gets `ETIMEDOUT` at the limit, and the next one starts only after the old child is gone.
- An observation whose command never ends: the existing error at the limit (shortened for the test), the next observation answers, and the main thread never stands still.
- Two launches at once: a plain `pty_list` is answered between them. Two equal Claude launch operations at once: one seat, the same answer.
- A seat relaunched, closed, or hibernated between the pane read and the capture: an answer of one launch only, or `missing`. Three changes in a row: the existing error.
- A cancel, and a second status, during the official status of a finished auth pane: no respawn, no promotion, the answers of the table above. A second status that promotes a staged Codex login while the first waits: the first answers `waiting`. Cancel and start with the same name: the new stage is still there.
- Antigravity relogin: a status and an input during a slow `agy models` give no stale-lock error.
- A launch whose name is taken during the vendor check is refused, and no seat remains.
- An error of the observation has the same text from the worker as from the direct call.
- Linux send: no synchronous whole-table `ps` on the main thread; a harness that exited before the paste is still refused.
- A hibernate makes no synchronous whole-table `ps`, and a plain `pty_list` answers while its `ps` is slow (`test/agent-idle-core.test.mjs`). A seat that gets input while the table is read gets no signal.
- A blocked main thread writes one stall line with the tool's name; a quiet one writes none.

## Completion waits

`agent_wait`, the parent-delivery watch and the steer follow read again when a file of the seat changed, not on a clock (`fileChanges` in `machine-stream-wait.ts`, shared with `stream_read`). A timer remains only for what no file reports: the usage-limit screen, the grace periods of a steered text, the settle of an idle Claude machine turn, and a harness record whose path is not known yet.

### Completion wait parts

```mermaid
flowchart LR
  callers["agent_wait / parent-delivery watch"] --> loops["completion loops (core, codex, cursor, grok, acp, steer-follow)"]
  loops --> changes["fileChanges (machine-stream-wait.ts)"]
  changes --> os["OS watchers / 100 ms size comparison"]
```

### Completion wait data flow

```mermaid
flowchart LR
  harness["hooks / hosts / CLI"] --> files[("event, transcript, marker, state, metadata files")]
  files --> changes[fileChanges]
  changes -- "changed, due time or abort" --> loop[completion loop]
  loop -- reads --> files
  loop --> result["done / error / rate_limited / closed / input changed / timeout"]
```

### Completion wait states

```mermaid
stateDiagram-v2
  [*] --> reading
  reading --> waiting: nothing final yet
  waiting --> reading: file changed / due time / abort
  reading --> [*]: answer, closed, deadline or abort (watchers closed)
```
