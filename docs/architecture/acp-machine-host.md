# ACP machine host foundation（Cursor / Grok / Antigravity / OpenCode 共通）

> 基盤図（draft）。ACP v1（Agent Client Protocol、JSON-RPC 2.0 over stdio）をネイティブ実装する常駐エージェント（`cursor-agent acp`、`grok agent stdio`、`agy acp`）を、1 本の共通 host で駆動する構造。データの素通し契約は [claude-machine-host](claude-machine-host.md) / [codex-machine-host](codex-machine-host.md) と同じ（[ADR 0143](../adr/0143-machine-seat-stream-is-data.md)）。データの契約は [acp-machine-stream](acp-machine-stream.md)。実装は `src/acp-machine.ts`、`src/acp-machine-host.ts`、`src/acp-machine-stream.ts`。

## 責務境界（共通基盤 vs ベンダーアダプタ）

| 層 | 実コード | 責務 | 扱わないもの |
| --- | --- | --- | --- |
| 共通 ACP 基盤 | `acp-machine.ts`・`acp-machine-host.ts`・`acp-machine-stream.ts` | 1 席 1 常駐 ACP 子プロセス、stdio JSON-RPC、リクエスト相関、能力ネゴシエーション（未所有の fs/terminal 能力は宣言しない）、stream/input/state file、`session/prompt` 順序制御、`session/cancel`、`pending` 先行公開（N102） | ベンダー固有の起動 argv・認証方式選定・MCP/env 配線・完了証拠・resume proof・公開 tool 露出 |
| ベンダーアダプタ（後続 PR） | `harnesses/cursor-machine.ts`・`grok-machine.ts`・`antigravity-machine.ts`・`opencode-machine.ts` | argv 構築、サブスク認証メソッド指定（`cursor_login` 等）、caller MCP/env 配線、完了・結果抽出・resume proof 検証、`MachineSeatDriver` 登録 | TUI ハーネスの既存経路やレシート形式の変更 |

state fileの置き換えは `machine-state-file.ts`（[claude-machine-host](claude-machine-host.md)）。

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
- **送信順序（`--steer-call <method>`）**：差し込みの呼び出しは driver の値 `steerCall` 1つで、`session/prompt`（antigravity・cursor）、`_session/steering`（opencode）、無し（grok）のどれか。キュー・受付・完了記録はどの席も同じ。`ready` で `pending` が無い時の `user` 行は次のとおり。`antigravity-machine`（`agy acp` 1.6.4）と `cursor-machine`（`cursor-agent acp`）は `session/prompt` を使い、ターン中でもすぐ次の `session/prompt` を送る（mid-turn steer）。`grok-machine` は持たず（`grok agent stdio` は上流で直列化する）、キューへ積んで前の応答の後に1本ずつ送る。`ready` 前と `pending` 中の行もキューへ積む。`opencode-machine` はターン中の `session/prompt` を OpenCode が断るため、差し込みの呼び出しだけが `_session/steering` になる。`user` 行を断る席は無い。`input_bytes_consumed` はすぐ進め、終端応答（と `response` 行）の処理では状態を確定する前にキューを流し、続きがある間は `idle` を一度も書かない。
- **複数 in-flight の帰属**：応答の無い `session/prompt` は RPC ごとに持つ（送信順 `seq`、直近の tool call 以降に本文と `usage_update` があったか、後続の RPC、後続を送った時点で待機中だったか）。下の「in-flight prompt の状態遷移」が正本。`active_prompt_id` は最新の in-flight prompt、in-flight が空なら `null`。
- **再開の安全性**：`mode: "load"` はエージェントが `loadSession: true` を宣言し `sessionId` が与えられた時だけ `session/load` を呼ぶ。未宣言・失敗時は `session_open_failed` を出して `exited` とし、`session/new` への黙ったフォールバックを行わない。
- **ACP v1 中断**：明示的な `cancel` control を受けたら、まず未送信キュー（`this.queue`）を空にして各破棄プロンプトの `prompt_completed`（`stop_reason: "cancelled"`・`rpc_id: null`・`prompt_id: entry.uuid`）をストリームへ記録し、キャンセル後に古いキューが子プロセスへ流れ出さないようにする。in-flight の prompt があれば `session/cancel` 通知を送り、さらに ACP v1 仕様どおり未回答の `session/request_permission` すべてに `{ outcome: { outcome: "cancelled" } }` を返して `pending` から外し、元の `session/prompt` の終端応答を待つ。キューのみ破棄した場合も `cancelled: true` と `dropped_queued` を返す。応答の `prompt_id` は最新の in-flight prompt。取り消された応答も下の状態遷移どおりにまとめる。
- **子プロセス終了時の整理**：子プロセス終了（`onChildExit`）時は、まず待機中でない steer の連なりを後続へまとめ、残った in-flight を送信順に `transport_error: true` で完了させる。続けて未送信キュー（`this.queue`）の各プロンプトも `prompt_completed`（`is_error: true`・`transport_error: true`・`rpc_id: null`・`prompt_id: entry.uuid`）として記録し、待機中の steer observer がタイムアウトまで残らないようにする。

