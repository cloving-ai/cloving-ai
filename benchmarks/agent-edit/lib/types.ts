export interface PreservedSnippetCheck {
  readonly file: string;
  readonly label: string;
  readonly snippet: string;
}

export interface PatternCheck {
  readonly file: string;
  readonly label: string;
  readonly pattern: string;
  readonly flags?: string;
}

export interface TaskDefinition {
  readonly id: string;
  readonly split: string;
  readonly category: string;
  readonly language: string;
  readonly prompt: string;
  readonly testCommand: string;
  readonly testTimeoutMs: number;
  readonly allowedPaths: readonly string[];
  readonly immutablePaths: readonly string[];
  readonly maxFilesTouched: number;
  readonly maxDiffLines: number;
  readonly preservedSnippets: readonly PreservedSnippetCheck[];
  readonly requiredPatterns: readonly PatternCheck[];
  readonly forbiddenPatterns: readonly PatternCheck[];
  readonly workspaceFiles: Readonly<Record<string, string>>;
}

export interface ManifestTaskEntry {
  readonly id: string;
  readonly split: string;
  readonly category: string;
  readonly language: string;
  readonly corpusDir: string;
  readonly testCommand: string;
  readonly allowedPaths: readonly string[];
  readonly immutablePaths: readonly string[];
  readonly maxFilesTouched: number;
  readonly maxDiffLines: number;
  readonly taskJsonSha256: string;
  readonly fixtureSha256: Readonly<Record<string, string>>;
}

export interface BaselineConfig {
  readonly description: string;
  readonly provider: string;
  readonly endpoint?: string;
  readonly modelId: string;
  readonly temperature?: number;
  readonly tools?: readonly string[];
}

export interface PromptTemplates {
  readonly localSearchReplaceSystem: string;
  readonly localWholeFileSystem: string;
  readonly taskUserTemplate: string;
}

export interface CorpusLimits {
  readonly taskWallTimeLimitMs: number;
  readonly testCommandTimeoutMs: number;
  readonly localMaxTurns: number;
  readonly localMaxTokensPerTurn: number;
  readonly frontierMaxBudgetUsdPerTask: number;
}

export interface PricingModelInfo {
  readonly localComputeAmortizedUsdPerHour?: number;
  readonly apiInputPer1M?: number;
  readonly apiCachedInputPer1M?: number;
  readonly apiOutputPer1M?: number;
  readonly inputPer1M?: number;
  readonly cachedReadPer1M?: number;
  readonly cacheWrite1hPer1M?: number;
  readonly outputPer1M?: number;
  readonly source?: string;
}

export interface PricingAssumptions {
  readonly currency: string;
  readonly notes: string;
  readonly models: Readonly<Record<string, PricingModelInfo>>;
}

export interface CorpusManifest {
  readonly schemaVersion: string;
  readonly frozenAt: string;
  readonly repoBaseSha: string;
  readonly repoBaseShortSha: string;
  readonly counts: {
    readonly total: number;
    readonly dev: number;
    readonly holdout: number;
  };
  readonly limits: CorpusLimits;
  readonly baselines: Readonly<Record<string, BaselineConfig>>;
  readonly pricingAssumptions: PricingAssumptions;
  readonly promptTemplates: PromptTemplates;
  readonly tasks: readonly ManifestTaskEntry[];
}

export interface SolutionBundle {
  readonly id: string;
  readonly split: string;
  readonly solutionFiles: Readonly<Record<string, string>>;
}

export interface SandboxState {
  readonly mode: string;
  readonly enforced: boolean;
  readonly holdoutReadBlocked: boolean;
  readonly binary: string | null;
  readonly profile: string | null;
  readonly reason: string | null;
}

