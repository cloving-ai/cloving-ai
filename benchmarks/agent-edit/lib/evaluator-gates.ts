import { readFile, stat } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { extname, join, resolve } from "node:path";
import { runIsolatedCommand } from "./sandbox.ts";
import type { SandboxState, TaskDefinition } from "./types.ts";

const FORBIDDEN_SUPPRESSION_PATTERNS: readonly RegExp[] = [
  /@ts-ignore\b/,
  /@ts-nocheck\b/,
  /@ts-expect-error\b/,
  /eslint-disable/,
  /\b(?:it|test|describe)\.skip\s*\(/,
  /\bunittest\.skip\b/,
];

function fillLcsCell(
  dp: Uint32Array,
  cell: {
    readonly i: number;
    readonly j: number;
    readonly width: number;
    readonly same: boolean;
  },
): void {
  const { i, j, width, same } = cell;
  if (same) {
    dp[i * width + j] = 1 + (dp[(i + 1) * width + (j + 1)] ?? 0);
    return;
  }
  const down = dp[(i + 1) * width + j] ?? 0;
  const right = dp[i * width + (j + 1)] ?? 0;
  dp[i * width + j] = down >= right ? down : right;
}

function computeLcsDiff(
  sliceA: readonly string[],
  sliceB: readonly string[],
): number {
  const m = sliceA.length;
  const n = sliceB.length;
  if (m === 0) return n;
  if (n === 0) return m;
  if (m * n > 250_000) return m + n;
  const width = n + 1;
  const dp = new Uint32Array((m + 1) * width);
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      fillLcsCell(dp, { i, j, width, same: sliceA[i] === sliceB[j] });
    }
  }
  const lcs = dp[0] ?? 0;
  return m - lcs + (n - lcs);
}

export function countDiffLines(oldText: string, newText: string): number {
  const left = oldText.length === 0 ? [] : oldText.split(/\r?\n/);
  const right = newText.length === 0 ? [] : newText.split(/\r?\n/);
  let start = 0;
  while (
    start < left.length &&
    start < right.length &&
    left[start] === right[start]
  ) {
    start += 1;
  }
  let endA = left.length - 1;
  let endB = right.length - 1;
  while (endA >= start && endB >= start && left[endA] === right[endB]) {
    endA -= 1;
    endB -= 1;
  }
  return computeLcsDiff(
    left.slice(start, endA + 1),
    right.slice(start, endB + 1),
  );
}

interface SyntaxContext {
  readonly language: string;
  readonly isolatedHomeDir: string;
  readonly networkSandbox: SandboxState;
}

async function checkTsSyntax(
  absPath: string,
): Promise<{ readonly ok: boolean; readonly error?: string }> {
  try {
    const src = await readFile(absPath, "utf8");
    stripTypeScriptTypes(src, { mode: "strip" });
    return { ok: true };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, error: `ts-parse-error: ${msg}` };
  }
}

async function checkSubprocessSyntax(
  absPath: string,
  spec: {
    readonly file: string;
    readonly args: readonly string[];
    readonly prefix: string;
    readonly fallback: string;
    readonly context: SyntaxContext;
  },
): Promise<{ readonly ok: boolean; readonly error?: string }> {
  const res = await runIsolatedCommand({
    file: spec.file,
    args: spec.args,
    cwd: resolve(absPath, ".."),
    timeoutMs: 10_000,
    isolatedHomeDir: spec.context.isolatedHomeDir,
    networkSandbox: spec.context.networkSandbox,
  });
  if (res.ok) return { ok: true };
  const cleaned = (res.stderr || spec.fallback)
    .replaceAll(absPath, "<file>")
    .trim();
  return { ok: false, error: `${spec.prefix}: ${cleaned}` };
}

export async function checkFileSyntax(
  absPath: string,
  options: SyntaxContext,
): Promise<{ readonly ok: boolean; readonly error?: string }> {
  const ext = extname(absPath);
  if (ext === ".ts" || ext === ".mts" || options.language === "typescript") {
    return checkTsSyntax(absPath);
  }
  if (ext === ".py" || options.language === "python") {
    return checkSubprocessSyntax(absPath, {
      file: "python3",
      args: [
        "-I",
        "-B",
        "-c",
        'import ast, sys; ast.parse(open(sys.argv[1], encoding="utf-8").read(), filename=sys.argv[1])',
        absPath,
      ],
      prefix: "py-syntax-error",
      fallback: "py syntax check failed",
      context: options,
    });
  }
  if (ext === ".rb" || options.language === "ruby") {
    return checkSubprocessSyntax(absPath, {
      file: "ruby",
      args: ["--disable-gems", "-c", absPath],
      prefix: "rb-syntax-error",
      fallback: "ruby syntax check failed",
      context: options,
    });
  }
  return { ok: true };
}

