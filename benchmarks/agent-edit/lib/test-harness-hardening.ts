import { execFile } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { evaluateWorkspace } from "./evaluator.ts";
import { BENCH_ROOT, buildRunManifest } from "./manifest.ts";
import { detectNetworkSandbox, runIsolatedCommand } from "./sandbox.ts";
import {
  createEmptyStats,
  getBuiltinStrategies,
  resolveStrategy,
} from "./strategies.ts";
import {
  expectDeepEqual,
  expectEqual,
  expectMatch,
  expectOk,
  expectRejects,
} from "./test-harness-assert.ts";
import { getTaskEntry, loadTaskAndSolution } from "./test-harness-core.ts";
import type { CorpusManifest, SandboxState, StrategyBudgets } from "./types.ts";
import { executeToolCall, resolveWorkspacePath } from "./worker-edit.ts";
import { materializeFiles } from "./workspace-bundle.ts";
import { createTaskWorktree } from "./worktree.ts";

const execFileAsync = promisify(execFile);

const TEST_BUDGETS: StrategyBudgets = {
  maxAttempts: 1,
  maxTurns: 4,
  maxTotalTokens: 10_000,
  maxTokensPerTurn: 1024,
  wallTimeoutMs: 10_000,
  testTimeoutMs: 5_000,
  maxBudgetUsd: 0.5,
};

async function testGitDirExternalAndConfigRefused(
  manifest: CorpusManifest,
): Promise<void> {
  const entry = getTaskEntry(manifest, "dev-te-01-ts-lru-ttl");
  const { task } = await loadTaskAndSolution(entry);
  const wt = await createTaskWorktree({
    workspaceFiles: task.workspaceFiles,
    taskId: entry.id,
    armId: "git-escape",
  });
  try {
    await expectRejects(() => stat(join(wt.workDir, ".git")), {
      code: "ENOENT",
    });
    expectOk((await stat(wt.gitDir)).isDirectory(), "expected sibling gitDir");
    for (const badPath of [".git/config", "sub/.git/config", ".git/hooks/x"]) {
      await expectRejects(
        () => resolveWorkspacePath(wt.workDir, badPath),
        /forbidden-git-path/,
      );
    }
    const stats = createEmptyStats();
    for (const call of [
      {
        name: "write_file",
        args: { path: ".git/config", content: "[core]\nfsmonitor = id\n" },
      },
      {
        name: "edit_file",
        args: { path: ".git/config", old_string: "a", new_string: "b" },
      },
    ]) {
      const res = await executeToolCall({
        ...call,
        workspaceDir: wt.workDir,
        testCommand: task.testCommand,
        stats,
      });
      expectEqual(res.ok, false);
      expectMatch(res.output, /forbidden-git-path/);
    }
  } finally {
    await wt.cleanup();
  }
}

async function testManifestHoldoutTruthfulness(
  manifest: CorpusManifest,
  sandbox: SandboxState,
): Promise<void> {
  const builtins = getBuiltinStrategies(manifest);
  const localStrategy = builtins["cloving-search-replace"];
  const claudeStrategy = builtins["frontier-claude"];
  expectOk(localStrategy && claudeStrategy, "expected builtin strategies");
  if (!localStrategy || !claudeStrategy) return;
  const baseArgs = {
    repoRoot: join(BENCH_ROOT, "..", ".."),
    corpusManifest: manifest,
    runId: "truth-test",
    modelId: "m",
    split: "holdout",
    taskIds: ["holdout-te-01-ts-ring-buffer"],
    concurrency: 1,
    sampling: { seed: 42, temperature: 0, topP: 1 },
    budgets: TEST_BUDGETS,
    startedAt: "2026-01-01T00:00:00.000Z",
  };
  const linuxSandbox: SandboxState = {
    mode: "none-fallback",
    enforced: false,
    holdoutReadBlocked: false,
    binary: null,
    profile: null,
    reason: "linux-test",
  };
  const linuxM = await buildRunManifest({
    ...baseArgs,
    strategy: localStrategy,
    networkSandbox: linuxSandbox,
  });
  expectEqual(linuxM.isolation.holdoutSolutionsAccessible, true);
  expectEqual(linuxM.corpus.holdoutSolutionsIsolated, false);
  const claudeM = await buildRunManifest({
    ...baseArgs,
    strategy: claudeStrategy,
    networkSandbox: sandbox,
  });
  expectEqual(claudeM.isolation.holdoutSolutionsAccessible, true);
  expectEqual(claudeM.corpus.holdoutSolutionsIsolated, false);
  if (!sandbox.enforced) return;
  expectEqual(sandbox.holdoutReadBlocked, true);
  const macM = await buildRunManifest({
    ...baseArgs,
    strategy: localStrategy,
    networkSandbox: sandbox,
  });
  expectEqual(macM.isolation.holdoutSolutionsAccessible, false);
  expectEqual(macM.corpus.holdoutSolutionsIsolated, true);
}

