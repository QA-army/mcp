import type { CallToolResult, MCPServer, RequestContext } from "mcp-use";
import type { WorkOSOAuthUser } from "mcp-use/oauth/workos";
import * as z from "zod";
import { deriveStartRunIdempotencyKey, QaArmyApiClient, QaArmyApiError, type TestUrlOptions } from "./api.js";
import {
  bugRefSchema,
  executionPlatformSchema,
  freeTierStatusOutputSchema,
  genericRecordOutputSchema,
  memoryIdSchema,
  prVerificationOutputSchema,
  projectCreateInputSchema,
  projectIdSchema,
  personaIdSchema,
  requestKeySchema,
  runEvidenceOutputSchema,
  runIdSchema,
  runReceiptSchema,
  screenGraphCrawlInputSchema,
  screenGraphIdSchema,
  screenGraphJourneySchema,
  screenIdSchema,
  testIdSchema,
  testsCreateInputSchema,
  testsDeleteInputSchema,
  testUrlInputSchema,
  testUrlOutputSchema,
  unblockerIdSchema,
  verificationIdSchema,
  workspaceCreateInputSchema,
  workspaceIdSchema,
} from "./schemas.js";

const readOnlyAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

const mutateClosedAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
} as const;

const mutateOpenWorldAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: true,
} as const;

type CloudCtx = RequestContext<WorkOSOAuthUser, true>;

function bearerFromContext(ctx: CloudCtx): string {
  const token = ctx.auth?.accessToken;
  if (typeof token === "string" && token.trim().length > 0) {
    return token;
  }
  const header = ctx.request?.header("authorization") ?? ctx.req?.header("authorization");
  const match = header?.match(/^Bearer\s+([^\s]{1,4096})$/i);
  if (match?.[1]) {
    return match[1];
  }
  throw new QaArmyApiError(401, "missing_token", "Sign in via WorkOS OAuth to authorize QA.army API requests.");
}

async function runTool<T extends Record<string, unknown>>(
  ctx: CloudCtx,
  work: (token: string) => Promise<T>,
): Promise<(CallToolResult & { structuredContent: T }) | (CallToolResult & { isError: true })> {
  try {
    const token = bearerFromContext(ctx);
    const data = await work(token);
    return {
      content: [{ type: "text", text: JSON.stringify(data) }],
      structuredContent: data,
    };
  } catch (err) {
    const message = err instanceof QaArmyApiError
      ? err.message
      : err instanceof Error && err.message.startsWith("QA.army returned")
        ? err.message
        : "QA.army could not complete the request.";
    return {
      isError: true,
      content: [{ type: "text", text: message }],
    };
  }
}

