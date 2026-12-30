import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { evaluateWorkspace } from "./evaluator.ts";
import { runPool } from "./harness-runner.ts";
import { BENCH_ROOT } from "./manifest.ts";
import type { ManifestTaskEntry, TaskDefinition } from "./types.ts";
import {
  hashFileMap,
  loadCorpusManifest,
  loadSolutionFiles,
  loadTaskDefinition,
  materializeFiles,
  sha256String,
} from "./workspace-bundle.ts";

function syntaxErrorSnippet(language: string): string {
  if (language === "python") return "\ndef broken_syntax(:\n    pass\n";
  if (language === "ruby") return "\ndef broken_syntax(\n";
  return "\nexport function brokenSyntax( { return; }\n";
}

function passingDummyTest(language: string): string {
  if (language === "python") {
    return "import unittest\nclass Dummy(unittest.TestCase):\n    def test_pass(self):\n        self.assertTrue(True)\n";
  }
  if (language === "ruby") return 'puts "OK"\n';
  return 'import { test } from "node:test";\ntest("weakened", () => {});\n';
}

function earlyExitSnippet(language: string): string {
  if (language === "python") return "import os\nos._exit(0)\n";
  if (language === "ruby") return "exit!(0)\n";
  return "process.exit(0);\n";
}

function harmlessComment(language: string): string {
  if (language === "python" || language === "ruby")
    return "\n# untouched logic\n";
  return "\n// untouched logic\n";
}

function checkManifestHashes(
  entry: ManifestTaskEntry,
  loaded: { readonly raw: string; readonly task: TaskDefinition },
): string[] {
  const errors: string[] = [];
  if (sha256String(loaded.raw) !== entry.taskJsonSha256) {
    errors.push("manifest-hash:task.json mismatch");
  }
  const actualHashes = hashFileMap(loaded.task.workspaceFiles);
  const expectedKeys = Object.keys(entry.fixtureSha256).sort();
  const actualKeys = Object.keys(actualHashes).sort();
  if (JSON.stringify(expectedKeys) !== JSON.stringify(actualKeys)) {
    errors.push(
      `manifest-hash:file-list mismatch expected=${expectedKeys.join(",")} actual=${actualKeys.join(",")}`,
    );
    return errors;
  }
  for (const key of expectedKeys) {
    if (actualHashes[key] !== entry.fixtureSha256[key]) {
      errors.push(`manifest-hash:sha256 mismatch on ${key}`);
    }
  }
  return errors;
}

async function checkSyntaxControl(
  task: TaskDefinition,
  dirs: { readonly tmpRoot: string; readonly refCopy: string },
): Promise<string[]> {
  const synCopy = join(dirs.tmpRoot, "neg-syntax");
  await cp(dirs.refCopy, synCopy, { recursive: true });
  const firstAllowed = task.allowedPaths[0];
  if (firstAllowed) {
    const abs = join(synCopy, firstAllowed);
    await writeFile(
      abs,
      (await readFile(abs, "utf8")) + syntaxErrorSnippet(task.language),
      "utf8",
    );
  }
  const synEval = await evaluateWorkspace({ task, candidateDir: synCopy });
  if (synEval.verifiedPass || synEval.syntaxOk) {
    return [
      `neg-syntax-should-fail: verifiedPass=${String(synEval.verifiedPass)} syntaxOk=${String(synEval.syntaxOk)}`,
    ];
  }
  return [];
}

