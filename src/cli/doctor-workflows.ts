import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { DoctorObservation, DoctorWorkflow } from "../doctor-report.ts";
import {
  configurationRoot,
  absoluteWorkflowFolder,
} from "../project-settings.ts";
import { isCandidateDeclaration } from "../workflow-candidate.ts";
import { declaresQueue, queueFeed } from "../workflow-declaration.ts";
import { redactToken, UseBeadsClient } from "../usebeads/client.ts";
import { UseBeadsProblemError } from "../usebeads/errors.ts";
import { resolveUseBeadsSettings } from "../usebeads/settings.ts";
import { projectSettings } from "./project-settings.ts";

function observationFailure(detail: string): DoctorObservation {
  return { result: "fail", detail };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface UseBeadsInput {
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  readonly repository: string;
}

function readUseBeadsSettings(
  input: UseBeadsInput,
): ReturnType<typeof resolveUseBeadsSettings> | DoctorObservation | undefined {
  try {
    return resolveUseBeadsSettings(input);
  } catch (error) {
    const detail = errorMessage(error);
    return detail.includes("usebeads") ? observationFailure(detail) : undefined;
  }
}

function usebeadsHealthFailure(
  error: unknown,
  context: { readonly token: string; readonly tracker: string },
): DoctorObservation {
  const { token, tracker } = context;
  const detail = redactToken(errorMessage(error), token);
  const safeTracker = redactToken(tracker, token);
  const status =
    error instanceof UseBeadsProblemError ? error.status : undefined;
  if (status === 401 || status === 403)
    return observationFailure(
      `UseBeads rejected the token for tracker ${safeTracker}: ${detail}`,
    );
  if (status !== undefined)
    return observationFailure(
      `UseBeads tracker ${safeTracker} returned HTTP ${String(status)}: ${detail}`,
    );
  return observationFailure(
    `UseBeads tracker ${safeTracker} is unreachable: ${detail}`,
  );
}

function refusesRepositoryUrl(
  input: UseBeadsInput,
  url: string | undefined,
): boolean {
  return (
    url !== undefined &&
    projectSettings(input.environment, input.repository).sources[
      "usebeads.url"
    ] === "project" &&
    !input.environment["USEBEADS_URL"]
  );
}

export async function usebeadsObservation(
  input: UseBeadsInput,
): Promise<DoctorObservation | undefined> {
  const resolved = readUseBeadsSettings(input);
  if (resolved === undefined) return undefined;
  if ("result" in resolved) return resolved;
  const { token, tracker, url, workerActor, readyLabel } = resolved;
  if (![token, tracker, url, workerActor, readyLabel].some(Boolean))
    return undefined;
  if (token === undefined)
    return observationFailure("UseBeads token is missing");
  if (tracker === undefined)
    return observationFailure("UseBeads tracker is missing");
  if (refusesRepositoryUrl(input, url))
    return observationFailure(
      "UseBeads url is set in .cloving/config.json; move usebeads.url to private settings or set USEBEADS_URL",
    );
  let client: UseBeadsClient;
  try {
    client = new UseBeadsClient({
      token,
      tracker,
      url,
      agent: "cloving-doctor",
      timeoutMs: 5_000,
      maxAttempts: 1,
    });
  } catch (error) {
    return observationFailure(
      `UseBeads configuration is invalid: ${redactToken(errorMessage(error), token)}`,
    );
  }
  try {
    await client.health();
    return {
      result: "ok",
      detail: redactToken(
        `UseBeads tracker ${tracker} is reachable and the token is set`,
        token,
      ),
    };
  } catch (error) {
    return usebeadsHealthFailure(error, { token, tracker });
  }
}

export function workflowObservation(context: {
  readonly workflows: readonly DoctorWorkflow[];
  readonly prerequisite: string | undefined;
}): DoctorObservation {
  if (context.prerequisite !== undefined)
    return { result: "skip", detail: context.prerequisite };
  const found = context.workflows.length > 0;
  return {
    result: found ? "ok" : "fail",
    detail: found
      ? "Project or user workflow found"
      : "No project or user workflow",
  };
}

export function queueFeedObservation(context: {
  readonly workflows: readonly DoctorWorkflow[];
  readonly prerequisite: string | undefined;
}): DoctorObservation {
  if (context.prerequisite !== undefined)
    return { result: "skip", detail: context.prerequisite };
  const queues = context.workflows.filter((workflow) =>
    declaresQueue(workflow.queue),
  );
  const missing = [
    ...new Set(
      queues
        .filter((workflow) => queueFeed(workflow) === undefined)
        .map((workflow) => workflow.workflowId),
    ),
  ].sort();
  if (missing.length > 0)
    return {
      result: "warn",
      detail: `Queues without a feed: ${missing.join(", ")}`,
    };
  return {
    result: "ok",
    detail:
      queues.length === 0
        ? "No declared queues"
        : "All declared queues have a feed",
  };
}

export async function doctorWorkflows(
  repository: string,
  environment: Readonly<NodeJS.ProcessEnv>,
): Promise<readonly DoctorWorkflow[]> {
  const discovered: DoctorWorkflow[] = [];
  for (const [scope, folder] of [
    ["project", join(repository, ".cloving/workflows")],
    [
      "user",
      absoluteWorkflowFolder(environment["CLOVING_WORKFLOW_FOLDER"]) ??
        join(configurationRoot(environment, homedir()), "cloving/workflows"),
    ],
  ] as const) {
    const files = await readdir(folder).catch((error: unknown) => {
      if (error instanceof Error && "code" in error && error.code === "ENOENT")
        return [];
      throw error;
    });
    for (const file of files.filter(
      (file) =>
        file.endsWith(".ts") &&
        !file.endsWith(".d.ts") &&
        !file.endsWith(".test.ts"),
    )) {
      const text = await readFile(
        join(folder, file.slice(0, -3) + ".declaration.json"),
        "utf8",
      ).catch(() => undefined);
      if (text === undefined) continue;
      let declaration: unknown;
      try {
        declaration = JSON.parse(text);
      } catch {
        continue;
      }
      if (isCandidateDeclaration(declaration))
        discovered.push({ scope, ...declaration.workflow });
    }
  }
  return discovered;
}
