import { describe, expect, it, vi } from "vitest";
import {
  normalizeFreeTierStatus,
  normalizePrVerification,
  QaArmyApiClient,
  QaArmyApiError,
  resolveCanonicalApiBaseUrl,
  sanitizeEvidenceCatalog,
} from "../src/api.js";
import { projectStepOutcomes, RUN_EVENTS_V2_MEDIA_TYPE } from "../src/run-steps.js";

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
