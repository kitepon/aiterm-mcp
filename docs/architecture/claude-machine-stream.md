# Claude machine seat: the stream as data (a471, ruling 13)

> 契約（0.70.84、実装済み）。オーナー 2026-11-20 20:0x JST の裁き: machine席の出力は**データ**で渡し、画面に描いて読み戻さない。`claude -p` のstream-json行は、そのまま公開toolで呼び手へ届き、入力もデータで入る。busy／idle／blockedはstreamの事象から決める。native session（tmux／psmux）は全OSで、processとそのpipeを持つだけ。実装前に BellTeam execution（キロ氏）・conversation（N102）と合意する。

## 機能図（誰が何をするか）

| 部品 | 責務 | 読む／書くもの |
| --- | --- | --- |
| claude（無改造） | `claude -p --input-format stream-json --output-format stream-json --verbose --include-hook-events --permission-prompt-tool stdio` | stdinのJSON行を読み、stdoutのJSON行を書く |
| host（`claude-machine-host`、席のpaneの中） | claudeをpipeで持つ。**解釈も描画もしない**。stdoutの1行を、そのままstream fileへ追記する。inbox fileの新しい行を、そのままclaudeのstdinへ書く。事象から状態を導き、state fileへ書く（下） | stream file（書）、inbox file（読）、state file（書） |
| native session | hostとclaudeのprocessの入れ物（Linux・Macはtmux、Windowsはpsmux）。module交換・launcher終了を越える。入出力の道ではない | — |
| Aiterm MCP（公開tool） | stream file・state fileを読み、inbox fileへ追記する。検証は型の許可表だけ。既存の席のtool（pty_send・pty_observe・claude_approval・agent_stop・agent_configure）はmachine席でも同じ形で答え、内側でこのdata路を使う | 3つのfile |
| BellTeam execution（キロ氏） | stream_readで行を取り、stream_sendで答えを返す。中身は解釈せず、conversationへ運ぶ | 公開tool |
| BellTeam conversation（N102） | 行を保存・配信し、種類ごとの見せ方（言葉、道具の実行、質問のカード）を決め、利用者の答えを受ける | execution経由 |

## データの置き場（席の起動ごと、state root の `agents/`）

| file | 書く人 | 中身 |
| --- | --- | --- |
| `<session>.<launch>.claude-stream.jsonl` | host | claudeのstdoutの**1行＝1 JSON**を、改変せず追記（0600）。改行まで書けた行だけが読める |
| `<session>.<launch>.claude-input.jsonl` | Aiterm（stream_sendと既存の送信路） | claudeへ渡すJSON行。hostが先頭から順に1度だけ読み、そのままstdinへ書く |
| `<session>.<launch>.claude-machine-state.json` | host（原子的に置換） | `{schema:"aiterm.claude-machine-state.v1", state, reason, pending:[{request_id, subtype, tool_name}], input_bytes_consumed, last_result:{at, subtype, terminal_reason, is_error, user_message_uuids}, started_commands:[uuid], started?, applied:{model,effort,fast}|null, current?:{model,effort,permission_mode,plan_auto_approve?}, exited, at}` |

`started_commands` は直前の `result` より後に claude が `command_lifecycle` `started` で知らせた command の uuid、`last_result.user_message_uuids` はその `result` が覆った uuid（claude がその欄を出さない時は、直前の `result` より後に始まった uuid）。

新しい起動（resume・wake）は新しい `<launch>` のfileを作る。cursorは起動をまたがない。

## 公開tool（追加。terminal席の既存toolは変えない）

### `stream_read`

入力: `session_id`、`cursor`（省略＝この起動のstreamの先頭）、`max_lines`（既定200、上限1000）、`wait_ms`（既定0、上限30000。新しい行か状態の変化まで待つ）。

出力 `aiterm.stream-read.v1`:

