// capture.mjs renders Highbay's real /views browser workspace bundle
// (internal/controlplane/views.html from github.com/goadesign/highbay) across
// the four Incidents stages shown on goa.design/highbay/ and
// goa.design/docs/3-ecosystem/highbay/:
//   1. request      — Request stage live while Architect drafts initial outcomes
//   2. agree        — Proposal open on Decision rollback_gate alongside Skeptic review
//   3. architecture — Compiled C4 container diagram (Incident Intake, Signal Correlator, Incident Commander)
//   4. build        — Parallel multi-service Build with Builders and separate Tester
//   5. check        — Verdict on Run 1 failed (1 of 4 tests failed: 403 viewer check)
//   6. approve      — Verdict on Run 2 verified (All 4 tests passed, Approve and merge)
// in light and dark themes at desktop (1280x860 @ 2x) and mobile (390x740 @ 2x),
// writing optimized WebP assets to static/img/highbay/ and recording sizes in pins.json.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");
const HIGHBAY_DIR = process.env.HIGHBAY || path.resolve(REPO_ROOT, "../highbay");
const VIEWS_HTML = path.join(HIGHBAY_DIR, "internal/controlplane/views.html");
const INCIDENTS_MODEL = path.join(HIGHBAY_DIR, "examples/incidents/diagram/design.json");
const INCIDENTS_DOCS_DIR = path.join(HIGHBAY_DIR, "examples/incidents/docs/design");
const OUT_IMG_DIR = path.join(REPO_ROOT, "static/img/highbay");

if (!fs.existsSync(VIEWS_HTML)) {
  throw new Error(`views.html not found at ${VIEWS_HTML}; set HIGHBAY=/path/to/highbay`);
}
if (!fs.existsSync(INCIDENTS_MODEL)) {
  throw new Error(`Incidents C4 model not found at ${INCIDENTS_MODEL}; set HIGHBAY=/path/to/highbay`);
}
fs.mkdirSync(OUT_IMG_DIR, { recursive: true });

const viewsBundle = fs.readFileSync(VIEWS_HTML);
const modelJSON = fs.readFileSync(INCIDENTS_MODEL, "utf8");
const docIndex = fs.readFileSync(path.join(INCIDENTS_DOCS_DIR, "index.md"), "utf8");
const docIntake = fs.readFileSync(path.join(INCIDENTS_DOCS_DIR, "intake.md"), "utf8");
const docCorrelator = fs.readFileSync(path.join(INCIDENTS_DOCS_DIR, "correlator.md"), "utf8");
const docCommander = fs.readFileSync(path.join(INCIDENTS_DOCS_DIR, "commander.md"), "utf8");

const CHANGE_ID = "chg-incidents";
const SUMMARY = "Correlate alert webhooks and gate production canary rollbacks on responder approval";
const BRIEF_TEXT =
  "Build a multi-tenant incident response platform: ingest paging webhooks, correlate recent deploys and bounded error spans in parallel, and let an Incident Commander agent roll back a bad canary only after an on-call engineer approves.";
const REV_AGREE = "a1".repeat(32);
const REV_READY = "b2".repeat(32);
const REV_CONFIRMED = "c3".repeat(32);
const TARGET_ID = "d4".repeat(16);
const RUN_1_ID = "e5".repeat(16);
const RUN_2_ID = "f6".repeat(16);
const CANDIDATE_COMMIT_1 = "61d04b8e2f91c73a40e5b8129c3f7a104e82d9c3";
const CANDIDATE_COMMIT_2 = "b92e4d108b74d12f9c3e65018ab42f9103c7d8e1";
const SUITE_COMMIT = "5be07f193c62e84a10b29f473cd81e5264a9b0c2";
const MAIN_COMMIT = "38c91a407e62b50d19f34c82a71e50b92c4d6f18";
const REPORT_1_DIGEST = "2c94e108b7d34a62f0915c8e3d72a4109f68b2e1c4a7d093e5b8c102f4a6d9e1";
const REPORT_2_DIGEST = "8f31d904c2a17e6b5409f3c1e82d7a4b9061c3e2f5a8d104b7c9e203a6f1d8b4";
const UI_BUILD = "7".repeat(64);
const STARTED_AT = "2026-12-07T18:00:00Z";
const RUN_1_AT = "2026-12-07T18:06:20Z";
const RUN_2_AT = "2026-12-07T18:09:45Z";
const CHANNEL = "#incidents";

const rollbackFinding = {
  id: "finding-01",
  kind: "needs_decision",
  reviewed_revision: REV_AGREE,
  target_key: "execute_rollback",
  addressed_by_decision_key: "rollback_gate",
  title: "Confirm whether Sev-1 canary rollbacks can ever run without human responder approval",
  skeptic_view:
    "If an upstream CDN edge injects synthetic 5xx errors without a bad deploy, an unconfirmed auto-rollback reverts healthy checkout capacity.",
  stale_target: false,
  rechecks: [],
};

