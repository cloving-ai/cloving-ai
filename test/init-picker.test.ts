import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { initFix } from "../src/cli/init-command.ts";
import {
  AmbiguousHarness,
  chooseHarness,
  HarnessRefusal,
} from "../src/cli/init-selection.ts";
import { createProbeRunner } from "../src/cli/probe-command.ts";
import { withDoctor } from "./doctor-fixture.ts";

const probe = createProbeRunner({
  spawn: (input) => spawn(input.executable, input.arguments, input.options),
  kill: (identifier, signal) => process.kill(identifier, signal),
});

await test("CLV-209 picker lists usable entries, current default first, and Other last", () =>
  withDoctor(async (scene) => {
    await scene.program("grok", 'console.log("Error: unavailable")');
    const questions: string[] = [];
    const selected = await chooseHarness({
      purpose: "factory-setup",
      environment: scene.environment,
      probe,
      current: { name: "codex", kind: "file", path: scene.root + "/bin/codex" },
      question: (text) => {
        questions.push(text);
        return Promise.resolve("");
      },
    });
    assert.equal(selected.name, "codex");
    assert.equal(questions.length, 1);
    const text = questions[0] ?? "";
    assert.match(text, /1\..*codex/);
    assert.match(text, /2\..*claude/);
    assert.match(text, /3\..*Other: type a name or a path/);
    assert.doesNotMatch(text, /grok/);
    assert.match(text, /Which agent harness do you want for the setup/);
  }));

await test("CLV-209 Other probes a custom harness name before selecting it", () =>
  withDoctor(async (scene) => {
    const file = await scene.program("custom", 'console.log("1.0.0")');
    const answers = ["3", "custom"];
    const questions: string[] = [];
    const selected = await chooseHarness({
      purpose: "factory-setup",
      environment: scene.environment,
      probe,
      current: undefined,
      question: (text) => {
        questions.push(text);
        return Promise.resolve(answers.shift() ?? "");
      },
    });
    assert.equal(selected.path, file);
    assert.equal(questions.length, 2);
    assert.match(questions[1] ?? "", /name or.*path/);
  }));

await test("CLV-209 Other refuses an unusable path", () =>
  withDoctor(async (scene) => {
    const file = await scene.program(
      "broken",
      'console.log("Error: unavailable")',
    );
    const answers = ["3", file];
    await assert.rejects(
      chooseHarness({
        purpose: "factory-setup",
        environment: scene.environment,
        probe,
        current: undefined,
        question: () => Promise.resolve(answers.shift() ?? ""),
      }),
      /harness-unusable/,
    );
  }));

await test("G2 Other keeps the entered name on its refusal for the fix line", () =>
  withDoctor(async (scene) => {
    const file = await scene.program(
      "broken",
      'console.log("Error: unavailable")',
    );
    const answers = ["3", file];
    await assert.rejects(
      chooseHarness({
        purpose: "factory-setup",
        environment: scene.environment,
        probe,
        current: undefined,
        question: () => Promise.resolve(answers.shift() ?? ""),
      }),
      (error: unknown) =>
        error instanceof HarnessRefusal &&
        error.message === "harness-unusable: no-version" &&
        error.harness === file,
    );
  }));

await test("CLV-209 picker refuses invalid choices", () =>
  withDoctor(async (scene) => {
    await assert.rejects(
      chooseHarness({
        purpose: "factory-setup",
        environment: scene.environment,
        probe,
        current: undefined,
        question: () => Promise.resolve("99"),
      }),
      /harness-not-selected/,
    );
  }));

await test("CLV-209 picker accepts a saved default with only its name configured", () =>
  withDoctor(async (scene) => {
    const entry = await chooseHarness({
      purpose: "factory-setup",
      environment: scene.environment,
      probe,
      current: { name: "codex" },
      question: () => Promise.resolve("1"),
    });
    assert.equal(entry.name, "codex");
  }));

await test("CLV-209 picker rediscovers a custom shell default outside the known harness list", () =>
  withDoctor(async (scene) => {
    await writeFile(
      join(scene.root, ".zshrc"),
      'custom() { printf "1.0.0\\n"; }\n',
    );
    const entry = await chooseHarness({
      purpose: "factory-setup",
      environment: {
        ...scene.environment,
        SHELL: "/bin/zsh",
        ZDOTDIR: scene.root,
      },
      probe,
      current: { name: "custom", kind: "shell", path: "custom" },
      question: () => Promise.resolve("1"),
    });
    assert.equal(entry.kind, "shell");
    assert.equal(entry.path, "custom");
  }));

