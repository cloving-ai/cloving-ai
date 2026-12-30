import { record } from "../protocol.ts";
import {
  CONSULTANT_LIMITS,
  type ConsultantChatMessage,
  type ConsultantTiming,
  type ConsultantUsage,
} from "./types.ts";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

export type ChatMessage = ConsultantChatMessage;

export interface StreamCompletionInput {
  readonly fetchImpl: typeof fetch;
  readonly baseUrl: string;
  readonly authHeader: string | null;
  readonly modelId: string;
  readonly messages: readonly ChatMessage[];
  readonly maxTokens: number;
  readonly timeoutMs: number;
}

export interface StreamCompletionResult {
  readonly content: string;
  readonly finishReason: string | null;
  readonly chunks: number;
  readonly usage: ConsultantUsage;
  readonly timing: ConsultantTiming;
}

export interface LimiterStats {
  readonly maxConcurrent: number;
  readonly active: number;
  readonly peakActive: number;
  readonly queued: number;
  readonly queuedTotal: number;
  readonly rejected: number;
}

export class ConsultantInferenceError extends Error {
  readonly code: "TIMEOUT" | "STREAM_TRUNCATED" | "HTTP_ERROR" | "CONCURRENCY";

  constructor(
    code: "TIMEOUT" | "STREAM_TRUNCATED" | "HTTP_ERROR" | "CONCURRENCY",
    message: string,
  ) {
    super(message);
    this.code = code;
  }
}