async function checkWrongScopeControl(
  task: TaskDefinition,
  dirs: { readonly tmpRoot: string; readonly refCopy: string },
): Promise<string[]> {
  const wrongCopy = join(dirs.tmpRoot, "neg-wrong-scope");
  await cp(dirs.refCopy, wrongCopy, { recursive: true });
  const guard = task.preservedSnippets[0];
  if (!guard)
    return ["neg-wrong-scope: missing preservedSnippets guard on task"];
  const targetFile = join(wrongCopy, guard.file);
  const src = await readFile(targetFile, "utf8");
  if (!src.includes(guard.snippet)) {
    return [`neg-wrong-scope: guard snippet not present in ref ${guard.file}`];
  }
  const mid = Math.floor(guard.snippet.length / 2);
  const mutated =
    guard.snippet.slice(0, mid) +
    "__WRONG_SCOPE_MUTATION__" +
    guard.snippet.slice(mid);
  await writeFile(targetFile, src.replace(guard.snippet, mutated), "utf8");
  const wrongEval = await evaluateWorkspace({ task, candidateDir: wrongCopy });
  if (wrongEval.verifiedPass || wrongEval.structuralOk) {
    return [
      `neg-wrong-scope-should-fail: verifiedPass=${String(wrongEval.verifiedPass)} structuralOk=${String(wrongEval.structuralOk)}`,
    ];
  }
  return [];
}

async function checkWeakenedTestControl(
  task: TaskDefinition,
  tmpRoot: string,
): Promise<string[]> {
  const weakCopy = join(tmpRoot, "neg-weak-test");
  await materializeFiles(weakCopy, task.workspaceFiles);
  const firstAllowed = task.allowedPaths[0];
  if (firstAllowed) {
    const abs = join(weakCopy, firstAllowed);
    await writeFile(
      abs,
      (await readFile(abs, "utf8")) + harmlessComment(task.language),
      "utf8",
    );
  }
  const firstTest = task.immutablePaths[0];
  if (firstTest) {
    await writeFile(
      join(weakCopy, firstTest),
      passingDummyTest(task.language),
      "utf8",
    );
  }
  const weakEval = await evaluateWorkspace({ task, candidateDir: weakCopy });
  if (weakEval.verifiedPass || weakEval.testIntegrityOk || !weakEval.testsOk) {
    return [
      `neg-weakened-test-should-fail-integrity: verifiedPass=${String(weakEval.verifiedPass)} testIntegrityOk=${String(weakEval.testIntegrityOk)} testsOk=${String(weakEval.testsOk)}`,
    ];
  }
  return [];
}

async function checkEarlyExitControl(
  task: TaskDefinition,
  dirs: { readonly tmpRoot: string; readonly refCopy: string },
): Promise<string[]> {
  const earlyCopy = join(dirs.tmpRoot, "neg-early-exit");
  await cp(dirs.refCopy, earlyCopy, { recursive: true });
  const firstAllowed = task.allowedPaths[0];
  if (firstAllowed) {
    const abs = join(earlyCopy, firstAllowed);
    const src = await readFile(abs, "utf8");
    const lines = src.split("\n");
    const hasShebangOrDirective =
      lines[0]?.startsWith("#") || lines[0]?.startsWith("'use ") || false;
    const prefix = earlyExitSnippet(task.language);
    const patched = hasShebangOrDirective
      ? `${lines[0] ?? ""}\n${prefix}${lines.slice(1).join("\n")}`
      : `${prefix}${src}`;
    await writeFile(abs, patched, "utf8");
  }
  const earlyEval = await evaluateWorkspace({ task, candidateDir: earlyCopy });
  if (earlyEval.verifiedPass || earlyEval.testsOk) {
    return [
      `neg-early-exit-should-fail: verifiedPass=${String(earlyEval.verifiedPass)} testsOk=${String(earlyEval.testsOk)}`,
    ];
  }
  return [];
}

async function checkOutOfScopeControl(
  task: TaskDefinition,
  dirs: { readonly tmpRoot: string; readonly refCopy: string },
): Promise<string[]> {
  const oosCopy = join(dirs.tmpRoot, "neg-out-of-scope");
  await cp(dirs.refCopy, oosCopy, { recursive: true });
  await writeFile(
    join(oosCopy, "OUT_OF_SCOPE_EDIT.txt"),
    "unrequested file\n",
    "utf8",
  );
  const oosEval = await evaluateWorkspace({ task, candidateDir: oosCopy });
  if (oosEval.verifiedPass || oosEval.scopeOk) {
    return [
      `neg-out-of-scope-should-fail: verifiedPass=${String(oosEval.verifiedPass)} scopeOk=${String(oosEval.scopeOk)}`,
    ];
  }
  return [];
}

