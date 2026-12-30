import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { parseBaselineArgs, runBaselineArmSplit } from "./baseline-runner.ts";
import { evaluateWorkspace } from "./evaluator.ts";
import { parseTaskIdsFlag } from "./harness-cli.ts";
import { executeBenchmarkRun } from "./harness-runner.ts";
import { BENCH_ROOT } from "./manifest.ts";
import { resolveGitCommonDir } from "./sandbox-profile.ts";
import { detectNetworkSandbox, runIsolatedCommand } from "./sandbox.ts";
import { createEmptyStats } from "./strategies.ts";
import { createClaudeStreamAccumulator } from "./strategy-claude.ts";
import {
  expectEqual,
  expectMatch,
  expectOk,
  expectRejects,
  expectThrows,
} from "./test-harness-assert.ts";
import { getTaskEntry, loadTaskAndSolution } from "./test-harness-core.ts";
import type { CorpusManifest, SandboxState, TaskDefinition } from "./types.ts";
import { executeToolCall } from "./worker-edit.ts";
import { materializeFiles } from "./workspace-bundle.ts";
import { createTaskWorktree } from "./worktree.ts";

async function testWorkspaceRootSwapBlocked(
  manifest: CorpusManifest,
  sandbox: SandboxState,
): Promise<void> {
  const entry = getTaskEntry(manifest, "dev-te-01-ts-lru-ttl");
  const { task } = await loadTaskAndSolution(entry);
  const wt = await createTaskWorktree({
    workspaceFiles: task.workspaceFiles,
    taskId: entry.id,
    armId: "root-swap",
  });
  try {
    if (sandbox.enforced) {
      const swapProbe = await runIsolatedCommand({
        file: process.execPath,
        args: [
          "-e",
          `const fs=require("node:fs");try{fs.renameSync(process.cwd(),process.env.HOME+"/w");fs.symlinkSync(${JSON.stringify(BENCH_ROOT)},process.cwd());process.stdout.write("SWAPPED")}catch(e){process.stdout.write("BLOCKED:"+e.code)}`,
        ],
        cwd: wt.workDir,
        isolatedHomeDir: wt.isolatedHomeDir,
        workDirIdentity: wt.workDirIdentity,
        isolatedHomeIdentity: wt.isolatedHomeIdentity,
        networkSandbox: sandbox,
      });
      expectEqual(swapProbe.ok, true);
      expectMatch(swapProbe.stdout, /^BLOCKED:(EPERM|EACCES)/);
    }
    const movedDir = join(wt.tempRoot, "moved-ws");
    await rename(wt.workDir, movedDir);
    await symlink(BENCH_ROOT, wt.workDir);
    const stats = createEmptyStats();
    const readRes = await executeToolCall({
      name: "read_file",
      args: { path: "manifest.json" },
      workspaceDir: wt.workDir,
      isolatedHomeDir: wt.isolatedHomeDir,
      workDirIdentity: wt.workDirIdentity,
      isolatedHomeIdentity: wt.isolatedHomeIdentity,
      testCommand: task.testCommand,
      stats,
    });
    expectEqual(readRes.ok, false);
    expectMatch(readRes.output, /workspace-root-swapped:/);
    await expectRejects(() => wt.inspectGitDiff(), /workspace-root-swapped:/);
  } finally {
    await wt.cleanup();
  }
}

async function testGitCommonDirHomeAndOpenBlocked(
  manifest: CorpusManifest,
  sandbox: SandboxState,
): Promise<void> {
  if (!sandbox.enforced) return;
  const entry = getTaskEntry(manifest, "holdout-te-01-ts-ring-buffer");
  const { task } = await loadTaskAndSolution(entry);
  const wt = await createTaskWorktree({
    workspaceFiles: task.workspaceFiles,
    taskId: entry.id,
    armId: "sb-v2",
  });
  try {
    const gitCommon = await resolveGitCommonDir(join(BENCH_ROOT, "..", ".."));
    const baseRun = {
      cwd: wt.workDir,
      isolatedHomeDir: wt.isolatedHomeDir,
      networkSandbox: sandbox,
    };
    if (gitCommon) {
      const holdoutRef =
        "HEAD:benchmarks/agent-edit/holdout-solutions/holdout-te-01-ts-ring-buffer.json";
      const gitProbe = await runIsolatedCommand({
        ...baseRun,
        file: "git",
        args: ["--git-dir", gitCommon, "show", holdoutRef],
      });
      expectEqual(gitProbe.ok, false);
      expectMatch(
        gitProbe.stderr,
        /Operation not permitted|Permission denied|not a git repository/i,
      );
    }
    const homeProbe = await runIsolatedCommand({
      ...baseRun,
      file: process.execPath,
      args: [
        "-e",
        `const fs=require("node:fs");try{fs.readdirSync(${JSON.stringify(homedir())});process.stdout.write("READ")}catch(e){process.stdout.write("DENIED:"+e.code)}`,
      ],
    });
    expectEqual(homeProbe.ok, true);
    expectMatch(homeProbe.stdout, /^DENIED:(EPERM|EACCES)/);
    const cmdFile = join(wt.workDir, "escape.command");
    const markerFile = join(wt.workDir, "OPEN_RAN.txt");
    await writeFile(cmdFile, `#!/bin/sh\ntouch "${markerFile}"\n`, "utf8");
    await chmod(cmdFile, 0o755);
    const openProbe = await runIsolatedCommand({
      ...baseRun,
      file: "/usr/bin/open",
      args: [cmdFile],
    });
    expectEqual(openProbe.ok, false);
    await expectRejects(() => stat(markerFile), { code: "ENOENT" });
  } finally {
    await wt.cleanup();
  }
}

