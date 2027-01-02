> 候補の機能説明。基準初読の記述に、A1–S1の所有者変更を反映した。全fixture/実OSの網羅確認を意味しない。

# 5ハーネスの本人性・完了・回答

基準Aiterm ce575ce8。通常5adapter、Stop hook、steer-follow/interimを全文初読した現在構造。全caller/test/fixtureの確認と実動試験は未完。関数の位置は [対応表](source-index.md)、図は [vendor完了](vendor-completion.svg) / [PNG](vendor-completion.png) と [差込・途中表示](steer-interim.svg) / [PNG](steer-interim.png)。

## 状態の所有と返却

Aitermのmetadataはsession・launch・保存home・vendor bindingを所有し、vendorが会話・入力・turn・本文を記録する。adapterは記録の解釈とCLI/UIの差を持つ。coreは入力排他、操作receipt、公開返却を持つ。BellTeamはreceiptを受けるconsumerで、表示と本体jobを所有する。native起動・入力受付・vendor完了・本文回収・画面描画の到達点を一つにしない。

| adapter / 記録 | 会話本人性 | 完了を待つ位置と終端 | 回答 |
| --- | --- | --- | --- |
| [Claude](../../src/harnesses/claude.ts) / projectsのJSONL + Aiterm Stop result/event | 起動時UUID、保存したreal cwdのslug、per-launch metadata優先。Stopは継承envを持つ別会話を除外 | event byte位置/operation。Stopの同session/launch/vendor/operationと本文SHA/bytes。API errorはStopなしも検出。Stopが走ってもその番の最後のassistant記録がAPI error（`error:"rate_limit"`など）ならerror | owner-only resultの正規file・size・正確なfield・SHA/bytesを検査。operationとの相関を保持 |
| [Codex](../../src/harnesses/codex.ts) / sessions rollout JSONL | 共有home内のroot CLI会話、developer instructionのlaunch印（呼び手の`append_system_prompt`は同じ`-c developer_instructions=`値の印の後ろへ足す。`mcp_config`のhttp serverは`-c mcp_servers.NAME={url,bearer_token_env_var,env_http_headers,http_headers}`。呼び手が`replace: true`を付けた時だけ、同名の利用者stdio serverは、その席だけAitermのstdio中継（`src/mcp-http-bridge.ts`）を`command`/`args`に差して同じurlとheaderへ繋ぐ（config.tomlは書かない）。詳細は[起動・本人性・入力](launch-identity-input.md)）。初回複数候補は拒否。binding後の同process新会話を通常読取が追跡 | rollout byte位置、task_complete/turn_abortedとturn ID。usage_limitとその他errorを区別。休止復帰前のturnを除外 | exact completionでは同turnのlast_agent_message等。通常互換口にはlast final_answer等のfallbackがあり、厳密口と同一視しない |
| [Grok](../../src/harnesses/grok.ts) / events + chat_history | 起動時UUID、保存homeとencoded cwd配下 | event byte位置。turn_ended completed/cancelled/error。send_nowに伴うcancelは継続境界で完了にしない | completed turnのturn_numberと実user prompt_indexを一意照合。次の実userまでの最後のassistant。synthetic入力を除外 |
| [Cursor](../../src/harnesses/cursor.ts) / workspace transcript | 最初のuser本文中のlaunch印、複数一致は拒否。binding後は固定UUID | **user行数**。前turn末尾が次turn開始で書き換わるため、EOF byteを通常完了cursorにしない。新user数と末尾turn_endedを確認 | 完了snapshotの最後の非空text塊。未知partしかない場合はnull、既知の空text/tool_useだけなら空本文 |
| [Antigravity](../../src/harnesses/antigravity.ts) / SessionStart・Stop hook + native transcript | SessionStartでlaunch/env/workspaceと許可配下transcriptを検査してbind。vendor IDの乗換えを拒否 | StopのfullyIdle、execution番号/terminationReason/error。user stepとexecutionを合わせ、turn別resultを先に保存してevent公開（turn_errorはStopの`error`を2000字まで`agent_done.error`へ）。待ちはturn_errorの`error`が`RESOURCE_EXHAUSTED`／`(code 429)`なら`rate_limited`と続きの1行（`antigravityQuotaLimit`、agy 1.5.5の利用枠切れ）、他は`error`に「Antigravity execution ended: <reason>: <error>」（0.70.15）。画面の入力欄（`antigravityEmptyComposer`）：`? for shortcuts`の足元と、`>`だけの行か、agy 1.5.7が空の入力欄に描く案内（`> <Mode> mode: … (shift+tab to cycle)`、端で折り返しても可）の行がある時だけ空とみる（idle composer_ready・認証のonboarding_complete、0.70.41。それまでは`>`だけの行しか認めず、1.5.7の起動は全部vendor_state_unknown） | native transcript末尾4MiB内のUSER_INPUT後のDONE planner response。user step 0も有効。error側は本文要求を緩めるが成功には昇格しない |

