// capture.mjs renders the real Highbay System Studio single-page bundle
// (internal/controlplane/checkpoint.html from github.com/goadesign/highbay)
// across the four stages shown on goa.design/highbay/ (Agree, Architecture,
// Verify [Run 1 failed], and Approve [Run 2 verified]) in light and dark themes
// at desktop (1280x860 @ 2x, showing the sticky Chorus Team rail) and mobile
// (390x740 @ 2x), writing optimized WebP assets to static/img/highbay/.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");
const HIGHBAY_DIR = process.env.HIGHBAY || path.resolve(REPO_ROOT, "../highbay");
const CHECKPOINT_HTML = path.join(HIGHBAY_DIR, "internal/controlplane/checkpoint.html");
const FIXTURES_DIR = path.join(HIGHBAY_DIR, "ui/checkpoint/src/fixtures");
const OUT_IMG_DIR = path.join(REPO_ROOT, "static/img/highbay");

if (!fs.existsSync(CHECKPOINT_HTML)) {
  throw new Error(`checkpoint.html not found at ${CHECKPOINT_HTML}; set HIGHBAY=/path/to/highbay`);
}
fs.mkdirSync(OUT_IMG_DIR, { recursive: true });

const checkpointBody = fs.readFileSync(CHECKPOINT_HTML, "utf8");
const baseOpen = JSON.parse(fs.readFileSync(path.join(FIXTURES_DIR, "4_open_decisions_skeptic.json"), "utf8"));
const baseReady = JSON.parse(fs.readFileSync(path.join(FIXTURES_DIR, "6_ready_to_agree.json"), "utf8"));
const baseBuild = JSON.parse(fs.readFileSync(path.join(FIXTURES_DIR, "7_building_slices.json"), "utf8"));
const baseBuildWs = JSON.parse(fs.readFileSync(path.join(FIXTURES_DIR, "7_building_slices.workspace.json"), "utf8"));

const CHANGE_ID = "chg-incidents";
const REV_AGREE = baseOpen.studio.request_revision;
const REV_READY = baseReady.studio.request_revision;
const REV_CONFIRMED = baseBuild.studio.request_revision;
const RUN_1_ID = "run-incidents-001";
const RUN_2_ID = "run-incidents-002";
const CANDIDATE_COMMIT_1 = "61d04b8e2f91c73a40e5b8129c3f7a104e82d9c3";
const CANDIDATE_COMMIT_2 = "b92e4d108b74d12f9c3e65018ab42f9103c7d8e1";
const SUITE_COMMIT = "5be07f193c62e84a10b29f473cd81e5264a9b0c2";
const REPORT_1_DIGEST = "2c94e108b7d34a62f0915c8e3d72a4109f68b2e1c4a7d093e5b8c102f4a6d9e1";
const REPORT_2_DIGEST = "8f31d904c2a17e6b5409f3c1e82d7a4b9061c3e2f5a8d104b7c9e203a6f1d8b4";
const UI_BUILD = "studio-3b145877";

const TEST_SOURCE = {
  source: "written_tests",
  commit: SUITE_COMMIT,
  notice: "Written by a separate Tester agent on highbay/tests-1 and run against intake, correlator, and commander.",
};

