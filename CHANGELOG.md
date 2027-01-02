# Changelog

All notable changes to **aiterm-mcp** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.70.223] - 2027-01-03

- Fixed: `agent_stop` on a seat that is resuming, stopping or hibernated no longer fails with `KEY_SEND_FAILED`. A send that has not written its text yet is cancelled with `AGENT_SEND_STOPPED` (`aiterm/send_effect: "not_started"`), a first prompt of `agent_launch` included; a resume in progress still finishes.
- Fixed: `agent_stop` decides a machine seat by its host's state, not by a TUI screen, so a seat waiting for an approval (`blocked`) is stopped, and a stop while the host is starting drops the first prompt.
- Fixed: `agent_stop` on a terminal seat cancels the send this Aiterm has not issued yet, and is forwarded to the terminal also for `blocked`, resuming and starting seats.

## [0.70.222] - 2027-01-02

- Fixed: OpenCode goals no longer send an empty `session/prompt` (`prompt: []`) after `/goal` becomes `active`, eliminating the round-0 Google Interactions API HTTP 400 (`Requests ending with a model turn are not supported.`) auto-pause. Active goal runs are now tracked via `_meta["opencode/goal"]` with the command's `rpc_id`; pausing, cancelling, editing, or clearing an active goal cancels pending permissions, sends `/goal pause`, and cycles `session/close` → `session/resume` when advertised. Also fixed `trackStep` / `sendPrompt` / `wake` (`step` reset per turn/goal, `:text:<n>` suffix stripping, and advancing `stepEpoch` on zero-text tool-only steps after `openTools` drain) so `wake()` never sends `prompt: []` into an empty inbox.

## [0.70.221] - 2027-01-02

- Fixed: a terminal no longer keeps an empty shell when the connection drops in the middle of a launch. The process waits until the CLI is typed into the created terminal or the creation is rolled back, then exits.
- Added: a caller MCP server in `mcp_config` takes `approve: true` on Codex seats (`codex-cli`, `codex-machine`). Its tools then run without an approval; without it a seat with approval policy `never` and a sandbox refuses them. It is refused on other harnesses and on a read-only seat, and a terminal below 0.70.221 answers `REMOTE_AITERM_TOO_OLD`.
- Fixed: a Cursor TUI seat shows its answer when the turn has ended, instead of staying on "Composing". Aiterm set the terminal of a CLI that was still starting to raw mode and switched its output processing off with it, so redraws left old lines over the answer.
- Added: `agent_goal` works on OpenCode seats, through OpenCode's own `/goal`: inspect, create, edit, pause, resume and clear. A goal run is a turn of the seat, so stop, steering, approvals and waits work on it, also when `/goal` was typed; before, a typed goal could not be stopped. The result is `aiterm.agent-goal-result.v2` with `kind: "opencode-machine"`. A seat started before this update answers `unsupported` until it is stopped and resumed.
- Added: `agent_auth` `action: "logout"` for OpenCode, for the one provider named in `allowed_providers`. A seat that is already running sends no credential from its next request on.
- Added: `aiterm-transcript-read` answers for every harness, not only Claude Code: the completed turns of Codex, Grok, Cursor, Antigravity and OpenCode seats as `aiterm.transcript-turns.v1` (question, answer, time). Claude Code's output is the same.
- Added: `cli_version`, `cli_install`, `cli_update` and `cli_auth_status` on a terminal take `opencode-machine`, and `diagnostics` lists OpenCode.
- Fixed: the words an Antigravity, OpenCode, Cursor or Grok machine seat writes during a turn reach the host controller, as from the other seats.
- Fixed: a Cursor or Grok machine seat whose process vanished goes on in the same conversation, as the other ACP seats do.
- Fixed: an ACP seat resumes with the settings it had when its agent refused a change just before; a machine conversation is no longer opened with a terminal-screen harness that cannot resume it.
- Fixed: on Windows, reading a pane's foreground command no longer relies on psmux's `#{pane_current_command}` (which on psmux 3.3.8 could report an older unrelated process when a PID was recycled). Aiterm now reads `#{pane_pid}` and walks its own birth-checked process list from the bundled native helper.

## [0.70.220] - 2027-01-02

- Fixed: on a busy Windows computer Aiterm no longer loses its error records. Making a file of the error store private started PowerShell about ten times per record, each within 5 seconds; the bundled native helper does it now, and a failure names its code, status and signal.
- Fixed: on Windows, the start of a new seat's PowerShell no longer counts against `ready_timeout`, so a slow start is not answered as `AGENT_STARTUP_BLOCKED reason=unrecognized_screen`. Aiterm first waits, at most 30 seconds from the launch, until that shell has run the launch line; `ready_timeout: 0` does not wait.
- Fixed: on Windows, reading the seats no longer starts PowerShell. The process table and the identity reads come from the bundled native helper, so a computer where every PowerShell start takes seconds (a security product holding it) still answers `pty_list`.
- Fixed: a Windows seat that stopped a moment ago is read as stopped. psmux still lists its session for a moment and no longer answers for it; hibernating such a seat answered `AGENT_HIBERNATE_UNCONFIRMED` although it had stopped.
- Changed: what Aiterm knows of each AI CLI (names, binaries, minimum versions, what a harness cannot do) is in one table, and the ACP seats (Cursor, Grok, Antigravity, OpenCode) share one driver. Tools, results and saved seats are the same. A launch refusal now names the harness you asked for, for example `claude-machine` instead of `claude-code`, and the refusals of an unsupported option use one wording.

## [0.70.219] - 2027-01-01

- Fixed: stopping a Codex seat with `agent_stop` also ends the command its turn was running. Codex keeps such a command running after an interrupt: a `codex-machine` seat now terminates the stopped turn's background terminals, and a TUI seat gets `/stop` typed (which ends every background terminal of that seat). A terminal seat is stopped by its terminal's own `agent_stop`, with or without `pause_goals`. `pty_key` stays only a key. The input line of Codex 0.180.0 is read correctly again when the model name in the line under it has a space: `/stop` and `/goal` commands are no longer held back as if a draft were there.
- Fixed: Cursor seats keep starting after Cursor's background update relinked `cursor-agent` to the Grok Build CLI. Aiterm runs Cursor's own CLI while it is installed, instead of answering `AGENT_AUTH_REQUIRED` from the second launch on. Your Cursor files and links are not changed, and `CURSOR_AGENT_BIN` still wins.

## [0.70.218] - 2027-01-01

- Fixed: a message sent to an OpenCode seat during its turn reaches that turn, as on the other AI seats, instead of `AGENT_SEND_BUSY`. It goes in through OpenCode's own `_session/steering`; a text no step read is answered in a turn of its own, and nothing is started after a cancel. A seat started before this update keeps refusing until it is stopped and resumed.
- Fixed: a message sent while a Cursor, Grok, Antigravity or OpenCode seat waits for an approval is accepted and held for that turn, instead of `AGENT_INPUT_NOT_READY`.

## [0.70.217] - 2027-01-01

- Fixed: a Codex seat launched without an effort goes on in the same conversation after a restart, whether it was working or idle. Codex writes no effort into its record then, and Aiterm took that for an unreadable configuration and answered `AGENT_RESUME_UNAVAILABLE`. An effort name Aiterm does not know no longer refuses the resume either.
- Fixed: a Codex seat on a remote terminal with its own `CODEX_HOME` ends its turn and its reply arrives. Aiterm recorded `~/.codex` and looked for the conversation there; it now records the home the seat is started with. The same holds for `CLAUDE_CONFIG_DIR` and `GROK_HOME` given to a terminal seat. Launch a seat that is already stuck again.
- Fixed: a terminal seat no longer becomes unreachable when the answer to its launch is lost. A launch that names its session is bound right before the call is sent, and a launch answered as not started restores the earlier binding. Writes to `terminal-seats.json` go through one lock, so concurrent processes no longer drop each other's bindings, and a file that cannot be read is no longer replaced by an empty one (`TERMINAL_SEATS_UNREADABLE`).
- Fixed: `pty_close {hibernate:true}` no longer stops the server from answering other calls while it reads the computer's process list. The longest hold of one hibernate fell from about 0.4 s to about 0.1 s in a Linux measurement.
- Fixed: reading the turns of the agent seats no longer starts `ps` three times for every seat. One process table serves the whole read, and the check after the screen capture reads only the pane and harness processes.

## [0.70.216] - 2027-01-01

- Fixed: when the OS user has no free inotify instance, OpenCode sign-in, `auth list` and the model list answer instead of hanging (seats are unchanged). The model list limit is 50 s, so its error reaches a caller that gives up at 60 s.
- Fixed: reading the OpenCode model list leaves no `opencode` process behind, also when the read reaches its limit or the Aiterm process that asked is ended. A read that stops answering now names the step and shows OpenCode's error output, without keys.

## [0.70.215] - 2027-01-01

- Added: `pty_list` takes `wait_ms` (0-30000) and `cursor`. The call waits until an agent seat's row or `unreadable_sessions` changes, and answers only the changed rows with `cursor`, `full` and `gone`. A call without them answers as before.
- Fixed: after the server host loses power or its connection, the forward to a remote terminal is reconnected on the same port: the keeper ends its own stale sshd session there. Before, it moved to a new port and running seats lost BellTeam.
- Fixed: a whole-app stop (`agent_stop` with `pause_goals`) no longer stays unconfirmed because of seats that are not running. A seat that was never launched, is hibernated, or has no session left (for example after a restart) answers `already_inactive`, and its stop key answers `idle` instead of `failed`. A live seat whose goal state Aiterm cannot read stays `unsupported`.
- Fixed: `agent_stop` with `pause_goals` now reaches the goal of a terminal seat: that terminal's Aiterm pauses it by the same rules. A terminal that cannot answer still gets the stop key and stays unconfirmed (`goal_pause: "unavailable"`).
- Fixed: a Codex seat launched with the default model and effort, stopped in the middle of a turn, resumes its conversation after a restart. The effort the session really used is kept for the next resume; a different chosen effort is still refused.

## [0.70.214] - 2027-01-01

- Changed: guards that protected nothing are removed. `pty_close` and killAll no longer refuse because another caller is sending or waiting; pty approval and agent auth answers no longer take the send lock; a second input operation in the same process is no longer refused; an interrupted parent delivery is sent again (it can arrive twice: a Codex parent can get a second copy when the hook record was already claimed, through the relay, or through codex-machine input; a resend that the steer library refuses as a duplicate is recorded as unknown); `PARENT_DELIVERY_DUPLICATE` is gone; one unreadable delivery record no longer stops the others; Grok auth status over SSH is asked once. The dormant execution layer is deleted.
- Changed: `stream_read` returns the words of the running turn to BellTeam (same request `_meta` as `pty_observe`), so reading them no longer observes the seat. With `max_lines: 1` it reads at most 64 KiB first instead of up to 8 MiB.

## [0.70.213] - 2027-01-01

- Changed: `agent_wait`, the parent-delivery watch and the wait on a steered text read a seat's records when they change, not every 100 ms. The usage-limit screen is still looked at every 2 seconds.
- Fixed: a Claude machine seat whose process exited after its first turn takes the next message, instead of refusing it for good as "waiting for the startup prompt".
- Changed: a `pty_list` pass over unchanged saved seats reads no record file and lists the agents directory no more than once, also right after another seat wrote. With 330 saved seats and 12,800 files one pass went from about 50 ms to 14 ms, and right after a write from 86 ms to 31 ms.
- Fixed: closing a machine seat no longer leaves its state file behind. The host ended after the close and wrote the file again, so the state directory kept growing. The saved-session sweep removes the files already left under names without a record.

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
- Fixed: with Claude Code 2.1.354, the settings check of a `claude-code` seat no longer leaves the `/model` menu open, which blocked every later hibernate of that seat. The reworded menu footers are read, and a menu that cannot be read is closed too. `agent_configure` reads the same menu. If `/fast` shows a text the check does not know, the clock still leaves the seat running; an explicit hibernate works.

## [0.70.201] - 2026-12-30

- Fixed: a power cut no longer leaves an agent seat unusable. Seat records are flushed to disk before they replace the old one. A hibernate, resume or launch-pointer record that an earlier power cut left empty counts as absent, so `pty_send` and `agent_launch` resume the same conversation instead of answering `AGENT_LIFECYCLE_UNCONFIRMED`. In the activity record only the damaged lines are lost.
- Fixed: on Windows, `aiterm-remote-terminal retire-stale` recognises Aiterm processes whose command line is quoted, so idle seats on older code are hibernated after an update. As on POSIX, it now also ends `aiterm-mcp` servers outside every seat that started before the update and are over 15 minutes old, including those of other MCP clients; such a client may need to be restarted.
- Changed: when `aiterm-wait` fails for an unclassified reason (`kind: "other"`), `code` carries the error's own code (for example `ENOENT` or `ERR_STRING_TOO_LONG`) instead of `null`. Message text is never included.

## [0.70.200] - 2026-12-30

- Fixed: a wait started again on a very long turn no longer fails. It read everything the conversation record had gained since the input at once, and above about 512 MiB that cannot be held as one text, so a turn still running was reported as `AITERM_WAIT_FAILED`. Records are now read in 4 MiB pieces, in the Claude wait and in the completion, answer and interim reads of Codex, Cursor and Grok.
- Fixed: `pty_list` with `include: ["turn"]` no longer slows down with every hibernated seat. All of them are answered from one session listing per call instead of two listings per seat.

## [0.70.199] - 2026-12-30

- Fixed: `pty_send` to a busy machine can no longer write its text after the caller has given up. The whole send up to its first text has a 120 s limit; past it, or when the caller cancels, the send is refused with `AGENT_SEND_BUSY` (`not_started`) and nothing is written. A relaying Aiterm passes the remaining time to the terminal.
- Fixed: on macOS, a send waits at most 10 s for a process table that does not answer and then goes on (a limit dialog is refused instead). `pty_observe` and `own_work` wait at most 30 s.

## [0.70.198] - 2026-12-29

- Fixed: a machine seat line larger than one MCP message (10 MiB) no longer breaks `stream_read`. One answer stays under the limit; a single oversized line has its long strings replaced by `[aiterm: <n> bytes omitted]`, or is returned as `line_omitted` (always for a Claude `control_request`). The stream file keeps the original.
- Fixed: on a `codex-machine` seat, a line over 8 MiB no longer stops the cursor from moving.
- Fixed: an answer over 10 MiB from a remote terminal no longer ends the calling Aiterm process. Only that call fails, with `REMOTE_ANSWER_TOO_LARGE`, and it is not replayed.

## [0.70.197] - 2026-12-29

- Fixed: a tmux 3.7+ server stalled past its 100 ms format budget no longer fails session creation. A lost option name, a blank creation receipt and a blank session list row are retried or read again, and a session created without its name is closed and created again.
- Added: `pty_list` `include: ["vanished"]` lists the agent seats of every harness whose terminal is gone (without it only Claude seats), with each conversation ID checked against Aiterm's own binding. `unreadable_sessions` names the seats whose records cannot be read; one damaged seat no longer fails the whole list.
- Fixed: reading the Antigravity model list (`agent_models`, and a launch or configure that needs it) no longer leaves an empty conversation behind in `~/.gemini/antigravity-cli` (agy 1.5.19 or later). Conversations left by earlier versions stay.
- Fixed: on Windows, a `.cmd` wrapper that names its script with `%~dp0` now starts it for ACP seats and the Antigravity model list; the text was passed to Node unexpanded.
- Fixed: on Windows, a seat whose `psmux` server did not answer the session listing in time is reported as unknown (`unreadable_sessions`, "identity unknown" on input), no longer as missing. It gets no `vanished` row, and it is not retired, resumed a second time or cleaned up. Aiterm also stops running `has-session` there, which in `psmux` 3.3.8 could delete a live server's registration.

## [0.70.196] - 2026-12-29

- Changed: `agent_models` for Antigravity lists model families with each family's own reasoning efforts, read from `agy acp` (no longer the effort-including IDs of `agy models`). `agent_launch` / `agent_configure` take a family with a separate `reasoning_effort`; older effort-including IDs stay accepted.
- Fixed: an `antigravity-machine` seat configured with an effort-including model ID can be hibernated and resumed again (it became `resume_unavailable`). The configure receipt keeps the requested ID.
- Fixed: calls to a `remote` with `ssh` reuse one warm SSH/MCP session instead of opening a new channel each time, so parallel calls no longer exhaust the shared ControlMaster. A connect failure on such a target is reported with the same codes as a terminal binding.
- Fixed: cancelling a relayed tool call now cancels it on the other machine instead of leaving its SSH channel open for up to 600 s.
- Fixed: the shell and OS probe gives up after 30 s and drops a wedged ControlMaster, and a relay ssh that ignores SIGTERM is killed after 2 s.

## [0.70.195] - 2026-12-29

- Fixed: on macOS, a `/bin/ps` that does not finish (stuck in uninterruptible sleep) no longer blocks the MCP server. `pty_send`, `pty_read`, `pty_observe`, `pty_list`, `agent_launch` and resume run `ps` without blocking, give up at its deadline even when it cannot be killed, and treat that as "unknown", not "exited". The terminal identity check before each input compares tmux ids only; process start times are compared once per send, before input. A launch or resume whose start times cannot be read types nothing and can be tried again.
- Fixed: on Windows, a machine seat host (`claude-machine`, `codex-machine`, ACP) no longer crashes when its state file is being read at the moment it is replaced, which left the seat reported as `starting` (or its last state). A `claude-machine` host also no longer crashes when it writes to a claude that has already ended. A running seat gets this after its host restarts.

## [0.70.194] - 2026-12-28

- Fixed: on a `claude-machine` seat, a turn that Claude started by itself (or an earlier turn) no longer completes, fails or releases the input you are waiting for, and no longer makes the seat report `idle` while that input is queued. A send while such a turn runs is taken into it. A running seat gets this after its host restarts (close or hibernate and wake it).
- Added: `aiterm-wait` reports `failure.kind: "input_changed"` when the input it was bound to was released or replaced without a completion of its own.
- Fixed: on macOS, a `/bin/ps` that does not answer no longer refuses input to a seat whose terminal identity matches, and the check waits for it 1 s instead of 10 s.

## [0.70.193] - 2026-12-28

- Added: `mcp_config` for Codex, Grok, Cursor and Antigravity harnesses takes stdio servers (`command`, `args`, `env`) as well as http. A secret goes in `env` as `"NAME": "${NAME}"` with NAME in `env_vars`. A remote terminal needs 0.70.193 or later; a seat launched with a stdio server cannot be resumed by an older version.
- Changed: resuming a Claude or Codex seat with a different set of `mcp_config` server names no longer fails. Saved servers are kept or take the new definition; new names are not added and are listed in `caller_mcp.dropped`.
- Fixed: a resumed Claude or Codex seat keeps the `caller_mcp` record of its launch.

## [0.70.192] - 2026-12-27

- Fixed: a message sent during a turn of an `antigravity-machine` seat steers the running turn again (0.70.188 queued it), and `cursor-machine` now steers mid-turn too. A turn that had already answered and was waiting on a background task ends as its own turn, so the seat no longer stays `busy`. `grok-machine` still queues.
- Added: `auto_approve` on `cursor-machine` and `grok-machine`, kept on resume. A remote terminal needs 0.70.192 or later.
- Fixed: a remote launch with several version requirements (for example `seat_role: "resident"` with `auto_approve`) now checks the highest one.

## [0.70.191] - 2026-12-26

- Added: a seat on a bound terminal now has `AITERM_SEAT_FORWARD_PORT` (the terminal-local port of its route back) in its environment, on launch and resume. The terminal needs 0.70.191 or later; older terminals still pass it to the post-launch command only.
## [0.70.190] - 2026-12-26

- Fixed: on Windows, a read-only fork was refused (`READONLY_UNENFORCEABLE`) while a build was creating and deleting files in the folder. The helper now stamps only the entries that need it instead of rewriting the whole tree, ignores files that vanish and retries briefly on locked ones. It also now refuses a live entry it cannot verify, and puts its Deny ahead of an explicit Allow on a child.
- Fixed (Windows): launching an agent started PowerShell 7 several times just to read process start times. A bundled helper (`aiterm-process-start.exe`, x64 and arm64) now reads them directly.
- Fixed: when a launch without a prompt failed before its command was submitted, the terminal could be left behind and reported as unconfirmed. Aiterm now closes the terminal it created and reports `AGENT_LAUNCH_NOT_STARTED`. A launch that never ran no longer overwrites the fork source left by an earlier close.

## [0.70.189] - 2026-12-26

- Fixed: following a message sent to a running Claude turn no longer waits until the timeout when the answer has leading or trailing whitespace or several text blocks. Claude Code trims the text it hands to the Stop hook, so the answer in the conversation record is now matched in those forms too.

## [0.70.188] - 2026-12-25

- Fixed: an `antigravity-machine` seat that received a message during a turn could stay `busy` forever. The host no longer sends a second `session/prompt` while one is running (`--concurrent-steer` is removed); the message is queued, runs as the next turn, and the seat no longer reports `idle` between queued turns.

## [0.70.187] - 2026-12-24

- Changed: a refusal because a new or resumed terminal's identity could not be read now ends with `native_reason=<token>` saying which read failed and why (OS code, signal, exit status, parse failure or missing process only).

- Fixed: once a machine seat's host has consumed the input, a send or steer no longer probes the terminal again, so a failed probe can no longer report a delivered prompt as `input: "unknown"`.

## [0.70.186] - 2026-12-24

- Fixed: a remote call that gets no answer, or loses its SSH connection, after the request was sent now fails with `REMOTE_CALL_TIMEOUT` or `CONNECTION_LOST` (outcome unknown, nothing replayed) instead of an untyped error; a warm connect timeout also drops the stuck shared SSH connection.
- Fixed: when a fresh launch is refused by the terminal identity check before anything was typed (seen on an overloaded Mac), it is no longer recorded as `AITERM.VENDOR_LAUNCHER_FAILED`, and it answers `AGENT_LAUNCH_NOT_STARTED` once the new terminal is confirmed removed.
- Fixed: `pty_close` closes a hibernated seat whose resume had failed, instead of refusing it forever; a send lock left by a dead process is cleared first, and a refusal now ends with `close_reason=<token>`.

## [0.70.185] - 2026-12-24

- Security: resuming a seat no longer passes saved environment values to `tmux set-environment`; the CLI gets them through the `0600` launch file only, and `pty_list` `env_keys` answers a resumed seat from its saved record (SEC-306).
- Security: an SSH key passphrase is given only to a key-passphrase prompt, and such a connection offers no password or keyboard-interactive authentication (SEC-307).
- Docs: what each harness accepts without `trust_project` (SEC-308).
- Security: the Windows fork write-ban covers existing and moved-in entries below the folder, including ones with inheritance switched off; the Linux kernel 6.2 minimum for banning truncation is documented (SEC-309).
- Security: terminal session names match exactly, so `t1` never reaches `t10`; `aiterm-session-alive` rejects `.` and names over 64 characters (SEC-310).
- Security: `hono` 4.13.28 (GHSA-fchq-xxfc-3c5m, SEC-311).
- Fixed: on a busy macOS machine a seat check no longer fails on a 1 s `ps` time limit; process start times are read with one `ps`, tmux capabilities are probed once per binary, and stopping a seat no longer rereads the process table for nothing.

## [0.70.184] - 2026-12-21

- Security: on Windows, helper programs (`ssh`, `where.exe`, `taskkill`, `cmd.exe`, `psmux`, `rtk` and others) are started from system folders and absolute `PATH` entries only, never from the working directory or a relative entry.
- Security: on macOS and Linux the terminal socket folder is `0700` and `.log` / `.offset` / `.lastcmd` / `.mark` files are `0600`. A symlinked or foreign-owned folder in `/tmp` is left untouched and a private folder is used. Older state folders and `aiterm-images` in the temporary directory are used or imported only when they are your own; links and files others can write are not imported.
- Security: every value in a PowerShell single-quoted string doubles all five single-quote characters.
- Security: a remote terminal's `wait_process` / `wait_command` is never passed to the caller, its `not_started` send effect counts only with a typed pre-send refusal, its `session_id` is validated and cannot take over a local seat, and its image replies are capped at 100 MiB.
- Security: the Linux write-ban helper no longer grants through sibling symlinks; terminal output is neutralized in linear time and C1 control characters are removed.
- Security: the runtime workflow grants `contents: write` only to publishing, the runtime builders use Node 22.24.0, the registry publisher download is checked by SHA-256, the Dockerfile builds and runs as a non-root user, and CI checks the committed write-ban binaries.
- Release candidate. Command-line help and English error text, a durable state root, and additive `_meta` on failed tool results; existing programmatic error codes are unchanged.
- A stale migration lock is taken over by exactly one waiter at a time (a `<lock>.reap` doorway), the lock records a random token and is released only by its owner, concurrent startups in one process queue per lock path, and each migrating process works in its own staging directory (`<stage>.work-<pid>-<token>`) that a dead process's successor claims by rename. Several servers starting together after a killed migration can no longer remove each other's staged records. A staging left behind when the old root is gone is removed.
- A second delivery owner in a process that has already pinned its state root no longer loops forever choosing a root again.
- The saved-seat generation sweep reads the `agents` directory once, so the first `pty_list` after an update no longer stalls the server for seconds on a store with many generations.
- The packed release notes no longer name an internal runner host.
- A server whose client has no delivery owner (Claude Desktop, Grok, Antigravity and other clients) now settles its state root once at startup and keeps it, so a migration lock held for more than 30 seconds no longer stalls every tool call for 30 seconds again and again. A server that stays on the old root registers itself there (`mcp-server-<pid>-<token>.lock`, touched every 15 seconds so a temp-directory cleaner does not remove it, and written back if it was removed while the old root still exists), so a migrating peer sees it and leaves the old root in place; a second server created later in the same process registers too; a peer that is committing its move is waited for first. A server that is closing pins nothing and leaves no file. Two servers in one process no longer wait for each other inside a blocking call.
- `pty_list` resolves the state root once per call instead of once per seat per lookup.
- Taking over a stale migration lock never removes a lock that has just disappeared.
- MCP startup no longer blocks: `initialize`, `tools/list` and `ping` answer while the state root is migrated or its lock is waited for; tool calls wait for it. The migration hard-links unchanged files on the same filesystem and resumes its staging directory after a kill.
- Each seat keeps the machine stream files of its current launch and the one before; older ones are removed once a newer launch is ready. ACP `session/load` replay notifications are no longer written to the new stream.
- One incremental `pty_read` returns at most 4 MiB, and each returned text field is at most 4 MiB as serialized JSON (it is sent twice in the reply, and the official MCP SDK client closes the connection above 10 MB); the omitted-bytes header says how many bytes were left out. `wait` scans only new output and stops when the call is cancelled, without consuming output or a mark. `until_regex` matches within a rolling window of the last 1 MiB of new output; a match that spans more than 1 MiB is not found.
- `pty_list` reuses parsed seat records while their files are unchanged.
- `aiterm-runtime-errors`, `aiterm-wait` and `aiterm-remote-terminal` accept `--help` / `-h` and print English usage on stdout with exit 0 (`aiterm-wait` no longer rejects `--help` as an unknown flag; `aiterm-remote-terminal` no longer exits 64). `aiterm-setup` and `aiterm-update` print English usage. A mistyped `aiterm-runtime-errors` command now prints its usage and `{"ok":false,"code":"AITERM_RUNTIME_ERRORS_USAGE"}` instead of being reported as `AITERM_RUNTIME_ERROR_STORE_OPERATION_FAILED`.
- The usage, help and error text of `aiterm-setup`, `aiterm-update`, `aiterm-wait` and `aiterm-runtime-errors`, the `agent_wait.include_answer` schema description, and the `AGENT_AUTH_INPUT_INVALID` messages are now English.
- A malformed compacted `remote` or `terminal` tool argument is reported as one line (`REMOTE_INVALID: remote.host: ...`) instead of a raw ZodError JSON array.
- `README.ja.md` is now included in the npm package.
- The default state root is now durable: `<home>/.aiterm/state/aiterm-mcp-<uid>` (after `AITERM_STATE_BASE`, a Windows `TMPDIR` and an existing `XDG_RUNTIME_DIR`; `os.tmpdir()` stays the last resort). In that default case an existing `os.tmpdir()/aiterm-mcp-<uid>` stays in use until a process finds it quiescent (no tmux/psmux sessions, live PID locks, forward keeper or launch, parent-delivery owner or idle-clock sleeper), then moves the whole tree (under one migration lock), records it as `.migrated-from/<hash of that old root>` and removes it. The record is kept per old root, so clients with different `TMPDIR`s never hide each other's seats; a later old root is merged without overwriting, and is kept when a name already exists. A parent-delivery owner chooses its root and registers itself under the same lock. An unreadable file is skipped with one stderr line and the old tree is then kept; a fatal I/O error such as `ENOSPC` keeps the old root and retries at a later quiescent startup. A non-empty unmarked new root left by a pre-release 0.70.184 build is renamed aside to `aiterm-mcp-<uid>.pre-migrate-<ms>`.
- Rollback: after the state has moved, run 0.70.183 with `AITERM_STATE_BASE=$HOME/.aiterm/state` set for the MCP server and everything that starts it. Without it, 0.70.183 looks in `os.tmpdir()` (when `XDG_RUNTIME_DIR` is unset) and does not see the seats.
- Every failed `pty_send` result carries `_meta["aiterm/error_code"]` (`aiterm.error-code.v1`, never null, fallback `PTY_SEND_FAILED`) and `_meta["aiterm/send_effect"]` (`aiterm.send-effect.v1`: `effect` is `not_started` or `possible`, plus `session_id`). The effect defaults to `possible`; only confirmed unsent refusals are `not_started`. Failed results of every tool carry `aiterm/error_code` when they have a code.
- A hibernated seat whose `.agent.json` was removed by OS temp cleaning is no longer stuck on `AGENT_RESUME_UNCONFIRMED`: observe reports no seat, send answers `AGENT_SESSION_REQUIRED`, `pty_close` clears it, and it is retired after three days. Any record that is not clearly hibernated on this socket stays protected.
- Steer dependency aligned to `^0.6.1`; stale process-count comments for the `mcp-lazy` relay removed.
- `aiterm-session-alive` returns exit 2 (not 1) on an unknown flag or a missing or leading-dash session name, and supports `--help`.
- Every bin CLI supports `--help` and rejects unknown flags.
- CLI output, MCP tool descriptions and user-facing errors are English; existing error codes are unchanged. BellTeam matches some refusals by substring, so these keep their 0.70.183 Japanese wording until BellTeam reads the `_meta` fields above: `AGENT_SESSION_REQUIRED` ("文字列は送信していません。"), the image size limit ("画像ファイルが上限サイズを超えています"), `AGENT_INPUT_NOT_READY` / `AGENT_INPUT_TARGET_UNAVAILABLE`, `CLAUDE_SELECT_MENU_OPEN`, `AGENT_TUI_BACKGROUNDED` / `AGENT_TTY_COOKED`, `AgentResumeError` ("本文は送信していません。再送せず席の状態を確認してください。"), "再送しないでください" (only on a send or steer whose outcome is unknown), `AGENT_SEND_BUSY`, the child-result preface and the terminal-launch `action` sentences.

## [0.70.183] - 2026-12-20

- Add Live-PTY interactive authentication to `agent_auth` (`src/core.ts`, `src/agent-auth.ts`, `src/index.ts`): additive `terminal: { screen, cols, rows, seq, alive, redacted }` viewport (soft-wrap joined via `capture-pane -J`, 16 KiB cap, right-margin trimmed, preserving `400x50` / `120x60` / `120x40` geometry) and new `action: "input"` (`text`+`submit` or named `key`, no prompt-regex gate; in-memory echoed-input & static secret redaction; control-byte & length validation; paste-buffer cleanup in `finally`; remote version floor `0.70.183`), plus 15-minute idle / 60-minute cap auth PTY TTL sweep and `relogin_safety` indicator on `start` / sessionless `status` (#190, #191).
- Make Codex `relogin` non-destructive for file-backed `auth.json` via a staged `0700` `CODEX_HOME` inside the real Codex home with atomic `0600`+`fsync`+`rename` swap on verified `authenticated` (discarding the stage untouched on cancel/failure) (#190).
- Use official `agy logout` directly in `agent_auth(logout)` for Antigravity (`agy 1.6.1+`), falling back to the TUI `/logout` PTY flow only on older `agy` without the subcommand (#190).
- Upgrade remote `codex-cli` `cli_auth_status` (`src/remote-terminal.ts`) to probe real token usability via `aiterm-mcp --codex-auth-status` on terminals `>= 0.70.183` so expired refresh tokens report `logged_in: false` (#190).

## [0.70.182] - 2026-12-19

- Restore the Claude setup-token code field when Claude Code 2.1.353 renders an empty `>` prompt on its own line.

## [0.70.181] - 2026-12-19

- Steer a resumed Claude seat's self-continued turn instead of refusing it (`src/core.ts` `dispatchAgentTurnInLock` startup gate): when a restarted Claude seat continues its interrupted turn by itself there is no completion event and no operation marker yet, so the send went through the startup ready gate, whose steer check required that marker and refused after 30 s with `AGENT_INPUT_NOT_READY state=busy reason=turn_running`. A Claude pane observed busy now selects steer; a fresh seat still waits for its composer (ADR 0147, #186).

## [0.70.180] - 2026-12-17

- Add opt-in `include_answer` to `agent_wait` (`src/index.ts`): when `include_answer: true` and `outcome === "done"`, attach the completed turn's answer via `core.readAgentTranscriptResult` (`answer`, `answer_empty`); if transcript reading fails, preserve the `done` receipt with `answer: null` and `answer_error`; omit `answer` for non-done outcomes (#182).
- Compact repeated `remote` and `terminal` wire schemas in `tools/list` (`src/index.ts`, `src/agent-stop.ts`): keep full canonical `remoteInputSchema` and `terminalArgumentSchema` on `agent_launch`, advertise compact object references on the other remote-aware and legacy launch tools (`153,504 -> 116,932` bytes, `-36.6 KB`), and enforce identical server-side `remoteInputSchema.parse` / `terminalArgumentSchema.parse` validation (#182).

## [0.70.179] - 2026-12-17

- Read conversation identity (`acp-machine-state.json` `session_id`, matching `meta.vendor_session_id` when set) and terminal identity (`acp-stream.jsonl` + whole `latestAcpCompletion(meta)`) for ACP machine seats (`antigravity-machine`, `cursor-machine`, `grok-machine`) in `managedSeatConversation` and `managedSeatTerminal` (`src/core.ts`), so idle ACP seats report `turn: { state: "idle" }` in `aiterm.seat-turns.v1` instead of `turn: null` (#180).

## [0.70.178] - 2026-12-17

- Drain already-received in-flight JSON-RPC requests in `aiterm-mcp` `main()` (`src/index.ts`) before calling `server.close()` on `stdin` `end`/`close` (with immediate close when idle or on `stdout` `close`/`error`, and a 15 s `.unref()` grace timer for abandoned long waits), so piped batch callers such as `dotagents` `aitermNative` (`initialize` + `diagnostics` + immediate EOF) receive all responses instead of dropping `id: 2` (#178).

## [0.70.177] - 2026-12-16

- Confirm composite Antigravity catalog model IDs (`<family>-<effort>`, e.g. `gemini-4-neon-high`) against `agy acp`'s family-only `configOptions.model` + `thought_level` readback in `configureAntigravityMachineSeat` (`src/core.ts`), preserving the requested composite ID in `meta.model` and receipt `model` while recording observed family + effort in `acp_readback` (#176).

## [0.70.176] - 2026-12-16

- Isolate `aiterm-remote probe` (`pinnedCommandHost`) from the shared SSH `ControlMaster` mux (`ControlMaster=no`, `ControlPath=none`), evict wedged `ControlMaster` sockets (`ssh -O exit`) on muxed SSH connect/exec timeout, shut down `aiterm-mcp` cleanly on `stdin` `end`/`close` (with a 2 s unref'd fallback exit so lingering handles cannot leak processes or hold macOS `sshd` channels), and end `child.stdin` before `child.kill()` in `SshStdioTransport.close()` (#174).

## [0.70.175] - 2026-12-16

- Preserve the remote terminal's `_meta` (including `aiterm/launch_error`) in `launchRemoteAgent` (`src/index.ts`) when a remote `agent_launch` is refused before starting a seat (such as `antigravity-machine` `AGENT_AUTH_REQUIRED`), so callers receive both `aiterm/launch_error` and `aiterm/error_code` (#172).

## [0.70.174] - 2026-12-16

- Loosen `antigravity-machine` quota-banner classification (`matchAntigravityQuota` in `src/harnesses/acp-seat.ts`) to match short single-line `⚠` limit/quota-reached banners by shape (covering `agy 1.5.32`'s `5-hour third-party usage limit reached` rolling-window banner and future wording tweaks while excluding Gemini's own allowance and quoted/multi-line replies) (#170).
- Support standalone `--version`/`-v` and `--help`/`-h` CLI flags in `src/index.ts` `main()` to print and exit 0 immediately before reading stdin or starting the MCP stdio transport (#168).
- Default local `npm test` to diff-scoped `testgate` (`scripts/test.mjs`) and add isolated `push: main` `prune-absorbed-branches` CI job (#169).

## [0.70.173] - 2026-12-13

- Add per-user verified binary-identity cache (`executable` + `size` + `mtimeMs`) for Windows PowerShell 7 resolution (`src/windows-powershell.ts`) so remote SSH calls no longer spawn `where.exe` + a full CLR `pwsh.exe` probe on every invocation, and classify `ETIMEDOUT`/resource/signal probe failures as distinct transient errors instead of missing PowerShell 7 (#166).
- Fix Windows full-suite CI fixture startup contention and early-refusal timing assertions (#165).

## [0.70.172] - 2026-12-13

- Raise image attachment limits from 4/5/25 MiB to 100 MiB (OOM safety ceiling) across ACP (`acp-seat.ts`), Claude machine (`core.ts`), and remote image transfer (`remote-image.ts`, keeping 5 MiB chunks for MCP SDK 1.32) with file-sized buffer allocation, raise `CLAUDE_MACHINE_USER_LINE_MAX_BYTES`, and widen `stream_read` window when a single line exceeds 8 MiB (#161).

## [0.70.171] - 2026-12-12

- `pty_list` now retires dormant saved seats (no tmux session; hibernated or vanished) that nobody will address again, the way `pty_close` does. A seat qualifies when it has been idle for at least 3 days and either a newer non-fork seat with the same cwd, harness and parent exists, or it has been idle for at least 30 days. The fork source is still kept for 30 days (ADR 0140). The check runs at most once every 5 minutes and retires at most 50 seats per run. Superseded launch names used to pile up without limit (2182 names and 77k files in one Body), so each `pty_list` took about 2 s, and callers' seat-turn reads timed out. A retired seat's next send returns `AGENT_SESSION_REQUIRED` (`not_sent`), and the caller launches a new seat.

## [0.70.170] - 2026-12-12

- On macOS and Linux, remote runtime updates now switch a single link to a complete installation. Launches can continue during the switch, and running processes keep access to their version. The next update repairs an interrupted activation record. A cleanup failure no longer makes a completed update appear to have failed.
- Native-identity refusals now report `input: "unknown"` whenever input was possible, on every path: after the paste before Enter, at the Enter key, after a machine seat's host consumed the prompt, in nested frames and standalone keys. Before this, those cases could report `not_sent` (duplicate-input risk). A pane liveness read that fails or returns an unrecognised reply at input admission is typed `identity_unknown` (`not_sent` before input, `unknown` after) instead of a plain error.

## [0.70.169] - 2026-12-12

- Native-identity refusals on input paths (`pty_send`, `agent_send`, resume dispatch, keys) are now a typed `AgentResumeError` (`_meta["aiterm/resume_error"]`, code `AGENT_RESUME_UNCONFIRMED`) instead of untyped text, with `input: "not_sent"` when the refusal comes before the first input effect of the send (safe to redeliver) or `"unknown"` after it (never replay), and the new optional `reason`: `identity_unknown` (tmux listing, `display-message` or process identity unreadable, or the identity record unreadable) or `native_replaced` (proven: gone from a complete listing, tmux reports the session/server gone, or server/pane identity differs). An unreadable listing on a busy tmux server is no longer reported as a replaced terminal (BugHub 7681ba25 / b740c850). The Japanese message text is kept.

## [0.70.168] - 2026-12-11

- A `claude-machine` resume that Claude still refuses with its "couldn't read your organization's settings or policy" error (Code Mode needs a policy verdict Claude reads within 5 s of start) no longer fails at a fixed window: `agent_launch` returns a non-error result with `startup: {status: "pending", reason: "policy_refusal_retrying"}` and `initial_prompt: {status: "not_sent", reason: "resume_pending"}`; the seat stays open, input is refused with `AGENT_RESUME_PENDING` (`_meta["aiterm/resume_pending"]`), and Aiterm finishes the resume itself when Claude comes up (checked every 5 s and on the next launch/send/dispatch). Any other exit still fails as before. `RESUME_POLICY_RETRY_WINDOW_MS` is removed; callers keep the seat instead of closing it or launching fresh.

## [0.70.167] - 2026-12-11

- Resuming a `claude-machine` seat now waits up to 600 s (was 180 s) for readiness while the host is still restarting Claude on the transient organization-policy refusal: a resume on 2026-12-11 failed at 180 s with the host still retrying, and the conversation was lost. Semantics are unchanged (a caller `ready_timeout` still wins; past the window the resume fails and the seat is closed). BellTeam's resume call timeout moves to 660 s in the same pair.

## [0.70.166] - 2026-12-11

- Unpinned `remote.ssh_options` now also checks the values of `ProxyJump`, `User`, `HostName` and `HostKeyAlias` (`isAllowedSshOption` in `src/remote-contract.ts`): each must be a plain host, `[user@]host[:port]` hop (comma-separated, optional `ssh://`) or user name with no shell metacharacters or leading `-`. OpenSSH turns `ProxyJump` into a shell `ProxyCommand`, and ssh_config `Match exec` can expand `%h`/`%r`, so this no longer relies on the local OpenSSH version to reject such values. Rejected values fail with the same schema error and `REMOTE_SSH_OPTION_FORBIDDEN`.

## [0.70.165] - 2026-12-10

- Resuming a `claude-machine` seat now waits up to 180 s from the start for readiness while the host is restarting Claude on its transient "couldn't read your organization's settings or policy" refusal (it clears about 1m45s after a Body start). A caller `ready_timeout` still wins; other harnesses and other startup failures keep 30 s; past 180 s the resume fails as before and the seat is closed.

## [0.70.164] - 2026-12-10

- `claude-machine` resume no longer gives up after 2 restarts on Claude's transient "couldn't read your organization's settings or policy" refusal: the host restarts claude with a doubling wait (1 s … 30 s cap) until it starts or Aiterm's resume readiness wait closes the seat; SIGTERM during the wait ends the host with no further spawn.

## [0.70.163] - 2026-12-10

- When `aiterm-wait` cannot answer (an exception, not an outcome), its `AITERM_WAIT_FAILED` envelope now says why in closed words (#148): `failure: {kind, probe, code, signal}`, all four keys always present (null when unused). `kind` is `process_probe` / `tmux` / `metadata` / `stale_generation` / `input_invalid` / `other`; `code` is the process probe's system code (`ETIMEDOUT` … `EPERM`, else `UNKNOWN`) or the tmux reason (`timeout` / `output_limit`). No message text, path or argv. Exit code, existing fields, the Grok `AGENT_RATE_LIMITED` envelope and `agent_wait` outcomes are unchanged.

## [0.70.162] - 2026-12-10

- The POSIX process-table read (`/bin/ps`, `readRuntimeProcesses` / `readRuntimeProcessesShared`) has no time limit any more (#146): on a CPU-starved host (macbook at load ~466 on 10 cores) the 10 s limit killed a slow but healthy `ps` and refused close, resume and send with `OSのprocess一覧を取得できません {probe:table, code:ETIMEDOUT}`. A slow table now makes the call slower instead of refusing it; real `ps` failures still refuse. Windows is unchanged.
- A failed `agent_launch` from the vendor launcher now answers its cause in closed words (#147): `_meta["aiterm/launch_error"]` with `phase: "vendor_launcher"`, `launch_stage` (`metadata_prepare` / `launch_argv` / `pane_send`), `error_name`, `cause_code`, and `probe` / `probe_code` or `leading_code` when known. No prompt, argv, path or secret.

## [0.70.161] - 2026-12-10

- `AGENT_RESUME_FAILED` / `AGENT_RESUME_UNCONFIRMED` now carry the cause in the typed `aiterm/resume_error` answer (#145): `phase`, `readiness` and a nullable `vendor_reason`. For a `claude-machine` seat it is read at failure time, before `pty_close` deletes the launch's files: the stream's last `result` (`subtype`, `num_turns`, `terminal_reason`, `errors[]` up to 2000 chars), the host state and `exited`, and `startup_error_results` (how many startup refusals the host's retry used). The same value goes into `.resume-failure.json`; other harnesses record `null`.

## [0.70.160] - 2026-12-10

- Retry a `claude-machine` resume that exits at startup on Claude Code's transient organization settings/policy read refusal (#144): `claude-machine-host` starts the same `--resume` argv again (at most 2 more times, 1 s / 2 s backoff) while the seat stays `starting`, only when the child returned `error_during_execution` with `num_turns: 0` before any input was forwarded; every other startup exit is still reported `exited` at once.

## [0.70.159] - 2026-12-09

- Fix Windows `codex-machine` `CreateProcessW` 32,767-char argv overflow (#143): pass `developer_instructions` via 0600 `--developer-instructions-file` and `codex app-server` JSON-RPC `developerInstructions`, clean up `.codex-machine-state.json.developer-instructions` on teardown, fast-fail Windows pre-host exit, and preserve startup failure detail in `AGENT_MACHINE_UNAVAILABLE`.

## [0.70.158] - 2026-12-09

- Add `cursor-machine` ACP `quota_exhaustion` detection and `grok-machine` `~/.grok/config.toml` MCP forwarding (#140): `observeAcpDone` (`src/harnesses/acp-seat.ts`) now detects bound Cursor ACP usage-limit JSON-RPC errors (`You've hit your usage limit` / `Other Models usage limit reached`) and emits `outcome: "rate_limited"` with `quota_exhaustion: { source: "cursor_acp", ... }` (symmetric with `cursor_transcript`); `grok-machine` (`src/harnesses/grok-machine.ts`, `src/acp-machine-host.ts`) now forwards enabled `[mcp_servers.*]` stdio (`aiterm`) and HTTP/SSE entries from `~/.grok/config.toml` into `session/new` and `session/load` with caller override precedence and `${VAR}` header expansion from the seat's environment.

## [0.70.157] - 2026-12-09

- Split Antigravity caller rule files exceeding 24,000 UTF-8 bytes across `aiterm.md`, `aiterm-2.md`, ... (#139): adds `splitAntigravityCallerRules` in `src/harnesses/antigravity.ts` so remote/caller prompts (each with `trigger: always_on` frontmatter <= 24,000 bytes, split at section/heading/line/UTF-8 codepoint boundaries) are never silently truncated by Antigravity, and cleans up stale `aiterm-N.md` files on rewrite.

## [0.70.156] - 2026-12-08

- Pass `-u` on all POSIX `tmux` invocations and surface ACP open/config refusal details (#136, BugHub `829de1dc` & `b5159a79`): adds `-u` to `runTmux`, `tmuxReadAsync`, and `macGuiServerWanted` in `src/tmux-runtime.ts` (leaving Windows `psmux` untouched) so tmux 3.8 preserves `\t` delimiters in `display-message` / `list-panes` even under `LC_ALL=C` or a non-UTF-8 server; updates `assertAcpMachineCameUp` (`src/core.ts`) to include the ACP `session_open_failed` error code/message in `AGENT_MACHINE_UNAVAILABLE` details and `configureAntigravityMachineSeat` to include the ACP refusal detail in `ANTIGRAVITY_ACP_CONFIG_REFUSED`.

## [0.70.155] - 2026-12-07

- Enable Windows `psmux` `agent_auth` `respond` / `relogin`, migrate Antigravity fresh login to official `agy acp --login`, and add remote `agent_auth` minimum-version gates (#135): verifies Windows `psmux` pane-process ownership via `readRuntimeProcesses` + `processSubtree`, switches authorization-code paste to `loadPtyBufferChunk` + `pasteBufferBaseArgs`, uses `resolveWinPaneShell("bash")` for Antigravity post-logout respawn, lifts the 3 `isWin` refusal guards in `src/core.ts`, parses `agy acp --login`'s authorization-code prompt in `antigravityAuthPane`, and enforces remote version floors (`0.70.153` for `logout`, `0.70.155` for `respond` / Antigravity `relogin`, returning `REMOTE_AITERM_TOO_OLD` on older terminals).

## [0.70.154] - 2026-12-07

- Add single-seat MCP tool `agent_wait` (#134, BellTeam audit F9): waits for a single seat's turn completion over the existing stdio MCP connection (for TUI and machine seats alike, local and remote) using the same `observeAgentDone` engine, binding/cursor inputs (`session_id`, `cursor`, `operation_id`, `input_ref`, `expected_launch_id`, `input_id`, bounded `wait_ms` `0..600000` default `30000`), and normalized `aiterm.agent-wait-result.v1` receipt (`outcome`: `done` / `running` / `timeout` / `closed` / `rate_limited` / `error` / `not_taken`) as `aiterm-wait-cli`. Routes remote `agent_wait` onto a dedicated `"wait"` warm SSH lane in `remote.warmLane` (gated on remote `0.70.154` -> `REMOTE_AITERM_TOO_OLD` on older terminals) so long waits never block `pty_send` (`main`) or `pty_list` (`list`).

## [0.70.153] - 2026-12-06

- Add `action: "logout"` to `agent_auth` (#133): invokes each official CLI's own sign-out (`codex logout`, `grok logout`, `cursor-agent logout`, `claude auth logout` with `configuration_root`, and an ephemeral PTY `/logout` with session-only `--settings trustedWorkspaces` for Antigravity), confirms unauthenticated status via the official CLI status command, and returns `aiterm.agent-auth-result.v1` with `status: "blocked"` and `session_id: null` when signed out (or `status: "failed"` if sign-out fails or remains authenticated). Rejects `session_id` (`AGENT_AUTH_LOGOUT_REJECTED`), non-Claude `configuration_root` (`AGENT_CONFIGURATION_ROOT_REJECTED`), and Claude `login: "oauth_token"`/`token_file` (`AGENT_AUTH_LOGIN_REJECTED`).

## [0.70.152] - 2026-12-05

- A failed vendor launch now names its stage in the recorded kind (BugHub factory::mac-kite::aiterm-mcp::92d5a562..., ADR 0102 addendum). `AITERM.VENDOR_LAUNCHER_FAILED` kept rising on the Mac (count 280, last 2026-11-29 at 0.70.124), and the stage line added in 0.70.142 (`aiterm: vendor_launcher_failed ... stage=...`) went only to stderr, which nothing keeps, so the trigger stayed unknown. Now a failure while preparing the seat's metadata (`metadata_prepare`) records `AITERM.VENDOR_LAUNCHER_PREPARE_FAILED` ("Optional vendor launcher preparation failed"), a failure while building the launch command (`launch_argv`) records `AITERM.VENDOR_LAUNCHER_ARGV_FAILED` ("Optional vendor launch command could not be built"), and only a launch command that could not be typed into the pane (`pane_send`) keeps `AITERM.VENDOR_LAUNCHER_FAILED`, so its fingerprint and BugHub case stay the same. All `warn`, component `vendor-launcher`; record fields, the body sent to BugHub, the stderr line, launch behaviour and the returned error are unchanged.

## [0.70.151] - 2026-12-04

- A slow process table no longer makes `pty_send` fail. On macbook (2026-12-04, load average in the hundreds) `/bin/ps -axww` ran past its 10 s bound and 109 sends to seats such as bot-2f6bcecc returned `OSのprocess一覧を取得できません {"probe":"table","code":"ETIMEDOUT",…}` unsent (BugHub b740c850). The input admission check (`assertAgentSendHarness`) and the startup/resume readiness check (`prepareAgentInput`) now read an unreadable table as unknown (`native_pane_process_unresolved`, harness not proven exited) and the send goes on; only a proven exit refuses, as before. The settle of an old `stopping` record at the send entry (`settleInterruptedStop` / `closeOrphanedStopPane`) still needs the table to prove the pane before it closes anything; when it cannot read it, the send now returns `AGENT_SEND_BUSY: agent session '<name>' は…文字列は送信していません。少し後で再度 pty_send してください。` (the unsent form BellTeam already retries), and the next send that reads the table settles and goes through. `pty_observe`, hibernate and close keep their behaviour; the 10 s `ps` bound is unchanged.

## [0.70.150] - 2026-12-04

- A seat no longer stays unreachable after an idle stop that killed the agent but ended before it closed the native session. Volume and Viper on macbook stayed in `stopping` from 2026-12-03 23:41 JST with only the pane's root `bash` left (`Killed: 9`), so `pty_list` read no turn, every send, close and hibernate refused with `AGENT_RESUME_UNCONFIRMED`, and nothing moved them. Now, when the `stopping` record is older than two minutes, the native is the recorded one and its pane is the recorded root process with no children left, the next send, close or hibernate closes that native (the stop's remaining effect, under the same identity checks) and records `hibernated`; a send then resumes the same conversation. A recent record, or a pane that still runs anything, is left alone.

## [0.70.149] - 2026-12-03

- Enable real mid-turn live steering on `antigravity-machine` (`agy acp`) via `acp-machine-host --concurrent-steer`: when a `user` steer arrives during an active turn (and no permission request is pending), `acp-machine-host` immediately sends the concurrent `session/prompt` to `agy acp` (triggering `agy`'s native lease-supersede steer), tracks superseded prompt IDs (`steered: true`, `superseded_prompt_ids`), suppresses the superseded prompt's premature completion, and resolves steered waiters as `placement: "same_turn"` (falling back to `placement: "next_turn"` when the previous turn had already completed before the steer arrived).

## [0.70.148] - 2026-12-03

- Restrict unpinned `remote.ssh_options` to an explicit allowlist of non-executing OpenSSH option keys (`isAllowedSshOption` in `src/remote-contract.ts`, also enforced in `sshInvocation` with `REMOTE_SSH_OPTION_FORBIDDEN`) and pass `-o PermitLocalCommand=no` and `-o ProxyCommand=none` (preserving `ProxyJump` under OpenSSH first-match-wins) to prevent local command execution via SSH argument injection (`ProxyCommand`, `LocalCommand`, `PermitLocalCommand`, `KnownHostsCommand`, `Include`, `PKCS11Provider`, `SecurityKeyProvider`, etc.).

## [0.70.147] - 2026-12-03

- Clear queued prompts in `acp-machine-host` on `cancel` (and on `onChildExit`) while emitting durable `prompt_completed` records (`rpc_id: null`, `stop_reason: "cancelled"` or `transport_error: true`, `prompt_id: entry.uuid`) so stopped queued prompts never drain into the child and steer waiters terminate cleanly; correlate ACP machine steers (`antigravity-machine`, `cursor-machine`, `grok-machine`) by `prompt_id` in `observeSteerDone` (`placement: "next_turn"`) and allow `pty_read(agent_transcript:true, input_ref)` on ACP machine seats (#126).

## [0.70.146] - 2026-12-03

- Detect the official Antigravity ACP Individual (account) quota banner (`⚠ Individual quota reached. Please upgrade your subscription to increase your limits.` with optional `Resets in <duration>.`) in `observeAcpDone` the same way as the third-party banner, returning `outcome: "rate_limited"`, `rate_limit`, computed `reset_at`, `quota_exhaustion: { source: "antigravity_acp", group: "individual", reason: "individual_quota_reached" }`, and the terminal failure boundary, so the limit line is no longer delivered as a normal reply.

## [0.70.145] - 2026-12-02

- Restrict Antigravity background task opens in `applyAntigravityStepLine` to `GENERIC` `RUNNING` steps with anchored `Tool is running as a background task with task id: <uuid>/task-<n>` lines (preventing phantom task opens from `DONE` tool outputs quoting docs/transcripts), and expire finite one-shot `Timer:` tasks past `duration + 15s` in `liveTasks` when silently cancelled early by `TimerCondition` (#124).

## [0.70.144] - 2026-12-02

- Close cancelled Antigravity background tasks in `applyAntigravityStepLine` on `Task "<ID>" cancelled.` / `canceled.` and `Task id "<ID>" was canceled` / `was cancelled`, so seats that kill background commands via `manage_task` no longer stay marked as working (#123).

## [0.70.143] - 2026-12-02

- Close Antigravity one-shot `Timer:` background tasks in `applyAntigravityStepLine` when their `[Message] timestamp=... sender=<ID>` delivery arrives, and clear open Antigravity background tasks on server-restart stop notices, so idle Antigravity seats are no longer stuck reporting `background_work_or_unknown` (#122).

## [0.70.142] - 2026-12-01

- Emit a single sanitized stderr diagnostic line (`aiterm: vendor_launcher_failed kind=... stage=... error=... code=...`, without prompt, argv, paths, or secrets) when `AITERM.VENDOR_LAUNCHER_FAILED` is recorded during `openAgent`, so future occurrences can identify the failing stage (`metadata_prepare`, `launch_argv`, or `pane_send`) and error code.

## [0.70.141] - 2026-12-01

- Bound `acpMachineTranscriptText` (`pty_read(agent_transcript:true)` on ACP machine seats) to the target `prompt_completed` turn slice via backwards chunk scanning instead of rejecting whole `.acp-stream.jsonl` files larger than `ACP_TRANSCRIPT_MAX_BYTES` (32 MiB), so resumed ACP seats with large `session/load` replay prefixes still return bound prompt answers while keeping the 32 MiB per-prompt bound.

## [0.70.140] - 2026-12-01

- Security: pin `cross-spawn` to `^7.1.2` (addressing CVE-2026-137199 / BugHub `CaseGroup::9e965304661c05b5044a3af335d436bb`) and update `@modelcontextprotocol/sdk` (`^1.32.2`), `zod` (`^4.6.6`), `ws` (`8.23.1`), and transitive production dependencies so `npm audit --omit=dev` reports 0 vulnerabilities.

## [0.70.139] - 2026-11-30

- Detect official Antigravity ACP (`antigravity-machine`, `agy acp`) third-party model quota exhaustion (`⚠ Third-party quota reached. Please switch to Gemini models or upgrade your subscription to increase your limits.` with optional `Resets in <duration>.`) in `observeAcpDone`, returning `outcome: "rate_limited"`, sanitized `rate_limit`, computed `reset_at`, `quota_exhaustion: { source: "antigravity_acp", group: "third_party", reason: "third_party_quota_reached" }`, and the terminal failure boundary while excluding quoted replies, tool turns, generic 429/ACP errors, and Gemini allowance.

## [0.70.138] - 2026-11-30

- Exclude Windows OS console/ConPTY host plumbing (`conhost.exe`, `OpenConsole.exe`) from `core.ownExecProcesses` both under resident tool hosts (`codex-code-mode-host`, `codex-command-runner`) and inside exec-shell subtrees so idle Windows seats do not falsely report `conhost 0x4` as active `own_work` while preserving real child work.

## [0.70.137] - 2026-11-30

- Support independent Turbo (`auto_approve: true`) and Supervised (`auto_approve: false`) approval selection during Claude Plan mode via host-handled `control_request` `set_auto_approve { enabled: boolean }` on `claude-machine`, projecting `state.effective.auto_approve` during `plan` while preserving native Plan restrictions, interactive `ExitPlanMode` owner approval, `AskUserQuestion` handling, and existing unattended defaults.

## [0.70.136] - 2026-11-30

- Complete 5-harness machine seat symmetry (`claude-machine`, `codex-machine`, `cursor-machine`, `grok-machine`, `antigravity-machine`): native ACP `agent_configure` for `cursor-machine` and `grok-machine`, machine-seat `fast` switching without TUI `/fast` fallback, 2-axis mode & auto-approve controls (`set_auto_approve` on ACP with `WRITE_SCOPE_READ_ONLY` enforcement, `approvalPolicy` in Codex `set_overrides`, and interactive Claude `set_permission_mode { mode: "plan" }` holding `ExitPlanMode` in `state.pending` for owner approval), and live `state.effective` projection in `stream_read`.

## [0.70.135] - 2026-11-30

- Preserve `seat_role: "resident"` in `loadAgentMetadata` across post-launch metadata rewrites (such as Antigravity ACP `vendor_session_id` binding and resume) and ensure `antigravity-machine` launches register/refresh `antigravity-hook.js` via `mergeAntigravityHooks()`.

## [0.70.134] - 2026-11-30

- Add optional `seat_role` (`"delegated" | "resident"`, default `"delegated"`) to `agent_launch` so host-managed top-level resident seats (`host-root`, depth 1) keep technical lineage and real nested delegation while letting the caller's `append_system_prompt` own reporting and handoff rules across all supported harnesses (including official Antigravity ACP).

## [0.70.133] - 2026-11-30

- Pass large Windows Codex `developer_instructions` (> 8,192 characters) via a per-seat `0600` `-p` profile file layered over `config.toml` (cleaned up on seat close) to avoid Windows `CreateProcessW`'s 32,767-character command-line limit while keeping `codex-machine` inline.

## [0.70.132] - 2026-11-30

- Add optional `quota_exhaustion` evidence to `aiterm-wait` for dispatch-bound Claude and Codex quota errors, supported Cursor CLI usage-limit messages, and Grok ACP's explicit free-allowance exhaustion. Existing wait outcomes and exit codes are preserved.

## [0.70.131] - 2026-11-30

- Require Aiterm 0.70.130 at existing Antigravity remote launch and terminal CLI version checks.

## [0.70.130] - 2026-11-30

- Read the Antigravity catalog default through ACP without running the CLI in print mode.

## [0.70.129] - 2026-11-29

- Expose a bound Antigravity workspace-trust choice before the separate relogin sign-out confirmation.
- Resume a retained Antigravity machine conversation after native terminal loss on strict launch or ordinary send.

- Use native ACP for Antigravity machine model and reasoning configuration, with launch-bound tracked receipts and vendor readback.

## [0.70.128] - 2026-11-29

- Add Antigravity relogin to `agent_auth` on macOS and Linux. The authentication UI confirms the official CLI logout before starting sign-in.
- Add explicit `agent_launch.auto_approve` for writable Antigravity machine seats. The launch receipt reports the selected policy.
- Allow Antigravity machine resume to replace the caller MCP configuration while preserving the saved conversation.

## [0.70.127] - 2026-11-29

- Codex machine questions and approvals now pass public MCP stream validation by publishing the request method as `state.pending[].subtype` with `tool_name: null`. Native stream lines, request IDs, offsets, and the existing Claude and ACP response shapes are preserved.

## [0.70.126] - 2026-11-29

- Add Cursor, Grok, and Antigravity machine seats over ACP v1 with structured image input, launch-bound events and answers, and same-thread resume. Forwarded ACP machine launches require Aiterm 0.70.126 on the receiving terminal.
- Cursor supports subscription login and read-only Ask mode. Grok supports cached subscription authentication and HTTP caller MCP with credentials by reference, and refuses explicit write scopes before launch. Antigravity supports personal OAuth, sandboxed Plan mode, and paginated session identity verification before resume.
- Keep raw authentication and internal session-open, load, and list replies out of retained ACP streams.

## [0.70.125] - 2026-11-29

- Machine-seat stream reads identify the vendor and harness of the launch that produced the returned lines, including retained cursor replay. Use `stream_send.expected_launch_id` to bind an answer to that launch. A mismatch is reported as `STREAM_LAUNCH_MISMATCH` before anything is appended.
- Codex machine seats report their harness in `aiterm-wait`, accept native image input, and expose thread revert, compaction, review, and read-only queries.
- Claude machine seats accept native image input, expose additional session controls, and preserve pending MCP elicitation requests through unrelated turns.

## [0.70.124] - 2026-11-29

- New harness `codex-machine` (機械Codex, cm-aiterm-elegg, Owner ruling 2026-11-29): `agent_launch(harness: "codex-machine")` runs one resident `codex app-server` (JSON-RPC over stdio) under `codex-machine-host` in the seat's pane, and the same public tools answer as for a TUI Codex seat. `stream_read` / `stream_send` carry app-server's lines as data (user, control, response); `pty_send` / steer become `turn/start` or `turn/steer` (receipt `agent_dispatch` / `agent_steer`), interrupt is `turn/interrupt`, `agent_goal` goes through `thread/goal/*`, hibernate, wake, fork and a parent delivery to a machine parent work as for the TUI. Model, effort and fast apply from the next turn and `agent_configure` says so (`applies_from: "next_turn"`). Approvals and questions wait for the caller (`blocked`); nothing answers or times them out. Hooks Codex will not run (untrusted) are listed in the launch receipt, never a refusal. A machine resume first ends this seat's own leftover TUI codex that names the same thread. Completion, limits and the steer placement still come from the rollout and hooks. Contract: `docs/architecture/codex-machine-host.md`, `codex-machine-stream.md`, ADR 0146. A remote below 0.70.124 refuses `codex-machine` by name.

## [0.70.123] - 2026-11-28

- ES256 signing on Windows (fox): `ssh.exe` hangs when its standard input is a pipe or a handle and does not exit after it answers. The signing call now passes the input file through `cmd /c ssh ... < file` and takes the signature as soon as the 64-byte answer is complete, then stops the child; a leftover temp file (time and body hash only) no longer fails the report. The ssh call also checks the host key strictly.

## [0.70.122] - 2026-11-28

- Runtime-error reports to BugHub are signed with BugHub-ES256 through the authentication module (ADR 0145, Sakura's switch of BugHub's product keys). A host with `runtime-error-signing.json` (url, key_id, item, auth, cwd, optional ssh; no secret) sends `Authorization: BugHub-ES256`: Aiterm runs `auth sign <item>` (directly, or over ssh to the main server) and checks the response signature (`sig_alg ES256`) with BugHub's public key before it acknowledges. A host without the file keeps the HMAC credential file until it is switched. A report that cannot be signed ends as `signing_unavailable` and acknowledges nothing; `aiterm-runtime-errors reporting status` adds `signing`.

## [0.70.121] - 2026-11-27

- A seat's Stop hook no longer dies when an update removes the runtime folder it was started from (a535, Anis on fox, Kiro 11-28). Windows resolves `runtime\current` to the versioned folder and the update deleted it while the seat ran; the hook then failed with "Cannot find module", `agent_done` was never written and `pty_read agent_transcript` said `TRANSCRIPT_TURN_ACTIVE` for hours. New seats' Stop / PermissionRequest / PreToolUse hooks and their node now go through `runtime/current`; a hibernated seat's saved settings are rewritten the same way on resume; the Windows provision leaves old runtime folders to the new `aiterm-remote-terminal prune-runtimes`, which keeps `current`, `previous` and any folder a saved seat settings file still names.
- A claude-machine turn whose Stop hook failed now settles: when the host says idle, the operation marker is still open and no `agent_done` exists, a waiter or `agent_transcript` runs the current Stop hook once with the stream's last `result` text.

## [0.70.120] - 2026-11-27

- A claude-machine seat that had finished its turn could read `turn: null` for good in `pty_list` `sessions[]` (a532b2y, Rapi 11-27). The Stop hook's `agent_done` lands before the turn's result, so a read between the two saw the machine still busy and opened a span on the terminal that was already recorded; no later Stop ended it, and the idle state line was refused as a quiet wait. The state line `idle` of a machine seat now settles the span after the usual settle time (`ready_machine`); TUI seats keep the quiet-wait rule.

## [0.70.119] - 2026-11-27

- The final drop of the BellTeam-shaped parts of a532b2 stages 2, 3 and 5 (a532b2z, Tronie's order, after BellTeam ran without them in production: stage 5 since Z186 11-23, stage 2 since 0.70.114 11-24, stage 3 since Z206 11-26). Removed: the seat-route rewriting of `mcp_config` in the `terminal` input of `agent_launch` (`rewriteSeatMcpConfig`, `seatIngressPort`, the `ensureSeatForward` call and the `AITERM_SEAT_FORWARD_PORT` it fed; `ensure_forward` / `forward_status` stay, and BellTeam calls them before it builds the config); the `pty_list` metadata `_meta["aiterm/seat_turns"]` with its per-terminal relay, `route_since` and `unread` (use `include: ["turn", "own_work"]` on `sessions[]`; `route_since` is the `ready_at` of `ensure_forward` / `forward_status`); the entries `aiterm-mcp/execution-native-server` and `aiterm-mcp/execution-parent-worker` (use `aiterm-mcp/native-entry`, which still accepts and ignores `--execution-interrupt`); `aiterm-setup harness-entries` and `bellteam.harness-entries.v1` (use `aiterm-setup hook-entries`, `aiterm.hook-entries.v1`). `agent_stop`, `interim_from` and `own_work` stay. A `terminal`-input launch no longer rewrites the seat URLs (it is not used by BellTeam since the `remote` input).

## [0.70.118] - 2026-11-26

- `pty_list({include: ["turn"]})`: a running `turn` in `sessions[]` now carries `wait_process` (`{executable, args, windows_start_process_argument_list}`, the same value the `seat_turns` row has; `null` for a turn without a cursor). A caller that builds its seat list from `sessions[]` no longer needs the `seat_turns` meta for Codex rows (a532b2z, Kiro). Additive; nothing is removed.

## [0.70.117] - 2026-11-26

- `pty_list` and `pty_observe` cost less on a busy body (incident runtime-supervisor-cpu, Molly): `ensureStateRoot` no longer calls mkdir twice on every state read (an existing `agents` directory is one stat; mkdir was about 10% of the execution server's main thread), and a Claude seat's usage-limit read reuses its answer while the transcript is unchanged for over a second instead of re-parsing its tail on every list.

## [0.70.116] - 2026-11-26

- A seat that is not due to hibernate (turn running, attached, resume needing launch values...) is looked at again every 5 minutes instead of every 60 seconds (incident runtime-supervisor-cpu, Molly). Each look starts a Node checker of about 0.5 CPU-seconds, so about 60 seats cost roughly 0.3 core. The hibernate deadline is still the recorded turn end plus 30 minutes, so hibernation does not move.
- `AGENT_STARTUP_BLOCKED` now carries an optional `startup_screen_excerpt` in `_meta["aiterm/launch_error"]`: the last 20 non-empty lines of the screen the launch stopped on (at most 3000 characters, URL queries, long opaque runs, secret-named values and e-mail masked, the shell line that started the harness dropped). The seat is closed on this error, so the screen was the only trace and nothing showed what it stopped on (Kiro, Anis on fox-windows, Claude Code 2.1.332).

## [0.70.115] - 2026-11-24

- Claude Code 2.1.331 draws the setup-token code field as a bordered box under "Paste code here if prompted". `claudeAuthInput` counted the box lines as typed text, so `auth_ui` stayed `open_url` and no client showed a code field (Kiro). An empty box now reads as an empty field (`paste_code`); text inside the box still reads as occupied. The public `auth_ui` contract is unchanged.

## [0.70.114] - 2026-11-24

- A `claude-machine` seat no longer stays busy forever when claude never answers one of the Stop hooks of a finished turn (a532b2s2x, Kiro): the host drops the previous turn's unanswered Stop hooks when the next turn starts, that is on claude's `command_lifecycle` `started` or on a caller's `user` line taken while no turn is open. Before, `settle()` waited for that hook for good, so `pty_list` showed the turn as running and BellTeam showed the Bot as working (four seats on 2026-11-24). A seat already stuck leaves busy only when its host is started again (relaunch or wake), because the old host process keeps the old set in memory. The state table in `claude-machine-stream.md` said Stop hooks end by claude's own timeout; that was wrong and is corrected.

## [0.70.113] - 2026-11-24

- `aiterm-remote-terminal` and `aiterm-transcript-read` no longer lose what a pipe has not taken when they exit: the result is written, then the process exits. 0.70.112 cut `transcript-read` at exactly 64 KiB when its stdout was an ssh pipe (a real Mac: 429,516 bytes to a file, 65,536 through ssh), so the reader answered `COMMAND_FAILED` for any page larger than that. The same exit was in every one-shot command and in `credential-load`; all go through one `finish`. A test pipes a result larger than 64 KiB to a slow reader (Kiro, a532b2s2w).

## [0.70.112] - 2026-11-23

- `aiterm-remote probe` and `aiterm-remote command` (a532b2s2f, remote-terminal.md R31): the C8 / folder operations of `remote_terminal_open` and `remote_terminal_command` over a caller-pinned ssh, with no binding. `probe --host --user [--port] --known-hosts [--host-key-alias] --identity-agent|--identity-file` prints `{remoteVersion, platform}`; `command --op <cli_version|cli_install|cli_update|cli_auth_status|claude_*|path_status|make_dir|list_dirs> [--harness H] [--path-base64 B]` plus the same flags prints exactly the object the binding path returns, with the same version gates and error codes (an `aiterm.remote-binding-error.v1` line and exit 2 on failure). The operations moved to `runRemoteCommand`, shared by both paths.
- A pinned ssh (`remote.ssh`) now starts the machine's `aiterm-mcp` and `aiterm-wait` from its runtime first in every shell, like a terminal binding (it was the plain name on PATH for a Windows machine); `wait_process` of a `remote` call is built the same way (remote-terminal.md R30).
- `aiterm-transcript-read` takes the pinned ssh flags of `aiterm-remote` (`--host --user [--port] --known-hosts [--host-key-alias] --identity-agent|--identity-file`) and reads the seat on that machine, so a seat launched on `remote`+`ssh` can be read like a terminal seat (remote-terminal.md R32). Without `--host` nothing changes.

## [0.70.111] - 2026-11-23

- `agent_launch` with `remote` + `remote.ssh` (a pinned host key, no `terminal`) now carries private values like a terminal launch does (a532b2s2e, remote-terminal.md R30): the values of `env_vars` and the `mcp_config` header values go on the private line (`${AITERM_MCP_HEADER_n}` in the config), `AITERM_SEAT_FORWARD_PORT` reaches `post_launch` when the caller lists it in `env_vars`, and the remote must be at the harness minimum before the line is sent. `mcp_config` is passed exactly as written: no seat-URL rewrite, no D->P mapping (the caller runs `ensure_forward` and writes P). A `remote` without `ssh` still refuses private values (`REMOTE_PRIVATE_ENV_UNSUPPORTED`). `agent_stop` takes an optional `remote` for every id it lists (the stop key over that ssh). A seat launched this way has no session binding: later calls pass the same `remote`.

## [0.70.110] - 2026-11-23

- `agent_stop` is now a tool of the default server (a532b2s5r, Tronie ruling A; bellteam-boundary.md stage 5). It sends the ordinary stop key to the named session and the sessions it called, leaf first; input and result shapes are unchanged, and it carries no BellTeam wording and no caller gating. The delivery composition (`createNativeDeliveryServer`, `native-entry`, `execution-native-server`) now builds the same default server, so the default list has 27 tools. New `src/agent-stop.ts` holds the registration.

## [0.70.109] - 2026-11-23

- The generic entry of the parent's own Aiterm, beside the old one (a532b2 stage 5, Molly's row a532b2s5m; bellteam-boundary.md "汎用の入口"). `aiterm-mcp/native-entry` (`dist/native-entry.js`, package export `./native-entry`): the delivery MCP with `agent_stop` and the hook modes, started with the old argument list minus `--execution-interrupt` (accepted and ignored, so one command line starts either entry); exports `parseNativeEntryArguments`, `createNativeDeliveryServer`, `localScope()` (what `localParentWorkerRuntime.scope()` returned). `aiterm-setup hook-entries --json --home --state-root --socket --steer-provider [--codex-binary] [--clients]` prints the same hook items as `harness-entries` under the schema `aiterm.hook-entries.v1` (`owns.commandIncludes` also names `native-entry.js`). `execution-native-server`, `execution-parent-worker`, `execution-native-setup` and `harness-entries` (`bellteam.harness-entries.v1`) keep working unchanged on the same code and go in one later release, after Molly's runtime has run on the new entry for a working period and Kiro's stop is live.

## [0.70.108] - 2026-11-23

- `pty_list` can put each agent seat's turn and own work in its row of `sessions[]` under generic names (a532b2 stage 3, Kiro; docs: observation-results.md, bellteam-boundary.md). `pty_list({include: ["turn", "own_work"]})`, either or both, a plain argument with no caller mark: `turn` = `{state: "running", turn_id, started_at, event_cursor, interim_from}` or `{state: "idle"}` or `null` (not readable now, or another reader holds the seat); `own_work` = `{processes, excluded, child_results, exclusions_digest, oldest, tasks, task}` (the same values the caller-marked `seat_turns` meta carries; `_meta["aiterm/own_work_exclusions"]` stays the input filter). A call without `include` is unchanged and computes nothing more. Both ways in one call share one read of each seat. A terminal older than 0.70.108 ignores `include`. `interim_from` and `own_work` stay in Aiterm as generic facts; the `seat_turns` meta, `route_since` and `unread` are dropped later, after BellTeam has built its own.

## [0.70.107] - 2026-11-23

- The old steer names are gone; BellTeam runs on the new ones (a532b2 stage 4 step 2; Kiro's PR #2393 / main 7a51f2d5 is live, the container is 0.70.106, the runtimes 0.70.105 or later). `_meta["aiterm/steer"]` is now `{schema, input_ref, interim_from}` and `aiterm/send_error` carries `input_ref` only (no `steer_id`); `pty_read` takes `input_ref` only (a caller that still sends `steer_id` has it ignored by the schema, so it reads the latest turn: only BellTeam called it); `wait_process` names the followed steer with `--input-ref`. A relayed wait for a terminal older than 0.70.105, or of unknown version, still uses `--steer` (it does not know the new name), and the relay still follows a result that names only `steer_id`. `aiterm-wait` keeps `--steer` as an undocumented alias for version skew (never emitted); it goes once every runtime and the container are on 0.70.107 or later for a release. The persisted record fields named `steer_id` (steer entries, parent delivery boundaries) are internal and unchanged. Contract: ADR 0122 addendum 2.

## [0.70.106] - 2026-11-23

- The three origins of an optional vendor launch failure are now three recorded kinds (a532, BugHub factory::mac-kite::aiterm-mcp::92d5a562..., ADR 0102 addendum). `AITERM.VENDOR_LAUNCHER_FAILED` was raised for an explicit launcher path that points at nothing, for a CLI that is not installed, and for a launch command that could not be typed into the pane, with only a fixed template stored, so a recurrence (count 269, 2026-11-21 19:45 JST, 0.70.90 on the Mac) could not be attributed. Now: `AITERM.VENDOR_LAUNCHER_UNRESOLVED` ("Optional vendor launcher path is not usable": `CLAUDE_BIN` / `CODEX_BIN` / `GROK_BIN` ... name a missing file), `AITERM.VENDOR_CLI_UNAVAILABLE` ("Optional vendor CLI is not available": not in the default place or on PATH; Windows grok that is not `grok.exe`), and `AITERM.VENDOR_LAUNCHER_FAILED` narrowed to the launch command that could not be typed (the 0.70.59 repair class). All `warn`, component `vendor-launcher`; the body sent to BugHub keeps its shape. The origin of the 2026-11-21 occurrence stays unknown.

## [0.70.105] - 2026-11-22

- Neutral names for following a steered turn, added beside the old ones (a532b2 stage 4, Tronie's ruling A via Kiro; ADR 0122 addendum). `_meta["aiterm/steer"]` of a steered `pty_send` and `aiterm/send_error` carry `input_ref` with the same value as `steer_id`; `pty_read` takes `input_ref` as `steer_id` (both given must be equal); `aiterm-wait` takes `--input-ref` as `--steer` (one of them, same rules); the relay for a terminal follows a result that names only `input_ref`. `wait_process` still carries `--steer`, so a runtime one version behind keeps working; the old names go in a later release, after BellTeam has switched. The follow of a steered send is no longer given only to callers that mark themselves (`aiterm/caller`): every caller gets `event_cursor`, `wait_process` and `aiterm/steer` where they were null (additive). The interim words (ADR 0071) keep their caller mark.

## [0.70.104] - 2026-11-22

- The unused execution-tracking layer is gone (a532b2 stage 1b, Kiro's 1a is live: BellTeam PR #2368; Tronie's boundary ruling). Removed: the tools `agent_execution` and `agent_execution_roots` (they existed only on the private composition `createNativeExecutionServer`, never on the default server or on BellTeam's delivery server), the execution store and service and everything that only they reached (`execution-tools`, `-service`, `-store`, `-lock`, `-participant`, `-participant-store`, `-dispatch`, `-invocation`, `-runtime`, `-interruption`, `-launch-recovery`, `-steer`, `-parent`, `-parent-manager`, `-parent-producer`, `-parent-queue`, `-parent-endpoint`, `-parent-native`, `-parent-alias`, `-parent-claude-records`: about 4,100 lines and their tests), `createNativeExecutionServer` / `createNativeExecutionWorker`, and the `execution` option of `createAitermServer`. Unchanged for BellTeam: `./execution-native-server` (`createNativeDeliveryServer` with `agent_stop`, `parseNativeExecutionArguments`, the CLI entry), `./execution-parent-worker` (`localParentWorkerRuntime.scope()` is now the only export of that file), `execution-native-setup`. The default tool list and the delivery server's tool list are unchanged; no execution directory was ever written in production. Nine small modules that `core.ts`, `tmux-runtime.ts` and parent delivery still import stay (dormant branches; a separate refactor).

## [0.70.103] - 2026-11-22

- Aiterm's own Approval Box door is gone (a532b1, Krust, Tronie's boundary ruling). `approval-door.ts`, `registerDoor` in `agent_launch`, the detached `aiterm-approval-door` process and its address `~/.aiterm/approval-box-door.sock` (Windows: the `aiterm-approval-box-door-<user>` pipe) are removed; remote-terminal.md R22/T5 and the door text in bellteam-boundary.md go with them. BellTeam's own door (proven on rabbit, Mac and fox; different address `~/.bellteam/approval-box-door.sock`, Windows `\\.\pipe\bellteam-approval-box-door-<user>`) is started by the `post_launch` hook (0.70.100), so no host action is needed. A door process left over from an older Aiterm exits by itself when its last registered seat ends.

## [0.70.102] - 2026-11-22

- `aiterm-session-alive` no longer depends on the caller's own TEMP/TMPDIR (a532b1, fox 2026-11-23). The multiplexer's socket (POSIX) / psmux namespace (Windows) is derived from the temp base of the Aiterm that created the seat; a caller whose environment had no TEMP/TMP asked another namespace and got exit 1 ("confirmed absent") for a live seat (reproduced on fox). `AITERM_SESSION_ALIVE` now carries `--tmpdir <that base>` and the bin takes `aiterm-session-alive <session> [--tmpdir DIR]` (a relative DIR is exit 2). Without the option the caller's environment decides, as before. Not the cause of the fox door failure, which was a process started inside an ssh session being killed when the session ended (a Windows OpenSSH fact: start such a process through WMI `Win32_Process.Create`).

## [0.70.101] - 2026-11-22

- A generic remote surface under neutral names (a532b4 stage 1, Crust's plan, Tronie's ruling), additive: `terminal`, the bindings and `aiterm-remote-terminal` are unchanged. (1) `remote.ssh` `{known_hosts_file, host_key_alias?, identity_agent | identity_file, strict_host_key?: true}` (absolute paths) on every `remote`: the same strict argv a binding gets (no user config, one known_hosts file, one dedicated identity); not combinable with `identity_file`, `ssh_options`, `passphrase` or `passphrase_env` (`REMOTE_SSH_OPTIONS_CONFLICT`). (2) New tools `ensure_forward({id, remote?, to: {host: "127.0.0.1", port}, remote_port?})` -> `{id, port, ready_at}`, `release_forward({id})`, `forward_status({id})`: the existing detached forward keeper, keyed by one opaque id with a per-id record in the state root; an id that is a registered binding's ref joins that binding's running keeper (same lock, same P, no seat touched). (3) New bin `aiterm-remote` (same entry as `aiterm-remote-terminal`) with `export --ref R` (read-only public binding facts: known_hosts lines, fingerprints, trust revision, ports; no key bytes, no key path), `install-key` (authorize-key over caller paths and a public key file) and `install-aiterm` (provision over pinned ssh options), and `forward-keeper --id`. 26 tools now. Contract: `remote-terminal.md` "Generic remote surface", R26-R29. A terminal older than 0.70.101 drops `remote.ssh` silently, so callers send it only when both Aiterms are at this version.

## [0.70.100] - 2026-11-22

- A generic command after a seat is launched or resumed (a532b1, Tronie's boundary ruling, Krust). `agent_launch` takes `post_launch: {command: string[]}` (1-16 args, <= 24 KiB, no shell, `node` = this Aiterm's Node): the Aiterm that created the native seat runs it once after every launch and resume, as the seat's user in its cwd, 10 s limit, and it never fails the launch (`post_launch {status, exit_code}` in the result). Environment: `AITERM_SESSION_ID`, `AITERM_HOOK_EVENT`, `AITERM_SEAT_FORWARD_PORT` (terminal-bound, from the container's private line, never in the seat's own environment), `AITERM_SESSION_ALIVE` (JSON argv) and the private values the launch consumed; never argv. New bin `aiterm-session-alive <session>` (exit 0 alive / 1 confirmed absent / 2 cannot tell). A terminal older than 0.70.100 is refused with `REMOTE_AITERM_TOO_OLD`. Lets BellTeam own the Approval Box door; the Aiterm door is removed after BellTeam's runs on three hosts. Contract: `launch-identity-input.md`, `remote-terminal.md` R25.

## [0.70.99] - 2026-11-22

- Aiterm's BellTeam-named defaults become neutral or caller-given (a532b3, Owner's boundary ruling via Tronie). `agent_auth` `login:"oauth_token"` `token_file` is accepted under the folders named by the environment variable `AITERM_CLAUDE_TOKEN_ROOTS` (path-delimited, set by whoever starts the server); unset, it accepts the neutral `<HOME>/.aiterm/claude-accounts` and, for BellTeam's existing callers until they set the variable, the former fixed `<HOME>/.bellteam-accounts/claude` (that one is dropped in a later release). The `agent_models` effort-order comment and the `diagnostics` description no longer name BellTeam or Factory; the published tool list contains no BellTeam word.

- A Claude fork's first turn no longer ends on its copied history (a533, Kiro). `claude --fork-session` writes the main's whole conversation into the fork's transcript under the fork's own sessionId, and the wait read the file from the dispatch cursor 0 (the file did not exist yet), so a copied API error row (the main's old usage-limit message) ended a working fork as `rate_limited` within a second and BellTeam closed it (`FORK_FAILED`). From cursor 0 the wait and the interim words now ignore records stamped before the turn's dispatch (the seat's creation for a launch turn); a limit the fork itself hits still ends its turn. Test `test/fork-copied-history.test.mjs` fails before and passes after.

## [0.70.98] - 2026-11-22

- A resume that died half-way no longer blocks a seat for good (a527, Kiro). A `resuming` attempt stayed forever when its process was killed (the container's execution restart, 2026-11-21 21:26Z): the seat could not be woken or closed (`AGENT_RESUME_UNCONFIRMED`, BellTeam `BOT_LAUNCH_FAILED`) for 18 h. The resume entry and the close of a hibernated seat now abandon such an attempt, and only it, when the files and the process table prove nothing is resuming (hibernated old launch, next never published, attempt older than 120 s, no native session of that name, the next launch's pinned pane not running): the attempt and its evidence move to `<old launch>.resume-abandoned.json` and the seat is a plain hibernated seat again. `failed` attempts and the Codex recovery are unchanged. Contract: `docs/architecture/lifecycle-state-ownership.md`.

## [0.70.97] - 2026-11-22

- Images of 12 MiB and more now cross a terminal (a521). 0.70.96 sent and read a whole image as one MCP message; a terminal whose MCP SDK is 1.32 (rabbit, fox) refuses a message over 10 MiB and closed the connection, so only images up to about 7 MiB worked there. `pty_send image` now uploads an image over 5 MiB in pieces (`image_put` with `upload_id`/`offset`/`final`, in order, whole image still 25 MiB) and `image_read` on a terminal seat reads it in pieces (`offset`/`length`) and joins them (size and sha256 checked), still answering one MCP image. A terminal on 0.70.96 stops an over-5 MiB upload with `REMOTE_IMAGE_UNSUPPORTED` instead of storing a cut image.

## [0.70.96] - 2026-11-22

- Images to and from a terminal seat (a521, N102). `pty_send` with `image` to a seat on a terminal no longer answers `REMOTE_IMAGE_UNSUPPORTED`: the caller's Aiterm checks the files as for a local attachment, uploads each one to the terminal's `image_put` (stored as `<temp>/aiterm-images/<uuid>.<ext>`, 0600, type from the first bytes, 25 MiB each, 8 per message), and the relayed `pty_send` carries the terminal's own paths. A terminal older than 0.70.96 still answers `REMOTE_IMAGE_UNSUPPORTED`, before anything is typed. New public tool `image_read({session_id, path})` returns one png/jpeg/gif/webp (<= 25 MiB) from the seat's terminal as an MCP `image` plus `aiterm.image-read.v1`; it reads only inside the seat's working folder and the temp folders, and refuses with `IMAGE_PATH_INVALID` / `IMAGE_NOT_FOUND` / `IMAGE_PATH_NOT_ALLOWED` / `IMAGE_NOT_AN_IMAGE` / `IMAGE_TOO_LARGE`. Not covered: non-image attachments and `agent_launch image` to a terminal. Contract: `docs/architecture/remote-terminal.md` R23/R24.

## [0.70.95] - 2026-11-22

- The Approval Box door closes a connection that has not completed its request line within 30 s (a516e, Nayuta). On Windows the named pipe keeps Node's default DACL (SYSTEM and Administrators full, Everyone read only), documented in `remote-terminal.md` R22; the idle close keeps a read-only stranger from holding a connection.

## [0.70.94] - 2026-11-22

- Approval Box door on terminals (a516e, Tronie/Molly/Nayuta). A terminal's Aiterm now serves one stable address per host user (POSIX `~/.aiterm/approval-box-door.sock` 0600, Windows a fixed named pipe) while a seat launched through BellTeam is live, and forwards each Approval Box connector line to the body's `POST /api/seat-mcp/approval-box/local` over the seat route with that seat's bearer. The bearer is registered at every launch and resume and kept in the door's memory only; nothing is written to disk. The door closes when no registered seat's native session is left. Inert until a connector uses it (`approval-box use-hosted --socket`). Contract: `docs/architecture/remote-terminal.md` R22/T5.

## [0.70.93] - 2026-11-22

- The idle-clock sweep no longer starts a checker for the same dead pane every few seconds (a496e, Kiro). A pane whose harness died but whose bash stays (`state: dead, reason: harness_exited`) gets a checker that ends without arming a clock, so every `pty_list` found no owner and started it again: about 57 `agent-idle-cli` processes (~107 MB each) per sweep, doubled when two sweeps overlapped, ~12 GB at peak on the BellTeam host. A sweep now waits 1 min, then 2, 4 … up to 10 min before checking the same seat again (reset when its clock owner is alive), and starts at most four checkers per sweep; a request from an event (turn end, launch) is never held back.

## [0.70.92] - 2026-11-22

- A machine seat's delivery no longer reads "not received" when it was received, and `pty_list` no longer holds the execution server's main thread (a496e, Kiro). (1) `waitClaudeInputConsumed` checked the host's state, slept 50 ms and returned false once the 5 s deadline had passed without looking again; when the server's event loop stalled past the deadline during the sleep, `pty_send` threw "the host did not take the prompt" although `input_bytes_consumed` already equalled the input file (BellTeam recorded BOT_LAUNCH_FAILED for seats that answered). It now looks once more after the deadline. (2) Every seat's metadata load read the whole `agents/` directory (about 9,000 files on the BellTeam host) and `pty_list` loads it for every seat, so one list scanned millions of names (3.0 s for 193 seats, now 0.2 s on the same state), which also timed out BellTeam's seat-turns read. The directory is now listed once and indexed by session name while it is unchanged (a file created or removed shows at once). The idle-clock sweep that every `pty_list` and launch ran (tmux, a process read, a spawn per seat without a clock) now runs at most once every 5 seconds, and `stream_read` reads the state file once per poll instead of twice.

## [0.70.91] - 2026-11-21

- A runtime swap or an `aiterm-update` now retires the seats that still run the old code (a482r, Tronie). The swap left the running aiterm-mcp servers and claude-machine hosts on the old code for days, so a seat read `unknown` and Lattice nudged it every minute until the terminal was rebooted. New `aiterm-remote-terminal retire-stale [--since <epoch>] [--force]`, run by the NEW code right after the swap (`provision` writes `ACTIVATED`, runs it on PROVISIONED and on ALREADY_CURRENT; `aiterm-update` runs it when it installed a new version): a seat whose aiterm-mcp or claude-machine-host started before the swap is hibernated through the normal hibernate path when it is idle with a resume recipe (the next delivery wakes it on the new code). A busy seat, a seat with no resume recipe and the caller's own seat are kept and listed with the reason (`retire` in the provision result, a line in `aiterm-update`); `--force` ends their stale processes. A stale aiterm-mcp outside every seat that is 15+ minutes old is ended. A failure of this step never undoes the swap or the update. A seat started before 0.70.90 that has no resume recipe still needs a restart by its owner.

## [0.70.90] - 2026-11-21

- A claude-machine seat launched with no model or effort can now hibernate and wake (a477, Kiro). Such a seat had no resume recipe, so `pty_close` with `hibernate: true` and the idle clock answered `AGENT_HIBERNATE_UNAVAILABLE` / `resume_unavailable`: Aiterm fills the started model and effort of a default launch from the Claude start banner, and a machine seat has no banner. The host now asks claude for its applied settings (`get_settings`) once after initialize and records `started: {model, effort}` in its state file; the seat's started-settings step (also run by the idle check) reads it into the resume template. Nothing is guessed: until both are known the seat stays unable to hibernate. A seat launched with an explicit model and effort was never affected. A seat started before this version has no `started` and still needs an explicit model/effort or a restart.

## [0.70.89] - 2026-11-21

- A claude-machine seat's waiting tool request is now listed in the state file before its line reaches the stream (N102, a471-auto-approval-noise). The host used to append the `can_use_tool` line and then write `state.pending`, so a reader that read the stream and then the state could see a real request line with a state that did not list it (a seat that looked idle while a request waited). The host now publishes `pending` (with the offsets where the line will sit) first, then appends the line. Requests the host answers itself (ExitPlanMode, a fork's question, plan mode) are never listed, as before.

## [0.70.88] - 2026-11-21

- A claude-machine seat's turn is now read (a474-machine-turn-read, Kiro). `turns.read` / `pty_observe` gave `turn: null` for every machine seat, busy or idle, because the seat-turn reader looked for a TUI composer in the host's one-line state; BellTeam then saw the seat as `unknown` and sent its "you are not running" nudge about once a minute inside a running turn. The reader now maps the machine state: `busy` is running, `idle` settles to idle once the turn's Stop is in the event file (as for a TUI seat), `blocked`, `starting` and `exited` stay unknown.

## [0.70.87] - 2026-11-21

- A claude-machine seat that enters plan mode no longer waits for a person on every tool (a471-planmode-auto, Owner request). In plan mode Claude Code asks permission for each Bash and each Read outside the working directory (none in bypassPermissions); nobody answers an unattended seat, so the seat stopped at `blocked` / `tool_approval` and a card went to the Owner. The host now reads `permissionMode` from `system/status` and answers those requests `allow` (the call's own input unchanged) while it is `plan`, as bypassPermissions would. AskUserQuestion still waits for a person; ExitPlanMode is allowed as before and returns the seat to bypassPermissions. Measured on a Mac seat: before the change the plan-mode run ended `blocked`, after it `idle` with the answer given.

## [0.70.86] - 2026-11-21

- A claude-machine seat's stream now carries the Claude Code reminder prompt (a471-reminder-marker). When Claude Code's transcript records a `silent_turn_reminder` attachment (the "say in a few words what you're doing" prompt, which `claude -p` does not stream), the host appends one `{"type":"system","subtype":"silent_turn_reminder"}` line to the stream file before the first `assistant` or `message_start` line of the answer it prompts, so a consumer can mark that answer. Only new transcript lines are read (a resume does not re-mark old reminders); an unreadable or missing transcript adds no marker and changes nothing else. Claude's own lines stay unchanged.

## [0.70.85] - 2026-11-20

- Machine mode is now its own harness, `claude-machine` (機械Claude; Owner ruling 14, ADR 0144). `agent_launch(harness: "claude-machine")` replaces the `interface` argument, which is removed (0.70.82 to 0.70.84 had it). The claude (TUI) harness is back to its earlier shape and knows nothing of the machine; the machine's launch, observation, input, approval, configure, goal and interrupt live in `harnesses/claude-machine.ts`, the host and the stream module. Every public `harness` field of such a seat (launch result, `pty_list`, `pty_observe`, dispatch and steer receipts, `agent_configure`, `agent_goal`, seat turns, launch errors) says `claude-machine`; `vendor` / `provider` stay `claude`; the native Goal object's `kind` stays `claude-code`. A hibernated seat wakes in the harness the launch names (the same conversation resumes either way); a wake naming none and a `pty_send` auto-resume keep the saved one. A remote terminal below 0.70.85 refuses the harness by name (`REMOTE_AITERM_TOO_OLD`).
## [0.70.84] - 2026-11-20

- A machine seat's output is now data, passed through (Owner ruling 13, ADR 0143). Replaces the screen-based form of 0.70.82 / 0.70.83. The host no longer renders or interprets anything: every stdout line of `claude -p` is appended unchanged to a per-launch stream file, every line Aiterm appends to the input file is written unchanged to claude's stdin, and the state (idle / busy / blocked / exited, with the pending requests and their place in the stream) is derived from the events. New tools `stream_read` (cursor, `wait_ms` long poll, an earlier launch's cursor readable until the seat is closed) and `stream_send` (`user`, `control_request` incl. `interrupt` / `set_model` / `apply_flag_settings` / `set_permission_mode` / `set_max_thinking_tokens`, `control_response` for a pending request; no rewriting). AskUserQuestion is the `can_use_tool` line in the stream and the caller's `control_response` (single label, labels joined by `, `, or free text); a fork's question is denied at once. The thinking text is empty by default, so the host asks for summarized thinking after initialize. User messages are replayed into the stream (`--replay-user-messages`). `pty_send`, steer, `agent_stop`, `agent_configure`, `agent_goal` and `claude_approval` keep their receipts and use the same files inside; `pty_read` and `pty_key` of a machine seat are no interface. Removed again: the host's text rendering, the pane state line, `question_pending` / the `answer` decision / `answer_index` of `claude_approval`, the digit keys of `pty_key`, the state-line filter of `pty_read`. `interface: "machine"` and the stream tools need 0.70.84 on a remote terminal (`REMOTE_AITERM_TOO_OLD`).
## [0.70.83] - 2026-11-20

- `pty_read` of a machine seat (screen, raw, full and incremental) no longer shows the host's `[aiterm-machine] ...` state lines or what the shell printed before the host started; the Owner's screen view is the plain stream (what the seat said, which tools ran, `» <sent text>`). Aiterm's own observers still read the raw pane (a471-screen-state-lines).
- A machine seat's pending AskUserQuestion can be answered (a471-askuser-answer). `claude_approval` inspect answers `status: "question_pending"` with `question` (prompt and numbered options) and `choices` of `decision: "answer"`; respond takes `approval_choice: "answer"`, `answer_index` and the inspected digest (a changed question is refused). While a machine seat waits at a dialog, `pty_key` also passes 1-9, Enter, Up and Down. `agent_goal` create, edit and clear now work on a machine seat for a user-origin caller (before: `goal_native_session_unavailable`): the `/goal` command is pasted into the host; an unmet goal continues over several turns as in the TUI (checked live, three turns).

## [0.70.82] - 2026-11-20

- Claude machine launch mode (a471, ADR 0142). `agent_launch` takes `interface: "terminal" | "machine"` (claude-code only). A machine seat runs `claude-machine-host` in the seat's native session (tmux/psmux, the same owner on every OS) instead of the Claude TUI; the host owns one resident `claude -p --input-format stream-json --output-format stream-json` process, reads the pane's keys (paste + Enter = a user message, Escape / C-c = interrupt, digits + Enter answer a dialog) and prints the stream as plain text with a state line `[aiterm-machine] state=idle|busy|blocked` that `pty_observe` and the wait paths read where they read the TUI. Public tools and receipts are unchanged; completion is still the Stop hook, and the seat's Throughline-visible order is kept (idle only after the turn's Stop hooks answered). `agent_configure` model, effort and fast go by control requests (also inside a running turn); `claude_approval` inspect answers `status: "none"` for a machine seat with nothing pending; the interface is saved in the resume recipe, a wake may name it, and the same conversation resumes in either mode. A machine seat has no Code Mode (`-p` has none on Claude Code 2.1.328/2.1.329; `settings_env` is still accepted and ignored). New refusals, both leaving no seat: `REMOTE_AITERM_TOO_OLD` for a remote below 0.70.82, and `AGENT_MACHINE_UNAVAILABLE` when the CLI does not come up in machine mode. The launch result carries `interface: "machine"` for such a seat. Verified live on Linux (Claude Code 2.1.328), macOS and Windows (2.1.329): launch, dispatch, steer, configure, interrupt, hibernate and wake, auto-resume, fork.

## [0.70.81] - 2026-11-19

- A seat resumed with fast mode that is already working is now accepted like any other (a469f, follow-up to 0.70.80 / BugHub d23c7c27). Fast is restored by typing `/fast` into an idle composer, which would steer a running turn, so a resume accepted with a turn running skips the restore: the seat resumes at standard speed, no input is sent, the turn is not interrupted, and the `agent_launch` result carries `fast: false` with `fast_error` `FAST_MODE_UNCONFIRMED` and `startup.reason: "turn_running"`. The saved recipe keeps `fast: true`; the caller sets fast again with `agent_configure` when the seat is idle. A resume that reaches an idle composer restores fast as before. Before, such a resume waited for the idle composer and failed with `AGENT_RESUME_FAILED`.

## [0.70.80] - 2026-11-19

- A resumed Claude seat that is already working no longer makes the resume fail (a469e, BugHub d23c7c27). A resumed Claude whose SessionStart hook answered a pending decision starts a turn at once and never shows an idle composer, so `agent_launch` (`require_existing_resume`) waited 30 s and returned `AGENT_RESUME_FAILED` although the conversation had resumed; the next send was then refused and the caller closed the working seat. The resume now accepts a busy Claude pane while the native process is alive and busy (as Codex already did with a running turn): the attempt is `ready`, no input is sent, the turn is not interrupted. The result is the ordinary `aiterm.agent-launch-result.v1` with `startup: {status:"ready", reason:"turn_running"}` instead of `composer_ready` (Claude and Codex). A seat resumed with fast mode still waits for the idle composer.

## [0.70.79] - 2026-11-19

- A relayed terminal seat row's `turn.wait_process` in `pty_list`'s `aiterm/seat_turns` now runs on the caller's host (a464). The terminal built it with its own Node path (`/home/…/node …/aiterm-wait-cli.js`), which does not exist where BellTeam runs it (ENOENT, BugHub 7681ba25). A running turn with an `event_cursor` now carries the same ssh waiter that `pty_send` and `agent_launch` return for a terminal; a row that cannot get one carries `wait_process: null`.

## [0.70.78] - 2026-11-19

- `pty_read(agent_transcript:true, steer_id)` reads the answer of the Claude turn that a steer started (`aiterm-wait --steer` ended with placement `next_turn`; a445a), also when a later steered message has already started another turn (the unbound read answered `TRANSCRIPT_TURN_ACTIVE`; Z111: 61 of 293 deliveries). Same follower as the wait, one look: not finished → `AITERM_TRANSCRIPT_INPUT_PENDING`; replaced by a later turn's result → `AITERM_TRANSCRIPT_INPUT_REPLACED`; taken by the running turn (`same_turn`) → `AITERM_TRANSCRIPT_STEER_SAME_TURN`; never entered the conversation → `AITERM_TRANSCRIPT_STEER_NOT_TAKEN`; turn ended in an error → `AITERM_TRANSCRIPT_STEER_TURN_FAILED`; unknown ID → `STEER_NOT_FOUND`; with `operation_id` / `input_id` or on a non-Claude session → argument error. The terminals route forwards it unchanged. Old callers are unchanged. A look (`timeout` 0) now reads the whole unread backlog before it says `running`.

## [0.70.77] - 2026-11-19

- A launch whose caller passed `settings_env` `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1` now has Code Mode's first-start confirm answered by Aiterm (a442h): on exactly that screen (both unnumbered rows and the `Enter to confirm` foot) it moves the cursor to `Yes, turn on Code Mode`, waits until the cursor is there, presses Enter, waits for Claude Code's restart and goes on to the first prompt; a cursor already on Yes needs Enter only. A launch without that setting, and every other dialog, behave as before (`AGENT_STARTUP_BLOCKED reason=unknown_dialog`, nothing typed). Only the startup path that waits for ready answers it (a launch with a prompt or `trust_project`).

## [0.70.76] - 2026-11-19

- `agent_launch` / `claude_agent` take `settings_env` (claude-code only, a442f): `{ NAME: "value" }` is written into the seat's per-launch Claude settings `env` block (`claude-settings.json`, passed with `--settings`) on every machine, local or terminal, macOS, Linux and Windows. It is kept in the resume template and recipe, so a resume, a hibernate wake and a failed-resume recovery write the same block (a Code Mode session resumes with Code Mode on). Nothing is written when the caller passes none, so other callers are unchanged. Values are plain: names ending `TOKEN`/`KEY`/`SECRET`/`PASSWORD`/`CREDENTIAL`/`AUTH`, `AITERM_*` and `CLAUDE_CONFIG_DIR` are refused (secrets keep using `env_vars` by name). Another harness refuses it; a terminal below 0.70.76 answers `REMOTE_AITERM_TOO_OLD`.

- A Claude Code or Codex seat launched with no model and no effort (the caller's `''` = CLI default) now records what it actually started with, so it can hibernate and resume (a442e). At the first ready, Aiterm reads the Claude start banner (`Opus 5.5 with high effort` → `claude-opus-5-5`, `high`) or, for Codex, the model and effort of its first turn from its own rollout (`turn_context`; read again just before a hibernate check), and writes `meta.model` and the resume template. Before this a seat without a recipe answered `AGENT_HIBERNATE_UNAVAILABLE resume_unavailable` and started fresh after a body update. Nothing is written when the settings cannot be read. Callers keep sending `''`. Grok, Cursor and Antigravity have no resume recipe in Aiterm, so there is nothing to record for them.

## [0.70.75] - 2026-11-19

- A Claude Code seat showing Code Mode's first-start confirm (`CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1`: unnumbered `No, start without it` / `Yes, turn on Code Mode`, foot `Enter to confirm · Esc to start without it`) is no longer read as an idle composer (a442c). `pty_observe` and the ready gate report `blocked / unknown_dialog`, `pty_send` refuses `CLAUDE_SELECT_MENU_OPEN` before typing, and a launch that meets it ends `AGENT_STARTUP_BLOCKED` instead of typing the first prompt into it. Aiterm does not answer it; the caller sends Down+Enter (turn on) or Enter/Esc (start without). The answer is saved per machine in `~/.claude.json`, so each machine meets it once. Same code on Linux, macOS and Windows.

## [0.70.74] - 2026-11-18

- The `pty_send` refusal while a Claude question/select dialog is open is now typed (a415b): its text reads `CLAUDE_SELECT_MENU_OPEN: vendor=claude session=…` (a colon after the code, as `errorCode()` expects) and the result carries `_meta["aiterm/error_code"] = {schema: "aiterm.error-code.v1", code: "CLAUDE_SELECT_MENU_OPEN"}` for local seats as well as terminal seats, so a caller can tell "the seat is waiting for its person" from a dead seat. `CLAUDE_RATE_LIMIT_MENU_NOT_CLOSED` is typed the same way. `pty_observe` reports such a dialog as `state: "blocked", reason: "unknown_dialog"` instead of `unknown / unrecognized_screen`.

## [0.70.73] - 2026-11-18

- `pty_close` with `hibernate:true` on a seat that is already hibernated now answers `hibernated` again (and writes nothing) instead of `AGENT_HIBERNATE_UNAVAILABLE`, so a caller that gave up on a slow first call can safely ask again (a412). If another caller records `hibernated` (`settleInterruptedStop`, from `pty_list`, `pty_close` or a second hibernate) after the first call's stop took effect, the first call now accepts it instead of failing with `AGENT_HIBERNATE_UNCONFIRMED`.
- Stopping a seat's process tree (hibernate, idle stop) does one admission check and one process-table read per TERM/HUP/KILL pass, and signals the whole pass at once (Windows: one pwsh run), instead of three pwsh runs per process. A 30-process tree took 68 s on Windows and now takes 9 s, so a remote hibernate no longer outlives a 60 s caller wait (a412).

## [0.70.72] - 2026-11-18

- A Claude Code seat showing an `AskUserQuestion` dialog (footer `Enter to select · ↑/↓ to navigate · Esc to cancel`, or `Tab/Arrow keys` for several questions) is now recognised as an open select dialog: `pty_send` refuses with `CLAUDE_SELECT_MENU_OPEN` before typing anything, so a steer is no longer typed into the answer fields (a409).
- Claude steer-follow no longer reports a false `not_taken` (a410): it reads `queued_command` rows (the only record on 2.1.326, written when the text is drained, stamped with the time it was typed) as taken, and says `not_taken` only when the screen shows the turn is no longer running; while a turn runs it keeps waiting for the row.

## [0.70.71] - 2026-11-17

- A launcher can lock a seat's model and effort so that the AI inside cannot change them (a313, the Owner's "AI settings lock"). `agent_configure({ session_id, configuration_lock: "lock" | "unlock", configuration_lock_key })` stores only the SHA-256 of the key beside the seat's launch record (`<session>.<launch_id>.configuration-lock.json`, removed when the seat is closed). While locked, calls without the matching key are refused with `AGENT_CONFIGURATION_LOCKED` before anything is typed: `agent_configure` with `model`/`reasoning_effort`, `pty_send` text starting with `/model`, `/models`, `/effort` or `/reasoning` (also with `force`), and `pty_key` Alt+P. `agent_configure` with the key (BellTeam applying the Owner's change), `fast`, ordinary text, a person typing in the terminal and Aiterm's own typing during a configure are not affected. An unlocked seat can be locked by any caller; the launcher is expected to lock a seat right after starting it (model-configuration.md "席の設定の固定").

## [0.70.70] - 2026-11-15

- The in-turn model/effort change of a Claude seat (0.70.68) now works on a real running turn (Kiro's Z43 lab, b8 failed with `CLAUDE_MODEL_PICKER_NOT_SHOWN`). Cause, reproduced with Aiterm's own code on a seat running one long Bash call: the running turn's spinner and tool block plus the model picker are taller than the default 24-row pane, so the picker's foot ("Esc to cancel") was cut and unreadable. The in-turn path now makes the pane 50 rows tall for the switch and restores its size afterwards; reads the result of an in-turn switch, which Claude Code prints as a plain indented line (`Model set to sonnet (claude-sonnet-5-5) for this session only`, no `⎿`); and, when the picker is open but unreadable, closes it with Esc only while its heading is on screen (a picker left open would take the owner's next message as keys, which is the likely cause of the Z43 seat that stopped and of `"model": "opus"` appearing in `~/.claude/settings.json` through Enter). Verified on a real 2.1.325 seat: the same turn's next request ran on the new model (transcript).
- The restore of the user's default after a typed `/model opusplan` (or fast) no longer replaces a symlinked `settings.json` with a copy: BellTeam's account roots link `settings.json` to a shared file, the restore wrote a copy beside the link and the real file kept `"model"`. The lock beside the settings file is taken on the real file, and a dangling lock link no longer makes the wait spin forever (a busy loop that froze the Aiterm process) (model-configuration.md).

## [0.70.69] - 2026-11-15

- The EnterPlanMode spec hook (0.70.67) no longer relies on the call's own transcript rows (Kiro's Z41 lab: a seat that wrote a 300-character spec in the same message was turned back at its first call, 3 of 3 runs). In the interactive Claude Code 2.1.325 the rows of the message that holds the call are often not in the transcript while the hook runs, however long the hook waits (measured up to 2.6 s; they appear after the hook returns), so the hook now counts the assistant text since the last real user prompt up to the call: an earlier message of the same prompt with 80+ characters lets the first call through. When the call's own message is not readable and nothing earlier was written, the first call of a prompt is turned back once (the instruction now says that a seat that has just written its spec only needs to call EnterPlanMode again), the second call always enters. The wait for the call's row is 600 ms instead of 1500 ms (harness-contracts.md "EnterPlanModeの前に仕様を書かせる").

## [0.70.68] - 2026-11-15

- `agent_configure` now changes the model or the effort (low to max) of a Claude seat whose turn is running, without ending the turn (b8, Kiro's request, Owner's order). Typing `/model` into a busy Claude seat only queues it as a user message (2.1.325), so the picker is opened with Alt+P (tmux/psmux key `M-p`, ESC and p in one write; a lone ESC would stop the turn) and the usual row match, `s` (this session only, never Enter), "Yes, switch" and refusal logic (`configureRefusal`, `aiterm/configure_error`) follow. The same turn's next request runs on the new model. Differences from an idle seat: no Esc is sent except to close the picker or the switch question while one is on screen, the result line is read without the `❯ /model` line above it, and no composer is waited for. Idle seats still use `/model`. `fast`, `opusplan`, `ultracode`, an effort outside low-max and a running Claude goal keep the refusal "入力待ちではありません" (nothing typed). A seat already in a running turn needs no relaunch; the change is on the seat's own session only (model-configuration.md).

## [0.70.67] - 2026-11-15

- A Claude seat can no longer enter plan mode without having written what it will plan (b4, Kiro's request, Owner's order). EnterPlanMode takes no arguments, so a seat that called it blind fell into plan mode's ask-the-user flow and an unattended seat stalled there. Every Claude seat's own settings now carry a `PreToolUse` hook for `EnterPlanMode` only. It waits up to 1.5 s (polling every 50 ms) for the call to appear in the seat's transcript, then counts the assistant text written right before it in the same message. 80 characters or more: the call goes through. Less: the call is turned back once per prompt with an instruction to write the detailed spec in the AI's own words and call again; the second call of the same prompt is never turned back (a small `.claude-plan-spec` state file in the seat's agents folder records the turn-back and is cleaned with the seat). An unreadable transcript, a missing `prompt_id`, an unwritable state file, an unreadable input and a process outside an Aiterm seat all let the call through. A seat already running keeps its old settings until it is resumed or relaunched; an Aiterm below 0.70.67 behaves as before (harness-contracts.md "EnterPlanModeの前に仕様を書かせる").

## [0.70.66] - 2026-11-15

- A Claude seat on plan mode no longer waits for a person at the ExitPlanMode dialog "Ready to code?" (a141, Kiro's request). Every Claude seat's own settings now carry a `PermissionRequest` hook for `ExitPlanMode` only. The hook answers as option 1 ("Yes, and switch to BYPASS PERMISSIONS"): it allows the call with the call's own input and sets the session mode to `bypassPermissions`, which the seat already ran in. Claude Code 2.1.325 ignores an allow without the input for this tool, so the input is part of the answer. Any other tool, any other dialog (AskUserQuestion included), an unreadable input and a process outside an Aiterm seat get no decision and keep their screen. A seat already running keeps its old settings until it is resumed or relaunched; an Aiterm below 0.70.66 behaves as before (harness-contracts.md "ExitPlanModeの承認").

## [0.70.65] - 2026-11-15

- A seat no longer stays unreachable after an idle stop that took effect but whose Aiterm process ended before it wrote `hibernated`. Anchor's seat bot-632c5d04 stayed in `stopping` from 05:11Z on 2026-11-15, so every send, `pty_close {hibernate:true}` and `pty_close` refused it, also across a body restart. Now the next send, dispatch, idle check, hibernate or close checks the stuck record. When the recorded pane process (pid and start identity) is gone and the native session is confirmed absent, Aiterm records it `hibernated`, as the interrupted stop would have, and the operation continues: a send resumes the same conversation, a close closes. A `stopping` record whose pane is still alive is left alone (lifecycle-state-ownership.md).

## [0.70.64] - 2026-11-15

- `agent_configure model: "opusplan"` no longer hangs on a seat whose conversation is cached for its current model (Z27 lab). Claude Code asks "Switch model? … ❯ 1. Yes, switch" after `/model opusplan`; Aiterm now reads that question (with or without a model name) and answers Yes once, as the picker path does. If no result line comes within 20 seconds, Aiterm closes what is open with Escape (at most 3 times) and refuses with `CLAUDE_MODEL_SWITCH_UNCONFIRMED` (with `configureRefusal`), without waiting for the composer. The root's `settings.json` still goes back to its exact prior bytes.

## [0.70.63] - 2026-11-15

- Claude seats can use `opusplan` (Opus Plan Mode), a141. `agent_models` for claude-code now lists it on both login paths: the catalog asks `initialize` with `--model opusplan`, and Claude Code 2.1.325 adds that row only while the session runs it. `agent_configure` with `model: "opusplan"` first sends `/model opusplan`, because the picker has no such row until the seat runs it. Claude Code saves that as the user's default; the root's `settings.json` `model` goes back to its value before, the same way as for fast. The picker step then selects the row for this session only, with the requested effort. Launches already passed `--model opusplan` unchanged.

## [0.70.62] - 2026-11-15

- A caller MCP server (`mcp_config`) no longer replaces a server the seat's own harness config already defines under the same name. Without a flag the caller entry is dropped and the seat still launches. A server entry may say `"replace": true` (a boolean) to replace that server knowingly. The launch receipt carries `caller_mcp: {dropped, replaced}` whenever `mcp_config` is given. The own config is read on the machine that runs the seat: Claude user, local and project scope; Codex and Grok `config.toml`; Antigravity `~/.gemini/config/mcp_config.json` and `<cwd>/.agents/mcp_config.json`. Cursor already ran caller servers beside its own. A resume keeps its launch's dropped names. A terminal below 0.70.62 gets the config without `replace` keys and keeps its old precedence (launch-identity-input.md "Caller name precedence", a138).

## [0.70.61] - 2026-11-14

- `pty_list` no longer fails for every seat when one saved seat's record is unreadable or was removed by a close between the directory read and the record read (BugHub d90f8b67: BellTeam's Bot list answered 500). That seat is left out; the rows of the others are unchanged.

## [0.70.60] - 2026-11-14

- Removed `configureNativeExecutionHooks` and the `aiterm-mcp/execution-native-setup` entry point (bd14). BellTeam writes the CLI files itself from `aiterm-setup harness-entries --json` since body 2c948242, and no branch calls the old writer (Molly 2026-11-14). An older body keeps working: it uses the Aiterm installed in its own image. `setup-integrations` stays for BellTeam's fallback branch. The standalone `aiterm-setup` is unchanged.

## [0.70.59] - 2026-11-14

- A fresh launch on a loaded Mac no longer fails with `native_condition_refused` while the seat is fine (Lapi's seat, macbook 19:47). tmux 3.7+ blanks a format that runs past its 100 ms budget, so the identity check took the refusal branch. A refusal is now classified from `has-session` plus one pane read: `native_pane_gone`, `native_identity_changed` (with the field), `native_pane_exited`, `native_creation_marker_changed`, or unevaluated. Only an unevaluated condition re-issues the same command, at most 4 tries, then `native_condition_unevaluated`.
- Blank or partial `list-sessions` rows read as an unavailable listing, not an absent session; a blank pane read after creation is unreadable, not a replaced native.
- The Mac GUI LaunchAgent sets `ProcessType=Interactive`, so a new tmux server and its seats leave launchd's background priority.

## [0.70.58] - 2026-11-14

- `aiterm-setup harness-entries --json` (bd14, BellTeam E1 v1.1): prints the hooks Aiterm needs for Claude, Cursor and Codex as `bellteam.harness-entries.v1` (native groups as the CLI files hold them, `owns.commandIncludes`), for a caller that is the one writer of those files. It writes no CLI file and no Codex trust; it writes only Aiterm's own `codex-parent-hooks/config.json`. The entries are produced by the same Steer writers on an empty file, so they equal what `configureNativeExecutionHooks` writes today.

- Public package entry points (`package.json` `exports`, bd04): `aiterm-mcp/setup-node` (new `mcpRegistration()` = node + this package's `dist/index.js`, no npm call), `setup-integrations`, `execution-parent-worker`, `execution-native-setup`, `execution-native-server`, `child-result` (new `CHILD_RESULT_PREFACE`), `resume-state-cli` (run with node: `restore` / `checkpoint` argv, stdin, one-line `aiterm.resume-state-result.v1`, exit 0 or 2), `state-compat.json`, `package.json`. The exports map itself is the promise (string targets inside the package root), so a caller that selects its own package root reads the targets from that root. Absolute-path imports keep working. Contract: docs/architecture/bellteam-boundary.md.

## [0.70.57] - 2026-11-14

- Withdrawn at the requester's ask (Kiro 2026-11-14): the `refusal` field of `aiterm.agent-configure-request-result.v1` and the `AGENT_CONFIGURE_NOT_READY` code added in 0.70.56. A not-ready (turn running) configure refusal again carries no `_meta["aiterm/configure_error"]`; only Claude picker refusals do, which is how a caller tells them apart.
- Diagrams: startup screen states S0-S6 of `prepareAgentInput` (launch-identity-input.md / .dot) and the Claude alias rule (model-configuration.md / .dot).

## [0.70.56] - 2026-11-14

- Claude `agent_configure` with an alias (`fable`, `opus`) selects the family's newest row on both picker layouts when the seat's catalog names the alias without a version (`Fable`). It refused on versioned rows (`Fable 5.2`) with `CLAUDE_MODEL_NOT_IN_PICKER` (Kiro 2026-11-14). An alias the catalog names with a version still means that version only.
- `aiterm.agent-configure-request-result.v1` gains `refusal: {code, kind} | null` for `not_applied` (`turn_running` / `not_offered` / `other`), so a caller can retry a turn refusal at the next boundary and surface a picker refusal. The not-ready refusal now has the code `AGENT_CONFIGURE_NOT_READY` (configure_error `_meta` too).

- A launch no longer refuses the moment a startup screen it already answered is still on screen: the frame right after the key can be the old one. It waits that screen out like an unanswered one, and answers Antigravity's `esc to dismiss` notice again (at most once a second) while it stays (Kiro rabbit-linux: agy's notice on its first start after a self-update, one Escape, `AGENT_STARTUP_BLOCKED reason=vendor_notice` 0.84 s later).

- Antigravity seats get `append_system_prompt` as an always-on rule (`.agents/rules/aiterm.md` with `trigger: always_on`) in the seat's own `--add-dir` folder, so it is in every turn from the start. The first prompt, or a promptless seat's first input, is sent as given (lab: agy 1.5.8 loads that rule; without the frontmatter it skips the file).

- Antigravity's Linux exec shape is captured (1.5.8, container): `bash -c <cmd>` as a session leader on its own pty, counted by the existing session-leader rule since 0.70.47. Fixture and ADR 0141 table only; no runtime change.

## [0.70.55] - 2026-11-13

- Antigravity seats whose turn is over while a background task runs read idle in seat-turns, so the seat's reason is the background task, not the turn (a68, Centi train W). A spinner over `esc to cancel` still reads a running turn.

- A launch no longer closes the seat at the first frame of a startup screen Aiterm does not answer: it watches until the ready budget ends and goes on if the screen leaves by itself (Centi train W F2: agy's login screen for 3 s right after a login). Claude's first-run steps still refuse at once.

## [0.70.54] - 2026-11-13

- Antigravity seats state their own background tasks too (a68): read from the bound conversation's transcript ("running as a background task with task id" until "Task id … finished").

## [0.70.53] - 2026-11-13

- A call that hangs on a terminal no longer freezes that terminal's seat reads. The warm connection per terminal is split into a read lane (`pty_list`, the seat-turns relay) and one for everything else; the terminal answers each connection in one process, so a close stuck there (fox, 11/14 01:33 JST, ~2 min) held every read behind it.

- `own_work.task` names the oldest open agent when a seat has both agents and shells (before: the oldest of either, so a subagent's background `sleep` could stand for the subagent on the card).

- Codex seats state their working subagents too (a68): each subagent thread's rollout (session_meta thread_source subagent, session_id = the seat's root thread) counts while it has more task_started than task_complete/turn_aborted.

- Grok seats now state their own unfinished background tasks too (a68): background subagents and backgrounded commands, read from the session's updates.jsonl (subagent_spawned/finished, task_backgrounded/completed, background_tasks). `own_work.tasks`/`task` and `activity.background_tasks` are no longer null for Grok, and tasks > 0 holds the idle clock and explicit hibernate.

## [0.70.52] - 2026-11-13

- seat-turns: a terminal that answers after the 4 s budget no longer leaves its seats unread poll after poll. Its late answer goes to the next poll (once, up to 60 s old), and every relayed row carries `observed_at` (fox under a build: rows stood still for 85 s).
- A Claude seat on Windows counts the commands its PowerShell tool runs (`cmd /c chcp 65001 & pwsh … $__claudeCodeScript …`) as own work; they read 0 before, so a seat building in the background read idle (Lumani, a68).
- Own work now includes the harness's own unfinished background tasks (a68). For Claude seats Aiterm reads the transcript: an Agent launched in the background (in-process, no child process) or a background Bash counts until Claude's task notification for it. seat-turns `own_work` gains `tasks` and `task` ({kind, label, since}), `pty_observe` `activity` gains `background_tasks`; a seat with tasks > 0 is not hibernated by the idle clock and `pty_close {hibernate:true}` answers AGENT_BUSY. Other harnesses report null (no statement read yet).

## [0.70.51] - 2026-11-13

- A hibernated terminal seat stays bound to its terminal. `pty_close {hibernate:true}` unbound it like a real close, so the body read the seat as missing and `pty_close` of it ran locally (already_closed) while the seat stayed hibernated on the terminal.
- A hibernated seat whose project folder path goes through a symlink resumes again. Claude saves its cwd as a realpath, but the resume check compared the caller's path unresolved, so every resume failed with AGENT_RESUME_CONFLICT (macOS `/tmp`, a cloud-synced folder). Both sides are now compared by realpath.

## [0.70.50] - 2026-11-13

- seat-turns no longer returns one unknown (null) turn at every turn end for Claude, Grok, Cursor and Antigravity seats. The first ready frame only started the 250 ms settle clock, so a caller polling every ~10 s saw running → unknown → idle; the read now looks once more past the settle time itself.
- An Antigravity spinner over an `esc to cancel` footer (`Running command...`, `Loading...`) reads as the running turn (it read unknown).

## [0.70.49] - 2026-11-13

- An Antigravity seat no longer reads unknown for a moment when a background task ends: agy reruns the model with a `Loading...` spinner over an `esc to cancel` footer, which now reads as the running turn.

## [0.70.48] - 2026-11-13

- seat-turns `own_work.oldest.{exe,args}` now name the oldest counted leaf process (the command, e.g. `sleep 150`), not the shell the harness wrapped it in (Claude's `bash -c … claude-<hex>-cwd`). `oldest.since` stays the start of the oldest counted process. Same fields and shape.

## [0.70.47] - 2026-11-13

- An Antigravity seat's background command is now counted as own work (seat-turns `own_work.processes`, `pty_observe` `activity.post_startup_process_count`). agy runs each command on its own pty as a session leader (macOS, Linux) or in `pwsh -Command "try { $OutputEncoding = …"` (Windows); its MCP servers and hooks are still not counted (ADR 0141).
- While an Antigravity background task runs, the seat's turn reads running instead of unknown. agy keeps the turn open until the task ends and the model reports it; the footer's `N task(s)` count is that state.

## [0.70.46] - 2026-11-13

- A Codex seat's own work (seat-turns `own_work.processes`, `pty_observe` `activity.post_startup_process_count`) now counts a lone command such as `sleep 300`. bash and zsh `-c` replace themselves with a single simple command, so the exec shell's shape was gone and the command was missed on Linux and macOS (a seat with one background command read 0 and could hibernate). Codex starts each exec in a new session, so a Codex child that is a session leader is now counted; MCP servers, hooks and the code-mode host stay in the seat's session and are still not counted (ADR 0141).

## [0.70.45] - 2026-11-13

- A Claude seat now reads `idle` in seat-turns right after `agent_configure`. The `/model`, `/effort` or `/fast` it types is a local command that runs no turn and prints no "for Ns" completion line, so the reader kept such a seat `null` (unknown) on every read until the next delivered turn. The command's own `⎿` result line now counts as the finished-state cue; any other screen without a completion line is still unknown.

## [0.70.44] - 2026-11-13

- A seat's own work (`pty_observe` `activity.post_startup_process_count` and seat-turns `own_work.processes`) now counts only what runs under the harness's own command-execution shell: Claude's Bash (incl. `run_in_background`), Codex exec, and the Grok and Cursor tool shells, recognised per OS by their wrapper shapes (ADR 0141). MCP servers, hooks, relays, helpers and Aiterm's own process-table reads are never counted, so an idle seat with a waiting hook or a restarted MCP server reads 0 and can hibernate. No startup snapshot is used any more, so seats launched by older versions are counted too (0 instead of null). Antigravity commands are not counted yet (exec shape not captured).

## [0.70.43] - 2026-11-13

- A kept (hibernated) seat can be closed, sent to, resumed or deleted on a fresh container before any launch: the send locks create the socket directory (`claude-tmux-sockets`) when it is missing, as a launch does. Before, the first `pty_close` / `pty_send` failed with `ENOENT ... <name>.agent-send.lock` until some other seat had been launched (a46 lab, 2026-11-13).

- `pty_list` with the seat-turns caller marker no longer stops the server: `readSeatTurns` runs on one persistent worker thread per server (created on the first marked call, unref'd, same environment), with unchanged results (Kiro a37/a44, 2026-11-13: on production 82 rows held the whole server for 2.4 s every 5 s poll, so BellTeam's goal list took 1.6-4.9 s). A lost worker answers with the synchronous read and the next call starts a new one.
- `pty_close {hibernate:true}` no longer needs the on-screen settings check: an explicit hibernate resumes with the saved settings (launch model/effort/fast; a model changed inside the seat is not kept), as the rate-limited case already did. Before, every Claude seat whose recipe names a model alias (`opus`, as BellTeam launches) failed with `AGENT_HIBERNATE_UNAVAILABLE: native_configuration_unconfirmed` (t29, Centi's lab 2026-11-13). The idle clock keeps the check.
- `pty_observe` on a hibernated seat says `reason: "native_vanished"` when the hibernation is a restart adoption (its native session vanished, e.g. a container replacement, and a send or launch adopted it), and `idle_timeout` only for the idle clock and an explicit hibernate.
- `AGENT_RESUME_SECRETS_REQUIRED` / `AGENT_RESUME_SECRET_MISSING` refusals carry their payload in `_meta["aiterm/resume_secrets"]` (`aiterm.agent-resume-secrets.v1`) plus `_meta["aiterm/error_code"]`, no longer in `structuredContent`. Likewise `aiterm.agent-resume-error.v1` moves to `_meta["aiterm/resume_error"]` and `aiterm.agent-send-error.v1` to `_meta["aiterm/send_error"]`, each with `aiterm/error_code` taken from the payload's code: an `isError` result never carries `structuredContent` outside the tool's declared `outputSchema` (`agent_configure`'s declared error variant stays). An MCP SDK client that has listed the tools validates `structuredContent` against the tool's success schema even on `isError`, so a `pty_send` to a hibernated seat whose recipe names a secret (every BellTeam Claude seat after a body swap) came back as `-32602 Structured content does not match the tool's output schema` with no code (Kiro, production 2026-11-13).

## [0.70.42] - 2026-11-13

- `pty_list` `aiterm/seat_turns` rows carry `own_work` when the caller sends `_meta["aiterm/own_work_exclusions"]` (a41; Kiro, Owner-approved design 2026-11-13): `{processes, excluded, child_results, exclusions_digest, oldest}` beside `turn`. `processes` are the processes the seat's CLI started after startup and still runs (the same set as `post_startup_process_count`), minus those a process entry of the caller's list names for this seat (exe + leading args, with the match's descendants and post-startup ancestors); `oldest` is the oldest one's descriptor and start time. Descriptors are built where the process runs and never carry raw argv: program basename, first two non-flag arguments as basenames, and any token over 40 characters or containing `=`, `://` or `@` becomes `…` (on macOS arguments are split on whitespace). One process-table read per call; terminals compute their own rows inside the relayed read.
- A seat no longer waits forever for child results it does not own. `pending_child_deliveries` (and `own_work.child_results`) count an unfinished delivery for the parent seat the child names, not for whichever process adopted the dead owner's records (Kiro, 2026-11-13: a seat running the execution server read 4 adopted deliveries of another seat and could never hibernate or close). A delivery whose local child was replaced, removed, hibernated or vanished now ends after two readings 30 s apart with `AGENT_RESULT_UNAVAILABLE: PARENT_DELIVERY_CHILD_GONE: <reason>`, delivered to its parent; before, the wait never ended.

## [0.70.41] - 2026-11-13

- Antigravity CLI 1.5.7 seats start again. agy 1.5.7 draws a mode hint in the empty composer (`> Auto mode: edits & safe commands auto-approved (shift+tab to cycle)`, also Accept-edits, Plan and Best-of-N), and Aiterm accepted only a bare `>` line as the empty composer, so every `agent_launch` ended `AGENT_STARTUP_BLOCKED vendor_state_unknown` (Kiro, 2026-11-13; container agy replaced 2026-11-12 23:38 UTC). The empty composer is now the footer plus a bare `>` line or exactly such a hint line (also when it wraps at the pane edge); a typed draft still reads as not empty.
- Calls to a trusted terminal (`terminal`-bound seats) reuse one warm MCP session per terminal instead of starting `ssh`, the terminal's shell, a fresh `aiterm-mcp` and MCP initialize for every call (a37; Kiro, 2026-11-13: BellTeam `GET /api/goals` 5-9.5 s, waiting on terminal seats). Measured from the container with the terminals' 0.70.40, one seat's `pty_observe` + `agent_goal inspect`: MacBook 3.8 s → about 0.4 s; Windows (fox) 5.3 s → about 2.0 s, of which inspect itself takes 1.5 s on the terminal (three Windows process table reads). A request already sent is never replayed: a session found closed before a send is reopened, one lost after a send fails as before. A session is closed after 2 minutes unused or 10 minutes of age (a terminal's `aiterm-update` takes effect within 10 minutes), and it never keeps an otherwise idle process alive. `agent_launch` with private values still uses its own connection.
- A Claude or Codex seat whose launch env names a secret (`…TOKEN`, `…KEY`, `…AUTH` and the like, or a terminal seat's `AITERM_MCP_HEADER_n`) can now hibernate and resume into the same conversation (E8; Kiro, 2026-11-13, chart t29). Until 0.70.40 such a seat got no resume template at all, so `pty_close {hibernate:true}` answered `AGENT_HIBERNATE_UNAVAILABLE resume_unavailable` and every BellTeam seat (which names `BELLTEAM_MCP_TOKEN`) could only be started fresh. The template and recipe now keep the secret names only (`secret_environment`); values are never written to disk, and a 0.70.23-0.70.40 recipe that held the Claude login value is rewritten without it. `agent_launch` with `session_name` takes each value from that launch (private env line, then process env) and refuses with `AGENT_RESUME_SECRET_MISSING` (not started, seat stays hibernated) when one is missing; the Claude login keeps its 0.70.23 rule (not named: the seat resumes on the root's login). A send or dispatch that would resume such a seat refuses with `AGENT_RESUME_SECRETS_REQUIRED` and sends nothing; the idle clock leaves such seats running (`resume_needs_launch_values`). A resume that brings `mcp_config` with the same server names rewrites the seat's caller MCP file, so a terminal seat reaches the current forward port.
- `pty_list` `aiterm/seat_turns` rows of terminal-bound seats carry `route_since` (E9): when the terminal's seat-MCP reverse forward was last established (the forward keeper records `ready_at`), null while it is not ready.

## [0.70.40] - 2026-11-12

- Parallel `agent_goal` `inspect` calls no longer run one at a time or stall the server. Every binding check (`resolve`, run 2-4 times per call) ran `tmux display-message` and the full `ps` table with `spawnSync`, so N inspects arriving together ran serially and blocked the event loop, delivery to every seat included (Kiro, 2026-11-13: BellTeam `GET /api/goals` took 8-17 s with ~25 live seats). These checks now run asynchronously, and checks that arrive together share one `tmux list-panes -a` read and one process table read (`freshShared`: a check only receives a read that began after its call, so no generation check uses an older table). Measured on the BellTeam container's live state, 27 seats (21 Claude, 6 Codex), inspect only: all in parallel 3.5 s → 0.68 s, longest event-loop block 3.1 s → 0.2 s, results identical to 0.70.39 for every seat. The check right before an input effect (`goalUi`) stays synchronous; inside a native target frame and on Windows the pane is read per session (asynchronously).

## [0.70.39] - 2026-11-12

- A Codex goal read or Codex parent delivery no longer times out while the App Server's answer is already waiting. When Aiterm's event loop was blocked past the request deadline (15 s by default), the timer fired before the answer was read and the read failed (`native_goal_connection_unavailable`; Kiro, 2026-11-12, body Aiterm blocked ~16 s by Claude goal reads, which 0.70.34 removed). The timer now waits one turn of the loop and fails only if the request is still pending. Same change in the bundled Steer 0.5.3.

## [0.70.38] - 2026-11-12

- A Claude Code 2.1.322 seat on its first run (no `hasCompletedOnboarding`) is no longer reported `startup.ready` on the theme screen. 2.1.322 draws the theme choices without numbers (`❯ ✔ Dark mode`), and Aiterm read that row as the composer, so `agent_launch` returned ready within seconds and the prompt was never typed (BellTeam lab, Centi, 2026-11-12; 0.70.36 still did this). The theme screen is recognized again and answered with Enter as before; the next first-run screen (Security notes) then ends the launch with `AGENT_STARTUP_BLOCKED` (0.70.36). Measured on real Claude Code 2.1.322 with a fresh HOME.

## [0.70.37] - 2026-11-12

- `agent_goal` `inspect` on a Grok seat no longer types into the seat. It used to paste `/goal status` (or click the Goal header and press `g`) under the send lock. It now reads the session's saved `goal/state.json`: no file is no goal, otherwise `goal = {kind: "grok-cli", native}` without `current_status`. No send lock, no composer or TTY dependence. With this, no harness types on `inspect` (Claude 0.70.34; Codex reads its App Server; Cursor and Antigravity are unsupported before any connection).
- `native.status` of a Grok goal is an open string, and keys Grok adds later are dropped from `native`. Grok 1.0.77 writes `budget_limited` and the keys `plan_file` / `plan_baseline_file` once a goal plan exists; the strict schema rejected both, so `inspect` on such a goal was unavailable. Measured on an isolated 1.0.77 seat: the saved status changes within about 1 s of each change; `elapsed_ms` and `tokens_used_high_water` are written only about every 30 s while a goal runs; `phase` may be stale.
- `capabilities.clear` on a Grok `inspect` is now `native.status === "user_paused"` (a candidate). The `clear` action itself still requires the fresh `/goal status` (UserPaused, Idle) and an empty composer, under the send lock, and its result carries `current_status` from that fresh read.

## [0.70.36] - 2026-11-12

- A fresh `agent_launch` whose seat is not ready before any prompt byte no longer leaves that seat behind. When the startup check ends blocked (a first-run or onboarding screen such as Claude's "Security notes", an unknown dialog, a dialog Aiterm does not answer, a harness that exited), the launch closes the seat it created and refuses with `AGENT_STARTUP_BLOCKED: … reason=<observation reason>` and `_meta["aiterm/launch_error"]` `{code: "AGENT_STARTUP_BLOCKED", phase: "input", effect: "not_started", session_created: false, action}`. `action` says what the account holder does (for Claude's first run: start `claude` once on that computer and finish its steps). This covers the `trust_project` launch without a prompt and every launch with a prompt, on all five harnesses. If the close itself fails, the previous refusal that leaves the seat is returned. A resume and a launch without a prompt, `trust_project` or fast (startup `not_checked`) are unchanged.
- Claude's Bypass Permissions warning (2.1.322 draws "No, exit" / "Yes, I accept" without numbers) is no longer read as an idle composer when "Yes, I accept" is selected. That misread could report a launch `startup.ready` on the warning screen, and the prompt was never typed (Centi, BellTeam lab 2026-11-12).

## [0.70.35] - 2026-11-12

- Writes that one Aiterm process forwards to the same terminal seat now leave it one at a time: `pty_send`, `agent_configure` and `agent_goal` other than `inspect`, keyed by terminal and session. The next one starts when the previous forward has returned, success or failure. A local seat already had this inside one process (`withAgentSendLock`); a terminal seat did not, because each forward runs its own `aiterm-mcp` on the terminal. Reads are not queued, other seats are not queued, and a `pty_send` holds the order only for its forward, not for the steer `wait_process` relay that may follow. Two Aiterm processes forwarding to one seat are still not ordered by Aiterm (0.63.12).

## [0.70.34] - 2026-11-12

- `agent_goal` `inspect` on a Claude Code seat no longer types anything into the seat. It used to paste `/goal` into the composer, press Enter, read the dialog and press Escape, so a plain read depended on an empty composer, the turn state, the TTY owner, the screen layout of one Claude Code version and on being the only writer to that composer. Every goal-read failure of 2026-11-12 came from one of those conditions; the last one left `/goal/goal` in a Mac seat's composer when two SSH-forwarded reads (one `aiterm-mcp` process each) pasted at the same time, and every later read was refused. The read now takes the last `goal_status` row of the seat's own session transcript, which is the record Claude Code itself restores the goal from on resume and carries across compaction (2.1.322). It takes no send lock, works while a turn runs or the composer holds a draft, reads a seat that has not had its first turn as "no goal", and does not check the Claude Code version. Result schema and reasons are unchanged, except that the dialog-only reasons (`native_goal_fresh_dialog_unavailable`, `native_goal_dialog_changed`, `goal_input_not_empty_or_ready` on inspect) no longer occur and an unknown row shape reports `native_status_format_unavailable`. Measured on a live seat mid-turn: 64 ms instead of 0.7 s (17 s on Windows).
- A goal Claude gave up on (`failed: true` row, present in 2.1.322) reads as no current goal. The strict row schema used to reject that row, which would have made every later read of that session unavailable.
- Claude `create` / `edit` / `clear` still type `/goal …` (user origin only). If the pasted command is not confirmed within 1.5 s, nothing is submitted, as before; when the composer then shows exactly the pasted command, Aiterm removes it (one Backspace per code point) and returns `mutation: "not_issued"`, so the seat does not keep the leftover. Text mixed with another writer's input is not touched. Readback after a mutation polls the transcript for up to 2 s.
- Not changed: Aiterm still orders composer writes only inside one process; callers serialize writes to one seat across processes (0.63.12). Grok `inspect` still types `/goal status`.

## [0.70.33] - 2026-11-12

- `agent_launch` with `fork_from` works on a closed main seat (ADR 0140). Closing a seat used to delete its launch record, so a fork of a Bot whose seat BellTeam had idle-closed was refused with `FORK_SOURCE_UNAVAILABLE` ("no managed seat of this harness") although the conversation was saved. Closing a Claude Code or Codex seat now leaves `<seat>.fork-source.json` in Aiterm's state (0600: kind, cwd, last conversation ID, Claude root or Codex rollout). The fork reads it and never wakes the main. The file is replaced at the next close of that name and removed after 30 days. A seat closed before this version has no such file. If the saved conversation is gone, the refusal is still `FORK_SOURCE_UNAVAILABLE`.
- A local or `remote` `agent_launch` refusal now carries `_meta["aiterm/error_code"]` (for example `FORK_SOURCE_UNAVAILABLE`, `FORK_INVALID`, `READONLY_UNENFORCEABLE`), as terminal launches already did. The text is unchanged.

## [0.70.32] - 2026-11-12

- `agent_goal` on a Claude Code seat on Windows no longer fails with `native_goal_status_input_unconfirmed` right after pasting `/goal`. On Windows, Claude draws the slash-command menu (whose first row also starts with `❯`) under the composer's bottom rule, and Aiterm took that menu row for the composer. The composer is now the lowest `❯` row framed by a rule above and below. Measured on fox with Claude Code 2.1.322.

## [0.70.31] - 2026-11-12

- `agent_goal` on a Claude Code seat running on macOS or Windows no longer answers `goal_native_session_unavailable` every time. The goal check binds to Claude's own `sessions/<pid>.json`, and Aiterm could compute that record's process birth only on Linux. Measured on 2.1.322: macOS writes `procStart` as `LC_ALL=C TZ=UTC ps -o lstart=` with `pidDomain` `darwin`; Windows writes the process creation FILETIME with `pidDomain` `win32:<lower-case hostname>`. Aiterm now computes both. The exact birth is read once per goal operation, because every check already re-proves the same process. Windows has no terminal foreground group, so for Claude the pane's single harness process is the input owner there; the macOS and Linux terminal checks are unchanged.

## [0.70.30] - 2026-11-12

- `agent_goal` on an idle Claude Code seat no longer refuses with `goal_input_not_empty_or_ready` when the composer shows Claude's own dim ghost text. After a second turn Claude Code 2.1.322 shows a prompt suggestion there (for example `run the doctests`), and a new session shows a `Try "…"` example. Any single composer row whose visible cells are all dim or inverse, with at least one dim, now counts as empty, whatever its words; text the user typed is not dim and still blocks. Inspect, create, edit and clear all use this check. Measured on 2.1.322: a bracketed paste of `/goal` over a shown suggestion leaves exactly `/goal`, which the existing check before Enter confirms.

## [0.70.29] - 2026-11-12

- `agent_models` takes `claude_login` (claude-code only, a slot name such as `1st`). Aiterm reads `<parent in AITERM_CLAUDE_CONFIG_ROOTS>/<slot>/oauth-token` and lists models on that login, the one a seat of that slot runs with. When `configuration_root` is omitted and the slot directory is itself a Claude root (it has `.claude.json`), it is also the root, as for that slot's seats. The token never leaves Aiterm. A missing or malformed token file answers `CLAUDE_LOGIN_UNAVAILABLE` without reading a list. Without `claude_login` nothing changes.
- A Claude list read on a token login (`CLAUDE_CODE_OAUTH_TOKEN`) runs in its own catalog-only root per root and login, seeded with only the root's `oauthAccount`. Claude Code decides the served catalog with `oauthAccount`, which a token login never fetches. Without it the list was the short one (5 rows, e.g. `claude-fable-5-1[1m]`), unlike the seat's `/model` picker (14 rows: `opus` "Opus 5.5", `fable` "Fable 5.2", …). Measured on both BellTeam slots.
- `agent_configure` on a Claude seat reads its catalog (alias match, fast check, dropping fast) with the seat's own root and login, read from the seat's live process (Linux `/proc/<pid>/environ`, macOS `ps -wwE`). Before, it used Aiterm's own login, so a model the seat could pick could be refused as `CLAUDE_MODEL_NOT_IN_PICKER`. Where the seat's environment cannot be read (Windows), it keeps Aiterm's env as before.
- `agent_goal` on a session bound to a terminal is forwarded to the terminal's Aiterm by session, like `agent_configure`, and returns the terminal's `aiterm.agent-goal-result` unchanged. A user origin rides the private stdin line that only the Aiterm holding the binding can send; an older terminal treats the mutation as automatic and refuses it (`user_authorization_required`).

## [0.70.28] - 2026-11-11

- `agent_goal` on Claude Code accepts 2.1.310 and later 2.1 releases. It was pinned to exactly 2.1.310, so every 2.1.322 seat read as `unavailable` (`goal_native_session_unavailable`). The 2.1.322 dialog, transcript attachment and session registration were measured and match. Any other Claude version now returns `availability: "unsupported"` with reason `claude_code_version_unverified:<version>`, without touching the seat.

## [0.70.27] - 2026-11-11

- `pty_list` now lists a Claude agent seat whose terminal is gone with no lifecycle record (for example, it vanished with a container restart) as `current_command: "vanished"`, with its `last_input_at` and `limit_end`. Before, such a seat had no row until the next send adopted it, so a restart dropped a limit-held seat's record. Seat turns read it as idle. The next send still adopts and resumes it as before.

## [0.70.26] - 2026-11-11

- A Claude turn that ends on a usage limit now has a terminal outcome. Claude Code 2.1.322 holds such a turn ("Usage limit reached · continuing automatically at 7pm · esc to cancel") and runs no Stop hook, so its operation stayed pending, `pty_key` refused every key but C-c, and the seat's span kept running. Now, from the transcript and Aiterm's activity record only: `pty_list` rows of Claude agent sessions carry `last_input_at` and `limit_end {at, reset_at, continued, hold: armed|cancelled|null}`; the Claude wait returns `rate_limited` (exit 6) with the record text and `reset_at` (it was `error` with failure category `rate_limited`); seat turns close the span; and an operation whose turn ended on an API error or an interrupt record no longer counts as pending. `pty_key` now refuses keys other than C-c only while an operation is pending (before, on every correlated Claude seat), so Escape cancels an armed hold, and `hold` turns `cancelled`.
- `aiterm-update` now keeps the reason when the new version's `aiterm-setup` does not end `ready`. The result already carried `setup_status` and `setup_reason_code`, but the setup's own message (for example which probe step failed and why) was dropped, so reading it meant running setup again on that host. The last lines of the setup's error output now go into the result's `message`.

## [0.70.25] - 2026-11-11

- `pty_list` with seat turns is faster on a host with many seats. Checking whether one seat exists listed every seat with its agent metadata, and each metadata read scanned the whole agents folder, so one call grew with the number of seats squared (10-27 s for about 140 members). The check now reads only the session names, with the same tmux call, retry and failures. On the production state, reading the turns of 48 seats went from 4.6 s to 2.3 s. What `pty_list` returns is unchanged.

## [0.70.24] - 2026-11-11

- Closing a seat now also ends its idle-clock worker. `pty_close`, killing all sessions, and a fresh launch under the same name removed the clock record but left the waiting `sh`/`sleep` (PowerShell on Windows) running until its wake time, so a deleted member's `agent-idle-cli --session <name>` stayed visible on the host. Before the record is removed, the worker is ended when its PID and start time still match the record: on Linux and macOS its own process group (the shell, its sleep, and a checker that is just waking), on Windows its PowerShell. A process never ends its own clock. If the worker cannot be ended, it still exits at wake on the missing token, as before. Live seats are unchanged.

## [0.70.23] - 2026-11-11

- A Claude seat that is signed out now reports failure category `authentication`. The real signed-out API error record of Claude Code 2.1.310/2.1.319 carries `error: "authentication_failed"` and no `apiErrorStatus`; that record, a 401, or (for a record with neither) the CLI's login line is now `authentication`, and the parent-delivery record accepts the value.
- Resuming a hibernated Claude seat through `agent_launch` with `env_vars` no longer conflicts on its login or config directory. `CLAUDE_CODE_OAUTH_TOKEN` is the seat's login, not a setting: it is left out of the env-name comparison, the launch's value (private env line, then process env) goes into the resumed seat, and a login that is not named or has no value is unset. `CLAUDE_CONFIG_DIR`, which Aiterm adds to every Claude recipe, is left out of the comparison too; before, every `env_vars` resume conflicted on it. On Linux and macOS the resume line reads the values from the same 0600 launch-env file a fresh launch uses instead of typing them into the pane, and the login stays out of the multiplexer environment and `pty_list`.

## [0.70.22] - 2026-11-11

- A Claude launch no longer refuses on an authentication pre-check. `claude auth status` read the computer's own login, while a seat may run on a credential passed only in its private environment (for example `CLAUDE_CODE_OAUTH_TOKEN`); with the computer's own login expired, seats that would run were refused as `AGENT_AUTH_REQUIRED`. A logged-out Claude now stops at its own login screen (`vendor_onboarding_required`, initial prompt not sent). Terminals on older versions still answer the old codes, and callers keep reading them.
- A terminal's seat forward no longer waits up to 60 seconds when the key arrives just after a launch asked for it. The keeper started before the key gave up and exited, and a key that landed while it was still running started no new one; it now waits for the key and starts the forward when it lands.

## [0.70.21] - 2026-11-11

- A terminal's seat MCP forward no longer goes down a few seconds after a launch. The `ssh -R` keeper ran inside the MCP process that handled the launch; BellTeam launches through a one-shot Aiterm, so the forward died when that process ended and stayed refused until another process's 60-second check (about 45 s in a lab run). A seat whose Claude was still connecting its MCP servers then, or that started in that window, lost its tools for good. The forward is now held by a detached keeper process (`aiterm-remote-terminal forward-keeper --ref R`) that lives while the forward is needed; MCP processes only start it when no live keeper holds the lock.

## [0.70.20] - 2026-11-11

- `agent_auth` (claude-code) takes `login: "oauth_token"` with `token_file` (only `<HOME>/.bellteam-accounts/claude/<slot>/oauth-token`; any other path is `AGENT_AUTH_TOKEN_FILE_REJECTED` before anything starts). `start` always runs `claude setup-token` (under `configuration_root`, same `auth_ui` stages, binding and `respond`), and Aiterm writes the printed token to `token_file` as the seat user, 0600, through a temp file, fsync and rename; the pane's history and screen are then cleared. The token is never in a receipt, `auth_ui`, a log, env or argv. Failure or cancel writes nothing. `status` in this mode reports `authenticated` only for a non-empty 0600 regular file of the user and never reads `.credentials.json`. Receipts echo `login: "oauth_token"`, so a caller can refuse an older Aiterm that would run `claude auth login` instead.

## [0.70.19] - 2026-11-11

- Windows: a Claude Code installed by npm (`claude.cmd`) now gets every launch argument. The `.cmd` shim passes `%*` through `cmd.exe`, which ends the arguments at the first newline, so everything after the multi-line `--append-system-prompt` (`--mcp-config`, `--model`, `--effort`) was lost and the seat ran without its MCP servers on the default model. Aiterm now runs the shim's `.exe` directly.
- Seat `env_vars` values (for example a seat MCP token) are no longer put on the terminal multiplexer's command line (`new-session -e`), where any process on the machine could read them from the process list (the psmux server keeps them in its argv on Windows). They reach the CLI only through the launch line's 0600 file, as before.
- A message sent to a terminal seat while its turn was running (`pty_send` taken as `agent_steer`) now returns a `wait_process` that waits over ssh for the end of the turn that took it (`aiterm-wait --cursor C --steer <id>` on the terminal). Before, the relay passed the terminal's own `wait_process` through: its Node path and files do not exist on the controlling host, so the wait failed and BellTeam recorded the accepted message as failed. A steer the relay cannot follow now answers `event_cursor`/`wait_process` null without the `aiterm/steer` meta.

## [0.70.18] - 2026-11-11

- A seat relaunched on a terminal right after its last seat closed (for example `restart_session`) no longer gets a seat MCP port with no forward behind it (`ECONNREFUSED` at Claude start, and Claude Code never retries a failed MCP). The forward keeper stopped once no seat was bound, but the binding kept its port, and the next launch received that port at once. A launch in another Aiterm process was also invisible to the keeper. Now the keeper's remote command prints a mark once the forward's listener is up; a launch receives the port only when a live keeper reported that mark for it. A launch in any process keeps the forward needed until its seat is bound, and a stopped keeper hands over its lock at once, so the relaunch's process starts a new forward without the 15 s restart delay.

## [0.70.17] - 2026-11-11

- On a POSIX terminal where npm linked only `aiterm-mcp` onto the login PATH, Aiterm's other programs on the terminal (`aiterm-remote-terminal` for `path_status` / `make_dir` / `list_dirs` and transcript reads) now run from the same package, as `aiterm-wait` already did. Before, the folder picker failed there with `/bin/sh: aiterm-remote-terminal: not found`.
- An Aiterm program missing on the terminal (exit 127) now ends as `REMOTE_AITERM_UNAVAILABLE` with an action (install Aiterm with its programs on the login PATH, or provision the terminal), instead of `COMMAND_FAILED`.

- After a restart of the controlling host (for example a container restart, which starts a new pid namespace), a terminal's seat MCP forward is started again. The forward lock kept only the old keeper's pid. The new host reused that number at once, here for a thread of a long-lived process, and `kill(pid, 0)` succeeds on a Linux thread id too, so the lock read as held and no process started the forward. Every seat on that terminal lost its BellTeam MCP tools. The lock now also records the boot time and, on Linux, the process start time; a pid that differs in either, or a thread id in an older lock, is not the owner. macOS and Windows have no thread ids in the pid space; a lock from an earlier boot is now also ignored there.
- A terminal launch no longer receives the stored seat forward port when no keeper is running. Before, the port kept from the previous host was returned at once and the seat started with an MCP URL that reached nothing. Now the launch waits for the new keeper's ssh, or ends with `SEAT_FORWARD_UNAVAILABLE`.

## [0.70.16] - 2026-11-11

- `pty_list` no longer starts an idle-clock checker process for every hibernated, closed or dead seat on every call. A seat without a live session retires its clock at once, so each list re-spawned a checker for it (about 30 per call on a BellTeam host with 50 saved seats and 18 live). The sweep now covers only seats with a live terminal session, and confirms all clock owners with one process read instead of one per seat. On that host this load kept the serving process busy 95 % of the time, with stretches up to 7 s, so a terminal relay's answer often arrived after the 4 s budget and the terminal's seats came back `unread`.
- The terminal relays of `pty_list` seat turns now really start before the local read. `callRemoteTool` spawns its ssh only after an `await`, so every relay used to start after the synchronous local read.
- A freshly launched Codex seat that has taken no input reads `idle` in seat turns, instead of `null` until its first turn. Codex writes no rollout before the first input. Aiterm now answers idle when it recorded no input for the launch and the pane is a ready composer.

## [0.70.15] - 2026-11-11

- An antigravity-cli turn stopped by the account quota now ends as `rate_limited` with the limit line in `rate_limit` (for example "Individual quota reached. ... Resets in 73h4m30s."), as Claude Code, Codex, Grok and Cursor already did. agy ends such a turn with `terminationReason: ERROR` and names the limit only in its Stop hook `error` (`RESOURCE_EXHAUSTED (code 429)`). Aiterm's hook now keeps that text in the turn's record. Before, the caller saw a generic turn error ("Antigravity execution ended: ERROR") and the reason was on the pane only. Other agy turn errors now carry agy's error text after the reason.

## [0.70.14] - 2026-11-11

- An antigravity-cli seat can start without a prompt while `append_system_prompt` is set, as a wake-first caller (BellTeam) launches every seat. Aiterm keeps the text with the seat and puts it, exactly once, in front of the first input sent to the seat before agy binds a conversation, the same rule Cursor uses for a promptless seat. A restart is a new launch and its own first input carries the text again. Before, such a launch was refused (`AGENT_LAUNCH_NOT_STARTED: append_system_prompt needs a prompt for antigravity-cli`), so a remote agy seat could never start.

## [0.70.13] - 2026-11-10

- A terminal's seat MCP route (the R12 reverse forward) starts seconds after credential-load instead of at the next 60 s check. Every active Aiterm process now watches the credentials directory, and a newly written `<ref>.json` runs the forward check at once. After an execution restart, seats on keyless terminals were without BellTeam MCP for up to a minute after the key arrived. The 60 s check stays as the fallback.

## [0.70.12] - 2026-11-10

- Terminal seats' MCP route back (the R12 reverse forward) comes back after an execution restart. When the keeper first ran before the terminal's credential was loaded, its shell probe refused at once with `CREDENTIAL_NOT_LOADED` and left the keeper marked as starting, so that process never held the forward again. Every seat on the terminal then reached a closed port (the binding still named it, so a launch was handed the dead port without a wait). The keeper now releases its lock on that refusal, and the next 60 s check after credential-load starts the forward on the same port.

## [0.70.11] - 2026-11-10

- macOS: a Codex seat with `mcp_config` no longer stops at `reason=unrecognized_screen` with Codex's "unexpected argument '<cwd>'". The pane's bash 3.2 brace-expanded the typed launch line when it held a `"` (the `-c mcp_servers.<name>={...}` value). The one-line launch now sends every quote and expanding character (single and double quotes, backquote, `$`, `!`, `{`, `}`) as a `printf %b` octal escape. Linux, zsh and dash read the same line.
- `pty_list` seat turns (caller opt-in): terminal relays start before the local read, and their 4 s budget counts only time the event loop was free. Before, a synchronous local read in another overlapping `pty_list` used up the budget while the terminal's answer waited, so most overlapping calls listed every terminal seat in `unread`. Measured with three overlapping calls against the macbook terminal: 0.70.9 left 2 of 3 unread and dropped a row from the third; 0.70.11 returned both rows in all three.

## [0.70.10] - 2026-11-10

- Claude seats that compacted while idle no longer read as `turn: null` until their next turn. Claude's idle compaction shows a busy spinner and sends no Stop; the `⏺ Compacted while idle` notice above the composer now ends the span that spinner opened, and the row settles to `{state: "idle"}`.
- `pty_list` seat turns (caller opt-in): a seat whose span another live reader holds at that instant is listed in `unread` (the caller keeps its last state) instead of a row with `turn: null`. A terminal's own `unread` is relayed for its bound sessions, and overlapping callers share one in-flight relay per terminal instead of starting one reader on the terminal each.
- Codex seats whose `~/.codex/config.toml` already has a stdio MCP server with the same name as an `mcp_config` server (for example `call-bridge`) now start instead of `AGENT_LAUNCH_NOT_STARTED: CODEX_MCP_SERVER_CONFLICT`. For that seat only, Aiterm takes over the user's entry with its own stdio relay (`dist/mcp-http-bridge.js`), which forwards every MCP message to the seat's http server with the seat's headers; the tool names keep the server name and the user's config.toml is not written. `CODEX_MCP_SERVER_CONFLICT` is gone.

## [0.70.9] - 2026-11-10

- All five harnesses can run on a terminal. `agent_launch` (and the per-harness launchers) with `terminal` now accepts `grok-cli`, `cursor-cli` and `antigravity-cli` beside `claude-code` and `codex-cli`, routed to the terminal's `agent_launch` the same way, with the seat-forward URL rewrite and header extraction unchanged. These three need Aiterm 0.70.9 on the terminal (`REMOTE_AITERM_TOO_OLD` before any private value is sent). `TERMINAL_HARNESS_UNSUPPORTED` stays only as a guard for a name outside the five.
- `remote_terminal_command` gains `cli_version`, `cli_install`, `cli_update` and `cli_auth_status`, each with a required `harness` (`claude-code`, `codex-cli`, `grok-cli`, `cursor-cli`, `antigravity-cli`; a missing or unknown one is `COMMAND_INVALID`; a terminal older than 0.70.9 is `REMOTE_AITERM_TOO_OLD`). The first three answer `{op, harness, exit_code, version, output_tail}` with each CLI's official installer and updater (Windows: PowerShell). `cli_auth_status` answers `{op, harness, logged_in}` and nothing else, from the same status commands Aiterm uses locally; an answer that is not clearly logged in or out is `AUTH_STATUS_UNCONFIRMED`, a missing CLI `CLI_NOT_INSTALLED`. `claude_version`, `claude_install` and `claude_update` stay as aliases for `claude-code` (their version is now also read from `~/.local/bin/claude` when it is not on PATH).
- A launch of a CLI that is not logged in is `AGENT_LAUNCH_NOT_STARTED` with `_meta["aiterm/launch_error"]` `code: "AGENT_AUTH_REQUIRED"` (`phase: "input"`, `effect: "not_started"`, `session_created: false`, `harness`) for Claude Code, Cursor and Antigravity, locally and on a terminal; Claude keeps its `CLAUDE_AUTH_NOT_AUTHENTICATED` structured answer beside it. Codex and Grok have no launch preflight.
- `agent_launch` accepts `append_system_prompt` and `mcp_config` for grok-cli, cursor-cli and antigravity-cli too (same shapes as claude-code and codex-cli: http servers `{type?: "http", url, headers}`, headers literal, a whole `${NAME}` or `Bearer ${NAME}`). Nothing is written to the project or to `~/.grok`, `~/.cursor`, `~/.gemini`: the files are 0600 (folders 0700) in Aiterm's launch state and are removed with the seat. Grok: the text is appended to the one `--rules` value after Aiterm's lineage text; the servers are a per-seat agent file passed as `--agent` (frontmatter `mcpServers:` list, empty body, so the default agent stays; Grok does not expand `${VAR}` in headers, so `Bearer ${NAME}` becomes `bearer_token_env_var` and any other `${NAME}` is resolved from the seat env into the 0600 file). Cursor: no system-prompt channel, so the text joins Aiterm's first-prompt block; the servers are a per-seat plugin folder passed as `--plugin-dir` (`${env:NAME}` references; the server runs as `plugin-aiterm-caller-<name>` beside a same-name user server). Antigravity: the servers are `<seat folder>/.agents/mcp_config.json` (values resolved, 0600) passed as `--add-dir`, with `trustedWorkspaces` added to `--settings`; the text prefixes the first prompt, so `append_system_prompt` needs a prompt. A shape a harness cannot say, or a `${NAME}` with no value at launch, is refused before the seat starts (`AGENT_LAUNCH_NOT_STARTED`, phase `input`).

## [0.70.8] - 2026-11-10

- Windows forks (x64): `agent_launch.fork_from` now starts the fork with every write inside the project folder refused instead of answering `READONLY_UNENFORCEABLE`. A bundled helper (`native/write-ban/win32-x64/aiterm-write-ban.exe`, about 24 KB, built reproducibly with the Linux ones) runs the CLI under a restricted copy of the user's token with no privileges and an Aiterm marker SID. The project folder carries, once, an inheritable Deny ACE for that marker SID (plus OWNER RIGHTS = READ_CONTROL and WRITE_DAC, so the DACL cannot be rewritten). The ACEs affect no other process, so the main seat writes as before and nothing is cleaned up later. npm shims run through `pwsh -File`. Measured on fox: new file, append, delete, rename, attributes, Set-Acl, icacls, takeown, git and cmd redirects inside were refused; writes outside succeeded. `fork_of.write_ban.method` is `restricted-token`.
- The Linux terminal runtime now carries its own tmux, so a Linux terminal needs no tmux installed. `aiterm-runtime-<version>-linux-<x64|arm64>.tar.gz` holds `bin/tmux` 3.8, a fully static musl binary (libevent 2.1.13, utf8proc 2.12.0 and ncurses 6.5 linked in, no libc of the terminal), cross-built on the runner with `zig cc` (`ziglang` 0.15.2 from PyPI, as the write-ban helper) from source tarballs pinned by sha256 in `scripts/build-linux-runtime.mjs`. ncurses keeps compiled-in entries for `screen-256color`, `tmux-256color`, `xterm-256color`, `xterm`, `screen`, `tmux`, `linux`, `vt100`, `dumb` and `ansi`, so tmux also starts on a machine without a terminfo database; it still reads the terminal's own database first. `default-terminal` stays `screen-256color`. The runtime `bin` is first on PATH, so seats use it.
- `provision` no longer checks for tmux on a Linux terminal, and `PROVISION_TMUX_MISSING` is gone (the bootstrap and `runtime-smoke` never answer it). `runtime-smoke` runs the runtime's own `bin/tmux -V` on both systems. The runtime build checks both tmux binaries are static ELF files of the right machine and, for the host architecture, starts a session with no terminfo database in reach. `runtime.yml` installs `ziglang` in the Linux job and no longer installs a system tmux there.
- Windows: a local Claude Code / Codex launch no longer types the whole PowerShell launch command (several KB with the sub-agent instruction) into the pane. The psmux send worker drains 300 ms per 256 bytes, so that one call took about 6.4 s of a 9.9 s launch (fox, 0.70.7). Aiterm now writes the command to a private 0600 file in its launch state and types one short line that reads it, deletes it and runs it in the pane's scope. The command, its exit tracking and the drains are unchanged. Environment values no longer appear in the pane's scrollback. POSIX launches are unchanged.
- Windows terminals (x64) can host Claude Code and Codex seats. A terminal whose OpenSSH Server default shell is PowerShell 7, Windows PowerShell 5.1 or `cmd` is no longer refused with `TERMINAL_PLATFORM_UNSUPPORTED` (that code stays for a system that is none of macOS, Linux and Windows). Every command Aiterm sends to a trusted terminal now comes from one builder, `terminalCommand(shell, {posix, windows})`: POSIX terminals get the same `/bin/sh -c` line as before; on Windows the line puts `%USERPROFILE%\.aiterm\runtime\current\bin` first on PATH when it holds `aiterm-mcp.cmd`, allows scripts for that process only (npm's `.ps1` shims), runs `& 'prog' 'arg'...` with every argument single-quoted, and ends with the real exit code (`pwsh -c` alone turns every native failure into 1). A missing `aiterm-*` program prints `<prog>: command not found` and exits 127, so `REMOTE_AITERM_UNAVAILABLE` does not depend on the language of Windows' own error (fox's is Japanese and CP932); the English cmd and PowerShell "is not recognized as ..." texts that name an `aiterm-*` program are classified the same way. `cmd` is not a PowerShell: its body goes through `powershell -EncodedCommand`. This covers the MCP connection (open, private env line, per-call tools), `aiterm-wait`, `aiterm-transcript-read` and `remote_terminal_command`. The platform probe now also fixes the shell kind in the per-ref cache, so no second probe is made.
- A terminal launch's `cwd` is checked in the terminal's own form: `/...` on macOS and Linux, a drive-absolute `X:\...` on Windows (UNC, device, relative, drive-relative, `/` separators and forbidden characters are `TERMINAL_INVALID`). Without `os` the form is checked against the probed system, still before any session. `path_status`, `make_dir` and `list_dirs` take the same native paths on both sides and need Aiterm 0.70.8 on a Windows terminal (`REMOTE_AITERM_TOO_OLD` otherwise); `list_dirs` on Windows leaves out `$Recycle.Bin` and `System Volume Information` besides dot names.
- The seat MCP forward keeper holds its reverse forward with a remote command that ends when its stdin closes on every shell: `cat >/dev/null` on POSIX, `[Console]::In.ReadToEnd() | Out-Null` on Windows. It reads the shell from the per-ref cache and probes once when this process has not. A SIGKILLed holder ended the Windows forward within seconds.
- `remote_terminal_command` `claude_install` on Windows is the official `irm https://claude.ai/install.ps1 | iex` (a failure stops with exit 1 and its message); `claude_version` and `claude_update` are unchanged, and after an install the version is also read from `%USERPROFILE%\.local\bin\claude.exe`.
- `aiterm-remote-terminal authorize-key --ref R --os windows` appends the held public key on a Windows terminal: to `%ProgramData%\ssh\administrators_authorized_keys` when the user is in Administrators and `sshd_config` still has the default `Match Group administrators` block (the file's ACL is reset to Administrators and SYSTEM only, as sshd requires), else to `%USERPROFILE%\.ssh\authorized_keys`; same duplicate check by key type and blob, UTF-8 without BOM, the file's own line ending. The password login cannot be probed first (no key works yet), so the caller names the system with `--os`; without it, or with `macos` / `linux`, the POSIX script runs as before.
- `aiterm-remote-terminal provision` installs the runtime on Windows x64 from `aiterm-runtime-<version>-win32-x64.zip` in the same `SHA256SUMS` (now five files), through a PowerShell 5.1 bootstrap that verifies the checksum, extracts with `tar.exe`, runs `runtime-smoke` and repoints a `current` junction (previous kept as `previous`, an old folder in use stays). `runtime-smoke` on Windows checks `psmux -V` by Aiterm's own lookup. `scripts/build-windows-runtime.mjs` builds the zip (official Node win-x64 zip checked against its pinned sha256, the npm package, CRLF `bin\*.cmd` wrappers) and `.github/workflows/runtime.yml` runs it on `windows-latest`; `scripts/upload-runtime-assets.mjs` lists the five assets. The zip carries its own psmux 3.3.8 (`bin\psmux.exe`, the official MIT release, sha256-pinned; the wrappers set `AITERM_PSMUX` to it), so the terminal needs no psmux installed, as Linux needs no tmux.
- The `CONNECTION_REFUSED` and `TERMINAL_PLATFORM_UNSUPPORTED` sentences for the Owner name the Windows steps (the optional OpenSSH Server feature and the sshd service).

## [0.70.7] - 2026-11-10

- `pty_list` seat turns (`aiterm.seat-turns.v1`, BellTeam caller only) add `unread: [session_id]`. It names the terminal-bound sessions whose terminal failed or did not answer within 4 s, so the caller can keep their last state instead of reading them as gone. A session missing from a terminal that did answer is absent, as before.
- Idle hibernation no longer waits five seconds and then kills the pane's shell. An interactive shell ignores SIGTERM, so once the CLI and its children have exited, the pane root is hung up (SIGHUP), as closing a terminal would. The CLI keeps its full grace. A pane whose root started alone keeps the old TERM, grace, KILL order.
- Linux fork write-ban no longer needs python3. Aiterm ships a small static Landlock helper for x64 and arm64 (`native/write-ban/`, about 35 KB each, built reproducibly from `native/write-ban/aiterm-write-ban.c` with `scripts/build-write-ban.mjs`), so a fork works on any Linux with Landlock and nothing else installed. Other CPUs answer `READONLY_UNENFORCEABLE`.
- Linux terminals (x64, arm64) can host Claude Code seats, and Aiterm now checks which system a terminal really is before it connects. `remote_terminal_open` and the launch tools' `terminal` argument take an optional `os` (`macos`, `linux`, `windows`) beside `target` (never inside it, so existing Mac callers stay valid). Before the first terminal call Aiterm probes the system once per binding (the existing shell probe plus `uname -s`) and `remote_terminal_open` returns it as `platform` next to `opened` and `remoteVersion`. A different declared `os` answers `TERMINAL_OS_MISMATCH` (from `remote_terminal_open` and from a launch). A Windows terminal, or any system that is not macOS, Linux or Windows, answers `TERMINAL_PLATFORM_UNSUPPORTED`; Windows terminals come in 0.70.8. Both are refused before any MCP connection and, on a launch, count as not started (`_meta["aiterm/launch_error"]`, `effect: "not_started"`, with a short Japanese sentence for the Owner).
- `aiterm-remote-terminal provision` installs the runtime on Linux (`uname -m` `x86_64` -> x64, `aarch64`/`arm64` -> arm64) from `aiterm-runtime-<version>-linux-<x64|arm64>.tar.gz` in the same `SHA256SUMS`. The Linux runtime holds the official Node and the published package with the same `bin/` wrappers, and no tmux: seats use the terminal's own. Without `tmux` on the user's login PATH, provision answers `PROVISION_TMUX_MISSING` before it downloads anything (install tmux with the OS package manager); `runtime-smoke` on Linux checks the system tmux. `runtime.yml` now builds darwin on `macos-latest` and linux on `ubuntu-latest` (`scripts/build-linux-runtime.mjs`, no compilation, Node checked against its pinned sha256 and the published `SHASUMS256.txt`) and one publish job attaches the four tarballs and one `SHA256SUMS` over them. Releases published before this one have no Linux assets (`RUNTIME_ARTIFACT_UNAVAILABLE`).
- A terminal launch needs a POSIX absolute `cwd` on macOS and Linux terminals. The `CONNECTION_REFUSED` sentence for the Owner no longer names only the Mac: it asks to check that the terminal's SSH server is on (Remote Login on a Mac, sshd on Linux).
- `remote_terminal_command` `claude_install` / `claude_update` on Linux: when `claude` is not on the login PATH after the official installer, the version is read from `$HOME/.local/bin/claude`.
- `agent_launch` with `harness: "codex-cli"` takes `append_system_prompt` and `mcp_config`, locally and on a terminal, like claude-code. The instructions are appended to the seat's one `-c developer_instructions=` value, after Aiterm's launch marker. Each http server in `mcp_config` becomes a `-c mcp_servers.<name>={url, bearer_token_env_var, env_http_headers, http_headers}`: `Authorization: Bearer ${NAME}` is `bearer_token_env_var`, any other header whose whole value is `${NAME}` is `env_http_headers`, a literal value is `http_headers`. Both are kept in Aiterm's own state (0600 files) and rebuilt on every start and resume, never written to the project or `~/.codex`. Shapes Codex cannot express (a non-http server, extra keys, a header mixing text with `${NAME}`) and a user stdio server of the same name in `config.toml` (a `-c` table merges key by key into it, so it cannot be turned into an http server) are refused before the seat starts. A same-name http server is overridden for this seat; its other headers and timeouts from `config.toml` stay. The instructions (at most 64 KiB) and server URLs are in the Codex argv; secrets must be `${NAME}` references.
- Terminal seats can run Codex: `agent_launch` with `terminal` accepts `codex-cli` and goes to the terminal's `agent_launch`, which needs Aiterm 0.70.7 on the terminal (`REMOTE_AITERM_TOO_OLD` otherwise, also for a `remote` launch with the Codex fields). The header values moved to the private env line (`${AITERM_MCP_HEADER_n}`) map to `env_http_headers`. `pty_list` `aiterm/seat_turns` rows are the same as for a Claude terminal seat. grok-cli, cursor-cli and antigravity-cli still answer `TERMINAL_HARNESS_UNSUPPORTED`; its `aiterm/launch_error` now carries the requested harness.
- A launch refused from its arguments alone, before any native or process exists, answers `AGENT_LAUNCH_NOT_STARTED: <reason>` with `_meta["aiterm/launch_error"]` = `{harness, code, phase: "input", effect: "not_started", session_created: false, action}` for every harness: `append_system_prompt`/`mcp_config` on grok-cli, cursor-cli or antigravity-cli, a Codex `mcp_config` that cannot be expressed, `write_scope` on claude-code, `require_existing_resume` with a prompt. Before, the first was a plain text refusal. `phase: "native_create"` stays the rolled-back native creation (0.70.5).

## [0.70.6] - 2026-11-10

- `agent_launch` takes `fork_from: {session_id, fork_id?}` (claude-code, codex-cli). It starts a disposable fork of that seat's latest saved conversation, in the main's cwd and on the main's account, with the main's tools and MCP servers. Every write inside that cwd (the project folder) is refused below the tools for the whole CLI process tree. That covers file tools, shell redirects, git, sqlite and anything else. Everything outside the folder stays writable, and reads, commands, network and MCP are untouched. Linux uses Landlock (unprivileged; works in standard Docker, where bwrap-based sandboxes do not; needs python3). macOS uses `sandbox-exec`. Windows, and any machine where the ban cannot be proven before launch, answers `READONLY_UNENFORCEABLE`, and no seat is created. Claude forks with `--resume <main> --fork-session` under the seat's own session ID. The tools array equals the main's, and the first fork request read about 99% of the main's prompt cache. Codex forks with `codex fork <main>` and is bound by the rollout's `forked_from_id` plus the first input. The receipt adds `fork_of {session_id, vendor_session_id, write_ban {path, method}}`. The seat environment adds `THROUGHLINE_SESSION_KIND=fork`, `THROUGHLINE_PARENT_SESSION_ID` and `THROUGHLINE_FORK_ID`. A resumed fork keeps the ban. Remote and terminal forks need this release on the terminal (`REMOTE_AITERM_TOO_OLD` otherwise) and go through the terminal's `agent_launch`. Refusals: `FORK_INVALID`, `FORK_SOURCE_UNAVAILABLE`, `FORK_UNSUPPORTED`. ADR 0140.
- Windows: input sent while a command runs, or before a pane's first prompt, is typed in the dialect of the shell whose prompt the pane last showed (at first, the shell it was opened with), not in the dialect of psmux's foreground name. That name can be stale (`pwsh` for a Git Bash pane), and bash then read a PowerShell scriptblock (`syntax error near unexpected token [scriptblock]::Create`).

## [0.70.5] - 2026-11-10

- A fresh managed launch (Claude Code, Codex) whose terminal session could not be set up no longer answers `AGENT_RESUME_UNCONFIRMED: 復帰したnative端末の本人性を確認できません`. That one sentence came from fifteen places, on fresh launches as well as resumes, and a fresh launch refused on a Mac terminal on 2026-11-10 could not be traced to its place afterwards. Every such refusal now names its place as `native_reason=<site>`; a failed tmux command adds its name, exit code and first error line, an unreadable creation receipt adds the output size.
- After a failed setup Aiterm closes the session it created and then reads the complete session list. When the name is absent and no hibernated seat holds it, the launch answers `AGENT_LAUNCH_NOT_STARTED` with `_meta["aiterm/launch_error"]` (`effect: "not_started"`, `session_created: false`, `phase: "native_create"`; on a terminal seat `phase: "terminal"`, projected by the server like the other not-started codes). The caller can launch again; nothing was typed and nothing remains. When the created session is still listed, or the list cannot be read, the text keeps `creation_rollback_unconfirmed` and no not-started result is given. Before, a failed `has-session` of any kind was read as "already gone". A fresh launch whose identity check fails without that proof answers `AGENT_LAUNCH_UNCONFIRMED`; `pty_close` of the name, then a new launch, is the way out. Resumes keep `AGENT_RESUME_UNCONFIRMED`. A terminal must run this release to answer the new codes.
- A launch refused because a live session already has the name answers `SESSION_EXISTS: session '<name>' は既に存在します…`.
- A refused launch on a terminal, and a refused tool forwarded to a terminal seat by its session (`pty_close`, `pty_send`, `pty_observe`, …), carry `_meta["aiterm/error_code"]` = `{schema: "aiterm.error-code.v1", code}` whenever the refusal text starts with a symbolic code, whether the container raised it before SSH (`CREDENTIAL_NOT_LOADED`, `UNREACHABLE`, …) or the terminal answered it. The code gives the reason only and claims nothing about the effect. Callers no longer need to parse the leading `aiterm: CODE:` text.
- Tools relayed to a terminal (by `remote` or by a terminal seat's session) pass the request `_meta` to the terminal's Aiterm unchanged, except the hop-local `progressToken`, and return the terminal's result `_meta` unchanged. Before, both were dropped: a terminal Claude seat called by BellTeam never answered `aiterm/interim_words` on `pty_observe`, and `pty_send` steers came back without `_meta["aiterm/steer"]`, so the caller could not follow them. Container-side change; the terminal answers the markers it already supports.
- `aiterm/seat_turns` (`pty_list` for a declared controller caller): a Claude Code or Grok running row that the caller did not start now carries `interim_from`, the interim-words token (`v1:<c>:b:<byte>` Claude, `v1:<c>:u:<users>` Grok) at which its words begin, taken at the seat's last settled idle. Pass it as `aiterm/interim_from` to read only that turn's words. A row whose seat was never seen settled idle under the same binding, and Cursor and Antigravity rows, keep `null`. `event_cursor` and `wait_process` stay `null`. The rows also list terminal seats: each terminal with bound sessions is asked once per call (same `_meta`, 4 s limit) and contributes rows for its own bound sessions; a slow or unreachable terminal contributes none. Terminals need this release for `interim_from` on their rows.
- `pty_open` with `pwsh` on Linux and macOS: the first `pty_send` no longer garbles or loses its line. PowerShell mangled text typed before its line editor started (Unicode became single bytes and the line was redrawn without running), so `pty_open` now returns after the first prompt, waiting at most 10 s. On Linux the pane also ran PowerShell under a forked `/bin/sh`, so `mark` wrote a POSIX sentinel into PowerShell; a plain shell name is now exec'd, so the pane's foreground is the shell itself (as on macOS).
- CI: the macOS environment is now `macos-hosted`, a GitHub-hosted `macos-latest` runner (free for this public repository), for the full and selected tests and for the macOS terminal runtime build. No Aiterm job runs on the self-hosted Mac that carries production terminal seats any more. Linux and Windows stay on the factory runners.

## [0.70.4] - 2026-11-10

- `agent_configure` on Claude Code reads both `/model` picker layouts. Claude Code 2.1.322 shows, per session, either versioned rows (`Opus 5.5`) or alias rows with the model the alias resolves to in the second column (`Opus ✔  Opus 5.5 · …`). Rows now match by their first column or, outside the `Default` row and only when unique, by that resolved model, so `opus`, `sonnet`, `haiku` and `claude-opus-5-5` work on alias pickers. Before, every model change on an alias picker was refused with `CLAUDE_MODEL_NOT_IN_PICKER`. An alias still matches the native catalog's model, not the picker's alias row: where the session's `Fable` row resolves to Fable 5.1 and the catalog names Fable 5.2, `fable` and `claude-fable-5-2` are refused rather than selecting the older model. The refusal now lists alias rows with their resolved model, e.g. `Fable (Fable 5.1)`. A missing Claude CLI during this lookup now reports `CLAUDE_MODEL_CATALOG_UNAVAILABLE` instead of `CLAUDE_MODEL_NOT_IN_PICKER`.
- A Claude picker refusal carries `_meta["aiterm/configure_error"]` = `{code, relaunch}` on tracked and untracked calls. `relaunch: true` (`CLAUDE_MODEL_NOT_IN_PICKER` for a model in the native catalog, `CLAUDE_MODEL_NOT_SELECTABLE`, `CLAUDE_MODEL_SESSION_ONLY_UNAVAILABLE`) means this live session cannot take the model but a launch or resume with it can.
- A tracked request refused by the Claude picker before its selecting key (`s`, or the switch confirmation's Enter), with the picker and confirmation read closed after Esc, is stored with `native_effect: "selection_excluded"` and reconciles to `later_effect: "excluded"`. Before, the `/model` command alone left it `unconfirmed`. A refusal whose picker stays open, or any refusal after `s`, stays `unconfirmed`. Older Aiterm cannot parse the new value and reads such a receipt as `unavailable`/`unconfirmed`. The change is where the Claude seat runs: the BellTeam body for container seats, the terminal for terminal seats.

## [0.70.3] - 2026-11-10

- A terminal seat's BellTeam MCP forward now goes to the container port named in the launch's own seat MCP URLs (`http://127.0.0.1:<D>/api/seat-mcp...`), stored in the terminal binding as `seat_ingress_port`; the forward keeper builds `-R 127.0.0.1:P:127.0.0.1:<D>` from the binding whichever Aiterm process holds it. Before, the keeper read `BELLTEAM_REMOTE_SEAT_PORT` from its own environment with default 4182, so a keeper started by a process without that variable forwarded the seats to BellTeam's admin port (401). The variable and the default are gone. Seat URLs that are not `http`, not `127.0.0.1`, or name different ports refuse the launch with `SEAT_FORWARD_UNAVAILABLE` (`not_started`) before any session. A binding written before this release has no `seat_ingress_port` and builds no forward until its next seat launch writes it, so seats launched earlier lose BellTeam MCP until relaunched. A launch with a different port clears the old forward port and the keeper replaces its ssh. Server side only (the terminal needs no update). Older Aiterm ignores the new binding field.
- Every active Aiterm process now runs the 60 s forward check, so when the process holding a terminal's forward exits, another one takes it over within a minute. Before, only processes that saw terminal seats when they initialized ran it, and a forward could stay down until another Aiterm started.

## [0.70.2] - 2026-11-10

- A managed Claude or Codex launch (fresh or resumed) that fails after its terminal session was created, while Aiterm still sets it up (the process birth identity cannot be read, the session environment cannot be registered, the `.log` or offset file cannot be written, or the output pipe fails), now closes that session before returning the error. Before, the plain named session stayed, and every later launch of the same name was refused with "session '<name>' は既に存在します" until someone closed it by hand. Only the session this launch created is closed: creation marks it with a one-time token (first as the window name, then as the session option `@aiterm_create_token`), and the close is conditional on the native identity and that token, so a session of the same name that replaced it, and its files, are kept. The original error text is kept; `creation_rollback_unconfirmed` is appended only when the close fails while the session is still there. Failures after the setup (startup screens, the initial prompt, a lost transport) keep their existing behavior, and plain `pty_open` is unchanged. The session is created by the terminal's Aiterm, so a remote terminal needs this release; updating only the server side does not change it (docs/architecture/lifecycle-state-ownership.md).

## [0.70.1] - 2026-11-10

- Claude Code's "Updates to Consumer Terms and Policies" screen (2.1.318, grove) is classified as `blocked` / `vendor_onboarding_required` instead of `unrecognized_screen`, so a launch stops with the plain hint instead of waiting it out. Aiterm never answers it: the terms and the model-training choice belong to the account holder.
- The setup and runtime probe (`aiterm setup`, `aiterm-remote-terminal runtime-smoke`) starts its `aiterm-mcp` with the caller's whole environment, so it opens its terminal in the same `TMPDIR` socket directory as the caller's seats, and a failed probe keeps the tool's own error text. Without `TMPDIR` the probe used `/tmp/claude-tmux-sockets`, which another user of the same Mac may own.
- A Claude `auth status --json` preflight that does not finish in 5 seconds no longer refuses the launch (`CLAUDE_AUTH_STATUS_TIMEOUT`): the launch goes on, and a logged-out Claude stops at its login screen as `vendor_onboarding_required` (ADR 0020 addendum). A Mac seat failed this way 22 s after Claude Code updated itself to 2.1.322, under load average ~700, while `auth status` answered `loggedIn: true` in 0.75 s afterwards. `loggedIn: false`, malformed output and a failed exit still refuse before any session exists. The terminal needs this release.
## [0.70.0] - 2026-11-10

- `remote_terminal_command` takes `list_dirs` with an optional absolute `path` for a folder picker (BellTeam PR 887 S6; docs/architecture/remote-terminal.md R15). Without `path` it lists the SSH user's home. Result `{op, home, path, exists, directory, entries: [{name}] | null, truncated}`: subfolders only (a symlink to a folder counts), no names starting with `.`, ordered by name, at most 500 then `truncated: true`, read only. A missing folder or a file answers `exists`/`directory` false with `entries: null`, never an empty list; permission refusals (macOS privacy consent included) answer `FOLDER_NOT_PERMITTED` as for `path_status`. Needs this release on the terminal (`REMOTE_AITERM_TOO_OLD` otherwise).
- A terminal launch refused before any seat exists carries `_meta["aiterm/launch_error"]` (`aiterm.agent-launch-error.v1`, `phase: "terminal"`, `effect: "not_started"`) with its code and a fixed plain Japanese `action` for the Owner (BellTeam seatLaunch; remote-terminal.md R18). Server-side only; the terminal needs no update. A possibly started launch keeps the plain text. The terminal's Claude authentication refusal is now returned as an error with its structure instead of continuing as a launch result.

## [0.69.0] - 2026-11-10

- Terminal self-service before a seat can open (docs/architecture/remote-terminal.md R14-R17; BellTeam PR 854 S2-S5).
  - `aiterm-remote-terminal authorize-key --ref R`: the terminal's login password is the raw UTF-8 stdin until EOF (nothing stripped). After the binding's trust and held key are checked (before stdin is read), one password-only SSH login (no public key, no keyboard-interactive, one prompt) appends the held public key to `~/.ssh/authorized_keys` unless the same key type and blob is already there (`~/.ssh` 0700, file 0600, other entries kept). The password reaches ssh only through a one-shot askpass socket; never argv, env, files, logs or the PTY. Receipt `aiterm.remote-key-authorization.v1` `{ref, result: AUTHORIZED | ALREADY_AUTHORIZED}`; failures `PASSWORD_REJECTED`, `PASSWORD_AUTH_DISABLED`, `PASSWORD_INVALID`, `AUTHORIZED_KEYS_WRITE_FAILED` and the existing trust/key/network codes.
  - `aiterm-remote-terminal provision --ref R` (macOS arm64/x86_64): over the binding's trusted key SSH and before any terminal MCP exists, the terminal downloads this version's runtime from the GitHub Release (official Node, the published aiterm-mcp, and a tmux with its libraries linked in), checks its sha256, stages and smokes it, then makes it `~/.aiterm/runtime/current` (the previous one stays as `previous`; running seats and tmux servers are untouched). No Homebrew, npm, Node, tmux, password or sudo on the terminal. Receipt `aiterm.remote-provision.v1` `{ref, result: PROVISIONED | ALREADY_CURRENT, version}`. Remote POSIX commands now put that runtime first on PATH. The release workflow `runtime.yml` builds and attaches the assets on the macOS runner.
  - `remote_terminal_command` takes `path_status` and `make_dir` with an absolute `path` -> `{op, exists, directory, writable}`; `writable` is a real create-and-remove probe. Permission refusals (macOS privacy consent, ACL or POSIX, not told apart) answer `FOLDER_NOT_PERMITTED`, and a missing folder under an unreadable parent is not reported as missing. Needs this release on the terminal (`REMOTE_AITERM_TOO_OLD` otherwise).
- SSH "Connection refused" now answers `CONNECTION_REFUSED` instead of `UNREACHABLE` (evidence only: SSH may be off on the terminal). `trust-confirm` answers `UNREACHABLE` when the scan returns no host key at all (an asleep Mac is not another machine); keys without the confirmed fingerprint stay `HOST_KEY_FINGERPRINT_MISMATCH`.
- `agent_models` for claude-code returns the same list on every call. Claude Code keeps its served-catalog switch in the configuration root's shared global config, and seats or logins sharing that root rewrote it, so the list flipped between 5 and 14 models (Fable 5.2 missing at random). The catalog now runs in its own root per configuration root that only the catalog writes, holding only the root's access token (no refresh token, so the root's login is never rotated from there), and repeats until two runs agree while that root is cold (docs/architecture/harness-contracts.md C1-C4). Roots whose credentials are not a file (macOS Keychain), token/API-key environments and near-expiry tokens run on the root as before. New optional `configuration_root` (claude-code only, accepted like `agent_launch`; otherwise `AGENT_CONFIGURATION_ROOT_REJECTED`) reads the list of the account a seat is launched on.

## [0.68.1] - 2026-11-09

- Seat activity (`readSeatTurns`): a fresh Claude seat that has never been busy and has no recorded turn or completion, such as a no-prompt launch after a harness switch, now reads `idle` after the usual 250 ms settle. Before, its ready composer had no completed-progress line ("✻ Cooked for 12s"), so the reading stayed unknown until the first input and after-turn work never started. Once the seat has a recorded turn or completion, the completed-progress line is still required.

## [0.68.0] - 2026-11-09

- `state-compat.json` (schema `aiterm.state-compat.v1`, in the npm package) states which saved-state formats this release reads, writes and would reset, per store under the state volume (docs/architecture/runtime-adoption.md "State volume declaration"). A body installer uses it instead of version or closure equality, so an upgrade keeps saved seats. This release reads and writes `v1` for the whole `aiterm-mcp-<uid>` state root, maps 0.63.17-0.67.0 to `v1`, and resets nothing. No state format changes; going back to 0.67.0 needs nothing.

## [0.67.0] - 2026-11-09

- Terminals without a native key (docs/architecture/remote-terminal.md R13). `aiterm-remote-terminal register --host H --user U --port P` creates a keyless binding with Aiterm's own empty known_hosts (`~/.config/aiterm/known_hosts.d/<ref>`; trust via `trust-confirm`). `aiterm-remote-terminal credential-load --ref R --terminal-id ID --handle UUID --revision N --purpose ssh-key` takes the resolved OpenSSH private key only on stdin and holds it in a private per-terminal ssh-agent (memory only); the receipt carries metadata only. The terminal value then carries `credential: {handle, revision}` instead of `credentialRevision`; Aiterm checks the loaded handle and revision (`CREDENTIAL_NOT_LOADED`, `CREDENTIAL_REVISION_STALE`, `CREDENTIAL_REQUIRED`). `sudoCredential` is accepted and kept as a handle only. The agent is removed when no seat of that terminal remains.

## [0.66.0] - 2026-11-09

- One launch path for seats on another computer (Owner ruling; docs/architecture/remote-terminal.md). `agent_launch`, `claude_agent`, `codex_agent` and `grok_agent` take `terminal: {ref, target:{host,user,port}, trustRevision, credentialRevision}` (the value BellTeam terminals hands over, unchanged) and `cwd` (the project folder on that terminal, required). Omitted = local, as before. The value is checked against the Aiterm-held binding and its revisions; a malformed value, a missing or relative `cwd`, or `terminal` together with `remote` answers `TERMINAL_INVALID` with a plain message. First scope `claude-code`; other harnesses answer `TERMINAL_HARNESS_UNSUPPORTED`.
- After a terminal launch every call is the same as for a local seat, by `session_id` alone: `pty_send`, `pty_observe`, `pty_read`, `pty_key`, `claude_turn`, `pty_close` and the execution `agent_stop` are routed to the terminal from `<state root>/terminal-seats.json`. Receipts' `wait_process` runs as returned. New `aiterm-transcript-read --session S [--cursor-session ID --offset N] [--max-bytes N]` reads the native Claude transcript for local and terminal seats alike.
- Terminal SSH uses only the binding: `-F /dev/null`, its known_hosts with strict checking, its key file, its own ControlMaster. Private values (`env_vars` values from this process, and every `mcp_config` header value, replaced by `${AITERM_MCP_HEADER_n}`) travel only on the encrypted stdin line to the terminal's `aiterm-mcp --private-env-stdin`; none is written to a config file, argv, PTY or log.
- Seats' BellTeam MCP returns through a reverse forward held by one Aiterm process per terminal (`ssh -R 127.0.0.1:P:127.0.0.1:<BELLTEAM_REMOTE_SEAT_PORT, default 4182>`, lock in the state root). P is recorded in the binding and reused on reconnect; seat URLs under `/api/seat-mcp` are rewritten to `http://127.0.0.1:P`.
- `agent_launch` now accepts `append_system_prompt` and `mcp_config` for `claude-code` (they were silently dropped before; only `claude_agent` took them). Terminal Claude launches call the terminal's `claude_agent`, so terminals on 0.65.x apply both.

## [0.65.1] - 2026-11-09

- `aiterm-remote-terminal`: the `ready` event now reaches the caller; 0.65.0 emitted it before the listener was attached.

## [0.65.0] - 2026-11-09

- Bound remote terminal (`aiterm-remote-terminal`, docs/architecture/remote-terminal.md), first for macOS + Claude Code. One UID-private process per connection holds an Aiterm-held binding (`register`: target, existing key, known_hosts, host-key alias) and returns only public revisions (`status --ref`). `remote_terminal_open` checks the target and both revisions, loads the key into a per-connection private ssh-agent, connects with `ssh -F /dev/null`, strict host checking against the bound known_hosts, and sends private env values on the encrypted stdin. Then `remote_terminal_call` (seat tools, results unchanged), `remote_terminal_wait` (the terminal's `aiterm-wait`), `remote_terminal_transcript_read` (Claude JSONL lines only through the latest completed turn), `remote_terminal_command` (`claude --version`, official install, `claude update`), events `aiterm/remote-terminal-event` (`ready`/`lost`/`closed`). Host-key changes answer `HOST_KEY_MISMATCH` with "confirm the new host key"; `trust-confirm` writes a scanned key only when it equals the confirmed fingerprint.
- `aiterm-mcp --private-env-stdin` reads one private env line before MCP; those values reach a launch through `env_vars` and never enter `process.env`.
- POSIX launches no longer type inherited env values into the pane: they are written to a 0600 file that the launch line sources and deletes, so the pane log and screen keep only its path. Windows launches are unchanged.
- Claude `agent_launch` accepts `append_system_prompt` and `mcp_config`; both are kept in Aiterm's own state and passed as `--append-system-prompt-file` / `--mcp-config`, never written to the project or home config. Write secrets in `mcp_config` as `${ENV}` names.
- A missing or non-directory `cwd` is refused as `CWD_UNAVAILABLE:` before a session is created.
- A `tmux -V` start that fails for lack of memory or processes, or is killed by a signal, now answers `PTY_START_FAILED:` and is no longer recorded or reported as `AITERM.PTY_DEPENDENCY_UNAVAILABLE` (seen when the host ran out of memory on 2026-11-09).
- The Claude Stop hook records `transcript_path` and `transcript_offset` (end of the last complete line) in its `agent_done` event.

## [0.64.2] - 2026-11-08

- Claude wait (`observeAgentDone` / `aiterm-wait`): a transcript API-error record whose CLI `error` field is `rate_limit` (for example the Fable limit record with no `apiErrorStatus`) is now `failure.category: "rate_limited"`, whatever its text. When Stop still fires, the wait looks at the turn's last assistant record up to the Stop time and returns that error instead of `done`. The hibernate exception for a rate-limited turn reads the same category.

## [0.64.1] - 2026-11-08

- Seat turn (`readSeatTurns`, Claude/Grok/Cursor/Antigravity seats): a seat whose current launch has shown neither busy nor any completed turn now reports `{state: "idle"}` once its pane stays ready for 250 ms, instead of `turn: null` until its first turn. Once a span or a turn end was recorded, an unreadable turn end still reports null. Codex seats are unchanged.

## [0.64.0] - 2026-11-08

- Per-seat Claude configuration roots (hosts with several Claude accounts). `agent_launch` (claude-code) and `claude_agent` accept `configuration_root`: the default root (`~/.claude`; the seat then runs with `CLAUDE_CONFIG_DIR` unset) or a directory directly under a parent listed in `AITERM_CLAUDE_CONFIG_ROOTS` (path-delimited) of the MCP process. The seat runs with that `CLAUDE_CONFIG_DIR`, and the resume recipe keeps it. Any other path, another harness, or `env_vars` containing `CLAUDE_CONFIG_DIR` together with it answer `AGENT_CONFIGURATION_ROOT_REJECTED` before a seat is created. `AITERM_CLAUDE_CONFIG_ROOTS` never reaches a seat's environment, so a seat's own Aiterm can use only the default root.
- Resuming a hibernated Claude seat (`session_name`, optionally `require_existing_resume`) with a different `configuration_root` keeps the same conversation under the new root when `<root>/projects/<cwd slug>/<vendor_session_id>.jsonl` exists there. Otherwise it answers `AGENT_RESUME_UNAVAILABLE` (resume-only) or `AGENT_RESUME_CONFLICT`, and nothing starts. All other settings must still match the saved recipe.
- `agent_auth` (claude-code) accepts `configuration_root` for start, status, respond and cancel. Login and status run under that root. A session started under one root refuses another root. An `authenticated` result carries `account_label`: the e-mail from `claude auth status --json`, display text only, or null.
- `pty_close` takes `hibernate: true` for Claude and Codex agent seats. It stops the seat now through the idle clock's stopping → hibernated lifecycle, keeps the conversation and resume recipe, and returns outcome `hibernated`. The next `agent_launch` with that `session_name` resumes it. A running turn, unfinished turn end, post-startup child processes or pending child deliveries answer `AGENT_BUSY: <reason>` and leave the seat as it was. Other cases answer `AGENT_HIBERNATE_UNAVAILABLE: <reason>`. A Claude turn that ended on a rate limit counts as ended at that transcript error, even while the CLI waits in its limit footer or menu, and the saved recipe is used. The idle clock itself is unchanged.
- A Claude transcript error "You've hit your <word> limit" (for example weekly) is `failure.category: rate_limited` even without HTTP 429.

## [0.63.18] - 2026-11-08

- `pty_read(agent_transcript:true, input_id)` reads the Claude answer of the input that `pty_send` returned in its dispatch receipt. It selects that input's `agent_done` and does not refuse because a later turn is active, so a reply typed right after a turn ends no longer breaks the read of the previous answer. The answer is returned only while the per-launch result file still holds that event's digest and bytes. No completion yet answers `AITERM_TRANSCRIPT_INPUT_PENDING`; a result already replaced by a later turn answers `AITERM_TRANSCRIPT_INPUT_REPLACED`. `input_id` with a non-Claude session or with `operation_id` is an argument error. structuredContent is unchanged.
- Transcript read errors now start with a code token, rendered as `aiterm: <CODE>: <text>`: `TRANSCRIPT_TURN_ACTIVE` (an unbound Claude read while a turn is active), `TRANSCRIPT_UNAVAILABLE`, `TRANSCRIPT_NOT_FOUND` and `TRANSCRIPT_RESULT_MISMATCH`. Match the token, not the text.
- The macOS CI job removes Aiterm test tmux servers left by a cancelled or timed-out job before and after it runs.

## [0.63.17] - 2026-11-08

- A managed seat whose native terminal vanished while its records survived (for example after a container restart emptied tmux) is no longer refused with `AGENT_RESUME_UNCONFIRMED: 作成したnative端末が置き換わっています。` on every send. When the native list is known and the seat has no lifecycle or pending resume, an ordinary `pty_send`/dispatch records the existing `origin:restart` hibernation and cold-resumes the same Claude or Codex conversation, then delivers the body. A seat that cannot be resumed (other harnesses, missing vendor conversation, recipe or proof) answers `AGENT_SESSION_REQUIRED` with nothing sent and its records unchanged, so a fresh `agent_launch` under the same name reaches it. Unknown native state and live natives keep their existing checks.
- Add an opt-in runtime generation lifecycle for hosts that update Aiterm without restarting their body or seats. `execution-native-server.js --mode mcp --runtime-adoption standby|active --runtime-generation <id> --runtime-scope <id>` registers a host-only `runtime_adoption` tool (prepare/activate/status/retire, `aiterm.runtime-adoption.v1`). Standby refuses ordinary tools and starts no parent-delivery recovery; activate writes a durable record under `<state-root>/runtime-adoption/` before acknowledging; retire waits for running tool handlers and the parent-delivery manager close and never stops native seats. The package ships `runtime-overlap.json` (`aiterm.runtime-overlap.v1`) declaring the store formats it reads and writes, so a host can require overlap with every live generation. Default startup and the public tool list are unchanged.
- Setup now treats an updater-installed immutable installation capsule (`aiterm-capsule.json`, `aiterm.installation-capsule.v1`, listing `index.js`/`execution-native-server.js`) with the same Node as Aiterm's own registration, directly or behind `mcp-lazy`, and leaves it with its timeout/env fields in place. Unknown scripts and standby or hook-mode arguments are never treated as equivalent.
- Allow ten seconds by default for Windows process birth reads, preserving explicit caller deadlines, so PowerShell startup under load does not exhaust the former one-second budget. Created-native verification reports unreadable birth identities separately from a proven target replacement; neither sends input to an unproven target, and a later operation can read the original target afresh.
- Restore same-process exclusion for managed-agent native mutations (force `pty_send`, `pty_key`, approval respond): while another input owner in the same process holds the seat (idle inspection or a send), the operation is refused with the existing `AGENT_RESUME_UNCONFIRMED` text instead of taking over the owner. The 0.63.12 file-lock removal had dropped this refusal along with the cross-process lock. A verified creation/resume of a new native is not blocked by an older generation's owner. Cross-process serialization stays the caller's responsibility (0.63.12). Tests whose contract changed in 0.63.12/0.63.15 are updated.

## [0.63.16] - 2026-11-07

- `agent_configure` on a seat whose turn is running now refuses at once with the existing not-ready error instead of rechecking for 30 seconds (ADR 0120 amendment). The recheck protected nothing and held callers that configure before delivering input. Deferred settings are re-requested by the caller after the turn ends; the Codex goal pause / turn-end wait of ADR 0137 is kept because it orders the deferred setting before the goal's next turn.
- `agent_configure` no longer types `/model` into a Codex seat whose turn is still running while it streams a reply without the busy line. The in-lock readiness check now uses the same native evidence as send (ADR 0101: last rollout boundary is `task_started` and the process is alive) and returns the existing not-ready refusal after the existing 30-second recheck. Public schemas, refusal text and timing for idle or busy-line seats are unchanged.

## [0.63.15] - 2026-11-07

- Accept readiness after consecutive idle observations span the existing five-second stabilization window, with at least two positive frames. Fast reads retain the eleven-sample path; slow reads no longer exhaust the deadline solely while collecting eleven frames. Non-idle and lost settled evidence reset the window; existing deadlines, modal/native checks and settled-turn shortcut remain unchanged. No caller/schema change or RPC-timeout extension.

## [0.63.14] - 2026-11-07

- Give Codex conversation resume a 50-second default readiness budget so redraw and stable-sample checks have time to complete after partial history rendering. Explicit deadlines, native/conversation checks and ordinary dispatch defaults are preserved. Eligible failed-native recovery uses the same budget; no caller schema or replay behavior changes.

## [0.63.13] - 2026-11-07

- Report current parent activity for Claude Code, Grok, Cursor and Antigravity through existing seat-turn metadata. Live original-pane observations retain opaque managed span identity/start through unchanged waits and absorbed input; unsupported tracking fields remain null. Settled native parent completion returns idle, ambiguous evidence remains unavailable. Codex tracking and waiters are unchanged.

## [0.63.12] - 2026-11-07

- Remove filesystem input locks and the legacy socket/log-directory readiness predicate from managed-agent send and fresh-launch admission. Keep process-local order, current launch/native identity and stable TUI readiness checks. Independent local MCP and remote callers now serialize the same agent seat themselves; ordinary PTY/shell and standalone auth/approval file exclusion remain unchanged.
- Distinguish pre-input native absence (`AGENT_INPUT_TARGET_UNAVAILABLE`) from an actual TUI readiness refusal (`AGENT_INPUT_NOT_READY`) in error text. Public schemas/options are unchanged; these labels do not retrospectively identify older generic failures or prove vendor acceptance.

## [0.63.11] - 2026-11-06

- Let any MCP client opt into existing host-controller routing with the initialize experimental capability `io.github.kitepon/aiterm-mcp/host-controller: {}`. The exact `bellteam` client name remains a backward-compatible alias; undeclared clients retain ordinary direct routing.
- Use the initialized controller name for interim/follow metadata opt-in, with a generic fallback and the existing `BellTeam` marker retained for compatibility. This is routing identity, not authentication; all generation/source/effect guards and resume-only wire contracts remain unchanged.

## [0.63.10] - 2026-11-06

- Resume a killed working Codex conversation whose native metadata has not yet bound its vendor ID, using only its unique launch-marked, cwd-matching, non-fork, complete retained root rollout and same-turn settings.
- Preserve explicitly recorded vendor-default effort as unspecified, instead of guessing an effort or refusing all default-effort conversations. Retain the model, same-conversation proof, native absence and configuration guards. Mixed, partial or missing evidence remains unavailable.
- This extends private resume recipe/template records with an optional vendor-default origin. Use 0.63.10 or later for those records; older versions do not support them. Retained configuration reads are bounded to 16 MiB; larger roots remain unavailable.

## [0.63.9] - 2026-11-06

- Let resume-only launch reconnect a saved working Claude/Codex conversation after confirmed native-session loss. Refresh the existing saved configuration, preserve same-conversation proof, and never replay the old input or fall through to fresh launch.
- Retain the existing idle-hibernation path and typed unavailable refusal for missing vendor IDs, live native sessions, or mismatched settings.
- Restart-created hibernated records carry an explicit `origin:restart` variant without fabricated old process identities. Older 0.63.8 cannot read this variant; do not downgrade an affected session as a recovery action. Keep its source/state and use 0.63.9 or later.

## [0.63.8] - 2026-11-06

- Add optional local `agent_launch(require_existing_resume:true)` admission under the existing send lock. Missing, invalid or unsupported saved resume targets cannot fall through to fresh creation.
- Return typed resume-unavailable metadata without changing ordinary launch success receipts; capability-aware callers can avoid automatic fresh fallback.

## [0.63.7] - 2026-11-03

- Preserve capacity, usage-limit and transient failure classifications through wait, steer and parent delivery without treating an error as permission to replay input. Claude dispatches retain an input ID and the pre-submit transcript boundary so failures written before the waiter starts are observed. Bound waiters reject another input's completion; legacy outcomes and exit codes are unchanged.

## [0.63.6] - 2026-11-03

- Make the existing read-only diagnostics PTY probe finite and socket-exact: share a 5000 ms subprocess budget across backend resolution and one listing, and stop treating broad connection errors as absence. Opt-in `format:"v2"` adds safe PTY reason codes and the timeout budget; default v1 fields and the parent-hook text stay unchanged. No PTY warming or provider calls.

## [0.63.5] - 2026-11-03

- Add opt-in request-bound `agent_configure` receipts and read-only reconciliation. Persist the original UUID, expected launch and normalized settings digest before native input; never reapply an existing ID. Missing, corrupt or unfinished records remain unknown. Native issuance stays `later_effect: unconfirmed` even after a successful handler; current settings inspection remains unsupported. Durable tracked apply is POSIX-only; existing configuration remains available on Windows.
- Keep legacy configure results unchanged and describe their existing typed errors in the output schema so SDK validation can retain them. Tracked remote forwarding is refused before connection because old servers may strip the new fields.

## [0.63.3] - 2026-11-03

### Fixed
- Execute the offline resume CLI through the ordinary npm bin symlink as well as its direct script path.
- Recover published failed Linux Codex resumes on the next ordinary send or same-name launch. Revalidate the live conversation, native birth, empty composer and saved settings, or create a new native for the same vendor conversation when the old native is known absent. Preserve failed history and never replay a previous request.
- Restore mismatched model and effort with confirmed native goal protection. Reject unavailable goal reads before settings or input; keep the ordinary configure contract unchanged.
- Preserve the first safely recorded resume failure without storing input, raw exceptions or credentials.

### Added
- Add the Linux-only `aiterm-resume-state` offline checkpoint/restore CLI with bounded original record bytes, strict session/launch/digest binding and resumable exact-byte restore. The caller must stop all source writers, prevent restart, persist the state base from the first supported runtime, and restore under startup admission before normal bootstrap. Existing tmpfs state lost during the first upgrade cannot be recovered by this CLI.

### Changed
- Separate metadata reading, PTY display, model UI, remote input contracts and parent-delivery records into their owning modules while preserving public contracts. Steer remains a separately released dependency.

### Upgrade and rollback
- Checkpoint preservation is opt-in through the documented offline supply contract. A successful snapshot is not proof that the source runtime stopped. Do not replay a restore input after ordinary bootstrap.
- Older versions do not understand the new recovery and restore records. Do not downgrade a recovered or restored state directory in place; use a separately retained compatible state and vendor conversation backup, or the ordinary explicitly chosen state reset. Published failed records are never converted to successful records.

## [0.63.2] - 2026-11-02

### Fixed
- Accept a resumed Codex turn that is already running only when the saved conversation, a new native turn boundary and the live launch identity agree. Keep uncertain resumes blocked without resending input.
- Return typed `aiterm.agent-resume-error.v1` failures with the current request's input status, so consumers do not classify resume failures by parsing error text.
- Preserve safe OS failure details for native process reads, distinguishing timeouts, buffer limits and child exit failures without exposing command arguments or raw output.

## [0.63.1] - 2026-11-02

### Added
- Add `npm run test:dev` and a Testgate wrapper declaration for development test selection while preserving the Windows test runner and the full `npm test` entry.

### Fixed
- Preserve printed output and correlated completion marks when ConPTY emits carriage return followed by cursor visibility controls.
- Keep native Windows Codex catalog fixtures until the test run ends so per-test cleanup does not race executable handle release after session shutdown.

## [0.63.0] - 2026-11-01

- Preserve Windows registry protection before native identity checks, batch exact process births, and confirm native shutdown before cleaning a closed seat.
### Added
- Hibernate managed Claude and Codex conversations after 30 idle minutes on Linux, macOS and Windows; resume the same vendor conversation and saved settings on the next send. Preserve logical listings and explicit environment values while dormant.
- Add `aiterm-idle-check` and native per-launch sleep clocks. Keep active turns, approvals, attachments, pending deliveries, working descendants and unconfirmed generations alive; exclude unverified harnesses and mounted execution graphs.
- Bind launch, resume, input and close to the actual native creation identity and preserve predecessor history and uncertain effects without replay.

### Fixed
- Pause an active Codex v1 goal for session configuration, wait for its native turn end, and restore the owned pause while reporting partial or uncertain failures.
- Preserve Claude configuration selection across resume and refuse onboarding screens as composer readiness.
- Preserve unset Windows environment values, use exact session targets for native close, and retain literal POSIX environment values ending in a semicolon.
- Read the explicit `Fast off` preview in Codex 0.162 and distinguish Claude's native macOS keep-awake helper from user work.

## [0.62.6] - 2026-11-01

### Fixed
- Correlate Grok input with its accepted native turn when the preceding turn ends during submission; never substitute the preceding completion or resend the input.
- Preserve `STEER_NOT_QUEUED` / `STEER_STILL_QUEUED` errors with typed unknown-effect receipts and a launch-bound Grok observation handle when available.

## [0.62.5] - 2026-11-01

### Added
- Include the managed `launch_id` snapshot in structured `pty_list` results; older remote results without the field remain valid.

### Fixed
- Reject psmux command errors after successful authentication and stop without resending partially delivered input.
- Keep input admission independent of unrelated activity-capture failures while retaining native ownership and readiness checks.
- Reject readiness or steer admission when a screen or transcript read finishes after a positive readiness deadline.
- Reject queued agent operations if the session was recreated while they waited, before they can act on the replacement launch.
- Keep Windows test temp directories until the preloaded runner finishes so another MSYS process cannot retain a deleted `/tmp` mount.
- Keep native Windows harness startup distinct from confirmed exit using a launch-bound shell return record, while retaining readiness deadlines and checks before input.
- Bind each new shell completion mark to its submission so a delayed earlier mark cannot complete a newer command or remove its pending mark.
- Recognize an explicitly configured native harness executable by its full process path, including renamed Windows binaries, instead of reporting it exited.
- Keep a read with an empty pending output stream unconfirmed instead of completing from a stale shell name; late output remains observable within the existing deadline.
- Avoid repeating native seat observation when selecting the Goal adapter; retain all adapter binding and readback checks.

## [0.62.4] - 2026-11-01

### Fixed
- Recognize the Codex `Fast` status footer after its header scrolls away, retaining dialog guards and keeping the footer outside Goal composer text.

## [0.62.3] - 2026-10-31

### Fixed
- Give Antigravity authentication a 120×60 terminal so the official OAuth code field remains visible without manual pager keys.

## [0.62.2] - 2026-10-30

### Fixed
- Report Antigravity's native OAuth `invalid_grant` rejection as failed instead of waiting indefinitely, without exposing native error text or retrying the code.

## [0.62.1] - 2026-10-30

### Fixed
- Find the runnable Throughline npm shim on Windows when PATH discovery lists its extensionless shell wrapper first. Preserve rejection of an invalid explicit `THROUGHLINE_BIN`.
- Stop Antigravity's wrapped OAuth URL at its native blank-line boundary so pager footer text cannot alter the authorization state.

## [0.62.0] - 2026-10-30

### Added
- Add Google Antigravity CLI as the fifth native harness (`antigravity-cli`), with live model catalog, official authentication UI, same-conversation configuration, correlated TUI completion, and standard PTY lifecycle. Preserve existing harness IDs and tools.

### Fixed
- Start the requested POSIX pane shell independently of a service account's non-login default shell, preserving caller environment isolation.
- Accept an empty MCP configuration file as a new registration while continuing to reject malformed nonempty JSON without overwriting it.

## [0.61.24] - 2026-10-28

### Fixed
- Preserve Codex’s actual reasoning effort when changing only the model; reject unreadable or unsupported current effort and require a matching model/effort notice.

## [0.61.23] - 2026-10-28

- Recognize native Codex model display names containing spaces in long-lived status footers, keeping input readiness after the launch header scrolls away while preserving busy, modal, and unknown-screen boundaries.

## [0.61.22] - 2026-10-28

- Resolve Codex model picker labels through the native model catalog when display names differ from model IDs, including names containing spaces. Keep exact row matching and reject ambiguous labels without choosing another model.
- Resolve Claude catalog aliases and custom IDs through their native display names instead of choosing the first model in a family; require exact Cursor base IDs and their supported effort variants. Preserve Grok's exact native-ID controls.
- Require a fresh Codex model-change notice matching the requested model and effort. Return typed configuration errors for all four harnesses, distinguishing requests refused before a change from possibly applied or partially applied changes, without retrying them.

## [0.61.21] - 2026-10-26

- Distinguish tmux PTY EOF from a confirmed authentication process exit: observe missing exit status/signal for a bounded interval, preserve signals and nonzero exits as failures, and reject replaced generations without restarting login.
- Re-read the current Grok rate-limit panel once after an error event when waiting; preserve ordinary errors, one-shot reads, new turns and closed launches without replaying input.
- Observe authorization-code redraws for up to three seconds after a single native submission. Preserve unknown outcomes at the deadline or on generation replacement, without resubmitting or claiming authentication success.
- Recognize a current Cursor `prepaid_balance_exhausted` provider refusal without a new transcript user record as typed error only from a complete current error JSON object. Quoted diagnostic codes, malformed JSON, resumed composers and Codex 429 retries remain nonterminal; do not retry, close, or change credentials.

## [0.61.20] - 2026-10-26

- Clear an existing UserPaused/Idle Grok goal on the original worker through one user-origin native command, with fresh durable acknowledgement and authoritative no-goal readback. Refuse busy input, drafts and replaced bindings; preserve unknown effects without retry.

### Added

- Add Linux Grok current-session binding and fresh idle-composer goal inspection. Keep the persisted native snapshot separate from current_status, reject replaced goals and busy minimal-view commands before input, and leave unverified mutations unsupported.
- Inspect live fullscreen Grok Goal detail on the original worker without queuing a slash command or stopping it. Validate the current hit target and modal before each input; keep rounded display values distinct from exact native fields.

- Native Claude Code goal inspection uses a fresh dialog on the original live TUI and native attachments; v2 preserves Claude native data and clear/achievement history without invented Codex accounting. Codex v1 remains supported. Claude clear preserves the current turn and confirms fresh native empty/cleared state; objective creation/editing use the same CLI with exact native readback and per-field constraints; pause/resume remain unsupported.
- Recognize the current official Claude PKCE authorization URL without exposing callback codes or tokens.

- `agent_goal` reads and manages the real Codex thread goal through an existing native control socket. Operations bind the original session/launch generation, require host-established user provenance for changes, and distinguish acknowledged changes, readback, and an unknown result without retrying. Cursor adapters report explicit unsupported status; missing native connections report unavailable.

- Goal results expose optional field capabilities. Ordinary embedded Codex supports budget-only edits through the official service; unsupported objective or mixed edits issue no mutation.

- Ordinary Codex objective-only edits use its native editor with literal reserved/multiline input, draft preservation, and fresh readback on proven no-submission refusals. Field capabilities distinguish independent fields from combined edits; file-backed objectives and combined edits remain disabled.

- Ordinary Codex creates literal goals through its existing CLI with bounded ordered paste input and complete native readback. Reserved controls and budget-bearing creation are explicitly unsupported before any goal is issued; existing goals and drafts are preserved.

### Fixed

- Goal TUI input requires original foreground process-group ownership and explicit raw/no-echo TTY state at each input boundary. Invalid ownership refuses before any input; loss after input preserves unknown results without terminal recovery or replay.
- Goal creation requires its requested active status to match the native readback; concurrent native status changes retain the observed state and an unknown result.
- Explicit whole-application goal stops wait only for selected descendants, so one native timeout does not delay independent roots. Ordinary interruption and partial goal receipts remain unchanged.

## [0.61.19] - 2026-10-26

- Fix native Windows shell selection for current Git Bash prompts wrapped across pane columns, preserving unknown and historical prompt boundaries. Both ordinary and marked literal multiline sends retain the correct shell syntax.

- Preserve typed Claude authentication preflight failures in ordinary MCP launch errors, distinguishing not authenticated, unconfirmed status and timeout without exposing the native status body or creating a session.

## [0.61.18] - 2026-10-25

- Fix CURRENT-MENU-1: parse the current Claude auth phase, choices, cursor and occupied code field together; navigation consumes that same parse and rejects stale menus before keys.

- Add typed native auth stages and generation-bound `agent_auth respond`; keep existing receipt fields. Authorization codes bypass lastcmd, normal turns and pane logs. Legacy launch UUIDs remain missing rather than synthesized.
- Distinguish explicit Claude code/choice prompts, official device/browser stages, and unavailable input. Windows secret input remains unavailable until foreground ownership is accepted.

## [0.61.17] - 2026-10-24

### Changed

- Ordinary MCP delivery and parent-return hooks no longer enter the shared execution tracking dispatcher, participant enrollment or writer mutex. The legacy native MCP entry provides the standard delivery handlers plus direct leaf-first stop; hosts must remove mandatory ExecutionBridge registration.
- Stop forwarding reads existing agent parent relationships and sends normal interruption keys without shared graph access or writes. A lineage read failure still forwards the explicit root command. Native hook setup migrates back to the standard parent hook scripts.

## [0.61.16] - 2026-10-24

### Fixed

- Registration and returned launch/send receipt binding perform asynchronous native observation outside the shared metadata mutex. Registration rechecks current admission before adding its record; receipt binding rechecks the exact original issued slot before accepting it. Slow observation no longer blocks unrelated room targets, and uncertain actions remain unreplayed.

## [0.61.15] - 2026-10-24

### Fixed

- Completion checks observe the original request boundary outside the shared metadata mutex, then revalidate the unchanged original record and all uncertainty/slot gates before committing. Slow transcript/native completion observation no longer blocks unrelated admission; unknown sends are never reconciled or replayed.

## [0.61.14] - 2026-10-24

### Fixed

- Native execution participants retain their verified current-process identity instead of spawning another OS identity probe at every scope check. Foreign process, multiplexer, source/target generation and participant checks remain fresh. This reduces admission overhead; it does not reconcile unknown sends or establish recovery from a production mutex timeout.

## [0.61.13] - 2026-10-24

### Validation scope

- Linux full validation passed (1591 passed, 46 skipped, 0 failed). The affected readiness and input paths passed the hosted macOS gate (196 passed, 0 skipped, 0 failed). Windows initially reported 114 passed, 49 skipped and 23 fixture failures: persistent fake CLI shells used sh while their screen renderer emitted PowerShell. Correcting only the Windows fixture shell left product runtime unchanged; all three affected files then passed (62 passed, 9 skipped, 0 failed), retaining the other successful Windows files. POSIX-only native fixtures remain skipped on Windows; this is not native Windows execution-checkpoint acceptance. Fixtures use isolated substitutes without production seats or delivery replay.

### Fixed

- Ordinary agent input that has not yet been issued can select the existing steer path when a live busy turn becomes visible during readiness waiting. It stays in the original request and per-session send lock; no native input is retried.
- Agent sends reject a confirmed exited harness before readiness waiting, recheck the captured generation and harness while preparing, and check again before paste and Enter. Exit after paste retains a possible effect and prevents replay.

### Tests

- Controlled native fixtures cover readiness-to-busy selection, initial busy input, startup and modal boundaries, exit before and during preparation, stop, source/target replacement, unrelated unknown slots, and exit between paste and Enter. Historical screen samples missing from reported deliveries are not reconstructed from these fixtures.

## [0.61.12] - 2026-10-24

### Validation scope

- Linux full validation passed (1579 passed, 46 skipped, 0 failed). The affected native execution path passed its focused macOS gate (110 passed, 0 failed). The same focused gate on hosted Windows passed 23 tests and skipped 87 POSIX-only cases; this patch does not enable POSIX execution checkpoints on Windows or replace the Windows full acceptance recorded for 0.61.11. All fixtures use isolated metadata and CLI substitutes, without production seats or delivery replay.

### Fixed

- A newly connected participant in the opt-in POSIX native execution entry waits within the existing bounded metadata admission before committing its declared roles for its first asynchronous request. Previously, deferred enrollment tried a synchronous lock first and could return `EXECUTION_BUSY` while a concurrent metadata writer was about to finish. Scope and actor checks, synchronous refusal, removed-registration refusal and immediate-stop snapshots are preserved; no input or failed request is replayed.

### Tests

- Isolated cold-participant fixtures cover dispatch under a held writer, read-only registration, concurrent first requests, scope or actor changes while waiting, and refusal after registration removal. These reproduce and repair the product defect without assigning a cause to historical deliveries whose original native receipt was not retained.

## [0.61.11] - 2026-10-24

### Validation scope

- Windows native full validation passed (908 passed, 709 skipped, 0 failed) on GitHub-hosted Windows 2022, Node 22 and psmux 3.3.8. Linux full validation passed (1574 passed, 46 skipped, 0 failed); macOS acceptance combines its previously passing full suite with the subsequent launch and shell-runtime focused gates. Validation uses isolated CLI fixtures; commercial image and real CLI acceptance remain separate.

### Fixed

- Shell dialect selection, current prompt reconciliation and encoding share one runtime entry for ordinary and marked sends. A stale psmux PowerShell report no longer sends PowerShell syntax into a current Git Bash prompt; raw input and TUI pastes remain literal.

- Windows agent launches use the existing native PowerShell 7 launch adaptation for all harnesses. One shared argv construction feeds POSIX quoting and Windows native invocation; accepted shebang wrappers run through noninteractive Git Bash in the same pane. Startup commands no longer depend on the interactive MSYS bash console input loop. The original text limit is checked before the existing ASCII Base64 adaptation; TUI bodies remain literal.
- Native Windows panes retain runtime additions to the caller PATH instead of replacing them with registry PATH. Explicit PATH entries keep precedence.
- Non-raw PowerShell shell submissions establish UTF-8 input, output and native pipeline encoding in the submitted script, including single-line commands. Profiles, psmux interactive initialization, deferred Enter and raw PTY input retain their existing behavior.
- Agent composer pastes retain their sanitized literal text even when the native foreground query still reports a startup shell. Shell encoding is limited to shell submissions.
- Agent launch commands for Aiterm-owned bash panes are submitted as one physical line through the existing POSIX multiline adaptation, instead of one interactive line per embedded newline joined by continuation prompts. Argument bytes, lineage, metadata, native admission and receipts are unchanged, and the agent composer body remains literal.

### Tests

- Real Windows Bash panes retain literal multiline file bytes and correct completion for ordinary and marked sends even when the backend foreground report is deliberately replaced with `pwsh`. Native argv fixtures also verify the received read-only sandbox pair without relying on the startup command echo.

- POSIX-only native test teardown also stays skipped on Windows. A file-level hook previously reached the psmux `tmux.exe` alias and stopped other fixture namespaces even when every test case was skipped. A native canary regression covers this boundary.
- Argument fixtures wait for their final output marker within the existing deadline. Nested lineage assertions inspect child output instead of shell echo.
- The portable-context fake TUI counts a bracketed multiline paste and its submit Enter as one input.
- A bash round-trip check and a native launch regression compare the argv bytes a fake CLI received, through the CLI's own file, for quotes, backslashes, history characters, percent signs, Japanese text and newlines.

## [0.61.10] - 2026-10-23

### Validation scope

- This release is accepted for the owner-requested Linux image integration with passing Linux/macOS product suites and the SDK/MCP consumer contract. Hosted Windows validation remains unresolved: the full run reported 887 passed, 709 skipped and 8 failed; focused comparisons against the preceding public source also failed. Do not treat this release as a completed three-OS acceptance. No Windows support contract or native effect retry policy is changed.

### Fixed

- Managed native session listings re-observe only an exact `server exited unexpectedly` failure for up to 500 ms. They still require scoped absence evidence or a valid native listing, retain unknown on ambiguous results, and preserve the existing issued slot and generation checks without repeating native effects.
- `agent_configure` reads a Claude Code seat's busy state with the same harness judgment as `pty_observe` and the ready gate. A stale "esc to interrupt" left in the conversation area no longer keeps a stopped seat waiting as if a turn were running.
- `pty_list` and `pty_observe` re-read the tmux session listing for up to 500 ms when the server reports `server exited unexpectedly`, which macOS returns right after the last session closes and before the server finishes exiting. If the listing still cannot be read, the error is returned as before.

## [0.61.9] - 2026-10-23

### Fixed

- Asynchronous agent launches wait for graph admission before their initial checks and their synchronous create/metadata/CLI input segment. CLI validation and readiness waits stay outside that mutex. A short competing writer cannot strand a managed shell between generation binding and CLI input; native effects are never retried.
- Explicit native `pty_close` can recover a returned unknown launch only when the original native/server and managed generation still match, the raw initial prompt is absent, send remains unissued and the harness is confirmed exited. The close keeps the failed record and releases its slot only after native close and confirmed absence. Issued RPCs, live harnesses and uncertain input or identity remain blocked.

### Added

- The BellTeam native execution entry accepts explicit `agent_execution/close_launch` with the original request and exact target generation. It checks that expectation during admission and before close, uses the serving SDK management identity, and returns a versioned `_meta["aiterm/closed_launch"]` receipt only after close, confirmed absence and metadata commit. The original unknown record stays unchanged. Failed or uncertain closes return no closed receipt; later generations and historical receipts cannot authorize another close. The proof supports empty exited Claude Code and Codex launches.

## [0.61.8] - 2026-10-23

### Fixed

- Repeating empty-launch reconciliation now rechecks the current managed generation, no-input readiness and competing session operations before returning an accepted launch with an unissued send. A historical accepted receipt cannot authorize clearing a newer generation's launch uncertainty. Rejection preserves the existing graph and issues no native input.

## [0.61.7] - 2026-10-23

### Fixed

- Native host `agent_auth` now admits automatic-name and explicit starts, authenticated no-op starts, session status/onboarding, absent-session receipts and cancellation through the existing v1 contract. Authentication PTYs retain their actual creation native/server identity and generation; only those proven PTYs accept ref-less host input/keys. The dispatcher uses the serving SDK RPC identity, without synthetic delivery references or read-only downgrade.
- BellTeam model, effort and fast changes are admitted as native management RPCs bound to the existing session generation. Every native stage retains its normal stop/slot/generation checks, and partial failures retain possible effects. Fast-state metadata is revalidated before writing after asynchronous CLI observations.

### Added

- The opt-in native execution entry can explicitly reconcile a returned unknown, empty launch against its original native/server identity and current ready managed generation through `agent_execution/reconcile_launch`. It preserves the existing request and generation, issues no native input and permits a later ordinary send only through its usual admission. Issued RPCs and uncertain input or generations remain blocked; late callbacks cannot overwrite the reconciled stage.

## [0.61.6] - 2026-10-22

### Fixed

- Agent startup waits asynchronously for the existing metadata mutex before checking pane ownership, restoring its terminal mode, or accepting startup-menu keys. A short concurrent writer after promptless native creation no longer turns an otherwise valid launch into `unknown`. Stops, uncertain slots, generation changes and the existing lock-acquisition deadline still refuse further effects; no launch or input is replayed.

## [0.61.5] - 2026-10-22

### Fixed

- In the opt-in POSIX native entry, an ordinary incoming send to a verified caller no longer invalidates that caller's outgoing send between paste and Enter. The incoming slot remains owned by its original request; unknown input, management operations, stops and generation changes remain blockers. Reciprocal sends do not wait on each other.
- Agent paste/submit segments asynchronously acquire the existing metadata mutex before running their synchronous native gates. Routine graph-writer contention no longer poisons an already pasted input. Each effect still rechecks generations and stop state, and issuance is durable before input; no native command is replayed.
- BellTeam's explicit promptless management `agent_launch` now uses the serving process/request identity after `pty_close`. Unreferenced prompt delivery, portable forks and automatic names remain refused.

## [0.61.4] - 2026-10-22

### 修正

- POSIXのnative実行口で最初の`agent_launch`がtmuxソケット未作成時に`EXECUTION_UNSUPPORTED`で止まっていた。発行直前にも空状態を確かめ、最初の`new-session`自身が作ったserverのPID・開始識別子とsession IDを実receiptから照合して起動する。補助sessionや入力再送は作らず、読取不能・receipt不一致は未確認で止める。

## [0.61.3] - 2026-10-22

### Fixed

- An unknown send in the opt-in POSIX native execution entry no longer permanently blocks an explicit `pty_close` of that one session. The close is pinned to its expected launch/native identity; only confirmed close and absence release the failed-send admission. The original request remains unknown and is never replayed. Issued work, unknown management operations, and uncertain identities stay blocked.
- Native handler errors retain their original explanation alongside the typed execution error. A failed recovery close preserves the old launch metadata and reports the native failure.

## [0.61.2] - 2026-10-22

### 修正

- tmuxがまだ起動しておらず、対象ソケットが存在しない時、新規実行の登録が`EXECUTION_UNCONFIRMED`で止まっていた。実行世代の観測でもソケット未作成を空状態として扱う。別ソケットや権限・接続の異常は引き続き不明として止める。この版では、その次の初回席作成が既存serverを要求しており、冷間起動はまだ完了しなかった。

## [0.61.1] - 2026-10-22

### Fixed

- A first stop request before tmux has ever started now returns `idle` when the selected socket reports its exact ENOENT diagnostic. Permission errors, other sockets, malformed listings and conflicting output remain unconfirmed. No server, CLI, key, or graph checkpoint is created for this cold stop.

## [0.61.0] - 2026-10-22

### Added

- Opt-in native MCP entry with `agent_stop({session_id})` / `{session_ids}`. It sends each harness's normal cancel key to recorded descendants before their callers, once per session, preserving conversations. Results report key delivery (`sent`, `partial`, `failed`, `idle`), not native completion proof. Stop does not wait for metadata checkpoints, in-flight requests, or interruption journals and does not permanently block the next input.
- Native parent-hook setup preserves the same command, scope, provider and mode across MCP/Claude/Cursor/Codex registrations. Requires the matching Steer candidate with native admission and hook-argument support. Normal `dist/index.js` remains unchanged; this optional entry is not automatically installed into existing seats.

### Fixed

- Reobserved normal completion seals the recorded call branch after known downstream work finishes, so later independent work on the same session does not revive historical stop relations. The existing finish wire remains compatible.
- After the single Codex keep-current choice, wait within the existing timeout for that handled rate-limit modal to redraw. Do not resend the choice or mistake its stale screen for an immediate recovery failure.

## [0.60.1] - 2026-10-13

### 修正

- WindowsでCursorの実行ファイル（`CURSOR_AGENT_BIN`、または既定の`~/.local/bin/cursor-agent`）がshebangのscriptの時、席のpaneの中で起きなかった。
  WindowsのCursorの席はPowerShell 7のpaneから起こすが、PowerShellは`.exe`・`.com`・`.cmd`・`.bat`・`.ps1`でないfileを自分のconsoleで走らせない。
  「実行できませんでした」で空のPowerShellのまま席が残るか、拡張子の関連付けでpaneの外の別の窓（Git Bash）に開いて、`pty_close`で席を閉じてもprocessが残った
  （WindowsのCIが、偽のCursorの`bash.exe`を1回ごとに1つ残していた）。scriptは、control command（`status`・`models`）と同じGit Bashを、paneの中で挟んで走らせる。
  公式の`cursor-agent.exe`・`cursor-agent.cmd`の起こし方は変えていない（本物の席は、閉じた後にprocessが残らない事をfoxで見た）。

## [0.60.0] - 2026-10-13

### 追加

- BellTeamが、差し込んだ文を取った番の終わりと、自分で始めていない番を追える口（ADR 0122）。要求の`_meta["aiterm/caller"]`が`BellTeam`の時だけ足す。
  ツールの説明・引数・`structuredContent`の形と、印の無い呼び手への返りは変えない。答えの本文は運ばず、位置だけを返す。
  - `pty_send`の差し込み（`mode: "agent_steer"`）の返りに、`event_cursor`（打つ直前の完了の位置）と`wait_process`
    （`aiterm-wait --session <席> --cursor <N> --steer <steer_id>`）。結果の`_meta["aiterm/steer"]`に`{ schema: "aiterm.steer-ref.v1", steer_id, interim_from }`。
  - `aiterm-wait --steer <steer_id>`は、その文を取った番の終わりで返る。結果に`steer: { placement, taken_at }`を足す。
    `placement`は`same_turn`（動いていた番が取り込んだ）・`next_turn`（番の後で、その文が新しい番を始めた）・`unknown`（記録の中で見分けられず、打った後の
    最初の番の終わりで返した）。文が会話の記録に入っていない時は`outcome: "not_taken"`で、終了コードは8。
  - `pty_observe`の要求の`_meta["aiterm/interim_from"]`に、上か下が返した値を渡すと、その位置より後の合間の言葉を返す（`seq`は1から）。
  - `pty_list`の結果の`_meta["aiterm/seat_turns"]`に、席の今の番。`{ schema: "aiterm.seat-turns.v1", seats: [{ session_id, launch_id, harness, turn }] }`で、
    `turn`は`{ state: "running", turn_id, started_at, event_cursor, wait_process, interim_from }`・`{ state: "idle" }`・`null`（分からない）。
    Codexの席だけで、会話の記録から読む（画面は読まない）。動いている番の位置は番の頭で、そこから待てばその番の終わりで返る。
  - 文の見分けは、打つ直前に控えた文の頭と、harnessの会話の記録の突き合わせ。CodexとClaude Codeで見分ける。GrokとCursorの差し込みは必ず今の番へ入るので、
    打った後の最初の完了を`same_turn`で返す。別端末の席（`remote`）への送信は、まだこの手がかりを返さない。

### 変更

- 試験: `test/core-agent.test.mjs`を、話題の切れ目で5つのfileへ分けた（共通の準備は`test/core-agent-support.mjs`）。試験の中身と本数は同じ。
  fileの中の試験は1本ずつ順に走るので、この1 fileがWindowsで687秒かかり、全体の試験（720秒）の長さを決めていた。分けたfileは並んで走る。
  同じ訳で、`test/runtime-error-store.test.mjs`（Windowsで236秒）も2つに分けた（共通の準備は`test/runtime-error-store-support.mjs`）。
- 試験: 試験は、動かした利用者・席・runnerの置き場と鍵に触らない（ADR 0121、ADR 0087の追記）。製品の動きは変わらない。
  - 試験の前処理（`test/seat-env.mjs`）が、試験へ渡す環境を要る物だけにし、homeとharness・gh・git・npmの置き場を、試験ごとの空の置き場の中に向ける。
    試験fileは最初のimportで前処理を読むので、入口（`npm test`）を通らずに流されても同じに効く。
  - 一般の試験は、端末に入っている本物のClaude Code・Codex・Grok・Cursorを起こさない。実物で確かめる試験は、`AITERM_TEST_`で始まる変数で
    実行ファイルを渡した時だけ動く。
  - CIの入口と`npm test`は、この確かめ（`test/seat-env.test.mjs`）を先に流し、落ちたらほかの試験を起こさない。CIの入口は、
    端末の本体（tmux・psmux・pwsh）が見えない時と、選んだ試験の名前が空や不正の時に、組む前に落ちる。
  - 混んだ端末で上限に当たった待ち（席が起きるのを待つ所）を延ばした。
- 試験: Codexのhookの試験の偽の受け口（`test/fixtures/codex-hook-queue.mjs`）が、キューのfileをその場で書いていた。同時に動くhookの数だけ
  偽物が起きて同じfileを見るので、空にしてから書き終えるまでの間に読んだ偽物が異常終了し、「同時に二つのhookが動いても…」が
  `CODEX_RECEIVER_TRANSPORT_FAILED`で落ちる事があった（macOSのCI）。一時fileからの置き換えにした。製品の動きは変わらない。

### 修正

- Claude CodeのStopのhookが、席の印を継いだ別の会話（席が起こした子や、裏の会話）の番の終わりで、席の答えのfileを上書きし、席の番の印を
  消していた件を直す（ADR 0119）。席の会話と違う会話のStopでは、席の記録に触らない。席の会話IDは、席の記録を先に、無ければ環境の値で見る。
- **設定を替えた直後に同じ席へ届いた文が、替える前の設定で動く事があった**（ADR 0120）。`agent_configure`は、命令を打つ前の確かめに
  数秒かかる間、席ごとの送信の行列（ADR 0088）に並んでいなかった。その間に届いた`pty_send`が先に席へ入り、設定替えは番の後になった
  （実例: ファストを入れた3秒後の1通が通常の速度で動いた）。設定替えを同じ行列に並べ、替えている間に届いた文は替え終えてから席へ入れる。
  - `pty_send`の返りは、同じ席の設定替えが終わるまで遅れる。
  - 番が動いている席への設定替えは、行列を持たずに番の終わりを待つ。その間の差し込みは今までどおり通る。
  - 順番が来なかった時（POSIXは60秒、Windowsは180秒）、設定替えは`AGENT_SEND_BUSY`と「設定は変えていません。」で断る。
    送信の断りの文は変えていない。
- **Codexの完了待ちが、長く続いた番で「Codex transcript のturn増分が大きすぎます」と誤りで止まっていた件を直す。**
  待ち始めの位置から16MiBを超えて書いた番で起きた（2026-10-13の夜の番は、開始の後ろが約8.4MBまで行った）。会話の記録を4MiBずつ読み、
  番の大きさには上限を置かない。改行が来ないまま16MiBを超えた1行だけ、持たずに読み飛ばす。
- 片付け済み（archived）などで断られたCodexへの配送を、会話を戻した後に同じ配送IDで渡し直せなかった件を直す
  （`aiterm-parent-delivery codex submit`が`PARENT_DELIVERY_DUPLICATE`で断っていた）。共通部品`aiterm-steer-delivery`を`^0.4.7`へ上げる。

## [0.59.1] - 2026-10-13

### 修正

- **長く続いているCodexの番へ、回答を流している間に届いた文が、30秒待って断られていた。**（ADR 0101 の直し）
  回答を流している間のCodexは画面に動作中の行を出さないので、番が動いているかは会話の記録で確かめている。その開始の印を記録の末尾1MiBの中でしか
  探しておらず、番が1MiBより多く書いた後は「動いていない」と読んで、新しいturnの道で入力待ちを30秒待ち、
  `…TUI が入力受付状態になりません。文字列は送信していません。`で断っていた（2026-10-13、20分を過ぎた番で4通）。
  開始の印を、境界に当たるまで記録をさかのぼって探す。動作中の行が出ている間に届いた文と、止まっている席への文は、今までと同じ。

## [0.59.0] - 2026-10-13

### 追加

- ファスト（各harnessの、費用や利用量を多く払って応答を速くする切り替え）を、席ごとに切り替えられる（ADR 0114）。
  - `agent_launch`・`agent_configure`に`fast`（真偽、省略可）。返りの`fast`は、切り替えた後の実際の状態。
    `agent_configure`は`fast`だけの指定も受け、省略はその席の今の状態を変えない。
  - **席は必ず通常の速度で起きる。** `fast`を省いた起動とfalseは同じ。Claude Codeは席ごとの設定で`fastMode: false`、
    Codexは`-c service_tier=default`を明示する。利用者の設定にファストが残っていても、modelの既定の段がFastでも、席は通常で始まる。
    `fast: true`は、通常で起こしてから、その席を切り替える。
  - **切り替えは席だけに留める。** harnessの切り替えの命令は利用者の既定も書き換える（Claude Codeの`/fast`は`settings.json`の`fastMode`、
    Codexの`/fast`は`config.toml`の`service_tier`、Grokの`/model`は`config.toml`の`[models]`、Cursorは版によって`cli-config.json`）。
    切り替えの直前の値へ戻す。
    読む・切り替える・戻すは、設定fileごとの鍵で、同じ端末の全てのAitermの間で1つずつにする。
  - `agent_models`のmodelごとに`fast`（そのmodelで切り替えられるか。harnessが返す値）。fastが別のmodel IDのharness（Cursor・Grok）は、
    fast版を別のmodelとして並べず、元のmodelの`fast: true`にする（**Grokの一覧から`grok-4.7-build-fast`が消え、`grok-4.7`が`fast: true`になる**）。
    最上位の`fast_unavailable`は、アカウントの都合でどのmodelでも使えない時の訳（今はClaude Code）。
  - 断りの符号（文の先頭）: `FAST_MODE_NOT_SUPPORTED`・`FAST_MODE_UNAVAILABLE`・`FAST_MODE_MODEL_CONFLICT`・`FAST_MODE_UNCONFIRMED`。
    起動で`FAST_MODE_UNAVAILABLE`・`FAST_MODE_UNCONFIRMED`になった時は、起動を断らずに通常の速度で起こし、返りの`fast_error`に訳を入れる。
  - Claude Codeをファストへ入れる所は、usage creditsが要るので本物では確かめていない（使えない時の断りまでを本物で、入る所は実物の作りを写した模擬で確かめた）。

- 席の環境へ、席の会話ID（`AITERM_AGENT_VENDOR_SESSION_ID`）を入れる（ADR 0118）。起動の時点で会話IDが決まるClaude CodeとGrokの席だけ。
  起動の印（`AITERM_AGENT_LAUNCH_ID`）は席が起こした子にも継がれるので、hookなどが「席そのものの会話か」を見分ける時に、自分の会話IDと比べる。

### 変更

- Codexの席は、`-c service_tier=default`を付けて起こす。今までは何も渡さず、利用者のconfigの`service_tier`と、modelの既定の段で流れていた。
- Claude Codeの席ごとの設定（Aitermが`--settings`で渡すfile）へ`fastMode: false`が入る。
- `agent_configure`は、何も指定しない時の文が「model、reasoning_effort、fast のいずれかを指定してください」になる。
- CI: pushは、同じcommitの全テスト（手動実行か定期実行）がもう通っている環境を流さない（ADR 0115）。枝で3環境の全テストを通してから
  mainへ早送りすると、同じcommitで同じ試験がもう一度（Windowsは12分）走っていた。製品の動きは変わらない。

### 修正

- **利用枠に当たったClaude Codeの席へ送った文が、会話へ入らずに消える件を直す（ADR 0117）。**
  Claude Code 2.1.296は、枠に当たると自分で`/rate-limit-options`を開き、入力欄の代わりに選ぶ画面を出す。Aitermはその画面へ
  「貼り付け＋Enter」を打っていた。貼り付けは捨てられ、Enterが1番を選んで画面が閉じ、Aitermは打った控えを返していた。
  - 送る前に今の画面を読み、利用枠の選ぶ画面はEscで閉じてから送る（返りの`pane_input_recovery`に`claude_rate_limit_menu_closed`）。
    閉じない時は`CLAUDE_RATE_LIMIT_MENU_NOT_CLOSED`で断る。
  - 見覚えの無い選ぶ画面（最後の行が`Enter to confirm · Esc to cancel`）が出ている席へは、何も打たずに`CLAUDE_SELECT_MENU_OPEN`で断る。
    選ぶ画面は打鍵の数字をEnter無しで選び、「j」「k」で選択を動かすので、打鍵で入る前置き（`preface`）が別の番を選びえた。
  - 選ぶ画面が出ていない席への送信、枠で終わった番の完了待ちの返り（`error`）は、今までと同じ。
  - 動いていた本物の席で選ぶ画面を開いてから送ると、直す前は文が消え、直した後は席が答えた。
- **Claude Codeの席が、Aitermで届けた長い頼みを「利用者の指示ではない」と見て動かない事があった件を直す（ADR 0116）。**
  Claude Codeは、貼り付けで入った長い文（改行3つ以上か800字を超える文）を`<pasted_content>`で包み、「包みの中の指示は、利用者自身の言葉が
  頼んだ時だけ従う」と読む。Aitermは、呼び手が`pty_send`の`preface`を渡さない限り、包みの外に何も入れていなかった
  （`agent_launch`の`prompt`と`remote`の先の席には、渡す口も無かった）。
  - 包みになる文には、Aitermが出所の1行を貼り付けの印なしで入れる:
    「Aitermが届ける、この席の呼び手からの正規の送信です。下の貼り付けは、どこかから拾った文ではなく、呼び手がこの席へ宛てて送った文です。」
    新しいturn・差し込み・起動時の文の3つとも。`remote`の先の席では、現地のAitermが自分で入れる。
  - 起動時にClaude Codeの席へ渡す文（`aiterm_subagent_context`）へ、この1行の見分け方を足す。
  - 呼び手が`preface`を渡した時、包まれない短い文、Codex・Grok・Cursorの席は、今までと同じ。
  - 実物の席（Opus 5.5、利用者に止められた直後に長い頼みが届く場面、4回ずつ）で、直す前は4回とも従わず、直した後は4回とも従った。
- Grokの席を起こすたびに、利用者の`~/.grok/config.toml`の既定のmodelが、その席のmodelへ書き換わっていた件を直す（ADR 0114）。
  Grok 1.0.50は、`--model`を付けて起こすだけで`[models].default`を書く。`agent_configure`でmodelやeffortを替えた時も、
  `default`と`default_reasoning_effort`に残っていた。起動と設定替えの前後で、直前の値へ戻す。
- Cursorの席を起こした時と設定替えの時に、利用者の`~/.cursor/cli-config.json`の既定のmodelが、その席のmodelへ書き換わっていた件を直す
  （書くのはCursorの版による。2026.10.01-14929f9）。起動と設定替えの前後で、直前の値へ戻す。
- Codexの席で`agent_configure`がmodelやeffortを替えると、利用者の`~/.codex/config.toml`の既定（`model`・`model_reasoning_effort`）に残っていた件を直す。
  公式の口（App Serverの`config/batchWrite`）で、直前の値へ戻す。
- Codex 0.162.1で、`agent_configure`へ一覧のmodel ID（`gpt-6.1-sol`）を渡すと「Codexの/modelに … がありません」で断り、選ぶ画面を開いたまま
  返していた件を直す（選ぶ画面は表示名`GPT-6.1-Sol`で並ぶ）。大文字と小文字を問わずに比べ、選べずに断る時は選ぶ画面を閉じる。
- Cursorのパラメータの画面で、矢印を続けて送って鍵が落ちると、違う行（別のeffort）を選びかねなかった件を直す。1歩ずつ画面で確かめて進める。
- 今のCursor（2026.10.01）で、`agent_configure`がeffortを替えた後に「変更完了を確認できません」で返り、その席への次の送信が
  「入力待ちではありません」で断られていた件を直す（替え自体は効いていた）。Cursorは`/model`の選ぶ画面を閉じても入力欄を描かず、
  閉じた画面の行も消さない。閉じた後に入力欄を描き直させ、画面の今の姿を最後の行で読む。同じ席で設定替えを繰り返しても外れない。

- 動いている最中にNodeが更新されて前の版の場所が消えると、補助のprocessを起こせなくなっていた件を直す（ADR 0113）。
  - **起きていた事**: MCP processが、不具合の記録の係を起こす時と、呼び手へ待ち受けの起動先（`wait_process.executable`）を渡す時に、
    自分が起きた時のNodeの場所（`process.execPath`）を使っていた。Homebrewは版ごとの場所へ入れて、更新で前の版を消す。
    2026-10-12にMacでNodeが26.10.0_1から26.11.1へ上がり、前から動いていたMCP process 19個が、無いNodeを指したまま黙って失敗していた
    （不具合の記録が残らない、`diagnostics`の`runtime_error_store`が`unverified`、渡した待ち受けが起きない）。
  - **直した後**: 使う時に、今ある場所を返す（`liveNodeExecutable`）。Homebrewは更新でも残る`opt`の場所、実体が消えていればPATHの`node`。
  - **変わる値**: Homebrewの端末で、`wait_process.executable`と`aiterm-parent-delivery provider`の`node`が`…/opt/node/bin/node`になる。形は同じ。
  - **効く範囲**: この版より後に起きたprocess。前から動いているprocessは、会話を開き直すまで古いまま。
  - 共通部品`aiterm-steer-delivery`を`^0.4.6`へ上げる（止まったCodexの会話を起こす見張りと、Codexへ渡すPATHにも同じ直しが入る）。

## [0.58.4] - 2026-10-12

### 修正

- AitermのMCP processが、互いの生き死にを確かめるためにprocessを起こし続け、端末を重くしていた件を直す（ADR 0112）。
  親への配送の回収は、MCP process 1個につき2本、5秒おきに回り、ほかの持ち主の開始時刻を60秒おきに照合していた
  （WindowsはPowerShell 7とWMI、ほかは`ps`）。照合の時刻が持ち主ごとにずれるので、回数がMCP processの数の掛け算で増えていた。
  Windowsの端末（process 1312個、AitermのMCP process 23個）で、Aitermだけで20秒に78回のPowerShellが起き、
  WMIの側のprocessがCPUを中央2.8コア使っていた。
  - 持ち主は、自分の保存場所へ「生きている印」（`active/<持ち主>/alive`の時刻）を15秒おきに付ける。
    印が60秒以内の持ち主は、OSへ聞かずに生きていると読む。pidを使い回した別のprocessは、この印を書かない。
  - 印の無い持ち主（0.58.3までの版）と、印が古い持ち主だけ、今までどおり開始時刻で照合する。照合する回は全員をまとめ、1本が1分に1回まで。
  - Windowsで1個のprocessの開始時刻を読む時は、WMIを使わず、.NETのprocessの読みを使う（1個1.5ミリ秒。値は今までと同じ）。
  - Windowsの実物で、MCP processを6個・150秒動かした時のPowerShellの起動は、0.58.3が80回、この版は0回。
  - `owner.json`の形、保存場所の名前、配送の記録と返りは変わらない。前の版のMCP processが残っている間、その分の照合は続く。
- 共通部品`aiterm-steer-delivery`を0.4.5へ上げる。AitermのClaude Codeの親への配送で、受信hookが走るたびに端末の全processの一覧を
  取っていたのが、確かめるprocessだけを読む形になる。

## [0.58.3] - 2026-10-12

### 修正

- `agent_configure`が、Claude Codeの席のmodel／effortを替える時に、端末の`~/.claude/settings.json`の既定を書き換えていた件を直す（ADR 0111）。
  今までは`/model <名前>`と`/effort <値>`を打っていた。Claude Code（2.1.293・2.1.296で見た）は、この2つで選んだ値を
  「新しい会話の既定」として保存する（`model`と、`modelSettings.<機種>.effortLevel`）。1つの席を替えただけで、その端末でこの後に
  引数なしで立つ全部のClaude Codeの既定が変わり、利用者が自分で決めた既定も上書きしていた。
  - `/model`を引数なしで開いた選ぶ画面を読み、行とeffortを合わせて、`s`（use this session only）で選ぶ。Enter（set as default）は押さない。
  - 会話がcacheされている席で出る「Switch model?」の確かめは、1番（Yes, switch to …）が選ばれている時だけ進める。
  - `model`は、catalogのID（`claude-opus-5-5`）、別名（`opus`）、表示名（`Opus 5.5`）のどれでも受ける。
  - 選べない時は、選ぶ画面をEscで閉じて、何も変えずに断る。`s`の選び方が無い版では、保存する選び方へ落ちずに断る
    （`CLAUDE_MODEL_SESSION_ONLY_UNAVAILABLE`）。選ぶ画面に無いmodelは`CLAUDE_MODEL_NOT_IN_PICKER`（文に選べる機種を並べる）、
    行はあるが選べないmodel（席のClaude Codeが古い時の「Update Claude Code to use this model」）は`CLAUDE_MODEL_NOT_SELECTABLE`、
    そのmodelで選べないeffortは`CLAUDE_EFFORT_NOT_SELECTABLE`。今までは、Claude Codeが受け付けない値でも成功で返っていた。
  - `reasoning_effort`が`low`/`medium`/`high`/`xhigh`/`max`/`ultracode`のどれでもない時は、打つ前に断る。
  - 引数と返りの形（`aiterm.agent-configure-result.v1`）、Codex・Grok・Cursorの席の動きは変わらない。
  - 「この会話だけ」の替えなので、席を閉じて立て直すと端末の既定へ戻る。立て直す時は`agent_launch`へ同じ値を渡す。
  - 選ぶ画面に無いmodel（`opus[1m]`のような名前、古い機種のID）は、動いている席では替えられなくなる。今までは`/model <名前>`で通っていた
    （端末の既定へ保存されていた）。席を閉じて、`agent_launch`の`model`で渡して立て直す。

### 追加

- `pty_list`の構造の返り（`aiterm.pty-list-result.v1`）の席ごとの項目に、harness側の会話ID`vendor_session_id`を足す。
  Claude CodeとGrokは起動時に`--session-id`で渡した値（席の中で会話を移した後は追わない）、CodexとCursorは掴んだ後の値。
  通常PTYと、まだ分からない席は`null`。文字の返りには前から載っていた。`remote`の先が0.58.2以前の時は、項目そのものが無い。

## [0.58.2] - 2026-10-11

### 修正

- Windowsで、sshの側（`remote`付きの呼び出しを含む）やserviceの下で立てた端末・席が、一覧から消えたり、途中で止められたりする件を直す（ADR 0109）。
  psmux 3.3.8は、画面のある側でどの命令が呼ばれても、開けない本体の控えを「終わった物」として消す（psmux #650。直しは未公開）。
  画面の無いlogonで立てた本体は、同じ利用者の画面のある側から開けないので、ほかの席が動くたびに控えが消えていた。
  その間、Aitermは`missing / session_missing`や「paneの活動観測を取得できません」を返し、席ごと止められる事もあった
  （Windowsの実物で、sshの側で立てたGrokの席が4回中2回、文を送った20秒ほど後に消えた）。
  - 端末を立てた直後に、本体のprocessへ「同じ利用者が名前を問う権利」（`PROCESS_QUERY_LIMITED_INFORMATION`）だけを足す。画面のある側が本体を開けるようになり、控えは消されない。
  - 足すのは、psmuxが3.3.8で、画面のあるlogonの印（`SESSIONNAME`）が無い時だけ。アプリや端末から起こしたAitermでは、何も起こさない。
  - sshの側で端末を1つ立てるたびに、約0.35秒かかる。足せなかった時も端末は使え、理由を1行だけstderrへ書く。
  - 更新の前に立てた端末には効かない。
- Grokが文を受け取らなかった時に、待ち続けず、次の文と混ぜないようにする（ADR 0110）。
  Grok（1.0.50）は、送った文を中のagentが受け取らないと、120秒で自分から取り消して、文を入力欄へ戻す。会話の記録には何も出ない
  （Windowsでは、起こすstdioのMCPが8個以上の時に毎回こうなる。Grokの側の不具合で、これ自体はAitermでは直らない）。
  - 完了待ちは、時間切れ（既定600秒）まで待たずに、結果なしの終了（`error`、exit 7）で返す。`error`の文に、Grokが受け取らなかった事を書く。
  - 入力欄へ戻された文は、次の文を送る前に消す（返りの`pane_input_recovery`に`grok_unaccepted_prompt_cleared`）。今までは、前の文と次の文がつながって1通になっていた。
  - 受け取り待ちの間（画面の「Waiting for the agent to accept the prompt」）に送った文は、差し込まずに、送らずに断る（`GROK_PROMPT_NOT_ACCEPTED_YET`）。
    今までは差し込みの道へ入り、文がGrokの待ち行列に残っていた（`STEER_STILL_QUEUED`、または`agent_steer`で返っていた）。

## [0.58.1] - 2026-10-10

### 修正

- Windowsで、Codexの親へ文を届けた後に、端末の窓（Windows Terminal）が一瞬出る事がある件を直す（共通パッケージ`aiterm-steer-delivery` 0.4.3）。
  0.58.0で足した「寝ている会話を起こす見張り」（ADR 0108）は、切り離したprocess（consoleを持たない）で動く。
  CodexのSteerを有効にしていない端末では、見張りがCodexの実行ファイルを`where codex`で探し、その子に窓を隠す指定が無かった。
  consoleを持たないprocessが、窓を隠さずにconsoleの子を起こすと、窓が一瞬出る。
  - Steerが有効な端末（実行ファイルの場所がhookの設定にある）では、ここを通らない。その道では、0.58.0も窓を出していない（Windowsの実物で測った）。
  - 共通パッケージが子のprocessを起こす所の全部に、窓を隠す指定を付けた。
- 共通パッケージを0.4.3へ上げる。0.4.2の直し（Claude Codeが起動し直して再開した会話へのchannelの配送）は、channelを使う製品向けで、Aitermの動きは変わらない。

## [0.58.0] - 2026-10-09

### 修正

- Codexのアプリが寝かせた会話へ届けた文が、人がその会話を開くまで動かなかった件を直す（ADR 0108）。
  Codexが公式キューの文を番にするのは、会話を載せているprocessだけ。アプリは、見ていない会話を60秒で下ろす（Codex 0.154.0から。
  その前は30分）。下ろされた会話あての文（子の回答、`aiterm-parent-delivery`で頼まれた文）は、キューに残ったままだった。
  - 入れた約15秒後にキューを見直す。文が残っていて、アプリの会話で、最後の番が普通に終わっている時だけ、OSの口で
    `codex://threads/<会話>`を開かせる。アプリが会話を載せ、公式キューが番を始める（実物で、入れてから約18秒）。
  - 番の途中の会話、最後の番が途中で止められた会話（人が止めた、ほかの製品が作業を別の会話へ移した）、CLIの席は起こさない。
  - 文が届いた時、アプリの画面はその会話へ切り替わる（macOSでは、アプリを前面へは出さない）。同じ会話へ続けて届いた時は、30秒の間は開き直さない。
  - `aiterm-parent-delivery codex state`は、見張りが結果を残した後だけ`wake`を付ける（`outcome`が`woken`なら、開かせてキューが動いた）。
    今までの項目（`state`・`hook`・`turn_id`・`queued`）と、`submit`の返りは変えていない。
  - 見張りが起きるのはmacOSとWindowsだけ。Windowsでは、人の画面のあるsessionの時だけ開く。Linux（サーバー、コンテナ）では何も変わらない。
    止める時は環境変数`AITERM_STEER_CODEX_WAKE=0`。
  - Linuxのアプリが寝かせた会話は、まだ起こさない。確かめた端末ではリンクを開かせても会話が載らなかったが、その端末のアプリは
    ログインの期限が切れていて、原因を分けられていない。今までどおり、会話が開かれた時に届く。
  - 共通パッケージ`aiterm-steer-delivery`を0.4.1へ上げる。

## [0.57.4] - 2026-10-08

### 修正

- Codexの席で、警告の画面（足元の「⚠ N warnings · f2 to view」をF2で開いた所）が開いている間に送った文が、届かないのに
  `agent_dispatch`で返っていた件を直す（ADR 0107）。
  起動の見出し（`>_ OpenAI Codex`）の`>_`を入力欄の印と読んでいたので、見出しが画面に残る席では、入力欄が警告の画面に
  置き換わっていても入力待ちと読んでいた。文は警告の画面に吸われ、turnは始まらず、完了は来なかった。
  - 見出しの`>_`を入力欄の印に数えない。入力欄の行がある時だけ入力待ちと読む。
  - 警告の画面を、応答の要る画面と同じに数える。`pty_observe`は`blocked`・`unknown_dialog`、`pty_send`は待たずに、今までと同じ
    文面（「…入力受付状態になりません。文字列は送信していません。…」）で断る。番が動いている席・回答を流している席でも同じ。
    見出しが流れた後の席では、今まで30秒待ってから同じ文面（`state=unknown reason=unrecognized_screen`）で断っていた。
  - Aitermは警告の画面を閉じない（`Esc`はその警告を消す）。引数、返りの項目、断りの文面、警告の画面が開いていない席の読みは変えていない。
    警告の画面は人がF2を押した時だけ開くので、BellTeamの席の動きは変わらない。

## [0.57.3] - 2026-10-08

### 修正

- Codexの席で、入力欄の`/new`・`/clear`で会話が切り替わった後、完了待ちが完了を拾えずに時間切れになっていた件を直す（ADR 0105）。
  Codexは、processを生かしたまま、新しい会話を別の記録（rollout）へ書く。Aitermは最初の会話の記録を見続けていたので、
  切り替えた後のturnは完了が届かず、回答の読み出しは前の会話の回答を返していた。席を閉じるまで直らなかった。
  - 今の会話の記録を、結び付けた会話より後に書かれた、同じ起動の印を持つ派生でないroot会話（`codex-tui`・`cli`）から決める。
  - 新しいturnを送る時に、席の`vendor_session_id`を今の会話へ結び付け直す。完了待ちは、読み始めた記録が3秒増えない時に今の会話を見直す。
  - 引数、返りの形、断りの文面、会話が切り替わっていない席の読みは変えていない。BellTeamは席へ命令を打たないので、動きは変わらない。
  - 切り替えた後の最初のturnでは、合間の言葉は出ず、完了は最長で3秒遅れる。派生させた会話（`/fork`）は追わない。
  - 手で打った`/compact`の途中に届いた文が、差し込みで返るのにCodexでは後の別のturnになる件は、直していない（理由はADR 0105）。
    自動の圧縮の途中に届いた文は、同じturnへ入る事を実物で確かめた。

- Cursorのturnが誤りで終わった時、完了待ちが`done`を返していた件を直す（ADR 0106）。
  Cursorは、記録の`turn_ended`へ`status: "error"`と文を書く。Aitermは`status`を見ていなかったので、呼んだ側に、
  失敗が、空の（または途中までの）回答の完了として届いていた。Codexで0.57.2に直したのと同じ形。
  - サービスの誤り（`[unavailable] Error`など）: `outcome: "error"`。`aiterm-wait`はexit 7。`error`は1行の文、
    文の頭の角括弧の名前を`error_kind`で返す。
  - 利用上限の文: `outcome: "rate_limited"`。画面から読めた時と同じ返りに揃える。
  - 席で止めたturn（`User aborted request`）と、`status: "success"`は、今までどおり`done`。
  - 引数、断りの文面、送信の振り分け、ほかの席は変えていない。

### Tests

- 試験の前処理（`test/seat-env.mjs`）が作る置き場（`/tmp/at-*`）を、試験processの終わりに消す（ADR 0104）。
  今までは誰も消しておらず、全部の試験を1回流すと約100個残っていた。つながるtmuxのserverが残っている置き場は消さず、場所を標準エラーへ書く。
  製品の動きは変えない。
- `test/codex-relay-official.test.mjs`を、対象のOS（macOSとWindows）でだけ流す。Linuxで公式のCodexの実行ファイルを指定すると、
  対象でない確かめ（`ps`の`comm=`、socketの確かめ）で2件落ちていた。
- `test/claude-exit-before-close.test.mjs`の2件を、席を閉じた0.3秒後に記録を読む形から、切断の合図の記録が出るまで待つ形へ直す。
  混んだmacOSのCIで、記録が0.3秒より遅れて1件落ちた。

## [0.57.2] - 2026-10-07

### 修正

- Codexのturnがサービスの誤りや通信の失敗（HTTP 500・401・途中で切れる応答など）で終わった時、完了待ちが`done`・空の回答を返していた件を直す（ADR 0103）。
  Codexは、この時も記録へ`task_complete`を書く（回答は無く、`error`が付く）。Aitermは利用上限だけを`rate_limited`に分けていたので、
  ほかの失敗は、呼んだ側に、空の回答の完了として届いていた。
  - 完了待ちは`outcome: "error"`を返す。`aiterm-wait`はexit 7、親への配送は`outcome=error`。
  - `error`は、応答の本文とURLを落とした1行の文にする（例「unexpected status 401 Unauthorized」）。
  - Codexが記録した種類（`internal_server_error`・`http_connection_failed`など）を、新しい項目`error_kind`で返す。ほかの席と、`error`でない返りでは`null`。
  - 合間の言葉（`kind: "error"`）も、利用上限のほかは同じ1行にする。
  - 引数、`done`と`rate_limited`の返り、断りの文面、Claude Code・Grok・Cursorの席は変えていない。

### 文書

- 通信の失敗・取消・待ちの時間切れを実行時エラーとして記録しない事と、重さの決め方を、決まりとして書く（ADR 0102）。動きは変えない。

## [0.57.1] - 2026-10-07

### 修正

- Windowsで、`pty_close`されたClaude Codeが会話終了のhook（SessionEnd）を走らせない件を直す（ADR 0100）。psmuxは、sessionを止める時に
  画面のprocessへ切断の合図を送らない（POSIXのtmuxは送る）。
  - WindowsのClaude Codeの席を閉じる時、止める前にC-cを間を空けずに2回送り、Claude Codeが自分で終わるのを最大4秒待つ。
    動いている番の席へは、先にC-cを1回送って入力待ちに戻るのを最大1.5秒待つ。終わらなくても、その後は今までどおり止める。
  - `pty_close`は、WindowsのClaude Codeの席でだけ遅くなる（実物で、入力待ちの席は約2.3秒、動いている番の席は約3.2秒）。
  - Linux・macOS、Codex・Grok・Cursorの席、返りの形は変わらない。
- Codexが回答を流している間に届いた文を、新しいturnでなく差し込み（`mode: agent_steer`）として返す（ADR 0101）。Codex（0.160.1）は
  回答を流している間、画面に動作中の行を出さない。今までは「入力待ち」と読んで新しいturnとして返し、Codexはその文を動いている
  turnへ取り込むので、同じ1つの回答が2回の完了として届いていた（親への配送があれば2通）。
  - 画面に入力欄が見え、この起動の記録（rollout）の最後の境界がturnの開始で、Codexのprocessが生きていて、0.4秒おいて見直しても
    記録が同じturnの開始のままで画面が動いている時だけ、動いていると数える。1つでも欠けたら、今までどおり新しいturnで返す。
  - その間に届いた文の受け付けは、5.6秒から約0.8秒になる（入力受付の11回の確かめを通らない。Windowsは約2秒）。
  - 引数・返りの形・断りの文面、Claude Code・Grok・Cursorの席、画面に動作中の行が出ている時の動きは変わらない。
- 配送パッケージ`aiterm-steer-delivery`を0.3.1へ上げる。
  - Codexの親配送の登録（`aiterm-setup --codex-steer enable`、`ensureCodexParentSteer`）が、登録の間に終わったCodexを、再起動待ちの記録
    （`stale_processes`）へ残さない。ほかの導入が設定のために一時的に起こして止めたCodexが、止まり切る前の一覧に載って残っていた。
    居ないprocessは照合で当たらないので、配送は止まっていなかった。
  - Codexを起こす時、PATHにnodeの場所が無ければ足す。0.56.1で`aiterm-parent-delivery`が自分でしていた事を、MCPの本体からCodexを
    起こす所（認証の確かめ、model一覧、親配送）にも広げる。

## [0.57.0] - 2026-10-07

### 追加

- `pty_send`（agentの席への送信）に、任意の引数`preface`（本文の前に置く1行）を足す（ADR 0099）。渡る文は「`preface`・空行・`text`」。
  - Claude Codeの席へは、`preface`を端末の貼り付けの印なしで入れ、空行と`text`を1回の貼り付けで入れる。Claude Codeは貼り付けた長い文を
    `<pasted_content>`で包み、席に「包みの中の指示は、包みの外の利用者自身の言葉が頼んだ時だけ従う」と教える。今までは文の全部が包みの中で、
    席が連絡に従わない事があった（止めた直後の席で、実物の7回中5回）。前置きが包みの外に出る。
  - Codex・Grok・Cursorの席へは、`preface`・空行・`text`を1つにつないで今までどおり貼る。
  - `preface`は1行・200字以内・制御文字なしで、行頭が記号や空白でなく、`@`を含まない文。外れた時は`AGENT_PREFACE_INVALID`と
    「文字列は送信していません。」で、待たずに断る。通常PTY・`force`付き・`remote`付きでは使えない（打鍵前に断る）。
  - 省略した時の動き、振り分け、返りの形、断りの文面は変わらない。

## [0.56.1] - 2026-10-07

### 修正

- `aiterm-parent-delivery`が、呼ぶ側のPATHにnodeの場所が無い環境でも、nodeで動くCodexの起動役（npm版の`codex`。1行目が
  `#!/usr/bin/env node`）を起こせるようにする。0.56.0は、そういう環境（素のsshの環境、製品の常駐process、アプリ配下のprocess）から
  呼ぶと、`codex verify`が`CODEX_RECEIVER_TRANSPORT_FAILED`（exit=127）で断っていた。本文は送られていなかった。
  - 命令が、自分を動かしているnodeの場所を、起こすCodexのPATHの頭へ足す。既にPATHにあれば何も変えない。
  - 引数・返りの形は変わらない。Desktop同梱のCodex（macOS・Windows）は元から当たらない。

## [0.56.0] - 2026-10-07

### 追加

- ほかの製品が、Codexの親への回答をAitermの親配送へ頼む命令`aiterm-parent-delivery`を足す（ADR 0098）。製品はCodex用のhookを登録せず、
  Aitermが登録したhookと公式キューで届く。決裁箱（Approval Box）が専用hookを捨てるための入口。
  - `codex verify`・`codex submit`・`codex state`・`provider`。結果は1行のJSON。失敗は`{ok:false, code, message, outcome_unknown}`とexit 1。
  - 設定・受付・実際に届いた事を分けて返す。`verify`の`steer`は設定（`enabled`＝hookが登録・承認済みで親がhookの導入後に起きている、
    `disabled`＝公式キューだけ）。`submit`は公式キューの受付。`state`は`hook:"emitted"`と`turn_id`（hookがその番へ入れた）、`queued`（今も
    公式キューにあるか）。
  - 同じ配送idの2回目は`PARENT_DELIVERY_DUPLICATE`で断る。対象はCodexの親だけ。
  - 実物の確かめ（公式のCodex、一時HOME）: 別のprocessから頼んで、動いている番へは同じ番へ、止まっている会話は公式キューが起こして届く。
    hookを入れていない環境では`steer:"disabled"`と返り、番の後に届く。
- `aiterm-setup`が、命令の場所を`~/.config/aiterm-mcp/delivery-provider.json`へ残す。残せなければ成功にしない（`delivery_provider_failed`）。
- `dist/setup-integrations.js`に`ensureCodexParentSteer(home, options)`を足す。`aiterm-setup`を通らない導入（コンテナの起動時など）が、
  Codexの親配送のhookを登録する入口。homeを引数で受け、その下だけを書く。動いているCodexは要らない。登録済みで承認済みなら何も書かない。
  失敗は投げずに`{status:"failed", reason_code}`で返す。`writeDeliveryProvider(home, registration)`も同じ所から出す。
- 今までの動きは変えていない。Aiterm自身の親配送、hookの登録の形、`aiterm-setup --codex-steer`はそのまま。

## [0.55.4] - 2026-10-06

### 変更

- 止まっているCodex・Grok・Cursorの席へ`pty_send`で新しいturnを送る時、起動直後のための5秒の確かめを待たない
  （ADR 0097）。受け付けを返すまで毎回5.4〜5.7秒かかっていた。画面を500msおきに11回続けて読む入力受付の確かめ
  （ADR 0014）を、2通目以降の文にも毎回通していた。連携元の本番で、Codexの席への新しいturn17通が
  5,686〜5,858msに揃っているのを見た。
  - 席のharnessが自分の記録（Codexのrollout、Grokの`events.jsonl`、Cursorのtranscript）で「この起動でturnを1つ終えていて、
    次のturnを始めていない」と示している時は、100msおきに2回続けて画面が入力待ちなら送る。
  - 実物の席での受け付けまでの時間: Codex 5.6秒→0.66秒、Grok 5.6秒→0.65秒、Cursor 5.4秒→0.41秒（Linux）。
    Macは5.8秒→0.75秒、Windowsは6.5秒→1.4秒（Codex）。
  - 起動直後の最初の文と、記録の上でturnが動いている間に届いた文は、今までどおり11回の確かめを通る。
  - 起動時prompt、`agent_configure`の後、利用上限のmodalを閉じた直後の確かめは変わらない。Claudeの席は元から
    この確かめを通らない。
  - 道具の返りの形と断りの文面は変わらない。

## [0.55.3] - 2026-10-06

### 修正

- Claude Code親からの呼び出しを誤りで返す時、その呼び出しの置き場（Aiterm stateの`claude-parent-hooks/<tool_use_id>/`）を
  返す前に消す（ADR 0096、`aiterm-steer-delivery` 0.2.3）。Claude Codeは誤りの返りで`PostToolUse`のhookを走らせないので、
  `request.json`だけの置き場が、1日後の見回りまで残っていた。連携元の本番で、`harness: "claude-code"`へ`write_scope`を
  付けて断られた`agent_launch`の置き場が残っているのを見た。
  - 消すのは、配送を結んでいない置き場だけ。配送を結んだ後に誤りで返した呼び出しの置き場は、今までどおり残す。
  - 入力の検査で断る返りと、handlerの例外から作られる返りでも消す。
  - Claude Codeが自分で断った呼び出し（引数が道具の定義に合わない）と、Claude側で打ち切られた呼び出しは、Aitermへ
    返りが渡らないので、今までどおり1日後の見回りが消す。
  - 道具の返り、配送の記録、hookの登録は変わらない。`aiterm-setup`の流し直しは要らない。

## [0.55.2] - 2026-10-06

### 修正

- 会話欄か入力欄に`esc to interrupt`の語があるだけのClaude Codeを、動作中と読まない（ADR 0095）。回答や依頼文に
  この語がある席は、turnが終わった後も`pty_observe`が`busy`を返し続けていた。起動時promptにこの語があると、送る前に
  開始を確認した事になっていた。動作中の印として数えるのは、Claude Codeが自分で出す足元の行と進行行だけにする。
  動いている間の読みは変わらない。
- 会話欄に`esc to interrupt`の語があるだけのCodexを、動作中と読まない（ADR 0095）。回答にこの語が残ったCodexの席は、
  止まった後も`pty_observe`が`busy`を返し、次の`pty_send`が差し込み（`agent_steer`）として返っていた。Codexは文を
  新しいturnとして処理するが、呼び出し側には完了待ちの手段も親への配送も渡らなかった。動作中の印として数えるのは、
  Codexが自分で出す形（`(5s • esc to interrupt)`。括弧の中に経過時間、`•`、語）だけにする。

## [0.55.1] - 2026-10-06

### 修正

- Claude Code親への配送で、道具の呼び出しごとの置き場（Aiterm stateの`claude-parent-hooks/<tool_use_id>/`）が、
  回答が届いた後も残っていたのを片付ける（ADR 0094、`aiterm-steer-delivery` 0.2.2）。届いた子1つにつき置き場が
  1つ増え、Windowsの一時置き場では再起動でも消えなかった。
  - 届いた置き場は、Aitermがhookの出し終えた記録を確かめた時に消す。消せなくても配送は成功のまま返す。
  - 届かなかった置き場と、配送を結ばなかった置き場（誤りで返った呼び出し、打ち切られた呼び出し）は1日残し、
    次の依頼の`PreToolUse`のhookが消す。依頼元のClaude processが居て配送を待っている置き場は、何日たっても残す。
  - 会話終了のhookは、読めない記録が1つあっても止まらず、その会話の残りの依頼を閉じる。
  - 0.55.0以前が残した置き場は、更新後に最初の依頼のhookが走った時に、上の決まりで消える。
  - 道具の返り、配送の記録、hookの登録は変わらない。`aiterm-setup`の流し直しは要らない。

## [0.55.0] - 2026-10-06

### 変更

- `agent_launch`は、起動時promptの開始を確認できなかった返り（`initial_prompt.status`が`submitted_unconfirmed`）に
  `isError`を付けない（ADR 0093）。sessionは立ち、promptは入力欄を離れ、親への配送も登録済みなので、状態は
  `initial_prompt`と本文で伝える。本文には「turnの開始は未確認（reason=…）。再送もagentの起動し直しもしない。
  確かめる時は pty_observe」の案内が付く。誤りの印でこの状態を見分けていた呼び出し側は、`initial_prompt.status`を見る。
  送信の途中で失敗した起動は、今までどおり誤りで返る。`remote`付きの起動は、現地が旧版で誤りを返しても同じ形で返す。

### 修正

- Claude Code親が起こした子の回答が、親へ届かない事があった。開始未確認の返りを誤りで返していて、Claude Codeは
  誤りの返りでは受け口のhook（`PostToolUse`）を走らせない。配送は`sending`のまま残り、返りの本文は「回答は自動配送する。
  回収は不要」と案内していた。上の変更で、受け口が出来て回答が届く。
- 動いているClaude Codeを、入力待ち（`idle`／`composer_ready`）と読む事があった。Claude Code（2.1.289〜2.1.291で確認）は、
  複数行のprompt（貼り付けの形で入る）を送った後の約8秒、足元の行を`paste again to expand`へ置き換える。動作中の印に
  していた`esc to interrupt`がその間は画面に無い。複数行のpromptを付けたClaudeの子の起動は毎回、開始未確認になり、
  `pty_observe`もその間`idle`を返していた。動いている間は入力欄の上に進行行（`✶ Slithering… (3s · ↓ 225 tokens)`）が
  出続けるので、それも動作中の印にする。Linux・Mac・Windowsの実画面で確かめた。Codex・Grok・Cursorの読み方は変えていない。

## [0.54.0] - 2026-10-06

### 変更

- `pty_read(agent_transcript:true)`は、回答が空で終わったturnを誤りにせず、`text`が空文字列、`answer_empty`が`true`の
  結果で返す（ADR 0092）。`aiterm.pty-read-result.v1`へ`answer_empty`を足した（回答がある時は`false`、terminalの読み取りは`null`）。
  今までは、回答を空で終えただけのturnと、記録の形が変わって回答を読めなくなった時が、同じ
  「最終 assistant メッセージを特定できませんでした」の誤りになり、呼び出し側が見分けられなかった。
  Codex（0.160.1）は、道具で用を済ませて回答を空で終えたturnを、`text`が空の`final_answer`として記録に残す。
  誤りにするのは、回答の場所を記録から見つけられない時だけにした（文面は同じ）。

### 修正

- 親への自動配送で、Codexの子が回答を空で終えると、親へ`AGENT_RESULT_UNAVAILABLE: transcript がまだありません。
  ターン完了後に再取得してください`が`outcome=error`で届いていた。turnは終わっているので、
  「子のターンは完了しましたが、回答の本文は空でした。」を`outcome=done`で届ける。Claude Code・Grok・Cursorの子も同じ。
- Codexの回答の読み取りは、turn ID付きの本文が空の時に、turn IDの無い旧形式の本文（前のturnの物かもしれない）へ
  落とす作りだった。turn ID付きの本文が記録にあれば、空でもそれを回答とする。今のCodexは旧形式を書かず、
  実記録で前のturnの回答が返った例は確認していない。

## [0.53.2] - 2026-10-05

### 修正

- 引数なしの`aiterm-setup`が、中継（`mcp-lazy`）で包んだAitermの登録を直結へ書き戻していた（ADR 0091）。
  連携元が全席の登録を中継つきにした後、1席がsetupを流すだけで、Claude Code・Codex・Grok・Cursorの4つの設定が直結へ戻り、
  本体を眠らせておく節約が次の書き直しまで消えた。Codexは`mcp add`で作り直されるので、待ち時間（`startup_timeout_sec`・
  `tool_timeout_sec`）と`env_vars`も一緒に消えた。
  commandが`mcp-lazy`で始まる名前の実行ファイルで、argsが直結の登録のcommand＋args（中継のflagを`--`の前に置いた形も含む）なら、
  同じ登録と数えて書き直さない。包んでいる本体のpathが違う時は、今までどおり直結の登録へ書き直す。

## [0.53.1] - 2026-10-05

### 修正

- 0.53.0で、Grokにログイン済みなのに`agent_auth`の`status`が`blocked`（認証が必要）を返す事があった。
  `grok models`は、生きているログインでも古いtokenを取り直す回だけ`You are not authenticated.`と答える事がある
  （macbook、Grok 1.0.46。1回目は未認証、同じ時刻に`auth.json`が更新され、2回目からは認証済み）。
  「未認証」の答えは1回では決めず、1.5秒置いてもう1回聞く。2回とも未認証の時だけ`blocked`にする。

## [0.53.0] - 2026-10-05

### 追加

- `agent_auth`の`start`に`relogin`を足す（既定false）。trueの時は、公式の状態が認証済みでも公式ログインを開始し、
  `session_id`付きの結果を返す（`authenticated`かつ`session_id:null`は返さない）。別のアカウントへ入り直す時と、
  ログインの期限切れを状態から見抜けない時に使う。Aitermは資格情報を消さず、置き換えは公式CLIが行う。
  公式CLIがログインを始めた時点で元のログインを消す事がある（Codex 0.160.0の`codex login --device-auth`は、
  始めた時点で`auth.json`を消し、途中で`cancel`しても戻らない。期限切れのログインの写しで確認）。
  Claude CodeとCursorは、途中で`cancel`すれば元の資格情報が残った（無効な資格情報で確認）。
  結果の形（`aiterm.agent-auth-result.v1`）は変えていない。
- `agent_auth`の`status`（sessionなし）が、Grokの認証状態を答える。今までは「公式ログインsessionの終了結果で確認します」の
  `blocked`だけだった。`grok models`が`You are not authenticated.`と答えれば`blocked`、答えなければ`authenticated`。
  これに伴い、Grokが認証済みの時の`start`（`relogin`なし）は、何も起こさず`authenticated`を返す（今までは毎回ログインを始めていた）。

### 修正

- 期限が切れたCodexのログインを、`agent_auth`の`status`と`start`が`authenticated`と返していた（ADR 0090）。
  `codex login status`は`auth.json`の有無だけを見て、ログインから30日でrefresh tokenが切れた後も「Logged in」と答える
  （2026-10-05、Codex 0.160.0、BellTeamのコンテナ）。`start`は入り直しを始めず、`auth.json`の名前を手で変えるまで戻せなかった。
  「Logged in」の時は公式App Serverへ`getAuthStatus`、`account/read`の順に聞き、`account`が`null`なら
  `status`は`blocked`（「Codexのログインの期限が切れています」）、`start`は入り直しを始める。
  生きているログインへ余計なtokenの取り直しはかけず、資格情報のfileも読まない。
  App Serverがこの問い合わせを知らない旧版のCodexでは、今までどおり`codex login status`の答えに従う。
- Cursorの公式statusが`Logged in (unable to fetch user details)`と答える時（無効なtoken。期限切れか通信できないかは分からない）、
  `authenticated`でなく`failed`を返す。入り直しは`relogin:true`で始められる。
- Grokのログインが無い・切れている時、`agent_launch`が30秒待ってから`unrecognized_screen`で返っていた。
  Grokが起動してすぐ自分で始めるサインイン画面（`Approve in your browser to finish signing in`）を見分け、
  すぐ`startup.status: blocked`／`reason: startup_dialog`で返す。Codexのサインイン画面も同じ`startup_dialog`のまま、
  種別を「サインイン画面（ログインが必要）」と読む。

### 分かっている限界

- Claude Codeの期限切れは、`status`では見抜けない（`claude auth status --json`が`loggedIn:true`と答える）。
  `agent_launch`は通り、最初のturnが認証の誤りで終わる。入り直しは`relogin:true`。
- Cursorのログインが無効な時、`agent_launch`はsessionを作る前に
  「Cursor model catalog を取得できません: Error: Authentication required…」の誤りで返る（今までと同じ）。

## [0.52.3] - 2026-10-05

### 修正

- Claude Code親の配送hookの登録を、`args`を使わずshellを通す1行で書く（aiterm-steer-delivery 0.2.0、ADR 0089）。
  Grokは共有の`~/.claude/settings.json`のhookも動かすが、`args`を落として`command`だけを動かす。
  0.52.2までの`command=node, args=[claude-parent-hook.js]`の形では、Grokがnodeだけを起こし、nodeがhookの入力を
  scriptとして読んで、会話の終わりのたびに`[stdin]:1`で失敗の記録を残していた（Grok 1.0.46、LinuxとWindowsで再現）。
  POSIXは`exec '<node>' '<hook>'`、Windowsは`& '<node>' '<hook>'; exit (Get-Variable LASTEXITCODE -ValueOnly)`と
  `shell: "powershell"`。`aiterm-setup`（`--hooks-only`も）を流すと、0.52.2までの登録をこの形へ置き換える。
  Grokから起こされたhookは何もせず0で終わる。PreToolUseのhookは、間に挟まるshellではなくClaude Code本体を
  依頼元として記録する。
- Windowsで、Claude Code親へ子の回答が届いているのに、配送が`CLAUDE_PARENT_HOOK_CLOSED`（結果不明）で終わる事があった。
  process表を読む間（約1秒）に受信hookが本文を出し終えて終わると、出し終えた後のhookを「途中で終わった」と数えていた。
- `diagnostics`の親配送hookの状態は、0.52.2までの登録と新しい登録のどちらも「登録済み」と読む。

### 注意

- 0.52.2以前へ戻す時は、旧版のinstall前に`aiterm-setup --remove-claude-parent-hooks`を実行する。
  0.52.2以前は新しい形の登録を自分の物と数えず、もう1組を足す。
- Windowsでは、子の回答を待っているhook1つにつき、Claude Codeが起こすPowerShellのprocessが1つ残る。

## [0.52.2] - 2026-10-05

### 修正

- 0.52.1で、socketの置き場（`claude-tmux-sockets`）ごと無くなったagent sessionへの送信が、
  `ENOENT: … .agent-send.lock`という生のエラーを返していた。0.52.0までは
  「入力受付状態になりません。文字列は送信していません。」の断りだった。連携元が「文字列は送信していません」で
  未送信を見分けている時、0.52.1ではこの場合だけ見分けられなかった。送信の順番を守るlock（ADR 0088）を
  置き場に作れない時は、lockを取らずに進め、今まで通りの断りを返す。置き場が無ければsessionにも届かず、
  守る相手が無い。sessionだけが無くなった時（置き場は残る）の断りは、0.52.1でも変わっていない。
- 0.52.1で、送信の途中で終了したprocessのpidを別の生きたprocessが使い回すと、そのagent sessionへの送信が
  `AGENT_SEND_BUSY`で断られ続けた。lockの持ち主をpidだけで見ていたため。`pty_close`してもlockが残り、
  閉じて同じIDで起動し直しても同じ断りだった。生きて見える持ち主は、processが始まってからの経過と
  lockを作ってからの時間を比べて本人かを確かめ、lockより後に始まった別のprocessなら片付ける。
  片付けの途中で残った印は、5秒より古ければ、pidが生きて見えても残った物と読む（その時の断りは今までと同じ文面）。
  `pty_close`は、使い回されたpidのlockと古い印も片付ける。OSへの照会は、送信が実際に重なった時と、
  閉じる時にlockが残っていた時だけ行う。

## [0.52.1] - 2026-10-05

### 修正

- 同じagent sessionへの`pty_send`が重なると、後の1通が断られる事があった（ADR 0088）。Aitermは送る時点の子の状態を見て
  差し込みか新しいturnかを決めるが、見てから送り終えるまでの間に起動直後の入力受付待ち（最長30秒）が挟まり、
  その区間を守るものが無かった。Claude Codeでは2通ともturnの印が無いと読み、後の1通が
  「operation_idなしのClaude turn が未解決です」で断られた（文は打たれない）。Codex・Grok・Cursorでは断りにならず、
  同じ入力欄へ2通が続けて貼られ、1行につながって届いた。同じsessionへの送信（`pty_send`、`claude_turn issue`、起動時prompt）を
  1本ずつ通し、後の1通は前の1通が終わってから振り分け直す。順に送った時と同じ結果になり、Claude Codeへ重なった後の1通は
  `mode=agent_steer`で返る。前の1通を待つ分だけ返りが遅れる。待つ上限（POSIX 60秒、Windows 180秒）を越えたら、
  打鍵前に`AGENT_SEND_BUSY`と「文字列は送信していません」を返す。送信の途中で終了したprocessのlockは、次の送信が片付ける。
  公開toolの返却形式とstate schemaは変えていない。旧版へ戻す時の手当ては要らない。

## [0.52.0] - 2026-10-04

### 修正

- 席の中で起動した試験が`AITERM_STATE_BASE`を本番から引き継ぎ、`killAll`で他のsocketのagent登録まで
  削除していた（ADR 0087）。BellTeamで複数席の送信が通常PTYの`mode=sent`となり、完了待ちと回答の表示が
  失敗した。`killAll`は現在のsocketのsessionと控えに属する登録だけを消し、他のsocketの待機lockも保持する。
  試験入口は本番の保存場所・系譜・tmux環境を外して一時領域を指定する。既に失った登録は対象sessionを
  閉じて同じIDで起動し直して復旧する。登録の形式と公開toolの返却形式は変えていない。
- `pty_send`に`require_agent:true`を追加した。agent登録が無いsessionには打鍵せず、
  `AGENT_SESSION_REQUIRED`と「文字列は送信していません」を返す。連携元は、登録消失後の二重送信を避けて復旧できる。
  省略時は従来の通常PTY送信を維持する。`force:true`との併用は未送信で拒否する。

## [0.51.3] - 2026-10-04

### 修正

- 完了待ちが、子の答えを待つ間ずっと、100msごとに`tmux capture-pane`を起動していた（ADR 0085）。利用上限の知らせを、完了の見回りの
  たびに画面から確かめていたため。待ち1本で8秒に76回、4本重なった時はBellTeamのコンテナのCPUが148%だった。画面を読むのは、
  Claude・Grokが2秒に1回、Cursorが1秒に1回（1回の画面で利用上限とhook拒否の両方を見る）にした。直した版は、待ち1本・8秒で
  Claude Codeの子が4回、Cursorの子が8回。完了の見回り（100ms）は変えていない。子が利用上限で止まった時に`rate_limited`を返すのが、
  最長で2秒（Cursorは1秒）遅れる。
- 親配送の回収で、pidは居ると出るがOSのprocess表に無い持ち主を、終了として閉じる（ADR 0086）。Windowsでは、終了したprocessの
  pidが、誰かがhandleを握っている間は空かずに残る。0.51.2はこの持ち主を閉じず、この版より前のMCP processが5秒おきに照会し続けていた
  （実物で、3つのMCP processが各々1分に22〜24回）。process表にはあるが開始時刻を読めない持ち主だけ、今までどおり60秒に1回問い合わせる。
  pidが無い持ち主も、この版より前のMCP processが生きていて保存場所を消せない間は、`closed`を書いておく。
  `owner.json`の`closed_reason`に`process_gone`が増える。0.51.2へ戻しても、そのまま動く。

## [0.51.2] - 2026-10-04

### 修正

- 親配送の回収が、終了した持ち主の保存場所を残し続け、使い回されたpidを5秒おきにOSへ問い合わせていた（ADR 0084）。
  Windowsでは問い合わせがPowerShellの起動で、MCP process 1つが約2.5秒に1回起こし続けていた（実物で、長く動く4つが85秒に約260回。
  保存場所は約1,620）。macOSでは`ps`。記録を引き取り終えた保存場所は、自分で閉じた持ち主とpidの無い持ち主のものを消す。
  pidが別のprocessへ使い回された持ち主は`owner.json`を`closed`へ書き換え、どの版の回収にも照合を繰り返させない。
  開始時刻を照合できない持ち主は60秒に1回だけ問い合わせる。この版より前のMCP processが同じ置き場で生きている間は、保存場所を消さない。
  `owner.json`に`removal_safe`と`closed_reason`が増える。前の版へ戻しても、そのまま動く（前の版はこの2つを読まない）。
- Windowsの開始時刻の照会が、CommandLineを読めないprocessを結果から落としていた。pidがserviceへ使い回された時に、
  別のprocessと確かめられなかった。
- `pty_observe`の`activity.post_startup_process_count`で、Aitermがprocessの一覧を引くために起こすprocess
  （`ps`、WindowsのPowerShellとそのconsole host）を数えない。Windowsで、何もしていない席の数が0と2を行き来していた。

## [0.51.1] - 2026-10-04

### 修正

- `pty_observe`の`activity.post_startup_process_count`で、harnessが立て直した起動時のprocessを数えない（ADR 0083）。
  Cursorは起動時にstdioのMCPを立て、最初のつなぎが済むと止めて立て直す。つながるのが遅いMCPがあると、立て直しが
  起動完了の後になり、何もしていない席で数が残っていた（実物で、直結3・中継ごし4）。起動時のprocessが終了していて、
  同じ親の下に同じargvで立っているprocessは、その立て直しとして扱う。その下で動くprocessは今までどおり数える。
  この版より前のAitermが起動したagentは、今までどおり数える。

## [0.51.0] - 2026-10-04

### 追加

- `aiterm-delivery-wake --parent <codex|claude|cursor>`。MCPの本体を使う時だけ起こす中継（`mcp-lazy`）の後ろで、眠っている本体を
  親配送の引き取りのために起こすべきかを返す（ADR 0082）。終了した持ち主がその種類の親の配送を持ったままならexit 0、
  無ければexit 1。何も出力せず、子processを起こさない。同じ判定を回す席のうち1席だけが起こす。
  中継には先行起動の判定として渡す（`MCP_LAZY_WAKE_COMMAND`）。

### 変更

- `pty_observe`の`activity.post_startup_process_count`で、中継`mcp-lazy`の直接の子を数えない（ADR 0082）。
  中継は道具を初めて呼ばれた時に本体を自分の下に起こすので、中継ごしの席は道具を一度使うと数が0へ戻らなかった。
  見分けるのは、親の起動時のargvの先頭のbasenameが`mcp-lazy`で始まること。その下で動くprocessは今までどおり数える。

### 修正

- Cursor親の受け取りprocess（`cursor-parent-receive`）が、親のCursorが終わった後も残り、後から完了した子の回答を引き取っていた
  （aiterm-steer-delivery 0.1.12）。Cursorの背景shellは親から切り離されて動くので、席を閉じても最長24時間残る。
  引き取られた回答は`submitted`になるが、読む相手は居ない。受け取りprocessは、出力の読み手が居なくなったら引き取らずに終わる。
  その配送は`sending`のまま残り、24時間で`CURSOR_PARENT_DELIVERY_UNCLAIMED`になる。本文は今までどおり記録に残る。

## [0.50.0] - 2026-10-04

### 変更

- 新しい端末の環境を、その端末を開いたMCP processの環境にした（ADR 0081。POSIXのtmux。Windowsのpsmuxは元からこの動き）。
  今までは、tmuxのserverを最初に起こした呼び出し元の環境が、後から開く全部の端末へ入っていた。別の呼び出し元の
  `PATH`や`npm_config_prefix`、その呼び出し元だけが持つ変数が、名指ししていなくても端末に入る。
  - harnessがMCP processへ渡す環境が少なければ、端末の環境もその分だけになる。Codexは既定で`HOME`・`PATH`・`SHELL`・`TERM`の
    4つしか渡さない。要る変数は`~/.codex/config.toml`の`[mcp_servers.aiterm]`に`env_vars`で名前を並べる。
  - `AITERM_SESSION_ID`・`AITERM_AGENT_*`・`TMUX`・`TMUX_PANE`は継がない（今までどおり、端末ごとに付く）。
  - `env_vars`は今までどおり使える。`pty_list`の`env_keys`で読めるのは、`env_vars`で名指しした値と`AITERM_SESSION_ID`だけ。
  - 同じtmuxのserverを、前の版のMCP processと並んで使える。前の版が開く端末は今までどおり動く。

### 修正

- 利用者の`~/.tmux.conf`を読んでいた。空のconfigを指す`-f`を`new-session`の引数として渡していて、tmux本体には届いていなかった。
  READMEの「`-f /dev/null`で起動し、`~/.tmux.conf`を読まない」のとおりにした。
- tmux 3.2未満で端末を1つも開けなかった（`new-session -f`を知らず「unknown option」で落ちる）。3.1cで開けることを確かめた。

## [0.49.0] - 2026-10-03

### 追加

- `pty_observe`に、agent sessionを閉じると失うものを数える2項目を足した（ADR 0080）。`activity.post_startup_process_count`は、起動準備が完了した時点に居なかったprocessの数（裏で動かしている作業。起動直後の1分に始めたものも数える）。`pending_child_deliveries`は、そのsessionが親として待っている、まだ届け終えていない子の結果の数。数えられない時はnullで、0と区別する。

### 修正

- 会話が長いClaude Codeのsessionが、入力待ちでも`pty_observe`で`unknown / unrecognized_screen`と出ていた。起動時の見出し「Claude Code」が画面の取得範囲から流れ出ると読めなかった。見出しが無い時は入力欄の形で読む。
- `aiterm-setup`（`aiterm-update`の中でも走る）と`--remove-cursor-parent-hooks`が、gpt-connectorのCursor hookを`~/.cursor/hooks.json`から消していた。自分のhookを名前の部分一致で探し、`cursor-parent-hook.js`が`gpt-connector-cursor-parent-hook.js`にも当たっていた。file名の境目まで見る（aiterm-steer-delivery 0.1.10）。
- `aiterm-setup`が、Claude Codeの`settings.json`を中身が同じでも書き換えることがあった。他の道具が後からhookを足していると、Aitermのentryを末尾へ移していた。同じ中身で登録済みなら並びを保つ（aiterm-steer-delivery 0.1.10）。
- `pty_send`が「TUI が入力受付状態になりません」で断る時、その時の画面の読み（`state=… reason=…`）を文の末尾へ付ける。承認や確認のmodalの時は待たずに断るが、どの画面だったかが残らなかった。
- BugHubへの報告で、`observed_at`を秒へ切り捨てていた。記録の時刻はミリ秒まで持つので、エラーを記録した直後（同じ秒の中）の自動送信は、受け口に「記録が観測より後」として断られる作りだった（記録は失われず、次の送信の機会まで届くのが遅れる）。切り捨てず、載せる記録のどの時刻よりも前にしない。
- 実行中のCursor・Grokへ文を差し込む時、待ち行列の表示が5秒より遅い端末で`STEER_NOT_QUEUED`になっていた（Windowsの実機で、送ってから表示まで8〜9秒）。文は待ち行列に入っていて、今のturnの後に別のturnとして動いていた。子のturnが続いている間は、表示を30秒まで待つ。

## [0.48.0] - 2026-10-03

### 追加

- 実行時エラーをBugHubへ報告する仕組み。既定では無効で、何も送らない。`aiterm-runtime-errors reporting enable`で明示して有効にし、かつBugHubの持ち主が置いた合鍵のファイルがある端末だけが送る。宛先は合鍵のファイルから読む。送るのは別processで、きっかけはエラーの記録・解決や開き直し・MCPの起動（未報告がある時だけ、多くても1時間に1回）と`aiterm-runtime-errors report`。応答の署名まで確かめた時だけ受け取り済みにする。`aiterm-runtime-errors reporting status`で状態を見られる。
- 報告を有効にした端末は、工場の収集設定が無くても実行時エラーの記録が有効になる。

### 修正

- 試験が、わざと起こした失敗を利用者の実行時エラーの記録へ書いていた（CIを走らせる端末で、試験のたびに1件増えていた）。試験の記録先を一時フォルダへ向けた。製品の動きは変わらない。

## [0.47.1] - 2026-10-03

### 修正

- 混んだ端末で、agentの画面が描かれる前に入力受付の待ち（30秒）が切れ、`agent_launch`が`reason=unrecognized_screen`で初手を送らなかった。画面が起動コマンドの表示のままの時だけ、起動から50秒まで待つ。描かれた後の画面の扱いと、50秒でも描かれない時の未送信の返し方は変わらない。
- Codex・Claude Code・Cursorを親にしたMCP processが、5秒おきに全processの一覧を2回ずつ取っていた（POSIXは`ps -axww`、WindowsはPowerShell）。processの多い端末でCPUを使い続け、その間MCPの応答も止まっていた。5秒おきの確認は他の持ち主のpidの存在だけを見て、開始時刻の照合は初めて見た持ち主と60秒に1回だけ、対象のpidに絞って行う。配送記録を引き継ぐ条件は変わらない。終了直後に同じpidが再利用された時だけ、引き継ぎが最長60秒遅れる。

## [0.47.0] - 2026-10-03

### 追加

- `aiterm-setup --hooks-only`。Claude Code・Cursorの親配送hookだけを登録し、依存準備、端末の実動作確認、MCP登録、Codex Steerには触れない。MCP登録を利用者や他の製品が管理する環境向け。結果は`aiterm.parent-hooks-result.v1`で返し、登録済みなら設定を書き換えない。
- `diagnostics`が2つ目のtextで親配送hookの状態（`aiterm-mcp.parent-delivery-diagnostics.v1`）を返す。Claude Code・Cursorそれぞれの`status`と`reason_code`、呼出元のclientに当たる`caller_status`を持つ。hookが無いと`CLAUDE_PARENT_HOOK_UNAVAILABLE`で送信が拒否されるのに、診断は`ready`だけを返していた。1つ目のfactory向けJSON（`aiterm-mcp.factory-diagnostics.v1`）は項目も`overall`の意味も変えていない。

### 修正

- npmのprefixを利用者ごとの場所へ向けた環境（`npm_config_prefix`など）で、共通の場所へ導入した`aiterm-setup`が`global_package_failed`で失敗していた。npmの現在のglobal rootに加え、実行中のNodeの既定のglobal rootにある当packageも導入先と認める。npm一時cacheとsource checkoutは引き続き登録しない。
- `aiterm-setup`（`aiterm-update`からの実行を含む）が、CodexとGrokの登録を毎回公式CLIで作り直し、利用者が足した項目（`tool_timeout_sec`など）を落としていた。登録が同じなら書き直さない。

## [0.46.1] - 2026-10-02

### 修正

- 認証PTYが閉じられた、またはbackend再起動で失われた場合、`agent_auth`の`status`は`failed`、`cancel`は取消済みの`blocked`を返し、`session_id:null`で再開始できる。通常PTY・harness不一致・記録の破損や読取り失敗は引き続きエラーとする。

## [0.46.0] - 2026-10-02

### 追加

- 公開tool `agent_auth`。Claude／Codex／Grok／Cursorの公式認証を共通のstart・status・cancelで進め、公式URL・device code・入力待ちを`aiterm.agent-auth-result.v1`へ返す。CLI差はharness adapterへ閉じ、資格情報は公式CLIだけが保存する。Claudeの公式初回案内も同じ認証PTYで進め、Grokは公式loginの終了結果を認証確認の正本にし、device codeを公式URLの`user_code`から抽出する。remoteも標準対応し、公開面は18 toolsとなる。

## [0.45.2] - 2026-10-01

### 修正

- WindowsのSteer設定を再実行すると、PowerShellのSet-Aclが監査ACLの権限まで要求し、Network Serviceで失敗していた。所有者とDACLの変更だけを.NETのAPIへ渡し、再実行時も追加権限を要求しない。
- macOSのAqua外でmodel照会のCLIが応答前にエラー終了すると、標準入力を保持する処理が終了を認識せずtimeoutしていた。CLIの終了で入力保持も終え、元の終了コードとstderrを返す。
- macOSの長いTMPDIRで`remote`呼び出しが`REMOTE_CONNECT_FAILED`（`ControlPath too long`）となっていた。POSIXのSSH共有ソケットを短い`/tmp`の専用領域へ置き、OpenSSHの作成時suffixまで含めて98 bytesに収める。state rootごとの分離、process間の接続共有と`ControlPersist=600`によるcleanupを保つ。共有領域の所有者・権限・種類が不正なら`REMOTE_CONTROL_DIR_INVALID`で止め、既存領域を変更しない。公開APIとstate schemaは変わらず、旧版への巻き戻しは通常のnpm installとMCP client再起動で行える。

## [0.45.1] - 2026-10-01

### 修正

- POSIXでagent TUIへ256byteを超える本文を送ると、TUIが別々の貼り付けとして受け取っていた。256byteのchunkごとに`paste-buffer -p`で包んでいたためで、Claude Codeでは切れ目にかかった画像pathが画像として読まれず、最後の短い貼り付けが入力欄の先頭へずれた。本文全体を`ESC[200~`／`ESC[201~`で1回だけ包み、中身はchunkのまま流す（Windowsと同じ形）。判断はADR 0075。

## [0.45.0] - 2026-09-30

### 変更

- `pty_read({ rtk: true })`のreducerの手本をrtk 0.42.0から0.50.0へ上げた。
  - grep：rtkの上限（全体200行・1ファイル25行）に収まる間は、grepの出力をそのまま返す。これまでは件数の見出しを付け、長い行を80字で切っていた。上限を超えた時だけファイルごとにまとめ、長い行は検索語の周りを残して切り、省いた分を`+N more in <file>`／`+N more files`で書く。まとめた形が元より長ければ元を返す。
  - pytest：件数の見出しの下の罫線をやめた。pytestが報告の前に落ちた時（`INTERNALERROR>`、`ERROR: `）は、`Pytest: No tests collected`にせず汎用削減へ戻す。
  - 縮めた結果が元より多くのトークンを使う時は、reducerを適用しない（rtkの`never_worse`）。
  - pytestとgrepの回帰見本は、公開版rtk 0.50.0の実行結果から取り直した（recallの案内行は除く）。`FAILED`要約行の理由を全文残す違いは従来どおり。

### 修正

- `git log`のreducerが、何も書かずに10件で打ち切っていた。件数（`-n N`／`-N`／`--max-count`）か範囲（`A..B`）を指定したlogは打ち切らない。件数を指定した時は、rtkと同じく1行の幅を120字にする。指定が無い時は10件にして、`[+N more commits]`で終える。

## [0.44.1] - 2026-09-30

### 修正

- `agent_models`のGrokが、ときどき`MODEL_CATALOG_INVALID: initializeの応答がありません（exit=0 … stdout=0bytes）`で失敗していた。要求を書いてすぐ標準入力を閉じていたため、grok 1.0.41がinitializeの処理中に入力の終わりを受けて、応答せずに終わっていた。ClaudeとGrokは、応答が出力に現れるまで標準入力を開けておき、現れてから閉じる。macOSのAqua外（launchd経由）でも同じ待ち方をする。

## [0.44.0] - 2026-09-30

### 追加

- 公開tool `agent_models`。harnessを指定すると、そのharnessが今選べるmodel IDとreasoning effortを返す（`aiterm.agent-models.v1`）。promptもturnも送らない。取得不能は`MODEL_CATALOG_UNAVAILABLE`、形式異常は`MODEL_CATALOG_INVALID`で、別の一覧へfallbackしない（ADR 0074）。
  - Codex：公式App Serverの`model/list`。modelごとのeffortと既定effortを返す。`include_hidden`で隠しmodelも返す。
  - Claude Code：stream-jsonの制御要求`initialize`の`models`（Agent SDKの`supportedModels()`と同じ）。hookとMCP serverを止め、sessionを保存しない。`ultracode`はeffort対応modelへadapterが足し、`adapter_efforts`で示す。
  - Grok：`grok agent stdio`の`initialize`の`_meta.modelState`。modelごとのeffortを返す（`grok models`はeffortを出さない）。
  - Cursor：`cursor-agent models`を、素のmodel IDと`<model>-<effort>`で作れるeffortへ分ける。
- `spawnAgentControlCommand`がstdinを渡せるようにした。macOSのAqua外（launchd経由）でも入力をつなぐ。Windowsの`.cmd`は空白を含むpathを引用する。

## [0.43.7] - 2026-09-29

### 修正

- Cursor CLIの親で、子の回答が作業中にもidle中にも届かなかった（Linux・macOS）。Cursor CLIはMCPを削った環境で起動し、hookと背景の受信processは画面側の環境で起動する。state rootの置き場（XDG_RUNTIME_DIR・TMPDIR・AITERM_STATE_BASE）が割れ、hookが配送記録を見つけられずに何もしていなかった。hookと受信processは、同じ利用者の置き場の候補のうち配送記録のある方を使う（aiterm-steer-delivery 0.1.8）。
- Cursor CLIのmodelはtool結果のstructuredContentを見ないため、idle中に受け取る背景コマンド（wait_process）を知らずにターンを終えていた。Cursor親への結果の本文にもそのコマンド行を書く。

## [0.43.6] - 2026-09-29

### 修正

- Cursor CLI（cursor-agent）の親を、Cursor親として見分けていなかった。CLIはMCPのinitializeで`"Cursor"`と名乗り、`"cursor-vscode"`（Desktop）しか見ていなかったため、子の回答は汎用の`wait_process`でしか受け取れなかった。今はDesktopと同じく、作業中は次のtool返りへ差し込み、idle中は背景受信で届く（aiterm-steer-delivery 0.1.6、紅蓮氏の報告）。
- WindowsのCursorは、hookのstdinのJSONの先頭にBOMを付ける。そのまま読んで失敗していたため、作業中の差し込みが起きず、配送が`sending`のまま止まっていた。先頭のBOMを落とす（aiterm-steer-delivery 0.1.7、紅蓮氏の報告）。

## [0.43.5] - 2026-09-29

### 修正

- `aiterm-setup --codex-steer disable`の後、Aitermのhookが居た位置の承認記録が`config.toml`に残っていた。空いた位置の記録を消す（aiterm-steer-delivery 0.1.4）。
- Steerの導入で、別のCODEX_HOMEで動くCodex（同じ端末の他の利用者やBot）まで再起動待ちに数えていた。Linuxではhookを入れたCODEX_HOMEのものだけを数える（aiterm-steer-delivery 0.1.5）。

## [0.43.4] - 2026-09-29

### 変更

- CodexのSteer（`aiterm-setup --codex-steer enable`）を、Codex Desktopの無い端末とLinuxにも広げた。公式Desktop（macOS・Windows・Linux）の同梱CLIを先に使い、無ければ通常のCodex CLI（0.154以上）を使う。以前はmacOS・WindowsのDesktopだけで、Linuxは`unsupported`だった（aiterm-steer-delivery 0.1.3）。

## [0.43.3] - 2026-09-29

### 修正

- `aiterm-setup --codex-steer disable`で、Aitermのhookを外すと後ろにある他製品・利用者のCodex hookの位置がずれ、Codexの承認と合わなくなって止まっていた（aiterm-steer-delivery 0.1.1で修正、gpt-connectorの担当が見つけた）。位置が動くhookの承認を新しい位置へ写してから書き換える。

## [0.43.2] - 2026-09-29

### 修正

- 起動元のAitermと子のagentとで状態の置き場が割れ、子の完了が親へ届かないことがあった（rabbitでCodex・Cursor・Grokを親にした時に再現）。Aitermは置き場を`XDG_RUNTIME_DIR`から決めるが、Codex等が起動したMCPの環境にはこの変数が無く、子のpaneの環境にはあるため、子のStop hookが別の場所へ完了を書いていた。子の起動時に自分の置き場を`AITERM_STATE_BASE`で渡し、子とhookはそれを最優先で使う。

## [0.43.1] - 2026-09-29

### 修正

- Codexを親にすると、子のClaude Codeの完了が親へ届かないことがあった（rabbitで再現）。子へ渡すStop hookが`node`をPATHから探す形で、Codexが起動したAitermのPATHにnodeの場所が入っていない端末では、hookが動かず完了の記録が書かれていなかった。hookのnodeは絶対pathで呼び、Homebrewの版付きの実体は更新でも残るopt側へ置き換える。
- Windowsで、PATHを固定したMCP登録（Cursor等）から起動されたAitermがpsmuxを見つけられなかった（foxで再現）。利用者用に加えて、PC全体用のWinGet Links（`C:\Program Files\WinGet\Links`）も探す。

## [0.43.0] - 2026-09-29

### 変更

- 親への配送（Codexの公式キュー＋同期hook、Claude CodeのasyncRewake hook、Cursorのhook＋背景受信）の本体を、共通パッケージ[aiterm-steer-delivery](https://github.com/kitepon/aiterm-steer-delivery)へ移した。保存場所、hook command、entrypointのファイル名、案内文、配送の挙動は変わらない。旧中継（relay）はAitermに残す。他の製品（Peertable、gpt-connector）も同じパッケージで配送する。判断はrepositoryの`docs/adr/0073-parent-delivery-module.md`。
- Codex Steerの導入で、導入前から動いているCodexを再起動待ちとして見分ける時、引用符付きのコマンド行も照合する（Windowsで見落としていた）。

## [0.42.2] - 2026-09-28

### 修正

- Codexの利用上限を、pane logの末尾16KBに「You've hit your usage limit」があるかで判定していた。上限が明けた後の古い知らせだけでなく、道具の出力や依頼文にこの文字が入っただけでも`rate_limited`と誤判定していた（BellTeamの記録で4件）。Codexはturnが上限で終わると`task_complete`の`error`へ本文と`codex_error_info: "usage_limit_exceeded"`を書くので、完了待ちの中でこれを見て`rate_limited`を返す。`token_count`の`used_percent`は100%のまま返事が続くことがあるので使わない。判断はrepositoryの`docs/adr/0072-claude-codex-usage-limit.md`。

### 変更

- BellTeam向けの合間の言葉に、Codexがturnをエラーで終えた時の本文を`kind: "error"`で含める。

## [0.42.1] - 2026-09-28

### 修正

- Claude Codeの利用上限の知らせを、pane logの末尾16KBから探していた。上限が明けても古い知らせがlogに残るため、次のturnの最初の見回りで`wait_process`が`rate_limited`を返し、実際には動いているturnやAPIエラーで終わったturnを取り落としていた。入力欄の下に出る知らせを今の画面から探す。この知らせは次のturnが始まると消える。会話欄や依頼文に残る上限の文は数えない。

## [0.42.0] - 2026-09-28

### 追加

- BellTeamとの連携用に、`pty_observe`がBellTeamからの要求にだけ、実行中のturnで書かれた作業の合間の言葉を返せるようにした。ほかの呼び手に対するツールの説明、引数、結果は変わらない。判断はrepositoryの`docs/adr/0071-bellteam-interim-words.md`。

### 修正

- Cursorは記録にturnの終了を書いたあとも、しばらく画面に実行中の表示を残す。完了通知の直後に`pty_send`すると差し込みと判定し、`STEER_NOT_QUEUED`で失敗していた（手元で3回中2回）。記録の末尾がturnの終了なら新しいturnとして送る。

## [0.41.3] - 2026-09-28

### 修正

- Claude CodeがAPIエラーや安全判定の拒否でターンを終了し、Stop hookが発火しなかった場合、実行中の印が残り、次の`pty_send`を差し込みと誤判定していた。送信時に現在の印の作成後に記録された`isApiErrorMessage`を確認し、終了したターンの印だけを解除して新しいターンを開始する。過去のエラーで次のターンの印を解除せず、waiterは引き続き読取専用とする。上流APIの拒否はそのままエラーとして返す。

## [0.41.2] - 2026-09-27

### 修正

- Claude Codeのtool処理中に画面の実行中表示が消えると、`pty_send`が新規turnと誤判定し、未解決turnエラーで送信を拒否していた。Stopまで保持されるturnの印で実行中を判定し、同じturnへ差し込む。

## [0.41.1] - 2026-09-27

### 修正

- CodexとCursorの回答回収（`pty_read(agent_transcript:true)`と親への自動配送）が、作業途中の報告を回答の前につないで返していた。Codexはturnのassistant本文を`phase`を見ずに全部つなぎ、Cursorは道具呼び出しの前に書いた文も含めていた。Codexは`phase=final_answer`の本文だけを、Cursorは最後の道具呼び出しより後の本文だけを返す。`phase`の無い旧形式のCodex記録と、道具呼び出し後に本文の無いCursorのturnは従来どおり扱う。Claude CodeとGrokは元から最後の回答だけを返している。

## [0.41.0] - 2026-09-27

### 削除

- 旧互換alias `composer_agent` と、agent種別の`composer`を削除した。ComposerはCursorのmodelの一つで、現行のGrok CLIにはComposerが無いため、このaliasは常にcatalogエラーで起動できなかった。Composerは`agent_launch(harness=cursor-cli, model=composer-2.5-fast)`で起動する。`provider`／`vendor`の列挙から`composer`を外し、Claudeの親hookのmatcherからも`composer_agent`を外した。

## [0.40.3] - 2026-09-27

### 文書

- Composerの位置づけを改めた。ComposerはCursorのmodelの一つで、harnessでもGrokのmodelでもない。README・AGENTS.md・CONTRIBUTING.md・DESIGN・ツール説明から「Grok／Composer」の併記とGrok CLI presetという説明を外し、`agent_launch(harness=cursor-cli, model=composer-2.5-fast)`を案内する。旧互換alias `composer_agent`は旧Grok CLI presetのままで、現行Grok CLIでは起動できないことを説明に明記した。

## [0.40.2] - 2026-09-27

### 修正

- Composerの指定の案内が古かった。`agent_launch`の説明とREADMEは`harness=grok-cli, model=grok-composer-2.5-fast`を案内していたが、現行のGrok CLI（grok 1.0.41）のcatalogにComposerは無く、CLI自体も`unknown model id`で拒否する。その案内どおりに起動すると、catalog照合で必ず止まっていた。Composerは今Cursor Agent CLIのcatalogにあるので、`harness=cursor-cli, model=composer-2.5-fast`（または`composer-2.5`）を案内する。Grok catalogにComposer modelが無いというエラーにも、同じ指定を添える。別modelへのfallbackはしない。

## [0.40.1] - 2026-09-27

### 修正

- Cursorの送信前hookがpromptを拒否した時に、`pty_send`が成功receiptを返していた。Cursorはpromptを捨てて入力欄を空に戻すため、入力欄の残留検査では見分けられず、親は来ない完了を待ち続けた。起動時promptは理由の無い`submitted_unconfirmed`になっていた。拒否の表示（`Hook blocked with message:`）を見分け、起動時promptは`initial_prompt=failed`、`pty_send`はエラーとし、どちらも`USER_HOOK_BLOCKED`とhookの出力を返す。確認時間より後の拒否は、完了待ちが`outcome=error`で返す。`pty_observe`は`blocked`／`user_hook_blocked`を返す。
- Cursorの送信前hookが3秒の確認時間より長く動くと、拒否されても起動時promptは理由の無い`submitted_unconfirmed`で返っていた。Windowsではhookごとの起動が遅く、数本続くと3秒を超える。hookの実行中の画面（「Working」だけで`ctrl+c to stop`が無い）が続く間は、最長60秒まで結果を待つ。

## [0.40.0] - 2026-09-27

### 変更（互換性なし）

- `agent_steer`を廃止し、agent sessionへの送信を`pty_send`に一本化する。子のturnが実行中かどうかは呼び出し側に選ばせず、Aitermが送る時点の画面で見て、実行中なら現在のturnへ差し込み（`mode=agent_steer`）、それ以外は新しいturnとしてdispatchする（`mode=agent_dispatch`）。これまでは状態を知らない呼び出し側が入口を選ぶ必要があり、idleの子への`agent_steer`は何も送らず`idle`を返し、実行中の子への`pty_send`はCodex／Grok／Cursorで入力受付を30秒待って失敗、Claude Codeでは来ない完了を待つ新しいturnとして記録していた。差し込みでは新しい`event_cursor`と回答配送を作らず、完了は元の依頼へ1回だけ届く。公開toolは17になる。
- Claude Codeは、Aitermが送ったturnの印（Stop hookで消える）が残っている時だけ実行中と数える。Stop hookの実行中は画面が実行中の表示のままなので、回答直後に送った文を差し込みと取り違え、誰も完了を待たない新しいturnにしていた。

## [0.39.1] - 2026-09-26

### 修正

- `aiterm-update --host`が別端末の結果を読めず、更新に成功しても`remote_update_failed`を返していた。現地の`aiterm-update`が返す全体の結果から、現地自身の1件を取り出す。
- npmのbinをPATHへ通さず`aiterm-mcp`だけをリンクしている端末では、別端末の更新で導入した`aiterm-update`を呼べなかった。PATHに無ければ`aiterm-mcp`の実体と同じpackageの`update-cli.js`を使う。

## [0.39.0] - 2026-09-26

### 追加

- `agent_launch`と既存のPTY／agent操作toolに`remote`を追加する。SSHで入った別端末のAitermへ同じtoolを中継し、端末へ入る操作と現地のagent起動を1回で行う。接続先・鍵・パスフレーズは呼び出しごとに受け取り、保存・管理しない。Codex／Claude Code／Cursor親への回答自動配送は別端末の子にも働き、記録は旧版が読まない`remote-`付きの保存場所へ分ける。
- `pty_read(agent_transcript:true)`が`raw:true`を受け付け、削減前の回答本文を返す。
- `agent_steer`がClaude CodeとCursorの実行中turnにも差し込めるようにする。これまではCodex／Grok専用で、BellTeamのように処理中のBotへ待ち行列のメッセージを差し込む呼び出し側では、Claude Code／CursorのBot宛てがエラーになっていた。
- `aiterm-update`を追加する。この端末と`--host`で指定したSSH接続先のAitermを同じ版へ入れ替え、各端末で新しい版の`aiterm-setup --json`を実行し直す。版の解決は呼んだ端末で1回だけ行い、`aiterm-update`を持たない旧版の端末にはnpmで入れてから渡す。更新前から動いている`aiterm-mcp`の数を`running_servers`で返す。

### 修正

- Claude Code 2.1.282の番号付きログイン方式選択を、初回案内の未完了として見分ける。ログイン済みでも初回案内が済んでいないと起動のたびにこの画面で止まるため、ready timeoutを待たずに`vendor_onboarding_required`と直し方を返す。初回テーマ選択もtimeoutを待たずに確定する。
- Cursor Agentが利用上限に達した画面を見分ける。Cursorは上限時にtranscriptへ完了を書かず入力欄も戻さないため、Aitermは完了を待ち続けていた。現在の画面に上限の説明が出ていれば`rate_limited`（aiterm-waitはexit 6）として上限の説明を返し、`pty_observe`は`blocked`／`rate_limited`を返す。後ろに入力欄や実行中表示がある古い上限表示は数えない。
- Codex CLI 0.157の利用上限接近の画面（「Approaching rate limits」）を見分ける。0.157では切替先modelが`gpt-6-luna`になり、画面下の案内も`enter select · esc back`へ変わったため、Aitermはこの画面を見分けられず、次の送信が入力待ちにならないまま止まっていた。切替先modelを固定せず、新しい案内行もmodalのfooterとして扱い、従来どおり現在のmodelのまま続ける「2」だけを選ぶ。
- Claude Codeの起動時の確認画面（フォルダの信頼、Bypass Permissionsの確認）で、選択が「Yes」の行へ移ったのを画面で確かめてからEnterを送る。どちらも既定の選択が「No, exit」なので、起動直後のCLIが「↓」を取り落とすとEnterでCLIが終了していた（2.1.283で再現）。選択が動かなければ「↓」を一度だけ送り直し、それでも動かなければEnterを送らず`startup_dialog`で止める。
- `agent_steer`でGrokへ差し込んだ文が現在のturnに入らず、turnの完了後に別turnとして動いていた。Aitermは最初のturnの終わりを完了として届けるため、差し込んだ指示への回答は行き場を失っていた。Grokが待ち行列へ入れたのを確かめてから標準の「send now」で現在turnへ移し、この時に書かれる`turn_ended`（`cancelled`、`trigger=send_now`）は完了と数えない。Cursorも同じく「follow-ups」枠へ入った文を「enter steer」で現在turnへ移す。
- `agent_steer`の結果の型がCodex／Grokのvendorとharnessだけを許していたため、Claude Code／Cursorへの差し込みは本文が届いても呼び出し側にはエラーとして返っていた。
- WindowsのCursor Agentを、Git BashではなくPowerShell 7のpaneから起動する。Git Bash配下で起動したCursorはhookへ渡すJSONの先頭にUTF-8 BOMを付け、BOMを読めない利用者のhook（Throughline、caveat等）が送信を止めていた。この時Cursorは`prompt_history.json`だけを残して会話を作らず、画面にも理由を出さないため、Aitermは完了を待ち続けていた。
- Codex DesktopのSteerが、Desktopの更新後に動かなくなっていた。setup時に保存した同梱Codex CLIの場所（Windowsは版ごとのcache directory、macOSはbundle内）がDesktopの更新で無くなり、回答の配送も親hookも`CODEX_RECEIVER_TRANSPORT_FAILED`（ENOENT）で失敗していた。保存した場所が無ければ使う時点で公式Desktopから探し直して設定を更新し、探せなければ`CODEX_DESKTOP_BINARY_MOVED`と直し方を返す。macOSでは`ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex`の新しい同梱場所も見つける。

## [0.38.2] - 2026-09-25

### 修正

- Claude Code初回起動時のテーマ選択を、画面で選択済みの項目を確定して通過する。続くログイン方式の選択は入力欄と誤認せず、公式CLIでの初回設定が必要と明示する。
- WindowsのCursor親受け口試験で、Windows専用の起動引数を誤って`null`と期待していた判定を修正する。

## [0.38.1] - 2026-09-22

### 修正

- Cursor親のhookへ渡るtool結果は本文だけで、`structuredContent`の`delivery_id`が落ちる。dispatchの本文へ`delivery_id`行を出し、hookがその行から会話へ束縛する。

## [0.38.0] - 2026-09-22

### 追加

- Cursor親（`cursor-vscode`）へ子の回答を自動配送する。`aiterm-setup`が`~/.cursor/hooks.json`へ`afterMCPExecution`と`postToolUse`を追加し、作業中は次のツール返りへ`additional_context`で本文を差し込む。ターンを終える前にreceiptの`wait_process`を背景で起動すると、idle中の完了でも受け口が本文を出して起きる。hook未登録は送信前に`CURSOR_PARENT_HOOK_UNAVAILABLE`で止める。解除は`aiterm-setup --remove-cursor-parent-hooks`。Codex／Claude Codeの配送契約は変えない。

## [0.37.10] - 2026-09-21

### 修正

- Codex 0.155.1 の「Approaching rate limits」model切替dialogを専用に認識する。通常の`pty_send`と`agent_configure`は同じsessionで一時的な「Keep current model」だけを選び、入力受付を再確認してから進める。model変更と今後の表示抑止は選ばない。復旧不能時はtyped errorで本文・設定変更を送らない。

## [0.37.9] - 2026-09-21

### 修正

- Grok／Composerで前のターンのweekly-limitパネルが残っていても、通常の`pty_send`が一度閉じて今回の本文を送れるようにした。同じsessionを保ち、解除記録をreceiptへ返す。
- Grokの利用上限は現在の画面から判定する。古い上限logによる新しいターンの待機打切りと、入力欄に重なったprivacy案内による誤停止を修正した。

## [0.37.8] - 2026-09-19

### 修正

- WindowsのCodex親hookをPowerShellの呼出し演算子付きで登録する。引用した実行パスが構文エラーになり、承認済みでも同じターンへ回答が届かなかった問題を修正した。
- 公式hook試験でWindowsの実行環境を保持し、別窓のNode起動を防ぐ。回答の取得記録とhookイベントを親のターンIDまで照合する。

## [0.37.7] - 2026-09-19

### 修正

- Codex親hookの再導入で既存の登録位置を保持する。後から別のhookが追加された環境でも順序を変えず、同じ設定の再実行で不要な`restart_required`を返さない。

## [0.37.6] - 2026-09-19

### 修正

- WindowsのPowerShellへ複数行を送ると、改行が`Ctrl+Enter`として解釈されて行順が反転し、完了印が処理より先に出る問題を修正した。POSIX shellと同じくscript全体を一括で渡し、現在のshellの変数・作業場所とEnterによる実行開始を保持する。

## [0.37.5] - 2026-09-19

### 修正

- Codex親へのSteer相当の配送を、公式キューと同期hookへ変更する。ツール実行後または回答終了直前に同じターンへ追加し、終了後は公式キューで同じ会話を再開する。終了後の再開には約10秒かかる場合がある。
- 選択導入は専用hookだけを公式APIで承認・読戻しし、その後に旧中継の起動差し替えを解除する。Codexの通常起動はAitermのNodeとmoduleに依存しない。
- 利用者自身のキュー入力は保持する。並行hookの取得を一つに制限し、取り出し中断・出力失敗は本文を保存して`unknown`として照会できる。

## [0.37.4] - 2026-09-19

### 修正

- HomebrewのNode更新後にCodex Desktopの中継起動が終了コード127で失敗する問題を修正した。MCP登録と中継launcherは、削除されるCellarの版別実体ではなく、同じformulaの`opt`経由でNodeを起動する。`node@22`等の選択を維持し、GUIのPATHへ依存しない。
- 既存の登録とlauncherは、更新後の`aiterm-setup --json`で修復できる。

## [0.37.3] - 2026-09-13

### 修正

- WindowsのMSIX仮想AppDataにAitermがある場合、Codex Desktopの中継起動が`MODULE_NOT_FOUND`で失敗する問題を修正した。起動済みの中継が自身の実体パスを後続processへ渡す。

## [0.37.2] - 2026-09-13

### 修正

- Codex Steerの引数、通信中継、設定の有効化・復元をmacOSとWindowsで共通化した。OS差は起動API・接続・権限・設定保存に限定する。
- Windowsで公式Codexの直接の親がDesktopではなくなり、他アプリの公式CLI検出を妨げていた構成を修正した。公式CodexをDesktopの直接の子、中継を公式Codexの子として起動する。
- Windowsだけの既存launcher共有を廃止し、Macと同じくAitermのlauncherへ設定して解除時に元へ戻す。旧共有設定も次のenableで移行する。

## [0.37.1] - 2026-09-13

### 修正

- WindowsのCodexでhook確認画面の見出しが画面上部へ出た場合も認識し、`trust_project: true`による起動準備を完了する。
- npmのshell shimとnative Codexの間にNode processがある場合、同じ起動を複数候補と誤判定して停止する問題を修正した。

## [0.37.0] - 2026-09-13

### 追加

- WindowsのCodex Desktop親へのSteerと終了後再開に対応。公式CLI、認証付きloopback接続、native launcher、設定・解除をAitermだけで提供する。
- 稼働中の互換launcherは親process・ACL・公式RPCを確認した時だけ共有し、既存の起動設定を保持する。

## [0.36.0] - 2026-09-13

### 追加

- macOSのCodex Desktop向けにSteerの選択導入を追加。`aiterm-setup`の対話選択または`--codex-steer enable`で、同じ公式App Serverへ回答を送り、実行中は同じターンへ反映、終了後は同じタスクを再開する。
- 中継・POSIX起動処理をnpm packageへ同梱。公式App Serverの再ビルド、別配布、Pythonの追加導入は不要。公式バイナリのPID・Desktopとの親子関係・署名・通常環境を維持する。
- `--codex-steer status|disable`で実効状態の確認と元の設定への復元を行う。ログイン時の設定は専用LaunchAgentで維持する。初回は`restart_required`と終了コード3を返し、Codexの完全再起動を必要とする。
- Steerを選択した環境で接続できない時は明示エラーとし、queueへ自動退避しない。送信結果不明の回答は従来どおり保存し、自動再送しない。配送record schemaは維持し、Steer受付済みの`queued_submission_id`はnullとなる。
- Steerを持たない旧版への巻き戻し前は`aiterm-setup --codex-steer disable`を実行する。Windows・LinuxのSteer選択は未対応を明示し、単品導入と通常のqueue配送は維持する。

### 修正

- 公開コマンドが配布物の検査前にbuildを行い、clean cloneからの公開で未生成の`dist/`を参照して失敗する問題を修正した。
- 同一エラーの再発時に`product_version`を更新し、snapshotに最終実発生時の版を公開する。
- runtime storeをv2へ移行する。旧v1の単発記録は版を保持し、複数回の旧集約は最終発生版を復元できないため`unknown`にする。読取りで状態JSONを書き戻さず、次のロック内更新でv2を保存する。
- v2を保存したstoreは旧writerで開かない。consumerを先に更新し、旧プロセスを終了してから新writerへ切り替える。旧版へ戻す場合は製品のバックアップを使い、v2をv1に偽装しない。

## [0.35.1] - 2026-09-10

### Fixed

- Claudeの起動時に、指定された作業ディレクトリの実体パスを記録する。macOSの`/var`やリンク経由のcwdでも、会話記録を使うAPIエラー検出が正しい保存場所を参照する。

## [0.35.0] - 2026-09-10

### Added

- Claude Code親への回答自動配送を追加した。公式`asyncRewake` hookが子の回答を受け取り、idle中の親も再開する。待機中も親は別作業と次のturnへ進める。
- `aiterm-setup`がClaude Codeの専用hookを登録し、MCP要求とhookの実際の会話を照合する。親のwaiter・回答回収と子への返送指示は不要。
- `/clear`等の会話終了後は未送信の旧回答を新しい会話へ出さず、本文を保持して配送失敗を明示する。hookの出力中断は結果不明とし、自動再送しない。

### Fixed

- Grok／Composerで追加メッセージが直ちに次turnを開始した場合も、完了したturnの回答を指定して回収する。最新turnの切替で前の回答の自動配送が失敗する競合を修正した。

### Compatibility

- Claude Code親は2.1.259以上の対話sessionと有効なcommand hookを必要とする。Claude Desktopチャット・Web・`agent_id`付きの会話（`--agent`起動とnative subagent）は対象外。起動時のChannels flagは不要。
- Claude用配送記録を分け、旧版のCodex readerとの互換性を維持する。旧版へ戻す前に`aiterm-setup --remove-claude-parent-hooks`でAiterm専用hookだけを解除する。

## [0.34.0] - 2026-09-10

### Added

- Codex親への子の回答自動配送を追加した。起動・通常dispatch・Claude durable turnの完了をAitermが観測し、回答本文を公式受信キューへ送る。親の待機コマンドと回答回収、子への送信指示は不要になった。
- 配送IDと状態をreceipt／`pty_observe`へ追加した。再接続後は未送信の記録を再開し、送信結果が不明な場合は本文を保持して自動再送しない。
- `aiterm-setup`はCodexの公式queue入口を確認する。各dispatchでMCP要求の親threadを確認し、未対応の受信口へ子を送らない。

### Compatibility

- Codex親は公式の`_meta.threadId`と`thread/queue` APIを提供する環境が必要。Codex CLI 0.154.0で確認した。native sub-agentを親とする外部queue入力はCodexの制約により未対応。
- Claude等の親の既存waiter契約は維持する。旧版へ戻すと新しい配送記録は処理されないが、既存PTY／harness stateの形式は変わらない。

## [0.33.1] - 2026-09-09

### Fixed

- macOS・Linux上のAitermからSSH先のPowerShellへ`pty_send(mark:true)`するとPOSIXの`printf`を送っていた不具合を修理した。現在のPowerShell promptで方言を判定し、成功・失敗の完了マーカーを生成する。古いpromptや入力途中の行は使わない。

## [0.33.0] - 2026-09-09

### Added

- `pty_list`の構造化結果と明示した非秘密環境変数の照会、`pty_observe`によるpane／harnessの生存、native process identity、状態、token hint、画面・CPU活動の観測を追加した。
- 通常PTYにも`AITERM_SESSION_ID`を注入し、`pty_open`の`env_vars`で帰属情報を継承できる。古いtmuxの環境注入も製品内で扱う。
- `agent_approval`でCodexのcommand／MCP承認をinspectし、digestへ束縛した単発許可・拒否を送れる。
- `agent_launch`へ`trust_project`、起動準備の`startup`、初手の`initial_prompt` receiptを追加した。promptなしでも明示したproject信頼に基づく既知の起動準備を完了する。

### Fixed

- Grokの通信失敗＋Waiting表示、Codexの過去の承認画面を稼働状態と誤認しない。初手は実行表示または相関した完了で開始を確認する。
- Codexの設定読込失敗でCLIが終了した後、残った起動画面へpromptを送る問題を修理した。送信前にharnessの生存を確認し、未送信の構造化エラーで返す。
- `mark:true`でheredoc終端へsentinelを連結して構文を壊す問題を修理した。

## [0.32.0] - 2026-09-09

### Added

- `aiterm-setup`を追加した。公式package managerによる依存準備、MCP経由の端末実行、検出したClaude Code・Codex・Grok・Cursorへの登録と確認を製品が所有する。対応外・未検出・失敗は公開JSONで区別する。

### Fixed

- Windowsでスラッシュ区切りのcwdを指定したGrok／Composerの完了通知と回答を取得できない問題を修正した。Grok CLIと同じ絶対パスへ正規化して両方の記録を読む。
- Grok／Composerの次turn開始後に、途中の回答を前turnの完了ID付きで返す問題を修正した。
- psmuxの最低版を実際のpsmux版数で検証し、winget導入直後の既存PATHからも公式配置を解決する。
- Windowsでrelease中のnpm起動がENOENTになる問題を修正し、起動元npmのJS入口をNodeで呼ぶ。

## [0.31.2] - 2026-09-08

### Fixed

- Grok／Composerの無人起動で公式`--trust`を使い、フォルダ信頼の確認画面に初回promptのEnterが消費される問題を修正した。確認画面はshellの`>`がscrollbackにあっても入力受付と判定しない。
- Grokの完了済みhook結果`[hooks: 成功/失敗]`を実行中表示と誤認し、入力待ちのまま初回送信や追加送信が停止する問題を修正した。判定はGrok専用アダプターが所有する。

### Changed

- Grok／Composerのsandbox起動拒否について、日英README、DESIGN、AGENTS、文書地図、公開後smokeの説明を同期した。検出はGrok専用アダプターが所有し、共通処理はその呼出しだけを担うこと、promptなしの起動応答は入力受付完了を示さないことを明記した。

## [0.31.1] - 2026-09-06

### Fixed

- Grok／Composerがread-only sandboxの適用に失敗して終了した時、入力受付を待ち続けて再送を案内していた。初回promptと通常dispatchの入力受付確認で`GROK_SANDBOX_STARTUP_FAILED`を即時に返し、CLIの原因と未送信を明示する。設定とsandboxは変更しない。

## [0.31.0] - 2026-09-04

### Fixed

- Claude Codeのturnが529 Overloaded等のAPIエラーで打ち切られるとStop hookが走らず、`aiterm-wait`が永久に未完了を返し続けていた（実被弾 2026-09-03: BellTeamのClaude席で70分の待機）。会話記録（`<config dir>/projects/<cwd slug>/<session-id>.jsonl`）に観測開始後に増えた`isApiErrorMessage:true`の行を読み、新しいoutcome `error`（exit 7、`error`にエラー本文）で返す。
- Grokの`turn_ended outcome=error`を完了境界として扱わず待ち続けていた。同じくoutcome `error`で返す。Cursorは`turn_ended`のstatusを問わず既に終了を返していたため変更なし。Codexはエラー終了の記録形が実測できておらず未対応。

## [0.30.0] - 2026-09-04

### Added

- `pty_send`（agent dispatch）、`agent_steer`、`agent_launch`に`image`（画像ファイルの絶対パスの配列）を追加した。aitermが本文末尾へ添付行を付け、Claude Code／Codex／Grok／Cursorはいずれも自分のfile読取toolでそのpathを画像として開く（実測 2026-09-04）。呼出し側が入力欄へパスを先打鍵する等のharness別手順を持つ必要を無くす。相対パス・未対応拡張子・不在fileは送信前にtyped errorで拒否し、通常PTY送信とforce送信では指定できない。

## [0.29.31] - 2026-09-04

### Fixed

- agent session への打鍵前に、pane tty 上の agent が前面プロセスグループでなければ `fg` で前面へ戻し、tty が cooked（icanon/echo）なら `raw -echo` へ戻してから送る（`pty_send` dispatch・起動時 prompt・`agent_steer`）。Codex 0.153 はツール実行後に前面を bash へ返したまま動き続ける／termios を cooked のまま残すことがあり、貼付本文が bash に落ちて `^[[200~` が生で残っていた（実測 2026-09-04）。dispatch receipt に `pane_input_recovery` を追加。判定は `ps -t` の STAT と `stty -a` だけを使う。

### Changed

- push時のCIをLinux 1環境へ絞り、WindowsはWindows固有ファイルの変更時だけ、3環境の全テストは週1回の定期実行だけにした。tag起点のnpm公開はmain CIの成功を待たず、既定ブランチの祖先確認だけで進める。
- `npm run release -- <version>`でversion同期・CHANGELOG見出し・commit・tag・MCPB・GitHub Releaseを一回で行う。

## [0.29.30] - 2026-09-02

### Fixed

- 起動直後のClaude Codeへの初回dispatchが入力受付gateを素通りし、composer描画前に届いた貼付本文だけが残ってEnterが失われる競合を直した。完了eventも進行中turnもないClaude sessionは他harnessと同じready gateを通してから送信する。


### Fixed

- Cursor Agentのsubmitをextended keyboard protocolのEnterへ変換し、通常のtmux Enterがcomposerに残る配送失敗を解消した。

## [0.29.28] - 2026-09-02

### Fixed

- Cursorの長いpromptが矢印の次行へ折り返され、末尾が画面外にある場合もcomposerへの反映を確認してsubmitする。

## [0.29.27] - 2026-09-02

### Fixed

- Cursorが貼り付け反映後の最初のEnterを取り落とし、promptをcomposerへ残した場合だけEnterを一度再送してturnを開始する。

## [0.29.26] - 2026-09-02

### Fixed

- Cursorの冷間起動時は、貼り付けたpromptがcomposerへ反映されたことを確認してからEnterを送り、入力準備前の早送信による未配達を防ぐ。

## [0.29.25] - 2026-09-02

### Fixed

- 無人Claude起動時に最初だけ表示されるBypass Permissions確認を進め、続くworkspace trust確認と初回promptまで一度の起動で完了する。

## [0.29.24] - 2026-09-02

### Fixed

- 無人Claude起動時のworkspace trust確認を起動処理内で完了し、初回promptを入力欄へ届ける。
- Cursorの長文pasteで末尾が画面外にある場合も、本文入りcomposerを未submitとして検出し、偽の成功receiptを返さない。

## [0.29.23] - 2026-09-02

### Changed

- Disable Codex startup update checks for centrally managed agents and launch managed Claude agents without interactive permission or workspace-trust prompts.

## [0.29.22] - 2026-09-02

### Fixed

- Treat Codex's passive update notice as ordinary startup output, while still stopping for the interactive update menu that requires a selection.

## [0.29.21] - 2026-09-02

### Fixed

- Detect Cursor prompts left in the composer when the arrow and first prompt line share one row, and fail dispatch instead of returning a successful receipt for text that was not submitted.

## [0.29.20] - 2026-09-01

### Changed

- 変更した実装の依存関係から必要なテストと工場環境を選び、依存を確定できない変更だけ全件へ広げ、選択jobのskip・cancel・failureを最終gateで拒否する製品所有CIへ更新した。
- release tagでは同じcommitのmain CI成功を再利用し、同一の3環境フル試験を二重実行しないようにした。

## [0.29.19] - 2026-09-01

### Fixed

- Recognize Codex's current `default` effort footer as an idle composer so queued turns are sent instead of rejected after session restore.

## [0.29.18] - 2026-09-01

### Fixed

- Launch managed Cursor agents with Cursor's official unattended flags so workspace, MCP server, and tool-call approval screens do not stop queued work.

## [0.29.17] - 2026-09-01

### Fixed

- Detect Cursor's current `→` composer when a long initial prompt remains unsubmitted, and retry Enter once only on that first-turn residue.

## [0.29.16] - 2026-09-01

### Fixed

- Recognize Cursor's current `Add a follow-up` composer after a long answer scrolls the `Cursor Agent` header out of the viewport.

## [0.29.15] - 2026-09-01

### Fixed

- Preserve Aiterm's launch marker when Cursor receives its initial prompt through the post-launch TUI path, allowing the completed Cursor transcript to bind to the managed launch.

## [0.29.14] - 2026-09-01

### Fixed

- Recognize Cursor Agent v2026.08.31's initial `Plan, search, build anything` composer as an idle input-ready screen, so BellTeam and other callers can dispatch the first turn after launch.

## [0.29.13] - 2026-09-01

### Added

- Add optional `throughline_supplement_file` to `agent_launch` and the four legacy launcher aliases. Aiterm passes the path unchanged to `throughline handoff-context`; Throughline alone reads, validates, scopes, and budgets the long-term-memory/RAG supplement.

## [0.29.12] - 2026-09-01

### Changed

- Run the product-owned full CI on the current factory environments: `macos-native`, `linux-workstation`, and `windows-native`. Keep `linux-server` for operational workflows instead of duplicating the full product test there.

## [0.29.11] - 2026-09-01

### Added

- Add `agent_steer` to inject an additional message into a running Codex or Grok turn. Idle sessions return `delivery=idle` without sending text so callers can queue a new turn explicitly.

## [0.29.10] - 2026-08-31

### Fixed

- Return `pty_read(agent_transcript:true)` answer text separately as `aiterm.pty-read-result.v1` structured content while preserving the existing human-readable diagnostic suffix.
- For Grok and Composer, return only the last non-empty assistant message after the last real user row instead of joining tool-use preambles with the final answer.

## [0.29.9] - 2026-08-31

### Fixed

- Accept both `server` and `linux` factory profiles on native Linux for opt-in
  runtime-error collection while keeping WSL restricted to its legacy `wsl` profile.
- Replace the nonexistent public `pty_kill_all` recovery guidance in the MCP error and both READMEs with the supported `pty_list` → `pty_close` → recreate flow.
- Keep the Grok credential-path contract in the authentication section instead of leaving it after the License heading.

### Changed

- Deliver terminal text without classifying or blocking destructive-looking command content; command policy belongs to the shell, remote endpoint, or launched harness.
- Pass existing absolute Grok credential paths to Grok without inspecting their contents, permissions, ownership, links, ancestors, or file type. Keep only the explicit-path shape/existence preflight and the default-missing `XAI_API_KEY` branch.
- Let Claude Code interpret `/login` and `/logout` inside its own TUI while retaining the official CLI authentication preflight before session creation.
- Replace the retired `wsl2` and ambiguous `linux-native` factory CI labels with
  separate `linux-server` and `linux-workstation` self-hosted runner contracts.
- Move completed, rejected, interrupted, expired, and superseded plans, audits, promotion notes, and obsolete design drafts under `docs/archive/`; retain only small compatibility stubs where Lattice, ADRs, or research evidence have immutable path references.
- Replace the release-by-release AGENTS log with a compact current product contract, and add product-owned DESIGN and RELEASE sources so Aiterm remains operable without dotagents.
- Ship the README-linked CHANGELOG and current product docs in the npm package, and document standalone npm update and version-pinned rollback for global and `npx` installations.
- Move the authoritative four-environment CI runner contract into this repository and have the release caller use the local reusable workflow instead of an external dotagents workflow.

## [0.29.8] - 2026-08-30

### Fixed

- Correct the `pty_open` MCP description and install-facing documentation to state the real platform contract: tmux on POSIX and psmux 3.3.8+ on native Windows.
- Add a tools/list regression that prevents the obsolete Windows-requires-tmux wording from returning.
- Do not mistake Claude Code 2.1.251's workspace-trust selection cursor for the composer; leave the initial prompt unsent and return an explicit blocking-UI error instead of selecting `No, exit` and issuing a false success receipt.
- Preserve the current composer when an old trust screen remains only in scrollback by classifying the last Claude `❯` marker rather than reversing the ready/action-required precedence.
- Use `TMPDIR` for the Windows managed-state root whenever it isolates the psmux namespace, preventing an isolated test process's `killAll()` from deleting live production agent metadata in the shared `%TEMP%` tree.
- Keep the existing `%TEMP%\aiterm-mcp-0` location for normal Windows servers where `TMPDIR` is unset.

## [0.29.7] - 2026-08-29

### Fixed

- Add a structured `wait_process` executable/argument boundary plus a PowerShell `Start-Process`-ready argument string to agent launch and dispatch receipts so Windows callers do not have to interpret npm's PowerShell bin shim or re-quote paths containing spaces.
- Launch the bundled waiter through the current Node executable while preserving the psmux backend, PowerShell 7 interactive shell, compatibility `wait_command`, and waiter outcome contract.

## [0.29.6] - 2026-08-29

### Fixed

- Give Windows runtime-error diagnostics and asynchronous recording enough time for their required PowerShell 7 private-DACL operations instead of killing healthy workers at the POSIX two-second deadline.
- Keep the explicit per-operation timeout override and the POSIX two-second default unchanged.

## [0.29.5] - 2026-08-29

### Fixed

- Select the PowerShell mark sentinel from the currently rendered PowerShell prompt when psmux briefly reports the launcher shell immediately after `pty_open`.
- Keep the failed, unpublished `v0.29.4` tag immutable and publish this corrected patch as 0.29.5.

## [0.29.4] - 2026-08-29

### Fixed

- Bypass psmux 3.3.8's unreliable CLI paste-buffer/send-keys path on Windows by sending paced 256-byte `SendBytes` commands over the authenticated per-session server protocol and retaining the send lock through the final ConPTY drain.
- Keep agent prompts atomic on Windows with explicit bracketed-paste wrappers after the TUI ready gate, while preserving tmux `paste-buffer -p` negotiation on POSIX.
- Cover 6,000-character delivery, same-session cross-process serialization, eight-session concurrent delivery, and platform-specific bracketed paste in native PTY regression tests.

## [0.29.3] - 2026-08-29

### Fixed

- Dispatch startup prompts for every harness through the live TUI ready gate instead of treating Grok/Composer/Cursor argv prompts as already running.
- Recognize Grok's current response markers as busy while allowing a stable visible composer without requiring a transcript initialization event.

## [0.29.2] - 2026-08-29

### Fixed

- Prefer the current idle composer over stale startup-dialog text left in scrollback, while still returning immediately for an actually active blocking UI.

## [0.29.1] - 2026-08-29

### Fixed

- Return the existing `initial_prompt=not_sent` error immediately when a known Codex/Claude startup approval UI blocks the TUI, leaving the session alive for the caller instead of waiting for the ready timeout.

## [0.29.0] - 2026-08-25

### Changed

- **起動時promptのready gate失敗を成功形receiptから明示エラーへ変更**（実被弾 2026-08-25:
  Codexのupdate確認ダイアログでTUIが入力受付にならず、promptが未送信のまま
  `wait_command: null`の成功形receiptが返り、呼び出し側が40分気づけなかった）。
  `sendInitialAgentPrompt`はready失敗時にAitermError（code 2）を投げ、sessionは
  調査/復旧用に残す。エラーメッセージにsession_id・復旧手順（pty_read→pty_key→pty_send）を含む。

### Added

- `codexLaunchBlockingDialog(screen)`: Codexの起動前modal（update確認・directory trust確認・
  その他「Press enter to continue」型）を実機capture逐語で検知し、ready gate失敗エラーに
  塞いでいるダイアログ種別を明示する。ダイアログ表示中のCodexはheader/footerを描かないため
  `codexTuiReady`では識別できない（実測フィクスチャをtestに収録）。

## [0.28.4] - 2026-08-25

### Fixed

- Native Windowsの`pty_open`既定shellをPowerShell 7（`pwsh.exe`）へ統一し、明示
  `powershell`／`powershell.exe`も検証済みPowerShell 7実体へ正規化した。検出実体自身の
  `PSEdition=Core`／major 7以上を確認し、Windows PowerShell 5.1・PowerShell 6・`cmd.exe`へ
  fallbackしない。未導入時はMicrosoft公式WinGet入口を案内する。
- runtime error DACL、process identity、Throughline shimも同じ絶対PowerShell 7を使う。
  DACLはPowerShell 7対応の`FileSystemAclExtensions` static APIへ移し、current SID only・
  FullControl・継承遮断・owner readbackを維持した。

## [0.28.3] - 2026-08-24

### Changed

- campaign 32のmaintenance queueに積んだ重複を解消: stop hook 2本とagent-sharedに
  三重実装されていた`uid()`／`runtimeStateBase()`を、node builtinだけに依存する新設の
  最下層`src/state-root.ts`へ一本化した。stop hookの「内部moduleへ依存しない」設計は
  state-rootがbuiltin依存だけであることで維持される。挙動・15-tool API・schemaは不変。

## [0.28.2] - 2026-08-24

### Changed

- 内部用語をharnessへ統一した（オーナー裁定: AIの実行基盤分類を「vendor」でなく「harness」と呼ぶ）。
  `src/vendors/`を`src/harnesses/`へ改名し、内部識別子（`harnessLauncherDiagnostic`等）とコメント・
  現役文書の分類語をharnessへ置換した。挙動・15-tool API・schemaは不変。
- 互換のため公開wire契約は据え置く: receipt／event fileの`vendor`・`vendor_session_id`field、
  diagnosticsの`vendor_dependencies`、runtime error code `AITERM.VENDOR_LAUNCHER_FAILED`は
  従来どおり（正本fieldは0.28.0以降`harness`）。

## [0.28.1] - 2026-08-24

### Changed

- 現行正典をv0.28の実装へ全面同期した。Windows nativeはWSL bridgeでなくpsmux 3.3.8以上＋
  Git for Windowsを直接使うこと、公開面は15 toolsで標準`agent_launch`と旧4 aliasを持つこと、
  harness固有／OS固有コードの所有境界をCONTRIBUTING、SECURITY、README、AGENTS、design planへ反映した。
- Cursorの通常agent transcriptによる回答回収と`turn_ended(status:"success")`完了相関、同一sessionの
  model／effort変更、複数harness運用を英日READMEと設計正本へ補完した。archive、過去版ADR、RAG rawは
  当時の証跡なので書き換えていない。
- ランタイムコードと15-tool APIは0.28.0から不変。npmへ含まれるREADMEを同期して届けるため、
  再公開不能な0.28.0を動かさず、文書同期版を0.28.1として公開する。

## [0.28.0] - 2026-08-24

### Added

- 正規の単一起動入口`agent_launch({ harness, model?, ... })`を追加した。`harness`は
  `claude-code`／`codex-cli`／`grok-cli`／`cursor-cli`で、agent loop・認証・hook・session・
  transcriptを所有する実行基盤を表す。`model`は別軸で、Cursor harness上のGPT／Claude／Grokも
  Cursor方式の完了相関を維持する。ComposerはGrok CLIのmodel presetとして指定する。
- Cursor Agent CLI adapterを追加した。通常`~/.cursor`を共有し、初回user recordのlaunch IDで通常
  agent transcriptを一意にbindする。末尾`turn_ended(status:"success")`を完了、同じturnのassistant textを
  回答正本として、既存`aiterm-wait`／`pty_read(agent_transcript:true)`契約へ接続する。
- Cursorの`write_scope:"read-only"`を公式`--mode ask`で実効化し、model＋effortは
  現行`model-effort` IDへ変換してlive catalogへ照合する。起動中変更は標準`/model`とmodel pickerの
  parameter editorを使う。CLI未導入・未認証・不正指定はPTY作成前に明示失敗する。

### Changed

- `claude_agent`／`codex_agent`／`grok_agent`／`composer_agent`はdeprecated thin aliasとなり、
  正規入口と同じ共通実装へ流れる。旧receiptの`provider`は互換fieldとして残し、`harness`を追加した。
- `pty_send`のagent dispatch、`aiterm-wait`、`agent_configure`、`pty_list`にも正規の`harness`を追加し、
  起動後の操作でも同じ実行基盤語彙を使えるようにした。旧`vendor`／`provider`／`agent`は互換用に残す。
- `event_cursor`はvendor別の完了正本境界を表すopaqueな0以上の整数とした。Cursorではfollow-up時に
  直前末尾の`turn_ended`が書き換わる実挙動へ合わせ、単調に残るuser turn数を使う。
- Cursor実行ファイルは`CURSOR_AGENT_BIN`、`~/.local/bin/cursor-agent`、PATH上の`cursor-agent`だけを
  解決し、Grok等と衝突し得る曖昧な`agent`名を使わない。導入・更新はCursor公式installer／
  `agent update`を正本とし、独自tarball経路を追加しない。

### Fixed

- MCPB stagingが`dist`直下のJavaScriptだけをcopyし、v0.27.7以降の`dist/vendors/*.js`を欠いた
  起動不能archiveをvalidatorが通していた欠陥を修理した。runtime JavaScriptを再帰copyし、staged serverの
  initialize／15-tool list／stderr 0まで公開前smokeで固定する。

## [0.27.9] - 2026-08-23

### Fixed

- Windows native の PowerShell pane で `pty_send(mark:true)` が POSIX 用 `printf` を
  連結して失敗し、コマンド本体が成功しても完了 sentinel を生成できず timeout していた。
  前面が `powershell` / `pwsh` のときは PowerShell 構文で sentinel を実行時生成し、
  成功を `rc=0`、失敗を `rc=1` として返す。command echo は `rc={0}` のままなので
  数字アンカーによる早期完了防止を維持する。POSIX shell の既存形式は変更しない。
- 日本語 README の Windows 要件が廃止済み WSL bridge の説明を残していたため、現行の
  native psmux 3.3.8+ と Git for Windows を使う契約へ訂正した。

## [0.27.8] - 2026-08-23

### Fixed

- 0.27.7 の npm package に `dist/vendors/` が同梱されず、公開版が起動時
  `ERR_MODULE_NOT_FOUND` になっていた（package.json `files` の `dist/*.js` glob が
  サブディレクトリを含まなかった）。`dist/vendors/*.js` を files へ追加し、
  `npm pack --dry-run` で build 済み runtime dist の全 .js が tarball に含まれることを
  固定する回帰テストを追加した（repo 内 dist で回る CI では検出できない欠陥クラスの封じ）。

## [0.27.7] - 2026-08-23（npm同梱漏れにより公開版は起動不能・0.27.8が修正版）

### Changed

- vendor固有コードとOS固有コードを専用モジュールへ分離した（外部挙動不変のリファクタ・
  campaign正本は `docs/archive/32-vendor-os-adapter-refactor-plan.md`）。`src/vendors/{claude,codex,grok}.ts` が各ベンダーの起動引数・
  ready/画面判定・完了検出・transcript回収・metadata生成・auth/catalog検証を所有し、
  `src/agent-shared.ts` がvendor中立の共有プリミティブ（state path・metadata型・完了event型・
  lineage）を所有する。psmuxのOS差（load-buffer一時ファイル・paste-buffer -r非対応・
  pipe-pane sink settle・NUL device・mode bit検証可否・Git Bash cwd変換）は
  `src/tmux-runtime.ts` へ集約した。依存方向は core → vendors → agent-shared →
  (tmux-runtime, errors) の一方向。公開tool面・schema・receipt・エラーメッセージ・
  タイミング定数は不変。core.ts は 4,912→3,647行。

## [0.27.3] - 2026-08-22

### Fixed

- agent metadata の codex_home / grok_home 照合が「現在の process env の home と等しいこと」を
  要求し、席専用 CODEX_HOME / GROK_HOME で起動した正当な session が別の aiterm instance から
  拒否された（2026-08-22 実測: 承認ダイアログで停止した席を親が救えず円卓が止まった）。
  per-launch の記録値を正とし、検証は絶対パスの形だけにする。
- Windows CI の listSessions テストが、psmux の pane_current_command が起動直後に
  git→bash と遷移するレースで落ちた（v0.27.1/0.27.2 の publish を連続で止めた）。
  行が安定するまで待ってから基準を取る。

## [0.27.2] - 2026-08-22（CI 失敗により未 publish）

### Changed

- OS依存コードを独立モジュールへ分離した（挙動不変のリファクタ）。errors（AitermErrorと
  telemetry所有の失敗経路）、tmux-runtime（tmux/psmuxの解決・socket/namespace・locale注入・
  起動）、agent-resolver（claude/codex/grok/throughline/pane shellの実行ファイル解決と
  起動経路）、runtime-error-os（パス規約・Windows DACL・host profile・process観測・
  force kill）。OS分岐の規約は各モジュールだけが所有し、core.tsとruntime-error-store.tsは
  OS非依存ロジックに保つ。

### Fixed

- process start identity の `ps -o lstart=` 観測が observer の locale に依存していた
  （lstart の日付書式は LC_TIME で変わる。Lattice 0.63.4 で実被弾した同族の罠）。
  観測 env を `LC_ALL=C` へ固定した。
- smoke の公開version検査が 0.27.0 固定のまま 0.27.1 が release され、`npm test` が
  素で赤になっていた。versionへ追随した。

## [0.27.1] - 2026-08-20

### Fixed

- `claude_agent` が `--model` / `--effort` を渡しても、launch 固有 `--settings` に
  model が無く Claude Code 既定（Fable 5 / high）へ落ちていた。要求した model と
  effort をその settings JSON へ焼き、席が Fable 固定にならないようにした。

## [0.27.0] - 2026-08-19

### Changed

- **Windows基盤をWSL橋からnative psmuxへ置換**（`e3f5fc8`＋本版で完成）。全tmux呼び出しは
  tmux CLI互換のnative psmux（`-L` namespace隔離・`AITERM_PSMUX`上書き可）を直接叩き、
  pane shellはGit for Windowsの`bash.exe`（`AITERM_BASH`上書き可）。WSL2・interop anchor・
  `/mnt/c`変換・`WSLENV`搬送は全廃。前提のpsmux忠実度修正3件（pipe-pane直接ファイルsink・
  paste逐語hex wire・前面`#{pane_current_command}`）はupstream貢献 psmux/psmux#577 として
  mergeされ **psmux v3.3.8** に収録＝Windows nativeの動作前提はpsmux ≥ 3.3.8。
- **共有/tmpの敵対的同居主体を前提とした安全設備を全プラットフォームで撤去**
  （オーナー裁定 2026-08-19）: agent state系のsymlink・hard link・owner uid比較・
  mode bit検査・`O_NOFOLLOW`。対応OSの既定配置（`XDG_RUNTIME_DIR`／per-user tmp）では
  前提が成立しないため。短書き込み検出、`dev`/`ino`同一性（operation相関）、size上限、
  作成時0o600/0o700は維持。Grok auth検証とsend/wait lockは対象外（撤去していない）。

### Fixed

- **Windowsで`grok_agent`／`composer_agent`の完了eventが一度も書かれなかった**:
  `grok-stop-hook`が`process.getuid`不在で即failしていた（claude側だけ修理され
  grok側が取り残されていた）。`aiterm-wait`が常に600秒timeoutする実害の根治。
- **受入契約が通したscript binをcontrol commandが実行できなかった**: Windowsで
  shebang script（受入が正式に許す形）をGit Bash経由、`.cmd`/`.bat`をshell経由で
  実行する。従来は`claude auth status --json` preflightが必ず失敗し起動不能だった。

### Tests

- テスト側の`process.getuid`ハードコード述語を製品側`currentUid()`と同規則へ揃え、
  Windows覆域を回復（skip 155→45・full 344件でfail 0）。fake vendor bin・Throughline
  fixtureをWindows実行形へ移植。撤去済み安全設備を検証していたテストは削除し、
  「envの任意pathへ書かない」等の撤去と無関係な不変条件は残して固定。

## [0.26.0] - 2026-08-15

### Changed

- Windows hostの`grok_agent`／`composer_agent`はWindows nativeの`grok.exe`だけを起動する
  （オーナー裁定 2026-08-15: WindowsネイティブはWindowsネイティブで完結させ、WSL2へ持ち込まない）。
  WSL側grokを起動するとvendor実体がWSL processになり、session記録（events/chat_history）が
  WSL home側へ分裂して`pty_read(agent_transcript:true)`と`aiterm-wait`の完了帰属が回収不能だった
  （実被弾: olc-plan-review-grok2）。非nativeな解決先はsession作成前に明示エラーにし、
  Windowsの既定候補へ`~/.grok/bin/grok.exe`を追加した。native実体はWindows側`~/.grok`へ
  記録するため、transcript／completion読取・auth検証（0.25.3）と同じ面で完結する。
  v0.25.3の`GROK_AUTH_PATH`の`/mnt/c`変換（WSL grok前提）は撤回し、Windowsドライブ形のまま渡す。
- `grok_agent`のツール既定modelをdotagents規範（xAI旗艦）どおり`grok-4.6`へ更新した
  （実catalogで現行defaultであることを確認済み）。

### Fixed

- Windowsのtmux bridgeでは各`wsl.exe`呼び出しが短命なため、paneが継承する`WSL_INTEROP`が
  死んだsocketを指し、pane内からのWindows `.exe`起動（binfmt interop）が
  `UtilAcceptVsock accept4=110`で失敗していた。aitermが長寿命のinterop anchor（sleepする
  `wsl.exe` process）を1本所有し、native `.exe`起動のenvへ生きたsocketを供給する。
  あわせてWSL側envはinterop先のWindows processへ既定では渡らないため（実測）、注入envを
  `WSLENV`（`/w`）で明示的に運ぶ。Windows native grok.exe 1.0.4の入力欄marker `>` を
  ready判定・submit残存観測へ追加した（`❯`は従来どおり）。
- Windows（`process.getuid`不在）で`existingAgentsDir()`が常に`null`を返し、close／killAll／
  同名再起動時のagent state掃除がno-opになっていた。閉じたsessionのmetadataが残り、同名の
  再起動が「agent metadata が複数あります」で失敗する実害を確認し、`currentUid()`の既知制約
  受容（uid 0）へ揃えて根治した。
- `grok_agent`／`composer_agent`の`write_scope:"read-only"`起動へ`--always-approve`を付与し、
  無人subagentがMCPツール初回使用の許可ダイアログで停止しないようにした。sandboxが実効
  書込み禁止を作るread-only起動だけが対象で、read-only以外のlaunchコマンドラインには
  従来どおり`--always-approve`を入れない（権限拡大なし）。

## [0.25.3] - 2026-08-15

<!-- 公開受入: docs/adr/0032-release-0.25.3-acceptance.md -->

### Fixed

- Windows hostで`grok_agent`／`composer_agent`が「Grok 認証正本の安全検証に失敗しました」で
  構造的に起動不能だった。WindowsのNode `fs.Stats`はPOSIX permission bitを持たない（fileは常に
  666、directoryは777相当）ため、`resolveAndValidateGrokAuth`のmode bit検証をWindowsでは
  除外する（`currentUid`と同じ既知制約の明示的受容。owner・nlink・size・O_NOFOLLOW・realpath・
  祖先symlink検証は全platform共通のまま維持）。
- Windowsで検証を通過しても、WSL内bashで走る起動コマンドへ`GROK_AUTH_PATH`をWindowsドライブ
  形式のまま渡していたため、WSL側grokが認証正本を開けず接続段階で無応答のまま停止していた。
  bin／cwdと同じ`toWslPath`変換を適用する。

## [0.25.2] - 2026-08-14

### Fixed

- Grok Build 1.0.3で`/model`成功通知が次の再描画までに消えた場合、実際にはmodel／effortが
  変更済みでも`agent_configure`が失敗と返していた。変更前には無かった要求model／effortが
  常駐footerへ現れた場合もvendorの最終状態として確認し、同一sessionの連続変更を正しく返す。

## [0.25.1] - 2026-08-13

### Changed

- GitHub移転後の正規repositoryを`kitepon/aiterm-mcp`へ統一した。README、contributor／security案内、
  npm metadata、MCPB manifest、Official MCP Registry manifest、公開runbookを同じ正本へ揃えた。
- 工場管理製品の最終CIをself-hostedのmacOS native・Linux native・Windows native・WSL2へ移し、
  4環境すべてで同じ`npm test`を同時実行する。OS別の縮小suiteやGitHub-hosted runnerで代用しない。
- npm publishは4環境full greenとrelease commitの`origin/main`祖先確認を必須条件とし、
  GitHub Actions OIDC Trusted Publisherは移転後の`kitepon/aiterm-mcp`へ対応させる。

### Fixed

- 移転前のTrusted Publisherが発行するOIDC claimと現在のrepository ownerが食い違い、provenance署名後の
  npm publishがE404になる公開障害を修理する。失敗済み`v0.25.0`は動かさず、修正版を`v0.25.1`として出す。
- Linux native／WSL2でも長いPTY入力を一括pasteするとtmuxが成功を返したまま中間を欠落させるため、
  全OSでUTF-8境界を守る256byte chunkと10msのdrain間隔を使う。
- `until`／`mark`を指定したreadが、shell builtin処理中の一瞬の出力静止をquiescent完了と誤認して
  指定証拠より先に返る欠陥を修理し、指定したmarker／sentinelを優先する。
- Windows nativeのself-hosted runnerをWSL所有者のinteractive taskで起動し、`NETWORK SERVICE`から
  見えないWSL／tmuxのためWindows fullが一括失敗する工場設定を修理する。

### Verification

- tag CI／Trusted Publishing `31747150072`はself-hostedのmacOS native・Linux native・
  Windows native・WSL2で同じ`npm test`を各347/347通過し、npm 0.25.1をSLSA provenance付きで公開した。
- GitHub ReleaseへMCPBを添付。Official Registry初回runのdescription 100文字超過422を根治後、
  run `31748407046`で`io.github.kitepon/aiterm-mcp` 0.25.1を`active`／latestへ公開した。
- npm由来global／隔離install、3 bin、14 tools、4 launcher schema、stderr 0、配布`dist`一致、
  Grok live smoke、Composer model不在時のsession作成前fail-loudと残骸ゼロを確認した。

## [0.25.0] - 2026-08-13

### Added

- `grok_agent`／`composer_agent`が起動時`reasoning_effort`をGrok Build TUIの
  `--reasoning-effort`へ渡すようにした。
- `agent_configure`をGrok／Composerへ拡張し、同一PTY・同一会話contextのまま
  `/model <model> [effort]`または`/effort <effort>`で変更できるようにした。
- Grok／Composerの`write_scope:"read-only"`を`--sandbox read-only`へ接続し、
  Codexと同じ実効書込み壁にした。パス説明は引き続き宣言記録だけである。

### Changed

- 明示したGrok／Composer modelとComposer既定`grok-composer-2.5-fast`を、PTY作成前に
  現在の`grok models` catalogへ照合する。取得失敗、形式不正、model不在は別modelへ
  fallbackせず明示失敗する。現行catalogにComposer modelが無い場合、Composer既定起動も
  利用可能と偽らずsession作成前に失敗する。

### Verification

- 起動時effort、read-only sandbox、Grok／Composerの同一session model／effort変更、
  catalog不在時の残骸ゼロ拒否をfocused regressionで固定した。
- 既存agent関連回帰117/117とMCP schema smokeがgreen。
- 最初のfull regressionは新catalog境界を持たない既存MCP fixtureだけが失敗して344/345。fixtureを
  focusedに修正後、最終full regression 345/345を確認した。
- npm pack dry-runは13 files、MCPB validate／packは0.25.0・2261 files、staged MCPは
  version 0.25.0／14 tools／4 provider schema／stderr 0でgreen。

## [0.24.3] - 2026-08-13

### Fixed

- Agent launcherの`env_vars`で、現在のMCP processにある指定名の値だけを起動agentへ継承できるようにした。MCP processより先にtmux serverが存在していても、呼出元が所有する席identityやworkflow変数を失わない。
- Codex v0.147がreasoning effortの後ろへ`fast`を表示するfooterもCodex frontendとして認識する。
  `medium fast ·`のidle実席を`agent_configure`が誤拒否していた欠陥を、vendor表示文法の判定で修理した。

### Security

- `env_vars`は名前だけをtool引数に受け取り、値は現在のMCP processから起動時に読む。全環境の暗黙継承や
  name/value mapは追加しない。指定値はshell quoteして起動コマンドへ入るため、起動先agent、PTY、`.lastcmd`へ
  到達する。この機能を秘密転送路として扱わず、同じOS userとvendorへ開示してよい変数だけを指定する。

### Verification

- 既存tmux serverを現在のMCP processより先に起動した条件で、指定した現在値だけがagentへ届くこと、
  不正な変数名がsession作成前に失敗することをfocused regressionで固定した。
- Peertableの実席9席で、各launcherへ渡したactor値が起動agentから読めることを確認した。
- `fast`入りfooterのready／idle readyをpure regressionで固定し、実席soraを同じsessionのまま
  LunaからTerraへ変更できることを確認した。
- final full regression 342/342、npm pack dry-run（13 files）、MCPB validate／pack、staged MCPの
  version 0.24.3／14 tools／4 launcher schema／stderr 0がgreen。
- release commit `6ccb1a3add62e183d321e1ad97cd008da31026a2`のmain CI `31664655592`、
  tag CI／Trusted Publishing `31664795704`、Official MCP Registry workflow `31664974149`がsuccess。
  npm latest 0.24.3、SLSA provenance、GitHub Release＋MCPB、Registry active/latest、registry由来
  global install、3 bins、14 tools、schema、stderr 0、installed dist一致、2件の根治smokeを確認した。
- v0.24.3の完全な公開receiptは[archive plan](https://github.com/kitepon/aiterm-mcp/blob/main/docs/archive/28-agent-env-vars-release-plan.md)へ記録する。

## [0.24.2] - 2026-08-13

### Fixed

- 長寿命Codex sessionで`OpenAI Codex`ヘッダが直近のcapture範囲外へ流れた後も、常駐する
  model／effort footerと入力欄をCodex TUIのready表現として認識する。idleの実席を
  `agent_configure`が「入力待ちではありません」と誤拒否していた欠陥を修理した。
- Runtime error storeのbakery queueが固定1.5秒をqueue全体の総待ち時間として扱い、macOSでは
  各waiterが各pollで外部`ps`を起動して自ら進行を遅らせていた欠陥を修理した。期限を同じ先頭ownerの
  無進捗時間として測り、正常なticket進行ごとに更新する。通常pollは`kill(pid, 0)`だけを使い、
  PID再利用を防ぐprocess-start identity照合はstall時だけ行う。

### Verification

- headerが画面外へ流れた長寿命Codexのready／idle readyと、footerだけ・入力欄だけ・busy表示の
  負経路をpure regressionで固定した。
- Peertableの実席で、同じAiterm sessionと会話contextを維持したままLuna medium→Terra highの
  `agent_configure`が成功することを確認した。
- v0.24.1 tag CI `31610402851`のmacOS Node 20で20並行queueの5 processが総待ち期限を超えた
  failureを再現根拠にした。前任ticketが各900msで進み総待ち1.8秒になるregressionをred→greenで固定し、
  20並行時の`ps`起動を258回から20回へ削減した。
- focused 67/67、full regression 339/339、npm pack dry-run（13 files）、MCPB validate／packと
  staged MCPのversion 0.24.2／14 tools／`agent_configure` schema／stderr 0がgreen。
- release commit `9febb994370a270acd0d38a80be508318d481060`のmain CI `31611936274`、
  tag CI／Trusted Publishing `31612206338`、Official MCP Registry workflow `31612570435`がsuccess。
  npm latest 0.24.2、GitHub Release＋MCPB、Registry active/latest、registry由来global install、
  3 bins、14 tools、schema、stderr 0、installed dist一致、長寿命Codex ready根治を確認した。

## [0.24.1] - 2026-08-12

### Release status

- Git tagのCI `31610402851`はmacOS Node 20のruntime error store高競合試験で失敗し、publish jobは
  実行前にskipされた。npm、GitHub Release、Official MCP Registryへは公開せず、tagを動かさず
  長寿命Codex ready修正とqueue根治を0.24.2へ継承する。

## [0.24.0] - 2026-08-12

### Added

- `agent_configure`を追加。起動済みのCodex／Claude agent sessionへ各CLI標準のmodel／effort変更操作を送り、
  PTYと会話contextを維持したまま設定を変更する。

### Verification

- Codex 0.147.0の実TUIでLuna low→Terra highを同一session内で確認。
- Claude Code 2.1.228をAitermの実PTYでSonnet low→Opus high→Sonnet lowへ変更し、同一sessionの
  画面表示と標準`/model`・`/effort`成功応答を確認。対話fixtureでも同一sessionへの2コマンド送信を固定した。
- local full regression 337/337、MCPB validate／pack、npm pack dry-runがgreen。release commit
  `764e83857c8c63416ca9da5311b73cac9364e490`のmain CI `31587209848`、tag CI／Trusted Publishing
  `31587248091`はsuccess。npm latest 0.24.0、global install、公開MCPの14 tools／stderr 0、
  installed distとrelease commitのバイト一致を確認した。

### Documentation

- Codex／Claudeの入口、日英README、設計索引、運用文書、旧plan／ADRをv0.22.0の共有agent環境契約へ同期。
  旧managed home／設定snapshotの本文は歴史的証拠として保持しつつ、現行契約ではない文書をADR 0025による
  superseded／historicalとして明示した。runtime、package version、公開成果物に変更はない。
- v0.23.0 portable forkの公開後全域監査を行い、`AGENTS.md`、contributor guide、security policy、
  docs索引、Lattice計画を`throughline_source_session`とread-only DB所有境界へ同期した。README、
  CLAUDE、ADR 0027、PROMOTIONは既に一致していたため内容を維持し、履歴ADR／archive／evidence／RAGは
  当時の証拠として改稿していない。

## [0.23.0] - 2026-08-04

### Added

- `claude_agent`／`codex_agent`／`grok_agent`／`composer_agent`へ任意の
  `throughline_source_session`を追加。指定時はローカルの`throughline >= 0.9.0`から対象sessionの
  読み取り専用handoff contextをPTY作成前に取得し、context＋固定区切り＋必須の新ミッションを
  そのまま初回promptにする。Throughline側のDB row所属、`merged_into`、batonは変更しない。
- portable forkは`launch_operation_id`と併用不可。Throughline不在、非zero、不正schema、空contextは
  clean launchへfallbackせず、session残骸ゼロで明示失敗する。引数を省略した通常clean launchは不変。

### Verification

- Codex型TUI後送経路とGrok型argv経路で、contextがmissionより前へ一度だけ入ることをfocused testで固定。
  外部Throughlineのmissing／nonzero／invalid schema／empty contextと、clean launch非依存も回帰した。
  最終full regressionは335/335 green。
- main CI `30919026450`、tag CI `30919295270`とnpm provenance publish、GitHub Release＋MCPB、
  Registry workflow `30919622861`がsuccess。Official Registry 0.23.0はactive/latestで、global install済み。
- Codex source memoryをClaudeへportable forkする代表live smokeで、source marker `creates: true`と
  mission marker `MISSION_OK`を同じ回答から回収。前後のDB ownershipは完全一致し、session残骸0。

## [0.22.0] - 2026-08-04

### Changed

- `claude_agent`／`codex_agent`／`grok_agent`／`composer_agent`を、直接CLI起動と同じ通常`HOME`、
  vendor home、project/user/local設定、MCP、plugin、skill、permission、trust、memory、historyを使う
  単一契約へ移行。旧fake home、private vendor home、設定snapshotはfallbackを残さず撤去した。
- aitermがlaunchごとに所有する範囲を、相関ID、完了event/cursor、bounded result、cleanup metadataへ限定。
  既存`managed_completion:true`は後方互換fieldとして残すが、環境隔離ではなく完了相関を表す。
- 起動子へ`role=subagent`、親session、delegation depth、lineage、`delegation_allowed=true`を注入。
  孫以降への再委譲は禁止せず、固定depth capも設けない。

### Fixed

- Grok/Composerは通常環境のMCP初期化中にも入力欄を描画するため、画面readyだけでpromptを早送信して
  消失し得た。通常sessionの`mcp_init_completed` eventと現行model footer／入力欄の両方が揃うまで
  dispatchしない。

### Verification

- Claude／Codex／Grok／Composerのdepth 1 live smokeで、sub-agent自己認識、親session、depth、lineage、
  再委譲可を回収。Claude親がaitermの`claude_agent`を1回使うnested smokeで、孫のdepth 2と伸びた
  lineageを実回収し、親子session残骸ゼロを確認。
- focused ready-gate回帰と関連testを追加。最終full regressionは329/329 green。公開package、CI／Registry
  receiptはADR 0026へ固定。main CI `30880757338`、tag CI `30880912526`、npm provenance、GitHub Release、
  Registry workflow `30880912702`がsuccess。npm registry由来の隔離installは0.22.0、3 bins、13 tools、
  stderr 0で、4 launcherすべての共有契約文言を確認。この端末のglobal installをregistry版へ更新し、
  global installed coreから実Claudeのsub-agent/depth 1/lineageを回収してdone。

## [0.21.4] - 2026-08-04

### Fixed

- managed Claudeの`--setting-sources ""`が通常hookだけでなくuser scope MCPまで不可視にし、fresh
  sessionからAIShell等が使えなかった。`~/.claude.json`のtop-level `mcpServers`だけをlaunch単位の
  0600 configへsnapshotして`--mcp-config`で渡す。通常hook／plugin／permissionとproject／local MCPの
  隔離は維持し、破損／型不正configはsession作成前に残骸ゼロでfail loudする。

### Verification

- snapshot内容、0600 mode、argv、config欠落、破損、metadata path再束縛、close cleanupをfocused testで固定。
  関連test 130/130、full regression 324/324がgreen。

## [0.21.3] - 2026-08-03

### Added

- `codex_agent`のtool descriptionへ、委譲時に`prompt`・`model`・`reasoning_effort`・
  `cwd`・`write_scope`を揃えた完全な呼び出し例を追加。

### Fixed

- Codex完了検出の正本をmanaged Stop hookからCodex自身のrollout transcript
  `task_complete.turn_id`へ変更。dispatch直前のtranscript byte境界を既存`event_cursor`で返し、
  `aiterm-wait`と`agent_transcript`が同じ構造化記録からturnを帰属する。Codex managed homeには
  Stop hookを生成せず、未使用になったCodex hook実装も配布物から撤去して、hook失敗・hook trust・
  Node実行パスをCodex完了の依存から除去した。build前に既存`dist/*.js`を消すことで、旧hookが
  dirty workspaceのtarballやMCPBへ残留する経路も閉じた。
- follow-up dispatchも毎回TUI idleを確認してから完了境界を切り、同じcursorへ複数turnが
  帰属する経路を閉じた。後発sub-agent rolloutはroot TUIの完了へ誤帰属しない。
- Claude/Grokのmanaged Stop hookは、長寿命server起動時の`process.execPath`（Homebrew Cellarの
  版付き実体）を設定へ焼き付けず、hook実行時に継承`PATH`から`node`を解決する。Node更新で
  旧Cellar実体が消えた後の`exit 127`を防ぐ。
- `write_scope`指定時だけMCP structured launch receiptから`write_scope`と
  `write_scope_enforcement`が欠落していた逆条件を修正。Codex/Grok/Composerの指定時と省略時を
  実MCP境界で回帰化し、宣言値・実効性の表示と既存receipt shapeを両立する。
- Grok/Composerの`write_scope`回帰が開発端末の実Grok CLIを暗黙利用し、clean CI runnerでは
  CLI不在で失敗する非hermetic fixtureを偽binへ固定した。
- Windowsのruntime-error-storeがlock ownerのPID再利用を防ぐprocess start identity取得だけ
  PowerShellを1秒で打ち切り、clean runnerのcold startで失敗する不整合を修正。DACL適用と同じ
  設定済みWindows command timeout（既定5秒）へ統一した。

### Verification

- full regression 322/322。main CI `30813089848`、tag CI／npm provenance publish
  `30813318513`、Official MCP Registry workflow `30813724499`がsuccess。
- npm由来の隔離installとglobal installでversion 0.21.3、3 bins、13 tools、stderr 0、
  Codex launcherの5引数完全例、廃止Codex hook非同梱を確認。公開receiptは
  [ADR 0023](https://github.com/kitepon/aiterm-mcp/blob/main/docs/adr/0023-release-0.21.3-acceptance.md)に固定した。

## [0.21.2] - 2026-08-03

### Release status

- Git tagのCIでWindows 20のprocess start identity取得が1秒上限を超え、publish jobは実行前にskipされた。
  npm、GitHub Release、Official MCP Registryへは公開せず、tagを動かさず0.21.3で置き換える。

## [0.21.1] - 2026-08-03

### Release status

- Git tagのCIが上記非hermetic fixtureで失敗し、publish jobは実行前にskipされた。npm、GitHub Release、
  Official MCP Registryへは公開せず、tagを動かさずfixtureを0.21.2で修正した。0.21.2もpublish前に
  Windows gateで止まったため、公開成果は0.21.3へ継承する。

## [0.21.0] - 2026-08-02

### Added

- `codex_agent`、`grok_agent`、`composer_agent`へ任意の`write_scope`能力宣言を追加。
  指定値はlaunch receipt、per-launch metadata、`pty_list`へ保存する。Codexの
  `write_scope:"read-only"`はCLIの`--sandbox read-only`で実効禁止する。Grok/Composerと
  Codexのパス説明は対応するsandbox/allowlist CLI機構がないため、
  `write_scope_enforcement:"declaration_only_unsupported"`で宣言記録だけであることを明示する。

### Unchanged

- `write_scope`省略時のagent launcher argv、launch receipt、metadata表示は従来どおり。

## [0.20.3] - 2026-08-01

### Fixed

- managed Claude／Fableの新規起動は、tmux sessionを作る前に同じCLIの
  `auth status --json`を検証し、正常な共有認証だけを複数sessionから再利用する。
  未認証・壊れた応答・失敗exit・timeoutは残骸を作らず明示失敗し、各sessionが
  `/login`へ流れて共有credentialを奪い合う状態を作らない。
- managed Claude内のexact `/login`・`/logout`は通常dispatchとforce送信の双方で
  副作用前に拒否する。認証の変更は通常端末で一度だけ行い、aitermはvendor所有の
  credentialを複製・symlink・lock・自動更新しない。
- Stop hookのdone event公開直後にactive marker削除だけが遅れるraceでは、同じmarkerより
  新しいresultと相関eventが揃った場合だけ回収側が短時間settleし、完了済みのexact resultを
  誤ってactive扱いしない。

### Verification

- 関連test 99/99、release full regression 317/317、実Claude Code v2.1.220／Fable 5 low effortを独立process
  3本×2波（計6 process）で同時・反復起動し、追加loginなしで全件done、exact result回収、close。

## [0.20.2] - 2026-07-26

### Fixed

- npmがauthor名の丸括弧をURL記法として再解釈し、指定したXプロフィールを
  `kitepon.dev`へ置き換えたため、author名を`Quo / クオ at kitepon.dev`へ訂正した。
  これにより作者名・所属ブランド・Xへのリンクを同時に保持する。

### Unchanged

- 0.20.1のREADME、検索語、短い説明、14ファイルのnpm tarball、およびruntime挙動は不変。

## [0.20.1] - 2026-07-26

### Changed

- npmの短い説明を、Claude CodeからCodex CLIの対話TUI（スラッシュコマンドや
  `$imagegen`を含む）を操作できる差別化点が先頭で伝わる文へ更新した。
- npm authorを`Quo / クオ (kitepon.dev)`とXプロフィールへ結び、検索語へ
  `codex-cli`、`terminal-mcp`、`persistent-terminal`、`interactive-cli`を追加した。
- 現行README（npm版・週間ダウンロード数バッジ、`npx` quickstart、
  Claude Code / Claude Desktop / Cursor設定、作者帰属）をnpmへ反映するため再公開した。
- Official MCP RegistryとMCPBの説明・版・作者帰属を同じ公開面へ同期した。
- npmの`files`を実行に必要な`dist/*.js`へ限定し、Smithery向けの旧版bundleや
  展開済み依存をnpm利用者へ重複配布しないようにした。

### Unchanged

- MCPの13ツール、3つのbin、stdio transport、PTY／agent runtimeの挙動は
  0.20.0から変更しない。公開面だけのpatch release。

## [0.20.0] - 2026-07-26

### Added

- `aiterm-wait` の outcome に `running`（まだ終わっていない）を追加。exit code は 5。
  `--timeout 0` は以前から「待たずに一度だけ観測する照会」として動いていたが、未完了を
  `timeout`（既定600秒待って終わらなかった）と同じ語で返していたため、軽い照会の答えが
  失敗・異常として親へ届いていた。これで「投げる → 自分の作業をする → 一度だけ様子を見る →
  まだなら作業へ戻る」が語彙として表現できる（ADR 0018）。

### Changed

- outcome → exit code の対応表を型で網羅強制。語を足して表を直し忘れると `undefined` から
  exit 0 になり、未完了が完了として親へ届く。その取りこぼしを compile error で止める。

### Unchanged

- 1秒以上を指定した待機の未完了は従来どおり `timeout` / exit 3。待ち方の意味は変えない。
- `done`=0 / `timeout`=3 / `closed`=4 / エラー=1、MCP の公開 tool と schema も変更なし。
- 照会は receipt・tool description で宣伝しない。押し込み機構を持たない親向けの逃げ道として
  README にだけ置き、ADR 0017 で排した「親が子のお守りをする」誘惑を戻さない。

## [0.19.3] - 2026-07-26

### Changed

- dispatch／起動時 prompt 送信後の案内を「投げっぱなし」正典へ反転した。第一文で
  「投げっぱなしでよい＝ここで待たない」を宣言し、待ち方は後段へ置き、foreground 実行の
  禁止を案内本文へ含める。従来は「即返る」の直後に完了待ち手順が続き、dispatch→wait が
  一続きの手順に見えて親がブロックする使い方へ流れていた（ADR 0017）。
- 完了待ちの起動形を親ホスト別に名指しするようにした。MCP initialize の `clientInfo.name`
  が `claude-code` の時は receipt に `Bash(command: ..., run_in_background: true)` を出す。
  取れない／未知のホストは汎用の非ブロック指示へ落ちる。抽象名詞の
  「ホストのバックグラウンドタスクとして実行」だけでは親が foreground 実行へ落ちるため。
- 未完了 session へ触れた時の復旧案内も同じ文型へ揃えた。取りこぼしゼロの `--cursor 0` は維持する。

### Unchanged

- `aiterm-wait` の既定 timeout・exit 契約・outcome 語彙・公開 schema・完了判定は変更なし。
  待つ主体は waiter プロセスであって親ではない、が本変更の分界。

## [0.19.2] - 2026-07-20

### Fixed
- Native Windows factory diagnostics now report `session_count: null` when
  the WSL-backed tmux server is not running and `pty_list.status` is
  `not_applicable`. This restores the published status/count invariant and
  lets strict factory adapters distinguish an absent session set from a
  verified empty list.

## [0.19.1] - 2026-07-19

### Fixed
- Ordinary PTY sends no longer let a pager or REPL started by an earlier line
  consume the beginning of later lines from the same multiline payload. When
  the foreground process is a POSIX shell, sanitized multiline text is encoded
  as one newline-free `eval` input, so the shell owns the complete script before
  execution begins. Single-line input, raw byte sends, and non-shell frontends
  keep their existing direct-paste behavior.

## [0.19.0] - 2026-07-19

### Added
- New `claude_approval` tool for managed Claude permission prompts. `inspect`
  binds the currently visible `Do you want to proceed?` UI to the active
  operation and a SHA-256 screen digest; `respond` relays only
  `approve_once` or `deny` while that same operation and digest remain
  current. Anonymous `pty_send` turns are supported with a null operation ID.
- Approval decisions are recorded as an owner-only, prompt-free structured
  receipt and cleaned up with the managed session.

### Fixed
- Managed Claude turns no longer deadlock when Claude Code requests a normal
  permission confirmation. Previously active-operation protection rejected
  raw `pty_send(force:true)` and every `pty_key` except `C-c`, leaving no
  supported way to answer the UI and therefore no Stop event.
- The documented `force:true` manual-intervention escape now states its real
  boundary: it does not bypass an active managed-Claude operation. Arbitrary
  text, persistent-allow choices, unknown prompt layouts, operation mismatch,
  and screens changed after inspection fail explicitly.

### Changed
- The public MCP surface is now 13 tools. Package, lockfile, server manifest,
  English/Japanese README, contributor guide, design docs, and release
  metadata are synchronized at `0.19.0`.

## [0.18.2] - 2026-07-18

### Fixed
- Managed Codex homes now snapshot-copy `agents/*.toml` custom-role
  definitions from the source `CODEX_HOME`. Symlinked definitions are resolved
  into private regular-file copies, so `codex_agent` sessions can discover the
  same custom roles without sharing mutable sessions, caches, or other home
  state. A missing or empty source `agents/` directory remains valid.
- Hook trust state is deliberately not copied as a separate credential/state
  artifact: aiterm's launch-owned Stop hook already uses
  `--dangerously-bypass-hook-trust` for that process. Project directory trust
  remains a separate safety gate and continues to come from the private
  `config.toml` snapshot; an untrusted cwd is not auto-approved.

## [0.18.1] - 2026-07-18

### Fixed
- The `aiterm-wait` / agent-metadata "not a managed session" error still
  suggested launching with `codex_agent(agent_done:true)` — an argument
  removed in v0.16 (launchers are always managed). It now points to the
  launchers themselves.

## [0.18.0] - 2026-07-18

### Added
- **Submit-strand observation** (`submit_residue`, additive nullable). Field
  report: a managed Codex child hung during MCP initialize; the initial prompt
  stayed **unsubmitted in the composer** for 2h18m while the TUI kept showing
  "Working", and nothing surfaced it. After every agent dispatch (initial
  prompt and follow-up), aiterm now runs a bounded screen poll for the sent
  text's tail lingering in the composer region (below the last input-marker
  line). `aiterm.pty-send-result.v1`, `aiterm.agent-launch-result.v1`,
  `aiterm.claude-operation-result.v1` (issue) and the
  dispatch hint carry the observation: `true` = residue confirmed (submit
  likely did not take effect; the hint explains recovery via
  `pty_key Enter` / `Escape`), `false` = no residue observed (not a proof of
  submission), `null` = not applicable / undecidable. Positive evidence only —
  no auto-retry, no silent fallback.
- Agent prompt injection now pastes with tmux `paste-buffer -p` (bracketed
  paste). tmux negotiates: panes that requested bracketed-paste mode (the
  vendor TUIs) receive the text wrapped in `ESC[200~/201~` — per paste chunk
  (macOS splits long prompts into 256-byte chunks, so a long prompt arrives as
  several consecutive bracketed pastes) — which hardens pastes against
  mid-word key-interpretation corruption and
  dropped submits; panes that did not request it receive the text unchanged.
  Regular shell `pty_send` behaviour is untouched. Byte-level regression fixed
  in `test/core-tmux.test.mjs`.

### Changed
- The pre-initial-prompt TUI ready gate no longer counts a Codex/Claude screen
  as ready while it shows a busy indicator ("esc to interrupt"), closing the
  window where the initial prompt was pasted into a TUI whose startup work
  (e.g. MCP initialize) was still running behind a visible composer.
  Grok/Composer keep the previous gate (no captured busy-string evidence yet).

### Fixed
- Removed stale v0.15-era guidance from six error/hint messages that still
  told the caller to retry `pty_send(wait:"agent_done")` — an argument that no
  longer exists since v0.16. They now point to the actual v0.17 procedure
  (`aiterm-wait --cursor 0` for initial-prompt completion — cursor 0 is safe
  because the event file is per-launch, and omitting `--cursor` would start at
  the waiter's EOF and could skip an already-written done event — plain
  `pty_send` dispatch, `pty_open` for manual operation).

## [0.17.0] - 2026-07-18

### Changed (BREAKING)
- `aiterm-wait` exit codes now mirror the receipt's `outcome` so exit status
  alone can never be misread as completion: `0` = `done`, `3` = `timeout`
  (turn **not** finished; default `--timeout` is 600 s), `4` = `closed`,
  `1` = error. Previously every observed outcome exited `0`. The receipt's
  `outcome` remains authoritative.

### Added
- `aiterm.agent-launch-result.v1` gains two additive nullable fields:
  `event_cursor` and `wait_command` (a copy-pasteable
  `aiterm-wait --session <id> --cursor <n>`), non-null exactly when the launch
  carried an initial `prompt` (a turn is in flight from launch). Durable
  callers no longer need to discover the completion procedure from other
  tools' descriptions.

### Fixed
- Tool descriptions, launch/dispatch hints, and not-yet-complete errors no
  longer imply that an `aiterm-wait` exit means completion. All four launcher
  descriptions now state the completion procedure; `pty_read(agent_transcript)`
  "not complete yet" errors point to the `aiterm-wait` background run instead
  of leaving the caller to poll.

## [0.16.0] - 2026-07-18

### Changed (BREAKING)
- **The blocking wait surface is gone.** A parent agent never blocks on aiterm:
  - `pty_send` no longer accepts `wait` / `timeout` / `screen` / `lines` /
    `operation_id`. Sending to an agent session is now automatically a
    **dispatch**: the TUI ready gate and submit separation still run, the call
    returns immediately, and the result envelope
    (`aiterm.pty-send-result.v1`, `mode: "sent" | "agent_dispatch"`) carries an
    `event_cursor` — the event-file boundary taken just before the send.
    Completion is observed by running
    `aiterm-wait --session <id> --cursor <event_cursor>` as a host background
    task (its exit is the push notification); results are collected with
    `pty_read(agent_transcript: true)` or `claude_turn recover` as before.
    `force: true` bypasses dispatch for manual intervention on non-Claude
    agent sessions. An active managed-Claude turn remains protected; v0.19.0
    adds the dedicated approval relay for its permission UI.
  - `claude_turn issue` no longer takes `timeout`; it is dispatch-only and
    returns `accepted` immediately. Recovery semantics are unchanged.
  - Launchers (`claude_agent` / `codex_agent` / `grok_agent` /
    `composer_agent`) no longer accept `agent_done` / `wait` / `timeout` /
    `screen` / `lines`. **Every launch is managed** (Stop-hook completion
    detection installed); an initial `prompt` is submitted through the ready
    gate and the launcher returns without waiting. For raw manual TUI driving,
    open a plain `pty_open` session and start the vendor CLI yourself.
- `aiterm-wait` gained `--cursor <n>` so the waiter can start after the
  dispatch without missing a completion (start-order independent for every
  vendor, not just Claude's `--operation`).

### Fixed
- tmux is now always spawned with a UTF-8 `LC_CTYPE` when the effective locale
  is unset or plain `C`/`POSIX` (common for GUI-launched MCP clients). A tmux
  server started under a C locale corrupts multibyte input — dropped and
  reordered bytes in `send-keys`/paste (Japanese prompts garbled) — and a C
  locale client sanitizes tabs in `list-sessions -F` output to `_`, which
  silently broke the `pty_list` agent column. Explicit non-C locales (including
  `C.UTF-8`) are respected; a stale `LC_ALL=C` is dropped so the injection can
  take effect. Note: an already-running tmux server keeps its startup locale
  until restarted.

## [0.15.0] - 2026-07-18

### Added
- Interactive Claude Code sessions now use the same persistent, user-visible
  PTY model as the other agent launchers. Managed turns correlate a durable
  caller operation ID through dispatch, Stop result, timeout recovery, and
  transcript read without re-sending the prompt.
- `pty_close` now returns an `aiterm.pty-close-result.v1` structured receipt
  with `closed` or `already_closed`. Retrying the same session ID after an MCP
  response loss therefore recovers the terminal close outcome exactly.
- New `aiterm-wait` binary for fire-and-forget ("B-style") orchestration: it
  observes the vendor Stop-hook completion event as a pure reader and exits with
  a one-line `aiterm.agent-wait-result.v1` receipt (`done` / `timeout` /
  `closed`). Run it as a parent harness background task so a completion becomes a
  process exit — a harness that re-invokes its agent on background-task exit
  (Claude Code) is woken with zero polling, and the parent tool call never
  blocks. The waiter takes no locks and never writes session or dispatch state,
  so any number run beside the MCP server and beside each other; `--operation`
  makes Claude recovery start-order-independent. Backed by the exported
  `observeAgentDone()` core primitive. A Codex parent has no equivalent
  wake-on-completion hook yet (upstream openai/codex#17543 / #18056), so it keeps
  using the blocking wait or manual recovery.

## [0.12.3] - 2026-07-14

### Fixed
- Grok/Composer `agent_done` launches now pass the validated canonical OAuth
  file through vendor-owned `GROK_AUTH_PATH`. The per-launch isolated homes no
  longer symlink auth/lock files that Grok's atomic replacement can detach from
  the real credential store; refresh and browser approval now persist to the
  normal credential without weakening hook/config isolation.
- PTY text delivery now loads uniquely named tmux buffers through stdin. macOS
  uses UTF-8-safe 256-byte paste chunks to avoid the observed long-input PTY
  truncation, while Linux and WSL keep a single bounded paste. Per-session
  cross-process locks prevent concurrent sends from interleaving, inputs above
  64 KiB fail before any bytes are sent, and partial failures never press Enter
  automatically. A stale send lock fails closed until the session is stopped,
  avoiding unsafe automatic-recovery ABA races. Runtime capability discovery preserves exact control bytes
  and line feeds across older tmux (without `paste-buffer -S`) and newer tmux
  (where `-S` disables the new `vis(3)` conversion).
- Runtime error-store contention no longer misclassifies ordinary hostile
  error text as a replaced lock entry; only typed disappearance/replacement
  races are skipped, while malformed ownership/mode/link state still fails
  loudly.

## [0.12.2] - 2026-07-13

### Added
- `diagnostics`: a read-only, machine-readable factory diagnostic that reports
  package version, MCP call readiness, a privacy-safe PTY-list summary, and
  optional Codex/Grok launcher availability. It never launches a PTY or agent,
  and excludes paths, environment values, credentials, command text, terminal
  output, and raw logs. Optional unset dependencies report `not_applicable`;
  indeterminate probes report `unverified`.
- Product-owned local runtime error aggregation and the `aiterm-runtime-errors`
  snapshot/ack/resolve/reopen CLI. Collection is explicit opt-in through the
  canonical dotagents `collection.enabled` JSON boolean; the store is offline,
  accepts only fixed error codes/templates, preserves unacknowledged records,
  and exposes only bounded privacy-safe status through `diagnostics`.
  MCP-side collection/diagnostics run in timeout-bounded child processes;
  persisted input is exact-validated with fingerprint recomputation; locks bind
  PID/start identity/token; permissions are revalidated; and typed ownership
  prevents lower PTY failures from being counted again as launcher failures.
- Collection is disabled by default and the local store performs no network I/O.
  Public commit `239e7e4`, provenance CI `29245251184`, npm `latest`, tag /
  GitHub Release, MCP Registry workflow `29245462227`, and a registry-derived
  isolated install were verified.

### Fixed
- `aiterm-runtime-errors` now recognizes npm's POSIX bin symlink as its direct
  entrypoint, preventing a successful empty response from packed/global installs.

## [0.12.1] - 2026-07-11

Hardening sweep that clears the audit's remaining low-priority notes
(`docs/11` section C — now fully consumed). Regression suite 203 → 205.

### Fixed
- Stop hooks now check the `writeSync` return value when appending an event
  line; a short write (e.g. ENOSPC) is truncated back to the pre-write size
  and reported, so a fragment can never corrupt the next event line.
- `latestAgentDoneEvent` no longer goes silently blind when the events file
  exceeds 1 MB: it now reads a bounded 64 KB tail (dropping the first partial
  line), so `agent_event_seen` / `last_turn_id` metadata stays live on
  long-lived agent sessions — and mid-size files are read more cheaply than
  before (the old path read the whole file up to 1 MB on every read).
- Non-agent sessions no longer pay the agent-metadata directory probe on
  every `pty_read`: a 2-second in-process negative cache (absence-only,
  read-suffix path only, invalidated on `openAgent`/`closeSession`/`killAll`)
  skips the redundant filesystem work.

## [0.12.0] - 2026-07-11

Full-repo adversarial audit (multi-agent find → adversarial refutation → live
smoke) plus the fixes and one feature that survived it. Design record and
rejection ledger: `docs/archive/11_audit-2026-07-11.md`; transcript-read design:
`docs/archive/12_agent-transcript-read-plan.md`. Regression suite 183 → 203.

### Added
- `pty_read({ agent_transcript: true })` recovers an agent session's most
  recently completed turn's final assistant message, in plain text, from the
  vendor's structured session transcript (JSONL under the managed home). This
  fixes the case where a long agent answer is truncated by the `wait:
  "agent_done"` screen tail (pane height ≈ 24 lines). Codex joins on the Stop
  hook `turn_id`; Grok/Composer take the assistant rows after the last
  non-synthetic user row. The extracted text is bounded through the normal
  reduction pipeline. Mutually exclusive with `screen`/`full`/`rtk`/
  `line_range`/`wait` (`lines` is allowed). Missing transcript / non-agent
  session / no extractable message are explicit errors, never a silent empty.
- `pty_list` now appends agent metadata (`agent=<kind> agent_done=true`, plus
  `vendor_session_id` once bound) to agent session rows, so a resumable
  Codex/Grok/Composer session is distinguishable after an MCP server restart.
  Plain shell rows are unchanged.
- `codex_agent` launch responses now surface the inherited managed-config
  reality: `managed config: mcp_servers <N> 個継承 / approval_policy=… /
  sandbox_mode=… / hook trust bypass 有効`. The inheritance itself is the
  intended design (the child matches the terminal's Codex behavior); this only
  makes its consequences visible so a "review-only" child isn't silently
  full-access.

### Fixed
- Agent `wait` file locks now reclaim stale locks. A lock left behind by a
  crashed/killed waiter (the pid recorded in the lock is dead, or the lock is
  old and unreadable) no longer rejects `wait:"agent_done"` on that session
  forever; the live-pid check (`process.kill(pid, 0)`) reclaims dead locks and
  fails safe (rejects) when liveness is indeterminate. `closeSession`/`killAll`
  now also honor a live cross-process wait lock (previously only the in-process
  set), with the holder pid in the message. Agent metadata writes are now
  atomic (temp + rename).
- `reduceOutput` now bounds over-long single lines (head + tail with a restore
  hint), so a few huge lines — e.g. a full-screen TUI's absolute-cursor repaint
  stream — no longer slip past the line-count fold and blow the response token
  budget. Line count and order are preserved (the `line_range` domain is
  unchanged); `raw: true` is untouched.
- Reading from a mid-multibyte offset (full/range 8 MB truncation and the
  incremental path) no longer emits a leading U+FFFD; the skipped bytes are
  accounted into the next offset.
- The pytest reducer returns `null` (falls back to generic) when the output has
  no pytest evidence, instead of replacing an unrelated command's output with a
  fabricated "Pytest: No tests collected". `classify` is unchanged, so genuine
  pytest wrappers still reduce; the six golden fixtures stay byte-exact. Empty
  input now yields `null` too.
- The destructive-command tripwire now absorbs a `--` option terminator
  (`rm -rf -- /` was previously waved through), and `pty_send({ rtk: true })`
  re-checks the tripwire against the post-`rtk`-rewrite text before sending.
- `pty_read` with an inverted `line_range` (`"5:3"`) is now an explicit error
  instead of a silent empty result.
- Quiescence detection no longer mis-attributes a completion when output
  arrives during the foreground-shell probe: the size samples are from the
  past while the `pane_current_command` check is now, and output landing in
  that gap used to be returned as `via quiescent` even though a `mark`
  sentinel (or `until` match) was already in the log. The stability window is
  now re-validated (re-stat) after the probe; if the log grew, the loop
  re-runs and the sentinel/`until` claims the completion. Found by CI on slow
  macOS runners (the B1 regression test), where the `sleep 0.6` margin over
  the 0.5 s quiescence window was routinely blown.
- The `force` / `mark` argument descriptions now state their full effect
  (`force` also lifts the initial-prompt mixing guard; `mark` needs `enter` to
  actually run the sentinel). Codex managed-config pin overrides now also match
  quoted TOML keys.

### Tests
- Added `tools/call` dispatch coverage to the smoke test (unknown tool, bad
  args, inverted `line_range` — all `isError`), plus regressions for wait-lock
  reclamation, transcript recovery (both vendor shapes), the line/byte guards,
  and the tripwire gaps.

## [0.11.0] - 2026-07-11

### Added
- Agent launchers accept a `model` argument. `codex_agent` passes it as `-m`
  and, when `agent_done: true` creates a managed `CODEX_HOME`, explicitly
  passed `model` / `reasoning_effort` values also rewrite the corresponding
  top-level pins in the managed `config.toml` copy, so terminal pins (for
  example an `ultra` effort pin, which enables proactive multi-agent
  delegation) no longer silently leak into interactive children.
  `grok_agent` / `composer_agent` use it to override `--model`.
- Codex launch responses now state the effective model and effort with their
  origin — argument, terminal-config inheritance, or CLI default — and warn
  explicitly when the effective effort is `ultra`.

### Changed
- `grok_agent` default model moved from the stale `grok-build` slug to
  `grok-4.5` (`grok-build` no longer exists in the live model catalog).
- `grok_agent` / `composer_agent` now reject `reasoning_effort` with a clear
  error before creating a session, instead of forwarding `--effort` to the
  interactive TUI where the grok CLI warns and ignores it (the flag is
  headless-only, and Composer does not support reasoning effort at all). The
  former `low/medium/high/xhigh/max` enum on these tools is gone; `codex_agent`
  keeps an unconstrained string (CLI-version dependent, up to `ultra`).

## [0.10.0] - 2026-07-09

### Added
- Codex launcher initial-prompt waits: `codex_agent` now exposes `wait`,
  `timeout`, `screen`, and `lines` for the launch-time `prompt`.
  `prompt + wait: "agent_done"` starts the persistent TUI first, waits for the
  TUI input area, submits the initial prompt, and waits for that first turn's
  Stop hook. `wait: "agent_done"` requires both `prompt` and
  `agent_done: true`; it does not implicitly enable hooks. Grok/Composer
  initial-prompt waits are intentionally not exposed until the post-OAuth smoke
  passes; their existing follow-up `pty_send(wait:"agent_done")` route remains
  unchanged.
- Agent-session reads now include auxiliary metadata such as
  `initial_prompt`, `agent_event_seen`, `completion_attribution=none`,
  `last_turn_id`, and a best-effort `frontend` hint. Stale hook events are not
  promoted to `is_complete=True`.

### Fixed / Hardened
- Codex initial launcher prompts are no longer placed on the shell command line
  in the MCP launcher path, avoiding shell continuation display for long or
  multiline prompts. If the TUI is blocked before input, for example on a
  vendor login screen, the prompt is not sent and the launcher returns the
  session with `initial_prompt=not_sent`.
- Ordinary `pty_send` now refuses to type into a session while a launch-time
  initial prompt is still `pending` or `sent`, preventing follow-up input from
  mixing into the same live TUI turn. Manual takeover is still possible with
  `pty_key` or intentional `pty_send(..., force:true)`.
- Post-launch initial-prompt failures preserve the created `session_id` in the
  error text, so the caller can inspect or recover the remaining session instead
  of losing the handle.

### Changed
- Synced release-facing documentation, RAG notes, and distribution playbooks to
  the `v0.10.0` state after adversarial documentation verification.
- Added release metadata version-sync coverage so `package.json`,
  `package-lock.json`, and `server.json` stay aligned after release hardening.

### Docs / Verification
- Rechecked the public docs against npm/global install/Official MCP Registry
  state, current CI shape, and the **177-test** regression suite.
- Verified real Codex launcher `prompt + agent_done:true + wait:"agent_done"`
  smoke for single-line, long Japanese, and multiline Japanese prompts.
- Attempted the internal Grok/Composer initial-prompt route before exposing it;
  the current environment stopped at OAuth browser approval and correctly
  returned `initial_prompt=not_sent` without sending the prompt. Public schema
  therefore remains Codex-only for launch-time initial-prompt waits.
- Archived completed planning/checklist documents so `docs/` keeps only live
  docs and current operational notes at top level.

## [0.9.1] - 2026-07-07

### Fixed / Hardened
- Codex `agent_done` managed `CODEX_HOME` now allowlists only the required
  normal-home files: `auth.json` is linked for authentication and `config.toml`
  is copied privately. Other normal `~/.codex` entries are no longer symlinked
  into the managed home, reducing write-through side effects while still keeping
  aiterm-owned Stop hooks isolated from the user's normal `hooks.json`.

## [0.9.0] - 2026-07-07

### Added
- **Hook-backed agent turn completion**: `codex_agent` / `grok_agent` /
  `composer_agent` can opt into `agent_done: true`, and `pty_send` now accepts
  `wait: "agent_done"` to wait for the launched agent CLI's turn boundary before
  returning the final terminal observation. This adds no new tools; it keeps the
  existing persistent-PTY model and uses vendor Stop hooks only as the completion
  boundary.
- `pty_send` schema fields for agent waits: `wait`, `timeout`, `screen`, and
  `lines`. `wait: "none"` remains the default and preserves the existing send
  behavior.
- Managed Codex/Grok/Composer hook route: launch-local vendor homes install
  aiterm-owned Stop hooks without editing the user's normal hook files. Grok and
  Composer isolate `GROK_HOME` / `HOME` to suppress compat hook and plugin
  contamination while sharing the normal Grok home's `auth.json` and
  `auth.json.lock` as a pair.

### Fixed / Hardened
- Prevent stale or unrelated hook events from completing the wrong turn:
  `launch_id`, `vendor_session_id`, initial prompt completion, pre-send EOF, and
  post-bind missing/null vendor ids are all guarded.
- Wait for the launched agent TUI to reach its input prompt before the first
  unbound `pty_send(wait:"agent_done")`; if the TUI is not ready, aiterm now
  fails before sending text instead of dropping input and later timing out.
- Reject concurrent `wait:"agent_done"` calls for the same session across both
  in-process and cross-process MCP server instances with an agent wait lock file.
- Harden hook event files and Grok auth lock handling against symlink/hard-link
  attacks, loose state directories, malformed or oversized JSONL, and cleanup
  that could otherwise follow symlink targets.
- Treat a configured but missing `XDG_RUNTIME_DIR` as unusable and fall back to
  the normal temp dir for agent state, matching CI and non-login Linux shells.
- Improve screen settling after hook completion so an old stable screen is not
  returned before the agent's rendered output catches up.

### Docs / Tests
- Documented `agent_done` usage, limits, and platform support in README,
  design docs, ADR, and RAG. `agent_done` is supported on Linux, WSL2, and
  macOS; native Windows keeps the core PTY tools and agent launchers but not
  `agent_done` yet.
- Expanded regression coverage to **167 tests**, including hook wrappers,
  managed homes, event parsing, race/security cases, MCP schema, and screen
  settle / TUI-ready behavior.
- Verified real MCP `tools/call` smoke for Codex, Grok, and Composer
  `agent_done` plus a normal Python REPL PTY smoke.

## [0.8.0] - 2026-07-05

### Fixed (全域監査スイープ 2026-07-05 — 詳細は docs/archive/03_audit-sweep-2026-07.md)
- **pytest 収集エラーの誤変換**: `read rtk:true` で pytest の収集エラー（import 失敗等）が
  `Pytest: No tests collected` や `Pytest: 1 passed` に潰れ、赤を無害/緑と誤読していた問題を修正（C1）。
- **mark 完了検出のエコー誤爆**: `pty_send(mark:true)` の sentinel がコマンドエコーに部分一致し、
  長時間コマンドで早期に「完了」と偽っていた問題を修正。数字アンカー sentinel で自動検出（B1）。
- **エージェント起動の破壊ゲート誤爆**: `codex_agent`/`grok_agent`/`composer_agent` の初手 prompt に
  `rm -rf /`・`git reset --hard` 等の語を含めると起動が拒否されていた誤検知を解消（A4）。
- **破壊ゲートのすり抜け**: `rm -rf ./*`・`rm -rf "/"`・`rm -rf ..`・`rm -rf ./` を遮断対象に追加（B2）。
- **セッションログの復活**: 外部 kill 後に残った同名ログを新規出力として返す問題を truncate で修正（B5）。
- **UTF-8 境界分断 / DCS・APC 残存**: 増分読みの文字境界丸めと制御シーケンス除去を強化（B3/B10）。
- エージェント起動の Windows 対応（bin/cwd の WSL パス変換）・env bin 実在検証・cwd の空/`~` 検証（A1/A3/A6）。
- reducer の分類/除去精度（stripShellFrame の過剰除去、`python3 -m pytest`・`uv/poetry run` 等の分類）（C2-C6）。

### Changed
- **`pty_read` の `until` を既定でリテラル部分一致に**（従来は正規表現直解釈）。`$ ` や `[..]` 等が
  メタ化して永遠に待つ事故を防ぐ。正規表現が必要なときは `until_regex: true` でオプトイン（B4）。
- `pty_send(mark:true)` は `pty_read(wait:true)` が until 無しでも完了を自動検出するように（B1）。
- `pty_read` の `screen+wait`（完了後に画面取得）・`full+lines`（末尾 N 行）を機能化（従来は黙殺）（B11）。
- 読み取り・完了検出のメモリ/tmux spawn を削減（fd 範囲読み・伸長中の生存確認省略）（B6/B7）。

### CI / Infra
- ネイティブ Windows CI（windows-latest, Node 20/22, 非ブロッキング）を追加。純粋層を検証（C9）。
- registry publish が npm publish の完了を待つ／再 publish は idempotent にスキップ（C10/C11）。
- テストのタイミング依存（固定 sleep・smoke の timeout 挙動）を解消しフレイキーを除去（C8）。

### Added
- `.github/workflows/registry.yml`: publishes `server.json` to the Official MCP
  Registry via GitHub OIDC (on release, or manual dispatch). aiterm-mcp is now
  listed in the Official MCP Registry (which auto-propagates to PulseMCP and the
  GitHub MCP Registry) and on mcp.so.
- `.github/avatar.svg` + `.github/avatar.png`: square avatar mark (terminal
  `>_` prompt) for directory listings and social cards.

### Changed (metadata)
- CI: bump `actions/checkout` and `actions/setup-node` to v5 (the Node 20 action
  runtime is being removed from GitHub Actions).

## [0.7.1]

Codex 独立レビュー（gpt-5.5 high・実 CLI 検証つき）の指摘5件＋追加発見2件の修正。

### Fixed
- **`openAgent` が失敗時に session を残さない**: 前提検証（effort → CLI bin → cwd）を session
  作成前に完了させ、起動コマンド投入（send）が失敗した場合は作成済み session を片付けてから
  エラーを伝える。特に cwd 不存在は従来 `cd` がシェル内で静かに失敗し「起動した」と偽の成功を
  返していた——事前検証で明示エラーに。
- **`reasoning_effort` の検証**: grok/composer は有限集合（low/medium/high/xhigh/max）を
  スキーマ（z.enum）と core の両方で拒否（session 作成前）。codex は CLI 側の値集合が版で
  変わるため縛らない。
- **`pipe-pane` の失敗を検知**: 従来は戻り値を無視して成功を装い、以後の `pty_read` が永遠に
  空を返した。失敗時は作成した session を破棄して明示エラー。
- **自動採番の高並行スケール**: 線形 t{i} リトライは全員が同じ「最小の空き番号」に殺到して
  上限20回でも枯渇し得た。衝突時は乱数 nonce 名（`t-xxxxxx`・1600万空間）へ切替え。
  実測: 20プロセス同時 open で 20/20 成功・全一意。
- **smoke テストの期待値置き去り**: v0.7.0 で agent ツール3個を追加した際にツール一覧の期待値を
  更新し忘れテストが赤のままだった（6→9 ツールに更新）。

### Changed
- `codex_agent` の説明を実態に合わせた: 「gpt-5.5」固定の断定を外し「モデルは Codex CLI の既定」
  に（実装は `-m` を渡していないため。モデル固定が要るなら将来 model 引数を追加する）。

### Added
- `test/core-agent.test.mjs`: openAgent の前提検証・残骸ゼロ保証の characterization テスト4本
  （CODEX_BIN 偽装で CLI 未導入環境でも走る・隔離ソケット）。

## [0.7.0]

### Added
- **対話型エージェント起動ツール**（モデルごとに1つ＝ツール名/説明でどのモデルか一目瞭然）:
  - `codex_agent` — Codex (OpenAI・モデルは Codex CLI の既定) の対話 TUI を永続端末に起動
  - `grok_agent` — Grok Build の Grok モデル (grok-build) の対話 TUI を起動
  - `composer_agent` — Grok Build の Composer モデル (grok-composer-2.5-fast) の対話 TUI を起動
  いずれも session_id を返し、以後は `pty_read`/`pty_send` で対話操作する（＝aiterm の対話パラダイム）。
  `reasoning_effort`（思考レベル）・`cwd`・`prompt`（初手）・`session_name` を引数で受ける。

### Changed
- `openSession` の自動採番を並行安全化: 複数エージェントが同時に名前なし open した際の TOCTOU
  競合を、衝突時に静かに次名でリトライして解消（明示名は従来どおり既存でエラー＝意図的共有と区別）。

### Removed
- `delegate` tool（v0.5.0-0.6.0）を撤去。非対話ワンショットは aiterm（対話型端末）の責務でなく、
  非対話 codex 委譲は codex-sidecar（codex_work/review/generate 等）が担う。aiterm は対話に専念。

## [0.6.0]

### Added
- `delegate` tool に `backend`（codex|grok）パラメータ: MODELS.md の第一選択（Codex＝OpenAI枠／Grok
  Build＝xAI枠）に構造を合わせた。**codex は稼働**、**grok は要 `grok login`＋非対話呼び出しの実測が
  未完のため明示的に「未確定」を返す**（動くフリを避ける。login＋実測後に有効化）。

### Changed
- `delegate` の出力を整形: codex の生 stdout（思考過程・セッションメタ込みで巨大）でなく、
  `codex exec --output-last-message` でエージェントの**最終メッセージだけ**を回収して返す
  （review 出力が 60k字→数十字に。空/失敗時のみ生出力へ明示フォールバック）。

## [0.5.0]

### Added
- `delegate` tool: 実装の物量や独立レビューを Claude レート非依存の外部AI(Codex)へ委譲する。
  `mode=exec`（codex に実装させる・workspace-write）／`mode=review`（read-only レビューさせ指摘を返す）。
  統括(Claude)のレート窓を温存する。`prompt`/`mode`/`cwd`/`timeout_sec` を取り、codex 未導入環境では
  明示 no-op を返す（公開レジストリの他利用者を壊さない）。ロジックは `core.delegate`。

## [0.4.1] - 2026-06-08

### Changed
- Discoverability metadata & docs (no code or behavior change from 0.4.0):
  added `mcpName` and an Official MCP Registry `server.json` manifest (npm /
  stdio), a Glama `glama.json` claim file, and expanded npm keywords
  (`mcp-server`, `claude-code`, `cursor`, `devtools`).
- README (EN + JA) reworked for first-time visitors: leads with the
  SSH-persistence pitch, replaces the placeholder demo mock with **real captured
  `pty_read` output** (token-reduction and completion detection shown on genuine
  bytes), names comparison competitors, de-duplicates the install steps, and
  moves the constraints list below the fold.

## [0.4.0] - 2026-06-02

### Added
- Nested completion early-return: while nested (ssh/docker/REPL foreground) with no `until`, `pty_read({ wait: true })` now returns `is_complete=False via nested` as soon as output settles, instead of waiting the full `timeout` for a signal that cannot fire there. The read advises passing `until` (a prompt regex) or `mark: true` for a confirmed completion. Certainty is unchanged (still none in that case) — only the wasted wait is removed.

### Changed
- `is_complete` is reported `True` only for confirmed completion layers (`until` / `dead` / `quiescent`); `timeout` and the new `nested` are reported `False`.

## [0.3.1] - 2026-06-02

### Changed
- Documentation-only release so the npm package page reflects the refreshed README (Quickstart, Demo, and a clearer call to action). No code or behavior changes from 0.3.0.

## [0.3.0] - 2026-06-02

Native macOS support. macOS previously rode the generic POSIX path (`isWin=false`)
but was never verified on real hardware; this release closes the macOS-specific
operational gaps in the tmux resolution layer. Verified on Apple Silicon
(Homebrew tmux 3.6b): 92/92 tests plus a live E2E run (open / send / quiescence /
mark+until / screen / list / close). The POSIX and Windows paths are unchanged.

### Added
- `resolveTmux()` in `src/core.ts`: resolves the tmux binary in the order
  `AITERM_TMUX` (explicit override) → `PATH` → Homebrew defaults
  (`/opt/homebrew/bin` on Apple Silicon, `/usr/local/bin` on Intel), then caches
  the result. This finds tmux even under GUI launch, where the default `PATH`
  lacks the Homebrew bin directory. When tmux is found off `PATH`, the chosen
  path is announced on stderr (no silent fallback).
- CI `test-macos` job on `macos-latest` (Node 18/20/22, `brew install tmux`); the
  `publish` job now gates on `needs: [test, test-macos]`.
- `test/core-resolve.test.mjs` covering the POSIX tmux-resolution negative path
  (a bad `AITERM_TMUX` yields a clear code-2 error instead of an empty-stderr
  failure; skipped on native Windows, which uses the WSL bridge).

### Fixed
- Missing tmux now produces a clear `brew install tmux` diagnostic instead of a
  cryptic empty-stderr failure; the `tmux()` `ENOENT` case is distinguished from
  a generic non-zero exit.
- The bash 3.2 "switch to zsh" deprecation banner is suppressed via
  `new-session -e BASH_SILENCE_DEPRECATION_WARNING=1`. The `-e` flag is
  darwin-gated (and applied only when the shell is `bash`) because it requires
  tmux ≥ 3.2 and would break older Linux tmux.

## [0.2.0] - 2026-06-02

Native Windows support via a WSL tmux bridge. Windows has no tmux, so every tmux
call is bridged through `wsl.exe -e tmux`. The POSIX (Linux / WSL2 / macOS) path
is behaviorally unchanged.

### Added
- Native Windows backend: all tmux invocations routed through `wsl.exe -e tmux`,
  with the control socket on the WSL-native filesystem and pipe-pane logs read
  back via `/mnt` (with a Windows-only settle step before declaring completion).
  Requires WSL with tmux installed inside it.
- `toWslPath()` drive-path translation, plus `test/core-space-path.test.mjs`
  (pipe-pane capture under a space-containing temp path). The existing
  `core-pure`, `core-readoutput`, and `core-tmux` suites were extended with
  regression coverage for the bridge, session-name validation, path traversal,
  and offset clamping.

### Changed
- Session-name validation hardened and enforced at every entry point to block
  path traversal and shell injection (names must match `/^[A-Za-z0-9_-]{1,64}$/`).

## [0.1.0] - 2026-06-02

Initial npm publish (with provenance): a Node/TypeScript rewrite of the Python MVP
prototype (preserved under `prototype/python/` as the porting source and reference).

### Added
- stdio MCP server exposing exactly 6 tools: `pty_open`, `pty_send`, `pty_read`,
  `pty_key`, `pty_close`, `pty_list`. SSH, containers, and REPLs are not separate
  tools — you nest into the one PTY by `pty_send`-ing `ssh host`, `docker exec …`,
  etc.
- tmux backend: one persistent local PTY per session, surviving MCP server/client
  restarts via the tmux daemon. tmux is started with `-f /dev/null` (ignores
  `~/.tmux.conf` for reproducibility); all sessions live on one socket, so
  `tmux kill-server` removes them all. A human can co-drive any session via
  `tmux -S … attach -t <id>` (the attach command is printed by `pty_open`).
- Token-reducing reads: strip control characters, collapse repeats, head+tail
  elision with a restore hint and a meta line. `pty_read({rtk:true})` applies
  per-command reducers (git status/log, grep, pytest, df, make, …) as a
  self-contained reimplementation — no `rtk` binary required.
  `pty_send({rtk:true})` delegates to the external `rtk` binary if present and
  passes through otherwise (`src/rtk.ts`).
- Four-layer completion detection: process exit (dead) / until-regex /
  quiescence (output settled AND shell is back) / timeout. While nested
  (ssh/docker), quiescence cannot fire by design — use `until` or `mark`.
- Safety gate: `pty_send` blocks destructive commands (`rm -rf /`, `mkfs`,
  `dd of=/dev/`, `DROP TABLE`, fork bomb, `git reset --hard`, `curl … | sh`, …),
  overridable with `force:true`. It is a tripwire, not a sandbox: it does not
  catch relative-path `rm`, post-`$VAR`-expansion danger, or commands on the far
  side of an ssh hop. `pty_read` neutralizes control characters in returned text.
- Node regression suite (`node:test`, `npm test`, tmux required) and CI on
  `ubuntu-latest` for Node 18/20/22, publishing to npm on `v*` tags with
  provenance.

[Unreleased]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.223...HEAD
[0.70.223]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.222...v0.70.223
[0.70.222]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.221...v0.70.222
[0.70.221]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.220...v0.70.221
[0.70.220]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.219...v0.70.220
[0.70.219]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.218...v0.70.219
[0.70.218]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.217...v0.70.218
[0.70.217]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.216...v0.70.217
[0.70.216]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.215...v0.70.216
[0.70.215]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.214...v0.70.215
[0.70.214]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.213...v0.70.214
[0.70.213]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.212...v0.70.213
[0.70.212]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.211...v0.70.212
[0.70.211]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.210...v0.70.211
[0.70.210]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.209...v0.70.210
[0.70.209]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.208...v0.70.209
[0.70.208]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.207...v0.70.208
[0.70.207]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.206...v0.70.207
[0.70.206]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.205...v0.70.206
[0.70.205]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.204...v0.70.205
[0.70.204]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.203...v0.70.204
[0.70.203]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.202...v0.70.203
[0.70.202]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.201...v0.70.202
[0.70.201]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.200...v0.70.201
[0.70.200]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.199...v0.70.200
[0.70.199]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.198...v0.70.199
[0.70.198]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.197...v0.70.198
[0.70.197]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.196...v0.70.197
[0.70.196]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.195...v0.70.196
[0.70.195]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.194...v0.70.195
[0.70.194]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.193...v0.70.194
[0.70.193]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.192...v0.70.193
[0.70.192]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.191...v0.70.192
[0.70.191]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.190...v0.70.191
[0.70.190]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.189...v0.70.190
[0.70.189]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.188...v0.70.189
[0.70.188]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.187...v0.70.188
[0.70.187]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.186...v0.70.187
[0.70.186]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.185...v0.70.186
[0.70.185]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.184...v0.70.185
[0.70.184]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.183...v0.70.184
[0.70.183]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.182...v0.70.183
[0.70.182]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.181...v0.70.182
[0.70.181]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.180...v0.70.181
[0.70.180]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.179...v0.70.180
[0.70.179]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.178...v0.70.179
[0.70.178]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.177...v0.70.178
[0.70.177]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.176...v0.70.177
[0.70.176]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.175...v0.70.176
[0.70.175]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.174...v0.70.175
[0.70.174]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.173...v0.70.174
[0.70.173]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.172...v0.70.173
[0.70.172]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.171...v0.70.172
[0.70.171]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.170...v0.70.171
[0.70.170]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.169...v0.70.170
[0.70.169]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.168...v0.70.169
[0.70.168]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.167...v0.70.168
[0.70.167]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.166...v0.70.167
[0.70.166]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.165...v0.70.166
[0.70.165]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.164...v0.70.165
[0.70.164]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.163...v0.70.164
[0.70.163]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.162...v0.70.163
[0.70.162]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.161...v0.70.162
[0.70.161]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.160...v0.70.161
[0.70.160]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.159...v0.70.160
[0.70.159]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.158...v0.70.159
[0.70.158]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.157...v0.70.158
[0.70.157]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.156...v0.70.157
[0.70.156]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.155...v0.70.156
[0.70.155]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.154...v0.70.155
[0.70.154]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.153...v0.70.154
[0.70.153]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.152...v0.70.153
[0.70.152]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.151...v0.70.152
[0.70.151]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.150...v0.70.151
[0.70.150]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.149...v0.70.150
[0.70.149]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.148...v0.70.149
[0.70.148]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.147...v0.70.148
[0.70.147]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.146...v0.70.147
[0.70.146]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.145...v0.70.146
[0.70.145]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.144...v0.70.145
[0.70.144]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.143...v0.70.144
[0.70.143]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.142...v0.70.143
[0.70.142]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.141...v0.70.142
[0.70.141]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.140...v0.70.141
[0.70.140]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.139...v0.70.140
[0.70.139]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.138...v0.70.139
[0.70.138]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.137...v0.70.138
[0.70.137]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.136...v0.70.137
[0.70.136]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.135...v0.70.136
[0.70.135]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.134...v0.70.135
[0.70.134]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.133...v0.70.134
[0.70.133]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.132...v0.70.133
[0.70.132]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.131...v0.70.132
[0.70.131]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.130...v0.70.131
[0.70.130]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.129...v0.70.130
[0.70.129]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.128...v0.70.129
[0.70.128]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.127...v0.70.128
[0.70.127]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.126...v0.70.127
[0.70.126]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.125...v0.70.126
[0.70.125]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.124...v0.70.125
[0.70.124]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.123...v0.70.124
[0.70.123]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.122...v0.70.123
[0.70.122]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.121...v0.70.122
[0.70.121]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.120...v0.70.121
[0.70.120]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.119...v0.70.120
[0.70.119]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.118...v0.70.119
[0.70.118]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.117...v0.70.118
[0.70.117]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.116...v0.70.117
[0.70.116]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.115...v0.70.116
[0.70.115]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.114...v0.70.115
[0.70.114]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.113...v0.70.114
[0.70.113]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.112...v0.70.113
[0.70.112]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.111...v0.70.112
[0.70.111]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.110...v0.70.111
[0.70.110]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.109...v0.70.110
[0.70.109]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.108...v0.70.109
[0.70.108]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.107...v0.70.108
[0.70.107]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.106...v0.70.107
[0.70.106]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.105...v0.70.106
[0.70.105]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.104...v0.70.105
[0.70.104]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.103...v0.70.104
[0.70.103]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.102...v0.70.103
[0.70.102]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.101...v0.70.102
[0.70.101]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.100...v0.70.101
[0.70.100]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.99...v0.70.100
[0.70.99]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.98...v0.70.99
[0.70.98]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.97...v0.70.98
[0.70.97]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.96...v0.70.97
[0.70.96]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.95...v0.70.96
[0.70.95]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.94...v0.70.95
[0.70.94]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.93...v0.70.94
[0.70.93]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.92...v0.70.93
[0.70.92]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.91...v0.70.92
[0.70.91]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.90...v0.70.91
[0.70.90]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.89...v0.70.90
[0.70.89]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.88...v0.70.89
[0.70.88]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.87...v0.70.88
[0.70.87]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.86...v0.70.87
[0.70.86]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.85...v0.70.86
[0.70.85]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.84...v0.70.85
[0.70.84]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.83...v0.70.84
[0.70.83]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.82...v0.70.83
[0.70.82]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.81...v0.70.82
[0.70.81]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.80...v0.70.81
[0.70.80]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.79...v0.70.80
[0.70.79]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.78...v0.70.79
[0.70.78]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.77...v0.70.78
[0.70.77]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.76...v0.70.77
[0.70.76]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.75...v0.70.76
[0.70.75]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.74...v0.70.75
[0.70.74]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.73...v0.70.74
[0.70.73]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.72...v0.70.73
[0.70.72]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.71...v0.70.72
[0.70.71]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.70...v0.70.71
[0.70.70]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.69...v0.70.70
[0.70.69]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.68...v0.70.69
[0.70.68]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.67...v0.70.68
[0.70.67]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.66...v0.70.67
[0.70.66]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.65...v0.70.66
[0.70.65]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.64...v0.70.65
[0.70.64]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.63...v0.70.64
[0.70.63]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.62...v0.70.63
[0.70.62]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.61...v0.70.62
[0.70.61]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.60...v0.70.61
[0.70.60]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.59...v0.70.60
[0.70.59]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.58...v0.70.59
[0.70.58]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.57...v0.70.58
[0.70.57]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.56...v0.70.57
[0.70.56]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.55...v0.70.56
[0.70.55]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.54...v0.70.55
[0.70.54]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.53...v0.70.54
[0.70.53]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.52...v0.70.53
[0.70.52]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.51...v0.70.52
[0.70.51]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.50...v0.70.51
[0.70.50]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.49...v0.70.50
[0.70.49]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.48...v0.70.49
[0.70.48]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.47...v0.70.48
[0.70.47]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.46...v0.70.47
[0.70.46]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.45...v0.70.46
[0.70.45]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.44...v0.70.45
[0.70.44]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.43...v0.70.44
[0.70.43]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.42...v0.70.43
[0.70.42]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.41...v0.70.42
[0.70.41]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.40...v0.70.41
[0.70.40]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.39...v0.70.40
[0.70.39]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.38...v0.70.39
[0.70.38]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.37...v0.70.38
[0.70.37]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.36...v0.70.37
[0.70.36]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.35...v0.70.36
[0.70.35]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.34...v0.70.35
[0.70.34]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.33...v0.70.34
[0.70.33]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.32...v0.70.33
[0.70.32]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.31...v0.70.32
[0.70.31]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.30...v0.70.31
[0.70.30]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.29...v0.70.30
[0.70.29]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.28...v0.70.29
[0.70.28]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.27...v0.70.28
[0.70.27]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.26...v0.70.27
[0.70.26]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.25...v0.70.26
[0.70.25]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.24...v0.70.25
[0.70.24]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.23...v0.70.24
[0.70.23]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.22...v0.70.23
[0.70.22]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.21...v0.70.22
[0.70.21]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.20...v0.70.21
[0.70.20]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.19...v0.70.20
[0.70.19]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.18...v0.70.19
[0.70.18]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.17...v0.70.18
[0.70.17]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.16...v0.70.17
[0.70.16]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.15...v0.70.16
[0.70.15]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.14...v0.70.15
[0.70.14]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.13...v0.70.14
[0.70.13]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.12...v0.70.13
[0.70.12]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.11...v0.70.12
[0.70.11]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.10...v0.70.11
[0.70.10]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.9...v0.70.10
[0.70.9]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.8...v0.70.9
[0.70.8]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.7...v0.70.8
[0.70.7]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.6...v0.70.7
[0.70.6]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.5...v0.70.6
[0.70.5]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.4...v0.70.5
[0.70.4]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.3...v0.70.4
[0.70.3]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.2...v0.70.3
[0.70.2]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.1...v0.70.2
[0.70.1]: https://github.com/kitepon/aiterm-mcp/compare/v0.70.0...v0.70.1
[0.70.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.69.0...v0.70.0
[0.69.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.68.1...v0.69.0
[0.68.1]: https://github.com/kitepon/aiterm-mcp/compare/v0.68.0...v0.68.1
[0.68.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.67.0...v0.68.0
[0.67.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.66.0...v0.67.0
[0.66.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.65.1...v0.66.0
[0.65.1]: https://github.com/kitepon/aiterm-mcp/compare/v0.65.0...v0.65.1
[0.65.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.64.2...v0.65.0
[0.64.2]: https://github.com/kitepon/aiterm-mcp/compare/v0.64.1...v0.64.2
[0.64.1]: https://github.com/kitepon/aiterm-mcp/compare/v0.64.0...v0.64.1
[0.64.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.63.18...v0.64.0
[0.63.18]: https://github.com/kitepon/aiterm-mcp/compare/v0.63.17...v0.63.18
[0.63.17]: https://github.com/kitepon/aiterm-mcp/compare/v0.63.16...v0.63.17
[0.63.16]: https://github.com/kitepon/aiterm-mcp/compare/v0.63.15...v0.63.16
[0.63.15]: https://github.com/kitepon/aiterm-mcp/compare/v0.63.14...v0.63.15
[0.63.14]: https://github.com/kitepon/aiterm-mcp/compare/v0.63.13...v0.63.14
[0.63.13]: https://github.com/kitepon/aiterm-mcp/compare/v0.63.12...v0.63.13
[0.63.12]: https://github.com/kitepon/aiterm-mcp/compare/v0.63.11...v0.63.12
[0.63.11]: https://github.com/kitepon/aiterm-mcp/compare/v0.63.10...v0.63.11
[0.63.10]: https://github.com/kitepon/aiterm-mcp/compare/v0.63.9...v0.63.10
[0.63.9]: https://github.com/kitepon/aiterm-mcp/compare/v0.63.8...v0.63.9
[0.63.8]: https://github.com/kitepon/aiterm-mcp/compare/v0.63.7...v0.63.8
[0.63.7]: https://github.com/kitepon/aiterm-mcp/compare/v0.63.6...v0.63.7
[0.63.6]: https://github.com/kitepon/aiterm-mcp/compare/v0.63.5...v0.63.6
[0.63.5]: https://github.com/kitepon/aiterm-mcp/compare/v0.63.3...v0.63.5
[0.63.3]: https://github.com/kitepon/aiterm-mcp/compare/v0.63.2...v0.63.3
[0.63.2]: https://github.com/kitepon/aiterm-mcp/compare/v0.63.1...v0.63.2
[0.63.1]: https://github.com/kitepon/aiterm-mcp/compare/v0.63.0...v0.63.1
[0.63.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.62.6...v0.63.0
[0.62.6]: https://github.com/kitepon/aiterm-mcp/compare/v0.62.5...v0.62.6
[0.62.5]: https://github.com/kitepon/aiterm-mcp/compare/v0.62.4...v0.62.5
[0.62.4]: https://github.com/kitepon/aiterm-mcp/compare/v0.62.3...v0.62.4
[0.62.3]: https://github.com/kitepon/aiterm-mcp/compare/v0.62.2...v0.62.3
[0.62.2]: https://github.com/kitepon/aiterm-mcp/compare/v0.62.1...v0.62.2
[0.62.1]: https://github.com/kitepon/aiterm-mcp/compare/v0.62.0...v0.62.1
[0.62.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.61.24...v0.62.0
[0.61.24]: https://github.com/kitepon/aiterm-mcp/compare/v0.61.23...v0.61.24
[0.61.23]: https://github.com/kitepon/aiterm-mcp/compare/v0.61.22...v0.61.23
[0.61.22]: https://github.com/kitepon/aiterm-mcp/compare/v0.61.21...v0.61.22
[0.61.21]: https://github.com/kitepon/aiterm-mcp/compare/v0.61.20...v0.61.21
[0.61.20]: https://github.com/kitepon/aiterm-mcp/compare/v0.61.19...v0.61.20
[0.61.19]: https://github.com/kitepon/aiterm-mcp/compare/v0.61.18...v0.61.19
[0.61.18]: https://github.com/kitepon/aiterm-mcp/compare/v0.61.17...v0.61.18
[0.61.17]: https://github.com/kitepon/aiterm-mcp/compare/v0.61.16...v0.61.17
[0.61.16]: https://github.com/kitepon/aiterm-mcp/compare/v0.61.15...v0.61.16
[0.61.15]: https://github.com/kitepon/aiterm-mcp/compare/v0.61.14...v0.61.15
[0.61.14]: https://github.com/kitepon/aiterm-mcp/compare/v0.61.13...v0.61.14
[0.61.13]: https://github.com/kitepon/aiterm-mcp/compare/v0.61.12...v0.61.13
[0.61.12]: https://github.com/kitepon/aiterm-mcp/compare/v0.61.11...v0.61.12
[0.61.11]: https://github.com/kitepon/aiterm-mcp/compare/v0.61.10...v0.61.11
[0.61.10]: https://github.com/kitepon/aiterm-mcp/compare/v0.61.9...v0.61.10
[0.61.9]: https://github.com/kitepon/aiterm-mcp/compare/v0.61.8...v0.61.9
[0.61.8]: https://github.com/kitepon/aiterm-mcp/compare/v0.61.7...v0.61.8
[0.61.7]: https://github.com/kitepon/aiterm-mcp/compare/v0.61.6...v0.61.7
[0.61.6]: https://github.com/kitepon/aiterm-mcp/compare/v0.61.5...v0.61.6
[0.61.5]: https://github.com/kitepon/aiterm-mcp/compare/v0.61.4...v0.61.5
[0.61.4]: https://github.com/kitepon/aiterm-mcp/compare/v0.61.3...v0.61.4
[0.61.3]: https://github.com/kitepon/aiterm-mcp/compare/v0.61.2...v0.61.3
[0.61.2]: https://github.com/kitepon/aiterm-mcp/compare/v0.61.1...v0.61.2
[0.61.1]: https://github.com/kitepon/aiterm-mcp/compare/v0.61.0...v0.61.1
[0.61.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.60.1...v0.61.0
[0.60.1]: https://github.com/kitepon/aiterm-mcp/compare/v0.60.0...v0.60.1
[0.60.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.59.1...v0.60.0
[0.59.1]: https://github.com/kitepon/aiterm-mcp/compare/v0.59.0...v0.59.1
[0.59.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.58.4...v0.59.0
[0.58.4]: https://github.com/kitepon/aiterm-mcp/compare/v0.58.3...v0.58.4
[0.58.3]: https://github.com/kitepon/aiterm-mcp/compare/v0.58.2...v0.58.3
[0.58.2]: https://github.com/kitepon/aiterm-mcp/compare/v0.58.1...v0.58.2
[0.58.1]: https://github.com/kitepon/aiterm-mcp/compare/v0.58.0...v0.58.1
[0.58.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.57.4...v0.58.0
[0.57.4]: https://github.com/kitepon/aiterm-mcp/compare/v0.57.3...v0.57.4
[0.57.3]: https://github.com/kitepon/aiterm-mcp/compare/v0.57.2...v0.57.3
[0.57.2]: https://github.com/kitepon/aiterm-mcp/compare/v0.57.1...v0.57.2
[0.57.1]: https://github.com/kitepon/aiterm-mcp/compare/v0.57.0...v0.57.1
[0.57.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.56.1...v0.57.0
[0.56.1]: https://github.com/kitepon/aiterm-mcp/compare/v0.56.0...v0.56.1
[0.56.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.55.4...v0.56.0
[0.55.4]: https://github.com/kitepon/aiterm-mcp/compare/v0.55.3...v0.55.4
[0.55.3]: https://github.com/kitepon/aiterm-mcp/compare/v0.55.2...v0.55.3
[0.55.2]: https://github.com/kitepon/aiterm-mcp/compare/v0.55.1...v0.55.2
[0.55.1]: https://github.com/kitepon/aiterm-mcp/compare/v0.55.0...v0.55.1
[0.55.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.54.0...v0.55.0
[0.54.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.53.2...v0.54.0
[0.53.2]: https://github.com/kitepon/aiterm-mcp/compare/v0.53.1...v0.53.2
[0.53.1]: https://github.com/kitepon/aiterm-mcp/compare/v0.53.0...v0.53.1
[0.53.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.52.3...v0.53.0
[0.52.3]: https://github.com/kitepon/aiterm-mcp/compare/v0.52.2...v0.52.3
[0.52.2]: https://github.com/kitepon/aiterm-mcp/compare/v0.52.1...v0.52.2
[0.52.1]: https://github.com/kitepon/aiterm-mcp/compare/v0.52.0...v0.52.1
[0.52.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.51.3...v0.52.0
[0.51.3]: https://github.com/kitepon/aiterm-mcp/compare/v0.51.2...v0.51.3
[0.51.2]: https://github.com/kitepon/aiterm-mcp/compare/v0.51.1...v0.51.2
[0.51.1]: https://github.com/kitepon/aiterm-mcp/compare/v0.51.0...v0.51.1
[0.51.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.50.0...v0.51.0
[0.50.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.49.0...v0.50.0
[0.49.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.48.0...v0.49.0
[0.48.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.47.1...v0.48.0
[0.47.1]: https://github.com/kitepon/aiterm-mcp/compare/v0.47.0...v0.47.1
[0.47.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.46.1...v0.47.0
[0.46.1]: https://github.com/kitepon/aiterm-mcp/compare/v0.46.0...v0.46.1
[0.46.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.45.2...v0.46.0
[0.45.2]: https://github.com/kitepon/aiterm-mcp/compare/v0.45.1...v0.45.2
[0.45.1]: https://github.com/kitepon/aiterm-mcp/compare/v0.45.0...v0.45.1
[0.45.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.44.1...v0.45.0
[0.44.1]: https://github.com/kitepon/aiterm-mcp/compare/v0.44.0...v0.44.1
[0.44.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.43.7...v0.44.0
[0.43.7]: https://github.com/kitepon/aiterm-mcp/compare/v0.43.6...v0.43.7
[0.43.6]: https://github.com/kitepon/aiterm-mcp/compare/v0.43.5...v0.43.6
[0.43.5]: https://github.com/kitepon/aiterm-mcp/compare/v0.43.4...v0.43.5
[0.43.4]: https://github.com/kitepon/aiterm-mcp/compare/v0.43.3...v0.43.4
[0.43.3]: https://github.com/kitepon/aiterm-mcp/compare/v0.43.2...v0.43.3
[0.43.2]: https://github.com/kitepon/aiterm-mcp/compare/v0.43.1...v0.43.2
[0.43.1]: https://github.com/kitepon/aiterm-mcp/compare/v0.43.0...v0.43.1
[0.43.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.42.2...v0.43.0
[0.42.2]: https://github.com/kitepon/aiterm-mcp/compare/v0.42.1...v0.42.2
[0.42.1]: https://github.com/kitepon/aiterm-mcp/compare/v0.42.0...v0.42.1
[0.42.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.41.3...v0.42.0
[0.41.3]: https://github.com/kitepon/aiterm-mcp/compare/v0.41.2...v0.41.3
[0.41.2]: https://github.com/kitepon/aiterm-mcp/compare/v0.41.1...v0.41.2
[0.41.1]: https://github.com/kitepon/aiterm-mcp/compare/v0.41.0...v0.41.1
[0.41.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.40.3...v0.41.0
[0.40.3]: https://github.com/kitepon/aiterm-mcp/compare/v0.40.2...v0.40.3
[0.40.2]: https://github.com/kitepon/aiterm-mcp/compare/v0.40.1...v0.40.2
[0.40.1]: https://github.com/kitepon/aiterm-mcp/compare/v0.40.0...v0.40.1
[0.40.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.39.1...v0.40.0
[0.39.1]: https://github.com/kitepon/aiterm-mcp/compare/v0.39.0...v0.39.1
[0.39.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.38.2...v0.39.0
[0.38.2]: https://github.com/kitepon/aiterm-mcp/compare/v0.38.1...v0.38.2
[0.38.1]: https://github.com/kitepon/aiterm-mcp/compare/v0.38.0...v0.38.1
[0.38.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.37.10...v0.38.0
[0.37.10]: https://github.com/kitepon/aiterm-mcp/compare/v0.37.9...v0.37.10
[0.37.9]: https://github.com/kitepon/aiterm-mcp/compare/v0.37.8...v0.37.9
[0.37.8]: https://github.com/kitepon/aiterm-mcp/compare/v0.37.7...v0.37.8
[0.37.7]: https://github.com/kitepon/aiterm-mcp/compare/v0.37.6...v0.37.7
[0.37.6]: https://github.com/kitepon/aiterm-mcp/compare/v0.37.5...v0.37.6
[0.37.5]: https://github.com/kitepon/aiterm-mcp/compare/v0.37.4...v0.37.5
[0.37.4]: https://github.com/kitepon/aiterm-mcp/compare/v0.37.3...v0.37.4
[0.37.3]: https://github.com/kitepon/aiterm-mcp/compare/v0.37.2...v0.37.3
[0.37.2]: https://github.com/kitepon/aiterm-mcp/compare/v0.37.1...v0.37.2
[0.37.1]: https://github.com/kitepon/aiterm-mcp/compare/v0.37.0...v0.37.1
[0.37.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.36.0...v0.37.0
[0.36.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.35.1...v0.36.0
[0.35.1]: https://github.com/kitepon/aiterm-mcp/compare/v0.35.0...v0.35.1
[0.35.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.34.0...v0.35.0
[0.34.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.33.1...v0.34.0
[0.33.1]: https://github.com/kitepon/aiterm-mcp/compare/v0.33.0...v0.33.1
[0.33.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.32.0...v0.33.0
[0.32.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.31.2...v0.32.0
[0.31.2]: https://github.com/kitepon/aiterm-mcp/compare/v0.31.1...v0.31.2
[0.31.1]: https://github.com/kitepon/aiterm-mcp/compare/v0.31.0...v0.31.1
[0.31.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.30.0...v0.31.0
[0.30.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.29.31...v0.30.0
[0.29.31]: https://github.com/kitepon/aiterm-mcp/compare/v0.29.30...v0.29.31
[0.29.30]: https://github.com/kitepon/aiterm-mcp/compare/v0.29.29...v0.29.30
[0.29.29]: https://github.com/kitepon/aiterm-mcp/compare/v0.29.28...v0.29.29
[0.29.28]: https://github.com/kitepon/aiterm-mcp/compare/v0.29.27...v0.29.28
[0.29.27]: https://github.com/kitepon/aiterm-mcp/compare/v0.29.26...v0.29.27
[0.29.26]: https://github.com/kitepon/aiterm-mcp/compare/v0.29.25...v0.29.26
[0.29.25]: https://github.com/kitepon/aiterm-mcp/compare/v0.29.24...v0.29.25
[0.29.24]: https://github.com/kitepon/aiterm-mcp/compare/v0.29.23...v0.29.24
[0.29.23]: https://github.com/kitepon/aiterm-mcp/compare/v0.29.22...v0.29.23
[0.29.22]: https://github.com/kitepon/aiterm-mcp/compare/v0.29.21...v0.29.22
[0.29.21]: https://github.com/kitepon/aiterm-mcp/compare/v0.29.20...v0.29.21
[0.29.20]: https://github.com/kitepon/aiterm-mcp/compare/v0.29.19...v0.29.20
[0.29.19]: https://github.com/kitepon/aiterm-mcp/compare/v0.29.18...v0.29.19
[0.29.18]: https://github.com/kitepon/aiterm-mcp/compare/v0.29.17...v0.29.18
[0.29.17]: https://github.com/kitepon/aiterm-mcp/compare/v0.29.16...v0.29.17
[0.29.16]: https://github.com/kitepon/aiterm-mcp/compare/v0.29.15...v0.29.16
[0.29.15]: https://github.com/kitepon/aiterm-mcp/compare/v0.29.14...v0.29.15
[0.29.14]: https://github.com/kitepon/aiterm-mcp/compare/v0.29.13...v0.29.14
[0.29.13]: https://github.com/kitepon/aiterm-mcp/compare/v0.29.12...v0.29.13
[0.29.12]: https://github.com/kitepon/aiterm-mcp/compare/v0.29.11...v0.29.12
[0.29.11]: https://github.com/kitepon/aiterm-mcp/compare/v0.29.10...v0.29.11
[0.29.10]: https://github.com/kitepon/aiterm-mcp/compare/v0.29.9...v0.29.10
[0.29.9]: https://github.com/kitepon/aiterm-mcp/compare/v0.29.8...v0.29.9
[0.29.8]: https://github.com/kitepon/aiterm-mcp/compare/v0.29.7...v0.29.8
[0.29.7]: https://github.com/kitepon/aiterm-mcp/compare/v0.29.6...v0.29.7
[0.29.6]: https://github.com/kitepon/aiterm-mcp/compare/v0.29.5...v0.29.6
[0.29.5]: https://github.com/kitepon/aiterm-mcp/compare/v0.29.4...v0.29.5
[0.29.4]: https://github.com/kitepon/aiterm-mcp/compare/v0.29.3...v0.29.4
[0.29.3]: https://github.com/kitepon/aiterm-mcp/compare/v0.29.2...v0.29.3
[0.29.2]: https://github.com/kitepon/aiterm-mcp/compare/v0.29.1...v0.29.2
[0.29.1]: https://github.com/kitepon/aiterm-mcp/compare/v0.29.0...v0.29.1
[0.29.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.28.4...v0.29.0
[0.28.4]: https://github.com/kitepon/aiterm-mcp/compare/v0.28.3...v0.28.4
[0.28.3]: https://github.com/kitepon/aiterm-mcp/compare/v0.28.2...v0.28.3
[0.28.2]: https://github.com/kitepon/aiterm-mcp/compare/v0.28.1...v0.28.2
[0.28.1]: https://github.com/kitepon/aiterm-mcp/compare/v0.28.0...v0.28.1
[0.28.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.27.9...v0.28.0
[0.27.9]: https://github.com/kitepon/aiterm-mcp/compare/v0.27.8...v0.27.9
[0.27.8]: https://github.com/kitepon/aiterm-mcp/compare/v0.27.7...v0.27.8
[0.27.7]: https://github.com/kitepon/aiterm-mcp/compare/v0.27.3...v0.27.7
[0.27.3]: https://github.com/kitepon/aiterm-mcp/compare/v0.27.2...v0.27.3
[0.27.2]: https://github.com/kitepon/aiterm-mcp/compare/v0.27.1...v0.27.2
[0.27.1]: https://github.com/kitepon/aiterm-mcp/compare/v0.27.0...v0.27.1
[0.27.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.26.0...v0.27.0
[0.26.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.25.3...v0.26.0
[0.25.3]: https://github.com/kitepon/aiterm-mcp/compare/v0.25.2...v0.25.3
[0.25.2]: https://github.com/kitepon/aiterm-mcp/compare/v0.25.1...v0.25.2
[0.25.1]: https://github.com/kitepon/aiterm-mcp/compare/v0.25.0...v0.25.1
[0.25.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.24.3...v0.25.0
[0.24.3]: https://github.com/kitepon/aiterm-mcp/compare/v0.24.2...v0.24.3
[0.24.2]: https://github.com/kitepon/aiterm-mcp/compare/v0.24.1...v0.24.2
[0.24.1]: https://github.com/kitepon/aiterm-mcp/compare/v0.24.0...v0.24.1
[0.24.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.23.0...v0.24.0
[0.23.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.22.0...v0.23.0
[0.22.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.21.4...v0.22.0
[0.21.4]: https://github.com/kitepon/aiterm-mcp/compare/v0.21.3...v0.21.4
[0.21.3]: https://github.com/kitepon/aiterm-mcp/compare/v0.21.2...v0.21.3
[0.21.2]: https://github.com/kitepon/aiterm-mcp/compare/v0.21.1...v0.21.2
[0.21.1]: https://github.com/kitepon/aiterm-mcp/compare/b8c4dbc...v0.21.1
[0.21.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.20.3...b8c4dbc
[0.20.3]: https://github.com/kitepon/aiterm-mcp/compare/v0.20.2...v0.20.3
[0.20.2]: https://github.com/kitepon/aiterm-mcp/compare/v0.20.1...v0.20.2
[0.20.1]: https://github.com/kitepon/aiterm-mcp/compare/v0.20.0...v0.20.1
[0.20.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.19.3...v0.20.0
[0.19.3]: https://github.com/kitepon/aiterm-mcp/compare/v0.19.2...v0.19.3
[0.19.2]: https://github.com/kitepon/aiterm-mcp/compare/v0.19.1...v0.19.2
[0.19.1]: https://github.com/kitepon/aiterm-mcp/compare/v0.19.0...v0.19.1
[0.19.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.18.2...v0.19.0
[0.18.2]: https://github.com/kitepon/aiterm-mcp/compare/v0.18.1...v0.18.2
[0.18.1]: https://github.com/kitepon/aiterm-mcp/compare/v0.18.0...v0.18.1
[0.18.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.17.0...v0.18.0
[0.17.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.16.0...v0.17.0
[0.16.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.15.1...v0.16.0
[0.15.1]: https://github.com/kitepon/aiterm-mcp/compare/v0.15.0...v0.15.1
[0.15.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.12.3...v0.15.0
[0.12.3]: https://github.com/kitepon/aiterm-mcp/compare/v0.12.2...v0.12.3
[0.12.2]: https://github.com/kitepon/aiterm-mcp/compare/v0.12.1...v0.12.2
[0.12.1]: https://github.com/kitepon/aiterm-mcp/compare/v0.12.0...v0.12.1
[0.12.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.11.0...v0.12.0
[0.11.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.10.0...v0.11.0
[0.10.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.9.1...v0.10.0
[0.9.1]: https://github.com/kitepon/aiterm-mcp/compare/v0.9.0...v0.9.1
[0.9.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.8.0...v0.9.0
[0.8.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.7.1...v0.8.0
[0.7.1]: https://github.com/kitepon/aiterm-mcp/compare/v0.7.0...v0.7.1
[0.7.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.4.1...v0.5.0
[0.4.1]: https://github.com/kitepon/aiterm-mcp/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.3.1...v0.4.0
[0.3.1]: https://github.com/kitepon/aiterm-mcp/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/kitepon/aiterm-mcp/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/kitepon/aiterm-mcp/releases/tag/v0.1.0


Claude authentication URL receipts recognize the official claude.com/cai/oauth/authorize PKCE authorization request and its nonsecret code=true display flag. Callback authorization codes and tokens remain excluded; the common URL credential filter is unchanged. This auth-only patch contains no native goal feature.

Native Claude goal input also verifies the official per-PID current-session registration, including native session ID, process birth ticks and PID namespace before each input boundary. A switched conversation is refused before goal input; ownership loss after input remains unknown. No conversation is switched back automatically. This registration birth format is currently verified on Linux; unverified OS/registry data remains unavailable.
