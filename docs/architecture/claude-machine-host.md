# Claude machine launch mode（a471、0.70.84）

> 現在図。Aitermの harness `claude-machine`（機械Claude、`agent_launch(harness: "claude-machine")`）で起こしたClaude席の構造。0.70.82・0.70.83は、hostがstreamを画面へ描き、Aitermがpaneから読み戻す形だったが、オーナーの裁き（2026-11-20 20:0x JST、ruling 13）で**データの素通し**へ替えた（[ADR 0143](../adr/0143-machine-seat-stream-is-data.md)）。データの契約は [claude-machine-stream](claude-machine-stream.md)。採用理由の元は [ADR 0142](../adr/0142-claude-machine-launch-mode.md)。実装は `src/claude-machine.ts`、`src/claude-machine-host.ts`、`src/claude-machine-stream.ts`、`src/machine-seat.ts`（`core.ts` からの機械席共通ディスパッチ）、`src/harnesses/claude.ts`、`src/core.ts`、`src/index.ts`。

## 分けた物（ruling 14、[ADR 0144](../adr/0144-claude-machine-is-its-own-harness.md)）

`claude`（TUI）harnessのコード（`harnesses/claude.ts` ほか）は a471 より前の形で、machineを知らない。machineの起動・観測・入力・承認・設定・Goal・中断・終了は `harnesses/claude-machine.ts`（と host・stream・coreの継ぎ手）にある。共有するのは、binary・login・session file・hook・transcriptの読み手（file）だけ。観測の振り分け（`agent-screen-observation.ts`）が、machineの1行の状態を先に `claude-machine` の読み手へ渡す。

## 機能図（誰が何をするか）

| 部品 | 実コード | 責務 | 変えないもの |
| --- | --- | --- | --- |
| 呼び手の入口 | `index.ts` `launchAgent` / `launchRemoteAgent` | `agent_launch` の `harness` に `claude-machine`（`interface` 引数は0.70.85で廃止）。別端末が0.70.85未満なら `REMOTE_AITERM_TOO_OLD`（呼び手側で、何も送る前に）。この席の公開の `harness` は全て `claude-machine`、`vendor`・`provider` は `claude` | 他のharnessの公開tool・receipt・エラーの形 |
| 起動の判断 | `core.ts` `refuseCallerInput` / `prepareAgentLaunch` / `resumeAgentInLock` | 新規はmetadata `claude_harness: "claude-machine"`（vendorの `kind` は `claude` のまま: hook・transcript・完了・親配送の記録はvendor共通のfile）。wakeは名指しのharnessか保存したrecipeの `harness`（同じ会話IDで `claude-code` ⇄ `claude-machine` の両方向に再開） | 席の本人性・世代・native作成の順 |
| 起動行 | `harnesses/claude-machine.ts` `claudeMachineAgentArgv` | paneで `node claude-machine-host.js --stream-file … --input-file … --state-file … --replay-user-messages [--deny-questions] -- <claudeのargv>`。claudeのargvはTUIの時と同じ。forkは `--deny-questions` | hook・caller files・lineage |
| 持ち手 | tmux（Linux・Mac）/ psmux（Windows）の席 | **全OSで同じ**: hostとclaudeのprocessだけを持つ。入出力の道ではない（pane入力も画面読みも無い） | native session作成・rollback・本人性 |
| host | `claude-machine-host.ts` | claudeをpipeで持つ。stdoutの行を**そのまま**stream fileへ追記、input fileの行を**そのまま**stdinへ、事象から状態をstate fileへ。initializeの後、thinkingの要約を有効にする（`set_max_thinking_tokens`）。ExitPlanModeは許可、forkのAskUserQuestionは即deny。`system/status` の `permissionMode` を覚え、`plan` の間のtool許可確認（AskUserQuestion以外）は人へ回さず `allow` で答える（[claude-machine-stream](claude-machine-stream.md) の「プランモード」）。claudeの会話記録の `silent_turn_reminder` を見つけたら、答えの行の前に印の1行を足す（[claude-machine-stream](claude-machine-stream.md) の「促しへの返事の印」） | claude本体（無改造） |
| state fileの書込 | `machine-state-file.ts`（claude・codex・ACPのhost共通） | 一時fileを書いて置き換える。Windowsは読み手が開いているfileの置換を断る（EPERM等）ので、読み手が閉じるまで同期で置換し直す（10秒を超える断りは本物の権限異常として投げる）。claude hostは、終わったclaudeへの書込の失敗（EPIPE）では落ちず、claudeの終了で状態を決める | state の中身の判断 |
| データ路 | `claude-machine-stream.ts`、公開tool `stream_read`・`stream_send` | 行を読む（cursor）、型の許可表を通った行だけ送る | terminal席の既存tool |
| 内側の観測 | `core.ts` `captureScreen` / `observeNativeSession`（machine席だけ） | Aitermの内部の観測（`pty_observe`・送信の門・休止判定）は全harness共通で画面文を読むため、machine席にはstate fileの状態を1行の形（`[aiterm-machine] state=…`）で渡す。**どこにも描かれず、paneは読まない** | 観測・休止判定の分岐 |
| 既存toolの内側 | `submitAgentComposerText`、interrupt、`agent_configure`、`agent_goal`、`claude_approval` | machine席では、user messageをinput fileへ、interruptをcontrol_requestへ、model/effort/fastをcontrol_requestへ（答えはstreamから読む）、`/goal …` をuser messageへ、tool許可を `pending` のcontrol_responseへ。receiptの形は同じ | pty_send・steer・wait・親配送の契約 |

