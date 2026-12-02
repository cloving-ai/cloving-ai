import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chmod, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { initFix } from "../src/cli/init-command.ts";
import { withDoctor } from "./doctor-fixture.ts";
import { initCli } from "./init-fixture.ts";

await test("CLV-209 init needs a repository and suggests git init", () =>
  withDoctor((scene) => {
    const result = initCli(scene, {
      directory: scene.root,
      arguments: ["--harness", "codex"],
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /not-a-repository.*git init/);
  }));

await test("CLV-209 init needs an explicit harness without a terminal", () =>
  withDoctor((scene) => {
    const result = initCli(scene);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /harness-not-selected/);
  }));

await test("CLV-209 init refuses unusable harnesses without starting them", () =>
  withDoctor(async (scene) => {
    const file = await scene.program(
      "claude",
      'console.log("Error: unavailable")',
    );
    for (const harness of [file, "missing", "shell:missing"]) {
      const result = initCli(scene, { arguments: ["--harness", harness] });
      assert.equal(result.status, 2);
      assert.match(result.stderr, /harness-unusable/);
    }
  }));

await test("CLV-209 init refuses an ambiguous name and shell:codex selects the function", () =>
  withDoctor(async (scene) => {
    await writeFile(
      join(scene.root, ".zshrc"),
      'codex() { if [ "$1" = --version ]; then printf "codex-cli 1.0.0\\n"; else printf "%s" "$1" > "$HOME/message"; return 7; fi; }\n',
    );
    const environment = { SHELL: "/bin/zsh", ZDOTDIR: scene.root };
    const ambiguous = initCli(scene, {
      arguments: ["--harness", "codex"],
      environment,
    });
    assert.equal(ambiguous.status, 2);
    assert.match(ambiguous.stderr, /^harness-ambiguous\n/);
    assert.match(ambiguous.stderr, / {2}\S+\/codex {2}\(binary\)/);
    assert.match(
      ambiguous.stderr,
      / {2}shell:codex {2}\(shell function or alias\)/,
    );
    assert.match(
      ambiguous.stderr,
      /Name one file path, or shell:codex for your shell function or alias: cloving init --harness \S+\/codex/,
    );
    const selected = initCli(scene, {
      arguments: ["--harness", "shell:codex"],
      environment,
    });
    assert.equal(selected.status, 7, selected.stderr);
    assert.equal(
      await readFile(join(scene.root, "message"), "utf8"),
      "run `cloving init-prompt`",
    );
  }));

await test("CLV-209 opencode starts with --prompt and no permission flags", () =>
  withDoctor(async (scene) => {
    await scene.program(
      "opencode",
      `if (process.argv[2] === "--version") console.log("1.2.0");
else { console.log(JSON.stringify(process.argv.slice(2))); }`,
    );
    const result = initCli(scene, { arguments: ["--harness", "opencode"] });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), [
      "--prompt",
      "run `cloving init-prompt`",
    ]);
  }));

await test("CLV-209 start failure prints manual fallback and exits one", () =>
  withDoctor(async (scene) => {
    const file = await scene.program(
      "claude",
      `import { unlinkSync } from "node:fs";
unlinkSync(process.argv[1]); console.log("2.1.1 (Claude Code)");`,
    );
    const result = initCli(scene, { arguments: ["--harness", file] });
    assert.equal(result.status, 1);
    assert.ok(
      result.stderr.includes(
        "Open your agent in this repository and tell it: run `cloving init-prompt`.",
      ),
    );
  }));

await test("CLV-209 custom harness names use the default start form even for object property names", () =>
  withDoctor(async (scene) => {
    for (const name of ["constructor", "__proto__", "toString"]) {
      const file = await scene.program(
        name,
        'if (process.argv[2] === "--version") console.log("1.0.0"); else console.log(JSON.stringify(process.argv.slice(2)));',
      );
      const result = initCli(scene, { arguments: ["--harness", file] });
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(JSON.parse(result.stdout), [
        "run `cloving init-prompt`",
      ]);
    }
  }));

