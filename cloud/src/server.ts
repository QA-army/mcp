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
      "Use QA.army tools to inspect Workspaces, Projects, Tests, Runs, PR verifications, and production QA signals. For a new user, start with workspaces_list; if none exist, create one with workspaces_create, ask for their web app URL if not yet provided, create a Project with projects_create, save a plain-language Test with tests_create, and run it with tests_run. Never infer Workspace authority or treat missing, error, or historical Runs as merge readiness.",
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

  const tools = registerQaArmyCloudTools(server, api);
  return { server, api, tools };
}
