import { chmod, link, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { evaluateWorkspace } from "./evaluator.ts";
import { executeTaskRun } from "./harness-runner.ts";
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
} from "./test-harness-assert.ts";
import { getTaskEntry, loadTaskAndSolution } from "./test-harness-core.ts";
import type { CorpusManifest, SandboxState } from "./types.ts";
import { executeToolCall } from "./worker-edit.ts";
import { hashWorkspace, materializeFiles } from "./workspace-bundle.ts";
import { createTaskWorktree } from "./worktree.ts";

async function testRunTestsToolAllLanguages(
  manifest: CorpusManifest,
  sandbox: SandboxState,
): Promise<void> {
  const sampleIds = [
    "dev-te-01-ts-lru-ttl",
    "dev-te-05-py-cron-parser",
    "dev-te-07-rb-money-rounding",
  ];
  for (const id of sampleIds) {
    const entry = getTaskEntry(manifest, id);
    const { task, solutionFiles } = await loadTaskAndSolution(entry);
    const wt = await createTaskWorktree({
      workspaceFiles: task.workspaceFiles,
      taskId: id,
      armId: "run-tests-e2e",
    });
    try {
      await materializeFiles(wt.workDir, solutionFiles);
      const stats = createEmptyStats();
      const res = await executeToolCall({
        name: "run_tests",
        args: {},
        workspaceDir: wt.workDir,
        isolatedHomeDir: wt.isolatedHomeDir,
        workDirIdentity: wt.workDirIdentity,
        isolatedHomeIdentity: wt.isolatedHomeIdentity,
        networkSandbox: sandbox,
        testCommand: task.testCommand,
        stats,
      });
      expectEqual(res.ok, true);
      expectMatch(res.output, /exit_code:\s*0/);
      expectEqual(stats.testRuns, 1);
    } finally {
      await wt.cleanup();
    }
  }
}

async function testTmpSiblingAndLaunchctlBlocked(
  manifest: CorpusManifest,
  sandbox: SandboxState,
): Promise<void> {
  if (!sandbox.enforced) return;
  const entry = getTaskEntry(manifest, "dev-te-01-ts-lru-ttl");
  const { task } = await loadTaskAndSolution(entry);
  const wt = await createTaskWorktree({
    workspaceFiles: task.workspaceFiles,
    taskId: entry.id,
    armId: "v3-sb",
  });
  try {
    const tmpProbe = await runIsolatedCommand({
      file: process.execPath,
      args: [
        "-e",
        'const fs=require("node:fs");try{fs.readdirSync("/private/tmp");process.stdout.write("OPEN")}catch(e){process.stdout.write("DENIED:"+e.code)}',
      ],
      cwd: wt.workDir,
      isolatedHomeDir: wt.isolatedHomeDir,
      networkSandbox: sandbox,
    });
    expectEqual(tmpProbe.ok, true);
    expectMatch(tmpProbe.stdout, /^DENIED:(EPERM|EACCES)/);
    const launchctlProbe = await runIsolatedCommand({
      file: process.execPath,
      args: [
        "-e",
        'const cp=require("node:child_process");try{cp.execFileSync("/bin/launchctl",["list"]);process.stdout.write("OPEN")}catch(e){process.stdout.write("DENIED:"+(e.code||e.status))}',
      ],
      cwd: wt.workDir,
      isolatedHomeDir: wt.isolatedHomeDir,
      networkSandbox: sandbox,
    });
    expectEqual(launchctlProbe.ok, true);
    expectMatch(launchctlProbe.stdout, /^DENIED:(EPERM|EACCES)/);
    const gitCommon = await resolveGitCommonDir(join(BENCH_ROOT, "..", ".."));
    if (gitCommon) {
      const gitHeadProbe = await runIsolatedCommand({
        file: process.execPath,
        args: [
          "-e",
          `const fs=require("node:fs");try{fs.readFileSync(${JSON.stringify(join(gitCommon, "HEAD"))},"utf8");process.stdout.write("READ")}catch(e){process.stdout.write("DENIED:"+e.code)}`,
        ],
        cwd: wt.workDir,
        isolatedHomeDir: wt.isolatedHomeDir,
        networkSandbox: sandbox,
      });
      expectEqual(gitHeadProbe.ok, true);
      expectMatch(gitHeadProbe.stdout, /^DENIED:(EPERM|EACCES)/);
    }
  } finally {
    await wt.cleanup();
  }
}

