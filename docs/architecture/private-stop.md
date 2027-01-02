# 停止キー（agent_stop）

`agent_stop`（`src/agent-stop.ts`）は、指定sessionと、その呼び先へ、末端から親の順に通常の停止キーを送る。順序は `src/execution-immediate-stop.ts` が持ち、同sessionへは一回だけ送る。`sent` はキーの受付で、中断の完了や会話の保持の証明ではない。closeや再試行はしない。

`core.interruptSessionNow(name, expectedLaunchId)` は登録済みのharness/name/launchを使い、認証の準備やtranscriptの欠測を停止の阻害条件にしない。期待launchは `launchMatches` で照合し（`meta.launch_id === expectedLaunchId`、または `meta.resumed_from === expectedLaunchId` かつ `attempt.next_launch_id === meta.launch_id` の復帰中子世代を受け入れ、不一致は副作用の前に `EXECUTION_STALE_GENERATION` で拒否する）、native IDで同名の別席を避ける。入口で `cancelSessionSendGates(name)` を呼び、メモリ上のセッション別stop epochを進めて未書込みの `SendGate` を同期的に停止状態へ移したうえで、`setImmediate` で `AGENT_SEND_STOPPED`（`aiterm/send_effect = "not_started"`）を返し、`agent_stop` の応答を停止起因の `pty_send` エラーより先に届ける（進行中の `resumeAgentInLock` は途中放棄せず完了後に次の `gate.check()` で止まる）。dormant状態（`hibernated` / `stopping` / `resuming`）は `withAgentNativeOperation` の `AGENT_RESUME_UNCONFIRMED` → `KEY_SEND_FAILED` へ落とさず明示的に扱い、`pauseAgentGoalForStop` も `resuming` / `stopping` を `already_inactive`（`launchMatches` 不一致は `generation_replaced`）として返す。machine席（`isMachineSeat(meta)`）はTUI用の `C-c` 画面ゲートから除外してホスト状態を直接読み、TUI席は従来の画面ゲート（Claude/CodexはEscape、Grok/Cursor/Antigravity/OpenCodeはC-c。busyだけ送り、idleはidle、判別不能は拒否）を保つ。

呼び先の一覧が読めなくても、指定した席へのキーは送り、結果をpartialにする。キーの失敗は対象ごとにfailedにする。`pause_goals` は利用者起点の呼び出しだけが使え、子の目標停止を待ってから親を処理する。独立したrootは並行に進め、目標停止の結果が不明でもキーは送って、目標の結果は別の欄で返す。

## 停止の全体設計（SendGate取消・dormant・machine席・端末中継）

`bug-6a6fecc4f058`（`2027-01-02 23:18:41 JST`、`bot-2094dc6d` の休止復帰中 `agent_stop` が HTTP 502 `KEY_SEND_FAILED` を返し、停止後も `pty_send` が `10.856 s` 後に送信された障害）の恒久設計。図は [close-interrupt.dot](close-interrupt.dot) と対になる。

### 全体停止: 機能図（function diagram）

