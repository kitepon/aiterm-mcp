> 候補の機能説明。基準初読の記述に、A1–S1の所有者変更を反映した。全fixture/実OSの網羅確認を意味しない。

# 導入・登録・hook移行・更新

基準ce575ce8。図 [setup/update](setup-update.svg) / [PNG](setup-update.png)、[関数対応](source-index.md)。以下はsourceから確認した既存手順で、今回実行していない。稼働席/3host/公開0632は不変。

## Setupの作用順序と所有

`runSetup`はbackend依存準備→同global package登録の解決→MCP経由PTY実probe→5client登録/hook→delivery provider保存→Codex Steerの順で進む。stageごとの失敗はreason_codeへ射影する。backendだけ成功して後段が失敗する途中状態を保持し、全工程をrollbackする仕組みではない。ready/unsupported/failed/restart_requiredを別に返す。

setup-platformは既dependency probeと公式package managerによる導入、その後の同probeを所有する。WindowsはPS7/Git shell/psmux、Mac/Linuxはtmuxを対象とし、明示binary上書きの不良は別binary導入で隠さない。ホスト担当の権限運用は今回の任務外で、sourceを読んだことを導入許可にしない。

globalRegistrationはnpm global rootまたは動作Nodeの既定global rootの実体一致だけを認め、source checkout/一時npm cacheを登録しない。Homebrew Nodeは更新で残るopt実行先を確認して保存する。実probeは登録先のMCPを起こし、一時PTY open→sentinel送信→read→close→client closeを行う。認証済みvendor会話を使うprobeではない。

clientごとの設定形式はsetup-integrationsが所有する。JSON MCPは対象realpathを解決し、既登録の未知field/他serverを保持、temp+backup+rename+readbackで変更する。同binaryを包むmcp-lazy登録は直結へ戻さない。Codex/Grokはnative mcp list/add/getのreadbackを使い、同登録なら書き直さない。異なる登録へ置換する時は既envを渡すが、native addが他設定を保持する保証は拡張しない。Claude/Cursor/AGY hookは各adapter/Steerに委譲する。

hook-only入口はMCP設定・backend準備・実PTY probe・Codex Steerに触れない。Claude/Cursorの検出と専用hookの登録/解除だけを返す。設定診断のreadyは登録形と必要scriptの確認で、hookが現在vendorへロード済み、本文受理済みという意味ではない。

provider descriptorは同global登録のnode/parent-delivery-cli絶対pathと版をsetup時だけ保存し、通常MCP startupでは別source版で上書きしない。外部製品はこのdescriptorを読む境界を持つ。

## CLIのhookの項目を返す（`aiterm-setup hook-entries`、0.70.109。旧名 `harness-entries` は0.70.58、bd14、0.70.119で削除）

0.70.119で旧名 `aiterm-setup harness-entries`（出力 `bellteam.harness-entries.v1`）を削除した。今の名前は `aiterm-setup hook-entries --json ...`（出力のschemaは `aiterm.hook-entries.v1`、`owns.commandIncludes` に `native-entry.js`）。BellTeamは `config/harness-products.json` の `aiterm` 項目で使う（キロ氏の確認 2026-11-27）。定義は bellteam-boundary.md の「汎用の入口」。

BellTeamのCLI登録（BellTeam PR #1396 `cli-registration.md`「One writer per CLI file」、E1 v1.1）では、CLIの設定ファイル（`~/.claude/settings.json` のhook、`~/.codex/hooks.json`、`~/.cursor/hooks.json`）を書くのはBellTeamだけ。Aitermは自分が要るhookを返すだけで、それらのファイルを書かない（モリー氏と合意 2026-11-14）。

