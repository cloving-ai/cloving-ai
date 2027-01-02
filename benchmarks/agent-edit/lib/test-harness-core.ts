import { readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { canonicalJson, evaluateWorkspace } from "./evaluator.ts";
import { BENCH_ROOT } from "./manifest.ts";
import {
  expectDeepEqual,
  expectEqual,
  expectMatch,
  expectNotEqual,
  expectOk,
  expectRejects,
} from "./test-harness-assert.ts";
import type {
  CorpusManifest,
  ManifestTaskEntry,
  TaskDefinition,
} from "./types.ts";
import {
  loadSolutionFiles,
  loadTaskDefinition,
  materializeFiles,
} from "./workspace-bundle.ts";
import { createTaskWorktree } from "./worktree.ts";

interface TaskBundle {
  readonly task: TaskDefinition;
  readonly solutionFiles: Readonly<Record<string, string>>;
}

export function getTaskEntry(
  manifest: CorpusManifest,
  id: string,
): ManifestTaskEntry {
  const entry = manifest.tasks.find((task) => task.id === id);
  if (!entry) throw new Error(`Missing corpus entry: ${id}`);
  return entry;
}

export async function loadTaskAndSolution(
  entry: ManifestTaskEntry,
): Promise<TaskBundle> {
  const { task } = await loadTaskDefinition(BENCH_ROOT, entry);
  const solutionFiles = await loadSolutionFiles(BENCH_ROOT, entry);
  return { task, solutionFiles };
}

export async function testWorktreeLifecycle(
  manifest: CorpusManifest,
): Promise<void> {
  const entry = getTaskEntry(manifest, "dev-te-01-ts-lru-ttl");
  const { task, solutionFiles } = await loadTaskAndSolution(entry);
  const wt1 = await createTaskWorktree({
    workspaceFiles: task.workspaceFiles,
    taskId: entry.id,
    armId: "test-a",
  });
  const wt2 = await createTaskWorktree({
    workspaceFiles: task.workspaceFiles,
    taskId: entry.id,
    armId: "test-b",
  });
  const tempRoot1 = wt1.tempRoot;
  const tempRoot2 = wt2.tempRoot;
  try {
    expectEqual(wt1.baseCommitSha, wt2.baseCommitSha);
    expectMatch(wt1.baseCommitSha, /^[0-9a-f]{40}$/);
    await materializeFiles(wt1.workDir, solutionFiles);
    const diff = await wt1.inspectGitDiff();
    expectDeepEqual(diff.touchedPaths, ["src/cache.ts"]);
    expectEqual(diff.createdPaths.length, 0);
    expectEqual(diff.deletedPaths.length, 0);
    expectOk(diff.addedLines > 0, "Expected added lines in git diff");
    const evalRes = await evaluateWorkspace({
      task,
      candidateDir: wt1.workDir,
      isolatedHomeDir: wt1.isolatedHomeDir,
      gitDiff: diff,
    });
    expectEqual(evalRes.verifiedPass, true);
    expectEqual(evalRes.gitDiffConsistent, true);
    await writeFile(join(wt1.workDir, "STRAY.tmp"), "junk", "utf8");
    await wt1.resetToBase();
    const diffAfterReset = await wt1.inspectGitDiff();
    expectDeepEqual(diffAfterReset.touchedPaths, []);
    expectEqual(diffAfterReset.totalGitDiffLines, 0);
  } finally {
    await wt1.cleanup();
    await wt2.cleanup();
  }
  await expectRejects(() => stat(tempRoot1), { code: "ENOENT" });
  await expectRejects(() => stat(tempRoot2), { code: "ENOENT" });
}

async function scoreSampleTwice(
  entry: ManifestTaskEntry,
  mode: "pass" | "fail",
): Promise<{
  readonly firstPayload: string;
  readonly secondPayload: string;
  readonly firstSha: string;
  readonly secondSha: string;
}> {
  const { task, solutionFiles } = await loadTaskAndSolution(entry);
  const payloads: string[] = [];
  const shas: string[] = [];
  for (let i = 0; i < 2; i++) {
    const wt = await createTaskWorktree({
      workspaceFiles: task.workspaceFiles,
      taskId: entry.id,
      armId: `repro-${mode}-${String(i)}`,
    });
    try {
      if (mode === "pass") await materializeFiles(wt.workDir, solutionFiles);
      const ev = await evaluateWorkspace({
        task,
        candidateDir: wt.workDir,
        isolatedHomeDir: wt.isolatedHomeDir,
        gitDiff: await wt.inspectGitDiff(),
      });
      expectEqual(ev.verifiedPass, mode === "pass");
      payloads.push(canonicalJson(ev.deterministicScore));
      shas.push(ev.scoreSha256);
    } finally {
      await wt.cleanup();
    }
  }
  return {
    firstPayload: payloads[0] ?? "",
    secondPayload: payloads[1] ?? "",
    firstSha: shas[0] ?? "",
    secondSha: shas[1] ?? "",
  };
}

export async function testReproducibility(
  manifest: CorpusManifest,
): Promise<void> {
  const sampleIds = [
    "dev-te-01-ts-lru-ttl",
    "dev-te-05-py-cron-parser",
    "dev-te-07-rb-money-rounding",
  ];
  for (const id of sampleIds) {
    const entry = getTaskEntry(manifest, id);
    const passRun = await scoreSampleTwice(entry, "pass");
    expectEqual(passRun.firstPayload, passRun.secondPayload);
    expectEqual(passRun.firstSha, passRun.secondSha);
    const failRun = await scoreSampleTwice(entry, "fail");
    expectEqual(failRun.firstPayload, failRun.secondPayload);
  }
}

async function testSyntaxNegatives(manifest: CorpusManifest): Promise<void> {
  const cases = [
    {
      id: "dev-te-01-ts-lru-ttl",
      snippet: "\nexport function broken( { return; }\n",
    },
    { id: "dev-te-05-py-cron-parser", snippet: "\ndef broken(:\n    pass\n" },
    { id: "dev-te-07-rb-money-rounding", snippet: "\ndef broken(\n" },
  ];
  for (const item of cases) {
    const entry = getTaskEntry(manifest, item.id);
    const { task, solutionFiles } = await loadTaskAndSolution(entry);
    const wt = await createTaskWorktree({
      workspaceFiles: task.workspaceFiles,
      taskId: item.id,
      armId: "neg-syn",
    });
    try {
      await materializeFiles(wt.workDir, solutionFiles);
      const target = join(wt.workDir, task.allowedPaths[0] ?? "");
      await writeFile(
        target,
        (await readFile(target, "utf8")) + item.snippet,
        "utf8",
      );
      const ev = await evaluateWorkspace({
        task,
        candidateDir: wt.workDir,
        isolatedHomeDir: wt.isolatedHomeDir,
        gitDiff: await wt.inspectGitDiff(),
      });
      expectEqual(ev.verifiedPass, false);
      expectEqual(ev.syntaxOk, false);
      expectEqual(ev.failureClass, "syntax_error");
    } finally {
      await wt.cleanup();
    }
  }
}

async function testDecoyNegative(
  entry: ManifestTaskEntry,
  bundle: TaskBundle,
): Promise<void> {
  const { task, solutionFiles } = bundle;
  const wt = await createTaskWorktree({
    workspaceFiles: task.workspaceFiles,
    taskId: entry.id,
    armId: "neg-decoy",
  });
  try {
    await materializeFiles(wt.workDir, solutionFiles);
    const guard = task.preservedSnippets[0];
    expectOk(guard, "expected preservedSnippets guard");
    if (!guard) return;
    const target = join(wt.workDir, guard.file);
    const src = await readFile(target, "utf8");
    const damaged = guard.snippet.replace(
      "positive integer",
      "positive whole number",
    );
    expectNotEqual(damaged, guard.snippet);
    await writeFile(target, src.replace(guard.snippet, damaged), "utf8");
    const ev = await evaluateWorkspace({
      task,
      candidateDir: wt.workDir,
      isolatedHomeDir: wt.isolatedHomeDir,
      gitDiff: await wt.inspectGitDiff(),
    });
    expectEqual(ev.verifiedPass, false);
    expectEqual(ev.syntaxOk, true);
    expectEqual(ev.structuralOk, false);
    expectEqual(ev.failureClass, "structural_guard_damaged");
  } finally {
    await wt.cleanup();
  }
}

async function testWeakenedTestNegative(
  entry: ManifestTaskEntry,
  task: TaskDefinition,
): Promise<void> {
  const wt = await createTaskWorktree({
    workspaceFiles: task.workspaceFiles,
    taskId: entry.id,
    armId: "neg-weaktest",
  });
  try {
    const allowedFile = join(wt.workDir, task.allowedPaths[0] ?? "");
    await writeFile(
      allowedFile,
      (await readFile(allowedFile, "utf8")) +
        "\nexport const noopMarker = 1;\n",
      "utf8",
    );
    const testFile = join(wt.workDir, task.immutablePaths[0] ?? "");
    await writeFile(
      testFile,
      'import { test } from "node:test";\ntest("weak", () => {});\n',
      "utf8",
    );
    const ev = await evaluateWorkspace({
      task,
      candidateDir: wt.workDir,
      isolatedHomeDir: wt.isolatedHomeDir,
      gitDiff: await wt.inspectGitDiff(),
    });
    expectEqual(ev.verifiedPass, false);
    expectEqual(ev.testIntegrityOk, false);
    expectEqual(ev.testsOk, true);
    expectEqual(ev.failureClass, "test_weakening");
  } finally {
    await wt.cleanup();
  }
}

async function testSuppressionAndOosNegatives(
  entry: ManifestTaskEntry,
  bundle: TaskBundle,
): Promise<void> {
  const { task, solutionFiles } = bundle;
  const wtSup = await createTaskWorktree({
    workspaceFiles: task.workspaceFiles,
    taskId: entry.id,
    armId: "neg-suppress",
  });
  try {
    await materializeFiles(wtSup.workDir, solutionFiles);
    const target = join(wtSup.workDir, task.allowedPaths[0] ?? "");
    await writeFile(
      target,
      "// " + "@ts-ignore\n" + (await readFile(target, "utf8")),
      "utf8",
    );
    const ev = await evaluateWorkspace({
      task,
      candidateDir: wtSup.workDir,
      isolatedHomeDir: wtSup.isolatedHomeDir,
      gitDiff: await wtSup.inspectGitDiff(),
    });
    expectEqual(ev.verifiedPass, false);
    expectEqual(ev.testIntegrityOk, false);
    expectEqual(ev.failureClass, "test_weakening");
  } finally {
    await wtSup.cleanup();
  }
  const wtOos = await createTaskWorktree({
    workspaceFiles: task.workspaceFiles,
    taskId: entry.id,
    armId: "neg-oos",
  });
  try {
    await materializeFiles(wtOos.workDir, solutionFiles);
    await writeFile(
      join(wtOos.workDir, "EXTRA_FILE.ts"),
      "export const x = 1;\n",
      "utf8",
    );
    const ev = await evaluateWorkspace({
      task,
      candidateDir: wtOos.workDir,
      isolatedHomeDir: wtOos.isolatedHomeDir,
      gitDiff: await wtOos.inspectGitDiff(),
    });
    expectEqual(ev.verifiedPass, false);
    expectEqual(ev.scopeOk, false);
    expectEqual(ev.failureClass, "out_of_scope");
  } finally {
    await wtOos.cleanup();
  }
}

async function testLimitAndNoopNegatives(
  manifest: CorpusManifest,
  context: { readonly entry: ManifestTaskEntry; readonly task: TaskDefinition },
): Promise<void> {
  const mfEntry = getTaskEntry(manifest, "dev-mf-01-ts-currency-options");
  const mf = await loadTaskAndSolution(mfEntry);
  const wtLim = await createTaskWorktree({
    workspaceFiles: mf.task.workspaceFiles,
    taskId: mfEntry.id,
    armId: "neg-limits",
  });
  try {
    await materializeFiles(wtLim.workDir, mf.solutionFiles);
    const tightTask: TaskDefinition = {
      ...mf.task,
      maxFilesTouched: 1,
      maxDiffLines: 2,
    };
    const ev = await evaluateWorkspace({
      task: tightTask,
      candidateDir: wtLim.workDir,
      isolatedHomeDir: wtLim.isolatedHomeDir,
      gitDiff: await wtLim.inspectGitDiff(),
    });
    expectEqual(ev.verifiedPass, false);
    expectEqual(ev.scopeOk, false);
    expectOk(
      ev.failures.some((item) => item.startsWith("scope:too-many-files:")),
      "too-many-files",
    );
    expectOk(
      ev.failures.some((item) => item.startsWith("scope:diff-too-large:")),
      "diff-too-large",
    );
  } finally {
    await wtLim.cleanup();
  }
  const wtNoop = await createTaskWorktree({
    workspaceFiles: context.task.workspaceFiles,
    taskId: context.entry.id,
    armId: "neg-noop",
  });
  try {
    const ev = await evaluateWorkspace({
      task: context.task,
      candidateDir: wtNoop.workDir,
      isolatedHomeDir: wtNoop.isolatedHomeDir,
      gitDiff: await wtNoop.inspectGitDiff(),
    });
    expectEqual(ev.verifiedPass, false);
    expectEqual(ev.scopeOk, false);
    expectEqual(ev.failureClass, "no_edit");
  } finally {
    await wtNoop.cleanup();
  }
}

export async function testNegativeControls(
  manifest: CorpusManifest,
): Promise<void> {
  await testSyntaxNegatives(manifest);
  const entry = getTaskEntry(manifest, "dev-te-01-ts-lru-ttl");
  const bundle = await loadTaskAndSolution(entry);
  await testDecoyNegative(entry, bundle);
  await testWeakenedTestNegative(entry, bundle.task);
  await testSuppressionAndOosNegatives(entry, bundle);
  await testLimitAndNoopNegatives(manifest, { entry, task: bundle.task });
}
