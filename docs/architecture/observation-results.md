> 候補の機能説明。基準初読の記述に、A1–S1の所有者変更を反映した。全fixture/実OSの網羅確認を意味しない。

# 観測・完了・回答の現在構造

## capacity・利用上限・一時失敗・ログイン切れ

既`AgentWaitObservation`にoptional `failure`を加える。harness adapterが実error記録からcategoryを分類し、core/steerの観測、parent-delivery-recordの保存・検証とreceipt/通知まで同じ値を保持する。outcomeとwait CLI exitの既存対応は維持する。provider失敗は`execution:not_started`を発行しない。既tool/assistant記録は`started`、欠測は`unknown`。`terminal`は当該turn記録だけで、`future_effects:unknown`は旧invocationの遅いhook、queue、native自動再試行、別producerを排除する証拠がない意味である。

Codexは既task_complete.errorの種類/固定capacity文言から分類する。boundaryは元wait cursorとその最初の完了turnとの観測相関で、本文受理・未実行の証明ではない。会話自動追跡で読取先が変わればboundary=null。steerは分類を保持しても境界の受理証明へ昇格せずboundary=null。

Claudeは初手/dispatchの入力前、既operation marker v3へ生成したinput_id、元event_cursor/op、vendor会話、transcript cursor/BigInt由来のdevice/inode文字列を必須保存する。保存失敗なら入力前に拒否する。before_sendの親watchがmarker作成より先でも、期限/signal内で出現を待ってから送信前位置を採用する。APIエラーはroot・同sessionの記録だけを読み、最初のuser以後のparent UUID鎖を照合する。後続の別user入力は対応を失効し、tool_resultだけは同じ鎖として追う。正規root user/error鎖が欠ければboundary=null/terminal=false。画面上限だけでも同様。CLIの`error`欄が`rate_limit`のAPIエラー記録は、文面やHTTP状態の有無に依らず`rate_limited`。`error`欄が`authentication_failed`か`apiErrorStatus`が401の記録は`authentication`（0.70.23。実測2.1.310/2.1.319はapiErrorStatus無しで`Login expired · Please run /login`／`Not logged in · Please run /login`）。両方とも無い記録だけ、文の`Please run /login`・`OAuth token revoked`・`Invalid API key`で`authentication`。利用上限の判定が先。利用上限ではStopも走るため、done eventを得た時はStopの時刻までの最後のroot・同session記録を見て、それがAPIエラーのassistant行ならdoneでなくerrorを返す（先にuser行が来たら判定しない。前の番の誤りを持ち出さない）。これはnativeの本文受理/旧producer停止receiptではない。

Stop hookはv3 markerのinput_idをagent_doneへ保持し、bound waiterは成功eventも同じIDだけを読む。markerが次の入力へ変われば拒否する。hookが記録したIDはその時のAiterm予約との対応で、native turn取消/非波及/将来作用fenceへは使わない。旧v1/v2 markerは互換読取し、旧StopにIDを後付けしない。

`claude-machine` 席では、番の終わりを印の入力の物と数えるのは、印の uuid を host がその番で見た時だけ（[対応](claude-machine-stream.md)）。違う番の Stop は `input_id`・`operation_id` の無い `agent_done` を書き、印を残す。APIエラー・中断の記録と、Stop無しの確定も同じ条件で判定する。束縛した待ちは、自分の印が残る間は違う番の完了を飛ばして待ち続ける。cursorだけの待ちは、同じ `event_cursor` の印から `input_id` を取る。印が消えた・置き換わった・解放された（`input_released`）入力は、自分の `input_reserved` の行が示す会話記録の範囲を読み、自分の完了もその範囲のAPIエラーも無い時だけ `AGENT_WAIT_INPUT_CHANGED` で終わる（[lifecycle-state-ownership](lifecycle-state-ownership.md)「The boundary of a Claude input」）。

限界: `claude-code`（TUI）席は印だけで数えるので、claude が自分で始めた番の Stop が、待っている入力の完了になり得る。新しい呼出元は返りのwait_processをそのまま実行する。remoteも同じinput IDを転送し、親watch/beforeChange/再構築は保存した元IDを保持する。

基準Aiterm ce575ce8。図は [観測と結果](observation-results.svg) / [PNG](observation-results.png)。公開index全文、agent-shared/resolver/screen-observationとwait CLIを初読し、coreの観測・metadata・完了・回答取得の該当本体を辿った。通常5harnessとsteer-follow/interimの全parserも初読し、[vendor詳細](harness-contracts.md)へ分岐を追記した。全fixture照合は未完。

| 問い | 窓口と所有 | 何を返すか / 何を確定しないか |
| --- | --- | --- |
| どの席・起動か | `pty_list` / core.listSessionsResult、metadataとactive pointer | session/launch/harness/vendor ID。MCP入口はidle clock維持も呼ぶ（`maintainAgentIdleClocks`: tmuxで生きている席だけ、全clock ownerを1回のprocess読みで確かめ、ownerの居ない席だけcheckerを起こす。0.70.16。前は休止・閉じた席にも毎回checkerを起こしていた）。単なる一覧表示をfresh操作admissionへ代用しない |
| 今そこにいるか | `pty_observe` → observeSession / observeSessionNative | 正規native一覧→pane PID/dead→process表→launch argvまたはsubtreeからharnessを選択。0件/複数候補/Windows終了追跡はfalse/null/ambiguousを区別する。raw画面/argvを返さない。入力の受付（`assertAgentSendHarness`）と起動・復帰の準備（`prepareAgentInput`）だけは、process表を読めない（`ProcessProbeError`、例: ENOBUFS・Windowsの15秒超過。POSIXの`ps`には時間の上限が無く、遅いだけでは読めない扱いにならない）時に例外でなく`unknown` / `native_pane_process_unresolved`・harness_alive null として読み、送信を止めない（死亡と確かめた時だけ断る。b740c850）。`pty_observe`・休止の確かめ・managed seat turnは従来どおり。`pty_observe`は専用のworker threadで読み、読みの前後で同じ起動かを確かめる（[main-thread-waits.md](main-thread-waits.md)） |
| 何をしているか | observeNativeSession → agentPaneObservation → harness parser | busy/idle/blocked/unknownとreason。stopped processもblocked。画面のidleだけでturn完了や本人性を確定しない |
| 前回との差 | activity cursor → decodeActivityCursor | sessionとpane出生identityが一致する時だけoutput digest/CPU差分を返す。processが消えた差分はcomplete=false。初回・作り直したpaneはnull。起動控えの親/argv shapeで既存足場の立て直しを除く |
| 子の作業が終わったか | `agent_wait` / `aiterm-wait` → observeAgentDone | 固定launch/cursor/operation/input_ref/input_idからdone/running/timeout/closed/rate_limited/error/not_taken（`aiterm.agent-wait-result.v1`）。`agent_wait`は既存stdio MCP接続上で単一席を`wait_ms`（0〜600000ms、既定30000ms、0は即時照会）待ち、TUI・machine席およびremote（専用`wait` warm lane）の両方を扱う。終了観測と成功/本文は別。CLI exitはこのoutcomeの射影 |
| 完了した番の回答も同じ呼びで欲しい | `agent_wait` opt-in `include_answer: true`（0.70.180。既定false/省略は出力が従来と完全に同じ） | `outcome === "done"` の時だけ `core.readAgentTranscriptResult(session_id, {operation_id, input_id, steer_id: input_ref, completion: receipt})` を一度読み、receiptへ `answer`（transcriptの `text`）と `answer_empty`（空回答の時だけtrue）を足す。done以外（timeout/running/closed/rate_limited/error/not_taken）は読まず `answer` を出さない。読めない・投げた時もdone receiptは落とさず `outcome:"done"` のまま `answer: null` + `answer_error: <message>`。別端末は引数をそのまま現地へ中継するので、現地の版が回答を付ける。 |
| 本文はどれか | `pty_read(agent_transcript:true)` → readAgentTranscriptResult | 同session/launchのdoneとturn/operationを照合してharnessごとの記録から本文を回収。空の本文はtext=""/answer_empty=true、取得不能は例外。旧回答を新完了へ流用しない。Claudeは`input_id`（dispatch receiptの値）でその入力のagent_doneへ束縛でき、後の番のactive markerでは拒否しない |
| 画面や通常PTY出力は何か | `pty_read` → readOutput / waitCompletion | screen snapshotまたはlogの増分。offsetは読取側state。rangeはoffsetを進めず、UTF-8の端を調整、巨大fullは上限。terminalのsentinel/until/静止はagent turn完了とは別 |
| BellTeamの途中表示 | `aiterm/caller` metadata → interimWordsMeta（`pty_observe`、machine席は観測なしの `stream_read` も） | 差込追跡・合間の言葉を専用_metaに載せる（席の番は0.70.119で `seat_turns` の_metaを外し、`pty_list` の `include` だけ）。対応しないcallerへ付けない。欠測/不正fromはerror射影で、最後の別turnの言葉を代用しない |

