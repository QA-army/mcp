import { describe, expect, it, vi } from "vitest";
import {
  normalizeFreeTierStatus,
  normalizePrVerification,
  QaArmyApiClient,
  QaArmyApiError,
  resolveCanonicalApiBaseUrl,
  sanitizeEvidenceCatalog,
} from "../src/api.js";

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
