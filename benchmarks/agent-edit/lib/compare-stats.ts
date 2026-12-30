import type {
  ComparisonImprovement,
  ComparisonRegression,
  ComparisonReport,
  McNemarResult,
  RunSummary,
} from "./compare-types.ts";
import { deriveFailureClass } from "./evaluator-gates.ts";
import type { NumericDelta, RunRecord, WilsonInterval } from "./types.ts";

export type {
  ComparisonImprovement,
  ComparisonRegression,
  ComparisonReport,
  McNemarResult,
  RunSummary,
};

const Z_95 = 1.959963984540054;

export function wilsonInterval(
  counts: { readonly successes: number; readonly total: number },
  z = Z_95,
): WilsonInterval {
  const { successes, total } = counts;
  if (total <= 0) return { rate: 0, low: 0, high: 0, n: 0, k: 0 };
  const p = successes / total;
  const z2 = z * z;
  const denom = 1 + z2 / total;
  const center = (p + z2 / (2 * total)) / denom;
  const half =
    (z * Math.sqrt((p * (1 - p) + z2 / (4 * total)) / total)) / denom;
  return {
    k: successes,
    n: total,
    rate: Number(p.toFixed(6)),
    low: Number(Math.max(0, center - half).toFixed(6)),
    high: Number(Math.min(1, center + half).toFixed(6)),
  };
}

function exactBinomialTwoSided(b: number, c: number): number {
  const discordant = b + c;
  if (discordant <= 0) return 1;
  const kMin = Math.min(b, c);
  const logFact: number[] = [0];
  for (let i = 1; i <= discordant; i++) {
    logFact.push((logFact[i - 1] ?? 0) + Math.log(i));
  }
  let tail = 0;
  const logHalfPow = -discordant * Math.LN2;
  const logFactN = logFact[discordant] ?? 0;
  for (let k = 0; k <= kMin; k++) {
    const logComb =
      logFactN - (logFact[k] ?? 0) - (logFact[discordant - k] ?? 0);
    tail += Math.exp(logComb + logHalfPow);
  }
  return Math.min(1, 2 * tail);
}

export function pairedMcNemar(counts: {
  readonly bothPass: number;
  readonly baselineOnlyPass: number;
  readonly candidateOnlyPass: number;
  readonly bothFail: number;
}): McNemarResult {
  const {
    bothPass,
    baselineOnlyPass: b,
    candidateOnlyPass: c,
    bothFail,
  } = counts;
  const n = bothPass + b + c + bothFail;
  const discordant = b + c;
  const exactPValue = exactBinomialTwoSided(b, c);
  const chiSquaredCorrected =
    discordant > 0
      ? Math.pow(Math.max(0, Math.abs(c - b) - 1), 2) / discordant
      : 0;
  const deltaRate = n > 0 ? (c - b) / n : 0;
  let deltaCi95Low = 0;
  let deltaCi95High = 0;
  if (n > 0) {
    const p10 = b / n;
    const p01 = c / n;
    const se = Math.sqrt(Math.max(0, p01 + p10 - Math.pow(p01 - p10, 2)) / n);
    deltaCi95Low = Math.max(-1, deltaRate - Z_95 * se);
    deltaCi95High = Math.min(1, deltaRate + Z_95 * se);
  }
  return {
    n,
    bothPass,
    baselineOnlyPass: b,
    candidateOnlyPass: c,
    bothFail,
    discordant,
    deltaPassRate: Number(deltaRate.toFixed(6)),
    deltaCi95: [
      Number(deltaCi95Low.toFixed(6)),
      Number(deltaCi95High.toFixed(6)),
    ],
    chiSquaredCorrected: Number(chiSquaredCorrected.toFixed(6)),
    exactPValue: Number(exactPValue.toFixed(6)),
    statisticallySignificantAt05: exactPValue < 0.05,
  };
}

export function medianValue(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) {
    return ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
  }
  return sorted[mid] ?? 0;
}

function percentileValue(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil(p * sorted.length) - 1),
  );
  return sorted[idx] ?? 0;
}

function inferBudgetFromError(err: string): string | null {
  if (/wall-time|timeout/i.test(err)) return "wallTimeoutMs";
  if (/max-total-tokens/i.test(err)) return "maxTotalTokens";
  if (/max-turns/i.test(err)) return "maxTurns";
  if (/max-attempts/i.test(err)) return "maxAttempts";
  return null;
}

export function classifyFailureRecord(rec: RunRecord): string {
  if (rec.verifiedPass) return "pass";
  if (
    rec.failureClass &&
    rec.failureClass.length > 0 &&
    rec.failureClass !== "pass"
  ) {
    return rec.failureClass;
  }
  const err = rec.error ?? "";
  const budgetExceeded = rec.budgetExceeded ?? inferBudgetFromError(err);
  return deriveFailureClass(rec.failures, {
    budgetExceeded,
    error: err.length > 0 ? err : null,
  });
}

function groupByKey(
  rows: readonly RunRecord[],
  picker: (row: RunRecord) => string,
): Record<string, WilsonInterval> {
  const counts: Record<string, { pass: number; total: number }> = {};
  for (const row of rows) {
    const key = picker(row);
    const bucket = counts[key] ?? { pass: 0, total: 0 };
    bucket.total += 1;
    if (row.verifiedPass) bucket.pass += 1;
    counts[key] = bucket;
  }
  const output: Record<string, WilsonInterval> = {};
  for (const key of Object.keys(counts).sort()) {
    const bucket = counts[key];
    if (bucket) {
      output[key] = wilsonInterval({
        successes: bucket.pass,
        total: bucket.total,
      });
    }
  }
  return output;
}

