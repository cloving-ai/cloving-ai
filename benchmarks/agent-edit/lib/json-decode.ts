import type {
  BaselineConfig,
  CorpusLimits,
  CorpusManifest,
  ManifestTaskEntry,
  PatternCheck,
  PreservedSnippetCheck,
  PricingAssumptions,
  PricingModelInfo,
  PromptTemplates,
  RunManifestProvenance,
  RunRecord,
  SolutionBundle,
  TaskDefinition,
} from "./types.ts";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function requireRecord(
  value: unknown,
  label: string,
): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(`expected-object:${label}`);
  return value;
}

export function readString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

export function readNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

export function readBoolean(value: unknown): boolean {
  return typeof value === "boolean" ? value : false;
}

export function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

export function readStringMap(value: unknown): Record<string, string> {
  if (!isRecord(value)) return {};
  const result: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === "string") result[key] = entry;
  }
  return result;
}

export function parseJsonText(text: string): unknown {
  return JSON.parse(text);
}

function sortDeepValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortDeepValue);
  if (!isRecord(value)) return value;
  const output: Record<string, unknown> = {};
  for (const key of Object.keys(value).sort()) {
    output[key] = sortDeepValue(value[key]);
  }
  return output;
}

export function canonicalJson(value: unknown, indent = 0): string {
  return JSON.stringify(sortDeepValue(value), null, indent);
}

function decodePreservedSnippets(value: unknown): PreservedSnippetCheck[] {
  if (!Array.isArray(value)) return [];
  const checks: PreservedSnippetCheck[] = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    checks.push({
      file: readString(item["file"]),
      label: readString(item["label"]),
      snippet: readString(item["snippet"]),
    });
  }
  return checks;
}

function decodePatternChecks(value: unknown): PatternCheck[] {
  if (!Array.isArray(value)) return [];
  const checks: PatternCheck[] = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    const flags = typeof item["flags"] === "string" ? item["flags"] : undefined;
    checks.push({
      file: readString(item["file"]),
      label: readString(item["label"]),
      pattern: readString(item["pattern"]),
      ...(flags === undefined ? {} : { flags }),
    });
  }
  return checks;
}

export function decodeTaskDefinition(raw: unknown): TaskDefinition {
  const obj = requireRecord(raw, "task");
  return {
    id: readString(obj["id"]),
    split: readString(obj["split"]),
    category: readString(obj["category"]),
    language: readString(obj["language"]),
    prompt: readString(obj["prompt"]),
    testCommand: readString(obj["testCommand"]),
    testTimeoutMs: readNumber(obj["testTimeoutMs"], 15_000),
    allowedPaths: readStringArray(obj["allowedPaths"]),
    immutablePaths: readStringArray(obj["immutablePaths"]),
    maxFilesTouched: readNumber(obj["maxFilesTouched"], 1),
    maxDiffLines: readNumber(obj["maxDiffLines"], 100),
    preservedSnippets: decodePreservedSnippets(obj["preservedSnippets"]),
    requiredPatterns: decodePatternChecks(obj["requiredPatterns"]),
    forbiddenPatterns: decodePatternChecks(obj["forbiddenPatterns"]),
    workspaceFiles: readStringMap(obj["workspaceFiles"]),
  };
}

export function decodeSolutionBundle(raw: unknown): SolutionBundle {
  const obj = requireRecord(raw, "solution-bundle");
  return {
    id: readString(obj["id"]),
    split: readString(obj["split"]),
    solutionFiles: readStringMap(obj["solutionFiles"]),
  };
}

function decodeLimits(raw: unknown): CorpusLimits {
  const obj = requireRecord(raw, "limits");
  return {
    taskWallTimeLimitMs: readNumber(obj["taskWallTimeLimitMs"], 180_000),
    testCommandTimeoutMs: readNumber(obj["testCommandTimeoutMs"], 15_000),
    localMaxTurns: readNumber(obj["localMaxTurns"], 12),
    localMaxTokensPerTurn: readNumber(obj["localMaxTokensPerTurn"], 4096),
    frontierMaxBudgetUsdPerTask: readNumber(
      obj["frontierMaxBudgetUsdPerTask"],
      0.5,
    ),
  };
}

function decodeBaselines(raw: unknown): Record<string, BaselineConfig> {
  const obj = requireRecord(raw, "baselines");
  const result: Record<string, BaselineConfig> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (!isRecord(value)) continue;
    const endpoint =
      typeof value["endpoint"] === "string" ? value["endpoint"] : undefined;
    const temperature =
      typeof value["temperature"] === "number"
        ? value["temperature"]
        : undefined;
    const tools = Array.isArray(value["tools"])
      ? readStringArray(value["tools"])
      : undefined;
    result[key] = {
      description: readString(value["description"]),
      provider: readString(value["provider"]),
      modelId: readString(value["modelId"]),
      ...(endpoint === undefined ? {} : { endpoint }),
      ...(temperature === undefined ? {} : { temperature }),
      ...(tools === undefined ? {} : { tools }),
    };
  }
  return result;
}

