// Bugs in what the MCP tools send to the API and what they say about the Free plan.
import { readFileSync } from "node:fs";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import fc from "fast-check";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildFreeTierCard, FREE_TIER_ALLOWANCE, FREE_TIER_CARD_URI } from "../../src/mcp-app-cards.js";
import { createVenkatMcpServer } from "../../src/server.js";

let calls: { path: string; method: string; key: string | null; body: unknown }[] = [];
const server = createVenkatMcpServer({
  baseUrl: "https://api.qa.army",
  accessToken: "token",
  request: async (url, init) => {
    const target = new URL(String(url));
    calls.push({
      path: target.pathname, method: init?.method ?? "GET", key: new Headers(init?.headers).get("idempotency-key"),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    });
    return new Response("{}");
  },
});
const client = new Client({ name: "properties", version: "1" });
beforeAll(async () => {
  const [near, far] = InMemoryTransport.createLinkedPair();
  await server.connect(far);
  await client.connect(near);
});
afterAll(async () => { await client.close(); await server.close(); });
beforeEach(() => { calls = []; });

/** Sends one tool call and returns only the requests that call made. */
async function send(name: string, args: Record<string, unknown>) {
  calls = [];
  const result = await client.callTool({ name, arguments: args });
  return { refused: result.isError === true, calls };
}

const idOf = (prefix: string) => fc.stringMatching(/^[a-f0-9]{32}$/).map((hex) => `${prefix}_${hex}`);
const requestKey = fc.stringMatching(/^[A-Za-z0-9_.:-]{8,60}$/);

describe("b60acb3: replacing the Test Groups of a deployment watch", () => {
  const repository = fc.integer({ min: 1, max: 2_000_000_000 }).map(String);

  it("b60acb3: a valid selection is sent exactly as given, in order; an enabled watch always has a group", () =>
    fc.assert(fc.asyncProperty(idOf("int"), repository, fc.uniqueArray(idOf("tgr"), { maxLength: 50 }), fc.boolean(), async (integration_id, repository_id, test_group_ids, enabled) => {
      const body = { repository_id, test_group_ids, enabled };
      const { refused, calls: sent } = await send("prs.watch_update", { integration_id, ...body });
      const allowed = !enabled || test_group_ids.length > 0;
      expect(refused).toBe(!allowed);
      expect(sent).toEqual(allowed ? [{ path: `/v1/integrations/${integration_id}/deployment-watch`, method: "PUT", key: null, body }] : []);
    })));

  it("b60acb3: a repeated group, a 51st group or a foreign field is refused before a request", () => {
    const wrong = fc.oneof(
      fc.tuple(fc.uniqueArray(idOf("tgr"), { minLength: 1, maxLength: 49 }), fc.nat()).map(([groups, at]) => ({ test_group_ids: [...groups, groups[at % groups.length]] })),
      fc.uniqueArray(idOf("tgr"), { minLength: 51, maxLength: 55 }).map((test_group_ids) => ({ test_group_ids })),
      idOf("wsp").map((workspace_id) => ({ workspace_id })),
    );
    return fc.assert(fc.asyncProperty(idOf("int"), repository, idOf("tgr"), fc.boolean(), wrong, async (integration_id, repository_id, group, enabled, change) => {
      expect(await send("prs.watch_update", { integration_id, repository_id, enabled, test_group_ids: [group], ...change })).toEqual({ refused: true, calls: [] });
    }), { numRuns: 60 });
  });
});

it("b60acb3: the server reports the version of the published package and of the registry entry", () => {
  const read = (file: string) => JSON.parse(readFileSync(file, "utf8")) as { version: string; packages?: { version: string }[] };
  const { version } = read("package.json");
  expect(client.getServerVersion()?.version).toBe(version);
  expect([read("server.json").version, ...read("server.json").packages!.map((item) => item.version)]).toEqual([version, version]);
});

