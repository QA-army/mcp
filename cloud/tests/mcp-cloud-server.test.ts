import { oauthCustomProvider } from "mcp-use/oauth";
import type { WorkOSOAuthUser } from "mcp-use/oauth/workos";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createQaArmyCloudServer, createWorkOSOAuthConfig, DEFAULT_WORKOS_SUBDOMAIN } from "../src/server.js";

const WORKSPACE_ID = `wsp_${"1".repeat(32)}`;
const PROJECT_ID = `prj_${"2".repeat(32)}`;
const TEST_ID = `tst_${"3".repeat(32)}`;
const RUN_ID = `run_${"4".repeat(32)}`;
const PR_VERIFICATION_ID = `prv_${"5".repeat(32)}`;

function createMockWorkOSOAuth(expectedToken = "test_workos_access_token") {
  return oauthCustomProvider<WorkOSOAuthUser>({
    resource: "https://mcp.qa.army/mcp",
    resourceName: "QA.army MCP Server",
    oauthMetadata: {
      issuer: `https://${DEFAULT_WORKOS_SUBDOMAIN}`,
      authorization_endpoint: `https://${DEFAULT_WORKOS_SUBDOMAIN}/oauth2/authorize`,
      token_endpoint: `https://${DEFAULT_WORKOS_SUBDOMAIN}/oauth2/token`,
      registration_endpoint: `https://${DEFAULT_WORKOS_SUBDOMAIN}/oauth2/register`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
    },
    createTokenVerifier: (resource) => ({
      async verifyAccessToken(token: string) {
        if (token !== expectedToken) {
          throw new Error("Invalid bearer token");
        }
        return {
          token,
          clientId: "client_test",
          scopes: ["openid", "profile", "email"],
          expiresAt: Math.floor(Date.now() / 1000) + 3600,
          resource,
          extra: {
            payload: {
              sub: "user_01TESTWORKOSUSER",
              email: "dev@qa.army",
              email_verified: true,
            },
          },
        };
      },
    }),
    mapAuthInfo: (authInfo) => ({
      user: {
        id: "user_01TESTWORKOSUSER",
        email: "dev@qa.army",
        emailVerified: true,
        roles: [] as string[],
      },
      payload: (authInfo.extra?.payload as Record<string, unknown> | undefined) ?? {},
      permissions: [],
    }),
  });
}

async function parseMcpResponse(response: Response): Promise<Record<string, unknown>> {
  const text = await response.text();
  const contentType = response.headers.get("content-type") ?? "";
  if (contentType.includes("text/event-stream")) {
    const dataLines = text
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .filter(Boolean);
    const last = dataLines.at(-1);
    if (!last) throw new Error(`Empty SSE response: ${text}`);
    return JSON.parse(last) as Record<string, unknown>;
  }
  return JSON.parse(text) as Record<string, unknown>;
}

