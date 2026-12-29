import assert from "node:assert/strict";
import { test } from "node:test";
import {
  claimReply,
  completedOutcome,
  failedOutcome,
  useBeadsUrl,
  withScene,
  type CallOptions,
  type Reply,
  type Scene,
  type SeenCall,
} from "./usebeads-methods-fixture.ts";

const scalarFailures: readonly {
  readonly call: CallOptions;
  readonly reason: string;
}[] = [
  {
    call: { method: "claim", payload: { actor: 42 } },
    reason: "invalid-payload",
  },
  {
    call: { method: "claim", payload: { x_lease_seconds: "7200" } },
    reason: "invalid-payload",
  },
  {
    call: { method: "claim", payload: { lease_seconds: 1.5 } },
    reason: "invalid-payload",
  },
  {
    call: { method: "claim", payload: { leaseSeconds: 0 } },
    reason: "usebeads-invalid-input",
  },
  {
    call: {
      method: "claim",
      payload: { x_lease_seconds: 7200, leaseSeconds: "bad" },
    },
    reason: "invalid-payload",
  },
  { call: { method: "comment", payload: {} }, reason: "invalid-payload" },
  {
    call: { method: "ready", payload: {}, document: "{" },
    reason: "invalid-payload",
  },
  {
    call: { method: "ready", payload: {}, document: "null" },
    reason: "invalid-payload",
  },
  {
    call: { method: "ready", payload: {}, document: null },
    reason: "invalid-payload",
  },
  {
    call: { method: "release", payload: { force: "yes" } },
    reason: "invalid-payload",
  },
  {
    call: {
      method: "update",
      payload: { changes: { title: "A" }, expectedVersion: 4 },
    },
    reason: "invalid-payload",
  },
  {
    call: {
      method: "update",
      payload: {
        changes: { title: "A" },
        expected_version: "4",
        expectedVersion: 4,
      },
    },
    reason: "invalid-payload",
  },
  {
    call: {
      method: "close",
      payload: { expected_version: "4", expectedVersion: 4 },
    },
    reason: "invalid-payload",
  },
  {
    call: {
      method: "release",
      payload: { expected_assignee: "a", expectedAssignee: 4 },
    },
    reason: "invalid-payload",
  },
  {
    call: { method: "update", payload: { changes: [], title: "A" } },
    reason: "invalid-payload",
  },
  {
    call: { method: "update", payload: { changes: null, title: "A" } },
    reason: "invalid-payload",
  },
  {
    call: {
      method: "update",
      payload: { changes: { title: "A" }, revision: "r", if_match: 4 },
    },
    reason: "invalid-payload",
  },
  {
    call: { method: "close", payload: { expected_version: 4 } },
    reason: "invalid-payload",
  },
  {
    call: { method: "add-dependency", payload: { actor: 42, edges: [] } },
    reason: "invalid-payload",
  },
];

function endpointHandler(call: { readonly url: string }): Reply {
  return call.url.endsWith(":claim") ? claimReply() : { body: { ok: true } };
}
function callAt(scene: Scene, index: number): SeenCall {
  const call = scene.calls[index];
  if (call === undefined) throw new Error("missing-call");
  return call;
}
const shapeRequests: readonly CallOptions[] = [
  {
    method: "claim",
    target: "b-1",
    payload: { actor: "clover" },
    operationId: "op-claim-b1",
  },
  {
    method: "release",
    target: "b-1",
    payload: {},
    operationId: "op-rel-1",
  },
  {
    method: "release",
    target: "b-1",
    payload: { expectedAssignee: "bob", actor: "bob" },
    operationId: "op-rel-2",
  },
  {
    method: "comment",
    target: "b-1",
    payload: { text: "hi" },
    operationId: "op-comment",
  },
  {
    method: "claim",
    target: "b-2",
    payload: {},
    operationId: "op-claim-b2",
  },
  {
    method: "claim",
    target: "b-3",
    payload: { leaseSeconds: 300 },
    operationId: "op-claim-b3",
  },
];
const queryRequests: readonly CallOptions[] = [
  {
    method: "claim",
    payload: {},
    operationId: "op-shape-token",
  },
  {
    method: "ready",
    payload: { label: "x", nested: {}, limit: 2, active: true },
    operationId: "op-shape-query",
  },
  {
    method: "update",
    payload: {
      changes: {
        title: "A",
        fencing_token: 9,
        FencingToken: 10,
        x_fencing_token: 11,
      },
      expectedVersion: "4",
      revision: "r4",
      custom: "keep",
    },
    operationId: "op-shape-update",
  },
  {
    method: "update",
    payload: { title: "Only" },
    operationId: "op-shape-update-2",
  },
  { method: "close", payload: {}, operationId: "op-shape-close-1" },
  {
    method: "close",
    payload: { expectedVersion: "6" },
    operationId: "op-shape-close-2",
  },
  {
    method: "update",
    payload: {
      title: "Top",
      fencing_token: 12,
      FencingToken: 13,
      "X-Fencing-Token": "14",
      x_fencing_token: 15,
    },
    operationId: "op-shape-update-3",
  },
];

