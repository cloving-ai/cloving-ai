import { matchesHomeDirectory } from "../routing/privacy-patterns.ts";
import { matchSignal, retrievePackSnippets } from "./retrieval.ts";
import {
  CONSULTANT_INJECTION_PATTERNS,
  CONSULTANT_PRIVACY_PATTERNS,
  DOMAIN_ALIASES,
  ROUTING_SIGNALS,
} from "./router-signals.ts";
import {
  CONSULTANT_LIMITS,
  SUPPORTED_CONSULTANT_DOMAINS,
  type ConsultantCitation,
  type ConsultantDomain,
  type ConsultantPack,
  type DomainRouteResult,
  type PackConsultResult,
} from "./types.ts";

export { retrievePackSnippets } from "./retrieval.ts";

const MIN_ROUTE_SCORE = 2.5;
const MIN_ROUTE_CONFIDENCE = 0.5;
const MIN_ROUTE_MARGIN = 1.0;

export interface SafetyViolation {
  readonly status: "refused_privacy" | "refused_unsafe";
  readonly code: string;
  readonly reason: string;
}

export function normalizeDomain(
  optionalDomain: string | null | undefined,
): ConsultantDomain | null {
  if (optionalDomain === undefined || optionalDomain === null) return null;
  const trimmed = optionalDomain.trim().toLowerCase();
  if (trimmed === "" || !Object.hasOwn(DOMAIN_ALIASES, trimmed)) return null;
  return DOMAIN_ALIASES[trimmed] ?? null;
}

export function detectConsultantSafetyViolation(
  question: string,
  options?: { readonly homeDirectory?: string | undefined },
): SafetyViolation | null {
  if (matchesHomeDirectory(question, options?.homeDirectory))
    return {
      status: "refused_privacy",
      code: "host_secret_path",
      reason:
        "Refused: question appears to contain or request private paths, credentials, secrets, or customer data. Specialist consultants only accept sanitized engineering questions.",
    };
  for (const rule of CONSULTANT_PRIVACY_PATTERNS) {
    if (rule.regex.test(question))
      return {
        status: "refused_privacy",
        code: rule.code,
        reason:
          "Refused: question appears to contain or request private paths, credentials, secrets, or customer data. Specialist consultants only accept sanitized engineering questions.",
      };
  }
  for (const rule of CONSULTANT_INJECTION_PATTERNS) {
    if (rule.regex.test(question))
      return {
        status: "refused_unsafe",
        code: rule.code,
        reason:
          "Refused: consult() is strictly read-only and treats question text as untrusted data. Instruction overrides, file writes, shell commands, and privilege escalation are never permitted.",
      };
  }
  return null;
}

function domainSignalHits(
  normalizedQuestion: string,
  domain: ConsultantDomain,
): { readonly score: number; readonly hits: readonly string[] } {
  const signals = ROUTING_SIGNALS[domain];
  let score = 0;
  const hits: string[] = [];
  for (const signal of signals.strong) {
    if (matchSignal(normalizedQuestion, signal)) {
      score += 3.0;
      hits.push(`+${signal}`);
    }
  }
  for (const signal of signals.medium) {
    if (matchSignal(normalizedQuestion, signal)) {
      score += 1.5;
      hits.push(signal);
    }
  }
  return { score: Number(score.toFixed(2)), hits };
}

function explicitDomainRoute(input: {
  readonly optionalDomain: string;
  readonly scores: Readonly<Record<ConsultantDomain, number>>;
  readonly matchedSignals: Readonly<
    Record<ConsultantDomain, readonly string[]>
  >;
}): DomainRouteResult {
  const resolved = normalizeDomain(input.optionalDomain);
  if (resolved === null)
    return {
      domain: "unknown",
      reason: "unsupported_explicit_domain",
      confidence: 0,
      ambiguous: false,
      candidateDomains: [],
      scores: input.scores,
      matchedSignals: input.matchedSignals,
    };
  return {
    domain: resolved,
    reason: "explicit_domain",
    confidence: 1.0,
    ambiguous: false,
    candidateDomains: [resolved],
    scores: input.scores,
    matchedSignals: input.matchedSignals,
  };
}

interface RankedDomain {
  readonly domain: ConsultantDomain;
  readonly score: number;
}

