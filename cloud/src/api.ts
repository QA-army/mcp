import { createHash } from "node:crypto";
import {
  evidenceItemSchema,
  exploreRunIdSchema,
  freeTierStatusOutputSchema,
  projectIdSchema,
  prVerificationOutputSchema,
  runIdSchema,
  runReceiptSchema,
  testGenerationIdSchema,
  testIdSchema,
  testUrlOutputSchema,
  workspaceIdSchema,
} from "./schemas.js";
import {
  projectStepOutcomes,
  RUN_EVENTS_V2_MEDIA_TYPE,
  STEP_OUTCOME_EVENT_KINDS,
  type StepOutcome,
} from "./run-steps.js";
import { sanitizeSafeText } from "./safe-text.js";
import type * as z from "zod";

export type RunReceipt = z.infer<typeof runReceiptSchema>;
export type EvidenceItem = z.infer<typeof evidenceItemSchema>;
export type FreeTierStatus = z.infer<typeof freeTierStatusOutputSchema>;
export type PrVerification = z.infer<typeof prVerificationOutputSchema>;

export const DEFAULT_API_BASE_URL = "https://api.qa.army";
export const APP_ORIGIN = "https://app.qa.army";

export const CANONICAL_FREE_TIER = Object.freeze({
  planName: "Free",
  savedTestsLimit: 10,
  includedRunsLimit: 100,
  maxConcurrentRuns: 2,
  maxFixDraftPrs: 3,
});

const LOCALHOST_NAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Resolve and validate the canonical QA.army REST API origin.
 * Rejects non-HTTPS origins unless targeting localhost for automated tests.
 */
export function resolveCanonicalApiBaseUrl(rawUrl: string | undefined = process.env.QA_ARMY_API_BASE_URL): string {
  const candidate = (rawUrl && rawUrl.trim().length > 0 ? rawUrl : DEFAULT_API_BASE_URL).trim();
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error("QA_ARMY_API_BASE_URL must be an absolute URL");
  }
  const isLocal = LOCALHOST_NAMES.has(parsed.hostname);
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLocal)) {
    throw new Error("QA_ARMY_API_BASE_URL must use https:// (or http://localhost for local tests)");
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error("QA_ARMY_API_BASE_URL must not contain credentials, query parameters, or fragments");
  }
  if (parsed.pathname !== "/" && parsed.pathname !== "") {
    throw new Error("QA_ARMY_API_BASE_URL must be an origin without a base path");
  }
  return parsed.origin;
}

export class QaArmyApiError extends Error {
  constructor(
    readonly status: number,
    readonly code?: string,
    readonly remediation?: string,
    readonly retryAfterMs?: number,
  ) {
    const codePart = code ? `, ${code}` : "";
    const detailPart = remediation ? `: ${remediation}` : "";
    super(`QA.army API request failed (${status}${codePart})${detailPart}`);
  }
}

export interface ApiRequestOptions {
  readonly method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  readonly body?: unknown;
  readonly version?: number;
  readonly idempotencyKey?: string;
  readonly accept?: string;
  readonly signal?: AbortSignal;
}

const RUN_EVENTS_PAGE_LIMIT = 500;
export const DEFAULT_TEST_URL_WAIT_MS = 25_000;
export const MAX_TEST_URL_WAIT_MS = 45_000;
const DEFAULT_TEST_URL_POLL_MS = 500;
const DEFAULT_RATE_LIMIT_BACKOFF_MS = 2_000;
const TERMINAL_RUN_STATUSES = new Set(["PASSED", "FAILED", "ERROR", "CANCELLED"]);
const ACTIVE_GENERATION_STATUSES = new Set(["QUEUED", "DISCOVERING", "PLANNING", "VALIDATING"]);

export type TestUrlOutput = z.infer<typeof testUrlOutputSchema>;

export interface DeleteTestResult extends Record<string, unknown> {
  readonly deleted: true;
  readonly test_id: string;
  readonly version: number;
}

export interface TestUrlInput {
  readonly url: string;
  readonly prompt?: string | undefined;
  readonly workspace_id?: string | undefined;
  readonly project_id?: string | undefined;
  readonly wait_ms?: number | undefined;
  readonly request_key?: string | undefined;
}

export interface TestUrlOptions {
  readonly pollIntervalMs?: number;
}

export function deriveStartRunIdempotencyKey(runId: string, requestKey?: string): string {
  if (!requestKey) {
    return `start:${runId}`;
  }
  const candidate = `${requestKey}:start`;
  if (candidate.length <= 128) {
    return candidate;
  }
  const digest = createHash("sha256").update(requestKey).digest("hex").slice(0, 64);
  return `start:${digest}`;
}

function deriveSubIdempotencyKey(requestKey: string, suffix: string): string {
  const candidate = `${requestKey}:${suffix}`;
  if (candidate.length <= 128) {
    return candidate;
  }
  const digest = createHash("sha256").update(requestKey).digest("hex").slice(0, 64);
  return `${suffix}:${digest}`;
}
const MAX_RUN_EVENT_PAGES = 20;
const RUN_EVENTS_CONCURRENCY = 8;

interface RunEventLedger {
  readonly run: Record<string, unknown>;
  readonly events: readonly Record<string, unknown>[];
  readonly terminal: boolean;
}

interface RunEventPage {
  readonly after: number;
  readonly run: Record<string, unknown>;
  readonly events: readonly Record<string, unknown>[];
  readonly firstSeq: number | undefined;
  readonly hasAllSequences: boolean;
  readonly nextAfter: number;
  readonly highWatermark: number | undefined;
  readonly hasMore: boolean;
  readonly terminal: boolean;
}

/**
 * Origin-bound REST client forwarding only verified per-request bearer tokens.
 * Never logs bearer tokens or returns raw signed storage URLs.
 */
export class QaArmyApiClient {
  readonly baseUrl: string;
  private readonly requestFn: typeof fetch;

  constructor(baseUrl?: string, requestFn: typeof fetch = fetch) {
    this.baseUrl = resolveCanonicalApiBaseUrl(baseUrl);
    this.requestFn = requestFn;
  }

  async operation(
    accessToken: string,
    path: string,
    options: ApiRequestOptions = {},
  ): Promise<Record<string, unknown>> {
    const value = await this.call(accessToken, path, options);
    return value === undefined ? { archived: true } : asRecord(value, "QA.army returned an invalid response");
  }

  async createRun(
    accessToken: string,
    testId: string,
    idempotencyKey?: string,
    platform?: "web" | "ios" | "android" | "desktop" | "mac",
  ): Promise<RunReceipt> {
    const payload = await this.operation(accessToken, "/v1/runs", {
      method: "POST",
      body: { test_id: testId, ...(platform ? { platform } : {}) },
      ...(idempotencyKey ? { idempotencyKey } : {}),
    });
    return parseRunReceipt(payload.run);
  }

  async startRun(accessToken: string, runId: string, idempotencyKey?: string): Promise<RunReceipt> {
    const payload = await this.operation(accessToken, `/v1/runs/${encodeURIComponent(runId)}/start`, {
      method: "POST",
      ...(idempotencyKey ? { idempotencyKey } : {}),
    });
    return parseRunReceipt(payload.run);
  }

