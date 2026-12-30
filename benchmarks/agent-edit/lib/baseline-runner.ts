import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { executeTaskRun, loadOmlxApiKey, runPool } from "./harness-runner.ts";
import { decodeRunRecords } from "./json-decode-records.ts";
import { BENCH_ROOT } from "./manifest.ts";
import { detectNetworkSandbox } from "./sandbox.ts";
import { resolveStrategy } from "./strategies.ts";
import type {
  CorpusManifest,
  ManifestTaskEntry,
  RunRecord,
  StrategyBudgets,
} from "./types.ts";
import { loadCorpusManifest } from "./workspace-bundle.ts";

interface BaselineCliOptions {
  readonly arm: string;
  readonly split: string;
  readonly task: string | null;
  readonly concurrency: number;
  readonly resume: boolean;
  readonly retryErrors: boolean;
}

function readFlagValue(argv: readonly string[], flag: string): string | null {
  const index = argv.indexOf(flag);
  if (index < 0) return null;
  return argv[index + 1] ?? null;
}

function parseBaselineArgs(argv: readonly string[]): BaselineCliOptions {
  const rawConc = readFlagValue(argv, "--concurrency");
  return {
    arm: readFlagValue(argv, "--arm") ?? "all",
    split: readFlagValue(argv, "--split") ?? "all",
    task: readFlagValue(argv, "--task"),
    concurrency: Math.max(1, Number(rawConc) || 2),
    resume: argv.includes("--resume"),
    retryErrors: argv.includes("--retry-errors"),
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

async function loadResumedMap(
  outPath: string,
  opts: Pick<BaselineCliOptions, "resume" | "retryErrors">,
): Promise<Map<string, RunRecord>> {
  const existing = new Map<string, RunRecord>();
  if (!opts.resume) return existing;
  try {
    const records = decodeRunRecords(await readFile(outPath, "utf8"));
    for (const rec of records) {
      if (opts.retryErrors && rec.error) continue;
      existing.set(rec.taskId, rec);
    }
  } catch {
    return existing;
  }
  return existing;
}

async function flushOrderedRecords(
  outPath: string,
  state: {
    readonly entries: readonly ManifestTaskEntry[];
    readonly byId: ReadonlyMap<string, RunRecord>;
    readonly singleTask: string | null;
  },
): Promise<RunRecord[]> {
  const ordered = state.entries
    .map((entry) => state.byId.get(entry.id))
    .filter((rec): rec is RunRecord => rec !== undefined);
  if (!state.singleTask) {
    await writeFile(outPath, JSON.stringify(ordered, null, 2) + "\n", "utf8");
  }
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

async function runArmSplit(
  manifest: CorpusManifest,
  run: {
    readonly arm: string;
    readonly split: string;
    readonly opts: BaselineCliOptions;
    readonly apiKey: string;
  },
): Promise<void> {
  const entries = manifest.tasks.filter(
    (entry) =>
      entry.split === run.split &&
      (!run.opts.task || entry.id === run.opts.task),
  );
  if (entries.length === 0) return;
  const strategy = await resolveStrategy({
    armId: run.arm,
    corpusManifest: manifest,
  });
  const networkSandbox = await detectNetworkSandbox();
  const outPath = join(
    BENCH_ROOT,
    "results",
    `baseline-${run.arm}-${run.split}.json`,
  );
  const existingById = await loadResumedMap(outPath, run.opts);
  const toRun = entries.filter((entry) => !existingById.has(entry.id));
  console.log(
    `[${run.arm} / ${run.split}] Running ${String(toRun.length)}/${String(entries.length)} tasks (concurrency=${String(run.opts.concurrency)})...`,
  );
  const started = performance.now();
  let completed = 0;
  const flushState = { entries, byId: existingById, singleTask: run.opts.task };
  await runPool(toRun, {
    concurrency: run.opts.concurrency,
    fn: async (entry) => {
      const rec = await executeTaskRun({
        entry,
        strategy,
        corpusManifest: manifest,
        budgets: defaultBudgets(manifest),
        sampling: { seed: 42, temperature: 0, topP: 1 },
        credentials: { omlxApiKey: run.apiKey },
        networkSandbox,
        benchRoot: BENCH_ROOT,
      });
      completed += 1;
      existingById.set(rec.taskId, rec);
      await flushOrderedRecords(outPath, flushState);
      logBaselineTask(
        { arm: run.arm, split: run.split, completed, total: toRun.length },
        rec,
      );
      return rec;
    },
  });
  const ordered = await flushOrderedRecords(outPath, flushState);
  logSplitDone({ arm: run.arm, split: run.split, started }, ordered);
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
      await runArmSplit(manifest, { arm, split, opts, apiKey });
    }
  }
}