function makeState(stage) {
  const isAgree = stage === "agree";
  const isArch = stage === "architecture";
  const isCheck = stage === "check";
  const isApprove = stage === "approve";

  const isPreBuild = isAgree || isArch;
  const baseFixture = isAgree ? baseOpen : isArch ? baseReady : baseBuild;
  const studio = structuredClone(baseFixture.studio);
  const change = structuredClone(baseFixture.change);
  const team = structuredClone(baseFixture.team);

  for (const r of team.roles) {
    r.terminal_managed = false;
  }

  if (!isPreBuild) {
    team.roles = [
      {
        role: "guide",
        handle: "architect",
        active_change_id: CHANGE_ID,
        has_terminal: true,
        terminal_managed: false,
        state: "waiting",
        attention: "none",
        assignment: "nothing_owed",
      },
      {
        role: "skeptic",
        handle: "skeptic",
        active_change_id: CHANGE_ID,
        activity: "Reviewed 2 findings",
        has_terminal: true,
        terminal_managed: false,
        state: "waiting",
        attention: "none",
        assignment: "nothing_owed",
      },
      {
        role: "builder",
        handle: "builder-intake",
        service_key: "intake",
        active_change_id: CHANGE_ID,
        activity: "Slice check passed",
        has_terminal: true,
        terminal_managed: false,
        state: "waiting",
        attention: "none",
        assignment: "nothing_owed",
      },
      {
        role: "builder",
        handle: "builder-correlator",
        service_key: "correlator",
        active_change_id: CHANGE_ID,
        activity: "Slice check passed",
        has_terminal: true,
        terminal_managed: false,
        state: "waiting",
        attention: "none",
        assignment: "nothing_owed",
      },
      {
        role: "builder",
        handle: "builder-commander",
        service_key: "commander",
        active_change_id: CHANGE_ID,
        activity: isCheck ? "Fixing 403 oncall role check" : "Slice check passed",
        has_terminal: true,
        terminal_managed: false,
        state: isCheck ? "working" : "waiting",
        attention: "none",
        assignment: "nothing_owed",
      },
      {
        role: "test_writer",
        handle: "tester",
        active_change_id: CHANGE_ID,
        activity: "4 scenarios accepted on highbay/tests-1",
        has_terminal: true,
        terminal_managed: false,
        state: "waiting",
        attention: "none",
        assignment: "nothing_owed",
      },
    ];
  }

  const build = isPreBuild
    ? { change_id: CHANGE_ID, drafted_before_drop: false, build: { state: "not_started" } }
    : (() => {
        const b = structuredClone(baseBuild.build);
        b.build.test_writer.tests.commit = SUITE_COMMIT;
        b.build.slices = [
          {
            base_generation: 1,
            branch: "highbay/build-1-intake",
            finding_count: 0,
            last_check_at: "2026-12-02T18:03:00Z",
            last_check_passed: true,
            service_key: "intake",
            slice_commit: CANDIDATE_COMMIT_1,
            state: "checked",
            worker_handle: "builder-intake",
          },
          {
            base_generation: 1,
            branch: "highbay/build-1-correlator",
            finding_count: 0,
            last_check_at: "2026-12-02T18:04:00Z",
            last_check_passed: true,
            service_key: "correlator",
            slice_commit: CANDIDATE_COMMIT_1,
            state: "checked",
            worker_handle: "builder-correlator",
          },
          {
            base_generation: 1,
            branch: "highbay/build-1-commander",
            finding_count: isCheck ? 1 : 0,
            last_check_at: "2026-12-02T18:05:00Z",
            last_check_passed: !isCheck,
            service_key: "commander",
            slice_commit: isApprove ? CANDIDATE_COMMIT_2 : CANDIDATE_COMMIT_1,
            state: isCheck ? "needs_changes" : "checked",
            worker_handle: "builder-commander",
          },
        ];
        b.build.builder.head_commit = isApprove ? CANDIDATE_COMMIT_2 : CANDIDATE_COMMIT_1;
        b.build.taking = isApprove
          ? {
              state: "passed",
              run_id: RUN_2_ID,
              candidate_commit: CANDIDATE_COMMIT_2,
              candidate_branch: "highbay/build-1",
              base_in_branch: true,
              tests: {
                source: "written_tests",
                branch: "highbay/tests-1",
                commit: SUITE_COMMIT,
              },
            }
          : { state: "building" };
        return b;
      })();

  const changes = {
    approval_available: isApprove,
    build_paused: false,
    build_queue: baseBuildWs.changes.build_queue,
    target_branch: "main",
    version: `v-${stage}`,
    ...(isPreBuild
      ? {}
      : {
          open_build: {
            change_id: CHANGE_ID,
            request_revision: REV_CONFIRMED,
            started_at: "2026-12-02T18:00:00Z",
          },
        }),
    changes: [
      {
        change_id: CHANGE_ID,
        request_revision: isAgree ? REV_AGREE : isArch ? REV_READY : REV_CONFIRMED,
        saved_at: "2026-12-02T17:58:00Z",
        status: change.status,
        summary: change.summary,
        ...(isCheck
          ? {
              latest_verification: {
                inputs_current: true,
                run_id: RUN_1_ID,
                state: "failed",
              },
            }
          : isApprove
          ? {
              latest_verification: {
                inputs_current: true,
                run_id: RUN_2_ID,
                state: "passed",
              },
            }
          : {}),
      },
      ...baseBuildWs.changes.changes.slice(1),
    ],
  };

  const failedReport = {
    report_digest: REPORT_1_DIGEST,
    passed: false,
    suite_failed: false,
    counts: { required: 4, passed: 3, failed: 1, harness_error: 0, not_run: 0 },
    scenarios: [
      {
        id: "auto_triage_and_rollback",
        outcome: "passed",
        checks: [{ name: "paused_at_confirmation_and_rolled_back", passed: true }],
      },
      {
        id: "bounded_triage_and_tenant_guard",
        outcome: "passed",
        checks: [
          { name: "spoofed_responder_id_ignored", passed: true },
          { name: "bounded_25_error_spans_page", passed: true },
        ],
      },
      {
        id: "staging_rollback_heals",
        outcome: "passed",
        checks: [{ name: "rolled_back_without_paging", passed: true }],
      },
      {
        id: "production_rollback_requires_approval",
        outcome: "failed",
        checks: [
          { name: "suspended_for_oncall_confirmation", passed: true },
          {
            name: "non_oncall_approval_rejected",
            passed: false,
            diagnostic: 'POST /runs/inc_42/approval as role="viewer": expected 403 Forbidden, got 200 OK.',
          },
        ],
      },
    ],
  };

  const passedReport = {
    report_digest: REPORT_2_DIGEST,
    passed: true,
    suite_failed: false,
    counts: { required: 4, passed: 4, failed: 0, harness_error: 0, not_run: 0 },
    scenarios: [
      {
        id: "auto_triage_and_rollback",
        outcome: "passed",
        checks: [{ name: "paused_at_confirmation_and_rolled_back", passed: true }],
      },
      {
        id: "bounded_triage_and_tenant_guard",
        outcome: "passed",
        checks: [
          { name: "spoofed_responder_id_ignored", passed: true },
          { name: "bounded_25_error_spans_page", passed: true },
        ],
      },
      {
        id: "staging_rollback_heals",
        outcome: "passed",
        checks: [{ name: "rolled_back_without_paging", passed: true }],
      },
      {
        id: "production_rollback_requires_approval",
        outcome: "passed",
        checks: [
          { name: "suspended_for_oncall_confirmation", passed: true },
          { name: "non_oncall_approval_rejected", passed: true },
        ],
      },
    ],
  };

  const run1Status = {
    run_id: RUN_1_ID,
    change_id: CHANGE_ID,
    request_revision: REV_CONFIRMED,
    candidate_commit: CANDIDATE_COMMIT_1,
    suite_commit: SUITE_COMMIT,
    accepted_at: "2026-12-02T18:06:20Z",
    inputs_current: true,
    test_source: TEST_SOURCE,
    state: {
      type: "completed",
      value: {
        suite_id: "incidents_acceptance",
        environment: "sim",
        report: failedReport,
      },
    },
  };

  const run2Status = {
    run_id: RUN_2_ID,
    change_id: CHANGE_ID,
    request_revision: REV_CONFIRMED,
    candidate_commit: CANDIDATE_COMMIT_2,
    suite_commit: SUITE_COMMIT,
    accepted_at: "2026-12-02T18:09:45Z",
    inputs_current: true,
    test_source: TEST_SOURCE,
    state: {
      type: "completed",
      value: {
        suite_id: "incidents_acceptance",
        environment: "sim",
        report: passedReport,
      },
    },
  };

  const storyContext = {
    state: "recorded",
    build_number: 1,
    build_started_at: "2026-12-02T18:00:00Z",
    stories: [
      {
        name: "Live Incident Response",
        description: "Ingests paging alerts, correlates deploy diffs and error spans in parallel, and gates canary rollbacks behind on-call confirmation.",
        actors: [{ key: "oncall_engineer", title: "On-Call Engineer" }],
        flows: [],
      },
    ],
    mapping: {
      state: "mapped",
      required_tests: [
        {
          story: "Live Incident Response",
          flow_key: "auto_triage_and_rollback",
          scenario: "auto_triage_and_rollback",
          hook: "AutoTriageAndRollback",
        },
        {
          story: "Live Incident Response",
          flow_key: "bounded_triage_and_tenant_guard",
          scenario: "bounded_triage_and_tenant_guard",
          hook: "BoundedTriageAndTenantGuard",
        },
        {
          story: "Live Incident Response",
          flow_key: "staging_rollback_heals",
          scenario: "staging_rollback_heals",
          hook: "StagingRollbackHeals",
        },
        {
          story: "Live Incident Response",
          flow_key: "production_rollback_requires_approval",
          scenario: "production_rollback_requires_approval",
          hook: "ProductionRollbackRequiresApproval",
        },
      ],
    },
    test_coverage: {
      state: "recorded",
      report: 1,
      answers: [
        {
          id: "rollback_gate",
          question: "Should canary rollback require human responder confirmation during Sev-1?",
          answer: "Always require on-call confirmation before rollback",
        },
      ],
      examples: baseBuild.build.build.examples,
      coverage_statements: [
        {
          scenario: "production_rollback_requires_approval",
          question_ids: ["rollback_gate"],
          example_ids: ["check_01"],
          explanation: "Asserts viewer approval returns 403 Forbidden and executes zero rollbacks until on-call confirms.",
        },
      ],
    },
  };

  const run1Review = {
    ...run1Status,
    review: {
      approval: {
        state: "blocked",
        reason: "Scenario production_rollback_requires_approval failed (3 of 4 passed).",
      },
      story_context: storyContext,
    },
  };

  const run2Review = {
    ...run2Status,
    review: {
      approval: {
        state: "available",
      },
      story_context: storyContext,
    },
  };

  const baseMs = Date.parse("2026-12-02T17:55:00Z");
  const messages = [
    {
      id: "#incidents:1",
      seq: 1,
      target: "#incidents",
      sender: "dana",
      sender_role: "you",
      text: "Build an incident platform: correlate deploys and bounded error spans, and require on-call confirmation before production rollbacks.",
      sent_at_ms: baseMs,
    },
    {
      id: "#incidents:2",
      seq: 2,
      target: "#incidents",
      sender: "architect",
      sender_role: "guide",
      model: "Claude Opus 4.6",
      reply_to: 1,
      text: "Drafted Flows, 3-service C4 model (intake, correlator, commander), and pinned Decision rollback_gate.",
      sent_at_ms: baseMs + 48_000,
    },
    {
      id: "#incidents:3",
      seq: 3,
      target: "#incidents",
      sender: "skeptic",
      sender_role: "skeptic",
      model: "gpt-5.4",
      text: "Flagged finding_01 on execute_rollback: unconfirmed Sev-1 auto-rollback risks cascading outage on synthetic 5xx spikes.",
      sent_at_ms: baseMs + 72_000,
    },
  ];

  if (!isPreBuild) {
    messages.push(
      {
        id: "#incidents:4",
        seq: 4,
        target: "#incidents",
        sender: "dana",
        sender_role: "you",
        text: "Agreed: always require on-call confirmation before production rollbacks.",
        sent_at_ms: baseMs + 135_000,
      },
      {
        id: "#incidents:5",
        seq: 5,
        target: "#incidents",
        sender: "architect",
        sender_role: "guide",
        model: "Claude Opus 4.6",
        reply_to: 4,
        text: "Base commit locked. highbay gen compiled intake HTTP/MCP, correlator gRPC/Pulse, and commander clients.",
        sent_at_ms: baseMs + 165_000,
      },
    );
  }
  if (isCheck || isApprove) {
    messages.push(
      {
        id: "#incidents:6",
        seq: 6,
        target: "#incidents",
        sender: "tester",
        sender_role: "test_writer",
        model: "Claude Sonnet 4.6",
        text: "Accepted 4 scenarios on highbay/tests-1 including 403 non-oncall approval check.",
        sent_at_ms: baseMs + 390_000,
      },
      {
        id: "#incidents:7",
        seq: 7,
        target: "#incidents",
        sender: "builder-commander",
        sender_role: "builder",
        model: "gpt-5.4",
        text: "Run 1 failed on production_rollback_requires_approval: viewer got 200 OK instead of 403 Forbidden.",
        sent_at_ms: baseMs + 440_000,
      },
    );
  }
  if (isApprove) {
    messages.push({
      id: "#incidents:8",
      seq: 8,
      target: "#incidents",
      sender: "builder-commander",
      sender_role: "builder",
      model: "gpt-5.4",
      text: "Enforced oncall role check before Confirmation resume. Run 2 passed all 4 scenarios across intake, correlator, and commander.",
      sent_at_ms: baseMs + 585_000,
    });
  }

  const conversation = {
    team: "incidents",
    channel: "#incidents",
    chorus_status: "connected",
    messages,
  };

  const options = {
    build_roles: ["builder", "test_writer"],
    agents: [
      {
        client: "claude",
        program: "claude",
        title: "Claude Code",
        models: ["claude-sonnet-4-6", "claude-opus-4-6"],
        efforts: ["medium", "high"],
        model_supported: true,
        thinking_supported: true,
        yolo_supported: true,
        headless_supported: true,
      },
      {
        client: "codex",
        program: "codex",
        title: "Codex",
        models: ["gpt-5.4"],
        efforts: ["medium", "high"],
        model_supported: true,
        thinking_supported: true,
        yolo_supported: true,
        headless_supported: true,
      },
    ],
  };

  const runs = isCheck ? [run1Status] : isApprove ? [run2Status, run1Status] : [];

  return {
    studio,
    change,
    changes,
    build,
    team,
    conversation,
    options,
    runs,
    run1Status,
    run2Status,
    run1Review,
    run2Review,
  };
}

