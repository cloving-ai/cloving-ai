import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import type {
  ScenarioRequest,
  ScenarioResult,
  WorkflowScenario,
} from "../src/testing.ts";
import { runScenario } from "../src/testing.ts";
import { withFiles } from "./quality/files-fixture.ts";
import type { IdeaSelection } from "./idea-template-options-fixture.ts";
import {
  configuredIdeaFiles,
  configurations,
  prefix,
} from "./idea-template-options-fixture.ts";

import {
  effects as ideaEffects,
  completed,
  digest,
  text,
  effectPayloads,
  readyLabel,
  beadId,
  beadPayload,
} from "../templates/idea-to-issue/idea-to-issue/scenarios.ts";

for (const selected of configurations)
  await test(`CLV-222 selected ${Object.values(selected).join("/")} captures before gates and delivers the issue`, async () => {
    await withFiles(await configuredIdeaFiles(selected), async (directory) => {
      const result = await runScenario({
        workflow: join(directory, prefix, "idea-to-issue.ts"),
        exportName: "ideaToIssue",
        input: { cycleId: "idea-1", input: { idea: "Show costs." } },
        effects: ideaEffects(),
        decisions: [
          { decision: "approved", answer: null },
          { decision: "approved", answer: null },
        ],
      });
      const beads = selected.file === "usebeads";
      assert.deepEqual(result.outcome, {
        kind: "handoff_requested",
        cycleId: "idea-1",
        promotionId: beads ? `bead-${beadId}` : "issue-42",
      });
      const humanCount =
        Number(selected.review === "person") +
        Number(selected.post === "person");
      checkCaptures(result.requests, { humanCount, beads });
      assert.equal(
        result.requests.filter((request) => request[0] === "handoff").length,
        Number(selected.next === "develop"),
      );
      assert.deepEqual(
        effectPayloads(result.requests, "label"),
        selected.next === "queue" ? [readyLabel] : [],
      );
    });
  });

const beadSelection: IdeaSelection = {
  review: "turn",
  post: "privacy",
  next: "develop",
  file: "usebeads",
};

async function beadScenario(
  selected: IdeaSelection,
  scenario: Partial<Pick<WorkflowScenario, "effects" | "decisions">>,
): Promise<ScenarioResult> {
  return await withFiles(
    await configuredIdeaFiles(selected),
    async (directory) =>
      await runScenario({
        workflow: join(directory, prefix, "idea-to-issue.ts"),
        exportName: "ideaToIssue",
        input: { cycleId: "idea-1", input: { idea: "Show costs." } },
        ...scenario,
      }),
  );
}

await test("CLV-222 a refused bead handoff keeps the bead, adds no label and reports the reason", async () => {
  const result = await beadScenario(beadSelection, {
    effects: Object.assign(ideaEffects(), {
      handoff: [
        {
          kind: "failed" as const,
          operationId: "handoff",
          reason: "handoff-start-timeout",
        },
      ],
    }),
  });
  assert.deepEqual(result.outcome, {
    kind: "handoff_requested",
    cycleId: "idea-1",
    promotionId: `bead-${beadId}`,
    reason: "handoff-start-timeout",
  });
  assert.equal(effectPayloads(result.requests, "create").length, 1);
  assert.deepEqual(effectPayloads(result.requests, "label"), []);
});

await test("CLV-222 a bead result with an invalid id blocks the run", async () => {
  const result = await beadScenario(beadSelection, {
    effects: Object.assign(ideaEffects(), {
      "usebeads create": [completed({ data: { id: "not a bead id" } })],
    }),
  });
  assert.deepEqual(result.outcome, {
    kind: "blocked",
    cycleId: "idea-1",
    evidenceId: "idea-to-issue",
    reason: "invalid-bead-result",
  });
  assert.ok(result.requests.every((request) => request[0] !== "handoff"));
});

await test("CLV-222 a captured draft without a heading blocks the bead post", async () => {
  const result = await beadScenario(beadSelection, {
    effects: Object.assign(ideaEffects(), {
      "github capture-draft": [
        completed({ text: "No heading.\n\nBody.\n", digest }),
      ],
    }),
  });
  assert.deepEqual(result.outcome, {
    kind: "blocked",
    cycleId: "idea-1",
    evidenceId: "idea-to-issue",
    reason: "invalid-draft",
  });
  assert.deepEqual(effectPayloads(result.requests, "create"), []);
});

await test("CLV-222 a draft whose digest changed after review blocks the bead post", async () => {
  const result = await beadScenario(
    { review: "person", post: "privacy", next: "nothing", file: "usebeads" },
    {
      effects: Object.assign(ideaEffects(), {
        "github capture-draft": [
          completed({ text, digest }),
          completed({ text, digest: `sha256:${"b".repeat(64)}` }),
        ],
      }),
      decisions: [{ decision: "approved", answer: null }],
    },
  );
  assert.deepEqual(result.outcome, {
    kind: "blocked",
    cycleId: "idea-1",
    evidenceId: "idea-to-issue",
    reason: "draft-changed",
  });
  assert.deepEqual(effectPayloads(result.requests, "create"), []);
});

async function beadCreateIdentity(): Promise<unknown> {
  const result = await beadScenario(beadSelection, { effects: ideaEffects() });
  const create = result.requests.find(
    (request) => request[0] === "effect" && request[1].method === "create",
  );
  assert.ok(create && create[0] === "effect");
  return {
    scope: create[1].scope,
    target: create[1].target,
    payload: create[1].payload,
  };
}

await test("CLV-222 a second run sends the same bead create identity", async () => {
  assert.deepEqual(await beadCreateIdentity(), await beadCreateIdentity());
});

function checkCaptures(
  requests: readonly ScenarioRequest[],
  expected: { humanCount: number; beads: boolean },
): void {
  const { humanCount, beads } = expected;
  const gates = requests.filter((request) => request[0] === "waitForDecision");
  assert.equal(gates.length, humanCount);
  for (const gate of gates) {
    assert.ok(gate[1].prompt.includes(text));
    const before = requests[requests.indexOf(gate) - 1];
    assert.ok(
      before && before[0] === "effect" && before[1].method === "capture-draft",
    );
  }
  const post = requests.find(
    (request) =>
      request[0] === "effect" &&
      request[1].capability === (beads ? "usebeads" : "github") &&
      request[1].method === (beads ? "create" : "create-issue"),
  );
  assert.ok(post && post[0] === "effect");
  assert.deepEqual(
    JSON.parse(post[1].payload),
    beads
      ? beadPayload
      : {
          draft: "cloving-prd-draft.md",
          ...(humanCount === 0
            ? {}
            : {
                expectedDigests: Array.from(
                  { length: humanCount },
                  () => digest,
                ),
              }),
        },
  );
  const capture = requests.findLastIndex(
    (request) =>
      request[0] === "effect" && request[1].method === "capture-draft",
  );
  assert.equal(capture === requests.indexOf(post) - 1, beads);
}
