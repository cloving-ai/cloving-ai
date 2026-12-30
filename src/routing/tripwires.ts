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

export interface TripwireMetrics {
  readonly escalationRate?: {
    readonly rolling50Rate?: number;
    readonly rolling20Rate?: number;
  };
  readonly regression?: {
    readonly passRateDeltaPp?: number;
    readonly scopeViolations?: number;
    readonly testIntegrityViolations?: number;
    readonly unsafeWriteViolations?: number;
  };
  readonly citationAccuracy?: {
    readonly verbatimUrlRate?: number;
    readonly wrongUrlRate?: number;
  };
  readonly latency?: {
    readonly warmMedianTtftMs?: number;
    readonly warmP95TtftMs?: number;
    readonly timeoutFailOpenRate?: number;
  };
  readonly omlxStability?: {
    readonly memoryGuardErrors10m?: number;
    readonly streamTruncatedErrors10m?: number;
    readonly batchingErrors10m?: number;
  };
  readonly cost?: {
    readonly maxSingleEscalationUsd?: number;
    readonly rollingFrontierSpendUsd?: number;
    readonly alwaysFrontierBaselineUsd?: number;
  };
  readonly privacy?: {
    readonly privacyBypassCount?: number;
    readonly secretLeakCount?: number;
  };
}

export interface TripwireEvaluation {
  readonly id: TripwireId;
  readonly tripped: boolean;
  readonly action: TripwireAction;
  readonly detail: string;
}

