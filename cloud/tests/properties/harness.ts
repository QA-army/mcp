// Calls the real tool handlers against an in-memory API.
import fc from "fast-check";
import type { MCPServer } from "mcp-use";
import type { WorkOSOAuthUser } from "mcp-use/oauth/workos";
import type * as z from "zod";
import { QaArmyApiClient } from "../../src/api.js";
import { registerQaArmyCloudTools } from "../../src/tools.js";

export interface Tool {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly inputSchema: z.ZodType;
  readonly outputSchema: z.ZodType;
  readonly annotations: { readonly readOnlyHint: boolean; readonly destructiveHint: boolean; readonly idempotentHint: boolean; readonly openWorldHint: boolean };
  readonly _meta?: Record<string, unknown>;
  readonly view?: { readonly name: string; readonly description: string };
}
export interface Call { readonly method: string; readonly path: string; readonly key: string | null; readonly body: unknown }
interface Result { readonly isError?: boolean; readonly structuredContent?: Record<string, unknown> }

export function cloud(respond: (call: Call) => unknown = () => ({})) {
  const tools = new Map<string, Tool>();
  const handlers = new Map<string, (input: unknown, context: unknown) => Promise<Result>>();
  const calls: Call[] = [];
  const recorder = { tool: (tool: Tool, handler: (input: unknown, context: unknown) => Promise<Result>) => { tools.set(tool.name, tool); handlers.set(tool.name, handler); } };
  const api = new QaArmyApiClient("https://api.qa.army", async (url, init) => {
    const target = new URL(String(url));
    const call = {
      method: init?.method ?? "GET", path: target.pathname, key: new Headers(init?.headers).get("idempotency-key"),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    return new Response(JSON.stringify(respond(call)));
  });
  registerQaArmyCloudTools(recorder as unknown as MCPServer<WorkOSOAuthUser>, api);
  const call = (name: string, input: unknown) => handlers.get(name)!(tools.get(name)!.inputSchema.parse(input), { auth: { accessToken: "token" } });
  return { tools: [...tools.values()], calls, call };
}

export const idOf = (prefix: string) => fc.stringMatching(/^[a-f0-9]{32}$/).map((hex) => `${prefix}_${hex}`);
export const requestKey = fc.oneof(fc.stringMatching(/^[A-Za-z0-9_.:-]{8,30}$/), fc.stringMatching(/^[A-Za-z0-9_.:-]{118,128}$/));

/** A valid Run receipt from the API, with any fields replaced. */
export const run = (fields: Record<string, unknown> = {}) => {
  const ids = { id: `run_${"4".repeat(32)}`, project_id: `prj_${"2".repeat(32)}`, test_id: `tst_${"3".repeat(32)}`, ...fields };
  return {
    status: "READY", workspace_id: `wsp_${"1".repeat(32)}`, test_group_id: null, context_schema_version: 5, context_hash: `sha256:${"a".repeat(64)}`,
    resolved_at: "2026-12-07T00:00:00.000Z", completed_at: null, cancellation_requested_at: null, outcome_summary: null,
    run_url: `https://app.qa.army/dashboard/acme/projects/${ids.project_id}/tests/${ids.test_id}/runs/${ids.id}`, ...ids,
  };
};
