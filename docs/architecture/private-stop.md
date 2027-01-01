# 停止キー（agent_stop）

`agent_stop`（`src/agent-stop.ts`）は、指定sessionと、その呼び先へ、末端から親の順に通常の停止キーを送る。順序は `src/execution-immediate-stop.ts` が持ち、同sessionへは一回だけ送る。`sent` はキーの受付で、中断の完了や会話の保持の証明ではない。closeや再試行はしない。

`core.interruptSessionNow` は登録済みのharness/name/launchを使い、認証の準備やtranscriptの欠測を停止の阻害条件にしない。native IDで同名の別席を避け、期待launchがあれば送る直前にも一致を確かめる。Claude/CodexはEscape、Grok/Cursor/Antigravity/OpenCodeはC-c。C-cはidleのCLI自体を終了し得るので、paneがbusyの時だけ送り、idleならidle、判別できなければ拒否する。休止席は同じlaunchがhibernatedと再観測できた時だけidleを返す。

呼び先の一覧が読めなくても、指定した席へのキーは送り、結果をpartialにする。キーの失敗は対象ごとにfailedにする。`pause_goals` は利用者起点の呼び出しだけが使え、子の目標停止を待ってから親を処理する。独立したrootは並行に進め、目標停止の結果が不明でもキーは送って、目標の結果は別の欄で返す。