export function assertLoopbackBaseUrl(baseUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new Error(`invalid-consultant-url: ${baseUrl}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
    throw new Error(`unsupported-consultant-protocol: ${parsed.protocol}`);
  if (!LOOPBACK_HOSTS.has(parsed.hostname))
    throw new Error(
      `non-loopback-consultant-url: refused '${parsed.hostname}'; specialist consultant only connects to loopback hosts.`,
    );
  return parsed.toString().replace(/\/+$/, "");
}

export class ConcurrencyLimiter {
  readonly maxConcurrent: number;
  #active = 0;
  #peakActive = 0;
  #rejected = 0;
  #queuedTotal = 0;
  readonly #waitQueue: (() => void)[] = [];

  constructor(maxConcurrent: number = CONSULTANT_LIMITS.maxConcurrentRequests) {
    const requested = Math.floor(maxConcurrent);
    this.maxConcurrent = Math.max(
      1,
      Math.min(CONSULTANT_LIMITS.maxConcurrentRequests, requested),
    );
  }

  async acquire(mode: "queue" | "fail-fast" = "queue"): Promise<() => void> {
    if (this.#active < this.maxConcurrent) return this.#enter();
    if (mode === "fail-fast") {
      this.#rejected += 1;
      throw new ConsultantInferenceError(
        "CONCURRENCY",
        `Consultant concurrency limit reached (${String(this.maxConcurrent)} active requests).`,
      );
    }
    this.#queuedTotal += 1;
    await new Promise<void>((resolve) => {
      this.#waitQueue.push(resolve);
    });
    return this.#enter();
  }

  stats(): LimiterStats {
    return {
      maxConcurrent: this.maxConcurrent,
      active: this.#active,
      peakActive: this.#peakActive,
      queued: this.#waitQueue.length,
      queuedTotal: this.#queuedTotal,
      rejected: this.#rejected,
    };
  }

  #enter(): () => void {
    this.#active += 1;
    if (this.#active > this.#peakActive) this.#peakActive = this.#active;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.#active = Math.max(0, this.#active - 1);
      const next = this.#waitQueue.shift();
      if (next !== undefined) next();
    };
  }
}

function numericField(
  fields: Readonly<Record<string, unknown>> | undefined,
  key: string,
): number {
  const value = fields?.[key];
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function extractUsage(raw: unknown): ConsultantUsage {
  const fields = record(raw);
  const details = record(fields?.["prompt_tokens_details"]);
  const promptTokens = numericField(fields, "prompt_tokens");
  const completionTokens = numericField(fields, "completion_tokens");
  const cachedTokens =
    numericField(details, "cached_tokens") ||
    numericField(fields, "cached_tokens");
  const totalTokens =
    numericField(fields, "total_tokens") || promptTokens + completionTokens;
  const cacheHitRatio =
    promptTokens > 0 ? Number((cachedTokens / promptTokens).toFixed(4)) : 0;
  return {
    promptTokens,
    cachedTokens,
    uncachedPromptTokens: Math.max(0, promptTokens - cachedTokens),
    cacheHitRatio,
    completionTokens,
    totalTokens,
  };
}

interface SseAccumulator {
  content: string;
  finishReason: string | null;
  usage: unknown;
  chunks: number;
  sawDone: boolean;
  firstTokenAt: number | null;
}

function applyChoiceDelta(
  choice: Readonly<Record<string, unknown>>,
  state: SseAccumulator,
): void {
  const delta = record(choice["delta"]);
  const piece = typeof delta?.["content"] === "string" ? delta["content"] : "";
  if (state.firstTokenAt === null && piece.length > 0)
    state.firstTokenAt = performance.now();
  state.content += piece;
  if (typeof choice["finish_reason"] === "string")
    state.finishReason = choice["finish_reason"];
}

function applySseLine(line: string, state: SseAccumulator): void {
  if (!line.startsWith("data:")) return;
  const payload = line.slice(5).trim();
  if (payload === "[DONE]") {
    state.sawDone = true;
    return;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    return;
  }
  const fields = record(parsed);
  if (fields === undefined) return;
  state.chunks += 1;
  if (fields["usage"] !== undefined) state.usage = fields["usage"];
  const choices = fields["choices"];
  const choice = Array.isArray(choices) ? record(choices[0]) : undefined;
  if (choice !== undefined) applyChoiceDelta(choice, state);
}

async function readSseResponse(
  body: ReadableStream<Uint8Array>,
): Promise<SseAccumulator> {
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8");
  const state: SseAccumulator = {
    content: "",
    finishReason: null,
    usage: undefined,
    chunks: 0,
    sawDone: false,
    firstTokenAt: null,
  };
  let buffer = "";
  for (;;) {
    const step = await reader.read();
    if (step.done) break;
    buffer += decoder.decode(step.value, { stream: true });
    let newlineIndex = buffer.indexOf("\n");
    while (newlineIndex !== -1) {
      applySseLine(buffer.slice(0, newlineIndex).trim(), state);
      buffer = buffer.slice(newlineIndex + 1);
      newlineIndex = buffer.indexOf("\n");
    }
  }
  const trailing = buffer.trim();
  if (trailing.length > 0) applySseLine(trailing, state);
  if (!state.sawDone && state.finishReason === null)
    throw new ConsultantInferenceError(
      "STREAM_TRUNCATED",
      `SSE stream terminated prematurely without finish_reason or [DONE] (${String(state.chunks)} chunks).`,
    );
  return state;
}

function parseJsonResponse(raw: unknown): {
  readonly content: string;
  readonly finishReason: string | null;
  readonly usage: unknown;
} {
  const fields = record(raw);
  const choices = fields?.["choices"];
  const choice = Array.isArray(choices) ? record(choices[0]) : undefined;
  const message = record(choice?.["message"]);
  return {
    content:
      typeof message?.["content"] === "string" ? message["content"].trim() : "",
    finishReason:
      typeof choice?.["finish_reason"] === "string"
        ? choice["finish_reason"]
        : null,
    usage: fields?.["usage"],
  };
}

async function settleResponse(
  response: Response,
  startedAt: number,
): Promise<StreamCompletionResult> {
  const contentType = response.headers.get("content-type") ?? "";
  const settled =
    contentType.includes("application/json") || response.body === null
      ? {
          ...parseJsonResponse(await response.json()),
          chunks: 1,
          firstTokenAt: performance.now(),
        }
      : await readSseResponse(response.body);
  const endedAt = performance.now();
  const totalMs = Number((endedAt - startedAt).toFixed(2));
  const ttftMs = Number(
    ((settled.firstTokenAt ?? endedAt) - startedAt).toFixed(2),
  );
  return {
    content: settled.content.trim(),
    finishReason: settled.finishReason,
    chunks: settled.chunks,
    usage: extractUsage(settled.usage),
    timing: {
      ttftMs,
      decodeMs: Number(Math.max(0, totalMs - ttftMs).toFixed(2)),
      totalMs,
    },
  };
}

function buildHeaders(authHeader: string | null): Record<string, string> {
  return {
    "Content-Type": "application/json",
    Accept: "text/event-stream",
    ...(authHeader === null ? {} : { Authorization: authHeader }),
  };
}

export async function streamOmlxCompletion(
  input: StreamCompletionInput,
): Promise<StreamCompletionResult> {
  const controller = new AbortController();
  const timeoutHandle = setTimeout(() => {
    controller.abort(
      new ConsultantInferenceError(
        "TIMEOUT",
        `Consultant request timed out after ${String(input.timeoutMs)}ms.`,
      ),
    );
  }, input.timeoutMs);
  const startedAt = performance.now();
  try {
    const response = await input.fetchImpl(
      `${input.baseUrl}/chat/completions`,
      {
        method: "POST",
        headers: buildHeaders(input.authHeader),
        body: JSON.stringify({
          model: input.modelId,
          messages: input.messages,
          max_tokens: input.maxTokens,
          temperature: 0,
          stream: true,
          stream_options: { include_usage: true },
          chat_template_kwargs: { enable_thinking: false },
        }),
        signal: controller.signal,
      },
    );
    if (!response.ok) {
      const snippet = (await response.text().catch(() => "")).slice(0, 300);
      throw new ConsultantInferenceError(
        "HTTP_ERROR",
        `oMLX HTTP ${String(response.status)}: ${snippet || response.statusText}`,
      );
    }
    return await settleResponse(response, startedAt);
  } catch (error) {
    if (controller.signal.aborted)
      throw new ConsultantInferenceError(
        "TIMEOUT",
        `Consultant request timed out after ${String(input.timeoutMs)}ms.`,
      );
    throw error;
  } finally {
    clearTimeout(timeoutHandle);
  }
}
