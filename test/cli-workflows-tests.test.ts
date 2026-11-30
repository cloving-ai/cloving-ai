import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { withFiles } from "./quality/files-fixture.ts";
import { operatorFiles } from "./workflow-folder-fixture.ts";
import { cli } from "./cli-workflows-fixture.ts";
import { record } from "../src/protocol.ts";
import { candidateDeclaration } from "./workflow-candidate-fixtures.ts";

const workflowTest = (name: string, expected = "scenario-result"): string => `
import assert from "node:assert/strict";
import { test } from "node:test";
import { runScenario } from "cloving/workflows/testing";
await test("portable ${name} scenario", async () => {
  const result = await runScenario({
    workflow: new URL("./${name}.ts", import.meta.url).href,
    exportName: "${name}", input: {},
    turn: { kind: "completed", operationId: "turn", receipt: null, result: "scenario-result" },
  });
  assert.equal(result.outcome.result, ${JSON.stringify(expected)}, "workflow assertion sentinel");
});
`;

await test("CLV-224 project and user tests import the packaged fake bridge", () =>
  withFiles(
    {
      ...operatorFiles("project", "develop"),
      ...operatorFiles("user", "personal"),
      "repo/.cloving/workflows/develop.test.ts": workflowTest("develop"),
      "config/cloving/workflows/personal.test.ts": workflowTest("personal"),
    },
    (root) => {
      for (const name of ["develop", "personal"]) {
        const result = cli(root, { args: ["test", name] });
        assert.equal(result.status, 0, result.stdout + result.stderr);
        assert.match(
          result.stdout,
          new RegExp("portable " + name + " scenario"),
        );
      }
    },
  ));

await test("CLV-224 workflow tests use the selected repository as their working directory", () =>
  withFiles(
    {
      ...Object.fromEntries(
        Object.entries(operatorFiles("project", "develop")).map(
          ([file, bytes]) => [file.replace("repo/", "selected/"), bytes],
        ),
      ),
      ...operatorFiles("user", "personal"),
      "repo/marker": "caller",
      "selected/marker": "selected repository",
      "selected/.cloving/workflows/develop.test.ts": workflowTest("develop")
        .replace(
          "import assert",
          'import { readFile } from "node:fs/promises";\nimport assert',
        )
        .replace(
          "const result =",
          'assert.equal(await readFile("marker", "utf8"), "selected repository");\n  const result =',
        )
        .replace(
          'new URL("./develop.ts", import.meta.url).href',
          '".cloving/workflows/develop.ts"',
        ),
      "config/cloving/workflows/personal.test.ts": workflowTest("personal")
        .replace(
          "import assert",
          'import { readFile } from "node:fs/promises";\nimport assert',
        )
        .replace(
          "const result =",
          'assert.equal(await readFile("marker", "utf8"), "selected repository");\n  const result =',
        ),
    },
    (root) => {
      const result = cli(root, {
        args: ["test", "--repository", "../selected"],
      });
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.match(result.stdout, /portable develop scenario/);
      assert.match(result.stdout, /portable personal scenario/);
    },
  ));

await test("CLV-224 workflow test preserves assertion output and the runner failure status", () =>
  withFiles(
    {
      ...operatorFiles("project", "develop"),
      "repo/.cloving/workflows/develop.test.ts": workflowTest(
        "develop",
        "wrong-result",
      ),
    },
    (root) => {
      const result = cli(root, { args: ["test", "develop"] });
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.match(
        result.stdout + result.stderr,
        /workflow assertion sentinel/,
      );
    },
  ));

await test("CLV-224 workflow test distinguishes unknown IDs from missing tests", () =>
  withFiles(
    {
      ...operatorFiles("project", "develop"),
      "repo/.cloving/workflows/develop.declaration.json": JSON.stringify({
        ...candidateDeclaration,
        workflow: {
          ...candidateDeclaration.workflow,
          workflowId: "declared-id",
        },
      }),
    },
    (root) => {
      for (const [name, code] of [
        ["missing", "unknown-workflow"],
        ["declared-id", "workflow-test-missing"],
        ["develop-ticket", "unknown-workflow"],
      ]) {
        const result = cli(root, { args: ["test", name ?? ""] });
        assert.equal(result.status, 1, result.stdout + result.stderr);
        assert.match(result.stderr, new RegExp(code ?? ""));
      }
    },
  ));

await test("CLV-224 listing and test selection preserve workflow filenames with spaces", () =>
  withFiles(
    {
      ...Object.fromEntries(
        Object.entries(operatorFiles("project", "spaced")).map(
          ([file, bytes]) => [file.replace("/spaced.", "/my workflow."), bytes],
        ),
      ),
      "repo/.cloving/workflows/my workflow.test.ts": workflowTest(
        "spaced",
      ).replace("./spaced.ts", "./my workflow.ts"),
    },
    (root) => {
      const listed = cli(root, { args: ["list", "--json"] });
      assert.equal(listed.status, 0, listed.stdout + listed.stderr);
      const rows: unknown = JSON.parse(listed.stdout);
      assert.ok(Array.isArray(rows));
      const workflow = record(
        rows.find((row) => record(row)?.["workflowId"] === "spaced"),
      );
      assert.equal(
        workflow?.["file"],
        join(root, "repo/.cloving/workflows/my workflow.ts"),
      );
      const result = cli(root, { args: ["test", "spaced"] });
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.match(result.stdout, /portable spaced scenario/);
    },
  ));
