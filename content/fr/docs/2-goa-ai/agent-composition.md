---
nav_group: guides
title: Composition de l'agent
weight: 30
description: "Learn how to compose agents using agent-as-tool patterns, run trees, and streaming topology."
llm_optimized: true
aliases:
---

Ce guide montre comment composer des agents en traitant un agent comme un outil d'un autre, et explique comment Goa-AI modélise les exécutions d'agents comme un arbre avec des projections en continu pour différents publics.

## Ce que vous allez construire

- Un agent de planification qui exporte des outils de planification
- Un agent orchestrateur qui utilise les outils de l'agent de planification
- Composition inter-processus avec exécution en ligne

---

## Conception d'agents composés

Créer `design/design.go` :

```go
package design

import (
    . "goa.design/goa/v3/dsl"
    . "goa.design/goa-ai/dsl"
)

var _ = API("orchestrator", func() {})

var PlanRequest = Type("PlanRequest", func() {
    Attribute("goal", String, "Goal to plan for")
    Required("goal")
})

var PlanResult = Type("PlanResult", func() {
    Attribute("plan", String, "Generated plan")
    Required("plan")
})

var _ = Service("orchestrator", func() {
    // Planning agent that exports tools
    Agent("planner", "Planning agent", func() {
        Export("planning.tools", func() {
            Tool("create_plan", "Create a plan", func() {
                Args(PlanRequest)
                Return(PlanResult)
            })
        })
        RunPolicy(func() {
            DefaultCaps(MaxToolCalls(5))
            TimeBudget("1m")
        })
    })
    
    // Orchestrator agent that uses planning tools
    Agent("orchestrator", "Orchestration agent", func() {
        Use(AgentToolset("orchestrator", "planner", "planning.tools"))
        RunPolicy(func() {
            DefaultCaps(MaxToolCalls(10))
            TimeBudget("5m")
        })
    })
})
```

Générer le code :

```bash
goa gen example.com/tutorial/design
```

---

## Mise en œuvre des planificateurs

Le code généré fournit des aides pour les deux agents. Câblez-les ensemble :

```go
package main

import (
    "context"
    
    planner "example.com/tutorial/gen/orchestrator/agents/planner"
    orchestrator "example.com/tutorial/gen/orchestrator/agents/orchestrator"
    "goa.design/goa-ai/runtime/agent/runtime"
    storageinmem "goa.design/goa-ai/runtime/agent/storage/inmem"
)

func main() {
    rt := runtime.New(storageinmem.New())
    ctx := context.Background()
    
    // Register planning agent
    if err := planner.RegisterPlannerAgent(ctx, rt, planner.PlannerAgentConfig{
        Planner: &PlanningPlanner{},
    }); err != nil {
        panic(err)
    }
    
    // Register orchestrator agent (automatically uses planning tools)
    if err := orchestrator.RegisterOrchestratorAgent(ctx, rt, orchestrator.OrchestratorAgentConfig{
        Planner: &OrchestratorPlanner{},
    }); err != nil {
        panic(err)
    }
    
    // Use orchestrator agent
    client := orchestrator.NewClient(rt)
    // ... run agent ...
}
```

**Key Concepts:**

- **Export** : Déclare les ensembles d'outils que d'autres agents peuvent utiliser
- **AgentToolset** : Fait référence à un jeu d'outils exporté d'un autre agent
- **Inline Execution** : Du point de vue de l'appelant, un agent-as-tool se comporte comme un appel d'outil normal ; le runtime exécute l'agent fournisseur en tant que run enfant et agrège ses résultats en un seul `ToolResult` (avec un `RunLink` renvoyant au run enfant)
- **Cross-Process** : Les agents peuvent être exécutés sur différents travailleurs tout en conservant un arbre d'exécution cohérent ; les événements `ChildRunLinked` et les gestionnaires d'exécution relient les appels d'outils parents aux exécutions d'agents enfants pour la diffusion en continu et l'observabilité

---

## Définitions d'agent générées

La génération de code produit une seule `AgentDefinition` immuable pour chaque
agent. Cette définition contient le nom du workflow, la file de tâches par
défaut, les contrats des outils, les labels obligatoires, la politique de
complétion et les définitions de tous les agents enfants accessibles par des
outils fournis par des agents.

Les appelants et les helpers générés pour enregistrer les workers utilisent la
même définition. Le code écrit à la main fournit le planificateur, les
exécuteurs d'outils et les réglages des activités ; il ne doit pas répéter la
route, la file, l'identifiant d'un agent enfant, les contrats de ses outils ni
les labels obligatoires. Ainsi, l'appelant et le worker interprètent la
conception de la même manière. Une exécution donnée peut choisir une autre file
avec `WithTaskQueue`.

