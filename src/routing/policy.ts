import {
  matchesHomeDirectory,
  SHARED_PRIVACY_PATTERNS,
} from "./privacy-patterns.ts";
import {
  ESCALATION_BLOCKING_TRIPWIRE_IDS,
  type TripwireReport,
} from "./tripwires.ts";

export type RoutingMode =
  "off" | "direct-local" | "direct-frontier" | "bounded-escalation";

export type RepositoryVisibility = "public" | "private" | "unknown";

export interface RoutingSettings {
  readonly mode: RoutingMode;
  readonly allowlistedPublicRepos: readonly string[];
  readonly maxEscalationsPerTask: number;
  readonly maxEscalationCostUsd: number;
}

export const MAX_ESCALATIONS_CEILING = 1;
export const MAX_ESCALATION_COST_CEILING_USD = 0.5;

export const defaultRoutingSettings: RoutingSettings = Object.freeze({
  mode: "off",
  allowlistedPublicRepos: [],
  maxEscalationsPerTask: MAX_ESCALATIONS_CEILING,
  maxEscalationCostUsd: MAX_ESCALATION_COST_CEILING_USD,
});

export type PrivacyCode =
  | "private_text_match"
  | "home_path_match"
  | "secret_token_match"
  | "private_key_match";

export type PrivacyCheckResult =
  | { readonly safe: true }
  | { readonly safe: false; readonly code: PrivacyCode };

export interface RepositoryContext {
  readonly slug?: string | undefined;
  readonly visibility?: RepositoryVisibility | undefined;
}

export interface EscalationTaskContext {
  readonly localVerificationPassed: boolean;
  readonly escalationsUsed: number;
  readonly worktreeResetVerified: boolean;
  readonly estimatedCostUsd?: number | undefined;
  readonly outboundTexts: readonly string[];
}

export interface EscalationEvaluationInput {
  readonly settings: RoutingSettings;
  readonly repository: RepositoryContext;
  readonly task: EscalationTaskContext;
  readonly privateTexts?: readonly string[] | undefined;
  readonly homeDirectory?: string | undefined;
  readonly tripwires?: TripwireReport | undefined;
}

export type EscalationDecisionKind =
  | "local-only"
  | "local-complete"
  | "escalate-frontier"
  | "privacy-refused"
  | "refused";

export type EscalationDecisionReason =
  | "routing-not-opted-in"
  | "invalid-escalation-limit"
  | "local-verification-passed"
  | "escalation-limit-reached"
  | "repo-not-public"
  | "repo-not-allowlisted"
  | "missing-outbound-texts"
  | "privacy-refused"
  | "worktree-not-reset"
  | "missing-cost-estimate"
  | "invalid-cost-estimate"
  | "cost-cap-exceeded"
  | "tripwire-blocked"
  | "tripwire-incomplete"
  | "bounded-escalation-approved";

export interface EscalationDecision {
  readonly decision: EscalationDecisionKind;
  readonly allowed: boolean;
  readonly reason: EscalationDecisionReason;
  readonly privacyCode?: PrivacyCode;
  readonly remainingEscalationsAfter: number;
  readonly tripwiresEvaluated: boolean;
}

const repoSlugPattern = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export function normalizeRepoSlug(
  slug: string | undefined,
): string | undefined {
  if (slug === undefined) return undefined;
  const trimmed = slug.trim();
  if (!repoSlugPattern.test(trimmed)) return undefined;
  return trimmed.toLowerCase();
}

function matchesPrivateText(
  text: string,
  privateTexts: readonly string[],
): boolean {
  const lower = text.toLowerCase();
  for (const needle of privateTexts) {
    const trimmed = needle.trim();
    if (trimmed.length > 0 && lower.includes(trimmed.toLowerCase()))
      return true;
  }
  return false;
}

export function checkPrivacyTexts(input: {
  readonly texts: readonly string[];
  readonly privateTexts?: readonly string[] | undefined;
  readonly homeDirectory?: string | undefined;
}): PrivacyCheckResult {
  const privateTexts = input.privateTexts ?? [];
  for (const text of input.texts) {
    if (matchesPrivateText(text, privateTexts))
      return { safe: false, code: "private_text_match" };
    if (matchesHomeDirectory(text, input.homeDirectory))
      return { safe: false, code: "home_path_match" };
    for (const rule of SHARED_PRIVACY_PATTERNS) {
      if (rule.regex.test(text)) return { safe: false, code: rule.code };
    }
  }
  return { safe: true };
}

function isAllowlistedPublicRepo(
  repository: RepositoryContext,
  allowlist: readonly string[],
): "ok" | "repo-not-public" | "repo-not-allowlisted" {
  if (repository.visibility !== "public") return "repo-not-public";
  const normalized = normalizeRepoSlug(repository.slug);
  if (normalized === undefined) return "repo-not-allowlisted";
  const allowed = new Set(
    allowlist
      .map((entry) => normalizeRepoSlug(entry))
      .filter((entry): entry is string => entry !== undefined),
  );
  return allowed.has(normalized) ? "ok" : "repo-not-allowlisted";
}

function hasCompleteEscalationTripwires(
  tripwires: TripwireReport | undefined,
): "evaluated" | "not-evaluated" {
  if (tripwires === undefined) return "not-evaluated";
  return tripwires.unknownIds.some((id) =>
    ESCALATION_BLOCKING_TRIPWIRE_IDS.has(id),
  )
    ? "not-evaluated"
    : "evaluated";
}

