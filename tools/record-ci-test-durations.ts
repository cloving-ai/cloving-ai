import { readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { inspectGenerated } from "../quality/generated-output.ts";
import { sourceFiles } from "../quality/source-files.ts";

const progressEnd = / end (\S+) (\d+(?:\.\d+)?) s\r?$/;

function samplesFromLogs(
  logs: readonly string[],
  tests: ReadonlySet<string>,
): Map<string, number[]> {
  const samples = new Map<string, number[]>();
  for (const log of logs)
    for (const line of readFileSync(log, "utf8").split("\n")) {
      const match = progressEnd.exec(line);
      const path = match?.[1];
      const seconds = Number(match?.[2]);
      if (path === undefined || !tests.has(path)) continue;
      samples.set(path, [...(samples.get(path) ?? []), seconds]);
    }
  return samples;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((first, second) => first - second);
  const middle = Math.floor(sorted.length / 2);
  const value =
    sorted.length % 2 === 1
      ? (sorted[middle] ?? 0)
      : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
  return Math.round(value * 10) / 10;
}

const directory = process.cwd();
const logs = process.argv.slice(2);
if (logs.length === 0)
  throw new Error("usage: record-ci-test-durations <job log>...");
const generated = await inspectGenerated(directory);
const files = await sourceFiles(directory, { generated: generated.outputs });
const tests = files
  .filter((file) => /\.test\.(?:ts|mts|cts|js|mjs|cjs)$/.test(file))
  .map((file) => relative(directory, file))
  .sort();
const samples = samplesFromLogs(logs, new Set(tests));
const recordPath = join(directory, "quality/test-durations.json");
const previous: unknown = JSON.parse(readFileSync(recordPath, "utf8"));
const durations: Record<string, number> = {};
const untimed: string[] = [];
for (const path of tests) {
  const times = samples.get(path);
  const prior: unknown =
    previous !== null && typeof previous === "object"
      ? Reflect.get(previous, path)
      : undefined;
  if (times === undefined) untimed.push(path);
  if (times !== undefined) durations[path] = median(times);
  else if (typeof prior === "number") durations[path] = prior;
}
if (untimed.length > 0)
  process.stderr.write(
    `No CI time, kept the previous entry if any: ${untimed.join(", ")}\n`,
  );
writeFileSync(recordPath, JSON.stringify(durations, null, 2) + "\n");
