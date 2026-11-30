import assert from "node:assert/strict";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { operatorFiles } from "./workflow-folder-fixture.ts";
import { settings, withDoctor } from "./doctor-fixture.ts";
import { execCacheEntry, npxProgram } from "./exec-cache-fixture.ts";
import { testMilliseconds } from "./test-timing.ts";

const initPromptLimit = testMilliseconds(30000);

function initPrompt(
  entry: string,
  options: {
    readonly cwd: string;
    readonly env: NodeJS.ProcessEnv;
    readonly milliseconds?: number;
  },
): SpawnSyncReturns<string> {
  const milliseconds = options.milliseconds ?? initPromptLimit;
  const result = spawnSync(process.execPath, [entry, "init-prompt"], {
    cwd: options.cwd,
    env: options.env,
    encoding: "utf8",
    timeout: milliseconds,
  });
  assert.equal(
    result.status,
    0,
    `init-prompt status ${String(result.status)}, signal ${String(result.signal)}, error ${result.error?.message ?? "none"}, limit ${String(milliseconds)} ms\n${result.stderr}`,
  );
  return result;
}

await test("CLV-225 an init-prompt run past its limit names the signal and the limit", () =>
  withDoctor((scene) => {
    assert.throws(
      () =>
        initPrompt(resolve("src/cli.ts"), {
          cwd: scene.repository,
          env: scene.environment,
          milliseconds: 1,
        }),
      /init-prompt status null, signal SIGTERM, error spawnSync .* ETIMEDOUT, limit 1 ms/,
    );
  }));

await test("CLV-225 init-prompt prints facts and setup instructions without running a worker", () =>
  withDoctor(async (scene) => {
    const store = join(scene.root, ".claude/projects/example");
    await mkdir(store, { recursive: true });
    await writeFile(join(store, "session.jsonl"), "private chat text");
    await scene.program(
      "gh",
      'if (JSON.stringify(process.argv.slice(2)) !== JSON.stringify(["api", "user", "--hostname", "github.com", "--jq", ".login"])) process.exit(91); console.log("setup-user")',
    );
    const result = initPrompt(resolve("src/cli.ts"), {
      cwd: scene.repository,
      env: { ...scene.environment, GH_HOST: "other.example.com" },
    });
    assert.match(result.stdout, /^# Facts\n/);
    assert.doesNotMatch(result.stdout, /develop-(ticket|issue|prompt|prd)/);
    assert.match(result.stdout, /"chatStores": \[/);
    assert.match(result.stdout, /"fileCount": 1/);
    assert.match(result.stdout, /"totalBytes": 17/);
    assert.doesNotMatch(result.stdout, /private chat text/);
    assert.ok(result.stdout.includes(scene.repository));
    assert.match(result.stdout, /git@github.com:example\/project.git/);
    assert.match(result.stdout, /setup-user/);
    assert.ok(result.stdout.includes(process.version));
    assert.match(result.stdout, /codex[\s\S]*0\.100\.0/);
    assert.match(result.stdout, /claude[\s\S]*2\.1\.1/);
    assert.match(result.stdout, /# Rules\n/);
    assert.match(result.stdout, /# Steps\n/);
    assert.match(result.stdout, /Make the first workflow/);
    assert.match(result.stdout, /develop.*9 decision points/);
    assert.equal(result.stderr, "");
  }));

await test("CLV-225 project and user workflows get change steps and loader facts", () =>
  withDoctor(async (scene) => {
    const files = {
      ...operatorFiles("project", "projectwork"),
      ...operatorFiles("user", "userwork"),
    };
    for (const [name, text] of Object.entries(files)) {
      const file = join(scene.root, name.replace("repo/", "repository/"));
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, text);
    }
    const result = initPrompt(resolve("src/cli.ts"), {
      cwd: scene.repository,
      env: scene.environment,
    });
    assert.match(
      result.stdout,
      /Explain each existing project and user workflow/,
    );
    assert.match(result.stdout, /projectwork/);
    assert.match(result.stdout, /userwork/);
    assert.doesNotMatch(result.stdout, /Make the first workflow/);
    assert.doesNotMatch(result.stdout, /4\. Ask which workflow to make first/);
  }));

await test("CLV-225 config alone gets first-workflow steps and private texts stay private", () =>
  withDoctor(async (scene) => {
    await settings(scene, {
      version: 1,
      checks: { beforeMerge: ["npm", "test"] },
    });
    const result = initPrompt(resolve("src/cli.ts"), {
      cwd: scene.repository,
      env: scene.environment,
    });
    assert.match(result.stdout, /Make the first workflow/);
    assert.match(result.stdout, /\.cloving\/config\.json/);
    assert.doesNotMatch(result.stdout, /private example/);
  }));

await test("CLV-345 init-prompt from the exec cache of npm gives the npx client program in its facts", () =>
  withDoctor(async (scene) => {
    const result = initPrompt(await execCacheEntry(scene.root), {
      cwd: scene.repository,
      env: scene.environment,
    });
    assert.ok(
      result.stdout.includes(`"client": "${npxProgram}"`),
      result.stdout.slice(0, 2000),
    );
  }));
