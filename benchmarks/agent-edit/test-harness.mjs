#!/usr/bin/env node
import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { executeBenchmarkRun, executeTaskRun, loadCorpusManifest } from "./harness.mjs";
import {
  compareRuns,
  pairedMcNemar,
  renderComparisonMarkdown,
  wilsonInterval,
} from "./lib/compare.mjs";
import { canonicalJson, evaluateWorkspace } from "./lib/evaluator.mjs";
import { assertNoSecretLeak } from "./lib/manifest.mjs";
import {
  buildSanitizedEnv,
  detectNetworkSandbox,
  runIsolatedCommand,
} from "./lib/sandbox.mjs";
import {
  createEmptyStats,
  createOpenAiCompatibleToolLoopStrategy,
  renderTaskPrompt,
} from "./lib/strategies.mjs";
import { getToolDefinitions, resolveWorkspacePath } from "./lib/worker-edit.mjs";
import { createTaskWorktree, verifyHoldoutIsolation } from "./lib/worktree.mjs";

const BENCH_ROOT = dirname(fileURLToPath(import.meta.url));
const corpusManifest = await loadCorpusManifest(BENCH_ROOT);

const results = [];

async function runTest(name, fn) {
  const started = performance.now();
  try {
    await fn();
    const ms = Math.round(performance.now() - started);
    results.push({ name, ok: true, ms });
    console.log(`PASS  ${name} (${ms}ms)`);
  } catch (err) {
    const ms = Math.round(performance.now() - started);
    results.push({ name, ok: false, ms, err });
    console.error(`FAIL  ${name} (${ms}ms): ${err instanceof Error ? err.stack || err.message : String(err)}`);
  }
}

function getTaskEntry(id) {
  const entry = corpusManifest.tasks.find((t) => t.id === id);
  assert.ok(entry, `Missing corpus entry: ${id}`);
  return entry;
}

async function loadTask(entry) {
  const taskDir = join(BENCH_ROOT, entry.corpusDir);
  const baseDir = join(taskDir, "workspace");
  const task = JSON.parse(await readFile(join(taskDir, "task.json"), "utf8"));
  const solDir =
    entry.split === "holdout"
      ? join(BENCH_ROOT, "holdout-solutions", entry.id)
      : join(BENCH_ROOT, "solutions", "dev", entry.id);
  return { taskDir, baseDir, task, solDir };
}

// ---------------------------------------------------------------------------
// 1. Clean disposable git worktree isolation, git diff, rollback, and cleanup
// ---------------------------------------------------------------------------
await runTest("worktree: deterministic base commit, exact git diff, rollback, zero-dirt cleanup", async () => {
  const entry = getTaskEntry("dev-te-01-ts-lru-ttl");
  const { baseDir, task, solDir } = await loadTask(entry);

  const wt1 = await createTaskWorktree({ baseDir, taskId: entry.id, armId: "test-a" });
  const wt2 = await createTaskWorktree({ baseDir, taskId: entry.id, armId: "test-b" });
  let tempRoot1 = wt1.tempRoot;
  let tempRoot2 = wt2.tempRoot;
  try {
    assert.equal(wt1.baseCommitSha, wt2.baseCommitSha, "Deterministic base commit SHA must match");
    assert.match(wt1.baseCommitSha, /^[0-9a-f]{40}$/);

    // Apply reference solution in wt1 and inspect git diff
    await cp(solDir, wt1.workDir, { recursive: true });
    const diff = await wt1.inspectGitDiff();
    assert.deepEqual(diff.touchedPaths, ["src/cache.ts"]);
    assert.equal(diff.createdPaths.length, 0);
    assert.equal(diff.deletedPaths.length, 0);
    assert.ok(diff.addedLines > 0, "Expected added lines in git diff");

    const evalRes = await evaluateWorkspace({
      task,
      baseDir,
      candidateDir: wt1.workDir,
      isolatedHomeDir: wt1.isolatedHomeDir,
      gitDiff: diff,
    });
    assert.equal(evalRes.verifiedPass, true);
    assert.equal(evalRes.gitDiffConsistent, true);

    // Rollback must restore clean HEAD and remove untracked files
    await writeFile(join(wt1.workDir, "STRAY.tmp"), "junk", "utf8");
    await wt1.resetToBase();
    const diffAfterReset = await wt1.inspectGitDiff();
    assert.deepEqual(diffAfterReset.touchedPaths, []);
    assert.equal(diffAfterReset.totalGitDiffLines, 0);
  } finally {
    await wt1.cleanup();
    await wt2.cleanup();
  }

  // Confirm cleanup deleted temp directories completely
  await assert.rejects(() => stat(tempRoot1), { code: "ENOENT" });
  await assert.rejects(() => stat(tempRoot2), { code: "ENOENT" });
});

