import type { NumericDelta, WilsonInterval } from "./types.ts";

export interface McNemarResult {
  readonly n: number;
  readonly bothPass: number;
  readonly baselineOnlyPass: number;
  readonly candidateOnlyPass: number;
  readonly bothFail: number;
  readonly discordant: number;
  readonly deltaPassRate: number;
  readonly deltaCi95: readonly [number, number];
  readonly chiSquaredCorrected: number;
  readonly exactPValue: number;
  readonly statisticallySignificantAt05: boolean;
}

export interface RunSummary {
  readonly arm: string;
  readonly modelId: string;
  readonly split: string;
  readonly taskCount: number;
  readonly verifiedPass: number;
  readonly verifiedPassWilson95: WilsonInterval;
  readonly gates: {
    readonly testsOk: number;
    readonly scopeOk: number;
    readonly testIntegrityOk: number;
    readonly structuralOk: number;
    readonly syntaxOk: number;
  };
  readonly edits: {
    readonly editAttempts: number;
    readonly editSuccesses: number;
    readonly editFailures: number;
    readonly invalidEdits: number;
    readonly ambiguousEditErrors: number;
    readonly editApplyRate: number | null;
    readonly retries: number;
    readonly apiRetries: number;
    readonly meanRetries: number;
  };
  readonly turns: {
    readonly total: number;
    readonly mean: number;
    readonly testRuns: number;
  };
  readonly tokens: {
    readonly inputTokens: number;
    readonly cachedInputTokens: number;
    readonly cacheCreationTokens: number;
    readonly outputTokens: number;
    readonly reasoningTokens: number;
    readonly totalTokens: number;
    readonly meanTotalTokens: number;
  };
  readonly latencyMs: {
    readonly total: number;
    readonly mean: number;
    readonly median: number;
    readonly p95: number;
  };
  readonly costUsd: {
    readonly totalApiCostUsd: number;
    readonly apiCostPerVerified: number | null;
    readonly totalAmortizedComputeUsd: number;
    readonly amortizedComputePerVerified: number | null;
  };
  readonly failureTaxonomy: Readonly<Record<string, number>>;
  readonly byCategory: Readonly<Record<string, WilsonInterval>>;
  readonly byLanguage: Readonly<Record<string, WilsonInterval>>;
}

export interface ComparisonRegression {
  readonly taskId: string;
  readonly category: string;
  readonly language: string;
  readonly candidateFailureClass: string;
  readonly candidateFailures: readonly string[];
  readonly candidateError: string | null;
}

export interface ComparisonImprovement {
  readonly taskId: string;
  readonly category: string;
  readonly language: string;
  readonly baselineFailureClass: string;
  readonly baselineFailures: readonly string[];
}

export interface ComparisonReport {
  readonly comparisonSchemaVersion: string;
  readonly baselineLabel: string;
  readonly candidateLabel: string;
  readonly pairing: {
    readonly matchedTasks: number;
    readonly baselineOnlyTasks: readonly string[];
    readonly candidateOnlyTasks: readonly string[];
    readonly exactTaskSetMatch: boolean;
  };
  readonly provenance: {
    readonly baselineManifestSha256: string | null;
    readonly candidateManifestSha256: string | null;
    readonly baselineHarnessSha256: string | null;
    readonly candidateHarnessSha256: string | null;
    readonly baselineModelId: string;
    readonly candidateModelId: string;
  };
  readonly baseline: RunSummary;
  readonly candidate: RunSummary;
  readonly pairedPassComparison: McNemarResult;
  readonly deltas: Readonly<Record<string, NumericDelta>>;
  readonly failureTaxonomyDelta: Readonly<
    Record<
      string,
      {
        readonly baseline: number;
        readonly candidate: number;
        readonly delta: number;
      }
    >
  >;
  readonly regressions: readonly ComparisonRegression[];
  readonly improvements: readonly ComparisonImprovement[];
}