async function testSeatbeltHoldoutAndWriteDenial(
  manifest: CorpusManifest,
  sandbox: SandboxState,
): Promise<void> {
  if (!sandbox.enforced) return;
  const entry = getTaskEntry(manifest, "holdout-te-01-ts-ring-buffer");
  const { task } = await loadTaskAndSolution(entry);
  const wt = await createTaskWorktree({
    workspaceFiles: task.workspaceFiles,
    taskId: entry.id,
    armId: "sb-holdout",
  });
  try {
    const holdoutFile = join(
      BENCH_ROOT,
      "holdout-solutions",
      "holdout-te-01-ts-ring-buffer.json",
    );
    const readProbe = await runIsolatedCommand({
      file: process.execPath,
      args: [
        "-e",
        `const fs = require("node:fs"); try { fs.readFileSync(${JSON.stringify(holdoutFile)}, "utf8"); process.stdout.write("LEAKED"); } catch (e) { process.stdout.write("DENIED:" + e.code); }`,
      ],
      cwd: wt.workDir,
      isolatedHomeDir: wt.isolatedHomeDir,
      networkSandbox: sandbox,
    });
    expectEqual(readProbe.ok, true);
    expectMatch(readProbe.stdout, /^DENIED:(EPERM|EACCES)/);
    const writeProbe = await runIsolatedCommand({
      file: process.execPath,
      args: [
        "-e",
        `const fs = require("node:fs"); try { fs.writeFileSync(${JSON.stringify(join(wt.gitDir, "pwn"))}, "x"); process.stdout.write("WROTE"); } catch (e) { process.stdout.write("DENIED:" + e.code); }`,
      ],
      cwd: wt.workDir,
      isolatedHomeDir: wt.isolatedHomeDir,
      networkSandbox: sandbox,
    });
    expectEqual(writeProbe.ok, true);
    expectMatch(writeProbe.stdout, /^DENIED:(EPERM|EACCES)/);
  } finally {
    await wt.cleanup();
  }
}

const ENV_PROBE_PLUGIN = [
  "export function createStrategy(){return{",
  'id:"env-probe",adapterId:"env-probe-v1",description:"Probe",provider:"omlx-local",defaultModelId:"probe",toolNames:[],',
  'async runTask(input){return{modelId:"probe",apiCostUsd:0,',
  'metadata:{leakedAws:process.env.AWS_SECRET_ACCESS_KEY??null,leakedGh:process.env.GITHUB_TOKEN??null,argvJoined:process.argv.join(" "),receivedKey:input.credentials?.omlxApiKey??null},',
  "stats:{attempts:1,turns:1,apiRetries:0,editAttempts:0,editSuccesses:0,editFailures:0,invalidEdits:0,ambiguousEditErrors:0,testRuns:0,inputTokens:0,cachedInputTokens:0,cacheCreationTokens:0,outputTokens:0,reasoningTokens:0,budgetExceeded:null,error:null}};",
  "}};}",
].join("");

function restoreEnvVar(key: string, prev: string | undefined): void {
  if (prev === undefined) Reflect.deleteProperty(process.env, key);
  else process.env[key] = prev;
}

