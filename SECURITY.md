# Security Policy

## Supported versions

aiterm-mcp is published from a single `0.x` line on npm. Security fixes land on the **latest released `0.x` version** only; there are no maintained back-port branches for older releases.

| Version | Supported |
| --- | --- |
| Latest published `0.x` | Yes — fixes released here |
| Any older `0.x` | No — upgrade to the latest |

If you are on an older version, update first with `npm install -g aiterm-mcp@latest`, re-run `aiterm-setup --json`, and restart your MCP client. For a manual npx configuration, check with `npx -y aiterm-mcp@latest`.

## Reporting a vulnerability

Please report security issues **privately**, not as a public GitHub issue or pull request.

Use either private channel:

- **GitHub private vulnerability reporting** (preferred): open <https://github.com/kitepon/aiterm-mcp>, then **Security** → **Report a vulnerability**. This opens a private advisory thread visible only to you and the maintainer.
- **Email**: <contact@kitepon.dev>.

A useful report includes:

- the affected version (the npm version of `aiterm-mcp` you ran),
- your OS and how aiterm is launched (Linux/WSL2, macOS, or native Windows),
- the multiplexer version (`tmux -V` on POSIX or `psmux -V` on native Windows),
- a minimal sequence of tool calls (`pty_open` / `pty_send` / `pty_read` …) that reproduces it,
- the impact you observed.

### Response expectations

aiterm-mcp is a **solo, best-effort open-source project**. There is no SLA. The maintainer aims to acknowledge a valid report and assess it as time allows, then fix and release on the latest `0.x` line. Please allow a reasonable window for a fix before any public disclosure, and coordinate timing through the same private channel. Credit in the advisory/release notes is offered on request.

## Security model & limitations

Read this before deploying aiterm-mcp anywhere the consequences matter. The design goal is an honest, observable terminal — **not** a sandbox. The measures below are input hygiene, not a security boundary.

### The server holds a real local PTY — treat it accordingly

aiterm-mcp grabs **one real local terminal** (a tmux pane running your shell) and lets the connected MCP client drive it with `pty_send`. **Anything you could type into that shell, the AI can run** — with your user, your environment, your filesystem, your network, your SSH keys and agent. Sending `ssh host` or `docker exec -it … bash` simply nests into that one PTY, so the AI's reach extends to wherever that shell can go.

Consequences for operators:

- Run aiterm-mcp under a user account whose privileges you are willing to expose to the connected client. Do not run it as root, and prefer a least-privilege account for sensitive environments.
- Only connect MCP clients / models you trust to drive a shell on that account.
- Sessions are backed by tmux on POSIX and psmux on native Windows, and **persist across MCP-server and client restarts** while that multiplexer server remains running. A session opened earlier is still live and drivable later. Use `pty_list` to see them and `pty_close` (or the platform-specific kill-server command) to remove them.
- Sessions live on a **shared tmux socket or psmux namespace**, so a human can `attach` to the same pane (the `pty_open` return value prints the exact command). This is intended co-driving, but it also means anyone with access to that socket/namespace and host user can observe and drive the session.

### Portable fork context becomes launcher input

When `throughline_source_session` is supplied, aiterm asks the locally installed
Throughline CLI for that session's read-only handoff context and prepends it to
the new mission before launching the selected harness CLI. Aiterm does not copy
or reassign the source database rows and does not add network transport, but the
returned memory becomes input to the launched agent and is therefore subject to
that product's normal processing and retention behavior. Omit the field when
that transfer is not intended.

### Selected launcher environment values are not secret transport

`pty_open`, canonical `agent_launch`, and its four compatibility aliases accept `env_vars` as an allowlist of environment-variable
names. At launch, aiterm reads present values from its current MCP process and
shell-quotes them into the one harness launch command. This deliberately bypasses
the potentially stale environment of a tmux server that was started earlier.

The values are not supplied in MCP tool arguments, but they do pass through the
PTY command and aiterm's per-session `.lastcmd` file, and the launched harness can
read them normally. Any process with access to the same OS account may also be
able to inspect that state. Use `env_vars` only for values such as seat identity
or workflow routing that the selected harness and host user are allowed to see.
Do not use it as a credential or secret-delivery mechanism. Missing names are
omitted, invalid shell variable names fail before session creation, and aiterm
does not copy the whole environment or mutate/restart the tmux server.

`pty_list({ env_keys: [...] })` explicitly returns the requested session environment values to the caller. A resumed seat's values are answered from its `0600` saved record; resume never puts them on a multiplexer argument.
Only request non-secret ownership or routing keys; omitted keys are never included, including extra values emitted by psmux.
This opt-in query is separate from `diagnostics`, which continues to return no environment values.
`pty_observe` returns process identifiers, an argv digest, and activity measurements without raw argv or pane text.
`agent_approval` exposes the current Codex approval subject for a caller's decision, but only one-time approval or denial.
Project startup consent requires `trust_project: true`; it does not grant permanent runtime command or MCP approval. Managed seats run unattended, so some harnesses accept part of that consent without it:

