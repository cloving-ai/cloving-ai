import assert from "node:assert/strict";
import { chmod, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { workTreeFix } from "../src/cli/work-tree-check.ts";
import { treeFailureText, workTree } from "../src/daemon/work-tree.ts";
import { withRepository } from "./work-tree-fixture.ts";

function gitFailure(stderr: string): Error {
  return Object.assign(new Error("Command failed: git worktree add"), {
    stderr,
  });
}

await test("CLV-391 the work tree failure text adds the permission fix line after the first git error line when git cannot write", () =>
  withRepository(async (place) => {
    const fix = workTreeFix(join(place.repository, ".git"));
    for (const line of [
      "fatal: cannot lock ref 'refs/heads/cloving/task': Unable to create '.git/refs/heads/cloving/task.lock': Permission denied",
      "fatal: cannot lock ref 'refs/heads/cloving/task': unable to create directory for .git/refs/heads/cloving/task",
      "fatal: could not create directory of '.git/worktrees/task': Read-only file system",
      "fatal: could not create leading directories of '.git/worktrees/task/commondir': Operation not permitted",
    ])
      assert.equal(
        await treeFailureText(
          place.repository,
          gitFailure(
            `Preparing worktree (new branch 'cloving/task')\n${line}\n`,
          ),
        ),
        `${line}\n${fix}`,
      );
  }));

await test("CLV-391 the work tree failure text adds the fix line when a read-only .git stops git from making the first cloving branch", () =>
  withRepository(async (place) => {
    const folder = join(place.repository, ".git");
    const heads = join(folder, "refs", "heads");
    await chmod(heads, 0o555);
    await chmod(folder, 0o555);
    try {
      const failure: unknown = await workTree({
        repository: place.repository,
        worktrees: join(place.state, "worktrees"),
        target: "task",
        signal: new AbortController().signal,
      }).then(
        () => undefined,
        (error: unknown) => error,
      );
      const [line, fix, ...rest] = (
        await treeFailureText(place.repository, failure)
      ).split("\n");
      assert.match(
        String(line),
        /^fatal: cannot lock ref 'refs\/heads\/cloving\/task': unable to create directory for /,
      );
      assert.equal(fix, workTreeFix(folder));
      assert.deepEqual(rest, []);
    } finally {
      await chmod(heads, 0o755);
    }
  }));

await test("CLV-391 the work tree failure text keeps only the first git error line, with no permission fix, when the destination folder already exists", () =>
  withRepository(async (place) => {
    const line = `fatal: '${join(place.state, "worktrees", "task")}' already exists`;
    assert.equal(
      await treeFailureText(
        place.repository,
        gitFailure(`Preparing worktree (new branch 'cloving/task')\n${line}\n`),
      ),
      line,
    );
  }));

await test("CLV-391 the work tree failure text names the .git folder of the given path when git cannot write outside a repository", () =>
  withRepository(async (place) => {
    const line =
      "fatal: could not create directory of '.git/worktrees/task': Permission denied";
    assert.equal(
      await treeFailureText(place.root, gitFailure(`${line}\n`)),
      `${line}\n${workTreeFix(join(place.root, ".git"))}`,
    );
  }));

await test("CLV-391 the work tree failure text gives no .git fix line for a failure that does not come from git", () =>
  withRepository(async (place) => {
    await mkdir(place.state);
    await chmod(place.state, 0o555);
    try {
      const failure: unknown = await workTree({
        repository: place.repository,
        worktrees: join(place.state, "worktrees"),
        target: "task",
        signal: new AbortController().signal,
      }).then(
        () => undefined,
        (error: unknown) => error,
      );
      const text = await treeFailureText(place.repository, failure);
      assert.match(text, /^EACCES: permission denied/);
      assert.equal(text.includes("\n"), false, text);
    } finally {
      await chmod(place.state, 0o755);
    }
  }));
