import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { record } from "../protocol.ts";
import type { HarnessSettings } from "../harness-defaults.ts";
import {
  describeCandidate,
  type HarnessCandidate,
} from "./harness-candidates.ts";
import {
  discoverHarnesses,
  probeHarness,
  unprobedReason,
  type HarnessEntry,
  type HarnessPurpose,
} from "./harness-probes.ts";
import type { ProbeRunner } from "./probe-command.ts";

interface SelectionContext {
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  readonly probe: ProbeRunner;
  readonly current?: HarnessSettings["harness"];
  readonly purpose: HarnessPurpose;
}

export class HarnessRefusal extends Error {
  readonly harness: string;
  constructor(message: string, harness: string) {
    super(message);
    this.harness = harness;
  }
}

export class AmbiguousHarness extends Error {
  readonly candidates: readonly HarnessCandidate[];
  constructor(candidates: readonly HarnessCandidate[]) {
    super("harness-ambiguous");
    this.candidates = candidates;
  }
}

export async function selectedHarness(
  target: string,
  context: SelectionContext,
): Promise<HarnessEntry> {
  const shell = target.startsWith("shell:");
  const discovery = await probeHarness(shell ? target.slice(6) : target, {
    env: context.environment,
    probe: context.probe,
    harness: context.current,
    purpose: context.purpose,
  });
  const listed = discovery.entries.filter(
    (entry) => !shell || entry.kind === "shell",
  );
  const files = listed.filter((entry) => entry.kind === "file");
  const entries = listed.filter(
    (entry) => entry.working || entry.reason === unprobedReason,
  );
  const ambiguous =
    files.length > 1
      ? [
          ...files,
          ...listed.filter((entry) => entry.kind === "shell" && entry.working),
        ]
      : entries;
  if (ambiguous.length > 1)
    throw new AmbiguousHarness(
      await Promise.all(ambiguous.map(describeCandidate)),
    );
  const entry = entries[0];
  if (entry === undefined)
    throw new Error(
      `harness-unusable: ${listed.find((candidate) => candidate.reason !== unprobedReason)?.reason ?? "not-found"}`,
    );
  return probedEntry(entry, context);
}

async function probedEntry(
  entry: HarnessEntry,
  context: SelectionContext,
): Promise<HarnessEntry> {
  if (entry.reason !== unprobedReason) return initEntry(entry);
  return selectedHarness(entry.path, context);
}

export async function chooseHarness(
  context: SelectionContext & {
    readonly current: HarnessSettings["harness"];
    readonly question: (text: string) => Promise<string>;
  },
): Promise<HarnessEntry> {
  const entries = await availableHarnesses(context);
  const labels = entries.map(
    (entry, index) =>
      `  ${String(index + 1)}. ${entry.name}    ${entry.kind === "file" ? entry.path : "your shell function or alias"}`,
  );
  const other = entries.length + 1;
  const answer = await context.question(
    [
      ...labels,
      `  ${String(other)}. Other: type a name or a path`,
      "? Which agent harness do you want for the setup? [1]: ",
    ].join("\n"),
  );
  const number = answer === "" ? 1 : Number(answer);
  if (number === other) {
    const target = await context.question("Agent harness name or file path: ");
    try {
      return await selectedHarness(target, context);
    } catch (error) {
      throwHarnessRefusal(error, target);
    }
  }
  const entry = entries[number - 1];
  if (entry === undefined) throw new Error("harness-not-selected");
  try {
    return await probedEntry(entry, context);
  } catch (error) {
    throwHarnessRefusal(error, entry.path);
  }
}

function throwHarnessRefusal(error: unknown, harness: string): never {
  if (error instanceof AmbiguousHarness) throw error;
  if (error instanceof Error) throw new HarnessRefusal(error.message, harness);
  throw error;
}

async function availableHarnesses(
  context: SelectionContext & {
    readonly current: HarnessSettings["harness"];
  },
): Promise<HarnessEntry[]> {
  const found = await discoverHarnesses({
    env: context.environment,
    probe: context.probe,
    harness: context.current,
    purpose: context.purpose,
  });
  const entries = found.entries
    .filter((entry) => entry.working || entry.reason === unprobedReason)
    .map(initEntry);
  const current = context.current;
  if (
    current?.name !== undefined &&
    !entries.some((entry) => matchesCurrent(entry, current))
  ) {
    const target =
      current.kind === "shell"
        ? `shell:${current.path ?? current.name}`
        : (current.path ?? current.name);
    const discovery = await probeHarness(
      target.startsWith("shell:") ? target.slice(6) : target,
      {
        env: context.environment,
        probe: context.probe,
        harness: current,
        purpose: context.purpose,
      },
    );
    const name = current.name;
    entries.push(
      ...discovery.entries
        .map(initEntry)
        .filter((entry) => entry.working && savedHarness(entry, current))
        .map((entry) => ({ ...entry, name })),
    );
  }
  entries.sort(
    (left, right) =>
      Number(matchesCurrent(right, current)) -
      Number(matchesCurrent(left, current)),
  );
  return entries;
}

function savedHarness(
  entry: HarnessEntry,
  current: NonNullable<HarnessSettings["harness"]>,
): boolean {
  return (
    (current.kind === undefined || current.kind === entry.kind) &&
    (current.path === undefined || current.path === entry.path)
  );
}

function matchesCurrent(
  entry: HarnessEntry,
  current: HarnessSettings["harness"],
): boolean {
  return (
    current?.name === entry.name &&
    (current.kind === undefined || current.kind === entry.kind) &&
    (current.path === undefined || current.path === entry.path)
  );
}

function initEntry(entry: HarnessEntry): HarnessEntry {
  if (/^[a-z][a-z0-9-]{0,63}$/.test(entry.name)) return entry;
  const slug = entry.name.toLowerCase().replace(/[^a-z0-9-]+/g, "-");
  return { ...entry, name: `agent-${slug}`.slice(0, 64) };
}

export async function holdsOtherDevelop(repository: string): Promise<boolean> {
  const folder = join(repository, ".cloving/workflows");
  const names = await readdir(folder).catch((): string[] => []);
  if (
    !names.some((name) =>
      /^develop(\.(ts|test\.ts|declaration\.json))?$/.test(name),
    )
  )
    return false;
  const text = (path: string) =>
    readFile(join(folder, path), "utf8").catch(() => "");
  const workflow = parsedWorkflow(await text("develop.declaration.json"));
  const fields = record(record(workflow?.["input"])?.["fields"]);
  const scenarios = await text("develop/scenarios.ts");
  return !(
    workflow?.["queue"] === undefined &&
    record(fields?.["prompt"]) !== undefined &&
    /input\s*:\s*["']task-text["']/.test(scenarios) &&
    /merge\s*:\s*["']local["']/.test(scenarios)
  );
}

function parsedWorkflow(
  declaration: string,
): Record<string, unknown> | undefined {
  try {
    return record(record(JSON.parse(declaration))?.["workflow"]);
  } catch {
    return undefined;
  }
}
