import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { chmod, mkdir, readdir, utimes } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { createProbeRunner } from "../src/cli/probe-command.ts";
import { workTreeCheck } from "../src/cli/work-tree-check.ts";
import { treeFailureDetail, workTree } from "../src/daemon/work-tree.ts";
import { workTreeFix } from "../src/doctor-report.ts";
import { withFiles } from "./quality/files-fixture.ts";

const probe = createProbeRunner({
  spawn: (input) => spawn(input.executable, input.arguments, input.options),
  kill: (identifier, signal) => process.kill(identifier, signal),
});

function git(directory: string, ...parts: string[]): string {
  return execFileSync("git", ["-C", directory, ...parts], {
    encoding: "utf8",
  });
}

function committed(directory: string): string {
  const repository = join(directory, "repository");
  execFileSync("git", ["init", "--quiet", repository]);
  git(
    repository,
    "-c",
    "user.name=Check",
    "-c",
    "user.email=check@example.invalid",
    "commit",
    "--quiet",
    "--allow-empty",
    "--no-gpg-sign",
    "-m",
    "start",
  );
  return repository;
}

function snapshot(repository: string) {
  return {
    branches: git(repository, "branch", "--list", "--all"),
    references: git(repository, "for-each-ref"),
    trees: git(repository, "worktree", "list", "--porcelain"),
  };
}

async function folders(path: string): Promise<readonly string[]> {
  return await readdir(path).catch(() => []);
}

await test("CLV-391 the work tree check passes in a writable repository and leaves nothing behind", () =>
  withFiles({}, async (directory) => {
    const repository = committed(directory);
    const state = join(directory, "state");
    await mkdir(join(state, "worktrees"), { recursive: true });
    const before = snapshot(repository);
    const result = await workTreeCheck({
      repository,
      state,
      probe,
      environment: process.env,
      client: "cloving",
    });
    assert.deepEqual(result, { result: "ok" });
    assert.deepEqual(snapshot(repository), before);
    assert.deepEqual(await folders(join(state, "worktrees")), []);
    assert.deepEqual(await folders(join(state, "work-tree-checks")), []);
  }));

await test("CLV-391 the work tree check reports git's first error line and the fix when .git is read-only", () =>
  withFiles({}, async (directory) => {
    const repository = committed(directory);
    const state = join(directory, "state");
    await mkdir(join(state, "worktrees"), { recursive: true });
    const before = snapshot(repository);
    const gitFolder = join(repository, ".git");
    await chmod(gitFolder, 0o555);
    const result = await workTreeCheck({
      repository,
      state,
      probe,
      environment: process.env,
      client: "cloving",
    }).finally(() => chmod(gitFolder, 0o755));
    assert.ok(result.result === "fail");
    assert.match(result.reason, /^fatal: .+/);
    assert.doesNotMatch(result.reason, /\n/);
    assert.equal(result.fix, workTreeFix({ gitFolder, client: "cloving" }));
    assert.deepEqual(snapshot(repository), before);
    assert.deepEqual(await folders(join(state, "worktrees")), []);
    assert.deepEqual(await folders(join(state, "work-tree-checks")), []);
  }));

await test("CLV-391 the work tree check removes a stale check folder left by an interrupted check", () =>
  withFiles({}, async (directory) => {
    const repository = committed(directory);
    const state = join(directory, "state");
    const stale = join(state, "work-tree-checks", "interrupted");
    git(repository, "worktree", "add", "--detach", "--no-checkout", stale);
    const old = new Date(Date.now() - 3_600_000);
    await utimes(stale, old, old);
    const result = await workTreeCheck({
      repository,
      state,
      probe,
      environment: process.env,
      client: "cloving",
    });
    assert.deepEqual(result, { result: "ok" });
    assert.deepEqual(await folders(join(state, "work-tree-checks")), []);
    assert.doesNotMatch(
      git(repository, "worktree", "list", "--porcelain"),
      /interrupted/,
    );
  }));

await test("CLV-391 the work tree fix names the .git folder and the doctor command", () => {
  assert.equal(
    workTreeFix({ gitFolder: "/repository/.git", client: "cloving" }),
    "Git cannot write to this repository's .git folder, so Cloving cannot make a work tree. Allow writes to `.git` for this session (the folder `/repository/.git`), or run Cloving from a terminal that can write there, then run `cloving doctor`.",
  );
});

await test("CLV-391 a failed work tree keeps the reason code, git's first error line and the fix line", () =>
  withFiles({}, async (directory) => {
    const repository = committed(directory);
    const gitFolder = join(repository, ".git");
    await chmod(gitFolder, 0o555);
    const reason = await workTree({
      repository,
      worktrees: join(directory, "state", "worktrees"),
      target: "ticket-one",
      signal: AbortSignal.timeout(20_000),
    })
      .then(() => "created")
      .catch((error: unknown) => treeFailureDetail(error, repository))
      .finally(() => chmod(gitFolder, 0o755));
    assert.match(reason, /^work-tree-not-available: fatal: [^\n]+\. Git /);
    assert.ok(
      reason.endsWith(workTreeFix({ gitFolder, client: "cloving" })),
      reason,
    );
  }));

await test("CLV-391 a branch target with a missing work tree still reports branch-worktree-not-found", () =>
  withFiles({}, async (directory) => {
    const repository = committed(directory);
    const reason = await workTree({
      repository,
      worktrees: join(directory, "state", "worktrees"),
      target: "branch:missing",
      signal: AbortSignal.timeout(20_000),
    })
      .then(() => "created")
      .catch((error: unknown) => treeFailureDetail(error, repository));
    assert.equal(reason, "branch-worktree-not-found");
  }));
