import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  isRecord,
  parseJsonText,
  readBoolean,
  readNumber,
  readString,
} from "./json-decode.ts";
import { createEmptyStats, renderTaskPrompt } from "./strategy-openai.ts";
export { loadExternalStrategy } from "./strategy-external.ts";
import type {
  BenchmarkStrategy,
  CorpusManifest,
  StrategyRunInput,
  StrategyRunOutput,
  StrategyStats,
} from "./types.ts";

const execFileAsync = promisify(execFile);

const FRONTIER_CLAUDE_ENV_ALLOWLIST = new Set([
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "TERM",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TZ",
  "TMPDIR",
  "XDG_CONFIG_HOME",
  "XDG_CACHE_HOME",
  "XDG_DATA_HOME",
  "ANTHROPIC_API_KEY",
]);

export function buildFrontierClaudeEnv(
  baseEnv: Readonly<Record<string, string | undefined>> = process.env,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of FRONTIER_CLAUDE_ENV_ALLOWLIST) {
    const value = baseEnv[key];
    if (typeof value === "string" && value.length > 0) {
      env[key] = value;
    }
  }
  env["PYTHONDONTWRITEBYTECODE"] = "1";
  env["PYTHONNOUSERSITE"] = "1";
  env["NO_COLOR"] = "1";
  return env;
}

function isEditToolName(name: string): boolean {
  return name === "Edit" || name === "Write" || name === "MultiEdit";
}

function processAssistantBlocks(
  blocks: readonly unknown[],
  context: {
    readonly toolUseById: Map<string, string>;
    readonly stats: StrategyStats;
  },
): void {
  for (const block of blocks) {
    if (!isRecord(block) || block["type"] !== "tool_use") continue;
    const id = readString(block["id"]);
    const name = readString(block["name"]);
    if (!id) continue;
    context.toolUseById.set(id, name);
    if (isEditToolName(name)) context.stats.editAttempts += 1;
    else if (name === "Bash") context.stats.testRuns += 1;
  }
}

function processUserBlocks(
  blocks: readonly unknown[],
  context: {
    readonly toolUseById: Map<string, string>;
    readonly stats: StrategyStats;
  },
): void {
  for (const block of blocks) {
    if (!isRecord(block) || block["type"] !== "tool_result") continue;
    const toolName = context.toolUseById.get(readString(block["tool_use_id"]));
    if (!toolName || !isEditToolName(toolName)) continue;
    if (!readBoolean(block["is_error"])) {
      context.stats.editSuccesses += 1;
      continue;
    }
    context.stats.editFailures += 1;
    const content = block["content"];
    const text =
      typeof content === "string" ? content : JSON.stringify(content ?? "");
    if (/not found|multiple|ambiguous|unique/i.test(text)) {
      context.stats.ambiguousEditErrors += 1;
    } else {
      context.stats.invalidEdits += 1;
    }
  }
}

function resolveCanonicalModel(
  modelUsage: unknown,
  fallbackModel: string,
): string {
  if (!isRecord(modelUsage)) return fallbackModel;
  const firstKey = Object.keys(modelUsage)[0];
  if (!firstKey) return fallbackModel;
  const entry = modelUsage[firstKey];
  if (isRecord(entry) && typeof entry["canonicalModel"] === "string") {
    return entry["canonicalModel"];
  }
  return firstKey;
}

function applyClaudeResultEvent(
  finalResult: Record<string, unknown>,
  context: { readonly stats: StrategyStats; readonly fallbackModel: string },
): { readonly modelId: string; readonly apiCostUsd: number } {
  const { stats } = context;
  stats.turns = readNumber(finalResult["num_turns"]);
  const usage = isRecord(finalResult["usage"]) ? finalResult["usage"] : {};
  const details = isRecord(usage["output_tokens_details"])
    ? usage["output_tokens_details"]
    : {};
  stats.inputTokens = readNumber(usage["input_tokens"]);
  stats.cachedInputTokens = readNumber(usage["cache_read_input_tokens"]);
  stats.cacheCreationTokens = readNumber(usage["cache_creation_input_tokens"]);
  stats.outputTokens = readNumber(usage["output_tokens"]);
  stats.reasoningTokens = readNumber(details["thinking_tokens"]);
  const apiCostUsd = readNumber(finalResult["total_cost_usd"]);
  const modelId = resolveCanonicalModel(
    finalResult["modelUsage"],
    context.fallbackModel,
  );
  if (readBoolean(finalResult["is_error"])) {
    stats.error = readString(
      finalResult["result"],
      readString(finalResult["subtype"], "claude-error"),
    ).slice(0, 300);
  }
  return { modelId, apiCostUsd };
}

