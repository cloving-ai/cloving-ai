import {
  harnessDefaults,
  turnHarness,
  type HarnessSettings,
  type NativeHarness,
} from "../harness-defaults.ts";
import { listedSetting } from "./doctor-local.ts";

function workerCommands(
  environment: Readonly<NodeJS.ProcessEnv>,
  name: string,
): Readonly<Partial<Record<NativeHarness, readonly string[]>>> {
  const variable = harnessDefaults(name).variable;
  if (variable === undefined) return {};
  const command = listedSetting(environment[variable]);
  return command === undefined ? {} : { [name]: command };
}

export function selectedHarness(
  environment: Readonly<NodeJS.ProcessEnv>,
  harness: HarnessSettings["harness"],
): ReturnType<typeof turnHarness> | undefined {
  try {
    return turnHarness({
      ...(environment["CLOVING_WORKER"] === undefined
        ? {}
        : { worker: environment["CLOVING_WORKER"] }),
      workerCommands: workerCommands(
        environment,
        configuredHarnessName(environment, harness) ?? "claude",
      ),
      ...(harness === undefined ? {} : { harness }),
      shell: environment["SHELL"] ?? "/bin/sh",
    });
  } catch {
    return undefined;
  }
}

export function configuredHarnessName(
  environment: Readonly<NodeJS.ProcessEnv>,
  harness: HarnessSettings["harness"],
): string | undefined {
  return environment["CLOVING_WORKER"] ?? harness?.name;
}
