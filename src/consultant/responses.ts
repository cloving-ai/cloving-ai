import {
  buildFullPackPrefix,
  buildFullPackUserMessage,
  buildTargetedExcerptsSystemPrompt,
  buildTargetedExcerptsUserMessage,
  formatSnippetsFallback,
} from "./prompts.ts";
import type {
  ActiveConsultantMode,
  ConsultantAnswer,
  ConsultantCacheKey,
  ConsultantChatMessage,
  ConsultantDomain,
  ConsultantFallbackReason,
  ConsultantPack,
  PackConsultResult,
} from "./types.ts";

export function clampInteger(
  value: number | undefined,
  bounds: {
    readonly fallback: number;
    readonly min: number;
    readonly max: number;
  },
): number {
  const numeric = value ?? bounds.fallback;
  if (!Number.isFinite(numeric)) return bounds.fallback;
  return Math.max(bounds.min, Math.min(bounds.max, Math.floor(numeric)));
}

export function refusalAnswer(
  mode: ActiveConsultantMode,
  input: {
    readonly status: Exclude<ConsultantAnswer["status"], "ok">;
    readonly domain: ConsultantDomain | "unknown";
    readonly routing: PackConsultResult["routing"];
    readonly uncertaintyNotice: string | null;
  },
): ConsultantAnswer {
  return {
    status: input.status,
    readOnly: true,
    mode,
    domain: input.domain,
    routing: input.routing,
    answer: null,
    snippets: [],
    citations: [],
    uncertaintyNotice: input.uncertaintyNotice,
    cacheKey: null,
    localCacheHit: false,
    llmCalled: false,
    degraded: false,
    usage: null,
    timing: null,
  };
}

export function snippetsOnlyAnswer(input: {
  readonly mode: ActiveConsultantMode;
  readonly routed: PackConsultResult;
  readonly cacheKey: ConsultantCacheKey;
  readonly fallback?:
    | {
        readonly reason: ConsultantFallbackReason;
        readonly detail: string;
        readonly llmAttempted?: "yes" | "no";
      }
    | undefined;
}): ConsultantAnswer {
  const { mode, routed, cacheKey, fallback } = input;
  const degraded = fallback !== undefined;
  const notice =
    fallback === undefined
      ? routed.uncertaintyNotice
      : (routed.uncertaintyNotice ??
        `Fell back to deterministic snippets_only (${fallback.reason}): ${fallback.detail}`);
  const defaultAttempted =
    fallback !== undefined &&
    fallback.reason !== "circuit_breaker_open" &&
    fallback.reason !== "concurrency_limit";
  const llmCalled =
    fallback?.llmAttempted === undefined
      ? defaultAttempted
      : fallback.llmAttempted === "yes";
  return {
    status: "ok",
    readOnly: true,
    mode,
    domain: routed.domain,
    routing: routed.routing,
    answer: formatSnippetsFallback(routed),
    snippets: routed.snippets,
    citations: routed.citations,
    uncertaintyNotice: notice,
    cacheKey,
    localCacheHit: false,
    llmCalled,
    degraded,
    ...(degraded
      ? {
          fallbackMode: "snippets_only" as const,
          fallbackReason: fallback.reason,
        }
      : {}),
    usage: null,
    timing: null,
  };
}

export function buildConsultantMessages(
  mode: Exclude<ActiveConsultantMode, "snippets_only">,
  input: {
    readonly pack: ConsultantPack;
    readonly question: string;
    readonly routed: PackConsultResult;
    readonly prefixNonce: string | null | undefined;
  },
): readonly ConsultantChatMessage[] {
  if (mode === "full_prefix_pack")
    return [
      {
        role: "system",
        content: buildFullPackPrefix(input.pack, {
          prefixNonce: input.prefixNonce,
        }),
      },
      { role: "user", content: buildFullPackUserMessage(input.question) },
    ];
  return [
    {
      role: "system",
      content: buildTargetedExcerptsSystemPrompt({
        prefixNonce: input.prefixNonce,
      }),
    },
    {
      role: "user",
      content: buildTargetedExcerptsUserMessage(
        input.question,
        input.routed.snippets,
      ),
    },
  ];
}

export function cachedHitResponse(cached: ConsultantAnswer): ConsultantAnswer {
  return {
    ...cached,
    readOnly: true,
    localCacheHit: true,
    llmCalled: false,
    timing: { ttftMs: 0, decodeMs: 0, totalMs: 0 },
  };
}