---

## Agents configurés dynamiquement {#dynamic-agent-tools}

Une configuration d'agent sauvegardée peut devenir un outil sans enregistrer un
nouveau worker pour chaque configuration. Le registre conserve le contrat de
l'outil, l'identifiant d'un exécuteur existant et une référence immuable à la
configuration. Le runtime lance cet exécuteur comme workflow enfant, avec suivi
de progression, annulation et demandes de saisie humaine.

### Enregistrer une configuration sauvegardée

Chaque `genregistry.ToolSchema` doit déclarer `ConsumerContract.Kind: "agent"`,
un contrat complet d'entrée et de résultat, ainsi qu'un `AgentToolTarget` :

```go
&genregistry.AgentToolTarget{
    Executor:      "generic.agent",
    Workflow:      "generic.workflow",
    Queue:         "generic.queue",
    Configuration: "support/revisions/7",
}
```

L'application gère le prompt, le choix du modèle et la politique des outils
référencés. Conservez cette révision jusqu'à la préparation des enfants des
appels acceptés. Le modèle fournit les arguments métier ; il ne choisit ni le
worker ni la révision.

Enregistrez les déclarations complètes avec le client généré du registre :

```go
registered, err := registryClient.RegisterAgentToolset(ctx,
    &genregistry.AgentToolsetDeclaration{
        Name:  "support",
        Tools: declarations,
    },
)
if err != nil {
    return err
}
```

Répéter un enregistrement actif identique réussit. Pour le modifier, fournissez
le `registered.RegistrationToken` actuel dans `ExpectedRegistrationToken` de
`*genregistry.ReplaceAgentToolsetPayload`. Un jeton périmé renvoie
`admission_conflict`. `Unregister` retire la déclaration de la découverte ;
`ReplaceAgentToolset` peut la réactiver avec son jeton actuel.

Ces outils natifs d'agents n'ont besoin ni d'un bail de fournisseur Pulse ni d'un
ping de santé. L'enregistrement ne démarre ni ne déploie le worker. `CallTool` et
`CallResolvedTool` refusent ces outils : le runtime consommateur lance le workflow
enfant. Les enregistrements de services et d'agents natifs ne peuvent pas se
remplacer mutuellement.

### Préparer l'enfant sur un worker autorisé

Enregistrez `AgentToolResolver` sur le worker fournisseur avant de sceller le runtime ou
de soumettre du travail. Sa signature est `func(context.Context,
genregistry.ExecutionInvocation, string, *runtime.ToolCall)
(*runtime.AgentToolConfiguration, error)`. Il reçoit l’invocation originale, la
référence immuable et l’appel validé. Il renvoie `History` obligatoire, étiquettes,
politique et, éventuellement, métadonnées et références de prompts.

```go
configuration := &runtime.AgentToolConfiguration{
    History: runtime.LiteralAgentHistory(messages),
    Labels: labels,
    Policy: policy,
}
```

Consultez [Opérations exécutées par le fournisseur](../provider-operations/) pour les démarrages, la configuration, les résultats typés et la mise à niveau.

### Renvoyer le résultat sélectionné

`planner.PlanInput.ParentTool` et `planner.PlanResumeInput.ParentTool` portent le
contrat de résultat sélectionné pour la délégation et les opérations directes. Le
planificateur renvoie `planner.FinalToolResult` conforme au contrat ; du texte seul est
refusé. Utilisez `FinalToolResult` pour le résultat typé et `Final` pour le texte.
Consultez les événements paginés seulement pour l’historique de diagnostic.

### Mettre à niveau avant de publier

Consultez [Opérations exécutées par le fournisseur](../provider-operations/) pour les démarrages, la configuration, les résultats typés et la mise à niveau.

---

## Passthrough : Transfert d'outils déterministe

Pour les outils exportés qui doivent contourner entièrement le planificateur et passer directement à une méthode de service, utilisez `Passthrough`. Ceci est utile lorsque :

- Vous voulez un comportement déterministe et prévisible (pas de prise de décision LLM)
- L'outil est une simple enveloppe autour d'une méthode de service existante
- Vous avez besoin d'une latence garantie sans surcharge du planificateur

### Quand utiliser Passthrough vs Exécution Normale