function blockedDecision(spec: {
  readonly decision: Exclude<EscalationDecisionKind, "escalate-frontier">;
  readonly reason: Exclude<
    EscalationDecisionReason,
    "bounded-escalation-approved"
  >;
  readonly tripwireStatus: "evaluated" | "not-evaluated";
}): EscalationDecision {
  return {
    decision: spec.decision,
    allowed: false,
    reason: spec.reason,
    remainingEscalationsAfter: 0,
    tripwiresEvaluated: spec.tripwireStatus === "evaluated",
  };
}

function checkPreconditions(
  input: EscalationEvaluationInput,
  tripwireStatus: "evaluated" | "not-evaluated",
): EscalationDecision | undefined {
  const { settings, task } = input;
  if (settings.mode !== "bounded-escalation")
    return blockedDecision({
      decision: "local-only",
      reason: "routing-not-opted-in",
      tripwireStatus,
    });
  if (
    !Number.isInteger(settings.maxEscalationsPerTask) ||
    settings.maxEscalationsPerTask < 1 ||
    settings.maxEscalationsPerTask > MAX_ESCALATIONS_CEILING
  )
    return blockedDecision({
      decision: "refused",
      reason: "invalid-escalation-limit",
      tripwireStatus,
    });
  if (task.localVerificationPassed)
    return blockedDecision({
      decision: "local-complete",
      reason: "local-verification-passed",
      tripwireStatus,
    });
  if (
    !Number.isInteger(task.escalationsUsed) ||
    task.escalationsUsed < 0 ||
    task.escalationsUsed >= MAX_ESCALATIONS_CEILING
  )
    return blockedDecision({
      decision: "local-only",
      reason: "escalation-limit-reached",
      tripwireStatus,
    });
  return undefined;
}

function checkCostEvidence(
  input: EscalationEvaluationInput,
  tripwireStatus: "evaluated" | "not-evaluated",
): EscalationDecision | undefined {
  const { settings, task } = input;
  const effectiveCap = Math.min(
    settings.maxEscalationCostUsd,
    MAX_ESCALATION_COST_CEILING_USD,
  );
  if (!Number.isFinite(effectiveCap) || effectiveCap <= 0)
    return blockedDecision({
      decision: "local-only",
      reason: "cost-cap-exceeded",
      tripwireStatus,
    });
  if (task.estimatedCostUsd === undefined)
    return blockedDecision({
      decision: "local-only",
      reason: "missing-cost-estimate",
      tripwireStatus,
    });
  if (!Number.isFinite(task.estimatedCostUsd) || task.estimatedCostUsd < 0)
    return blockedDecision({
      decision: "local-only",
      reason: "invalid-cost-estimate",
      tripwireStatus,
    });
  if (task.estimatedCostUsd > effectiveCap)
    return blockedDecision({
      decision: "local-only",
      reason: "cost-cap-exceeded",
      tripwireStatus,
    });
  return undefined;
}

function checkSafetyAndBudget(
  input: EscalationEvaluationInput,
  tripwireStatus: "evaluated" | "not-evaluated",
): EscalationDecision | undefined {
  const { task, privateTexts, homeDirectory, tripwires } = input;
  if (task.outboundTexts.every((text) => text.trim().length === 0))
    return blockedDecision({
      decision: "local-only",
      reason: "missing-outbound-texts",
      tripwireStatus,
    });
  const privacy = checkPrivacyTexts({
    texts: task.outboundTexts,
    privateTexts,
    homeDirectory,
  });
  if (!privacy.safe)
    return {
      decision: "privacy-refused",
      allowed: false,
      reason: "privacy-refused",
      privacyCode: privacy.code,
      remainingEscalationsAfter: 0,
      tripwiresEvaluated: tripwireStatus === "evaluated",
    };
  if (!task.worktreeResetVerified)
    return blockedDecision({
      decision: "local-only",
      reason: "worktree-not-reset",
      tripwireStatus,
    });
  const costResult = checkCostEvidence(input, tripwireStatus);
  if (costResult !== undefined) return costResult;
  if (tripwires?.blockEscalation === true)
    return blockedDecision({
      decision: "local-only",
      reason: "tripwire-blocked",
      tripwireStatus: "evaluated",
    });
  if (tripwires !== undefined && tripwireStatus !== "evaluated")
    return blockedDecision({
      decision: "local-only",
      reason: "tripwire-incomplete",
      tripwireStatus: "not-evaluated",
    });
  return undefined;
}

export function evaluateEscalationDecision(
  input: EscalationEvaluationInput,
): EscalationDecision {
  const tripwireStatus = hasCompleteEscalationTripwires(input.tripwires);
  const precondition = checkPreconditions(input, tripwireStatus);
  if (precondition !== undefined) return precondition;
  const repoCheck = isAllowlistedPublicRepo(
    input.repository,
    input.settings.allowlistedPublicRepos,
  );
  if (repoCheck !== "ok")
    return blockedDecision({
      decision: "local-only",
      reason: repoCheck,
      tripwireStatus,
    });
  const safety = checkSafetyAndBudget(input, tripwireStatus);
  if (safety !== undefined) return safety;
  return {
    decision: "escalate-frontier",
    allowed: true,
    reason: "bounded-escalation-approved",
    remainingEscalationsAfter: 0,
    tripwiresEvaluated: tripwireStatus === "evaluated",
  };
}
