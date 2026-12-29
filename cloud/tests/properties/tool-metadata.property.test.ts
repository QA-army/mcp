// Bugs where a tool's published description, hints or schema misled the client. Every registered tool is checked.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import * as z from "zod";
import { normalizeFreeTierStatus } from "../../src/api.js";
import { testStepSchema } from "../../src/schemas.js";
import { cloud, idOf, run, type Tool } from "./harness.js";

const { tools } = cloud();
const id = (prefix: string) => `${prefix}_${"a".repeat(32)}`;
/** One valid call per tool; a new tool must be added here to pass. */
const inputs: Record<string, unknown> = {
  workspaces_list: {}, workspaces_create: { display_name: "Dev", name: "Acme", slug: "acme" },
  projects_list: { workspace_id: id("wsp") }, projects_create: { workspace_id: id("wsp"), name: "Shop", type: "web", target: { url: "https://shop.example" } },
  tests_list: { project_id: id("prj") }, tests_get: { test_id: id("tst") },
  tests_create: { project_id: id("prj"), name: "Open Shop", enabled: true, steps: [{ type: "assert", instruction: "Shop is open", enabled: true }] },
  tests_delete: { test_id: id("tst") },
  tests_run: { test_id: id("tst") },
  test_url: { url: "https://shop.example" },
  runs_get: { run_id: id("run") }, runs_evidence: { run_id: id("run") },
  screen_graph_crawl: { app_id: id("prj"), idempotency_key: "crawl-1" }, screen_graph_get: { graph_id: id("sgr") },
  screen_graph_get_screen: { graph_id: id("sgr"), screen_id: id("scr") }, screen_graph_journeys: { graph_id: id("sgr") },
  prs_list: { project_id: id("prj") }, prs_get: { verification_id: id("prv") },
  signals_send: { project_id: id("prj"), message: "Checkout is down" }, signals_list: { project_id: id("prj") },
  account_free_tier_status: { workspace_id: id("wsp") },
  tests_quarantine: { test_id: id("tst"), quarantine: true, reason: "Flaky sandbox" },
  next_actions_get: { project_id: id("prj") },
  next_actions_act: { project_id: id("prj"), item_id: id("ubl"), action: "resolve" },
  action_catalog_get: { project_id: id("prj") },
  unblockers_list: { project_id: id("prj") },
  unblockers_resolve: { project_id: id("prj"), unblocker_id: id("ubl"), action: "resolve" },
  memories_brief: { project_id: id("prj") },
  memories_decide: { project_id: id("prj"), memory_id: id("mem"), revision: 1, decision: "APPROVED" },
  bugs_list: { project_id: id("prj") },
  bugs_get: { project_id: id("prj"), bug_id: "QA-1" },
  bugs_triage: { project_id: id("prj"), bug_id: "QA-1", action: "accept" },
  bugs_reprioritize: { project_id: id("prj"), bug_id: "QA-1", confirmed: true },
};
const everyTool = (check: (tool: Tool) => void | Promise<void>) =>
  fc.assert(fc.asyncProperty(fc.constantFrom(...tools.map((tool) => tool.name)), async (name) => { await check(tools.find((tool) => tool.name === name)!); }), { examples: tools.map((tool) => [tool.name] as [string]) });

describe("tool hints", () => {
  it("8d6d029: every tool sets all four hints, and is read-only exactly when it only reads", () =>
    everyTool(async (tool) => {
      expect(Object.values(tool.annotations).map((hint) => typeof hint)).toEqual(["boolean", "boolean", "boolean", "boolean"]);
      const { call, calls } = cloud(() => ({
        run: run({ id: id("run"), test_id: id("tst"), status: "PASSED" }),
        test: { id: id("tst"), version: 1, project_id: id("prj"), name: "Open Shop", enabled: true },
        workspaces: [{ id: id("wsp"), slug: "acme", name: "Acme", role: "owner" }],
        projects: [{ id: id("prj"), workspace_id: id("wsp"), name: "Shop", type: "web", target: { kind: "web", url: "https://shop.example" }, target_url: "https://shop.example" }],
        tests: [{ id: id("tst"), project_id: id("prj"), name: "Open Shop", enabled: true }],
      }));
      expect(inputs).toHaveProperty(tool.name);
      await call(tool.name, inputs[tool.name]);
      expect(calls.length).toBeGreaterThan(0);
      expect(tool.annotations.readOnlyHint).toBe(calls.every(({ method }) => method === "GET"));
      if (tool.annotations.readOnlyHint) expect(tool.annotations).toMatchObject({ destructiveHint: false, idempotentHint: true, openWorldHint: false });
    }));

  it("391f85d, b8b499e: a tool that can act on the customer's target is marked open-world and destructive", async () => {
    const acting = tools.filter((tool) => /target URL/.test(tool.description));
    expect(acting.map((tool) => tool.name)).toEqual(expect.arrayContaining(["tests_run", "signals_send"]));
    await everyTool((tool) => {
      if (acting.includes(tool)) expect(tool.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true, openWorldHint: true });
    });
  });

  it("8d6d029: every tool with a view says what it is loading and when it is done, in at most 64 characters", () =>
    everyTool((tool) => {
      if (!tool.view) return;
      for (const phase of ["invoking", "invoked"]) {
        const text = tool._meta?.[`openai/toolInvocation/${phase}`];
        expect(text).toEqual(expect.any(String));
        expect(String(text).length).toBeLessThanOrEqual(64);
      }
    }));
});

