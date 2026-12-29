#!/usr/bin/env node
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  classifyFailureRecord,
  compareRuns,
  loadRunArtifact,
  renderComparisonMarkdown,
  summarizeRunRecords,
} from "./lib/compare.mjs";
import { canonicalJson, deriveFailureClass, evaluateWorkspace } from "./lib/evaluator.mjs";
import { assertNoSecretLeak, BENCH_ROOT, buildRunManifest } from "./lib/manifest.mjs";
import { detectNetworkSandbox } from "./lib/sandbox.mjs";
import {
  getBuiltinStrategies,
  resolveStrategy,
  runStrategyWithBudgets,
  totalTokensFromStats,
} from "./lib/strategies.mjs";
import { createTaskWorktree, verifyHoldoutIsolation } from "./lib/worktree.mjs";

const REPO_ROOT = resolve(BENCH_ROOT, "..", "..");
const OMLX_SETTINGS_PATH = "/Users/lucas/.omlx/settings.json";
const HOLDOUT_SOLUTIONS_DIR = join(BENCH_ROOT, "holdout-solutions");

export async function loadCorpusManifest(benchRoot = BENCH_ROOT) {
  return JSON.parse(await readFile(join(benchRoot, "manifest.json"), "utf8"));
}

async function loadOmlxApiKey() {
  try {
    const raw = await readFile(OMLX_SETTINGS_PATH, "utf8");
    const parsed = JSON.parse(raw);
    return typeof parsed?.auth?.api_key === "string" ? parsed.auth.api_key : "";
  } catch {
    return "";
  }
}

