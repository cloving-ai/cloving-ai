import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { deriveFailureClass, evaluateWorkspace } from "./evaluator.ts";
import { isRecord, parseJsonText } from "./json-decode.ts";
import { BENCH_ROOT } from "./manifest.ts";
import { detectNetworkSandbox } from "./sandbox.ts";
import { runStrategyWithBudgets, totalTokensFromStats } from "./strategies.ts";
import type {
  BenchmarkStrategy,
  CorpusManifest,
  EvalResult,
  ManifestTaskEntry,
  RunRecord,
  SandboxState,
  StrategyBudgets,
  StrategyCredentials,
  StrategySampling,
  StrategyStats,
  TaskDefinition,
  WorktreeHandle,
} from "./types.ts";
import {
  loadTaskDefinition,
  restoreWorkspacePermissions,
} from "./workspace-bundle.ts";
import { createTaskWorktree, verifyHoldoutIsolation } from "./worktree.ts";

const OMLX_SETTINGS_PATH = join(homedir(), ".omlx", "settings.json");

export async function loadOmlxApiKey(): Promise<string> {
  try {
    const parsed = parseJsonText(await readFile(OMLX_SETTINGS_PATH, "utf8"));
    if (!isRecord(parsed) || !isRecord(parsed["auth"])) return "";
    return typeof parsed["auth"]["api_key"] === "string"
      ? parsed["auth"]["api_key"]
      : "";
  } catch {
    return "";
  }
}

export function assertValidConcurrency(concurrency: number): number {
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new Error(
      `invalid-concurrency:${String(concurrency)} (expected positive integer >= 1)`,
    );
  }
  return concurrency;
}

export async function runPool<T, R>(
  items: readonly T[],
  options: {
    readonly concurrency: number;
    readonly fn: (item: T, index: number) => Promise<R>;
  },
): Promise<R[]> {
  const validConcurrency = assertValidConcurrency(options.concurrency);
  const results = new Array<R>(items.length);
  let idx = 0;
  async function worker(): Promise<void> {
    while (idx < items.length) {
      const current = idx;
      idx += 1;
      const item = items[current];
      if (item !== undefined) {
        results[current] = await options.fn(item, current);
      }
    }
  }
  const count = Math.min(validConcurrency, items.length);
  await Promise.all(Array.from({ length: count }, () => worker()));
  return results;
}

export interface ExecuteTaskRunOptions {
  readonly entry: ManifestTaskEntry;
  readonly strategy: BenchmarkStrategy;
  readonly corpusManifest: CorpusManifest;
  readonly budgets: StrategyBudgets;
  readonly sampling: StrategySampling;
  readonly modelId?: string | null;
  readonly endpoint?: string | null;
  readonly credentials?: StrategyCredentials;
  readonly networkSandbox?: SandboxState | null;
  readonly benchRoot?: string;
}

interface TaskOutcome {
  readonly modelId: string;
  readonly apiCostUsd: number;
  readonly wallTimeMs: number;
  readonly baseCommitSha: string;
  readonly stats: StrategyStats;
  readonly evalRes: EvalResult;
  readonly gitAddedLines: number;
  readonly gitDeletedLines: number;
}

function buildEditMetrics(
  s: StrategyStats,
): Pick<
  RunRecord,
  | "attempts"
  | "turns"
  | "retries"
  | "apiRetries"
  | "editAttempts"
  | "editSuccesses"
  | "editFailures"
  | "invalidEdits"
  | "ambiguousEditErrors"
  | "editApplyRate"
  | "testRuns"
  | "inputTokens"
  | "cachedInputTokens"
  | "cacheCreationTokens"
  | "outputTokens"
  | "reasoningTokens"
  | "totalTokens"
> {
  return {
    attempts: s.attempts,
    turns: s.turns,
    retries: s.editFailures + s.apiRetries,
    apiRetries: s.apiRetries,
    editAttempts: s.editAttempts,
    editSuccesses: s.editSuccesses,
    editFailures: s.editFailures,
    invalidEdits: s.invalidEdits,
    ambiguousEditErrors: s.ambiguousEditErrors,
    editApplyRate:
      s.editAttempts > 0
        ? Number((s.editSuccesses / s.editAttempts).toFixed(4))
        : null,
    testRuns: s.testRuns,
    inputTokens: s.inputTokens,
    cachedInputTokens: s.cachedInputTokens,
    cacheCreationTokens: s.cacheCreationTokens,
    outputTokens: s.outputTokens,
    reasoningTokens: s.reasoningTokens,
    totalTokens: totalTokensFromStats(s),
  };
}

