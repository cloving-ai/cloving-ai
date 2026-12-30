import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  checkFileSyntax,
  countDiffLines,
  deriveFailureClass,
  detectPostTestMutations,
  evaluateWorkspaceGates,
  testFailureReason,
} from "./evaluator-gates.ts";
import {
  runTestCommand,
  verifyTestRunnerCompletion,
  withCleanScoringWorkspace,
  withIsolatedHome,
  type RunTestCommandOptions,
} from "./evaluator-runner.ts";
import { canonicalJson } from "./json-decode.ts";
import { detectNetworkSandbox } from "./sandbox.ts";
import type {
  DeterministicScore,
  EvalResult,
  GitDiffSummary,
  IsolatedCommandResult,
  SandboxState,
  TaskDefinition,
} from "./types.ts";
import {
  hashFileMap,
  hashWorkspace,
  listWorkspaceFiles,
  sha256String,
} from "./workspace-bundle.ts";

export {
  canonicalJson,
  countDiffLines,
  deriveFailureClass,
  runTestCommand,
  type RunTestCommandOptions,
};

async function loadBaseSnapshot(options: {
  readonly baseFiles?: Readonly<Record<string, string>>;
  readonly baseDir?: string;
}): Promise<{
  readonly hashes: Readonly<Record<string, string>>;
  readonly texts: Readonly<Record<string, string>>;
}> {
  if (options.baseFiles) {
    return { hashes: hashFileMap(options.baseFiles), texts: options.baseFiles };
  }
  if (!options.baseDir) throw new Error("missing-base-snapshot");
  const files = await listWorkspaceFiles(options.baseDir);
  const texts: Record<string, string> = {};
  for (const rel of files) {
    texts[rel] = await readFile(join(options.baseDir, rel), "utf8");
  }
  return { hashes: hashFileMap(texts), texts };
}

interface WorkspaceDiff {
  readonly touchedPaths: readonly string[];
  readonly createdPaths: readonly string[];
  readonly deletedPaths: readonly string[];
  readonly totalDiffLines: number;
}

async function computeWorkspaceDiff(options: {
  readonly baseHashes: Readonly<Record<string, string>>;
  readonly baseTexts: Readonly<Record<string, string>>;
  readonly candHashes: Readonly<Record<string, string>>;
  readonly candidateDir: string;
}): Promise<WorkspaceDiff> {
  const allPaths = [
    ...new Set([
      ...Object.keys(options.baseHashes),
      ...Object.keys(options.candHashes),
    ]),
  ].sort();
  const touchedPaths: string[] = [];
  const createdPaths: string[] = [];
  const deletedPaths: string[] = [];
  let totalDiffLines = 0;
  for (const rel of allPaths) {
    const baseHash = options.baseHashes[rel];
    const candHash = options.candHashes[rel];
    if (baseHash === candHash) continue;
    touchedPaths.push(rel);
    if (baseHash === undefined) {
      createdPaths.push(rel);
      totalDiffLines += countDiffLines(
        "",
        await readFile(join(options.candidateDir, rel), "utf8"),
      );
    } else if (candHash === undefined) {
      deletedPaths.push(rel);
      totalDiffLines += countDiffLines(options.baseTexts[rel] ?? "", "");
    } else {
      const newText = await readFile(join(options.candidateDir, rel), "utf8");
      totalDiffLines += countDiffLines(options.baseTexts[rel] ?? "", newText);
    }
  }
  return { touchedPaths, createdPaths, deletedPaths, totalDiffLines };
}

async function runSyntaxGate(
  task: TaskDefinition,
  context: {
    readonly candHashes: Readonly<Record<string, string>>;
    readonly touchedPaths: readonly string[];
    readonly candidateDir: string;
    readonly homeDir: string;
    readonly networkSandbox: SandboxState;
  },
): Promise<{ readonly ok: boolean; readonly failures: string[] }> {
  const failures: string[] = [];
  const targets = [
    ...new Set([
      ...task.allowedPaths,
      ...context.touchedPaths.filter(
        (rel) => context.candHashes[rel] !== undefined,
      ),
    ]),
  ].sort();
  for (const rel of targets) {
    if (context.candHashes[rel] === undefined) continue;
    const syntax = await checkFileSyntax(join(context.candidateDir, rel), {
      language: task.language,
      isolatedHomeDir: context.homeDir,
      networkSandbox: context.networkSandbox,
    });
    if (!syntax.ok) {
      failures.push(`syntax:${rel}:${syntax.error ?? "syntax-error"}`);
    }
  }
  return { ok: failures.length === 0, failures };
}

