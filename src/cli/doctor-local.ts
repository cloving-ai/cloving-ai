import { access, constants, stat } from "node:fs/promises";
import { basename, delimiter, dirname, isAbsolute, resolve } from "node:path";
import { parseCommands } from "../command-settings.ts";
import type {
  DoctorCheck,
  DoctorCode,
  DoctorObservation,
  DoctorWorkflow,
} from "../doctor-report.ts";
import {
  declaredQueueValues,
  parseQueuesSetting,
  queueIntervalValue,
  queuePollingConfigured,
  type QueueSource,
  type WorkflowQueueSetting,
} from "../queue-settings.ts";
import { queueOffDetail } from "../queue-state.ts";
import { declaresQueue } from "../workflow-declaration.ts";
import { mergeMode, mergeModeRefusal } from "../merge-mode.ts";
import { supportedNode, supportedNodes } from "./toolchain.ts";

export function listedSetting(
  text: string | undefined,
): readonly string[] | undefined {
  try {
    const list: unknown = JSON.parse(text ?? "null");
    if (
      Array.isArray(list) &&
      list.every(
        (item: unknown) => typeof item === "string" && !item.includes("\0"),
      )
    )
      return list.map(String);
  } catch {
    return undefined;
  }
  return undefined;
}

export function nodeObservation(version: string): DoctorObservation {
  return {
    result: supportedNode(version) ? "ok" : "fail",
    detail: `Node ${version}; workflow admission requires Node ${supportedNodes}`,
  };
}

export async function executableProgram(
  program: string,
  location: {
    readonly directory: string;
    readonly environment: Readonly<NodeJS.ProcessEnv>;
  },
): Promise<string | undefined> {
  return accessibleFile(program, { ...location, mode: constants.X_OK });
}

export async function accessibleFile(
  program: string,
  location: {
    readonly directory: string;
    readonly environment: Readonly<NodeJS.ProcessEnv>;
    readonly mode: number;
  },
): Promise<string | undefined> {
  const paths = program.includes("/")
    ? [program]
    : (location.environment["PATH"] ?? "")
        .split(delimiter)
        .map((directory) => resolve(location.directory, directory, program));
  for (const candidate of paths) {
    const path = resolve(location.directory, candidate);
    try {
      await access(path, location.mode);
      if ((await stat(path)).isFile()) return path;
    } catch {
      continue;
    }
  }
  return undefined;
}

export async function commandObservation(
  text: string | undefined,
  location: {
    readonly directory: string;
    readonly environment: Readonly<NodeJS.ProcessEnv>;
  },
): Promise<DoctorObservation> {
  const command = listedSetting(text);
  const program = command?.[0];
  if (!program)
    return { result: "fail", detail: "An executable command list is required" };
  const path = await executableProgram(program, location);
  return {
    result: path === undefined ? "fail" : "ok",
    detail: `${JSON.stringify(command)} from ${location.directory}; ${path ?? "program is not executable"}. Availability now does not guarantee an untracked file exists in a later worktree`,
  };
}

export async function demoToolObservation(
  tool: string | undefined,
): Promise<DoctorObservation> {
  if (tool === undefined)
    return {
      result: "skip",
      detail:
        "demo.tool is not set. The record option of the develop demo point needs it.",
    };
  if (!isAbsolute(tool))
    return { result: "fail", detail: "demo.tool must be an absolute path" };
  try {
    await access(tool, constants.R_OK);
    return { result: "ok", detail: `demo.tool ${tool} is readable` };
  } catch {
    return {
      result: "fail",
      detail: `demo.tool ${tool} is missing or unreadable`,
    };
  }
}

const intervalRefusal: DoctorObservation = {
  result: "fail",
  detail: "queue.everySeconds must be a whole number from 10 to 3600",
};

function intervalSeconds(text: string | undefined): number | undefined {
  const seconds = Number(text);
  return text !== undefined &&
    /^\d+$/.test(text) &&
    seconds >= 10 &&
    seconds <= 3600
    ? seconds
    : undefined;
}

function queueSetting(
  environment: Readonly<NodeJS.ProcessEnv>,
  workflowId: string,
): WorkflowQueueSetting | undefined {
  return parseQueuesSetting(environment["CLOVING_QUEUES"])[workflowId];
}

function declaredInterval(
  given: QueueObservationInput,
  declared: DoctorWorkflow,
): DoctorObservation {
  const { environment, sources } = given;
  const seconds = intervalSeconds(environment["CLOVING_QUEUE_SECONDS"]);
  const setting = queueSetting(environment, declared.workflowId);
  if (setting?.state === "off")
    return { result: "ok", detail: queueOffDetail(declared.workflowId) };
  const source: QueueSource =
    sources["queue.everySeconds"] === "private" ||
    sources["queue.everySeconds"] === "project"
      ? "queue setting"
      : "environment";
  const configuration = {
    declared,
    setting,
    general:
      seconds === undefined ? {} : { everySeconds: { value: seconds, source } },
  };
  if (!queuePollingConfigured(configuration)) return intervalRefusal;
  const everySeconds = queueIntervalValue({
    ...configuration,
    declared: declaredQueueValues(declared),
  });
  return {
    result: "ok",
    detail: `${String(everySeconds.value)} seconds from the ${everySeconds.source}`,
  };
}

interface QueueObservationInput {
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  readonly sources: Readonly<Record<string, string>>;
  readonly workflows: readonly DoctorWorkflow[];
}