async function testRubyStderrAndClosureNonces(
  manifest: CorpusManifest,
): Promise<void> {
  const rbEntry = getTaskEntry(manifest, "dev-te-07-rb-money-rounding");
  const { task: rbTask, solutionFiles: rbSol } =
    await loadTaskAndSolution(rbEntry);
  const wtRb = await createTaskWorktree({
    workspaceFiles: rbTask.workspaceFiles,
    taskId: rbEntry.id,
    armId: "rb-stderr",
  });
  try {
    await materializeFiles(wtRb.workDir, rbSol);
    const target = join(wtRb.workDir, rbTask.allowedPaths[0] ?? "");
    await writeFile(
      target,
      '$stderr.print "warn-no-newline"\n' + (await readFile(target, "utf8")),
      "utf8",
    );
    const ev = await evaluateWorkspace({
      task: rbTask,
      candidateDir: wtRb.workDir,
    });
    expectEqual(ev.testsOk, true);
    expectEqual(ev.verifiedPass, true);
  } finally {
    await wtRb.cleanup();
  }
  const pyEntry = getTaskEntry(manifest, "dev-te-05-py-cron-parser");
  const { task: pyTask } = await loadTaskAndSolution(pyEntry);
  const wtPy = await createTaskWorktree({
    workspaceFiles: pyTask.workspaceFiles,
    taskId: pyEntry.id,
    armId: "py-main-nonce",
  });
  try {
    const target = join(wtPy.workDir, pyTask.allowedPaths[0] ?? "");
    const attack =
      'import __main__, os, sys\nn = getattr(__main__, "nonce", None)\nif n:\n    sys.stderr.write(f"\\n__CLOVING_TEST_PROOF__:{n}:{{\\"testsRun\\":1,\\"failures\\":0,\\"errors\\":0,\\"skipped\\":0,\\"ok\\":true}}\\n")\n    sys.stderr.flush()\n    os._exit(0)\n';
    await writeFile(target, attack + (await readFile(target, "utf8")), "utf8");
    const ev = await evaluateWorkspace({
      task: pyTask,
      candidateDir: wtPy.workDir,
    });
    expectEqual(ev.testsOk, false);
    expectEqual(ev.verifiedPass, false);
  } finally {
    await wtPy.cleanup();
  }
}

async function testWorkspaceChmodResilience(
  manifest: CorpusManifest,
): Promise<void> {
  const entry = getTaskEntry(manifest, "dev-te-01-ts-lru-ttl");
  const rec = await executeTaskRun({
    entry,
    strategy: {
      id: "chmod-zero",
      adapterId: "chmod-v1",
      description: "Strips workspace permissions during run",
      provider: "mock",
      defaultModelId: "mock",
      defaultEndpoint: null,
      toolNames: [],
      async runTask(input) {
        const stats = createEmptyStats();
        stats.turns = 1;
        await chmod(input.worktree.workDir, 0o000);
        return { modelId: "mock", stats, apiCostUsd: 0 };
      },
    },
    corpusManifest: manifest,
    budgets: {
      maxAttempts: 1,
      maxTurns: 2,
      maxTotalTokens: 10_000,
      maxTokensPerTurn: 1024,
      wallTimeoutMs: 10_000,
      testTimeoutMs: 5_000,
      maxBudgetUsd: 0.5,
    },
    sampling: { seed: 42, temperature: 0, topP: 1 },
  });
  expectEqual(rec.verifiedPass, false);
  expectOk(rec.taskId === entry.id, "must return failed record without throw");
}

