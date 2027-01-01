> 候補の機能説明。基準初読の記述に、A1–S1の所有者変更を反映した。全fixture/実OSの網羅確認を意味しない。

# 起動世代・休止・入力・終了の状態所有

基準Aiterm `ce575ce8` の現在コードを読む工程。設計変更案ではない。既知のWindows73件は原因未確定のまま、以下のどの境界で止まったかを辿る。

## 状態を持つ場所

| 状態・データ | 現在の所有者と読書き | 受渡しと保持条件 |
| --- | --- | --- |
| `<session>.<launch>.agent.json` | harness metadata constructorと`agent-shared.ts`、`agent-metadata-reader.loadAgentMetadata` | session/kind/vendor会話/設定/lineage。現在の同名nativeだけから元launchを補わない |
| `<session>.active-launch.json` | `agent-shared.ts publishAgentGeneration` / `selectAgentMetadataFile` | 完成したnext metadataの後だけpointerを公開。旧/新のharness・vendor・lineage・resumed_fromを検証。複数世代でpointer欠測/破損時はfallbackしない |
| `.resume-native.json` | `agent-lifecycle.ts` / `prepareAgentLaunch`のcreated callback / `resumeAgentInLock` | native ID/session/server PID/pane ID/PIDと出生本人性。`verifyCreatedNative`は現在の全項目を照合し、dead-pane closeだけpane終了を許容 |
| `.resume-template.json` / `.resume.json` | `captureAgentResumeTemplate` / `finishAgentResumeConfiguration` / `refreshAgentResumeRecipe` | model/effort/fast/cwd/executable/config rootと明示env。秘密名のenvをrecipeへ永続化しない。confirmed以外から復帰可能と補完しない |
| `.lifecycle.json` | `core.checkAgentIdle`のbegin/finish/cancel、`core.commitWorkingAgentResume`（require_existing_resumeと、native消失を確認した通常入力）、`agent-lifecycle.ts`のschema/read/write | stopping→hibernated。停止作用前だけcancelでstoppingを消せる。作用後不明なら停止中の記録を保持。記録した画面のprocess（pid＋開始の本人性）が消え、同名のnativeも無いと分かったstoppingは、停止作用が済んだのにhibernatedを書く前に持ち主のprocessが切れた物（本番 bot-632c5d04 2026-11-15）。次に席へ触る操作（`withAgentSendLock`を通る送信・dispatch・idle・休止、`closeSessionInternal`、`hibernateAgentSession`）の入口で`settleInterruptedStop`が、finishと同じ形でhibernatedを書く（抜け道、0.70.65）。画面のprocessが生きているstoppingは、別のprocessが休止の途中の見込みがあるので触らない。ただし、停止作用でagentだけが消え、画面の根のshellが子を持たずに残り、同名のnativeも残ったstopping（本番 ボリューム・バイパー macbook 2026-12-03、作用後にnativeを閉じる前に持ち主のprocessが切れた）は、記録から2分（`STOP_STALE_MS`、生きた停止の猶予を十分に超える）経ち、nativeが記録した`native_id`で、画面の根が記録したpid＋開始の本人性のまま子が無い時だけ、`closeOrphanedStopPane`が停止の残りの作用（そのnativeを閉じる）を同じ本人性の確かめの下で行い、hibernatedを書く。どれか一つでも確かめられなければ触らない。native消失はorigin:restartのhibernatedで表し、復帰できない席は`AGENT_SESSION_REQUIRED`で未送信（[restart-resume-only](restart-resume-only.md)） |
| `.resume-attempt.json` | `resumeAgentInLock`が旧launchのfileへ書く | old→nextのresuming/ready/failed。nextのpointer公開とready確認は別時点。resuming/未公開nextは再試行しない（ただし持ち主が死んだresumingだけは、下の「中断したresumingの放棄」の条件がそろった時に放棄する）。公開failedは下記の明示された正常要求と再検証で回復する |
| `.resume-abandoned.json` | `core.settleInterruptedResume`が旧launchのfileへ書く（0.70.97、a527） | 放棄した`resuming` attemptの全文と、放棄の証拠。読み手はいない（監査用）。書いた後に`.resume-attempt.json`を消し、席は試みなかった休止席と同じになる |
| `.activity.jsonl` | `agent-activity.ts` | created/input/turn_endをappend。完成eventのdigestで重複を数えない。metadata snapshotをhookとsenderが上書きし合わない |
| `.idle-clock.json`とsleep worker | `agent-idle-clock.ts` / `core.serviceAgentIdleClock` | token・owner PID/出生本人性・anchor/wake時刻。既send lock下でarm/retire。clock自体を独立した入力受付にしない。sweep（`core.maintainAgentIdleClocks` → `requestAgentIdleClocks`）はtmuxの`list-sessions`に居る席だけを対象にし、owner確認は1回の`ps`。休止・閉じた・死んだ席はclockをすぐretireするので、sweepの対象にすると一覧のたびにcheckerを起こし続ける（0.70.16で除外）。tmuxに居るがharnessだけ死んだpane（bashが残る）はcheckerがclockを張らずに終わるので、sweepは同じ席へ1分・2分…最大10分と間を倍にして起こし、owner（armed）が生きた席は待ちを消す。1回のsweepで起こすcheckerは最大4つ、sweep自体も5秒に1回まで（0.70.92）。事象（turn終了・launch）からの`requestAgentIdleClock`はこの待ちを受けない。close（`closeSessionInternal`・killAll・同名の新規起動）の`cleanupAgentState`は記録を消す前に`endAgentIdleClock`でそのsleep workerを終わらせる：owner PIDと出生本人性が一致した時だけ、POSIXはdetachedで作った自分のprocess group（sh・sleep・起床中のchecker）へSIGTERM、WindowsはPowerShellの本人をKill。呼んだprocess自身の時計（checker本人・その親）は止めない。止められなかった時は従来どおり有限sleepが起床後のtoken検査で終わる（0.70.24。前は閉じた席の時計が起床時刻まで残った）。休止の時刻に届かない席（turn中・attached・background・resume_needs_launch_valuesなど）は、60秒でなく5分（`IDLE_CLOCK_POLL_MS`）ごとに見直す：1回の見直しがNode checkerを1つ起こし約0.5 CPU秒を使うため、席60で約0.3コアだった。起点はturn終了の記録時刻+30分なので、見直しが遅れても休止の時刻は変わらない |
| 同processの送信行列 | `core.ts agentSendQueues` / `withAgentSendLock` | 到着順に前の処理を待つ。timeoutした待機者の後ろも前の所有者を追い越さない |
| agent send file lock / `.reap` | `tryCreateOwnedLock` / `acquireAgentSendFileLock` / `releaseOwnedLock` | O_EXCL/tokenで所有。死亡/PID再利用を確認してreap、照会不能なら生存扱い。stuck reap markは自動回収しない |
| 普通PTY send lock / agent wait lock | `acquireSessionSendFileLock` / `probeWaitLock` / `liveWaitLocks` | agent send lockや私的transaction lockと別の対象。foreign live wait/sendはcloseを拒否 |
| 私的metadata transaction lock | `execution-lock.ts`、store/participant caller | inode/owner原本を照合。明示recoverはnative PID不在を2回確認して非空quarantineへrename。native作用/入力/完了/graph回復の証明にはしない |

`core.ts`の入力排他と`execution-lock.ts`の短いmetadata排他は、所有者・待機・回復条件が異なる。共通のlockという名前だけで統合する設計はまだ行っていない。

## 起動の段階と失敗返却

入口は `index.launchAgent` → `openAgentWithInitialPrompt`。同期`openAgent`は`prepareAgentLaunch`が返すcreateを直ちに実行する。非同期の公開入口はfast計画、Grok/Cursor既定設定の保存・復元、必要なnative admissionを挟んでcreateを呼ぶ。

