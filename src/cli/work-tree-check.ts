import { randomUUID } from "node:crypto";
import { mkdir, readdir, realpath, rm, rmdir } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import type { ProbeOutput, ProbeRunner } from "./probe-command.ts";

const folderPrefix = "work-tree-check-";
const gitMilliseconds = 30_000;
const runningFolders = new Set<string>();

export interface WorkTreeSource {
  readonly repository: string;
  readonly probe: ProbeRunner;
  readonly environment: Readonly<NodeJS.ProcessEnv>;
}

interface WorkTreeCheckRequest extends WorkTreeSource {
  readonly state: string;
}

export type WorkTreeCheck =
  | { readonly kind: "ready" }
  | { readonly kind: "refused"; readonly reason: string; readonly fix: string }
  | { readonly kind: "skipped"; readonly reason: string; readonly fix: string };

const firstCommitFix =
  "Make a first commit in this repository, for example `git commit --allow-empty -m Start`, then run `cloving doctor`.";

const headFailureFix =
  "Fix the git error so that `git rev-parse HEAD` works in this repository, then run `cloving doctor`.";

export const permissionFailure =
  /permission denied|read-only file system|operation not permitted|unable to create directory for/i;

export const workTreeAddFix =
  "Fix the git error so that `git worktree add` works in this repository, then run `cloving doctor`.";

function stateFolderFix(state: string): string {
  return `Allow writes to the Cloving state folder \`${state}\`, then run \`cloving doctor\`.`;
}

export function workTreeFix(gitFolder: string): string {
  return `Git cannot write to this repository's .git folder, so Cloving cannot make a work tree. Allow writes to \`.git\` for this session (the folder \`${gitFolder}\`), or run Cloving from a terminal that can write there, then run \`cloving doctor\`.`;
}

export function gitErrorLine(output: {
  readonly stderr?: string;
  readonly message?: string;
}): string {
  const lines = `${output.stderr ?? ""}\n${output.message ?? ""}`
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const failure = lines.find((line) => /^(fatal|error):/.test(line));
  return failure ?? lines[0] ?? "git failed with no message";
}

function gitCall(request: WorkTreeCheckRequest) {
  return (parts: readonly string[]): Promise<ProbeOutput> =>
    request.probe("git", {
      arguments: ["-c", "core.hooksPath=/dev/null", ...parts],
      directory: request.repository,
      env: { ...request.environment, LC_ALL: "C" },
      milliseconds: gitMilliseconds,
    });
}

export function gitFolderPath(repository: string, common: string): string {
  return resolve(repository, common.trim() || ".git");
}

async function gitFolder(request: WorkTreeSource): Promise<string> {
  const output = await request.probe("git", {
    arguments: ["rev-parse", "--git-common-dir"],
    directory: request.repository,
    env: { ...request.environment, LC_ALL: "C" },
    milliseconds: gitMilliseconds,
  });
  return gitFolderPath(
    request.repository,
    output.reason === null ? output.stdout : "",
  );
}

function processAlive(identifier: number): boolean {
  try {
    process.kill(identifier, 0);
    return true;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
}

function abandoned(name: string): boolean {
  if (!name.startsWith(folderPrefix) || runningFolders.has(name)) return false;
  const identifier = Number(name.slice(folderPrefix.length).split("-")[0]);
  if (!Number.isSafeInteger(identifier) || identifier < 1) return false;
  return identifier === process.pid || !processAlive(identifier);
}

async function listed(
  git: ReturnType<typeof gitCall>,
  tree: string,
): Promise<boolean> {
  const trees = await git(["worktree", "list", "--porcelain"]);
  if (trees.reason !== null) return true;
  return trees.stdout.split("\n").includes(`worktree ${tree}`);
}

async function removeCheckFolder(
  git: ReturnType<typeof gitCall>,
  folder: string,
): Promise<void> {
  const tree = join(await realpath(folder), "tree");
  await git(["worktree", "remove", "--force", "--force", tree]);
  if (await listed(git, tree)) return;
  await rm(folder, { recursive: true, force: true });
}

async function sweep(
  git: ReturnType<typeof gitCall>,
  state: string,
): Promise<void> {
  const names = await readdir(state).catch(() => []);
  for (const name of names.filter(abandoned))
    await removeCheckFolder(git, join(state, name)).catch(() => undefined);
}

function folderError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

function stateSkipped(state: string, error: Error): WorkTreeCheck {
  return { kind: "skipped", reason: error.message, fix: stateFolderFix(state) };
}

async function removeCreated(
  state: string,
  created: string | undefined,
): Promise<void> {
  if (created === undefined) return;
  const depth = relative(created, state).split("/").filter(Boolean).length;
  let folder = state;
  for (let level = 0; level <= depth; level += 1) {
    await rmdir(folder).catch(() => undefined);
    folder = dirname(folder);
  }
}

async function attempted(
  request: WorkTreeCheckRequest,
  folder: string,
): Promise<WorkTreeCheck> {
  const git = gitCall(request);
  const tree = join(folder, "tree");
  try {
    const added = await git([
      "worktree",
      "add",
      "--detach",
      "--no-checkout",
      tree,
    ]);
    if (added.reason === null) return { kind: "ready" };
    const reason = gitErrorLine({
      stderr: added.stderr ?? "",
      message: added.reason,
    }).replace(/\.$/, "");
    if (!permissionFailure.test(reason))
      return { kind: "refused", reason, fix: workTreeAddFix };
    return {
      kind: "refused",
      reason,
      fix: workTreeFix(await gitFolder(request)),
    };
  } finally {
    await removeCheckFolder(git, folder);
  }
}

async function checkedInFolder(
  request: WorkTreeCheckRequest,
): Promise<WorkTreeCheck> {
  const name = `${folderPrefix}${String(process.pid)}-${randomUUID()}`;
  runningFolders.add(name);
  try {
    const folder = join(request.state, name);
    const made = await mkdir(folder).catch(folderError);
    if (made instanceof Error) return stateSkipped(request.state, made);
    return await attempted(request, folder);
  } finally {
    runningFolders.delete(name);
  }
}

export async function checkWorkTree(
  request: WorkTreeCheckRequest,
): Promise<WorkTreeCheck> {
  const git = gitCall(request);
  const head = await git(["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
  if (head.exitCode === 1 && (head.stderr ?? "").trim() === "")
    return {
      kind: "skipped",
      reason: "The repository has no commit",
      fix: firstCommitFix,
    };
  if (head.reason !== null)
    return {
      kind: "skipped",
      reason: gitErrorLine({ stderr: head.stderr ?? "", message: head.reason }),
      fix: headFailureFix,
    };
  const created = await mkdir(request.state, { recursive: true }).catch(
    folderError,
  );
  if (created instanceof Error) return stateSkipped(request.state, created);
  try {
    await sweep(git, request.state);
    return await checkedInFolder(request);
  } finally {
    await removeCreated(request.state, created);
  }
}

export async function workTreeRefusal(
  source: WorkTreeSource | undefined,
  place: { readonly state: string },
): Promise<{ readonly code: string; readonly detail: string } | undefined> {
  if (source === undefined) return undefined;
  const checked = await checkWorkTree({ ...source, ...place });
  if (checked.kind !== "refused") return undefined;
  return {
    code: "work-tree-not-available",
    detail: `${checked.reason}. ${checked.fix}`,
  };
}
