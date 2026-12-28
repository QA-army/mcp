import { describe, expect, it, vi } from "vitest";
import {
  normalizeFreeTierStatus,
  normalizePrVerification,
  QaArmyApiClient,
  QaArmyApiError,
  resolveCanonicalApiBaseUrl,
  sanitizeEvidenceCatalog,
} from "../src/api.js";
import { projectStepOutcomes, RUN_EVENTS_V2_MEDIA_TYPE, STEP_OUTCOME_EVENT_KINDS } from "../src/run-steps.js";

const WORKSPACE_ID = `wsp_${"1".repeat(32)}`;
const PROJECT_ID = `prj_${"2".repeat(32)}`;
const TEST_ID = `tst_${"3".repeat(32)}`;
const RUN_ID = `run_${"4".repeat(32)}`;
const PR_VERIFICATION_ID = `prv_${"5".repeat(32)}`;

function validRunObject(status: "READY" | "PASSED" | "FAILED" | "ERROR" | "CANCELLED" = "PASSED") {
  return {
    id: RUN_ID,
    status,
    workspace_id: WORKSPACE_ID,
    project_id: PROJECT_ID,
    test_group_id: null,
    test_id: TEST_ID,
    run_url: `https://app.qa.army/dashboard/acme/projects/${PROJECT_ID}/tests/${TEST_ID}/runs/${RUN_ID}`,
    context_schema_version: 5,
    context_hash: `sha256:${"a".repeat(64)}`,
    resolved_at: "2026-12-07T00:00:00.000Z",
    started_at: "2026-12-07T00:00:01.000Z",
    completed_at: "2026-12-07T00:00:11.000Z",
    cancellation_requested_at: null,
    outcome_summary: status === "PASSED" ? "All assertions passed." : "Checkout assertion failed.",
  };
}

describe("resolveCanonicalApiBaseUrl", () => {
  it("defaults to https://api.qa.army and permits localhost HTTP for tests", () => {
    expect(resolveCanonicalApiBaseUrl(undefined)).toBe("https://api.qa.army");
    expect(resolveCanonicalApiBaseUrl("https://api.qa.army/")).toBe("https://api.qa.army");
    expect(resolveCanonicalApiBaseUrl("http://localhost:4010")).toBe("http://localhost:4010");
    expect(resolveCanonicalApiBaseUrl("http://127.0.0.1:4010")).toBe("http://127.0.0.1:4010");
  });

  it("rejects non-HTTPS non-localhost origins, credentials, paths, and queries", () => {
    for (const bad of [
      "http://api.qa.army",
      "https://user:pass@api.qa.army",
      "https://api.qa.army/v1",
      "https://api.qa.army?foo=bar",
      "https://api.qa.army#frag",
      "ftp://api.qa.army",
      "not-a-url",
    ]) {
      expect(() => resolveCanonicalApiBaseUrl(bad)).toThrow();
    }
  });
});

