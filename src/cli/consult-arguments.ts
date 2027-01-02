import { parseArgs } from "node:util";
import {
  CONSULTANT_LIMITS,
  type ActiveConsultantMode,
} from "../consultant/types.ts";

export type ConsultInvocation =
  | { readonly kind: "consult-help" }
  | {
      readonly kind: "consult-packs";
      readonly json: boolean;
    }
  | {
      readonly kind: "consult";
      readonly question: string;
      readonly domain: string | undefined;
      readonly mode: ActiveConsultantMode | undefined;
      readonly baseUrl: string | undefined;
      readonly modelId: string | undefined;
      readonly maxSnippets: number | undefined;
      readonly timeoutMs: number | undefined;
      readonly json: boolean;
    }
  | {
      readonly kind: "usage-error";
      readonly code: string;
      readonly json: boolean;
    };

const consultOptions = {
  help: { type: "boolean", short: "h" },
  json: { type: "boolean" },
  domain: { type: "string" },
  mode: { type: "string" },
  "base-url": { type: "string" },
  model: { type: "string" },
  "max-snippets": { type: "string" },
  "timeout-ms": { type: "string" },
} as const;

const validModes: readonly ActiveConsultantMode[] = [
  "snippets_only",
  "targeted_excerpts",
  "full_prefix_pack",
];

function parseErrorCode(error: unknown): string {
  if (!(error instanceof Error) || !("code" in error))
    return "invalid-invocation";
  return String(error.code) === "ERR_PARSE_ARGS_UNKNOWN_OPTION"
    ? "unknown-option"
    : "missing-value";
}

function parsePositiveInteger(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  if (!/^\d+$/.test(raw)) return Number.NaN;
  return Number(raw);
}

function parseMode(
  raw: string | undefined,
): ActiveConsultantMode | undefined | "invalid" {
  if (raw === undefined) return undefined;
  return validModes.find((item) => item === raw) ?? "invalid";
}

function parsePacksSubcommand(
  values: Readonly<Record<string, string | boolean | undefined>>,
  extra: readonly string[],
): ConsultInvocation {
  const json = values["json"] === true;
  const disallowed = Object.keys(values).some(
    (name) => name !== "json" && name !== "help",
  );
  if (disallowed)
    return { kind: "usage-error", code: "unexpected-option", json };
  if (extra.length > 0)
    return { kind: "usage-error", code: "unexpected-argument", json };
  return { kind: "consult-packs", json };
}

function inBounds(
  value: number | null,
  bounds: { readonly min: number; readonly max?: number },
): boolean {
  if (value === null) return true;
  if (!Number.isInteger(value) || value < bounds.min) return false;
  return bounds.max === undefined || value <= bounds.max;
}

function buildQuestionInvocation(
  question: string,
  values: ReturnType<
    typeof parseArgs<{
      options: typeof consultOptions;
      allowPositionals: true;
    }>
  >["values"],
): ConsultInvocation {
  const json = values.json === true;
  const mode = parseMode(values.mode);
  if (mode === "invalid")
    return { kind: "usage-error", code: "invalid-option", json };
  const maxSnippets = parsePositiveInteger(values["max-snippets"]);
  const timeoutMs = parsePositiveInteger(values["timeout-ms"]);
  if (
    !inBounds(maxSnippets, { min: 1, max: CONSULTANT_LIMITS.maxSnippetsCap }) ||
    !inBounds(timeoutMs, { min: 1 })
  )
    return { kind: "usage-error", code: "invalid-option", json };
  return {
    kind: "consult",
    question,
    domain: values.domain,
    mode,
    baseUrl: values["base-url"],
    modelId: values.model,
    maxSnippets: maxSnippets === null ? undefined : maxSnippets,
    timeoutMs: timeoutMs === null ? undefined : timeoutMs,
    json,
  };
}

export function consultInvocation(
  argumentsList: readonly string[],
): ConsultInvocation {
  const jsonFlag = argumentsList.includes("--json");
  let parsed: ReturnType<
    typeof parseArgs<{
      options: typeof consultOptions;
      allowPositionals: true;
    }>
  >;
  try {
    parsed = parseArgs({
      args: [...argumentsList],
      options: consultOptions,
      allowPositionals: true,
    });
  } catch (error) {
    return { kind: "usage-error", code: parseErrorCode(error), json: jsonFlag };
  }
  const { values, positionals } = parsed;
  if (values.help === true) return { kind: "consult-help" };
  const json = values.json === true;
  const [first, ...rest] = positionals;
  if (first === undefined)
    return { kind: "usage-error", code: "missing-argument", json };
  if (first === "packs") return parsePacksSubcommand(values, rest);
  if (rest.length > 0)
    return { kind: "usage-error", code: "unexpected-argument", json };
  return buildQuestionInvocation(first, values);
}
