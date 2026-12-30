import { record } from "../protocol.ts";
import { ConsultantInferenceError } from "./limiter.ts";
import type {
  ConsultantChatMessage,
  ConsultantTiming,
  ConsultantUsage,
} from "./types.ts";

export {
  CircuitBreaker,
  ConcurrencyLimiter,
  ConsultantInferenceError,
  fallbackReasonFromError,
  type AcquireOptions,
  type LimiterStats,
} from "./limiter.ts";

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

function errorSummary(value: unknown): string {
  if (typeof value === "string") return value.slice(0, 200);
  const fields = record(value);
  if (typeof fields?.["message"] === "string")
    return fields["message"].slice(0, 200);
  return JSON.stringify(value).slice(0, 200);
}

interface SseAccumulator {
  content: string;
  finishReason: string | null;
  usage: unknown;
  chunks: number;
  sawDone: boolean;
  firstTokenAt: number | null;
  pendingEvent: string | null;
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

function assertNoPayloadError(
  fields: Readonly<Record<string, unknown>> | undefined,
  label: string,
): void {
  if (fields?.["error"] !== undefined && fields["error"] !== null)
    throw new ConsultantInferenceError(
      "HTTP_ERROR",
      `${label}: ${errorSummary(fields["error"])}`,
    );
}

function applySseJsonPayload(payload: string, state: SseAccumulator): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    throw new ConsultantInferenceError(
      "STREAM_TRUNCATED",
      "oMLX SSE stream contained malformed JSON payload.",
    );
  }
  const fields = record(parsed);
  if (fields === undefined)
    throw new ConsultantInferenceError(
      "STREAM_TRUNCATED",
      "oMLX SSE stream contained non-object JSON payload.",
    );
  assertNoPayloadError(fields, "oMLX SSE error payload");
  state.chunks += 1;
  if (fields["usage"] !== undefined) state.usage = fields["usage"];
  const choices = fields["choices"];
  const choice = Array.isArray(choices) ? record(choices[0]) : undefined;
  if (choice !== undefined) applyChoiceDelta(choice, state);
}

function applySseLine(line: string, state: SseAccumulator): void {
  if (line === "") {
    state.pendingEvent = null;
    return;
  }
  if (line.startsWith("event:")) {
    state.pendingEvent = line.slice(6).trim().toLowerCase();
    return;
  }
  if (!line.startsWith("data:")) return;
  const payload = line.slice(5).trim();
  if (state.pendingEvent === "error")
    throw new ConsultantInferenceError(
      "HTTP_ERROR",
      `oMLX SSE error event: ${payload.slice(0, 200)}`,
    );
  if (payload === "[DONE]") {
    state.sawDone = true;
    return;
  }
  applySseJsonPayload(payload, state);
}

async function cancelStream(
  target: { readonly cancel: (reason?: unknown) => Promise<void> },
  reason: unknown,
): Promise<void> {
  try {
    await target.cancel(reason);
  } catch {
    return;
  }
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
    pendingEvent: null,
  };
  let buffer = "";
  try {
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
  } catch (error) {
    await cancelStream(reader, error);
    throw error;
  } finally {
    reader.releaseLock();
  }
}

function parseJsonResponse(raw: unknown): {
  readonly content: string;
  readonly finishReason: string | null;
  readonly usage: unknown;
} {
  const fields = record(raw);
  assertNoPayloadError(fields, "oMLX JSON error payload");
  const choices = fields?.["choices"];
  const choice = Array.isArray(choices) ? record(choices[0]) : undefined;
  const message = record(choice?.["message"]);
  const content =
    typeof message?.["content"] === "string" ? message["content"].trim() : "";
  const finishReason =
    typeof choice?.["finish_reason"] === "string"
      ? choice["finish_reason"]
      : null;
  return { content, finishReason, usage: fields?.["usage"] };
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
  const content = settled.content.trim();
  if (settled.finishReason !== "stop")
    throw new ConsultantInferenceError(
      "STREAM_TRUNCATED",
      `Consultant completion ended with finish_reason=${String(settled.finishReason)} instead of stop.`,
    );
  if (content.length === 0)
    throw new ConsultantInferenceError(
      "STREAM_TRUNCATED",
      "Consultant returned an empty completion.",
    );
  const endedAt = performance.now();
  const totalMs = Number((endedAt - startedAt).toFixed(2));
  const ttftMs = Number(
    ((settled.firstTokenAt ?? endedAt) - startedAt).toFixed(2),
  );
  return {
    content,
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

async function cleanupFailedRequest(
  controller: AbortController,
  context: { readonly response: Response | undefined; readonly error: unknown },
): Promise<void> {
  if (!controller.signal.aborted) controller.abort(context.error);
  const body = context.response?.body;
  if (body !== null && body !== undefined && !body.locked)
    await cancelStream(body, context.error);
}

function isTimeoutAbort(controller: AbortController): boolean {
  const reason: unknown = controller.signal.reason;
  return (
    controller.signal.aborted &&
    reason instanceof ConsultantInferenceError &&
    reason.code === "TIMEOUT"
  );
}

async function readErrorSnippet(response: Response): Promise<string> {
  try {
    return (await response.text()).slice(0, 300);
  } catch {
    return "";
  }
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
  let response: Response | undefined;
  try {
    response = await input.fetchImpl(`${input.baseUrl}/chat/completions`, {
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
      redirect: "error",
      signal: controller.signal,
    });
    if (response.url !== "") assertLoopbackBaseUrl(response.url);
    if (!response.ok) {
      const snippet = await readErrorSnippet(response);
      throw new ConsultantInferenceError(
        "HTTP_ERROR",
        `oMLX HTTP ${String(response.status)}: ${snippet || response.statusText}`,
      );
    }
    return await settleResponse(response, startedAt);
  } catch (error) {
    const timedOut = isTimeoutAbort(controller);
    await cleanupFailedRequest(controller, { response, error });
    if (timedOut)
      throw new ConsultantInferenceError(
        "TIMEOUT",
        `Consultant request timed out after ${String(input.timeoutMs)}ms.`,
      );
    throw error;
  } finally {
    clearTimeout(timeoutHandle);
  }
}
