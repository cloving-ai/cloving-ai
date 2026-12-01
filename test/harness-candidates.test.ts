import assert from "node:assert/strict";
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import {
  describeCandidate,
  formatAmbiguousCandidates,
  preferredHarnessPick,
  quoteHarnessPick,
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
      failure: null,
    },
    {
      name: "claude",
      kind: "file",
      path: realBinary,
      role: "binary",
      pick: realBinary,
      failure: null,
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

await test("G2 init does not run a shadowed PATH executable before the user picks one", () =>
  withDoctor(async (scene) => {
    const firstDir = join(scene.root, "first");
    const secondDir = join(scene.root, "second");
    const first = join(firstDir, "claude");
    const second = join(secondDir, "claude");
    const marker = join(scene.root, "shadow-ran");
    await mkdir(firstDir);
    await mkdir(secondDir);
    await writeFile(
      first,
      `#!${process.execPath}\nif (process.argv[2] === "--version") console.log("2.1.1 (Claude Code)");\n`,
    );
    await chmod(first, 0o755);
    await writeFile(
      second,
      `#!${process.execPath}
import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(marker)}, "ran");
if (process.argv[2] === "--version") console.log("2.1.1 (Claude Code)");
`,
    );
    await chmod(second, 0o755);
    await rm(join(scene.root, "bin", "claude"));
    const result = initCli(scene, {
      arguments: ["--local", "--harness", "claude"],
      environment: {
        PATH: [firstDir, secondDir, join(scene.root, "bin")].join(":"),
      },
    });
    assert.equal(result.status, 2, result.stderr);
    await assert.rejects(readFile(marker), { code: "ENOENT" });
    assert.match(result.stderr, new RegExp(`${first} {2}\\(binary\\)`));
    assert.match(result.stderr, new RegExp(`${second} {2}\\(binary\\)`));
  }));

await test("G2 the --harness pick quotes spaces and shell metacharacters literally", () => {
  assert.equal(
    quoteHarnessPick("/Users/example/.local/bin/claude"),
    "/Users/example/.local/bin/claude",
  );
  assert.equal(
    quoteHarnessPick("/Users/example/Agent Tools/$HOME/claude"),
    "'/Users/example/Agent Tools/$HOME/claude'",
  );
  assert.equal(quoteHarnessPick("/tmp/a&b;c"), "'/tmp/a&b;c'");
  assert.equal(quoteHarnessPick("/tmp/it's"), "'/tmp/it'\\''s'");
  assert.equal(quoteHarnessPick("<file path>"), "<file path>");
});

await test("G2 a broken first match does not silently accept a shadowed file", () =>
  withDoctor(async (scene) => {
    const firstDir = join(scene.root, "first");
    const secondDir = join(scene.root, "second");
    const first = join(firstDir, "claude");
    const second = join(secondDir, "claude");
    const marker = join(scene.root, "shadow-ran");
    await mkdir(firstDir);
    await mkdir(secondDir);
    await writeFile(
      first,
      `#!${process.execPath}\nconsole.log("Error: unavailable");\n`,
    );
    await chmod(first, 0o755);
    await writeFile(
      second,
      `#!${process.execPath}
import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(marker)}, "ran");
if (process.argv[2] === "--version") console.log("2.1.1 (Claude Code)");
`,
    );
    await chmod(second, 0o755);
    await rm(join(scene.root, "bin", "claude"));
    const environment = {
      PATH: [firstDir, secondDir, join(scene.root, "bin")].join(":"),
    };
    const ambiguous = initCli(scene, {
      arguments: ["--local", "--harness", "claude"],
      environment,
    });
    assert.equal(ambiguous.status, 2, ambiguous.stderr);
    await assert.rejects(readFile(marker), { code: "ENOENT" });
    const { stderr } = ambiguous;
    assert.ok(stderr.includes(`${first}  (binary, failed: `), stderr);
    assert.ok(stderr.includes(`${second}  (binary)`), stderr);
    assert.ok(stderr.includes(`--harness ${second}`), stderr);
    assert.ok(!stderr.includes(`--harness ${first}`), stderr);
    const selected = initCli(scene, {
      arguments: ["--local", "--harness", second],
      environment,
    });
    assert.equal(selected.status, 0, selected.stderr);
    assert.equal(await readFile(marker, "utf8"), "ran");
    const refused = initCli(scene, {
      arguments: ["--local", "--harness", first],
      environment,
    });
    assert.equal(refused.status, 2, refused.stderr);
    assert.match(refused.stderr, /harness-unusable/);
  }));

await test("G2 the suggested pick skips a candidate whose probe failed", () => {
  const broken: HarnessCandidate = {
    name: "claude",
    kind: "file",
    path: "/Users/example/first/claude",
    role: "binary",
    pick: "/Users/example/first/claude",
    failure: "no-version",
  };
  const unprobed: HarnessCandidate = {
    ...broken,
    path: "/Users/example/second/claude",
    pick: "/Users/example/second/claude",
    failure: null,
  };
  assert.equal(preferredHarnessPick([broken, unprobed]), unprobed.pick);
  assert.equal(preferredHarnessPick([broken]), broken.pick);
  assert.equal(
    formatAmbiguousCandidates([broken]),
    "  /Users/example/first/claude  (binary, failed: no-version)",
  );
});
