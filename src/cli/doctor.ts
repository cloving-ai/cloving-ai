import { clientProgram, shellArgument } from "./runtime-directory.ts";
import { dirname, join } from "node:path";
import {
  doctorCodes,
  doctorExitCode,
  doctorFixes,
  feedTicketsObservation,
  localOnlyWorkflows,
  requiredDoctorCodes,
  type DoctorCheck,
  type DoctorCode,
  type DoctorObservation,
  type DoctorWorkflow,
} from "../doctor-report.ts";
import { privateSettingsPath, projectSettings } from "./project-settings.ts";
import { checkWorkTree } from "./work-tree-check.ts";
import { githubObservations } from "./doctor-github.ts";
import {
  doctorWorkflows,
  queueFeedObservation,
  usebeadsObservation,
  workflowObservation,
} from "./doctor-workflows.ts";
import { runtimeObservation, serviceObservation } from "./doctor-runtime.ts";
import type { ProbeRunner } from "./probe-command.ts";
import type { TurnProfiles } from "../turn-profile.ts";
import type { HarnessSettings } from "../harness-defaults.ts";
import { harnessObservations } from "./doctor-harness.ts";
import { retentionObservation } from "./doctor-retention.ts";
import { themeObservation } from "./doctor-theme.ts";
import {
  commitSignatureObservation,
  turnEnvironmentObservation,
} from "./doctor-turns.ts";
import { profileRunners, turnRunnerObservation } from "./doctor-runners.ts";
import { threadPoolObservation } from "./doctor-thread-pool.ts";
import {
  humanHarnessesDetail,
  skipUnusedLocalChecks,
  commandLoginObservation,
  commandObservation,
  demoToolObservation,
  mergeModeObservation,
  nodeObservation,
  privateTextsObservation,
  queueObservation,
  serviceCommandEnvironment,
} from "./doctor-local.ts";

interface DoctorOptions {
  readonly repository: string | undefined;
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  readonly probe: ProbeRunner;
}
type Observations = Partial<
  Record<DoctorCode, DoctorObservation & { readonly fix?: string }>
>;

function settings(
  repository: string,
  environment: Readonly<NodeJS.ProcessEnv>,
) {
  try {
    const resolved = projectSettings(environment, repository);
    return {
      environment: resolved.environment,
      rawEnvironment: environment,
      sources: resolved.sources,
      harness: resolved.harness,
      profiles: resolved.profiles,
      observation: {
        result: "ok",
        detail: "Settings files are valid",
      } as const,
    };
  } catch (error) {
    const detail =
      error instanceof Error ? error.message : "Invalid settings files";
    const files = [
      join(repository, ".cloving/config.json"),
      privateSettingsPath(environment, repository),
    ];
    return {
      environment,
      rawEnvironment: environment,
      observation: {
        result: "fail",
        detail,
        fix: `Edit the invalid settings: \${EDITOR:-vi} ${files.map(shellArgument).join(" ")}`,
      } as const,
    };
  }
}

export async function doctorReport(
  options: DoctorOptions,
): Promise<{ readonly version: 1; readonly checks: readonly DoctorCheck[] }> {
  const repository = options.repository;
  const found =
    repository === undefined
      ? {
          observations: {},
          required: requiredDoctorCodes([]),
        }
      : await repositoryObservations({ ...options, repository });
  const git =
    repository === undefined
      ? { result: "fail" as const, detail: "No git repository" }
      : await gitObservation({ ...options, repository });
  const observations: Observations = {
    ...found.observations,
    "node-version": nodeObservation(process.version),
    "git-repository": git,
  };
  const fixes = doctorFixes(clientProgram());
  const checks = doctorCodes
    .filter((code) => code !== "usebeads" || observations[code] !== undefined)
    .map((code): DoctorCheck => ({
      code,
      required: found.required.includes(code),
      fix: fixes[code],
      ...(observations[code] ?? {
        result: "skip",
        detail: "Repository prerequisite unavailable",
      }),
    }));
  return { version: 1, checks };
}