const rollbackDecision = {
  key: "rollback_gate",
  flow_key: "production_rollback_requires_approval",
  step_key: "execute_rollback",
  addresses_finding_id: "finding-01",
  prompt: "Should canary rollback require human responder confirmation during Sev-1?",
  architect_view:
    "Require explicit on-call confirmation so noisy upstream telemetry spikes cannot trigger cascading rollbacks.",
  options: [
    {
      label: "Always require on-call confirmation before rollback",
      summary: "Incident Commander pauses at Confirmation until an on-call responder approves.",
      commitment: "Require on-call responder approval before executing any production canary rollback.",
      draft: false,
      no_structural_change: true,
      deltas: [],
    },
    {
      label: "Auto-rollback Sev-1 canaries under 5 minutes old",
      summary: "Calls Deploy Controller directly without human confirmation for brand-new canaries.",
      commitment: "Auto-rollback Sev-1 canaries younger than 5 minutes without responder approval.",
      draft: true,
      no_structural_change: false,
      deltas: [
        {
          op: "changes_container",
          target: "commander",
          summary: "Execute Sev-1 canary rollbacks automatically without responder confirmation.",
        },
      ],
    },
  ],
};

function step(key, kind, summary, after, detail = {}) {
  return {
    key,
    kind,
    summary,
    after,
    assumptions: [],
    calls: [],
    dispatches: [],
    processes: [],
    publishes: [],
    requires_confirmation: false,
    is_outcome: false,
    ...detail,
  };
}

const flows = [
  {
    key: "production_rollback_requires_approval",
    title: "Gate production canary rollbacks on on-call confirmation",
    complete: true,
    description: "Ingests an alert webhook, correlates deploys and error spans, and pauses rollback until on-call confirms.",
    decisions: [rollbackDecision],
    branches: [],
    steps: [
      step("alert_arrives", "trigger", "Paging webhook reports a 5xx spike on checkout", [], {
        actor_key: "oncall_engineer",
        area_key: "alert_ingestion",
      }),
      step("correlate_signals", "reaction", "Correlate recent deploy diffs and trace anomalies in parallel", ["alert_arrives"], {
        area_key: "signal_correlation",
      }),
      step("agent_triages", "reaction", "Incident Commander inspects bounded error spans and proposes rollback", ["correlate_signals"], {
        area_key: "autonomous_mitigation",
      }),
      step("execute_rollback", "reaction", "Deploy controller rolls back suspect canary after responder confirmation", ["agent_triages"], {
        area_key: "autonomous_mitigation",
        requires_confirmation: true,
        is_outcome: true,
      }),
    ],
    examples: [
      {
        key: "viewer-rejected",
        title: "Viewer role cannot approve a production rollback",
        input: "A signed-in viewer attempts POST /runs/inc_42/approval while rollback awaits on-call confirmation.",
        expect: "Incident Commander rejects the viewer with 403 Forbidden and executes zero rollbacks.",
        step_values: { execute_rollback: "Viewer rejected with 403 Forbidden; awaits on-call responder." },
        verification_kind: "deterministic",
      },
    ],
  },
  {
    key: "auto_triage_and_rollback",
    title: "Correlate alert spike and roll back confirmed canary",
    complete: true,
    description: "Executes canary rollback and publishes mitigation.completed once the on-call engineer approves.",
    decisions: [],
    branches: [],
    steps: [
      step("open_incident", "trigger", "Incident Intake records alert and publishes incident.opened", [], {
        area_key: "alert_ingestion",
      }),
      step("confirm_rollback", "happens", "On-call responder approves rollback and Deploy Controller reverts v2.14.0-canary", ["open_incident"], {
        area_key: "autonomous_mitigation",
        is_outcome: true,
      }),
    ],
    examples: [
      {
        key: "oncall-confirms",
        title: "On-call responder confirms rollback",
        input: "On-call responder approves pending confirmation for suspect release v2.14.0-canary.",
        expect: "Deploy Controller rolls back v2.14.0-canary once and timeline records mitigation.completed.",
        step_values: {},
        verification_kind: "deterministic",
      },
    ],
  },
  {
    key: "bounded_triage_and_tenant_guard",
    title: "Enforce server-side tenant scope and bounded error-span pages",
    complete: true,
    description: "Binds responder identity server-side and caps error-span MCP tool pages.",
    decisions: [],
    branches: [],
    steps: [
      step("query_spans", "trigger", "Incident Commander reads error spans over intake MCP", [], {
        area_key: "alert_ingestion",
      }),
      step("return_page", "happens", "Intake enforces server-bound identity and 25-span page cursor", ["query_spans"], {
        area_key: "alert_ingestion",
        is_outcome: true,
      }),
    ],
    examples: [
      {
        key: "tenant-isolated",
        title: "Spoofed responder ID is ignored",
        input: "Prompt attempts to pass another tenant's responder_id to read_error_spans.",
        expect: "Server-injected responder_id wins and returns at most 25 spans with next_cursor.",
        step_values: {},
        verification_kind: "deterministic",
      },
    ],
  },
  {
    key: "staging_rollback_heals",
    title: "Roll back staging canary without paging on-call",
    complete: true,
    description: "Reverts failing staging canaries automatically while keeping production gated.",
    decisions: [],
    branches: [],
    steps: [
      step("staging_alert", "trigger", "Staging canary trips 5xx threshold", [], {
        area_key: "signal_correlation",
      }),
      step("staging_revert", "happens", "Staging canary rolls back without paging on-call", ["staging_alert"], {
        area_key: "autonomous_mitigation",
        is_outcome: true,
      }),
    ],
    examples: [
      {
        key: "staging-auto",
        title: "Staging canary self-heals",
        input: "Staging deployment v2.14.0-rc1 exceeds error budget.",
        expect: "Staging rolls back automatically without opening an on-call confirmation gate.",
        step_values: {},
        verification_kind: "deterministic",
      },
    ],
  },
];