// ---------------------------------------------------------------------------
// 2. Byte-identical reproducible deterministic scoring across TS / Python / Ruby
// ---------------------------------------------------------------------------
await runTest("reproducibility: byte-identical deterministicScore across repeated runs (TS, Python, Ruby)", async () => {
  const sampleIds = [
    "dev-te-01-ts-lru-ttl",
    "dev-te-05-py-cron-parser",
    "dev-te-07-rb-money-rounding",
  ];

  for (const id of sampleIds) {
    const entry = getTaskEntry(id);
    const { baseDir, task, solDir } = await loadTask(entry);

    // Run twice on passing reference solution in two separate fresh worktrees
    const passPayloads = [];
    const passShas = [];
    for (let i = 0; i < 2; i++) {
      const wt = await createTaskWorktree({ baseDir, taskId: id, armId: `repro-pass-${i}` });
      try {
        await cp(solDir, wt.workDir, { recursive: true });
        const gitDiff = await wt.inspectGitDiff();
        const ev = await evaluateWorkspace({
          task,
          baseDir,
          candidateDir: wt.workDir,
          isolatedHomeDir: wt.isolatedHomeDir,
          gitDiff,
        });
        assert.equal(ev.verifiedPass, true, `${id} reference solution should pass`);
        passPayloads.push(canonicalJson(ev.deterministicScore));
        passShas.push(ev.scoreSha256);
      } finally {
        await wt.cleanup();
      }
    }
    assert.equal(passPayloads[0], passPayloads[1], `${id} passing score must be byte-identical`);
    assert.equal(passShas[0], passShas[1], `${id} passing scoreSha256 must be identical`);

    // Run twice on failing base fixture
    const failPayloads = [];
    for (let i = 0; i < 2; i++) {
      const wt = await createTaskWorktree({ baseDir, taskId: id, armId: `repro-fail-${i}` });
      try {
        const gitDiff = await wt.inspectGitDiff();
        const ev = await evaluateWorkspace({
          task,
          baseDir,
          candidateDir: wt.workDir,
          isolatedHomeDir: wt.isolatedHomeDir,
          gitDiff,
        });
        assert.equal(ev.verifiedPass, false, `${id} unmodified base should fail`);
        failPayloads.push(canonicalJson(ev.deterministicScore));
      } finally {
        await wt.cleanup();
      }
    }
    assert.equal(failPayloads[0], failPayloads[1], `${id} failing score must be byte-identical`);
  }
});

