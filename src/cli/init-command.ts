import { readdir, readFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { createInterface } from "node:readline/promises";
import {
  harnessStartRequest,
  type HarnessStartRequest,
} from "../harness-start.ts";
import { bunInstallLink } from "../agent-harness-versions.ts";
import { isTurnCommand, nativeHarness } from "../harness-defaults.ts";
import type { HarnessEntry, HarnessPurpose } from "./harness-probes.ts";
import type { ProbeRunner } from "./probe-command.ts";
import { offerSigningOff } from "./commit-signing.ts";
import { changeConfigFile } from "./config-file.ts";
import {
  formatAmbiguousCandidates,
  preferredHarnessPick,
  quoteHarnessPick,
  type HarnessCandidate,
} from "./harness-candidates.ts";
import {
  AmbiguousHarness,
  chooseHarness,
  HarnessRefusal,
  selectedHarness,
} from "./init-selection.ts";
import { privateSettingsPath, projectSettings } from "./project-settings.ts";
import { record } from "../protocol.ts";
import {
  clientProgram,
  runtimeDirectory,
  shellArgument,
} from "./runtime-directory.ts";
import { checkWorkTree } from "./work-tree-check.ts";

export async function chooseInitPath(context: {
  readonly question: (text: string) => Promise<string>;
}): Promise<"local" | "factory"> {
  const answer = (
    await context.question(
      "1. Try one task locally\n2. Build my factory\nSelect 1 or 2: ",
    )
  ).trim();
  if (answer === "1") return "local";
  if (answer === "2") return "factory";
  throw new Error("path-not-selected");
}

export async function initCommand(context: {
  readonly repository: string | undefined;
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  readonly probe: ProbeRunner;
  readonly harness: string | undefined;
  readonly path: "local" | "factory" | undefined;
  readonly askTurn?: (text: string) => Promise<string>;
  readonly askSigning?: (text: string) => Promise<string>;
  readonly applyLocal: (repository: string) => Promise<number>;
  readonly start: (request: HarnessStartRequest) => Promise<number | null>;
}): Promise<number> {
  if (context.repository === undefined) {
    process.stderr.write("not-a-repository: run git init.\n");
    return 1;
  }
  try {
    const path = context.path ?? (await promptedPath());
    if (path === "local" && (await holdsOtherDevelop(context.repository))) {
      process.stderr.write(
        "workflow-exists: .cloving/workflows/develop.declaration.json\nFix: keep this workflow and change only the agent: cloving config set harness.name <name> --private. Or move the develop files in .cloving/workflows away, then run: npx cloving init --local\n",
      );
      return 1;
    }
    const entry = await setupHarness(
      { ...context, repository: context.repository },
      path,
    );
    const turn =
      path === "local" ? await localTurn(entry, context.askTurn) : undefined;
    await changeConfigFile(
      privateSettingsPath(context.environment, context.repository),
      {
        harness: {
          name: entry.name,
          kind: entry.kind,
          path: entry.path,
          ...(turn === undefined ? {} : { turn }),
        },
        scope: "private",
      },
    );
    await offerSigning({ ...context, repository: context.repository });
    if (path === "local")
      return await localApplied({ ...context, repository: context.repository });
    const request = harnessStartRequest(entry, {
      repository: context.repository,
      environment: context.environment,
      message: "run `cloving init-prompt`",
    });
    const status = await context.start(request);
    if (status !== null) return status;
    process.stderr.write(
      "Open your agent in this repository and tell it: run `cloving init-prompt`.\n",
    );
    return 1;
  } catch (error) {
    writeRefusal(error, context);
    return 2;
  }
}

async function localApplied(context: {
  readonly repository: string;
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  readonly probe: ProbeRunner;
  readonly applyLocal: (repository: string) => Promise<number>;
}): Promise<number> {
  const status = await context.applyLocal(context.repository);
  if (status !== 0) return status;
  const runtime = runtimeDirectory(context.environment, context.repository);
  if (runtime === undefined) return status;
  const checked = await checkWorkTree({
    ...context,
    state: dirname(runtime),
  });
  if (checked.kind !== "refused") return status;
  process.stderr.write(
    `Warning: work-tree-not-available: ${checked.reason}\nFix: ${checked.fix}\n`,
  );
  return status;
}

async function offerSigning(context: {
  readonly repository: string;
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  readonly probe: ProbeRunner;
  readonly askSigning?: (text: string) => Promise<string>;
}): Promise<void> {
  const question = context.askSigning ?? terminalQuestion();
  await offerSigningOff({
    repository: context.repository,
    environment: context.environment,
    probe: context.probe,
    client: clientProgram(),
    ...(question === undefined ? {} : { question }),
    write: (text) => process.stderr.write(text),
  });
}

function writeRefusal(
  error: unknown,
  context: {
    readonly harness: string | undefined;
    readonly path: "local" | "factory" | undefined;
  },
): void {
  const message = error instanceof Error ? error.message : "init-failed";
  const candidates =
    error instanceof AmbiguousHarness ? error.candidates : undefined;
  const listed =
    candidates === undefined ? "" : formatAmbiguousCandidates(candidates);
  const fix = initFix(message, {
    program: clientProgram(),
    harness: error instanceof HarnessRefusal ? error.harness : context.harness,
    path: context.path,
    ...(candidates === undefined ? {} : { candidates }),
  });
  process.stderr.write(
    message +
      "\n" +
      (listed === "" ? "" : listed + "\n") +
      (fix === undefined ? "" : fix + "\n"),
  );
}

const agentNames = "claude, codex, cursor-agent, gemini, grok or opencode";

interface FixContext {
  readonly program: string;
  readonly init: string;
  readonly target: string;
  readonly detail: string;
  readonly candidates: readonly HarnessCandidate[] | undefined;
}

const initFixes: Readonly<Record<string, (fix: FixContext) => string>> = {
  "path-not-selected": (fix) =>
    `Select 1 or 2, or pass the path: ${fix.program} init --local`,
  "harness-not-selected": (fix) =>
    `Name a coding agent on the search path (${agentNames}) or a file path: ${fix.init} --harness claude`,
  "harness-ambiguous": (fix) => ambiguousFix(fix),
  "harness-no-worker": (fix) =>
    `Save the one-shot command as a JSON list: ${turnCommand(fix)}; or run init in a terminal, or name a native agent: ${fix.program} init --local --harness claude`,
  "harness-unusable": (fix) =>
    fix.detail === "bun-not-found"
      ? `Install bun: ${bunInstallLink} (omp needs bun 1.4.4 or newer), then rerun: ${fix.init} --harness ${shellArgument(fix.target)}`
      : (customPathFix(fix) ??
        `${unusableStep(fix.detail, fix.target)}, or name another agent: ${fix.init} --harness <name or path>`),
};

const supportedMeaning =
  "Cloving checks the version only of a native agent (claude, codex, cursor-agent, gemini, grok, opencode, pi, omp or amp) on the search path or at its saved harness.path. It runs any other agent only in a turn, through its one-shot command in harness.turn";

function turnCommand(fix: FixContext): string {
  const name = fix.detail === "" ? "<name>" : fix.detail;
  return `${fix.program} config set harness.name ${shellArgument(name)} && ${fix.program} config set harness.turn ${shellArgument(JSON.stringify([fix.target]))}`;
}

function customPathFix(fix: FixContext): string | undefined {
  if (!fix.target.includes("/")) return undefined;
  const turn = `${fix.program} config set harness.turn ${shellArgument(JSON.stringify([fix.target]))}`;
  if (fix.detail === "not-found")
    return `Create ${fix.target} or correct the path. ${supportedMeaning}: ${turn}`;
  if (fix.detail === "not-executable")
    return `Make the file executable: chmod +x ${shellArgument(fix.target)}. ${supportedMeaning}: ${turn}`;
  return undefined;
}

const supportedVersions: Readonly<Record<string, string>> = {
  omp: "an omp 18 or 19 release",
  pi: "pi 1.5.2 or a 1.7 release",
};

function supportedVersion(target: string): string {
  const name = basename(target);
  if (!Object.hasOwn(supportedVersions, name))
    return `a version of ${target} that Cloving supports`;
  const advice = supportedVersions[name] ?? name;
  return target === name ? advice : `${advice} (${target})`;
}

function unusableStep(reason: string, target: string): string {
  if (reason === "not-found")
    return `Install ${target} on the search path and log in`;
  if (reason === "no-version" || reason === "unsupported-version")
    return `Install ${supportedVersion(target)}`;
  return `Check that \`${target} --version\` runs in this terminal`;
}

function ambiguousFix(fix: FixContext): string {
  const pick = preferredHarnessPick(fix.candidates ?? []);
  const shellHint =
    fix.candidates === undefined ||
    fix.candidates.some((candidate) => candidate.kind === "shell")
      ? `, or shell:${fix.target} for your shell function or alias`
      : "";
  return `Name one file path${shellHint}: ${fix.init} --harness ${quoteHarnessPick(pick ?? "<file path>")}`;
}

export function initFix(
  message: string,
  input: {
    readonly program: string;
    readonly harness: string | undefined;
    readonly path: "local" | "factory" | undefined;
    readonly candidates?: readonly HarnessCandidate[];
  },
): string | undefined {
  const separator = message.indexOf(": ");
  const code = separator === -1 ? message : message.slice(0, separator);
  const fix = Object.hasOwn(initFixes, code) ? initFixes[code] : undefined;
  return fix?.({
    program: input.program,
    init:
      input.path === undefined
        ? `${input.program} init`
        : `${input.program} init --${input.path}`,
    target: (input.harness ?? "<name>").replace(/^shell:/, ""),
    detail: separator === -1 ? "" : message.slice(separator + 2),
    candidates: input.candidates,
  });
}

const turnPrompt =
  "Enter a JSON list for the one-shot command. Use {prompt} one time, or omit it: ";

export async function localWorkerTurn(input: {
  readonly name: string;
  readonly question: (text: string) => Promise<string>;
}): Promise<readonly string[]> {
  let parsed: unknown;
  try {
    parsed = JSON.parse((await input.question(turnPrompt)).trim());
  } catch {
    throw new Error(`harness-no-worker: ${input.name}`);
  }
  if (!isTurnCommand(parsed))
    throw new Error(`harness-no-worker: ${input.name}`);
  return parsed;
}

async function localTurn(
  entry: HarnessEntry,
  askTurn: ((text: string) => Promise<string>) | undefined,
): Promise<readonly string[] | undefined> {
  if (nativeHarness(entry.name)) return undefined;
  const question = askTurn ?? terminalQuestion();
  if (question === undefined)
    throw new Error(`harness-no-worker: ${entry.name}`);
  return localWorkerTurn({ name: entry.name, question });
}

function terminalQuestion(): ((text: string) => Promise<string>) | undefined {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return undefined;
  return async (text) => {
    const terminal = createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    try {
      return await terminal.question(text);
    } finally {
      terminal.close();
    }
  };
}

async function promptedPath(): Promise<"local" | "factory"> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return "factory";
  const terminal = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  try {
    return await chooseInitPath({
      question: (text) => terminal.question(text),
    });
  } finally {
    terminal.close();
  }
}