const areas = [
  { key: "alert_ingestion", container_key: "intake", title: "Alert Ingestion & Timeline", description: "Ingests webhooks, streams SSE timelines, and serves bounded error-span MCP tools.", owned_state: [] },
  { key: "signal_correlation", container_key: "correlator", title: "Signal Correlation", description: "Correlates deploy diffs and trace anomalies over Pulse worker pools.", owned_state: [] },
  { key: "autonomous_mitigation", container_key: "commander", title: "Confirmed Mitigation", description: "Runs the durable Incident Commander agent behind on-call rollback approval.", owned_state: [] },
];

const services = [
  { service_key: "intake", container_key: "intake", title: "Incident Intake", area_keys: ["alert_ingestion"], description: "Receives alert webhooks, streams SSE timelines, and serves bounded error-span MCP tools.", transports: ["http", "mcp"] },
  { service_key: "correlator", container_key: "correlator", title: "Signal Correlator", area_keys: ["signal_correlation"], description: "Correlates deploy diffs and trace anomalies in parallel and serves gRPC bundles.", transports: ["grpc"] },
  { service_key: "commander", container_key: "commander", title: "Incident Commander", area_keys: ["autonomous_mitigation"], description: "Runs the durable Incident Commander Goa-AI agent and gates production rollbacks on human approval.", transports: ["http"] },
].map((svc) => ({
  ...svc,
  clients: [],
  agent_tools: [],
  agents: [],
  methods: [],
  types: [],
  owned_state: [],
  dispatches: [],
  processes: [],
  publishes: [],
  subscribes: [],
}));

const designDocs = {
  files: [
    "docs/design/index.md",
    "docs/design/intake.md",
    "docs/design/correlator.md",
    "docs/design/commander.md",
  ],
  has_modular_index: true,
  service_docs: {
    intake: "docs/design/intake.md",
    correlator: "docs/design/correlator.md",
    commander: "docs/design/commander.md",
  },
  decision_docs: {},
  refs: [],
  source_files: {},
  markdown_files: {
    "docs/design/index.md": docIndex,
    "docs/design/intake.md": docIntake,
    "docs/design/correlator.md": docCorrelator,
    "docs/design/commander.md": docCommander,
  },
};

const agentOptions = {
  agents: [
    {
      client: "claude",
      program: "claude",
      title: "Claude Code",
      catalog_status: "reported",
      default_efforts: ["high"],
      model_supported: true,
      models: [{ id: "claude-opus-4-6", display_name: "Opus 4.6", resolved_model: "claude-opus-4-6", default_effort: "high", efforts: ["low", "medium", "high"] }],
      sign_in_status: "signed_in",
      thinking_supported: true,
      yolo_supported: true,
    },
    {
      client: "codex",
      program: "codex",
      title: "Codex",
      catalog_status: "reported",
      default_efforts: ["high"],
      model_supported: true,
      models: [{ id: "gpt-5.4", display_name: "GPT-5.4", resolved_model: "gpt-5.4", default_effort: "high", efforts: ["medium", "high", "xhigh"] }],
      sign_in_status: "signed_in",
      thinking_supported: true,
      yolo_supported: true,
    },
  ],
  suggested_choices: {
    guide: { client: "claude", program: "claude", model: "claude-opus-4-6", yolo: true },
    skeptic: { client: "codex", program: "codex", model: "gpt-5.4", yolo: true },
    builder: { client: "codex", program: "codex", model: "gpt-5.4", yolo: true },
    test_writer: { client: "claude", program: "claude", model: "claude-opus-4-6", yolo: true },
  },
  build_roles: ["builder", "test_writer"],
};

function revisionFor(stage) {
  return stage === "agree" ? REV_AGREE : stage === "architecture" ? REV_READY : REV_CONFIRMED;
}

