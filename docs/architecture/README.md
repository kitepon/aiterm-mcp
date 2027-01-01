# Aitermの機能図と実装

このdirectoryが製品内部図の編集正本。全体図はAitermとSteerの接点を示し、Steer内部の詳細はSteer製品正本へリンクする。keeper基盤とHost権限運用、本体/Bridge内部は範囲外。

[全体図](current-overview.svg) / [全体説明](current-overview.md) → 各機能詳細 → 全176source（[source索引](source-index.md)：作成時137 fileの責務・関数・位置と、追加moduleの表）。編集原本は各SVGと同名のDOT。図のsourceとコードを同じ差分で保守する。

- [起動・本人性・入力](launch-identity-input.md) / [状態所有・停止・取消・cleanup](lifecycle-state-ownership.md)
- [観測・回答](observation-results.md) / [5vendor・完了・差込](harness-contracts.md) / [Claude machine launch mode](claude-machine-host.md) / [machine席のstream（データ）](claude-machine-stream.md) / [Codex machine launch mode](codex-machine-host.md) / [Codex machine席のstream](codex-machine-stream.md)
- [ACP host](acp-machine-host.md) / [ACP machine stream](acp-machine-stream.md) / [Cursor](cursor-machine-adapter.md) / [Grok](grok-machine-adapter.md) / [Antigravity](antigravity-machine-adapter.md) / [OpenCode](opencode-machine-adapter.md)
- [goal・設定・認証・remote](goal-configuration-auth-remote.md) / [設定の分離後](model-configuration.md)
- [起動記録reader](metadata-reader.md) / [通常PTY入出力・表示](ordinary-pty.md)
- [親配送と記録](parent-delivery.md) / [承認・耐久operation・環境](approval-operation-environment.md)
- [Runtime generation overlap and graceful adoption](runtime-adoption.md)
- [private基盤](private-execution.md) / [受付](private-admission.md) / [親配送](private-parent-delivery.md) / [停止](private-stop.md)
- [席の変化を待つ`pty_list`（設計）](seat-changes.md)
- [外部コマンドで主スレッドを止めない](main-thread-waits.md)（認証・model一覧・席の観察・process表・停止の記録）
- [native/OS/process](native-runtime.md) / [導入・更新](setup-update.md) / [旧relay](codex-relay-runtime.md) / [障害記録](runtime-errors.md)
- [配布と基準失敗](release-verification.md) / [製品間接点](external-contracts.md)
- [採用理由と不採用代替案](refactor-rationale.md) / [候補の検証・未確認](verification.md)

Steer製品の正本は公開repository https://github.com/kitepon/aiterm-steer-delivery 。本体の機能担当接点と運用の承認/予定はBotの進行記録で管理し、製品内部図を本体へ複製しない。

ソース調査の基準はce575ce8で、source-index.jsonのheadはsource snapshot時点を示す。その後の文書だけのcommitはsource SHAに影響しない。[最終整合の記録](final-review.md)も参照する。
