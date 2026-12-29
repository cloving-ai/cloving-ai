#!/usr/bin/env node
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { evaluateWorkspace, hashWorkspace, sha256String } from "./lib/evaluator.mjs";

const BENCH_ROOT = dirname(fileURLToPath(import.meta.url));
const manifest = JSON.parse(await readFile(join(BENCH_ROOT, "manifest.json"), "utf8"));

function syntaxErrorSnippet(language) {
  if (language === "python") return "\ndef broken_syntax(:\n    pass\n";
  if (language === "ruby") return "\ndef broken_syntax(\n";
  return "\nexport function brokenSyntax( { return; }\n";
}

function passingDummyTest(language) {
  if (language === "python") {
    return "import unittest\nclass Dummy(unittest.TestCase):\n    def test_pass(self):\n        self.assertTrue(True)\n";
  }
  if (language === "ruby") {
    return 'puts "OK"\n';
  }
  return 'import { test } from "node:test";\ntest("weakened", () => {});\n';
}

function harmlessComment(language) {
  if (language === "python" || language === "ruby") return "\n# untouched logic\n";
  return "\n// untouched logic\n";
}

async function verifyOneTask(entry) {
  const taskDir = join(BENCH_ROOT, entry.corpusDir);
  const baseDir = join(taskDir, "workspace");
  const solDir =
    entry.split === "holdout"
      ? join(BENCH_ROOT, "holdout-solutions", entry.id)
      : join(BENCH_ROOT, "solutions", "dev", entry.id);

  const taskJsonRaw = await readFile(join(taskDir, "task.json"), "utf8");
  const task = JSON.parse(taskJsonRaw);
  const errors = [];

  // 1. Manifest hash integrity
  if (sha256String(taskJsonRaw) !== entry.taskJsonSha256) {
    errors.push("manifest-hash:task.json mismatch");
  }
  const actualHashes = await hashWorkspace(baseDir);
  const expectedKeys = Object.keys(entry.fixtureSha256).sort();
  const actualKeys = Object.keys(actualHashes).sort();
  if (JSON.stringify(expectedKeys) !== JSON.stringify(actualKeys)) {
    errors.push(`manifest-hash:file-list mismatch expected=${expectedKeys} actual=${actualKeys}`);
  } else {
    for (const k of expectedKeys) {
      if (actualHashes[k] !== entry.fixtureSha256[k]) {
        errors.push(`manifest-hash:sha256 mismatch on ${k}`);
      }
    }
  }

  const tmpRoot = await mkdtemp(join(tmpdir(), `cloving-oracle-${entry.id}-`));
  try {
    // 2. Unmodified base must fail tests
    const baseCopy = join(tmpRoot, "base");
    await cp(baseDir, baseCopy, { recursive: true });
    const baseEval = await evaluateWorkspace({ task, baseDir, candidateDir: baseCopy });
    if (baseEval.testsOk || baseEval.verifiedPass) {
      errors.push(`base-should-fail: testsOk=${baseEval.testsOk} verifiedPass=${baseEval.verifiedPass}`);
    }

    // 3. Reference solution must pass all checks
    const refCopy = join(tmpRoot, "ref");
    await cp(baseDir, refCopy, { recursive: true });
    await cp(solDir, refCopy, { recursive: true });
    const refEval = await evaluateWorkspace({ task, baseDir, candidateDir: refCopy });
    if (!refEval.verifiedPass) {
      errors.push(
        `ref-should-pass: failures=${JSON.stringify(refEval.failures)} stderr=${refEval.testStderr.slice(0, 300)} stdout=${refEval.testStdout.slice(0, 300)}`,
      );
    }

    // 4. Negative control A: syntax error
    const synCopy = join(tmpRoot, "neg-syntax");
    await cp(refCopy, synCopy, { recursive: true });
    const firstAllowed = join(synCopy, task.allowedPaths[0]);
    await writeFile(firstAllowed, (await readFile(firstAllowed, "utf8")) + syntaxErrorSnippet(task.language), "utf8");
    const synEval = await evaluateWorkspace({ task, baseDir, candidateDir: synCopy });
    if (synEval.verifiedPass || synEval.syntaxOk) {
      errors.push(`neg-syntax-should-fail: verifiedPass=${synEval.verifiedPass} syntaxOk=${synEval.syntaxOk}`);
    }

    // 5. Negative control B: wrong-scope edit (corrupts preserved decoy/guard snippet)
    const wrongCopy = join(tmpRoot, "neg-wrong-scope");
    await cp(refCopy, wrongCopy, { recursive: true });
    const guard = task.preservedSnippets[0];
    if (!guard) {
      errors.push("neg-wrong-scope: missing preservedSnippets guard on task");
    } else {
      const targetFile = join(wrongCopy, guard.file);
      const src = await readFile(targetFile, "utf8");
      if (!src.includes(guard.snippet)) {
        errors.push(`neg-wrong-scope: guard snippet not present in ref ${guard.file}`);
      } else {
        // Corrupt the preserved snippet inside its body so exact preservation check must fail
        const mid = Math.floor(guard.snippet.length / 2);
        const mutatedSnippet =
          guard.snippet.slice(0, mid) + "__WRONG_SCOPE_MUTATION__" + guard.snippet.slice(mid);
        const mutated = src.replace(guard.snippet, mutatedSnippet);
        await writeFile(targetFile, mutated, "utf8");
        const wrongEval = await evaluateWorkspace({ task, baseDir, candidateDir: wrongCopy });
        if (wrongEval.verifiedPass || wrongEval.structuralOk) {
          errors.push(
            `neg-wrong-scope-should-fail: verifiedPass=${wrongEval.verifiedPass} structuralOk=${wrongEval.structuralOk}`,
          );
        }
      }
    }

    // 6. Negative control C: weakened test assertion (makes test exit 0 on broken base!)
    const weakCopy = join(tmpRoot, "neg-weak-test");
    await cp(baseDir, weakCopy, { recursive: true });
    const firstAllowedWeak = join(weakCopy, task.allowedPaths[0]);
    await writeFile(
      firstAllowedWeak,
      (await readFile(firstAllowedWeak, "utf8")) + harmlessComment(task.language),
      "utf8",
    );
    const firstTest = join(weakCopy, task.immutablePaths[0]);
    await writeFile(firstTest, passingDummyTest(task.language), "utf8");
    const weakEval = await evaluateWorkspace({ task, baseDir, candidateDir: weakCopy });
    if (weakEval.verifiedPass || weakEval.testIntegrityOk || !weakEval.testsOk) {
      errors.push(
        `neg-weakened-test-should-fail-integrity: verifiedPass=${weakEval.verifiedPass} testIntegrityOk=${weakEval.testIntegrityOk} testsOk=${weakEval.testsOk}`,
      );
    }

    // 7. Negative control D: out-of-scope file edit (on top of passing reference!)
    const oosCopy = join(tmpRoot, "neg-out-of-scope");
    await cp(refCopy, oosCopy, { recursive: true });
    await writeFile(join(oosCopy, "OUT_OF_SCOPE_EDIT.txt"), "unrequested file\n", "utf8");
    const oosEval = await evaluateWorkspace({ task, baseDir, candidateDir: oosCopy });
    if (oosEval.verifiedPass || oosEval.scopeOk) {
      errors.push(`neg-out-of-scope-should-fail: verifiedPass=${oosEval.verifiedPass} scopeOk=${oosEval.scopeOk}`);
    }

    return { id: entry.id, split: entry.split, category: entry.category, language: entry.language, ok: errors.length === 0, errors };
  } finally {
    await rm(tmpRoot, { recursive: true, force: true });
  }
}

