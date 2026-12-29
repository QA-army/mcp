import manifest from "#manifest" with { type: "json" };
import type { ApiAccessTokenProvider } from "./cli-auth/agent-access-token.js";
import { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { journeyComposition } from "./journey.js";
import { saveTestFields, sourceTest } from "./save-test.js";
import { runGroup } from "./group-run.js";
import {
  CLAIM_CARD_URI,
  FREE_TIER_CARD_URI,
  INTEGRATIONS_CONNECT_CARD_URI,
  MCP_APP_MIME_TYPE,
  buildClaimCard,
  buildFreeTierCard,
  buildIntegrationsConnectCard,
  renderMcpAppCardHtml,
} from "./mcp-app-cards.js";
import { VenkatApi, ApiError } from "./api.js";
import { executionPlatformField } from "./execution-platform.js";
import { registerScreenGraphTools } from "./screen-graph.js";
import { renderSetupQaArmyPrompt } from "./setup-prompt.js";

const workspaceId = z.string().regex(/^wsp_[a-f0-9]{32}$/);
const projectId = z.string().regex(/^prj_[a-f0-9]{32}$/);
const groupId = z.string().regex(/^tgr_[a-f0-9]{32}$/);
const testId = z.string().regex(/^tst_[a-f0-9]{32}$/).describe("Server-owned Test identifier");
const runId = z.string().regex(/^run_[a-f0-9]{32}$/).describe("Server-owned Run identifier");
const version = z.number().int().positive();
const genericOutput = z.looseObject({});
const receipt = z.object({
  id: z.string(), status: z.enum(["READY", "QUEUED", "PROVISIONING", "RUNNING", "PASSED", "FAILED", "ERROR", "CANCELLED"]), workspace_id: z.string(), project_id: z.string(),
  test_group_id: z.string().nullable(), test_id: z.string(), context_schema_version: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5)]),
  run_url: z.url().describe("Server-owned URL for this exact Run."),
  journey: journeyComposition.optional(),
  test_version: z.number().int().positive().nullable().optional(),
  context_hash: z.string(), resolved_at: z.string(), cancellation_requested_at: z.string().nullable(),
  completed_at: z.string().nullable(), outcome_summary: z.string().nullable(),
  confirmed_bug: z.looseObject({
    bug_id: z.string(),
    project_key: z.string(),
    severity: z.enum(["P0", "P1", "P2", "P3"]),
    state_group: z.string(),
    title: z.string(),
    step_sequence: z.number().int().positive(),
    priority_score: z.number().int().min(0).max(100),
    reassigned_from: z.enum(["P0", "P1", "P2", "P3"]).nullable(),
    rationale: z.string(),
    run_review_url: z.string(),
  }).nullable().optional(),
});
const runList = z.looseObject({ runs: z.array(z.looseObject(receipt.shape)), next_before: z.string().nullable() });
const runWatch = z.looseObject({
  run: z.looseObject(receipt.shape),
  events: z.array(z.looseObject({ sequence: z.number().int(), state: z.string(), occurred_at: z.string() })),
  next_after: z.number().int(),
  terminal: z.boolean(),
});
const workspaceCreate = z.object({
  display_name: z.string().min(1).max(80), name: z.string().min(1).max(80),
  slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/), avatar_url: z.url().nullable().optional(),
});
const workspaceUpdate = z.object({
  workspace_id: workspaceId, name: z.string().min(1).max(80).optional(),
  slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).optional(), avatar_url: z.url().nullable().optional(),
}).refine(({ name, slug, avatar_url }) => name !== undefined || slug !== undefined || avatar_url !== undefined, "One update field is required");
const projectCreate = z.discriminatedUnion("type", [
  z.object({ workspace_id: workspaceId, name: z.string().min(1).max(100), description: z.string().max(1000).nullable().optional(), type: z.literal("web"), target: z.object({ url: z.url() }) }),
  z.object({ workspace_id: workspaceId, name: z.string().min(1).max(100), description: z.string().max(1000).nullable().optional(), type: z.literal("mobile"), target: z.object({ app_name: z.string().min(1).max(100), binary_filename: z.string().max(255).nullable().optional() }) }),
]);
const groupFields = z.object({ name: z.string().min(1).max(100), description: z.string().max(1000).nullable() });
export interface VenkatMcpOptions {
  readonly baseUrl: string;
  readonly accessToken: string | ApiAccessTokenProvider;
  readonly request?: typeof fetch;
}

