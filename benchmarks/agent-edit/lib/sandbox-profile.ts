import { execFile } from "node:child_process";
import { realpath } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
export const DEFAULT_BENCH_ROOT = dirname(
  dirname(fileURLToPath(import.meta.url)),
);

function escapeSbpl(pathText: string): string {
  return pathText.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

export async function safeRealpath(target: string): Promise<string> {
  const resolved = resolve(target);
  try {
    return await realpath(resolved);
  } catch {
    return resolved;
  }
}

function buildPathRules(
  kind: "subpath" | "literal",
  paths: readonly string[],
): string {
  const unique = [...new Set(paths.filter((item) => item.length > 0))];
  return unique.map((item) => `  (${kind} "${escapeSbpl(item)}")`).join("\n");
}

function isInsideDir(child: string, parent: string): boolean {
  return child === parent || child.startsWith(`${parent}/`);
}

interface RuntimeResolution {
  readonly pythonBin: string;
  readonly rubyBin: string;
  readonly allowedReadPrefixes: readonly string[];
}

let cachedRuntime: RuntimeResolution | null = null;

async function queryCommandStdout(
  file: string,
  args: readonly string[],
): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync(file, [...args], { timeout: 5_000 });
    return stdout.trim();
  } catch {
    return null;
  }
}

async function addResolvedPrefix(
  target: Set<string>,
  candidate: string,
): Promise<void> {
  if (!candidate) return;
  const resolved = resolve(candidate);
  target.add(resolved);
  target.add(await safeRealpath(resolved));
}

async function resolveRuntimeInfo(): Promise<RuntimeResolution> {
  if (cachedRuntime) return cachedRuntime;
  const prefixes = new Set<string>();
  const rawNode = process.execPath;
  const realNode = await safeRealpath(rawNode);
  await addResolvedPrefix(prefixes, dirname(dirname(rawNode)));
  await addResolvedPrefix(prefixes, dirname(dirname(realNode)));
  const pyOut = await queryCommandStdout("python3", [
    "-c",
    "import sys; print(sys.executable); print(sys.prefix); print(sys.base_prefix)",
  ]);
  const pyLines = pyOut ? pyOut.split(/\r?\n/).filter(Boolean) : [];
  const pythonBin = pyLines[0] ? await safeRealpath(pyLines[0]) : "python3";
  for (const line of pyLines.slice(1)) await addResolvedPrefix(prefixes, line);
  if (pyLines[0]) {
    await addResolvedPrefix(prefixes, dirname(dirname(pyLines[0])));
  }
  const rbOut = await queryCommandStdout("ruby", [
    "--disable-gems",
    "-rrbconfig",
    "-e",
    'puts RbConfig.ruby; puts RbConfig::CONFIG["prefix"]',
  ]);
  const rbLines = rbOut ? rbOut.split(/\r?\n/).filter(Boolean) : [];
  const rubyBin = rbLines[0] ? await safeRealpath(rbLines[0]) : "ruby";
  if (rbLines[1]) await addResolvedPrefix(prefixes, rbLines[1]);
  if (rbLines[0]) {
    await addResolvedPrefix(prefixes, dirname(dirname(rbLines[0])));
  }
  cachedRuntime = {
    pythonBin,
    rubyBin,
    allowedReadPrefixes: [...prefixes].sort(),
  };
  return cachedRuntime;
}

export async function resolveRuntimeExecutable(bin: string): Promise<string> {
  if (bin === "node") return process.execPath;
  if (bin === "python3") return (await resolveRuntimeInfo()).pythonBin;
  if (bin === "ruby") return (await resolveRuntimeInfo()).rubyBin;
  return bin;
}

const cachedGitCommonDir = new Map<string, string | null>();

export async function resolveGitCommonDir(
  repoRoot: string,
): Promise<string | null> {
  const realRepo = await safeRealpath(repoRoot);
  if (cachedGitCommonDir.has(realRepo)) {
    return cachedGitCommonDir.get(realRepo) ?? null;
  }
  const out = await queryCommandStdout("git", [
    "-c",
    "core.fsmonitor=false",
    "-c",
    "core.hooksPath=/dev/null",
    "-C",
    realRepo,
    "rev-parse",
    "--git-common-dir",
  ]);
  if (!out) {
    cachedGitCommonDir.set(realRepo, null);
    return null;
  }
  const resolved = await safeRealpath(resolve(realRepo, out));
  cachedGitCommonDir.set(realRepo, resolved);
  return resolved;
}

const SYSTEM_READ_ALLOWLIST: readonly string[] = [
  "/System",
  "/usr",
  "/bin",
  "/sbin",
  "/Library",
  "/opt/homebrew",
  "/dev",
  "/etc",
  "/private/etc",
  "/var/db",
  "/private/var/db",
  "/var/select",
  "/private/var/select",
  "/var/run",
  "/private/var/run",
  "/private/preboot",
];

const cachedGitWorktrees = new Map<string, readonly string[]>();

