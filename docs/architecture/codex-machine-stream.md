# Codex machine seat: the stream as data（cm-aiterm-elegg）

> 契約（0.70.124）。[claude-machine-stream](claude-machine-stream.md) と同じ公開tool `stream_read` / `stream_send`、同じcursor・state・pendingの形。違うのは、行の中身（`codex app-server` のJSON-RPC行）と、送れる3つの形。

## 機能図

| 部品 | 責務 | 読む／書くもの |
| --- | --- | --- |
| `codex app-server`（無改造） | stdioのJSON-RPC（1行1 JSON）。notification（`turn/started`、`item/*`、`turn/completed`、`thread/status/changed`、`account/rateLimits/updated`…）、reply、server request（承認・質問） | 同上 |
| host（`codex-machine-host`） | 解釈も描画もしない。stdoutの1行をそのままstream fileへ。input fileの行を下の表でJSON-RPCへ。事象から状態を決める。起動時の `developer_instructions`（Aiterm 印＋呼び手の `append_system_prompt`）は 0600 一時ファイル（`--developer-instructions-file`、1度読んで削除）から受け取り、`thread/start` / `thread/resume` / `thread/fork` の JSON-RPC `developerInstructions` として渡す（`codex app-server` の argv には載せず、Windows `CreateProcessW` の 32,767 文字上限を回避する）。起動失敗時は teardown 前に stream の失敗行または pane 末尾を `AGENT_MACHINE_UNAVAILABLE` に残す | 3 file |
| Aiterm MCP | stream file・state fileを読み、input fileへ追記。検証は型の許可表だけ | 公開tool |
| BellTeam execution / conversation | stream_readで行を取り、stream_sendで答える。Codexのitem（`agentMessage` の `phase`: commentary / final_answer、`commandExecution`、`mcpToolCall`…）の見せ方はconversation側 | 公開tool |

## データの置き場（席の起動ごと、state root の `agents/`）

| file | 書く人 | 中身 |
| --- | --- | --- |
| `<session>.<launch>.codex-stream.jsonl` | host | app-serverのstdoutの1行＝1 JSONを改変せず追記（0600）。hostが足す行は `{"aiterm":"control_response",…}`・`thread_open_failed`・`turn_start_failed`・`input_invalid` の4種だけで、`aiterm` キーで見分ける |
| `<session>.<launch>.codex-input.jsonl` | Aiterm | hostへ渡すJSON行。hostが先頭から順に1度だけ読む |
| `<session>.<launch>.codex-machine-state.json` | host（原子的に置換） | `{schema:"aiterm.codex-machine-state.v1", state, reason, pending:[{request_id, method, stream_offset, stream_end}], input_bytes_consumed, thread_id, turn_id, last_result:{at,status,error_info}, started:{model,effort}, current?:{model,effort,service_tier,mode,approval_policy}, applied:{model,effort,fast}|null, untrusted_hooks:[{key,event,status}], rollout_path?, reverted_rollout?:{path,prev_path,thread_id,base_cursor,history:[{path,base_cursor,end_cursor}],at}, exited, at}`（単一スナップショットから `rollout_path` と `reverted_rollout`（`base_cursor`/`history`）を解決し、revert 前のカーソルを旧 rollout へ厳密固定して後継 rollout への誤切替を防ぐ） |

## 公開tool（Claude machine席と同じ名前）

`stream_read`: 入力と出力は [claude-machine-stream](claude-machine-stream.md) と同じ（`aiterm.stream-read.v1`）。1回の返事の上限と、上限を超える行の扱いも同じ（同文書「Answer size」）。ホストの `pending`（`{request_id, method, stream_offset, stream_end}`）は、公開境界で `subtype: method` と `tool_name: null` を補う。既存の `method` とオフセットを保ち、JSON-RPC 行は変更しない。リモートの Codex 保留要求を読むには受信側 Aiterm 0.70.127 以上が必要。`stream_send`: 1〜20行。許す形は次の3つだけで、中身は書き換えない（無い `uuid` / `request_id` だけ補う）。

