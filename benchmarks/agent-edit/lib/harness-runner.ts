import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { summarizeRunRecords, type RunSummary } from "./compare-stats.ts";
import { canonicalJson } from "./evaluator.ts";
import {
  assertValidConcurrency,
  executeTaskRun,
  loadOmlxApiKey,
  runPool,
  type ExecuteTaskRunOptions,
} from "./harness-task.ts";
import { decodeRunRecords, parseJsonText } from "./json-decode.ts";
import {
  assertNoSecretLeak,
  assertResumeManifestCompatible,
  BENCH_ROOT,
  buildRunManifest,
  type RunManifestDocument,
} from "./manifest.ts";
import { detectNetworkSandbox } from "./sandbox.ts";
import { resolveStrategy } from "./strategies.ts";
import type {
  BenchmarkStrategy,
  CorpusManifest,
  ManifestTaskEntry,
  RunRecord,
  SandboxState,
  StrategyBudgets,
  StrategySampling,
} from "./types.ts";
import { loadCorpusManifest } from "./workspace-bundle.ts";

export {
  executeTaskRun,
  loadCorpusManifest,
  loadOmlxApiKey,
  runPool,
  type ExecuteTaskRunOptions,
};

const REPO_ROOT = resolve(BENCH_ROOT, "..", "..");

export interface ExecuteBenchmarkRunOptions {
  readonly armId: string;
  readonly strategyModulePath?: string | null;
  readonly strategyOverride?: BenchmarkStrategy | null;
  readonly split?: string;
  readonly taskIds?: readonly string[] | null;
  readonly modelId?: string | null;
  readonly endpoint?: string | null;
  readonly seed?: number;
  readonly temperature?: number;
  readonly topP?: number;
  readonly concurrency?: number;
  readonly maxAttempts?: number;
  readonly maxTurns?: number | null;
  readonly maxTotalTokens?: number;
  readonly maxTokensPerTurn?: number | null;
  readonly wallTimeoutMs?: number | null;
  readonly testTimeoutMs?: number | null;
  readonly maxBudgetUsd?: number | null;
  readonly outDir: string;
  readonly resume?: boolean;
  readonly baselineRef?: string | null;
  readonly quiet?: boolean;
  readonly benchRoot?: string;
  readonly repoRoot?: string;
}

export interface BenchmarkRunResult {
  readonly runManifest: RunManifestDocument;
  readonly records: readonly RunRecord[];
  readonly summary: RunSummary;
  readonly paths: {
    readonly outDir: string;
    readonly manifestPath: string;
    readonly resultsPath: string;
    readonly summaryJsonPath: string;
    readonly summaryMdPath: string;
  };
}

function renderRunSummaryMarkdown(
  runManifest: RunManifestDocument,
  summary: RunSummary,
): string {
  const w = summary.verifiedPassWilson95;
  return [
    `# Benchmark Run Summary: \`${runManifest.strategy.armId}\` (${runManifest.corpus.split})`,
    ``,
    `- **Run ID**: \`${runManifest.runId}\``,
    `- **Repo SHA**: \`${runManifest.repo.repoSha}\` (dirty=\`${String(runManifest.repo.repoDirty)}\`)`,
    `- **Harness SHA-256**: \`${runManifest.harness.harnessSha256}\``,
    `- **Scoring SHA-256**: \`${runManifest.harness.scoringSha256}\``,
    `- **Corpus Manifest SHA-256**: \`${runManifest.corpus.corpusManifestSha256}\``,
    `- **Model**: \`${summary.modelId}\` (seed=\`${String(runManifest.sampling.seed)}\`, temperature=\`${String(runManifest.sampling.temperature)}\`)`,
    `- **Network Sandbox**: \`${runManifest.isolation.networkSandbox.mode}\` (enforced=\`${String(runManifest.isolation.networkSandbox.enforced)}\`)`,
    `- **Verified Pass**: **${String(w.k)}/${String(w.n)} (${(w.rate * 100).toFixed(1)}%, Wilson 95% CI [${(w.low * 100).toFixed(1)}%, ${(w.high * 100).toFixed(1)}%])**`,
    `- **Tokens**: ${String(summary.tokens.totalTokens)} total (${String(summary.tokens.meanTotalTokens)} mean/task)`,
    `- **Latency**: mean ${String(summary.latencyMs.mean)}ms, median ${String(summary.latencyMs.median)}ms, p95 ${String(summary.latencyMs.p95)}ms`,
    `- **Edits**: ${String(summary.edits.editSuccesses)}/${String(summary.edits.editAttempts)} applied (failures=${String(summary.edits.editFailures)}, invalid=${String(summary.edits.invalidEdits)}, ambig=${String(summary.edits.ambiguousEditErrors)}, retries=${String(summary.edits.retries)})`,
    `- **Cost**: API $${summary.costUsd.totalApiCostUsd.toFixed(4)}, Amortized $${summary.costUsd.totalAmortizedComputeUsd.toFixed(4)}`,
    ``,
  ].join("\n");
}

