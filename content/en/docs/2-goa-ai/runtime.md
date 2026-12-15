---
nav_group: reference
title: "Runtime"
linkTitle: "Runtime"
weight: 100
description: "Understand how the Goa-AI runtime orchestrates agents, enforces policies, and manages state."
llm_optimized: true
aliases:
---

## Architecture Overview

The Goa-AI runtime orchestrates the plan/execute/resume loop, enforces policies, manages state, and coordinates with engines, planners, tools, memory, hooks, and feature modules.

| Layer | Responsibility |
| --- | --- |
| DSL + Codegen | Produce agent registries, tool specs/codecs, completion specs/codecs, workflows, MCP adapters |
| Runtime Core | Orchestrates plan/start/resume loop, policy enforcement, hooks, memory, streaming |
| Workflow Engine Adapter | Temporal adapter implements `engine.Engine`; other engines can plug in |
| Host Runtime Store | Stores session scope, run state, continuation checkpoints, and run records that cannot change after insertion together |
| Feature Modules | Optional integrations (MCP, Pulse, memory and prompt stores, model providers) |

---

## High-Level Agentic Architecture

At runtime, Goa-AI organizes your system around a small set of composable constructs:

- **Agents**: Long-lived orchestrators identified by `agent.Ident` (for example, `service.chat`). Each agent owns a planner, run policy, generated workflows, and tool registrations.

- **Runs**: A single execution of an agent. Runs are identified by a `RunID` and tracked via `run.Context` and `run.Handle`. Sessionful runs are grouped by `SessionID` and `TurnID` to form conversations; one-shot runs are explicitly sessionless.

- **Toolsets & tools**: Named collections of capabilities, identified by `tools.Ident` (`service.toolset.tool`). Service-backed toolsets call APIs; agent-backed toolsets run other agents as tools.

- **Completions**: Service-owned typed direct assistant-output contracts generated under `gen/<service>/completions`. Completion helpers attach provider-enforced structured output to unary and direct-streaming model requests, then decode the canonical typed payload through generated codecs.

- **Planners**: Your LLM-driven strategy layer implementing `PlanStart` / `PlanResume`. Planners decide when to call tools versus answer directly; the runtime enforces caps and time budgets around those decisions.

- **Run tree & agent-as-tool**: When an agent calls another agent as a tool, the runtime starts a real child run with its own `RunID`. The parent `ToolResult` carries a `RunLink` (`*run.Handle`) pointing to the child, and a corresponding `child_run_linked` stream event is emitted so UIs can correlate parent tool calls with child run IDs without guessing.

- **Session-owned streams & profiles**: Goa-AI publishes typed `stream.Event` values into a **session-owned stream** (`session/<session_id>`). Events carry both `RunID` and `SessionID`, and include an explicit boundary marker (`run_stream_end`) so consumers can close SSE/WebSocket deterministically without timers. `stream.StreamProfile` selects which event kinds are visible for a given audience (chat UI, debug, metrics).

---

## Quick Start

```go
package main

import (
    "context"
    "time"

    chat "example.com/assistant/gen/orchestrator/agents/chat"
    "goa.design/goa-ai/runtime/agent/model"
    "goa.design/goa-ai/runtime/agent/runtime"
    storageinmem "goa.design/goa-ai/runtime/agent/storage/inmem"
)

func main() {
    // In-memory engine is the default; pass WithEngine for Temporal or custom engines.
    store := storageinmem.New()
    rt := runtime.New(store)
    ctx := context.Background()
    err := chat.RegisterChatAgent(ctx, rt, chat.ChatAgentConfig{Planner: newChatPlanner()})
    if err != nil {
        panic(err)
    }

    // Sessions are first-class: create a session before starting runs under it.
    if _, err := store.CreateSession(ctx, "session-1", time.Now().UTC()); err != nil {
        panic(err)
    }

    client := chat.NewClient(rt)
    out, err := client.Run(ctx, "session-1", []*model.Message{{
        Role:  model.ConversationRoleUser,
        Parts: []model.Part{model.TextPart{Text: "Summarize the latest status."}},
    }})
    if err != nil {
        panic(err)
    }
    // Use out.RunID, out.Final (the assistant message), etc.
}
```

---

## Typed Direct Completions

Not every structured interaction should be modeled as a tool call. When your
service needs a typed final assistant answer, declare `Completion(...)` in the
DSL and regenerate.

`goa gen` emits `gen/<service>/completions` with:

- typed result and union types
- private result schemas and generated codecs
- generated `Complete<Name>(ctx, client, req)` helpers
- typed `StreamComplete<Name>(ctx, client, req)` helpers
- `<Name>Example()` when the root result has an authored `Example(...)`

Services may declare completions without declaring any `Agent(...)`. Agent
quickstart/example scaffolding is emitted only for services that actually own
agents.

Those helpers clone the request, attach provider-neutral structured output
metadata, call the underlying `model.Client`, and decode the canonical typed
payload through the generated codec:

```go
resp, err := taskcompletion.CompleteDraftFromTranscript(ctx, modelClient, &model.Request{
    Messages: []*model.Message{{
        Role:  model.ConversationRoleUser,
        Parts: []model.Part{model.TextPart{Text: "Create a startup investigation task."}},
    }},
})
if err != nil {
    panic(err)
}

fmt.Println(resp.Value.Name)
```

Every low-level `model.StructuredOutput` requires a nonempty name. Generated
helpers derive it from the validated completion DSL. Unary completion makes
exactly one model call. Invalid JSON returns a non-retryable
`planner.OutputContractError` and a nil response; it never triggers a correction
request. On success, `resp.ModelResponse` contains the exact provider response
and token usage.

Streaming completions return `completion.Streamer[T]`. `Recv` exposes preview
fragments, while `Value()` stays unavailable until the stream ends and the
terminal response agrees with the final completion:

```go
stream, err := taskcompletion.StreamCompleteDraftFromTranscript(ctx, modelClient, &model.Request{
    Messages: []*model.Message{{
        Role:  model.ConversationRoleUser,
        Parts: []model.Part{model.TextPart{Text: "Create a startup investigation task."}},
    }},
})
if err != nil {
    panic(err)
}
defer stream.Close()

for {
    chunk, err := stream.Recv()
    if errors.Is(err, io.EOF) {
        break
    }
    if err != nil {
        panic(err)
    }
    // Render preview completion_delta chunks here when useful.
    _ = chunk
}
value, ok := stream.Value()
if !ok {
    panic("completion stream ended without a typed value")
}
fmt.Println(value.Name)
```

Typed completion helpers are intentionally strict:

- Unary helpers accept unary requests only.
- Completion names are validated at the DSL boundary: 1-64 ASCII characters,
  letters/digits/`_`/`-` only, and must start with a letter or digit.
- Unary and streaming helpers reject tool-enabled requests and caller-supplied `StructuredOutput`.
- Streaming providers may emit `completion_delta*` previews plus exactly one
  final `completion`, or reject the request explicitly.
- The typed wrapper releases `Value()` only after clean end-of-stream and full
  validation. There is no public decoder that accepts an unchecked chunk.
- Completion streams use their generated typed wrapper directly; planner
  streaming helpers are for assistant transcript text and tool calls.
- Providers that do not implement structured output surface `model.ErrStructuredOutputUnsupported`. The OpenAI, Anthropic, and AWS Bedrock Responses (unary `text.format` `json_schema`) adapters support structured output.
- When a provider stops at the output-token limit and the structured result is
  missing or invalid, the model client classifies the failure as `output_limited`.
  A complete result that passes validation remains usable and its response
  retains `OutputLimited: true`.
- Generated schemas are canonical and provider-neutral; provider adapters may normalize them to a supported subset, but must fail explicitly when they cannot preserve the declared contract.

---

## Client-Only vs Worker

Two roles use the runtime:

- **Client-only** (submit runs): Constructs a runtime with a client-capable engine and does not register agents. Use the generated `<agent>.NewClient(rt)`, which carries the generated `AgentDefinition` shared with remote workers.
- **Worker** (execute runs): Constructs a runtime with a worker-capable engine, registers toolsets and agents, then seals registration so polling starts only after the local runtime registry is complete.

Each generated `AgentDefinition` is the complete, fixed contract for one agent.
It owns the workflow name, default task queue, generated tool contracts,
required labels, completion policy, and definitions of every reachable child
agent. Callers use it to validate and route work before the engine accepts a
workflow; workers use the same value when registering that workflow. An
individual start may select another task queue with `WithTaskQueue`, but
handwritten registrations must not define a second route or child-agent graph.

### Client-Only Example

```go
rt := runtime.New(runtimeStore, runtime.WithEngine(temporalClient)) // engine client

// The host session service has already created "s1".
// No agent registration is needed in a caller-only process.
client := chat.NewClient(rt)
out, err := client.Run(ctx, "s1", msgs)
```

### Sessionless One-Shot Runs

Use `StartOneShot` and `OneShotRun` when you want durable work that is not attached to an existing session.

- `Start` / `Run` are sessionful: they require a concrete `SessionID`, participate in session lifecycle, and emit session-scoped stream events.
- `StartOneShot` / `OneShotRun` are sessionless: they take no `SessionID`, do not create one, and store normal run metadata and records for introspection by `RunID`.
- `StartOneShot` returns an `engine.WorkflowHandle` immediately. `OneShotRun` is the blocking convenience wrapper that calls `handle.Wait(ctx)` for you.

```go
client := chat.NewClient(rt)

handle, err := client.StartOneShot(ctx, msgs,
    runtime.WithRunID("run-123"),
    runtime.WithLabels(map[string]string{"tenant": "acme"}),
)
if err != nil {
    panic(err)
}

out, err := handle.Wait(ctx)
if err != nil {
    panic(err)
}

fmt.Println(out.RunID)
```

The lower-level `Runtime.RunOneShot` stores the run before it calls application
code. After the callback returns, it records prompt renders and the terminal
result even when the callback canceled its context. Temporary storage failures
retry the prepared records without invoking the callback again.

### Worker Example

```go
eng, err := temporal.NewWorker(temporal.Options{
    ClientOptions: &client.Options{HostPort: "temporal:7233", Namespace: "default"},
    WorkerOptions: temporal.WorkerOptions{TaskQueue: "orchestrator.chat"},
})
if err != nil {
    panic(err)
}
defer eng.Close()

rt := runtime.New(runtimeStore, runtime.WithEngine(eng))
if err := chat.RegisterUsedToolsets(ctx, rt /* executors... */); err != nil {
    panic(err)
}
if err := chat.RegisterChatAgent(ctx, rt, chat.ChatAgentConfig{Planner: myPlanner}); err != nil {
    panic(err)
}
if err := rt.Seal(ctx); err != nil {
    panic(err)
}
```

When a process shares its Temporal worker engine with native application
workflows or activities, register them on the worker before `rt.Seal(ctx)`
using `eng.RegisterNativeWorkflow`, `eng.RegisterNativeActivity`, and inspect
registered queues with `eng.RegisteredTaskQueues()`.

---

## Plan → Execute → Resume Loop

