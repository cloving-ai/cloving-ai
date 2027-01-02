import {
  isRecord,
  parseJsonText,
  readBoolean,
  readNumber,
  readString,
  readStringArray,
  readStringMap,
  requireRecord,
} from "./json-decode.ts";
import type {
  DeterministicScore,
  RunManifestProvenance,
  RunRecord,
} from "./types.ts";

function readOptionalString(value: unknown): string | null | undefined {
  if (value === null) return null;
  return typeof value === "string" ? value : undefined;
}

function readOptionalFiniteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

function readNullableFiniteNumber(value: unknown): number | null | undefined {
  if (value === null) return null;
  return readOptionalFiniteNumber(value);
}

function readNullableBoolean(value: unknown): boolean | null | undefined {
  if (value === null) return null;
  return typeof value === "boolean" ? value : undefined;
}

function decodeDeterministicScore(
  raw: unknown,
): DeterministicScore | undefined {
  if (!isRecord(raw)) return undefined;
  return {
    taskId: readString(raw["taskId"]),
    verifiedPass: readBoolean(raw["verifiedPass"]),
    failureClass: readString(raw["failureClass"]),
    testsOk: readBoolean(raw["testsOk"]),
    scopeOk: readBoolean(raw["scopeOk"]),
    testIntegrityOk: readBoolean(raw["testIntegrityOk"]),
    structuralOk: readBoolean(raw["structuralOk"]),
    syntaxOk: readBoolean(raw["syntaxOk"]),
    gitDiffConsistent: readNullableBoolean(raw["gitDiffConsistent"]) ?? null,
    testExitCode: readNumber(raw["testExitCode"]),
    touchedPaths: readStringArray(raw["touchedPaths"]),
    createdPaths: readStringArray(raw["createdPaths"]),
    deletedPaths: readStringArray(raw["deletedPaths"]),
    totalDiffLines: readNumber(raw["totalDiffLines"]),
    failures: readStringArray(raw["failures"]),
    baseFileSha256: readStringMap(raw["baseFileSha256"]),
    candidateFileSha256: readStringMap(raw["candidateFileSha256"]),
  };
}

function decodeStringProvenanceFields(
  obj: Record<string, unknown>,
): Partial<RunRecord> {
  const out: {
    adapterId?: string;
    timestamp?: string;
    baseCommitSha?: string;
    scoreSha256?: string;
    failureClass?: string;
  } = {};
  if (typeof obj["adapterId"] === "string") out.adapterId = obj["adapterId"];
  if (typeof obj["timestamp"] === "string") out.timestamp = obj["timestamp"];
  if (typeof obj["baseCommitSha"] === "string") {
    out.baseCommitSha = obj["baseCommitSha"];
  }
  if (typeof obj["scoreSha256"] === "string") {
    out.scoreSha256 = obj["scoreSha256"];
  }
  if (typeof obj["failureClass"] === "string") {
    out.failureClass = obj["failureClass"];
  }
  return out;
}

function decodeOptionalProvenanceFields(
  obj: Record<string, unknown>,
): Partial<RunRecord> {
  const budgetExceeded = readOptionalString(obj["budgetExceeded"]);
  const error = readOptionalString(obj["error"]);
  const deterministicScore = decodeDeterministicScore(
    obj["deterministicScore"],
  );
  return {
    ...decodeStringProvenanceFields(obj),
    ...(budgetExceeded === undefined ? {} : { budgetExceeded }),
    ...(error === undefined ? {} : { error }),
    ...(deterministicScore === undefined ? {} : { deterministicScore }),
  };
}

