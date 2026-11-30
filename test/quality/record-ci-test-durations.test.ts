import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { runCommand } from "../../quality/command.ts";
import { withFiles } from "./files-fixture.ts";

const passing =
  'import { test } from "node:test"; await test("passes", () => {});';

function record(
  directory: string,
  logs: Readonly<Record<string, string>>,
): Promise<void> {
  return withFiles(logs, (folder) => {
    runCommand({
      executable: process.execPath,
      arguments: [
        resolve("tools/record-ci-test-durations.ts"),
        ...Object.keys(logs).map((name) => join(folder, name)),
      ],
      directory,
      timeoutMilliseconds: 10000,
    });
  });
}

function jobLog(job: string, ends: readonly string[]): string {
  return [
    `${job}\tSet up job\t2026-11-30T14:07:21.7129562Z ##[group]Runner Image`,
    ...ends.map(
      (end) =>
        `${job}\tRun : > "$CLOVING_TEST_PROGRESS_FILE"\t2026-11-30T14:08:53.3735121Z end ${end}`,
    ),
    `${job}\tComplete job\t2026-11-30T14:25:37.2708147Z Cleaning up orphan processes`,
  ].join("\n");
}

await test("the CI record command writes the median seconds of each test file from job logs", async () => {
  await withFiles(
    {
      "quality/test-durations.json": '{"test/stale.test.ts":999}\n',
      "test/a.test.ts": passing,
      "test/nested/b.test.ts": passing,
      "templates/t/t.test.ts": passing,
    },
    async (directory) => {
      await record(directory, {
        "one.log": jobLog("quality_linux_node (26.9.0, 1)", [
          "test/a.test.ts 10.0 s",
          "test/nested/b.test.ts 2.5 s",
          "main.test.ts 40.0 s",
        ]),
        "two.log": jobLog("quality_linux_node (26.9.0, 2)", [
          "test/a.test.ts 30.0 s",
          "templates/t/t.test.ts 0.4 s",
          "test/stale.test.ts 50.0 s",
        ]),
        "three.log": jobLog("quality_macos (1)", [
          "test/a.test.ts 14.0 s",
          "test/nested/b.test.ts 3.5 s",
        ]),
      });
      const text = readFileSync(
        join(directory, "quality/test-durations.json"),
        "utf8",
      );
      assert.equal(
        text,
        JSON.stringify(
          {
            "templates/t/t.test.ts": 0.4,
            "test/a.test.ts": 14,
            "test/nested/b.test.ts": 3,
          },
          null,
          2,
        ) + "\n",
      );
    },
  );
});

await test("the CI record command keeps the previous entry of a test file with no CI time", async () => {
  await withFiles(
    {
      "quality/test-durations.json":
        '{"test/a.test.ts":12,"test/kept.test.ts":7}\n',
      "test/a.test.ts": passing,
      "test/kept.test.ts": passing,
      "test/new.test.ts": passing,
    },
    async (directory) => {
      await record(directory, {
        "one.log": jobLog("quality_linux_node (26.9.0, 1)", [
          "test/a.test.ts 10.0 s",
        ]),
      });
      assert.equal(
        readFileSync(join(directory, "quality/test-durations.json"), "utf8"),
        JSON.stringify(
          { "test/a.test.ts": 10, "test/kept.test.ts": 7 },
          null,
          2,
        ) + "\n",
      );
    },
  );
});

await test("the CI record command needs at least one job log", async () => {
  const previous = '{"test/a.test.ts":12}\n';
  await withFiles(
    { "quality/test-durations.json": previous, "test/a.test.ts": passing },
    async (directory) => {
      await assert.rejects(
        record(directory, {}),
        /usage: record-ci-test-durations/,
      );
      assert.equal(
        readFileSync(join(directory, "quality/test-durations.json"), "utf8"),
        previous,
      );
    },
  );
});
