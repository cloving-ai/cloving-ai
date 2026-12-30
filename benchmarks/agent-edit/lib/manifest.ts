import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { isRecord } from "./json-decode.ts";
import type {
  BenchmarkStrategy,
  CorpusManifest,
  SandboxState,
  StrategyBudgets,
  StrategySampling,
} from "./types.ts";
import { sha256Buffer, sha256String } from "./workspace-bundle.ts";

const execFileAsync = promisify(execFile);

export const HARNESS_VERSION = "1.0.0";
export const BENCH_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

export interface HarnessProvenance {
  readonly harnessVersion: string;
  readonly harnessSha256: string;
  readonly scoringSha256: string;
  readonly evaluatorSha256: string | null;
  readonly corpusManifestSha256: string;
  readonly harnessFileSha256: Readonly<Record<string, string>>;
}

async function listHarnessSourceFiles(benchRoot: string): Promise<string[]> {
  const filePaths: string[] = [];
  const harnessEntry = join(benchRoot, "harness.mjs");
  try {
    await readFile(harnessEntry);
    filePaths.push(harnessEntry);
  } catch {
    filePaths.push();
  }
  try {
    const entries = await readdir(join(benchRoot, "lib"), {
      withFileTypes: true,
    });
    for (const entry of entries) {
      if (
        entry.isFile() &&
        (entry.name.endsWith(".ts") || entry.name.endsWith(".mjs"))
      ) {
        filePaths.push(join(benchRoot, "lib", entry.name));
      }
    }
  } catch {
    filePaths.push();
  }
  return filePaths.sort();
}

export async function computeHarnessProvenance(
  benchRoot = BENCH_ROOT,
): Promise<HarnessProvenance> {
  const filePaths = await listHarnessSourceFiles(benchRoot);
  const fileHashes: Record<string, string> = {};
  const combined = createHash("sha256");
  for (const abs of filePaths) {
    const rel = relative(benchRoot, abs).split(sep).join("/");
    const digest = sha256Buffer(await readFile(abs));
    fileHashes[rel] = digest;
    combined.update(`${rel}:${digest}\n`, "utf8");
  }
  const scoringFiles = [
    "lib/evaluator.ts",
    "lib/evaluator-gates.ts",
    "lib/sandbox.ts",
    "lib/worktree.ts",
  ];
  const scoringHasher = createHash("sha256");
  for (const rel of scoringFiles) {
    scoringHasher.update(`${rel}:${fileHashes[rel] ?? "missing"}\n`, "utf8");
  }
  const corpusManifestRaw = await readFile(
    join(benchRoot, "manifest.json"),
    "utf8",
  );
  return {
    harnessVersion: HARNESS_VERSION,
    harnessSha256: combined.digest("hex"),
    scoringSha256: scoringHasher.digest("hex"),
    evaluatorSha256: fileHashes["lib/evaluator.ts"] ?? null,
    corpusManifestSha256: sha256String(corpusManifestRaw),
    harnessFileSha256: fileHashes,
  };
}

export interface RepoProvenance {
  readonly repoSha: string;
  readonly repoShortSha: string;
  readonly repoBranch: string;
  readonly repoDirty: boolean;
}

async function safeGitQuery(
  repoRoot: string,
  args: readonly string[],
): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync("git", [...args], {
      cwd: repoRoot,
      timeout: 5_000,
      env: {
        PATH: process.env["PATH"] ?? "/usr/bin:/bin:/usr/local/bin",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
      },
    });
    return stdout.trim();
  } catch {
    return null;
  }
}

export async function getRepoProvenance(
  repoRoot: string,
): Promise<RepoProvenance> {
  const repoSha =
    (await safeGitQuery(repoRoot, ["rev-parse", "HEAD"])) ?? "unknown";
  const repoShortSha = repoSha === "unknown" ? "unknown" : repoSha.slice(0, 8);
  const repoBranch =
    (await safeGitQuery(repoRoot, ["rev-parse", "--abbrev-ref", "HEAD"])) ??
    "unknown";
  const porcelain = await safeGitQuery(repoRoot, ["status", "--porcelain=v1"]);
  return {
    repoSha,
    repoShortSha,
    repoBranch,
    repoDirty: typeof porcelain === "string" && porcelain.length > 0,
  };
}

