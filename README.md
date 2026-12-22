> **From any MCP client, launch Claude Code, Codex CLI, Grok CLI, Cursor Agent CLI, or Antigravity CLI through one harness API inside a persistent interactive TUI.**

<p align="center">
  <img src="https://raw.githubusercontent.com/kitepon/aiterm-mcp/main/.github/og.png" alt="Aiterm — a shared forest observatory where different intelligences work in one persistent execution space" width="100%">
  <br>
  <sub><em>This image represents different intelligences sharing one persistent workspace and advancing the same work from their own perspectives.</em></sub>
</p>

# Aiterm

[![CI](https://github.com/kitepon/aiterm-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/kitepon/aiterm-mcp/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/aiterm-mcp.svg)](https://www.npmjs.com/package/aiterm-mcp)
[![weekly downloads](https://img.shields.io/npm/dw/aiterm-mcp.svg)](https://www.npmjs.com/package/aiterm-mcp)
[![node](https://img.shields.io/node/v/aiterm-mcp)](https://nodejs.org)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

> *(日本語: [README.ja.md](README.ja.md))*

> **Let your AI orchestrate other AIs.** One `agent_launch` call selects the execution harness separately from its model and hands you a persistent session to drive. Cursor can run GPT, Claude, or Grok while Cursor still owns the session, hooks, and transcript.
>
> **What it is:** one persistent MCP terminal your AI drives — and can launch other coding agents into. `ssh`, `docker exec`, a REPL, or another agent's TUI all nest inside that one terminal as just text you send in. The mechanism is deliberately plain — your MCP client drives the other agent's terminal turn by turn: no hidden protocol, no separate aiterm-owned shared-memory layer, no autonomous negotiation. Launched agents still read the normal project and harness memory/configuration that a direct CLI launch would use.
>
> **No human at a terminal required.** aiterm is driven programmatically over MCP, so an AI can launch and drive another agent with no one sitting in the terminal — from an orchestration loop, a CI step, or a cron job.
>
> *MCP = Model Context Protocol — the open standard that lets tools like Claude Code plug capabilities into an AI.*

Built and maintained by [Quo at kitepon.dev](https://kitepon.dev/en).

## Install in your MCP client

Standard entry point, which registers Aiterm in the user settings of the Claude Code, Codex, Grok, Cursor and Antigravity installations it detects:

```bash
npm install -g aiterm-mcp@latest
aiterm-setup --json
```

`aiterm-setup` prepares the terminal dependencies, verifies terminal execution through MCP, and registers the servers and reads the registration back, all in one run.
On Windows it installs PowerShell 7, Git for Windows and psmux with winget; on macOS it installs tmux with Homebrew; on Ubuntu/Debian it installs tmux with sudo and apt. The official package manager and the required privileges must already be available.
Other Linux distributions can use an existing tmux, but the automatic installation stops with `unsupported`.
It keeps the other servers already in the configuration and leaves a `.aiterm-backup` of each JSON configuration before changing it.
The overall `status` is `ready`, `unsupported`, `failed` or `restart_required`. An AI that is not detected is reported as `not_detected`, and a run in which no AI is detected is never reported as a success.
The registration points to the absolute paths of the global package's Node and MCP entry point; an npm temporary cache or a source checkout is never registered.
The global package means the one under npm's current global root or under the running Node's default global root. Even when npm's prefix points to a per-user location, an Aiterm installed to a shared location can still be registered.
For Codex and Grok, a registration that is already identical is not recreated through the official CLI, and entries the user added (such as wait times) are kept.
For a Homebrew Node, the `opt` path that stays valid after an update is used in the MCP registration and in the Codex hook. A registration from an older version that stopped starting after a Node update can be repaired by running `aiterm-setup --json` of the updated version.
After an update, run the same entry point again and restart the MCP client. `npm install` by itself does not change user settings.
The public JSON has `schema: "aiterm.setup-result.v1"`, the overall `status`, the terminal `backend`,
the per-AI `integrations`, and `codex_steer` for the optional feature. A failure carries a `reason_code`. The exit code is 0 for `ready`, 3 for `restart_required`, and 2 otherwise.

When MCP registration is managed by the user or by another product, `aiterm-setup --hooks-only` registers only the parent-delivery hooks of Claude Code and Cursor.
It does not touch dependency preparation, the terminal run check, MCP registration or Codex Steer. If the hooks are already registered, the configuration is not rewritten.
The result has `schema: "aiterm.parent-hooks-result.v1"`, the overall `status` (`ready`, `unsupported` or `failed`), and a per-AI `hooks` entry (`configured`, `unchanged`, `not_detected` or `failed`). The exit code is 0 for `ready` and 2 otherwise.


### Enable Steer for Codex (macOS, Windows, Linux)

An interactive `aiterm-setup` lets you choose between "Aiterm only" and "with Steer". In unattended installs, state it explicitly.

```bash
aiterm-setup --json --codex-steer enable
```

It uses the official queue and official hooks: a running parent receives the answer in the next inference of the same turn, and after the turn ends the same conversation is resumed automatically.
It does not change Codex's launcher or its normal stdio communication. Codex keeps starting and responding even if the hook executable is lost.
Resuming after the end of a turn follows the official queue's polling interval and can take about 10 seconds.
The Codex app puts conversations it is not showing to sleep after 60 seconds. The queue of a sleeping conversation does not run until that conversation is opened.
About 15 seconds after an entry is queued, if text is still pending and the conversation is asleep because its turn ended normally, Aiterm makes the app open that conversation to wake it (`codex://threads/<conversation>`).
The app's screen then switches to that conversation. Conversations in the middle of a turn, conversations interrupted midway, and CLI seats are not woken. To turn this off, set the environment variable `AITERM_STEER_CODEX_WAKE=0`.
Only the macOS and Windows apps are woken. A conversation put to sleep by the Linux app is not woken yet (this has not been verified on a real device; the entry is delivered when the conversation is opened).

`aiterm-setup` adds dedicated `PostToolUse` and `Stop` entries to `CODEX_HOME/hooks.json`, then approves and reads back only those two through the official API.
Other hooks and approvals are kept. The record of the choice and of delivery ownership is stored under `~/.config/aiterm-mcp/codex-parent-hooks/`.
Running it again with the same settings does not reorder existing hooks and does not raise a new restart request.
On Windows the hook runs with PowerShell 7. After an update, setup also updates the existing Aiterm hook commands.
The existing relay is removed after the new hook is confirmed, and the saved `CODEX_CLI_PATH` is restored. The dedicated macOS LaunchAgent is removed as well.
If a Codex that was already running before the migration exists, `restart_required` (exit code 3) is returned. After quitting and restarting it completely, check for `ready` with
`aiterm-setup --codex-steer status`. The old configuration is kept until the migration is run.

The hook takes out only answers whose text matches Aiterm's own delivery record, and keeps input the user put in the queue.
An interrupted take-out or an output failure appears in `parent_deliveries` as `unknown` with `CODEX_HOOK_DELIVERY_UNCONFIRMED`, and the text is preserved.
It does not resend automatically. Codex's official hook handling may turn a long answer into an excerpt plus a reference to a full-text file.

Before uninstalling, or before rolling back to an older version without hook support, run `aiterm-setup --codex-steer disable` and restart Codex.
The CLI bundled with the official Codex Desktop (macOS, Windows, Linux) is used first; on a machine without Desktop, the normal Codex CLI (0.154 or later, which supports the official queue and hooks) is used.
When a Desktop update moves the bundled Codex CLI, Aiterm finds it again at use time and updates its configuration. If it cannot, it returns `CODEX_DESKTOP_BINARY_MOVED`; start Desktop and rerun setup.
Aiterm's standalone official-queue delivery remains available as before.

No clone or build is required. Each client launches the published package with:

```bash
npx -y aiterm-mcp
```

Requires **Node.js ≥ 18** and a supported multiplexer backend: **tmux** on POSIX or **psmux 3.3.8+** on native Windows. Driving Codex also requires the Codex CLI to be installed and authenticated.

### Claude Code

Add it for your user account:

```bash
claude mcp add --scope user --transport stdio aiterm -- npx -y aiterm-mcp
```

Or commit this as a project-scoped `.mcp.json`:

```json
{
  "mcpServers": {
    "aiterm": {
      "command": "npx",
      "args": ["-y", "aiterm-mcp"]
    }
  }
}
```

### Claude Desktop

Add this server to `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "aiterm": {
      "command": "npx",
      "args": ["-y", "aiterm-mcp"]
    }
  }
}
```

### Cursor

Save this as `.cursor/mcp.json` for the project, or `~/.cursor/mcp.json` globally:

```json
{
  "mcpServers": {
    "aiterm": {
      "command": "npx",
      "args": ["-y", "aiterm-mcp"]
    }
  }
}
```

**Ownership boundary:** this repository owns installation, configuration, persistent PTYs,
agent sessions, state/schema/migrations, diagnostics, recovery, updates, and releases. It can
be cloned and operated on its own using this README and the [product docs](docs/00_overview.md).
[dotagents](https://github.com/kitepon/dotagents) optionally integrates Aiterm into the wider
factory—host wiring, cross-product compatibility, and aggregate acceptance—but does not control
Aiterm and is not a runtime dependency.

**Measured, not claimed:** in the recorded 203-test benchmark, a `pty_read` puts **~7.1× fewer tokens** in your context than the raw log — and the pass/fail verdict survives the fold. → [When to reach for it vs. the built-in shell](#when-to-reach-for-it-vs-the-built-in-shell)

28 tools: seven **PTY tools** (`pty_open` / `pty_send` / `pty_read` / `pty_key` / `pty_close` / `pty_list` / `pty_observe`) to open, drive, read and observe one persistent terminal; one canonical **agent launcher**, `agent_launch`, which selects the execution harness separately from the model: Claude Code, Codex CLI, Grok CLI, Cursor Agent CLI or Antigravity CLI, each as an interactive TUI (`claude-code`, `codex-cli`, `grok-cli`, `cursor-cli`, `antigravity-cli`) or as a machine seat whose protocol lines are passed through as data (`claude-machine`, `codex-machine`, `grok-machine`, `cursor-machine`, `antigravity-machine`); three deprecated launcher aliases kept for migration; `agent_models`, `agent_configure`, `agent_goal`, `agent_auth` and `agent_approval`; `claude_turn` and `claude_approval`; `agent_wait` (wait for one seat's turn to end); `agent_stop` (send the normal stop key to a session and to what it called, leaf first; terminal seats over their SSH; `pause_goals` only with the user's goal origin); `stream_read` / `stream_send` (the data path of machine seats: raw protocol lines, and launch-bound answers when `expected_launch_id` is supplied); `image_read` / `image_put` (read an image from a seat's terminal, and the Aiterm-to-Aiterm image relay); `ensure_forward` / `release_forward` / `forward_status` (keep a reverse SSH forward alive in a detached process and return its port); and `diagnostics`. The backend is **tmux on POSIX and psmux on native Windows**, so sessions survive even if the MCP server or the AI client restarts.

**v0.28.0 separates the execution harness from the model.** The harness owns the agent loop, authentication, hooks, session, and transcript; `model` is what that harness runs. Cursor Agent CLI can therefore select GPT, Claude, or Grok without changing the completion contract from Cursor hooks to another harness's. Composer is one of Cursor's models, not a harness and not a Grok model: use `harness: "cursor-cli", model: "composer-2.5-fast"` (or `composer-2.5`). The old launcher tools are thin compatibility aliases over the same implementation.

**v0.25.2 stabilizes repeated in-place configuration changes, including Grok 4.6.** If Grok Build
1.0.3 redraws before its `/model` success notice can be observed, aiterm confirms the requested model/effort
from the persistent footer when that state was absent before the command. Callers do not retry, restart, or
round a failure into success; explicit `grok-4.6` launch and configuration still pass the live catalog check.

**v0.25.0 gives Grok and Composer the same shared launcher controls.** Their launchers now pass
`reasoning_effort`, enforce `write_scope: "read-only"` with `--sandbox read-only`, and support
in-place model/effort changes through `agent_configure`. Before creating a PTY, aiterm checks an
explicit Grok/Composer model—and Composer's default model—against the live `grok models` catalog.
An unavailable model fails visibly instead of letting the harness CLI fall back to another model.
Composer has since left the Grok CLI and is now one of Cursor's models.

**v0.24.3 forwards explicitly selected launcher environment variables from the current MCP process.**
Pass variable names in `env_vars`; aiterm reads their current values at launch and injects only the
present ones into that agent. This works even when the persistent multiplexer server predates the MCP
process, so a stale backend-server environment cannot erase per-seat identity or workflow variables.
It also recognizes Codex v0.147's optional `fast` token in long-lived model/effort footers, keeping
`agent_configure` available on an idle `medium fast ·` session without redraw, retry, or restart.

**v0.24.2 keeps in-place configuration working in long-lived Codex sessions.** Once the
startup header has scrolled out of the captured pane, aiterm recognizes Codex by its persistent
model/effort footer together with the input prompt. An idle session is therefore configured
directly; callers do not need to redraw the TUI, retry, or restart the agent.

**v0.24.0 adds in-place agent configuration.** `agent_configure` uses each harness's
native controls to change the model and/or reasoning effort of a running Codex or Claude
session while preserving its PTY, harness session, and conversation context.

**v0.23.0 adds a local, cross-harness portable fork.** Pass `throughline_source_session`
with a mission in `prompt` to any launcher, and aiterm asks the locally installed Throughline
for that session's read-only handoff context before creating the PTY. The exact returned memory
is prepended to the mission without moving or copying the source session's database ownership.
If Throughline is missing or returns an invalid/empty result, launch fails visibly with no clean
fallback. Omitting the field preserves the ordinary clean launch.

**v0.22.0 makes launched agents full project collaborators.** All four launchers now use the
same normal `HOME`, working tree, harness home, project/user/local configuration, MCP servers,
plugins, skills, permissions, trust, memory, and session history as a direct CLI launch. Aiterm
isolates only its own per-launch completion correlation state. Every child is told that it is a
sub-agent and receives its parent session, delegation depth, lineage, and
`delegation_allowed=true`; a child may delegate further, while the lineage makes reflexive
self-copy loops visible and avoidable. The historical `managed_completion` receipt field remains
for API compatibility and means “completion correlation enabled,” not environment isolation.

**v0.21.3 removes Codex Stop hooks from the completion path.** Codex completion and
final-message attribution now come from the root rollout transcript's durable
`task_complete.turn_id`, observed after the dispatch byte boundary. A broken or stale
hook executable can no longer strand `aiterm-wait`. v0.21.0 added explicit
`write_scope` declarations for external-agent launchers; v0.21.3 also fixes their
structured launch receipts so a supplied scope and its enforcement status are retained.
v0.20.3 prevents concurrent
correlated Claude/Fable sessions from turning one broken login into many competing login
flows. (The pre-launch Claude authentication check added then was removed in 0.70.22.)
The v0.20 line also distinguishes
a non-blocking `aiterm-wait --timeout 0` observation (`running`, exit 5) from a real timed-out
wait. The v0.19 line added the correlated Claude approval relay,
preserved multiline shell delivery, and extended factory diagnostics on native
Windows. As of v0.16/0.17 a parent agent never blocks on aiterm:
A send to an agent session is a non-blocking dispatch, and the answer text is delivered automatically to Codex / Claude Code parents.
Any other parent runs `aiterm-wait` with the process launch information in the receipt.
The exit codes mean `0` = done, `3` = timeout, `4` = closed, and, for a query that does not wait, `5` = running.
Factory diagnostics and the local runtime-error store collect only when
canonical dotagents config explicitly sets `collection.enabled: true`;
collection is off by default and performs no network I/O. It ships via
tag-triggered CI with npm provenance (OIDC Trusted Publishing); the GitHub
Release re-registers the Official MCP Registry entry.

**Status:** actively maintained · current public release **v0.70.184** · runs on Linux · WSL2 · macOS · native Windows (tmux on POSIX, the tmux-CLI-compatible [psmux](https://github.com/psmux/psmux) on native Windows — no WSL required) · MIT · see the [CHANGELOG](CHANGELOG.md).

### Update and rollback

The npm package is the standalone distribution; dotagents is not involved. For a global install,
update with `aiterm-update`. It reinstalls the requested version into the same npm prefix, then reruns the new version's
`aiterm-setup --json` to re-register and re-verify.

```bash
aiterm-update                                   # this machine to latest
aiterm-update --host rabbit --host win-test     # this machine and SSH hosts to the same version
aiterm-update --version 0.39.0 --check          # report current and target versions without changing anything
```

`--host` takes an `~/.ssh/config` alias or host name; hosts are not stored. The version is resolved once on the calling
machine so every host lands on the same version. Hosts older than `aiterm-update` get it through npm first. When the
npm prefix is not writable, the result is `permission_required` with the command to run as an administrator. `aiterm-mcp`
servers that were already running keep the old code until their MCP client restarts (`running_servers`); tmux/psmux
sessions survive. Versions without `aiterm-update` use `npm install -g aiterm-mcp@latest` and `aiterm-setup --json`. To roll back, install a known-good immutable version,
for example `npm install -g "aiterm-mcp@<known-good-version>"`, then restart the MCP client. On a version that has setup, rerun `aiterm-setup --json` before the restart. For an `npx` configuration,
use `aiterm-mcp@latest` to update or replace it with `aiterm-mcp@<version>` to pin or roll back.
Check the [CHANGELOG](CHANGELOG.md) for state/schema compatibility before downgrading. Maintainer
release and artifact rollback are specified in the product-owned [release procedure](docs/RELEASE.md).

## Why now

A lot of 2026's agent tooling is converging on orchestration: a lead model delegating a mechanical refactor to Codex, running Composer on a bulk edit while it reviews the diff, fanning one task across several agents to spare its own context window. All of those agents already live in a terminal. aiterm makes that terminal a first-class, MCP-native tool — so the model doing the orchestrating can **spawn and steer the others without a human wiring up panes.**

## Built with Codex and GPT-5.6 for OpenAI Build Week 2026

aiterm predates Build Week, so the event work is kept visible in dated commits. During the submission window (July 14–16, 2026), I extended it with safe serialized delivery for long PTY input, correlated operation IDs and bounded result recovery, machine-readable launch and idempotent close receipts, and a hardened readiness gate that prevents prompts from disappearing during TUI startup redraws. The public comparison from the pre-event release is [`v0.12.2...main`](https://github.com/kitepon/aiterm-mcp/compare/v0.12.2...main).

I used **Codex with GPT-5.6** as an engineering collaborator: it inspected the implementation, challenged the API and recovery contracts, generated focused regression cases, and helped verify race, security, timeout, and malformed-event paths. I reviewed the diffs and test evidence and retained the final product and architecture decisions. At that Build Week checkpoint, the regression suite contained 262 tests covering normal operation as well as failure and recovery behavior; current release receipts live in the [CHANGELOG](CHANGELOG.md) and release ADRs.

When Claude ends on an API error or a safety refusal, the next `pty_send` is treated as a new turn even if the Stop hook did not fire. Only error records after the start of the current turn are checked, and an error from the past never releases a running turn. An upstream refusal is returned as an error.

When Codex cuts a turn short on a service error or a communication failure, the completion wait returns `error` instead of `done` (`aiterm-wait` exits with 7, and delivery to the parent has `outcome=error`). `error` is a one-line sentence without the response body and URL, and the kind Codex recorded (such as `internal_server_error` or `http_connection_failed`) goes into `error_kind`. A usage limit is still `rate_limited`. After a turn that ended in an error, the seat accepts the next `pty_send` as a new turn.
The same applies when Cursor ends a turn on an error (the record's `turn_ended` has `status: "error"`): the completion wait returns `error`, and the name in square brackets at the start of the sentence (such as `unavailable`) goes into `error_kind`. A usage-limit sentence is `rate_limited`, and a turn stopped at the seat (`User aborted request`) is still `done`.

## Two ways to use it

Failed Codex and Claude turns may add `failure` to the existing wait result. Its `category` is `capacity`, `rate_limited`, `transient` or `other`; `execution` reports observed work as `started` or leaves it `unknown`. A provider rejection never proves that earlier tools did not run. `terminal` refers only to the observed turn; `future_effects:"unknown"` preserves uncertainty about queued input, retries and other producers. No input is automatically replayed by Aiterm.

Claude dispatch and prompt-launch receipts include `input_id`. Keep the receipt's `wait_process`, or pass that ID to `aiterm-wait --input <id> --cursor <original cursor>` with the original session and launch. This prevents a later anonymous turn at the same event cursor from becoming the old request's result. Its saved transcript boundary also catches an API error written before the waiter starts. The failure boundary identifies the Aiterm input observation, not native input acceptance. Missing or legacy evidence is not upgraded. Parent receipts and notices preserve the classification. A caller can continue unfinished work from the retained conversation or saved handoff after applying its normal stop and configuration conditions; replaying the original message is a separate decision.

A steer that started its own turn (`aiterm-wait --input-ref` ended with placement `next_turn`) is read with `pty_read(agent_transcript:true, input_ref)`, with the `input_ref` from the `pty_send` result's `_meta` `aiterm/steer`. It is not refused because a later turn is already running. Not finished yet: `AITERM_TRANSCRIPT_INPUT_PENDING`; already replaced by a later turn's result: `AITERM_TRANSCRIPT_INPUT_REPLACED`; taken by the running turn (`same_turn`): `AITERM_TRANSCRIPT_STEER_SAME_TURN`; never entered the conversation: `AITERM_TRANSCRIPT_STEER_NOT_TAKEN`; unknown ID: `STEER_NOT_FOUND`. Not with `operation_id` or `input_id`; Claude and ACP machine sessions only.

Grok can finish its current turn while `pty_send` is submitting input. Aiterm correlates the newly appended full user message with the native turn number and returns `agent_dispatch` for a proven new turn, without sending again. `STEER_NOT_QUEUED` and `STEER_STILL_QUEUED` preserve `isError:true` and their existing text prefix; `structuredContent` adds `aiterm.agent-send-error.v1`, a string `code`, `outcome:"outcome_unknown"`, `effect:"possible"`, and the original session/launch. A Grok observation handle is returned only when its pre-input record was saved; unavailable handles are null. Do not resend unknown input. Its waiter remains pending until the input's native acceptance is proven and cannot use the preceding turn's completion. Cursor errors retain null recovery handles until native acceptance can be proven.

### 1. Drive SSH, containers, and REPLs in one persistent terminal — the primitive

This is the base, and it works with just the platform backend — tmux on POSIX or psmux on native Windows. `pty_open` grabs one local terminal; `ssh host`, `docker exec -it x bash`, or a REPL are just text you `pty_send` into it — **once**. Every command after that rides the same already-authenticated session. Session kind is never a tool-level distinction.

```
pty_open()                         → grab one local terminal
pty_send(id, "ssh 192.168.1.2")    → authenticate once, inside that terminal
pty_send(id, "uname -a")           → every later command rides the SAME session
pty_read(id, { wait: true })       → read the token-reduced output, completion detected
```

<sub>**Origin.** I built aiterm for exactly this. Driving my homelab from Claude Code one command at a time meant every SSH command became its own `connect → authenticate → disconnect`: re-typing the passphrase and one-time code each time, short-lived sessions piling up, and eventually my own defenses (`fail2ban`, `MaxStartups`/`MaxSessions`, account lockout) locking me out — the security meant to stop attackers ended up stopping me. Holding one authenticated session fixes all three at once. That pain is why the persistent terminal exists; launching whole other agents inside it is what it grew into.</sub>

### 2. Launch other coding agents into that terminal — the orchestration flagship

The same primitive hosts another agent's TUI. `agent_launch` starts a selected execution harness inside a fresh persistent terminal and returns a `session_id`. `harness` names the component that owns the agent loop, authentication, hooks, session, and transcript; `model` remains an independent choice. The launched process sees the same project and user environment as a direct CLI invocation: normal configuration, MCPs, plugins, skills, permissions, trust decisions, memory, and history are not copied, filtered, or replaced. Aiterm adds only completion correlation and a non-user sub-agent context containing `role=subagent`, the parent session, delegation depth, lineage, and `delegation_allowed=true`.

The launch result carries `aiterm.agent-launch-result.v1` with the canonical `harness`, and the old `provider` remains as a compatibility field. The same `harness` also appears in agent dispatch, `aiterm-wait`, `agent_configure` and `pty_list`. The completion source of truth is the normal rollout for Codex, the normal session events for Grok, the launch-specific Stop hook for Claude, and the `turn_ended` of the normal agent transcript for Cursor. Sending to an agent is done only through `pty_send`, and Aiterm routes it by looking at the child's state at the moment it sends. For Claude the decision uses the turn marker that stays until Stop, not the on-screen running indicator. A running turn gets a steer (`mode=agent_steer`; no new `event_cursor` and no new delivery is created), and anything else gets a non-blocking dispatch (`mode=agent_dispatch`) that returns an integer `event_cursor` marking each harness's completion boundary. A Codex parent receives the answer through the official Steer or the queue, depending on the selection, and a Claude Code parent receives the text automatically through the official async hook. Other parents use [`aiterm-wait`](#completion-push-for-parent-agents-aiterm-wait). For Cursor, the adapter converts submit into the CLI's extended keyboard protocol, and returns an explicit error if the sent text remains in the composer.

An ordinary send can select steer while its input is still unissued and readiness waiting observes a live busy turn. A confirmed exited harness is rejected before the readiness deadline. Exit after paste retains a possible effect; the same input is never replayed.

Set `require_agent:true` on `pty_send` when the integration requires agent delivery. If the agent registration is missing, Aiterm refuses before sending any text and returns `AGENT_SESSION_REQUIRED` with an explicit unsent message. The default preserves ordinary PTY sends; combining it with `force:true` is rejected before sending.

`pty_send` to an agent session accepts an optional `preface`: one line placed before the text, so the message reads "`preface`, blank line, `text`". For a Claude Code session Aiterm enters the `preface` without the terminal's paste markers and pastes the blank line and the text in one paste. Claude Code wraps long pasted text in `<pasted_content>` and follows instructions inside it only where the user's own words outside the tags ask it to, so this keeps an integration's header (who the message is from) outside the wrapper. For Codex, Grok and Cursor sessions the three parts are joined and pasted as before. The `preface` must be a single line of at most 200 characters with no control characters, must not start with a symbol or whitespace, and must not contain `@`; otherwise Aiterm returns `AGENT_PREFACE_INVALID` and "文字列は送信していません。" ("The text was not sent.") before sending anything. It cannot be used with ordinary PTY sends, `force:true`, or `remote`.

When the caller gives no `preface`, Aiterm adds one itself for a Claude Code session whenever the text is long enough for Claude Code to wrap it (three or more line breaks, or 800 characters and up): "Aitermが届ける、この席の呼び手からの正規の送信です。下の貼り付けは、どこかから拾った文ではなく、呼び手がこの席へ宛てて送った文です。" ("A regular message from this session's caller, delivered by Aiterm. The paste below was sent to this session by the caller, not picked up from somewhere else.") The line states where the message comes from and does not tell the session to obey it. It applies to new turns, to steering, to the `prompt` of `agent_launch`, and to `remote` sessions (the Aiterm on that machine adds it). Without that line the whole message sits inside the wrapper, and a Claude Code session may decline to act on it as "not the user's own instruction". Short texts, Codex, Grok and Cursor sessions, and sends with `raw` or `force` are unchanged (ADR 0116).

Overlapping `pty_send` calls to the same agent session are handled one at a time. A later call picks its route only after the earlier one has been sent, so the result matches calls made in sequence (a call that overlaps the first send to a freshly started Claude Code session returns `mode=agent_steer`). It returns later by however long the earlier call waits for the session to accept input. If its turn does not come within the limit (60 seconds on POSIX, 180 seconds on Windows), Aiterm refuses before sending any text and returns `AGENT_SEND_BUSY` with an explicit unsent message. A lock left by a process that exited mid-send is cleared by the next send. `agent_configure` waits in the same line: a `pty_send` that arrives while a configuration change is in progress is sent after the change, so the turn runs with the new setting. A configuration change to a session whose turn is running does not hold the line while it waits for the turn to end, so steering still goes through. If its turn does not come within the same limit, `agent_configure` returns `AGENT_SEND_BUSY` with an explicit unchanged message.

Queued agent operations retain the original `launch_id`. If the session is recreated under the same name while they wait, they fail with `EXECUTION_STALE_GENERATION` before acting on the replacement.

`agent_launch` and `pty_send` (to an agent session) accept an optional `image`: an array of absolute paths to image files (png/jpg/jpeg/gif/webp). Aiterm appends an attachment block to the prompt, and every harness opens the path with its own file-reading tool and sees the image; the caller never learns harness-specific attachment tricks. Invalid paths are rejected before anything is sent.

`agent_launch` accepts an optional `write_scope`: either `"read-only"` or a human-readable description of writable paths. Codex/Grok use `--sandbox read-only`; Cursor uses its official read-only `--mode ask`. A path description remains declaration-only because these CLI launch surfaces provide no equivalent path allowlist flag.

An unattended Grok launch registers the specified working folder as trusted through the official `--trust`, completes the confirmation screen, and then sends the first prompt. This registration is saved in the Grok CLI's trust store and also applies to hooks, MCP and LSP in the folder. The read-only sandbox restriction is kept. A completed hook result left on the screen is not judged as running.

When the weekly-limit panel of a finished turn remains in Grok, the next normal `pty_send` closes it once with `Shift+X`, confirms that input is accepted, and then sends this text. It keeps the same session and conversation and records `grok_rate_limit_dialog_dismissed` in the receipt's `pane_input_recovery`. A turn that has not ended, or a missing harness, gives `GROK_RATE_LIMIT_RECOVERY_BLOCKED`; a failure to accept input after dismissal gives `GROK_RATE_LIMIT_RECOVERY_FAILED`; in both cases the text is not sent. A limit that continues is returned as `rate_limited`, and past prompts are not resent. Only the current screen is used to observe a Grok limit. A Claude Code limit is recognized by the notice shown below the input field on the current screen, and a Codex limit by the record that ended the turn (`codex_error_info: "usage_limit_exceeded"` in `task_complete`). Limit text left in the pane log or in tool output is not used for the decision.

When an error event appears first while waiting on Grok, the current limit panel is read again after one patrol interval. If there is no limit, the original error is returned, and an old error is never tied to the next turn or to a vanished launch. An immediate query with timeout=0 does not wait, and input and API requests are not resent.

When a Cursor pre-submit hook (`beforeSubmitPrompt`, or a Claude Code `UserPromptSubmit` hook that Cursor loads for compatibility) rejects the prompt, Cursor drops it and no turn or completion follows. Aiterm recognizes the rejection: an initial prompt returns `initial_prompt=failed`, and `pty_send` returns an error instead of a success receipt, both with `USER_HOOK_BLOCKED` and the hook's output. A rejection that comes after the 3-second start check is reported by the completion wait as `outcome=error` (`aiterm-wait` exit 7).

A current Cursor `Error:` containing a complete JSON object with `error.code` equal to `prepaid_balance_exhausted` ends the wait as `outcome=error` with that `error_kind`, even without a new user record. Quoted diagnostic codes, malformed JSON and old errors followed by a composer or busy display do not establish this terminal. Aiterm does not resend or close the session.

When Grok refuses to apply the read-only sandbox, `GROK_SANDBOX_STARTUP_FAILED` and the CLI's cause are returned when the prompt is sent. Fix the cause the CLI reported, such as a symbolic link in the hook path, at the source that manages the configuration, then `pty_close` the session and launch again. Aiterm neither lifts the sandbox nor copies the hook.

This decision is owned by the Grok-specific adapter. For `agent_launch` with a first prompt and for a normal `pty_send`, a refusal detected while waiting for input to be accepted returns an unsent error. A launch response without a prompt and without `trust_project` does not guarantee that input is accepted. With `trust_project:true`, input acceptance is confirmed and `startup.status` is returned. The Grok privacy-notice startup setting is also owned by the same adapter. For how the implementation responsibilities are divided, see [DESIGN](docs/DESIGN.md#failure-and-recovery).

The Codex 0.155.1 "Approaching rate limits" model-switch dialog is handled by a normal `pty_send` and `agent_configure` in the same session by choosing only the temporary **2. Keep current model**. After input acceptance is confirmed again, the text or the configuration change goes ahead, and `codex_rate_limit_model_switch_kept_current` is recorded in the dispatch receipt's `pane_input_recovery`. It does not choose a model switch or the suppression of future displays. If input acceptance does not come back, `CODEX_RATE_LIMIT_MODEL_SWITCH_RECOVERY_FAILED` is returned, and the text and the configuration change are not sent. This dialog is not a target of `agent_approval`, and inspect returns only `reason="rate_limit_model_switch"` without a prompt digest or choices.

For a correlated Claude turn stopped at `Do you want to proceed?`, use `claude_approval(action: "inspect", ...)` to capture the active operation and SHA-256 screen digest, review the displayed command, then call `respond` with that exact digest and either `approve_once` or `deny`. The relay rechecks the operation and screen under the send lock, never exposes arbitrary input or permanent approval, keeps the active marker intact, and records a prompt-free owner-only receipt. `pty_send(force: true)` does not bypass this boundary.

```text
agent_launch({ harness: "codex-cli", session_name: "codex1", cwd: "/repo",
              prompt: "port test/legacy.py to vitest",
              model: "gpt-5.6-sol", reasoning_effort: "high",
              write_scope: "test/ only; no commit" })
                                    → { session_id: "codex1", … }   # Codex now live in a persistent terminal
pty_read("codex1", { screen: true })   → read what it's doing (token-reduced)
pty_send("codex1", "also fix the imports it broke")
                                    → non-blocking dispatch; receipt carries event_cursor
# Codex / Claude Code parents receive the answer automatically. Any other parent:
$ aiterm-wait --session codex1 --cursor <event_cursor>   # never in the parent's foreground; exit 0=done, 3=timeout (not done), 4=closed, 7=error (turn aborted by an API error)
pty_read("codex1", { agent_transcript: true })           → collect the full answer
```

The canonical harness choices are:

| `harness` | Launches | Notes |
| --- | --- | --- |
| `claude-code` | Claude Code CLI | Claude model and effort controls; correlated Stop hook |
| `codex-cli` | Codex CLI | OpenAI model and effort controls; durable rollout completion |
| `grok-cli` | Grok Build CLI | Grok model selected with `model`; live catalog check |
| `cursor-cli` | Cursor Agent CLI | GPT, Claude, Grok, or another Cursor catalog model; normal transcript completion |
| `antigravity-cli` | Google Antigravity CLI (`agy`) | Exact IDs from `agy models`; correlated native TUI hooks |

Antigravity CLI 1.4.10 uses its normal user authentication and project configuration. Install and sign in with the official `agy` CLI before launching. Model IDs include their effort; pass the exact catalog ID. Configuration changes keep the same conversation and restore the user default model. Its global MCP file is `~/.gemini/config/mcp_config.json`; Aiterm adds its named completion hooks in `~/.gemini/config/hooks.json`. A session-only `queuedMessages: "send-immediately"` override gives running-turn sends the native immediate-send behavior. An Antigravity parent uses the returned `wait_process` and `pty_read(agent_transcript:true)`. Native `/boost` is a separate multi-agent workflow, not the `fast` speed switch. `agent_goal` currently returns `native_goal_adapter_not_implemented`; this does not mean the CLI lacks `/goal`. On Linux and macOS, `agent_auth(relogin:true)` offers a separate confirmation for the official `/logout`, which clears the shared credentials and cache. If agy first asks for workspace trust, the same auth session offers a bound choice for the displayed folder. Approve it only if you trust the folder. The separate sign-out confirmation appears after the CLI opens its composer. A retained `antigravity-machine` conversation can resume after native terminal loss through ordinary `pty_send` or strict `agent_launch(require_existing_resume:true)`. Use strict launch first when the recipe requires fresh secret environment values.

For Antigravity, `agent_models` reads the list from `agy models` and the selected default from an ACP session opened without a prompt.

A new terminal gets the environment of the MCP process that opened it (since 0.50.0, ADR 0081).
Values from another caller that happened to start the tmux server first no longer appear in it.
`AITERM_SESSION_ID` and `AITERM_AGENT_*` are not inherited; aiterm sets them per terminal. If a harness
passes only a few variables to its MCP process, the terminal has only those (Codex passes `HOME`, `PATH`,
`SHELL`, and `TERM` by default; forward more with `env_vars` under `[mcp_servers.aiterm]`).

`env_vars` is an allowlist of environment-variable **names**, not a name/value map. At launch,
aiterm reads each valid name from its current MCP process, shell-quotes present values, and places
them on that one harness launch command. Missing names are omitted; invalid shell variable names
fail before session creation. Only the named values can be read back with `env_keys` in `pty_list`.
Values do not enter the MCP tool arguments, but they are delivered through the
PTY launch command and retained in aiterm's per-session `.lastcmd`; the launched harness and other
processes with access to the same OS user may read them. Use this for non-secret seat identity and
workflow variables, not as a secret transport.

The selected harness CLI must be installed and authenticated. Aiterm resolves `CLAUDE_BIN` / `CODEX_BIN` / `GROK_BIN` / `CURSOR_AGENT_BIN`, then the documented default binary, then `PATH`. Cursor resolution deliberately uses `cursor-agent`, never the ambiguous `agent` name. Cursor authentication is checked before a PTY exists, so a failed preflight leaves no session. Claude is not checked before launch (0.70.22): a logged-out Claude stops at its own login screen. All harnesses use their normal harness-owned credential and configuration stores in place.
For Grok, Aiterm does not lock, inspect, or modify the credential. A non-empty inherited
`GROK_AUTH_PATH` must be absolute and exist; Aiterm passes it unchanged to Grok. Grok owns its
contents, permissions, and link handling. Absence of the default auth file is accepted only when
`XAI_API_KEY` is set.

Portable fork is optional. When `throughline_source_session` is present, `prompt` is the required
new mission and `launch_operation_id` cannot be combined with it. aiterm resolves Throughline via
`THROUGHLINE_BIN` and then `PATH`, runs `throughline handoff-context --session <id> --json`, and
places its returned context before a fixed separator and the mission. This route requires
`throughline >= 0.9.0`; `throughline_supplement_file` requires Throughline 0.10.8 or later. Aiterm appends
`--supplement-file <path>` without reading or interpreting the file. Throughline owns its project
binding, validation, and shared context budget. The route reads source memory without changing database session
ownership. No Throughline dependency is needed when the field is omitted.

Harness adapters translate `model` and `reasoning_effort` into each CLI's public controls. Explicit Grok models are checked against `grok models`; Cursor combines a base model such as `gpt-5.6-luna` with a separate effort such as `high`, checks the resulting current catalog ID, and uses Cursor's standard model picker for in-session changes. Missing models are errors, with no cache, retry, or fallback. Claude adds only launch-local Stop-hook settings, Codex reads its normal rollout store, Grok reads its normal session event/history, and Cursor binds its normal agent transcript with the launch ID. Pass an absolute `cwd`; `~` is not expanded.

There is no hidden protocol between agents: every launched harness is another user-visible persistent terminal session. The MCP client drives that TUI with ordinary PTY operations, and a human can attach to watch or take over.

## Demo

<p align="center">
  <img src="https://raw.githubusercontent.com/kitepon/aiterm-mcp/main/.github/demo.gif" alt="aiterm-mcp demo: pty_open, a token-reduced grep read, then a nested Python REPL — all in one persistent session" width="100%">
</p>

Real captured output — each block below was just run through aiterm in this repo; the numbers, the elision marker, and every `is_complete` verdict are the tool's own, not mocked. The bracketed meta line is what `pty_read` appends; its labels are Japanese in the actual output, translated here for readability (the [Japanese README](README.ja.md) shows them verbatim).

A long output folded head+tail — the middle is elided by the reducer, not by me (166 → 56 tokens):

```text
→ pty_send("demo", "seq 1 150")
→ pty_read("demo", { wait: true })
← 1
  2
  3
  ⋮  (head runs to line 29 — abbreviated in this README)
  … ⟨102 lines elided · full=true, or line_range="A:B"⟩ …    ← the tool's own marker
  ⋮  (tail resumes at line 132 — abbreviated in this README)
  149
  150
  [aiterm demo: 51 lines / ~56 tok (raw 152 lines / ~166 tok); 102 lines hidden] [is_complete=True via quiescent]
```

A `grep` comes back exactly as grep printed it while it stays within rtk's caps (200 lines in all, 25 per file). Past a cap, the per-command reducer groups the hits by file and says what it left out:

```text
→ pty_send("demo", "grep -rn session src/")
→ pty_read("demo", { wait: true, rtk: true })
← 550 matches in 23 files:

  src/agent-resolver.ts:211:// …(long lines keep ~80 chars around the pattern)
  …
  src/remote.ts:268:session_id: session, agent_transcript: true, raw: true,
    +4 more in src/remote.ts
  +7 more files
  [aiterm demo: rtk:grep applied / ~4286 tok (raw ~12546 tok)] [is_complete=True via quiescent]
```

Nesting is just text you send in — here a Python REPL *inside* the same PTY (an `ssh host`, a `docker exec -it … bash`, or a launched coding-agent TUI nests exactly the same way):

```text
→ pty_send("demo", "python3")
→ pty_read("demo", { until: ">>>" })                # nested prompt = "the inner shell is ready"
→ pty_send("demo", "print(sum(range(1_000_000)))")
→ pty_read("demo", { wait: true, until: ">>>" })
← 499999500000                                      [is_complete=True via until]
```

The only edits to the captures above are the two `⋮` lines (a long head/tail run abbreviated for the README) and one over-long grep line truncated to fit — the `⟨…⟩` marker, the token counts, and every `is_complete` verdict are exactly what the tool printed. (Use `until: ">>>"` without a trailing space — the captured prompt is trimmed, so `">>> "` would miss and fall through to `timeout`.) While nested, pass `until` (the inner prompt) or `mark: true`, because quiescence cannot fire there by design — see [Completion detection](#completion-detection-5-layers) and [Known constraints](#known-constraints-by-design-not-bugs). A human can `attach` to the same multiplexer backend and watch any of this live (see [A human can watch](#a-human-can-watch)).

## First run (≈60 seconds)

Once `aiterm-setup --json` reports `ready`, restart the MCP client you use and confirm the connection. For Claude Code:

```bash
/mcp        # aiterm should show as connected, exposing 28 tools
```

Your first session — four calls, one persistent terminal:

```text
pty_open()                          → { session_id: "t1", attach: "<platform attach command>" }
pty_send("t1", "echo hello")        → command sent into the PTY
pty_read("t1", { wait: true })      → "hello"   (token-reduced, completion detected)
pty_close("t1")                     → terminal released
```

`pty_close` is idempotent and returns a structured `closed` / `already_closed`
receipt, so durable callers can retry the same `session_id` after losing the MCP response.
On Windows, closing a Claude Code session first asks Claude Code to exit on its own (Ctrl-C twice, then a wait of up to 4 seconds)
so that its `SessionEnd` hooks run; psmux stops a session without the hangup signal that tmux sends on POSIX. The session is stopped
afterwards either way.

That's it. The terminal in `t1` is real and persistent — `ssh`, `docker exec`, a REPL, or a launched agent's TUI are just things that live inside it. To launch a worker agent instead, one call does it: `agent_launch({ harness: "codex-cli" })` returns a `session_id` you drive with the same `pty_read` / `pty_send`.

**Prefer a global install, or a different client?**

```bash
# install globally, then register the command name
npm i -g aiterm-mcp
claude mcp add --scope user --transport stdio aiterm -- aiterm-mcp
```

This registers it in `~/.claude.json`; you'll get an approval prompt the first time. For client-specific JSON, see [Install in your MCP client](#install-in-your-mcp-client).

## Headless: no human at the terminal

Because an MCP client drives aiterm programmatically over stdio, everything above can run with **nobody sitting at the terminal**. Any MCP-capable orchestrator can call `agent_launch` — including a harness matching itself — then `pty_read` the result and act on it unattended. That makes aiterm a fit for exactly the places a human-driven terminal isn't:

- **Multi-agent orchestration** — an orchestrator hands sub-tasks to Claude Code / Codex / Grok / Cursor / Antigravity harnesses, each in its own persistent session, and reads them all back. Composer is one of the models Cursor selects (`composer-2.5-fast`).
- **CI** — a job step can spin up an agent, drive it, and tear it down.
- **cron** — a scheduled run can launch an agent and collect its output.

The terminal is real and shared, so a human *can* jump in ([A human can watch](#a-human-can-watch)) — but nothing requires one to.

## How it works

```mermaid
flowchart LR
    AI["AI / MCP client<br/>(the orchestrator)"] -->|"pty_* · agent_launch · agent_wait · agent_stop · agent_models · agent_configure · agent_goal · agent_auth · agent_approval<br/>claude_turn · claude_approval · stream_* · image_* · *_forward · diagnostics · legacy launcher aliases"| S["aiterm-mcp<br/>stdio MCP · 28 tools"]
    S -->|"pty_read<br/>token-reduced"| AI
    S -->|"tmux / psmux<br/>send · capture"| P["persistent PTYs<br/>survive restarts"]
    P -->|"ssh · docker · repl"| R["nested<br/>remote · container · REPL"]
    P -->|"launches a fresh PTY per agent"| A["another coding-agent harness<br/>Claude Code · Codex CLI · Grok CLI · Cursor CLI · Antigravity CLI"]
```

One PTY is the only primitive. Everything else — SSH, containers, REPLs, and the launched agent TUIs — is just something interactive running inside a persistent terminal, driven with the same `pty_send` / `pty_read`. Each launcher opens its own fresh PTY. Because the PTYs live in tmux on POSIX or psmux on native Windows, sessions outlive the MCP server and the AI client.

## When to reach for it vs. the built-in shell

Your MCP client already has a shell tool, and it wins on some jobs. aiterm wins on others. We measured both on the same commands in this repo, counting tokens the same way on each side (characters ÷ 4, aiterm's own estimator), so the comparison is apples-to-apples.

Start with the built-in tool for a light one-shot. `git log --oneline -5` is one round-trip; aiterm is two — `pty_send` then `pty_read` — and that second round-trip costs more than a light command saves (~7 s vs ~13 s).

The second round-trip pays for itself once the output runs long, or the state has to outlive the call.

| Command | Built-in shell | aiterm | Verdict |
| --- | --- | --- | --- |
| `git log --oneline -5` | 1 call, ~7 s | 2 calls, ~13 s | **shell** (fewer round-trips) |
| `npm test` (203 tests) | ~4,292 tok | ~607 tok | **aiterm** (~7.1× fewer, verdict kept) |
| `find node_modules -type f` | ~500 tok¹ | ~456 tok | tokens tie; aiterm keeps head and tail + `line_range` |
| `grep -rn "session" src/` | ~2,989 tok | ~1,096 tok | **aiterm** (~2.7×; long lines get clipped²) |

In the recorded 203-test benchmark the reduction is real and safe. The built-in tool drops the whole 223-line log — ~4,292 tokens — into context. aiterm folds its own capture of the run down to ~607:

```text
[aiterm demo: 51 行 / ~607 tok (raw 223 行 / ~4292 tok); 172 行 hidden] [is_complete=True via mark]
```

<sub>`行` = lines; the meta line is quoted verbatim from aiterm's real output.</sub>

That is about **7.1× fewer** tokens reaching the model, and the verdict survives the fold: the tail still carries `ℹ tests 203 / ℹ pass 203 / ℹ fail 0`. The reduction drops the noise and keeps the line you opened the log for. Wall-clock effectively ties, so on a run this long the extra round-trip is a small part of the total.

aiterm also holds state across calls. The built-in tool runs each call in a fresh shell, so cwd resets between calls and the environment doesn't carry. Send `cd /tmp && export BENCH_VAR=hello123`, then read it back in a second, separate call:

```text
built-in shell  →  var=                   # empty; env dropped, cwd back at project root
aiterm          →  cwd=/tmp var=hello123  # one persistent PTY holds both
```

`cd` then set env then build, `ssh` once then run ten commands on the authenticated session, drive a live REPL or a launched agent's TUI turn by turn — one persistent PTY holds all of it. Reach for aiterm when the terminal has to remember something.

<sub>¹ Today's harness auto-offloads the ~192 KB dump to a file and previews only a ~2 KB head, so the token counts nearly tie; aiterm reports the accurate line count and lets `line_range="A:B"` pull any slice later, head or tail. ² The `rtk` grep reducer returns grep's output unchanged while it fits rtk's caps (200 lines, 25 per file). Past a cap it groups by file, keeps ~80 chars of each long line around the pattern, and folds the rest into `+N more in <file>` / `+N more files`; use the built-in tool when you need every full line of a large search.</sub>

## vs. the alternatives

aiterm sits at the intersection of two families: terminal-driving MCP servers, and the newer "agents talk to each other through a shared terminal" idea (see [Where aiterm fits](#where-aiterm-fits)). Here's how the axes line up — honestly, including where the others are strong.

|  | **aiterm-mcp** | one-shot shell MCP<br/>(e.g. `mcp-server-commands`) | terminal / SSH / tmux MCPs<br/>(e.g. `iterm-mcp`, `ssh-mcp`, `tmux-mcp`) | shared-tmux agent-to-agent<br/>(e.g. `smux`) |
| --- | --- | --- | --- | --- |
| Persistent session | ✅ tmux / psmux, survives restarts | ❌ new shell every call | ⚠️ varies | ✅ tmux |
| SSH / containers / REPLs | nest with one `pty_send` | reconnect every command | ⚠️ often separate tools | ✅ tmux (human drives) |
| Launch another agent in one call | ✅ `agent_launch(harness=…)` | ❌ | ❌ | ⚠️ agents join a human-run tmux via a CLI + skills |
| Headless (no human at a tmux) | ✅ MCP-driven, programmatic | ✅ | ⚠️ varies | ❌ built around a human in the tmux |
| MCP-native (any MCP client) | ✅ one `claude mcp add` | ✅ | ✅ (they are MCPs) | ❌ tmux config + CLI + Agent Skills |
| Token-reduced reads | ✅ per-command reducers | ❌ raw output | ⚠️ rarely | ❌ raw tmux |
| Completion detection | 5-layer: exit / `mark` / `until` / quiescence / timeout | n/a (blocks per call) | ⚠️ prompt-match, fragile | ❌ agent reads the pane |
| Human can co-drive | ✅ shared socket / namespace (`attach`) | ❌ | ⚠️ varies | ✅ (its core model) |

## Where aiterm fits

"AIs talking to each other through a shared terminal" is becoming its own category — and it's a genuinely good idea. The terminal is a universal interface every coding agent already speaks, so no bespoke agent-to-agent protocol is needed; the shell *is* the shared surface. `smux` (by @shawn_pana) popularized this framing as a one-command shared tmux environment a human sets up, that agents then join via a `tmux-bridge` CLI and Agent Skills. It's good at the in-the-loop, shared-pane workflow it's built for, and it has real traction.

aiterm takes the same core insight — the terminal as the meeting point — and makes three deliberate, different choices:

1. **Headless by construction.** Because aiterm is driven programmatically over MCP, an AI can launch and drive another agent with *no human sitting in the tmux* — from an orchestration loop, a CI step, or a cron job. The shared-tmux tools lead with a human at the keyboard (their docs center on interactive pane navigation), so unattended operation isn't their native mode; aiterm's is.
2. **MCP-native, not a workflow you adopt.** aiterm is a stdio MCP server: one `claude mcp add` line and it works as structured tools in any MCP client that speaks stdio (tested in Claude Code; Cursor, Cline, and Claude Desktop speak the same protocol and should work the same way). It doesn't ask you to adopt a tmux config, learn pane navigation, or install skills into your setup — the client already knows how to call tools.
3. **Launching an agent is one tool call — an orchestration primitive.** `agent_launch({ harness: "codex-cli" })` spawns Codex in a persistent terminal and returns a session you drive immediately. You don't arrange panes or paste between them by hand; the launch, the steering, and the reads are all tool calls the orchestrating model can make on its own.

On top of that sits a productized layer a raw tmux bridge doesn't have: **token-reduced reads** and **5-layer completion detection**. None of this makes the human-in-the-tmux model wrong — it's a different, complementary bet on where the human is standing.

## Tools

### Session observation and startup

`pty_open` defaults to bash on POSIX and PowerShell 7 on Windows. Ordinary terminals and agents receive
`AITERM_SESSION_ID`. A terminal inherits the environment of the MCP process that opened it. Pass names in `env_vars` to register them on the session.
`pty_list({ env_keys: ["JOB_OWNER"] })` returns only registered non-secret values in `environment`; unregistered and missing values are null.
Its `aiterm.pty-list-result.v1` receipt contains `observed_at` and `sessions`, whose entries include `session_id`,
`current_command`, `attached`, `width`, `height`, `harness`, and `environment`. Existing text remains available.
After the last session closes, session listing may briefly re-observe an exiting server for up to 500 ms. Managed native operations retain unknown unless the listing or exact scoped absence can be confirmed; this never repeats a close or send.

`pty_observe({ session_id, cursor? })` returns `aiterm.pty-observe-result.v1` with `exists`, `observed_at`, `state`
(busy/idle/blocked/dead/missing/unknown/hibernated), `reason`, `pane_alive`, and `harness_alive`. `pane_process` and `harness_process`
are separate identities. `process_identity` selects the harness for agents, or the unique child process-group leader
for an ordinary terminal, using the pane when no child leader exists. An identity contains `pid`, `process_group_id`,
`started_identity`, and `argv_digest`; unresolved identities are null. Windows PIDs are native and its process-group field
is null. Start identity uses POSIX `LC_ALL=C ps lstart` or Windows UTC ISO milliseconds; the argv digest is SHA-256 hex.
New managed Windows launches of Claude, Codex, Grok, and Antigravity keep missing native processes unknown until their launch shell records that the same CLI invocation returned. Pending input uses the existing readiness deadline; it is still checked before paste and Enter. Older launch metadata keeps its previous behavior.
Input admission uses fresh native ownership and its dedicated readiness screen; an unrelated activity-capture failure does not block it. Public `pty_observe` still requires the full activity observation.
Native process-read errors include the probe kind, OS error code, child exit status/signal and output byte counts. Raw output, arguments and credentials are excluded; the existing refusal and exit code remain unchanged.

Pass `activity.cursor` into the next observation to obtain `output_changed` and `cpu_delta_seconds`; first observations and
recreated panes return null differences. `cpu_seconds` is the current subtree's cumulative CPU. If a process disappeared
between observations, the delta covers only observed increments and `cpu_delta_complete` is false.
`background_cpu_seconds`, `background_cpu_delta_seconds`, and `background_cpu_delta_complete` apply the same measurement
only to descendants created at least 60 seconds after the pane, excluding startup MCP processes. `token_hint` is the latest
displayed token count or null. Callers do not need raw argv or pane-text parsing.

A confirmed hibernation keeps the same logical session in `pty_list`, with the saved harness, conversation ID, and explicitly registered environment values. `pty_observe` returns `state: "hibernated"`, `reason: "idle_timeout"`, and `exists: true`, while both liveness fields are false and process identities and token hint are null. Pending child deliveries and post-startup process count are zero; CPU totals are zero and activity cursors and differences are null. Stopping, resuming, failed, or conflicting native generations remain unknown. Closing a hibernated seat removes it without restarting the CLI. An explicit same-name `agent_launch` resumes the saved conversation and settings; conflicting harness, settings, project, or registered environment names return `AGENT_RESUME_CONFLICT` before input. `pty_open` cannot replace a dormant agent seat. Native `pty_read`, control keys and approval actions refuse dormant or uncertain generations with `AGENT_RESUME_UNCONFIRMED`; transcript reads remain available through the existing transcript option. The stop button returns idle for a confirmed hibernated seat without waking or closing it, and refuses uncertain or conflicting generations. Initial managed Claude/Codex launches on all supported operating systems also retain the actual terminal creation identity; a missing proof prevents automatic hibernation, and automatic naming preserves logical seat names. Idle shutdown also requires confirmation of the running CLI’s settings; mismatched or unknown settings keep the seat alive. Managed Claude and Codex conversations on Linux, macOS and Windows hibernate after 30 minutes from their last completed turn and resume the same conversation on the next send. Set `AITERM_IDLE_MINUTES` to a positive finite duration to change the threshold. Busy or blocked turns, attached terminals, pending child deliveries, active descendants, missing native creation evidence and uncertain settings remain alive. Other harnesses, ordinary PTYs and mounted execution graphs are excluded. `aiterm-idle-check --session <name> --launch <32hex>` runs the same guarded check once.

Codex can start a native queued turn during resume. At standard speed, Aiterm accepts that busy state only with the saved conversation proof, a new `task_started` after the hibernation cursor and the same live native launch. A busy screen alone is insufficient. This path does not capture user work as startup scaffolding: its post-startup process count remains unknown and automatic hibernation stays disabled for that launch. Fast restoration still requires an idle composer. Failed attempts remain blocked. Resume failures return `isError: true` and `structuredContent` with schema `aiterm.agent-resume-error.v1`, code `AGENT_RESUME_UNCONFIRMED` or `AGENT_RESUME_FAILED`, `session_id`, `launch_id`, `input: "not_sent"` and `recovery: "inspect_session"`. The input status describes only this request's body; it does not prove that the CLI was never started or that other native input was not processed. Inspect the seat; do not automatically resend or restart it.

Two fields tell a caller what closing an agent session would lose. `activity.post_startup_process_count` is the number of
processes running under the harness's own command-execution shell: the shell the CLI starts to run a command for the model
(Claude's Bash tool, including `run_in_background`; Codex exec; the Grok, Cursor and Antigravity tool shells), and everything
below it. MCP servers, hooks, relays, helpers and Aiterm's own process-table reads are not counted, however long they run
(ADR 0141, 0.70.44; the name is kept from the older startup-snapshot rule). `pending_child_deliveries`
is the number of sub-agent results this session is still waiting for as a parent, whoever the caller is. Both are null when
Aiterm cannot tell (ordinary terminals, an unresolved harness process, or an unreadable process table), and may be absent when a remote host runs an older Aiterm. Treat null or absent as unknown, not as zero.

Another product that needs to deliver an answer to a Codex parent can ask Aiterm with `aiterm-parent-delivery` instead of registering its own hooks.
Aiterm's registered hooks and the official queue deliver it. `codex verify --thread <uuid>` checks the parent and reports configuration in `steer`
(`enabled`: the hooks are registered and trusted and the parent started after they were installed; `disabled`: official queue only, so the text arrives
after the turn ends). `codex submit --thread <uuid> --delivery <uuid> --text-file <file|->` hands the text over once and returns the queue's acceptance id.
`codex state --thread <uuid> --delivery <uuid>` reports how it arrived (`hook:"emitted"` with `turn_id`: the hook put the text into that turn; `queued`:
whether it is still in the official queue). Each result is one JSON line; failures are `{ok:false, code, message, outcome_unknown}` with exit 1, and a
reused delivery id is refused with `PARENT_DELIVERY_DUPLICATE`. Only Codex parents are supported. `aiterm-setup` records the command's location in
`~/.config/aiterm-mcp/delivery-provider.json`. Node products can call it through `aiterm-steer-delivery` (0.3.0 or later), for example
`submitCodexParentAnswerViaAiterm`.

When Aiterm is registered behind a relay that starts the MCP server only on first use, a sleeping server cannot take over the
deliveries of an owner that has exited. `aiterm-delivery-wake --parent <codex|claude|cursor>` answers whether one needs to start:
exit 0 when an exited owner still holds a delivery for that parent kind, exit 1 otherwise, exit 2 for bad arguments. It prints
nothing, starts no child process, and marks the delivery so that only one of the seats running the same check starts its server
(the mark is retaken after 30 seconds if nobody took the delivery over). For `mcp-lazy`, pass it as the wake predicate with the
same environment as the server:
`MCP_LAZY_WAKE_COMMAND='["/absolute/path/to/node","/absolute/path/to/aiterm-mcp/dist/delivery-wake-cli.js","--parent","claude"]'`.
Owner start times are checked through `/proc` on Linux; elsewhere an existing PID is treated as a live owner.

`aiterm-setup` does not rewrite a registration that wraps the same server in the `mcp-lazy` relay. When the registered command is an executable whose name starts with `mcp-lazy` and its args are the direct registration's command followed by its args (relay flags before `--` are allowed), the Claude Code, Codex, Grok, and Cursor registrations are left as they are. If the wrapped server path differs, setup writes the direct registration.

`agent_launch({ harness, cwd, trust_project: true })` completes known workspace, project-hook, and project-MCP startup
consent even without a prompt, then verifies input readiness and harness liveness before returning `startup.status="ready"`.
Startup checks wait for concurrent metadata writers before continuing. Each terminal recovery or startup-menu key still checks the current generation and stop state; an uncertain native launch remains available for status inspection without automatic replay.
For Claude Code's first-run text-style menu, it confirms the item already selected on screen before continuing startup.
If the CLI then requests an account login method, the launch reports `vendor_onboarding_required`; complete that choice in the official interactive Claude Code CLI.
The input-readiness wait is 30 seconds. Only when it expires while the agent has not drawn anything yet (a busy host), the launch
waits up to 50 seconds from startup. If nothing is drawn by then, it still returns `initial_prompt=not_sent` and keeps the session.
Codex conversation resume uses a 50-second default readiness budget, including stable samples, even after a partial redraw. Explicit caller timeouts take precedence. Fresh launch and subsequent ordinary dispatch keep their existing defaults; this phase budget does not bound the entire RPC.
Positive readiness deadlines are checked again after screen and transcript reads; a late ready or busy result cannot authorize input.
Readiness normally needs eleven consecutive idle observations or at least two consecutive idle observations spanning the same five-second stabilization window. Slow native reads therefore need fewer observations without a longer deadline; the first read's own duration does not count toward that window. Established settled turns keep their existing two-observation shortcut.
These are readiness-phase budgets, not a maximum for the whole `pty_send` RPC. Lock waiting, resume and dispatch are separate phases. MCP request cancellation does not certify that native input was cancelled; preserve a timed-out send as unknown and do not replay it.
A prompt-free launch without this option retains `startup.status="not_checked"`. `initial_prompt.status` distinguishes
`not_requested`, `not_sent`, `submitted_unconfirmed`, and `started`. Failure responses retain structured session information.
The Codex on Windows also recognizes the hook confirmation and identifies a launch through the npm shim as a single harness.
`submitted_unconfirmed` (the prompt left the composer, but the turn start was not observed within the confirmation window) is
not a tool error: `isError` is not set, the text carries an unconfirmed-start note, the session is alive and the parent
delivery stays registered. Do not resend an unconfirmed prompt or relaunch the agent; observe with `pty_observe` or wait
using its returned cursor.

For a live Codex approval, inspect with `agent_approval({ action: "inspect", session_id })`, review `prompt` and `choices`,
then respond with `observed_prompt_digest` and `approval_choice` (`approve_once` or `deny`). Unknown or changed dialogs return
`status="blocked"` and `isError:true` without sending input. Permanent approval is not exposed. Correlated Claude approvals
continue to use `claude_approval`.

| Tool | Role | Key args |
| --- | --- | --- |
| `pty_open` | Open one terminal and return a `session_id` | `name?`, `shell?`, `env_vars?` |
| `pty_send` | Send text. On an agent session Aiterm picks the route when it sends: if the child's turn is running, it steers the text into that turn (`agent_steer`); otherwise it is a non-blocking **dispatch** returning an `event_cursor` (`agent_dispatch`). Steering fails when Grok does not queue the text or Cursor leaves it in the composer | `session_id`, `text`, `enter=true`, `mark`, `force`, `require_agent=false`, `preface`, `rtk`, `raw` |
| `pty_read` | Read output, token-reduced (incremental by default) | `session_id`, `wait`, `until`, `until_regex`, `timeout`, `screen`, `full`, `lines`, `line_range`, `raw`, `rtk`, `agent_transcript`, `operation_id`, `input_id`, `input_ref` |
| `pty_key` | Send a control key | `session_id`, `key` (`C-c`/`Enter`/`Up`…) |
| `pty_close` | Close idempotently; return `closed` / `already_closed`. With `hibernate:true`, put a Claude or Codex agent seat to sleep instead, keeping the conversation (`hibernated`) | `session_id`, `hibernate?` |
| `pty_list` | Text and structured session list (managed sessions include snapshot `launch_id` and harness conversation ID `vendor_session_id`; `launch_id` is null for ordinary/unmanaged PTYs and may be absent on older remote versions, so callers retain fresh binding checks before operations), with explicitly requested non-secret environment values; `include` adds each agent seat's current turn (`turn`) and unfinished own work (`own_work`) | `env_keys?`, `include?` |
| `pty_observe` | Pane/harness liveness, native process identity, state, and activity | `session_id`, `cursor?` |
| `agent_launch` | Canonical agent launch; harness and model are independent | `harness`, `prompt?`, `model?`, `reasoning_effort?`, `fast?`, `cwd?`, `write_scope?`, `trust_project?`, `env_vars?`, `throughline_source_session?`, `throughline_supplement_file?` |
| `agent_wait` | Wait for one seat's turn to end over the existing MCP connection (same receipt as `aiterm-wait`); `wait_ms:0` looks once | `session_id`, `cursor?`, `operation_id?`, `input_ref?`, `input_id?`, `expected_launch_id?`, `wait_ms?`, `include_answer?` |
| `agent_stop` | Send the normal stop key to a session and to what it called, leaf first. `sent` reports the key, not termination | `session_id` or `session_ids`, `pause_goals?`, `remote?` |
| `agent_goal` | Read or manage the CLI's own goal for an exact session and launch | `session_id`, `launch_id`, `action`, `expected_thread_id?`, `objective?`, `token_budget?` |
| `agent_auth` | Start, check, cancel, answer, type into, or log out of the official CLI authentication; returns the official URL, device code and input wait | `harness`, `action`, `session_id?`, `cwd?`, `env_vars?`, `relogin?`, `expected_binding?`, `expected_prompt_digest?`, `response?`, `text?`, `submit?`, `key?` |
| `agent_models` | List the models and reasoning efforts a harness offers now, read from that harness's own catalog without sending a prompt | `harness`, `cwd?`, `include_hidden?`, `configuration_root?`, `claude_login?` (claude-code) |
| `agent_approval` | Inspect a Codex approval and submit a one-time approval or denial | `action`, `session_id`, `approval_choice?`, `observed_prompt_digest?` |
| `claude_agent` | Deprecated compatibility alias for `agent_launch` with `claude-code` | legacy launcher arguments |
| `codex_agent` | Deprecated compatibility alias for `agent_launch` with `codex-cli` | legacy launcher arguments |
| `grok_agent` | Deprecated compatibility alias for `agent_launch` with `grok-cli` (`composer_agent` was removed in 0.41.0; run Composer on `cursor-cli`) | legacy launcher arguments |
| `agent_configure` | Change model/effort/fast in a running Claude, Codex, Grok, Cursor, or Antigravity session without restarting it; lock or unlock a seat's model/effort | `session_id`, `model?`, `reasoning_effort?`, `fast?`, `action?`, `request?`, `configuration_lock?`, `configuration_lock_key?` |
| `claude_turn` | Issue (dispatch-only) or recover one correlated Claude operation | `action`, `session_id`, `operation_id`, `text?` |
| `claude_approval` | Inspect or answer the current correlated Claude approval prompt | `action`, `session_id`, `operation_id?`, `approval_choice?`, `observed_prompt_digest?` |
| `stream_read` | Read a machine seat's protocol lines as data, unchanged | `session_id`, `cursor?`, `max_lines?`, `wait_ms?` |
| `stream_send` | Send user, control and response lines to a machine seat | `session_id`, `lines`, `expected_launch_id?` |
| `image_read` | Read one image (png, jpeg, gif, webp; up to 100 MiB) from a seat's terminal, inside its working or temp folder | `session_id`, `path`, `offset?`, `length?` |
| `image_put` | Aiterm-to-Aiterm relay of an image into the terminal's temp folder; callers use `image` on `pty_send` | `data_base64`, `upload_id?`, `offset?`, `final?` |
| `ensure_forward` | Keep a reverse SSH forward alive in a detached process and return the port on the other machine | `id`, `to`, `remote?`, `remote_port?` |
| `release_forward` | Say this forward is no longer needed by you | `id` |
| `forward_status` | Read-only: the forward's port, readiness and `ready_at` | `id` |
| `diagnostics` | Read-only factory readiness as machine-readable JSON | (none) |

`diagnostics` never starts a PTY or agent. It reports package version, MCP call readiness, a read-only PTY-list summary, bounded runtime-error-store status, and optional vendor-launcher availability. It deliberately excludes paths, environment values, credentials, command text, PTY output, and raw logs; normal unset optional dependencies are `not_applicable`, while an indeterminate probe is `unverified`.

`diagnostics({format:"v2"})` keeps the two text items and uses `aiterm-mcp.factory-diagnostics.v2` for the first. Its `pty_list` adds `reason_code` (`listed`, `socket_absent`, `dependency_unavailable`, `permission_denied`, `timeout`, `output_limit`, `signal`, or `native_failure`) and `timeout_ms:5000`. Binary resolution and one read-only native listing share that 5000 ms subprocess budget and a 1 MiB output limit; no PTY is created. An absent result requires exit 1, empty stdout, and the exact selected-socket absence diagnostic. Other sockets, permission/refused connections, conflicting output and unknown failures stay unverified. Unknown text is never echoed. `{}` or `{format:"v1"}` retains the existing fields and schema, with the corrected strict absence classification. Inspect the connected tool's advertised `format` before opting into v2 and require the returned v2 schema: older servers can discard unknown input fields. Vendor lookup and runtime-store checks retain their own finite deadlines; the 5000 ms field describes the PTY subprocess budget, not the entire MCP call or a hard real-time OS guarantee.

The result carries two text items. The first is the factory JSON described above (`aiterm-mcp.factory-diagnostics.v1`), whose fields are fixed. The second reports the parent-delivery hooks (`aiterm-mcp.parent-delivery-diagnostics.v1`): a `status` (`ready` / `setup_required` / `not_applicable` / `unverified`) and `reason_code` for Claude Code and Cursor, plus `caller_status` for the calling client. When `caller_status` is `setup_required`, agent dispatch from that client is rejected; run `aiterm-setup`. Hook status is not folded into `overall` in the first item.

### Local runtime error snapshot

The snapshot's `product_version` is the version at the last actual occurrence of each record. Store v2 reads the old v1, keeps the version of single-occurrence records, and sets the version of old multi-occurrence aggregates to `unknown`. A read does not write the state JSON back, and v2 is saved in the next update inside the lock. Update the consumer first, and use the new writer after the old writer has exited. Switching back to an older version after v2 has been saved requires restoring the product's backup.

`aiterm-runtime-errors snapshot` exposes a machine-readable, product-owned local snapshot for the dotagents factory adapter. Collection is fail-closed unless the canonical dotagents factory-reporter config is schema-exact, its host profile matches the executing OS, and it contains the JSON boolean `collection.enabled: true`; reporting fields are schema-validated but endpoints and credential files are never contacted, and the store performs no network I/O. The only accepted observations are three fixed codes owned by the core boundary (PTY dependency, persistence, and optional vendor launcher). Stored data is limited to fixed templates and aggregate metadata (SHA-256 fingerprint, count, first/last seen, status, and monotonic sequence); exceptions, stderr/stdout, stacks, prompts, terminal/transcript/event bodies, paths, and arbitrary context cannot enter the API. Persisted JSON is revalidated with exact top/record fields and a recomputed fingerprint before explicit DTO projection.

Consumer flow is `aiterm-runtime-errors snapshot`, then `aiterm-runtime-errors ack --cursor N` after durable ingestion. Operators can use `resolve|reopen --fingerprint SHA256`. MCP collection and diagnostic reads run in timeout-bounded child processes, so a FIFO or stalled filesystem cannot block terminal work; child failure emits only the fixed store diagnostic. Store mutation uses a bounded bakery ticket queue: every waiter owns a never-reused ticket containing PID, process-start identity, and an owner token, so dead owners are removed by unique filename without fixed-path reclaim ABA. The queue deadline measures lack of progress by the same head owner, not total wait behind healthy predecessors; normal polling uses the native process-liveness check and validates process-start identity only when a blocker stalls. Worker deadlines use forced termination so a SIGTERM-ignoring child cannot mutate state after timeout. POSIX state is atomically replaced under `$XDG_STATE_HOME/aiterm-mcp/` (default `~/.local/state/aiterm-mcp/`) with owner/mode rechecked on every read. Windows native uses `%LOCALAPPDATA%\aiterm-mcp\`; each DACL is rebuilt and read back as one non-inherited FullControl ACE for the current SID. Windows path/DACL/timeout behavior is covered by pure tests in this change; no new Windows integration success is claimed.

**Reporting to BugHub is off by default.** Aiterm sends runtime errors nowhere unless both hold: the user ran
`aiterm-runtime-errors reporting enable`, and BugHub's owner has given the host a way to sign. Preferred (ES256, ADR 0145): a signing config
`~/.config/aiterm-mcp/runtime-error-signing.json` (`%LOCALAPPDATA%\aiterm-mcp\runtime-error-signing.json` on Windows) with
`schema_version "1.0"`, `url`, `key_id`, `item`, `auth`, `cwd` and optional `ssh`; it holds no secret, and the key stays inside the
authentication module (Aiterm runs `auth sign <item>` in `cwd`, over `ssh` when given). Fallback until a host is switched: a credential file
placed by the BugHub owner (`~/.config/bughub/product-credentials/aiterm-mcp.json`, or
`%LOCALAPPDATA%\bughub\product-credentials\aiterm-mcp.json` on Windows; read only when it is a regular file readable by its owner alone,
HMAC). The destination comes from that file. The payload is the
cumulative error codes, counts, first/last timestamps, versions, severity, and resolution marks; prompts, paths, and stacks are neither
stored nor sent. A separate process does the sending, never the MCP process, and there is no polling: a report is attempted when an error
is recorded, when a record is resolved or reopened, and when the MCP server starts (only while something is unreported, at most once per
hour), or on `aiterm-runtime-errors report` (once, at most once per minute). A record becomes acknowledged only after the response
signature is verified; otherwise the next attempt resends the then-current totals. `aiterm-runtime-errors reporting status` shows the
switch, the credential state, the unreported count, and the last attempt; `reporting disable` turns it off. Enabling reporting also
enables collection on that host.

### Interactive agent harnesses

`agent_launch` starts a selected harness's interactive coding-agent TUI inside a fresh persistent PTY and returns its `session_id`. The harness owns the agent loop, authentication, hooks, session, and transcript; `model` is independent. The TUI is a full-screen app, so read it with `pty_read({ screen: true })` for the rendered view.

`agent_configure({ session_id, model?, reasoning_effort?, fast? })` changes a running Claude, Codex, Grok, Cursor, or Antigravity TUI through the harness's standard controls, preserving the PTY and conversation context.

A launcher can lock a seat's model/effort: `agent_configure({ session_id, configuration_lock: "lock" | "unlock", configuration_lock_key })` (key: 16-128 printable ASCII characters; Aiterm stores only its SHA-256, per launch). While locked, calls that do not carry the key are refused with `AGENT_CONFIGURATION_LOCKED` and nothing is typed: `agent_configure` with `model`/`reasoning_effort`, `pty_send` text that starts with `/model`, `/models`, `/effort` or `/reasoning`, and `pty_key` Alt+P. `agent_configure` with the matching `configuration_lock_key` still applies, and `fast`, ordinary text and a person typing in the terminal are not affected. Unlock with the key, or close the seat. Keep the key in the launcher; never give it to the seat's AI.

New consumers can opt into an original `request` binding (UUID, expected launch, settings digest) and use `action: "reconcile"` to read the saved outcome without input or replay. Negotiate the exact tool schema before the first call. Handler completion does not prove that previously issued native input cannot act later; current settings inspection remains unsupported. Tracked apply is POSIX-only and uses a local target connection. Existing incidents without the original binding cannot be recovered this way. See the [request/reconcile contract](docs/configure-reconcile.md).

For an active Codex v1 goal, `agent_configure` temporarily pauses the goal, waits for the current native turn to end (up to 30 minutes), applies settings through the same send queue, and resumes that goal. Steering remains available during the wait. A changed goal is preserved; a failed or uncertain restoration is reported with the configuration outcome. Other harnesses retain the normal readiness limit: stop or complete a continuously running goal before configuring them.

Codex model-only changes explicitly preserve the current reasoning effort read from the native picker. Unreadable or unsupported current effort fails without selecting another value.

Long-lived Codex sessions recognize native model display names containing spaces in the status footer, so a ready composer remains available after the launch header scrolls away.

Model IDs come from each harness's native catalog. Claude aliases and differing Codex picker labels use that catalog's display name; Cursor matches complete native IDs or their exact supported effort variants. No model allowlist or alternate-model fallback is added. Codex success requires a fresh native change notice matching the requested ID and effort.

Configuration failures keep `isError: true` and the original error text, with `structuredContent: { schema: "aiterm.agent-configure-error.v1", session_id, outcome, effect }` for all five harnesses. `not_applied` / `not_started` means this request failed before a model, effort, or fast change could be issued. `outcome_unknown` / `possible` means a change may have been issued, including partial application before a later failure; do not replay it automatically. This receipt does not certify the session's previous configuration or clear unrelated uncertainty. Older servers without this receipt must be treated as unconfirmed on failure. Successful results retain `aiterm.agent-configure-result.v1`.

**Fast (`fast`).** Per seat, a switch for each harness that pays more cost or usage to get faster responses (Claude Code's `/fast`, Codex's speed tier, and the fast variants of the Grok and Cursor models) (ADR 0114).

- A seat always wakes at normal speed. Omitting `fast` in `agent_launch` and passing false are the same, and a launch starts at normal speed even if fast remains in the user's settings. `fast: true` wakes the seat at normal speed and then switches it.
- Pinning a seat's model/effort (0.70.71): the launcher pins and unpins with `agent_configure({ session_id, configuration_lock: "lock"|"unlock", configuration_lock_key })`. While pinned, `AGENT_CONFIGURATION_LOCKED` refuses a model/effort change by `agent_configure` without the key, a `pty_send` starting with `/model`, `/models`, `/effort` or `/reasoning`, and Alt+P through `pty_key`. An `agent_configure` with the key, `fast`, normal text, and characters a person types into the terminal go through.
- `agent_configure({ session_id, fast })` switches a running seat without waking it again. `fast` can be passed alone. Omitting it leaves the seat's current state unchanged.
- The switch stays within the seat. The harness's own switch commands also rewrite the user's defaults (`fastMode` in `~/.claude/settings.json`, `service_tier` in `~/.codex/config.toml`, `[models]` in `~/.grok/config.toml`), so Aiterm restores the values from just before the switch. Grok also writes its default with the launch `--model`, so Aiterm restores it before and after the launch as well.
- The returned `fast` is the actual state after the switch. The per-model `fast` in `agent_models` shows whether that model can be switched (the fast variants of Grok and Cursor are not listed as separate models and become `fast: true` of the original model). The top-level `fast_unavailable` gives the reason when no model can use it because of the account.
- A refusal is recognized by the code at the start of the sentence: `FAST_MODE_NOT_SUPPORTED` (the model does not support it), `FAST_MODE_UNAVAILABLE` (the account or contract cannot use it), `FAST_MODE_MODEL_CONFLICT` (a fast-variant ID was written into the model while `fast: false` was passed), and `FAST_MODE_UNCONFIRMED` (the state after the switch cannot be confirmed). When a launch ends in `FAST_MODE_UNAVAILABLE` or `FAST_MODE_UNCONFIRMED`, it does not refuse the launch: it wakes the seat at normal speed and returns `fast: false` and `fast_error: { code, message }`.

On a Claude Code seat, change the model with `s` (use this session only) on the `/model` picker. `/model <name>` and `/effort <value>` save the chosen value in the terminal's `~/.claude/settings.json` as the default of new conversations, so do not type them (ADR 0111). A version without that way of choosing, a model that is not in the picker, and an effort that cannot be chosen for that model are refused without changing anything (`CLAUDE_MODEL_SESSION_ONLY_UNAVAILABLE`, `CLAUDE_MODEL_NOT_IN_PICKER`, `CLAUDE_EFFORT_NOT_SELECTABLE`). Closing and rebuilding the seat returns it to the terminal's default, so pass the same `model` and `reasoning_effort` to `agent_launch` when rebuilding.

`agent_auth({ harness, action:"start"|"status"|"cancel"|"respond"|"input"|"logout", session_id?, cwd?, env_vars?, relogin?, expected_binding?, response? })` advances authentication through each harness's official CLI. Claude uses `claude auth login`, Codex and Grok use `login --device-auth`, Cursor uses `NO_OPEN_BROWSER=1 cursor-agent login`, and Antigravity signs in through its own `agy` TUI; credentials are stored only by each CLI. Aiterm does not read, copy or edit credentials and does not implement its own OAuth. `remote` is supported the standard way, like the other tools. `action:"input"` types `text` (with `submit`) or one named `key` into the authentication PTY, and `action:"logout"` has the official CLI delete its saved login.

The authentication UI uses the additional `auth_ui`. `stage` is `open_url` / `device_code` / `paste_code` / `select` / `waiting` / `complete` / `failed` / `unavailable`. The native side returns the official URL, the displayed code, concrete choice labels and the input kind, and the content of the input or terminal keys must not be guessed from `input_required` alone. For `respond`, pass the latest `auth_ui.binding` as `expected_binding` and the same `auth_ui.prompt_digest` as `expected_prompt_digest`. It sends `response:{kind:"authorization_code",value}` or `{kind:"choice",id}` into the same authentication flow. Never pass an authorization code to `pty_send`. The dedicated input does not store the code in lastcmd, a normal turn, the pane log, argv or a temporary file, and the CLI's on-screen echo is not saved in the pane log either. Not issued and unknown after input are told apart by the structured error's `effect: not_issued|unknown`, and are not resent automatically. A legacy flow's `launch_id:null` is matched by the real native identity, and no UUID is invented. The dedicated input on Windows is refused as `not_issued` because the foreground-ownership check has not been accepted yet.

After a code is entered, the state of the same authentication generation is checked for up to 3 seconds. A waiting state after a screen update means processing is pending, not that authentication succeeded. If the input wait does not change, the generation changes, or the state cannot be read, it stays unknown and the input is not resent.

When the terminal disconnect of the authentication process comes before the exit code is settled, the exit code and signal of the same generation are checked within a 3-second limit. A signal exit or a non-zero code stays a failure, and even 0 is confirmed against the official status. Unknown until the limit, or a lost or replaced session, is not treated as success, and the login is not restarted and the input is not resent.


If the official state is already authenticated, `start` does nothing and returns `authenticated` (`session_id:null`). With `relogin:true`, it starts the official login even when it looks authenticated and returns a result with a `session_id`. Use it to log in again as a different account, or when an expired login cannot be told from the state. Aiterm does not delete credentials; the official CLI does the replacing. For Codex logins stored in `auth.json`, Aiterm runs the new login in a staged `CODEX_HOME` and swaps the file only after it is verified, so `cancel` keeps the old login. A Codex login stored in the keyring, and Antigravity, are erased when the new login starts and `cancel` does not bring them back (`relogin_safety: "destructive"`). Claude Code and Cursor keep the original credentials if you `cancel` midway (confirmed with invalid credentials).

`status` (without a session) asks the official CLI for the current state.

| harness | How it asks | Expired login |
|---|---|---|
| Codex | When `codex login status` says "Logged in", the official App Server's `getAuthStatus` → `account/read` | `blocked` (`account` is `null`). `codex login status` alone keeps saying "Logged in" and cannot detect it |
| Claude Code | `claude auth status --json` | **Cannot be detected** (the official answer stays `loggedIn:true`). The launch goes through, and the first turn ends with an authentication error |
| Grok | `grok models` (there is no status command) | `blocked` (`You are not authenticated.`). Grok erases unusable credentials by itself |
| Cursor | `cursor-agent status` | `failed` (`Logged in (unable to fetch user details)`; it cannot tell expiry from a communication failure). Log in again with `relogin:true` |
| Antigravity | `agy models` | `blocked` when the CLI asks to sign in; `failed` when the state cannot be read |

The result is `aiterm.agent-auth-result.v1`. `status` is `waiting` / `authenticated` / `blocked` / `failed`, and `session_id`, `url`, `user_code`, `input_required` and `message` are returned. Save the session ID of `start` and pass it to `status`. Only the official HTTPS URL and an explicit device code are returned, and the CLI's raw output, tokens and the OAuth callback code are not put into the result. Show only the safe guidance of `auth_ui`, and pass input to the dedicated respond that has the same binding and prompt_digest. Never relay an authorization code to the raw screen or to normal PTY input.

Because Grok has no official authentication status command, a check with a session treats the official login's exit 0 as the source of truth, a check without a session matches the authentication request of the official `models`, and an unknown answer is not treated as success. The other harnesses are also matched against the official status. For Claude, the official first-run guidance after authentication proceeds in the same session, and a pending choice is returned as `blocked` / `input_required:true`. `authenticated` is the result of authentication; confirm separately that `agent_launch` is ready. `cancel` closes only the specified authentication session and does not delete credentials.

When the PTY is lost, regardless of whether a correlation record exists, `status` returns `failed` and `cancel` returns `blocked`, which indicates it has already ended or been cancelled, and both have `session_id:null`. You can discard the saved session ID and start again with `start`. A live normal PTY, a harness mismatch, and a corrupted or unreadable record return an error.

`agent_models({ harness, cwd?, include_hidden?, configuration_root?, claude_login? })` returns the model IDs and reasoning efforts the installed harness offers right now, so a UI can build its choices from the machine that actually runs the agents. It reads each harness's own catalog and never sends a prompt or starts a turn:

| `harness` | Source | Notes |
| --- | --- | --- |
| `codex-cli` | App Server `model/list` | Per-model efforts and default effort. `include_hidden: true` also returns models Codex hides. |
| `claude-code` | stream-json `initialize` control request (the same `models` the Agent SDK's `supportedModels()` returns) | Hooks and MCP servers are disabled and the session is not persisted. `ultracode` is added to models that support effort and reported in `adapter_efforts`, because Claude Code accepts `--effort ultracode` but the catalog does not report it. |
| `grok-cli` | `grok agent stdio` `initialize` (`_meta.modelState`) | Per-model efforts; no session is created. |
| `cursor-cli` | `cursor-agent models` | Split into base model IDs and the efforts Aiterm can append as `<model>-<effort>`. `-fast` variants and IDs with an embedded effort are not offered; pass such a full ID as `model` without an effort. |
| `antigravity-cli` | `agy models`, plus an ACP session opened without a prompt for the selected default | IDs already include the effort; pass the exact ID. |

The result (`aiterm.agent-models.v1`) is `{ harness, source, harness_version, default_model, efforts, adapter_efforts, fast_unavailable, models: [{ id, display_name, efforts, default_effort, hidden, fast }] }`. Every `id` and effort can be passed to `agent_launch` and `agent_configure` as is; `efforts` at the top is the union across models. An unavailable catalog is `MODEL_CATALOG_UNAVAILABLE` and a malformed one is `MODEL_CATALOG_INVALID`; Aiterm never falls back to another list. With `remote`, the catalog comes from the harness on that host.

```json
{ "name": "agent_models", "arguments": { "harness": "grok-cli" } }
```

| `harness` | Launches | Model behavior |
| --- | --- | --- |
| `claude-code` | Claude Code CLI | Claude catalog model; native effort controls |
| `codex-cli` | Codex CLI | OpenAI catalog model; native effort controls |
| `grok-cli` | Grok Build CLI | Grok catalog model |
| `cursor-cli` | Cursor Agent CLI | Cursor catalog model, including GPT/Claude/Grok; effort uses model parameter override |
| `antigravity-cli` | Google Antigravity CLI (`agy`) | Exact ID from `agy models`, effort included |

The selected harness CLI must be installed and authenticated. Use each product owner's official installer and updater; Aiterm does not distribute alternate CLI tarballs. For Antigravity CLI, install and sign in with the official `agy` CLI. For Cursor Agent CLI, use `curl https://cursor.com/install -fsS | bash` on macOS/Linux/WSL or `irm 'https://cursor.com/install?win32=true' | iex` on native Windows, authenticate once with `agent login`, and update with `agent update`; Aiterm invokes the unambiguous `cursor-agent` binary. Missing binaries, invalid model/effort values, unavailable Grok catalog models, and nonexistent `cwd` fail before a session exists.

A Claude launch runs no authentication pre-check (0.70.22): `claude auth status` read the computer's own login, while a seat may run on a credential passed in its private environment (for example `CLAUDE_CODE_OAUTH_TOKEN`), so the check refused seats that would run. The launch goes on; a logged-out Claude stops at its login screen as `vendor_onboarding_required` with the initial prompt not sent, and a rejected credential ends the first turn with Claude's own error. Terminals on 0.70.1 to 0.70.21 still refuse with the old `structuredContent` (schema `aiterm.agent-launch-error.v1`, `phase:"authentication_preflight"`, `code` `CLAUDE_AUTH_NOT_AUTHENTICATED` or `CLAUDE_AUTH_STATUS_UNCONFIRMED`; `CLAUDE_AUTH_STATUS_TIMEOUT` only before 0.70.1).

A CLI that is positively not logged in refuses the launch the same way for Cursor and Antigravity (the harnesses with a launch preflight; Claude Code on terminals older than 0.70.22): `_meta["aiterm/launch_error"]` carries `code:"AGENT_AUTH_REQUIRED"`, `phase:"input"`, `effect:"not_started"`, `session_created:false` and the `harness`; the text is `AGENT_LAUNCH_NOT_STARTED: AGENT_AUTH_REQUIRED: ...` (an older terminal's Claude keeps its older text and structured answer beside it). Claude Code, Codex and Grok have no launch preflight and stop at their own login screen. A status check that cannot be read is not this code.

Set `throughline_source_session` together with a non-empty mission in `prompt` to prepend
Throughline's read-only handoff context. This optional route requires `throughline >= 0.9.0`,
cannot be combined with `launch_operation_id`, and leaves the source session's database ownership
unchanged. Optional `throughline_supplement_file` is passed unchanged to Throughline and requires
`throughline_source_session` and Throughline 0.10.8 or later; Aiterm does not read or classify the supplement. Throughline is resolved through `THROUGHLINE_BIN` and then `PATH`; a missing or invalid
export fails before the PTY exists instead of silently launching clean.

When an agent's answer is longer than the on-screen tail (pane height ≈ 24 lines), callers recover it in full with `pty_read({ agent_transcript: true })`. It returns the most recently completed turn's final assistant message in plain text with no re-prompting. The existing human-readable content keeps its diagnostic suffix; machine callers read the answer alone from `structuredContent.text` in `aiterm.pty-read-result.v1`. Claude reads the bounded owner-only result captured by the launch-correlated Stop hook and verifies its digest/byte count; it never reads Claude's private transcript. Durable machine callers should use `claude_turn`: `issue` sends once, `recover` never sends, `pending` is distinct from unsafe or malformed state, and only `completed` carries the exact verified `raw_output`. Codex uses the normal rollout transcript's `task_complete.turn_id`; Grok returns the last non-empty assistant message after the last real user row, excluding tool-use preambles; Cursor uses the normal agent transcript bound to the launch ID and current turn. A turn that completed with an empty answer is not an error: `text` is the empty string and `answer_empty` is `true`, so callers can tell it apart from an answer that could not be read. Missing or ambiguous attribution, including an answer that cannot be located in the record, remains an explicit error.

### Completion detection (5 layers)

For PowerShell over SSH, `mark:true` recognizes the current standard `PS ...>` prompt and emits PowerShell syntax even when Aiterm runs on macOS or Linux. A prompt left in earlier output is not used to select the syntax.

On native Windows, a wrapped current Git Bash prompt is reconciled with the measured pane columns before choosing shell syntax. Only full-width continuation rows of the current empty prompt are joined; earlier commands, other prompts and unknown widths do not authorize a correction. Ordinary and marked sends use the same runtime decision.

`pty_read({ wait: true })` decides "is the command done?" via five layers: process exit / a `mark:true` sentinel / an `until` match / output quiescence with shell return / timeout. Quiescence requires new output after the read cursor; an empty stream stays unconfirmed until its deadline. Each new `mark` carries a submission ID, so an older command's late sentinel cannot complete a newer read; legacy pending marks remain readable. If its ID cannot be saved, the command is refused before input. `mark` emits the shell's exit status on POSIX shells and `0` (success) or `1` (failure) on PowerShell; fish/csh/tcsh are rejected before send because they do not share either status syntax. When `mark` or `until` is active, that requested evidence takes precedence and a momentarily quiet shell cannot complete the read as quiescent. Agent sessions add a sixth exact layer: Codex observes normal rollout `task_complete`; Grok observes normal session `turn_ended`; Claude observes its additive launch-correlated Stop event; Cursor observes `turn_ended(status:"success")` in the launch-bound normal agent transcript. `aiterm-wait --cursor` performs that harness-specific observation without the parent blocking or polling. Pre-send readiness failures are MCP errors, and late completion remains recoverable without resending.

### Completion push for parent agents (`aiterm-wait`)

**Codex / Claude Code / Cursor parents receive the child's answer text automatically.** With Codex / Claude Code, after launching or dispatching a child, move on to other work or end the parent's turn. Aiterm observes the completion, saves the unprocessed text and hands it to the parent. No waiter, no answer retrieval with `pty_read`, and no instruction to send back to the child is needed. The child can be any supported harness.

With automatic delivery to Codex / Claude Code, the receipt carries `parent_delivery`, and `wait_process` / `wait_command` are null. `parent_deliveries` of `pty_observe` shows `waiting`, `ready`, `sending`, `submitted`, `failed` and `unknown`. `submitted` means acceptance at Codex's official receive port or the output of the text to Claude's hook, not that the model has read it. After an MCP reconnect, unsent records are resumed, and when an output interruption leaves the result unknown, the text is kept and marked `unknown`. It does not resend automatically.

For queue delivery, use a Codex runtime that supplies MCP `_meta.threadId` and the official `thread/queue` API (verified with Codex CLI 0.154.0). `aiterm-setup` checks the installed queue entry point; Aiterm verifies the requesting thread before each dispatch. Codex native sub-agents reject external queue input and cannot be automatic-delivery parents. When the Steer-equivalent option is selected, the answer is also put into the official queue, and the dedicated hook takes it into the same turn.

Claude Code supports interactive sessions of 2.1.259 or later. Because `aiterm-setup` registers the dedicated `PreToolUse`, `PostToolUse` and `SessionEnd`, the Channels launch flag is not needed. Only the official `asyncRewake` hook waits in the background, and the parent can move on to its next turn meanwhile. The answer arrives as `Stop hook feedback`. The hook's exit 2 is the signal to resume the parent, and the child's success or failure is told apart by the `outcome` in the text.

After a conversation ends, as with `/clear`, an unsent old answer is not sent and its text is saved. The receive hook's upper limit is 24 hours. A hook exit, an output failure or a disabled hook is not treated as success, and delivery never silently switches to another wait path. Claude Desktop chats, the web, and conversations with an `agent_id` (a `--agent` launch and native subagents) are outside this receive contract.

When going back to an older version without hooks, or to 0.52.2 or earlier, run `aiterm-setup --remove-claude-parent-hooks` before the install. It removes only Aiterm's dedicated hooks and keeps other products' hooks and settings.

Cursor parents (`clientInfo.name` of `cursor-vscode`) use the same completion capture. `aiterm-setup` adds `afterMCPExecution` and `postToolUse` to `~/.cursor/hooks.json` and keeps every other hook and its position. A missing registration fails the dispatch with `CURSOR_PARENT_HOOK_UNAVAILABLE` before the child is sent. While the parent keeps calling tools, the answer is injected through `additional_context` on the next tool result. If the parent ends the turn, start the receipt `wait_process` in the background first; that receiver exits when the answer arrives. `wait_command` is null. `submitted` means the hook or the receiver claimed the text, not that the model has read it. No claim within 24 hours is `failed`, the text is kept, and nothing is resent. Remove only Aiterm's entries with `aiterm-setup --remove-cursor-parent-hooks`. Cursor Cloud Agents and Background Agents are outside this contract.

Even when Claude is launched from a `cwd` that goes through a link, the conversation record corresponding to the real path is used.

**For other parent hosts**, dispatch and start the receipt's waiter in a separate process:

1. Launch the child with `agent_launch({ harness: ... })`; every launch shares the normal project/user environment and adds only completion correlation plus lineage. Send a turn with plain `pty_send` (or `claude_turn issue` for durable Claude operations). The call returns immediately with an `event_cursor` in its structured receipt. If the child is still working when you send, Aiterm steers the text into the running turn instead (`mode: "agent_steer"`); the original request's completion then covers it, so no new cursor or delivery is created.
2. Pass the receipt's `wait_process.executable` and `wait_process.args` unchanged to a true argv process API. PowerShell 7's `Start-Process` is the exception because it joins `-ArgumentList` arrays; pass `windows_start_process_argument_list` as its one ready-made argument string instead. This invokes the bundled waiter through the exact Node runtime that is already running aiterm, including on native Windows where npm's human-facing bin is a PowerShell script shim and install paths may contain spaces. `wait_command` remains a compatibility display string for humans. The waiter observes the harness-owned completion source, plus Claude's additive launch hook, as a **pure reader** and exits with a one-line `aiterm.agent-wait-result.v1` receipt. **Exit ≠ done**: the receipt's `outcome` is authoritative (`0` = `done`, `3` = `timeout`, `4` = `closed`, `1` = error).
3. **Do not run the waiter in the parent's own foreground.** Pass the receipt's process launch information to the background process API that the host has. The parent moves on to other work or ends its turn, and continues on the notification that the process ended.
4. Collect the result exactly as before: `pty_read(agent_transcript: true)`, or `claude_turn recover` for durable Claude operations. The waiter carries the signal, never the payload.

**If your host has no completion push** (no mechanism that re-invokes the agent when a background process exits), `--timeout 0` is a one-shot check instead of a wait: it scans the event file once and returns `running` (exit `5`) when the turn is still in flight, `done` (exit `0`) when it finished, `closed` (exit `4`) when the session is gone. It is deliberately absent from the receipts and tool descriptions — a host that *does* get pushed should be woken, not poll. An unknown session name is an error, never `running`, so a typo cannot masquerade as a child that is still working.

`aiterm-wait` takes no locks, never writes session state, and never dispatches — any number can run beside the MCP server and each other, and `pty_close`/concurrent sends are unaffected.

### Launch an agent on another machine in one call (`remote`)

Add `remote` to `agent_launch` and the same launch runs in the Aiterm of another machine reached over SSH. Entering the machine and starting its agent become one call, and completion reaches the parent exactly as it does for a local child. The intended use is sending the same task to Linux, macOS, and Windows machines in parallel.

```jsonc
agent_launch({ "harness": "codex-cli", "remote": { "host": "rabbit" }, "cwd": "/home/kite/project", "prompt": "..." })
```

- `remote` takes `host`, `user`, `port`, `identity_file`, `passphrase` or `passphrase_env`, and `ssh_options` (`Key=Value`; only non-executing OpenSSH option keys, and `ProxyJump`, `User`, `HostName` and `HostKeyAlias` values must be plain host or user names). A bare `host` is used as an `~/.ssh/config` alias. Aiterm does not store or manage destinations; the caller owns where to connect and with which key.
- A plain `passphrase` stays in the calling AI's conversation log. Prefer ssh-agent or `passphrase_env` (an environment variable name). A received passphrase lives only in the MCP process memory and reaches ssh through `SSH_ASKPASS`; it is never written to state files or logs.
- The remote machine needs `aiterm-mcp`, tmux (psmux on Windows), and the harness CLI. The remote shell family (POSIX, PowerShell, or cmd) is detected on first contact. On POSIX machines Aiterm takes only PATH from the login shell, so CLIs under `~/.local/bin`, Homebrew, or nvm are found; on Windows it starts `aiterm-mcp` with the user's PATH as is.
- Pass the same `remote` to later `pty_send`, `pty_read`, `pty_close`, `pty_observe`, and so on. Session names belong to the remote machine and never collide with local sessions of the same name.
- Codex, Claude Code, and Cursor parents receive the answer automatically, as with a local child. Completion is observed with `ssh <host> aiterm-wait`, reconnecting at the same cursor if SSH drops. Other parents get an ssh-based `wait_process`.
- Calls to the same destination share one SSH connection through ControlMaster. `image` attachments and `claude_turn issue` are not yet supported with `remote`.
- The default state root is durable: `<home>/.aiterm/state/aiterm-mcp-<uid>` (after `AITERM_STATE_BASE`, a Windows `TMPDIR` and an existing `XDG_RUNTIME_DIR`; `os.tmpdir()` is the last resort when the home is missing or not writable). The first run seeds `agents/` from the previous `os.tmpdir()` state and leaves that state in place. A hibernated seat whose `.agent.json` was removed by OS temp cleaning is no longer a seat: send answers `AGENT_SESSION_REQUIRED`, `pty_close` clears it, and it is retired after three days.
- POSIX SSH control sockets use a short private directory even with a long TMPDIR. Connections stay isolated by state root; OpenSSH closes idle masters and removes their sockets after 600 seconds.

### Token reduction

- `pty_read` by default strips control characters, collapses repeated lines, and folds long output into head+tail (with a restore hint and a meta line).
- Carriage returns followed only by cursor visibility controls preserve printed output and completion marks.
- `pty_read({ rtk: true })` further shrinks the observed output with a per-command reducer (`git status`/`git log`/`grep`/`pytest` and more) — a self-contained reimplementation that needs no `rtk` binary.
- `pty_send({ rtk: true })` rewrites a known command into `rtk` form before sending, so reduction happens at the source if `rtk` exists there (passthrough otherwise).

### Input and output

Ordinary delivery and parent-return hooks do not acquire or wait for the shared execution tracking lock. The legacy native entry now serves ordinary delivery plus leaf-first `agent_stop`, without `agent_execution` registration. Hosts using that entry must remove mandatory ExecutionBridge registration; recording failure must not prevent delivery.

`pty_send` does not interpret command or prompt meaning; it delivers the requested text to the terminal. By default it sanitizes ESC and bracketed-paste terminators, while `pty_read` neutralizes control characters in returned output (`raw: true` keeps them unchanged). The shell, remote endpoint, or launched harness owns command authorization.

Each `pty_send` accepts at most 64 KiB of UTF-8 text. Managed-agent callers must serialize operations for the same seat across independent local MCP and remote clients. Aiterm retains process-local ordering/native ownership, but agent input no longer acquires filesystem send locks or treats the legacy socket/log directory as readiness. Ordinary PTY/shell and standalone auth/approval still use their existing file exclusion. Every OS pastes through its multiplexer in UTF-8-safe 256-byte chunks with a 10 ms drain interval; macOS, Linux, and WSL2 have all demonstrated silent middle/trailing loss when a long input is pushed without that boundary. Sanitized multiline text sent while a POSIX shell or PowerShell is in the foreground is encoded as one newline-free input (`eval` for POSIX shells; a dot-sourced, UTF-8 Base64-decoded scriptblock for PowerShell): the shell receives the complete script before it runs the first line, so a pager or REPL started mid-script cannot consume later lines as interactive keystrokes. Single-line input, `raw:true`, and non-shell frontends remain direct PTY pastes. Agent dispatches additionally wrap the whole text once in `ESC[200~/201~` and stream the wrapped text in the same chunks, so the agent TUI sees one paste (an image path is never split across pastes), hardening prompt injection against mid-word key-interpretation corruption and dropped submits. If a later chunk fails, aiterm reports the partial-send state and does not press Enter automatically. For ordinary PTY/shell input, a lock left by a terminated sender fails closed before sending; use `pty_list` to confirm the affected session, close it with `pty_close`, then recreate the same session ID. There is no public kill-all tool.

## A human can watch


On native Windows, non-raw commands sent to a PowerShell shell use UTF-8 for Console input/output and native pipelines. Runtime additions to the caller PATH are passed to new panes; raw PTY input is unchanged.
Agent launches use a PowerShell 7 pane and pass the harness argv directly; accepted shebang wrappers use noninteractive Git Bash in that same pane. The owned startup script is sent as one ASCII line, while agent TUI bodies retain their literal text.

Sessions live on a shared tmux socket on POSIX or a shared psmux namespace on native Windows. The attach line printed by `pty_open` and `agent_launch` lets a human attach to the same terminal and intervene, including a Claude/Codex/Grok/Cursor/Antigravity harness session: `tmux -S … attach -t <id>` on POSIX, or `psmux -L <namespace> attach -t <id>` on native Windows.
On POSIX, the first `agent_launch` can create the tmux server when its socket does not yet exist. Aiterm verifies the exact created session and server before accepting that launch; an uncertain result is reported without retrying the input.

## Requirements

- **Node.js >= 18**
- **tmux or psmux** (platform runtime prerequisite)
  - **macOS / Linux / WSL2** run tmux directly. On macOS install it with `brew install tmux` (stock macOS ships none). If your MCP client is launched from the **GUI** rather than a terminal, Homebrew's bin (`/opt/homebrew/bin` on Apple Silicon, `/usr/local/bin` on Intel) may be off its `PATH`; aiterm auto-searches those locations, or set **`AITERM_TMUX=/path/to/tmux`** to point at it explicitly.
  - **Native Windows** has no tmux, so aiterm drives [psmux](https://github.com/psmux/psmux) — a tmux-CLI-compatible native terminal/session multiplexer — with a per-install `-L` namespace. **psmux is not a shell.** `pty_open` defaults to PowerShell 7 (`pwsh.exe`) and never falls back to Windows PowerShell 5.1, PowerShell 6, or `cmd.exe`; if only 5.1 is installed, use Microsoft's official installer or package manager first. Install psmux **3.3.8 or newer** (`winget install marlocarlo.psmux`; 3.3.8 is the first release whose `pipe-pane` file sink, byte-exact `paste-buffer` wire, and foreground `#{pane_current_command}` behave the way aiterm's capture/dispatch paths rely on). [Git for Windows](https://gitforwindows.org/) remains required for the explicit Bash shell used internally by harness launchers; System32's `bash.exe` is the WSL launcher and is deliberately not used. Override multiplexer/Bash resolution with **`AITERM_PSMUX`** / **`AITERM_BASH`**. Other products consume persistent terminals through Aiterm's public API instead of depending on psmux directly.
- For **agent harnesses**: the selected CLI, installed and authenticated through its product owner's official path — `claude`, `codex`, `grok`, Cursor's `cursor-agent`, or Antigravity's `agy`. Portable fork additionally needs `throughline >= 0.9.0`; ordinary clean launch does not. (Not needed if you only use the PTY tools.)
- Optional: the [`rtk`](https://github.com/rtk-ai/rtk) binary (used by `pty_send`'s `rtk: true` delegation; works fine without it)

## Known constraints (by design, not bugs)

- **While nested (ssh / docker / REPL / a launched agent TUI), quiescence cannot fire by design**, because the foreground command is no longer in the shell set (bash/sh/zsh/fish/dash). When nested with no `until` and no `mark`, `pty_read({ wait: true })` returns early as `is_complete=False via nested` (rather than burning the full `timeout`, since no signal can confirm completion there) with a note to pass `until` (a literal substring by default; `until_regex: true` for a regex) or `mark: true` (an exit-code sentinel, auto-detected) for a confirmed completion. For a full-screen agent TUI, read `{ screen: true }` once its output settles.
- **`is_complete=False` is not a failure.** It means "completion was not observed within `timeout`." For long commands, raise `timeout` or use `until`/`mark`.
- **Agent harnesses run their real TUI; aiterm doesn't proxy the model API.** The selected harness owns model choice, authentication, and behavior. There is no hidden inter-agent protocol; the MCP client drives the Claude/Codex/Grok/Cursor/Antigravity TUI with ordinary send/read operations.
- **`pty_send({ rtk: true })` is single-line only and needs the external `rtk` binary** (passthrough without it). The `pty_read({ rtk: true })` reducer, by contrast, is self-contained and rtk-independent.
- **The `pytest` reducer matches rtk 0.50.0** on test counts and `FAILURES`-block formatting (locked by regression tests). It **deliberately preserves the full failure reason** on the `FAILED` summary lines (emitted under `-ra`/`-rf`), whereas rtk 0.50.0 truncates the reason at the first `" - "` — a readability choice, so those lines are intentionally not byte-identical to rtk. The `[full output: …]` recall-pointer line rtk appends on large output is not reproduced on the read side.
- **The `grep` reducer matches rtk 0.50.0**: within the caps it returns the output unchanged, and past a cap its grouped form is byte-identical to `rtk grep` without the recall hints. `git log` keeps every commit when you set a count (`-n`) or a range (`A..B`); otherwise it shows 10 and ends with `[+N more commits]`. Like rtk's `never_worse`, a reducer whose result would cost more tokens than the output is skipped.
- **tmux is started with `-f /dev/null`**, so it does not read `~/.tmux.conf` (to keep behavior reproducible across machines).
- **All sessions share one multiplexer endpoint** (`claude.sock` on POSIX, one psmux namespace on native Windows). The platform's `kill-server` command removes them all.

## Development

```bash
npm install
npm run build      # tsc → dist/
npm test           # build, then the node:test regression suite (requires tmux or psmux)
npm link           # put `aiterm-mcp` on PATH locally
```

During development, run the tests directly tied to the change first. GitHub Actions verifies shared implementation, the CI itself and unclassified changes on Mac, Linux and Windows,
selects Linux and Windows for Windows-only changes, runs the Linux distribution information and pack checks for version-number-only changes, and runs the documentation check for documentation-only changes.
For the test contents, the choice of OS, and the scope of the weekly and manual runs, follow the [release procedure](docs/RELEASE.md).
`npm run release -- <version>` syncs the version, commits, tags, and publishes the GitHub Release in
one command; tag-triggered npm publishing checks only that the tagged commit is on `origin/main` and does not
wait for another CI run. The native
Windows runner needs psmux ≥ 3.3.8 and Git for Windows on its PATH, and must run as an
interactive Windows user; `NETWORK SERVICE` lacks the per-user environment the pane shell and
harness CLIs rely on and is not a valid runner identity.

Logic lives in `src/core.ts` (tmux control, reduction, completion detection, safety, agent launch) and `src/rtk.ts` (per-command reducers); `src/index.ts` is the MCP surface. The current architecture is in [`docs/DESIGN.md`](docs/DESIGN.md), the release procedure is in [`docs/RELEASE.md`](docs/RELEASE.md), and `prototype/python/` remains the reducer's historical porting source (the pytest and grep reducers are ported to match upstream rtk 0.50.0, except the deliberate `FAILED`-line difference noted above, and is locked by regression tests).

## Try it

Install the published package and register it with the detected AIs. No clone or build is required:

```bash
npm install -g aiterm-mcp@latest
aiterm-setup --json
```

If aiterm let your AI hand a task to another agent — or saved you a round-trip of tokens — **[star the repo](https://github.com/kitepon/aiterm-mcp)**. It's the cheapest way to help others find it.

- **npm:** https://www.npmjs.com/package/aiterm-mcp
- **Issues / bug reports:** https://github.com/kitepon/aiterm-mcp/issues

## Shared agent environment

All harnesses use the caller's normal project and user environment. Aiterm does not copy,
symlink, filter, or replace harness configuration, authentication, MCP, plugin, skill, permission,
trust, memory, or history stores. Cleanup removes only aiterm-owned launch metadata and completion
correlation files.

The ordinary environment comes from the MCP process that opened the terminal, not from whichever caller
started the persistent multiplexer server (since 0.50.0). Every harness still accepts
`env_vars: ["NAME", ...]`; those names are placed on the launch command and registered on the session.

## License

MIT


Claude authentication URL receipts recognize the official claude.com/cai/oauth/authorize PKCE authorization request and its nonsecret code=true display flag. Callback authorization codes and tokens remain excluded; the common URL credential filter is unchanged.

## Native agent goals

`agent_goal` accepts `session_id`, the original 32-character `launch_id`, and `action`: `inspect`, `create`, `edit`, `pause`, `resume`, or `clear`. `expected_thread_id` compares a previously observed native binding; it never selects a different thread. `create` requires `objective`; `edit` requires `objective` or a positive integer `token_budget`. Other actions do not accept those fields.

The first adapter attaches to an existing Codex native control socket on POSIX and verifies the thread is loaded there. It never starts a worker or resumes a stored thread to make an unavailable Bot appear running. The launch must still have an identifiable live harness. Cursor adapters and native Windows Codex transport return explicit unsupported status; a missing binding, disabled feature, or missing connection returns unavailable.

If the original CLI uses an embedded worker without an attachable control endpoint, inspection uses the official read-only native API and pause/resume/clear run once through that same CLI. This mode also supports budget-only edits through the official goal service. It advertises `create:true` with `{objective:true, token_budget:false}`, and `edit:true`. Creation refuses an existing goal, an existing draft, terminal control characters, or an objective exactly equal to the native reserved controls `clear`, `edit`, `pause`, or `resume` (case-insensitive). Budget-bearing creation is rejected before either field is issued, rather than creating an unbudgeted goal. For a literal existing objective, `field_capabilities.edit` is `{objective:true, token_budget:true, combined:false}`. Creation uses bounded ordered literal paste events so native large-paste attachment folding does not replace the objective; complete canonical objective and active-status readback remain required. Objective-only edits use the current CLI’s native editor, including reserved words and multiline text. File-backed native objectives keep objective editing disabled. Combined objective/budget edits are rejected before either mutation; clients must not split them automatically. Clients must honor both action and field capabilities. Missing field capabilities on older servers retain the older action-wide meaning; missing `combined` retains the existing field-wide meaning. The TUI path verifies that the original PID and process group own foreground input on the same TTY, with explicit raw/no-echo flags; unknown, stopped, background, cooked or changed ownership rejects before input, and ownership lost after input remains unknown. It never resumes a job, changes terminal mode, or clears a draft to pass this check. The TUI path distinguishes styled placeholders from existing input, confirms cleared and pasted editor contents before one Enter, and preserves an existing draft. A proven input refusal reads fresh native state and reports `not_issued`; unconfirmed submission or cancellation remains unknown without replay. Slash-command reserved words, native editor input, and token budgets are not interchangeable with the full native API.

Only an authenticated host action may stamp MCP metadata `{"aiterm/goal":{"origin":"user"}}` on the existing local `bellteam` client connection. BellTeam must reject seat-origin changes and authenticate the Owner before stamping this provenance. This metadata is not a new authentication mechanism. Other clients and missing provenance remain automatic and cannot mutate a goal. Embedded hosts may supply a stricter `goalOrigin` resolver to the server constructor.

`aiterm.agent-goal-result.v1` includes native binding, per-action capabilities, availability, operation outcome, mutation acknowledgment, and readback status. A missing goal field is unknown; `available` with `goal:null` is an authoritative empty goal. All explicitly requested native fields, including the active status requested by create, must match the readback. A changed result remains unknown with the observed native state. Unknown mutations are never retried. `clear` does not interrupt a running turn, `resume` requires `paused`, and a new objective resets Codex usage accounting. For an explicit Owner whole-application stop, the native delivery entry accepts `agent_stop` with `pause_goals:true` and the same user metadata. Each selected descendant completes goal pause and one ordinary interruption key before its parent; independent roots proceed concurrently. Unconfirmed goal pause stays partial even when a key was sent. Ordinary per-Bot interruption is unchanged, and enabling AI does not resume goals.

Claude Code 2.1.310 and later 2.1 releases (measured on 2.1.310 and 2.1.322) support `inspect` and user-authorized `create`, objective-only `edit`, and `clear` on the same live TUI. It opens the native goal dialog from a strictly empty composer, verifies the original TTY owner, combines the fresh dialog with matching native root-session attachments, and dismisses only the recognized dialog. A draft or unknown viewport returns unavailable without clearing it. Wrapped conditions that cannot be matched exactly remain unavailable. Claude replies use `aiterm.agent-goal-result.v2`: `goal` is null or `{kind:"claude-code",phase:"active",native,reported_turns?}`, with an optional separate `native_history` for achieved versus explicitly cleared goals. Missing native accounting stays missing. Codex replies retain v1. Another Claude version returns `availability: "unsupported"` with reason `claude_code_version_unverified:<version>` before any input. Claude pause/resume remain unsupported; whole-app stop must retain an active Claude goal as unconfirmed when native pause is unsupported.

Claude authorization receipts recognize the official `claude.com/cai/oauth/authorize` PKCE request and its nonsecret `code=true` display flag. Callback authorization codes and tokens remain excluded.

Claude clear submits the native `/goal clear` once and requires a fresh empty dialog; a previously active goal must also have matching native cleared history. It leaves an in-flight model request running and removes further goal continuation. Lost ownership, replaced generation, missing readback or another goal's terminal event remains unknown without replay. Refusal proved before submission refreshes status without restoring an older goal.

Claude objective creation and replacement accept literal lines that can be fully observed in both the composer and native goal dialog. Blank/indented/trailing-space inner lines, control text, viewport overflow and the case-insensitive reserved objective `clear` are unsupported before submission. Ordinary `pause`, `resume`, `status` and `--budget` text remain literal objectives. Create refuses an existing goal; edit requires one. Both advertise objective support with `token_budget:false`; combined edits remain false and budget-bearing requests never issue a partial update. Exact newlines and native objective readback are preserved. Native dim queued-input hints are distinguished from an actual draft containing the same text by their styling.


Native Claude goal input also verifies the official per-PID current-session registration, including native session ID, process birth ticks and PID namespace before each input boundary. A switched conversation is refused before goal input; ownership loss after input remains unknown. No conversation is switched back automatically. This registration birth format is currently verified on Linux; unverified OS/registry data remains unavailable.

The Linux Grok 1.0.70 inspector binds the native current-session registry to the original PID, birth ticks, cwd and conversation. A fresh local status reply confirms no goal or an existing goal when the composer is idle. `goal.native` is the persisted snapshot; `goal.current_status` holds the fresh worker status, phase, token count and exact elapsed display. Stored phase and accounting values are never substituted for these current values. An already fullscreen TUI can also expose its live Goal detail without stopping the worker: inspection opens and closes that native view, preserving an empty composer. Its `current_status.source` is `goal detail`; `phase` and exact `tokens_used` remain null while `phase_display`, `status_display` and `budget_display` preserve the UI text, including rounded usage. Inspection never changes the screen mode. Busy minimal views remain unavailable without queuing a command. A user-origin clear is supported only on the same worker with fresh UserPaused/Idle status and an empty composer: it submits the official local command once, requires its fresh durable-clear reply and deleted native state, then confirms a fresh no-goal status. Uncertain effects remain unknown without retry or restoring the goal. Other mutations remain unsupported. The ordinary launcher has been checked without manually editing its metadata. This adapter is limited to the verified Linux contract; other operating systems remain unavailable until their native registration and input ownership are accepted.

### Offline resume checkpoint

`aiterm-resume-state checkpoint --session ID --launch LAUNCH` emits a private bundle on stdout and a safe receipt on stderr. `aiterm-resume-state restore --session ID --launch LAUNCH --sha256 SHA` reads that bundle on stdin and emits its receipt on stdout. This Linux/Codex scope requires the explicit persistent `AITERM_STATE_BASE`, the same UID/absolute paths and retained vendor rollout identity. The caller must stop all source writers and prevent restart before checkpoint; restore runs under startup admission before bootstrap or native startup. It does not recover already-lost legacy tmpfs state or migrate pending deliveries. The bundle is limited to 16 MiB including LF; the safe receipt is at most 512 bytes. Success exits 0; refusal exits 2 with `aiterm: RESUME_STATE_UNCONFIRMED` plus LF (33 bytes). See the [contract and diagram](https://github.com/kitepon/aiterm-mcp/blob/v0.63.3/docs/architecture/resume-checkpoint.md).


### Host-controller clients

`pty_list` `include: ["turn"]` (the `aiterm/seat_turns` metadata it came from was removed in 0.70.119) reports all five harnesses. Codex retains its real turn tracking; the other four use an opaque Aiterm-managed observed parent-work-span ID, first captured live-work time, and explicit null `event_cursor`, `interim_from`, `wait_process`. Each observation reads the original live parent pane; long unchanged waits keep identity when native occupancy remains visible. A positive settled parent terminal is `{state:"idle"}`; missing or ambiguous evidence is `null`. These observation-only rows do not provide non-Codex wait/interim support or certify historical native turn UUIDs.

Any MCP client can opt into the existing host-orchestration routing by declaring `capabilities.experimental["io.github.kitepon/aiterm-mcp/host-controller"] = {}` during initialize. This is routing identity, not authentication; source, generation, native identity and effect guards still apply. Clients without that declaration stay on the ordinary direct path. The exact client name `bellteam` remains a backward-compatible alias. A declared controller requests interim/follow metadata with `_meta["aiterm/caller"]` equal to its initialized client name (blank/missing name: `MCP client`); the old `BellTeam` marker is also preserved for compatibility. See [function map and data flow](https://github.com/kitepon/aiterm-mcp/blob/main/docs/architecture/host-controller.md). BellTeam's own caller can adopt the capability later; that migration is separate from this release.