  /**
   * Read the verdict with per-step outcomes. The event ledger returns its own Run snapshot, so status
   * and steps agree. If the ledger is unreadable, the verdict still loads and its steps stay UNKNOWN.
   */
  async getRun(accessToken: string, runId: string): Promise<RunReceipt> {
    const ledger = await this.readRunEvents(accessToken, runId, STEP_OUTCOME_EVENT_KINDS).catch(() => undefined);
    if (ledger) {
      return parseRunReceipt(ledger.run, projectStepOutcomes(ledger.run, ledger.events, ledger.terminal));
    }
    const payload = await this.operation(accessToken, `/v1/runs/${encodeURIComponent(runId)}`);
    const run = asRecord(payload.run, "QA.army returned an invalid Run receipt");
    return parseRunReceipt(run, projectStepOutcomes(run, null, false));
  }

  private async fetchRunEventPage(
    accessToken: string,
    runId: string,
    after: number,
    options: { readonly kinds?: readonly string[] | undefined; readonly signal?: AbortSignal } = {},
  ): Promise<RunEventPage> {
    const invalid = "QA.army returned an invalid Run event page";
    const { kinds, signal } = options;
    const kindsQuery = kinds ? `&kinds=${encodeURIComponent(kinds.join(","))}` : "";
    const body = await this.operation(
      accessToken,
      `/v1/runs/${encodeURIComponent(runId)}/events?after=${after}&limit=${RUN_EVENTS_PAGE_LIMIT}${kindsQuery}`,
      { accept: RUN_EVENTS_V2_MEDIA_TYPE, ...(signal ? { signal } : {}) },
    );
    const run = asRecord(body.run, invalid);
    if (body.schema_version !== "run-event-page.v2" || run.id !== runId || !Array.isArray(body.events)) {
      throw new Error(invalid);
    }
    const events: Record<string, unknown>[] = [];
    let firstSeq: number | undefined;
    let lastSeq: number | undefined;
    let hasAllSequences = true;
    for (const value of body.events) {
      const event = asRecord(value, invalid);
      if (event.run_id !== runId) throw new Error(invalid);
      const seq = readNonNegInt(event.sequence);
      if (seq === undefined) {
        hasAllSequences = false;
      } else {
        if (firstSeq === undefined || seq < firstSeq) firstSeq = seq;
        if (lastSeq === undefined || seq > lastSeq) lastSeq = seq;
      }
      events.push(event);
    }
    const hasMore = body.has_more === true;
    const rawNext = readNonNegInt(body.next_after);
    if (hasMore && (rawNext === undefined || rawNext <= after)) {
      throw new Error(invalid);
    }
    const nextAfter = rawNext ?? lastSeq ?? after;
    if (nextAfter < after) {
      throw new Error(invalid);
    }
    return {
      after,
      run,
      events,
      firstSeq,
      hasAllSequences,
      nextAfter,
      highWatermark: readNonNegInt(body.high_watermark),
      hasMore,
      terminal: body.terminal === true,
    };
  }

  /**
   * Read the ledger, asking the API for only `kinds` when given. An API without that filter either
   * rejects it (400) or ignores it and returns every kind; both continue as an unfiltered read.
   */
  private async readRunEvents(
    accessToken: string,
    runId: string,
    kinds?: readonly string[],
  ): Promise<RunEventLedger> {
    const invalid = "QA.army returned an invalid Run event page";
    let activeKinds = kinds;
    const page1 = await this.fetchRunEventPage(accessToken, runId, 0, { kinds }).catch((error: unknown) => {
      if (!kinds || !(error instanceof QaArmyApiError) || error.status !== 400) throw error;
      activeKinds = undefined;
      return this.fetchRunEventPage(accessToken, runId, 0);
    });
    if (activeKinds && page1.events.some((event) => !activeKinds?.includes(String(event.kind)))) {
      activeKinds = undefined;
    }
    if (!page1.hasMore) {
      return { run: page1.run, events: page1.events, terminal: page1.terminal };
    }

    const pages: RunEventPage[] = [page1];
    let pagesFetched = 1;

    // Offsets come from high_watermark, which counts every kind, so a filtered read pages on has_more.
    if (
      !activeKinds &&
      page1.highWatermark !== undefined &&
      page1.highWatermark > page1.nextAfter &&
      page1.hasAllSequences
    ) {
      const step = Math.max(RUN_EVENTS_PAGE_LIMIT, page1.nextAfter);
      const remainingBudget = MAX_RUN_EVENT_PAGES - pagesFetched;
      const offsets: number[] = [];
      for (
        let cursor = page1.nextAfter;
        cursor < page1.highWatermark && offsets.length < remainingBudget;
        cursor += step
      ) {
        offsets.push(cursor);
      }

      if (offsets.length > 0) {
        const controller = new AbortController();
        let nextOffsetIndex = 0;
        let aborted = false;
        let firstError: unknown;

        const isRedundantOffset = (offset: number): boolean =>
          pages.some(
            (page) =>
              (page.after <= offset && !page.hasMore) ||
              (page.after < offset && page.firstSeq !== undefined && offset < page.firstSeq),
          );

        const workerCount = Math.min(RUN_EVENTS_CONCURRENCY, offsets.length);
        await Promise.all(
          Array.from({ length: workerCount }, async () => {
            while (!aborted) {
              const idx = nextOffsetIndex;
              if (idx >= offsets.length) return;
              nextOffsetIndex += 1;
              const offset = offsets[idx]!;
              if (isRedundantOffset(offset)) continue;
              pagesFetched += 1;
              try {
                const page = await this.fetchRunEventPage(accessToken, runId, offset, {
                  signal: controller.signal,
                });
                if (aborted) return;
                if (!page.hasAllSequences) {
                  throw new Error(invalid);
                }
                pages.push(page);
              } catch (error) {
                if (!aborted) {
                  aborted = true;
                  firstError = error;
                  controller.abort();
                }
                return;
              }
            }
          }),
        );
        if (aborted) {
          throw firstError;
        }
      }
    }

    let coverage = stitchRunEventPages(pages);
    while (!coverage.reachedEnd) {
      if (pagesFetched >= MAX_RUN_EVENT_PAGES) {
        throw new Error(invalid);
      }
      pagesFetched += 1;
      const nextPage = await this.fetchRunEventPage(accessToken, runId, coverage.covered, { kinds: activeKinds });
      pages.push(nextPage);
      coverage = stitchRunEventPages(pages);
    }

    return {
      run: coverage.lastPage.run,
      events: mergeRunEventPages(pages),
      terminal: coverage.lastPage.terminal,
    };
  }

  async getRunEvidence(accessToken: string, runId: string): Promise<{ run_id: string; evidence: EvidenceItem[] }> {
    const payload = await this.operation(accessToken, `/v1/runs/${encodeURIComponent(runId)}/evidence`);
    return sanitizeEvidenceCatalog(payload, runId);
  }

  async getPrVerification(accessToken: string, verificationId: string): Promise<PrVerification> {
    const payload = await this.operation(
      accessToken,
      `/v1/pr-verifications/${encodeURIComponent(verificationId)}`,
    );
    return normalizePrVerification(payload, verificationId);
  }