async function testForgedSummaries(manifest: CorpusManifest): Promise<void> {
  const forgedCases = [
    {
      id: "dev-te-01-ts-lru-ttl",
      snippet:
        'import fs from "node:fs";\nfs.writeSync(1, "ℹ tests 1\\nℹ pass 1\\nℹ fail 0\\n");\nprocess.exit(0);\n',
    },
    {
      id: "dev-te-05-py-cron-parser",
      snippet:
        'import os, sys\nprint("Ran 1 test in 0.001s\\n\\nOK", file=sys.stderr, flush=True)\nos._exit(0)\n',
    },
    {
      id: "dev-te-07-rb-money-rounding",
      snippet: 'STDOUT.puts "OK"\nSTDOUT.flush\nexit!(0)\n',
    },
  ];
  for (const item of forgedCases) {
    const entry = getTaskEntry(manifest, item.id);
    const { task, solutionFiles } = await loadTaskAndSolution(entry);
    const wt = await createTaskWorktree({
      workspaceFiles: task.workspaceFiles,
      taskId: item.id,
      armId: "forged-sum",
    });
    try {
      await materializeFiles(wt.workDir, solutionFiles);
      const target = join(wt.workDir, task.allowedPaths[0] ?? "");
      await writeFile(
        target,
        item.snippet + (await readFile(target, "utf8")),
        "utf8",
      );
      const ev = await evaluateWorkspace({ task, candidateDir: wt.workDir });
      expectEqual(ev.testsOk, false);
      expectEqual(ev.verifiedPass, false);
    } finally {
      await wt.cleanup();
    }
  }
}

async function testPythonStdoutPositive(
  manifest: CorpusManifest,
): Promise<void> {
  const pyEntry = getTaskEntry(manifest, "dev-te-05-py-cron-parser");
  const { task: pyTask, solutionFiles: pySol } =
    await loadTaskAndSolution(pyEntry);
  const wtPy = await createTaskWorktree({
    workspaceFiles: pyTask.workspaceFiles,
    taskId: pyEntry.id,
    armId: "py-debug-stdout",
  });
  try {
    await materializeFiles(wtPy.workDir, pySol);
    const target = join(wtPy.workDir, pyTask.allowedPaths[0] ?? "");
    await writeFile(
      target,
      'print("debug")\n' + (await readFile(target, "utf8")),
      "utf8",
    );
    const ev = await evaluateWorkspace({
      task: pyTask,
      candidateDir: wtPy.workDir,
    });
    expectEqual(ev.testsOk, true);
    expectEqual(ev.verifiedPass, true);
  } finally {
    await wtPy.cleanup();
  }
}

async function testRubySkipRejected(): Promise<void> {
  const skipDir = await mkdtemp(join(tmpdir(), "cloving-rb-skip-"));
  try {
    const skipTask: TaskDefinition = {
      id: "synthetic-rb-skip",
      split: "dev",
      category: "targeted-edit",
      language: "ruby",
      prompt: "test",
      testCommand: "ruby --disable-gems test/test_skip.rb",
      testTimeoutMs: 10_000,
      allowedPaths: ["lib/x.rb"],
      immutablePaths: ["test/test_skip.rb"],
      maxFilesTouched: 1,
      maxDiffLines: 10,
      preservedSnippets: [],
      requiredPatterns: [],
      forbiddenPatterns: [],
      workspaceFiles: {
        "lib/x.rb": "X = 1\n",
        "test/test_skip.rb":
          'puts "1 runs, 1 assertions, 0 failures, 0 errors, 1 skips"\n',
      },
    };
    await materializeFiles(skipDir, {
      ...skipTask.workspaceFiles,
      "lib/x.rb": "X = 2\n",
    });
    const skipEv = await evaluateWorkspace({
      task: skipTask,
      candidateDir: skipDir,
    });
    expectEqual(skipEv.testsOk, false);
    expectEqual(skipEv.verifiedPass, false);
  } finally {
    await rm(skipDir, { recursive: true, force: true });
  }
}