## aiterm-wait failure envelope

Data flow: `aiterm-wait argv` → parseArgs → observeAgentDone → outcome JSON + exit code (OUTCOME_EXIT_CODES). When the wait cannot answer at all (an exception, not an outcome), `main().catch` emits one line `{ok:false, code:"AITERM_WAIT_FAILED", message, failure}` and exits 1. The Grok rate-limit envelope (`AGENT_RATE_LIMITED`, exit 6) is unchanged. `agent_wait` outcomes are unchanged.

`failure` = `{kind, probe, code, signal}` (BellTeam contract, fixed with エレグ; do not rename). All four keys are always present, null when not used. Values are closed tokens only; never message text, path, argv, prompt or transcript.

| kind | thrown by | probe / code / signal |
| --- | --- | --- |
| `process_probe` | ProcessProbeError (process table read) | probe from `processFailure.probe` (e.g. table, identity); code in ETIMEDOUT/ENOBUFS/EAGAIN/ENOENT/EACCES/ENOMEM/EMFILE/ENFILE/E2BIG/EPERM, else UNKNOWN; signal name or null |
| `tmux` | PtyDiagnosticError (tmux runtime) | code `timeout` or `output_limit`, other reasons null |
| `metadata` | AgentMetadataError (loadAgentMetadata) | all null |
| `stale_generation` | ExecutionError EXECUTION_STALE_GENERATION | all null |
| `input_invalid` | AgentWaitInputError or bad CLI arguments | all null |
| `input_changed` | AgentWaitInputChangedError: the bound input's marker is gone, replaced or released, it has no completion of its own and no API error in its own part of the transcript ([boundary](lifecycle-state-ownership.md)) | all null |
| `other` | anything else | code = the error's own string `code` when it is `E[A-Z0-9_]{2,63}` or `UNKNOWN` (e.g. ENOENT, ERR_STRING_TOO_LONG, EXECUTION_BUSY), else null; never message text |

## metadataと本人性

agent-sharedがstate root・per-launch path・generation pointer・共通型を所有し、agent-metadata-reader.loadAgentMetadataがharness別の記録検証を持つ。session名/launch形式、event path、resumed_fromとpointer、hook route、per-launch home、lineage、Claudeのresult/settingsとoperation digest、Grokの認証正本を確認する。Codex/Cursor/Grok homeは保存された絶対pathを使い、現在のMCP環境のhomeへの一致を要求しない。

pointer欠測でmetadataが複数なら拒否、壊れたpointerを最新file選択で補わない。`tryLoadAgentMetadata` は例外をnullへ畳む便宜口なので、strict loaderと同じ意味で図示しない。agent pathの一部はensureStateRootを経るため、観測API全体をfile生成もない純粋関数としない。

hibernatedはlifecycle/recipe、native不在、metadata不変を再確認した場合だけ返す。stopping/resuming/failed/unknownとnative衝突はunknownのまま。古いpaneのactivity cursorを休止後の差分へ使わない。

## Windows: the CLI has exited

Port: `pty_observe` (`pane_alive`, `harness_alive`, `state`, `reason`). Owner: `core.observeSessionNative`. The launcher is the pane's own PowerShell; its `finally` writes the launch ID to `<metadata>.launch-exited` once the CLI command returns. Every Windows launch and resume writes it, with the same rule for each harness. Cursor's launcher (`cursor-agent.cmd` → PowerShell → `node.exe`) waits for the CLI. "CLI found" means found below the pane process: after `cmd.exe` is gone, a surviving `node.exe` is no longer below the pane, so the answer is `dead` / `harness_exited` (the pane is back at its shell). Cursor is found by its launcher path or by its own `cursor-agent\versions\<ver>\node.exe`.

### Function diagram: CLI exit

```mermaid
flowchart LR
  launch["agent_launch / resume\nsets windows_launch_exit_tracked"] --> line["windowsAgentLaunchLine\ntry: CLI / finally: write exit record"]
  observe["pty_observe\nobserveSessionNative"] --> select["selectHarnessProcesses"]
  select -- none found --> absent["absentHarnessAlive"]
  select -- found --> alive["harness_alive true"]
  absent --> answer["false: dead / harness_exited\nnull: unknown"]
  close["pty_close / killAll"] --> remove["remove exit record"]
```

### Data flow: CLI exit

```mermaid
flowchart LR
  L[launch] -->|flag| M[(per-launch metadata)]
  L -->|command| P[pane PowerShell]
  P -->|launch ID after CLI returns| E[(metadata.launch-exited)]
  M --> O[pty_observe]
  E --> O
  T[(process table)] --> O
  O -->|harness_alive, state, reason| C[caller, e.g. BellTeam]
```

### Seat states: CLI exit

```mermaid
stateDiagram-v2
  [*] --> Unconfirmed: launch or resume (new launch ID, no record)
  Unconfirmed: unknown / harness_start_unconfirmed (null)
  Running: screen state (true)
  Exited: dead / harness_exited (false)
  PaneDead: dead / pane_dead
  Unconfirmed --> Running: CLI found
  Unconfirmed --> Exited: CLI not found, record holds this launch ID
  Unconfirmed --> Unconfirmed: CLI not found, record missing or different
  Running --> Exited: CLI not found, record holds this launch ID
  Running --> Unconfirmed: CLI not found, record missing or different
  Running --> Running: CLI found (wins over the record)
  Exited --> Running: CLI found
  Exited --> Unconfirmed: record missing or different
  Unconfirmed --> PaneDead: pane dead
  Running --> PaneDead: pane dead
  Exited --> PaneDead: pane dead
  Unconfirmed --> [*]: close (record removed)
  Running --> [*]: close (record removed)
  Exited --> [*]: close (record removed)
  PaneDead --> [*]: close (record removed)
```

The record is a file, so a restart of the Aiterm process reads the same state. A resume is a new launch ID with its own record. A seat launched without the record keeps its earlier answer: Cursor `unknown` / `harness_process_unresolved`, the others `dead` / `harness_exited`.

Other answers of `pty_observe`: more than one candidate is `harness_process_ambiguous` with `harness_alive:true`. A readable process table without the pane process is `unknown` / `native_pane_process_unresolved`. An unreadable process table is an error; only send admission turns it into that unknown answer.

## 完了を待つ流れ

cursorはdispatch receiptの境界を優先し、Claudeのoperationがあれば0、両方なければwait開始時EOFを使う。Codex/Cursor/Grokは既定routeのvendor transcript、Claude/Antigravity等のevent routeは改行完結イベントを増分走査する。イベントのvendor/session/launch/operationと必要digestを検査し、曖昧vendor IDや容量超過を拒否する。rate limitは過去logでなく現画面またはvendor turn記録で読む。

