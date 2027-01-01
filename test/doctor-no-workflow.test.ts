import { doctorWorkflows } from "../src/cli/doctor-workflows.ts";
import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { applyLocalPreset } from "../tools/local-preset.ts";
import { copyTemplate } from "../tools/template-copy.ts";
import { templateRoot } from "../tools/template-files.ts";
import { type DoctorScene } from "./doctor-fixture.ts";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { check, settings, withDoctor } from "./doctor-fixture.ts";
import { operatorFiles } from "./workflow-folder-fixture.ts";

await test("CLV-228 doctor fails a required no-workflow check without project or user workflows", () =>
  withDoctor(async (scene) => {
    const output = await scene.report();
    const item = check(output, "no-workflow");
    assert.equal(item["result"], "fail");
    assert.equal(item["required"], true);
    assert.equal(item["fix"], "cloving init");
    assert.equal(output.status, 1);
  }));

await test("CLV-262 doctor discovers no bundled workflow requirements", () =>
  withDoctor(async (scene) => {
    assert.deepEqual(
      await doctorWorkflows(scene.repository, scene.environment),
      [],
    );
  }));

for (const scope of ["project", "user"] as const)
  await test(`CLV-228 doctor accepts a ${scope} declaration without executing its workflow`, () =>
    withDoctor(async (scene) => {
      for (const [name, text] of Object.entries(
        operatorFiles(scope, "custom"),
      )) {
        const file = join(scene.root, name.replace("repo/", "repository/"));
        await mkdir(dirname(file), { recursive: true });
        await writeFile(
          file,
          file.endsWith(".ts") ? 'throw new Error("must not execute")' : text,
        );
      }
      const output = await scene.report();
      assert.equal(check(output, "no-workflow")["result"], "ok");
      assert.equal(output.status, 0);
    }));

await test("CLV-228 no-workflow stays unresolved when settings or discovery are unavailable", () =>
  withDoctor(async (scene) => {
    await settings(scene, { version: 7 });
    const invalid = check(await scene.report(), "no-workflow");
    assert.equal(invalid["required"], true);
    assert.equal(invalid["result"], "skip");
    assert.match(String(invalid["detail"]), /Settings files are invalid/);
    await settings(scene, { version: 1 });
    await writeFile(
      join(scene.repository, ".cloving/workflows"),
      "not a folder",
    );
    const unavailable = await scene.report();
    assert.equal(check(unavailable, "no-workflow")["result"], "skip");
    assert.match(
      String(check(unavailable, "no-workflow")["detail"]),
      /Workflow requirements unavailable/,
    );
    assert.equal(unavailable.status, 1);
  }));

await test("CLV-228 copying a template resolves no-workflow on the next doctor check", () =>
  withDoctor(async (scene) => {
    assert.equal(check(await scene.report(), "no-workflow")["result"], "fail");
    const copied = spawnSync(
      process.execPath,
      [resolve("src/cli.ts"), "templates", "copy", "develop"],
      { cwd: scene.repository, env: scene.environment, encoding: "utf8" },
    );
    assert.equal(copied.status, 0, copied.stdout + copied.stderr);
    const output = await scene.report();
    assert.equal(check(output, "no-workflow")["result"], "ok");
    assert.equal(output.status, 0);
  }));

const execute = promisify(execFile);

const unset = {
  CLOVING_TICKET_COMMAND: undefined,
  CLOVING_NEXT_COMMAND: undefined,
  CLOVING_CHECK_COMMAND: undefined,
  CLOVING_PRIVATE_TEXTS: undefined,
  CLOVING_QUEUE_SECONDS: undefined,
};

async function installDevelop(
  scene: DoctorScene,
  options: { readonly local: boolean },
) {
  const folder = join(scene.repository, ".cloving/workflows");
  await mkdir(folder, { recursive: true });
  await copyTemplate({
    root: templateRoot(),
    name: "develop",
    id: "develop",
    folder,
    takenNames: new Set(),
    timeZone: "UTC",
  });
  if (options.local) await applyLocalPreset({ folder, id: "develop" });
}

async function humanDoctor(scene: DoctorScene, environment: NodeJS.ProcessEnv) {
  const result = await execute(
    process.execPath,
    [resolve("src/cli.ts"), "doctor"],
    {
      cwd: scene.repository,
      env: { ...scene.environment, ...environment },
      timeout: 20000,
    },
  ).then(
    (output) => ({ ...output, status: 0 }),
    (error: unknown) => ({
      stdout:
        error instanceof Error && "stdout" in error ? String(error.stdout) : "",
      status:
        error instanceof Error && "code" in error ? Number(error.code) : 1,
    }),
  );
  return result;
}

