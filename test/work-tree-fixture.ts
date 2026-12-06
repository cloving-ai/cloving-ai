import { execFileSync, spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { chmod, mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createProbeRunner,
  type ProbeRunner,
} from "../src/cli/probe-command.ts";
import { checkWorkTree } from "../src/cli/work-tree-check.ts";

export interface Place {
  readonly root: string;
  readonly repository: string;
  readonly state: string;
}

export const probe = createProbeRunner({
  spawn: (input) => spawn(input.executable, input.arguments, input.options),
  kill: (identifier, signal) => process.kill(identifier, signal),
});

export async function withRepository(
  body: (place: Place) => Promise<void>,
  options: { readonly commit: "made" | "none" } = { commit: "made" },
): Promise<void> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "cloving-tree-")));
  const repository = join(root, "repository");
  const state = join(root, "state");
  await mkdir(repository);
  const git = (parts: readonly string[]) =>
    execFileSync("git", ["-C", repository, ...parts], { stdio: "ignore" });
  git(["init", "--quiet", "--initial-branch", "main"]);
  git(["config", "user.name", "Cloving Test"]);
  git(["config", "user.email", "test@cloving.invalid"]);
  git(["config", "commit.gpgsign", "false"]);
  if (options.commit === "made")
    git(["commit", "--quiet", "--allow-empty", "-m", "Start"]);
  try {
    await body({ root, repository, state });
  } finally {
    await chmod(join(repository, ".git"), 0o755);
    await rm(root, { recursive: true, force: true });
  }
}

export function snapshot(place: Place) {
  const git = (parts: readonly string[]) =>
    execFileSync("git", ["-C", place.repository, ...parts], {
      encoding: "utf8",
    });
  return {
    branches: git(["branch", "--list", "--all"]),
    references: git(["for-each-ref"]),
    trees: git(["worktree", "list", "--porcelain"]),
    administration: existsSync(join(place.repository, ".git", "worktrees"))
      ? readdirSync(join(place.repository, ".git", "worktrees"))
      : [],
    state: existsSync(place.state) ? readdirSync(place.state) : null,
  };
}

export function check(place: Place, runner: ProbeRunner = probe) {
  return checkWorkTree({
    repository: place.repository,
    state: place.state,
    probe: runner,
    environment: process.env,
  });
}

export function failingAdd(message: string): ProbeRunner {
  return async (executable, options) =>
    options.arguments.includes("add")
      ? {
          exitCode: 128,
          stdout: "",
          stderr: `\nPreparing worktree (detached HEAD 1234567)\n${message}\nerror: second line\n`,
          reason: "exit-128",
        }
      : probe(executable, options);
}
