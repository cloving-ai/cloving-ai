import assert from "node:assert/strict";
import { test } from "node:test";
import { record } from "../src/protocol.ts";
import { fakeStepBridge } from "../src/testing.ts";
import { checkedPlan } from "../templates/goal-to-tickets/goal-to-tickets/plan.ts";
import {
  createBead,
  fileDraft,
  fileEpic,
  filePlan,
} from "../templates/goal-to-tickets/goal-to-tickets/beads.ts";
import {
  bead,
  beadId,
  chain,
  completed,
  digest,
  draftText,
  epicId,
  input,
} from "../templates/goal-to-tickets/goal-to-tickets/scenarios.ts";
import { plannedOf } from "../templates/goal-to-tickets/goal-to-tickets/turn.ts";

function field(value: unknown, name: string): unknown {
  return record(value)?.[name];
}

await test("CLV-302 a bead create sends the round and target and reads the created id", async () => {
  using bridge = fakeStepBridge({
    effects: { "usebeads create": [bead(epicId)] },
  });
  assert.equal(
    await createBead({
      round: 2,
      target: "goal-1:draft-2",
      payload: { title: "Step 2" },
    }),
    epicId,
  );
  const request = bridge.requests.at(0);
  assert.ok(request && request[0] === "effect");
  const payload: unknown = JSON.parse(request[1].payload);
  assert.deepEqual(
    {
      capability: request[1].capability,
      method: request[1].method,
      scope: request[1].scope,
      target: request[1].target,
      units: request[1].units,
      payload,
    },
    {
      capability: "usebeads",
      method: "create",
      scope: { phase: "goal", operation: "post", round: 2 },
      target: "goal-1:draft-2",
      units: 1,
      payload: { title: "Step 2" },
    },
  );
});

await test("CLV-302 malformed bead create replies stop with a stable reason", async () => {
  const cases = [
    { ...completed(), result: "not json" },
    {
      kind: "completed" as const,
      operationId: "operation",
      receipt: null,
      result: null,
    },
    { ...completed(), result: "[]" },
    { ...completed(), result: "null" },
    completed({}),
    completed({ data: null }),
    completed({ data: [] }),
    completed({ data: "cloving-cos-1" }),
    completed({ data: {} }),
    completed({ data: { id: 7 } }),
    completed({ data: { id: "-bad" } }),
    completed({ data: { id: "not a bead id" } }),
    completed({ data: { id: "bad-" } }),
    completed({ data: { id: "a".repeat(65) } }),
  ];
  for (const result of cases) {
    using bridge = fakeStepBridge({
      effects: { "usebeads create": [result] },
    });
    await assert.rejects(
      createBead({ round: 0, target: "goal-1:epic", payload: {} }),
      /^Error: invalid-bead-result$/,
    );
    assert.equal(bridge.requests.length, 1);
  }
  using refused = fakeStepBridge({
    effects: {
      "usebeads create": [
        { kind: "refused", reason: "usebeads-not-configured" },
      ],
    },
  });
  await assert.rejects(
    createBead({ round: 0, target: "goal-1:epic", payload: {} }),
    /^Error: usebeads-not-configured$/,
  );
  assert.equal(refused.requests.length, 1);
});

await test("CLV-302 filing the epic collapses whitespace in its title and keeps the goal", async () => {
  const goal = "Add  run\ntags. ";
  using bridge = fakeStepBridge({
    effects: { "usebeads create": [bead(epicId)] },
  });
  assert.equal(await fileEpic({ cycleId: "goal-1", input: { goal } }), epicId);
  const request = bridge.requests.at(0);
  assert.ok(request && request[0] === "effect");
  const payload: unknown = JSON.parse(request[1].payload);
  assert.deepEqual(payload, {
    title: "Add run tags.",
    description: goal,
    issue_type: "epic",
  });
  assert.equal(request[1].scope.round, 0);
  assert.equal(request[1].target, "goal-1:epic");
});

