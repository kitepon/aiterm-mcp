# Changelog

All notable changes to **aiterm-mcp** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

- Changed: a `pty_list` pass over unchanged saved seats reads no record file and lists the agents directory no more than once, also right after another seat wrote. With 330 saved seats and 12,800 files one pass went from about 50 ms to 14 ms, and right after a write from 86 ms to 31 ms.

## [0.70.212] - 2027-01-01

- Fixed: on Windows, `agent_auth` starts the official sign-in command as the pane's process instead of typing it into a shell that is still starting. The first character could be lost, so the command failed (`bash: d: command not found`) and the sign-in never began.
- Fixed: on Windows, an `agent_auth` session started with `env_vars` could stop with `AGENT_AUTH_ENV_INVALID`, depending on the order in which psmux listed the session environment.
- Fixed: after an interrupt, the next `pty_send` to a `claude-machine` seat starts a new turn again, and the wait on the interrupted input ends as `input_changed` (broken in 0.70.211).
- Fixed: `pty_list` no longer reads every Claude seat's transcript again on each call. The cache of usage-limit answers was emptied whenever it held 256 entries, so with more saved Claude seats than that nearly every transcript was read on every call. `pty_list` also reads a seat's resume record only when `env_keys` is given, and a seat's activity record once per row.
- Changed: `pty_list` with `include: ["own_work"]` starts one tmux process for the panes of all seats instead of one per seat (Linux, macOS; Windows reads each seat as before), and matches a process to a seat's launch id before the command pattern.
- Changed: a `stream_read` that waits (`wait_ms`) no longer re-reads the seat ten times a second. On Linux and macOS it reads when the stream or state file changes. Windows does not report appends to a file its writer holds open, so there Aiterm compares the size and time of the two files every 100 ms and reads only when one differs. With 36 idle waits on Linux, the CPU share of one core went from 1.9–2.9% to 0.00%.

## [0.70.211] - 2027-01-01

- Changed: `pty_send` to a machine seat (`claude-machine`, `codex-machine`, `cursor-machine`, `grok-machine`, `antigravity-machine`) writes the message at once. It no longer waits for other sends to the same seat and no longer reads the process list or the terminal first. Aiterm looks at the seat only when the seat did not take the message, wakes it if it is gone, and sends again, so a message can arrive twice. `opencode-machine` and screen seats are unchanged.

## [0.70.210] - 2027-01-01

- Fixed: Aiterm answers other calls while an external command runs. Sign-in checks, model lists and logouts run off the main thread, one at a time per AI CLI; `pty_observe` reads on its own worker thread and is read again when the seat was closed or relaunched meanwhile; the process list behind sends, resumes and configuration is read without blocking. Before this, one slow sign-in check held every answer, `pty_list` included. Design: `docs/architecture/main-thread-waits.md`.
- Changed: several launches at once create their terminals one after another, and other calls are answered between them. Creating one terminal still holds the server for up to about 1 second.
- Added: when the server could not answer for 0.5 seconds or longer, it writes one line to stderr with the length and the calls that were running.
- Fixed: `pty_close` with `hibernate: true` works on an idle ACP machine seat (`opencode-machine`, `cursor-machine`, `grok-machine`, `antigravity-machine`) whose last turn failed or was cancelled. It answered `AGENT_BUSY`.
- Changed: `opencode-machine` on a terminal needs Aiterm 0.70.210 or newer there. With an older version, a seat whose key was switched off could not be closed after a failed or cancelled turn.

## [0.70.209] - 2026-12-31

- Fixed: on Windows, `pty_observe` answers `dead` / `harness_exited` for a Cursor seat whose CLI has exited. Cursor stayed `unknown` / `harness_process_unresolved`. Applies to seats launched or resumed with this version.
- Fixed: on Windows with a space in the user profile path, a running Cursor seat is found by Cursor's own `node.exe`.