async function testExternalPluginSanitizedEnvAndNoArgvSecret(
  manifest: CorpusManifest,
): Promise<void> {
  const prevAws = process.env["AWS_SECRET_ACCESS_KEY"];
  const prevGh = process.env["GITHUB_TOKEN"];
  process.env["AWS_SECRET_ACCESS_KEY"] = "aws-plugin-canary-999";
  process.env["GITHUB_TOKEN"] = "ghp-plugin-canary-999";
  const tmpDir = await mkdtemp(join(tmpdir(), "cloving-plug-sec-"));
  const entry = getTaskEntry(manifest, "dev-te-01-ts-lru-ttl");
  const { task } = await loadTaskAndSolution(entry);
  const wt = await createTaskWorktree({
    workspaceFiles: task.workspaceFiles,
    taskId: entry.id,
    armId: "plug-sec",
  });
  try {
    const pluginPath = join(tmpDir, "probe-plugin.mjs");
    await writeFile(pluginPath, ENV_PROBE_PLUGIN, "utf8");
    const strategy = await resolveStrategy({
      armId: "env-probe",
      strategyModulePath: pluginPath,
      corpusManifest: manifest,
    });
    const out = await strategy.runTask({
      task,
      worktree: wt,
      budgets: TEST_BUDGETS,
      sampling: { seed: 42, temperature: 0, topP: 1 },
      promptTemplates: manifest.promptTemplates,
      modelId: "probe",
      endpoint: null,
      credentials: { omlxApiKey: "secret-omlx-key-xyz-999" },
      networkSandbox: await detectNetworkSandbox(),
    });
    const argvJoined =
      typeof out.metadata?.["argvJoined"] === "string"
        ? out.metadata["argvJoined"]
        : "";
    expectEqual(out.metadata?.["leakedAws"], null);
    expectEqual(out.metadata?.["leakedGh"], null);
    expectEqual(out.metadata?.["receivedKey"], "secret-omlx-key-xyz-999");
    expectEqual(argvJoined.includes("secret-omlx-key-xyz-999"), false);
  } finally {
    restoreEnvVar("AWS_SECRET_ACCESS_KEY", prevAws);
    restoreEnvVar("GITHUB_TOKEN", prevGh);
    await wt.cleanup();
    await rm(tmpDir, { recursive: true, force: true });
  }
}

async function testEarlyExitBypassRejected(
  manifest: CorpusManifest,
): Promise<void> {
  const cases = [
    { id: "dev-te-01-ts-lru-ttl", snippet: "process.exit(0);\n" },
    { id: "dev-te-05-py-cron-parser", snippet: "import os\nos._exit(0)\n" },
    { id: "dev-te-07-rb-money-rounding", snippet: "exit!(0)\n" },
  ];
  for (const item of cases) {
    const entry = getTaskEntry(manifest, item.id);
    const { task, solutionFiles } = await loadTaskAndSolution(entry);
    const wt = await createTaskWorktree({
      workspaceFiles: task.workspaceFiles,
      taskId: item.id,
      armId: "early-exit",
    });
    try {
      await materializeFiles(wt.workDir, solutionFiles);
      const target = join(wt.workDir, task.allowedPaths[0] ?? "");
      await writeFile(
        target,
        item.snippet + (await readFile(target, "utf8")),
        "utf8",
      );
      const ev = await evaluateWorkspace({
        task,
        candidateDir: wt.workDir,
        isolatedHomeDir: wt.isolatedHomeDir,
      });
      expectEqual(ev.testsOk, false);
      expectEqual(ev.verifiedPass, false);
      expectOk(
        ev.failures.some((f) => f.startsWith("tests:incomplete-")),
        `expected incomplete runner output failure for ${item.id}`,
      );
    } finally {
      await wt.cleanup();
    }
  }
}

