import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  flagString,
  parseFlags,
  parsePositiveIntFlag,
} from "./harness-flags.ts";
import { executeTaskRun, loadOmlxApiKey, runPool } from "./harness-runner.ts";
import {
  collectOrderedRecords,
  loadExistingRecords,
  writeGuardedFile,
} from "./manifest-resume.ts";
import { BENCH_ROOT, buildRunManifest } from "./manifest.ts";
import { detectNetworkSandbox } from "./sandbox.ts";
import { resolveStrategy } from "./strategies.ts";
import type {
  CorpusManifest,
  ManifestTaskEntry,
  RunRecord,
  StrategyBudgets,
} from "./types.ts";
import { loadCorpusManifest } from "./workspace-bundle.ts";

const REPO_ROOT = resolve(BENCH_ROOT, "..", "..");

export interface BaselineCliOptions {
  readonly arm: string;
  readonly split: string;
  readonly task: string | null;
  readonly concurrency: number;
  readonly resume: boolean;
  readonly retryErrors: boolean;
}

export function parseBaselineArgs(argv: readonly string[]): BaselineCliOptions {
  const flags = parseFlags(argv);
  if (flags["task"] === true) {
    throw new Error("Invalid --task: missing value");
  }
  return {
    arm: flagString(flags, "arm") ?? "all",
    split: flagString(flags, "split") ?? "all",
    task: flagString(flags, "task"),
    concurrency: parsePositiveIntFlag(flags, {
      key: "concurrency",
      fallback: 2,
    }),
    resume: Boolean(flags["resume"]),
    retryErrors: Boolean(flags["retry-errors"]),
  };
}

function defaultBudgets(manifest: CorpusManifest): StrategyBudgets {
  return {
    maxAttempts: 1,
    maxTurns: manifest.limits.localMaxTurns,
    maxTotalTokens: 200_000,
    maxTokensPerTurn: manifest.limits.localMaxTokensPerTurn,
    wallTimeoutMs: manifest.limits.taskWallTimeLimitMs,
    testTimeoutMs: manifest.limits.testCommandTimeoutMs,
    maxBudgetUsd: manifest.limits.frontierMaxBudgetUsdPerTask,
  };
}

interface BaselineFlushState {
  readonly outPath: string;
  readonly entries: readonly ManifestTaskEntry[];
  readonly byId: Map<string, RunRecord>;
  readonly singleTask: string | null;
  readonly secrets: readonly string[];
  flushChain: Promise<void>;
}

async function flushBaselineRecords(
  state: BaselineFlushState,
): Promise<RunRecord[]> {
  let ordered: RunRecord[] = [];
  const next = state.flushChain.then(async () => {
    ordered = collectOrderedRecords(state.entries, state.byId);
    if (!state.singleTask) {
      await writeGuardedFile(state.outPath, {
        text: JSON.stringify(ordered, null, 2) + "\n",
        secrets: state.secrets,
      });
    }
  });
  state.flushChain = next.catch(() => undefined);
  await next;
  return ordered;
}

function logBaselineTask(
  meta: {
    readonly arm: string;
    readonly split: string;
    readonly completed: number;
    readonly total: number;
  },
  rec: RunRecord,
): void {
  const status = rec.verifiedPass ? "PASS" : `FAIL(${rec.failures.join(",")})`;
  console.log(
    `  [${meta.arm}/${meta.split}] (${String(meta.completed)}/${String(meta.total)}) ${rec.taskId}: ${status} | turns=${String(rec.turns)} retries=${String(rec.retries)} tok=${String(rec.totalTokens)} ${String(rec.wallTimeMs)}ms $${rec.apiCostUsd.toFixed(4)}`,
  );
}

function logSplitDone(
  meta: {
    readonly arm: string;
    readonly split: string;
    readonly started: number;
  },
  ordered: readonly RunRecord[],
): void {
  const passCount = ordered.filter((rec) => rec.verifiedPass).length;
  const elapsedSec = ((performance.now() - meta.started) / 1000).toFixed(1);
  const pct =
    ordered.length > 0
      ? ((passCount / ordered.length) * 100).toFixed(1)
      : "0.0";
  console.log(
    `[${meta.arm} / ${meta.split}] DONE in ${elapsedSec}s: ${String(passCount)}/${String(ordered.length)} verified pass (${pct}%).`,
  );
}

async function loadBaselineResumeMap(
  paths: { readonly manifestPath: string; readonly outPath: string },
  spec: {
    readonly opts: BaselineCliOptions;
    readonly runManifest: Awaited<ReturnType<typeof buildRunManifest>>;
    readonly secrets: readonly string[];
  },
): Promise<Map<string, RunRecord>> {
  const existingById = await loadExistingRecords(
    { manifestPath: paths.manifestPath, resultsPath: paths.outPath },
    { resume: spec.opts.resume, runManifest: spec.runManifest },
  );
  if (spec.opts.retryErrors) {
    for (const [id, rec] of existingById.entries()) {
      if (rec.error) existingById.delete(id);
    }
  }
  if (!spec.opts.task) {
    await writeGuardedFile(paths.manifestPath, {
      text: JSON.stringify(spec.runManifest, null, 2) + "\n",
      secrets: spec.secrets,
    });
  }
  return existingById;
}