let currentStage = "agree";

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  const p = url.pathname;
  const state = makeState(currentStage);

  const json = (status, body) => {
    const payload = JSON.stringify(body);
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "X-Highbay-UI-Build": UI_BUILD,
    });
    res.end(payload);
  };

  if (req.method === "GET" && p === "/views") {
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Highbay-UI-Build": UI_BUILD,
    });
    res.end(checkpointBody);
    return;
  }
  if (req.method === "GET" && p === "/favicon.ico") {
    res.writeHead(204);
    res.end();
    return;
  }
  if ((req.method === "POST" || req.method === "GET") && p === "/project/browser-session") {
    json(req.method === "POST" ? 201 : 200, {
      project_name: "incidents",
      session: "demo-session-token",
      ui_build: UI_BUILD,
      version: "v0.1.0",
    });
    return;
  }
  if (req.method === "GET" && p === "/project/update") {
    json(200, {
      can_auto_update: true,
      current_version: "v0.1.0",
      latest_version: "v0.1.0",
      release_url: "https://github.com/goadesign/highbay/releases/tag/v0.1.0",
      update_available: false,
    });
    return;
  }
  if (req.method === "GET" && p === "/studio/snapshot") {
    json(200, state.studio);
    return;
  }
  if (req.method === "POST" && p === "/studio/layout") {
    json(200, { saved: true });
    return;
  }
  if (req.method === "GET" && p === "/changes") {
    json(200, state.changes);
    return;
  }
  if (req.method === "GET" && p === "/change-updates") {
    req.on("close", () => {});
    return;
  }
  if (req.method === "GET" && p === `/changes/${CHANGE_ID}`) {
    json(200, state.change);
    return;
  }
  if (req.method === "GET" && p === `/changes/${CHANGE_ID}/build`) {
    json(200, state.build);
    return;
  }
  if (req.method === "GET" && p === `/changes/${CHANGE_ID}/build/findings`) {
    json(200, {
      change_id: CHANGE_ID,
      checked_at: "2026-12-02T18:02:30Z",
      findings: [],
      report: 1,
      request_revision: REV_CONFIRMED,
      started_at: "2026-12-02T18:00:00Z",
    });
    return;
  }
  if (req.method === "GET" && p === "/team") {
    json(200, state.team);
    return;
  }
  if (req.method === "GET" && p === "/team/conversation") {
    json(200, state.conversation);
    return;
  }
  if (req.method === "GET" && p === "/team/agent-options") {
    json(200, state.options);
    return;
  }
  if (req.method === "GET" && p === "/workspace/story/refresh") {
    json(200, { state: "succeeded", draft_folder: ".highbay-draft", message: "Story ready.", stories: [] });
    return;
  }
  if (req.method === "GET" && p === `/changes/${CHANGE_ID}/verifications`) {
    json(200, { change_id: CHANGE_ID, runs: state.runs });
    return;
  }
  if (req.method === "GET" && p === `/verifications/${RUN_1_ID}`) {
    json(200, state.run1Status);
    return;
  }
  if (req.method === "GET" && p === `/verifications/${RUN_1_ID}/review`) {
    json(200, state.run1Review);
    return;
  }
  if (req.method === "GET" && p === `/verifications/${RUN_2_ID}`) {
    json(200, state.run2Status);
    return;
  }
  if (req.method === "GET" && p === `/verifications/${RUN_2_ID}/review`) {
    json(200, state.run2Review);
    return;
  }
  if (req.method === "GET" && p === "/live-target") {
    json(200, { live_target: { state: "none" } });
    return;
  }
  if (req.method === "GET" && p === "/cp1/model") {
    json(200, { connection: { kind: "none" } });
    return;
  }
  if (req.method === "GET" && p === "/traces") {
    json(200, { has_more: false, spans: [] });
    return;
  }
  console.error("UNHANDLED:", req.method, p);
  json(404, { id: "not_found", name: "not_found", message: `Unhandled ${req.method} ${p}`, fault: false, temporary: false, timeout: false });
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const { port } = server.address();

