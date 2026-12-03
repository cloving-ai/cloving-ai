import { constants } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { shellArguments } from "../agent-harness-shell.ts";
import {
  bunInstallLink,
  harnessProbeReason,
  harnessVersionReason,
} from "../agent-harness-versions.ts";
import type { DoctorObservation } from "../doctor-report.ts";
import {
  harnessDefaults,
  nativePiSelected,
  piSessionHarness,
  type turnHarness,
  type HarnessSettings,
} from "../harness-defaults.ts";
import type { TurnProfiles } from "../turn-profile.ts";
import {
  accessibleFile,
  commandObservation,
  executableProgram,
} from "./doctor-local.ts";
import { loginObservation } from "./doctor-login.ts";
import { configuredHarnessName, selectedHarness } from "./doctor-selection.ts";
import { configuredProfiles } from "./doctor-runners.ts";
import { clientProgram } from "./runtime-directory.ts";
import {
  discoverHarnesses,
  nativeAgent,
  withProbeFolder,
  type HarnessPurpose,
} from "./harness-probes.ts";
import { envLocation, searchPathProgram } from "./harness-files.ts";
import type { ProbeRunner } from "./probe-command.ts";

export async function harnessObservations(
  environment: Readonly<NodeJS.ProcessEnv>,
  location: {
    readonly directory: string;
    readonly settingsValid: boolean;
    readonly probe: ProbeRunner;
    readonly commandEnvironment: Readonly<NodeJS.ProcessEnv>;
    readonly harness?: HarnessSettings["harness"];
    readonly profiles?: TurnProfiles;
  },
): Promise<{
  readonly harnesses: DoctorObservation;
  readonly selected: DoctorObservation;
  readonly login: DoctorObservation & { readonly fix?: string };
}> {
  const discovery = await discoverHarnesses({
    env: environment,
    probe: location.probe,
    harness: location.harness,
    purpose: await discoveryPurpose(environment, location),
  });
  const harnesses: DoctorObservation = {
    result: discovery.entries.some((entry) => entry.working) ? "ok" : "fail",
    detail: JSON.stringify(discovery),
  };
  if (!location.settingsValid) {
    const skipped: DoctorObservation = {
      result: "skip",
      detail: "Settings files are invalid",
    };
    return { harnesses, selected: skipped, login: skipped };
  }
  const selected = selectedHarness(environment, location.harness);
  return {
    harnesses,
    selected: await selectedHarnessObservation(environment, location),
    login:
      selected === undefined
        ? { result: "skip", detail: "login not checked: no harness selected" }
        : await loginObservation(selected, {
            directory: location.directory,
            commandEnvironment: location.commandEnvironment,
            probe: location.probe,
            client: clientProgram(),
          }),
  };
}

export async function discoveryPurpose(
  environment: Readonly<NodeJS.ProcessEnv>,
  selection: {
    readonly harness?: HarnessSettings["harness"];
    readonly profiles?: TurnProfiles;
  },
): Promise<HarnessPurpose> {
  const worker = environment["CLOVING_WORKER"];
  const profiles = await configuredProfiles(
    environment,
    selection.profiles ?? {},
  );
  const settings = {
    ...(worker === undefined ? {} : { worker }),
    ...(selection.harness === undefined ? {} : { harness: selection.harness }),
  };
  return nativePiSelected(settings, profiles ?? {})
    ? "local-worker"
    : "factory-setup";
}

interface HarnessCommandLocation {
  readonly directory: string;
  readonly commandEnvironment: Readonly<NodeJS.ProcessEnv>;
  readonly probe: ProbeRunner;
}

function shellScriptIndex(
  arguments_: readonly string[],
  shell: string,
): number | undefined {
  const terminators = shell === "zsh" ? ["--", "-b"] : ["--"];
  let optionOperand = false;
  for (const [index, argument] of arguments_.entries()) {
    if (optionOperand) {
      optionOperand = false;
      continue;
    }
    if (terminators.includes(argument)) return index + 1;
    if (
      /^-[^-oO]*c/.test(argument) ||
      ["--command", "--version", "--help"].includes(argument)
    )
      return undefined;
    if (
      /^[-+][^-]*[oO]$/.test(argument) ||
      ["--rcfile", "--init-file", "--emulate"].includes(argument)
    ) {
      optionOperand = true;
      continue;
    }
    if (/^[-+]/.test(argument)) continue;
    return index;
  }
  return undefined;
}
const envOptionsWithValue = ["-u", "--unset", "-C", "--chdir", "-P"];

