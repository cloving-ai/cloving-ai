import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFile,
  readdir,
  readFile,
  stat,
  writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { clientCommand } from "../src/cli/runtime-directory.ts";
import { record } from "../src/protocol.ts";
import { applyLocalPreset } from "../tools/local-preset.ts";
import { localCommand, localCommandPrefix } from "../tools/template-command.ts";
import { copyTemplate } from "../tools/template-copy.ts";
import { templateRoot } from "../tools/template-files.ts";
import { workflowTestLoader } from "../tools/workflow-test-loader.ts";
import { privateSettingsPath } from "../src/cli/project-settings.ts";
import { withDoctor, type DoctorScene } from "./doctor-fixture.ts";
import { withFiles } from "./quality/files-fixture.ts";
import { testMilliseconds } from "./test-timing.ts";

await test("the local preset applies the nine first-run choices in code", () =>
  withFiles({}, async (directory) => {
    const folder = join(directory, "workflows");
    await copyTemplate({
      root: templateRoot(),
      name: "develop",
      id: "develop",
      folder,
      takenNames: new Set(),
      timeZone: "UTC",
    });
    await applyLocalPreset({ folder, id: "develop" });
    await assertWorkflow(folder);
    await assertDeclaration(folder);
    await assertChoices(folder);
    await assertCopiedTests(directory, folder);
  }));

await test("the local preset rejects a workflow that lost an expected line", () =>
  withFiles({}, async (directory) => {
    const folder = await copiedDevelop(directory);
    await writeFile(join(folder, "develop.ts"), "not the develop workflow\n");
    await assert.rejects(
      applyLocalPreset({ folder, id: "develop" }),
      /local-preset-mismatch/,
    );
  }));

await test("the local preset rejects a workflow that still names a removed step", () =>
  withFiles({}, async (directory) => {
    const folder = await copiedDevelop(directory);
    const path = join(folder, "develop.ts");
    await writeFile(path, `${await readFile(path, "utf8")}\npreparePull\n`);
    await assert.rejects(
      applyLocalPreset({ folder, id: "develop" }),
      /local-preset-mismatch/,
    );
  }));

await test("#820 the local preset rejects a workflow that has no develop feed to remove", () =>
  withFiles({}, async (directory) => {
    const folder = await copiedDevelop(directory);
    const path = join(folder, "develop.ts");
    const source = await readFile(path, "utf8");
    await writeFile(
      path,
      source.slice(0, source.indexOf("\nexport async function developFeed")),
    );
    await assert.rejects(
      applyLocalPreset({ folder, id: "develop" }),
      /local-preset-mismatch/,
    );
  }));

await test("the local preset rejects a declaration that has no workflow input", () =>
  withFiles({}, async (directory) => {
    const texts = [
      "[]\n",
      "{}\n",
      '{"workflow":{}}\n',
      '{"workflow":{"queue":{"feed":"developFeed"}}}\n',
    ];
    for (const [index, text] of texts.entries()) {
      const folder = await copiedDevelop(join(directory, String(index)));
      await writeFile(join(folder, "develop.declaration.json"), text);
      await assert.rejects(
        applyLocalPreset({ folder, id: "develop" }),
        /local-preset-mismatch/,
      );
    }
  }));

await test("a local command prefix names this program", () => {
  const packagePath = "/usr/local/lib/node_modules/cloving/tools";
  const oldPath = "/home/user/_npx-old/cloving/tools";
  assert.equal(
    localCommandPrefix({ packagePath, version: "9.9.9" }),
    "cloving",
  );
  assert.equal(
    localCommandPrefix({ packagePath: oldPath, version: "9.9.9" }),
    "cloving",
  );
  assert.equal(
    localCommand({
      prefix: "cloving",
      command: "start",
      repository: "/work/my repo",
    }),
    "cloving start --repository '/work/my repo'",
  );
});

await test("a printed start command puts the command before the repository", () => {
  const packagePath = "/home/user/.npm/_npx/abc/node_modules/cloving/tools";
  const printed = clientCommand({}, { packagePath, repository: "/work/repo" });
  const version = /cloving@(\S+)/.exec(printed)?.[1];
  assert.ok(version);
  const prefix = localCommandPrefix({ packagePath, version });
  assert.equal(`${prefix} --repository /work/repo`, printed);
  assert.equal(
    localCommand({ prefix, command: "start", repository: "/work/repo" }),
    `${prefix} start --repository /work/repo`,
  );
  assert.equal(
    localCommand({
      prefix: localCommandPrefix({
        packagePath,
        version: "9.9.9",
        runtimeDirectory: "/run dir",
      }),
      command: "start",
      repository: "/work/my repo",
    }),
    "CLOVING_RUNTIME_DIR='/run dir' npx cloving@9.9.9 start --repository '/work/my repo'",
  );
  assert.equal(
    localCommand({
      prefix: localCommandPrefix({ packagePath, version: "9.9.9" }),
      command: "start",
      repository: "/work/o'brien",
    }),
    "npx cloving@9.9.9 start --repository '/work/o'\\''brien'",
  );
  assert.equal(
    localCommand({
      prefix: localCommandPrefix({
        packagePath: "/usr/local/lib/node_modules/cloving/tools",
        version: "9.9.9",
        runtimeDirectory: "",
      }),
      command: "questions",
      repository: "/work/my repo",
    }),
    "cloving questions --repository '/work/my repo'",
  );
});

