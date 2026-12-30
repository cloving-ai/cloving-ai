import {
  isRecord,
  parseJsonText,
  readBoolean,
  readNumber,
  readString,
} from "./json-decode.ts";
import type { StrategyRunOutput, StrategyStats } from "./types.ts";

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

function applyPartialAssistantUsage(
  msg: Record<string, unknown>,
  context: {
    readonly stats: StrategyStats;
    readonly seenAssistantIds: Set<string>;
  },
): void {
  const msgId = typeof msg["id"] === "string" ? msg["id"] : null;
  if (msgId && context.seenAssistantIds.has(msgId)) return;
  if (msgId) context.seenAssistantIds.add(msgId);
  context.stats.turns += 1;
  const usage = isRecord(msg["usage"]) ? msg["usage"] : null;
  if (!usage) return;
  context.stats.inputTokens += readNumber(usage["input_tokens"]);
  context.stats.cachedInputTokens += readNumber(
    usage["cache_read_input_tokens"],
  );
  context.stats.cacheCreationTokens += readNumber(
    usage["cache_creation_input_tokens"],
  );
  context.stats.outputTokens += readNumber(usage["output_tokens"]);
}

function handleStreamEvent(
  event: Record<string, unknown>,
  context: {
    readonly toolUseById: Map<string, string>;
    readonly seenAssistantIds: Set<string>;
    readonly stats: StrategyStats;
  },
): Record<string, unknown> | null {
  if (event["type"] === "result") return event;
  const msg = isRecord(event["message"]) ? event["message"] : null;
  if (!msg) return null;
  if (event["type"] === "assistant") {
    applyPartialAssistantUsage(msg, {
      stats: context.stats,
      seenAssistantIds: context.seenAssistantIds,
    });
  }
  const content = Array.isArray(msg["content"]) ? msg["content"] : null;
  if (!content) return null;
  if (event["type"] === "assistant") processAssistantBlocks(content, context);
  else if (event["type"] === "user") processUserBlocks(content, context);
  return null;
}

export interface ClaudeStreamAccumulator {
  readonly feedChunk: (chunk: string) => void;
  readonly finish: () => {
    readonly modelId: string;
    readonly apiCostUsd: number;
  };
}

export function createClaudeStreamAccumulator(context: {
  readonly stats: StrategyStats;
  readonly fallbackModel: string;
}): ClaudeStreamAccumulator {
  const toolUseById = new Map<string, string>();
  const seenAssistantIds = new Set<string>();
  let buffer = "";
  let finalResult: Record<string, unknown> | null = null;
  const consumeLine = (line: string): void => {
    const event = parseJsonLine(line);
    if (!event) return;
    const result = handleStreamEvent(event, {
      toolUseById,
      seenAssistantIds,
      stats: context.stats,
    });
    if (!result) return;
    finalResult = result;
    const applied = applyClaudeResultEvent(result, context);
    context.stats.apiCostUsd = applied.apiCostUsd;
  };
  return {
    feedChunk(chunk: string): void {
      buffer += chunk;
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) consumeLine(line);
    },
    finish(): { readonly modelId: string; readonly apiCostUsd: number } {
      if (buffer.trim().length > 0) consumeLine(buffer);
      buffer = "";
      if (!finalResult) {
        context.stats.error =
          context.stats.error ?? "missing-claude-result-event";
        return {
          modelId: context.fallbackModel,
          apiCostUsd: context.stats.apiCostUsd ?? 0,
        };
      }
      const applied = applyClaudeResultEvent(finalResult, context);
      context.stats.apiCostUsd = applied.apiCostUsd;
      return applied;
    },
  };
}

function claudeErrorMessage(err: unknown): string {
  const errObj = isRecord(err) ? err : {};
  const stderr = errObj["stderr"];
  if (typeof stderr === "string" && stderr.length > 0) {
    return stderr.slice(0, 400);
  }
  if (err instanceof Error) return err.message.slice(0, 400);
  return "claude-exec-failed";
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
    const acc = createClaudeStreamAccumulator({
      stats: context.stats,
      fallbackModel: context.resolvedModel,
    });
    acc.feedChunk(errStdout);
    const parsed = acc.finish();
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