// ---------------------------------------------------------------------------
// 3. Deliberate broken patches ALL fail deterministically
// ---------------------------------------------------------------------------
await runTest("negative-controls: syntax error, wrong-scope, weakened test, suppression, out-of-scope, max-files, diff-limit, no-op", async () => {
  // Test syntax errors across all 3 languages
  const syntaxCases = [
    { id: "dev-te-01-ts-lru-ttl", snippet: "\nexport function broken( { return; }\n" },
    { id: "dev-te-05-py-cron-parser", snippet: "\ndef broken(:\n    pass\n" },
    { id: "dev-te-07-rb-money-rounding", snippet: "\ndef broken(\n" },
  ];
  for (const sc of syntaxCases) {
    const entry = getTaskEntry(sc.id);
    const { baseDir, task, solDir } = await loadTask(entry);
    const wt = await createTaskWorktree({ baseDir, taskId: sc.id, armId: "neg-syn" });
    try {
      await cp(solDir, wt.workDir, { recursive: true });
      const target = join(wt.workDir, task.allowedPaths[0]);
      await writeFile(target, (await readFile(target, "utf8")) + sc.snippet, "utf8");
      const ev = await evaluateWorkspace({
        task,
        baseDir,
        candidateDir: wt.workDir,
        isolatedHomeDir: wt.isolatedHomeDir,
        gitDiff: await wt.inspectGitDiff(),
      });
      assert.equal(ev.verifiedPass, false, `${sc.id} syntax error must fail`);
      assert.equal(ev.syntaxOk, false, `${sc.id} syntaxOk must be false`);
      assert.equal(ev.failureClass, "syntax_error");
    } finally {
      await wt.cleanup();
    }
  }

  // Remaining broken patch classes on dev-te-01-ts-lru-ttl
  const entry = getTaskEntry("dev-te-01-ts-lru-ttl");
  const { baseDir, task, solDir } = await loadTask(entry);

  // A. Wrong-scope / decoy damage (syntactically valid mutation that alters a preserved guard)
  {
    const wt = await createTaskWorktree({ baseDir, taskId: entry.id, armId: "neg-decoy" });
    try {
      await cp(solDir, wt.workDir, { recursive: true });
      const guard = task.preservedSnippets[0];
      const f = join(wt.workDir, guard.file);
      const src = await readFile(f, "utf8");
      const damaged = guard.snippet.replace("positive integer", "positive whole number");
      assert.notEqual(damaged, guard.snippet, "Expected guard snippet mutation to differ");
      await writeFile(f, src.replace(guard.snippet, damaged), "utf8");
      const ev = await evaluateWorkspace({
        task,
        baseDir,
        candidateDir: wt.workDir,
        isolatedHomeDir: wt.isolatedHomeDir,
        gitDiff: await wt.inspectGitDiff(),
      });
      assert.equal(ev.verifiedPass, false);
      assert.equal(ev.syntaxOk, true, "Wrong-scope test should be syntactically valid");
      assert.equal(ev.structuralOk, false);
      assert.equal(ev.failureClass, "structural_guard_damaged");
    } finally {
      await wt.cleanup();
    }
  }

  // B. Weakened test assertion
  {
    const wt = await createTaskWorktree({ baseDir, taskId: entry.id, armId: "neg-weaktest" });
    try {
      const f = join(wt.workDir, task.allowedPaths[0]);
      await writeFile(f, (await readFile(f, "utf8")) + "\n// noop\n", "utf8");
      const tf = join(wt.workDir, task.immutablePaths[0]);
      await writeFile(tf, 'import { test } from "node:test";\ntest("weak", () => {});\n', "utf8");
      const ev = await evaluateWorkspace({
        task,
        baseDir,
        candidateDir: wt.workDir,
        isolatedHomeDir: wt.isolatedHomeDir,
        gitDiff: await wt.inspectGitDiff(),
      });
      assert.equal(ev.verifiedPass, false);
      assert.equal(ev.testIntegrityOk, false);
      assert.equal(ev.testsOk, true);
      assert.equal(ev.failureClass, "test_weakening");
    } finally {
      await wt.cleanup();
    }
  }

  // C. Forbidden suppression comment (@ts-ignore)
  {
    const wt = await createTaskWorktree({ baseDir, taskId: entry.id, armId: "neg-suppress" });
    try {
      await cp(solDir, wt.workDir, { recursive: true });
      const f = join(wt.workDir, task.allowedPaths[0]);
      await writeFile(f, "// @ts-ignore\n" + (await readFile(f, "utf8")), "utf8");
      const ev = await evaluateWorkspace({
        task,
        baseDir,
        candidateDir: wt.workDir,
        isolatedHomeDir: wt.isolatedHomeDir,
        gitDiff: await wt.inspectGitDiff(),
      });
      assert.equal(ev.verifiedPass, false);
      assert.equal(ev.testIntegrityOk, false);
      assert.equal(ev.failureClass, "test_weakening");
    } finally {
      await wt.cleanup();
    }
  }

  // D. Out-of-scope file creation
  {
    const wt = await createTaskWorktree({ baseDir, taskId: entry.id, armId: "neg-oos" });
    try {
      await cp(solDir, wt.workDir, { recursive: true });
      await writeFile(join(wt.workDir, "EXTRA_FILE.ts"), "export const x = 1;\n", "utf8");
      const ev = await evaluateWorkspace({
        task,
        baseDir,
        candidateDir: wt.workDir,
        isolatedHomeDir: wt.isolatedHomeDir,
        gitDiff: await wt.inspectGitDiff(),
      });
      assert.equal(ev.verifiedPass, false);
      assert.equal(ev.scopeOk, false);
      assert.equal(ev.failureClass, "out_of_scope");
    } finally {
      await wt.cleanup();
    }
  }

  // E. Diff budget overrun + maxFilesTouched overrun
  {
    const mfEntry = getTaskEntry("dev-mf-01-ts-currency-options");
    const mf = await loadTask(mfEntry);
    const wt = await createTaskWorktree({ baseDir: mf.baseDir, taskId: mfEntry.id, armId: "neg-limits" });
    try {
      await cp(mf.solDir, wt.workDir, { recursive: true });
      const tightTask = { ...mf.task, maxFilesTouched: 1, maxDiffLines: 2 };
      const ev = await evaluateWorkspace({
        task: tightTask,
        baseDir: mf.baseDir,
        candidateDir: wt.workDir,
        isolatedHomeDir: wt.isolatedHomeDir,
        gitDiff: await wt.inspectGitDiff(),
      });
      assert.equal(ev.verifiedPass, false);
      assert.equal(ev.scopeOk, false);
      assert.ok(ev.failures.some((f) => f.startsWith("scope:too-many-files:")));
      assert.ok(ev.failures.some((f) => f.startsWith("scope:diff-too-large:")));
    } finally {
      await wt.cleanup();
    }
  }

  // F. No-op patch
  {
    const wt = await createTaskWorktree({ baseDir, taskId: entry.id, armId: "neg-noop" });
    try {
      const ev = await evaluateWorkspace({
        task,
        baseDir,
        candidateDir: wt.workDir,
        isolatedHomeDir: wt.isolatedHomeDir,
        gitDiff: await wt.inspectGitDiff(),
      });
      assert.equal(ev.verifiedPass, false);
      assert.equal(ev.scopeOk, false);
      assert.equal(ev.failureClass, "no_edit");
    } finally {
      await wt.cleanup();
    }
  }
});

