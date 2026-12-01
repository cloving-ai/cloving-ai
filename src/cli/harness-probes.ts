import type { ProbeRunner, ProbeOutput } from "./probe-command.ts";
import { piSessionHarness, type HarnessSettings } from "../harness-defaults.ts";
import { access, constants, stat } from "node:fs/promises";
import { basename, delimiter, resolve } from "node:path";
import {
  harnessDefinition,
  harnessProbeReason,
  harnessVersion,
  harnessVersionReason,
  knownHarnesses,
  setupHarnessDefinition,
  type KnownHarness,
} from "../agent-harness-versions.ts";

import {
  shellArguments,
  shellBlock,
  shellDiscoveryScript,
  shellEntries,
  shellProbeScript,
  type ShellEntry,
  type ShellMode,
} from "../agent-harness-shell.ts";

export interface HarnessEntry {
  readonly name: string;
  readonly kind: "file" | "shell";
  readonly path: string;
  readonly shellMode?: ShellMode;
  readonly version: string | null;
  readonly working: boolean;
  readonly reason: string | null;
}

export type HarnessPurpose = "factory-setup" | "local-worker";

export const unprobedReason = "not-probed";

export interface HarnessDiscovery {
  readonly entries: HarnessEntry[];
  readonly shellReason: string | null;
}

export interface HarnessOptions {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly harness?: HarnessSettings["harness"];
}

type ProbeOptions = HarnessOptions & {
  readonly probe: ProbeRunner;
  readonly purpose?: HarnessPurpose | undefined;
};

type Environment = Readonly<Record<string, string | undefined>>;
interface ProbeContext {
  readonly env: Environment;
  readonly probe: ProbeRunner;
  readonly harness?: HarnessSettings["harness"];
  readonly purpose?: HarnessPurpose | undefined;
}

interface ProbeObservation {
  readonly output: ProbeOutput;
  readonly harness?: HarnessSettings["harness"];
  readonly purpose?: HarnessPurpose | undefined;
}

