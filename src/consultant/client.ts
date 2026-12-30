import { BoundedConsultantCache, type ConsultantCacheStats } from "./cache.ts";
import {
  assertLoopbackBaseUrl,
  ConcurrencyLimiter,
  ConsultantInferenceError,
  streamOmlxCompletion,
  type LimiterStats,
} from "./omlx.ts";
import {
  computeConsultantCacheKey,
  loadConsultantPacks,
  sha256Hex,
} from "./packs.ts";
import { canonicalizeConsultantJson, mergePackCitations } from "./prompts.ts";
import {
  buildConsultantMessages,
  cachedHitResponse,
  clampInteger,
  refusalAnswer,
  snippetsOnlyAnswer,
} from "./responses.ts";
import { consultPacks } from "./router.ts";
import {
  CONSULTANT_LIMITS,
  DEFAULT_CONSULTANT_BASE_URL,
  DEFAULT_CONSULTANT_MODEL_ID,
  type ActiveConsultantMode,
  type ConsultantAnswer,
  type ConsultantCacheKey,
  type ConsultantDomain,
  type ConsultantFallbackReason,
  type ConsultantPack,
  type PackConsultResult,
} from "./types.ts";

export interface ConsultantClientOptions {
  readonly baseUrl?: string | undefined;
  readonly modelId?: string | undefined;
  readonly tokenizerRev?: string | undefined;
  readonly authHeader?: string | null | undefined;
  readonly packsDirectory?: string | undefined;
  readonly packs?: ReadonlyMap<ConsultantDomain, ConsultantPack> | undefined;
  readonly maxConcurrentRequests?: number | undefined;
  readonly defaultTimeoutMs?: number | undefined;
  readonly maxOutputTokens?: number | undefined;
  readonly cacheMaxEntries?: number | undefined;
  readonly cacheMaxBytes?: number | undefined;
  readonly concurrencyPolicy?: "queue" | "fail-fast" | undefined;
  readonly circuitBreakerThreshold?: number | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
}

export interface ConsultRequest {
  readonly question: string;
  readonly optionalDomain?: string | null | undefined;
  readonly mode?: ActiveConsultantMode | undefined;
  readonly maxSnippets?: number | undefined;
  readonly prefixNonce?: string | null | undefined;
  readonly cachePolicy?: "use-cache" | "bypass-cache" | undefined;
  readonly timeoutMs?: number | undefined;
  readonly maxOutputTokens?: number | undefined;
  readonly tools?: unknown;
}

export interface ConsultantConfigSummary {
  readonly baseUrl: string;
  readonly modelId: string;
  readonly tokenizerRev: string;
  readonly maxConcurrentRequests: number;
  readonly defaultTimeoutMs: number;
  readonly maxOutputTokens: number;
  readonly readOnly: true;
  readonly toolsEnabled: false;
}

export interface ConsultantClient {
  readonly consult: (request: ConsultRequest) => Promise<ConsultantAnswer>;
  readonly getCacheStats: () => ConsultantCacheStats;
  readonly getLimiterStats: () => LimiterStats;
  readonly getConfigSummary: () => ConsultantConfigSummary;
  readonly resetCircuitBreaker: () => void;
  readonly clearCache: () => void;
}

interface ClientRuntime {
  readonly baseUrl: string;
  readonly modelId: string;
  readonly tokenizerRev: string;
  readonly maxConcurrentRequests: number;
  readonly defaultTimeoutMs: number;
  readonly maxOutputTokens: number;
  readonly circuitBreakerThreshold: number;
  readonly concurrencyPolicy: "queue" | "fail-fast";
  readonly fetchImpl: typeof fetch;
  readonly authHeader: string | null;
  readonly packs: ReadonlyMap<ConsultantDomain, ConsultantPack>;
  readonly limiter: ConcurrencyLimiter;
  readonly cache: BoundedConsultantCache;
  consecutiveFailures: number;
}

interface InferenceCall {
  readonly mode: Exclude<ActiveConsultantMode, "snippets_only">;
  readonly question: string;
  readonly routed: PackConsultResult;
  readonly pack: ConsultantPack;
  readonly cacheKey: ConsultantCacheKey;
  readonly responseKey: string;
  readonly request: ConsultRequest;
}