export function registerQaArmyCloudTools(
  server: MCPServer<WorkOSOAuthUser>,
  api: QaArmyApiClient,
  options: TestUrlOptions = {},
) {
  const workspacesList = server.tool(
    {
      name: "workspaces_list",
      title: "List Workspaces",
      description:
        "List every Workspace authorized for the signed-in QA.army account. If workspaces is empty, call workspaces_create next to create a Workspace before calling projects_create or tests_create.",
      inputSchema: z.strictObject({}),
      outputSchema: genericRecordOutputSchema,
      annotations: readOnlyAnnotations,
    },
    (_input, ctx) =>
      runTool(ctx, async (token) => {
        const res = await api.operation(token, "/v1/workspaces");
        const workspaces = (res as { workspaces?: unknown }).workspaces;
        if (Array.isArray(workspaces) && workspaces.length === 0) {
          return {
            ...res,
            next_action:
              "No Workspace exists for this QA.army account yet. Call workspaces_create (with display_name, name, and a 3-48 character lowercase hyphenated slug) to create a Workspace before calling projects_create or tests_create.",
          };
        }
        return res;
      }),
  );

  const workspacesCreate = server.tool(
    {
      name: "workspaces_create",
      title: "Create Workspace",
      description:
        "Create a new QA.army Workspace (with OWNER membership) for the signed-in account. Call this when workspaces_list returns an empty list before creating a Project or running a Test.",
      inputSchema: workspaceCreateInputSchema,
      outputSchema: genericRecordOutputSchema,
      annotations: mutateClosedAnnotations,
    },
    ({ request_key, ...body }, ctx) =>
      runTool(ctx, (token) =>
        api.operation(token, "/v1/workspaces", {
          method: "POST",
          body,
          ...(request_key ? { idempotencyKey: request_key } : {}),
        }),
      ),
  );

  const projectsList = server.tool(
    {
      name: "projects_list",
      title: "List Projects",
      description: "List Projects inside one authorized Workspace.",
      inputSchema: z.strictObject({ workspace_id: workspaceIdSchema }),
      outputSchema: genericRecordOutputSchema,
      annotations: readOnlyAnnotations,
    },
    ({ workspace_id }, ctx) =>
      runTool(ctx, (token) => api.operation(token, `/v1/workspaces/${encodeURIComponent(workspace_id)}/projects`)),
  );

  const projectsCreate = server.tool(
    {
      name: "projects_create",
      title: "Create Project",
      description: "Create a Web or Mobile Project in one authorized Workspace.",
      inputSchema: projectCreateInputSchema,
      outputSchema: genericRecordOutputSchema,
      annotations: mutateClosedAnnotations,
    },
    ({ workspace_id, request_key, ...body }, ctx) =>
      runTool(ctx, (token) =>
        api.operation(token, `/v1/workspaces/${encodeURIComponent(workspace_id)}/projects`, {
          method: "POST",
          body,
          ...(request_key ? { idempotencyKey: request_key } : {}),
        }),
      ),
  );

  const testsList = server.tool(
    {
      name: "tests_list",
      title: "List Tests",
      description: "List active saved Tests for one authorized Project.",
      inputSchema: z.strictObject({ project_id: projectIdSchema }),
      outputSchema: genericRecordOutputSchema,
      annotations: readOnlyAnnotations,
    },
    ({ project_id }, ctx) =>
      runTool(ctx, (token) => api.operation(token, `/v1/projects/${encodeURIComponent(project_id)}/tests`)),
  );

  const testsGet = server.tool(
    {
      name: "tests_get",
      title: "Get Test",
      description: "Get one authorized Test specification and ordered steps.",
      inputSchema: z.strictObject({ test_id: testIdSchema }),
      outputSchema: genericRecordOutputSchema,
      annotations: readOnlyAnnotations,
    },
    ({ test_id }, ctx) => runTool(ctx, (token) => api.operation(token, `/v1/tests/${encodeURIComponent(test_id)}`)),
  );

  const testsCreate = server.tool(
    {
      name: "tests_create",
      title: "Create Test",
      description: "Create a durable Test with ordered steps in one authorized Project. Supports act, assert, files, screenshot, login, signup, verify_otp, and verify_link steps, plus optional execution_runtime ('e2e' or 'midscene'). Optional platform is web, ios, android, desktop, or mac, and every plan accepts every value. Omit it to keep the platform implied by native_target (web when absent). ios, android, desktop, and mac require the matching native_target. Saving does not start a Run. If you hit the Free 10-Test limit, call tests_delete to remove an unused Test or upgrade.",
      inputSchema: testsCreateInputSchema,
      outputSchema: genericRecordOutputSchema,
      annotations: mutateClosedAnnotations,
    },
    ({ project_id, request_key, ...body }, ctx) =>
      runTool(ctx, async (token) => {
        try {
          return await api.operation(token, `/v1/projects/${encodeURIComponent(project_id)}/tests`, {
            method: "POST",
            body,
            ...(request_key ? { idempotencyKey: request_key } : {}),
          });
        } catch (err) {
          if (
            err instanceof QaArmyApiError &&
            err.status === 409 &&
            (err.code === "plan_upgrade_required" || /free plan|10 saved tests/i.test(err.message))
          ) {
            const base = err.remediation ?? "The Free plan allows up to 10 saved Tests.";
            const hint = /tests_delete/i.test(base)
              ? base
              : `${base} Call tests_list and tests_delete to remove an unused Test, or upgrade at https://app.qa.army/dashboard.`;
            throw new QaArmyApiError(err.status, err.code ?? "plan_upgrade_required", hint);
          }
          throw err;
        }
      }),
  );

  const testsDelete = server.tool(
    {
      name: "tests_delete",
      title: "Delete Test",
      description: "Archive and remove an existing saved Test by test_id (reads its current version and sends DELETE with If-Match) to free a slot under the 10-Test Free plan cap.",
      inputSchema: testsDeleteInputSchema,
      outputSchema: genericRecordOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    ({ test_id }, ctx) => runTool(ctx, (token) => api.deleteTest(token, test_id)),
  );

  const testsRun = server.tool(
    {
      name: "tests_run",
      title: "Run Test",
      description:
        "Create and start a QA.army Cloud Run for a saved Test in a fresh, isolated browser or device environment. Optional platform must be web, ios, android, desktop, or mac and must match the saved Test. Every plan accepts every platform. web starts the existing runner. ios, android, desktop, and mac return HTTP 503 code dependency_unavailable with the message platform runner not yet available, and are not queued. That error is passed through. Run isolation separates runner compute, cookies, and browser storage between Runs; however, saved Tests execute real actions against the Project's target URL and may create records, submit forms, or modify state on that target environment. If the saved Test has ephemeral_created_resource_cleanup enabled, completing the Run also removes disposable signup or fixture resources created during that Run. Each Run consumes Workspace Cloud Run quota (1 Run for Web, 2 Runs for Mobile). Call 'tests_get' first so the user can review saved steps before running against sensitive environments.",
      inputSchema: z.strictObject({
        test_id: testIdSchema,
        request_key: requestKeySchema.optional(),
        platform: executionPlatformSchema.optional(),
      }),
      outputSchema: runReceiptSchema,
      annotations: mutateOpenWorldAnnotations,
    },
    ({ test_id, request_key, platform }, ctx) =>
      runTool(ctx, async (token) => {
        const created = await api.createRun(token, test_id, request_key, platform);
        if (created.status !== "READY") {
          return created;
        }
        return api.startRun(token, created.id, deriveStartRunIdempotencyKey(created.id, request_key));
      }),
  );

  const testUrl = server.tool(
    {
      name: "test_url",
      title: "Test URL",
      description:
        "One-shot QA onboarding and execution for a web URL. Automatically selects or creates a Workspace, matches or creates a Web Project for the URL, and either runs an existing enabled Web Test (when no custom prompt is given) or starts browser-first onboarding Test generation. Polls within wait_ms (default 25000, max 45000) and returns either a Run receipt (when a Run starts or completes) or live onboarding progress with generation_id, explore_run_id, live_watch_url, and next_step without timing out.",
      inputSchema: testUrlInputSchema,
      outputSchema: testUrlOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    (input, ctx) => runTool(ctx, (token) => api.testUrl(token, input, options)),
  );

  const screenGraphCrawl = server.tool(
    {
      name: "screen_graph_crawl",
      title: "Crawl Screen Graph",
      description:
        "Start a screen-graph.v0 crawl with POST /v1/screen-graphs and Idempotency-Key. The first call returns 201. The same key returns 200 with duplicate:true and does not start another crawl. max_depth is 0-4 and page_budget is 1-12. v0 crawls public web targets only. The returned run_id is the crawl attempt, not a metered Test Run. persona_id is an existing persona handle, not an ICP or Personas identification. Screenshot fields are evidence ids and hashes, never image bytes or signed URLs. This route is not on production until the platform screen-graph change is released; 404 and 503 are returned as errors.",
      inputSchema: screenGraphCrawlInputSchema,
      outputSchema: genericRecordOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    ({ idempotency_key, ...body }, ctx) =>
      runTool(ctx, (token) =>
        api.operation(token, "/v1/screen-graphs", {
          method: "POST",
          body,
          idempotencyKey: idempotency_key,
        }),
      ),
  );

  const screenGraphGet = server.tool(
    {
      name: "screen_graph_get",
      title: "Get Screen Graph",
      description:
        "Read one screen graph with GET /v1/screen-graphs/{id}, including screens, edges, journeys, and ordered events. Graph ids are sgr_ plus 32 hex characters. Unknown graphs return 404.",
      inputSchema: z.strictObject({ graph_id: screenGraphIdSchema }),
      outputSchema: genericRecordOutputSchema,
      annotations: readOnlyAnnotations,
    },
    ({ graph_id }, ctx) =>
      runTool(ctx, (token) => api.operation(token, `/v1/screen-graphs/${encodeURIComponent(graph_id)}`)),
  );

  const screenGraphGetScreen = server.tool(
    {
      name: "screen_graph_get_screen",
      title: "Get Screen",
      description:
        "Read one screen with GET /v1/screen-graphs/{id}/screens/{screenId}. Screen ids are scr_ plus 32 hex characters. A screen has id, url, route, title, platform, screenshot, fingerprint, and interactive_elements.",
      inputSchema: z.strictObject({ graph_id: screenGraphIdSchema, screen_id: screenIdSchema }),
      outputSchema: genericRecordOutputSchema,
      annotations: readOnlyAnnotations,
    },
    ({ graph_id, screen_id }, ctx) =>
      runTool(ctx, (token) =>
        api.operation(token, `/v1/screen-graphs/${encodeURIComponent(graph_id)}/screens/${encodeURIComponent(screen_id)}`),
      ),
  );

  const screenGraphJourneys = server.tool(
    {
      name: "screen_graph_journeys",
      title: "List Screen Graph Journeys",
      description:
        "Read journeys stored on a screen graph. Each journey is {id, name, edge_ids, to_screen_id}. Journey ids are jny_, edge ids are edg_, and screen ids are scr_, each plus 32 hex characters. These are paths on that crawl, up to 25. There is no platform API that identifies ICP or Personas. The product catalog of critical journeys 1, 2, 3, 5, 10, 15, and 25 is not returned here.",
      inputSchema: z.strictObject({ graph_id: screenGraphIdSchema }),
      outputSchema: z.strictObject({
        graph_id: screenGraphIdSchema,
        journeys: z.array(screenGraphJourneySchema).max(25),
      }),
      annotations: readOnlyAnnotations,
    },
    ({ graph_id }, ctx) =>
      runTool(ctx, async (token) => {
        const payload = await api.operation(token, `/v1/screen-graphs/${encodeURIComponent(graph_id)}`);
        const graph = payload.screen_graph;
        if (!graph || typeof graph !== "object" || Array.isArray(graph)) {
          throw new Error("QA.army returned an invalid screen graph");
        }
        const record = graph as Record<string, unknown>;
        const parsed = z.array(screenGraphJourneySchema).max(25).safeParse(record.journeys);
        if (typeof record.id !== "string" || !/^sgr_[a-f0-9]{32}$/.test(record.id) || !parsed.success) {
          throw new Error("QA.army returned an invalid screen graph");
        }
        return { graph_id: record.id, journeys: parsed.data };
      }),
  );

  const runsGet = server.tool(
    {
      name: "runs_get",
      title: "Get Run Verdict",
      description:
        "Inspect live Run status and verdict (PASSED, FAILED, ERROR, CANCELLED), each step's outcome with the reason a step failed, and the immutable replay link. A step marked UNKNOWN has no recorded outcome; never report it as passed.",
      inputSchema: z.strictObject({ run_id: runIdSchema }),
      outputSchema: runReceiptSchema,
      annotations: readOnlyAnnotations,
      _meta: {
        "openai/toolInvocation": {
          invoking: "Loading Run verdict…",
          invoked: "Loaded Run verdict",
        },
        "openai/toolInvocation/invoking": "Loading Run verdict…",
        "openai/toolInvocation/invoked": "Loaded Run verdict",
      },
      view: {
        name: "run-verdict",
        description: "Displays Run status, step outcomes, duration, immutable evidence metadata, and replay link.",
        domain: "https://app.qa.army",
        prefersBorder: true,
      },
    },
    ({ run_id }, ctx) => runTool(ctx, (token) => api.getRun(token, run_id)),
  );

  const runsEvidence = server.tool(
    {
      name: "runs_evidence",
      title: "List Run Evidence Metadata",
      description:
        "List immutable evidence metadata (IDs, SHA-256 digests, byte sizes) for a Run without exposing raw signed storage URLs.",
      inputSchema: z.strictObject({ run_id: runIdSchema }),
      outputSchema: runEvidenceOutputSchema,
      annotations: readOnlyAnnotations,
    },
    ({ run_id }, ctx) => runTool(ctx, (token) => api.getRunEvidence(token, run_id)),
  );

  const prsList = server.tool(
    {
      name: "prs_list",
      title: "List PR Verifications",
      description: "List GitHub PR dynamic and regression verifications for one authorized Project.",
      inputSchema: z.strictObject({ project_id: projectIdSchema }),
      outputSchema: genericRecordOutputSchema,
      annotations: readOnlyAnnotations,
    },
    ({ project_id }, ctx) =>
      runTool(ctx, (token) => api.operation(token, `/v1/projects/${encodeURIComponent(project_id)}/pr-verifications`)),
  );

  const prsGet = server.tool(
    {
      name: "prs_get",
      title: "Get PR Verification",
      description:
        "Read Regression and Dynamic suite Run verdicts for one PR verification (capped at 50 Runs per response, with total_runs and truncated flags linking to app.qa.army for full suites). Human reviewers approve and merge pull requests.",
      inputSchema: z.strictObject({ verification_id: verificationIdSchema }),
      outputSchema: prVerificationOutputSchema,
      annotations: readOnlyAnnotations,
      _meta: {
        "openai/toolInvocation": {
          invoking: "Loading PR verification…",
          invoked: "Loaded PR verification",
        },
        "openai/toolInvocation/invoking": "Loading PR verification…",
        "openai/toolInvocation/invoked": "Loaded PR verification",
      },
      view: {
        name: "pr-verification",
        description: "Displays Regression and Dynamic PR verification Run verdicts and links to app.qa.army.",
        domain: "https://app.qa.army",
        prefersBorder: true,
      },
    },
    ({ verification_id }, ctx) => runTool(ctx, (token) => api.getPrVerification(token, verification_id)),
  );

  const signalsSend = server.tool(
    {
      name: "signals_send",
      title: "Send QA Signal",
      description:
        "Send a production error, telemetry anomaly, or QA signal to queue an asynchronous QA.army Scout investigation for an authorized Project (subject to the Workspace daily signal cap and consecutive-failure circuit breaker). Reproduction investigations may navigate or interact with the Project's target URL and consume Workspace Cloud Run quota when triggered Runs execute. Confirm with the user before submitting signals for sensitive environments.",
      inputSchema: z.strictObject({
        project_id: projectIdSchema,
        message: z
          .string()
          .min(1)
          .max(4000)
          .describe("Production error, telemetry anomaly, or bug description to investigate (1-4000 characters)."),
        persona_id: personaIdSchema
          .optional()
          .describe("Optional saved Project Persona ID (per_<32 hex>) whose journey instructions guide the Scout investigation."),
        source: z
          .string()
          .min(1)
          .max(120)
          .optional()
          .describe("Optional signal origin label identifying where the event came from (for example, 'sentry', 'posthog', 'datadog', or 'manual')."),
        request_key: requestKeySchema.optional(),
      }),
      outputSchema: genericRecordOutputSchema,
      annotations: mutateOpenWorldAnnotations,
    },
    ({ project_id, message, persona_id, source, request_key }, ctx) =>
      runTool(ctx, (token) =>
        api.operation(token, `/v1/projects/${encodeURIComponent(project_id)}/signals`, {
          method: "POST",
          body: {
            message,
            ...(persona_id ? { persona_id } : {}),
            ...(source ? { source } : {}),
          },
          ...(request_key ? { idempotencyKey: request_key } : {}),
        }),
      ),
  );

  const signalsList = server.tool(
    {
      name: "signals_list",
      title: "List QA Signals",
      description: "List QA signals submitted for an authorized Project.",
      inputSchema: z.strictObject({ project_id: projectIdSchema }),
      outputSchema: genericRecordOutputSchema,
      annotations: readOnlyAnnotations,
    },
    ({ project_id }, ctx) =>
      runTool(ctx, (token) => api.operation(token, `/v1/projects/${encodeURIComponent(project_id)}/signals`)),
  );

  const accountFreeTierStatus = server.tool(
    {
      name: "account_free_tier_status",
      title: "Workspace Entitlement & Usage",
      description:
        "Check the current plan name, saved Test allowance (10 on Free), and Cloud Run balance for an authorized Workspace. Free is $0 with 100 Cloud Runs/mo (renews monthly). Web, mobile, desktop, and Mac testing are included on every plan.",
      inputSchema: z.strictObject({ workspace_id: workspaceIdSchema }),
      outputSchema: freeTierStatusOutputSchema,
      annotations: readOnlyAnnotations,
      _meta: {
        "openai/toolInvocation": {
          invoking: "Checking Workspace usage…",
          invoked: "Checked Workspace usage",
        },
        "openai/toolInvocation/invoking": "Checking Workspace usage…",
        "openai/toolInvocation/invoked": "Checked Workspace usage",
      },
      view: {
        name: "free-tier-status",
        description: "Displays the current QA.army Workspace entitlement, saved Test usage, Cloud Run balance, and concurrency limit.",
        domain: "https://app.qa.army",
        prefersBorder: true,
      },
    },
    ({ workspace_id }, ctx) => runTool(ctx, (token) => api.getFreeTierStatus(token, workspace_id)),
  );

  const testsQuarantine = server.tool(
    {
      name: "tests_quarantine",
      title: "Quarantine or Restore Flaky Test",
      description:
        "Quarantine a flaky saved Test (or clear quarantine when quarantine is false) so it stops failing pull request pipelines while QA.army heals the steps without deleting the Test.",
      inputSchema: z.strictObject({
        test_id: testIdSchema,
        quarantine: z.boolean().describe("Set true to quarantine the saved Test, or false to restore it to active gating."),
        reason: z
          .string()
          .max(500)
          .nullable()
          .optional()
          .describe("Optional human-readable reason for quarantining the Test (up to 500 characters)."),
      }),
      outputSchema: genericRecordOutputSchema,
      annotations: mutateClosedAnnotations,
    },
    ({ test_id, quarantine, reason }, ctx) =>
      runTool(ctx, (token) =>
        api.operation(token, `/v1/tests/${encodeURIComponent(test_id)}/quarantine`, {
          method: "POST",
          body: {
            quarantine,
            ...(reason !== undefined ? { reason } : {}),
          },
        }),
      ),
  );

  const nextActionsGet = server.tool(
    {
      name: "next_actions_get",
      title: "Get Project Next Action & Ranked Items",
      description:
        "Read the single #1 recommended Next action (active Run unblocker first, then 100%-confirmed failed bug on the Run page, otherwise top DecisionModel-ranked To-do), top ranked items, Get Started progress, and composer prompts for an authorized Project.",
      inputSchema: z.strictObject({
        project_id: projectIdSchema,
        limit: z
          .number()
          .int()
          .min(1)
          .max(8)
          .optional()
          .describe("Maximum number of ranked action items to return (1-8, default 5)."),
      }),
      outputSchema: genericRecordOutputSchema,
      annotations: readOnlyAnnotations,
    },
    ({ project_id, limit }, ctx) =>
      runTool(ctx, (token) => {
        const suffix = limit !== undefined ? `?limit=${limit}` : "";
        return api.operation(token, `/v1/projects/${encodeURIComponent(project_id)}/next-actions${suffix}`);
      }),
  );

  const nextActionsAct = server.tool(
    {
      name: "next_actions_act",
      title: "Act on Next Action, Run Unblocker, or To-do",
      description:
        "Execute an action on a Run unblocker, confirmed Run bug, proposed Memory confirmation (keep, bug, not_true), flaky Test quarantine, or Product To-do over the canonical underlying record.",
      inputSchema: z.strictObject({
        project_id: projectIdSchema,
        item_id: z
          .string()
          .regex(/^[A-Za-z0-9._:-]{3,120}$/)
          .describe("Target action item identifier (ubl_..., bug_..., mem_..., pir_..., tst_..., or typed setup id)."),
        action: z
          .string()
          .min(1)
          .max(64)
          .describe("Action verb offered on the item (for example, 'keep', 'bug', 'not_true', 'confirm', 'quarantine_test', or 'resolve')."),
        revision: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("Expected Memory revision when acting on a mem_... proposal."),
        value_handle: z
          .string()
          .min(1)
          .max(200)
          .optional()
          .describe("Opaque transient secret broker handle when resolving an OTP or credential unblocker (never raw secret text)."),
        severity: z
          .enum(["P0", "P1", "P2", "P3"])
          .optional()
          .describe("Optional bug severity override when confirming or reprioritizing a bug."),
        reason: z
          .string()
          .max(500)
          .nullable()
          .optional()
          .describe("Optional quarantine or triage note (up to 500 characters)."),
        request_key: requestKeySchema.optional(),
      }),
      outputSchema: genericRecordOutputSchema,
      annotations: mutateClosedAnnotations,
    },
    ({ project_id, item_id, request_key, ...body }, ctx) =>
      runTool(ctx, (token) =>
        api.operation(
          token,
          `/v1/projects/${encodeURIComponent(project_id)}/next-actions/${encodeURIComponent(item_id)}/act`,
          {
            method: "POST",
            body,
            ...(request_key ? { idempotencyKey: request_key } : {}),
          },
        ),
      ),
  );

  const actionCatalogGet = server.tool(
    {
      name: "action_catalog_get",
      title: "Get 84-Item Typed Action Catalog",
      description:
        "Read the complete 84-item typed user action catalog (24 Run unblockers and 60 Product To-dos across 9 domains) and active action_type_ids for an authorized Project.",
      inputSchema: z.strictObject({ project_id: projectIdSchema }),
      outputSchema: genericRecordOutputSchema,
      annotations: readOnlyAnnotations,
    },
    ({ project_id }, ctx) =>
      runTool(ctx, (token) => api.operation(token, `/v1/projects/${encodeURIComponent(project_id)}/action-catalog`)),
  );

  const unblockersList = server.tool(
    {
      name: "unblockers_list",
      title: "List Active Run Unblockers",
      description:
        "List active Run unblockers (strictly separate from Product To-dos) across blocked Sub-steps, Project Home, and Chat.",
      inputSchema: z.strictObject({
        project_id: projectIdSchema,
        run_id: runIdSchema.optional().describe("Optional Run ID filter to inspect unblockers for one specific Run."),
        include_resolved: z
          .boolean()
          .optional()
          .describe("When true, includes resolved unblockers alongside active NEEDS_YOU unblockers."),
      }),
      outputSchema: genericRecordOutputSchema,
      annotations: readOnlyAnnotations,
    },
    ({ project_id, run_id, include_resolved }, ctx) =>
      runTool(ctx, (token) => {
        const qs = new URLSearchParams();
        if (run_id) qs.set("run_id", run_id);
        if (include_resolved) qs.set("include_resolved", "true");
        const suffix = qs.toString() ? `?${qs.toString()}` : "";
        return api.operation(token, `/v1/projects/${encodeURIComponent(project_id)}/unblockers${suffix}`);
      }),
  );

  const unblockersResolve = server.tool(
    {
      name: "unblockers_resolve",
      title: "Resolve Run Unblocker",
      description:
        "Resolve or dismiss a Run unblocker once across Sub-step, Home, and Chat. Pass transient credentials or verification codes only via value_handle, never raw secret text.",
      inputSchema: z.strictObject({
        project_id: projectIdSchema,
        unblocker_id: unblockerIdSchema,
        action: z
          .string()
          .min(1)
          .max(64)
          .optional()
          .describe("Resolution action identifier (defaults to 'resolve'; pass 'dismiss' to dismiss)."),
        value_handle: z
          .string()
          .min(1)
          .max(200)
          .optional()
          .describe("Opaque transient broker handle when providing an OTP or credential reference."),
      }),
      outputSchema: genericRecordOutputSchema,
      annotations: mutateClosedAnnotations,
    },
    ({ project_id, unblocker_id, ...body }, ctx) =>
      runTool(ctx, (token) =>
        api.operation(
          token,
          `/v1/projects/${encodeURIComponent(project_id)}/unblockers/${encodeURIComponent(unblocker_id)}/resolve`,
          {
            method: "POST",
            body,
          },
        ),
      ),
  );

  const memoriesBrief = server.tool(
    {
      name: "memories_brief",
      title: "Get Project Memory Brief",
      description:
        "Read the Project Memory brief: pending 'Is this right?' confirm blocks, Project-scoped summary, optional high-level Workspace overview, and Rules, Personas, How it behaves, and How to test it sections.",
      inputSchema: z.strictObject({ project_id: projectIdSchema }),
      outputSchema: genericRecordOutputSchema,
      annotations: readOnlyAnnotations,
    },
    ({ project_id }, ctx) =>
      runTool(ctx, (token) => api.operation(token, `/v1/projects/${encodeURIComponent(project_id)}/memory/brief`)),
  );

  const memoriesDecide = server.tool(
    {
      name: "memories_decide",
      title: "Decide Memory Proposal",
      description:
        "Decide on a proposed Project Memory record: APPROVED (Keep it), BUG (It is a bug — files a Run-linked Project Bug), REJECTED (Not true), or ARCHIVED.",
      inputSchema: z.strictObject({
        project_id: projectIdSchema,
        memory_id: memoryIdSchema,
        revision: z.number().int().positive().describe("Current Memory revision integer."),
        decision: z.enum(["APPROVED", "BUG", "REJECTED", "ARCHIVED"]).describe("Human decision for the Memory record."),
      }),
      outputSchema: genericRecordOutputSchema,
      annotations: mutateClosedAnnotations,
    },
    ({ project_id, memory_id, revision, decision }, ctx) =>
      runTool(ctx, (token) =>
        api.operation(token, `/v1/projects/${encodeURIComponent(project_id)}/memory/${encodeURIComponent(memory_id)}`, {
          method: "POST",
          body: { revision, decision },
        }),
      ),
  );

  const bugsList = server.tool(
    {
      name: "bugs_list",
      title: "List Project Bugs",
      description:
        "List deduplicated Project bugs (with 3-vector Priority Intelligence and Run review URLs), state-group counts, and bug settings. Pass run_id to fetch or materialize the confirmed bug for a FAILED Run.",
      inputSchema: z.strictObject({
        project_id: projectIdSchema,
        state_group: z
          .enum(["TRIAGE", "OPEN", "FIXING", "DRAFT_PR", "VERIFYING", "RESOLVED", "IGNORED"])
          .optional()
          .describe("Optional workflow state-group filter."),
        category: z
          .enum(["FUNCTIONAL", "LATENCY_CPU", "MEMORY", "CONSOLE_5XX"])
          .optional()
          .describe("Optional bug category filter."),
        severity: z
          .enum(["P0", "P1", "P2", "P3"])
          .optional()
          .describe("Optional priority severity filter."),
        run_id: runIdSchema
          .optional()
          .describe("Optional Run ID filter returning confirmed bugs linked to that Run."),
      }),
      outputSchema: genericRecordOutputSchema,
      annotations: readOnlyAnnotations,
    },
    ({ project_id, state_group, category, severity, run_id }, ctx) =>
      runTool(ctx, (token) => {
        const qs = new URLSearchParams();
        if (state_group) qs.set("stateGroup", state_group);
        if (category) qs.set("category", category);
        if (severity) qs.set("severity", severity);
        if (run_id) qs.set("run_id", run_id);
        const suffix = qs.toString() ? `?${qs.toString()}` : "";
        return api.operation(token, `/v1/projects/${encodeURIComponent(project_id)}/bugs${suffix}`);
      }),
  );

  const bugsGet = server.tool(
    {
      name: "bugs_get",
      title: "Get Project Bug & Priority Intelligence",
      description:
        "Read one Project bug by bug_... ID or Project key (e.g. QA-1) including its Priority Intelligence rationale, runReviewUrl, evidence packet, and recent Run occurrences.",
      inputSchema: z.strictObject({
        project_id: projectIdSchema,
        bug_id: bugRefSchema,
      }),
      outputSchema: genericRecordOutputSchema,
      annotations: readOnlyAnnotations,
    },
    ({ project_id, bug_id }, ctx) =>
      runTool(ctx, (token) =>
        api.operation(token, `/v1/projects/${encodeURIComponent(project_id)}/bugs/${encodeURIComponent(bug_id)}`),
      ),
  );

  const bugsTriage = server.tool(
    {
      name: "bugs_triage",
      title: "Triage Project Bug",
      description:
        "Transition a Project bug across workflow states (accept, ignore, snooze, mark_duplicate, resolve, reopen, intentional) or override its severity (calibrating route Priority Intelligence).",
      inputSchema: z.strictObject({
        project_id: projectIdSchema,
        bug_id: bugRefSchema,
        action: z
          .enum(["accept", "ignore", "snooze", "mark_duplicate", "resolve", "reopen", "intentional"])
          .describe("Triage transition action to apply."),
        severity: z
          .enum(["P0", "P1", "P2", "P3"])
          .optional()
          .describe("Optional explicit priority override (P0-P3)."),
        snoozed_until: z
          .string()
          .max(64)
          .optional()
          .describe("Optional UTC RFC3339 timestamp when a snoozed bug should wake."),
        duplicate_of_bug_id: z
          .string()
          .regex(/^bug_[a-f0-9]{32}$/)
          .optional()
          .describe("Canonical bug_<32 hex> ID when action is mark_duplicate."),
      }),
      outputSchema: genericRecordOutputSchema,
      annotations: mutateClosedAnnotations,
    },
    ({ project_id, bug_id, action, severity, snoozed_until, duplicate_of_bug_id }, ctx) =>
      runTool(ctx, (token) =>
        api.operation(token, `/v1/projects/${encodeURIComponent(project_id)}/bugs/${encodeURIComponent(bug_id)}`, {
          method: "PATCH",
          body: {
            action,
            ...(severity ? { severity } : {}),
            ...(snoozed_until ? { snoozedUntil: snoozed_until } : {}),
            ...(duplicate_of_bug_id ? { duplicateOfBugId: duplicate_of_bug_id } : {}),
          },
        }),
      ),
  );

  const bugsReprioritize = server.tool(
    {
      name: "bugs_reprioritize",
      title: "Recompute or Override Bug Priority Intelligence",
      description:
        "Recompute or override dynamic Bug Priority Intelligence across user_action, user_context (kept Rules, critical UserJourneys, PR blockers), and usage_context (PostHog signals, ScreenGraph volume, occurrences, regressions).",
      inputSchema: z.strictObject({
        project_id: projectIdSchema,
        bug_id: bugRefSchema,
        severity: z
          .enum(["P0", "P1", "P2", "P3"])
          .optional()
          .describe("Optional explicit priority override (P0-P3)."),
        confirmed: z
          .boolean()
          .optional()
          .describe("Mark true when user review confirmed the bug on the Run page."),
        fix_requested: z
          .boolean()
          .optional()
          .describe("Mark true when the user requested a Verified Fix Draft PR for this bug."),
      }),
      outputSchema: genericRecordOutputSchema,
      annotations: mutateClosedAnnotations,
    },
    ({ project_id, bug_id, ...body }, ctx) =>
      runTool(ctx, (token) =>
        api.operation(
          token,
          `/v1/projects/${encodeURIComponent(project_id)}/bugs/${encodeURIComponent(bug_id)}/reprioritize`,
          {
            method: "POST",
            body,
          },
        ),
      ),
  );

  return {
    workspacesList,
    workspacesCreate,
    projectsList,
    projectsCreate,
    testsList,
    testsGet,
    testsCreate,
    testsDelete,
    testsQuarantine,
    testsRun,
    testUrl,
    screenGraphCrawl,
    screenGraphGet,
    screenGraphGetScreen,
    screenGraphJourneys,
    runsGet,
    runsEvidence,
    prsList,
    prsGet,
    signalsSend,
    signalsList,
    accountFreeTierStatus,
    nextActionsGet,
    nextActionsAct,
    actionCatalogGet,
    unblockersList,
    unblockersResolve,
    memoriesBrief,
    memoriesDecide,
    bugsList,
    bugsGet,
    bugsTriage,
    bugsReprioritize,
  };
}