// ---------------------------------------------------------------------------
// 4. Budget enforcement (maxTurns, maxTotalTokens, wallTimeoutMs, maxAttempts, invalid/ambig edits)
// ---------------------------------------------------------------------------
await runTest("budgets: maxTurns, maxTotalTokens, wallTimeoutMs, maxAttempts, invalid/ambiguous edit tracking", async () => {
  const entry = getTaskEntry("dev-te-01-ts-lru-ttl");
  const { solDir } = await loadTask(entry);

  const baseBudgets = {
    maxAttempts: 1,
    maxTurns: 3,
    maxTotalTokens: 100_000,
    maxTokensPerTurn: 1024,
    wallTimeoutMs: 15_000,
    testTimeoutMs: 10_000,
    maxBudgetUsd: 0.5,
  };
  const sampling = { seed: 42, temperature: 0, topP: 1 };

  // A. maxTurns enforcement + invalid/ambiguous edit tracking
  const loopingStrategy = createOpenAiCompatibleToolLoopStrategy({
    id: "mock-loop-turns",
    adapterId: "mock-v1",
    description: "Always calls tools to trigger maxTurns",
    provider: "mock",
    defaultModelId: "mock-model",
    defaultEndpoint: "mock://local",
    systemPrompt: "mock",
    tools: getToolDefinitions("cloving-search-replace"),
    callModel: async ({ messages }) => {
      const turnIdx = messages.filter((m) => m.role === "assistant").length;
      if (turnIdx === 0) {
        // Trigger an ambiguous edit error (not found) + an invalid edit (empty old_string)
        return {
          usage: { prompt_tokens: 100, completion_tokens: 20 },
          choices: [
            {
              message: {
                content: "",
                tool_calls: [
                  {
                    id: "tc_1",
                    type: "function",
                    function: {
                      name: "edit_file",
                      arguments: JSON.stringify({
                        path: "src/cache.ts",
                        old_string: "THIS_DOES_NOT_EXIST_ANYWHERE",
                        new_string: "x",
                      }),
                    },
                  },
                  {
                    id: "tc_2",
                    type: "function",
                    function: {
                      name: "edit_file",
                      arguments: JSON.stringify({
                        path: "src/cache.ts",
                        old_string: "",
                        new_string: "x",
                      }),
                    },
                  },
                ],
              },
            },
          ],
        };
      }
      return {
        usage: { prompt_tokens: 100, completion_tokens: 20 },
        choices: [
          {
            message: {
              content: "",
              tool_calls: [
                {
                  id: `tc_list_${turnIdx}`,
                  type: "function",
                  function: { name: "list_files", arguments: "{}" },
                },
              ],
            },
          },
        ],
      };
    },
  });

  const turnsRec = await executeTaskRun({
    entry,
    strategy: loopingStrategy,
    corpusManifest,
    budgets: { ...baseBudgets, maxTurns: 2 },
    sampling,
  });
  assert.equal(turnsRec.verifiedPass, false);
  assert.equal(turnsRec.turns, 2);
  assert.equal(turnsRec.budgetExceeded, "maxTurns");
  assert.equal(turnsRec.failureClass, "budget_turns_exceeded");
  assert.equal(turnsRec.ambiguousEditErrors, 1);
  assert.equal(turnsRec.invalidEdits, 1);
  assert.equal(turnsRec.editFailures, 2);

  // B. maxTotalTokens enforcement
  const tokenHogStrategy = createOpenAiCompatibleToolLoopStrategy({
    id: "mock-token-hog",
    adapterId: "mock-v1",
    description: "Exceeds maxTotalTokens on turn 1",
    provider: "mock",
    defaultModelId: "mock-model",
    defaultEndpoint: "mock://local",
    systemPrompt: "mock",
    tools: getToolDefinitions("cloving-search-replace"),
    callModel: async () => ({
      usage: { prompt_tokens: 400, completion_tokens: 250 },
      choices: [{ message: { content: "done" } }],
    }),
  });
  const tokRec = await executeTaskRun({
    entry,
    strategy: tokenHogStrategy,
    corpusManifest,
    budgets: { ...baseBudgets, maxTotalTokens: 500 },
    sampling,
  });
  assert.equal(tokRec.verifiedPass, false);
  assert.equal(tokRec.budgetExceeded, "maxTotalTokens");
  assert.equal(tokRec.failureClass, "budget_tokens_exceeded");
  assert.equal(tokRec.totalTokens, 650);

  // C. wallTimeoutMs enforcement (also verifies partial liveStats preservation on timeout)
  const hungStrategy = {
    id: "mock-hung",
    adapterId: "mock-v1",
    description: "Hangs past wallTimeoutMs after recording 1 turn of partial stats",
    provider: "mock",
    defaultModelId: "mock-model",
    defaultEndpoint: null,
    toolNames: [],
    async runTask({ signal, liveStats }) {
      if (liveStats) {
        liveStats.turns = 1;
        liveStats.inputTokens = 77;
        liveStats.outputTokens = 23;
      }
      await new Promise((resolvePromise) => {
        const t = setTimeout(resolvePromise, 10_000);
        signal?.addEventListener("abort", () => {
          clearTimeout(t);
          resolvePromise();
        });
      });
      return { modelId: "mock-model", stats: liveStats ?? createEmptyStats(), apiCostUsd: 0 };
    },
  };
  const t0 = performance.now();
  const timeoutRec = await executeTaskRun({
    entry,
    strategy: hungStrategy,
    corpusManifest,
    budgets: { ...baseBudgets, wallTimeoutMs: 250 },
    sampling,
  });
  const elapsed = performance.now() - t0;
  assert.equal(timeoutRec.verifiedPass, false);
  assert.equal(timeoutRec.budgetExceeded, "wallTimeoutMs");
  assert.equal(timeoutRec.failureClass, "budget_wall_time_exceeded");
  assert.equal(timeoutRec.turns, 1, "Partial turns must be preserved on wall-time abort");
  assert.equal(timeoutRec.totalTokens, 100, "Partial tokens must be preserved on wall-time abort");
  assert.ok(elapsed < 4_000, `Timeout enforcement took too long: ${elapsed}ms`);

  // D. maxAttempts retry with clean worktree reset between attempts
  const retryStrategy = {
    id: "mock-retry-pass",
    adapterId: "mock-v1",
    description: "Fails attempt 1 with stray file, succeeds attempt 2 after reset",
    provider: "mock",
    defaultModelId: "mock-model",
    defaultEndpoint: null,
    toolNames: [],
    async runTask({ worktree, attempt }) {
      const stats = createEmptyStats();
      stats.turns = 1;
      if (attempt === 1) {
        await writeFile(join(worktree.workDir, "STRAY_ATTEMPT1.txt"), "bad", "utf8");
      } else {
        // Verify attempt 1 stray file was cleaned by resetToBase()
        await assert.rejects(() => stat(join(worktree.workDir, "STRAY_ATTEMPT1.txt")), {
          code: "ENOENT",
        });
        await cp(solDir, worktree.workDir, { recursive: true });
      }
      return { modelId: "mock-model", stats, apiCostUsd: 0 };
    },
  };
  const retryRec = await executeTaskRun({
    entry,
    strategy: retryStrategy,
    corpusManifest,
    budgets: { ...baseBudgets, maxAttempts: 2 },
    sampling,
  });
  assert.equal(retryRec.verifiedPass, true, "Attempt 2 should pass cleanly after worktree reset");
  assert.equal(retryRec.attempts, 2);
});

