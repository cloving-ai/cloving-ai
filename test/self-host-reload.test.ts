import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { lstat, readdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { record } from "../src/protocol.ts";
import { withFiles } from "./quality/files-fixture.ts";
import { testMilliseconds } from "./test-timing.ts";
import {
  brokenDeclaration,
  brokenSource,
  operatorWorkflow,
  product,
  tree,
} from "./self-host-reload-fixture.ts";

function executed(argumentsList: readonly string[]) {
  return spawnSync(process.execPath, argumentsList, {
    encoding: "utf8",
    timeout: testMilliseconds(90_000),
  });
}

function printed(argumentsList: readonly string[]) {
  const result = executed(argumentsList);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const reply = record(JSON.parse(result.stdout));
  assert.ok(reply);
  return reply;
}

function reloaded(settings: Readonly<Record<string, string>>) {
  return printed([
    join(product, "tools/self-host-reload.ts"),
    JSON.stringify(settings),
  ]);
}

function started(settings: Readonly<Record<string, string>>) {
  const module = pathToFileURL(join(product, "tools/self-host-project.ts"));
  return printed([
    "--input-type=module",
    "-e",
    `import { preparedProject } from ${JSON.stringify(module.href)};
process.stdout.write(JSON.stringify(await preparedProject(${JSON.stringify(settings)})));`,
  ]);
}

await test("CLV-252 the reload program prepares a bundle beside the start project and never writes into it", () =>
  withFiles({ "repo/marker": "" }, async (root) => {
    const repository = join(root, "repo");
    const folder = join(repository, ".cloving/workflows");
    const directory = join(root, "host");
    await operatorWorkflow(folder, { name: "develop", prompt: "v1" });
    const start = started({
      product,
      project: join(directory, "project"),
      repository,
      home: root,
      xdgConfigHome: join(root, "config"),
    });
    const startDigest = String(start["bundleDigest"]);
    const before = await tree(join(directory, "project"));
    const settings = {
      directory,
      repository,
      home: root,
      xdgConfigHome: join(root, "config"),
    };
    const same = reloaded(settings);
    assert.equal(same["bundleDigest"], startDigest);
    const manifest = String(record(same["manifests"])?.["developOperator"]);
    assert.equal(
      dirname(manifest),
      join(directory, "workflow-bundles", startDigest),
    );
    assert.ok((await lstat(manifest)).isFile());
    await writeFile(join(folder, "broken.ts"), brokenSource);
    await writeFile(join(folder, "broken.declaration.json"), brokenDeclaration);
    const refused = reloaded(settings);
    assert.equal(refused["bundleDigest"], startDigest);
    assert.deepEqual(refused["workflowRefusals"], [
      { scope: "project", label: "broken.ts", codes: ["compile-failed"] },
    ]);
    await operatorWorkflow(folder, { name: "triage", prompt: "triage" });
    const added = reloaded(settings);
    assert.notEqual(added["bundleDigest"], startDigest);
    assert.deepEqual(Object.keys(record(added["manifests"]) ?? {}).sort(), [
      "developOperator",
      "triageOperator",
    ]);
    assert.deepEqual(await tree(join(directory, "project")), before);
    assert.deepEqual(
      (await readdir(directory)).filter((name) => name.startsWith("reload-")),
      [],
    );
  }));

await test("CLV-252 the reload program prints the reason when it cannot prepare a bundle", () =>
  withFiles({ "host/marker": "" }, (root) => {
    const program = join(product, "tools/self-host-reload.ts");
    const unsettled = executed([program, "null"]);
    assert.equal(unsettled.status, 1);
    assert.match(unsettled.stderr, /needs the start setting directory/);
    const failed = executed([
      program,
      JSON.stringify({ directory: join(root, "host"), home: root }),
    ]);
    assert.equal(failed.status, 1, failed.stderr);
    assert.deepEqual(JSON.parse(failed.stdout), {
      error: "Error: The reload program needs the start setting repository.",
    });
    assert.deepEqual(readdirSync(join(root, "host")), ["marker"]);
  }));