```mermaid
flowchart LR
  AS["agent_stop"] -->|"ローカル席"| INT["core.interruptSessionNow"]
  AS -->|"端末席"| RTS["agent-stop.ts: stopTerminalSeat"]
  INT --> LM["launchMatches 照合"]
  LM -->|"不一致"| STALE["EXECUTION_STALE_GENERATION"]
  LM -->|"一致"| CG["cancelSessionSendGates(name)"]
  RTS --> CG
  INT --> DORM{"dormant状態か?"}
  DORM -->|"hibernated(再観測一致) / stopping"| IDLE["outcome: idle"]
  DORM -->|"resuming"| RCHK{"machine席でbusy/blockedか?"}
  RCHK -->|"yes"| MINTR["driver.interrupt(seat, true)"]
  RCHK -->|"no (TUI含む)"| IDLE
  DORM -->|"failed(live native) / unknown"| UNCONF["EXECUTION_UNCONFIRMED"]
  DORM -->|"なし (live)"| NAT["interruptSessionNowInNative"]
  NAT --> MS{"isMachineSeat(meta)?"}
  MS -->|"yes (C-c画面ゲート除外)"| MST["driver.machineState(seat)"]
  MST -->|"idle / exited / prompt無しstarting"| IDLE
  MST -->|"busy / blocked / prompt有りstarting"| MINTR
  MINTR --> ACC["outcome: accepted"]
  MINTR -.->|"競合 STREAM_SEAT_NOT_RUNNING"| IDLE
  MS -->|"no (TUI席)"| TUI{"key === C-c?"}
  TUI -->|"yes"| SCR["captureScreen / agentPaneObservation"]
  SCR -->|"idle"| IDLE
  SCR -->|"busy"| SENDKEY["tmux send-keys"]
  SCR -->|"その他"| UNCONF
  TUI -->|"no (Escape)"| SENDKEY
  SENDKEY --> ACC
  RTS --> OBS["remote pty_observe"]
  OBS -->|"pause_goals または busy/blocked/agent_resuming/machine_starting"| RSTOP["remote agent_stop"]
  OBS -->|"idle/hibernated/missing (pause_goals無し)"| IDLE
  RSTOP -.->|"応答不能・busy時のみ"| RKEY["remote pty_key C-c"]
  RSTOP -.->|"応答不能・blocked/resuming/starting"| RFAIL["failed: TERMINAL_STOP_FAILED"]
  SG["SendGate (sendAgentMessage / sendRemote)"] -->|"check() / write()"| EPOCH["sessionStopEpochs照合"]
  EPOCH -->|"stop epoch進行済み・未書込み"| STOPPED["AGENT_SEND_STOPPED (PRE_SEND_CODES / not_started)"]
  PG["pauseAgentGoalForStop"] -->|"resuming / stopping"| AINACT["already_inactive (launchMatches不一致は generation_replaced)"]
```

### 全体停止: データフロー図（data flow）

```mermaid
flowchart LR
  IN["agent_stop 入力 (session_id, expectedLaunchId, pause_goals)"] --> INT["interruptSessionNow / stopTerminalSeat"]
  META[".agent.json / .lifecycle.json / .resume-attempt.json"] --> INT
  FIRST[".first-prompt ファイル有無・meta.initial_prompt・input.jsonl"] --> INT
  MSTATE["driver.machineState (acp/claude/codex state.json)"] --> INT
  INT -->|"stopEpoch++"| MAP["メモリ: sessionStopEpochs / openSendGates"]
  MAP -->|"同期判定 + setImmediate拒否"| SEND["進行中・待機中の pty_send (SendGate)"]
  SEND -->|"AGENT_SEND_STOPPED + aiterm/send_effect: not_started"| CALLER["呼出元 (BellTeam等)"]
  INT -->|"control cancel / interrupt (firstPrompt・queue破棄)"| HFILE["machine input.jsonl"]
  INT -->|"C-c / Escape (TUI席のみ)"| TMUX["tmux send-keys"]
  INT -->|"idle / sent / EXECUTION_STALE_GENERATION / EXECUTION_UNCONFIRMED"| CALLER
  RTS["stopTerminalSeat"] -->|"pty_observe 状態"| REM["リモート端末 Aiterm"]
  REM -->|"targets"| CALLER
```

### 全体停止: 状態遷移図（states）

```mermaid
stateDiagram-v2
  [*] --> Open: pty_send 開始
  Open --> Written: gate.write() と同期的書込み
  Open --> Expired: limit_ms 到達 / signal.abort
  Open --> Stopped: agent_stop (stopEpoch++)
  Written --> Written: agent_stop / limit_ms / signal (無視)
  Written --> Closed: 送信完了または失敗
  Expired --> Closed: 次のgateで停止 (resume完了後)
  Stopped --> Closed: 次のgateで停止 (resume完了後、setImmediate応答済み)
  Closed --> [*]
```