`prepareAgentLaunch`はmodel/effort/env名/operation ID/lineage/bin/cwd/auth/catalogなどをnative作成前に検証する。Antigravity hook設定やCLIのcatalog照会も含むため、単純な「引数を受けてprocessをspawnする関数」とは扱わない。これらの詳細は各harnessの調査へ引き継ぐ。

managed Claude/Codexの通常作成は`withNativeSessionCreation`の中で行う。tmux/psmuxが返す作成receiptをparseし、created callbackでserver/paneの出生本人性を読む。この時点ではnative端末の作成作用は済んでおり、本人性を取得できなかった事を「何も作成していない」と扱わない。callbackのどの行で失敗したかにより、lock取得・metadata作成・cleanup到達が違う。

Native setup rollback is owned by `tmux-runtime.withNativeSessionSetupRollback` around `openSessionInternal`, only inside the existing managed creation scope. Creation installs a random initial window witness atomically; receipt capture stores the native tuple before the created callback. Tuple + window witness transfers ownership to `@aiterm_create_token`, then restores the window name and inherited automatic rename (psmux explicitly restores its global value to clear manual naming). Setup errors, including unavailable initial birth identity, environment registration and log/offset writes, invoke one conditional close using tuple + marker, without a birth read. The original error remains. After the conditional close, one complete `list-sessions` decides the result (0.70.5): the session name absent marks the error `nativeSessionAbsent` (an already absent native, such as one the created callback closed, is a finished rollback); the created native still listed, or the listing unavailable, adds `creation_rollback_unconfirmed`; a same-name replacement gets neither. On a fresh launch `core.freshLaunchFailure` turns the mark into `AGENT_LAUNCH_NOT_STARTED` unless a dormant record holds the name, and renames an unproven `AGENT_RESUME_UNCONFIRMED` to `AGENT_LAUNCH_UNCONFIRMED`; a resume keeps its own codes. Each native identity refusal names its site as `native_reason=<site>`. Replacement/marker mismatch never authorizes close or deletion of name-based files. Inert local marker metadata survives successful setup until native destruction; it is absent from harness env, resume recipes and public receipts.

State/data flow: `allocation + witness → captured receipt → marker transfer → birth callback → environment/log/offset setup → committed openSession`. A throw from any setup stage leads to `conditional own-native rollback → complete listing（Windowsはその後、作ったpsmux serverの終了を待つ。psmux 3.3.8は一覧から消えた後もserverが終わるまでsession名を持つ。最長10秒） → no created shell (fresh: AGENT_LAUNCH_NOT_STARTED) → later same-name launch`; replacement mismatch leads to `successor preserved`, while unavailable native cleanup is reported as unconfirmed. No persistent guard or timer is introduced. Resume setup rollback removes only the new physical shell and preserves the saved conversation and attempt/lifecycle records. A later failure before the launch command is submitted closes that native by tuple + marker (outside the creation frame, no birth read) and, only once the name is proven absent, removes the launch's records (`core.removeSessionState`); otherwise the metadata stays. A closed Claude seat leaves a fork source only when its conversation file exists. Failures after submission retain the `closeSessionInternal(sid,false)` catch. Async startup, initial-prompt failure and transport disappearance retain their existing behavior.

初回promptが無い場合は`not_requested`。trust_project未指定ならstartupは通常`not_checked`、trust_project=trueなら入力可能とharness生存を確認する。fast切替の準備待ちはさらに別条件。promptがある場合はready後、入力前に`submitted_unconfirmed/dispatch_in_progress`を保存して送る。開始観測が取れればstarted、取れなければunconfirmedを残す。初回処理失敗の`AgentLaunchPromptError`は作成したsessionを調査/復旧用に保持し、起動receiptのstartup/initial_promptを返す。

## 休止と復帰

[状態遷移SVG](lifecycle-states.svg) / [PNG](lifecycle-states.png)。`agent-idle.ts`が判定の順序、coreがmetadata/native/画面/recipeの観測と停止作用、process-tree-stopが本人性を検証した木の停止を所有している。

