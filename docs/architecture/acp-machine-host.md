# ACP machine host foundation（Cursor / Grok / Antigravity 共通）

> 基盤図（draft）。ACP v1（Agent Client Protocol、JSON-RPC 2.0 over stdio）をネイティブ実装する常駐エージェント（`cursor-agent acp`、`grok agent stdio`、`agy acp`）を、1 本の共通 host で駆動する構造。データの素通し契約は [claude-machine-host](claude-machine-host.md) / [codex-machine-host](codex-machine-host.md) と同じ（[ADR 0143](../adr/0143-machine-seat-stream-is-data.md)）。データの契約は [acp-machine-stream](acp-machine-stream.md)。実装は `src/acp-machine.ts`、`src/acp-machine-host.ts`、`src/acp-machine-stream.ts`。

## 責務境界（共通基盤 vs ベンダーアダプタ）

| 層 | 実コード | 責務 | 扱わないもの |
| --- | --- | --- | --- |
| 共通 ACP 基盤 | `acp-machine.ts`・`acp-machine-host.ts`・`acp-machine-stream.ts` | 1 席 1 常駐 ACP 子プロセス、stdio JSON-RPC、リクエスト相関、能力ネゴシエーション（未所有の fs/terminal 能力は宣言しない）、stream/input/state file、`session/prompt` 順序制御、`session/cancel`、`pending` 先行公開（N102） | ベンダー固有の起動 argv・認証方式選定・MCP/env 配線・完了証拠・resume proof・公開 tool 露出 |
| ベンダーアダプタ（後続 PR） | `harnesses/cursor-machine.ts`・`grok-machine.ts`・`antigravity-machine.ts` | argv 構築、サブスク認証メソッド指定（`cursor_login` 等）、caller MCP/env 配線、完了・結果抽出・resume proof 検証、`MachineSeatDriver` 登録 | TUI ハーネスの既存経路やレシート形式の変更 |

## データの流れ

```
acp-machine-host ─ spawn ─> <cursor-agent acp | grok agent stdio | agy acp> (stdin/stdout pipes)
host ─ initialize(protocolVersion:1, clientCapabilities:{}) ─> child
[optional] host ─ authenticate(methodId) ─> child (認証往復は stream file へ書かない)
host ─ session/new | session/load(loadSession=true の時のみ; loading=true で replay をライブ完了から隔離) ─> child
child stdout ─ line, unchanged (auth除く) ─> host ─> <launch>.acp-stream.jsonl ─> readAcpStream (cursor)
child ─ server request (session/request_permission 等) ─> host ─ state.pending (offset/end) 先行公開 ─> state ; then line ─> stream (自動応答なし・時間切れなし)
caller ─ user / control / response ─> <launch>.acp-input.jsonl ─> host ─ ACP JSON-RPC ─> child
host ─ state derived from events ─> <launch>.acp-machine-state.json ─> acpMachineObserverScreen / view
```

## 完了・再開・中断の不変条件

- **起動準備完了の分離（`ready` vs `session_id`）**：`session/new` / `session/load` で `session_id` を得た後も、要求された初期設定（`--initial-mode` / `--initial-model` / `--initial-config`）がすべて成功するまで `ready: false` のまま維持し、`session_opened` の書き出し・`idle` 遷移・初回プロンプト／入力送信を行わない。起動途中の server request（承認待ち等）は `pending` へ公開して応答可能に保ち、設定が拒否された場合は `session_open_failed` を出して終了する（初回プロンプト未送・起動成功レシートなし）。
- **read-only 制御の強制（`--write-scope read-only`）**：`write_scope: "read-only"` の席では新規起動・再開の両方で host へ `--write-scope read-only` を渡し、`set_mode` と mode を変更する `set_config_option`（`mode` および `category: "mode"` 等のモード系項目）を子プロセスへ転送せず `WRITE_SCOPE_READ_ONLY` で拒否する。非モード項目と書き込み可能な席の通常制御はそのまま許可する。
- **完了相関**：ライブの `session/prompt` JSON-RPC 応答のみを当該 `prompt_id`・`session_id` の完了とし、`stopReason` とトランスポート失敗（子プロセス終了）を区別して `last_result` と `stream_cursor` をコミットしてから `idle` へ遷移する。`session/update`・無音・`session/load` リプレイ・`session/cancel` 送信・EOF を成功完了として数えない。
- **キュー直列化とライブ割り込み（`--concurrent-steer`）**：既定では `session/prompt` 実行中に届いた `user` 行はキューへ積み、現在ターンの終端応答後に順次送る（ベンダーごとの same-turn steer 仕様が確認されるまで割り込み扱いしない）。Antigravity（`agy acp` 1.5.23+、`--concurrent-steer` 有効）のように並行 `session/prompt` で実行中ターンへ割り込む（旧 `session/prompt` を即時 supersede して新 `session/prompt` が現行ターンを引き継ぐ）ベンダーでは、`pending` が空であれば実行中でも即座に `session/prompt` を子へ送り、旧 `prompt_id` を `superseded_prompt_ids` へ積んで早期の旧応答では `prompt_completed` を出さず、最終的な終端応答（または `cancel` / `onChildExit`）で `steered: true` と `superseded_prompt_ids` 付きの `prompt_completed` を1回だけ記録する。
- **再開の安全性**：`mode: "load"` はエージェントが `loadSession: true` を宣言し `sessionId` が与えられた時だけ `session/load` を呼ぶ。未宣言・失敗時は `session_open_failed` を出して `exited` とし、`session/new` への黙ったフォールバックを行わない。
- **ACP v1 中断**：明示的な `cancel` control を受けたら、まず未送信キュー（`this.queue`）を空にして各破棄プロンプトの `prompt_completed`（`stop_reason: "cancelled"`・`rpc_id: null`・`prompt_id: entry.uuid`）をストリームへ記録し、キャンセル後に古いキューが子プロセスへ流れ出さないようにする。実行中ターンがあれば `session/cancel` 通知を送り、さらに ACP v1 仕様どおり未回答の `session/request_permission` すべてに `{ outcome: { outcome: "cancelled" } }` を返して `pending` から外し、元の `session/prompt` の終端応答を待つ。キューのみ破棄した場合も `cancelled: true` と `dropped_queued` を返す。
- **子プロセス終了時のキュー整理**：子プロセス終了（`onChildExit`）時は実行中ターンだけでなく未送信キュー（`this.queue`）も空にし、各未送信プロンプトに対して `prompt_completed`（`is_error: true`・`transport_error: true`・`rpc_id: null`・`prompt_id: entry.uuid`）をストリームへ記録して、待機中の steer observer がタイムアウトまで残らないようにする。
