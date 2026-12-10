---
title: DSL de diseño de Highbay
weight: 6
description: Sigue un flujo de dominio desde una Story de Highbay hasta los eventos tipados de Pulse, las tareas de los workers y un escenario de aceptación.
llm_optimized: true
---

Sigue una alerta en el [sistema de referencia Incidents](https://github.com/goadesign/highbay/tree/main/examples/incidents). El servicio Intake recibe la alerta y publica `incident.opened`. El servicio Correlator recibe un evento tipado y envía una tarea para examinar un despliegue reciente.

Con Highbay instalado, ejecuta `highbay gen` desde `examples/incidents` en el repositorio de Highbay para regenerar los paquetes cliente. Abre `services/intake/clients/incident_events/stream_gen.go` para ver el publicador generado.

## Describir el flujo {#story}

Un flujo de Event Storming describe qué inicia una interacción, qué sucede después y cuáles son los resultados relevantes. Importa `github.com/goadesign/highbay/story/dsl` para declarar una `Story(name, func())` en Go. Usa `Actor(key, title, ...func())`, `Area(key, title, ...func())` y `Flow(key, title, func())` para dar nombres estables a los participantes, las áreas de responsabilidad y los flujos.

En Incidents, un webhook inicia el flujo. `After` vincula la apertura del incidente con esa solicitud. `Publishes` indica el flujo de eventos y el tema por los que se publica el evento.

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

Usa `Trigger(key, actorKey, summary, ...func())` para la acción inicial, `Happens(key, summary, ...func())` para un evento de dominio y `Reaction(key, summary, ...func())` para una respuesta a un paso anterior. `After(stepKeys ...string)` identifica los pasos anteriores. `When(stepKey)` identifica el paso que desencadena una reacción. `Branch(label, func())` agrupa una ruta alternativa y `AsOutcome()` marca el paso que concluye una ruta.

El flujo completo marca como resultado la reversión del despliegue o su rechazo. Una `Decision(key, prompt, ...func())` con sus `Option(label, ...func())` registra cuándo se requiere confirmación. Un `Example(key, title, func())` indica los datos de entrada y el comportamiento esperado mediante `Input`, `StepValue` y `Expect`. `Kind` clasifica el ejemplo como `deterministic` o `model_judged`. [Código de la Story de Incidents](https://github.com/goadesign/highbay/blob/main/examples/incidents/design/stories/incidents.go)

## Declarar eventos y tareas {#pulse-contracts}

Importa `github.com/goadesign/highbay/story/pulse` para declarar el flujo de eventos y el pool a los que se refiere el flujo de dominio. Asigna un tipo de usuario de Goa a cada evento y tarea para que el código generado reciba datos de un tipo concreto.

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

`Stream(key, func())` agrupa declaraciones `Event(topic, payload, ...func())`. `MaxLen(n int)` fija un número positivo de eventos que se conservan. Un flujo de eventos declarado en este DSL conserva todos los eventos si omites la política de retención. También puedes declarar esa política con `Unbounded()`. [Flujos de eventos y retención en Pulse](/es/docs/3-ecosystem/pulse/#streaming)

`Pool(key, func())` agrupa declaraciones `Job(key, payload, ...func())`. `MaxQueuedJobs(n int)` fija un límite positivo para la cola. `RecoveryGrace(duration string)` acepta una duración positiva de Go y controla la recuperación cuando desaparece un nodo de procesamiento. [Declaraciones de Pulse en Incidents](https://github.com/goadesign/highbay/blob/main/examples/incidents/design/events.go)

## Conectar los servicios {#relationships}

Añade las relaciones correspondientes al diseño de Model en `diagram/`. En Incidents, la relación de Intake declara `Publishes("incident_events", "incident.opened")` y la de Correlator declara `Subscribes("incident_events", "incident.opened")`. Correlator también declara `Dispatches("diagnostic_jobs", "diff_recent_deploy")` y `Processes("diagnostic_jobs", "diff_recent_deploy")`.

Highbay selecciona los métodos de eventos y tareas de cada servicio a partir de esas relaciones. El paso de la Story indica cuándo interviene el evento o la tarea. La relación de Model identifica los servicios que lo envían o procesan. [Código del modelo de Incidents](https://github.com/goadesign/highbay/blob/main/examples/incidents/diagram/model/model.go) · [Relaciones en Model](/es/docs/3-ecosystem/model/#relaciones)

## Usar los paquetes generados {#generated-clients}

`highbay gen` escribe `stream_gen.go` o `pool_gen.go` en `services/<service>/clients/<resource>/` para las relaciones declaradas por el servicio. El `incident_events.Publisher` de Intake publica la apertura del incidente. El `incident_events.Handler` de Correlator recibe el identificador y los datos.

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

Crea el publicador con `NewPublisher`. En el servicio receptor, `RunSink` acepta un manejador y un grupo de consumidores. `RunReader` ejecuta un lector independiente con un manejador. [Lectores y grupos de consumidores de Pulse](/es/docs/3-ecosystem/pulse/#readers-vs-sinks)

El `diagnostic_jobs.Dispatcher` de Correlator envía una tarea con un identificador. Su `diagnostic_jobs.JobHandler` implementa el trabajo de la tarea.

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

Ambas interfaces incluyen `Stop`. Usa `NewDispatcher` para conectar un despachador y `StartWorker` para ejecutar el manejador. Las interfaces generadas precisan los tipos de los datos y tu aplicación implementa lo que ocurre cuando llega un evento o una tarea. [Pools de workers en Pulse](/es/docs/3-ecosystem/pulse/#pools-de-trabajadores)

Cada paquete generado contiene un archivo `mocks/mock_gen.go` con mocks de sus interfaces. Para una prueba, configura un campo de función tipado como `mocks.Publisher.PublishIncidentOpenedFunc`, `mocks.Handler.HandleIncidentOpenedFunc`, `mocks.Dispatcher.DispatchDiffRecentDeployFunc` o `mocks.JobHandler.StartDiffRecentDeployFunc`. Cada función usa el tipo de datos del paquete cliente que define la interfaz.

## Verificar el flujo {#verify-the-flow}

Highbay registra un escenario por cada flujo completo en la tabla generada `eval/design/story_tests.go`. El flujo `auto_triage_and_rollback` de Incidents llama al hook de aceptación `AutoTriageAndRollback`. El hook ejecuta la aplicación y comprueba el comportamiento previsto en el diseño. [Tabla Story generada](https://github.com/goadesign/highbay/blob/main/examples/incidents/eval/design/story_tests.go) · [Hook de aceptación de Incidents](https://github.com/goadesign/highbay/blob/main/examples/incidents/eval/acceptance/hooks.go)

Para aprobar el diseño y verificarlo en el navegador, consulta la [guía del espacio de trabajo de Highbay](/es/docs/3-ecosystem/highbay/#checkpoints).
