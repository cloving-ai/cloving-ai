import { isRecord, readNumber, readString } from "./json-decode.ts";
import type { StrategySampling, StrategyStats } from "./types.ts";
import type { ToolDefinition } from "./worker-edit.ts";

export interface ChatToolCall {
  readonly id: string;
  readonly type: string;
  readonly function: {
    readonly name: string;
    readonly arguments: string;
  };
}

export interface ChatMessage {
  readonly role: "system" | "user" | "assistant" | "tool";
  readonly content: string;
  readonly tool_calls?: readonly ChatToolCall[];
  readonly tool_call_id?: string;
}

export interface ModelCallInput {
  readonly endpoint: string;
  readonly apiKey: string;
  readonly model: string;
  readonly messages: readonly ChatMessage[];
  readonly tools: readonly ToolDefinition[];
  readonly maxTokens: number;
  readonly sampling: StrategySampling;
  readonly signal: AbortSignal;
}

export async function callOpenAiChat(input: ModelCallInput): Promise<unknown> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (input.apiKey) headers["Authorization"] = `Bearer ${input.apiKey}`;
  const payload: Record<string, unknown> = {
    model: input.model,
    temperature: input.sampling.temperature,
    max_tokens: input.maxTokens,
    messages: input.messages,
    tools: input.tools,
    tool_choice: "auto",
  };
  if (Number.isFinite(input.sampling.seed))
    payload["seed"] = input.sampling.seed;
  if (Number.isFinite(input.sampling.topP) && input.sampling.topP !== 1) {
    payload["top_p"] = input.sampling.topP;
  }
  const resp = await fetch(input.endpoint, {
    method: "POST",
    headers,
    signal: input.signal,
    body: JSON.stringify(payload),
  });
  if (!resp.ok) {
    const body = await resp.text().catch(() => "");
    throw new Error(
      `provider-http-${String(resp.status)}: ${body.slice(0, 300)}`,
    );
  }
  return resp.json();
}

function decodeToolCalls(raw: unknown): ChatToolCall[] {
  if (!Array.isArray(raw)) return [];
  const calls: ChatToolCall[] = [];
  for (const item of raw) {
    if (!isRecord(item) || !isRecord(item["function"])) continue;
    const fn = item["function"];
    calls.push({
      id: readString(item["id"]),
      type: readString(item["type"], "function"),
      function: {
        name: readString(fn["name"]),
        arguments: readString(fn["arguments"]),
      },
    });
  }
  return calls;
}

export function extractFirstChoice(raw: unknown): {
  readonly content: string;
  readonly toolCalls: readonly ChatToolCall[];
} | null {
  if (!isRecord(raw) || !Array.isArray(raw["choices"])) return null;
  const first: unknown = raw["choices"][0];
  if (!isRecord(first) || !isRecord(first["message"])) return null;
  const msg = first["message"];
  return {
    content: readString(msg["content"]),
    toolCalls: decodeToolCalls(msg["tool_calls"]),
  };
}

export function recordUsage(stats: StrategyStats, raw: unknown): void {
  if (!isRecord(raw) || !isRecord(raw["usage"])) return;
  const usage = raw["usage"];
  const promptDetails = isRecord(usage["prompt_tokens_details"])
    ? usage["prompt_tokens_details"]
    : {};
  const completionDetails = isRecord(usage["completion_tokens_details"])
    ? usage["completion_tokens_details"]
    : {};
  const promptTotal = readNumber(
    usage["prompt_tokens"],
    readNumber(usage["input_tokens"]),
  );
  const cached = readNumber(promptDetails["cached_tokens"]);
  const completion = readNumber(
    usage["completion_tokens"],
    readNumber(usage["output_tokens"]),
  );
  const reasoning = readNumber(completionDetails["reasoning_tokens"]);
  stats.inputTokens += Math.max(0, promptTotal - cached);
  stats.cachedInputTokens += cached;
  stats.outputTokens += completion;
  stats.reasoningTokens += reasoning;
}

interface RetryContext {
  readonly callModel: (input: ModelCallInput) => Promise<unknown>;
  readonly deadline: number;
  readonly wallTimeoutMs: number;
  readonly signal: AbortSignal | undefined;
  readonly stats: StrategyStats;
}

async function singleModelAttempt(
  request: Omit<ModelCallInput, "signal">,
  context: RetryContext,
): Promise<unknown> {
  const remaining = context.deadline - Date.now();
  const controller = new AbortController();
  const onAbort = (): void => {
    controller.abort();
  };
  context.signal?.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(
    onAbort,
    Math.min(remaining, Math.max(90_000, context.wallTimeoutMs)),
  );
  try {
    const res = await context.callModel({
      ...request,
      signal: controller.signal,
    });
    if (!extractFirstChoice(res)) {
      throw new Error(`empty-choice: ${JSON.stringify(res).slice(0, 240)}`);
    }
    return res;
  } finally {
    clearTimeout(timer);
    context.signal?.removeEventListener("abort", onAbort);
  }
}

function handleAttemptFailure(
  err: unknown,
  meta: { readonly attempt: number; readonly context: RetryContext },
): { readonly stop: boolean; readonly waitMs: number } {
  const { context } = meta;
  if (context.signal?.aborted || Date.now() >= context.deadline) {
    context.stats.budgetExceeded = "wallTimeoutMs";
    context.stats.error = "budget:wall-time-exceeded";
    return { stop: true, waitMs: 0 };
  }
  const errMsg = err instanceof Error ? err.message : String(err);
  if (meta.attempt === 4) {
    context.stats.error = errMsg;
    return { stop: true, waitMs: 0 };
  }
  context.stats.apiRetries += 1;
  const waitMs = /memory guard|empty-choice/i.test(errMsg)
    ? 4000 * (meta.attempt + 1)
    : 1500 * (meta.attempt + 1);
  if (Date.now() + waitMs >= context.deadline) {
    context.stats.budgetExceeded = "wallTimeoutMs";
    context.stats.error = "budget:wall-time-exceeded";
    return { stop: true, waitMs: 0 };
  }
  return { stop: false, waitMs };
}

export async function callModelWithRetries(
  request: Omit<ModelCallInput, "signal">,
  context: RetryContext,
): Promise<unknown> {
  for (let attempt = 0; attempt < 5; attempt++) {
    if (context.deadline - Date.now() <= 250 || context.signal?.aborted) {
      context.stats.budgetExceeded = "wallTimeoutMs";
      context.stats.error = "budget:wall-time-exceeded";
      return null;
    }
    try {
      return await singleModelAttempt(request, context);
    } catch (err: unknown) {
      const outcome = handleAttemptFailure(err, { attempt, context });
      if (outcome.stop) return null;
      await new Promise((resolveWait) =>
        setTimeout(resolveWait, outcome.waitMs),
      );
    }
  }
  return null;
}
