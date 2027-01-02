import { randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { decodeRunRecords } from "./json-decode-records.ts";
import { isRecord, parseJsonText } from "./json-decode.ts";
import type {
  CorpusManifest,
  ManifestTaskEntry,
  RunRecord,
  StrategyBudgets,
  StrategySampling,
} from "./types.ts";

export interface RepoProvenance {
  readonly repoSha: string;
  readonly repoShortSha: string;
  readonly repoBranch: string;
  readonly repoDirty: boolean;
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
    readonly moduleSha256: string | null;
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
  path: readonly string[],
): unknown {
  let current: unknown = obj;
  for (const key of path) {
    if (!isRecord(current)) return undefined;
    current = current[key];
  }
  return current;
}

const RESUME_REQUIRED_FIELDS: readonly (readonly string[])[] = [
  ["strategy", "armId"],
  ["strategy", "adapterId"],
  ["strategy", "provider"],
  ["strategy", "modulePath"],
  ["strategy", "moduleSha256"],
  ["model", "modelId"],
  ["model", "endpoint"],
  ["corpus", "corpusManifestSha256"],
  ["corpus", "split"],
  ["harness", "harnessSha256"],
  ["harness", "scoringSha256"],
  ["isolation", "networkSandbox", "mode"],
  ["isolation", "networkSandbox", "enforced"],
  ["isolation", "holdoutSolutionsAccessible"],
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

function checkTaskIdsCompatibility(
  existingRaw: Record<string, unknown>,
  requestedTaskIds: readonly string[],
): string | null {
  const prevRaw = getNestedValue(existingRaw, ["corpus", "taskIds"]);
  if (!Array.isArray(prevRaw)) return "corpus.taskIds(missing)";
  const prev = prevRaw.filter(
    (item): item is string => typeof item === "string",
  );
  if (JSON.stringify(prev) === JSON.stringify(requestedTaskIds)) return null;
  return `corpus.taskIds(${JSON.stringify(prev)}!=${JSON.stringify(requestedTaskIds)})`;
}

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
    isolation: requested.isolation,
    sampling: requested.sampling,
    budgets: requested.budgets,
  };
  const mismatches: string[] = [];
  for (const fieldPath of RESUME_REQUIRED_FIELDS) {
    const prev = getNestedValue(existingRaw, fieldPath);
    const next = getNestedValue(requestedRec, fieldPath);
    if (!Object.is(prev, next)) {
      mismatches.push(
        `${fieldPath.join(".")}(${JSON.stringify(prev)}!=${JSON.stringify(next)})`,
      );
    }
  }
  const taskIdMismatch = checkTaskIdsCompatibility(
    existingRaw,
    requested.corpus.taskIds,
  );
  if (taskIdMismatch) mismatches.push(taskIdMismatch);
  if (mismatches.length > 0) {
    throw new Error(`resume-manifest-mismatch:${mismatches.join(",")}`);
  }
}

function isEnoentError(err: unknown): boolean {
  return err instanceof Error && "code" in err && err.code === "ENOENT";
}

async function readResultsForResume(
  resultsPath: string,
): Promise<string | null> {
  try {
    return await readFile(resultsPath, "utf8");
  } catch (err: unknown) {
    if (isEnoentError(err)) return null;
    throw err;
  }
}

export async function loadExistingRecords(
  paths: { readonly manifestPath: string; readonly resultsPath: string },
  options: {
    readonly resume: boolean;
    readonly runManifest: RunManifestDocument;
  },
): Promise<Map<string, RunRecord>> {
  const existing = new Map<string, RunRecord>();
  if (!options.resume) return existing;
  const rawText = await readResultsForResume(paths.resultsPath);
  if (rawText === null) return existing;
  let records: RunRecord[];
  try {
    records = decodeRunRecords(rawText);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`resume-results-corrupt:${msg}`, { cause: err });
  }
  let existingManifestRaw: unknown;
  try {
    existingManifestRaw = parseJsonText(
      await readFile(paths.manifestPath, "utf8"),
    );
  } catch {
    throw new Error("resume-manifest-missing-or-unreadable");
  }
  assertResumeManifestCompatible(existingManifestRaw, options.runManifest);
  for (const rec of records) existing.set(rec.taskId, rec);
  return existing;
}

export async function writeGuardedFile(
  filePath: string,
  payload: { readonly text: string; readonly secrets: readonly string[] },
): Promise<void> {
  assertNoSecretLeak(payload.text, payload.secrets);
  const tmpPath = `${filePath}.${String(process.pid)}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmpPath, payload.text, "utf8");
    await rename(tmpPath, filePath);
  } catch (err: unknown) {
    await rm(tmpPath, { force: true }).catch(() => undefined);
    throw err;
  }
}

export function collectOrderedRecords(
  entries: readonly ManifestTaskEntry[],
  existingById: ReadonlyMap<string, RunRecord>,
): RunRecord[] {
  const seen = new Set<string>();
  const ordered: RunRecord[] = [];
  for (const entry of entries) {
    const rec = existingById.get(entry.id);
    if (!rec) continue;
    ordered.push(rec);
    seen.add(entry.id);
  }
  const extraIds = [...existingById.keys()]
    .filter((id) => !seen.has(id))
    .sort();
  for (const id of extraIds) {
    const rec = existingById.get(id);
    if (rec) ordered.push(rec);
  }
  return ordered;
}