describe("c16b0a4: bug tools reach exactly the bug that was named", () => {
  const bug = fc.oneof(idOf("bug"), fc.tuple(fc.stringMatching(/^[A-Z0-9]{2,8}$/), fc.integer({ min: 1, max: 99_999 })).map(([prefix, n]) => `${prefix}-${n}`));
  const tools = [
    { name: "bugs.get", extra: {}, method: "GET", suffix: "" },
    { name: "bugs.triage", extra: { action: "accept" }, method: "PATCH", suffix: "" },
    { name: "bugs.reprioritize", extra: { confirmed: true }, method: "POST", suffix: "/reprioritize" },
    { name: "bugs.fix", extra: { request_key: "fix-request-1" }, method: "POST", suffix: "/fix" },
  ];

  it("c16b0a4: a bug ID or key goes into the path of that Project; anything else is refused before a request", () => {
    const reference = fc.oneof(
      bug,
      bug.chain((ref) => fc.constantFrom(`${ref}/fix`, `${ref}?x=1`, ` ${ref}`, `../${ref}`, ref.replace("-", "_"))),
      fc.string(),
    );
    return fc.assert(fc.asyncProperty(fc.constantFrom(...tools), idOf("prj"), reference, async (tool, project_id, bug_id) => {
      const valid = /^(?:bug_[a-f0-9]{32}|[A-Z0-9]{2,8}-[1-9][0-9]*)$/.test(bug_id);
      const { refused, calls: sent } = await send(tool.name, { project_id, bug_id, ...tool.extra });
      expect(refused).toBe(!valid);
      expect(sent.map((call) => [call.method, call.path])).toEqual(valid ? [[tool.method, `/v1/projects/${project_id}/bugs/${bug_id}${tool.suffix}`]] : []);
    }));
  });

  it("c16b0a4: a fix is always sent under the caller's own request key", () =>
    fc.assert(fc.asyncProperty(idOf("prj"), bug, requestKey, async (project_id, bug_id, request_key) => {
      expect((await send("bugs.fix", { project_id, bug_id, request_key })).calls.map((call) => call.key)).toEqual([request_key]);
    })));
});

describe("the Free plan card", () => {
  const workspace = `wsp_${"a".repeat(32)}`;
  const free = fc.record({
    usage_status: fc.constant("AUTHORITATIVE"),
    plan_name: fc.constant("Free"),
    runs_remaining: fc.nat(FREE_TIER_ALLOWANCE.includedRunsLimit),
  });

  it("838db00, 1b63b2b: every place that describes the Free plan agrees with the allowance the card carries", async () => {
    const tool = (await client.listTools()).tools.find((item) => item.name === "billing.free_tier_check")!;
    const page = (await client.readResource({ uri: FREE_TIER_CARD_URI })).contents[0] as { text: string };
    const { includedRunsLimit: runs, savedTestsLimit: tests, renewsMonthly, runAllowanceType } = FREE_TIER_ALLOWANCE;
    expect(runAllowanceType).toBe(renewsMonthly ? "monthly" : "total");
    fc.assert(fc.property(free, (usage) => {
      const card = buildFreeTierCard(workspace, { usage });
      for (const text of [card.summary, tool.description!, page.text]) {
        expect(text).toMatch(new RegExp(`\\b${runs} Cloud Runs${renewsMonthly ? "/mo" : ""}\\b`));
        expect(text).toMatch(new RegExp(`\\b${tests} saved Tests\\b`));
        expect(/renews monthly/.test(text)).toBe(renewsMonthly);
        expect(text).not.toMatch(/one-time|does not renew|not renewed|\btotal\b/i);
      }
      expect(card.summary).toContain(`${usage.runs_remaining} of ${runs} `);
      expect(card.metadata.runs_remaining).toBe(usage.runs_remaining);
    }));
  });

  it("838db00: when the API gives no Run balance the card does not claim the full allowance is left", () => {
    fc.assert(fc.property(fc.constantFrom({}, { usage: {} }, { usage: { plan_name: "Free", runs_remaining: null } }), (dashboard) => {
      expect(buildFreeTierCard(workspace, dashboard).summary).not.toContain(`${FREE_TIER_ALLOWANCE.includedRunsLimit} of ${FREE_TIER_ALLOWANCE.includedRunsLimit} `);
    }));
  });

  it("838db00: a paid Workspace's balance is never shown out of the Free plan's 100 Runs", () => {
    const paid = fc.constantFrom(...FREE_TIER_ALLOWANCE.paidPlans).chain((plan) =>
      fc.record({
        usage_status: fc.constant("AUTHORITATIVE"),
        plan_name: fc.constant(plan.plan),
        included_runs: fc.constant(plan.runsPerMonth),
        runs_remaining: fc.nat(plan.runsPerMonth),
      }),
    );
    fc.assert(fc.property(paid, (usage) => {
      expect(buildFreeTierCard(workspace, { usage }).summary).not.toContain(`of ${FREE_TIER_ALLOWANCE.includedRunsLimit} `);
    }));
  });
});
