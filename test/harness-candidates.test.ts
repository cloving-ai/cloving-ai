import assert from "node:assert/strict";
import { chmod, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import {
  describeCandidate,
  formatAmbiguousCandidates,
  preferredHarnessPick,
  type HarnessCandidate,
} from "../src/cli/harness-candidates.ts";
import { initFix } from "../src/cli/init-command.ts";
import { withDoctor } from "./doctor-fixture.ts";
import { initCli } from "./init-fixture.ts";

await test("G2 init lists a cmux shim and the real binary when both are on the search path", () =>
  withDoctor(async (scene) => {
    const shimDir = join(scene.root, "cmux-cli-shims", "surface-1");
    const realDir = join(scene.root, "local", "bin");
    const real = join(realDir, "claude");
    const shim = join(shimDir, "claude");
    await mkdir(shimDir, { recursive: true });
    await mkdir(realDir, { recursive: true });
    await writeFile(
      real,
      `#!${process.execPath}\nif (process.argv[2] === "--version") console.log("2.1.1 (Claude Code)");\nelse process.exit(91);\n`,
    );
    await chmod(real, 0o755);
    await writeFile(shim, `#!/bin/bash\nexec "${real}" "$@"\n`);
    await chmod(shim, 0o755);
    await rm(join(scene.root, "bin", "claude"));
    const environment = {
      PATH: [shimDir, realDir, join(scene.root, "bin")].join(":"),
    };
    const ambiguous = initCli(scene, {
      arguments: ["--local", "--harness", "claude"],
      environment,
    });
    assert.equal(ambiguous.status, 2, ambiguous.stderr);
    assert.equal(
      ambiguous.stderr,
      [
        "harness-ambiguous",
        `  ${shim}  (shim)`,
        `  ${real}  (binary)`,
        `Name one file path: cloving init --local --harness ${real}`,
        "",
      ].join("\n"),
    );
    const selected = initCli(scene, {
      arguments: ["--local", "--harness", real],
      environment,
    });
    assert.equal(selected.status, 0, selected.stderr);
  }));

await test("G2 harness-ambiguous lists cmux shim and real binary paths and the --harness pick", () => {
  const cmuxShim =
    "/Users/example/.cmuxterm/cmux-cli-shims/F0B5A305-0000-0000-0000-000000000000/claude";
  const realBinary = "/Users/example/.local/bin/claude";
  const cmuxCandidates: HarnessCandidate[] = [
    {
      name: "claude",
      kind: "file",
      path: cmuxShim,
      role: "shim",
      pick: cmuxShim,
    },
    {
      name: "claude",
      kind: "file",
      path: realBinary,
      role: "binary",
      pick: realBinary,
    },
  ];
  assert.equal(
    formatAmbiguousCandidates(cmuxCandidates),
    `  ${cmuxShim}  (shim)\n  ${realBinary}  (binary)`,
  );
  assert.equal(preferredHarnessPick(cmuxCandidates), realBinary);
  assert.equal(
    initFix("harness-ambiguous", {
      program: "npx cloving@1.0.0",
      harness: "claude",
      path: undefined,
      candidates: cmuxCandidates,
    }),
    `Name one file path: npx cloving@1.0.0 init --harness ${realBinary}`,
  );
});

await test("G2 a script that execs another file is a shim, and a Node program is a binary", () =>
  withDoctor(async (scene) => {
    const real = await scene.program(
      "claude",
      'if (process.argv[2] === "--version") console.log("2.1.1 (Claude Code)");',
    );
    const wrapper = join(scene.root, "wrappers", "claude");
    await mkdir(join(scene.root, "wrappers"));
    await writeFile(wrapper, `#!/bin/bash\nexec "${real}" "$@"\n`);
    await chmod(wrapper, 0o755);
    const file = {
      name: "claude",
      kind: "file" as const,
      version: "2.1.1 (Claude Code)",
      working: true,
      reason: null,
    };
    assert.equal(
      (await describeCandidate({ ...file, path: wrapper })).role,
      "shim",
    );
    assert.equal(
      (await describeCandidate({ ...file, path: real })).role,
      "binary",
    );
  }));
