import { homedir } from "node:os";
import { BoundedConsultantCache, type ConsultantCacheStats } from "./cache.ts";
import {
  assertLoopbackBaseUrl,
  CircuitBreaker,
  ConcurrencyLimiter,
  fallbackReasonFromError,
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
  type ConsultantClientOptions,
  type ConsultantConfigSummary,
  type ConsultantDomain,
  type ConsultantPack,
  type ConsultRequest,
  type PackConsultResult,
} from "./types.ts";

export type {
  ConsultantClientOptions,
  ConsultantConfigSummary,
  ConsultRequest,
} from "./types.ts";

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
  readonly concurrencyPolicy: "queue" | "fail-fast";
  readonly homeDirectory: string;
  readonly fetchImpl: typeof fetch;
  readonly authHeader: string | null;
  readonly packs: ReadonlyMap<ConsultantDomain, ConsultantPack>;
  readonly limiter: ConcurrencyLimiter;
  readonly breaker: CircuitBreaker;
  readonly cache: BoundedConsultantCache;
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

function circuitOpenFallback(
  runtime: ClientRuntime,
  call: InferenceCall,
): ConsultantAnswer {
  return snippetsOnlyAnswer({
    mode: call.mode,
    routed: call.routed,
    cacheKey: call.cacheKey,
    fallback: {
      reason: "circuit_breaker_open",
      detail: `Circuit breaker open after ${String(runtime.breaker.failures())} consecutive failures.`,
      llmAttempted: "no",
    },
  });
}

async function callModel(
  runtime: ClientRuntime,
  input: { readonly call: InferenceCall; readonly timeoutMs: number },
): Promise<ConsultantAnswer> {
  const { mode, question, routed, pack, cacheKey, responseKey, request } =
    input.call;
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
    timeoutMs: input.timeoutMs,
  });
  runtime.breaker.recordSuccess();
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

async function executeAcquiredInference(
  runtime: ClientRuntime,
  input: { readonly call: InferenceCall; readonly deadlineAt: number },
): Promise<ConsultantAnswer> {
  const { call, deadlineAt } = input;
  const state = runtime.breaker.state(performance.now());
  if (state === "open") return circuitOpenFallback(runtime, call);
  const remainingMs = Math.floor(deadlineAt - performance.now());
  if (remainingMs <= 0)
    return snippetsOnlyAnswer({
      mode: call.mode,
      routed: call.routed,
      cacheKey: call.cacheKey,
      fallback: {
        reason: "timeout",
        detail: "Consultant request deadline expired while waiting in queue.",
        llmAttempted: "no",
      },
    });
  if (state === "half-open") runtime.breaker.beginHalfOpenProbe();
  try {
    return await callModel(runtime, { call, timeoutMs: remainingMs });
  } catch (error) {
    runtime.breaker.recordFailure(performance.now());
    const detail = error instanceof Error ? error.message : "inference-error";
    return snippetsOnlyAnswer({
      mode: call.mode,
      routed: call.routed,
      cacheKey: call.cacheKey,
      fallback: {
        reason: fallbackReasonFromError(error),
        detail,
        llmAttempted: "yes",
      },
    });
  } finally {
    if (state === "half-open") runtime.breaker.endHalfOpenProbe();
  }
}

async function runInference(
  runtime: ClientRuntime,
  call: InferenceCall,
): Promise<ConsultantAnswer> {
  if (runtime.breaker.state(performance.now()) === "open")
    return circuitOpenFallback(runtime, call);
  const budgetMs = clampInteger(call.request.timeoutMs, {
    fallback: runtime.defaultTimeoutMs,
    min: CONSULTANT_LIMITS.minTimeoutMs,
    max: CONSULTANT_LIMITS.maxTimeoutMs,
  });
  const deadlineAt = performance.now() + budgetMs;
  let release: () => void;
  try {
    release = await runtime.limiter.acquire({
      mode: runtime.concurrencyPolicy,
      timeoutMs: budgetMs,
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : "concurrency";
    return snippetsOnlyAnswer({
      mode: call.mode,
      routed: call.routed,
      cacheKey: call.cacheKey,
      fallback: {
        reason: fallbackReasonFromError(error),
        detail,
        llmAttempted: "no",
      },
    });
  }
  try {
    return await executeAcquiredInference(runtime, { call, deadlineAt });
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

function computeResponseKey(input: {
  readonly prefixKey: string;
  readonly mode: Exclude<ActiveConsultantMode, "snippets_only">;
  readonly routed: PackConsultResult;
  readonly question: string;
  readonly prefixNonce: string | null | undefined;
}): string {
  return sha256Hex(
    canonicalizeConsultantJson({
      prefixKey: input.prefixKey,
      mode: input.mode,
      snippetIds: input.routed.snippets.map((item) => item.entryId),
      question: input.question,
      prefixNonce: input.prefixNonce ?? null,
    }),
  );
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
    homeDirectory: runtime.homeDirectory,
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
  const responseKey = computeResponseKey({
    prefixKey: cacheKey.key,
    mode,
    routed,
    question: trimmedQuestion,
    prefixNonce: request.prefixNonce,
  });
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
  const threshold = clampInteger(options.circuitBreakerThreshold, {
    fallback: CONSULTANT_LIMITS.circuitBreakerThreshold,
    min: 1,
    max: 20,
  });
  const cooldownMs = clampInteger(options.circuitBreakerCooldownMs, {
    fallback: CONSULTANT_LIMITS.circuitBreakerCooldownMs,
    min: 10,
    max: 300_000,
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
    concurrencyPolicy: options.concurrencyPolicy ?? "queue",
    homeDirectory: options.homeDirectory ?? homedir(),
    fetchImpl: options.fetchImpl ?? globalThis.fetch,
    authHeader: options.authHeader ?? null,
    packs: options.packs ?? loadConsultantPacks(options.packsDirectory),
    limiter: new ConcurrencyLimiter(maxConcurrentRequests),
    breaker: new CircuitBreaker({ threshold, cooldownMs }),
    cache: new BoundedConsultantCache({
      maxEntries: options.cacheMaxEntries,
      maxBytes: options.cacheMaxBytes,
    }),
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
      runtime.breaker.reset();
    },
    clearCache: () => {
      runtime.cache.clear();
    },
  };
  return Object.freeze(client);
}