| `type` | 許す中身 | hostがすること |
| --- | --- | --- |
| `user` | `message {role:"user", content}`、`uuid`（任意。`clientUserMessageId`）。`content` は文字列、または `localImage` を含む `codex app-server` の `input` 配列。`pty_send`・`agent_launch` の検証済み `image` 引数は、本文を書き換えずに `{type:"localImage", path}` ブロックとして構造化添付する（本文中の類似文字列は解釈しない） | turnが無ければ `turn/start`、あれば `turn/steer {expectedTurnId}`（refuseされたら `turn/start`）。thread openの前・`turn/start` の返事の前に来た行は待つ |
| `control` | `request.subtype`: `interrupt`（`turn/interrupt`、turnが無ければ `no_active_turn` と答える）、`set_overrides` {model, effort, serviceTier, mode: "plan"|"default", approvalPolicy: "untrusted"|"on-request"|"never"|null}（**次の `turn/start` から**。`mode` はそのturnの `collaborationMode`＝質問のtoolが出る、`approvalPolicy` は承認ポリシーを切り替える）、`goal` {method: `thread/goal/get|set|clear`, params}、`revert` {beforeTurnId}（`thread/revert`。非対応履歴では app-server の error をそのまま返す）、`compact`（`thread/compact/start`）、`review` {target?, params?}（`review/start`）、`query` {method, params?}（読取専用の許可表: `model/list`・`skills/list`・`thread/read`・`thread/turns/list`・`collaborationMode/list`・`mcpServerStatus/list`・`account/rateLimits/read`・`hooks/list`）。`threadId` を持つ全 method（`thread/read`・`thread/turns/list`・`hooks/list`・`mcpServerStatus/list` および `goal`・`revert`・`compact`・`review`）は常にこの host の `threadId` へ固定（`hooks/list` は `cwds` を除いて `threadId` のみ指定）、`skills/list` の `cwds` は常に `[cwd]` へ固定 | 答えは `{"aiterm":"control_response","request_id","ok","result"|"error"}` の行でstreamに出る |
| `response` | `request_id`（`state.pending` にある時だけ）と `result` か `error` | server requestへのJSON-RPC答え。承認は `{decision:"accept"|"acceptForSession"|"decline"|"cancel"}`、質問は `{answers:{<id>:{answers:["label"]}}}` |

既存toolの対応（machine席）: `pty_send`・steer＝`user`（receiptは `agent_dispatch` / `agent_steer`、same_turn / next_turnの置き場所はrolloutから）。`pty_observe`＝state fileの `state`（`blocked` の `reason`: 承認＝`tool_approval`、質問・elicitation＝`unknown_dialog`）。`agent_stop`・`pty_key C-c`＝`interrupt`。`agent_configure`＝`set_overrides`（receipt `applies_from: "next_turn"`。動いているturnは始めのmodelのまま）。`agent_goal`＝`goal`。`pty_read(screen)`＝画面は無い、と `stream_read` を案内。`claude_approval` はClaude席のtoolで、Codex席は `stream_send` の `response`。

## 状態遷移（hostが事象から決める）

| 状態 | 入る事象 | 出る事象 |
| --- | --- | --- |
| starting | host起動 | thread openと `hooks/list` の返事 → idle。openの失敗 → exited |
| idle | thread open済み、`turn/completed` | 入力の `user`、または入力なしの `turn/started`（goal・hookの継続）→ busy |
| busy | `turn/start` を送った、`turn/started` | server request → blocked。`turn/completed`（このthreadの）→ idle |
| blocked | server requestを受けた（`pending` に載る） | `response` → busy（pendingが空で、turnが続くなら）。`serverRequest/resolved`・`turn/completed` → pendingを外す |
| exited | codex processの終了 | wakeは新しい起動（同じ会話IDで `thread/resume`） |

自力で出る道: blockedは呼び手の答えか `turn/interrupt`（→ `turn/completed` interrupted）で出る。時間切れも自動の答えも足さない（ruling b、新しいguardは無い）。

## 失敗の扱い

- hostが落ちた: state `exited`。席はTUI席と同じに `harness_exited`、次のdeliveryで同じ会話IDからwake。
- thread openの失敗（例: 書き込み権が他のprocessにある）: stream に `thread_open_failed`、席は `exited`、新規launchは席を閉じて `AGENT_MACHINE_UNAVAILABLE`。
- 利用上限: `error` notification（`codexErrorInfo: usageLimitExceeded`）と `turn/completed` failed。rolloutの `task_complete` の `error` を今までどおりAitermが読む。
- file書込失敗: その行は受け付けず `STREAM_SEND_FAILED`。
- 3OS: fileの追記・読みとnative sessionの持ち手だけ。socket・named pipeは使わない（常駐serverをsocketで持つ案は実測したが、paneが持てば足りるので採らない）。

## 実測の元

Codex 0.170.0（Linux）と0.172.0（Linux・macOS・Windows）。steerは同じturnへ入る、動いているturnのmodelは変わらない、承認は答えるまで待つ、hookは信頼されるまで動かない、書き込み権は別processのresumeを断る。表と生ログは `docs/cm-spike-facts-20261129.md`（エレグ席）。
