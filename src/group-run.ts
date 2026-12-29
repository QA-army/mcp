import { createHash } from 'node:crypto';

interface Api { operation(path: string, method?: 'GET' | 'POST', body?: unknown, version?: number, key?: string): Promise<unknown> }
interface Selection { test_id: string; version: number }
export interface GroupRunInput { project_id: string; group_id: string; request_key: string; selection: Selection[] }

const PREFLIGHT_CONCURRENCY = 10;
const CREATE_CONCURRENCY = 8;
const START_CONCURRENCY = 8;
const CANCEL_CONCURRENCY = 8;
const MAX_RATE_LIMIT_RETRIES = 4;
const MAX_RETRY_AFTER_MS = 30_000;

interface ThrottleState {
  cap: number;
  cooldownUntil: number;
  stepDownAt: number;
}

interface PendingItem {
  index: number;
  attempt: number;
}

const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid management receipt');
  return value as Record<string, unknown>;
};

function rateLimitRetryAfterMs(error: unknown): number | undefined | null {
  if (!error || typeof error !== 'object') return null;
  if ((error as { status?: unknown }).status !== 429) return null;
  const raw = (error as { retryAfterMs?: unknown }).retryAfterMs;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
    return Math.min(raw, MAX_RETRY_AFTER_MS);
  }
  return undefined;
}

function handleRateLimit(error: unknown, attempt: number, phaseLimit: number, state: ThrottleState): boolean {
  const retryAfterMs = rateLimitRetryAfterMs(error);
  if (retryAfterMs === null || attempt >= MAX_RATE_LIMIT_RETRIES) return false;
  const now = Date.now();
  const delayMs = retryAfterMs ?? Math.min(250 * 2 ** attempt, 4_000);
  const nextCooldown = now + delayMs;
  if (nextCooldown > state.cooldownUntil) state.cooldownUntil = nextCooldown;
  if (now >= state.stepDownAt) {
    state.cap = Math.max(1, Math.floor(Math.min(phaseLimit, state.cap) / 2));
    state.stepDownAt = state.cooldownUntil;
  }
  return true;
}

function runBounded<T>(
  items: readonly T[],
  phaseLimit: number,
  state: ThrottleState,
  shouldStop: () => boolean,
  attemptItem: (item: T, index: number, attempt: number) => Promise<'done' | 'retry'>,
): Promise<void> {
  if (items.length === 0) return Promise.resolve();
  return new Promise((resolve) => {
    const retries: PendingItem[] = [];
    let nextIndex = 0;
    let inFlight = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const schedule = () => {
      if (shouldStop()) {
        if (timer !== undefined) { clearTimeout(timer); timer = undefined; }
        if (inFlight === 0) resolve();
        return;
      }
      if (timer !== undefined) return;
      while (!shouldStop()) {
        const limit = Math.max(1, Math.min(phaseLimit, state.cap));
        if (inFlight >= limit) break;
        const waitMs = state.cooldownUntil - Date.now();
        if (waitMs > 0) {
          timer = setTimeout(() => {
            timer = undefined;
            schedule();
          }, waitMs);
          return;
        }
        const next = retries.shift() ?? (nextIndex < items.length ? { index: nextIndex++, attempt: 0 } : undefined);
        if (!next) break;
        inFlight++;
        void attemptItem(items[next.index]!, next.index, next.attempt)
          .catch(() => 'done' as const)
          .then((outcome) => {
            inFlight--;
            if (outcome === 'retry' && !shouldStop()) {
              retries.push({ index: next.index, attempt: next.attempt + 1 });
            }
            schedule();
          });
      }
      if (inFlight === 0 && (shouldStop() || (retries.length === 0 && nextIndex >= items.length))) {
        if (timer !== undefined) { clearTimeout(timer); timer = undefined; }
        resolve();
      }
    };

    schedule();
  });
}

