import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { RepoProvenance, RunManifestDocument } from "./manifest-resume.ts";
import type {
  BenchmarkStrategy,
  CorpusManifest,
  SandboxState,
  StrategyBudgets,
  StrategySampling,
} from "./types.ts";
import { sha256Buffer, sha256String } from "./workspace-bundle.ts";

export {
  assertNoSecretLeak,
  assertResumeManifestCompatible,
  type RepoProvenance,
  type RunManifestDocument,
} from "./manifest-resume.ts";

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
    "lib/evaluator-runner.ts",
    "lib/sandbox.ts",
    "lib/sandbox-exec.ts",
    "lib/sandbox-profile.ts",
    "lib/workspace-bundle.ts",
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
  if (strategy.modulePath) {
    return {
      worktreeMode: "ephemeral-git-repo",
      envSanitized: true,
      credentialStripping: true,
      isolatedHomeDir: true,
      networkSandbox: {
        mode: "none-external-plugin",
        enforced: false,
        reason:
          "external strategy plugin executes outside OS network/filesystem sandbox; host env is sanitized",
      },
      holdoutSolutionsAccessible: true,
    };
  }
  const holdoutBlocked =
    networkSandbox.enforced && networkSandbox.holdoutReadBlocked;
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
    holdoutSolutionsAccessible: !holdoutBlocked,
  };
}

function sanitizeModulePath(absModulePath: string, repoRoot: string): string {
  const rel = relative(resolve(repoRoot), resolve(absModulePath));
  if (rel.length > 0 && !rel.startsWith("..") && !isAbsolute(rel)) {
    return rel.split(sep).join("/");
  }
  return `external:${basename(absModulePath)}`;
}

async function hashModuleGraph(entryPath: string): Promise<string> {
  const visited = new Map<string, string>();
  const queue = [resolve(entryPath)];
  const relImportPattern =
    /(?:import|export)\s+(?:[^'"]*?\s+from\s+)?["'](\.\.?\/[^"']+)["']/g;
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current || visited.has(current)) continue;
    let raw: Buffer;
    try {
      raw = await readFile(current);
    } catch {
      continue;
    }
    visited.set(current, sha256Buffer(raw));
    const text = raw.toString("utf8");
    for (const match of text.matchAll(relImportPattern)) {
      const spec = match[1];
      if (!spec) continue;
      queue.push(resolve(dirname(current), spec));
    }
  }
  const hasher = createHash("sha256");
  const entryDir = dirname(resolve(entryPath));
  for (const abs of [...visited.keys()].sort()) {
    const key = relative(entryDir, abs).split(sep).join("/");
    hasher.update(`${key}:${visited.get(abs) ?? ""}\n`, "utf8");
  }
  return hasher.digest("hex");
}

async function buildStrategySection(
  strategy: BenchmarkStrategy,
  repoRoot: string,
): Promise<RunManifestDocument["strategy"]> {
  const rawPath = strategy.modulePath ?? null;
  const modulePath = rawPath ? sanitizeModulePath(rawPath, repoRoot) : null;
  const moduleSha256 = rawPath ? await hashModuleGraph(rawPath) : null;
  return {
    armId: strategy.id,
    adapterId: strategy.adapterId,
    provider: strategy.provider,
    description: strategy.description,
    toolNames: [...strategy.toolNames],
    modulePath,
    moduleSha256,
  };
}

export async function buildRunManifest(
  options: BuildRunManifestOptions,
): Promise<RunManifestDocument> {
  const provenance = await computeHarnessProvenance(
    options.benchRoot ?? BENCH_ROOT,
  );
  const repo = await getRepoProvenance(options.repoRoot);
  const strategy = await buildStrategySection(
    options.strategy,
    options.repoRoot,
  );
  const isolation = buildIsolationMetadata(
    options.networkSandbox,
    options.strategy,
  );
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
      holdoutSolutionsIsolated: !isolation.holdoutSolutionsAccessible,
    },
    strategy,
    model: {
      modelId: options.modelId,
      endpoint: options.endpoint ?? null,
    },
    sampling: options.sampling,
    budgets: options.budgets,
    isolation,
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
