import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { privateSettingsPath } from "../src/cli/project-settings.ts";
import { check, withDoctor } from "./doctor-fixture.ts";

await test("CLV-387 doctor only runs the executable check for an ordinary program with a path argument", () =>
  withDoctor(async (scene) => {
    const marker = join(scene.root, "canary-ran");
    const program = join(scene.root, "bin", "my-agent");
    await writeFile(
      program,
      `#!/bin/sh\n/usr/bin/touch ${JSON.stringify(marker)}\n`,
    );
    await chmod(program, 0o755);
    const file = privateSettingsPath(scene.environment, scene.repository);
    await mkdir(dirname(file), { recursive: true });
    for (const operand of ["tools/run", "dir/worker.sh", "./missing.sh"]) {
      const harness = {
        name: "my-agent",
        kind: "file",
        turn: ["my-agent", operand, "{prompt}"],
      };
      await writeFile(file, JSON.stringify({ version: 1, harness }));
      const selected = check(await scene.report(), "default-harness");
      assert.equal(selected["result"], "ok", String(selected["detail"]));
      assert.doesNotMatch(String(selected["detail"]), /missing-script/);
      assert.match(String(selected["detail"]), /not run by doctor/);
    }
    assert.equal(existsSync(marker), false);
  }));