export async function runGroup(api: Api, input: GroupRunInput) {
  if (!/^prj_[a-f0-9]{32}$/.test(input.project_id) || !/^tgr_[a-f0-9]{32}$/.test(input.group_id)
    || !/^[A-Za-z0-9_.:-]{8,128}$/.test(input.request_key) || !Array.isArray(input.selection)
    || input.selection.length < 1 || input.selection.length > 20 || input.selection.some(s => !s || !/^tst_[a-f0-9]{32}$/.test(s.test_id) || !Number.isSafeInteger(s.version) || s.version < 1)
    || new Set(input.selection.map(s => s.test_id)).size !== input.selection.length) throw new Error('Group Run requires Project, Group, a stable request key and 1–20 unique Test IDs with versions');
  const selected = [...input.selection].sort((a,b) => a.test_id.localeCompare(b.test_id));
  const createdEntries: Array<{ test: Selection; child: Record<string, unknown> }> = [];
  const children: Record<string, unknown>[] = [];
  const key = (test: Selection, operation: string) => `group-${createHash('sha256').update(JSON.stringify([input.project_id,input.group_id,input.request_key,test.test_id,operation])).digest('hex')}`;
  const throttle: ThrottleState = { cap: Infinity, cooldownUntil: 0, stepDownAt: 0 };
  let stage: 'PREFLIGHT' | 'CREATE' | 'BINDING' | 'START' = 'PREFLIGHT';
  let activeTest: string | null = null;
  try {
    // Verify group scope and every selected Test in parallel before creating any Run.
    const preflightTasks: Array<Selection | null> = [null, ...selected];
    const preflightFailures: boolean[] = new Array(preflightTasks.length).fill(false);
    let preflightFailed = false;
    await runBounded(preflightTasks, PREFLIGHT_CONCURRENCY, throttle, () => preflightFailed, async (task, index, attempt) => {
      try {
        if (task === null) {
          const group = object(object(await api.operation(`/v1/test-groups/${input.group_id}`)).test_group);
          if (group.id !== input.group_id || group.project_id !== input.project_id) throw new Error('Group scope changed');
        } else {
          const test = object(object(await api.operation(`/v1/tests/${task.test_id}`)).test);
          if (test.id !== task.test_id || test.project_id !== input.project_id || test.group_id !== input.group_id || test.enabled !== true || test.version !== task.version) throw new Error('Selected Test changed or is disabled');
        }
        return 'done';
      } catch (error) {
        if (handleRateLimit(error, attempt, PREFLIGHT_CONCURRENCY, throttle)) return 'retry';
        preflightFailures[index] = true;
        preflightFailed = true;
        return 'done';
      }
    });
    if (preflightFailed) {
      const firstFailed = preflightFailures.indexOf(true);
      activeTest = firstFailed > 0 ? selected[firstFailed - 1]!.test_id : null;
      throw new Error(firstFailed === 0 ? 'Group scope changed' : 'Selected Test changed or is disabled');
    }

    // Create Runs and verify immutable bindings with bounded concurrency.
    // On any failure, stop launching new creates, await all in-flight creates, and compact children deterministically.
    const createdByIndex: Array<{ test: Selection; child: Record<string, unknown> } | undefined> = new Array(selected.length);
    const createFailures: Array<{ stage: 'CREATE' | 'BINDING'; testId: string } | undefined> = new Array(selected.length);
    let createFailed = false;
    await runBounded(selected, CREATE_CONCURRENCY, throttle, () => createFailed, async (selectedTest, index, attempt) => {
      let run: Record<string, unknown>;
      try {
        run = object(await api.operation('/v1/runs','POST',{test_id:selectedTest.test_id},undefined,key(selectedTest,'create')));
      } catch (error) {
        if (handleRateLimit(error, attempt, CREATE_CONCURRENCY, throttle)) return 'retry';
        createFailures[index] = { stage: 'CREATE', testId: selectedTest.test_id };
        createFailed = true;
        return 'done';
      }
      const child: Record<string, unknown> = {test_id:selectedTest.test_id,test_version:selectedTest.version,run_id:run.id,status:run.status,started:false};
      createdByIndex[index] = { test: selectedTest, child };
      if (!/^run_[a-f0-9]{32}$/.test(String(run.id)) || run.project_id !== input.project_id || run.test_group_id !== input.group_id || run.test_id !== selectedTest.test_id
        || ![2,3,4,5].includes(Number(run.context_schema_version)) || !Number.isSafeInteger(run.test_version) || run.test_version !== selectedTest.version
        || !/^sha256:[a-f0-9]{64}$/.test(String(run.context_hash))) {
        createFailures[index] = { stage: 'BINDING', testId: selectedTest.test_id };
        createFailed = true;
        return 'done';
      }
      child.context_hash = run.context_hash;
      child.evidence_path = `/v1/runs/${run.id}/evidence`;
      return 'done';
    });
    for (const entry of createdByIndex) {
      if (entry) {
        createdEntries.push(entry);
        children.push(entry.child);
      }
    }
    if (createFailed) {
      const failure = createFailures.find((item) => item !== undefined)!;
      stage = failure.stage;
      activeTest = failure.testId;
      throw new Error(failure.stage === 'BINDING' ? 'Immutable Test version or scope is unavailable or changed' : 'Run creation failed');
    }

    // Start all READY children with bounded concurrency; mark already-non-READY children as reused.
    const toStart: Array<{ test: Selection; child: Record<string, unknown> }> = [];
    for (const entry of createdEntries) {
      if (entry.child.status !== 'READY') { entry.child.reused = true; continue; }
      toStart.push(entry);
    }
    if (toStart.length > 0) {
      stage = 'START';
      const startFailures: Array<string | undefined> = new Array(toStart.length);
      let startFailed = false;
      await runBounded(toStart, START_CONCURRENCY, throttle, () => startFailed, async (entry, index, attempt) => {
        try {
          const started = object(await api.operation(`/v1/runs/${entry.child.run_id}/start`,'POST',{},undefined,key(entry.test,'start')));
          entry.child.status = started.status;
          entry.child.started = true;
          return 'done';
        } catch (error) {
          if (handleRateLimit(error, attempt, START_CONCURRENCY, throttle)) return 'retry';
          startFailures[index] = entry.test.test_id;
          startFailed = true;
          return 'done';
        }
      });
      if (startFailed) {
        activeTest = startFailures.find((item) => item !== undefined)!;
        throw new Error('Run start failed');
      }
    }
    return {status:'DISPATCHED',project_id:input.project_id,group_id:input.group_id,request_key:input.request_key,selection:selected,children,atomic:false};
  } catch {
    // Before any start, release only known READY children from this request.
    // Never cancel a child after a possibly successful start or an unknown create.
    if (stage === 'CREATE' || stage === 'BINDING') {
      const readyToCancel = createdEntries.filter(({ child }) => child.status === 'READY' && /^run_[a-f0-9]{32}$/.test(String(child.run_id)));
      await runBounded(readyToCancel, CANCEL_CONCURRENCY, throttle, () => false, async ({ test, child }, _index, attempt) => {
        try {
          const cancelled = object(await api.operation(`/v1/runs/${child.run_id}/cancel`,'POST',{},undefined,key(test,'cancel')));
          child.status = cancelled.status;
          child.cleanup = cancelled.status === 'CANCELLED' ? 'CANCELLED_BEFORE_START' : 'REQUIRES_RECONCILIATION';
          return 'done';
        } catch (error) {
          if (handleRateLimit(error, attempt, CANCEL_CONCURRENCY, throttle)) return 'retry';
          child.cleanup = 'CANCELLATION_OUTCOME_UNKNOWN';
          return 'done';
        }
      });
    }
    // An uncertain mutation is never retried. Keep all known IDs so the caller can reconcile.
    return {status:'INCOMPLETE',project_id:input.project_id,group_id:input.group_id,request_key:input.request_key,selection:selected,children,atomic:false,
      stopped_at:{stage,test_id:activeTest},code:stage==='PREFLIGHT'?'SELECTION_NOT_VERIFIED':stage==='BINDING'?'IMMUTABLE_SELECTION_NOT_VERIFIED':'MUTATION_OUTCOME_REQUIRES_RECONCILIATION',
      remediation:'Inspect known Run IDs and resolve the stopped operation before retrying with the same selection and request key. Known READY children are cancelled before dispatch on preparation failure. Inspect cleanup outcomes and explicitly cancel any remaining unused READY Runs.'};
  }
}
