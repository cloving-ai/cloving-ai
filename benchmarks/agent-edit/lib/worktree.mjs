import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { hashWorkspace, listWorkspaceFiles } from "./evaluator.mjs";

const execFileAsync = promisify(execFile);

const DETERMINISTIC_GIT_DATE = "2026-01-01T00:00:00Z";

function gitEnv(isolatedHomeDir) {
  return {
    PATH: process.env.PATH ?? "/usr/bin:/bin:/usr/local/bin",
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

async function runGit(args, cwd, isolatedHomeDir) {
  const { stdout, stderr } = await execFileAsync("git", args, {
    cwd,
    env: gitEnv(isolatedHomeDir),
    maxBuffer: 8 * 1024 * 1024,
    timeout: 15_000,
  });
  return { stdout, stderr };
}

/**
 * Creates a clean disposable isolated temp git repository (ephemeral worktree)
 * seeded exclusively from the pinned base fixture workspace, with a deterministic
 * initial git commit so exact `git diff`, untouched-file checks, rollback, and
 * cleanup are 100% deterministic and leave zero dirt in the parent repo.
 */
export async function createTaskWorktree({ baseDir, taskId, armId = "run" }) {
  const safeArm = String(armId).replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 32);
  const safeTask = String(taskId).replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 48);
  const tempRoot = await mkdtemp(join(tmpdir(), `cloving-wt-${safeArm}-${safeTask}-`));
  const workDir = join(tempRoot, "workspace");
  const isolatedHomeDir = join(tempRoot, "home");

  await mkdir(workDir, { recursive: true });
  await mkdir(join(isolatedHomeDir, "tmp"), { recursive: true });
  await cp(baseDir, workDir, { recursive: true });

  await runGit(["init", "-q", "-b", "main"], workDir, isolatedHomeDir);
  await runGit(["config", "user.name", "cloving-bench"], workDir, isolatedHomeDir);
  await runGit(["config", "user.email", "bench@cloving.local"], workDir, isolatedHomeDir);
  await runGit(["config", "commit.gpgsign", "false"], workDir, isolatedHomeDir);
  await runGit(["config", "core.autocrlf", "false"], workDir, isolatedHomeDir);
  await runGit(["config", "core.quotepath", "false"], workDir, isolatedHomeDir);
  await runGit(["add", "-A"], workDir, isolatedHomeDir);
  await runGit(["commit", "-q", "--no-gpg-sign", "-m", `base:${taskId}`], workDir, isolatedHomeDir);

  const { stdout: shaOut } = await runGit(["rev-parse", "HEAD"], workDir, isolatedHomeDir);
  const baseCommitSha = shaOut.trim();
  const baseHashes = await hashWorkspace(workDir);

  let cleanedUp = false;

  return {
    tempRoot,
    workDir,
    isolatedHomeDir,
    baseCommitSha,
    baseHashes,
    async inspectGitDiff() {
      return inspectWorktreeGitDiff(workDir, isolatedHomeDir);
    },
    async resetToBase() {
      await runGit(["reset", "--hard", "-q", "HEAD"], workDir, isolatedHomeDir);
      await runGit(["clean", "-fdxq"], workDir, isolatedHomeDir);
    },
    async cleanup() {
      if (cleanedUp) return;
      cleanedUp = true;
      await rm(tempRoot, { recursive: true, force: true });
    },
  };
}

/**
 * Inspects exact git working-tree changes relative to the pinned base commit HEAD,
 * including modified, deleted, and untracked files (excluding Python bytecode noise).
 */
