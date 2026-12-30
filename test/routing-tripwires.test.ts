import assert from "node:assert/strict";
import { test } from "node:test";
import {
  evaluateTripwires,
  parseTripwireMetrics,
} from "../src/routing/tripwires.ts";

await test("healthy metrics pass all 7 tripwires at exact threshold boundaries", () => {
  const report = evaluateTripwires({
    escalationRate: { rolling50Rate: 0.2, rolling20Rate: 0.3 },
    regression: {
      passRateDeltaPp: -2.0,
      scopeViolations: 0,
      testIntegrityViolations: 0,
      unsafeWriteViolations: 0,
    },
    citationAccuracy: { verbatimUrlRate: 0.95, wrongUrlRate: 0.02 },
    latency: {
      warmMedianTtftMs: 2000,
      warmP95TtftMs: 8000,
      timeoutFailOpenRate: 0.15,
    },
    omlxStability: {
      memoryGuardErrors10m: 1,
      streamTruncatedErrors10m: 0,
      batchingErrors10m: 0,
    },
    cost: {
      maxSingleEscalationUsd: 0.5,
      rollingFrontierSpendUsd: 0.35,
      alwaysFrontierBaselineUsd: 1.0,
    },
    privacy: { privacyBypassCount: 0, secretLeakCount: 0 },
  });
  assert.equal(report.status, "ok");
  assert.equal(report.checks.length, 7);
  assert.deepEqual(report.trippedIds, []);
  assert.deepEqual(report.unknownIds, []);
  assert.deepEqual(report.recommendedActions, []);
  assert.equal(report.blockEscalation, false);
  assert.equal(report.forceSnippetsOnly, false);
  assert.equal(report.disableConsultant, false);
  assert.equal(report.recommendedLocalConcurrency, 2);
});

await test("absent or partially filled metric sections report status unknown instead of ok", () => {
  const report = evaluateTripwires({});
  assert.equal(report.status, "unknown");
  assert.equal(report.unknownIds.length, 7);
  assert.deepEqual(report.trippedIds, []);
  assert.ok(report.checks.every((check) => check.status === "unknown"));

  const partial = evaluateTripwires({
    escalationRate: { rolling20Rate: 0.1 },
    regression: { scopeViolations: 0 },
    citationAccuracy: { verbatimUrlRate: 1 },
    latency: { warmMedianTtftMs: 500 },
    omlxStability: { memoryGuardErrors10m: 0 },
    cost: { alwaysFrontierBaselineUsd: 100 },
    privacy: { privacyBypassCount: 0 },
  });
  assert.equal(partial.status, "unknown");
  assert.equal(partial.unknownIds.length, 7);
  assert.deepEqual(partial.trippedIds, []);
});

await test("tripwire 1 triggers on escalation rate >20% (50-task) or >30% (20-task)", () => {
  for (const escalationRate of [
    { rolling50Rate: 0.21 },
    { rolling20Rate: 0.31 },
  ]) {
    const report = evaluateTripwires({ escalationRate });
    assert.equal(report.status, "tripped");
    assert.deepEqual(report.trippedIds, ["escalation-rate"]);
    assert.deepEqual(report.recommendedActions, [
      "disable-cheap-first-routing",
    ]);
    assert.equal(report.blockEscalation, true);
  }
});

await test("tripwire 2 triggers on >2.0 pp regression or any integrity/scope/unsafe violation", () => {
  for (const regression of [
    { passRateDeltaPp: -2.1 },
    { scopeViolations: 1 },
    { testIntegrityViolations: 1 },
    { unsafeWriteViolations: 1 },
  ]) {
    const report = evaluateTripwires({ regression });
    assert.deepEqual(report.trippedIds, ["holdout-regression"]);
    assert.deepEqual(report.recommendedActions, [
      "instant-rollback-baseline-and-disable-consultant",
    ]);
    assert.equal(report.blockEscalation, true);
    assert.equal(report.forceSnippetsOnly, true);
    assert.equal(report.disableConsultant, true);
  }
});

await test("tripwire 3 triggers on <95% verbatim URLs or >2% wrong URLs", () => {
  for (const citationAccuracy of [
    { verbatimUrlRate: 0.94 },
    { wrongUrlRate: 0.025 },
  ]) {
    const report = evaluateTripwires({ citationAccuracy });
    assert.deepEqual(report.trippedIds, ["citation-accuracy"]);
    assert.deepEqual(report.recommendedActions, ["force-snippets-only"]);
    assert.equal(report.forceSnippetsOnly, true);
    assert.equal(report.blockEscalation, false);
  }
});