async function copiedDevelop(directory: string): Promise<string> {
  const folder = join(directory, "workflows");
  await copyTemplate({
    root: templateRoot(),
    name: "develop",
    id: "develop",
    folder,
    takenNames: new Set(),
    timeZone: "UTC",
  });
  return folder;
}

async function assertWorkflow(folder: string) {
  const workflow = await readFile(join(folder, "develop.ts"), "utf8");
  assert.match(workflow, /localRound as developRound/);
  assert.match(workflow, /promptInput\(request\)/);
  assert.doesNotMatch(
    workflow,
    /preparePull|ticketInput|blockTicket|labelTicket|developFeed|protectedEffect|\/feed-/,
  );
}

async function assertDeclaration(folder: string) {
  const parsed: unknown = JSON.parse(
    await readFile(join(folder, "develop.declaration.json"), "utf8"),
  );
  const declaration = record(parsed);
  const workflow = record(declaration?.["workflow"]);
  const input = record(workflow?.["input"]);
  assert.ok(declaration);
  assert.ok(workflow);
  assert.ok(input);
  assert.deepEqual(workflow["capabilities"], ["claude"]);
  assert.equal(workflow["queue"], undefined);
  assert.equal(workflow["effectLimit"], 87);
  assert.deepEqual(input["fields"], { prompt: { type: "string" } });
  assert.deepEqual(declaration["methods"], { claude: ["run-turn"] });
}

async function assertChoices(folder: string) {
  const scenarios = await readFile(
    join(folder, "develop/scenarios.ts"),
    "utf8",
  );
  for (const choice of [
    'input: "task-text"',
    'select: "person"',
    'verify: "none"',
    'accept: "person"',
    'merge: "local"',
    'partial: "person"',
    'recovery: "stop"',
    'lessons: "none"',
    'demo: "none"',
  ])
    assert.match(scenarios, new RegExp(choice));
  assert.match(
    await readFile(join(folder, "develop/recovery.ts"), "utf8"),
    /recovery = "stop"/,
  );
  assert.match(
    await readFile(join(folder, "develop/lessons.ts"), "utf8"),
    /lessons = "none"/,
  );
  const accept = await readFile(join(folder, "develop/accept.ts"), "utf8");
  assert.match(accept, /reviewByPerson\(\{ subject \}\)/);
  assert.doesNotMatch(accept, /greptile/);
}

async function assertCopiedTests(directory: string, folder: string) {
  const copied = await readFile(join(folder, "develop.test.ts"), "utf8");
  assert.match(copied, /prompt-input-required/);
  assert.doesNotMatch(copied, /flow-tests/);
  const output = runCopiedTests(directory, folder);
  assert.match(output, /hands off without GitHub/);
  assert.doesNotMatch(output, /not ok|✖/);
}

function runCopiedTests(directory: string, folder: string): string {
  try {
    return execFileSync(
      process.execPath,
      [
        "--experimental-strip-types",
        "--import",
        workflowTestLoader(),
        "--test",
        join(folder, "develop.test.ts"),
      ],
      {
        cwd: directory,
        encoding: "utf8",
        timeout: testMilliseconds(60000),
        env: { ...process.env, NODE_TEST_CONTEXT: undefined },
      },
    );
  } catch (error) {
    throw new Error(
      `${childOutput(error, "stdout")}\n${childOutput(error, "stderr")}`,
      { cause: error },
    );
  }
}

function childOutput(error: unknown, key: "stdout" | "stderr"): string {
  if (typeof error !== "object" || error === null || !(key in error)) return "";
  const value: unknown = Reflect.get(error, key);
  return typeof value === "string" ? value : "";
}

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
): Promise<{ status: number | null; stdout: string; stderr: string }> {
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
  const path = privateSettingsPath(scene.environment, scene.repository);
  const settings = record(JSON.parse(await readFile(path, "utf8")));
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