export interface BuildRunManifestOptions {
  readonly benchRoot?: string;
  readonly repoRoot: string;
  readonly corpusManifest: CorpusManifest;
  readonly runId: string;
  readonly strategy: BenchmarkStrategy;
  readonly modelId: string;
  readonly endpoint?: string | null;
  readonly split: string;
  readonly taskIds: readonly string[];
  readonly concurrency: number;
  readonly sampling: StrategySampling;
  readonly budgets: StrategyBudgets;
  readonly networkSandbox: SandboxState;
  readonly startedAt: string;
  readonly finishedAt?: string | null;
  readonly baselineRef?: string | null;
}

export interface RunManifestDocument {
  readonly manifestSchemaVersion: string;
  readonly runId: string;
  readonly startedAt: string;
  finishedAt: string | null;
  readonly repo: RepoProvenance;
  readonly harness: {
    readonly version: string;
    readonly harnessSha256: string;
    readonly scoringSha256: string;
    readonly evaluatorSha256: string | null;
    readonly fileSha256: Readonly<Record<string, string>>;
  };
  readonly corpus: {
    readonly manifestSchemaVersion: string;
    readonly frozenAt: string;
    readonly corpusManifestSha256: string;
    readonly split: string;
    readonly taskCount: number;
    readonly taskIds: readonly string[];
    readonly zeroLlmAsJudge: boolean;
    readonly holdoutSolutionsIsolated: boolean;
  };
  readonly strategy: {
    readonly armId: string;
    readonly adapterId: string;
    readonly provider: string;
    readonly description: string;
    readonly toolNames: readonly string[];
    readonly modulePath: string | null;
  };
  readonly model: {
    readonly modelId: string;
    readonly endpoint: string | null;
  };
  readonly sampling: StrategySampling;
  readonly budgets: StrategyBudgets;
  readonly isolation: {
    readonly worktreeMode: string;
    readonly envSanitized: boolean;
    readonly credentialStripping: boolean;
    readonly isolatedHomeDir: boolean;
    readonly networkSandbox: {
      readonly mode: string;
      readonly enforced: boolean;
      readonly reason: string | null;
    };
    readonly holdoutSolutionsAccessible: boolean;
  };
  readonly execution: {
    readonly concurrency: number;
    readonly nodeVersion: string;
    readonly platform: string;
    readonly arch: string;
  };
  readonly pricingAssumptions: CorpusManifest["pricingAssumptions"];
  readonly baselineRef: string | null;
}

function buildIsolationMetadata(
  networkSandbox: SandboxState,
  strategy: BenchmarkStrategy,
): RunManifestDocument["isolation"] {
  if (strategy.provider === "anthropic-claude-cli") {
    return {
      worktreeMode: "ephemeral-git-repo",
      envSanitized: true,
      credentialStripping: true,
      isolatedHomeDir: false,
      networkSandbox: {
        mode: "none-frontier-api",
        enforced: false,
        reason:
          "frontier-claude CLI requires outbound Anthropic API access and host Claude auth directory; run on synthetic/public tasks only",
      },
      holdoutSolutionsAccessible: true,
    };
  }
  return {
    worktreeMode: "ephemeral-git-repo",
    envSanitized: true,
    credentialStripping: true,
    isolatedHomeDir: true,
    networkSandbox: {
      mode: networkSandbox.mode,
      enforced: networkSandbox.enforced,
      reason: networkSandbox.reason,
    },
    holdoutSolutionsAccessible: false,
  };
}

