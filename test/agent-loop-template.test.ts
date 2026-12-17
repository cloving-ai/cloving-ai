import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { manifest } from "./develop-template-fixture.ts";
import { isCandidateDeclaration } from "../src/workflow-candidate.ts";
import { loadWorkflowFolders } from "./candidate-package-fixture.ts";
import { folderInput } from "./workflow-folder-fixture.ts";
import { withFiles } from "./quality/files-fixture.ts";
import { cli } from "./cli-workflows-fixture.ts";
import {
  filesBelow,
  packagedEntry,
  repository,
  templates,
} from "./cli-templates-fixture.ts";
import {
  agentLoopSelections,
  configuredAgentLoopFiles,
} from "./agent-loop-template-fixture.ts";

const readmeRequirements = [
  "cloving templates copy agent-loop",
  "cloving templates show agent-loop --json",
  "cloving workflows test agent-loop",
  "private workflow folder",
  "CLOVING_COMMANDS",
  "agent-loop-inbox",
  "agent-loop-state-read",
  "agent-loop-state-write",
  "agent-loop-inbox.mts",
  "agent-loop-state-read.mts",
  "agent-loop-state-write.mts",
  "at most 20",
  "<absolute-",
  '"id"',
  '"text"',
  '"handled"',
  '"notes"',
  "stdin",
  "1800",
  "untrusted",
  "waitForDecision",
  "develop",
  "## Limits",
];

await test("CLV-402 agent-loop declares the act choice, a 30 minute schedule, three commands and the develop handoff", async () => {
  const root = new URL("../templates/agent-loop/", import.meta.url);
  const document = manifest(
    JSON.parse(await readFile(new URL("template.json", root), "utf8")),
  );
  assert.equal(document.name, "agent-loop");
  assert.deepEqual(
    document.points.map((point) => [
      point.id,
      point.options.map((option) => [option.id, option.label]),
    ]),
    [
      [
        "act",
        [
          ["ask", "Ask a person first"],
          ["now", "Hand off at once"],
        ],
      ],
    ],
  );
  const declaration: unknown = JSON.parse(
    await readFile(new URL("agent-loop.declaration.json", root), "utf8"),
  );
  assert.ok(isCandidateDeclaration(declaration));
  assert.deepEqual(declaration.workflow.schedule, {
    everySeconds: 1800,
    input: {},
  });
  assert.deepEqual(declaration.workflow.commands, [
    "agent-loop-inbox",
    "agent-loop-state-read",
    "agent-loop-state-write",
  ]);
  assert.deepEqual(declaration.workflow.capabilities, ["command", "claude"]);
  assert.deepEqual(declaration.workflow.handoffs, ["develop"]);
  assert.deepEqual(declaration.methods, {
    command: [
      "run:agent-loop-inbox",
      "run:agent-loop-state-read",
      "run:agent-loop-state-write",
    ],
    claude: ["run-turn"],
  });
  const readme = await readFile(new URL("README.md", root), "utf8");
  for (const requirement of readmeRequirements)
    assert.ok(readme.includes(requirement), requirement);
  assert.doesNotMatch(readme, /\b\d+(?:\.\d+)?\s*(?:%|x faster|times faster)/i);
});

for (const selection of agentLoopSelections)
  await test(`CLV-402 copied agent-loop with act ${selection.act} admits and passes workflows test`, async () => {
    const files = await configuredAgentLoopFiles(selection);
    await withFiles(files, async (directory) => {
      const loaded = await loadWorkflowFolders(folderInput(directory));
      assert.deepEqual(loaded.refusals, []);
      assert.deepEqual(
        loaded.candidates.map((candidate) => candidate.label),
        ["agent-loop.ts"],
      );
      const result = cli(directory, {
        entry: packagedEntry,
        args: ["test", "agent-loop"],
        environment: { NODE_TEST_CONTEXT: undefined },
      });
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.match(result.stdout, /empty inbox ends the tick/);
      assert.doesNotMatch(result.stdout, /not ok|✖/);
    });
  });

await test("CLV-402 templates copy agent-loop writes the workflow, its helpers, declaration and test, and refuses a second copy", () =>
  withFiles(repository, async (root) => {
    const folder = join(root, "repo/.cloving/workflows");
    assert.equal(templates(root, ["copy", "agent-loop"]).status, 0);
    assert.deepEqual(await filesBelow(folder), [
      "agent-loop.declaration.json",
      "agent-loop.test.ts",
      "agent-loop.ts",
      "agent-loop/agent-loop-inbox.mts",
      "agent-loop/agent-loop-state-read.mts",
      "agent-loop/agent-loop-state-write.mts",
      "agent-loop/gate.ts",
      "agent-loop/handoff.ts",
      "agent-loop/inbox.ts",
      "agent-loop/loop-files.mts",
      "agent-loop/scenarios.ts",
      "agent-loop/state.ts",
      "agent-loop/turn.ts",
    ]);
    const again = templates(root, ["copy", "agent-loop"]);
    assert.equal(again.status, 1);
    assert.match(again.stderr, /workflow-exists/);
    const tested = cli(root, {
      args: ["test", "agent-loop"],
      entry: packagedEntry,
      environment: { NODE_TEST_CONTEXT: undefined },
    });
    assert.equal(tested.status, 0, tested.stdout + tested.stderr);
  }));
