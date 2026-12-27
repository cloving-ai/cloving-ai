import assert from "node:assert/strict";
import { test } from "node:test";
import { fakeStepBridge } from "../src/testing.ts";
import { postBead } from "../templates/idea-to-issue/idea-to-issue/beads.ts";
import { handoffIssue } from "../templates/idea-to-issue/idea-to-issue/next.ts";
import {
  beadId,
  completed,
  digest,
  text,
  input,
} from "../templates/idea-to-issue/idea-to-issue/scenarios.ts";

await test("CLV-222 a bead post sends the captured heading and body to usebeads create", async () => {
  using bridge = fakeStepBridge({
    effects: {
      "github capture-draft": [completed({ text, digest })],
      "usebeads create": [completed({ data: { id: beadId } })],
    },
  });
  assert.deepEqual(await postBead(input, []), { kind: "bead", id: beadId });
  assert.equal(bridge.requests.length, 2);
  const capture = bridge.requests.at(0);
  assert.ok(capture && capture[0] === "effect");
  assert.equal(capture[1].capability, "github");
  assert.equal(capture[1].method, "capture-draft");
  const create = bridge.requests.at(1);
  assert.ok(create && create[0] === "effect");
  assert.equal(create[1].capability, "usebeads");
  assert.equal(create[1].method, "create");
  assert.deepEqual(create[1].scope, {
    phase: "idea",
    operation: "post",
    round: 1,
  });
  assert.equal(create[1].target, input.cycleId);
  assert.equal(create[1].units, 1);
  assert.deepEqual(JSON.parse(create[1].payload), {
    title: "Run costs",
    issue_type: "task",
    description: "Show the cost.",
  });
});

await test("CLV-222 a bead post trims CRLF drafts and accepts a pinned matching digest", async () => {
  const longId = "a".repeat(64);
  using bridge = fakeStepBridge({
    effects: {
      "github capture-draft": [
        completed({
          text: "#   Run   costs  \r\n\r\nLine one\r\nLine two\r\n",
          digest,
        }),
      ],
      "usebeads create": [completed({ data: { id: longId } })],
    },
  });
  assert.deepEqual(
    await postBead(input, [digest, `sha256:${"b".repeat(64)}`]),
    { kind: "bead", id: longId },
  );
  const create = bridge.requests.at(1);
  assert.ok(create && create[0] === "effect");
  assert.deepEqual(JSON.parse(create[1].payload), {
    title: "Run   costs",
    issue_type: "task",
    description: "Line one\nLine two",
  });
});

await test("CLV-222 a bead post rejects a capture whose digest differs from the expected one", async () => {
  using bridge = fakeStepBridge({
    effects: {
      "github capture-draft": [completed({ text, digest })],
    },
  });
  await assert.rejects(
    postBead(input, [`sha256:${"b".repeat(64)}`]),
    /^Error: draft-changed$/,
  );
  assert.equal(bridge.requests.length, 1);
});

await test("CLV-222 malformed bead results stop the post with invalid-bead-result", async () => {
  const cases = [
    { ...completed(), result: "not json" },
    {
      kind: "completed" as const,
      operationId: "operation",
      receipt: null,
      result: null,
    },
    { ...completed(), result: "[]" },
    completed(),
    completed({}),
    completed({ data: null }),
    completed({ data: [] }),
    completed({ data: "cloving-cos-1" }),
    completed({ data: {} }),
    completed({ data: { id: 7 } }),
    completed({ data: { id: "" } }),
    completed({ data: { id: "not a bead id" } }),
    completed({ data: { id: "-bad" } }),
    completed({ data: { id: "bad-" } }),
    completed({ data: { id: "a".repeat(65) } }),
  ];
  for (const result of cases) {
    using bridge = fakeStepBridge({
      effects: {
        "github capture-draft": [completed({ text, digest })],
        "usebeads create": [result],
      },
    });
    await assert.rejects(postBead(input, []), /^Error: invalid-bead-result$/);
    assert.equal(bridge.requests.length, 2);
  }
});

await test("CLV-222 a refused usebeads create stops the bead post", async () => {
  using bridge = fakeStepBridge({
    effects: {
      "github capture-draft": [completed({ text, digest })],
      "usebeads create": [
        { kind: "refused", reason: "usebeads-not-configured" },
      ],
    },
  });
  await assert.rejects(postBead(input, []), /^Error: usebeads-not-configured$/);
  assert.equal(bridge.requests.length, 2);
});