function countTaxonomy(rows: readonly RunRecord[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const row of rows) {
    const cls = classifyFailureRecord(row);
    if (cls !== "pass") counts[cls] = (counts[cls] ?? 0) + 1;
  }
  return Object.fromEntries(
    Object.entries(counts).sort(([left], [right]) => left.localeCompare(right)),
  );
}

function sumField(
  rows: readonly RunRecord[],
  picker: (row: RunRecord) => number | undefined,
): number {
  return rows.reduce((acc, row) => acc + (picker(row) ?? 0), 0);
}

function summarizeEditsAndTurns(ordered: readonly RunRecord[]): {
  readonly edits: RunSummary["edits"];
  readonly turns: RunSummary["turns"];
} {
  const n = ordered.length;
  const editAttempts = sumField(ordered, (row) => row.editAttempts);
  const editSuccesses = sumField(ordered, (row) => row.editSuccesses);
  const retries = sumField(ordered, (row) => row.retries);
  const turns = sumField(ordered, (row) => row.turns);
  return {
    edits: {
      editAttempts,
      editSuccesses,
      editFailures: sumField(ordered, (row) => row.editFailures),
      invalidEdits: sumField(ordered, (row) => row.invalidEdits),
      ambiguousEditErrors: sumField(ordered, (row) => row.ambiguousEditErrors),
      editApplyRate:
        editAttempts > 0
          ? Number((editSuccesses / editAttempts).toFixed(6))
          : null,
      retries,
      apiRetries: sumField(ordered, (row) => row.apiRetries),
      meanRetries: n > 0 ? Number((retries / n).toFixed(4)) : 0,
    },
    turns: {
      total: turns,
      mean: n > 0 ? Number((turns / n).toFixed(4)) : 0,
      testRuns: sumField(ordered, (row) => row.testRuns),
    },
  };
}

function summarizeResources(
  ordered: readonly RunRecord[],
  verifiedPass: number,
): {
  readonly tokens: RunSummary["tokens"];
  readonly latencyMs: RunSummary["latencyMs"];
  readonly costUsd: RunSummary["costUsd"];
} {
  const n = ordered.length;
  const totalTokens = sumField(ordered, (row) => row.totalTokens);
  const wallTimes = ordered.map((row) => row.wallTimeMs);
  const totalWallTimeMs = sumField(ordered, (row) => row.wallTimeMs);
  const totalApiCostUsd = sumField(ordered, (row) => row.apiCostUsd);
  const totalAmortizedComputeUsd = sumField(
    ordered,
    (row) => row.amortizedComputeUsd,
  );
  return {
    tokens: {
      inputTokens: sumField(ordered, (row) => row.inputTokens),
      cachedInputTokens: sumField(ordered, (row) => row.cachedInputTokens),
      cacheCreationTokens: sumField(ordered, (row) => row.cacheCreationTokens),
      outputTokens: sumField(ordered, (row) => row.outputTokens),
      reasoningTokens: sumField(ordered, (row) => row.reasoningTokens),
      totalTokens,
      meanTotalTokens: n > 0 ? Math.round(totalTokens / n) : 0,
    },
    latencyMs: {
      total: totalWallTimeMs,
      mean: n > 0 ? Math.round(totalWallTimeMs / n) : 0,
      median: Math.round(medianValue(wallTimes)),
      p95: Math.round(percentileValue(wallTimes, 0.95)),
    },
    costUsd: {
      totalApiCostUsd: Number(totalApiCostUsd.toFixed(6)),
      apiCostPerVerified:
        verifiedPass > 0
          ? Number((totalApiCostUsd / verifiedPass).toFixed(6))
          : null,
      totalAmortizedComputeUsd: Number(totalAmortizedComputeUsd.toFixed(6)),
      amortizedComputePerVerified:
        verifiedPass > 0
          ? Number((totalAmortizedComputeUsd / verifiedPass).toFixed(6))
          : null,
    },
  };
}

export function summarizeRunRecords(rows: readonly RunRecord[]): RunSummary {
  const ordered = [...rows].sort((left, right) =>
    left.taskId.localeCompare(right.taskId),
  );
  const n = ordered.length;
  const verifiedPass = ordered.filter((row) => row.verifiedPass).length;
  const first = ordered[0];
  const activity = summarizeEditsAndTurns(ordered);
  const resources = summarizeResources(ordered, verifiedPass);
  return {
    arm: first?.arm ?? "unknown",
    modelId: first?.modelId ?? "unknown",
    split: first?.split ?? "unknown",
    taskCount: n,
    verifiedPass,
    verifiedPassWilson95: wilsonInterval({ successes: verifiedPass, total: n }),
    gates: {
      testsOk: ordered.filter((row) => row.testsOk).length,
      scopeOk: ordered.filter((row) => row.scopeOk).length,
      testIntegrityOk: ordered.filter((row) => row.testIntegrityOk).length,
      structuralOk: ordered.filter((row) => row.structuralOk).length,
      syntaxOk: ordered.filter((row) => row.syntaxOk).length,
    },
    edits: activity.edits,
    turns: activity.turns,
    tokens: resources.tokens,
    latencyMs: resources.latencyMs,
    costUsd: resources.costUsd,
    failureTaxonomy: countTaxonomy(ordered),
    byCategory: groupByKey(ordered, (row) => row.category),
    byLanguage: groupByKey(ordered, (row) => row.language),
  };
}

export function numericDelta(baseVal: number, candVal: number): NumericDelta {
  const abs = Number((candVal - baseVal).toFixed(6));
  let pct: number | null;
  if (baseVal === 0) {
    pct = candVal === 0 ? 0 : null;
  } else {
    pct = Number((((candVal - baseVal) / baseVal) * 100).toFixed(2));
  }
  return { baseline: baseVal, candidate: candVal, delta: abs, deltaPct: pct };
}