`aiterm-setup hook-entries --json --home <席のHOME> --state-root <p> --socket <p> --steer-provider <p> [--codex-binary <p>] [--clients claude,cursor,codex]`
- 入力：`--state-root` `--socket` `--steer-provider` は実行の席のMCP（`native-entry`）に渡すのと同じ値（`parseNativeEntryArguments` が確かめる）。`--clients` の既定は3つ全部。codexを含む時は `--codex-binary`（絶対path）が要る。
- 出力（標準出力に1つのJSON、終了0）：`{schema:"aiterm.hook-entries.v1", product:"aiterm", version, mcpServers:{}, settings:{}, owns:{commandIncludes:["claude-parent-hook.js","cursor-parent-hook.js","codex-parent-hook.js","native-entry.js"]}, hooks:{claude:{<event>:[group]}, cursor:{<event>:[item]}, codex:{<event>:[group]}}}`。hookの中身は、Steerの書き手が空のファイルへ書く物と同じ形（0.70.59まで `configureNativeExecutionHooks` が各ファイルへ書いていた形）（Claudeは `claudeParentHookEntries`、Cursorは `{command, timeout:15}`、Codexは `planCodexParentHooks` の自製品の分）。`native-entry.js` は、席のMCPの登録を見分ける印（旧 `execution-native-server.js` は0.70.119で外した）。
- 書く物：Codexのhookが読むAitermの置き場 `<home>/.config/aiterm-mcp/codex-parent-hooks/config.json` だけ（`enabled`・`codex_home`・`binary`・`command`・`node`・`hook`、`stale_processes` は空）。CLIの設定ファイル、Codexのhookの承認（`hooks.state`）は書かない（承認はBellTeamが同じ回で出す）。
- 失敗：入力の誤りは終了2と標準エラーに1行。標準出力には何も出さない。

データの流れ：BellTeam（CLI登録）→ `aiterm-setup hook-entries` → JSON → BellTeamが各CLIのファイルへ1人で書く（Aitermの項目は `owns` で見分けて置き換える）→ Codexは `hooks.state` の承認もBellTeam。BellTeamは本体 2c948242（0.70.59、2026-11-14 22:04 JST）で切り替えた。席のHOMEへAitermがhookを書く `configureNativeExecutionHooks` と公開の入口 `aiterm-mcp/execution-native-setup` は 0.70.60 で外した（モリー氏の確かめ：どの分岐も呼ばない。古い本体は自分のimageの古い版を使うので戻しても壊れない）。`setup-integrations` の3つは、BellTeamの予備の分岐（native の登録が作れなかった時）が呼ぶので、モリー氏がその分岐を外すまで残す。利用者が自分で流す `aiterm-setup`（`--hooks-only`・`--codex-steer` を含む）は今のまま。

## Codex Steerと旧relay

通常Steer導入はsetup-codex-hooks→Steerのplan/apply/登録readback/承認であり、旧CODEX_CLI_PATH relayとは別。公式hook登録・承認が成立してから旧relayをdisableする。設定完了と既存Codexへの反映は異なり、必要ならrestart_requiredを返す。今のリファクタ指示でrestartはしない。

ensureCodexParentSteerは指定home配下に絞った登録口で、既設定と公式statusが一致すればchanged=false、必要時にenableを呼ぶ。失敗はstatus=failed/reasonで返し、changed=falseだけから一切書込がなかったとは推定しない。native verifyや承認は作用を持つため、単なる読取としない。

旧relayの保存・復元とOS adapterは [relay詳細](codex-relay-runtime.md) へ続く。native execution hook移行は [停止/管理](private-stop.md) のuntracked経路と区別する。

## Updateの版と結果

CLIはtarget specを一回だけ具体版へ解決し、localを先行、各remoteを並行更新する。local失敗でもremoteを継続する。接続先は呼出ごとで、製品の永続host一覧へ保存しない。version/host入力の検証を維持する。

updateLocalはpackage実体とbinからglobal prefixを決め、その**同prefix**へnpm installする。checkは版解決と既導入/稼働MCP数の観測だけで戻る。入替後のpackage versionを確認し、新版setup-cliを別processで実行する。`updated/already_current`はpackage側、`setup_status/setup_reason_code`はsetup側の別field。setupがready以外なら、その理由（setup stderrの末尾）を`message`へ残す。setupが失敗しても既入替を元へrollbackしない。CLI exitは両方を見て成功/再起動要求/失敗を決める。