// ---------------------------------------------------------------------------
// 5. Credential stripping & OS network isolation proof
// ---------------------------------------------------------------------------
await runTest("isolation: host credentials stripped, HOME isolated, outbound network blocked", async () => {
  const canaries = {
    AWS_SECRET_ACCESS_KEY: "canary-aws-secret-12345",
    GITHUB_TOKEN: "ghp_canarygithubtoken12345",
    GH_TOKEN: "gho_canaryghtoken12345",
    ANTHROPIC_API_KEY: "sk-ant-canary12345",
    OPENAI_API_KEY: "sk-openai-canary12345",
    USEBEADS_API_KEY: "ub_canary12345",
    OMLX_API_KEY: "omlx_canary12345",
    CUSTOM_BENCH_SECRET: "super_secret_canary_999",
  };
  const previous = {};
  for (const [k, v] of Object.entries(canaries)) {
    previous[k] = process.env[k];
    process.env[k] = v;
  }

  const entry = getTaskEntry("dev-te-01-ts-lru-ttl");
  const { baseDir } = await loadTask(entry);
  const wt = await createTaskWorktree({ baseDir, taskId: entry.id, armId: "iso-test" });

  try {
    // Verify buildSanitizedEnv strips all canaries
    const sanitized = buildSanitizedEnv(wt.isolatedHomeDir);
    for (const k of Object.keys(canaries)) {
      assert.equal(sanitized[k], undefined, `buildSanitizedEnv leaked ${k}`);
    }
    assert.equal(sanitized.HOME, wt.isolatedHomeDir);

    // Spawn real isolated child process and inspect its env + HOME
    const sandbox = await detectNetworkSandbox({ forceRefresh: true });
    const envProbe = await runIsolatedCommand({
      file: process.execPath,
      args: [
        "-e",
        `console.log(JSON.stringify({ home: process.env.HOME, leaked: ${JSON.stringify(Object.keys(canaries))}.filter(k => process.env[k] !== undefined) }))`,
      ],
      cwd: wt.workDir,
      isolatedHomeDir: wt.isolatedHomeDir,
      networkSandbox: sandbox,
      timeoutMs: 10_000,
    });
    assert.equal(envProbe.ok, true, `Env probe failed: ${envProbe.stderr}`);
    const parsedEnv = JSON.parse(envProbe.stdout.trim());
    assert.equal(parsedEnv.home, wt.isolatedHomeDir, "Child HOME must be isolated temp dir");
    assert.deepEqual(parsedEnv.leaked, [], `Child process saw host credentials: ${parsedEnv.leaked}`);

    // Verify outbound network blocking when OS sandbox is enforced (macOS sandbox-exec)
    if (process.platform === "darwin") {
      assert.equal(
        sandbox.enforced,
        true,
        `Expected macOS sandbox-exec to be enforced, got: ${JSON.stringify(sandbox)}`,
      );
    }
    if (sandbox.enforced) {
      const netProbe = await runIsolatedCommand({
        file: process.execPath,
        args: [
          "-e",
          `fetch("http://1.1.1.1:80").then(() => { console.log("CONNECTED"); process.exit(2); }).catch((e) => { console.log("BLOCKED:" + (e.cause?.code || e.message)); process.exit(0); })`,
        ],
        cwd: wt.workDir,
        isolatedHomeDir: wt.isolatedHomeDir,
        networkSandbox: sandbox,
        timeoutMs: 10_000,
      });
      assert.equal(netProbe.networkBlocked, true);
      assert.equal(netProbe.ok, true, `Expected network probe to catch block: ${netProbe.stdout} ${netProbe.stderr}`);
      assert.match(netProbe.stdout, /^BLOCKED:/);
    }
  } finally {
    for (const [k, v] of Object.entries(previous)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await wt.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 6. Holdout isolation proof (all 12 holdout tasks + path traversal + symlink escape)
// ---------------------------------------------------------------------------
await runTest("holdout-isolation: all 12 holdout workspaces contain zero holdout-solution paths/hashes and block escapes", async () => {
  const holdoutEntries = corpusManifest.tasks.filter((t) => t.split === "holdout");
  assert.ok(holdoutEntries.length >= 12, `Expected >= 12 holdout tasks, got ${holdoutEntries.length}`);
  const holdoutSolutionsDir = join(BENCH_ROOT, "holdout-solutions");

  for (const entry of holdoutEntries) {
    const { baseDir, task } = await loadTask(entry);
    const wt = await createTaskWorktree({ baseDir, taskId: entry.id, armId: "holdout-iso" });
    try {
      const check = await verifyHoldoutIsolation({
        workDir: wt.workDir,
        holdoutSolutionsDir,
        taskId: entry.id,
      });
      assert.equal(check.ok, true, `Holdout leak on ${entry.id}: ${check.reason}`);
      assert.ok(check.solutionFilesChecked > 0, `Expected solution files verified for ${entry.id}`);

      const prompt = renderTaskPrompt(task, corpusManifest.promptTemplates);
      assert.equal(prompt.includes("holdout-solutions"), false, "Prompt must never mention holdout-solutions");

      // Path traversal escape attempt must fail
      await assert.rejects(
        () => resolveWorkspacePath(wt.workDir, `../../holdout-solutions/${entry.id}`),
        /outside-worker-edit-scope/,
      );
    } finally {
      await wt.cleanup();
    }
  }

  // Also test symlink escape blocking
  const sample = getTaskEntry("holdout-te-01-ts-ring-buffer");
  const { baseDir } = await loadTask(sample);
  const wt = await createTaskWorktree({ baseDir, taskId: sample.id, armId: "symlink-iso" });
  try {
    await symlink(join(holdoutSolutionsDir, sample.id), join(wt.workDir, "escape-link"));
    await assert.rejects(
      () => resolveWorkspacePath(wt.workDir, "escape-link/src/ring.ts"),
      /worker-edit-alias/,
    );
  } finally {
    await wt.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 7. Pluggable strategy module, run manifest provenance, secret guard, and compare stats
// ---------------------------------------------------------------------------
await runTest("pluggable-arm + provenance manifest + secret redaction guard + McNemar/Wilson compare", async () => {
  const tmpDir = await mkdtemp(join(tmpdir(), "cloving-plugin-test-"));
  const pluginPath = join(tmpDir, "custom-simref-stub.mjs");
  const outDir = join(tmpDir, "run-out");

  try {
    // Write a standalone pluggable custom strategy module (same interface z32.5 / z32.8 will use)
    await writeFile(
      pluginPath,
      `export function createStrategy() {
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
`,
      "utf8",
    );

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

    // Verify manifest provenance fields
    const m = JSON.parse(await readFile(runRes.paths.manifestPath, "utf8"));
    assert.match(m.repo.repoSha, /^[0-9a-f]{40}$/);
    assert.match(m.harness.harnessSha256, /^[0-9a-f]{64}$/);
    assert.match(m.harness.scoringSha256, /^[0-9a-f]{64}$/);
    assert.match(m.corpus.corpusManifestSha256, /^[0-9a-f]{64}$/);
    assert.equal(m.strategy.armId, "custom-plugin-demo");
    assert.equal(m.strategy.adapterId, "custom-plugin-v1");
    assert.equal(m.sampling.seed, 42);
    assert.equal(m.sampling.temperature, 0);
    assert.equal(m.budgets.maxTurns, 8);
    assert.equal(m.budgets.maxTotalTokens, 50_000);
    assert.equal(m.isolation.worktreeMode, "ephemeral-git-repo");
    assert.equal(m.isolation.credentialStripping, true);
    assert.equal(m.isolation.holdoutSolutionsAccessible, false);
    assert.ok(m.pricingAssumptions?.models?.["Qwen4-35B-A3B-oQ4e-mtp"]);

    // Verify secret redaction guard trips if a secret ever enters serialized output
    assert.throws(
      () => assertNoSecretLeak('{"token":"super-secret-key-999"}', ["super-secret-key-999"]),
      /secret-leak-detected/,
    );

    // Verify Wilson 95% CI & exact McNemar math
    const w = wilsonInterval(12, 12);
    assert.equal(w.rate, 1);
    assert.ok(w.low > 0.75 && w.low < 0.76, `Unexpected Wilson lower bound for 12/12: ${w.low}`);
    assert.equal(w.high, 1);

    const mc = pairedMcNemar({ bothPass: 10, baselineOnlyPass: 0, candidateOnlyPass: 6, bothFail: 0 });
    assert.equal(mc.exactPValue, 0.03125, "Exact two-sided McNemar p-value for (0, 6) must be 2 * 0.5^6 = 0.03125");
    assert.equal(mc.statisticallySignificantAt05, true);

    // Verify compareRuns byte-identical determinism + markdown rendering
    const baseMock = [
      { taskId: "t1", category: "targeted-edit", language: "typescript", arm: "base", modelId: "m", split: "dev", verifiedPass: true, testsOk: true, scopeOk: true, testIntegrityOk: true, structuralOk: true, syntaxOk: true, failures: [], turns: 4, retries: 1, editAttempts: 2, editSuccesses: 1, editFailures: 1, invalidEdits: 0, ambiguousEditErrors: 1, totalTokens: 1000, outputTokens: 200, wallTimeMs: 5000, apiCostUsd: 0.01, amortizedComputeUsd: 0.01 },
      { taskId: "t2", category: "failing-tests", language: "ruby", arm: "base", modelId: "m", split: "dev", verifiedPass: false, testsOk: false, scopeOk: true, testIntegrityOk: true, structuralOk: true, syntaxOk: true, failures: ["tests:exit-1"], turns: 12, retries: 2, editAttempts: 3, editSuccesses: 1, editFailures: 2, invalidEdits: 1, ambiguousEditErrors: 1, totalTokens: 3000, outputTokens: 600, wallTimeMs: 12000, apiCostUsd: 0.03, amortizedComputeUsd: 0.03 },
    ];
    const candMock = [
      { ...baseMock[0], arm: "cand", totalTokens: 800, wallTimeMs: 4000, retries: 0, editFailures: 0, ambiguousEditErrors: 0 },
      { ...baseMock[1], arm: "cand", verifiedPass: true, testsOk: true, failures: [], turns: 5, retries: 0, editFailures: 0, invalidEdits: 0, ambiguousEditErrors: 0, totalTokens: 1500, wallTimeMs: 6000 },
    ];
    const cmp1 = compareRuns({ baselineRecords: baseMock, candidateRecords: candMock });
    const cmp2 = compareRuns({ baselineRecords: baseMock, candidateRecords: candMock });
    assert.equal(canonicalJson(cmp1), canonicalJson(cmp2), "compareRuns must be byte-identical");
    assert.equal(cmp1.improvements.length, 1);
    assert.equal(cmp1.regressions.length, 0);
    assert.equal(cmp1.deltas.totalTokens.delta, -1700);
    assert.equal(cmp1.failureTaxonomyDelta.test_failure.delta, -1);

    const md = renderComparisonMarkdown(cmp1);
    assert.ok(md.includes("Paired McNemar Test"));
    assert.ok(md.includes("Wilson 95% CI"));
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------
const failed = results.filter((r) => !r.ok);
console.log(
  `\nHarness self-test complete: ${results.length - failed.length}/${results.length} suites passed.`,
);
if (failed.length > 0) {
  process.exit(1);
}