| 対象 | 状態 | 出来事 | 次 | 備考・異常時・再起動後 |
|---|---|---|---|---|
| `SendGate` | `open` | `gate.write()`（書込みと同期的） | `written` | `openSendGates` から解除 |
| `SendGate` | `open` | `limit_ms` 超過 / `signal.abort` | `expired` | `AGENT_SEND_BUSY`（`not_started`） |
| `SendGate` | `open` | `agent_stop`（`cancelSessionSendGates`） | `stopped` | 同期でepoch進行し以後通過不可。`setImmediate` で `AGENT_SEND_STOPPED`（`not_started`）を返し `agent_stop` 応答を先行させる。`direct()` は `expired`/`stopped` 後に `ordered()` へ落ちない。`before_send` 実行済みなら `unsent(error)` 後にロック解放 |
| `SendGate` | `written` | `agent_stop` / `limit_ms` / `signal` | `written` | 書込み済みターンは途中切断せず `interruptSessionNow` が中断を担う |
| `SendGate` | `stopped` / `expired` | 進行中 `resumeAgentInLock` 完了→次の `gate.check()` | `closed` | 復帰は途中放棄せず必ず完了させ、直後のゲートで確実に自己終了する。全epoch・gate集合はメモリ専用で再起動後は空（残留なし） |
| `agent_stop`（ローカル） | `hibernated` | 再観測も `hibernated`（`launchMatches` 一致） | `idle` | 不一致は `EXECUTION_STALE_GENERATION` |
| `agent_stop`（ローカル） | `stopping` | `readAgentLifecycle(meta).state === "stopping"` | `idle` | 既に閉じる／休止中のため `AGENT_RESUME_UNCONFIRMED` にしない |
| `agent_stop`（ローカル） | `resuming` | `cancelSessionSendGates` 済み | `accepted`（machine席が `busy`/`blocked`）/ `idle`（その他・TUI） | `resumeArgv` は初回promptを持たないため未書込み `SendGate` 取消で新プロンプト送信を防げる。`pauseAgentGoalForStop` は `already_inactive` |
| `agent_stop`（ローカル） | `failed`（live native有） / `unknown` | `agent_stop` | 拒否（`EXECUTION_UNCONFIRMED`） | fail-closed。推測で `idle` にしない |
| `agent_stop`（machine席） | `idle` / `exited` | `agent_stop` | `idle` | `exited` へは `appendInput` しない。競合 `STREAM_SEAT_NOT_RUNNING` も `idle` |
| `agent_stop`（machine席） | `starting`（初回prompt無し） | `agent_stop` | `idle` | `meta.initial_prompt` が `none`/`done`、`input.jsonl` が空、`.first-prompt` ファイル不在 |
| `agent_stop`（machine席） | `starting`（初回prompt有り） | `agent_stop` | `accepted` | `meta.initial_prompt` が `none`/`done` 以外、`input.jsonl` が非空、または `.first-prompt`（stateファイルか `claude_settings` の隣）存在時に control `cancel`/`interrupt` を追記。ホストの扱いは下の「machine host の開始中の停止」 |
| `agent_stop`（machine席） | `busy` / `blocked` | `agent_stop` | `accepted` | ACP `session/request_permission` 承認待ち（`blocked`）も TUI `C-c` ゲートを通さず構造化 `cancel` で止める |
| `agent_stop`（TUI席） | `idle` / `busy` / その他 | `agent_stop`（`C-c` harness） | `idle` / `accepted` / 拒否（`EXECUTION_UNCONFIRMED`） | 既存規則を維持（`Escape` harness は `Escape` 送信） |
| `agent_stop`（端末席） | `pty_observe` 結果 | `stopTerminalSeat` | 端末側 `agent_stop` / `idle` / フォールバック `pty_key C-c` | 先にローカル中継 `SendGate` を取消。`pause_goals` または `busy`/`blocked`/`agent_resuming`/`machine_starting` は端末側 `agent_stop` へ転送。端末応答不能時の `pty_key C-c` は `busy` のみ。`blocked`/`agent_resuming`/`machine_starting` は鍵を送らず `failed`（`TERMINAL_STOP_FAILED`）で、`idle` を返さない |

**machine host の開始中の停止**

- `codex-machine-host`: turn がまだ無い interrupt は `firstPrompt` と待機queueを破棄する。`turn/start` の返事待ち（`starting && turnId === null`）なら `pendingInterrupt` を控え、返事が来た直後に `turn/interrupt`（`end_commands` の後始末を含む）を送る。
- `codex-machine-host`: turn がある interrupt でも、開始を待つ行は先に破棄する。
- `acp-machine-host`: `cancel` は `firstPrompt` と `firstPromptText` を消し、消した時は `cancelled: true` を返す。
- `claude-machine-host`: state が `starting` の `control_request` `interrupt` は `firstPrompt` を消して成功の `control_response` を自分で書き、初期化前の claude の stdin へは渡さない。
- `sendInitialAgentPrompt`（`agent_launch` の `prompt`）: 起動・復帰の前のstop epochを持つ `SendGate` を通す。停止されると本文を書かずに `AGENT_SEND_STOPPED` で終わり、`initial_prompt_delivery` は `not_sent` / `stopped` になる。

