import { sanitizeSafeText } from "./safe-text.js";
import type { stepOutcomeSchema } from "./schemas.js";
import type * as z from "zod";

export type StepOutcome = z.infer<typeof stepOutcomeSchema>;
type JsonObject = Readonly<Record<string, unknown>>;

/** Normalized Run ledger. The default JSON representation carries Run lifecycle states only. */
export const RUN_EVENTS_V2_MEDIA_TYPE = "application/vnd.venkat.run-events.v2+json";

/**
 * Every event kind `projectStepOutcomes` reads. `attempt.state` opens each attempt, so it keeps the
 * latest attempt known before that attempt records a step. Add a kind here before reading it below.
 */
export const STEP_OUTCOME_EVENT_KINDS: readonly string[] = ["attempt.state", "step.state", "assertion", "result.final"];

const STEP_OUTCOMES = new Set(["PASSED", "FAILED", "ERROR", "CANCELLED", "SKIPPED"]);
const REASON_CODE = /^[A-Z][A-Z0-9_]{1,63}$/;

interface PlannedStep {
  readonly id: string;
  readonly position: number;
  readonly type: string;
  readonly instruction: string;
}

/**
 * Join the Run's immutable saved steps with its recorded events. A step takes a verdict only from
 * an event: PASSED always needs a completed step event, and a step without one stays UNKNOWN.
 * Pass `events: null` when the ledger could not be read. Returns undefined when no step is known.
 */
export function projectStepOutcomes(
  run: JsonObject,
  events: readonly JsonObject[] | null,
  terminal: boolean,
): StepOutcome[] | undefined {
  const attempt = effectiveAttempt(events ?? []);
  const attemptEvents = (events ?? []).filter((event) => event.attempt === attempt);
  const plan = savedSteps(run) ?? recordedSteps(attemptEvents);
  if (plan.length === 0) return undefined;

  return plan.map((step) => {
    const own = attemptEvents.filter((event) => object(event.correlation)?.step_id === step.id);
    return {
      position: step.position,
      type: step.type,
      instruction: sanitizeSafeText(step.instruction, 500),
      ...(events === null
        ? { status: "UNKNOWN", duration_ms: null, summary: "Step outcomes could not be read for this Run." }
        : stepResult(own, terminal)),
    };
  });
}

function stepResult(
  events: readonly JsonObject[],
  terminal: boolean,
): Pick<StepOutcome, "status" | "duration_ms" | "summary"> {
  const completed = events.findLast((event) => event.kind === "step.state" && hasOutcome(event));
  const assertions = events.filter((event) => event.kind === "assertion" && hasOutcome(event));

  if (completed) {
    const status = String(completed.outcome);
    const failed = status === "FAILED" || status === "ERROR";
    const deciding = failed ? assertions.findLast((event) => event.outcome === status) : undefined;
    return {
      status,
      duration_ms: durationMs(completed),
      summary: failed ? failureReason(deciding, completed) : text(object(completed.safe_payload)?.summary),
    };
  }

  // Some Runs record only the failed assertion. That proves the step failed; a lone
  // passed assertion does not prove the step passed.
  const lastAssertion = assertions.at(-1);
  if (terminal && (lastAssertion?.outcome === "FAILED" || lastAssertion?.outcome === "ERROR")) {
    return {
      status: String(lastAssertion.outcome),
      duration_ms: null,
      summary: failureReason(lastAssertion),
    };
  }
  if (terminal) {
    return { status: "UNKNOWN", duration_ms: null, summary: "No outcome was recorded for this step." };
  }
  const started = events.some((event) => event.kind === "step.state" && event.type === "STARTED");
  return { status: started ? "RUNNING" : "PENDING", duration_ms: null, summary: null };
}

/** Prefer what the deciding assertion observed; engines may leave only a generic step summary. */
function failureReason(...events: readonly (JsonObject | undefined)[]): string | null {
  const payloads = events.map((event) => object(event?.safe_payload));
  const reason =
    payloads.map((payload) => text(payload?.actual_summary) ?? text(payload?.summary)).find((value) => value !== null) ??
    null;
  const code = payloads
    .map((payload) => payload?.reason_code)
    .find((value): value is string => typeof value === "string" && REASON_CODE.test(value));
  if (!code) return reason;
  return reason ? `${reason} (${code})` : code;
}

/** Some engines record 0 for "not measured"; report that as unknown rather than instant. */
function durationMs(completed: JsonObject): number | null {
  const recorded = object(completed.safe_payload)?.duration_ms;
  return isCount(recorded) && recorded > 0 ? recorded : null;
}

function effectiveAttempt(events: readonly JsonObject[]): number | undefined {
  const final = events.findLast((event) => event.kind === "result.final");
  const effective = object(final?.safe_payload)?.effective_attempt;
  if (isCount(effective)) return effective;
  const attempts = events.map((event) => event.attempt).filter(isCount);
  return attempts.length > 0 ? Math.max(...attempts) : undefined;
}

function savedSteps(run: JsonObject): PlannedStep[] | undefined {
  const saved = object(run.saved_steps);
  if (!saved || saved.context_hash !== run.context_hash || !Array.isArray(saved.steps)) return undefined;
  return plannedSteps(saved.steps.map((step) => ({ ...object(step), text: object(step)?.instruction })));
}

/** Older Runs have no saved-step projection; use the step snapshots their events recorded. */
function recordedSteps(events: readonly JsonObject[]): PlannedStep[] {
  const snapshots = new Map<unknown, JsonObject>();
  for (const event of events) {
    const step = event.kind === "step.state" ? object(object(event.safe_payload)?.step) : undefined;
    if (step) snapshots.set(step.id, { ...step, text: step.title });
  }
  return plannedSteps([...snapshots.values()]);
}

function plannedSteps(steps: readonly JsonObject[]): PlannedStep[] {
  return steps
    .flatMap((step) =>
      typeof step.id === "string" && isCount(step.position)
        ? [{
            id: step.id,
            position: step.position,
            type: typeof step.type === "string" ? step.type.toLowerCase() : "step",
            instruction: typeof step.text === "string" ? step.text : "",
          }]
        : [],
    )
    .sort((left, right) => left.position - right.position);
}

function hasOutcome(event: JsonObject): boolean {
  return typeof event.outcome === "string" && STEP_OUTCOMES.has(event.outcome);
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? sanitizeSafeText(value, 500) : null;
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function object(value: unknown): JsonObject | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as JsonObject) : undefined;
}
