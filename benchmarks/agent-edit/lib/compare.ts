import { readFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { renderComparisonMarkdown } from "./compare-markdown.ts";
import {
  classifyFailureRecord,
  numericDelta,
  pairedMcNemar,
  summarizeRunRecords,
  wilsonInterval,
  type ComparisonImprovement,
  type ComparisonRegression,
  type ComparisonReport,
  type McNemarResult,
  type RunSummary,
} from "./compare-stats.ts";
import { decodeRunManifest, decodeRunRecords } from "./json-decode-records.ts";
import { parseJsonText } from "./json-decode.ts";
import type {
  NumericDelta,
  RunManifestProvenance,
  RunRecord,
} from "./types.ts";

export {
  classifyFailureRecord,
  pairedMcNemar,
  renderComparisonMarkdown,
  summarizeRunRecords,
  wilsonInterval,
  type ComparisonImprovement,
  type ComparisonRegression,
  type ComparisonReport,
};

export interface LoadedRunArtifact {
  readonly resultsPath: string;
  readonly records: readonly RunRecord[];
  readonly runManifest: RunManifestProvenance | null;
}

async function resolveResultsFile(pathOrDir: string): Promise<{
  readonly resultsPath: string;
  readonly manifestPath: string;
}> {
  const info = await stat(pathOrDir);
  if (info.isDirectory()) {
    const jsonCandidate = join(pathOrDir, "results.json");
    try {
      await stat(jsonCandidate);
      return {
        resultsPath: jsonCandidate,
        manifestPath: join(pathOrDir, "run-manifest.json"),
      };
    } catch {
      return {
        resultsPath: join(pathOrDir, "results.jsonl"),
        manifestPath: join(pathOrDir, "run-manifest.json"),
      };
    }
  }
  return {
    resultsPath: pathOrDir,
    manifestPath: join(dirname(pathOrDir), "run-manifest.json"),
  };
}

async function readOptionalManifest(
  manifestPath: string,
): Promise<RunManifestProvenance | null> {
  try {
    return decodeRunManifest(
      parseJsonText(await readFile(manifestPath, "utf8")),
    );
  } catch {
    return null;
  }
}

export async function loadRunArtifact(
  pathOrDir: string,
): Promise<LoadedRunArtifact> {
  const { resultsPath, manifestPath } = await resolveResultsFile(pathOrDir);
  const records = decodeRunRecords(await readFile(resultsPath, "utf8"));
  const runManifest = await readOptionalManifest(manifestPath);
  return { resultsPath, records, runManifest };
}

function pairOutcomeStats(
  matchedIds: readonly string[],
  maps: {
    readonly baseById: ReadonlyMap<string, RunRecord>;
    readonly candById: ReadonlyMap<string, RunRecord>;
  },
): {
  readonly mcnemar: McNemarResult;
  readonly regressions: ComparisonRegression[];
  readonly improvements: ComparisonImprovement[];
} {
  let bothPass = 0;
  let baselineOnlyPass = 0;
  let candidateOnlyPass = 0;
  let bothFail = 0;
  const regressions: ComparisonRegression[] = [];
  const improvements: ComparisonImprovement[] = [];
  for (const id of matchedIds) {
    const baseRec = maps.baseById.get(id);
    const candRec = maps.candById.get(id);
    if (!baseRec || !candRec) continue;
    if (baseRec.verifiedPass && candRec.verifiedPass) {
      bothPass += 1;
    } else if (baseRec.verifiedPass) {
      baselineOnlyPass += 1;
      regressions.push({
        taskId: id,
        category: candRec.category,
        language: candRec.language,
        candidateFailureClass: classifyFailureRecord(candRec),
        candidateFailures: [...candRec.failures],
        candidateError: candRec.error ?? null,
      });
    } else if (candRec.verifiedPass) {
      candidateOnlyPass += 1;
      improvements.push({
        taskId: id,
        category: candRec.category,
        language: candRec.language,
        baselineFailureClass: classifyFailureRecord(baseRec),
        baselineFailures: [...baseRec.failures],
      });
    } else {
      bothFail += 1;
    }
  }
  return {
    mcnemar: pairedMcNemar({
      bothPass,
      baselineOnlyPass,
      candidateOnlyPass,
      bothFail,
    }),
    regressions,
    improvements,
  };
}

function computeDeltas(
  baseSummary: RunSummary,
  candSummary: RunSummary,
): Record<string, NumericDelta> {
  return {
    verifiedPassCount: numericDelta(
      baseSummary.verifiedPass,
      candSummary.verifiedPass,
    ),
    totalTokens: numericDelta(
      baseSummary.tokens.totalTokens,
      candSummary.tokens.totalTokens,
    ),
    meanTotalTokens: numericDelta(
      baseSummary.tokens.meanTotalTokens,
      candSummary.tokens.meanTotalTokens,
    ),
    outputTokens: numericDelta(
      baseSummary.tokens.outputTokens,
      candSummary.tokens.outputTokens,
    ),
    meanWallTimeMs: numericDelta(
      baseSummary.latencyMs.mean,
      candSummary.latencyMs.mean,
    ),
    medianWallTimeMs: numericDelta(
      baseSummary.latencyMs.median,
      candSummary.latencyMs.median,
    ),
    totalApiCostUsd: numericDelta(
      baseSummary.costUsd.totalApiCostUsd,
      candSummary.costUsd.totalApiCostUsd,
    ),
    totalAmortizedComputeUsd: numericDelta(
      baseSummary.costUsd.totalAmortizedComputeUsd,
      candSummary.costUsd.totalAmortizedComputeUsd,
    ),
    meanTurns: numericDelta(baseSummary.turns.mean, candSummary.turns.mean),
    retries: numericDelta(baseSummary.edits.retries, candSummary.edits.retries),
    editAttempts: numericDelta(
      baseSummary.edits.editAttempts,
      candSummary.edits.editAttempts,
    ),
    editFailures: numericDelta(
      baseSummary.edits.editFailures,
      candSummary.edits.editFailures,
    ),
    invalidEdits: numericDelta(
      baseSummary.edits.invalidEdits,
      candSummary.edits.invalidEdits,
    ),
    ambiguousEditErrors: numericDelta(
      baseSummary.edits.ambiguousEditErrors,
      candSummary.edits.ambiguousEditErrors,
    ),
  };
}

function computeTaxonomyDelta(
  baseTax: Readonly<Record<string, number>>,
  candTax: Readonly<Record<string, number>>,
): Record<
  string,
  {
    readonly baseline: number;
    readonly candidate: number;
    readonly delta: number;
  }
> {
  const keys = [
    ...new Set([...Object.keys(baseTax), ...Object.keys(candTax)]),
  ].sort();
  const out: Record<
    string,
    {
      readonly baseline: number;
      readonly candidate: number;
      readonly delta: number;
    }
  > = {};
  for (const key of keys) {
    const baseline = baseTax[key] ?? 0;
    const candidate = candTax[key] ?? 0;
    out[key] = { baseline, candidate, delta: candidate - baseline };
  }
  return out;
}

export interface CompareRunsOptions {
  readonly baselineRecords: readonly RunRecord[];
  readonly candidateRecords: readonly RunRecord[];
  readonly baselineLabel?: string | null;
  readonly candidateLabel?: string | null;
  readonly baselineManifest?: RunManifestProvenance | null;
  readonly candidateManifest?: RunManifestProvenance | null;
}

function readManifestShas(manifest: RunManifestProvenance | null | undefined): {
  readonly corpus: string | null;
  readonly harness: string | null;
} {
  if (!manifest) return { corpus: null, harness: null };
  return {
    corpus: manifest.corpus?.corpusManifestSha256 ?? null,
    harness: manifest.harness?.harnessSha256 ?? null,
  };
}

function extractProvenance(
  options: CompareRunsOptions,
  models: {
    readonly baselineModelId: string;
    readonly candidateModelId: string;
  },
): ComparisonReport["provenance"] {
  const baseShas = readManifestShas(options.baselineManifest);
  const candShas = readManifestShas(options.candidateManifest);
  return {
    baselineManifestSha256: baseShas.corpus,
    candidateManifestSha256: candShas.corpus,
    baselineHarnessSha256: baseShas.harness,
    candidateHarnessSha256: candShas.harness,
    baselineModelId: models.baselineModelId,
    candidateModelId: models.candidateModelId,
  };
}

export function compareRuns(options: CompareRunsOptions): ComparisonReport {
  const baseById = new Map(
    options.baselineRecords.map((rec) => [rec.taskId, rec]),
  );
  const candById = new Map(
    options.candidateRecords.map((rec) => [rec.taskId, rec]),
  );
  const matchedIds = [...baseById.keys()]
    .filter((id) => candById.has(id))
    .sort();
  const baselineOnlyIds = [...baseById.keys()]
    .filter((id) => !candById.has(id))
    .sort();
  const candidateOnlyIds = [...candById.keys()]
    .filter((id) => !baseById.has(id))
    .sort();
  const matchedBase = matchedIds
    .map((id) => baseById.get(id))
    .filter((rec): rec is RunRecord => rec !== undefined);
  const matchedCand = matchedIds
    .map((id) => candById.get(id))
    .filter((rec): rec is RunRecord => rec !== undefined);
  const baseSummary = summarizeRunRecords(matchedBase);
  const candSummary = summarizeRunRecords(matchedCand);
  const paired = pairOutcomeStats(matchedIds, { baseById, candById });
  return {
    comparisonSchemaVersion: "1.0.0",
    baselineLabel: options.baselineLabel ?? baseSummary.arm,
    candidateLabel: options.candidateLabel ?? candSummary.arm,
    pairing: {
      matchedTasks: matchedIds.length,
      baselineOnlyTasks: baselineOnlyIds,
      candidateOnlyTasks: candidateOnlyIds,
      exactTaskSetMatch:
        baselineOnlyIds.length === 0 && candidateOnlyIds.length === 0,
    },
    provenance: extractProvenance(options, {
      baselineModelId: baseSummary.modelId,
      candidateModelId: candSummary.modelId,
    }),
    baseline: baseSummary,
    candidate: candSummary,
    pairedPassComparison: paired.mcnemar,
    deltas: computeDeltas(baseSummary, candSummary),
    failureTaxonomyDelta: computeTaxonomyDelta(
      baseSummary.failureTaxonomy,
      candSummary.failureTaxonomy,
    ),
    regressions: paired.regressions,
    improvements: paired.improvements,
  };
}
