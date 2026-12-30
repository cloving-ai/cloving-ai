import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { decodeSolutionBundle, parseJsonText } from "./json-decode.ts";
import type {
  GitDiffStatusEntry,
  GitDiffSummary,
  WorktreeHandle,
} from "./types.ts";
import {
  hashFileMap,
  hashWorkspace,
  listWorkspaceFiles,
  materializeFiles,
} from "./workspace-bundle.ts";

const execFileAsync = promisify(execFile);
const DETERMINISTIC_GIT_DATE = "2026-01-01T00:00:00Z";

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
  context: { readonly cwd: string; readonly isolatedHomeDir: string },
): Promise<{ readonly stdout: string; readonly stderr: string }> {
  const { stdout, stderr } = await execFileAsync("git", [...args], {
    cwd: context.cwd,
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
  context: { readonly cwd: string; readonly isolatedHomeDir: string },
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
  const isolatedHomeDir = join(tempRoot, "home");
  await mkdir(workDir, { recursive: true });
  await mkdir(join(isolatedHomeDir, "tmp"), { recursive: true });
  if (options.workspaceFiles) {
    await materializeFiles(workDir, options.workspaceFiles);
  } else if (options.baseDir) {
    await cp(options.baseDir, workDir, { recursive: true });
  } else {
    throw new Error("missing-worktree-source");
  }
  const gitContext = { cwd: workDir, isolatedHomeDir };
  const baseCommitSha = await initGitRepo(options.taskId, gitContext);
  const baseHashes = await hashWorkspace(workDir);
  let cleanedUp = false;
  return {
    tempRoot,
    workDir,
    isolatedHomeDir,
    baseCommitSha,
    baseHashes,
    async inspectGitDiff(): Promise<GitDiffSummary> {
      return inspectWorktreeGitDiff(workDir, isolatedHomeDir);
    },
    async resetToBase(): Promise<void> {
      await runGit(["reset", "--hard", "-q", "HEAD"], gitContext);
      await runGit(["clean", "-fdxq"], gitContext);
    },
    async cleanup(): Promise<void> {
      if (cleanedUp) return;
      cleanedUp = true;
      await rm(tempRoot, { recursive: true, force: true });
    },
  };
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

function parseStatusLines(statusOut: string): {
  readonly modifiedPaths: string[];
  readonly createdPaths: string[];
  readonly deletedPaths: string[];
  readonly statusEntries: GitDiffStatusEntry[];
} {
  const modifiedPaths: string[] = [];
  const createdPaths: string[] = [];
  const deletedPaths: string[] = [];
  const statusEntries: GitDiffStatusEntry[] = [];
  for (const rawLine of statusOut.split(/\r?\n/)) {
    if (rawLine.length === 0) continue;
    const code = rawLine.slice(0, 2);
    const relPath = rawLine.slice(3).trim();
    if (relPath.length === 0 || isIgnoredDiffPath(relPath)) continue;
    statusEntries.push({ code, path: relPath });
    if (code === "??") createdPaths.push(relPath);
    else if (code.includes("D")) deletedPaths.push(relPath);
    else modifiedPaths.push(relPath);
  }
  return { modifiedPaths, createdPaths, deletedPaths, statusEntries };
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

export async function inspectWorktreeGitDiff(
  workDir: string,
  isolatedHomeDir: string,
): Promise<GitDiffSummary> {
  const ctx = { cwd: workDir, isolatedHomeDir };
  const { stdout: statusOut } = await runGit(
    ["status", "--porcelain=v1", "-uall"],
    ctx,
  );
  const { stdout: numstatOut } = await runGit(
    ["diff", "--numstat", "HEAD"],
    ctx,
  );
  const { stdout: patchOut } = await runGit(
    ["diff", "--no-color", "HEAD"],
    ctx,
  );
  const parsedStatus = parseStatusLines(statusOut);
  const numstat = parseNumstat(numstatOut);
  const extraAdded = await countCreatedLines(
    workDir,
    parsedStatus.createdPaths,
  );
  const addedLines = numstat.addedLines + extraAdded;
  const deletedLines = numstat.deletedLines;
  const modifiedPaths = [...parsedStatus.modifiedPaths].sort();
  const createdPaths = [...parsedStatus.createdPaths].sort();
  const deletedPaths = [...parsedStatus.deletedPaths].sort();
  const touchedPaths = [
    ...new Set([...modifiedPaths, ...createdPaths, ...deletedPaths]),
  ].sort();
  return {
    touchedPaths,
    modifiedPaths,
    createdPaths,
    deletedPaths,
    addedLines,
    deletedLines,
    totalGitDiffLines: addedLines + deletedLines,
    statusEntries: parsedStatus.statusEntries,
    patch: patchOut,
  };
}

export interface HoldoutIsolationCheck {
  readonly ok: boolean;
  readonly reason?: string;
  readonly checkedFiles?: number;
  readonly solutionFilesChecked?: number;
}

type SolutionHashLoadResult =
  | { readonly ok: true; readonly hashes: Record<string, string> }
  | { readonly ok: false; readonly reason: string };

async function loadRequiredSolutionHashes(
  bundlePath: string,
): Promise<SolutionHashLoadResult> {
  try {
    const raw = await readFile(bundlePath, "utf8");
    const hashes = hashFileMap(
      decodeSolutionBundle(parseJsonText(raw)).solutionFiles,
    );
    if (Object.keys(hashes).length === 0) {
      return { ok: false, reason: `holdout-solution-empty:${bundlePath}` };
    }
    return { ok: true, hashes };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, reason: `holdout-solution-unreadable:${msg}` };
  }
}

function findMatchedSolutionHash(
  solHashes: Readonly<Record<string, string>>,
  wsHashes: Readonly<Record<string, string>>,
): string | null {
  const wsPathByHash = new Map<string, string>();
  for (const [wsPath, wsHash] of Object.entries(wsHashes)) {
    wsPathByHash.set(wsHash, wsPath);
  }
  for (const [solPath, solHash] of Object.entries(solHashes)) {
    const matchedWsPath = wsPathByHash.get(solHash);
    if (matchedWsPath !== undefined) {
      return `holdout-solution-hash-present-in-base-workspace:${solPath}->${matchedWsPath}`;
    }
  }
  return null;
}

export async function verifyHoldoutIsolation(options: {
  readonly workDir: string;
  readonly holdoutSolutionsDir: string;
  readonly taskId: string;
}): Promise<HoldoutIsolationCheck> {
  const realWork = await realpath(options.workDir);
  let realHoldout: string;
  try {
    realHoldout = await realpath(options.holdoutSolutionsDir);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, reason: `holdout-solutions-dir-unreadable:${msg}` };
  }
  const relCheck = relative(realHoldout, realWork);
  if (
    relCheck === "" ||
    (!relCheck.startsWith("..") && !relCheck.startsWith(sep))
  ) {
    return { ok: false, reason: "workspace-inside-holdout-solutions" };
  }
  const wsFiles = await listWorkspaceFiles(options.workDir);
  for (const file of wsFiles) {
    if (file.includes("holdout-solutions")) {
      return { ok: false, reason: `holdout-path-leaked:${file}` };
    }
  }
  const bundlePath = resolve(realHoldout, `${options.taskId}.json`);
  const loaded = await loadRequiredSolutionHashes(bundlePath);
  if (!loaded.ok) {
    return { ok: false, reason: loaded.reason, checkedFiles: wsFiles.length };
  }
  const wsHashes = await hashWorkspace(options.workDir);
  const hashCollision = findMatchedSolutionHash(loaded.hashes, wsHashes);
  if (hashCollision !== null) {
    return { ok: false, reason: hashCollision, checkedFiles: wsFiles.length };
  }
  return {
    ok: true,
    checkedFiles: wsFiles.length,
    solutionFilesChecked: Object.keys(loaded.hashes).length,
  };
}
