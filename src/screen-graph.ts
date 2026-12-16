import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { ApiError, type VenkatApi } from "./api.js";
import { executionPlatformSchema } from "./execution-platform.js";

const projectId = z.string().regex(/^prj_[a-f0-9]{32}$/).describe("Project id. The screen graph calls this app_id.");
const graphId = z.string().regex(/^sgr_[a-f0-9]{32}$/).describe("Screen graph id: sgr_ plus 32 hex characters.");
const screenId = z.string().regex(/^scr_[a-f0-9]{32}$/).describe("Screen id: scr_ plus 32 hex characters.");
const edgeId = z.string().regex(/^edg_[a-f0-9]{32}$/);
const journeyId = z.string().regex(/^jny_[a-f0-9]{32}$/);
const personaId = z.string().regex(/^per_[a-f0-9]{32}$/);
const accountId = z.string().regex(/^tac_[a-f0-9]{32}$/);
const idempotencyKey = z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/).describe(
  "Idempotency-Key header. Repeating the same key returns 200 with duplicate:true and does not start another crawl.",
);
const genericOutput = z.looseObject({});
const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const crawlAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;

const journeySchema = z.strictObject({
  id: journeyId,
  name: z.string().min(1).max(160),
  edge_ids: z.array(edgeId).min(1).max(8),
  to_screen_id: screenId,
});

const crawlInput = z.strictObject({
  app_id: projectId,
  idempotency_key: idempotencyKey,
  start_url: z.url().max(2048).regex(/^https:\/\//).optional().describe("Public https URL on the Project target host. Omit to use the Project target URL."),
  platform: executionPlatformSchema.optional().describe("Default web. screen-graph.v0 crawls web only. Any other platform is rejected by the API."),
  max_depth: z.number().int().min(0).max(4).optional().describe("Crawl depth from 0 to 4. Default 2. Depth 0 opens only the start URL."),
  page_budget: z.number().int().min(1).max(12).optional().describe("Pages opened, from 1 to 12. Default 8. Deduped pages do not count."),
  persona_id: personaId.optional().describe("Existing Project persona handle. This does not identify ICP or Personas."),
  test_account_id: accountId.optional().describe("Existing ready Test Account id. The secret is not read."),
});

export function screenGraphJourneys(payload: Readonly<Record<string, unknown>>): { graph_id: string; journeys: z.infer<typeof journeySchema>[] } {
  const graph = payload.screen_graph;
  if (!graph || typeof graph !== "object" || Array.isArray(graph)) {
    throw new Error("QA.army returned an invalid screen graph");
  }
  const record = graph as Record<string, unknown>;
  const parsed = z.array(journeySchema).max(25).safeParse(record.journeys);
  if (typeof record.id !== "string" || !/^sgr_[a-f0-9]{32}$/.test(record.id) || !parsed.success) {
    throw new Error("QA.army returned an invalid screen graph");
  }
  return { graph_id: record.id, journeys: parsed.data };
}

export function registerScreenGraphTools(server: McpServer, api: VenkatApi): void {
  server.registerTool("screen_graph.crawl", {
    description: "Start a screen-graph.v0 crawl with POST /v1/screen-graphs and Idempotency-Key. The first call returns 201. The same key returns 200 with duplicate:true and does not start another crawl. max_depth is 0-4 and page_budget is 1-12. v0 crawls public web targets only. The returned run_id is the crawl attempt, not a metered Test Run. persona_id is an existing persona handle, not an ICP or Personas identification. Screenshot fields are evidence ids and hashes, never image bytes or signed URLs. This route is not on production until the platform screen-graph change is released; 404 and 503 are returned as errors.",
    inputSchema: crawlInput,
    outputSchema: genericOutput,
    annotations: crawlAnnotations,
  }, async ({ idempotency_key, ...body }) => result(() => api.operation("/v1/screen-graphs", "POST", body, undefined, idempotency_key)));

  server.registerTool("screen_graph.get", {
    description: "Read one screen graph with GET /v1/screen-graphs/{id}, including screens, edges, journeys, and ordered events. Graph ids are sgr_ plus 32 hex characters. Unknown graphs return 404.",
    inputSchema: z.strictObject({ graph_id: graphId }),
    outputSchema: genericOutput,
    annotations: readOnly,
  }, async ({ graph_id }) => result(() => api.operation(`/v1/screen-graphs/${encodeURIComponent(graph_id)}`)));

  server.registerTool("screen_graph.get_screen", {
    description: "Read one screen with GET /v1/screen-graphs/{id}/screens/{screenId}. Screen ids are scr_ plus 32 hex characters. A screen has id, url, route, title, platform, screenshot, fingerprint, and interactive_elements.",
    inputSchema: z.strictObject({ graph_id: graphId, screen_id: screenId }),
    outputSchema: genericOutput,
    annotations: readOnly,
  }, async ({ graph_id, screen_id }) => result(() => api.operation(
    `/v1/screen-graphs/${encodeURIComponent(graph_id)}/screens/${encodeURIComponent(screen_id)}`,
  )));

  server.registerTool("screen_graph.journeys", {
    description: "Read journeys stored on a screen graph. Each journey is {id, name, edge_ids, to_screen_id}. Journey ids are jny_, edge ids are edg_, and screen ids are scr_, each plus 32 hex characters. These are paths on that crawl, up to 25. There is no platform API that identifies ICP or Personas. The product catalog of critical journeys 1, 2, 3, 5, 10, 15, and 25 is not returned here.",
    inputSchema: z.strictObject({ graph_id: graphId }),
    outputSchema: genericOutput,
    annotations: readOnly,
  }, async ({ graph_id }) => result(async () => screenGraphJourneys(
    await api.operation(`/v1/screen-graphs/${encodeURIComponent(graph_id)}`),
  )));
}

async function result(work: () => Promise<unknown>) {
  try {
    const value = await work();
    return {
      content: [{ type: "text" as const, text: JSON.stringify(value) }],
      structuredContent: value as Record<string, unknown>,
    };
  } catch (error) {
    const text = error instanceof ApiError
      ? error.message
      : error instanceof Error && error.message.startsWith("QA.army returned")
        ? error.message
        : "QA.army could not complete the request.";
    return { content: [{ type: "text" as const, text }], isError: true as const };
  }
}
