# Seat changes: `pty_list` that waits

Status: design, not built (chart bellteam/aiterm-turn-notices-20270101, d1). Owner of the port: Aiterm (Elegg). First consumer: BellTeam execution (Kilo; code by Bell). Nothing in it is special to BellTeam.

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
- No `cursor`, or one this Aiterm process does not know (restart, reconnect, other `include`, other exclusion list, failed file watch): the whole list at once, `full: true`. That is the one full read.
- Nothing changed until `wait_ms`: `sessions: []`, `gone: []`, `full: false`. It states that the held list is right at `observed_at`.
- The cursor names a state, not a queue. An answer that never arrived is given again, because the caller repeats its old cursor. Changes between two calls arrive merged, latest row only: turn A ended and B began = one row with B's `turn_id`, and the caller ends A. Order cannot be wrong.
- `unreadable_sessions` is complete in every answer, and a seat entering or leaving it ends the wait. Such a seat is neither changed nor gone.
- There is no `_meta["aiterm/seat_turns"]`, with or without `wait_ms`: it was removed in 0.70.119. Rows carry no `route_since`; that comes from `forward_status` / `ensure_forward` (`ready_at`). Seats on a terminal are in the list of that terminal's Aiterm, read with `remote`.
- Changes of plain terminals (no harness) are not reported.
- Without `wait_ms` nothing changes, for any caller: the seats are read at that moment, never taken from the held rows. A plain `pty_list` after `agent_launch` or `pty_close` returned shows that change, as today.

**Terminals.** The same call with `remote` runs on that machine's Aiterm; the relay passes arguments and answer through. `pty_list` already has a warm connection of its own there. That connection is renewed after 10 minutes, which costs one full answer.

**Old and new.** An Aiterm without these arguments ignores them and answers at once without `cursor`. The caller then keeps its timer for that machine alone.

## What Aiterm does

One watch per process and per (`include`, `exclusions`). The first call with `wait_ms` starts it; it ends 60 s after the last one. It holds the rows, and reads a seat again only for a reason:

| Reason | Found by | Cost when idle |
|---|---|---|
| seat launched, resumed, hibernated, closed | its record files in the agents directory | none (file events) |
| turn of a machine seat | its state file, when `state` differs | none |
| turn of a screen seat | its activity, event and conversation files; while it runs or is unreadable, also every 5 s | none |
| terminal, host or CLI ended, nothing written | signal 0 to the known pane and harness processes, every 2 s | no program started |
| own work | one process table every 5 s, for seats whose turn runs or whose last `own_work` is not zero or not readable, and once after a turn ends | none |

Stream and input files, which grow all through a turn, are not a reason. On Windows, which does not report appends, sizes of the live seats' files are compared as `fileChanges` does today. The reads themselves are the existing ones (`readSeatTurns` on its worker, `seatOwnWork`). The two sweeps that `pty_list` runs today run at the start of each call, so at least every 30 s.

Known limit: a screen seat that starts a turn by itself and writes nothing yet is seen at its first record.

### Function

```mermaid
flowchart LR
  C[caller] -->|"cursor, wait_ms"| L[pty_list]
  L --> W["seat watch: held rows, sequence"]
  L -->|"no wait_ms"| A[listSessionsResult + withSeatFacts]
  W -->|"first read"| A
  W -->|"one seat"| T[readSeatTurns worker]
  W -->|"seats with work"| O[seatOwnWork]
  F[fileChanges] --> W
  P["signal 0, 2 s"] --> W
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
| held | reason for a seat | held | read that seat; row differs: new sequence, waiting calls answer |
| held | turn not readable just now | held | row kept, read again in 5 s; still not readable: the row changes to `turn: null` |
| held | call, cursor older than held | held | answers at once with the rows changed since |
| held | call, cursor current | held | waits for a change, `wait_ms` or cancel |
| held | file watch fails | none | waiting calls answer with a fresh full list |
| held | 60 s without a call | none | watchers and timers closed |

Nothing is stored on disk. A restart begins at none, and the caller's cursor is then unknown.

## What the caller does

One call open at a time per machine; on each answer, apply it and call again. On an error, call again after a pause with the same cursor.

1. **Keep a table of the rows.** A row is sent only when it changes in Aiterm. What the caller drops on its own events (in BellTeam: configuration, close or launch, new session, new member) it fills again from its table, so it evaluates the whole table on every answer and on its own timer. (BellTeam's held seat list, PR 5244, is the exception: after its own launch or close it drops the list and reads one plain `pty_list`.) In BellTeam the lost-route retries, the stream readers and the `exitedLaunches` override run from that table too.
2. **Date a row by the arrival of the answer that carried it**, in the caller's own order, never by the start of the call: a call is open for up to 30 s, and a read dated by its start would be dropped although it is never sent again. A held row keeps its date. `observed_at` is information only; a terminal's clock is another machine's.
3. An empty answer confirms the whole table, so it renews the freshness (15 s in BellTeam).

## Rejected

- MCP notifications: lost with the connection, need a subscription, a sequence and a resend, and the terminal relay does not carry them.
- A new tool: same rows, same arguments, a second list to keep equal.
- A digest the caller sends back instead of a sequence: every answer would be the whole list.

## Proof (e1)

- Each of the four needs, on a machine seat and a screen seat: the row arrives within 5 s; for a self-started turn too.
- An answer lost on the way is given again. Aiterm restarted: full list. Old Aiterm: no `cursor`.
- A killed host without a last write becomes `vanished` or gone.
- Cost with about 330 saved seats, none working, and with about 20 working: CPU share and programs started, before and after.