  async getFreeTierStatus(accessToken: string, workspaceId: string): Promise<FreeTierStatus> {
    const dashboard = await this.operation(accessToken, `/v1/workspaces/${encodeURIComponent(workspaceId)}`);
    return normalizeFreeTierStatus(workspaceId, dashboard);
  }

  async deleteTest(accessToken: string, testId: string): Promise<DeleteTestResult> {
    const payload = await this.operation(accessToken, `/v1/tests/${encodeURIComponent(testId)}`);
    const testRecord = asRecord(payload.test, "QA.army returned an invalid Test record");
    const version = testRecord.version;
    if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
      throw new Error("QA.army returned an invalid Test version");
    }
    await this.operation(accessToken, `/v1/tests/${encodeURIComponent(testId)}`, {
      method: "DELETE",
      version,
    });
    return {
      deleted: true,
      test_id: testId,
      version,
    };
  }

  async testUrl(
    accessToken: string,
    input: TestUrlInput,
    options: TestUrlOptions = {},
  ): Promise<TestUrlOutput> {
    const targetUrl = normalizeTargetUrl(input.url);
    const prompt = input.prompt?.trim() ? input.prompt.trim() : undefined;
    const waitMs = Math.min(
      MAX_TEST_URL_WAIT_MS,
      Math.max(0, input.wait_ms ?? DEFAULT_TEST_URL_WAIT_MS),
    );
    const pollIntervalMs = Math.max(1, options.pollIntervalMs ?? DEFAULT_TEST_URL_POLL_MS);
    const deadline = Date.now() + waitMs;

    const wsKey = input.request_key ? deriveSubIdempotencyKey(input.request_key, "ws") : undefined;
    const prjKey = input.request_key ? deriveSubIdempotencyKey(input.request_key, "prj") : undefined;
    const runKey = input.request_key ? deriveSubIdempotencyKey(input.request_key, "run") : undefined;
    const genKey = input.request_key ? deriveSubIdempotencyKey(input.request_key, "gen") : undefined;

    // A Project names its own Workspace, so list Workspaces only when that answer is missing or incomplete.
    const knownProject = input.project_id ? await this.readProject(accessToken, input.project_id) : undefined;
    const knownSlug = extractWorkspaceSlugFromDashboardUrl(knownProject?.dashboardUrl);
    const workspace =
      knownProject?.workspaceId && knownSlug
        ? { id: knownProject.workspaceId, slug: knownSlug }
        : await this.resolveOrCreateWorkspace(accessToken, targetUrl, input.workspace_id, wsKey);
    const project = knownProject
      ? { ...knownProject, workspaceId: knownProject.workspaceId ?? workspace.id }
      : await this.resolveOrCreateWebProject(accessToken, workspace.id, targetUrl, prjKey);
    const workspaceSlug = workspace.slug ?? extractWorkspaceSlugFromDashboardUrl(project.dashboardUrl);

    if (!prompt) {
      const existingTest = await this.findExistingRunnableWebTest(accessToken, project.id);
      if (existingTest) {
        const run = await this.startAndPollRun(
          accessToken,
          existingTest.id,
          deadline,
          pollIntervalMs,
          runKey,
        );
        return testUrlOutputSchema.parse({
          mode: "existing_test_run",
          status: run.status,
          workspace_id: project.workspaceId,
          project_id: project.id,
          test_id: existingTest.id,
          run_id: run.id,
          run_url: run.run_url,
          run,
          next_step: TERMINAL_RUN_STATUSES.has(run.status)
            ? `Always share run_url (${run.run_url}) directly with the user so they can open the Run page to inspect failures, screenshots, and replay (or call runs_evidence for artifact hashes).`
            : `Run is in progress. Share run_url (${run.run_url}) with the user and call runs_get with run_id to check progress and the final verdict.`,
        });
      }
    }

    let generation: Record<string, unknown>;
    try {
      const createdGen = await this.operation(
        accessToken,
        `/v1/projects/${encodeURIComponent(project.id)}/test-generations`,
        {
          method: "POST",
          body: { brief: prompt ?? null },
          ...(genKey ? { idempotencyKey: genKey } : {}),
        },
      );
      generation = asRecord(createdGen.test_generation, "QA.army returned an invalid test generation");
    } catch (error) {
      if (error instanceof QaArmyApiError && error.status === 403 && error.code === "internal_operation") {
        return this.createAndRunStarterTest(accessToken, {
          workspaceId: project.workspaceId,
          projectId: project.id,
          targetUrl,
          prompt,
          deadline,
          pollIntervalMs,
          requestKey: input.request_key,
        });
      }
      throw error;
    }

    const genIdParsed = testGenerationIdSchema.safeParse(generation.id);
    if (!genIdParsed.success) {
      throw new Error("QA.army returned an invalid test generation ID");
    }
    const generationId = genIdParsed.data;

    let generationDelayMs = pollIntervalMs;
    while (
      typeof generation.status === "string" &&
      ACTIVE_GENERATION_STATUSES.has(generation.status) &&
      Date.now() < deadline
    ) {
      const sleepMs = Math.min(generationDelayMs, Math.max(0, deadline - Date.now()));
      if (sleepMs <= 0) break;
      await sleep(sleepMs);
      generationDelayMs = pollIntervalMs;
      try {
        const polled = await this.operation(accessToken, `/v1/test-generations/${encodeURIComponent(generationId)}`);
        generation = asRecord(polled.test_generation, "QA.army returned an invalid test generation");
      } catch (error) {
        generationDelayMs = rateLimitDelayMs(error, pollIntervalMs);
      }
    }

    const liveWatchUrl = buildPreparationWatchUrl(workspaceSlug, project.id, generationId);
    const exploreRunId =
      typeof generation.explore_run_id === "string" && exploreRunIdSchema.safeParse(generation.explore_run_id).success
        ? generation.explore_run_id
        : null;
    const reconSummary =
      generation.recon_summary && typeof generation.recon_summary === "object" && !Array.isArray(generation.recon_summary)
        ? (generation.recon_summary as Record<string, unknown>)
        : null;
    const generatedTestId =
      typeof generation.test_id === "string" && testIdSchema.safeParse(generation.test_id).success
        ? generation.test_id
        : null;

    if (generation.status === "FAILED") {
      const errCode = typeof generation.error_code === "string" ? sanitizeSafeText(generation.error_code, 80) : undefined;
      throw new QaArmyApiError(
        422,
        "test_generation_failed",
        errCode ? `Onboarding test generation failed (${errCode}).` : "Onboarding test generation failed.",
      );
    }

    if (generation.status === "READY" && generatedTestId) {
      const run = await this.startAndPollRun(
        accessToken,
        generatedTestId,
        deadline,
        pollIntervalMs,
        runKey,
      );
      return testUrlOutputSchema.parse({
        mode: "generated_test_run",
        status: run.status,
        workspace_id: project.workspaceId,
        project_id: project.id,
        generation_id: generationId,
        ...(exploreRunId ? { explore_run_id: exploreRunId } : {}),
        test_id: generatedTestId,
        run_id: run.id,
        run_url: run.run_url,
        run,
        live_watch_url: liveWatchUrl,
        ...(reconSummary ? { recon_summary: reconSummary } : {}),
        next_step: TERMINAL_RUN_STATUSES.has(run.status)
          ? `Always share run_url (${run.run_url}) directly with the user so they can open the Run page to inspect failures, screenshots, and replay (or call runs_evidence for artifact hashes).`
          : `Starter Test was generated and its Run is in progress. Share run_url (${run.run_url}) with the user and call runs_get with run_id for the final verdict.`,
      });
    }

    return testUrlOutputSchema.parse({
      mode: "onboarding_generation",
      status: typeof generation.status === "string" ? generation.status : "QUEUED",
      workspace_id: project.workspaceId,
      project_id: project.id,
      generation_id: generationId,
      explore_run_id: exploreRunId,
      ...(generatedTestId ? { test_id: generatedTestId } : {}),
      recon_summary: reconSummary,
      live_watch_url: liveWatchUrl,
      next_step:
        "Onboarding browser exploration is running. Open live_watch_url to watch live, or call test_url again with the same url and project_id (or tests_list) once generation completes.",
    });
  }

  private async resolveOrCreateWorkspace(
    accessToken: string,
    targetUrl: URL,
    workspaceId?: string,
    idempotencyKey?: string,
  ): Promise<{ readonly id: string; readonly slug?: string }> {
    if (workspaceId) {
      return { id: workspaceId };
    }
    const listPayload = await this.operation(accessToken, "/v1/workspaces");
    const rawWorkspaces = Array.isArray(listPayload.workspaces) ? listPayload.workspaces : [];
    const active = rawWorkspaces.filter(
      (item): item is Record<string, unknown> =>
        Boolean(item) && typeof item === "object" && !Array.isArray(item) && (item as Record<string, unknown>).archived_at == null,
    );
    const chosen = active.find((item) => item.starred === true) ?? active[0];
    if (chosen && typeof chosen.id === "string" && workspaceIdSchema.safeParse(chosen.id).success) {
      return {
        id: chosen.id,
        ...(typeof chosen.slug === "string" && chosen.slug.length > 0 ? { slug: chosen.slug } : {}),
      };
    }

    const hostLabel = deriveHostLabel(targetUrl);
    const slug = deriveWorkspaceSlug(targetUrl);
    const created = await this.operation(accessToken, "/v1/workspaces", {
      method: "POST",
      body: {
        display_name: "QA.army User",
        name: `${hostLabel} QA`.slice(0, 80),
        slug,
      },
      ...(idempotencyKey ? { idempotencyKey } : {}),
    });
    const ws = asRecord(created.workspace, "QA.army returned an invalid Workspace");
    const parsedId = workspaceIdSchema.parse(ws.id);
    return {
      id: parsedId,
      ...(typeof ws.slug === "string" && ws.slug.length > 0 ? { slug: ws.slug } : { slug }),
    };
  }

  private async readProject(
    accessToken: string,
    projectId: string,
  ): Promise<{ readonly id: string; readonly workspaceId?: string; readonly dashboardUrl?: string }> {
    const payload = await this.operation(accessToken, `/v1/projects/${encodeURIComponent(projectId)}`);
    const project = asRecord(payload.project, "QA.army returned an invalid Project");
    const workspaceId = workspaceIdSchema.safeParse(project.workspace_id);
    return {
      id: projectId,
      ...(workspaceId.success ? { workspaceId: workspaceId.data } : {}),
      ...(typeof project.project_dashboard_url === "string" ? { dashboardUrl: project.project_dashboard_url } : {}),
    };
  }

  private async resolveOrCreateWebProject(
    accessToken: string,
    workspaceId: string,
    targetUrl: URL,
    idempotencyKey?: string,
  ): Promise<{ readonly id: string; readonly workspaceId: string; readonly dashboardUrl?: string }> {
    const listPayload = await this.operation(accessToken, `/v1/workspaces/${encodeURIComponent(workspaceId)}/projects`);
    const rawProjects = Array.isArray(listPayload.projects) ? listPayload.projects : [];
    const activeWebProjects = rawProjects.filter(
      (item): item is Record<string, unknown> =>
        Boolean(item) &&
        typeof item === "object" &&
        !Array.isArray(item) &&
        (item as Record<string, unknown>).archived_at == null &&
        (item as Record<string, unknown>).type === "web",
    );

    const normalizedTargetHref = normalizeComparableUrl(targetUrl);
    const exactMatch = activeWebProjects.find((item) => {
      if (typeof item.target_label !== "string") return false;
      try {
        return normalizeComparableUrl(new URL(item.target_label)) === normalizedTargetHref;
      } catch {
        return false;
      }
    });
    const originMatch =
      exactMatch ??
      activeWebProjects.find((item) => {
        if (typeof item.target_label !== "string") return false;
        try {
          return new URL(item.target_label).origin === targetUrl.origin;
        } catch {
          return false;
        }
      });

    if (originMatch && typeof originMatch.id === "string" && projectIdSchema.safeParse(originMatch.id).success) {
      return {
        id: originMatch.id,
        workspaceId,
        ...(typeof originMatch.project_dashboard_url === "string"
          ? { dashboardUrl: originMatch.project_dashboard_url }
          : {}),
      };
    }

    const created = await this.operation(accessToken, `/v1/workspaces/${encodeURIComponent(workspaceId)}/projects`, {
      method: "POST",
      body: {
        name: deriveProjectName(targetUrl),
        type: "web",
        target: { url: targetUrl.toString() },
      },
      ...(idempotencyKey ? { idempotencyKey } : {}),
    });
    const project = asRecord(created.project, "QA.army returned an invalid Project");
    const parsedId = projectIdSchema.parse(project.id);
    return {
      id: parsedId,
      workspaceId,
      ...(typeof project.project_dashboard_url === "string" ? { dashboardUrl: project.project_dashboard_url } : {}),
    };
  }

  private async findExistingRunnableWebTest(
    accessToken: string,
    projectId: string,
  ): Promise<{ readonly id: string } | undefined> {
    const payload = await this.operation(accessToken, `/v1/projects/${encodeURIComponent(projectId)}/tests`);
    const rawTests = Array.isArray(payload.tests) ? payload.tests : [];
    for (const item of rawTests) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const record = item as Record<string, unknown>;
      if (record.enabled !== true) continue;
      if (record.native_target != null) continue;
      if (typeof record.platform === "string" && record.platform !== "web") continue;
      if (typeof record.id === "string" && testIdSchema.safeParse(record.id).success) {
        return { id: record.id };
      }
    }
    return undefined;
  }

  private async createAndRunStarterTest(
    accessToken: string,
    params: {
      readonly workspaceId: string;
      readonly projectId: string;
      readonly targetUrl: URL;
      readonly prompt: string | undefined;
      readonly deadline: number;
      readonly pollIntervalMs: number;
      readonly requestKey: string | undefined;
    },
  ): Promise<TestUrlOutput> {
    const testName = params.prompt
      ? params.prompt.slice(0, 100)
      : `Verify ${deriveHostLabel(params.targetUrl)}`.slice(0, 100);
    const assertion = params.prompt
      ? `Verify ${params.prompt}`.slice(0, 1000)
      : `Verify ${params.targetUrl.hostname} loads primary visible content without errors`;
    const testKey = params.requestKey ? deriveSubIdempotencyKey(params.requestKey, "tst") : undefined;
    const runKey = params.requestKey ? deriveSubIdempotencyKey(params.requestKey, "run") : undefined;
    const createdTestPayload = await this.operation(
      accessToken,
      `/v1/projects/${encodeURIComponent(params.projectId)}/tests`,
      {
        method: "POST",
        body: {
          name: testName,
          enabled: true,
          allow_web_search: false,
          deep_thinking: false,
          steps: [
            { type: "act", instruction: `Open ${params.targetUrl.toString()}`, enabled: true },
            { type: "assert", instruction: assertion, enabled: true },
          ],
        },
        ...(testKey ? { idempotencyKey: testKey } : {}),
      },
    );
    const createdTest = asRecord(createdTestPayload.test, "QA.army returned an invalid Test");
    const testId = testIdSchema.parse(createdTest.id);
    const run = await this.startAndPollRun(
      accessToken,
      testId,
      params.deadline,
      params.pollIntervalMs,
      runKey,
    );
    return testUrlOutputSchema.parse({
      mode: "starter_test_run",
      status: run.status,
      workspace_id: params.workspaceId,
      project_id: params.projectId,
      test_id: testId,
      run_id: run.id,
      run_url: run.run_url,
      run,
      next_step: TERMINAL_RUN_STATUSES.has(run.status)
        ? `Always share run_url (${run.run_url}) directly with the user so they can open the Run page to inspect failures, screenshots, and replay (or call runs_evidence for artifact hashes).`
        : `Starter Test created and Run is in progress. Share run_url (${run.run_url}) with the user and call runs_get with run_id for the final verdict.`,
    });
  }

  private async startAndPollRun(
    accessToken: string,
    testId: string,
    deadline: number,
    pollIntervalMs: number,
    requestKey?: string,
  ): Promise<RunReceipt> {
    const created = await this.createRun(accessToken, testId, requestKey);
    let current =
      created.status === "READY"
        ? await this.startRun(accessToken, created.id, deriveStartRunIdempotencyKey(created.id, requestKey))
        : created;

    let polled = false;
    while (!TERMINAL_RUN_STATUSES.has(current.status) && Date.now() < deadline) {
      polled = true;
      let delayMs = pollIntervalMs;
      try {
        current = await this.readRunStatus(accessToken, current.id);
      } catch (error) {
        delayMs = rateLimitDelayMs(error, pollIntervalMs);
      }
      if (TERMINAL_RUN_STATUSES.has(current.status)) break;
      await sleep(Math.min(delayMs, Math.max(0, deadline - Date.now())));
    }
    // Step outcomes need the event ledger, so read it once, when the Run settles or the wait ends.
    return polled ? this.getRun(accessToken, current.id) : current;
  }

  /** Read the Run without its event ledger. Any failure but a rate limit falls back to the full read. */
  private async readRunStatus(accessToken: string, runId: string): Promise<RunReceipt> {
    try {
      const payload = await this.operation(accessToken, `/v1/runs/${encodeURIComponent(runId)}`);
      return parseRunReceipt(payload.run);
    } catch (error) {
      if (error instanceof QaArmyApiError && error.status === 429) throw error;
      return this.getRun(accessToken, runId);
    }
  }

  private async call(
    accessToken: string,
    path: string,
    options: ApiRequestOptions,
  ): Promise<unknown> {
    if (!accessToken || accessToken.trim().length === 0) {
      throw new QaArmyApiError(401, "missing_token", "Sign in through WorkOS OAuth to access QA.army.");
    }
    const method = options.method ?? "GET";
    const normalizedPath = path.startsWith("/") ? path : `/${path}`;
    const url = `${this.baseUrl}${normalizedPath}`;

    const headers: Record<string, string> = {
      accept: options.accept ?? "application/json",
      authorization: `Bearer ${accessToken}`,
    };
    if (options.body !== undefined) {
      headers["content-type"] = "application/json";
    }
    if (options.idempotencyKey || method === "POST") {
      headers["idempotency-key"] = options.idempotencyKey ?? globalThis.crypto.randomUUID();
    }
    if (options.version !== undefined) {
      headers["if-match"] = String(options.version);
    }

    const response = await this.requestFn(url, {
      method,
      redirect: "error",
      headers,
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
    });

    if (!response.ok) {
      let code: string | undefined;
      let remediation: string | undefined;
      if (response.status === 400 || response.status === 403 || response.status === 409 || response.status === 422 || response.status === 429 || response.status === 503) {
        try {
          const errPayload = asRecord(await response.json(), "error");
          if (typeof errPayload.code === "string" && /^[a-z][a-z0-9_]{1,63}$/.test(errPayload.code)) {
            code = errPayload.code;
          }
          const rawMessage =
            typeof errPayload.message === "string"
              ? errPayload.message
              : typeof errPayload.detail === "string"
                ? errPayload.detail
                : typeof errPayload.remediation === "string"
                  ? errPayload.remediation
                  : typeof errPayload.title === "string"
                    ? errPayload.title // The REST API sends problem+json, which carries its reason in `title`.
                    : undefined;
          if (rawMessage) {
            remediation = sanitizeSafeText(rawMessage, 240);
          }
        } catch {
          // Ignore malformed error body and fall through with safe status error.
        }
      } else {
        await response.body?.cancel().catch(() => undefined);
      }
      if (response.status === 403 && code === "agent_capability_denied" && !remediation) {
        remediation = "This operation is outside the current credential capability.";
      }
      const retryAfterMs = response.status === 429 ? parseRetryAfterMs(response.headers.get("retry-after")) : undefined;
      throw new QaArmyApiError(response.status, code, remediation, retryAfterMs);
    }

    if (response.status === 204) {
      return undefined;
    }
    return response.json();
  }
}

