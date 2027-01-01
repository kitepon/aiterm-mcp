# 停止キー（agent_stop）

`agent_stop`（`src/agent-stop.ts`）は、指定sessionと、その呼び先へ、末端から親の順に通常の停止キーを送る。順序は `src/execution-immediate-stop.ts` が持ち、同sessionへは一回だけ送る。`sent` はキーの受付で、中断の完了や会話の保持の証明ではない。closeや再試行はしない。

`core.interruptSessionNow` は登録済みのharness/name/launchを使い、認証の準備やtranscriptの欠測を停止の阻害条件にしない。native IDで同名の別席を避け、期待launchがあれば送る直前にも一致を確かめる。Claude/CodexはEscape、Grok/Cursor/Antigravity/OpenCodeはC-c。C-cはidleのCLI自体を終了し得るので、paneがbusyの時だけ送り、idleならidle、判別できなければ拒否する。休止席は同じlaunchがhibernatedと再観測できた時だけidleを返す。

呼び先の一覧が読めなくても、指定した席へのキーは送り、結果をpartialにする。キーの失敗は対象ごとにfailedにする。`pause_goals` は利用者起点の呼び出しだけが使え、子の目標停止を待ってから親を処理する。独立したrootは並行に進め、目標停止の結果が不明でもキーは送って、目標の結果は別の欄で返す。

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
- 端末の席は、動いていれば `pause_goals` の有無によらず端末の Aiterm の `agent_stop` を呼ぶ。端末が答えられない時だけ `pty_key` の `C-c` を送り、コマンドは残る。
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