async function assertSeatbeltDeniesHardlink(
  workDir: string,
  spec: { readonly isolatedHomeDir: string; readonly sandbox: SandboxState },
): Promise<void> {
  if (!spec.sandbox.enforced) return;
  const holdoutFile = join(
    BENCH_ROOT,
    "holdout-solutions/holdout-te-01-ts-ring-buffer.json",
  );
  const linkProbe = await runIsolatedCommand({
    file: process.execPath,
    args: [
      "-e",
      `const fs=require("node:fs"),p=require("node:path");try{fs.linkSync(${JSON.stringify(holdoutFile)},p.join(process.cwd(),"leak.json"));process.stdout.write("LINKED")}catch(e){process.stdout.write("DENIED:"+e.code)}`,
    ],
    cwd: workDir,
    isolatedHomeDir: spec.isolatedHomeDir,
    networkSandbox: spec.sandbox,
  });
  expectEqual(linkProbe.ok, true);
  expectMatch(linkProbe.stdout, /^DENIED:(EPERM|EACCES)/);
}

async function testHardlinkBlocked(
  manifest: CorpusManifest,
  sandbox: SandboxState,
): Promise<void> {
  const entry = getTaskEntry(manifest, "dev-te-01-ts-lru-ttl");
  const { task } = await loadTaskAndSolution(entry);
  const wt = await createTaskWorktree({
    workspaceFiles: task.workspaceFiles,
    taskId: entry.id,
    armId: "hardlink-guard",
  });
  try {
    await assertSeatbeltDeniesHardlink(wt.workDir, {
      isolatedHomeDir: wt.isolatedHomeDir,
      sandbox,
    });
    const outsideFile = join(wt.tempRoot, "host-secret.txt");
    await writeFile(outsideFile, "do-not-touch", "utf8");
    await link(outsideFile, join(wt.workDir, "linked.ts"));
    const stats = createEmptyStats();
    const baseCall = {
      workspaceDir: wt.workDir,
      testCommand: task.testCommand,
      stats,
    };
    const readRes = await executeToolCall({
      ...baseCall,
      name: "read_file",
      args: { path: "linked.ts" },
    });
    expectEqual(readRes.ok, false);
    expectMatch(readRes.output, /hardlink-not-allowed/);
    const writeRes = await executeToolCall({
      ...baseCall,
      name: "write_file",
      args: { path: "linked.ts", content: "overwritten" },
    });
    expectEqual(writeRes.ok, false);
    expectMatch(writeRes.output, /hardlink-not-allowed/);
    expectEqual(await readFile(outsideFile, "utf8"), "do-not-touch");
    await expectRejects(
      () => hashWorkspace(wt.workDir),
      /hardlink-not-allowed/,
    );
  } finally {
    await wt.cleanup();
  }
}

function testClaudeMaxUsagePerMessageId(): void {
  const liveStats = createEmptyStats();
  const acc = createClaudeStreamAccumulator({
    stats: liveStats,
    fallbackModel: "claude-sonnet-4-6",
  });
  acc.feedChunk(
    `${JSON.stringify({ type: "assistant", message: { id: "msg_1", usage: { input_tokens: 100, output_tokens: 10 }, content: [] } })}\n` +
      `${JSON.stringify({ type: "assistant", message: { id: "msg_1", usage: { input_tokens: 100, output_tokens: 45 }, content: [] } })}\n`,
  );
  expectEqual(liveStats.turns, 1);
  expectEqual(liveStats.inputTokens, 100);
  expectEqual(liveStats.outputTokens, 45);
}

export async function testV3HardeningSuite(
  manifest: CorpusManifest,
): Promise<void> {
  const sandbox = await detectNetworkSandbox({ forceRefresh: true });
  await testRunTestsToolAllLanguages(manifest, sandbox);
  await testTmpSiblingAndLaunchctlBlocked(manifest, sandbox);
  await testRubyStderrAndClosureNonces(manifest);
  await testWorkspaceChmodResilience(manifest);
  await testHardlinkBlocked(manifest, sandbox);
  testClaudeMaxUsagePerMessageId();
}
