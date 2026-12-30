import type { TripwireReport } from "./tripwires.ts";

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
  | "privacy-refused"
  | "worktree-not-reset"
  | "cost-cap-exceeded"
  | "tripwire-blocked"
  | "bounded-escalation-approved";

export interface EscalationDecision {
  readonly decision: EscalationDecisionKind;
  readonly allowed: boolean;
  readonly reason: EscalationDecisionReason;
  readonly privacyCode?: PrivacyCode;
  readonly remainingEscalationsAfter: number;
}

const repoSlugPattern = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

const secretPatterns: readonly {
  readonly code: Exclude<PrivacyCode, "private_text_match">;
  readonly regex: RegExp;
}[] = [
  {
    code: "private_key_match",
    regex: /-----BEGIN\s+[A-Z0-9 ]*PRIVATE KEY-----/,
  },
  {
    code: "secret_token_match",
    regex:
      /\b(?:ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{16,}|sk-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|usb_(?:ak1|pat1|oat1)_\S+)\b/,
  },
  {
    code: "home_path_match",
    regex:
      /(?:~\/\.ssh|~\/\.aws|\/Users\/[A-Za-z0-9._-]+\/|\/home\/[A-Za-z0-9._-]+\/|\b\.env(?:\.[A-Za-z0-9_-]+)?\b|\bid_rsa\b|\bid_ed25519\b)/i,
  },
];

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
}): PrivacyCheckResult {
  const privateTexts = input.privateTexts ?? [];
  for (const text of input.texts) {
    if (matchesPrivateText(text, privateTexts))
      return { safe: false, code: "private_text_match" };
    for (const rule of secretPatterns) {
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

function blockedDecision(
  decision: Exclude<EscalationDecisionKind, "escalate-frontier">,
  reason: Exclude<EscalationDecisionReason, "bounded-escalation-approved">,
): EscalationDecision {
  return { decision, allowed: false, reason, remainingEscalationsAfter: 0 };
}

function checkPreconditions(
  input: EscalationEvaluationInput,
): EscalationDecision | undefined {
  const { settings, task } = input;
  if (settings.mode !== "bounded-escalation")
    return blockedDecision("local-only", "routing-not-opted-in");
  if (
    !Number.isInteger(settings.maxEscalationsPerTask) ||
    settings.maxEscalationsPerTask < 1 ||
    settings.maxEscalationsPerTask > MAX_ESCALATIONS_CEILING
  )
    return blockedDecision("refused", "invalid-escalation-limit");
  if (task.localVerificationPassed)
    return blockedDecision("local-complete", "local-verification-passed");
  if (
    !Number.isInteger(task.escalationsUsed) ||
    task.escalationsUsed < 0 ||
    task.escalationsUsed >= MAX_ESCALATIONS_CEILING
  )
    return blockedDecision("local-only", "escalation-limit-reached");
  return undefined;
}

function checkSafetyAndBudget(
  input: EscalationEvaluationInput,
): EscalationDecision | undefined {
  const { settings, task, privateTexts, tripwires } = input;
  const privacy = checkPrivacyTexts({
    texts: task.outboundTexts,
    privateTexts,
  });
  if (!privacy.safe)
    return {
      decision: "privacy-refused",
      allowed: false,
      reason: "privacy-refused",
      privacyCode: privacy.code,
      remainingEscalationsAfter: 0,
    };
  if (!task.worktreeResetVerified)
    return blockedDecision("local-only", "worktree-not-reset");
  const effectiveCap = Math.min(
    settings.maxEscalationCostUsd,
    MAX_ESCALATION_COST_CEILING_USD,
  );
  if (
    !Number.isFinite(effectiveCap) ||
    effectiveCap <= 0 ||
    (task.estimatedCostUsd !== undefined &&
      (!Number.isFinite(task.estimatedCostUsd) ||
        task.estimatedCostUsd > effectiveCap))
  )
    return blockedDecision("local-only", "cost-cap-exceeded");
  if (tripwires?.blockEscalation === true)
    return blockedDecision("local-only", "tripwire-blocked");
  return undefined;
}

export function evaluateEscalationDecision(
  input: EscalationEvaluationInput,
): EscalationDecision {
  const precondition = checkPreconditions(input);
  if (precondition !== undefined) return precondition;
  const repoCheck = isAllowlistedPublicRepo(
    input.repository,
    input.settings.allowlistedPublicRepos,
  );
  if (repoCheck !== "ok") return blockedDecision("local-only", repoCheck);
  const safety = checkSafetyAndBudget(input);
  if (safety !== undefined) return safety;
  return {
    decision: "escalate-frontier",
    allowed: true,
    reason: "bounded-escalation-approved",
    remainingEscalationsAfter: 0,
  };
}
