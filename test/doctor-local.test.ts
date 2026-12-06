import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { access, chmod, mkdir, rename, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { nodeObservation } from "../src/cli/doctor-local.ts";
import { privateSettingsPath } from "../src/cli/project-settings.ts";
import { workTreeFix } from "../src/cli/work-tree-check.ts";
import {
  check,
  savedHarness,
  settings,
  withDoctor,
  withDoctorWorkflow,
} from "./doctor-fixture.ts";

const codes = [
  "git-repository",
  "work-tree",
  "node-version",
  "harnesses",
  "default-harness",
  "harness-login",
  "gh-login",
  "github-origin",
  "greptile-review",
  "settings-files",
  "no-workflow",
  "runtime-directory",
  "service",
  "thread-pool",
  "ticket-command",
  "next-command",
  "check-command",
  "merge-mode",
  "queue-interval",
  "queue-feed",
  "private-texts",
  "turn-environment",
  "commit-signatures",
  "turn-runners",
  "command-gh-no-login",
  "retention",
  "theme",
  "demo-tool",
];

await test("CLV-207 doctor emits the ordered versioned report and local successes", () =>
  withDoctorWorkflow(async (scene) => {
    const output = await scene.report();
    assert.equal(output.version, 1);
    assert.equal(
      check(output, "node-version")["result"],
      nodeObservation(process.version).result,
    );
    assert.deepEqual(
      output.checks.map((item) => item["code"]),
      codes,
    );
    for (const code of [
      "git-repository",
      "harnesses",
      "default-harness",
      "no-workflow",
      "settings-files",
      "ticket-command",
      "next-command",
      "check-command",
      "queue-interval",
      "private-texts",
    ]) {
      const item = check(output, code);
      assert.equal(item["result"], "ok", code);
      assert.equal(typeof item["required"], "boolean");
      assert.equal(typeof item["detail"], "string");
      assert.equal(typeof item["fix"], "string");
    }
    assert.match(
      String(check(output, "git-repository")["detail"]),
      /branch main/,
    );
  }));

await test("CLV-207 invalid settings fail first and skip setting dependent probes", () =>
  withDoctor(async (scene) => {
    await settings(scene, { version: 7 });
    const output = await scene.report();
    assert.equal(check(output, "settings-files")["result"], "fail");
    for (const code of [
      "default-harness",
      "no-workflow",
      "gh-login",
      "ticket-command",
      "next-command",
      "check-command",
      "queue-interval",
      "queue-feed",
      "private-texts",
    ])
      assert.equal(check(output, code)["result"], "skip", code);
    assert.equal(output.status, 1);
  }));

await test("CLV-207 default harness follows environment over the private file", () =>
  withDoctor(async (scene) => {
    const privateFile = privateSettingsPath(
      scene.environment,
      scene.repository,
    );
    await mkdir(join(scene.root, "config/cloving/projects"), {
      recursive: true,
    });
    await writeFile(
      privateFile,
      JSON.stringify({ version: 1, harness: { name: "claude" } }),
    );
    const output = await scene.report({ CLOVING_WORKER: "codex" });
    assert.equal(check(output, "default-harness")["result"], "ok");
    assert.match(String(check(output, "default-harness")["detail"]), /codex/);
    const failed = await scene.report({
      CLOVING_CLAUDE_COMMAND: '["missing-program"]',
    });
    assert.equal(check(failed, "harnesses")["result"], "ok");
    assert.equal(check(failed, "default-harness")["result"], "fail");
  }));

await test("CLV-207 no usable harness fails both harness checks without running a turn", () =>
  withDoctor(async (scene) => {
    await scene.program("claude", "process.exit(1)");
    await scene.program("codex", "process.exit(1)");
    const output = await scene.report();
    assert.equal(check(output, "harnesses")["result"], "fail");
    assert.equal(check(output, "default-harness")["result"], "fail");
  }));

for (const [name, variable, version] of [
  ["claude", "CLOVING_CLAUDE_COMMAND", "2.1.1 (Claude Code)"],
  ["codex", "CLOVING_CODEX_COMMAND", "codex-cli 0.100.0"],
] as const)
  await test(`CLV-207 default harness probes configured ${name} outside PATH`, () =>
    withDoctor(async (scene) => {
      const configured = join(scene.root, name);
      await rename(
        await scene.program(
          "configured",
          `if (process.argv[2] !== "--version") process.exit(91); console.log(${JSON.stringify(version)})`,
        ),
        configured,
      );
      await scene.program("claude", "process.exit(1)");
      await scene.program("codex", "process.exit(1)");
      const output = await scene.report({
        CLOVING_WORKER: name,
        [variable]: JSON.stringify([configured]),
      });
      assert.equal(check(output, "harnesses")["result"], "fail");
      assert.equal(check(output, "default-harness")["result"], "ok");
      assert.ok(
        String(check(output, "default-harness")["detail"]).includes(configured),
      );
    }));

await test("CLV-387 doctor checks a configured command and its script without a run", () =>
  withDoctor(async (scene) => {
    const marker = join(scene.root, "turn-started");
    const write = `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(marker)}, "called");`;
    const configured = await scene.program("configured", write);
    await writeFile(join(scene.repository, "worker.mjs"), write);
    const report = async (command: readonly string[]) =>
      check(
        await scene.report({ CLOVING_CLAUDE_COMMAND: JSON.stringify(command) }),
        "default-harness",
      );
    for (const command of [
      [configured],
      [process.execPath, "worker.mjs", "-p", "must not run a turn"],
      [process.execPath, "--", "worker.mjs", "-p", "must not run a turn"],
      [process.execPath, "-e", write],
    ]) {
      const selected = await report(command);
      assert.equal(selected["result"], "ok", String(selected["detail"]));
      assert.match(String(selected["detail"]), /not run by doctor/);
    }
    await assert.rejects(access(marker), { code: "ENOENT" });
    const missing = await report([process.execPath, "missing-worker.mjs"]);
    assert.equal(missing["result"], "fail");
    assert.match(
      String(missing["detail"]),
      /missing-script \S+\/repository\/missing-worker\.mjs$/,
    );
    assert.match(String(missing["fix"]), /CLOVING_CLAUDE_COMMAND/);
    assert.doesNotMatch(String(missing["fix"]), /@anthropic-ai\/claude-code/);
    await chmod(configured, 0o644);
    const blocked = await report([configured]);
    assert.equal(blocked["result"], "fail");
    assert.match(String(blocked["detail"]), /not-executable \S+configured$/);
    const absent = await report([join(scene.root, "absent")]);
    assert.match(String(absent["detail"]), /not-found \S+absent$/);
  }));

for (const [code, variable] of [
  ["ticket-command", "CLOVING_TICKET_COMMAND"],
  ["next-command", "CLOVING_NEXT_COMMAND"],
  ["check-command", "CLOVING_CHECK_COMMAND"],
] as const)
  await test(`CLV-207 ${code} fails absent, empty, missing and non executable programs`, () =>
    withDoctor(async (scene) => {
      const path = await scene.program("configured", "process.exit(91)");
      await chmod(path, 0o644);
      for (const value of [
        undefined,
        "[]",
        '["missing-program"]',
        JSON.stringify([path]),
      ]) {
        const output = await scene.report({ [variable]: value });
        assert.equal(check(output, code)["result"], "fail", String(value));
      }
    }));

await test("CLV-207 relative ticket and next commands resolve from the generated project", () =>
  withDoctor(async (scene) => {
    const path = join(scene.repository, "ticket");
    await writeFile(path, "#!/bin/sh\nexit 91\n", { mode: 0o755 });
    const output = await scene.report({
      CLOVING_TICKET_COMMAND: '["./ticket"]',
      CLOVING_NEXT_COMMAND: '["./ticket"]',
      CLOVING_CHECK_COMMAND: '["./ticket"]',
    });
    assert.equal(check(output, "ticket-command")["result"], "fail");
    assert.equal(check(output, "next-command")["result"], "fail");
    assert.equal(check(output, "check-command")["result"], "ok");
  }));

await test("CLV-207 invalid or missing queue intervals and blank private texts fail", () =>
  withDoctor(async (scene) => {
    for (const value of [undefined, "9", "3601", "10.5", "no"]) {
      const output = await scene.report({
        CLOVING_QUEUE_SECONDS: value,
        CLOVING_PRIVATE_TEXTS: '[" "]',
      });
      assert.equal(check(output, "queue-interval")["result"], "fail");
      assert.equal(check(output, "private-texts")["result"], "fail");
    }
  }));

await test("CLV-207 settings repairs name both concrete files when schema errors lack a scope", () =>
  withDoctor(async (scene) => {
    const privateFile = privateSettingsPath(
      scene.environment,
      scene.repository,
    );
    await mkdir(join(scene.root, "config/cloving/projects"), {
      recursive: true,
    });
    await writeFile(
      privateFile,
      JSON.stringify({ version: 1, harness: { name: 7 } }),
    );
    const privateCheck = check(await scene.report(), "settings-files");
    assert.equal(privateCheck["result"], "fail");
    assert.equal(privateCheck["detail"], "invalid-setting: harness.name");
    const projectFile = join(scene.repository, ".cloving/config.json");
    for (const file of [privateFile, projectFile])
      assert.ok(String(privateCheck["fix"]).includes(file));
    await writeFile(privateFile, '{"version":1}');
    await settings(scene, {
      version: 1,
      privateTexts: ["not allowed in project"],
    });
    const projectCheck = check(await scene.report(), "settings-files");
    assert.equal(projectCheck["result"], "fail");
    assert.equal(
      projectCheck["detail"],
      "private-setting-in-project-file: privateTexts",
    );
    for (const file of [privateFile, projectFile])
      assert.ok(String(projectCheck["fix"]).includes(file));
  }));

await test("CLV-207 default-harness probes the saved harness path outside the search path", () =>
  withDoctor(async (scene) => {
    const saved = join(scene.root, "installed", "claude");
    await mkdir(dirname(saved), { recursive: true });
    await rename(join(scene.root, "bin", "claude"), saved);
    await savedHarness(scene, { kind: "file", path: saved });
    const output = await scene.report();
    assert.equal(check(output, "default-harness")["result"], "ok");
  }));

await test("CLV-207 a working bare claude does not hide a broken saved harness path", () =>
  withDoctor(async (scene) => {
    await savedHarness(scene, {
      kind: "file",
      path: join(scene.root, "missing", "claude"),
    });
    const output = await scene.report();
    assert.equal(check(output, "default-harness")["result"], "fail");
  }));

const workingGrok =
  'if (process.argv[2] !== "--version") process.exit(91); console.log("1.4.0")';

await test("CLV-207 default-harness probes a working Grok worker with its default arguments", () =>
  withDoctor(async (scene) => {
    await scene.program("grok", workingGrok);
    const selected = check(
      await scene.report({ CLOVING_WORKER: "grok" }),
      "default-harness",
    );
    assert.equal(selected["result"], "ok", String(selected["detail"]));
  }));

await test("CLV-207 a working bare grok does not hide a broken CLOVING_GROK_COMMAND", () =>
  withDoctor(async (scene) => {
    await scene.program("grok", workingGrok);
    const selected = check(
      await scene.report({
        CLOVING_WORKER: "grok",
        CLOVING_GROK_COMMAND: JSON.stringify([
          join(scene.root, "missing", "grok"),
        ]),
      }),
      "default-harness",
    );
    assert.equal(selected["result"], "fail", String(selected["detail"]));
  }));

await test("CLV-207 default-harness probes a working Cursor Agent worker without a command variable", () =>
  withDoctor(async (scene) => {
    await scene.program(
      "cursor-agent",
      'if (process.argv[2] !== "--version") process.exit(91); console.log("2026.01.28-a1b2c3d")',
    );
    const selected = check(
      await scene.report({ CLOVING_WORKER: "cursor-agent" }),
      "default-harness",
    );
    assert.equal(selected["result"], "ok", String(selected["detail"]));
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

await test("CLV-391 doctor reports that git can make a work tree in a normal repository", () =>
  withDoctorWorkflow(async (scene) => {
    committed(scene.repository);
    const ready = check(await scene.report(), "work-tree");
    assert.equal(ready["result"], "ok");
    assert.equal(ready["required"], false);
  }));

await test(
  "CLV-391 doctor fails the work tree check with the git reason and the fix line when .git is not writable",
  { skip: process.getuid?.() === 0 },
  () =>
    withDoctorWorkflow(async (scene) => {
      committed(scene.repository);
      const folder = realpathSync(join(scene.repository, ".git"));
      await chmod(folder, 0o555);
      try {
        const refused = check(await scene.report(), "work-tree");
        assert.equal(refused["result"], "fail");
        assert.match(String(refused["detail"]), /^(fatal|error): .+/);
        assert.equal(refused["fix"], workTreeFix(folder));
        const text = spawnSync(
          process.execPath,
          [resolve("src/cli.ts"), "doctor"],
          { cwd: scene.repository, env: scene.environment, encoding: "utf8" },
        );
        const line = text.stdout
          .split("\n")
          .find((item) => item.startsWith("fail  work-tree"));
        assert.ok(line?.endsWith(`. ${workTreeFix(folder)}`), text.stdout);
      } finally {
        await chmod(folder, 0o755);
      }
    }),
);