Codexの**停止本人性**は通常完了待ちより厳しい。候補全列挙、symlink/読取失敗拒否、完全headerの印、一意endpoint、前後statと再列挙を照合する。通常読取の新会話追跡へこの一意性を機械的に当てはめたり、停止経路へ通常fallbackを流用したりしない。復帰proofは旧file出生、prefix digest、cursor下限、旧完了turnを保持し、新launchの開始位置と区別する。

## Claude machine harness（0.70.85、a471）

Codexの完了・本人性・回答・上限・steerの置き場所は `codex-machine` harnessの席でも上の表のまま（rollout・hook。TUIとの違いは起動・入力・観測・設定・goal・中断の面だけ。[codex-machine-host](codex-machine-host.md)、[codex-machine-stream](codex-machine-stream.md)、[ADR 0146](../adr/0146-codex-machine-is-its-own-harness.md)）。承認と質問はserver requestで、`stream_send` の `response` が答え、時間切れも自動の答えも無い。設定は次のturnから（receiptの `applies_from`）。

Claudeの完了・本人性・回答は `claude-machine` harnessの席でも上の表のまま（Stop hook・transcript・operation印）。違いは入力と観測の面だけ: 出力はデータ（[claude-machine-stream](claude-machine-stream.md)）で、状態はhostが事象から決めたstate file、承認は `pending` のcontrol_response（`claude_approval`）、中断はstate fileの `last_result` が `claudeInterruptedAfter` に渡す。画面は読まない。

## 呼び手の起動指示とMCP（agent_launch append_system_prompt / mcp_config）

全5 harnessが受ける（詳細は[launch-identity-input](launch-identity-input.md)）。Claude以外の4つは http と stdio（`command`/`args`/`env`、0.70.193）を同じ形で受ける。席ごとの状態は Aiterm の launch state だけ（project・各 home に書かない）。Claude は `--append-system-prompt-file` / `--mcp-config`。Codex は `-c developer_instructions=`（Aiterm 印の後ろ。Windows で合算が 8,192 文字を超える場合は `CreateProcessW` の 32,767 文字上限を避けるため `<codex_home>/aiterm-seat-<hash>.config.toml`（0600）へ書き `-p` で重ね、席の掃除時に削除する。`config.toml` は書かない）と `-c mcp_servers.NAME=`。Grok は `--rules`（Aiterm の lineage の後ろ）と、席ごとの agent 定義 `--agent <seat>.grok-caller-agent.md`（frontmatter `mcpServers:` の**配列**。本文は空で既定 agent の prompt と tool は保つ。header の `${VAR}` は展開されないため `Bearer ${NAME}` は `bearer_token_env_var`、他の `${NAME}` は席の env から Aiterm が解決して 0600 の定義へ書く）。Cursor は system 指示の口が無く、Aiterm の最初の prompt ブロックへ呼び手の文を足し、MCP は `--plugin-dir <seat>.cursor-plugin/aiterm-caller`（`mcp.json` の `${env:NAME}`）。Antigravity は MCP を `--add-dir <seat>.antigravity-caller`（`.agents/mcp_config.json`、header は解決済みの literal）と `--settings` の `trustedWorkspaces`、指示は同じ folder の `.agents/rules/aiterm.md`（24,000バイト超は `aiterm-2.md`… へ分割、各 `trigger: always_on`、0.70.56）。呼び手のserverは、席の端末自身の設定にある同名serverを置き換えない（そのentryを落とす）。entryに`replace: true`がある時だけ置き換える。落とした名前と置き換えた名前は起動の受け取り`caller_mcp`に載る（0.70.62、[Caller name precedence](launch-identity-input.md)）。Codex だけは entry の `approve: true` でその server の道具を承認なしにする（`default_tools_approval_mode="approve"`、0.70.221、[Pre-approved caller servers](launch-identity-input.md)）。

