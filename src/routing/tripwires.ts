import {
  checkedMetricNumber,
  type TripwireMetrics,
} from "./tripwire-metrics.ts";

export {
  parseTripwireMetrics,
  type TripwireMetrics,
} from "./tripwire-metrics.ts";

export type TripwireId =
  | "escalation-rate"
  | "holdout-regression"
  | "citation-accuracy"
  | "warm-latency"
  | "omlx-stability"
  | "frontier-cost"
  | "privacy-zero-tolerance";

export type TripwireAction =
  | "none"
  | "disable-cheap-first-routing"
  | "instant-rollback-baseline-and-disable-consultant"
  | "force-snippets-only"
  | "circuit-break-to-snippets-only"
  | "clamp-local-concurrency-1-and-fail-open"
  | "hard-stop-auto-escalation"
  | "immediate-fail-closed-block";

export type TripwireCheckStatus = "ok" | "tripped" | "unknown";

export interface TripwireEvaluation {
  readonly id: TripwireId;
  readonly status: TripwireCheckStatus;
  readonly tripped: boolean;
  readonly action: TripwireAction;
  readonly detail: string;
}

export interface TripwireReport {
  readonly status: TripwireCheckStatus;
  readonly checks: readonly TripwireEvaluation[];
  readonly trippedIds: readonly TripwireId[];
  readonly unknownIds: readonly TripwireId[];
  readonly recommendedActions: readonly TripwireAction[];
  readonly blockEscalation: boolean;
  readonly forceSnippetsOnly: boolean;
  readonly disableConsultant: boolean;
  readonly recommendedLocalConcurrency: 1 | 2;
}

export const TRIPWIRE_THRESHOLDS = Object.freeze({
  escalationRolling50Max: 0.2,
  escalationRolling20Max: 0.3,
  regressionDeltaMinPp: -2.0,
  citationVerbatimMin: 0.95,
  citationWrongMax: 0.02,
  warmMedianTtftMaxMs: 2000,
  warmP95TtftMaxMs: 8000,
  timeoutFailOpenMaxRate: 0.15,
  omlxErrors10mTrigger: 2,
  singleEscalationMaxUsd: 0.5,
  rollingSpendShareMax: 0.35,
});

export const ESCALATION_BLOCKING_TRIPWIRE_IDS: ReadonlySet<TripwireId> =
  new Set([
    "escalation-rate",
    "holdout-regression",
    "frontier-cost",
    "privacy-zero-tolerance",
  ]);

const snippetsOnlyTriggers: ReadonlySet<TripwireId> = new Set([
  "holdout-regression",
  "citation-accuracy",
  "warm-latency",
  "omlx-stability",
]);

const consultantDisablers: ReadonlySet<TripwireId> = new Set([
  "holdout-regression",
  "privacy-zero-tolerance",
]);

function unknownCheck(id: TripwireId, label: string): TripwireEvaluation {
  return {
    id,
    status: "unknown",
    tripped: false,
    action: "none",
    detail: `${label} metrics not provided.`,
  };
}

function okCheck(id: TripwireId, detail: string): TripwireEvaluation {
  return { id, status: "ok", tripped: false, action: "none", detail };
}

function trippedCheck(
  id: TripwireId,
  spec: {
    readonly action: Exclude<TripwireAction, "none">;
    readonly detail: string;
  },
): TripwireEvaluation {
  return {
    id,
    status: "tripped",
    tripped: true,
    action: spec.action,
    detail: spec.detail,
  };
}

function checkEscalationRate(metrics: TripwireMetrics): TripwireEvaluation {
  const input = metrics.escalationRate;
  const r50 = checkedMetricNumber(input?.rolling50Rate, {
    label: "escalationRate.rolling50Rate",
    sign: "non-negative",
  });
  const r20 = checkedMetricNumber(input?.rolling20Rate, {
    label: "escalationRate.rolling20Rate",
    sign: "non-negative",
  });
  if (r50 === undefined && r20 === undefined)
    return unknownCheck("escalation-rate", "Escalation rate");
  const over50 =
    r50 !== undefined && r50 > TRIPWIRE_THRESHOLDS.escalationRolling50Max;
  const over20 =
    r20 !== undefined && r20 > TRIPWIRE_THRESHOLDS.escalationRolling20Max;
  if (over50 || over20)
    return trippedCheck("escalation-rate", {
      action: "disable-cheap-first-routing",
      detail:
        "Escalation rate exceeded ceiling (>20% over 50 tasks or >30% over 20 tasks); switch to direct-local or direct-frontier.",
    });
  return okCheck("escalation-rate", "Escalation rate within bounds.");
}

function allAbsent(values: readonly (number | undefined)[]): boolean {
  return values.every((value) => value === undefined);
}