async function executableFile(path: string): Promise<boolean> {
  try {
    await access(path, constants.X_OK);
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

async function findFile(
  name: string,
  env: Environment,
): Promise<string | null> {
  const [path] = await findFiles(name, env);
  return path ?? null;
}

async function findFiles(name: string, env: Environment): Promise<string[]> {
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

function versionName(
  entry: Pick<HarnessEntry, "name" | "kind" | "path">,
  harness: HarnessSettings["harness"],
): string {
  if (
    !piSessionHarness(entry.name) ||
    harness?.name !== entry.name ||
    harness.turn === undefined ||
    (harness.kind !== undefined && harness.kind !== entry.kind) ||
    (harness.path !== undefined && harness.path !== entry.path)
  )
    return entry.name;
  return "";
}

function versionDefinition(
  entry: Pick<HarnessEntry, "name" | "kind" | "path">,
  observed: ProbeObservation,
): KnownHarness {
  const name = versionName(entry, observed.harness);
  return observed.purpose === "factory-setup"
    ? setupHarnessDefinition(name)
    : harnessDefinition(name);
}

function probeEntry(
  entry: Pick<HarnessEntry, "name" | "kind" | "path">,
  observed: ProbeObservation,
): HarnessEntry {
  const { output } = observed;
  const definition = versionDefinition(entry, observed);
  const version = harnessVersion(output.stdout, definition.versionPattern);
  const reason =
    harnessProbeReason(output, definition.name) ??
    (version === null
      ? harnessVersionReason(output.stdout, definition.name)
      : null);
  return {
    ...entry,
    version: reason === null ? version : null,
    working: reason === null,
    reason,
  };
}

async function probeFile(
  entry: Pick<HarnessEntry, "name" | "path">,
  context: ProbeContext,
): Promise<HarnessEntry> {
  const { env, probe } = context;
  const { name, path } = entry;
  const output = await probe(path, {
    arguments: [harnessDefinition(name).versionOption],
    env,
  });
  return probeEntry(
    { name, kind: "file", path },
    { output, harness: context.harness, purpose: context.purpose },
  );
}

function unprobedFile(name: string, path: string): HarnessEntry {
  return {
    name,
    kind: "file",
    path,
    version: null,
    working: false,
    reason: unprobedReason,
  };
}

async function discoverFiles(
  definitions: readonly KnownHarness[],
  context: ProbeContext,
): Promise<HarnessEntry[]> {
  const { env } = context;
  const entries = await Promise.all(
    definitions.map(async ({ name }) => {
      const paths = await findFiles(name, env);
      const [first, ...rest] = paths;
      if (first === undefined) return [];
      return [
        await probeFile({ name, path: first }, context),
        ...rest.map((path) => unprobedFile(name, path)),
      ];
    }),
  );
  return entries.flat();
}

interface ShellScan {
  readonly entries: ShellEntry[];
  readonly reason: string | null;
  readonly bash: boolean;
}

async function inspectShell(
  names: readonly string[],
  options: ProbeContext & { readonly mode: ShellMode },
): Promise<ShellScan> {
  const { env, mode, probe } = options;
  const shell = env["SHELL"];
  if (!shell) return { entries: [], reason: "shell-unavailable", bash: false };
  const output = await probe(shell, {
    arguments: [
      ...shellArguments(mode),
      shellDiscoveryScript,
      "cloving-harnesses",
      ...names,
    ],
    env,
  });
  const found = shellEntries(output.stdout, names);
  const reason = output.exitCode === 64 ? "unsupported-shell" : output.reason;
  return {
    entries: reason === null ? (found ?? []) : [],
    reason: reason ?? (found === null ? "shell-protocol" : null),
    bash: shellBlock(output.stdout, -1)?.trim() === "bash",
  };
}

async function probeShell(
  candidate: ShellCandidate,
  context: ProbeContext,
): Promise<HarnessEntry> {
  const { env, probe } = context;
  const { entry, mode } = candidate;
  const { name, kind, path } = entry;
  const output = await probe(env["SHELL"] ?? "", {
    arguments: [
      ...shellArguments(mode),
      shellProbeScript,
      "cloving-harness-probe",
      path,
      kind,
    ],
    env,
  });
  const stdout = shellBlock(output.stdout, 0);
  return probeEntry(
    { name, kind, path, ...(kind === "shell" ? { shellMode: mode } : {}) },
    {
      output: {
        stdout: stdout ?? "",
        ...(output.stderr === undefined ? {} : { stderr: output.stderr }),
        reason: output.reason ?? (stdout === null ? "shell-protocol" : null),
      },
      harness: context.harness,
      purpose: context.purpose,
    },
  );
}

function entryKey(entry: Pick<HarnessEntry, "name" | "kind" | "path">): string {
  return JSON.stringify([entry.name, entry.kind, entry.path]);
}

interface ShellCandidate {
  readonly entry: ShellEntry;
  readonly mode: ShellMode;
}

async function probeCandidates(
  candidates: readonly ShellCandidate[],
  options: ProbeContext & { readonly files: readonly HarnessEntry[] },
): Promise<HarnessEntry[]> {
  const { files } = options;
  const settled = new Set(files.filter((file) => file.working).map(entryKey));
  const groups = new Map<string, ShellCandidate[]>();
  for (const candidate of candidates) {
    const key = entryKey(candidate.entry);
    if (settled.has(key)) continue;
    const group = groups.get(key) ?? [];
    group.push(candidate);
    groups.set(key, group);
  }
  const entries = await Promise.all(
    [...groups.values()].map(async (group) => {
      let result: HarnessEntry[] = [];
      for (const { entry, mode } of group) {
        const output = await probeShell({ entry, mode }, options);
        result = [output];
        if (output.working) break;
      }
      return result;
    }),
  );
  return entries.flat();
}

async function discoverShell(
  names: readonly string[],
  options: ProbeContext & { readonly files: readonly HarnessEntry[] },
): Promise<HarnessDiscovery> {
  const { env, probe } = options;
  const login = await inspectShell(names, { env, mode: "login", probe });
  const interactive =
    login.bash ||
    (login.reason !== null && basename(env["SHELL"] ?? "") !== "zsh")
      ? await inspectShell(names, { env, mode: "interactive", probe })
      : null;
  const found = [
    ...login.entries.map((entry) => ({ entry, mode: "login" as const })),
    ...(interactive?.bash ? interactive.entries : []).map((entry) => ({
      entry,
      mode: "interactive" as const,
    })),
  ];
  const entries = await probeCandidates(found, options);
  return { entries, shellReason: login.reason ?? interactive?.reason ?? null };
}

async function discoverNames(
  definitions: readonly KnownHarness[],
  context: ProbeContext,
): Promise<HarnessDiscovery> {
  const files = await discoverFiles(definitions, context);
  const shell = await discoverShell(
    definitions.map(({ name }) => name),
    { ...context, files },
  );
  return {
    entries: [
      ...new Map(
        [...files, ...shell.entries].map((entry) => [entryKey(entry), entry]),
      ).values(),
    ],
    shellReason: shell.shellReason,
  };
}

export function discoverHarnesses(
  options: ProbeOptions,
): Promise<HarnessDiscovery> {
  return discoverNames(knownHarnesses, {
    ...options,
    env: options.env ?? process.env,
  });
}

export async function probeHarness(
  target: string,
  options: ProbeOptions,
): Promise<HarnessDiscovery> {
  const env = options.env ?? process.env;
  const probe = options.probe;
  if (target.includes("/")) {
    const path = await findFile(target, env);
    const entry = {
      name: basename(target),
      kind: "file" as const,
      path: path ?? target,
    };
    const output =
      path === null
        ? { stdout: "", reason: "not-found" }
        : await probe(path, { arguments: ["--version"], env });
    return {
      entries: [
        probeEntry(entry, {
          output,
          harness: options.harness,
          purpose: options.purpose,
        }),
      ],
      shellReason: null,
    };
  }
  const found = await discoverNames([harnessDefinition(target)], {
    ...options,
    env,
  });
  if (found.entries.length > 0) return found;
  return {
    ...found,
    entries: [
      probeEntry(
        { name: target, kind: "file", path: target },
        { output: { stdout: "", reason: "not-found" } },
      ),
    ],
  };
}