await test("CLV-385 doctor after a local first run shows the unused checks as skip", () =>
  withDoctor(async (scene) => {
    await installDevelop(scene, { local: true });
    const output = await scene.report(unset);
    assert.equal(output.status, 0);
    assert.deepEqual(
      output.checks.filter((item) => item["result"] === "fail"),
      [],
    );
    for (const code of [
      "gh-login",
      "github-origin",
      "ticket-command",
      "next-command",
      "check-command",
      "queue-interval",
    ]) {
      const found = check(output, code);
      assert.equal(found["result"], "skip", code);
      assert.equal(found["required"], false, code);
      assert.match(
        String(found["detail"]),
        /^not used by the local develop workflow$/,
      );
      assert.equal(
        found["fix"],
        "To add the factory: npx cloving init --factory",
      );
    }
    const texts = check(output, "private-texts");
    assert.equal(texts["result"], "skip");
    assert.equal(
      texts["detail"],
      "optional: masks texts you list in run transcripts; none set",
    );
    assert.match(String(texts["fix"]), /CLOVING_PRIVATE_TEXTS/);
  }));

await test("CLV-385 a local-only setup still fails a blank private text or an invalid queue interval", () =>
  withDoctor(async (scene) => {
    await installDevelop(scene, { local: true });
    const blank = await scene.report({
      ...unset,
      CLOVING_PRIVATE_TEXTS: '[" "]',
    });
    assert.equal(check(blank, "private-texts")["result"], "fail");
    const listed = await scene.report({
      ...unset,
      CLOVING_PRIVATE_TEXTS: '["keep"]',
    });
    assert.equal(check(listed, "private-texts")["result"], "ok");
    const interval = await scene.report({
      ...unset,
      CLOVING_QUEUE_SECONDS: "9",
    });
    assert.equal(check(interval, "queue-interval")["result"], "fail");
    const valid = await scene.report({ ...unset, CLOVING_QUEUE_SECONDS: "30" });
    assert.equal(check(valid, "queue-interval")["result"], "ok");
    const command = await scene.report({
      ...unset,
      CLOVING_TICKET_COMMAND: '["missing-program"]',
    });
    assert.equal(check(command, "ticket-command")["result"], "fail");
  }));

await test("CLV-385 the stock factory develop keeps its results and required marks", () =>
  withDoctor(async (scene) => {
    await installDevelop(scene, { local: false });
    const output = await scene.report(unset);
    for (const code of ["ticket-command", "check-command", "private-texts"])
      assert.equal(check(output, code)["result"], "fail", code);
    assert.equal(check(output, "queue-interval")["result"], "ok");
    assert.equal(
      check(output, "next-command")["detail"],
      "The feed of the queue selects the tickets: develop (developFeed)",
    );
    assert.equal(check(output, "next-command")["required"], false);
    assert.equal(check(output, "ticket-command")["required"], true);
    assert.equal(check(output, "queue-interval")["required"], true);
  }));

await test("CLV-385 a UseBeads-only workflow keeps the private-texts and factory checks", () =>
  withDoctor(async (scene) => {
    for (const [name, text] of Object.entries(
      operatorFiles("project", "beads"),
    )) {
      const file = join(scene.root, name.replace("repo/", "repository/"));
      await mkdir(dirname(file), { recursive: true });
      if (file.endsWith(".ts")) {
        await writeFile(file, 'throw new Error("must not execute")');
        continue;
      }
      const declaration: unknown = JSON.parse(text);
      if (typeof declaration !== "object" || declaration === null)
        throw new Error("invalid-fixture-declaration");
      const workflow: unknown = Reflect.get(declaration, "workflow");
      if (typeof workflow !== "object" || workflow === null)
        throw new Error("invalid-fixture-declaration");
      await writeFile(
        file,
        JSON.stringify({
          ...declaration,
          workflow: { ...workflow, capabilities: ["usebeads"] },
          methods: { usebeads: ["create"] },
        }),
      );
    }
    const output = await scene.report(unset);
    assert.equal(check(output, "private-texts")["result"], "fail");
    assert.notEqual(check(output, "gh-login")["result"], "skip");
  }));

await test("CLV-385 a local copy beside a workflow with GitHub keeps the factory results", () =>
  withDoctor(async (scene) => {
    await installDevelop(scene, { local: true });
    const folder = join(scene.repository, ".cloving/workflows");
    await copyTemplate({
      root: templateRoot(),
      name: "develop",
      id: "factory",
      folder,
      takenNames: new Set(["develop"]),
      timeZone: "UTC",
    });
    const output = await scene.report(unset);
    assert.equal(check(output, "ticket-command")["result"], "fail");
    assert.equal(check(output, "private-texts")["result"], "fail");
    assert.notEqual(check(output, "gh-login")["result"], "skip");
  }));

await test("CLV-385 the human harnesses line is plain text and --json keeps its detail", () =>
  withDoctor(async (scene) => {
    await installDevelop(scene, { local: true });
    const text = await humanDoctor(scene, unset);
    const line = text.stdout.split("\n").find((item) => /harnesses/.test(item));
    assert.ok(line);
    assert.doesNotMatch(line, /\{/);
    assert.match(line, /claude .* works/);
    const json = check(await scene.report(unset), "harnesses");
    const detail: unknown = JSON.parse(String(json["detail"]));
    assert.ok(typeof detail === "object" && detail !== null);
    assert.ok(Array.isArray(Reflect.get(detail, "entries")));
  }));