forkの最初のturn（a533、0.70.99）: Claudeのforkはdispatchの時にfileが無く（transcript cursor 0）、`claude --fork-session` がmainの会話を全部、forkのsessionIdでそのfileの先頭へ写す。そのため、cursor 0から読む時は、dispatchより前の時刻の記録を、このturnの物として読まない（待ちのAPIエラー判定と、合間の言葉の読み取りの両方。時刻はoperation markerの更新時刻、合間の言葉では記録したdispatch時刻（起動時のpromptではseatの作成時刻））。cursorが0でない通常の席は今までどおりbyte位置だけで切る。

timeout=0の一回観測で未完ならrunning、それ以外はtimeout。取消signalはobserverを止め、PTY/子turnを止めない。外部waiterはmetadata binding/送信lockを所有しないが、done/errorを得るとactivityのturn_end追記とidle clock要求を行う。この記録に失敗しても本物の完了resultは保持し、診断だけstderrへ出す。CLI冒頭の「純リーダー」はこの限定付きで読む。

wait CLIはdone0/running5/timeout3/closed4/rate_limited6/error7/not_taken8、自身の失敗1。rate limitをauth欠測から補う旧Grok互換は期待launchなしの場合だけで、現在viewportの陽性証拠を必要とする。exitだけを回答本文や正常終了の証明にはしない。

### Subscription exhaustion evidence

| Provider input | Owner | Public result |
| --- | --- | --- |
| Claude native API-error row with a verified exhaustion code or quota wording | Claude parser and `observeAgentDoneInternal` | Correlate to the dispatched input's transcript chain while its boundary is available. A Stop that consumes the marker before observation keeps the legacy result. The wait reads the transcript from its saved offset in 4 MiB chunks (`LineFollower`), so a wait started again on a turn longer than one JS string still reaches its error rows; while behind it reads on without sleeping, and `timeout=0` answers after the whole backlog. An optional `quota_exhaustion: {source:"claude_transcript"}` marks the terminal result. Use its existing `reset_at` when present. |
| Codex native `task_complete` with `usage_limit_exceeded` | Codex rollout observer | With a receipt cursor and known vendor session and turn, add `quota_exhaustion: {source:"codex_rollout"}`. Existing machine account quota query remains the separately scoped recovery read. |
| Cursor CLI `turn_ended` with captured native exhaustion wording | Cursor transcript observer | With exactly one new user turn after the dispatched cursor and a known native session, add `quota_exhaustion: {source:"cursor_transcript"}` and the existing terminal failure boundary shape. Carry the native `Other Models` group when the error names it. |
| Grok machine ACP `session/prompt` error with xAI's explicit free-usage marker | Shared ACP observer and Grok reply matcher | Match the receipt cursor, launch stream, native session, and host completion's RPC and prompt IDs. Add `quota_exhaustion: {source:"grok_acp",reason:"subscription:free-usage-exhausted"}` and the terminal failure boundary. Keep `outcome:"error"` and `error_kind:"acp_error"`. |
| Antigravity machine ACP (`agy acp`) turn with only the third-party or Individual quota notice and `end_turn` | Shared ACP observer and Antigravity notice matcher | Match the receipt cursor, launch stream, native session, matching `end_turn` JSON-RPC reply ID, zero tool calls/thoughts, and exact whole-turn notice text (`⚠ Third-party quota reached. Please switch to Gemini models or upgrade your subscription to increase your limits.` or `⚠ Individual quota reached. Please upgrade your subscription to increase your limits.`, each with optional `Resets in <duration>.`). Return `outcome:"rate_limited"`, sanitized `rate_limit`, computed `reset_at` (or `null` when duration absent), `quota_exhaustion: {source:"antigravity_acp",group:"third_party",reason:"third_party_quota_reached"}` (Individual: `group:"individual",reason:"individual_quota_reached"`), and the terminal failure boundary. Quoted notices, generic 429/ACP errors, and Gemini allowance are excluded. |
| Grok CLI, Cursor machine, Gemini allowance, and other ACP failures | Existing harness observers | Existing outcomes remain available. An ACP throttle code, context usage, or a pane alone supplies no subscription evidence. |

Data flow: public command receipt and expected launch → wait observer → scoped vendor terminal record → optional exhaustion on the existing wait JSON → Execution's saved account and selection for that launch. Use the cursor from an ordinary dispatch. When a receipt provides only a cursor, the caller needs one outstanding input on the launch for dispatch attribution. The result authorizes no replay. Recovery uses a vendor reset or a separately verified availability read for the original account and applicable meter. Aiterm does not infer that account or model group from mutable seat configuration. Screen-only matches and ordinary throttling retain their existing public outcomes.

### Claude answer bound to one input (Kiro request, 2026-11-08)

`pty_read(agent_transcript:true, input_id)` binds the read to the Claude input that `pty_send` returned in its dispatch receipt. Unbound reads mean "latest turn of the seat", so the next input (its active marker, or its overwrite of the single per-launch `claude-result.json`) breaks a read that started after the earlier turn ended.

| Step | Owner | Result |
| --- | --- | --- |
| Validate | index pty_read schema → readAgentTranscriptResult | `input_id` is 32 lowercase hex, Claude session only, not with `operation_id`; otherwise argument error |
| Select | latestAgentDoneEvent(meta, null, inputId) | newest agent_done in the event tail whose `input_id` matches. The active operation marker is not consulted: a later turn does not own this read |
| None yet | readAgentTranscriptResult | `AITERM_TRANSCRIPT_INPUT_PENDING` (retry later; nothing is resent) |
| Read | harnesses/claude.readClaudeResultText | result file must match that event's digest/bytes; a later turn already written → `AITERM_TRANSCRIPT_INPUT_REPLACED` (terminal for this input, no older copy kept) |
| Return | unchanged `aiterm.pty-read-result.v1` structuredContent | same text / answer_empty / correlation fields as the unbound read |

### Claude & ACP machine answer bound to one steer (Kiro request, 2026-11-19; ACP machine extension 2026-12-03)

`pty_read(agent_transcript:true, input_ref)` (0.70.107: the argument `steer_id` is gone; 0.70.105-0.70.106 took both under one meaning) reads the answer of the turn that a `pty_send` steer (_meta `aiterm/steer`) started, when `aiterm-wait --steer` ended with placement `next_turn`. Under a flood the next steered message has already started another turn, so the unbound read answered `TRANSCRIPT_TURN_ACTIVE` (Claude) or mismatched `turn_id` (ACP machine) and the seat's answer never reached the chat.