async function runPool(items, concurrency, fn) {
  const results = new Array(items.length);
  let idx = 0;
  async function worker() {
    while (idx < items.length) {
      const i = idx++;
      results[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
  return results;
}

/**
 * Executes a single benchmark task inside an isolated ephemeral git worktree,
 * enforces budgets, verifies holdout isolation, and computes deterministic scores.
 */
export async function executeTaskRun({
  entry,
  strategy,
  corpusManifest,
  budgets,
  sampling,
  modelId = null,
  endpoint = null,
  credentials = {},
  networkSandbox = null,
  benchRoot = BENCH_ROOT,
}) {
  const taskDir = join(benchRoot, entry.corpusDir);
  const baseDir = join(taskDir, "workspace");
  const task = JSON.parse(await readFile(join(taskDir, "task.json"), "utf8"));
  const resolvedSandbox = networkSandbox ?? (await detectNetworkSandbox());
  const worktree = await createTaskWorktree({
    baseDir,
    taskId: entry.id,
    armId: strategy.id,
  });

  try {
    // Defense-in-depth: guarantee holdout solutions are never present in workspace
    if (entry.split === "holdout") {
      const holdoutCheck = await verifyHoldoutIsolation({
        workDir: worktree.workDir,
        holdoutSolutionsDir: join(benchRoot, "holdout-solutions"),
        taskId: entry.id,
      });
      if (!holdoutCheck.ok) {
        throw new Error(`holdout-isolation-violation:${holdoutCheck.reason}`);
      }
    }

    const started = performance.now();
    const runResult = await runStrategyWithBudgets({
      strategy,
      task,
      worktree,
      budgets,
      sampling,
      promptTemplates: corpusManifest.promptTemplates,
      modelId: modelId ?? strategy.defaultModelId,
      endpoint: endpoint ?? strategy.defaultEndpoint ?? null,
      credentials,
      networkSandbox: resolvedSandbox,
      evaluateAttempt:
        budgets.maxAttempts > 1
          ? async () => {
              const gitDiff = await worktree.inspectGitDiff();
              return evaluateWorkspace({
                task,
                baseDir,
                candidateDir: worktree.workDir,
                isolatedHomeDir: worktree.isolatedHomeDir,
                networkSandbox: resolvedSandbox,
                gitDiff,
              });
            }
          : null,
    });
    const wallTimeMs = Math.round(performance.now() - started);

    const gitDiff = await worktree.inspectGitDiff();
    const evalRes = await evaluateWorkspace({
      task,
      baseDir,
      candidateDir: worktree.workDir,
      isolatedHomeDir: worktree.isolatedHomeDir,
      networkSandbox: resolvedSandbox,
      gitDiff,
    });

    const s = runResult.stats;
    const totalTokens = totalTokensFromStats(s);
    const totalRetries = (s.editFailures ?? 0) + (s.apiRetries ?? 0);
    const localHrRate =
      corpusManifest.pricingAssumptions.models["Qwen4-35B-A3B-oQ4e-mtp"]
        ?.localComputeAmortizedUsdPerHour ?? 0.5;
    const amortizedComputeUsd =
      strategy.provider === "anthropic-claude-cli"
        ? runResult.apiCostUsd
        : Number(((wallTimeMs / 3_600_000) * localHrRate).toFixed(6));

    const budgetFailed = Boolean(s.budgetExceeded);
    const verifiedPass = evalRes.verifiedPass && !budgetFailed;
    const failures = [...evalRes.failures];
    if (budgetFailed) {
      failures.push(`budget:${s.budgetExceeded}`);
      failures.sort();
    }
    const failureClass = deriveFailureClass(failures, s.budgetExceeded, s.error);

    return {
      taskId: entry.id,
      split: entry.split,
      category: entry.category,
      language: entry.language,
      arm: strategy.id,
      adapterId: strategy.adapterId,
      modelId: runResult.modelId,
      timestamp: new Date().toISOString(),
      baseCommitSha: worktree.baseCommitSha,
      scoreSha256: evalRes.scoreSha256,
      verifiedPass,
      failureClass,
      testsOk: evalRes.testsOk,
      scopeOk: evalRes.scopeOk,
      testIntegrityOk: evalRes.testIntegrityOk,
      structuralOk: evalRes.structuralOk,
      syntaxOk: evalRes.syntaxOk,
      gitDiffConsistent: evalRes.gitDiffConsistent,
      touchedPaths: evalRes.touchedPaths,
      totalDiffLines: evalRes.totalDiffLines,
      gitAddedLines: gitDiff.addedLines,
      gitDeletedLines: gitDiff.deletedLines,
      failures,
      attempts: s.attempts,
      turns: s.turns,
      retries: totalRetries,
      apiRetries: s.apiRetries,
      editAttempts: s.editAttempts,
      editSuccesses: s.editSuccesses,
      editFailures: s.editFailures,
      invalidEdits: s.invalidEdits ?? 0,
      ambiguousEditErrors: s.ambiguousEditErrors,
      editApplyRate:
        typeof s.editAttempts === "number" && s.editAttempts > 0
          ? Number((s.editSuccesses / s.editAttempts).toFixed(4))
          : null,
      testRuns: s.testRuns,
      inputTokens: s.inputTokens,
      cachedInputTokens: s.cachedInputTokens,
      cacheCreationTokens: s.cacheCreationTokens,
      outputTokens: s.outputTokens,
      reasoningTokens: s.reasoningTokens,
      totalTokens,
      wallTimeMs,
      apiCostUsd: Number(runResult.apiCostUsd.toFixed(6)),
      amortizedComputeUsd,
      budgetExceeded: s.budgetExceeded ?? null,
      error: s.error,
      deterministicScore: evalRes.deterministicScore,
    };
  } finally {
    await worktree.cleanup();
  }
}

/**
 * Executes a full benchmark run and writes:
 * - run-manifest.json
 * - results.jsonl
 * - summary.json
 * - summary.md
 */
export async function executeBenchmarkRun({
  armId,
  strategyModulePath = null,
  strategyOverride = null,
  split = "dev",
  taskIds = null,
  modelId = null,
  endpoint = null,
  seed = 42,
  temperature = 0,
  topP = 1,
  concurrency = 2,
  maxAttempts = 1,
  maxTurns = null,
  maxTotalTokens = 200_000,
  maxTokensPerTurn = null,
  wallTimeoutMs = null,
  testTimeoutMs = null,
  maxBudgetUsd = null,
  outDir,
  resume = false,
  baselineRef = null,
  quiet = false,
  benchRoot = BENCH_ROOT,
  repoRoot = REPO_ROOT,
}) {
  const corpusManifest = await loadCorpusManifest(benchRoot);
  const strategy =
    strategyOverride ??
    (await resolveStrategy({
      armId,
      strategyModulePath,
      corpusManifest,
    }));

  const budgets = {
    maxAttempts: Math.max(1, Number(maxAttempts) || 1),
    maxTurns: Number(maxTurns ?? corpusManifest.limits.localMaxTurns),
    maxTotalTokens: Number(maxTotalTokens ?? 200_000),
    maxTokensPerTurn: Number(maxTokensPerTurn ?? corpusManifest.limits.localMaxTokensPerTurn),
    wallTimeoutMs: Number(wallTimeoutMs ?? corpusManifest.limits.taskWallTimeLimitMs),
    testTimeoutMs: Number(testTimeoutMs ?? corpusManifest.limits.testCommandTimeoutMs),
    maxBudgetUsd: Number(maxBudgetUsd ?? corpusManifest.limits.frontierMaxBudgetUsdPerTask),
  };
  const sampling = {
    seed: Number(seed),
    temperature: Number(temperature),
    topP: Number(topP),
  };

  let entries = corpusManifest.tasks.filter((t) => (split === "all" ? true : t.split === split));
  if (Array.isArray(taskIds) && taskIds.length > 0) {
    const idSet = new Set(taskIds);
    entries = entries.filter((t) => idSet.has(t.id));
  }
  if (entries.length === 0) {
    throw new Error(`No corpus tasks matched split=${split} tasks=${JSON.stringify(taskIds)}`);
  }

  const networkSandbox = await detectNetworkSandbox();
  const needsOmlxKey = strategy.provider === "omlx-local";
  const omlxApiKey = needsOmlxKey ? await loadOmlxApiKey() : "";
  const secretsToGuard = omlxApiKey ? [omlxApiKey] : [];

  await mkdir(outDir, { recursive: true });
  const resultsPath = join(outDir, "results.jsonl");
  const manifestPath = join(outDir, "run-manifest.json");
  const summaryJsonPath = join(outDir, "summary.json");
  const summaryMdPath = join(outDir, "summary.md");

  const existingById = new Map();
  if (resume) {
    try {
      const raw = await readFile(resultsPath, "utf8");
      for (const line of raw.split(/\r?\n/).filter(Boolean)) {
        const rec = JSON.parse(line);
        existingById.set(rec.taskId, rec);
      }
    } catch {
      // fresh run
    }
  }

  const startedAt = new Date().toISOString();
  const runId = `${strategy.id}-${split}-${startedAt.replace(/[:.]/g, "-")}`;
  const runManifest = await buildRunManifest({
    benchRoot,
    repoRoot,
    corpusManifest,
    runId,
    strategy,
    modelId: modelId ?? strategy.defaultModelId,
    endpoint: endpoint ?? strategy.defaultEndpoint ?? null,
    split,
    taskIds: entries.map((e) => e.id),
    concurrency,
    sampling,
    budgets,
    networkSandbox,
    startedAt,
    baselineRef,
  });

  const manifestDraftJson = JSON.stringify(runManifest, null, 2) + "\n";
  assertNoSecretLeak(manifestDraftJson, secretsToGuard);
  await writeFile(manifestPath, manifestDraftJson, "utf8");

  const toRun = entries.filter((e) => !existingById.has(e.id));
  if (!quiet) {
    console.log(
      `[harness] arm=${strategy.id} (${strategy.adapterId}) split=${split} tasks=${toRun.length}/${entries.length} concurrency=${concurrency} seed=${sampling.seed} temp=${sampling.temperature} sandbox=${networkSandbox.mode}`,
    );
  }

  const flushResults = async () => {
    const ordered = entries.map((e) => existingById.get(e.id)).filter(Boolean);
    const body = ordered.map((r) => JSON.stringify(r)).join("\n") + (ordered.length ? "\n" : "");
    assertNoSecretLeak(body, secretsToGuard);
    await writeFile(resultsPath, body, "utf8");
  };

  let completed = 0;
  await runPool(toRun, concurrency, async (entry) => {
    const rec = await executeTaskRun({
      entry,
      strategy,
      corpusManifest,
      budgets,
      sampling,
      modelId: modelId ?? strategy.defaultModelId,
      endpoint: endpoint ?? strategy.defaultEndpoint ?? null,
      credentials: { omlxApiKey },
      networkSandbox,
      benchRoot,
    });
    completed += 1;
    existingById.set(rec.taskId, rec);
    await flushResults();
    if (!quiet) {
      const status = rec.verifiedPass ? "PASS" : `FAIL(${rec.failureClass}:${rec.failures.join(",")})`;
      console.log(
        `  [${strategy.id}/${split}] (${completed}/${toRun.length}) ${entry.id}: ${status} | turns=${rec.turns} retries=${rec.retries} tok=${rec.totalTokens} ${rec.wallTimeMs}ms`,
      );
    }
    return rec;
  });

  const orderedRecords = entries.map((e) => existingById.get(e.id)).filter(Boolean);
  await flushResults();

  runManifest.finishedAt = new Date().toISOString();
  const finalManifestJson = JSON.stringify(runManifest, null, 2) + "\n";
  assertNoSecretLeak(finalManifestJson, secretsToGuard);
  await writeFile(manifestPath, finalManifestJson, "utf8");

  const summary = summarizeRunRecords(orderedRecords);
  const summaryJson = canonicalJson(summary, 2) + "\n";
  assertNoSecretLeak(summaryJson, secretsToGuard);
  await writeFile(summaryJsonPath, summaryJson, "utf8");

  const w = summary.verifiedPassWilson95;
  const summaryMd = [
    `# Benchmark Run Summary: \`${strategy.id}\` (${split})`,
    ``,
    `- **Run ID**: \`${runId}\``,
    `- **Repo SHA**: \`${runManifest.repo.repoSha}\` (dirty=\`${runManifest.repo.repoDirty}\`)`,
    `- **Harness SHA-256**: \`${runManifest.harness.harnessSha256}\``,
    `- **Scoring SHA-256**: \`${runManifest.harness.scoringSha256}\``,
    `- **Corpus Manifest SHA-256**: \`${runManifest.corpus.corpusManifestSha256}\``,
    `- **Model**: \`${summary.modelId}\` (seed=\`${sampling.seed}\`, temperature=\`${sampling.temperature}\`)`,
    `- **Network Sandbox**: \`${runManifest.isolation.networkSandbox.mode}\` (enforced=\`${runManifest.isolation.networkSandbox.enforced}\`)`,
    `- **Verified Pass**: **${w.k}/${w.n} (${(w.rate * 100).toFixed(1)}%, Wilson 95% CI [${(w.low * 100).toFixed(1)}%, ${(w.high * 100).toFixed(1)}%])**`,
    `- **Tokens**: ${summary.tokens.totalTokens} total (${summary.tokens.meanTotalTokens} mean/task)`,
    `- **Latency**: mean ${summary.latencyMs.mean}ms, median ${summary.latencyMs.median}ms, p95 ${summary.latencyMs.p95}ms`,
    `- **Edits**: ${summary.edits.editSuccesses}/${summary.edits.editAttempts} applied (failures=${summary.edits.editFailures}, invalid=${summary.edits.invalidEdits}, ambig=${summary.edits.ambiguousEditErrors}, retries=${summary.edits.retries})`,
    `- **Cost**: API $${summary.costUsd.totalApiCostUsd.toFixed(4)}, Amortized $${summary.costUsd.totalAmortizedComputeUsd.toFixed(4)}`,
    ``,
  ].join("\n");
  await writeFile(summaryMdPath, summaryMd, "utf8");

  return {
    runManifest,
    records: orderedRecords,
    summary,
    paths: {
      outDir,
      manifestPath,
      resultsPath,
      summaryJsonPath,
      summaryMdPath,
    },
  };
}

function parseFlags(argv) {
  const flags = {};
  const positionals = [];
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith("--")) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i += 1;
      }
    } else {
      positionals.push(token);
    }
  }
  return { flags, positionals };
}