export async function buildRunManifest(
  options: BuildRunManifestOptions,
): Promise<RunManifestDocument> {
  const provenance = await computeHarnessProvenance(
    options.benchRoot ?? BENCH_ROOT,
  );
  const repo = await getRepoProvenance(options.repoRoot);
  return {
    manifestSchemaVersion: "1.0.0",
    runId: options.runId,
    startedAt: options.startedAt,
    finishedAt: options.finishedAt ?? null,
    repo,
    harness: {
      version: provenance.harnessVersion,
      harnessSha256: provenance.harnessSha256,
      scoringSha256: provenance.scoringSha256,
      evaluatorSha256: provenance.evaluatorSha256,
      fileSha256: provenance.harnessFileSha256,
    },
    corpus: {
      manifestSchemaVersion: options.corpusManifest.schemaVersion,
      frozenAt: options.corpusManifest.frozenAt,
      corpusManifestSha256: provenance.corpusManifestSha256,
      split: options.split,
      taskCount: options.taskIds.length,
      taskIds: [...options.taskIds],
      zeroLlmAsJudge: true,
      holdoutSolutionsIsolated: true,
    },
    strategy: {
      armId: options.strategy.id,
      adapterId: options.strategy.adapterId,
      provider: options.strategy.provider,
      description: options.strategy.description,
      toolNames: [...options.strategy.toolNames],
      modulePath: options.strategy.modulePath ?? null,
    },
    model: {
      modelId: options.modelId,
      endpoint: options.endpoint ?? null,
    },
    sampling: options.sampling,
    budgets: options.budgets,
    isolation: buildIsolationMetadata(options.networkSandbox, options.strategy),
    execution: {
      concurrency: options.concurrency,
      nodeVersion: process.version,
      platform: process.platform,
      arch: process.arch,
    },
    pricingAssumptions: options.corpusManifest.pricingAssumptions,
    baselineRef: options.baselineRef ?? null,
  };
}

export function assertNoSecretLeak(
  serializedText: string,
  secrets: readonly string[] = [],
): void {
  for (const secret of secrets) {
    if (secret.length >= 6 && serializedText.includes(secret)) {
      throw new Error("secret-leak-detected-in-benchmark-artifact");
    }
  }
}

function getNestedValue(
  obj: Record<string, unknown>,
  path: readonly [string, string],
): unknown {
  const section = obj[path[0]];
  return isRecord(section) ? section[path[1]] : undefined;
}

const RESUME_REQUIRED_FIELDS: readonly (readonly [string, string])[] = [
  ["strategy", "armId"],
  ["strategy", "adapterId"],
  ["strategy", "provider"],
  ["model", "modelId"],
  ["model", "endpoint"],
  ["corpus", "corpusManifestSha256"],
  ["corpus", "split"],
  ["harness", "scoringSha256"],
  ["sampling", "seed"],
  ["sampling", "temperature"],
  ["sampling", "topP"],
  ["budgets", "maxAttempts"],
  ["budgets", "maxTurns"],
  ["budgets", "maxTotalTokens"],
  ["budgets", "maxTokensPerTurn"],
  ["budgets", "wallTimeoutMs"],
  ["budgets", "testTimeoutMs"],
  ["budgets", "maxBudgetUsd"],
];

export function assertResumeManifestCompatible(
  existingRaw: unknown,
  requested: RunManifestDocument,
): void {
  if (!isRecord(existingRaw)) {
    throw new Error("resume-manifest-invalid:expected-object");
  }
  const requestedRec: Record<string, unknown> = {
    strategy: requested.strategy,
    model: requested.model,
    corpus: requested.corpus,
    harness: requested.harness,
    sampling: requested.sampling,
    budgets: requested.budgets,
  };
  const mismatches: string[] = [];
  for (const fieldPath of RESUME_REQUIRED_FIELDS) {
    const prev = getNestedValue(existingRaw, fieldPath);
    const next = getNestedValue(requestedRec, fieldPath);
    if (!Object.is(prev, next)) {
      mismatches.push(
        `${fieldPath[0]}.${fieldPath[1]}(${JSON.stringify(prev)}!=${JSON.stringify(next)})`,
      );
    }
  }
  if (mismatches.length > 0) {
    throw new Error(`resume-manifest-mismatch:${mismatches.join(",")}`);
  }
}
