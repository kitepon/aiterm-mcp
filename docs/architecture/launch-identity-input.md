> 候補の機能説明。基準初読の記述に、A1–S1の所有者変更を反映した。全fixture/実OSの網羅確認を意味しない。

# 起動・本人性・PTY入力：現在図と既失敗の位置

[描画済みSVG](launch-identity-input.svg) / [PNG](launch-identity-input.png) / [DOT原本](launch-identity-input.dot)。Aiterm基準 `ce575ce8`。

| 境界 | 実コード | 読取/作用/返却 |
| --- | --- | --- |
| MCP要求 | `src/index.ts` `launchAgent` | 引数とcontextから [openAgentWithInitialPrompt](../../src/core.ts#L7776) へ。`startup` と `initial_prompt` を別々に返す |
| Claude設定root | `src/claude-config-root.ts` `resolveClaudeConfigurationRoot` / `withClaudeConfigRoot` | `configuration_root`（claude-codeだけ）を既定root（`~/.claude`、席ではCLAUDE_CONFIG_DIRを外す）か、MCP processの`AITERM_CLAUDE_CONFIG_ROOTS`に並べた親の直下（realpath）だけ受ける。他は`AGENT_CONFIGURATION_ROOT_REJECTED`。新規起動ではmetadata `claude_home`、起動行のCLAUDE_CONFIG_DIR、auth確認、resume templateの環境へ同じ値を使う。env_varsのCLAUDE_CONFIG_DIRとの併用は拒否。`AITERM_CLAUDE_CONFIG_ROOTS`は`SESSION_OWN_ENV`で席へ渡さない |
| Caller launch fields (0.70.7 claude-code and codex-cli, 0.70.9 grok-cli, cursor-cli, antigravity-cli) | `src/index.ts` `agent_launch` → `src/core.ts` `refuseCallerInput` / `openAgentWithInitialPrompt` → `src/harnesses/caller-mcp.ts` `parseCallerMcp` → `writeCodexCallerFiles` / `writeGrokCallerFiles` / `writeCursorCallerFiles` / `writeAntigravityCallerFiles` → each `*AgentArgv` | `append_system_prompt` and `mcp_config` are accepted by all five harnesses. Claude: files + `--append-system-prompt-file` / `--mcp-config`. Every other harness keeps the caller text and the servers in Aiterm's own launch state (never the project or `~/.codex`, `~/.grok`, `~/.cursor`, `~/.gemini`; files 0600, folders 0700; metadata `<harness>_caller_prompt_file` / `<harness>_caller_mcp_file` or `_dir`; removed by `cleanupAgentState` with the seat) and builds argv or the first prompt from them at every start (resume: see "Resume and caller servers" below; grok-cli, cursor-cli and antigravity-cli seats have no resume recipe). Shared shape rules (`parseCallerMcp`, all four non-Claude harnesses): each entry is one transport. http `{type?: "http", url, headers?, replace?: boolean}`: a header is a literal, a whole `${NAME}`, or `Authorization: Bearer ${NAME}`. stdio (0.70.193) `{type?: "stdio", command, args?: string[], env?: {NAME: string}, replace?: boolean}`: `command` non-empty; an env value is a literal or exactly `${NAME}` with the key equal to NAME (Codex forwards only by name); no `${` in `command` or `args`; no `cwd` or other key. Anything else (both or neither of `command`/`url`, a key of the other transport, another type, bad name/URL/env name, text mixed with `${NAME}`) is refused as an input refusal. A `${NAME}` must be in `env_vars` with a value at launch or be an Aiterm seat name (`AITERM_*`); otherwise refused, never written empty (Codex checks this for stdio env; its http headers are unchanged). Secrets go through `${NAME}`, never as literals. Lowering of a stdio server: Codex `-c mcp_servers.<name>={command,args,env={literals},env_vars=[NAMEs],enabled=true,disabled_tools=[]}`; Grok agent file `{name,command,args,env}` with references resolved (0600, one JSON line); grok-machine ACP `{name,command,args,env:[{name,value}]}` on `session/new` and `session/load`; Cursor `{command,args,env}` with `${env:NAME}` (no secret on disk); Antigravity `{command,args,env}` resolved, 0600. **A Codex caller stdio server is started by Codex outside the `read-only` command sandbox**, like any configured MCP server. **Codex**: caller text appended inside the one `-c developer_instructions=` value after Aiterm's marker block (a second `-c` would replace it); on Windows (`win32`), when the combined `developer_instructions` exceeds 8,192 characters (to avoid `CreateProcessW`'s 32,767-character command-line limit), `codexAgentArgv` writes a per-seat 0600 profile file `<codex_home>/aiterm-seat-<sha256(session).slice(0,16)>.config.toml` with `developer_instructions = <TOML string>` and passes `-p aiterm-seat-<hash>` (layered on top of `config.toml` without modifying `config.toml`; supported by `codex`, `codex resume`, and `codex fork`; removed by `cleanupAgentState`); each server one `-c mcp_servers.<name>={url, bearer_token_env_var, env_http_headers, http_headers}`; with `replace: true` (see Caller name precedence), a same-name http user server is merged key by key and a same-name stdio user server (`codexUserStdioServers` reads `[mcp_servers.NAME]` tables with `command` in `<codex_home>/config.toml` at every start) is taken over for the seat as `-c mcp_servers.<name>={command=<node>, args=[dist/mcp-http-bridge.js, url, --bearer-env/--env-header/--header ...], env_vars=[the header env names], enabled=true, disabled_tools=[]}`: Aiterm's stdio relay (`src/mcp-http-bridge.ts`) forwards every message to the seat's http server with the seat's headers, so the tool names stay `<name>`; the user's other keys of that table (env, cwd, timeouts, enabled_tools) still apply and config.toml is never written (0.70.10; before, `CODEX_MCP_SERVER_CONFLICT`). A stdio caller entry with `replace: true` over a user stdio table runs as given plus `cwd=<seat cwd>` (a stale user `cwd` cannot break it; the user's other `env` keys, timeouts and `enabled_tools` still apply). Over a user **http** table it cannot (`command` + `url` is refused by Codex): the user's server stays, the name is listed in `caller_mcp.dropped` and the seat launches; argv building skips it again if `config.toml` changed afterwards (`codexUserServers`). **Grok**: caller text appended to the one `--rules` value after Aiterm's lineage text (64 KiB max); servers go to a per-seat agent file `<seat>.grok-caller-agent.md` passed as `--agent <path>`: YAML frontmatter `name`, `description`, `mcpServers:` as a list of `{name, type: http, url, headers, bearer_token_env_var}` with an empty body (the default agent's prompt and tools stay; a map keyed by name would silently drop the file). Grok does not expand `${VAR}` in headers: `Bearer ${NAME}` becomes `bearer_token_env_var: NAME`, any other `${NAME}` header is resolved by Aiterm from the seat env into a literal in the 0600 file, literals stay. With `replace: true` a same-name user server is replaced for the seat (agent file wins). **Cursor**: no instruction channel, so the caller text joins Aiterm's first-prompt block (lineage block, blank line, caller text, blank line, the prompt), which also covers a promptless seat's first dispatch; servers go to a per-seat plugin folder `<seat>.cursor-plugin/aiterm-caller/` (`.cursor-plugin/plugin.json` and `mcp.json` `{"mcpServers": {name: {url, headers}}}` with `${env:NAME}` references, no secret value in the file) passed as `--plugin-dir`; the existing `--force --approve-mcps --trust` stay. Cursor runs a plugin server as `plugin-aiterm-caller-<name>` beside a same-name user server (no override). **Antigravity**: the seat folder `<seat>.antigravity-caller/` (0700) is passed as `--add-dir <seat folder>`, and the existing `--settings` JSON gains `trustedWorkspaces: [cwd, seat folder]` so no trust prompt writes `settings.json`. Servers go to `.agents/mcp_config.json` there (`{"mcpServers": {name: {serverUrl, headers}}}`, every `${NAME}` resolved to its literal because agy does not expand them, 0600); with `replace: true` a same-name user server is overridden. Instructions go to `.agents/rules/aiterm.md` (and `aiterm-2.md`, ... when exceeding Antigravity's 24,000-byte per-rule-file cap; stale overflow files are removed) there (0600), each prefixed with `---\ntrigger: always_on\n---\n\n`. agy 1.5.8 loads an always-on workspace rule from an `--add-dir` folder into the system prompt (lab 2026-11-14 container: a marker only in that file was answered with no tool step; without the `trigger` frontmatter the file is skipped, also in the cwd). So the text is in every turn from the start, prompt or not, and the prompt is sent as given (0.70.56; 0.70.9-0.70.55 prefixed the first prompt, or a promptless seat's first dispatch, because the rules route was not confirmed: quota) |
| Caller name precedence (0.70.62) | `src/core.ts` `openAgentWithInitialPrompt` → `src/harnesses/caller-mcp.ts` `splitCallerServers` with each harness's own-name reader (`claudeOwnMcpNames`, `tomlMcpServerNames` for Codex and Grok, `antigravityOwnMcpNames`) → the `write*CallerFiles` → metadata `caller_mcp` → `src/index.ts` `launchAgent` receipt `caller_mcp` | A caller server never replaces a server the seat's own harness config already defines under the same name, unless that caller entry says `replace: true` (a boolean; anything else is an input refusal). Without it the caller entry is dropped from the seat's caller file and the seat still launches (no refusal). Own config read at launch, on the machine that runs the seat: Claude user scope (`$CLAUDE_CONFIG_DIR/.claude.json`, else `~/.claude.json`, top-level `mcpServers`), local scope (`projects[<cwd>].mcpServers` in the same file) and project scope (`<cwd>/.mcp.json`); Codex `<codex_home>/config.toml` `[mcp_servers.NAME]`; Grok `<grok_home>/config.toml` `[mcp_servers.NAME]`; Antigravity `~/.gemini/config/mcp_config.json` and `<cwd>/.agents/mcp_config.json`. Cursor runs a caller server as `plugin-aiterm-caller-<name>` beside a same-name user server, so nothing is dropped or replaced there. A Codex stdio entry over a user http server is dropped even with `replace: true`. Unreadable or missing own config = no own names. The launch receipt carries `caller_mcp: {dropped: string[], replaced: string[]}` whenever `mcp_config` was given (`replaced` = `replace: true` entries whose name the own config defines). A resume follows "Resume and caller servers" below. A terminal below 0.70.62 gets the config without `replace` keys and keeps its old precedence (caller replaces), and its receipt has no `caller_mcp` |
| Post-launch command (0.70.100, a532b1) | `src/index.ts` `agent_launch` `post_launch` -> `launchAgent` (after `openAgentWithInitialPrompt` returns for a fresh launch and a resume, and on `AgentLaunchPromptError`) -> `src/post-launch.ts` `runPostLaunch` | One caller-given command `{command: string[]}` (1-16 args, no NUL, <= 24 KiB in all; no shell; `node` as argv[0] = `liveNodeExecutable()`) run by the Aiterm that created the native seat (a terminal-bound launch: the terminal's, never the container's), in the seat's own user and cwd, 10 s limit (the hook's process group is killed; a program that must outlive it detaches itself), never fails the launch. Not persisted: the caller sends it on every launch and resume. Environment = this process's environment minus `AITERM_AGENT_*` plus `AITERM_SESSION_ID`, `AITERM_HOOK_EVENT` (launch/resume), `AITERM_SEAT_FORWARD_PORT` (only when the container Aiterm put it on the private line), `AITERM_SESSION_ALIVE` (JSON argv of `aiterm-session-alive <session> --tmpdir <the launching Aiterm's temp base>`: the multiplexer's socket (POSIX) or server namespace (Windows psmux `-L`) is derived from that base, so the answer must not depend on the environment of whoever runs the argv; a Windows door started without TEMP/TMP asked another namespace and got 1 for a live seat, fox 2026-11-23, 0.70.100) and exactly the private-line values this launch consumed (`env_vars` names, `${NAME}` header references): the set the seat itself gets, never argv, never logged or written. Result: additive `post_launch {status: ok/failed/timeout, exit_code}`; failure also one stderr line |
| Seat forward port (0.70.191, remote-terminal.md R33) | `src/core.ts` `seatForwardEntries` (fresh launch) / `resumeAgentInLock` (resume) | A launch or resume whose process got `AITERM_SEAT_FORWARD_PORT` on the private env line sets it in the seat's environment for every harness. It is not part of the resume recipe unless the caller listed the name in `env_vars`; then the recipe takes the new value |
| Seat role (0.70.134) | `src/index.ts` `agent_launch` `seat_role` → `src/core.ts` `openAgentWithInitialPrompt` / `resumeAgentInLock` → `AgentMetadata.seat_role` → `src/agent-shared.ts` `subagentInstruction` | Optional `seat_role: "delegated" | "resident"` (default `"delegated"`). Standalone callers omit it and keep the exact existing depth-1 subagent instruction. Top-level host-managed resident seats (`parent_session_id === "host-root"` and `delegation_depth === 1`) pass `seat_role: "resident"`: technical lineage (`agent_role`, `parent_session_id`, `delegation_depth`, `lineage`, `AITERM_AGENT_*` env), `launch_id`, `CLAUDE_DELIVERY_NOTES`, anti-self-replication guard, and resume/checkpoint identity all stay unchanged, while `subagentInstruction` omits `"あなたはaitermから起動されたsub-agentであり、root agentではありません。"` and `"任務の所有権を保ち、結果を親へ返してください。"` and defers reporting/handoff ownership to the caller's `append_system_prompt`. Applied consistently across all harnesses that call `subagentInstruction` (including `antigravity-hook.ts` `SessionStart` for official `agy acp`). Persisted across resume (and upgrades an older `host-root`/depth-1 seat when passed on resume). Passing `seat_role: "resident"` from a nested delegated seat (`delegation_depth >= 2` or `parent_session_id !== "host-root"`) is refused as an input refusal before launch; real nested children spawned from a resident seat always inherit `AITERM_AGENT_*` and receive the full delegated subagent instruction. On remote/terminal launches, `seat_role: "resident"` requires Aiterm `0.70.134` (`REMOTE_AITERM_TOO_OLD`) and routes through `agent_launch`. |
| Input refusal (0.70.7) | `src/index.ts` `agent_launch` / `launchAgent` → `src/errors.ts` `launchInputRefusal` → `src/terminal-launch-error.ts` `launchNotStartedMeta` | A refusal decided from the arguments alone, before any native or process exists, for every harness (caller field shapes a harness cannot express, a `${NAME}` without a value, `write_scope` on claude-code, promptless `require_existing_resume`), answers `AGENT_LAUNCH_NOT_STARTED: <reason>` with `_meta["aiterm/launch_error"]` `{harness, code, phase: "input", effect: "not_started", session_created: false, action}`. `native_create` stays the phase of the rolled-back native creation |
| Fork with project write-ban (ADR 0140) | `src/index.ts` `launchAgent` → `src/core.ts` `resolveForkSource` → `src/write-ban.ts` `probeWriteBan` / `writeBanPrefix` | `fork_from` (claude-code, codex-cli) needs a prompt and no write_scope. Reads the main seat metadata and its saved conversation; a closed main (no metadata) is read from `<seat>.fork-source.json`, which `cleanupAgentState` writes from the metadata before removing it (kind, cwd, vendor_session_id, claude_home or Codex rollout path; 0600; kept per seat name, overwritten by the next close, files older than 30 days removed at write), and is never woken (`FORK_SOURCE_UNAVAILABLE` when neither exists or the conversation file is gone), takes the main's cwd/root, proves the write-ban on this OS (`READONLY_UNENFORCEABLE`: no Landlock, no bundled helper for this OS/CPU, no sandbox-exec, folder ACL not writable) and stores `fork_of` {main ids, write_ban, Codex first_input}. Launch line = write-ban prefix (Linux bundled static `native/write-ban/linux-<arch>/aiterm-write-ban <cwd> --`, Windows `native/write-ban/win32-x64/aiterm-write-ban.exe <cwd> --` with npm shims run through `pwsh -File`, macOS `sandbox-exec -p`) + CLI argv; Claude adds `--resume <main> --fork-session`, Codex runs `codex fork <main>`. Resume keeps fork_of and the prefix, drops the fork pair. Env adds `THROUGHLINE_SESSION_KIND=fork`, `THROUGHLINE_PARENT_SESSION_ID`, `THROUGHLINE_FORK_ID`. Codex binding/stop identity: forked_from_id = main + first input. Receipt adds `fork_of`. Every `FORK_*` / `READONLY_UNENFORCEABLE` refusal carries `_meta["aiterm/error_code"]` (R19) on local, remote and terminal launches; remote/terminal Aiterm below 0.70.6 → `REMOTE_AITERM_TOO_OLD`; forks to terminals go through agent_launch |
| 起動前・既席判断 | `src/core.ts` [openAgentWithInitialPrompt](../../src/core.ts#L7776)、[openAgent](../../src/core.ts#L7438) | session/既metadata/休止状態を調べ、新規作成と復帰を分岐。世代・停止・取消・cleanup条件はlifecycle-state-ownershipへ接続 |
| native作成 | `src/core.ts` [openSessionInternal](../../src/core.ts#L887) → `src/tmux-runtime.ts:646` `tmuxNewSession` → `captureNativeSessionReceipt` | shell/env構成とnative receipt。tmux/psmuxへの副作用。managed Claude/Codexは作成callbackへ戻る |
| Setup rollback ownership | `core.openSessionInternal` → `tmux-runtime.withNativeSessionSetupRollback` / `captureNativeSessionReceipt` | Managed Claude/Codex (fresh and resume): a random initial window name is installed by native creation. The exact receipt is retained before the birth callback; a tuple-and-marker conditional transfers the marker to a session-local option and restores the window name/automatic rename. Any setup throw through environment registration, log or offset writes closes only that created native through tuple + marker. No OS birth read is needed for this narrow rollback; normal input and publication still require it. A same-name replacement and its files remain untouched. The result is decided by one complete listing after the close: name absent -> fresh launch answers `AGENT_LAUNCH_NOT_STARTED` (R18 not-started, `core.freshLaunchFailure`); created native still listed or listing unavailable -> `creation_rollback_unconfirmed`. After setup, the creation handle (target + token) is kept for the launch: a failure before the launch command is submitted (identity refusal `input: "not_sent"`) closes exactly that native by tuple + marker, outside the creation frame and without a birth read (`tmux-runtime.createdNativeRollback`). Without a prompt, typing the control-free launch line is not input issuance (`withUnsubmittedInput`); issuance starts when Enter runs unrefused. Name proven absent → launch records removed and `AGENT_LAUNCH_NOT_STARTED`; still listed or unlisted → metadata kept, `UNCONFIRMED`. Such a refusal is not a vendor launcher failure and is not recorded. A normal send (`pty_send`, prompt delivery, a launch with a prompt) still counts from the first paste. |
| Birth identity | `src/core.ts` created callback → `src/process-start.ts` `processStartIdentities` / `processStartIdentity` | Read OS birth identities for server/pane PIDs. Windows runs the bundled `native/process-start/win32-{x64,arm64}/aiterm-process-start.exe` (`GetProcessTimes`, the same ticks as .NET `StartTime`; an exited process is `missing_pid`, access denied `code=EACCES`). One read allows 10000 ms (that helper, and `/bin/ps` elsewhere; Linux reads `/proc`); an explicit caller budget wins. Missing identities remain null and creation refuses with `AGENT_RESUME_UNCONFIRMED`; `readProcessStarts` also returns why, which the refusal names as `native_reason=creation_process_start_unreadable(<detail>)` (resume: `resume_process_start_unreadable`; token table in [native-runtime.md](native-runtime.md)). No retries or cached identities. |
| Created-target verification | `src/core.ts` `verifyCreatedNative` | Check session/pane routing first, then birth identities. A missing birth identity reports an identity-read failure (`native_reason=sessions_list_unreadable` / `display_message_incomplete` / `display_message_failed` / `process_start_unreadable`); a known routing/birth mismatch reports replacement. Both refuse the current operation before input or cleanup can address an unproven target. A later operation reads identities afresh and succeeds if the original target is readable again; no persistent blocked state. |
| CLI起動行 | `src/core.ts` [openAgent](../../src/core.ts#L7438) 内create/send | native本人性を確認した後にmetadataや起動行を進める。元のHOME/vendor設定を使う。入力・設定の失敗と返却はlifecycle/設定/観測の各詳細に接続。Windows paneへはPowerShell起動command全体（`windowsAgentLaunchLine`、数KB）を打たない: launch stateの0600 file `<session>.<launch_id>.agent.json.launch.ps1`（UTF-8、内容は従来の全行と同一）へ書き、`windowsLaunchIndirection`の短い1行（`$aitermLaunch=[IO.File]::ReadAllText(f); Remove-Item f; Invoke-Expression $aitermLaunch`）だけを打つ（psmux workerは256byteごとに300ms drainするため全行は約6秒かかった）。try/finallyのexit追跡は file 内に不変。`agentLaunchLines`（readinessの`launchLine`）には画面に出る短い行を保持。env値はpaneの履歴に出ない。fileは読込側が消し、読まれなければ`cleanupAgentState`が`.launch.ps1`で消す。POSIXは不変。WindowsでCLIがnpmの`.cmd` shim（`"%dp0%\...\x.exe" %*`）の時、`windowsAgentArgv`はshimの`.exe`を直接起動する（cmd.exeの`%*`は最初の改行で引数を切り、複数行の`--append-system-prompt`以降の`--mcp-config`/`--model`/`--effort`が落ちた。fox 2026-11-11、0.70.19）。席の起動ではsession作成（`openSession`）へenv_varsを渡さない: 値は起動行（POSIX 0600 launch-env、Windows 0600 `.launch.ps1`）だけが運び、multiplexerのargv（`new-session -e`、psmux serverのcommand line）に載らない（0.70.19） |
| 起動準備・復帰準備 | `src/core.ts` [prepareAgentInput](../../src/core.ts#L4790)、[resumeAgentInLock](../../src/core.ts#L6602) | TUIの状態とnative harness生存を照合。paneが生きて画面がreadyで、harness processだけが解決できない時（process表を読めない等、`native_pane_process_unresolved`）は不明として受け、blockedにしない（b740c850）。復帰Codexのbusyを受けるにはnative running turnが必要。復帰Claudeは自分のSessionStart hookが起こしたturn（画面がbusyで、nativeがbusyで生きている）を受ける（0.70.80、a469e）。受けた時のstartupは `{ready, turn_running}`、本文は送らずturnは止めない。fast復帰も同じく受け、/fastは作業中の番へ打たない（差し込みになる）ので戻さず、結果は fast:false と fast_error=FAST_MODE_UNCONFIRMED（0.70.81、a469f）。入力欄が空いた復帰は従来どおりfastを戻す |
| Startup blocked refusal (0.70.36) | `src/core.ts` `startupBlockedRefusal` (fresh launch: promptless `trust_project` path and the initial prompt path) → `src/errors.ts` `launchStartupBlocked` → `terminal-launch-error.ts` `launchNotStartedMeta` | When `prepareAgentInput` ends `blocked` (an onboarding/first-run screen, an unknown dialog, a dialog Aiterm does not answer) before any prompt byte, the launch closes the pane it created and refuses. A screen Aiterm does not answer (no startup action) is watched until the ready budget ends and the launch goes on if it leaves by itself (0.70.55, Centi train W F2: agy drew its login screen for 3 s right after a login, then went on, but the launch had closed the seat at once); Claude's first-run steps (`vendor_onboarding_required`) never leave without the account owner and still refuse at once. A screen Aiterm already answered is waited out the same way: the next sample after a key can still be the old frame (agy redraws later), so it is not a refusal by itself (0.70.56, Kiro rabbit-linux: agy's `esc to dismiss` notice on the first start after its self-update, one Escape, refused 0.84 s later). agy's dismissible notice (`antigravity_notice`, Escape) is answered again while it stays, at most once per `AGENT_STARTUP_NOTICE_RESEND_MS` (1 s); other answered screens are not re-keyed. The refusal: `AGENT_STARTUP_BLOCKED: ... reason=<observation reason>`, `_meta["aiterm/launch_error"]` `{code: AGENT_STARTUP_BLOCKED, phase: "input", effect: "not_started", session_created: false, action}` (action: the reason's hint, e.g. Claude's first-run steps). Never `startup.ready` on such a screen. If the close fails, the old refusal with the seat left (`AgentLaunchPromptError`, startup blocked) is returned instead. All five harnesses (shared path). A resume and a promptless launch without `trust_project`/fast (startup `not_checked`) are unchanged |
| Claude composer (0.70.36) | `harnesses/claude.ts` `claudeTuiReady` | The lowest `❯` row is the composer unless it is a known dialog choice: a numbered or checkbox menu row, `Enable selected`, `No, exit`, `Yes, I trust this folder`, (0.70.36) `Yes, I accept` of the Bypass Permissions warning, which draws its choices without an index, and (0.70.38) the first-run theme choices, which 2.1.322 also draws without an index (`❯ ✔ Dark mode`; Aiterm answers that screen with Enter as before). (a442c) Code Mode's first-start confirm (`CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1`, 2.1.327) draws two unnumbered choices, the cursor first on `❯ No, start without it`, then `Yes, turn on Code Mode`, and the foot `Enter to confirm · Esc to start without it`; `claudeLiveSelectMenu` counts those two rows, so `claudePaneObservation` reads it `blocked / unknown_dialog` (never `composer_ready`), `pty_send` refuses `CLAUDE_SELECT_MENU_OPEN` before typing, and the launch watches it like any dialog Aiterm does not answer (S3→S6). Aiterm answers it only on a launch whose caller passed `settings_env` `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1` (a442h, the row below: `claudeStartupAction` returns `code_mode_enabled`, answered once like the trust prompt); otherwise it never answers, and the caller sends Down+Enter (turn on) or Enter/Esc (start without). shortcut: any other dialog with an unknown unnumbered choice and no `Enter to …` foot still reads as ready; the launch refusal above does not catch that case. Requiring the rule-framed composer would close it but needs every test fixture redrawn |
| Claude machine harness（0.70.85、a471、ADR 0144） | `src/index.ts` `agent_launch`の`harness: claude-machine` → `core.ts` `refuseCallerInput`・`prepareAgentLaunch`（metadata `claude_harness`）・`resumeAgentInLock`（`recipeWithHarness`）→ `harnesses/claude-machine.ts` `claudeMachineAgentArgv` → 席の中の `claude-machine-host` | `harness: "claude-machine"` の席は、paneでTUIの代わりに `claude-machine-host` が `claude -p` stream-jsonを持つ。休止席のwakeは名指しのharnessか保存したrecipeの`harness`で同じ会話を再開（両方向）。`REMOTE_AITERM_TOO_OLD`（別端末0.70.85未満）と`AGENT_MACHINE_UNAVAILABLE`（席を残さない）で断る。出力はデータ（`stream_read`・`stream_send`、[契約](claude-machine-stream.md)）。詳細: [claude-machine-host](claude-machine-host.md) |
| Claude settings_env（0.70.76、a442f） | `src/index.ts` `agent_launch` / `claude_agent`の`settings_env` → `src/settings-env.ts` `checkSettingsEnv` → `src/core.ts` `openAgentWithInitialPrompt`（`refuseCallerInput`）→ `prepareAgentLaunch` → `src/harnesses/claude.ts` `createClaudeCorrelationSettings` → `claude-settings.json`の`env` ／ 再開: `agent-lifecycle.ts` 再開の手順の`settings_env` → `core.ts`のClaude再開が`createClaudeAgentMetadata`へ同じ値を渡す | claude-codeの席だけ。呼び手が名前と**値**を渡す（`env_vars`は名前だけを呼び手のprocessから読む）。値は席ごとの`--settings`の`env`へ入り、どの機械・どのOSでも同じ経路（遠隔は引数として遠隔のAitermへ渡る。遠隔が古ければ`REMOTE_AITERM_TOO_OLD`）。省略時は`env`ブロックを書かない（ほかの呼び手は変わらない）。名前は`[A-Za-z_][A-Za-z0-9_]*`で32個まで、値は4096字まで・NUL無し。秘密らしい名前（`TOKEN`・`KEY`・`SECRET`・`PASSWORD`・`CREDENTIAL`・`AUTH`で終わる）と`AITERM_`始まり・`CLAUDE_CONFIG_DIR`は`AGENT_LAUNCH_NOT_STARTED`で断る（秘密は`env_vars`の名前渡し）。休止・再開・失敗復旧でも、再開の手順の`settings_env`から同じ値を入れ直すので、Code Modeの会話はCode Mode有効のまま再開する。ほかのharnessに付けると入力の拒否 |
| Code Modeの確認への答え（0.70.77、a442h） | `core.ts` `prepareAgentInput` → `harnesses/claude.ts` `claudeStartupAction(screen, trustProject, answerCodeMode)` → `settings-env.ts` `wantsCodeMode` | 起動の呼び手が`settings_env`に`CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1`を渡した時だけ（再開の手順の`settings_env`から読む）、画面が`claudeCodeModeConfirm`（番号の無い2行`No, start without it`・`Yes, turn on Code Mode`と足元`Enter to confirm · …`の全部）と読めた時に限り、選択を`Yes, turn on Code Mode`へ動かし（今`❯`がYesならEnterだけ。Downは選択が動いたのを読んでから、Enterはその後）、Claude Codeの再起動を待って入力待ちを返す（S1→S2→S0→S5）。選択が動かない・別の画面なら鍵を送らず、今までどおりS3→S6。呼び手が`settings_env`を渡さない起動、それ以外のdialogは変わらない。起動のpromptも`trust_project`も無い（`startup: not_checked`）起動は画面を読まないので答えない |
| 起動時の設定の記録（a442e） | `core.ts` `waitAgentTuiReady`（ready） → `recordStartedSettings` → `src/started-settings.ts` `claudeBannerSettings` / `harnesses/codex.ts` `codexWorkingResumeConfiguration` → `agent-lifecycle.ts` `writeAgentResumeTemplate` | modelとeffortを省いた（`''`）Claude Code・Codexの席が最初に入力待ちになった時、実際に始まったmodelとeffortを読んで`meta.model`と再開の手順を埋める（`model-configuration.md`）。読めなければ書かない。Grok・Cursorは再開の手順を持たない |
| 遅い観測の安定確認 | `agent-screen-observation.waitAgentTuiReadyImpl` | 連続11観測、または2回以上の連続idleが既定5秒を隔てて成立。観測完了時刻を使い、途中non-idle/settled取消で起点をリセット。既存期限とnative作用直前の照合は維持 |
| 本文入力 | `src/core.ts` [submitAgentComposerText](../../src/core.ts#L4692) | paste、Cursorの表示確認または既delay、Enterの順。admission/checkInput/beforePasteを維持 |
| 開始確認・結果 | `dispatchAgentTurnInLock` / [openAgentWithInitialPrompt](../../src/core.ts#L7776) → `index.ts` | submit残存・turn開始・未確認を区別。本文を書いた事とturnの完了は異なる |
| 後続観測 | `index.ts` `pty_observe` → `core.observeSession` | current launch/exists/native identityを読む。起動receiptの欠測を過去へ補完しない |

基準CI `41397057670` Windowsでは `process-start.test.mjs` の自身の出生本人性がnullになり、初期native作成callbackで拒否する多数のcase、argv fixture期限・PTY入力/出力の失敗を観測した。これは故障箇所の候補位置であり、原因を確定したものではない。元ログと5snapshot/24filesは `integrations/papillon-resume-20261102/publication/` に保全済み。基準のまま修理を混ぜず、停止・取消・作成後cleanupとresumeの例外順序は下記詳細へ接続した。

## Resume and caller servers

Claude and Codex resume with the **saved** server set (`mergeResumeCallerServers`); `mcp_config` on the resume only updates it (a terminal's forward port P may have changed). Each name:

| saved file | resume `mcp_config` | result | receipt `caller_mcp` |
|---|---|---|---|
| has it | has it | saved name, the caller's new definition | |
| has it | lacks it | saved definition kept | |
| has it, referencing `${AITERM_MCP_HEADER_n}` | lacks it | `AGENT_RESUME_CONFLICT` (this resume numbers forwarded headers anew) | |
| lacks it | has it | not added; the seat resumes | listed in `dropped` |
| dropped at launch | any | stays dropped | listed in `dropped` |
| any | omitted | saved set unchanged | |

A Codex stdio definition over a user http server is dropped here too. The `env_vars` equality check of the resume is unchanged. `antigravity-machine` replaces the caller-owned set with an explicit `mcp_config` ([adapter](antigravity-machine-adapter.md)). `grok-machine` and `cursor-machine` resume with the saved set and ignore `mcp_config`. Seats launched with a stdio server must not be resumed by an Aiterm below 0.70.193 (no downgrade).

## Pre-approved caller servers (`approve`, Codex)

Since 0.70.221 (`CALLER_APPROVE_MINIMUM_VERSION`).

**Cause.** codex-cli 0.180.0 with `approval_policy=never` and a sandbox other than `danger-full-access` refuses an MCP tool call that needs approval ("MCP tool call requires approval, but approval policy is never"). With `mcp_servers.<name>.default_tools_approval_mode="approve"` the same call runs (reproduced by the BellTeam side with a stdio probe server). Aiterm writes the caller's server tables and gives the caller no way to say this.

**Contract.** A server in `mcp_config` may carry `approve: true`:

`{"mcpServers": {"bellteam": {"url": "...", "headers": {...}, "approve": true}}}`

| Case | Result |
|---|---|
| `approve: true`, `codex-cli` or `codex-machine`, http or stdio | the server's `-c mcp_servers.<name>={...}` also carries `default_tools_approval_mode="approve"`, in all three table forms of `codexMcpOverrides` (http, stdio, relay over a user stdio server) |
| omitted or `false` | nothing written, as today |
| not a boolean | input refusal (`CODEX_MCP_CONFIG_UNSUPPORTED`) |
| `approve` present on any other harness, Claude included | input refusal before the seat starts |
| `approve: true` with `write_scope: "read-only"` (launch, or resume of such a seat) | input refusal, as `auto_approve`: the receipt would otherwise claim `enforced_read_only` over unprompted write tools |
| entry dropped because the user's config defines the name | dropped whole; the user's server keeps the user's approval setting |
| user's server replaced (`replace: true`) | approved; a per-tool `tools.<tool>.approval_mode` in the user's table still wins (Codex reads it first) |
| resume | the saved caller file carries it; a resume `mcp_config` entry for a saved name replaces the whole entry, so an older seat gains it there and an entry without `approve` removes it |
| fork | the fork's own `mcp_config`, same path; the folder write ban is unchanged |
| `terminal` / `remote` below the release that adds it | `REMOTE_AITERM_TOO_OLD` before anything is sent; never stripped silently |

**Unchanged.** Sandbox, `approval_policy`, approval of commands and file edits, the user's `config.toml` and the user's own servers.

**Why not `auto_approve: true`.** On the ACP harnesses it means every native tool permission. Here only the named servers are approved. `codex-machine` also reports `effective.auto_approve` from `approval_policy=never`, so the same word would have two meanings on one seat.

**Known limit.** The approval belongs to the launch. Changing a live `codex-machine` seat's `approvalPolicy` to `on-request` does not make the approved servers ask; that takes a resume whose entry has no `approve`.

**Data flow.** `agent_launch.mcp_config` → `parseCallerMcp` (reads and checks the key) → `<session>.codex-caller-mcp.json` (0600) → `codexMcpOverrides` → `-c` of the TUI argv, which `codexMachineAgentArgv` reuses for the app-server. No new state and no new file: the key lives in the saved entry. An Aiterm below this release refuses a saved file that has the key (no downgrade, as for stdio servers).

### Approve key: function diagram

```mermaid
flowchart LR
  AL["index.ts agent_launch"] --> LR["index.ts launchRemoteAgent"]
  AL --> RC["core.ts refuseCallerInput"]
  LR --> CK["caller-mcp.ts checkCallerApprove"]
  RC --> CK
  RS["core.ts resume of a hibernated seat"] --> CK
  RC --> CX["codex.ts codexMcpOverrides"]
  CX --> PM["caller-mcp.ts parseCallerMcp"]
```

### Approve key: data flow

```mermaid
flowchart LR
  MC["mcp_config entry approve"] --> CK["checkCallerApprove"]
  CK -->|remote| VR["version requirement, then the terminal's agent_launch"]
  CK -->|local| SF["session.codex-caller-mcp.json 0600"]
  SF --> OV["codexMcpOverrides: default_tools_approval_mode"]
  OV --> TUI["codex TUI argv and app-server argv"]
```

### Approve key: states

```mermaid
stateDiagram-v2
  [*] --> checked: arguments read
  checked --> refused: other harness, not boolean, read-only, terminal too old
  checked --> saved: entry kept in the caller file
  saved --> saved: resume with the entry replaced or unchanged
  saved --> [*]: seat closed
```

## 起動の途中の画面の状態遷移（`prepareAgentInput`、0.70.55・0.70.56）

起動からpromptの1文字目までに、席の画面が取りうる状態と移り方。読むのは `waitAgentTuiReady`（画面の見本を取る）と `agentPaneObservation`（`state`・`reason`）、答えるのは各CLIの `*StartupAction`（`codex`・`claude`・`grok`・`antigravity`）。見本の間隔は `AGENT_TUI_READY_POLL_MS`（500 ms）、待ち時間は `ready_timeout`（既定30秒、`deadline`）。

| 状態 | 入る条件 | 出る先（条件） |
| --- | --- | --- |
| SB 起動shell待ち（Windows） | 起動行を打ったが、paneのPowerShellがまだ実行していない（`.launch.ps1` が残っている） | S0（shellが起動行を実行してfileを消した、または打ってから30秒たった）。この待ちは `ready_timeout` に数えない。`ready_timeout: 0` は待たない |
| S0 見本待ち | 起動直後、または鍵を送った後 | S5 入力欄が空いた（`ready` / Codexの`steer`）／S1 答えのある画面／S3 答えの無い・答え済みの画面／S4 Claudeの初回案内／S6 待ち時間切れ |
| S1 答えのある画面（未回答） | `*StartupAction` が答え（鍵）を返し、その種類にまだ答えていない | S2（鍵を送る。`answeredAt[kind]` に時刻） |
| S2 答えた直後 | 鍵を送った（選ぶ行のある答えは行が動いたのを確かめてから決める鍵） | S0（同じ見本の取り直し。描き直し前の古い画面が出ることがある） |
| S3 待ち切る画面 | `state=blocked` で、答えが無いか、その種類に答え済み（agyのお知らせは1秒たっていない） | S0（500 ms 後に見本を取り直す。画面が自分で消えれば S5）／S1（agyのお知らせ `antigravity_notice` が残り、前の Esc から `AGENT_STARTUP_NOTICE_RESEND_MS` = 1秒たった：Esc を押し直す）／S6 待ち時間切れ |
| S4 持ち主が進める画面 | `reason=vendor_onboarding_required`（Claudeの初回案内・規約） | S6 すぐ（持ち主が端末で進めない限り消えない） |
| S5 入力できる | 入力欄が空き、native harnessが生きていて idle | promptを送る、またはpromptなしの起動を `startup.ready` で返す |
| S6 断る | S3 のまま待ち時間が切れた、S4、または答えの無い・blockedでない画面 | `startupBlockedRefusal`：自分で作った席を閉じ、`AGENT_STARTUP_BLOCKED reason=<観察の理由>`（席は残らない） |

### 機能図：起動の途中の画面

```mermaid
flowchart LR
  prepare["prepareAgentInput"] --> shell["awaitLaunchShell\nWindowsの起動shell待ち"]
  prepare --> wait["waitAgentTuiReady\n画面の見本"]
  wait --> observe["agentPaneObservation\nstate / reason"]
  prepare --> action["harness の *StartupAction\n画面の認識と答えの鍵"]
  action --> send["鍵を送る"]
  prepare --> refuse["startupBlockedRefusal"]
```

### データの流れ：起動の途中の画面

```mermaid
flowchart LR
  launchFile[(".launch.ps1 の有無")] --> shell["awaitLaunchShell"]
  pane[(pane の画面)] --> wait["waitAgentTuiReady"]
  wait --> action["*StartupAction(screen, trust_project)"]
  action -->|鍵| pane
  wait -->|reason| result["startup.ready または AGENT_STARTUP_BLOCKED"]
  result --> caller["agent_launch の呼び手"]
```

### 状態の図：起動の途中の画面

```mermaid
stateDiagram-v2
  [*] --> SB: Windowsの起動
  [*] --> S0
  SB: SB 起動shell待ち
  SB --> S0
  S0: S0 見本待ち
  S1: S1 答えのある画面
  S2: S2 答えた直後
  S3: S3 待ち切る画面
  S4: S4 持ち主が進める画面
  S5: S5 入力できる
  S6: S6 断る
  S0 --> S5
  S0 --> S1
  S0 --> S3
  S0 --> S4
  S0 --> S6
  S1 --> S2
  S2 --> S0
  S3 --> S0
  S3 --> S1
  S3 --> S6
  S4 --> S6
  S5 --> [*]
  S6 --> [*]
```

断る（S6）が守る物：呼び手のpromptを、CLIの確かめ・選ぶ画面へ打たないこと（打てば、その画面の選択として読まれる）。S6 へは待ち時間の分だけ待ってから入り、その間に画面が自分で消えれば S3 → S0 → S5 と自分で抜ける。0.70.55 までは S2 の直後の古い画面（答え済み）で S6 へ直行していた（キロ氏 rabbit-linux：agyの自己更新後の最初の起動のお知らせ、Esc 1回、0.84秒後に閉じた）。


06:35工程の詳細は [状態所有・途中失敗・取消・cleanup](lifecycle-state-ownership.md)、[関数と静的caller/test参照](source-index.md)へ追加した。初期native本人性取得と、その後のmetadata/CLI起動行のcatchは別の位置にあり、同じcleanupが必ず走ると説明しない。

R1-C候補は公開済みfailedかつnative不在のCodexへ新出生のnativeを作り、同vendor IDを再開する。元failedをhibernatedへ変更せず、正規recovery-originとfresh root floorを既resume作成へ渡す。詳細/返却/unknown/cleanupは[lifecycle正本](lifecycle-state-ownership.md)へ接続する。生きている同名別nativeの採用や旧本文の再送は行わない。
