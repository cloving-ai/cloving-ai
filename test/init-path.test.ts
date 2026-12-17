import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { createHash } from "node:crypto";
import {
  chmod,
  mkdir,
  readdir,
  readFile,
  stat,
  writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { test } from "node:test";
import {
  chooseInitPath,
  initCommand,
  localWorkerTurn,
} from "../src/cli/init-command.ts";
import { main } from "../src/cli/main.ts";
import { privateSettingsPath } from "../src/cli/project-settings.ts";
import { record } from "../src/protocol.ts";
import { workTreeFix } from "../src/cli/work-tree-check.ts";
import { withProject } from "./cli-fixture.ts";
import { withDoctor, type DoctorScene } from "./doctor-fixture.ts";

function assertNextCommands(stdout: string, repository: string) {
  for (const command of [
    `cloving start --repository ${repository}`,
    `cloving run develop --prompt "Add a test for the date parser" --repository ${repository}`,
    `cloving questions --repository ${repository}`,
    `cloving init --factory --repository ${repository}`,
  ])
    assert.ok(stdout.includes(command), command);
}

await test("the init path question selects a local task or a factory", async () => {
  assert.equal(
    await chooseInitPath({ question: () => Promise.resolve("1") }),
    "local",
  );
  assert.equal(
    await chooseInitPath({ question: () => Promise.resolve(" 2 ") }),
    "factory",
  );
  await assert.rejects(
    chooseInitPath({ question: () => Promise.resolve("9") }),
    /path-not-selected/,
  );
});

await test("init --local applies the preset and does not start the agent", () =>
  withDoctor(async (scene) => {
    const harness = await scene.program(
      "claude",
      `if (process.argv[2] === "--version") console.log("1.0.0 (Claude Code)");
else {
  const { writeFileSync } = await import("node:fs");
  writeFileSync("started.json", "started");
  process.exit(7);
}`,
    );
    const result = spawnSync(
      process.execPath,
      [resolve("src/cli.ts"), "init", "--local", "--harness", harness],
      { cwd: scene.repository, env: scene.environment, encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /recovery stop/);
    assert.match(result.stdout, /lessons none/);
    assert.match(result.stdout, /demo none/);
    assertNextCommands(result.stdout, scene.repository);
    await assert.rejects(readFile(join(scene.repository, "started.json")));
    const workflow = await readFile(
      join(scene.repository, ".cloving/workflows/develop.ts"),
      "utf8",
    );
    assert.match(workflow, /localRound as developRound/);
    assert.doesNotMatch(workflow, /preparePull/);
    const settings = record(
      JSON.parse(
        await readFile(
          privateSettingsPath(scene.environment, scene.repository),
          "utf8",
        ),
      ),
    );
    const saved = record(settings?.["harness"]);
    assert.ok(saved);
    assert.equal(saved["name"], "claude");
    assert.equal(saved["turn"], undefined);
  }));

await test("init --local refuses a custom agent that has no one-shot command", () =>
  withDoctor(async (scene) => {
    const harness = await scene.program("amp", 'console.log("1.0.0")');
    const result = spawnSync(
      process.execPath,
      [resolve("src/cli.ts"), "init", "--local", "--harness", harness],
      { cwd: scene.repository, env: scene.environment, encoding: "utf8" },
    );
    assert.equal(result.status, 2);
    assert.match(result.stderr, /harness-no-worker: amp/);
    await assert.rejects(
      readFile(join(scene.repository, ".cloving/workflows/develop.ts")),
    );
    await assert.rejects(
      readFile(privateSettingsPath(scene.environment, scene.repository)),
    );
  }));

await test("init --local stores a one-shot command for a custom agent", () =>
  withDoctor(async (scene) => {
    const harness = await scene.program("amp", 'console.log("1.0.0")');
    const status = await initCommand({
      repository: scene.repository,
      environment: scene.environment,
      probe: () =>
        Promise.resolve({
          stdout: "1.0.0\n",
          stderr: "",
          reason: null,
          exitCode: 0,
        }),
      harness,
      path: "local",
      askTurn: () => Promise.resolve('["amp","{prompt}"]'),
      applyLocal: () => Promise.resolve(0),
      start: () => Promise.resolve(0),
    });
    assert.equal(status, 0);
    const settings = record(
      JSON.parse(
        await readFile(
          privateSettingsPath(scene.environment, scene.repository),
          "utf8",
        ),
      ),
    );
    const saved = record(settings?.["harness"]);
    assert.ok(saved);
    assert.deepEqual(saved["turn"], ["amp", "{prompt}"]);
  }));

await test("a custom agent one-shot command must be a JSON list", async () => {
  assert.deepEqual(
    await localWorkerTurn({
      name: "amp",
      question: () => Promise.resolve(' ["amp","{prompt}"] '),
    }),
    ["amp", "{prompt}"],
  );
  await assert.rejects(
    localWorkerTurn({ name: "amp", question: () => Promise.resolve("nope") }),
    /harness-no-worker: amp/,
  );
  await assert.rejects(
    localWorkerTurn({ name: "amp", question: () => Promise.resolve("{") }),
    /harness-no-worker: amp/,
  );
});

await test("init --factory still starts the setup agent", () =>
  withDoctor(async (scene) => {
    const harness = await scene.program(
      "fake",
      `if (process.argv[2] === "--version") console.log("1.0.0");
else {
  const { writeFileSync } = await import("node:fs");
  writeFileSync("started.json", JSON.stringify(process.argv.slice(2)));
  process.exit(7);
}`,
    );
    const result = spawnSync(
      process.execPath,
      [resolve("src/cli.ts"), "init", "--factory", "--harness", harness],
      { cwd: scene.repository, env: scene.environment, encoding: "utf8" },
    );
    assert.equal(result.status, 7, result.stderr);
    assert.deepEqual(
      JSON.parse(
        await readFile(join(scene.repository, "started.json"), "utf8"),
      ),
      ["run `cloving init-prompt`"],
    );
  }));

await test("start accepts the repository option after the command", () => {
  const refused = spawnSync(
    process.execPath,
    [resolve("src/cli.ts"), "start", "--repository", "/work/repo", "extra"],
    { encoding: "utf8" },
  );
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /unexpected-argument/);
  assert.doesNotMatch(refused.stderr, /unknown-command/);
  const missed = spawnSync(
    process.execPath,
    [resolve("src/cli.ts"), "--repository", "/work/repo", "start"],
    { encoding: "utf8" },
  );
  assert.match(missed.stderr, /unknown-command/);
});

await test("init --local reports a missing local preset", () =>
  withDoctor(async (scene) => {
    const harness = await scene.program(
      "claude",
      'if (process.argv[2] === "--version") console.log("1.0.0 (Claude Code)"); else process.exit(91);',
    );
    const lines: string[] = [];
    const write = process.stderr.write.bind(process.stderr);
    const prior = process.exitCode;
    process.stderr.write = (chunk: string | Uint8Array): boolean => {
      lines.push(String(chunk));
      return true;
    };
    try {
      await main(["init", "--local", "--harness", harness], {
        repository: scene.repository,
        environment: scene.environment,
        doctorProbe: () =>
          Promise.resolve({
            stdout: "1.0.0 (Claude Code)\n",
            stderr: "",
            reason: null,
            exitCode: 0,
          }),
        startHarness: () => Promise.resolve(0),
      });
      assert.equal(process.exitCode, 2);
      assert.match(lines.join(""), /local-preset-unavailable/);
    } finally {
      process.stderr.write = write;
      process.exitCode = prior;
    }
  }));

await test("init rejects both path flags", () =>
  withProject({}, (cli) => {
    const result = cli(["init", "--local", "--factory"]);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /conflicting-option/);
  }));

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

