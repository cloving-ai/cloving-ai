import { parseArgs } from "node:util";
import { configInvocation, type ConfigInvocation } from "./config-arguments.ts";
import {
  consultInvocation,
  type ConsultInvocation,
} from "./consult-arguments.ts";
import { repositoryArguments } from "./repository-arguments.ts";
import { phoneInvocation, type PhoneInvocation } from "./phone-arguments.ts";
import {
  routingInvocation,
  type RoutingInvocation,
} from "./routing-arguments.ts";
import { isRuntimeCommand, runtimeInvocation } from "./runtime-arguments.ts";
import type { GivenOption, RuntimeInvocation } from "./runtime-invocation.ts";

export type Invocation = { readonly repository?: string } & (
  | PhoneInvocation
  | ConfigInvocation
  | ConsultInvocation
  | RoutingInvocation
  | { readonly kind: "config-help" }
  | { readonly kind: "help" }
  | { readonly kind: "version" }
  | {
      readonly kind: "mcp";
      readonly channel?: true;
      readonly workspace?: true;
    }
  | { readonly kind: "mcp-help" }
  | { readonly kind: "init-prompt" }
  | {
      readonly kind: "init";
      readonly harness: string | undefined;
      readonly path: "local" | "factory" | undefined;
    }
  | { readonly kind: "init-prompt-help" }
  | { readonly kind: "init-help" }
  | { readonly kind: "doctor-help" }
  | { readonly kind: "doctor"; readonly json: boolean }
  | { readonly kind: "themes-help" }
  | { readonly kind: "themes"; readonly json: boolean }
  | { readonly kind: "validate-help" }
  | {
      readonly kind: "validate";
      readonly manifest: string;
      readonly input: string | null;
      readonly json: boolean;
    }
  | RuntimeInvocation
  | {
      readonly kind: "usage-error";
      readonly code: string;
      readonly json: boolean;
    }
);

const errorCodes: Readonly<Record<string, string>> = {
  ERR_PARSE_ARGS_UNKNOWN_OPTION: "unknown-option",
  ERR_PARSE_ARGS_INVALID_OPTION_VALUE: "missing-value",
};

const options = {
  help: { type: "boolean", short: "h" },
  version: { type: "boolean", short: "v" },
  input: { type: "string" },
  json: { type: "boolean" },
  active: { type: "boolean" },
  prompt: { type: "string" },
  ticket: { type: "string" },
  next: { type: "boolean" },
  port: { type: "string" },
  text: { type: "string" },
  "command-id": { type: "string" },
  "expected-revision": { type: "string" },
  generation: { type: "string" },
  "subject-digest": { type: "string" },
  limit: { type: "string" },
  after: { type: "string" },
  follow: { type: "boolean" },
  since: { type: "string" },
  from: { type: "string" },
  bundle: { type: "string" },
  note: { type: "string" },
  now: { type: "boolean" },
  repository: { type: "string" },
  harness: { type: "string" },
  local: { type: "boolean" },
  factory: { type: "boolean" },
  at: { type: "string" },
  cancel: { type: "boolean" },
  "resume-queue": { type: "boolean" },
  settings: { type: "string" },
  set: { type: "string" },
  update: { type: "boolean" },
  within: { type: "string" },
  workspace: { type: "boolean" },
  workflow: { type: "string" },
  title: { type: "string" },
  label: { type: "string" },
  clear: { type: "boolean" },
  channel: { type: "boolean" },
} as const;

type Parsed = ReturnType<
  typeof parseArgs<{
    options: typeof options;
    allowPositionals: true;
    tokens: true;
  }>
>;

const textOptions = ["--prompt", "--text", "--note"];

function knownFlag(token: string): boolean {
  if (token.startsWith("--")) return Object.hasOwn(options, token.slice(2));
  return token === "-h" || token === "-v";
}

function attached(option: string, value: string): readonly string[] {
  return value.startsWith("-") && !knownFlag(value)
    ? [`${option}=${value}`]
    : [option, value];
}

