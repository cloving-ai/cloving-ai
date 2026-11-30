import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { candidatePackageRoot } from "./candidate-package-fixture.ts";
import { scene } from "./self-host-fixture.ts";
import { writeDeclaredWorkflow } from "./workflow-folder-fixture.ts";
import {
  registered,
  startOutput,
  workflowFile,
} from "./cli-start-declared-queue-fixture.ts";

const packagedEntry = join(candidatePackageRoot, "src/cli.ts");

await test("CLV-262 start with no project or user workflow registers nothing and guides initialization", async () => {
  const fixture = await scene();
  const output = await startOutput(fixture, {
    inspect: () => {
      assert.deepEqual(registered(fixture), []);
    },
  });
  assert.match(output, /Cloving runs/);
  assert.match(output, /No workflow\. Run: cloving init/);
  assert.doesNotMatch(output, /run develop-(ticket|issue|prompt|prd)/);
});

await test("CLV-262 start registers a template under a formerly bundled ID and guides its ticket command", async () => {
  const fixture = await scene();
  const declaration = await writeDeclaredWorkflow(fixture.repository);
  await writeFile(
    join(fixture.repository, ".cloving/workflows/develop.declaration.json"),
    JSON.stringify({
      ...declaration,
      workflow: { ...declaration.workflow, workflowId: "develop-issue" },
    }),
  );
  const output = await startOutput(fixture, {
    entry: packagedEntry,
    inspect: () => {
      assert.deepEqual(registered(fixture), ["develop-issue"]);
    },
  });
  assert.match(output, /Cloving runs/);
  assert.doesNotMatch(output, /Refused workflow|bundled-name-reserved/);
  assert.match(output, /run develop-issue --ticket <ticket-id>/);
  assert.doesNotMatch(output, /run develop-(ticket|prompt|prd)/);
});

await test("CLV-262 start guides project and user workflows with their declared inputs", async () => {
  const fixture = await scene();
  await workflowFile(join(fixture.repository, ".cloving/workflows"), {
    name: "report",
    fields: { rounds: { type: "integer" } },
    queue: false,
  });
  await workflowFile(join(fixture.root, "config/cloving/workflows"), {
    name: "notes",
    fields: { prompt: { type: "string" } },
    queue: false,
  });
  const output = await startOutput(fixture, {
    entry: packagedEntry,
    inspect: () => {
      assert.deepEqual(registered(fixture), ["report", "notes"]);
    },
  });
  assert.match(output, /run report --input <json-file>/);
  assert.match(output, /run notes --prompt "<text>"/);
  assert.doesNotMatch(
    output,
    /No workflow|run develop-(ticket|issue|prompt|prd)/,
  );
});
