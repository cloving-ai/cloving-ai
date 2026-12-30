import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  compareRuns,
  loadRunArtifact,
  renderComparisonMarkdown,
} from "./compare.ts";
import { canonicalJson, evaluateWorkspace } from "./evaluator.ts";
import {
  executeBenchmarkRun,
  loadCorpusManifest,
  type BenchmarkRunResult,
} from "./harness-runner.ts";
import { BENCH_ROOT } from "./manifest.ts";
import { getBuiltinStrategies } from "./strategies.ts";
import type { CorpusManifest } from "./types.ts";
import { loadTaskDefinition } from "./workspace-bundle.ts";

type FlagMap = Record<string, string | boolean>;

function parseFlags(argv: readonly string[]): FlagMap {
  const flags: FlagMap = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token?.startsWith("--")) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith("--")) {
      flags[key] = true;
    } else {
      flags[key] = next;
      i += 1;
    }
  }
  return flags;
}

function flagString(flags: FlagMap, key: string): string | null {
  const value = flags[key];
  return typeof value === "string" ? value : null;
}

function flagNumber(flags: FlagMap, key: string): number | null {
  const value = flags[key];
  if (typeof value !== "string") return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

export function parsePositiveIntFlag(
  flags: FlagMap,
  spec: { readonly key: string; readonly fallback: number },
): number {
  const value = flags[spec.key];
  if (value === undefined) return spec.fallback;
  if (typeof value !== "string") {
    throw new Error(`Invalid --${spec.key}: expected positive integer >= 1`);
  }
  const trimmed = value.trim();
  const parsed = /^\d+$/.test(trimmed) ? Number(trimmed) : Number.NaN;
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error(
      `Invalid --${spec.key}: "${value}" (expected positive integer >= 1)`,
    );
  }
  return parsed;
}

function printUsage(): void {
  console.log(`Usage: node benchmarks/agent-edit/harness.mjs <command> [options]

Commands:
  run                   Run a benchmark arm in isolated disposable git worktrees
  compare               Compare baseline vs candidate runs (McNemar + Wilson 95% CI)
  reproduce-baseline    One-command baseline reproduction + frozen baseline comparison
  score                 Deterministically score a candidate workspace directory
  list-arms             List all built-in benchmark strategy arms
`);
}

async function handleScore(
  corpusManifest: CorpusManifest,
  flags: FlagMap,
): Promise<void> {
  const taskId = flagString(flags, "task");
  const candidateDir = flagString(flags, "candidate-dir");
  if (!taskId || !candidateDir) {
    console.error("score requires --task <id> and --candidate-dir <dir>");
    process.exit(1);
  }
  const entry = corpusManifest.tasks.find((item) => item.id === taskId);
  if (!entry) {
    console.error(`Unknown task: ${taskId}`);
    process.exit(1);
  }
  const { task } = await loadTaskDefinition(BENCH_ROOT, entry);
  const evalRes = await evaluateWorkspace({
    task,
    baseFiles: task.workspaceFiles,
    candidateDir: resolve(candidateDir),
  });
  console.log(
    canonicalJson(
      { scoreSha256: evalRes.scoreSha256, ...evalRes.deterministicScore },
      2,
    ),
  );
  process.exit(evalRes.verifiedPass ? 0 : 1);
}

function resolveOptionalOutPath(
  explicitFlag: string | null,
  fallback: { readonly outDir: string | null; readonly name: string },
): string | null {
  if (explicitFlag) return resolve(explicitFlag);
  if (fallback.outDir) return join(fallback.outDir, fallback.name);
  return null;
}