await test("the usebeads worker rejects malformed payload fields and documents", async () => {
  await withScene(endpointHandler, async (scene) => {
    const setup = await scene.deliver({
      method: "claim",
      payload: {},
      operationId: "op-claim-setup",
    });
    completedOutcome(setup);
    for (const [index, failure] of scalarFailures.entries()) {
      const outcome = await scene.deliver({
        ...failure.call,
        operationId: `op-bad-${String(index)}`,
      });
      assert.equal(failedOutcome(outcome).reason, failure.reason);
    }
    assert.equal(scene.calls.length, 1);
  });
});

await test("the usebeads worker shapes claim, release and comment bodies", async () => {
  await withScene(endpointHandler, async (scene) => {
    for (const request of shapeRequests)
      completedOutcome(await scene.deliver(request));
    assert.deepEqual(
      scene.calls.map((call) => call.url.replace(useBeadsUrl, "")),
      [
        "/t/demo/v0/beads/issues/b-1:claim",
        "/t/demo/v0/beads/issues/b-1:release",
        "/t/demo/v0/beads/issues/b-1:release",
        "/t/demo/v0/beads/issues/b-1/comments",
        "/t/demo/v0/beads/issues/b-2:claim",
        "/t/demo/v0/beads/issues/b-3:claim",
      ],
    );
    assert.deepEqual(
      scene.calls.map((call) => call.body),
      [
        { actor: "clover", x_lease_seconds: 7200 },
        { actor: "cloving", x_fencing_token: 7 },
        {
          actor: "bob",
          expected_assignee: "bob",
          x_fencing_token: 7,
        },
        { author: "cloving", text: "hi" },
        { actor: "cloving", x_lease_seconds: 7200 },
        { actor: "cloving", x_lease_seconds: 300 },
      ],
    );
    for (let index = 0; index < scene.calls.length; index += 1)
      assert.equal(callAt(scene, index).headers["x_fencing_token"], undefined);
  });
});

await test("the usebeads worker shapes update, close and query requests", async () => {
  await withScene(endpointHandler, async (scene) => {
    for (const request of queryRequests)
      completedOutcome(await scene.deliver(request));
    assert.equal(
      callAt(scene, 1).url.replace(useBeadsUrl, ""),
      "/t/demo/v0/beads/ready?label=x&limit=2&active=true",
    );
    assert.deepEqual(callAt(scene, 2).body, {
      actor: "cloving",
      patch: { title: "A", custom: "keep" },
      expected_version: "4",
      x_fencing_token: 7,
    });
    assert.deepEqual(callAt(scene, 3).body, {
      actor: "cloving",
      patch: { title: "Only" },
      x_fencing_token: 7,
    });
    assert.deepEqual(callAt(scene, 4).body, {
      actor: "cloving",
      x_fencing_token: 7,
    });
    assert.deepEqual(callAt(scene, 5).body, {
      actor: "cloving",
      expected_version: "6",
      x_fencing_token: 7,
    });
    assert.deepEqual(callAt(scene, 6).body, {
      actor: "cloving",
      patch: { title: "Top" },
      x_fencing_token: 7,
    });
    assert.equal(callAt(scene, 2).headers["if-match"], '"r4"');
    assert.equal(callAt(scene, 3).headers["if-match"], undefined);
    for (let index = 0; index < scene.calls.length; index += 1)
      assert.equal(callAt(scene, index).headers["x_fencing_token"], undefined);
  });
});
