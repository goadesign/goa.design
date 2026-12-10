---
title: Highbay Design DSL
weight: 6
description: Follow a domain flow from a Highbay Story to typed Pulse events, worker jobs, and an acceptance scenario.
llm_optimized: true
---

Follow an incident alert through the [Incidents reference system](https://github.com/goadesign/highbay/tree/main/examples/incidents). The Intake service receives the alert and publishes `incident.opened`. The Correlator receives a typed event and dispatches a job to inspect a recent deployment.

With Highbay installed, run `highbay gen` from `examples/incidents` in the Highbay repository to regenerate the client packages. Open `services/intake/clients/incident_events/stream_gen.go` to see the generated publisher.

## Describe the flow {#story}

An Event Storming flow describes what starts an interaction, what happens next, and which outcomes matter. Import `github.com/goadesign/highbay/story/dsl` to declare a `Story(name, func())` in Go. Inside it, use `Actor(key, title, ...func())`, `Area(key, title, ...func())`, and `Flow(key, title, func())` to give the participants, areas of responsibility, and flows stable names.

The Incidents flow starts with a webhook. `After` links the opened incident to that request. `Publishes` names the stream and topic that carry the event.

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

Use `Trigger(key, actorKey, summary, ...func())` for the first action, `Happens(key, summary, ...func())` for a domain event, and `Reaction(key, summary, ...func())` for a response to an earlier step. `After(stepKeys ...string)` names predecessors. `When(stepKey)` names the step that triggers a reaction. `Branch(label, func())` groups an alternate path, and `AsOutcome()` marks a step that completes a path.

The full flow marks the rollback or its rejection as an outcome. A `Decision(key, prompt, ...func())` with `Option(label, ...func())` records the choice about when the rollback requires confirmation. An `Example(key, title, func())` records concrete input and expected behavior with `Input`, `StepValue`, and `Expect`. `Kind` describes an example as `deterministic` or `model_judged`. [Incidents Story source](https://github.com/goadesign/highbay/blob/main/examples/incidents/design/stories/incidents.go)

## Declare events and jobs {#pulse-contracts}

Import `github.com/goadesign/highbay/story/pulse` to declare the stream and pool referenced by the flow. Give each event and job a Goa user type so generated code receives a concrete payload.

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

`Stream(key, func())` groups `Event(topic, payload, ...func())` declarations. `MaxLen(n int)` sets a positive retained-event count. A stream declared in this DSL keeps all events when you leave retention unspecified. You can also declare that policy with `Unbounded()`. [Pulse streaming runtime and retention](/docs/3-ecosystem/pulse/#streaming)

`Pool(key, func())` groups `Job(key, payload, ...func())` declarations. `MaxQueuedJobs(n int)` sets a positive queue limit. `RecoveryGrace(duration string)` takes a positive Go duration and controls recovery when a worker node disappears. [Incidents Pulse declarations](https://github.com/goadesign/highbay/blob/main/examples/incidents/design/events.go)

## Connect the services {#relationships}

Add the corresponding relationships to the Model design in `diagram/`. In Incidents, Intake's relationship declares `Publishes("incident_events", "incident.opened")` and Correlator's declares `Subscribes("incident_events", "incident.opened")`. Correlator declares both `Dispatches("diagnostic_jobs", "diff_recent_deploy")` and `Processes("diagnostic_jobs", "diff_recent_deploy")`.

Highbay uses these relationships to select the event and job methods for each service. The Story step describes when an event or job is part of the flow. The Model relationship names the services that send or handle it. [Incidents Model source](https://github.com/goadesign/highbay/blob/main/examples/incidents/diagram/model/model.go) · [Model relationships](/docs/3-ecosystem/model/#relationships)

## Use the generated packages {#generated-clients}

`highbay gen` writes `stream_gen.go` or `pool_gen.go` under `services/<service>/clients/<resource>/` for the relationships the service declares. Intake's `incident_events.Publisher` publishes the opened event. Correlator's `incident_events.Handler` receives its ID and payload.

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

Construct the publisher with `NewPublisher`. On the receiving side, `RunSink` takes a handler and a consumer group. `RunReader` runs an independent reader with a handler. [Pulse readers and consumer groups](/docs/3-ecosystem/pulse/#readers-vs-sinks)

Correlator's `diagnostic_jobs.Dispatcher` sends a job with an ID. Its `diagnostic_jobs.JobHandler` implements the work the job performs.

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

Both interfaces include `Stop`. Use `NewDispatcher` to connect a dispatcher and `StartWorker` to run your handler. The generated interfaces spell out the payloads, and your application implements what happens when the event or job arrives. [Pulse worker pools](/docs/3-ecosystem/pulse/#worker-pools)

Each generated package has a `mocks/mock_gen.go` file with mocks for its interfaces. For a test, set a typed function field such as `mocks.Publisher.PublishIncidentOpenedFunc`, `mocks.Handler.HandleIncidentOpenedFunc`, `mocks.Dispatcher.DispatchDiffRecentDeployFunc`, or `mocks.JobHandler.StartDiffRecentDeployFunc`. Each function takes the payload type from the client package that owns the interface.

## Verify the flow {#verify-the-flow}

Highbay registers a scenario for each complete flow in the generated `eval/design/story_tests.go` table. The Incidents flow `auto_triage_and_rollback` calls the acceptance hook `AutoTriageAndRollback`. The hook exercises the application and asserts the behavior the design calls for. [Generated Story table](https://github.com/goadesign/highbay/blob/main/examples/incidents/eval/design/story_tests.go) · [Incidents acceptance hook](https://github.com/goadesign/highbay/blob/main/examples/incidents/eval/acceptance/hooks.go)

To take the design through agreement and verification in the browser, follow the [Highbay workspace guide](/docs/3-ecosystem/highbay/#checkpoints).
