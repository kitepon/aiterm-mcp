# ACP machine seat: the stream as data

> 契約（0.70.126）。[claude-machine-stream](claude-machine-stream.md)・[codex-machine-stream](codex-machine-stream.md) と同じ cursor・state・pending の形。中身は ACP v1（JSON-RPC 2.0 over stdio）の行。 ホストの `pending.method` は公開応答の `state.pending[].subtype` に写し、`tool_name` は `null` を返す。request ID、オフセットと元の行を保つ。

## データの置き場（席の起動ごと、state root の `agents/`）

| file | 書く人 | 中身 |
| --- | --- | --- |
| `<session>.<launch>.acp-stream.jsonl` | host | ACP 子プロセスの stdout 行（認証応答と、`session/load` 中に再送される過去の `session/update` 通知を除く。過去の行は前の起動の stream にある）を改変せず 1 行＝1 JSON で追記（0600）。起動ごとの file は現在と直前の起動の分だけ残す（[claude-machine-stream](claude-machine-stream.md) と同じ）。host が足す行は `{"aiterm":"session_opened",…}`・`{"aiterm":"prompt_completed",…}`・`{"aiterm":"control_response",…}`・`{"aiterm":"response_not_pending",…}`・`session_open_failed`・`input_invalid`・`{"aiterm":"prompt_text","prompt_id","text"}`（送られた質問の本文。呼び手が書いた分だけで、起動が前に付ける文は入れない。文以外の block は `[image]` のように種類だけ。`/goal` で始まった番に本文が無い時は `[goal] <目的文>`。完了した番の読み取り（[remote-terminal](remote-terminal.md#completed-turns)）が使う）の 7 種のみ。`pty_read(agent_transcript:true)`（`acpMachineTranscriptText`）はファイル全体を上限判定せず、末尾から対象 `prompt_completed` と直前の `prompt_completed`/`session_opened` 境界までをチャンク走査し、対象ターン単体の範囲（上限 32 MiB）だけを読む（ファイル全体が 32 MiB を超えても対象プロンプトの回答本文を返す） |
| `<session>.<launch>.acp-input.jsonl` | Aiterm | host へ渡す JSON 行。host が先頭から順に 1 度だけ読む |
| `<session>.<launch>.acp-machine-state.json` | host（原子的に置換） | `{schema:"aiterm.acp-machine-state.v1", state, reason, pending:[{request_id, method, stream_offset, stream_end}], input_bytes_consumed, session_id, active_prompt_id, loading, last_result:{at,prompt_id,session_id,stop_reason,error,is_error,transport_error,stream_cursor}, started?, current?:{model,mode,effort,auto_approve}, goal?:{offered, current?}, exited, at}`。`goal` はエージェント自身の goal を持つ席だけ（`current` が `null` は goal 無し、項目が無いのは未確認） |

## 入力の 3 つの形（`appendAcpInput`）

| `type` | 許す中身 | host がすること |
| --- | --- | --- |
| `user` | `message {role:"user", content}`（文字列または ACP content block 配列）、`uuid`（任意） | 空いていれば `session/prompt`。実行中は、antigravity-machine・cursor-machine は `session/prompt`、opencode-machine は `_session/steering` で差し込み、grok-machine はキューへ積み終端応答後に送る（[acp-machine-host](acp-machine-host.md)） |
| `control` | `request.subtype`: `cancel`（`session/cancel`＋未回答 `session/request_permission` へ `cancelled` 応答）、`set_mode` `{modeId}`（`session/set_mode`）、`set_config_option` `{configId, value}`（`session/set_config_option`）、`set_model` `{modelId}`（`session/set_model`）、`set_auto_approve` `{enabled: boolean}`（ホスト側の自動承認切替。有効時は `session/request_permission` で一意の `allow_once`/`allow_always` を自動選択。`write_scope=read-only` 時は `WRITE_SCOPE_READ_ONLY` で拒否）、`goal` `{action, objective?}`（[OpenCode の goal](opencode-machine-adapter.md#goal)。`ok` の `result.goal` は命令の後にエージェントが押し出した状態）。全 method はこの host の `sessionId` に固定 | 答えは `{"aiterm":"control_response","request_id","ok","result"\|"error"}` で stream へ出す |
| `response` | `request_id`（`state.pending` にある時だけ）と `result` または `error` の**どちらか一方のみ** | server request（`session/request_permission` 等）への JSON-RPC 応答（消費時点で消えていた場合は `response_not_pending` を stream へ出す） |

## 状態遷移

```mermaid
stateDiagram-v2
  [*] --> starting: host 起動
  starting --> idle: session/new・session/load 成功
  starting --> exited: open 失敗
  idle --> busy: user 送信
  busy --> blocked: server request 受信
  blocked --> busy: response（ターン中）
  blocked --> idle: response・cancel
  busy --> idle: session/prompt 終端応答（last_result コミット後）
  starting --> exited: 子プロセス終了
  idle --> exited: 子プロセス終了
  busy --> exited: 子プロセス終了（transport_error）
  blocked --> exited: 子プロセス終了
  exited --> starting: 次回 wake
```

| 状態 | 入る事象 | 出る事象 |
| --- | --- | --- |
| starting | host 起動 | `initialize`（＋任意 `authenticate`）＋`session/new` / `session/load` 成功 → `idle`。失敗 → `exited` |
| idle | session open 完了、`session/prompt` 終端応答（`pending` 空） | `user` 送信 → `busy` |
| busy | 応答の無い `session/prompt` が1本以上 | server request 受信 → `blocked`。`session/prompt` 終端応答 → `last_result` コミット後に `idle`（またはキューの次ターン） |
| blocked | server request（`pending` 先行公開） | `response` 受信または `cancel` による permission 取消 → `busy`（ターン中）または `idle` |
| exited | open 失敗、または子プロセス終了（実行中 prompt があれば `transport_error: true` を記録） | 次回 wake で新起動 |

## Grok subscription exhaustion

```mermaid
flowchart LR
  CLI["grok agent stdio"] -->|"session/prompt error reply"| Host["acp-machine-host"]
  Host -->|"raw reply, then prompt_completed"| Stream["acp-stream.jsonl"]
  Stream -->|"from the dispatch cursor"| Wait["observeAcpDone"]
  Wait --> Match{"isGrokFreeQuotaReply:\nsame rpc_id, code -32003,\nfree-usage marker"}
  Match -->|yes| Evidence["error/acp_error + quota_exhaustion\n+ terminal boundary"]
  Match -->|no| Plain["error/acp_error"]
```

The shared `observeAcpDone` reader follows the existing dispatch cursor in the launch stream. The host appends a raw `session/prompt` reply immediately before its `prompt_completed` row. The Grok matcher checks that the reply ID equals the completion's `rpc_id` and that the completion carries the bound session and a prompt ID. The error must carry xAI's explicit `subscription:free-usage-exhausted` detail with code `-32003`. The wait result keeps `error/acp_error` and adds the exhaustion evidence and its terminal boundary. A truncated stream, generic throttle, transport failure or context-usage update supplies no exhaustion evidence. The contract and recovery scope are in [Observation results](observation-results.md#subscription-exhaustion-evidence).

## Antigravity third-party quota exhaustion

Official `agy acp` (1.5.20+) reports account quota exhaustion not as a JSON-RPC error, but as a single `session/update` (`agent_message_chunk`) whose text is one short `⚠` banner (1.5.20: `⚠ Third-party quota reached. Please switch to Gemini models or upgrade your subscription to increase your limits.` / `⚠ Individual quota reached. ...`; 1.5.32: `⚠ 5-hour third-party usage limit reached. Switch to Gemini models or wait for your limit to reset. Resets in 33m15s.`), immediately followed by `{"jsonrpc":"2.0","result":{"stopReason":"end_turn"},"id":<rpc_id>}` and `prompt_completed` (`is_error: false`). Wording changes between agy versions, so `matchAntigravityQuota` matches the banner by shape, not by exact sentence: the trimmed turn text starts with `⚠`, is a single line of at most 300 chars, contains `limit` or `quota` and `reach(ed|es|ing)`, and carries either a reset (`Resets in <duration>` / `Resets at <time>` / a clock time or `20YY-MM-DD` date) or the known hint (`switch to Gemini` / `upgrade your subscription`). `individual` in the text selects `group: "individual"`, otherwise `third_party`; `Resets in <duration>` supplies `reset_at`. When `observeAcpDone` has a dispatch cursor on `antigravity-machine`, matches the bound `vendor_session_id`, `prompt_id`, and `end_turn` reply `rpc_id`, observes zero `tool_call`/`tool_call_update`/`agent_thought_chunk` updates, and the turn text matches, it returns `outcome: "rate_limited"`, sanitized `rate_limit`, computed `reset_at` (when a duration is supplied), `quota_exhaustion: { source: "antigravity_acp", group: "third_party", reason: "third_party_quota_reached" }` (individual: `group: "individual", reason: "individual_quota_reached"`), and the terminal failure boundary. Quoted text in normal replies (text not starting with `⚠`), multi-line or long text, non-quota `⚠` banners, `Gemini quota/limit` banners (Gemini's own allowance), generic 429/ACP errors, truncated streams, and Gemini model allowance remain unaffected.