function mcpRequest(
  body: Record<string, unknown>,
  token?: string,
): Request {
  return new Request("https://mcp.qa.army/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

function primeTestViews(server: ReturnType<typeof createQaArmyCloudServer>["server"]) {
  server.__primeViews(
    {
      "free-tier-status": { kind: "inline", js: "export {};", css: "" },
      "run-verdict": { kind: "inline", js: "export {};", css: "" },
      "pr-verification": { kind: "inline", js: "export {};", css: "" },
    },
    { buildId: "test-build" },
  );
}

describe("QA.army Cloud MCP Server", () => {
  const servers: Array<{ close(): Promise<void> }> = [];

  afterEach(async () => {
    await Promise.all(servers.splice(0).map((s) => s.close()));
  });

  it("configures WorkOS AuthKit OAuth 2.1 provider with canonical default subdomain", () => {
    const oauth = createWorkOSOAuthConfig({ oauthResource: "https://mcp.qa.army/mcp" });
    expect(oauth.oauthMetadata).toMatchObject({
      issuer: "https://heavenly-experience-04.authkit.app",
      authorization_endpoint: "https://heavenly-experience-04.authkit.app/oauth2/authorize",
      token_endpoint: "https://heavenly-experience-04.authkit.app/oauth2/token",
      registration_endpoint: "https://heavenly-experience-04.authkit.app/oauth2/register",
    });
    expect(() => createWorkOSOAuthConfig({ workosSubdomain: "http://insecure.example.com" })).toThrow();
  });

  it("serves public /health, OAuth protected-resource metadata, and rejects unauthenticated /mcp with 401", async () => {
    const { server } = createQaArmyCloudServer({
      oauthResource: "https://mcp.qa.army/mcp",
    });
    primeTestViews(server);
    servers.push(server);

    const health = await server.fetch(new Request("https://mcp.qa.army/health"));
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({
      ok: true,
      service: "qa-army-mcp-cloud",
      endpoint: "/mcp",
    });

    const prm = await server.fetch(
      new Request("https://mcp.qa.army/.well-known/oauth-protected-resource/mcp"),
    );
    expect(prm.status).toBe(200);
    expect(await prm.json()).toMatchObject({
      resource: "https://mcp.qa.army/mcp",
      authorization_servers: ["https://heavenly-experience-04.authkit.app"],
    });

    const unauth = await server.fetch(
      mcpRequest({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1.0.0" } } }),
    );
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("www-authenticate")).toContain("Bearer");
  });

  it("registers all 14 tools, binds 3 Views, forwards ctx.auth.accessToken, and preserves 403 remediation", async () => {
    const apiFetch = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/v1/workspaces")) {
        return new Response(JSON.stringify({ workspaces: [{ id: WORKSPACE_ID, slug: "acme", name: "Acme" }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.endsWith(`/v1/workspaces/${WORKSPACE_ID}`)) {
        return new Response(
          JSON.stringify({
            workspace: { id: WORKSPACE_ID, slug: "acme", name: "Acme" },
            usage: { usage_status: "AUTHORITATIVE", plan_name: "Free", included_runs: 100, runs_consumed: 5, runs_reserved: 0, runs_remaining: 95 },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith("/v1/runs") && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            run: {
              id: RUN_ID,
              status: "READY",
              workspace_id: WORKSPACE_ID,
              project_id: PROJECT_ID,
              test_group_id: null,
              test_id: TEST_ID,
              run_url: `https://app.qa.army/dashboard/acme/projects/${PROJECT_ID}/tests/${TEST_ID}/runs/${RUN_ID}`,
              context_schema_version: 5,
              context_hash: `sha256:${"a".repeat(64)}`,
              resolved_at: "2026-12-07T00:00:00.000Z",
              completed_at: null,
              cancellation_requested_at: null,
              outcome_summary: null,
            },
          }),
          { status: 201, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith(`/v1/runs/${RUN_ID}/start`) && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            run: {
              id: RUN_ID,
              status: "QUEUED",
              workspace_id: WORKSPACE_ID,
              project_id: PROJECT_ID,
              test_group_id: null,
              test_id: TEST_ID,
              run_url: `https://app.qa.army/dashboard/acme/projects/${PROJECT_ID}/tests/${TEST_ID}/runs/${RUN_ID}`,
              context_schema_version: 5,
              context_hash: `sha256:${"a".repeat(64)}`,
              resolved_at: "2026-12-07T00:00:00.000Z",
              completed_at: null,
              cancellation_requested_at: null,
              outcome_summary: null,
            },
          }),
          { status: 202, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith(`/v1/pr-verifications/${PR_VERIFICATION_ID}`)) {
        return new Response(
          JSON.stringify({ code: "forbidden_workspace", remediation: "Join the Workspace to view PR verifications." }),
          { status: 403, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("{}", { status: 404 });
    });

    const token = "workos_oauth_bearer_token_abc";
    const { server } = createQaArmyCloudServer({
      apiBaseUrl: "https://api.qa.army",
      oauth: createMockWorkOSOAuth(token),
      fetch: apiFetch,
    });
    primeTestViews(server);
    servers.push(server);

    const listRes = await server.fetch(
      mcpRequest({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }, token),
    );
    expect(listRes.status).toBe(200);
    const listRpc = await parseMcpResponse(listRes);
    const tools = (
      listRpc.result as {
        tools: Array<{
          name: string;
          description?: string;
          annotations?: Record<string, unknown>;
          inputSchema?: Record<string, unknown>;
          outputSchema?: Record<string, unknown>;
          _meta?: Record<string, unknown>;
        }>;
      }
    ).tools;
    expect(tools.map((t) => t.name)).toEqual([
      "workspaces_list",
      "workspaces_create",
      "projects_list",
      "projects_create",
      "tests_list",
      "tests_get",
      "tests_create",
      "tests_delete",
      "tests_run",
      "test_url",
      "screen_graph_crawl",
      "screen_graph_get",
      "screen_graph_get_screen",
      "screen_graph_journeys",
      "runs_get",
      "runs_evidence",
      "prs_list",
      "prs_get",
      "signals_send",
      "signals_list",
      "account_free_tier_status",
      "tests_quarantine",
      "next_actions_get",
      "next_actions_act",
      "action_catalog_get",
      "unblockers_list",
      "unblockers_resolve",
      "memories_brief",
      "memories_decide",
      "bugs_list",
      "bugs_get",
      "bugs_triage",
      "bugs_reprioritize",
    ]);

    for (const tool of tools) {
      expect(typeof tool.annotations?.readOnlyHint).toBe("boolean");
      expect(typeof tool.annotations?.destructiveHint).toBe("boolean");
      expect(typeof tool.annotations?.openWorldHint).toBe("boolean");
    }
    expect(tools.find((t) => t.name === "tests_run")?.annotations?.openWorldHint).toBe(true);
    expect(tools.find((t) => t.name === "tests_run")?.annotations?.destructiveHint).toBe(true);
    expect(tools.find((t) => t.name === "signals_send")?.annotations?.openWorldHint).toBe(true);
    expect(tools.find((t) => t.name === "signals_send")?.annotations?.destructiveHint).toBe(true);
    expect(tools.find((t) => t.name === "workspaces_list")?.annotations?.openWorldHint).toBe(false);

    const signalsSendTool = tools.find((t) => t.name === "signals_send");
    expect(signalsSendTool?.description).toContain("asynchronous QA.army Scout investigation");
    expect(signalsSendTool?.description).toContain("Cloud Run quota");
    const signalsSendJson = JSON.stringify(signalsSendTool?.inputSchema);
    expect(signalsSendJson).toContain("Optional saved Project Persona ID");
    expect(signalsSendJson).toContain("Optional signal origin label");

    const projectsCreateTool = tools.find((t) => t.name === "projects_create");
    const projectsCreateJson = JSON.stringify(projectsCreateTool?.inputSchema);
    expect(projectsCreateJson).toContain("Human-readable display name of the mobile app");
    expect(projectsCreateJson).toContain("Stored as descriptive Project metadata");

    for (const viewToolName of ["runs_get", "prs_get", "account_free_tier_status"]) {
      const viewTool = tools.find((t) => t.name === viewToolName);
      expect(viewTool?._meta).toBeDefined();
      expect(viewTool?._meta?.["openai/toolInvocation"]).toEqual({
        invoking: expect.any(String),
        invoked: expect.any(String),
      });
    }

    const freeTierTool = tools.find((t) => t.name === "account_free_tier_status");
    const freeTierJson = JSON.stringify(freeTierTool).toLowerCase();
    expect(freeTierJson).not.toContain("hobby");
    expect(freeTierJson).not.toContain("startup");
    expect(freeTierJson).not.toContain("boost");
    expect(freeTierJson).not.toContain("paid_plans");
    expect(freeTierJson).not.toContain("$39");

    const testsCreateTool = tools.find((t) => t.name === "tests_create");
    const testsCreateJson = JSON.stringify(testsCreateTool?.inputSchema);
    expect(testsCreateJson).toContain("disposable signup/fixture resources");
    expect(testsCreateJson).toContain("geographic runner region override");
    expect(testsCreateJson).toContain("deterministic post-step checks");
    expect(testsCreateJson).toContain("verify_otp");
    expect(testsCreateJson).toContain("verify_link");
    expect(testsCreateJson).toContain("mail_profile");
    expect(testsCreateJson).toContain("midscene");
    expect(testsCreateJson).not.toContain("microphone");

    const testsRunTool = tools.find((t) => t.name === "tests_run");
    expect(testsRunTool?.description).toContain("tests_get");
    expect(testsRunTool?.description).toContain("target environment");
    expect(testsRunTool?.description).toContain("ephemeral_created_resource_cleanup");
    expect(testsRunTool?.description).not.toContain("@qa.army");

    const resourcesRes = await server.fetch(
      mcpRequest({ jsonrpc: "2.0", id: 20, method: "resources/list", params: {} }, token),
    );
    expect(resourcesRes.status).toBe(200);
    const resourcesRpc = await parseMcpResponse(resourcesRes);
    const resourcesList = (resourcesRpc.result as { resources: Array<{ uri: string; description?: string }> }).resources;
    const resourceUris = resourcesList.map((r) => r.uri);
    expect(resourceUris).toEqual(
      expect.arrayContaining([
        expect.stringContaining("free-tier-status"),
        expect.stringContaining("run-verdict"),
        expect.stringContaining("pr-verification"),
      ]),
    );
    expect(JSON.stringify(resourcesList).toLowerCase()).not.toContain("hobby");
    expect(JSON.stringify(resourcesList).toLowerCase()).not.toContain("boost");

    const freeTierCall = await server.fetch(
      mcpRequest(
        {
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: { name: "account_free_tier_status", arguments: { workspace_id: WORKSPACE_ID } },
        },
        token,
      ),
    );
    expect(freeTierCall.status).toBe(200);
    const freeTierRpc = await parseMcpResponse(freeTierCall);
    const freeTierResult = freeTierRpc.result as { isError?: boolean; structuredContent: Record<string, unknown> };
    expect(freeTierResult.isError).not.toBe(true);
    expect(freeTierResult.structuredContent).toMatchObject({
      workspace_id: WORKSPACE_ID,
      saved_tests_limit: 10,
      included_runs_limit: 100,
      runs_remaining: 95,
    });
    expect(JSON.stringify(freeTierResult)).not.toContain(token);
    expect(apiFetch.mock.calls[0]?.[1]?.headers).toMatchObject({ authorization: `Bearer ${token}` });

    const runCall = await server.fetch(
      mcpRequest(
        {
          jsonrpc: "2.0",
          id: 4,
          method: "tools/call",
          params: { name: "tests_run", arguments: { test_id: TEST_ID, request_key: "run-key-0001" } },
        },
        token,
      ),
    );
    expect(runCall.status).toBe(200);
    const runRpc = await parseMcpResponse(runCall);
    expect((runRpc.result as { structuredContent: { status: string } }).structuredContent.status).toBe("QUEUED");
    expect(apiFetch.mock.calls[1]?.[1]?.headers).toMatchObject({ "idempotency-key": "run-key-0001" });
    expect(apiFetch.mock.calls[2]?.[1]?.headers).toMatchObject({ "idempotency-key": "run-key-0001:start" });

    const prForbidden = await server.fetch(
      mcpRequest(
        {
          jsonrpc: "2.0",
          id: 5,
          method: "tools/call",
          params: { name: "prs_get", arguments: { verification_id: PR_VERIFICATION_ID } },
        },
        token,
      ),
    );
    expect(prForbidden.status).toBe(200);
    const prRpc = await parseMcpResponse(prForbidden);
    const prResult = prRpc.result as { isError?: boolean; content: Array<{ text: string }> };
    expect(prResult.isError).toBe(true);
    expect(prResult.content[0]?.text).toContain("Join the Workspace to view PR verifications.");
    expect(prResult.content[0]?.text).not.toContain(token);
  });

  it("validates inputs before calling REST and strips signed URLs from runs_evidence over /mcp", async () => {
    const apiFetch = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.endsWith(`/v1/runs/${RUN_ID}/evidence`)) {
        return new Response(
          JSON.stringify({
            evidence: [
              {
                evidence_id: `evd_${"a".repeat(32)}`,
                run_id: RUN_ID,
                attempt: 1,
                replay_part: null,
                type: "screenshot",
                media_type: "image/png",
                sha256: "c".repeat(64),
                byte_size: 2048,
                captured_at: "2026-12-07T00:00:05.000Z",
                signed_url: "https://bucket.s3.amazonaws.com/shot.png?X-Amz-Signature=topsecret",
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith(`/v1/runs/${RUN_ID}`)) {
        return new Response(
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
              started_at: "2026-12-07T00:00:01.000Z",
              completed_at: "2026-12-07T00:00:06.000Z",
              cancellation_requested_at: null,
              outcome_summary: "Checkout succeeded.",
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith(`/v1/pr-verifications/${PR_VERIFICATION_ID}`)) {
        return new Response(
          JSON.stringify({
            id: PR_VERIFICATION_ID,
            project_id: PROJECT_ID,
            status: "COMPLETED",
            verdict: "PASSED",
            pr_number: 231,
            head_sha: "abc123def456",
            repository: "QA-army/demo",
            regression_status: "PASSED",
            dynamic_status: "PASSED",
            runs: [{ run_id: RUN_ID, test_name: "Open Project Integrations", suite: "dynamic", status: "PASSED" }],
            app_url: `https://app.qa.army/dashboard/acme/projects/${PROJECT_ID}/prs/231`,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith(`/v1/workspaces/${WORKSPACE_ID}/projects`)) {
        return new Response(JSON.stringify({ project: { id: PROJECT_ID } }), {
          status: 201,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("{}", { status: 404 });
    });

    const token = "workos_oauth_bearer_token_xyz";
    const { server } = createQaArmyCloudServer({
      apiBaseUrl: "https://api.qa.army",
      oauth: createMockWorkOSOAuth(token),
      fetch: apiFetch,
    });
    primeTestViews(server);
    servers.push(server);

    const badRun = await server.fetch(
      mcpRequest(
        { jsonrpc: "2.0", id: 10, method: "tools/call", params: { name: "runs_get", arguments: { run_id: "bad_id" } } },
        token,
      ),
    );
    const badRunRpc = await parseMcpResponse(badRun);
    expect((badRunRpc.result as { isError?: boolean } | undefined)?.isError ?? Boolean(badRunRpc.error)).toBe(true);
    expect(apiFetch).not.toHaveBeenCalled();

    const createPrj = await server.fetch(
      mcpRequest(
        {
          jsonrpc: "2.0",
          id: 11,
          method: "tools/call",
          params: {
            name: "projects_create",
            arguments: {
              workspace_id: WORKSPACE_ID,
              name: "Web App",
              type: "web",
              target: { url: "https://example.test" },
              request_key: "prj-create-0001",
            },
          },
        },
        token,
      ),
    );
    expect(createPrj.status).toBe(200);
    expect(apiFetch.mock.calls[0]?.[1]?.headers).toMatchObject({ "idempotency-key": "prj-create-0001" });
    expect(JSON.parse(String(apiFetch.mock.calls[0]?.[1]?.body))).toEqual({
      name: "Web App",
      type: "web",
      target: { url: "https://example.test" },
    });

    const evRes = await server.fetch(
      mcpRequest(
        { jsonrpc: "2.0", id: 12, method: "tools/call", params: { name: "runs_evidence", arguments: { run_id: RUN_ID } } },
        token,
      ),
    );
    const evRpc = await parseMcpResponse(evRes);
    const evText = JSON.stringify(evRpc);
    expect(evText).not.toContain("X-Amz-Signature");
    expect(evText).not.toContain("signed_url");
    expect((evRpc.result as { structuredContent: { evidence: unknown[] } }).structuredContent.evidence).toHaveLength(1);

    const runGetRes = await server.fetch(
      mcpRequest(
        { jsonrpc: "2.0", id: 13, method: "tools/call", params: { name: "runs_get", arguments: { run_id: RUN_ID } } },
        token,
      ),
    );
    const runGetRpc = await parseMcpResponse(runGetRes);
    expect((runGetRpc.result as { structuredContent: Record<string, unknown> }).structuredContent).toMatchObject({
      id: RUN_ID,
      status: "PASSED",
      duration_ms: 5000,
    });

    const prGetRes = await server.fetch(
      mcpRequest(
        {
          jsonrpc: "2.0",
          id: 14,
          method: "tools/call",
          params: { name: "prs_get", arguments: { verification_id: PR_VERIFICATION_ID } },
        },
        token,
      ),
    );
    const prGetRpc = await parseMcpResponse(prGetRes);
    const prStructured = (prGetRpc.result as { structuredContent: Record<string, unknown> }).structuredContent;
    expect(prStructured).toMatchObject({
      id: PR_VERIFICATION_ID,
      verdict: "PASSED",
      regression_status: "PASSED",
      dynamic_status: "PASSED",
    });
    expect(String(prStructured.human_review_note)).toContain("human reviewers approve and merge");
  });

  it("does not re-start a Run that is no longer READY and derives deterministic start idempotency keys", async () => {
    let createMode: "QUEUED" | "READY" = "QUEUED";
    const apiFetch = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/v1/runs") && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            run: {
              id: RUN_ID,
              status: createMode,
              workspace_id: WORKSPACE_ID,
              project_id: PROJECT_ID,
              test_group_id: null,
              test_id: TEST_ID,
              run_url: `https://app.qa.army/dashboard/acme/projects/${PROJECT_ID}/tests/${TEST_ID}/runs/${RUN_ID}`,
              context_schema_version: 5,
              context_hash: `sha256:${"a".repeat(64)}`,
              resolved_at: "2026-12-07T00:00:00.000Z",
              completed_at: null,
              cancellation_requested_at: null,
              outcome_summary: null,
            },
          }),
          { status: 201, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith(`/v1/runs/${RUN_ID}/start`) && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            run: {
              id: RUN_ID,
              status: "QUEUED",
              workspace_id: WORKSPACE_ID,
              project_id: PROJECT_ID,
              test_group_id: null,
              test_id: TEST_ID,
              run_url: `https://app.qa.army/dashboard/acme/projects/${PROJECT_ID}/tests/${TEST_ID}/runs/${RUN_ID}`,
              context_schema_version: 5,
              context_hash: `sha256:${"a".repeat(64)}`,
              resolved_at: "2026-12-07T00:00:00.000Z",
              completed_at: null,
              cancellation_requested_at: null,
              outcome_summary: null,
            },
          }),
          { status: 202, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("{}", { status: 404 });
    });

    const token = "workos_oauth_bearer_token_retry";
    const { server } = createQaArmyCloudServer({
      apiBaseUrl: "https://api.qa.army",
      oauth: createMockWorkOSOAuth(token),
      fetch: apiFetch,
    });
    primeTestViews(server);
    servers.push(server);

    const alreadyQueued = await server.fetch(
      mcpRequest(
        {
          jsonrpc: "2.0",
          id: 30,
          method: "tools/call",
          params: { name: "tests_run", arguments: { test_id: TEST_ID, request_key: "retry-key-0001" } },
        },
        token,
      ),
    );
    const alreadyQueuedRpc = await parseMcpResponse(alreadyQueued);
    expect((alreadyQueuedRpc.result as { structuredContent: { status: string } }).structuredContent.status).toBe("QUEUED");
    expect(apiFetch).toHaveBeenCalledTimes(1);

    createMode = "READY";
    const maxLenKey = "k".repeat(128);
    await server.fetch(
      mcpRequest(
        {
          jsonrpc: "2.0",
          id: 31,
          method: "tools/call",
          params: { name: "tests_run", arguments: { test_id: TEST_ID, request_key: maxLenKey } },
        },
        token,
      ),
    );
    const startHeadersLong = apiFetch.mock.calls[2]?.[1]?.headers as Record<string, string>;
    expect(startHeadersLong["idempotency-key"]).toMatch(/^start:[a-f0-9]{64}$/);

    await server.fetch(
      mcpRequest(
        {
          jsonrpc: "2.0",
          id: 32,
          method: "tools/call",
          params: { name: "tests_run", arguments: { test_id: TEST_ID } },
        },
        token,
      ),
    );
    const startHeadersNoKey = apiFetch.mock.calls[4]?.[1]?.headers as Record<string, string>;
    expect(startHeadersNoKey["idempotency-key"]).toBe(`start:${RUN_ID}`);
  });

  it("crawls a screen graph, lists journeys, and passes a platform runner error through", async () => {
    const graphId = `sgr_${"a".repeat(32)}`;
    const screenId = `scr_${"b".repeat(32)}`;
    const edgeId = `edg_${"c".repeat(32)}`;
    const journeyId = `jny_${"d".repeat(32)}`;
    const journey = { id: journeyId, name: "Open pricing", edge_ids: [edgeId], to_screen_id: screenId };
    const apiFetch = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/v1/screen-graphs") && init?.method === "POST") {
        return new Response(JSON.stringify({ screen_graph: { id: graphId, journeys: [journey] } }), { status: 201 });
      }
      if (url.endsWith(`/v1/screen-graphs/${graphId}`)) {
        return new Response(JSON.stringify({ screen_graph: { id: graphId, journeys: [journey] } }), { status: 200 });
      }
      if (url.endsWith("/v1/runs") && init?.method === "POST") {
        return new Response(
          JSON.stringify({ code: "dependency_unavailable", message: "platform runner not yet available" }),
          { status: 503, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("{}", { status: 404 });
    });
    const token = "workos_oauth_bearer_token_graph";
    const { server } = createQaArmyCloudServer({
      apiBaseUrl: "https://api.qa.army",
      oauth: createMockWorkOSOAuth(token),
      fetch: apiFetch,
    });
    primeTestViews(server);
    servers.push(server);

    const crawled = await server.fetch(mcpRequest({
      jsonrpc: "2.0",
      id: 40,
      method: "tools/call",
      params: {
        name: "screen_graph_crawl",
        arguments: { app_id: PROJECT_ID, idempotency_key: "crawl-key-1", max_depth: 2, page_budget: 6 },
      },
    }, token));
    const crawledRpc = await parseMcpResponse(crawled);
    expect((crawledRpc.result as { isError?: boolean }).isError).not.toBe(true);
    expect(apiFetch.mock.calls[0]?.[1]?.headers).toMatchObject({ "idempotency-key": "crawl-key-1" });

    const journeys = await server.fetch(mcpRequest({
      jsonrpc: "2.0",
      id: 41,
      method: "tools/call",
      params: { name: "screen_graph_journeys", arguments: { graph_id: graphId } },
    }, token));
    const journeysRpc = await parseMcpResponse(journeys);
    expect((journeysRpc.result as { structuredContent: { journeys: unknown[] } }).structuredContent.journeys).toEqual([journey]);

    const blocked = await server.fetch(mcpRequest({
      jsonrpc: "2.0",
      id: 42,
      method: "tools/call",
      params: { name: "tests_run", arguments: { test_id: TEST_ID, platform: "desktop" } },
    }, token));
    const blockedRpc = await parseMcpResponse(blocked);
    const blockedResult = blockedRpc.result as { isError?: boolean; content: Array<{ text: string }> };
    expect(blockedResult.isError).toBe(true);
    expect(blockedResult.content[0]?.text).toContain("platform runner not yet available");
    expect(blockedResult.content[0]?.text).toContain("dependency_unavailable");
    expect(apiFetch).toHaveBeenCalledTimes(3);
  });

  it("exposes onboarding instructions and workspaces_create with validation and Idempotency-Key forwarding", async () => {
    const apiFetch = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/v1/workspaces") && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            workspace: { id: WORKSPACE_ID, slug: "acme-qa", name: "Acme QA", role: "owner" },
            current_user: { id: `usr_${"9".repeat(32)}`, display_name: "Diego" },
          }),
          { status: 201, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("{}", { status: 404 });
    });

    const token = "workos_oauth_bearer_token_ws_create";
    const { server } = createQaArmyCloudServer({
      apiBaseUrl: "https://api.qa.army",
      oauth: createMockWorkOSOAuth(token),
      fetch: apiFetch,
    });
    primeTestViews(server);
    servers.push(server);

    const initRes = await server.fetch(
      mcpRequest(
        {
          jsonrpc: "2.0",
          id: 50,
          method: "initialize",
          params: {
            protocolVersion: "2025-11-25",
            capabilities: {},
            clientInfo: { name: "test", version: "1.0.0" },
          },
        },
        token,
      ),
    );
    const initRpc = await parseMcpResponse(initRes);
    const instructions = (initRpc.result as { instructions?: string }).instructions ?? "";
    expect(instructions).toContain("workspaces_list");
    expect(instructions).toContain("workspaces_create");

    const listRes = await server.fetch(
      mcpRequest({ jsonrpc: "2.0", id: 51, method: "tools/list", params: {} }, token),
    );
    const listRpc = await parseMcpResponse(listRes);
    const tools = (listRpc.result as { tools: Array<{ name: string; annotations?: Record<string, unknown> }> }).tools;
    const createTool = tools.find((t) => t.name === "workspaces_create");
    expect(createTool?.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false,
      openWorldHint: false,
    });

    const badSlugRes = await server.fetch(
      mcpRequest(
        {
          jsonrpc: "2.0",
          id: 52,
          method: "tools/call",
          params: {
            name: "workspaces_create",
            arguments: { display_name: "Diego", name: "Acme QA", slug: "AB" },
          },
        },
        token,
      ),
    );
    const badSlugRpc = await parseMcpResponse(badSlugRes);
    expect((badSlugRpc.result as { isError?: boolean }).isError).toBe(true);
    expect(apiFetch).toHaveBeenCalledTimes(0);

    const badSlugCharsRes = await server.fetch(
      mcpRequest(
        {
          jsonrpc: "2.0",
          id: 53,
          method: "tools/call",
          params: {
            name: "workspaces_create",
            arguments: { display_name: "Diego", name: "Acme QA", slug: "bad_slug" },
          },
        },
        token,
      ),
    );
    const badSlugCharsRpc = await parseMcpResponse(badSlugCharsRes);
    expect((badSlugCharsRpc.result as { isError?: boolean }).isError).toBe(true);
    expect(apiFetch).toHaveBeenCalledTimes(0);

    const createRes = await server.fetch(
      mcpRequest(
        {
          jsonrpc: "2.0",
          id: 54,
          method: "tools/call",
          params: {
            name: "workspaces_create",
            arguments: {
              display_name: "Diego",
              name: "Acme QA",
              slug: "acme-qa",
              request_key: "create-ws-key-01",
            },
          },
        },
        token,
      ),
    );
    const createRpc = await parseMcpResponse(createRes);
    expect((createRpc.result as { isError?: boolean }).isError).not.toBe(true);
    expect(apiFetch).toHaveBeenCalledTimes(1);
    const [reqUrl, reqInit] = apiFetch.mock.calls[0]!;
    expect(String(reqUrl)).toBe("https://api.qa.army/v1/workspaces");
    expect(reqInit?.method).toBe("POST");
    expect(reqInit?.headers).toMatchObject({
      authorization: `Bearer ${token}`,
      "idempotency-key": "create-ws-key-01",
    });
    expect(JSON.parse(String(reqInit?.body))).toEqual({
      display_name: "Diego",
      name: "Acme QA",
      slug: "acme-qa",
    });
  });

  it("guides agents to call workspaces_create when workspaces_list returns an empty list", async () => {
    let returnEmpty = true;
    const apiFetch = vi.fn<typeof fetch>(async (input) => {
      if (String(input).endsWith("/v1/workspaces")) {
        return new Response(
          JSON.stringify({ workspaces: returnEmpty ? [] : [{ id: WORKSPACE_ID, slug: "acme", name: "Acme" }] }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("{}", { status: 404 });
    });

    const token = "workos_oauth_bearer_token_ws_empty";
    const { server } = createQaArmyCloudServer({
      apiBaseUrl: "https://api.qa.army",
      oauth: createMockWorkOSOAuth(token),
      fetch: apiFetch,
    });
    primeTestViews(server);
    servers.push(server);

    const listRes = await server.fetch(
      mcpRequest({ jsonrpc: "2.0", id: 60, method: "tools/list", params: {} }, token),
    );
    const listRpc = await parseMcpResponse(listRes);
    const tools = (listRpc.result as { tools: Array<{ name: string; description?: string }> }).tools;
    expect(tools.find((t) => t.name === "workspaces_list")?.description).toContain("workspaces_create");

    const emptyRes = await server.fetch(
      mcpRequest({ jsonrpc: "2.0", id: 61, method: "tools/call", params: { name: "workspaces_list", arguments: {} } }, token),
    );
    const emptyRpc = await parseMcpResponse(emptyRes);
    const emptyResult = emptyRpc.result as { content: Array<{ text: string }>; structuredContent: Record<string, unknown> };
    expect(JSON.parse(emptyResult.content[0]!.text)).toMatchObject({
      workspaces: [],
      next_action: expect.stringContaining("workspaces_create"),
    });
    expect(emptyResult.structuredContent.next_action).toEqual(expect.stringContaining("workspaces_create"));

    returnEmpty = false;
    const filledRes = await server.fetch(
      mcpRequest({ jsonrpc: "2.0", id: 62, method: "tools/call", params: { name: "workspaces_list", arguments: {} } }, token),
    );
    const filledRpc = await parseMcpResponse(filledRes);
    const filledResult = filledRpc.result as { content: Array<{ text: string }>; structuredContent: Record<string, unknown> };
    expect(JSON.parse(filledResult.content[0]!.text)).not.toHaveProperty("next_action");
    expect(filledResult.structuredContent).not.toHaveProperty("next_action");
  });

  it("handles Startup Workspace usage, UNAVAILABLE usage, and platform PRVerification payloads with run_id: null over /mcp", async () => {
    let usageMode: "startup" | "unavailable" = "startup";
    const apiFetch = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.endsWith(`/v1/workspaces/${WORKSPACE_ID}`)) {
        if (usageMode === "startup") {
          return new Response(
            JSON.stringify({
              workspace: { id: WORKSPACE_ID, slug: "acme", name: "Acme" },
              usage: { usage_status: "AUTHORITATIVE", plan_name: "Startup", included_runs: 750, runs_consumed: 25, runs_reserved: 0, runs_remaining: 725 },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            workspace: { id: WORKSPACE_ID, slug: "acme", name: "Acme" },
            usage: { usage_status: "UNAVAILABLE", plan_name: null, runs_consumed: null, runs_reserved: null, runs_remaining: null, resets_at: null },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith(`/v1/pr-verifications/${PR_VERIFICATION_ID}`)) {
        return new Response(
          JSON.stringify({
            verification: {
              id: PR_VERIFICATION_ID,
              project_id: PROJECT_ID,
              repository_full_name: "QA-army/demo",
              pr_number: 231,
              head_sha: "abc123def456",
              status: "RUNNING",
              runs: [{ test_id: TEST_ID, name: "Dynamic checkout", run_id: null, status: null }],
              regression_runs: [{ test_id: `tst_${"8".repeat(32)}`, name: "Login", run_id: RUN_ID, status: "PASSED" }],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("{}", { status: 404 });
    });

    const token = "workos_oauth_bearer_token_wave0";
    const { server } = createQaArmyCloudServer({
      apiBaseUrl: "https://api.qa.army",
      oauth: createMockWorkOSOAuth(token),
      fetch: apiFetch,
    });
    primeTestViews(server);
    servers.push(server);

    const startupRes = await server.fetch(
      mcpRequest({ jsonrpc: "2.0", id: 70, method: "tools/call", params: { name: "account_free_tier_status", arguments: { workspace_id: WORKSPACE_ID } } }, token),
    );
    const startupRpc = await parseMcpResponse(startupRes);
    expect((startupRpc.result as { structuredContent: Record<string, unknown> }).structuredContent).toMatchObject({
      plan_name: "Startup",
      usage_status: "AUTHORITATIVE",
      saved_tests_limit: null,
      included_runs_limit: 750,
      runs_remaining: 725,
      max_concurrent_runs: 5,
      max_fix_draft_prs: null,
    });

    usageMode = "unavailable";
    const unavailRes = await server.fetch(
      mcpRequest({ jsonrpc: "2.0", id: 71, method: "tools/call", params: { name: "account_free_tier_status", arguments: { workspace_id: WORKSPACE_ID } } }, token),
    );
    const unavailRpc = await parseMcpResponse(unavailRes);
    expect((unavailRpc.result as { structuredContent: Record<string, unknown> }).structuredContent).toMatchObject({
      plan_name: null,
      usage_status: "UNAVAILABLE",
      saved_tests_limit: null,
      included_runs_limit: null,
      runs_remaining: null,
      max_concurrent_runs: null,
      max_fix_draft_prs: null,
    });

    const prRes = await server.fetch(
      mcpRequest({ jsonrpc: "2.0", id: 72, method: "tools/call", params: { name: "prs_get", arguments: { verification_id: PR_VERIFICATION_ID } } }, token),
    );
    const prRpc = await parseMcpResponse(prRes);
    expect((prRpc.result as { isError?: boolean; structuredContent: Record<string, unknown> }).isError).not.toBe(true);
    expect((prRpc.result as { structuredContent: Record<string, unknown> }).structuredContent).toMatchObject({
      repository: "QA-army/demo",
      regression_status: "PASSED",
      dynamic_status: "RUNNING",
      verdict: "RUNNING",
      total_runs: 2,
    });
  });

  it("supports tests_delete with If-Match and surfaces remediation on tests_create 409 plan_upgrade_required", async () => {
    const apiFetch = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.endsWith(`/v1/tests/${TEST_ID}`) && (!init?.method || init.method === "GET")) {
        return new Response(JSON.stringify({ test: { id: TEST_ID, version: 4 } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.endsWith(`/v1/tests/${TEST_ID}`) && init?.method === "DELETE") {
        return new Response(null, { status: 204 });
      }
      if (url.endsWith(`/v1/projects/${PROJECT_ID}/tests`) && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            code: "plan_upgrade_required",
            message: "The Free plan allows 10 saved Tests in total.",
          }),
          { status: 409, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("{}", { status: 404 });
    });

    const token = "workos_oauth_bearer_token_delete";
    const { server } = createQaArmyCloudServer({
      apiBaseUrl: "https://api.qa.army",
      oauth: createMockWorkOSOAuth(token),
      fetch: apiFetch,
    });
    primeTestViews(server);
    servers.push(server);

    const createLimitRes = await server.fetch(
      mcpRequest(
        {
          jsonrpc: "2.0",
          id: 80,
          method: "tools/call",
          params: {
            name: "tests_create",
            arguments: {
              project_id: PROJECT_ID,
              name: "Test 11",
              enabled: true,
              steps: [{ type: "act", instruction: "Open /", enabled: true }],
            },
          },
        },
        token,
      ),
    );
    const createLimitRpc = await parseMcpResponse(createLimitRes);
    const createLimitResult = createLimitRpc.result as { isError?: boolean; content: Array<{ text: string }> };
    expect(createLimitResult.isError).toBe(true);
    expect(createLimitResult.content[0]?.text).toContain("plan_upgrade_required");
    expect(createLimitResult.content[0]?.text).toContain("tests_delete");

    const delRes = await server.fetch(
      mcpRequest(
        {
          jsonrpc: "2.0",
          id: 81,
          method: "tools/call",
          params: { name: "tests_delete", arguments: { test_id: TEST_ID } },
        },
        token,
      ),
    );
    const delRpc = await parseMcpResponse(delRes);
    const delResult = delRpc.result as { isError?: boolean; structuredContent: Record<string, unknown> };
    expect(delResult.isError).not.toBe(true);
    expect(delResult.structuredContent).toEqual({
      deleted: true,
      test_id: TEST_ID,
      version: 4,
    });
    expect(apiFetch.mock.calls[2]?.[1]?.method).toBe("DELETE");
    expect(apiFetch.mock.calls[2]?.[1]?.headers).toMatchObject({ "if-match": "4" });
  });

  it("test_url auto-creates Workspace & Project, polls onboarding generation cleanly without timeout or exp_* receipt errors, and runs READY or existing Tests", async () => {
    const generationId = `tgn_${"7".repeat(32)}`;
    const exploreRunId = `exp_${"8".repeat(32)}`;
    let scenario: "in_progress_gen" | "ready_gen" | "existing_test" | "internal_403_fallback" = "in_progress_gen";
    let genPolls = 0;

    const apiFetch = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/v1/workspaces") && (!init?.method || init.method === "GET")) {
        return new Response(
          JSON.stringify({
            workspaces: scenario === "in_progress_gen" ? [] : [{ id: WORKSPACE_ID, slug: "acme", name: "Acme" }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith("/v1/workspaces") && init?.method === "POST") {
        return new Response(
          JSON.stringify({ workspace: { id: WORKSPACE_ID, slug: "acme-123456", name: "Acme QA" } }),
          { status: 201, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith(`/v1/workspaces/${WORKSPACE_ID}/projects`) && (!init?.method || init.method === "GET")) {
        return new Response(
          JSON.stringify({
            projects:
              scenario === "in_progress_gen"
                ? []
                : [{ id: PROJECT_ID, workspace_id: WORKSPACE_ID, type: "web", target_label: "https://example.test", archived_at: null }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith(`/v1/workspaces/${WORKSPACE_ID}/projects`) && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            project: {
              id: PROJECT_ID,
              workspace_id: WORKSPACE_ID,
              type: "web",
              target_label: "https://example.test/",
              project_dashboard_url: `https://app.qa.army/dashboard/acme-123456/projects/${PROJECT_ID}/tests`,
            },
          }),
          { status: 201, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith(`/v1/projects/${PROJECT_ID}/tests`) && (!init?.method || init.method === "GET")) {
        return new Response(
          JSON.stringify({
            tests: scenario === "existing_test" ? [{ id: TEST_ID, enabled: true, platform: "web" }] : [],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith(`/v1/projects/${PROJECT_ID}/tests`) && init?.method === "POST") {
        return new Response(JSON.stringify({ test: { id: TEST_ID, version: 1 } }), {
          status: 201,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.endsWith(`/v1/projects/${PROJECT_ID}/test-generations`) && init?.method === "POST") {
        if (scenario === "internal_403_fallback") {
          return new Response(
            JSON.stringify({ code: "internal_operation", title: "AI Test generation is internal to the QA.army UI." }),
            { status: 403, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            test_generation: {
              id: generationId,
              project_id: PROJECT_ID,
              status: "DISCOVERING",
              explore_run_id: exploreRunId,
              recon_summary: { route_count: 4, host: "example.test" },
            },
          }),
          { status: 202, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith(`/v1/test-generations/${generationId}`)) {
        genPolls += 1;
        return new Response(
          JSON.stringify({
            test_generation:
              scenario === "ready_gen"
                ? {
                    id: generationId,
                    project_id: PROJECT_ID,
                    status: "READY",
                    test_id: TEST_ID,
                    explore_run_id: exploreRunId,
                    recon_summary: { route_count: 4, host: "example.test" },
                  }
                : {
                    id: generationId,
                    project_id: PROJECT_ID,
                    status: "DISCOVERING",
                    explore_run_id: exploreRunId,
                    recon_summary: { route_count: 4, host: "example.test" },
                  },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith("/v1/runs") && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            run: {
              id: RUN_ID,
              status: "READY",
              workspace_id: WORKSPACE_ID,
              project_id: PROJECT_ID,
              test_group_id: null,
              test_id: TEST_ID,
              run_url: `https://app.qa.army/dashboard/acme/projects/${PROJECT_ID}/tests/${TEST_ID}/runs/${RUN_ID}`,
              context_schema_version: 5,
              context_hash: `sha256:${"a".repeat(64)}`,
              resolved_at: "2026-12-07T00:00:00.000Z",
              completed_at: null,
              cancellation_requested_at: null,
              outcome_summary: null,
            },
          }),
          { status: 201, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith(`/v1/runs/${RUN_ID}/start`) && init?.method === "POST") {
        return new Response(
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
              completed_at: "2026-12-07T00:00:04.000Z",
              cancellation_requested_at: null,
              outcome_summary: "Passed.",
            },
          }),
          { status: 202, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("{}", { status: 404 });
    });

    const token = "workos_oauth_bearer_token_test_url";
    const { server } = createQaArmyCloudServer({
      apiBaseUrl: "https://api.qa.army",
      oauth: createMockWorkOSOAuth(token),
      fetch: apiFetch,
      pollIntervalMs: 1,
    });
    primeTestViews(server);
    servers.push(server);

    const initRes = await server.fetch(
      mcpRequest(
        {
          jsonrpc: "2.0",
          id: 90,
          method: "initialize",
          params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1.0.0" } },
        },
        token,
      ),
    );
    const initRpc = await parseMcpResponse(initRes);
    expect((initRpc.result as { instructions?: string }).instructions).toContain("test_url");

    // 1) Brand-new user & URL: auto-creates Workspace + Project, returns non-error progress JSON for exp_* generation
    const progressRes = await server.fetch(
      mcpRequest(
        {
          jsonrpc: "2.0",
          id: 91,
          method: "tools/call",
          params: { name: "test_url", arguments: { url: "https://example.test", wait_ms: 60, request_key: "url-key-0001" } },
        },
        token,
      ),
    );
    const progressRpc = await parseMcpResponse(progressRes);
    const progressResult = progressRpc.result as { isError?: boolean; structuredContent: Record<string, unknown> };
    expect(progressResult.isError).not.toBe(true);
    expect(progressResult.structuredContent).toMatchObject({
      mode: "onboarding_generation",
      status: "DISCOVERING",
      workspace_id: WORKSPACE_ID,
      project_id: PROJECT_ID,
      generation_id: generationId,
      explore_run_id: exploreRunId,
      recon_summary: { route_count: 4, host: "example.test" },
      live_watch_url: `https://app.qa.army/dashboard/acme-123456/projects/${PROJECT_ID}/preparations/${generationId}`,
      next_step: expect.stringContaining("live_watch_url"),
    });
    expect(genPolls).toBeGreaterThan(0);

    // 2) Generation reaches READY within wait_ms: starts generated Test and returns Run receipt
    scenario = "ready_gen";
    const readyRes = await server.fetch(
      mcpRequest(
        {
          jsonrpc: "2.0",
          id: 92,
          method: "tools/call",
          params: { name: "test_url", arguments: { url: "https://example.test", prompt: "Verify checkout", wait_ms: 100 } },
        },
        token,
      ),
    );
    const readyRpc = await parseMcpResponse(readyRes);
    const readyResult = readyRpc.result as { isError?: boolean; structuredContent: Record<string, unknown> };
    expect(readyResult.isError).not.toBe(true);
    expect(readyResult.structuredContent).toMatchObject({
      mode: "generated_test_run",
      status: "PASSED",
      test_id: TEST_ID,
      run_id: RUN_ID,
      generation_id: generationId,
    });

    // 3) Existing runnable Test & no custom prompt: runs directly
    scenario = "existing_test";
    const existingRes = await server.fetch(
      mcpRequest(
        {
          jsonrpc: "2.0",
          id: 93,
          method: "tools/call",
          params: { name: "test_url", arguments: { url: "https://example.test", wait_ms: 20 } },
        },
        token,
      ),
    );
    const existingRpc = await parseMcpResponse(existingRes);
    expect((existingRpc.result as { structuredContent: Record<string, unknown> }).structuredContent).toMatchObject({
      mode: "existing_test_run",
      status: "PASSED",
      test_id: TEST_ID,
      run_id: RUN_ID,
    });

    // 4) Backend 403 internal_operation fallback: creates starter Test + runs it cleanly
    scenario = "internal_403_fallback";
    const fallbackRes = await server.fetch(
      mcpRequest(
        {
          jsonrpc: "2.0",
          id: 94,
          method: "tools/call",
          params: { name: "test_url", arguments: { url: "https://example.test", prompt: "Verify hero", wait_ms: 20 } },
        },
        token,
      ),
    );
    const fallbackRpc = await parseMcpResponse(fallbackRes);
    const fallbackResult = fallbackRpc.result as { isError?: boolean; structuredContent: Record<string, unknown> };
    expect(fallbackResult.isError).not.toBe(true);
    expect(fallbackResult.structuredContent).toMatchObject({
      mode: "starter_test_run",
      status: "PASSED",
      test_id: TEST_ID,
      run_id: RUN_ID,
    });
  });

  it("serves public GET /setup-prompt, MCP setup_qa_army prompt, typed actions, quarantine, and confirmed_bug over /mcp", async () => {
    const confirmedBug = {
      bug_id: `bug_${"8".repeat(32)}`,
      project_key: "QAW-9",
      title: "Cart checkout CTA returns HTTP 500",
      severity: "P0" as const,
      state_group: "TRIAGE",
      step_sequence: 2,
      priority_score: 96,
      reassigned_from: "P1" as const,
      rationale: "Confirmed checkout failure on primary user journey.",
      run_review_url: `https://app.qa.army/dashboard/acme/projects/${PROJECT_ID}/tests/${TEST_ID}/runs/${RUN_ID}?bug=QAW-9#step-2`,
    };
    const apiFetch = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.endsWith(`/v1/runs/${RUN_ID}`) && (!init?.method || init.method === "GET")) {
        return new Response(
          JSON.stringify({
            run: {
              id: RUN_ID,
              status: "FAILED",
              workspace_id: WORKSPACE_ID,
              project_id: PROJECT_ID,
              test_group_id: null,
              test_id: TEST_ID,
              run_url: `https://app.qa.army/dashboard/acme/projects/${PROJECT_ID}/tests/${TEST_ID}/runs/${RUN_ID}`,
              context_schema_version: 5,
              context_hash: `sha256:${"a".repeat(64)}`,
              resolved_at: "2026-12-07T00:00:00.000Z",
              completed_at: "2026-12-07T00:01:00.000Z",
              cancellation_requested_at: null,
              outcome_summary: "Checkout failed with HTTP 500.",
              confirmed_bug: confirmedBug,
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith(`/v1/projects/${PROJECT_ID}/action-catalog`)) {
        return new Response(
          JSON.stringify({ project_id: PROJECT_ID, summary: { total: 84, run_unblockers: 24, todos: 60 }, actions: [] }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes(`/v1/projects/${PROJECT_ID}/next-actions`)) {
        return new Response(
          JSON.stringify({
            project_id: PROJECT_ID,
            next_action: { id: "bug:QAW-9", primitive: "todo", action_type_id: "todo.bug.review_confirmed_run_failure" },
            items: [],
            run_unblockers: [],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith(`/v1/tests/${TEST_ID}/quarantine`) && init?.method === "POST") {
        return new Response(
          JSON.stringify({ test: { id: TEST_ID, quarantined: true, quarantine_reason: "Flaky modal" } }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith(`/v1/projects/${PROJECT_ID}/bugs/QAW-9/reprioritize`) && init?.method === "POST") {
        return new Response(
          JSON.stringify({ bug: { ...confirmedBug, severity: "P0" } }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("{}", { status: 404 });
    });

    const token = "workos_oauth_bearer_token_setup";
    const { server } = createQaArmyCloudServer({
      apiBaseUrl: "https://api.qa.army",
      oauth: createMockWorkOSOAuth(token),
      fetch: apiFetch,
    });
    primeTestViews(server);
    servers.push(server);

    const mdRes = await server.fetch(new Request("https://mcp.qa.army/setup-prompt?app_url=https%3A%2F%2Fvaritea.example.com"));
    expect(mdRes.status).toBe(200);
    expect(mdRes.headers.get("content-type")).toContain("text/markdown");
    const mdText = await mdRes.text();
    expect(mdText).toContain("Set up QA.army (https://qa.army), a QA agent that runs plain-language tests against web apps, for this project. Do everything yourself; I only approve one link.");
    expect(mdText).toContain("https://qa.army/auth.md");
    expect(mdText).toContain("https://api.qa.army/v1/openapi.json");
    expect(mdText).toContain("https://qa.army/skill.md");
    expect(mdText).toContain("Discovered application URL: https://varitea.example.com");

    const jsonRes = await server.fetch(
      new Request("https://mcp.qa.army/setup-prompt", { headers: { accept: "application/json" } }),
    );
    expect(jsonRes.status).toBe(200);
    const jsonBody = (await jsonRes.json()) as { name: string; mcp_endpoint: string; auth_guide: string };
    expect(jsonBody).toMatchObject({
      name: "setup_qa_army",
      mcp_endpoint: "https://mcp.qa.army/mcp",
      auth_guide: "https://qa.army/auth.md",
    });

    const promptsListRes = await server.fetch(
      mcpRequest({ jsonrpc: "2.0", id: 201, method: "prompts/list", params: {} }, token),
    );
    expect(promptsListRes.status).toBe(200);
    const promptsListRpc = await parseMcpResponse(promptsListRes);
    const promptNames = ((promptsListRpc.result as { prompts: Array<{ name: string }> }).prompts ?? []).map((p) => p.name);
    expect(promptNames).toContain("setup_qa_army");

    const promptGetRes = await server.fetch(
      mcpRequest(
        {
          jsonrpc: "2.0",
          id: 202,
          method: "prompts/get",
          params: { name: "setup_qa_army", arguments: { app_url: "https://varitea.example.com" } },
        },
        token,
      ),
    );
    expect(promptGetRes.status).toBe(200);
    const promptGetRpc = await parseMcpResponse(promptGetRes);
    expect(JSON.stringify(promptGetRpc.result)).toContain("I only approve one link.");

    const runRes = await server.fetch(
      mcpRequest(
        { jsonrpc: "2.0", id: 203, method: "tools/call", params: { name: "runs_get", arguments: { run_id: RUN_ID } } },
        token,
      ),
    );
    const runRpc = await parseMcpResponse(runRes);
    expect((runRpc.result as { structuredContent: Record<string, unknown> }).structuredContent).toMatchObject({
      status: "FAILED",
      confirmed_bug: confirmedBug,
    });

    const catalogRes = await server.fetch(
      mcpRequest(
        { jsonrpc: "2.0", id: 204, method: "tools/call", params: { name: "action_catalog_get", arguments: { project_id: PROJECT_ID } } },
        token,
      ),
    );
    const catalogRpc = await parseMcpResponse(catalogRes);
    expect((catalogRpc.result as { structuredContent: Record<string, unknown> }).structuredContent).toMatchObject({
      summary: { total: 84, run_unblockers: 24, todos: 60 },
    });

    const quarantineRes = await server.fetch(
      mcpRequest(
        {
          jsonrpc: "2.0",
          id: 205,
          method: "tools/call",
          params: { name: "tests_quarantine", arguments: { test_id: TEST_ID, quarantine: true, reason: "Flaky modal" } },
        },
        token,
      ),
    );
    expect(((await parseMcpResponse(quarantineRes)).result as { isError?: boolean }).isError).not.toBe(true);

    const reprioRes = await server.fetch(
      mcpRequest(
        {
          jsonrpc: "2.0",
          id: 206,
          method: "tools/call",
          params: { name: "bugs_reprioritize", arguments: { project_id: PROJECT_ID, bug_id: "QAW-9", severity: "P0", confirmed: true } },
        },
        token,
      ),
    );
    expect(((await parseMcpResponse(reprioRes)).result as { isError?: boolean }).isError).not.toBe(true);
  });
});
