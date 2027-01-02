> 候補の機能説明。基準初読の記述に、A1–S1の所有者変更を反映した。全fixture/実OSの網羅確認を意味しない。

# Native端末・process・入力・表示の境界

基準Aiterm ce575ce8。Aiterm130/130実装moduleの初読を完了した現在図。[native runtime図](native-runtime.svg) / [PNG](native-runtime.png)、[関数対応](source-index.md)。全caller/test/fixtureの独立照合は残る。実OS probeや稼働席操作で検証したものではない。

## 所有とデータの流れ

| 実装 | 所有するもの | callerへ返すもの / 副作用 |
| --- | --- | --- |
| [tmux-runtime](../../src/tmux-runtime.ts) | POSIX socket、Windows namespace、binary/locale、native ID/pane routing、環境継承、shell方言 | command code/stdout/stderr、native作成receipt。process作成、buffer入力、設定・一時file・Mac GUI job等の作用 |
| [process-runtime](../../src/process-runtime.ts) | process一覧・PID出生・CPU・親系統・probe識別・signalのOS差 | 内部のcommandと公開用digestを分離。欠測/拒否/存在と開始時刻nullを分ける。POSIXのprocess表のうち同期読み（`readRuntimeProcesses`）に時間の上限は無い。非同期の共有読み（`readRuntimeProcessesShared`）は60秒で打ち切る: 答えない`ps`が後の読みを全部止めないためで、打ち切りは「読めない」（`ProcessProbeError` ETIMEDOUT）であり「終了した」ではない。全OSの`pty_send`・`pty_read`・`pty_list`・`agent_launch`・`agent_configure`・復帰の経路は、入力の枠を開く前に`readProcessTableAhead`／`readProcessIdentitiesAsync`で読み、main threadを止める`ps`／pwshを起こさない（例外と`pty_observe`は[main-thread-waits.md](main-thread-waits.md)）。出力の上限（maxBuffer）と、`ps`自身の失敗（起動不能・非0・読めない出力）の拒否は残す。Windowsのpwsh読取（15秒）は変えない |
| [psmux worker](../../src/psmux-send-worker.ts) | loopback認証peerへpayloadを分割送信する一回処理 | 認証応答とcommand応答を別に確認。途中失敗を再送へ変えない |
| [PowerShell解決](../../src/windows-powershell.ts) | 候補探し（PATH上のpwsh.exe→`%ProgramFiles%\PowerShell\7\pwsh.exe`をstat、無ければwhere.exe）、実pwshのCore/major>=7照合、`runtimeStateBase()`下のper-user検証済みcache（`aiterm-pwsh7.json`: executable・size・mtimeMs・edition・major） | 検証した実体を返す（[ADR 0043](../adr/0043-windows-powershell7-contract.md)のままCore/major>=7を実体で確認し、PowerShell5.1/PS6/cmd fallbackなし）。cacheはexecutable・size・mtimeMsが全て一致した時だけ子processを起こさず返す。不一致・欠落・破損は実体probe（15秒）で再検証してから書き直す（書込失敗は解決を失敗させない）。probeのETIMEDOUT/EAGAIN/ENOMEM/EMFILE/ENFILE/signal終了は一時失敗として、原因コードを含む別のAitermErrorで返し、「PowerShell 7が必要です」へ分類せずcacheへ書かない。「必要です」はENOENT・非Core・major<7・OSエラー無しの非0終了だけ。注入probeの時はcacheを使わない。別の旧psmux access workaroundは専用5.1呼出を持つため、この方針を全runtimeに広げない |
| [Windows補助program解決](../../src/windows-exec.ts) | Windowsで`ssh`・`where.exe`・`taskkill`・`cmd`・`psmux`・`rtk`などを、system folderと絶対のPATH項目だけから探す。作業folder・空・`.`・相対・drive相対は見ない。`where.exe`はSystem32を作業folderにして呼ぶ | 絶対path。無い時は存在しない絶対pathを返し、呼び手の通常の「使えない」失敗になる。裸の名前では起動しない |
| [PowerShell引用](../../src/powershell-quote.ts) | 単引用符literal（`'`と`U+2018`–`U+201B`を二重化、NULは拒否） | PowerShell scriptへ入れる値の唯一の作り方 |
| [置き場選択](../../src/sock-dir.ts) | POSIXのsocket・pane file置き場の持ち主確認と代替（[状態表](lifecycle-state-ownership.md)） | 0700のfolderと0600のfile |
| [RTK](../../src/rtk.ts) | 既観測出力の分類と縮約 | 読取表示だけ。コマンド実行/成功/agent完了を決めない |

## native本人性と作用先

private execution gate→native session/pane routing→server側の出生条件付きcommandの順で変換する。native routing自身は作用の権限を作らない。復帰/新規のframeが別native receiptへ入れ替わる場合は拒否し、同名sessionのprefix一致へ戻さない。sender側の検証に加え、受信server側のconditionでserver/session/paneの再利用も照合する。

POSIXはtmuxを明示AITERM_TMUX→PATH→Homebrew既定pathで解決し、明示指定の失敗を別binaryへ隠さない。Windowsはpsmuxを-L namespaceで分離する。64MiB出力超過をcode1+空stdoutへ変換せず例外にし、POSIX binary消失はcache破棄と依存エラーへ返す。 A `tmux -V` that fails for lack of memory/processes/descriptors or is killed by a signal answers `PTY_START_FAILED` without caching and without a `PTY_DEPENDENCY_UNAVAILABLE` runtime record; only a missing or failing binary is a dependency fact.

通常runtimeはpsmux3.3.8のsession0起動時にserverへの限定query権限を付ける既workaroundを持つ。失敗はstderr固定prefixの診断とfailed返却で、全session成功を保証しない。この製品実装の読取と、担当外のホスト権限運用は別であり、今回その作用は実行していない。

### Native identity refusals on input paths (BugHub 7681ba25 and b740c850)

入力経路（pty_send / agent_send / 復帰dispatch / key）のnative本人性の拒否は、すべて型付きの `AgentResumeError`（`code: AGENT_RESUME_UNCONFIRMED`、`_meta["aiterm/resume_error"]`）で返る。日本語の文言は古い呼び手のためにそのまま残す。追加の項目は `input` と `reason`:
- `reason`: `native_replaced` は証明できた時だけ（完全な一覧からsession/native idが消えた、tmuxが「sessionが無い／server無し」と答えた、serverまたはpaneの起動時刻・pane idが違う、起動世代の記録が違う）。一覧・`display-message`・process本人性の読み取りの失敗（busyなserver、書式の時間切れ、ps/procの失敗）、本人性の記録が読めない・無いは `identity_unknown`。読めない事を「置き換わった」と誤報しない。
- `input`: この送信の最初の入力作用（send-keys / paste-buffer / load-buffer。Windowsのdirect worker送信を含む）より前の拒否は `not_sent`（呼び手は再送してよい）。最初の入力作用の後の拒否は `unknown`（呼び手は決して再送しない）。入力作用は、本人性の検査を通り、server側の条件に拒まれずに走った時に印が付く（拒まれた作用は走っていない）。

