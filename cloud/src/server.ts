import { MCPServer } from "mcp-use";
import type { OAuthProvider } from "mcp-use/oauth";
import { oauthWorkOSProvider, type WorkOSOAuthUser } from "mcp-use/oauth/workos";
import * as z from "zod";
import { QaArmyApiClient } from "./api.js";
import { CANONICAL_SETUP_QA_ARMY_PROMPT, renderSetupQaArmyPrompt } from "./setup-prompt.js";
import { registerQaArmyCloudTools } from "./tools.js";

export const DEFAULT_WORKOS_SUBDOMAIN = "heavenly-experience-04.authkit.app";

export interface QaArmyCloudServerOptions {
  readonly apiBaseUrl?: string;
  readonly workosSubdomain?: string;
  readonly oauthResource?: URL | string;
  readonly oauth?: OAuthProvider<WorkOSOAuthUser>;
  readonly fetch?: typeof fetch;
  readonly pollIntervalMs?: number;
}

export function createWorkOSOAuthConfig(options: {
  readonly workosSubdomain?: string;
  readonly oauthResource?: URL | string;
} = {}): OAuthProvider<WorkOSOAuthUser> {
  const subdomain =
    options.workosSubdomain ??
    process.env.MCP_USE_OAUTH_WORKOS_SUBDOMAIN ??
    DEFAULT_WORKOS_SUBDOMAIN;

  return oauthWorkOSProvider({
    subdomain,
    ...(options.oauthResource !== undefined ? { resource: options.oauthResource } : {}),
    resourceName: "QA.army MCP Server",
    serviceDocumentationUrl: new URL("https://docs.qa.army"),
  });
}

export function createQaArmyCloudServer(options: QaArmyCloudServerOptions = {}) {
  const api = new QaArmyApiClient(options.apiBaseUrl, options.fetch);
  const oauth = options.oauth ?? createWorkOSOAuthConfig({
    ...(options.workosSubdomain !== undefined ? { workosSubdomain: options.workosSubdomain } : {}),
    ...(options.oauthResource !== undefined ? { oauthResource: options.oauthResource } : {}),
  });

  const server = new MCPServer<WorkOSOAuthUser>({
    name: "qa-army",
    version: "0.1.0",
    title: "QA.army",
    description: "The agentic AI QA platform and verification cloud for small software teams and cloud agents — plain-language E2E tests, Cloud Runs, and GitHub PR verification.",
    websiteUrl: "https://www.qa.army",
    instructions:
      "Use QA.army tools to inspect Workspaces, Projects, Tests, Runs, Next Actions, Run unblockers, Memory, Project Bugs, PR verifications, and production QA signals. For one-link repository onboarding, invoke the setup_qa_army prompt or call test_url with their web app URL (and optional prompt) to auto-select or create a Workspace and Web Project, run an existing Test or start onboarding Test generation, and inspect the result. When a Run finishes FAILED, always share run_url and confirmed_bug (with priority and run_review_url) so the user reviews the confirmed bug on the Run page. Or manage resources step by step with workspaces_list, workspaces_create, projects_create, tests_create, tests_delete, tests_quarantine, and tests_run. Never infer Workspace authority or treat missing, error, or historical Runs as merge readiness.",
    basePath: "/mcp",
    publicLandingPage: true,
    oauth,
  });

  server.get("/health", (c) =>
    c.json({
      ok: true,
      service: "qa-army-mcp-cloud",
      endpoint: "/mcp",
    }),
  );

  server.get("/setup-prompt", (c) => {
    const appUrl = c.req.query("app_url");
    const promptText = renderSetupQaArmyPrompt(appUrl);
    const accept = c.req.header("accept") ?? "";
    if (accept.includes("application/json")) {
      return c.json({
        name: "setup_qa_army",
        prompt: promptText,
        canonical_prompt: CANONICAL_SETUP_QA_ARMY_PROMPT,
        auth_guide: "https://qa.army/auth.md",
        skill_guide: "https://qa.army/skill.md",
        openapi_url: "https://api.qa.army/v1/openapi.json",
        mcp_endpoint: "https://mcp.qa.army/mcp",
      });
    }
    return new Response(promptText, {
      status: 200,
      headers: {
        "content-type": "text/markdown; charset=utf-8",
        "cache-control": "public, max-age=300",
      },
    });
  });

  server.prompt(
    {
      name: "setup_qa_army",
      title: "Set up QA.army",
      description:
        "Canonical one-link QA.army setup prompt: discover app URL, claim agent credentials via https://qa.army/auth.md, create or reuse a Project, author one plain-language Test via https://qa.army/skill.md, and run it once with live Run URL and terminal evidence.",
      schema: z.object({
        app_url: z
          .url()
          .optional()
          .describe("Optional discovered application URL for this repository."),
      }),
    },
    async ({ app_url }) => ({
      messages: [
        {
          role: "user" as const,
          content: {
            type: "text" as const,
            text: renderSetupQaArmyPrompt(app_url),
          },
        },
      ],
    }),
  );

  const tools = registerQaArmyCloudTools(
    server,
    api,
    options.pollIntervalMs !== undefined ? { pollIntervalMs: options.pollIntervalMs } : undefined,
  );
  return { server, api, tools };
}