export function parseRunReceipt(value: unknown, steps?: readonly StepOutcome[]): RunReceipt {
  const run = asRecord(value, "QA.army returned an invalid Run receipt");
  const validatedUrl = validateAppRunUrl(run);
  const durationMs = computeDurationMs(run);
  const parsed = runReceiptSchema.safeParse({
    id: run.id,
    status: run.status,
    workspace_id: run.workspace_id,
    project_id: run.project_id,
    test_group_id: run.test_group_id ?? null,
    test_id: run.test_id,
    run_url: validatedUrl,
    context_schema_version: run.context_schema_version,
    ...(run.test_version !== undefined ? { test_version: run.test_version } : {}),
    context_hash: run.context_hash,
    resolved_at: run.resolved_at,
    ...(typeof run.started_at === "string" || run.started_at === null ? { started_at: run.started_at } : {}),
    completed_at: run.completed_at ?? null,
    cancellation_requested_at: run.cancellation_requested_at ?? null,
    ...(durationMs !== undefined ? { duration_ms: durationMs } : {}),
    outcome_summary: typeof run.outcome_summary === "string" ? sanitizeSafeText(run.outcome_summary, 1000) : null,
    ...(steps ? { steps } : {}),
    ...(typeof run.evidence_count === "number" && Number.isInteger(run.evidence_count)
      ? { evidence_count: run.evidence_count }
      : {}),
    ...(run.confirmed_bug && typeof run.confirmed_bug === "object" && !Array.isArray(run.confirmed_bug)
      ? { confirmed_bug: run.confirmed_bug }
      : {}),
  });

  if (!parsed.success) {
    throw new Error("QA.army returned an invalid Run receipt");
  }
  return parsed.data;
}

