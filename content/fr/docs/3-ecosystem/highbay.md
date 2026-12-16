---
title: "Highbay"
weight: 5
description: "Construisez et vérifiez des API, serveurs MCP et workflows IA en séparant les rôles de vos agents de code : confirmez les choix ouverts dans le navigateur, générez 92.1 % des lignes Go non vides hors tests du système (dans le système de référence Incidents) et exécutez des tests indépendants avant de fusionner."
llm_optimized: true
---

[Highbay](https://github.com/goadesign/highbay) apporte aux agents de code que vous utilisez déjà un flux structuré pour les API, serveurs MCP et workflows IA. Chaque service partage la même organisation (`design/`, `gen/`, `cmd/`, `internal/`, `eval/`), des règles d'architecture intégrées couvrant l'authentification, les traces OpenTelemetry et journaux tamponnés ([Clue](/fr/docs/3-ecosystem/clue/)), les files Redis Streams et pools de workers ([Pulse](/fr/docs/3-ecosystem/pulse/)) ainsi que les workflows durables, avec la génération déterministe de [Goa](/fr/docs/1-goa/) et [Goa-AI](/fr/docs/2-goa-ai/). Un **Architect** rédige la proposition, un **Skeptic** indépendant relit les flux et les contrats, vous tranchez les choix produit et d'autonomie ouverts dans l'espace navigateur (`/views`), les **Builders** implémentent les gestionnaires face aux interfaces Go générées, un **Tester** distinct écrit les tests de scénario dans sa propre copie Git, et Highbay vérifie l'ensemble avant que vous cliquiez sur **Approve and merge**.

Pour parcourir le système de réponse aux incidents `Incidents` à trois services, consultez la [page Highbay](/fr/highbay/).

## Installation

Highbay fonctionne sur macOS ou Linux et utilise **Go 1.27.3+**, **Git 2.45+** (`user.name` et `user.email` configurés) et **Docker** (utilisé par `check_project` pour compiler et exécuter les tests unitaires des Builders dans des conteneurs Linux).

Installez `highbay` et enregistrez vos agents de code via Homebrew, `npx` ou `go install` :

```bash
# macOS ou Linux (Homebrew)
brew install goadesign/tap/highbay
highbay up

# Linux ou macOS (Node.js 20+)
npx @goadesign/highbay up

# Ou avec Go 1.27.3+
go install github.com/goadesign/highbay/cmd/highbay@latest
highbay up
```

`highbay up` enregistre le serveur MCP `highbay stdio` et la skill `/highbay` (`$highbay` dans Codex) auprès des agents détectés (Claude Code, Codex, Cursor, Antigravity, Gemini CLI, Windsurf, GitHub Copilot CLI et VS Code) et démarre [Chorus](/fr/docs/3-ecosystem/chorus/) lorsqu'il est installé. Exécutez `highbay update` à tout moment pour mettre à jour sur place le binaire, les skills, les enregistrements MCP et le compagnon Herdr, ou `highbay setup -global` pour enregistrer MCP et les skills sans démarrer Chorus. Rechargez votre agent ou ouvrez une nouvelle session s'il était déjà lancé pendant l'installation.

Lorsque le dossier de configuration de [Herdr](https://herdr.dev) (`$HERDR_APP_HOME` ou `~/.config/herdr-app`) existe, l'installation ajoute également le compagnon flottant Highbay dans `mods/highbay/` et associe **Command+Option+Shift+H** (`⌥⌘⇧H`) sur macOS si le raccourci est libre.

## Démarrer un projet {#blank-and-example}

Exécutez `highbay` dans un dossier de projet pour ouvrir l'espace `/views` dans votre navigateur. Dans un dossier vide, **Discover** demande ce que vous souhaitez construire (`What do you want to build?`, avec jusqu'à cinq fichiers joints de 5 Mio chacun). Cliquez sur **Start designing** : Highbay enregistre votre demande, lance l'agent choisi comme **Architect**, affiche l'activité en direct et les premiers résultats sous **What the proposal will cover**, initialise l'espace de travail, exécute la revue indépendante du **Skeptic** et ouvre la proposition dans **Design** dès qu'elle est prête.

Si une session d'agent tourne déjà dans votre éditeur ou terminal, invoquez directement `/highbay` (`$highbay` dans Codex) :

```text
/highbay Crée une plateforme d'incidents multi-tenant avec des outils MCP pour les logs de pods et les rollbacks soumis à approbation d'astreinte.
```

Le premier appel MCP Highbay démarre ou rejoint le serveur local du projet, enregistre votre session active comme **Architect** et appelle `open_views` pour ouvrir `/views`. Cliquez sur le nom du projet dans la barre supérieure à tout moment pour revenir à la liste des changements ou démarrer une autre demande tout en conservant vos brouillons non enregistrés.

Lorsque le dossier n'est pas encore initialisé, l'Architect appelle `init_project(dir: ".")` (en dérivant `example.com/<dossier>` si aucun chemin de module Go n'a été précisé ; la première initialisation prend deux ou trois minutes le temps de télécharger et compiler les modules Go) :

- **Nouvel espace de travail (`worked_example: false`, par défaut)** : `init_project` et `highbay init` créent une structure à deux modules Go (`<module>` et `<module>/eval`) avec Goa, Goa-AI, Model et Story épinglés dans `go.mod` et un test de démarrage dans `eval/`, prête pour vos propres fichiers sous `design/stories/` et `design/`.
- **Exemple exécutable (`worked_example: true` / `-example`)** : Passez `-example` en CLI ou demandez `worked_example: true` à votre agent pour explorer d'abord un agent Goa-AI complet avec outil, flux `Story` et suite d'évaluation scénarisée :

```bash
highbay init -dir ./demo-shop -module example.com/shop -example
```

- **Dépôts Go et Goa existants** : Lancez `highbay` à la racine d'un module Go existant comptant au moins un commit Git. **Discover** classe le commit actif comme module Go, dépôt Goa hors Golden Path ou dépôt Golden Path (en s'arrêtant avec une explication exploitable en présence de blocages comme `go.work`, des directives `replace` locales, des modules imbriqués ou des modifications non commitées dans `go.mod` ou les fichiers de design) et exécute `GOWORK=off go test ./...` sur une copie immuable de ce commit. Si les tests de référence échouent, **Have Highbay fix tests first** les répare sur une branche isolée : Highbay exécute les tests réparés, puis relance les tests et fixtures d'origine non modifiés sur le code réparé avant votre approbation. Les dépôts déjà au format Golden Path démarrent directement la conception (avec `<module>/eval` ou une suite enregistrée via `highbay verification set`). Les dépôts hors Golden Path proposent **Adopt with my request** ou **Migrate first** (**Start migration**) : **Migrate first** garde votre demande en attente pendant que l'Architect migre le comportement existant vers le Golden Path, propose **Restart migration** si une réparation de tests atterrit avant la migration, vous permet ensuite de lancer **Clean up legacy code** dans un worktree isolé vérifié par les tests du module Go et par le Story accepté de la migration, puis déverrouille **Start designing** sur le commit Golden Path stabilisé. Voir [Existing Go and Goa repositories](https://github.com/goadesign/highbay/blob/main/docs/HOW_IT_WORKS.md#existing-go-and-goa-repositories) et [What a build adds](https://github.com/goadesign/highbay/blob/main/docs/HOW_IT_WORKS.md#what-a-build-adds). `highbay gen` prend en charge les designs HTTP, gRPC, JSON-RPC et MCP (exécutez `highbay up -protobuf` une fois pour installer le compilateur protobuf et les plugins Go épinglés pour gRPC).

{{< highbay-views >}}

## Rôles et organisation de l'espace {#workflow}

Lorsqu'une seule session d'agent écrit à la fois l'application et les tests chargés de la vérifier, les questions produit laissées ouvertes sont tranchées silencieusement et encodées des deux côtés. Highbay sépare ces responsabilités dans des copies de travail et des identifiants MCP distincts, tandis que `/views` guide chaque changement à travers **Discover**, **Design**, **Build** et **Validate** aux côtés de **Needs you**, **Inspect** (**Overview**, **Architecture**, **Contracts**, **Design doc**, ainsi que **Before and after** lors d'une comparaison de révisions) et du volet intégré **Agents** (**Project channel**, **Terminals**, **Models**) :

| Participant | Connexion | Responsabilité |
|-------------|-----------|----------------|
| **Vous** | Espace navigateur (`/views`) | Soumettre une demande, répondre aux questions ouvertes `Decision` (**Answer**), inspecter l'architecture et les documents de design, cliquer sur **Agree and build**, suivre les rôles dans **Agents** et cliquer sur **Approve and merge** dans **Validate** |
| **Architect** | MCP `highbay` (copie `.highbay-draft`) | Initialise les dossiers vides, publie les premiers résultats, rédige les flux `Story` (`design/stories/`), modèles C4, contrats Goa/Goa-AI et `docs/design/`, répond dans **Project channel** et enregistre ou révise les propositions |
| **Skeptic** | MCP `highbay` (copie `.highbay-skeptic`) | Relit indépendamment les flux et contrats de chaque révision de la proposition et signale constats ou décisions avant validation |
| **Tester** | MCP `highbay` (copie `.highbay-tests`) | Écrit les tests de scénario dans `eval/` pour les flux `Story` modifiés à partir du contrat convenu sans toucher au code du service (en réutilisant la suite `eval/` existante lorsqu'aucun flux ne change) |
| **Builders** | MCP `highbay` (slices `.highbay-build`) | Partent du commit de base du build (`design/`, `gen/` et `clients/`), implémentent les gestionnaires en parallèle, rafraîchissent les mocks externes via `generate_code` si nécessaire, contrôlent dans Docker et demandent la vérification |
| **Serveur Highbay** | Processus local par projet | Applique les permissions par rôle, compile et accepte les suites `eval/`, construit les binaires candidats épinglés par empreinte, exécute la vérification et enregistre les approbations |

## Pourquoi la génération de code change le travail des agents {#codegen}

Écrire à la main les routeurs HTTP, les gestionnaires JSON-RPC, les serveurs MCP, la validation des requêtes et les schémas JSON d'outils consomme des tokens sur du code répétitif et laisse les conventions dériver d'un tour à l'autre. Highbay intègre la génération au build convenu en séparant chaque responsable :

- **`gen/` et `clients/` générés (`highbay gen`)** : Au démarrage d'un build, Highbay enregistre le `design/` convenu et le code généré à partir de celui-ci dans le commit de base du build (`highbay/base-<n>-g0`) : Goa et Goa-AI écrivent `gen/`, et Highbay écrit un paquet client typé pour chaque relation d'appel C4 sous `services/<caller>/clients/<pkg>/` (`highbay gen` régénère ces mêmes fichiers dans votre arbre de travail ; les Builders ne régénèrent jamais le design, et `generate_code` dans un slice ne rafraîchit que les mocks de clients externes sous `services/<svc>/clients/<client>/mocks/mock_gen.go`). Cela produit gestionnaires, clients typés entre services, codecs et validation structurelle pour les transports HTTP, gRPC, JSON-RPC et MCP déclarés, ainsi que les schémas JSON d'outils Goa-AI, liaisons de méthodes, champs injectés côté serveur, portes de confirmation et `AGENTS_QUICKSTART.md` à la racine du module (sauf désactivation). Goa et Highbay écrivent 92.1 % des lignes Go non vides hors tests dans le système de référence `Incidents` sans dépenser de tokens de sortie modèle ; la consommation globale dépend du contexte, des itérations et des relectures nécessaires.
- **Point de départ ciblé** : Les modifications commencent par `design/` et les interfaces Go générées pertinentes sans charger chaque fichier de transport et de schéma dans le prompt.
- **Forme générée uniforme entre modèles** : Régénérer `gen/` avec un même compilateur garde le code de transport, de validation et de schémas d'outils cohérent avec Claude, Codex ou Gemini.
- **Contrôles du compilateur et du serveur entre rôles** : Donner un nouveau type de retour à une méthode puis régénérer fait échouer `go build` sur les gestionnaires renvoyant l'ancien type, tandis que les appels d'outils invalides produits par un modèle sont rejetés à l'exécution. Séparément, Highbay écrit les flux `Story` requis dans `eval/design/story_tests.go` lors de la préparation ou du contrôle de la tâche du Tester, génère le lanceur Go dans `eval/gen/`, compile le programme de tests pour vérifier sa liste de scénarios et refuse lors de `verify_change` tout commit dont `design/` diffère de la révision convenue.

Pour structurer vos contrats Goa et Goa-AI avec des agents, consultez [Développer avec un agent de code](/fr/docs/ai-development/).

Suivez un flux Story jusqu’au code généré pour les événements, les tâches et les tests dans le [guide du DSL de conception de Highbay](/fr/docs/3-ecosystem/highbay-design-dsl/).

## Cinq points de contrôle (`CP1` à `CP5`) {#checkpoints}

Chaque instantané d'architecture, commit de tests accepté, cible en direct, exécution de vérification et approbation est lié à l'empreinte exacte `request_revision` de la Change Card :

1. **`CP1` : Valider une proposition** : L'Architect évalue les flux `Story` (`github.com/goadesign/highbay/story/dsl`) et les contrats Goa dans `.highbay-draft` pendant que le Skeptic les relit dans `.highbay-skeptic`. Vous répondez aux questions ouvertes `Decision` (**Answer**), parcourez les flux causaux (**Walk the design**), annotez `docs/design/` ou envoyez une note dans **Project channel** si besoin, puis confirmez avec **Agree and build** dans **Design**.
2. **`CP2` : Inspecter l'architecture et les contrats** : Ouvrez **Inspect** pour parcourir les diagrammes C4 de contexte et de conteneurs (**Architecture**), les opérations par service et garde-fous d'outils Goa-AI (**Contracts**) et les justifications de design (**Design doc**, avec **Design updates** pour les demandes d'édition) issus de votre design Goa et [Model](/fr/docs/3-ecosystem/model/).
3. **`CP3` : Ajuster les prompts en direct (optionnel)** : Lorsque votre service inclut un agent Goa-AI et que vous configurez une clé fournisseur ou une passerelle modèle, vous ou un Builder pouvez démarrer une copie en direct du candidat (**Try it first**) et tester des surcharges de prompts avant fusion.
4. **`CP4` : Vérifier le candidat** : Highbay compile et contrôle le module `eval/` du Tester sur la branche `highbay/tests-<n>` avant d'accepter ce commit de tests (ou réutilise la suite `eval/` acceptée lorsqu'aucun flux `Story` n'a changé), puis compile le commit candidat assemblé et exécute la vérification dans **Validate** (aucune clé API modèle n'est requise sauf si votre suite `eval/` appelle un fournisseur en direct). En cas d'échec, **Validate** affiche le test en erreur avec **What happens next** pendant que les Builders corrigent le service concerné ; ouvrez **Agents → Project channel** à tout moment pour échanger avec l'équipe. Lorsqu'un opérateur configure un évaluateur séparé avec des tests holdout, Highbay affiche le résultat de chaque holdout sous un nom anonyme et omet son nom, ses contrôles et ses diagnostics dans les rapports visibles par les Builders (`Report.ForBuilders()` ; le Tester ne peut pas soumettre de holdouts).
5. **`CP5` : Approuver et fusionner** : Consultez le rapport de scénarios validés dans **Validate** (**See verification evidence**, **Try it first**), enregistrez votre approbation (avec vérification optionnelle de l'empreinte du binaire de livraison si la promotion est configurée), puis cliquez sur **Approve and merge** pour fusionner les commits vérifiés de code et de tests sur votre branche active.

## Terminaux en direct, Herdr Core et Chorus {#herdr}

Dans **Agents → Models** (et avant de lancer une demande ou un build), vous choisissez l'agent, le modèle et le niveau d'effort de chaque rôle (enregistrés immédiatement par projet). Lorsque plusieurs familles d'agents sont installées (par exemple Claude Code et Codex), Highbay privilégie des familles différentes entre design, revue, implémentation et tests ; un seul CLI installé peut aussi assurer tous les rôles.

`highbay up` installe avec votre accord des binaires compatibles de [Herdr Core](https://herdr.dev) (`hc`) et [Chorus](/fr/docs/3-ecosystem/chorus/) et démarre ces deux services locaux. Highbay adopte la fenêtre active de votre agent lorsqu'elle est compatible, lance Architect, Skeptic, Builders et Tester dans des terminaux PTY gérés par Herdr Core, achemine les messages entre `/views` et vos agents via Chorus dans **Agents → Project channel** (un message sans mention s'adresse à `@Architect`, les mentions explicites comme `@Skeptic`, `@Tester`, `@Builder(commander)` ou `@all` ciblent directement ces agents et les réponses reviennent à l'expéditeur actif) et permet d'observer ou d'interagir avec chaque terminal dans **Agents → Terminals** (**⌥⌘⇧H** sur macOS ouvrant le compagnon flottant lorsque `herdr-app` est installé).

## Architecture et limites de processus {#architecture}

Highbay bloque les nouveaux imports de paquets d’un autre service dans le code d’implémentation et les tests. Dans l’exemple Incidents, le modèle d’architecture déclare un appel gRPC de `commander` à `correlator`. Highbay génère un client Go typé pour que `commander` effectue cet appel. Il refuse également les modifications apportées par les Builders au design validé, aux contrats générés ou aux scénarios du Tester. [Voir les règles appliquées par Highbay](https://github.com/goadesign/highbay/blob/main/docs/POLICIES.md)

{{< figure src="/images/diagrams/HighbayArchitecture.svg" alt="Architecture Highbay montrant Architect, Skeptic, Browser Workspace, Highbay Server, Tester, Builders et Verifier" class="img-fluid" >}}

1. **DSL portable `Story` (`github.com/goadesign/highbay/story/dsl`)** : Déclare acteurs, domaines métier, flux causaux (`Trigger`, `Happens`, `Reaction`, `AsOutcome`), décisions ouvertes `Decision` et exemples concrets `Example` dans `design/stories/` à côté de `design/`. Chaque flux modifié exige un test de scénario correspondant dans `eval/` pour qu'un build compte (Highbay vérifie que chaque scénario requis est déclaré et l'exécute ; il ne juge pas si les assertions écrites dans le test suffisent).
2. **Génération Goa, Goa-AI et Highbay (`highbay gen`)** : Au démarrage d'un build, Highbay enregistre le `design/` convenu avec les paquets `gen/` générés par Goa et Goa-AI et les paquets `services/<caller>/clients/` dérivés des relations d'appel C4 par Highbay dans le commit de base du build (`highbay gen` régénère ces mêmes fichiers sur place) afin qu'aucun agent ne modifie le code généré à la main ; les Builders n'utilisent `generate_code` que pour rafraîchir les mocks de clients externes.
3. **Acceptation du module de tests (`internal/testwriter`)** : Avant que les tests ne comptent, Highbay régénère la table des tests Story, vérifie qu'aucun fichier hors de `eval/` n'a changé, compile le binaire de test et enregistre le commit accepté sur `highbay/tests-<n>`.
4. **Vérification candidate et exécution locale (`verify/candidate`)** : Les identifiants par rôle limitent ce que chaque rôle peut appeler dans Highbay, de sorte que vous seul pouvez valider une proposition, enregistrer une approbation ou fusionner. Les agents, l'évaluation du design, les binaires candidats et les suites `eval/` s'exécutent comme groupes de processus locaux ordinaires sous votre session utilisateur avec vos accès aux fichiers et au réseau, tandis que `check_project` exécute la compilation et les tests unitaires dans des conteneurs Docker locaux.

## Voir aussi

- [Dépôt GitHub Highbay](https://github.com/goadesign/highbay) : Code source, `HOW_IT_WORKS.md`, `REFERENCE.md` et `story/dsl`
- [Page Highbay](/fr/highbay/) : Parcours interactif de l'espace navigateur et présentation des capacités
- [Documentation Chorus](/fr/docs/3-ecosystem/chorus/) : Coordination multi-agents `#channel` et `@agent` utilisée dans **Project channel**
- [Développer avec un agent de code](/fr/docs/ai-development/) : Flux piloté par le contrat avec Goa et Goa-AI
