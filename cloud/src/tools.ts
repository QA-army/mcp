import { createHash } from "node:crypto";
import type { CallToolResult, MCPServer, OAuthAuth, RequestContext } from "mcp-use";
import type { WorkOSOAuthUser } from "mcp-use/oauth/workos";
import * as z from "zod";
import { QaArmyApiClient, QaArmyApiError } from "./api.js";
import {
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
  testIdSchema,
  testsCreateInputSchema,
  verificationIdSchema,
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
    const message = err instanceof QaArmyApiError ? err.message : "QA.army could not complete the request.";
    return {
      isError: true,
      content: [{ type: "text", text: message }],
    };
  }
}

function deriveStartRunIdempotencyKey(runId: string, requestKey?: string): string {
  if (!requestKey) {
    return `start:${runId}`;
  }
  const candidate = `${requestKey}:start`;
  if (candidate.length <= 128) {
    return candidate;
  }
  const digest = createHash("sha256").update(requestKey).digest("hex").slice(0, 64);
  return `start:${digest}`;
}

export function registerQaArmyCloudTools(
  server: MCPServer<WorkOSOAuthUser>,
  api: QaArmyApiClient,
) {
  const workspacesList = server.tool(
    {
      name: "workspaces_list",
      title: "List Workspaces",
      description: "List every Workspace authorized for the signed-in QA.army account.",
      inputSchema: z.strictObject({}),
      outputSchema: genericRecordOutputSchema,
      annotations: readOnlyAnnotations,
    },
    (_input, ctx) => runTool(ctx, (token) => api.operation(token, "/v1/workspaces")),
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
      description: "Create a durable Test with ordered steps in one authorized Project.",
      inputSchema: testsCreateInputSchema,
      outputSchema: genericRecordOutputSchema,
      annotations: mutateClosedAnnotations,
    },
    ({ project_id, request_key, ...body }, ctx) =>
      runTool(ctx, (token) =>
        api.operation(token, `/v1/projects/${encodeURIComponent(project_id)}/tests`, {
          method: "POST",
          body,
          ...(request_key ? { idempotencyKey: request_key } : {}),
        }),
      ),
  );

  const testsRun = server.tool(
    {
      name: "tests_run",
      title: "Run Test",
      description:
        "Create and start a QA.army Cloud Run for a saved Test in a fresh, isolated browser or device environment. Run isolation separates runner compute, cookies, and browser storage between Runs; however, saved Tests execute real actions against the Project's target URL and may create records, submit forms, or modify state on that target environment. If the saved Test has ephemeral_created_resource_cleanup enabled, completing the Run also removes disposable signup or fixture resources created during that Run. Each Run consumes Workspace Cloud Run quota (1 Run for Web, 2 Runs for Mobile). Call 'tests_get' first so the user can review saved steps before running against sensitive environments.",
      inputSchema: z.strictObject({
        test_id: testIdSchema,
        request_key: requestKeySchema.optional(),
      }),
      outputSchema: runReceiptSchema,
      annotations: mutateOpenWorldAnnotations,
    },
    ({ test_id, request_key }, ctx) =>
      runTool(ctx, async (token) => {
        const created = await api.createRun(token, test_id, request_key);
        if (created.status !== "READY") {
          return created;
        }
        return api.startRun(token, created.id, deriveStartRunIdempotencyKey(created.id, request_key));
      }),
  );

  const runsGet = server.tool(
    {
      name: "runs_get",
      title: "Get Run Verdict",
      description:
        "Inspect live Run status and verdict (PASSED, FAILED, ERROR, CANCELLED), step outcomes, and immutable replay link.",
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
        "Check the current plan name, saved Test allowance, Cloud Run balance, concurrency limit, and reset date for an authorized QA.army Workspace.",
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
    projectsList,
    projectsCreate,
    testsList,
    testsGet,
    testsCreate,
    testsRun,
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