function printUsage() {
  console.log(`Usage: node benchmarks/agent-edit/harness.mjs <command> [options]

Commands:
  run                   Run a benchmark arm in isolated disposable git worktrees
    --arm <id>                 Arm ID (default: cloving-search-replace)
    --strategy-module <path>   Optional custom pluggable strategy ES module
    --split <dev|holdout|all>  Corpus split (default: dev)
    --task <id>                Single task ID filter
    --tasks <id1,id2,...>      Comma-separated task IDs
    --model <id>               Override model ID
    --endpoint <url>           Override OpenAI-compatible endpoint
    --seed <int>               Sampling seed (default: 42)
    --temperature <float>      Sampling temperature (default: 0)
    --concurrency <int>        Concurrent task workers (default: 2)
    --max-attempts <int>       Max attempts per task (default: 1)
    --max-turns <int>          Max turns per attempt (default: 12)
    --max-total-tokens <int>   Hard cumulative token cap per task (default: 200000)
    --wall-timeout-ms <int>    Hard wall-time cap per task (default: 180000)
    --out-dir <dir>            Output directory for manifest/results/summary
    --resume                   Resume from existing results.jsonl in --out-dir

  compare               Compare baseline vs candidate runs (McNemar + Wilson 95% CI)
    --baseline <path|dir>      Baseline JSONL or run directory
    --candidate <path|dir>     Candidate JSONL or run directory
    --baseline-label <str>     Optional label for baseline
    --candidate-label <str>    Optional label for candidate
    --out-json <path>          Output comparison.json path
    --out-md <path>            Output comparison.md path
    --out-dir <dir>            Output directory (writes comparison.json + comparison.md)

  reproduce-baseline    One-command baseline reproduction + frozen baseline comparison
    --arm <id>                 Baseline arm (default: cloving-search-replace)
    --split <dev|holdout>      Split to reproduce (default: holdout)
    --tasks <id1,id2,...>      Optional subset of task IDs
    --concurrency <int>        Concurrency (default: 2)
    --seed <int>               Sampling seed (default: 42)
    --temperature <float>      Sampling temperature (default: 0)
    --out-dir <dir>            Output directory (default: results/repro-<arm>-<split>)

  score                 Deterministically score a candidate workspace directory
    --task <id>                Task ID
    --candidate-dir <dir>      Candidate workspace directory

  list-arms             List all built-in benchmark strategy arms
`);
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  if (!command || command === "--help" || command === "-h" || command === "help") {
    printUsage();
    return;
  }

  const { flags } = parseFlags(rest);
  const corpusManifest = await loadCorpusManifest();

  if (command === "list-arms") {
    const builtins = getBuiltinStrategies(corpusManifest);
    for (const arm of Object.values(builtins)) {
      console.log(
        `${arm.id.padEnd(26)} adapter=${arm.adapterId.padEnd(24)} provider=${arm.provider.padEnd(20)} model=${arm.defaultModelId}`,
      );
    }
    return;
  }

  if (command === "score") {
    const taskId = flags.task;
    const candidateDir = flags["candidate-dir"];
    if (!taskId || !candidateDir) {
      console.error("score requires --task <id> and --candidate-dir <dir>");
      process.exit(1);
    }
    const entry = corpusManifest.tasks.find((t) => t.id === taskId);
    if (!entry) {
      console.error(`Unknown task: ${taskId}`);
      process.exit(1);
    }
    const taskDir = join(BENCH_ROOT, entry.corpusDir);
    const task = JSON.parse(await readFile(join(taskDir, "task.json"), "utf8"));
    const evalRes = await evaluateWorkspace({
      task,
      baseDir: join(taskDir, "workspace"),
      candidateDir: resolve(candidateDir),
    });
    console.log(canonicalJson({ scoreSha256: evalRes.scoreSha256, ...evalRes.deterministicScore }, 2));
    process.exit(evalRes.verifiedPass ? 0 : 1);
  }

  if (command === "compare") {
    if (!flags.baseline || !flags.candidate) {
      console.error("compare requires --baseline <path|dir> and --candidate <path|dir>");
      process.exit(1);
    }
    const baseArt = await loadRunArtifact(resolve(flags.baseline));
    const candArt = await loadRunArtifact(resolve(flags.candidate));
    const comparison = compareRuns({
      baselineRecords: baseArt.records,
      candidateRecords: candArt.records,
      baselineLabel: flags["baseline-label"] ?? null,
      candidateLabel: flags["candidate-label"] ?? null,
      baselineManifest: baseArt.runManifest,
      candidateManifest: candArt.runManifest,
    });
    const compJson = canonicalJson(comparison, 2) + "\n";
    const compMd = renderComparisonMarkdown(comparison);

    const outDir = flags["out-dir"] ? resolve(flags["out-dir"]) : null;
    if (outDir) await mkdir(outDir, { recursive: true });
    const outJsonPath = flags["out-json"]
      ? resolve(flags["out-json"])
      : outDir
        ? join(outDir, "comparison.json")
        : null;
    const outMdPath = flags["out-md"]
      ? resolve(flags["out-md"])
      : outDir
        ? join(outDir, "comparison.md")
        : null;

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
    } else {
      console.log(
        `[compare] matched=${comparison.pairing.matchedTasks} baseline=${comparison.baseline.verifiedPass}/${comparison.baseline.taskCount} candidate=${comparison.candidate.verifiedPass}/${comparison.candidate.taskCount} mcnemar_p=${comparison.pairedPassComparison.exactPValue} -> ${outJsonPath}`,
      );
    }
    return;
  }

  if (command === "run" || command === "reproduce-baseline") {
    const isRepro = command === "reproduce-baseline";
    const armId = flags.arm ?? "cloving-search-replace";
    const split = flags.split ?? (isRepro ? "holdout" : "dev");
    const taskIds = flags.task
      ? [flags.task]
      : flags.tasks
        ? String(flags.tasks)
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
        : null;

    const defaultOutDir = isRepro
      ? join(BENCH_ROOT, "results", `repro-${armId}-${split}`)
      : join(BENCH_ROOT, "results", `run-${armId}-${split}-${Date.now()}`);
    const outDir = flags["out-dir"] ? resolve(flags["out-dir"]) : defaultOutDir;

    const frozenBaselinePath = isRepro
      ? join(BENCH_ROOT, "results", `baseline-${armId}-${split}.jsonl`)
      : null;

    const runRes = await executeBenchmarkRun({
      armId,
      strategyModulePath: flags["strategy-module"] ?? null,
      split,
      taskIds,
      modelId: flags.model ?? null,
      endpoint: flags.endpoint ?? null,
      seed: flags.seed !== undefined ? Number(flags.seed) : 42,
      temperature: flags.temperature !== undefined ? Number(flags.temperature) : 0,
      concurrency: flags.concurrency !== undefined ? Math.max(1, Number(flags.concurrency)) : 2,
      maxAttempts: flags["max-attempts"] !== undefined ? Number(flags["max-attempts"]) : 1,
      maxTurns: flags["max-turns"] !== undefined ? Number(flags["max-turns"]) : null,
      maxTotalTokens:
        flags["max-total-tokens"] !== undefined ? Number(flags["max-total-tokens"]) : 200_000,
      wallTimeoutMs:
        flags["wall-timeout-ms"] !== undefined ? Number(flags["wall-timeout-ms"]) : null,
      outDir,
      resume: Boolean(flags.resume),
      baselineRef: frozenBaselinePath ? `results/baseline-${armId}-${split}.jsonl` : null,
    });

    const w = runRes.summary.verifiedPassWilson95;
    console.log(
      `[harness] COMPLETE: ${w.k}/${w.n} verified pass (${(w.rate * 100).toFixed(1)}%, 95% CI [${(w.low * 100).toFixed(1)}%, ${(w.high * 100).toFixed(1)}%]) -> ${outDir}`,
    );

    if (isRepro && frozenBaselinePath) {
      const baseArt = await loadRunArtifact(frozenBaselinePath);
      const comparison = compareRuns({
        baselineRecords: baseArt.records,
        candidateRecords: runRes.records,
        baselineLabel: `frozen-z32.1:${armId}:${split}`,
        candidateLabel: `repro-harness:${armId}:${split}`,
        baselineManifest: baseArt.runManifest,
        candidateManifest: runRes.runManifest,
      });
      const compJsonPath = join(outDir, "comparison.json");
      const compMdPath = join(outDir, "comparison.md");
      await writeFile(compJsonPath, canonicalJson(comparison, 2) + "\n", "utf8");
      await writeFile(compMdPath, renderComparisonMarkdown(comparison), "utf8");
      console.log(
        `[reproduce-baseline] comparison written: ${compJsonPath} (matched=${comparison.pairing.matchedTasks}, deltaPass=${comparison.deltas.verifiedPassCount.delta}, mcnemar_p=${comparison.pairedPassComparison.exactPValue}, regressions=${comparison.regressions.length}, improvements=${comparison.improvements.length})`,
      );
    }
    return;
  }

  console.error(`Unknown command: ${command}`);
  printUsage();
  process.exit(1);
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  await main();
}