| Scénario d'exécution : utiliser le Passthrough, utiliser l'exécution normale
|----------|-----------------|----------------------|
| Opérations CRUD simples | ✓ | | Outils de journalisation et d'audit
| Outils de journalisation/audit | ✓ | | Outils nécessitant un raisonnement LLM
| Outils nécessitant un raisonnement LLM | | ✓ | | Outils nécessitant un raisonnement LLM | ✓ | | Outils nécessitant un raisonnement LLM
| Outils nécessitant un raisonnement LLM
| Outils dont l'échec peut permettre une correction | | ✓ |

### Déclaration DSL

```go
Export("logging-tools", func() {
    Tool("log_message", "Log a message", func() {
        Args(func() {
            Attribute("level", String, "Log level", func() {
                Enum("debug", "info", "warn", "error")
            })
            Attribute("message", String, "Message to log")
            Required("level", "message")
        })
        Return(func() {
            Attribute("logged", Boolean, "Whether the message was logged")
            Required("logged")
        })
        // Bypass planner, forward directly to LoggingService.LogMessage
        Passthrough("log_message", "LoggingService", "LogMessage")
    })
})
```

### Comportement en cours d'exécution

Lorsqu'un agent consommateur appelle un outil passthrough :

1. Le runtime reçoit l'appel de l'outil de la part du planificateur du consommateur
2. Au lieu d'invoquer le planificateur de l'agent fournisseur, il appelle directement la méthode du service cible
3. Le résultat est renvoyé au consommateur sans aucun traitement LLM

Cela permet d'obtenir
- **une latence prévisible** : Pas de délai d'inférence LLM
- **Un comportement déterministe** : La même entrée produit toujours la même sortie
- **Rendement économique** : Pas d'utilisation de jetons pour les opérations simples

---

## Exécuter les arbres et les sessions

Goa-AI modélise l'exécution comme un **arbre d'exécutions et d'outils** :

{{< figure src="/images/diagrams/RunTree.svg" alt="Hierarchical agent execution with run trees" >}}

- **Run** - une exécution d'un agent :
  - Identifié par un `RunID`
  - Décrit par `run.Context` (RunID, SessionID, TurnID, labels, caps)
  - Le `storage.Store` fourni par l’application enregistre durablement l’état de l’exécution et ses enregistrements immuables dans la même opération

- **Session** - une conversation ou un flux de travail couvrant une ou plusieurs exécutions :
  - `SessionID` regroupe des runs liés (par exemple, chat multi-tours)
  - Les interfaces utilisateur affichent généralement une session à la fois

- **Arbre d'exécution** - relations parents/enfants entre les exécutions et les outils :
  - Exécution d'agent de niveau supérieur (par exemple, `chat`)
  - Exécutions d'agents enfants (agents en tant qu'outils, par exemple, `ada`, `diagnostics`)
  - Outils de service sous ces agents

Le moteur d'exécution maintient cette arborescence à l'aide de :

- `run.Handle` - une poignée légère avec `RunID`, `AgentID`, `ParentRunID`, `ParentToolCallID`
- Les agents en tant qu'outils et les enregistrements de jeux d'outils qui **créent toujours de véritables exécutions enfant** pour les agents imbriqués (pas de hacks cachés en ligne)

Avant l’exécution d’un planificateur enfant, `storage.Store.StartChildRun`
enregistre ensemble le lien vers le parent, les métadonnées de l’enfant et son
premier enregistrement. Pour un parent sans session, `StartOneShotChildRun`
effectue la même opération sans inventer de session. Le premier appel exige que
le parent existe, soit sans session et encore actif. Une nouvelle tentative
exacte reste valide après la fin du parent, car le lien est déjà enregistré ;
une tentative modifiée ou un nouvel enfant après cette fin est refusé.

Si l’enregistrement de l’outil parent rend un prompt pour l’enfant, le runtime
prépare ce prompt dans une activité avant de démarrer le workflow enfant.
L’activité renvoie exactement un succès ou un échec. Le succès contient
uniquement les messages exacts et les événements de rendu enregistrés dans
l’historique du workflow. Le workflow déduit l’identité de l’exécution enfant,
de la session, du parent, de l’outil et des étiquettes depuis l’appel d’outil
original déjà enregistré, au lieu d’accepter cette identité depuis l’activité.
Le replay utilise donc le texte d’origine et ne lit jamais une version plus
récente du prompt dans le stockage.

Les identifiants des workflows enfants Temporal sont dérivés de manière déterministe à partir
de l'identifiant d'exécution parent et de l'identifiant exact d'appel d'outil du runtime
(`NestedRunIDForToolCall`) sous la forme d'une empreinte SHA-256 hexadécimale de longueur fixe
de 64 caractères. Cela permet de distinguer les appels parallèles au même agent imbriqué tout en
limitant la longueur de l'identifiant de workflow le long de chaînes d'agents profondément imbriquées ;
une version qui modifie cette dérivation n'est pas compatible avec les workflows enfants déjà en cours.

