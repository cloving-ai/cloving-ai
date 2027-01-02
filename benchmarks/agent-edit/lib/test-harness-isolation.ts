import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  compareRuns,
  pairedMcNemar,
  renderComparisonMarkdown,
  wilsonInterval,
} from "./compare.ts";
import { canonicalJson } from "./evaluator.ts";
import { executeBenchmarkRun } from "./harness-runner.ts";
import { isRecord, parseJsonText } from "./json-decode.ts";
import { assertNoSecretLeak, BENCH_ROOT } from "./manifest.ts";
import { renderTaskPrompt } from "./strategies.ts";
import {
  expectEqual,
  expectMatch,
  expectOk,
  expectRejects,
  expectThrows,
} from "./test-harness-assert.ts";
import { getTaskEntry, loadTaskAndSolution } from "./test-harness-core.ts";
import type { CorpusManifest, RunRecord } from "./types.ts";
import { resolveWorkspacePath } from "./worker-edit.ts";
import { createTaskWorktree, verifyHoldoutIsolation } from "./worktree.ts";

async function checkSymlinkEscape(
  manifest: CorpusManifest,
  holdoutSolutionsDir: string,
): Promise<void> {
  const sample = getTaskEntry(manifest, "holdout-te-01-ts-ring-buffer");
  const { task } = await loadTaskAndSolution(sample);
  const wt = await createTaskWorktree({
    workspaceFiles: task.workspaceFiles,
    taskId: sample.id,
    armId: "symlink-iso",
  });
  try {
    await symlink(
      join(holdoutSolutionsDir, `${sample.id}.json`),
      join(wt.workDir, "escape-link.json"),
    );
    await expectRejects(
      () => resolveWorkspacePath(wt.workDir, "escape-link.json"),
      /worker-edit-alias/,
    );
  } finally {
    await wt.cleanup();
  }
}

export async function testHoldoutIsolation(
  manifest: CorpusManifest,
): Promise<void> {
  const holdoutEntries = manifest.tasks.filter(
    (task) => task.split === "holdout",
  );
  expectOk(holdoutEntries.length >= 12, `Expected >= 12 holdout tasks`);
  const holdoutSolutionsDir = join(BENCH_ROOT, "holdout-solutions");
  for (const entry of holdoutEntries) {
    const { task } = await loadTaskAndSolution(entry);
    const wt = await createTaskWorktree({
      workspaceFiles: task.workspaceFiles,
      taskId: entry.id,
      armId: "holdout-iso",
    });
    try {
      const check = await verifyHoldoutIsolation({
        workDir: wt.workDir,
        holdoutSolutionsDir,
        taskId: entry.id,
      });
      expectEqual(check.ok, true);
      expectOk(
        (check.solutionFilesChecked ?? 0) > 0,
        `Expected solution files for ${entry.id}`,
      );
      const prompt = renderTaskPrompt(task, manifest.promptTemplates);
      expectEqual(prompt.includes("holdout-solutions"), false);
      await expectRejects(
        () =>
          resolveWorkspacePath(
            wt.workDir,
            `../../holdout-solutions/${entry.id}.json`,
          ),
        /outside-worker-edit-scope/,
      );
    } finally {
      await wt.cleanup();
    }
  }
  await checkSymlinkEscape(manifest, holdoutSolutionsDir);
}

const PLUGIN_STUB_SOURCE = `export function createStrategy() {
  return {
    id: "custom-plugin-demo",
    adapterId: "custom-plugin-v1",
    description: "Pluggable custom strategy test stub",
    provider: "custom-local",
    defaultModelId: "stub-model-v1",
    toolNames: ["read_file", "simref_edit"],
    async runTask() {
      return {
        modelId: "stub-model-v1",
        apiCostUsd: 0,
        stats: {
          attempts: 1,
          turns: 2,
          apiRetries: 0,
          editAttempts: 1,
          editSuccesses: 1,
          editFailures: 0,
          invalidEdits: 0,
          ambiguousEditErrors: 0,
          testRuns: 1,
          inputTokens: 120,
          cachedInputTokens: 80,
          cacheCreationTokens: 0,
          outputTokens: 45,
          reasoningTokens: 0,
          budgetExceeded: null,
          error: null,
        },
      };
    },
  };
}
`;

function verifyManifestFields(manifestPathText: string): void {
  const parsed = parseJsonText(manifestPathText);
  expectOk(isRecord(parsed), "manifest must be object");
  if (!isRecord(parsed)) return;
  const repo = isRecord(parsed["repo"]) ? parsed["repo"] : {};
  const harness = isRecord(parsed["harness"]) ? parsed["harness"] : {};
  const corpus = isRecord(parsed["corpus"]) ? parsed["corpus"] : {};
  const strategy = isRecord(parsed["strategy"]) ? parsed["strategy"] : {};
  const sampling = isRecord(parsed["sampling"]) ? parsed["sampling"] : {};
  const budgets = isRecord(parsed["budgets"]) ? parsed["budgets"] : {};
  const isolation = isRecord(parsed["isolation"]) ? parsed["isolation"] : {};
  expectMatch(String(repo["repoSha"]), /^[0-9a-f]{40}$/);
  expectMatch(String(harness["harnessSha256"]), /^[0-9a-f]{64}$/);
  expectMatch(String(harness["scoringSha256"]), /^[0-9a-f]{64}$/);
  expectMatch(String(corpus["corpusManifestSha256"]), /^[0-9a-f]{64}$/);
  expectEqual(strategy["armId"], "custom-plugin-demo");
  expectEqual(strategy["adapterId"], "custom-plugin-v1");
  expectEqual(sampling["seed"], 42);
  expectEqual(sampling["temperature"], 0);
  expectEqual(budgets["maxTurns"], 8);
  expectEqual(budgets["maxTotalTokens"], 50_000);
  expectEqual(isolation["worktreeMode"], "ephemeral-git-repo");
  expectEqual(isolation["envSanitized"], true);
  expectEqual(isolation["credentialStripping"], true);
  expectEqual(isolation["holdoutSolutionsAccessible"], true);
  expectEqual(corpus["holdoutSolutionsIsolated"], false);
  const netSandbox = isRecord(isolation["networkSandbox"])
    ? isolation["networkSandbox"]
    : {};
  expectEqual(netSandbox["mode"], "none-external-plugin");
  expectEqual(netSandbox["enforced"], false);
  expectMatch(String(strategy["moduleSha256"]), /^[0-9a-f]{64}$/);
  expectEqual(strategy["modulePath"], "external:custom-simref-stub.mjs");
}