await test("CLV-209 init starts executable paths whose basenames contain spaces and an extension", () =>
  withDoctor(async (scene) => {
    const file = await scene.program(
      "My Agent.sh",
      'if (process.argv[2] === "--version") console.log("1.0.0"); else console.log(JSON.stringify(process.argv.slice(2)));',
    );
    const result = initCli(scene, { arguments: ["--harness", file] });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), ["run `cloving init-prompt`"]);
  }));

for (const kind of ["function", "alias"]) {
  await test(`CLV-209 init starts a Bash ${kind} from the interactive mode without a probe`, () =>
    withDoctor(async (scene) => {
      const file = await scene.program(
        "receiver",
        'if (process.argv[2] === "--version") console.log("1.0.0"); else { console.log(JSON.stringify(process.argv.slice(2))); process.exit(7); }',
      );
      await writeFile(
        join(scene.root, ".bashrc"),
        kind === "function"
          ? `custom() { "${file}" "$@"; }\n`
          : `alias custom='"${file}"'\n`,
      );
      const result = initCli(scene, {
        arguments: ["--harness", "shell:custom"],
        environment: { SHELL: "/bin/bash" },
      });
      assert.equal(result.status, 7, result.stderr);
      assert.deepEqual(JSON.parse(result.stdout), [
        "run `cloving init-prompt`",
      ]);
    }));
}

await test("CLV-209 a custom OpenCode executable keeps the generic start form", () =>
  withDoctor(async (scene) => {
    const file = await scene.program(
      "OpenCode",
      'if (process.argv[2] === "--version") console.log("1.0.0"); else console.log(JSON.stringify(process.argv.slice(2)));',
    );
    const result = initCli(scene, { arguments: ["--harness", file] });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), ["run `cloving init-prompt`"]);
  }));

function fixLine(stderr: string): string {
  const lines = stderr.trimEnd().split("\n");
  assert.equal(lines.length, 2, stderr);
  return lines[1] ?? "";
}

await test("G2 init without a terminal names the agent option in a fix line", () =>
  withDoctor((scene) => {
    const result = initCli(scene, { arguments: ["--local"] });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /^harness-not-selected\n/);
    assert.match(
      fixLine(result.stderr),
      /claude, codex, cursor-agent, gemini, grok or opencode.*: cloving init --local --harness claude$/,
    );
  }));

await test("G2 init with a missing agent says to install it or name another", () =>
  withDoctor((scene) => {
    for (const [harness, name] of [
      ["missing", "missing"],
      ["shell:missing", "missing"],
    ] as const) {
      const result = initCli(scene, { arguments: ["--harness", harness] });
      assert.equal(result.status, 2);
      assert.match(result.stderr, /^harness-unusable: not-found\n/);
      assert.equal(
        fixLine(result.stderr),
        `Install ${name} on the search path and log in, or name another agent: cloving init --harness <name or path>`,
      );
    }
  }));

await test("G2 init with an unusable agent version says what to check", () =>
  withDoctor(async (scene) => {
    const file = await scene.program(
      "claude",
      'console.log("Error: unavailable")',
    );
    const result = initCli(scene, {
      arguments: ["--factory", "--harness", file],
    });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /^harness-unusable: no-version\n/);
    assert.equal(
      fixLine(result.stderr),
      `Install a version of ${file} that Cloving supports, or name another agent: cloving init --factory --harness <name or path>`,
    );
  }));

