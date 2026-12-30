import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import {
  isRecord,
  parseJsonText,
  readNumber,
  readString,
  readStringArray,
} from "./json-decode.ts";
import { createEmptyStats } from "./strategy-openai.ts";
import type {
  BenchmarkStrategy,
  CorpusManifest,
  StrategyRunInput,
  StrategyRunOutput,
  StrategyStats,
} from "./types.ts";

const execFileAsync = promisify(execFile);

const INSPECT_PLUGIN_SCRIPT = [
  "const [modUrl, argJson] = process.argv.slice(1);",
  "const cfg = JSON.parse(argJson);",
  "const mod = await import(modUrl);",
  "const f = mod.createStrategy ?? mod.default ?? mod.strategy;",
  'const s = typeof f === "function" ? await f(cfg) : f;',
  'if (!s || typeof s.runTask !== "function") throw new Error("missing-runTask");',
  "process.stdout.write(JSON.stringify({",
  '  id: s.id ?? "custom",',
  '  adapterId: s.adapterId ?? "custom-strategy-v1",',
  '  description: s.description ?? "Custom strategy",',
  '  provider: s.provider ?? "custom",',
  '  defaultModelId: s.defaultModelId ?? "custom",',
  "  defaultEndpoint: s.defaultEndpoint ?? null,",
  "  toolNames: Array.isArray(s.toolNames) ? s.toolNames : [],",
  "}));",
].join("\n");

const RUN_PLUGIN_SCRIPT = [
  "const [modUrl, cfgJson, runJson] = process.argv.slice(1);",
  "const cfg = JSON.parse(cfgJson);",
  "const run = JSON.parse(runJson);",
  "const mod = await import(modUrl);",
  "const f = mod.createStrategy ?? mod.default ?? mod.strategy;",
  'const s = typeof f === "function" ? await f(cfg) : f;',
  "const out = await s.runTask(run);",
  "process.stdout.write(JSON.stringify(out ?? {}));",
].join("\n");

function decodePluginStats(raw: unknown): StrategyStats {
  const base = createEmptyStats();
  if (!isRecord(raw)) return base;
  base.attempts = readNumber(raw["attempts"]);
  base.turns = readNumber(raw["turns"]);
  base.apiRetries = readNumber(raw["apiRetries"]);
  base.editAttempts = readNumber(raw["editAttempts"]);
  base.editSuccesses = readNumber(raw["editSuccesses"]);
  base.editFailures = readNumber(raw["editFailures"]);
  base.invalidEdits = readNumber(raw["invalidEdits"]);
  base.ambiguousEditErrors = readNumber(raw["ambiguousEditErrors"]);
  base.testRuns = readNumber(raw["testRuns"]);
  base.inputTokens = readNumber(raw["inputTokens"]);
  base.cachedInputTokens = readNumber(raw["cachedInputTokens"]);
  base.cacheCreationTokens = readNumber(raw["cacheCreationTokens"]);
  base.outputTokens = readNumber(raw["outputTokens"]);
  base.reasoningTokens = readNumber(raw["reasoningTokens"]);
  base.budgetExceeded =
    typeof raw["budgetExceeded"] === "string" ? raw["budgetExceeded"] : null;
  base.error = typeof raw["error"] === "string" ? raw["error"] : null;
  return base;
}

async function runExternalPluginTask(
  input: StrategyRunInput,
  plugin: {
    readonly modUrl: string;
    readonly cfgJson: string;
    readonly defaultModelId: string;
  },
): Promise<StrategyRunOutput> {
  const payload = JSON.stringify({
    task: input.task,
    worktree: {
      tempRoot: input.worktree.tempRoot,
      workDir: input.worktree.workDir,
      isolatedHomeDir: input.worktree.isolatedHomeDir,
      baseCommitSha: input.worktree.baseCommitSha,
      baseHashes: input.worktree.baseHashes,
    },
    budgets: input.budgets,
    sampling: input.sampling,
    promptTemplates: input.promptTemplates,
    modelId: input.modelId,
    endpoint: input.endpoint,
    credentials: input.credentials,
    networkSandbox: input.networkSandbox,
    attempt: input.attempt ?? 1,
  });
  const res = await execFileAsync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      RUN_PLUGIN_SCRIPT,
      plugin.modUrl,
      plugin.cfgJson,
      payload,
    ],
    {
      timeout: input.budgets.wallTimeoutMs,
      maxBuffer: 8 * 1024 * 1024,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
      killSignal: "SIGKILL",
    },
  );
  const parsed = parseJsonText(res.stdout);
  const obj = isRecord(parsed) ? parsed : {};
  const metadata = isRecord(obj["metadata"]) ? obj["metadata"] : undefined;
  return {
    modelId: readString(obj["modelId"], input.modelId || plugin.defaultModelId),
    stats: decodePluginStats(obj["stats"]),
    apiCostUsd: readNumber(obj["apiCostUsd"]),
    ...(metadata === undefined ? {} : { metadata }),
  };
}

export async function loadExternalStrategy(options: {
  readonly strategyModulePath: string;
  readonly corpusManifest: CorpusManifest;
  readonly armId: string;
}): Promise<BenchmarkStrategy> {
  const absPath = resolve(options.strategyModulePath);
  const modUrl = pathToFileURL(absPath).href;
  const cfgJson = JSON.stringify({
    corpusManifest: options.corpusManifest,
    armId: options.armId,
    options: {},
  });
  const { stdout } = await execFileAsync(
    process.execPath,
    ["--input-type=module", "-e", INSPECT_PLUGIN_SCRIPT, modUrl, cfgJson],
    { timeout: 15_000, maxBuffer: 4 * 1024 * 1024 },
  );
  const metaRaw = parseJsonText(stdout);
  if (!isRecord(metaRaw)) {
    throw new Error(`Invalid strategy module ${absPath}: invalid metadata`);
  }
  const resolvedId =
    options.armId && options.armId !== "custom"
      ? options.armId
      : readString(metaRaw["id"], "custom");
  const defaultModelId = readString(metaRaw["defaultModelId"], "custom");
  return {
    id: resolvedId,
    adapterId: readString(metaRaw["adapterId"], "custom-strategy-v1"),
    description: readString(metaRaw["description"], "Custom strategy"),
    provider: readString(metaRaw["provider"], "custom"),
    defaultModelId,
    defaultEndpoint:
      typeof metaRaw["defaultEndpoint"] === "string"
        ? metaRaw["defaultEndpoint"]
        : null,
    toolNames: readStringArray(metaRaw["toolNames"]),
    modulePath: absPath,
    runTask: (input: StrategyRunInput): Promise<StrategyRunOutput> =>
      runExternalPluginTask(input, { modUrl, cfgJson, defaultModelId }),
  };
}