## データの流れ

```
caller ─ agent_launch(harness) ─> core.prepareAgentLaunch ─> metadata.claude_harness, recipe.harness
core ─ typed launch line ─> native shell ─> node claude-machine-host.js ─ spawn ─> claude -p (stdin/stdout pipes)
claude stdout ─ line, unchanged ─> host ─> <launch>.claude-stream.jsonl ─> stream_read (cursor) ─> caller
claude stdout ─ system/status permissionMode ─> host (remembers) ; can_use_tool while permissionMode=plan (not AskUserQuestion) ─> host ─ control_response allow, input unchanged ─> claude stdin (nothing reaches state.pending)
claude stdout ─ can_use_tool that waits (not auto-answered) ─> host ─ state.pending (offset/end = where the line will sit) published first ─> <launch>.claude-state.json ; then the line ─> <launch>.claude-stream.jsonl  (a reader that sees the line in the stream, then reads the state, always finds it pending; N102)
host ─ after the initialize reply, control_request get_settings ─> claude ─ control_response applied {model, effort} ─> host ─ state.started ─> <launch>.claude-state.json ─> core.recordStartedSettings (a seat launched with no model/effort; also run by the idle check) ─> meta.model + resume template ─> resume recipe (a seat without it cannot hibernate or wake; a TUI seat gets the same from its start banner)  (a477)
host ─ after each answered set_model / apply_flag_settings and after each result, get_settings again ─> claude ─ applied {model, effort} + effective.fastMode ─> host ─ state.applied (null while owed) ─> <launch>.claude-machine-state.json ─> core idle check (lifecycle-state-ownership.md)
claude transcript (<config>/projects/<slug>/<session_id>.jsonl) ─ new attachment silent_turn_reminder ─> host ─ one marker line, before the answer's first assistant/message_start line ─> <launch>.claude-stream.jsonl
caller ─ stream_send / pty_send / agent_stop … ─> <launch>.claude-input.jsonl ─ line, unchanged ─> host ─> claude stdin
host ─ state derived from events ─> <launch>.claude-machine-state.json ─> stream_read.state, pty_observe, send gates
claude ─ Stop hook (settings) ─> claude-stop-hook ─> result/event files ─> wait / parent delivery (unchanged)
claude ─ system/hook_started·hook_response (Stop) ─> host (the set of Stop hooks the turn waits for) ; claude ─ command_lifecycle started, or the caller's user line while no turn is open ─> host ─ drops the previous turn's unanswered Stop hooks ─> state (idle after the new turn's result)
```

## 状態遷移・失敗の扱い

[claude-machine-stream](claude-machine-stream.md) の「状態遷移」「失敗の扱い」。要点: idleは `result` と、今のturnで始まったStop hookの応答がそろってから（次のturnが始まったら、前のturnの未応答のStop hookは捨てる）。blockedは `can_use_tool` または MCP `elicitation` の待ち（`pending`）。host／claudeが落ちたら `exited`、次のdeliveryで同じ会話IDからwake。起動に失敗した新規launchは席を閉じて `AGENT_MACHINE_UNAVAILABLE`。

## 閉じた席のfile（claude・codex・ACPの機械席共通）

closeはnative席を終わらせて席のfileを消し、hostはその後でCLIの終了を受けて最後の状態を書く。消えた席のfileを書き戻さないように、closeはstreamを先に消し、hostは状態を書いた後でstreamが無ければ今書いたfileを消す。どちらが先でもfileは残らない。待ち・lock・時間は持たない。agent記録・lifecycle・resume attemptが無く、生きた席でもない名前に残った機械席のfileは、保存席の整理（`retireSavedAgentSessions`）が消す（`fork-source.json` は対象外）。

### 閉じた席のfileの機能図

```mermaid
flowchart LR
  close[core cleanupAgentState] -->|streamを先に削除| files[(agents dir)]
  host[machine host] -->|writeMachineStateFile| files
  sweep[core retireSavedAgentSessions] -->|記録の無い名前の機械席file| files
```

### 閉じた席のfileのデータの流れ

```mermaid
sequenceDiagram
  participant C as close
  participant H as host
  participant D as agents dir
  C->>H: native席を終了（hangup）
  C->>D: stream、続けて他のfileを削除
  H->>D: CLIの終了を受けてstateを書く
  H->>D: streamが無ければstateを削除
```

### 閉じた席のfileの状態遷移

```mermaid
stateDiagram-v2
  [*] --> live: launch（agent記録、続けてhost）
  live --> live: 状態の書込（streamあり）
  live --> removed: close / retire
  removed --> removed: 遅れた状態の書込（書いて消す）
  live --> leftover: 記録だけが失われた
  leftover --> removed: 保存席の整理（生きた席でない）
```

## 範囲外・未測定

本物の利用上限とfast、席の実環境でMCPが繋がる様子、Mac のKeychainだけのlogin。Code Modeは `-p` に無い（`settings_env` は受けて効果だけ無視）。
