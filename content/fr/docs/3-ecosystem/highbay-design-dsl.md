---
title: DSL de conception de Highbay
weight: 6
description: Suivez un flux métier depuis une Story Highbay jusqu’aux événements Pulse typés, aux tâches d’arrière-plan et à un scénario d’acceptation.
llm_optimized: true
---

Suivez une alerte dans le [système de référence Incidents](https://github.com/goadesign/highbay/tree/main/examples/incidents). Le service Intake reçoit l’alerte et publie `incident.opened`. Le service Correlator reçoit un événement typé et lance une tâche pour examiner un déploiement récent.

Après avoir installé Highbay, lancez `highbay gen` depuis `examples/incidents` dans le dépôt Highbay pour régénérer les packages clients. Ouvrez `services/intake/clients/incident_events/stream_gen.go` pour voir le producteur généré.

## Décrire le flux {#story}

Un flux d’Event Storming décrit le déclencheur d’une interaction, la suite des étapes et les résultats qui comptent. Importez `github.com/goadesign/highbay/story/dsl` pour déclarer une `Story(name, func())` en Go. Utilisez `Actor(key, title, ...func())`, `Area(key, title, ...func())` et `Flow(key, title, func())` pour donner des noms stables aux acteurs, aux périmètres de responsabilité et aux flux.

Dans Incidents, un webhook déclenche le flux. `After` relie l’ouverture de l’incident à cette requête. `Publishes` nomme le flux d’événements et le sujet qui transporte l’événement.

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

Utilisez `Trigger(key, actorKey, summary, ...func())` pour l’action initiale, `Happens(key, summary, ...func())` pour un événement métier et `Reaction(key, summary, ...func())` pour une réponse à une étape antérieure. `After(stepKeys ...string)` nomme les étapes précédentes. `When(stepKey)` nomme l’étape qui déclenche une réaction. `Branch(label, func())` regroupe un parcours alternatif et `AsOutcome()` marque l’étape qui termine un parcours.

Le flux complet marque le retour à la version précédente ou son rejet comme résultat. Une `Decision(key, prompt, ...func())` et ses `Option(label, ...func())` consignent le choix des conditions de confirmation. Un `Example(key, title, func())` précise les entrées et le comportement attendu avec `Input`, `StepValue` et `Expect`. `Kind` classe l’exemple en `deterministic` ou `model_judged`. [Source de la Story Incidents](https://github.com/goadesign/highbay/blob/main/examples/incidents/design/stories/incidents.go)

## Déclarer les événements et les tâches {#pulse-contracts}

Importez `github.com/goadesign/highbay/story/pulse` pour déclarer le flux d’événements et le pool référencés dans le flux métier. Associez un type utilisateur Goa à chaque événement et tâche pour fournir au code généré une charge utile concrète.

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

`Stream(key, func())` regroupe les déclarations `Event(topic, payload, ...func())`. `MaxLen(n int)` fixe un nombre positif d’événements conservés. Un flux défini dans ce DSL conserve tous les événements si vous ne précisez pas de politique de rétention. `Unbounded()` déclare explicitement cette politique. [Flux d’événements et rétention dans Pulse](/fr/docs/3-ecosystem/pulse/#streaming)

`Pool(key, func())` regroupe les déclarations `Job(key, payload, ...func())`. `MaxQueuedJobs(n int)` fixe une limite positive pour la file. `RecoveryGrace(duration string)` accepte une durée Go positive et règle la reprise lorsqu’un nœud de traitement disparaît. [Déclarations Pulse d’Incidents](https://github.com/goadesign/highbay/blob/main/examples/incidents/design/events.go)

## Relier les services {#relationships}

Ajoutez les relations correspondantes au modèle Model dans `diagram/`. Dans Incidents, la relation d’Intake déclare `Publishes("incident_events", "incident.opened")` et celle de Correlator déclare `Subscribes("incident_events", "incident.opened")`. Correlator déclare aussi `Dispatches("diagnostic_jobs", "diff_recent_deploy")` et `Processes("diagnostic_jobs", "diff_recent_deploy")`.

Highbay sélectionne les méthodes d’événements et de tâches de chaque service à partir de ces relations. L’étape de la Story indique à quel moment l’événement ou la tâche intervient. La relation Model nomme les services qui l’émettent ou le traitent. [Modèle Incidents](https://github.com/goadesign/highbay/blob/main/examples/incidents/diagram/model/model.go) · [Relations dans Model](/fr/docs/3-ecosystem/model/#relationships)

## Utiliser les packages générés {#generated-clients}

`highbay gen` écrit `stream_gen.go` ou `pool_gen.go` sous `services/<service>/clients/<resource>/` pour les relations déclarées par le service. Le `incident_events.Publisher` d’Intake publie l’ouverture de l’incident. Le `incident_events.Handler` de Correlator reçoit son identifiant et sa charge utile.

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

Créez le producteur avec `NewPublisher`. À la réception, `RunSink` reçoit un gestionnaire et un groupe de consommateurs. `RunReader` exécute un lecteur indépendant avec un gestionnaire. [Lecteurs et groupes de consommateurs Pulse](/fr/docs/3-ecosystem/pulse/#lecteurs-et-puits)

Le `diagnostic_jobs.Dispatcher` de Correlator envoie une tâche avec un identifiant. Son `diagnostic_jobs.JobHandler` réalise le travail associé.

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

Les deux interfaces incluent `Stop`. Utilisez `NewDispatcher` pour connecter un répartiteur et `StartWorker` pour lancer le gestionnaire. Les interfaces générées précisent les charges utiles et votre application définit le traitement effectué à la réception d’un événement ou d’une tâche. [Pools de traitement Pulse](/fr/docs/3-ecosystem/pulse/#pools-de-travailleurs)

Chaque package généré contient un fichier `mocks/mock_gen.go` avec des mocks de ses interfaces. Dans un test, renseignez un champ de fonction typé, par exemple `mocks.Publisher.PublishIncidentOpenedFunc`, `mocks.Handler.HandleIncidentOpenedFunc`, `mocks.Dispatcher.DispatchDiffRecentDeployFunc` ou `mocks.JobHandler.StartDiffRecentDeployFunc`. Chaque fonction utilise le type de charge utile du package client qui définit l’interface.

## Vérifier le flux {#verify-the-flow}

Highbay enregistre un scénario par flux complet dans la table générée `eval/design/story_tests.go`. Le flux Incidents `auto_triage_and_rollback` appelle le crochet d’acceptation `AutoTriageAndRollback`. Celui-ci exerce l’application et vérifie le comportement prévu dans la conception. [Table Story générée](https://github.com/goadesign/highbay/blob/main/examples/incidents/eval/design/story_tests.go) · [Crochet d’acceptation d’Incidents](https://github.com/goadesign/highbay/blob/main/examples/incidents/eval/acceptance/hooks.go)

Pour valider la conception et lancer les vérifications dans le navigateur, consultez le [guide de l’espace de travail Highbay](/fr/docs/3-ecosystem/highbay/#checkpoints).