作成・復帰したnativeの本人性を読めない時の文言は、末尾の ` native_reason=<token>` で場所を名乗る（tokenは `[a-z_]+`、詳しい事情は括弧内）。分類（`input`・`reason`・code）は変えない。

| token | 場所 | 返り方 |
|---|---|---|
| `sessions_list_unreadable` | `verifyCreatedNative`: session一覧が読めない（欠けた後の再読を含む） | `identity_unknown` |
| `display_message_incomplete` | 同: `display-message`の欄が再読しても欠け、一覧にはpinned native idがまだある（無ければ `native_replaced`） | `identity_unknown` |
| `display_message_failed(status=N)` | 同: `display-message`が失敗し、消滅を証明できない | `identity_unknown` |
| `process_start_unreadable(<detail>)` | 同: serverかpaneの出生が読めないと出生の読み手が答えた（`missing_pid`・失敗終了・解析不能） | `identity_unknown` |
| `creation_process_start_unreadable(<detail>)` | 新規起動の作成callback | `AGENT_LAUNCH_NOT_STARTED`／`UNCONFIRMED`の文言の中（`resume_error`は無い） |
| `resume_process_start_unreadable(<detail>)` | 復帰の作成callback | `AGENT_RESUME_FAILED`、`input: not_sent`（`reason`は無い） |

`verifyCreatedNative`で、tmuxの5つのidが全部一致した後の出生の読みが**答えなかった**時（時間切れ・signal・起動失敗。`ProcessStart.unanswered`）は断らない。起動時刻が違えば `native_replaced`、idの不一致・消えたpane・一覧や`display-message`の不読は上のとおり。作成・復帰の出生の読みは起動時刻を控えるので、答えが無ければ断る。

macOSでは`verifyCreatedNative`（tmuxの作用ごとに走る同期の枠）はtmuxの5つのidだけを比べ、`ps`を起こさない。出生の比較は`withAgentSendLock`が送信ごとに1回、枠を開く前に非同期で行う（`verifyDarwinBirths`、上限1000ms）: 違いを証明できれば`native_replaced`（`input: not_sent`）、答えが無ければ進む。同期の単独key送信（`sendKeyResult`）はidの比較だけになる。LinuxとWindowsは枠の中で出生も比べる（変更なし）。

macOSの作成・復帰は、同期の作成callbackでは受領（receipt）だけを持ち、tmux呼び出しを出てから出生を非同期で読み、そのあとで起動の命令を打つ:

```
new-session（callback: receiptを保持、送信の受付は持ったまま）
  → 出生2件を非同期で読む
    ├ 読めた   → 5つのidを再確認 → resume-nativeを記録 → 起動の命令を打つ
    └ 答え無し → 型付きの拒否（input: not_sent）。何も打たず、記録せず、tokenを条件にした巻き戻し（psを使わない）。次の起動は新しく読む
```

`<detail>`は `code=<OS code>`・`signal=<名前>`・`status=<終了値>`・`stdout_bytes=<数>`・`parse_failed`・`missing_pid` だけで、argv・stderr・env・command行は載せない。pidが無いだけでは `native_replaced` にしない。

```
verify (before body, and at every tmux effect/targeted read inside the body)
  ├ listing/display/identity unreadable ─> NativeIdentityError(identity_unknown)
  └ proven different / gone ────────────> NativeIdentityError(native_replaced)
issuance (one send-level record per send, held by withAgentResumeTarget whether or not a native frame exists, shared by every nested frame and by a frame-less send (no receipt, not resumed); never cleared):
  false ─ input command passes verify and runs unrefused / Windows direct send begins / machine append begins (set BEFORE appendInput) ─> true
a frame-less runTmux input command also marks it before it runs; typedNativeIdentity ORs the construction-time value with the send record, so an error built outside any frame still types from the record. NativeIdentityError captures issuance at construction (errors.ts probe → send record) and every frame stamp may only raise it to true:
  a refusal raised after input is possible is "unknown" however it propagates (nested frames, standalone key, no receipt, withAgentNativeOperation's own verify, a non-Promise thenable)
withAgentResumeTarget / withAgentNativeOperation: ─> AgentResumeError{input: inputIssued ? "unknown" : "not_sent", reason}
assertAgentSendHarness: PaneReadFailure (pane liveness read rc!=0 or unrecognised reply) ─> NativeIdentityError(identity_unknown; on an unrecognised rc=0 reply a pinned frame first runs its own verify, which refuses native_replaced when the pinned native id is gone, and a send without a receipt answers native_replaced when a complete listing no longer has the name), same Japanese text; reads outside input admission stay plain AitermError
```

No receipt: with no `.resume-native.json` and no `resumed_from`, `withVerifiedAgentResumeTarget` runs the body with no native frame (first verification does not exist, so a refusal before any input stays `not_sent`); the record alone separates `not_sent` (A–C) from `unknown` (D, E, machine append).

Regression matrix (`test/pane-input-outcome.test.mjs`, `pane-input-outcome-machine.test.mjs`, plus no-receipt variants of both and `pane-input-outcome-mcp.test.mjs`: a real validating MCP client calls pty_send and sees `aiterm/resume_error` input unknown, no message contents, one typed body): malformed / rc!=0 / vanished at A before ready wait, B ready wait, C before paste = not_sent; at D after paste before Enter and E Enter = unknown; reasons identity_unknown (malformed, rc!=0) and native_replaced (vanish). A machine seat makes no native/tmux probe once `waitInputConsumed` returns true, so the send or steer returns its receipt. Each case asserts the effect (composer draft / host-consumed prompt) and that the body was typed at most once (no replay).

### 消えた端末の空の読み（機能図・データフロー・状態）

tmuxは、sessionが消えた直後でserverがまだ答える間、そのsessionを指す `display-message` に rc=0 と空の欄を返す。psmuxは、processが消えた直後もsessionを一覧に残し、`display-message` にはrc=1（no server running on session）か空の欄を返す。失敗も空の欄も消滅を証明しないので、受領の無い読みは完全な一覧を読み直し、名前が無い時だけ消滅（入力の受付以外は `missing`）にする。一覧にある・読めない時は今までどおり失敗にする。休止の `checkAgentIdle` のpaneの読みと `kill-session` も同じ規則を使う。pinned frame（受領あり）は名前でなくpinned native idで判定する。同じ名前が作り直されると、名前は一覧にあるが古いpaneは空で読めるため。受領の無い送信はidを持たないので、名前の一覧で判定する。

#### 消えた端末の機能

