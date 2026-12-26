import assert from "node:assert/strict";
import { test } from "node:test";
import {
  fakeStepBridge,
  type ScenarioRequest,
  type StepScenario,
} from "cloving/workflows/testing";
import { goalToTickets } from "./goal-to-tickets.ts";
import {
  approved,
  bead,
  beadId,
  beadPayloads,
  chain,
  completed,
  cycle,
  effectRequests,
  effects,
  epicId,
  input,
  labeledNumbers,
  planText,
  postedTexts,
  selection,
} from "./goal-to-tickets/scenarios.ts";

const beads = selection.file === "usebeads";
const budget = beads ? {} : { effectLimit: 32 };

type Case = readonly [string, () => Promise<void>];

function createRequests(requests: readonly ScenarioRequest[]) {
  return effectRequests(requests, "create").map((request) => ({
    scope: request.scope,
    target: request.target,
    payload: JSON.parse(request.payload) as unknown,
  }));
}

function createCount(requests: readonly ScenarioRequest[]): number {
  return beads
    ? beadPayloads(requests).filter(
        (payload) => payload["issue_type"] !== "epic",
      ).length
    : postedTexts(requests).length;
}

async function fileBeads(): Promise<void> {
  using bridge = fakeStepBridge({
    effects: effects([chain, chain]),
    decisions: approved,
  });
  const outcome = await goalToTickets(input);
  assert.equal(outcome.kind, "handoff_requested");
  assert.equal(
    "promotionId" in outcome ? outcome.promotionId : null,
    `beads-${epicId}-${beadId(1)}-${beadId(2)}-${beadId(3)}`,
  );
  const payloads = beadPayloads(bridge.requests);
  assert.equal(payloads.length, 4);
  assert.deepEqual(payloads[0], {
    actor: "cloving",
    title: "Add run tags.",
    description: "Add run tags.",
    issue_type: "epic",
  });
  assert.deepEqual(payloads[1], {
    actor: "cloving",
    title: "Step 1",
    description: "## Problem\nStep 1 is missing.\n\n## Dependencies\n\nNone.",
    issue_type: "task",
    parent_id: epicId,
    dependencies: [],
  });
  assert.deepEqual(payloads[2], {
    actor: "cloving",
    title: "Step 2",
    description: `## Problem\nStep 2 is missing.\n\n## Dependencies\n\nNeeds #${beadId(1)}`,
    issue_type: "task",
    parent_id: epicId,
    dependencies: [{ target_id: beadId(1), type: "blocks" }],
  });
  assert.deepEqual(payloads[3]?.["dependencies"], [
    { target_id: beadId(2), type: "blocks" },
  ]);
  assert.deepEqual(
    createRequests(bridge.requests).map((request) => request.target),
    ["goal-1:epic", "goal-1:draft-1", "goal-1:draft-2", "goal-1:draft-3"],
  );
  assert.deepEqual(
    effectRequests(bridge.requests, "create").map(
      (request) => request.scope.round,
    ),
    [0, 1, 2, 3],
  );
  assert.equal(effectRequests(bridge.requests, "create-issue").length, 0);
  assert.doesNotMatch(
    payloads.map((payload) => String(payload["description"])).join("\n"),
    /draft \d/i,
  );
}