function buildTaskRecord(
  options: ExecuteTaskRunOptions,
  outcome: TaskOutcome,
): RunRecord {
  const s = outcome.stats;
  const localHrRate =
    options.corpusManifest.pricingAssumptions.models["Qwen4-35B-A3B-oQ4e-mtp"]
      ?.localComputeAmortizedUsdPerHour ?? 0.5;
  const amortizedComputeUsd =
    options.strategy.provider === "anthropic-claude-cli"
      ? outcome.apiCostUsd
      : Number(((outcome.wallTimeMs / 3_600_000) * localHrRate).toFixed(6));
  const failures = [...outcome.evalRes.failures];
  if (s.budgetExceeded) {
    failures.push(`budget:${s.budgetExceeded}`);
    failures.sort();
  }
  const verifiedPass = outcome.evalRes.verifiedPass && !s.budgetExceeded;
  const failureClass = deriveFailureClass(failures, {
    budgetExceeded: s.budgetExceeded,
    error: s.error,
  });
  return {
    taskId: options.entry.id,
    split: options.entry.split,
    category: options.entry.category,
    language: options.entry.language,
    arm: options.strategy.id,
    adapterId: options.strategy.adapterId,
    modelId: outcome.modelId,
    timestamp: new Date().toISOString(),
    baseCommitSha: outcome.baseCommitSha,
    scoreSha256: outcome.evalRes.scoreSha256,
    verifiedPass,
    failureClass,
    testsOk: outcome.evalRes.testsOk,
    scopeOk: outcome.evalRes.scopeOk,
    testIntegrityOk: outcome.evalRes.testIntegrityOk,
    structuralOk: outcome.evalRes.structuralOk,
    syntaxOk: outcome.evalRes.syntaxOk,
    gitDiffConsistent: outcome.evalRes.gitDiffConsistent,
    touchedPaths: outcome.evalRes.touchedPaths,
    totalDiffLines: outcome.evalRes.totalDiffLines,
    gitAddedLines: outcome.gitAddedLines,
    gitDeletedLines: outcome.gitDeletedLines,
    failures,
    ...buildEditMetrics(s),
    wallTimeMs: outcome.wallTimeMs,
    apiCostUsd: Number(outcome.apiCostUsd.toFixed(6)),
    amortizedComputeUsd,
    budgetExceeded: s.budgetExceeded,
    error: s.error,
    deterministicScore: outcome.evalRes.deterministicScore,
  };
}

async function assertHoldoutSafe(
  entry: ManifestTaskEntry,
  context: { readonly workDir: string; readonly benchRoot: string },
): Promise<void> {
  if (entry.split !== "holdout") return;
  const check = await verifyHoldoutIsolation({
    workDir: context.workDir,
    holdoutSolutionsDir: join(context.benchRoot, "holdout-solutions"),
    taskId: entry.id,
  });
  if (!check.ok) {
    throw new Error(`holdout-isolation-violation:${check.reason ?? "unknown"}`);
  }
}

function buildErrorEvalResult(
  task: TaskDefinition,
  errMsg: string,
): EvalResult {
  const failures = [`runtime:${errMsg}`];
  const deterministicScore = {
    taskId: task.id,
    verifiedPass: false,
    failureClass: "provider_or_runtime_error",
    testsOk: false,
    scopeOk: false,
    testIntegrityOk: false,
    structuralOk: false,
    syntaxOk: false,
    gitDiffConsistent: null,
    testExitCode: 1,
    touchedPaths: [],
    createdPaths: [],
    deletedPaths: [],
    totalDiffLines: 0,
    failures,
    baseFileSha256: {},
    candidateFileSha256: {},
  };
  return {
    verifiedPass: false,
    failureClass: "provider_or_runtime_error",
    testsOk: false,
    scopeOk: false,
    testIntegrityOk: false,
    structuralOk: false,
    syntaxOk: false,
    gitDiffConsistent: null,
    touchedPaths: [],
    createdPaths: [],
    deletedPaths: [],
    totalDiffLines: 0,
    testExitCode: 1,
    testTimedOut: false,
    testNetworkBlocked: false,
    testSandboxMode: "error",
    testDurationMs: 0,
    testStdout: "",
    testStderr: errMsg,
    failures,
    deterministicScore,
    scoreSha256: "",
  };
}