```
{ session_id, launch_id,
  lines: string[],          // claudeのstdoutの行そのまま（JSON文字列。Aitermは解釈・再整形しない）。上限を超える行だけは下の「Answer size」
  current_launch_id: string, // 今の起動（`launch_id` はこの行の起動。前の起動のcursorなら違う）
  cursor: string,           // 次に渡す値（`<launch_id>:<byte offset>`、不透明）
  at_end: boolean,
  state: { state: "starting"|"idle"|"busy"|"blocked"|"exited", reason: string|null,
           pending: [{ request_id, subtype, tool_name|null }],
           effective?: { model: string|null, effort: string|null, mode: string|null, auto_approve: boolean, available_modes: string[] } } }
```

#### Answer size (0.70.198, all machine harnesses)

One MCP message must stay under 10 MiB (the SDK's receiver refuses more), and a stream line is JSON inside JSON, so its size in the answer is larger than in the file. One reader (`readStreamLines` in `claude-machine-stream.ts`) serves the Claude, Codex and ACP streams. `core.streamRead` passes it the limit, 10 MiB - 256 KiB as encoded in the answer. Readers inside the process (`claudeControlRequest`, `codexControlRequest`, `waitAcpControlReply`) pass no limit and always get the original lines.

| Next whole line, size as encoded in the answer | Answer | Cursor |
| --- | --- | --- |
| fits with the lines already taken | added unchanged | after the line |
| does not fit, other lines were taken | the answer ends before it, `at_end: false` | before the line |
| first line and alone over the limit | shortened: strings over 64 KiB are replaced by `[aiterm: <n> bytes omitted]`, longest first, only until the line fits; type, ids and all other values stay | after the line |
| the same, but a Claude `control_request`, not JSON, still over the limit, or any exception while decoding, parsing or shortening | `{"aiterm":"line_omitted","bytes":<n>,"stream_offset":<offset>}` | after the line |
| not whole yet (no newline) | nothing; the read waits as before | unchanged |

A `control_request` is never shortened: a caller answers "allow" with the input it read (`updatedInput`), so a shortened input would be written into the user's file. The request stays in `state.pending`.

This is the only case in which a returned line differs from the stdout line. The stream file keeps the original. Every whole line moves the cursor, so no line can stop a reader. Example: a Claude `Edit` puts the whole file into `tool_use_result.originalFile` (17.5 MB in one line, 2026-12-29).

A seat on a terminal with an older Aiterm has no limit at the source. Its oversized answer fails with `REMOTE_ANSWER_TOO_LARGE` ([remote-terminal](remote-terminal.md)), and a caller that asks again from the same cursor gets the same failure. Exit: the terminal's Aiterm reaches 0.70.198.

#### Interim words on `stream_read` (ADR 0071)

BellTeam reads the words of a running turn without an observation. A request that carries the `_meta` keys `pty_observe` accepts (`aiterm/caller`, `aiterm/interim_after`, `aiterm/interim_from`) gets `_meta["aiterm/interim_words"]` on the result, from the same reader (`interimWordsMeta`). Any other request is answered as before; schemas, `structuredContent` and the description are unchanged. The words belong to the seat's current launch and carry their own `launch_id` and `event_cursor`, also when `cursor` names the previous launch. No observation, process table or `parent_deliveries` is read on this path.

With `max_lines: 1` the first read window is 64 KiB (otherwise up to 8 MiB); it doubles until the line is whole.

##### Interim words parts

```mermaid
flowchart LR
  B[BellTeam followInterim] -->|_meta| S[stream_read]
  B -.->|screen seat, older Aiterm| O[pty_observe]
  S --> W[interimWordsMeta]
  O --> W
  W --> T[seat transcript]
```

##### Interim words data flow

```mermaid
flowchart LR
  T[transcript + boundary record] --> W[interimWordsMeta] --> R[result _meta]
  F[stream file, first 64 KiB window] --> S[lines] --> R
```

No state is added in Aiterm: the words are read from the transcript and the boundary record on every call. The caller keeps one choice per follower:

##### Interim words port states

```mermaid
stateDiagram-v2
  [*] --> Stream: follow starts
  Stream --> Stream: answer has the words key
  Stream --> Observe: no words key, STREAM_UNSUPPORTED or REMOTE_AITERM_TOO_OLD
  Observe --> Observe: every later read
```

#### Waiting (all machine harnesses)

A `stream_read` with `wait_ms` reads the stream and the state file when one of them changed, not on a clock. One function (`readWhenChanged` in `machine-stream-wait.ts`) serves the Claude, Codex and ACP streams.

##### Wait parts

```mermaid
flowchart TB
  readers["readClaudeStream / readCodexStream / readAcpStream"] --> wait["readWhenChanged (machine-stream-wait.ts)"]
  wait --> fsw["OS file and directory watchers"]
  wait --> cmp["100 ms size and time comparison"]
  host["claude / codex / acp machine host"] --> files["stream and state files"]
```

| Part | Does | Owns |
| --- | --- | --- |
| `readClaudeStream` / `readCodexStream` / `readAcpStream` | read lines and state once, and decide whether that is an answer (a new line, a state change, or the deadline) | the cursor and the answer |
| `readWhenChanged` | calls that read again only when the stream or state file changed, or at the deadline | its watchers and timers, until it returns |
| host | appends the stream through a handle it keeps open, and replaces the state file by rename | the two files |

##### Wait data flow

```mermaid
flowchart LR
  host["host (holds the stream open, replaces the state file)"] -- appends --> stream[(stream file)]
  host -- renames into place --> state[(state file)]
  readers["readClaudeStream / readCodexStream / readAcpStream"] -- read, deadline --> wait[readWhenChanged]
  wait -- "read()" --> readers
  readers --> stream
  readers --> state
  stream -- "file watcher (macOS, Linux)" --> wait
  state -- "one shared directory watcher, filtered by file name (macOS, Linux)" --> wait
  stream -. "size and time every 100 ms (Windows, or a failed watcher)" .-> wait
  state -. "same" .-> wait
```

##### Wait states

States of one wait:

| State | Event | Next |
| --- | --- | --- |
| first read | new line, state change, or deadline already passed (`wait_ms` 0) | answered; nothing is watched |
| first read | nothing new | arming (watchers set, or the 100 ms comparison) |
| arming | two event loop turns passed | reading |
| reading | new line, state change, or deadline passed | answered, watchers closed |
| reading | the stream watcher could only now be set (file just created) | arming |
| reading | nothing new | waiting |
| waiting | one of the two files changed, or the deadline came | reading |
| waiting | a watcher failed | reading, and from then on the 100 ms comparison |
| arming, reading, waiting | the read throws (for example `STREAM_CURSOR_INVALID`) | error to the caller, watchers closed |

Every wait ends by its own deadline (at most 30 s). Nothing is saved, so a restart leaves nothing behind.

Why each OS differs (measured 2027-01-01, Node 24 and 26): Linux reports a held-open append to a directory watcher; macOS reports it only to a watcher on the file itself; Windows did not report the second and later appends to either. libuv registers a macOS file watcher at its next poll and re-arms it after its callback, which is why a wait reads again two turns after arming and one turn after an event.

別の起動のcursorは `STREAM_CURSOR_STALE`（現在の `launch_id` を添える。呼び手は先頭から読み直す）。machine席でない席は `STREAM_UNSUPPORTED`。

`launch_id` identifies the returned lines and pending requests. `vendor` and `harness` are resolved from that launch's metadata, including when a retained cursor reads an older launch. `current_launch_id` identifies the current seat generation separately. An old remote runtime can omit the two new identity fields.

### `stream_send`

入力: `session_id`、`lines`: 1〜20個のJSON object。許す形は表の3つだけで、中身は書き換えない（無い `uuid` / `request_id` だけ補う）。

The optional `expected_launch_id` binds an answer to the launch that produced its pending request. Aiterm checks the current launch immediately before validating and appending the batch to that launch's inbox. A mismatch returns `STREAM_LAUNCH_MISMATCH` with `effect: "not_started"` in `_meta["aiterm/stream_error"]`; nothing is appended. The adapter validates the exact pending request ID. The success receipt keeps `session_id`, `launch_id`, and each answer's `request_id`. An unconfirmed transport result never triggers a resend. Remote conditional sends require Aiterm 0.70.125 or newer so an old server cannot ignore the condition.

| `type` | 許す中身 | 用途 |
| --- | --- | --- |
| `user` | `message`（role user、content）、`parent_tool_use_id`（null）、`uuid`・`priority`（任意） | 発話・steer（実行中なら同じturnへ入る）。`/goal …` もここ |
| `control_request` | `request.subtype` が `interrupt`・`set_model`・`apply_flag_settings`・`set_permission_mode`・`set_auto_approve`（`{enabled: boolean}`、ホスト内で完結し Claude の stdin へは渡さない。Plan 中の `can_use_tool` 自動許可のみ切替、`ExitPlanMode`/`AskUserQuestion` は対象外）・`set_max_thinking_tokens`・`get_settings`・`get_context_usage`・`mcp_status`・`mcp_reconnect`・`mcp_toggle`・`stop_task`・`reload_plugins` | 中断、model／effort／fast変更、Plan 中の自動承認切替、設定・コンテキスト・MCP 状態取得、席ローカルな MCP 再接続／切替、タスク停止、plugin 再読込 |
| `control_response` | `response: {subtype:"success"|"error", request_id, response}`。`request_id` が `state.pending` にある時だけ | `can_use_tool`（Bash許可、AskUserQuestionの選択＝`updatedInput.answers`、ExitPlanMode）および MCP `elicitation` への答え |

出力: `{ accepted, items:[{ type, uuid|request_id, input_cursor }] }`。hostがstdinへ書き終えるまでの受付は、state fileの `input_bytes_consumed` で分かる（Aitermの待ち `waitClaudeInputConsumed` は5秒の期限の後にもう1度だけ読む。serverのevent loopが期限を越えて止まっても、hostが受け取った入力を「受け取らなかった」と返さない）（`stream_read` の `state` には出さない。`wait_ms` つきの読みで足りる）。待っていない `request_id` の答えは `STREAM_REQUEST_NOT_PENDING`。

### 既存toolの対応（machine席）

- `pty_send`・`agent_launch`・steer: user messageをinboxへ（paste＋Enterはしない）。検証済み `image` 引数がある場合は送信予約・記録より前に読み込みとサイズ検査（1 ファイル 100 MiB・合計 100 MiB 上限。メッセージ行が `stream_read` の 8 MiB 窓を超える時は、改行が入るまで窓を倍々に広げて1行を丸ごと返す）を行い、`{ type: "image", source: { type: "base64", media_type, data } }` ブロックとして `message.content` 配列へ載せる（本文文字列のパス解析は行わない）。receiptの形は同じ。
- `pty_observe`: `state` はstate fileから。`blocked` の `reason` は、tool許可＝`tool_approval`、AskUserQuestion＝`unknown_dialog`（今の名前を保つ）。
- `claude_approval`: 待っているtool許可（Bash等）を `pending` から出し、`approve_once`／`deny` を `control_response` で返す。AskUserQuestionはここでは答えない（`stream_send` の `control_response`）。
- `agent_stop`・`pty_key C-c`: `interrupt` のcontrol_request。`agent_configure`: `set_model`／`apply_flag_settings` のcontrol_request。
- `pty_read(screen)`: 画面は契約でない。`stream_read` を案内する短い文だけを返す。
- 0.70.83の、paneから読み戻す質問（`question_pending`・`answer`・pty_keyの数字）とpaneの状態行は、0.70.84で外した（置き換え）。`pty_key` は machine席では C-c／Escape（interrupt）だけで、他は `STREAM_KEY_UNSUPPORTED`。

## 状態遷移（hostが事象から決める）

| 状態 | 入る事象 | 出る事象 |
| --- | --- | --- |
| starting | host起動 | `control_response`（initialize）→ idle。失敗 → exited |
| idle | initialize済み。`result` を受け、今のturnで始まったStop hookが全部 `hook_response` を返した | 入力の `user`、または入力なしの `assistant`／`stream_event`（asyncRewake等）→ busy |
| busy | 同上 | `control_request`（`can_use_tool`）→ blocked。`result`＋Stop hook応答 → idle |
| blocked | `can_use_tool` を受けた（`pending` に載る） | 答えの `control_response` → busy。`control_cancel_request`・`result` → idle |
| exited | claudeのprocess終了 | wakeは新しい起動（今と同じ） |

resumeの起動失敗の再試行（0.70.160）: `--resume` で起こしたclaudeが、入力を1行も受けないうちに `result`（`subtype: "error_during_execution"`、`num_turns: 0`、`errors[]` に「organization's settings or policy を読めない」という一時的な拒否: Code Modeのsessionを再開できない旨）を返して終了した時だけ、hostは同じargvでclaudeをもう一度起こす。回数の上限は無く、待ちは1秒から倍々で30秒まで（1・2・4・8・16・30・30…秒）。止まるのは、claudeが起きた時、別の終了になった時、または席が閉じられた時（SIGTERM。待ちの最中ならtimerを消してそのまま終わり、その後にclaudeは起こさない）。席を閉じるのはAitermだが、この拒否で再起動中の間は閉じず、固定の待ち時間も持たない（0.70.168。以前の180秒・600秒の窓 `RESUME_POLICY_RETRY_WINDOW_MS` は無効な守り: 組織設定の判定が済む時間は一定でなく〔3秒・1分45秒・180秒超・600秒超を実測〕、窓で切ると会話が失われた）。readiness待ち（`resumeAgentInLock`）の長さは、既定 `AGENT_TUI_READY_TIMEOUT_MS` = 30秒、呼び手が `ready_timeout` を渡せばその値。その待ちが終わった時にclaude-machine席のhostが今のrefusal（上の一時的な拒否: `machine_state: starting`、`machine_exited: false`、直近のresultがその拒否）で再起動中なら、復帰は失敗にせず **pending（保留）** で返す。他のharness、他の起動失敗、他の終了は今まで通り `AGENT_RESUME_FAILED`（`resume_failure` 付き）で席を閉じる。

pending復帰（0.70.168）: attemptは `resuming` のまま、席（新しいlaunch、公開済みgeneration）は開いたまま、hostは再試行を続け（自力で出る道: 1〜30秒の待ちでclaudeが組織設定を読めるまで、または別の終了になるまで）、入力は受けない。返しは次のとおり（正本はここ。BellTeam/Kiroはこの形に依る）:
- `agent_launch`（同名の休止席の復帰、`require_existing_resume` 有無とも）: isErrorではなく、`startup: { status: "pending", reason: "policy_refusal_retrying" }`、`initial_prompt: { status: "not_sent", reason: "resume_pending", turn_started: false }`、`event_cursor`・`submit_residue` は null、`fast: false`・`fast_error: null`（fastはready後に戻す）。promptは送っていない。呼び手は席をpty_closeも新規launchもせず、`pty_list`/observeが入力待ちになったのを見てから同じ本文を送る。
- `pty_write`/dispatch（pending中に入力が来た時）: `AGENT_RESUME_PENDING`（`resumePending: { schema: "aiterm.agent-resume-pending.v1", code, session_id, launch_id, input: "not_sent", state: "pending", reason: "policy_refusal_retrying" }`）。本文は送らない。
完了: Aitermのprocessが、pending席ごとにsend lockの下で5秒おきに確かめ（`settlePendingResume`）、readyになれば `ready_save`（resume template・recipe・fast復元・attempt=ready）まで自分で終える。拒否以外の終了になれば `failed`（`resume-failure.json`）にして席を閉じる。processが落ちた時は、次のlaunch/send/dispatchが同じ確認を先に行う（pendingのまま二重に復帰を起こさない）。

測定（BodyのStart直後に組織設定の判定が済むまでの時間、stampのidentityの変化）: 未計測。Claude Code 2.1.337 のsourceでは、Code Modeのopt-in確認が5000msだけ managed settings と署名付きpolicy verdict（`~/.claude/policy-limits.json` と `.signature`/`.stamp`、stampは認証identityに結び付く）を待ち、済んでいなければ `admin_unread` で拒否する。

```
state: starting ─ claude result refusal(num_turns 0, input 0) + exit ─> starting (timer: delay(n)=min(1s·2^n, 30s))
       timer ─ spawn claude, host.start() ─> starting ─ initialize reply ─> idle
       starting ─ any other exit / exit after input ─> exited (process exits with claude's code)
       timer pending ─ SIGTERM ─> process exits (143), no spawn   ; claude running ─ SIGTERM ─> claude killed, exits
Aiterm resume wait: ready(ready_timeout or 30s) ─ ready ─> ready_save, attempt=ready
  ─ not ready & host starting on the refusal ─> PENDING (attempt=resuming, seat open, input refused AGENT_RESUME_PENDING, agent_launch returns startup.status=pending)
  PENDING ─ settlePendingResume every 5s under the send lock (or next launch/send/dispatch) ─ ready ─> ready_save, attempt=ready
  PENDING ─ still refused ─> PENDING ; PENDING ─ any other end ─> AGENT_RESUME_FAILED + attempt=failed + seat closed (SIGTERM above)
  not ready & anything else ─> AGENT_RESUME_FAILED + seat closed
```

Stop hookが失敗した番（a535、0.70.121）: `agent_done` を書くのはStop hookだけなので、hookが落ちた（入れ替えで消えた置き場を指した、など）番は、待つ側にとって終わらない。hostの状態が `idle`（`pending` 空、`last_result` が今の入力の印より新しく、状態の更新から3秒以上）で、番の印（`claude-operation.json`）が残り、印の uuid がその `result` にあり（上の対応）、`last_result` が中断（`aborted…`）でなく、その `input_id` の `agent_done` が無い時、待つ側と `agent_transcript` の読み手（`claude-machine-settle.settleMachineTurnWithoutStop`）は、streamの最後の `result` の本文を `last_assistant_message` にして、現行codeのStop hookを一度走らせる。書かれるeventと結果fileと印の消費はhookの通常の出力と同じ。hostがidleと出すのは、その番のStop hookが全部答えた後（上の表）なので、生きたhookとは競合しない。

自力で出る道: 前のturnのStop hookが答えないまま次のturnが始まったら、hostはその答えを待たない（次のturnが始まる＝前のturnのhookは古い）。次のturnの始まりは、claudeの `command_lifecycle`（`state:"started"`）、または、turnが開いていない時にhostが受けた入力の `user`。その時、hostは未応答のStop hookを捨てる。未応答のhookは claude が応答しないまま残る事がある（本番の席4つ、2026-11-24、キロ氏の測定。`hook_started` 4つ・応答2つ・`result`・応答1つ・次の `command_lifecycle started`、1つは最後まで無応答）。それまでは、idleに戻る道が無く、席はbusyのまま残り、BellTeamは稼働中と出す。interruptはclaudeが `result` を返す。hostに時計は無い（inboxの見張りは、fileの変化と低頻度の読みで、何も断らない）。

## 入力と番の対応

Aiterm が予約する入力は、番の印の `input_id` をハイフン区切りにした uuid を `user` の行に付けて送る（`claudeInputUuid`）。claude は自分で番を始める（background task の通知など）ので、番の終わりがその入力の物かは、この uuid が `started_commands` か `last_result.user_message_uuids` にあるかで決める（`claudeMachineForeignTurn`）。どちらにも無い番は、印を持つ入力の物ではない。`started_commands` を出さない古い host の席は、従来どおり印だけで数える。

```
host: owed = 送った uuid（uuid の無い行は本数だけ）
  user 行 ─> owed += uuid, busy
  command_lifecycle started ─> started_commands += uuid, state file を書く
  command_lifecycle cancelled ─> owed -= uuid
  result ─> covered = user_message_uuids ?? started_commands ; owed -= covered ; started_commands = []
            （claude が command_lifecycle を一度も出さず欄も無い時だけ、1 result = 1 入力）
  owed 空 & Stop hook 全応答 ─> idle（claude が自分で始めた番の result は、待ち行列の入力を減らさない）

次の送信（dispatch か差し込みか、`agentSendTurnRunning`）: host に入力が届くのを待つ（`waitClaudeInputConsumed`）
  host busy|blocked ─> 差し込み（印が無くても） ; idle ─> dispatch ; starting・state 不読 ─> 印の有無

番の予約の直前（`releaseStaleMachineMarker`。host idle、input file を読み切り済み、印の uuid が started に無い）
  印の uuid が last_result にある ─> Stop hook が落ちた番として確定（下。中断の番は確定しない）
  印が残る ─> events へ {type:"input_released", input_id, transcript_cursor} を書き、印を消す（この input の待ちは、自分の会話記録の範囲にAPIエラーが無ければ input_changed で終わる: lifecycle-state-ownership.md「The boundary of a Claude input」）
  起動時の指示が pending のまま中断・失敗で終わった席は、この解放の後 initial_prompt を done にする
```

## 失敗の扱い

- hostが落ちた: state が `exited`。席は今のTUI席と同じに `harness_exited`。
- file書込失敗: その行は受け付けず `STREAM_SEND_FAILED`（再送の判断は呼び手）。
- 3OS: fileの追記・読みと、native sessionの持ち手だけ。socket・named pipeは使わない。

## 合意した点（キロ氏・N102、2026-11-20）

- 行の運び: long pollで足りる（push無し）。利用者の発話は `--replay-user-messages` で、streamに入れる（steerもすべての入力も、順に、uuidつきで並ぶ）。token単位の途中経過（`--include-partial-messages`）は無し。`ack_cursor` は無し（conversationがcursorを保存する）。
- 前の起動のstream: wake・restartの後も、直前の起動のfileは残り、そのcursorで読める（返りの `launch_id` はその行の起動、`current_launch_id` が今の起動）。2つ以上前の起動のfileは、新しい起動がreadyと確かめられた後（と5分ごとの保守）に消す。復帰が終わっていない世代と、待ちが動いている起動は残す。席をcloseすれば全部消える。無ければ `STREAM_CURSOR_STALE`。
- `state.pending` の各要求に、streamの中の行の位置（`stream_offset`＝行の先頭、`stream_end`＝行の次。cursorは `<launch_id>:<stream_end>`）。答え済みの要求を、行を読み直さず外せる。
- 0.70.84未満の別端末は `REMOTE_AITERM_TOO_OLD`（`stream_read` / `stream_send`。harness `claude-machine` は0.70.85）。
- thinking: 既定は空文（Opus・Sonnet・Fableで測定）。hostがinitializeの直後に `set_max_thinking_tokens`（`max_thinking_tokens: null`、`thinking_display: "summarized"`）を送るので、streamのthinking blockに要約の文が入る。`stream_send` でも同じ要求を送れる。
- forkの席は答える人がいないので、hostがAskUserQuestionを即denyする（forkは止まらない）。
- AskUserQuestionの答え: `updatedInput` は元のinput（`questions`）に `answers` を足した物。単一選択は選んだlabel、複数選択はlabelを `, ` で繋ぐ、Otherは自由文そのもの（3つとも実測）。
- プランモード（a471-planmode-auto、2026-11-21、オーナー指示）: claudeは席を `--dangerously-skip-permissions` で起こすが、モデルが `EnterPlanMode` を呼ぶと `system/status`（`permissionMode:"plan"`）の後、道具ごと（Bash、作業ディレクトリ外のRead）に `can_use_tool` を出す（本番のMint席で実測。`bypassPermissions` の間は1件も出ない）。無人の席では誰も答えないので、既定（`plan_auto_approve` 未指定または `true`）では host が `permissionMode` が `plan` の間の `can_use_tool` を AskUserQuestion 以外すべて `allow`（`updatedInput` は元のinput）で答える。呼び手が `control_request` `set_auto_approve { enabled: false }` を送った場合、host は Plan 中の `can_use_tool` を自動許可せず `state.pending`（`blocked` / `tool_approval`）へ載せてオーナーの承認を待つ。`state.effective.auto_approve` は `mode === "plan"` の間 `plan_auto_approve ?? true` を、それ以外は `mode === "bypassPermissions"` を投影する。モデル自律の `EnterPlanMode` に対する `ExitPlanMode` は今まで通り許可し、`updatedPermissions` で `bypassPermissions` へ戻す。一方、呼び手が `control_request` `set_permission_mode { mode: "plan" }` で明示的にプランモードへ入った場合は、`plan_auto_approve` の値に関わらず `ExitPlanMode` を自動許可せず `state.pending` へ載せてオーナーの承認を待つ。AskUserQuestionは人の答えが要るので、これまで通り `state.pending` に載せる。`permissionMode` は `system/init`・`system/status`・`set_permission_mode` から追う。

## 促しへの返事の印（a471-reminder-marker、2026-11-21）

Claude Codeは静かな間が続くと `silent_turn_reminder`（「しばらく利用者に何も話していない。今やっていることを一言で」）を差し込み、席の次の言葉はオーナー宛ての一言になる。`-p` のstreamにはこの促しが無く、会話記録（`<config root>/projects/<cwd slug>/<session_id>.jsonl`）に `attachment.type: "silent_turn_reminder"` の行として残るだけ。hostはその記録の**新しい行だけ**を読み、促しを見つけたら、その答えの行より**前**に1行 `{"type":"system","subtype":"silent_turn_reminder"}` をstream fileへ足す（claudeの行を書き換える唯一の例外ではなく、行の追加。claudeの行はそのまま）。BellTeam conversation（N102）は、この印の次の言葉を吹き出しにする（PR #2080）。

- 読む時点: claudeの `assistant` 行、または `stream_event` の `message_start` をstreamへ書く直前。促しの記録は答えのAPI要求より先に書かれるので、この時点で読めば印は必ず言葉の前に並ぶ。
- 記録の場所: 最初に `session_id` を持つ行を受けた時に決める（cwdはその行の `cwd`、無ければhostの cwd。root は `CLAUDE_CONFIG_DIR` か `~/.claude`）。読み始めはその時点のfileの終わり: 以前の促しは印にしない（resume）。fileが無ければ先頭から。
- 1つの答えに印は1行（読んだ間に促しが何件あっても）。記録が読めない・無い時は印を足さないだけで、streamとstateは変わらない。

## （参考）合意前の論点

1. 行の運び: `stream_read` の`wait_ms`つきlong pollでよいか（pushは別途）。
2. 利用者の発話をstreamに入れるか（`--replay-user-messages`）。入れれば、steerや別の席の入力も同じ順で並ぶ。
3. token単位の途中経過（`--include-partial-messages`）。既定は無し。
4. streamの保持: 起動の間fileを持つ。BellTeamが保存し終えた位置を知らせて前を捨てる `ack_cursor` が要るか。
5. 複数質問・multiSelect・Otherの自由文は、行の中身（`can_use_tool` の `input.questions`）と答え（`updatedInput.answers`）で完結し、Aitermは形を決めない。
