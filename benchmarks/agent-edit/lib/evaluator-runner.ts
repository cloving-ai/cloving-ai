import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  detectNetworkSandbox,
  parseCommandArgv,
  runIsolatedCommand,
} from "./sandbox.ts";
import type { IsolatedCommandResult, SandboxState } from "./types.ts";
import { copyHashedWorkspace } from "./workspace-bundle.ts";

export interface RunTestCommandOptions {
  readonly timeoutMs?: number;
  readonly isolatedHomeDir?: string | null;
  readonly networkSandbox?: SandboxState | null;
  readonly signal?: AbortSignal | undefined;
}

export async function withIsolatedHome<T>(
  isolatedHomeDir: string | null | undefined,
  fn: (homeDir: string) => Promise<T>,
): Promise<T> {
  if (isolatedHomeDir) return fn(isolatedHomeDir);
  const ephemeralHome = await mkdtemp(join(tmpdir(), "cloving-eval-home-"));
  try {
    return await fn(ephemeralHome);
  } finally {
    await rm(ephemeralHome, { recursive: true, force: true });
  }
}

export function normalizeTestCommandArgs(command: string): {
  readonly file: string;
  readonly args: readonly string[];
} {
  const parsed = parseCommandArgv(command);
  const testFlagIdx = parsed.args.indexOf("--test");
  const isNodeTest = parsed.file === process.execPath && testFlagIdx >= 0;
  const hasIsolationFlag = parsed.args.some((arg) =>
    arg.startsWith("--test-isolation"),
  );
  if (!isNodeTest || hasIsolationFlag) return parsed;
  const nextArgs = [
    ...parsed.args.slice(0, testFlagIdx + 1),
    "--test-isolation=none",
    ...parsed.args.slice(testFlagIdx + 1),
  ];
  return { file: parsed.file, args: nextArgs };
}

export function truncateKeepingTail(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  const headLen = Math.floor(maxLen * 0.4);
  const tailLen = maxLen - headLen - 20;
  return `${text.slice(0, headLen)}\n...[truncated]...\n${text.slice(-tailLen)}`;
}

export async function runTestCommand(
  command: string,
  context: { readonly cwd: string } & RunTestCommandOptions,
): Promise<IsolatedCommandResult> {
  const networkSandbox =
    context.networkSandbox ?? (await detectNetworkSandbox());
  const { file, args } = normalizeTestCommandArgs(command);
  return withIsolatedHome(context.isolatedHomeDir, async (homeDir) => {
    const res = await runIsolatedCommand({
      file,
      args,
      cwd: context.cwd,
      timeoutMs: context.timeoutMs ?? 15_000,
      maxBuffer: 2 * 1024 * 1024,
      isolatedHomeDir: homeDir,
      networkSandbox,
      ...(context.signal === undefined ? {} : { signal: context.signal }),
    });
    return {
      ok: res.ok,
      exitCode: res.exitCode,
      timedOut: res.timedOut,
      networkBlocked: res.networkBlocked,
      sandboxMode: res.sandboxMode,
      durationMs: res.durationMs,
      stdout: truncateKeepingTail(res.stdout, 6000),
      stderr: truncateKeepingTail(res.stderr, 6000),
    };
  });
}

function readNodeMetric(stdout: string, label: string): number | null {
  const regex = new RegExp(`(?:^|\\n)[ℹ#]\\s*${label}\\s+(\\d+)\\b`);
  const match = regex.exec(stdout);
  if (!match || !match[1]) return null;
  return Number(match[1]);
}

function hasNoNodeFailures(stdout: string): boolean {
  const fail = readNodeMetric(stdout, "fail");
  const cancelled = readNodeMetric(stdout, "cancelled") ?? 0;
  const skipped = readNodeMetric(stdout, "skipped") ?? 0;
  const todo = readNodeMetric(stdout, "todo") ?? 0;
  return fail === 0 && cancelled === 0 && skipped === 0 && todo === 0;
}

function verifyNodeTestCompletion(stdout: string): {
  readonly ok: boolean;
  readonly reason: string | null;
} {
  const total = readNodeMetric(stdout, "tests");
  const pass = readNodeMetric(stdout, "pass");
  const valid =
    total !== null && total >= 1 && pass === total && hasNoNodeFailures(stdout);
  return valid
    ? { ok: true, reason: null }
    : { ok: false, reason: "tests:incomplete-node-runner-output" };
}

function verifyPythonUnittestCompletion(
  stdout: string,
  stderr: string,
): { readonly ok: boolean; readonly reason: string | null } {
  const combined = `${stderr}\n${stdout}`.trim();
  const ranMatch = /Ran\s+(\d+)\s+tests?\s+in\s+[\d.]+s/.exec(combined);
  const ranCount = ranMatch && ranMatch[1] ? Number(ranMatch[1]) : 0;
  const hasOk = /(?:^|\n)OK\s*$/.test(combined);
  const valid = ranCount >= 1 && hasOk;
  return valid
    ? { ok: true, reason: null }
    : { ok: false, reason: "tests:incomplete-python-runner-output" };
}

function hasValidMinitestSummary(combined: string): boolean {
  const match =
    /(\d+)\s+runs?,\s+(\d+)\s+assertions?,\s+0\s+failures?,\s+0\s+errors?(?:,\s+0\s+skips?)?/.exec(
      combined,
    );
  if (!match || !match[1] || !match[2]) return false;
  return Number(match[1]) >= 1 && Number(match[2]) >= 1;
}

function verifyRubyTestCompletion(
  stdout: string,
  stderr: string,
): { readonly ok: boolean; readonly reason: string | null } {
  if (hasValidMinitestSummary(`${stdout}\n${stderr}`)) {
    return { ok: true, reason: null };
  }
  if (/(?:^|\n)OK\s*$/.test(stdout.trim())) {
    return { ok: true, reason: null };
  }
  return { ok: false, reason: "tests:incomplete-ruby-runner-output" };
}

export function verifyTestRunnerCompletion(spec: {
  readonly language: string;
  readonly testCommand: string;
  readonly testRun: IsolatedCommandResult;
}): { readonly ok: boolean; readonly reason: string | null } {
  if (!spec.testRun.ok) return { ok: false, reason: null };
  if (spec.language === "typescript" || spec.testCommand.includes("--test")) {
    return verifyNodeTestCompletion(spec.testRun.stdout);
  }
  if (spec.language === "python" || spec.testCommand.includes("unittest")) {
    return verifyPythonUnittestCompletion(
      spec.testRun.stdout,
      spec.testRun.stderr,
    );
  }
  if (spec.language === "ruby") {
    return verifyRubyTestCompletion(spec.testRun.stdout, spec.testRun.stderr);
  }
  return { ok: true, reason: null };
}

export async function withCleanScoringWorkspace<T>(
  source: { readonly candidateDir: string; readonly files: readonly string[] },
  fn: (scoringDir: string) => Promise<T>,
): Promise<T> {
  const scoringDir = await mkdtemp(join(tmpdir(), "cloving-score-"));
  try {
    await copyHashedWorkspace(source.candidateDir, {
      dir: scoringDir,
      files: source.files,
    });
    return await fn(scoringDir);
  } finally {
    await rm(scoringDir, { recursive: true, force: true });
  }
}
