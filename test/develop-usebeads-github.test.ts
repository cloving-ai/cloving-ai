import assert from "node:assert/strict";
import { test } from "node:test";
import { fakeStepBridge } from "cloving/workflows/testing";
import {
  commit,
  completed,
  effects,
  input,
} from "../templates/develop/develop/scenarios.ts";
import {
  answered,
  failure,
} from "../templates/develop/develop/recovery-scenarios.ts";
import { developWithBeads } from "../templates/develop/develop/usebeads.ts";

const beadIssueInput = {
  cycleId: "run-1",
  repository: "main-checkout",
  input: {
    ticket: {
      id: "b-1",
      text: "UseBeads bead: demo/b-1\nGitHub issue: acme/demo#42 (open)\n\nDo it.",
    },
  },
};

function shortFailures() {
  return [
    failure("github-network-failed"),
    failure("github-network-failed"),
    failure("github-network-failed"),
    failure("github-network-failed"),
  ];
}

function usebeadsOk() {
  return completed({});
}

function effectRequests(
  requests: ReturnType<typeof fakeStepBridge>["requests"],
) {
  return requests
    .filter((request) => request[0] === "effect")
    .map((request) => request[1]);
}

function usebeadsMethods(
  requests: ReturnType<typeof fakeStepBridge>["requests"],
) {
  return effectRequests(requests)
    .filter((request) => request.capability === "usebeads")
    .map((request) => request.method);
}

await test("UB-4 a GitHub issue pull request with a bead claim releases on a rejected start label", async () => {
  using bridge = fakeStepBridge({
    effects: {
      "github prepare": [completed({ lessons: { text: "", bytes: 0 } })],
      "github label": shortFailures(),
      "usebeads claim": [usebeadsOk()],
      "usebeads comment": [usebeadsOk()],
      "usebeads release": [usebeadsOk()],
    },
  });
  assert.deepEqual(await developWithBeads(beadIssueInput), {
    kind: "blocked",
    cycleId: "run-1",
    reason: "github-network-failed",
    evidenceId: "label",
  });
  assert.deepEqual(usebeadsMethods(bridge.requests), [
    "claim",
    "comment",
    "release",
  ]);
});

await test("UB-4 a GitHub ticket through developWithBeads makes no bead calls", async () => {
  using bridge = fakeStepBridge({ effects: effects() });
  assert.deepEqual(await developWithBeads(input), {
    kind: "handoff_requested",
    cycleId: "run-1",
    promotionId: "pull-request-7",
    ticketStatus: "complete",
  });
  assert.equal(
    effectRequests(bridge.requests).some(
      (request) => request.capability === "usebeads",
    ),
    false,
  );
});

await test("UB-4 a GitHub ticket closed without merge makes no bead calls", async () => {
  using bridge = fakeStepBridge({
    effects: {
      ...effects(),
      "github wait-review": [
        completed({
          number: 7,
          commit,
          score: 4,
          summary: "Risky.",
          findings: [],
        }),
      ],
      "github close-pr": [completed({ number: 7, closed: true })],
    },
    decisions: [answered("3")],
  });
  assert.deepEqual(await developWithBeads(input), {
    kind: "blocked",
    cycleId: "run-1",
    reason: "pull-request-closed: pull/7",
    evidenceId: "review",
  });
  assert.equal(
    effectRequests(bridge.requests).some(
      (request) => request.capability === "usebeads",
    ),
    false,
  );
});

await test("UB-4 a GitHub ticket setup failure throws without bead calls", async () => {
  using bridge = fakeStepBridge({
    effects: { "github prepare": [failure("github-network-failed")] },
  });
  await assert.rejects(() => developWithBeads(input), /github-network-failed/);
  assert.equal(
    effectRequests(bridge.requests).some(
      (request) => request.capability === "usebeads",
    ),
    false,
  );
});
