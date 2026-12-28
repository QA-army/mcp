import {
  evidenceItemSchema,
  freeTierStatusOutputSchema,
  projectIdSchema,
  prVerificationOutputSchema,
  runIdSchema,
  runReceiptSchema,
  testIdSchema,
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
      throw new QaArmyApiError(response.status, code, remediation);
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