async function postIssues(): Promise<void> {
  using bridge = fakeStepBridge({
    effects: effects([chain, chain]),
    decisions: approved,
    effectLimit: 32,
  });
  const outcome = await goalToTickets(input);
  assert.equal(outcome.kind, "handoff_requested");
  assert.equal(
    "promotionId" in outcome ? outcome.promotionId : null,
    "issues-101-102-103",
  );
  const posted = postedTexts(bridge.requests);
  assert.deepEqual(
    posted.map((text) => text.split("\n", 1).join("")),
    ["# Step 1", "# Step 2", "# Step 3"],
  );
  assert.match(String(posted[0]), /^## Dependencies\n\nNone\.$/m);
  assert.match(String(posted[1]), /^Needs #101$/m);
  assert.match(String(posted[2]), /^Needs #102$/m);
  assert.doesNotMatch(posted.join("\n"), /draft \d/i);
}

const filingCases: readonly Case[] = beads
  ? [["a three-draft plan files an epic and a bead per draft", fileBeads]]
  : [["a three-draft plan posts each ticket after its blocker", postIssues]];
for (const [name, body] of filingCases) await test(`CLV-302 ${name}`, body);

await test("CLV-302 the selected options give the expected decision, review turn, labels and handoff", async () => {
  using bridge = fakeStepBridge({
    effects: effects([chain, chain]),
    decisions: approved,
    ...budget,
  });
  assert.equal((await goalToTickets(input)).kind, "handoff_requested");
  assert.equal(
    bridge.requests.filter((request) => request[0] === "waitForDecision")
      .length,
    Number(selection.review === "person"),
  );
  assert.equal(
    effectRequests(bridge.requests, "run-turn").filter(
      (request) => request.scope.operation === "review",
    ).length,
    Number(selection.review === "turn"),
  );
  assert.deepEqual(
    labeledNumbers(bridge.requests),
    selection.next === "queue" ? [101, 102, 103] : [],
  );
  assert.equal(
    effectRequests(bridge.requests, beads ? "create" : "create-issue").length,
    beads ? 4 : 3,
  );
  assert.equal(
    effectRequests(bridge.requests, beads ? "create-issue" : "create").length,
    0,
  );
  assert.deepEqual(
    bridge.requests.flatMap((request) =>
      request[0] === "handoff" ? [request[1]] : [],
    ),
    selection.next === "develop"
      ? [
          {
            workflowId: "develop",
            input: { ticket: beads ? beadId(1) : "101" },
          },
        ]
      : [],
  );
});

async function lowerBeadNumber(): Promise<void> {
  const reversed = planText([[2], []]);
  using bridge = fakeStepBridge({
    effects: effects([reversed, reversed]),
    decisions: approved,
  });
  assert.equal((await goalToTickets(input)).kind, "handoff_requested");
  const payloads = beadPayloads(bridge.requests);
  assert.deepEqual(
    payloads.map((payload) => payload["title"]),
    ["Add run tags.", "Step 2", "Step 1"],
  );
  assert.deepEqual(payloads[1]?.["dependencies"], []);
  assert.deepEqual(payloads[2]?.["dependencies"], [
    { target_id: beadId(1), type: "blocks" },
  ]);
  assert.match(String(payloads[2]["description"]), /^Needs #cloving-cos-91$/m);
}

async function createIdentities(): Promise<ReturnType<typeof createRequests>> {
  using bridge = fakeStepBridge({
    effects: effects([chain, chain]),
    decisions: approved,
  });
  await goalToTickets(input);
  return createRequests(bridge.requests);
}

async function replayIdentities(): Promise<void> {
  const first = await createIdentities();
  assert.deepEqual(await createIdentities(), first);
  const keys = first.map(
    (request) => `${JSON.stringify(request.scope)} ${request.target}`,
  );
  assert.equal(new Set(keys).size, first.length);
}

async function existingBeadDependency(): Promise<void> {
  const linked = planText([[]]).replace("None.", "Needs #cloving-cos-7");
  using bridge = fakeStepBridge({
    effects: effects([linked, linked]),
    decisions: approved,
  });
  assert.equal((await goalToTickets(input)).kind, "handoff_requested");
  const payloads = beadPayloads(bridge.requests);
  assert.equal(payloads.length, 2);
  assert.deepEqual(payloads[1]?.["dependencies"], [
    { target_id: "cloving-cos-7", type: "blocks" },
  ]);
  assert.match(String(payloads[1]["description"]), /^Needs #cloving-cos-7$/m);
}

async function refusedBeadCreate(): Promise<void> {
  using bridge = fakeStepBridge({
    effects: Object.assign(effects([chain, chain]), {
      "usebeads create": [
        bead(epicId),
        bead(beadId(1)),
        {
          kind: "failed" as const,
          operationId: "create",
          reason: "usebeads-failed",
        },
      ],
    }),
    decisions: approved,
  });
  assert.deepEqual(await goalToTickets(input), {
    kind: "blocked",
    cycleId: input.cycleId,
    evidenceId: "goal-to-tickets",
    reason: "usebeads-failed",
  });
  assert.equal(beadPayloads(bridge.requests).length, 3);
  assert.ok(bridge.requests.every((request) => request[0] !== "handoff"));
  assert.equal(effectRequests(bridge.requests, "label").length, 0);
}

async function lowerIssueNumber(): Promise<void> {
  const reversed = planText([[2], []]);
  using bridge = fakeStepBridge({
    effects: effects([reversed, reversed]),
    decisions: approved,
  });
  assert.equal((await goalToTickets(input)).kind, "handoff_requested");
  const posted = postedTexts(bridge.requests);
  assert.deepEqual(
    posted.map((text) => text.split("\n", 1).join("")),
    ["# Step 2", "# Step 1"],
  );
  assert.match(String(posted[1]), /^Needs #101$/m);
}

const orderCases: readonly Case[] = beads
  ? [
      ["a lower-numbered draft files after its blocker", lowerBeadNumber],
      ["a replay sends the same create identities", replayIdentities],
      ["an existing bead gets a blocks edge", existingBeadDependency],
      ["a refused bead create keeps the earlier beads", refusedBeadCreate],
    ]
  : [["a lower-numbered draft posts after its blocker", lowerIssueNumber]];
for (const [name, body] of orderCases) await test(`CLV-302 ${name}`, body);

await test("CLV-302 a plan with a cycle goes back to the research turn once", async () => {
  using bridge = fakeStepBridge({
    effects: effects([cycle, chain, chain]),
    decisions: approved,
    ...budget,
  });
  assert.equal((await goalToTickets(input)).kind, "handoff_requested");
  const research = effectRequests(bridge.requests, "run-turn").filter(
    (request) => request.scope.operation === "research",
  );
  assert.deepEqual(
    research.map((request) => request.scope.round),
    [1, 2],
  );
  assert.match(
    String(research[1]?.payload),
    /dependency cycle: draft 1 -> draft 2 -> draft 1/,
  );
  assert.equal(createCount(bridge.requests), 3);
});

await test("CLV-302 a second cycle ends the run blocked and posts nothing", async () => {
  using bridge = fakeStepBridge({
    effects: effects([cycle, cycle, chain]),
    decisions: approved,
    ...budget,
  });
  assert.deepEqual(await goalToTickets(input), {
    kind: "blocked",
    cycleId: input.cycleId,
    evidenceId: "goal-to-tickets",
    reason: "plan-cycle",
  });
  assert.equal(effectRequests(bridge.requests, "run-turn").length, 2);
  assert.equal(createCount(bridge.requests), 0);
  assert.ok(
    bridge.requests.every((request) => request[0] !== "waitForDecision"),
  );
});

await test("CLV-302 a plan file without drafts ends the run blocked before a post", async () => {
  using bridge = fakeStepBridge({
    effects: effects(["Some notes.\n", chain]),
    decisions: approved,
    ...budget,
  });
  assert.deepEqual(await goalToTickets(input), {
    kind: "blocked",
    cycleId: input.cycleId,
    evidenceId: "goal-to-tickets",
    reason: "invalid-plan",
  });
  assert.equal(effectRequests(bridge.requests, "run-turn").length, 1);
  assert.equal(createCount(bridge.requests), 0);
});

await test("CLV-302 a plan of 12 tickets after one cycle stays within the effect limit", async () => {
  const twelve = planText(Array.from({ length: 12 }, () => []));
  using bridge = fakeStepBridge({
    effects: effects([cycle, twelve, twelve]),
    decisions: approved,
    ...budget,
  });
  assert.equal((await goalToTickets(input)).kind, "handoff_requested");
  assert.equal(createCount(bridge.requests), 12);
  assert.ok(bridge.spent <= 32);
});

const failures: readonly (readonly [
  string,
  NonNullable<StepScenario["effects"]>,
  string,
])[] = [
  [
    "a plan read with a bad digest",
    {
      "github capture-draft": [completed({ text: chain, digest: "sha256:0" })],
    },
    "invalid-plan-capture",
  ],
  beads
    ? [
        "a bead result without an id",
        { "usebeads create": [completed({ data: {} })] },
        "invalid-bead-result",
      ]
    : [
        "an issue result without a number",
        {
          "github create-issue": [
            completed({ url: "https://github.com/acme/demo/issues/1" }),
          ],
        },
        "invalid-github-result",
      ],
];
for (const [name, change, reason] of failures)
  await test(`CLV-302 ${name} ends the run blocked`, async () => {
    using bridge = fakeStepBridge({
      effects: Object.assign(effects([chain, chain]), change),
      decisions: approved,
      ...budget,
    });
    const outcome = await goalToTickets(input);
    assert.equal("reason" in outcome ? outcome.reason : null, reason);
    assert.ok(createCount(bridge.requests) <= 1);
  });
