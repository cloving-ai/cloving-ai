import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type {
  DirectoryIdentity,
  GitDiffStatusEntry,
  GitDiffSummary,
  WorktreeHandle,
} from "./types.ts";
import {
  assertDirectoryIdentity,
  captureDirectoryIdentity,
  hashWorkspace,
  materializeFiles,
  restoreWorkspacePermissions,
} from "./workspace-bundle.ts";

export {
  verifyHoldoutIsolation,
  type HoldoutIsolationCheck,
} from "./workspace-bundle.ts";

const execFileAsync = promisify(execFile);
const DETERMINISTIC_GIT_DATE = "2026-01-01T00:00:00Z";
const GIT_SECURITY_ARGS: readonly string[] = [
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.hooksPath=/dev/null",
];

interface GitContext {
  readonly workDir: string;
  readonly gitDir: string;
  readonly isolatedHomeDir: string;
}

function gitEnv(isolatedHomeDir: string): Record<string, string> {
  return {
    PATH: process.env["PATH"] ?? "/usr/bin:/bin:/usr/local/bin",
    HOME: isolatedHomeDir,
    TMPDIR: join(isolatedHomeDir, "tmp"),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
    GIT_AUTHOR_NAME: "cloving-bench",
    GIT_AUTHOR_EMAIL: "bench@cloving.local",
    GIT_AUTHOR_DATE: DETERMINISTIC_GIT_DATE,
    GIT_COMMITTER_NAME: "cloving-bench",
    GIT_COMMITTER_EMAIL: "bench@cloving.local",
    GIT_COMMITTER_DATE: DETERMINISTIC_GIT_DATE,
    LC_ALL: "C",
  };
}

async function runGit(
  args: readonly string[],
  context: GitContext,
): Promise<{ readonly stdout: string; readonly stderr: string }> {
  const fullArgs = [
    ...GIT_SECURITY_ARGS,
    "--git-dir",
    context.gitDir,
    "--work-tree",
    context.workDir,
    ...args,
  ];
  const { stdout, stderr } = await execFileAsync("git", fullArgs, {
    cwd: context.workDir,
    env: gitEnv(context.isolatedHomeDir),
    maxBuffer: 8 * 1024 * 1024,
    timeout: 15_000,
  });
  return { stdout, stderr };
}

export interface CreateWorktreeOptions {
  readonly workspaceFiles?: Readonly<Record<string, string>>;
  readonly baseDir?: string;
  readonly taskId: string;
  readonly armId?: string;
}

async function initGitRepo(
  taskId: string,
  context: GitContext,
): Promise<string> {
  await runGit(["init", "-q", "-b", "main"], context);
  await runGit(["config", "user.name", "cloving-bench"], context);
  await runGit(["config", "user.email", "bench@cloving.local"], context);
  await runGit(["config", "commit.gpgsign", "false"], context);
  await runGit(["config", "core.autocrlf", "false"], context);
  await runGit(["config", "core.quotepath", "false"], context);
  await runGit(["add", "-A"], context);
  await runGit(
    ["commit", "-q", "--no-gpg-sign", "-m", `base:${taskId}`],
    context,
  );
  const { stdout } = await runGit(["rev-parse", "HEAD"], context);
  return stdout.trim();
}

async function createFreshHomeDir(
  tempRoot: string,
): Promise<{ readonly dir: string; readonly identity: DirectoryIdentity }> {
  const dir = join(tempRoot, `home-${randomUUID().slice(0, 8)}`);
  await mkdir(join(dir, "tmp"), { recursive: true });
  return { dir, identity: await captureDirectoryIdentity(dir) };
}

async function populateWorktree(
  workDir: string,
  options: CreateWorktreeOptions,
): Promise<void> {
  if (options.workspaceFiles) {
    await materializeFiles(workDir, options.workspaceFiles);
    return;
  }
  if (options.baseDir) {
    await cp(options.baseDir, workDir, { recursive: true });
    return;
  }
  throw new Error("missing-worktree-source");
}

interface WorktreeHandleSpec {
  readonly tempRoot: string;
  readonly workDir: string;
  readonly gitDir: string;
  readonly initialHome: {
    readonly dir: string;
    readonly identity: DirectoryIdentity;
  };
  readonly workDirIdentity: DirectoryIdentity;
  readonly baseCommitSha: string;
  readonly baseHashes: Readonly<Record<string, string>>;
}