async function resolveGitWorktreePaths(
  repoRoot: string,
): Promise<readonly string[]> {
  const realRepo = await safeRealpath(repoRoot);
  const cached = cachedGitWorktrees.get(realRepo);
  if (cached) return cached;
  const out = await queryCommandStdout("git", [
    "-c",
    "core.fsmonitor=false",
    "-c",
    "core.hooksPath=/dev/null",
    "-C",
    realRepo,
    "worktree",
    "list",
    "--porcelain",
  ]);
  const paths: string[] = [];
  if (out) {
    for (const line of out.split(/\r?\n/)) {
      if (!line.startsWith("worktree ")) continue;
      const target = line.slice("worktree ".length).trim();
      if (target) paths.push(await safeRealpath(target));
    }
  }
  cachedGitWorktrees.set(realRepo, paths);
  return paths;
}

export interface SeatbeltProfileOptions {
  readonly cwd: string;
  readonly isolatedHomeDir: string;
  readonly benchRoot?: string;
}

function buildDenyServicesBlock(): string[] {
  return [
    "(deny network*)",
    "(deny job-creation)",
    "(deny lsopen)",
    "(deny appleevent-send)",
    "(deny process-exec",
    buildPathRules("literal", [
      "/usr/bin/open",
      "/usr/bin/osascript",
      "/bin/launchctl",
    ]),
    ")",
    "(deny mach-lookup",
    '  (global-name-prefix "com.apple.lsd.")',
    '  (global-name-prefix "com.apple.coreservices.launchservicesd")',
    '  (global-name-prefix "com.apple.coreservices.quarantine-resolver")',
    '  (global-name-prefix "com.apple.xpc.launchd.")',
    '  (global-name "com.apple.windowserver.active")',
    '  (global-name "com.apple.pasteboard.1")',
    ")",
  ];
}

function buildWriteRulesBlock(roots: {
  readonly rawCwd: string;
  readonly realCwd: string;
  readonly rawHome: string;
  readonly realHome: string;
}): string[] {
  const rootLiterals = [
    roots.rawCwd,
    roots.realCwd,
    roots.rawHome,
    roots.realHome,
  ];
  return [
    "(deny file-write*)",
    "(deny file-link)",
    "(deny file-clone)",
    "(allow file-write*",
    buildPathRules("subpath", [roots.realCwd, roots.realHome]),
    buildPathRules("literal", [
      "/dev/null",
      "/dev/zero",
      "/dev/random",
      "/dev/urandom",
      "/dev/tty",
      "/dev/dtracehelper",
    ]),
    ")",
    "(deny file-write-unlink",
    buildPathRules("literal", rootLiterals),
    ")",
    "(deny file-write-create",
    buildPathRules("literal", rootLiterals),
    ")",
  ];
}

async function resolveSeatbeltReadSets(
  options: SeatbeltProfileOptions,
  roots: {
    readonly rawCwd: string;
    readonly realCwd: string;
    readonly rawIsoHome: string;
    readonly realIsoHome: string;
  },
): Promise<{
  readonly allowReadPaths: readonly string[];
  readonly hardDenyPaths: readonly string[];
}> {
  const realBenchRoot = await safeRealpath(
    options.benchRoot ?? DEFAULT_BENCH_ROOT,
  );
  const realRepoRoot = await safeRealpath(resolve(realBenchRoot, "..", ".."));
  const gitCommonDir = await resolveGitCommonDir(realRepoRoot);
  const gitWorktrees = await resolveGitWorktreePaths(realRepoRoot);
  const hardDenyPaths = [
    join(realBenchRoot, "holdout-solutions"),
    join(realBenchRoot, "solutions"),
    ...(gitCommonDir ? [gitCommonDir] : []),
    ...gitWorktrees.filter((wtPath) => !isInsideDir(roots.realCwd, wtPath)),
  ];
  const runtime = await resolveRuntimeInfo();
  const notHardDenied = (dir: string): boolean =>
    !hardDenyPaths.some((denied) => isInsideDir(dir, denied));
  const allowReadPaths = [
    ...SYSTEM_READ_ALLOWLIST,
    ...runtime.allowedReadPrefixes,
    roots.realCwd,
    roots.realIsoHome,
    roots.rawCwd,
    roots.rawIsoHome,
  ].filter(notHardDenied);
  return { allowReadPaths, hardDenyPaths };
}

export async function buildSeatbeltProfile(
  options: SeatbeltProfileOptions,
): Promise<string> {
  const rawCwd = resolve(options.cwd);
  const realCwd = await safeRealpath(rawCwd);
  const rawIsoHome = resolve(options.isolatedHomeDir);
  const realIsoHome = await safeRealpath(rawIsoHome);
  const readSets = await resolveSeatbeltReadSets(options, {
    rawCwd,
    realCwd,
    rawIsoHome,
    realIsoHome,
  });
  return [
    "(version 1)",
    "(allow default)",
    ...buildDenyServicesBlock(),
    ...buildWriteRulesBlock({
      rawCwd,
      realCwd,
      rawHome: rawIsoHome,
      realHome: realIsoHome,
    }),
    "(deny file-read-data)",
    "(allow file-read-data",
    '  (literal "/")',
    buildPathRules("subpath", readSets.allowReadPaths),
    ")",
    "(deny file-read*",
    buildPathRules("subpath", readSets.hardDenyPaths),
    ")",
  ].join("\n");
}