async function repositoryObservations(
  options: DoctorOptions & { readonly repository: string },
) {
  const { repository, probe } = options;
  const configured = settings(repository, options.environment);
  const { environment } = configured;
  const observations: Observations = {
    "settings-files": configured.observation,
  };
  const settingsValid = configured.observation.result === "ok";
  Object.assign(
    observations,
    await settingObservations({ ...configured, repository, probe }),
  );
  observations["theme"] = settingsValid
    ? await themeObservation({ repository, environment })
    : { result: "skip", detail: "Settings files are invalid" };
  const location = await runtimeObservation(repository, { environment, probe });
  observations["runtime-directory"] = location.observation;
  observations["work-tree"] = await workTreeObservation(options, location);
  const service = await serviceObservation(location, { environment, probe });
  observations["service"] = service.observation;
  observations["thread-pool"] = await threadPoolObservation(service.status, {
    environment,
  });
  observations["retention"] =
    location.runtime === undefined || location.observation.result !== "ok"
      ? { result: "skip", detail: "Runtime prerequisite unavailable" }
      : await retentionObservation(dirname(location.runtime), environment);
  const project = location.project;
  const serviceEnvironment = serviceCommandEnvironment(environment);
  const harnesses = await harnessObservations(environment, {
    directory: repository,
    settingsValid,
    probe,
    commandEnvironment: serviceEnvironment,
    harness: "harness" in configured ? configured.harness : undefined,
    ...("profiles" in configured ? { profiles: configured.profiles } : {}),
  });
  observations["harnesses"] = harnesses.harnesses;
  observations["default-harness"] = harnesses.selected;
  observations["harness-login"] = harnesses.login;
  const workflowContext = await workflowRequirements(repository, {
    settingsValid,
    environment,
  });
  observations["no-workflow"] = workflowObservation(workflowContext);
  observations["queue-feed"] = queueFeedObservation(workflowContext);
  const required = requiredDoctorCodes(
    workflowContext.workflows,
    environment["CLOVING_QUEUES"],
  ).concat(observations["work-tree"].result === "skip" ? [] : ["work-tree"]);
  const { prerequisite, workflows } = workflowContext;
  const sources = "sources" in configured ? configured.sources : {};
  const dependent = await configuredObservations(
    { ...options, environment },
    { prerequisite, project, serviceEnvironment, workflows, sources },
  );
  return { observations: { ...observations, ...dependent }, required };
}

async function settingObservations(context: {
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  readonly rawEnvironment: Readonly<NodeJS.ProcessEnv>;
  readonly harness?: HarnessSettings["harness"];
  readonly profiles?: TurnProfiles;
  readonly repository: string;
  readonly probe: ProbeRunner;
}): Promise<Observations> {
  const { environment } = context;
  const runners = await profileRunners({
    ...context,
    profiles: context.profiles ?? {},
  });
  const usebeads = await usebeadsObservation({
    environment: context.rawEnvironment,
    repository: context.repository,
  });
  return {
    ...(usebeads === undefined ? {} : { usebeads }),
    "demo-tool": await demoToolObservation(environment["CLOVING_DEMO_TOOL"]),
    "merge-mode": mergeModeObservation(environment["CLOVING_MERGE_MODE"]),
    "turn-environment": turnEnvironmentObservation(environment),
    "commit-signatures": await commitSignatureObservation({
      ...context,
      runners,
    }),
    "command-gh-no-login": commandLoginObservation(
      environment["CLOVING_COMMANDS"],
    ),
    "turn-runners": turnRunnerObservation(runners),
  };
}

async function workflowRequirements(
  repository: string,
  context: {
    readonly settingsValid: boolean;
    readonly environment: Readonly<NodeJS.ProcessEnv>;
  },
) {
  if (!context.settingsValid)
    return {
      workflows: [],
      prerequisite: "Settings files are invalid",
    };
  try {
    return {
      workflows: await doctorWorkflows(repository, context.environment),
      prerequisite: undefined,
    };
  } catch (error) {
    return {
      workflows: [],
      prerequisite: `Workflow requirements unavailable: ${error instanceof Error ? error.message : "discovery failed"}`,
    };
  }
}

