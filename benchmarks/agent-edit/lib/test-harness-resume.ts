import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { canonicalJson } from "./evaluator.ts";
import { parseRunNumericFlags } from "./harness-cli.ts";
import { executeBenchmarkRun, executeTaskRun } from "./harness-runner.ts";
import { decodeRunRecord } from "./json-decode-records.ts";
import { isRecord, parseJsonText } from "./json-decode.ts";
import { BENCH_ROOT, computeHarnessProvenance } from "./manifest.ts";
import { createEmptyStats } from "./strategies.ts";
import { extractClaudeErrorOutcome } from "./strategy-claude.ts";
import {
  expectEqual,
  expectOk,
  expectRejects,
  expectThrows,
} from "./test-harness-assert.ts";
import { getTaskEntry } from "./test-harness-core.ts";
import type { CorpusManifest } from "./types.ts";
import { loadTaskDefinition } from "./workspace-bundle.ts";

function makePluginSource(tag: string): string {
  return `export function createStrategy(){return{id:"p",adapterId:"p-v1",description:"${tag}",provider:"custom",defaultModelId:"m",toolNames:[],async runTask(){return{modelId:"m",apiCostUsd:0,stats:{attempts:1,turns:1,apiRetries:0,editAttempts:0,editSuccesses:0,editFailures:0,invalidEdits:0,ambiguousEditErrors:0,testRuns:0,inputTokens:0,cachedInputTokens:0,cacheCreationTokens:0,outputTokens:0,reasoningTokens:0,budgetExceeded:null,error:null}}}}}`;
}

async function testRunRecordRoundTripAndResumeSubsets(): Promise<void> {
  const tmpOut = await mkdtemp(join(tmpdir(), "cloving-resume-hard-"));
  const twoTasks = ["dev-te-01-ts-lru-ttl", "dev-te-02-ts-semver-range"];
  const common = {
    armId: "noop",
    split: "dev",
    seed: 42,
    temperature: 0,
    concurrency: 2,
    outDir: tmpOut,
    quiet: true,
  };
  try {
    const initial = await executeBenchmarkRun({ ...common, taskIds: twoTasks });
    const first = initial.records[0];
    expectOk(first, "expected initial record");
    if (!first) return;
    const decoded = decodeRunRecord(parseJsonText(JSON.stringify(first)));
    expectEqual(canonicalJson(decoded), canonicalJson(first));
    expectOk(typeof decoded.scoreSha256 === "string", "scoreSha256 preserved");
    expectOk(
      typeof decoded.baseCommitSha === "string",
      "baseCommitSha preserved",
    );
    expectOk(decoded.deterministicScore !== undefined, "score preserved");
    const resumed = await executeBenchmarkRun({
      ...common,
      taskIds: twoTasks,
      resume: true,
    });
    expectEqual(canonicalJson(resumed.records[0]), canonicalJson(first));
    await expectRejects(
      () =>
        executeBenchmarkRun({
          ...common,
          taskIds: ["dev-te-01-ts-lru-ttl"],
          resume: true,
        }),
      /resume-manifest-mismatch:.*corpus\.taskIds/,
    );
    const onDisk = parseJsonText(
      await readFile(initial.paths.resultsPath, "utf8"),
    );
    expectOk(
      Array.isArray(onDisk) && onDisk.length === 2,
      "subset resume refusal must preserve existing records",
    );
  } finally {
    await rm(tmpOut, { recursive: true, force: true });
  }
}

async function verifyTamperedHarnessAndCorruptResume(
  pluginPath: string,
  paths: {
    readonly outDir: string;
    readonly manifestPath: string;
    readonly resultsPath: string;
  },
): Promise<void> {
  const resumeOpts = {
    armId: "p",
    strategyModulePath: pluginPath,
    split: "dev",
    taskIds: ["dev-te-01-ts-lru-ttl"],
    seed: 42,
    temperature: 0,
    concurrency: 1,
    outDir: paths.outDir,
    resume: true,
    quiet: true,
  };
  await writeFile(pluginPath, makePluginSource("v1"), "utf8");
  const rawManifest = parseJsonText(await readFile(paths.manifestPath, "utf8"));
  if (isRecord(rawManifest) && isRecord(rawManifest["harness"])) {
    rawManifest["harness"]["harnessSha256"] = "0".repeat(64);
    await writeFile(
      paths.manifestPath,
      JSON.stringify(rawManifest, null, 2),
      "utf8",
    );
  }
  await expectRejects(
    () => executeBenchmarkRun(resumeOpts),
    /resume-manifest-mismatch:.*harness\.harnessSha256/,
  );
  await writeFile(paths.resultsPath, '[{"taskId":', "utf8");
  await expectRejects(
    () => executeBenchmarkRun(resumeOpts),
    /resume-results-corrupt:/,
  );
}

