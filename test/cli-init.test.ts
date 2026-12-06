import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmod, mkdir, readFile, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { workTreeFix } from "../src/doctor-report.ts";
import { withDoctor, type DoctorScene } from "./doctor-fixture.ts";

await test("CLV-209 init starts a file harness in the repository root and returns its exit status", () =>
  withDoctor(async (scene) => {
    const harness = await scene.program(
      "fake",
      `if (process.argv[2] === "--version") console.log("1.0.0");
else {
  const { writeFileSync } = await import("node:fs");
  writeFileSync("started.json", JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(2) }));
  process.exit(7);
}`,
    );
    const directory = join(scene.repository, "nested");
    await mkdir(directory);
    const result = spawnSync(
      process.execPath,
      [resolve("src/cli.ts"), "init", "--harness", harness],
      { cwd: directory, env: scene.environment, encoding: "utf8" },
    );
    assert.equal(result.status, 7, result.stderr);
    assert.deepEqual(
      JSON.parse(
        await readFile(join(scene.repository, "started.json"), "utf8"),
      ),
      { cwd: scene.repository, args: ["run `cloving init-prompt`"] },
    );
    assert.equal(result.stderr, "");
  }));

async function localInit(scene: DoctorScene) {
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
  const harness = await scene.program(
    "claude",
    'if (process.argv[2] === "--version") console.log("1.0.0 (Claude Code)"); else process.exit(7);',
  );
  return () =>
    spawnSync(
      process.execPath,
      [resolve("src/cli.ts"), "init", "--local", "--harness", harness],
      { cwd: scene.repository, env: scene.environment, encoding: "utf8" },
    );
}

await test("CLV-391 init --local writes the workflow, warns with the fix line and exits 0 when git cannot make a work tree", () =>
  withDoctor(async (scene) => {
    const initialized = await localInit(scene);
    const gitFolder = join(scene.repository, ".git");
    await chmod(gitFolder, 0o555);
    const result = (() => {
      try {
        return initialized();
      } finally {
        execFileSync("chmod", ["755", gitFolder]);
      }
    })();
    assert.equal(result.status, 0, result.stderr);
    await readFile(join(scene.repository, ".cloving/workflows/develop.ts"));
    assert.match(result.stderr, /warning: work-tree-not-available: fatal: /);
    assert.ok(
      result.stderr.includes(
        workTreeFix({
          gitFolder: join(await realpath(scene.repository), ".git"),
          client: "cloving",
        }),
      ),
      result.stderr,
    );
  }));

await test("CLV-391 init --local prints no work tree warning when git can make a work tree", () =>
  withDoctor(async (scene) => {
    const result = (await localInit(scene))();
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stderr, /work-tree-not-available/);
  }));
