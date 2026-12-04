import assert from "node:assert/strict";
import { access, chmod, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { runtimeDirectory } from "../src/cli/runtime-directory.ts";
import { type DoctorObservation } from "../src/doctor-report.ts";
import {
  check,
  withDoctorWorkflow,
  type DoctorScene,
} from "./doctor-fixture.ts";

function touchScript(marker: string): string {
  return `/usr/bin/touch ${JSON.stringify(marker)}\n`;
}

function isDoctorObservation(value: object): value is DoctorObservation {
  return (
    "result" in value &&
    "detail" in value &&
    (value.result === "ok" ||
      value.result === "warn" ||
      value.result === "fail" ||
      value.result === "skip") &&
    typeof value.detail === "string"
  );
}

function doctorObservation(value: object): asserts value is DoctorObservation {
  assert.ok(isDoctorObservation(value), "expected a doctor observation");
}

async function selectedCheck(
  scene: DoctorScene,
  command: readonly string[],
): Promise<DoctorObservation> {
  const output = await scene.report({
    CLOVING_CLAUDE_COMMAND: JSON.stringify(command),
  });
  const selected = check(output, "default-harness");
  doctorObservation(selected);
  return selected;
}

function assertNotRun(selected: DoctorObservation): void {
  assert.equal(selected.result, "ok", selected.detail);
  assert.match(selected.detail, /not run by doctor$/);
}

for (const scenario of [
  { launcher: "sh", options: [] },
  { launcher: "absolute", options: ["-e"] },
  { launcher: "sh", options: ["-o", "errexit"] },
  { launcher: "sh", options: ["-eo", "errexit"] },
  { launcher: "bash", options: ["-O", "extglob"] },
  { launcher: "zsh", options: ["-oerrexit"] },
  { launcher: "zsh", options: ["-ono_clobber"] },
  { launcher: "zsh", options: ["--emulate", "sh"] },
  { launcher: "zsh", options: ["-V"] },
])
  await test(`CLV-387 default harness accepts ${JSON.stringify(scenario)} wrapper arguments without a run`, () =>
    withDoctorWorkflow(async (scene) => {
      const marker = join(scene.root, "turn-started");
      const script = join(scene.root, "claude wrapper.sh");
      await writeFile(script, touchScript(marker));
      const shell = await scene.program(
        scenario.launcher === "absolute" ? "sh" : scenario.launcher,
        `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(marker)}, "launcher");`,
      );
      const output = await scene.report({
        CLOVING_CLAUDE_COMMAND: JSON.stringify([
          scenario.launcher === "absolute" ? shell : scenario.launcher,
          ...scenario.options,
          script,
          "-p",
          "must not run a turn",
        ]),
      });
      const observed = check(output, "default-harness");
      doctorObservation(observed);
      assertNotRun(observed);
      assert.equal(output.status, 0);
      await assert.rejects(access(marker), { code: "ENOENT" });
      await rm(script);
      const missing = await selectedCheck(scene, [
        scenario.launcher === "absolute" ? shell : scenario.launcher,
        ...scenario.options,
        script,
      ]);
      assert.equal(missing["result"], "fail");
      assert.match(missing.detail, /missing-script .+claude wrapper\.sh$/);
    }));

await test("CLV-387 shell wrappers resolve relative scripts from the repository without a run", () =>
  withDoctorWorkflow(async (scene) => {
    const marker = join(scene.root, "turn-started");
    const script = join(scene.repository, "-claude-wrapper.sh");
    const command = ["/bin/sh", "--", "-claude-wrapper.sh"];
    await writeFile(script, touchScript(marker));
    assertNotRun(await selectedCheck(scene, command));
    await assert.rejects(access(marker), { code: "ENOENT" });
    await rm(script);
    const output = await scene.report({
      CLOVING_CLAUDE_COMMAND: JSON.stringify(command),
    });
    const missing = check(output, "default-harness");
    assert.equal(check(output, "harnesses")["result"], "ok");
    assert.equal(missing["result"], "fail");
    assert.match(
      String(missing["detail"]),
      /missing-script \S+\/repository\/-claude-wrapper\.sh$/,
    );
    assert.equal(output.status, 1);
  }));

await test("CLV-387 shell command strings are not run by doctor", () =>
  withDoctorWorkflow(async (scene) => {
    const marker = join(scene.root, "turn-started");
    for (const arguments_ of [["-c"], ["--command"], []]) {
      const command = ["/bin/bash", ...arguments_];
      if (arguments_.length > 0) command.push(`printf turn > ${marker}`);
      assertNotRun(await selectedCheck(scene, command));
    }
    await assert.rejects(access(marker), { code: "ENOENT" });
  }));

await test("CLV-387 a repository-relative executable harness is found without a run", () =>
  withDoctorWorkflow(async (scene) => {
    const marker = join(scene.root, "turn-started");
    const script = await scene.program(
      "repository-wrapper",
      `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(marker)}, "called");`,
    );
    await rename(script, join(scene.repository, "claude-wrapper"));
    const output = await scene.report({
      CLOVING_CLAUDE_COMMAND: '["./claude-wrapper"]',
    });
    const observed = check(output, "default-harness");
    doctorObservation(observed);
    assertNotRun(observed);
    assert.equal(output.status, 0);
    await assert.rejects(access(marker), { code: "ENOENT" });
  }));

await test("CLV-387 zsh emulation options do not hide the script operand", () =>
  withDoctorWorkflow(async (scene) => {
    const marker = join(scene.root, "turn-started");
    const script = join(scene.root, "wrapper.sh");
    const command = ["/bin/zsh", "--emulate", "sh", script];
    await writeFile(script, touchScript(marker));
    assertNotRun(await selectedCheck(scene, command));
    await assert.rejects(access(marker), { code: "ENOENT" });
    await rm(script);
    const missing = await selectedCheck(scene, command);
    assert.equal(missing["result"], "fail");
    assert.match(missing.detail, /missing-script \S+\/wrapper\.sh$/);
  }));

await test("CLV-387 shell terminal flags do not make doctor run the launcher", () =>
  withDoctorWorkflow(async (scene) => {
    const marker = join(scene.root, "turn-started");
    const script = join(scene.root, "wrapper.sh");
    await writeFile(script, touchScript(marker));
    for (const shell of ["bash", "zsh"]) {
      await scene.program(
        shell,
        `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(marker)}, "launcher");`,
      );
      for (const option of ["--version", "--help"])
        assertNotRun(await selectedCheck(scene, [shell, option, script]));
    }
    await assert.rejects(access(marker), { code: "ENOENT" });
  }));

for (const shell of ["sh", "bash"])
  await test(`CLV-207 ${shell} wrapper scripts can be readable files in the service PATH`, () =>
    withDoctorWorkflow(async (scene) => {
      await writeFile(
        join(scene.root, "bin/wrapper-in-path.sh"),
        'test "$1" = --version || exit 91\nprintf "2.1.1 (Claude Code)\\n"\n',
        { mode: 0o644 },
      );
      const output = await scene.report({
        CLOVING_CLAUDE_COMMAND: JSON.stringify([
          `/bin/${shell}`,
          "wrapper-in-path.sh",
        ]),
      });
      assert.equal(check(output, "default-harness")["result"], "ok");
      assert.equal(output.status, 0);
    }));

await test("CLV-207 zsh -b ends launcher options before a hyphen-leading script", () =>
  withDoctorWorkflow(async (scene) => {
    await writeFile(
      join(scene.repository, "-wrapper.sh"),
      'test "$1" = --version || exit 91\nprintf "2.1.1 (Claude Code)\\n"\n',
    );
    const output = await scene.report({
      CLOVING_CLAUDE_COMMAND: '["/bin/zsh","-b","-wrapper.sh"]',
    });
    assert.equal(check(output, "default-harness")["result"], "ok");
    assert.equal(output.status, 0);
  }));

for (const shell of ["sh", "bash"])
  await test(`CLV-387 ${shell} keeps an unreadable repository wrapper ahead of PATH`, () =>
    withDoctorWorkflow(async (scene) => {
      const marker = join(scene.root, "turn-started");
      await writeFile(join(scene.root, "bin/wrapper.sh"), touchScript(marker));
      const local = join(scene.repository, "wrapper.sh");
      await writeFile(local, touchScript(marker));
      const command = [`/bin/${shell}`, "wrapper.sh"];
      assertNotRun(await selectedCheck(scene, command));
      await chmod(local, 0o000);
      const output = await scene.report({
        CLOVING_CLAUDE_COMMAND: JSON.stringify(command),
      });
      const unreadable = check(output, "default-harness");
      assert.equal(unreadable["result"], "fail");
      assert.match(
        String(unreadable["detail"]),
        /missing-script \S+\/repository\/wrapper\.sh$/,
      );
      assert.equal(output.status, 1);
      await assert.rejects(access(marker), { code: "ENOENT" });
    }));

await test("CLV-207 script lookup cannot borrow service cwd or add a zsh PATH fallback", () =>
  withDoctorWorkflow(async (scene) => {
    const body = 'printf "2.1.1 (Claude Code)\\n"\n';
    const runtime = runtimeDirectory(scene.environment, scene.repository);
    assert.ok(runtime);
    const project = join(dirname(runtime), "project");
    await mkdir(project, { recursive: true });
    await writeFile(join(project, "project-only.sh"), body);
    await writeFile(join(scene.root, "bin/path-only.sh"), body);
    for (const command of [
      ["/bin/sh", "project-only.sh"],
      ["/bin/zsh", "path-only.sh"],
    ]) {
      const output = await scene.report({
        CLOVING_CLAUDE_COMMAND: JSON.stringify(command),
      });
      assert.equal(check(output, "default-harness")["result"], "fail");
      assert.equal(output.status, 1);
    }
  }));
