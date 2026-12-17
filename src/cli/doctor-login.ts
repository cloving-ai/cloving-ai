import { basename } from "node:path";
import { harnessDefaults } from "../harness-defaults.ts";
import {
  agentLogin,
  loginCheck,
  type LoginStatusCommand,
} from "../agent-login.ts";
import type { DoctorObservation } from "../doctor-report.ts";
import { executableProgram } from "./doctor-local.ts";
import type { ProbeOutput, ProbeRunner } from "./probe-command.ts";

type LoginObservation = DoctorObservation & { readonly fix?: string };

interface Selected {
  readonly worker: string;
  readonly command: readonly string[];
  readonly shell?: string;
  readonly output?: "text";
}

interface Location {
  readonly directory: string;
  readonly commandEnvironment: Readonly<NodeJS.ProcessEnv>;
  readonly probe: ProbeRunner;
  readonly client: string;
}

function unchecked(reason: string): LoginObservation {
  return { result: "skip", detail: `login not checked: ${reason}` };
}

interface Question {
  readonly worker: string;
  readonly asked: string;
  readonly check: LoginStatusCommand;
}

function answered(
  question: Question,
  output: ProbeOutput,
): LoginObservation | undefined {
  const { worker, asked, check } = question;
  const verdict =
    output.reason === null || output.reason === "probe-exit"
      ? check.verdict(output)
      : "unknown";
  if (verdict === "logged-in")
    return {
      result: "ok",
      detail: `${worker} is logged in (${asked})`,
    };
  if (verdict === "unknown") return undefined;
  return {
    result: "fail",
    detail: `${worker} is logged out (${asked})`,
  };
}

function notAgentProgram(selected: Selected): boolean {
  return (
    selected.shell !== undefined ||
    selected.output !== undefined ||
    basename(selected.command[0] ?? "") !== selected.worker
  );
}

function otherArguments(selected: Selected): boolean {
  const own = harnessDefaults(selected.worker).command.slice(1);
  const given = selected.command.slice(1);
  return (
    own.length !== given.length ||
    own.some((argument, index) => argument !== given[index])
  );
}

function ignoredKey(
  check: LoginStatusCommand,
  environment: Readonly<NodeJS.ProcessEnv>,
): string | undefined {
  return check.environment.find((name) => (environment[name] ?? "") !== "");
}

function skipReason(
  selected: Selected,
  asking: {
    readonly command: LoginStatusCommand;
    readonly environment: Readonly<NodeJS.ProcessEnv>;
  },
): string | undefined {
  const { command } = asking;
  const asked = `${selected.worker} ${command.arguments.join(" ")}`;
  if (notAgentProgram(selected))
    return `the command of ${selected.worker} is not the agent program`;
  if (otherArguments(selected))
    return `the command of ${selected.worker} runs with other arguments than the default, so its login settings are unknown`;
  const key = ignoredKey(command, asking.environment);
  return key === undefined
    ? undefined
    : `${key} is set, and ${asked} does not read it`;
}

export async function loginObservation(
  selected: Selected,
  location: Location,
): Promise<LoginObservation> {
  const check = loginCheck(selected.worker);
  const login = agentLogin(selected.worker);
  if (check === undefined || login === undefined)
    return unchecked(`Cloving has no login check for ${selected.worker}`);
  if ("unchecked" in check)
    return {
      ...unchecked(check.unchecked),
      fix: `If you are not logged in to ${selected.worker}: ${login.how}; then run: ${location.client} doctor`,
    };
  const { command } = check;
  const skipped = skipReason(selected, {
    command,
    environment: location.commandEnvironment,
  });
  if (skipped !== undefined) return unchecked(skipped);
  const path = await executableProgram(selected.command[0] ?? "", {
    directory: location.directory,
    environment: location.commandEnvironment,
  });
  if (path === undefined)
    return unchecked(`${selected.worker} is not installed`);
  const output = await location.probe(path, {
    arguments: command.arguments,
    env: location.commandEnvironment,
    directory: location.directory,
  });
  const asked = `${selected.worker} ${command.arguments.join(" ")}`;
  const found = answered(
    { worker: selected.worker, asked, check: command },
    output,
  );
  if (found === undefined)
    return unchecked(
      `${asked} gave no clear answer (exit ${String(output.exitCode ?? "none")})`,
    );
  return found.result === "ok"
    ? found
    : {
        ...found,
        fix: `Log in to ${selected.worker}: ${login.how}; then run: ${location.client} doctor`,
      };
}
