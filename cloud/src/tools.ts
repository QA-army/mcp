import type { CallToolResult, MCPServer, OAuthAuth, RequestContext } from "mcp-use";
import type { WorkOSOAuthUser } from "mcp-use/oauth/workos";
import * as z from "zod";
import { deriveStartRunIdempotencyKey, QaArmyApiClient, QaArmyApiError, type TestUrlOptions } from "./api.js";
import {
  executionPlatformSchema,
  freeTierStatusOutputSchema,
  genericRecordOutputSchema,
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

  return {
    workspacesList,
    workspacesCreate,
    projectsList,
    projectsCreate,
    testsList,
    testsGet,
    testsCreate,
    testsDelete,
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
  };
}

export type { OAuthAuth };
