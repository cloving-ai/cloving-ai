import assert from "node:assert/strict";
import { test } from "node:test";
import { record } from "../src/protocol.ts";
import { isPromotionId } from "../src/workflow-contracts.ts";
import { goalScenario } from "./goal-template-fixture.ts";
import {
  beadId,
  chain,
  draftText,
  effectRequests,
  effects,
  epicId,
  planText,
  postedTexts,
} from "../templates/goal-to-tickets/goal-to-tickets/scenarios.ts";

const outside = draftText(4, []).replace("None.", "Needs #586");
const mixed = `${planText([[], [1], []])}\n${outside}`;

function labels(requests: Parameters<typeof effectRequests>[0]): unknown[] {
  return effectRequests(requests, "label").map((request): unknown =>
    JSON.parse(request.payload),
  );
}

function field(value: unknown, name: string): unknown {
  return record(value)?.[name];
}

function ready(number: number) {
  return { number: number, add: ["cloving: ready"], remove: [] };
}

await test("CLV-302 with Put the ready tickets in the queue, each ticket gets the ready label and the report names the tickets that wait for a blocker", async () => {
  const result = await goalScenario({
    selection: { review: "turn", next: "queue", file: "github" },
    scenario: { effects: effects([mixed, mixed]) },
  });
  assert.equal(field(result.outcome, "kind"), "handoff_requested");
  assert.match(String(postedTexts(result.requests)[3]), /^Needs #586$/m);
  assert.deepEqual(labels(result.requests), [
    ready(101),
    ready(102),
    ready(103),
    ready(104),
  ]);
  assert.match(
    String(field(result.outcome, "report")),
    /^Put in the queue: #101, #102, #103, #104\. Waiting for a blocker: #102, #104\.$/m,
  );
  assert.ok(result.requests.every((request) => request[0] !== "handoff"));
});

await test("CLV-302 with Hand the first ready ticket to develop, one handoff starts develop on that ticket", async () => {
  const result = await goalScenario({
    selection: { review: "turn", next: "develop", file: "github" },
    scenario: { effects: effects([chain, chain]) },
  });
  assert.equal(field(result.outcome, "kind"), "handoff_requested");
  const handoffs = result.requests.filter(
    (request) => request[0] === "handoff",
  );
  assert.deepEqual(
    handoffs.map((request) => request[1]),
    [{ workflowId: "develop", input: { ticket: "101" } }],
  );
  assert.deepEqual(labels(result.requests), []);
});

await test("CLV-302 a failed develop handoff puts the first ready ticket in the queue", async () => {
  const result = await goalScenario({
    selection: { review: "turn", next: "develop", file: "github" },
    scenario: {
      effects: Object.assign(effects([chain, chain]), {
        handoff: [{ kind: "refused" as const, reason: "workflow-active" }],
      }),
    },
  });
  assert.equal(field(result.outcome, "reason"), "workflow-active");
  assert.deepEqual(labels(result.requests), [ready(101)]);
});

await test("CLV-302 with Do nothing, the posted tickets get no label and no handoff", async () => {
  const result = await goalScenario({
    selection: { review: "turn", next: "nothing", file: "github" },
    scenario: { effects: effects([chain, chain]) },
  });
  assert.equal(field(result.outcome, "kind"), "handoff_requested");
  assert.equal(postedTexts(result.requests).length, 3);
  assert.deepEqual(labels(result.requests), []);
  assert.ok(result.requests.every((request) => request[0] !== "handoff"));
});

for (const decision of ["denied", "expired"] as const)
  await test(`CLV-302 with I read the plan, a ${decision} decision posts nothing`, async () => {
    const result = await goalScenario({
      selection: { review: "person", next: "queue", file: "github" },
      scenario: {
        effects: effects([chain]),
        decisions: [{ decision: decision, answer: null }],
      },
    });
    assert.deepEqual(result.outcome, {
      kind: "blocked",
      cycleId: "goal-1",
      evidenceId: "goal-to-tickets",
      reason: "plan-not-approved",
    });
    const gates = result.requests.filter(
      (request) => request[0] === "waitForDecision",
    );
    assert.equal(gates.length, 1);
    const prompt = String(gates[0]?.[1].prompt);
    for (const line of [
      "Draft 1: Step 1. Dependencies: None.",
      "Draft 2: Step 2. Dependencies: Needs draft 1",
      "Draft 3: Step 3. Dependencies: Needs draft 2",
    ])
      assert.ok(prompt.includes(line), line);
    assert.ok(
      result.requests.every(
        (request) =>
          request[0] !== "effect" || request[1].scope.operation !== "review",
      ),
    );
    assert.deepEqual(postedTexts(result.requests), []);
  });

await test("CLV-302 with UseBeads filing, the handoff starts develop on the first child bead", async () => {
  const result = await goalScenario({
    selection: { review: "turn", next: "develop", file: "usebeads" },
    scenario: { effects: effects([chain, chain]) },
  });
  assert.equal(field(result.outcome, "kind"), "handoff_requested");
  assert.equal(field(result.outcome, "promotionId"), `beads-${epicId}-3`);
  assert.ok(isPromotionId(field(result.outcome, "promotionId")));
  assert.equal(effectRequests(result.requests, "create").length, 4);
  assert.equal(effectRequests(result.requests, "create-issue").length, 0);
  assert.deepEqual(labels(result.requests), []);
  assert.deepEqual(
    result.requests.flatMap((request) =>
      request[0] === "handoff" ? [request[1]] : [],
    ),
    [{ workflowId: "develop", input: { ticket: beadId(1) } }],
  );
  assert.match(
    String(field(result.outcome, "report")),
    new RegExp(`^Filed 3 beads under ${epicId}:$`, "m"),
  );
});

await test("CLV-302 with UseBeads filing and Do nothing, the child beads get no label and no handoff", async () => {
  const result = await goalScenario({
    selection: { review: "turn", next: "nothing", file: "usebeads" },
    scenario: { effects: effects([chain, chain]) },
  });
  assert.equal(field(result.outcome, "kind"), "handoff_requested");
  assert.equal(effectRequests(result.requests, "create").length, 4);
  assert.deepEqual(labels(result.requests), []);
  assert.ok(result.requests.every((request) => request[0] !== "handoff"));
});

await test("CLV-302 with UseBeads filing, a failed develop handoff adds no label", async () => {
  const result = await goalScenario({
    selection: { review: "person", next: "develop", file: "usebeads" },
    scenario: {
      effects: Object.assign(effects([chain, chain]), {
        handoff: [{ kind: "refused" as const, reason: "workflow-active" }],
      }),
      decisions: [{ decision: "approved" as const, answer: null }],
    },
  });
  assert.equal(field(result.outcome, "reason"), "workflow-active");
  assert.equal(field(result.outcome, "issueUpdate"), undefined);
  assert.equal(field(result.outcome, "promotionId"), `beads-${epicId}-3`);
  assert.equal(effectRequests(result.requests, "create").length, 4);
  assert.deepEqual(labels(result.requests), []);
  assert.equal(
    String(field(result.outcome, "report")).split("\n").at(-1),
    `The handoff of #${beadId(1)} failed.`,
  );
});

await test("CLV-302 with UseBeads filing, a plan of 12 tickets produces a valid promotion id", async () => {
  const twelve = planText(Array.from({ length: 12 }, () => []));
  const result = await goalScenario({
    selection: { review: "turn", next: "nothing", file: "usebeads" },
    scenario: { effects: effects([twelve, twelve]) },
  });
  assert.equal(field(result.outcome, "kind"), "handoff_requested");
  assert.ok(isPromotionId(field(result.outcome, "promotionId")));
  assert.equal(effectRequests(result.requests, "create").length, 13);
});