function decodePricingModel(raw: Record<string, unknown>): PricingModelInfo {
  const info: {
    localComputeAmortizedUsdPerHour?: number;
    apiInputPer1M?: number;
    apiCachedInputPer1M?: number;
    apiOutputPer1M?: number;
    inputPer1M?: number;
    cachedReadPer1M?: number;
    cacheWrite1hPer1M?: number;
    outputPer1M?: number;
    source?: string;
  } = {};
  if (typeof raw["localComputeAmortizedUsdPerHour"] === "number")
    info.localComputeAmortizedUsdPerHour =
      raw["localComputeAmortizedUsdPerHour"];
  if (typeof raw["apiInputPer1M"] === "number")
    info.apiInputPer1M = raw["apiInputPer1M"];
  if (typeof raw["apiCachedInputPer1M"] === "number")
    info.apiCachedInputPer1M = raw["apiCachedInputPer1M"];
  if (typeof raw["apiOutputPer1M"] === "number")
    info.apiOutputPer1M = raw["apiOutputPer1M"];
  if (typeof raw["inputPer1M"] === "number")
    info.inputPer1M = raw["inputPer1M"];
  if (typeof raw["cachedReadPer1M"] === "number")
    info.cachedReadPer1M = raw["cachedReadPer1M"];
  if (typeof raw["cacheWrite1hPer1M"] === "number")
    info.cacheWrite1hPer1M = raw["cacheWrite1hPer1M"];
  if (typeof raw["outputPer1M"] === "number")
    info.outputPer1M = raw["outputPer1M"];
  if (typeof raw["source"] === "string") info.source = raw["source"];
  return info;
}

function decodePricing(raw: unknown): PricingAssumptions {
  const obj = requireRecord(raw, "pricingAssumptions");
  const modelsRaw = requireRecord(obj["models"], "pricingAssumptions.models");
  const models: Record<string, PricingModelInfo> = {};
  for (const [key, value] of Object.entries(modelsRaw)) {
    if (isRecord(value)) models[key] = decodePricingModel(value);
  }
  return {
    currency: readString(obj["currency"], "USD"),
    notes: readString(obj["notes"]),
    models,
  };
}

function decodeTemplates(raw: unknown): PromptTemplates {
  const obj = requireRecord(raw, "promptTemplates");
  return {
    localSearchReplaceSystem: readString(obj["localSearchReplaceSystem"]),
    localWholeFileSystem: readString(obj["localWholeFileSystem"]),
    taskUserTemplate: readString(obj["taskUserTemplate"]),
  };
}

function decodeManifestTask(raw: unknown): ManifestTaskEntry {
  const obj = requireRecord(raw, "manifestTask");
  return {
    id: readString(obj["id"]),
    split: readString(obj["split"]),
    category: readString(obj["category"]),
    language: readString(obj["language"]),
    corpusDir: readString(obj["corpusDir"]),
    testCommand: readString(obj["testCommand"]),
    allowedPaths: readStringArray(obj["allowedPaths"]),
    immutablePaths: readStringArray(obj["immutablePaths"]),
    maxFilesTouched: readNumber(obj["maxFilesTouched"], 1),
    maxDiffLines: readNumber(obj["maxDiffLines"], 100),
    taskJsonSha256: readString(obj["taskJsonSha256"]),
    fixtureSha256: readStringMap(obj["fixtureSha256"]),
  };
}

export function decodeCorpusManifest(raw: unknown): CorpusManifest {
  const obj = requireRecord(raw, "corpusManifest");
  const counts = requireRecord(obj["counts"], "counts");
  const tasksRaw = Array.isArray(obj["tasks"]) ? obj["tasks"] : [];
  return {
    schemaVersion: readString(obj["schemaVersion"], "1.0.0"),
    frozenAt: readString(obj["frozenAt"]),
    repoBaseSha: readString(obj["repoBaseSha"]),
    repoBaseShortSha: readString(obj["repoBaseShortSha"]),
    counts: {
      total: readNumber(counts["total"]),
      dev: readNumber(counts["dev"]),
      holdout: readNumber(counts["holdout"]),
    },
    limits: decodeLimits(obj["limits"]),
    baselines: decodeBaselines(obj["baselines"]),
    pricingAssumptions: decodePricing(obj["pricingAssumptions"]),
    promptTemplates: decodeTemplates(obj["promptTemplates"]),
    tasks: tasksRaw.map(decodeManifestTask),
  };
}

function readOptionalString(value: unknown): string | null | undefined {
  if (value === null) return null;
  return typeof value === "string" ? value : undefined;
}

export function decodeRunRecord(raw: unknown): RunRecord {
  const obj = requireRecord(raw, "runRecord");
  const failureClass =
    typeof obj["failureClass"] === "string" ? obj["failureClass"] : undefined;
  const budgetExceeded = readOptionalString(obj["budgetExceeded"]);
  const error = readOptionalString(obj["error"]);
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
    ...(failureClass === undefined ? {} : { failureClass }),
    ...(budgetExceeded === undefined ? {} : { budgetExceeded }),
    ...(error === undefined ? {} : { error }),
  };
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

function decodeJsonArrayRecords(trimmed: string): RunRecord[] {
  const parsed = parseJsonText(trimmed);
  if (!Array.isArray(parsed)) throw new Error("expected-json-array-results");
  return parsed.map(decodeRunRecord);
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