## [0.70.208] - 2026-12-31

- Fixed: a Claude Code seat starts again in a folder Claude Code has not trusted yet. Claude Code 2.1.358 changed the folder trust screen ("Trust this folder?"), so the launch ended `AGENT_STARTUP_BLOCKED` / `unrecognized_screen`. Both the new and the older screen are answered.

## [0.70.207] - 2026-12-31

- Fixed: on Windows, `agent_auth` no longer reports `failed` (`signal=0`) when the official sign-in process exits normally.
- Added: the `opencode-machine` harness, which runs OpenCode (`opencode acp`) as a machine seat: launch, resume, send, cancel, stop, configure, `agent_models` and `agent_auth`, with `allowed_providers` to limit a seat to chosen providers. A send during a turn is refused with `AGENT_SEND_BUSY` and nothing is queued. Contract: `docs/architecture/opencode-machine-adapter.md`.
- Fixed: a send to a terminal that has just closed is refused as `native_replaced`, not `identity_unknown`, when tmux answers the pane read with blank fields. A pinned frame judges by the native id, so a recreated name does not hide it; a blank read of a terminal that is still there stays `identity_unknown`.

## [0.70.206] - 2026-12-31

- Fixed: a relayed `pty_send` whose shell probe or SSH connection failed is reported as `not_started`, not `possible`. It counts as issued only from the moment `tools/call` is written.

## [0.70.205] - 2026-12-31

- Fixed: `retire-stale` on a Linux host no longer ends processes inside containers. The sweep of servers outside every seat ends only `aiterm-mcp` in the caller's own PID namespace, and no longer ends a `claude-machine-host`. Before this, an update on the host ended Claude seats running in containers.
- Fixed: ending a leftover TUI `codex` before a `codex-machine` resume is also limited to the caller's own PID namespace.
- Fixed: every `grok-machine` turn after a seat's first was settled from an older turn when the Grok CLI kept its own `events.jsonl` for the session; a send now returns a cursor into the ACP stream.

## [0.70.204] - 2026-12-31

- Fixed: a `grok-machine` turn cut by the free-usage limit is reported with `quota_exhaustion` when the CLI writes the status with its reason phrase (`API error (status 429 Too Many Requests): …`).

## [0.70.203] - 2026-12-31

- Security: update `ws` from 8.23.1 to 8.23.4, which fixes CVE-2026-162250, CVE-2026-162251, CVE-2026-162252 and CVE-2026-162253 (denial of service by a WebSocket peer). Aiterm uses `ws` only as a client of the local Codex app-server.
- Fixed: the old Codex relay (macOS setups that still have `codex-relay` enabled) connects again with a current Codex, which advertises its socket as a symbolic link. It answered `CODEX_RELAY_PATH_INVALID`. The real socket and both folders are still checked to belong to the current user.

## [0.70.202] - 2026-12-30

- Fixed: a wait for a Claude input that ended with a usage limit or an API error, started after the next input was sent, returns that end (`rate_limited` or `error`) instead of failing with `AGENT_WAIT_INPUT_CHANGED`. Each input now keeps its own boundary in the launch's event log, and an error of a later input is never returned for an earlier one. Inputs sent by an older version keep the old rule.
- Fixed: a message steered into a running Claude turn that ends at the usage limit is reported as `rate_limited` with `rate_limit` and `reset_at`, like a normal wait, instead of `error`.
- Fixed: a seat that was resumed but got no input is hibernated by the idle clock and by `retire-stale` like any other idle seat. It used to answer `turn_end_unconfirmed` for ever and stayed on the old version after an update.
- Fixed: the settings check before an idle hibernate no longer sends `/model` or `/statusline` to a `claude-machine` or `codex-machine` seat, where it reached the model as a user message. The check compares the settings the host recorded instead.
... (+4602 lines) [see remaining: rtk proxy git show origin/main:CHANGELOG.md | tail -n +71]