function buildWorktreeHandle(spec: WorktreeHandleSpec): WorktreeHandle {
  let home = spec.initialHome;
  let cleanedUp = false;
  const gitCtx = (): GitContext => ({
    workDir: spec.workDir,
    gitDir: spec.gitDir,
    isolatedHomeDir: home.dir,
  });
  const verifyRoots = async (): Promise<void> => {
    await assertDirectoryIdentity(spec.workDir, spec.workDirIdentity);
    await assertDirectoryIdentity(home.dir, home.identity);
  };
  return {
    tempRoot: spec.tempRoot,
    workDir: spec.workDir,
    gitDir: spec.gitDir,
    get isolatedHomeDir(): string {
      return home.dir;
    },
    workDirIdentity: spec.workDirIdentity,
    get isolatedHomeIdentity(): DirectoryIdentity {
      return home.identity;
    },
    baseCommitSha: spec.baseCommitSha,
    baseHashes: spec.baseHashes,
    async inspectGitDiff(): Promise<GitDiffSummary> {
      await verifyRoots();
      return inspectWorktreeGitDiff(gitCtx(), spec.baseCommitSha);
    },
    async resetToBase(): Promise<void> {
      await verifyRoots();
      const ctx = gitCtx();
      await runGit(["reset", "--hard", "-q", spec.baseCommitSha], ctx);
      await runGit(["clean", "-fdxq"], ctx);
      const prevHome = home.dir;
      home = await createFreshHomeDir(spec.tempRoot);
      await rm(prevHome, { recursive: true, force: true });
    },
    async cleanup(): Promise<void> {
      if (cleanedUp) return;
      cleanedUp = true;
      await restoreWorkspacePermissions(spec.tempRoot).catch(() => undefined);
      await rm(spec.tempRoot, { recursive: true, force: true }).catch(
        () => undefined,
      );
    },
  };
}

export async function createTaskWorktree(
  options: CreateWorktreeOptions,
): Promise<WorktreeHandle> {
  const safeArm = (options.armId ?? "run")
    .replace(/[^a-zA-Z0-9_-]/g, "_")
    .slice(0, 32);
  const safeTask = options.taskId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 48);
  const tempRoot = await mkdtemp(
    join(tmpdir(), `cloving-wt-${safeArm}-${safeTask}-`),
  );
  const workDir = join(tempRoot, "workspace");
  const gitDir = join(tempRoot, "gitdir");
  await mkdir(workDir, { recursive: true });
  const initialHome = await createFreshHomeDir(tempRoot);
  const workDirIdentity = await captureDirectoryIdentity(workDir);
  await populateWorktree(workDir, options);
  const baseCommitSha = await initGitRepo(options.taskId, {
    workDir,
    gitDir,
    isolatedHomeDir: initialHome.dir,
  });
  const baseHashes = await hashWorkspace(workDir);
  return buildWorktreeHandle({
    tempRoot,
    workDir,
    gitDir,
    initialHome,
    workDirIdentity,
    baseCommitSha,
    baseHashes,
  });
}

function isIgnoredDiffPath(pathText: string): boolean {
  const hasIgnoredSeg = pathText
    .split("/")
    .some(
      (seg) =>
        seg === "__pycache__" ||
        seg === ".pytest_cache" ||
        seg === "node_modules",
    );
  return (
    hasIgnoredSeg || pathText.endsWith(".pyc") || pathText.endsWith(".pyo")
  );
}

function parseNameStatusLines(nameStatusOut: string): {
  readonly modifiedPaths: string[];
  readonly createdPaths: string[];
  readonly deletedPaths: string[];
  readonly statusEntries: GitDiffStatusEntry[];
} {
  const modifiedPaths: string[] = [];
  const createdPaths: string[] = [];
  const deletedPaths: string[] = [];
  const statusEntries: GitDiffStatusEntry[] = [];
  for (const rawLine of nameStatusOut.split(/\r?\n/)) {
    if (rawLine.length === 0) continue;
    const parts = rawLine.split("\t");
    const code = (parts[0] ?? "").trim();
    const relPath = (parts[1] ?? "").trim();
    if (relPath.length === 0 || isIgnoredDiffPath(relPath)) continue;
    statusEntries.push({ code, path: relPath });
    if (code.startsWith("A")) createdPaths.push(relPath);
    else if (code.startsWith("D")) deletedPaths.push(relPath);
    else modifiedPaths.push(relPath);
  }
  return { modifiedPaths, createdPaths, deletedPaths, statusEntries };
}