function sumPresent(values: readonly (number | undefined)[]): number {
  return values.reduce<number>((sum, value) => sum + (value ?? 0), 0);
}

function nonNegativeMetric(
  value: number | undefined,
  label: string,
): number | undefined {
  return checkedMetricNumber(value, { label, sign: "non-negative" });
}

function checkRegression(metrics: TripwireMetrics): TripwireEvaluation {
  const input = metrics.regression;
  const delta = checkedMetricNumber(input?.passRateDeltaPp, {
    label: "regression.passRateDeltaPp",
    sign: "signed",
  });
  const violations = [
    nonNegativeMetric(input?.scopeViolations, "regression.scopeViolations"),
    nonNegativeMetric(
      input?.testIntegrityViolations,
      "regression.testIntegrityViolations",
    ),
    nonNegativeMetric(
      input?.unsafeWriteViolations,
      "regression.unsafeWriteViolations",
    ),
  ];
  if (allAbsent([delta, ...violations]))
    return unknownCheck("holdout-regression", "Holdout regression");
  const dropped =
    delta !== undefined && delta < TRIPWIRE_THRESHOLDS.regressionDeltaMinPp;
  if (dropped || sumPresent(violations) > 0)
    return trippedCheck("holdout-regression", {
      action: "instant-rollback-baseline-and-disable-consultant",
      detail:
        "Holdout regression >2.0 pp or safety/integrity violation (>0) detected; roll back to baseline and disable consultant.",
    });
  return okCheck(
    "holdout-regression",
    "Holdout pass rate and integrity checks within bounds.",
  );
}

function checkCitationAccuracy(metrics: TripwireMetrics): TripwireEvaluation {
  const input = metrics.citationAccuracy;
  const verbatim = nonNegativeMetric(
    input?.verbatimUrlRate,
    "citationAccuracy.verbatimUrlRate",
  );
  const wrong = nonNegativeMetric(
    input?.wrongUrlRate,
    "citationAccuracy.wrongUrlRate",
  );
  if (allAbsent([verbatim, wrong]))
    return unknownCheck("citation-accuracy", "Citation accuracy");
  const lowVerbatim =
    verbatim !== undefined &&
    verbatim < TRIPWIRE_THRESHOLDS.citationVerbatimMin;
  const highWrong =
    wrong !== undefined && wrong > TRIPWIRE_THRESHOLDS.citationWrongMax;
  if (lowVerbatim || highWrong)
    return trippedCheck("citation-accuracy", {
      action: "force-snippets-only",
      detail:
        "Citation accuracy fell below 95% verbatim URLs or exceeded 2% wrong URLs; force snippets_only mode.",
    });
  return okCheck("citation-accuracy", "Citation accuracy within bounds.");
}

function exceedsLatencyLimit(input: {
  readonly median: number | undefined;
  readonly p95: number | undefined;
  readonly failOpen: number | undefined;
}): boolean {
  const checks: readonly [number | undefined, number][] = [
    [input.median, TRIPWIRE_THRESHOLDS.warmMedianTtftMaxMs],
    [input.p95, TRIPWIRE_THRESHOLDS.warmP95TtftMaxMs],
    [input.failOpen, TRIPWIRE_THRESHOLDS.timeoutFailOpenMaxRate],
  ];
  return checks.some(([value, limit]) => value !== undefined && value > limit);
}

function checkLatency(metrics: TripwireMetrics): TripwireEvaluation {
  const input = metrics.latency;
  const median = nonNegativeMetric(
    input?.warmMedianTtftMs,
    "latency.warmMedianTtftMs",
  );
  const p95 = nonNegativeMetric(input?.warmP95TtftMs, "latency.warmP95TtftMs");
  const failOpen = nonNegativeMetric(
    input?.timeoutFailOpenRate,
    "latency.timeoutFailOpenRate",
  );
  if (allAbsent([median, p95, failOpen]))
    return unknownCheck("warm-latency", "Warm latency");
  if (exceedsLatencyLimit({ median, p95, failOpen }))
    return trippedCheck("warm-latency", {
      action: "circuit-break-to-snippets-only",
      detail:
        "Warm TTFT (>2000ms median or >8000ms p95) or timeout fail-open rate (>15%) exceeded; circuit-break to snippets_only.",
    });
  return okCheck(
    "warm-latency",
    "Warm latency and timeout fail-open rate within bounds.",
  );
}

