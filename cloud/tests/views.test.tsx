import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

let mockToolContext: unknown = { status: "pending", toolInput: undefined };

vi.mock("mcp-use/react", () => ({
  useViewTheme: () => "dark" as const,
  useOpenExternal: () => vi.fn(async () => undefined),
  useToolContext: () => mockToolContext,
  useCallTool: () => ({
    callTool: vi.fn(async () => ({ content: [], structuredContent: {} })),
    data: undefined,
    error: undefined,
    isPending: false,
  }),
}));

import FreeTierStatusView from "../views/free-tier-status/view.js";
import PrVerificationView from "../views/pr-verification/view.js";
import RunVerdictView from "../views/run-verdict/view.js";

const VIEW_FILES = [
  "views/shared/ui.tsx",
  "views/free-tier-status/view.tsx",
  "views/run-verdict/view.tsx",
  "views/pr-verification/view.tsx",
];

describe("QA.army Cloud MCP App Views", () => {
  it("enforces square corners (border-radius: 0) and clean copy across all view sources", () => {
    for (const relPath of VIEW_FILES) {
      const source = readFileSync(resolve(process.cwd(), relPath), "utf8");
      const lower = source.toLowerCase();
      expect(lower).not.toContain("limited availability");
      expect(lower).not.toContain("dogfood-pending");
      expect(lower).not.toContain("preview-only");
      expect(lower).not.toContain("early access");
      expect(lower).not.toContain("next free runs via account connections");
      expect(lower).not.toContain("ready to merge");
      expect(source).not.toMatch(/borderRadius\s*:\s*[1-9]/);
      expect(source).not.toMatch(/rounded-(?!none)/);
    }
  });

  it("renders Workspace entitlement and usage with border-radius:0 and without paid plan promotions", () => {
    mockToolContext = {
      status: "ready",
      toolInput: { workspace_id: `wsp_${"1".repeat(32)}` },
      toolOutput: {
        workspace_id: `wsp_${"1".repeat(32)}`,
        workspace_slug: "acme",
        workspace_name: "Acme Workspace",
        workspace_url: "https://app.qa.army/dashboard/acme/projects",
        plan_name: "Free",
        usage_status: "AUTHORITATIVE",
        saved_tests_limit: 10,
        saved_tests_used: 3,
        included_runs_limit: 100,
        runs_consumed: 6,
        runs_reserved: 0,
        runs_remaining: 94,
        max_concurrent_runs: 2,
        max_fix_draft_prs: 3,
        resets_at: null,
      },
    };

    const html = renderToStaticMarkup(<FreeTierStatusView />);
    expect(html).toContain("Acme Workspace");
    expect(html).toContain("94 / 100");
    expect(html).toContain("3 / 10");
    expect(html).toContain("AUTHORITATIVE");
    expect(html).not.toContain("$39/mo");
    expect(html).not.toContain("$149/mo");
    expect(html).not.toContain("$499/mo");
    expect(html).toContain("border-radius:0");
    expect(html).toContain("Open Workspace on app.qa.army");
  });

  it("renders Unavailable when Cloud Run usage balances are null", () => {
    mockToolContext = {
      status: "ready",
      toolInput: { workspace_id: `wsp_${"1".repeat(32)}` },
      toolOutput: {
        workspace_id: `wsp_${"1".repeat(32)}`,
        workspace_slug: "acme",
        workspace_name: "Acme Workspace",
        workspace_url: "https://app.qa.army/dashboard/acme/projects",
        plan_name: null,
        usage_status: "UNAVAILABLE",
        saved_tests_limit: null,
        saved_tests_used: null,
        included_runs_limit: null,
        runs_consumed: null,
        runs_reserved: null,
        runs_remaining: null,
        max_concurrent_runs: null,
        max_fix_draft_prs: null,
        resets_at: null,
      },
    };

    const html = renderToStaticMarkup(<FreeTierStatusView />);
    expect(html).toContain("Unavailable");
    expect(html).not.toContain("100 / 100");
    expect(html).not.toContain("10 max");
    expect(html).not.toContain("2 parallel");
    expect(html).not.toContain("null");
  });

  it("renders Unlimited saved Tests and 5 parallel concurrency for Startup Workspaces", () => {
    mockToolContext = {
      status: "ready",
      toolInput: { workspace_id: `wsp_${"1".repeat(32)}` },
      toolOutput: {
        workspace_id: `wsp_${"1".repeat(32)}`,
        workspace_slug: "acme",
        workspace_name: "Acme Startup",
        workspace_url: "https://app.qa.army/dashboard/acme/projects",
        plan_name: "Startup",
        usage_status: "AUTHORITATIVE",
        saved_tests_limit: null,
        saved_tests_used: null,
        included_runs_limit: 750,
        runs_consumed: 50,
        runs_reserved: 0,
        runs_remaining: 700,
        max_concurrent_runs: 5,
        max_fix_draft_prs: null,
        resets_at: "2027-01-01T00:00:00.000Z",
      },
    };

    const html = renderToStaticMarkup(<FreeTierStatusView />);
    expect(html).toContain("Startup");
    expect(html).toContain("700 / 750");
    expect(html).toContain("Unlimited");
    expect(html).toContain("5 parallel");
    expect(html).not.toContain("10 max");
    expect(html).not.toContain("2 parallel");
  });

  it("renders Run verdict, step outcomes, and replay CTA", () => {
    const runId = `run_${"4".repeat(32)}`;
    mockToolContext = {
      status: "ready",
      toolInput: { run_id: runId },
      toolOutput: {
        id: runId,
        status: "FAILED",
        workspace_id: `wsp_${"1".repeat(32)}`,
        project_id: `prj_${"2".repeat(32)}`,
        test_group_id: null,
        test_id: `tst_${"3".repeat(32)}`,
        run_url: `https://app.qa.army/dashboard/acme/projects/prj_${"2".repeat(32)}/tests/tst_${"3".repeat(32)}/runs/${runId}`,
        context_schema_version: 5,
        context_hash: `sha256:${"a".repeat(64)}`,
        resolved_at: "2026-12-07T00:00:00.000Z",
        completed_at: "2026-12-07T00:00:05.000Z",
        cancellation_requested_at: null,
        duration_ms: 5000,
        outcome_summary: "Expected checkout button to be enabled.",
        steps: [
          { position: 0, type: "act", instruction: "Open /checkout", status: "PASSED", duration_ms: 1200 },
          { position: 1, type: "assert", instruction: "Verify Pay button enabled", status: "FAILED", duration_ms: 3800 },
        ],
      },
    };

    const html = renderToStaticMarkup(<RunVerdictView />);
    expect(html).toContain(runId);
    expect(html).toContain("FAILED");
    expect(html).toContain("5s");
    expect(html).toContain("Verify Pay button enabled");
    expect(html).toContain("Open Replay on app.qa.army");
    expect(html).toContain("border-radius:0");
  });

  it("renders PR verification suites without claiming merge readiness", () => {
    const prvId = `prv_${"5".repeat(32)}`;
    mockToolContext = {
      status: "ready",
      toolInput: { verification_id: prvId },
      toolOutput: {
        id: prvId,
        project_id: `prj_${"2".repeat(32)}`,
        status: "COMPLETED",
        verdict: "PASSED",
        pr_number: 231,
        head_sha: "deadbeef12345678",
        repository: "QA-army/demo",
        regression_status: "PASSED",
        dynamic_status: "PASSED",
        runs: [{ run_id: `run_${"4".repeat(32)}`, test_name: "Open Project Integrations", suite: "dynamic", status: "PASSED" }],
        total_runs: 1,
        truncated: false,
        app_url: `https://app.qa.army/dashboard/acme/projects/prj_${"2".repeat(32)}/prs/231`,
        human_review_note: "Verification evidence reflects observed Runs on this PR head; human reviewers approve and merge pull requests.",
      },
    };

    const html = renderToStaticMarkup(<PrVerificationView />);
    expect(html).toContain("#231");
    expect(html).toContain("QA-army/demo");
    expect(html).toContain("Open Project Integrations");
    expect(html).toContain("human reviewers approve and merge pull requests");
    expect(html.toLowerCase()).not.toContain("ready to merge");
    expect(html).toContain("border-radius:0");
  });

  it("renders unstarted PR tests (run_id: null) alongside regression runs without crashing", () => {
    const prvId = `prv_${"5".repeat(32)}`;
    mockToolContext = {
      status: "ready",
      toolInput: { verification_id: prvId },
      toolOutput: {
        id: prvId,
        project_id: `prj_${"2".repeat(32)}`,
        status: "RUNNING",
        verdict: "RUNNING",
        pr_number: 232,
        head_sha: "deadbeef12345678",
        repository: "QA-army/demo",
        regression_status: "PASSED",
        dynamic_status: "RUNNING",
        runs: [
          { run_id: `run_${"4".repeat(32)}`, test_id: `tst_${"1".repeat(32)}`, test_name: "Sign in", suite: "regression", status: "PASSED" },
          { run_id: null, test_id: `tst_${"2".repeat(32)}`, test_name: "Dynamic Checkout", suite: "dynamic", status: "PENDING" },
        ],
        total_runs: 2,
        truncated: false,
        app_url: "https://app.qa.army/dashboard",
        human_review_note: "Verification evidence reflects observed Runs on this PR head; human reviewers approve and merge pull requests.",
      },
    };

    const html = renderToStaticMarkup(<PrVerificationView />);
    expect(html).toContain("Sign in (regression)");
    expect(html).toContain("Dynamic Checkout (dynamic)");
    expect(html).toContain("PENDING");
    expect(html).toContain("PASSED");
  });
});