await test("CLV-302 a draft with no blockers files ready under the epic", async () => {
  const plan = checkedPlan(draftText(1, []));
  assert.ok(plan.kind === "plan");
  const draft = plan.order.at(0);
  assert.ok(draft);
  using bridge = fakeStepBridge({
    effects: { "usebeads create": [bead(beadId(1))] },
  });
  const one = await fileDraft({ input, draft, epic: epicId, tickets: [] });
  assert.deepEqual(one, {
    kind: "bead",
    draft: 1,
    id: beadId(1),
    title: "Step 1",
    ready: true,
  });
  const request = bridge.requests.at(0);
  assert.ok(request && request[0] === "effect");
  const payload: unknown = JSON.parse(request[1].payload);
  assert.deepEqual(payload, {
    title: "Step 1",
    description: "## Problem\nStep 1 is missing.\n\n## Dependencies\n\nNone.",
    issue_type: "task",
    parent_id: epicId,
    dependencies: [],
  });
  assert.equal(request[1].scope.round, 1);
  assert.equal(request[1].target, "goal-1:draft-1");
});

await test("CLV-302 a draft with blockers files not ready with sorted unique edges", async () => {
  const plan = checkedPlan(
    `${draftText(1, [])}\n${draftText(2, [1]).replace(
      "Needs draft 1",
      "Needs draft 1\nNeeds #cloving-cos-91\nNeeds #CLV-7",
    )}`,
  );
  assert.ok(plan.kind === "plan");
  const first = plan.order.at(0);
  const second = plan.order.at(1);
  assert.ok(first && second);
  using bridge = fakeStepBridge({
    effects: {
      "usebeads create": [bead(beadId(1)), bead(beadId(2))],
    },
  });
  const one = await fileDraft({
    input,
    draft: first,
    epic: epicId,
    tickets: [],
  });
  const two = await fileDraft({
    input,
    draft: second,
    epic: epicId,
    tickets: [one],
  });
  assert.deepEqual(two, {
    kind: "bead",
    draft: 2,
    id: beadId(2),
    title: "Step 2",
    ready: false,
  });
  const request = bridge.requests.at(1);
  assert.ok(request && request[0] === "effect");
  const payload: unknown = JSON.parse(request[1].payload);
  assert.deepEqual(payload, {
    title: "Step 2",
    description:
      "## Problem\nStep 2 is missing.\n\n## Dependencies\n\nNeeds #cloving-cos-91\nNeeds #cloving-cos-91\nNeeds #CLV-7",
    issue_type: "task",
    parent_id: epicId,
    dependencies: [
      { target_id: "CLV-7", type: "blocks" },
      { target_id: beadId(1), type: "blocks" },
    ],
  });
  assert.equal(request[1].scope.round, 2);
  assert.equal(request[1].target, "goal-1:draft-2");
});

await test("CLV-302 a draft that only references an outside issue is not ready and has no bead edges", async () => {
  const plan = checkedPlan(draftText(1, []).replace("None.", "Needs #586"));
  assert.ok(plan.kind === "plan");
  const draft = plan.order.at(0);
  assert.ok(draft);
  using bridge = fakeStepBridge({
    effects: { "usebeads create": [bead(beadId(1))] },
  });
  const posted = await fileDraft({ input, draft, epic: epicId, tickets: [] });
  assert.equal(posted.ready, false);
  assert.equal(posted.draft, 1);
  const request = bridge.requests.at(0);
  assert.ok(request && request[0] === "effect");
  const payload: unknown = JSON.parse(request[1].payload);
  assert.deepEqual(payload, {
    title: "Step 1",
    description:
      "## Problem\nStep 1 is missing.\n\n## Dependencies\n\nNeeds #586",
    issue_type: "task",
    parent_id: epicId,
    dependencies: [],
  });
});

await test("CLV-302 a draft blocker that was not posted as a bead stops filing", async () => {
  const plan = checkedPlan(chain);
  assert.ok(plan.kind === "plan");
  const blocked = plan.order.find((draft) => draft.number === 2);
  assert.ok(blocked);
  using bridge = fakeStepBridge({});
  await assert.rejects(
    fileDraft({ input, draft: blocked, epic: epicId, tickets: [] }),
    /^Error: invalid-bead-order$/,
  );
  await assert.rejects(
    fileDraft({
      input,
      draft: blocked,
      epic: epicId,
      tickets: [
        { kind: "issue", draft: 1, number: 7, title: "Step 1", ready: true },
      ],
    }),
    /^Error: invalid-bead-order$/,
  );
  assert.deepEqual(bridge.requests, []);
});