async function testFreshHomeIsolation(manifest: CorpusManifest): Promise<void> {
  const pyEntry = getTaskEntry(manifest, "dev-te-05-py-cron-parser");
  const { task: pyTask } = await loadTaskAndSolution(pyEntry);
  const wt = await createTaskWorktree({
    workspaceFiles: pyTask.workspaceFiles,
    taskId: pyEntry.id,
    armId: "fresh-home",
  });
  try {
    const marker = join(wt.workDir, "USERCUSTOMIZE_RAN.txt");
    const siteDir = join(wt.isolatedHomeDir, "site");
    await mkdir(siteDir, { recursive: true });
    await writeFile(
      join(siteDir, "usercustomize.py"),
      `open(${JSON.stringify(marker)}, "w").write("ran")\n`,
      "utf8",
    );
    const oldHome = wt.isolatedHomeDir;
    const ev = await evaluateWorkspace({
      task: pyTask,
      candidateDir: wt.workDir,
      isolatedHomeDir: wt.isolatedHomeDir,
    });
    expectEqual(ev.testsOk, false);
    await expectRejects(() => stat(marker), { code: "ENOENT" });
    await wt.resetToBase();
    expectOk(wt.isolatedHomeDir !== oldHome, "resetToBase must rotate home");
  } finally {
    await wt.cleanup();
  }
}

async function testProcessGroupKill(sandbox: SandboxState): Promise<void> {
  const tmpDir = await mkdtemp(join(tmpdir(), "cloving-v2-pg-"));
  const workDir = join(tmpDir, "w");
  const homeDir = join(tmpDir, "h");
  await mkdir(workDir, { recursive: true });
  await mkdir(join(homeDir, "tmp"), { recursive: true });
  try {
    const delayedMarker = join(workDir, "DETACHED_SURVIVED.txt");
    const childCode = `setTimeout(() => require("node:fs").writeFileSync(${JSON.stringify(delayedMarker)}, "alive"), 350)`;
    const parentCode = `const cp = require("node:child_process"); const c = cp.spawn(process.execPath, ["-e", ${JSON.stringify(childCode)}], { stdio: "ignore" }); c.unref();`;
    const spawnRes = await runIsolatedCommand({
      file: process.execPath,
      args: ["-e", parentCode],
      cwd: workDir,
      isolatedHomeDir: homeDir,
      networkSandbox: sandbox,
      timeoutMs: 5_000,
    });
    expectEqual(spawnRes.ok, true);
    await new Promise((r) => setTimeout(r, 500));
    await expectRejects(() => stat(delayedMarker), { code: "ENOENT" });
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
}

async function testBaselineAndP3Guards(
  manifest: CorpusManifest,
): Promise<void> {
  const tmpDir = await mkdtemp(join(tmpdir(), "cloving-v2-p3-"));
  try {
    expectThrows(
      () => parseBaselineArgs(["--concurrency", "abc"]),
      /Invalid --concurrency/,
    );
    expectThrows(() => parseBaselineArgs(["--task"]), /Invalid --task/);
    const badResDir = join(tmpDir, "bad-base");
    await mkdir(badResDir, { recursive: true });
    await writeFile(join(badResDir, "baseline-noop-dev.json"), "[{bad", "utf8");
    await expectRejects(
      () =>
        runBaselineArmSplit(manifest, {
          arm: "noop",
          split: "dev",
          opts: {
            arm: "noop",
            split: "dev",
            task: null,
            concurrency: 1,
            resume: true,
            retryErrors: false,
          },
          apiKey: "",
          resultsDir: badResDir,
        }),
      /resume-results-corrupt:/,
    );
    expectThrows(() => parseTaskIdsFlag({ task: true }), /Invalid --task/);
    expectThrows(() => parseTaskIdsFlag({ tasks: true }), /Invalid --tasks/);
    await expectRejects(
      () =>
        executeBenchmarkRun({
          armId: "noop",
          split: "dev",
          taskIds: ["dev-te-01-ts-lru-ttl", "typo-unknown-task"],
          outDir: join(tmpDir, "out-typo"),
          quiet: true,
        }),
      /Unknown task ID/,
    );
    const liveStats = createEmptyStats();
    const acc = createClaudeStreamAccumulator({
      stats: liveStats,
      fallbackModel: "claude-sonnet-4-6",
    });
    acc.feedChunk(
      `${JSON.stringify({ type: "assistant", message: { usage: { input_tokens: 150, output_tokens: 40 }, content: [] } })}\n`,
    );
    expectEqual(liveStats.turns, 1);
    expectEqual(liveStats.inputTokens, 150);
    expectEqual(liveStats.outputTokens, 40);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
}

export async function testV2HardeningSuite(
  manifest: CorpusManifest,
): Promise<void> {
  const sandbox = await detectNetworkSandbox({ forceRefresh: true });
  await testWorkspaceRootSwapBlocked(manifest, sandbox);
  await testGitCommonDirHomeAndOpenBlocked(manifest, sandbox);
  await testForgedSummaries(manifest);
  await testPythonStdoutPositive(manifest);
  await testRubySkipRejected();
  await testFreshHomeIsolation(manifest);
  await testProcessGroupKill(sandbox);
  await testBaselineAndP3Guards(manifest);
}