async function evaluateWorktree(
  task: TaskDefinition,
  context: {
    readonly worktree: WorktreeHandle;
    readonly sandbox: SandboxState;
  },
): Promise<EvalResult> {
  await restoreWorkspacePermissions(context.worktree.workDir);
  const gitDiff = await context.worktree.inspectGitDiff();
  return evaluateWorkspace({
    task,
    baseFiles: task.workspaceFiles,
    candidateDir: context.worktree.workDir,
    isolatedHomeDir: null,
    networkSandbox: context.sandbox,
    gitDiff,
  });
}

async function scoreAfterTaskRun(
  task: TaskDefinition,
  context: {
    readonly worktree: WorktreeHandle;
    readonly sandbox: SandboxState;
    readonly stats: StrategyStats;
  },
): Promise<{
  readonly evalRes: EvalResult;
  readonly gitAddedLines: number;
  readonly gitDeletedLines: number;
}> {
  try {
    await restoreWorkspacePermissions(context.worktree.workDir);
    const gitDiff = await context.worktree.inspectGitDiff();
    const evalRes = await evaluateWorkspace({
      task,
      baseFiles: task.workspaceFiles,
      candidateDir: context.worktree.workDir,
      isolatedHomeDir: null,
      networkSandbox: context.sandbox,
      gitDiff,
    });
    return {
      evalRes,
      gitAddedLines: gitDiff.addedLines,
      gitDeletedLines: gitDiff.deletedLines,
    };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    context.stats.error = context.stats.error ?? `post-run-eval-error:${msg}`;
    return {
      evalRes: buildErrorEvalResult(task, msg),
      gitAddedLines: 0,
      gitDeletedLines: 0,
    };
  }
}

export async function executeTaskRun(
  options: ExecuteTaskRunOptions,
): Promise<RunRecord> {
  const benchRoot = options.benchRoot ?? BENCH_ROOT;
  const { task } = await loadTaskDefinition(benchRoot, options.entry);
  const sandbox = options.networkSandbox ?? (await detectNetworkSandbox());
  const worktree = await createTaskWorktree({
    workspaceFiles: task.workspaceFiles,
    taskId: options.entry.id,
    armId: options.strategy.id,
  });
  try {
    await assertHoldoutSafe(options.entry, {
      workDir: worktree.workDir,
      benchRoot,
    });
    const started = performance.now();
    const runResult = await runStrategyWithBudgets({
      strategy: options.strategy,
      task,
      worktree,
      budgets: options.budgets,
      sampling: options.sampling,
      promptTemplates: options.corpusManifest.promptTemplates,
      modelId: options.modelId ?? options.strategy.defaultModelId,
      endpoint: options.endpoint ?? options.strategy.defaultEndpoint,
      credentials: options.credentials ?? {},
      networkSandbox: sandbox,
      evaluateAttempt:
        options.budgets.maxAttempts > 1
          ? () => evaluateWorktree(task, { worktree, sandbox })
          : null,
    });
    const wallTimeMs = Math.round(performance.now() - started);
    const scored = await scoreAfterTaskRun(task, {
      worktree,
      sandbox,
      stats: runResult.stats,
    });
    return buildTaskRecord(options, {
      modelId: runResult.modelId,
      apiCostUsd: runResult.apiCostUsd,
      wallTimeMs,
      baseCommitSha: worktree.baseCommitSha,
      stats: runResult.stats,
      evalRes: scored.evalRes,
      gitAddedLines: scored.gitAddedLines,
      gitDeletedLines: scored.gitDeletedLines,
    });
  } finally {
    await restoreWorkspacePermissions(worktree.workDir);
    await worktree.cleanup();
  }
}