describe("QaArmyApiClient", () => {
  it("keeps the reason from a problem+json title, so an agent can fix a refused Run", async () => {
    const reason = "This Test has nothing to check, so it can never pass. Add an assert step that says what should be visible, or an expected result on an action, then run it again.";
    const fetchMock = vi.fn<typeof fetch>(async () =>
      new Response(
        JSON.stringify({ type: "https://app.qa.army/problems/validation_error", title: reason, status: 400, code: "validation_error" }),
        { status: 400, headers: { "content-type": "application/problem+json" } },
      ),
    );
    const client = new QaArmyApiClient("https://api.qa.army", fetchMock);
    await expect(client.operation("token", "/v1/runs", { method: "POST", body: { test_id: "tst_x" }, idempotencyKey: "req_key_12345678" }))
      .rejects.toThrow(`QA.army API request failed (400, validation_error): ${reason.slice(0, 240)}`);
  });

  it("forwards bearer token, preserves idempotency and version headers, and never leaks tokens in errors", async () => {
    const secretToken = "workos_secret_jwt_token_value";
    const fetchMock = vi.fn<typeof fetch>(async () =>
      new Response(
        JSON.stringify({
          code: "workspace_plan_limit_reached",
          remediation: `Upgrade plan or verify Bearer ${secretToken}`,
        }),
        { status: 403, headers: { "content-type": "application/json" } },
      ),
    );
    const client = new QaArmyApiClient("https://api.qa.army", fetchMock);

    let caught: unknown;
    try {
      await client.operation(secretToken, "/v1/tests/tst_x", {
        method: "PUT",
        body: { name: "Checkout" },
        version: 4,
        idempotencyKey: "req_key_12345678",
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(QaArmyApiError);
    const err = caught as QaArmyApiError;
    expect(err.status).toBe(403);
    expect(err.code).toBe("workspace_plan_limit_reached");
    expect(err.message).not.toContain(secretToken);
    expect(err.message).toContain("[REDACTED]");

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://api.qa.army/v1/tests/tst_x");
    expect(init?.redirect).toBe("error");
    expect(init?.headers).toMatchObject({
      authorization: `Bearer ${secretToken}`,
      "if-match": "4",
      "idempotency-key": "req_key_12345678",
    });
  });

  it("passes a 503 platform runner error through with its server message", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      new Response(
        JSON.stringify({ code: "dependency_unavailable", message: "platform runner not yet available" }),
        { status: 503, headers: { "content-type": "application/json" } },
      ),
    );
    const client = new QaArmyApiClient("https://api.qa.army", fetchMock);
    await expect(client.createRun("token", TEST_ID, "run-key-0001", "ios")).rejects.toThrow(
      /503, dependency_unavailable.*platform runner not yet available/,
    );
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({ test_id: TEST_ID, platform: "ios" });
  });

  it("rejects Run receipts with untrusted run_url or missing context_hash", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      new Response(
        JSON.stringify({
          run: {
            ...validRunObject("PASSED"),
            run_url: `https://evil.example/dashboard/acme/projects/${PROJECT_ID}/tests/${TEST_ID}/runs/${RUN_ID}`,
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    const client = new QaArmyApiClient("https://api.qa.army", fetchMock);
    await expect(client.getRun("token", RUN_ID)).rejects.toThrow("invalid Run URL");
  });

  it("strips signed S3 URLs from evidence metadata", () => {
    const sanitized = sanitizeEvidenceCatalog(
      {
        evidence: [
          {
            evidence_id: `evd_${"a".repeat(32)}`,
            run_id: RUN_ID,
            attempt: 1,
            replay_part: 1,
            type: "replay",
            media_type: "video/webm",
            sha256: "b".repeat(64),
            byte_size: 4096,
            captured_at: "2026-12-07T00:00:10.000Z",
            signed_url: "https://bucket.s3.amazonaws.com/replay.webm?X-Amz-Signature=secret",
            download_url: "https://bucket.s3.amazonaws.com/replay.webm?X-Amz-Credential=secret",
          },
        ],
      },
      RUN_ID,
    );

    expect(sanitized.evidence).toHaveLength(1);
    expect(sanitized.evidence[0]).not.toHaveProperty("signed_url");
    expect(sanitized.evidence[0]).not.toHaveProperty("download_url");
    expect(JSON.stringify(sanitized)).not.toContain("X-Amz-");
  });

  it("normalizes canonical Free tier entitlement without paid plan advertisements or forbidden copy", () => {
    const status = normalizeFreeTierStatus(WORKSPACE_ID, {
      workspace: { id: WORKSPACE_ID, slug: "acme", name: "Acme QA" },
      usage: {
        usage_status: "AUTHORITATIVE",
        plan_name: "Free",
        included_runs: 100,
        runs_consumed: 12,
        runs_reserved: 0,
        runs_remaining: 88,
        saved_tests_used: 4,
      },
    });

    expect(status.saved_tests_limit).toBe(10);
    expect(status.included_runs_limit).toBe(100);
    expect(status.runs_remaining).toBe(88);
    expect(status).not.toHaveProperty("paid_plans");
    const serialized = JSON.stringify(status).toLowerCase();
    expect(serialized).not.toContain("next free runs via account connections");
    expect(serialized).not.toContain("hobby");
    expect(serialized).not.toContain("startup");
    expect(serialized).not.toContain("boost");
    expect(serialized).not.toContain("$39");
  });

  it("normalizes PR verification without claiming merge readiness", () => {
    const pr = normalizePrVerification(
      {
        id: PR_VERIFICATION_ID,
        project_id: PROJECT_ID,
        status: "COMPLETED",
        verdict: "PASSED",
        pr_number: 42,
        head_sha: "abc123def456",
        repository: "QA-army/demo",
        regression_status: "PASSED",
        dynamic_status: "PASSED",
        runs: [{ run_id: RUN_ID, test_name: "Sign in", suite: "regression", status: "PASSED" }],
        app_url: `https://app.qa.army/dashboard/acme/projects/${PROJECT_ID}/prs/42`,
      },
      PR_VERIFICATION_ID,
    );

    expect(pr.total_runs).toBe(1);
    expect(pr.truncated).toBe(false);
    expect(pr.human_review_note).toContain("human reviewers approve and merge");
    expect(JSON.stringify(pr).toLowerCase()).not.toContain("ready to merge");
  });

  it("caps PR verification runs at 50 and marks truncated when exceeded", () => {
    const manyRuns = Array.from({ length: 55 }, (_, i) => ({
      run_id: `run_${String(i).padStart(32, "0")}`,
      status: "PASSED",
    }));
    const pr = normalizePrVerification(
      {
        id: PR_VERIFICATION_ID,
        project_id: PROJECT_ID,
        status: "COMPLETED",
        runs: manyRuns,
        app_url: `https://app.qa.army/dashboard/acme/projects/${PROJECT_ID}/prs/42`,
      },
      PR_VERIFICATION_ID,
    );
    expect(pr.runs).toHaveLength(50);
    expect(pr.total_runs).toBe(55);
    expect(pr.truncated).toBe(true);
  });

  it("returns null duration_ms when started_at and duration_ms are absent instead of using resolved_at", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      new Response(
        JSON.stringify({
          run: {
            id: RUN_ID,
            status: "PASSED",
            workspace_id: WORKSPACE_ID,
            project_id: PROJECT_ID,
            test_group_id: null,
            test_id: TEST_ID,
            run_url: `https://app.qa.army/dashboard/acme/projects/${PROJECT_ID}/tests/${TEST_ID}/runs/${RUN_ID}`,
            context_schema_version: 5,
            context_hash: `sha256:${"a".repeat(64)}`,
            resolved_at: "2026-12-07T00:00:00.000Z",
            completed_at: "2026-12-07T00:05:00.000Z",
            cancellation_requested_at: null,
            outcome_summary: "Passed.",
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    const client = new QaArmyApiClient("https://api.qa.army", fetchMock);
    const run = await client.getRun("token", RUN_ID);
    expect(run.duration_ms).toBeNull();
  });

  it("rejects PR verifications with missing or invalid project_id or run_id without fabricating identifiers", () => {
    expect(() =>
      normalizePrVerification(
        {
          id: PR_VERIFICATION_ID,
          status: "COMPLETED",
          runs: [],
          app_url: `https://app.qa.army/dashboard/acme/projects/${PROJECT_ID}/prs/42`,
        },
        PR_VERIFICATION_ID,
      ),
    ).toThrow("QA.army returned an invalid PR verification");

    expect(() =>
      normalizePrVerification(
        {
          id: PR_VERIFICATION_ID,
          project_id: PROJECT_ID,
          status: "COMPLETED",
          runs: [{ status: "PASSED" }],
          app_url: `https://app.qa.army/dashboard/acme/projects/${PROJECT_ID}/prs/42`,
        },
        PR_VERIFICATION_ID,
      ),
    ).toThrow("QA.army returned an invalid PR verification");
  });

  it("marks usage_status UNAVAILABLE with null run balances when workspace usage fields are missing", () => {
    const missingUsage = normalizeFreeTierStatus(WORKSPACE_ID, {
      workspace: { id: WORKSPACE_ID, slug: "acme", name: "Acme QA" },
    });
    expect(missingUsage.usage_status).toBe("UNAVAILABLE");
    expect(missingUsage.included_runs_limit).toBeNull();
    expect(missingUsage.runs_consumed).toBeNull();
    expect(missingUsage.runs_reserved).toBeNull();
    expect(missingUsage.runs_remaining).toBeNull();

    const emptyAuthoritative = normalizeFreeTierStatus(WORKSPACE_ID, {
      workspace: { id: WORKSPACE_ID, slug: "acme", name: "Acme QA" },
      usage: { usage_status: "AUTHORITATIVE", plan_name: "Free" },
    });
    expect(emptyAuthoritative.usage_status).toBe("UNAVAILABLE");
    expect(emptyAuthoritative.runs_remaining).toBeNull();

    const partialAuthoritative = normalizeFreeTierStatus(WORKSPACE_ID, {
      workspace: { id: WORKSPACE_ID, slug: "acme", name: "Acme QA" },
      usage: { usage_status: "AUTHORITATIVE", plan_name: "Free", runs_reserved: 0 },
    });
    expect(partialAuthoritative.usage_status).toBe("UNAVAILABLE");
    expect(partialAuthoritative.included_runs_limit).toBeNull();
    expect(partialAuthoritative.runs_remaining).toBeNull();

    const statusAlias = normalizeFreeTierStatus(WORKSPACE_ID, {
      workspace: { id: WORKSPACE_ID, slug: "acme", name: "Acme QA" },
      usage: {
        status: "AUTHORITATIVE",
        plan_name: "Free",
        included_runs: 100,
        runs_consumed: 10,
        runs_reserved: 2,
        runs_remaining: 88,
      },
    });
    expect(statusAlias.usage_status).toBe("AUTHORITATIVE");
    expect(statusAlias.runs_remaining).toBe(88);
  });

  it("does not substitute Free-tier caps for paid Workspaces or UNAVAILABLE projections", () => {
    const missingUsage = normalizeFreeTierStatus(WORKSPACE_ID, {
      workspace: { id: WORKSPACE_ID, slug: "acme", name: "Acme QA" },
    });
    expect(missingUsage.plan_name).toBeNull();
    expect(missingUsage.saved_tests_limit).toBeNull();
    expect(missingUsage.max_concurrent_runs).toBeNull();
    expect(missingUsage.max_fix_draft_prs).toBeNull();

    const explicitUnavailable = normalizeFreeTierStatus(WORKSPACE_ID, {
      workspace: { id: WORKSPACE_ID, slug: "acme", name: "Acme QA" },
      usage: {
        usage_status: "UNAVAILABLE",
        plan_name: null,
        included_runs: 100,
        runs_consumed: 0,
        runs_reserved: 0,
        runs_remaining: 100,
        resets_at: null,
      },
    });
    expect(explicitUnavailable.usage_status).toBe("UNAVAILABLE");
    expect(explicitUnavailable.plan_name).toBeNull();
    expect(explicitUnavailable.runs_remaining).toBeNull();
    expect(explicitUnavailable.saved_tests_limit).toBeNull();
    expect(explicitUnavailable.max_concurrent_runs).toBeNull();
    expect(explicitUnavailable.max_fix_draft_prs).toBeNull();

    const hobby = normalizeFreeTierStatus(WORKSPACE_ID, {
      workspace: { id: WORKSPACE_ID, slug: "acme", name: "Acme QA" },
      usage: {
        usage_status: "AUTHORITATIVE",
        plan_name: "Hobby",
        included_runs: 150,
        runs_consumed: 10,
        runs_reserved: 0,
        runs_remaining: 140,
        resets_at: "2027-01-01T00:00:00.000Z",
      },
    });
    expect(hobby.plan_name).toBe("Hobby");
    expect(hobby.saved_tests_limit).toBeNull();
    expect(hobby.max_concurrent_runs).toBe(2);
    expect(hobby.max_fix_draft_prs).toBeNull();
    expect(hobby.included_runs_limit).toBe(150);
    expect(hobby.runs_remaining).toBe(140);

    const startup = normalizeFreeTierStatus(WORKSPACE_ID, {
      workspace: { id: WORKSPACE_ID, slug: "acme", name: "Acme QA" },
      usage: {
        usage_status: "AUTHORITATIVE",
        plan_name: "Startup",
        included_runs: 750,
        runs_consumed: 50,
        runs_reserved: 5,
        runs_remaining: 695,
        resets_at: "2027-01-01T00:00:00.000Z",
      },
    });
    expect(startup.plan_name).toBe("Startup");
    expect(startup.saved_tests_limit).toBeNull();
    expect(startup.max_concurrent_runs).toBe(5);
    expect(startup.max_fix_draft_prs).toBeNull();

    const boost = normalizeFreeTierStatus(WORKSPACE_ID, {
      workspace: { id: WORKSPACE_ID, slug: "acme", name: "Acme QA" },
      usage: {
        usage_status: "AUTHORITATIVE",
        plan_name: "Boost",
        included_runs: 3000,
        runs_consumed: 100,
        runs_reserved: 0,
        runs_remaining: 2900,
      },
    });
    expect(boost.plan_name).toBe("Boost");
    expect(boost.saved_tests_limit).toBeNull();
    expect(boost.max_concurrent_runs).toBe(15);
    expect(boost.max_fix_draft_prs).toBeNull();

    const enterprise = normalizeFreeTierStatus(WORKSPACE_ID, {
      workspace: { id: WORKSPACE_ID, slug: "acme", name: "Acme QA" },
      usage: {
        usage_status: "AUTHORITATIVE",
        plan_name: "Enterprise (custom)",
        included_runs: 10_000,
        runs_consumed: 200,
        runs_reserved: 0,
        runs_remaining: 9_800,
      },
    });
    expect(enterprise.plan_name).toBe("Enterprise (custom)");
    expect(enterprise.saved_tests_limit).toBeNull();
    expect(enterprise.max_concurrent_runs).toBeNull();
    expect(enterprise.max_fix_draft_prs).toBeNull();
  });

  it("normalizes platform PRVerification payloads with unstarted run_id: null and regression_runs", () => {
    const running = normalizePrVerification(
      {
        verification: {
          id: PR_VERIFICATION_ID,
          project_id: PROJECT_ID,
          repository_full_name: "QA-army/demo",
          pr_number: 231,
          head_sha: "deadbeef1234",
          status: "RUNNING",
          runs: [
            { test_id: TEST_ID, name: "Dynamic checkout flow", run_id: null, status: null },
          ],
          regression_runs: [
            { test_id: `tst_${"9".repeat(32)}`, name: "Sign in", run_id: RUN_ID, status: "PASSED" },
          ],
        },
      },
      PR_VERIFICATION_ID,
    );

    expect(running.repository).toBe("QA-army/demo");
    expect(running.regression_status).toBe("PASSED");
    expect(running.dynamic_status).toBe("RUNNING");
    expect(running.verdict).toBe("RUNNING");
    expect(running.total_runs).toBe(2);
    expect(running.runs).toEqual([
      { run_id: RUN_ID, test_id: `tst_${"9".repeat(32)}`, test_name: "Sign in", suite: "regression", status: "PASSED" },
      { run_id: null, test_id: TEST_ID, test_name: "Dynamic checkout flow", suite: "dynamic", status: "PENDING" },
    ]);

    const failedDynamic = normalizePrVerification(
      {
        verification: {
          id: PR_VERIFICATION_ID,
          project_id: PROJECT_ID,
          repository_full_name: "QA-army/demo",
          pr_number: 232,
          head_sha: "cafe1234",
          status: "FAILED",
          runs: [{ test_id: TEST_ID, name: "Dynamic pricing check", run_id: `run_${"8".repeat(32)}`, status: "FAILED" }],
          regression_runs: [{ test_id: `tst_${"9".repeat(32)}`, name: "Sign in", run_id: RUN_ID, status: "PASSED" }],
        },
      },
      PR_VERIFICATION_ID,
    );
    expect(failedDynamic.regression_status).toBe("PASSED");
    expect(failedDynamic.dynamic_status).toBe("FAILED");
    expect(failedDynamic.verdict).toBe("FAILED");

    expect(() =>
      normalizePrVerification(
        {
          verification: {
            id: PR_VERIFICATION_ID,
            project_id: PROJECT_ID,
            status: "RUNNING",
            runs: [{ run_id: null, name: "Missing test id", status: null }],
          },
        },
        PR_VERIFICATION_ID,
      ),
    ).toThrow("QA.army returned an invalid PR verification");
  });
});

type TestRunEvent = {
  readonly schema_version: "run-event.v2";
  readonly event_id: string;
  readonly sequence: number;
  readonly run_id: string;
  readonly attempt: number;
  readonly kind: string;
  readonly type: string;
  readonly outcome?: string;
  readonly correlation: Record<string, unknown>;
  readonly safe_payload: Record<string, unknown>;
};

function runWithSavedSteps(
  numSteps: number,
  status: "READY" | "RUNNING" | "PASSED" | "FAILED" | "ERROR" | "CANCELLED" = "PASSED",
) {
  const base = validRunObject(status === "RUNNING" ? "PASSED" : status);
  return {
    ...base,
    status,
    completed_at: status === "RUNNING" ? null : base.completed_at,
    outcome_summary: status === "RUNNING" ? null : base.outcome_summary,
    saved_steps: {
      context_hash: base.context_hash,
      steps: Array.from({ length: numSteps }, (_, i) => ({
        id: `stp_${String(i).padStart(32, "0")}`,
        position: i + 1,
        type: i % 3 === 0 ? "assert" : "act",
        instruction: `Step ${i + 1} check`,
      })),
    },
  };
}

function buildStepEvents(sequences: readonly number[], numSteps: number): TestRunEvent[] {
  const events: TestRunEvent[] = [];
  const total = sequences.length;
  const perStep = Math.max(2, Math.floor(total / numSteps));
  let idx = 0;
  for (let s = 0; s < numSteps && idx < total; s += 1) {
    const stepId = `stp_${String(s).padStart(32, "0")}`;
    const startSeq = sequences[idx++]!;
    events.push({
      schema_version: "run-event.v2",
      event_id: `evt_${startSeq}`,
      sequence: startSeq,
      run_id: RUN_ID,
      attempt: 1,
      kind: "step.state",
      type: "STARTED",
      correlation: { step_id: stepId },
      safe_payload: {},
    });
    for (let j = 0; j < perStep - 2 && idx < total - 1; j += 1) {
      const actSeq = sequences[idx++]!;
      events.push({
        schema_version: "run-event.v2",
        event_id: `evt_${actSeq}`,
        sequence: actSeq,
        run_id: RUN_ID,
        attempt: 1,
        kind: "action",
        type: "ACTION",
        correlation: { step_id: stepId },
        safe_payload: { index: j },
      });
    }
    if (idx < total) {
      const doneSeq = sequences[idx++]!;
      const failed = s === numSteps - 1 && total >= numSteps * 2 && s % 2 === 1;
      events.push({
        schema_version: "run-event.v2",
        event_id: `evt_${doneSeq}`,
        sequence: doneSeq,
        run_id: RUN_ID,
        attempt: 1,
        kind: "step.state",
        type: "COMPLETED",
        outcome: failed ? "FAILED" : "PASSED",
        correlation: { step_id: stepId },
        safe_payload: { duration_ms: 100 + s, summary: failed ? "mismatch" : `step ${s + 1} ok` },
      });
    }
  }
  while (idx < total) {
    const seq = sequences[idx++]!;
    events.push({
      schema_version: "run-event.v2",
      event_id: `evt_${seq}`,
      sequence: seq,
      run_id: RUN_ID,
      attempt: 1,
      kind: "browser.state",
      type: "SNAPSHOT",
      correlation: {},
      safe_payload: { seq },
    });
  }
  return events;
}

describe("QaArmyApiClient.getRun parallel event paging", () => {
  it("reads a single-page Run in exactly one request without extra paging overhead", async () => {
    const run = runWithSavedSteps(5, "PASSED");
    const events = buildStepEvents(
      Array.from({ length: 20 }, (_, i) => i + 1),
      5,
    );
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input));
      expect(url.pathname).toBe(`/v1/runs/${RUN_ID}/events`);
      expect(url.searchParams.get("after")).toBe("0");
      expect(url.searchParams.get("limit")).toBe("500");
      return new Response(
        JSON.stringify({
          schema_version: "run-event-page.v2",
          run_id: RUN_ID,
          run,
          events,
          next_after: 20,
          high_watermark: 20,
          has_more: false,
          terminal: true,
        }),
        { status: 200, headers: { "content-type": RUN_EVENTS_V2_MEDIA_TYPE } },
      );
    });

    const client = new QaArmyApiClient("https://api.qa.army", fetchMock);
    const receipt = await client.getRun("token", RUN_ID);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(receipt.steps).toEqual(projectStepOutcomes(run, events, true));
  });

  it("reads a 10,000-event multi-page Run with bounded concurrency <= 8 and matches serial projection exactly", async () => {
    const run = runWithSavedSteps(50, "PASSED");
    const events = buildStepEvents(
      Array.from({ length: 10_000 }, (_, i) => i + 1),
      50,
    );
    let inFlight = 0;
    let maxInFlight = 0;
    const requestedAfters: number[] = [];

    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        const url = new URL(String(input));
        expect(url.pathname).toBe(`/v1/runs/${RUN_ID}/events`);
        const after = Number(url.searchParams.get("after") ?? "0");
        const limit = Number(url.searchParams.get("limit") ?? "500");
        requestedAfters.push(after);
        // Yield across a timer so concurrent workers overlap predictably.
        await new Promise((resolve) => setTimeout(resolve, 2));
        const slice = events.filter((event) => event.sequence > after).slice(0, limit);
        const nextAfter = slice.at(-1)?.sequence ?? after;
        return new Response(
          JSON.stringify({
            schema_version: "run-event-page.v2",
            run_id: RUN_ID,
            run,
            events: slice,
            next_after: nextAfter,
            high_watermark: 10_000,
            has_more: nextAfter < 10_000,
            terminal: nextAfter >= 10_000,
          }),
          { status: 200, headers: { "content-type": RUN_EVENTS_V2_MEDIA_TYPE } },
        );
      } finally {
        inFlight -= 1;
      }
    });

    const client = new QaArmyApiClient("https://api.qa.army", fetchMock);
    const receipt = await client.getRun("token", RUN_ID);
    expect(fetchMock).toHaveBeenCalledTimes(20);
    expect(maxInFlight).toBeGreaterThan(1);
    expect(maxInFlight).toBeLessThanOrEqual(8);
    expect(requestedAfters[0]).toBe(0);
    expect(receipt.steps).toEqual(projectStepOutcomes(run, events, true));
  });

  it("handles sparse and irregular sequence gaps via gap-safe sequential fill without losing events", async () => {
    // Page 1 has a gap (1..250 then 751..1000 => next_after=1000), while later pages are dense (1001..2500).
    // Speculative offsets with step=1000 fetch after=1000 (1001..1500) and after=2000 (2001..2500),
    // leaving a gap (1500, 2000] that must be detected and filled sequentially.
    const sequences = [
      ...Array.from({ length: 250 }, (_, i) => i + 1),
      ...Array.from({ length: 250 }, (_, i) => 751 + i),
      ...Array.from({ length: 1500 }, (_, i) => 1001 + i),
    ];
    const run = runWithSavedSteps(20, "PASSED");
    const events = buildStepEvents(sequences, 20);
    const highWatermark = sequences.at(-1)!;
    const requestedAfters: number[] = [];

    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input));
      const after = Number(url.searchParams.get("after") ?? "0");
      const limit = Number(url.searchParams.get("limit") ?? "500");
      requestedAfters.push(after);
      expect(after).toBeLessThanOrEqual(highWatermark);
      const slice = events.filter((event) => event.sequence > after).slice(0, limit);
      const nextAfter = slice.at(-1)?.sequence ?? after;
      return new Response(
        JSON.stringify({
          schema_version: "run-event-page.v2",
          run_id: RUN_ID,
          run,
          events: slice,
          next_after: nextAfter,
          high_watermark: highWatermark,
          has_more: nextAfter < highWatermark,
          terminal: nextAfter >= highWatermark,
        }),
        { status: 200, headers: { "content-type": RUN_EVENTS_V2_MEDIA_TYPE } },
      );
    });

    const client = new QaArmyApiClient("https://api.qa.army", fetchMock);
    const receipt = await client.getRun("token", RUN_ID);
    // Gap-fill must have fetched after=1500 to close (1500, 2000].
    expect(requestedAfters).toContain(1500);
    expect(receipt.steps).toEqual(projectStepOutcomes(run, events, true));
  });

  it("handles a large post-page-1 sequence gap by skipping redundant queued offsets", async () => {
    const sequences = [
      ...Array.from({ length: 500 }, (_, i) => i + 1),
      ...Array.from({ length: 500 }, (_, i) => 50_001 + i),
    ];
    const run = runWithSavedSteps(10, "PASSED");
    const events = buildStepEvents(sequences, 10);
    const highWatermark = sequences.at(-1)!;

    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input));
      const after = Number(url.searchParams.get("after") ?? "0");
      const limit = Number(url.searchParams.get("limit") ?? "500");
      // Make after=500 resolve quickly so queued offsets beyond wave 1 can be skipped.
      await new Promise((resolve) => setTimeout(resolve, after === 500 ? 1 : 5));
      const slice = events.filter((event) => event.sequence > after).slice(0, limit);
      const nextAfter = slice.at(-1)?.sequence ?? after;
      return new Response(
        JSON.stringify({
          schema_version: "run-event-page.v2",
          run_id: RUN_ID,
          run,
          events: slice,
          next_after: nextAfter,
          high_watermark: highWatermark,
          has_more: nextAfter < highWatermark,
          terminal: nextAfter >= highWatermark,
        }),
        { status: 200, headers: { "content-type": RUN_EVENTS_V2_MEDIA_TYPE } },
      );
    });

    const client = new QaArmyApiClient("https://api.qa.army", fetchMock);
    const receipt = await client.getRun("token", RUN_ID);
    expect(fetchMock.mock.calls.length).toBeLessThan(20);
    expect(receipt.steps).toEqual(projectStepOutcomes(run, events, true));
  });

  it("drains new events when a live-growing Run advances high_watermark mid-read", async () => {
    const allEvents = buildStepEvents(
      Array.from({ length: 2_700 }, (_, i) => i + 1),
      20,
    );
    const runningRun = runWithSavedSteps(20, "RUNNING");
    const passedRun = runWithSavedSteps(20, "PASSED");
    let currentHighWatermark = 2_000;

    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input));
      const after = Number(url.searchParams.get("after") ?? "0");
      const limit = Number(url.searchParams.get("limit") ?? "500");

      // Simulate out-of-order response where after=1500 finishes at watermark=2000 (has_more=false),
      // while after=500 finishes slightly later after the Run grows to 2700 and becomes PASSED.
      if (after === 500) {
        await new Promise((resolve) => setTimeout(resolve, 6));
        currentHighWatermark = 2_700;
      } else if (after === 1500) {
        await new Promise((resolve) => setTimeout(resolve, 1));
      }

      const visible = allEvents.filter((event) => event.sequence <= currentHighWatermark);
      const runSnapshot = currentHighWatermark === 2_700 ? passedRun : runningRun;
      const slice = visible.filter((event) => event.sequence > after).slice(0, limit);
      const nextAfter = slice.at(-1)?.sequence ?? after;
      return new Response(
        JSON.stringify({
          schema_version: "run-event-page.v2",
          run_id: RUN_ID,
          run: runSnapshot,
          events: slice,
          next_after: nextAfter,
          high_watermark: currentHighWatermark,
          has_more: nextAfter < currentHighWatermark,
          terminal: runSnapshot.status === "PASSED" && nextAfter >= currentHighWatermark,
        }),
        { status: 200, headers: { "content-type": RUN_EVENTS_V2_MEDIA_TYPE } },
      );
    });

    const client = new QaArmyApiClient("https://api.qa.army", fetchMock);
    const receipt = await client.getRun("token", RUN_ID);
    expect(receipt.status).toBe("PASSED");
    expect(receipt.steps).toEqual(projectStepOutcomes(passedRun, allEvents, true));
  });

  it("aborts in-flight pages on HTTP 429 without hammering remaining offsets and preserves getRun fallback", async () => {
    const run = runWithSavedSteps(10, "PASSED");
    const events = buildStepEvents(
      Array.from({ length: 10_000 }, (_, i) => i + 1),
      10,
    );
    let eventCalls = 0;
    let abortedSignals = 0;

    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(String(input));
      if (!url.pathname.endsWith("/events")) {
        return new Response(JSON.stringify({ run }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }

      eventCalls += 1;
      const after = Number(url.searchParams.get("after") ?? "0");
      if (after === 500) {
        return new Response(
          JSON.stringify({ code: "rate_limited", message: "Too many requests" }),
          { status: 429, headers: { "content-type": "application/json" } },
        );
      }

      if (after > 0) {
        await new Promise<void>((resolve, reject) => {
          if (init?.signal?.aborted) {
            abortedSignals += 1;
            reject(new DOMException("Aborted", "AbortError"));
            return;
          }
          const timer = setTimeout(resolve, 25);
          init?.signal?.addEventListener(
            "abort",
            () => {
              clearTimeout(timer);
              abortedSignals += 1;
              reject(new DOMException("Aborted", "AbortError"));
            },
            { once: true },
          );
        });
      }

      const slice = events.filter((event) => event.sequence > after).slice(0, 500);
      const nextAfter = slice.at(-1)?.sequence ?? after;
      return new Response(
        JSON.stringify({
          schema_version: "run-event-page.v2",
          run_id: RUN_ID,
          run,
          events: slice,
          next_after: nextAfter,
          high_watermark: 10_000,
          has_more: nextAfter < 10_000,
          terminal: nextAfter >= 10_000,
        }),
        { status: 200, headers: { "content-type": RUN_EVENTS_V2_MEDIA_TYPE } },
      );
    });

    const client = new QaArmyApiClient("https://api.qa.army", fetchMock);
    const receipt = await client.getRun("token", RUN_ID);
    // Page 1 + at most 1st concurrency wave (8) started before 429 aborts remaining 11 queued offsets.
    expect(eventCalls).toBeLessThanOrEqual(9);
    expect(abortedSignals).toBeGreaterThan(0);
    expect(receipt.status).toBe("PASSED");
    expect(receipt.steps?.every((step) => step.status === "UNKNOWN")).toBe(true);
  });

  it("respects MAX_RUN_EVENT_PAGES (20) on Runs exceeding 10,000 events and falls back identically to serial", async () => {
    const run = runWithSavedSteps(10, "PASSED");
    const events = buildStepEvents(
      Array.from({ length: 10_500 }, (_, i) => i + 1),
      10,
    );
    let eventCalls = 0;
    let fallbackCalls = 0;

    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input));
      if (!url.pathname.endsWith("/events")) {
        fallbackCalls += 1;
        return new Response(JSON.stringify({ run }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      eventCalls += 1;
      const after = Number(url.searchParams.get("after") ?? "0");
      const slice = events.filter((event) => event.sequence > after).slice(0, 500);
      const nextAfter = slice.at(-1)?.sequence ?? after;
      return new Response(
        JSON.stringify({
          schema_version: "run-event-page.v2",
          run_id: RUN_ID,
          run,
          events: slice,
          next_after: nextAfter,
          high_watermark: 10_500,
          has_more: nextAfter < 10_500,
          terminal: nextAfter >= 10_500,
        }),
        { status: 200, headers: { "content-type": RUN_EVENTS_V2_MEDIA_TYPE } },
      );
    });

    const client = new QaArmyApiClient("https://api.qa.army", fetchMock);
    const receipt = await client.getRun("token", RUN_ID);
    expect(eventCalls).toBe(20);
    expect(fallbackCalls).toBe(1);
    expect(receipt.status).toBe("PASSED");
    expect(receipt.steps?.every((step) => step.status === "UNKNOWN")).toBe(true);
  });

  it("falls back cleanly to sequential pagination when high_watermark is omitted", async () => {
    const run = runWithSavedSteps(4, "PASSED");
    const events = buildStepEvents(
      Array.from({ length: 1_200 }, (_, i) => i + 1),
      4,
    );
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input));
      const after = Number(url.searchParams.get("after") ?? "0");
      const slice = events.filter((event) => event.sequence > after).slice(0, 500);
      const nextAfter = slice.at(-1)?.sequence ?? after;
      return new Response(
        JSON.stringify({
          schema_version: "run-event-page.v2",
          run_id: RUN_ID,
          run,
          events: slice,
          next_after: nextAfter,
          has_more: nextAfter < 1_200,
          terminal: nextAfter >= 1_200,
        }),
        { status: 200, headers: { "content-type": RUN_EVENTS_V2_MEDIA_TYPE } },
      );
    });

    const client = new QaArmyApiClient("https://api.qa.army", fetchMock);
    const receipt = await client.getRun("token", RUN_ID);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(receipt.steps).toEqual(projectStepOutcomes(run, events, true));
  });
});

