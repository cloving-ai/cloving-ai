import {
  buildFrontierClaudeEnv,
  createFrontierClaudeStrategy,
  createNoopStrategy,
  loadExternalStrategy,
} from "./strategy-claude.ts";
import {
  createEmptyStats,
  createOpenAiCompatibleToolLoopStrategy,
  renderTaskPrompt,
  totalTokensFromStats,
} from "./strategy-openai.ts";
import type {
  BaselineConfig,
  BenchmarkStrategy,
  CorpusManifest,
  EvalResult,
  PromptTemplates,
  SandboxState,
  StrategyBudgets,
  StrategyCredentials,
  StrategyRunOutput,
  StrategySampling,
  StrategyStats,
  TaskDefinition,
  WorktreeHandle,
} from "./types.ts";
import { getToolDefinitions } from "./worker-edit.ts";

export {
  buildFrontierClaudeEnv,
  createEmptyStats,
  createOpenAiCompatibleToolLoopStrategy,
  renderTaskPrompt,
  totalTokensFromStats,
};

function buildLocalStrategy(
  cfg: BaselineConfig | undefined,
  spec: {
    readonly id: string;
    readonly adapterId: string;
    readonly fallbackDesc: string;
    readonly systemPrompt: string;
  },
): BenchmarkStrategy {
  return createOpenAiCompatibleToolLoopStrategy({
    id: spec.id,
    adapterId: spec.adapterId,
    description: cfg?.description ?? spec.fallbackDesc,
    provider: cfg?.provider ?? "omlx-local",
    defaultModelId: cfg?.modelId ?? "Qwen4-35B-A3B-oQ4e-mtp",
    defaultEndpoint:
      cfg?.endpoint ?? "http://127.0.0.1:8000/v1/chat/completions",
    systemPrompt: spec.systemPrompt,
    tools: getToolDefinitions(spec.id),
  });
}

export function getBuiltinStrategies(
  corpusManifest: CorpusManifest,
): Record<string, BenchmarkStrategy> {
  return {
    "cloving-search-replace": buildLocalStrategy(
      corpusManifest.baselines["cloving-search-replace"],
      {
        id: "cloving-search-replace",
        adapterId: "cloving-worker-edit-v1",
        fallbackDesc: "Cloving worker-edit search-replace",
        systemPrompt: corpusManifest.promptTemplates.localSearchReplaceSystem,
      },
    ),
    "qwen-local-wholefile": buildLocalStrategy(
      corpusManifest.baselines["qwen-local-wholefile"],
      {
        id: "qwen-local-wholefile",
        adapterId: "wholefile-write-v1",
        fallbackDesc: "Whole-file write local baseline",
        systemPrompt: corpusManifest.promptTemplates.localWholeFileSystem,
      },
    ),
    "frontier-claude": createFrontierClaudeStrategy(corpusManifest),
    noop: createNoopStrategy(),
  };
}

export async function resolveStrategy(options: {
  readonly armId: string;
  readonly strategyModulePath?: string | null;
  readonly corpusManifest: CorpusManifest;
}): Promise<BenchmarkStrategy> {
  if (options.strategyModulePath) {
    return loadExternalStrategy({
      strategyModulePath: options.strategyModulePath,
      corpusManifest: options.corpusManifest,
      armId: options.armId,
    });
  }
  const builtins = getBuiltinStrategies(options.corpusManifest);
  const matched = builtins[options.armId];
  if (!matched) {
    throw new Error(
      `Unknown arm "${options.armId}". Built-in arms: ${Object.keys(builtins).join(", ")} (or pass --strategy-module <path>).`,
    );
  }
  return matched;
}

function accumulateStats(target: StrategyStats, source: StrategyStats): void {
  target.turns += source.turns;
  target.apiRetries += source.apiRetries;
  target.editAttempts += source.editAttempts;
  target.editSuccesses += source.editSuccesses;
  target.editFailures += source.editFailures;
  target.invalidEdits += source.invalidEdits;
  target.ambiguousEditErrors += source.ambiguousEditErrors;
  target.testRuns += source.testRuns;
  target.inputTokens += source.inputTokens;
  target.cachedInputTokens += source.cachedInputTokens;
  target.cacheCreationTokens += source.cacheCreationTokens;
  target.outputTokens += source.outputTokens;
  target.reasoningTokens += source.reasoningTokens;
}