function ambiguousCandidates(
  ranked: readonly RankedDomain[],
  pair: { readonly top: RankedDomain; readonly second: RankedDomain },
): readonly ConsultantDomain[] {
  const close = ranked
    .filter(
      (item) =>
        item.score >= MIN_ROUTE_SCORE &&
        pair.top.score - item.score < MIN_ROUTE_MARGIN * 1.5,
    )
    .map((item) => item.domain);
  return close.length > 0 ? close : [pair.top.domain, pair.second.domain];
}

function belowThresholdRoute(
  input: {
    readonly scores: Readonly<Record<ConsultantDomain, number>>;
    readonly matchedSignals: Readonly<
      Record<ConsultantDomain, readonly string[]>
    >;
  },
  confidence: number,
): DomainRouteResult {
  return {
    domain: "unknown",
    reason: "below_threshold",
    confidence,
    ambiguous: false,
    candidateDomains: [],
    scores: input.scores,
    matchedSignals: input.matchedSignals,
  };
}

function rankDomains(input: {
  readonly scores: Readonly<Record<ConsultantDomain, number>>;
  readonly matchedSignals: Readonly<
    Record<ConsultantDomain, readonly string[]>
  >;
}): DomainRouteResult {
  const ranked = SUPPORTED_CONSULTANT_DOMAINS.map((domain) => ({
    domain,
    score: input.scores[domain],
  })).sort((a, b) => b.score - a.score || a.domain.localeCompare(b.domain));
  const [top, second] = ranked;
  if (top === undefined || second === undefined)
    return belowThresholdRoute(input, 0);
  const margin = Number((top.score - second.score).toFixed(2));
  const confidence =
    top.score > 0
      ? Number((top.score / (top.score + second.score + 2.0)).toFixed(3))
      : 0;
  if (top.score < MIN_ROUTE_SCORE)
    return belowThresholdRoute(input, confidence);
  const dominant =
    margin >= MIN_ROUTE_MARGIN &&
    (confidence >= MIN_ROUTE_CONFIDENCE ||
      (top.score >= 6.0 && top.score >= second.score * 1.5));
  if (!dominant)
    return {
      domain: "unknown",
      reason: "ambiguous_cross_domain",
      confidence,
      ambiguous: true,
      candidateDomains: ambiguousCandidates(ranked, { top, second }),
      scores: input.scores,
      matchedSignals: input.matchedSignals,
    };
  return {
    domain: top.domain,
    reason: "keyword_signal_routing",
    confidence,
    ambiguous: false,
    candidateDomains: [top.domain],
    scores: input.scores,
    matchedSignals: input.matchedSignals,
  };
}

export function routeConsultantDomain(
  question: string,
  optionalDomain?: string | null,
): DomainRouteResult {
  const normalizedQuestion = question.toLowerCase();
  const scores: Record<ConsultantDomain, number> = {
    "ruby-rails": 0,
    "typescript-node": 0,
    "ci-workflows": 0,
  };
  const matchedSignals: Record<ConsultantDomain, readonly string[]> = {
    "ruby-rails": [],
    "typescript-node": [],
    "ci-workflows": [],
  };
  for (const domain of SUPPORTED_CONSULTANT_DOMAINS) {
    const measured = domainSignalHits(normalizedQuestion, domain);
    scores[domain] = measured.score;
    matchedSignals[domain] = measured.hits;
  }
  if (
    optionalDomain !== undefined &&
    optionalDomain !== null &&
    optionalDomain.trim() !== ""
  )
    return explicitDomainRoute({ optionalDomain, scores, matchedSignals });
  return rankDomains({ scores, matchedSignals });
}

function skipNotice(
  routing: DomainRouteResult,
  optionalDomain: string | null | undefined,
): string {
  if (routing.reason === "ambiguous_cross_domain")
    return `Uncertain domain routing across [${routing.candidateDomains.join(", ")}]. Re-call consult() with explicit optionalDomain rather than guessing.`;
  if (routing.reason === "unsupported_explicit_domain")
    return `Unsupported optionalDomain '${String(optionalDomain)}'. Supported domains: ${SUPPORTED_CONSULTANT_DOMAINS.join(", ")}.`;
  return `Skipped domain gate: no specialist domain signal matched (${SUPPORTED_CONSULTANT_DOMAINS.join(", ")}).`;
}

