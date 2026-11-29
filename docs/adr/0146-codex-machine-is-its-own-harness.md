# ADR 0146: Codex machine mode is its own harness, codex-machine (機械Codex)

Status: adopted (0.70.124, cm-aiterm-elegg, Owner ruling 2026-11-29 07:1x JST: 「T3を真似して、codexの機械の口を作って欲しい。ベルチームの機能は全て維持した上でだ」「Aiterm側の機能だね。我々の場合は。」). Rulings a–e: Lattice `cm-rule-tronie`. Same shape as [ADR 0144](0144-claude-machine-is-its-own-harness.md).

## Decision

- `agent_launch(harness: "codex-machine")` starts the machine seat: one resident `codex app-server` (JSON-RPC over stdio) under `codex-machine-host`, in the seat's tmux / psmux pane. Its lines are data ([ADR 0143](0143-machine-seat-stream-is-data.md), [contract](../architecture/codex-machine-stream.md)); the same public tools `stream_read` / `stream_send` carry them.
- The `codex` (TUI) harness is unchanged and knows nothing of the machine. A hibernated seat wakes in the harness the launch names (the same thread resumes `codex-cli` to `codex-machine` and back); a wake that names none keeps the saved one.
- `kind` stays `codex`: rollout files, hooks, completion, limit reading and the parent delivery proofs are keyed by the vendor and the launch. The one place that tells the two apart is the rollout owner test (`originator`: `codex-tui` for the TUI, `aiterm_codex_machine` for the host's client).
- No new guard. An approval or a question waits for the caller for as long as it takes; nothing answers it or times it out. Model, effort and fast apply from the next turn and the receipt says so (`applies_from`). Untrusted hooks are listed in the launch receipt, never a refusal. The seat is TUI or machine at a time (Codex's writer lock stays); a machine resume first ends this seat's own leftover TUI codex that names the same thread.
- A remote below 0.70.124 refuses `codex-machine` by name (`REMOTE_AITERM_TOO_OLD`, before anything is sent).

## Why the pane holds the server, not a socket

`codex app-server --listen unix://…` (ws on loopback with a token on Windows) also keeps a turn running after its driver dies (measured), but the pane already outlives a module exchange and the ssh job on every OS; a socket adds a second owner to find, secure and clean up. Not adopted.

## Why `kind` stays `codex`

Same reasoning as ADR 0144: the vendor files are shared with the Owner's choice; the isolation is in who reads the screen (nobody), who sends input and who observes.
