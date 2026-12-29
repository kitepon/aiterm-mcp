# Codex machine launch mode（cm-aiterm-elegg、0.70.124）

> 現在図。Aitermの harness `codex-machine`（機械Codex、`agent_launch(harness: "codex-machine")`）で起こしたCodex席の構造。オーナー裁き（2026-11-29）: T3 Codexと同じく `codex app-server`（JSON-RPC）を機械の口にし、BellTeamの機能は全て保つ。形は [claude-machine-host](claude-machine-host.md)（a471）と同じ。実測の事実表は `docs/cm-spike-facts-20261129.md`（エレグ席のdocs）、トロニー氏の裁定は Lattice `cm-rule-tronie`。データの契約は [codex-machine-stream](codex-machine-stream.md)、採用理由は [ADR 0146](../adr/0146-codex-machine-is-its-own-harness.md)。実装は `src/codex-machine.ts`、`src/codex-machine-host.ts`、`src/codex-machine-stream.ts`、`src/machine-seat.ts`（`core.ts` からの機械席共通ディスパッチ）、`src/harnesses/codex-machine.ts`、`src/core.ts`、`src/codex-parent-receiver.ts`、`src/index.ts`。

## 分けた物

- `codex`（TUI）harness（`harnesses/codex.ts` ほか）は画面を読む形のまま、machineを知らない（例外は2点のみ: rolloutの持ち主判定 `codexRootOrigin` の `originator: aiterm_codex_machine` と、`codex-machine` 席で `thread/revert` が成功した時だけ `codex-machine-state.json` の `reverted_rollout` を `sessions/` 配下かつ `session_meta.payload.id === vendor_session_id` で検証して後継rolloutへ切り替える処理。切替前の旧cursorは旧rolloutへ束縛したままにし、新rolloutへ誤適用しない）。machineの起動・観測・入力・設定・Goal・中断・終了は `harnesses/codex-machine.ts`（と host・stream・coreの継ぎ手）にある。共有するのは、binary・login・rollout file・hook・transcriptの読み手（file）だけ。完了・親配送の受け側・上限・steerの置き場所（same_turn / next_turn）は、TUI席と同じ **rolloutとhook** から読む。

## 機能図（誰が何をするか）

| 部品 | 実コード | 責務 | 変えないもの |
| --- | --- | --- | --- |
| 呼び手の入口 | `index.ts` `launchAgent` | `agent_launch` の `harness` に `codex-machine`。別端末が0.70.124未満なら `REMOTE_AITERM_TOO_OLD`（何も送る前に）。公開の `harness` は `codex-machine`、`vendor`・`provider` は `codex` | 他のharnessの公開tool・receipt・エラーの形 |
| 起動の判断 | `core.ts` `prepareAgentLaunch` / `resumeAgentInLock` | metadata `codex_harness: "codex-machine"`（`kind` は `codex` のまま）。wakeは名指しのharnessか保存したrecipeの `harness`。同じ会話IDで `codex-cli` ⇄ `codex-machine` の両方向に再開。**resume前に、同じthread idを名指す自分のTUI codex processだけを終わらせる**（`endOwnLeftoverTuiCodex`、書き込み権の自力の出口） | 席の本人性・世代・native作成の順 |
| 起動行 | `harnesses/codex-machine.ts` `codexMachineAgentArgv` | paneで `node codex-machine-host.js --stream-file … --input-file … --state-file … --mode new|resume|fork --cwd … [--thread] [--model] [--sandbox] [--first-prompt-file] -- codex <TUIと同じ-c> app-server`。modelはthreadへ、firstの発言は0600のfileで | caller files・lineage・hook route |
| 持ち手 | tmux（Linux・Mac）/ psmux（Windows）の席 | hostとcodex app-serverのprocessだけを持つ。**全OSで同じ**。モジュール入れ替え・launcher終了を越える | native session作成・rollback・本人性 |
| host | `codex-machine-host.ts` | `codex app-server` をstdio pipeで持つ。stdoutの行を**そのまま**stream fileへ。input fileの行を決まった語彙でJSON-RPCへ（user→`turn/start`か`turn/steer`、control→interrupt・overrides・goal、response→server requestの答え）。thread open（`thread/start|resume|fork`）の後に `hooks/list` で信頼されないhookを調べ、stateへ。**承認も質問も自分では答えず、時間切れも付けない** | codex本体（無改造） |
| データ路 | `codex-machine-stream.ts`、公開tool `stream_read`・`stream_send` | 行を読む（cursor）、型の許可表を通った行だけ送る。`stream_read` / `stream_send` はClaude machine席と同じ名前・同じ形 | terminal席の既存tool |
| 内側の観測 | `core.ts` `captureScreen` / `observeNativeSession`（machine席だけ） | state fileの状態を1行（`[aiterm-machine] state=…`）で渡す。どこにも描かれず、paneは読まない。`agent-screen-observation.ts` が `codex` でも先にmachineの読み手へ渡す | 観測・休止判定の分岐 |
| 既存toolの内側 | `submitAgentComposerText`、interrupt、`agent_configure`、`agent_goal`、`pty_close`、親配送 | user messageをinput fileへ（receiptは `agent_dispatch` / `agent_steer`）、interruptをcontrol行へ、model/effort/fastを**次のturnから効く**overridesへ（receiptの `applies_from: "next_turn"`）、goalのget/set/clearをhost経由の `thread/goal/*`、Codex親への配送はthread idで席を探してuser行へ（socketは無い） | pty_send・steer・wait・親配送の契約 |