await test("G2 init with an agent without a worker asks for a one-shot command", () =>
  withDoctor(async (scene) => {
    const file = await scene.program("amp", 'console.log("1.0")');
    const result = initCli(scene, {
      arguments: ["--local", "--harness", file],
    });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /^harness-no-worker: amp\n/);
    assert.equal(
      fixLine(result.stderr),
      `Save the one-shot command as a JSON list: cloving config set harness.name amp && cloving config set harness.turn '["${file}"]'; or run init in a terminal, or name a native agent: cloving init --local --harness claude`,
    );
    const script = join(scene.root, "agent.sh");
    await writeFile(script, '#!/bin/sh\n/usr/bin/touch "$HOME/ran"\n');
    await chmod(script, 0o755);
    const custom = initCli(scene, {
      arguments: ["--local", "--harness", script],
    });
    assert.equal(custom.status, 2);
    assert.match(custom.stderr, /^harness-no-worker: agent-agent-sh\n/);
    assert.equal(
      fixLine(custom.stderr),
      `Save the one-shot command as a JSON list: cloving config set harness.name agent-agent-sh && cloving config set harness.turn '["${script}"]'; or run init in a terminal, or name a native agent: cloving init --local --harness claude`,
    );
    assert.equal(existsSync(join(scene.root, "ran")), false);
  }));

await test("G2 a missing bun gets its own fix line for omp", () => {
  const options = {
    program: "npx cloving@1.0.0",
    harness: "codex",
    path: undefined,
  };
  assert.equal(
    initFix("harness-unusable: bun-not-found", { ...options, harness: "omp" }),
    "Install bun: https://bun.com/docs/installation (omp needs bun 1.4.4 or newer), then rerun: npx cloving@1.0.0 init --harness omp",
  );
  assert.equal(
    initFix("harness-unusable: bun-not-found", {
      ...options,
      harness: "/opt/bin/omp",
      path: "local",
    }),
    "Install bun: https://bun.com/docs/installation (omp needs bun 1.4.4 or newer), then rerun: npx cloving@1.0.0 init --local --harness /opt/bin/omp",
  );
});

await test("G2 each init refusal code has a fix line", () => {
  const options = {
    program: "npx cloving@1.0.0",
    harness: "codex",
    path: undefined,
  };
  for (const message of [
    "path-not-selected",
    "harness-not-selected",
    "harness-ambiguous",
    "harness-no-worker: codex",
    "harness-unusable: not-found",
    "harness-unusable: unsupported-version",
    "harness-unusable: probe-timeout",
  ])
    assert.match(
      initFix(message, options) ?? "",
      /: npx cloving@1\.0\.0 init /,
      message,
    );
  assert.equal(
    initFix("harness-ambiguous", options),
    "Name one file path, or shell:codex for your shell function or alias: npx cloving@1.0.0 init --harness <file path>",
  );
  assert.equal(
    initFix("harness-ambiguous", { ...options, harness: undefined }),
    "Name one file path, or shell:<name> for your shell function or alias: npx cloving@1.0.0 init --harness <file path>",
  );
  assert.equal(
    initFix("harness-unusable: unsupported-version", {
      ...options,
      harness: "/opt/bin/pi",
      path: "local",
    }),
    "Install pi 1.5.2 or a 1.7 release (/opt/bin/pi), or name another agent: npx cloving@1.0.0 init --local --harness <name or path>",
  );
  assert.equal(
    initFix("harness-unusable: no-version", { ...options, harness: "omp" }),
    "Install an omp 18 or 19 release, or name another agent: npx cloving@1.0.0 init --harness <name or path>",
  );
  assert.equal(
    initFix("harness-unusable: unsupported-version", {
      ...options,
      harness: "/opt/bin/omp",
    }),
    "Install an omp 18 or 19 release (/opt/bin/omp), or name another agent: npx cloving@1.0.0 init --harness <name or path>",
  );
  assert.equal(
    initFix("harness-unusable: no-version", {
      ...options,
      harness: "constructor",
    }),
    "Install a version of constructor that Cloving supports, or name another agent: npx cloving@1.0.0 init --harness <name or path>",
  );
  assert.equal(
    initFix("harness-unusable: probe-timeout", options),
    "Check that `codex --version` runs in this terminal, or name another agent: npx cloving@1.0.0 init --harness <name or path>",
  );
  assert.equal(initFix("local-preset-unavailable", options), undefined);
});
