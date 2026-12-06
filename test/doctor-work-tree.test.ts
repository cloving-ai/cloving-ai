import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, readdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { workTreeFix } from "../src/doctor-report.ts";
import { check, withDoctor, type DoctorScene } from "./doctor-fixture.ts";

function committed(scene: DoctorScene): void {
  execFileSync("git", [
    "-C",
    scene.repository,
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
  ]);
}

function trees(scene: DoctorScene): string {
  return execFileSync(
    "git",
    ["-C", scene.repository, "worktree", "list", "--porcelain"],
    { encoding: "utf8" },
  );
}

await test("CLV-391 doctor --json passes a required work-tree check in a writable repository", () =>
  withDoctor(async (scene) => {
    committed(scene);
    const before = trees(scene);
    const report = await scene.report();
    const found = check(report, "work-tree");
    assert.equal(found["result"], "ok", JSON.stringify(found));
    assert.equal(found["required"], true);
    assert.equal(trees(scene), before);
  }));

await test("CLV-391 doctor fails the work-tree check with git's reason and the fix when .git is read-only", () =>
  withDoctor(async (scene) => {
    committed(scene);
    const before = trees(scene);
    const gitFolder = join(scene.repository, ".git");
    await chmod(gitFolder, 0o555);
    const report = await scene.report().finally(() => chmod(gitFolder, 0o755));
    const found = check(report, "work-tree");
    assert.equal(report.status, 1);
    assert.equal(found["result"], "fail");
    assert.equal(found["required"], true);
    assert.match(String(found["detail"]), /fatal: /);
    assert.equal(
      found["fix"],
      workTreeFix({
        gitFolder: join(await realpath(scene.repository), ".git"),
        client: "cloving",
      }),
    );
    assert.equal(trees(scene), before);
    const states = await readdir(join(scene.root, "state"), {
      recursive: true,
    });
    assert.deepEqual(
      states.filter((path) => path.includes("work-tree-checks/")),
      [],
    );
  }));

await test("CLV-391 doctor skips the work-tree check without requiring it before the first commit", () =>
  withDoctor(async (scene) => {
    const found = check(await scene.report(), "work-tree");
    assert.equal(found["result"], "skip");
    assert.equal(found["required"], false);
  }));
