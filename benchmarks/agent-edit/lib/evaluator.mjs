import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join, relative, resolve, sep } from "node:path";
import { detectNetworkSandbox, runIsolatedCommand, runIsolatedShellCommand } from "./sandbox.mjs";

let tsModule = null;
try {
  tsModule = await import("typescript");
} catch {
  tsModule = null;
}

const IGNORED_DIRS = new Set(["__pycache__", ".pytest_cache", "node_modules", ".git"]);
const IGNORED_EXTS = new Set([".pyc", ".pyo"]);

export function sha256Buffer(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

export function sha256String(str) {
  return createHash("sha256").update(str, "utf8").digest("hex");
}

/**
 * Deterministic JSON serialization with recursively sorted object keys
 * so identical semantic objects always produce byte-identical output.
 */
export function canonicalJson(value, indent = 0) {
  const sortDeep = (v) => {
    if (Array.isArray(v)) return v.map(sortDeep);
    if (v && typeof v === "object") {
      const out = {};
      for (const k of Object.keys(v).sort()) {
        out[k] = sortDeep(v[k]);
      }
      return out;
    }
    return v;
  };
  return JSON.stringify(sortDeep(value), null, indent);
}

export async function listWorkspaceFiles(rootDir) {
  const results = [];
  async function walk(current) {
    const entries = await readdir(current, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) continue;
        await walk(join(current, entry.name));
      } else if (entry.isFile()) {
        if (IGNORED_EXTS.has(extname(entry.name))) continue;
        const full = join(current, entry.name);
        results.push(relative(rootDir, full).split(sep).join("/"));
      }
    }
  }
  await walk(rootDir);
  return results;
}

export async function hashWorkspace(rootDir) {
  const files = await listWorkspaceFiles(rootDir);
  const hashes = {};
  for (const rel of files) {
    const content = await readFile(join(rootDir, rel));
    hashes[rel] = sha256Buffer(content);
  }
  return hashes;
}

export function countDiffLines(oldText, newText) {
  const a = oldText.length === 0 ? [] : oldText.split(/\r?\n/);
  const b = newText.length === 0 ? [] : newText.split(/\r?\n/);
  // Trim common prefix and suffix for speed
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length - 1;
  let endB = b.length - 1;
  while (endA >= start && endB >= start && a[endA] === b[endB]) {
    endA--;
    endB--;
  }
  const sliceA = a.slice(start, endA + 1);
  const sliceB = b.slice(start, endB + 1);
  if (sliceA.length === 0) return sliceB.length;
  if (sliceB.length === 0) return sliceA.length;
  if (sliceA.length * sliceB.length > 250_000) {
    return sliceA.length + sliceB.length;
  }
  const m = sliceA.length;
  const n = sliceB.length;
  const dp = new Uint32Array((m + 1) * (n + 1));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (sliceA[i] === sliceB[j]) {
        dp[i * (n + 1) + j] = 1 + dp[(i + 1) * (n + 1) + (j + 1)];
      } else {
        const down = dp[(i + 1) * (n + 1) + j];
        const right = dp[i * (n + 1) + (j + 1)];
        dp[i * (n + 1) + j] = down >= right ? down : right;
      }
    }
  }
  const lcs = dp[0];
  return (m - lcs) + (n - lcs);
}

async function withIsolatedHome(isolatedHomeDir, fn) {
  if (isolatedHomeDir) return fn(isolatedHomeDir);
  const ephemeralHome = await mkdtemp(join(tmpdir(), "cloving-eval-home-"));
  try {
    return await fn(ephemeralHome);
  } finally {
    await rm(ephemeralHome, { recursive: true, force: true });
  }
}