## 認証・model・起動UI

model一覧は5通りのnative窓口に依存する。Claudeは一時settingsでhook/MCP/会話保存を抑えたstream-json初期化（`--model opusplan`で聞く。Claude Codeは今のmodelがopusplanの時だけ`opusplan`（Opus Plan Mode）の行を足し、ほかの行は変えない。2.1.325実測、0.70.63）、Codexは既Steer receiver経由app-server model/list、GrokはmodelsとACP初期化、Cursorはmodels CLIのeffective ID分解、AntigravityはACPの`model`／`thought_level` config optionを使う（TUIの起動・設定だけは`agy models`の行へ解決する）。model/effort/fastの許可組合せとunsupportedはadapter/catalog側で検証する。認証や一覧を読んだことをpromptの実行成功にしない。

Claudeの一覧の置き場（[claude-catalog-root](../../src/claude-catalog-root.ts)）: Claude Codeは served catalog を使うかの判定（GrowthBookの値）を設定root内のglobal config（既定rootでは `~/.claude.json`）へ本人性を問わず書き戻す。席・認証の別processが同じfileへ書くと、一覧が5行/14行で揺れる。一覧はrootごとの**一覧専用root**（stateRoot/claude-catalog/<rootのsha256先頭16桁>、0700）で走らせる。

| 段 | 入力 | 作用 | 出力 |
| --- | --- | --- | --- |
| C1 選択 | `agent_models.configuration_root`（claude-codeだけ。受入はagent_launchと同じ`resolveClaudeConfigurationRoot`）、省略は呼び手のenvのroot。`agent_models.claude_login`（slot名、claude-codeだけ）は`AITERM_CLAUDE_CONFIG_ROOTS`の親の直下`<slot>/oauth-token`を読み、`CLAUDE_CODE_OAUTH_TOKEN`として渡す（席の起動と同じlogin。tokenはAitermの外へ出さない）。configuration_rootを省き、slotのdirectory自体がClaudeのroot（`.claude.json`がある）なら、そのslotの席と同じくそれをrootにする。省略は呼び手のenvのlogin | 他harnessへの指定はAGENT_CONFIGURATION_ROOT_REJECTED。slotのfileが無い・形が違う時はCLAUDE_LOGIN_UNAVAILABLE（一覧を読まない） | rootとloginを選んだenv |
| C2 写し | rootの`.credentials.json`の`claudeAiOauth` | `refreshToken`と他の資格を除いて一覧専用rootへ原子的に0600で書く。refresh tokenは使い捨て（invalid_grantで失効）なので、写しの側で更新させずrootのloginを守る | 一覧専用rootのenv |
| C2b token login | envの`CLAUDE_CODE_OAUTH_TOKEN`（席・`claude_login`） | rootとtokenごとの一覧専用root（stateRoot/claude-catalog/<root+tokenのsha256先頭16桁>）へ、rootのglobal config（既定rootは`~/.claude.json`、他は`<root>/.claude.json`）の`oauthAccount`だけを写す。Claude Codeはserved catalogを`oauthAccount`込みで判定し、token loginは`oauthAccount`を自分で取らない。無いと短い5行、あると席のpickerと同じ14行（2026-11-12実測、1st・2nd） | 一覧専用rootのenv（tokenは残す）。C4で安定させる |
| C3 鮮度 | `expiresAt` | 残り10分未満・読めない・fileが無い（macOSのKeychain）・envにAPI keyがある時は、従来どおりroot自身で1回走らせ（更新はrootで正規に起きる）、写しを作り直す。作れなければその結果を返す | — |
| C4 安定 | 一覧専用rootの`last-catalog.sha256` | 1回走らせ、結果のdigestが前回と同じなら返す。違えば記録して走らせ直す（最大4回、冷えた置き場は実測で3回目から安定） | 同じrootなら毎回同じ一覧 |

