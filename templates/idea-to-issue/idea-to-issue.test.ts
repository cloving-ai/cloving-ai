import assert from "node:assert/strict";
import { test } from "node:test";
import { fakeStepBridge } from "cloving/workflows/testing";
import { ideaToIssue } from "./idea-to-issue.ts";
import {
  input,
  text,
  digest,
  effects,
  selection,
  effectPayloads,
  readyLabel,
  beadId,
  beadPayload,
} from "./idea-to-issue/scenarios.ts";

const beads = selection.file === "usebeads";
const humanCount =
  Number(selection.review === "person") + Number(selection.post === "person");

await test("CLV-222 the selected complete configuration posts and delivers the issue", async () => {
  using bridge = fakeStepBridge({
    effects: effects(),
    decisions: [
      { decision: "approved", answer: null },
      { decision: "approved", answer: null },
    ],
    ...(beads ? {} : { effectLimit: 9 }),
  });
  assert.deepEqual(await ideaToIssue(input), {
    kind: "handoff_requested",
    cycleId: input.cycleId,
    promotionId: beads ? `bead-${beadId}` : "issue-42",
  });
  const gates = bridge.requests.filter(
    (request) => request[0] === "waitForDecision",
  );
  assert.equal(gates.length, humanCount);
  for (const gate of gates) assert.ok(gate[1].prompt.includes(text));
  const post = bridge.requests.find(
    (request) =>
      request[0] === "effect" &&
      request[1].method === (beads ? "create" : "create-issue"),
  );
  assert.ok(post && post[0] === "effect");
  assert.equal(post[1].capability, beads ? "usebeads" : "github");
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
  const capture = bridge.requests.findLastIndex(
    (request) =>
      request[0] === "effect" && request[1].method === "capture-draft",
  );
  assert.equal(
    beads ? capture === bridge.requests.indexOf(post) - 1 : true,
    true,
  );
  assert.equal(
    bridge.requests.filter((request) => request[0] === "handoff").length,
    Number(selection.next === "develop"),
  );
  assert.deepEqual(
    effectPayloads(bridge.requests, "label"),
    selection.next === "queue" ? [readyLabel] : [],
  );
});

await test("CLV-222 a refused post preserves the draft and stops delivery", async () => {
  const failed = {
    kind: "failed" as const,
    operationId: "post",
    reason: "draft-changed",
  };
  using bridge = fakeStepBridge({
    effects: beads
      ? { ...effects(), "usebeads create": [failed] }
      : { ...effects(), "github create-issue": [failed] },
    decisions: [
      { decision: "approved", answer: null },
      { decision: "approved", answer: null },
    ],
  });
  assert.deepEqual(await ideaToIssue(input), {
    kind: "blocked",
    evidenceId: "idea-to-issue",
    cycleId: input.cycleId,
    reason: "draft-changed",
  });
  assert.ok(bridge.requests.every((request) => request[0] !== "handoff"));
  const last = bridge.requests.at(-1);
  assert.ok(
    last &&
      last[0] === "effect" &&
      last[1].method === (beads ? "create" : "create-issue"),
  );
});