const nativeAgent = `if (process.argv[2] === "--version") console.log("1.0.0 (Claude Code)");
else process.exit(7);`;

await test("CLV-391 init --local prints no work tree warning when git can make a work tree", () =>
  withDoctor(async (scene) => {
    committed(scene.repository);
    const harness = await scene.program("claude", nativeAgent);
    const result = spawnSync(
      process.execPath,
      [resolve("src/cli.ts"), "init", "--local", "--harness", harness],
      { cwd: scene.repository, env: scene.environment, encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stderr, /cannot make a work tree/);
  }));

await test("CLV-391 init --local writes the workflow, warns with the fix line and exits 0 when .git is not writable", () =>
  withDoctor(async (scene) => {
    committed(scene.repository);
    const harness = await scene.program("claude", nativeAgent);
    const folder = realpathSync(join(scene.repository, ".git"));
    await chmod(folder, 0o555);
    try {
      const result = spawnSync(
        process.execPath,
        [resolve("src/cli.ts"), "init", "--local", "--harness", harness],
        { cwd: scene.repository, env: scene.environment, encoding: "utf8" },
      );
      assert.equal(result.status, 0, result.stderr);
      assert.match(
        result.stderr,
        /^Warning: work-tree-not-available: (fatal|error): .+$/m,
      );
      assert.ok(
        result.stderr.split("\n").includes(`Fix: ${workTreeFix(folder)}`),
        result.stderr,
      );
      assert.match(
        await readFile(
          join(scene.repository, ".cloving/workflows/develop.ts"),
          "utf8",
        ),
        /localRound as developRound/,
      );
    } finally {
      await chmod(folder, 0o755);
    }
  }));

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

async function localRun(scene: DoctorScene): Promise<{
  status: number | null;
  stdout: string;
  stderr: string;
}> {
  const harness = await scene.program("claude", nativeAgent);
  return spawnSync(
    process.execPath,
    [resolve("src/cli.ts"), "init", "--local", "--harness", harness],
    { cwd: scene.repository, env: scene.environment, encoding: "utf8" },
  );
}

await test("CLV-386 a second init --local keeps a reformatted develop/scenarios.ts", () =>
  withDoctor(async (scene) => {
    assert.equal((await localRun(scene)).status, 0);
    const scenarios = join(
      scene.repository,
      ".cloving/workflows/develop/scenarios.ts",
    );
    const reformatted = (await readFile(scenarios, "utf8")).replaceAll(
      '"',
      "'",
    );
    await writeFile(scenarios, reformatted);
    const workflows = join(scene.repository, ".cloving/workflows");
    const before = await snapshot(workflows);
    const second = await localRun(scene);
    assert.equal(second.status, 0, second.stderr);
    assert.deepEqual(await snapshot(workflows), before);
    assert.equal(await readFile(scenarios, "utf8"), reformatted);
    assertNextCommands(second.stdout, scene.repository);
  }));

await test("CLV-386 a backup file named develop.ts.bak does not block a first init --local", () =>
  withDoctor(async (scene) => {
    const workflows = join(scene.repository, ".cloving/workflows");
    await mkdir(workflows, { recursive: true });
    await writeFile(join(workflows, "develop.ts.bak"), "// backup\n");
    const first = await localRun(scene);
    assert.equal(first.status, 0, first.stderr);
    assert.equal(
      await readFile(join(workflows, "develop.ts.bak"), "utf8"),
      "// backup\n",
    );
    assertNextCommands(first.stdout, scene.repository);
  }));
