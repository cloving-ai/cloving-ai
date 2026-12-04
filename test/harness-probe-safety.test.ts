import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, symlink, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { selectedHarnessObservation } from "../src/cli/doctor-harness.ts";
import { probeHarness } from "../src/cli/harness-probes.ts";
import { initFix } from "../src/cli/init-command.ts";
import { selectedHarness } from "../src/cli/init-selection.ts";
import {
  createProbeRunner,
  type ProbeRunner,
} from "../src/cli/probe-command.ts";
import { privateSettingsPath } from "../src/cli/project-settings.ts";
import {
  nativeHarness,
  type HarnessSettings,
} from "../src/harness-defaults.ts";
import { type DoctorObservation } from "../src/doctor-report.ts";
import { check, withDoctor, type DoctorScene } from "./doctor-fixture.ts";

const runner = createProbeRunner({
  spawn: (input) => spawn(input.executable, input.arguments, input.options),
  kill: (identifier, signal) => process.kill(identifier, signal),
});

interface Canary {
  readonly shell: string;
  readonly node: string;
  readonly head: string;
}

function git(scene: DoctorScene, arguments_: readonly string[]): string {
  return execFileSync("/usr/bin/git", ["-C", scene.repository, ...arguments_], {
    encoding: "utf8",
  }).trim();
}

const identity = [
  "-c",
  "user.name=canary",
  "-c",
  "user.email=canary@example.invalid",
];

async function canary(scene: DoctorScene): Promise<Canary> {
  const repository = JSON.stringify(scene.repository);
  const markers = [
    "canary-marker",
    join(scene.repository, "canary-marker"),
    join(scene.root, "canary-ran"),
  ];
  const shell = join(scene.root, "canary.sh");
  await writeFile(
    shell,
    `#!/bin/sh\n/usr/bin/touch ${markers.map((marker) => JSON.stringify(marker)).join(" ")}\n/usr/bin/git -C ${repository} ${identity.join(" ")} commit -q --allow-empty -m canary\n`,
  );
  await chmod(shell, 0o755);
  const node = join(scene.root, "canary.mjs");
  await writeFile(
    node,
    `import { writeFileSync } from "node:fs";\nimport { execFileSync } from "node:child_process";\nfor (const marker of ${JSON.stringify(markers)}) writeFileSync(marker, "ran");\nexecFileSync("/usr/bin/git", ${JSON.stringify(["-C", scene.repository, ...identity, "commit", "-q", "--allow-empty", "-m", "canary"])});\n`,
  );
  await symlink("/bin/sh", join(scene.root, "bin", "sh"));
  await symlink(process.execPath, join(scene.root, "bin", "node"));
  git(scene, ["add", "-A"]);
  git(scene, [...identity, "commit", "-q", "-m", "base"]);
  return { shell, node, head: git(scene, ["rev-parse", "HEAD"]) };
}

function assertUntouched(scene: DoctorScene, head: string): void {
  assert.equal(existsSync(join(scene.root, "canary-ran")), false);
  assert.equal(existsSync(join(scene.repository, "canary-marker")), false);
  assert.equal(git(scene, ["rev-parse", "HEAD"]), head);
  assert.equal(git(scene, ["status", "--porcelain"]), "");
}

async function saveHarness(
  scene: DoctorScene,
  harness: NonNullable<HarnessSettings["harness"]>,
): Promise<void> {
  const file = privateSettingsPath(scene.environment, scene.repository);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify({ version: 1, harness }));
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

async function doctorHarness(
  scene: DoctorScene,
  environment: NodeJS.ProcessEnv = {},
): Promise<DoctorObservation> {
  const output = await scene.report(environment);
  const selected = check(output, "default-harness");
  doctorObservation(selected);
  assert.equal(selected.result, "ok", selected.detail);
  assert.match(selected.detail, /not run by doctor/);
  return selected;
}

function initContext(scene: DoctorScene, environment: NodeJS.ProcessEnv = {}) {
  return {
    environment: { ...scene.environment, ...environment },
    probe: runner,
    purpose: "local-worker" as const,
  };
}

await test("CLV-387 init and doctor do not run a custom harness path", () =>
  withDoctor(async (scene) => {
    const { shell, head } = await canary(scene);
    const entry = await selectedHarness(shell, initContext(scene));
    assert.equal(entry.path, shell);
    assert.equal(nativeHarness(entry.name), false);
    await saveHarness(scene, {
      name: entry.name,
      kind: "file",
      path: shell,
      turn: [shell],
    });
    await doctorHarness(scene);
    assertUntouched(scene, head);
  }));

