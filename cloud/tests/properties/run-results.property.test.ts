// Bugs where a tool reported something the API had not said.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { normalizeFreeTierStatus, normalizePrVerification, parseRunReceipt } from "../../src/api.js";
import { cloud, idOf, requestKey, run } from "./harness.js";

const statuses = ["READY", "QUEUED", "PROVISIONING", "RUNNING", "PASSED", "FAILED", "ERROR", "CANCELLED"];
const time = fc.date({ min: new Date("2026-01-01T00:00:00Z"), max: new Date("2027-01-01T00:00:00Z"), noInvalidDate: true }).map((date) => date.toISOString());

describe("15fadc8: tests_run and its retries", () => {
  const start = async (status: string, runId: string, testId: string, key: string | undefined) => {
    const { call, calls } = cloud(({ path }) => ({ run: run({ id: runId, test_id: testId, status: path.endsWith("/start") ? "QUEUED" : status }) }));
    const result = await call("tests_run", { test_id: testId, ...(key ? { request_key: key } : {}) });
    return { result, calls };
  };

  it("15fadc8: only a READY Run is started; a Run already past that is returned as it is", () =>
    fc.assert(fc.asyncProperty(fc.constantFrom(...statuses), idOf("run"), idOf("tst"), fc.option(requestKey, { nil: undefined }), async (status, runId, testId, key) => {
      const { result, calls } = await start(status, runId, testId, key);
      expect(calls.map((call) => call.path)).toEqual(status === "READY" ? ["/v1/runs", `/v1/runs/${runId}/start`] : ["/v1/runs"]);
      expect(result.structuredContent?.status).toBe(status === "READY" ? "QUEUED" : status);
    })));

  it("15fadc8: a retry sends the same start key, which is valid, is not the create key, and differs per request key", () =>
    fc.assert(fc.asyncProperty(idOf("run"), idOf("tst"), fc.option(requestKey, { nil: undefined }), requestKey, async (runId, testId, key, other) => {
      fc.pre(key !== other);
      const startKey = async (requested: string | undefined) => (await start("READY", runId, testId, requested)).calls.map((call) => call.key);
      const [first, retry, different] = [await startKey(key), await startKey(key), await startKey(other)];
      expect(first[1]).toMatch(/^[A-Za-z0-9_.:-]{8,128}$/);
      expect(retry[1]).toBe(first[1]);
      expect(first[1]).not.toBe(first[0]);
      expect(different[1]).not.toBe(first[1]);
    })));
});

it("15fadc8: a Run's duration comes from when it started and ended, or is null; never from when it was created", () =>
  fc.assert(fc.property(time, fc.option(time), fc.option(time), (resolved, started, completed) => {
    const { duration_ms } = parseRunReceipt(run({ status: "PASSED", resolved_at: resolved, started_at: started, completed_at: completed }));
    const elapsed = started && completed ? Date.parse(completed) - Date.parse(started) : -1;
    expect(duration_ms).toBe(elapsed >= 0 ? elapsed : null);
  })));

describe("PR verifications", () => {
  const PR = `prv_${"5".repeat(32)}`;
  const project = `prj_${"2".repeat(32)}`;
  const entry = fc.record({ run_id: idOf("run"), status: fc.constantFrom(...statuses) });

  it("15fadc8: a missing or malformed Project or Run ID is an error, never a made-up ID", () => {
    const badId = fc.oneof(fc.constant(undefined), fc.constant(null), fc.integer(), fc.string(), idOf("tst"), idOf("run").map((id) => id.toUpperCase()));
    return fc.assert(fc.property(fc.array(entry, { maxLength: 4 }), badId, fc.nat(4), fc.boolean(), (runs, bad, at, projectIsBad) => {
      const damaged = [...runs];
      if (!projectIsBad) damaged.splice(Math.min(at, runs.length), 0, { run_id: bad, status: "PASSED" } as never);
      const payload = { verification: { id: PR, project_id: projectIsBad ? bad : project, runs: damaged } };
      expect(() => normalizePrVerification(payload, PR)).toThrow("QA.army returned an invalid PR verification");
    }));
  });

  it("391f85d: at most 50 Runs are listed, in order, and the total and truncated flag tell the truth", () =>
    fc.assert(fc.property(fc.array(entry, { maxLength: 120, size: "max" }), (runs) => {
      const result = normalizePrVerification({ id: PR, project_id: project, runs }, PR);
      expect(result.runs.map((item) => item.run_id)).toEqual(runs.slice(0, 50).map((item) => item.run_id));
      expect(result.total_runs).toBe(runs.length);
      expect(result.truncated).toBe(result.runs.length < runs.length);
    }), { examples: [49, 50, 51].map((length) => [Array.from({ length }, (_, i) => ({ run_id: `run_${String(i).padStart(32, "0")}`, status: "PASSED" }))]) as never }));
});

it("15fadc8, 0699d64: a Run balance is shown only when AUTHORITATIVE with included and remaining bounds, and is otherwise UNAVAILABLE with nulled counters", () => {
  const count = fc.oneof(fc.nat(5000), fc.constantFrom(null, undefined, -1, 1.5, "100"));
  const usage = fc.record({
    usage_status: fc.option(fc.constantFrom("AUTHORITATIVE", "PENDING"), { nil: undefined }),
    included_runs: count, runs_consumed: count, runs_reserved: count, runs_remaining: count,
  }, { requiredKeys: [] });
  const known = (value: unknown) => (typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null);
  return fc.assert(fc.property(idOf("wsp"), fc.option(usage, { nil: undefined }), (workspaceId, given) => {
    const status = normalizeFreeTierStatus(workspaceId, given ? { usage: given } : {});
    const rawIncluded = known(given?.included_runs);
    const rawConsumed = known(given?.runs_consumed);
    const rawReserved = known(given?.runs_reserved);
    const rawRemaining =
      known(given?.runs_remaining) ??
      (rawIncluded !== null && rawConsumed !== null && rawReserved !== null
        ? Math.max(0, rawIncluded - rawConsumed - rawReserved)
        : null);
    const authoritative = given?.usage_status === "AUTHORITATIVE" && rawIncluded !== null && rawRemaining !== null;
    expect(status.usage_status).toBe(authoritative ? "AUTHORITATIVE" : "UNAVAILABLE");
    expect(status.included_runs_limit).toBe(authoritative ? rawIncluded : null);
    expect(status.runs_consumed).toBe(authoritative ? rawConsumed : null);
    expect(status.runs_reserved).toBe(authoritative ? rawReserved : null);
    expect(status.runs_remaining).toBe(authoritative ? rawRemaining : null);
  }));
});