/**
 * A ledger with a retry: attempt 1 errors on its first step, attempt 2 decides the verdict. Steps end
 * PASSED, FAILED with an assertion reason, or ERROR; everything else is action, browser or evidence noise.
 */
function buildRetriedLedger(total: number, numSteps: number): TestRunEvent[] {
  const events: TestRunEvent[] = [];
  const add = (attempt: number | null, kind: string, type: string, extra: Partial<TestRunEvent> = {}) => {
    const sequence = events.length + 1;
    events.push({
      schema_version: "run-event.v2",
      event_id: `evt_${sequence}`,
      sequence,
      run_id: RUN_ID,
      attempt: attempt as number,
      kind,
      type,
      correlation: {},
      safe_payload: {},
      ...extra,
    });
  };
  const stepRef = (index: number) => ({ correlation: { step_id: `stp_${String(index).padStart(32, "0")}` } });
  add(null, "run.state", "RUN_STARTED");
  add(1, "attempt.state", "STARTED");
  add(1, "step.state", "STARTED", stepRef(0));
  add(1, "step.state", "COMPLETED", { ...stepRef(0), outcome: "ERROR", safe_payload: { summary: "Browser lost" } });
  add(1, "attempt.state", "COMPLETED", { outcome: "ERROR" });
  add(2, "attempt.state", "STARTED");
  const noisePerStep = Math.floor((total - 10 - numSteps * 3) / numSteps);
  for (let index = 0; index < numSteps; index += 1) {
    const outcome = index % 7 === 3 ? "FAILED" : index % 11 === 5 ? "ERROR" : "PASSED";
    add(2, "step.state", "STARTED", stepRef(index));
    for (let noise = 0; noise < noisePerStep; noise += 1) {
      add(2, ["action", "browser.state", "evidence.ready"][noise % 3]!, "NOISE", stepRef(index));
    }
    add(2, "assertion", "TEXT", {
      ...stepRef(index),
      outcome,
      safe_payload: { actual_summary: `Observed ${index}`, reason_code: "ASSERTION_MISMATCH" },
    });
    add(2, "step.state", "COMPLETED", {
      ...stepRef(index),
      outcome,
      safe_payload: { duration_ms: 100 + index, summary: `Step ${index} finished` },
    });
  }
  while (events.length < total - 3) add(2, "browser.state", "SNAPSHOT");
  add(2, "attempt.state", "COMPLETED", { outcome: "FAILED" });
  add(2, "result.final", "FINALIZED", { outcome: "FAILED", safe_payload: { effective_attempt: 2 } });
  add(null, "run.state", "STATE_CHANGED");
  return events;
}