function validateAppRunUrl(run: Readonly<Record<string, unknown>>): string {
  if (typeof run.run_url !== "string") {
    throw new Error("QA.army returned an invalid Run URL");
  }
  const url = new URL(run.run_url);
  const expectedSuffix = `/projects/${String(run.project_id)}/tests/${String(run.test_id)}/runs/${String(run.id)}`;
  if (
    url.origin !== APP_ORIGIN ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !/^\/dashboard\/[^/]+\/projects\//.test(url.pathname) ||
    !url.pathname.endsWith(expectedSuffix)
  ) {
    throw new Error("QA.army returned an invalid Run URL");
  }
  return url.toString();
}

function computeDurationMs(run: Readonly<Record<string, unknown>>): number | null | undefined {
  if (typeof run.duration_ms === "number" && Number.isInteger(run.duration_ms) && run.duration_ms >= 0) {
    return run.duration_ms;
  }
  const startRaw = typeof run.started_at === "string" ? run.started_at : null;
  const endRaw = typeof run.completed_at === "string" ? run.completed_at : null;
  if (!startRaw || !endRaw) return null;
  const diff = Date.parse(endRaw) - Date.parse(startRaw);
  return Number.isFinite(diff) && diff >= 0 ? Math.round(diff) : null;
}

/**
 * Project only immutable evidence metadata (IDs, SHA-256 hashes, byte sizes, timestamps).
 * Never forward signed S3/storage URLs or download capabilities.
 */
