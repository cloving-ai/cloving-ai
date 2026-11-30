import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const readme = readFileSync(join(import.meta.dirname, "../README.md"), "utf8");

await test("#829 the README documents the Linux and macOS shards of a pull request and of main", () => {
  assert.match(
    readme,
    /A pull request runs eight duration-balanced Linux shards on Node 26\.9\.0\. A push to `main` runs four shards on each supported Node version\./,
  );
  assert.match(
    readme,
    /On a push to `main`, CI also runs the Ubuntu checks with Node 24\.22\.1\./,
  );
  assert.match(
    readme,
    /A push to `main`, a merge group and a manual run start six full macOS shards, so each shard stays well under the 30-minute job limit of macOS\./,
  );
  assert.doesNotMatch(
    readme,
    /three duration-balanced shards for each Linux Node version on each pull request/,
  );
});

await test("the README documents the test progress file of CI", () => {
  assert.match(
    readme,
    /`CLOVING_TEST_PROGRESS_FILE`.*`start <file>`.*`end <file> <seconds> s`/,
  );
});