type KindsSupport = "filters" | "rejects" | "ignores";

/** An events endpoint that honors `kinds`, answers it with 400, or ignores it like any unknown parameter. */
function eventsApi(run: Record<string, unknown>, events: readonly TestRunEvent[], support: KindsSupport) {
  const eventUrls: URL[] = [];
  let runReads = 0;
  const fetchMock = vi.fn<typeof fetch>(async (input) => {
    const url = new URL(String(input));
    if (!url.pathname.endsWith("/events")) {
      runReads += 1;
      return Response.json({ run });
    }
    eventUrls.push(url);
    const requested = url.searchParams.get("kinds")?.split(",");
    if (requested && support === "rejects") {
      return Response.json({ code: "validation_error", title: "Unknown query parameter" }, { status: 400 });
    }
    const kinds = support === "filters" ? requested : undefined;
    const after = Number(url.searchParams.get("after"));
    const limit = Number(url.searchParams.get("limit"));
    const matching = events.filter((event) => event.sequence > after && (!kinds || kinds.includes(event.kind)));
    const page = matching.slice(0, limit);
    const hasMore = matching.length > limit;
    return Response.json({
      schema_version: "run-event-page.v2",
      run_id: RUN_ID,
      run,
      events: page,
      next_after: page.at(-1)?.sequence ?? after,
      high_watermark: events.at(-1)?.sequence ?? 0, // Whole-Run maximum, even when filtered.
      has_more: hasMore,
      terminal: !hasMore,
    });
  });
  return {
    client: new QaArmyApiClient("https://api.qa.army", fetchMock),
    eventUrls,
    runReads: () => runReads,
  };
}