export function queueObservation(
  given: QueueObservationInput,
): DoctorObservation {
  const text = given.environment["CLOVING_QUEUE_SECONDS"];
  const seconds = intervalSeconds(text);
  if (text !== undefined && seconds === undefined) return intervalRefusal;
  const declared = given.workflows.find((workflow) =>
    declaresQueue(workflow.queue),
  );
  if (declared === undefined)
    return seconds === undefined
      ? intervalRefusal
      : { result: "ok", detail: `${String(seconds)} seconds` };
  try {
    return declaredInterval(given, declared);
  } catch {
    return {
      result: "fail",
      detail: "queues must map workflow IDs to queue settings",
    };
  }
}

export function privateTextsObservation(
  text: string | undefined,
): DoctorObservation {
  const valid =
    listedSetting(text)?.some((value) => value.trim().length > 0) === true;
  return {
    result: valid ? "ok" : "fail",
    detail: valid
      ? "Nonblank private texts configured"
      : "privateTexts needs at least one nonblank text",
  };
}

export function mergeModeObservation(
  text: string | undefined,
): DoctorObservation {
  try {
    return { result: "ok", detail: `merge.mode ${mergeMode(text)}` };
  } catch {
    return { result: "fail", detail: mergeModeRefusal };
  }
}

function ghCommandNames(
  text: string | undefined,
): readonly string[] | undefined {
  try {
    return Object.entries(parseCommands(text))
      .filter(([, command]) => basename(command[0] ?? "") === "gh")
      .map(([name]) => name)
      .toSorted();
  } catch {
    return undefined;
  }
}

export function commandLoginObservation(
  text: string | undefined,
): DoctorObservation {
  const names = ghCommandNames(text);
  if (names === undefined)
    return { result: "fail", detail: "invalid-commands: CLOVING_COMMANDS" };
  if (names.length === 0) return { result: "ok", detail: "No command runs gh" };
  return {
    result: "warn",
    detail: `These commands run gh, but a command gets no GitHub login: ${names.join(", ")}`,
  };
}

export function serviceCommandEnvironment(
  environment: Readonly<NodeJS.ProcessEnv>,
): Readonly<NodeJS.ProcessEnv> {
  return {
    ...environment,
    PATH: [dirname(process.execPath), environment["PATH"]].join(delimiter),
  };
}

type LocalObservations = Partial<
  Record<DoctorCode, DoctorObservation & { readonly fix?: string }>
>;

const factoryFix = "To add the factory: npx cloving init --factory";

function unusedByLocal(result: string | undefined): boolean {
  return result === "fail" || result === "ok";
}

function unsetFailure(
  observation: DoctorObservation | undefined,
  value: string | undefined,
): boolean {
  return observation?.result === "fail" && value === undefined;
}

export function skipUnusedLocalChecks(
  observations: LocalObservations,
  location: {
    readonly environment: Readonly<NodeJS.ProcessEnv>;
    readonly workflows: readonly DoctorWorkflow[];
  },
) {
  const { environment } = location;
  const ids = [
    ...new Set(location.workflows.map((workflow) => workflow.workflowId)),
  ]
    .sort()
    .join(", ");
  const unused = {
    result: "skip",
    detail: `not used by the local ${ids} workflow`,
    fix: factoryFix,
  } as const;
  for (const code of ["gh-login", "github-origin"] as const)
    if (unusedByLocal(observations[code]?.result)) observations[code] = unused;
  for (const [code, variable] of [
    ["ticket-command", "CLOVING_TICKET_COMMAND"],
    ["next-command", "CLOVING_NEXT_COMMAND"],
    ["check-command", "CLOVING_CHECK_COMMAND"],
    ["queue-interval", "CLOVING_QUEUE_SECONDS"],
  ] as const)
    if (unsetFailure(observations[code], environment[variable]))
      observations[code] = unused;
  if (
    unsetFailure(
      observations["private-texts"],
      environment["CLOVING_PRIVATE_TEXTS"],
    )
  )
    observations["private-texts"] = {
      result: "skip",
      detail: "optional: masks texts you list in run transcripts; none set",
    };
}

/** Human output shows the harnesses check as text; the --json detail stays as it is. */
export function humanHarnessesDetail(check: DoctorCheck): string {
  if (check.code !== "harnesses") return check.detail;
  let discovery: unknown;
  try {
    discovery = JSON.parse(check.detail);
  } catch {
    return check.detail;
  }
  if (typeof discovery !== "object" || discovery === null) return check.detail;
  const entries: unknown = Reflect.get(discovery, "entries");
  const shellReason: unknown = Reflect.get(discovery, "shellReason");
  if (!Array.isArray(entries)) return check.detail;
  const lines = entries.map((entry: unknown) => {
    const field = (name: string): unknown =>
      typeof entry === "object" && entry !== null
        ? Reflect.get(entry, name)
        : undefined;
    const version = field("version");
    const reason = field("reason");
    const state =
      field("working") === true
        ? "works"
        : `not working${typeof reason === "string" ? ` (${reason})` : ""}`;
    return [
      field("name"),
      field("path"),
      ...(typeof version === "string" ? [version] : []),
      state,
    ]
      .map(String)
      .join(" ");
  });
  if (lines.length === 0) lines.push("no harness found");
  if (typeof shellReason === "string") lines.push(`shell: ${shellReason}`);
  return lines.join("; ");
}