1. idle/composer_ready、未接続、保留child0、起動後process0、vendor会話既知、resume情報、番終了、入力時刻、期限、native設定確認を揃える。unknownは条件成立と扱わない。ACPの席（`*-machine`）の番終了は、hostがidleで、この起動に`prompt_completed`の記録がある事（失敗・取消で終わった番も含む。回答・配送では従来どおり完了に数えない）。
2. 既存send lockの下でstoppingを保存。signal直前にも世代・pane・recipe・入力時刻・接続等を確認し、TERM→猶予→KILLを同じ本人性の木だけへ送る（子の居た木で根だけが残ったら根へHUP: TERMを無視する対話shellを待たない）。native端末が残れば同じ作成receiptで閉じる。終了確認後だけhibernatedを保存する。
3. 停止作用を出す前の失敗ならstopping取消を試みる。作用後や取消失敗はunconfirmed/stoppingを残す。残ったstoppingは、画面のprocessとnativeが両方消えた事を次の操作が確かめた時、または記録が2分より古く、nativeが記録の物で画面の根のshellだけが子を持たずに残っている時（そのnativeを閉じてから）に、hibernatedへ進む（`settleInterruptedStop`）。process表を読めない時（`ps`が時間内に終わらない。b740c850、macbookの負荷が数百の夜）は、どちらも確かめられないのでstoppingのまま何も書かず閉じない（守る物: まだ動いている停止の画面を別の物と取り違えて閉じない事）。送信の入口（`withAgentSendLock`）ではこれを`AGENT_SEND_BUSY`と「文字列は送信していません。」の未送信で返し、表を読めた次の送信が片付けて進む。閉じる・休止の入口は従来どおりprocess読みの誤りを返す。結果は`.idle-check.json`へ返し、clockはhibernated/unconfirmed/dead/missingで再armしない。
3a. 明示休止：`pty_close {hibernate:true}` → `core.hibernateAgentSession` → `checkAgentIdle(…, immediate=true)`。同じ判定・stopping/hibernated記録・停止作用を使い、期限・接続中の拒否・画面での設定確認（native設定確認）を外す。明示休止は保存recipeで再開する（席の中で替えたmodel等は持ち越さない。0.70.43。それまでは設定確認が要り、BellTeamのClaude recipeは`opus`等の別名で`inspectIdleSettings`の入口で必ず未確認になり、Claudeの席は明示休止できなかった。設定確認は画面へ`/model`・`/fast`を打つ）。Claudeは最後の入力の後の会話記録にrate_limitedのAPIエラーがあれば（`claudeRateLimitedAt`、wait結果と同じ`claudeFailureCategory`）、Stop無し・上限の待ち画面でも番の終わりとする。turn・子process・子配送・番終了未確認は`AGENT_BUSY`、他は`AGENT_HIBERNATE_UNAVAILABLE`で席に触らない。失敗の結果は`content`の文が`aiterm: <CODE>: <reason>: …`。端末の席では本体が`_meta["aiterm/error_code"]`（`aiterm.error-code.v1`、code）を足す（`withErrorCode`）。停止作用後の照合は新しい入力が無い事だけを見る。**既に休止した席への再呼び（a412）**: 最初の呼びが呼び手の待ちより長くかかり、呼び手が諦めて同じ`hibernate`を呼び直した時（別のprocessでも起きる）、休止が完了していれば同じ`hibernated`の結果を返し、何も書かない（以前は`AGENT_HIBERNATE_UNAVAILABLE`）。`settleInterruptedStop`は送信の外（pty_list・close・別の呼び）からも動くので、最初の呼びの停止の作用の後に「hibernated」を先に書き得る。その時、最初の呼びの照合と`finish`は、同じanchor・recipeのhibernatedを完了として受け入れる（以前は`idle_finish_unconfirmed`で`AGENT_HIBERNATE_UNCONFIRMED`を返した）。**木の停止の費用（a412）**: `stopProcessTree`は、1回のsignalごとでなく、TERM・HUP・KILLの1周ごとに、席の確かめ（verify）とprocess表の読みを1回だけ行い、その表と各対象を照合して、対象を`signalMany`（Windowsはpwsh1回）でまとめて送る。fox（Windows）で30個のprocessの木が68秒かかっていたのが9秒になった。
4. 復帰要求はsend lockを保持し、旧metadata/hibernated/attempt欠測/recipe/proofとnative不在を確認。next metadata・新recipe・old attempt=resumingを保存し、native作成とvendor resume起動行を発行する。同じvendor会話IDを保持するがnative/launchは新しくなる。
4a. Claudeの設定root替え（BellTeam 1st/2nd）：休止席の再開入口（session_name、require_existing_resume可）だけで`configuration_root`を受け、保存recipeとrootが違う時は`<root>/projects/<cwd slug>/<vendor_session_id>.jsonl`が在る時だけ、recipeのroot/CLAUDE_CONFIG_DIRを差し替えて`resumeAgentInLock`へ渡す。無ければrequire_existing_resumeは`AGENT_RESUME_UNAVAILABLE`、他は`AGENT_RESUME_CONFLICT`。旧recipeとlifecycle digestは変えず、next recipeが新rootを持つ。他の設定差は従来どおり衝突。
4b. Claudeのログイン（BellTeamの枠ごとの1つのlogin、0.70.23）：同じ再開入口で`env_vars`を渡した時、`CLAUDE_CODE_OAUTH_TOKEN`は設定でなくloginとして名前の比較から外す（Aitermがrootから足す`CLAUDE_CONFIG_DIR`も外す。これが全Claude recipeに在るので、`env_vars`を渡す再開はいつも衝突していた）。名指せば値は起こす側のlaunch値（私的env行、無ければprocess env）を席へ、名指さないか値が無ければ外す（席はrootのloginで再開）。`env_vars`を省けば起こす側のlaunch値。0.70.41から値はrecipeへ書かない（4c）：送信時の自動再開（pty_send・dispatch）はloginを名指すrecipeを断る。再開の起動行は値を打たない：POSIXも新規起動と同じ0600のlaunch-env fileを読んで消す（Windowsは従来から0600の.launch.ps1）。
4c. 秘密の名前のenv（E8、0.70.41）：秘密の名前＝`(TOKEN|KEY|SECRET|PASSWORD|PASSWD|CREDENTIALS?|AUTH)$`か、端末の席で本体がheaderから移した`AITERM_MCP_HEADER_n`（`isSecretEnvName`）。0.70.40までは名指すだけでtemplateを書かず、休止も再開もできなかった。今はtemplate/recipeが`secret_environment`（名前だけ、整列）を持ち、`environment`は秘密の値を持たない（値はdiskへ書かない。0.70.40までのrecipeの`environment`に秘密の名前が在れば、値は使わず秘密の名前として読む）。休止は従来と同じ判定で許す。agent_launchの再開（session_name）は、秘密の名前ごとに起こす側のlaunch値（私的env行、無ければprocess env）を取る。Claudeのloginだけは4bのまま（`env_vars`で名指さなければ外してrootのlogin）。値の無い名前が1つでもあれば`AGENT_RESUME_SECRET_MISSING`で作用前に断り（not_started、席はhibernatedのまま）。値は0600のlaunch-env fileだけで渡し、tmuxのenvにもnext recipeにも入れない。送信時の自動再開（pty_send・dispatch・消えた席の採用）は値を持たないので`AGENT_RESUME_SECRETS_REQUIRED`で断り本文を送らない（呼び手がagent_launchで再開する）。断りは`_meta["aiterm/resume_secrets"]`（`aiterm.agent-resume-secrets.v1`）と`_meta["aiterm/error_code"]`で返す（0.70.43。それまでのstructuredContentは、tool一覧を読んだSDKの呼び手では出力schemaの検査で-32602になり、codeが消えた）。idle時計（immediateでない）はこういう席を休止しない（`resume_needs_launch_values`で見送り）。再開で`mcp_config`を渡すと、席に呼び手MCP fileが在ってserver名が同じ時はそのfileを書き直す（端末の転送のPが替わった時のため）。名前が違えば`AGENT_RESUME_CONFLICT`、fileの無い席では従来どおり使わない。4bのloginも値はdiskへ書かず名前だけ残す（名指さないか値が無ければ名前も外す）。
5. 起動行を出した後にold→next pointerを公開し、その後にTUI/native readyを確認する。0.63.14のCodex復帰は既定50秒、他harnessは30秒。明示timeoutは0を含めて優先する。50秒は描画と連続安定確認を含む準備段階の予算で、RPC全体の保証ではない。標準速Codexだけnative running turnがあればbusyも受ける。fastの復帰はidleを経てfastへ戻す。最後にtemplate/recipeとold attempt=readyを保存する。
6a. claude-machineの復帰がreadiness待ちの終わりでhostの「組織設定を読めない」拒否の再起動中なら失敗にせずpending（0.70.168）: attemptは`resuming`のまま、席は開き、入力は`AGENT_RESUME_PENDING`で断る。Aitermが`settlePendingResume`でsend lockの下に確かめ、ready→ready_save・attempt=ready、拒否以外の終了→failed。固定の待ち時間は無い。
6. attempt作成後の失敗はfailed保存を試み、失敗してもresumingが再送を止める。`AgentResumeError`は今回の本文をnot_sentと返す。nativeが作成・起動されたか、保留通知をvendorが別に処理したかまで取り消す意味ではない。 持ち主のprocessが再開の途中で死んだresumingは、再送を止め続けず下の条件で放棄する。

### Resumed seats without input

A resumed launch has no turn end of its own until it gets an input, so the settled-turn and idle-clock conditions of step 1 cannot be met from completions. `core.checkAgentIdle` therefore computes one fact, `untouched_resume`; when it is true the turn counts as settled and the idle clock starts at the launch's `created_at`. All other conditions of step 1 stay.

| Condition (all must hold; unreadable = false) |
| --- |
| `resumed_from` is set, activity is tracked, no input and no turn end are recorded, no completion event exists |
| Claude terminal seat: the event file exists and there is no operation marker |
| Codex (terminal and machine): the root record is readable and has no turn boundary since the resume |
| Machine seat: state is `idle` with nothing pending and no `last_result`; every byte of the input file is consumed and it holds no `user` line (control lines written by resume and settings changes do not count) |
| Other hook-route terminal seats: the event file exists. `grok_transcript` / `cursor_transcript` routes never use this fact (their inherited transcript already gives a turn end) |

### Settings check before the clock hibernates

The clock hibernates a Claude or Codex seat only when the settings it runs now match the resume recipe. A terminal seat is read through its own menu (Claude `/model` and `/fast`, Codex `/statusline`; `harnesses/idle-settings.ts`), and the check leaves the composer as it found it: it reads the Claude footers in either case (2.1.354 writes `esc to cancel`) and, when its own command left a screen that is neither ready nor busy and it cannot read, sends one Escape; the answer stays unconfirmed. A machine seat has no menu — a slash command written to its input would reach the model as a user message — so **the check never writes to a machine seat**. It compares one read of the host's state file in every snapshot, up to the stop signal:

| Confirmed when all hold (missing, unreadable or different = unconfirmed, `native_configuration_unconfirmed`) |
| --- |
| state `idle`, nothing pending, `started` present, every input byte consumed |
| `applied.model`, `applied.effort` and `applied.fast` equal the recipe's model, reasoning effort and fast |

`applied` is the vendor's report, not the request. Claude: the host asks `get_settings` again after every settings line is answered and after every result; it is null while a report is owed and while `ultracode` is on. Codex: the overrides the host sends with every turn, over the thread reply; service tier `priority` = fast, `default` = standard, anything else = unconfirmed. A host started before these fields existed stays unconfirmed (retire-stale and explicit hibernate do not use this check). A recipe holding a model alias never matches, as before.