function rolesFor(stage) {
  if (stage === "request") {
    return [
      {
        role: "guide",
        handle: "architect",
        active_change_id: CHANGE_ID,
        activity: "Drafting Story flows and C4 boundaries for intake, correlator, and commander",
        has_terminal: true,
        terminal_managed: true,
        state: "working",
        attention: "none",
        assignment: "no_work",
      },
      {
        role: "skeptic",
        handle: "skeptic",
        has_terminal: false,
        terminal_managed: false,
        state: "waiting",
        attention: "none",
        assignment: "no_work",
      },
    ];
  }
  if (stage === "agree" || stage === "architecture") {
    return [
      {
        role: "guide",
        handle: "architect",
        active_change_id: CHANGE_ID,
        activity: stage === "agree" ? "Waiting for your answer on rollback_gate" : "Proposal ready to agree",
        has_terminal: true,
        terminal_managed: true,
        state: "waiting",
        attention: "none",
        assignment: "nothing_owed",
      },
      {
        role: "skeptic",
        handle: "skeptic",
        active_change_id: CHANGE_ID,
        activity: "Reviewed 4 flows and 3 service contracts",
        has_terminal: true,
        terminal_managed: true,
        state: "waiting",
        attention: "none",
        assignment: "nothing_owed",
      },
    ];
  }
  const repairing = stage === "check" || stage === "build";
  return [
    {
      role: "guide",
      handle: "architect",
      active_change_id: CHANGE_ID,
      has_terminal: true,
      terminal_managed: true,
      state: "waiting",
      attention: "none",
      assignment: "nothing_owed",
    },
    {
      role: "skeptic",
      handle: "skeptic",
      active_change_id: CHANGE_ID,
      has_terminal: true,
      terminal_managed: true,
      state: "waiting",
      attention: "none",
      assignment: "nothing_owed",
    },
    {
      role: "builder",
      handle: "builder-intake",
      service_key: "intake",
      active_change_id: CHANGE_ID,
      activity: "Service check passed",
      has_terminal: true,
      terminal_managed: true,
      state: "waiting",
      attention: "none",
      assignment: "nothing_owed",
    },
    {
      role: "builder",
      handle: "builder-correlator",
      service_key: "correlator",
      active_change_id: CHANGE_ID,
      activity: "Service check passed",
      has_terminal: true,
      terminal_managed: true,
      state: "waiting",
      attention: "none",
      assignment: "nothing_owed",
    },
    {
      role: "builder",
      handle: "builder-commander",
      service_key: "commander",
      active_change_id: CHANGE_ID,
      activity: repairing ? "Enforcing 403 on-call role check on POST /runs/{id}/approval" : "Service check passed",
      has_terminal: true,
      terminal_managed: true,
      state: repairing ? "working" : "waiting",
      attention: "none",
      assignment: "nothing_owed",
    },
    {
      role: "test_writer",
      handle: "tester",
      active_change_id: CHANGE_ID,
      activity: "4 scenarios accepted on highbay/tests-1",
      has_terminal: true,
      terminal_managed: true,
      state: "waiting",
      attention: "none",
      assignment: "nothing_owed",
    },
  ];
}

function messagesFor(stage) {
  const baseMs = Date.parse("2026-12-07T17:55:00Z");
  if (stage === "request") {
    return [
      ["you", "dana", BRIEF_TEXT, 0],
      ["guide", "architect", "Reading your request and laying out **three services** (`intake`, `correlator`, `commander`) with parallel deploy-diff and trace-anomaly workers before rollback confirmation.", 24_000],
    ].map(([sender_role, sender, text, offset], idx) => ({
      id: `${CHANNEL}:${idx + 1}`,
      target: CHANNEL,
      seq: idx + 1,
      sender_role,
      sender,
      text,
      mentions: [],
      sent_at_ms: baseMs + offset,
    }));
  }
  const list = [
    ["you", "dana", BRIEF_TEXT, 0],
    ["guide", "architect", "Drafted 4 Story flows, the 3-service C4 model (intake, correlator, commander), and pinned Decision rollback_gate.", 48_000],
    ["skeptic", "skeptic", "Reviewed the proposal: flagged finding-01 on execute_rollback so synthetic 5xx spikes cannot trigger unconfirmed Sev-1 rollbacks.", 75_000],
  ];
  if (stage !== "agree") {
    list.push(
      ["you", "dana", "Always require on-call confirmation before production canary rollbacks.", 130_000],
    );
  }
  if (stage === "build") {
    list.push(
      ["test_writer", "tester", "Accepted 4 multi-service scenarios on highbay/tests-1 including the 403 viewer approval check.", 240_000],
      ["builder", "builder-intake", "Intake alert webhook and SSE timeline handlers passed slice checks.", 280_000],
      ["builder", "builder-correlator", "Correlator parallel diagnostic_jobs workers passed slice checks.", 305_000],
    );
  }
  if (stage === "check" || stage === "approve") {
    list.push(
      ["test_writer", "tester", "Accepted 4 multi-service scenarios on highbay/tests-1 including the 403 viewer approval check.", 340_000],
      ["builder", "builder-commander", "Run 1 failed on production_rollback_requires_approval: viewer received 200 OK instead of 403 Forbidden. Tightening the on-call role check now.", 410_000],
    );
  }
  if (stage === "approve") {
    list.push(
      ["builder", "builder-commander", "Enforced on-call role check before resuming Confirmation. Run 2 passed all 4 scenarios across intake, correlator, and commander.", 540_000],
    );
  }
  return list.map(([sender_role, sender, text, offset], idx) => ({
    id: `${CHANNEL}:${idx + 1}`,
    target: CHANNEL,
    seq: idx + 1,
    sender_role,
    sender,
    text,
    mentions: [],
    sent_at_ms: baseMs + offset,
  }));
}