## エージェント自身の goal（`--goal-command <命令> --goal-meta <鍵>`）

driver の値 `goal` がある席だけで働く（今は OpenCode だけ）。OpenCode 2.7.0 では goal は prompt の外で自律的に走り、`prompt: []` を送ると `session_inbox` へ空の user turn が入り、ラウンド完了後に Google Interactions API が HTTP 400（`Requests ending with a model turn are not supported.`）で失敗する。そのため host は `prompt: []` を送らず、押し出された `_meta["opencode/goal"]` で実行中（`goalRun`）を直接追跡する。命令の成功は番の終わりではなく、続いて押し出される状態が `active` になるのを待ち、打たれた行の ID と命令の `rpcId`（非 null）をその番へ渡す（`control` 起動時は `[goal] <objective>` を `prompt_text` に記録する）。`goalRun` 中は `busy` を維持し、`_session/steering` での差し込みも受ける。

実行中の pause・cancel・edit・clear（およびキャンセル後の `stopGoalRun`）では、未回答の `session/request_permission` を cancel して `/goal pause` を送り（直前に終了していた場合はエラーを許容）、`initialize` が `sessionCapabilities.close` と `resume` の両方を宣言している場合は `session/close` → `session/resume`（`redactStream: true`、`cwd` と `mcpServers` を渡し、`configOptions` を同期）を実行して完了まで `busy` を維持する。エラーまたは子プロセス終了時は必ず状態を確定して抜ける。`session/load` の後は命令を引数なしで1度送って状態を読み、番として記録しない。前の起動が最後に知っていた goal は `--goal-prior-state` の state file から読む。動作の表と実測は [OpenCode](opencode-machine-adapter.md#goal)。

## `_session/steering` の差し込みの帰属

この呼び出しの応答は受付で、番の終わりではない。番の終わりは走っている `session/prompt` の応答（または goal 実行の終了状態）だけが表す。host は差し込みを走っている prompt の連なりに持ち、完了時に `session/prompt` で差し込む席と同じ形で記録する：`prompt_id` は最後に読まれた差し込み、`superseded_prompt_ids` は番を始めた prompt からの送信順。`active_prompt_id` も最後の差し込みを指す。

番・goal の開始時に `step = null`・`stepShown = false`・`openTools`・`stepEndedAfterTools = false` を初期化して `stepEpoch` を進める。`trackStep` は `messageId` の `/:(?:reasoning|text):\d+$/` を落として段 ID を揃え、tool 群完了後（`openTools` が空）に本文・思考なしで次の `tool_call` が始まった場合は `stepEpoch` を進めてそれ以前の差し込みを既読扱いにする。また goal が `active`・コマンド実行中・中断中の間は `wake()` を動かさず、空の inbox へ `prompt: []` を送らない。

| 差し込みの状態 | 事象 | 次の状態・記録 |
| --- | --- | --- |
| 呼び出し中 | `injected`、番が走っている | 連なりへ入る（未読。走っている段の `messageId` を控える） |
| 呼び出し中 | `injected`、番はもう終わっている | 起こす |
| 呼び出し中 | `promptRequired` かエラー | キューの先頭へ戻り、番の終わりの後に `session/prompt` で始まる |
| 未読 | 控えと違う段の本文か思考 | 読まれた |
| 未読 | 番の応答。caller の cancel もエラーも無い | 番を記録してから、未読全部を `session/prompt`（`prompt: []`）1本で起こす。その番は差し込みの番（`next_turn`）。起こした本文の ID は記録の `next_turn_prompt_ids` |
| 未読・読まれた | cancel・番のエラー・子プロセス終了 | その番の記録へ入る。何も起こさない |
| 呼び出し中 | 番の応答が先に来る | 番を記録し、呼び出しの応答まで `busy` のまま。`idle` は書かない |
| 呼び出し中 | cancel の後に `promptRequired` かエラー | `cancelled` で記録し、始めない |

呼び出しは1本ずつ。呼び出し中と、走っている段がまだ何も出していない間の `user` 行はキューで待つ（理由と実測は [OpenCode](opencode-machine-adapter.md) の Steer）。

更新前の host が動いている席（`--refuse-busy`）は、番の途中の行を断って `send_refused` を書く。送信側はその記録をハーネス名を見ずに読み、これまでどおり `AGENT_SEND_BUSY`（`not_started`）で返す。読まないと、断られた本文が送れた扱いになって消える。新しい host は書かない。

## in-flight prompt の状態遷移（N = ある `session/prompt`、N+1 = その後続）

待機中（parked）= N+1 を送る瞬間に、`pending` が空で、直近の tool call 以降に本文（`agent_message_chunk`）と `usage_update` の両方が出ている。`agy acp` は答え終えて背景タスクを待つ番の応答を、次の `session/prompt` が届くまで返さない。背景タスクの tool call はタスクが終わるまで `in_progress` のままなので、未終了の tool call の有無は見ない（agy 1.6.4 実機）。前面で実行中の tool には、終わるまで本文と `usage_update` が続かない（tool を呼ぶ段の `usage_update` は `tool_call` より前に出る）。`tool_call` / `tool_call_update` は両方の印を消し、`usage_update` の後の `agent_thought_chunk`（次の思考段）も消す。「コマンドの完了を待っています」と答え終えた後の steer は、その番が答えているので `next_turn` になる。

| N の状態 | 事象 | 次の状態・記録 |
| --- | --- | --- |
| in-flight | N+1 を送る | 後続あり（待機中かをここで確定） |
| in-flight（後続なし） | 応答 | `prompt_completed`（N） |
| 後続あり・待機中でない | N の応答（`cancelled`・エラーを含む） | 記録せず N+1 へ吸収（`superseded_prompt_ids`、送信順） |
| 後続あり・待機中 | N の応答が `end_turn` | `prompt_completed`（N）。N+1 は次の番 |
| 後続あり・待機中 | N の応答が `end_turn` 以外 | N+1 へ吸収 |
| 後続あり・待機中でない | N+1 の応答が先着 | N を N+1 へ吸収してから N+1 を記録。N の遅れた応答は無視 |
| どれでも | 子プロセス終了 | 待機中でない連なりは後続へ吸収し、残りを `transport_error` で記録 |

`prompt_completed` の `superseded_prompt_ids[0]` はその番を始めた prompt。observer はその id だけを自分の答えを持つ番（steer なら `next_turn`）と読み、他の吸収された id と記録本体の id は `same_turn` と読む。最後の prompt が背景タスク待ちで応答が無い間、host は時間切れも代わりの完了も作らず `busy` のままにする。次の `user` 行か `cancel` で抜ける。