await test("CLV-222 a captured draft without a heading is rejected before any bead create", async () => {
  for (const captured of [
    "No heading.\n\nBody.\n",
    "#NoSpace\n\nBody.\n",
    " # Indented\n\nBody.\n",
  ]) {
    using bridge = fakeStepBridge({
      effects: {
        "github capture-draft": [completed({ text: captured, digest })],
      },
    });
    await assert.rejects(postBead(input, []), /^Error: invalid-draft$/);
    assert.equal(bridge.requests.length, 1);
  }
});

const postedBead = { kind: "bead" as const, id: beadId };
const postedIssue = {
  kind: "issue" as const,
  number: 42,
  owner: "acme",
  repository: "demo",
};

await test("CLV-222 a handoff of a bead passes the bead id and reports a bead promotion", async () => {
  using bridge = fakeStepBridge({});
  const outcome = await handoffIssue(input, postedBead);
  assert.deepEqual(outcome, {
    kind: "handoff_requested",
    cycleId: "idea-1",
    promotionId: `bead-${beadId}`,
  });
  assert.deepEqual(bridge.requests, [
    ["handoff", { workflowId: "develop", input: { ticket: beadId } }],
  ]);
});

await test("CLV-222 a failed handoff of a bead reports its reason without queueing it", async () => {
  using bridge = fakeStepBridge({
    effects: {
      handoff: [{ kind: "refused", reason: "workflow-active" }],
    },
  });
  const outcome = await handoffIssue(input, postedBead);
  assert.deepEqual(outcome, {
    kind: "handoff_requested",
    cycleId: "idea-1",
    promotionId: `bead-${beadId}`,
    reason: "workflow-active",
  });
  assert.equal(bridge.requests.length, 1);
});

await test("CLV-222 a failed handoff of an issue labels it ready and reports both outcomes", async () => {
  using bridge = fakeStepBridge({
    effects: {
      handoff: [{ kind: "refused", reason: "workflow-active" }],
      "github label": [completed({})],
    },
  });
  const outcome = await handoffIssue(input, postedIssue);
  assert.deepEqual(outcome, {
    kind: "handoff_requested",
    cycleId: "idea-1",
    promotionId: "issue-42",
    reason: "workflow-active",
  });
  const label = bridge.requests.at(1);
  assert.ok(label?.[0] === "effect");
  assert.equal(label[1].capability, "github");
  assert.equal(label[1].method, "label");
  assert.equal(label[1].target, input.cycleId);
  assert.deepEqual(JSON.parse(label[1].payload), {
    owner: "acme",
    repository: "demo",
    number: 42,
    add: ["cloving: ready"],
    remove: [],
  });
});

await test("CLV-222 a failed handoff and refused label of an issue reports both failures", async () => {
  using bridge = fakeStepBridge({
    effects: {
      handoff: [{ kind: "refused", reason: "workflow-active" }],
      "github label": [
        { kind: "failed", operationId: "label", reason: "github-call-failed" },
      ],
    },
  });
  const outcome = await handoffIssue(input, postedIssue);
  assert.deepEqual(outcome, {
    kind: "handoff_requested",
    cycleId: "idea-1",
    promotionId: "issue-42",
    reason: "workflow-active",
    issueUpdate: "failed",
  });
  assert.equal(bridge.requests.length, 2);
});

await test("CLV-222 a bead post caps its title at 500 UTF-8 bytes", async () => {
  const title = "é".repeat(300);
  using bridge = fakeStepBridge({
    effects: {
      "github capture-draft": [
        completed({ text: `# ${title}\n\nBody\n`, digest }),
      ],
      "usebeads create": [completed({ data: { id: beadId } })],
    },
  });
  assert.deepEqual(await postBead(input, [digest]), {
    kind: "bead",
    id: beadId,
  });
  const create = bridge.requests.at(1);
  assert.ok(create && create[0] === "effect");
  const payload: unknown = JSON.parse(create[1].payload);
  assert.deepEqual(payload, {
    title: "é".repeat(250),
    issue_type: "task",
    description: `${title}\n\nBody`,
  });
});

await test("CLV-222 a capped bead title of a heading-only draft is the whole description", async () => {
  const title = "é".repeat(300);
  using bridge = fakeStepBridge({
    effects: {
      "github capture-draft": [completed({ text: `# ${title}\n`, digest })],
      "usebeads create": [completed({ data: { id: beadId } })],
    },
  });
  assert.deepEqual(await postBead(input, [digest]), {
    kind: "bead",
    id: beadId,
  });
  const create = bridge.requests.at(1);
  assert.ok(create && create[0] === "effect");
  assert.deepEqual(JSON.parse(create[1].payload), {
    title: "é".repeat(250),
    issue_type: "task",
    description: title,
  });
});