async function testResumeManifestCodeAndSandboxChecks(): Promise<void> {
  const tmpDir = await mkdtemp(join(tmpdir(), "cloving-resume-code-"));
  const outDir = join(tmpDir, "out");
  const pluginPath = join(tmpDir, "plug.mjs");
  const baseOpts = {
    armId: "p",
    strategyModulePath: pluginPath,
    split: "dev",
    taskIds: ["dev-te-01-ts-lru-ttl"],
    seed: 42,
    temperature: 0,
    concurrency: 1,
    outDir,
    quiet: true,
  };
  try {
    await writeFile(pluginPath, makePluginSource("v1"), "utf8");
    const runRes = await executeBenchmarkRun(baseOpts);
    await writeFile(pluginPath, makePluginSource("v2"), "utf8");
    await expectRejects(
      () => executeBenchmarkRun({ ...baseOpts, resume: true }),
      /resume-manifest-mismatch:.*strategy\.moduleSha256/,
    );
    await verifyTamperedHarnessAndCorruptResume(pluginPath, {
      outDir,
      manifestPath: runRes.paths.manifestPath,
      resultsPath: runRes.paths.resultsPath,
    });
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
}

async function testTamperedTaskJsonRejected(
  manifest: CorpusManifest,
): Promise<void> {
  const entry = getTaskEntry(manifest, "dev-te-01-ts-lru-ttl");
  const fakeBench = await mkdtemp(join(tmpdir(), "cloving-tamper-task-"));
  try {
    const srcTaskPath = join(BENCH_ROOT, entry.corpusDir, "task.json");
    const destTaskPath = join(fakeBench, entry.corpusDir, "task.json");
    await mkdir(dirname(destTaskPath), { recursive: true });
    const raw = await readFile(srcTaskPath, "utf8");
    await writeFile(destTaskPath, raw + " ", "utf8");
    await expectRejects(
      () => loadTaskDefinition(fakeBench, entry),
      /task-json-sha256-mismatch/,
    );
    await expectRejects(
      () =>
        executeTaskRun({
          entry,
          strategy: {
            id: "noop",
            adapterId: "noop",
            description: "noop",
            provider: "deterministic",
            defaultModelId: "noop",
            defaultEndpoint: null,
            toolNames: [],
            runTask: () =>
              Promise.resolve({
                modelId: "noop",
                stats: createEmptyStats(),
                apiCostUsd: 0,
              }),
          },
          corpusManifest: manifest,
          budgets: {
            maxAttempts: 1,
            maxTurns: 1,
            maxTotalTokens: 1000,
            maxTokensPerTurn: 500,
            wallTimeoutMs: 5000,
            testTimeoutMs: 5000,
            maxBudgetUsd: 0.5,
          },
          sampling: { seed: 42, temperature: 0, topP: 1 },
          benchRoot: fakeBench,
        }),
      /task-json-sha256-mismatch/,
    );
  } finally {
    await rm(fakeBench, { recursive: true, force: true });
  }
}

async function testScoringIncludesWorkspaceBundleAndFlags(): Promise<void> {
  const prov = await computeHarnessProvenance(BENCH_ROOT);
  expectOk(
    typeof prov.harnessFileSha256["lib/workspace-bundle.ts"] === "string",
    "workspace-bundle.ts must be hashed",
  );
  const valid = parseRunNumericFlags({
    seed: "0",
    temperature: "0.25",
    "top-p": "0.9",
    concurrency: "2",
    "max-attempts": "2",
    "max-turns": "5",
    "max-total-tokens": "50000",
    "wall-timeout-ms": "10000",
  });
  expectEqual(valid.seed, 0);
  expectEqual(valid.temperature, 0.25);
  expectEqual(valid.topP, 0.9);
  expectEqual(valid.maxTurns, 5);
  const invalidCases: readonly (readonly [
    Record<string, string | boolean>,
    RegExp,
  ])[] = [
    [{ seed: "abc" }, /Invalid --seed/],
    [{ seed: "1.5" }, /Invalid --seed/],
    [{ seed: true }, /Invalid --seed/],
    [{ temperature: "hot" }, /Invalid --temperature/],
    [{ temperature: "-0.1" }, /Invalid --temperature/],
    [{ temperature: "2.5" }, /Invalid --temperature/],
    [{ "top-p": "0" }, /Invalid --top-p/],
    [{ "top-p": "1.5" }, /Invalid --top-p/],
    [{ "max-turns": "0" }, /Invalid --max-turns/],
    [{ "max-attempts": "0" }, /Invalid --max-attempts/],
    [{ "max-total-tokens": "50k" }, /Invalid --max-total-tokens/],
    [{ "wall-timeout-ms": "0" }, /Invalid --wall-timeout-ms/],
  ];
  for (const [flags, pattern] of invalidCases) {
    expectThrows(() => parseRunNumericFlags(flags), pattern);
  }
}

function testClaudeFailedRunPreservesUsageAndCost(): void {
  const resultEvent = JSON.stringify({
    type: "result",
    is_error: true,
    result: "max-budget-reached",
    num_turns: 4,
    total_cost_usd: 0.0425,
    usage: {
      input_tokens: 1200,
      cache_read_input_tokens: 300,
      cache_creation_input_tokens: 100,
      output_tokens: 450,
      output_tokens_details: { thinking_tokens: 50 },
    },
    modelUsage: {
      "claude-sonnet-4-6": { canonicalModel: "claude-sonnet-4-6" },
    },
  });
  const stats = createEmptyStats();
  const outcome = extractClaudeErrorOutcome(
    { code: 1, stdout: `${resultEvent}\n`, stderr: "exited 1" },
    { stats, resolvedModel: "claude-sonnet-4-6" },
  );
  expectEqual(outcome.apiCostUsd, 0.0425);
  expectEqual(outcome.stats.turns, 4);
  expectEqual(outcome.stats.inputTokens, 1200);
  expectEqual(outcome.stats.cachedInputTokens, 300);
  expectEqual(outcome.stats.cacheCreationTokens, 100);
  expectEqual(outcome.stats.outputTokens, 450);
  expectEqual(outcome.stats.reasoningTokens, 50);
  expectEqual(outcome.stats.error, "max-budget-reached");
}

export async function testResumeAndCliHardening(
  manifest: CorpusManifest,
): Promise<void> {
  await testRunRecordRoundTripAndResumeSubsets();
  await testResumeManifestCodeAndSandboxChecks();
  await testTamperedTaskJsonRejected(manifest);
  await testScoringIncludesWorkspaceBundleAndFlags();
  testClaudeFailedRunPreservesUsageAndCost();
}
