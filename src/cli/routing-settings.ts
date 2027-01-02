import {
  CONSULTANT_LIMITS,
  DEFAULT_CONSULTANT_BASE_URL,
  DEFAULT_CONSULTANT_MODEL_ID,
  type ConsultantMode,
} from "../consultant/types.ts";
import { assertLoopbackBaseUrl } from "../consultant/omlx.ts";
import {
  defaultRoutingSettings,
  MAX_ESCALATION_COST_CEILING_USD,
  MAX_ESCALATIONS_CEILING,
  normalizeRepoSlug,
  type RoutingMode,
  type RoutingSettings,
} from "../routing/policy.ts";
import { projectSettings } from "./project-settings.ts";

export interface ConsultantSettings {
  readonly mode: ConsultantMode;
  readonly baseUrl: string;
  readonly modelId: string;
  readonly maxConcurrentRequests: number;
  readonly timeoutMs: number;
}

export interface EffectiveRoutingConfig {
  readonly routing: RoutingSettings;
  readonly consultant: ConsultantSettings;
  readonly privateTexts: readonly string[];
}

export const defaultConsultantSettings: ConsultantSettings = Object.freeze({
  mode: "off",
  baseUrl: DEFAULT_CONSULTANT_BASE_URL,
  modelId: DEFAULT_CONSULTANT_MODEL_ID,
  maxConcurrentRequests: CONSULTANT_LIMITS.maxConcurrentRequests,
  timeoutMs: CONSULTANT_LIMITS.defaultTimeoutMs,
});

function parseRoutingMode(value: string | undefined): RoutingMode {
  if (
    value === "off" ||
    value === "direct-local" ||
    value === "direct-frontier" ||
    value === "bounded-escalation"
  )
    return value;
  return defaultRoutingSettings.mode;
}

function parseConsultantMode(value: string | undefined): ConsultantMode {
  if (
    value === "off" ||
    value === "snippets_only" ||
    value === "targeted_excerpts" ||
    value === "full_prefix_pack"
  )
    return value;
  return defaultConsultantSettings.mode;
}

function parseStrictJsonStringArray(
  raw: string,
  errorMessage: string,
): readonly string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(errorMessage);
  }
  if (
    !Array.isArray(parsed) ||
    !parsed.every((item) => typeof item === "string")
  )
    throw new Error(errorMessage);
  return parsed;
}

function parsePrivateTexts(raw: string | undefined): readonly string[] {
  if (raw === undefined) return [];
  return parseStrictJsonStringArray(
    raw,
    "invalid-private-texts: CLOVING_PRIVATE_TEXTS is not a JSON list of texts.",
  );
}

function parseAllowlist(raw: string | undefined): readonly string[] {
  if (raw === undefined || raw.trim() === "") return [];
  const trimmed = raw.trim();
  const entries = trimmed.startsWith("[")
    ? parseStrictJsonStringArray(
        trimmed,
        "invalid-allowlist: CLOVING_ROUTING_ALLOWLISTED_PUBLIC_REPOS is not a valid JSON list of slugs.",
      )
    : trimmed
        .split(",")
        .map((item) => item.trim())
        .filter((item) => item.length > 0);
  return entries
    .map((entry) => normalizeRepoSlug(entry))
    .filter((entry): entry is string => entry !== undefined);
}

function parseStrictPositiveNumber(
  raw: string | undefined,
  spec: { readonly fallback: number; readonly errorMessage: string },
): number {
  if (raw === undefined) return spec.fallback;
  const trimmed = raw.trim();
  if (trimmed === "") throw new Error(spec.errorMessage);
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed <= 0)
    throw new Error(spec.errorMessage);
  return parsed;
}

function parseBoundedNumber(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function resolveEnvironment(
  environment: Readonly<NodeJS.ProcessEnv>,
  repository: string | undefined,
): Readonly<NodeJS.ProcessEnv> {
  if (repository === undefined) return environment;
  return projectSettings(environment, repository).environment;
}

export function resolveEffectiveRoutingConfig(input: {
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  readonly repository?: string | undefined;
}): EffectiveRoutingConfig {
  const env = resolveEnvironment(input.environment, input.repository);
  const maxEscalations = parseBoundedNumber(
    env["CLOVING_ROUTING_MAX_ESCALATIONS"],
    MAX_ESCALATIONS_CEILING,
  );
  const maxCostUsd = parseStrictPositiveNumber(
    env["CLOVING_ROUTING_MAX_ESCALATION_COST_USD"],
    {
      fallback: MAX_ESCALATION_COST_CEILING_USD,
      errorMessage:
        "invalid-routing-cost-limit: CLOVING_ROUTING_MAX_ESCALATION_COST_USD must be a positive number.",
    },
  );
  const rawBaseUrl =
    env["CLOVING_CONSULTANT_BASE_URL"] ?? defaultConsultantSettings.baseUrl;
  const baseUrl = assertLoopbackBaseUrl(rawBaseUrl);
  const rawConcurrency = Math.floor(
    parseBoundedNumber(
      env["CLOVING_CONSULTANT_MAX_CONCURRENCY"],
      defaultConsultantSettings.maxConcurrentRequests,
    ),
  );
  const rawTimeout = Math.floor(
    parseBoundedNumber(
      env["CLOVING_CONSULTANT_TIMEOUT_MS"],
      defaultConsultantSettings.timeoutMs,
    ),
  );
  return {
    routing: {
      mode: parseRoutingMode(env["CLOVING_ROUTING_MODE"]),
      allowlistedPublicRepos: parseAllowlist(
        env["CLOVING_ROUTING_ALLOWLISTED_PUBLIC_REPOS"],
      ),
      maxEscalationsPerTask: maxEscalations,
      maxEscalationCostUsd: maxCostUsd,
    },
    consultant: {
      mode: parseConsultantMode(env["CLOVING_CONSULTANT_MODE"]),
      baseUrl,
      modelId:
        env["CLOVING_CONSULTANT_MODEL_ID"] ?? defaultConsultantSettings.modelId,
      maxConcurrentRequests: Math.max(
        1,
        Math.min(CONSULTANT_LIMITS.maxConcurrentRequests, rawConcurrency),
      ),
      timeoutMs: Math.max(
        CONSULTANT_LIMITS.minTimeoutMs,
        Math.min(CONSULTANT_LIMITS.maxTimeoutMs, rawTimeout),
      ),
    },
    privateTexts: parsePrivateTexts(env["CLOVING_PRIVATE_TEXTS"]),
  };
}
