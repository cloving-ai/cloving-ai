import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readdir, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { workTreeFix } from "../src/doctor-report.ts";
import { withDoctorWorkflow } from "./doctor-fixture.ts";

await test("CLV-391 run refuses before it creates a run when git cannot make a work tree", () =>
  withDoctorWorkflow(async (scene) => {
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
    const gitFolder = join(scene.repository, ".git");
    execFileSync("chmod", ["555", gitFolder]);
    const result = (() => {
      try {
        return spawnSync(
          process.execPath,
          [resolve("src/cli.ts"), "run", "develop", "--prompt", "Fix the bug"],
          { cwd: scene.repository, env: scene.environment, encoding: "utf8" },
        );
      } finally {
        execFileSync("chmod", ["755", gitFolder]);
      }
    })();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /^work-tree-not-available: fatal: /m);
    assert.match(result.stderr, /^Command ID: /m);
    assert.ok(
      result.stderr.includes(
        workTreeFix({
          gitFolder: join(await realpath(scene.repository), ".git"),
          client: "cloving",
        }),
      ),
      result.stderr,
    );
    const state = await readdir(join(scene.root, "state"), {
      recursive: true,
    });
    assert.deepEqual(
      state.filter((path) => path.includes("work-tree-checks/")),
      [],
    );
  }));
