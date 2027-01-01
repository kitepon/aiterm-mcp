# Seat changes: `pty_list` that waits

Status: design, audited (Eternity, a1: 6 findings, settled below), built in `src/seat-watch.ts`, measured (chart bellteam/aiterm-turn-notices-20270101). Owner of the port: Aiterm (Elegg). First consumer: BellTeam execution (Kilo; code by Bell). Nothing in it is special to BellTeam.

## Why

BellTeam reads every seat with `pty_list {include: ["turn", "own_work"]}` every five seconds, also while nobody works. It needs to hear when a turn starts or ends (self-started turns too), when a seat's own work changes, and when a seat appears, goes dormant or is gone.

## Contract

`pty_list` takes two more arguments, in the manner of `stream_read`.

| Argument | Meaning |
|---|---|
| `wait_ms` (0-30000) | asks for a `cursor` in the answer. With a valid `cursor`, waits until something in an agent seat's row, or `unreadable_sessions`, changes, at most this long |
| `cursor` | the `cursor` of the previous answer |

| Answer field (only with `wait_ms`) | Meaning |
|---|---|
| `cursor` | opaque; pass it to the next call |
| `full` | true: `sessions` is the whole list, replace what you hold. false: `sessions` holds only the agent rows that changed |
| `gone` | with `full: false`: names of seats that left the list |