旧MCP processのコードは自動で入れ替わらず、running_serversは観測できなければnull。tmux/psmux席の保持と、新MCP登録の反映は別である。更新成功を稼働全consumerの新版利用へ直結させない。

0.70.91（a482r）から、入れ替えの直後に新版の`retire-stale`が旧版の席を整理する（次節）。`updated`の時だけ走り、`retire`フィールドに結果を載せる。

remoteは既SSH shell判定を使い、現地の通常aiterm-updateまたは同packageのupdate-cliへ委譲する。旧版で命令がなければ具体版を導入してから同入口を使う。check時は導入しない。最後のJSON resultを現地結果として抽出し、SSH exitだけを受入へ代用しない。未知JSON/無結果はfailed、接続/結果不明後に入替や送信を自動再走しない。

## 端末の同梱runtime（provision）

BellTeamの端末（macOS arm64/x86_64、Linux x64/arm64）には、利用者のHomebrew・npm・Nodeを使わない製品所有のruntime（macOSもLinuxもtmuxを同梱し、端末のtmuxは要らない）を`aiterm-remote-terminal provision --ref R`で入れる（[remote terminal](remote-terminal.md) R16/R17）。`aiterm-setup`と`aiterm-update`の経路は変えない。runtimeは公開release assetを端末自身がcurlで取り、sha256を照合し、`~/.aiterm/runtime/.stage-<pid>`で展開・smokeしてから`current`へ入れ替える。POSIXは版つきの置き場`runtime/<name>`を一度置いたら変えず（同じ名前が既にあれば`<name>.<n>`。既存の物は改名も削除もしない）、`runtime/active` symlinkを`rename(2)`一回で付け替える（同梱nodeの`fs.renameSync`）。旧方式の`mv current previous; mv staged current`は`current`が約1ms無く、その間の起動・遅延importが`ERR_MODULE_NOT_FOUND`で落ちた（rabbit 2026-12-12）。Windowsは従来どおり`current` junctionを付け替える。古いAitermが入れた端末の実ディレクトリ`current`・`previous`はそのまま残し、古い呼び出し側が使い続ける。tmux serverと稼働中の席は止めない。POSIXの遠隔コマンドは`active/bin`（無ければ古い`current/bin`）をPATHの先頭に置く。wrapperは`pwd -P`で実体のフォルダを解決するので、`active`経由で起動したprocessのコマンド行は版つきの置き場を名指す。assetはrelease公開後に`runtime.yml`がGitHub-hostedのmacOSとLinuxのrunnerで作り、公開用jobが4つのtarballと1つのSHA256SUMSを付ける。

## 席のhookは `runtime/current`（POSIXは `runtime/active`）を指し、古い版の置き場は席の設定が名指す間は残す（a535、0.70.121）

原因（2026-11-28、フォックスのアニス氏の席）: Windowsでは `runtime\current` が junction で、node は実体 `runtime\aiterm-runtime-<版>-win32-x64` へ解決する。席の `claude-settings.json` の Stop・PermissionRequest・PreToolUse の hook はその実体の版つき path を名指しており、入れ替えは古い置き場を中身ごと消した（使用中の `bin`・`node` だけが残った）。席が走っている間にターンが終わると hook が `Cannot find module` で落ち、`agent_done` が書かれなかった。

