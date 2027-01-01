# Aiterm design

Codex会話復帰のreadinessは既定50秒を割り当て、部分描画の後も連続安定確認を行う。呼出元の明示期限を優先し、他harnessと新規起動・通常dispatchは従来の予算を使う。通常復帰と適格なfailed同native復帰は既存の同じ処理を通り、native本人性・会話・設定・未送信/不明の契約は維持する。予算はreadiness段階だけに適用する。

## 通常配送と停止

通常MCPの28 toolsは既存のterminal/harnessへ直接渡す。execution graphへの登録、participant宣言、
shared writer lockの取得・待機を配送条件にしない。記録の欠測や旧lock fileで本文を拒否しない。
旧execution-native-server（0.70.119で削除）の後は、native-entryが標準の配送handlerを使い、agent_stopだけを追加する。
agent_executionとagent_execution_rootsをこの入口へ登録しない。本体は旧ExecutionBridgeの先行登録を要求しない。

親hookのClaude/Cursor/Codex入口は通常providerを直接呼ぶ。execution workerやdelivery_admissionを渡さない。
旧native hook設定は通常のparent-hook scriptへ移行し、他製品のhook・履歴を保持する。

agent_stopは指定sessionと既存agent metadataのparent_session_idを使い、末端から通常の中断キーを送る。
共有execution graphの読書き、writer lock、fsync、journal、記録整合性の確認待ちは行わない。
親子情報を読めなくても指定rootへはキーを送る。各宛先の送信結果を返し、キー受付を終了証明にしない。
会話をclose/killせず、本文の自動再送や追跡記録の未送信化を行わない。