function buildTarget() {
  return {
    id: TARGET_ID,
    agreements: [{ change_id: CHANGE_ID, request_revision: REV_CONFIRMED }],
    project_branch: "main",
    project_commit: MAIN_COMMIT,
  };
}

function targetProgress(stage) {
  const failed = stage === "check";
  const building = stage === "build";
  return {
    target: buildTarget(),
    paused: false,
    setup: { progress: { state: "ready" } },
    running_attached_workers: [],
    unavailable_workers: [],
    ...(building
      ? {}
      : {
          assembled_commit: failed ? CANDIDATE_COMMIT_1 : CANDIDATE_COMMIT_2,
          latest_run: {
            run_id: failed ? RUN_1_ID : RUN_2_ID,
            state: failed ? "failed" : "passed",
            inputs_current: !failed,
            accepted_at: failed ? RUN_1_AT : RUN_2_AT,
          },
        }),
  };
}

function workspaceFor(stage) {
  const rev = revisionFor(stage);
  const preBuild = stage === "request" || stage === "agree" || stage === "architecture";
  const changeSummary = { change_id: CHANGE_ID, request_revision: rev, summary: SUMMARY };
  const waiting =
    stage === "agree"
      ? [
          {
            request: {
              type: "question",
              value: {
                ...changeSummary,
                decision_key: rollbackDecision.key,
                prompt: rollbackDecision.prompt,
              },
            },
          },
        ]
      : stage === "architecture"
      ? [{ request: { type: "proposal", value: changeSummary } }]
      : stage === "approve"
      ? [
          {
            request: {
              type: "verdict",
              value: {
                ...changeSummary,
                run_id: RUN_2_ID,
                target_id: TARGET_ID,
                started_at: STARTED_AT,
              },
            },
          },
        ]
      : [];

  return {
    version: `v-${stage}`,
    designing: preBuild ? [{ change_id: CHANGE_ID, summary: SUMMARY, state: stage === "request" ? "reading" : "proposal" }] : [],
    waiting,
    merged: [],
    unreadable: [],
    ready_proposals: stage === "architecture" ? [changeSummary] : [],
    ready_agreements: [],
    waiting_agreements: [],
    preparing_agreements: [],
    set_aside_agreements: [],
    agreement_summaries: preBuild ? [] : [changeSummary],
    checkable_merges: [],
    target_branch: "main",
    target_branch_commit: MAIN_COMMIT,
    ...(preBuild
      ? {}
      : {
          open_build: {
            change_id: CHANGE_ID,
            request_revision: REV_CONFIRMED,
            started_at: STARTED_AT,
            checked_slices: stage === "check" || stage === "build" ? 2 : 3,
            total_slices: 3,
            target_progress: targetProgress(stage),
          },
        }),
    team: {
      team: "incidents",
      channel: CHANNEL,
      chorus_status: "connected",
      roles: rolesFor(stage),
      recent_messages: messagesFor(stage),
      max_parallel_builders: 3,
      dismissed_notices: [],
      saved_choices: agentOptions.suggested_choices,
      conversation_version: "1",
    },
  };
}

function snapshotFor(stage) {
  const rev = revisionFor(stage);
  const asking = stage === "agree";
  const preBuild = stage === "agree" || stage === "architecture";
  return {
    subject_kind: preBuild ? "proposal" : "confirmed",
    change_id: CHANGE_ID,
    request_revision: rev,
    based_on: [],
    agreed_predecessors: [],
    head_verified: true,
    refresh_state: "succeeded",
    stale: false,
    diagnostics: [],
    model_json: modelJSON,
    system_context_views: [{ view_key: "landscape", title: "Incident Platform context" }],
    services_views: [{ view_key: "containers", title: "Incident Platform services" }],
    layout_json: "{}",
    baseline_layout_dirty: false,
    areas,
    trace_ticks: [],
    flows,
    proposal_flow_keys: flows.map((f) => f.key),
    decisions: [rollbackDecision],
    decision_answers: asking
      ? []
      : [
          {
            decision_key: rollbackDecision.key,
            status: "confirmed",
            answer: rollbackDecision.options[0].label,
            commitment: rollbackDecision.options[0].commitment,
            seen_revision: REV_AGREE,
          },
        ],
    skeptic_status: "reviewed",
    skeptic_findings: [rollbackFinding],
    defects_to_recheck: [],
    service_contracts: services,
    pulse_streams: [],
    pulse_pools: [],
    compared_with: "none",
    changes: [],
    agreement: asking
      ? {
          state: "blocked",
          blockers: [
            {
              kind: "decision",
              message: rollbackDecision.prompt,
              target_key: rollbackDecision.key,
            },
          ],
        }
      : { state: "ready", blockers: [] },
    design_docs: designDocs,
  };
}