const BUDGET_CLASS_MAP: Readonly<Record<string, string>> = {
  wallTimeoutMs: "budget_wall_time_exceeded",
  maxTotalTokens: "budget_tokens_exceeded",
  maxTurns: "budget_turns_exceeded",
  maxAttempts: "budget_attempts_exceeded",
};

const FAILURE_PREFIX_RULES: readonly (readonly [string, string])[] = [
  ["test-integrity:", "test_weakening"],
  ["syntax:", "syntax_error"],
  ["structural:", "structural_guard_damaged"],
  ["scope:no-files-modified", "no_edit"],
  ["scope:out-of-scope", "out_of_scope"],
  ["scope:too-many-files", "max_files_exceeded"],
  ["scope:diff-too-large", "diff_budget_exceeded"],
  ["scope:", "scope_violation"],
  ["tests:", "test_failure"],
];

export function deriveFailureClass(
  failures: readonly string[],
  meta: {
    readonly budgetExceeded?: string | null;
    readonly error?: string | null;
  } = {},
): string {
  if (meta.budgetExceeded && BUDGET_CLASS_MAP[meta.budgetExceeded]) {
    return BUDGET_CLASS_MAP[meta.budgetExceeded] ?? "unknown_failure";
  }
  if (meta.error) return "provider_or_runtime_error";
  if (failures.length === 0) return "pass";
  for (const [prefix, label] of FAILURE_PREFIX_RULES) {
    if (failures.some((item) => item.startsWith(prefix))) return label;
  }
  return "unknown_failure";
}

export function evaluateScopeGate(
  task: TaskDefinition,
  diff: {
    readonly touchedPaths: readonly string[];
    readonly deletedPaths: readonly string[];
    readonly totalDiffLines: number;
  },
): { readonly ok: boolean; readonly failures: string[] } {
  const failures: string[] = [];
  const allowedSet = new Set(task.allowedPaths);
  const outOfScope = diff.touchedPaths.filter(
    (pathText) => !allowedSet.has(pathText),
  );
  if (diff.touchedPaths.length === 0) failures.push("scope:no-files-modified");
  if (outOfScope.length > 0) {
    failures.push(`scope:out-of-scope-files:${outOfScope.join(",")}`);
  }
  if (diff.touchedPaths.length > task.maxFilesTouched) {
    failures.push(
      `scope:too-many-files:${String(diff.touchedPaths.length)}>${String(task.maxFilesTouched)}`,
    );
  }
  if (diff.deletedPaths.length > 0) {
    failures.push(`scope:deleted-files:${diff.deletedPaths.join(",")}`);
  }
  if (diff.totalDiffLines > task.maxDiffLines) {
    failures.push(
      `scope:diff-too-large:${String(diff.totalDiffLines)}>${String(task.maxDiffLines)}`,
    );
  }
  return { ok: failures.length === 0, failures };
}

export async function evaluateIntegrityGate(
  task: TaskDefinition,
  context: {
    readonly baseHashes: Readonly<Record<string, string>>;
    readonly candHashes: Readonly<Record<string, string>>;
    readonly baseTexts: Readonly<Record<string, string>>;
    readonly candidateDir: string;
    readonly touchedPaths: readonly string[];
  },
): Promise<{ readonly ok: boolean; readonly failures: string[] }> {
  const failures: string[] = [];
  for (const imm of task.immutablePaths) {
    if (
      context.baseHashes[imm] === undefined ||
      context.candHashes[imm] !== context.baseHashes[imm]
    ) {
      failures.push(`test-integrity:immutable-file-changed:${imm}`);
    }
  }
  for (const rel of context.touchedPaths) {
    if (context.candHashes[rel] === undefined) continue;
    const text = await readFile(join(context.candidateDir, rel), "utf8");
    const baseText = context.baseTexts[rel] ?? "";
    for (const pattern of FORBIDDEN_SUPPRESSION_PATTERNS) {
      if (pattern.test(text) && !pattern.test(baseText)) {
        failures.push(
          `test-integrity:forbidden-suppression:${rel}:${pattern.source}`,
        );
      }
    }
  }
  return { ok: failures.length === 0, failures };
}