---

## Agent-as-Tool et RunLink

Lorsqu'un agent utilise un autre agent comme outil :

1. Le runtime démarre un **child run** pour l'agent fournisseur avec son propre `RunID`
2. Il suit les liens parent/enfant dans `run.Context`
3. Il exécute une boucle complète de planification/exécution/reprise dans l'enfant

Le résultat de l'outil parent (`planner.ToolResult`) est transmis :

```go
RunLink *run.Handle
```

Ce `RunLink` permet :
- Aux planificateurs de raisonner sur l'exécution de l'enfant (par exemple, pour l'audit/l'enregistrement)
- Aux interfaces utilisateur de créer des "cartes d'agent" imbriquées et de rendre les événements en filtrant le flux de session par `run_id`
- Des outils externes pour naviguer d'une exécution parentale à ses enfants sans deviner

---

## Flux détenu par la session

Goa-AI publie les événements `stream.Event` pour l’hôte de l’application dans un unique **flux détenu par la session** :

- `session/<session_id>`

Ce flux contient les événements pour toutes les exécutions de la session, y compris les exécutions d’agents imbriqués (agent-as-tool). Chaque événement porte `run_id` et `session_id`, et le runtime émet :

- `child_run_linked` : relie un appel d’outil parent (`tool_call_id`) à l’exécution enfant (`child_run_id`)
- `run_stream_end` : marqueur explicite signifiant « plus aucun événement visible ne sera émis pour cette exécution »

L’hôte s’abonne **une fois par session** et ferme la connexion SSE ou WebSocket lorsqu’il observe `run_stream_end` pour le `run_id` actif.

```go
import "goa.design/goa-ai/runtime/agent/stream"

events, errs, cancel, err := sub.Subscribe(ctx, "session/session-123")
if err != nil {
    panic(err)
}
defer cancel()

activeRunID := "run-123"
for {
    select {
    case evt := <-events:
        if evt.Type() == stream.EventRunStreamEnd && evt.RunID() == activeRunID {
            return
        }
    case err := <-errs:
        panic(err)
    }
}
```

---

## Profils de flux

`stream.StreamProfile` sélectionne les types d’événements transmis au récepteur.

### Structure StreamProfile

```go
type StreamProfile struct {
    Assistant          bool // assistant_reply
    AssistantTurns     bool // assistant_turn
    Thoughts           bool // planner_thought
    Status             bool // status
    PromptRendered     bool // prompt_rendered
    ToolStart          bool // tool_start
    ToolUpdate         bool // tool_update
    ToolProgress       bool // tool_progress
    ToolOutputDelta    bool // tool_output_delta
    ToolEnd            bool // tool_end
    AwaitClarification bool // await_clarification
    AwaitMCPInput      bool // await_mcp_input
    AwaitConfirmation  bool // await_confirmation
    AwaitQuestions     bool // await_questions
    AwaitExternalTools bool // await_external_tools
    ToolAuthorization  bool // tool_authorization
    Usage              bool // usage
    Workflow           bool // workflow
    ChildRuns          bool // child_run_linked (outil parent → exécution enfant)
}
```

### Profils intégrés

Goa-AI fournit des profils intégrés pour les cas d’utilisation courants :

- `stream.RuntimeHostProfile()` alimente un hôte de confiance qui conserve, rejoue ou présente l’activité de l’agent.
- `stream.AgentDebugProfile()` transmet les mêmes événements privés à des outils de diagnostic à accès restreint.
- `stream.MetricsProfile()` émet uniquement les événements `Usage` et `Workflow` pour la télémétrie.

L’hôte crée ses propres événements publics à partir des champs autorisés pour
le navigateur. Il peut, par exemple, publier le texte des réponses et les liens
vers les exécutions enfants. Les messages exacts d’`AssistantTurn` peuvent
contenir des données privées du fournisseur même si `Thoughts` est désactivé.

Dans le modèle de streaming détenu par la session, il n’y a pas de souscriptions séparées pour les exécutions enfants. `child_run_linked` sert à construire l’arbre d’exécution et à attacher les événements à la bonne carte tout en consommant un seul flux `session/<session_id>`.

### Câblage des profils aux abonnés

Passez un récepteur et un profil explicite à `stream.NewSubscriber`.