```mermaid
flowchart LR
  A[入力経路の確認] --> O[observeSessionNative: pane生死の読み]
  A --> V[verifyCreatedNative: 5つのidの読み]
  O -->|rc!=0・受領なし| P
  O -->|rc!=0・pinned frame| F["PaneReadFailure{sessionGone}"]
  O -->|rc=0で欄が読めない・pinned frame| G[frame自身のverify]
  G -->|native idが消えた| E
  G -->|通る| F
  O -->|rc=0で欄が読めない・受領なし| P[nativeSessionPresence: 名前の一覧]
  P -->|名前が無い・入力の受付以外| M[missing]
  P --> F
  F --> H[assertAgentSendHarness]
  H --> E[NativeIdentityError: reason]
  V -->|欄が欠けたまま| L[一覧の再読]
  L --> E
```

#### 消えた端末のデータの流れ

```mermaid
flowchart LR
  S[tmux/psmux server] -->|pane_pid・pane_dead| O[observeSessionNative]
  S -->|受領なしで失敗か欠けた時だけ list-sessions| O
  S -->|pinned frameで欠けた時: native idの一覧と NATIVE_PANE_FORMAT| G[frame自身のverify]
  G -->|native_replaced| R
  O -->|sessionGone| H[assertAgentSendHarness]
  H -->|true: native_replaced<br/>false: identity_unknown| R[AgentResumeError]
  S -->|NATIVE_PANE_FORMAT と list-sessions| V[verifyCreatedNative]
  V --> R
```

| 読み手 | 入力 | 出力 | 状態の持ち主 |
|---|---|---|---|
| `observeSessionNative` | `#{pane_pid}` `#{pane_dead}`、失敗か欠けの時だけ、pinned frameはframeのverify、受領なしは `list-sessions` | frameのverifyが `native_replaced` を投げる。受領なしで一覧に名前が無ければ、入力の受付は `sessionGone` の失敗、ほかの読みは `missing` | tmux/psmux server |
| `assertAgentSendHarness` | `PaneReadFailure.sessionGone` | `reason`: true=`native_replaced`、false=`identity_unknown`。`input` の規則は変えない | 送信の受付記録 |
| `verifyCreatedNative` | `NATIVE_PANE_FORMAT`、欠けたままの時だけ一覧 | 一覧に無い=`native_replaced`、ある=`display_message_incomplete`、読めない=`sessions_list_unreadable` | tmux/psmux server |

#### 消えた端末の状態遷移（1回の読み）

```mermaid
stateDiagram-v2
  [*] --> 読む
  読む --> 既存の判定: 欄がそろう／pinned frameのrc!=0
  読む --> 読み直す: verifyCreatedNativeで欄が欠ける
  読み直す --> 読み直す: まだ欠ける（4回まで、50 ms間隔）
  読み直す --> 既存の判定: 欄がそろう
  読み直す --> 一覧で確かめる: 欠けたまま
  読む --> 一覧で確かめる: observeSessionNativeでrc=0の欄が欠ける／受領なしのrc!=0
  一覧で確かめる --> missing: 受領なしで名前が無い（入力の受付以外）
  missing --> [*]
  一覧で確かめる --> native_replaced: 一覧が読めて対象（pinned native id、受領なしは名前）が無い
  一覧で確かめる --> identity_unknown: 対象がある／一覧が読めない
  既存の判定 --> [*]
  native_replaced --> [*]
  identity_unknown --> [*]
```

どの断りも終端で、再送はしない。保存する状態は無く、再起動後は次の呼び出しが読み直す。

## 打鍵前のpane ttyの回復（POSIX）

`ensureAgentOwnsPaneInput` はagentへ打鍵する前に、agentがpane ttyの前面でrawで読める状態にする。起動中のCLIはまだ自分のmodeを設定しておらずttyはcookedなので、この回復は起動でも走る。`stty raw` は出力処理（`opost`）も切り、CLIはそれを戻さない（Nodeのraw modeは `opost` を設定しない）ので、改行が行頭へ戻らず再描画が古い行を残す。そのため入力側だけを変え、`opost` は残す（`stty raw -echo opost`、指定は順に効くので `raw` の後）。

### 打鍵前の回復の機能

```mermaid
flowchart LR
  S[送信・起動の最初のprompt] --> E[ensureAgentOwnsPaneInput]
  E -->|agentが背面・停止| F[fgで前面へ戻す]
  E -->|ttyがcooked| R["stty raw -echo opost"]
  E -->|toolの子shellが前面| N[何もしない]
  F --> R
```

### 打鍵前の回復のデータの流れ

```mermaid
flowchart LR
  T[tmux server] -->|pane_tty| E[ensureAgentOwnsPaneInput]
  P[ps -t tty] -->|前面process| E
  Q[stty -a] -->|icanon・echo| E
  E -->|"raw -echo opost"| K[pane tty]
  E -->|回復の記録| S[送信の受け取り pane_input_recovery]
```

### 打鍵前の回復の状態遷移（tty）

```mermaid
stateDiagram-v2
  [*] --> cooked: CLIが起動中
  cooked --> raw出力処理あり: stty raw -echo opost
  cooked --> raw出力処理あり: CLI自身のraw mode
  raw出力処理あり --> cooked: 子processがcookedへ戻す
  raw出力処理あり --> [*]
```

## 環境・GUI・起動とcleanup

tmux clientのUTF-8 localeが未指定/C/POSIXの時だけLC_CTYPEを補い、明示charset設定は維持する。AITERMの自席名札/TMUX値は新sessionへ継がせず、そのcallerの環境をsessionへ写す。既serverのglobal環境自体を入れ替えない。一時的なupdate-environmentをnew-session command queue内で戻し、途中失敗時も解除する。

環境に未被覆のglobal名が残った場合、作成sessionを破棄する。legacy経路だけは未被覆名を足して最大2回の再作成を許し、guarded/pinned新規作成は再作成しない。この既存の作用後再作成と、入力/dispatchの再送禁止を混同しない。

MacでAqua外かつGUI domainが利用できる場合、新server起動・認証preflightを一時LaunchAgentで実行する。jobはinput/output/status fileを持ち、bootstrap不能なら直接実行へ戻る。bootstrap後timeoutはETIMEDOUTの結果となり、bootoutと一時directory削除を行う。AbandonProcessGroupでserverのdaemonをjob cleanupから分離する。keychainの資格をAitermが読んで出力する設計ではない。これもsource精読のみ。

## Windows本文送信と通常shell

psmux direct workerは対象session base・任意native receipt・port/keyを検証し、同認証peerを固定してUTF-8 payloadを256byteずつ送る。AUTHのOKだけを入力command成功へ流用しない。native条件拒否や部分応答は失敗となり、自動再送しない。末尾の専用command応答と既定drain待ちはtransport側の受付確認で、vendorが本文を処理し始めた証拠ではない。別serverへのchunk毎のregistry再探索はしない。

shell方言はOSだけでなく現foreground/promptから判定する。PowerShellはUTF-8 scriptblockのASCII包み、既知POSIX shellの複数行はprintf復元+evalで同scopeへ渡す。raw/literalは既存条件でこの変換を避ける。完了sentinelは実shellで作り、echoに完成済みrcを含めない。通常shellのsentinelとagent turn終端は別契約。Windows log sinkの遅延は有界settleで読むが、これも本文完了の証明ではない。