async function commandObservations(
  environment: Readonly<NodeJS.ProcessEnv>,
  location: {
    readonly repository: string;
    readonly project: string | undefined;
    readonly serviceEnvironment: Readonly<NodeJS.ProcessEnv>;
    readonly workflows: readonly DoctorWorkflow[];
  },
): Promise<Observations> {
  const observations: Observations = {};
  for (const [code, variable, directory] of [
    ["ticket-command", "CLOVING_TICKET_COMMAND", location.project],
    ["next-command", "CLOVING_NEXT_COMMAND", location.project],
    ["check-command", "CLOVING_CHECK_COMMAND", location.repository],
  ] as const)
    observations[code] =
      directory === undefined
        ? { result: "skip", detail: "Runtime project prerequisite unavailable" }
        : await commandObservation(environment[variable], {
            directory,
            environment: location.serviceEnvironment,
          });
  const fed = feedTicketsObservation(
    location.workflows,
    environment["CLOVING_QUEUES"],
  );
  if (fed !== undefined && environment["CLOVING_NEXT_COMMAND"] === undefined)
    observations["next-command"] = fed;
  return observations;
}

async function configuredObservations(
  options: DoctorOptions & { readonly repository: string },
  location: {
    readonly prerequisite: string | undefined;
    readonly project: string | undefined;
    readonly serviceEnvironment: Readonly<NodeJS.ProcessEnv>;
    readonly workflows: readonly DoctorWorkflow[];
    readonly sources: Readonly<Record<string, string>>;
  },
): Promise<Observations> {
  const { environment, repository, probe } = options;
  const observations: Observations = {};
  if (location.prerequisite !== undefined) {
    for (const code of [
      "gh-login",
      "github-origin",
      "greptile-review",
      "ticket-command",
      "next-command",
      "check-command",
      "queue-interval",
      "private-texts",
    ] as const)
      observations[code] = {
        result: "skip",
        detail: location.prerequisite,
      };
    return observations;
  }
  Object.assign(
    observations,
    await commandObservations(environment, { ...location, repository }),
  );
  const github = await githubObservations(repository, { environment, probe });
  Object.assign(observations, github.observations);
  const login = observations["gh-login"];
  if (login !== undefined)
    observations["gh-login"] = { ...login, fix: github.loginFix };
  observations["queue-interval"] = queueObservation({
    environment,
    sources: location.sources,
    workflows: location.workflows,
  });
  observations["private-texts"] = privateTextsObservation(
    environment["CLOVING_PRIVATE_TEXTS"],
  );
  if (localOnlyWorkflows(location.workflows))
    skipUnusedLocalChecks(observations, {
      environment,
      workflows: location.workflows,
    });
  return observations;
}

async function workTreeObservation(
  context: {
    readonly repository: string;
    readonly environment: Readonly<NodeJS.ProcessEnv>;
    readonly probe: ProbeRunner;
  },
  location: Awaited<ReturnType<typeof runtimeObservation>>,
): Promise<DoctorObservation & { readonly fix?: string }> {
  if (location.runtime === undefined || location.observation.result !== "ok")
    return {
      result: "skip",
      detail: "Runtime prerequisite unavailable",
      fix: "Fix the `runtime-directory` check first, then run `cloving doctor`.",
    };
  const checked = await checkWorkTree({
    ...context,
    state: dirname(location.runtime),
  });
  if (checked.kind === "ready")
    return { result: "ok", detail: "Git can make a work tree" };
  if (checked.kind === "skipped")
    return { result: "skip", detail: checked.reason, fix: checked.fix };
  return { result: "fail", detail: checked.reason, fix: checked.fix };
}

async function gitObservation(
  options: DoctorOptions & { readonly repository: string },
): Promise<DoctorObservation> {
  const given = { env: options.environment, directory: options.repository };
  const branch = await options.probe("git", {
    ...given,
    arguments: ["symbolic-ref", "--short", "HEAD"],
  });
  const detached =
    branch.reason === null
      ? branch
      : await options.probe("git", {
          ...given,
          arguments: ["rev-parse", "--short", "HEAD"],
        });
  return {
    result: detached.reason === null ? "ok" : "fail",
    detail: `git repository ${options.repository}, branch ${detached.stdout.trim() || "unavailable"}`,
  };
}

export async function doctorCommand(
  options: DoctorOptions & { readonly json: boolean },
): Promise<number> {
  const report = await doctorReport(options);
  process.stdout.write(
    options.json
      ? JSON.stringify(report) + "\n"
      : report.checks
          .map(
            (check) =>
              `${check.result.padEnd(6)}${check.code}  ${humanHarnessesDetail(check)}${check.result === "ok" ? "" : ". " + check.fix}${check.required ? " (required)" : ""}\n`,
          )
          .join(""),
  );
  return doctorExitCode(report.checks);
}