直し: (1) 新しい席の3つの hook と node は `runtime/current` 経由の path で書く（`runtime-path.stableRuntimePath`。`current` に同じファイルがある時だけ。Homebrewなど runtime 外の path は変えない）。(2) 休止した席の再開（`claudeResumeArgv`）は、保存済みの `claude-settings.json` の hook を同じ形へ書き直す。(3) 古い置き場の削除は、WindowsのprovisionがPowerShellで直接消す形をやめ、新しいruntimeの `aiterm-remote-terminal prune-runtimes` に任せる。`current`・`previous` と、保存済みの席の設定が名前を挙げる置き場は残し、使用中で消せない物は残す。新しいruntimeが動かなければ何も消さない。POSIXは版つきの置き場が不変で、hookは`active`を通る（`active`に同じファイルがある時だけ。無ければ古い`current`）。`current`を名指す保存済みの設定も、`active`に同じファイルがあれば再開時に`active`へ書き直す。まだ版つきの path を持つ生きた席は、(3)で置き場が残る間は動き、休止して再開した時に(2)で直る。

**POSIXの置き場の整理**: Linux/macOSでは、使用中のファイルのunlinkも成功するので、削除の成否からidleを推定できない（Windowsは使用中の削除が失敗する）。POSIXのprovisionも入れ替えの後で`prune-runtimes`を呼ぶ。残す物: `active`の実体、ctimeで新しい3つ、保存済みの席の設定が名前を挙げる物、実行中processのコマンド行が名指す物（`ps`）。`active`・process表・席の設定のどれかを完全に読めない時は何も消さない。古いAitermの実ディレクトリ`current`・`previous`は`aiterm-runtime-*`ではないので対象外で、消えない。

**activation結果の判定（状態遷移）**: POSIXの入れ替えは`active` linkだけが確定の記録。rename helperが戻った後（終了codeは問わない）、`readlink active`で判定する: 新フォルダ名なら確定済み（ACTIVATED→PROVISIONED→exit 0へ進み、そのフォルダは決して消さない）。別名、または`active`が無いなら未確定（link・新フォルダを消してRUNTIME_ACTIVATE_FAILED）。読めないなら不明（フォルダを残してRUNTIME_ACTIVATE_FAILED）。PROVISIONED後の`retire`・`prune-runtimes`は、非0終了でもbootstrapの終了codeを変えない（`ALREADY_CURRENT`と同じく0）。`runProvision`は終了code 0だけを成功とするため。

## 入れ替え後の旧process整理（`aiterm-remote-terminal retire-stale`、0.70.91、a482r）

原因: runtimeの入れ替え（provision）も`aiterm-update`も、動いている席のaiterm-mcpとclaude-machine-hostを止めない。席は旧版のcodeで数日動き続け、旧hostが新しい状態の形を読めず席が`unknown`と見え、Latticeが毎分促した（2026-11-21、Macで再起動まで直らなかった）。

`retire-stale [--since <epoch秒>] [--force] [--json]`（端末側、新版のcodeで走る）:
- 入力: `since`（そのcodeが有効になった時刻）。省略時はruntimeの`ACTIVATED`（provisionが入れ替えの瞬間に書く。POSIXは`active` linkのctime。書く前に落ちた run は次のprovision（`ALREADY_CURRENT`でも）が同じ値へ直す）、無ければ`active`、それも無ければ`current`のctime。
- 対象の席: native sessionのpane以下に、`aiterm-mcp`（`dist/index.js`・binのリンク）か`claude-machine-host.js`のprocessで、`since`より前に始まった物がある席。呼び出し元自身を含む席は触らない。コマンド行の分け方は、POSIXは空白区切り、Windowsは引用符を解く`windowsCommandLineArgv`。席の物かどうかは親子の連なりで決まる（Windowsは親を付け替えないので、間のprocessが先に終わるとその下は席の外と読む。`cmd.exe /c`のshimは子を待つので切れない）。
- 席ごとの結果: `hibernated`（`hibernateAgentSession`。idleで復帰記録があり、次の配送が新版のcodeで起こす）／`busy`（作業中。触らない。idle時計かもう一度の呼び出しで休止する）／`unavailable`（理由つき: 復帰記録が無い、状態が`unknown`など。触らない。BellTeamが`restart_session`で起こし直す）／`ended`（`--force`の時だけ。旧processを終わらせ、席は`exited`になって次の配送のwakeを待つ。作業中のturnは失われる）。
- 席に属さない旧aiterm-mcp（15分以上前から動き、`since`より前に始まった物）はSIGTERM。warm sessionは10分で入れ替わるので、実作業を切らない。
  - 止めるのはaiterm-mcpだけ。席の外にある`claude-machine-host.js`は止めない（この端末の一覧に無い席の本体かもしれず、止めるとturnが失われる）。
  - Linuxでは、呼び出し元と同じPID namespaceのprocessだけが対象（`/proc/<pid>/ns/pid`が`/proc/self/ns/pid`と一致）。違う物と読めない物は残す。hostのprocess表には同じuidのcontainerの中も載り、そこの席はcontainerの中のAitermが受け持つ（2026-12-31、Rabbitで3つのcontainerの席13個を止めた）。macOSとWindowsの表にcontainerの中は載らないので、この確認は無い。
