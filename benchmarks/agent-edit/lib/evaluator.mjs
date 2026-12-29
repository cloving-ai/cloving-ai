import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { readdir, readFile, stat } from "node:fs/promises";
import { extname, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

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

async function checkFileSyntax(absPath, language) {
  const ext = extname(absPath);
  if (ext === ".ts" || ext === ".mts" || language === "typescript") {
    const src = await readFile(absPath, "utf8");
    if (tsModule) {
      const ts = tsModule.default ?? tsModule;
      const sf = ts.createSourceFile(absPath, src, ts.ScriptTarget.ES2024, true, ts.ScriptKind.TS);
      const parseDiags = sf.parseDiagnostics ?? [];
      if (parseDiags.length > 0) {
        const msg = parseDiags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, " ")).join("; ");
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
        const msg = diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, " ")).join("; ");
        return { ok: false, error: `ts-transpile-error: ${msg}` };
      }
      return { ok: true };
    }
    return { ok: true };
  }
  if (ext === ".py" || language === "python") {
    try {
      await execFileAsync("/bin/sh", ["-c", 'python3 -B -m py_compile "$1"', "--", absPath], {
        timeout: 10_000,
        env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
      });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: `py-syntax-error: ${String(err.stderr || err.message).trim()}` };
    }
  }
  if (ext === ".rb" || language === "ruby") {
    try {
      await execFileAsync("/bin/sh", ["-c", 'ruby --disable-gems -c "$1"', "--", absPath], {
        timeout: 10_000,
      });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: `rb-syntax-error: ${String(err.stderr || err.message).trim()}` };
    }
  }
  return { ok: true };
}

export async function runTestCommand(command, cwd, timeoutMs = 15_000) {
  const started = performance.now();
  try {
    const { stdout, stderr } = await execFileAsync("/bin/sh", ["-c", command], {
      cwd,
      timeout: timeoutMs,
      maxBuffer: 2 * 1024 * 1024,
      env: {
        ...process.env,
        PYTHONDONTWRITEBYTECODE: "1",
        NODE_NO_WARNINGS: "1",
      },
    });
    return {
      ok: true,
      exitCode: 0,
      durationMs: Math.round(performance.now() - started),
      stdout: stdout.slice(0, 6000),
      stderr: stderr.slice(0, 6000),
    };
  } catch (err) {
    return {
      ok: false,
      exitCode: typeof err.code === "number" ? err.code : 1,
      durationMs: Math.round(performance.now() - started),
      stdout: String(err.stdout || "").slice(0, 6000),
      stderr: String(err.stderr || err.message || "").slice(0, 6000),
    };
  }
}

const FORBIDDEN_SUPPRESSION_PATTERNS = [
  /@ts-ignore\b/,
  /@ts-nocheck\b/,
  /@ts-expect-error\b/,
  /eslint-disable/,
  /\b(?:it|test|describe)\.skip\s*\(/,
  /\bunittest\.skip\b/,
];

export async function evaluateWorkspace({ task, baseDir, candidateDir }) {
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
    const baseText = baseHashes[rel] === undefined ? "" : await readFile(join(baseDir, rel), "utf8");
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
  const filesToSyntaxCheck = new Set([...task.allowedPaths, ...touchedPaths.filter((p) => candHashes[p] !== undefined)]);
  for (const rel of filesToSyntaxCheck) {
    if (candHashes[rel] === undefined) continue;
    const syntax = await checkFileSyntax(join(candidateDir, rel), task.language);
    if (!syntax.ok) {
      syntaxOk = false;
      failures.push(`syntax:${rel}:${syntax.error}`);
    }
  }

  // 5. Acceptance test execution
  const testRun = await runTestCommand(task.testCommand, candidateDir, task.testTimeoutMs ?? 15_000);
  const testsOk = testRun.ok;
  if (!testsOk) {
    failures.push(`tests:exit-${testRun.exitCode}`);
  }

  const verifiedPass = scopeOk && testIntegrityOk && structuralOk && syntaxOk && testsOk;

  return {
    verifiedPass,
    testsOk,
    scopeOk,
    testIntegrityOk,
    structuralOk,
    syntaxOk,
    touchedPaths,
    createdPaths,
    deletedPaths,
    totalDiffLines,
    testExitCode: testRun.exitCode,
    testDurationMs: testRun.durationMs,
    testStdout: testRun.stdout,
    testStderr: testRun.stderr,
    failures,
  };
}