function textValues(argumentsList: readonly string[]): readonly string[] {
  const joined: string[] = [];
  let option: string | undefined;
  for (const token of argumentsList) {
    const pending = option;
    option =
      pending === undefined && textOptions.includes(token) ? token : undefined;
    if (pending !== undefined) joined.push(...attached(pending, token));
    else if (option === undefined) joined.push(token);
  }
  return option === undefined ? joined : [...joined, option];
}

export function parseInvocation(given: readonly string[]): Invocation {
  const selected = repositoryArguments(given, options);
  if (typeof selected === "string")
    return {
      kind: "usage-error",
      code: selected,
      json: given.includes("--json"),
    };
  const invocation = selectedInvocation(selected.argumentsList);
  if (selected.repository === undefined) return invocation;
  if (invocation.kind === "mcp" && invocation.workspace === true)
    return { kind: "usage-error", code: "unexpected-option", json: false };
  return { ...invocation, repository: selected.repository };
}

function delegatedInvocation(given: readonly string[]): Invocation | undefined {
  const [head, ...rest] = given;
  if (head === "config") {
    const outcome = configInvocation(rest);
    return typeof outcome === "string"
      ? { kind: "usage-error", code: outcome, json: given.includes("--json") }
      : outcome;
  }
  if (head === "phone") return phoneInvocation(rest);
  if (head === "consult") return consultInvocation(rest);
  if (head === "routing") return routingInvocation(rest);
  return undefined;
}

function selectedInvocation(given: readonly string[]): Invocation {
  const delegated = delegatedInvocation(given);
  if (delegated !== undefined) return delegated;
  const argumentsList = textValues(given);
  const json = given.includes("--json");
  const parsed = parsedArguments(argumentsList);
  if (typeof parsed === "string")
    return { kind: "usage-error", code: parsed, json };
  const { values, positionals, tokens } = parsed;
  const [command, ...remaining] = positionals;
  if (command === undefined) return topLevel(values);
  const inspection = inspectionInvocation(command, { values, remaining });
  if (inspection !== undefined) return inspection;
  if (command === "workflows" && remaining[0] === "validate")
    return validation(values, remaining.slice(1));
  const outcome = runtimeInvocation({
    command,
    positionals: remaining,
    options: givenOptions(tokens),
  });
  if (typeof outcome === "string")
    return { kind: "usage-error", code: outcome, json };
  return outcome;
}

function inspectionInvocation(
  command: string,
  input: {
    readonly values: Parsed["values"];
    readonly remaining: readonly string[];
  },
): Invocation | undefined {
  const { values, remaining } = input;
  if (command === "init") return initInvocation(values, remaining);
  if (command === "doctor") return doctorInvocation(values, remaining);
  if (command === "themes") return themesInvocation(values, remaining);
  if (command === "mcp") return mcpInvocation(values, remaining);
  if (command === "init-prompt") return promptInvocation(values, remaining);
  return undefined;
}

function initInvocation(
  values: Parsed["values"],
  remaining: readonly string[],
): Invocation {
  if (unexpected(values, ["harness", "help", "local", "factory"]))
    return { kind: "usage-error", code: "unexpected-option", json: false };
  if (remaining.length > 0)
    return { kind: "usage-error", code: "unexpected-argument", json: false };
  if (values.help) return { kind: "init-help" };
  if (values.local === true && values.factory === true)
    return { kind: "usage-error", code: "conflicting-option", json: false };
  return { kind: "init", harness: values.harness, path: initPath(values) };
}

function initPath(values: Parsed["values"]): "local" | "factory" | undefined {
  if (values.local === true) return "local";
  if (values.factory === true) return "factory";
  return undefined;
}

function mcpInvocation(
  values: Parsed["values"],
  remaining: readonly string[],
): Invocation {
  if (unexpected(values, ["help", "channel", "workspace"]))
    return { kind: "usage-error", code: "unexpected-option", json: false };
  if (remaining.length > 0)
    return { kind: "usage-error", code: "unexpected-argument", json: false };
  if (values.help === true) return { kind: "mcp-help" };
  return {
    kind: "mcp",
    ...(values.channel === true ? { channel: true } : {}),
    ...(values.workspace === true ? { workspace: true } : {}),
  };
}

