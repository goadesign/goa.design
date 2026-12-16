---
title: "Highbay"
weight: 5
description: "Build and verify APIs, MCP servers, and AI workflows with separate coding-agent roles: confirm open decisions in your browser, generate 92.1% of the system module's nonblank, non-test Go lines (in Highbay's Incidents reference system), and run independent scenario tests before merging."
llm_optimized: true
---

[Highbay](https://github.com/goadesign/highbay) gives the coding agents you already use a guided way to build APIs, MCP servers, and AI workflows. Every service shares one repository layout (`design/`, `gen/`, `cmd/`, `internal/`, `eval/`), built-in architecture rules covering authentication, OpenTelemetry tracing and buffered error logs ([Clue](/docs/3-ecosystem/clue/)), Redis Streams queues and worker pools ([Pulse](/docs/3-ecosystem/pulse/)), and durable workflows, plus deterministic [Goa](/docs/1-goa/) and [Goa-AI](/docs/2-goa-ai/) code generation. An **Architect** drafts the proposal, an independent **Skeptic** reviews its flows and contracts, you settle open product and autonomy decisions in the `/views` browser workspace, **Builders** implement service handlers against generated Go interfaces, a separate **Tester** writes scenario checks in its own Git copy, and Highbay verifies every service together before you click **Approve and merge**.

For an interactive walkthrough of the three-service `Incidents` response platform, see the [Highbay page](/highbay/).

## Installation

Highbay runs on macOS or Linux. Building and verifying services uses **Go 1.27.3+**, **Git 2.45+** (with `user.name` and `user.email` configured), and **Docker** (used by `check_project` to compile and unit-test Builder work inside Linux containers).

Install `highbay` and register your coding agents with Homebrew, `npx`, or `go install`:

```bash
# macOS or Linux (Homebrew)
brew install goadesign/tap/highbay
highbay up

# Linux or macOS (Node.js 20+)
npx @goadesign/highbay up

# Or with Go 1.27.3+
go install github.com/goadesign/highbay/cmd/highbay@latest
highbay up
```

`highbay up` registers the `highbay stdio` MCP server and `/highbay` (`$highbay` in Codex) skill with detected coding agents (Claude Code, Codex, Cursor, Antigravity, Gemini CLI, Windsurf, GitHub Copilot CLI, and VS Code) and starts [Chorus](/docs/3-ecosystem/chorus/) when installed. Run `highbay update` anytime to update the binary, skills, MCP registrations, and Herdr companion in place, or `highbay setup -global` to register MCP and skills without starting Chorus. Reload your coding agent or start a new session if it was already open during setup.

When [Herdr](https://herdr.dev)'s configuration folder (`$HERDR_APP_HOME` or `~/.config/herdr-app`) exists, setup also installs the floating Highbay companion into `mods/highbay/` and binds **Command+Option+Shift+H** (`⌥⌘⇧H`) on macOS when the shortcut is free.

## Starting a project {#blank-and-example}

Run `highbay` in a project folder to open the `/views` browser workspace. In an empty folder, **Discover** asks what you want to build (`What do you want to build?`, with up to five attached files up to 5 MiB each). Click **Start designing**: Highbay saves your request, starts your chosen coding agent as the project's **Architect**, shows live team activity and initial outcomes under **What the proposal will cover**, initializes the starter workspace, runs an independent **Skeptic** review, and opens the proposal in **Design** when ready.

If you already have a coding session open in your editor or terminal, invoke `/highbay` (`$highbay` in Codex) directly:

```text
/highbay Build a multi-tenant incident platform with MCP tools for pod logs and on-call-approved rollbacks.
```

The first Highbay MCP call starts or attaches to the project's local Highbay server, registers your current session as the **Architect**, and calls `open_views` to open `/views`. Select the project name in the top bar anytime to return to the project list or start another change while keeping unsaved drafts intact.

When the folder has not been initialized yet, the Architect calls `init_project(dir: ".")` (deriving `example.com/<folder>` when you did not specify a Go module path; first-time setup takes a couple of minutes while Go modules download and compile):

- **New workspace (`worked_example: false`, default)**: `init_project` and `highbay init` create a two-module Go layout (`<module>` and `<module>/eval`) with Goa, Goa-AI, Model, and Story pinned in `go.mod` and a startup readiness check in `eval/`, ready for your own `design/stories/` and `design/`.
- **Runnable sample (`worked_example: true` / `-example`)**: Pass `-example` on the CLI or ask your agent for `worked_example: true` to explore a complete Goa-AI agent, tool, `Story` flow, and scripted evaluation suite first:

```bash
highbay init -dir ./demo-shop -module example.com/shop -example
```

- **Existing Go and Goa repositories**: Run `highbay` at the root of an existing Go module with at least one Git commit. **Discover** classifies the checked-out commit as a Go module, a custom-layout Goa repository, or a Golden Path repository (stopping with actionable guidance on blockers such as `go.work`, local `replace` directives, nested modules, or uncommitted `go.mod` or design files) and runs `GOWORK=off go test ./...` against an immutable copy of that commit. If baseline tests fail, **Have Highbay fix tests first** repairs them on an isolated branch: Highbay runs the repaired tests, then runs the starting commit's unmodified tests and fixtures against the repaired code before you approve the merge. Existing Golden Path repositories start designing directly (using `<module>/eval` or a saved verifier via `highbay verification set`). Repositories outside the Golden Path let you choose **Adopt with my request** or **Migrate first** (**Start migration**): **Migrate first** holds your feature request queued while the Architect migrates existing behavior to the Golden Path, offers **Restart migration** if a baseline repair lands a newer passing commit first, lets you optionally **Clean up legacy code** in an isolated worktree verified with Go module tests and the accepted migration Story, and then unlocks **Start designing** on the settled Golden Path commit. See [Existing Go and Goa repositories](https://github.com/goadesign/highbay/blob/main/docs/HOW_IT_WORKS.md#existing-go-and-goa-repositories) and [What a build adds](https://github.com/goadesign/highbay/blob/main/docs/HOW_IT_WORKS.md#what-a-build-adds). `highbay gen` supports Goa HTTP, gRPC, JSON-RPC, and MCP designs (run `highbay up -protobuf` once to install the pinned protobuf compiler and Go plugins for gRPC).

{{< highbay-views >}}

## Roles and workspace layout {#workflow}

When a single coding agent writes both an application and the tests that check it, open product questions get answered silently and encoded into both sides. Highbay separates those duties across distinct working copies and MCP credentials, while `/views` guides each change across **Discover**, **Design**, **Build**, and **Validate** alongside **Needs you**, **Inspect** (**Overview**, **Architecture**, **Contracts**, **Design doc**, and **Before and after** when comparing revisions), and the docked **Agents** pane (**Project channel**, **Terminals**, **Models**):

| Participant | Connects Through | Responsibility |
|-------------|------------------|----------------|
| **You** | Browser workspace (`/views`) | Submit requests, answer open `Decision` questions (**Answer**), inspect architecture and design docs, click **Agree and build**, watch role activity in **Agents**, and click **Approve and merge** on **Validate** |
| **Architect** | `highbay` MCP (`.highbay-draft` copy) | Initializes empty folders, posts initial outcomes, drafts `Story` flows (`design/stories/`), C4 models, Goa/Goa-AI contracts, and `docs/design/`, answers **Project channel** notes, and saves or revises proposals |
| **Skeptic** | `highbay` MCP (`.highbay-skeptic` copy) | Reviews each proposal revision's flows and service contracts independently, raising findings or decision prompts before you agree |
| **Tester** | `highbay` MCP (`.highbay-tests` copy) | Writes scenario tests in `eval/` for changed `Story` flows from the agreed contract without editing service code (reusing the existing `eval/` suite on follow-ups that leave flows unchanged) |
| **Builders** | `highbay` MCP (`.highbay-build` slices) | Start from the build's base commit (`design/`, `gen/`, and `clients/`), implement service handlers in parallel, refresh external-client mocks with `generate_code` when needed, run Docker container checks, and request verification |
| **Highbay Server** | Per-project local process | Enforces role permissions, compiles and accepts `eval/` suites, builds digest-pinned candidate binaries, runs verification, and records approvals |

## Why code generation matters for coding agents {#codegen}

Hand-writing HTTP routers, JSON-RPC handlers, MCP servers, request validation, and tool JSON schemas spends model tokens on boilerplate and lets conventions drift from turn to turn. Highbay makes generation part of the agreed build across separate owners:

- **Generated `gen/` and `clients/` (`highbay gen`)**: When a build starts, Highbay commits the agreed `design/` and the code generated from it as the build's base commit (`highbay/base-<n>-g0`): Goa and Goa-AI write `gen/`, and Highbay writes a typed client package for each C4 call relationship under `services/<caller>/clients/<pkg>/` (`highbay gen` regenerates the same files in your working tree; Builders never regenerate the design, and `generate_code` in a Builder slice refreshes only external-client mocks under `services/<svc>/clients/<client>/mocks/mock_gen.go`). That produces handlers, typed service-to-service clients, codecs, and structural validation for the declared HTTP, gRPC, JSON-RPC, and MCP transports, along with Goa-AI tool JSON schemas, method bindings, server-injected fields, confirmation gates, and `AGENTS_QUICKSTART.md` at the module root (unless disabled). Goa and Highbay generate 92.1% of nonblank, non-test Go lines in the `Incidents` reference system module in zero model output tokens; overall token use depends on the context, iteration, and review a change requires.
- **Focused starting context**: Edits start from `design/` and the generated Go interfaces instead of loading every transport and schema file into the prompt.
- **Uniform generated shape across models**: Regenerating `gen/` from one compiler keeps transport, validation, and tool-schema code consistent whether Claude, Codex, or Gemini wrote the surrounding implementation.
- **Compile-time and server checks across roles**: Changing a method's result type and regenerating fails `go build` on handlers still returning the old type, while invalid model-authored tool calls are rejected at runtime. Separately, Highbay writes required `Story` flows to `eval/design/story_tests.go` when preparing or checking the Tester's assignment, generates the Go runner in `eval/gen/`, builds the test program to verify its scenario listing, and refuses any `verify_change` commit whose `design/` differs from the agreed revision.

For guidance on structuring Goa and Goa-AI contracts for coding agents, see [Develop with a coding agent](/docs/ai-development/).

Follow a Story flow through generated event, job, and test code in the [Highbay Design DSL guide](/docs/3-ecosystem/highbay-design-dsl/).

## Five checkpoints (`CP1` to `CP5`) {#checkpoints}

Every architecture snapshot, accepted test commit, live target, verification run, and approval is bound to an exact `request_revision` digest of the Change Card:

1. **`CP1`: Agree on a proposal**: The Architect evaluates `Story` flows (`github.com/goadesign/highbay/story/dsl`) and Goa contracts in `.highbay-draft` while the Skeptic reviews them in `.highbay-skeptic`. You answer open `Decision` questions (**Answer**), step through causal flows (**Walk the design**), comment inline on `docs/design/` or send notes in **Project channel** when changes are needed, and confirm with **Agree and build** on **Design**.
2. **`CP2`: Inspect architecture and contracts**: Open **Inspect** to review the compiled C4 system-context and container diagrams (**Architecture**), per-service operations and Goa-AI tool policies (**Contracts**), and linked design rationales (**Design doc**, with **Design updates** for requested edits) built from your Goa and [Model](/docs/3-ecosystem/model/) design.
3. **`CP3`: Tune prompts live (optional)**: When your service includes a Goa-AI agent and you configure a model provider key or gateway, you or a Builder can start a live copy of the candidate (**Try it first**) and test runtime prompt overrides before merging.
4. **`CP4`: Verify the candidate**: Highbay compiles and checks the Tester's `eval/` module on branch `highbay/tests-<n>` before accepting that test commit (or reuses the accepted `eval/` suite when a change leaves `Story` flows untouched), then builds the assembled candidate commit and runs verification on **Validate** (no model API key is required unless your `eval/` suite calls a live provider). If a scenario fails, **Validate** shows the failing check alongside **What happens next** while Builders repair the failing service; open **Agents → Project channel** anytime to coordinate with the team. When an operator configures a separate evaluator with holdouts, Highbay shows each holdout's outcome under an anonymous name and omits its scenario name, checks, and diagnostics from builder-facing reports (`Report.ForBuilders()`; the Tester cannot submit holdouts).
5. **`CP5`: Approve and merge**: Review the passing scenario report on **Validate** (**See verification evidence**, **Try it first**), record your approval (with optional release-binary digest checks when promotion settings are configured), and click **Approve and merge** to merge the verified candidate and test commits into your checked-out branch.

## Live terminals, Herdr Core, and Chorus {#herdr}

In **Agents → Models** (and before starting a request or build), you pick each role's coding agent, model, and reasoning effort (saved immediately per project). When multiple coding-agent families are installed (for example Claude Code and Codex), Highbay prefers different families across design, review, implementation, and testing; a single installed CLI can also fill every role.

`highbay up` installs compatible [Herdr Core](https://herdr.dev) (`hc`) and [Chorus](/docs/3-ecosystem/chorus/) binaries with your consent and starts both local services. Highbay adopts your live coding-agent pane when compatible, launches Architect, Skeptic, Builders, and Tester inside managed Herdr Core PTY terminals, delivers messages between `/views` and your agents over Chorus in **Agents → Project channel** (plain notes go to `@Architect`, explicit mentions like `@Skeptic`, `@Tester`, `@Builder(commander)`, or `@all` route directly, and replies reach the active sender), and lets you watch or interact with any role's terminal inside **Agents → Terminals** (with **⌥⌘⇧H** on macOS opening the floating Herdr companion when `herdr-app` is installed).

## Architecture and process boundaries {#architecture}

Highbay blocks new imports of another service’s packages in implementation code and tests. In the Incidents example, the architecture model declares a gRPC call from `commander` to `correlator`. Highbay generates a typed Go client for `commander` to make that call. It also rejects Builder edits to the agreed design, generated contracts, or the Tester’s scenarios. [See which policies Highbay enforces](https://github.com/goadesign/highbay/blob/main/docs/POLICIES.md)

{{< figure src="/images/diagrams/HighbayArchitecture.svg" alt="Highbay architecture showing the Architect, Skeptic, Browser Workspace, Highbay Server, Tester, Builders, and Verifier" class="img-fluid" >}}

1. **Portable `Story` DSL (`github.com/goadesign/highbay/story/dsl`)**: Declares actors, domain areas, causal flows (`Trigger`, `Happens`, `Reaction`, `AsOutcome`), open `Decision` items, and concrete `Example` cases in `design/stories/` alongside `design/`. Every changed flow requires a matching scenario test in `eval/` before a build counts (Highbay checks that each required scenario is declared and runs it; it does not judge whether the assertions inside the test are sufficient).
2. **Goa, Goa-AI, and Highbay code generation (`highbay gen`)**: When a build starts, Highbay commits the agreed `design/` together with Goa and Goa-AI's generated `gen/` packages and Highbay's C4-derived `services/<caller>/clients/` packages as the build's base commit (`highbay gen` regenerates the same files in place) so no agent edits generated code by hand; Builders use `generate_code` only to refresh external-client mocks.
3. **Test-module acceptance (`internal/testwriter`)**: Before tests count, Highbay regenerates the Story test table, verifies nothing outside `eval/` changed, compiles the test binary, and records the accepted commit on `highbay/tests-<n>`.
4. **Candidate verification and local execution (`verify/candidate`)**: Role credentials limit what each role can call in Highbay, so only you can agree to a proposal, record approval, or merge. Agents, design evaluation, candidate binaries, and `eval/` suites run as ordinary local process groups under your user account with your access to files and the network, while Builder `check_project` runs compile and unit checks inside local Docker containers.

## See also

- [Highbay GitHub repository](https://github.com/goadesign/highbay): Source code, `HOW_IT_WORKS.md`, `REFERENCE.md`, and `story/dsl`
- [Highbay page](/highbay/): Interactive workspace walkthrough and capability overview
- [Chorus documentation](/docs/3-ecosystem/chorus/): Multi-agent `#channel` and `@agent` coordination used in **Project channel**
- [Develop with a coding agent](/docs/ai-development/): Contract-first Goa and Goa-AI workflow