For ACP machine seats (`antigravity-machine`, `cursor-machine`, `grok-machine`), `steerRunningTurn` generates `prompt_id`, passes it as `uuid` on the `user` line, and stores it in `SteerEntry.prompt_id`. `antigravity-machine` and `cursor-machine` send a steer at once as another `session/prompt`; `grok-machine` queues it and runs it as its own turn. A `prompt_completed` that absorbed earlier prompts lists them in `superseded_prompt_ids` in dispatch order, and `observeSteerDone` matches the steer's `prompt_id` against that list or the completion's own id: it reports `placement: "next_turn"` when the id is the one that started the turn (`superseded_prompt_ids[0]`, or the completion's id when nothing was absorbed) and `"same_turn"` otherwise. With `next_turn`, `turn_id` is the completion's id and `pty_read(agent_transcript:true, input_ref)` reads that turn's text via `acpMachineTranscriptText(meta, turnId)`.

| Step | Owner | Result |
| --- | --- | --- |
| Validate | index pty_read schema → readAgentTranscriptResult | `input_ref` is 16 lowercase hex, Claude or ACP machine session, not with `operation_id` / `input_id`; otherwise argument error |
| Find | steer-follow.readSteerEntry | no ledger entry → `STEER_NOT_FOUND` |
| Follow | steer-follow.observeSteerDone (timeout 0, reads the whole backlog) | same words and rules as `aiterm-wait --steer`; Claude does not consult the active operation marker; ACP machine matches `entry.prompt_id` in the ACP stream |
| Not an answer | readAgentTranscriptResult | `same_turn` → `AITERM_TRANSCRIPT_STEER_SAME_TURN`; `not_taken` → `AITERM_TRANSCRIPT_STEER_NOT_TAKEN`; turn error → `AITERM_TRANSCRIPT_STEER_TURN_FAILED` |
| None yet | readAgentTranscriptResult | running / rate limit hold → `AITERM_TRANSCRIPT_INPUT_PENDING` |
| Read | harnesses/claude.readClaudeResultText / harnesses/acp-seat.acpMachineTranscriptText | Claude: the Stop event that ended the steered turn (else `AITERM_TRANSCRIPT_INPUT_REPLACED`). ACP machine: the exact `prompt_id` turn text from the ACP stream |

The remote and terminals routes forward `pty_read` unchanged, so the field reaches the seat's own Aiterm. A remote Aiterm older than this version drops the unknown field and answers as an unbound read.

Existing transcript read errors carry a code token first, rendered by the MCP error path as `aiterm: <CODE>: <text>`: `TRANSCRIPT_TURN_ACTIVE` (active Claude marker on an unbound read), `TRANSCRIPT_UNAVAILABLE`, `TRANSCRIPT_NOT_FOUND`, `TRANSCRIPT_RESULT_MISMATCH`. Callers match the token, not the text. Per-input result retention is not added: one result file per launch stays the storage contract, and INPUT_REPLACED is the named exit when it has moved on.

回答回収はtimeout後も本文を再送せず行える。Claudeのactive operation markerがあればStop公開とmarker消去の短い待ちを経てもactiveなら拒否する。harness sessionの後着bindingを回収側が保存する一方、完了waiterはbindingを書かない。`completion`付き内部回収はdone/session/launch、必要なturn/operationとの一致を確認し、置換は拒否する。raw=trueで親配送は縮約を避ける。人向けdisplayの空回答通知やメタと、機械向けtextを混同しない。

screen-observationはsample/sleep/clockを引数で受け、native入力を持たない。ready連続観測、settled-turnによる短縮、起動echoだけの場合の初回描画待ち、既知modal、submit residueの有界観測を所有する。0.63.15の通常readyは連続11観測、または2回以上の連続idleで最初と最後の観測完了が5秒以上離れていれば成立する。速い観測は従来の500ms×10間隔、遅い観測は同じ安定期間を2〜3回で確認する。最初の観測自身の所要時間は期間へ入れず、non-idleとsettled取消で起点を数え直す。既存のsettled2回/100ms短縮と各期限は保持。residue=falseは「残存未観測」、submit成功ではない。done後の画面settleも描画安定の観測で、turn完了の起点ではない。

### 0.63.15 readiness function map and state/data flow

`core.waitAgentTuiReady` / `waitAgentTuiReadyByKind` -> supplied native screen sample + monotonic clock -> `waitAgentTuiReadyImpl`. It owns only counters/time, never input or native metadata. `readyStreak=0` -> first idle completes -> capture readySince; next consecutive idle -> existing sample-count rule OR >=2 observations spanning `(stableSamples-1)*pollMs`; established-settled path retains2samples/100ms. Non-idle resets both count and origin, known modal returnsblocked, settled true-to-false starts again at current sample. Positive deadline is rechecked after synchronous screen/transcript reads before ready/steer can authorize the next core step. Expiry returnsfalse; startup-echo extension retains its existing ceiling. There is no edge from expiry to a longer stabilization budget or from an unknown frame to input. The next native admission still checks current generation/harness before paste and Enter.

This changes the sampling contract, not the RPC deadline: slow observations produce fewer samples within the same stabilization duration and do not extend the wait beyond its existing deadline. Sparse positive frames cannot exclude an unobserved intermediate redraw. MCP cancellation is not a certificate that native input was stopped; a timed-out invocation remains unknown and must not be replayed.

## 未確認

MCP createAitermServerはschema・親配送・remote wrapper・typed error変換を所有し、importだけではstdio/diagnostics/reporterを起動しない。mainは既定factoryを起動し、private execution factoryを渡さない。private実装が存在することと、通常製品の経路で有効なことを分ける。oncloseは親配送managerのcloseを呼び、native席を一律closeしない。

通常PTYのwaitCompletion内部、reducer/RTK、private executionも後続初読を完了した。全caller/test/fixture独立照合は未確認。実装初読と公開schema読了を全caller/全fixtureの確認とはしていない。Windows73failの原因は未確定のまま。

## FactoryのPTY readiness

`diagnostics {}`は既factory v1と親hookの2textを維持する。同toolの`format:"v2"`は第1textをfactory v2にし、PTYの固定`reason_code`を追加する。tmux-runtimeが選択binary/同socketのread-only一覧と依存解決を共通5000msのsubprocess予算/1MiB上限で実行、coreが成功・厳密不在・依存/権限/期限/信号/出力過大/未知を射影する。stdout/exit1/選択SOCKの完全一致が揃ったcoldだけnot_applicable。広いfailed-to-connectや他socket/相反stdoutを不在扱いしない。native書込・PTY作成・認証/AI無し、OSの同期syscallやschedulingのhard realtime保証はしない。legacy非診断nativeの期限/返却は維持。


## A-1 managed observation spans (Root/Kiro15:24, 2026-11-07)

This section supersedes Codex-only seat activity. Public seat-turns.v1 retains row and six running keys. Codex tracking remains unchanged. Other four use an opaque Aiterm-managed observed parent-work-span ID and the captured start of the observed span, with event_cursor/interim_from/wait_process explicitly null. This is not a vendor-native UUID or historical native birth.

| Function | Ownership/effect |
| --- | --- |
| `core.readSeatTurns` | Existing caller opt-in. The read itself stays synchronous but runs on the server's one persistent seat-turns worker thread (`seat-turns-worker.ts` `readSeatTurnsOffLoop`, 0.70.43): created on the first marked pty_list only, unref'd, env shared with the process, the same `core.readSeatTurns`; the span lock owner is the process identity, which the worker shares. Before 0.70.43 it blocked the server's event loop (production 82 rows = 2.4 s every 5 s poll, so every other call such as BellTeam's goal list waited). A lost worker (error/exit) answers its pending reads with the synchronous read and the next call starts a new worker. Codex tracking maps live in the worker; Codex unchanged; other four invoke current native observation. Dormant behavior retained: a hibernated seat is answered by the dormant checks `observeSession` uses, with its native absence taken from the call's one session listing (idle only when absent, resume confirmed and the metadata unchanged on a recheck after the listing), so the read's session listings do not grow with hibernated seats. Codex fresh launch (0.70.16): Codex writes no rollout before its first input, so `codexSeatTurn` reads null; `freshCodexSeatTurn` answers idle only when `steer-follow.codexSeatAwaitingRollout` (unbound launch, last look found no rollout), the activity record is tracked with no `input` (Aiterm records every input it types, prompt launch included), and `observeSession` reads the pane idle. Any recorded input leaves the rollout as the only source (null until it exists). Per-seat existence checks (`observeSession`, `observeSessionNative`, auth/parent reads) use `nativeSessionExists`: the same tmux listing and failures as pty_list, names only, so one seat no longer loads every seat's metadata (0.70.25; before, cost grew with seats squared: 10-27 s for ~140 members on production). |
| `core.readManagedSeatTurn` | Existing single-worker/process/native selection, current visible frame with no scrollback, and matching post-read generation/birth. Reject failed/over15s reads, stopped/ambiguous/dead workers. Use the managed-span owner-token mutex only for identity transition serialization; a lock held by another live reader yields `SPAN_HELD`, and `readSeatTurns` lists that seat in `unread` with no row (0.70.10; before, a null turn), dead owner uses existing reap. Protects span identity from concurrent overwrite; owner release/dead-owner reap exits contention. No input is sent and no settings change. When that look only started the settle clock (`managed-seat-turn.managedSpanSettling`: the first ready frame after a span), it pauses `MANAGED_SPAN_SETTLE_MS` + 50 ms on the worker and looks once more in the same read, so a caller polling every ~10 s sees running → idle with no unknown read between (a41, 0.70.50). |
| `core.readManagedSeatTurn` ACP machine seats (0.70.179) | `isAcpMachineSeat` seats (`antigravity-machine`, `cursor-machine`, `grok-machine`) have no TUI transcript or `.antigravity-session.json`. Conversation identity (`managedSeatConversation`) = `acp-machine-state.json` `session_id`; it must equal `meta.vendor_session_id` when that is set, and a missing `session_id` or a mismatch reads `turn: null` (fail closed). Terminal identity (`managedSeatTerminal`) = the launch's `acp-stream.jsonl` plus `latestAcpCompletion(meta)` kept whole (durable `at` and `turn_id`, so distinct turns hash distinctly); the TUI `parseAgentDoneEvent` tail re-scan is skipped. Pane evidence is the existing `acp-machine-state` observer marker (`idle` = `ready_machine`). Before 0.70.179 an idle ACP seat read `turn: null` and BellTeam `currentWork.state` stayed `unknown`. |
| `agent-screen-observation.parentPaneEvidence` | Reuse native harness parser and constrain to actual composer/progress/footer. Queue/preprompt spinner/quoted output are not occupancy. Current parent busy/attached wait always wins over old completion. A claude-machine seat has no composer: its observer screen is the one `[aiterm-machine] state=...` line (`claude-machine-stream.claudeMachineObserverScreen`), read first by `claudeMachineMarker`: `busy` is `busy`, `idle` is `ready_machine` (0.70.120, a532b2y: the state line, not a Stop, ends the span, because the Stop hook's agent_done can land before the turn's result: a read between the two opened a span on the same terminal that no later Stop ended, and the seat read `turn: null` for good; before, `ready`, settled only by a new terminal like a TUI seat), `blocked`/`starting`/`exited` are `unknown` (a474, before: always `unknown`, so `turns.read` of a machine seat had no turn). Claude: an idle block that starts with `⏺ Compacted while idle` is `ready_compacted` (0.70.10). Antigravity: a ready composer over a footer counting `N task(s)` (N ≥ 1) is `ready_background`: agy holds its Stop while a background task runs, reruns the model when it ends and only then sends Stop, but the visible turn is over and only the task works, which `own_work.background_tasks` counts (a68, 0.70.55; 0.70.47-0.70.54 read it `busy`, so the seat's reason was always the turn, Centi train W). A spinner over an `esc to cancel` footer stays `busy` whatever the count. That rerun shows a `Loading...` spinner over an `esc to cancel` footer, a command in the turn a `Running command...` spinner: any spinner line ending in `...` over an `esc to cancel` footer is `busy` (both needed; `harnesses/antigravity.antigravityPaneObservation` reads the same). |
| `managed-seat-turn.observeManagedSpan` | Atomic0600 per-launch `.seat-span.d/span.json`, original pane/worker birth/current conversation binding. Persist immutable ID/start only on positive live work, not inputs. No periodic active writes. Persistence is identity bookkeeping, never freshness. |
| Terminal/recovery | Positive native root completion corroborated by settled whole-parent ready ends span. First ready sample is not terminal; confirm on a later valid read. A launch binding that has recorded neither a span nor a terminal (fresh seat, nothing ever busy) settles ready, or Claude `ready_no_completion`, the same way to idle with no terminal; once a span or terminal was recorded, an unreadable terminal stays null. Busy continuation/Stop veto/child completion does not end span. Claude idle compaction shows a busy spinner and sends no Stop: its `ready_compacted` notice, settled like ready, ends the span without a new terminal (0.70.10; before, the span stayed open and every read was null until the next real turn). A claude-machine `ready_machine`, settled the same way, ends the span without a new Stop (0.70.120). Antigravity's `ready_background`, settled the same way, ends the span without a Stop; the rerun after the task opens a new span that needs its own Stop (0.70.55). Unknown/failed read yields null and retains identity only. Restart reconciles stored binding with fresh live evidence; corrupt state stays null until a positively settled idle boundary can reset it. Changed binding captures a new observed span without borrowing old identity. |
| `core.cleanupAgentState` | Existing logical close removes new per-launch identity file; native runtime/global/vendor files unaffected. |

DFD: existing pty_list metadata -> seat-turns worker thread -> readSeatTurns -> Codex existing tracking OR original live pane/worker -> current visible frame -> harness parent evidence + existing root completion -> post-read same generation/birth/freshness -> managed span identity -> six-key running / positive idle / raw null -> unchanged seat-turns.v1 -> Kiro all-five CurrentWork. Legacy wait remains Codex-only.

State transitions: no span + positive busy => capture ID/start; fresh binding (no span, no terminal, no current terminal) + settled ready or Claude ready_no_completion => idle; active + fresh busy/attached wait => retain; active + ambiguous => raw null with identity retained; active + native terminal plus repeated settled ready => retire and idle; idle + positive busy => new ID/start. Late/child terminal while busy => retain. Invalid binding => no old identity; missing observations never become terminals. A silent wait without a distinguishable native occupancy cue stays unavailable; detached child is not parent proof. An observed span does not certify invisible native transitions between polls.

Affected checks: four live-frame branches, queue/hook/output false positives, long unchanged wait and absorbed steer, positive terminal/late child/Stop veto, identity persistence/restart/current generation, loss/corruption/concurrent capture, six keys/null tracking. Build/new fixtures only; no old successful suites or native/probe/AI launch. Source candidate is not real-host latency or3OS acceptance.


### Process reads of one seat-turns read

Applies to the four managed harnesses in the A-1 table. One `readSeatTurns` call starts the whole process table at most once, plus once for each seat whose pane the table does not show.

#### Function diagram: seat-turns process reads

```mermaid
flowchart LR
turns["core.readSeatTurns"] --> table["process-runtime<br/>readRuntimeProcesses (once per call)"]
turns --> seat["core.readManagedSeatTurn"]
seat --> span["managed-seat-turn.withManagedSpan"]
span --> own["own identity<br/>readProcessIdentities (once per process)"]
seat --> before["core.observeSessionNative"]
before --> pane["core.readPaneProcess (tmux)"]
seat --> after["core.readPaneProcess (tmux)"]
seat --> states["process-runtime.readProcessStates<br/>pane and harness only"]
```

#### Data flow: seat-turns process reads

```mermaid
flowchart LR
T[(process table)] --> S[rows held for the call] --> B[pane and harness identity before the capture]
P[("Linux /proc/pid/stat, /proc/stat<br/>elsewhere ps or Windows, two pids")] --> A[still the same process, stopped]
B --> A
A --> R[turn or null]
```

#### States: one seat inside a seat-turns read

| state | event | next |
|---|---|---|
| table not read | the first seat needs it | table read, or table failed (kept for the whole call) |
| before | pane pid not in the shared table | read a table for this seat alone |
| before | table failed; pane or harness missing, ambiguous or stopped | turn null |
| before | pane and harness found | capture |
| after capture | pane gone, dead or another pid; either process ended, replaced or zombie; harness stopped; the two-pid read failed | turn null |
| after capture | both processes unchanged | span observation (A-1) |

Every state ends inside the call; nothing is saved, so a restart reads again. `started_identity` stays the `ps lstart` text. On Linux, `/proc` only confirms that text; when it cannot (unreadable, or the formatted time differs), `ps -p` answers.


## A-1b start position and terminal seats (Kiro, 2026-11-10)

Supersedes the null `interim_from` above for Claude and Grok rows. Other fields and rules of A-1 stay.

| Function | Ownership/effect |
| --- | --- |
| `core.managedSpanStart` | Claude/Grok only: `interimFromToken(interimFromNow(meta, agentCompletionCursor(meta)))`, the same token grammar as steer (`v1:<c>:b:<byte>` Claude, `v1:<c>:u:<users>` Grok). Cursor rewrites its transcript tail at turn start and Antigravity has no word reader: null. A read failure is null. |
| `managed-seat-turn.observeManagedSpan` | Each positive settled idle stores `settled_from` = start position of the binding's next span (written only when it changed). A new span copies it to `span.interim_from`; a binding never seen settled idle, or a changed binding, gets null. A running row returns the stored value unchanged on every read. event_cursor and wait_process stay null. |
| `index` pty_list `include` (0.70.108, a532b2 stage 3) | `pty_list({include: ["turn", "own_work"]})`: a plain argument, no caller mark and no `_meta` name. Every local agent seat row of `sessions[]` gains, when asked, `turn` and/or `own_work`. `turn` = `{state: "running", turn_id, started_at, event_cursor, interim_from, wait_process}` \| `{state: "idle"}` \| `null` (not readable now, or another reader holds the seat's span: the old `unread`); it is the same read as `seat_turns` (`core.readSeatTurns`, once per call even when the `seat_turns` meta is also asked). `wait_process` (0.70.118, a532b2z: BellTeam builds its seat list from `sessions[]` before `seat_turns` goes) is the `seat_turns` row's value: `{executable, args, windows_start_process_argument_list}` of the local wait command for a running turn with a cursor (Codex), `null` for a managed turn (no cursor); it names the local Node and path, so a relayed terminal row needs the caller's own ssh wait (`relayedTurnWaiter`). `own_work` = the `seat_turns` row's own_work: `{processes, excluded, child_results, exclusions_digest, oldest, tasks, task}` (nulls = no statement), matched against the request `_meta["aiterm/own_work_exclusions"]` when sent (the caller's filter, input only). Rows of plain terminals and a call without `include` are unchanged (not computed: the default `pty_list` stays cheap for callers that poll it for versions). A terminal's rows come through the same call with the generic `remote`; a terminal older than 0.70.108 ignores `include` (no `turn`/`own_work` in its rows: the caller reads that as not returned) |
| `index.seatTurnsMeta` (pty_list, caller opt-in) | **Removed in 0.70.119 (a532b2z).** It gave the caller-marked `pty_list` the `_meta["aiterm/seat_turns"]` list (local seats plus one relayed `pty_list` per bound terminal, `unread`, `route_since`, a rebuilt `turn.wait_process`). BellTeam now builds its seat view from `sessions[]` (`include: ["turn", "own_work"]`, a running `turn` with `wait_process` since 0.70.118) and gets `route_since` from `forward_status` / `ensure_forward` `ready_at` (Kiro, Tronie's ruling 2026-11-27, shadow 0 differences). A `pty_list` marked with `aiterm/caller` now answers like an unmarked one; a terminal is asked for its own seats directly (R-calls), never through a relayed `pty_list`. `core.readSeatTurns` stays as the one read behind `include`. |
| `background-tasks.claudeBackgroundTasks` (0.70.52, a68) | Input: Claude seat metadata. Reads the seat's transcript (`claudeSessionTranscriptPath`) incrementally (per-file offset kept by the long-lived reader; a new inode or a shrink starts over). A task opens at a `toolUseResult` with `isAsync:true` + `agentId` (Agent tool in the background, in-process: no child process) or with `backgroundTaskId` (Bash `run_in_background`); it closes at any later row carrying `<task-id>ID</task-id>` (Claude's `<task-notification>`, completed/failed/killed) or a stop tool's result naming it (`shell_id`/`task_id`). Tasks opened before this launch's `created_at` belonged to an earlier process and are not counted. Output `{count, oldest}`; null when the transcript cannot be read. Used by `seatOwnWork` (`own_work.tasks`/`task`), `observeNativeSession` (`activity.background_tasks`) and, through it, the idle clock and explicit hibernate: `decideIdleSeat` returns `background_work_or_unknown` when `background_tasks > 0` (null does not hold the seat), so `pty_close {hibernate}` answers AGENT_BUSY. shortcut: an agent resumed with SendMessage after its notification is not reopened (no launch row); read its later notification if that matters. |
| `background-tasks.grokBackgroundTasks` (0.70.53, a68) | Input: Grok seat metadata. Reads the seat session's `updates.jsonl` (`grokSessionDirectory`) incrementally like the Claude reader. Grok 1.0.77 writes timestamped session updates: `subagent_spawned` {subagent_id, description} opens an agent task, `subagent_finished` closes it; `task_backgrounded` {task_id, command} opens a shell task, `task_completed` {task_snapshot.task_id} closes it; a `background_tasks` snapshot opens each `status: running` task (kind bash -> shell, subagent -> agent, else other; since = its `started_at`) and closes any other status. A closed task is never reopened. Same launch filter (`created_at`) and output as the Claude reader; null when the file cannot be read. |
| `background-tasks.codexBackgroundTasks` (0.70.53, a68) | Input: Codex seat metadata. Root thread = `codexRolloutSessionId(meta, codexRootTranscript(meta))`. Lists rollouts under `CODEX_HOME/sessions/YYYY/MM/DD` (UTC days from the launch day -1 to today +1) whose UUIDv7 name is at or after the launch's `created_at`; per file (cached, incremental) reads the first row `session_meta`: a subagent of this seat has `thread_source: "subagent"` and `session_id` = the root thread (nested subagents share it); then counts `event_msg` `task_started` against `task_complete`/`turn_aborted`. A subagent with more starts than ends is one agent task (label = last segment of `agent_path`, since = its last `task_started`). An idle subagent between turns is not counted. null until the seat's root thread is known. |
| `background-tasks.antigravityBackgroundTasks` (0.70.54, a68) | Input: Antigravity seat metadata. Reads the bound conversation's transcript (`antigravityBinding(meta).transcript`, `brain/<conversation>/.system_generated/logs/transcript_full.jsonl`) incrementally. agy 1.5.8+: a `GENERIC`/`RUNNING` step whose content carries a line `Tool is running as a background task with task id: <uuid>/task-<N>` opens a shell task (label = its `Task Description`, since = the step's `created_at`; `DONE` tool outputs quoting that text do not open tasks); a later message with `Task id "<ID>" finished`, `Task id "<ID>" was canceled` (or `Task "<ID>" cancelled.`), a one-shot `Timer:` delivery from `sender=<ID>`, or a server-restart stop notice (`All your subagents and background tasks have been stopped due to server restart.`) closes it. One-shot `Timer: <duration>` tasks also expire after `since + duration + 15s` so `TimerCondition` silent early cancellations cannot stay open. Same launch filter and output as the other readers; null without a binding. agy also holds its turn open while such a task runs (parentPaneEvidence footer rule), so this count mainly names the task. |
| `core.ownExecProcesses` (0.70.44, a47, ADR 0141) | Input: harness kind, the resolved harness process (`selectHarnessProcesses`), one process table. Walks down from the harness through the harness itself (executable name matching `AGENT_COMMAND_PATTERNS[kind]`, or a non-shell child whose arguments carry the launch id, e.g. Codex's native binary under its npm shim) and the harness's sandbox wrappers; a shell child matching `AGENT_EXEC_SHELLS[kind]` (the harness's exec shell shape per OS, table in ADR 0141), or any child of a Codex tool host (`codex-code-mode-host`, Windows `codex-command-runner-<ver>`), or (0.70.46, a56) a non-shell Codex child that is a session leader (a lone command its `-c` shell replaced itself with; Codex starts each exec with `setsid`, MCP servers and hooks stay in the seat's session), or (a41-agy) any Antigravity child that is a session leader (agy runs each command in its own pty session, shell or lone command alike; Windows: its pwsh `$OutputEncoding` shape), is an exec root. Output: each exec root with its whole subtree, excluding Windows OS console/ConPTY host plumbing (`conhost.exe`, `OpenConsole.exe`) both as direct hosted children and inside counted exec subtrees so resident tool hosts and active shells never attribute console plumbing as own work. MCP servers, hooks, relays, helpers and Aiterm's own probes are not exec roots, so they and everything below them are never counted. Read-only; no metadata. Used by `observeNativeSession` (`activity.post_startup_process_count` = its length; the field name is kept for callers) and by `seatOwnWork`. The idle clock and explicit hibernate read that count (`agent-idle.decideIdleSeat` `background_work_or_unknown`). The startup snapshot (`startup_processes`, `startup_process_shapes`) is no longer written or read for counting; old metadata that carries it stays valid. |
| `pty_list` own_work (0.70.42, a41; the `seat_turns` meta path ended in 0.70.119, `include: ["own_work"]` since 0.70.108) | The request `_meta` may carry `aiterm/own_work_exclusions` (`{digest, entries}`; entries `{id, kind:"process", exe, args, sessions}` or `{id, kind:"child", harness, session|null, sessions}`; up to 256, digest up to 128 chars). Each agent row then gets `own_work: {processes, excluded, child_results, exclusions_digest, oldest}` beside `turn` (never inside). One process-table read per call (`readRuntimeProcessesShared`) and one pane listing; per seat the processes of `ownExecProcesses` (0.70.44, a47, ADR 0141: only the subtrees of the harness's own command-execution shells; the same set pty_observe counts as `post_startup_process_count`). A process entry matches when `exe` is equal and its `args` is a prefix of the descriptor's `args`; the match, its descendants and its post-startup ancestors are `excluded`, the rest are `processes`. Descriptor (`processDescriptor`, computed on the machine where the process runs; raw argv never leaves it): exe = basename of argv[0] without .exe/.cmd (lower-case on Windows); args = first 2 arguments not starting with `-`, as basenames; a token over 40 chars or containing `=`, `://` or `@` becomes `…`. argv: Linux `/proc/<pid>/cmdline`; Windows CommandLineToArgvW rules on the table's command line; macOS the `ps` command line split on whitespace (an argument with a space splits). `tasks` / `task` (a68, 0.70.52) = `background-tasks.harnessBackgroundTasks`: the harness's own count of unfinished background tasks of the seat and the one it names (`representativeTask`, 0.70.53: the oldest open agent, or with no agent the oldest shell/other) `{kind: agent|shell|other, label (masked like descriptors, ≤ 40 chars), since}`, or null where Aiterm reads no statement from that harness (Cursor: its agent transcript records a backgrounded Shell call (`block_until_ms: 0`) but no end, so no count is read; its background shells are counted as `processes` by the exec-subtree rule. Grok and Codex from 0.70.53, Antigravity from 0.70.54). 0 for a hibernated seat. `oldest` = descriptor of the oldest counted leaf (a counted process with no counted child: the command, not the shell around it; a41-detail) + ISO start of the oldest counted process (the wait's start), or null. `child_results` = `pendingChildResultsFor` (parent-delivery.md) minus records a child entry names (harness, and session unless null). `exclusions_digest` echoes the request digest; a malformed list is not applied (digest null, excluded 0). `processes` null when the harness is unresolved or ambiguous or the table read failed (no startup baseline is used since 0.70.44); a hibernated seat reads 0. A terminal computes its own rows when it is asked directly. |

DFD: settled idle -> transcript position token -> span.json `settled_from` -> next busy -> `span.interim_from` -> seat-turns.v1 row -> BellTeam watchTurn interim reads from that token (BellTeam execution owns the watch). Terminal seats: pty_list (BellTeam marker) -> bound terminal relay pty_list (same `_meta`) -> remote readSeatTurns -> filtered rows appended; no answer in 4 s or a failed call -> that terminal's bound sessions in `unread`; the terminal's `unread` -> filtered to its bound sessions -> appended to `unread`.

Affected checks: managed-seat-turn start position test (settled position, late busy poll, new binding null); remote relay `_meta` test. Words between the settled idle and the new turn's first busy poll belong to the new turn because a settled idle has no running words.

Implementation refinement before source: the observer uses a per-launch `.seat-span.d` directory with atomic0600 identity JSON. Its short cross-reader mutex publishes a fully written nonempty owner directory by rename, so no partially written lock can become authoritative. It never waits: contention returns null. Existing PID/birth observation reconciles a dead/reused owner; one atomic rename to the old directory inode's retained nonempty quarantine prevents competing recovery from moving a new owner. Normal owner release removes only its own inode/token. Quarantines remain until existing logical-close cleanup. This protects identity overwrite only; it is not an input lock, native work fence, heartbeat or activity evidence. Positive live capture happens inside the short identity transaction; successful reads do not rewrite active IDs. Unknown external state corruption stays unavailable until a positive settled idle boundary repairs identity, rather than fabricating a start. No synthetic timers refresh activity.

Current-frame harness dispatch stays in the existing sole screen-dispatch owner `agent-screen-observation.ts`; `managed-seat-turn.ts` owns identity/persistence only. Native capture is rechecked against the15s budget after bookkeeping/release, and non-Codex rows that age out while later seats are read become null before the shared reply. Codex timing/tracking behavior remains inherited.

Terminal witness identity comes from complete stable native records, never read-time fallback timestamps. Cursor/Grok adapter-generated observation `at` is excluded; classic hook events must have their own captured parseable `at` in the matching raw record. A partial tail or changed file generation cannot furnish a new terminal.

Implemented idle needs an existing complete root completion record and repeated current readiness (>=250ms), except the fresh binding above that never recorded a span or terminal. It does not use a completed-looking UI line as a fallback. Missing completion remains null even if a composer is visible; positive current occupancy can still yield working. Existing registered vendor binding/path is reused, without claiming a live private native UUID reader. The narrow frame readers inherit installed-version UI limitations; real-host performance and3OS runtime acceptance remain unmeasured.

Platform refinement: native stopped=true is an unavailable capture; Windows stopped=null means that optional OS detail is not supplied, and does not negate a positively live/occupied original worker. The new metadata fixture uses mocked platform-native process replies on each OS; it never invokes tmux/psmux, PowerShell or a vendor CLI.

Test-contact refinement: the four pure native-frame/span checks remain in managed-seat-turn.test.mjs; the one mocked native metadata/projection case is managed-seat-turn-core.test.mjs. Mac fixture now uses the existing grokEventsTranscript path builder instead of realpath-normalizing its own cwd (macOS /tmp→/private/tmp). This is fixture construction only; production runtime bytes are unchanged from445ff55. Existing successful Linux/Windows and Mac pure checks are inherited; rerun only the failed Mac core contact.

Quiet-wait refinement before source: Claude's composer is present during work, so composer visibility plus an old/late Stop is insufficient to settle a span. Claude readiness for this activity projection additionally requires the current native completed-progress line (star-prefixed, `for` duration, no running ellipsis). Plain composer/no occupancy/no completed-progress is `ready_no_completion` (not ready): observeManagedSpan treats it as unknown whenever the binding recorded a span or terminal or a current terminal exists, even when a late completion record exists. Only a fresh binding that never saw work (a no-prompt launch such as after a harness switch has no turn and so no completed-progress line) settles it to idle after the same 250 ms. This changes only the activity reader; ordinary input readiness remains unchanged.

Configure refinement (0.70.45): Aiterm's agent_configure types Claude local commands (`/model`, `/effort`, `/fast`) that run no turn and so print no completed-progress line. When the current region is headed by one of those echoes followed by its own `⎿` result line, that result is the finished-state cue and the frame is `ready`, so the span settles to idle by the ordinary terminal + 250 ms rule. Before, every read after a configure stayed null until the next delivered turn. Any other region without a completed-progress line stays `ready_no_completion`.

### Claude limit end: a terminal outcome without Stop (0.70.26, Trony F-ACCT, Kiro consumer)

Claude Code 2.1.322 ends a turn that hits a usage limit with an API-error record (`isApiErrorMessage`, `error:"rate_limit"`, text "… resets 7pm (UTC)"), then a system notice "Usage limit reached · continuing automatically at 7pm · esc to cancel" (the hold) and `turn_duration`. No Stop hook runs. It continues the turn itself at the reset; an Escape writes "Automatic continue cancelled · /rate-limit-options to re-arm". Only the transcript shows this; the screen footer looks busy.

| Function | Owner / input | Output |
|---|---|---|
| `claude.claudeLimitEnd(meta, sinceMs)` | transcript tail (64 KiB), main chain of the bound conversation | the last rate_limited API error at/after `sinceMs` with `reset_at`, `continued` (a later non-meta user/assistant record; typed slash commands do not count), `hold` (`armed`/`cancelled` from the last notice; null once continued) |
| `claude.claudeLimitResetAt(text, atMs)` | the error text `resets [Mon D, ]h[:mm]am|pm (<IANA zone>)` | the first such instant after the record, ISO; null when it does not parse or the zone is unknown |
| `core.claudeSeatLimitEnd` | activity `last_input_at` (Aiterm's own record, survives restarts) | `claudeLimitEnd` after the last input |
| `core.listSessionsResult` rows | Claude agent rows, live and dormant | `last_input_at`, `limit_end {at, reset_at, continued, hold}`; other harness rows omit both. Every caller, no marker needed |
| `core.listSessionsResult` vanished rows (0.70.27) | Claude agent metadata with no native session and no lifecycle/attempt state (e.g. the seat vanished with the container) | a row with `current_command:"vanished"`, width/height 0, not attached, the same `last_input_at`/`limit_end`. Input stays adoption-on-dispatch (`adoptVanishedAgentNative` writes the restart hibernation, then resumes). Close removes the metadata, so a closed seat is never listed. The other harnesses are listed only with `include:["vanished"]` (next row). Only the pty_list tool asks for these rows: `observeSessionGeneration` (execution existence) and `agentSessionChildren` keep native + dormant |
| `core.listSessionsResult` complete list (`include:["vanished"]`, `heldConversation`) | every current agent record of this state root, plus Aiterm's own binding: Antigravity `*.antigravity-session.json`, the ACP or Codex machine host state | Adds the vanished rows of every harness, a seat whose lifecycle belongs to another tmux socket included (default: Claude only, unchanged), and fills a missing `vendor_session_id` from the binding. `unreadable_sessions` (every call) names the seats whose record, lifecycle, attempt or recipe cannot be read; with the include also those whose binding is unreadable or names another conversation. One such seat no longer fails the public list; admission reads (`observeSessionGeneration` and other internal callers) still throw on a damaged lifecycle. An older version refuses the include value and omits the field: absent means unknown, not empty. A record directory that cannot be checked is an error; only a missing one is an empty list |
| Complete list: what the caller does | consumer: BellTeam transcript retention | Delete nothing while `unreadable_sessions` is non-empty or absent. A row with a `harness` and a null `vendor_session_id` is the same unknown for that harness. Both end when the record reads again, the seat binds, or the seat is closed. A conversation the seat moved to by itself is not shown: also require that the conversation was unmodified for the whole retention age (what remains is a live seat idle on such a conversation for longer than that; Aiterm resumes the recorded one). The answer holds at `observed_at` only: list again immediately before each delete. A vanished or hibernated seat stops being held when it is closed or retired by `savedSessionRetirees` (replaced and idle 3 days, or idle 30 days). Not listed because nothing can resume them: lifecycle records without an agent record |
| `core.readSeatTurns` hibernated seat or vanished Claude seat | one native listing per call, a failed one included | absent from it: `{state:"idle"}`, neither runs a turn (a hibernated seat also passes the resume and metadata checks); listed, unread, failed listing: `null` |
| `core.readManagedSeatTurn` (seat-turns) | Claude seat with `limit_end` and not continued | `{state:"idle"}`; `closeManagedSpan` closes the span with terminal `limit:<at>`, so a later busy frame opens a new span (self-started turns too) |
| `core.pendingClaudeOperation` | operation marker + transcript | the marker unless an API-error record (limit included) or an interrupt record (`[Request interrupted by user…]`) follows it. The marker file stays for the original waiter's input binding; it is replaced by the next dispatch as before |
| `core.sendKeyResult` guard (pty_key) | `pendingClaudeOperation` | refuses keys other than C-c only while an operation is pending. Protects: another key (Enter, history, a menu choice) could submit other input whose Stop the hook would file under that operation. Self-exits: Stop, the turn's API-error/limit record, its interrupt record, close. Before 0.70.26 it refused on every correlated Claude seat, pending or not (no exit). Escape on `hold:"armed"` is the supported hold cancel; `hold:"cancelled"` on the next pty_list confirms it |
| `observeAgentDone` (Claude) | transcript API error after the bound input, or the record before a Stop | `rate_limited` (exit 6) with `rate_limit` = the record text and `reset_at`; other API errors stay `error`. A `rate_limited` with `at` is a recorded end: activity turn_end and the execution interruption read treat it like done/error; a screen-read rate_limited (`at:null`) is not |

DFD: Claude transcript (limit record, notices) + activity last_input_at -> claudeLimitEnd -> pty_list row `limit_end` -> Kiro (continuation: the member's newest last_input_at seat with limit_end && !continued; Escape on armed holds). Same record -> pendingClaudeOperation -> pty_key admits keys; -> readManagedSeatTurn -> span closed; -> observeAgentDone -> rate_limited + reset_at.
Other harnesses: Codex records its limit in the turn (existing rate_limited), Grok's limit dialog and Antigravity's quota Stop are existing ends; Cursor has no hold. None keeps a turn open past its limit, so the new fields are Claude only. The code is OS-neutral (transcript files and Intl time zones).

## own_work の1回の読み（機能図・データフロー・状態）

`core.seatOwnWork`（`pty_list` の `include: ["own_work"]`）は、process表とペインの一覧を1回ずつ読んで、全席の行を作る。ペインの一覧は、最初に必要になった席で読み、同じ答えを残りの席に使う。

### own_work の機能図

```mermaid
flowchart LR
  list["pty_list include own_work"] --> work["core.seatOwnWork"]
  work --> table["process-runtime: process表を1回"]
  work --> panes["tmux-runtime.sessionPaneReader: 1回の読みで全席へ答える"]
  panes -->|"POSIX"| all["tmux list-panes -a を1回"]
  panes -->|"Windows psmux / native target frame"| each["席ごとの display-message"]
  work --> select["core.selectHarnessProcesses: launch_id を含む行だけ照合する"]
  work --> exec["core.ownExecProcesses"]
```

### own_work のデータの流れ

```mermaid
flowchart LR
  ps[("OS process表")] --> rows["rows"]
  mux[("tmux: 全ペイン")] --> pane["席ごとの pane_pid と pane_dead"]
  record[("席のmetadata・lifecycle")] --> seat["席の行"]
  rows --> seat
  pane --> seat
  seat --> out["OwnWork: processes, child_results, tasks"]
```

### own_work の状態遷移（1回の読み）

保存する状態はない。

```mermaid
stateDiagram-v2
  [*] --> process表
  process表 --> ペイン: 読めた
  process表 --> 席の判定: 読めない（ペインは読まない）
  ペイン --> 席の判定: 全席の答え
  席の判定 --> 休止の答え: 休止している（processes 0）
  席の判定 --> 件数の答え: ペインが生きていてharnessが1つに決まる
  席の判定 --> null: ペインが無い・死んでいる・読めない・harnessが決まらない・process表が無い
  休止の答え --> [*]
  件数の答え --> [*]
  null --> [*]
```