function parseJsonLine(line: string): Record<string, unknown> | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  try {
    const parsed = parseJsonText(trimmed);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function handleStreamEvent(
  event: Record<string, unknown>,
  context: {
    readonly toolUseById: Map<string, string>;
    readonly stats: StrategyStats;
  },
): Record<string, unknown> | null {
  if (event["type"] === "result") return event;
  const msg = isRecord(event["message"]) ? event["message"] : null;
  const content = msg && Array.isArray(msg["content"]) ? msg["content"] : null;
  if (!content) return null;
  if (event["type"] === "assistant") processAssistantBlocks(content, context);
  else if (event["type"] === "user") processUserBlocks(content, context);
  return null;
}

function parseClaudeStream(
  stdout: string,
  context: { readonly stats: StrategyStats; readonly fallbackModel: string },
): { readonly modelId: string; readonly apiCostUsd: number } {
  const toolUseById = new Map<string, string>();
  let finalResult: Record<string, unknown> | null = null;
  for (const line of stdout.split(/\r?\n/)) {
    const event = parseJsonLine(line);
    if (!event) continue;
    const result = handleStreamEvent(event, {
      toolUseById,
      stats: context.stats,
    });
    if (result) finalResult = result;
  }
  if (!finalResult) {
    context.stats.error = "missing-claude-result-event";
    return { modelId: context.fallbackModel, apiCostUsd: 0 };
  }
  return applyClaudeResultEvent(finalResult, context);
}

function claudeErrorMessage(err: unknown): string {
  const errObj = isRecord(err) ? err : {};
  const stderr = errObj["stderr"];
  if (typeof stderr === "string" && stderr.length > 0)
    return stderr.slice(0, 400);
  if (err instanceof Error) return err.message.slice(0, 400);
  return "claude-exec-failed";
}

function buildClaudeArgs(
  input: StrategyRunInput,
  resolvedModel: string,
): string[] {
  return [
    "-p",
    "--safe-mode",
    "--model",
    resolvedModel,
    "--output-format",
    "stream-json",
    "--verbose",
    "--no-session-persistence",
    "--tools",
    "Read,Edit,Write,Bash",
    "--allowedTools",
    "Read,Edit,Write,Bash",
    "--permission-mode",
    "acceptEdits",
    "--effort",
    "low",
    "--max-budget-usd",
    String(input.budgets.maxBudgetUsd),
    renderTaskPrompt(input.task, input.promptTemplates),
  ];
}

export function extractClaudeErrorOutcome(
  err: unknown,
  context: { readonly stats: StrategyStats; readonly resolvedModel: string },
): StrategyRunOutput {
  const errObj = isRecord(err) ? err : {};
  const errStdout =
    typeof errObj["stdout"] === "string" ? errObj["stdout"] : "";
  let modelId = context.resolvedModel;
  let apiCostUsd = 0;
  if (errStdout.trim().length > 0) {
    const parsed = parseClaudeStream(errStdout, {
      stats: context.stats,
      fallbackModel: context.resolvedModel,
    });
    modelId = parsed.modelId;
    apiCostUsd = parsed.apiCostUsd;
  }
  const killed = Boolean(errObj["killed"]) && errObj["signal"] === "SIGKILL";
  if (killed || errObj["name"] === "AbortError") {
    context.stats.budgetExceeded = "wallTimeoutMs";
    context.stats.error = "budget:wall-time-exceeded";
  } else if (
    !context.stats.error ||
    context.stats.error === "missing-claude-result-event"
  ) {
    context.stats.error = claudeErrorMessage(err);
  }
  return { modelId, stats: context.stats, apiCostUsd };
}

async function runClaudeTask(
  input: StrategyRunInput,
  defaultModel: string,
): Promise<StrategyRunOutput> {
  const resolvedModel = input.modelId || defaultModel;
  const stats = createEmptyStats();
  try {
    const { stdout } = await execFileAsync(
      "claude",
      buildClaudeArgs(input, resolvedModel),
      {
        cwd: input.worktree.workDir,
        timeout: input.budgets.wallTimeoutMs,
        maxBuffer: 8 * 1024 * 1024,
        ...(input.signal === undefined ? {} : { signal: input.signal }),
        killSignal: "SIGKILL",
        env: buildFrontierClaudeEnv(process.env),
      },
    );
    const parsed = parseClaudeStream(stdout, {
      stats,
      fallbackModel: resolvedModel,
    });
    return { modelId: parsed.modelId, stats, apiCostUsd: parsed.apiCostUsd };
  } catch (err: unknown) {
    return extractClaudeErrorOutcome(err, { stats, resolvedModel });
  }
}

export function createFrontierClaudeStrategy(
  corpusManifest: CorpusManifest,
): BenchmarkStrategy {
  const cfg = corpusManifest.baselines["frontier-claude"];
  const defaultModel = cfg?.modelId ?? "claude-sonnet-4-6";
  return {
    id: "frontier-claude",
    adapterId: "anthropic-claude-cli-v1",
    description: cfg?.description ?? "Frontier Claude CLI comparator",
    provider: cfg?.provider ?? "anthropic-claude-cli",
    defaultModelId: defaultModel,
    defaultEndpoint: "claude-cli",
    toolNames: ["Read", "Edit", "Write", "Bash"],
    runTask: (input: StrategyRunInput): Promise<StrategyRunOutput> =>
      runClaudeTask(input, defaultModel),
  };
}

export function createNoopStrategy(): BenchmarkStrategy {
  return {
    id: "noop",
    adapterId: "deterministic-noop-v1",
    description:
      "Zero-edit deterministic baseline strategy for harness verification.",
    provider: "deterministic",
    defaultModelId: "noop",
    defaultEndpoint: null,
    toolNames: [],
    runTask(): Promise<StrategyRunOutput> {
      const stats = createEmptyStats();
      stats.turns = 1;
      return Promise.resolve({ modelId: "noop", stats, apiCostUsd: 0 });
    },
  };
}