async function handleCompare(flags: FlagMap): Promise<void> {
  const baseline = flagString(flags, "baseline");
  const candidate = flagString(flags, "candidate");
  if (!baseline || !candidate) {
    console.error(
      "compare requires --baseline <path|dir> and --candidate <path|dir>",
    );
    process.exit(1);
  }
  const baseArt = await loadRunArtifact(resolve(baseline));
  const candArt = await loadRunArtifact(resolve(candidate));
  const comparison = compareRuns({
    baselineRecords: baseArt.records,
    candidateRecords: candArt.records,
    baselineLabel: flagString(flags, "baseline-label"),
    candidateLabel: flagString(flags, "candidate-label"),
    baselineManifest: baseArt.runManifest,
    candidateManifest: candArt.runManifest,
  });
  const compJson = canonicalJson(comparison, 2) + "\n";
  const compMd = renderComparisonMarkdown(comparison);
  const outDirFlag = flagString(flags, "out-dir");
  const outDir = outDirFlag ? resolve(outDirFlag) : null;
  if (outDir) await mkdir(outDir, { recursive: true });
  const outJsonPath = resolveOptionalOutPath(flagString(flags, "out-json"), {
    outDir,
    name: "comparison.json",
  });
  const outMdPath = resolveOptionalOutPath(flagString(flags, "out-md"), {
    outDir,
    name: "comparison.md",
  });
  if (outJsonPath) {
    await mkdir(dirname(outJsonPath), { recursive: true });
    await writeFile(outJsonPath, compJson, "utf8");
  }
  if (outMdPath) {
    await mkdir(dirname(outMdPath), { recursive: true });
    await writeFile(outMdPath, compMd, "utf8");
  }
  if (!outJsonPath) {
    process.stdout.write(compJson);
    return;
  }
  console.log(
    `[compare] matched=${String(comparison.pairing.matchedTasks)} baseline=${String(comparison.baseline.verifiedPass)}/${String(comparison.baseline.taskCount)} candidate=${String(comparison.candidate.verifiedPass)}/${String(comparison.candidate.taskCount)} mcnemar_p=${String(comparison.pairedPassComparison.exactPValue)} -> ${outJsonPath}`,
  );
}

