import { BENCH_ROOT } from "./manifest.ts";
import {
  testBudgetEnforcement,
  testCredentialAndNetworkIsolation,
} from "./test-harness-budgets.ts";
import {
  testNegativeControls,
  testReproducibility,
  testWorktreeLifecycle,
} from "./test-harness-core.ts";
import { testHardeningControls } from "./test-harness-hardening.ts";
import {
  testHoldoutIsolation,
  testPluginProvenanceAndCompare,
} from "./test-harness-isolation.ts";
import { testResumeAndCliHardening } from "./test-harness-resume.ts";
import { testSecurityAndValidationGuards } from "./test-harness-security.ts";
import { testV2HardeningSuite } from "./test-harness-v2.ts";
import { testV3HardeningSuite } from "./test-harness-v3.ts";
import { loadCorpusManifest } from "./workspace-bundle.ts";

interface TestResultEntry {
  readonly name: string;
  readonly ok: boolean;
  readonly ms: number;
}

async function runSuite(
  name: string,
  fn: () => Promise<void>,
): Promise<TestResultEntry> {
  const started = performance.now();
  try {
    await fn();
    const ms = Math.round(performance.now() - started);
    console.log(`PASS  ${name} (${String(ms)}ms)`);
    return { name, ok: true, ms };
  } catch (err: unknown) {
    const ms = Math.round(performance.now() - started);
    const detail =
      err instanceof Error ? (err.stack ?? err.message) : String(err);
    console.error(`FAIL  ${name} (${String(ms)}ms): ${detail}`);
    return { name, ok: false, ms };
  }
}

function buildTestSuites(
  manifest: Awaited<ReturnType<typeof loadCorpusManifest>>,
): readonly (readonly [string, () => Promise<void>])[] {
  return [
    [
      "worktree: deterministic base commit, exact git diff, rollback, zero-dirt cleanup",
      () => testWorktreeLifecycle(manifest),
    ],
    [
      "reproducibility: byte-identical deterministicScore across repeated runs (TS, Python, Ruby)",
      () => testReproducibility(manifest),
    ],
    [
      "negative-controls: syntax error, wrong-scope, weakened test, suppression, out-of-scope, max-files, diff-limit, no-op",
      () => testNegativeControls(manifest),
    ],
    [
      "budgets: maxTurns, maxTotalTokens, wallTimeoutMs, maxAttempts, invalid/ambiguous edit tracking",
      () => testBudgetEnforcement(manifest),
    ],
    [
      "isolation: host credentials stripped, HOME isolated, outbound network blocked",
      () => testCredentialAndNetworkIsolation(manifest),
    ],
    [
      "holdout-isolation: all 12 holdout workspaces contain zero holdout-solution paths/hashes and block escapes",
      () => testHoldoutIsolation(manifest),
    ],
    [
      "pluggable-arm + provenance manifest + secret redaction guard + McNemar/Wilson compare",
      () => testPluginProvenanceAndCompare(),
    ],
    [
      "security-guards: path-independent holdout hash, post-test mutation, dangling symlink, frontier env, concurrency & resume validation",
      () => testSecurityAndValidationGuards(manifest),
    ],
    [
      "hardening: external gitDir, Seatbelt holdout/write denial, plugin stdin/env, early-exit gate, commit rollback, pycache isolation",
      () => testHardeningControls(manifest),
    ],
    [
      "resume-and-cli: full RunRecord round-trip, taskIds/harness/plugin resume checks, task.json SHA-256, atomic/corrupt resume, strict flags, failed Claude cost",
      () => testResumeAndCliHardening(manifest),
    ],
    [
      "v2-hardening: root-swap guard, deny-by-default Seatbelt (/tmp, git-common, home, open, launchctl), test runner completion proofs, Python stdout, Ruby skips, process-group kill, baseline-runner, fresh home, N9/N10/N12",
      () => testV2HardeningSuite(manifest),
    ],
    [
      "v3-hardening: run_tests TS/Python/Ruby E2E, /private/tmp sibling & launchctl denial, Ruby stderr no-newline, closure-scoped nonces, chmod 000 task resilience",
      () => testV3HardeningSuite(manifest),
    ],
  ];
}

export async function runTestHarness(): Promise<void> {
  const manifest = await loadCorpusManifest(BENCH_ROOT);
  const suites = buildTestSuites(manifest);
  const results: TestResultEntry[] = [];
  for (const [name, fn] of suites) {
    results.push(await runSuite(name, fn));
  }
  const passed = results.filter((item) => item.ok).length;
  console.log(
    `\nHarness self-test summary: ${String(passed)}/${String(results.length)} passed.`,
  );
  if (passed !== results.length) process.exit(1);
}