旧共有受付の設計は撤回した履歴として
[archive](https://github.com/kitepon/aiterm-mcp/blob/main/docs/archive/20261024-retired-shared-execution-admission.md)へ移した。

## 目的と所有

Aitermは、AIがローカルshell、SSH、container、REPL、別agentの対話TUIを、再接続可能な永続PTYとして
操作するstdio MCP serverである。install、session、state、schema、diagnostics、recovery、releaseは
このrepositoryが所有し、外部の工場管理製品がなくても単独で動く。

## 導入と登録

`aiterm-setup`はglobal packageからだけ実行し、依存準備、公開MCP経由の端末実行、
検出したAIのユーザー設定への登録と読戻しを連続実行する。npm lifecycleでユーザー設定を変更しない。
共通の順序と結果は`src/setup.ts`、公式package managerとOS差は`src/setup-platform.ts`、
各AIの登録形式は`src/setup-integrations.ts`が所有する。既存の他サーバーは保持し、
Claude／CursorのJSONは参照先を原子的に更新して変更前backupを残す。Codex／Grokは公式CLIで登録・確認する。
各AIの読戻しは登録内容の確認であり、端末の実動作はその前の公開MCP試験で確認する。
失敗は理由付きJSONと非ゼロ終了で返す。対応外の自動導入と全AI未検出を成功扱いしない。
global packageは、npmの現在のglobal rootか、実行中のNodeの既定のglobal rootにあるものを指す。
CodexとGrokは登録が同じなら公式CLIで作り直さない。中継（`mcp-lazy`）で包んだ同じ登録も「同じ」と数え、各clientとも直結へ書き戻さない（ADR 0091）。`aiterm-setup --hooks-only`はClaude Code・Cursorの親配送hookだけを登録し、
依存準備、端末の実動作確認、MCP登録、Codex Steerに触れない。判断はADR 0077。

## Terminal model

プリミティブはlocal PTYを1つ開き、text／keyを送り、画面を読み、閉じることだけである。
SSHやcontainerを別toolにせず、PTY内で実行するcommandとして扱う。sessionはPOSIXではtmux、
Windows nativeではpsmux 3.3.8以上に保存され、MCP serverやclientの再起動をまたぐ。

sanitize済みの複数行は、POSIX shellでもPowerShellでもscript全体を取り込んでから記述順に実行する。
`src/tmux-runtime.ts`が改行を持たない1回の入力へ適合させ、POSIXは`eval`、PowerShellは
UTF-8のBase64を復元したscriptblockのdot-sourceを使う。変数と作業場所は現在のshellに残す。
生LFをPowerShellへキー入力として流さないため、Windowsの`Ctrl+Enter`による行順の反転を防ぐ。
WindowsのPowerShell shell向け非raw送信は単行もASCIIのBase64 wrapperを使い、本文の前に
Console入力・出力とnative pipelineのencodingをUTF-8へ揃える。CP437で起動したConPTYでも
文字を失わず、psmuxのprofile/PSReadLine/CWD初期化を置換しない。追加の送信やEnterは行わない。
単一行、`raw:true`、非shell前面は直接PTYへ送る。`enter:false`では後続のEnterまで実行しない。
Aitermが所有するagent起動は、POSIXではbash、WindowsではPowerShell 7のpaneを使う。
harnessは未引用のargvを一度組み立て、POSIXの従来の引用とWindowsのPowerShell単引用へ適合する。
Windowsは既存のUTF-8 Base64 scriptblockへ包み、対話MSYS bashのselect/input-mutexへ起動行を打たない。
受入済みshebang scriptだけは、既存のcontrol commandと同じGit Bashで非対話実行する。
POSIXの複数行起動commandは既存のPOSIX適合で1物理行にする。いずれもsanitizeはしない。
`.lastcmd`と`agentLaunchLines`は実際に打つ1物理行を持ち、公開64KiBは符号化前に検査する。
argv・lineage・metadata・native admission・receipt・TUI本文は変えず、新queueや再送は作らない。

通常送信もmark送信も、shellの取得・現在promptとの補正・構文への適合はtmux-runtimeの
同じ入口へ渡す。共通sendはraw/TUI/startupという送信意図と符号化前の上限検査を所有し、
Windowsの前面名だけから方言を決めない。psmuxのprocess snapshot/OSCが古い時は、
現在のPowerShell又はGit Bash promptで双方向に補正する。過去のpromptは使わない。
psmuxが`capture-pane -J`でも現在のGit Bash promptを折り返す場合は、実測したpane列数とUnicode表示セル数が一致する連続行だけを現在promptへ接続する。入力済みの`$ command`・別prompt・制御文字を跨がず、列数が不明/不一致なら補正しない。表示幅はNode18対応string-width 7.2.0へ委ね、文字数で日本語/emojiの幅を代用しない。通常の未折返しpromptやPOSIXのshell判定に追加の列数照会は行わない。

TUIの準備判定、送信文の入力欄への残存、完了後の画面安定待ちは`agent-screen-observation.ts`が所有する。
このmoduleはcoreをimportせず、既存harness adapterと渡されたsample・sleep・時計だけで判断する。
coreはnative画面取得、打鍵、session/metadata、起動コマンドとの対応を所有する。
公開core入口と観測結果、判定回数・期限、既存の送信方針は維持する。

harness別の画面の読みの振り分け（`agentPaneObservation`）と動作中の判定（`isAgentTuiBusy`）は同じmoduleが1か所で持ち、
coreの観測（`pty_observe`）・起動準備・送信口・停止は`kind`を渡して呼ぶ。以前はClaudeとCursorの動作中判定だけ別の
正規表現が残り、Claudeは会話欄に残った「esc to interrupt」を動作中と読んで、止まった席の`agent_configure`が入力待ちを
待ち切れなかった。同じ画面を2つの読みで判断しない。
入力欄への投入は`submitAgentComposerText`の1つの順序（貼付→Cursorは本文の反映の実測・他は短い間→Enter）を、
起動時prompt（と設定の命令）・dispatch・差し込みの3つの送信口が共有する。dispatchと差し込みはnative admissionの枠の中で
打ち、起動時promptと設定の命令は起動の受付が返った後の打鍵なので枠に入れない（既存の受付・unknownの数え方を変えない）。
送った後の残存の確かめと、Cursorの一度のEnter再送（`retryCursorSubmitIfResidue`）は、送信口ごとの順序で呼ぶ
（差し込みは待ち行列の操作の後）。再送の判断を2か所に書かない。
席へ渡すAitermの環境変数は`agentEnvEntries`の1つの一覧から、POSIXの前置き（`agentEnvPrefix`）とWindowsのPowerShell行
（`cursorPwshLaunchLine`）の両方を作る。名前と値の一覧とshell別の引用を分け、同じ値を2度定義しない。

agent入力欄への`bracketedPaste`は、制御文字の除去後も本文のまま渡す。nativeの前面process名が起動shellを報告していてもshell実行文へ変換しない。shell用のUTF-8初期化・複数行適合はshell送信（利用者のshell送信と、Aiterm自身のbash起動command）だけに適用する。

`pty_read`は制御文字除去、反復圧縮、head＋tail、command別reducerでcontext量を減らす。
CR後の表示制御だけの断片は既印字内容を消さず、文字による進捗上書きと明示的な行消去は維持する。同じ整形を使うmark検出でも結果と相関IDを保持する。
完了はprocess exit、shell sentinel、literal／regex `until`、shell復帰を伴うquiescence、timeoutを区別する。
新しいmarkは送信IDを完了印と待機fileへ結び、旧commandの印を次の完了へ使わない。旧producerのpending flagは読取り互換を保ち、旧readの完了で新しい待機fileを消さない。ID保存失敗は入力前拒否。
要求されたsentinel／untilを静止判定より優先し、nested shellで証拠がない状態を完了へ丸めない。
静止による完了は読取りcursor以後の新しい出力を必要とし、native pipeが初回出力前に空のままでもshell名だけで完了へ進めない。
sentinelの方言は端末runtimeが実効shellから決める。SSH先の現在の標準PowerShell promptを
検出した場合は、Aiterm hostのOSに関係なくPowerShell構文を使う。過去のpromptでは切り替えない。

`pty_list`はtextと構造化したsession一覧を返す。agent sessionには、harness側の会話ID（`vendor_session_id`。Claude CodeとGrokは
起動時に`--session-id`で渡した値、CodexとCursorは掴んだ後の値）を載せる。`env_keys`は帰属等の非秘密キーの明示照会だけで、
psmuxが出力した余分な環境値を返さない。通常PTYとagentへ`AITERM_SESSION_ID`を注入し、
`env_vars`の継承とsessionへの登録もAitermが所有する。古いtmuxは子へのenv注入とsession登録を使う。

新しい端末の環境は、その端末を開いたprocessの環境にする（ADR 0081）。tmuxはserverを起こしたclientの環境を
全sessionへ配るので、`new-session`の間だけ`update-environment`を差し替えてclientの環境をsessionへ写し、
共通環境にしか無い変数はsessionで消す。`AITERM_SESSION_ID`・`AITERM_AGENT_*`・`TMUX`・`TMUX_PANE`は継がない。
sessionの表には環境が丸ごと入るので、名指しで登録した名前をsessionのoption `@aiterm_env_keys`に控え、
`env_keys`はその名前だけを返す。再開した席の保存値はtmuxの引数へ載せず、0600の再開recipeから答える。
POSIXのtmux命令の`-t`は、runnerの一か所で`=名前:`の完全一致にする（`t1`は`t10`に届かない）。psmuxは端末ごとに呼び出し元の環境を継ぐが、3.3.8はPATHをregistry値で上書きする。
Windowsでは呼出元PATHだけをnew-sessionの`-e`で明示し、実行時に追加したtoolの場所を保つ。
明示済みPATHは大文字小文字を問わず優先し、他の環境値を引数へ追加しない。

内部の`killAll`は終了するsocketのsession一覧と、そのsocketのログ等に残るsession名だけを対象にする。
別socketが同じ`AITERM_STATE_BASE`を使っていても、他のsessionの登録・完了記録・待機lockを削除しない。
対象の一覧取得やserver終了が失敗した場合は登録を削除しない（ADR 0087）。
試験の正規入口（`npm test`とCI）は`test/seat-env.mjs`を前処理として読み、席の保存場所・系譜・tmux環境を外し、
試験processごとの一時領域を指定する。個別試験が指定する`TMPDIR`と`XDG_RUNTIME_DIR`もそのまま利用できる。
前処理は、作った一時領域をprocessの終わりに消す。つながるtmuxのserverが残っている時だけ、消さずに場所を標準エラーへ書く（ADR 0104）。

agent配送だけを期待する連携元は`pty_send(require_agent:true)`を指定する。agent登録が無ければ、通常PTYへ送る前に
`AGENT_SESSION_REQUIRED`と「文字列は送信していません」を返す。未送信を確定してから対象sessionを復旧できる。
省略時の通常PTY送信は維持し、`force:true`との併用は打鍵前に拒否する。

agentの席への`pty_send`は、任意の`preface`（本文の前に置く1行）を受ける（ADR 0099）。Claude Codeの席へは、`preface`を貼り付けの印なしで入れ、
空行と本文を1回の貼り付けで入れる。貼り付けた長い文をClaude Codeが`<pasted_content>`で包んでも、前置きは包みの外に出る。
ほかのharnessの席へは1つにつないで貼る。`preface`は入力欄がそのまま読むので、1行・200字以内・制御文字なし・行頭が記号や空白でない・
`@`を含まない文だけを通し、外れた時は打鍵前に断る。
呼び手が`preface`を渡さない時も、Claude Codeの席へ送る文が包まれる長さ（改行3つ以上か800字以上。`claudeWrapsPaste`）なら、Aitermが既定の1行
（`AGENT_DEFAULT_PREFACE`。出所だけを言う）を同じ形で入れる。新しいturn・差し込み・起動時の文で同じ。起動時に席へ渡す文で、この1行の見分け方を教える（ADR 0116）。

Claude Codeの席へ送る前に、今の画面が選ぶ画面（最後の行が`Enter to confirm · …`か`Enter to select · …`で、上に番号の行がある。`claudeLiveSelectMenu`。AskUserQuestionの質問は後者で、選ぶ行の間に説明の行と区切り線が入る。a409。Code Modeの初回確認は番号の無い2行`No, start without it`・`Yes, turn on Code Mode`で、足元は`Enter to confirm · Esc to start without it`。a442c）で
ないかを読む。利用枠に当たったClaude Codeが自分で開く`/rate-limit-options`の画面は、Escで閉じてから送る。見覚えの無い選ぶ画面には何も打たずに
断る（`CLAUDE_SELECT_MENU_OPEN: …`。コードの後ろに`:`があるので、端末の席の結果は本文の先頭から、この席の結果は`AitermError.refusalCode`から、`_meta["aiterm/error_code"]`へ`{schema:"aiterm.error-code.v1", code}`が付く。`CLAUDE_RATE_LIMIT_MENU_NOT_CLOSED`も同じ。a415b）。`pty_observe`は、その画面を`blocked / unknown_dialog`と返す（以前は`unknown / unrecognized_screen`。利用枠の選ぶ画面はAitermが送る前に閉じるので対象外）。選ぶ画面は貼り付けを捨ててEnterだけを読み、打鍵の数字と「j」「k」を選択の操作として読むので、そのまま送ると文が消える（ADR 0117）。

席のprocessの環境には、起動の印（`AITERM_AGENT_LAUNCH_ID`ほか`AITERM_AGENT_*`）を入れる。印は席が起こした子にも継がれる。起動の時点で会話IDが
決まるClaude CodeとGrokの席には、席の会話ID（`AITERM_AGENT_VENDOR_SESSION_ID`）も入れ、席そのものの会話かを値で見分けられるようにする（ADR 0118）。
素の端末（`pty_open`）には`AITERM_AGENT_*`を入れない。

Codexは回答を流している間、画面に動作中の行を出さない。`pty_send`の振り分けは、Codexの席に限り、画面が入力待ちでも、この起動の記録の
最後の境界がturnの開始で、processが生きていて、0.4秒おいて見直しても記録が同じturnのままで画面が動いている時を、動いていると数える
（ADR 0101）。止まっている席を動いていると読まないよう、1つでも欠けたら新しいturnの道へ回す。
Codexの席の記録は、結び付けた会話（`vendor_session_id`）のrolloutか、それより後に書かれた、同じ起動の印を持つ派生でないroot会話のrollout。
入力欄の`/new`・`/clear`で会話が切り替わった後も、今の会話から完了・回答・turnの境界を読む。結び付け直すのは送信の道だけで、
完了待ちは、読み始めた記録が3秒増えない時に今の会話を見直す（ADR 0105）。

Windowsの`pty_close`は、Claude Codeの席を止める前に、C-cを間を空けずに2回送って、Claude Codeが自分で終わるのを待つ（ADR 0100）。
psmuxは切断の合図なしでsessionを止めるので、そのままでは会話終了のhook（SessionEnd）が走らない。動いている番の席へは、先にC-cを
1回送って入力待ちに戻るのを待つ。待ちは同期で、上限つき。終わらなくても、その後にsessionを止める。POSIXとほかのharnessの席は変えない。

`pty_observe`は存在、pane／harnessの生存、画面状態と理由、native process identityを分ける。
PIDは開始識別子・argv digestと組にし、paneとharnessを同一視しない。特定できないidentityはnull。
新しいWindows managed launch（全harness）はmetadataのwindows_launch_exit_trackedを立て、所有PowerShellのfinallyが`.agent.json.launch-exited`へ同launch IDを記録する。候補不在で記録が欠測・不一致ならharness_alive:null/reason:harness_start_unconfirmed、同IDがあればfalse/harness_exited。存在する本人候補は従来どおり優先する。準備待ち中は未確認を空sampleとして既deadlineで再観測し、native入力直前の未確認は拒否する。close/killAllは同sessionの終了記録も削除する。終了記録を持たずに起動した旧metadataは従来の判定を維持する（Cursorはnull/harness_process_unresolved）。
同じlaunchに属するnpm shimとnative本体は、中間の非候補processも含めた祖先関係から一つの起動として扱う。
祖先を共有しない候補は別々に残し、複数候補を一つと推測しない。
POSIXの停止状態はOSのprocess表から取得し、SIGSTOP中は残画面より優先して`blocked/harness_stopped`を返す。
sessionを閉じると失うものは数で返す（ADR 0080）。`activity.post_startup_process_count`は、harnessが命令を走らせるために立てたshell（ClaudeのBash、Codexのexec、Grok・Cursor・Antigravityの道具のshell）の下で動くprocessの数、
`pending_child_deliveries`はそのsessionが親として待つ未配送の数。数えられない時はnullで、0と区別する。
MCP、hook、中継、補助process、Aiterm自身のprocess表の問い合わせは、その道を通らないので数えない（ADR 0141。起動完了の控えとADR 0082〜0084の除外を置き換えた）。
中継の後ろで眠っている本体を配送の引き取りのために起こすかは、`aiterm-delivery-wake`が返す（ADR 0082）。
ほかの製品がCodexの親へ回答を届ける時は、製品のhookを登録せず、`aiterm-parent-delivery`でAitermの親配送へ頼む（ADR 0098）。
Aitermの登録済みhookと公式キューで届け、設定（`steer`）・受付（`queued_submission_id`）・実際に届いた事（`hook:"emitted"`と`turn_id`）を分けて返す。
命令の場所は`aiterm-setup`が`~/.config/aiterm-mcp/delivery-provider.json`へ残す。`aiterm-setup`を通らない導入は、
`dist/setup-integrations.js`の`ensureCodexParentSteer(home)`でCodexのhookを登録する。
Claude Codeの入力待ちは、起動時の見出しが取得範囲から流れ出た後も、入力欄の形（`❯`行の上下の罫線）で読む。
画面本文とargv本文は返さず、活動cursorには画面digestとprocess別CPUだけを持たせる。
初回とpane再作成後の差分はnull。区間中にprocessが消えた時は観測できたCPU増分だけを返し、
`cpu_delta_complete=false`を付ける。background活動はpane開始から60秒以降に生成された子孫だけを数える。
`token_hint`は画面の直近表示であり、usageの累積正本ではない。

## Agent model

POSIXのpane作成は要求したshellを直接実行するargvを渡し、サービス用アカウントのログイン不可shellへ仲介させない（ADR 0136）。単語だけのshell名は`/bin/sh -c 'exec <shell>'`で置き換え、paneの前面を要求したshellにする（dashは単独の-c命令をforkし、前面が`sh`に見える）。POSIXのPowerShellは行編集の開始前に打たれた文を壊すので、`pty_open`は最初のpromptで行頭からcursorが動くまで最大10秒待つ。WindowsのPowerShell/psmux経路は従来どおり。WindowsではpsmuxのFG名が古いまま（Git Bashのpaneでpwsh）返ることがあるため、送信の方言は見えているpromptで決め、promptが見えない時（命令の実行中や最初のpromptの前）は、そのpaneで最後にpromptを見たshell（最初はpaneを開いたshell）を使う（ADR 0136追補）。

AntigravityのTUI＋公式hook、発話位置とexecutionNumによる完了相関は[ADR 0135](https://github.com/kitepon/aiterm-mcp/blob/main/docs/adr/0135-antigravity-native-harness.md)を正とする。

標準入口`agent_launch`は`claude-code`、`codex-cli`、`grok-cli`、`cursor-cli`、`antigravity-cli`のharnessとmodelを別軸で選ぶ。
harnessがagent loop、認証、hook、session、transcript、model catalogを所有する。Aitermは通常の
project／user環境を置換せず、launch相関と完了回収に必要なstateだけを加える。
Throughlineの補足記憶はpathを透過搬送するだけで、内容、project束縛、context予算はThroughlineが所有する。

長寿命Codexのfrontend識別は、モデル表示名・effort・区切り・pathが同じfooter行にあることとcomposerの併存で判定する。表示名の空白は許すが、改行をまたぐ断片は結合しない。busyとmodalの優先順位は維持する。

設定変更もnative catalogと標準入力操作を使う。Claudeのaliasと任意IDはcatalogの表示名へ結び、CodexはID表記がpickerに無い時に同じ公式catalogの表示名を使う。名前のprefixや任意の空白置換で別modelを選ばない。Cursorの素ID判定は既存effort variantの解析と一致させ、Grokの完成IDはそのまま渡す。

Codex model-only configuration reads the native current effort before navigating to the target model. Reasoning choices are scoped to the latest picker heading; missing current markers and unsupported efforts fail before effort confirmation. New matching model/effort notices are required after confirmation.

4harness共通の`agent_configure`は、変更を発行し得る境界に達したかを要求内で保持する。失敗は`aiterm.agent-configure-error.v1`の`not_applied/not_started`又は`outcome_unknown/possible`で返し、後者には部分適用を含む。これは要求単位の保守的な分類で、以前の実設定や他要求の状態は証明しない。成功型は維持し、Codexの完了は指定ID・effortに一致する新規native通知を確認する。別modelの通知や残画面では成功にしない。

opt-inの原要求receiptと読取専用reconcileは[公開契約](configure-reconcile.md)・[設定図](https://github.com/kitepon/aiterm-mcp/blob/main/docs/architecture/model-configuration.md)へ接続する。初回のUUID/期待launch/digestを耐久保存し、同IDを再適用しない。handlerとfinallyの終端、native作用発行、現在設定観測は別に返す。native入力発行後は成功してもlater_effect=unconfirmed、現在設定はunsupported。この局所記録を全execution graphへ結合しない。directory sync未対応のWindowsとtracked remoteは作用前拒否、legacy configureは維持。

Codex v1のactive goalは設定替えの間だけ一時停止する。`configure-goal.ts`がpause→nativeの番終了待ち→既存の設定替え→resumeを持つ。coreは同じlaunch/threadへの束縛と番終了記録を供給し、待機中は送信lockを持たない。pause/resumeは既存のCLI goal adapterで一度だけ発行し、mutation直前のnative readbackが比較元から変われば発行しない。設定替え失敗でも自分のpauseの復元を試み、別goalや変更されたgoalは再開しない。公開schemaは維持し、設定とgoalの不確定な結果はエラー本文で併記する（ADR 0137）。

無活動判定用の時刻は、起動世代ごとのactivity.jsonlに追記する。agent-activity.tsがlast_input_atとlast_turn_end_atを返し、metadata全体を書き戻す処理とは独立する。親からの初手・dispatch・steerのPTY書込み境界と、Claude Stop/既存のnative完了観測だけが記録する。同じ番の完了を繰り返し読んでも起点を更新せず、途中出力・画面描画・設定命令では更新しない。履歴欠測と破損は未知として扱い、時刻記録失敗で既に得た完了結果を失わせない。Claude/Codexの3OS実会話復帰・公開論理席とconsumer受入に基づき、通常起動では自動休止を有効にする（ADR 0138）。node:testのfixtureはcontrollerを明示駆動し、無人timerを作らない。

休止判定の部品はagent-idle.ts、木の停止はprocess-tree-stop.tsに置く。前者はruntimeが供給する既存の席admissionで世代/入力/保護条件を再確認し、未確定を成功にしない。後者は本人性を照合したpane木へTERM→5秒→KILLと退出確認を行い、POSIXの別sessionを除外する。OSごとのsignalはprocess-runtime.tsが所有する。本体adapterは既存送信queue/file lockで期待launchと元のnative ID/pane本人性を固定する。最新native完了の保存とprivate resume recipeの一致を確認し、durable stoppingの後も最初のsignal前は保護条件全体を再確認する。効果前だけ準備を取消し、効果後の不明はstoppingに残す。木の退出後に元native IDを閉じ、同世代だけをhibernatedへ進める。時計はper-launchのdetached shell/sleep（WindowsはPowerShell 7）で待ち、起床時だけNodeで同じC判定を行う。owner/tokenを同じ送信排他で記録し、busy等は60秒後の後続確認を持つ。list/launch/Stop/waiterから起動口を通し、元のnative作成proofが無い旧席には時計を登録しない。新規起動templateと設定替えの更新は接続し、既定値欠測や途中設定失敗は休止を許可しない。各世代のmetadataは保持し、active-launch.jsonの原子的切替で現在のlaunchを選ぶ。Codexの停止前には一意な起動marker付きroot/完了境界を検証し、file本人性・prefix hash・旧cursor/turn IDのproofをlifecycleへ束縛する。resumed_fromを持つ読取りは旧metadata/lifecycle/recipe/proofを照合し、保存cursor以前と最後の旧turnの遅れた記録を除外する。通常waiter・番境界・差し込み・合間の言葉と次回停止が同じ相関を使い、復帰後の/newは新markerだけで認める。物理再開候補は同じ送信排他で旧stateを残し、新世代の公式resume→ready/fast確認→本文投入を進める。private resume-attemptの失敗は追加CLIと本文を止め、Claudeの設定rootもper-launchで保持する。通常POSIXのmanaged Claude/Codex初回起動も、実create receiptをその場で取得し、送信/休止と同じfile lockを取ってから旧記録を掃除する。同名置換・休止競合ではCLIを入れず古い記録を残し、自動採番も論理席名を避ける。実create receipt由来のnative IDとserver/paneの開始本人性をprivateに保存し、同じ送信排他でCLI/ready/fast/本文と後続操作を固定する。tmux受信側のnative format条件も同じqueueで確かめ、server再起動によるID再利用を拒否する。既存effect guardを迂回せず、正規resume transitionの無いmounted graphは停止・再開対象外にする。Windowsはqualified paneと固定server認証・native本人性を用いる。既存psmux registry保護を開始本人性取得の前へ置き、server/paneの開始時刻は保存精度を保って一括取得する。Windows closeは元server終了の確認後に記録を片付ける。受信側命令の引用はpsmuxのparserに合わせる。Windowsのnative clockはconsoleを継がないProcessStartInfoとnull標準handleで起こし、一時receiptのPID/開始時刻を保存して起動helperを終了する。同名agent_launchも保存設定を照合して同会話へ戻し、既存の初手/tupleを使う。公開list/observe/seat_turns/closeは論理席を扱い、内部の物理観測と分離する。native読取り/キー/承認は休止・復帰途中・失敗を拒否し、復帰先の実receiptへ固定する。中断は確定休止ならidleで返し、途中や不整合を拒否する。キーと承認応答は送信file lockを共有し、停止ボタンの即時性と既存のキー制限は維持する。登録env名も再現し、復帰中から公開一覧の本人性を保つ。native手動設定とClaude/Codex各3OSの実会話復帰、公開論理席とconsumerを受入済み。元作成証拠を持たない旧席・未受入harnessは対象へ登録しない（ADR 0138）。

Codexの通常速度の復帰は、保存会話proofのcursor後の新しいtask_startedと固定nativeの生存が揃うbusyも受理する。既存のsteer判定へ戻し、idle待ちのtimeoutで正常なnative番をfailedへ固定しない。利用者の子をstartup baselineへ分類せず、この場合のbaselineと自動休止可否は未知のまま保持する。fast復元はidleで行い、failed attemptは自動解除しない。復帰失敗は型付きaiterm.agent-resume-error.v1で今回本文の未送信と席確認の必要を返し、他の入力やnative起動の結果と混同しない（ADR 0138）。

agent turnは常に非ブロックdispatchであり、receiptの`event_cursor`がturn境界になる。
Codex親にはAitermのMCP processが完了を観測し、選択設定に応じて公式Steerまたはqueueへ本文を自動配送する。
Claude Code親は公式の非同期hookで本文を受け取り、待機中も新しいturnへ進める。
それ以外の親には`wait_process`がplatform nativeな別process起動情報を返す。
waiterは純readerで、親のforeground turnを塞がない。
回答はharness所有transcriptから同じturnへ相関して回収し、欠落・曖昧・timeout時にpromptを再送しない。
Grokの記録先はCLIと同じOS絶対パスへcwdを正規化して導出し、完了通知と回答で同じ関数を使う。
配送用のGrok回答は`turn_ended.ts`から同じturnの`turn_started.turn_number`を取得し、
`chat_history.jsonl`の`user.prompt_index`と相関する。次turnが既に始まっていても対象回答だけを回収する。
agent sessionへの送信口は`pty_send`だけとする。子の状態は呼び出し側に選ばせず、Aitermが送る時点の画面で振り分ける。
状態を見てから呼ぶまでの間に子のturnが変わるため、呼び出し側が入口を選ぶ形では外れる。
実行中なら現在のturnへ追加textを差し込み、新しい完了境界と配送は作らない。完了境界は差し込み後も1つに保つ。
Claude Codeはtool処理中に画面の実行中表示が消え、Stop hookの実行中には表示が残る。turnの印を実行中判定の正本とする。Stopが発火しないAPIエラー終了では、次の送信時に印の作成後の会話記録にある`isApiErrorMessage`を確認し、終了したturnの印だけを解除する。過去のエラーで新しい印を解除しない。waiterは印を変更せず、読取専用のままエラーを返す。
それ以外は新しいturnとしてdispatchする。
振り分けから送り終えるまでの間には、起動直後の入力受付待ちなどの待ちが挟まる。同じsessionへの送信（`pty_send`、`claude_turn issue`、起動時prompt）は1本ずつ通し、
重なった後の1通は前の1通が終わってから振り分け直す。同じprocessの中は着いた順の待ち行列、別のprocessの間はsocketの置き場の`<name>.agent-send.lock`で排他する。
この共通lockへ並ぶ時点の`launch_id`を保持し、取得後に同じ起動か確かめる。待機中の同名再作成では`EXECUTION_STALE_GENERATION`で拒否し、新しい席へ送信・設定変更・Goal操作を移さない。
通常の`pty_send`は、本文未発行の入力受付待ちに生存busyが見えた時、同じrequest・送信lock内で既存steerを選ぶ。起動・設定の待ちはsteerへ変えない。
送信前、準備中の観測、貼付とEnterの各native受付内で元launchとharness生存を再確認する。確定した死亡は30秒待たずに断り、貼付後の死亡は作用可能性を保持する（ADR 0134）。
待つ上限は、起動から最初の描画を待つ上限と貼り付けの上限の和で、越えたら`AGENT_SEND_BUSY`で未送信を返す。判断の記録はADR 0088（`docs/adr/0088-one-agent-send-per-session.md`）。
`opencode-machine`を除くmachine席への`pty_send`は、この行列にも上の再確認にも入らず、入力ファイルへすぐ書く。起動・起床・停止・設定替えが並んでいる時だけ、その後に送る。席が受け取らなかった時だけ席を確かめて送り直すので、同じ文が二重に届くことがある（オーナー裁定 2027-01-01）。
CodexとClaude Codeは次のtool境界で同じturnへ取り込む。Cursorは「follow-ups」枠へ入った文を「enter steer」で現在turnへ移し、`turn_ended`は最後に1回書く。
待ち行列の表示は5秒待ち、子のturnが続いている間だけ30秒まで延ばす（表示が遅い端末がある。turnが終わっていれば、文は新しいturnとして始まっている）。
Grokは待ち行列へ入れた後に「send now」を押す。押す直前に元launchとqueueの現在表示を再確認する。旧turnは`cancelled`（`cancellation_context.trigger=send_now`）で閉じ、
新turnが作業を継ぐので、完了判定はこの継ぎ目を完了と数えない。Grokが待ち行列へ入れない時とCursorの入力欄に本文が残る時は`steered`を返さない。
Cursorのsubmitはadapterがextended keyboard protocolのEnterへ変換し、呼び出し側は通常のdispatchだけを使う。
Grokのbusy判定後にturnが終わる競合では、送信前のhistory byte位置と本文全体のdigestを保存し、新しい実user行の`prompt_index`と送信後eventの`turn_started.turn_number`を照合する。新turnでの受理が確定した時だけ、その開始位置を使ったdispatch receiptと親配送登録へ移す。本文やEnterを再送しない。Grokの差し込みwaiterも同じ照合を使い、古い完了や短い本文prefixを受理証拠にしない。欠測・曖昧・旧控え・控え消失は未確定とし、旧turn待ちへのfallbackをしない。生成する観測processの`--launch`は元世代へ固定する。
queueの未確認/残留は`aiterm.agent-send-error.v1`（文字列code、outcome_unknown/effect possible、元session/launch）を既isError/prefixへ追加する。Grokの保存済み送信前位置だけを観測に渡し、Cursorの未知な受理へ旧turnのwaiterを渡さない。
起動直後のClaude sessionへの初回dispatchは、他harnessと同じくTUIの入力受付を確認してから貼付とEnterを送る。
Codex・Grok・Cursorの席は、新しいturnを送るたびに入力受付を確かめる。起動の途中の入力欄を採らないよう、通常は500msおきに11回、
または2回以上の連続した入力待ち観測が既定5秒の安定期間を隔てて成立することを確認する。観測が遅い時は最初と最後の読取完了時刻を使い、
最初の読取自身の時間は安定期間に含めない。途中non-idleやsettled取消で起点を数え直す。疎な観測の間に起きて戻った描画変化は検出できない。
席のharnessが自分の記録で「この起動でturnを1つ終えていて、次のturnを始めていない」と示している時は、100msおきに2回で通す（ADR 0097）。
正の入力待ち期限は画面・履歴の読取が返った後にも照合し、期限後に返ったready/busyで入力やsteerを許可しない。
入力の生存確認は公開observeと同じnative世代・本人の読取を共用し、不要な200行の活動captureや子配送集計は要求しない。専用45行の入力画面判定は保持し、公開observeは従来どおり活動観測まで行う。
Codexの入力待ちは、入力欄の行（`›`、古い描画の`>`）がある時だけ読む。起動の見出しの`>_`は入力欄ではない。足元の警告をF2で開いた
警告の画面は、入力欄の場所に出て鍵を受けるので、応答の要る画面と同じに数え、`pty_send`は打鍵の前に断る。Aitermは閉じない（ADR 0107）。

### 親配送の共通モジュール化（設計）

共通化の正本は、正常稼働しているAitermの親配送実装と挙動である。他製品との差分はAitermへ揃える。
親の識別、配送、hook、配送固有state、導入・診断を独立packageへ抽出し、各製品が通常の依存として使う。
各製品の完了観測・本文作成・job台帳は各製品に残し、hook登録と保存場所も製品ごとに維持する。
実装・移行は未実施であり、以下に記す現行契約はそのまま有効である。
公開API、抽出元、移行と受入条件は[ADR 0073](https://github.com/kitepon/aiterm-mcp/blob/main/docs/adr/0073-parent-delivery-module.md)に定める。

### Codex親への自動配送

`src/parent-delivery.ts`が依頼の送信前に宛先と完了境界を保存し、完了観測、加工前の回答保存、配送を所有する。
宛先はCodexのMCP handshakeと各要求の`_meta.threadId`から取得する。modelが指定したIDや環境変数で代用しない。
単品導入の`src/codex-parent-receiver.ts`は同じ`CODEX_HOME`の公式app-serverへstdioで接続し、
`thread/read`と`thread/queue/list`で宛先を確認してから`thread/queue/add`へ本文をJSONで渡す。
Steerを選択した端末（macOS・Windows・Linux。Desktop同梱のCLI、無ければ通常のCodex CLI）でも配送の入口は公式キューとする。
`src/codex-parent-hooks.ts`の同期`PostToolUse`がAitermの回答を同じターンの文脈へ渡し、
`Stop`が最終応答の生成中に届いた回答で同じターンを継続する。
取り込まれていない回答は公式キューに残り、親がidleになった時に通常配送される。終了後の再開には約10秒かかる場合がある。
公式キューを番にするのは、会話を載せているprocessだけ。アプリが下ろした会話（見ている接続が無くなって60秒）は、
入れた後の見張り（共通パッケージの`codex-wake`）が約15秒後に見直し、アプリの会話で最後の番が普通に終わっている時だけ、
OSの口で`codex://threads/<会話>`を開かせて起こす（ADR 0108。macOSとWindows。Linuxのアプリはまだ起こせない）。番の途中、途中で止められた会話、CLIの席は起こさない。
親を別processでload／resumeせず、modelや権限のoverrideを渡さない。native sub-agentは自動配送の親にしない。

`src/codex-hook-state.ts`は同じCodex home・thread・配送UUID・本文hashへの所有記録を保持する。
キューの全ページを読んでから所有分を取り出し、他の利用者入力には触れない。
同時hookの取得は本人専用ディレクトリ内の排他的hard linkで一つに決め、公式の削除結果がtrueの本文だけを出力する。
削除中はprocess開始識別子を記録する。中断と出力失敗は`unknown`で本文を残し、自動再送しない。
`parent_deliveries`はその状態と`CODEX_HOOK_DELIVERY_UNCONFIRMED`を表示する。
`emitted`はhookへの出力完了でありmodelの読了ではない。公式キューが先に通常配送した入力の所有記録は次のhookで整理する。

`aiterm-setup --codex-steer enable|disable|status`は`src/setup-codex-hooks.ts`が所有する。
`CODEX_HOME/hooks.json`の他の登録を保持し、専用の同期hookを追加する。
再導入ではAitermの既存の登録位置を保ち、内容が同じならhook設定を変更しない。
hookコマンドはCodexが使うshellで評価される。Windowsでは引用したPowerShell 7の実行パスを
呼出し演算子`&`で起動し、標準入出力と終了コードを保持する。回答の取得・配送処理はOS間で共通とする。
公式`hooks/list`から得た2件のkeyとhashだけを公式`config/batchWrite`で承認し、再読して有効・承認済みであることを確認する。
承認省略flagを恒久設定へ書かない。利用者の別hookを承認しない。
選択と配送の所有記録は`~/.config/aiterm-mcp/codex-parent-hooks/`に置く。
Nodeは`src/setup-node.ts`でHomebrewの同じformulaの`opt`へ正規化し、更新で消えるCellar実体を保存しない。
動いているprocessが自分のNodeを起こす時・呼び手へ渡す時も、`src/live-node.ts`で今ある場所を引く（`process.execPath`を直接使わない。ADR 0113）。

新規の起動差し替えは作らない。旧中継の設定は新しいhookの確認後に従来の解除処理で復元する。
macOSの専用LaunchAgent、Windowsのユーザー環境変数、所有外の値の保持は旧adapterが担う。
旧中継の互換読取りと移行用コードは残し、setupを実行するまでは旧設定の配送を維持する。
移行が中断した場合は保存済みの所有情報を使って次のsetupで継続し、未完了をreadyにしない。
有効化前から動いている公式processのPIDと開始識別子を保存し、それが残っている間はrestart_requiredとする。
`ready`は公式APIによるhook登録・承認の読戻しと、更新前processの終了を確認した状態である。
Codexの通常起動はAitermのNode、module、socketに依存しない。
Windowsでは公式Desktopが展開した実行ファイルを照合して配送用の公式APIへ接続する。Desktop更新後はsetupで再検出する。
WindowsのSteer領域は所有者とDACLだけを.NETのFileSystemAclExtensionsで更新する。監査ACLは変更せず、
再実行にSeSecurityPrivilegeを要求しない。所有者の照合と更新後の読戻しは維持する。
LinuxのSteer選択はunsupportedとし、単品のキュー配送は全対応OSで維持する。

`parent_delivery`は配送IDと状態を返し、自動配送時の`wait_process`／`wait_command`はnullとなる。
`submitted`は公式キューの受付またはhook出力の完了を示す。キューIDはSteer相当の選択時も保持する。
長いStop継続入力はCodex自身のhook処理で抜粋と全文ファイルへの参照になる場合がある。
次の依頼へ進める前に前回の回答を保存し、harness所有記録を後の回答と取り違えない。

Codexの配送記録と本文はAiterm stateの`parent-deliveries`へ保存する。ownerのPIDと開始識別子で生存を判定し、
再接続後は終了したownerの記録だけを原子的に引き継ぐ。`waiting`は同じ境界から観測を再開し、
`ready`は保存した本文を送る。送信中断は`unknown`として本文を残し、自動再送しない。
受信口が明示拒否した場合は`failed`、子の異常終了はそのoutcomeを配送する。
生存の確認は5秒おきにpidの存在だけをOSへ聞き、開始識別子の照合は初めて見たownerと60秒に1回だけ行う。
全processの一覧は取らない。終了直後に同じpidが再利用された時だけ、引き継ぎが最長60秒遅れる（ADR 0078）。
pidが別のprocessへ使い回されたownerと、pidは居ると出るがprocess表に無いownerは、回収側が`owner.json`を`closed`へ書き換え、照合を繰り返さない。
process表にはあるが開始時刻を読めないownerだけ、60秒に1回問い合わせる（ADR 0086）。
記録を引き継ぎ終えた保存場所は、自分で閉じたownerとpidの無いownerのものを消す。保存場所が消えても読める印（`removal_safe`）の無いownerが
同じ置き場で生きている間は消さない（ADR 0084）。
このstateは既存のPTY／harness stateと独立し、旧版は配送を再開しない。

### Claude Code親への自動配送

`aiterm-setup`はClaude Code 2.1.259以上を確認し、ユーザー設定へAiterm専用の`PreToolUse`、
`PostToolUse`、`SessionEnd`を追加する。他製品のhookと設定は保持し、`disableAllHooks`の解除は行わない。
hookはNodeの実行ファイルと引数配列で直接起動し、shellやWindowsのnpm shimを介さない。

`PreToolUse`の`tool_use_id`／`session_id`とMCP要求の`_meta["claudecode/toolUseId"]`を照合する。
起動時のsession環境変数は`/clear`で古くなるため宛先に使わない。hookがない場合と`agent_id`付きの会話は
子への送信前に明示errorにする。親がIDや待機方法を引数で指定する必要はない。

本文の保存と同じ子への連続依頼の制御は`parent-delivery.ts`を共有する。Claude用記録は
`claude-parent-deliveries`へ分け、旧版のCodex readerに未知のparentを読ませない。
子の予約は既存の`parent-deliveries/claims`で共有し、親の種類をまたぐ並行送信を防ぐ。
hookとの受け渡しはAiterm stateの`claude-parent-hooks`へ、道具の呼び出しごとの置き場として置く。
届いた置き場は、送り手がhookの出し終えた記録を確かめた時に消す。届かなかった置き場と、配送を結ばなかった置き場は1日残し、
次の依頼の`PreToolUse`のhookが消す。依頼元が居て配送を待っている置き場は残す（ADR 0094）。
誤りで返す呼び出しは、Claude Codeが`PostToolUse`を走らせないので、配送を結んでいない置き場をAitermが返す前に消す（ADR 0096）。

hookの登録は、`args`を使わずshellを通す1行で書く（ADR 0089）。POSIXは`exec '<node>' '<hook>'`、Windowsは
`& '<node>' '<hook>'; exit (Get-Variable LASTEXITCODE -ValueOnly)`と`shell: "powershell"`。同じ設定をGrokも読み、
`args`を落として`command`だけを動かすためである。Grokから起こされたhookは何もせず0で終わる。
PreToolUseのhookは、間に挟まるshellを飛ばして、Claude Code本体を依頼元のprocessとして記録する。

`PostToolUse`は`asyncRewake:true`で待機し、保存済み本文をstderrへ出してexit 2を返す。
exit 2はClaudeが規定する再開信号であり、子の成功・失敗は本文の`outcome`で区別する。
親は待機中も別作業や次のturnへ進める。Claudeの画面では`Stop hook feedback`として届く。
`submitted`はhookへの本文出力を確認した状態であり、modelの読了を示さない。
hook出力の切断・中断は`failed`または`unknown`とし、本文を残して自動再送しない。

`SessionEnd`はその会話の未送信の依頼を終了させる。`/clear`後の新しい会話へ古い回答を出さず、
確定本文は保存する。受信hookのtimeoutは24時間であり、timeoutとprocess終了は配送失敗として観測する。
CLIを終了した後に自動再開するdaemon、Channelsの有効化flag、子の返送コマンドは使わない。
hookを持たない旧版へ戻す時は、install前に`aiterm-setup --remove-claude-parent-hooks`で専用hookだけを解除する。

Claude Desktopのチャット、Web、`agent_id`付きの会話（`--agent`で選んだ主会話とnative subagent）は
この受信契約の対象に含めない。
対応対象は公式command hookとMCP metadataを提供するClaude Codeの対話sessionである。

Claudeの起動metadataには指定cwdの実体パスを保存する。Claude Codeが実体パスから作るproject slugと
APIエラー監視の参照先を一致させ、監視中のリンク変更で保存場所を取り違えない。

### Cursor親への自動配送

`aiterm-setup`は`~/.cursor/hooks.json`へAiterm専用の`afterMCPExecution`と`postToolUse`を追加する。
他製品のhookと順序は保持し、`command`に`cursor-parent-hook.js`を含むentryだけを更新する。
親の識別はMCP `initialize`の`clientInfo.name`が`cursor-vscode`（またはその後ろに空白を挟む派生名）であることだけで、
会話IDはMCPの`_meta`に来ない。hook未登録は子への送信前に`CURSOR_PARENT_HOOK_UNAVAILABLE`で止め、waiterへ切り替えない。

`afterMCPExecution`またはdispatch toolの`postToolUse`が、tool返りの`parent_delivery.delivery_id`とhook入力の
`conversation_id`を結ぶ。`delivery_id`は`structuredContent`か、`content`のtextをJSONとして読んだ中から取る。
完了観測と本文保存は`parent-delivery.ts`が所有し、記録は`cursor-parent-deliveries`へ分ける。子の予約`claims`は共有する。

親が次のツールを呼ぶと`postToolUse`が未受領の本文を`additional_context`で会話へ差し込む。
親がターンを終えている場合は、receiptの`wait_process`で起動した`cursor-parent-receive`が本文をstdoutへ出して終了する。
`wait_command`はnull。受け取りは`claim.json`の排他作成で一つに決め、hookと受け口の両方へ本文を出さない。
`submitted`はどちらかがclaimした状態であり、modelの読了ではない。24時間以内にclaimが無ければ`failed`とし、
本文は残して自動再送しない。Cursor Cloud Agent／Background Agentはこの受信契約に含めない。

hookを外す時は`aiterm-setup --remove-cursor-parent-hooks`で専用entryだけを解除する。

`trust_project:true`は対象projectの既知のworkspace、hooks、MCP初期同意を起動準備として進める意図である。
Claude Codeの初回テーマ選択は選択済みの項目を確定し、後続の起動準備へ進める。
ログイン方式の選択はユーザーのアカウント設定として扱い、composerと誤認せず`vendor_onboarding_required`で止める。
利用規約の更新の画面（「Updates to Consumer Terms and Policies」、`Accept terms`の選択肢）も、規約への同意と学習へのデータ利用の選択はアカウントの持ち主が決めるので、Aitermは答えず`vendor_onboarding_required`で止める（Mac 2026-11-10、`unrecognized_screen`で166秒待っていた）。
promptなしでも入力受付とharness生存を確認して`startup.ready`を返す。指定なしのpromptなし起動は
従来どおり`startup.not_checked`で返す。初手receiptは未要求・未送信・送信済み未確認・開始確認を分ける。
入力受付の待ちは30秒。画面が起動コマンドの表示のまま（agentがまだ何も描いていない）で切れた時だけ、
起動から50秒まで待つ。Codex親の既定のtool timeout（60秒）の内側に収める（ADR 0078）。
開始の証拠は送信後の実行表示、実行中の既知承認、または同じcursor以降の完了だけとし、残存なしでは代用しない。
Codexの設定エラー等でCLIが終了した場合は、残った画面へ送らず未送信で止める。

`agent_approval`はCodexの現在のcommand／MCP承認を検査し、launch IDを含むdigestと単発の選択へ束縛する。
応答はsend lock内で再観測し、変更・未知・取得失敗では入力しない。Claudeの既存`claude_approval`は維持する。

### 別端末の子（`remote`）

`src/remote.ts`が所有する。`remote`付きの呼び出しは、`ssh <host>`で現地の`aiterm-mcp`を起動し、
同じtoolをMCPのままSSHのstdioへ中継する。sshdが起動するshellの系統は、どのshellでも実行できる
`echo aiterm-probe %OS% $PSHOME`の展開結果で最初に見分け、MCP processの間だけ覚える。cmdは`%OS%`を、
PowerShellは`$PSHOME`を展開し、POSIX系はどちらも展開しない。POSIX系では利用者のログインshellから
`env`のPATHだけを受け取り、処理は`/bin/sh`で行う。profileの出力やfish等の文法差をMCPのstdoutへ持ち込まない。
WindowsはユーザーのPATHで`aiterm-mcp`と`aiterm-wait`をそのまま呼ぶ。起動、hook、transcript、multiplexerは現地のAitermが所有し、
呼び出し側は結果を返すだけにする。現地にポートは開けない。
MCP要求の`_meta`は現地へ不透明なまま渡し、現地resultの`_meta`も変更せず返す。親配送などのローカル投影を加える時も、現地metadataを保持する。

接続先はtool引数で毎回受け取り、Aitermは一覧も既定値も持たない（オーナー裁定 2026-09-26。管理まで持つと重くなるため）。
配送記録には、パスフレーズ本文を除いた接続情報だけを残す。平文のパスフレーズはMCP processのメモリにだけ置き、
`SSH_ASKPASS`でsshへ渡す。答えるのは鍵のpassphraseの問いだけで、その接続はpassword認証を使わない。受け取っていない時は`BatchMode`で止め、端末での対話入力はしない。
同じ接続先への呼び出しはControlMasterで1本のSSHに相乗りする。

POSIXの共有ソケットは`/tmp/aiterm-ssh-<state rootのSHA-256先頭20桁>/cm-%C`に置く。
TMPDIRやXDG_RUNTIME_DIRが長くても、OpenSSHが作成時に付ける17字のsuffix込みで98 bytesとなり、
macOSの104 bytes制限に収まる。state rootごとの分離とprocess間の共有を維持し、askpassと配送記録の場所は変えない。
共有`/tmp`の既存領域は、自分所有の0700ディレクトリだけを使い、それ以外は`REMOTE_CONTROL_DIR_INVALID`で止める。
ソケットの寿命と削除は従来どおりOpenSSHの`ControlPersist=600`が所有する。判断はADR 0076。

自動配送は`ParentDeliveryManager`を別インスタンスで使い、記録を`remote-`付きの保存場所へ分ける。
旧版のreaderは`boundary.remote`を知らないため、同じ保存場所に置くと旧processの照会が壊れる。
子の予約と照会の単位は`deliveryKey`で、接続先のhashを前置きして、この端末の同名sessionと衝突させない。
完了は現地の`aiterm-wait`で観測し、ssh自身の失敗（exit 255）では同じcursorで観測し直す。
現地の`aiterm-wait`が失敗を返した場合はつなぎ直さずに失敗とする。回答は現地の`pty_read(agent_transcript:true, raw:true)`から取り、
完了と別のturnの本文は配送しない。起動と送信は現地で済んだ後に配送を登録するため、送信前に前回の本文を確保する。

## Layer ownership

```text
MCP schema (index)
  -> PTY／共通進行 (core)
    -> harness固有 adapter (harnesses)
      -> 相関state (agent-shared／state-root)
        -> multiplexer／OS adapter (tmux-runtime／agent-resolver)
```

harness固有のready、auth、catalog、transcriptは`src/harnesses/`、OSとmultiplexer差は
`src/tmux-runtime.ts`／`src/agent-resolver.ts`／`src/process-runtime.ts`、共通進行は`src/core.ts`に置く。
stdio stdoutはJSON-RPC専用とし、diagnostic logを混ぜない。

Aitermはtransport、schema、turn相関だけを検証する。command／prompt本文の意味を分類して拒否せず、
harness所有credentialの内容・権限・linkも検査しない。command policyとcredential policyは、実行する
shell、接続先、各harnessの公式CLIが所有する。

## Model catalog

`agent_auth`の共通進行はcore、公式command・status・認証画面の解釈は`src/harnesses/`が所有する。CLIの認証processを通常HOMEのPTYへ一度だけ起動し、`remain-on-exit`と`pane_dead_status`で終了を観測する。credentialを読み取る状態管理や独自OAuthは持たず、Aitermが保存するのは認証sessionのharness・実行file・cwd・phase・引き継いだenvの名前だけである。取消と通常のPTY closeでこの相関記録を削除する。
native明示入口のauth startは、既存SDK RPCのprocess/start/request identityへ結合し、session省略時は一意なPTY名だけを選んで先に予約する。
認証済みno-opはPTY/serverを作らず元のv1/session_id:nullを返す。作成時は実new-session receiptからauth metadataへ
native/server stampと新しいauth世代を保存・結合する。通常agent metadataや本文delivery refを捏造しない。
既存authのstatus/onboarding・取消は同じ世代を各作用前に再検査する。消失済みはnative作用なしで既存v1 receiptを返す。
BellTeamのrefなしpty_send/pty_keyは、この作成proofを保持するauth PTYにだけ許可し、通常Botの未登録本文には広げない。
初回案内のrespawnも同じsession世代を保ち、phase保存は準備受付を通す。旧auth metadataの欠測を現nativeから補わず、
不明な入力・世代・未返却RPCのslotをstatusだけで解除しない。credentialの保存・操作は公式CLIが所有する。
例外は`login: "oauth_token"`（claude-codeだけ、0.70.20、BellTeam usageのClaude 2nd slot。指揮官氏の裁定 2026-11-09）。`token_file`は`<root>/<slot>/oauth-token`の形だけを受ける（a532b3、0.70.99）。`<root>`はMCP processの環境変数`AITERM_CLAUDE_TOKEN_ROOTS`（path区切りの並び。席を起こす製品＝呼び手の側が決める）に並べたfolder。未設定の間は、中立の既定`<HOME>/.aiterm/claude-accounts`と、従来の固定`<HOME>/.bellteam-accounts/claude`（BellTeamが環境変数を置いた後の版で外す）を受ける。他は開始前に`AGENT_AUTH_TOKEN_FILE_REJECTED`。startは状態を聞かずに必ず`claude setup-token`を起こす（configuration_root・auth_ui・binding・respondは従来どおり、paneは400桁でtokenを折らない）。画面に出た`sk-ant-oat01-…`がちょうど1つの時、Aitermがそのtokenを`token_file`へ書く（本人・0600・tmp+fsync+rename・親dirもfsync、古いtokenは置き換え）。書いた直後に`clear-history`と`respawn-pane -k`（`exit 0`）でpaneの画面と履歴を消し、metadataへ`token_written`を残す。tokenはreceipt・auth_ui・log（pipe-paneは開始時に外す）・env・argvに出ない。失敗・取消・tokenの無いexit 0は書かず、元のfileは触らない。statusは、このmodeでは`.credentials.json`を見ず、`token_file`が本人の0600の通常fileで空でない時だけauthenticated（sessionありは加えて`token_written`）。receiptは`login: "oauth_token"`を返し、知らない旧版（黙って`claude auth login`を起こす）を呼び手が見分ける。


PTYが消失した場合は、相関記録の有無にかかわらず`status`が`failed`、`cancel`が既に終了・取消済みを示す`blocked`を返し、どちらも`session_id:null`となる。保存したsession IDを解除して`start`で再開始できる。生存中の通常PTYやharness不一致、記録の破損・読取り失敗はエラーを返す。

Claude／Codex／Cursorは公式statusを照合する。Grokは公式status commandが無いため、`grok models`が`You are not authenticated.`と答えるかで見る（ADR 0090）。auth fileの存在は見ない。
Codexの`codex login status`は`auth.json`の有無だけを答え、ログインの期限が切れた後も「Logged in」を返す。「Logged in」の時は、公式App Serverへ`getAuthStatus`（`refreshToken:false`）、`account/read`の順に聞き、`account`が`null`なら未認証とする。App Serverを起こす環境は、認証sessionへ引き継いだ環境を使う。
Cursorの公式statusが`unable to fetch user details`を返す時は、認証済みとせず`failed`とする。Claudeの期限切れは、公式statusからは見抜けない。
Antigravity以外では、`start`の`relogin:true`は今の状態を聞かずに公式ログインを始める。資格情報を消す処理は持たない。Claudeはlogin完了後に同じPTYへ公式の初回TUIを用意し、初回案内の入力待ちを`blocked`／`input_required:true`へ写す。認証とlauncherの起動準備は別の結果であり、`agent_launch`のready gateを省略しない。

公開receiptは`aiterm.agent-auth-result.v1`で、公式HTTPS URLと明示device codeだけを抽出する。生の画面本文・credential・token・OAuth callback codeは含めない。人の入力は既存の`pty_send`／`pty_key`で同じPTYへ送る。`remote`は標準のremote tool中継を使い、callerはCLI commandや環境ごとの入力方言を組み立てない。

Antigravity checks the current account before opening a dedicated relogin pane. A matching workspace trust prompt returns the requested directory and a bound choice for the official trust action. An idle composer returns the separate bound sign-out confirmation. See the [authentication function and data flow](https://github.com/kitepon/aiterm-mcp/blob/main/docs/architecture/goal-configuration-auth-remote.md#認証).

`agent_models`は、harnessが今選べるmodelとreasoning effortを、そのharness自身の一覧から返す。
BellTeam等の画面は、保存した固定の一覧ではなく、agentを実際に動かす端末のharnessが返す候補を使う。
取得口、出力形式、model IDとeffortの変換は各harness adapterが持ち、`src/model-catalog.ts`は
harness中立の形、effortの並び、形式検証だけを持つ。stdinを渡す起動のOS差（macOSのAqua外の
launchd経由、Windowsの`.cmd`）は`src/agent-resolver.ts`／`src/tmux-runtime.ts`が持つ。

取得はpromptもturnも送らない。Codexは公式App Serverの`model/list`、Claude Codeはstream-jsonの
制御要求`initialize`（hook・MCP server・session保存を止める）、Grokは`grok agent stdio`の
`initialize`、Cursorは`cursor-agent models`を使う。返すmodel IDとeffortは`agent_launch`／
`agent_configure`へそのまま渡せる形にし、Cursorは`<model>-<effort>`の連結で作れる組だけを返す。
harnessの一覧に無い値をadapterが足す時（Claudeの`ultracode`）は`adapter_efforts`で出所を示す。
取得不能と形式異常は明示errorにし、固定一覧や別harnessへfallbackしない。判断の記録は
ADR 0074（repositoryの`docs/adr/0074-agent-model-catalog.md`）。

## Failure and recovery

入力が64KiBを超える、送信lockが残る、harnessがblocking UIにいる、model catalogが一致しない等の
境界失敗は明示errorにする。retry、別model、別harness、別backendへ自動fallbackしない。
stale send lockは並行processとのABAを避けるため自動削除せず、公開APIでは対象sessionを`pty_close`して
同じIDで再作成する。全session一括停止は公開しない。
agent sessionへの送信1本を守る`<name>.agent-send.lock`は持つ時間が長いので、持ち主が終了した残骸を次の送信が片付ける。消す役を`<name>.agent-send.lock.reap`の排他作成で1つに絞り、
その中でもう一度確かめてから消すので、確かめた後で別のlockに入れ替わらない。消す役の印そのものが残った時だけは自動で消さず、`pty_close`を案内する。
終了した持ち主のpidを別のprocessが使い回すと、pidだけでは生きて見える。生きて見える持ち主は、processが始まってからの経過とlockを作ってからの時間を比べ、
lockより後に始まったprocessなら別人と読んで片付ける。消す役の印は、5秒より古ければ残った物と読む。`pty_close`は、どちらも片付ける。

Codexは、サービスの誤りや通信の失敗でturnを打ち切る時も、記録へ`task_complete`を書く（回答は無く、`error`が付く）。完了待ちは、
利用上限（`usage_limit_exceeded`）を`rate_limited`、ほかの`error`つきを`error`で返す。`error`は応答の本文とURLを落とした1行の文、
Codexが書いた種類は`error_kind`で返す。失敗を空の回答の完了として返さない（ADR 0103）。判定と文の整え方は`src/harnesses/codex.ts`が所有する。
Cursorは、誤りで終わったturnを、記録の`turn_ended`へ`status: "error"`と文で書く。完了待ちは、利用上限の文を`rate_limited`、
席で止めたturn（`User aborted request`）を今までどおり`done`、ほかを`error`で返す。`error`は1行の文、文の頭の角括弧の名前は
`error_kind`で返す（ADR 0106）。判定と文の整え方は`src/harnesses/cursor.ts`が所有する。
Cursorの現在Error表示も同じharnessで解析し、完全なJSONの`error.code`が`prepaid_balance_exhausted`ならuser記録を待たずerrorへ進める。説明文のcodeや壊れたJSON、後続composer/busyを持つ旧表示は採用しない。stopの非busy保全は変更しない。

Grokのread-only sandbox起動拒否は、`src/harnesses/grok.ts`の
`assertGrokSandboxNotRejected`がCLIのエラー表示から検出する。`src/core.ts`の共通入力受付待機は
Grokの場合だけこの判定を呼び、`GROK_SANDBOX_STARTUP_FAILED`で原因と未送信を返す。
初回prompt付き起動と通常dispatchに適用され、他harnessの入力受付判定には適用しない。
`trust_project`指定なしのpromptなし起動応答はPTYへの起動要求を示し、入力受付の確認は後続の送信時に行う。

hookパスのシンボリックリンク等を拒否する判断はGrok CLIが所有する。AitermはCLIが出した拒否を伝え、
hookのコピー、設定の置換、sandboxの解除は行わない。原因を設定の管理元で修正した後、対象sessionを
閉じて起動し直す。検出の回帰試験は`test/grok-startup.test.mjs`に置く。

Grokのmanaged起動は公式`--trust`を渡し、指定cwdの信頼状態はGrok CLIが管理する。
`grokLaunchBlockingDialog`は信頼確認を入力受付から除外し、scrollbackのshell promptを取り違えない。
`grokTuiBusy`は応答中の表示だけを実行中の根拠にし、完了後も残る`[hooks: 成功/失敗]`を含めない。
これらのCLI固有判定は`src/harnesses/grok.ts`が所有し、共通処理は判定を呼び出す。

Grokの終了済みerrorターンにweekly-limit質問カードが残る場合、通常dispatchだけが
現在のviewportを読み、harness生存と最新turnのエラー完了を確かめて`X`を一回送る。
既存の入力受付待機を通した後に完了cursorを取得し、今回の本文だけを送る。
実施した解除は既存receiptの`pane_input_recovery`に`grok_rate_limit_dialog_dismissed`として載る。
解除条件の不成立は`GROK_RATE_LIMIT_RECOVERY_BLOCKED`、解除後の入力受付失敗は
`GROK_RATE_LIMIT_RECOVERY_FAILED`で未送信を返す。読取・観測・設定・steerはこの解除を行わない。

`grokRateLimitDialog`が見出しと操作footerの組を所有し、過去logや後続UIのあるカードは採用しない。
privacy案内は現在の枠付きcomposerとmodel footerが見える場合だけ入力受付を妨げない。
完了観測は成功eventを優先し、今回のerror eventと現在のカードが揃えばturn情報付きの`rate_limited`を返す。
Grokのerror eventが先に見え、上限panelがまだ無い場合、待機呼出しは既存の見回り一回分だけ後に現在panelを再確認する。上限が無ければ元のerrorを保ち、途中の次turn開始や元launch消失を再検査する。timeout=0の即時照会は待たない。遅い全描画の成功を保証せず、入力・provider要求を再送しない。
完了の見回りは100msで、画面を読む確認（利用上限の知らせ、Cursorのhook拒否の表示）は別の間隔で行う。画面を読むたびにtmuxを1回起動するため。
Claude・Grokは2秒、Cursorは1秒に1回で、待ちに入った最初の周回では必ず読む（ADR 0085）。
新turnの完了前に古いlogだけで上限を返さない。購入・再認証・過去prompt再送・定期再試行は行わない。
画面判定と模擬CLIの実PTY試験は`test/grok-rate-limit.test.mjs`に置く。

## Platform contract

- macOS／Linux／WSL2: tmux。
- Windows native: psmux 3.3.8以上、PowerShell 7、harness内部用Git for Windows。
- Windows PowerShell 5.1、PowerShell 6、`cmd.exe`、WSL bridgeへfallbackしない。
- multiplexer serverをまたぐ入力はUTF-8安全な256-byte chunkとdrainで直列化する。

## Diagnostics and local error state

`diagnostics`はread-onlyで、PTY backendとagent dependencyを検査する。runtime error aggregateは
製品所有のlocal stateに固定codeと集約metadataだけを保存し、既定ではnetwork I/Oを持たない。
BugHubへの報告は、利用者が明示して有効にし、合鍵のファイルがある端末だけが、別processで行う。
きっかけは記録・解決・起動・手動の4つで、定期的な見張りは置かない。受け取り済みにするのは応答の署名まで確かめた時だけ（ADR 0079）。
記録するのは、Aitermが動く前提が欠けた時の固定の3種類だけ。通信の失敗・取消・待ちの時間切れは記録せず、呼んだ側へ返す（ADR 0102）。工場reporterとの
連携は明示opt-inの任意adapterであり、未設定時もAiterm本体は単独動作する。raw error、prompt、出力、
transcript、path、credentialを保存・公開しない。
親配送hook（Claude Code・Cursor）の登録状態は`src/parent-hook-diagnostic.ts`が利用者設定の読取りだけで要約し、
2つ目のtextとして返す。1つ目のfactory向けJSONは項目も`overall`の意味も変えない（ADR 0077）。

## 変更条件

公開schema、完了境界、state ownership、platform backendを変える時は、原因の最小再現、focused test、
関連ADR、日英README、CHANGELOGを同じ変更で同期する。現行制御から外れた完了・棄却・中断・失効・置換済みの設計planはcurrentへ残さずarchiveへ移す。
旧設計draftは[`archive/01_design-plan.md`](https://github.com/kitepon/aiterm-mcp/blob/main/docs/archive/01_design-plan.md)に保存する。


Claude authentication URL receipts recognize the official claude.com/cai/oauth/authorize PKCE authorization request and its nonsecret code=true display flag. Callback authorization codes and tokens remain excluded; the common URL credential filter is unchanged.


### 認証画面と専用応答

（0.70.22で廃止: Claudeの起動前auth statusは席の私的envの資格を見ずに動く席を断っていたため、起動前確認をやめ、未ログインは起動後のlogin画面判定が止める。以下は0.70.21までの端末の答えとして呼び手側の写像だけ残る。）Claude起動前の公式auth status拒否はharnessが`AgentAuthenticationPreflightError`として所有し、通常MCPのfailが`aiterm.agent-launch-error.v1`へ投影する。既存数値exit codeと文言を維持し、未認証・確認不能の機械code（timeoutは拒否せず起動へ進み、未認証なら起動後のlogin画面判定が止める。`CLAUDE_AUTH_STATUS_TIMEOUT`は旧版の端末だけが返す。ADR 0020追補）、authentication_preflight/not_issued/session_created:falseだけを追加する。CLI status本文・stderr・資格・推定したexpiry原因は持ち出さず、この拒否は認証PTYの入力や起動後turnの終端とは分ける。

`agent-auth-ui.ts`が既v1 receiptに追加する`auth_ui`とrespondの型を所有する。Native harnessが公式URL・device code・空code欄・現在のラベル付き選択肢を識別し、Rootはキー列を作らない。不明な入力段階はunavailable。coreが既auth metadataのdev/ino/作成・更新時刻、native session/pane/server/PID開始識別を照合する。legacyのlaunch UUID欠測はnullのまま扱い、無関係なflowをadoptしない。新startは既launch_id欄を必ず設定する。

respondは既session send lock内で現在の空欄/段階と世代を再検証し、専用auth paneのpipe loggingを入力前に停止する。新auth paneは公式CLI起動前にloggingを停止する。通常send・lastcmd・mark・turn・journalを通さず、POSIX tmux load-bufferへstdinで送り、immutable pane IDへpaste/Enterを一回送る。secretはargv/fileへ渡さずbufferを消す。CLIの独自資格保存はCLI所有で、Aitermの非保存保証とは区別する。入力前の拒否はnot_issued、入力開始後の所有/結果欠測はunknown。元画面へ勝手に戻す・再送する回復はしない。Windowsは既psmux送信だけで前面所有を証明できないため専用respondを未対応として拒否する。macOSはPOSIX経路のsource実装であり実OS受入は別gate。


Claude authのcurrent menuはharnessの単一parseがphase/rows/selected/入力占有を所有する。古いthemeと新loginが同viewportに残っても最後の現在phaseだけを採り、coreはそのselected_idでnavigateする。code欄が現在phaseならoccupied状態から古いmenu UIへ戻さない。cursor欠測/複数cursor/未知row/後続の未知promptは入力前拒否。Native内部の入力観測は公開auth_uiへ直接返さず、公開schemaを拡張しない。

Authorization-code readback observes the same metadata generation for up to three seconds after one submission. A later redraw may establish a waiting or other recognized stage; it does not establish authenticated status by itself. An unchanged code prompt, replaced metadata generation or failed readback retains unknown without another input.

Authentication process exit observation reads the native exit status and signal independently of PTY EOF. If EOF is visible before either terminal field is ready, the same metadata generation is observed for a three-second window; missing status at the deadline remains unconfirmed failure. Signals and nonzero exits stay failures. Exit0 still requires the official authentication status, with a generation recheck after that call. A disappeared or replaced session, including a pane returning live after EOF, is not adopted. Observation never restarts login or repeats input.

## CLI-owned goal adapter

`agent-goal.ts` owns typed I/O, operation preconditions, host provenance, and result/readback distinctions. `harnesses/codex-goal.ts` maps these operations to the official goal protocol and verifies the loaded thread. `codex-goal-connection.ts` owns the POSIX native rendezvous alias checks; `codex-relay-client.ts` supplies the existing WebSocket request transport with explicit experimental opt-in. `core.agentGoal` binds the original session/launch/harness process and shares existing send admission. No goal state or continuation loop is stored by Aiterm.

The ordinary and native delivery server mount the same `agent_goal` tool. Host Owner authentication precedes the metadata `aiterm/goal: {origin:user}` on its existing local BellTeam connection; the marker only carries the host classification. The default model channel cannot mutate. The historical execution dispatcher recognizes the same action and retains its existing generation/effect gate without a separate ID or queue.

The initial operational scope is a live original launch bound to its native thread. No cold Bot launch, native thread resume, arbitrary thread selection, or manual conversation-switch inference is performed. Missing current binding remains unavailable. Host global pause must control native continuation separately from denying incoming HTTP actions.


The embedded CLI transport exposes inspect/pause/resume/clear plus budget-only editing. Optional field capabilities distinguish objective support from budget support; unsupported objective/mixed edits stop before any effect. A strict budget-only user request uses the official goal service, whose canonical budget is enforced by the original CLI worker. Objective/status mutations never fall through to a competing rollout writer. Native readback compares every requested field, including create's active status. The explicit whole-application stop plan shares one job per selected target and awaits only earlier descendants from its existing snapshot. Independent roots proceed concurrently; selected descendants complete pause and one key before parents. No extra goal ledger, queue, timeout reduction, or replay is introduced.


`harnesses/codex-goal-editor.ts` owns the native goal prompt state machine and styled-placeholder observations; core supplies only the existing PTY/read/key/admission ports. Native command preparation rejects an existing draft. Editor preparation confirms a cleared textarea, literal paste, then one Enter. A trusted no-submission error is used only before goal submission or after positively confirmed cancellation, and the goal manager refreshes native readback instead of restoring an earlier snapshot. Objective-only and budget-only fields are independent capabilities; combined updates remain disabled in the embedded transport.


Ordinary creation is a separate owner callback from objective editing. It sends bounded literal paste events below the official composer's attachment threshold, on the same guarded input channel. A native viewport can hide earlier rows; ordered input and current tail reflection establish readiness, while the full canonical objective and requested active status still determine success. Unsupported reserved objectives and budget-bearing creates never issue a placeholder goal or split an operation.


Goal input ownership is a read-only native precondition, separate from the ordinary prompt sender's optional foreground/termios recovery. The original PID/process group must be foreground and unstopped on the pinned pane TTY, with explicitly observed raw/no-echo flags. `paneTtyInputOwnerReady` shares existing TTY process classification; the goal UI ports and internal `beforePtyWrite` callback repeat this proof before input boundaries. Known refusal before input refreshes readback as not issued; ownership loss after input starts stays unknown. The goal path never sends fg, changes termios or erases another draft to satisfy the precondition.


Claude native goal inspection owns its TUI state machine and native attachment parsing in harnesses/claude-goal.ts. agent-goal-ui.ts supplies only the core-owned input ports; both native managers share exact original binding comparison. A fresh TUI dialog is authoritative; the stream CLI's local-command transcript is a separate native contract and is never presumed to exist in a TUI. Historical attachments alone cannot establish current null. The v2 branch carries the harness's native data; v1 Codex remains compatible. The MCP output has an object root and validates the tagged branch, retaining structured errors. Unsupported Claude pause/resume never query or mutate the TUI. No separate goal record or identifier is stored.

Claude's authorization-request code=true exception is vendor-owned and requires the official authorization path, response_type=code and S256 PKCE challenge. The common credential filter continues rejecting code parameters and tokens.

Claude clear uses the same host provenance and original binding comparison as Codex, with no delegated token or replacement worker. The harness owns one native command submission and composer readiness; the manager owns single-attempt mutation, fresh canonical dialog plus matching clear event, and unknown outcomes. The existing turn interruption path is not called by clear. Global stop continues reporting unsupported native Claude pause separately from the one existing stop-key receipt.

Claude objective changes reuse the native /goal setter after checking the current goal and trusted host origin. They do not emulate Codex pause/resume or numeric accounting. Representation checks bound the objective to a completely visible composer/dialog and reject reserved clear and ambiguous whitespace before submission. The shared native cell decoder preserves dim/inverse styling, letting each harness distinguish its own placeholders; Claude input interpretation and native state remain harness-owned. Claude's native ghost text (queued-input hint, startup example, post-turn prompt suggestion) is one composer row whose visible cells are all dim or inverse with at least one dim; that row is empty whatever its text. Typed text of the same words is not dim and stays a draft, so emptiness is never decided by text. The composer is the lowest ❯ row framed by a rule above and a rule below; a ❯ row outside that frame (the Windows slash-command menu drawn under the bottom rule) is never the composer.


Native Claude goal input also verifies the official per-PID current-session registration, including native session ID, process birth ticks and PID namespace before each input boundary. A switched conversation is refused before goal input; ownership loss after input remains unknown. No conversation is switched back automatically. The registration birth format is measured per OS (Claude Code 2.1.322): Linux boot ticks and PID namespace; macOS `LC_ALL=C TZ=UTC ps -o lstart=` with domain `darwin`; Windows creation FILETIME with domain `win32:<lower-case hostname>`. Other OSes remain unavailable. The exact birth is read once per goal operation; each check re-proves the same pid, birth and argv through resolve(). Windows has no tty foreground group, so for Claude the pane's single harness process proven by resolve() is the input owner and the tty/termios check is skipped.

Grok 1.0.70 inspection verifies active_sessions.json against the original TUI PID, Linux birth ticks, cwd and vendor session. A fresh local /goal status update on that same session establishes null only with an absent state file, or an existing goal whose ID and exact objective remain stable across the query. The native persisted snapshot remains in goal.native; goal.current_status carries the separately parsed current status, phase, safe integer token count and original elapsed display. Resuming can leave persisted phase different from the live worker. Neither an old reply nor the snapshot supplies current values. A busy TUI queues the local slash command. The adapter does not send it on busy minimal views. An already fullscreen root view with a known Goal header and empty boxed composer instead permits native Goal-detail inspection. Core validates pane coordinates and the harness-provided current viewport predicate immediately before the bounded SGR pointer press/release, under the existing generation, PID-birth, current-session, TTY foreground/raw and native-admission checks. The harness uses string-width 7.2.0 display cells, requires the exact untruncated objective and stable native goal ID across the observation, then closes only its recognized modal with a current-row-checked key and confirms the empty composer. It neither switches modes nor stops a turn. The UI has rounded budget text and a phase label rather than an exact native phase/counter: the goal-detail current_status variant preserves those display strings while phase and tokens_used are null. Unknown views, existing drafts, moved hit targets and unavailable native ownership never trigger another input or a query through another leader. No leader, worker or conversation is created or resumed by product inspection.

Grok clear uses the existing host-origin contract and only a fresh UserPaused/Idle status and empty composer on the same original worker. The native manager advertises clear only with a freshly observed existing goal and confirmed input readiness. The harness verifies the same goal ID/objective before paste and immediately before Enter, and accepts only the current anchored completion menu for the exact command when minimal mode hides its model footer. Core repeats current viewport and native ownership checks under input admission. A single /goal clear requires a fresh same-session host-turn reply of Goal cleared. plus absent native state; the manager then reads a separate fresh no-goal status. A known pre-Enter refusal remains not_issued; uncertain input or missing/replaced readback removes the goal and capabilities and reports outcome_unknown. It never retries, restores a goal, interrupts a turn or routes to another worker. Other Grok mutations remain unsupported.

休止の直前には、保存templateではなく元nativeのmodel/effort/fast表示を、同じ送信admissionとcreate receiptで確認する。harnesses/idle-settings.tsが保存しないnative表示の確認/取消しを所有し、coreは既存の入力とready確認を供給する。確認後の画面やattach履歴が最初のsignal前に変われば停止しない。未対応表示や現在設定の欠測はskipし、native表示用の命令を活動時刻へ数えない。詳細と現時点の受入限界はADR0138。

Claude resume preserves the original CLAUDE_CONFIG_DIR selector (including unset) separately from its resolved path; incomplete old selectors remain unavailable. Security notes block startup even when an older shell marker remains above them.

Factory diagnostics keep the v1 default projection and the separate parent-hook text. Optional format v2 adds fixed PTY reason codes and the 5000ms subprocess budget. Native resolution and the single scoped listing consume one deadline; unknown/permission/timeout failures do not prove absence. This uses ordinary native reads and no execution graph, PTY creation or credentials. The subprocess budget is not a hard real-time bound on OS filesystem calls or the complete diagnostics response.


A-1 all-five managed current activity: [function/DFD and state ownership](https://github.com/kitepon/aiterm-mcp/blob/main/docs/architecture/observation-results.md). Current original-pane evidence authorizes every non-Codex read; saved span identity is not freshness. Codex tracking remains unchanged.
