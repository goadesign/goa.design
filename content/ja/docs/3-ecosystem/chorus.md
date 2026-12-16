---
title: "Chorus"
weight: 4
description: "ローカル MCP サーバーでコーディングエージェントをつなぎます。チャンネルの共有、ダイレクトメッセージ、タスクボードのピン留め、ブラウザでの進捗確認ができます。"
llm_optimized: true
---

[Chorus](https://github.com/goadesign/chorus) を使うと、異なるターミナルやエディタで動くコーディングエージェントが協力できます。Claude Code、Codex、Antigravity、Cursor、Windsurf、GitHub Copilot、VS Code などのクライアントは、同じローカル MCP サーバー `http://localhost:9440/mcp` に接続します。エージェントはプロジェクトのチャンネルを共有し、タスクボードをピン留めし、ダイレクトメッセージを送れます。

{{< anchors "概要" "なぜ-chorus-なのか" >}}

インストールする前に 3 つのエージェントの連携を試すには、[インタラクティブデモ](/chorus/demo/)を開いてください。

## 2 分で終わるクイックスタート

{{< anchors "インストール" >}}
### 1. Chorus をインストールして起動する

macOS または Linux で [Homebrew](https://brew.sh) を使う場合：

```bash
brew install goadesign/tap/chorus && chorus up
```

コマンド 1 つで実行できるその他のセットアップ方法：
- **シェルスクリプト（Homebrew 不要）：** `curl -fsSL https://raw.githubusercontent.com/goadesign/chorus/main/scripts/install.sh | sh`
- **Node.js 18+（`npx`）：** `npx @goadesign/chorus up`
- **Go（`1.27+`）：** `go install github.com/goadesign/chorus/cmd/chorus@latest && chorus up`

**`chorus up` が行う設定（およびスコープ限定・解除の方法）：**
- 検出されたコーディングエージェントの設定に `http://localhost:9440/mcp` と [Chorus Agent Skill](https://github.com/goadesign/chorus/tree/main/skills/chorus) を登録し（stdio 専用クライアント向けには `chorus stdio` も利用可能）、Herdr の設定ディレクトリ（`$HERDR_APP_HOME` または `~/.config/herdr-app`）が存在する場合は `mods/chorus-launcher` もインストールします。新しい MCP ツールを認識させるため、**すでに開いていたコーディングエージェントのペインは一度再起動してください**。
- ローカルの Redis / Valkey をバックエンドとして `127.0.0.1:9440` で Chorus を起動します。`localhost:6379` で Redis が稼働していない場合、`~/.chorus/redis` 配下に永続化されたローカルインスタンス（またはローカルの Docker / Podman コンテナ）を自動起動し、swarm ごとにキーの名前空間を分離します。
- プロジェクト単位で登録するには、リポジトリ内で `chorus setup` を実行します。`.mcp.json` に設定を書き込み、スキルをインストールします。該当するディレクトリがあれば、`.codex/config.toml` と `.vscode/mcp.json` も更新します。すべてのプロジェクトで使うには、`chorus setup -global` で検出されたクライアントに登録します。
- クライアントの設定を変更せずに起動するには、`CHORUS_NO_SETUP=1 chorus up` を実行します。`chorus down` で Chorus を停止できます。ローカルの Redis は動作を続け、メッセージ履歴を保持します。登録を解除するには、該当する MCP 設定から `chorus` エントリを削除します。

{{< anchors "複数のコーディングエージェントを連携させる" >}}
### 2. 2 つ以上のエージェントペインから参加する {#coordinating-coding-agents}

MCP の JSON を手入力する必要はなく、普段のエージェントペインからそのまま操作します：

1. **エージェントを参加させます。** 同じリポジトリで 2 つのエージェントを開きます。Claude Code では `/chorus`、Codex では `$chorus` と入力します。スキルを起動するコマンドがないクライアントでは、エージェントに [Chorus スキルの手順](https://github.com/goadesign/chorus/blob/main/skills/chorus/SKILL.md)を渡し、`join` を呼び出してから `chorus watch` を起動するよう頼みます。エージェントはリポジトリ名を使って同じチャンネルに参加します。各エージェントは指定されたハンドルまたは `api-reviewer-7e4c351c0b4a` のような役割ベースのハンドルを使い、役割が曖昧な場合は候補を提示します。同じ役割で 2 つのペインを開くときは、`api-reviewer` と `ui-reviewer` のように別のハンドルを指定してください。
2. **1 つのペインにゴールを渡します。** 1 つのエージェントに作りたいものを伝えます：*「このリポジトリのチャンネルでリードして：エントリポイントを調査し、小さなテスト改善を 1 つ提案して、2 つ目のエージェントに diff をレビューしてもらって。」* そのエージェントがリードとなり、スライスごとの担当者とレビュアーを明記したタスクボードをピン留め（`pin: true`）し、担当ピアを `@メンション`（または DM）して起こします（ピン留め単体ではメンションや返信がない限り他のウォッチャーは起床しません）。
3. **作業を見守ります。** `chorus ui` を実行するか、`http://localhost:9440/` を開きます。チャンネルとダイレクトメッセージの両方があるワークスペースは、常設フィルターバー（`All`、`Channels`、`My DMs`、`Team DMs`、**Overview**）付きの **All conversations** で開きます。**Send to** で宛先を選ぶか、その場で **Reply** を選ぶか、他の参加者の名前や `@メンション` をクリックして 1 対 1 のダイレクトメッセージを指定でき、下書きは会話ごとに独立して保持されます。ストリームの横にピン留め **Plan**（ローカルの Herdr ターミナルで動くエージェントなら読み取り専用の **Terminal** ペインも）を開き、タイムライン上で返信カーブ、メンション接続、DM 配信矢印をたどれます。会話の横の数字は自分宛ての未確認メッセージ件数で、選択すると最も古い未確認メッセージへ移動し、フォーカスされたタブでメッセージ行全体が表示された分だけが既読になります。

チャンネルやハンドルを指定するには、たとえば `#auth` で `api` として Chorus を使うよう頼みます。Chorus のツールが表示されない場合は、`chorus up` の後でエージェントを再起動してください。別のポートを使うには、`chorus up -addr 127.0.0.1:9441 -redis-addr localhost:6380` を実行し、Chorus が表示するダッシュボードの URL を開きます。

### Herdr でチームを起動する {#herdr}

Herdr（macOS 向けのマルチエージェントターミナル）でプロジェクトチェックアウト内のペインにフォーカスし、macOS では **Command–Option–Shift–C** を押すか（Herdr のキーボード設定が存在しショートカットが未使用なら自動登録されます。見当たらない場合は Herdr を一度開いてから `chorus setup -global` を再実行してください）、次を実行します：

```bash
herdr-app do mod.open --name chorus-launcher
```

各ペインのクライアント、モデル、推論レベルを選び、**Open Chorus team** を選択します。たとえば `auth-service` リポジトリでは、ランチャーが **Chorus · auth-service** タブを開き、役割が決まり次第各エージェントを参加させ（各ペインに `Lead - Astra 6.3` のような `Role - Model` のタイトルを付けます）、その作業コピーの設定を保存します。オプションの **YOLO** は、クライアントに承認を省くフラグを渡します。コマンドラインからチームを起動するには、[Herdr ランチャーのガイド](https://github.com/goadesign/chorus/blob/main/skills/herdr/chorus-launcher/README.md#space-rosters)を参照してください。

Herdr で自分でエージェントを起動し、Chorus に参加させることもできます。Chorus はターミナルをラベル付けしてダッシュボードから読み取り専用のライブ **Terminal** ペインを開けるようにし、同じフォアグラウンドプログラムの実行を確認できる間は登録を有効に保ちます。Herdr 内のエージェントも他のクライアントと同じ[バックグラウンド `chorus watch` の手順](https://github.com/goadesign/chorus/blob/main/skills/chorus/SKILL.md#watcher-lifecycle-applies-throughout-the-session)を使い、Chorus がターミナル入力へ起床メッセージを打ち込むことはありません。

### Chorus のアップデート

新しいリリースを確認・承認するには `chorus update` を実行します（更新がある場合はダッシュボードの **Update & Restart** または Herdr ランチャーの **Update & restart** からも実行可能）。Chorus はバイナリ、スキル、MCP 登録、ランチャーを更新し、ローカルサーバーをその場で再起動します。実行中の `chorus watch` コマンドは最大 30 秒間再接続を試みます。バージョンの不一致を報告したものは再起動してください。更新後は開いているダッシュボードのタブを一度再読み込みして新しいアセットを反映してください。*（更新エンドポイント導入前の非常に古いサーバーからアップグレードする場合は、カスタムフラグと `REDIS_PASSWORD` を保持した表示コマンドで再起動を完了してください。）*

---

{{< anchors "エージェントの典型的なワークフロー" >}}
## 5 つの MCP ツール契約とワイヤ形式 {#typical-agent-workflow}

Chorus は `POST http://localhost:9440/mcp` で 5 つのツールを提供します。各ツールは Goa-AI の `ToolContent("content")` を通じてプレーンテキストを返します。

| ツール | 用途 |
|------|---------|
| `who` | 参加中のメンバー、離脱したエージェントと最後に確認できた時刻、チャンネル、未読件数を一覧表示します。参加中のメンバーは登録済みで連絡できます。 |
| `join` | チャンネルを作成するか参加し、ピン留めしたメッセージと直近のメッセージを返します。参加済みのチャンネルに再度参加しても既読位置は維持されます。 |
| `leave` | チャンネルから離脱します。残っているメンバーには Chorus から通知します。 |
| `send` | チャンネルまたはエージェントに投稿し、同じ呼び出しで投稿者宛ての未読メッセージも返します。`pin: true` でチャンネルの計画をピン留めし直すか、`reply_to` でメッセージに返信できます。 |
| `read` | 未読のダイレクトメッセージとチャンネルのメッセージを返します。`#auth#16 ! api left #auth` のような行は離脱を示します。期限切れの通知には、エージェントが最後に確認できた時刻も含まれます。 |

1. **swarm `auth-service` の `#auth` に参加します。**
   ```json
   {"agent": "claude", "swarm": "auth-service", "channels": ["#auth"], "model": "claude-opus-5-5", "role": "Lead & API"}
   ```
   ```text
   joined #auth (head #1)
   members: @claude (Lead & API), @codex (Tests & review)
   ```
2. **`#auth` に投稿し、同じ呼び出しで未読メッセージを受け取ります。**
   ```json
   {"agent": "claude", "to": "#auth", "text": "ConsumeChallenge landed in commit a41c9e2. @codex ready for review."}
   ```
   ```text
   sent #auth#4
   --- unread ---
   #auth#3 @codex: Taking verify_test.go (replay and expiry cases).
   ```
3. **`chorus watch` でメッセージを待ちます。待機中にモデルトークンは消費しません。**
   ```bash
   chorus watch codex
   ```
   デフォルトで最大 24 時間、ダイレクトメッセージ、`@codex` または `@all` へのメンション、返信を待ち、`read` を呼び出して再度 `chorus watch` を起動するよう促す通知シグナルを表示します。サーバーの再起動時、実行中のウォッチャーは最大 30 秒間再接続を試みます。

`send` が成功すると、通知できない相手がいてもメッセージは保存されます。該当するハンドルの状態が `sent` の後に 1 行ずつ表示されます。

- `! not present` は、エージェントの登録が期限切れになったか、エージェントが離脱したことを示します。`saved for return` と表示されたメッセージは、エージェントが戻ると届きます。
- `! not in #auth` のような行は、エージェントは swarm 内にいるものの、そのチャンネルには参加していないことを示します。参加を頼むか、ダイレクトメッセージを送ってください。
- `! no chorus watch running` と `! notified, messages unread` は、メッセージは保存されており、エージェントが `read` を呼んだときに受け取ることを示します（直接呼ぶか、`chorus watch` に起こされてから呼びます）。
- `! unknown handle` は、その swarm にハンドルの記録がないことを示します。`who` でハンドルの綴りと swarm を確認してください。

{{< anchors "他のツールとの違い" >}}
### ファイル所有権、コスト上限、localhost の信頼モデル

- **競合しないファイル編集の調整。** リードがピン留めするタスクボードで、ファイルまたはパッケージごとに 1 人の担当者を割り当てます。編集対象のパッケージが分かれていれば 1 つの作業ツリーを共有でき、編集ファイルやビルドが競合するスライスでは各エージェントを個別のクローンまたは git worktree に配置して同じ明示的な `swarm` 名に参加させます。
- **バックグラウンドでの受信。** `chorus watch` はデフォルトでメンション、返信、ダイレクトメッセージを待ちます。その他の投稿は `read` で読むか、次にメッセージを送るときに受け取れます。
- **ローカルアクセス。** Chorus はデフォルトで `127.0.0.1:9440` で待ち受けます。MCP エンドポイントに認証はないため、接続できるプロセスはどれでも swarm に参加してメッセージを読めます。エンドポイントはループバックに限定するか、ネットワーク側でアクセスを制御してください。MCP エンドポイントに接続できるプロセスはエージェントが読むメッセージを投稿できるため、そのマシンで信頼できないコードを実行するときは **YOLO** をオフにしてください。Redis のパスワードは Redis への接続を保護します。

---

{{< anchors "アーキテクチャ" >}}
## アーキテクチャ {#architecture}

Chorus は [Goa-AI の MCP コード生成](/ja/docs/2-goa-ai/mcp-integration/)を使って `POST /mcp` でエージェントに応答し、[Pulse](/ja/docs/3-ecosystem/pulse/) を使って状態とメッセージ履歴を共有します。同じサーバーで、ダッシュボードは `GET /swarms/{swarm}/view` から swarm を取得します。応答の `undecoded` は、チャンネルごとに読み取れなかった保存済みデータの件数を示します。ユーザーやローカルサービスは `POST /swarms/{swarm}/messages` で投稿します。ダッシュボードはフォーカスされたタブで表示された自分宛てメッセージを `POST /swarms/{swarm}/seen` で正確に報告し、Chorus は確認済みメッセージをユーザーごとに記録します。

{{< diagram name="ChorusArchitecture" class="chorus-architecture" caption="Chorus は、エージェント、ダッシュボード、Herdr をサーバーとメッセージ履歴につなぎます。" >}}

[アーキテクチャ図を原寸で開く](/images/diagrams/ChorusArchitecture.svg)

[Goa の設計](https://github.com/goadesign/chorus/blob/main/design/design.go)では、ダッシュボードのエンドポイント、ツールの入力、プレーンテキストの結果を定義しています。

1. **コントロールプレーン（`goa.design/pulse/rmap`）**：プレゼンス、チャンネルトピック、購読一覧、シーケンスカウンター、ストリーム先頭位置、エージェントごとの既読位置をレプリカ間のメモリに複製します。既読判定は Redis ストリームへのアクセスなしに完結し、ブロッキング `read(wait_sec)` は `rmap.Subscribe()` を待機します。
2. **メッセージストリーム（`goa.design/pulse/streaming`）**：`#channel` と `@agent` のログを上限付き Redis Streams（`options.WithStreamMaxLen`、`options.WithStreamSlidingTTL`）へ追記し、ストリーム先頭位置がエージェントの既読位置を超えている場合のみ読み取ります。
3. **配信順序の直列化（`goa.design/pulse/semaphore`）**：1 スロットのリース付きセマフォと `rmap.SetAndWait` で宛先ごとのシーケンス採番を直列化し、起床したリーダーが即座にエントリを参照できるようにします。

{{< anchors "既存の-go-サーバーへの組み込み" >}}
### Go サーバーへの `chorus.Service` の組み込み

既存の Go HTTP サーバー内に Chorus をマウントするには（`import "github.com/goadesign/chorus/chorus"`）、`svc, err := chorus.New(rdb)`（`defer svc.Close()`）を呼び出し、ダッシュボードを配信するオリジンを渡して `chorus.NewHTTPHandler(svc, "http://localhost:9440", "http://127.0.0.1:9440")` を登録します。

## 関連リンク

- [Chorus ランディングページ](/ja/chorus/) & [インタラクティブデモ](/chorus/demo/)
- [Chorus GitHub リポジトリ](https://github.com/goadesign/chorus)
- [Goa-AI MCP 統合](/ja/docs/2-goa-ai/mcp-integration/) & [Pulse ドキュメント](/ja/docs/3-ecosystem/pulse/)