export function sanitizeEvidenceCatalog(
  value: unknown,
  runId: string,
): { run_id: string; evidence: EvidenceItem[] } {
  const body = asRecord(value, "QA.army returned an invalid evidence catalog");
  if (!Array.isArray(body.evidence) || body.evidence.length > 512) {
    throw new Error("QA.army returned an invalid evidence catalog");
  }
  const evidence = body.evidence.map((raw) => {
    const item = asRecord(raw, "QA.army returned invalid evidence metadata");
    const candidate = {
      evidence_id: item.evidence_id,
      run_id: item.run_id,
      attempt: item.attempt,
      replay_part: item.replay_part ?? null,
      type: item.type,
      media_type: item.media_type,
      sha256: item.sha256,
      byte_size: item.byte_size,
      captured_at: item.captured_at,
    };
    const parsed = evidenceItemSchema.safeParse(candidate);
    if (!parsed.success || parsed.data.run_id !== runId || !Number.isFinite(Date.parse(parsed.data.captured_at))) {
      throw new Error("QA.army returned invalid evidence metadata");
    }
    if (
      parsed.data.type === "replay"
        ? parsed.data.replay_part === null || !["video/mp4", "video/webm"].includes(parsed.data.media_type)
        : parsed.data.replay_part !== null
    ) {
      throw new Error("QA.army returned invalid evidence metadata");
    }
    return parsed.data;
  });
  return { run_id: runId, evidence };
}

function canonicalPlanCaps(planName: string | null): {
  readonly savedTestsLimit: number | null;
  readonly maxConcurrentRuns: number | null;
  readonly maxFixDraftPrs: number | null;
} {
  switch (planName?.trim().toLowerCase()) {
    case "free":
      return {
        savedTestsLimit: CANONICAL_FREE_TIER.savedTestsLimit,
        maxConcurrentRuns: CANONICAL_FREE_TIER.maxConcurrentRuns,
        maxFixDraftPrs: CANONICAL_FREE_TIER.maxFixDraftPrs,
      };
    case "hobby":
    case "starter":
      return { savedTestsLimit: null, maxConcurrentRuns: 2, maxFixDraftPrs: null };
    case "startup":
    case "pro":
      return { savedTestsLimit: null, maxConcurrentRuns: 5, maxFixDraftPrs: null };
    case "boost":
    case "dedicated":
      return { savedTestsLimit: null, maxConcurrentRuns: 15, maxFixDraftPrs: null };
    default:
      return { savedTestsLimit: null, maxConcurrentRuns: null, maxFixDraftPrs: null };
  }
}

function readOptionalIntCap(
  usage: Readonly<Record<string, unknown>> | undefined,
  key: string,
  fallback: number | null,
  minValue: 0 | 1,
): number | null {
  if (usage && Object.prototype.hasOwnProperty.call(usage, key)) {
    const raw = usage[key];
    if (raw === null) return null;
    if (typeof raw === "number" && Number.isInteger(raw) && raw >= minValue) {
      return raw;
    }
    return null;
  }
  return fallback;
}

export function normalizeFreeTierStatus(
  workspaceId: string,
  dashboard: Readonly<Record<string, unknown>>,
): FreeTierStatus {
  const workspace =
    dashboard.workspace && typeof dashboard.workspace === "object" && !Array.isArray(dashboard.workspace)
      ? (dashboard.workspace as Readonly<Record<string, unknown>>)
      : {};
  const usage =
    dashboard.usage && typeof dashboard.usage === "object" && !Array.isArray(dashboard.usage)
      ? (dashboard.usage as Readonly<Record<string, unknown>>)
      : undefined;

  const slug = typeof workspace.slug === "string" && workspace.slug.length > 0 ? workspace.slug : workspaceId;
  const name = typeof workspace.name === "string" && workspace.name.length > 0 ? workspace.name : "Workspace";
  const planName =
    usage && typeof usage.plan_name === "string" && usage.plan_name.trim().length > 0
      ? usage.plan_name.trim()
      : null;

  const rawUsageStatus =
    usage && typeof usage.usage_status === "string" && usage.usage_status.length > 0
      ? usage.usage_status
      : usage && typeof usage.status === "string" && usage.status.length > 0
        ? usage.status
        : undefined;

  const rawIncludedRuns = usage ? readNonNegInt(usage.included_runs) ?? null : null;
  const rawRunsConsumed = usage ? readNonNegInt(usage.runs_consumed) ?? null : null;
  const rawRunsReserved = usage ? readNonNegInt(usage.runs_reserved) ?? null : null;
  const rawRunsRemaining = usage
    ? readNonNegInt(usage.runs_remaining) ??
      (rawIncludedRuns !== null && rawRunsConsumed !== null && rawRunsReserved !== null
        ? Math.max(0, rawIncludedRuns - rawRunsConsumed - rawRunsReserved)
        : null)
    : null;
  const hasAuthoritativeAllowance =
    rawUsageStatus === "AUTHORITATIVE" && rawIncludedRuns !== null && rawRunsRemaining !== null;
  const usageStatus = hasAuthoritativeAllowance ? "AUTHORITATIVE" : "UNAVAILABLE";

  const includedRuns = hasAuthoritativeAllowance ? rawIncludedRuns : null;
  const runsConsumed = hasAuthoritativeAllowance ? rawRunsConsumed : null;
  const runsReserved = hasAuthoritativeAllowance ? rawRunsReserved : null;
  const runsRemaining = hasAuthoritativeAllowance ? rawRunsRemaining : null;

  const planCaps =
    usageStatus === "AUTHORITATIVE"
      ? canonicalPlanCaps(planName)
      : { savedTestsLimit: null, maxConcurrentRuns: null, maxFixDraftPrs: null };

  const savedTestsLimit = readOptionalIntCap(usage, "saved_tests_limit", planCaps.savedTestsLimit, 1);
  const savedTestsUsed = usage ? readNonNegInt(usage.saved_tests_used) ?? null : null;
  const maxConcurrentRuns = readOptionalIntCap(usage, "max_concurrent_runs", planCaps.maxConcurrentRuns, 1);
  const maxFixDraftPrs = readOptionalIntCap(usage, "max_fix_draft_prs", planCaps.maxFixDraftPrs, 0);
  const resetsAt = usage && typeof usage.resets_at === "string" ? usage.resets_at : null;

  return freeTierStatusOutputSchema.parse({
    workspace_id: workspaceId,
    workspace_slug: slug,
    workspace_name: name,
    workspace_url: `${APP_ORIGIN}/dashboard/${encodeURIComponent(slug)}/projects`,
    plan_name: planName,
    usage_status: usageStatus,
    saved_tests_limit: savedTestsLimit,
    saved_tests_used: savedTestsUsed,
    included_runs_limit: includedRuns,
    runs_consumed: runsConsumed,
    runs_reserved: runsReserved,
    runs_remaining: runsRemaining,
    max_concurrent_runs: maxConcurrentRuns,
    max_fix_draft_prs: maxFixDraftPrs,
    resets_at: resetsAt,
  });
}