function parseUntrackedLines(statusOut: string): string[] {
  const untracked: string[] = [];
  for (const rawLine of statusOut.split(/\r?\n/)) {
    if (!rawLine.startsWith("?? ")) continue;
    const relPath = rawLine.slice(3).trim();
    if (relPath.length === 0 || isIgnoredDiffPath(relPath)) continue;
    untracked.push(relPath);
  }
  return untracked;
}

function parseNumstatToken(token: string | undefined): number {
  if (!token || token === "-") return 0;
  return Number(token) || 0;
}

function parseNumstat(numstatOut: string): {
  readonly addedLines: number;
  readonly deletedLines: number;
} {
  let addedLines = 0;
  let deletedLines = 0;
  for (const line of numstatOut.split(/\r?\n/)) {
    if (line.length === 0) continue;
    const parts = line.split("\t");
    const relPath = parts[2];
    if (!relPath || isIgnoredDiffPath(relPath)) continue;
    addedLines += parseNumstatToken(parts[0]);
    deletedLines += parseNumstatToken(parts[1]);
  }
  return { addedLines, deletedLines };
}

async function countCreatedLines(
  workDir: string,
  createdPaths: readonly string[],
): Promise<number> {
  let lines = 0;
  for (const created of createdPaths) {
    try {
      const text = await readFile(join(workDir, created), "utf8");
      if (text.length > 0) lines += text.split(/\r?\n/).length;
    } catch {
      lines += 0;
    }
  }
  return lines;
}

function assembleGitDiffSummary(parts: {
  readonly tracked: ReturnType<typeof parseNameStatusLines>;
  readonly untrackedPaths: readonly string[];
  readonly addedLines: number;
  readonly deletedLines: number;
  readonly patch: string;
}): GitDiffSummary {
  const modifiedPaths = [...parts.tracked.modifiedPaths].sort();
  const createdPaths = [
    ...new Set([...parts.tracked.createdPaths, ...parts.untrackedPaths]),
  ].sort();
  const deletedPaths = [...parts.tracked.deletedPaths].sort();
  const touchedPaths = [
    ...new Set([...modifiedPaths, ...createdPaths, ...deletedPaths]),
  ].sort();
  const statusEntries: GitDiffStatusEntry[] = [
    ...parts.tracked.statusEntries,
    ...parts.untrackedPaths.map((pathText) => ({ code: "??", path: pathText })),
  ];
  return {
    touchedPaths,
    modifiedPaths,
    createdPaths,
    deletedPaths,
    addedLines: parts.addedLines,
    deletedLines: parts.deletedLines,
    totalGitDiffLines: parts.addedLines + parts.deletedLines,
    statusEntries,
    patch: parts.patch,
  };
}

export async function inspectWorktreeGitDiff(
  context: GitContext,
  baseCommitSha: string,
): Promise<GitDiffSummary> {
  const commonDiff = ["--no-renames", "--no-ext-diff", "--no-textconv"];
  const { stdout: nameStatusOut } = await runGit(
    ["diff", "--name-status", ...commonDiff, baseCommitSha],
    context,
  );
  const { stdout: statusOut } = await runGit(
    ["status", "--porcelain=v1", "-uall"],
    context,
  );
  const { stdout: numstatOut } = await runGit(
    ["diff", "--numstat", ...commonDiff, baseCommitSha],
    context,
  );
  const { stdout: patchOut } = await runGit(
    ["diff", "--no-color", "--no-ext-diff", "--no-textconv", baseCommitSha],
    context,
  );
  const tracked = parseNameStatusLines(nameStatusOut);
  const untrackedPaths = parseUntrackedLines(statusOut);
  const numstat = parseNumstat(numstatOut);
  const extraAdded = await countCreatedLines(context.workDir, untrackedPaths);
  return assembleGitDiffSummary({
    tracked,
    untrackedPaths,
    addedLines: numstat.addedLines + extraAdded,
    deletedLines: numstat.deletedLines,
    patch: patchOut,
  });
}