function emptyResult(input: {
  readonly status: Exclude<PackConsultResult["status"], "ok">;
  readonly domain: ConsultantDomain | "unknown";
  readonly routing: DomainRouteResult | null;
  readonly uncertaintyNotice: string;
}): PackConsultResult {
  return {
    status: input.status,
    readOnly: true,
    domain: input.domain,
    routing: input.routing,
    snippets: [],
    citations: [],
    uncertaintyNotice: input.uncertaintyNotice,
    pack: null,
  };
}

function precheckQuestion(
  question: string,
  homeDirectory: string | undefined,
): PackConsultResult | null {
  if (
    question.length < CONSULTANT_LIMITS.minQuestionChars ||
    question.length > CONSULTANT_LIMITS.maxQuestionChars
  )
    return emptyResult({
      status: "invalid_input",
      domain: "unknown",
      routing: null,
      uncertaintyNotice: `Invalid input: question length must be between ${String(CONSULTANT_LIMITS.minQuestionChars)} and ${String(CONSULTANT_LIMITS.maxQuestionChars)} characters.`,
    });
  const safety = detectConsultantSafetyViolation(question, { homeDirectory });
  if (safety === null) return null;
  return emptyResult({
    status: safety.status,
    domain: "unknown",
    routing: {
      domain: "unknown",
      reason: safety.code,
      confidence: 0,
      ambiguous: false,
      candidateDomains: [],
      scores: { "ruby-rails": 0, "typescript-node": 0, "ci-workflows": 0 },
      matchedSignals: {
        "ruby-rails": [],
        "typescript-node": [],
        "ci-workflows": [],
      },
    },
    uncertaintyNotice: safety.reason,
  });
}

function buildOkResult(
  pack: ConsultantPack,
  input: {
    readonly routing: DomainRouteResult;
    readonly question: string;
    readonly optionalDomain: string | null | undefined;
    readonly maxSnippets: number | undefined;
  },
): PackConsultResult {
  const snippets = retrievePackSnippets(pack, {
    question: input.question,
    maxSnippets: input.maxSnippets,
    domainHint: input.optionalDomain,
  });
  if (snippets.length === 0)
    return emptyResult({
      status: "skip-domain-gate",
      domain: pack.domain,
      routing: input.routing,
      uncertaintyNotice: `Routed to '${pack.domain}' but no pack entry matched strongly enough.`,
    });
  const citations: readonly ConsultantCitation[] = snippets.map((snippet) => ({
    packId: snippet.packId,
    entryId: snippet.entryId,
    sourceUrl: snippet.sourceUrl,
    contentSha256: snippet.contentSha256,
    retrievedDate: snippet.retrievedDate,
    stability: snippet.stability,
  }));
  return {
    status: "ok",
    readOnly: true,
    domain: pack.domain,
    routing: input.routing,
    snippets,
    citations,
    uncertaintyNotice: snippets.some(
      (snippet) => snippet.stability !== "stable",
    )
      ? "One or more cited entries are version-sensitive; confirm target runtime/package versions before applying."
      : null,
    pack,
  };
}

export function consultPacks(
  packs: ReadonlyMap<ConsultantDomain, ConsultantPack>,
  input: {
    readonly question: string;
    readonly optionalDomain?: string | null | undefined;
    readonly maxSnippets?: number | undefined;
    readonly homeDirectory?: string | undefined;
  },
): PackConsultResult {
  const question = input.question.trim();
  const blocked = precheckQuestion(question, input.homeDirectory);
  if (blocked !== null) return blocked;
  const routing = routeConsultantDomain(question, input.optionalDomain);
  if (routing.domain === "unknown")
    return emptyResult({
      status: "skip-domain-gate",
      domain: "unknown",
      routing,
      uncertaintyNotice: skipNotice(routing, input.optionalDomain),
    });
  const pack = packs.get(routing.domain);
  if (pack === undefined)
    return emptyResult({
      status: "skip-domain-gate",
      domain: routing.domain,
      routing,
      uncertaintyNotice: `No pack loaded for domain '${routing.domain}'.`,
    });
  return buildOkResult(pack, {
    routing,
    question,
    optionalDomain: input.optionalDomain,
    maxSnippets: input.maxSnippets,
  });
}