function fallbackReasonFromError(error: unknown): ConsultantFallbackReason {
  if (!(error instanceof ConsultantInferenceError)) return "inference_error";
  if (error.code === "STREAM_TRUNCATED") return "stream_truncated";
  if (error.code === "TIMEOUT") return "timeout";
  if (error.code === "CONCURRENCY") return "concurrency_limit";
  return "inference_error";
}

async function callModel(
  runtime: ClientRuntime,
  call: InferenceCall,
): Promise<ConsultantAnswer> {
  const { mode, question, routed, pack, cacheKey, responseKey, request } = call;
  const llm = await streamOmlxCompletion({
    fetchImpl: runtime.fetchImpl,
    baseUrl: runtime.baseUrl,
    authHeader: runtime.authHeader,
    modelId: runtime.modelId,
    messages: buildConsultantMessages(mode, {
      pack,
      question,
      routed,
      prefixNonce: request.prefixNonce,
    }),
    maxTokens: clampInteger(request.maxOutputTokens, {
      fallback: runtime.maxOutputTokens,
      min: CONSULTANT_LIMITS.minOutputTokens,
      max: CONSULTANT_LIMITS.maxOutputTokens,
    }),
    timeoutMs: clampInteger(request.timeoutMs, {
      fallback: runtime.defaultTimeoutMs,
      min: CONSULTANT_LIMITS.minTimeoutMs,
      max: CONSULTANT_LIMITS.maxTimeoutMs,
    }),
  });
  runtime.consecutiveFailures = 0;
  const answer: ConsultantAnswer = {
    status: "ok",
    readOnly: true,
    mode,
    domain: routed.domain,
    routing: routed.routing,
    answer: llm.content,
    snippets: routed.snippets,
    citations: mergePackCitations(pack, {
      routedCitations: routed.citations,
      answerText: llm.content,
    }),
    uncertaintyNotice: routed.uncertaintyNotice,
    cacheKey,
    localCacheHit: false,
    llmCalled: true,
    degraded: false,
    finishReason: llm.finishReason,
    usage: llm.usage,
    timing: llm.timing,
  };
  runtime.cache.setResponse(responseKey, answer);
  return answer;
}

async function runInference(
  runtime: ClientRuntime,
  call: InferenceCall,
): Promise<ConsultantAnswer> {
  const { mode, routed, cacheKey } = call;
  if (runtime.consecutiveFailures >= runtime.circuitBreakerThreshold)
    return snippetsOnlyAnswer({
      mode,
      routed,
      cacheKey,
      fallback: {
        reason: "circuit_breaker_open",
        detail: `Circuit breaker open after ${String(runtime.consecutiveFailures)} consecutive failures.`,
      },
    });
  let release: () => void;
  try {
    release = await runtime.limiter.acquire(runtime.concurrencyPolicy);
  } catch (error) {
    const detail = error instanceof Error ? error.message : "concurrency";
    return snippetsOnlyAnswer({
      mode,
      routed,
      cacheKey,
      fallback: { reason: "concurrency_limit", detail },
    });
  }
  try {
    return await callModel(runtime, call);
  } catch (error) {
    runtime.consecutiveFailures += 1;
    const detail = error instanceof Error ? error.message : "inference-error";
    return snippetsOnlyAnswer({
      mode,
      routed,
      cacheKey,
      fallback: { reason: fallbackReasonFromError(error), detail },
    });
  } finally {
    release();
  }
}

function cachedAnswer(
  runtime: ClientRuntime,
  input: {
    readonly responseKey: string;
    readonly cachePolicy: ConsultRequest["cachePolicy"];
  },
): ConsultantAnswer | null {
  if (input.cachePolicy === "bypass-cache") return null;
  const cached = runtime.cache.getResponse(input.responseKey);
  return cached === null ? null : cachedHitResponse(cached);
}

