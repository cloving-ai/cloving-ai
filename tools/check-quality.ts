import {
  assertCheckCoverage,
  checkProject,
  checkProjectTestShard,
  writeProjectReport,
} from "../quality/project.ts";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { inspectGenerated } from "../quality/generated-output.ts";
import { proposedModulePolicy } from "../quality/module-policy.ts";
import { checkNpmInputs } from "../quality/npm-inputs.ts";
import { productStepExports } from "../quality/product-steps.ts";
import { parseCheckTimeFactor } from "../quality/test-execution.ts";
import {
  checkTimeWarnings,
  parseChangedPaths,
  parseStaticChecks,
  parseTestCoverage,
  parseTestSet,
  parseTestShard,
  runCommand,
  runSupervisedCommand,
  type CheckTiming,
} from "../quality/command.ts";

const timeFactor = parseCheckTimeFactor(
  process.env["CLOVING_CHECK_TIME_FACTOR"],
);
const shard = process.env["CLOVING_TEST_SHARD"];
const selected = parseTestShard(shard);
const testSet = parseTestSet(process.env["CLOVING_TEST_SET"]);
if (testSet === "platform" && !selected)
  throw new Error("CLOVING_TEST_SET=platform needs CLOVING_TEST_SHARD");
const changedFile = process.env["CLOVING_CHANGED_PATHS"];
const changed =
  changedFile === undefined
    ? {}
    : { changedPaths: parseChangedPaths(readFileSync(changedFile, "utf8")) };
const coverage = selected
  ? parseTestCoverage(process.env["CLOVING_TEST_COVERAGE"])
  : "on";
const staticChecks = selected
  ? parseStaticChecks(process.env["CLOVING_STATIC_CHECKS"])
  : "on";
const timings: CheckTiming[] = [];
const commandOptions = { timings };

async function shardSources(): Promise<string[]> {
  const output = await runSupervisedCommand(
    {
      check: "static-checks",
      executable: process.execPath,
      arguments: [
        "--max-old-space-size=4096",
        resolve(import.meta.dirname, "check-quality-sources.ts"),
      ],
      directory: process.cwd(),
      timeoutMilliseconds: 600000 * timeFactor,
    },
    commandOptions,
  );
  const report: unknown = JSON.parse(output);
  if (
    !Array.isArray(report) ||
    !report.every((item: unknown) => typeof item === "string")
  )
    throw new Error("invalid-shard-check-report");
  return report;
}

async function checkQualityShard(test: {
  readonly shard: string;
  readonly index: number;
}): Promise<void> {
  const sources =
    test.index === 1 && staticChecks === "on" ? await shardSources() : [];
  const generated = await inspectGenerated(process.cwd());
  const result = await checkProjectTestShard(process.cwd(), {
    timeFactor,
    shard: test.shard,
    testSet,
    ...changed,
    coverage,
    ...(coverage === "off"
      ? {}
      : {
          coverageDirectory:
            process.env["CLOVING_COVERAGE_DIRECTORY"] ?? "coverage/shard",
        }),
    commandOptions,
    generated: generated.outputs,
    architecture: proposedModulePolicy(process.cwd()),
    stepExports: {},
  });
  const completed = [...sources, ...result.completed];
  if (test.index === 1 && staticChecks === "on") assertCheckCoverage(completed);
  const report = {
    ...result,
    completed,
    timings,
    warnings: checkTimeWarnings(timings),
  };
  writeProjectReport(report);
}

async function checkQuality(): Promise<void> {
  if (!selected || selected.index === 1)
    await checkNpmInputs(process.cwd(), commandOptions);
  runCommand(
    {
      check: "test-build",
      executable: "npm",
      arguments: ["run", "build"],
      directory: process.cwd(),
      timeoutMilliseconds: 60000 * timeFactor,
    },
    commandOptions,
  );
  if (selected && shard) {
    await checkQualityShard({ shard, index: selected.index });
    return;
  }
  const generated = await inspectGenerated(process.cwd());
  const result = await checkProject(process.cwd(), {
    timeFactor,
    ...changed,
    commandOptions,
    generated: generated.outputs,
    architecture: proposedModulePolicy(process.cwd()),
    stepExports: await productStepExports(process.cwd()),
  });
  writeProjectReport(result);
}

try {
  await checkQuality();
} catch (error) {
  console.error(error);
  writeProjectReport({ timings, warnings: checkTimeWarnings(timings) });
  process.exitCode = 1;
}