const MAX_PR_VERIFICATION_RUNS = 50;

function normalizePrRunEntry(
  entry: Readonly<Record<string, unknown>>,
  defaultSuite: "regression" | "dynamic" | undefined,
): PrVerification["runs"][number] {
  let normalizedRunId: string | null;
  if (entry.run_id === null) {
    const testParsed = testIdSchema.safeParse(entry.test_id);
    if (!testParsed.success) {
      throw new Error("QA.army returned an invalid PR verification");
    }
    normalizedRunId = null;
  } else {
    const runIdCandidate = typeof entry.run_id === "string" ? entry.run_id : entry.id;
    const runIdParsed = runIdSchema.safeParse(runIdCandidate);
    if (!runIdParsed.success) {
      throw new Error("QA.army returned an invalid PR verification");
    }
    normalizedRunId = runIdParsed.data;
  }

  const rawTestName =
    typeof entry.test_name === "string"
      ? entry.test_name
      : typeof entry.name === "string"
        ? entry.name
        : undefined;
  const suite =
    entry.suite === "regression" || entry.suite === "dynamic" ? entry.suite : defaultSuite;
  const safeRunUrl =
    typeof entry.run_url === "string" && entry.run_url.startsWith(`${APP_ORIGIN}/`) ? entry.run_url : undefined;
  const status =
    typeof entry.status === "string" && entry.status.length > 0
      ? entry.status
      : normalizedRunId === null
        ? "PENDING"
        : "UNKNOWN";

  return {
    run_id: normalizedRunId,
    ...(typeof entry.test_id === "string" ? { test_id: entry.test_id } : {}),
    ...(rawTestName !== undefined ? { test_name: sanitizeSafeText(rawTestName, 120) } : {}),
    ...(suite ? { suite } : {}),
    status,
    ...(safeRunUrl ? { run_url: safeRunUrl } : {}),
    ...(typeof entry.outcome_summary === "string"
      ? { outcome_summary: sanitizeSafeText(entry.outcome_summary, 400) }
      : entry.outcome_summary === null
        ? { outcome_summary: null }
        : {}),
  };
}

function summarizeRegressionStatus(regressionRuns: readonly PrVerification["runs"][number][]): string | null {
  if (regressionRuns.length === 0) return null;
  const statuses = regressionRuns.map((run) => run.status.toUpperCase());
  if (statuses.some((s) => s === "FAILED")) return "FAILED";
  if (statuses.some((s) => s === "ERROR")) return "ERROR";
  if (statuses.some((s) => s === "CANCELLED")) return "CANCELLED";
  if (statuses.some((s) => s === "RUNNING" || s === "PROVISIONING" || s === "QUEUED")) return "RUNNING";
  if (statuses.some((s) => s === "READY" || s === "PENDING")) return "PENDING";
  if (statuses.every((s) => s === "PASSED")) return "PASSED";
  return "UNKNOWN";
}

function deriveOverallVerdict(
  status: string,
  regressionStatus: string | null,
): string | null {
  const dyn = status.toUpperCase();
  const reg = regressionStatus?.toUpperCase() ?? null;
  if (dyn === "FAILED" || reg === "FAILED") return "FAILED";
  if (dyn === "ERROR" || dyn === "POLICY_BLOCKED" || reg === "ERROR") return "ERROR";
  if (dyn === "CANCELLED" || reg === "CANCELLED") return "CANCELLED";
  if (dyn === "PASSED" && (reg === null || reg === "PASSED")) return "PASSED";
  if (dyn === "PASSED" && (reg === "RUNNING" || reg === "PENDING")) return reg;
  return status || null;
}

export function normalizePrVerification(
  payload: Readonly<Record<string, unknown>>,
  fallbackId: string,
): PrVerification {
  const recordObj =
    payload.verification && typeof payload.verification === "object" && !Array.isArray(payload.verification)
      ? (payload.verification as Readonly<Record<string, unknown>>)
      : payload;

  const id = typeof recordObj.id === "string" ? recordObj.id : fallbackId;
  const projectParsed = projectIdSchema.safeParse(recordObj.project_id);
  if (!projectParsed.success) {
    throw new Error("QA.army returned an invalid PR verification");
  }
  const projectId = projectParsed.data;

  const hasRegressionArray = Array.isArray(recordObj.regression_runs);
  const rawRegressionRuns = hasRegressionArray ? (recordObj.regression_runs as unknown[]) : [];
  const rawDynamicRuns = Array.isArray(recordObj.runs) ? recordObj.runs : [];

  const regressionRuns = rawRegressionRuns
    .filter((entry): entry is Record<string, unknown> => !!entry && typeof entry === "object" && !Array.isArray(entry))
    .map((entry) => normalizePrRunEntry(entry, "regression"));
  const dynamicRuns = rawDynamicRuns
    .filter((entry): entry is Record<string, unknown> => !!entry && typeof entry === "object" && !Array.isArray(entry))
    .map((entry) => normalizePrRunEntry(entry, hasRegressionArray ? "dynamic" : undefined));

  const runs = [...regressionRuns, ...dynamicRuns];

  const appUrl =
    typeof recordObj.app_url === "string" && recordObj.app_url.startsWith(`${APP_ORIGIN}/`)
      ? recordObj.app_url
      : `${APP_ORIGIN}/dashboard`;

  const status = typeof recordObj.status === "string" ? recordObj.status : "UNKNOWN";
  const repository =
    typeof recordObj.repository === "string" && recordObj.repository.length > 0
      ? recordObj.repository
      : typeof recordObj.repository_full_name === "string" && recordObj.repository_full_name.length > 0
        ? recordObj.repository_full_name
        : null;
  const regressionStatus =
    typeof recordObj.regression_status === "string"
      ? recordObj.regression_status
      : summarizeRegressionStatus(regressionRuns);
  const dynamicStatus =
    typeof recordObj.dynamic_status === "string"
      ? recordObj.dynamic_status
      : typeof recordObj.status === "string" && recordObj.status !== "COMPLETED"
        ? recordObj.status
        : null;
  const verdict =
    typeof recordObj.verdict === "string"
      ? recordObj.verdict
      : typeof recordObj.status === "string" && recordObj.status !== "COMPLETED"
        ? deriveOverallVerdict(status, regressionStatus)
        : null;

  const totalRuns = runs.length;
  const boundedRuns = runs.slice(0, MAX_PR_VERIFICATION_RUNS);

  return prVerificationOutputSchema.parse({
    id,
    project_id: projectId,
    status,
    verdict,
    pr_number: typeof recordObj.pr_number === "number" && Number.isInteger(recordObj.pr_number) ? recordObj.pr_number : null,
    head_sha: typeof recordObj.head_sha === "string" ? recordObj.head_sha : null,
    repository,
    regression_status: regressionStatus,
    dynamic_status: dynamicStatus,
    runs: boundedRuns,
    total_runs: totalRuns,
    truncated: totalRuns > MAX_PR_VERIFICATION_RUNS,
    app_url: appUrl,
    human_review_note: "Verification evidence reflects observed Runs on this PR head; human reviewers approve and merge pull requests.",
  });
}