async function executeConsult(
  runtime: ClientRuntime,
  request: ConsultRequest,
): Promise<ConsultantAnswer> {
  const mode: ActiveConsultantMode = request.mode ?? "targeted_excerpts";
  if (request.tools !== undefined && request.tools !== null)
    return refusalAnswer(mode, {
      status: "refused_unsafe",
      domain: "unknown",
      routing: null,
      uncertaintyNotice:
        "Refused: specialist consultant is strictly read-only and never accepts tool declarations.",
    });
  const routed = consultPacks(runtime.packs, {
    question: request.question,
    optionalDomain: request.optionalDomain,
    maxSnippets: request.maxSnippets,
  });
  if (routed.status !== "ok" || routed.pack === null)
    return refusalAnswer(mode, {
      status: routed.status === "ok" ? "skip-domain-gate" : routed.status,
      domain: routed.domain,
      routing: routed.routing,
      uncertaintyNotice: routed.uncertaintyNotice,
    });
  const pack = routed.pack;
  const cacheKey = computeConsultantCacheKey({
    modelId: runtime.modelId,
    tokenizerRev: runtime.tokenizerRev,
    packId: pack.pack_id,
    packSha256: pack.pack_sha256,
  });
  runtime.cache.invalidateStaleVersions(cacheKey.tuple);
  if (mode === "snippets_only")
    return snippetsOnlyAnswer({ mode, routed, cacheKey });
  const trimmedQuestion = request.question.trim();
  const responseKey = sha256Hex(
    canonicalizeConsultantJson({
      prefixKey: cacheKey.key,
      mode,
      snippetIds: routed.snippets.map((item) => item.entryId),
      question: trimmedQuestion,
      prefixNonce: request.prefixNonce ?? null,
    }),
  );
  const hit = cachedAnswer(runtime, {
    responseKey,
    cachePolicy: request.cachePolicy,
  });
  if (hit !== null) return hit;
  return await runInference(runtime, {
    mode,
    question: trimmedQuestion,
    routed,
    pack,
    cacheKey,
    responseKey,
    request,
  });
}

function buildRuntime(options: ConsultantClientOptions): ClientRuntime {
  const maxConcurrentRequests = clampInteger(options.maxConcurrentRequests, {
    fallback: CONSULTANT_LIMITS.maxConcurrentRequests,
    min: 1,
    max: CONSULTANT_LIMITS.maxConcurrentRequests,
  });
  return {
    baseUrl: assertLoopbackBaseUrl(
      options.baseUrl ?? DEFAULT_CONSULTANT_BASE_URL,
    ),
    modelId: options.modelId ?? DEFAULT_CONSULTANT_MODEL_ID,
    tokenizerRev: options.tokenizerRev ?? "tokrev-v1:default",
    maxConcurrentRequests,
    defaultTimeoutMs: clampInteger(options.defaultTimeoutMs, {
      fallback: CONSULTANT_LIMITS.defaultTimeoutMs,
      min: CONSULTANT_LIMITS.minTimeoutMs,
      max: CONSULTANT_LIMITS.maxTimeoutMs,
    }),
    maxOutputTokens: clampInteger(options.maxOutputTokens, {
      fallback: CONSULTANT_LIMITS.maxOutputTokens,
      min: CONSULTANT_LIMITS.minOutputTokens,
      max: CONSULTANT_LIMITS.maxOutputTokens,
    }),
    circuitBreakerThreshold: clampInteger(options.circuitBreakerThreshold, {
      fallback: CONSULTANT_LIMITS.circuitBreakerThreshold,
      min: 1,
      max: 20,
    }),
    concurrencyPolicy: options.concurrencyPolicy ?? "queue",
    fetchImpl: options.fetchImpl ?? globalThis.fetch,
    authHeader: options.authHeader ?? null,
    packs: options.packs ?? loadConsultantPacks(options.packsDirectory),
    limiter: new ConcurrencyLimiter(maxConcurrentRequests),
    cache: new BoundedConsultantCache({
      maxEntries: options.cacheMaxEntries,
      maxBytes: options.cacheMaxBytes,
    }),
    consecutiveFailures: 0,
  };
}

export function createConsultantClient(
  options: ConsultantClientOptions = {},
): ConsultantClient {
  const runtime = buildRuntime(options);
  const client: ConsultantClient = {
    consult: (request) => executeConsult(runtime, request),
    getCacheStats: () => runtime.cache.stats(),
    getLimiterStats: () => runtime.limiter.stats(),
    getConfigSummary: () => ({
      baseUrl: runtime.baseUrl,
      modelId: runtime.modelId,
      tokenizerRev: runtime.tokenizerRev,
      maxConcurrentRequests: runtime.maxConcurrentRequests,
      defaultTimeoutMs: runtime.defaultTimeoutMs,
      maxOutputTokens: runtime.maxOutputTokens,
      readOnly: true,
      toolsEnabled: false,
    }),
    resetCircuitBreaker: () => {
      runtime.consecutiveFailures = 0;
    },
    clearCache: () => {
      runtime.cache.clear();
    },
  };
  return Object.freeze(client);
}
