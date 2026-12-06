import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { chmod, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { doctorReport } from "../src/cli/doctor.ts";
import { workTreeAddFix, workTreeFix } from "../src/cli/work-tree-check.ts";
import { failingAdd } from "./work-tree-fixture.ts";
import { check, withDoctorWorkflow } from "./doctor-fixture.ts";

function committed(repository: string): void {
  execFileSync("git", [
    "-C",
    repository,
    "-c",
    "user.name=Cloving Test",
    "-c",
    "user.email=test@cloving.invalid",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "--quiet",
    "--allow-empty",
    "-m",
    "Start",
  ]);
}

await test("CLV-391 doctor reports that git can make a work tree in a normal repository", () =>
  withDoctorWorkflow(async (scene) => {
    committed(scene.repository);
    const ready = check(await scene.report(), "work-tree");
    assert.equal(ready["result"], "ok");
    assert.equal(ready["required"], true);
  }));

await test("CLV-391 doctor skips the work tree check with a first commit fix in a repository with no commit", () =>
  withDoctorWorkflow(async (scene) => {
    const firstCommit =
      "Make a first commit in this repository, for example `git commit --allow-empty -m Start`, then run `cloving doctor`.";
    const skipped = check(await scene.report(), "work-tree");
    assert.equal(skipped["result"], "skip");
    assert.equal(skipped["detail"], "The repository has no commit");
    assert.equal(skipped["fix"], firstCommit);
    assert.equal(skipped["required"], false);
    const text = spawnSync(
      process.execPath,
      [resolve("src/cli.ts"), "doctor"],
      {
        cwd: scene.repository,
        env: scene.environment,
        encoding: "utf8",
      },
    );
    const line = text.stdout
      .split("\n")
      .find((item) => item.startsWith("skip  work-tree"));
    assert.equal(
      line,
      `skip  work-tree  The repository has no commit. ${firstCommit}`,
    );
  }));

await test("CLV-391 doctor skips the work tree check with a runtime fix when the runtime-directory check fails", () =>
  withDoctorWorkflow(async (scene) => {
    committed(scene.repository);
    const file = join(scene.root, "file-runtime");
    await writeFile(file, "");
    const skipped = check(
      await scene.report({ CLOVING_RUNTIME_DIR: file }),
      "work-tree",
    );
    assert.equal(skipped["result"], "skip");
    assert.equal(skipped["required"], false);
    assert.equal(skipped["detail"], "Runtime prerequisite unavailable");
    assert.equal(
      skipped["fix"],
      "Fix the `runtime-directory` check first, then run `cloving doctor`.",
    );
  }));

await test("CLV-391 doctor fails the work tree check with the git reason and the fix line when .git is not writable", () =>
  withDoctorWorkflow(async (scene) => {
    committed(scene.repository);
    const folder = realpathSync(join(scene.repository, ".git"));
    await chmod(folder, 0o555);
    try {
      const refused = check(await scene.report(), "work-tree");
      assert.equal(refused["result"], "fail");
      assert.equal(refused["required"], true);
      assert.match(String(refused["detail"]), /^(fatal|error): .+/);
      assert.equal(refused["fix"], workTreeFix(folder));
      const text = spawnSync(
        process.execPath,
        [resolve("src/cli.ts"), "doctor"],
        { cwd: scene.repository, env: scene.environment, encoding: "utf8" },
      );
      assert.equal(text.status, 1, text.stdout);
      const line = text.stdout
        .split("\n")
        .find((item) => item.startsWith("fail  work-tree"));
      assert.ok(
        line?.endsWith(`. ${workTreeFix(folder)} (required)`),
        text.stdout,
      );
    } finally {
      await chmod(folder, 0o755);
    }
  }));

await test("CLV-391 doctor outside a git repository skips the work tree check with a git-repository fix", () =>
  withDoctorWorkflow(async (scene) => {
    const report = await doctorReport({
      repository: undefined,
      environment: scene.environment,
      probe: failingAdd("fatal: denied"),
    });
    const skipped = report.checks.find((item) => item.code === "work-tree");
    assert.equal(skipped?.result, "skip");
    assert.equal(
      skipped.fix,
      "Fix the `git-repository` check first, then run `cloving doctor`.",
    );
  }));

await test("CLV-391 doctor removes the final period from the git reason of the work tree check", () =>
  withDoctorWorkflow(async (scene) => {
    committed(scene.repository);
    const report = await doctorReport({
      repository: scene.repository,
      environment: scene.environment,
      probe: failingAdd("fatal: Unable to create 'index.lock': File exists."),
    });
    const refused = report.checks.find((item) => item.code === "work-tree");
    assert.equal(refused?.result, "fail");
    assert.equal(
      refused.detail,
      "fatal: Unable to create 'index.lock': File exists",
    );
    assert.equal(refused.fix, workTreeAddFix);
  }));

await test("CLV-391 the README gives the .git fix for a git permission failure and another fix for another git error", () => {
  const readme = readFileSync(
    join(import.meta.dirname, "../README.md"),
    "utf8",
  );
  const paragraph =
    readme
      .split("\n\n")
      .find((part) => part.includes("`work-tree-not-available`")) ?? "";
  assert.match(paragraph, /mounts `\.git` read-only/);
  assert.match(paragraph, /When git reports a permission failure/);
  assert.match(paragraph, /allow writes to `\.git`/);
  assert.match(paragraph, /so that `git worktree add` works/);
});