## process観測・停止と欠測

Which reads run outside the main thread, on every OS, and why: [main-thread-waits.md](main-thread-waits.md).

POSIXはLC_ALL=Cのpsで出生/CPU/commandを解釈し、Macのsession IDはkernel pointerの値を使わず、statのleaderと親系統から復元する。Windows全表はCIM、process-runtimeの限定PID出生は.NETを使い、権限不足だけCIMで補う。`process-start.ts`の限定PID出生は同梱の`aiterm-process-start.exe`（Win32 `GetProcessTimes`）を使う。開始時刻が読めない存在行はnullで保持する。全表・identity・elapsedの拒否には安全なOS code/status/signal/bytesだけを追加し、argv/stderr本文を公開例外へ載せない。

空identity結果だけで不在を証明せず、private actor回復はnative kill(0)のESRCHも必要とする。親が子より新しいPID再利用は親系統から除く。background集計の既定60秒、probe/console/caffeinate等の分類条件は維持する。POSIX signalは既存group/PID、Windowsはprocess handleと出生を確認したCloseMainWindow/Killを使う。担当外ホストへのsignalを今回実行したわけではない。

### A macOS `ps` that does not answer

A macOS `/bin/ps` can sit in uninterruptible sleep, where `SIGKILL` does not end it and no `close` arrives. `spawnCollect` therefore settles on its own deadline:

| state | event | next | result |
|---|---|---|---|
| running | child closes | answered | its stdout and status |
| running | child error | answered | `error` |
| running | deadline or output cap | deadline | on deadline: `ETIMEDOUT` once, `SIGKILL`, our stream ends destroyed, `unref`, `error` listener kept |
| deadline | late data, `close`, `error` | late exit | ignored |

A missed deadline means unknown, never exited: a resume attempt is abandoned only on `missing_pid` or a proven different birth (`settleInterruptedResume`). No cap on leftover `ps` processes blocks a creation or resume probe.

### One time limit for a whole send (BugHub 8c23f7cd)

Cause (macOS, 2026-12-30): a send read the full process table twice. One `/bin/ps` may take its 60 s deadline, and `freshShared` makes a caller that arrives during a run wait for the next one, so one read can take 120 s and one send 240 s. BellTeam stops waiting for `pty_send` at 180 s, and the text was written 31-34 s after that. A table that misses its deadline is "unknown" and the send goes on anyway, so the long wait protected nothing.

Decision: a limit over the whole send, plus a short wait for the table inside it. Dropping the table for machine seats was rejected: it is what proves "the harness has exited" before the text is written, and the resume, the queue and the ready wait would still have no common limit.

| Limit | Value | Starts | When it ends |
|---|---|---|---|
| one `ps` run (unchanged) | 60 s | the run | the table is unknown; the shared slot is free |
| waiting for the table without an answer, inside one send | 10 s | the send, and again after every read that returned rows | the first read that misses it makes the table unknown for the rest of this send, without further waiting. The shared run is not killed |
| a table read outside a send whose caller accepts unknown (`prepareAgentInput`) | 10 s | that read | unknown |
| `pty_observe`, and `own_work` in `pty_list` | 30 s | that read | the results they already have for an unreadable table: `pty_observe` fails with the process-list error (`ETIMEDOUT`), `own_work.processes` is null |
| `SEND_LIMIT_MS`, the whole send up to its first text | 120 s | `pty_send` arrives at the Aiterm the caller talks to | the send is refused, see below |
| the caller's own limit | BellTeam: 180 s for `pty_send`, 60 s for `pty_observe` | the caller's request | the caller cancels the request |

Reads that succeed do not use up the 10 s: the ready wait reads the table once per sample, and a healthy Mac must keep the dead-harness check before the paste.

Machine seats other than `opencode-machine` do not use the lock or the table reads below (`sendAgentMessage`, `direct`; Owner decision 2027-01-01, a duplicate is accepted):

| Seat | Event | Effect |
|---|---|---|
| awake, no launch / wake / stop / settings change in the queue | send | one line is appended to the input file; no external program runs |
| the same, another send starts the turn first | send | nothing written yet: injected into that turn |
| the host has exited, refuses before any text is written, or does not take the line within 5 s | send | the ordered path below: check, wake if gone, send again |
| asleep, or one of those operations is in the queue | send | the ordered path below |

#### Leftover marker on a direct send (claude-machine)

An interrupted turn gets no Stop, so its operation marker stays while the host says idle. A direct send releases nothing itself. When it finds a marker with an idle host it writes nothing and takes the ordered path, which looks at the seat and then releases the marker. With any other host state it injects into that turn.

##### Leftover marker function

```mermaid
flowchart LR
  S[sendAgentMessage direct] --> D[dispatch, before writing] --> C{marker}
  C -->|none| N[reserve marker, append input]
  C -->|host not idle| I[inject into that turn]
  C -->|host idle| O[ordered path: look at the seat] --> R[releaseStaleClaudeMachineTurn] --> N
```

##### Leftover marker data flow

```mermaid
flowchart LR
  H[host state file] --> R[release] --> E[event file: input_released]
  M[operation marker] --> R
  E --> W[waiter of the old input: input_changed]
```

##### Leftover marker state

```mermaid
stateDiagram-v2
  [*] --> Reserved: send
  Reserved --> [*]: Stop
  Reserved --> Leftover: turn interrupted, host idle
  Leftover --> [*]: next send releases it
```

Table reads inside a send. A read that needs a real table keeps the 60 s run deadline (up to 120 s behind another run), outside the 10 s; the caller is still answered at `SEND_LIMIT_MS`.

| Read | Wait | Unknown table |
|---|---|---|
| harness check: start of the send, each ready sample, before the first text, before Enter, Grok/Cursor queue steps | 10 s rule | goes on; only a proven exit refuses |
| Codex turn behind an idle screen (`codexTurnRunningBehindIdleScreen`) | 10 s rule | "not running", so the text is dispatched as a new turn. Existing fallback, now reached sooner |
| Grok and Codex limit dialogs (`dispatchAgentTurnInLock`, `recoverCodexRateLimitModelSwitch`) | 10 s rule | refused with `AGENT_SEND_BUSY` / `not_started`, no longer a plain process-list error. Protects: a menu key typed into another program |
| settling a stop left in `stopping` (`withAgentSendLock`) | 60 s run deadline | `AGENT_SEND_BUSY` / `not_started`, unchanged |
| resume: cold and leftover reads, proof that a failed Codex native is absent | 60 s run deadline | the resume refuses, unchanged |

On macOS an unknown table is always passed as `{error}`, never as `undefined`: `undefined` makes `tableRows` run a synchronous `ps` with no deadline.

"First text" is the first write of the message: the machine append, the paste into the composer, or, in an Aiterm that relays to another machine, issuing the terminal's `tools/call`. Keys that prepare the seat (closing a dialog, `fg`) and a resume are not text.

A gate is one synchronous check: monotonic now >= deadline, or `signal.aborted`. It never relies on a flag set by a timer, because after a slow synchronous tmux call the code reaches the gate before the overdue timer runs. The timer only answers the caller early.

