---
title: Highbay の設計 DSL
weight: 6
description: Highbay の Story から、型付きの Pulse イベント、ワーカーのジョブ、受け入れシナリオまでをたどります。
llm_optimized: true
---

[Incidents リファレンスシステム](https://github.com/goadesign/highbay/tree/main/examples/incidents)で、アラートの処理をたどります。Intake サービスはアラートを受け取り、`incident.opened` を発行します。Correlator サービスは型付きイベントを受け取り、直近のデプロイを調べるジョブを送ります。

Highbay をインストールしたら、Highbay リポジトリの `examples/incidents` で `highbay gen` を実行し、クライアントパッケージを再生成します。生成されたパブリッシャーは `services/intake/clients/incident_events/stream_gen.go` で確認できます。

## フローを記述する {#story}

イベントストーミングのフローには、何が処理を始め、次に何が起こり、どの結果に至るかを記述します。`github.com/goadesign/highbay/story/dsl` をインポートして、Go で `Story(name, func())` を宣言します。`Actor(key, title, ...func())`、`Area(key, title, ...func())`、`Flow(key, title, func())` を使い、参加者、責務の範囲、フローそれぞれに一貫した名前を付けます。

Incidents では Webhook がフローを開始します。`After` は、インシデントの開始をそのリクエストに結び付けます。`Publishes` は、イベントを発行するストリームとトピックを指定します。

```go
Trigger(
  "webhook_arrives",
  "alert_webhook",
  "Report a 5xx spike",
  func() {
    InArea("alert_ingestion")
    Calls("intake", "ingest_alert")
  },
)

Happens(
  "incident_opened",
  "Open and publish the incident",
  func() {
    After("webhook_arrives")
    InArea("alert_ingestion")
    Publishes(
      "incident_events",
      "incident.opened",
    )
  },
)
```

最初のアクションには `Trigger(key, actorKey, summary, ...func())`、ドメインイベントには `Happens(key, summary, ...func())`、先行ステップへの応答には `Reaction(key, summary, ...func())` を使います。`After(stepKeys ...string)` は先行ステップを指定し、`When(stepKey)` はリアクションのきっかけとなるステップを指定します。`Branch(label, func())` は別の経路をまとめ、`AsOutcome()` はその経路の結果となるステップを示します。

フロー全体では、ロールバックの実行または却下が結果になります。`Decision(key, prompt, ...func())` と `Option(label, ...func())` で、どの条件でロールバックに確認が必要かを記録します。`Example(key, title, func())` では、`Input`、`StepValue`、`Expect` を使って具体的な入力と期待する動作を記述します。`Kind` には `deterministic` または `model_judged` を指定します。[Incidents の Story ソース](https://github.com/goadesign/highbay/blob/main/examples/incidents/design/stories/incidents.go)

## イベントとジョブを宣言する {#pulse-contracts}

`github.com/goadesign/highbay/story/pulse` をインポートして、フローから参照するストリームとプールを宣言します。イベントとジョブに Goa のユーザー型を指定すると、生成コードは具体的な型のペイロードを受け取ります。

```go
var _ = pulse.Stream(
  "incident_events",
  func() {
    pulse.MaxLen(10000)
    pulse.Event(
      "incident.opened",
      shared.IncidentOpenedEvent,
    )
  },
)

var _ = pulse.Pool(
  "diagnostic_jobs",
  func() {
    pulse.MaxQueuedJobs(256)
    pulse.RecoveryGrace("30s")
    pulse.Job(
      "diff_recent_deploy",
      shared.DiagnosticJobPayload,
    )
  },
)
```

`Stream(key, func())` は `Event(topic, payload, ...func())` の宣言をまとめます。`MaxLen(n int)` には保持するイベント数として正の整数を指定します。この DSL では、保持方法を指定しなければ、ストリームはすべてのイベントを保持します。`Unbounded()` で同じ方針を明示することもできます。[Pulse のストリーミングと保持方法](/ja/docs/3-ecosystem/pulse/#ストリーミング)

`Pool(key, func())` は `Job(key, payload, ...func())` の宣言をまとめます。`MaxQueuedJobs(n int)` はキューに入るジョブ数の上限を指定します。`RecoveryGrace(duration string)` は Go の正の期間を表す文字列を受け取り、ワーカーノードが失われた場合の復旧を制御します。[Incidents の Pulse 宣言](https://github.com/goadesign/highbay/blob/main/examples/incidents/design/events.go)

## サービスを接続する {#relationships}

`diagram/` にある Model の設計に対応する関係を追加します。Incidents では、Intake 側の関係に `Publishes("incident_events", "incident.opened")`、Correlator 側の関係に `Subscribes("incident_events", "incident.opened")` を宣言します。Correlator は `Dispatches("diagnostic_jobs", "diff_recent_deploy")` と `Processes("diagnostic_jobs", "diff_recent_deploy")` も宣言します。

Highbay はこれらの関係から、サービスごとに必要なイベントとジョブのメソッドを選びます。Story のステップは、イベントやジョブがフローのいつ登場するかを記述します。Model の関係は、それを送信または処理するサービスを示します。[Incidents の Model ソース](https://github.com/goadesign/highbay/blob/main/examples/incidents/diagram/model/model.go) · [Model の関係](/ja/docs/3-ecosystem/model/#関係relationship)

## 生成されたパッケージを使う {#generated-clients}

`highbay gen` はサービスが宣言した関係に応じて、`services/<service>/clients/<resource>/` に `stream_gen.go` または `pool_gen.go` を生成します。Intake の `incident_events.Publisher` はインシデントの開始を発行します。Correlator の `incident_events.Handler` はイベント ID とペイロードを受け取ります。

```go
PublishIncidentOpened(
  ctx context.Context,
  value *IncidentOpenedEvent,
) (string, error)

HandleIncidentOpened(
  ctx context.Context,
  id string,
  value *IncidentOpenedEvent,
) error
```

`NewPublisher` でパブリッシャーを作成します。受信側の `RunSink` にはハンドラーとコンシューマーグループを渡します。`RunReader` はハンドラーを使って独立したリーダーを実行します。[Pulse の Reader とコンシューマーグループ](/ja/docs/3-ecosystem/pulse/#reader-と-sink-の違い)

Correlator の `diagnostic_jobs.Dispatcher` は ID 付きのジョブを送信します。`diagnostic_jobs.JobHandler` はジョブの処理を実装します。

```go
DispatchDiffRecentDeploy(
  ctx context.Context,
  id string,
  value *DiagnosticJobPayload,
) error

StartDiffRecentDeploy(
  ctx context.Context,
  id string,
  value *DiagnosticJobPayload,
) error

Stop(
  ctx context.Context,
  id string,
) error
```

どちらのインターフェースも `Stop` を持ちます。`NewDispatcher` でディスパッチャーを接続し、`StartWorker` でハンドラーを実行します。生成されたインターフェースがペイロードの型を定め、イベントやジョブが届いたときの処理はアプリケーションが実装します。[Pulse のワーカープール](/ja/docs/3-ecosystem/pulse/#ワーカープール)

各パッケージの `mocks/mock_gen.go` に、生成されたインターフェースのモックがあります。テストでは `mocks.Publisher.PublishIncidentOpenedFunc`、`mocks.Handler.HandleIncidentOpenedFunc`、`mocks.Dispatcher.DispatchDiffRecentDeployFunc`、`mocks.JobHandler.StartDiffRecentDeployFunc` などの型付き関数フィールドを設定します。各関数は、そのインターフェースを定義するクライアントパッケージのペイロード型を使います。

## フローを検証する {#verify-the-flow}

Highbay は完結したフローごとに、生成された `eval/design/story_tests.go` のテーブルへシナリオを一つ登録します。Incidents の `auto_triage_and_rollback` フローは、受け入れテストのフック `AutoTriageAndRollback` を呼び出します。フックはアプリケーションを動かし、設計で定めた動作を検証します。[生成された Story テーブル](https://github.com/goadesign/highbay/blob/main/examples/incidents/eval/design/story_tests.go) · [Incidents の受け入れテストのフック](https://github.com/goadesign/highbay/blob/main/examples/incidents/eval/acceptance/hooks.go)

ブラウザーで設計を承認して検証を実行する手順は、[Highbay のワークスペースガイド](/ja/docs/3-ecosystem/highbay/#checkpoints)を参照してください。
