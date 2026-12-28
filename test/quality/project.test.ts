import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { format } from "prettier";
import {
  assertCheckCoverage,
  checkProject,
  requiredChecks,
  writeProjectReport,
} from "../../quality/project.ts";
import { withFiles } from "./files-fixture.ts";
import { assertTestFailure } from "./test-failure-fixture.ts";

const valid =
  "export function double(value: number): number { return value * 2; }";
const testSource =
  'import assert from "node:assert/strict"; import { test } from "node:test"; import { double } from "./main.ts"; await test("doubles", () => { assert.equal(double(2), 4); });';

async function checkFixture(
  directory: string,
  timing?: {
    readonly clock: () => number;
    readonly timeFactor?: number;
  },
) {
  return await checkProject(directory, {
    ...(timing
      ? {
          commandOptions: { clock: timing.clock },
          timeFactor: timing.timeFactor ?? 1,
        }
      : {}),
    architecture: {
      roles: {
        [resolve(directory, "main.ts")]: "pure",
        [resolve(directory, "main.test.ts")]: "test",
        "node:test": "test-runtime",
        "node:assert/strict": "test-runtime",
      },
      allowed: { pure: ["pure"], test: ["pure", "test-runtime"] },
      forbiddenReachability: {},
    },
    stepExports: {},
  });
}

async function fixtureFiles(source: string): Promise<Record<string, string>> {
  return {
    "package.json": '{"type":"module"}',
    "tsconfig.json": JSON.stringify({
      extends: resolve("tsconfig.json"),
      compilerOptions: {
        rootDir: ".",
        typeRoots: [resolve("node_modules/@types")],
      },
      include: ["**/*"],
      exclude: [],
    }),
    "main.ts": await format(source, { parser: "typescript" }),
    "main.test.ts": await format(testSource, { parser: "typescript" }),
  };
}

await test("QG-01 executes every analyzer and the actual fixture test suite", async () => {
  await withFiles(await fixtureFiles(valid), async (directory) => {
    const result = await checkFixture(directory);
    assert.equal(result.files.length, 2);
    assert.deepEqual(result.completed, requiredChecks);
  });
});

await test("CLV-230 the gate removes the coverage folder of a stopped gate before its tests", async () => {
  const stale = mkdtempSync(join(tmpdir(), "cloving-test-coverage-"));
  const old = new Date(Date.now() - 7 * 60 * 60 * 1000);
  utimesSync(stale, old, old);
  try {
    await withFiles(await fixtureFiles(valid), async (directory) => {
      await checkFixture(directory);
    });
    assert.equal(existsSync(stale), false);
  } finally {
    rmSync(stale, { recursive: true, force: true });
  }
});

await test("CLV-152 reports a near-limit test run without failing the gate", async () => {
  await withFiles(await fixtureFiles(valid), async (directory) => {
    const ticks = [0, 100, 100, 520100, 520100, 520200];
    const result = await checkFixture(directory, {
      clock: () => {
        const tick = ticks.shift();
        assert.notEqual(tick, undefined);
        return tick ?? 0;
      },
    });
    assert.deepEqual(result.timings, [
      { check: "clones", elapsedMilliseconds: 100, timeoutMilliseconds: 30000 },
      {
        check: "tests",
        elapsedMilliseconds: 520000,
        timeoutMilliseconds: 600000,
      },
      {
        check: "coverage",
        elapsedMilliseconds: 100,
        timeoutMilliseconds: 60000,
      },
    ]);
    assert.deepEqual(result.warnings, [
      "tests used 520 s of 600 s (87 percent)",
    ]);
    assert.deepEqual(result.completed, requiredChecks);
    assert.deepEqual(ticks, []);
  });
});

for (const [timeFactor, tests, coverage, warnings] of [
  [1, 300000, 100, []],
  [1, 300000, 52000, ["coverage used 52 s of 60 s (87 percent)"]],
  [3, 1560000, 100, ["tests used 1560 s of 1800 s (87 percent)"]],
] as const) {
  await test(`CLV-152 scales the clones limit and reports tests at ${String(tests)} ms and coverage at ${String(coverage)} ms with factor ${String(timeFactor)}`, async () => {
    await withFiles(await fixtureFiles(valid), async (directory) => {
      const ticks = [
        0,
        100,
        100,
        100 + tests,
        100 + tests,
        100 + tests + coverage,
      ];
      const result = await checkFixture(directory, {
        timeFactor,
        clock: () => {
          const tick = ticks.shift();
          assert.notEqual(tick, undefined);
          return tick ?? 0;
        },
      });
      assert.deepEqual(result.timings, [
        {
          check: "clones",
          elapsedMilliseconds: 100,
          timeoutMilliseconds: 30000 * timeFactor,
        },
        {
          check: "tests",
          elapsedMilliseconds: tests,
          timeoutMilliseconds: 600000 * timeFactor,
        },
        {
          check: "coverage",
          elapsedMilliseconds: coverage,
          timeoutMilliseconds: 60000 * timeFactor,
        },
      ]);
      assert.deepEqual(result.warnings, warnings);
      assert.deepEqual(result.completed, requiredChecks);
      assert.deepEqual(ticks, []);
    });
  });
}