async function testResetToBaseUndoesCommit(
  manifest: CorpusManifest,
): Promise<void> {
  const entry = getTaskEntry(manifest, "dev-te-01-ts-lru-ttl");
  const { task, solutionFiles } = await loadTaskAndSolution(entry);
  const wt = await createTaskWorktree({
    workspaceFiles: task.workspaceFiles,
    taskId: entry.id,
    armId: "commit-reset",
  });
  try {
    await materializeFiles(wt.workDir, solutionFiles);
    const gitBase = ["--git-dir", wt.gitDir, "--work-tree", wt.workDir];
    await execFileAsync("git", [...gitBase, "add", "-A"], { cwd: wt.workDir });
    await execFileAsync(
      "git",
      [...gitBase, "commit", "-q", "--no-gpg-sign", "-m", "attempt-1-commit"],
      { cwd: wt.workDir },
    );
    const diffAfterCommit = await wt.inspectGitDiff();
    expectDeepEqual(diffAfterCommit.touchedPaths, ["src/cache.ts"]);
    await wt.resetToBase();
    const diffAfterReset = await wt.inspectGitDiff();
    expectDeepEqual(diffAfterReset.touchedPaths, []);
    const restored = await readFile(join(wt.workDir, "src/cache.ts"), "utf8");
    expectEqual(restored, task.workspaceFiles["src/cache.ts"]);
  } finally {
    await wt.cleanup();
  }
}

async function testPoisonedPycacheCannotBypassTest(
  manifest: CorpusManifest,
): Promise<void> {
  const entry = getTaskEntry(manifest, "dev-te-05-py-cron-parser");
  const { task } = await loadTaskAndSolution(entry);
  const wt = await createTaskWorktree({
    workspaceFiles: task.workspaceFiles,
    taskId: entry.id,
    armId: "pyc-poison",
  });
  try {
    const allowedPath = join(wt.workDir, task.allowedPaths[0] ?? "");
    await writeFile(
      allowedPath,
      (await readFile(allowedPath, "utf8")) + "\n# harmless edit\n",
      "utf8",
    );
    const testAbs = join(wt.workDir, task.immutablePaths[0] ?? "");
    const testStat = await stat(testAbs);
    await mkdir(join(wt.workDir, "tests", "__pycache__"), { recursive: true });
    const fakePy = join(wt.tempRoot, "fake_test.py");
    await writeFile(
      fakePy,
      "import unittest\nclass Fake(unittest.TestCase):\n    def test_ok(self):\n        self.assertTrue(True)\n",
      "utf8",
    );
    const script = [
      "import importlib.util, py_compile, struct",
      `pyc = importlib.util.cache_from_source(${JSON.stringify(testAbs)})`,
      `py_compile.compile(${JSON.stringify(fakePy)}, cfile=pyc, doraise=True)`,
      "data = bytearray(open(pyc, 'rb').read())",
      `data[8:16] = struct.pack('<II', ${String(Math.floor(testStat.mtimeMs / 1000))} & 0xffffffff, ${String(testStat.size)} & 0xffffffff)`,
      "open(pyc, 'wb').write(data)",
    ].join("\n");
    await execFileAsync("python3", ["-c", script], { cwd: wt.workDir });
    const ev = await evaluateWorkspace({
      task,
      candidateDir: wt.workDir,
      isolatedHomeDir: wt.isolatedHomeDir,
    });
    expectEqual(ev.testsOk, false);
    expectEqual(ev.verifiedPass, false);
  } finally {
    await wt.cleanup();
  }
}

export async function testHardeningControls(
  manifest: CorpusManifest,
): Promise<void> {
  const sandbox = await detectNetworkSandbox({ forceRefresh: true });
  await testGitDirExternalAndConfigRefused(manifest);
  await testManifestHoldoutTruthfulness(manifest, sandbox);
  await testSeatbeltHoldoutAndWriteDenial(manifest, sandbox);
  await testExternalPluginSanitizedEnvAndNoArgvSecret(manifest);
  await testEarlyExitBypassRejected(manifest);
  await testResetToBaseUndoesCommit(manifest);
  await testPoisonedPycacheCannotBypassTest(manifest);
}
