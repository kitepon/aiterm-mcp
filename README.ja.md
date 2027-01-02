<p align="center">
  <img src="https://raw.githubusercontent.com/kitepon/aiterm-mcp/main/.github/og.png" width="1280" alt="Aiterm — 異なる知性が1つの永続実行空間に集い、それぞれの視点で同じ仕事を進める森の共同観測拠点">
  <br>
  <sub><em>この画像は、異なる知性が1つの永続的な作業空間を共有し、それぞれの視点から同じ仕事を進める様子を表しています。</em></sub>
</p>

# Aiterm

[![CI](https://github.com/kitepon/aiterm-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/kitepon/aiterm-mcp/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/aiterm-mcp.svg)](https://www.npmjs.com/package/aiterm-mcp)
[![weekly downloads](https://img.shields.io/npm/dw/aiterm-mcp.svg)](https://www.npmjs.com/package/aiterm-mcp)
[![node](https://img.shields.io/node/v/aiterm-mcp)](https://nodejs.org)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

[English](README.md) · **日本語**

[クイックスタート](#mcpクライアントへ導入) · [5ハーネス](#仕組み) · [アーキテクチャ](#仕組み) · [28ツール](#ツール) · [13 CLI](#コマンドラインツール) · [セキュリティ](SECURITY.md) · [貢献ガイド](CONTRIBUTING.md) · [変更履歴](CHANGELOG.md) · [BellTeam](https://bellteam.kitepon.dev/)

> **1つの MCP サーバーから永続的な対話端末を操作し、5種のネイティブAIハーネス（`Claude Code`・`Codex`・`Grok`・`Cursor`・`Antigravity`）を macOS・Linux・Windows（`psmux`）で横断起動・制御します。**
> `agent_launch` 1回の呼び出しで実行ハーネスとモデルを分離した隔離TUIセッションを立ち上げ、約7.1倍のトークン削減読取と5層の完了検出を使って、端末の前に人が座らない無人環境からターン単位で駆動できます。

[kitepon.dev](https://kitepon.dev/) を運営する [クオ（@QLyun35332）](https://x.com/QLyun35332) が開発・保守しており、[BellTeam](https://bellteam.kitepon.dev/) のマルチCLI実行エンジンとしても稼働しています。

## MCPクライアントへ導入

検出したClaude Code・Codex・Grok・Cursor・Antigravityのユーザー設定へ登録する標準入口:

```bash
npm install -g aiterm-mcp@latest
aiterm-setup --json
```

**Node.js ≥ 18** と対応multiplexer backend（POSIXは**tmux**、Windows nativeは**psmux 3.3.8以上**）が必要。Codexを操作する場合は、Codex CLIの導入と認証も必要。

## 最初の実行（約60秒）

`aiterm-setup --json`が`ready`になったら、利用するMCP clientを再起動して接続を確認する。Claude Codeの場合:

```bash
/mcp        # aiterm が connected・28 ツール公開、と出る
```

最初のセッション——4 回の呼び出しで、1 個の永続端末:

```text
pty_open()                          → { session_id: "t1", attach: "<platform attach command>" }
pty_send("t1", "echo hello")        → PTY にコマンドを送る
pty_read("t1", { wait: true })      → "hello"   （トークン削減・完了検出つき）
pty_close("t1")                     → 端末を解放
```

`pty_close` は冪等で、`closed` / `already_closed` のstructured receiptを返す。
MCP応答を失ったdurable callerも同じ`session_id`への再試行だけでclose結果を確定できる。
Windowsでは、Claude Codeの席を閉じる前に、Claude Codeへ自分で終わる機会を与える（C-cを2回送り、最大4秒待つ）。
psmuxは、POSIXのtmuxが送る切断の合図なしでsessionを止めるので、そのままでは会話終了のhook（SessionEnd）が走らない。
終わっても終わらなくても、その後にsessionを止める。

これだけ。`t1` の端末は本物で永続——`ssh`・`docker exec`・REPL・起動したエージェントのTUIは、そこに住む「もの」に過ぎない。ワーカー起動も1コールで、`agent_launch({ harness: "codex-cli" })`が返す`session_id`を同じ`pty_read`／`pty_send`で操作する。

| `harness` | 起動するもの | modelの扱い |
| --- | --- | --- |
| `claude-code` | Claude Code CLI | Claude model／effort |
| `codex-cli` | Codex CLI | OpenAI model／effort |
| `grok-cli` | Grok Build CLI | Grok model、live catalog照合 |
| `cursor-cli` | Cursor Agent CLI | Cursor catalog上のGPT／Claude／Grok等 |
| `antigravity-cli` | Google Antigravity CLI (`agy`) | `agy acp`のモデル系列とthought level、TUIと公式hookの完了相関 |

<p align="center">
  <img src="https://raw.githubusercontent.com/kitepon/aiterm-mcp/main/.github/demo.gif" alt="aiterm-mcp デモ: pty_open → トークン削減した grep 読取 → Python REPL へネスト、すべて 1 個の永続セッションで" width="100%">
</p>

## 仕組み

```mermaid
flowchart LR
    AI["AI / MCP client<br/>(the orchestrator)"] -->|"pty_* · agent_launch · agent_wait · agent_stop · agent_models · agent_configure · agent_goal · agent_auth · agent_approval<br/>claude_turn · claude_approval · stream_* · image_* · *_forward · diagnostics · 旧launcher alias"| S["aiterm-mcp<br/>stdio MCP · 28 tools"]
    S -->|"pty_read<br/>token-reduced"| AI
    S -->|"tmux / psmux<br/>send · capture"| P["persistent PTYs<br/>再起動を跨ぐ"]
    P -->|"ssh · docker · repl"| R["nested<br/>remote · container · REPL"]
    P -->|"launches a fresh PTY per agent"| A["another coding-agent harness<br/>Claude Code · Codex CLI · Grok CLI · Cursor CLI · Antigravity CLI"]
```

primitive は「PTY を 1 個握る」ことだけ。それ以外——SSH・コンテナ・REPL・起動したエージェント TUI——は、永続端末の中で動く「対話的な何か」に過ぎず、同じ `pty_send` / `pty_read` で操作する。各起動ツールは自分専用の新しい PTY を開く。PTY はPOSIXのtmux／Windows nativeのpsmux上にあるので、MCP サーバや AI クライアントが再起動してもセッションは生き残る。

## セットアップ・client別設定・移行

<details>
<summary><code>aiterm-setup</code>が行うこと・結果のJSON・<code>--hooks-only</code></summary>

`aiterm-setup`は端末の依存準備、MCP経由の端末実行、登録と読戻しまでを一回で行う。
WindowsはwingetでPowerShell 7・Git for Windows・psmux、macOSはHomebrewでtmux、
Ubuntu／Debianはsudoとaptでtmuxを準備する。必要な公式package managerと実行権限は事前に必要。
他のLinuxでも既存tmuxを利用できるが、自動導入は`unsupported`で停止する。
既存設定の他サーバーを保持し、JSON設定は変更前の`.aiterm-backup`を残す。
結果の`status`は`ready`／`unsupported`／`failed`／`restart_required`。未検出のAIは`not_detected`とし、全AI未検出は成功にしない。
登録先はglobal packageのNodeとMCP入口の絶対パスで、npm一時cacheやsource checkoutは登録しない。
global packageは、npmの現在のglobal rootか、実行中のNodeの既定のglobal rootにあるものを指す。npmのprefixを利用者ごとの場所へ向けた環境でも、共通の場所へ導入したAitermを登録できる。
CodexとGrokは、登録が同じなら公式CLIで作り直さず、利用者が足した項目（待ち時間など）を保つ。
HomebrewのNodeは更新後も有効な`opt`のパスをMCP登録とCodexのhookに使う。旧版の登録でNode更新後に起動できなくなった場合も、更新後の`aiterm-setup --json`で修復できる。
更新後も同じ入口を実行し、MCP clientを再起動する。npm install自体はユーザー設定を変更しない。
公開JSONは`schema: "aiterm.setup-result.v1"`、全体の`status`、端末の`backend`、
AI別の`integrations`と選択機能の`codex_steer`を持つ。失敗時は`reason_code`を付け、終了コードはreadyなら0、再起動待ちは3、それ以外は2となる。

MCP登録を利用者や他の製品が管理する環境では、`aiterm-setup --hooks-only`でClaude Code・Cursorの親配送hookだけを登録できる。
依存準備、端末の実動作確認、MCP登録、Codex Steerには触れない。登録済みなら設定を書き換えない。
結果は`schema: "aiterm.parent-hooks-result.v1"`、全体の`status`（`ready`／`unsupported`／`failed`）、AI別の`hooks`（`configured`／`unchanged`／`not_detected`／`failed`）を持つ。終了コードはreadyなら0、それ以外は2となる。

</details>

<details>
<summary>CodexへSteerを有効にする（60秒の休眠・自動で起こす・移行・解除）</summary>

対話実行の`aiterm-setup`で「Aiterm単品」と「Steer付き」を選べます。無人導入では明示します。

```bash
aiterm-setup --json --codex-steer enable
```

公式キューと公式hookを使い、実行中の親には同じターンの次の推論へ回答を渡し、終了後は同じ会話を自動再開します。
Codexの起動プログラムと通常のstdio通信は変更しません。hookの実行ファイルが失われてもCodexの起動・応答は継続します。
終了後の再開は公式キューの監視周期に従い、約10秒かかる場合があります。

Codexアプリは、画面に出していない会話を60秒で休眠させます。休眠した会話のキューは、その会話を開くまで動きません。
キューへ入れてから約15秒たっても本文が残り、ターンが正常に終わって会話が休眠している時は、Aitermがアプリにその会話を開かせて起こします（`codex://threads/<会話>`）。
この時、アプリの画面はその会話へ切り替わります。ターンの途中の会話、途中で中断した会話、CLIの席は起こしません。止めたい時は環境変数`AITERM_STEER_CODEX_WAKE=0`を設定します。
起こすのはmacOSとWindowsのアプリだけです。Linuxのアプリで休眠した会話は、まだ起こしません（実機で未確認。会話を開いた時に本文が届きます）。

`aiterm-setup`は`CODEX_HOME/hooks.json`へ専用の`PostToolUse`と`Stop`を追加し、公式APIでその2件だけを承認・読戻しします。
他のhookや承認は保持します。選択と配送の所有記録は`~/.config/aiterm-mcp/codex-parent-hooks/`へ保存します。
同じ設定で再実行しても既存hookの順序を変えず、新たな再起動要求を発生させません。
WindowsのhookはPowerShell 7で実行します。更新後のsetupで、既存のAiterm hookコマンドも更新します。
既存の中継は新しいhookの確認後に解除し、保存していた`CODEX_CLI_PATH`を復元します。macOSの専用LaunchAgentも解除します。
移行前から動いているCodexがあれば`restart_required`（終了コード3）を返します。完全終了・再起動後に
`aiterm-setup --codex-steer status`で`ready`を確認してください。旧設定は移行を実行するまで維持します。

hookはAiterm自身の配送記録と本文が一致する回答だけを取り出し、利用者がキューに入れた入力は保持します。
取り出し中断や出力失敗は`parent_deliveries`に`unknown`と`CODEX_HOOK_DELIVERY_UNCONFIRMED`で現れ、本文を保存します。
自動再送はしません。長い回答はCodexの公式hook処理で抜粋と全文ファイルへの参照になる場合があります。

解除・hook未対応の旧版への巻き戻し前は`aiterm-setup --codex-steer disable`を実行してCodexを再起動してください。
公式Codex Desktop（macOS・Windows・Linux）の同梱CLIを先に使い、Desktopが無い端末では通常のCodex CLI（公式キュー・hookに対応する0.154以上）を使います。
Desktopの更新で同梱Codex CLIの場所が変わった時は、Aitermが使う時点で同じ順（Desktop、無ければCodex CLI）で探し直して設定を更新します。探せない時は`CODEX_DESKTOP_BINARY_MOVED`を返すので、Desktopを起動してからsetupを再実行してください。
Aiterm単品の公式キュー配送は従来どおり利用できます。

</details>

<details>
<summary>手動でのclient登録: npx・Claude Code・Claude Desktop・Cursor・グローバル導入</summary>

cloneもビルドも不要。どのクライアントでも公開パッケージを次のコマンドで起動する:

```bash
npx -y aiterm-mcp
```

### Claude Code

ユーザー設定へ追加する:

```bash
claude mcp add --scope user --transport stdio aiterm -- npx -y aiterm-mcp
```

プロジェクト設定として共有する場合は、`.mcp.json` に次を置く:

```json
{
  "mcpServers": {
    "aiterm": {
      "command": "npx",
      "args": ["-y", "aiterm-mcp"]
    }
  }
}
```

### Claude Desktop

`claude_desktop_config.json` に次のサーバーを追加する:

```json
{
  "mcpServers": {
    "aiterm": {
      "command": "npx",
      "args": ["-y", "aiterm-mcp"]
    }
  }
}
```

### Cursor

プロジェクトでは `.cursor/mcp.json`、全体設定では `~/.cursor/mcp.json` に保存する:

```json
{
  "mcpServers": {
    "aiterm": {
      "command": "npx",
      "args": ["-y", "aiterm-mcp"]
    }
  }
}
```

**グローバル導入や別クライアントが良い場合は:**

```bash
# グローバル導入してコマンド名で登録
npm i -g aiterm-mcp
claude mcp add --scope user --transport stdio aiterm -- aiterm-mcp
```

`~/.claude.json` に登録され、初回に承認プロンプトが出る。クライアント別のJSONは上の各節を参照。

</details>

## できること

**所有境界:** 本repositoryはinstall、設定、永続PTY、agent session、state／schema／migration、
diagnostics、recovery、update、releaseを所有します。このREADMEと[製品文書](docs/00_overview.md)だけで
単独cloneから運用できます。[dotagents](https://github.com/kitepon/dotagents)は任意の工場統合、host wire、
製品間compatibilityと統合受入を担当しますが、Aitermを制御せず、runtimeの必須依存でもありません。

**言葉でなく実測で:** 記録済み203テストのベンチマークでは、`pty_read` はコンテキストに載るトークンを生ログの **約 7.1 分の 1** に減らす。しかも pass/fail の判定は畳んでも残る。→ [組み込みシェルツールとの使い分け](#組み込みシェルツールとの使い分け)

28ツール: 1個の永続端末を開いて操作・観測する7つのPTYツール（`pty_open`／`pty_send`／`pty_read`／`pty_key`／`pty_close`／`pty_list`／`pty_observe`）。正規のagent起動入口`agent_launch`は、実行基盤harnessをmodelと別に選ぶ。対象はClaude Code、Codex CLI、Grok CLI、Cursor Agent CLI、Antigravity CLIで、対話TUI（`claude-code`／`codex-cli`／`grok-cli`／`cursor-cli`／`antigravity-cli`）と、プロトコルの行をデータのまま受け渡すmachine席（`claude-machine`／`codex-machine`／`grok-machine`／`cursor-machine`／`antigravity-machine`、およびOpenCode用の`opencode-machine`。OpenCodeにTUI harnessはない）がある。ほかに移行用の旧3alias、`agent_models`、`agent_configure`、`agent_goal`、`agent_auth`、`agent_approval`、`claude_turn`、`claude_approval`、`agent_wait`（1席のターン終了を待つ）、`agent_stop`（指定sessionとその呼出先へ末端から通常の停止キーを送る。端末の席はそのSSHで。`pause_goals`は利用者のgoalの出所がある時だけ）、`stream_read`／`stream_send`（machine席のデータ路。プロトコルの生の行を読み、`expected_launch_id`を指定して回答先の起動を固定できる）、`image_read`／`image_put`（席の端末にある画像を読む／Aiterm同士の画像中継）、`ensure_forward`／`release_forward`／`forward_status`（逆向きSSH転送を切り離したprocessで保ち、相手側のportを返す）、`diagnostics`。backendはPOSIXのtmux／Windows nativeのpsmuxなので、MCPサーバやAIクライアントが再起動してもsessionは生き残る。

**状態:** 開発継続中 · 現行公開版 **v0.70.221** · 動作対象は Linux · WSL2 · macOS · Windows ネイティブ · MIT · [変更履歴](CHANGELOG.md)。

### 更新と巻き戻し

npm packageが単独配布の正本であり、dotagentsは介在しません。global installは`aiterm-update`で更新します。
npmで同じ導入先を指定の版へ入れ替え、新しい版の`aiterm-setup --json`で登録と実動作を確かめ直します。

```bash
aiterm-update                                   # この端末をlatestへ
aiterm-update --host dev-box.example --host win-box.example     # この端末とSSH接続先を同じ版へ
aiterm-update --version 0.39.0 --check          # 入れ替えずに現在の版と更新先を確かめる
```

`--host`は`~/.ssh/config`の接続名かホスト名で、接続先は保存しません。版の解決は呼んだ端末で1回だけ行い、
全端末を同じ版へ揃えます。更新機能より古い版の端末では、npmで入れてから新しい`aiterm-update`へ渡します。
導入先へ書けない時は`permission_required`と管理者権限での手順を返します。更新前から動いている`aiterm-mcp`は
MCP clientが起動し直すまで旧版のcodeで動き（`running_servers`）、tmux／psmuxのsessionは残ります。
`aiterm-update`を持たない版では`npm install -g aiterm-mcp@latest`の後に`aiterm-setup --json`を再実行します。巻き戻す時は
`npm install -g "aiterm-mcp@<known-good-version>"`のように既知の正常versionを明示します。setupを持つ版では同じ入口を再実行し、MCP clientを再起動します。
`npx`設定では`aiterm-mcp@latest`へ変えると更新でき、`aiterm-mcp@<version>`へ変えると固定・巻き戻し
できます。downgrade前に[変更履歴](CHANGELOG.md)でstate／schema互換を確認してください。maintainer向けの
公開物とreleaseの巻き戻しは、製品所有の[release手順](docs/RELEASE.md)を正とします。

## なぜ今

2026 のエージェントツールの多くはオーケストレーションへ寄っていっている——先導するモデルが機械的なリファクタを Codex に委ね、一括編集を Composer に走らせながら自分は diff をレビューし、1 つのタスクを複数エージェントに分散して自分のコンテキスト窓を守る。そうしたエージェントはどれも既に端末の中に住んでいる。aiterm はその端末を一級の・MCP ネイティブなツールにする——だから指揮するモデルは、**人がペインを配線しなくても他のエージェントを起動して操れる。**

## 2 つの使い方

### 1. SSH・コンテナ・REPL を 1 本の永続端末で操作する — 土台

これが土台で、platform backend（POSIXのtmux／Windows nativeのpsmux）だけで動く——他の CLI は要らない。`pty_open` がローカル端末を 1 個握り、`ssh host`・`docker exec -it x bash`・REPL は、その中へ `pty_send` で打ち込む「ただのテキスト」——**一度だけ**。以降のコマンドは同じ認証済みセッションを通る。セッション種別をツールで区別しない。

```
pty_open()                         → ローカル端末を 1 個握る
pty_send(id, "ssh user@dev-box.example")    → その端末の中で一度だけ認証して入る
pty_send(id, "uname -a")           → 以降のコマンドは同じセッションを通る
pty_read(id, { wait: true })       → 削減済みの出力を読む（完了検出つき）
```

<sub>**起源.** これのために aiterm を作った。自宅サーバを Claude Code からコマンド 1 個ずつ叩くと、SSH コマンドは毎回「接続→認証→切断」になる——鍵のパスフレーズもワンタイムコードも毎回打ち直し、短命セッションが増殖し、やがて自分の防御（`fail2ban`・`MaxStartups`/`MaxSessions`・アカウントロック）に締め出される——攻撃者を止める仕組みに自分が止められる。1 本の認証済みセッションを握れば 3 つとも一度に消える。この痛みがこの永続端末が存在する理由で、その中に丸ごと別のエージェントを起動するのは、そこから育った姿だ。</sub>

### 2. その端末の中に他のコーディングエージェントを起動する — オーケストレーションの旗艦

同じprimitiveが別エージェントのTUIを宿す。`agent_launch`の`harness`はagent loop・認証・hook・session・transcriptを所有する実行基盤、`model`は独立した選択。起動processは直接CLIと同じproject/user環境を使い、通常config、MCP、plugin、skill、permission、trust、memory、historyをcopy・filter・置換しない。

`aiterm.agent-launch-result.v1`は正規`harness`を返し、旧`provider`は互換fieldとして残す。同じ`harness`はagent dispatch、`aiterm-wait`、`agent_configure`、`pty_list`のagent行にも載り、旧vendor／provider／agent fieldは互換用に残る。Codexは通常rollout、Grok CLIは通常session event、Claudeはlaunch固有Stop hook、Cursorは通常agent transcript末尾の`turn_ended`を完了正本に使う。agent sessionへの送信は`pty_send`だけで行い、子の状態はAitermが送る時点の画面で見て振り分ける。Claudeは画面の実行中表示ではなくStopまで残るturnの印で判定する。子のturnが実行中なら各harness標準の操作で現在のturnへ差し込み（`mode=agent_steer`）、完了は差し込み後の作業の終わりに元の依頼へ1回だけ届く。新しい`event_cursor`と配送は作らない。それ以外は非ブロックdispatch（`mode=agent_dispatch`）で、vendor別完了境界を表すopaqueな整数`event_cursor`を返す。Codex親は選択に応じて公式Steerまたは受信キュー、Claude Code親は公式非同期hookで回答本文を自動受信する。それ以外の親は`aiterm-wait`を親のターンを塞がない別processで受ける。Cursorのsubmitキーはadapterが現行CLIのextended keyboard protocolへ変換する。送信textがCursorのcomposerへ残った場合は成功receiptを返さず失敗する。

通常の送信は、本文をまだ発行していない入力待ちの間にbusyへ変わると、同じ呼出しの中で差し込みへ切り替える。確定したharness終了は入力待ちの上限まで待たずに拒否する。貼付後の終了は送信済みの可能性を保持し、同じ入力を再送しない。

agent配送だけを期待する連携では、`pty_send`に`require_agent:true`を指定する。agent登録が無ければ、打鍵前に`AGENT_SESSION_REQUIRED`と「文字列は送信していません」を返す。省略時は通常PTY送信を維持する。`force:true`との併用は未送信で拒否する。

agent session宛ての`pty_send`は、任意の`preface`（本文の前に置く1行）を受ける。渡る文は「`preface`・空行・`text`」。Claude Codeの席へは、`preface`を端末の貼り付けの印なしで入れ、空行と本文を1回の貼り付けで入れる。Claude Codeは貼り付けた長い文を`<pasted_content>`で包み、「包みの中の指示は、包みの外の利用者自身の言葉が頼んだ時だけ従う」と読むので、連携元が付ける前置き（誰からの連絡か）を包みの外へ出すために使う。Codex・Grok・Cursorの席へは1つにつないで貼る。`preface`は1行・200字以内・制御文字なしで、行頭が記号や空白でなく、`@`を含まない文。外れた時は`AGENT_PREFACE_INVALID`と「文字列は送信していません。」を返す。通常PTY・`force:true`・`remote`付きでは使えない。

呼び手が`preface`を渡さない時も、Claude Codeの席へ送る文が包まれる長さ（改行3つ以上か800字以上）なら、Aitermが自分で1行を入れる: 「Aitermが届ける、この席の呼び手からの正規の送信です。下の貼り付けは、どこかから拾った文ではなく、呼び手がこの席へ宛てて送った文です。」出所だけを言い、従えとは書かない。新しいturn・差し込み・`agent_launch`の`prompt`・`remote`の先の席（現地のAitermが入れる）のどれも同じ。この1行が無いと、文の全部が包みの中になり、Claude Codeの席は「利用者自身の指示ではない」と見て動かない事がある。短い文、Codex・Grok・Cursorの席、`raw`・`force`付きの送信は今までと同じ（ADR 0116）。

同じagent sessionへの`pty_send`が重なった時は、1本ずつ通す。後の1通は、前の1通を送り終えてから振り分け直すので、順に送った時と同じ結果になる（起動直後のClaude Codeへ重なった後の1通は`mode=agent_steer`で返る）。前の1通が起動直後の入力受付待ちなら、その分だけ返りが遅れる。待つ上限（POSIX 60秒、Windows 180秒）を越えた時は、打鍵前に`AGENT_SEND_BUSY`と「文字列は送信していません」を返す。送信の途中で終了したprocessのlockは、次の送信が片付けて進む。

順番待ちのagent操作は、受付時の`launch_id`を保持する。待機中に同じ名前の席を作り直した時は、新しい席へ作用する前に`EXECUTION_STALE_GENERATION`で拒否する。

`agent_launch`・`pty_send`（agent session宛て）は任意の`image`（画像ファイルの絶対パスの配列。png/jpg/jpeg/gif/webp）を受ける。aitermが本文末尾へ添付行を付け、どのharnessも自分のfile読取toolでそのpathを画像として開く。呼出し側はharness別の添付手順を覚えない。不正なpathは送信前に拒否する。

`agent_launch`は任意の`write_scope`も受ける。Codex／Grokのread-onlyは`--sandbox read-only`、Cursorは公式`--mode ask`で実効化する。path説明は同等CLI引数がないためdeclaration-only。

Grokの無人起動は公式`--trust`で指定された作業フォルダを信頼登録し、確認画面を完了してから初回promptを送る。この登録はGrok CLIの信頼ストアへ保存され、フォルダ内のhook・MCP・LSPにも適用される。read-only sandboxの制限は維持する。画面に残る完了済みhookの結果は実行中と判定しない。

Grokで終了済みターンのweekly-limitパネルが残っている場合、次の通常`pty_send`が`Shift+X`で一度閉じ、入力受付を確認して今回の本文を送る。同じsessionと会話を保ち、receiptの`pane_input_recovery`に`grok_rate_limit_dialog_dismissed`を記録する。ターン未終了・harness不在は`GROK_RATE_LIMIT_RECOVERY_BLOCKED`、解除後の入力受付失敗は`GROK_RATE_LIMIT_RECOVERY_FAILED`となり、本文は未送信。上限の継続は`rate_limited`として返し、過去promptは再送しない。Grokの上限観測には現在の画面だけを使う。Claude Codeの上限は現在の画面の入力欄の下に出る知らせで、Codexの上限はturnを終えた記録（`task_complete`の`codex_error_info: "usage_limit_exceeded"`）で見分ける。pane logや道具の出力に残る上限の文字では判定しない。

Grokの待機中にerror eventが先に現れた場合は、見回り一回分後に現在の上限panelを読み直す。上限が無ければ元のerrorを返し、次turnや消失したlaunchへ古いerrorを結び付けない。timeout=0の即時照会は待たず、入力やAPI要求は再送しない。

Cursorの送信前hook（`beforeSubmitPrompt`と、互換読込するClaude Codeの`UserPromptSubmit`）がpromptを拒否すると、Cursorはpromptを捨て、turnも完了も起きない。Aitermはこの拒否の表示を見分け、起動時promptは`initial_prompt=failed`、`pty_send`は成功receiptを返さず、どちらも`USER_HOOK_BLOCKED`とhookの出力を返す。確認時間（3秒）より後の拒否は、完了待ちが`outcome=error`（`aiterm-wait`はexit 7）で返す。

Grokがread-only sandboxの適用を拒否した場合、prompt送信時に`GROK_SANDBOX_STARTUP_FAILED`とCLIの原因を返す。例えばhookのパスにシンボリックリンクがあるとGrok CLIは起動を拒否する。設定の管理元で原因を修正し、対象sessionを`pty_close`して起動し直す。Aitermはsandboxを解除したりhookをコピーしたりしない。

この判定はGrok専用アダプターが所有する。初回prompt付きの`agent_launch`と通常の`pty_send`で、入力受付待ち中に拒否を検出すると未送信のエラーを返す。promptなし・`trust_project`指定なしの起動応答は入力受付を保証しない。`trust_project:true`では入力受付まで確認し、`startup.status`を返す。Grokのprivacy notice起動設定も同アダプターが所有する。実装の責務分担は[DESIGN](docs/DESIGN.md#failure-and-recovery)を参照。

Codex 0.155.1の「Approaching rate limits」model切替dialogは、通常の`pty_send`と`agent_configure`で同じsessionのまま一時的な**2. Keep current model**だけを選ぶ。入力受付を再確認してから本文または設定変更を進め、dispatch receiptの`pane_input_recovery`には`codex_rate_limit_model_switch_kept_current`を記録する。model切替と今後の表示抑止は選ばない。入力受付へ戻らなければ`CODEX_RATE_LIMIT_MODEL_SWITCH_RECOVERY_FAILED`となり、本文・設定変更は未送信。このdialogは`agent_approval`の対象ではなく、inspectは`reason="rate_limit_model_switch"`だけを返し、prompt digestとchoicesを出さない。

相関済みのClaudeのターンが`Do you want to proceed?`で止まった場合は、`claude_approval(action: "inspect", ...)`で実行中の操作と画面のSHA-256 digestを取得する。表示されたコマンドを確認してから、そのdigestと`approve_once`または`deny`を指定して`respond`する。中継は送信用のlockの下で操作と画面を確かめ直し、任意の入力や恒久許可は扱わない。実行中の印を保ち、promptを含まない本人だけが読める受領記録を残す。`pty_send(force: true)`でもこの境界は越えられない。

```text
agent_launch({ harness: "codex-cli", session_name: "codex1", cwd: "/repo",
              prompt: "port test/legacy.py to vitest",
              model: "gpt-5.6-sol", reasoning_effort: "high",
              write_scope: "test/ only; no commit" })
                                    → { session_id: "codex1", … }   # Codex が永続端末で稼働開始
pty_read("codex1", { screen: true })   → 何をしているか読む（トークン削減）
pty_send("codex1", "also fix the imports it broke")   # 非ブロックdispatch＝event_cursor入りreceipt
# Codex／Claude Code親には回答が自動で届く。それ以外の親:
$ aiterm-wait --session codex1 --cursor <event_cursor>   # exit 0=done / 3=timeout(未完了) / 4=closed / 7=error(APIエラー等でturn打ち切り)。回収は pty_read(agent_transcript:true)
                                    → 操舵し、Codex の次の入力境界で返る
```

正規のharness選択肢は[最初の実行](#最初の実行約60秒)の表にあります。

Antigravity CLI 1.4.10は通常ユーザーの認証とproject設定を使う。公式の`agy`を導入・認証してから起動する。modelはeffortを含むcatalogの完成IDを渡す。起動中の設定変更は同じ会話を保ち、端末の既定modelは変更前へ戻す。グローバルMCP設定は`~/.gemini/config/mcp_config.json`、Aitermの完了hookは`~/.gemini/config/hooks.json`の名前付き項目へ加算する。実行中の送信には、その席だけの`queuedMessages: "send-immediately"`設定を使う。Antigravityが親の時は返りの`wait_process`と`pty_read(agent_transcript:true)`で回収する。`/boost`は多エージェント実行であり`fast`切替ではない。`agent_goal`は現在`native_goal_adapter_not_implemented`を返す（CLIの`/goal`自体が無いという意味ではない）。LinuxとmacOSでの再認証は、共有資格とキャッシュを消す公式`/logout`の実行前に個別の確認を求める。作業フォルダーの信頼確認が先に出た場合は、同じ認証セッションで対象フォルダーと公式の選択肢を表示する。フォルダーを信頼できる場合に進むと、入力欄が開いた後に個別のログアウト確認が表示される。端末が消失した`antigravity-machine`席は、有効な保存記録があれば通常の`pty_send`または`agent_launch(require_existing_resume:true)`で元の会話を開く。保存記録が秘密の環境変数を必要とする場合は、先に起動時環境から渡して厳密な再開を行う。

OpenCode（`opencode-machine`）は`opencode acp`をmachine席として起動する。公式のOpenCode CLIを導入し、`agent_auth`（`allowed_providers`に提供元を1つ）で認証するか、提供元のAPI keyを`env_vars`で渡す。`model`は`<provider>/<model>`で必須、`allowed_providers`は席が使う提供元を限定する。ターン実行中の送信は、ほかのACPの席と同じくそのターンへ差し込む。`write_scope: "read-only"`の席はprojectのOpenCode設定を読み込まない（`AGENTS.md`・`CLAUDE.md`は読む）。`agent_goal`はOpenCode自身の`/goal`を操作し（token_budgetは無し）、`agent_auth`の`action:"logout"`は`allowed_providers`に挙げた1つの提供元の保存済みloginを削除する。契約は`docs/architecture/opencode-machine-adapter.md`。

Antigravity の `agent_models` は、本文を送らずに開いた ACP セッションからモデル系列・系列ごとの effort・既定モデルを取得する。

Cursorの`model`は`gpt-5.6-luna`のようなbase model、`reasoning_effort`は`high`のように別指定する。adapterは現行`model-effort` IDを`cursor-agent models`へ照合し、起動中変更はCursor標準model pickerのparameter editorを使う。不在時は別modelへfallbackしない。

新しい端末の環境は、その端末を開いたMCP processの環境で決まる（0.50.0から。ADR 0081）。tmuxのserverを
先に起こした別の呼び出し元の値は入らない。Aitermが端末ごとに付け直す`AITERM_SESSION_ID`・`AITERM_AGENT_*`は
継がない。harnessがMCP processへ渡す環境が少なければ、端末の環境もその分だけになる（Codexは既定で
`HOME`・`PATH`・`SHELL`・`TERM`。要る変数は`[mcp_servers.aiterm]`の`env_vars`で渡す）。

`env_vars`は環境変数の**名前**だけを並べるallowlistであり、name/value mapではない。aitermは
launcher起動時に現在のMCP processから各名前を読み、存在する値をshell quoteして、その1回のvendor
起動コマンドへ入れる。未設定名は省略し、shell変数名として不正な名前はsession作成前に失敗する。
名指しした値だけが`pty_list`の`env_keys`で読める。値はMCP tool引数には入らないが、
PTYの起動コマンドとして送られ、sessionの`.lastcmd`にも保持されるため、起動先vendorと同じOS userへ
到達する。秘密転送路ではなく、席identityやworkflow用の非secret変数だけに使う。

選んだharnessのCLIを公式経路で導入・認証しておく。Antigravityは公式の`agy`を使う。Cursorは`curl https://cursor.com/install -fsS | bash`、`agent login`、更新は`agent update`が公式経路で、Aitermは曖昧な`agent`でなく`cursor-agent`を起動する。Cursorの認証はPTYを作る前に確認するので、確認に失敗してもsessionは残らない。Claudeは起動前に確認せず（0.70.22）、ログインしていないClaudeは自身のログイン画面で止まる。別経路へはfallbackしない。
GrokのcredentialをAitermがlock、検査、書換えすることはない。継承した`GROK_AUTH_PATH`は空でない
絶対pathで、対象が存在すればそのままGrokへ渡す。内容・権限・linkの扱いはGrokが所有する。
既定auth fileの不在を許すのは`XAI_API_KEY`設定時だけである。

portable forkは任意である。`throughline_source_session`を使う場合、`prompt`は必須の新ミッションとなり、
`launch_operation_id`とは併用できない。aitermは`THROUGHLINE_BIN`、次に`PATH`からThroughlineを解決し、
`throughline handoff-context --session <id> --json`のcontextを固定区切りとミッションの前へそのまま置く。
任意の`throughline_supplement_file`はThroughline 0.10.8以降を必要とし、`--supplement-file <path>`として内容を読まずにそのまま渡し、
project束縛・検証・予算配分はThroughlineだけが所有する。この経路だけ`throughline >= 0.9.0`が必要で、元sessionのDB所属は変わらない。引数省略時には
Throughline自体が不要である。Throughlineが無い、または結果が不正／空の場合は、通常起動へfallbackせず明示的に失敗する。

エージェント間の隠れたプロトコルは無い。起動したharnessは利用者がattachできるもう1本の永続sessionであり、MCPクライアントが通常のPTY操作で駆動する。

## デモ

リポジトリ内で今このツールに実際に通した本物の採取——数値も省略マーカーも各 `is_complete` の判定も、すべてツール自身の出力で、モックではない。角括弧のメタ行は `pty_read` が実際に付けるもの（この日本語 README ではメタ行を実出力のまま載せている。英語版は可読性のため訳出している）。

長い出力を head+tail に畳む——中間を省いているのは私でなく reducer（166 → 56 トークン）:

```text
→ pty_send("demo", "seq 1 150")
→ pty_read("demo", { wait: true })
← 1
  2
  3
  ⋮  （head は 29 行目まで続く——この README では省略表示）
  … 〈102 行省略。全文は full=true、範囲は line_range="A:B"〉 …    ← ツール自身のマーカー
  ⋮  （tail は 132 行目から再開——この README では省略表示）
  149
  150
  [aiterm demo: 51 行 / ~56 tok (raw 152 行 / ~166 tok); 102 行 hidden] [is_complete=True via quiescent]
```

`grep` は、rtk の上限（全体 200 行・1 ファイル 25 行）に収まる間は grep の出力をそのまま返す。上限を超えた時だけ、コマンド別 reducer がファイルごとにまとめ、省いた分を書き添える:

```text
→ pty_send("demo", "grep -rn session src/")
→ pty_read("demo", { wait: true, rtk: true })
← 550 matches in 23 files:

  src/agent-resolver.ts:211:// …（長い行は検索語の周りを ~80 字だけ残す）
  …
  src/remote.ts:268:session_id: session, agent_transcript: true, raw: true,
    +4 more in src/remote.ts
  +7 more files
  [aiterm demo: rtk:grep 適用 / ~4286 tok (raw ~12546 tok)] [is_complete=True via quiescent]
```

ネストは「中へ送るただのテキスト」——同じ PTY の*中で* Python REPL に入る（`ssh host`・`docker exec -it … bash`・起動したコーディングエージェントの TUI も、まったく同じ要領でネストする）:

```text
→ pty_send("demo", "python3")
→ pty_read("demo", { until: ">>>" })              # 入れ子側のプロンプト = 「内側シェルが応答できる」
→ pty_send("demo", "print(sum(range(1_000_000)))")
→ pty_read("demo", { wait: true, until: ">>>" })
← 499999500000                                     [is_complete=True via until]
```

上の採取で私が触ったのは 2 本の `⋮` 行（長い head/tail を README 用に省略）と長すぎる grep 行 1 本の truncate だけ——`〈…〉` マーカー・トークン数・各 `is_complete` はツールが出した通り。（`until` は末尾スペース無しの `">>>"` を使う——採取されるプロンプトは末尾が削られるので `">>> "` だと外れて `timeout` に落ちる。）ネスト中は `until`（内側プロンプト）か `mark: true` を渡すこと——そこでは quiescence が原理的に効かないため（[完了検出](#完了検出5-層) / [既知の制約](#既知の制約バグではなく仕様)）。同じmultiplexer backendに人が `attach` すれば、これらをライブで覗ける（[人が覗く](#人が覗く)）。

## ヘッドレス: 端末に人が居ない

MCP クライアントが aiterm を stdio 越しにプログラムから駆動するので、上のすべては **端末に誰も座らないまま**動く。任意のMCP対応統括役が、自分と同じharnessを含む`agent_launch`を呼び、`pty_read`で結果を読んで次へ進める——無人で。これは、人が操作する端末が向かない場所にこそ aiterm が合うということ:

- **複数エージェントのオーケストレーション** — 統括役がサブタスクを Claude Code / Codex / Grok / Cursor / Antigravity harnessへ渡し、各々を専用の永続セッションに置き、全部を読み戻す。ComposerはCursorが選ぶmodelの一つ（`composer-2.5-fast`）。
- **CI** — ジョブのステップがエージェントを起こし、操作し、片付けられる。
- **cron** — スケジュール実行がエージェントを起動して出力を回収できる。

端末は本物で共有されているので、人が*割り込むことも*できる（[人が覗く](#人が覗く)）——が、人を必要とはしない。

## 組み込みシェルツールとの使い分け

MCP クライアントには最初からシェルツールが付いている。軽い用事はそれで足りるし、aiterm が活きる場面は別にある。その線引きを、同じコマンドで両方に通して確かめた。トークンの数え方は両側で揃えてある（文字数 ÷ 4、aiterm が実際に使う見積り式）ので、比較はフェアだ。

ちょっとしたコマンドなら、組み込みツールのほうが速い。`git log --oneline -5` を 1 回で返すのに対して、aiterm は `pty_send` と `pty_read` で 2 回のやり取りが要る。この 1 往復ぶんの差が、軽いコマンドではそのまま損になる（~7 秒 vs ~13 秒）。

出力が長いとき、あるいは状態を次の呼び出しへ持ち越したいときに、この 2 往復目が元を取る。

| コマンド | 組み込みシェル | aiterm | 判定 |
| --- | --- | --- | --- |
| `git log --oneline -5` | 1 回・~7 秒 | 2 回・~13 秒 | **シェル**（往復が少ない） |
| `npm test`（203 テスト） | ~4,292 tok | ~607 tok | **aiterm**（判定は残る） |
| `find node_modules -type f` | ~500 tok¹ | ~456 tok | 互角。aiterm は先頭も末尾も残す |
| `grep -rn "session" src/` | ~2,989 tok | ~1,096 tok | **aiterm**（長い行は切られる²） |

例えばこのリポジトリの 203 テストを走らせてみる。組み込みツールはログ 223 行をまるごと——~4,292 トークン——コンテキストに流し込む。aiterm は同じ出力を head+tail に畳んで ~607 トークンまで縮める。

```text
[aiterm demo: 51 行 / ~607 tok (raw 223 行 / ~4292 tok); 172 行 hidden] [is_complete=True via mark]
```

モデルに読ませるトークンは約 **7.1 分の 1** に減る。それでも判定は残る。畳んだ後の tail に `ℹ tests 203 / ℹ pass 203 / ℹ fail 0` がちゃんと載っている。削れたのは繰り返しのノイズで、ログを開いた目的の行は生きている。実行時間はほぼ同じなので、これだけ長いコマンドになると 2 往復の差は誤差に埋もれる。

aiterm はセッションの状態も持ち越せる。組み込みツールは呼び出しごとにまっさらなシェルを立てるので、cwd は毎回プロジェクト直下に戻り、環境変数も引き継がれない。試しに `cd /tmp && export BENCH_VAR=hello123` を送って、別の呼び出しで読み返してみる。

```text
組み込みシェル  →  var=                   # 空。env は消え、cwd はプロジェクト直下に戻る
aiterm          →  cwd=/tmp var=hello123  # 1 本の永続PTYが両方を保つ
```

cd でディレクトリを移り、環境変数を立て、ビルドを走らせる。ssh で一度ログインして、その接続のまま 10 個コマンドを打つ。REPL や起動したエージェントの TUI を 1 ターンずつ操作する。こういう流れは、1 本の永続PTYが状態を握っていて初めて成り立つ。端末に何かを覚えておいてほしいときは、aiterm を使う。

<sub>¹ いまのハーネスは ~192 KB の出力をいったんファイルに逃がして、先頭 ~2 KB だけを見せる。そのためトークン数はほぼ並ぶ。aiterm は行数を正確に返すうえ、あとから `line_range="A:B"` で好きな範囲（先頭でも末尾でも）を取り出せる。² `rtk` の grep 縮約は、rtk の上限（全体 200 行・1 ファイル 25 行）に収まる間は grep の出力をそのまま返す。上限を超えるとファイルごとにまとめ、長い行は検索語の周りを ~80 字だけ残し、あふれを `+N more in <file>`／`+N more files` にまとめる。大きな検索の全行をそのまま読みたいときは組み込みツールを使う。</sub>

## 既存手段との比較

aiterm は 2 つの系譜の交点にいる——端末を操作する MCP サーバと、より新しい「エージェント同士が共有端末越しに会話する」という発想（[aiterm の立ち位置](#aiterm-の立ち位置)参照）。各軸の並びはこうなる——相手が強い所も含めて、正直に。

|  | **aiterm-mcp** | 1 コマンド毎の往復<br/>(例: `mcp-server-commands`) | terminal / SSH / tmux MCP<br/>(例: `iterm-mcp`, `ssh-mcp`, `tmux-mcp`) | 共有 tmux でエージェント同士<br/>(例: `smux`) |
| --- | --- | --- | --- | --- |
| 永続セッション | ✅ tmux / psmux・再起動を跨ぐ | ❌ 毎回新シェル | ⚠️ まちまち | ✅ tmux |
| SSH / コンテナ / REPL | `pty_send` 1 回でネスト | 毎コマンド接続し直し | ⚠️ ツールが分かれがち | ✅ tmux（人が操作） |
| 1 コールで別エージェント起動 | ✅ `agent_launch(harness=…)` | ❌ | ❌ | ⚠️ 人が動かす tmux に CLI + skills で参加 |
| ヘッドレス（人が tmux に居ない） | ✅ MCP 駆動・プログラム的 | ✅ | ⚠️ まちまち | ❌ 人が tmux に居る前提 |
| MCP ネイティブ（任意の MCP クライアント） | ✅ `claude mcp add` 1 行 | ✅ | ✅（MCP なので） | ❌ tmux 設定 + CLI + Agent Skills |
| トークン削減読取 | ✅ コマンド別 reducer | ❌ 生出力 | ⚠️ ほぼ無し | ❌ 生 tmux |
| 完了検出 | 5 層: 終了 / `mark` / `until` / 静止 / timeout | 無し（毎回ブロック） | ⚠️ プロンプト一致・脆い | ❌ エージェントがペインを読む |
| 人が同時操作 | ✅ 共有socket／namespace（`attach`） | ❌ | ⚠️ まちまち | ✅（設計の芯） |

## aiterm の立ち位置

「エージェント同士が共有端末越しに会話する」は、それ自体が 1 つのカテゴリになりつつある——そして本当に良い発想だ。端末はどのコーディングエージェントも既に話せる普遍インタフェースで、専用のエージェント間プロトコルは要らない——シェル*そのもの*が共有面になる。`smux`（by @shawn_pana）はこの発想を、人が用意する 1 コマンドの共有 tmux 環境として広め、エージェントは `tmux-bridge` CLI と Agent Skills でそこに参加する。人が輪の中にいる共有ペインのワークフローに強く、実際に支持を集めている。

aiterm は同じ核心の洞察——端末を出会いの場にする——を取り、あえて 3 つの違う選択をした:

1. **ヘッドレスが前提。** aiterm は MCP 越しにプログラムから駆動されるので、「AI が別のエージェントを起動して操作する」のに *tmux に人が座らなくていい*——オーケストレーションのループ・CI ステップ・cron から動く。共有 tmux 系は人がキーボードの前に居ることを主軸にしていて（ドキュメントも対話的なペイン操作が中心）、無人運用は本来の姿ではない——aiterm はそれが本来の姿だ。
2. **MCP ネイティブ＝採用させるワークフローではない。** aiterm は stdio MCP サーバ: `claude mcp add` 1 行で、stdio を話す任意の MCP クライアントに構造化ツールとして刺さる（実機確認は Claude Code。Cursor / Cline / Claude Desktop も同じプロトコルなので同様に動くはず）。tmux 設定の採用も・ペイン操作の習得も・skills の導入も求めない——クライアントは既にツール呼び出しの仕方を知っている。
3. **エージェント起動が 1 回のツール呼び出しで完結する。** `agent_launch` が Claude Code・Codex・Grok・Cursor・Antigravity のいずれかを永続端末に起動し、すぐ操作できるセッションを返します。ペインを手動で並べたり貼り付けたりする必要はなく、起動・操作・読取のすべてを指揮元のモデルがツール呼び出しだけで完結できます。

その上に、生の tmux ブリッジには無い製品化レイヤが乗る: **トークン削減読取**と**5 層の完了検出**。これらは人が tmux に居るモデルを否定しない——人がどこに立つかについての、別の・補完的な賭けだ。

## ツール

### セッション観測と起動準備

`pty_open`の既定shellはPOSIXでbash、WindowsでPowerShell 7。通常PTYとagentの内側では
`AITERM_SESSION_ID`で自分のsessionを識別できる。端末は開いたMCP processの環境を継ぐ。`env_vars`は、そのうち
sessionへ登録する名前の配列で、`pty_list({ env_keys: ["JOB_OWNER"] })`は登録した非秘密キーだけを`environment`へ返す。
登録していない値と未設定値はnull。
一覧の`aiterm.pty-list-result.v1`は`observed_at`と`sessions`を持ち、各行に`session_id`、`current_command`、
`attached`、`width`、`height`、`harness`、`environment`を返す。従来のtextも維持する。
最後のsessionを閉じた直後は、終了中のserverの一覧を最長500msで再観測する場合がある。管理されたnative操作は、正常一覧または同socketの厳密な不在を確認できなければunknownを保つ。closeや送信は再実行しない。

`pty_observe({ session_id, cursor? })`は`aiterm.pty-observe-result.v1`で`exists`、`observed_at`、
`state`（busy／idle／blocked／dead／missing／unknown／hibernated）、`reason`、`pane_alive`、`harness_alive`を返す。
Windowsで新しく起動するClaude・Codex・Grok・Antigravityは、本人processが不在でも、同じ起動のCLIからshellへ戻った記録がなければ未確認を返す。送信は既存の準備待ちの期限を使い、貼付直前とEnter直前にも本人を確認する。旧版で起動したsessionの扱いは維持する。
`pane_process`と`harness_process`は別のidentityで、`process_identity`はagentならharness、通常PTYなら
一意な子process group leader、子がなければpaneを指す。identityは`pid`、`process_group_id`、
`started_identity`、`argv_digest`を持ち、特定不能はnull。WindowsのPIDはnative PIDで、process groupはnull。
開始識別はPOSIXの`LC_ALL=C ps lstart`、WindowsのUTC ISOミリ秒、argv digestはSHA-256のhexである。
native process照会の失敗には、照会種別、OS error code、子processの終了code/信号、出力byte数を添える。生出力・引数・資格は含めず、既存の拒否と終了codeは維持する。

`activity.cursor`を次の照会へ渡すと、`output_changed`と`cpu_delta_seconds`を返す。初回と再作成後はnull。
`cpu_seconds`は現在のsubtreeの累積値で、区間中にprocessが消えた場合、増分は観測できた分だけとなり
`cpu_delta_complete=false`を付ける。`background_cpu_seconds`、`background_cpu_delta_seconds`、
`background_cpu_delta_complete`はpane開始から60秒以降に生成された子孫だけの同じ観測で、起動時MCPを除外する。
`token_hint`は画面の直近token表示値またはnull。画面本文や生argvを解析する必要はない。

休止を確定した会話席は、同じsession ID・harness・会話ID・明示登録envを`pty_list`に残す。`pty_observe`は`state=hibernated`、`reason=idle_timeout`、`exists=true`を返す。pane/harnessの生存はfalse、process本人性3項目とtoken_hintはnull。未配送数と起動後process数は0、CPU累積は0、cursorと活動差分はnull。停止途中・復帰途中・失敗・native世代の不一致はunknownとする。休止席のcloseはCLIを起こさず論理席を消す。同名を明示した`agent_launch`は保存した会話と設定で再開し、harness・設定・project・明示env名の矛盾は入力前に`AGENT_RESUME_CONFLICT`で断る。`pty_open`で休止会話席を上書きしない。通常の`pty_read`・制御キー・承認操作は、休止中や世代未確定では`AGENT_RESUME_UNCONFIRMED`で断る。履歴は既存のtranscriptオプションで読める。停止ボタンは確定休止席を起こさず閉じずidleで返し、途中や不整合は拒否する。全対応OSのmanaged Claude/Codex初回起動も実端末の作成本人性を保持し、証拠欠測では休止しない。自動採番は論理席の名前も避ける。休止直前には実CLIの現在設定も確認し、不一致や確認不能なら席を保持する。Linux・macOS・Windowsのmanaged Claude/Codex会話席は最後の番の終了から30分で休止し、次の送信で同じ会話へ戻る。正の有限値の`AITERM_IDLE_MINUTES`で分数を変更できる。応答中・承認待ち・attach中・未配送・作業中の子孫・作成証拠欠測・設定未確認の席は保持する。他のharness、通常PTY、mounted execution graphは対象外。`aiterm-idle-check --session <name> --launch <32hex>`で同じ保護付き判定を一度実行できる。

Codexは復帰中にnativeの待機入力で番を始める場合がある。通常速度では、保存会話のproof、休止cursor後の新しい`task_started`、同じ生存native起動を確認したbusyだけを復帰完了とする。busy画面だけでは受理しない。この経路では利用者の作業を起動時processへ分類せず、post-startup数は未知、この起動の自動休止は無効のまま保つ。fastの復元には引き続きidleの入力欄が必要。失敗attemptは自動解除しない。復帰失敗は`isError: true`と、schema `aiterm.agent-resume-error.v1`、code `AGENT_RESUME_UNCONFIRMED`又は`AGENT_RESUME_FAILED`、`session_id`、`launch_id`、`input: "not_sent"`、`recovery: "inspect_session"`の`structuredContent`を返す。未送信は今回の本文だけを指し、CLI未起動や他のnative入力の未処理を意味しない。席を確認し、自動再送や再起動をしない。

agent sessionを閉じると失うものは、次の2項目で分かる。`activity.post_startup_process_count`は、harness自身のコマンド実行シェル（CLIがモデルのコマンドを走らせるために起こすシェル。Claudeの Bash tool（`run_in_background`を含む）、Codexのexec、Grok・Cursor・Antigravityのツールシェル）とその下のprocessの数。MCP、hook、中継、補助process、Aitermがprocess表を引くために起こすprocessは、どれだけ長く動いても数えない（ADR 0141、0.70.44。名前は旧い起動時スナップショットの規則から残している）。`pending_child_deliveries`は、そのsessionが親として待っていて、まだ届け終えていない
子の結果の数。呼び出した側が誰でも付く。どちらも、分からない時はnull（通常PTY、harnessのprocessを特定できない時。
processの数は0.48.0以前が起動したagentも）。別端末が旧版の時は項目ごと無い。nullと項目なしは「分からない」で、0ではない。

ほかの製品が、Codexの親へ回答を届ける時は、製品のhookを登録せずに`aiterm-parent-delivery`でAitermへ頼める。Aitermが登録したhookと
公式キューで届く。`codex verify --thread <uuid>`は親を確かめ、`steer`で設定を返す（`enabled`＝hookが登録・承認済みで親がhookの導入後に
起きている。`disabled`＝公式キューだけで、ターンが終わってから届く）。`codex submit --thread <uuid> --delivery <uuid> --text-file <file|->`は
本文を一度だけ渡し、公式キューの受付IDを返す。`codex state --thread <uuid> --delivery <uuid>`は届き方の事実を返す（`hook:"emitted"`と
`turn_id`＝hookがそのターンへ本文を入れた。`queued`＝今も公式キューにあるか）。結果は1行のJSONで、失敗は
`{ok:false, code, message, outcome_unknown}`とexit 1。配送IDは本文ごとに新しくする。対象はCodexの親だけ。
命令の場所は`aiterm-setup`が`~/.config/aiterm-mcp/delivery-provider.json`へ残す。Nodeの製品は`aiterm-steer-delivery`（0.3.0以上）の
`submitCodexParentAnswerViaAiterm`などから呼べる。

MCPの本体を初めて使う時まで起こさない中継の後ろにAitermを登録すると、眠っている本体は、終了した持ち主の配送を引き取れない。
`aiterm-delivery-wake --parent <codex|claude|cursor>`は、起こす必要があるかを返す。その種類の親の配送を、終了した持ち主が
持ったままならexit 0、そうでなければexit 1、引数の誤りはexit 2。何も出力せず、子processを起こさない。同じ判定を回す席のうち
1席だけが起こすよう、配送に印を付ける（引き取られないまま30秒過ぎたら、次の判定が印を取り直す）。`mcp-lazy`には、本体と同じ環境で
先行起動の判定として渡す。
`MCP_LAZY_WAKE_COMMAND='["/absolute/path/to/node","/absolute/path/to/aiterm-mcp/dist/delivery-wake-cli.js","--parent","claude"]'`
持ち主の開始時刻はLinuxでは`/proc`で照合する。それ以外のOSでは、pidがあれば生きている持ち主として扱う。

`aiterm-setup`は、中継（`mcp-lazy`）で包んだ同じ登録を作り直さない。commandが`mcp-lazy`で始まる名前の実行ファイルで、argsが直結の登録のcommand＋args（中継のflagを`--`の前に置いた形も含む）なら、Claude Code・Codex・Grok・Cursorの登録をそのまま残す。包んでいる本体のpathが違う時は、直結の登録へ書き直す。

`agent_launch({ harness, cwd, trust_project: true })`はpromptなしでも既知のworkspace・project hooks・MCP初期同意を
進め、入力受付とharness生存を確認して`startup.status="ready"`を返す。指定なしのpromptなし起動は`not_checked`。
project の初期同意には `trust_project: true` が要ります。これは実行時のコマンドやMCPの恒久的な承認ではありません。管理する席は無人で動くため、指定が無くても次の同意は通ります。

| Harness | `trust_project`なしで通るもの | `trust_project: true`が要るもの |
|---|---|---|
| Claude Code（`claude-machine`も同じ権限flagを付ける。画面は無い） | workspace信頼の画面、Bypass Permissionsの確認、初回の文字テーマ選択。席は`--dangerously-skip-permissions`で動き、user・project・localの設定を読む | project MCPサーバーの同意 |
| Codex | 更新案内の延期（`codex-machine`は未信頼のhookを動かさず、起動の受領に一覧を載せる） | ディレクトリ／フォルダの信頼とproject hooksの確認 |
| Grok Build | 席のcwdのfolder trust（`--trust`。`grok-machine`は信頼のflagを付けない） | Grokがなお出す信頼ダイアログ |
| Cursor | workspace信頼、MCPサーバー、tool呼び出し（`--trust --approve-mcps --force`。`cursor-machine`は`--approve-mcps --trust`） | 追加なし |
| Antigravity | tool権限（`--dangerously-skip-permissions`）。呼び手のfileを席へ書く時は、cwdと席のフォルダを`trustedWorkspaces`に載せる。`antigravity-machine`がtool権限を省くのは、書込み可の席で`auto_approve: true`の時だけ | cwdが一致するproject信頼ダイアログ |

信頼できないprojectは隔離した環境で開いてください。

承認方針が`never`でsandbox付きのCodex席は、`mcp_config`で渡したMCPサーバーの道具のうち承認の要るものを断ります。そのサーバーのentryに`approve: true`を付けると、承認なしで実行します（`codex-cli`と`codex-machine`のみ。読み取り専用の席には付けられません。端末はAiterm 0.70.221以降が必要です）。

起動準備は競合するmetadata保存が終わるのを待って続行する。端末回復と起動メニューの各キーでは世代・停止状態を再確認し、native起動が未確認になった場合は自動再実行せず診断用に保持する。
Claude Code初回起動の文字表示テーマ選択では、画面で選択済みの項目を確定して起動を続ける。
続いてログイン方式の選択が出た場合は`vendor_onboarding_required`を返す。公式の対話型Claude Code CLIで初回設定を完了する。
入力受付の待ちは30秒。混んだ端末でagentの画面がまだ描かれていない間に切れた時だけ、起動から50秒まで待つ。
それでも描かれなければ、今までと同じく未送信（`initial_prompt=not_sent`）で返り、sessionは残る。
Codexの会話復帰は、画面の一部が先に描かれていても、連続安定確認を含めて既定50秒待つ。呼出元が明示した期限を優先する。新規起動と復帰後の通常dispatchの既定値は従来どおり。この予算は準備段階だけに適用し、RPC全体の所要時間を保証しない。
通常の安定確認は連続11回、または2回以上の連続した入力待ち観測が既定5秒を隔てて成立すれば通る。観測が遅い時も期限を延ばさず、最初と最後の読取完了時刻を使う。最初の読取自身の時間は期間へ含めない。完了済みturnの既存の2回確認は保持する。
入力待ち予算は`pty_send`全体の上限ではなく、送信順の待ち・復帰・dispatchは別の段階。MCP要求の取消しだけではnative入力の取消しを保証しない。時間切れの送信結果は不明として保持し、本文を再送しない。
WindowsのCodexもhook確認を認識し、npm shim経由の起動を一つのharnessとして識別する。
初手の`initial_prompt.status`は`not_requested`／`not_sent`／`submitted_unconfirmed`／`started`を区別する。
未送信の失敗もsession付きstructuredContentを保持する。
`submitted_unconfirmed`（promptは入力欄を離れたが、確認時間の内に開始を見られなかった）は誤りにしない。`isError`は付かず、
本文に未確認の案内が付く。sessionは立っていて、親への配送も登録済み。未確認のpromptを再送せず、agentも起動し直さず、
返ったcursorか`pty_observe`で観測する。

Codexの実行中承認は`agent_approval({ action: "inspect", session_id })`の`prompt`と`choices`を確認し、
`respond`へ`observed_prompt_digest`と`approval_choice`（`approve_once`／`deny`）を渡す。
未知・変更済みのdialogは`status="blocked"`と`isError:true`で返し、入力しない。恒久許可は扱わない。
Claudeの相関済み承認は既存の`claude_approval`を使う。

| ツール | 役割 | 主な引数 | 安全上の既定 |
| --- | --- | --- | --- |
| `pty_open` | 端末を1個開き`session_id`を返す | `name?`, `shell?`, `env_vars?` | 端末を作る。休眠中のagent席は置き換えられない |
| `pty_send` | テキストを送る。agent sessionでは子のturnが実行中なら現在のturnへ差し込み（`agent_steer`）、それ以外は非ブロックdispatchとして`event_cursor`を返す（`agent_dispatch`）。差し込みでGrokが待ち行列へ入れない時とCursorの入力欄に残った時は失敗する | `session_id`, `text`, `enter=true`, `mark`, `force`, `require_agent=false`, `preface`, `rtk`, `raw` | コマンドの内容は審査しない。`raw`でなければESCと貼付終端を除去。`force`は既定OFF |
| `pty_read` | 出力を削減して読む（既定は増分） | `session_id`, `wait`, `until`, `until_regex`, `timeout`, `screen`, `full`, `lines`, `line_range`, `raw`, `rtk`, `agent_transcript`, `operation_id`, `input_id`, `input_ref` | 読取り。`raw`でなければ制御文字を無害化 |
| `pty_key` | 制御キーを送る | `session_id`, `key`（`C-c`/`Enter`/`Up`…） | 端末に作用する（`C-c`は中断）。固定中の席のAlt+Pは拒否 |
| `pty_close` | 冪等に閉じ、`closed` / `already_closed`を返す。`hibernate:true`はClaude・Codexのagent席を閉じずに休止し、会話を残して`hibernated`を返す | `session_id`, `hibernate?` | **破壊的**。sessionを終了しログを破棄。`hibernate`は既定OFF |
| `pty_list` | textと構造化したsession一覧。管理対象の起動ID `launch_id` は一覧取得時の値で、通常PTYやmetadata不明時はnull、旧remote版は省略。操作前の最新の紐付け確認は引き続き必要。明示した非秘密環境変数も照会できる。`include`で、agent席の今の番（`turn`）と終わっていない自分の仕事（`own_work`）を足せる。`vanished`を付けると、端末が無くなった席を全harness分載せる。`unreadable_sessions`は、記録を読めないagent席の名前 | `env_keys?`, `include?` | 読取り。環境値は登録分だけを返す |
| `pty_observe` | pane／harnessの生存、native process identity、状態と活動 | `session_id`, `cursor?` | 読取り |
| `agent_launch` | harnessとmodelを別軸で選ぶ正規agent起動入口 | `harness`, `prompt?`, `model?`, `reasoning_effort?`, `fast?`, `cwd?`, `write_scope?`, `trust_project?`, `env_vars?`, `throughline_source_session?`, `throughline_supplement_file?` | 通常のharness権限でプロセスを起動。`fast`は既定OFF。`write_scope`は指定時だけ制限 |
| `agent_wait` | 既存のMCP接続上で1席のターン終了を待つ（返りは`aiterm-wait`と同じ）。`wait_ms:0`は一度だけ観測する | `session_id`, `cursor?`, `operation_id?`, `input_ref?`, `input_id?`, `expected_launch_id?`, `wait_ms?`, `include_answer?` | 読取り |
| `agent_stop` | 指定sessionとその呼出先へ末端から通常の停止キーを送る。`sent`はキーの送信結果で、終了の証明ではない | `session_id`又は`session_ids`, `pause_goals?`, `remote?` | ターンを中断する。`pause_goals`は利用者のgoalの出所がある時だけ |
| `agent_goal` | session と起動を指定して、CLI自身のgoalを読取り・操作する | `session_id`, `launch_id`, `action`, `expected_thread_id?`, `objective?`, `token_budget?` | `inspect`は読取り。変更には利用者由来の確認が必要 |
| `agent_auth` | 公式CLIの認証を開始・確認・取消・応答・キー入力・ログアウトし、公式URL・device code・入力待ちを返す | `harness`, `action`, `session_id?`, `cwd?`, `env_vars?`, `relogin?`, `expected_binding?`, `expected_prompt_digest?`, `response?`, `text?`, `submit?`, `key?` | CLIのログイン状態を変える。`logout`は保存済みloginを削除 |
| `agent_models` | harnessが今選べるmodelとreasoning effortを、そのharness自身の一覧からpromptを送らずに取得 | `harness`, `cwd?`, `include_hidden?`, `configuration_root?`, `claude_login?`（claude-code） | 読取り。promptは送らない |
| `agent_approval` | Codexの現在の承認を検査し、単発許可・拒否を送る | `action`, `session_id`, `approval_choice?`, `observed_prompt_digest?` | `approve_once`／`deny`の一回限り。promptのdigestに束縛 |
| `claude_agent` | `agent_launch`の`claude-code`を呼ぶdeprecated互換alias | 旧launcher引数 | `agent_launch`と同じ |
| `codex_agent` | `agent_launch`の`codex-cli`を呼ぶdeprecated互換alias | 旧launcher引数 | `agent_launch`と同じ |
| `grok_agent` | `agent_launch`の`grok-cli`を呼ぶdeprecated互換alias（`composer_agent`は0.41.0で削除。Composerは`cursor-cli`で使う） | 旧launcher引数 | `agent_launch`と同じ |
| `agent_configure` | 起動中のClaude／Codex／Grok／Cursor／Antigravityを再起動せずmodel／effort／fast変更。席のmodel／effortの固定・解除もする | `session_id`, `model?`, `reasoning_effort?`, `fast?`, `action?`, `request?`, `configuration_lock?`, `configuration_lock_key?` | 稼働中の席を変更する。固定中はkeyが必要 |
| `claude_turn` | 相関済みClaude operationをdispatch（issue）または回収（recover） | `action`, `session_id`, `operation_id`, `text?` | `issue`はターンを送る。`recover`は回収だけ |
| `claude_approval` | 現在表示中の相関済みClaude承認UIを検査または応答 | `action`, `session_id`, `operation_id?`, `approval_choice?`, `observed_prompt_digest?` | `approve_once`／`deny`だけ。画面digestが必須で、恒久許可は無い |
| `stream_read` | machine席のプロトコルの行を、データのまま読む | `session_id`, `cursor?`, `max_lines?`, `wait_ms?` | 読取り |
| `stream_send` | machine席へuser・control・responseの行を送る | `session_id`, `lines`, `expected_launch_id?` | machine席へ書き込む。`expected_launch_id`で起動を固定 |
| `image_read` | 席の端末にある画像1枚（png、jpeg、gif、webp。100 MiBまで）を、作業フォルダか一時フォルダの中から読む | `session_id`, `path`, `offset?`, `length?` | 読取り。席の作業・一時フォルダ内に限る |
| `image_put` | Aiterm同士で画像を端末の一時フォルダへ中継する。呼び手は`pty_send`の`image`を使う | `data_base64`, `upload_id?`, `offset?`, `final?` | 一時フォルダに画像を書き込む |
| `ensure_forward` | 逆向きSSH転送を切り離したprocessで保ち、相手側のportを返す | `id`, `to`, `remote?`, `remote_port?` | 切り離したSSH processを起動。転送先は`127.0.0.1`だけ |
| `release_forward` | この転送が自分にはもう要らないと伝える | `id` | 自分のkeep-aliveを外すだけ |
| `forward_status` | 転送のport、準備状態、`ready_at`を読むだけ | `id` | 読取り |
| `diagnostics` | 機械可読 JSON による read-only factory readiness | （なし） | 読取り。path・秘密・PTY出力は含まない |

### コマンドラインツール

packageは13個のコマンドを導入します。引数は各コマンドの`--help`で確認できます。

| コマンド | 用途 | モードと安全性 |
| --- | --- | --- |
| `aiterm-mcp` | stdio MCPサーバ | 上のツールを公開。作用はツールごと |
| `aiterm-setup` | 依存準備・client登録・hook | packageとユーザー設定を**変更**。`--codex-steer status`は確認、`hook-entries`は出力用 |
| `aiterm-update` | この端末とSSH接続先の更新 | 各対象へ**インストール**しsetupを再実行。`--check`は読取りのみ |
| `aiterm-wait` | agentのターン完了を待つ | 読取り専用の観測 |
| `aiterm-runtime-errors` | ローカルのruntime errorと報告 | `snapshot`と`reporting status`は読取り。`ack`・`resolve`・`reopen`・`reporting enable\|disable`は状態を変更。`report`は送信（有効化時のみ。既定OFF） |
| `aiterm-parent-delivery` | 他製品向けの親配送の入口（Codex親） | `provider`・`verify`・`state`は確認。`submit`は親threadへ回答を**投入** |
| `aiterm-delivery-wake` | 休眠中のMCPサーバを起こすべきか判定 | exit 0=起こす／1=そのまま。書くのは起こし役の印だけ |
| `aiterm-idle-check` | idle休眠の判定を一回実行 | idleの席を**休眠させることがある** |
| `aiterm-resume-state` | オフライン復帰状態の保存と復元（Linux／Codex） | `checkpoint`は書出し、`restore`は状態を**書込み** |
| `aiterm-remote-terminal` | リモート端末の接続設定・導入・`serve` | `status`・`probe`・`path-status`・`list-dirs`・`transcript-read`・`export`は読取り。`register`・`trust-confirm`・`credential-load`・`authorize-key`・`install-key`・`install-aiterm`・`provision`・`make-dir`・`retire-stale`・`prune-runtimes`は**変更**。`command`と`serve`は操作内容による |
| `aiterm-remote` | `aiterm-remote-terminal`と同じprogramの中立名 | 上と同じ |
| `aiterm-transcript-read` | 席の完了済みtranscriptを読む（ローカル／固定SSH）。Claude Codeは元の行、ほかのharnessは質問と回答 | 読取り専用 |
| `aiterm-session-alive` | sessionが生きているか確認 | 読取り専用。exit 0=あり／1=無し／2=不明 |

`diagnostics` は PTY やエージェントを起動しない。パッケージ版、MCP 呼出 readiness、read-only な PTY 一覧要約、bounded runtime-error-store status、任意 vendor launcher の可用性だけを返す。path・環境値・認証情報・コマンド本文・PTY 出力・raw log は意図的に返さない。通常未設定の任意依存は `not_applicable`、安全に確定できない状態は `unverified` と表す。

`diagnostics({format:"v2"})`は同じ2つのtextを保ち、第1textを`aiterm-mcp.factory-diagnostics.v2`にする。`pty_list`には固定`reason_code`（`listed`／`socket_absent`／`dependency_unavailable`／`permission_denied`／`timeout`／`output_limit`／`signal`／`native_failure`）と`timeout_ms:5000`を追加する。binary解決とread-only一覧1回で共通5000msのsubprocess予算・1MiB出力上限を使い、PTYは作らない。不在はexit1・空stdout・選択socketの完全一致した不在文言が揃う場合だけ。他socket・権限/接続拒否・相反出力・未知はunverifiedのまま、生文言は返さない。`{}`／`{format:"v1"}`は既存fieldとschemaを維持し、不在判定だけを厳密化する。v2使用前に同接続のtoolが`format`を宣言していることと返却v2 schemaを確認する。旧serverは未知引数を捨て得る。vendor解決とruntime storeは既存の別の有限期限を持ち、5000msはPTY subprocessの予算であってMCP全体又はOSのhard realtime保証ではない。

結果のtextは2つある。1つ目は上の内容で、項目を固定したfactory向けのJSON（`aiterm-mcp.factory-diagnostics.v1`）。2つ目は親配送hookの状態（`aiterm-mcp.parent-delivery-diagnostics.v1`）で、Claude Code・Cursorそれぞれの`status`（`ready`／`setup_required`／`not_applicable`／`unverified`）と`reason_code`、呼出元のclientに当たる`caller_status`を返す。`caller_status`が`setup_required`なら、そのclientからのagent送信は拒否されるので`aiterm-setup`を実行する。hookの状態は1つ目の`overall`には含めない。

### ローカル runtime error snapshot

`aiterm-runtime-errors snapshot` は dotagents factory adapter 向けに、製品所有のローカル snapshot を機械可読 JSON で返す。canonical dotagents factory-reporter config が schema-exact、host profile が実行 OS と一致し、`collection.enabled` が JSON boolean `true` の時だけ収集する。reporting field は schema 検証するが endpoint/credential file へ接続・読取せず network I/O も行わない。観測 API は core owner layer の固定3 code（PTY dependency・persistence・任意 vendor launcher）だけを受け、保存するのも固定 template と aggregate metadata（SHA-256 fingerprint、count、first/last、status、monotonic sequence）だけ。exception、stderr/stdout、stack、prompt、PTY/transcript/event body、path、任意 context は受け付けない。保存済み JSON も top/record exact・固定定義一致・fingerprint 再計算を通し、明示 DTO だけを返す。

consumer は `aiterm-runtime-errors snapshot` を読み、durable ingestion 後に `aiterm-runtime-errors ack --cursor N` を呼ぶ。運用上の明示操作は `resolve|reopen --fingerprint SHA256`。MCP からの収集・diagnostic read は timeout 付き child process に隔離し、FIFOや停止 filesystem が端末本体を止めない。store mutation は期限付き bakery ticket queue で直列化する。各waiterは PID＋process start identity＋owner token を持つ再利用されない固有ticketを所有するため、死んだownerだけを固有名で除去でき、固定path回収のABAを作らない。queueの期限は正常な前任者を含む総待ち時間ではなく、同じ先頭ownerが進まない時間を測る。通常pollはprocessの生存確認だけを行い、process start identityはblockerがstallした時に照合する。POSIX state は `$XDG_STATE_HOME/aiterm-mcp/`（既定 `~/.local/state/aiterm-mcp/`）へ atomic replacement で置き、every read で owner/mode を再検証する。Windows native は `%LOCALAPPDATA%\aiterm-mcp\` で current SID の非継承 FullControl ACE 1件だけへ DACL を再構築し readback する。今回 Windows は path/DACL/timeout の純粋テストだけであり、新しい実機統合成功は主張しない。

### BugHubへの報告（既定では無効）

Aitermは、既定では実行時エラーをどこへも送らない。送るのは、次の2つがそろった端末だけ。

1. `aiterm-runtime-errors reporting enable` で明示して有効にした。
2. 署名の手段がある。優先は署名設定 `~/.config/aiterm-mcp/runtime-error-signing.json`（Windowsは `%LOCALAPPDATA%\aiterm-mcp\runtime-error-signing.json`）。秘密は無く、鍵は認証仲介の中にだけある（ADR 0145、ES256）。端末を切り替えるまでの予備として、BugHubの持ち主が置いた合鍵のファイルがある（POSIXは `~/.config/bughub/product-credentials/aiterm-mcp.json`、Windowsは `%LOCALAPPDATA%\bughub\product-credentials\aiterm-mcp.json`）。本人だけが読める通常のファイルでなければ読まない。

宛先は合鍵のファイルから読む。送る中身は、エラーのコード・回数・最初と最後の時刻・版・重さ・解決の印だけで、prompt・path・stackは保存も送信もしない。送るのは別processで、MCP processは通信しない。きっかけは、エラーを記録した時・解決や開き直しをした時・MCPの起動時（未報告がある時だけ、多くても1時間に1回）と、`aiterm-runtime-errors report`（その場で1回、1分に1回まで）。応答の署名まで確かめた時だけ受け取り済みにし、確かめられない時は次の機会に送り直す。

`aiterm-runtime-errors reporting status` は、有効・無効、合鍵の状態（`ready`／`missing`／`rejected`）、未報告の件数、最後の送信の結果を返す。止める時は `aiterm-runtime-errors reporting disable`。報告を有効にした端末は、工場の収集設定が無くても記録が有効になる。

### 対話エージェントharness

`agent_launch`は選んだharnessの対話TUIを新しい永続PTYに起動し、`session_id`を返す。harnessはagent loop・認証・hook・session・transcriptを所有し、modelは独立。以後は他sessionと同じ`pty_read`／`pty_send`で操作する。

`agent_configure({ session_id, model?, reasoning_effort?, fast? })`はharness標準操作で起動中のClaude／Codex／Grok／Cursor／Antigravityを変更し、PTYと会話contextを維持する。

起動する側は、席のmodel／effortを固定できる: `agent_configure({ session_id, configuration_lock: "lock" | "unlock", configuration_lock_key })`（keyは印字可能なASCII 16〜128文字。AitermはそのSHA-256だけを起動ごとに保持する）。固定中は、keyを持たない次の呼び出しを`AGENT_CONFIGURATION_LOCKED`で断り、何も打鍵しない: `model`／`reasoning_effort`を指定した`agent_configure`、`/model`・`/models`・`/effort`・`/reasoning`で始まる`pty_send`、`pty_key`のAlt+P。一致する`configuration_lock_key`を付けた`agent_configure`は通り、`fast`、通常の文章、人が端末へ打つ入力は影響を受けない。解除はkeyで行うか、席を閉じる。keyは起動する側で保管し、席のAIへ渡さない。

新しいconsumerは初回前に原要求の`request`（UUID・期待launch・設定digest）を保存し、`action: "reconcile"`で保存結果だけを照会できる。発行前に同じ接続のtool schema対応を確認し、未提供なら未発行として止める。handler終端だけで発行済みnative入力の後発作用を除外せず、現在設定の観測も未対応と明示する。追跡付きapplyはPOSIX・対象へのlocal接続に限定する。原要求bindingが欠けた旧事故は救済しない。[原要求と照会の契約](docs/configure-reconcile.md)を参照。

Codex v1のgoalがactiveの席では、`agent_configure`がgoalを一時停止し、現在の番の終了記録を最長30分待ってから設定を替え、同じgoalを再開します。番を待つ間も差し込みは通ります。途中で変更されたgoalは保持し、再開できなかった時は設定変更の結果とgoalの状態をエラー本文に残します。他のharnessでは通常の入力待ち上限を維持するため、番が続くgoalは停止または完了にしてから設定を替えてください。

Codexでmodelだけを変更する場合は、標準の選択画面から現在のeffortを読み、同じ値を明示的に選びます。現在値を読めない場合や変更先で選べない場合は、別の値へ置き換えず失敗します。

長寿命Codexでは状態footerの空白入りモデル表示名も認識し、起動headerが画面外へ流れた後も入力欄の受付を維持する。

model IDは各harnessの正規catalogを使う。ClaudeのaliasとCodexのIDと異なるpicker名はcatalogの表示名へ結び、Cursorは完成ID又はそのIDに対応するeffortの組だけを認める。固定のモデル許可表や別modelへの置換は加えない。Codexの成功には指定ID・effortに一致する新しいnative変更通知が必要。

全5harnessの設定変更失敗は、`isError: true`と元エラー文を保ち、`structuredContent: { schema: "aiterm.agent-configure-error.v1", session_id, outcome, effect }`を返す。`not_applied`／`not_started`は当該要求のmodel・effort・fast変更を発行し得る前の拒否。`outcome_unknown`／`possible`は変更を発行した可能性があり、一部変更後の別項目失敗も含むので自動再送しない。以前の実設定の証明や別要求の不確定解除には使わない。この型付き結果を持たない旧serverの失敗は未確認として扱う。成功の`aiterm.agent-configure-result.v1`は維持する。

**ファスト（`fast`）。** 各harnessの、費用や利用量を多く払って応答を速くする切り替え（Claude Codeの`/fast`、Codexの速度の段、GrokとCursorのfast版のmodel）を、席ごとに切り替える（ADR 0114）。

- 席は必ず通常の速度で起きる。`agent_launch`の`fast`を省いた時とfalseは同じで、利用者の設定にファストが残っていても通常で始まる。`fast: true`は通常で起こしてから、その席を切り替える。
- 席のmodel／effortの固定（0.70.71）: 起動する側が`agent_configure({ session_id, configuration_lock: "lock"|"unlock", configuration_lock_key })`で固定・解除する。固定中は、keyの無い`agent_configure`によるmodel／effortの変更、`/model`・`/models`・`/effort`・`/reasoning`で始まる`pty_send`、`pty_key`のAlt+Pを`AGENT_CONFIGURATION_LOCKED`で断る。keyを付けた`agent_configure`、`fast`、通常の文章、人が端末へ打つ文字は通る。
- `agent_configure({ session_id, fast })`は、動いている席を起こし直さずに切り替える。`fast`だけでも渡せる。省略は、その席の今の状態を変えない。
- 切り替えは席だけに留める。harnessの切り替えの命令は利用者の既定（`~/.claude/settings.json`の`fastMode`、`~/.codex/config.toml`の`service_tier`、`~/.grok/config.toml`の`[models]`）も書き換えるので、Aitermが切り替えの直前の値へ戻す。Grokは起動の`--model`でも既定を書くので、起動の前後でも戻す。
- 返りの`fast`は、切り替えた後の実際の状態。`agent_models`のmodelごとの`fast`が、そのmodelで切り替えられるかを示す（GrokとCursorのfast版は別のmodelとして並ばず、元のmodelの`fast: true`になる）。最上位の`fast_unavailable`は、アカウントの都合でどのmodelでも使えない時の訳。
- 断りは文の先頭の符号で分かる: `FAST_MODE_NOT_SUPPORTED`（そのmodelは対応していない）、`FAST_MODE_UNAVAILABLE`（アカウントや契約で使えない）、`FAST_MODE_MODEL_CONFLICT`（modelへfast版のIDを書いて`fast: false`を渡した）、`FAST_MODE_UNCONFIRMED`（切り替えた後の状態を確かめられない）。起動で`FAST_MODE_UNAVAILABLE`・`FAST_MODE_UNCONFIRMED`になった時は、起動を断らずに通常の速度で起こし、返りを`fast: false`、`fast_error: { code, message }`にする。

Claude Codeの席でmodelを替える時は、`/model`の選択画面で`s`（この会話だけ）を使う。`/model <name>`や`/effort <value>`は、選んだ値を端末の`~/.claude/settings.json`へ新しい会話の既定として保存するので入力しない（ADR 0111）。この選び方が無い版、選択画面に無いmodel、そのmodelで選べないeffortは、何も変えずに断る（`CLAUDE_MODEL_SESSION_ONLY_UNAVAILABLE`、`CLAUDE_MODEL_NOT_IN_PICKER`、`CLAUDE_EFFORT_NOT_SELECTABLE`）。席を閉じて作り直すと端末の既定に戻るので、作り直す時は同じ`model`と`reasoning_effort`を`agent_launch`へ渡す。

`agent_auth({ harness, action:"start"|"status"|"cancel"|"respond"|"input"|"logout", session_id?, cwd?, env_vars?, relogin?, expected_binding?, response? })`は、各harnessの公式CLIで認証を進める。Claudeは`claude auth login`、CodexとGrokは`login --device-auth`、Cursorは`NO_OPEN_BROWSER=1 cursor-agent login`、Antigravityは自身の`agy`のTUIでのサインインを使い、資格情報は各CLIだけが保存する。Aitermは資格情報を読取り・copy・編集せず、独自OAuthも実装しない。`remote`は他toolと同じ標準対応。`action:"input"`は認証PTYへ`text`（`submit`併用可）か指定の`key`を1つ打ち、`action:"logout"`は公式CLIに保存済みのログインを削除させる。

認証UIは追加の`auth_ui`を使う。`stage`は`open_url` / `device_code` / `paste_code` / `select` / `waiting` / `complete` / `failed` / `unavailable`。公式URL・表示code・具体的な選択ラベル・入力種別をNativeが返し、`input_required`だけから入力内容や端末キーを推測しない。`respond`は直近の`auth_ui.binding`を`expected_binding`へ渡し、`expected_prompt_digest`には同じ`auth_ui.prompt_digest`を渡す。`response:{kind:"authorization_code",value}`または`{kind:"choice",id}`を同じ認証flowへ送る。認証コードを`pty_send`へ渡さない。専用入力はlastcmd・通常turn・paneログ・argv・一時fileへコードを保存せず、CLIの画面echoもpaneログへ保存しない。未発行と入力後不明は構造化errorの`effect:not_issued|unknown`で区別し、自動再送しない。legacy flowの`launch_id:null`は実native識別情報で照合し、UUIDを補わない。Windowsの専用入力は前面所有確認が未受入のため`not_issued`で拒否する。

コード入力後は同じ認証世代の状態を最大3秒確認する。画面更新後のwaitingは処理待ちで、認証成功を意味しない。入力待ちが変わらない・世代が変わる・状態を読めない場合はunknownを保ち、入力を再送しない。

認証processの端末切断が終了コード確定に先行した時は、同じ世代の終了コード・signalを3秒の期限付きで確認する。signal終了や非0は失敗を保ち、0でも公式statusを確認する。期限まで不明、session消失・交代は成功にせず、ログインの再起動や入力再送は行わない。

`start`は、公式の状態が認証済みなら何も起こさず`authenticated`（`session_id:null`）を返す。`relogin:true`を付けると、認証済みに見えても公式ログインを開始し、`session_id`付きの結果を返す。別のアカウントへ入り直す時と、ログインの期限切れを状態から見抜けない時に使う。Aitermは資格情報を消さず、置き換えは公式CLIが行う。`auth.json`に保存するCodexのログインは、Aitermが一時の`CODEX_HOME`で新しいログインを行い、確認できた時だけfileを差し替えるので、`cancel`しても元のログインが残る。keyringに保存するCodexのログインとAntigravityは、ログインを始めた時点で元のログインが消え、`cancel`しても戻らない（`relogin_safety: "destructive"`）。Claude CodeとCursorは、途中で`cancel`すれば元の資格情報が残る（無効な資格情報で確認）。

`status`（sessionなし）は、公式CLIに今の状態を聞く。

| harness | 聞き方 | 期限が切れたログイン |
|---|---|---|
| Codex | `codex login status`が「Logged in」の時、公式App Serverの`getAuthStatus`→`account/read` | `blocked`（`account`が`null`）。`codex login status`だけでは「Logged in」のままで見抜けない |
| Claude Code | `claude auth status --json` | **見抜けない**（公式の答えが`loggedIn:true`のまま）。起動は通り、最初のturnが認証の誤りで終わる |
| Grok | `grok models`（状態の命令は無い） | `blocked`（`You are not authenticated.`）。Grokは使えない資格情報を自分で消す |
| Cursor | `cursor-agent status` | `failed`（`Logged in (unable to fetch user details)`。期限切れか通信できないかは区別できない）。`relogin:true`で入り直す |
| Antigravity | `agy models` | CLIがサインインを求めれば`blocked`。状態を読めなければ`failed` |

結果は`aiterm.agent-auth-result.v1`。`status`は`waiting`／`authenticated`／`blocked`／`failed`、`session_id`・`url`・`user_code`・`input_required`・`message`を返す。`start`のsession IDを保存して`status`へ渡す。公式HTTPS URLと明示device codeだけを返し、CLIの生出力・token・OAuth callback codeを結果へ載せない。`auth_ui`の安全な案内だけを表示し、入力は同じbindingとprompt_digestを持つ専用respondへ渡す。生画面や通常PTY入力へ認証コードを中継しない。

Grokには公式認証status commandが無いため、session付きの確認は公式loginのexit 0を正本にし、session無しの確認は公式`models`の認証要求を照合し、不明なら成功扱いしない。他harnessは公式statusも照合する。Claudeは認証後の公式初回案内を同じsessionで進め、選択待ちは`blocked`／`input_required:true`で返す。`authenticated`は認証結果であり、`agent_launch`の起動準備完了は別途確認する。`cancel`は指定した認証sessionだけを閉じ、資格情報を削除しない。

PTYが消失した場合は、相関記録の有無にかかわらず`status`が`failed`、`cancel`が既に終了・取消済みを示す`blocked`を返し、どちらも`session_id:null`となる。保存したsession IDを解除して`start`で再開始できる。生存中の通常PTYやharness不一致、記録の破損・読取り失敗はエラーを返す。

Claude認証は公式claude.com/cai/oauth/authorizeのPKCE要求と非秘密のcode=true表示flagを認証URLとして返す。callback認可codeやtokenは除外し、共通URL credential filterは変更しない。

`agent_models({ harness, cwd?, include_hidden?, configuration_root?, claude_login? })`は、導入済みのharnessが今選べるmodel IDとreasoning effortを返す。画面の候補を、実際にagentを動かす端末の一覧から作れる。各harness自身の一覧を読むだけで、promptもturnも送らない。

| `harness` | 取得元 | 補足 |
| --- | --- | --- |
| `codex-cli` | App Serverの`model/list` | modelごとのeffortと既定effort。`include_hidden: true`でCodexが隠すmodelも返す |
| `claude-code` | stream-jsonの制御要求`initialize`（Agent SDKの`supportedModels()`と同じ`models`） | hookとMCP serverを止め、sessionを保存しない。Claude Codeは`--effort ultracode`を受け付けるが一覧は返さないため、effort対応modelへ`ultracode`を足し、`adapter_efforts`で示す |
| `grok-cli` | `grok agent stdio`の`initialize`（`_meta.modelState`） | modelごとのeffort。sessionは作らない |
| `cursor-cli` | `cursor-agent models` | 素のmodel IDと、Aitermが`<model>-<effort>`へ連結できるeffortへ分ける。`-fast`版とeffortが途中に入るIDは候補にしない。使う時は完成形をeffortなしで`model`に渡す |
| `antigravity-cli` | 本文を送らずに開いたACPセッション（`agy acp`） | IDはモデル系列。effortは別に渡す（effortを含む旧IDも受け付ける） |

結果（`aiterm.agent-models.v1`）は`{ harness, source, harness_version, default_model, efforts, adapter_efforts, fast_unavailable, models: [{ id, display_name, efforts, default_effort, hidden, fast }] }`。`id`とeffortはそのまま`agent_launch`／`agent_configure`へ渡せる。上位の`efforts`は全modelの和。取得不能は`MODEL_CATALOG_UNAVAILABLE`、形式異常は`MODEL_CATALOG_INVALID`で、別の一覧へfallbackしない。`remote`を付けると、その端末のharnessの一覧を返す。

```json
{ "name": "agent_models", "arguments": { "harness": "grok-cli" } }
```

| `harness` | 起動するもの | modelの扱い |
| --- | --- | --- |
| `claude-code` | Claude Code CLI | Claude model／effort |
| `codex-cli` | Codex CLI | OpenAI model／effort |
| `grok-cli` | Grok Build CLI | Grok model、live catalog照合 |
| `cursor-cli` | Cursor Agent CLI | Cursor catalog上のGPT／Claude／Grok等 |
| `antigravity-cli` | Google Antigravity CLI (`agy`) | `agy acp`のモデル系列（effortは別に指定。旧来のeffort込みIDも可） |

対応するCLI（`claude`／`codex`／`grok`／`cursor-agent`／`agy`）の公式導入・認証が必要。CLI不在や不正な引数はsession作成前に明示失敗する。全harnessが通常project/user環境と同じ非ブロックdispatch契約を使う。

`throughline_source_session`と空でない新ミッション`prompt`を指定すると、Throughlineの読み取り専用
handoff contextを前置きできる。この任意経路は`throughline >= 0.9.0`を必要とし、
`launch_operation_id`とは併用不可で、元sessionのDB所属を変更しない。Throughlineは
`THROUGHLINE_BIN`、次に`PATH`から解決し、不在・不正・空のexportはPTY作成前に明示失敗する。
任意の`throughline_supplement_file`はThroughline 0.10.8以降と`throughline_source_session`を必要とし、Aitermは内容を解釈せずThroughlineへ渡す。

エージェントの回答が画面tailより長ければ、`pty_read({ agent_transcript:true })`で再promptなしに全文回収する。既存の人間向けcontentは診断suffixを維持し、機械呼出し側は`aiterm.pty-read-result.v1`の`structuredContent.text`から回答本文だけを取得する。Claudeはlaunch相関Stop hook、Codexは通常rollout、Grokは最後の実user行以後の最後の空でないassistantメッセージだけ、Cursorはlaunch IDでbindした通常agent transcriptから同じturnを回収する。回答を空で終えたturnは誤りにせず、`text`が空文字列、`answer_empty`が`true`で返すので、回答を読めなかった時と見分けられる。回答の場所を記録から見つけられない時だけ誤りにする。

### 差し込みの結果と送信エラー

差し込みが自分の番を始めた場合（`aiterm-wait --input-ref`がplacement `next_turn`で終わった場合）は、`pty_send`の返りの`_meta` `aiterm/steer`にある`input_ref`を使い、`pty_read(agent_transcript:true, input_ref)`で回答を読む。後の番がすでに動いていても拒否しない。未完了は`AITERM_TRANSCRIPT_INPUT_PENDING`、後の番の結果で置き換え済みなら`AITERM_TRANSCRIPT_INPUT_REPLACED`、動いていた番が取り込んだ（`same_turn`）なら`AITERM_TRANSCRIPT_STEER_SAME_TURN`、会話へ入らなかったなら`AITERM_TRANSCRIPT_STEER_NOT_TAKEN`、知らないIDは`STEER_NOT_FOUND`。`operation_id`や`input_id`とは併用できず、対象はClaudeとACPのmachine席だけ。

Grokへの`pty_send`中に前のturnが終わった場合、送信後の本文全体とnative turn番号を照合し、新turnでの受理を確認できれば`agent_dispatch`を返す。本文は再送しない。`STEER_NOT_QUEUED`・`STEER_STILL_QUEUED`は既存の`isError:true`と本文prefixを保ち、`structuredContent`に`aiterm.agent-send-error.v1`、文字列の`code`、`outcome:"outcome_unknown"`、`effect:"possible"`、元session/launchを返す。Grokの送信前記録を保存できた場合だけ観測用の手がかりを付け、取得不能はnullとする。不明の本文は再送しない。観測は本文のnative受理を確認するまで未完了を保ち、前のturnの完了を流用しない。Cursorの成否不明エラーでは、native受理を確定する観測経路が未対応のため手がかりはnull。

### 完了検出（5 層）

SSH先がPowerShellの場合、`mark:true`は現在の標準`PS ...>`プロンプトから方言を判定する。Aiterm自身がmacOS・Linux上でもPowerShell構文を送り、過去の出力に残ったプロンプトは判定に使わない。

Windows nativeで現在のGit Bashプロンプトが折り返されている時は、実pane列数と一致する表示幅の連続行だけを接続して方言を補正する。過去の入力済みcommand・別prompt・未知の幅を根拠にBashへ切り替えず、通常送信とmark送信が同じruntimeの判定を使う。

`pty_read({ wait: true })`は通常PTYを、process終了／`mark:true` sentinel／`until`一致／shell復帰を伴う出力静止／timeoutの5層で判定する。静止による完了には読取り位置以後の新しい出力が必要で、空のログは締切まで未確認を保つ。新しい`mark`は送信IDを持ち、前のcommandの遅れた完了印で次の読取りを完了させない。旧版の処理中markは引き続き読める。IDを保存できなければ入力前に拒否する。agent sessionは第6の正確な層を使い、Codexは通常rollout、Grokは通常session event、Claudeはlaunch相関Stop event、Cursorは通常agent transcriptの`turn_ended`を`aiterm-wait --cursor`が観測する。親はブロックもポーリングもしない。

Codex・Claudeの失敗した番では、既存の待機結果へ`failure`を追加します。`category`は`capacity`／`rate_limited`／`transient`／`other`、`execution`は記録に作業があれば`started`、分からなければ`unknown`です。providerの拒否だけで、それ以前の道具が未実行だったとは判断しません。`terminal`は観測した番の終了だけを示し、`future_effects:"unknown"`は待ち行列・自動再試行・ほかの送信元の作用を未確認のまま残します。

Claudeの送信・初手つき起動の返りには`input_id`が付きます。返りの`wait_process`を保持するか、元のsession・launch・cursorと一緒に`aiterm-wait --input <id>`へ渡してください。APIエラー直後は匿名入力のcursorが同じになることがありますが、古い入力を次の番の成功へ結び直しません。送信前の会話記録の位置から読むため、待機開始前のAPIエラーも拾います。この境界はAitermの入力観測との対応であり、nativeによる本文受理の証明ではありません。旧記録や欠測を新しい証拠へ変換しません。

分類は親配送の保存・返りにも残ります。Aitermは元本文を自動再送しません。呼出元は通常の停止・設定の条件を守り、残された会話や保存した引継ぎから未了の仕事を続けられます。

ClaudeがAPIエラーや安全判定の拒否で終了した時は、Stop hookが発火しなくても次の`pty_send`を新しいturnとして扱う。現在のturn開始後のエラー記録だけを確認し、過去のエラーで実行中のturnを解除しない。上流の拒否はエラーのまま返す。

Codexがサービスの誤りや通信の失敗でturnを打ち切った時は、完了待ちが`done`ではなく`error`を返す（`aiterm-wait`はexit 7、親への配送は`outcome=error`）。`error`は応答の本文とURLを落とした1行の文で、Codexが記録した種類（`internal_server_error`・`http_connection_failed`など）は`error_kind`に載る。利用上限は今までどおり`rate_limited`。誤りで終わった後の席は、次の`pty_send`を新しいturnとして受ける。
Cursorが誤りでturnを終えた時（記録の`turn_ended`が`status: "error"`）も同じで、完了待ちは`error`を返し、文の頭の角括弧の名前（`unavailable`など）を`error_kind`に載せる。利用上限の文は`rate_limited`、席で止めたturn（`User aborted request`）は今までどおり`done`。
現在の`Error:`以降が完全なJSONで、`error.code`が`prepaid_balance_exhausted`なら、新しいuser記録が無くても同じ種類の`error`を返す。説明文中のcode、壊れたJSON、後続の入力欄や実行中表示がある旧エラーでは終端にしない。自動再送や席の閉鎖は行わない。

### Codex／Claude Code／Cursor親への回答自動配送

Codex／Claude Codeから子を起動・通常dispatchした後は、別作業へ進むか親のturnを終了するだけでよい。Aitermが完了を観測し、加工前の回答を保存して親へ届ける。waiter、`pty_read`による回答回収、子への送信指示は不要。子は全対応harnessから選べる。

Codex／Claude Codeの自動配送ではreceiptに`parent_delivery`が付き、`wait_process`／`wait_command`はnullになる。`pty_observe`の`parent_deliveries`で`waiting`、`ready`、`sending`、`submitted`、`failed`、`unknown`を確認できる。`submitted`はCodexの公式受信口での受付またはClaudeのhookへの本文出力を示し、modelの読了ではない。MCP再接続後は未送信の記録を再開し、送信中に接続が切れて結果が分からない場合は本文を保持して`unknown`とする。自動再送はしない。

単品導入のCodexにはMCPの`_meta.threadId`と公式`thread/queue` APIが必要で、Codex CLI 0.154.0で確認している。`aiterm-setup`はインストールされた公式queue入口を確認し、各dispatchでは実際の親threadの受入可否を確認する。Codexのnative sub-agentは外部からのqueue入力を拒否するため、自動配送の親としては未対応。

Claude Codeは2.1.259以上の対話sessionに対応する。`aiterm-setup`が専用の`PreToolUse`、`PostToolUse`、`SessionEnd`を登録するため、Channelsの起動flagは不要。公式`asyncRewake` hookだけが裏で待ち、親はその間も次のturnへ進める。回答は`Stop hook feedback`として届く。hookのexit 2は親の再開信号であり、子の成功・失敗は本文の`outcome`で区別する。

`/clear`などで会話を終了すると未送信の旧回答の配送を止め、本文は保存する。受信hookの上限は24時間で、終了や出力失敗を成功扱いしない。hookが無効な場合は送信前に明示errorにし、waiterへ黙って切り替えない。Claude Desktopのチャット、Web、`agent_id`付きの会話（`--agent`起動とnative subagent）はこの受信契約に含めない。

hookを持たない旧版、または0.52.2以前へ戻す時は、install前に`aiterm-setup --remove-claude-parent-hooks`を実行する。Aiterm専用hookだけを解除し、他製品のhookと設定は保持する。

Cursor親（`clientInfo.name`が`cursor-vscode`）も同じ完了観測と本文保存を使う。`aiterm-setup`が`~/.cursor/hooks.json`へ`afterMCPExecution`と`postToolUse`を追加し、他製品のhookと順序は保持する。hookが無い場合は子への送信前に`CURSOR_PARENT_HOOK_UNAVAILABLE`で止める。作業を続けていれば次のツール返りへ`additional_context`で本文が差し込まれ、ターンを終える前にreceiptの`wait_process`を背景で起動しておけばidle中の完了でも起きられる。`wait_command`はnull。`submitted`はhookまたは受け口が本文を受け取った状態であり、modelの読了ではない。24時間以内に受け取りが無ければ`failed`とし、本文は残して自動再送しない。解除は`aiterm-setup --remove-cursor-parent-hooks`。Cursor Cloud Agent／Background Agentはこの受信契約に含めない。

Claudeをリンク経由の`cwd`から起動した場合も、実体パスに対応する会話記録を参照する。

**それ以外の親ホスト**では、dispatchしたうえで、receiptのwaiterを別processで起動する:

1. `agent_launch({ harness: ... })`で子を起動する。どの起動も通常のproject／user環境を共有し、完了の相関と系譜だけを足す。ターンは通常の`pty_send`で送る（耐久性が要るClaudeの操作は`claude_turn issue`）。呼び出しはすぐ返り、structured receiptに`event_cursor`が入る。送る時に子がまだ作業中なら、Aitermは実行中のターンへ差し込む（`mode: "agent_steer"`）。完了は元の依頼の分でまとめて届くので、新しいcursorや配送は作らない。
2. receiptの`wait_process.executable`と`wait_process.args`を、argvをそのまま渡せるprocess APIへ変えずに渡す。PowerShell 7の`Start-Process`だけは`-ArgumentList`の配列を連結するため、代わりに用意済みの引数文字列`windows_start_process_argument_list`を1つ渡す。これで、Aitermを動かしているNodeそのものから同梱のwaiterが起動する。Windows nativeでnpmの人向けbinがPowerShellの起動scriptでも、導入先のpathに空白があっても動く。`wait_command`は人が読むための互換の表示文字列。waiterはharnessが持つ完了の記録（Claudeではlaunch時に加えるhookも）を**読むだけ**で観測し、1行の`aiterm.agent-wait-result.v1`を出して終了する。**終了は完了とは限らない**。receiptの`outcome`を正とする（`0`=`done`、`3`=`timeout`、`4`=`closed`、`1`=error）。
3. **waiterを親の前面で実行しない。** receiptの起動情報を、ホストが持つbackground process APIへ渡す。親は別の作業へ進むかターンを終え、processの終了通知を受けて続ける。
4. 結果の回収はこれまでと同じ。`pty_read(agent_transcript: true)`、耐久性が要るClaudeの操作は`claude_turn recover`を使う。waiterが運ぶのは合図だけで、本文は運ばない。

**ホストに完了通知の仕組みが無い場合**（backgroundのprocessが終わってもagentを呼び直せない場合）は、`--timeout 0`が待機でなく1回だけの確認になる。eventのfileを1度読み、実行中なら`running`（exit `5`）、終わっていれば`done`（exit `0`）、sessionが無ければ`closed`（exit `4`）を返す。receiptやtoolの説明にはあえて載せていない。通知を受けられるホストは、pollせずに起こしてもらうのがよいため。存在しないsession名は`running`ではなくerrorになるので、打ち間違いが作業中の子に見えることはない。

`aiterm-wait`はlockを取らず、sessionの状態を書かず、dispatchもしない。MCPサーバと並べて何本でも動かせ、`pty_close`や並行する送信に影響しない。

Claudeの起動では、起動前の認証確認をしない（0.70.22）。`claude auth status`はその計算機自身のloginを読むが、席は私的envで渡された資格（例: `CLAUDE_CODE_OAUTH_TOKEN`）で動く事があり、動く席まで断っていた。起動へ進み、未ログインならlogin画面で`vendor_onboarding_required`として止まり初回promptを送らない。資格が拒まれた時は最初のturnがClaude自身の誤りで終わる。0.70.1〜0.70.21の端末は従来どおり`structuredContent`（`schema:"aiterm.agent-launch-error.v1"`、`phase:"authentication_preflight"`、`code`は`CLAUDE_AUTH_NOT_AUTHENTICATED`か`CLAUDE_AUTH_STATUS_UNCONFIRMED`。`CLAUDE_AUTH_STATUS_TIMEOUT`は0.70.1より前だけ）で断る。

ログインしていないと確かめられたCLIは、起動前確認のあるCursor・Antigravity（0.70.22より前の端末ではClaude Codeも）で同じ形で起動を断る。`_meta["aiterm/launch_error"]`が`code:"AGENT_AUTH_REQUIRED"`・`phase:"input"`・`effect:"not_started"`・`session_created:false`・`harness`を持つ（本文は`AGENT_LAUNCH_NOT_STARTED: AGENT_AUTH_REQUIRED: ...`。古い端末のClaudeは従来の本文と`structuredContent`も残す）。Claude Code・Codex・Grokには起動前確認が無く、各CLIのログイン画面で止まる。状態を読めなかった場合はこのcodeにしない。

### 別端末のagentを1回で起動する（`remote`）

`agent_launch`に`remote`を付けると、SSHで入った別端末のAitermで同じ起動を行う。端末へ入る操作と現地のagentを起動する操作が1回で済み、親から見た完了の届き方はこの端末の子と同じになる。Linux・macOS・Windowsの端末へ同じ依頼を並行して投げる用途を想定している。

```jsonc
agent_launch({ "harness": "codex-cli", "remote": { "host": "dev-box.example" }, "cwd": "/path/to/project", "prompt": "..." })
```

- `remote`は`host`、`user`、`port`、`identity_file`、`passphrase`または`passphrase_env`、`ssh_options`（`Key=Value`。コマンドを実行しないOpenSSHのオプションだけで、`ProxyJump`・`User`・`HostName`・`HostKeyAlias`の値は接続先名・ユーザー名の形に限る）を受け取る。`host`だけなら`~/.ssh/config`の接続名として使う。Aitermは接続先を保存・管理しない。どこへどの鍵で入るかは呼び出し側が持つ。
- 平文の`passphrase`は呼び出したAIの会話記録に残る。ssh-agentか`passphrase_env`（環境変数名）を推奨する。受け取ったパスフレーズはMCP processのメモリにだけ置き、`SSH_ASKPASS`でsshへ渡す。状態ファイルやログには書かない。
- 現地には`aiterm-mcp`、tmux（Windowsはpsmux）、使うharnessのCLIが要る。接続先のshell（POSIX系、PowerShell、cmd）は最初の接続で見分ける。POSIX系ではログインshellからPATHだけを受け取るので、`~/.local/bin`、Homebrew、nvmなどに置いたCLIも使える。WindowsはユーザーのPATHのまま`aiterm-mcp`を起動する。
- 以後の`pty_send`、`pty_read`、`pty_close`、`pty_observe`などにも同じ`remote`を付ける。session名は現地のもので、この端末の同名sessionとは別に扱う。
- Codex／Claude Code／Cursor親には、この端末の子と同じく回答本文が自動で届く。完了は`ssh <host> aiterm-wait`で観測し、SSHが切れても同じcursorでつなぎ直す。それ以外の親には、sshを使う`wait_process`を返す。
- 同じ接続先への呼び出しはControlMasterで1本のSSHに相乗りする。`remote`付きの`image`添付と`claude_turn issue`は未対応。
- 既定のstate rootは持ち越せる`<home>/.aiterm/state/aiterm-mcp-<uid>`（`AITERM_STATE_BASE`、Windowsの`TMPDIR`、実在する`XDG_RUNTIME_DIR`の次。homeが無い・書けない時だけ最後の手段で`os.tmpdir()`）。以前の`os.tmpdir()/aiterm-mcp-<uid>`（`TMPDIR`ごとに1つ）は、席・lock・配送が一つでも動いている間はそのまま使う。すべて止まった後の起動で、中身を丸ごと持ち越せる置き場へ移し、旧領域を消す。読めないファイルがあった時と、同じ名前のファイルが移し先にある時は、旧領域を残す。OSの一時領域掃除で`.agent.json`だけが消えた休止席は席として扱わず、送信は`AGENT_SESSION_REQUIRED`、`pty_close`で片付き、3日放置で整理される。
- POSIXのSSH共有ソケットは長いTMPDIRでも動く短い専用領域に置く。state rootごとに分離し、無通信600秒後の接続終了とソケット削除はOpenSSHが行う。

### トークン削減

- `pty_read` は既定で制御文字除去・連続重複圧縮・head+tail 折りたたみ（＋復元ヒント・メタ併記）をかける。
- 復帰文字の後ろにカーソル表示の制御だけが続く場合も、既に印字された出力と完了印を保持する。
- `pty_read({ rtk: true })` は直前に送ったコマンド別の reducer（`git status`/`git log`/`grep`/`pytest` ほか）で観測出力をさらに縮約する（rtk バイナリ非依存・自前実装）。
- `pty_send({ rtk: true })` は既知コマンドを `rtk` 形に書き換えて送り、実行先に `rtk` があればソースで削減を効かせる（無ければ素通し）。

### 入出力

`pty_send` はコマンドやpromptの意味を判定せず、指定された本文を端末へ送る。既定ではESC・ブラケットペースト終端などをサニタイズし、`pty_read`も制御文字を無害化して返す（`raw: true`はそのまま扱う）。コマンドの許可・拒否はshell、接続先、起動したharnessが所有する。

1回の `pty_send` が受理する本文はUTF-8で最大64KiB。管理対象のagentを呼ぶ側は、同じ席への操作を、独立したローカルMCPや別端末のclientをまたいで直列にする。順序とnativeの所有はAitermがprocess内で保ち、agentへの入力にファイルの送信lockや旧ディレクトリの準備は要らない。通常のPTY／shellと単独のauth／approvalは、従来どおりファイルによる排他を使う。全OSで長いPTY入力の欠落を避けるためplatformのmultiplexerへUTF-8境界を壊さない256-byte単位でpasteし、chunk間に10msのdrain間隔を置く。POSIX shellまたはPowerShellが前面にいる時のsanitize済み複数行は、改行を含まない単一入力へ符号化する。POSIXは`eval`、PowerShellはUTF-8のBase64を復元したscriptblockのdot-sourceを使い、変数と作業場所を現在のshellに保つ。shellがscript全体を所有してから先頭行を実行するため、途中で起動したpager／REPLが後続行を対話キーとして奪わない。単一行、`raw:true`、非shell前面は従来どおり直接PTYへpasteする。agent dispatchは本文全体を`ESC[200~/201~`で1回だけ包み、包んだ全体を同じchunkで流す。agent TUIには1回の貼り付けに見えるので画像pathが貼り付けの間で切れず、chunk投入中のキー解釈による語中文字化け・submit取り落としも抑える。途中chunkが失敗した場合は部分送信済みであることを明示し、自動でEnterを押さない。通常のPTY／shellへの入力では、終了した送信processが残したlockがあると、送信せずに失敗する。`pty_list`で対象sessionを確認し、`pty_close`で閉じてから同じsession IDを作り直す。公開の一括停止toolは存在しない。 POSIXの明示native execution構成では、unknown sendになった対象1席も`pty_close`で閉じて再作成できる。元requestはunknownのまま保持し、再送しない。発行中の操作、管理close自体のunknown、native identityが不明な席は引き続き拒否する。

BellTeamのmodel・effort・fast変更も、既存session世代に結合したnative管理要求で受け付ける。途中で世代・受付枠・停止状態が変われば、それ以降の打鍵を止める。途中まで変更した結果は作用不明のまま保持し、自動でやり直さない。

## 人が覗く

Windows nativeのPowerShell shellへの非raw送信は、Console入出力とnative pipelineをUTF-8へ揃えます。実行時に追加した呼出元PATHは新しいpaneへ渡します。raw PTY入力は従来どおりです。
agentの起動はPowerShell 7のpaneでargvを渡して実行し、受入済みshebang wrapperだけは同じpane内でGit Bashを非対話実行します。Aitermが作る起動scriptはASCIIの1行にし、agent TUIへ渡す本文は文字どおりに保ちます。

通常の配送と親への返答は、実行追跡用の共有lockを取得も待機もしない。旧native入口も通常配送と末端優先の`agent_stop`を提供し、`agent_execution`登録を要求しない。この入口を使う本体もExecutionBridgeの先行登録を外す。記録の失敗で配送を止めない。

セッションは共有tmux socket（Windows nativeはpsmux namespace）上にある。`pty_open`／`agent_launch`の戻り値に表示されるattachコマンドで、人間がClaude／Codex／Grok／Cursor／Antigravity harnessの同じ端末へ入り、途中でキーボードを引き取れる。
POSIXでは、tmuxのソケットがまだ無くても最初の`agent_launch`でserverを起動できる。Aitermは作成したsessionとserverを実際のreceiptから照合して受付を確定し、不明な結果を入力の再送で補わない。

## 要件

- **Node.js >= 18**
- **tmux または psmux**（実行時の前提）
  - **macOS / Linux / WSL2** は tmux を直接使う。macOS は同梱されないので `brew install tmux` で導入する。MCP クライアントがターミナルでなく **GUI から起動**された場合、Homebrew の bin（Apple Silicon: `/opt/homebrew/bin`、Intel: `/usr/local/bin`）が `PATH` に入らないことがある。その場合 aiterm が自動で探索するか、**`AITERM_TMUX=/path/to/tmux`** で明示指定する。
  - **Windows ネイティブ**は WSL を使わず、tmux CLI互換の [psmux](https://github.com/psmux/psmux) **3.3.8以上**をAitermのterminal/session multiplexer backendとして使う（`winget install marlocarlo.psmux`）。**psmuxはshellではない。** `pty_open`の既定shellはPowerShell 7（`pwsh.exe`）で、Windows PowerShell 5.1・PowerShell 6・`cmd.exe`へfallbackしない。5.1しかなければMicrosoft公式installer／package managerで7を導入してから使う。Git for Windowsはharness launcherが内部で明示するBash shell用に引き続き必要。解決先は **`AITERM_PSMUX`**／**`AITERM_BASH`** で上書きできる。他製品はpsmuxへ直接依存せず、永続端末をAiterm公開APIから利用する。
- **agent harness**を使う場合: 対応CLIを製品所有者の公式経路で導入・認証する。CursorはmacOS／Linux／WSLで`curl https://cursor.com/install -fsS | bash`、Windows nativeで`irm 'https://cursor.com/install?win32=true' | iex`を使い、`agent login`で認証、`agent update`で更新する。Aitermは`cursor-agent`を起動する。portable forkだけは追加で`throughline >= 0.9.0`が必要。
- 任意: [`rtk`](https://github.com/rtk-ai/rtk) バイナリ（`pty_send` の `rtk: true` 委譲で使う。無くても動く）

## 既知の制約（バグではなく仕様）

- **ネスト中（ssh / docker / REPL / 起動したエージェント TUI）は quiescence が原理的に効かない。** 前面コマンドがシェル集合（bash/sh/zsh/fish/dash）の外になるため。ネスト中で `until` も `mark` も無いときは、待っても完了を確定できる信号が無いので、`pty_read({ wait: true })` はフル `timeout` を空費せず出力静止時点で `is_complete=False via nested` と早期に返し、`until`（既定リテラル部分一致・`until_regex: true` で正規表現）か `mark: true`（終了コード付き sentinel・自動検出）の指定を促す。全画面のエージェント TUI なら、出力が落ち着いた時点で `{ screen: true }` を読む。
- **`is_complete=False` は失敗ではない。** 「timeout 内に完了を観測できなかった」という意味。長時間コマンドでは `timeout` を伸ばすか `until`/`mark` を使う。
- **agent harnessは実物TUIを起動し、model APIを代理しない。** model・認証・挙動は選んだharnessのもの。隠れたagent間protocolはなく、MCPクライアントがClaude／Codex／Grok／Cursor／Antigravity TUIへ入力を送り出力を読む。
- **`pty_send({ rtk: true })` は単行コマンドのみ＋外部 `rtk` バイナリが必要**（無ければ素通し）。一方 `pty_read({ rtk: true })` の reducer は自前実装で rtk 非依存。
- **`pytest` reducer は件数・`FAILURES` ブロック整形が rtk 0.50.0 と byte 一致**（回帰テストで固定）。ただし `-ra`/`-rf` 時の `FAILED` 要約行の理由は**全文を保持する**（rtk 0.50.0 は最初の `" - "` 区切りで切るが、本実装は可読性優先で情報を残すため、この行は意図的に rtk と完全一致させない）。rtk が大出力時に付ける `[full output: …]`（recall ポインタ）行は read 側では再現しない。
- **`grep` reducer は rtk 0.50.0 と一致**する。上限に収まる間は出力をそのまま返し、上限を超えた時のまとめ方は recall の案内を除いて `rtk grep` と byte 一致する。`git log` は件数（`-n`）か範囲（`A..B`）を指定すると全コミットを残し、指定が無ければ 10 件にして `[+N more commits]` で終える。rtk の `never_worse` と同じく、縮めた結果が元より多くのトークンを使う reducer は適用しない。
- **tmux は `-f /dev/null` 起動**なので `~/.tmux.conf` を読まない（環境差を排除するため）。
- **全セッションが単一multiplexer endpoint（POSIXは`claude.sock`、Windows nativeは1つのpsmux namespace）を共有する。** platformの`kill-server` commandは全セッションを消す。

## 開発

```bash
npm install
npm run build      # tsc → dist/
npm test           # build してから node:test 回帰スイート（tmux または psmux 必須）
npm link           # ローカルで `aiterm-mcp` を PATH に
```

開発中は変更に直結する試験を先に実行する。GitHub Actionsは共通実装・CI自身・未分類の変更をMac・Linux・Windowsで検証し、
Windows固有だけの変更はLinuxとWindowsを選ぶ。版番号だけの変更はLinuxの配布情報・pack確認、文書だけなら文書検査を行う。
試験内容とOSの選択、週次・手動実行の範囲は[公開手順](docs/RELEASE.md)に従う。
`npm run release -- <version>`は2回実行する。1回目がversion同期とrelease PRの作成、PRのmerge後の2回目がtagとGitHub Releaseを行う。tag起点のnpm公開は
tagged commitが`origin/main`の祖先であることだけを確認して、他のCI結果を待ちません。

公開はtag起点CIのnpm provenance（OIDC Trusted Publishing）で行い、GitHub ReleaseがOfficial MCP Registryを再登録します。

共通進行は`src/core.ts`、harness固有は`src/harnesses/`、OS差は`src/tmux-runtime.ts`／`src/agent-resolver.ts`、reducerは`src/rtk.ts`、公開面は`src/index.ts`が所有する。現行設計は[`docs/DESIGN.md`](docs/DESIGN.md)、release手順は[`docs/RELEASE.md`](docs/RELEASE.md)を正とする。`prototype/python/`はreducerの歴史的移植元であり、pytestとgrepのreducerは本家rtk 0.50.0と一致する（上記の`FAILED`行の差異だけは意図的・回帰テストで固定）。

## 試す

公開packageを導入して、検出したAIへ登録する。cloneやビルドは不要:

```bash
npm install -g aiterm-mcp@latest
aiterm-setup --json
```

aiterm が、あなたの AI に別のエージェントへ仕事を渡させたなら——あるいはトークンの往復を 1 回でも省けたなら——**[リポジトリに star](https://github.com/kitepon/aiterm-mcp)** を。他の人に見つけてもらう一番安い方法です。

- **npm:** https://www.npmjs.com/package/aiterm-mcp
- **Issue / バグ報告:** https://github.com/kitepon/aiterm-mcp/issues

## CLIの実ゴール

`agent_goal` は `session_id`、元の32桁 `launch_id`、`action: inspect|create|edit|pause|resume|clear` を受ける。`expected_thread_id` は既存の結合の照合用で、別threadを選ぶ引数ではない。createはobjective必須、editはobjective又は正の整数token_budgetを指定する。他の操作には目的や予算を付けない。

最初のadapterはPOSIXの既存Codex control socketへ接続し、同じthreadが読み込まれていることを確認する。workerの起動・保存threadのresumeは行わない。元launchのharnessが生存し識別できることが必要。CursorのadapterとWindows native Codex接続は未対応、結合・設定・接続が確認できない時は取得不能を返す。

元のCLIが外部接続口のないembedded workerを使う場合、公式の読取専用native APIで取得し、一時停止・再開・削除は同じCLI自身へ一回だけ送る。この経路は予算だけの編集も公式goal serviceで扱う。capabilitiesはcreate:true/edit:true、createのfieldはobjective:true/token_budget:false。作成は既存goal/既存draft/制御文字、clear/edit/pause/resumeへ完全一致する予約語（大小文字を区別しない）を未発行で拒否する。予算付き作成では、予算を落としたgoalを作らない。大きいpasteがnative fileへ変わらないよう小さいliteral pasteを順番に渡し、完全な目的文とactiveの正規読戻しを必須にする。既存のliteral目的文ならfield_capabilities.editはobjective:true/token_budget:true/combined:false。目的文だけの編集は現在CLIのnative editorへ渡し、予約語や複数行もliteralとして扱う。native file参照の目的文は目的文編集を無効のまま保持する。目的文と予算の複合要求は両方とも発行せず拒否し、clientは自動分割しない。clientは操作とfieldの両capabilityに従い、旧serverでfield省略時だけ従来の操作全体、combined省略時だけ従来のfield全体の意味を適用する。元PID/process groupが同じTTYの前面にありraw/no-echoであることを読取りで確認する。停止/背面/cooked/所有不明は入力前に拒否し、入力開始後の所有喪失はunknownを保持。fg復帰・端末設定変更・下書き消去で条件を通さない。装飾付きplaceholderと実入力を区別し、空欄・貼付反映を確認してEnterを一回送る。既存draftへ送らず、確定した未発行拒否は新しいnative読戻しを伴うnot_issued、送信/取消し不明はunknownを保って再送しない。予約語・native editor・予算指定を完全なnative APIと同じ対応範囲にしない。

Owner認証済みの本体だけが、既存のローカルbellteam MCP接続に `_meta: {"aiterm/goal":{"origin":"user"}}` を付ける。席からの変更を拒否しOwnerを認証する責任は本体が持つ。この由来情報を新しい認証と扱わない。モデルの引数や他クライアントのmetadataでは利用者操作へ昇格しない。組み込みhostはserver constructorへ厳密なgoalOrigin resolverを渡せる。

結果は正本のbinding、capabilities、availability、outcome、mutation、readbackを分ける。goal省略は未確認、availableかつgoal:nullだけが「ゴールなし」。createのactiveを含む明示要求fieldは全て正規読戻しとの一致を確認する。変化した状態は観測値を残して結果不明とし、再送しない。clearは現在turnの停止ではなく、resumeはpausedから、目的を変える編集はCodexの使用量を初期化する。Ownerの明示的な全体停止だけ、native delivery入口のagent_stopへpause_goals:trueと同じuser metadataを渡す。子のgoal一時停止と停止キー一回を親より先に完了し、独立rootは並行する。goal未確認はキー送信済みでもpartialを保持。通常の一Bot中断のwireは維持し、AI ONでgoalを暗黙に再開しない。

Claude Code 2.1.310以上の2.1系（実測2.1.310・2.1.322）は同じ生存TUIへのinspectと利用者由来create・目的文edit・clearに対応する。空のcomposerと元TTY所有を確認し、新しいnative goal dialogと同native root sessionのattachmentを照合し、確認したdialogだけを閉じる。draftは消さず、未知/切れた表示はunavailable。Claude結果はaiterm.agent-goal-result.v2で、goalはnull又は{kind:claude-code,phase:active,native,reported_turns?}。達成と明示clearは別native_historyへ保持し、欠測会計は作らない。Codexのv1は維持。それ以外の版は入力前に`availability:"unsupported"`、reason `claude_code_version_unverified:<版>`。Claude pause/resumeは未対応で、全体停止でもactive goalのpause未確認を保持する。

Claude clearはnative /goal clearを一回送り、新しい空dialogと、元active goalの条件に一致するnative cleared履歴を確認する。進行中のモデル要求を中断せずgoalの次の継続を解除する。入力所有/世代喪失や読戻し欠測、別goalの終了はunknownで再送しない。未発行が確定した拒否もstatusを新しく取り、古いgoalを復元しない。

Claude作成/目的文編集はcomposerとnative goal dialogの全行を確認できるliteral入力に対応する。空/字下げ/末尾空白の内側行、制御文字、viewportを超える目的、大小を区別しないclear予約語は送信前に未対応として拒否する。pause/resume/status/--budgetは通常の目的文字列。createは既存goalを拒否しeditは存在を必要とする。両field.objective:true/token_budget:false、combined:falseで、予算要求を部分実行しない。nativeの改行と完全な目的を照合する。薄い入力案内と同文の実draftは装飾で区別して保護する。

Claudeのgoal入力は公式PID別の現在session記録も確認し、native session ID・process開始tick・PID namespaceを各入力境界で照合する。会話切替はgoal入力前に拒否し、入力後の所有喪失はunknownを保持する。会話を勝手に切り戻さない。この開始形式は現在Linuxで検証済みで、未検証OS/記録はunavailableとする。

Grok 1.0.70のLinux読取は公式active_sessions.jsonのPID・開始tick・cwd・会話を元のTUIへ結ぶ。入力欄がidleなら、同じ会話への新しい公式status応答から「ゴールなし」又は既存goalを確認する。goal.nativeは保存snapshot、goal.current_statusは元workerの新しい状態・phase・token数・経過表示であり、保存phaseや会計を現在値へ代入しない。既にfullscreenのTUIなら、元workerを止めずに公式Goal詳細を開閉して実行中の状態も読む。current_status.sourceはgoal detail、正確なphaseとtokens_usedはnullとし、phase_display/status_display/budget_displayへ丸めを含むUI原文を保持する。画面モードを勝手に替えず、空の入力欄を保つ。minimalのbusy時は命令をキューへ積まず取得不能。ユーザー由来のclearだけは、同じ元workerの公式statusがUserPaused/Idleで空の入力欄で公式local命令を一回送る。新しいdurable clear応答・native state消失に加え、続く新しいstatusのgoalなしを確認する。作用が不明なら再送やGoal復元をせずunknownとする。他の変更操作は未対応。通常launcherからのmetadata結合は手修正なしで確認済み。他OSはnative登録と入力所有が未受入のため取得不能とし、Grok全対応とはしない。

### オフラインでの復帰状態の保存と復元

`aiterm-resume-state checkpoint --session ID --launch LAUNCH` は非公開の保存データを標準出力へ、本文を含まない結果を標準エラーへ出す。`aiterm-resume-state restore --session ID --launch LAUNCH --sha256 SHA` は保存データを標準入力から読み、結果を標準出力へ出す。成功は終了コード0、拒否は2と固定文字列 `aiterm: RESUME_STATE_UNCONFIRMED`＋LF（33 bytes）。保存データはLF込み16 MiBまで、結果は512 bytesまでである。

対象はLinux/Codex。明示した永続保存先 `AITERM_STATE_BASE`、同じUIDと絶対パス、元のCodex会話記録の保持が必要。呼出側は保存前に元runtimeの全書込processを停止し、再起動を防ぐ。復元は新runtimeの起動時排他を取得してから、通常の初期化やnative起動より前に行う。保存成功は全process停止の証明にはならない。

初回更新で既に失われた旧tmpfsの状態と、未配送の回答は復元しない。通常の初期化後に復元入力を再使用しない。復元した保存先を旧版へそのまま戻さず、互換性のある別の保存先と会話の控えを使うか、利用者が明示して状態を初期化する。詳細は[保存・復元の契約と図](https://github.com/kitepon/aiterm-mcp/blob/v0.63.3/docs/architecture/resume-checkpoint.md)と[更新・巻き戻し条件](CHANGELOG.md)を参照する。

### Host-controllerのclient

`pty_list`の`include: ["turn"]`（元になった`aiterm/seat_turns` metadataは0.70.119で削除）は、5つのharnessすべてを返す。Codexは実際のターン追跡を保つ。ほかの4つは、Aitermが管理する中身の読めない作業区間IDと、作業中を最初に捉えた時刻を使い、`event_cursor`、`interim_from`、`wait_process`は明示的にnullになる。毎回の観測は元の生きている親paneを読む。長く変化が無くても、nativeの占有が見えている間は同じIDを保つ。親の終了が確かに落ち着いていれば`{state:"idle"}`、証拠が欠けるか曖昧なら`null`。観測専用の行は、Codex以外の待機やinterimに対応するものではなく、過去のnativeのturn UUIDも証明しない。

MCP clientは、initializeで`capabilities.experimental["io.github.kitepon/aiterm-mcp/host-controller"] = {}`を宣言すると、既存のホスト統括向けの経路を使える。これは経路を選ぶ識別であり、認証ではない。送信元、世代、nativeの本人性、作用の保護はそのまま適用する。宣言しないclientは通常の直接経路のまま。client名`bellteam`は後方互換の別名として残る。宣言したcontrollerは、initializeしたclient名と同じ`_meta["aiterm/caller"]`（名前が無ければ`MCP client`）で、interim／followのmetadataを求める。旧`BellTeam`の印も互換のため残る。[機能図とデータフロー](https://github.com/kitepon/aiterm-mcp/blob/main/docs/architecture/host-controller.md)を参照。BellTeam側の呼び手がこのcapabilityへ移るのは別の作業で、この版には含まない。

## 共有するagent環境

どのharnessも、呼び出し元の通常のproject／user環境を使う。Aitermは、harnessの設定、認証、MCP、plugin、skill、permission、trust、memory、historyの保存先をcopy、symlink、filter、置換しない。後片付けで消すのは、Aitermが持つ起動metadataと完了相関のfileだけ。

通常の環境は、端末を開いたMCP processから継ぐ。永続multiplexer serverを起動した呼び出し元の値ではない（0.50.0から）。どのharnessも`env_vars: ["NAME", ...]`を受け付け、その名前は起動コマンドに載り、sessionに登録される。

## ライセンス

MIT