function envProgram(arguments_: readonly string[]): {
  readonly index: number;
  readonly split: boolean;
} {
  let index = 0;
  while (index < arguments_.length) {
    const part = arguments_[index] ?? "";
    if (["-S", "--split-string"].includes(part))
      return { index: index + 1, split: true };
    if (/^(-S|--split-string=)./.test(part)) return { index, split: true };
    if (!/^(-|[A-Za-z_]\w*=)/.test(part)) return { index, split: false };
    const step = envOptionsWithValue.includes(part) ? 2 : 1;
    index += /^(--chdir=|-C.|-u.|--unset=|-P.)/.test(part) ? 1 : step;
  }
  return { index, split: false };
}

const shells = ["sh", "bash", "dash", "zsh", "ksh"];
const wrappers = [...shells, "env", "node"];

type SelectedHarness = ReturnType<typeof turnHarness>;

interface CommandLocation {
  readonly directory: string;
  readonly environment: Readonly<NodeJS.ProcessEnv>;
}

function scriptOperand(
  program: string,
  arguments_: readonly string[],
): string | undefined {
  if (shells.includes(program)) {
    const index = shellScriptIndex(arguments_, program);
    return index === undefined ? undefined : arguments_[index];
  }
  const script =
    program === "node" && arguments_[0] === "--"
      ? arguments_[1]
      : arguments_[0];
  if (script === undefined || script.startsWith("-")) return undefined;
  const path = script.includes("/") && !script.includes("://");
  return program === "node" || path ? script : undefined;
}

async function scriptFile(
  script: string,
  location: CommandLocation & { readonly program: string },
): Promise<string | undefined> {
  const local = resolve(location.directory, script);
  const readable = { ...location, mode: constants.R_OK };
  const found = await accessibleFile(local, readable);
  if (
    found !== undefined ||
    script.includes("/") ||
    !["sh", "bash", "dash"].includes(location.program)
  )
    return found;
  const present = await accessibleFile(local, {
    ...location,
    mode: constants.F_OK,
  });
  return present === undefined ? accessibleFile(script, readable) : undefined;
}

async function customReason(
  command: readonly string[],
  location: CommandLocation,
): Promise<string | null> {
  const [program = "", ...arguments_] = command;
  if (program === "") return "unsupported-command";
  if ((await executableProgram(program, location)) === undefined) {
    const present = await accessibleFile(program, {
      ...location,
      mode: constants.F_OK,
    });
    return present === undefined
      ? `not-found ${program}`
      : `not-executable ${present}`;
  }
  const name = basename(program);
  if (name === "env") {
    const { index, split } = envProgram(arguments_);
    return split || index >= arguments_.length
      ? null
      : customReason(
          arguments_.slice(index),
          envLocation(arguments_.slice(0, index), location),
        );
  }
  const script = scriptOperand(name, arguments_);
  if (script === undefined) return null;
  const file = await scriptFile(script, { ...location, program: name });
  return file === undefined
    ? `missing-script ${resolve(location.directory, script)}`
    : null;
}

const shellDefinitionScript = `command -v -- "$1" >/dev/null 2>&1`;

async function shellReason(
  selected: SelectedHarness & { readonly shell: string },
  location: HarnessCommandLocation,
): Promise<string | null> {
  const name = selected.command[0] ?? selected.worker;
  const output = await withProbeFolder((directory) =>
    location.probe(selected.shell, {
      arguments: [
        ...shellArguments("login"),
        shellDefinitionScript,
        "cloving-harness-check",
        name,
      ],
      env: location.commandEnvironment,
      directory,
    }),
  );
  return output.reason === "probe-exit" ? `not-found ${name}` : output.reason;
}

function savedNativeProgram(
  command: readonly string[],
  saved: NonNullable<HarnessSettings["harness"]>,
): boolean {
  const [program = "", ...arguments_] = command;
  if (program === saved.path) return true;
  return (
    program === saved.command?.[0] &&
    !wrappers.includes(basename(program)) &&
    scriptOperand(basename(program), arguments_) === undefined
  );
}