function checkGitDiffConsistency(
  touchedPaths: readonly string[],
  gitDiff: GitDiffSummary | null | undefined,
): { readonly consistent: boolean | null; readonly failure: string | null } {
  if (!gitDiff) return { consistent: null, failure: null };
  const expected = JSON.stringify(touchedPaths);
  const actual = JSON.stringify([...gitDiff.touchedPaths].sort());
  if (expected === actual) return { consistent: true, failure: null };
  return {
    consistent: false,
    failure: `git-diff:mismatch:hash=${expected}:git=${actual}`,
  };
}

interface GateResults {
  readonly scopeOk: boolean;
  readonly integrityOk: boolean;
  readonly structuralOk: boolean;
  readonly syntaxOk: boolean;
  readonly testsOk: boolean;
  readonly gitDiffConsistent: boolean | null;
  readonly testRun: IsolatedCommandResult;
  readonly failures: readonly string[];
  readonly baseHashes: Readonly<Record<string, string>>;
  readonly candHashes: Readonly<Record<string, string>>;
  readonly diff: WorkspaceDiff;
}

function buildEvalResult(task: TaskDefinition, gates: GateResults): EvalResult {
  const sortedFailures = [...gates.failures].sort();
  const verifiedPass =
    gates.scopeOk &&
    gates.integrityOk &&
    gates.structuralOk &&
    gates.syntaxOk &&
    gates.testsOk &&
    gates.gitDiffConsistent !== false;
  const failureClass = deriveFailureClass(sortedFailures);
  const deterministicScore: DeterministicScore = {
    taskId: task.id,
    verifiedPass,
    failureClass,
    testsOk: gates.testsOk,
    scopeOk: gates.scopeOk,
    testIntegrityOk: gates.integrityOk,
    structuralOk: gates.structuralOk,
    syntaxOk: gates.syntaxOk,
    gitDiffConsistent: gates.gitDiffConsistent,
    testExitCode: gates.testRun.exitCode,
    touchedPaths: [...gates.diff.touchedPaths],
    createdPaths: [...gates.diff.createdPaths],
    deletedPaths: [...gates.diff.deletedPaths],
    totalDiffLines: gates.diff.totalDiffLines,
    failures: sortedFailures,
    baseFileSha256: gates.baseHashes,
    candidateFileSha256: gates.candHashes,
  };
  return {
    verifiedPass,
    failureClass,
    testsOk: gates.testsOk,
    scopeOk: gates.scopeOk,
    testIntegrityOk: gates.integrityOk,
    structuralOk: gates.structuralOk,
    syntaxOk: gates.syntaxOk,
    gitDiffConsistent: gates.gitDiffConsistent,
    touchedPaths: gates.diff.touchedPaths,
    createdPaths: gates.diff.createdPaths,
    deletedPaths: gates.diff.deletedPaths,
    totalDiffLines: gates.diff.totalDiffLines,
    testExitCode: gates.testRun.exitCode,
    testTimedOut: gates.testRun.timedOut,
    testNetworkBlocked: gates.testRun.networkBlocked,
    testSandboxMode: gates.testRun.sandboxMode,
    testDurationMs: gates.testRun.durationMs,
    testStdout: gates.testRun.stdout,
    testStderr: gates.testRun.stderr,
    failures: sortedFailures,
    deterministicScore,
    scoreSha256: sha256String(canonicalJson(deterministicScore)),
  };
}

export interface EvaluateWorkspaceOptions {
  readonly task: TaskDefinition;
  readonly baseFiles?: Readonly<Record<string, string>>;
  readonly baseDir?: string;
  readonly candidateDir: string;
  readonly isolatedHomeDir?: string | null;
  readonly networkSandbox?: SandboxState | null;
  readonly gitDiff?: GitDiffSummary | null;
}

interface ValidationState {
  readonly base: {
    readonly hashes: Readonly<Record<string, string>>;
    readonly texts: Readonly<Record<string, string>>;
  };
  readonly candHashes: Readonly<Record<string, string>>;
  readonly diff: WorkspaceDiff;
  readonly scoringDir: string;
  readonly homeDir: string;
  readonly sandbox: SandboxState;
}

async function runPostTestRevalidation(
  options: EvaluateWorkspaceOptions,
  state: ValidationState,
): Promise<{
  readonly postCandHashes: Readonly<Record<string, string>>;
  readonly postDiff: WorkspaceDiff;
  readonly postMutations: readonly string[];
  readonly postGates: Awaited<ReturnType<typeof evaluateWorkspaceGates>>;
}> {
  const postCandHashes = await hashWorkspace(state.scoringDir);
  const postDiff = await computeWorkspaceDiff({
    baseHashes: state.base.hashes,
    baseTexts: state.base.texts,
    candHashes: postCandHashes,
    candidateDir: state.scoringDir,
  });
  const postMutations = detectPostTestMutations(
    state.candHashes,
    postCandHashes,
  );
  const postGates = await evaluateWorkspaceGates(options.task, {
    baseHashes: state.base.hashes,
    baseTexts: state.base.texts,
    candHashes: postCandHashes,
    diff: postDiff,
    candidateDir: state.scoringDir,
  });
  return { postCandHashes, postDiff, postMutations, postGates };
}