Text typed by hand or sent with `pty_key` is not recorded as an input (the same as after any finished turn); the screen state protects the running turn. A new launch that was never resumed is not covered. Stopping a Codex seat without a turn pins the inherited last turn in the resume proof; an unfinished turn is still refused.

## The boundary of a Claude input

| Record | Writer | Owns | Removed |
| --- | --- | --- | --- |
| `<launch>.claude-operation.json` (marker) | send; consumed by the Stop hook, cleared or released by the next send | only the input that is open now | when that input ends or is replaced |
| `input_reserved` line in `<launch>.events.jsonl` | send, under the send lock, **before** the marker: `{input_id, operation_id, event_cursor, transcript:{session_id,cursor,device,inode}\|null, at}` | where each input begins | with the seat |
| `input_released` line | `releaseStaleMachineMarker`: `{input_id, transcript_cursor?, at}` | an input that will never complete | with the seat |

A wait bound to input A (`input_id`, or a machine seat's dispatch cursor) reads A's own reservation line. A's part of the transcript runs from its cursor to the earlier of the release and the next reservation on the same file (open-ended while neither exists; a later reservation on a replaced file leaves nothing to read).

| A's facts | later input reserved | answer |
| --- | --- | --- |
| `agent_done` with A's `input_id` | any | `done`, or `error` / `rate_limited` from the API error that ended the turn |
| no `agent_done`, API error in A's part | any | `error` / `rate_limited` |
| no `agent_done`, no error, A's part read to its end | yes | `input_changed` |
| released, claude-machine, no row carrying A's uuid in A's part | any | `input_changed` (the error there is a self-started turn's) |
| no `agent_done`, no error, marker is A's | no | `running` / `timeout` |
| no `input_reserved` line for A, or for the input that replaced it (sent by an older Aiterm) | any | the marker rule: replaced or released = `input_changed` |
| transcript replaced or shorter than A's cursor | yes | `input_changed`, never another turn's error |

A terminal seat has no uuid per input, so attribution inside A's part is by byte range. Its Stop hook ignores the marker when the transcript has not grown since that input was reserved (an earlier input's late Stop). Everything is read from disk, so a restarted waiter answers the same.

## Whole-app stop and the goal pause

`agent_stop(pause_goals)` answers each seat's stop key and, separately, what is known about its goal. The caller treats only `paused`, `already_inactive` and `no_goal` as a confirmed stop, so a stop that was not seen is never one of these.

- Not running uses the same test as the stop key: confirmed hibernation, or a readable native session list with no session of that name. It answers `already_inactive` for every harness, including a seat that was never launched.
- `no_goal` only when the native goal state was read and is empty.
- A live seat whose goal state Aiterm cannot read (opencode, cursor, grok-machine, antigravity: each CLI has its own goal command) and a running goal that cannot be paused stay `unsupported`.
- An unreadable state, a replaced launch or a failed read stays `unavailable`.
- A terminal seat is paused by that terminal's Aiterm, by these same rules; the user origin travels only on the private line. A terminal that cannot answer still gets the stop key and stays unconfirmed.

### Function diagram: goal pause

```mermaid
flowchart LR
  stop[agent-stop: agent_stop] --> graph[execution-immediate-stop: order and result]
  graph --> pause[core: pauseAgentGoalForStop]
  graph --> key[core: interruptSessionNow]
  pause --> running[core: not-running test]
  key --> running
  pause --> goal[core: agentGoal inspect and pause]
  stop -- terminal seat --> remote[remote: agent_stop on that terminal]
```

### Data flow: goal pause

```mermaid
flowchart LR
  records[launch record and lifecycle] --> running[not-running test]
  native[native session list] --> running
  vendor[vendor goal state] --> goal[goal inspect]
  running --> status[goal_pause]
  goal --> status
  status --> result[agent_stop result]
  terminal[terminal Aiterm result] --> result
```

### Seat states: goal pause

```mermaid
stateDiagram-v2
  [*] --> NotRunning: hibernated, or no native session
  [*] --> Live: native session present
  [*] --> Unknown: list or record unreadable, launch replaced
  NotRunning --> already_inactive
  Live --> no_goal: goal read, empty
  Live --> already_inactive: goal paused or complete
  Live --> paused: active goal paused and read back
  Live --> unsupported: goal cannot be read or paused
  Unknown --> unavailable
```

## dispatch・差し込み・取消・close

[入力受付SVG](send-admission.svg) / [PNG](send-admission.png)、[取消/closeSVG](close-interrupt.svg) / [PNG](close-interrupt.png)。

`sendAgentMessage`はprefaceを行列待ち前に検証し、send lock→必要なresume→native pin→harness生存と画面/turn状態→新turn dispatchか差し込みへ分岐する。`dispatchAgentTurn`も同じ排他と復帰を通るが、公開引数と返却は分けたまま。

dispatchでは入力回復・既知のmodal/上限処理・readyを確認し、完了cursorを切り、before_sendで親配送を結ぶ。submitの直前にClaude operation/anonymous markerとinterim境界を記録する。貼付→必要な表示確認→Enterの後、残留/ユーザーhook拒否を確認しdispatch receiptを返す。receiptはturnの作業完了ではない。

差し込みでは本文を一度貼付した後、Grok/Cursorのqueue表示・native受理を確認し、必要な「今すぐ送る」を行う。Grokが既に新turnで受理した時は本文を再投入せず、その完了配送を結んでdispatch receiptを返す。queue不明/残留はtyped sendFailureのunknownで、再送せず返す。

`interruptSessionNow`は入力行列を待って繰返しキーを打つ処理ではない。現在native ID/任意expected launchを検証し、C-cでidle CLIを終了しないようidleを除外、busyが分からなければ拒否。受理されたキーの返りも`interruption:unconfirmed/session_preserved:unconfirmed`で、停止や会話保持を確定しない。close/killへ自動昇格しない。

`closeSessionResult`はforeign live wait/sendの拒否を先に通す。hibernated論理席やnative不在のmanaged席は、generation/lifecycle/attemptと同名native不在を再照合した上でstateだけ片付ける。resume attemptは無いか`failed`だけを閉じる（`resuming`/`ready`は拒否）。条件はlifecycleがあれば`hibernated`かつ`lifecycle.socket === SOCK`、native一覧がknownで同名が無いこと。満たせば`finish(false)`で記録（`.resume-attempt.json`を含む）を片付ける。持ち主が終了した`.agent-send.lock`はlockを取る前に片付け、生きたlockは待たずに拒否する。拒否は`AGENT_RESUME_UNCONFIRMED: Cannot confirm the close target of the hibernated seat. close_reason=<token>`。動くnativeがある場合は保存したnative proofへpinし、必要なClaude終了要求、kill-session、Windowsのserver終了確認を行う。closeの文字列/typed outcomeと実際の全file cleanupを同一視しない。

## 保持すべき現在の制限・未調査

- `cleanupAgentState`は記録を消す前に、Claude/Codexの席の最後の会話（kind・cwd・vendor_session_id・claude_homeかCodexのrollout）を`<seat>.fork-source.json`へ写す（ADR 0140、閉じた席のfork元。席名ごとに1つ、次のcloseで上書き、書く時に30日より古い物を消す）。この控えは席を起こさず、再開・送信の根拠にしない。
- `cleanupAgentState`と複数のfile削除はbest-effort。元のエラーを優先する箇所とnative close未確認を例外にする箇所を維持する。
- generic closeの`finish`ではkill-sessionの非0を一律例外にはしておらず、私的management targetの時に明示拒否する。これを今回の抽出で黙って変えない。改善/不具合判定は別commitの議題に分ける。
- Windows出生本人性はstatus/JSON/行数/order/形式等の不成立がnullへ射影される。基準73件の欠測原因はこのコード読取で確定しない。
- 後続調査で全vendor・private execution・親配送を含む155実装fileの初読を完了した。全caller/test/fixtureの独立照合と実動作受入は未確認。[全体の設計判断](refactor-rationale.md)に保持する責任を記録した。

## failed復帰の安全記録候補 D1

`agent-resume-diagnostic.ts`は新しい復帰処理の失敗だけを世代別`.resume-failure.json`へbest-effort保存する。最初に保存できた1件を残し、既failed/resuming継続拒否で上書きしない。phase/許可reason/型付き元codeだけを持ち、本文・path・生例外を保存しない。本文not_sentとnative_outcome unknownを区別する。元例外・attemptの作用順・6field公開返却は維持。正常成功の記録は作らない。既close cleanupが対象fileも片付ける。既runtime集計/collection/reportingには接続しない。D1単独時点で公開読取D2と同会話修復は未提供だった。現在候補のR1は後続節、D2は別枝。

resume失敗の答え（`AgentResumeError.resumeFailure`、agent-resume-error.v1）と`.resume-failure.json`は、phaseとreadiness（許可reasonだけ）に加え、nullableな`vendor_reason`を持つ。claude machineの席だけ、失敗の時点（pty_closeがstream・state・resume-failure.jsonを消す前）に起動のstream末尾から読む: 最後の`result`の`subtype`・`num_turns`・`terminal_reason`・`errors[]`（連結して2000字まで）、stateの`state`と`exited`、起動直後の`error_during_execution`（num_turns 0）の件数`startup_error_results`（hostの再起動を使い切った回数）。他のharnessは null（推測しない）。本文・secretは入れない。復帰前の拒否（phase不明）はphase・readiness・vendor_reasonとも null。呼び手（body）は答えからこの原因を記録する。

## 公開済みfailed Codexの同native復帰候補（R1-L）

`core.failedCodexResumeRecipe`がLinux/Codex/standard speed・current/previous/old failed/recipe/proofを固定し、`completeFailedCodexResume`が既send lock/native出生pin内で入力待ちと現在会話・設定を再確認する。元task完了の新規発生を条件にしない。死んだCLI・busy・別会話・不明なcomposerは本文前拒否。設定不一致は現在threadとstandardを確定後、既model設定adapter/利用者既定保持で復元し、新previewで再検証する。別thread/fastは設定前拒否。入力へ命令を貼る前とEnter前を確認し、既存draftと合成された文字列をsubmitしない。

元failedは変更せず、strict `.resume-resolution.json`を別に保存・読戻す。`hasCompletedResumeRecovery`を通常resumeとdormant判定で共有し、後続configureで変わるcurrent recipeを履歴の失効条件にしない。close cleanupが新記録も片付ける。同名agent_launchの設定衝突検査を維持して同じ復帰処理へ接続する。画面parserは`harnesses/idle-settings.ts:codexRecoveryComposer`、現在thread/設定previewも同module。cold復帰とcheckpoint/restoreは別節の独立経路を参照。

実入口回帰は`test/agent-idle-core.test.mjs`末尾、strict保存と旧attempt保持は`test/agent-resume-resolution.test.mjs`、現在会話/UI/入力parserは`test/codex-resume-settings.test.mjs`。既三resume caller、dormantを使うobserve/list/設定/closeと公開6fieldの直接境界を確認対象とする。実vendor/3OS/本番受入は別。

## failedから同vendorを新nativeへ復帰する候補（R1-C）

`core.prepareColdCodexRecovery`は既send lock内で、元failed対応・recipe・現在世代とnative不在を確認する。`assertFailedCodexNativeAbsent`は既native一覧のknown/同名不在、旧pane PIDが残る場合の実出生、Linux通常resume argvに残るvendor UUIDのprocessを照合し、孤児/unknownも拒否する。読めないprocess表を空として扱わない。metadata準備作用直前にも同じ確認を行う。

Bの`.resume-recovery-origin.json`は元A.failed attempt/native/recipe/proof digestを束縛するcold sourceであり、正常停止完了ではない。`agent-lifecycle.confirmedAgentResumeRecoveryOrigin`がstrict schema/参照を確認し、`core.resumeSourceRecord`と`codexResumedProof`が正規hibernationと区別する。既resume本体で新C、新出生、同vendor、C.resumed_from=Bを作り、B.attemptを進める。A.failedとBの旧出生は歴史として保持する。

`harnesses/codex.codexNativeRootRecord`が既厳密root選択を共有し、公開済み内部`codexInterruptionRecord`の完了/中断返却意味は維持する。`captureCodexRecoveryProof`は元rootの安定した末尾を新floorにし、元新taskの欠測や未完をtask_completeへ変換しない。新世代は復帰前の完了を受け取らない。元root置換/partial/別会話/複数rootは拒否する。

直接回帰：`agent-idle-core.test.mjs`のcold正常系・orphan/一覧unknown/root置換/vendor mismatch拒否、`codex-resume-proof.test.mjs`の初手前/未完task/cold provenanceと新floor。H1 offline保存/復元はresume-checkpoint正本へ。online sealは提供せず、実供給の停止とboot採用はcaller責任であり商用供給成功へ拡張しない。

R1-L直接回帰では、同名launchでresolutionを完成→通常configureでcurrent recipe変更→sendを確認し、元startup baselineを保持するready-save失敗からは次の正常休止/同vendor resumeも確認した。baseline欠測の初期失敗は既unknownを保ち、復帰後に子をbaselineへ取り込まない。全既失敗を無条件に休止可能にする変更ではない。


Resume-only admission on normal launch is defined in [restart-resume-only](restart-resume-only.md); it reuses the existing send lock and lifecycle/recipe owner, without a new store or writer.


0.63.9 restart-only admission can write an origin:restart hibernated variant after confirmed native absence and validated saved configuration. Unlike idle-timeout stopping, it has no old pane/native identity to assert. The existing lifecycle file remains the owner; exact flow is in restart-resume-only.md.


Resume-only0.63.10 retained working preparation may bind a Codex UUID/model only from the strict launch-bound root/current-turn configuration (restart-resume-only.md). Its existing recipe/template can carry reasoning_effort_source:vendor_default with null effort; unknown null without that origin is incomplete. Native owns binding/config proof, existing generation/lock/default preservation and cleanup; execution still owns prior-active selection and summary.


Managed-input update: process-local owner/order remains, but agent-send file locks are no longer an input or fresh-agent-launch prerequisite. Caller serialization is required across independent MCP/SSH clients. Native generation/birth, saved resume recipe and effect admission still own target safety; a missing legacy socket/log directory is not readiness. See native-runtime.md for the current input function map/DFD. Logical close and historical cleanup are unchanged.

## 中断したresumingの放棄（a527、0.70.97）

起動は`resuming`を保存してからnativeを作る。その間にprocessが死ぬ（コンテナの実行serverの再起動、2026-11-21 21:26Z、Maxwell席）と、`resuming`は18時間残り、再開もcloseも
`AGENT_RESUME_UNCONFIRMED`で止まった（attemptに持ち主の印は無く、同じvendor会話へ2つの端末を立てない守りとして`resuming`自体が止めていた）。出口は`core.settleInterruptedResume`。
再開の入口（`openAgentWithInitialPrompt`）と休止席のclose（`closeSessionInternal`）が、attemptを読む前に呼ぶ。次の**全部**がそろう時だけ放棄し、1つでも欠ければ何も変えない:

1. attemptが`resuming`で、旧launchのlifecycleが`hibernated`かつこのsocket。
2. nextは公開されていない（`active-launch`が無いか旧launchを指す）。
3. attemptの`at`から120秒（`RESUME_STALE_MS`）以上たつ。生きた再開のnative作成前とfailed保存の途中を邪魔しない。
4. native一覧が`known`で、この名前の端末が無い。
5. nextの`.resume-native.json`が控えたpane（pid＋出生identity）が走っていない（控えが無ければnative未作成）。

放棄は`.resume-abandoned.json`へattemptと証拠（上の5つの観測）を書き、読み戻してから`.resume-attempt.json`を消す。以後は新しいnext launchで普通に再開する。死んだnextのfile群は残る（launch idごとで、世代の指しだけが現在を決めるので選ばれない。席をcloseすれば片付く）。
`failed`のattemptとCodexの回復（R1-L・R1-C）は変えない。

## 保存席の整理（p12-saved-session-retention）

`agents/`の`<name>.<launch>.agent.json`群は、席の名前ごとに残る。名前は呼び手が新しい席ごとに作る（再起動後のfallback名・fork・時刻名）ので、古い名前を誰も閉じないと増え続け、`pty_list`は保存名ごとにmetadata・lifecycle・resume recipe・Claude transcript末尾を読む（2182名・77kファイルで1回約2秒、本番 Body 2026-12-12、席ターンが-32001で切れた）。出口は`core.retireSavedAgentSessions`（入口`maintainSavedAgentSessions`、`pty_list`の前、5分に1回、1回で最大50名、idle clockと同じくtest fixtureでは動かさない）。

| 項目 | 内容 |
| --- | --- |
| 対象 | tmuxの`list-sessions`に居ない名前で、lifecycleが`hibernated`、またはlifecycle無しのvanished。`stopping`/`resuming`/`failed`/`unknown`、tmuxに居る名前、一覧が読めない時は触らない |
| 放置時間 | max(created_at, lifecycle.at, last_input_at)から3日（`SAVED_SESSION_GRACE_DAYS`）未満は触らない |
| 整理する条件 | 放置3日以上で、(a) 後継がある＝同じcwd・harness・`parent_session_id`でcreated_atが新しい、forkでない保存席が別にある、または (b) 放置30日以上（`FORK_SOURCE_DAYS`＝Claude自身のtranscript保持の既定） |
| 作用 | 席のsend lockの下で再読込・再確認し、`cleanupAgentState(name)`。fork-sourceはcloseと同じく先に保存され30日残る（ADR 0140）。lockが取れない・確認が崩れた名前は次回 |
| 後継の無い休止/vanished席 | 放置30日までは残す（同名への次の送信で再開できる） |
| 整理後 | その名前への`pty_send`は`AGENT_SESSION_REQUIRED`（未送信）で、呼び手は同名で新規起動する（既存の「再開できない席」の出口） |

`pty_list`の1回の費用は、tmux上の席数と、この整理後に残る休止・vanished席数で決まる（履歴の長さでは決まらない）。

## 持ち越せるstate rootと、壊れた休止記録の出口（state-root-torn-hibernated）

席の記録（lifecycle・resume recipe・active-launch）は、OSが一時領域を選んで掃除しても休止席を再開できるよう、持ち越せる場所に置く。

| 項目 | 内容 |
| --- | --- |
| 基準の優先順 | `AITERM_STATE_BASE`（存在するdir）→ Windowsの`TMPDIR` → `XDG_RUNTIME_DIR`（存在するdir）→ **`<home>/.aiterm/state`**（持ち越せる基準）→ `os.tmpdir()`（最後の手段）。state rootは`<基準>/aiterm-mcp-<uid>`、席の記録は`agents/`。所有者は`state-root.runtimeStateBase`（読むだけでdirを作らない。hookと共有する最下層）。上の3つを指定しない既定だけは、下の移行状態に従い、旧領域`os.tmpdir()/aiterm-mcp-<uid>`か持ち越せるrootかを選ぶ |
| 持ち越せる基準の採用条件 | homeは`HOME`が空でない絶対pathならそれ、なければ`os.homedir()`。homeが実在するdirで、`<home>/.aiterm/state`の最も深い既存の祖先に書ける時だけ使う。満たさなければ`os.tmpdir()` |
| 作成 | `agent-shared.ensureStateRoot`が作る。`windows-powershell`のcacheは書く直前に自分のdirを作る |
| 旧既定からの引継ぎ | 旧領域のtree全体を、稼働物の無い時に1回だけ移す（`src/state-migration.ts`。下の表） |
| 候補 | `stateRootCandidates()`（Cursor GUI hookなど、環境が違う読み手）は持ち越せる基準も数える |

### Records damaged by a power cut

Main server, 2026-12-30 18:42 JST: a power cut left one `.lifecycle.json` empty and NUL runs at the end of seven `.activity.jsonl`. The empty lifecycle refused every path to its seat until the file was removed by hand. The damaged activity records belonged to launches that had ended.

Source: `agent-shared.writeJson0600` renames a temporary file that was never flushed, so the new name can hold an empty file. Appends to `.activity.jsonl` are not flushed either; losing the last lines is accepted, losing the whole record is not.

Contract:

1. `writeJson0600` flushes the temporary file (`fsync`) before the rename, and removes it when the write, the flush or the rename fails. After a power cut the name holds the old record, the new record, or nothing.
2. An **empty record** (0 bytes, or NUL bytes only) of `.lifecycle.json`, `.resume-attempt.json` or `.active-launch.json` counts as absent, for the readers and for the file-name checks of `isAgentSession`. It holds no fact to protect. In `isTornHibernatedRecord` an empty resume attempt or active-launch counts as absent, but an empty lifecycle stays a torn lifecycle record (no state or socket to check); its age for retirement is the file time.
3. A record with other content that cannot be parsed or validated stays refused. Protects: resuming the wrong conversation or launch.
4. `agent-activity` skips a line it cannot parse or validate, and an unterminated last line; the other lines count. An append to a file whose last byte is not a newline writes a newline first.

| State | Event | Next state |
| --- | --- | --- |
| Lifecycle empty, agent record readable, native absent | observe / list | a seat without a lifecycle: observe answers `missing`, list keeps it as `vanished` |
| Lifecycle empty, agent record readable, native absent | send / `agent_launch` (with or without `require_existing_resume`) | `origin: restart` hibernated record, then the normal resume of the same conversation (Claude, Codex, antigravity-machine) |
| Lifecycle empty, cursor-machine or grok-machine seat, native absent | send / plain `agent_launch` | `AGENT_SESSION_REQUIRED` / an ordinary fresh launch (these cannot resume a vanished seat: restart-resume-only.md) |
| Lifecycle empty, native absent, the saved conversation cannot be proved | plain `agent_launch` | ordinary fresh launch |
| Lifecycle empty, native alive | any | live seat; a stop in progress sees the changed record and ends without its effect |
| Lifecycle empty, agent record absent, native known absent, no resume attempt | observe / send / close / retire | torn record: no seat, and close or retire cleans it |
| Resume attempt empty, the next launch not published, native absent | send / `agent_launch` | dormant seat without an attempt: normal resume |
| Resume attempt empty or gone, active-launch names a launch resumed from this one, native alive | any | the published launch is the live seat |
| Same, native absent, the resume had reached ready | send / `agent_launch` | vanished seat: resumed |
| Same, native absent, ready not reached (no resume template) | send / `agent_launch` | a seat that cannot prove its conversation: `AGENT_SESSION_REQUIRED`; exit `agent_launch` or `pty_close` |
| Active-launch empty, one agent record, never resumed | any | that launch, as before the first resume |
| Active-launch empty, several agent records, or one record that is itself a resumed launch | any | refused (which launch is current is not known); `pty_close` cleans the records and is the exit |
| Activity with unreadable lines | read | values of the readable lines |
| Activity with an unterminated tail | next append | newline, then the record; readable again |
| Native listing unknown | any row above that needs absence | refused as today; the next call asks again |

An empty `.agent.json` or `.resume.json` is not repaired: the conversation or its launch settings are known only there. Contract 1 prevents new ones; `pty_close` cleans the seat's records and is the exit.

### 共有一時領域の信頼（SEC-300 / SEC-301）

共有の一時領域（`/tmp`）にある物は、symlinkでなく、POSIXでは自分の所有で他者が書けない時だけ使う。Windowsの一時領域は利用者ごとなので、この判定をしない。どの場合も1回の起動で先へ進み、相手の物には触らない。

socket・pane file置き場（`src/sock-dir.ts`。POSIX）:

| 状態 | 事象 | 作用 | 次の状態 |
| --- | --- | --- | --- |
| 未確定 | import | `<TMPDIRか/tmp>/claude-tmux-sockets`を読むだけで選ぶ（作らない） | Primaryか Private |
| Primary（無い、または自分のdirectory） | 端末を開く・lockを取る・new-session | 0700で作る／締める。中のfileは0600にし、linkと他人の物は消す | Ready |
| Primary | `TMPDIR`を指定した呼び手自身の通常fileがその名前にある | 使わず、端末を開く時に失敗を出す | 失敗（呼び手がfileを直す） |
| Primary | link、他人の物、締められない、`TMPDIR`なしでdirectoryでない | 触らない | Private |
| Private | 選択 | `$XDG_RUNTIME_DIR/aiterm-tmux` → `/tmp/aiterm-tmux-<uid>` → `~/.aiterm-tmux` → `/tmp/at-s-*`の順で、socket pathが104 byte未満の自分の0700 directory。leafは`claude-tmux-sockets`のまま | Ready |

`.log`・`.offset`・`.lastcmd`・`.mark`は0600で書き、linkや他人のfileへは書かない。

旧state root（`legacyRoot`）と画像置き場:

| 状態 | 事象 | 作用 | 次の状態 |
| --- | --- | --- | --- |
| `legacyRoot`が自分の非link directoryで他者が書けない | 起動 | 下の移行の表のとおり | LegacyActive / Durable |
| `legacyRoot`がそれ以外 | 起動 | 使わず、読まず、写さない。stderrに1行出し、その旧領域の印を置く | Durable |
| `legacyRoot`の中のlink、他人の物、他者が書ける物 | 移行 | 写さない（そのlockは旧領域を引き留めない）。旧領域は残す | Durable |
| `<tmp>/aiterm-images`がlink、directory以外、他人の物 | 画像の保存・読取り | 使わず、state root下の`images`（0700）を使う | Private |

`TMPDIR`と`HOME`と`XDG_RUNTIME_DIR`のどれも使えない運用では、`TMPDIR`か`AITERM_STATE_BASE`で自分だけの場所を指す。

### State-Root Migration

対象は、`AITERM_STATE_BASE`・`XDG_RUNTIME_DIR`・Windowsの`TMPDIR`のどれも使わない既定だけ。`legacyRoot`は`os.tmpdir()/aiterm-mcp-<uid>`、`newRoot`は`<home>/.aiterm/state/aiterm-mcp-<uid>`、移行済みの印は、旧領域ごとの`<newRoot>/.migrated-from/<sha256(正規化したlegacyRoot)>`。`TMPDIR`はclientごとに違うので、`legacyRoot`は1人の利用者に複数ありうる。正規化は、存在する一番深い祖先のrealpathに残りをつないだ物（win32は小文字）で、旧領域が出来る前と後で同じ値になる。印の有無は旧領域ごとに別々に判定する。

静止（quiescent）は、次の全部が無い状態: tmux／psmuxのsession、生きたPIDのlock、生きたforward keeperとlaunch、生きたParentDeliveryManagerの所有者、生きたidle clockのsleeper。調べる手段は`core`が登録する（`setMigrationProbes`）ため、`core`を読み込まないprocessは移行しない。

| 状態 | 事象 | 作用 | 次の状態 |
| --- | --- | --- | --- |
| Fresh（その旧領域の印なし、`legacyRoot`なし） | 起動 | lockの下で、その旧領域の印だけを置く（後から旧版がその場所を作っても戻らない。他の旧領域の印にはならない） | Durable |
| LegacyActive（印なし、`legacyRoot`あり、静止でない） | 起動 | `legacyRoot`を使い続ける | LegacyActive |
| LegacyActive | 後の`ensureStateRoot`で静止を確認（probeは8秒に1回まで。調べられない物は「使用中」とし、理由をprocessごとに1回stderrへ出す） | なし | LegacyQuiescent |
| LegacyQuiescent | 移行（`newRoot`に`.migrated-from`も`.migrated`も無い） | lockの下でstagingへ写し（lock・tmpは写さない。下の「staging」）、写した後にもう一度静止を確かめ、印ごと`newRoot`へ`rename`で公開して、`legacyRoot`を消す。親配送の`hook_root`は新しい場所へ書き換え、claimはhardlinkを張り直す | Durable |
| LegacyQuiescent | 移行（`newRoot`が初期化済み：別の旧領域を移したか、Freshで使い始めた） | stagingから`newRoot`へhardlinkで足し、上書きしない（claimと所有者の記録は同じinodeのまま）。静止をもう一度確かめてから印を置く。同じ名前があれば`newRoot`の物を残し（`terminal-seats.json`は席の名前ごとに合わせる）、`legacyRoot`は消さずに残してstderrに1行出す。途中で動き出していれば、足した分を消してやり直す | Durable |
| LegacyQuiescent | `.migrated-from`も`.migrated`も持たない中身のある`newRoot`がある（公開前の0.70.184 buildの物） | 消さずに`aiterm-mcp-<uid>.pre-migrate-<ms>`へ改名してから移行する | Durable |
| LegacyQuiescent | 壊れた・読めないfileが1件ある | objectでないJSONの`.agent.json`も含め、そのfileだけを飛ばしてstderrに1行出し、残りを移す。`legacyRoot`は消さずに残す | Durable |
| LegacyQuiescent | 写している間に席が動き出した | stagingを捨てる | LegacyActive |
| LegacyQuiescent | 致命的なI/O失敗（`ENOSPC`など） | `legacyRoot`を使い続ける。後の静止した呼び出しでやり直す | LegacyActive |
| Durable（その旧領域の印あり） | 起動 | `newRoot`を使う。その`legacyRoot`が残っていても読まない | Durable |

印が付くまでの`ensureStateRoot`は、移行lock（`<durableBase>/.aiterm-mcp-<uid>.migrate.lock`）の下で移行か印付けを行う。生きた持ち主がlockを持っていれば、最長30秒待つ。時間切れはprocessごとに覚え、8秒の間は同じlockをもう一度30秒待たない。時間切れの時点で印が付いていれば新しい場所を使う。印が付いた後はlockを取らない。待つ間にMCPサーバーが閉じ始めたら、待ちをすぐやめる。

**lock**: 中身は`{pid, started_identity, token}`（`token`は128bitの乱数）。`<lock>.<pid>.<token>`を書いて`link`で取り、`own`は1回の試みごとに消す（Windowsでlockが既にある時の`EPERM`/`EACCES`は`EEXIST`と同じ）。解放は、lockの`token`が自分の物の時だけ行う。lockが読めない時は、`ENOENT`以外は生きていると見なす。持ち主が消えたlockを直接消さない。引き取りは`<lock>.reap`の入口を通り、必ず1者だけが成功する: (a)`w-<id>.json`を`.tmp`＋`rename`で書く（`id`は時刻・pid・token）。(b)死んだ入口を掃除する。(c)生きた`h-*`が無く、自分の`id`が生きた`w-*`の最小の時だけ`h-<id>.json`を作る。(d)入口を読み直し、自分の`id`が他の全ての生きた`w-*`・`h-*`より小さい時だけ入る（そうでなければ`h-<id>`を消してやり直す）。(e)入った1者が、lockの状態を読み直す: 生きていれば何もしない。持ち主が消えた（stale）時だけ消し、そのlockが既に無かった（absent）時は消さず、どちらも`link`で取る。lockが読めない時は、`ENOENT`以外はすべて生きていると見なす（absent / live / staleの3状態）。(f)`finally`で`h-<id>`・`w-<id>`を消し、`<lock>.reap`の`rmdir`を試す。同じprocess内の複数の起動は、lockの経路ごとの順番待ち（Promiseの列）で1つずつ通る。同期の再入が何もしないのは、同期の保持者の中と、起動の`use()`が走る間（`resolving`で、起動がlockを持つ時）だけ。死んだprocessの`<lock>.<pid>*`は起動時に掃除する。

**staging**: 基の名前は旧領域ごとに決まった1つ（`stageBase` = `<durableBase>/.<newRootの名前>.migrate-stage-<sha256(legacyRoot)>`）。作業は、lockの下で`stageBase`か、死んだprocessの`<stageBase>.work-<pid>-*`を`rename`して`<stageBase>.work-<自分のpid>-<token>`として自分の物にしてから行う。生きたpidの`.work-*`には触らない。回復できるI/O失敗では作業場所を`stageBase`へ戻して終わり、席が動き出して取りやめた時と公開した時は自分の作業場所だけを消す。移行の途中でprocessが殺されたら`.work-*`が残り、次の起動が続きから使う。旧領域が無い時と印がある時は、lockの下で`stageBase`と死んだ`.work-*`を消す。写す間に元が消えるのは、元が無く旧領域が残っている時だけ許す。写し先が無い時は致命として止める。写す時はdirectoryごとに、元に無い物・`*.tmp`・古い印を先に消す。書き換える記録（`*.agent.json`・親配送の`*.json`・`terminal-seats.json`）は毎回新しく書き、それ以外のfileは同じfilesystemならhardlink（同じinodeなら何もしない）、できなければ一時fileへ写して`rename`する。公開できた時と、席が動き出して取りやめた時は消す。

**MCPサーバーの起動**: `initialize`・`tools/list`・`ping`はすぐ答える。`oninitialized`で1つの`startupReady`（lockの待ちはtimerで行う → 移行はevent loopを譲りながら行う → 親配送の所有者を作る → forwardの保守）を始め、道具の呼び出し（runtime adoptionの道具を除く）はその完了を待つ。閉じる時も完了を待ってから所有者を閉じる。

**起動で置き場を固定する**: 配送の所有者を持たないクライアント（Claude Desktop、Grok、Antigravityなど）のサーバーも、起動の`resolveStateRootAtStartup`の終わりに既定のbaseを1回だけ決めて`pinStateBase`で固定する（所有者を持つクライアントは、所有者を作る時に固定する）。固定した後の道具の呼び出しと60秒ごとのforwardの保守は`migrateStateRoot`に入らず、同期の30秒待ちをしない。道具の呼び出しが`notifications/initialized`より先に来ても、呼び出しは自分のサーバーの起動を始めて待つ。閉じ始めたサーバー（`aborted`）は固定も書き込みもしない。同じprocessの別のサーバーが先に固定していれば、lockも移行もやり直さず、旧領域にいる時だけ残りを足す。起動中の同じprocessからの同期の`ensureStateRoot`は、自分のawaitを待つことになるので、何もせずに戻る。

**旧領域の在住（residency）**: 固定した先が旧領域（`legacyRoot`）の時、サーバーは`<legacyRoot>/mcp-server-<pid>-<token>.lock`（`{pid, started_identity}`、UTC、`.tmp`＋`rename`、`mkdir`はしない）を置く。`legacyRootBusy`は生きた`*.lock`を使用中と見るので、移行する側は旧領域を動かさない。旧領域が既に無ければ`ENOENT`になり、新しい領域を使う。新しい領域を使う時は何も置かない。サーバーは閉じる時（`onclose`と`onRetire`）にこのfileを消す。死んだprocessのfileは`lockState`で無視され、`*.lock`は写されない。サーバーが旧領域を使っている間、このfileは15秒ごと（配送の所有者の心拍と同じ）に`utimes`で新しくする（`unref`したtimer。新しい領域を使う時はtimerを置かない）。一時領域の掃除が長く触られていないfileだけを消しても、印が消えないようにするため。印が消されていたら、旧領域が残っていて移行の印が無い時だけ、その場で書き戻す（`mkdir`はしない）。移行の印が見えるか、旧領域が無くなったら、timerを止めてfileを消す。配送の所有者の`owner.json`も、心拍のたびに`utimes`で新しくする。同じprocessで固定の後に作る2台目以降のサーバーも、旧領域を使っていれば自分の印を置く。

**lockを取れなかった時のDekkerの柵**: 30秒でlockをあきらめたサーバーは、先に旧領域へ在住（または配送の所有者）を書き、その後で`<lock>.committing`を見る。移行する側は、写し終えた後の最後の`legacyRootBusy`の直前に`<lock>.committing`（`{pid, started_identity}`）を書き、`rename`・印・旧領域の削除を終えるまで（`finally`で消すまで）置く。生きた`committing`がある間（最長でprobeの8秒、閉じ始めたら止める）は待ち、その後に「印がある、または旧領域が無い」かを読み直す。移っていれば在住を消し（空になった旧領域の`rmdir`を試す）、新しい領域を固定する。移っていなければ旧領域のbaseを固定する。待ちは長くしない（lockの待ちは30秒、`.committing`の待ちは8秒のまま）。8秒以内に終わる移行では、どちらかが相手を見る。移行側は、`.committing`を書いてから4秒（8秒の半分）以上かかった時だけ、旧領域を消す直前にもう一度`legacyRootBusy`を見て、使い手がいれば旧領域を残して1行ログに出す（公開した移行の印は戻さない）。

ParentDeliveryManagerは、rootの選択・固定（`pinStateBase`）・`owner.json`の書き込みを、同じlockの下の1つの操作にする（probeの8秒間隔は使わない）。固定済み（`stateBasePinned()`）のprocessのmanagerは、固定済みのrootをそのまま使い、rootを選び直さない。まだ固定していない最初のmanagerだけが、旧領域の印が他のprocessに置かれていた時に、所有者を作り直してrootを選び直すのを1回だけ行う（繰り返さない）。始めたprocessは、終わるまでrootを切り替えない。

### 壊れた休止記録（torn hibernated record）

OSの選択的な掃除で`.agent.json`だけが消え、`.lifecycle.json`が残った記録。以前は全経路が`AGENT_RESUME_UNCONFIRMED`で止まり続けた。出口は`core.isTornHibernatedRecord`。次の**全部**がそろう時だけ、席ではない記録として扱う:

1. lifecycleが1つ以上あり、**全て**`hibernated`でこのsocket。
2. `.agent.json`と`.resume-attempt.json`が無い。
3. `active-launch`が無いか、読める（壊れていれば`readAgentGeneration`が投げ、確かめられない）。
4. nativeの一覧が`known`で、同名の端末が無い（`nativeKnownAbsent`。unknownは不在ではない）。

| 状態 | 事象 | 次の状態 |
| --- | --- | --- |
| 壊れた休止記録 | `pty_observe`/`isAgentSession` | 席なし（false） |
| 壊れた休止記録 | `pty_send`/dispatch | `AGENT_SESSION_REQUIRED`（未送信。呼び手は同名で新規起動） |
| 壊れた休止記録 | `pty_close`（send lock下で再確認） | 記録を片付け、`outcome: closed`。次の呼出は`already_closed` |
| 壊れた休止記録 | 放置3日以上（`SAVED_SESSION_GRACE_DAYS`）、`retireSavedAgentSessions` | lockと再確認の下で`cleanupAgentState`。生きた名前・3日未満は触らない |
| 上の条件を1つでも欠く記録（resume attempt、`stopping`、他socket、socket無し、空でないのに読めないlifecycle・active-launch（空の記録は「Records damaged by a power cut」）、同名のnative生存、native一覧unknown） | 全経路 | `AGENT_RESUME_UNCONFIRMED`のまま。retireも対象外 |