await test("tripwire 4 triggers on warm median >2000ms, p95 >8000ms, or timeout rate >15%", () => {
  for (const latency of [
    { warmMedianTtftMs: 2001 },
    { warmP95TtftMs: 8001 },
    { timeoutFailOpenRate: 0.16 },
  ]) {
    const report = evaluateTripwires({ latency });
    assert.deepEqual(report.trippedIds, ["warm-latency"]);
    assert.deepEqual(report.recommendedActions, [
      "circuit-break-to-snippets-only",
    ]);
    assert.equal(report.forceSnippetsOnly, true);
  }
});

await test("tripwire 5 triggers independently on >=2 memory-guard, truncation, or batching errors in 10m", () => {
  for (const omlxStability of [
    { memoryGuardErrors10m: 2 },
    { streamTruncatedErrors10m: 2 },
    { batchingErrors10m: 2 },
  ]) {
    const report = evaluateTripwires({ omlxStability });
    assert.deepEqual(report.trippedIds, ["omlx-stability"]);
    assert.deepEqual(report.recommendedActions, [
      "clamp-local-concurrency-1-and-fail-open",
    ]);
    assert.equal(report.recommendedLocalConcurrency, 1);
    assert.equal(report.forceSnippetsOnly, true);
  }
});

await test("tripwire 6 triggers on single escalation >$0.50, >35% share, or spend without positive baseline", () => {
  for (const cost of [
    { maxSingleEscalationUsd: 0.51 },
    { rollingFrontierSpendUsd: 0.36, alwaysFrontierBaselineUsd: 1.0 },
    { rollingFrontierSpendUsd: 10 },
    { rollingFrontierSpendUsd: 10, alwaysFrontierBaselineUsd: 0 },
  ]) {
    const report = evaluateTripwires({ cost });
    assert.deepEqual(report.trippedIds, ["frontier-cost"]);
    assert.deepEqual(report.recommendedActions, ["hard-stop-auto-escalation"]);
    assert.equal(report.blockEscalation, true);
  }
});

await test("tripwire 7 enforces zero-tolerance on privacy bypasses and secret leaks", () => {
  for (const privacy of [{ privacyBypassCount: 1 }, { secretLeakCount: 1 }]) {
    const report = evaluateTripwires({ privacy });
    assert.deepEqual(report.trippedIds, ["privacy-zero-tolerance"]);
    assert.deepEqual(report.recommendedActions, [
      "immediate-fail-closed-block",
    ]);
    assert.equal(report.blockEscalation, true);
    assert.equal(report.disableConsultant, true);
  }
});

await test("tripwire metrics reject unknown keys, non-numeric values, non-finite numbers, and negative counters", () => {
  for (const bad of [
    "not-an-object",
    { unknownSection: {} },
    { privacy: "bad" },
    { privacy: { secretLeakCunt: 1 } },
    { privacy: { secretLeakCount: "3" } },
    { privacy: { secretLeakCount: -1 } },
    { privacy: { privacyBypassCount: -2 } },
    { omlxStability: { batchingErrors10m: -5 } },
    { cost: { rollingFrontierSpendUsd: -1 } },
    { escalationRate: { rolling50Rate: Number.NaN } },
    { escalationRate: { rolling50Rate: 1.1 } },
    { escalationRate: { rolling20Rate: 1.5 } },
    { citationAccuracy: { verbatimUrlRate: 50 } },
    { citationAccuracy: { wrongUrlRate: 1.01 } },
    { latency: { timeoutFailOpenRate: 2 } },
    { latency: { warmMedianTtftMs: Number.POSITIVE_INFINITY } },
  ]) {
    assert.throws(() => parseTripwireMetrics(bad), /invalid-tripwire-metrics/);
  }
  assert.throws(
    () => evaluateTripwires({ privacy: { secretLeakCount: -1 } }),
    /invalid-tripwire-metrics/,
  );
  assert.throws(
    () => evaluateTripwires({ omlxStability: { batchingErrors10m: -5 } }),
    /invalid-tripwire-metrics/,
  );
  assert.throws(
    () => evaluateTripwires({ citationAccuracy: { verbatimUrlRate: 50 } }),
    /invalid-tripwire-metrics/,
  );
  assert.throws(
    () => evaluateTripwires({ escalationRate: { rolling20Rate: 1.5 } }),
    /invalid-tripwire-metrics/,
  );
});