function collectValidationFailures(parts: {
  readonly gitFailure: string | null;
  readonly preFailures: readonly string[];
  readonly syntaxFailures: readonly string[];
  readonly testRun: IsolatedCommandResult;
  readonly completionReason: string | null;
  readonly postMutations: readonly string[];
  readonly postFailures: readonly string[];
}): string[] {
  return [
    ...new Set([
      ...(parts.gitFailure ? [parts.gitFailure] : []),
      ...parts.preFailures,
      ...parts.syntaxFailures,
      ...testFailureReason(parts.testRun),
      ...(parts.completionReason ? [parts.completionReason] : []),
      ...parts.postMutations,
      ...parts.postFailures,
    ]),
  ];
}

async function runValidationGates(
  options: EvaluateWorkspaceOptions,
  state: ValidationState,
): Promise<GateResults> {
  const gitCheck = checkGitDiffConsistency(
    state.diff.touchedPaths,
    options.gitDiff,
  );
  const preGates = await evaluateWorkspaceGates(options.task, {
    baseHashes: state.base.hashes,
    baseTexts: state.base.texts,
    candHashes: state.candHashes,
    diff: state.diff,
    candidateDir: state.scoringDir,
  });
  const syntax = await runSyntaxGate(options.task, {
    candHashes: state.candHashes,
    touchedPaths: state.diff.touchedPaths,
    candidateDir: state.scoringDir,
    homeDir: state.homeDir,
    networkSandbox: state.sandbox,
  });
  const testRun = await runTestCommand(options.task.testCommand, {
    cwd: state.scoringDir,
    timeoutMs: options.task.testTimeoutMs,
    isolatedHomeDir: state.homeDir,
    networkSandbox: state.sandbox,
  });
  const completion = verifyTestRunnerCompletion({
    language: options.task.language,
    testCommand: options.task.testCommand,
    testRun,
  });
  const post = await runPostTestRevalidation(options, state);
  const failures = collectValidationFailures({
    gitFailure: gitCheck.failure,
    preFailures: preGates.failures,
    syntaxFailures: syntax.failures,
    testRun,
    completionReason: completion.reason,
    postMutations: post.postMutations,
    postFailures: post.postGates.failures,
  });
  return {
    scopeOk: preGates.scopeOk && post.postGates.scopeOk,
    integrityOk:
      preGates.integrityOk &&
      post.postGates.integrityOk &&
      post.postMutations.length === 0,
    structuralOk: preGates.structuralOk && post.postGates.structuralOk,
    syntaxOk: syntax.ok,
    testsOk: testRun.ok && completion.ok,
    gitDiffConsistent: gitCheck.consistent,
    testRun,
    failures,
    baseHashes: state.base.hashes,
    candHashes: post.postCandHashes,
    diff: post.postDiff,
  };
}

async function evaluateInIsolatedHome(
  options: EvaluateWorkspaceOptions,
  runtime: { readonly homeDir: string; readonly sandbox: SandboxState },
): Promise<EvalResult> {
  const base = await loadBaseSnapshot({
    baseFiles: options.baseFiles ?? options.task.workspaceFiles,
    ...(options.baseDir === undefined ? {} : { baseDir: options.baseDir }),
  });
  const candHashes = await hashWorkspace(options.candidateDir);
  const diff = await computeWorkspaceDiff({
    baseHashes: base.hashes,
    baseTexts: base.texts,
    candHashes,
    candidateDir: options.candidateDir,
  });
  const hashedFiles = Object.keys(candHashes).sort();
  return withCleanScoringWorkspace(
    { candidateDir: options.candidateDir, files: hashedFiles },
    async (scoringDir) => {
      const gates = await runValidationGates(options, {
        base,
        candHashes,
        diff,
        scoringDir,
        homeDir: runtime.homeDir,
        sandbox: runtime.sandbox,
      });
      return buildEvalResult(options.task, gates);
    },
  );
}

export async function evaluateWorkspace(
  options: EvaluateWorkspaceOptions,
): Promise<EvalResult> {
  const sandbox = options.networkSandbox ?? (await detectNetworkSandbox());
  return withIsolatedHome(options.isolatedHomeDir, (homeDir) =>
    evaluateInIsolatedHome(options, { homeDir, sandbox }),
  );
}
