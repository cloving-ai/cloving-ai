import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import type { ProbeRunner } from "../src/cli/probe-command.ts";
import { workTreeFix } from "../src/cli/work-tree-check.ts";
import {
  check,
  failingAdd,
  probe,
  snapshot,
  withRepository,
} from "./work-tree-fixture.ts";

await test("CLV-391 the work tree check skips, and does not throw, when it cannot write to the state folder", () =>
  withRepository(async (place) => {
    await mkdir(place.state);
    await chmod(place.state, 0o555);
    try {
      const result = await check(place);
      assert.equal(result.kind, "skipped");
      assert.equal(
        Reflect.get(result, "fix"),
        `Allow writes to the Cloving state folder \`${place.state}\`, then run \`cloving doctor\`.`,
      );
    } finally {
      await chmod(place.state, 0o755);
    }
  }));

await test("CLV-391 the work tree check does not prune other work trees when it cannot write to the state folder", () =>
  withRepository(async (place) => {
    const stale = join(place.root, "stale");
    execFileSync("git", [
      "-C",
      place.repository,
      "worktree",
      "add",
      "--quiet",
      "--detach",
      stale,
    ]);
    await rm(stale, { recursive: true, force: true });
    await mkdir(place.state);
    await chmod(place.state, 0o555);
    try {
      const before = snapshot(place);
      assert.equal((await check(place)).kind, "skipped");
      assert.deepEqual(snapshot(place), before);
    } finally {
      await chmod(place.state, 0o755);
    }
  }));

await test("CLV-391 the work tree check gives the git error, not the first commit fix, when git cannot read HEAD", () =>
  withRepository(async (place) => {
    const refusing: ProbeRunner = async (executable, options) =>
      options.arguments.includes("HEAD^{commit}")
        ? {
            exitCode: 128,
            stdout: "",
            stderr:
              "fatal: detected dubious ownership in repository at '/work/project'\nTo add an exception for this directory, call:\n",
            reason: "exit-128",
          }
        : probe(executable, options);
    assert.deepEqual(await check(place, refusing), {
      kind: "skipped",
      reason:
        "fatal: detected dubious ownership in repository at '/work/project'",
      fix: "Fix the git error so that `git rev-parse HEAD` works in this repository, then run `cloving doctor`.",
    });
  }));

await test("CLV-391 the work tree fix line resolves a relative .git folder from the repository, also with git older than 2.31 that prints --path-format back", () =>
  withRepository(async (place) => {
    const refused = failingAdd("fatal: could not lock config file");
    const older: ProbeRunner = async (executable, options) =>
      options.arguments.includes("--git-common-dir")
        ? {
            exitCode: 0,
            stdout: [
              ...options.arguments.filter((part) =>
                part.startsWith("--path-format"),
              ),
              ".git",
              "",
            ].join("\n"),
            stderr: "",
            reason: null,
          }
        : refused(executable, options);
    const result = await check(place, older);
    assert.equal(
      Reflect.get(result, "fix"),
      workTreeFix(join(place.repository, ".git")),
    );
  }));

await test("CLV-391 the work tree check skips a repository with no commit", () =>
  withRepository(
    async (place) => {
      const before = snapshot(place);
      assert.deepEqual(await check(place), {
        kind: "skipped",
        reason: "The repository has no commit",
        fix: "Make a first commit in this repository, for example `git commit --allow-empty -m Start`, then run `cloving doctor`.",
      });
      assert.deepEqual(snapshot(place), before);
    },
    { commit: "none" },
  ));