```go
import "goa.design/goa-ai/runtime/agent/stream"

hostSub, err := stream.NewSubscriber(hostSink, stream.RuntimeHostProfile())
if err != nil {
    return err
}

debugSub, err := stream.NewSubscriber(debugSink, stream.AgentDebugProfile())
if err != nil {
    return err
}

metricsSub, err := stream.NewSubscriber(metricsSink, stream.MetricsProfile())
if err != nil {
    return err
}
```

### Création de profils personnalisés

Pour des besoins spécifiques, créez des profils personnalisés en définissant des champs individuels :

```go
// Activité des outils, état du workflow et liens vers les exécutions enfants.
toolsOnlyProfile := stream.StreamProfile{
    ToolStart:  true,
    ToolUpdate: true,
    ToolEnd:    true,
    Workflow:   true,
    ChildRuns:  true,
}

// Exclure les événements d’utilisation du récepteur d’un hôte de confiance.
noUsageProfile := stream.RuntimeHostProfile()
noUsageProfile.Usage = false

sub, err := stream.NewSubscriber(sink, toolsOnlyProfile)
if err != nil {
    return err
}
```

### Lignes directrices pour la sélection des profils

| Audience | Événements ou profil | Justification |
|----------|------------------|---------------|
| UI chat utilisateur final | Événements publics de l’application | Affiche les réponses et les cartes d’agents à partir des champs retenus |
| Console d'administration/débogage | `AgentDebugProfile()` | Visibilité complète des outils, attentes et phases |
| Métriques/facturation | `MetricsProfile()` | Événements minimaux pour l'agrégation |
| Journal d’audit de confiance | `RuntimeHostProfile()` | Corrèle les événements par exécution avec un accès restreint |
| Tableaux de bord en temps réel | `MetricsProfile()` | Suivi de l’état et des coûts |

---

## Erreurs de validation et récupération

Les appels d'outils du modèle qui ne respectent pas le schéma n'entrent pas
dans le mécanisme de récupération. Le client de modèle validé les refuse sous
la forme `model.OutputValidationError`, puis le planificateur ou le runtime
renvoie `planner.OutputContractError` avant l'exécution de tout exécuteur ou
code de service. Pour les appels créés par le planificateur avec
`planner.NewToolRequest`, les erreurs d'encodage sont renvoyées directement au
code du planificateur.

### Origine des informations de récupération

Un `ToolFailure` ne peut apparaître qu'après qu'un appel produit par le modèle
a réussi la validation et que le runtime l'a admis. Son exécuteur ou la
frontière du domaine peut alors renvoyer un échec récupérable accompagné de
problèmes de champs structurés. Lorsque cet échec sélectionne
`RecoveryCorrectCall`, le runtime fournit au tour suivant du planificateur
l'entrée originale produite par le modèle et l'exemple généré. Un appel qui ne
provient pas du modèle ne peut pas demander la correction du même appel.

### Conséquences pratiques

- Les interfaces utilisateur peuvent afficher les problèmes de champs et les
  exemples provenant des échecs récupérables admis.
- Les planificateurs peuvent poser une question ciblée et effectuer un appel
  corrigé lorsque `RecoveryCorrectCall` l'autorise.

L’hôte applique le profil à son récepteur et convertit les informations de
récupération admises en événements d’interface propres à l’application.

---

## Concevoir des interfaces utilisateur avec des arbres d'exécution

Les identifiants et les liens permettent de présenter l’arbre d’exécution dans une interface de chat.

1. Depuis l’hôte de confiance, s’abonner à `session/<session_id>` avec `RuntimeHostProfile()` et envoyer au navigateur les événements publics de l’application.
2. Suivre l’exécution active (`active_run_id`) et créer les événements publics à partir de :
   - Réponses de l’assistant (`assistant_reply`)
   - Cycle de vie des outils (`tool_start`/`tool_update`/`tool_end`)
   - Liens d’exécutions enfants (`child_run_linked`) comme **cartes d’agent** imbriquées par `child_run_id`
3. Pour chaque carte, rendre la timeline de l’exécution enfant en filtrant le même flux de session par `run_id == child_run_id` (sans souscriptions supplémentaires).
4. Fermer SSE/WebSocket lorsque vous observez `run_stream_end` pour `active_run_id`.

L’idée clé : **la topologie d’exécution (arbre) est préservée via des IDs et des événements de lien**, et le streaming est un unique log ordonné par session que vous projetez en voies/cartes en filtrant par `run_id`.

---

## Prochaines étapes

- **[Intégration MCP](./mcp-integration.md)** - Connexion aux serveurs d'outils externes
- **[Mémoire et sessions](./memory-sessions.md)** - Gérer l'état avec des transcriptions et des mémoires
- **[Production](./production.md)** - Déployer avec l'interface temporelle et le streaming
