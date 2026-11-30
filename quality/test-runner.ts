import { mkdtempSync, rmSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "node:test";
import type { TestEvent } from "node:test/reporters";
import { parseTestConcurrency } from "./test-execution.ts";
import reportDurations from "./test-duration-reporter.ts";
import reportTests, { withProgress } from "./test-reporter.ts";

const [reporterArgument, concurrencyArgument, ...files] = process.argv.slice(2);
if (
  files.length === 0 ||
  !concurrencyArgument?.startsWith("--test-concurrency=") ||
  !["--test-reporter=gate", "--test-reporter=durations"].includes(
    reporterArgument ?? "",
  )
)
  throw new Error("invalid-test-runner-arguments");
const concurrency = parseTestConcurrency(
  concurrencyArgument.slice("--test-concurrency=".length),
  availableParallelism(),
);
const progressFile = process.env["CLOVING_TEST_PROGRESS_FILE"];
const report =
  reporterArgument === "--test-reporter=durations"
    ? reportDurations
    : reportTests;
const reporter = (source: AsyncIterable<TestEvent>): AsyncGenerator<string> =>
  report(progressFile ? withProgress(source, progressFile) : source);
const candidatePackages = mkdtempSync(
  join(tmpdir(), "cloving-candidate-packages-"),
);
process.env["CLOVING_CANDIDATE_PACKAGES"] = candidatePackages;
const controller = new AbortController();
const interrupt = (): void => {
  process.exitCode = 1;
  controller.abort();
};
process.once("SIGINT", interrupt);
process.once("SIGTERM", interrupt);
try {
  for await (const chunk of reporter(
    run({
      files,
      concurrency,
      isolation: "process",
      signal: controller.signal,
    }).on("test:summary", (summary) => {
      if (!summary.success) process.exitCode = 1;
    }),
  ))
    process.stdout.write(chunk);
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  process.off("SIGINT", interrupt);
  process.off("SIGTERM", interrupt);
  rmSync(candidatePackages, { recursive: true, force: true });
}
