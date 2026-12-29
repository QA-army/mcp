import type { ApiAccessTokenProvider } from "./cli-auth/agent-access-token.js";
import { evidenceMetadata } from "./evidence-metadata.js";
export interface RunReceipt {
  readonly id: string;
  readonly status: RunStatus;
  readonly workspace_id: string;
  readonly project_id: string;
  readonly test_group_id: string | null;
  readonly test_id: string;
  readonly run_url: string;
  readonly context_schema_version: 1 | 2 | 3 | 4 | 5;
  readonly test_version?: number | null;
  readonly journey?: Readonly<Record<string, unknown>>;
  readonly handoff?: Readonly<Record<string, unknown>>;
  readonly context_hash: string;
  readonly resolved_at: string;
  readonly cancellation_requested_at: string | null;
  readonly completed_at: string | null;
  readonly outcome_summary: string | null;
  readonly confirmed_bug?: Readonly<Record<string, unknown>> | null;
}
type RunStatus = "READY" | "QUEUED" | "PROVISIONING" | "RUNNING" | "PASSED" | "FAILED" | "ERROR" | "CANCELLED";

export class VenkatApi {
  constructor(
    private readonly baseUrl: string,
    private readonly accessToken: string | ApiAccessTokenProvider,
    private readonly request: typeof fetch = fetch,
  ) {}
  create(testId: string, platform?: string) {
    return this.call("/v1/runs", "POST", platform ? { test_id: testId, platform } : { test_id: testId }) as Promise<RunReceipt>;
  }
  list(search: URLSearchParams) { return this.operation(`/v1/runs?${search}`); }
  get(runId: string) { return this.call(`/v1/runs/${encodeURIComponent(runId)}`, "GET") as Promise<RunReceipt>; }
  start(runId: string) { return this.call(`/v1/runs/${encodeURIComponent(runId)}/start`, "POST") as Promise<RunReceipt>; }
  watch(runId: string, after = 0) { return this.call(`/v1/runs/${encodeURIComponent(runId)}/events?after=${after}`, "GET") as Promise<Record<string, unknown>>; }
  cancel(runId: string) { return this.call(`/v1/runs/${encodeURIComponent(runId)}/cancel`, "POST") as Promise<RunReceipt>; }
  async operation(
    path: string,
    method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE" = "GET",
    body?: unknown,
    version?: number,
    idempotencyKey?: string,
  ): Promise<Record<string, unknown>> {
    const value = await this.call(path, method, body, version, idempotencyKey);
    return value === undefined ? { archived: true } : record(value);
  }
  private async call(
    path: string,
    method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
    body?: unknown,
    version?: number,
    idempotencyKey?: string,
  ): Promise<RunReceipt | Record<string, unknown> | undefined> {
    const url = `${this.baseUrl.replace(/\/$/, "")}${path}`;
    const init: RequestInit = {
      method, redirect: "error",
      headers: {
        accept: "application/json",
        ...(body ? { "content-type": "application/json" } : {}),
        ...((idempotencyKey || method === "POST") ? { "idempotency-key": idempotencyKey ?? globalThis.crypto.randomUUID() } : {}),
        ...(version ? { "if-match": String(version) } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    };
    const token = typeof this.accessToken === 'string' ? this.accessToken : await this.accessToken.accessToken();
    let response = await this.request(url,{...init,headers:{...init.headers,authorization:`Bearer ${token}`}});
    if (response.status === 401 && typeof this.accessToken !== 'string') {
      await response.body?.cancel().catch(() => undefined);
      const replacement = await this.accessToken.reexchangeAfterUnauthorized(token);
      response = await this.request(url,{...init,headers:{...init.headers,authorization:`Bearer ${replacement}`}});
    }
    if (!response.ok) {
      const retryAfterMs = response.status === 429 ? parseRetryAfterMs(response.headers.get("retry-after")) : undefined;
      const detail = await readApiError(response);
      throw new ApiError(response.status, detail.code, detail.message, retryAfterMs);
    }
    if (response.status === 204) return undefined;
    const payload = record(await response.json());
    return /^\/v1\/runs\/run_[a-f0-9]{32}\/evidence$/.test(path) ? evidenceMetadata(payload,path.split("/")[3]!)
      : path.startsWith("/v1/runs?") ? parseRunList(payload, new URL(url).searchParams.get("trigger"))
      : path.includes("/events?") ? parseWatch(payload)
      : path === "/v1/runs" || path.startsWith("/v1/runs/") ? parseRun(payload.run) : payload;
  }
}

function parseRun(value: unknown): RunReceipt {
  const run = record(value); const hash = string(run.context_hash);
  if (!isStatus(run.status) || (run.context_schema_version !== 1 && run.context_schema_version !== 2 && run.context_schema_version !== 3 && run.context_schema_version !== 4 && run.context_schema_version !== 5) || !/^sha256:[a-f0-9]{64}$/.test(hash)) {
    throw new Error("QA.army returned an invalid Run receipt");
  }
  return {
    id: string(run.id), status: run.status, workspace_id: string(run.workspace_id),
    project_id: string(run.project_id), test_group_id: run.test_group_id === null ? null : string(run.test_group_id),
    test_id: string(run.test_id), run_url: runUrl(run),
    context_schema_version: run.context_schema_version, context_hash: hash,
    ...(run.test_version !== undefined ? {test_version: frozenTestVersion(run.test_version)} : {}),
    ...(run.journey ? {journey:record(run.journey)} : {}),
    ...(run.handoff && typeof run.handoff === "object" && !Array.isArray(run.handoff) ? { handoff: record(run.handoff) } : {}),
    resolved_at: string(run.resolved_at),
    cancellation_requested_at: nullableString(run.cancellation_requested_at),
    completed_at: nullableString(run.completed_at), outcome_summary: nullableString(run.outcome_summary),
    ...(run.confirmed_bug === null
      ? { confirmed_bug: null }
      : run.confirmed_bug && typeof run.confirmed_bug === "object" && !Array.isArray(run.confirmed_bug)
        ? { confirmed_bug: record(run.confirmed_bug) }
        : {}),
  };
}

function runUrl(run: Readonly<Record<string, unknown>>): string {
  const result = string(run.run_url);
  const url = new URL(result);
  const expectedSuffix = `/projects/${string(run.project_id)}/tests/${string(run.test_id)}/runs/${string(run.id)}`;
  if (url.origin !== "https://app.qa.army" || url.username || url.password || url.search || url.hash
    || !/^\/dashboard\/[^/]+\/projects\//.test(url.pathname) || !url.pathname.endsWith(expectedSuffix)) {
    throw new Error("QA.army returned an invalid Run URL");
  }
  return result;
}

function parseRunList(payload: Record<string, unknown>, trigger: string | null) {
  if (!Array.isArray(payload.runs) || (payload.next_before !== null && typeof payload.next_before !== "string")) {
    throw new Error("QA.army returned an invalid Run list");
  }
  const runs = payload.runs.map(value => {
    const run = record(value);
    if (trigger !== null && run.trigger !== trigger) {
      throw new Error("QA.army returned Run evidence that does not match the requested trigger");
    }
    return { ...run, ...parseRun(run) };
  });
  return { ...payload, runs };
}

function parseWatch(payload: Record<string, unknown>) {
  if (!Array.isArray(payload.events) || typeof payload.terminal !== "boolean" || !Number.isInteger(payload.next_after)) {
    throw new Error("QA.army returned an invalid Run event page");
  }
  const run = record(payload.run);
  const events = payload.events.map(value => {
    const event = record(value);
    if (!Number.isInteger(event.sequence) || typeof event.state !== "string" || typeof event.occurred_at !== "string") {
      throw new Error("QA.army returned an invalid Run event");
    }
    return event;
  });
  return { ...payload, run: { ...run, ...parseRun(run) }, events };
}
function isStatus(value: unknown): value is RunStatus { return typeof value === "string" && ["READY", "QUEUED", "PROVISIONING", "RUNNING", "PASSED", "FAILED", "ERROR", "CANCELLED"].includes(value); }
function nullableString(value: unknown): string | null { return value === null || value === undefined ? null : string(value); }
function record(value: unknown): Record<string, unknown> { if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("QA.army returned an invalid Run receipt"); return value as Record<string, unknown>; }
function string(value: unknown): string { if (typeof value !== "string") throw new Error("QA.army returned an invalid Run receipt"); return value; }

function frozenTestVersion(value: unknown): number | null {
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw new Error('QA.army returned an invalid immutable Test version');
  return value;
}

const detailStatuses = new Set([400, 403, 409, 422, 429, 503]);

async function readApiError(response: Response): Promise<{ code?: string; message?: string }> {
  if (!detailStatuses.has(response.status)) {
    await response.body?.cancel().catch(() => undefined);
    return {};
  }
  try {
    const body = record(await response.json());
    const code = typeof body.code === "string" && /^[a-z][a-z0-9_]{1,63}$/.test(body.code) ? body.code : undefined;
    const raw = [body.message, body.detail, body.remediation, body.title].find((value) => typeof value === "string");
    const message = typeof raw === "string" ? sanitizeApiDetail(raw) : undefined;
    return { ...(code ? { code } : {}), ...(message ? { message } : {}) };
  } catch {
    return {};
  }
}

function sanitizeApiDetail(value: string): string | undefined {
  const cleaned = value
    .replace(/Bearer\s+\S+/gi, "Bearer [REDACTED]")
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[REDACTED_EMAIL]")
    .replace(/[\u0000-\u001f]/g, " ")
    .trim()
    .slice(0, 240);
  return cleaned.length > 0 ? cleaned : undefined;
}

const MAX_RETRY_AFTER_MS = 30_000;

function parseRetryAfterMs(header: string | null): number | undefined {
  if (!header) return undefined;
  const trimmed = header.trim();
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.min(Math.ceil(seconds * 1_000), MAX_RETRY_AFTER_MS);
    }
  }
  const timestamp = Date.parse(trimmed);
  if (Number.isFinite(timestamp)) {
    return Math.max(0, Math.min(timestamp - Date.now(), MAX_RETRY_AFTER_MS));
  }
  return undefined;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code?: string,
    readonly detail?: string,
    readonly retryAfterMs?: number,
  ) {
    const codePart = code ? `, ${code}` : "";
    const capability = code === "agent_capability_denied" && !detail
      ? ": this operation is outside the claimed agent capability; inspect the supported operation contract"
      : "";
    const detailPart = detail ? `: ${detail}` : capability;
    super(`QA.army API request failed (${status}${codePart})${detailPart}`);
  }
}