function selectRunEntries(
  manifest: CorpusManifest,
  options: {
    readonly split: string;
    readonly taskIds: readonly string[] | null;
  },
): ManifestTaskEntry[] {
  let entries = manifest.tasks.filter((task) =>
    options.split === "all" ? true : task.split === options.split,
  );
  if (options.taskIds && options.taskIds.length > 0) {
    const idSet = new Set(options.taskIds);
    entries = entries.filter((task) => idSet.has(task.id));
  }
  if (entries.length === 0) {
    throw new Error(
      `No corpus tasks matched split=${options.split} tasks=${JSON.stringify(options.taskIds)}`,
    );
  }
  return entries;
}

async function loadExistingRecords(
  paths: Pick<BenchmarkRunResult["paths"], "manifestPath" | "resultsPath">,
  options: {
    readonly resume: boolean;
    readonly runManifest: RunManifestDocument;
  },
): Promise<Map<string, RunRecord>> {
  const existing = new Map<string, RunRecord>();
  if (!options.resume) return existing;
  let records: RunRecord[];
  try {
    records = decodeRunRecords(await readFile(paths.resultsPath, "utf8"));
  } catch {
    return existing;
  }
  if (records.length === 0) return existing;
  let existingManifestRaw: unknown;
  try {
    existingManifestRaw = parseJsonText(
      await readFile(paths.manifestPath, "utf8"),
    );
  } catch {
    throw new Error("resume-manifest-missing-or-unreadable");
  }
  assertResumeManifestCompatible(existingManifestRaw, options.runManifest);
  for (const rec of records) existing.set(rec.taskId, rec);
  return existing;
}

function resolveBudgets(
  manifest: CorpusManifest,
  options: ExecuteBenchmarkRunOptions,
): StrategyBudgets {
  return {
    maxAttempts: Math.max(1, options.maxAttempts ?? 1),
    maxTurns: options.maxTurns ?? manifest.limits.localMaxTurns,
    maxTotalTokens: options.maxTotalTokens ?? 200_000,
    maxTokensPerTurn:
      options.maxTokensPerTurn ?? manifest.limits.localMaxTokensPerTurn,
    wallTimeoutMs: options.wallTimeoutMs ?? manifest.limits.taskWallTimeLimitMs,
    testTimeoutMs:
      options.testTimeoutMs ?? manifest.limits.testCommandTimeoutMs,
    maxBudgetUsd:
      options.maxBudgetUsd ?? manifest.limits.frontierMaxBudgetUsdPerTask,
  };
}

async function writeGuardedFile(
  filePath: string,
  payload: { readonly text: string; readonly secrets: readonly string[] },
): Promise<void> {
  assertNoSecretLeak(payload.text, payload.secrets);
  await writeFile(filePath, payload.text, "utf8");
}