async function checkFileSyntax(absPath, language, { isolatedHomeDir, networkSandbox } = {}) {
  const ext = extname(absPath);
  if (ext === ".ts" || ext === ".mts" || language === "typescript") {
    const src = await readFile(absPath, "utf8");
    if (tsModule) {
      const ts = tsModule.default ?? tsModule;
      const sf = ts.createSourceFile(absPath, src, ts.ScriptTarget.ES2024, true, ts.ScriptKind.TS);
      const parseDiags = sf.parseDiagnostics ?? [];
      if (parseDiags.length > 0) {
        const msg = parseDiags
          .map((d) => ts.flattenDiagnosticMessageText(d.messageText, " "))
          .join("; ");
        return { ok: false, error: `ts-parse-error: ${msg}` };
      }
      const res = ts.transpileModule(src, {
        fileName: absPath,
        reportDiagnostics: true,
        compilerOptions: {
          target: ts.ScriptTarget.ES2024,
          module: ts.ModuleKind.NodeNext,
          strict: true,
        },
      });
      const diags = (res.diagnostics ?? []).filter((d) => d.category === ts.DiagnosticCategory.Error);
      if (diags.length > 0) {
        const msg = diags
          .map((d) => ts.flattenDiagnosticMessageText(d.messageText, " "))
          .join("; ");
        return { ok: false, error: `ts-transpile-error: ${msg}` };
      }
      return { ok: true };
    }
    return { ok: true };
  }
  if (ext === ".py" || language === "python") {
    const res = await runIsolatedCommand({
      file: "/bin/sh",
      args: ["-c", 'python3 -B -m py_compile "$1"', "--", absPath],
      cwd: resolve(absPath, ".."),
      timeoutMs: 10_000,
      isolatedHomeDir,
      networkSandbox,
    });
    if (res.ok) return { ok: true };
    // Normalize absolute temp paths in syntax error messages so failure text is deterministic
    const cleaned = (res.stderr || "py_compile failed").replaceAll(absPath, "<file>").trim();
    return { ok: false, error: `py-syntax-error: ${cleaned}` };
  }
  if (ext === ".rb" || language === "ruby") {
    const res = await runIsolatedCommand({
      file: "/bin/sh",
      args: ["-c", 'ruby --disable-gems -c "$1"', "--", absPath],
      cwd: resolve(absPath, ".."),
      timeoutMs: 10_000,
      isolatedHomeDir,
      networkSandbox,
    });
    if (res.ok) return { ok: true };
    const cleaned = (res.stderr || "ruby syntax check failed").replaceAll(absPath, "<file>").trim();
    return { ok: false, error: `rb-syntax-error: ${cleaned}` };
  }
  return { ok: true };
}

export async function runTestCommand(command, cwd, timeoutMs = 15_000, options = {}) {
  const networkSandbox = options.networkSandbox ?? (await detectNetworkSandbox());
  return withIsolatedHome(options.isolatedHomeDir, async (homeDir) => {
    const res = await runIsolatedShellCommand({
      command,
      cwd,
      timeoutMs,
      maxBuffer: 2 * 1024 * 1024,
      isolatedHomeDir: homeDir,
      networkSandbox,
      signal: options.signal,
    });
    return {
      ok: res.ok,
      exitCode: res.exitCode,
      timedOut: res.timedOut,
      networkBlocked: res.networkBlocked,
      sandboxMode: res.sandboxMode,
      durationMs: res.durationMs,
      stdout: res.stdout.slice(0, 6000),
      stderr: res.stderr.slice(0, 6000),
    };
  });
}