state fileの置き換えは `machine-state-file.ts`（[claude-machine-host](claude-machine-host.md)）。

## データの流れ

```
caller ─ agent_launch(harness) ─> core.prepareAgentLaunch ─> metadata.codex_harness, recipe.harness
core ─ typed launch line ─> native shell ─> node codex-machine-host.js ─ spawn ─> codex <-c …> app-server (stdin/stdout pipes)
host ─ initialize, initialized, thread/start|resume|fork, hooks/list ─> app-server ; replies ─> host ─ state.started / state.untrusted_hooks ─> <launch>.codex-machine-state.json ─> launch receipt (未信頼のhookを載せる、断らない)
app-server stdout ─ line, unchanged ─> host ─> <launch>.codex-stream.jsonl ─> stream_read (cursor) ─> caller
app-server ─ server request (approval / question) ─> host ─ state.pending (offset/end) published first ─> state ; then the line ─> stream  ; no answer, no timeout
caller ─ stream_send / pty_send / agent_stop / agent_configure / agent_goal ─> <launch>.codex-input.jsonl ─ host ─ JSON-RPC ─> app-server
host ─ state derived from events ─> <launch>.codex-machine-state.json ─> stream_read.state, pty_observe, send gates
codex ─ rollout (sessions/…/rollout-*.jsonl) + hooks ─> wait / parent delivery / limit reader (unchanged files, same readers)
child seat result ─ submitCodexParentAnswer ─ thread id → codex-machine seat ─> <launch>.codex-input.jsonl (user line, turn/steer when a turn runs)
```

## 状態遷移・失敗の扱い

[codex-machine-stream](codex-machine-stream.md) の「状態遷移」「失敗の扱い」。要点: idleは `turn/completed`（stop hookはその前に終わる）。blockedはserver requestの待ち（`pending`）で、答えるまで出ない（時間切れも自動の答えも無い）。host／codexが落ちたら `exited`、次のdeliveryで同じ会話IDからwake。起動に失敗した新規launchは席を閉じて `AGENT_MACHINE_UNAVAILABLE`。

## 裁定（トロニー氏、cm-rule-tronie）の置き場

(a) model/effort/fastは次のturnから（receipt）。(b) `approval_policy=never` のまま、質問・承認はstreamのserver requestと `stream_send` の `response`、待ちは `pty_observe` の `blocked`。(c) 未信頼hookは起動receiptへ、断らない。(d) 書き込み権（Codexの鍵）を保ち、席はTUIかmachineの一方。machine起動のresume前に自分の古いTUI codexを終わらせる。(e) 中断・killの後の自動継続は無い。

## 範囲外・未測定

本物の利用上限とアカウント切替（偽の応答だけで確認）、Fastの実際の速さ、Windowsでssh/ログオフが終わった後の席の生存（fox試験席で測る）。
