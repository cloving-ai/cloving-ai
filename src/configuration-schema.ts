import project from "./project-config.schema.json" with { type: "json" };
import privateConfig from "./private-config.schema.json" with { type: "json" };
import { record, type Fields } from "./protocol.ts";
import { parseCommands, type LocalCommands } from "./command-settings.ts";
import { checkScheduleTiming } from "./workflow-schedule.ts";
import type { TurnProfiles } from "./turn-profile.ts";
import type { TokenPrices } from "./token-prices.ts";
import { isTurnCommand } from "./harness-defaults.ts";
import type { CommitSignatures, TurnVariables } from "./turn-environment.ts";
import { isQueuesSetting, type QueuesSetting } from "./queue-settings.ts";
import type { RedGreenSettings } from "./setting-value.ts";

export type { RedGreenSettings } from "./setting-value.ts";

export interface Configuration {
  readonly version: 1;
  readonly checks?: {
    readonly beforeMerge?: readonly string[];
    readonly required?: readonly string[];
    readonly redGreen?: RedGreenSettings;
  };
  readonly merge?: { readonly mode?: "direct" | "queue" };
  readonly tickets?: {
    readonly command?: readonly string[];
    readonly nextCommand?: readonly string[];
    readonly readyCommand?: readonly string[];
  };
  readonly queue?: {
    readonly everySeconds?: number;
    readonly lanes?: number;
    readonly workingLanes?: number;
    readonly globalLanes?: number;
    readonly globalWorkingLanes?: number;
    readonly maxLoadPerCore?: number;
    readonly maxMemoryPressure?: "normal" | "warn";
    readonly dailySpendLimitUsd?: number;
  };
  readonly queues?: QueuesSetting;
  readonly limits?: {
    readonly effects?: number;
    readonly chain?: number;
  };
  readonly effects?: { readonly reserved?: number };
  readonly spend?: { readonly scope?: "queue" | "all" };
  readonly harness?: {
    readonly name?: string;
    readonly turn?: readonly string[];
    readonly output?: "text";
    readonly kind?: "file" | "shell";
    readonly path?: string;
    readonly command?: readonly string[];
  };
  readonly profiles?: TurnProfiles;
  readonly fallbackModels?: readonly string[];
  readonly tokenPrices?: TokenPrices;
  readonly privateTexts?: readonly string[];
  readonly commands?: LocalCommands;
  readonly commandSeconds?: number;
  readonly schedules?: Readonly<Record<string, Fields>>;
  readonly notify?: { readonly command?: readonly string[] };
  readonly watch?: {
    readonly port?: number | "off";
    readonly actions?: "on" | "off";
    readonly theme?: string;
  };
  readonly selfUpdate?: { readonly everySeconds?: number };
  readonly github?: { readonly command?: readonly string[] };
  readonly workflows?: { readonly folder?: string };
  readonly retention?: {
    readonly days?: number | null;
    readonly action?: "archive" | "delete";
    readonly archiveFolder?: string | null;
  };
  readonly turns?: {
    readonly commitSignatures?: CommitSignatures;
    readonly environment?: TurnVariables;
  };
  readonly demo?: { readonly tool?: string };
  readonly routing?: {
    readonly mode?:
      "off" | "direct-local" | "direct-frontier" | "bounded-escalation";
    readonly allowlistedPublicRepos?: readonly string[];
    readonly maxEscalationsPerTask?: number;
    readonly maxEscalationCostUsd?: number;
  };
  readonly consultant?: {
    readonly mode?:
      "off" | "snippets_only" | "targeted_excerpts" | "full_prefix_pack";
    readonly baseUrl?: string;
    readonly modelId?: string;
    readonly maxConcurrentRequests?: number;
    readonly timeoutMs?: number;
  };
}

interface Schema {
  readonly type?: string;
  readonly const?: unknown;
  readonly enum?: readonly unknown[];
  readonly properties?: Readonly<Record<string, Schema>>;
  readonly additionalProperties?: boolean | Schema;
  readonly propertyNames?: { readonly pattern: string };
  readonly items?: Schema;
  readonly required?: readonly string[];
  readonly pattern?: string;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly exclusiveMinimum?: number;
  readonly maxItems?: number;
  readonly minItems?: number;
  readonly anyOf?: readonly Schema[];
}

const schemas: Readonly<Record<string, Schema>> = {
  project,
  private: privateConfig,
};

const refusalCodes: ReadonlyMap<string, string> = new Map([
  ["effects.reserved", "invalid-effect-settings"],
]);

function invalid(field: string): never {
  throw new Error(refusalCodes.get(field) ?? `invalid-setting: ${field}`);
}

interface Checked {
  readonly schema: Schema;
  readonly field: string;
}

function text(value: unknown, { schema, field }: Checked): void {
  if (typeof value !== "string") invalid(field);
  if (schema.pattern !== undefined && !new RegExp(schema.pattern).test(value))
    invalid(field);
}

function number(value: unknown, { schema, field }: Checked): void {
  if (typeof value !== "number" || !Number.isFinite(value)) invalid(field);
  if (schema.type === "integer" && !Number.isInteger(value)) invalid(field);
  bounds(value, { schema, field });
}

function bounds(value: number, { schema, field }: Checked): void {
  if (schema.minimum !== undefined && value < schema.minimum) invalid(field);
  if (schema.maximum !== undefined && value > schema.maximum) invalid(field);
  if (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum)
    invalid(field);
}

