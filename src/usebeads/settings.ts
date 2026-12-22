import { readFileSync } from "node:fs";
import { join } from "node:path";
import { projectSettings } from "../cli/project-settings.ts";
import type { SettingValue } from "../project-settings.ts";
import { record } from "../protocol.ts";
import { redactedToken, redactToken } from "./errors.ts";
import { validTracker } from "./http.ts";

export interface UseBeadsSettingsInput {
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  readonly repository: string;
}

export interface UseBeadsSettings {
  readonly token: string | undefined;
  readonly tracker: string | undefined;
  readonly url: string | undefined;
  readonly workerActor: string | undefined;
  readonly readyLabel: string | undefined;
}

function environmentValue(
  environment: Readonly<NodeJS.ProcessEnv>,
  name: string,
): string | undefined {
  const value = environment[name];
  return value === undefined || value === "" ? undefined : value;
}

function settingText(
  values: Readonly<Record<string, SettingValue>>,
  field: string,
): string | undefined {
  const value = values[field];
  return typeof value === "string" ? value : undefined;
}

function discoveredTracker(repository: string): string | undefined {
  const path = join(repository, ".beads/usebeads.json");
  let contents: string;
  try {
    contents = readFileSync(path, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return undefined;
    throw new Error("unreadable-usebeads-file: .beads/usebeads.json", {
      cause: error,
    });
  }
  let value: unknown;
  try {
    value = JSON.parse(contents);
  } catch {
    throw new Error("invalid-usebeads-json: .beads/usebeads.json");
  }
  const fields = record(value);
  if (fields === undefined)
    throw new Error("invalid-usebeads-json: .beads/usebeads.json");
  const tracker = fields["tracker"];
  if (tracker === undefined) return undefined;
  if (typeof tracker !== "string" || !validTracker(tracker))
    throw new Error("invalid-usebeads-tracker: .beads/usebeads.json");
  return tracker;
}

export function resolveUseBeadsSettings(
  input: UseBeadsSettingsInput,
): UseBeadsSettings {
  const { environment, repository } = input;
  const values = projectSettings(environment, repository).values;
  const token =
    environmentValue(environment, "USEBEADS_TOKEN") ??
    environmentValue(environment, "USEBEADS_API_KEY") ??
    settingText(values, "usebeads.token");
  const tracker =
    environmentValue(environment, "USEBEADS_TRACKER") ??
    settingText(values, "usebeads.tracker") ??
    discoveredTracker(repository);
  const url =
    environmentValue(environment, "USEBEADS_URL") ??
    settingText(values, "usebeads.url");
  return {
    token,
    tracker,
    url,
    workerActor: settingText(values, "usebeads.workerActor"),
    readyLabel: settingText(values, "usebeads.readyLabel"),
  };
}

export function useBeadsStatus(settings: UseBeadsSettings): string {
  const token = settings.token === undefined ? "missing" : redactedToken;
  const line = [
    `usebeads: token=${token}`,
    `tracker=${settings.tracker ?? "unset"}`,
    `url=${settings.url ?? "default"}`,
    `workerActor=${settings.workerActor ?? "unset"}`,
    `readyLabel=${settings.readyLabel ?? "unset"}`,
  ].join(" ");
  return redactToken(line, settings.token);
}
