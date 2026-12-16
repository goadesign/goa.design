---
title: "Highbay"
weight: 5
description: "コーディングエージェントの役割を分離して API・MCP サーバー・AI ワークフローを構築・検証します。ブラウザで仕様判断を確定し、システムの空行・テストを除く Go コードの 92.1%（リファレンスシステム Incidents での実績）を生成し、マージ前に独立したシナリオテストを実行します。"
llm_optimized: true
---

[Highbay](https://github.com/goadesign/highbay) は、普段使っているコーディングエージェントに API・MCP サーバー・AI ワークフロー向けの構造化された開発フローを提供します。各サービスは共通のプロジェクト構成（`design/`、`gen/`、`cmd/`、`internal/`、`eval/`）、認証・OpenTelemetry トレースとバッファ付きログ（[Clue](/ja/docs/3-ecosystem/clue/)）・Redis Streams キューとワーカープール（[Pulse](/ja/docs/3-ecosystem/pulse/)）・永続ワークフローの組み込みルール、および [Goa](/ja/docs/1-goa/) と [Goa-AI](/ja/docs/2-goa-ai/) の決定論的コード生成を共有します。**Architect** が提案を起草し、独立した **Skeptic** がフローと契約をレビューし、未決の仕様判断や自律範囲はブラウザの `/views` ワークスペースで確定し、**Builders** が生成済み Go インターフェースに対してハンドラーを実装し、独立した **Tester** が専用 Git コピーでシナリオ検査を書き、**Approve and merge** の前に Highbay が全サービスをまとめて検証します。

3 サービス構成の障害対応プラットフォーム `Incidents` のウォークスルーは [Highbay ページ](/ja/highbay/)を参照してください。

## インストール

Highbay は macOS または Linux で動作し、**Go 1.27.3 以上**、**Git 2.45 以上**（`user.name` と `user.email` 設定済み）、および **Docker**（`check_project` が Linux コンテナ内で Builder のコンパイル・単体テストを実行するために使用）を使用します。

Homebrew、`npx`、または `go install` で `highbay` をインストールし、コーディングエージェントを登録します：

```bash
# macOS または Linux (Homebrew)
brew install goadesign/tap/highbay
highbay up

# Linux または macOS (Node.js 20+)
npx @goadesign/highbay up

# または Go 1.27.3+
go install github.com/goadesign/highbay/cmd/highbay@latest
highbay up
```

`highbay up` は検出されたコーディングエージェント（Claude Code、Codex、Cursor、Antigravity、Gemini CLI、Windsurf、GitHub Copilot CLI、VS Code）に `highbay stdio` MCP サーバーと `/highbay`（Codex では `$highbay`）スキルを登録し、[Chorus](/ja/docs/3-ecosystem/chorus/) がインストールされていれば起動します。`highbay update` を実行すれば、バイナリ、スキル、MCP 登録、Herdr コンパニオンをその場で更新でき、Chorus を起動せずに MCP とスキルだけ登録する場合は `highbay setup -global` を使います。すでにコーディングエージェントを開いていた場合は再読み込みするか新しいセッションを開始してください。

[Herdr](https://herdr.dev) の設定フォルダ（`$HERDR_APP_HOME` または `~/.config/herdr-app`）がある場合、フローティングコンパニオン `mods/highbay/` もインストールされ、macOS でショートカットが空いていれば **Command+Option+Shift+H**（`⌥⌘⇧H`）が割り当てられます。

## プロジェクトの開始 {#blank-and-example}

プロジェクトフォルダで `highbay` を実行するとブラウザで `/views` ワークスペースが開きます。空のフォルダでは **Discover** が作りたいものを尋ね（`What do you want to build?`、各 5 MiB まで最大 5 ファイル添付可能）、**Start designing** を選択すると依頼を保存し、選択したコーディングエージェントを **Architect** として起動してチームの進行状況と初期アウトカムを **What the proposal will cover** に表示し、初期ワークスペースを作成して **Skeptic** の独立レビューを実行したうえで **Design** を開きます。

エディタやターミナルですでにコーディングセッションを開いている場合は、そのまま `/highbay`（Codex では `$highbay`）を実行します：

```text
/highbay Pod ログ取得とオンコール承認付きロールバックの MCP ツールを備えたマルチテナント障害対応プラットフォームを構築して。
```

最初の Highbay MCP 呼び出しでプロジェクトのローカル Highbay サーバーが起動または接続され、現在のセッションが **Architect** として登録されて `open_views` で `/views` が開きます。未保存の下書きを保ったまま変更一覧へ戻ったり別の変更を始めたりしたいときは、上部バーのプロジェクト名を選択します。

まだ初期化されていないフォルダでは、Architect が `init_project(dir: ".")` を呼び出します（Go モジュールパスを指定しなかった場合はフォルダ名から `example.com/<folder>` を導出します。初回は Go モジュールの取得とコンパイルに数分かかります）：

- **新規ワークスペース（`worked_example: false`、デフォルト）**: `init_project` と `highbay init` は、Goa・Goa-AI・Model・Story を `go.mod` に固定した 2 モジュール構成（`<module>` と `<module>/eval`）と起動確認チェックを作成し、自分の `design/stories/` と `design/` をすぐ書き始められる状態にします。
- **動作するサンプル（`worked_example: true` / `-example`）**: Goa-AI エージェント、ツール、`Story` フロー、スクリプト評価スイートの一式を先に試したい場合は、CLI で `-example` を渡すかエージェントに `worked_example: true` を指定します：

```bash
highbay init -dir ./demo-shop -module example.com/shop -example
```

- **既存の Go / Goa リポジトリ**: 少なくとも 1 つの Git コミットを持つ既存 Go モジュールのルートで `highbay` を実行します。**Discover** は現在のコミットを Go モジュール、独自レイアウトの Goa リポジトリ、または Golden Path リポジトリとして分類し（`go.work`、ローカルの `replace` ディレクティブ、入れ子モジュール、未コミットの `go.mod` や設計ファイルなどのブロッカーがある場合は対処方法を示して停止します）、そのコミットの不変コピー上で `GOWORK=off go test ./...` を実行します。ベースラインテストが失敗した場合は、**Have Highbay fix tests first** で分離ブランチ上の修復を実行します。Highbay は修復済みテストを実行したあと、修復済みコードに対して開始コミットの未改変テストとフィクスチャを実行し、確認後にマージを承認できます。既存の Golden Path リポジトリはそのまま設計を開始でき、`<module>/eval` または `highbay verification set` で登録した検証スイートを使えます。Golden Path 外のリポジトリでは **Adopt with my request** または **Migrate first**（**Start migration**）を選択できます。**Migrate first** は機能リクエストを待機させたまま既存挙動を Golden Path へ移行し、修復コミット後の **Restart migration** や、Go モジュールテストと承認済み移行 Story で検証する任意の **Clean up legacy code** を経て、確定した Golden Path コミット上で **Start designing** を開始します。詳しくは [Existing Go and Goa repositories](https://github.com/goadesign/highbay/blob/main/docs/HOW_IT_WORKS.md#existing-go-and-goa-repositories) と [What a build adds](https://github.com/goadesign/highbay/blob/main/docs/HOW_IT_WORKS.md#what-a-build-adds) を参照してください。`highbay gen` は Goa の HTTP・gRPC・JSON-RPC・MCP 設計に対応しています（gRPC を使う場合は `highbay up -protobuf` を一度実行して固定バージョンの protobuf コンパイラと Go プラグインを導入します）。

{{< highbay-views >}}

## 役割とワークスペース構成 {#workflow}

1 つのコーディングエージェントがアプリケーションとそれを検査するテストの両方を書くと、未決の仕様判断が黙って推測され、両側に同じ前提が埋め込まれます。Highbay は作業コピーと MCP 資格情報を分けて責務を分離し、`/views` では **Discover**、**Design**、**Build**、**Validate** の各ステージを **Needs you**、**Inspect**（**Overview**、**Architecture**、**Contracts**、**Design doc**、およびリビジョン比較時の **Before and after**）、およびドック型の **Agents** ペイン（**Project channel**、**Terminals**、**Models**）と組み合わせて案内します：

| 参加者 | 接続経路 | 役割 |
|--------|----------|------|
| **あなた** | ブラウザワークスペース（`/views`） | リクエストの送信、未決 `Decision` への回答（**Answer**）、アーキテクチャや設計文書の確認、**Agree and build** によるビルド開始、**Agents** での進行確認、**Validate** での **Approve and merge** |
| **Architect** | `highbay` MCP（`.highbay-draft` 作業コピー） | 空フォルダの初期化、初期アウトカムの提示、`Story` フロー（`design/stories/`）・C4 モデル・Goa/Goa-AI 契約・`docs/design/` の作成、**Project channel** での応答、提案の保存と改訂を担当 |
| **Skeptic** | `highbay` MCP（`.highbay-skeptic` 作業コピー） | 提案リビジョンごとにフローとサービス契約を独立してレビューし、合意前に指摘や判断項目を提示 |
| **Tester** | `highbay` MCP（`.highbay-tests` 作業コピー） | 合意した契約から、変更された `Story` フローのシナリオテストを `eval/` に作成（サービスコードは編集せず、フロー変更のない追従変更では既存 `eval/` スイートを再利用） |
| **Builders** | `highbay` MCP（`.highbay-build` スライス） | ビルドのベースコミット（`design/`、`gen/`、`clients/`）から開始し、ハンドラーを並列実装し、必要に応じて `generate_code` で外部クライアントモックを更新し、Docker コンテナで検査して検証を依頼 |
| **Highbay サーバー** | プロジェクト単位のローカルプロセス | ロール権限の強制、`eval/` スイートのコンパイル・受理、ダイジェスト固定候補バイナリのビルド、検証実行、承認記録を担当 |

## コーディングエージェントにおけるコード生成の効果 {#codegen}

HTTP ルーター、JSON-RPC ハンドラー、MCP サーバー、入力検証、ツールの JSON スキーマをコーディングエージェントが手書きすると、定型コードにトークンを消費し、ターンごとに実装規約もばらつきます。Highbay は責務ごとに分かれた仕組みでコード生成を合意済みビルドに組み込みます：

- **生成済みの `gen/` と `clients/`（`highbay gen`）**: ビルドが開始されると、Highbay は合意済みの `design/` とそこから生成したコードをビルドのベースコミット（`highbay/base-<n>-g0`）として記録します。Goa と Goa-AI が `gen/` を書き出し、Highbay が C4 の呼び出し関係ごとの型付きクライアントパッケージを `services/<caller>/clients/<pkg>/` に書き出します（`highbay gen` は作業ツリー内の同じファイルを再生成します。Builders が設計を再生成することはなく、スライス内の `generate_code` は `services/<svc>/clients/<client>/mocks/mock_gen.go` の外部クライアントモックのみを更新します）。宣言された HTTP・gRPC・JSON-RPC・MCP トランスポート向けのハンドラー、サービス間の型付きクライアント、コーデック、構造バリデーションに加え、Goa-AI ツールの JSON スキーマ、メソッド接続、サーバー注入フィールド、承認ゲート、および無効化されていない限りモジュール直下の `AGENTS_QUICKSTART.md` が出力されます。リファレンスシステム `Incidents` では空行とテストを除く Go コードの 92.1% をモデル出力トークンゼロで生成します（全体のトークン使用量は変更に必要なコンテキストや反復・レビュー量によって変わります）。
- **焦点を絞った開始コンテキスト**: 編集の出発点は `design/` と生成済み Go インターフェースになり、トランスポートやスキーマの全ファイルを毎回プロンプトに読み込ませずに済みます。
- **モデルを問わない一貫した生成構造**: 単一のコンパイラから `gen/` を再生成するため、周辺の実装を Claude・Codex・Gemini のどれが担当してもトランスポートや検証、ツールスキーマの構造が揃います。
- **ロールをまたぐコンパイル検査とサーバー検査**: メソッドの戻り値の型を変更して再生成すると、古い型を返すハンドラーは `go build` で失敗し、モデルが組み立てた不正なツール呼び出しは実行時に拒否されます。これとは別に、Highbay は Tester の割り当て準備・検査時に必須 `Story` フローを `eval/design/story_tests.go` に書き出し、Go の実行コードを `eval/gen/` に生成したうえでテストプログラムをビルドしてシナリオ一覧を検査し、`verify_change` では合意リビジョンと `design/` が異なるコミットを拒否します。

エージェント向けの契約設計の詳細は [コーディングエージェントと開発する](/ja/docs/ai-development/) を参照してください。

Story のフローからイベント、ジョブ、テストの生成コードまでの流れは、[Highbay の設計 DSL ガイド](/ja/docs/3-ecosystem/highbay-design-dsl/)を参照してください。

## 5 つのチェックポイント（`CP1`〜`CP5`） {#checkpoints}

設計スナップショット、受理されたテストコミット、ライブターゲット、検証実行、承認はすべて Change Card の厳密な `request_revision` ダイジェストに紐づきます：

1. **`CP1`: 提案で合意する**: Architect が `.highbay-draft` で `Story` フロー（`github.com/goadesign/highbay/story/dsl`）と Goa 契約を評価し、Skeptic が `.highbay-skeptic` でレビューします。未決の `Decision` に回答し（**Answer**）、因果フローを順に確認し（**Walk the design**）、必要に応じて `docs/design/` へのコメントや **Project channel** での相談を行い、**Design** の **Agree and build** で確定します。
2. **`CP2`: アーキテクチャと契約を確認する**: **Inspect** を開き、Goa と [Model](/ja/docs/3-ecosystem/model/) 設計から生成された C4 コンテキスト図・コンテナ図（**Architecture**）、サービス別の操作と Goa-AI ツールポリシー（**Contracts**）、および設計根拠（**Design doc**、編集依頼を確認する **Design updates** 付き）を確認します。
3. **`CP3`: ライブ環境でプロンプトを調整する（任意）**: サービスに Goa-AI エージェントが含まれ、モデルプロバイダーキーまたはゲートウェイを設定している場合、マージ前に候補のライブコピーを起動（**Try it first**）して実行時プロンプトの上書きを試せます。
4. **`CP4`: 候補コミットを検証する**: Highbay は Tester の `eval/` モジュールをブランチ `highbay/tests-<n>` 上でコンパイル・検査してからテストコミットとして受理し（`Story` フローに変更がない場合は受理済み `eval/` スイートを再利用）、続いて統合された候補コミットをビルドして **Validate** で検証を実行します（`eval/` スイートがライブプロバイダーを呼ばない限りモデル API キーは不要です）。失敗したシナリオがある場合は **Validate** に失敗箇所と **What happens next** が表示され、Builders が該当サービスを修正します（チームとの連絡はいつでも **Agents → Project channel** から行えます）。オペレーターがホールドアウト付きの別評価器を設定している場合、Highbay は Builders 向けレポート（`Report.ForBuilders()`）で各ホールドアウトの結果を匿名名で表示し、シナリオ名・チェック内容・診断情報を除外します（Tester はホールドアウトを提出できません）。
5. **`CP5`: 承認してマージする**: **Validate** で合格したシナリオレポート（**See verification evidence**、**Try it first**）を確認し、承認を記録して（プロモーション設定がある場合はリリースバイナリのダイジェスト照合も可能）、**Approve and merge** をクリックすると検証済みの候補コミットとテストコミットがチェックアウト中のブランチにマージされます。

## ライブターミナル、Herdr Core、Chorus {#herdr}

**Agents → Models**（およびリクエストや Build の開始前）では、各ロールのコーディングエージェント・モデル・推論レベルを選択できます（変更はプロジェクトごとに即時保存されます）。複数のコーディングエージェントファミリー（例：Claude Code と Codex）がインストールされている場合、Highbay は設計・レビュー・実装・テストに異なるファミリーを優先して割り当てますが、1 つの CLI で全ロールを担うこともできます。

`highbay up` は同意を得たうえで互換バージョンの [Herdr Core](https://herdr.dev)（`hc`）と [Chorus](/ja/docs/3-ecosystem/chorus/) を導入し、両ローカルサービスを起動します。Highbay は対応する作業中エージェントペインを引き継ぎ、Architect・Skeptic・Builders・Tester を Herdr Core 管理下の PTY ターミナルで起動して、Chorus 経由のメッセージを **Agents → Project channel** に配信し（宛先指定なしの投稿は `@Architect` に届き、`@Skeptic`・`@Tester`・`@Builder(commander)`・`@all` で明示的に宛先指定でき、返信は発言したアクティブなエージェントに届きます）、**Agents → Terminals** から各ロールのターミナルを閲覧・操作できるようにします（`herdr-app` 導入済みの macOS では **⌥⌘⇧H** でフローティングコンパニオンも開けます）。

## アーキテクチャとプロセス境界 {#architecture}

Highbay は、サービスの実装やテストに他のサービスのパッケージを直接インポートするコードを追加すると、その変更を拒否します。Incidents の例では、アーキテクチャモデルで `commander` から `correlator` への gRPC 呼び出しを宣言します。Highbay はこの呼び出しに使う型付き Go クライアントを `commander` 用に生成します。また、合意済みの設計、生成された契約、Tester のシナリオに対する Builders の変更も拒否します。[Highbay が適用するポリシーを見る](https://github.com/goadesign/highbay/blob/main/docs/POLICIES.md)

{{< figure src="/images/diagrams/HighbayArchitecture.svg" alt="Architect、Skeptic、Browser Workspace、Highbay Server、Tester、Builders、Verifier を示す Highbay アーキテクチャ" class="img-fluid" >}}

1. **ポータブルな `Story` DSL（`github.com/goadesign/highbay/story/dsl`）**: `design/` と並べて `design/stories/` にアクター、ドメイン領域、因果フロー（`Trigger`、`Happens`、`Reaction`、`AsOutcome`）、未決の `Decision`、具体的な `Example` を Go で宣言します。ビルドが有効になるには、変更されたすべてのフローに対応するシナリオテストが `eval/` に必要です（Highbay は必須シナリオが宣言されていることを確認して実行しますが、テスト内のアサーションが十分かどうかまでは判定しません）。
2. **Goa・Goa-AI・Highbay コード生成（`highbay gen`）**: ビルド開始時に Highbay が合意済みの `design/`、Goa と Goa-AI が生成する `gen/`、および Highbay が C4 の呼び出し関係から生成する `services/<caller>/clients/` パッケージをベースコミットに記録するため、どのエージェントも生成コードを手編集しません（`highbay gen` は作業ツリーで同じファイルを再生成し、Builders は外部クライアントモックの更新にのみ `generate_code` を使用します）。
3. **テストモジュールの受理（`internal/testwriter`）**: テストが有効になる前に、Highbay が Story テスト表を再生成し、`eval/` 以外のファイルが変更されていないことを確認してテストバイナリをコンパイルし、受理コミットを `highbay/tests-<n>` に記録します。
4. **候補検証とローカル実行（`verify/candidate`）**: ロール別の資格情報は Highbay 内で各ロールが呼べる操作を制限し、提案への合意・承認記録・マージを行えるのはあなただけです。エージェント、設計評価、候補バイナリ、`eval/` スイートは現在のユーザーアカウント権限の通常のローカルプロセスグループとしてファイルとネットワークへのアクセスを持って動作し、Builders の `check_project` はローカルの Docker コンテナ内でコンパイルと単体テストを実行します。

## 関連リンク

- [Highbay GitHub リポジトリ](https://github.com/goadesign/highbay): ソースコード、`HOW_IT_WORKS.md`、`REFERENCE.md`、`story/dsl`
- [Highbay ページ](/ja/highbay/): インタラクティブなワークスペースウォークスルーと機能概要
- [Chorus ドキュメント](/ja/docs/3-ecosystem/chorus/): **Project channel** で使われる `#channel` と `@agent` 連携
- [コーディングエージェントと開発する](/ja/docs/ai-development/): Goa と Goa-AI の契約ファースト開発フロー