await test("CLV-152 prints time warnings after the machine-readable report", () => {
  const warnings = ["tests used 520 s of 600 s (87 percent)"];
  const report = { files: [], completed: [], timings: [], warnings };
  const output: string[] = [];
  const writer = {
    stdout: {
      write: (text: string) => {
        output.push(`stdout:${text}`);
        return true;
      },
    },
    stderr: {
      write: (text: string) => {
        output.push(`stderr:${text}`);
        return true;
      },
    },
  };
  writeProjectReport(report, writer);
  writeProjectReport({ ...report, warnings: [] }, writer);
  assert.deepEqual(output, [
    `stdout:${JSON.stringify(report, null, 2)}\n`,
    `stderr:Warning: ${String(warnings[0])}\n`,
    `stdout:${JSON.stringify({ ...report, warnings: [] }, null, 2)}\n`,
  ]);
});

for (const [name, addition, message] of [
  [
    "typed lint",
    'export const unsafe = JSON.parse("1");',
    /no-unsafe-assignment/,
  ],
  [
    "structure",
    "export function identity(flag: boolean): boolean { return flag; }",
    /no-boolean-parameter/,
  ],
] as const) {
  await test(`QG-01 integrated ${name} rejection names its rule`, async () => {
    await withFiles(await fixtureFiles(valid + addition), async (directory) => {
      await assert.rejects(checkFixture(directory), message);
    });
  });
}

await test("QG-01 rejects unformatted source and a failing behavior test", async () => {
  const unformatted = await fixtureFiles(valid);
  unformatted["main.ts"] = valid;
  await withFiles(unformatted, async (directory) => {
    await assert.rejects(checkFixture(directory), /format/i);
  });
  const failing = await fixtureFiles(valid.replace("value * 2", "value * 3"));
  await withFiles(failing, async (directory) => {
    await assertTestFailure(async () => {
      await checkFixture(directory);
    });
  });
});

await test("QG-10 rejects omitted checks and empty test discovery", async () => {
  assert.throws(() => {
    assertCheckCoverage(requiredChecks.slice(1));
  }, /missing or repeated/i);
  const files = await fixtureFiles(valid);
  delete files["main.test.ts"];
  await withFiles(files, async (directory) => {
    await assert.rejects(checkFixture(directory), /empty test inventory/i);
  });
});

await test("QG-10 rejects a test file that declares no tests", async () => {
  const files = await fixtureFiles(valid);
  files["main.test.ts"] = "export {};\n";
  await withFiles(files, async (directory) => {
    await assert.rejects(checkFixture(directory), /no completed tests/i);
  });
});

await test("QG-08 integrated suppression inventory rejects a locally ineffective directive", async () => {
  await withFiles(
    await fixtureFiles(valid + "\n// eslint-disable\n"),
    async (directory) => {
      await assert.rejects(checkFixture(directory), /unapproved-suppression/);
    },
  );
});

await test("QG-07 compiler exclusions cannot conceal generated-header source", async () => {
  const files = await fixtureFiles(valid);
  files["dist/hidden.ts"] = "/* generated */ export const hidden = 1;\n";
  files["tsconfig.json"] = JSON.stringify({
    extends: resolve("tsconfig.json"),
    compilerOptions: {
      rootDir: ".",
      typeRoots: [resolve("node_modules/@types")],
    },
    include: ["main.ts", "main.test.ts"],
    exclude: ["dist"],
  });
  await withFiles(files, async (directory) => {
    await assert.rejects(
      checkFixture(directory),
      /Compiler inventory does not match/,
    );
  });
});

await test("QG-18 integrated checks reject conditional assertions before executing tests", async () => {
  const files = await fixtureFiles(valid);
  files["main.test.ts"] = await format(
    'import assert from "node:assert/strict"; import { test } from "node:test"; await test("conditional", () => { if (process.env["UNSET"]) assert.ok(false); });',
    { parser: "typescript" },
  );
  await withFiles(files, async (directory) => {
    await assert.rejects(checkFixture(directory), /conditional-test-evidence/);
  });
});

await test("QG-06 integrated architecture rejects an ambient effect in a mapped pure source", async () => {
  await withFiles(
    await fixtureFiles(valid + " export const stamp = Date.now();"),
    async (directory) => {
      await assert.rejects(
        checkProject(directory, {
          architecture: {
            roles: {
              [resolve(directory, "main.ts")]: "pure",
              [resolve(directory, "main.test.ts")]: "test",
              "node:test": "test-runtime",
              "node:assert/strict": "test-runtime",
            },
            allowed: { pure: ["pure"], test: ["pure", "test-runtime"] },
            forbiddenReachability: {},
          },
          stepExports: {},
        }),
        /restricted-effect/,
      );
    },
  );
});

await test("QG-18 integrated checks reject an untested production function", async () => {
  await withFiles(
    await fixtureFiles(
      valid +
        " export function untouched(value: number): number { return value + 3; }",
    ),
    async (directory) => {
      await assert.rejects(
        checkFixture(directory),
        /insufficient-production-coverage/,
      );
    },
  );
});