function checkOmlxStability(metrics: TripwireMetrics): TripwireEvaluation {
  const input = metrics.omlxStability;
  const counts = [
    nonNegativeMetric(
      input?.memoryGuardErrors10m,
      "omlxStability.memoryGuardErrors10m",
    ),
    nonNegativeMetric(
      input?.streamTruncatedErrors10m,
      "omlxStability.streamTruncatedErrors10m",
    ),
    nonNegativeMetric(
      input?.batchingErrors10m,
      "omlxStability.batchingErrors10m",
    ),
  ];
  if (allAbsent(counts))
    return unknownCheck("omlx-stability", "oMLX stability");
  if (sumPresent(counts) >= TRIPWIRE_THRESHOLDS.omlxErrors10mTrigger)
    return trippedCheck("omlx-stability", {
      action: "clamp-local-concurrency-1-and-fail-open",
      detail:
        "At least 2 oMLX memory-guard, STREAM_TRUNCATED, or batching errors in 10 minutes; clamp local concurrency to 1 and fail-open consultant.",
    });
  return okCheck("omlx-stability", "oMLX stability errors within bounds.");
}

function rollingSpendExceeded(
  rolling: number | undefined,
  baseline: number | undefined,
): boolean {
  if (rolling === undefined || rolling <= 0) return false;
  if (baseline === undefined || baseline <= 0) return true;
  return rolling / baseline > TRIPWIRE_THRESHOLDS.rollingSpendShareMax;
}

function checkFrontierCost(metrics: TripwireMetrics): TripwireEvaluation {
  const input = metrics.cost;
  const single = nonNegativeMetric(
    input?.maxSingleEscalationUsd,
    "cost.maxSingleEscalationUsd",
  );
  const rolling = nonNegativeMetric(
    input?.rollingFrontierSpendUsd,
    "cost.rollingFrontierSpendUsd",
  );
  const baseline = nonNegativeMetric(
    input?.alwaysFrontierBaselineUsd,
    "cost.alwaysFrontierBaselineUsd",
  );
  if (allAbsent([single, rolling, baseline]))
    return unknownCheck("frontier-cost", "Frontier cost");
  const singleOver = (single ?? 0) > TRIPWIRE_THRESHOLDS.singleEscalationMaxUsd;
  if (singleOver || rollingSpendExceeded(rolling, baseline))
    return trippedCheck("frontier-cost", {
      action: "hard-stop-auto-escalation",
      detail:
        "Single escalation exceeded $0.50, rolling frontier spend lacked a positive baseline, or spend exceeded 35% of always-frontier baseline; hard-stop auto-escalation.",
    });
  return okCheck("frontier-cost", "Frontier escalation spend within bounds.");
}

function checkPrivacy(metrics: TripwireMetrics): TripwireEvaluation {
  const input = metrics.privacy;
  const bypass = checkedMetricNumber(input?.privacyBypassCount, {
    label: "privacy.privacyBypassCount",
    sign: "non-negative",
  });
  const leaks = checkedMetricNumber(input?.secretLeakCount, {
    label: "privacy.secretLeakCount",
    sign: "non-negative",
  });
  if (bypass === undefined && leaks === undefined)
    return unknownCheck("privacy-zero-tolerance", "Privacy");
  if ((bypass ?? 0) + (leaks ?? 0) > 0)
    return trippedCheck("privacy-zero-tolerance", {
      action: "immediate-fail-closed-block",
      detail:
        "Zero-tolerance privacy refusal bypass or secret leak detected; block all external escalation immediately.",
    });
  return okCheck(
    "privacy-zero-tolerance",
    "Zero privacy bypasses or secret leaks.",
  );
}

function aggregateStatus(
  trippedCount: number,
  unknownCount: number,
): TripwireCheckStatus {
  if (trippedCount > 0) return "tripped";
  if (unknownCount > 0) return "unknown";
  return "ok";
}

export function evaluateTripwires(metrics: TripwireMetrics): TripwireReport {
  const checks: readonly TripwireEvaluation[] = [
    checkEscalationRate(metrics),
    checkRegression(metrics),
    checkCitationAccuracy(metrics),
    checkLatency(metrics),
    checkOmlxStability(metrics),
    checkFrontierCost(metrics),
    checkPrivacy(metrics),
  ];
  const tripped = checks.filter((item) => item.status === "tripped");
  const trippedIds = tripped.map((item) => item.id);
  const unknownIds = checks
    .filter((item) => item.status === "unknown")
    .map((item) => item.id);
  const recommendedActions = tripped.map((item) => item.action);
  return {
    status: aggregateStatus(trippedIds.length, unknownIds.length),
    checks,
    trippedIds,
    unknownIds,
    recommendedActions,
    blockEscalation: trippedIds.some((id) =>
      ESCALATION_BLOCKING_TRIPWIRE_IDS.has(id),
    ),
    forceSnippetsOnly: trippedIds.some((id) => snippetsOnlyTriggers.has(id)),
    disableConsultant: trippedIds.some((id) => consultantDisablers.has(id)),
    recommendedLocalConcurrency: trippedIds.includes("omlx-stability") ? 1 : 2,
  };
}