/** Paths of free-form input fields that neither they nor the field around them explains. */
function unexplained(schema: unknown, path = "", inherited = false): string[] {
  if (!schema || typeof schema !== "object") return [];
  const node = schema as Record<string, unknown>;
  const explained = inherited || Boolean(node.description || node.pattern || node.enum || "const" in node);
  const inside = [...(node.oneOf as unknown[] ?? []), ...(node.anyOf as unknown[] ?? [])].flatMap((branch) => unexplained(branch, path, explained));
  const fields = Object.entries(node.properties as object ?? {}).flatMap(([name, field]) => unexplained(field, `${path}.${name}`, explained && path !== ""));
  const items = unexplained(node.items, path);
  const leaf = ["string", "number", "integer", "boolean"].includes(String(node.type)) && !explained;
  return [...(leaf ? [path.slice(1)] : []), ...inside, ...fields, ...items];
}
const fieldsOf = (tool: Tool) => unexplained(z.toJSONSchema(tool.inputSchema, { io: "input" }));

describe("tool schemas", () => {
  it("8d6d029, b8b499e: every free-form input field is explained to the client across all tools", () =>
    everyTool((tool) => { expect(fieldsOf(tool)).toEqual([]); }));

  it("391f85d, 2235af6: enabled protected steps require a valid tac_ Test Account while disabled drafts may omit account_id", () => {
    const signupOnboarding = { url: "https://shop.example/signup", email_label: "Email", password_label: "Password", submit_label: "Sign up" };
    const otpOnboarding = { sender: "noreply@shop.example", subject: "Code", success_text: "Verified", url: "https://shop.example/verify", code_label: "Code", submit_label: "Verify", mail_profile: "VERIFICATION_MARKER_V1" };
    const linkOnboarding = { sender: "noreply@shop.example", subject: "Verify", success_text: "Verified", origin: "https://shop.example", path: "/verify", mail_profile: "VERIFICATION_MARKER_V1" };
    return fc.assert(fc.property(
      fc.constantFrom("login", "signup", "verify_otp", "verify_link"),
      fc.string({ minLength: 1, maxLength: 80 }),
      fc.boolean(),
      fc.oneof(idOf("tac"), idOf("tst"), fc.constantFrom(null, undefined, "")),
      (type, instruction, enabled, account_id) => {
        const onboarding = type === "signup" ? signupOnboarding : type === "verify_otp" ? otpOnboarding : type === "verify_link" ? linkOnboarding : undefined;
        const step = { type, instruction, enabled, account_id, ...(onboarding ? { onboarding } : {}) };
        const validTac = typeof account_id === "string" && account_id.startsWith("tac_");
        const emptyDraftAccount = !enabled && (account_id === null || account_id === undefined);
        expect(testStepSchema.safeParse(step).success).toBe(validTac || emptyDraftAccount);
      },
    ));
  });
});

it("8d6d029: no tool advertises a paid plan, in its description or in the usage it returns", async () => {
  const paid = /\$\s?[1-9]|paid_plans|\b(?:Hobby|Startup|Boost)\b/;
  await everyTool((tool) => { expect(`${tool.title} ${tool.description} ${tool.view?.description ?? ""}`).not.toMatch(paid); });
  fc.assert(fc.property(idOf("wsp"), fc.record({ included_runs: fc.nat(), runs_remaining: fc.nat(), usage_status: fc.constant("AUTHORITATIVE") }, { requiredKeys: [] }), (workspaceId, usage) => {
    expect(JSON.stringify(normalizeFreeTierStatus(workspaceId, { usage }))).not.toMatch(paid);
  }));
});