function parseTaskIds(flags: FlagMap): string[] | null {
  const single = flagString(flags, "task");
  if (single) return [single];
  const list = flagString(flags, "tasks");
  if (!list) return null;
  return list
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function resolveRunOutDir(
  flags: FlagMap,
  meta: {
    readonly command: "run" | "reproduce-baseline";
    readonly armId: string;
    readonly split: string;
  },
): string {
  const outDirFlag = flagString(flags, "out-dir");
  if (outDirFlag) return resolve(outDirFlag);
  if (meta.command === "reproduce-baseline") {
    return join(BENCH_ROOT, "results", `repro-${meta.armId}-${meta.split}`);
  }
  return join(
    BENCH_ROOT,
    "results",
    `run-${meta.armId}-${meta.split}-${String(Date.now())}`,
  );
}

async function writeReproComparison(
  runRes: BenchmarkRunResult,
  meta: {
    readonly armId: string;
    readonly split: string;
    readonly outDir: string;
  },
): Promise<void> {
  const frozenBaselinePath = join(
    BENCH_ROOT,
    "results",
    `baseline-${meta.armId}-${meta.split}.json`,
  );
  const baseArt = await loadRunArtifact(frozenBaselinePath);
  const comparison = compareRuns({
    baselineRecords: baseArt.records,
    candidateRecords: runRes.records,
    baselineLabel: `frozen-z32.1:${meta.armId}:${meta.split}`,
    candidateLabel: `repro-harness:${meta.armId}:${meta.split}`,
    baselineManifest: baseArt.runManifest,
    candidateManifest: runRes.runManifest,
  });
  const compJsonPath = join(meta.outDir, "comparison.json");
  await writeFile(compJsonPath, canonicalJson(comparison, 2) + "\n", "utf8");
  await writeFile(
    join(meta.outDir, "comparison.md"),
    renderComparisonMarkdown(comparison),
    "utf8",
  );
  const deltaPass = comparison.deltas["verifiedPassCount"]?.delta ?? 0;
  console.log(
    `[reproduce-baseline] comparison written: ${compJsonPath} (matched=${String(comparison.pairing.matchedTasks)}, deltaPass=${String(deltaPass)}, mcnemar_p=${String(comparison.pairedPassComparison.exactPValue)}, regressions=${String(comparison.regressions.length)}, improvements=${String(comparison.improvements.length)})`,
  );
}

function buildRunRequest(
  command: "run" | "reproduce-baseline",
  flags: FlagMap,
): {
  readonly armId: string;
  readonly split: string;
  readonly outDir: string;
  readonly isRepro: boolean;
  readonly options: Parameters<typeof executeBenchmarkRun>[0];
} {
  const isRepro = command === "reproduce-baseline";
  const armId = flagString(flags, "arm") ?? "cloving-search-replace";
  const split = flagString(flags, "split") ?? (isRepro ? "holdout" : "dev");
  const outDir = resolveRunOutDir(flags, { command, armId, split });
  return {
    armId,
    split,
    outDir,
    isRepro,
    options: {
      armId,
      strategyModulePath: flagString(flags, "strategy-module"),
      split,
      taskIds: parseTaskIds(flags),
      modelId: flagString(flags, "model"),
      endpoint: flagString(flags, "endpoint"),
      seed: flagNumber(flags, "seed") ?? 42,
      temperature: flagNumber(flags, "temperature") ?? 0,
      concurrency: parsePositiveIntFlag(flags, {
        key: "concurrency",
        fallback: 2,
      }),
      maxAttempts: parsePositiveIntFlag(flags, {
        key: "max-attempts",
        fallback: 1,
      }),
      maxTurns: flagNumber(flags, "max-turns"),
      maxTotalTokens: flagNumber(flags, "max-total-tokens") ?? 200_000,
      wallTimeoutMs: flagNumber(flags, "wall-timeout-ms"),
      outDir,
      resume: Boolean(flags["resume"]),
      baselineRef: isRepro ? `results/baseline-${armId}-${split}.json` : null,
    },
  };
}

async function handleRun(
  command: "run" | "reproduce-baseline",
  flags: FlagMap,
): Promise<void> {
  const req = buildRunRequest(command, flags);
  const runRes = await executeBenchmarkRun(req.options);
  const w = runRes.summary.verifiedPassWilson95;
  console.log(
    `[harness] COMPLETE: ${String(w.k)}/${String(w.n)} verified pass (${(w.rate * 100).toFixed(1)}%, 95% CI [${(w.low * 100).toFixed(1)}%, ${(w.high * 100).toFixed(1)}%]) -> ${req.outDir}`,
  );
  if (req.isRepro) {
    await writeReproComparison(runRes, {
      armId: req.armId,
      split: req.split,
      outDir: req.outDir,
    });
  }
}

function handleListArms(corpusManifest: CorpusManifest): void {
  for (const arm of Object.values(getBuiltinStrategies(corpusManifest))) {
    console.log(
      `${arm.id.padEnd(26)} adapter=${arm.adapterId.padEnd(24)} provider=${arm.provider.padEnd(20)} model=${arm.defaultModelId}`,
    );
  }
}

const HELP_FLAGS = new Set(["--help", "-h", "help"]);

async function dispatchCliCommand(
  command: string,
  context: { readonly corpusManifest: CorpusManifest; readonly flags: FlagMap },
): Promise<boolean> {
  if (command === "list-arms") {
    handleListArms(context.corpusManifest);
    return true;
  }
  if (command === "score") {
    await handleScore(context.corpusManifest, context.flags);
    return true;
  }
  if (command === "compare") {
    await handleCompare(context.flags);
    return true;
  }
  if (command === "run" || command === "reproduce-baseline") {
    await handleRun(command, context.flags);
    return true;
  }
  return false;
}

export async function runHarnessCli(
  argv = process.argv.slice(2),
): Promise<void> {
  const command = argv[0];
  if (!command || HELP_FLAGS.has(command)) {
    printUsage();
    return;
  }
  const flags = parseFlags(argv.slice(1));
  const corpusManifest = await loadCorpusManifest(BENCH_ROOT);
  const handled = await dispatchCliCommand(command, { corpusManifest, flags });
  if (handled) return;
  console.error(`Unknown command: ${command}`);
  printUsage();
  process.exit(1);
}

export async function runHarnessIfMain(moduleUrl: string): Promise<void> {
  const invoked = process.argv[1];
  if (invoked !== undefined && resolve(invoked) === fileURLToPath(moduleUrl)) {
    await runHarnessCli();
  }
}