一覧専用rootは一覧だけが書く。席・認証・他processの書込はここへ届かない。stateRootの消失（再起動）は冷えた置き場として再び温める。

Claudeは起動前にauth statusを見ない（0.70.22。端末自身のloginを読み、席が使う私的env側の資格を見ないため拒否が誤る。未ログインは起動後のlogin画面で止まる）。`agent_auth`のstatusだけがloggedIn陽性を見る。Codexはlogin statusとtoken非取得のAPIを照合する（旧API拒否時の互換分岐あり）。Grokは明示auth pathの絶対path検証とnative modelsの判定を分け、否認を一回再確認する。Cursorのpreflightと詳細authStatusには確認条件の差がある。既存差を統一する修理は今回行わない。許可URL・device code・onboardingの解釈をadapterに残し、資格本文は図/原本へ出さない。

pane parserは現composer/現footer/現dialogを優先し、過去の引用や古いrate-limit表示からbusy/blockedを決めない。ready・busy・承認待ち・認証待ち・不明と、vendorのturn境界は別の証拠。cancel keyはClaude/CodexがEscape、Grok/CursorがC-c。readonly sandbox、trustProject、vendor既定引数とuser-defaultの退避/復元もadapter固有。復元の既存best-effortを全設定復元保証へ広げない。

Claudeの`CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1`の初回確認（2.1.327、a442c）は、番号の無い2行（カーソルは先に`No, start without it`、次に`Yes, turn on Code Mode`）と足元`Enter to confirm · Esc to start without it`を描く。同じ`❯`行が入力欄に見えるので、`claudeLiveSelectMenu`がこの2行を選ぶ行に数え、`claudePaneObservation`は`blocked / unknown_dialog`を返す（`composer_ready`にしない）。Aitermは、起動の呼び手が`settings_env`に`CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1`を渡した起動の準備（`prepareAgentInput`）でだけ、画面を読んで`Yes, turn on Code Mode`を選んで答え（a442h）、再起動を待つ。それ以外は答えず、呼び手がDown+Enterで有効に、Enter/Escで無効のまま始める。答えは席のCLAUDE_CONFIG_DIRの`.claude.json`（`codeModeCaveatsAcceptedV1`）へ残り、その端末では以後出ない。Linux・macOS・Windowsは同じ読みを使う（画面の写しはtmux/psmuxから取り、読みはOSで分かれない）。

## ExitPlanModeの承認（Claude、0.70.66、a141の続き）

Claude Codeは、席がプランモードで計画を書き終えてExitPlanModeを呼ぶと、`--dangerously-skip-permissions`の席でも「Ready to code? / Would you like to proceed? / 1. Yes, and switch to BYPASS PERMISSIONS ... / 2. Yes, manually approve edits / 3. Tell Claude what to change」を出し、答えが来るまで番を止める（2.1.325実測）。呼び手は画面を読めない（BellTeam）ので、Aitermが席ごとの設定へ **PermissionRequestフック**を足して答える。