export async function inspectWorktreeGitDiff(workDir, isolatedHomeDir) {
  const { stdout: statusOut } = await runGit(
    ["status", "--porcelain=v1", "-uall"],
    workDir,
    isolatedHomeDir,
  );
  const { stdout: numstatOut } = await runGit(
    ["diff", "--numstat", "HEAD"],
    workDir,
    isolatedHomeDir,
  );
  const { stdout: patchOut } = await runGit(
    ["diff", "--no-color", "HEAD"],
    workDir,
    isolatedHomeDir,
  );

  const ignoredPath = (p) =>
    p.split("/").some((seg) => seg === "__pycache__" || seg === ".pytest_cache" || seg === "node_modules") ||
    p.endsWith(".pyc") ||
    p.endsWith(".pyo");

  const modifiedPaths = [];
  const createdPaths = [];
  const deletedPaths = [];
  const statusEntries = [];

  for (const rawLine of statusOut.split(/\r?\n/)) {
    if (!rawLine) continue;
    const code = rawLine.slice(0, 2);
    const relPath = rawLine.slice(3).trim();
    if (!relPath || ignoredPath(relPath)) continue;
    statusEntries.push({ code, path: relPath });
    if (code === "??") {
      createdPaths.push(relPath);
    } else if (code.includes("D")) {
      deletedPaths.push(relPath);
    } else {
      modifiedPaths.push(relPath);
    }
  }

  let addedLines = 0;
  let deletedLines = 0;
  for (const line of numstatOut.split(/\r?\n/)) {
    if (!line) continue;
    const parts = line.split("\t");
    if (parts.length < 3) continue;
    const relPath = parts[2];
    if (ignoredPath(relPath)) continue;
    const add = parts[0] === "-" ? 0 : Number(parts[0]) || 0;
    const del = parts[1] === "-" ? 0 : Number(parts[1]) || 0;
    addedLines += add;
    deletedLines += del;
  }

  for (const created of createdPaths) {
    try {
      const text = await readFile(join(workDir, created), "utf8");
      if (text.length > 0) {
        addedLines += text.split(/\r?\n/).length;
      }
    } catch {
      // ignore unreadable untracked file
    }
  }

  const touchedPaths = [...new Set([...modifiedPaths, ...createdPaths, ...deletedPaths])].sort();
  modifiedPaths.sort();
  createdPaths.sort();
  deletedPaths.sort();

  return {
    touchedPaths,
    modifiedPaths,
    createdPaths,
    deletedPaths,
    addedLines,
    deletedLines,
    totalGitDiffLines: addedLines + deletedLines,
    statusEntries,
    patch: patchOut,
  };
}

/**
 * Verifies that a workspace contains zero holdout solution paths or holdout solution
 * content hashes (for tasks in the holdout split). Used both as a runtime guard
 * and in the self-test suite.
 */
export async function verifyHoldoutIsolation({ workDir, holdoutSolutionsDir, taskId }) {
  const realWork = await realpath(workDir);
  const realHoldout = await realpath(holdoutSolutionsDir);

  const relCheck = relative(realHoldout, realWork);
  if (relCheck === "" || (!relCheck.startsWith("..") && !relCheck.startsWith(sep))) {
    return { ok: false, reason: "workspace-inside-holdout-solutions" };
  }

  const wsFiles = await listWorkspaceFiles(workDir);
  for (const f of wsFiles) {
    if (f.includes("holdout-solutions")) {
      return { ok: false, reason: `holdout-path-leaked:${f}` };
    }
  }

  const taskSolDir = resolve(realHoldout, taskId);
  let solHashes = {};
  try {
    const entries = await readdir(taskSolDir);
    if (entries.length > 0) {
      solHashes = await hashWorkspace(taskSolDir);
    }
  } catch {
    return { ok: true, checkedFiles: wsFiles.length, solutionFilesChecked: 0 };
  }

  const wsHashes = await hashWorkspace(workDir);
  for (const [solPath, solHash] of Object.entries(solHashes)) {
    if (wsHashes[solPath] && wsHashes[solPath] === solHash) {
      return { ok: false, reason: `holdout-solution-hash-present-in-base-workspace:${solPath}` };
    }
  }

  return {
    ok: true,
    checkedFiles: wsFiles.length,
    solutionFilesChecked: Object.keys(solHashes).length,
  };
}