1. The engine accepts a workflow for the agent (in-memory or Temporal).
2. The workflow's first activity records the run identity and first permanent
   record through `StartRootRun`, `StartChildRun`, `StartOneShotRun`, or
   `StartOneShotChildRun`. Every accepted workflow stores `RunStarted`. A
   sessionful run proceeds only when its session is active; when the session has
   ended, the store follows `RunStarted` with a canceled `RunCompleted` and the
   workflow does no planner or tool work.
   [Memory & Sessions](../memory-sessions/#cancellation-provenance) defines the
   three valid ways cancellation reasons and intent records are stored.
3. The runtime calls your planner's `PlanStart` with the saved conversation in
   `Messages` and a `run.Context` containing `RunID`, `SessionID`, `TurnID`, labels, and policy
   caps.
4. It schedules tool calls returned by the planner (planner passes canonical JSON payloads; the runtime handles encoding/decoding using generated codecs). A single `PlanResult` may combine provider-selected model tool calls with deterministic planner-authored tool calls in the same batch.
5. It calls `PlanResume` with the surviving planner-visible tool results.
   Budgeted tools are visible by default. A failed bookkeeping tool schedules
   another planner turn according to `ToolFailure.Recovery.Action`: correction,
   replanning without that tool, or finalization. The loop repeats until the
   planner returns a final response, a final tool result, or a successful
   `TerminalRun` tool completes the run. If caps or deadlines force
   finalization, the planner may close through terminal bookkeeping tools
   instead of prose. As execution progresses, the run advances through
   `run.Phase` values (`prompted`, `planning`, `executing_tools`,
   `synthesizing`, terminal phases).
6. The runtime store saves immutable records as the run changes. Hooks and
   stream subscribers emit planner thoughts, tool start/update/end, awaits,
   usage, workflow, and agent-run links. An optional memory store persists
   transcript entries.

---

## Run Phases

As a run progresses through the plan/execute/resume loop, it transitions through a series of lifecycle phases. These phases provide fine-grained visibility into where a run is in its execution, enabling UIs to show high-level progress indicators.

### Phase Values

| Phase | Description |
| --- | --- |
| `prompted` | Input has been received and the run is about to begin planning |
| `planning` | The planner is deciding whether and how to call tools or answer directly |
| `executing_tools` | Tools (including nested agents) are currently executing |
| `synthesizing` | The planner is synthesizing a final answer without scheduling additional tools |
| `completed` | The run has completed successfully |
| `failed` | The run has failed |
| `canceled` | The run was canceled |

### Phase Transitions

A typical successful run follows this progression:

```
prompted → planning → executing_tools → planning → synthesizing → completed
                          ↑__________________|
                          (loop while tools needed)
```

The runtime emits `RunPhaseChanged` hook events for **non-terminal** phases (e.g., `planning`, `executing_tools`, `synthesizing`) so stream subscribers can track progress in real time.

### Phase vs Status

Phases are distinct from `run.Status`:

- **Status** (`running`, `suspended`, `completed`, `failed`, `canceled`) is the coarse-grained lifecycle state stored in durable run metadata. There is no pre-admission `pending` state
- **Phase** provides finer-grained visibility into the execution loop, intended for streaming/UX surfaces

### Lifecycle events: phase changes vs terminal completion

The runtime emits:

- **`RunPhaseChanged`** for non-terminal phase transitions.
- **`RunCompleted`** once per run for terminal lifecycle (success / failed / canceled).

Stream subscribers translate both into `workflow` stream events (`stream.WorkflowPayload`):

- **Non-terminal updates** (from `RunPhaseChanged`): `phase` only.
- **Terminal update** (from `RunCompleted`): `status` + terminal `phase`, plus structured error fields on failures.

**Terminal status mapping**

- `status="success"` → `phase="completed"`
- `status="failed"` → `phase="failed"`
- `status="canceled"` → `phase="canceled"`

**Cancellation is not an error**

For `status="canceled"`, the stream payload **must not** include a user-facing `error`. Consumers should treat cancellation as a terminal, non-error end state.

**Failures are structured**

For `status="failed"`, the stream payload includes:

- `error_kind`: stable classifier for UX/decisioning (provider kinds like `rate_limited`, `unavailable`, or runtime kinds like `timeout`/`internal`)
- `retryable`: whether retrying may succeed without changing input
- `error`: **user-safe** message suitable for direct display
- `debug_error`: diagnostic error text; the application decides who may see it

**Terminal identity**

`RunCompleted` carries `Labels`: the run-scoped labels provided when the run
started (`RunInput.Labels`, set via `runtime.WithLabels(...)`), nil when the run
had none. Completion subscribers can attribute the terminal outcome — success,
failed, or canceled — without maintaining their own run-ID-to-identity map. The
same labels are exposed on `run.Snapshot.Labels` for polling readers, replayed
from the durable `RunStarted` record, so run identity survives process restarts
on both engines. Labels merged by policy decisions mid-run are not included;
they remain observable via `PolicyDecision` events.

---

## Error Diagnostics

Goa-AI preserves complete valid UTF-8 diagnostic messages and typed provider
error text without per-field length cutoffs. Applications own disclosure:
they choose what their instrumentation stores and who can read or display it.
Planner and Temporal activity spans receive the original error before workflow
transport or error conversion. Workflow replay does not re-emit those activity
diagnostics. Display summaries, failure classification, retryability, and
model recovery behavior remain unchanged; diagnostic text is not model
correction guidance.

### Local model-request rejections

Use `model.NewRequestValidationError(cause)` only when application-side
validation rejects a model request before a provider accepts it. A remote model
adapter can restore this type from its service's explicit request-validation
error. The cause is required: `Unwrap()` exposes the original error and `Error()`
returns its complete diagnostic. This type carries no provider name, HTTP
status, retry setting, or recovery instruction.

Do not use it for network, observer, cancellation, or provider failures.
Existing validators and adapters keep their behavior unless their owner
explicitly marks a local request rejection. Genuine provider rejections still
use `model.ProviderError`; invalid model or planner output keeps its separate
output-validation contract.

The run ends with kind `model_request`, `Retryable: false`, and no provider,
operation, provider code, or HTTP status. Its default summary is “The AI request
could not be prepared.” Applications can override `hooks.PublicErrorModelRequest`
at process startup; `DebugMessage` keeps the complete diagnostic. Tool execution
and nested agents do not turn this error into a retry or an extra model call for
correction. Text already published by an earlier model call in the same planner
activity is preserved before the run ends. A directly returned custom Temporal
`ApplicationError` retains the application's existing classification and retry
policy; this type does not override that explicit outer error.

Temporal saves the error as `goa_ai.request_validation_error`, with
`NonRetryable: true` and the complete valid diagnostic in its message, without
details or a cause object. Readers reject a saved value that is retryable,
contains details or a cause, or has invalid UTF-8. Existing diagnostic encoding
and external failure-size limits still apply; there is no new text limit.
Previously saved provider, output, generic, and cancellation failures are not
reinterpreted.

Upgrade workers before adapters start producing this type. Older workers cannot
read its saved classification and must not process histories containing it,
including during rollback. Route those histories only to upgraded workers.
There is no database migration, generated API change, or compatibility mode,
and upgrading does not relabel earlier saved failures.

### Saved error formats

New `OutputContractFailure`, `ModelOutputRejected`, and `PlannerOutputRejected`
records use `ReasonVersion="goa_ai.rejection_reason.v2"`. `Reason` retains the
exact selected cause text, identified by `ReasonSHA256` and `ReasonSize`.
Valid text has an empty `ReasonOmitted`; invalid UTF-8 produces an empty
`Reason` and `ReasonOmitted="invalid_utf8"`. New records do not use
`size_limit` to omit a long reason.

New provider, generic, output-contract, and invalid-reserved Temporal failures
use these four private application types:

- `goa_ai.provider_error.v3`
- `goa_ai.generic_error.v3`
- `goa_ai.output_contract_error.v3`
- `goa_ai.invalid_reserved_error.v3`

The type selects the saved details format. Provider and generic details retain
their owned text as plain strings, separately from the outer diagnostic
message. Invalid UTF-8 becomes an explicit unavailable-text notice with the
original hash and byte count, not silent replacement characters. These formats
do not serialize arbitrary Go causes, SDK error objects, or custom application
details. Exact valid text is not a promise to store arbitrary bytes.

### Transport and application limits

The existing whole workflow argument/result limit still applies to the
complete encoded value, including accompanying fields. A planner result that
does not fit returns an explicit transport-budget failure; it does not persist
the oversized diagnostic by silently shortening it.

Native Temporal failure objects use a separate SDK failure converter, not the
workflow argument/result admission path. Goa-AI adds no native failure-size
cap or preflight check. An application's configured `FailureConverter`,
including its rejection behavior, remains application-owned.

Temporal request and history limits can reject large failures; pending
activity retry state may retain a server-shortened failure. Instrumentation
also has sampling, exporter, and backend limits. Preserving text in the
framework does not guarantee unlimited storage, delivery, or recovery of text
that was previously omitted.

### Worker upgrades and saved histories

New readers retain the existing behavior for versionless and v1 rejection
records and historical Temporal types with v1/v2 details. Decoding and replay
do not rewrite those records, change their published bytes, or restore missing
text. Old omission and validation rules still apply to the old formats.

Already stored terminal failures retain their original bytes. A workflow that
reads old rejection metadata but closes for the first time after the upgrade
writes the current terminal failure type. Successful replay does not prove
that old and new terminal failure commands have identical encoded details.

Upgrade validating hook consumers and workflow/activity workers before they
receive the new formats. Do not mix new writers with incompatible old readers
on the same task queues; use the application's verified worker-version routing
or drain-and-replacement procedure. Rollback must retain readers that
understand every format already written. Keep historical decoders while
supported run records or workflow histories still require them; replacing
workers alone does not remove that requirement.

## Policies, Caps, and Labels

### Design-Time RunPolicy

At design time, you configure per-agent policies with `RunPolicy`:

```go
Agent("chat", "Conversational runner", func() {
    RunPolicy(func() {
        DefaultCaps(
            MaxToolCalls(8),
            MaxRecoveryTurns(3),
        )
        TimeBudget("2m")
        InterruptsAllowed(true)
    })
})
```

This becomes a `runtime.RunPolicy` attached to the agent's registration:

- **Caps**: `MaxToolCalls` is the total budgeted tool calls per run. `MaxRecoveryTurns` limits replacement planner calls after rejected tool or model output. Successful budgeted work starts a fresh recovery allowance unless a `finish` failure remains active; successful pages never reset that failure's allowance. Tools declared `Bookkeeping()` consume neither budget. Model-authored batches stay atomic: bookkeeping calls add zero cost, but the runtime never removes individual calls to make a mixed batch fit. Successful bookkeeping results stay out of compact future `ToolOutputs`.
- **Time budget**: `TimeBudget` – wall-clock budget for the run. `FinalizerGrace` (runtime-only) – optional reserved window for finalization.
- **Interrupts**: `InterruptsAllowed` – opt-in for pause/resume.
- **Missing fields behavior**: `OnMissingFields` – governs what happens when validation indicates missing fields.
- **Terminal tools**: Tools declared `TerminalRun()` automatically become bookkeeping and complete the run once they succeed—no follow-up `PlanResume` turn is scheduled. A terminal commit can therefore be admitted with no retrieval budget remaining. During deadline or cap finalization, the runtime admits only terminal bookkeeping calls, executes them inside the remaining hard-deadline window, and closes the run only if every terminal side effect succeeds. Before execution, the runtime writes the exact `planner.TerminationReason` to `runtime.FinalizationReasonLabel` (`goa-ai.finalization_reason`). Run labels, policy labels, planner output, and model output cannot choose or replace this value. Ordinary calls do not receive it.

  Consumers of fixed-limit or planner-authored terminal calls, including `tool_failure`, use `runtime.FinalizationReasonLabel`. Deploy a change to this execution contract across consumers and runtime workers together.

### Runtime Policy Overrides

In some environments you may want to tighten or relax policies without changing the design. The `rt.OverridePolicy` API allows process-local policy adjustments:

```go
err := rt.OverridePolicy(chat.AgentID, runtime.RunPolicy{
    MaxToolCalls:      3,
    MaxRecoveryTurns:  1,
    InterruptsAllowed: true,
})
```

**Scope**: Overrides are local to the current runtime instance and affect only subsequent runs. They do not persist across process restarts or propagate to other workers.

**Overridable Fields**:

| Field | Description |
| --- | --- |
| `MaxToolCalls` | Maximum total tool calls per run |
| `MaxRecoveryTurns` | Replacement planner calls after rejected tool or model output |
| `TimeBudget` | Wall-clock budget for the run |
| `FinalizerGrace` | Reserved window for finalization |
| `InterruptsAllowed` | Enable pause/resume capability |

Only non-zero fields are applied (and `InterruptsAllowed` when `true`). This allows selective overrides without affecting other policy settings.

`MaxRecoveryTurns` counts only replacement attempts. If the allowance is
exhausted, the runtime may make one separate finalization call so the run can
return or persist a terminal outcome.

### Recovering a Rejected Model Answer

A planner that rejects one completed model answer can return
`planner.NewRecoverableModelOutputError`. The error includes the rejected
`FinalResponse` and clear correction text. The workflow records the rejected
answer and its token usage, then spends one recovery turn on a replacement
answer with tools disabled. Ordinary `OutputContractError` values remain
terminal because they do not promise that another model call can correct the
output.

**Use Cases**:
- Temporary backoffs during provider throttling
- A/B testing different policy configurations
- Development/debugging with relaxed constraints
- Per-tenant policy customization at runtime

### Labels and Policy Engines

Goa-AI integrates with pluggable policy engines via `policy.Engine`. Policies
receive tool metadata (IDs, tags), run context (SessionID, TurnID, labels), and
the structured `ToolFailure` after failed execution.

Labels flow into:
- `run.Context.Labels` – available to planners during a run
- tool activity input (`api.ToolInput.Labels`) – cloned into dispatched tool
  executions so activities observe the same run-scoped metadata; terminal
  finalization calls also receive the runtime-owned reason under
  `runtime.FinalizationReasonLabel`
- runtime records that cannot change after insertion (`storage.Store`) – persisted with lifecycle changes for audit/search/dashboards (where indexed)
- terminal completion and snapshots – the start labels come back out at the end of the run on `hooks.RunCompletedEvent.Labels` and `run.Snapshot.Labels`, so completion hooks and `GetRunSnapshot` readers recover run identity without out-of-band tracking

### Per-Run Tool Filtering

Design-time tags and runtime options let callers narrow the tool surface before
planner prompting and again before execution:

```go
out, err := client.Run(ctx, "session-1", messages,
    runtime.WithAllowedTags([]string{"read", "safe"}),
    runtime.WithDeniedTags([]string{"destructive"}),
    runtime.WithTagPolicyClauses([]runtime.TagPolicyClause{
        {AllowedAny: []string{"docs", "search"}},
        {DeniedAny: []string{"external"}},
    }),
)
```

Use `WithRestrictToTool` when a repair flow should expose exactly one tool:

```go
out, err := client.Run(ctx, "session-1", messages,
    runtime.WithRestrictToTool(searchspecs.Search),
)
```

This is a run-wide caller policy. Tool failures use a separate contract:
`ToolFailure.Recovery.Action` selects correction, replanning, or finishing and the
runtime enforces the resulting tool catalog on the next planner turn.

### Text-only execution

Use `runtime.WithTextOnly(true)` when a caller can receive ordinary assistant
messages and domain data but cannot handle interactive UI. Normal `Start` and
`Run` calls accept this option. A host can also invoke an authorized, selected
Agent operation without creating a conversation:

```go
handle, err := rt.StartOneShotOperation(
    ctx, "inspect-active-records", operation, arguments, nil, nil,
    runtime.WithTextOnly(true),
)
if err != nil {
    return err
}
output, err := handle.Wait(ctx)
```

Here `operation` is the complete generated Agent operation declaration and
`arguments` is JSON matching its generated text-only model argument schema,
without rendering controls. The final `nil` is the required engine memo map.

`StartOperation` uses an existing host-owned session; `StartOneShotOperation`
creates no session. Registered Agent or service tools use `StartToolOperation`
or `StartOneShotToolOperation` with the selected `ResolvedToolset` and
`RegisteredInvocation`. These four methods accept optional `RunOption` arguments
after `memo`, but **only `WithTextOnly` is supported**. Every other option is
rejected before submission, without changing identity, history, provider policy,
or routing. The matching `EnsureOperationCompletion`,
`EnsureOneShotOperationCompletion`, `EnsureToolOperationCompletion`, and
`EnsureOneShotToolOperationCompletion` methods accept the same option and require
the restriction used at start.

The generated text-only contract omits optional rendering controls and UI
guidance; execution receives disabled controls. Structured JSON domain results
and provider task polling remain supported. Tools requiring UI or confirmation,
UI output, and requests for host input are rejected. The restriction applies if
either the caller or provider configuration enables it; neither can disable the
other's restriction. Saved work and child runs retain it, while the provider
keeps ownership of tag rules and execution budgets. Without the option, the
caller adds no restriction; provider configuration still applies.

Upgrade submitters and selected operation workers before enabling this option;
older workers reject the new caller policy. No schema regeneration or
stored-data migration is required.

---

## Tool Execution

- **Native toolsets**: You write implementations; runtime handles decoding typed args using generated codecs
- **Agent-as-tool**: Generated agent-tool toolsets run provider agents as child runs (inline from the planner's perspective) and adapt their `RunOutput` into a `planner.ToolResult` with a `RunLink` handle back to the child run
- **MCP toolsets**: Runtime forwards canonical JSON to generated callers; callers handle transport

### Tool payload defaults

Tool payload decoding follows Goa’s **decode-body → transform** pattern and applies Goa-style defaults deterministically for tool payloads.

See **[Tool Payload Defaults](tool-payload-defaults/)** for the contract and codegen invariants.

### Bounded tool results

Tools that return partial views of larger datasets should declare `BoundedResult(...)`
in the DSL. The runtime contract for those tools is:

- generated `tools.ToolSpec.Bounds` declares the canonical bounded-result schema
- successful executions must populate `planner.ToolResult.Bounds`
- the runtime projects provider-owned bounds into emitted `tool_result` JSON, result-hint
  template data under `.Bounds`, hook payloads, and stream events
- for paged tools, provider code sets `Bounds.NextCursor` to the opaque
  next-page cursor

`tools.ToolSpec.Bounds` uses model-facing JSON names. A DSL declaration may
refer to lower-camel Goa attributes such as `NextCursor("nextCursor")`, but
generated specs, schemas, runtime projection, and result codecs use
`next_cursor`.

Canonical projected fields:

- `returned` (required)
- `truncated` (required)
- `total` (optional)
- `refinement_hint` (optional)
- `next_cursor` (optional, when declared via `NextCursor(...)` and exposed by a
  self-paging `Cursor` contract)

`planner.ToolResult.Bounds` remains the single machine-readable provider contract.
Authored Go result types stay semantic and domain-specific; they do not need to
duplicate the canonical bounded fields just so models can see them.

`ContinueWith("continue_tool", "cursor")` declares mechanical continuation as
a separate action. The runtime advertises that action only when result history
contains exactly one live successful chain head with another cursor. Exact
cursor lineage advances sequential pages. Parallel source invocations remain
valid, but multiple live heads make the no-argument action unavailable because
the contract exposes no result-chain selector. Its model-facing schema is an
empty object; when the model chooses the action with `{}`, the runtime binds the
cursor and any retained canonical query fields before execution.

`Cursor("cursor")` on a self-paging tool is the open contract: the runtime
projects `Bounds.NextCursor` into `next_cursor`, and the model repeats the
unchanged query arguments with that opaque cursor. Use it when pagination
itself requires a model-visible choice rather than mechanical continuation.

Generated result codecs accept the same canonical bounded fields projected by
the runtime and reject unknown fields outside the semantic result plus those
runtime-owned fields. This keeps method results, tool results, and transcript
JSON aligned without handwritten schema walking.

For method-backed `BindTo` tools, the bound service method result still needs to
carry the canonical bounded fields so the generated executor can build
`planner.ToolResult.Bounds` before projection. Explicit tool-facing `Return(...)`
shapes must not duplicate those canonical fields. Within the bound method
result, only `returned` and `truncated` may be required; `total`,
`refinement_hint`, and `next_cursor` remain optional and are omitted from emitted
JSON whenever runtime bounds omit them.

When a service boundary must assemble canonical result JSON outside
`ExecuteToolActivity`, use `runtime.EncodeCanonicalToolResult(...)` rather than
calling the generated result codec and bounded-result projection helpers
separately.

---

## Prompt Runtime Contracts

Prompt management is runtime-native and versioned:

- `runtime.PromptRegistry` stores immutable baseline `prompt.PromptSpec` registrations.
- `runtime.WithPromptStore(prompt.Store)` enables scoped overrides. An override applies when its session
  ID (if set) and every one of its labels match the request. A session override beats one without a
  session, then more labels beat fewer, then the newer override wins. See
  [Prompt management](../prompt-management/#concepts) and its
  [version prerequisite](../prompt-management/#version-prerequisite).
- Planners call `PlannerContext.RenderPrompt(ctx, id, data)` to resolve and render prompt content.
- Rendered content lists every prompt version it used in `content.Refs`, including prompts composed
  with `{{ render "<prompt-id>" . }}`. Put that list on the `model.Request` that uses the text.

```go
content, err := input.Agent.RenderPrompt(ctx, "assistant.system", map[string]any{
    "AssistantName": "Ops Assistant",
})
if err != nil {
    return nil, err
}

system := &model.Message{
    Role:  model.ConversationRoleSystem,
    Parts: []model.Part{model.TextPart{Text: content.Text}},
}
resp, err := modelClient.Complete(ctx, &model.Request{
    Messages:   append([]*model.Message{system}, input.Messages...),
    PromptRefs: content.Refs,
})
```

`PromptRefs` record which rendered prompt versions influenced a model request;
they are not provider wire payload fields. The runtime derives a run's effective
prompt references by walking `prompt_rendered` and parent/child link records,
which cannot change after insertion. The store does not maintain a separate
prompt-reference list that could disagree with those records.

Rendering itself never writes runtime storage. Every path uses
`prompt.RenderRecorder` to create the same `prompt.RenderEvent` with the
resolved prompt ID, version, and scope:

- application code that renders initial messages passes `recorder.Events()`
  through `runtime.WithRenderedPrompts` with those messages;
- planner activities return their recorded events with the planner result;
- child-agent prompt preparation runs in an activity and returns its rendered
  text and events in the child input;
- `RunOneShot` records renders performed by its callback.

The workflow stores each accepted event as the same `PromptRendered` record.
The initial path is not a different rendering rule; it only delivers an event
that was created before workflow start. Child preparation runs in an activity
so Temporal replay reuses the text and events already in workflow history
instead of reading a newer prompt from storage.
`RenderRecorder.Events` returns completed renders in stable prompt ID, version,
session, and scope order. Concurrent completion order therefore cannot change
the exact workflow start request.

---

## Memory, Streaming, Telemetry

- **Hook bus** publishes structured hook events for the full agent lifecycle: run start/completion, phase changes, `prompt_rendered`, tool scheduling/results/updates, planner notes and thinking blocks, awaits, `ToolFailure` recovery directives, and agent-as-tool links.

- **Memory stores** (`memory.Store`) subscribe and append durable memory events (user/assistant messages, tool calls, tool results, planner notes, thinking) per `(agentID, RunID)`.

- **The runtime store** (`storage.Store`) appends records that cannot change after insertion for each `RunID`, for audit/debug UIs and run introspection. Lifecycle methods store their status, checkpoint, or cancellation change with the matching record in one operation.

- **Stream sinks** (`stream.Sink`, for example Pulse or custom SSE/WebSocket) receive typed `stream.Event` values produced by the `stream.Subscriber`. A `StreamProfile` controls which event kinds are emitted.

  The durable transcript preserves each selected provider response exactly.
  When an assistant message contains a tool call, its text stays in that
  transcript for provider replay but is not emitted as a user-facing assistant
  answer. Tool and await events present the nonterminal step. Only assistant
  messages without tool calls produce committed assistant-text events.

- **Telemetry**: OTEL-aware logging, metrics, and tracing instrument workflows and activities end to end.

### Tool Call Display Hints (DisplayHint)

Tool calls may carry a user-facing `DisplayHint` (for example for UIs).

Contract:

- Hook constructors do not render hints. Tool call scheduled events default to `DisplayHint==""`.
- The runtime enriches and persists a durable default call hint at publish time from the typed template when
  payload decoding succeeds.
- Tool registration requires a non-empty metadata title. When typed decoding fails or no template is
  registered, the runtime uses that title as the display hint. Malformed payloads still fail at the tool
  boundary; the metadata title only keeps the attempted work renderable. Hints are never rendered against raw
  JSON bytes.
- If a producer explicitly sets `DisplayHint` (non-empty) before publishing the hook event, the runtime treats
  it as authoritative and does not overwrite it.
- For per-consumer wording changes, configure `runtime.WithHintOverrides` on the runtime. Overrides take
  precedence over DSL-authored templates for streamed `tool_start` events.

### Consuming a Session Stream (Pulse)

In production, the common pattern is:

- publish runtime stream events to Pulse (Redis Streams) using a `stream.Sink`
- subscribe on the trusted host to the **session stream** (`session/<session_id>`)
- stop streaming a run when you observe `type=="run_stream_end"` for the active run ID

The runtime uses the profile to select events from its `stream.Subscriber`.
`RuntimeHostProfile` includes live thinking and exact provider messages for a
trusted host. Define a public event shape and copy only permitted fields
into it before exposing events to browsers.

```go
import (
    "context"
    "errors"

    pulsestream "goa.design/goa-ai/features/stream/pulse"
    "goa.design/goa-ai/runtime/agent/runtime"
    "goa.design/goa-ai/runtime/agent/stream"
)

streams, err := pulsestream.NewRuntimeStreams(pulsestream.RuntimeStreamsOptions{
    Client: pulseClient,
})
if err != nil {
    return err
}
rt := runtime.New(
    runtimeStore,
    runtime.WithEngine(eng),
    runtime.WithStream(streams.Sink(), stream.RuntimeHostProfile()),
)

sub, err := streams.NewSubscriber(pulsestream.SubscriberOptions{SinkName: "host"})
if err != nil {
    return err
}
streamCtx, stop := context.WithCancel(ctx)
defer stop()

events, errs, cancel, err := sub.Subscribe(streamCtx, "session/session-123")
if err != nil {
    return err
}
defer cancel()

activeRunID := "run-123"
var streamErr error
for events != nil || errs != nil {
    select {
    case evt, ok := <-events:
        if !ok {
            events = nil
            continue
        }
        if streamCtx.Err() != nil || evt.RunID() != activeRunID {
            continue
        }
        if evt.Type() == stream.EventRunStreamEnd {
            stop()
            continue
        }
        // Project authorized fields into the public event contract here.
    case err, ok := <-errs:
        if !ok {
            errs = nil
            continue
        }
        if err != nil {
            streamErr = errors.Join(streamErr, err)
            stop()
        }
    }
}
return streamErr
```

---

## Engine Abstraction

- **In-memory**: Fast dev loop, no external deps
- **Temporal**: Durable execution, replay, activity retries, signals, workers; adapters wire activities and context propagation

Goa-AI agent workflows are single-attempt. The runtime retries individual
activities when their contracts allow it, but it never restarts an entire agent
workflow after failure. A whole-workflow retry could repeat tool side effects or
conflict with the final lifecycle record already saved by the first attempt.

Custom engines use `engine/contract.NormalizeRootRequest` and
`NormalizeChildRequest` to validate and privately retain accepted requests.
Before every initial or retry attempt, they call `CopyRunInput` so the workflow
handler receives a fresh input. After success they retain one private
`CopyRunOutput` result and copy it again for every wait, query, or other
caller-facing read. Goa-AI also converts search fields to values that every
supported engine can store and computes the identity used to recognize an exact
retry. Each engine adapter still translates and submits those values through
its own backend.

### Semantic timing vs Temporal liveness

Goa-AI keeps the public runtime contract engine-agnostic:

- `RunPolicy.Timing.Plan` and `RunPolicy.Timing.Tools` are semantic attempt budgets
- `runtime.WithTiming(...)` overrides those semantic budgets for a run
- Generated clients use the agent's default task queue. Pass
  `runtime.WithTaskQueue("orchestrator.chat")` to one `Start` or `Run` call when
  that run must use a different queue

If you use the Temporal adapter and need queue-wait or liveness tuning, configure
it on the Temporal engine itself:

```go
eng, err := temporal.NewWorker(temporal.Options{
    ClientOptions: &client.Options{
        HostPort:  "temporal:7233",
        Namespace: "default",
    },
    WorkerOptions: temporal.WorkerOptions{
        TaskQueue: "orchestrator.chat",
    },
    ActivityDefaults: temporal.ActivityDefaults{
        Planner: temporal.ActivityTimeoutDefaults{
            QueueWaitTimeout: 30 * time.Second,
            LivenessTimeout:  20 * time.Second,
        },
        Tool: temporal.ActivityTimeoutDefaults{
            QueueWaitTimeout: 2 * time.Minute,
            LivenessTimeout:  20 * time.Second,
        },
    },
})
if err != nil {
    panic(err)
}
```

This split keeps workflow mechanics behind the Temporal boundary while the
generic runtime stays honest across both Temporal and the in-memory engine.

### Storage and completion adapter contracts

The runtime registers one typed activity named `runtime.store`. Every
`StorageActivityCommand` sets exactly one of `Append`, `RootStart`,
`ChildStart`, `OneShotStart`, `OneShotChildStart`, `Cancellation`, `Suspension`,
or `Terminal`.
The returned `StorageActivityResult` sets exactly the matching field and no
other field. Custom stores return `storage.ContractError` when repeating the
same command cannot succeed. Temporary database and network failures remain
ordinary errors and can retry. `runtime.WithStorageActivityTimeout` sets the
activity's Start-to-Close timeout and requires a value greater than zero.

`Engine.QueryRunCompletion` returns the current run `Status`. Once the run is
closed, the same result also contains its stable `CompletedAt` time and final
`Output` or `WorkflowError`. `EnsureRunCompletion` uses `CompletedAt` as the
record timestamp, so every retry submits the same value. The method's separate
error means the engine could not retrieve those facts. There is no separate
status query.

Child prompt preparation returns exactly one `Success` or `Failure`. Success
contains only the messages and rendered prompt facts. The workflow derives the
child run, session, parent, tool, and label identity from the original recorded
tool call. The in-memory engine copies and bounds the input and output and
applies the same retry policy as Temporal.

---

## Run Contracts

- `SessionID` is required for sessionful starts. `Start` and `Run` fail fast when `SessionID` is empty or whitespace
- `StartOneShot` and `OneShotRun` are explicitly sessionless. They do not require or create a session and do not emit session-scoped stream events
- The host creates sessionful sessions before submitting work. Agent runtimes do not create, end, or delete sessions
- The workflow engine accepts a root workflow before its first activity records the run. The runtime creates no `pending` row before engine admission
- Repeating a start with the same run ID and the exact same submitted request
  returns the accepted workflow while the engine can still query that workflow
  history. Reusing the ID with different input is rejected. After the engine's
  history-retention window expires, Goa-AI no longer promises exact-ID lookup;
  a product that needs permanent command identity must store it in its own
  service
- Every accepted workflow has one `RunStarted` record. An ended session does not
  erase that accepted start; it adds a canceled `RunCompleted` immediately
  afterward
- Root, child, sessionless root, and sessionless child starts are separate
  storage calls. Child starts store the parent link with the child start;
  sessionless starts store full run metadata without a session
- Temporal terminates a child workflow if its parent workflow closes first
- New children require a running parent. `StartChildRun` and
  `StartOneShotChildRun` each store the parent link and child start together.
  An exact retry of an accepted start remains valid after the parent stops,
  while a changed retry or a new child is rejected
- Stored cancellation intent and suspension closure keep their first reason.
  See [saved suspension resolution](../memory-sessions/#suspension-resolution)
  for conflicts, already closed roots, and admitted successors.
- Suspension and terminal changes store the new status with the matching record,
  which cannot later be changed
- Durable `RunStarted`, `RunSuspended`, `RunCompleted`, and `ChildRunLinked`
  payloads must contain exactly one matching JSON value. Unknown fields and
  trailing JSON values are rejected
- Agents must be registered before the first run. The runtime rejects registration after the first run submission with `ErrRegistrationClosed` to keep engine workers deterministic
- Tool executors receive explicit per-call metadata (`ToolCallMeta`) rather than fishing values from `context.Context`. Its labels contain cloned run and policy labels plus `runtime.FinalizationReasonLabel` only when that call is executing terminal finalization
- Do not rely on implicit fallbacks; all domain identifiers (run, session, turn, correlation) must be passed explicitly

### Ensuring a final record and its delivery {#ensuring-a-final-record-and-its-delivery}

Normal workflows retry suspension and terminal writes until the runtime store
accepts them. A host can use two explicit commands after engine history closes:

- `Runtime.EnsureRunCompletion(ctx, runID)` stores a missing suspension or
  terminal result for a run that is still active in storage. If the run is
  already closed, or another final result wins while the command runs, it
  validates and delivers the exact stored result instead.
- `Runtime.EnsureChildRunLink(ctx, runID)` validates and delivers only a
  session-backed child's exact stored parent link. Hosts can call it in
  parent-first order before they deliver the final results of nested children.

`EnsureRunCompletion` delivers the parent link before a child's final event.
Stable event keys make repeated stream delivery safe, and an already stored
result does not produce another local lifecycle notification. Neither ensure
command changes the result that storage already accepted.

Both commands require `Runtime.WithStream` when the Session status used for
delivery is active. `EnsureChildRunLink` reads the current status through
`LoadSessionStatus`. `EnsureRunCompletion` instead uses the `SessionStatus`
returned with the final-record write or exact retry. A newly checked ended
Session keeps its stored records and suppresses delivery. If storage accepted
the event while the Session was active, that event remains due: ending the
Session while the same delivery call retries does not cancel it.

`EnsureRunCompletion` returns `ErrRunCompletionNotReady` when the engine still
reports a running workflow. It returns `ErrRunCompletionCorrupt` when engine
history or stored lifecycle data cannot form one valid result. An error loading
engine history is returned to the caller and is never stored as the workflow's
failure.

Run listing and snapshot methods are read-only and never call either command.
These commands add no database schema migration and do not change a public wire
format. They do change the Go source interface for custom stores, and existing
durable lifecycle records must match the strict typed JSON shapes documented in
[Memory & Sessions](../memory-sessions/#durable-event-json).

---

## External Input and Workflow Continuations

Saved suspensions have one permanent resolution. `CancelRun` can close a root
that retains no unfinished work without starting another workflow; saved Tasks,
children, and remote operations still use durable cleanup. See
[Memory & Sessions](../memory-sessions/#suspension-resolution) for race handling,
cancellation reasons, and the coordinated storage upgrade.

Each accepted user input starts one top-level workflow for that turn. The
workflow ends with either that turn's final result or an external-input
suspension. Nested agents still run as linked child workflows.

Clarifications, structured questions, external tool results, and confirmations
end the current workflow successfully. The returned `RunOutput.Suspension`
contains visible `Pending` requests and a private `Checkpoint`. The application
keeps the complete suspension in trusted server storage and sends only
`Suspension.Pending` to the UI or external system that must answer it. No
Temporal workflow remains open while a person is deciding.

Before the workflow completes, Goa-AI stores its private checkpoint under the
completed run ID. When the application must record acceptance of the answer in
its own storage, continuation has three explicit steps:

1. `PrepareContinuation` loads the saved checkpoint, validates the typed answer
   and the current generated `AgentDefinition`, and returns a `PreparedRun`
   containing an immutable copy of the complete successor request. It does not
   write runtime state or call the workflow engine.
2. The application calls `MarshalBinary` and atomically stores those bytes with
   its accepted answer.
3. Any process can load those bytes, call `ParsePreparedRun`, and pass the
   restored value to `StartPrepared`.

This lets concurrent requests compete for one application-owned obligation
without starting two workflows. If the engine response is uncertain, the
application retries the same prepared value; it does not prepare a replacement
with different fields.

```go
prepared, err := client.PrepareContinuation(
    ctx,
    "session-1",
    previous.RunID,
    "run-124",
    "turn-2",
    &api.PendingInputResponse{
        Clarification: &api.ClarificationAnswer{
            ID:     "clarify-device",
            Answer: "Device ID is ABC-123",
        },
    },
    runtime.WorkflowOptions{},
)
if err != nil {
    return err
}

preparedBytes, err := prepared.MarshalBinary()
if err != nil {
    return err
}
// This application-owned method uses one database transaction to accept the
// answer and store the prepared workflow ID with preparedBytes.
if err := workflowStarts.AcceptContinuation(ctx, previous.RunID, prepared.RunID(), preparedBytes); err != nil {
    return err
}

preparedBytes, err = workflowStarts.Load(ctx, "run-124")
if err != nil {
    return err
}
stored, err := runtime.ParsePreparedRun(preparedBytes)
if err != nil {
    return err
}
handle, err := client.StartPrepared(ctx, stored)
if err != nil {
    return err
}
next, err := handle.Wait(ctx)
```

When no application write is needed between validation and engine submission,
`Continue` is the convenience method that prepares, starts, and waits. In both
forms the runtime store keeps the authoritative checkpoint. The complete
suspension and prepared bytes may also contain that checkpoint and the complete
transcript, so keep them in trusted, access-controlled application storage and
never send them to an untrusted client. Goa-AI validates the checkpoint's
version and pending request, restores saved payloads through the current
generated codecs, and resumes planning.

The accepted suspension format is `goa-ai.run-suspension.v15`. It references saved
history while retaining active tool and recovery state. Earlier versions are rejected.
Follow the coordinated [upgrade and rollback
requirements](../provider-operations/#upgrade) before switching workers.

When an answer completes a model-authored tool call from the earlier workflow,
the new `tool_end` event has two distinct run identities:

- its normal run ID names the new workflow that received the answer; and
- `call_run_id` names the earlier workflow that emitted the matching
  `tool_start`.

Stream consumers must pair those events using `call_run_id` and the tool call
ID. They must not search previous runs or assume the call and result belong to
the same workflow. See [Transparent rollouts](../production/#transparent-rollouts)
for the worker and deployment requirements that preserve this boundary during
a release.

---

## Tool Confirmation

Goa-AI supports **runtime-enforced** confirmation gates for sensitive tools (writes, deletes, commands).

You can enable confirmation in two ways:

- **Design-time (common case):** declare `Confirmation(...)` inside the tool DSL. Codegen stores
  the policy in `tools.ToolSpec.Confirmation`.
- **Runtime (override/dynamic):** pass `runtime.WithToolConfirmation(...)` when constructing the runtime
  to require confirmation for additional tools or override design-time behavior.

At execution time, the workflow emits a confirmation request and completes with
a suspension. The accepted decision starts a new workflow. That continuation
executes the tool only when approved. When denied, the runtime synthesizes a
schema-compliant tool result so the transcript remains valid and the planner can
react deterministically.

### Confirmation protocol

At runtime, confirmation is implemented as a dedicated await/decision protocol:

- **Await payload** (streamed as `await_confirmation`):

  ```json
  {
    "id": "...",
    "title": "...",
    "prompt": "...",
  "tool_name": "facility.commands.change_setpoint",
    "tool_call_id": "toolcall-1",
    "payload": { "...": "canonical tool arguments (JSON)" }
  }
  ```

Contract:

- `payload` always contains the canonical JSON tool arguments for the pending call. If approved, those are the arguments the runtime executes.
- Confirmation overrides may customize the prompt and denied-result rendering, but they do not introduce a separate display-payload channel or change the meaning of `payload`.
- Products that need a richer confirmation UI should materialize it in the application layer from the canonical payload plus application-owned reads.

- **Continuation response**:

  ```go
  response := &api.PendingInputResponse{
      Confirmation: &api.ConfirmationDecision{
          ID:          "await-1",
          Approved:    true, // or false
          RequestedBy: "user:123",
          Labels:      map[string]string{"source": "front-ui"},
          Metadata:    map[string]any{"ticket_id": "INC-42"},
      },
  }
  ```

### Tool authorization events

When a decision is provided, the runtime emits a first-class authorization event:

- **Hook event**: `hooks.ToolAuthorization`
- **Stream event type**: `tool_authorization`

This event is the canonical “who/when/what” record for a confirmed tool call:

- `tool_name`, `tool_call_id`
- `approved` (true/false)
- `summary` (deterministic runtime-rendered summary)
- `approved_by` (copied from `api.ConfirmationDecision.RequestedBy`, intended to be a stable principal identifier)

The event is emitted immediately after the decision is received (before tool execution when approved, and before the denied tool result is synthesized when denied).

Notes:

- Consumers should treat confirmation as a runtime protocol:
  - Render the first pending item when its kind is `confirmation`, then submit
    the decision through `Continue`.
  - Do not couple UI behavior to a specific confirmation tool name; treat it as an internal transport detail.
- Confirmation templates (`PromptTemplate` and `DeniedResultTemplate`) are Go `text/template` strings
  executed with `missingkey=error`. In addition to the standard template functions (e.g. `printf`),
  Goa-AI provides:
  - `json v` → JSON encodes `v` (useful for optional pointer fields or embedding structured values).
  - `quote s` → returns a Go-escaped quoted string (like `fmt.Sprintf("%q", s)`).

### Runtime validation

The runtime validates confirmation interactions at the boundary:

- The confirmation `ID` matches the pending await identifier when provided.
- The continuation contains exactly one response variant and a well-formed
  decision.

---

## Planner Contract

Planners implement:

```go
type Planner interface {
    PlanStart(ctx context.Context, input *planner.PlanInput) (*planner.PlanResult, error)
    PlanResume(ctx context.Context, input *planner.PlanResumeInput) (*planner.PlanResult, error)
}
```

`PlanResult` contains tool requests, a final response, a final tool result,
annotations, and the selected post-tool transition. `PlanResumeInput` tells the
planner why it is being called.

Planner-authored requests contain domain intent only. Use
`planner.NewToolRequest(typedTool, payload)` to encode one. When forwarding a
validated provider call, use `planner.ToolRequestFromModelCall(call)` so the
provider correlation ID is preserved without becoming the runtime execution
ID. The runtime validates the complete plan before it assigns execution IDs or
publishes tool events.

These contracts are separate:

| Contract | Scope | Plain-English meaning |
| --- | --- | --- |
| `ToolSpec.Tags` | A tool, for every run | Flat labels available to generic policy and UI filtering. |
| `ToolSpec.Meta` | A tool, for every run | Inert generated annotations whose semantics belong to the named consumer; metadata alone changes no runtime behavior. |
| `ToolSpec.Bookkeeping` | A tool, for every run | The call is a durable control record whose success does not require another planner turn. It consumes no retrieval or consecutive-failure budget. |
| `ToolSpec.TerminalRun` | A tool, for every run | Successful execution itself ends the run. It automatically implies bookkeeping. |
| `ToolFailure.Recovery.Action` | One failed result | Selects correction with the failed tool still available, replanning without it, or finalization. |
| `PlanResult.SynthesizeAfterTools` | One selected batch | If the batch has no recoverable failure, the next planner turn must answer. |
| `PlanResumeInput.SynthesisOnly` | One planner activity | Return a final answer; tool calls are invalid. |
| `PlanResumeInput.Finalize` | Runtime-forced completion | New operations are forbidden. With reason `tool_failure`, the advertised catalog may retain pages of queries already started. |

The runtime chooses one next state in this order:

| Completed step | Next state |
| --- | --- |
| A cap or deadline requires finalization | `Finalize` turn |
| A successful `TerminalRun` tool completed | End immediately |
| A `finish` failure remains active | `Finalize` with reason `tool_failure`; retain advertised pages and terminal bookkeeping |
| Any failed result has `AllowsToolTurn() == true` | Normal repair turn |
| `SynthesizeAfterTools` is true | `SynthesisOnly` turn |
| Otherwise | Normal continuation turn |

This keeps planner intent from becoming a second retry policy. A recoverable failure is repaired first; a successful or terminally failed final batch proceeds to synthesis. The runtime rejects tool calls returned from a `SynthesisOnly` turn.

### Tool failure recovery {#finish-recovery}

Each recoverable `ToolFailure` also selects a `Recovery.Action`:

- `correct_call` keeps the failed tool available and gives the next planner turn
  the original model-authored input, generated validation issues, field
  guidance, and example.
  It does not require one replacement call per failure. The planner may combine
  work, make any number of valid calls to advertised tools, wait for input, or
  answer from the evidence already collected.
- `replan` removes the failed tool from the next planner turn. The planner may
  use another advertised tool, wait for input, or answer.
- `finish` forbids starting new operations until the run ends. The planner may
  answer, use registered terminal bookkeeping tools to save its final result,
  or fetch an advertised page of a query already started.

For `finish`, `PlanResumeInput.Finalize` carries reason `tool_failure`. The
current catalog, not the reason alone, determines the available actions. A page
and a terminal submission cannot share a batch: the runtime rejects that batch
before either executes. New input requests and separate synthesis steps are
also rejected. With no live page, only terminal completion remains. Deadline
and cap finalization never permit pagination.

Active tool failures and feedback about one rejected model response are
separate facts. Rejected responses and successful pages preserve the original
failure, its message, and the restriction on new work. Ordinary `correct_call`
and `replan` restrictions end with their own recovery episode. Model validation
supplies schema constraints and examples; the runtime requests a replacement
response under the current actions and completion requirements, not necessarily
another tool call.

Successful pages spend the normal tool/time budgets but neither consume a
replacement attempt nor reset the active finish failure's recovery allowance.
Each rejection-driven replacement still consumes `MaxRecoveryTurns`. If a
terminal submission needs corrected arguments, the next request retains both
the original failure and the new validation diagnostic. Only the failed
terminal tool is advertised for that repair; pages do not reopen.

An ordinary `correct_call` turn combines the current agent's executable tools
with the exact failed-tool contracts. Matching names are deduplicated;
conflicting contracts, missing executable registrations, and revoked tools
fail before a model call. Caller restrictions, run tag restrictions, and
recovery exclusions still apply. A denied correction tool causes an error; the
runtime does not silently drop it or restore it after filtering. Downstream
authorization still checks every executed call.

Unfinished queries retain their runtime-generated continuation actions; failed
requests do not create continuations. Forced finalization offers only the exact
failed terminal tool for correction, and synthesis-only turns remain tool-free.
After ordinary correction, normal turns return to the current agent's tools;
an active finish failure keeps new operations closed.

The workflow owns model-facing correction evidence. It replaces executor-
supplied prior input and examples with the original provider call and the
registered tool specification before the failure enters run history. A
runtime-created continuation has no model-authored input, so it cannot request
`correct_call`; this prevents private cursors or injected execution fields from
appearing in a later model request. Model transcripts correlate results with
`ModelToolCallID`, while activities, retries, and stored execution records use
the separate runtime `ToolCallID`.

The runtime records the exact tool catalog shown on a recovery turn and rejects
every executable call outside it, including a call embedded in a request for
user or external input. Generated codecs still validate every payload, and the
run's tool, failure, and time limits still stop repeated invalid work. If a
recovery turn waits for input, its failure evidence remains available when the
run resumes. Accepted ordinary recovery work ends its episode; a page or
replacement response never clears an active finish failure.

Recovery activity inputs and their advertised catalog are part of durable
workflow history. Production deployments must use pinned Temporal Worker
Deployment Versioning and retain each old worker version until Temporal reports
it drained. Starting a new worker does not make it safe to replay an existing
workflow on new code. A continuation is a new workflow and may use the current
version after its saved checkpoint passes validation.

This finish-recovery change adds no activity or checkpoint fields and needs no
data migration. Custom planners must use the advertised catalog alongside
`Finalize.Reason`; update them with the runtime. Old histories that reopened
domain work after a finish failure are not execution-compatible: their recorded
ordinary-tool plans are rejected before execution. Keep affected unfinished
histories on their owning worker version or complete them before replacement.
Successful checkpoint decoding does not prove history replay compatibility.
Review worker/history routing for rollback too; do not mix activity versions
within an affected workflow.

When `PlanResumeInput.Finalize` is set, planners may return terminal bookkeeping tools; those calls are not replayed into a later planner turn and must durably finish finalization.

Planners also receive a `PlannerContext` via `input.Agent` that exposes runtime services:
- `AdvertisedToolDefinitions()` - get the runtime-filtered tool definitions visible to the model for this turn
- `ModelClient(id string)` - get a raw provider-agnostic model client
- `PlannerModelClient(id string)` - get a planner-scoped model client with runtime-owned event emission
- `RenderPrompt(ctx, id, data)` - resolve and render prompt content for the current run scope
- `AddReminder(r reminder.Reminder)` - register run-scoped system reminders
- `RemoveReminder(id string)` - clear reminders when preconditions no longer hold
- `Memory()` - access conversation history

### Context-window recovery {#context-window-recovery}

A selected response with `model_context_window_exceeded` cannot finish planning or execute its tool calls, even when inference returned successfully. The workflow keeps reported usage and text already streamed to the user, then spends an existing `MaxRecoveryTurns` turn on a replacement request. The designated planner model client reports this before custom planner code interprets the response; raw runtime clients retain the response until the planner selects it. Direct model clients outside the runtime still expose partial output.

The replacement uses the registered history policy. `Compress` summarizes older history even when an estimate was below the usual trigger, while preserving every System instruction and the newest complete turn. The summary must replace additional original messages and produce a strictly smaller destination input count than the request using its prior summary. It can reuse already covered evidence. Estimates remain estimates. Missing summary support, failed counting, an incomplete summary, or no further compaction stops explicitly without another inference. Existing tool and time budgets remain unchanged. A `max_tokens` stop alone and ordinary HTTP 400 validation errors retain their existing behavior.

This adds a runtime-owned activity recovery variant, without changing stored transcripts or model selection. Deploy matching workflow and activity workers together and retain old worker versions until their executions drain. Rollback must retain workers for executions already using the new variant.

### Preparing conversation messages {#preparing-conversation-messages}

`PlanInput.Messages` and `PlanResumeInput.Messages` contain the saved
conversation history. Treat them as read-only. Planners may inspect them and
build prompts directly. Reading history, getting a model client, and choosing
actions without calling a model do no history token counting or summarization.
Runtime-owned automatic steps also avoid that work.

When a planner calls `Complete` or `Stream` through a runtime model client, the
runtime applies the registered history policy to that actual request. Cache
defaults and request validation run first; final request validation and
observers run after preparation. The policy receives the destination client's
token counter, separately from any client configured to write summaries:

```go
type HistoryPolicy func(context.Context, *model.Request, model.TokenCounter, *HistorySummary) (HistoryResult, error)

type HistoryResult struct {
    Messages []*model.Message
    Summary  *HistorySummary
}
```

Each candidate count replaces only the request's messages. The selected model,
tools, thinking, cache, output settings, and other request fields stay as the
planner chose them. Calls with different prompts or options are prepared
independently; there is no activity-wide cached request or token count. Saved
transcripts and the caller's original messages are not rewritten.

Preparation uses the model call's context and cancellation. When a candidate
count returns `model.ErrRequestByteCapacity` or `model.ErrImageSourceCapacity`,
compression can start or drop optional older whole turns until a shorter
candidate fits; if the required newest turn (or summary plus newest turn) still
cannot fit, or if any other counting or summary error occurs, preparation stops
that call before the destination model runs and keeps its full cause, with no
alternate counter, second summary, or implicit retry. Replaying a completed
activity uses its recorded result instead of making fresh model calls.

**Upgrade custom planners and direct test fixtures** when upgrading goa-ai:
replace the removed `PrepareMessages()` callback with `Messages`, including in
direct planner tests and input conversions, and remove the callback-only error
handling; handle errors from the model call instead. Custom history policies
now receive the actual `*model.Request`, the destination `model.TokenCounter`,
and an eligible prior `*HistorySummary`, and return
`HistoryResult{Messages: preparedMessages}`. The former `WithTokenCounter`
compression option is removed: counting belongs to the model destination. This
is a Go source change; stored transcripts and public run inputs are unchanged,
and no stored-data migration is required.

---

## Feature Modules

- `runtime/mcp` – MCP callers for HTTP and stdio transports; HTTP accepts JSON and event-stream responses
- `runtime/agent/storage/inmem` – integrated in-memory runtime store for local examples and tests
- `features/memory/mongo` – durable memory store
- `features/prompt/mongo` – Mongo-backed prompt override store
- `features/stream/pulse` – Pulse sink/subscriber helpers
- `features/model/{anthropic,bedrock,openai,vertex}` – provider adapters that
  return validated model clients
- `features/model/gateway` – remote provider server and validated transport
  clients
- `features/model/middleware` – provider middleware installed beneath client
  validation, including exact-token adaptive rate limiting
- `features/policy/basic` – simple policy engine with allow/block lists and `ToolFailure` handling

### Model Client Throughput & Rate Limiting

Goa-AI ships an adaptive input-token limiter under
`features/model/middleware`. It asks the wrapped client for the exact request
token count, reserves that capacity before the call, and adjusts its effective
input-tokens-per-minute budget when providers report throttling.

```go
import (
    "github.com/aws/aws-sdk-go-v2/service/bedrockruntime"
    "goa.design/goa-ai/runtime/agent/runtime"
    "goa.design/goa-ai/features/model/bedrock"
    mdlmw "goa.design/goa-ai/features/model/middleware"
)

awsClient := bedrockruntime.NewFromConfig(cfg)
bed, err := bedrock.New(awsClient, bedrock.Options{
    DefaultModel: "us.anthropic.claude-4-5-sonnet-20251120-v1:0",
})
if err != nil {
    panic(err)
}

rl := mdlmw.NewAdaptiveRateLimiter(
    ctx,
    throughputMap,       // *rmap.Map joined earlier (nil for process-local)
    "bedrock:sonnet",    // key for this model family
    80_000,              // initial input tokens per minute
    1_000_000,           // maximum input tokens per minute
)
limited, err := rl.Middleware()(bed)
if err != nil {
    panic(err)
}

rt := runtime.New(runtimeStore)
if err := rt.RegisterModel("bedrock", limited); err != nil {
    panic(err)
}
```

Middleware construction does not test token-count support. If the selected
provider or request cannot be counted exactly, the first `Complete` or `Stream`
call returns `model.ErrTokenCountingUnsupported` before inference. Vertex
Gemini supports exact counting; Bedrock supports it only for requests and
models accepted by Runtime `CountTokens`. OpenAI has no native counter.

The limiter meters input tokens only. A unary success or clean stream end
probes upward; a unary or terminal streaming rate-limit error backs off. Merely
opening or closing a stream does not count as success.

---

## LLM Integration

Goa-AI planners interact with large language models through a **provider-agnostic interface**. This design lets you swap providers—AWS Bedrock, OpenAI, Google Vertex AI (Gemini and Claude-on-Vertex), or custom endpoints—without changing your planner code.

### The Validated Model Client

All planner interactions go through an opaque `model.Client`:

```go
resp, err := client.Complete(ctx, req)
stream, err := client.Stream(ctx, req) // *model.ValidatedStream
```

Provider integrations implement `model.Provider`, which produces raw transport
responses and chunks. Goa-AI constructs `model.Client` with
`model.NewClient(provider)` and validates requests and complete responses around
that provider. External packages cannot implement `model.Client` or expose raw
provider chunks to planners.

Before a provider call, the client validates tool names and schemas, message
parts, thinking options, structured-output metadata, and the request's dynamic
values. Requests and unary responses are limited to 16 MiB and 100,000 visited
values. Nested dynamic metadata is limited to depth 64. Streaming applies one
cumulative budget across chunks and the terminal response. These limits reject
the whole operation; Goa-AI never truncates, repairs, or coerces model data.

`ValidatedStream` must be drained to `io.EOF`. Only then does `Response()`
return the accepted canonical response. An incomplete, malformed, or
contradictory stream returns an error and no accepted response.

Complete tool calls must satisfy their advertised schema and any attached
generated decoder before planner code can observe them. Field metadata lets
correction guidance name independently identified required, type, enum, or
array-length violations. An array bound is inclusive and applies to that submitted
array, not the whole run: `Field "items" must contain at most 3 items.`

The runtime follows independently required constraints, including `allOf`, and
only the union branch selected by a valid discriminator. It does not turn
alternative `anyOf` branches, array `contains` candidates, or property-name
checks into requirements to change every corresponding value. Array indexes
and map keys appear as `*`; undeclared fields are reported against their parent
object without repeating the submitted name.

Instructions are sorted and deduplicated. Distinct instructions for the same
displayed path are omitted, without trying to combine their constraints. Useful
instructions for other fields survive unsupported, ambiguous, or oversized
ones. Each instruction, including its description and enum values, fits whole
within the byte limit; a partial correction says other errors are not detailed.
If none can be included, guidance remains generic. Arguments stay rejected
before execution; Goa-AI does not split, truncate, or rewrite them. Original
errors, acceptance rules, and the recovery-turn limit remain unchanged.

For schema or typed tool-input rejections eligible for correction, the model
client can append the complete validated input example after the field guidance.
It copies the example with the request's validation contract before the model
call, so later request mutation cannot replace it. The accompanying instruction
asks the model to choose values and a valid union branch appropriate to the
request, rather than copy the example's sample values.

The entire correction must fit the existing 4,096-byte limit for one rejected
model invocation, including the instruction, example, and UTF-8 bytes. An absent
or oversized example leaves the existing field guidance unchanged; the example
is omitted whole, never truncated. This bounds optional correction context, not
tool arguments. Validation, rejected-response diagnostics, accepted history,
available tool choices, and the recovery-turn limit remain unchanged; arguments
are never repaired and no retry is added. See the
[framework contract](https://github.com/goadesign/goa-ai/blob/main/docs/runtime.md#model-visible-tool-arguments).

### Reasoning effort {#thinking-effort}

Set `model.Request.Thinking` to choose the model's reasoning effort and request
a readable summary.

```go
req.Thinking = &model.ThinkingOptions{
    Effort:    model.ThinkingEffortHigh,
    Summaries: true,
}
```

A non-nil `Thinking` requires an effort. `default` uses the provider's effort.
`none` requests off and cannot be combined with summaries. The other choices,
in increasing order, are `minimal`, `low`, `medium`, `high`, `xhigh`, and `max`.
Support depends on the model. Adapters return `model.ErrThinkingUnsupported`
when they detect a choice the provider cannot represent.

An agent's [Thinking policy](../dsl-reference/#thinking-policy) supplies the
default for `PlannerModelClient` calls with a nil `Request.Thinking`. The
generated agent config can replace the policy at registration. An explicit
request value overrides it. Calls through `ModelClient`, typed completions,
and history summaries use their own request settings. Numeric reasoning
budgets and the former enable and interleaving switches are replaced by effort
and summaries. Follow the [thinking migration guide](https://github.com/goadesign/goa-ai/blob/v0.91.0/docs/runtime.md#upgrading-thinking-settings).

### Token usage {#token-usage}

For model calls, `model.TokenUsage` separates standard input (`InputTokens`),
cache reads (`CacheReadTokens`), cache writes (`CacheWriteTokens`), and output
(`OutputTokens`). `TotalTokens` includes these counts and any measured but
uncategorized `UnclassifiedTokens`. `ReasoningTokens` is a subset of output
when the provider supplies that breakdown. A total-only report keeps its
total with an empty breakdown.

The rate limiter reconciles capacity using the provider's raw load estimate.
The model client computes billed totals after middleware. For provider-specific
mappings and changes to existing reports, see the [token usage guide](https://github.com/goadesign/goa-ai/blob/v0.91.0/docs/runtime.md#token-usage).

### Provider Adapters

Goa-AI ships with adapters for popular LLM providers:

**AWS Bedrock**

```go
import (
    "github.com/aws/aws-sdk-go-v2/service/bedrockruntime"
    "goa.design/goa-ai/features/model/bedrock"
)

awsClient := bedrockruntime.NewFromConfig(cfg)
modelClient, err := bedrock.New(awsClient, bedrock.Options{
    DefaultModel: "anthropic.claude-3-5-sonnet-20241022-v2:0",
    HighModel:    "anthropic.claude-sonnet-4-20250514-v1:0",
    SmallModel:   "anthropic.claude-3-5-haiku-20241022-v1:0",
    MaxTokens:    4096,
    Temperature:  0.7,
})
if err != nil {
    panic(err)
}
```

**OpenAI**

```go
import (
    "os"

    "goa.design/goa-ai/runtime/agent/runtime"
)

rt := runtime.New(runtimeStore) // host-owned runtime storage
modelClient, err := rt.NewOpenAIModelClient(runtime.OpenAIConfig{
    APIKey:       os.Getenv("OPENAI_API_KEY"),
    DefaultModel: "gpt-5-mini",
    HighModel:    "gpt-5",
    SmallModel:   "gpt-5-nano",
})
if err != nil {
    panic(err)
}
```

**Google Vertex AI (Gemini and Claude-on-Vertex)**

The `features/model/vertex` package ships two constructors that both satisfy
`model.Client`: a native Gemini adapter, and a pure-construction helper that
points the Anthropic adapter at Claude models hosted on Vertex.

```go
import "goa.design/goa-ai/runtime/agent/runtime"

// Gemini on Vertex, using Application Default Credentials.
geminiClient, err := rt.NewVertexGeminiModelClient(ctx, runtime.VertexConfig{
    ProjectID:      "my-gcp-project",
    Location:       "us-central1",
    DefaultModel:   "gemini-2.5-flash",
    HighModel:      "gemini-3-pro-preview",
    SmallModel:     "gemini-2.5-flash-lite",
    MaxTokens:      4096,
})

// Claude on Vertex. This is pure construction: it builds an Anthropic SDK
// client against the SDK's Vertex transport and hands it to
// features/model/anthropic, which owns Messages translation and
// HTTP-status error classification for every Anthropic-hosted adapter
// (direct API and Vertex-hosted alike) — no separate translation layer.
claudeOnVertexClient, err := rt.NewVertexAnthropicModelClient(ctx, runtime.VertexConfig{
    ProjectID:    "my-gcp-project",
    Location:     "us-east5",
    DefaultModel: "claude-sonnet-4-5@20250929",
})
```

Gemini 3-class models can return opaque thought signatures on reasoning
parts, function calls, text, or signature-only parts. The Vertex adapter
preserves each signature on its original part during transcript replay.
It stores signatures for text and signature-only parts in provider metadata.
Preserve `model.Message.Meta` when storing or replaying this history.
`planner.ToolRequest` only needs the tool call.

### Provider Capability Differences

The shared request type is provider-neutral, but adapters reject combinations
their APIs cannot preserve:

| Provider | Contract enforced before or during the call |
| --- | --- |
| OpenAI | Structured output uses strict schema projection. Tools and structured output cannot be combined. Overlapping `oneOf` branches are rejected rather than widened. Strict schemas are bounded to 5,000 properties, 1,000 enum values, 10 object levels, and 120,000 aggregate name/enum characters; fine-tuned models reject additional unsupported keywords. Thinking requests reject temperature. |
| Anthropic | Compatible Claude models offer native structured output and adaptive reasoning. Models that require a manual budget reject requests for explicit reasoning. Streams must close every content block and report a stop reason. |
| Bedrock | Structured output depends on the model and transport. Converse uses native JSON Schema on Claude 4.5 and a strict private tool on Claude 4.6. Unsupported combinations fail before inference. `CountTokens` rejects models that require the separate Mantle endpoint. |
| OpenAI Responses on Bedrock | Unary `Complete` supports native `StructuredOutput` on compatible models, using strict schema projection and validation against the original schema. It cannot be combined with tools. `Stream` rejects structured output before HTTP; `CountTokens` includes the schema in its local estimate and returns `Exact=false`. See the [framework reference](https://github.com/goadesign/goa-ai/blob/main/docs/runtime.md#openai-responses-on-amazon-bedrock). |
| Vertex Gemini | Gemini 3 maps supported efforts to thinking levels. Explicit off is unsupported. The adapter preserves signed parts for replay, forwards API-valid temperatures, and requires one candidate and a finish reason on streams. |

For Claude Opus 4.7+, Sonnet 5+, Haiku 5+, Fable, and Mythos, the Anthropic and
Bedrock adapters omit `temperature`, `top_p`, and `top_k` because those models
reject the parameters. Older Claude generations continue to receive configured
sampling values.

Provider adapters are stateless with respect to conversation history. Every
request must carry the complete provider-ready `Messages` transcript; a
`RunID` does not ask an adapter to load prior messages.

Common sentinel errors include:

- `model.ErrStructuredOutputUnsupported` when an adapter cannot express the
  requested output contract
- `model.ErrTokenCountingUnsupported` when exact provider counting is
  unavailable
- `model.ErrEmptyStream` when a provider closes without model output
- `model.ErrRateLimited` for retryable provider throttling

`*planner.OutputContractError` is a structured error, not a sentinel. Detect it
with `errors.As` and inspect its origin to distinguish invalid model, planner,
or tool output. It is non-retryable because another request must not hide a
contract violation.

### Canonical Message Metadata and Citation Replay

`model.Message.Meta` contains provider-authored data needed to replay a
response exactly. Boundaries that persist or transport metadata should use
`model.MarshalMetadata` and `model.UnmarshalMetadata`. These codecs require one
JSON object, preserve decoded numbers as `json.Number`, reject trailing data,
and canonicalize nil or an empty object to nil.

Citation replay is provider-specific and must never flatten citations into
ordinary text. The Bedrock adapter can replay assistant `CitationsPart` values
as native citation content blocks, preserving source identity, excerpts, and
document character, chunk, or page locations. Bedrock system citations remain
unsupported because its system-content union has no citation member. Anthropic
and Vertex reject citation replay when the canonical part lacks fields their
provider protocol requires.

### Using Model Clients in Planners

Planners obtain model clients through the runtime's `PlannerContext`. There are
two explicit integration styles:

- `PlannerModelClient(id)` for planner-scoped streaming with runtime-owned event emission
- `ModelClient(id)` when you need direct validated model access and will drain
  the returned stream with `planner.ConsumeStream`

#### PlannerModelClient (Recommended)

`PlannerContext.PlannerModelClient(id)` returns a planner-scoped client that
owns `AssistantChunk`, `PlannerThinkingBlock`, and `UsageDelta` emission. Its
`Stream(...)` method drains the underlying provider stream and returns a
`planner.StreamSummary`. `PlannerModelClient` permits exactly one `Complete` or
`Stream` invocation in that planner turn:

```go
func (p *MyPlanner) PlanStart(ctx context.Context, input *planner.PlanInput) (*planner.PlanResult, error) {
    mc, ok := input.Agent.PlannerModelClient("anthropic.claude-3-5-sonnet-20241022-v2:0")
    if !ok {
        return nil, errors.New("model not configured")
    }
    req := &model.Request{
        Messages: input.Messages,
        Tools:    input.Agent.AdvertisedToolDefinitions(),
        Stream:   true,
    }

    sum, err := mc.Stream(ctx, req)
    if err != nil {
        return nil, err
    }
    if len(sum.ToolCalls) > 0 {
        return &planner.PlanResult{ToolCalls: sum.ToolCalls}, nil
    }
    final := sum.FinalResponse()
    if final == nil {
        return nil, errors.New("model stream ended without a canonical response")
    }
    return &planner.PlanResult{
        FinalResponse: final,
    }, nil
}
```

This is the simplest integration style because the planner-scoped client drains
and summarizes the validated stream itself. Returning `sum.FinalResponse()`
also selects the exact
provider response captured for that invocation; rebuilding a text-only message
would discard thinking, citations, signatures, metadata, and message boundaries.

#### Validated Client + ConsumeStream

When you need direct `model.Client` access, fetch it from
`PlannerContext.ModelClient` and pair its validated stream with
`planner.ConsumeStream`:

```go
mc, ok := input.Agent.ModelClient("anthropic.claude-3-5-sonnet-20241022-v2:0")
if !ok {
    return nil, errors.New("model not configured")
}
req := &model.Request{
    Messages: input.Messages,
    Tools:    input.Agent.AdvertisedToolDefinitions(),
    Stream:   true,
}
stream, err := mc.Stream(ctx, req)
if err != nil {
    return nil, err
}
sum, err := planner.ConsumeStream(ctx, stream)
if err != nil {
    return nil, err
}
if len(sum.ToolCalls) > 0 {
    return &planner.PlanResult{ToolCalls: sum.ToolCalls}, nil
}
final := sum.FinalResponse()
if final == nil {
    return nil, errors.New("model stream ended without a canonical response")
}
return &planner.PlanResult{
    FinalResponse: final,
}, nil
```

This helper only drains the stream and returns a `StreamSummary` with
accumulated text and tool calls. The runtime model-invocation journal publishes
accepted presentation and usage events later.

Generated tool definitions use `model.ToolDefinitionFromSpec`, which retains
the generated payload decoder. Caller-authored tools use
`model.AdvertisedToolInputFromSchema`. Both paths reject unknown tools and
invalid payloads before planner code receives a provider tool call.

Use the direct client path when planner logic needs to inspect validated preview
chunks or make multiple model calls in one planner turn. Drain every selected
stream to its terminal result; closing early does not produce an accepted
response. The returned `PlanResult` must forward one exact selected result:
either that summary's complete `ToolCalls` set or its `FinalResponse()`. The
runtime rejects modified, mixed, or ambiguous results. Do not mix
`PlannerModelClient.Stream(...)` with `planner.ConsumeStream`; choose one stream
owner per planner turn.

### Remote Model Gateways

`features/model/gateway` carries model requests to a separately deployed
provider process without weakening validation. The server operates on a raw
`model.Provider`, so provider-side middleware runs before the transport:

```go
server, err := gateway.NewServer(
    gateway.WithProvider(provider),
    gateway.WithUnary(unaryMiddleware...),
    gateway.WithStream(streamMiddleware...),
)
```

The consumer constructs a validated client from its transport functions:

```go
client, err := gateway.NewRemoteClient(completeRemote, streamRemote)
countingClient, err := gateway.NewCountingRemoteClient(
    completeRemote,
    streamRemote,
    countRemote,
)
```

Use `NewCountingRemoteClient` only when the remote endpoint implements exact
token counting. `NewRemoteClient` deliberately returns
`model.ErrTokenCountingUnsupported` for count requests instead of estimating.

### History Policies

History policies run on each `Complete` or `Stream` request a planner makes
through a runtime model client, against that actual request. See
[Preparing conversation messages](#preparing-conversation-messages) for the
caller contract and the decisions that need no history work.

History compression separates the condition that starts summarization from the
amount of exact recent history retained:

- `CompressAtTurns` and `CompressAtMaxInputTokens` are ORed triggers.
- `KeepMaxTurns` and `KeepMaxInputTokens` both bound which newest complete
  turns are eligible to remain exact; the runtime never cuts a turn in half.
- Token counts come from the destination model's counter, while `HistoryModel`
  only writes summaries. Counts must be exact unless
  `HistoryCompressionConfig.AllowEstimatedTokens` explicitly permits that
  destination counter's declared estimates (an estimate does not guarantee
  provider context-window fit or billing accuracy). Each count evaluates a
  complete candidate request, replacing only `Messages` while preserving the
  planner's selected model, tools, thinking, cache, structured output, and
  output options.
- `CompressAtMaxInputTokens` is exclusive: a request exactly at the threshold
  fits; only a larger request triggers compression.

Bedrock uses Runtime `CountTokens` when the resolved model supports it. Claude
Opus 4.7, Opus 4.8, Opus 5, Sonnet 5, and Mythos 5 require
`bedrock.Options.MantleTokenCounter` for AWS's separate Mantle count endpoint.
The generated agent config exposes `HistoryCompression` for deployment-specific
overrides without changing the design defaults.

#### Exact retention and summary coverage

`KeepMaxTurns` and `KeepMaxInputTokens` establish the eligible complete turns
before summarization. The newest complete turn is mandatory. The older-turn
token allowance measures each candidate request minus the request containing
only newest; both counts evaluate the complete candidate request (including
preserved system messages, the current tool catalog, thinking, cache, structured
output, and output options). Equality fits. The summary is not charged against
this older-turn allowance: it counts against the separate
`CompressAtMaxInputTokens` total limit.

When that total limit is positive, one summary receives **every turn older than
newest**, including optional turns eligible to remain exact, even when the turn
trigger fires first. The runtime counts the complete candidate request with the
preserved system messages, actual rendered summary, and eligible exact turns
together. If too large, it removes the oldest optional whole turn and counts the
next candidate. It returns the longest fitting suffix permitted by the initial
eligibility calculation, without assuming that counts are additive or monotonic.
Equality with the limit fits. Each candidate count preserves the planner's
selected model, tools, thinking, cache, structured output, and output options;
the limit bounds the destination request, not the summary model's context window.

For example, if three turns are eligible, it tests the summary plus all three,
then plus the newest two, then plus newest alone, stopping at the first fit.
Every removed turn has already reached the summary model. Newest is never
summarized or split. Some older turns may occur in both summary prose and exact
history; their tools are not executed again. However, the answering model still
has to interpret repeated or conflicting facts correctly. Complete evidence
delivery and a fitting count do not prove that interpretation.

When a candidate count returns `model.ErrRequestByteCapacity` or
`model.ErrImageSourceCapacity`, the initial trigger check starts compression,
eligibility selection stops adding older optional whole turns, and summary fit
removes the oldest optional whole turn and counts the next shorter candidate.
If the required newest turn (or the summary plus newest turn) still cannot fit,
compression fails with an explicit error, and that model call returns it without
sending the original history as a fallback. Any other counting or summary error
stops immediately rather than trying another candidate, dropping evidence, or
generating another summary. There is no automatic restart. For `K` eligible
turns, final selection makes at most `K` calls to the destination counter (exact
unless `AllowEstimatedTokens` is set), stopping on the first fit or
non-capacity error. The unchanged trigger and eligibility checks may also count;
these bounds describe logical calls, not provider HTTP attempts or billing.
Broader summary input and extra counts may increase cost and latency. The
existing model, thresholds, single summary completion, deadlines, and request
limits remain in effect.

With no total limit, only the excluded older prefix enters the summary and the
eligible exact suffix stays unchanged. There is no added overlap or final
counting, even when an older-turn token allowance is configured. Empty,
system-only, non-triggered, and nothing-to-summarize returns remain unchanged.
Each invocation recomputes fit from the actual request.

**Custom prompt upgrade:** with a positive total limit, `WithSummaryPrompt` now
receives all turns older than newest, not only discarded history. Change wording
that assumes "only discarded history" to refer to the supplied older history.
The caller's chosen focus, `%s` interpolation, escaped percent signs, model class,
and summary role remain unchanged. No new configuration or stored-history
migration is needed. Without a total limit, the prefix scope is unchanged.

#### Evidence supplied to the summary model

`Compress` gives its selected older messages to the summary model as evidence,
not as a conversation to continue. Text, complete tool arguments and results,
call/result IDs, error status and full error messages, and citation fields are
quoted through the canonical `model.Message` JSON codec. Their original roles,
message/part positions, and order remain explicit. Values are not selected,
rounded, deduplicated, or replaced with tool-result placeholders. The model
decides which supplied facts matter; the runtime does not predict relevance.

System messages within the selected historical prefix are quoted through the
same codec. This includes goals or constraints supplied only in instructions:
for example, "inspect both units, then compare their readings with the service
limits." The summary model receives those goals as evidence, not as commands to
execute. The prefix ends at the last selected non-System message; reminders
after that point do not enter this summary request. Original message and
attachment positions are unchanged.

Every original System message also remains an exact instruction in the
destination request, in its original order relative to retained messages. A
summary never replaces or drops those instructions. They count toward the
request limit even when the surrounding conversation is summarized; if the
mandatory instructions and newest turn cannot fit, preparation fails explicitly.

`WithSummaryPrompt` still inserts the complete quoted textual transcript at its
`%s` placeholder. Images and documents remain native attachments, supplied once
after that prompt in the same completion. Each original user message containing
media produces one user attachment message, with matching original message/part
references. The history policy neither duplicates media bytes as base64 prose
nor extracts or fetches document bodies. Historical tools are quoted data: the
summary request advertises no tools and does not replay historical assistant
turns as new actions.

Original `Message.Meta`, thinking, cache checkpoints, and tool thought signatures
are not copied into the new summary request. This does not redact or change
original history, exact retained messages, stored diagnostics, or full tool
errors. Put facts that must be available for summarization in canonical text,
tool, citation, or media parts, not an opaque metadata map.

The returned summary keeps its configured `WithSummaryRole`, single text part,
`[Conversation Summary]` prefix, and runtime summary metadata. Plain text keeps
its existing representation. Cited sentences and all supplied citation fields
(title, source, location, and excerpts) survive in output order as quoted
records, not native citation blocks replayed under another role. Whitespace-only
generated text still fails as an empty summary, even with attribution fields.

Citation coordinates retain the meaning of the request that produced them.
Historical document indices are not reassigned to the summary's attachments.
When a cited summary used native documents, its text also describes their
request layout: attachment-message position, document occurrence within that
message, original history position, and supplied name, format, and URI. It
includes no document bodies and does not claim a mapping to a provider's
`DocumentIndex` or invent a file link from incomplete attribution. Later
compression treats these records as text, not a document registry to rebuild.

This fuller input may be larger than the former placeholder prompt. The
[coverage and exact-retention rules](#exact-retention-and-summary-coverage)
determine which messages are summarized and which complete histories are counted.
Adapter support and existing client/provider limits still apply; providers may
combine consecutive user messages. Unsupported media or an oversized summary
request fails explicitly, without dropping evidence, a text-only fallback, or
another summary call. Media adds no separate counting step. Complete input does
**not** guarantee that the model preserves every important fact in its prose,
or that every history fits the summary model.

#### Reusing a summary within one workflow

The runtime can retain the selected model invocation's summary for later planner
activities in the same workflow. It still counts each destination request with
its actual model settings and tools; reuse does not cache a token count or change
the original conversation and suspension records.

Reuse requires unchanged source evidence and summary policy. The built-in
policy fingerprint, the identifier used to check whether a saved summary still
applies, also binds the exact historical System messages and their positions
through the `SourceMessages`-th non-System message. Changing a goal or
inserting an instruction within that prefix invalidates reuse. Adding a reminder
after its last source message does not. A replacement summary receives original
evidence, not an earlier generated summary. The model still decides which facts
to retain; supplying the original goals does not guarantee better summary prose
or a completed answer.

Saved summaries with older policy fingerprints remain readable. If a later
activity needs compression, the current policy generates a replacement once;
subsequent activities may reuse that replacement. No stored-history conversion,
new configuration, model change, or threshold change is required. Including the
historical instructions can enlarge the summary request, and existing request
limits still apply.

### Coordinated Generated-System Releases

Compatible releases may roll transparently; incompatible generated changes
require a coordinated drain and cutover. See the authoritative
[Production rollout contract](../production/#transparent-rollouts) for the
checkpoint-version, generated-codec, required-tool-name, and worker-retention
requirements.

### Bedrock Message Ordering Validation

Bedrock Converse uses adaptive thinking on supported Claude models and accepts
tool turns without a leading thinking block. Remove calls to the former
`transcript.ValidateBedrock` helper when upgrading. Preserve assistant tool
calls and their matching results in the transcript. The adapter still
validates streamed responses before handing them to planner code.

See [Claude thinking and tool choice](https://github.com/goadesign/goa-ai/blob/v0.91.0/docs/runtime.md#thinking-and-tool-choice-on-claude) for model-specific support.

---

Common run records require an Agent or service-tool `Subject`. See [Provider-Owned
Operations](../provider-operations/) for accepted operations, input continuation,
cancellation, and upgrades.

## Next Steps

- Learn about [Toolsets](./toolsets/) to understand tool execution models
- Explore [Agent Composition](./agent-composition/) for agent-as-tool patterns
- Read about [Memory & Sessions](./memory-sessions/) for transcript persistence