function runResult(runID) {
  const failed = runID === RUN_1_ID;
  const scenarios = flows.map((flow) =>
    failed && flow.key === "production_rollback_requires_approval"
      ? {
          id: flow.key,
          outcome: "failed",
          error: 'POST /runs/inc_42/approval as role="viewer": expected 403 Forbidden, got 200 OK.',
          checks: [
            { name: "suspended_for_oncall_confirmation", passed: true },
            {
              name: "non_oncall_approval_rejected",
              passed: false,
              diagnostic: 'POST /runs/inc_42/approval as role="viewer": expected 403 Forbidden, got 200 OK.',
            },
          ],
        }
      : {
          id: flow.key,
          outcome: "passed",
          checks: [{ name: `${flow.key}_verified`, passed: true }],
        },
  );
  return {
    change_id: CHANGE_ID,
    request_revision: REV_CONFIRMED,
    run_id: runID,
    target_id: TARGET_ID,
    agreements: [{ change_id: CHANGE_ID, request_revision: REV_CONFIRMED, summary: SUMMARY }],
    candidate_commit: failed ? CANDIDATE_COMMIT_1 : CANDIDATE_COMMIT_2,
    suite_commit: SUITE_COMMIT,
    accepted_at: failed ? RUN_1_AT : RUN_2_AT,
    inputs_current: !failed,
    test_source: {
      source: "written_tests",
      commit: SUITE_COMMIT,
      notice: "Written by a separate Tester agent on highbay/tests-1 and run against intake, correlator, and commander.",
    },
    state: {
      type: "completed",
      value: {
        environment: "local-multi-binary",
        suite_id: "incidents_acceptance",
        report: {
          report_digest: failed ? REPORT_1_DIGEST : REPORT_2_DIGEST,
          passed: !failed,
          suite_failed: failed,
          counts: {
            required: 4,
            passed: failed ? 3 : 4,
            failed: failed ? 1 : 0,
            harness_error: 0,
            not_run: 0,
          },
          scenarios,
        },
      },
    },
  };
}

function reviewResult(runID) {
  const failed = runID === RUN_1_ID;
  return {
    ...runResult(runID),
    review: {
      approval: failed
        ? {
            state: "blocked",
            reason: "Scenario production_rollback_requires_approval failed (3 of 4 passed).",
          }
        : { state: "available" },
      binary_digests: {
        intake: "4".repeat(64),
        correlator: "5".repeat(64),
        commander: "6".repeat(64),
      },
      story_context: {
        state: "recorded",
        build_number: 1,
        build_started_at: STARTED_AT,
        checked_services: ["Incident Intake", "Signal Correlator", "Incident Commander"],
        changed_flow_keys: flows.map((f) => f.key),
        stories: [
          {
            name: "Live Incident Response",
            actors: [{ key: "oncall_engineer", title: "On-Call Engineer" }],
            flows: flows.map((f) => ({
              key: f.key,
              title: f.title,
              complete: true,
              steps: [],
              questions: [],
            })),
          },
        ],
        mapping: {
          state: "mapped",
          required_tests: flows.map((f) => ({
            scenario: f.key,
            flow_key: f.key,
            story: "Live Incident Response",
            hook: f.key,
            touching_agreements: [{ change_id: CHANGE_ID, request_revision: REV_CONFIRMED }],
          })),
        },
        test_coverage: {
          state: "recorded",
          report: 1,
          answers: [
            {
              id: rollbackDecision.key,
              question: rollbackDecision.prompt,
              answer: rollbackDecision.options[0].label,
            },
          ],
          examples: [],
          coverage_statements: flows.map((f) => ({
            scenario: f.key,
            explanation: f.examples[0].expect,
            question_ids: f.key === "production_rollback_requires_approval" ? [rollbackDecision.key] : [],
            example_ids: [],
          })),
        },
      },
    },
  };
}

function buildState(stage) {
  const inProgress = stage === "check" || stage === "build";
  return {
    change_id: CHANGE_ID,
    drafted_before_drop: false,
    build: {
      state: "started",
      answers: [],
      builder: { read: true },
      coverage_statements: [],
      examples: [],
      required_tests: [],
      required_test_count: 4,
      request_revision: REV_CONFIRMED,
      in_force: true,
      started_at: STARTED_AT,
      base_generation: 0,
      slices: [
        { service_key: "intake", state: "checked", base_generation: 0, conflict_paths: [], finding_count: 0, worker_handle: "builder-intake" },
        { service_key: "correlator", state: "checked", base_generation: 0, conflict_paths: [], finding_count: 0, worker_handle: "builder-correlator" },
        { service_key: "commander", state: inProgress ? "active" : "checked", base_generation: 0, conflict_paths: [], finding_count: 0, worker_handle: "builder-commander" },
      ],
      taking: inProgress
        ? { state: "building" }
        : {
            state: "passed",
            run_id: RUN_2_ID,
            candidate_commit: CANDIDATE_COMMIT_2,
            candidate_branch: "highbay/build-1",
            base_in_branch: true,
            tests: { source: "written_tests", branch: "highbay/tests-1", commit: SUITE_COMMIT },
          },
      test_writer: {
        read: true,
        report: 1,
        tests: {
          state: "accepted",
          commit: SUITE_COMMIT,
          checked_at: RUN_1_AT,
          not_judged: "Highbay checked that these tests build into the generated test program and declare every required scenario; it did not judge what they assert.",
        },
      },
      target_progress: targetProgress(stage),
    },
  };
}

let currentStage = "agree";
const unhandledRoutes = [];

