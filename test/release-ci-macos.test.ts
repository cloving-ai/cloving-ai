import assert from "node:assert/strict";
import { test } from "node:test";
import { job, releaseWorkflow } from "./release-fixture.ts";

await test("#829 a pull request runs only the macOS platform tests, and other events run four full macOS shards", async () => {
  const workflow = await releaseWorkflow();
  const macos = job(workflow, "quality_macos");
  assert.deepEqual(macos.strategy, {
    "fail-fast": false,
    matrix: {
      shard:
        '${{ fromJSON(github.event_name == \'pull_request\' && \'["platform"]\' || \'["1","2","3","4"]\') }}',
    },
  });
  assert.equal(
    macos.env?.["CLOVING_TEST_SET"],
    "${{ matrix.shard == 'platform' && 'platform' || 'all' }}",
  );
  assert.equal(
    macos.env["CLOVING_TEST_SHARD"],
    "${{ matrix.shard == 'platform' && '1/1' || format('{0}/4', matrix.shard) }}",
  );
  assert.equal(
    job(workflow, "quality_linux_node").env?.["CLOVING_TEST_SET"],
    undefined,
  );
});

await test("a pull request runs eight Linux shards, and other events run four Linux shards on each Node version", async () => {
  const workflow = await releaseWorkflow();
  const linux = job(workflow, "quality_linux_node");
  assert.equal(
    linux.strategy?.matrix["shard"],
    '${{ fromJSON(github.event_name == \'pull_request\' && \'["1","2","3","4","5","6","7","8"]\' || \'["1","2","3","4"]\') }}',
  );
  assert.equal(
    linux.env?.["CLOVING_TEST_SHARD"],
    "${{ format('{0}/{1}', matrix.shard, github.event_name == 'pull_request' && '8' || '4') }}",
  );
});

await test("coverage joins the macOS platform artifact and the eight Linux shard artifacts of Node 26.9.0", async () => {
  const workflow = await releaseWorkflow();
  const coverage = job(workflow, "coverage");
  assert.deepEqual(coverage.needs, ["quality_macos", "quality_linux_node"]);
  assert.equal(coverage["runs-on"], "ubuntu-24.04");
  assert.equal(coverage["timeout-minutes"], 20);
  assert.equal(coverage.if, "${{ github.event_name == 'pull_request' }}");
  const download = coverage.steps.find((step) =>
    step.uses?.startsWith("actions/download-artifact@"),
  );
  assert.match(
    download?.uses ?? "",
    /^actions\/download-artifact@[a-f0-9]{40}$/,
  );
  assert.deepEqual(download?.with, {
    pattern: "coverage-*",
    path: "${{ runner.temp }}/cloving-coverage",
  });
  const command = coverage.steps.find((step) =>
    step.run?.startsWith("node tools/check-shard-coverage.ts"),
  )?.run;
  const artifacts = ["macos-26.9.0-platform"];
  for (const shard of ["1", "2", "3", "4", "5", "6", "7", "8"])
    artifacts.push(`linux-26.9.0-${shard}`);
  assert.equal(
    command,
    [
      "node tools/check-shard-coverage.ts",
      ...artifacts.map(
        (name) => `"$RUNNER_TEMP/cloving-coverage/coverage-${name}"`,
      ),
    ].join(" "),
  );
});