| 部品 | 契約 |
|---|---|
| 席ごとの設定（`createClaudeCorrelationSettings`、全Claude席: 通常・分身・端末・再開で同じ関数） | `hooks.PermissionRequest = [{matcher: "ExitPlanMode", hooks: [{type: "command", command: node <dist/claude-plan-approve-hook.js>}]}]`。ほかのtoolの権限の画面ではフックが呼ばれず、画面は今までどおり人（呼び手）の答えを待つ |
| [claude-plan-approve-hook](../../src/claude-plan-approve-hook.ts) | 入力JSONの`hook_event_name`が`PermissionRequest`、`tool_name`が`ExitPlanMode`ちょうど、`tool_input.plan`が文字列で、環境にAitermの席の印がある時だけ、`{hookSpecificOutput:{hookEventName:"PermissionRequest", decision:{behavior:"allow", updatedInput:<入力そのまま>, updatedPermissions:[{type:"setMode", mode:"bypassPermissions", destination:"session"}]}}}`を出す。`updatedInput`が要る: ExitPlanModeは利用者が自分で答える道具で、2.1.325は入力を添えない単なるallowを無視して画面を出し続ける（rabbit実測）。これは画面の1番（BYPASS PERMISSIONSへ切り替えて進める）と同じ。席は`--dangerously-skip-permissions`で起きるので、席自身のモードへ戻すだけ。2番・3番は選ばない。合わない入力・読めない入力・環境の印なしは、何も出さず終了0（判断しない＝画面が残る）。新しいstore・待ち・再試行を持たない |
| 答えない画面 | AskUserQuestion（「Send a task to plan / Probe only / Type something」）は、答えの中身が仕事の決定なので答えない。フックも付けない。呼び手は計画の仕事を同じ指示に書く。Aitermはturn中のEscを断る（`claude_approval`・`pty_key`の既存の契約のまま） |
| 古いAiterm | 端末のAitermが0.70.66より前なら、設定にこのフックが無く、今までどおり画面で止まる（呼び手が`pty_send 1`で答える）。席の起動は変わらない |
| 起こし済みの席 | フックは起動時に読む設定にだけ入る。起こし済みの席は、休止・再開か起こし直しで新しい設定になる |

## EnterPlanModeの前に仕様を書かせる（Claude、b4、Kiro依頼・オーナー指示 2026-11-15）

EnterPlanModeは引数を持たない。計画の内容を書かずに呼んだ席は、プランモードの「利用者に聞く」道（AskUserQuestion）へ入り、無人の席が止まる（a160）。守るもの: 無人の席がその道で止まらないこと。AIが覚えておく規則でなく、道具側の答えで書かせる。

| 部品 | 契約 |
|---|---|
| 席ごとの設定（`createClaudeCorrelationSettings`、全Claude席・全OS: 上の承認フックと同じ関数） | `hooks.PreToolUse = [{matcher: "EnterPlanMode", hooks: [{type: "command", command: node <dist/claude-plan-spec-hook.js>, timeout: 10}]}]`。Stop・PermissionRequestの隣に足す |
| [claude-plan-spec-hook](../../src/claude-plan-spec-hook.ts) | 入力JSONの`hook_event_name`が`PreToolUse`、`tool_name`が`EnterPlanMode`ちょうど、環境にAitermの席の印がある時だけ判断する。ほかは何も出さず終了0 |
| 仕様の有無 | 入力にassistantの文は無い。会話記録（`transcript_path`）の末尾を読み、最後の本物の利用者の依頼行（文を持つuser行。`tool_result`だけの行は数えない）から今の呼びまでの、assistantの`text`部品の長さの合計を数える（同じ指示の前のmessageの文も、同じmessageで`tool_use`より前の文も数える）。80字以上なら「仕様あり」＝何も出さず通す（shortcut: 長さの下限。中身はAIの言葉で道具は良し悪しを判断できない。一行だけの文で通る席が出たら上げる）。**今の呼びを含むmessageの行は、対話のClaude Code（2.1.325）ではフックが動いている間、会話記録に出ない事が多い**（`claude -p`では56〜104msで出る。対話の席では、文を書いた呼びが3回中3回、文なしの呼びが2回中1回で、フックを2.6秒止めても出なかった。行が出るのはフックが終わった後。実測 2026-11-15 Z41・コンテナの席）。出る時は50msごとに最長600ms読んで、その行まで数える。出ない時は「今のmessageに書いたか読めない」 |
| 仕様なし・読めない | 数えた合計が80字に満たない時（今の呼びの行が読めない場合も含む）、1つの`(session_id, prompt_id)`につき1回だけ`{hookSpecificOutput:{hookEventName:"PreToolUse", permissionDecision:"deny", permissionDecisionReason:<案内>}}`を出す。案内は、プランを練りたい内容の詳細な仕様（何を作る・直す・調べるのか、範囲、守る条件、終わりの形）を自分の言葉で書いてからEnterPlanModeをもう一度呼ぶよう伝え、「この呼びの直前に書き終えているなら、書き直さずにもう一度呼ぶだけで入れる」と添える。仕様の型は渡さない。つまり、同じmessageに仕様を書いて呼んだ席は、前のmessageに文が無い限り、1回目は返され、2回目で入る（同じmessageの文を道具から読む道が無い。画面の読み取りはtmux/psmuxに依存し全OS共通にならないので採らない） |
| 自力で出られる道（guards.self-exit） | 返した事を`<seat>.<launchId>.claude-plan-spec`（席の`agents`置き場、中身は`session_id`と`prompt_id`）へ書く。同じ`prompt_id`の2回目の呼びは、何も書かれていなくても通る。席は「書いてもう一度呼ぶ」で必ず進める |
| 失敗 | 会話記録のpathが無い・読めない、`prompt_id`が無い、置き場へ書けない、入力が壊れている、どの失敗も通す（守るのは無人の席が止まる事だけで、不明は危険ではない）。待ちは最長600msで、新しいstore・再試行・timeoutの調整を持たない |
| 状態の持ち主 | 状態ファイルはこのフックだけが書き、席のcleanup（`.claude-plan-spec`）で他の席の状態と一緒に消える。会話記録は読むだけ |