function respondJSON(res, status, body) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "X-Highbay-UI-Build": UI_BUILD,
  });
  res.end(JSON.stringify(body));
}

const server = http.createServer((req, res) => {
  const route = new URL(req.url, "http://127.0.0.1").pathname;
  const stage = currentStage;
  const preBuild = stage === "request" || stage === "agree" || stage === "architecture";

  if (req.method === "GET" && route === "/views") {
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Highbay-UI-Build": UI_BUILD,
    });
    res.end(viewsBundle);
    return;
  }
  if (req.method === "GET" && route === "/favicon.ico") {
    res.writeHead(204);
    res.end();
    return;
  }
  if ((req.method === "POST" || req.method === "GET") && route === "/project/browser-session") {
    respondJSON(res, req.method === "POST" ? 201 : 200, {
      project_name: "incidents",
      session: "demo-session-token",
      ui_build: UI_BUILD,
      version: "v0.1.2",
    });
    return;
  }
  if (req.method === "GET" && route === "/project/update") {
    respondJSON(res, 200, {
      can_auto_update: true,
      current_version: "v0.1.2",
      latest_version: "v0.1.2",
      release_url: "https://github.com/goadesign/highbay/releases",
      update_available: false,
    });
    return;
  }
  if (req.method === "GET" && route === "/workspace/overview") {
    respondJSON(res, 200, workspaceFor(stage));
    return;
  }
  if (req.method === "GET" && route === "/team/agent-options") {
    respondJSON(res, 200, agentOptions);
    return;
  }
  if (req.method === "GET" && route === "/team/conversation") {
    respondJSON(res, 200, {
      team: "incidents",
      channel: CHANNEL,
      chorus_status: "connected",
      messages: messagesFor(stage),
    });
    return;
  }
  if (req.method === "GET" && route === "/studio/snapshot") {
    respondJSON(res, 200, snapshotFor(stage));
    return;
  }
  if (req.method === "GET" && route === `/changes/briefs/${CHANGE_ID}`) {
    respondJSON(res, 200, {
      change_id: CHANGE_ID,
      brief: BRIEF_TEXT,
      submitted_at: STARTED_AT,
      architect_read_at: STARTED_AT,
      attachments: [],
      outcomes: {
        revision: 1,
        direction: {
          system_scope: "Three-service incident response platform (intake, correlator, commander) with Pulse streams and Goa-AI.",
          outcomes: [
            "Correlate paging alerts with recent deploy diffs and trace anomalies in parallel.",
            "Require explicit on-call confirmation before rolling back any production canary.",
            "Bind tenant and responder identity server-side on error-span MCP queries.",
          ],
        },
      },
    });
    return;
  }
  if (req.method === "GET" && route === `/changes/${CHANGE_ID}/build`) {
    respondJSON(res, 200, buildState(stage));
    return;
  }
  if (req.method === "GET" && route === `/changes/${CHANGE_ID}`) {
    if (stage === "request") {
      respondJSON(res, 404, {
        id: "not_found",
        name: "not_found",
        message: "Proposal has not been saved yet.",
        fault: false,
        temporary: false,
        timeout: false,
      });
      return;
    }
    respondJSON(res, 200, {
      change_id: CHANGE_ID,
      request_revision: revisionFor(stage),
      summary: SUMMARY,
      prompt: BRIEF_TEXT,
      status: preBuild ? "needs_confirmation" : "confirmed",
      based_on: [],
      examples: [],
      preserved_behaviors: [],
      skeptic_status: "reviewed",
    });
    return;
  }
  if (req.method === "GET" && route === `/verifications/${RUN_1_ID}/review`) {
    respondJSON(res, 200, reviewResult(RUN_1_ID));
    return;
  }
  if (req.method === "GET" && route === `/verifications/${RUN_2_ID}/review`) {
    respondJSON(res, 200, reviewResult(RUN_2_ID));
    return;
  }
  if (req.method === "GET" && route === `/build/target/${TARGET_ID}/verifications`) {
    const runs = stage === "build" ? [] : stage === "check" ? [runResult(RUN_1_ID)] : [runResult(RUN_2_ID), runResult(RUN_1_ID)];
    respondJSON(res, 200, { runs, current_target_id: TARGET_ID });
    return;
  }
  if (req.method === "GET" && route === "/change-updates") {
    const timer = setTimeout(() => {
      if (!res.destroyed) respondJSON(res, 200, { version: `v-${stage}` });
    }, 5000);
    res.on("close", () => clearTimeout(timer));
    return;
  }
  unhandledRoutes.push(`${req.method} ${route}`);
  respondJSON(res, 404, {
    id: "not_found",
    name: "not_found",
    message: `Unhandled ${req.method} ${route}`,
    fault: false,
    temporary: false,
    timeout: false,
  });
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const { port } = server.address();

const SIZES = {
  desktop: { width: 1280, height: 860, scale: 2 },
  mobile: { width: 390, height: 740, scale: 2 },
};