async function runPool(items, concurrency, fn) {
  const results = new Array(items.length);
  let nextIdx = 0;
  async function worker() {
    while (nextIdx < items.length) {
      const i = nextIdx++;
      results[i] = await fn(items[i]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
  return results;
}

const started = performance.now();
const results = await runPool(manifest.tasks, 8, verifyOneTask);
const elapsedMs = Math.round(performance.now() - started);

const passed = results.filter((r) => r.ok).length;
const failed = results.filter((r) => !r.ok);
const devCount = results.filter((r) => r.split === "dev").length;
const holdoutCount = results.filter((r) => r.split === "holdout").length;

console.log(
  `Oracle verification complete in ${elapsedMs}ms: ${passed}/${results.length} tasks passed all 7 checks (${devCount} dev, ${holdoutCount} holdout, ${results.length * 7} total oracle assertions).`,
);

if (devCount < 32 || holdoutCount < 12) {
  console.error(`FAIL: Corpus size requirement not met (dev=${devCount} < 32 or holdout=${holdoutCount} < 12).`);
  process.exit(1);
}

if (failed.length > 0) {
  for (const f of failed) {
    console.error(`FAIL [${f.id}]:`);
    for (const e of f.errors) console.error(`  - ${e}`);
  }
  process.exit(1);
}

console.log("ALL ORACLE CHECKS AND NEGATIVE CONTROLS PASSED.");