| Harness | Accepted without `trust_project` | Needs `trust_project: true` |
|---|---|---|
| Claude Code (`claude-machine` passes the same permission flag and has no screens) | Workspace trust screen, Bypass Permissions confirmation, first-run text style; the seat runs with `--dangerously-skip-permissions` and loads user, project and local settings | Project MCP server consent |
| Codex | Deferring an update prompt (`codex-machine` runs no untrusted hook and lists them in the launch receipt) | Directory/folder trust and project hook review |
| Grok Build | Folder trust for the seat's cwd (`--trust`; `grok-machine` passes no trust flag) | The trust dialog, if Grok still shows one |
| Cursor | Workspace trust, MCP servers and tool calls (`--trust --approve-mcps --force`; the `cursor-machine` harness passes `--approve-mcps --trust`) | Nothing further |
| Antigravity | Tool permissions (`--dangerously-skip-permissions`); when Aiterm writes caller files for the seat, its cwd and seat folder are listed in `trustedWorkspaces`. `antigravity-machine` skips tool permissions only with `auto_approve: true` on a writable seat | The project trust dialog for the exact cwd |

Open an untrusted project only in an isolated environment.

### Local state in shared temporary folders

On macOS and Linux, the terminal socket and the per-session `.log` / `.offset` / `.lastcmd` files are readable and writable by their owner only (`0700` folder, `0600` files). A folder in `/tmp` that is a symlink or belongs to another user is left untouched, and a private folder is used instead. The same owner check applies before an older state folder or the uploaded-image folder in the temporary directory is used or imported. If neither your home folder nor `XDG_RUNTIME_DIR` is usable, point `TMPDIR` or `AITERM_STATE_BASE` at a folder only you can write. The native Windows temporary folder is per user and is not checked this way.

### SSH key passphrase

A `remote` passphrase unlocks a local key and nothing else: the connection offers no password or keyboard-interactive authentication, and the askpass helper answers only a key-passphrase prompt.

### Read-only fork seats

The project write-ban of a `fork_from` seat (ADR 0140) on Linux needs kernel 6.2 (Landlock ABI 3) to refuse truncation. On an older kernel the other write routes are refused, but an existing file in the protected folder can still be truncated.

### No command filtering

`pty_send` does not interpret, classify or block commands or prompts: it delivers the text you give it to the terminal (see [ADR 0048](https://github.com/kitepon/aiterm-mcp/blob/main/docs/adr/0048-terminal-transport-not-command-policy.md)). Command authorization belongs to the shell, the remote endpoint or the launched harness. Use OS-level isolation (a dedicated user, container, VM, restricted credentials, backups) for anything you care about.

### Input sanitization on `pty_send` (control / paste markers)

By default `pty_send` strips bracketed-paste terminators (`ESC[200~` / `ESC[201~`), ANSI/CSI/OSC escape sequences, and other control characters from the text before it reaches the pane (tab and newline are preserved). This reduces the chance that pasted/streamed content smuggles in terminal escape sequences or breaks out of a bracketed-paste region into unintended execution.

This sanitization is **opt-out**: `raw: true` sends the bytes verbatim. It exists deliberately for legitimate use; understand that using it removes this protection.

### Output neutralization on `pty_read`

`pty_read` strips/normalizes control characters and ANSI escapes from the text it returns (carriage-return progress overwrites are collapsed to their final state, escape sequences removed). This keeps captured terminal output from injecting control sequences into the consuming client's display, in addition to reducing tokens. `pty_read({ raw: true })` returns the unprocessed text and therefore does **not** neutralize it.

### Session-name validation (path-traversal / injection)

Session names are validated against `^[A-Za-z0-9_-]{1,64}$` at **every entry point** (`pty_open`, `pty_send`, `pty_read`, `pty_key`, `pty_close`). Names flow into filesystem paths (the per-session `.log` / `.offset` / `.lastcmd` files) and into the `pipe-pane` shell string, so the restriction blocks path traversal (`../`) and shell-injection metacharacters (quotes, `$`, `;`, …). The log path written into `pipe-pane`'s `/bin/sh -c` argument is additionally single-quoted with `'\''` escaping, defending the tmux-internal path even against quote-bearing temp directories.

### Multiplexer configuration

The multiplexer is started with an empty config (`-f /dev/null` on POSIX, `-f NUL` on native Windows), so it does **not** read the user's tmux/psmux config. This is for reproducibility across machines, but it also means local multiplexer hardening does **not** apply to aiterm's sessions. All aiterm sessions share one socket or namespace; the platform's `kill-server` command terminates all of them at once.

### Native Windows note

Native Windows uses psmux 3.3.8 or newer and Git for Windows directly; it does not bridge through WSL. The shell, session, psmux namespace, agent credentials, and human `attach` therefore belong to the Windows user and Windows filesystem. WSL2 remains a separate supported POSIX environment with its own tmux server and state; do not treat the two as one credential or session boundary.

### Out of scope

aiterm-mcp does not attempt to sandbox, audit, or rate-limit what the connected client does with the terminal, and it does not authenticate clients — it speaks stdio to whatever MCP client launched it. Isolation and access control are the operator's responsibility (OS user, container/VM, credential scoping). Reports that amount to "the AI ran a command I gave it the ability to run" describe intended behavior, not a vulnerability. Genuine issues — e.g. a way to bypass session-name validation, escape the `pipe-pane` quoting, inject escape sequences past the `pty_send`/`pty_read` sanitizers, or otherwise make aiterm do something its documented model says it should not — are in scope; please report them as above.
