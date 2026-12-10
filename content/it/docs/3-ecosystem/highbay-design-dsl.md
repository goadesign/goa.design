---
title: DSL di progettazione di Highbay
weight: 6
description: Segui un flusso di dominio dalla Story di Highbay agli eventi Pulse tipizzati, ai job dei worker e a uno scenario di accettazione.
llm_optimized: true
---

Segui un avviso nel [sistema di riferimento Incidents](https://github.com/goadesign/highbay/tree/main/examples/incidents). Il servizio Intake riceve l’avviso e pubblica `incident.opened`. Il servizio Correlator riceve un evento tipizzato e avvia un job per esaminare un deploy recente.

Dopo aver installato Highbay, esegui `highbay gen` da `examples/incidents` nel repository di Highbay per rigenerare i package client. Apri `services/intake/clients/incident_events/stream_gen.go` per vedere il publisher generato.

## Descrivere il flusso {#story}

Un flusso di Event Storming descrive che cosa avvia un’interazione, che cosa accade dopo e quali sono gli esiti rilevanti. Importa `github.com/goadesign/highbay/story/dsl` per dichiarare una `Story(name, func())` in Go. Usa `Actor(key, title, ...func())`, `Area(key, title, ...func())` e `Flow(key, title, func())` per assegnare nomi stabili ai partecipanti, alle aree di responsabilità e ai flussi.

In Incidents, un webhook avvia il flusso. `After` collega l’apertura dell’incidente alla richiesta. `Publishes` indica lo stream e il topic che trasportano l’evento.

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

Usa `Trigger(key, actorKey, summary, ...func())` per l’azione iniziale, `Happens(key, summary, ...func())` per un evento di dominio e `Reaction(key, summary, ...func())` per una risposta a un passaggio precedente. `After(stepKeys ...string)` indica i passaggi precedenti. `When(stepKey)` indica il passaggio che innesca una reazione. `Branch(label, func())` raggruppa un percorso alternativo e `AsOutcome()` contrassegna il passaggio che conclude un percorso.

Il flusso completo indica come esito il rollback oppure il suo rifiuto. Una `Decision(key, prompt, ...func())` con le relative `Option(label, ...func())` registra la scelta sulle condizioni che richiedono conferma. Un `Example(key, title, func())` specifica dati di ingresso e comportamento atteso con `Input`, `StepValue` ed `Expect`. `Kind` classifica un esempio come `deterministic` o `model_judged`. [Sorgente della Story di Incidents](https://github.com/goadesign/highbay/blob/main/examples/incidents/design/stories/incidents.go)

## Dichiarare eventi e job {#pulse-contracts}

Importa `github.com/goadesign/highbay/story/pulse` per dichiarare lo stream e il pool citati nel flusso. Assegna un tipo utente Goa a ogni evento e job affinché il codice generato riceva un payload concreto.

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

`Stream(key, func())` raggruppa le dichiarazioni `Event(topic, payload, ...func())`. `MaxLen(n int)` imposta un numero positivo di eventi conservati. Uno stream dichiarato nel DSL conserva tutti gli eventi se non specifichi una politica di conservazione. Puoi anche indicare esplicitamente questa politica con `Unbounded()`. [Streaming e conservazione degli eventi in Pulse](/it/docs/3-ecosystem/pulse/#streaming)

`Pool(key, func())` raggruppa le dichiarazioni `Job(key, payload, ...func())`. `MaxQueuedJobs(n int)` imposta un limite positivo per la coda. `RecoveryGrace(duration string)` accetta una durata Go positiva e regola il recupero quando un nodo worker scompare. [Dichiarazioni Pulse di Incidents](https://github.com/goadesign/highbay/blob/main/examples/incidents/design/events.go)

## Collegare i servizi {#relationships}

Aggiungi le relazioni corrispondenti al progetto Model in `diagram/`. In Incidents, la relazione di Intake dichiara `Publishes("incident_events", "incident.opened")` e quella di Correlator dichiara `Subscribes("incident_events", "incident.opened")`. Correlator dichiara inoltre `Dispatches("diagnostic_jobs", "diff_recent_deploy")` e `Processes("diagnostic_jobs", "diff_recent_deploy")`.

Highbay usa queste relazioni per selezionare i metodi di ogni servizio per eventi e job. Il passaggio della Story indica quando un evento o un job entra nel flusso. La relazione Model indica quali servizi lo inviano o lo gestiscono. [Sorgente Model di Incidents](https://github.com/goadesign/highbay/blob/main/examples/incidents/diagram/model/model.go) · [Relazioni in Model](/it/docs/3-ecosystem/model/#relazioni)

## Usare i package generati {#generated-clients}

`highbay gen` scrive `stream_gen.go` o `pool_gen.go` sotto `services/<service>/clients/<resource>/` per le relazioni dichiarate da ciascun servizio. Il `incident_events.Publisher` di Intake pubblica l’apertura dell’incidente. Il `incident_events.Handler` di Correlator riceve l’identificatore e il payload.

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

Crea il publisher con `NewPublisher`. In ricezione, `RunSink` prende un handler e un gruppo di consumer. `RunReader` esegue un reader indipendente con un handler. [Reader e gruppi di consumer in Pulse](/it/docs/3-ecosystem/pulse/#lettori-e-lavandini)

Il `diagnostic_jobs.Dispatcher` di Correlator invia un job con un identificatore. Il relativo `diagnostic_jobs.JobHandler` implementa il lavoro richiesto dal job.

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

Entrambe le interfacce includono `Stop`. Usa `NewDispatcher` per connettere un dispatcher e `StartWorker` per eseguire l’handler. Le interfacce generate precisano i payload e la tua applicazione implementa ciò che accade quando arriva un evento o un job. [Pool di worker in Pulse](/it/docs/3-ecosystem/pulse/#pool-di-lavoratori)

Ogni package generato contiene un file `mocks/mock_gen.go` con i mock delle sue interfacce. In un test, imposta un campo funzione tipizzato, come `mocks.Publisher.PublishIncidentOpenedFunc`, `mocks.Handler.HandleIncidentOpenedFunc`, `mocks.Dispatcher.DispatchDiffRecentDeployFunc` o `mocks.JobHandler.StartDiffRecentDeployFunc`. Ogni funzione usa il tipo di payload del package client che definisce l’interfaccia.

## Verificare il flusso {#verify-the-flow}

Highbay registra uno scenario per ogni flusso completo nella tabella generata `eval/design/story_tests.go`. Il flusso `auto_triage_and_rollback` di Incidents richiama l’hook di accettazione `AutoTriageAndRollback`, che esercita l’applicazione e verifica il comportamento previsto dalla progettazione. [Tabella Story generata](https://github.com/goadesign/highbay/blob/main/examples/incidents/eval/design/story_tests.go) · [Hook di accettazione di Incidents](https://github.com/goadesign/highbay/blob/main/examples/incidents/eval/acceptance/hooks.go)

Per approvare il progetto e avviare la verifica nel browser, consulta la [guida all’area di lavoro di Highbay](/it/docs/3-ecosystem/highbay/#checkpoints).