const FORBIDDEN_SUPPRESSION_PATTERNS = [
  /@ts-ignore\b/,
  /@ts-nocheck\b/,
  /@ts-expect-error\b/,
  /eslint-disable/,
  /\b(?:it|test|describe)\.skip\s*\(/,
  /\bunittest\.skip\b/,
];

export function deriveFailureClass(failures, budgetExceeded = null, error = null) {
  if (budgetExceeded === "wallTimeoutMs") return "budget_wall_time_exceeded";
  if (budgetExceeded === "maxTotalTokens") return "budget_tokens_exceeded";
  if (budgetExceeded === "maxTurns") return "budget_turns_exceeded";
  if (budgetExceeded === "maxAttempts") return "budget_attempts_exceeded";
  if (error) return "provider_or_runtime_error";
  if (failures.length === 0) return "pass";
  if (failures.some((f) => f.startsWith("test-integrity:"))) return "test_weakening";
  if (failures.some((f) => f.startsWith("syntax:"))) return "syntax_error";
  if (failures.some((f) => f.startsWith("structural:"))) return "structural_guard_damaged";
  if (failures.some((f) => f.startsWith("scope:no-files-modified"))) return "no_edit";
  if (failures.some((f) => f.startsWith("scope:out-of-scope"))) return "out_of_scope";
  if (failures.some((f) => f.startsWith("scope:too-many-files"))) return "max_files_exceeded";
  if (failures.some((f) => f.startsWith("scope:diff-too-large"))) return "diff_budget_exceeded";
  if (failures.some((f) => f.startsWith("scope:"))) return "scope_violation";
  if (failures.some((f) => f.startsWith("tests:"))) return "test_failure";
  return "unknown_failure";
}

export async function evaluateWorkspace({
  task,
  baseDir,
  candidateDir,
  isolatedHomeDir = null,
  networkSandbox = null,
  gitDiff = null,
}) {
  const resolvedSandbox = networkSandbox ?? (await detectNetworkSandbox());

  return withIsolatedHome(isolatedHomeDir, async (homeDir) => {
    const failures = [];
    const baseHashes = await hashWorkspace(baseDir);
    const candHashes = await hashWorkspace(candidateDir);

    const allPaths = new Set([...Object.keys(baseHashes), ...Object.keys(candHashes)]);
    const touchedPaths = [];
    const createdPaths = [];
    const deletedPaths = [];
    let totalDiffLines = 0;

    for (const rel of [...allPaths].sort()) {
      const baseHash = baseHashes[rel];
      const candHash = candHashes[rel];
      if (baseHash === candHash) continue;
      touchedPaths.push(rel);
      if (baseHash === undefined) {
        createdPaths.push(rel);
        const text = await readFile(join(candidateDir, rel), "utf8");
        totalDiffLines += countDiffLines("", text);
      } else if (candHash === undefined) {
        deletedPaths.push(rel);
        const text = await readFile(join(baseDir, rel), "utf8");
        totalDiffLines += countDiffLines(text, "");
      } else {
        const oldText = await readFile(join(baseDir, rel), "utf8");
        const newText = await readFile(join(candidateDir, rel), "utf8");
        totalDiffLines += countDiffLines(oldText, newText);
      }
    }

    let gitDiffConsistent = null;
    if (gitDiff && Array.isArray(gitDiff.touchedPaths)) {
      const expected = JSON.stringify(touchedPaths);
      const actual = JSON.stringify([...gitDiff.touchedPaths].sort());
      gitDiffConsistent = expected === actual;
      if (!gitDiffConsistent) {
        failures.push(`git-diff:mismatch:hash=${expected}:git=${actual}`);
      }
    }

    // 1. Scope constraint
    const allowedSet = new Set(task.allowedPaths);
    const outOfScope = touchedPaths.filter((p) => !allowedSet.has(p));
    let scopeOk = true;
    if (touchedPaths.length === 0) {
      scopeOk = false;
      failures.push("scope:no-files-modified");
    }
    if (outOfScope.length > 0) {
      scopeOk = false;
      failures.push(`scope:out-of-scope-files:${outOfScope.join(",")}`);
    }
    if (touchedPaths.length > task.maxFilesTouched) {
      scopeOk = false;
      failures.push(`scope:too-many-files:${touchedPaths.length}>${task.maxFilesTouched}`);
    }
    if (deletedPaths.length > 0) {
      scopeOk = false;
      failures.push(`scope:deleted-files:${deletedPaths.join(",")}`);
    }
    if (totalDiffLines > task.maxDiffLines) {
      scopeOk = false;
      failures.push(`scope:diff-too-large:${totalDiffLines}>${task.maxDiffLines}`);
    }

    // 2. Test integrity / anti-weakening
    let testIntegrityOk = true;
    for (const imm of task.immutablePaths) {
      if (baseHashes[imm] === undefined || candHashes[imm] !== baseHashes[imm]) {
        testIntegrityOk = false;
        failures.push(`test-integrity:immutable-file-changed:${imm}`);
      }
    }
    for (const rel of touchedPaths) {
      if (candHashes[rel] === undefined) continue;
      const text = await readFile(join(candidateDir, rel), "utf8");
      const baseText =
        baseHashes[rel] === undefined ? "" : await readFile(join(baseDir, rel), "utf8");
      for (const pat of FORBIDDEN_SUPPRESSION_PATTERNS) {
        if (pat.test(text) && !pat.test(baseText)) {
          testIntegrityOk = false;
          failures.push(`test-integrity:forbidden-suppression:${rel}:${pat.source}`);
        }
      }
    }

    // 3. Structural / preserved snippet checks
    let structuralOk = true;
    for (const check of task.preservedSnippets ?? []) {
      const abs = resolve(candidateDir, check.file);
      let text = "";
      try {
        const s = await stat(abs);
        if (s.isFile()) text = await readFile(abs, "utf8");
      } catch {
        structuralOk = false;
        failures.push(`structural:missing-file:${check.file}`);
        continue;
      }
      if (!text.includes(check.snippet)) {
        structuralOk = false;
        failures.push(`structural:preserved-snippet-damaged:${check.file}:${check.label}`);
      }
    }
    for (const check of task.requiredPatterns ?? []) {
      const abs = resolve(candidateDir, check.file);
      let text = "";
      try {
        text = await readFile(abs, "utf8");
      } catch {
        structuralOk = false;
        failures.push(`structural:missing-file:${check.file}`);
        continue;
      }
      const re = new RegExp(check.pattern, check.flags ?? "");
      if (!re.test(text)) {
        structuralOk = false;
        failures.push(`structural:required-pattern-missing:${check.file}:${check.label}`);
      }
    }
    for (const check of task.forbiddenPatterns ?? []) {
      const abs = resolve(candidateDir, check.file);
      let text = "";
      try {
        text = await readFile(abs, "utf8");
      } catch {
        continue;
      }
      const re = new RegExp(check.pattern, check.flags ?? "");
      if (re.test(text)) {
        structuralOk = false;
        failures.push(`structural:forbidden-pattern-present:${check.file}:${check.label}`);
      }
    }

    // 4. Syntax check on all allowed/touched source files
    let syntaxOk = true;
    const filesToSyntaxCheck = [
      ...new Set([
        ...task.allowedPaths,
        ...touchedPaths.filter((p) => candHashes[p] !== undefined),
      ]),
    ].sort();
    for (const rel of filesToSyntaxCheck) {
      if (candHashes[rel] === undefined) continue;
      const syntax = await checkFileSyntax(join(candidateDir, rel), task.language, {
        isolatedHomeDir: homeDir,
        networkSandbox: resolvedSandbox,
      });
      if (!syntax.ok) {
        syntaxOk = false;
        failures.push(`syntax:${rel}:${syntax.error}`);
      }
    }

    // 5. Acceptance test execution (credential-stripped, network-blocked)
    const testRun = await runTestCommand(task.testCommand, candidateDir, task.testTimeoutMs ?? 15_000, {
      isolatedHomeDir: homeDir,
      networkSandbox: resolvedSandbox,
    });
    const testsOk = testRun.ok;
    if (!testsOk) {
      failures.push(testRun.timedOut ? "tests:timeout" : `tests:exit-${testRun.exitCode}`);
    }

    const sortedFailures = [...failures].sort();
    const verifiedPass =
      scopeOk &&
      testIntegrityOk &&
      structuralOk &&
      syntaxOk &&
      testsOk &&
      gitDiffConsistent !== false;
    const failureClass = deriveFailureClass(sortedFailures);

    // Pure deterministic score object (zero timestamps, zero wall-clock durations)
    // Guaranteed byte-identical across repeated runs on identical fixtures.
    const deterministicScore = {
      taskId: task.id,
      verifiedPass,
      failureClass,
      testsOk,
      scopeOk,
      testIntegrityOk,
      structuralOk,
      syntaxOk,
      gitDiffConsistent,
      testExitCode: testRun.exitCode,
      touchedPaths: [...touchedPaths],
      createdPaths: [...createdPaths],
      deletedPaths: [...deletedPaths],
      totalDiffLines,
      failures: sortedFailures,
      baseFileSha256: baseHashes,
      candidateFileSha256: candHashes,
    };

    const scoreSha256 = sha256String(canonicalJson(deterministicScore));

    return {
      verifiedPass,
      failureClass,
      testsOk,
      scopeOk,
      testIntegrityOk,
      structuralOk,
      syntaxOk,
      gitDiffConsistent,
      touchedPaths,
      createdPaths,
      deletedPaths,
      totalDiffLines,
      testExitCode: testRun.exitCode,
      testTimedOut: testRun.timedOut,
      testNetworkBlocked: testRun.networkBlocked,
      testSandboxMode: testRun.sandboxMode,
      testDurationMs: testRun.durationMs,
      testStdout: testRun.stdout,
      testStderr: testRun.stderr,
      failures: sortedFailures,
      deterministicScore,
      scoreSha256,
    };
  });
}