| state | event | next | effect |
|---|---|---|---|
| open | first text is about to be written, inside the native admission, after the last seat check, and the gate passes | written | gate and write are one synchronous step, so no timer or cancel can come between |
| open (relay) | the seat order and the connection are done, and the gate passes | written | gate, remaining time and `callTool` are one synchronous step |
| open | `SEND_LIMIT_MS` ends | expired | the caller is answered at once: `AGENT_SEND_BUSY`, `aiterm/send_effect` = `not_started`, with the fixed words of [external-contracts.md](external-contracts.md) |
| open | `agent_stop` (`interruptSessionNow` / `stopTerminalSeat`) bumps `sessionStopEpochs[session]` | stopped | synchronously blocks any later `gate.check()` / `gate.write()` for this gate; rejects the caller on `setImmediate` (so the `agent_stop` response precedes it, for both roots and cascaded children) with `AGENT_SEND_STOPPED`, `aiterm/send_effect` = `not_started`, and the fixed words `"文字列は送信していません。"` |
| open | the caller cancels or its connection closes (`extra.signal`) | expired | nothing to answer |
| open | any existing refusal | closed | unchanged |
| written | `SEND_LIMIT_MS` ends, `agent_stop` arrives, or the caller cancels | written | ignored by `SendGate`: the submit is finished, never cut in half. Already-written turns are interrupted by `interruptSessionNow`. The result or `possible` is returned as today |
| written (relay) | `SEND_LIMIT_MS` ends | written | ignored: only the terminal's answer counts, and no answer is `possible`, never `not_started` |
| written (relay) | the caller cancels | written | forwarded to the terminal, whose own gate decides |
| written | the send returns or fails | closed | unchanged |
| expired / stopped | the work reaches a gate | closed | it stops there. Gates: its turn in the seat queue, after the resume, each ready sample, before `before_send`, before the steer record, and the last check before the first text. `direct()` does not fall through to `ordered()` once the gate is `expired` or `stopped` |
| expired / stopped | a resume is running | expired / stopped | the resume is finished, not abandoned (an abandoned one would leave the seat in `resuming`); the next gate then stops the send |
| expired / stopped | the caller was answered and the work goes on | expired / stopped | the work, not the answered request, is what shutdown counts: retire waits until it has ended, and stdin end waits for it inside the existing 15 s grace ([runtime-adoption.md](runtime-adoption.md)) |
| expired / stopped | the process ends | closed | nothing is stored (stop epochs and `openSendGates` live in memory only and unregister on `write` / `giveUp` / `finally`), so nothing is replayed after a restart |

The state belongs to one call and lives in memory only. The seat lock is held until the work has stopped at its gate, so a retry waits its turn and cannot overtake it. A send that stops at a gate after `before_send` ran ends in this order: the work stops, `core` calls the `unsent(error)` hook, `index` marks the registration failed there (`delivery.failed`, synchronous, releases the claim), then `core` releases the seat lock. Otherwise the resend would meet the claim and be refused with `PARENT_RESULT_PENDING`. `before_send` gets no deadline of its own: for a local seat it reads and writes local files only (`beforeChange` observes with timeout 0). The optional `execution.bind` port, which the shipped server does not wire, must bring its own deadline.

The refusal does not block a slow Mac: with the table bounded at 10 s, a send reaches the limit only when the queue, a resume or the connection used the time. `AGENT_SEND_BUSY` / `not_started` is a refusal BellTeam already reads as "not sent, may be sent again". The message keeps the two fixed parts of the contract and says that the time limit ended; it does not claim that another send is being processed.

Relay to another machine: the first Aiterm starts the clock. When it issues the terminal's `tools/call` (`remote.ts`: `callWarm` after `session.ready`, and the one-call path after `client.connect`; not `sendRemote`, which runs before the connection), it adds the remaining milliseconds as `_meta["aiterm/send_limit_ms"]`. With nothing left it refuses as above and issues nothing. The terminal uses the smaller of that value and its own `SEND_LIMIT_MS`; a missing or invalid value means its own limit. A duration is sent, not a time of day, so clock differences do not matter. A terminal on an older version ignores the key and keeps its old behaviour until it is updated. The relay already forwards the caller's cancel; the terminal's `pty_send` now acts on it.

| Port | Owner | In / out |
|---|---|---|
| `readProcessTableAhead(waitMs?)` | `process-runtime` | rows, or `{error: ProcessProbeError ETIMEDOUT}` after `waitMs`; the shared run goes on for its other callers |
| `sendAgentMessage(name, text, {limit_ms, signal, unsent, behind, ...})` | `core` | owns the state above; `pty_send` in `index` passes all four |
| `cancelSessionSendGates(session)` | `core` -> `interruptSessionNow` / `agent-stop.ts` `stopTerminalSeat` | increments per-session in-memory stop epoch and triggers `setImmediate` `AGENT_SEND_STOPPED` (`not_started`) rejection on every open (unwritten) `SendGate` for `session` |
| `behind(work)` | `core` and the relay in `index` -> `index` | the send's own promise, given before the early answer can happen; `index` hands it to the retire drain and, through `createAitermServer({behind})`, to the stdin-end wait |
| `callRemoteTool(..., beforeIssue)` | `remote` | called synchronously right before `callTool`; returns the `_meta` to add, or throws the refusal and nothing is issued |
| `_meta["aiterm/send_limit_ms"]` | `index` (relay writes, terminal reads) | positive integer |

Protects: a second delivery (the caller resends a text that is written later). Self-exit: every state ends in `closed`, by the write, a refusal or a gate; the queue, table, resume and ready waits before a gate have their own deadlines, and `before_send` is described above.

Limits: after the first text, a Cursor or Grok seat can still wait for its screen past the caller's 180 s; the caller then has an unknown result for a text that was written in time. A cancel that is still on its way when the text is written changes nothing, as before. BellTeam sends once more after `AGENT_SEND_BUSY`; if that is refused too and the seat is idle, it closes the seat and wakes it again (`aiterm-transport.mjs`), as it does today for every such refusal.

Tests: a `ps` that never answers: the send succeeds with one 10 s wait in total; the limit during the queue, the resume, the ready wait and `before_send`: `not_started` and an unchanged input file; a cancel in each of them; the limit after the first text: ignored; the next send after an expired one is delivered once; the relay passes the remaining time, refuses at zero, and never answers `not_started` once the terminal has the call, even past its own limit; the event loop blocked past the limit right before the last gate: nothing is written; many fast table reads, then a harness that exits before the paste: refused; a send that expires during `before_send`: the resend is not refused with `PARENT_RESULT_PENDING`; an unknown table at a limit dialog: `AGENT_SEND_BUSY`; `pty_observe` answers within 30 s.