const ROUTES = {
  request: `/views?change=${CHANGE_ID}`,
  agree: `/views?change=${CHANGE_ID}&revision=${REV_AGREE}&decision=rollback_gate`,
  architecture: `/views?change=${CHANGE_ID}&revision=${REV_READY}&view=architecture&diagram=containers`,
  build: `/views?change=${CHANGE_ID}`,
  check: `/views?change=${CHANGE_ID}&verdict=${RUN_1_ID}`,
  approve: `/views?change=${CHANGE_ID}&verdict=${RUN_2_ID}`,
};

const cdpURL = process.env.PLAYWRIGHT_CDP_URL;
const browser = cdpURL ? await chromium.connectOverCDP(cdpURL) : await chromium.launch({ channel: "chrome" });
const pins = {};
const pageErrors = [];

try {
  for (const stage of ["request", "agree", "architecture", "build", "check", "approve"]) {
    currentStage = stage;
    pins[stage] = {};
    for (const theme of ["light", "dark"]) {
      for (const [sizeName, spec] of Object.entries(SIZES)) {
        const context = await browser.newContext({
          viewport: { width: spec.width, height: spec.height },
          deviceScaleFactor: spec.scale,
          colorScheme: theme,
          locale: "en-US",
          timezoneId: "UTC",
        });
        const page = await context.newPage();
        await page.clock.setFixedTime(new Date("2026-12-07T18:10:30Z"));
        page.on("pageerror", (err) => pageErrors.push(`${stage}/${sizeName}/${theme}: ${err.message}`));

        await page.goto(`http://127.0.0.1:${port}${ROUTES[stage]}#link=demo-link`, {
          waitUntil: "domcontentloaded",
          timeout: 60000,
        });

        if (stage === "request") {
          await page.waitForSelector('main[data-view="brief"]', { state: "visible", timeout: 10000 });
          await page.getByText("What the proposal will cover", { exact: false }).first().waitFor({ state: "visible", timeout: 10000 });
          await page.waitForTimeout(200);
        } else if (stage === "agree") {
          await page.waitForSelector(".ui-question-card", { state: "visible", timeout: 10000 });
          const firstOption = page.locator(".ui-question-card .ui-question-option").first();
          if ((await firstOption.count()) > 0) {
            await firstOption.click();
          }
          await page.waitForTimeout(200);
        } else if (stage === "architecture") {
          await page.waitForSelector(".ui-design-diagram svg text", { state: "visible", timeout: 10000 });
          await page.waitForTimeout(400);
          const fitBtn = page.locator(".ui-design-diagram .mdl-zoom-whole");
          if ((await fitBtn.count()) > 0) {
            await fitBtn.click();
            await page.waitForTimeout(200);
          }
        } else if (stage === "build") {
          await page.waitForSelector('main[data-view="build"]', { state: "visible", timeout: 10000 });
          await page.getByText("commander", { exact: false }).first().waitFor({ state: "visible", timeout: 10000 });
          await page.waitForTimeout(200);
        } else if (stage === "check") {
          await page.waitForSelector('main[data-view="verdict"]', { state: "visible", timeout: 10000 });
          await page.getByText("POST /runs/inc_42/approval", { exact: false }).first().waitFor({ state: "visible", timeout: 10000 });
          await page.waitForTimeout(200);
        } else if (stage === "approve") {
          await page.waitForSelector('main[data-view="verdict"]', { state: "visible", timeout: 10000 });
          await page.getByRole("button", { name: "Approve and merge" }).waitFor({ state: "visible", timeout: 10000 });
          await page.waitForTimeout(200);
        }

        await page.evaluate(() => {
          if (document.activeElement instanceof HTMLElement) {
            document.activeElement.blur();
          }
          window.scrollTo({ top: 0, behavior: "instant" });
          document.documentElement.scrollTop = 0;
          document.body.scrollTop = 0;
          for (const el of document.querySelectorAll("main, .workspace-shell, .workspace-stage")) {
            if (el instanceof HTMLElement) {
              el.scrollTop = 0;
            }
          }
        });
        await page.waitForTimeout(150);

        const baseName = `${stage}-${sizeName}-${theme}`;
        const pngPath = path.join(__dirname, `${baseName}.png`);
        const webpPath = path.join(OUT_IMG_DIR, `${baseName}.webp`);
        await page.screenshot({ path: pngPath, fullPage: false });
        execFileSync("cwebp", ["-quiet", "-q", "85", "-m", "6", pngPath, "-o", webpPath]);
        fs.unlinkSync(pngPath);

        const sizeKb = (fs.statSync(webpPath).size / 1024).toFixed(1);
        pins[stage][`${sizeName}-${theme}`] = { sizeKb: +sizeKb };
        console.log(`${baseName}.webp (${sizeKb} KB)`);
        await context.close();
      }
    }
  }

  if (pageErrors.length > 0 || unhandledRoutes.length > 0) {
    throw new Error(
      `capture errors: pageErrors=${JSON.stringify(pageErrors)} unhandledRoutes=${JSON.stringify(unhandledRoutes)}`,
    );
  }
  fs.writeFileSync(path.join(__dirname, "pins.json"), JSON.stringify(pins, null, 2) + "\n");
} finally {
  await browser.close();
  server.closeAllConnections();
  server.close();
}