function promptInvocation(
  values: Parsed["values"],
  remaining: readonly string[],
): Invocation {
  if (unexpected(values, ["help"]))
    return {
      kind: "usage-error",
      code: "unexpected-option",
      json: values.json === true,
    };
  if (remaining.length > 0)
    return { kind: "usage-error", code: "unexpected-argument", json: false };
  return { kind: values.help ? "init-prompt-help" : "init-prompt" };
}

function doctorInvocation(
  values: Parsed["values"],
  remaining: readonly string[],
): Invocation {
  const json = values.json === true;
  if (unexpected(values, ["help", "json"]))
    return { kind: "usage-error", code: "unexpected-option", json };
  if (remaining.length > 0)
    return { kind: "usage-error", code: "unexpected-argument", json };
  return values.help ? { kind: "doctor-help" } : { kind: "doctor", json };
}

function themesInvocation(
  values: Parsed["values"],
  remaining: readonly string[],
): Invocation {
  const json = values.json === true;
  if (unexpected(values, ["help", "json"]))
    return { kind: "usage-error", code: "unexpected-option", json };
  if (values.help) return { kind: "themes-help" };
  const [subcommand, ...extra] = remaining;
  if (subcommand === undefined)
    return { kind: "usage-error", code: "missing-argument", json };
  if (subcommand !== "list")
    return { kind: "usage-error", code: "unknown-command", json };
  if (extra.length > 0)
    return { kind: "usage-error", code: "unexpected-argument", json };
  return { kind: "themes", json };
}

function parsedArguments(argumentsList: readonly string[]): Parsed | string {
  try {
    return parseArgs({
      args: [...argumentsList],
      allowPositionals: true,
      options,
      tokens: true,
    });
  } catch (error) {
    if (!knownCommand(lenientPositionals(argumentsList)))
      return "unknown-command";
    const code =
      error instanceof Error && "code" in error ? String(error.code) : "";
    return errorCodes[code] ?? "invalid-invocation";
  }
}

function lenientPositionals(
  argumentsList: readonly string[],
): readonly string[] {
  return parseArgs({
    args: [...argumentsList],
    allowPositionals: true,
    options,
    strict: false,
  }).positionals;
}

function knownCommand(positionals: readonly string[]): boolean {
  const [command, subcommand] = positionals;
  if (command === undefined) return true;
  if (command === "workflows") return subcommand === "validate";
  if (["doctor", "init-prompt", "init", "mcp", "themes"].includes(command))
    return true;
  return isRuntimeCommand(command);
}

function givenOptions(tokens: Parsed["tokens"]): GivenOption[] {
  return tokens.flatMap((token) =>
    token.kind === "option" ? [{ name: token.name, value: token.value }] : [],
  );
}

function unexpected(
  values: Parsed["values"],
  allowed: readonly string[],
): boolean {
  return Object.keys(values).some((name) => !allowed.includes(name));
}

function validation(
  values: Parsed["values"],
  remaining: readonly string[],
): Invocation {
  const json = values.json === true;
  if (unexpected(values, ["help", "input", "json"]))
    return { kind: "usage-error", code: "unexpected-option", json };
  if (values.help) return { kind: "validate-help" };
  const [manifest, ...extra] = remaining;
  if (manifest === undefined)
    return { kind: "usage-error", code: "missing-argument", json };
  if (extra.length > 0)
    return { kind: "usage-error", code: "unexpected-argument", json };
  return { kind: "validate", manifest, input: values.input ?? null, json };
}

function topLevel(values: Parsed["values"]): Invocation {
  const json = values.json === true;
  if (unexpected(values, ["help", "version"]))
    return { kind: "usage-error", code: "unexpected-option", json };
  return values.version ? { kind: "version" } : { kind: "help" };
}