The shared `process-start.ts` birth reader gives the bundled Windows helper (`native/process-start`, no PowerShell) a default 10000 ms per read, retaining explicit caller deadlines; the batched macOS/BSD `/bin/ps` read has the same 10000 ms default, and Linux reads `/proc` without a deadline; the once-per-send birth comparison on macOS bounds its `ps` to 1000 ms (`readProcessStartsAsync`); the synchronous reader remains for paths outside send, read, observe, list, launch and resume. It still returns null for unreadable identities. Managed creation and verification follow the [launch identity contract](launch-identity-input.md): a missing identity is distinct from a known replacement, and neither authorizes an operation on an unproven target.

## Leaving after the client is gone

The MCP process leaves once its client is gone: 2 s after stdout closes or fails, or after stdin ends and the answers are written (15 s at most). It does not leave while a terminal is being created for a launch or a resume (`withNativeSessionCreation`): first the CLI is typed or the creation is rolled back (a resume also finishes), so no empty shell stays. An abandoned `agent_wait` does not hold the process. There is no signal handler and no sweeper: a killed process leaves what it had.

### Leaving function

```mermaid
flowchart LR
  L[stdin ends / stdout closes or fails] --> C[closeNow: close the server, 2 s] --> Q{creation unsettled}
  Q -->|yes| W[wait for it] --> Q
  Q -->|no| X[exit]
```

### Leaving data flow

```mermaid
flowchart LR
  N[withNativeSessionCreation] -->|promise of a creation still running| S[unsettled set] --> E[closeNow exit check]
```

### Leaving state

```mermaid
stateDiagram-v2
  [*] --> Serving
  Serving --> Leaving: client gone
  Leaving --> Holding: grace over, creation unsettled
  Holding --> Leaving: creations settled
  Leaving --> [*]: grace over, none unsettled
```

## 表示縮約

`src/rtk.ts`の読取縮約はcontrol除去とshell frame除去後の観測済みtextを受ける。pytest・grep/rg・git status/log・既定filterを分類し、未知出力はnullでcaller側へ戻す。失敗/収集errorを成功へ畳まず、上限で省いた行やcommit件数を表示する。入力やstateを保存し直さず、推定token数が増える縮約は採用しない。raw出力・parent返送本文の保持とは別の表示面である。

Windows73fail原因は未確定。OS設定/権限/実席・追加full・timeout緩和は0。

coreの`send({rtk:true})`は別の任意入力変換である。単一行だけ外部`rtk rewrite`へ渡し、5秒/1MiBの既存上限、成功0または3かつ非空の時だけ書換え、起動不能/timeout等は元の命令をそのまま使う。読取縮約とこの送信前変換を一つの「読取専用RTK」として扱わない。[通常PTY入出力](ordinary-pty.md)参照。

## PTY診断だけの有限実行

通常nativeの期限/返却は維持する。readOnlyTmuxListだけがbinary version解決と同socket一覧1回へ共通5000ms deadline・SIGKILL・1MiB上限を渡し、内部固定失敗型へ写す。依存失敗をtelemetryへ書いて通す副作用は無い。coreが同scopeの厳密不在/安全な理由を射影し、公開format v1/v2は[観測図](observation-results.md)が所有する。vendor照会とruntime-store workerは各既存期限、OS syscall/schedulingのhard realtime保証はしない。


## Managed-agent first-input ownership

Owner decision: managed-agent callers serialize operations for the same seat. Independent local MCP clients and SSH remote clients can address the same named agent (see remote.dot); no source contract proves those independent clients share a queue. Cross-process exclusion is therefore now explicitly the caller's responsibility. This is a changed input concurrency guarantee, not a native readiness inference. No new consumer queue is introduced by Aiterm.

| Function | Current responsibility |
| --- | --- |
| `withAgentSendLock` | Process-local ordering/owner context and captured launch recheck only; no filesystem agent-send lock or SOCKDIR readiness condition. Existing native/resume proofs remain. |
| `withAgentNativeOperation` | Same operation ownership and native selection; no agent-send file acquisition for managed mutations. |
| `send` | Managed agent payload does not acquire the legacy session-send file lock. Ordinary PTY/shell and standalone auth/approval retain their existing file exclusion; interleaved shell commands/credential responses have effects beyond a duplicate AI command. |
| Fresh agent launch | Native creation receipt/birth validation and dormant-state recheck stay; initial agent-send file acquisition is removed. |
| TUI admission | Existing live harness/generation and stable readiness or active-turn steer remain before payload. Native-absence and readiness failure text get distinct AGENT_INPUT_TARGET_UNAVAILABLE / AGENT_INPUT_NOT_READY prefixes; a send-lock caller that finds a known-absent native with no lifecycle first cold-resumes it or answers AGENT_SESSION_REQUIRED ([restart-resume-only](restart-resume-only.md)); generic errors remain inconclusive about old payloads. |

Data flow: local MCP or SSH-forwarded managed input -> existing process-local order/owner -> captured launch/native/resume validation -> live harness -> stable TUI readiness or same-turn steer -> before_send/paste/submit. No .agent-send.lock/.send.lock input prerequisite, storage initialization, mkdir workaround, alternate namespace, extra delay/poller/replay, or new public field. Runtime SOCK and Windows namespace selection remain unchanged; optional legacy lastcmd logging is best effort and is not an input gate. Native transport failure is still a real failure.

Historical file-lock cleanup and logical-close admission remain outside the managed input path; no user/Host state files are deleted by this source change. Existing close/metadata/recipe/native identity and private execution effect guards are unchanged.

Focused synthetic regression: selected ready Codex with missing legacy directory dispatches its first input without mkdir or either input file lock; actual TUI-unready and absent-native branches send no payload. Standalone ordinary PTY retains file exclusion. Source fixture is not evidence of the old production failure branch or real vendor acceptance.


## Creation setup rollback (0.70.2)

Function/data-flow contract: managed creation → `withNativeSessionSetupRollback` around core native setup → `new-session -n aiterm-create-<random>` → actual receipt saved → tuple-and-marker-conditioned session option transfer / normal window restoration → ordinary birth verification / setup. A setup throw issues only a tuple-and-marker-conditioned `kill-session`, through the existing logical execution gate. The token is native option metadata, never a caller/harness env value. Rollback does not use missing OS birth data, does not adopt a same-name target and does not delete its name-based files. Ordinary PTY/private creation stays unchanged; managed resume shares only the synchronous setup boundary, keeping old state and later readiness behavior. See [lifecycle ownership](lifecycle-state-ownership.md) for failure exits and retained sessions.

Rollback proof and refusal reasons (0.70.5): after the conditional close, `withNativeSessionSetupRollback` reads one complete `list-sessions` (`#{session_id}`, `#{session_name}`). Listed without the name, or the no-server diagnostics the ordinary session list already reads as empty (after the short `server exited unexpectedly` settle), is the only proof of absence and sets `nativeSessionAbsent` on the error; the created native still listed or an unavailable listing adds `creation_rollback_unconfirmed`. A non-zero `has-session` is no longer read as absence. `nativeTargetUnavailable(reason)` appends `native_reason=<site>` to every native identity refusal; a failed creation command adds the command name, exit code and first stderr line, an unreadable receipt adds the stdout size and first stderr line. The text no longer says "resumed": the same refusals occur on fresh creation.