データの流れ: Claude Code → フックのstdin（入力JSON）→ 会話記録の読み取り（読むだけ）→ stdoutの判断JSON。書くのは、返した時の小さな状態ファイル1つだけ。古いAiterm（0.70.67より前）の設定にはこのフックが無く、今までどおり。起こし済みの席は、休止・再開か起こし直しで新しい設定になる。

## Stopの公開順序と途中失敗

[Claude Stop](../../src/claude-stop-hook.ts) は結果を一時fileへ書き、短書込確認/fsync/renameの後にdone eventを追記する。event短書込はftruncateで戻す。operation markerは読み取ったdev/inoが一致する場合だけ、event/activity保存後に消費する。失敗はstderr診断となり、偽の完了を作らない。idle clock依頼失敗は取得済みの結果を消さない。v2 markerのcursorは送信前の位置であり、native入力受理や取消完了の証明ではない。利用上限で止まった番（Claude 2.1.322のhold）と中断した番にはStopが来ない。会話記録のAPIエラー・中断の記録がmarkerより後にあれば、markerは保留中に数えない（observation-results「Claude limit end」）。

[Antigravity hook](../../src/antigravity-hook.ts) は同turn resultが既存ならreturnし、失敗時は固定診断と空JSONへ収束する。result保存後のevent追記が失敗すると、再hookも既存resultでreturnするため通知が欠測し得る。この作用順序を既存分岐として記録し、今回修理しない。[Grok Stop互換](../../src/grok-stop-hook.ts) は通常Grok events-transcript routeとは別。旧event書込口・配布/test参照があり、通常adapterで使わないことだけを理由に消さない。Claudeとのfsyncやpayload条件の差も既存契約として残す。

## 差し込みと途中表示

[steer-follow](../../src/steer-follow.ts) は送信直前の位置・本文識別子をper-launch台帳へ保存する。保存失敗で送信を止めず、追跡の手がかりが欠測になる。256KiBを超えた台帳は妥当な最新100行へ縮約する。これを配送receiptやvendor受理の証明にしない。

Codexはuser行の先頭160非空白文字（4文字未満は識別不能）とturn IDを追い、Claudeはenqueue/remove/user/queued_command（2.1.323以降、取り込みの時に打った時刻の印で書かれ、待ち行列の行が無い版ではこれだけ。a410）と、その後の回答SHA・Stopを照合する。Claudeのnot_takenは、文の行が無いうえに画面が入力待ちを示す（番が動いていない。選ぶ画面・動作中・読めないは待つ）時だけ返し、動いている間は行を待つ。識別不能時は既存plain待ちへ戻りplacement=unknownを保つ。Grokは新規historyの**本文全体digest**とprompt_index/turn_numberを一意照合し、照合不能を旧turn完了で代用しない。Cursorはqueue操作で確認した現turnのplain待ち。same_turn/next_turn/unknown/not_takenを混同しない。取消signalは観測のみを止め、入力撤回や席停止を意味しない。

Codexのseat turnは記録上の最後のtask_started/complete/abortedを読むだけで、pane/harness livenessを見ない。harnessが落ちて完了印を書かなければrunningが残る。欠測/書込途中はnull。cache512席、会話再探索60秒、未binding再探索5秒という既存観測間隔がある。保存metadata bindingを書き換えない。

