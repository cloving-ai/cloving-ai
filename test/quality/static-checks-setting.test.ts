import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { testMilliseconds } from "../test-timing.ts";
import { withFiles } from "./files-fixture.ts";
import { runtimeGate } from "./gate-fixture.ts";

for (const [setting, included] of [
  [undefined, true],
  ["on", true],
  ["off", false],
] as const)
  await test(`a first shard takes its static checks from CLOVING_STATIC_CHECKS=${String(setting)}`, async () => {
    await withFiles(await runtimeGate(), (directory) => {
      const result = spawnSync(process.execPath, ["tools/check-quality.ts"], {
        cwd: directory,
        env: {
          ...process.env,
          CLOVING_CHECK_TIME_FACTOR: "1",
          CLOVING_TEST_SHARD: "1/2",
          ...(setting === undefined ? {} : { CLOVING_STATIC_CHECKS: setting }),
        },
        encoding: "utf8",
        timeout: testMilliseconds(10_000),
      });
      assert.equal(result.error, undefined);
      assert.equal(result.status, 0, result.stderr);
      const report: unknown = JSON.parse(result.stdout);
      assert.ok(report && typeof report === "object" && "timings" in report);
      assert.ok(Array.isArray(report.timings));
      const expected = ["npm-inputs", "test-build"];
      if (included) expected.push("static-checks");
      assert.deepEqual(
        report.timings.map((timing: unknown) => {
          assert.ok(timing && typeof timing === "object" && "check" in timing);
          return timing.check;
        }),
        expected,
      );
    });
  });

await test("a shard refuses an unknown CLOVING_STATIC_CHECKS value, and the local gate ignores it", async () => {
  await withFiles(await runtimeGate(), (directory) => {
    const shard = spawnSync(process.execPath, ["tools/check-quality.ts"], {
      cwd: directory,
      env: {
        ...process.env,
        CLOVING_CHECK_TIME_FACTOR: "1",
        CLOVING_TEST_SHARD: "1/2",
        CLOVING_STATIC_CHECKS: "no",
      },
      encoding: "utf8",
      timeout: testMilliseconds(10_000),
    });
    assert.equal(shard.error, undefined);
    assert.equal(shard.status, 1);
    assert.match(shard.stderr, /CLOVING_STATIC_CHECKS must be on or off/);
    const local = spawnSync(process.execPath, ["tools/check-quality.ts"], {
      cwd: directory,
      env: {
        ...process.env,
        CLOVING_CHECK_TIME_FACTOR: "1",
        CLOVING_STATIC_CHECKS: "no",
      },
      encoding: "utf8",
      timeout: testMilliseconds(10_000),
    });
    assert.equal(local.error, undefined);
    assert.equal(local.status, 0, local.stderr);
  });
});