- A row is the whole row of today: `current_command` (also `hibernated`, `vanished`), `launch_id`, `turn`, `own_work`, `limit_end` and the rest. There is no second event format. A row replaces the held row of the same `session_id`.
- Every field counts as a change except `attached`, `width` and `height`. `last_input_at` moves once per input Aiterm types, not per keystroke; `own_work` is looked at every 5 s for all seats in one pass. So the rate is one answer per turn start, turn end, input, launch or close, and at most one per 5 s for own work, however many seats work.
- An agent seat keeps its `harness` while Aiterm has its record: also when its CLI has exited and the shell is back, and when it is `vanished`. If the record goes and the terminal stays, the row comes once more with `harness: null`. A seat that leaves the list (closed, or vanished where today's list does not show it) is in `gone`.
- `sessions` and `gone` never share a name: a seat closed and launched again under its name is in `sessions` only.
- No `cursor`, or one this Aiterm process does not know (restart, reconnect, other `include`, other `env_keys`, other exclusion list, older than the last 1000 `gone` names): the whole list at once, `full: true`. That is the one full read.
- Nothing changed until `wait_ms`: `sessions: []`, `gone: []`, `full: false`. It states that the held list is right at `observed_at`.
- The cursor names a state, not a queue. An answer that never arrived is given again, because the caller repeats its old cursor. Changes between two calls arrive merged, latest row only: turn A ended and B began = one row with B's `turn_id`, and the caller ends A. Order cannot be wrong.
- `unreadable_sessions` is complete in every answer, and a seat entering or leaving it ends the wait. Such a seat is neither changed nor gone; if it then leaves the list, it is in `gone`.
- There is no `_meta["aiterm/seat_turns"]`, with or without `wait_ms`: it was removed in 0.70.119. Rows carry no `route_since`; that comes from `forward_status` / `ensure_forward` (`ready_at`). Seats on a terminal are in the list of that terminal's Aiterm, read with `remote`.
- Changes of plain terminals (no harness) are not reported.
- Without `wait_ms` nothing changes, for any caller: the seats are read at that moment, never taken from the held rows. A plain `pty_list` after `agent_launch` or `pty_close` returned shows that change, as today.

**Terminals.** The same call with `remote` runs on that machine's Aiterm; the relay passes arguments and answer through. `pty_list` already has a warm connection of its own there. That connection is renewed after 10 minutes, which costs one full answer.

**Cancel.** Cancelling a waiting call ends that call only; the cursor stays good.

**Old and new.** `cursor`, `full` and `gone` are optional in the output schema also when `wait_ms` was given, so that a relay to an older terminal passes. An Aiterm without these arguments ignores them and answers at once without `cursor`. The caller then keeps its timer for that machine alone.

## What Aiterm does

One watch per process and per (`include`, `env_keys`, exclusion list). The first call with `wait_ms` starts it; it ends 60 s after the last one. It holds the rows and looks every 2 s, the next look starting after the last has ended. A look compares the stamp (inode, size, time) of files and sends signal 0 to known processes. It starts no program and reads no file unless there is a reason to read a seat:

| Reason to read a seat | Found by |
|---|---|
| launched, resumed, hibernated, closed | the stamp of the agents directory; then its names and the seats' records |
| turn start or end | its state, activity or event file changed; or its conversation file changed while the held turn is not running |
| a conversation file that is new (first turn, `/new`, next day) | the stamp of the folder where the harness makes them, for live screen seats; the seat's file is looked up again at each read |
| input typed, or conversation written, and the turn still reads idle (screen seats and `codex-machine`; the other machine seats write busy and idle in their state file, which is a reason by itself) | every look for 15 s. Aiterm records an input before it presses Enter (up to 5 s before, on Cursor), and a screen shows busy a moment after the record |
| turn runs (screen seats and `codex-machine`, whose turn is read from the rollout), is not readable, or contradicts the host's state file | every 5 s |
| terminal, host or CLI ended, nothing written | signal 0 to the pane process and to the host or CLI process; one found dead is forgotten, so it is a reason once. Where psmux gives no pane process, its registry file |
| own work | one process table every 5 s, for seats whose turn runs or whose last `own_work` is not zero or not readable, and once for every seat that was read (a turn can begin and end between two looks) |

- Stamps are taken before the read. What changes during a read therefore differs at the next look, and nothing is lost.
- A seat with a reason gets its whole row again. All seats of one look share one terminal list call and one `readSeatTurns` worker call; `own_work` is `seatOwnWork`. The row decides whether there is an answer, not the file.
- Only live seats' files are looked at. The dormant ones (about 310 of 330) need the agents directory alone.
- Of the two sweeps `pty_list` runs today, the idle clock sweep starts programs, so a call with a `cursor` runs it at most every 5 minutes. The other already has that limit.

Why a look every 2 s and not file events: 300 stamps take 0.25 ms (main-server, 2027-01-01), 0.01 % of one CPU. File events would need the same comparison on Windows, one watcher per file on macOS, a second way for folders that do not exist yet, a path for a failed watcher, and a mark for events during a read.

Known limits: a screen seat that starts a turn by itself and writes nothing yet is seen at its first record. A start or end is seen up to 2 s late, and up to 5 s late where only the screen or the rollout shows it; the read itself comes on top. Reading the end of one managed turn takes about 0.6 s (0.3 s of it is the settle pause of `readManagedSeatTurn`), one seat after another, so when 7 turns end within a few seconds the last is seen up to 10 s late.

### Function

```mermaid
flowchart LR
  C[caller] -->|"cursor, wait_ms"| L[pty_list]
  L --> W["seat watch: held rows, sequence"]
  L -->|"no wait_ms"| A[listSessionsResult + withSeatFacts]
  W -->|"first read"| A
  W -->|"seats with a reason"| N["terminal list, rows of those seats"]
  W -->|"seats with a reason"| T[readSeatTurns worker]
  W -->|"seats with work"| O[seatOwnWork]
  F["every 2 s: file stamps, signal 0"] --> W
  L -.->|remote| R["the terminal's pty_list"]
```

### Data flow

```mermaid
sequenceDiagram
  participant B as caller
  participant A as Aiterm
  participant S as seat files
  B->>A: include, wait_ms
  A-->>B: full list, cursor c1
  B->>A: cursor c1, wait_ms
  S->>A: state busy
  A->>A: read that seat
  A-->>B: its row, cursor c2
  B->>A: cursor c2, wait_ms
  Note over A: 30 s, nothing
  A-->>B: no rows, cursor c2
  Note over B,A: Aiterm restarts
  B->>A: cursor c2, wait_ms
  A-->>B: full list, cursor d1
```

### States of the watch

| State | Event | Next | Effect |
|---|---|---|---|
| none | call with `wait_ms` | reading | full read |
| reading | read done | held | waiting calls answer `full: true` |
| reading | read failed | none | the call fails as `pty_list` does today |
| held | look finds a reason for a seat | held | read that seat; row differs: new sequence, waiting calls answer |
| held | turn not readable just now | held | row kept, read again in 5 s; still not readable: the row changes to `turn: null` |
| held | call, cursor older than held | held | answers at once with the rows changed since |
| held | call, cursor current | held | waits for a change, `wait_ms` or cancel |
| held | the list cannot be read | none | waiting calls fail as `pty_list` does today; the next call reads in full |
| held | 60 s without a call | none | the timer ends |

Nothing is stored on disk. A restart begins at none, and the caller's cursor is then unknown.

## What the caller does

One call open at a time per machine; on each answer, apply it and call again. On an error, call again after a pause with the same cursor.

1. **Keep a table of the rows.** A row is sent only when it changes in Aiterm. What the caller drops on its own events (in BellTeam: configuration, close or launch, new session, new member) it fills again from its table, so it evaluates the whole table on every answer and on its own timer. (BellTeam's held seat list, PR 5244, is the exception: after its own launch or close it drops the list and reads one plain `pty_list`.) In BellTeam the lost-route retries, the stream readers and the `exitedLaunches` override run from that table too.
   Only its own `agent_launch`, or `pty_close` without `hibernate`, sets the old launch's row aside (a hibernated row keeps its `launch_id` and is applied like any other). Remember the `launch_id` of the row held before the call: rows with that `launch_id` are not applied, unless `agent_launch` returned that same one. Rows with any other `launch_id` are applied; a send that resumes a hibernated seat gives it a new one without a launch by the caller. Never drop by seat name, because the row of the new launch can arrive before `agent_launch` returns, and an unchanged row is not sent again. When the launch or close failed or its outcome is unknown, stop setting the row aside, cancel the waiting call and send the next one without `cursor`: the row may not have changed, so only a full answer settles it. What Aiterm has not seen yet then still arrives on the new cursor. No other event makes a held row wrong.
2. **Two marks per row.** *Order*: the arrival of the answer that carried the row, in the caller's own sequence, never the start of the call (a call is open for up to 30 s, and a read dated by its start would be dropped although it is never sent again). Later answers without the row leave it. *Freshness*: every valid answer, empty or not, states that all rows it does not name are still right, so it renews the freshness of the whole table. `observed_at` is information only; a terminal's clock is another machine's.
3. **Choose `wait_ms` below the freshness limit** (BellTeam: 15 s, so about 10 s).
4. A caller that learns a turn's end earlier by another way keeps that end while the held row still shows the same `turn_id`.
5. Merge before handing on: a `full: false` answer is never the list.
6. Give the call a timeout above `wait_ms`, and cancel it when stopping.

## Rejected

- MCP notifications: lost with the connection, need a subscription, a sequence and a resend, and the terminal relay does not carry them.
- A new tool: same rows, same arguments, a second list to keep equal.
- File events instead of a look every 2 s: see above.
- Closing a watch when a call comes with another exclusion list: two callers with different lists would end each other's watch and read in full every time. The old one ends by itself after 60 s and costs stamps only.
- A digest the caller sends back instead of a sequence: every answer would be the whole list.

## Proof (e1)

- Each of the four needs, on a machine seat and a screen seat: the row arrives within 5 s; for a self-started turn too.
- No stale idle or running: `codex-machine` at both ends of a turn with the rollout written late; two machine turns back to back; input on a screen seat whose busy mark comes late; first turn and `/new` on `codex-cli` and `cursor-cli`; a change during a read.
- Same name closed and launched between two calls; an unreadable seat that is closed.
- An answer lost on the way is given again. Aiterm restarted: full list. Old Aiterm: no `cursor`.
- A killed host without a last write becomes `vanished` or gone.
- Cost with about 330 saved seats, none working, and with about 20 working, before and after:

Measured 2027-01-01 on main-server (32 threads, load 11 to 17): one server process, 310 hibernated and 20 live stand-in `claude-machine` seats, `include: ["turn", "own_work"]`, 90 s each. Working = turns of 45 s, 20 s apart. CPU is the share of one core.

| | every 5 s, no `wait_ms` | `wait_ms: 30000` with `cursor` |
|---|---|---|
| nobody works: server / programs it starts | 23.9 % / 62.9 % | 1.1 % / 0.7 % |
| 20 work: server / programs it starts | 20.6 % / 49.8 % | 5.1 % / 10.5 % |
| one call, median / longest (20 work) | 3.9 s / 8.2 s | waits |
| turn start or end to the answer, median / longest | 6.4 s / 10.3 s | 3.0 s / 9.5 s |

No event loop stall of 500 ms or more was logged in the measured server. The 500-700 ms stalls seen in `test/pty-list-wait.test.mjs` come with launches and closes that the test runs in the same process as the server.
