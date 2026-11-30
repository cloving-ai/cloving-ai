import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { withFiles } from "./quality/files-fixture.ts";
import { operatorFiles } from "./workflow-folder-fixture.ts";
import { cli, cliOptions } from "./cli-workflows-fixture.ts";
import { record } from "../src/protocol.ts";
import { lstat, readFile, symlink, writeFile } from "node:fs/promises";
import { withHarness } from "./service-fixture.ts";
import { candidatePackageRoot } from "./candidate-package-fixture.ts";

await test("CLV-211 workflow CLI checks use the configured CI time budget", async () => {
  const previous = process.env["CLOVING_CHECK_TIME_FACTOR"];
  try {
    await withFiles(
      { "repo/entry.ts": 'process.stdout.write("fixture completed");' },
      (root) => {
        for (const [factor, timeout] of [
          ["1", 30000],
          ["3", 90000],
        ] as const) {
          process.env["CLOVING_CHECK_TIME_FACTOR"] = factor;
          assert.equal(cliOptions(root).timeout, timeout);
          const result = cli(root, {
            args: [],
            entry: join(root, "repo/entry.ts"),
          });
          assert.equal(result.status, 0, result.stderr);
          assert.equal(result.stdout, "fixture completed");
        }
      },
    );
  } finally {
    if (previous === undefined) delete process.env["CLOVING_CHECK_TIME_FACTOR"];
    else process.env["CLOVING_CHECK_TIME_FACTOR"] = previous;
  }
});

await test("CLV-224 list reports folder admission and declarations without a service", () =>
  withFiles(
    {
      ...operatorFiles("project", "develop"),
      ...operatorFiles("project", "site-develop"),
      "repo/.cloving/workflows/site-develop.ts":
        'import { readFile } from "node:fs/promises"; export async function siteDevelop() { "use workflow"; return await readFile("secret"); }',
    },
    (root) => {
      const result = cli(root, {
        args: ["list", "--json"],
        entry: join(candidatePackageRoot, "src/cli.ts"),
      });
      assert.equal(result.status, 0, result.stdout + result.stderr);
      const rows: unknown = JSON.parse(result.stdout);
      assert.ok(Array.isArray(rows));
      const admitted = record(
        rows.find((row) => record(row)?.["workflowId"] === "develop"),
      );
      assert.equal(admitted?.["scope"], "project");
      assert.equal(admitted["admitted"], true);
      assert.deepEqual(admitted["codes"], []);
      assert.equal(
        record(record(admitted["declaration"])?.["workflow"])?.["workflowId"],
        "develop",
      );
      const refused = record(
        rows.find((row) => record(row)?.["workflowId"] === "site-develop"),
      );
      assert.equal(refused?.["admitted"], false);
      assert.ok(
        Array.isArray(refused["codes"]) &&
          refused["codes"].includes("forbidden-import"),
      );
      assert.equal(
        refused["file"],
        join(root, "repo/.cloving/workflows/site-develop.ts"),
      );
    },
  ));

await test("CLV-224 human listing leaves an active service project unchanged", () =>
  withFiles(
    {
      ...operatorFiles("user", "personal"),
      "repo/marker": "",
      "service/project/package.json": "active project sentinel",
      "service/project/artifacts/manifest.json": "active manifest sentinel",
    },
    async (root) => {
      const result = cli(root, {
        args: ["list"],
        entry: join(candidatePackageRoot, "src/cli.ts"),
      });
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.match(result.stdout, /personal \(user, admitted\)/);
      assert.doesNotMatch(result.stdout, /\(bundled,/);
      assert.equal(
        await readFile(join(root, "service/project/package.json"), "utf8"),
        "active project sentinel",
      );
      assert.equal(
        await readFile(
          join(root, "service/project/artifacts/manifest.json"),
          "utf8",
        ),
        "active manifest sentinel",
      );
      await assert.rejects(lstat(join(root, "service/run")), {
        code: "ENOENT",
      });
      await withHarness(async (harness) => {
        await harness.start();
        await symlink(harness.runtimeDirectory, join(root, "service/run"));
        const marker = join(harness.projectDirectory, "active-project");
        await writeFile(marker, "live service project");
        const listed = cli(root, {
          args: ["list"],
          entry: join(candidatePackageRoot, "src/cli.ts"),
        });
        assert.equal(listed.status, 0, listed.stdout + listed.stderr);
        assert.equal(await readFile(marker, "utf8"), "live service project");
        assert.equal((await harness.cli(["status"])).status, 0);
      });
    },
  ));

await test("CLV-224 listing retains folder-level refusal codes", () =>
  withFiles(
    { "repo/marker": "", "config/cloving/marker": "", "elsewhere/marker": "" },
    async (root) => {
      await symlink(
        join(root, "elsewhere"),
        join(root, "config/cloving/workflows"),
      );
      const result = cli(root, { args: ["list", "--json"] });
      assert.equal(result.status, 0, result.stdout + result.stderr);
      const rows: unknown = JSON.parse(result.stdout);
      assert.ok(Array.isArray(rows));
      const refused = record(
        rows.find((row) => record(row)?.["scope"] === "user"),
      );
      assert.equal(refused?.["admitted"], false);
      assert.deepEqual(refused["codes"], ["unsafe-workflow-path"]);
      assert.equal(refused["workflowId"], null);
      const human = cli(root, { args: ["list"] });
      assert.equal(human.status, 0, human.stdout + human.stderr);
      assert.match(
        human.stdout,
        /unknown \(user, refused: unsafe-workflow-path\)/,
      );
      assert.doesNotMatch(human.stdout, /\(bundled,/);
    },
  ));

await test("CLV-224 workflow command validates options and needs no project for help", () =>
  withFiles({ "repo/marker": "" }, (root) => {
    for (const argumentsList of [
      ["list", "extra"],
      ["test", "--json"],
      ["test", "one", "two"],
      ["list", "--unknown"],
    ])
      assert.equal(cli(root, { args: argumentsList }).status, 2);
    for (const command of ["list", "test"]) {
      const result = cli(root, { args: [command, "--help"] });
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /cloving workflows test/);
    }
    const missing = cli(root, { args: ["test"] });
    assert.equal(missing.status, 1, missing.stderr);
    assert.match(missing.stderr, /workflow-test-missing/);
  }));