await test("CLV-302 filing a plan creates the epic first and a child bead for every draft", async () => {
  const check = checkedPlan(chain);
  assert.ok(check.kind === "plan");
  using bridge = fakeStepBridge({
    effects: {
      "usebeads create": [
        bead(epicId),
        bead(beadId(1)),
        bead(beadId(2)),
        bead(beadId(3)),
      ],
    },
  });
  const posted = await filePlan(
    input,
    plannedOf({ text: chain, digest, check }),
  );
  assert.deepEqual(posted, {
    epic: epicId,
    tickets: [
      { kind: "bead", draft: 1, id: beadId(1), title: "Step 1", ready: true },
      { kind: "bead", draft: 2, id: beadId(2), title: "Step 2", ready: false },
      { kind: "bead", draft: 3, id: beadId(3), title: "Step 3", ready: false },
    ],
  });
  assert.equal(bridge.requests.length, 4);
  const payloads = bridge.requests.map((request) => {
    assert.ok(request[0] === "effect");
    const payload: unknown = JSON.parse(request[1].payload);
    return payload;
  });
  assert.deepEqual(
    payloads.map((payload) => field(payload, "issue_type")),
    ["epic", "task", "task", "task"],
  );
  assert.deepEqual(
    payloads.map((payload) => field(payload, "parent_id")),
    [undefined, epicId, epicId, epicId],
  );
  assert.deepEqual(field(payloads[1], "dependencies"), []);
  assert.deepEqual(field(payloads[2], "dependencies"), [
    { target_id: beadId(1), type: "blocks" },
  ]);
  assert.deepEqual(field(payloads[3], "dependencies"), [
    { target_id: beadId(2), type: "blocks" },
  ]);
});

await test("CLV-302 filing an epic caps its title at 500 UTF-8 bytes", async () => {
  const goal = "é".repeat(300);
  using bridge = fakeStepBridge({
    effects: { "usebeads create": [bead(epicId)] },
  });
  assert.equal(await fileEpic({ cycleId: "goal-1", input: { goal } }), epicId);
  const request = bridge.requests.at(0);
  assert.ok(request && request[0] === "effect");
  const payload: unknown = JSON.parse(request[1].payload);
  assert.equal(field(payload, "title"), "é".repeat(250));
  assert.equal(field(payload, "description"), goal);
});

await test("CLV-302 filing a draft caps its title at 500 UTF-8 bytes", async () => {
  const title = "é".repeat(300);
  const plan = checkedPlan(
    draftText(1, []).replace("# Draft 1: Step 1", `# Draft 1: ${title}`),
  );
  assert.ok(plan.kind === "plan");
  const draft = plan.order.at(0);
  assert.ok(draft);
  using bridge = fakeStepBridge({
    effects: { "usebeads create": [bead(beadId(1))] },
  });
  const posted = await fileDraft({ input, draft, epic: epicId, tickets: [] });
  assert.equal(posted.title, "é".repeat(250));
  const request = bridge.requests.at(0);
  assert.ok(request && request[0] === "effect");
  const payload: unknown = JSON.parse(request[1].payload);
  assert.equal(field(payload, "title"), "é".repeat(250));
  assert.equal(
    field(payload, "description"),
    `${title}\n\n## Problem\nStep 1 is missing.\n\n## Dependencies\n\nNone.`,
  );
});

await test("CLV-302 filing a capped draft with an empty body keeps its full title as the description", async () => {
  const title = "é".repeat(300);
  const plan = checkedPlan(`# Draft 1: ${title}\n`);
  assert.ok(plan.kind === "plan");
  const draft = plan.order.at(0);
  assert.ok(draft);
  using bridge = fakeStepBridge({
    effects: { "usebeads create": [bead(beadId(1))] },
  });
  const posted = await fileDraft({ input, draft, epic: epicId, tickets: [] });
  assert.equal(posted.title, "é".repeat(250));
  const request = bridge.requests.at(0);
  assert.ok(request && request[0] === "effect");
  const payload: unknown = JSON.parse(request[1].payload);
  assert.equal(field(payload, "description"), title);
});