interface PreparedRunContext {
  readonly benchRoot: string;
  readonly split: string;
  readonly concurrency: number;
  readonly corpusManifest: CorpusManifest;
  readonly strategy: BenchmarkStrategy;
  readonly budgets: StrategyBudgets;
  readonly sampling: StrategySampling;
  readonly entries: readonly ManifestTaskEntry[];
  readonly networkSandbox: SandboxState;
  readonly omlxApiKey: string;
  readonly secretsToGuard: readonly string[];
  readonly existingById: Map<string, RunRecord>;
  readonly runManifest: RunManifestDocument;
  readonly paths: BenchmarkRunResult["paths"];
}

function resolveRunPaths(outDir: string): BenchmarkRunResult["paths"] {
  return {
    outDir,
    manifestPath: join(outDir, "run-manifest.json"),
    resultsPath: join(outDir, "results.json"),
    summaryJsonPath: join(outDir, "summary.json"),
    summaryMdPath: join(outDir, "summary.md"),
  };
}

async function resolveRunStrategy(
  corpusManifest: CorpusManifest,
  options: ExecuteBenchmarkRunOptions,
): Promise<BenchmarkStrategy> {
  if (options.strategyOverride) return options.strategyOverride;
  return resolveStrategy({
    armId: options.armId,
    ...(options.strategyModulePath === undefined
      ? {}
      : { strategyModulePath: options.strategyModulePath }),
    corpusManifest,
  });
}

function resolveRunDefaults(options: ExecuteBenchmarkRunOptions): {
  readonly benchRoot: string;
  readonly repoRoot: string;
  readonly split: string;
  readonly concurrency: number;
  readonly sampling: StrategySampling;
} {
  const concurrency = assertValidConcurrency(options.concurrency ?? 2);
  return {
    benchRoot: options.benchRoot ?? BENCH_ROOT,
    repoRoot: options.repoRoot ?? REPO_ROOT,
    split: options.split ?? "dev",
    concurrency,
    sampling: {
      seed: options.seed ?? 42,
      temperature: options.temperature ?? 0,
      topP: options.topP ?? 1,
    },
  };
}

async function prepareBenchmarkRun(
  options: ExecuteBenchmarkRunOptions,
): Promise<PreparedRunContext> {
  const cfg = resolveRunDefaults(options);
  const corpusManifest = await loadCorpusManifest(cfg.benchRoot);
  const strategy = await resolveRunStrategy(corpusManifest, options);
  const budgets = resolveBudgets(corpusManifest, options);
  const entries = selectRunEntries(corpusManifest, {
    split: cfg.split,
    taskIds: options.taskIds ?? null,
  });
  const networkSandbox = await detectNetworkSandbox();
  const omlxApiKey =
    strategy.provider === "omlx-local" ? await loadOmlxApiKey() : "";
  const secretsToGuard = omlxApiKey ? [omlxApiKey] : [];
  await mkdir(options.outDir, { recursive: true });
  const paths = resolveRunPaths(options.outDir);
  const startedAt = new Date().toISOString();
  const runManifest = await buildRunManifest({
    benchRoot: cfg.benchRoot,
    repoRoot: cfg.repoRoot,
    corpusManifest,
    runId: `${strategy.id}-${cfg.split}-${startedAt.replace(/[:.]/g, "-")}`,
    strategy,
    modelId: options.modelId ?? strategy.defaultModelId,
    endpoint: options.endpoint ?? strategy.defaultEndpoint,
    split: cfg.split,
    taskIds: entries.map((entry) => entry.id),
    concurrency: cfg.concurrency,
    sampling: cfg.sampling,
    budgets,
    networkSandbox,
    startedAt,
    baselineRef: options.baselineRef ?? null,
  });
  const existingById = await loadExistingRecords(paths, {
    resume: Boolean(options.resume),
    runManifest,
  });
  await writeGuardedFile(paths.manifestPath, {
    text: JSON.stringify(runManifest, null, 2) + "\n",
    secrets: secretsToGuard,
  });
  return {
    ...cfg,
    corpusManifest,
    strategy,
    budgets,
    entries,
    networkSandbox,
    omlxApiKey,
    secretsToGuard,
    existingById,
    runManifest,
    paths,
  };
}