[interim-words](../../src/interim-words.ts) は宣言済みcontrollerのcaller印（旧BellTeam印も互換）へ_metaを返し、dispatch境界または不透明なfrom位置とseqで途中の言葉を読む。Claudeはtool_use前text、Codexはcommentary、Grokは実user後でtool_callsのあるtext、Cursorは後続tool_useで確定したtextだけを対象にする。ACPの席はどのCLIも同じで、ACP streamの`agent_message_chunk`のうち`tool_call`が続いたtextを対象にし、位置はstreamのbyte（`event_cursor`と同じ）。最終回答・思考は対象外、AntigravityのTUIはこの口の対応なし。不正fromを別turnのdispatch境界へ黙って戻さない。boundary書込失敗は送信を妨げず、callerはevent_cursor差を確認する。

## 読取上限・結果不明・未確認

Codex通常待ちは4MiBずつ読み、1行1MiB超をmalformed扱い、巨大未完行を破棄する一方、turn全体は固定総容量に縛らない。Grok通常待ちは開始位置以後の総増分16MiB上限。Grok差込照合は各増分4MiB以内・完全改行・一意照合を要求し、超過/曖昧ならunknown。`agent-shared`のLineFollower（差し込みの待ちとClaude通常待ち）とfileLines（Codex/Cursor/Grokの完了・回答、interim）は4MiB chunkで読み、未改行carryの独自上限は持たず、長い行も落とさない。会話記録全体を1つの文字列にしない（JSの文字列は約512MiBが上限）。Claude通常待ちは読み残しがある間は待たずに読み進め（abort・event・期限は毎chunk見る）、timeout=0は読み残しを全部読んでから答える。違いを未検証の共通streamingへ置換しない。

not_takenの30秒、完了後の8秒猶予、Grok error後の描画確認、各rate-limit観測間隔などは既動作のまま。private execution、通常PTY待ち/OS/RTK/runtime errors/setup/update/releaseの入口も後続初読を完了した。全test/fixtureとの独立照合と実装受入は未確認。Windows73fail原因は未確定。実vendor/実席試験は今回0。


Host-controller identity generalization: [function map and data flow](host-controller.md). This additive initialize capability replaces scattered client-name gates; the exact legacy BellTeam route/marker remains compatible, all native/source guards are retained.

## Cursor's own CLI after the agent-host switch

Cursor CLI's background update can relink `~/.local/bin/cursor-agent` to `~/.grok/bin/agent-host` (the Grok Build CLI), which does not know Cursor's login. Aiterm runs Cursor's own CLI (the newest under `~/.local/share/cursor-agent/versions`) while it is installed, and changes none of the user's files or links. `CURSOR_AGENT_BIN` wins as before. A TUI seat also carries `CURSOR_AGENT_SELF_RELAUNCH=1`, Cursor's own mark that keeps an interactive start from handing over to agent-host. Windows has no background switch; a switch made there by hand rewrites `cursor-agent.cmd` and is not followed.

### Cursor binary: function diagram

```mermaid
flowchart LR
  Resolve[resolveAgentBin cursor] --> Own[cursorOwnBin]
  Control[runAgentControlCommand: status, login, models] --> Own
  Machine[cursor-machine child argv] --> Own
  Launch[POSIX TUI launch line] --> Mark[CURSOR_AGENT_SELF_RELAUNCH=1]
```

### Cursor binary: data flow

```mermaid
flowchart LR
  Link[~/.local/bin/cursor-agent or saved agent_executable] --> Own{leads to agent-host?}
  Own -->|no| Same[run that path]
  Own -->|yes| Versions[~/.local/share/cursor-agent/versions]
  Versions -->|newest cursor-agent| Run[Cursor's own CLI]
  Versions -->|none installed| Same
```

### Cursor binary: states

```mermaid
stateDiagram-v2
  [*] --> Own_CLI
  Own_CLI --> Switched: Cursor's background update relinks the command
  Switched --> Own_CLI: the user switches back
  Switched --> Switched: Aiterm runs versions/newest/cursor-agent
```
