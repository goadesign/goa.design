---
title: "Highbay"
weight: 5
description: "Sviluppa e verifica API, server MCP e workflow IA separando i ruoli dei tuoi coding agent: conferma le scelte aperte nel browser, genera il 92.1% delle righe Go non vuote e non di test del sistema (nel sistema di riferimento Incidents) ed esegui test indipendenti prima del merge."
llm_optimized: true
---

[Highbay](https://github.com/goadesign/highbay) offre ai coding agent che usi già un flusso strutturato per API, server MCP e workflow IA. Ogni servizio condivide un'unica struttura di progetto (`design/`, `gen/`, `cmd/`, `internal/`, `eval/`), regole di architettura integrate per autenticazione, tracing OpenTelemetry e log con buffer ([Clue](/it/docs/3-ecosystem/clue/)), code Redis Streams e worker pool ([Pulse](/it/docs/3-ecosystem/pulse/)) e workflow durevoli, unite alla generazione deterministica di [Goa](/it/docs/1-goa/) e [Goa-AI](/it/docs/2-goa-ai/). Un **Architect** prepara la proposta, uno **Skeptic** indipendente ne rivede flussi e contratti, tu confermi le scelte di prodotto e autonomia aperte nello spazio del browser (`/views`), i **Builders** implementano gli handler sulle interfacce Go generate, un **Tester** separato scrive i test di scenario nella propria copia Git e Highbay verifica tutti i servizi insieme prima di fare clic su **Approve and merge**.

Per esplorare il sistema di risposta agli incidenti `Incidents` a tre servizi, visita la [pagina Highbay](/it/highbay/).

## Installazione

Highbay funziona su macOS o Linux e utilizza **Go 1.27.3+**, **Git 2.45+** (con `user.name` e `user.email` configurati) e **Docker** (usato da `check_project` per compilare ed eseguire i test unitari dei Builders in container Linux).

Installa `highbay` e registra i tuoi coding agent con Homebrew, `npx` o `go install`:

```bash
# macOS o Linux (Homebrew)
brew install goadesign/tap/highbay
highbay up

# Linux o macOS (Node.js 20+)
npx @goadesign/highbay up

# Oppure con Go 1.27.3+
go install github.com/goadesign/highbay/cmd/highbay@latest
highbay up
```

`highbay up` registra il server MCP `highbay stdio` e la skill `/highbay` (`$highbay` in Codex) nei coding agent rilevati (Claude Code, Codex, Cursor, Antigravity, Gemini CLI, Windsurf, GitHub Copilot CLI e VS Code) e avvia [Chorus](/it/docs/3-ecosystem/chorus/) quando è installato. Esegui `highbay update` in qualsiasi momento per aggiornare sul posto binario, skill, registrazioni MCP e companion Herdr, oppure `highbay setup -global` per registrare MCP e skill senza avviare Chorus. Ricarica il tuo coding agent o avvia una nuova sessione se era già aperto durante il setup.

Quando esiste la cartella di configurazione di [Herdr](https://herdr.dev) (`$HERDR_APP_HOME` o `~/.config/herdr-app`), il setup installa anche il companion flottante Highbay in `mods/highbay/` e assegna **Command+Option+Shift+H** (`⌥⌘⇧H`) su macOS se la scorciatoia è libera.

## Avviare un progetto {#blank-and-example}

Esegui `highbay` nella cartella del progetto per aprire lo spazio `/views` nel browser. In una cartella vuota, **Discover** chiede cosa vuoi costruire (`What do you want to build?`, con fino a cinque file allegati da 5 MiB ciascuno). Fai clic su **Start designing**: Highbay salva la richiesta, avvia il coding agent scelto come **Architect**, mostra l'attività del team e i primi risultati in **What the proposal will cover**, inizializza il workspace iniziale, esegue la revisione indipendente dello **Skeptic** e apre la proposta in **Design** appena è pronta.

Se hai già una sessione attiva nel tuo editor o terminale, invoca direttamente `/highbay` (`$highbay` in Codex):

```text
/highbay Crea una piattaforma incidenti multi-tenant con tool MCP per i log dei pod e i rollback con approvazione di reperibilità.
```

La prima chiamata MCP di Highbay avvia o si collega al server locale del progetto, registra la sessione corrente come **Architect** e chiama `open_views` per aprire `/views`. Seleziona il nome del progetto nella barra superiore in qualsiasi momento per tornare all'elenco delle modifiche o avviare un'altra richiesta mantenendo intatte le bozze non salvate.

Quando la cartella non è ancora inizializzata, l'Architect chiama `init_project(dir: ".")` (ricavando `example.com/<cartella>` se non hai specificato un module path Go; il primo setup richiede un paio di minuti mentre i moduli Go vengono scaricati e compilati):

- **Nuovo workspace (`worked_example: false`, predefinito)**: `init_project` e `highbay init` creano una struttura a due moduli Go (`<module>` e `<module>/eval`) con Goa, Goa-AI, Model e Story fissati in `go.mod` e un controllo di avvio in `eval/`, pronta per i tuoi file in `design/stories/` e `design/`.
- **Esempio eseguibile (`worked_example: true` / `-example`)**: Passa `-example` da CLI o chiedi `worked_example: true` per esplorare prima un agente Goa-AI completo con tool, flusso `Story` e suite di valutazione scriptata:

```bash
highbay init -dir ./demo-shop -module example.com/shop -example
```

- **Repository Go e Goa esistenti**: Esegui `highbay` nella radice di un modulo Go esistente con almeno un commit Git. **Discover** classifica il commit attivo come modulo Go, repository Goa con struttura personalizzata o repository Golden Path (fermandosi con indicazioni chiare in presenza di blocchi come `go.work`, direttive `replace` locali, moduli annidati o modifiche non committate in `go.mod` o nei file di design) ed esegue `GOWORK=off go test ./...` su una copia immutabile di quel commit. Se i test di base falliscono, **Have Highbay fix tests first** li ripara su un branch isolato: Highbay esegue i test riparati, quindi esegue i test e le fixture originali non modificati sul codice riparato prima che tu approvi il merge. I repository Golden Path esistenti iniziano subito la progettazione (usando `<module>/eval` oppure un verificatore salvato con `highbay verification set`). I repository fuori dal Golden Path permettono di scegliere **Adopt with my request** o **Migrate first** (**Start migration**): **Migrate first** mantiene la tua richiesta in coda mentre l'Architect migra il comportamento esistente sul Golden Path, offre **Restart migration** se prima viene applicata una riparazione dei test, ti consente di eseguire **Clean up legacy code** in un worktree isolato verificato con i test del modulo Go e lo Story accettato della migrazione, e infine sblocca **Start designing** sul commit Golden Path stabilizzato. Vedi [Existing Go and Goa repositories](https://github.com/goadesign/highbay/blob/main/docs/HOW_IT_WORKS.md#existing-go-and-goa-repositories) e [What a build adds](https://github.com/goadesign/highbay/blob/main/docs/HOW_IT_WORKS.md#what-a-build-adds). `highbay gen` supporta design Goa HTTP, gRPC, JSON-RPC e MCP (esegui `highbay up -protobuf` una volta per installare il compilatore protobuf e i plugin Go fissati per gRPC).

{{< highbay-views >}}

## Ruoli e layout dello spazio {#workflow}

Quando un singolo coding agent scrive sia l'applicazione sia i test che la controllano, le domande di prodotto lasciate aperte vengono risolte in silenzio e codificate in entrambi i lati. Highbay separa questi compiti in copie di lavoro e credenziali MCP distinte, mentre `/views` guida ogni modifica attraverso **Discover**, **Design**, **Build** e **Validate** accanto a **Needs you**, **Inspect** (**Overview**, **Architecture**, **Contracts**, **Design doc**, più **Before and after** quando si confrontano revisioni) e al pannello integrato **Agents** (**Project channel**, **Terminals**, **Models**):

| Partecipante | Connessione | Responsabilità |
|--------------|-------------|----------------|
| **Tu** | Spazio nel browser (`/views`) | Inviare richieste, rispondere alle domande aperte `Decision` (**Answer**), ispezionare architettura e documenti di design, fare clic su **Agree and build**, seguire l'attività in **Agents** e fare clic su **Approve and merge** in **Validate** |
| **Architect** | MCP `highbay` (copia `.highbay-draft`) | Inizializza cartelle vuote, pubblica i primi risultati, redige flussi `Story` (`design/stories/`), modelli C4, contratti Goa/Goa-AI e `docs/design/`, risponde in **Project channel** e salva o rivede le proposte |
| **Skeptic** | MCP `highbay` (copia `.highbay-skeptic`) | Rivede in modo indipendente flussi e contratti di ogni revisione della proposta, segnalando rilievi o decisioni prima dell'accordo |
| **Tester** | MCP `highbay` (copia `.highbay-tests`) | Scrive test di scenario in `eval/` per i flussi `Story` modificati a partire dal contratto concordato senza modificare il codice del servizio (riutilizzando la suite `eval/` esistente quando nessun flusso cambia) |
| **Builders** | MCP `highbay` (slice `.highbay-build`) | Partono dal commit base della build (`design/`, `gen/` e `clients/`), implementano gli handler in parallelo, aggiornano i mock esterni con `generate_code` se necessario, controllano in container Docker e richiedono la verifica |
| **Server Highbay** | Processo locale per progetto | Applica i permessi per ruolo, compila e accetta le suite `eval/`, compila i binari candidati fissati per digest, esegue la verifica e registra le approvazioni |

## Perché la generazione di codice conta per i coding agent {#codegen}

Scrivere a mano router HTTP, handler JSON-RPC, server MCP, validazione delle richieste e schemi JSON dei tool consuma token su codice ripetitivo e lascia che le convenzioni cambino a ogni turno. Highbay rende la generazione parte della build concordata separando ciascun responsabile:

- **`gen/` e `clients/` generati (`highbay gen`)**: All'avvio di una build, Highbay salva il `design/` concordato e il codice generato da esso come commit base della build (`highbay/base-<n>-g0`): Goa e Goa-AI scrivono `gen/`, mentre Highbay scrive un package client tipizzato per ogni relazione di chiamata C4 sotto `services/<caller>/clients/<pkg>/` (`highbay gen` rigenera gli stessi file nel working tree; i Builders non rigenerano mai il design e `generate_code` in uno slice aggiorna solo i mock dei client esterni sotto `services/<svc>/clients/<client>/mocks/mock_gen.go`). Produce così handler, client tipizzati tra servizi, codec e validazione strutturale per i trasporti HTTP, gRPC, JSON-RPC e MCP dichiarati, insieme agli schemi JSON dei tool Goa-AI, binding ai metodi, campi iniettati lato server, conferme obbligatorie e `AGENTS_QUICKSTART.md` nella radice del modulo (salvo disattivazione). Goa e Highbay generano il 92.1% delle righe Go non vuote e non di test nel sistema di riferimento `Incidents` con zero token di output del modello; il consumo complessivo dipende dal contesto, dalle iterazioni e dalla revisione richiesti.
- **Contesto iniziale focalizzato**: Le modifiche partono da `design/` e dalle interfacce Go generate rilevanti senza caricare ogni file di trasporto e schema nel prompt.
- **Forma generata uniforme tra modelli**: Rigenerare `gen/` da un unico compilatore mantiene coerente il codice di trasporto, validazione e schemi dei tool con Claude, Codex o Gemini.
- **Controlli del compilatore e del server tra i ruoli**: Dare un nuovo tipo di risultato a un metodo e rigenerare fa fallire `go build` sugli handler che restituiscono ancora il vecchio tipo, mentre le chiamate tool non valide prodotte dal modello vengono rifiutate a runtime. Separatamente, Highbay scrive i flussi `Story` richiesti in `eval/design/story_tests.go` quando prepara o controlla l'incarico del Tester, genera il runner Go in `eval/gen/`, compila il programma di test per verificarne l'elenco degli scenari e rifiuta in `verify_change` qualsiasi commit il cui `design/` diverga dalla revisione concordata.

Per approfondire il flusso design-first con agenti, consulta [Sviluppare con un coding agent](/it/docs/ai-development/).

Segui un flusso Story fino al codice generato per eventi, job e test nella [guida al DSL di progettazione di Highbay](/it/docs/3-ecosystem/highbay-design-dsl/).

## Cinque checkpoint (`CP1` a `CP5`) {#checkpoints}

Ogni istantanea di architettura, commit di test accettato, copia live, esecuzione di verifica e approvazione è vincolata a un digest esatto `request_revision` della Change Card:

1. **`CP1`: Concordare una proposta**: L'Architect valuta i flussi `Story` (`github.com/goadesign/highbay/story/dsl`) e i contratti Goa in `.highbay-draft` mentre lo Skeptic li rivede in `.highbay-skeptic`. Rispondi alle domande aperte `Decision` (**Answer**), percorri i flussi causali (**Walk the design**), commenta su `docs/design/` o invia note in **Project channel** quando servono modifiche e confermi con **Agree and build** in **Design**.
2. **`CP2`: Ispezionare architettura e contratti**: Apri **Inspect** per esaminare i diagrammi C4 di contesto e container (**Architecture**), le operazioni per servizio e i guardrail dei tool Goa-AI (**Contracts**) e le motivazioni progettuali (**Design doc**, con **Design updates** per le modifiche richieste) generati dal tuo design Goa e [Model](/it/docs/3-ecosystem/model/).
3. **`CP3`: Provare i prompt dal vivo (opzionale)**: Quando il servizio include un agente Goa-AI e configuri una chiave provider o un gateway, tu o un Builder potete avviare una copia live del candidato (**Try it first**) e testare override dei prompt prima del merge.
4. **`CP4`: Verificare il candidato**: Highbay compila e controlla il modulo `eval/` del Tester sul branch `highbay/tests-<n>` prima di accettare quel commit di test (oppure riutilizza la suite `eval/` accettata quando nessun flusso `Story` è cambiato), poi compila il commit candidato assemblato ed esegue la verifica in **Validate** (nessuna chiave API modello è richiesta a meno che la suite `eval/` non chiami un provider live). Se uno scenario fallisce, **Validate** mostra il controllo fallito insieme a **What happens next** mentre i Builders correggono il servizio; apri **Agents → Project channel** in qualsiasi momento per coordinarti con il team. Quando un operatore configura un valutatore separato con test holdout, Highbay mostra l'esito di ogni holdout con un nome anonimo e omette nome dello scenario, controlli e diagnostica dai report visibili ai Builders (`Report.ForBuilders()`; il Tester non può inviare holdout).
5. **`CP5`: Approvare e fare merge**: Esamina il report degli scenari superati in **Validate** (**See verification evidence**, **Try it first**), registra la tua approvazione (con verifica opzionale del digest del binario di rilascio quando la promozione è configurata) e fai clic su **Approve and merge** per unire i commit verificati di codice e test nel tuo branch attivo.

## Terminali live, Herdr Core e Chorus {#herdr}

In **Agents → Models** (e prima di avviare una richiesta o una build) scegli coding agent, modello e livello di ragionamento per ciascun ruolo (salvati subito per progetto). Quando sono installate più famiglie di coding agent (ad esempio Claude Code e Codex), Highbay preferisce famiglie diverse tra design, revisione, sviluppo e test; anche una singola CLI installata può coprire tutti i ruoli.

`highbay up` installa con il tuo consenso binari compatibili di [Herdr Core](https://herdr.dev) (`hc`) e [Chorus](/it/docs/3-ecosystem/chorus/) e avvia entrambi i servizi locali. Highbay adotta il pannello attivo del tuo agente quando compatibile, esegue Architect, Skeptic, Builders e Tester in terminali PTY gestiti da Herdr Core, recapita i messaggi tra `/views` e i tuoi agenti tramite Chorus in **Agents → Project channel** (le note semplici vanno a `@Architect`, le menzioni esplicite come `@Skeptic`, `@Tester`, `@Builder(commander)` o `@all` instradano direttamente e le risposte raggiungono il mittente attivo) e permette di osservare o interagire con il terminale di ogni ruolo in **Agents → Terminals** (premendo **⌥⌘⇧H** su macOS per aprire il companion flottante quando `herdr-app` è installato).

## Architettura e confini dei processi {#architecture}

Highbay blocca i nuovi import di package di un altro servizio nel codice di implementazione e nei test. Nell’esempio Incidents, il modello di architettura dichiara una chiamata gRPC da `commander` a `correlator`. Highbay genera un client Go tipizzato che `commander` usa per effettuare la chiamata. Rifiuta inoltre le modifiche dei Builders al design concordato, ai contratti generati o agli scenari del Tester. [Consulta le regole applicate da Highbay](https://github.com/goadesign/highbay/blob/main/docs/POLICIES.md)

{{< figure src="/images/diagrams/HighbayArchitecture.svg" alt="Architettura Highbay con Architect, Skeptic, Browser Workspace, Highbay Server, Tester, Builders e Verifier" class="img-fluid" >}}

1. **DSL portabile `Story` (`github.com/goadesign/highbay/story/dsl`)**: Dichiara attori, aree di dominio, flussi causali (`Trigger`, `Happens`, `Reaction`, `AsOutcome`), decisioni aperte `Decision` ed esempi concreti `Example` in `design/stories/` accanto a `design/`. Ogni flusso modificato richiede un test di scenario corrispondente in `eval/` perché una build sia valida (Highbay verifica che ogni scenario richiesto sia dichiarato e lo esegue; non giudica se le asserzioni interne al test siano sufficienti).
2. **Generazione Goa, Goa-AI e Highbay (`highbay gen`)**: All'avvio di una build, Highbay salva il `design/` concordato insieme ai package `gen/` generati da Goa e Goa-AI e ai package `services/<caller>/clients/` derivati dalle relazioni di chiamata C4 da Highbay come commit base della build (`highbay gen` rigenera gli stessi file sul posto) così nessun agente modifica a mano il codice generato; i Builders usano `generate_code` solo per aggiornare i mock dei client esterni.
3. **Accettazione del modulo di test (`internal/testwriter`)**: Prima che i test contino, Highbay rigenera la tabella dei test Story, verifica che nulla fuori da `eval/` sia cambiato, compila il binario di test e registra il commit accettato su `highbay/tests-<n>`.
4. **Verifica candidata ed esecuzione locale (`verify/candidate`)**: Le credenziali per ruolo limitano ciò che ciascun ruolo può invocare in Highbay, così solo tu puoi concordare una proposta, registrare l'approvazione o fare merge. Agenti, valutazione del design, binari candidati e suite `eval/` vengono eseguiti come normali gruppi di processi locali sotto il tuo utente con il tuo accesso a file e rete, mentre `check_project` esegue compilazione e test unitari in container Docker locali.

## Vedi anche

- [Repository GitHub di Highbay](https://github.com/goadesign/highbay): Codice sorgente, `HOW_IT_WORKS.md`, `REFERENCE.md` e `story/dsl`
- [Pagina Highbay](/it/highbay/): Percorso interattivo nello spazio browser e panoramica delle funzionalità
- [Documentazione Chorus](/it/docs/3-ecosystem/chorus/): Coordinamento multi-agente `#channel` e `@agent` usato in **Project channel**
- [Sviluppare con un coding agent](/it/docs/ai-development/): Flusso guidato dal contratto con Goa e Goa-AI