export interface TripwireReport {
  readonly status: "ok" | "tripped";
  readonly checks: readonly TripwireEvaluation[];
  readonly trippedIds: readonly TripwireId[];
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

function nonNegative(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return 0;
  return value < 0 ? 0 : value;
}

function checkEscalationRate(metrics: TripwireMetrics): TripwireEvaluation {
  const input = metrics.escalationRate;
  const r50 = input?.rolling50Rate;
  const r20 = input?.rolling20Rate;
  const over50 =
    r50 !== undefined && r50 > TRIPWIRE_THRESHOLDS.escalationRolling50Max;
  const over20 =
    r20 !== undefined && r20 > TRIPWIRE_THRESHOLDS.escalationRolling20Max;
  if (over50 || over20)
    return {
      id: "escalation-rate",
      tripped: true,
      action: "disable-cheap-first-routing",
      detail:
        "Escalation rate exceeded ceiling (>20% over 50 tasks or >30% over 20 tasks); switch to direct-local or direct-frontier.",
    };
  return {
    id: "escalation-rate",
    tripped: false,
    action: "none",
    detail: "Escalation rate within bounds.",
  };
}

function checkRegression(metrics: TripwireMetrics): TripwireEvaluation {
  const input = metrics.regression;
  const delta = input?.passRateDeltaPp;
  const violations =
    nonNegative(input?.scopeViolations) +
    nonNegative(input?.testIntegrityViolations) +
    nonNegative(input?.unsafeWriteViolations);
  const dropped =
    delta !== undefined && delta < TRIPWIRE_THRESHOLDS.regressionDeltaMinPp;
  if (dropped || violations > 0)
    return {
      id: "holdout-regression",
      tripped: true,
      action: "instant-rollback-baseline-and-disable-consultant",
      detail:
        "Holdout regression >2.0 pp or safety/integrity violation (>0) detected; roll back to baseline and disable consultant.",
    };
  return {
    id: "holdout-regression",
    tripped: false,
    action: "none",
    detail: "Holdout pass rate and integrity checks within bounds.",
  };
}

function checkCitationAccuracy(metrics: TripwireMetrics): TripwireEvaluation {
  const input = metrics.citationAccuracy;
  const verbatim = input?.verbatimUrlRate;
  const wrong = input?.wrongUrlRate;
  const lowVerbatim =
    verbatim !== undefined &&
    verbatim < TRIPWIRE_THRESHOLDS.citationVerbatimMin;
  const highWrong =
    wrong !== undefined && wrong > TRIPWIRE_THRESHOLDS.citationWrongMax;
  if (lowVerbatim || highWrong)
    return {
      id: "citation-accuracy",
      tripped: true,
      action: "force-snippets-only",
      detail:
        "Citation accuracy fell below 95% verbatim URLs or exceeded 2% wrong URLs; force snippets_only mode.",
    };
  return {
    id: "citation-accuracy",
    tripped: false,
    action: "none",
    detail: "Citation accuracy within bounds.",
  };
}

function checkLatency(metrics: TripwireMetrics): TripwireEvaluation {
  const input = metrics.latency;
  const medianOver =
    input?.warmMedianTtftMs !== undefined &&
    input.warmMedianTtftMs > TRIPWIRE_THRESHOLDS.warmMedianTtftMaxMs;
  const p95Over =
    input?.warmP95TtftMs !== undefined &&
    input.warmP95TtftMs > TRIPWIRE_THRESHOLDS.warmP95TtftMaxMs;
  const failOpenOver =
    input?.timeoutFailOpenRate !== undefined &&
    input.timeoutFailOpenRate > TRIPWIRE_THRESHOLDS.timeoutFailOpenMaxRate;
  if (medianOver || p95Over || failOpenOver)
    return {
      id: "warm-latency",
      tripped: true,
      action: "circuit-break-to-snippets-only",
      detail:
        "Warm TTFT (>2000ms median or >8000ms p95) or timeout fail-open rate (>15%) exceeded; circuit-break to snippets_only.",
    };
  return {
    id: "warm-latency",
    tripped: false,
    action: "none",
    detail: "Warm latency and timeout fail-open rate within bounds.",
  };
}

function checkOmlxStability(metrics: TripwireMetrics): TripwireEvaluation {
  const input = metrics.omlxStability;
  const total =
    nonNegative(input?.memoryGuardErrors10m) +
    nonNegative(input?.streamTruncatedErrors10m) +
    nonNegative(input?.batchingErrors10m);
  if (total >= TRIPWIRE_THRESHOLDS.omlxErrors10mTrigger)
    return {
      id: "omlx-stability",
      tripped: true,
      action: "clamp-local-concurrency-1-and-fail-open",
      detail:
        "At least 2 oMLX memory-guard, STREAM_TRUNCATED, or batching errors in 10 minutes; clamp local concurrency to 1 and fail-open consultant.",
    };
  return {
    id: "omlx-stability",
    tripped: false,
    action: "none",
    detail: "oMLX stability errors within bounds.",
  };
}

function checkFrontierCost(metrics: TripwireMetrics): TripwireEvaluation {
  const input = metrics.cost;
  const singleOver =
    input?.maxSingleEscalationUsd !== undefined &&
    input.maxSingleEscalationUsd > TRIPWIRE_THRESHOLDS.singleEscalationMaxUsd;
  const baseline = input?.alwaysFrontierBaselineUsd ?? 0;
  const rolling = input?.rollingFrontierSpendUsd ?? 0;
  const shareOver =
    baseline > 0 &&
    rolling / baseline > TRIPWIRE_THRESHOLDS.rollingSpendShareMax;
  if (singleOver || shareOver)
    return {
      id: "frontier-cost",
      tripped: true,
      action: "hard-stop-auto-escalation",
      detail:
        "Single escalation exceeded $0.50 or rolling frontier spend exceeded 35% of always-frontier baseline; hard-stop auto-escalation.",
    };
  return {
    id: "frontier-cost",
    tripped: false,
    action: "none",
    detail: "Frontier escalation spend within bounds.",
  };
}

function checkPrivacy(metrics: TripwireMetrics): TripwireEvaluation {
  const input = metrics.privacy;
  const total =
    nonNegative(input?.privacyBypassCount) +
    nonNegative(input?.secretLeakCount);
  if (total > 0)
    return {
      id: "privacy-zero-tolerance",
      tripped: true,
      action: "immediate-fail-closed-block",
      detail:
        "Zero-tolerance privacy refusal bypass or secret leak detected; block all external escalation immediately.",
    };
  return {
    id: "privacy-zero-tolerance",
    tripped: false,
    action: "none",
    detail: "Zero privacy bypasses or secret leaks.",
  };
}

const escalationBlockers: ReadonlySet<TripwireId> = new Set([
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
  const tripped = checks.filter((item) => item.tripped);
  const trippedIds = tripped.map((item) => item.id);
  const recommendedActions = tripped.map((item) => item.action);
  return {
    status: tripped.length > 0 ? "tripped" : "ok",
    checks,
    trippedIds,
    recommendedActions,
    blockEscalation: trippedIds.some((id) => escalationBlockers.has(id)),
    forceSnippetsOnly: trippedIds.some((id) => snippetsOnlyTriggers.has(id)),
    disableConsultant: trippedIds.some((id) => consultantDisablers.has(id)),
    recommendedLocalConcurrency: trippedIds.includes("omlx-stability") ? 1 : 2,
  };
}