- 席の状態・会話・復帰記録は書き換えない。休止は既存の休止の手順そのもの。

### 掃除の機能

席の整理の後に走る、席に属さないserverの掃除。

```mermaid
flowchart LR
  U[更新した端末] --> R[retire-stale]
  R --> H[自分の席を休止する]
  R --> K[自分のPID namespaceの、席に属さない旧aiterm-mcpを終える]
  R -.->|触らない| C[containerの中・読めないprocess・席の外のmachine host]
```

### 掃除のデータの流れ

```mermaid
flowchart LR
  T[process表] --> S{席の外の旧aiterm-mcp?<br/>15分以上・呼び出し元でない}
  P[席の一覧のpane] --> S
  N["/proc/&lt;pid&gt;/ns/pid（Linuxだけ）"] --> M{呼び出し元と同じPID namespace?}
  S -->|はい| M
  M -->|はい| K[SIGTERM・ended_serversに数える]
  S -->|いいえ| L[残す]
  M -->|違う・読めない| L
```

### 掃除の状態遷移（processごと）

```mermaid
stateDiagram-v2
  [*] --> 稼働中
  稼働中 --> 稼働中: 対象外／別namespace／読めない／読めない席がある
  稼働中 --> 終了: 同じnamespaceの席に属さない旧aiterm-mcp → SIGTERM
  終了 --> [*]
```

データの流れ: provision（入れ替え）→ `ACTIVATED`書込 → 新runtime（POSIXは`active`、Windowsは`current`）の`aiterm-remote-terminal retire-stale --since T` → 標準出力の1行JSON → provisionの結果行`AITERM_PROVISION_RETIRE <json>`（失敗は`AITERM_PROVISION_RETIRE_ERROR`で、PROVISIONEDは取り消さない）→ `aiterm.remote-provision.v1.retire`。`ALREADY_CURRENT`でも走る（busyだった席を、provisionをもう一度流して整理できる）。`aiterm-update`（`updated`の時）は導入前の時刻を`since`にして同じ入口を呼ぶ。

失敗の出口: retireの失敗は入れ替え・更新の成否を変えない。残った席は結果に名前と理由が載り、席が休止するか`--force`で整理される。

## 配送CLI・先行起床の境界

parent-delivery CLIはCodex verify/submit/state/providerを返す。UUID・絶対home・非空本文とpending/claimの同delivery重複を検査し、queue受付、hook状態、turn、wake、queued=null/errorを分ける。これは全storage原子重複排除の新保証ではない。generic例外はpath/本文を反射しない固定messageへ射影する。

mcp-lazy向けdelivery-wakeはnative子processなしでowner記録を読み、closed/PID不在/取得可能な出生差からorphanを探し、wake claimをmkdirで取得する。30秒TTLは**起床担当claim**の更新で、配送完了・native停止・execution lockの時間切れ回復ではない。既claim整理/mtime更新という書込も持つ。先行起床のexit0を配送完了のreceiptにしない。

A4aの契約import以外のsetup/update動作は不変。全setup fixture/公開release実行の再受入は未実施。導入・更新・hook/資格/Host操作・公開は今回0。