export function createVenkatMcpServer(options: VenkatMcpOptions) {
  const api = new VenkatApi(options.baseUrl, options.accessToken, options.request);
  const server = new McpServer(
    { name: "venkat", version: manifest.version },
    {
      instructions:
        "Manage QA.army through server-authorized REST operations. For one-link repository onboarding, invoke the setup_qa_army prompt or call test_url with a web app URL (and optional prompt) to auto-select or create a Workspace and Web Project, run an existing Test or start onboarding generation, and poll within wait_ms. When a Run finishes FAILED, always share run_url and confirmed_bug (with priority and run_review_url) so the user reviews the confirmed bug on the Run page. Never infer or submit Workspace scope.",
    },
  );
  server.registerPrompt(
    "setup_qa_army",
    {
      title: "Set up QA.army",
      description:
        "Canonical one-link QA.army setup prompt: discover app URL, claim agent credentials via https://qa.army/auth.md, create or reuse a Project, author one plain-language Test via https://qa.army/skill.md, and run it once with live Run URL and terminal evidence.",
      argsSchema: z.object({
        app_url: z.url().optional().describe("Optional discovered application URL for this repository."),
      }),
    },
    ({ app_url }) => ({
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
  const verificationId=z.string().regex(/^prv_[a-f0-9]{32}$/),integrationId=z.string().regex(/^int_[a-f0-9]{32}$/);
  const requestKey=z.string().regex(/^[A-Za-z0-9_.:-]{8,128}$/).describe("Reuse this key only when retrying the same request after an uncertain response.");
  server.registerTool("prs.approval_links", {
    description: "Read PR review links with QA.army evidence for one authorized Project. Covers only QA-observed PRs, not all assigned reviews. Preserve server freshness, evidence status, reasons and truncation; a link or historical pass does not establish approval or merge readiness. Does not approve, merge or start Runs.",
    inputSchema: z.strictObject({project_id:projectId}), outputSchema:genericOutput, annotations:readOnly,
  }, async ({project_id}) => result(() => api.operation(`/v1/projects/${project_id}/pr-approval-links`)));
  server.registerTool("prs.watch", {
    description: "Read the existing GitHub deployment watch and selected Test Groups. Claimed WorkOS agents require current Workspace OWNER membership and a connected watch.",
    inputSchema: z.strictObject({integration_id:integrationId}), outputSchema:genericOutput, annotations:readOnly,
  }, async ({integration_id}) => result(() => api.operation(`/v1/integrations/${integration_id}/deployment-watch`)));
  server.registerTool("prs.watch_update", {
    description: "Replace selected Test Groups and enabled state on an existing connected GitHub watch. Claimed agents require current Workspace OWNER membership and cannot change its repository. Preserve other desired groups explicitly. PUT has no conditional version or replay key: read back after an uncertain response, never retry blindly. Saving a watch does not itself prove a passing Run.",
    inputSchema: z.strictObject({integration_id:integrationId,repository_id:z.string().regex(/^[1-9][0-9]{0,19}$/),test_group_ids:z.array(groupId).max(50),enabled:z.boolean()})
      .refine(v => new Set(v.test_group_ids).size === v.test_group_ids.length, "Test Group selection contains duplicates")
      .refine(v => !v.enabled || v.test_group_ids.length > 0, "Select at least one Test Group when enabled"),
    outputSchema:genericOutput, annotations:mutate,
  }, async ({integration_id,...body}) => result(() => api.operation(`/v1/integrations/${integration_id}/deployment-watch`,'PUT',body)));
  server.registerTool("prs.list",{description:"List Project dynamic PR verifications. Assisted pilot; no missing execution is a pass.",inputSchema:z.object({project_id:projectId}),outputSchema:genericOutput,annotations:readOnly},async({project_id})=>result(()=>api.operation(`/v1/projects/${project_id}/pr-verifications`)));
  server.registerTool("prs.get",{description:"Read the frozen plan, coverage limitations and canonical Run references.",inputSchema:z.object({verification_id:verificationId}),outputSchema:genericOutput,annotations:readOnly},async({verification_id})=>result(()=>api.operation(`/v1/pr-verifications/${verification_id}`)));
  server.registerTool("prs.usage",{description:"Read shared Workspace pilot allowance, reservations and completed usage.",inputSchema:z.object({workspace_id:workspaceId}),outputSchema:genericOutput,annotations:readOnly},async({workspace_id})=>result(()=>api.operation(`/v1/workspaces/${workspace_id}/pr-usage`)));
  server.registerTool("prs.settings",{description:"Read dynamic PR settings on the connected GitHub integration.",inputSchema:z.object({integration_id:integrationId}),outputSchema:genericOutput,annotations:readOnly},async({integration_id})=>result(()=>api.operation(`/v1/integrations/${integration_id}/dynamic-tests`)));
  server.registerTool("prs.configure",{description:"Owner-only pilot configuration. Enabling automatically executes up to max_tests per matching PR preview. Each completed Test consumes one shared Workspace Run. Requires sandbox confirmation.",inputSchema:z.strictObject({integration_id:integrationId,request_key:requestKey,enabled:z.boolean(),max_tests:z.number().int().min(1).max(3),test_account_ids:z.array(z.string().regex(/^tac_[a-f0-9]{32}$/)).max(3),sandbox_confirmed:z.boolean()}),outputSchema:genericOutput,annotations:mutate},async({integration_id,request_key,...body})=>result(()=>api.operation(`/v1/integrations/${integration_id}/dynamic-tests`,'PUT',body,undefined,request_key)));
  for(const operation of ['cancel','rerun'] as const)server.registerTool(`prs.${operation}`,{description:operation==='rerun'?"Explicitly create a new verification attempt. May consume up to three new Runs; show this cost before requesting a rerun. Never automatically rerun an ambiguous mutation.":"Cancel a verification and request cleanup of its active Runs; keep evidence.",inputSchema:z.object({verification_id:verificationId,request_key:requestKey}),outputSchema:genericOutput,annotations:mutate},async({verification_id,request_key})=>result(()=>api.operation(`/v1/pr-verifications/${verification_id}/${operation}`,'POST',{},undefined,request_key)));
  server.registerTool("prs.promote",{description:"Create an editable regression copy of a generated Test. Original PR evidence remains immutable.",inputSchema:z.object({verification_id:verificationId,test_id:testId,group_id:groupId,request_key:requestKey}),outputSchema:genericOutput,annotations:mutate},async({verification_id,request_key,...body})=>result(()=>api.operation(`/v1/pr-verifications/${verification_id}/promote`,'POST',body,undefined,request_key)));
  server.registerTool("builds.list", {
    description: "List the latest 100 Workspace-authorized native build registrations for a Mobile Project.",
    inputSchema: z.object({ project_id: projectId }), outputSchema: genericOutput, annotations: readOnly,
  }, async ({ project_id }) => result(() => api.operation(`/v1/projects/${project_id}/builds`)));
  server.registerTool("builds.reserve", {
    description: "Reserve immutable original native or desktop build bytes. Use a profile API key or user token; agent setup credentials are denied. PUT the file to the returned short-lived URL using only its supplied headers, then complete registration. A registered file does not prove native execution.",
    inputSchema: z.object({ project_id: projectId, request_key: z.string().regex(/^[A-Za-z0-9_.:-]{8,128}$/),
      filename: z.string().min(1).max(255), platform: z.enum(["ios", "android", "desktop"]), size: z.number().int().min(1).max(536870912),
      sha256: z.string().regex(/^[a-f0-9]{64}$/) }).strict(), outputSchema: genericOutput, annotations: mutate,
  }, async ({ project_id, request_key, ...body }) => result(() => api.operation(`/v1/projects/${project_id}/builds`, "POST", body, undefined, request_key)));
  server.registerTool("builds.complete", {
    description: "Idempotently verify uploaded bytes and freeze their checksum, size and storage version. Provider build IDs and storage keys are not accepted.",
    inputSchema: z.object({ build_id: z.string().regex(/^nbd_[a-f0-9]{32}$/) }).strict(), outputSchema: genericOutput, annotations: mutate,
  }, async ({ build_id }) => result(() => api.operation(`/v1/builds/${build_id}/complete`, "POST", {})));
  server.registerTool("builds.sources", {
    description: "List connected Firebase App Distribution and Apple TestFlight build-source bindings (redacted KMS metadata only; never exposes credentials or signed download URLs). Connect or disconnect credentials in the QA.army dashboard or via `qa-army builds sources-connect --secret-env`.",
    inputSchema: z.strictObject({ project_id: projectId }),
    outputSchema: genericOutput,
    annotations: readOnly,
  }, async ({ project_id }) => result(() => api.operation(`/v1/projects/${project_id}/builds/sources`)));
  server.registerTool("builds.releases", {
    description: "List redacted releases or builds from connected Firebase App Distribution (`firebase_app_distribution`) or Apple TestFlight (`apple_testflight`) credentials without exposing signed download URLs.",
    inputSchema: z.strictObject({
      project_id: projectId,
      provider_id: z.enum(["firebase_app_distribution", "apple_testflight"]),
      app_id: z.string().min(1).max(128).optional(),
      project_number: z.string().regex(/^\d{4,20}$/).optional(),
      version: z.string().min(1).max(64).optional(),
      limit: z.number().int().min(1).max(100).optional(),
    }),
    outputSchema: genericOutput,
    annotations: readOnly,
  }, async ({ project_id, provider_id, app_id, project_number, version, limit }) => {
    const qs = new URLSearchParams();
    if (app_id) qs.set("app_id", app_id);
    if (project_number) qs.set("project_number", project_number);
    if (version) qs.set("version", version);
    if (limit !== undefined) qs.set("limit", String(limit));
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return result(() => api.operation(`/v1/projects/${project_id}/builds/sources/${encodeURIComponent(provider_id)}/releases${suffix}`));
  });
  server.registerTool("builds.import", {
    description: "Import immutable .apk, .ipa, .dmg, .app.zip, or .pkg build bytes server-side from connected Firebase App Distribution or Apple TestFlight credentials into S3 without exposing secrets or signed URLs. Reuse the same request_key on uncertain retry.",
    inputSchema: z.strictObject({
      project_id: projectId,
      request_key: requestKey,
      source: z.enum(["firebase_app_distribution", "apple_testflight"]),
      app_id: z.string().min(1).max(128).optional(),
      project_number: z.string().regex(/^\d{4,20}$/).optional(),
      build_id: z.string().min(1).max(128).optional(),
      display_version: z.string().min(1).max(128).optional(),
      build_version: z.string().min(1).max(128).optional(),
      platform: z.enum(["ios", "android", "desktop"]).optional(),
    }),
    outputSchema: genericOutput,
    annotations: mutate,
  }, async ({ project_id, request_key, ...body }) =>
    result(() => api.operation(`/v1/projects/${project_id}/builds/import`, "POST", body, undefined, request_key)));
  const memoryFields=z.object({title:z.string().min(1).max(150),content:z.string().min(1).max(10000),category:z.enum(['PRODUCT_BEHAVIOR','NAVIGATION','TEST_INSIGHT','PROJECT_GUIDANCE']).optional(),kind:z.enum(['REQUIREMENT','OBSERVATION','INFERENCE','GUIDANCE']).optional(),importance:z.enum(['HIGH','MEDIUM','LOW']).optional(),scope:z.enum(['WORKSPACE','PROJECT','TEST_GROUP']).optional(),test_group_id:groupId.nullable().optional(),target_origin:z.url().nullable().optional()});
  server.registerTool('memories.questions',{description:'Read or initialize a stable UTC daily set of three context-grounded Project questions. No questions are repeated to fill an exhausted set.',inputSchema:z.strictObject({project_id:projectId,day:z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional()}),outputSchema:genericOutput,annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true}},async({project_id,day})=>result(()=>api.operation(`/v1/projects/${project_id}/memory/clarifications${day?'/'+day:''}`)));
  server.registerTool('memories.answer',{description:'Answer, skip or correct a daily question with the expected answer revision (initially zero). Every answer becomes declared-intent knowledge requiring owner review, never observed evidence.',inputSchema:z.strictObject({project_id:projectId,day:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),question_id:z.string().regex(/^mq_[a-f0-9]{32}$/),revision:z.number().int().nonnegative(),choice:z.number().int().min(0).max(2).nullable(),skipped:z.boolean(),elaboration:z.string().max(2000).optional()}).refine(v=>v.skipped?v.choice===null:v.choice!==null,'Choose one of three answers or skip'),outputSchema:genericOutput,annotations:mutate},async({project_id,...body})=>result(()=>api.operation(`/v1/projects/${project_id}/memory/clarifications`,'POST',body)));
  const memoryId=z.string().regex(/^mem_[a-f0-9]{32}$/);
  for(const operation of ['list','brief','graph','summary'] as const)server.registerTool(`memories.${operation}`,{description:`Read Project memory ${operation}.`,inputSchema:z.object({project_id:projectId}),outputSchema:genericOutput,annotations:readOnly},async({project_id})=>result(()=>api.operation(`/v1/projects/${project_id}/memory${operation==='list'?'':'/'+operation}`)));
  server.registerTool('memories.create',{description:'Add product context; members create proposals and owners approve publication.',inputSchema:memoryFields.extend({project_id:projectId}),outputSchema:genericOutput,annotations:mutate},async({project_id,...body})=>result(()=>api.operation(`/v1/projects/${project_id}/memory`,'POST',body)));
  server.registerTool('memories.update',{description:'Correct memory with revision checking. Owner only.',inputSchema:memoryFields.extend({project_id:projectId,memory_id:memoryId,revision:version}),outputSchema:genericOutput,annotations:mutate},async({project_id,memory_id,...body})=>result(()=>api.operation(`/v1/projects/${project_id}/memory/${memory_id}`,'PATCH',body)));
  server.registerTool('memories.decide',{description:'Decide on a memory proposal: APPROVED (Keep it), BUG (It is a bug — files a Run-linked Project Bug), REJECTED (Not true), or ARCHIVED. Owner only.',inputSchema:z.object({project_id:projectId,memory_id:memoryId,revision:version,decision:z.enum(['APPROVED','BUG','REJECTED','ARCHIVED'])}),outputSchema:genericOutput,annotations:mutate},async({project_id,memory_id,...body})=>result(()=>api.operation(`/v1/projects/${project_id}/memory/${memory_id}`,'POST',body)));
  server.registerTool('memories.settings',{description:'Set automatic publication of verified observations. Inferences and conflicts require review. Owner only.',inputSchema:z.object({project_id:projectId,auto_learn:z.boolean()}),outputSchema:genericOutput,annotations:mutate},async({project_id,...body})=>result(()=>api.operation(`/v1/projects/${project_id}/memory/settings`,'PATCH',body)));
  server.registerTool('memories.import',{description:'Extract review-required proposals from pasted specifications.',inputSchema:z.object({project_id:projectId,title:z.string().min(1).max(150),text:z.string().min(1).max(100000)}),outputSchema:genericOutput,annotations:mutate},async({project_id,...body})=>result(()=>api.operation(`/v1/projects/${project_id}/memory/imports`,'POST',body)));
  server.registerTool('memories.history',{description:'Queue review-required proposals from recent historical Runs.',inputSchema:z.object({project_id:projectId}),outputSchema:genericOutput,annotations:mutate},async({project_id})=>result(()=>api.operation(`/v1/projects/${project_id}/memory/history`,'POST',{})));
  server.registerTool('memories.clear',{description:'Archive this Project memory and disable automatic updates. Historical Run snapshots remain.',inputSchema:z.object({project_id:projectId}),outputSchema:genericOutput,annotations:{readOnlyHint:false,destructiveHint:true,idempotentHint:true}},async({project_id})=>result(()=>api.operation(`/v1/projects/${project_id}/memory`,'DELETE')));
  server.registerTool("workspaces.list", {
    description:
      "List every Workspace authorized for the current QA.army account. If workspaces is empty, call workspaces.create next to create a Workspace before calling projects.create.",
    inputSchema: z.object({}), outputSchema: genericOutput,
    annotations: readOnly,
  }, async () =>
    result(async () => {
      const res = await api.operation("/v1/workspaces");
      if (res && typeof res === "object" && !Array.isArray(res)) {
        const workspaces = (res as { workspaces?: unknown }).workspaces;
        if (Array.isArray(workspaces) && workspaces.length === 0) {
          return {
            ...res,
            next_action:
              "No Workspace exists for this QA.army account yet. Call workspaces.create (with display_name, name, and a lowercase hyphenated slug) before calling projects.create.",
          };
        }
      }
      return res;
    }));
  server.registerTool("workspaces.create", {
    description: "Create a Workspace and OWNER membership for the current account.",
    inputSchema: workspaceCreate, outputSchema: genericOutput,
    annotations: mutate,
  }, async (input) => result(() => api.operation("/v1/workspaces", "POST", input)));
  server.registerTool("workspaces.get", {
    description: "Get one authorized Workspace dashboard.",
    inputSchema: z.object({ workspace_id: workspaceId }), outputSchema: genericOutput,
    annotations: readOnly,
  }, async ({ workspace_id }) => result(() => api.operation(`/v1/workspaces/${encodeURIComponent(workspace_id)}`)));
  server.registerTool("workspaces.update", {
    description: "Update one authorized Workspace.", inputSchema: workspaceUpdate,
    outputSchema: genericOutput, annotations: mutate,
  }, async ({ workspace_id, ...body }) => result(() => api.operation(`/v1/workspaces/${encodeURIComponent(workspace_id)}`, "PATCH", body)));
  server.registerTool("projects.list", {
    description: "List Projects in one authorized Workspace.",
    inputSchema: z.object({ workspace_id: workspaceId }), outputSchema: genericOutput, annotations: readOnly,
  }, async ({ workspace_id }) => result(() => api.operation(`/v1/workspaces/${encodeURIComponent(workspace_id)}/projects`)));
  server.registerTool("projects.create", {
    description: "Create a Web or Mobile Project in one authorized Workspace.",
    inputSchema: projectCreate, outputSchema: genericOutput, annotations: mutate,
  }, async ({ workspace_id, ...body }) => result(() => api.operation(`/v1/workspaces/${encodeURIComponent(workspace_id)}/projects`, "POST", body)));
  server.registerTool("members.list", {
    description: "List active members in one authorized Workspace.",
    inputSchema: z.object({ workspace_id: workspaceId }), outputSchema: genericOutput, annotations: readOnly,
  }, async ({ workspace_id }) => result(() => api.operation(`/v1/workspaces/${encodeURIComponent(workspace_id)}/members`)));
  server.registerTool("invitations.create", {
    description: "Persist pending member invitations in one authorized Workspace.",
    inputSchema: z.object({ workspace_id: workspaceId, emails: z.array(z.email()).min(1).max(20) }),
    outputSchema: genericOutput, annotations: mutate,
  }, async ({ workspace_id, emails }) => result(() => api.operation(`/v1/workspaces/${encodeURIComponent(workspace_id)}/invitations`, "POST", { emails })));
  server.registerTool("groups.run", {
    description: "Dispatch an explicit frozen selection of 1–20 enabled Tests in one Group. Each child consumes a normal Run; not atomic. Reuse the request key and selection to reconcile an uncertain result; never blindly retry. Missing immutable Test-version proof prevents starting.",
    inputSchema: z.strictObject({project_id:projectId,group_id:groupId,request_key:z.string().regex(/^[A-Za-z0-9_.:-]{8,128}$/),selection:z.array(z.strictObject({test_id:testId,version})).min(1).max(20)}),
    outputSchema: genericOutput, annotations: {...mutate,idempotentHint:false},
  }, async (input) => result(() => runGroup(api,input)));
  server.registerTool("groups.list", {
    description: "List Test Groups for one authorized Project.",
    inputSchema: z.object({ project_id: projectId }), outputSchema: genericOutput, annotations: readOnly,
  }, async ({ project_id }) => result(() => api.operation(`/v1/projects/${encodeURIComponent(project_id)}/test-groups`)));
  server.registerTool("groups.create", {
    description: "Create a Test Group under one authorized Project.",
    inputSchema: groupFields.extend({ project_id: projectId }), outputSchema: genericOutput, annotations: mutate,
  }, async ({ project_id, ...body }) => result(() => api.operation(`/v1/projects/${encodeURIComponent(project_id)}/test-groups`, "POST", body)));
  server.registerTool("groups.get", {
    description: "Get one authorized Test Group.",
    inputSchema: z.object({ group_id: groupId }), outputSchema: genericOutput, annotations: readOnly,
  }, async ({ group_id }) => result(() => api.operation(`/v1/test-groups/${encodeURIComponent(group_id)}`)));
  server.registerTool("groups.update", {
    description: "Update one Test Group with optimistic version checking.",
    inputSchema: groupFields.extend({ group_id: groupId, version }), outputSchema: genericOutput, annotations: mutate,
  }, async ({ group_id, version: current, ...body }) => result(() => api.operation(`/v1/test-groups/${encodeURIComponent(group_id)}`, "PATCH", body, current)));
  server.registerTool("tests.list", {
    description: "List active Tests for one authorized Project.",
    inputSchema: z.object({ project_id: projectId }), outputSchema: genericOutput, annotations: readOnly,
  }, async ({ project_id }) => result(() => api.operation(`/v1/projects/${encodeURIComponent(project_id)}/tests`)));
  server.registerTool("tests.create", {
    description: "Create a durable Test and ordered steps in one authorized Project (prefer tests.update or pass upsert_by_name=true when iterating on an existing Test so you do not consume all 10 Free saved-Test slots on scratch drafts). For file uploads, use step type 'files' and name a built-in fixture (sample.pdf, sample.png, sample.csv, sample.json, or sample.txt) in instruction — no pre-upload needed. Optional platform is web, ios, android, desktop, or mac, and every plan accepts every value. Omit it to keep the platform implied by native_target (web when absent). ios, android, desktop, and mac require the matching native_target. Saving does not start a Run. Server validation errors are passed through.",
    inputSchema: saveTestFields.extend({
      project_id: projectId,
      source_test: sourceTest.optional(),
      upsert_by_name: z.boolean().optional().describe("When true, updates an existing active Test in this Project with the exact same name instead of creating a duplicate saved Test."),
    }),
    outputSchema: genericOutput,
    annotations: mutate,
  }, async ({ project_id, upsert_by_name, ...body }) => result(async () => {
    const findExistingByName = async () => {
      const listed = await api.operation(`/v1/projects/${encodeURIComponent(project_id)}/tests`);
      const items = Array.isArray(listed.tests) ? listed.tests : [];
      for (const item of items) {
        if (
          item &&
          typeof item === "object" &&
          typeof (item as { id?: unknown }).id === "string" &&
          typeof (item as { version?: unknown }).version === "number" &&
          typeof (item as { name?: unknown }).name === "string" &&
          (item as { name: string }).name.trim().toLowerCase() === body.name.trim().toLowerCase()
        ) {
          return item as { id: string; version: number };
        }
      }
      return undefined;
    };

    if (upsert_by_name) {
      const match = await findExistingByName();
      if (match) {
        const { source_test: _ignored, ...updateBody } = body;
        return api.operation(`/v1/tests/${encodeURIComponent(match.id)}`, "PUT", updateBody, match.version);
      }
    }

    try {
      return await api.operation(`/v1/projects/${encodeURIComponent(project_id)}/tests`, "POST", body);
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        const match = await findExistingByName().catch(() => undefined);
        if (match) {
          const { source_test: _ignored, ...updateBody } = body;
          return api.operation(`/v1/tests/${encodeURIComponent(match.id)}`, "PUT", updateBody, match.version);
        }
        throw new ApiError(
          error.status,
          error.code,
          `${error.message} Recovery: call tests.update on an existing Test ID (or pass upsert_by_name=true) instead of creating duplicate drafts, call tests.archive to free a slot, or upgrade at https://app.qa.army/billing.`,
        );
      }
      throw error;
    }
  }));
  server.registerTool("tests.get", {
    description: "Get one authorized Test with ordered steps.",
    inputSchema: z.object({ test_id: testId }), outputSchema: genericOutput, annotations: readOnly,
  }, async ({ test_id }) => result(() => api.operation(`/v1/tests/${encodeURIComponent(test_id)}`)));
  server.registerTool("tests.update", {
    description: "Replace one Test specification with optimistic version checking.",
    inputSchema: saveTestFields.extend({ test_id: testId, version }), outputSchema: genericOutput, annotations: mutate,
  }, async ({ test_id, version: current, ...body }) => result(() => api.operation(`/v1/tests/${encodeURIComponent(test_id)}`, "PUT", body, current)));
  server.registerTool("tests.archive", {
    description: "Archive one Test with optimistic version checking.",
    inputSchema: z.object({ test_id: testId, version }), outputSchema: genericOutput,
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
  }, async ({ test_id, version: current }) => result(() => api.operation(`/v1/tests/${encodeURIComponent(test_id)}`, "DELETE", undefined, current)));
  server.registerTool("tests.quarantine", {
    description: "Quarantine or restore a flaky saved Test without deleting it so flaky tests stop blocking PR checks while healing.",
    inputSchema: z.strictObject({
      test_id: testId,
      quarantine: z.boolean(),
      reason: z.string().max(500).nullable().optional(),
    }),
    outputSchema: genericOutput,
    annotations: mutate,
  }, async ({ test_id, ...body }) =>
    result(() => api.operation(`/v1/tests/${encodeURIComponent(test_id)}/quarantine`, "POST", body)));
  server.registerTool("tests.handoff_preview", {
    description: "Preview resolved or blocked 1-hop verified step reuse for a saved Test (zero Runs charged).",
    inputSchema: z.strictObject({
      test_id: testId,
      source_test_id: testId.optional(),
      mode: z.enum(["REUSED_EXISTING_STATE", "EXECUTED_SOURCE_PREFIX"]).optional(),
      force_replan: z.boolean().optional(),
      version: version.optional(),
    }),
    outputSchema: genericOutput,
    annotations: readOnly,
  }, async ({ test_id, version: expectedVersion, ...body }) =>
    result(() => api.operation(`/v1/tests/${encodeURIComponent(test_id)}/handoff-preview`, "POST", body, expectedVersion)));
  server.registerTool("tests.handoff_mappings", {
    description: "List persisted 1-hop step-handoff mappings for a consumer Test (zero Runs charged).",
    inputSchema: z.strictObject({ test_id: testId }),
    outputSchema: genericOutput,
    annotations: readOnly,
  }, async ({ test_id }) => result(() => api.operation(`/v1/tests/${encodeURIComponent(test_id)}/handoff-mappings`)));
  registerScreenGraphTools(server, api);
  server.registerTool("runs.list", {
    description: "List authorized Runs for one Test. Filter manual evidence or deployment/PR evidence with trigger; omit it for all Runs. Preserve the filter when paging.",
    inputSchema: z.strictObject({
      test_id: testId,
      before: z.string().min(1).optional(),
      limit: z.number().int().min(1).max(50).default(20),
      trigger: z.enum(["manual", "deploy"]).optional(),
    }),
    outputSchema: runList,
    annotations: readOnly,
  }, async ({ test_id, before, limit, trigger }) => result(() => {
    const search = new URLSearchParams({ test_id, limit: String(limit) });
    if (before !== undefined) search.set("before", before);
    if (trigger !== undefined) search.set("trigger", trigger);
    return api.list(search);
  }));
  server.registerTool(
    "runs.create",
    {
      description: "Create a READY QA.army Run by Test ID. Optional platform must be web, ios, android, desktop, or mac and must match the saved Test. Every plan accepts every platform. web starts the existing runner. ios, android, desktop, and mac return HTTP 503 code dependency_unavailable with the message platform runner not yet available, and are not queued. That error is passed through. Workspace, Project, Test Group, policy, and credentials are resolved server-side.",
      inputSchema: z.object({ test_id: testId, platform: executionPlatformField.optional() }),
      outputSchema: receipt,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ test_id, platform }) => result(() => api.create(test_id, platform)),
  );
  server.registerTool(
    "runs.get",
    {
      description: "Get the safe status and immutable-context receipt for one authorized QA.army Run.",
      inputSchema: z.object({ run_id: runId }),
      outputSchema: receipt,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async ({ run_id }) => result(() => api.get(run_id)),
  );
  server.registerTool("runs.start", {
    description: "Start one READY Run with server-bound isolated execution settings.",
    inputSchema: z.object({ run_id: runId }), outputSchema: receipt,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  }, async ({ run_id }) => result(() => api.start(run_id)));
  server.registerTool("runs.watch", {
    description: "Read normalized lifecycle events for one authorized Run after a cursor.",
    inputSchema: z.object({ run_id: runId, after_sequence: z.number().int().min(0).max(1_000_000_000).optional() }),
    outputSchema: runWatch, annotations: readOnly,
  }, async ({ run_id, after_sequence }) => result(() => api.watch(run_id, after_sequence)));
  server.registerTool("runs.evidence", {
    description: "List finalized evidence metadata for an authorized terminal Run. Returns stable IDs, hashes and sizes, never signed access URLs. An empty catalog does not establish a pass.",
    inputSchema: z.object({ run_id: runId }), outputSchema: genericOutput, annotations: readOnly,
  }, async ({ run_id }) => result(() => api.operation(`/v1/runs/${encodeURIComponent(run_id)}/evidence`)));
  server.registerTool("runs.cancel", {
    description: "Cancel one active Run and stop its isolated execution session.",
    inputSchema: z.object({ run_id: runId }), outputSchema: receipt,
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
  }, async ({ run_id }) => result(() => api.cancel(run_id)));

  server.registerTool("test_url", {
    description:
      "One-shot QA onboarding and execution for a web URL. Auto-selects or creates a Workspace and Web Project, runs an existing enabled Web Test (when no custom prompt is given) or starts onboarding Test generation, and polls within wait_ms (default 25000, max 45000) without timing out.",
    inputSchema: z.strictObject({
      url: z.url().max(2048).regex(/^https?:\/\//i, "Expected an http:// or https:// URL"),
      prompt: z.string().min(1).max(4000).optional(),
      workspace_id: workspaceId.optional(),
      project_id: projectId.optional(),
      wait_ms: z.number().int().min(0).max(45_000).optional(),
      request_key: requestKey.optional(),
    }),
    outputSchema: genericOutput,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  }, async ({ url, prompt, workspace_id, project_id, wait_ms, request_key }) =>
    result(async () => {
      const targetUrl = new URL(url.trim());
      if ((targetUrl.protocol !== "https:" && targetUrl.protocol !== "http:") || targetUrl.username || targetUrl.password) {
        throw new ApiError(400, "invalid_url", "Provide a valid http:// or https:// URL without embedded credentials.");
      }
      const cleanPrompt = prompt?.trim() ? prompt.trim() : undefined;
      const waitMs = Math.min(45_000, Math.max(0, wait_ms ?? 25_000));
      const deadline = Date.now() + waitMs;
      const subKey = (suffix: string): string | undefined =>
        request_key ? `${request_key}:${suffix}`.slice(0, 128) : undefined;

      let resolvedWorkspaceId = workspace_id;
      let workspaceSlug: string | undefined;
      if (!resolvedWorkspaceId) {
        const wsList = await api.operation("/v1/workspaces");
        const workspaces = Array.isArray(wsList.workspaces) ? wsList.workspaces : [];
        const active = workspaces.filter(
          (w): w is Record<string, unknown> =>
            Boolean(w) && typeof w === "object" && !Array.isArray(w) && (w as Record<string, unknown>).archived_at == null,
        );
        const chosen = active.find((w) => w.starred === true) ?? active[0];
        if (chosen && typeof chosen.id === "string") {
          resolvedWorkspaceId = chosen.id;
          if (typeof chosen.slug === "string") workspaceSlug = chosen.slug;
        } else {
          const host = targetUrl.hostname.replace(/^www\./i, "") || "web-app";
          const base = host.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "qa-app";
          const suffix = globalThis.crypto.randomUUID().replaceAll("-", "").slice(0, 6);
          const slug = `${base.slice(0, 38)}-${suffix}`.replace(/-{2,}/g, "-");
          const createdWs = await api.operation("/v1/workspaces", "POST", {
            display_name: "QA.army User",
            name: `${host} QA`.slice(0, 80),
            slug: slug.length >= 3 ? slug.slice(0, 48) : `qa-${suffix}`,
          }, undefined, subKey("ws"));
          const wsObj = createdWs.workspace as Record<string, unknown> | undefined;
          if (!wsObj || typeof wsObj.id !== "string") throw new Error("QA.army returned an invalid Workspace");
          resolvedWorkspaceId = wsObj.id;
          if (typeof wsObj.slug === "string") workspaceSlug = wsObj.slug;
        }
      }

      let resolvedProjectId = project_id;
      let projectDashboardUrl: string | undefined;
      if (resolvedProjectId) {
        const prjPayload = await api.operation(`/v1/projects/${encodeURIComponent(resolvedProjectId)}`);
        const prj = prjPayload.project as Record<string, unknown> | undefined;
        if (prj && typeof prj.workspace_id === "string") resolvedWorkspaceId = prj.workspace_id;
        if (prj && typeof prj.project_dashboard_url === "string") projectDashboardUrl = prj.project_dashboard_url;
      } else {
        const prjList = await api.operation(`/v1/workspaces/${encodeURIComponent(resolvedWorkspaceId)}/projects`);
        const projects = Array.isArray(prjList.projects) ? prjList.projects : [];
        const activeWeb = projects.filter(
          (p): p is Record<string, unknown> =>
            Boolean(p) && typeof p === "object" && !Array.isArray(p) &&
            (p as Record<string, unknown>).archived_at == null &&
            (p as Record<string, unknown>).type === "web",
        );
        const match = activeWeb.find((p) => {
          if (typeof p.target_label !== "string") return false;
          try { return new URL(p.target_label).origin === targetUrl.origin; } catch { return false; }
        });
        if (match && typeof match.id === "string") {
          resolvedProjectId = match.id;
          if (typeof match.project_dashboard_url === "string") projectDashboardUrl = match.project_dashboard_url;
        } else {
          const host = targetUrl.hostname.replace(/^www\./i, "") || "web-app";
          const createdPrj = await api.operation(`/v1/workspaces/${encodeURIComponent(resolvedWorkspaceId)}/projects`, "POST", {
            name: host.slice(0, 100),
            type: "web",
            target: { url: targetUrl.toString() },
          }, undefined, subKey("prj"));
          const prj = createdPrj.project as Record<string, unknown> | undefined;
          if (!prj || typeof prj.id !== "string") throw new Error("QA.army returned an invalid Project");
          resolvedProjectId = prj.id;
          if (typeof prj.project_dashboard_url === "string") projectDashboardUrl = prj.project_dashboard_url;
        }
      }

      const terminalStatuses = new Set(["PASSED", "FAILED", "ERROR", "CANCELLED"]);
      const runAndPoll = async (targetTestId: string) => {
        const createdRun = await api.create(targetTestId);
        let current = createdRun.status === "READY" ? await api.start(createdRun.id) : createdRun;
        while (!terminalStatuses.has(current.status) && Date.now() < deadline) {
          const stepMs = Math.min(2_000, Math.max(0, deadline - Date.now()));
          if (stepMs <= 0) break;
          await new Promise((r) => setTimeout(r, stepMs));
          current = await api.get(current.id);
        }
        return current;
      };

      if (!cleanPrompt) {
        const testsPayload = await api.operation(`/v1/projects/${encodeURIComponent(resolvedProjectId)}/tests`);
        const tests = Array.isArray(testsPayload.tests) ? testsPayload.tests : [];
        const runnable = tests.find(
          (t): t is Record<string, unknown> =>
            Boolean(t) && typeof t === "object" && !Array.isArray(t) &&
            (t as Record<string, unknown>).enabled === true &&
            (t as Record<string, unknown>).native_target == null &&
            (typeof (t as Record<string, unknown>).platform !== "string" || (t as Record<string, unknown>).platform === "web") &&
            typeof (t as Record<string, unknown>).id === "string",
        );
        if (runnable && typeof runnable.id === "string") {
          const run = await runAndPoll(runnable.id);
          return {
            mode: "existing_test_run",
            status: run.status,
            workspace_id: resolvedWorkspaceId,
            project_id: resolvedProjectId,
            test_id: runnable.id,
            run_id: run.id,
            run_url: run.run_url,
            run,
            next_step: terminalStatuses.has(run.status)
              ? `Always share run_url (${run.run_url}) directly with the user so they can open the Run page to inspect failures, screenshots, and replay (or call runs.evidence for artifact hashes).`
              : `Share run_url (${run.run_url}) with the user so they can watch live, and call runs.get with run_id to check completion.`,
          };
        }
      }

      let gen: Record<string, unknown>;
      try {
        const createdGen = await api.operation(
          `/v1/projects/${encodeURIComponent(resolvedProjectId)}/test-generations`,
          "POST",
          { brief: cleanPrompt ?? null },
          undefined,
          subKey("gen"),
        );
        const genObj = createdGen.test_generation as Record<string, unknown> | undefined;
        if (!genObj || typeof genObj.id !== "string") throw new Error("QA.army returned an invalid test generation");
        gen = genObj;
      } catch (err) {
        if (err instanceof ApiError && err.status === 403 && err.code === "internal_operation") {
          const createdTestPayload = await api.operation(
            `/v1/projects/${encodeURIComponent(resolvedProjectId)}/tests`,
            "POST",
            {
              name: (cleanPrompt ?? `Verify ${targetUrl.hostname.replace(/^www\./i, "")}`).slice(0, 100),
              enabled: true,
              allow_web_search: false,
              deep_thinking: false,
              steps: [
                { type: "act", instruction: `Open ${targetUrl.toString()}`, enabled: true },
                {
                  type: "assert",
                  instruction: cleanPrompt
                    ? `Verify ${cleanPrompt}`.slice(0, 1000)
                    : `Verify ${targetUrl.hostname} loads primary visible content without errors`,
                  enabled: true,
                },
              ],
            },
            undefined,
            subKey("tst"),
          );
          const tst = createdTestPayload.test as Record<string, unknown> | undefined;
          if (!tst || typeof tst.id !== "string") throw new Error("QA.army returned an invalid Test");
          const run = await runAndPoll(tst.id);
          return {
            mode: "starter_test_run",
            status: run.status,
            workspace_id: resolvedWorkspaceId,
            project_id: resolvedProjectId,
            test_id: tst.id,
            run_id: run.id,
            run_url: run.run_url,
            run,
            next_step: terminalStatuses.has(run.status)
              ? `Always share run_url (${run.run_url}) directly with the user so they can open the Run page to inspect failures, screenshots, and replay (or call runs.evidence for artifact hashes).`
              : `Starter Test created and Run is in progress. Share run_url (${run.run_url}) with the user and call runs.get with run_id for the final verdict.`,
          };
        }
        throw err;
      }

      const activeGenStates = new Set(["QUEUED", "DISCOVERING", "PLANNING", "VALIDATING"]);
      while (typeof gen.status === "string" && activeGenStates.has(gen.status) && Date.now() < deadline) {
        const stepMs = Math.min(2_000, Math.max(0, deadline - Date.now()));
        if (stepMs <= 0) break;
        await new Promise((r) => setTimeout(r, stepMs));
        const polled = await api.operation(`/v1/test-generations/${encodeURIComponent(String(gen.id))}`);
        const polledGen = polled.test_generation as Record<string, unknown> | undefined;
        if (polledGen) gen = polledGen;
      }

      const generationId = String(gen.id);
      const slugFromDashboard = projectDashboardUrl
        ? /^\/dashboard\/([^/]+)\/projects\//.exec(new URL(projectDashboardUrl).pathname)?.[1]
        : undefined;
      const resolvedSlug = workspaceSlug ?? slugFromDashboard;
      const liveWatchUrl = resolvedSlug
        ? `https://app.qa.army/dashboard/${encodeURIComponent(resolvedSlug)}/projects/${encodeURIComponent(resolvedProjectId)}/preparations/${encodeURIComponent(generationId)}`
        : "https://app.qa.army/dashboard";

      if (gen.status === "FAILED") {
        throw new ApiError(422, "test_generation_failed", typeof gen.error_code === "string" ? gen.error_code : "Test generation failed.");
      }
      if (gen.status === "READY" && typeof gen.test_id === "string") {
        const run = await runAndPoll(gen.test_id);
        return {
          mode: "generated_test_run",
          status: run.status,
          workspace_id: resolvedWorkspaceId,
          project_id: resolvedProjectId,
          generation_id: generationId,
          ...(typeof gen.explore_run_id === "string" ? { explore_run_id: gen.explore_run_id } : {}),
          test_id: gen.test_id,
          run_id: run.id,
          run_url: run.run_url,
          run,
          live_watch_url: liveWatchUrl,
          ...(gen.recon_summary && typeof gen.recon_summary === "object" ? { recon_summary: gen.recon_summary } : {}),
          next_step: terminalStatuses.has(run.status)
            ? `Always share run_url (${run.run_url}) directly with the user so they can open the Run page to inspect failures, screenshots, and replay (or call runs.evidence for artifact hashes).`
            : `Starter Test generated and Run is in progress. Share run_url (${run.run_url}) with the user and call runs.get with run_id for the final verdict.`,
        };
      }

      return {
        mode: "onboarding_generation",
        status: typeof gen.status === "string" ? gen.status : "QUEUED",
        workspace_id: resolvedWorkspaceId,
        project_id: resolvedProjectId,
        generation_id: generationId,
        explore_run_id: typeof gen.explore_run_id === "string" ? gen.explore_run_id : null,
        recon_summary: gen.recon_summary ?? null,
        live_watch_url: liveWatchUrl,
        next_step:
          "Onboarding browser exploration is running. Open live_watch_url to watch live, or call test_url again with the same url and project_id once generation completes.",
      };
    }),
  );

  // Manufact / mcp-use MCP App cards (P1): free-tier check + 1-click claim & Integrations connect cards
  server.registerResource(
    "qa-army-free-tier-card",
    FREE_TIER_CARD_URI,
    { title: "QA.army Free Tier Allowance Card", mimeType: MCP_APP_MIME_TYPE },
    async () => ({
      contents: [{
        uri: FREE_TIER_CARD_URI,
        mimeType: MCP_APP_MIME_TYPE,
        text: renderMcpAppCardHtml({
          title: "QA.army Free ($0 · 10 Tests · 100 Cloud Runs/mo)",
          body: "Free is $0 with 10 saved Tests and 100 Cloud Runs/mo (renews monthly). Web, mobile, desktop, and Mac testing are included on every plan. Get started or Upgrade for a paid plan.",
          ctaLabel: "Get started",
          ctaHref: "https://app.qa.army/dashboard",
        }),
      }],
    }),
  );
  server.registerResource(
    "qa-army-claim-card",
    CLAIM_CARD_URI,
    { title: "QA.army 1-Click Agent Claim Card", mimeType: MCP_APP_MIME_TYPE },
    async () => ({
      contents: [{
        uri: CLAIM_CARD_URI,
        mimeType: MCP_APP_MIME_TYPE,
        text: renderMcpAppCardHtml({
          title: "1-Click QA.army Agent Claim",
          body: "Open the claim URL on app.qa.army to approve this coding agent session and bind it to your Workspace.",
          ctaLabel: "Approve Agent Claim",
          ctaHref: "https://app.qa.army/auth/agent/claim",
        }),
      }],
    }),
  );
  server.registerResource(
    "qa-army-integrations-connect-card",
    INTEGRATIONS_CONNECT_CARD_URI,
    { title: "QA.army Optional BYOK & Integrations Card", mimeType: MCP_APP_MIME_TYPE },
    async () => ({
      contents: [{
        uri: INTEGRATIONS_CONNECT_CARD_URI,
        mimeType: MCP_APP_MIME_TYPE,
        text: renderMcpAppCardHtml({
          title: "Connect Integrations & Optional BYOK",
          body: "Connect GitHub, Vercel, or optional BYOK keys in your Project Integrations handoff tab using the KMS-encrypted vault. Direct vault entry runs without a recorded browser session; during an active Run, pause capture explicitly in Live View before entering secrets.",
          ctaLabel: "Open Integrations",
          ctaHref: "https://app.qa.army/dashboard",
        }),
      }],
    }),
  );

  server.registerTool("billing.free_tier_check", {
    description: "Check remaining Free allowance ($0, 10 saved Tests, 100 Cloud Runs/mo, renews monthly, 2 managed concurrent, uncapped BYOK, 30-day retention). Web, mobile, desktop, and Mac testing are included on every plan. Paid plans use Upgrade or Get started.",
    inputSchema: z.strictObject({ workspace_id: workspaceId }),
    outputSchema: genericOutput,
    annotations: readOnly,
    _meta: { ui: { resourceUri: FREE_TIER_CARD_URI } },
  }, async ({ workspace_id }) => result(async () => {
    const dashboard = await api.operation(`/v1/workspaces/${encodeURIComponent(workspace_id)}`);
    return buildFreeTierCard(workspace_id, dashboard);
  }));

  server.registerTool("auth.claim_card", {
    description: "Render a 1-click claim MCP App card for an https://app.qa.army/auth/agent/claim URL and user verification code.",
    inputSchema: z.strictObject({
      claim_url: z.url(),
      user_code: z.string().min(4).max(32),
      expires_at: z.string().optional(),
    }),
    outputSchema: genericOutput,
    annotations: readOnly,
    _meta: { ui: { resourceUri: CLAIM_CARD_URI } },
  }, async ({ claim_url, user_code, expires_at }) => result(async () =>
    buildClaimCard({ claimUrl: claim_url, userCode: user_code, ...(expires_at ? { expiresAt: expires_at } : {}) }),
  ));

  server.registerTool("integrations.connect_card", {
    description: "Render a 1-click Integrations & optional BYOK connect MCP App card deep-linking to the Project Integrations handoff tab with KMS-encrypted vault and explicit active-Run capture-pause controls.",
    inputSchema: z.strictObject({
      project_id: projectId,
      workspace_slug: z.string().min(1).max(80).optional(),
      provider: z.string().min(1).max(60).optional(),
    }),
    outputSchema: genericOutput,
    annotations: readOnly,
    _meta: { ui: { resourceUri: INTEGRATIONS_CONNECT_CARD_URI } },
  }, async ({ project_id, workspace_slug, provider }) => result(async () =>
    buildIntegrationsConnectCard({
      projectId: project_id,
      ...(workspace_slug ? { workspaceSlug: workspace_slug } : {}),
      ...(provider ? { provider } : {}),
    }),
  ));

  const personaId = z.string().regex(/^per_[a-f0-9]{32}$/);
  server.registerTool("signals.send", {
    description: "Send a natural-language production error, telemetry anomaly, or alert signal into ScoutCoordinatorWorkflow -> RunScoutWorkflow for autonomous reproduction.",
    inputSchema: z.strictObject({
      project_id: projectId,
      message: z.string().min(1).max(4000),
      persona_id: personaId.optional(),
      source: z.string().min(1).max(120).optional(),
      request_key: requestKey.optional(),
    }),
    outputSchema: genericOutput,
    annotations: mutate,
  }, async ({ project_id, message, persona_id, source, request_key }) => result(() => api.operation(
    `/v1/projects/${encodeURIComponent(project_id)}/signals`,
    "POST",
    {
      message,
      ...(persona_id ? { persona_id } : {}),
      ...(source ? { source } : {}),
    },
    undefined,
    request_key,
  )));
  server.registerTool("signals.list", {
    description: "List live QA signals submitted for an authorized Project.",
    inputSchema: z.strictObject({ project_id: projectId }),
    outputSchema: genericOutput,
    annotations: readOnly,
  }, async ({ project_id }) => result(() => api.operation(`/v1/projects/${encodeURIComponent(project_id)}/signals`)));

  const bugRef = z.string().regex(/^(?:bug_[a-f0-9]{32}|[A-Z0-9]{2,8}-[1-9][0-9]*)$/).describe("Bug ID (bug_<hex32>) or project key (e.g. QAW-12).");
  server.registerTool("bugs.list", {
    description: "List deduplicated Project bugs (functional assertions, latency/INP regressions, memory growth, HTTP 5xx, uncaught exceptions), Priority Intelligence, and bug/execution settings.",
    inputSchema: z.strictObject({
      project_id: projectId,
      state_group: z.enum(["TRIAGE", "OPEN", "FIXING", "DRAFT_PR", "VERIFYING", "RESOLVED", "IGNORED"]).optional(),
      category: z.enum(["FUNCTIONAL", "LATENCY_CPU", "MEMORY", "CONSOLE_5XX"]).optional(),
      severity: z.enum(["P0", "P1", "P2", "P3"]).optional(),
      run_id: runId.optional(),
    }),
    outputSchema: genericOutput,
    annotations: readOnly,
  }, async ({ project_id, state_group, category, severity, run_id }) => result(() => {
    const qs = new URLSearchParams();
    if (state_group) qs.set("stateGroup", state_group);
    if (category) qs.set("category", category);
    if (severity) qs.set("severity", severity);
    if (run_id) qs.set("run_id", run_id);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return api.operation(`/v1/projects/${encodeURIComponent(project_id)}/bugs${suffix}`);
  }));

  server.registerTool("bugs.get", {
    description: "Read a single Project bug with Priority Intelligence, runReviewUrl, full performance/memory telemetry, captured log lines, and occurrences.",
    inputSchema: z.strictObject({
      project_id: projectId,
      bug_id: bugRef,
    }),
    outputSchema: genericOutput,
    annotations: readOnly,
  }, async ({ project_id, bug_id }) => result(() =>
    api.operation(`/v1/projects/${encodeURIComponent(project_id)}/bugs/${encodeURIComponent(bug_id)}`),
  ));

  server.registerTool("bugs.triage", {
    description: "Transition a Project bug across workflow lanes (accept, ignore, snooze, mark_duplicate, resolve, reopen, intentional) or update severity (calibrating route Priority Intelligence).",
    inputSchema: z.strictObject({
      project_id: projectId,
      bug_id: bugRef,
      action: z.enum(["accept", "ignore", "snooze", "mark_duplicate", "resolve", "reopen", "intentional"]),
      severity: z.enum(["P0", "P1", "P2", "P3"]).optional(),
      snoozed_until: z.string().optional(),
      duplicate_of_bug_id: z.string().regex(/^bug_[a-f0-9]{32}$/).optional(),
    }),
    outputSchema: genericOutput,
    annotations: mutate,
  }, async ({ project_id, bug_id, action, severity, snoozed_until, duplicate_of_bug_id }) => result(() =>
    api.operation(
      `/v1/projects/${encodeURIComponent(project_id)}/bugs/${encodeURIComponent(bug_id)}`,
      "PATCH",
      {
        action,
        ...(severity ? { severity } : {}),
        ...(snoozed_until ? { snoozedUntil: snoozed_until } : {}),
        ...(duplicate_of_bug_id ? { duplicateOfBugId: duplicate_of_bug_id } : {}),
      },
    ),
  ));

  server.registerTool("bugs.reprioritize", {
    description: "Recompute or override dynamic Bug Priority Intelligence across user_action, user_context (kept Rules, critical UserJourneys, PR blockers), and usage_context (PostHog signals, ScreenGraph volume, occurrences, regressions).",
    inputSchema: z.strictObject({
      project_id: projectId,
      bug_id: bugRef,
      severity: z.enum(["P0", "P1", "P2", "P3"]).optional(),
      confirmed: z.boolean().optional(),
      fix_requested: z.boolean().optional(),
    }),
    outputSchema: genericOutput,
    annotations: mutate,
  }, async ({ project_id, bug_id, ...body }) => result(() =>
    api.operation(
      `/v1/projects/${encodeURIComponent(project_id)}/bugs/${encodeURIComponent(bug_id)}/reprioritize`,
      "POST",
      body,
    ),
  ));

  server.registerTool("next_actions.get", {
    description: "Read the #1 recommended Next action (active Run unblocker first, then 100%-confirmed failed Run bug, else top DecisionModel-ranked To-do), top ranked action items, Get Started progress, and composer prompts.",
    inputSchema: z.strictObject({
      project_id: projectId,
      limit: z.number().int().min(1).max(8).optional(),
    }),
    outputSchema: genericOutput,
    annotations: readOnly,
  }, async ({ project_id, limit }) => result(() => {
    const suffix = limit !== undefined ? `?limit=${limit}` : "";
    return api.operation(`/v1/projects/${encodeURIComponent(project_id)}/next-actions${suffix}`);
  }));

  server.registerTool("next_actions.act", {
    description: "Act on any Run unblocker, confirmed Run bug, Memory confirmation (keep, bug, not_true), flaky Test quarantine, or Product To-do over the canonical underlying record.",
    inputSchema: z.strictObject({
      project_id: projectId,
      item_id: z.string().regex(/^[A-Za-z0-9._:-]{3,120}$/),
      action: z.string().min(1).max(64),
      revision: z.number().int().positive().optional(),
      value_handle: z.string().min(1).max(200).optional(),
      severity: z.enum(["P0", "P1", "P2", "P3"]).optional(),
      reason: z.string().max(500).nullable().optional(),
      request_key: requestKey.optional(),
    }),
    outputSchema: genericOutput,
    annotations: mutate,
  }, async ({ project_id, item_id, request_key, ...body }) => result(() =>
    api.operation(
      `/v1/projects/${encodeURIComponent(project_id)}/next-actions/${encodeURIComponent(item_id)}/act`,
      "POST",
      body,
      undefined,
      request_key,
    ),
  ));

  server.registerTool("next_actions.catalog", {
    description: "Read the complete 84-item typed user action catalog (24 Run unblockers + 60 Product To-dos across 9 domains) and active Project action_type_ids.",
    inputSchema: z.strictObject({ project_id: projectId }),
    outputSchema: genericOutput,
    annotations: readOnly,
  }, async ({ project_id }) => result(() =>
    api.operation(`/v1/projects/${encodeURIComponent(project_id)}/action-catalog`),
  ));

  server.registerTool("unblockers.list", {
    description: "List active Run unblockers (strictly separate from Product To-dos) across blocked Sub-steps, Project Home, and Chat.",
    inputSchema: z.strictObject({
      project_id: projectId,
      run_id: runId.optional(),
      include_resolved: z.boolean().optional(),
    }),
    outputSchema: genericOutput,
    annotations: readOnly,
  }, async ({ project_id, run_id, include_resolved }) => result(() => {
    const qs = new URLSearchParams();
    if (run_id) qs.set("run_id", run_id);
    if (include_resolved) qs.set("include_resolved", "true");
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return api.operation(`/v1/projects/${encodeURIComponent(project_id)}/unblockers${suffix}`);
  }));

  server.registerTool("unblockers.resolve", {
    description: "Resolve or dismiss a Run unblocker once across Sub-step, Home, and Chat. Pass transient credentials or OTPs only as an opaque value_handle, never raw secret text.",
    inputSchema: z.strictObject({
      project_id: projectId,
      unblocker_id: z.string().regex(/^ubl_[a-f0-9]{32}$/),
      action: z.string().min(1).max(64).optional(),
      value_handle: z.string().min(1).max(200).optional(),
    }),
    outputSchema: genericOutput,
    annotations: mutate,
  }, async ({ project_id, unblocker_id, ...body }) => result(() =>
    api.operation(
      `/v1/projects/${encodeURIComponent(project_id)}/unblockers/${encodeURIComponent(unblocker_id)}/resolve`,
      "POST",
      body,
    ),
  ));

  server.registerTool("bugs.fix", {
    description: "Launch a Temporal DraftFixPrWorkflow for a Project bug (targeting either PR_HEAD or DEFAULT_BRANCH). Returns fixJobId, workflowId, and WORKFLOW_STARTED immediately.",
    inputSchema: z.strictObject({
      project_id: projectId,
      bug_id: bugRef,
      request_key: requestKey,
      target_mode: z.enum(["PR_HEAD", "DEFAULT_BRANCH"]).optional(),
    }),
    outputSchema: genericOutput,
    annotations: mutate,
  }, async ({ project_id, bug_id, request_key, target_mode }) => result(() =>
    api.operation(
      `/v1/projects/${encodeURIComponent(project_id)}/bugs/${encodeURIComponent(bug_id)}/fix`,
      "POST",
      target_mode ? { targetMode: target_mode } : {},
      undefined,
      request_key,
    ),
  ));

  server.registerTool("bugs.settings", {
    description: "Configure per-Project bug and execution behavior: continueOnAssertionFailure (soft checkpoints, default false) and autoFixP0P1PrRegressions (default false).",
    inputSchema: z.strictObject({
      project_id: projectId,
      continue_on_assertion_failure: z.boolean(),
      auto_fix_p0_p1_pr_regressions: z.boolean(),
    }),
    outputSchema: genericOutput,
    annotations: mutate,
  }, async ({ project_id, continue_on_assertion_failure, auto_fix_p0_p1_pr_regressions }) => result(() =>
    api.operation(
      `/v1/projects/${encodeURIComponent(project_id)}/settings/bugs`,
      "PATCH",
      {
        continueOnAssertionFailure: continue_on_assertion_failure,
        autoFixP0P1PrRegressions: auto_fix_p0_p1_pr_regressions,
      },
    ),
  ));

  return server;
}

async function result(work: () => Promise<unknown>) {
  try {
    const run = await work();
    return {
      content: [{ type: "text" as const, text: JSON.stringify(run) }],
      structuredContent: run as Record<string, unknown>,
      ...(run && typeof run === "object" && "status" in run && run.status === "INCOMPLETE" ? {isError:true} : {}),
    };
  } catch (error) {
    return { content: [{ type: "text" as const, text: error instanceof ApiError ? error.message : "QA.army could not complete the request." }], isError: true };
  }
}

const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true } as const;
const mutate = { readOnlyHint: false, destructiveHint: false, idempotentHint: false } as const;