describe("QaArmyApiClient.getRun event kinds filter", () => {
  const KINDS = "attempt.state,step.state,assertion,result.final";

  it("asks for only the kinds the step projection reads and loses nothing on a 10,000-event Run", async () => {
    const run = runWithSavedSteps(50, "FAILED");
    const events = buildRetriedLedger(10_000, 50);
    const api = eventsApi(run, events, "filters");

    const receipt = await api.client.getRun("token", RUN_ID);

    expect(api.eventUrls).toHaveLength(1);
    expect(api.eventUrls[0]!.search).toBe(`?after=0&limit=500&kinds=${encodeURIComponent(KINDS)}`);
    expect(receipt.steps).toEqual(projectStepOutcomes(run, events, true));
    expect(new Set(receipt.steps?.map((step) => step.status))).toEqual(new Set(["PASSED", "FAILED", "ERROR"]));
    expect(receipt.steps?.[3]?.summary).toBe("Observed 3 (ASSERTION_MISMATCH)");
  });

  it.each([true, false])("projects the same steps from filtered events at every point of a Run (saved steps: %s)", (saved) => {
    const events = buildRetriedLedger(120, 6);
    const run = saved ? runWithSavedSteps(6, "RUNNING") : { ...validRunObject() };
    const ledger = saved
      ? events
      : events.map((event) =>
          event.kind === "step.state"
            ? { ...event, safe_payload: { ...event.safe_payload, step: { id: event.correlation.step_id, position: Number(String(event.correlation.step_id).slice(4)), title: "Recorded" } } }
            : event,
        );
    for (let length = 0; length <= ledger.length; length += 1) {
      const seen = ledger.slice(0, length);
      const filtered = seen.filter((event) => STEP_OUTCOME_EVENT_KINDS.includes(event.kind));
      for (const terminal of [false, true]) {
        expect(projectStepOutcomes(run, filtered, terminal)).toEqual(projectStepOutcomes(run, seen, terminal));
      }
    }
  });

  it("pages filtered events one at a time on has_more and next_after, never from high_watermark", async () => {
    const run = runWithSavedSteps(400, "FAILED");
    const events = buildRetriedLedger(9_000, 400);
    const api = eventsApi(run, events, "filters");

    const receipt = await api.client.getRun("token", RUN_ID);

    const matching = events.filter((event) => STEP_OUTCOME_EVENT_KINDS.includes(event.kind));
    expect(matching.length).toBeGreaterThan(1_000);
    expect(api.eventUrls.map((url) => Number(url.searchParams.get("after")))).toEqual([
      0,
      matching[499]!.sequence,
      matching[999]!.sequence,
    ]);
    expect(api.eventUrls.every((url) => url.searchParams.get("kinds") === KINDS)).toBe(true);
    expect(receipt.steps).toEqual(projectStepOutcomes(run, events, true));
  });

  it("returns every step of a Run with more than 10,000 events", async () => {
    const run = runWithSavedSteps(50, "FAILED");
    const events = buildRetriedLedger(12_000, 50);
    const api = eventsApi(run, events, "filters");

    const receipt = await api.client.getRun("token", RUN_ID);

    expect(api.eventUrls).toHaveLength(1);
    expect(api.runReads()).toBe(0);
    expect(receipt.steps?.some((step) => step.status === "UNKNOWN")).toBe(false);
    expect(receipt.steps).toEqual(projectStepOutcomes(run, events, true));
  });

  it("still caps a filtered read at 20 pages and falls back to the Run without steps", async () => {
    const run = runWithSavedSteps(10, "PASSED");
    const events = buildStepEvents(Array.from({ length: 10_001 }, (_, i) => i + 1), 10)
      .map((event) => ({ ...event, kind: "assertion" }));
    const api = eventsApi(run, events, "filters");

    const receipt = await api.client.getRun("token", RUN_ID);

    expect(api.eventUrls).toHaveLength(20);
    expect(api.runReads()).toBe(1);
    expect(receipt.steps?.every((step) => step.status === "UNKNOWN")).toBe(true);
  });

  it.each([
    ["rejects", 21],
    ["ignores", 20],
  ] as const)("reads the same Run from an older API that %s kinds", async (support, expectedCalls) => {
    const run = runWithSavedSteps(50, "FAILED");
    const events = buildRetriedLedger(10_000, 50);
    const api = eventsApi(run, events, support);

    const receipt = await api.client.getRun("token", RUN_ID);

    expect(api.eventUrls).toHaveLength(expectedCalls);
    expect(api.eventUrls.slice(1).some((url) => url.searchParams.has("kinds"))).toBe(false);
    expect(api.runReads()).toBe(0);
    expect(receipt).toEqual(await eventsApi(run, events, "filters").client.getRun("token", RUN_ID));

    // The rejection is not remembered: the next read tries the filter again.
    await api.client.getRun("token", RUN_ID);
    expect(api.eventUrls[expectedCalls]!.searchParams.get("kinds")).toBe(KINDS);
  });

  it.each([401, 403, 404, 429, 500, 503])("does not retry without kinds on HTTP %i", async (status) => {
    const run = runWithSavedSteps(3, "PASSED");
    const paths: string[] = [];
    const respond = (runStatus: number) =>
      new QaArmyApiClient("https://api.qa.army", async (input) => {
        const url = new URL(String(input));
        paths.push(url.pathname);
        const code = url.pathname.endsWith("/events") ? status : runStatus;
        return code === 200 ? Response.json({ run }) : Response.json({ code: "refused" }, { status: code });
      });

    const receipt = await respond(200).getRun("token", RUN_ID);
    expect(paths).toEqual([`/v1/runs/${RUN_ID}/events`, `/v1/runs/${RUN_ID}`]);
    expect(receipt.steps?.every((step) => step.status === "UNKNOWN")).toBe(true);

    await expect(respond(status).getRun("token", RUN_ID)).rejects.toMatchObject({ status });
  });
});
