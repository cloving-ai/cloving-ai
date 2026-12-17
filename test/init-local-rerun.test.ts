import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFile, readdir, readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { privateSettingsPath } from "../src/cli/project-settings.ts";
import { record } from "../src/protocol.ts";
import { withDoctor, type DoctorScene } from "./doctor-fixture.ts";

function agentProgram(agent: string): string {
  const version =
    agent === "codex" ? "codex-cli 0.100.0" : "1.0.0 (Claude Code)";
  return `if (process.argv[2] === "--version") console.log("${version}");
else process.exit(7);`;
}

function assertNextCommands(stdout: string, repository: string) {
  for (const command of [
    `cloving start --repository ${repository}`,
    `cloving run develop --prompt "Add a test for the date parser" --repository ${repository}`,
    `cloving questions --repository ${repository}`,
    `cloving init --factory --repository ${repository}`,
  ])
    assert.ok(stdout.includes(command), command);
}

async function snapshot(folder: string): Promise<readonly string[]> {
  const names = (await readdir(folder, { recursive: true })).sort();
  return Promise.all(
    names.map(async (name) => {
      const path = join(folder, name);
      const entry = await stat(path);
      return entry.isFile()
        ? `${name}:${createHash("sha256")
            .update(await readFile(path))
            .digest("hex")}`
        : `${name}/`;
    }),
  );
}

async function localScene(
  scene: DoctorScene,
  agent: string,
): Promise<{
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}> {
  const harness = await scene.program(agent, agentProgram(agent));
  return spawnSync(
    process.execPath,
    [resolve("src/cli.ts"), "init", "--local", "--harness", harness],
    {
      cwd: scene.repository,
      env: scene.environment,
      encoding: "utf8",
      input: "",
    },
  );
}

async function savedAgent(scene: DoctorScene): Promise<unknown> {
  const settings = record(
    JSON.parse(
      await readFile(
        privateSettingsPath(scene.environment, scene.repository),
        "utf8",
      ),
    ),
  );
  return record(settings?.["harness"])?.["name"];
}

await test("CLV-386 a second init --local keeps the local develop workflow and prints the next commands", () =>
  withDoctor(async (scene) => {
    const first = await localScene(scene, "claude");
    assert.equal(first.status, 0, first.stderr);
    const workflows = join(scene.repository, ".cloving/workflows");
    const before = await snapshot(workflows);
    const second = await localScene(scene, "claude");
    assert.equal(second.status, 0, second.stderr);
    assert.deepEqual(await snapshot(workflows), before);
    assert.match(
      second.stdout,
      /^The develop workflow already exists and was not changed\.\n/,
    );
    assert.doesNotMatch(second.stdout, /Copied develop/);
    assert.equal(
      second.stdout.slice(second.stdout.indexOf("Next:")),
      first.stdout.slice(first.stdout.indexOf("Next:")),
    );
    assertNextCommands(second.stdout, scene.repository);
    assert.equal(await savedAgent(scene), "claude");
  }));

await test("CLV-386 a second init --local with another agent saves the new agent", () =>
  withDoctor(async (scene) => {
    assert.equal((await localScene(scene, "claude")).status, 0);
    const workflows = join(scene.repository, ".cloving/workflows");
    const before = await snapshot(workflows);
    const second = await localScene(scene, "codex");
    assert.equal(second.status, 0, second.stderr);
    assert.deepEqual(await snapshot(workflows), before);
    assert.equal(await savedAgent(scene), "codex");
  }));

await test("CLV-386 a second init --local keeps an edit of develop.ts", () =>
  withDoctor(async (scene) => {
    assert.equal((await localScene(scene, "claude")).status, 0);
    const source = join(scene.repository, ".cloving/workflows/develop.ts");
    await appendFile(source, "\n// edited by the user\n");
    const workflows = join(scene.repository, ".cloving/workflows");
    const before = await snapshot(workflows);
    const second = await localScene(scene, "claude");
    assert.equal(second.status, 0, second.stderr);
    assert.deepEqual(await snapshot(workflows), before);
    assert.match(await readFile(source, "utf8"), /edited by the user/);
    assertNextCommands(second.stdout, scene.repository);
  }));

await test("CLV-386 init --local refuses a develop workflow that is not the local copy", () =>
  withDoctor(async (scene) => {
    const copied = spawnSync(
      process.execPath,
      [resolve("src/cli.ts"), "templates", "copy", "develop"],
      { cwd: scene.repository, env: scene.environment, encoding: "utf8" },
    );
    assert.equal(copied.status, 0, copied.stderr);
    const before = await snapshot(scene.repository);
    const result = await localScene(scene, "claude");
    assert.notEqual(result.status, 0);
    assert.equal(
      result.stderr,
      "workflow-exists: .cloving/workflows/develop.declaration.json\nFix: keep this workflow and change only the agent: cloving config set harness.name <name> --private. Or move the develop files in .cloving/workflows away, then run: npx cloving init --local\n",
    );
    assert.deepEqual(await snapshot(scene.repository), before);
    await assert.rejects(
      readFile(privateSettingsPath(scene.environment, scene.repository)),
    );
  }));