function decodeOptionalDiffAndAttemptFields(
  obj: Record<string, unknown>,
): Partial<RunRecord> {
  const gitDiffConsistent = readNullableBoolean(obj["gitDiffConsistent"]);
  const touchedPaths = Array.isArray(obj["touchedPaths"])
    ? readStringArray(obj["touchedPaths"])
    : undefined;
  const totalDiffLines = readOptionalFiniteNumber(obj["totalDiffLines"]);
  const gitAddedLines = readOptionalFiniteNumber(obj["gitAddedLines"]);
  const gitDeletedLines = readOptionalFiniteNumber(obj["gitDeletedLines"]);
  const attempts = readOptionalFiniteNumber(obj["attempts"]);
  const editApplyRate = readNullableFiniteNumber(obj["editApplyRate"]);
  return {
    ...(gitDiffConsistent === undefined ? {} : { gitDiffConsistent }),
    ...(touchedPaths === undefined ? {} : { touchedPaths }),
    ...(totalDiffLines === undefined ? {} : { totalDiffLines }),
    ...(gitAddedLines === undefined ? {} : { gitAddedLines }),
    ...(gitDeletedLines === undefined ? {} : { gitDeletedLines }),
    ...(attempts === undefined ? {} : { attempts }),
    ...(editApplyRate === undefined ? {} : { editApplyRate }),
  };
}

export function decodeRunRecord(raw: unknown): RunRecord {
  const obj = requireRecord(raw, "runRecord");
  return {
    taskId: readString(obj["taskId"]),
    split: readString(obj["split"], "unknown"),
    category: readString(obj["category"], "unknown"),
    language: readString(obj["language"], "unknown"),
    arm: readString(obj["arm"], "unknown"),
    modelId: readString(obj["modelId"], "unknown"),
    verifiedPass: readBoolean(obj["verifiedPass"]),
    testsOk: readBoolean(obj["testsOk"]),
    scopeOk: readBoolean(obj["scopeOk"]),
    testIntegrityOk: readBoolean(obj["testIntegrityOk"]),
    structuralOk: readBoolean(obj["structuralOk"]),
    syntaxOk: readBoolean(obj["syntaxOk"]),
    failures: readStringArray(obj["failures"]),
    turns: readNumber(obj["turns"]),
    retries: readNumber(obj["retries"]),
    apiRetries: readNumber(obj["apiRetries"]),
    editAttempts: readNumber(obj["editAttempts"]),
    editSuccesses: readNumber(obj["editSuccesses"]),
    editFailures: readNumber(obj["editFailures"]),
    invalidEdits: readNumber(obj["invalidEdits"]),
    ambiguousEditErrors: readNumber(obj["ambiguousEditErrors"]),
    testRuns: readNumber(obj["testRuns"]),
    inputTokens: readNumber(obj["inputTokens"]),
    cachedInputTokens: readNumber(obj["cachedInputTokens"]),
    cacheCreationTokens: readNumber(obj["cacheCreationTokens"]),
    outputTokens: readNumber(obj["outputTokens"]),
    reasoningTokens: readNumber(obj["reasoningTokens"]),
    totalTokens: readNumber(obj["totalTokens"]),
    wallTimeMs: readNumber(obj["wallTimeMs"]),
    apiCostUsd: readNumber(obj["apiCostUsd"]),
    amortizedComputeUsd: readNumber(obj["amortizedComputeUsd"]),
    ...decodeOptionalProvenanceFields(obj),
    ...decodeOptionalDiffAndAttemptFields(obj),
  };
}

function decodeJsonArrayRecords(trimmed: string): RunRecord[] {
  const parsed = parseJsonText(trimmed);
  if (!Array.isArray(parsed)) throw new Error("expected-json-array-results");
  return parsed.map(decodeRunRecord);
}

export function decodeRunRecords(rawText: string): RunRecord[] {
  const trimmed = rawText.trim();
  if (trimmed.length === 0) return [];
  if (trimmed.startsWith("[")) {
    return decodeJsonArrayRecords(trimmed);
  }
  return trimmed
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .map((line) => decodeRunRecord(parseJsonText(line)));
}

export function decodeRunManifest(raw: unknown): RunManifestProvenance | null {
  if (!isRecord(raw)) return null;
  const corpus = isRecord(raw["corpus"]) ? raw["corpus"] : undefined;
  const harness = isRecord(raw["harness"]) ? raw["harness"] : undefined;
  const corpusSha = readOptionalString(corpus?.["corpusManifestSha256"]);
  const harnessSha = readOptionalString(harness?.["harnessSha256"]);
  return {
    ...(corpusSha === undefined
      ? {}
      : { corpus: { corpusManifestSha256: corpusSha } }),
    ...(harnessSha === undefined
      ? {}
      : { harness: { harnessSha256: harnessSha } }),
  };
}
