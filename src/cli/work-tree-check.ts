import { randomUUID } from "node:crypto";
import { mkdir, readdir, rm, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { workTreeFix } from "../doctor-report.ts";
import type { ProbeRunner } from "./probe-command.ts";
import { clientProgram, runtimeDirectory } from "./runtime-directory.ts";

const staleMilliseconds = 600_000;
const checkMilliseconds = 30_000;

export interface WorkTreeCheckRequest {
  readonly repository: string;
  readonly state: string;
  readonly probe: ProbeRunner;
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  readonly client: string;
}

export type WorkTreeCheck =
  | { readonly result: "ok" }
  | { readonly result: "skip"; readonly reason: string }
  | { readonly result: "fail"; readonly reason: string; readonly fix: string };

export async function workTreeCheck(
  request: WorkTreeCheckRequest,
): Promise<WorkTreeCheck> {
  const git = gitRunner(request);
  const head = await git(["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
  if (head.reason !== null)
    return { result: "skip", reason: "The repository has no commit yet" };
  const folder = join(request.state, "work-tree-checks");
  await removeStale(folder, git);
  const path = join(folder, randomUUID());
  try {
    await mkdir(folder, { recursive: true });
    const added = await git([
      "worktree",
      "add",
      "--detach",
      "--no-checkout",
      path,
      "HEAD",
    ]);
    if (added.reason === null) return { result: "ok" };
    return {
      result: "fail",
      reason: errorLine(added.stderr ?? "") ?? added.reason,
      fix: workTreeFix({
        gitFolder: await gitFolder(request.repository, git),
        client: request.client,
      }),
    };
  } finally {
    await removeTree(path, git);
    await git(["worktree", "prune"]);
  }
}

export async function workTreeRefusal(
  request: Omit<WorkTreeCheckRequest, "state" | "client">,
): Promise<string | undefined> {
  const runtime = runtimeDirectory(request.environment, request.repository);
  if (runtime === undefined) return undefined;
  const checked = await workTreeCheck({
    ...request,
    state: dirname(runtime),
    client: clientProgram(),
  });
  if (checked.result !== "fail") return undefined;
  return `${checked.reason}. ${checked.fix}`;
}

type GitRunner = (
  parts: readonly string[],
) => ReturnType<WorkTreeCheckRequest["probe"]>;

function gitRunner(request: WorkTreeCheckRequest): GitRunner {
  return (parts) =>
    request.probe("git", {
      arguments: parts,
      env: request.environment,
      directory: request.repository,
      milliseconds: checkMilliseconds,
    });
}

async function removeTree(path: string, git: GitRunner): Promise<void> {
  await git(["worktree", "remove", "--force", path]);
  await rm(path, { recursive: true, force: true });
}

async function removeStale(folder: string, git: GitRunner): Promise<void> {
  const entries = await readdir(folder).catch(() => []);
  const limit = Date.now() - staleMilliseconds;
  for (const entry of entries) {
    const path = join(folder, entry);
    const changed = await stat(path).catch(() => undefined);
    if (changed !== undefined && changed.mtimeMs < limit)
      await removeTree(path, git);
  }
  if (entries.length > 0) await git(["worktree", "prune"]);
}

async function gitFolder(repository: string, git: GitRunner): Promise<string> {
  const common = await git(["rev-parse", "--git-common-dir"]);
  const path = firstLine(common.stdout);
  if (common.reason !== null || path === undefined)
    return join(repository, ".git");
  return isAbsolute(path) ? path : resolve(repository, path);
}

function nonEmptyLines(text: string): readonly string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

function firstLine(text: string): string | undefined {
  return nonEmptyLines(text)[0];
}

export function errorLine(text: string): string | undefined {
  const lines = nonEmptyLines(text);
  return lines.find((line) => /^(fatal|error):/.test(line)) ?? lines[0];
}