Multi-line launch line on a POSIX pane shell (`tmux-runtime.atomicShellMultiline`, bash/sh/zsh/dash): one physical line `eval "$(command printf '%b' '<payload>')"`. The payload carries `\` `LF` `CR` `TAB` as `%b` escapes and every `'` `"` `` ` `` `$` `!` `{` `}` as `%b` octal `\0nnn`, so the word holds no quote or expanding byte. macOS bash 3.2 brace-expanded the whole word when it held a `"` (a Codex `-c mcp_servers.NAME={...}` value, and the old `'"'"'` quote itself), and an interactive shell history-expands `!` (0.70.11).

## Receiving-side refusal classification (0.70.59)

tmux 3.7+ gives every format expansion a 100 ms wall-clock budget; past it the remaining sub-expansions return empty. `if-shell -t` also accepts a missing pane and expands the condition empty. Both send the conditional command to its refusal branch with rc=0, so the refusal marker alone does not mean "a different native". A stalled server (macOS launchd runs a job without `ProcessType` at background priority, and the seats inherit it) turned a matching identity into `native_condition_refused` (macbook 2026-11-14 19:47, fresh launch failed).

Function/data flow: `runTmux` conditional command → marker → `has-session` on the pinned native session (non-zero: gone; `display-message -t` answers a missing pane with blank fields and rc=0 like `if-shell`) → one `display-message` read of the pinned pane outside the frame (`NATIVE_PANE_FORMAT`, plus the creation marker during setup) → `classifyNativeRefusal`:

| Read | Reason | Next |
| --- | --- | --- |
| non-zero | `native_pane_gone(rc stderr)` | throw |
| a field differs | `native_identity_changed(<field>)` | throw |
| `pane_dead=1` without the exited-pane admission | `native_pane_exited` | throw |
| creation marker `0` | `native_creation_marker_changed` | throw |
| all match, or the read itself blank/partial | unevaluated | re-issue the same conditional command, at most 4 tries 50 ms apart; then `native_condition_unevaluated` (not an identity refusal) |

The refusal branch ran, so the effect did not: re-issuing is not a second effect. `allowRefusal` callers (setup rollback close) keep their result after the same bounded re-issue. Blank or partial rows in `list-sessions` reads (`nativeSessionRows`, `parseExecutionNativeSessions`, `listNativeSessionRows`) are an unavailable listing, never absence; `verifyCreatedNative` reads a blank pane row as "identity unreadable", not "replaced", unless a second listing no longer has the pinned native id. The Mac GUI LaunchAgent sets `ProcessType=Interactive` so a newly started server and its seats run at normal priority; a server already running keeps its priority until it restarts.

### Session creation on a stalled server (POSIX)

tmux 3.7+ expands option names and `new-session -s` as formats too, so the same budget can lose them. Every warm POSIX creation prints a `-P` receipt. All re-issues and re-reads are at most 4 tries 50 ms apart.

| State | Event | Next |
| --- | --- | --- |
| creating | `ambiguous option:`, no output, name proven absent | restore `update-environment`, issue the chain again; spent: fail |
| creating | `ambiguous option:` with output (the session exists) | issue only `set-option -gu update-environment` again, continue with the receipt |
| created, pinned | blank receipt | bind the one listed session holding this call's witness window; none readable: `receipt_unparsed` |
| created | receipt proves an empty name (id, `""`, a later non-empty field) | server-conditioned `kill-session` by id, create again; spent: fail |
| any | `ambiguous option:` from a single non-append `set-option`/`set-window-option` | issue it again |
| reading | `list-sessions` rc=0 with a blank or partial row | read again; still blank: unknown, never absent |
| reading | `list-sessions` non-zero | no re-read |

`@aiterm_env_keys` is written after the chain; if it still fails, an unpinned creation closes its session. A guarded (execution contract) creation has one issue slot: its creation chain is never re-issued.

### Windows `psmux` listings: unread is never absent (0.70.197)