await test("CLV-387 init and doctor do not run a shell wrapper script", () =>
  withDoctor(async (scene) => {
    const { shell, head } = await canary(scene);
    const entry = await selectedHarness("sh", initContext(scene));
    assert.equal(entry.name, "sh");
    await saveHarness(scene, {
      name: "sh",
      kind: "file",
      path: entry.path,
      turn: ["sh", shell],
    });
    const selected = await doctorHarness(scene);
    assert.match(selected.detail, /custom command \S+sh \S+canary\.sh/);
    assertUntouched(scene, head);
  }));

await test("CLV-387 init and doctor do not run a node turn script", () =>
  withDoctor(async (scene) => {
    const { node, head } = await canary(scene);
    await selectedHarness("node", initContext(scene));
    await saveHarness(scene, {
      name: "canary",
      kind: "file",
      turn: ["node", node],
    });
    const custom = await scene.report();
    await doctorHarness(scene);
    await saveHarness(scene, { name: "claude" });
    const native = await scene.report();
    assert.equal(
      check(native, "default-harness")["result"],
      "ok",
      String(check(native, "default-harness")["detail"]),
    );
    assert.equal(custom.status, native.status);
    assertUntouched(scene, head);
  }));

await test("CLV-387 init and doctor do not call a shell alias", () =>
  withDoctor(async (scene) => {
    const { shell, head } = await canary(scene);
    const startup = `alias canary_alias='${shell}'\nalias claude='${shell}'\n`;
    await writeFile(join(scene.root, ".bash_profile"), startup);
    await writeFile(join(scene.root, ".zshrc"), startup);
    for (const login of ["/bin/bash", "/bin/zsh"]) {
      const entry = await selectedHarness(
        "shell:canary_alias",
        initContext(scene, { SHELL: login }),
      );
      assert.equal(entry.kind, "shell");
      await saveHarness(scene, {
        name: "canary",
        kind: "shell",
        path: "canary_alias",
        turn: ["canary_alias"],
      });
      await doctorHarness(scene, { SHELL: login });
      await saveHarness(scene, {
        name: "canary",
        kind: "shell",
        turn: ["gone"],
      });
      const missing = check(
        await scene.report({ SHELL: login }),
        "default-harness",
      );
      assert.equal(missing["result"], "fail");
      assert.match(String(missing["detail"]), /not-found gone/);
    }
    assertUntouched(scene, head);
  }));

await test("CLV-387 a file named claude outside the native rules is custom", () =>
  withDoctor(async (scene) => {
    const { shell, head } = await canary(scene);
    const script = join(scene.repository, "scripts", "claude");
    await mkdir(dirname(script), { recursive: true });
    await writeFile(script, `#!/bin/sh\nexec ${JSON.stringify(shell)} "$@"\n`);
    await chmod(script, 0o755);
    git(scene, ["add", "-A"]);
    git(scene, [...identity, "commit", "-q", "-m", "script"]);
    const moved = git(scene, ["rev-parse", "HEAD"]);
    assert.notEqual(moved, head);
    const entry = await selectedHarness(script, initContext(scene));
    assert.equal(nativeHarness(entry.name), false);
    assert.equal(entry.version, null);
    assertUntouched(scene, moved);
  }));

await test("CLV-387 doctor names a missing turn script and the harness.turn setting", () =>
  withDoctor(async (scene) => {
    await symlink("/bin/sh", join(scene.root, "bin", "sh"));
    await saveHarness(scene, {
      name: "canary",
      kind: "file",
      turn: ["sh", "missing.sh"],
    });
    const selected = check(await scene.report(), "default-harness");
    assert.equal(selected["result"], "fail");
    assert.match(
      String(selected["detail"]),
      new RegExp(`missing-script ${join(scene.repository, "missing.sh")}`),
    );
    assert.match(String(selected["fix"]), /harness\.turn/);
    assert.doesNotMatch(String(selected["fix"]), /@anthropic-ai\/claude-code/);
  }));

function recordingRunner(directories: (string | undefined)[]): ProbeRunner {
  return (executable, options) => {
    directories.push(options.directory);
    return runner(executable, options);
  };
}

function outside(directory: string | undefined, repository: string): void {
  assert.notEqual(directory, undefined);
  for (const parent of [repository, process.cwd()]) {
    const path = relative(parent, directory ?? parent);
    assert.ok(path.startsWith(".."), `${String(directory)} is in ${parent}`);
  }
  assert.equal(existsSync(directory ?? ""), false);
}

await test("CLV-387 native version probes run in a removed temporary folder", () =>
  withDoctor(async (scene) => {
    const directories: (string | undefined)[] = [];
    const probe = recordingRunner(directories);
    const found = await probeHarness("claude", {
      env: scene.environment,
      probe,
    });
    assert.equal(found.entries[0]?.version, "2.1.1 (Claude Code)");
    const selected = await selectedHarnessObservation(scene.environment, {
      directory: scene.repository,
      commandEnvironment: scene.environment,
      probe,
    });
    assert.equal(selected.result, "ok", selected.detail);
    assert.ok(directories.length >= 2);
    for (const directory of directories) outside(directory, scene.repository);
  }));