machine席の `idle` は、hostがまだ読んでいない入力が `input.jsonl` に残る間は `busy` として扱う（その入力がturnを始め得る。書込み済みの送信を停止が取りこぼさない）。

再起動時はディスク上の `.lifecycle.json` と `.resume-attempt.json` をそのまま読み直し、メモリ上の `sessionStopEpochs` と `openSendGates` は再構築しないため古い停止指示が残らない。

## Codexの止めた番のコマンド

Codex（0.180.0で確認）は、番を中断しても、その番が走らせたshellのコマンドをthreadの「background terminal」として動かし続ける。停止キーやinterruptに続けて、Codex自身の口でそれを終わらせる。AitermはprocessをkillしないのでCodexの外と他の席の仕事には触れない。

### Codex stop: function diagram

```mermaid
flowchart LR
  AS[agent_stop] -->|停止キーの前に尋ねる| C[core.endInterruptedCodexCommands]
  AS -->|Escape| TUI[TUIの席のcodex]
  C -->|キーの後に /stop| TUI
  AS -->|端末の席は端末のagent_stop| RA[端末のAiterm]
  RA --> C
  AS -->|interruptに end_commands| IN
  PK[pty_key] -->|interruptだけ| IN
  IN[interruptのcontrol行] --> H[codex-machine-host]
  H -->|turn/interrupt の後に list・terminate| APP[codex app-server]
```

### Codex stop: data flow

```mermaid
flowchart LR
  APP[app-server] -->|item/started commandExecution| H[host: その番のcommandのitem id]
  H -->|turn/interrupt| APP
  H -->|thread/backgroundTerminals/list| APP
  H -->|その番のitem idのprocessIdだけ terminate| APP
  SCREEN[TUIの画面] -->|キーの前にbusyか| C[core]
  C -->|番が終わり入力欄が空なら /stop| TUI[TUI]
  C -->|打てなければ targetの error: COMMAND_STOP_UNCONFIRMED| R[agent_stopの返事]
```

- 機械の席（codex-machine）は、`agent_stop` の interrupt（`end_commands`）で、止めた番のコマンドだけを終わらせる。前の番がわざと残したものは残す。
- TUIの席は app-server がTUIのprocessの中にあり、外から呼べないので、`/stop` を打つ。`/stop` はその席の background terminal を全部終わらせる。止める前に番が動いていなかった席には打たない。
- 入力欄に下書き（中断で戻った順番待ちの文を含む）があれば、壊さないために打たない。コマンドは残り、返事の `error` が知らせる。
- TUIの席の `/stop` は、前の番がわざと残した background terminal も終わらせる（Codex にその番の分だけを終わらせる口が TUI に無い。オーナーの裁定 2027-01-02）。
- 端末の席は、動いていれば `pause_goals` の有無によらず端末の Aiterm の `agent_stop` を呼ぶ。端末が答えられない時だけ、`busy` なら `pty_key` の `C-c` を送り（コマンドは残る）、`blocked`・復帰中・起動中なら `failed` を返す。
- `pty_key` の停止キーは鍵だけを送る（機械の席も番の中断だけ）。

### Codex stop: states

```mermaid
stateDiagram-v2
  [*] --> TurnRunning
  TurnRunning --> LeftRunning: interrupt / 停止キー
  LeftRunning --> Ended: terminate / /stop
  LeftRunning --> Ended: コマンドが自分で終わる
```

| 状態 | 出来事 | 次 |
|---|---|---|
| 番が動いている（コマンドあり） | interrupt／停止キー | 番は中断、コマンドは動作中 |
| 番は中断、コマンドは動作中 | terminate／`/stop` | コマンド終了 |
| 番は中断、コマンドは動作中 | 終わらせられなかった（入力欄に下書き、app-serverのerror） | そのまま。コマンドは自分で終わるまで動く |
| 番が動いていない | interrupt／停止キー | 何もしない |
