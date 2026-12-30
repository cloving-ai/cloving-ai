import { execFile } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { SandboxState } from "./types.ts";

const execFileAsync = promisify(execFile);
const DEFAULT_BENCH_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

const SENSITIVE_HOME_SUBPATHS: readonly string[] = [
  ".ssh",
  ".omlx",
  ".aws",
  ".gnupg",
  ".config/gh",
  ".cloving",
  ".claude",
];

const SENSITIVE_HOME_LITERALS: readonly string[] = [
  ".clovingconfig",
  ".npmrc",
  ".netrc",
  ".git-credentials",
];

function escapeSbpl(pathText: string): string {
  return pathText.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

async function safeRealpath(target: string): Promise<string> {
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
  return paths.map((item) => `  (${kind} "${escapeSbpl(item)}")`).join("\n");
}

function isInsideDir(child: string, parent: string): boolean {
  return child === parent || child.startsWith(`${parent}/`);
}

export interface SeatbeltProfileOptions {
  readonly cwd: string;
  readonly isolatedHomeDir: string;
  readonly benchRoot?: string;
}

export async function buildSeatbeltProfile(
  options: SeatbeltProfileOptions,
): Promise<string> {
  const realCwd = await safeRealpath(options.cwd);
  const realIsoHome = await safeRealpath(options.isolatedHomeDir);
  const realBenchRoot = await safeRealpath(
    options.benchRoot ?? DEFAULT_BENCH_ROOT,
  );
  const realHoldoutDir = join(realBenchRoot, "holdout-solutions");
  const realSolutionsDir = join(realBenchRoot, "solutions");
  const realHostHome = await safeRealpath(homedir());
  const deniedReadSubpaths = [
    realBenchRoot,
    ...SENSITIVE_HOME_SUBPATHS.map((rel) => join(realHostHome, rel)),
  ];
  const deniedReadLiterals = SENSITIVE_HOME_LITERALS.map((rel) =>
    join(realHostHome, rel),
  );
  const allowReadBack = [realCwd, realIsoHome].filter(
    (dir) =>
      !isInsideDir(dir, realHoldoutDir) && !isInsideDir(dir, realSolutionsDir),
  );
  const lines = [
    "(version 1)",
    "(allow default)",
    "(deny network*)",
    "(deny file-write*)",
    "(allow file-write*",
    buildPathRules("subpath", [realCwd, realIsoHome]),
    buildPathRules("literal", [
      "/dev/null",
      "/dev/zero",
      "/dev/random",
      "/dev/urandom",
      "/dev/tty",
      "/dev/dtracehelper",
    ]),
    ")",
    "(deny file-read*",
    buildPathRules("subpath", deniedReadSubpaths),
    buildPathRules("literal", deniedReadLiterals),
    ")",
  ];
  if (allowReadBack.length > 0) {
    lines.push(
      "(allow file-read*",
      buildPathRules("subpath", allowReadBack),
      ")",
    );
  }
  lines.push(
    "(deny file-read*",
    buildPathRules("subpath", [realHoldoutDir, realSolutionsDir]),
    ")",
  );
  return lines.join("\n");
}

export function fallbackSandboxState(reason: string): SandboxState {
  return {
    mode: "none-fallback",
    enforced: false,
    holdoutReadBlocked: false,
    binary: null,
    profile: null,
    reason,
  };
}

async function probeHoldoutReadBlocked(
  profile: string,
  context: { readonly cwd: string; readonly holdoutDir: string },
): Promise<boolean> {
  const probeScript = [
    'const fs = require("node:fs");',
    `try { fs.readdirSync(${JSON.stringify(context.holdoutDir)}); process.stdout.write("READABLE"); }`,
    'catch (e) { process.stdout.write(e && (e.code === "EPERM" || e.code === "EACCES") ? "BLOCKED" : ("ERR:" + (e && e.code))); }',
  ].join(" ");
  const { stdout } = await execFileAsync(
    "/usr/bin/sandbox-exec",
    ["-p", profile, process.execPath, "-e", probeScript],
    { cwd: context.cwd, timeout: 5_000 },
  );
  return stdout.trim() === "BLOCKED";
}

export async function probeDarwinSandbox(): Promise<SandboxState> {
  const probeRoot = await mkdtemp(join(tmpdir(), "cloving-sb-probe-"));
  const probeCwd = join(probeRoot, "work");
  const probeHome = join(probeRoot, "home");
  try {
    await mkdir(probeCwd, { recursive: true });
    await mkdir(join(probeHome, "tmp"), { recursive: true });
    const profile = await buildSeatbeltProfile({
      cwd: probeCwd,
      isolatedHomeDir: probeHome,
      benchRoot: DEFAULT_BENCH_ROOT,
    });
    const { stdout } = await execFileAsync(
      "/usr/bin/sandbox-exec",
      ["-p", profile, process.execPath, "-e", "process.stdout.write('ok')"],
      { cwd: probeCwd, timeout: 5_000 },
    );
    if (stdout.trim() !== "ok") {
      return fallbackSandboxState(
        `sandbox-exec probe unexpected output: ${stdout.slice(0, 120)}`,
      );
    }
    const holdoutReadBlocked = await probeHoldoutReadBlocked(profile, {
      cwd: probeCwd,
      holdoutDir: join(DEFAULT_BENCH_ROOT, "holdout-solutions"),
    });
    return {
      mode: "macos-seatbelt-isolated",
      enforced: true,
      holdoutReadBlocked,
      binary: "/usr/bin/sandbox-exec",
      profile: "dynamic-per-invocation",
      reason: holdoutReadBlocked
        ? null
        : "seatbelt active but holdout-solutions read denial probe did not return EPERM",
    };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return fallbackSandboxState(
      `sandbox-exec unavailable or nested-sandbox denied: ${msg.slice(0, 200)}`,
    );
  } finally {
    await rm(probeRoot, { recursive: true, force: true });
  }
}