function validCommands(value: unknown): boolean {
  try {
    parseCommands(JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

function validSchedules(value: unknown): boolean {
  const schedules = record(value);
  if (schedules === undefined) return false;
  return Object.values(schedules).every((schedule) => {
    const fields = record(schedule);
    return fields !== undefined && checkScheduleTiming(fields).kind === "valid";
  });
}

const specialChecks: Readonly<Record<string, (value: unknown) => boolean>> = {
  "harness.turn": isTurnCommand,
  commands: validCommands,
  schedules: validSchedules,
  queues: isQueuesSetting,
};

function scalar(value: unknown, checked: Checked): void {
  const { schema, field } = checked;
  const special = specialChecks[field];
  if (special !== undefined && !special(value)) invalid(field);
  if ("const" in schema && value !== schema.const) invalid(field);
  if (schema.enum !== undefined && !schema.enum.includes(value)) invalid(field);
  if (schema.type === "string") text(value, checked);
  if (schema.type === "number" || schema.type === "integer")
    number(value, checked);
}

function childSchema(name: string, { schema, field }: Checked): Schema | true {
  const properties = schema.properties ?? {};
  const child = Object.hasOwn(properties, name)
    ? properties[name]
    : schema.additionalProperties;
  if (child === false || child === undefined)
    throw new Error(`unknown-setting: ${field}`);
  if (
    schema.propertyNames !== undefined &&
    !new RegExp(schema.propertyNames.pattern).test(name)
  )
    invalid(field);
  return child;
}

function validateObject(value: unknown, { schema, field }: Checked): void {
  const object = record(value);
  if (object === undefined) invalid(field);
  for (const required of schema.required ?? [])
    if (!Object.hasOwn(object, required)) invalid(`${field}.${required}`);
  for (const [name, item] of Object.entries(object)) {
    const path = field === "" ? name : `${field}.${name}`;
    const child = childSchema(name, { schema, field: path });
    if (typeof child === "object")
      validate(item, { schema: child, field: path });
  }
}

function matches(value: unknown, schema: Schema): boolean {
  try {
    validate(value, { schema, field: "" });
    return true;
  } catch {
    return false;
  }
}

function validate(value: unknown, checked: Checked): void {
  const { schema, field } = checked;
  const { anyOf } = schema;
  if (anyOf !== undefined && !anyOf.some((option) => matches(value, option)))
    invalid(field);
  if (anyOf !== undefined) return;
  scalar(value, checked);
  if (schema.type === "object") validateObject(value, checked);
  if (schema.type === "array") validateArray(value, checked);
}

function validateArray(value: unknown, { schema, field }: Checked): void {
  if (!Array.isArray(value)) invalid(field);
  if (schema.maxItems !== undefined && value.length > schema.maxItems)
    invalid(field);
  if (schema.minItems !== undefined && value.length < schema.minItems)
    invalid(field);
  if (schema.items === undefined) return;
  for (const [index, item] of value.entries())
    validate(item, {
      schema: schema.items,
      field: `${field}.${String(index)}`,
    });
}

function validateConfiguration(
  value: unknown,
  scope: "project" | "private",
): asserts value is Configuration {
  const object = record(value);
  if (object === undefined) invalid("$");
  if (object["version"] !== 1)
    throw new Error("unsupported-config-version: version");
  if (scope === "project") {
    for (const field of Object.keys(object))
      if (
        Object.hasOwn(privateConfig.properties, field) &&
        !Object.hasOwn(project.properties, field)
      )
        throw new Error(`private-setting-in-project-file: ${field}`);
  }
  validate(object, { schema: schemas[scope] ?? {}, field: "" });
}

export function configuration(
  value: unknown,
  scope: "project" | "private",
): Configuration {
  validateConfiguration(value, scope);
  return value;
}

export function settingScope(field: string): "project" | "private" {
  fieldSchema(field);
  let schema: Schema | undefined = project;
  for (const name of field.split(".")) schema = schema?.properties?.[name];
  return schema === undefined ? "private" : "project";
}

function fieldSchema(field: string): Schema {
  if (!settingFields().includes(field))
    throw new Error(`unknown-setting: ${field}`);
  let schema: Schema = privateConfig;
  for (const name of field.split(".")) {
    if (schema.type !== "object") throw new Error(`unknown-setting: ${field}`);
    const child = childSchema(name, { schema, field });
    if (typeof child !== "object") throw new Error(`unknown-setting: ${field}`);
    schema = child;
  }
  return schema;
}

export function validateSetting(field: string, value: unknown): void {
  const schema = fieldSchema(field);
  if (
    schema.minimum !== undefined &&
    schema.maximum !== undefined &&
    typeof value === "number" &&
    (value < schema.minimum || value > schema.maximum)
  )
    throw new Error(
      `invalid-setting: ${field} must be from ${String(schema.minimum)} to ${String(schema.maximum)}`,
    );
  validate(value, { schema, field });
}

export function settingFields(): readonly string[] {
  return Object.entries(privateConfig.properties).flatMap(([name, schema]) => {
    if (name === "version") return [];
    return "properties" in schema
      ? Object.keys(schema.properties).map((child) => `${name}.${child}`)
      : [name];
  });
}