async function nativeProgram(
  selected: SelectedHarness,
  location: HarnessCommandLocation & {
    readonly harness?: HarnessSettings["harness"];
  },
): Promise<boolean> {
  if (
    selected.shell !== undefined ||
    selected.output === "text" ||
    !nativeAgent(selected.worker)
  )
    return false;
  const program = selected.command[0] ?? "";
  if (program === selected.worker) return true;
  const harness = location.harness;
  if (
    harness?.name === selected.worker &&
    savedNativeProgram(selected.command, harness)
  )
    return true;
  return searchPathProgram(program, {
    directory: location.directory,
    environment: location.commandEnvironment,
    worker: selected.worker,
  });
}

function probeName(
  selected: { readonly worker: string; readonly output?: "text" },
  fallback: string,
): string {
  if (!piSessionHarness(selected.worker))
    return piSessionHarness(fallback) ? "" : fallback;
  return selected.output === "text" ? "" : selected.worker;
}

async function nativeReason(
  selected: SelectedHarness,
  location: HarnessCommandLocation,
): Promise<string | null> {
  const path = await executableProgram(selected.command[0] ?? "", {
    directory: location.directory,
    environment: location.commandEnvironment,
  });
  if (path === undefined) return "not-found";
  const output = await withProbeFolder((directory) =>
    location.probe(path, {
      arguments: ["--version"],
      env: location.commandEnvironment,
      directory,
    }),
  );
  const name = probeName(selected, selected.worker);
  return (
    harnessProbeReason(output, name) ??
    harnessVersionReason(output.stdout, name)
  );
}

function customFix(
  selected: SelectedHarness,
  harness: HarnessSettings["harness"],
): string {
  const saved = harness?.name === selected.worker ? harness : undefined;
  const client = clientProgram();
  if (saved?.command !== undefined)
    return `Fix the command in harness.command: ${client} config set harness.command '${JSON.stringify(saved.command)}'`;
  if (selected.output === "text")
    return `Fix the command in harness.turn: ${client} config set harness.turn '${JSON.stringify(saved?.turn ?? selected.command)}'`;
  const variable = harnessDefaults(selected.worker).variable;
  if (variable === undefined)
    return `Fix the command in harness.command: ${client} config set harness.command '${JSON.stringify(selected.command)}'`;
  return `Fix the command in ${variable}: export ${variable}='${JSON.stringify(selected.command)}'`;
}

async function customObservation(
  selected: SelectedHarness,
  location: HarnessCommandLocation & {
    readonly harness?: HarnessSettings["harness"];
    readonly label: string;
  },
): Promise<DoctorObservation & { readonly fix?: string }> {
  const shell = selected.shell;
  const reason =
    shell === undefined
      ? await customReason(selected.command, {
          directory: location.directory,
          environment: location.commandEnvironment,
        })
      : await shellReason({ ...selected, shell }, location);
  const through =
    shell === undefined ? "" : ` through the login shell ${shell}`;
  const detail = `harness ${selected.worker}${location.label}; custom command ${selected.command.join(" ")}${through}; ${reason ?? "not run by doctor"}`;
  if (reason === null) return { result: "ok", detail };
  return {
    result: "fail",
    detail,
    fix: customFix(selected, location.harness),
  };
}

export async function selectedHarnessObservation(
  environment: Readonly<NodeJS.ProcessEnv>,
  location: HarnessCommandLocation & {
    readonly harness?: HarnessSettings["harness"];
  },
): Promise<DoctorObservation & { readonly fix?: string }> {
  const configured = configuredHarnessName(environment, location.harness);
  const selected = selectedHarness(environment, location.harness);
  if (selected === undefined)
    return {
      result: "fail",
      detail: `harness ${configured ?? "claude"}; harness-no-worker`,
    };
  const label = configured === undefined ? " (default)" : "";
  if (!(await nativeProgram(selected, location)))
    return customObservation(selected, { ...location, label });
  const reason = await nativeReason(selected, location);
  const effective = await commandObservation(JSON.stringify(selected.command), {
    directory: location.directory,
    environment: location.commandEnvironment,
  });
  return {
    result: reason === null && effective.result === "ok" ? "ok" : "fail",
    detail: `harness ${selected.worker}${label}; probe ${reason ?? "ok"}; ${effective.detail}${reason === "bun-not-found" ? `; install bun: ${bunInstallLink}, then rerun doctor` : ""}`,
  };
}