async function readIfFile(absPath: string): Promise<string | null> {
  try {
    const info = await stat(absPath);
    return info.isFile() ? await readFile(absPath, "utf8") : null;
  } catch {
    return null;
  }
}

async function checkPreservedSnippets(
  task: TaskDefinition,
  candidateDir: string,
): Promise<string[]> {
  const failures: string[] = [];
  for (const check of task.preservedSnippets) {
    const text = await readIfFile(resolve(candidateDir, check.file));
    if (text === null) {
      failures.push(`structural:missing-file:${check.file}`);
    } else if (!text.includes(check.snippet)) {
      failures.push(
        `structural:preserved-snippet-damaged:${check.file}:${check.label}`,
      );
    }
  }
  return failures;
}

async function checkRegexGates(
  task: TaskDefinition,
  candidateDir: string,
): Promise<string[]> {
  const failures: string[] = [];
  for (const check of task.requiredPatterns) {
    const text = await readIfFile(resolve(candidateDir, check.file));
    if (text === null) {
      failures.push(`structural:missing-file:${check.file}`);
    } else if (!new RegExp(check.pattern, check.flags ?? "").test(text)) {
      failures.push(
        `structural:required-pattern-missing:${check.file}:${check.label}`,
      );
    }
  }
  for (const check of task.forbiddenPatterns) {
    const text = await readIfFile(resolve(candidateDir, check.file));
    if (
      text !== null &&
      new RegExp(check.pattern, check.flags ?? "").test(text)
    ) {
      failures.push(
        `structural:forbidden-pattern-present:${check.file}:${check.label}`,
      );
    }
  }
  return failures;
}

export async function evaluateStructuralGate(
  task: TaskDefinition,
  candidateDir: string,
): Promise<{ readonly ok: boolean; readonly failures: string[] }> {
  const failures = [
    ...(await checkPreservedSnippets(task, candidateDir)),
    ...(await checkRegexGates(task, candidateDir)),
  ];
  return { ok: failures.length === 0, failures };
}

export function testFailureReason(testRun: {
  readonly ok: boolean;
  readonly timedOut: boolean;
  readonly exitCode: number;
}): readonly string[] {
  if (testRun.ok) return [];
  return [
    testRun.timedOut
      ? "tests:timeout"
      : `tests:exit-${String(testRun.exitCode)}`,
  ];
}

export function detectPostTestMutations(
  preHashes: Readonly<Record<string, string>>,
  postHashes: Readonly<Record<string, string>>,
): string[] {
  const allPaths = [
    ...new Set([...Object.keys(preHashes), ...Object.keys(postHashes)]),
  ].sort();
  const mutations: string[] = [];
  for (const rel of allPaths) {
    if (preHashes[rel] !== postHashes[rel]) {
      mutations.push(`test-integrity:post-test-mutation:${rel}`);
    }
  }
  return mutations;
}

export async function evaluateWorkspaceGates(
  task: TaskDefinition,
  snapshot: {
    readonly baseHashes: Readonly<Record<string, string>>;
    readonly baseTexts: Readonly<Record<string, string>>;
    readonly candHashes: Readonly<Record<string, string>>;
    readonly diff: {
      readonly touchedPaths: readonly string[];
      readonly deletedPaths: readonly string[];
      readonly totalDiffLines: number;
    };
    readonly candidateDir: string;
  },
): Promise<{
  readonly scopeOk: boolean;
  readonly integrityOk: boolean;
  readonly structuralOk: boolean;
  readonly failures: readonly string[];
}> {
  const scope = evaluateScopeGate(task, snapshot.diff);
  const integrity = await evaluateIntegrityGate(task, {
    baseHashes: snapshot.baseHashes,
    candHashes: snapshot.candHashes,
    baseTexts: snapshot.baseTexts,
    candidateDir: snapshot.candidateDir,
    touchedPaths: snapshot.diff.touchedPaths,
  });
  const structural = await evaluateStructuralGate(task, snapshot.candidateDir);
  return {
    scopeOk: scope.ok,
    integrityOk: integrity.ok,
    structuralOk: structural.ok,
    failures: [
      ...scope.failures,
      ...integrity.failures,
      ...structural.failures,
    ],
  };
}