function stitchRunEventPages(pages: readonly RunEventPage[]): {
  readonly covered: number;
  readonly lastPage: RunEventPage;
  readonly reachedEnd: boolean;
} {
  const sorted = [...pages].sort((left, right) => left.after - right.after || right.nextAfter - left.nextAfter);
  let lastPage = sorted[0]!;
  let covered = lastPage.nextAfter;
  let maxHighWatermark = 0;
  for (const page of sorted) {
    if (page.highWatermark !== undefined && page.highWatermark > maxHighWatermark) {
      maxHighWatermark = page.highWatermark;
    }
  }

  for (let i = 1; i < sorted.length; i += 1) {
    const page = sorted[i]!;
    if (page.after > covered) {
      break;
    }
    if (page.nextAfter > covered) {
      covered = page.nextAfter;
      lastPage = page;
    } else if (
      page.nextAfter === covered &&
      !page.hasMore &&
      (lastPage.hasMore ||
        (page.highWatermark ?? 0) > (lastPage.highWatermark ?? 0) ||
        (page.terminal && !lastPage.terminal))
    ) {
      lastPage = page;
    }
  }

  const staleSnapshot = lastPage.highWatermark !== undefined && lastPage.highWatermark < maxHighWatermark;
  return {
    covered,
    lastPage,
    reachedEnd: !lastPage.hasMore && !staleSnapshot,
  };
}

function mergeRunEventPages(pages: readonly RunEventPage[]): Record<string, unknown>[] {
  const sortedPages = [...pages].sort((left, right) => left.after - right.after || right.nextAfter - left.nextAfter);
  const bySequence = new Map<number, Record<string, unknown>>();
  const unsequenced: Record<string, unknown>[] = [];
  for (const page of sortedPages) {
    for (const event of page.events) {
      const seq = readNonNegInt(event.sequence);
      if (seq !== undefined) {
        if (!bySequence.has(seq)) {
          bySequence.set(seq, event);
        }
      } else {
        unsequenced.push(event);
      }
    }
  }
  const merged = [...bySequence.entries()]
    .sort((left, right) => left[0] - right[0])
    .map(([, event]) => event);
  return unsequenced.length > 0 ? [...merged, ...unsequenced] : merged;
}

function asRecord(value: unknown, message: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(message);
  }
  return value as Record<string, unknown>;
}

function readNonNegInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined;
}

function normalizeTargetUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new QaArmyApiError(400, "invalid_url", "Provide a valid http:// or https:// URL.");
  }
  if ((parsed.protocol !== "https:" && parsed.protocol !== "http:") || parsed.username || parsed.password) {
    throw new QaArmyApiError(400, "invalid_url", "Provide a valid http:// or https:// URL without embedded credentials.");
  }
  return parsed;
}

function normalizeComparableUrl(url: URL): string {
  const pathname = url.pathname === "/" ? "" : url.pathname.replace(/\/+$/, "");
  return `${url.origin}${pathname}${url.search}`;
}

function deriveHostLabel(url: URL): string {
  const bare = url.hostname.replace(/^www\./i, "");
  return bare || "web-app";
}

function deriveWorkspaceSlug(url: URL): string {
  const cleaned = deriveHostLabel(url)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-");
  const base = cleaned.length >= 2 ? cleaned.slice(0, 38) : "qa-app";
  const suffix = globalThis.crypto.randomUUID().replaceAll("-", "").slice(0, 6);
  const candidate = `${base}-${suffix}`.replace(/-{2,}/g, "-");
  return candidate.length >= 3 ? candidate.slice(0, 48).replace(/-+$/, "") : `qa-${suffix}`;
}

function deriveProjectName(url: URL): string {
  const host = deriveHostLabel(url);
  const pathPart = url.pathname && url.pathname !== "/" ? ` ${url.pathname}` : "";
  return `${host}${pathPart}`.slice(0, 100);
}

function extractWorkspaceSlugFromDashboardUrl(dashboardUrl: string | undefined): string | undefined {
  if (!dashboardUrl) return undefined;
  try {
    const parsed = new URL(dashboardUrl);
    if (parsed.origin !== APP_ORIGIN) return undefined;
    const match = /^\/dashboard\/([^/]+)\/projects\//.exec(parsed.pathname);
    return match?.[1] ? decodeURIComponent(match[1]) : undefined;
  } catch {
    return undefined;
  }
}

function buildPreparationWatchUrl(
  workspaceSlug: string | undefined,
  projectId: string,
  generationId: string,
): string {
  if (workspaceSlug) {
    return `${APP_ORIGIN}/dashboard/${encodeURIComponent(workspaceSlug)}/projects/${encodeURIComponent(projectId)}/preparations/${encodeURIComponent(generationId)}`;
  }
  return `${APP_ORIGIN}/dashboard`;
}

function parseRetryAfterMs(value: string | null): number | undefined {
  const raw = value?.trim();
  if (!raw) return undefined;
  if (/^\d+(?:\.\d+)?$/.test(raw)) return Math.ceil(Number(raw) * 1_000);
  const timestamp = Date.parse(raw);
  return Number.isFinite(timestamp) ? Math.max(0, timestamp - Date.now()) : undefined;
}

/** How long to wait before polling again after a 429. Rethrows every other error. */
function rateLimitDelayMs(error: unknown, pollIntervalMs: number): number {
  if (!(error instanceof QaArmyApiError) || error.status !== 429) throw error;
  return Math.max(pollIntervalMs, error.retryAfterMs ?? DEFAULT_RATE_LIMIT_BACKOFF_MS);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
