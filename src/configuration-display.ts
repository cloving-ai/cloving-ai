import { queueFileLayers } from "./queue-settings.ts";
import { settingFields, settingScope } from "./configuration-schema.ts";
import {
  configurationValues,
  parseConfiguration,
  settingEnvironmentVariable,
  settingVariables,
  type SettingValue,
} from "./project-settings.ts";
import { settingValue, type JsonValue } from "./configuration-change.ts";
import { harnessDefaults, nativeHarness } from "./harness-defaults.ts";
import { builtInPriceTable, parseTokenPrices } from "./token-prices.ts";
import type { TurnProfiles } from "./turn-profile.ts";
import { defaultWorkflowLimits } from "./workflow-limits.ts";
import { defaultReserved } from "./queue-room.ts";

type Source = "environment" | "private" | "project" | "default";
type DisplayValue = SettingValue | JsonValue;
type Settings = Readonly<Record<string, DisplayValue>>;
interface ValueSource {
  readonly value: DisplayValue;
  readonly source: Source;
}
export interface SettingEntry extends ValueSource {
  readonly field: string;
  readonly hidden: readonly ValueSource[];
}

const defaults: Readonly<Record<string, SettingValue>> = {
  "merge.mode": "direct",
  "queue.lanes": 1,
  "queue.maxLoadPerCore": 0.7,
  "queue.maxMemoryPressure": "normal",
  "limits.effects": defaultWorkflowLimits.effects,
  "limits.chain": defaultWorkflowLimits.chain,
  "spend.scope": "queue",
  "effects.reserved": defaultReserved,
  "harness.name": "claude",
  "harness.output": "text",
  tokenPrices: builtInPriceTable.prices,
  fallbackModels: [],
  profiles: {},
  "watch.port": 3663,
  "watch.actions": "on",
  "watch.theme": "auto",
  "github.command": ["gh"],
  "retention.days": 30,
  "retention.action": "archive",
  "turns.commitSignatures": "keep",
  "turns.environment": [],
  "routing.mode": "off",
  "routing.allowlistedPublicRepos": [],
  "routing.maxEscalationsPerTask": 1,
  "routing.maxEscalationCostUsd": 0.5,
  "consultant.mode": "off",
  "consultant.baseUrl": "http://127.0.0.1:8000/v1",
  "consultant.modelId": "Qwen4-35B-A3B-oQ4e-mtp",
  "consultant.maxConcurrentRequests": 2,
  "consultant.timeoutMs": 15_000,
};

const secretFields: ReadonlySet<string> = new Set(["usebeads.token"]);
const redactedValue = "[redacted]";

function effectiveValue(setting: {
  readonly field: string;
  readonly value: DisplayValue;
}): DisplayValue {
  const { field, value } = setting;
  if (field === "tokenPrices") return parseTokenPrices(JSON.stringify(value));
  return value;
}

function shownValue(setting: {
  readonly field: string;
  readonly value: DisplayValue;
  readonly source: Source;
}): DisplayValue {
  if (!secretFields.has(setting.field)) return setting.value;
  return setting.source === "default" ? setting.value : redactedValue;
}

export function configurationEntries(input: {
  readonly project: string | undefined;
  readonly private: string | undefined;
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  readonly field?: string;
  readonly profiles?: TurnProfiles;
}): readonly SettingEntry[] {
  const { project, privateFile } = fileLayers(input);
  const name =
    input.environment["CLOVING_WORKER"] ?? privateFile["harness.name"];
  const turn =
    name === privateFile["harness.name"]
      ? privateFile["harness.turn"]
      : undefined;
  const harness =
    typeof name === "string" && !nativeHarness(name, turn)
      ? undefined
      : harnessDefaults(name);
  const environment = environmentSettings({
    environment: input.environment,
    harness,
  });
  if (input.profiles !== undefined) environment["profiles"] = input.profiles;
  const effectiveDefaults: Readonly<Record<string, SettingValue>> = {
    ...defaults,
    ...(harness === undefined ? {} : { "harness.command": harness.command }),
  };
  const fields = input.field === undefined ? settingFields() : [input.field];
  const layers: readonly [Source, Settings][] = [
    ["environment", environment],
    ["private", privateFile],
    ["project", project],
  ];
  return fields.map((field) => {
    settingScope(field);
    const [effective, ...hidden] = layers.flatMap(([source, values]) => {
      const value = values[field];
      return value === undefined ? [] : [{ source, value }];
    });
    const selected: ValueSource = effective ?? {
      source: "default",
      value: effectiveDefaults[field] ?? null,
    };
    return {
      field,
      ...selected,
      value: shownValue({
        field,
        value: effectiveValue({ field, value: selected.value }),
        source: selected.source,
      }),
      hidden: hidden.map((item) => ({
        ...item,
        value: shownValue({ field, value: item.value, source: item.source }),
      })),
    };
  });
}

function environmentSettings(input: {
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  readonly harness: ReturnType<typeof harnessDefaults> | undefined;
}): Record<string, DisplayValue> {
  return Object.fromEntries(
    Object.entries({
      ...settingVariables,
      "usebeads.token": "USEBEADS_TOKEN",
      "usebeads.tracker": "USEBEADS_TRACKER",
      "usebeads.url": "USEBEADS_URL",
      profiles: "CLOVING_PROFILES",
      ...(input.harness?.variable === undefined
        ? {}
        : { "harness.command": input.harness.variable }),
    }).flatMap(([field, variable]) => {
      const name = settingEnvironmentVariable(input.environment, variable);
      const value = name === undefined ? undefined : input.environment[name];
      return value === undefined ? [] : [[field, settingValue(value)]];
    }),
  );
}

function fileLayers(input: {
  readonly project: string | undefined;
  readonly private: string | undefined;
}) {
  const project = parseConfiguration(input.project, "project");
  const privateFile = parseConfiguration(input.private, "private");
  const queues = queueFileLayers(project.queues, privateFile.queues).values;
  return {
    project: configurationValues(project),
    privateFile: configurationValues({
      ...privateFile,
      ...(privateFile.queues === undefined
        ? {}
        : { queues: queues ?? privateFile.queues }),
    }),
  };
}
