import {
  mkdtemp,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { evaluateWorkspace } from "./evaluator.ts";
import { parsePositiveIntFlag } from "./harness-cli.ts";
import { executeBenchmarkRun, runPool } from "./harness-runner.ts";
import { BENCH_ROOT } from "./manifest.ts";
import { buildSanitizedEnv } from "./sandbox.ts";
import { buildFrontierClaudeEnv, createEmptyStats } from "./strategies.ts";
import {
  expectEqual,
  expectMatch,
  expectOk,
  expectRejects,
  expectThrows,
} from "./test-harness-assert.ts";
import { getTaskEntry, loadTaskAndSolution } from "./test-harness-core.ts";
import type { CorpusManifest } from "./types.ts";
import { executeToolCall, resolveWorkspacePath } from "./worker-edit.ts";
import { materializeFiles } from "./workspace-bundle.ts";
import { createTaskWorktree, verifyHoldoutIsolation } from "./worktree.ts";

async function testRenamedHoldoutHashAndFailClosed(
  manifest: CorpusManifest,
): Promise<void> {
  const sample = getTaskEntry(manifest, "holdout-te-01-ts-ring-buffer");
  const { task, solutionFiles } = await loadTaskAndSolution(sample);
  const holdoutSolutionsDir = join(BENCH_ROOT, "holdout-solutions");
  const wt = await createTaskWorktree({
    workspaceFiles: task.workspaceFiles,
    taskId: sample.id,
    armId: "renamed-hash",
  });
  try {
    const firstContent = Object.values(solutionFiles)[0] ?? "";
    expectOk(firstContent.length > 0, "expected holdout solution content");
    await writeFile(
      join(wt.workDir, "src", "disguised_copy.ts"),
      firstContent,
      "utf8",
    );
    const renamedCheck = await verifyHoldoutIsolation({
      workDir: wt.workDir,
      holdoutSolutionsDir,
      taskId: sample.id,
    });
    expectEqual(renamedCheck.ok, false);
    expectMatch(
      renamedCheck.reason ?? "",
      /^holdout-solution-hash-present-in-base-workspace:/,
    );
    const missingCheck = await verifyHoldoutIsolation({
      workDir: wt.workDir,
      holdoutSolutionsDir,
      taskId: "holdout-does-not-exist",
    });
    expectEqual(missingCheck.ok, false);
    expectMatch(missingCheck.reason ?? "", /^holdout-solution-unreadable:/);
  } finally {
    await wt.cleanup();
  }
}

async function testPostTestRuntimeMutation(
  manifest: CorpusManifest,
): Promise<void> {
  const entry = getTaskEntry(manifest, "dev-te-01-ts-lru-ttl");
  const { task, solutionFiles } = await loadTaskAndSolution(entry);
  const wt = await createTaskWorktree({
    workspaceFiles: task.workspaceFiles,
    taskId: entry.id,
    armId: "post-test-mut",
  });
  try {
    await materializeFiles(wt.workDir, solutionFiles);
    const target = join(wt.workDir, task.allowedPaths[0] ?? "");
    const mutatingHeader =
      'import { writeFileSync } from "node:fs";\nwriteFileSync("RUNTIME_ESCAPE.txt", "mutated");\n';
    await writeFile(
      target,
      mutatingHeader + (await readFile(target, "utf8")),
      "utf8",
    );
    const ev = await evaluateWorkspace({
      task,
      candidateDir: wt.workDir,
      isolatedHomeDir: wt.isolatedHomeDir,
      gitDiff: await wt.inspectGitDiff(),
    });
    expectEqual(ev.testsOk, true);
    expectEqual(ev.verifiedPass, false);
    expectEqual(ev.scopeOk, false);
    expectEqual(ev.testIntegrityOk, false);
    expectOk(
      ev.failures.some((item) =>
        item.startsWith("test-integrity:post-test-mutation:RUNTIME_ESCAPE.txt"),
      ),
      "expected post-test mutation failure",
    );
  } finally {
    await wt.cleanup();
  }
}

async function testDanglingSymlinkRejection(
  manifest: CorpusManifest,
): Promise<void> {
  const entry = getTaskEntry(manifest, "dev-te-01-ts-lru-ttl");
  const { task } = await loadTaskAndSolution(entry);
  const wt = await createTaskWorktree({
    workspaceFiles: task.workspaceFiles,
    taskId: entry.id,
    armId: "dangling-link",
  });
  const outsideTarget = join(wt.tempRoot, "outside-dangling-target.txt");
  try {
    await symlink(outsideTarget, join(wt.workDir, "dangling.ts"));
    await expectRejects(
      () => resolveWorkspacePath(wt.workDir, "dangling.ts"),
      /worker-edit-alias/,
    );
    const stats = createEmptyStats();
    const res = await executeToolCall({
      name: "write_file",
      args: { path: "dangling.ts", content: "pwned" },
      workspaceDir: wt.workDir,
      testCommand: task.testCommand,
      stats,
    });
    expectEqual(res.ok, false);
    expectMatch(res.output, /worker-edit-alias/);
    await expectRejects(() => stat(outsideTarget), { code: "ENOENT" });
  } finally {
    await wt.cleanup();
  }
}

function testEnvSanitizationHardening(): void {
  const claudeEnv = buildFrontierClaudeEnv({
    PATH: "/usr/bin:/bin",
    HOME: "/Users/bench",
    USER: "bench",
    TERM: "xterm-256color",
    ANTHROPIC_API_KEY: "sk-ant-test-key",
    AWS_SECRET_ACCESS_KEY: "aws-secret",
    GITHUB_TOKEN: "ghp_secret",
    GH_TOKEN: "gho_secret",
    USEBEADS_API_KEY: "ub_secret",
    OMLX_API_KEY: "omlx_secret",
    OPENAI_API_KEY: "sk-openai-secret",
    CUSTOM_SECRET: "secret-val",
    LD_PRELOAD: "/tmp/evil.so",
  });
  expectEqual(claudeEnv["PATH"], "/usr/bin:/bin");
  expectEqual(claudeEnv["HOME"], "/Users/bench");
  expectEqual(claudeEnv["ANTHROPIC_API_KEY"], "sk-ant-test-key");
  for (const leaked of [
    "AWS_SECRET_ACCESS_KEY",
    "GITHUB_TOKEN",
    "GH_TOKEN",
    "USEBEADS_API_KEY",
    "OMLX_API_KEY",
    "OPENAI_API_KEY",
    "CUSTOM_SECRET",
    "LD_PRELOAD",
  ]) {
    expectEqual(claudeEnv[leaked], undefined);
  }
  expectThrows(
    () => buildSanitizedEnv("/tmp/iso-home", { extraEnv: { HOME: "/etc" } }),
    /forbidden-extra-env:HOME/,
  );
  expectThrows(
    () =>
      buildSanitizedEnv("/tmp/iso-home", {
        extraEnv: { LD_PRELOAD: "/evil.so" },
      }),
    /forbidden-extra-env:LD_PRELOAD/,
  );
}

async function testConcurrencyValidation(): Promise<void> {
  for (const bad of ["0", "-2", "1.5", "abc", "NaN", "Infinity"]) {
    expectThrows(
      () =>
        parsePositiveIntFlag(
          { concurrency: bad },
          { key: "concurrency", fallback: 2 },
        ),
      /Invalid --concurrency/,
    );
  }
  expectThrows(
    () =>
      parsePositiveIntFlag(
        { concurrency: true },
        { key: "concurrency", fallback: 2 },
      ),
    /Invalid --concurrency/,
  );
  expectEqual(
    parsePositiveIntFlag(
      { concurrency: "3" },
      { key: "concurrency", fallback: 2 },
    ),
    3,
  );
  for (const badNum of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    await expectRejects(
      () =>
        runPool([1], { concurrency: badNum, fn: (x) => Promise.resolve(x) }),
      /invalid-concurrency/,
    );
  }
}

async function testResumeManifestValidation(): Promise<void> {
  const tmpOut = await mkdtemp(join(tmpdir(), "cloving-resume-test-"));
  try {
    await executeBenchmarkRun({
      armId: "noop",
      split: "dev",
      taskIds: ["dev-te-01-ts-lru-ttl"],
      seed: 42,
      temperature: 0,
      concurrency: 1,
      outDir: tmpOut,
      quiet: true,
    });
    const resumed = await executeBenchmarkRun({
      armId: "noop",
      split: "dev",
      taskIds: ["dev-te-01-ts-lru-ttl"],
      seed: 42,
      temperature: 0,
      concurrency: 1,
      outDir: tmpOut,
      resume: true,
      quiet: true,
    });
    expectEqual(resumed.records.length, 1);
    await expectRejects(
      () =>
        executeBenchmarkRun({
          armId: "noop",
          split: "dev",
          taskIds: ["dev-te-01-ts-lru-ttl"],
          seed: 99,
          temperature: 0,
          concurrency: 1,
          outDir: tmpOut,
          resume: true,
          quiet: true,
        }),
      /resume-manifest-mismatch:sampling\.seed/,
    );
  } finally {
    await rm(tmpOut, { recursive: true, force: true });
  }
}

export async function testSecurityAndValidationGuards(
  manifest: CorpusManifest,
): Promise<void> {
  await testRenamedHoldoutHashAndFailClosed(manifest);
  await testPostTestRuntimeMutation(manifest);
  await testDanglingSymlinkRejection(manifest);
  testEnvSanitizationHardening();
  await testConcurrencyValidation();
  await testResumeManifestValidation();
}
