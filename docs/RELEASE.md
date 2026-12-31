# Release

Aitermのreleaseはこのrepositoryが所有する。`.github/workflows/product-full-ci.yml`が変更影響選択、runnerと
製品gateの正本であり、dotagentsの工場CIは横断受入のconsumerであってreleaseを制御しない。

## CIの範囲

- push／pull request: 共通実装・CI自身・未分類の変更は`macos-native`、`linux-workstation`、`windows-native`を選ぶ。
  Windows固有ファイル（`src/windows-powershell.ts`、`src/psmux-send-worker.ts`、`test/windows-*.test.mjs`）だけの変更は
  LinuxとWindowsを選ぶ。共通変更が混ざっても対象OSを落とさない。試験は依存graphから選び、依存を確定できない変更と、選んだ試験が25件を超える変更は範囲を
  全テスト（`test_scope=all`）にする。pull requestの全テストはtestgateを通して絞り、pushは全部流す。
- 版番号だけの変更はJSONの実差分で識別し、Linuxでbuildと配布metadata・pack・文書確認を行う。依存や実行設定の変更は省略しない。
  文書だけなら文書検査、実装と文書の混在なら関連試験と文書検査を行う。
- 手動実行の`test_files`へ既存試験fileのJSON配列を渡すと、指定OSでその試験だけを実行する。空欄は従来の全試験。
  選択実行のjob名は`selected`で、同headの全試験成功の再利用対象にしない。
- `macos-native`はself-hostedのmacOS runner（`self-hosted, factory, macos-native`）で試験する。Nodeは端末の`factory-node-runtime.sh`のNode 24、tmuxは導入済みの物を使う。PTYとtmuxの数を抑えるため、`scripts/run-seat-tests.mjs`はmacOSの試験の並列を2にし、LinuxとWindowsの試験の並列を論理コア数の半分（最低2）にする。`linux-workstation`と`windows-native`もfactory runnerを使う。
- 週1回の定期実行（月曜 03:00 JST）と`test_files`未指定の手動実行は、指定された環境で全テストを回す。定期実行の対象は3環境である。
- macOS terminal runtimeのrelease buildはself-hostedの`macos-native` factory runner（`self-hosted, factory, macos-native`）で行い、Linux／WindowsはGitHub-hosted runnerで行う。
- pushは、同じcommitの全テスト（手動実行か定期実行）がもう通っている環境を流さない。枝で手動実行を通してからmainへ早送りすると、
  mainのpushは変更分類と関門だけで終わる。通っている環境が一部の時は、残りの環境だけを流す。GitHubへ聞けない時は、選んだ環境を全部流す。
  同じcommitのpush・pull requestの成功は、試験を絞っている事があるので数えない（ADR 0115）。
- tag push: 所有確認と、tagged commitが`origin/main`の祖先であることの確認だけを行い、npmへprovenance付きで
  publishする。同じcommitのmain CIの結果は待たない。

Windows試験の失敗時は、同じjob内で`test-failure-snapshots/`をhead/環境/attempt別artifactへ保存する（7日保持）。
次のcheckout後もこの原本を回収できる。snapshotの無い失敗は詳細logを正本とし、artifact未取得を受入済みにしない。

## Producerとconsumerを公開前に揃える時

Steerの未公開release sourceは` scripts/fixtures/steer-release-source.json `の固定commitと通常npm tgzで指定する。
事前CIの`npm run ci:dependencies`は、そのarchiveをcheckout専用cacheへ入れてから、書換えない通常lockfileへ
`npm ci`する。製品sourceの依存は通常の`^0.6.1`、lockのresolvedはregistry URLのまま。
これは固定producer/consumer sourceの検証であり、registry公開やprovenance成功の証拠ではない。
公開はSteerを先に行い、registry tarball integrityがlockに一致することを確認してからAitermへ進む。
違えばlock更新後のgateを取り直す。公開済みartifactへ黙って差し替えない。

## Release手順

1. 変更に直結するfocused testを手元で通す。`native/write-ban/`または`native/process-start/`のCソースを変えた時は`pip install ziglang==0.15.2`の上で`node scripts/build-write-ban.mjs`で組み直し、`--check`で同じbytesになることを確かめてから組んだ物をcommitする。full regressionは手元で回さず、CIに任せる。
   個別試験も`node scripts/run-seat-tests.mjs --test ...`で起動する。稼働中の席の保存場所を試験へ継承しない。
2. `CHANGELOG.md`の`## [Unreleased]`へ内容を書き、PRでmainへ入れる。mainへ直接pushしない。
   3環境の全テストを先に通しておく時は、枝をpushして手動実行（`gh workflow run ci.yml --ref <枝> -f environment=all -f comparison_base=<前の公開commit>`）を1回流す。
3. 公開する。同じcommandを2回実行する。

   ```bash
   npm run release -- <version>
   ```

   1回目（mainが前の版）: version同期（`package.json`、`package-lock.json`、`server.json`、`mcpb/manifest.json`、`README.md`と`README.ja.md`の現行公開版）、
   CHANGELOG見出しと比較link、metadata検査を行い、`release/<version>`枝へrelease commitをpushしてPRを作り、mainへ戻る。このPRをmergeする。

   2回目（mergeしたmainをpullした後）: 版は同期済みなので、metadata検査、`v<version>` tag push、MCPB build、GitHub Release作成を行う。
   tag pushがnpm publish、Release作成がOfficial MCP Registry登録を起動する。scriptはその完了を待たない。
   どちらの回も、main/clean/origin一致とtag未作成が条件。

