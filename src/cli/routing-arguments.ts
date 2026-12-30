import { parseArgs } from "node:util";
import type { RepositoryVisibility } from "../routing/policy.ts";

export type RoutingInvocation =
  | { readonly kind: "routing-help" }
  | {
      readonly kind: "routing-status";
      readonly json: boolean;
    }
  | {
      readonly kind: "routing-check";
      readonly repo: string | undefined;
      readonly visibility: RepositoryVisibility | undefined;
      readonly escalationsUsed: number;
      readonly localPassed: boolean;
      readonly worktreeReset: boolean;
      readonly costUsd: number | undefined;
      readonly texts: readonly string[];
      readonly tripwires: string | undefined;
      readonly json: boolean;
    }
  | {
      readonly kind: "routing-tripwires";
      readonly input: string;
      readonly json: boolean;
    }
  | {
      readonly kind: "usage-error";
      readonly code: string;
      readonly json: boolean;
    };

const routingOptions = {
  help: { type: "boolean", short: "h" },
  json: { type: "boolean" },
  repo: { type: "string" },
  visibility: { type: "string" },
  "escalations-used": { type: "string" },
  "local-passed": { type: "boolean" },
  "worktree-reset": { type: "boolean" },
  "cost-usd": { type: "string" },
  text: { type: "string", multiple: true },
  tripwires: { type: "string" },
  input: { type: "string" },
} as const;

type ParsedRouting = ReturnType<
  typeof parseArgs<{ options: typeof routingOptions; allowPositionals: true }>
>;

function parseErrorCode(error: unknown): string {
  if (!(error instanceof Error) || !("code" in error))
    return "invalid-invocation";
  return String(error.code) === "ERR_PARSE_ARGS_UNKNOWN_OPTION"
    ? "unknown-option"
    : "missing-value";
}

function parseVisibility(
  value: string | undefined,
): RepositoryVisibility | undefined | "invalid" {
  if (value === undefined) return undefined;
  if (value === "public" || value === "private" || value === "unknown")
    return value;
  return "invalid";
}

function parseNumber(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (value.trim() === "") return Number.NaN;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

function unexpectedOptions(
  values: ParsedRouting["values"],
  allowed: readonly string[],
): boolean {
  return Object.keys(values).some((key) => !allowed.includes(key));
}

function hasValidCheckValues(input: {
  readonly escalationsUsed: number;
  readonly costUsd: number | undefined;
  readonly tripwires: string | undefined;
}): boolean {
  if (!Number.isInteger(input.escalationsUsed) || input.escalationsUsed < 0)
    return false;
  if (
    input.costUsd !== undefined &&
    (!Number.isFinite(input.costUsd) || input.costUsd < 0)
  )
    return false;
  return input.tripwires === undefined || input.tripwires.trim() !== "";
}

function checkInvocation(
  values: ParsedRouting["values"],
  rest: readonly string[],
): RoutingInvocation {
  const json = values.json === true;
  if (
    unexpectedOptions(values, [
      "json",
      "repo",
      "visibility",
      "escalations-used",
      "local-passed",
      "worktree-reset",
      "cost-usd",
      "text",
      "tripwires",
    ])
  )
    return { kind: "usage-error", code: "unexpected-option", json };
  if (rest.length > 0)
    return { kind: "usage-error", code: "unexpected-argument", json };
  const visibility = parseVisibility(values.visibility);
  if (visibility === "invalid")
    return { kind: "usage-error", code: "invalid-option", json };
  const escalationsUsed = parseNumber(values["escalations-used"]) ?? 0;
  const costUsd = parseNumber(values["cost-usd"]);
  if (
    !hasValidCheckValues({
      escalationsUsed,
      costUsd,
      tripwires: values.tripwires,
    })
  )
    return { kind: "usage-error", code: "invalid-option", json };
  return {
    kind: "routing-check",
    repo: values.repo,
    visibility,
    escalationsUsed,
    localPassed: values["local-passed"] === true,
    worktreeReset: values["worktree-reset"] === true,
    costUsd,
    texts: values.text ?? [],
    tripwires: values.tripwires,
    json,
  };
}

function tripwiresInvocation(
  values: ParsedRouting["values"],
  rest: readonly string[],
): RoutingInvocation {
  const json = values.json === true;
  if (unexpectedOptions(values, ["json", "input"]))
    return { kind: "usage-error", code: "unexpected-option", json };
  if (rest.length > 0)
    return { kind: "usage-error", code: "unexpected-argument", json };
  if (values.input === undefined || values.input === "")
    return { kind: "usage-error", code: "missing-option", json };
  return { kind: "routing-tripwires", input: values.input, json };
}

function statusInvocation(
  values: ParsedRouting["values"],
  rest: readonly string[],
): RoutingInvocation {
  const json = values.json === true;
  if (unexpectedOptions(values, ["json"]))
    return { kind: "usage-error", code: "unexpected-option", json };
  if (rest.length > 0)
    return { kind: "usage-error", code: "unexpected-argument", json };
  return { kind: "routing-status", json };
}

export function routingInvocation(
  argumentsList: readonly string[],
): RoutingInvocation {
  const jsonFlag = argumentsList.includes("--json");
  let parsed: ParsedRouting;
  try {
    parsed = parseArgs({
      args: [...argumentsList],
      options: routingOptions,
      allowPositionals: true,
    });
  } catch (error) {
    return { kind: "usage-error", code: parseErrorCode(error), json: jsonFlag };
  }
  const { values, positionals } = parsed;
  if (values.help === true) return { kind: "routing-help" };
  const json = values.json === true;
  const [subcommand, ...rest] = positionals;
  if (subcommand === undefined)
    return { kind: "usage-error", code: "missing-argument", json };
  if (subcommand === "status") return statusInvocation(values, rest);
  if (subcommand === "check") return checkInvocation(values, rest);
  if (subcommand === "tripwires") return tripwiresInvocation(values, rest);
  return { kind: "usage-error", code: "unknown-command", json };
}
