import manifest from "#manifest" with { type: "json" };
import type { ApiAccessTokenProvider } from "./cli-auth/agent-access-token.js";
import { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { journeyComposition } from "./journey.js";
import { projectRunBatch } from "./run-batch.js";
import { runGroup } from "./group-run.js";
import { VenkatApi, ApiError } from "./api.js";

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
  journey: journeyComposition.optional(),
  test_version: z.number().int().positive().nullable().optional(),
  context_hash: z.string(), resolved_at: z.string(), cancellation_requested_at: z.string().nullable(),
  completed_at: z.string().nullable(), outcome_summary: z.string().nullable(),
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
const actVerification = z.strictObject({
  expectation: z.string().trim().min(1).max(1000),
  timeout_ms: z.number().int().min(1000).max(120000).optional(),
  checks: z.array(z.strictObject({ query: z.string().trim().min(1).max(500), equals: z.union([z.string().max(500), z.number(), z.boolean()]) })).max(8).optional(),
}).describe("ACT's expected product outcome. Omit to infer and freeze it before execution. Dispatch alone cannot pass ACT.");
const step = z.object({
  type: z.enum(["act", "assert", "login", "files", "screenshot", "javascript", "microphone"]),
  instruction: z.string().min(1).max(10_000), enabled: z.boolean(),
  verification: actVerification.optional(),
  account_id: z.string().regex(/^tac_[a-f0-9]{32}$/).nullable().optional(),
}).refine(s => !s.verification || s.type === "act", "Only ACT accepts verification; explicit Verify and Screenshot remain separate steps");
const testFields = z.object({
  name: z.string().min(1).max(100), description: z.string().max(1000).nullable(),
  group_id: groupId.nullable(), enabled: z.boolean(), allow_web_search: z.boolean(),
  deep_thinking: z.boolean(), location_override: z.string().max(100).nullable(),
  viewport: z.object({ width: z.number().int().min(320).max(3840), height: z.number().int().min(320).max(2160) }).nullable(),
  device_name: z.string().max(100).nullable(), steps: z.array(step).min(1).max(50),
  execution_runtime: z.enum(["e2e"]).nullable().optional()
    .describe("Per-Test runtime for manual and scheduled Web Runs: \"e2e\" runs the saved steps with e2e (e2e.com); null restores the default. PR and deployment Runs always use the default. Omit to keep the current value."),
  journey: journeyComposition.nullable().optional(),
});

export interface VenkatMcpOptions {
  readonly baseUrl: string;
  readonly accessToken: string | ApiAccessTokenProvider;
  readonly request?: typeof fetch;
}

export function createVenkatMcpServer(options: VenkatMcpOptions) {
  const api = new VenkatApi(options.baseUrl, options.accessToken, options.request);
  const server = new McpServer(
    { name: "venkat", version: manifest.version },
    { instructions: "Manage QA.army through server-authorized REST operations. Never infer or submit Workspace scope." },
  );
  const verificationId=z.string().regex(/^prv_[a-f0-9]{32}$/),integrationId=z.string().regex(/^int_[a-f0-9]{32}$/);
  const requestKey=z.string().regex(/^[A-Za-z0-9_.:-]{8,128}$/).describe("Reuse this key only when retrying the same request after an uncertain response.");
  const batchId = z.string().regex(/^bat_[a-f0-9]{32}$/);
  const memberId = z.string().regex(/^btm_[a-f0-9]{32}$/);
  const batchScope = z.strictObject({ project_id: projectId, batch_id: batchId });
  const batchOutput = z.object({ batch: z.object({
    id: batchId, workspace_id: workspaceId, project_id: projectId, test_group_id: groupId.nullable(),
    status: z.enum(["PENDING", "RUNNING", "COMPLETED", "CANCELLED"]), created_at: z.string(),
    cancellation_requested_at: z.string().nullable(),
    members: z.array(z.object({
      id: memberId, test_id: testId, test_version: version, test_name: z.string(), test_group_id: groupId.nullable(),
      attempt_number: version, retry_of_member_id: memberId.nullable(), run_id: runId.nullable(),
      admission_status: z.enum(["PENDING", "ADMITTED", "REJECTED", "CANCELLED"]),
      queue_state: z.enum(["WAITING", "DISPATCH_PENDING", "CLAIMED", "TERMINAL"]).nullable(),
      ledger_state: z.enum(["RESERVED", "CONSUMED", "RELEASED"]).nullable(),
      run_status: receipt.shape.status.nullable(), reason: z.string().nullable(),
    })),
  }) });
  server.registerTool("run_batches.create", {
    description: "Start all enabled saved Tests in a Project or selected Test Group. The server freezes their revisions. This action may consume Runs. Reuse the request key only for the same selection and intent.",
    inputSchema: z.strictObject({ project_id: projectId, test_group_id: groupId.optional(), request_key: requestKey }),
    outputSchema: batchOutput, annotations: mutate,
  }, async ({project_id, test_group_id, request_key}) => result(() => projectRunBatch(api,
    { action: "create", projectId: project_id, key: request_key, ...(test_group_id ? { groupId: test_group_id } : {}) })));
  server.registerTool("run_batches.get", {
    description: "Recover the same batch, member attempts, Run IDs and their current verdicts. A completed batch may contain failures.",
    inputSchema: batchScope, outputSchema: batchOutput, annotations: readOnly,
  }, async ({project_id, batch_id}) => result(() => projectRunBatch(api,
    { action: "get", projectId: project_id, batchId: batch_id })));
  server.registerTool("run_batches.cancel", {
    description: "Request cancellation for the batch and keep all member outcomes and evidence.",
    inputSchema: batchScope.extend({ request_key: requestKey }), outputSchema: batchOutput, annotations: mutate,
  }, async ({project_id, batch_id, request_key}) => result(() => projectRunBatch(api,
    { action: "cancel", projectId: project_id, batchId: batch_id, key: request_key })));
  server.registerTool("run_batches.retry", {
    description: "Request a new attempt for one eligible member. This may consume a Run. The original attempt and its evidence remain available.",
    inputSchema: batchScope.extend({ member_id: memberId, request_key: requestKey }), outputSchema: batchOutput, annotations: mutate,
  }, async ({project_id, batch_id, member_id, request_key}) => result(() => projectRunBatch(api,
    { action: "retry", projectId: project_id, batchId: batch_id, memberId: member_id, key: request_key })));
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
    description: "Reserve immutable original native build bytes. Use a profile API key or user token; agent setup credentials are denied. PUT the file to the returned short-lived URL using only its supplied headers, then complete registration. A registered file does not prove native execution.",
    inputSchema: z.object({ project_id: projectId, request_key: z.string().regex(/^[A-Za-z0-9_.:-]{8,128}$/),
      filename: z.string().min(1).max(255), platform: z.enum(["ios", "android"]), size: z.number().int().min(1).max(536870912),
      sha256: z.string().regex(/^[a-f0-9]{64}$/) }).strict(), outputSchema: genericOutput, annotations: mutate,
  }, async ({ project_id, request_key, ...body }) => result(() => api.operation(`/v1/projects/${project_id}/builds`, "POST", body, undefined, request_key)));
  server.registerTool("builds.complete", {
    description: "Idempotently verify uploaded bytes and freeze their checksum, size and storage version. Provider build IDs and storage keys are not accepted.",
    inputSchema: z.object({ build_id: z.string().regex(/^nbd_[a-f0-9]{32}$/) }).strict(), outputSchema: genericOutput, annotations: mutate,
  }, async ({ build_id }) => result(() => api.operation(`/v1/builds/${build_id}/complete`, "POST", {})));
  const memoryFields=z.object({title:z.string().min(1).max(150),content:z.string().min(1).max(10000),category:z.enum(['PRODUCT_BEHAVIOR','NAVIGATION','TEST_INSIGHT','PROJECT_GUIDANCE']).optional(),kind:z.enum(['REQUIREMENT','OBSERVATION','INFERENCE','GUIDANCE']).optional(),importance:z.enum(['HIGH','MEDIUM','LOW']).optional(),scope:z.enum(['WORKSPACE','PROJECT','TEST_GROUP']).optional(),test_group_id:groupId.nullable().optional(),target_origin:z.url().nullable().optional()});
  server.registerTool('memories.questions',{description:'Read or initialize a stable UTC daily set of three context-grounded Project questions. No questions are repeated to fill an exhausted set.',inputSchema:z.strictObject({project_id:projectId,day:z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional()}),outputSchema:genericOutput,annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true}},async({project_id,day})=>result(()=>api.operation(`/v1/projects/${project_id}/memory/clarifications${day?'/'+day:''}`)));
  server.registerTool('memories.answer',{description:'Answer, skip or correct a daily question with the expected answer revision (initially zero). Every answer becomes declared-intent knowledge requiring owner review, never observed evidence.',inputSchema:z.strictObject({project_id:projectId,day:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),question_id:z.string().regex(/^mq_[a-f0-9]{32}$/),revision:z.number().int().nonnegative(),choice:z.number().int().min(0).max(2).nullable(),skipped:z.boolean(),elaboration:z.string().max(2000).optional()}).refine(v=>v.skipped?v.choice===null:v.choice!==null,'Choose one of three answers or skip'),outputSchema:genericOutput,annotations:mutate},async({project_id,...body})=>result(()=>api.operation(`/v1/projects/${project_id}/memory/clarifications`,'POST',body)));
  const memoryId=z.string().regex(/^mem_[a-f0-9]{32}$/);
  for(const operation of ['list','graph','summary'] as const)server.registerTool(`memories.${operation}`,{description:`Read Project memory ${operation}.`,inputSchema:z.object({project_id:projectId}),outputSchema:genericOutput,annotations:readOnly},async({project_id})=>result(()=>api.operation(`/v1/projects/${project_id}/memory${operation==='list'?'':'/'+operation}`)));
  server.registerTool('memories.create',{description:'Add product context; members create proposals and owners approve publication.',inputSchema:memoryFields.extend({project_id:projectId}),outputSchema:genericOutput,annotations:mutate},async({project_id,...body})=>result(()=>api.operation(`/v1/projects/${project_id}/memory`,'POST',body)));
  server.registerTool('memories.update',{description:'Correct memory with revision checking. Owner only.',inputSchema:memoryFields.extend({project_id:projectId,memory_id:memoryId,revision:version}),outputSchema:genericOutput,annotations:mutate},async({project_id,memory_id,...body})=>result(()=>api.operation(`/v1/projects/${project_id}/memory/${memory_id}`,'PATCH',body)));
  server.registerTool('memories.decide',{description:'Approve, reject or archive memory. Owner only.',inputSchema:z.object({project_id:projectId,memory_id:memoryId,revision:version,decision:z.enum(['APPROVED','REJECTED','ARCHIVED'])}),outputSchema:genericOutput,annotations:mutate},async({project_id,memory_id,...body})=>result(()=>api.operation(`/v1/projects/${project_id}/memory/${memory_id}`,'POST',body)));
  server.registerTool('memories.settings',{description:'Set automatic publication of verified observations. Inferences and conflicts require review. Owner only.',inputSchema:z.object({project_id:projectId,auto_learn:z.boolean()}),outputSchema:genericOutput,annotations:mutate},async({project_id,...body})=>result(()=>api.operation(`/v1/projects/${project_id}/memory/settings`,'PATCH',body)));
  server.registerTool('memories.import',{description:'Extract review-required proposals from pasted specifications.',inputSchema:z.object({project_id:projectId,title:z.string().min(1).max(150),text:z.string().min(1).max(100000)}),outputSchema:genericOutput,annotations:mutate},async({project_id,...body})=>result(()=>api.operation(`/v1/projects/${project_id}/memory/imports`,'POST',body)));
  server.registerTool('memories.history',{description:'Queue review-required proposals from recent historical Runs.',inputSchema:z.object({project_id:projectId}),outputSchema:genericOutput,annotations:mutate},async({project_id})=>result(()=>api.operation(`/v1/projects/${project_id}/memory/history`,'POST',{})));
  server.registerTool('memories.clear',{description:'Archive this Project memory and disable automatic updates. Historical Run snapshots remain.',inputSchema:z.object({project_id:projectId}),outputSchema:genericOutput,annotations:{readOnlyHint:false,destructiveHint:true,idempotentHint:true}},async({project_id})=>result(()=>api.operation(`/v1/projects/${project_id}/memory`,'DELETE')));
  server.registerTool("workspaces.list", {
    description: "List every Workspace authorized for the current QA.army account.",
    inputSchema: z.object({}), outputSchema: genericOutput,
    annotations: readOnly,
  }, async () => result(() => api.operation("/v1/workspaces")));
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
    description: "Persist pending member invitations in one authorized Workspace. Delivery remains DOGFOOD-PENDING.",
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
    description: "Create a durable Test and ordered steps in one authorized Project.",
    inputSchema: testFields.extend({ project_id: projectId }), outputSchema: genericOutput, annotations: mutate,
  }, async ({ project_id, ...body }) => result(() => api.operation(`/v1/projects/${encodeURIComponent(project_id)}/tests`, "POST", body)));
  server.registerTool("tests.get", {
    description: "Get one authorized Test with ordered steps.",
    inputSchema: z.object({ test_id: testId }), outputSchema: genericOutput, annotations: readOnly,
  }, async ({ test_id }) => result(() => api.operation(`/v1/tests/${encodeURIComponent(test_id)}`)));
  server.registerTool("tests.update", {
    description: "Replace one Test specification with optimistic version checking.",
    inputSchema: testFields.extend({ test_id: testId, version }), outputSchema: genericOutput, annotations: mutate,
  }, async ({ test_id, version: current, ...body }) => result(() => api.operation(`/v1/tests/${encodeURIComponent(test_id)}`, "PUT", body, current)));
  server.registerTool("tests.archive", {
    description: "Archive one Test with optimistic version checking.",
    inputSchema: z.object({ test_id: testId, version }), outputSchema: genericOutput,
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
  }, async ({ test_id, version: current }) => result(() => api.operation(`/v1/tests/${encodeURIComponent(test_id)}`, "DELETE", undefined, current)));
  server.registerTool("runs.list", {
    description: "List authorized Runs for one Test. Filter manual evidence or deployment/PR evidence with trigger; omit it for all Runs. Preserve the filter when paging.",
    inputSchema: z.strictObject({
      test_id: testId,
      before: z.string().min(1).optional(),
      limit: z.number().int().min(1).max(50).default(20),
      trigger: z.enum(["manual", "deploy"]).optional(),
    }),
    outputSchema: genericOutput,
    annotations: readOnly,
  }, async ({ test_id, before, limit, trigger }) => result(async () => {
    const search = new URLSearchParams({ test_id, limit: String(limit) });
    if (before !== undefined) search.set("before", before);
    if (trigger !== undefined) search.set("trigger", trigger);
    const page = await api.operation(`/v1/runs?${search.toString()}`);
    if (trigger !== undefined && (!Array.isArray(page.runs) || page.runs.some((run: unknown) =>
      !run || typeof run !== "object" || !("trigger" in run) || run.trigger !== trigger))) {
      throw new Error("QA.army returned Run evidence that does not match the requested trigger");
    }
    return page;
  }));
  server.registerTool(
    "runs.create",
    {
      description: "Create a READY QA.army Run by Test ID. Workspace, Project, Test Group, policy, and credentials are resolved server-side.",
      inputSchema: z.object({ test_id: testId }),
      outputSchema: receipt,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ test_id }) => result(() => api.create(test_id)),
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
    inputSchema: z.object({ run_id: runId, after_sequence: z.number().int().min(0).max(10000).optional() }),
    outputSchema: genericOutput, annotations: readOnly,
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