export interface RunStrategyWithBudgetsOptions {
  readonly strategy: BenchmarkStrategy;
  readonly task: TaskDefinition;
  readonly worktree: WorktreeHandle;
  readonly budgets: StrategyBudgets;
  readonly sampling: StrategySampling;
  readonly promptTemplates: PromptTemplates;
  readonly modelId: string;
  readonly endpoint: string | null;
  readonly credentials: StrategyCredentials;
  readonly networkSandbox: SandboxState;
  readonly evaluateAttempt?: (() => Promise<EvalResult>) | null;
}

interface AttemptOutcome {
  readonly output: StrategyRunOutput | null;
  readonly timedOut: boolean;
  readonly errorMessage: string | null;
}

async function runSingleAttemptWithTimeout(
  options: RunStrategyWithBudgetsOptions,
  context: {
    readonly attempt: number;
    readonly remainingMs: number;
    readonly modelId: string;
    readonly liveStats: StrategyStats;
  },
): Promise<AttemptOutcome> {
  const controller = new AbortController();
  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutHandle = setTimeout(() => {
      controller.abort();
      reject(new Error("budget:wall-time-exceeded"));
    }, context.remainingMs);
  });
  try {
    const output = await Promise.race([
      options.strategy.runTask({
        task: options.task,
        worktree: options.worktree,
        budgets: { ...options.budgets, wallTimeoutMs: context.remainingMs },
        sampling: options.sampling,
        promptTemplates: options.promptTemplates,
        modelId: context.modelId,
        endpoint: options.endpoint ?? options.strategy.defaultEndpoint,
        credentials: options.credentials,
        networkSandbox: options.networkSandbox,
        attempt: context.attempt,
        signal: controller.signal,
        liveStats: context.liveStats,
      }),
      timeoutPromise,
    ]);
    clearTimeout(timeoutHandle);
    return { output, timedOut: false, errorMessage: null };
  } catch (err: unknown) {
    clearTimeout(timeoutHandle);
    const msg = err instanceof Error ? err.message : String(err);
    const timedOut =
      msg === "budget:wall-time-exceeded" || controller.signal.aborted;
    return { output: null, timedOut, errorMessage: msg };
  }
}

function checkPostAttemptBudgets(
  stats: StrategyStats,
  limits: { readonly budgets: StrategyBudgets; readonly maxAttempts: number },
): void {
  if (stats.budgetExceeded) return;
  const tokens = totalTokensFromStats(stats);
  if (
    limits.budgets.maxTotalTokens > 0 &&
    tokens > limits.budgets.maxTotalTokens
  ) {
    stats.budgetExceeded = "maxTotalTokens";
    stats.error = `budget:max-total-tokens-exceeded:${String(tokens)}>${String(limits.budgets.maxTotalTokens)}`;
    return;
  }
  if (stats.turns > limits.budgets.maxTurns * limits.maxAttempts) {
    stats.budgetExceeded = "maxTurns";
    stats.error = `budget:max-turns-exceeded:${String(stats.turns)}`;
  }
}

function recordFailedAttempt(
  state: BudgetRunState,
  failed: {
    readonly liveStats: StrategyStats;
    readonly attemptResult: AttemptOutcome;
  },
): void {
  accumulateStats(state.aggregateStats, failed.liveStats);
  if (typeof failed.liveStats.apiCostUsd === "number") {
    state.totalApiCostUsd += failed.liveStats.apiCostUsd;
  }
  if (failed.attemptResult.timedOut) {
    state.aggregateStats.budgetExceeded = "wallTimeoutMs";
    state.aggregateStats.error = "budget:wall-time-exceeded";
    return;
  }
  state.aggregateStats.error = failed.attemptResult.errorMessage;
}

