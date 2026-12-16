---
title: "Highbay"
weight: 5
description: "Construye y verifica APIs, servidores MCP y flujos de IA separando los roles de tus agentes de código: confirma decisiones abiertas en el navegador, genera el 92.1 % de las líneas Go no vacías fuera de pruebas del sistema (en el sistema de referencia Incidents) y ejecuta pruebas independientes antes de fusionar."
llm_optimized: true
---

[Highbay](https://github.com/goadesign/highbay) aporta a los agentes de programación que ya usas un flujo estructurado para APIs, servidores MCP y flujos de IA. Cada servicio comparte una misma estructura de proyecto (`design/`, `gen/`, `cmd/`, `internal/`, `eval/`), reglas integradas de arquitectura para autenticación, trazas OpenTelemetry y registros con búfer ([Clue](/es/docs/3-ecosystem/clue/)), colas y grupos de workers sobre Redis Streams ([Pulse](/es/docs/3-ecosystem/pulse/)) y flujos duraderos, junto con generación determinista mediante [Goa](/es/docs/1-goa/) y [Goa-AI](/es/docs/2-goa-ai/). Un **Architect** redacta la propuesta, un **Skeptic** independiente revisa flujos y contratos, tú confirmas las decisiones abiertas de producto y autonomía en el espacio del navegador (`/views`), los **Builders** implementan los manejadores sobre las interfaces Go generadas, un **Tester** separado escribe las pruebas de escenario en su propia copia Git y Highbay verifica todos los servicios juntos antes de pulsar **Approve and merge**.

Para recorrer de principio a fin el sistema de respuesta a incidentes `Incidents` de tres servicios, visita la [página de Highbay](/es/highbay/).

## Instalación

Highbay funciona en macOS o Linux y utiliza **Go 1.27.3+**, **Git 2.45+** (con `user.name` y `user.email` configurados) y **Docker** (usado por `check_project` para compilar y ejecutar pruebas unitarias de cada Builder en contenedores Linux).

Instala `highbay` y registra tus agentes de programación con Homebrew, `npx` o `go install`:

```bash
# macOS o Linux (Homebrew)
brew install goadesign/tap/highbay
highbay up

# Linux o macOS (Node.js 20+)
npx @goadesign/highbay up

# O con Go 1.27.3+
go install github.com/goadesign/highbay/cmd/highbay@latest
highbay up
```

`highbay up` registra el servidor MCP `highbay stdio` y la skill `/highbay` (`$highbay` en Codex) en los agentes detectados (Claude Code, Codex, Cursor, Antigravity, Gemini CLI, Windsurf, GitHub Copilot CLI y VS Code) e inicia [Chorus](/es/docs/3-ecosystem/chorus/) si está instalado. Ejecuta `highbay update` en cualquier momento para actualizar en el sitio el binario, las skills, los registros MCP y el complemento de Herdr, o `highbay setup -global` para registrar MCP y skills sin iniciar Chorus. Recarga tu agente o abre una nueva sesión si ya estaba abierto durante la instalación.

Si existe la carpeta de configuración de [Herdr](https://herdr.dev) (`$HERDR_APP_HOME` o `~/.config/herdr-app`), la instalación también añade el módulo flotante de Highbay en `mods/highbay/` y asigna **Command+Option+Shift+H** (`⌥⌘⇧H`) en macOS cuando el atajo está libre.

## Iniciar un proyecto {#blank-and-example}

Ejecuta `highbay` en la carpeta de tu proyecto para abrir el espacio `/views` en el navegador. En una carpeta vacía, **Discover** pregunta qué quieres construir (`What do you want to build?`, con hasta cinco archivos adjuntos de 5 MiB cada uno). Al pulsar **Start designing**, Highbay guarda tu solicitud, inicia el agente elegido como **Architect**, muestra la actividad del equipo y los primeros resultados en **What the proposal will cover**, inicializa el espacio de trabajo, ejecuta la revisión independiente del **Skeptic** y abre la propuesta en **Design** en cuanto está lista.

Si ya tienes una sesión de agente abierta en tu editor o terminal, invoca `/highbay` (`$highbay` en Codex) directamente:

```text
/highbay Crea una plataforma multitenant de incidentes con herramientas MCP para logs de pods y rollbacks con aprobación de guardia.
```

La primera llamada MCP inicia o se conecta al servidor local de Highbay del proyecto, registra tu sesión actual como **Architect** y llama a `open_views` para abrir `/views`. Pulsa el nombre del proyecto en la barra superior en cualquier momento para volver a la lista de cambios o iniciar otro encargo conservando los borradores sin guardar.

Cuando la carpeta aún no está inicializada, el Architect llama a `init_project(dir: ".")` (derivando `example.com/<carpeta>` si no indicaste una ruta de módulo Go; la primera vez tarda un par de minutos mientras se descargan y compilan los módulos):

- **Nuevo espacio de trabajo (`worked_example: false`, predeterminado)**: `init_project` y `highbay init` crean una estructura de dos módulos Go (`<module>` y `<module>/eval`) con Goa, Goa-AI, Model y Story fijados en `go.mod` y una comprobación inicial en `eval/`, lista para tus propios archivos en `design/stories/` y `design/`.
- **Ejemplo ejecutable (`worked_example: true` / `-example`)**: Pasa `-example` en la CLI o pide `worked_example: true` para explorar primero un agente Goa-AI completo con herramienta, flujo `Story` y suite de evaluación guionizada:

```bash
highbay init -dir ./demo-shop -module example.com/shop -example
```

- **Repositorios Go y Goa existentes**: Ejecuta `highbay` en la raíz de un módulo Go existente con al menos un commit Git. **Discover** clasifica el commit activo como módulo Go, repositorio Goa con estructura propia o repositorio Golden Path (deteniéndose con indicaciones claras ante bloqueos como `go.work`, directivas `replace` locales, módulos anidados o cambios sin confirmar en `go.mod` o archivos de diseño) y ejecuta `GOWORK=off go test ./...` sobre una copia inmutable de ese commit. Si las pruebas base fallan, **Have Highbay fix tests first** las repara en una rama aislada: Highbay ejecuta las pruebas reparadas y después ejecuta las pruebas y fixtures originales sin modificar sobre el código reparado antes de que apruebes el merge. Los repositorios Golden Path existentes empiezan a diseñar directamente (con `<module>/eval` o un verificador guardado con `highbay verification set`). Los repositorios fuera del Golden Path permiten elegir **Adopt with my request** o **Migrate first** (**Start migration**): **Migrate first** mantiene tu solicitud en cola mientras el Architect migra el comportamiento existente al Golden Path, ofrece **Restart migration** si antes se fusiona una reparación de pruebas, te permite ejecutar **Clean up legacy code** en un worktree aislado verificado con las pruebas del módulo Go y el Story aceptado de la migración, y luego habilita **Start designing** sobre el commit Golden Path estabilizado. Consulta [Existing Go and Goa repositories](https://github.com/goadesign/highbay/blob/main/docs/HOW_IT_WORKS.md#existing-go-and-goa-repositories) y [What a build adds](https://github.com/goadesign/highbay/blob/main/docs/HOW_IT_WORKS.md#what-a-build-adds). `highbay gen` admite diseños HTTP, gRPC, JSON-RPC y MCP (ejecuta `highbay up -protobuf` una vez para instalar el compilador protobuf y los plugins Go fijados para gRPC).

{{< highbay-views >}}

## Roles y organización del espacio {#workflow}

Cuando un único agente escribe tanto la aplicación como las pruebas que la evalúan, las dudas de producto se responden en silencio y quedan codificadas en ambos lados. Highbay separa esas funciones en copias de trabajo y credenciales MCP independientes, mientras `/views` guía cada cambio por **Discover**, **Design**, **Build** y **Validate** junto con **Needs you**, **Inspect** (**Overview**, **Architecture**, **Contracts**, **Design doc**, y **Before and after** al comparar revisiones) y el panel acoplado **Agents** (**Project channel**, **Terminals**, **Models**):

| Participante | Conexión | Responsabilidad |
|--------------|----------|-----------------|
| **Tú** | Espacio en el navegador (`/views`) | Enviar solicitudes, responder preguntas abiertas `Decision` (**Answer**), inspeccionar arquitectura y documentos de diseño, pulsar **Agree and build**, seguir la actividad en **Agents** y pulsar **Approve and merge** en **Validate** |
| **Architect** | MCP `highbay` (copia `.highbay-draft`) | Inicializa carpetas vacías, publica resultados iniciales, redacta flujos `Story` (`design/stories/`), modelos C4, contratos Goa/Goa-AI y `docs/design/`, responde en **Project channel** y guarda o revisa propuestas |
| **Skeptic** | MCP `highbay` (copia `.highbay-skeptic`) | Revisa de forma independiente los flujos y contratos de cada revisión de la propuesta, señalando hallazgos o decisiones antes del acuerdo |
| **Tester** | MCP `highbay` (copia `.highbay-tests`) | Escribe pruebas de escenario en `eval/` para los flujos `Story` modificados a partir del contrato acordado sin editar el código del servicio (reutilizando la suite `eval/` existente cuando ningún flujo cambia) |
| **Builders** | MCP `highbay` (slices `.highbay-build`) | Parten del commit base del build (`design/`, `gen/` y `clients/`), implementan los manejadores en paralelo, actualizan los mocks de clientes externos con `generate_code` cuando hace falta, comprueban en contenedores Docker y solicitan verificación |
| **Servidor Highbay** | Proceso local por proyecto | Aplica permisos por rol, compila y acepta suites `eval/`, construye binarios candidatos fijados por digest, ejecuta la verificación y registra aprobaciones |

## Por qué la generación de código importa con agentes de programación {#codegen}

Escribir a mano enrutadores HTTP, manejadores JSON-RPC, servidores MCP, validaciones de entrada y esquemas JSON de herramientas gasta tokens del modelo en código repetitivo y deja que las convenciones varíen en cada turno. Highbay integra la generación en el build acordado separando cada responsable:

- **`gen/` y `clients/` generados (`highbay gen`)**: Cuando comienza un build, Highbay confirma el `design/` acordado y el código generado a partir de él como commit base del build (`highbay/base-<n>-g0`): Goa y Goa-AI escriben `gen/`, y Highbay escribe un paquete cliente tipado por cada relación de llamada C4 bajo `services/<caller>/clients/<pkg>/` (`highbay gen` regenera esos mismos archivos en tu árbol de trabajo; los Builders nunca regeneran el diseño y `generate_code` en un slice solo actualiza los mocks de clientes externos bajo `services/<svc>/clients/<client>/mocks/mock_gen.go`). Así produce manejadores, clientes tipados entre servicios, códecs y validación estructural para los transportes HTTP, gRPC, JSON-RPC y MCP declarados, además de esquemas JSON de herramientas Goa-AI, enlaces a métodos, campos inyectados en servidor, compuertas de confirmación y `AGENTS_QUICKSTART.md` en la raíz del módulo (salvo que se desactive). Goa y Highbay generan el 92.1 % de las líneas Go no vacías fuera de pruebas en el sistema de referencia `Incidents` con cero tokens de salida del modelo; el consumo total depende del contexto, las iteraciones y la revisión que requiera el cambio.
- **Contexto inicial enfocado**: Las ediciones comienzan por `design/` y las interfaces Go generadas relevantes sin cargar todos los archivos de transporte y esquemas en el prompt.
- **Forma generada uniforme entre modelos**: Regenerar `gen/` con un único compilador mantiene coherentes el transporte, la validación y los esquemas de herramientas con Claude, Codex o Gemini.
- **Comprobaciones del compilador y del servidor entre roles**: Cambiar el tipo de resultado de un método y regenerar hace fallar `go build` en los manejadores con el tipo antiguo, mientras que llamadas inválidas del modelo a herramientas se rechazan en ejecución. Por separado, Highbay escribe los flujos `Story` obligatorios en `eval/design/story_tests.go` al preparar o comprobar la tarea del Tester, genera el ejecutor Go en `eval/gen/`, compila el programa de pruebas para verificar su listado de escenarios y rechaza en `verify_change` cualquier commit cuyo `design/` difiera de la revisión acordada.

Para estructurar contratos Goa y Goa-AI pensados para agentes, consulta [Desarrollar con un agente de programación](/es/docs/ai-development/).

Sigue un flujo de Story hasta el código generado para eventos, tareas y pruebas en la [guía del DSL de diseño de Highbay](/es/docs/3-ecosystem/highbay-design-dsl/).

## Cinco puntos de control (`CP1` a `CP5`) {#checkpoints}

Cada instantánea de arquitectura, commit de pruebas aceptado, copia en vivo, ejecución de verificación y aprobación queda vinculado a un digest exacto `request_revision` de la Change Card:

1. **`CP1`: Acordar una propuesta**: El Architect evalúa los flujos `Story` (`github.com/goadesign/highbay/story/dsl`) y contratos Goa en `.highbay-draft` mientras el Skeptic los revisa en `.highbay-skeptic`. Respondes las preguntas abiertas `Decision` (**Answer**), recorres los flujos causales (**Walk the design**), comentas en `docs/design/` o pides ajustes en **Project channel** si hace falta y confirmas con **Agree and build** en **Design**.
2. **`CP2`: Inspeccionar arquitectura y contratos**: Abre **Inspect** para revisar los diagramas C4 de contexto y contenedores (**Architecture**), las operaciones por servicio y políticas de herramientas Goa-AI (**Contracts**) y las decisiones documentadas (**Design doc**, con **Design updates** para las ediciones solicitadas) generadas desde tu diseño Goa y [Model](/es/docs/3-ecosystem/model/).
3. **`CP3`: Ajustar prompts en vivo (opcional)**: Cuando el servicio incluye un agente Goa-AI y configuras una clave de proveedor o un gateway, tú o un Builder podéis iniciar una copia en vivo del candidato (**Try it first**) y probar ajustes de prompts antes de fusionar.
4. **`CP4`: Verificar el candidato**: Highbay compila y comprueba el módulo `eval/` del Tester en la rama `highbay/tests-<n>` antes de aceptar ese commit de pruebas (o reutiliza la suite `eval/` aceptada cuando ningún flujo `Story` cambió), y después construye el commit candidato ensamblado y ejecuta la verificación en **Validate** (no requiere clave de API salvo que `eval/` llame a un proveedor en vivo). Si falla un escenario, **Validate** muestra el fallo junto a **What happens next** mientras los Builders reparan el servicio; abre **Agents → Project channel** en cualquier momento para coordinarte con el equipo. Cuando un operador configura un evaluador separado con pruebas holdout, Highbay muestra el resultado de cada holdout bajo un nombre anónimo y omite su nombre, comprobaciones y diagnósticos en los informes visibles para los Builders (`Report.ForBuilders()`; el Tester no puede enviar holdouts).
5. **`CP5`: Aprobar y fusionar**: Revisa el informe de escenarios superados en **Validate** (**See verification evidence**, **Try it first**), registra tu aprobación (con comprobación opcional del digest del binario de lanzamiento si configuraste ajustes de promoción) y pulsa **Approve and merge** para fusionar los commits verificados de código y pruebas en tu rama activa.

## Terminales en vivo, Herdr Core y Chorus {#herdr}

En **Agents → Models** (y antes de iniciar una solicitud o un build) eliges el agente, modelo y nivel de razonamiento de cada rol (guardados al instante por proyecto). Cuando hay varias familias de agentes instaladas (por ejemplo Claude Code y Codex), Highbay prefiere familias distintas entre diseño, revisión, construcción y pruebas; un único CLI instalado también puede cubrir todos los roles.

`highbay up` instala con tu consentimiento binarios compatibles de [Herdr Core](https://herdr.dev) (`hc`) y [Chorus](/es/docs/3-ecosystem/chorus/) e inicia ambos servicios locales. Highbay adopta el panel activo de tu agente cuando es compatible, lanza Architect, Skeptic, Builders y Tester en terminales PTY gestionados por Herdr Core, entrega mensajes entre `/views` y tus agentes mediante Chorus en **Agents → Project channel** (las notas sin mención van a `@Architect`, las menciones explícitas como `@Skeptic`, `@Tester`, `@Builder(commander)` o `@all` se enrutan directamente y las respuestas llegan al remitente activo) y te permite observar o responder en el terminal de cualquier rol desde **Agents → Terminals** (pulsando **⌥⌘⇧H** en macOS para abrir el complemento flotante cuando `herdr-app` está instalado).

## Arquitectura y límites de procesos {#architecture}

Highbay bloquea las nuevas importaciones de paquetes de otro servicio en el código de implementación y en las pruebas. En el ejemplo Incidents, el modelo de arquitectura declara una llamada gRPC de `commander` a `correlator`. Highbay genera un cliente Go tipado para que `commander` haga esa llamada. También rechaza los cambios de los Builders en el diseño acordado, los contratos generados o los escenarios del Tester. [Consulta las reglas que aplica Highbay](https://github.com/goadesign/highbay/blob/main/docs/POLICIES.md)

{{< figure src="/images/diagrams/HighbayArchitecture.svg" alt="Arquitectura de Highbay mostrando Architect, Skeptic, Browser Workspace, Highbay Server, Tester, Builders y Verifier" class="img-fluid" >}}

1. **DSL portable `Story` (`github.com/goadesign/highbay/story/dsl`)**: Declara actores, áreas de dominio, flujos causales (`Trigger`, `Happens`, `Reaction`, `AsOutcome`), decisiones abiertas `Decision` y ejemplos concretos `Example` en `design/stories/` junto a `design/`. Cada flujo modificado exige una prueba de escenario correspondiente en `eval/` para que un build cuente (Highbay comprueba que cada escenario requerido esté declarado y lo ejecuta; no juzga si las aserciones internas de la prueba son suficientes).
2. **Generación de Goa, Goa-AI y Highbay (`highbay gen`)**: Al comenzar un build, Highbay confirma el `design/` acordado junto con los paquetes `gen/` generados por Goa y Goa-AI y los paquetes `services/<caller>/clients/` derivados de las llamadas C4 por Highbay como commit base del build (`highbay gen` regenera esos mismos archivos en el árbol de trabajo) para que ningún agente edite código generado a mano; los Builders usan `generate_code` únicamente para actualizar mocks de clientes externos.
3. **Aceptación del módulo de pruebas (`internal/testwriter`)**: Antes de que las pruebas cuenten, Highbay regenera la tabla de pruebas de Story, verifica que nada fuera de `eval/` haya cambiado, compila el binario de pruebas y registra el commit aceptado en `highbay/tests-<n>`.
4. **Verificación candidata y ejecución local (`verify/candidate`)**: Las credenciales por rol limitan qué puede invocar cada agente en Highbay, de modo que solo tú puedes acordar una propuesta, registrar la aprobación o fusionar. Los agentes, la evaluación del diseño, los binarios candidatos y las suites `eval/` se ejecutan como grupos de procesos locales ordinarios bajo tu cuenta de usuario con tu acceso a archivos y red, mientras que `check_project` ejecuta compilación y pruebas unitarias en contenedores Docker locales.

## Véase también

- [Repositorio de Highbay en GitHub](https://github.com/goadesign/highbay): Código fuente, `HOW_IT_WORKS.md`, `REFERENCE.md` y `story/dsl`
- [Página de Highbay](/es/highbay/): Recorrido interactivo por el espacio y resumen de capacidades
- [Documentación de Chorus](/es/docs/3-ecosystem/chorus/): Coordinación multiagente en `#channel` y `@agent` usada en **Project channel**
- [Desarrollar con un agente de programación](/es/docs/ai-development/): Flujo guiado por contratos con Goa y Goa-AI