function setupHarness(
  context: {
    readonly repository: string;
    readonly environment: Readonly<NodeJS.ProcessEnv>;
    readonly probe: ProbeRunner;
    readonly harness: string | undefined;
  },
  path: "local" | "factory",
): Promise<HarnessEntry> {
  const purpose: HarnessPurpose =
    path === "factory" ? "factory-setup" : "local-worker";
  if (context.harness === undefined)
    return promptHarness({ ...context, purpose });
  return selectedHarness(context.harness, {
    ...context,
    current: projectSettings(context.environment, context.repository).harness,
    purpose,
  });
}

async function promptHarness(context: {
  readonly repository: string;
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  readonly probe: ProbeRunner;
  readonly purpose: HarnessPurpose;
}): Promise<HarnessEntry> {
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    throw new Error("harness-not-selected");
  const terminal = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  try {
    return await chooseHarness({
      ...context,
      current: projectSettings(context.environment, context.repository).harness,
      question: (text) => terminal.question(text),
    });
  } finally {
    terminal.close();
  }
}

async function holdsOtherDevelop(repository: string): Promise<boolean> {
  const folder = join(repository, ".cloving/workflows");
  const names = await readdir(folder).catch((): string[] => []);
  if (!names.some((name) => name === "develop" || name.startsWith("develop.")))
    return false;
  const text = (path: string) =>
    readFile(join(folder, path), "utf8").catch(() => "");
  const workflow = parsedWorkflow(await text("develop.declaration.json"));
  const fields = record(record(workflow?.["input"])?.["fields"]);
  const scenarios = await text("develop/scenarios.ts");
  return !(
    workflow?.["queue"] === undefined &&
    record(fields?.["prompt"]) !== undefined &&
    scenarios.includes('  input: "task-text",') &&
    scenarios.includes('  merge: "local",')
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