interface PreparedBaselineRun {
  readonly strategy: Awaited<ReturnType<typeof resolveStrategy>>;
  readonly networkSandbox: Awaited<ReturnType<typeof detectNetworkSandbox>>;
  readonly budgets: StrategyBudgets;
  readonly sampling: {
    readonly seed: number;
    readonly temperature: number;
    readonly topP: number;
  };
  readonly existingById: Map<string, RunRecord>;
  readonly flushState: BaselineFlushState;
}

interface PrepareBaselineInput {
  readonly arm: string;
  readonly split: string;
  readonly opts: BaselineCliOptions;
  readonly apiKey: string;
  readonly entries: readonly ManifestTaskEntry[];
  readonly resultsDir: string;
}

async function prepareBaselineRun(
  manifest: CorpusManifest,
  run: PrepareBaselineInput,
): Promise<PreparedBaselineRun> {
  const strategy = await resolveStrategy({
    armId: run.arm,
    corpusManifest: manifest,
  });
  const networkSandbox = await detectNetworkSandbox();
  const budgets = defaultBudgets(manifest);
  const sampling = { seed: 42, temperature: 0, topP: 1 };
  await mkdir(run.resultsDir, { recursive: true });
  const outPath = join(run.resultsDir, `baseline-${run.arm}-${run.split}.json`);
  const manifestPath = join(
    run.resultsDir,
    `baseline-${run.arm}-${run.split}.manifest.json`,
  );
  const startedAt = new Date().toISOString();
  const runManifest = await buildRunManifest({
    benchRoot: BENCH_ROOT,
    repoRoot: REPO_ROOT,
    corpusManifest: manifest,
    runId: `baseline-${run.arm}-${run.split}-${startedAt.replace(/[:.]/g, "-")}`,
    strategy,
    modelId: strategy.defaultModelId,
    endpoint: strategy.defaultEndpoint,
    split: run.split,
    taskIds: run.entries.map((entry) => entry.id),
    concurrency: run.opts.concurrency,
    sampling,
    budgets,
    networkSandbox,
    startedAt,
  });
  const secrets = run.apiKey ? [run.apiKey] : [];
  const existingById = await loadBaselineResumeMap(
    { manifestPath, outPath },
    { opts: run.opts, runManifest, secrets },
  );
  return {
    strategy,
    networkSandbox,
    budgets,
    sampling,
    existingById,
    flushState: {
      outPath,
      entries: run.entries,
      byId: existingById,
      singleTask: run.opts.task,
      secrets,
      flushChain: Promise.resolve(),
    },
  };
}

export async function runBaselineArmSplit(
  manifest: CorpusManifest,
  run: {
    readonly arm: string;
    readonly split: string;
    readonly opts: BaselineCliOptions;
    readonly apiKey: string;
    readonly resultsDir?: string;
  },
): Promise<RunRecord[]> {
  const entries = manifest.tasks.filter(
    (entry) =>
      entry.split === run.split &&
      (!run.opts.task || entry.id === run.opts.task),
  );
  if (entries.length === 0 && run.opts.task) {
    throw new Error(
      `Unknown task ID "${run.opts.task}" for split=${run.split}`,
    );
  }
  if (entries.length === 0) return [];
  const prep = await prepareBaselineRun(manifest, {
    ...run,
    entries,
    resultsDir: run.resultsDir ?? join(BENCH_ROOT, "results"),
  });
  const toRun = entries.filter((entry) => !prep.existingById.has(entry.id));
  console.log(
    `[${run.arm} / ${run.split}] Running ${String(toRun.length)}/${String(entries.length)} tasks (concurrency=${String(run.opts.concurrency)})...`,
  );
  const started = performance.now();
  let completed = 0;
  await runPool(toRun, {
    concurrency: run.opts.concurrency,
    fn: async (entry) => {
      const rec = await executeTaskRun({
        entry,
        strategy: prep.strategy,
        corpusManifest: manifest,
        budgets: prep.budgets,
        sampling: prep.sampling,
        credentials: { omlxApiKey: run.apiKey },
        networkSandbox: prep.networkSandbox,
        benchRoot: BENCH_ROOT,
      });
      completed += 1;
      prep.existingById.set(rec.taskId, rec);
      await flushBaselineRecords(prep.flushState);
      logBaselineTask(
        { arm: run.arm, split: run.split, completed, total: toRun.length },
        rec,
      );
      return rec;
    },
  });
  const ordered = await flushBaselineRecords(prep.flushState);
  logSplitDone({ arm: run.arm, split: run.split, started }, ordered);
  return ordered;
}

export async function runBaselineCli(
  argv = process.argv.slice(2),
): Promise<void> {
  const manifest = await loadCorpusManifest(BENCH_ROOT);
  const opts = parseBaselineArgs(argv);
  const arms =
    opts.arm === "all"
      ? ["cloving-search-replace", "qwen-local-wholefile", "frontier-claude"]
      : [opts.arm];
  const splits = opts.split === "all" ? ["dev", "holdout"] : [opts.split];
  const apiKey = arms.some((arm) => arm !== "frontier-claude")
    ? await loadOmlxApiKey()
    : "";
  await mkdir(join(BENCH_ROOT, "results"), { recursive: true });
  for (const arm of arms) {
    for (const split of splits) {
      await runBaselineArmSplit(manifest, { arm, split, opts, apiKey });
    }
  }
}