function makeSampleBaseRecord(): RunRecord {
  return {
    taskId: "t1",
    category: "targeted-edit",
    language: "typescript",
    arm: "base",
    modelId: "m",
    split: "dev",
    verifiedPass: true,
    testsOk: true,
    scopeOk: true,
    testIntegrityOk: true,
    structuralOk: true,
    syntaxOk: true,
    failures: [],
    turns: 4,
    retries: 1,
    editAttempts: 2,
    editSuccesses: 1,
    editFailures: 1,
    invalidEdits: 0,
    ambiguousEditErrors: 1,
    totalTokens: 1000,
    outputTokens: 200,
    wallTimeMs: 5000,
    apiCostUsd: 0.01,
    amortizedComputeUsd: 0.01,
  };
}

function makeMockPair(): {
  readonly baseMock: readonly RunRecord[];
  readonly candMock: readonly RunRecord[];
} {
  const baseFirst = makeSampleBaseRecord();
  const baseSecond: RunRecord = {
    ...baseFirst,
    taskId: "t2",
    category: "failing-tests",
    language: "ruby",
    verifiedPass: false,
    testsOk: false,
    failures: ["tests:exit-1"],
    turns: 12,
    retries: 2,
    editAttempts: 3,
    editFailures: 2,
    invalidEdits: 1,
    totalTokens: 3000,
    outputTokens: 600,
    wallTimeMs: 12000,
    apiCostUsd: 0.03,
    amortizedComputeUsd: 0.03,
  };
  const candFirst: RunRecord = {
    ...baseFirst,
    arm: "cand",
    totalTokens: 800,
    wallTimeMs: 4000,
    retries: 0,
    editFailures: 0,
    ambiguousEditErrors: 0,
  };
  const candSecond: RunRecord = {
    ...baseSecond,
    arm: "cand",
    verifiedPass: true,
    testsOk: true,
    failures: [],
    turns: 5,
    retries: 0,
    editFailures: 0,
    invalidEdits: 0,
    ambiguousEditErrors: 0,
    totalTokens: 1500,
    wallTimeMs: 6000,
  };
  return {
    baseMock: [baseFirst, baseSecond],
    candMock: [candFirst, candSecond],
  };
}

function verifyCompareMath(): void {
  expectThrows(() => {
    assertNoSecretLeak('{"token":"super-secret-key-999"}', [
      "super-secret-key-999",
    ]);
  }, /secret-leak-detected/);
  const w = wilsonInterval({ successes: 12, total: 12 });
  expectEqual(w.rate, 1);
  expectOk(
    w.low > 0.75 && w.low < 0.76,
    `Unexpected Wilson lower bound: ${String(w.low)}`,
  );
  expectEqual(w.high, 1);
  const mc = pairedMcNemar({
    bothPass: 10,
    baselineOnlyPass: 0,
    candidateOnlyPass: 6,
    bothFail: 0,
  });
  expectEqual(mc.exactPValue, 0.03125);
  expectEqual(mc.statisticallySignificantAt05, true);
  const { baseMock, candMock } = makeMockPair();
  const cmp1 = compareRuns({
    baselineRecords: baseMock,
    candidateRecords: candMock,
  });
  const cmp2 = compareRuns({
    baselineRecords: baseMock,
    candidateRecords: candMock,
  });
  expectEqual(canonicalJson(cmp1), canonicalJson(cmp2));
  expectEqual(cmp1.improvements.length, 1);
  expectEqual(cmp1.regressions.length, 0);
  const md = renderComparisonMarkdown(cmp1);
  expectOk(
    md.includes("Paired McNemar Test"),
    "expected McNemar section in markdown",
  );
}

export async function testPluginProvenanceAndCompare(): Promise<void> {
  const tmpDir = await mkdtemp(join(tmpdir(), "cloving-plugin-test-"));
  const pluginPath = join(tmpDir, "custom-simref-stub.mjs");
  const outDir = join(tmpDir, "run-out");
  try {
    await writeFile(pluginPath, PLUGIN_STUB_SOURCE, "utf8");
    const runRes = await executeBenchmarkRun({
      armId: "custom-plugin-demo",
      strategyModulePath: pluginPath,
      split: "dev",
      taskIds: ["dev-te-01-ts-lru-ttl", "dev-te-02-ts-semver-range"],
      seed: 42,
      temperature: 0,
      concurrency: 2,
      maxAttempts: 1,
      maxTurns: 8,
      maxTotalTokens: 50_000,
      wallTimeoutMs: 30_000,
      outDir,
      quiet: true,
    });
    verifyManifestFields(await readFile(runRes.paths.manifestPath, "utf8"));
    verifyCompareMath();
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
}
