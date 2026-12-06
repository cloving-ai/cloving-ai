import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import type { ProbeRunner } from "../src/cli/probe-command.ts";
import {
  gitErrorLine,
  gitFolderPath,
  workTreeAddFix,
  workTreeFix,
  workTreeRefusal,
} from "../src/cli/work-tree-check.ts";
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
    const refused = failingAdd(
      "fatal: could not lock config file: Permission denied",
    );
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

await test("CLV-391 the work tree check skips with the state folder fix when it cannot make the state folder", () =>
  withRepository(async (place) => {
    const blocker = join(place.root, "blocker");
    await writeFile(blocker, "");
    const state = join(blocker, "state");
    const result = await check({ ...place, state });
    assert.equal(result.kind, "skipped");
    assert.match(result.reason, /ENOTDIR/);
    assert.equal(
      result.fix,
      `Allow writes to the Cloving state folder \`${state}\`, then run \`cloving doctor\`.`,
    );
  }));

await test("CLV-391 the work tree check gives the git reason when git fails with no error text", () =>
  withRepository(async (place) => {
    const silent: ProbeRunner = async (executable, options) =>
      options.arguments.includes("add")
        ? { exitCode: 128, stdout: "", reason: "exit-128" }
        : probe(executable, options);
    assert.deepEqual(await check(place, silent), {
      kind: "refused",
      reason: "exit-128",
      fix: workTreeAddFix,
    });
  }));

await test("CLV-391 the work tree check skips a repository with no commit also when git gives no error text", () =>
  withRepository(async (place) => {
    const silent: ProbeRunner = async (executable, options) =>
      options.arguments.includes("HEAD^{commit}")
        ? { exitCode: 1, stdout: "", reason: "exit-1" }
        : probe(executable, options);
    assert.equal(
      Reflect.get(await check(place, silent), "reason"),
      "The repository has no commit",
    );
  }));

await test("CLV-391 the work tree fix line names the .git folder of the repository when git cannot find its .git folder", () =>
  withRepository(async (place) => {
    const refused = failingAdd(
      "fatal: could not lock config file: Permission denied",
    );
    const lost: ProbeRunner = async (executable, options) =>
      options.arguments.includes("--git-common-dir")
        ? {
            exitCode: 128,
            stdout: "",
            stderr: "fatal: not a git repository",
            reason: "exit-128",
          }
        : refused(executable, options);
    assert.equal(
      Reflect.get(await check(place, lost), "fix"),
      workTreeFix(join(place.repository, ".git")),
    );
  }));

await test("CLV-391 the work tree check keeps folders in the state folder that do not name a process", () =>
  withRepository(async (place) => {
    const kept = ["work-tree-check-0-1", "work-tree-check-name-1"];
    for (const name of kept)
      await mkdir(join(place.state, name), { recursive: true });
    assert.equal((await check(place)).kind, "ready");
    assert.deepEqual((await readdir(place.state)).sort(), kept);
  }));

await test("CLV-391 the work tree check keeps the folder of a check whose process is alive, also when it may not signal that process", () =>
  withRepository(async (place) => {
    const kept = "work-tree-check-1-other";
    await mkdir(join(place.state, kept), { recursive: true });
    assert.equal((await check(place)).kind, "ready");
    assert.deepEqual(await readdir(place.state), [kept]);
  }));

await test("CLV-391 the work tree check keeps a new state folder when another file arrives in it during the check", () =>
  withRepository(async (place) => {
    const crowded: ProbeRunner = async (executable, options) => {
      if (options.arguments.includes("add"))
        await writeFile(join(place.state, "other"), "");
      return probe(executable, options);
    };
    assert.equal((await check(place, crowded)).kind, "ready");
    assert.deepEqual(await readdir(place.state), ["other"]);
  }));

await test("CLV-391 cloving run gets no refusal when there is no work tree source or when the work tree check passes", () =>
  withRepository(async (place) => {
    assert.equal(
      await workTreeRefusal(undefined, { state: place.state }),
      undefined,
    );
    assert.equal(
      await workTreeRefusal(
        {
          repository: place.repository,
          probe,
          environment: process.env,
        },
        { state: place.state },
      ),
      undefined,
    );
  }));

await test("CLV-391 the git error line uses the first line when there is no fatal or error line, and a fixed text when git prints nothing", () => {
  assert.equal(gitErrorLine({ message: "exit-128" }), "exit-128");
  assert.equal(
    gitErrorLine({ stderr: "warning: low disk\n" }),
    "warning: low disk",
  );
  assert.equal(gitErrorLine({}), "git failed with no message");
});

await test("CLV-391 the .git folder path is the repository .git folder when git prints no folder", () => {
  assert.equal(gitFolderPath("/work/project", "\n"), "/work/project/.git");
});