async function flushRunResults(ctx: PreparedRunContext): Promise<RunRecord[]> {
  const ordered = ctx.entries
    .map((entry) => ctx.existingById.get(entry.id))
    .filter((rec): rec is RunRecord => rec !== undefined);
  await writeGuardedFile(ctx.paths.resultsPath, {
    text: JSON.stringify(ordered, null, 2) + "\n",
    secrets: ctx.secretsToGuard,
  });
  return ordered;
}

async function finalizeBenchmarkRun(
  ctx: PreparedRunContext,
): Promise<BenchmarkRunResult> {
  const orderedRecords = await flushRunResults(ctx);
  ctx.runManifest.finishedAt = new Date().toISOString();
  await writeGuardedFile(ctx.paths.manifestPath, {
    text: JSON.stringify(ctx.runManifest, null, 2) + "\n",
    secrets: ctx.secretsToGuard,
  });
  const summary = summarizeRunRecords(orderedRecords);
  await writeGuardedFile(ctx.paths.summaryJsonPath, {
    text: canonicalJson(summary, 2) + "\n",
    secrets: ctx.secretsToGuard,
  });
  await writeFile(
    ctx.paths.summaryMdPath,
    renderRunSummaryMarkdown(ctx.runManifest, summary),
    "utf8",
  );
  return {
    runManifest: ctx.runManifest,
    records: orderedRecords,
    summary,
    paths: ctx.paths,
  };
}

function logHarnessProgress(
  ctx: PreparedRunContext,
  progress: {
    readonly completed: number;
    readonly total: number;
    readonly rec: RunRecord;
  },
): void {
  const { rec } = progress;
  const status = rec.verifiedPass
    ? "PASS"
    : `FAIL(${rec.failureClass ?? "unknown"}:${rec.failures.join(",")})`;
  console.log(
    `  [${ctx.strategy.id}/${ctx.split}] (${String(progress.completed)}/${String(progress.total)}) ${rec.taskId}: ${status} | turns=${String(rec.turns)} retries=${String(rec.retries)} tok=${String(rec.totalTokens)} ${String(rec.wallTimeMs)}ms`,
  );
}

export async function executeBenchmarkRun(
  options: ExecuteBenchmarkRunOptions,
): Promise<BenchmarkRunResult> {
  const ctx = await prepareBenchmarkRun(options);
  const toRun = ctx.entries.filter((entry) => !ctx.existingById.has(entry.id));
  if (!options.quiet) {
    console.log(
      `[harness] arm=${ctx.strategy.id} (${ctx.strategy.adapterId}) split=${ctx.split} tasks=${String(toRun.length)}/${String(ctx.entries.length)} concurrency=${String(ctx.concurrency)} seed=${String(ctx.sampling.seed)} temp=${String(ctx.sampling.temperature)} sandbox=${ctx.networkSandbox.mode}`,
    );
  }
  let completed = 0;
  await runPool(toRun, {
    concurrency: ctx.concurrency,
    fn: async (entry) => {
      const rec = await executeTaskRun({
        entry,
        strategy: ctx.strategy,
        corpusManifest: ctx.corpusManifest,
        budgets: ctx.budgets,
        sampling: ctx.sampling,
        modelId: options.modelId ?? ctx.strategy.defaultModelId,
        endpoint: options.endpoint ?? ctx.strategy.defaultEndpoint,
        credentials: { omlxApiKey: ctx.omlxApiKey },
        networkSandbox: ctx.networkSandbox,
        benchRoot: ctx.benchRoot,
      });
      completed += 1;
      ctx.existingById.set(rec.taskId, rec);
      await flushRunResults(ctx);
      if (!options.quiet) {
        logHarnessProgress(ctx, { completed, total: toRun.length, rec });
      }
      return rec;
    },
  });
  return finalizeBenchmarkRun(ctx);
}
