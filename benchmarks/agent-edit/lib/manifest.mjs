import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const HARNESS_VERSION = "1.0.0";
export const BENCH_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

function sha256Buffer(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

function sha256String(str) {
  return createHash("sha256").update(str, "utf8").digest("hex");
}

/**
 * Recursively hashes all harness source files (`harness.mjs` + `lib/*.mjs`)
 * so every run manifest pins an exact tamper-evident harness digest.
 */
export async function computeHarnessProvenance(benchRoot = BENCH_ROOT) {
  const filePaths = [];
  const harnessEntry = join(benchRoot, "harness.mjs");
  try {
    await readFile(harnessEntry);
    filePaths.push(harnessEntry);
  } catch {
    // harness.mjs may not exist yet during partial test
  }

  const libDir = join(benchRoot, "lib");
  try {
    const entries = await readdir(libDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isFile() && entry.name.endsWith(".mjs")) {
        filePaths.push(join(libDir, entry.name));
      }
    }
  } catch {
    // ignore
  }

  filePaths.sort();
  const fileHashes = {};
  const combined = createHash("sha256");
  for (const abs of filePaths) {
    const rel = relative(benchRoot, abs).split(sep).join("/");
    const content = await readFile(abs);
    const digest = sha256Buffer(content);
    fileHashes[rel] = digest;
    combined.update(`${rel}:${digest}\n`, "utf8");
  }

  const scoringFiles = ["lib/evaluator.mjs", "lib/sandbox.mjs", "lib/worktree.mjs"];
  const scoringHasher = createHash("sha256");
  for (const rel of scoringFiles) {
    const digest = fileHashes[rel] ?? "missing";
    scoringHasher.update(`${rel}:${digest}\n`, "utf8");
  }

  const corpusManifestRaw = await readFile(join(benchRoot, "manifest.json"), "utf8");
  const corpusManifestSha256 = sha256String(corpusManifestRaw);

  return {
    harnessVersion: HARNESS_VERSION,
    harnessSha256: combined.digest("hex"),
    scoringSha256: scoringHasher.digest("hex"),
    evaluatorSha256: fileHashes["lib/evaluator.mjs"] ?? null,
    corpusManifestSha256,
    harnessFileSha256: fileHashes,
  };
}

/**
 * Inspects the host git repository state (SHA, short SHA, branch, dirty flag).
 */
export async function getRepoProvenance(repoRoot) {
  const safeGit = async (args) => {
    try {
      const { stdout } = await execFileAsync("git", args, {
        cwd: repoRoot,
        timeout: 5_000,
        env: {
          PATH: process.env.PATH ?? "/usr/bin:/bin:/usr/local/bin",
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: "/dev/null",
        },
      });
      return stdout.trim();
    } catch {
      return null;
    }
  };

  const repoSha = (await safeGit(["rev-parse", "HEAD"])) ?? "unknown";
  const repoShortSha = repoSha === "unknown" ? "unknown" : repoSha.slice(0, 8);
  const repoBranch = (await safeGit(["rev-parse", "--abbrev-ref", "HEAD"])) ?? "unknown";
  const porcelain = await safeGit(["status", "--porcelain=v1"]);
  const repoDirty = typeof porcelain === "string" && porcelain.length > 0;

  return {
    repoSha,
    repoShortSha,
    repoBranch,
    repoDirty,
  };
}

/**
 * Builds the canonical run manifest pinned to every benchmark execution.
 */
export async function buildRunManifest({
  benchRoot = BENCH_ROOT,
  repoRoot,
  corpusManifest,
  runId,
  strategy,
  modelId,
  endpoint = null,
  split,
  taskIds,
  concurrency,
  sampling,
  budgets,
  networkSandbox,
  startedAt,
  finishedAt = null,
  baselineRef = null,
  extra = {},
}) {
  const provenance = await computeHarnessProvenance(benchRoot);
  const repo = await getRepoProvenance(repoRoot);

  return {
    manifestSchemaVersion: "1.0.0",
    runId,
    startedAt,
    finishedAt,
    repo,
    harness: {
      version: provenance.harnessVersion,
      harnessSha256: provenance.harnessSha256,
      scoringSha256: provenance.scoringSha256,
      evaluatorSha256: provenance.evaluatorSha256,
      fileSha256: provenance.harnessFileSha256,
    },
    corpus: {
      manifestSchemaVersion: corpusManifest.schemaVersion,
      frozenAt: corpusManifest.frozenAt,
      corpusManifestSha256: provenance.corpusManifestSha256,
      split,
      taskCount: taskIds.length,
      taskIds: [...taskIds],
      zeroLlmAsJudge: true,
      holdoutSolutionsIsolated: true,
    },
    strategy: {
      armId: strategy.id,
      adapterId: strategy.adapterId,
      provider: strategy.provider,
      description: strategy.description,
      toolNames: [...(strategy.toolNames ?? [])],
      modulePath: strategy.modulePath ?? null,
    },
    model: {
      modelId,
      endpoint,
    },
    sampling: {
      seed: sampling.seed,
      temperature: sampling.temperature,
      topP: sampling.topP ?? 1,
    },
    budgets: {
      maxAttempts: budgets.maxAttempts,
      maxTurns: budgets.maxTurns,
      maxTotalTokens: budgets.maxTotalTokens,
      maxTokensPerTurn: budgets.maxTokensPerTurn,
      wallTimeoutMs: budgets.wallTimeoutMs,
      testTimeoutMs: budgets.testTimeoutMs,
      maxBudgetUsd: budgets.maxBudgetUsd ?? null,
    },
    isolation: {
      worktreeMode: "ephemeral-git-repo",
      envSanitized: true,
      credentialStripping: true,
      isolatedHomeDir: true,
      networkSandbox: {
        mode: networkSandbox?.mode ?? "none-fallback",
        enforced: Boolean(networkSandbox?.enforced),
        reason: networkSandbox?.reason ?? null,
      },
      holdoutSolutionsAccessible: false,
    },
    execution: {
      concurrency,
      nodeVersion: process.version,
      platform: process.platform,
      arch: process.arch,
    },
    pricingAssumptions: corpusManifest.pricingAssumptions,
    baselineRef,
    ...extra,
  };
}

/**
 * Guard ensuring no loaded secret string ever appears in serialized benchmark artifacts.
 */
export function assertNoSecretLeak(serializedText, secrets = []) {
  for (const secret of secrets) {
    if (typeof secret === "string" && secret.length >= 6 && serializedText.includes(secret)) {
      throw new Error("secret-leak-detected-in-benchmark-artifact");
    }
  }
}