interface BudgetRunState {
  readonly aggregateStats: StrategyStats;
  lastModelId: string;
  totalApiCostUsd: number;
  extraMetadata: Record<string, unknown>;
}

function applySuccessfulAttempt(
  state: BudgetRunState,
  completed: {
    readonly output: StrategyRunOutput;
    readonly budgets: StrategyBudgets;
    readonly maxAttempts: number;
  },
): void {
  const { output } = completed;
  state.lastModelId = output.modelId || state.lastModelId;
  state.totalApiCostUsd += output.apiCostUsd;
  if (output.metadata) {
    state.extraMetadata = { ...state.extraMetadata, ...output.metadata };
  }
  accumulateStats(state.aggregateStats, output.stats);
  state.aggregateStats.budgetExceeded =
    output.stats.budgetExceeded ?? state.aggregateStats.budgetExceeded;
  state.aggregateStats.error = output.stats.error ?? state.aggregateStats.error;
  checkPostAttemptBudgets(state.aggregateStats, {
    budgets: completed.budgets,
    maxAttempts: completed.maxAttempts,
  });
}

async function safeWorktreeStep<T>(
  fn: () => Promise<T>,
  meta: { readonly stats: StrategyStats; readonly label: string },
): Promise<{ readonly ok: true; readonly value: T } | { readonly ok: false }> {
  try {
    return { ok: true, value: await fn() };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    meta.stats.error = meta.stats.error ?? `${meta.label}:${msg}`;
    return { ok: false };
  }
}

async function shouldStopAfterAttempt(
  options: RunStrategyWithBudgetsOptions,
  context: {
    readonly state: BudgetRunState;
    readonly attempt: number;
    readonly maxAttempts: number;
  },
): Promise<boolean> {
  if (
    context.state.aggregateStats.budgetExceeded ||
    !options.evaluateAttempt ||
    context.attempt >= context.maxAttempts
  ) {
    return true;
  }
  const evalCheck = await safeWorktreeStep(options.evaluateAttempt, {
    stats: context.state.aggregateStats,
    label: "evaluate-attempt-failed",
  });
  if (!evalCheck.ok || evalCheck.value.verifiedPass) return true;
  context.state.aggregateStats.error = null;
  return false;
}

export async function runStrategyWithBudgets(
  options: RunStrategyWithBudgetsOptions,
): Promise<StrategyRunOutput> {
  const maxAttempts = Math.max(1, options.budgets.maxAttempts);
  const overallDeadline = Date.now() + options.budgets.wallTimeoutMs;
  const state: BudgetRunState = {
    aggregateStats: createEmptyStats(),
    lastModelId: options.modelId || options.strategy.defaultModelId,
    totalApiCostUsd: 0,
    extraMetadata: {},
  };
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const remainingMs = overallDeadline - Date.now();
    if (remainingMs <= 50) {
      state.aggregateStats.budgetExceeded = "wallTimeoutMs";
      state.aggregateStats.error = "budget:wall-time-exceeded";
      break;
    }
    const resetOk =
      attempt === 1 ||
      (
        await safeWorktreeStep(() => options.worktree.resetToBase(), {
          stats: state.aggregateStats,
          label: "reset-to-base-failed",
        })
      ).ok;
    if (!resetOk) break;
    state.aggregateStats.attempts = attempt;
    const liveStats = createEmptyStats();
    const attemptResult = await runSingleAttemptWithTimeout(options, {
      attempt,
      remainingMs,
      modelId: state.lastModelId,
      liveStats,
    });
    if (!attemptResult.output) {
      recordFailedAttempt(state, { liveStats, attemptResult });
      break;
    }
    applySuccessfulAttempt(state, {
      output: attemptResult.output,
      budgets: options.budgets,
      maxAttempts,
    });
    if (
      await shouldStopAfterAttempt(options, { state, attempt, maxAttempts })
    ) {
      break;
    }
  }
  return {
    modelId: state.lastModelId,
    stats: state.aggregateStats,
    apiCostUsd: Number(state.totalApiCostUsd.toFixed(6)),
    metadata: state.extraMetadata,
  };
}