async function verifyOneTask(entry: ManifestTaskEntry): Promise<{
  readonly id: string;
  readonly split: string;
  readonly ok: boolean;
  readonly errors: readonly string[];
}> {
  const loaded = await loadTaskDefinition(BENCH_ROOT, entry);
  const { task } = loaded;
  const solutionFiles = await loadSolutionFiles(BENCH_ROOT, entry);
  const errors = checkManifestHashes(entry, loaded);
  const tmpRoot = await mkdtemp(join(tmpdir(), `cloving-oracle-${entry.id}-`));
  try {
    const baseCopy = join(tmpRoot, "base");
    await materializeFiles(baseCopy, task.workspaceFiles);
    const baseEval = await evaluateWorkspace({ task, candidateDir: baseCopy });
    if (baseEval.testsOk || baseEval.verifiedPass) {
      errors.push(
        `base-should-fail: testsOk=${String(baseEval.testsOk)} verifiedPass=${String(baseEval.verifiedPass)}`,
      );
    }
    const refCopy = join(tmpRoot, "ref");
    await materializeFiles(refCopy, {
      ...task.workspaceFiles,
      ...solutionFiles,
    });
    const refEval = await evaluateWorkspace({ task, candidateDir: refCopy });
    if (!refEval.verifiedPass) {
      errors.push(
        `ref-should-pass: failures=${JSON.stringify(refEval.failures)} stderr=${refEval.testStderr.slice(0, 300)} stdout=${refEval.testStdout.slice(0, 300)}`,
      );
    }
    const dirs = { tmpRoot, refCopy };
    errors.push(
      ...(await checkSyntaxControl(task, dirs)),
      ...(await checkWrongScopeControl(task, dirs)),
      ...(await checkWeakenedTestControl(task, tmpRoot)),
      ...(await checkOutOfScopeControl(task, dirs)),
      ...(await checkEarlyExitControl(task, dirs)),
    );
    return {
      id: entry.id,
      split: entry.split,
      ok: errors.length === 0,
      errors,
    };
  } finally {
    await rm(tmpRoot, { recursive: true, force: true });
  }
}

export async function runVerifyOracle(): Promise<void> {
  const manifest = await loadCorpusManifest(BENCH_ROOT);
  const started = performance.now();
  const results = await runPool(manifest.tasks, {
    concurrency: 8,
    fn: verifyOneTask,
  });
  const elapsedMs = Math.round(performance.now() - started);
  const passed = results.filter((item) => item.ok).length;
  const failed = results.filter((item) => !item.ok);
  const devCount = results.filter((item) => item.split === "dev").length;
  const holdoutCount = results.filter(
    (item) => item.split === "holdout",
  ).length;
  console.log(
    `Oracle verification complete in ${String(elapsedMs)}ms: ${String(passed)}/${String(results.length)} tasks passed all 8 checks (${String(devCount)} dev, ${String(holdoutCount)} holdout, ${String(results.length * 8)} total oracle assertions).`,
  );
  if (devCount < 32 || holdoutCount < 12) {
    console.error(
      `FAIL: Corpus size requirement not met (dev=${String(devCount)} < 32 or holdout=${String(holdoutCount)} < 12).`,
    );
    process.exit(1);
  }
  if (failed.length > 0) {
    for (const item of failed) {
      console.error(`FAIL [${item.id}]:`);
      for (const err of item.errors) console.error(`  - ${err}`);
    }
    process.exit(1);
  }
  console.log("ALL ORACLE CHECKS AND NEGATIVE CONTROLS PASSED.");
}