Cause (CI job 162657362732): `psmux` `list-sessions` does not report a live server it could not read (marlocarlo/psmux#809). A 500 ms read timeout prints a blank row; a 200 ms connect timeout prints no row. 3.3.8 always exits 0. 3.4.0 exits 1 with `psmux: no server running on ...` when no server answered, live ones included. `listNativeSessionRows` dropped blank rows, so a live seat read as `session_missing`. It also asked for `#{pane_current_command}`, a system-wide process scan on the server's one main loop, only to learn whether a name exists.

`psmux` runs one server per session and registers it as `<data dir>/<WIN_NS>__<name>.port` and `.key` (`.key` is written first). The listing deletes the entries of a server whose recorded process is gone or whose port refuses; a closing server deletes both itself. The standby server `<WIN_NS>____warm__` is hidden. On 3.3.8 `has-session` deletes only the `.port` of a live server after a connect timeout; the server writes it back on its 5 s tick, later when stalled. So after a listing, a `.port` or `.key` that is still there without a row is a server that was not read. No PID or birth check is needed.

| Listing: exit 0, or exit 1 with `no server running` | `.port` or `.key` after it | Name is |
| --- | --- | --- |
| row for the name | any | present |
| no row, or only blank rows | neither | absent |
| no row, or only blank rows | either | unread |

Any other exit, or a data dir that cannot be read, is unknown for every name. A missing data dir has no servers. Blank rows need no handling of their own: their names are the unread ones.

| Port | Owner | In / out |
| --- | --- | --- |
| `psmuxDataDir()` | one exported function, used by `psmux-send-worker` and `tmux-runtime` (no import of `tmux-runtime` state into the worker) | `PSMUX_DATA_DIR` (absolute), else `%USERPROFILE%\.psmux` |
| `unreadPsmuxSessions(listed)` | `tmux-runtime` | names listed -> registered names of `WIN_NS` without a row, `__warm__` left out; `[]` off Windows |
| `observeExecutionNativeSessions(name?)` | `core` | `{state:"known", sessions, unread}` or `{state:"unknown"}`. With `name`: `unknown` when that name is unread, so a caller that asks for one seat keeps its existing unknown branch. Every caller that looks for one seat passes the name, `resume-state-cli` included. Without it: the caller must handle `unread` |
| `nativeSessionRows(name)` | `tmux-runtime` | the same for creation and rollback: `null` when that name is unread |
| `listNativeSessionRows` | `core` | five checked columns, plus the unread names |
| `nativeSessionExists(name)` | `core` | uses `observeExecutionNativeSessions(name)`: true, false, or throws `PaneReadFailure` on unknown |
| `sessionExists(name)` | `core` | tmux: `has-session`, unchanged. Windows: false only when absent is proven, else true. A stuck plain seat can still be closed, its name is not reused, and a wait does not end as `dead`. An agent seat with a native identity record is refused (`identity_unknown`) until its server is read or its entries go: its close target cannot be verified |
| `observeSessionNative` | `core` | skips `nativeSessionExists` inside a verified `withNativeSessionTarget` frame; its next targeted `display-message` verifies again |

Re-read (at most 4 tries, 50 ms apart) only while the name asked for is unread; a read without a name is not repeated for unread names. One stuck server therefore costs the other seats one listing. tmux is one server that prints all rows, so there a blank row stays unknown for every name, re-read as before, and `listNativeSessionRows` throws `PaneReadFailure`.

Aiterm no longer runs `has-session` on Windows: `sessionExists` as above; the desktop-access wait in `tmux-runtime` waits for the row; the refusal read before `classifyNativeRefusal` takes unread as unevaluated; `aiterm-session-alive` answers 2 (cannot tell) for unread.

| Caller | Unread seat |
| --- | --- |
| `assertAgentSendHarness` | `AgentResumeError` `identity_unknown`, not `session_missing`; input to the other seats goes through |
| `vanishedAgentNative` | not vanished, so no second resume |
| `deliveryChildGone` | `null` |
| `readSeatTurns` | `turn: null`, not idle |
| `observeSession`, `authSessionExists`, `observeSessionGeneration` | throws `PaneReadFailure`; never `exists: false` |
| `pty_list` | the name goes to `unreadable_sessions` and gets no `vanished` row; the other rows are returned |
| `maintainSavedAgentSessions` | uses the new read; unread names are in the live set given to `savedSessionRetirees` and its recheck. A proven empty server (POSIX too) sweeps like any other known listing; the grace periods are unchanged |
| `retireStaleHere` (`runtime-retire`) | with any unread seat, skips the `ended_servers` sweep: the seat's processes cannot be told from leftovers |
| `legacyRootBusy` (`state-migration`) | busy, no migration |
| `killAll` | unread names are in the target set, so the wait-lock check sees them |
| `agentSessionChildren` (`agent_stop`) | an unread child stays a child of its recorded parent: the stop tries it and reports `failed` when it still cannot be read, never a parent-only `sent` |

Unchanged on purpose, no effect follows from a missing name: `autoName` (`sessionExists` checks the result), `maintainAgentIdleClocks` (skips one sweep), `authTerminal`, the diagnostic session count, `witnessReceipt`.

Protects: overwriting existing state (a second resume of a conversation whose server is alive) and data loss (retention, retirement, migration or process cleanup under a live seat; a dropped parent delivery). Self-exit: nothing is stored. The unknown ends when a listing reads the server or its entries go: a closing server deletes them, a dead one's `.port` is deleted by the next listing, a lone `.key` by `psmux`'s orphan sweep (60 s grace, one sweep per 300 s). A server that is alive but stuck stays unknown for its own seat only.

Limit: from a desktop session, 3.3.8 deletes the whole entry of a live server it may not open (ADR 0109); that server reads as absent until it writes the entry back. The access grant of ADR 0109 covers it.

Tests: 3.3.8 exit 0 and 3.4.0 exit 1, each with `.port` left and with nothing left; `.key` without `.port`; `__warm__` ignored; a blank row; one unread seat while another takes input; closing an unread seat; `pty_list`, retention, `retireStaleHere` and migration with an unread seat; a tmux blank row still unknown. `test/seat-env.mjs` gives each Windows test process its own `PSMUX_DATA_DIR` when none is set, so parallel files stop scanning each other's servers; one test keeps the default path covered.

## Windows process reads

The process table, the identity reads and the state reads run the bundled `native/process-start/win32-<arch>/aiterm-process-start.exe`, never PowerShell: while a security product holds PowerShell (fox, 2027-01-02: about 4 s per start) a seat read still answers. Signals and the shell of a seat still use PowerShell. The same helper applies and checks the private DACL of the runtime error store ([runtime errors](runtime-errors.md)).

The rows are the ones the PowerShell reads gave: a process without a readable command line or birth is not in the table; an identity whose birth is unknown is `null` and a missing pid is absent; `started_identity` is the same millisecond UTC text, so older records still match.

### Windows process reads: functions

```mermaid
flowchart LR
  table["readRuntimeProcesses / shared reads"] --> run["windowsTableRun"]
  ids["readProcessIdentities / readProcessStates"] --> idrun["windowsIdentityRun"]
  run -->|--table| helper["aiterm-process-start.exe"]
  idrun -->|--identities pid...| helper
  birth["readProcessStarts"] -->|pid...| helper
```

### Windows process reads: data flow

```mermaid
flowchart LR
  kernel["NtQuerySystemInformation: pid, parent, birth, CPU of every process"] --> helper["helper"]
  each["per process: image path, NtQueryInformationProcess command line"] --> helper
  helper -->|ASCII JSON on stdout| parse["parseRuntimeTable / parseWindowsIdentities"]
```

### Windows process reads: states

```mermaid
stateDiagram-v2
  [*] --> Reading: run helper (15 s)
  Reading --> Read: exit 0 and valid JSON
  Reading --> Unknown: spawn error, timeout, non-zero exit or broken JSON (never "exited")
  Read --> [*]
  Unknown --> [*]
```

### Windows pane foreground: psmux does not name it (0.70.221)

Cause (CI run 53224316805): psmux 3.3.8 answers `#{pane_current_command}` by walking a machine-wide process snapshot by parent PID with no birth check. A new `bash.exe` that got a recycled PID is read as the older survivor that still names that PID as its parent, for as long as that survivor lives. Aiterm now asks psmux only for `#{pane_pid}` (no process scan in the server) and walks one `aiterm-process-start.exe --foreground` read: every live process (threads > 0, birth known) from the system list alone, with no `OpenProcess`, so elevated and other users' processes are in it. `windowsForegroundName` takes, below `pane_pid`, the child with the latest birth (ties: higher pid) that was born no earlier than its parent and is not console plumbing (`conhost`, `openconsole`, `csrss`, `dwm`, `services`, `svchost`, `wininit`, `winlogon`, `runtimebroker`), down to the leaf (depth 64). An empty or non-positive `pane_pid`, a failed or late helper read, or a `pane_pid` not in the list gives `""`, never a guessed shell.

#### Windows pane foreground: functions

```mermaid
flowchart LR
  L["listNativeSessionRows / paneCurrentCommand / paneShellForSubmission"] -->|"#{pane_pid}"| P[psmux]
  L --> T["windowsPaneForegrounds: one --foreground read"] --> W[windowsForegroundName] --> F["foreground name"]
```

#### Windows pane foreground: data flow

```mermaid
flowchart LR
  pid["pane_pid"] --> W[windowsForegroundName]
  rows["--foreground rows: pid, parent_pid, create (FILETIME), name"] --> W
  W --> name["lowercase name without .exe; empty when pane_pid is not in the table"]
```

#### Windows pane foreground: state

```mermaid
stateDiagram-v2
  [*] --> Level: pane_pid found
  Level --> Level: a genuine non-plumbing child exists (depth below 64)
  Level --> [*]: no such child: this process's name
  [*] --> [*]: pane_pid absent: empty
```
