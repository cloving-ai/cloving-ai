import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { cli } from "./cli-workflows-fixture.ts";
import { withFiles } from "./quality/files-fixture.ts";
import { record } from "../src/protocol.ts";
import {
  filesBelow,
  listed,
  packagedEntry,
  repository,
  templates,
} from "./cli-templates-fixture.ts";

await test("CLV-223 templates copy with an id renames the files, the workflow and its function", () =>
  withFiles(repository, async (root) => {
    assert.equal(templates(root, ["copy", "develop"]).status, 0);
    const copied = templates(root, ["copy", "develop", "--id", "site-develop"]);
    assert.equal(copied.status, 0, copied.stderr);
    assert.doesNotMatch(
      copied.stdout + copied.stderr,
      /queue-workflow-conflict/,
    );
    const folder = join(root, "repo/.cloving/workflows");
    const source = await readFile(join(folder, "site-develop.ts"), "utf8");
    assert.match(source, /export async function siteDevelop\(/);
    assert.match(source, /from "\.\/site-develop\/round\.ts"/);
    assert.doesNotMatch(source, /"\.\/develop\//);
    const helpers = await filesBelow(join(folder, "site-develop"));
    assert.ok(helpers.length > 0);
    for (const helper of helpers)
      assert.doesNotMatch(
        await readFile(join(folder, "site-develop", helper), "utf8"),
        /"\.\.\/develop\.ts"|\bdevelop\(/,
      );
    const declarationFile = join(folder, "site-develop.declaration.json");
    const declaration = record(
      JSON.parse(await readFile(declarationFile, "utf8")),
    );
    const workflow = record(declaration?.["workflow"]);
    assert.equal(workflow?.["workflowId"], "site-develop");
    assert.equal(declaration?.["template"], "develop");
    assert.equal(record(workflow["queue"])?.["feed"], "siteDevelopFeed");
    assert.match(source, /export async function siteDevelopFeed\(/);
    const admitted = listed(root).filter(
      (item) =>
        ["develop", "site-develop"].includes(String(item["workflowId"])) &&
        item["admitted"] === true,
    );
    assert.equal(admitted.length, 2, JSON.stringify(listed(root)));
    const tested = cli(root, {
      args: ["test", "site-develop"],
      entry: packagedEntry,
    });
    assert.equal(tested.status, 0, tested.stdout + tested.stderr);
  }));
