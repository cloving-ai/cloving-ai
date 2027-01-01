import { GENERIC_PLATFORM_KEYWORDS } from "./router-signals.ts";
import {
  CONSULTANT_LIMITS,
  type ConsultantPack,
  type ConsultantPackEntry,
  type ConsultantSnippet,
} from "./types.ts";

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function matchSignal(
  normalizedQuestion: string,
  signal: string,
): boolean {
  const lower = signal.toLowerCase();
  const startsWord = /^[a-z0-9]/.test(lower);
  const endsWord = /[a-z0-9]$/.test(lower);
  const pattern = `${startsWord ? "\\b" : ""}${escapeRegExp(lower)}${endsWord ? "\\b" : ""}`;
  return new RegExp(pattern, "i").test(normalizedQuestion);
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9_.:/@-]+/)
    .filter((token) => token.length >= 2);
}

function keywordWeight(lowerKw: string): number {
  if (GENERIC_PLATFORM_KEYWORDS.has(lowerKw)) return 1.5;
  if (lowerKw.length >= 16) return 7.0;
  if (lowerKw.length >= 12 || /[ :._/]/.test(lowerKw)) return 5.0;
  return 2.5;
}

function hintBonus(topicLower: string, domainHint: string | null): number {
  if (domainHint === null) return 0;
  const hintTokens = tokenize(domainHint.replace(/[-_/]+/g, " "));
  if (hintTokens.length === 0) return 0;
  return hintTokens.every((token) => topicLower.includes(token)) ? 1.5 : 0;
}

function tokenOverlapScore(
  tokens: ReadonlySet<string>,
  target: readonly string[],
): number {
  let total = 0;
  for (const token of target) {
    if (tokens.has(token)) total += 1.25;
  }
  return total;
}

function guidanceScore(
  questionTokens: ReadonlySet<string>,
  guidance: readonly string[],
): number {
  const guidanceTokens = new Set(tokenize(guidance.join(" ")));
  let total = 0;
  for (const tok of questionTokens) {
    if (tok.length >= 4 && guidanceTokens.has(tok)) total += 0.35;
  }
  return total;
}

function scoreEntry(
  entry: ConsultantPackEntry,
  input: { readonly question: string; readonly domainHint: string | null },
): number {
  const normalizedQuestion = input.question.toLowerCase();
  const questionTokens = new Set(tokenize(input.question));
  let score = 0;
  for (const kw of entry.keywords) {
    const lowerKw = kw.toLowerCase();
    if (matchSignal(normalizedQuestion, lowerKw))
      score += keywordWeight(lowerKw);
  }
  score += tokenOverlapScore(questionTokens, tokenize(entry.topic));
  score += hintBonus(entry.topic.toLowerCase(), input.domainHint);
  score += guidanceScore(questionTokens, entry.guidance);
  return Number(score.toFixed(2));
}

export function retrievePackSnippets(
  pack: ConsultantPack,
  input: {
    readonly question: string;
    readonly maxSnippets?: number | undefined;
    readonly domainHint?: string | null | undefined;
  },
): readonly ConsultantSnippet[] {
  const requested = input.maxSnippets ?? CONSULTANT_LIMITS.maxSnippetsDefault;
  const boundedLimit = Math.max(
    1,
    Math.min(CONSULTANT_LIMITS.maxSnippetsCap, Math.floor(requested)),
  );
  const scored = pack.entries
    .map((entry) => ({
      entry,
      score: scoreEntry(entry, {
        question: input.question,
        domainHint: input.domainHint ?? null,
      }),
    }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || a.entry.id.localeCompare(b.entry.id));
  return scored.slice(0, boundedLimit).map(({ entry, score }) => ({
    score,
    packId: pack.pack_id,
    packVersion: pack.version,
    packSha256: pack.pack_sha256,
    entryId: entry.id,
    topic: entry.topic,
    version: entry.version,
    retrievedDate: entry.retrieved_date,
    sourceUrl: entry.source_url,
    contentSha256: entry.content_sha256,
    stability: entry.stability,
    guidance: entry.guidance,
    codeSnippets: entry.code_snippets,
    uncertaintyNotes: entry.uncertainty_notes,
    doNotAssume: entry.do_not_assume,
  }));
}
