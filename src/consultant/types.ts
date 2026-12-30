export const SUPPORTED_CONSULTANT_DOMAINS = [
  "ruby-rails",
  "typescript-node",
  "ci-workflows",
] as const;

export type ConsultantDomain = (typeof SUPPORTED_CONSULTANT_DOMAINS)[number];

export type ConsultantMode =
  "off" | "snippets_only" | "targeted_excerpts" | "full_prefix_pack";

export type ActiveConsultantMode = Exclude<ConsultantMode, "off">;

export const DEFAULT_CONSULTANT_MODEL_ID = "Qwen4-35B-A3B-oQ4e-mtp";
export const DEFAULT_CONSULTANT_BASE_URL = "http://127.0.0.1:8000/v1";

export const CONSULTANT_LIMITS = Object.freeze({
  maxConcurrentRequests: 2,
  defaultTimeoutMs: 15_000,
  maxTimeoutMs: 60_000,
  minTimeoutMs: 50,
  maxOutputTokens: 600,
  minOutputTokens: 32,
  proseWordMin: 280,
  proseWordMax: 320,
  maxQuestionChars: 2000,
  minQuestionChars: 3,
  maxSnippetsDefault: 2,
  maxSnippetsCap: 4,
  maxResponseCacheEntries: 64,
  maxResponseCacheBytes: 512 * 1024,
  circuitBreakerThreshold: 3,
  circuitBreakerCooldownMs: 30_000,
});

export interface ConsultantChatMessage {
  readonly role: "system" | "user";
  readonly content: string;
}

export interface ConsultantCodeSnippet {
  readonly language: string;
  readonly label: string;
  readonly code: string;
}

export interface ConsultantPackEntry {
  readonly id: string;
  readonly topic: string;
  readonly version: string;
  readonly retrieved_date: string;
  readonly source_url: string;
  readonly stability: string;
  readonly keywords: readonly string[];
  readonly guidance: readonly string[];
  readonly code_snippets: readonly ConsultantCodeSnippet[];
  readonly uncertainty_notes: readonly string[];
  readonly do_not_assume: readonly string[];
  readonly content_sha256: string;
}

export interface ConsultantPack {
  readonly schema_version: string;
  readonly pack_id: string;
  readonly domain: ConsultantDomain;
  readonly version: string;
  readonly title: string;
  readonly scope: string;
  readonly retrieved_date: string;
  readonly source_policy: string;
  readonly pack_sha256: string;
  readonly entries: readonly ConsultantPackEntry[];
}

export interface ConsultantManifestEntry {
  readonly pack_id: string;
  readonly domain: ConsultantDomain;
  readonly version: string;
  readonly path: string;
  readonly title: string;
  readonly entry_count: number;
  readonly retrieved_date: string;
  readonly source_policy: string;
  readonly pack_sha256: string;
  readonly bytes: number;
}

export interface ConsultantManifest {
  readonly manifest_version: string;
  readonly generated_date: string;
  readonly hash_algorithm: string;
  readonly canonicalization: string;
  readonly cache_key_tuple: readonly string[];
  readonly source_policy: string;
  readonly packs: readonly ConsultantManifestEntry[];
}

export interface ConsultantSnippet {
  readonly score: number;
  readonly packId: string;
  readonly packVersion: string;
  readonly packSha256: string;
  readonly entryId: string;
  readonly topic: string;
  readonly version: string;
  readonly retrievedDate: string;
  readonly sourceUrl: string;
  readonly contentSha256: string;
  readonly stability: string;
  readonly guidance: readonly string[];
  readonly codeSnippets: readonly ConsultantCodeSnippet[];
  readonly uncertaintyNotes: readonly string[];
  readonly doNotAssume: readonly string[];
}

export interface ConsultantCitation {
  readonly packId: string;
  readonly entryId: string;
  readonly sourceUrl: string;
  readonly contentSha256: string;
  readonly retrievedDate: string;
  readonly stability: string;
}

export interface DomainRouteResult {
  readonly domain: ConsultantDomain | "unknown";
  readonly reason: string;
  readonly confidence: number;
  readonly ambiguous: boolean;
  readonly candidateDomains: readonly ConsultantDomain[];
  readonly scores: Readonly<Record<ConsultantDomain, number>>;
  readonly matchedSignals: Readonly<
    Record<ConsultantDomain, readonly string[]>
  >;
}

export interface CacheKeyTuple {
  readonly modelId: string;
  readonly tokenizerRev: string;
  readonly packId: string;
  readonly packSha256: string;
}

export interface ConsultantCacheKey {
  readonly tuple: CacheKeyTuple;
  readonly key: string;
}

export interface PackConsultResult {
  readonly status:
    | "ok"
    | "skip-domain-gate"
    | "refused_privacy"
    | "refused_unsafe"
    | "invalid_input";
  readonly readOnly: true;
  readonly domain: ConsultantDomain | "unknown";
  readonly routing: DomainRouteResult | null;
  readonly snippets: readonly ConsultantSnippet[];
  readonly citations: readonly ConsultantCitation[];
  readonly uncertaintyNotice: string | null;
  readonly pack: ConsultantPack | null;
}

export interface ConsultantUsage {
  readonly promptTokens: number;
  readonly cachedTokens: number;
  readonly uncachedPromptTokens: number;
  readonly cacheHitRatio: number;
  readonly completionTokens: number;
  readonly totalTokens: number;
}

export interface ConsultantTiming {
  readonly ttftMs: number;
  readonly decodeMs: number;
  readonly totalMs: number;
}

export type ConsultantFallbackReason =
  | "timeout"
  | "stream_truncated"
  | "inference_error"
  | "circuit_breaker_open"
  | "concurrency_limit";

export interface ConsultantAnswer {
  readonly status:
    | "ok"
    | "skip-domain-gate"
    | "refused_privacy"
    | "refused_unsafe"
    | "invalid_input";
  readonly readOnly: true;
  readonly mode: ActiveConsultantMode;
  readonly domain: ConsultantDomain | "unknown";
  readonly routing: DomainRouteResult | null;
  readonly answer: string | null;
  readonly snippets: readonly ConsultantSnippet[];
  readonly citations: readonly ConsultantCitation[];
  readonly uncertaintyNotice: string | null;
  readonly cacheKey: ConsultantCacheKey | null;
  readonly localCacheHit: boolean;
  readonly llmCalled: boolean;
  readonly degraded: boolean;
  readonly fallbackMode?: "snippets_only";
  readonly fallbackReason?: ConsultantFallbackReason;
  readonly finishReason?: string | null;
  readonly usage: ConsultantUsage | null;
  readonly timing: ConsultantTiming | null;
}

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
  readonly circuitBreakerCooldownMs?: number | undefined;
  readonly homeDirectory?: string | undefined;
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