4. 後で確認する: `npm view aiterm-mcp dist-tags.latest` が `<version>` と一致すること（publish CIの完了から数分遅れる）、Official Registryの`io.github.kitepon/aiterm-mcp`。下流（3台の更新、BellTeamのimage）へ版を渡すのは、`dist-tags.latest` の一致を読んでから。

同じversionのtagやnpm packageを移動・上書きしない。失敗版はそのまま残し、修正版を次のversionで出す。

## 公開後smoke

Codex Steerを変更した場合は、公式バイナリを指定した`test/codex-parent-hooks-official.test.mjs`で
通常stdio起動、公式hookの個別承認、同一ターン配送、終了後再開、hook消失、終了との競合、利用者キューの保持を確認する。
`AITERM_TEST_CODEX_BINARY`に公式Desktopの同梱実行ファイルを指定し、一時HOMEと模擬モデルで実行する。
試験は実認証と稼働中Desktopの設定を使わない。指定のないCIではこの実機試験をskipする。
実行途中の受信は読取専用MCPで発火し、取得記録のturn IDと`PostToolUse`の出力を照合する。
Windowsの隔離環境にも`PATHEXT`を引き継ぎ、試験processの標準入出力が閉じてから一時領域を削除する。
公開packageの`aiterm-setup --json --codex-steer enable`で選択導入し、`restart_required`ならDesktopを完全再起動する。
再起動後に`aiterm-setup --codex-steer status`が`ready`となり、通常の親が同じターンで子の回答を受け取ることを確認する。
アプリ内ツールと通常起動も確認し、公式バイナリの隔離試験だけでDesktop統合を完了扱いしない。

旧中継の移行を変更した場合は`test/setup-codex-relay.test.mjs`と`test/windows-codex.test.mjs`で
元の起動設定・専用LaunchAgent・ユーザー環境変数の復元と、所有外の値の保持を確認する。
新しいhookの読戻し失敗では旧設定を解除しないこと、解除中断では再実行で移行を完了できることも確認する。
新方式の登録と配送stateは`test/setup-codex-hooks.test.mjs`と`test/codex-parent-hooks.test.mjs`が検証する。

setupを変更した場合は、公開packageのglobal install後に`aiterm-setup --json`を実行し、
端末実行と検出した各AIの登録結果を確認する。初回と再実行は一時設定領域でも試験し、所有外の設定保持を確かめる。
WindowsのGrokパス変更ではスラッシュ区切りcwdで起動し、同じturnの完了通知と回答回収を確認する。

親への自動配送を変更した場合は、通常HOMEの親から子を起動し、親がwaiter・回収を呼ばずに
初手と同じ子への追加依頼の回答を受け取ることを確認する。Claudeではhook待機中に別のturnへ進めること、
`/clear`後に未送信の旧回答が届かず、Aitermに本文が保存されることも確認する。

公式npm packageを隔離またはglobal installし、変更に触れたharnessの起動、non-blocking dispatch、wait outcome、
transcript回収、`pty_close`後の残骸ゼロを確認する。

Grok／Composerのsandbox起動拒否を変更した場合は、対象環境のCLIが拒否する設定で初回prompt付き起動と
通常dispatchの未送信エラーを確認する。`GROK_SANDBOX_STARTUP_FAILED`がCLIの原因を保持し、入力受付の
timeoutや再送案内へ変わらないことを確認する。拒否を検証した結果は起動成功の証拠にはしない。
設定の管理元による修理は別途確認し、smokeのためにsandbox解除やhookのコピーを行わない。

## 利用者の更新と巻き戻し

更新はnpmの公開packageから行う。

```bash
npm install -g aiterm-mcp@latest
aiterm-setup --json
```

巻き戻しは既知の正常版を指定する。

新しいCodex親hookを持たない旧版へ戻す時は、install前に`aiterm-setup --codex-steer disable`を実行する。
専用hookの解除を確認し、Codexを完全再起動する。旧中継が残っている場合は、macOSの専用LaunchAgentとWindowsのユーザー環境変数も復元する。
互換launcherを共有していた場合はAitermのSteer選択だけを解除し、所有外の起動設定を保持する。
回答record schemaは従来と共通であり、新方式のSteer相当配送も`queued_submission_id`を保持する。

Claude親配送hookのない旧版、または0.52.2以前へ戻す場合は、旧版のinstall前に`aiterm-setup --remove-claude-parent-hooks`を
実行する。Aiterm専用の3 hookだけを解除し、他製品のhookと設定を保持する。0.52.2以前は、shellを通す1行の登録（ADR 0089）を
自分の物と数えず、もう1組を足す。

```bash
npm install -g "aiterm-mcp@<known-good-version>"
```

setupを持つ版では`aiterm-setup --json`を再実行する。どちらもMCP clientを再起動する。

`npx`をMCP設定から使う場合は、package引数を`aiterm-mcp@latest`へ変えると更新でき、
`aiterm-mcp@<known-good-version>`へ変えると固定・巻き戻しできる。変更後はMCP clientを再起動する。
dotagentsの導入・更新は不要である。

## 公開物の巻き戻し

利用環境は直前の正常npm versionを明示installして戻す。公開済みtagは動かさず、npm packageは上書きしない。
state schemaやmigrationを変更するreleaseでは、旧versionへ戻せる条件をCHANGELOGへ明記してから公開する。

### Ordinary delivery and historical graph fixtures

The normal MCP entry and parent hooks do not construct the shared execution
tracking runtime. The legacy native CLI serves ordinary delivery plus direct
leaf-first stop, without graph registration or writer-lock admission.
The retained experimental graph/checkpoint fixtures are historical POSIX-only
library tests, not ordinary delivery or stop requirements. Their Windows skips
do not establish native Windows interrupt support.