await test("CLV-209 picker omits an unavailable saved default", () =>
  withDoctor(async (scene) => {
    const entry = await chooseHarness({
      purpose: "factory-setup",
      environment: scene.environment,
      probe,
      current: { name: "missing" },
      question: () => Promise.resolve("1"),
    });
    assert.equal(entry.name, "claude");
  }));

await test("CLV-209 picker keeps a saved default whose name differs from its executable", () =>
  withDoctor(async (scene) => {
    const wrapper = await scene.program(
      "claude-wrapper",
      'console.log("1.0.0")',
    );
    const selected = await chooseHarness({
      purpose: "factory-setup",
      environment: scene.environment,
      probe,
      current: { name: "claude", kind: "file", path: wrapper },
      question: () => Promise.resolve(""),
    });
    assert.equal(selected.name, "claude");
    assert.equal(selected.path, wrapper);
  }));

await test("G2 Other keeps the candidate list when the typed name is ambiguous", () =>
  withDoctor(async (scene) => {
    const first = await scene.program("custom", 'console.log("1.0.0")');
    const secondDir = join(scene.root, "alt");
    await mkdir(secondDir);
    const second = join(secondDir, "custom");
    await writeFile(second, `#!${process.execPath}\nconsole.log("1.0.0");\n`);
    await chmod(second, 0o755);
    const answers = ["3", "custom"];
    await assert.rejects(
      chooseHarness({
        purpose: "factory-setup",
        environment: {
          ...scene.environment,
          PATH: [scene.environment["PATH"], secondDir]
            .filter(Boolean)
            .join(":"),
        },
        probe,
        current: undefined,
        question: () => Promise.resolve(answers.shift() ?? ""),
      }),
      (error: unknown) =>
        error instanceof AmbiguousHarness &&
        error.candidates.some((candidate) => candidate.path === first) &&
        error.candidates.some((candidate) => candidate.path === second),
    );
  }));

await test("G2 the picker probes a shadowed file before accepting it", () =>
  withDoctor(async (scene) => {
    const secondDir = join(scene.root, "alt");
    await mkdir(secondDir);
    const second = join(secondDir, "claude");
    await writeFile(
      second,
      `#!${process.execPath}\nif (process.argv[2] === "--version") console.log("2.1.1 (Claude Code)");\n`,
    );
    await chmod(second, 0o755);
    const selected = await chooseHarness({
      purpose: "factory-setup",
      environment: {
        ...scene.environment,
        PATH: [scene.environment["PATH"], secondDir].filter(Boolean).join(":"),
      },
      probe,
      current: undefined,
      question: () => Promise.resolve("2"),
    });
    assert.equal(selected.path, second);
    assert.equal(selected.working, true);
    assert.equal(selected.version, "2.1.1 (Claude Code)");
  }));

await test("G2 the picker refuses a shadowed file that fails its probe", () =>
  withDoctor(async (scene) => {
    const secondDir = join(scene.root, "alt");
    await mkdir(secondDir);
    const second = join(secondDir, "claude");
    await writeFile(
      second,
      `#!${process.execPath}\nconsole.log("Error: unavailable");\n`,
    );
    await chmod(second, 0o755);
    await assert.rejects(
      chooseHarness({
        purpose: "factory-setup",
        environment: {
          ...scene.environment,
          PATH: [scene.environment["PATH"], secondDir]
            .filter(Boolean)
            .join(":"),
        },
        probe,
        current: undefined,
        question: () => Promise.resolve("2"),
      }),
      /harness-unusable/,
    );
  }));

await test("G2 a numbered shadowed pick keeps its path on the refusal fix line", () =>
  withDoctor(async (scene) => {
    const secondDir = join(scene.root, "alt");
    await mkdir(secondDir);
    const second = join(secondDir, "claude");
    await writeFile(
      second,
      `#!${process.execPath}\nconsole.log("Error: unavailable");\n`,
    );
    await chmod(second, 0o755);
    await assert.rejects(
      chooseHarness({
        purpose: "factory-setup",
        environment: {
          ...scene.environment,
          PATH: [scene.environment["PATH"], secondDir]
            .filter(Boolean)
            .join(":"),
        },
        probe,
        current: undefined,
        question: () => Promise.resolve("2"),
      }),
      (error: unknown) => {
        if (
          !(error instanceof HarnessRefusal) ||
          error.message !== "harness-unusable: no-version" ||
          error.harness !== second
        )
          return false;
        const fix = initFix(error.message, {
          program: "cloving",
          harness: error.harness,
          path: "local",
        });
        return (fix ?? "").includes(second);
      },
    );
  }));