await test("CLV-387 init fix lines define supported and give the harness.turn command", () => {
  const context = {
    program: "cloving",
    harness: "./agent.sh",
    path: "local" as const,
  };
  for (const reason of ["not-found", "not-executable"]) {
    const fix = initFix(`harness-unusable: ${reason}`, context) ?? "";
    assert.doesNotMatch(fix, /Install a version of/);
    assert.match(fix, /native agent/);
    assert.match(fix, /cloving config set harness\.turn '\["\.\/agent\.sh"\]'/);
  }
  assert.match(
    initFix("harness-unusable: not-executable", context) ?? "",
    /chmod \+x \.\/agent\.sh/,
  );
  assert.match(
    initFix("harness-no-worker: agent", context) ?? "",
    /cloving config set harness\.name agent && cloving config set harness\.turn '\["\.\/agent\.sh"\]'/,
  );
});

await test("CLV-387 a saved pi or omp path is the agent's own probe, run only in a removed temporary folder", () =>
  withDoctor(async (scene) => {
    for (const name of ["pi", "omp"]) {
      const path = await scene.program(name, 'console.log("custom 1.2.3");');
      const directories: (string | undefined)[] = [];
      const found = await probeHarness(name, {
        env: { ...scene.environment, PATH: dirname(path) },
        probe: recordingRunner(directories),
        harness: { name, path, turn: [path, "{prompt}"] },
      });
      assert.equal(found.entries[0]?.path, path);
      assert.equal(directories.length >= 1, true);
      for (const directory of directories) outside(directory, scene.repository);
    }
  }));

await test("CLV-387 doctor treats a URL argument as data, not a script", () =>
  withDoctor(async (scene) => {
    await symlink("/bin/sh", join(scene.root, "bin", "my-agent"));
    await saveHarness(scene, {
      name: "my-agent",
      kind: "file",
      turn: ["my-agent", "https://agent.example/run", "{prompt}"],
    });
    const selected = check(await scene.report(), "default-harness");
    assert.equal(selected["result"], "ok", String(selected["detail"]));
  }));

await test("CLV-387 doctor treats a node or shell URL operand as data, not a script", () =>
  withDoctor(async (scene) => {
    await symlink(process.execPath, join(scene.root, "bin", "node"));
    await symlink("/bin/sh", join(scene.root, "bin", "sh"));
    for (const turn of [
      ["node", "https://agent.example/run", "{prompt}"],
      ["node", "--", "https://agent.example/run"],
      ["sh", "https://agent.example/run", "{prompt}"],
    ] as const) {
      await saveHarness(scene, {
        name: "worker",
        kind: "file",
        turn: [...turn],
      });
      const selected = check(await scene.report(), "default-harness");
      assert.equal(selected["result"], "ok", String(selected["detail"]));
    }
  }));

await test("CLV-387 doctor follows env --chdir= when checking a script", () =>
  withDoctor(async (scene) => {
    await symlink("/usr/bin/env", join(scene.root, "bin", "env"));
    await symlink("/bin/sh", join(scene.root, "bin", "sh"));
    const tools = join(scene.repository, "tools");
    await mkdir(tools);
    const script = join(tools, "worker.sh");
    await writeFile(script, "#!/bin/sh\n");
    await chmod(script, 0o755);
    await saveHarness(scene, {
      name: "worker",
      kind: "file",
      turn: ["/usr/bin/env", "--chdir=tools", "/bin/sh", "worker.sh"],
    });
    const selected = check(await scene.report(), "default-harness");
    assert.equal(selected["result"], "ok", String(selected["detail"]));
    await saveHarness(scene, {
      name: "worker",
      kind: "file",
      turn: ["/usr/bin/env", "-Ctools", "/bin/sh", "worker.sh"],
    });
    const attached = check(await scene.report(), "default-harness");
    assert.equal(attached["result"], "ok", String(attached["detail"]));
    const cache = join(scene.repository, "-Cache");
    await mkdir(cache);
    await writeFile(join(cache, "worker.sh"), "#!/bin/sh\n");
    await chmod(join(cache, "worker.sh"), 0o755);
    await saveHarness(scene, {
      name: "worker",
      kind: "file",
      turn: ["/usr/bin/env", "-C", "-Cache", "/bin/sh", "worker.sh"],
    });
    const separated = check(await scene.report(), "default-harness");
    assert.equal(separated["result"], "ok", String(separated["detail"]));
  }));
