import { access, constants, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, delimiter, join, resolve } from "node:path";
import { knownHarnesses } from "../agent-harness-versions.ts";
import { nativeHarness, type HarnessSettings } from "../harness-defaults.ts";

type Environment = Readonly<Record<string, string | undefined>>;

interface CommandLocation {
  readonly directory: string;
  readonly environment: Readonly<NodeJS.ProcessEnv>;
}

interface FileEntry {
  readonly name: string;
  readonly kind: "file" | "shell";
  readonly path: string;
  readonly shellMode?: "login" | "interactive";
}

export async function withProbeFolder<T>(
  use: (directory: string) => Promise<T>,
): Promise<T> {
  const directory = await mkdtemp(join(tmpdir(), "cloving-probe-"));
  try {
    return await use(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export function nativeAgent(name: string): boolean {
  return knownHarnesses.some((entry) => entry.name === name);
}

async function executableFile(path: string): Promise<boolean> {
  try {
    await access(path, constants.X_OK);
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

async function missingPath(path: string): Promise<boolean> {
  try {
    await stat(path);
    return false;
  } catch {
    return true;
  }
}

export async function findFiles(
  name: string,
  env: Environment,
): Promise<string[]> {
  if (name.includes("/")) {
    const path = resolve(name);
    return (await executableFile(path)) ? [path] : [];
  }
  const paths: string[] = [];
  const seen = new Set<string>();
  for (const directory of (env["PATH"] ?? "").split(delimiter)) {
    const path = resolve(directory, name);
    if (seen.has(path)) continue;
    seen.add(path);
    if (await executableFile(path)) paths.push(path);
  }
  return paths;
}

export function customEntry<Entry extends FileEntry>(
  entry: Entry,
): Entry & {
  readonly version: null;
  readonly working: true;
  readonly reason: null;
} {
  return { ...entry, version: null, working: true, reason: null };
}

export async function nativePath(
  path: string,
  context: {
    readonly env: Environment;
    readonly harness?: HarnessSettings["harness"];
  },
): Promise<string | undefined> {
  const name = basename(path);
  if (nativeAgent(name) && (await findFiles(name, context.env)).includes(path))
    return name;
  const saved = context.harness;
  if (
    saved?.name === undefined ||
    !nativeHarness(saved.name, saved.turn) ||
    saved.path === undefined ||
    resolve(saved.path) !== path
  )
    return undefined;
  return saved.name;
}

export async function customPath(target: string): Promise<
  FileEntry & {
    readonly version: null;
    readonly working: boolean;
    readonly reason: string | null;
  }
> {
  const path = resolve(target);
  const name = basename(target);
  const entry = {
    name: nativeAgent(name) ? `agent-${name}` : name,
    kind: "file" as const,
    path,
  };
  if (await executableFile(path)) return customEntry(entry);
  const reason = (await missingPath(path)) ? "not-found" : "not-executable";
  return { ...entry, version: null, working: false, reason };
}

export async function searchPathProgram(
  program: string,
  location: CommandLocation & { readonly worker: string },
): Promise<boolean> {
  if (!program.includes("/") || basename(program) !== location.worker)
    return false;
  const found = await findFiles(location.worker, location.environment);
  return found.includes(resolve(location.directory, program));
}

function envDirectoryOption(part: string): string | undefined {
  if (part.startsWith("--chdir=")) return part.slice("--chdir=".length);
  if (part.startsWith("-C") && part !== "-C") return part.slice(2);
  return undefined;
}

const envOptionsWithValue = ["-C", "--chdir", "-u", "--unset", "-P"];

export function envLocation(
  options: readonly string[],
  location: CommandLocation,
): CommandLocation {
  let directory = location.directory;
  let environment = location.environment;
  for (let index = 0; index < options.length; index += 1) {
    const part = options[index] ?? "";
    const attached = envDirectoryOption(part);
    if (attached !== undefined) directory = resolve(directory, attached);
    else if (["-C", "--chdir"].includes(part))
      directory = resolve(directory, options[index + 1] ?? "");
    const assignment = /^([A-Za-z_]\w*)=(.*)$/s.exec(part);
    if (assignment?.[1] !== undefined)
      environment = { ...environment, [assignment[1]]: assignment[2] };
    if (envOptionsWithValue.includes(part)) index += 1;
  }
  return { directory, environment };
}

export function scriptPath(
  script: string | undefined,
  mode: "command" | "path",
) {
  if (script === undefined || script.startsWith("-") || script.includes("://"))
    return undefined;
  return mode === "command" || script.includes("/") ? script : undefined;
}
