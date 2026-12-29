import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createVenkatMcpServer } from "../src/server.js";

const open: Array<{ close(): Promise<void> }> = [];
afterEach(async () => { await Promise.all(open.splice(0).map((item) => item.close())); });

describe("QA.army MCP Run parity", () => {
  it("exposes daily questions and validates explicit answer choices without tenant authority",async()=>{
    const request=vi.fn<typeof fetch>(async()=>new Response(JSON.stringify({questions:[],answers:[]})));
    const server=createVenkatMcpServer({baseUrl:'https://api.qa.army',accessToken:'fixture',request});
    const client=new Client({name:'memory-daily',version:'1'});const [a,b]=InMemoryTransport.createLinkedPair();await server.connect(b);await client.connect(a);open.push(client,server);
    const project_id='prj_'+'a'.repeat(32);
    expect((await client.callTool({name:'memories.questions',arguments:{project_id}})).isError).not.toBe(true);
    const args={project_id,day:'2026-10-06',question_id:'mq_'+'b'.repeat(32),revision:0,choice:1,skipped:false};
    expect((await client.callTool({name:'memories.answer',arguments:args})).isError).not.toBe(true);
    expect(JSON.parse(String(request.mock.calls[1]![1]?.body))).toEqual({...args,project_id:undefined});
    for(const change of [{choice:3},{workspace_id:'foreign'},{skipped:true}])expect((await client.callTool({name:'memories.answer',arguments:{...args,...change}})).isError).toBe(true);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it.each([1, 2, 3, 4, 5])("reads RunContext v%i receipts", async context_schema_version => {
    const request = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ run: { ...runObject("READY"), context_schema_version } })));
    const server = createVenkatMcpServer({ baseUrl: "https://api.qa.army", accessToken: "token", request });
    const client = new Client({ name: "compatibility", version: "1" });
    const [a, b] = InMemoryTransport.createLinkedPair(); await server.connect(b); await client.connect(a); open.push(client, server);
    const result = await client.callTool({ name: "runs.create", arguments: { test_id: `tst_${"4".repeat(32)}` } });
    expect(result.isError).not.toBe(true); expect(result.structuredContent).toMatchObject({ context_schema_version });
  });
  it("forwards canonical saved Test fields and rejects invalid steps over MCP", async () => {
    const request = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ test: { id: "saved" } })));
    const server = createVenkatMcpServer({ baseUrl: "https://api.qa.army", accessToken: "token", request });
    const client = new Client({ name: "authoring", version: "1" });
    const [a, b] = InMemoryTransport.createLinkedPair(); await server.connect(b); await client.connect(a); open.push(client, server);
    const verification = { expectation: "Yearly is selected", timeout_ms: 30000, checks: [{ query: "Selected billing period", equals: "Yearly" }] };
    const journey={schema_version:'journey-composition.v1',goal:'Test billing',sources:[{fragment_id:'frg_'+'a'.repeat(32),test_id:'tst_'+'b'.repeat(32),test_version:1,step_id:'stp_'+'c'.repeat(32),primitive:'ACT',content_sha256:'a'.repeat(64)}],steps:[{position:0,source_fragment_ids:['frg_'+'a'.repeat(32)],inferred_connection:null},{position:1,source_fragment_ids:[],inferred_connection:'Capture result'}],bindings:[],binding_checks:[],unresolved_prerequisites:[]};
    const account_id = `tac_${"d".repeat(32)}`;
    const signup = { type: "signup", instruction: "Sign up", enabled: true, account_id,
      onboarding: { url: "https://shop.example.test/signup", email_label: "Email", password_label: "Password", submit_label: "Sign up" } };
    const link = { type: "verify_link", instruction: "Verify the account", enabled: true, account_id,
      onboarding: { origin: "https://shop.example.test", path: "/verify", sender: "verify@shop.example.test",
        subject: "Verify your account", success_text: "Account verified", mail_profile: "VERIFICATION_MARKER_V1" } };
    const otp = { type: "verify_otp", instruction: "Verify the account", enabled: true, account_id,
      onboarding: { url: "https://shop.example.test/verify", code_label: "Code", submit_label: "Verify", sender: "verify@shop.example.test",
        subject: "Verification code", success_text: "Account verified", mail_profile: "QA_ARMY_COGNITO_CODE_V1" } };
    const definition = { journey, name: "Billing", enabled: true, allow_web_search: false, deep_thinking: false,
      ephemeral_created_resource_cleanup: true,
      steps: [signup, link, { type: "act", instruction: "Click Yearly", enabled: true, verification },
        { type: "screenshot", instruction: "Capture", enabled: true }] };
    const source_test = { id: `tst_${"b".repeat(32)}`, version: 1, step_id: `stp_${"c".repeat(32)}` };
    const args = { ...definition, project_id: `prj_${"a".repeat(32)}`, source_test };
    expect((await client.callTool({ name: "tests.create", arguments: args })).isError).not.toBe(true);
    expect(JSON.parse(String(request.mock.calls[0]?.[1]?.body))).toEqual({ ...definition, source_test });
    const update = { ...definition, steps: [signup, otp] };
    expect((await client.callTool({ name: "tests.update", arguments: { ...update, test_id: source_test.id, version: 2 } })).isError).not.toBe(true);
    expect(request.mock.calls[1]?.[1]?.headers).toMatchObject({ "if-match": "2" });
    expect(JSON.parse(String(request.mock.calls[1]?.[1]?.body))).toEqual(update);
    for (const step of [
      { type: "javascript", instruction: "Run script", enabled: true },
      { type: "microphone", instruction: "Speak into mic", enabled: true },
      { type: "assert", instruction: "Check", enabled: true, verification },
      { type: "screenshot", instruction: "Capture", enabled: true, verification },
      { ...signup, account_id: null },
      { ...link, onboarding: signup.onboarding },
    ]) {
      expect((await client.callTool({ name: "tests.create", arguments: { ...args, steps: [step] } })).isError).toBe(true);
    }
    expect((await client.callTool({ name: "tests.create", arguments: { ...args, steps: [{ type: "files", instruction: "Upload CSV", enabled: true }] } })).isError).not.toBe(true);
    expect((await client.callTool({ name: "tests.update", arguments: { ...update, test_id: source_test.id, version: 2, source_test } })).isError).toBe(true);
    expect(request).toHaveBeenCalledTimes(3);
  });
  it("maps PR settings with stable PUT idempotency and rejects invented authority",async()=>{
    const request=vi.fn<typeof fetch>(async()=>new Response(JSON.stringify({enabled:false}),{status:200}));
    const server=createVenkatMcpServer({baseUrl:'https://api.qa.army',accessToken:'private-token',request});
    const client=new Client({name:'pr-test',version:'1'});const [a,b]=InMemoryTransport.createLinkedPair();await server.connect(b);await client.connect(a);open.push(client,server);
    const args={integration_id:'int_'+'a'.repeat(32),request_key:'stable-pr-key',enabled:false,max_tests:3,test_account_ids:[],sandbox_confirmed:false};
    expect((await client.callTool({name:'prs.configure',arguments:args})).isError).not.toBe(true);
    expect(request.mock.calls[0]?.[1]).toMatchObject({method:'PUT',headers:{'idempotency-key':'stable-pr-key'}});
    expect(JSON.parse(String(request.mock.calls[0]?.[1]?.body))).toEqual({enabled:false,max_tests:3,test_account_ids:[],sandbox_confirmed:false});
    expect((await client.callTool({name:'prs.configure',arguments:{...args,workspace_id:'foreign'}})).isError).toBe(true);
    expect((await client.callTool({name:'prs.configure',arguments:{...args,max_tests:4}})).isError).toBe(true);
    expect(request).toHaveBeenCalledTimes(1);
  });
  it("preserves registration idempotency and refuses provider IDs", async () => {
    const request = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ build: { id: "registered" } }), { status: 201 }));
    const server = createVenkatMcpServer({ baseUrl: "https://app.example.test", accessToken: "private-token", request });
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test", version: "1" });
    await Promise.all([server.connect(a), client.connect(b)]);
    const args = { project_id: "prj_" + "a".repeat(32), request_key: "stable-key", filename: "Example.apk", platform: "android", size: 100, sha256: "b".repeat(64) };
    const receipt = await client.callTool({ name: "builds.reserve", arguments: args });
    expect(receipt.isError).not.toBe(true);
    expect(request.mock.calls[0]?.[1]?.headers).toMatchObject({ "idempotency-key": "stable-key" });
    expect(JSON.parse(String(request.mock.calls[0]?.[1]?.body))).not.toHaveProperty("request_key");
    const invalid = await client.callTool({ name: "builds.reserve", arguments: { ...args, provider_build_id: "other" } });
    expect(invalid.isError).toBe(true); expect(request).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(receipt)).not.toContain("private-token");
    await client.close(); await server.close();
  });
  it.each([undefined, "manual", "deploy"])("lists Run evidence with trigger %s through canonical REST", async (trigger) => {
    const page = { runs: [{ ...runObject("PASSED"), ...(trigger === undefined ? {} : { trigger }) }], next_before: "next-page" };
    const request = vi.fn<typeof fetch>(async () => new Response(JSON.stringify(page), { status: 200 }));
    const server = createVenkatMcpServer({ baseUrl: "https://app.example.test", accessToken: "private-token", request });
    const client = new Client({ name: "run-history-test", version: "1" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b); await client.connect(a); open.push(client, server);
    const testId = `tst_${"4".repeat(32)}`;
    const args = { test_id: testId, ...(trigger === undefined ? {} : { trigger, before: "opaque+/=", limit: 1 }) };
    const result = await client.callTool({ name: "runs.list", arguments: args });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toEqual(page);
    const url = new URL(String(request.mock.calls[0]?.[0]));
    expect(url.pathname).toBe("/v1/runs");
    expect(Object.fromEntries(url.searchParams)).toEqual({ test_id: testId, limit: trigger === undefined ? "20" : "1",
      ...(trigger === undefined ? {} : { trigger, before: "opaque+/=" }) });
    expect(request.mock.calls[0]?.[1]?.method).toBe("GET");
  });

  it("rejects invented Run triggers, scope and pagination before REST", async () => {
    const request = vi.fn<typeof fetch>();
    const server = createVenkatMcpServer({ baseUrl: "https://app.example.test", accessToken: "private-token", request });
    const client = new Client({ name: "run-history-test", version: "1" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b); await client.connect(a); open.push(client, server);
    for (const invalid of [{ trigger: "scheduled" }, { trigger: "MANUAL" }, { trigger: "" }, { trigger: null },
      { workspace_id: "foreign" }, { test_id: "foreign" }, { limit: 0 }, { limit: 51 }, { limit: 1.5 }, { before: "" }]) {
      expect((await client.callTool({ name: "runs.list", arguments: { test_id: `tst_${"4".repeat(32)}`, ...invalid } })).isError).toBe(true);
    }
    expect(request).not.toHaveBeenCalled();
  });

  it.each(["deploy", "unknown", null, undefined])("rejects filtered evidence with returned trigger %s", async (returnedTrigger) => {
    const request = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ runs: [
      { ...runObject("PASSED"), trigger: "manual" },
      { ...runObject("PASSED"), trigger: returnedTrigger },
    ], next_before: null }), { status: 200 }));
    const server = createVenkatMcpServer({ baseUrl: "https://app.example.test", accessToken: "private-token", request });
    const client = new Client({ name: "run-history-test", version: "1" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b); await client.connect(a); open.push(client, server);
    const result = await client.callTool({ name: "runs.list", arguments: { test_id: `tst_${"4".repeat(32)}`, trigger: "manual" } });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toBeUndefined();
    expect(JSON.stringify(result)).toContain("QA.army could not complete the request.");
  });

  it("keeps forbidden Run history as an error without an empty success", async () => {
    const request = vi.fn<typeof fetch>(async () => new Response("{}", { status: 403 }));
    const server = createVenkatMcpServer({ baseUrl: "https://app.example.test", accessToken: "private-token", request });
    const client = new Client({ name: "run-history-test", version: "1" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b); await client.connect(a); open.push(client, server);
    const result = await client.callTool({ name: "runs.list", arguments: { test_id: `tst_${"4".repeat(32)}`, trigger: "manual" } });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toBeUndefined();
    expect(request).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(result)).not.toContain("private-token");
  });

  it("discovers and calls runs.create through the MCP protocol using only test_id", async () => {
    const request = vi.fn<typeof fetch>(async () => response());
    const server = createVenkatMcpServer({
      baseUrl: "https://app.example.test", accessToken: "never-print-this", request,
    });
    const client = new Client({ name: "venkat-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport); await client.connect(clientTransport);
    open.push(client, server);

    const listed = await client.listTools();
    expect(listed.tools.map(({ name }) => name)).toEqual([
      "prs.approval_links", "prs.watch", "prs.watch_update", "prs.list", "prs.get", "prs.usage", "prs.settings", "prs.configure", "prs.cancel", "prs.rerun", "prs.promote",
      "builds.list", "builds.reserve", "builds.complete", "builds.sources", "builds.releases", "builds.import",
      "memories.questions", "memories.answer", "memories.list", "memories.brief", "memories.graph", "memories.summary", "memories.create", "memories.update", "memories.decide", "memories.settings", "memories.import", "memories.history", "memories.clear",
      "workspaces.list", "workspaces.create", "workspaces.get", "workspaces.update",
      "projects.list", "projects.create", "members.list", "invitations.create",
      "groups.run", "groups.list", "groups.create", "groups.get", "groups.update",
      "tests.list", "tests.create", "tests.get", "tests.update", "tests.archive", "tests.quarantine", "tests.handoff_preview", "tests.handoff_mappings",
      "screen_graph.crawl", "screen_graph.get", "screen_graph.get_screen", "screen_graph.journeys",
      "runs.list", "runs.create", "runs.get", "runs.start", "runs.watch", "runs.evidence", "runs.cancel", "test_url",
      "billing.free_tier_check", "auth.claim_card", "integrations.connect_card",
      "signals.send", "signals.list",
      "bugs.list", "bugs.get", "bugs.triage", "bugs.reprioritize",
      "next_actions.get", "next_actions.act", "next_actions.catalog",
      "unblockers.list", "unblockers.resolve",
      "bugs.fix", "bugs.settings",
    ]);
    const result = await client.callTool({
      name: "runs.create", arguments: { test_id: `tst_${"4".repeat(32)}` },
    });
    expect(result.structuredContent).toMatchObject({ status: "READY", context_schema_version: 2, run_url: runObject("READY").run_url });
    const [, init] = request.mock.calls[0]!;
    expect(init?.body).toBe(JSON.stringify({ test_id: `tst_${"4".repeat(32)}` }));
    expect(JSON.stringify(result)).not.toContain("never-print-this");
  });

  it('maps governed memory decisions and validates project scope before REST',async()=>{
    const request=vi.fn<typeof fetch>(async()=>new Response(JSON.stringify({updated:true}),{status:200}));
    const server=createVenkatMcpServer({baseUrl:'https://app.example.test',accessToken:'private-token',request});
    const client=new Client({name:'memory-test',version:'1'});const [a,b]=InMemoryTransport.createLinkedPair();await server.connect(b);await client.connect(a);open.push(client,server);
    const project='prj_'+'a'.repeat(32),memory='mem_'+'b'.repeat(32);
    const result=await client.callTool({name:'memories.decide',arguments:{project_id:project,memory_id:memory,revision:3,decision:'APPROVED'}});
    expect(result.isError).not.toBe(true);expect(request.mock.calls[0]![0]).toBe(`https://app.example.test/v1/projects/${project}/memory/${memory}`);expect(JSON.parse(String(request.mock.calls[0]![1]!.body))).toEqual({revision:3,decision:'APPROVED'});
    const invalid=await client.callTool({name:'memories.settings',arguments:{project_id:'bad',auto_learn:true}});expect(invalid.isError).toBe(true);expect(request).toHaveBeenCalledTimes(1);expect(JSON.stringify(result)).not.toContain('private-token');
  });

  it("maps start, watch, and cancel to the same safe REST Run surface", async () => {
    const runId = `run_${"1".repeat(32)}`;
    const request = vi.fn<typeof fetch>(async (input) => String(input).includes("/events?")
      ? new Response(JSON.stringify({
          run: runObject("RUNNING"),
          events: [{ sequence: 10005, state: "RUNNING", occurred_at: "2026-08-19T12:00:01.000Z" }],
          next_after: 10005,
          terminal: false,
        }), { status: 200, headers: { "content-type": "application/json" } })
      : response(String(input).endsWith("/cancel") ? "CANCELLED" : "QUEUED", 202));
    const server = createVenkatMcpServer({ baseUrl: "https://app.example.test", accessToken: "token", request });
    const client = new Client({ name: "venkat-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport); await client.connect(clientTransport);
    open.push(client, server);

    expect((await client.callTool({ name: "runs.start", arguments: { run_id: runId } })).structuredContent)
      .toMatchObject({ id: runId, status: "QUEUED" });
    expect((await client.callTool({ name: "runs.watch", arguments: { run_id: runId, after_sequence: 10_004 } })).structuredContent)
      .toMatchObject({ next_after: 10005, terminal: false, run: { run_url: runObject("RUNNING").run_url } });
    expect((await client.callTool({ name: "runs.cancel", arguments: { run_id: runId } })).structuredContent)
      .toMatchObject({ id: runId, status: "CANCELLED" });
    expect(request.mock.calls.map(([url]) => String(url))).toEqual([
      `https://app.example.test/v1/runs/${runId}/start`,
      `https://app.example.test/v1/runs/${runId}/events?after=10004`,
      `https://app.example.test/v1/runs/${runId}/cancel`,
    ]);
    expect(request.mock.calls[0]?.[1]?.headers).toMatchObject({ "idempotency-key": expect.any(String) });
    expect(request.mock.calls[2]?.[1]?.headers).toMatchObject({ "idempotency-key": expect.any(String) });
  });

  it("maps a Phase 0 project mutation to REST without sending Workspace authority in the body", async () => {
    const request = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ project: { id: "project" } }), {
      status: 201, headers: { "content-type": "application/json" },
    }));
    const server = createVenkatMcpServer({ baseUrl: "https://app.example.test", accessToken: "token", request });
    const client = new Client({ name: "venkat-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport); await client.connect(clientTransport);
    open.push(client, server);
    const workspace = `wsp_${"1".repeat(32)}`;
    const result = await client.callTool({ name: "projects.create", arguments: {
      workspace_id: workspace, name: "Store", type: "web", target: { url: "https://shop.example.test" },
    } });
    expect(result.isError).not.toBe(true);
    const [url, init] = request.mock.calls[0]!;
    expect(url).toBe(`https://app.example.test/v1/workspaces/${workspace}/projects`);
    expect(JSON.parse(String(init?.body))).toEqual({
      name: "Store", type: "web", target: { url: "https://shop.example.test" },
    });
  });

  it("fails input validation before calling REST", async () => {
    const request = vi.fn<typeof fetch>();
    const server = createVenkatMcpServer({ baseUrl: "https://app.example.test", accessToken: "token", request });
    const client = new Client({ name: "venkat-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport); await client.connect(clientTransport);
    open.push(client, server);
    const result = await client.callTool({ name: "runs.create", arguments: { test_id: "foreign" } });
    expect(result.isError).toBe(true); expect(request).not.toHaveBeenCalled();
  });

  it("exposes Manufact / mcp-use free-tier check, 1-click claim card, and Integrations connect MCP App cards", async () => {
    const workspace = `wsp_${"2".repeat(32)}`;
    const project = `prj_${"3".repeat(32)}`;
    const request = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({
      workspace: { id: workspace, slug: "acme", name: "Acme", role: "owner" },
      usage: { usage_status: "AUTHORITATIVE", plan_name: "Free", included_runs: 100, runs_consumed: 6, runs_reserved: 0, runs_remaining: 94, resets_at: null },
    }), { status: 200, headers: { "content-type": "application/json" } }));
    const server = createVenkatMcpServer({ baseUrl: "https://api.qa.army", accessToken: "token", request });
    const client = new Client({ name: "venkat-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport); await client.connect(clientTransport);
    open.push(client, server);

    const freeTier = await client.callTool({ name: "billing.free_tier_check", arguments: { workspace_id: workspace } });
    expect(freeTier.isError).not.toBe(true);
    expect(JSON.stringify(freeTier.structuredContent)).toContain("100 Cloud Runs/mo");
    expect(JSON.stringify(freeTier.structuredContent)).toContain("renews monthly");
    expect(JSON.stringify(freeTier.structuredContent)).not.toContain("100 Runs total");
    expect(JSON.stringify(freeTier.structuredContent)).not.toContain("does not renew");
    expect(freeTier.structuredContent).toMatchObject({
      schema_version: "qa.mcp-app-card.v1",
      card_type: "free_tier_status",
      resource_uri: "ui://qa-army/cards/free-tier",
      metadata: {
        runs_remaining: 94,
        free_tier_allowance: {
          savedTestsLimit: 10,
          includedRunsLimit: 100,
          runAllowanceType: "monthly",
          renewsMonthly: true,
          platforms: ["web", "ios", "android", "desktop", "mac"],
          maxConcurrentRuns: 2,
          maxByokConcurrentRuns: null,
          retentionDays: 30,
          subsequentFreeRunsViaConnectedProviders: true,
          paidPlans: [
            { plan: "Hobby", priceUsdMonth: 39, runsPerMonth: 150 },
            { plan: "Startup", priceUsdMonth: 249, launchPriceUsdMonth: 149, runsPerMonth: 750 },
            { plan: "Boost", priceUsdMonth: 499, runsPerMonth: 3_000 },
          ],
        },
      },
    });

    const claimOk = await client.callTool({
      name: "auth.claim_card",
      arguments: { claim_url: "https://app.qa.army/auth/agent/claim?attempt=abc", user_code: "BCDF-GHJK" },
    });
    expect(claimOk.isError).not.toBe(true);
    expect(claimOk.structuredContent).toMatchObject({
      card_type: "agent_claim",
      resource_uri: "ui://qa-army/cards/claim",
    });

    const claimBad = await client.callTool({
      name: "auth.claim_card",
      arguments: { claim_url: "https://evil.example/auth/agent/claim", user_code: "BCDF-GHJK" },
    });
    expect(claimBad.isError).toBe(true);

    const connectCard = await client.callTool({
      name: "integrations.connect_card",
      arguments: { project_id: project, workspace_slug: "acme", provider: "hyperbrowser" },
    });
    expect(connectCard.isError).not.toBe(true);
    expect(connectCard.structuredContent).toMatchObject({
      card_type: "integrations_connect",
      actions: [
        {
          label: "Open Integrations",
          url: `https://app.qa.army/dashboard/acme/projects/${project}/integrations?tab=handoff`,
          kind: "primary",
        },
      ],
      metadata: {
        project_id: project,
        provider: "hyperbrowser",
        integrations_handoff_url: `https://app.qa.army/dashboard/acme/projects/${project}/integrations?tab=handoff`,
        capture_handoff_controls: {
          active_run_pause_supported: true,
          direct_vault_without_browser: true,
          automatic_pause_on_page_open: false,
        },
        kms_encrypted_vault: true,
      },
    });
    expect(connectCard.structuredContent).not.toHaveProperty("metadata.recording_paused_on_human_connect");
    expect(JSON.stringify(connectCard.structuredContent).toLowerCase()).not.toContain("pauses automatically");

    const connectCardNoSlug = await client.callTool({
      name: "integrations.connect_card",
      arguments: { project_id: project },
    });
    expect(connectCardNoSlug.isError).not.toBe(true);
    expect(connectCardNoSlug.structuredContent).toMatchObject({
      actions: [{ label: "Open Integrations", url: "https://app.qa.army/dashboard", kind: "primary" }],
    });

    const { resources } = await client.listResources();
    expect(resources.map((r) => r.uri)).toEqual(expect.arrayContaining([
      "ui://qa-army/cards/free-tier",
      "ui://qa-army/cards/claim",
      "ui://qa-army/cards/integrations-connect",
    ]));
    const htmlCard = await client.readResource({ uri: "ui://qa-army/cards/free-tier" });
    expect(htmlCard.contents[0]).toMatchObject({ mimeType: "text/html;profile=mcp-app" });
    const html = (htmlCard.contents[0] as { text: string }).text;
    expect(html).toContain("border-radius: 0");
    expect(html).toContain("100 Cloud Runs/mo");
    expect(html).toContain("renews monthly");
    expect(html).toContain("every plan");
    expect(html).toContain("Get started");
    expect(html).not.toContain("100 Runs total");
    expect(html).not.toContain("does not renew");
    expect(html).not.toContain("Web and Mobile");

    const connectHtmlCard = await client.readResource({ uri: "ui://qa-army/cards/integrations-connect" });
    const connectHtml = (connectHtmlCard.contents[0] as { text: string }).text;
    expect(connectHtml).toContain("border-radius: 0");
    expect(connectHtml).toContain("KMS-encrypted vault");
    expect(connectHtml.toLowerCase()).not.toContain("pause automatically");
  });

  it("keeps billing.free_tier_check unavailable when usage_status is not AUTHORITATIVE and preserves paid plan usage", async () => {
    const workspace = `wsp_${"2".repeat(32)}`;
    let mode: "unavailable" | "non_numeric" | "startup" = "unavailable";
    const request = vi.fn<typeof fetch>(async () => {
      if (mode === "unavailable") {
        return new Response(JSON.stringify({
          workspace: { id: workspace, slug: "acme", name: "Acme", role: "owner" },
          usage: { usage_status: "UNAVAILABLE", plan_name: null, runs_consumed: null, runs_reserved: null, runs_remaining: null, resets_at: null },
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (mode === "non_numeric") {
        return new Response(JSON.stringify({
          workspace: { id: workspace, slug: "acme", name: "Acme", role: "owner" },
          usage: { usage_status: "AUTHORITATIVE", plan_name: "Free", runs_remaining: "not-a-number" },
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({
        workspace: { id: workspace, slug: "acme", name: "Acme", role: "owner" },
        usage: { usage_status: "AUTHORITATIVE", plan_name: "Startup", included_runs: 750, runs_consumed: 50, runs_reserved: 0, runs_remaining: 700, resets_at: "2027-01-01T00:00:00.000Z" },
      }), { status: 200, headers: { "content-type": "application/json" } });
    });
    const server = createVenkatMcpServer({ baseUrl: "https://api.qa.army", accessToken: "token", request });
    const client = new Client({ name: "free-tier-card-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport); await client.connect(clientTransport);
    open.push(client, server);

    const unavail = await client.callTool({ name: "billing.free_tier_check", arguments: { workspace_id: workspace } });
    expect(unavail.isError).not.toBe(true);
    expect(unavail.structuredContent).toMatchObject({
      card_type: "free_tier_status",
      summary: expect.stringContaining("Balance unavailable"),
      metadata: {
        plan_name: null,
        usage_status: "UNAVAILABLE",
        runs_remaining: null,
      },
    });
    expect(String((unavail.structuredContent as { summary: string }).summary)).not.toContain("100 of 100");

    mode = "non_numeric";
    const nonNum = await client.callTool({ name: "billing.free_tier_check", arguments: { workspace_id: workspace } });
    expect(nonNum.isError).not.toBe(true);
    expect(nonNum.structuredContent).toMatchObject({
      summary: expect.stringContaining("Balance unavailable"),
      metadata: {
        usage_status: "UNAVAILABLE",
        runs_remaining: null,
      },
    });

    mode = "startup";
    const startup = await client.callTool({ name: "billing.free_tier_check", arguments: { workspace_id: workspace } });
    expect(startup.isError).not.toBe(true);
    expect(startup.structuredContent).toMatchObject({
      title: "Startup Tier Allowance",
      summary: expect.stringContaining("700 of 750 Cloud Runs/mo remaining on Startup"),
      metadata: {
        plan_name: "Startup",
        usage_status: "AUTHORITATIVE",
        runs_remaining: 700,
      },
    });
    expect(String((startup.structuredContent as { summary: string }).summary)).not.toContain("10 saved Tests");
  });

  it("calls GET /v1/projects/{id}/pr-approval-links for prs.approval_links covering happy path, truncation, 403, and 404", async () => {
    const project = `prj_${"7".repeat(32)}`;
    const notice =
      "QA-observed PR verifications only (server-owned state). Does not represent GitHub branch protection approval or merge readiness.";
    let scenario: "happy" | "truncated" | "forbidden" | "not_found" = "happy";
    const request = vi.fn<typeof fetch>(async () => {
      if (scenario === "happy") {
        const verificationId = `prv_${"1".repeat(32)}`;
        return new Response(JSON.stringify({
          project_id: project,
          links: [{
            pr_number: 42,
            repository_full_name: "QA-army/demo",
            head_sha: "a".repeat(40),
            review_url: "https://github.com/QA-army/demo/pull/42",
            qa_state: "PASSED",
            verification_id: verificationId,
            verification_url: `https://app.qa.army/projects/${project}/pr-verifications/${verificationId}`,
            freshness_at: "2026-12-28T00:00:00.000Z",
            evidence_reasons: ["qa_status:PASSED", "report_status:REPORTED", "pr_state:open", "runs:dynamic=1,regression=1"],
          }],
          truncated: false,
          notice,
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (scenario === "truncated") {
        return new Response(JSON.stringify({
          project_id: project,
          links: Array.from({ length: 10 }, (_, idx) => {
            const verificationId = `prv_${String(idx + 1).padStart(32, "0")}`;
            return {
              pr_number: idx + 1,
              repository_full_name: "QA-army/demo",
              head_sha: `${idx}`.repeat(40),
              review_url: `https://github.com/QA-army/demo/pull/${idx + 1}`,
              qa_state: "RUNNING",
              verification_id: verificationId,
              verification_url: `https://app.qa.army/projects/${project}/pr-verifications/${verificationId}`,
              freshness_at: "2026-12-28T00:00:00.000Z",
              evidence_reasons: ["qa_status:RUNNING", "report_status:PENDING", "pr_state:open", "runs:dynamic=1,regression=0"],
            };
          }),
          truncated: true,
          notice,
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (scenario === "forbidden") {
        return new Response(JSON.stringify({
          code: "agent_capability_denied",
          message: "Profile API keys and setup credentials cannot read PR approval links.",
        }), { status: 403, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({ code: "not_found", message: "Project not found" }), {
        status: 404,
        headers: { "content-type": "application/json" },
      });
    });
    const server = createVenkatMcpServer({ baseUrl: "https://api.qa.army", accessToken: "secret-approval-tok", request });
    const client = new Client({ name: "pr-approval-links-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport); await client.connect(clientTransport);
    open.push(client, server);

    const bad = await client.callTool({ name: "prs.approval_links", arguments: { project_id: "bad_id" } });
    expect(bad.isError).toBe(true);
    expect(request).not.toHaveBeenCalled();

    const happy = await client.callTool({ name: "prs.approval_links", arguments: { project_id: project } });
    expect(happy.isError).not.toBe(true);
    expect(String(request.mock.calls[0]?.[0])).toBe(`https://api.qa.army/v1/projects/${project}/pr-approval-links`);
    expect(request.mock.calls[0]?.[1]?.method).toBe("GET");
    expect(happy.structuredContent).toEqual({
      project_id: project,
      links: [{
        pr_number: 42,
        repository_full_name: "QA-army/demo",
        head_sha: "a".repeat(40),
        review_url: "https://github.com/QA-army/demo/pull/42",
        qa_state: "PASSED",
        verification_id: `prv_${"1".repeat(32)}`,
        verification_url: `https://app.qa.army/projects/${project}/pr-verifications/prv_${"1".repeat(32)}`,
        freshness_at: "2026-12-28T00:00:00.000Z",
        evidence_reasons: ["qa_status:PASSED", "report_status:REPORTED", "pr_state:open", "runs:dynamic=1,regression=1"],
      }],
      truncated: false,
      notice,
    });

    scenario = "truncated";
    const truncated = await client.callTool({ name: "prs.approval_links", arguments: { project_id: project } });
    expect(truncated.isError).not.toBe(true);
    expect(truncated.structuredContent).toMatchObject({ project_id: project, truncated: true, notice });
    expect((truncated.structuredContent as { links: unknown[] }).links).toHaveLength(10);

    scenario = "forbidden";
    const forbidden = await client.callTool({ name: "prs.approval_links", arguments: { project_id: project } });
    expect(forbidden.isError).toBe(true);
    expect((forbidden.content[0] as { text: string }).text).toContain("403, agent_capability_denied");
    expect(JSON.stringify(forbidden)).not.toContain("secret-approval-tok");

    scenario = "not_found";
    const notFound = await client.callTool({ name: "prs.approval_links", arguments: { project_id: project } });
    expect(notFound.isError).toBe(true);
    expect((notFound.content[0] as { text: string }).text).toContain("404");
  });

  it("dispatches signals.send and signals.list against /v1/projects/{id}/signals", async () => {
    const project = `prj_${"3".repeat(32)}`;
    const persona = `per_${"4".repeat(32)}`;
    const request = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({
      signal: { id: `sig_${"5".repeat(32)}`, status: "QUEUED" },
    }), { status: 202, headers: { "content-type": "application/json" } }));
    const server = createVenkatMcpServer({ baseUrl: "https://api.qa.army", accessToken: "token", request });
    const client = new Client({ name: "venkat-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport); await client.connect(clientTransport);
    open.push(client, server);

    const sent = await client.callTool({
      name: "signals.send",
      arguments: { project_id: project, message: "Checkout 500 spike", persona_id: persona, source: "posthog", request_key: "sig-req-001" },
    });
    expect(sent.isError).not.toBe(true);
    expect(String(request.mock.calls[0]?.[0])).toBe(`https://api.qa.army/v1/projects/${project}/signals`);
    expect(request.mock.calls[0]?.[1]?.method).toBe("POST");
    expect(JSON.parse(String(request.mock.calls[0]?.[1]?.body))).toEqual({
      message: "Checkout 500 spike", persona_id: persona, source: "posthog",
    });

    const listed = await client.callTool({ name: "signals.list", arguments: { project_id: project } });
    expect(listed.isError).not.toBe(true);
    expect(String(request.mock.calls[1]?.[0])).toBe(`https://api.qa.army/v1/projects/${project}/signals`);
  });

  it("exposes read-only tests.handoff_preview and tests.handoff_mappings", async () => {
    const testId = `tst_${"4".repeat(32)}`;
    const sourceTestId = `tst_${"5".repeat(32)}`;
    const request = vi.fn<typeof fetch>(async (url) => {
      if (String(url).endsWith("/handoff-preview")) {
        return new Response(JSON.stringify({ status: "RESOLVED", summary: "Reuses Setup, Steps 1-2." }), { status: 200 });
      }
      return new Response(JSON.stringify({ consumer_test_id: testId, mappings: [] }), { status: 200 });
    });
    const server = createVenkatMcpServer({ baseUrl: "https://api.qa.army", accessToken: "token", request });
    const client = new Client({ name: "handoff-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport); await client.connect(clientTransport);
    open.push(client, server);

    const preview = await client.callTool({
      name: "tests.handoff_preview",
      arguments: { test_id: testId, source_test_id: sourceTestId, version: 3 },
    });
    expect(preview.isError).not.toBe(true);
    expect(String(request.mock.calls[0]?.[0])).toBe(`https://api.qa.army/v1/tests/${testId}/handoff-preview`);
    expect(request.mock.calls[0]?.[1]?.headers).toMatchObject({ "if-match": "3" });
    expect(JSON.parse(String(request.mock.calls[0]?.[1]?.body))).toEqual({ source_test_id: sourceTestId });

    const mappings = await client.callTool({
      name: "tests.handoff_mappings",
      arguments: { test_id: testId },
    });
    expect(mappings.isError).not.toBe(true);
    expect(String(request.mock.calls[1]?.[0])).toBe(`https://api.qa.army/v1/tests/${testId}/handoff-mappings`);
  });

  it("exposes bugs.list, bugs.get, bugs.triage, bugs.fix, and bugs.settings with Idempotency-Key forwarding", async () => {
    const project = `prj_${"3".repeat(32)}`;
    const fixWorkflowId = `verified-fix-fix_${"9".repeat(32)}`;
    const request = vi.fn<typeof fetch>(async (url) => {
      if (String(url).endsWith("/fix")) {
        return new Response(JSON.stringify({ fixJobId: `fix_${"9".repeat(32)}`, workflowId: fixWorkflowId, status: "WORKFLOW_STARTED" }), { status: 202 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    const server = createVenkatMcpServer({ baseUrl: "https://api.qa.army", accessToken: "token", request });
    const client = new Client({ name: "bugs-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport); await client.connect(clientTransport);
    open.push(client, server);

    const listed = await client.callTool({ name: "bugs.list", arguments: { project_id: project, state_group: "TRIAGE", category: "MEMORY" } });
    const fetched = await client.callTool({ name: "bugs.get", arguments: { project_id: project, bug_id: "QAW-12" } });
    const triaged = await client.callTool({ name: "bugs.triage", arguments: { project_id: project, bug_id: "QAW-12", action: "accept", severity: "P0" } });
    const fixed = await client.callTool({ name: "bugs.fix", arguments: { project_id: project, bug_id: "QAW-12", request_key: "mcp-fix-key-1234", target_mode: "DEFAULT_BRANCH" } });
    const settings = await client.callTool({
      name: "bugs.settings",
      arguments: { project_id: project, continue_on_assertion_failure: true, auto_fix_p0_p1_pr_regressions: false },
    });

    expect(listed.isError).not.toBe(true);
    expect(fetched.isError).not.toBe(true);
    expect(triaged.isError).not.toBe(true);
    expect(fixed.isError).not.toBe(true);
    expect(settings.isError).not.toBe(true);

    expect(String(request.mock.calls[0]?.[0])).toBe(`https://api.qa.army/v1/projects/${project}/bugs?stateGroup=TRIAGE&category=MEMORY`);
    expect(String(request.mock.calls[1]?.[0])).toBe(`https://api.qa.army/v1/projects/${project}/bugs/QAW-12`);
    expect(request.mock.calls[2]?.[1]?.method).toBe("PATCH");
    expect(JSON.parse(String(request.mock.calls[2]?.[1]?.body))).toEqual({ action: "accept", severity: "P0" });
    expect(request.mock.calls[3]?.[1]?.method).toBe("POST");
    expect(request.mock.calls[3]?.[1]?.headers).toMatchObject({ "idempotency-key": "mcp-fix-key-1234" });
    expect(JSON.parse(String(request.mock.calls[3]?.[1]?.body))).toEqual({ targetMode: "DEFAULT_BRANCH" });
    expect((fixed.structuredContent as Record<string, unknown>)?.workflowId).toBe(fixWorkflowId);
    expect(String(request.mock.calls[4]?.[0])).toBe(`https://api.qa.army/v1/projects/${project}/settings/bugs`);
    expect(JSON.parse(String(request.mock.calls[4]?.[1]?.body))).toEqual({
      continueOnAssertionFailure: true,
      autoFixP0P1PrRegressions: false,
    });
  });

  it("exposes builds.sources, builds.releases, builds.import, desktop builds, and desktop-macos-arm64 targets cleanly", async () => {
    const project = `prj_${"c".repeat(32)}`;
    const buildId = `nbd_${"d".repeat(32)}`;
    const request = vi.fn<typeof fetch>(async (input) => {
      const target = String(input);
      if (target.endsWith("/builds/import")) {
        return new Response(JSON.stringify({ build: { id: buildId, platform: "desktop", build_source: "apple_testflight" } }), { status: 201 });
      }
      return new Response(JSON.stringify({ ok: true }));
    });
    const server = createVenkatMcpServer({ baseUrl: "https://api.qa.army", accessToken: "secret-tok", request });
    const client = new Client({ name: "m6-test", version: "1.0.0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    await client.connect(a);
    open.push(client, server);

    const sources = await client.callTool({ name: "builds.sources", arguments: { project_id: project } });
    const releases = await client.callTool({
      name: "builds.releases",
      arguments: {
        project_id: project,
        provider_id: "firebase_app_distribution",
        app_id: "1:1234567890:ios:abcdef1234",
        project_number: "1234567890",
        limit: 5,
      },
    });
    const imported = await client.callTool({
      name: "builds.import",
      arguments: {
        project_id: project,
        request_key: "mcp-import-tf-001",
        source: "apple_testflight",
        build_id: "tf_mac_1",
        platform: "desktop",
      },
    });
    const invalidImport = await client.callTool({
      name: "builds.import",
      arguments: {
        project_id: project,
        request_key: "mcp-import-tf-002",
        source: "apple_testflight",
        api_key: "must-be-rejected",
      },
    });
    const reserved = await client.callTool({
      name: "builds.reserve",
      arguments: {
        project_id: project,
        request_key: "mcp-reserve-dmg-001",
        filename: "QAStudio.dmg",
        platform: "desktop",
        size: 4096,
        sha256: "e".repeat(64),
      },
    });
    const createdMacTest = await client.callTool({
      name: "tests.create",
      arguments: {
        project_id: project,
        name: "Launch macOS app",
        enabled: true,
        allow_web_search: false,
        deep_thinking: false,
        native_target: { build_id: buildId, profile_id: "desktop-macos-arm64" },
        steps: [{ type: "assert", instruction: "Window visible", enabled: true }],
      },
    });

    expect(sources.isError).not.toBe(true);
    expect(releases.isError).not.toBe(true);
    expect(imported.isError).not.toBe(true);
    expect(invalidImport.isError).toBe(true);
    expect(reserved.isError).not.toBe(true);
    expect(createdMacTest.isError).not.toBe(true);

    expect(String(request.mock.calls[0]?.[0])).toBe(`https://api.qa.army/v1/projects/${project}/builds/sources`);
    expect(String(request.mock.calls[1]?.[0])).toBe(
      `https://api.qa.army/v1/projects/${project}/builds/sources/firebase_app_distribution/releases?app_id=1%3A1234567890%3Aios%3Aabcdef1234&project_number=1234567890&limit=5`,
    );
    expect(String(request.mock.calls[2]?.[0])).toBe(`https://api.qa.army/v1/projects/${project}/builds/import`);
    expect(request.mock.calls[2]?.[1]?.headers).toMatchObject({ "idempotency-key": "mcp-import-tf-001" });
    expect(JSON.parse(String(request.mock.calls[2]?.[1]?.body))).toEqual({
      source: "apple_testflight",
      build_id: "tf_mac_1",
      platform: "desktop",
    });
    expect(JSON.parse(String(request.mock.calls[3]?.[1]?.body))).toMatchObject({
      filename: "QAStudio.dmg",
      platform: "desktop",
    });
    expect(JSON.parse(String(request.mock.calls[4]?.[1]?.body)).native_target).toEqual({
      build_id: buildId,
      profile_id: "desktop-macos-arm64",
    });
    expect(JSON.stringify(imported)).not.toContain("secret-tok");
  });

  it("crawls a screen graph, reads journeys, and passes platform runner errors through", async () => {
    const project = `prj_${"a".repeat(32)}`;
    const graphId = `sgr_${"b".repeat(32)}`;
    const screenId = `scr_${"c".repeat(32)}`;
    const edgeId = `edg_${"d".repeat(32)}`;
    const journeyId = `jny_${"e".repeat(32)}`;
    const journey = { id: journeyId, name: "Open pricing", edge_ids: [edgeId], to_screen_id: screenId };
    const graph = {
      id: graphId,
      journeys: [journey],
      schema_version: "screen-graph.v0",
    };
    const request = vi.fn<typeof fetch>(async (url, init) => {
      const path = String(url);
      if (path.endsWith("/v1/screen-graphs") && init?.method === "POST") {
        return new Response(JSON.stringify({ screen_graph: graph }), { status: 201 });
      }
      if (path.endsWith(`/v1/screen-graphs/${graphId}/screens/${screenId}`)) {
        return new Response(JSON.stringify({ screen: { id: screenId, title: "Pricing" } }), { status: 200 });
      }
      if (path.endsWith(`/v1/screen-graphs/${graphId}`)) {
        return new Response(JSON.stringify({ screen_graph: graph, duplicate: true }), { status: 200 });
      }
      if (path.endsWith("/v1/runs") && init?.method === "POST") {
        return new Response(JSON.stringify({
          code: "dependency_unavailable",
          message: "platform runner not yet available",
        }), { status: 503 });
      }
      if (path.includes("/tests") && init?.method === "POST") {
        return new Response(JSON.stringify({ test: { id: `tst_${"f".repeat(32)}` } }), { status: 201 });
      }
      return new Response("{}", { status: 404 });
    });
    const server = createVenkatMcpServer({ baseUrl: "https://api.qa.army", accessToken: "token", request });
    const client = new Client({ name: "screen-graph", version: "1" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b); await client.connect(a); open.push(client, server);

    const listed = await client.listTools();
    for (const name of ["screen_graph.crawl", "screen_graph.get", "screen_graph.get_screen", "screen_graph.journeys"]) {
      const tool = listed.tools.find((item) => item.name === name);
      expect(tool?.description?.toLowerCase()).not.toContain("root cause");
      expect(tool?.description?.toLowerCase()).not.toContain("healing");
      expect(tool?.description).not.toContain("CEO");
      expect(tool?.description).not.toContain("CTO");
    }
    expect(listed.tools.find((item) => item.name === "screen_graph.journeys")?.description).toContain("no platform API that identifies ICP or Personas");

    const crawled = await client.callTool({
      name: "screen_graph.crawl",
      arguments: { app_id: project, idempotency_key: "crawl-key-1", max_depth: 2, page_budget: 6, platform: "web" },
    });
    expect(crawled.isError).not.toBe(true);
    expect(crawled.structuredContent).toMatchObject({ screen_graph: { id: graphId } });
    expect(request.mock.calls[0]?.[1]?.headers).toMatchObject({ "idempotency-key": "crawl-key-1" });
    expect(JSON.parse(String(request.mock.calls[0]?.[1]?.body))).toEqual({
      app_id: project, max_depth: 2, page_budget: 6, platform: "web",
    });

    expect((await client.callTool({
      name: "screen_graph.crawl",
      arguments: { app_id: project, idempotency_key: "bad key", max_depth: 5 },
    })).isError).toBe(true);

    const journeys = await client.callTool({ name: "screen_graph.journeys", arguments: { graph_id: graphId } });
    expect(journeys.isError).not.toBe(true);
    expect(journeys.structuredContent).toEqual({ graph_id: graphId, journeys: [journey] });

    const screen = await client.callTool({
      name: "screen_graph.get_screen",
      arguments: { graph_id: graphId, screen_id: screenId },
    });
    expect(screen.structuredContent).toMatchObject({ screen: { id: screenId } });

    const created = await client.callTool({
      name: "tests.create",
      arguments: {
        project_id: project,
        name: "Open pricing",
        enabled: true,
        allow_web_search: false,
        deep_thinking: false,
        platform: "web",
        steps: [{ type: "assert", instruction: "Pricing is visible", enabled: true }],
      },
    });
    expect(created.isError).not.toBe(true);
    expect(JSON.parse(String(request.mock.calls.at(-1)?.[1]?.body)).platform).toBe("web");

    const blocked = await client.callTool({
      name: "runs.create",
      arguments: { test_id: `tst_${"f".repeat(32)}`, platform: "mac" },
    });
    expect(blocked.isError).toBe(true);
    expect(JSON.stringify(blocked)).toContain("platform runner not yet available");
    expect(JSON.stringify(blocked)).toContain("dependency_unavailable");
    expect(JSON.parse(String(request.mock.calls.find((call) => String(call[0]).endsWith("/v1/runs"))?.[1]?.body))).toEqual({
      test_id: `tst_${"f".repeat(32)}`,
      platform: "mac",
    });
  });

  it("guides agents to call workspaces.create when workspaces.list returns an empty list", async () => {
    let returnEmpty = true;
    const request = vi.fn<typeof fetch>(async () =>
      new Response(
        JSON.stringify({ workspaces: returnEmpty ? [] : [{ id: `wsp_${"1".repeat(32)}`, slug: "acme", name: "Acme" }] }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    const server = createVenkatMcpServer({ baseUrl: "https://api.qa.army", accessToken: "token", request });
    const client = new Client({ name: "workspace-guidance", version: "1" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    await client.connect(a);
    open.push(client, server);

    const listed = await client.listTools();
    expect(listed.tools.find((t) => t.name === "workspaces.list")?.description).toContain("workspaces.create");

    const empty = await client.callTool({ name: "workspaces.list", arguments: {} });
    expect(empty.isError).not.toBe(true);
    expect(empty.structuredContent).toMatchObject({
      workspaces: [],
      next_action: expect.stringContaining("workspaces.create"),
    });

    returnEmpty = false;
    const filled = await client.callTool({ name: "workspaces.list", arguments: {} });
    expect(filled.isError).not.toBe(true);
    expect(filled.structuredContent).not.toHaveProperty("next_action");
  });

  it("supports one-shot test_url onboarding over stdio MCP", async () => {
    const wsId = `wsp_${"2".repeat(32)}`;
    const prjId = `prj_${"3".repeat(32)}`;
    const tstId = `tst_${"4".repeat(32)}`;
    const genId = `tgn_${"5".repeat(32)}`;
    const expId = `exp_${"6".repeat(32)}`;
    const request = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/v1/workspaces") && (!init?.method || init.method === "GET")) {
        return new Response(JSON.stringify({ workspaces: [{ id: wsId, slug: "acme", name: "Acme" }] }), { status: 200 });
      }
      if (url.endsWith(`/v1/workspaces/${wsId}/projects`)) {
        return new Response(
          JSON.stringify({
            projects: [{ id: prjId, workspace_id: wsId, type: "web", target_label: "https://example.test", archived_at: null }],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith(`/v1/projects/${prjId}/tests`) && (!init?.method || init.method === "GET")) {
        return new Response(JSON.stringify({ tests: [] }), { status: 200 });
      }
      if (url.endsWith(`/v1/projects/${prjId}/test-generations`) && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            test_generation: {
              id: genId,
              project_id: prjId,
              status: "READY",
              test_id: tstId,
              explore_run_id: expId,
            },
          }),
          { status: 202 },
        );
      }
      if (url.endsWith("/v1/runs") && init?.method === "POST") {
        return response("READY", 201);
      }
      if (url.endsWith(`/v1/runs/run_${"1".repeat(32)}/start`) && init?.method === "POST") {
        return response("PASSED", 202);
      }
      return new Response("{}", { status: 404 });
    });

    const server = createVenkatMcpServer({ baseUrl: "https://api.qa.army", accessToken: "token", request });
    const client = new Client({ name: "test-url-stdio", version: "1" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    await client.connect(a);
    open.push(client, server);

    const res = await client.callTool({
      name: "test_url",
      arguments: { url: "https://example.test", wait_ms: 5 },
    });
    expect(res.isError).not.toBe(true);
    expect(res.structuredContent).toMatchObject({
      mode: "generated_test_run",
      status: "PASSED",
      workspace_id: wsId,
      project_id: prjId,
      generation_id: genId,
      explore_run_id: expId,
      test_id: tstId,
    });
  });

  it("upserts same-name draft Tests via upsert_by_name or 409 quota recovery instead of burning Free slots", async () => {
    const prjId = `prj_${"7".repeat(32)}`;
    const existingTestId = `tst_${"8".repeat(32)}`;
    let putCalls = 0;
    const request = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.endsWith(`/v1/projects/${prjId}/tests`) && (!init?.method || init.method === "GET")) {
        return new Response(
          JSON.stringify({
            tests: [{ id: existingTestId, name: "Upload sample.pdf document", version: 3 }],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith(`/v1/projects/${prjId}/tests`) && init?.method === "POST") {
        return new Response(
          JSON.stringify({ code: "plan_upgrade_required", message: "Free plan allows 10 saved Tests." }),
          { status: 409 },
        );
      }
      if (url.endsWith(`/v1/tests/${existingTestId}`) && init?.method === "PUT") {
        putCalls += 1;
        return new Response(JSON.stringify({ test: { id: existingTestId, version: 4 } }), { status: 200 });
      }
      return new Response("{}", { status: 404 });
    });

    const server = createVenkatMcpServer({ baseUrl: "https://api.qa.army", accessToken: "token", request });
    const client = new Client({ name: "upsert-test", version: "1" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    await client.connect(a);
    open.push(client, server);

    const upserted = await client.callTool({
      name: "tests.create",
      arguments: {
        project_id: prjId,
        upsert_by_name: true,
        name: "Upload sample.pdf document",
        enabled: true,
        allow_web_search: false,
        deep_thinking: false,
        steps: [{ type: "files", instruction: "Upload sample.pdf to document dropzone", enabled: true }],
      },
    });
    expect(upserted.isError).not.toBe(true);
    expect(putCalls).toBe(1);

    const recoveredOn409 = await client.callTool({
      name: "tests.create",
      arguments: {
        project_id: prjId,
        name: "Upload sample.pdf document",
        enabled: true,
        allow_web_search: false,
        deep_thinking: false,
        steps: [{ type: "files", instruction: "Upload sample.pdf to document dropzone", enabled: true }],
      },
    });
    expect(recoveredOn409.isError).not.toBe(true);
    expect(putCalls).toBe(2);

    const distinct409 = await client.callTool({
      name: "tests.create",
      arguments: {
        project_id: prjId,
        name: "Brand new 11th Test",
        enabled: true,
        allow_web_search: false,
        deep_thinking: false,
        steps: [{ type: "assert", instruction: "Dashboard visible", enabled: true }],
      },
    });
    expect(distinct409.isError).toBe(true);
    expect(JSON.stringify(distinct409)).toContain("tests.update");
  });

  it("serves the canonical setup_qa_army prompt and typed next_actions, unblockers, quarantine, and confirmed_bug tools", async () => {
    const project = `prj_${"3".repeat(32)}`;
    const testId = `tst_${"4".repeat(32)}`;
    const runId = `run_${"1".repeat(32)}`;
    const memoryId = `mem_${"5".repeat(32)}`;
    const unblockerId = `ubl_${"6".repeat(32)}`;
    const confirmedBug = {
      bug_id: `bug_${"7".repeat(32)}`,
      project_key: "QAW-1",
      title: "Checkout button throws HTTP 500",
      severity: "P0" as const,
      state_group: "TRIAGE",
      step_sequence: 3,
      priority_score: 94,
      reassigned_from: "P2" as const,
      rationale: "Critical checkout user journey failed with HTTP 500.",
      run_review_url: `https://app.qa.army/dashboard/first/projects/${project}/tests/${testId}/runs/${runId}?bug=QAW-1#step-3`,
    };
    const request = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.endsWith(`/v1/runs/${runId}`)) {
        return new Response(
          JSON.stringify({ run: { ...runObject("FAILED"), confirmed_bug: confirmedBug } }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith(`/v1/projects/${project}/next-actions?limit=5`)) {
        return new Response(
          JSON.stringify({
            project_id: project,
            next_action: { id: "bug:QAW-1", primitive: "todo", action_type_id: "todo.bug.review_confirmed_run_failure" },
            items: [],
            run_unblockers: [],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith(`/v1/projects/${project}/action-catalog`)) {
        return new Response(JSON.stringify({ project_id: project, summary: { total: 84, run_unblockers: 24, todos: 60 } }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    const server = createVenkatMcpServer({ baseUrl: "https://api.qa.army", accessToken: "token", request });
    const client = new Client({ name: "setup-and-intelligence", version: "1" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    await client.connect(a);
    open.push(client, server);

    const prompts = await client.listPrompts();
    expect(prompts.prompts.map((p) => p.name)).toContain("setup_qa_army");
    const setupPrompt = await client.getPrompt({
      name: "setup_qa_army",
      arguments: { app_url: "https://drinkvaritea.example.com" },
    });
    const promptText = (setupPrompt.messages[0]?.content as { text: string }).text;
    expect(promptText).toContain("Set up QA.army (https://qa.army), a QA agent that runs plain-language tests against web apps, for this project. Do everything yourself; I only approve one link.");
    expect(promptText).toContain("https://qa.army/auth.md");
    expect(promptText).toContain("https://api.qa.army/v1/openapi.json");
    expect(promptText).toContain("https://qa.army/skill.md");
    expect(promptText).toContain("Discovered application URL: https://drinkvaritea.example.com");

    const runGet = await client.callTool({ name: "runs.get", arguments: { run_id: runId } });
    expect(runGet.isError).not.toBe(true);
    expect(runGet.structuredContent).toMatchObject({ status: "FAILED", confirmed_bug: confirmedBug });

    expect((await client.callTool({ name: "next_actions.get", arguments: { project_id: project, limit: 5 } })).structuredContent)
      .toMatchObject({ next_action: { action_type_id: "todo.bug.review_confirmed_run_failure" } });
    expect((await client.callTool({ name: "next_actions.catalog", arguments: { project_id: project } })).structuredContent)
      .toMatchObject({ summary: { total: 84, run_unblockers: 24, todos: 60 } });
    expect((await client.callTool({ name: "memories.decide", arguments: { project_id: project, memory_id: memoryId, revision: 1, decision: "BUG" } })).isError)
      .not.toBe(true);
    expect((await client.callTool({ name: "tests.quarantine", arguments: { test_id: testId, quarantine: true, reason: "Flaky third-party banner" } })).isError)
      .not.toBe(true);
    expect((await client.callTool({ name: "bugs.reprioritize", arguments: { project_id: project, bug_id: "QAW-1", severity: "P0", confirmed: true } })).isError)
      .not.toBe(true);
    expect((await client.callTool({ name: "unblockers.resolve", arguments: { project_id: project, unblocker_id: unblockerId, action: "resolve", value_handle: "otp_handle_1" } })).isError)
      .not.toBe(true);
  });
});

function response(status = "READY", statusCode = 201) {
  return new Response(JSON.stringify({ run: runObject(status) }), {
    status: statusCode, headers: { "content-type": "application/json" },
  });
}

function runObject(status: string) {
  return {
    id: `run_${"1".repeat(32)}`, status, workspace_id: `wsp_${"2".repeat(32)}`,
    project_id: `prj_${"3".repeat(32)}`, test_group_id: null, test_id: `tst_${"4".repeat(32)}`,
    run_url: `https://app.qa.army/dashboard/first/projects/prj_${"3".repeat(32)}/tests/tst_${"4".repeat(32)}/runs/run_${"1".repeat(32)}`,
    context_schema_version: 2, context_hash: `sha256:${"a".repeat(64)}`,
    resolved_at: "2026-08-19T12:00:00.000Z",
    cancellation_requested_at: null, completed_at: null, outcome_summary: null,
  };
}