export interface IsolatedCommandResult {
  readonly ok: boolean;
  readonly exitCode: number;
  readonly timedOut: boolean;
  readonly networkBlocked: boolean;
  readonly sandboxMode: string;
  readonly durationMs: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface GitDiffStatusEntry {
  readonly code: string;
  readonly path: string;
}

export interface GitDiffSummary {
  readonly touchedPaths: readonly string[];
  readonly modifiedPaths: readonly string[];
  readonly createdPaths: readonly string[];
  readonly deletedPaths: readonly string[];
  readonly addedLines: number;
  readonly deletedLines: number;
  readonly totalGitDiffLines: number;
  readonly statusEntries: readonly GitDiffStatusEntry[];
  readonly patch: string;
}

export interface DirectoryIdentity {
  readonly realpath: string;
  readonly dev: number;
  readonly ino: number;
}

export interface WorktreeHandle {
  readonly tempRoot: string;
  readonly workDir: string;
  readonly gitDir: string;
  readonly isolatedHomeDir: string;
  readonly workDirIdentity: DirectoryIdentity;
  readonly isolatedHomeIdentity: DirectoryIdentity;
  readonly baseCommitSha: string;
  readonly baseHashes: Readonly<Record<string, string>>;
  readonly inspectGitDiff: () => Promise<GitDiffSummary>;
  readonly resetToBase: () => Promise<void>;
  readonly cleanup: () => Promise<void>;
}

export interface DeterministicScore {
  readonly taskId: string;
  readonly verifiedPass: boolean;
  readonly failureClass: string;
  readonly testsOk: boolean;
  readonly scopeOk: boolean;
  readonly testIntegrityOk: boolean;
  readonly structuralOk: boolean;
  readonly syntaxOk: boolean;
  readonly gitDiffConsistent: boolean | null;
  readonly testExitCode: number;
  readonly touchedPaths: readonly string[];
  readonly createdPaths: readonly string[];
  readonly deletedPaths: readonly string[];
  readonly totalDiffLines: number;
  readonly failures: readonly string[];
  readonly baseFileSha256: Readonly<Record<string, string>>;
  readonly candidateFileSha256: Readonly<Record<string, string>>;
}

export interface EvalResult {
  readonly verifiedPass: boolean;
  readonly failureClass: string;
  readonly testsOk: boolean;
  readonly scopeOk: boolean;
  readonly testIntegrityOk: boolean;
  readonly structuralOk: boolean;
  readonly syntaxOk: boolean;
  readonly gitDiffConsistent: boolean | null;
  readonly touchedPaths: readonly string[];
  readonly createdPaths: readonly string[];
  readonly deletedPaths: readonly string[];
  readonly totalDiffLines: number;
  readonly testExitCode: number;
  readonly testTimedOut: boolean;
  readonly testNetworkBlocked: boolean;
  readonly testSandboxMode: string;
  readonly testDurationMs: number;
  readonly testStdout: string;
  readonly testStderr: string;
  readonly failures: readonly string[];
  readonly deterministicScore: DeterministicScore;
  readonly scoreSha256: string;
}

export interface StrategyStats {
  attempts: number;
  turns: number;
  apiRetries: number;
  editAttempts: number;
  editSuccesses: number;
  editFailures: number;
  invalidEdits: number;
  ambiguousEditErrors: number;
  testRuns: number;
  inputTokens: number;
  cachedInputTokens: number;
  cacheCreationTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  apiCostUsd?: number;
  budgetExceeded: string | null;
  error: string | null;
}

export interface StrategyBudgets {
  readonly maxAttempts: number;
  readonly maxTurns: number;
  readonly maxTotalTokens: number;
  readonly maxTokensPerTurn: number;
  readonly wallTimeoutMs: number;
  readonly testTimeoutMs: number;
  readonly maxBudgetUsd: number;
}

export interface StrategySampling {
  readonly seed: number;
  readonly temperature: number;
  readonly topP: number;
}

export interface StrategyCredentials {
  readonly omlxApiKey?: string;
}

export interface StrategyRunInput {
  readonly task: TaskDefinition;
  readonly worktree: WorktreeHandle;
  readonly budgets: StrategyBudgets;
  readonly sampling: StrategySampling;
  readonly promptTemplates: PromptTemplates;
  readonly modelId: string;
  readonly endpoint: string | null;
  readonly credentials: StrategyCredentials;
  readonly networkSandbox: SandboxState;
  readonly attempt?: number;
  readonly signal?: AbortSignal;
  readonly liveStats?: StrategyStats | null;
}

export interface StrategyRunOutput {
  readonly modelId: string;
  readonly stats: StrategyStats;
  readonly apiCostUsd: number;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface BenchmarkStrategy {
  readonly id: string;
  readonly adapterId: string;
  readonly description: string;
  readonly provider: string;
  readonly defaultModelId: string;
  readonly defaultEndpoint: string | null;
  readonly toolNames: readonly string[];
  readonly modulePath?: string | null;
  readonly runTask: (input: StrategyRunInput) => Promise<StrategyRunOutput>;
}

export interface RunRecord {
  readonly taskId: string;
  readonly split: string;
  readonly category: string;
  readonly language: string;
  readonly arm: string;
  readonly adapterId?: string;
  readonly modelId: string;
  readonly timestamp?: string;
  readonly baseCommitSha?: string;
  readonly scoreSha256?: string;
  readonly verifiedPass: boolean;
  readonly failureClass?: string;
  readonly testsOk: boolean;
  readonly scopeOk: boolean;
  readonly testIntegrityOk: boolean;
  readonly structuralOk: boolean;
  readonly syntaxOk: boolean;
  readonly gitDiffConsistent?: boolean | null;
  readonly touchedPaths?: readonly string[];
  readonly totalDiffLines?: number;
  readonly gitAddedLines?: number;
  readonly gitDeletedLines?: number;
  readonly failures: readonly string[];
  readonly attempts?: number;
  readonly turns: number;
  readonly retries: number;
  readonly apiRetries?: number;
  readonly editAttempts: number;
  readonly editSuccesses: number;
  readonly editFailures: number;
  readonly invalidEdits?: number;
  readonly ambiguousEditErrors: number;
  readonly editApplyRate?: number | null;
  readonly testRuns?: number;
  readonly inputTokens?: number;
  readonly cachedInputTokens?: number;
  readonly cacheCreationTokens?: number;
  readonly outputTokens: number;
  readonly reasoningTokens?: number;
  readonly totalTokens: number;
  readonly wallTimeMs: number;
  readonly apiCostUsd: number;
  readonly amortizedComputeUsd: number;
  readonly budgetExceeded?: string | null;
  readonly error?: string | null;
  readonly deterministicScore?: DeterministicScore;
}

export interface WilsonInterval {
  readonly k: number;
  readonly n: number;
  readonly rate: number;
  readonly low: number;
  readonly high: number;
}

export interface NumericDelta {
  readonly baseline: number;
  readonly candidate: number;
  readonly delta: number;
  readonly deltaPct: number | null;
}

export interface RunManifestProvenance {
  readonly corpus?: { readonly corpusManifestSha256?: string | null };
  readonly harness?: { readonly harnessSha256?: string | null };
}
