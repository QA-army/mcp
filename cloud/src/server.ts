import { MCPServer } from "mcp-use";
import type { OAuthProvider } from "mcp-use/oauth";
import { oauthWorkOSProvider, type WorkOSOAuthUser } from "mcp-use/oauth/workos";
import { QaArmyApiClient } from "./api.js";
import { registerQaArmyCloudTools } from "./tools.js";

export const DEFAULT_WORKOS_SUBDOMAIN = "heavenly-experience-04.authkit.app";

export interface QaArmyCloudServerOptions {
  readonly apiBaseUrl?: string;
  readonly workosSubdomain?: string;
  readonly oauthResource?: URL | string;
  readonly oauth?: OAuthProvider<WorkOSOAuthUser>;
  readonly fetch?: typeof fetch;
  readonly host?: string;
  readonly port?: number;
  readonly allowedHosts?: string[];
  readonly allowedOrigins?: string[];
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
    description: "Autonomous E2E QA & PR verification for web and mobile products via QA.army.",
    websiteUrl: "https://www.qa.army",
    instructions:
      "Use QA.army tools to inspect Workspaces, Projects, Tests, Runs, PR verifications, and production QA signals. For a new user or any URL-first test request, call test_url with their web app URL (and optional prompt) to auto-select or create a Workspace and Web Project, run an existing Test or start onboarding Test generation, and inspect the result. Or manage resources step by step with workspaces_list, workspaces_create, projects_create, tests_create, tests_delete, and tests_run. Never infer Workspace authority or treat missing, error, or historical Runs as merge readiness.",
    basePath: "/mcp",
    publicLandingPage: true,
    ...(options.host !== undefined ? { host: options.host } : {}),
    ...(options.port !== undefined ? { port: options.port } : {}),
    ...(options.allowedHosts !== undefined ? { allowedHosts: options.allowedHosts } : {}),
    ...(options.allowedOrigins !== undefined ? { allowedOrigins: options.allowedOrigins } : {}),
    oauth,
  });

  server.get("/health", (c) =>
    c.json({
      ok: true,
      service: "qa-army-mcp-cloud",
      endpoint: "/mcp",
    }),
  );

  const tools = registerQaArmyCloudTools(
    server,
    api,
    options.pollIntervalMs !== undefined ? { pollIntervalMs: options.pollIntervalMs } : undefined,
  );
  return { server, api, tools };
}