const SIZES = {
  desktop: { width: 1280, height: 860, scale: 2 },
  mobile: { width: 390, height: 740, scale: 2 },
};

const browser = await chromium.launch({ channel: "chrome" });
const pins = {};

try {
  for (const stage of ["agree", "architecture", "check", "approve"]) {
    currentStage = stage;
    pins[stage] = {};
    for (const theme of ["light", "dark"]) {
      for (const [sizeName, spec] of Object.entries(SIZES)) {
        const viewport = { width: spec.width, height: spec.height };
        const context = await browser.newContext({
          viewport,
          deviceScaleFactor: spec.scale,
          colorScheme: theme,
          locale: "en-US",
          timezoneId: "UTC",
        });
        const page = await context.newPage();
        page.on("pageerror", (err) => console.error(`PAGEERROR [${stage}/${sizeName}/${theme}]:`, err));
        await page.goto(`http://127.0.0.1:${port}/views#link=demo-link`, { waitUntil: "domcontentloaded" });
        await page.evaluate((t) => {
          document.documentElement.dataset.theme = t;
        }, theme);
        await page.waitForSelector(".studio-workstreams", { state: "visible", timeout: 8000 });
        await page.locator(".studio-workstreams").click();
        await page.waitForSelector(`li[data-change-id="${CHANGE_ID}"] .studio-change-open`, { state: "visible", timeout: 8000 });
        await page.locator(`li[data-change-id="${CHANGE_ID}"] .studio-change-open`).click();
        await page.waitForSelector(`.studio[data-subject="${CHANGE_ID}"]`, { state: "visible", timeout: 8000 });

        if (stage === "agree") {
          await page.waitForSelector(".studio-decision", { state: "visible", timeout: 8000 });
          const firstRadio = page.locator('.studio-decision input[type="radio"]').first();
          if ((await firstRadio.count()) > 0) {
            await firstRadio.click();
          }
          await page.waitForTimeout(300);
        } else if (stage === "architecture") {
          await page.locator("#studio-tab-system").click();
          await page.waitForSelector("#studio-pane-system .mdl-zoom-in", { state: "visible", timeout: 8000 });
          await page.waitForTimeout(700);
          await page.locator("#studio-pane-system .mdl-zoom-whole").click();
          await page.waitForTimeout(150);
          for (let i = 0; i < 4; i++) {
            await page.locator("#studio-pane-system .mdl-zoom-in").click();
            await page.waitForTimeout(80);
          }
          await page.waitForTimeout(250);
        } else if (stage === "check") {
          await page.waitForSelector(".studio-show-evidence", { state: "visible", timeout: 8000 });
          await page.locator(".studio-show-evidence").click();
          await page.waitForSelector(".studio-evidence", { state: "visible", timeout: 8000 });
          await page.waitForTimeout(350);
        } else if (stage === "approve") {
          await page.waitForSelector(".studio-show-evidence", { state: "visible", timeout: 8000 });
          await page.locator(".studio-show-evidence").click();
          await page.waitForSelector(".studio-evidence-land", { state: "visible", timeout: 8000 });
          await page.evaluate(() => {
            const drawer = document.querySelector(".studio-evidence");
            if (drawer instanceof HTMLElement) {
              drawer.scrollTop = 0;
            }
          });
          await page.waitForTimeout(350);
        }

        await page.evaluate(() => {
          if (document.activeElement instanceof HTMLElement) {
            document.activeElement.blur();
          }
          const chatFeed = document.querySelector("#highbay-conversation-messages");
          if (chatFeed) {
            chatFeed.scrollTop = chatFeed.scrollHeight;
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

  fs.writeFileSync(path.join(__dirname, "pins.json"), JSON.stringify(pins, null, 2) + "\n");
} finally {
  await browser.close();
  server.close();
}
