import assert from "node:assert/strict";
import { test } from "node:test";
import { fakeStepBridge } from "cloving/workflows/testing";
import {
  commit,
  completed,
  effects,
  partialEffects,
} from "../templates/develop/develop/scenarios.ts";
import {
  answered,
  checkFailed,
  failingRounds,
  failure,
} from "../templates/develop/develop/recovery-scenarios.ts";
import {
  closePullWithBeads,
  developWithBeads,
} from "../templates/develop/develop/usebeads.ts";
import { ticketInput } from "../templates/develop/develop/report.ts";

const beadInput = {
  cycleId: "run-1",
  repository: "main-checkout",
  input: {
    ticket: {
      id: "b-1",
      text: "# Deliver\n\nUseBeads bead: demo/b-1\n\nDo it.",
    },
  },
};

function usebeadsOk() {
  return completed({});
}

function usebeadsFailed() {
  return {
    kind: "failed" as const,
    operationId: "usebeads-call",
    receipt: null,
    reason: "usebeads-failed",
  };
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

await test("UB-4 a recovery round renews the lease, opens a new pull request, and closes after merge", async () => {
  const base = failingRounds([
    ...effects()["github merge"],
    ...effects()["github merge"],
  ]);
  using bridge = fakeStepBridge({
    effects: {
      ...base,
      "github wait-review": [
        completed({
          number: 7,
          commit,
          score: 3,
          summary: "Fix the counter.",
          findings: [{ path: "src/counter.ts", line: 1, body: "Rename it." }],
        }),
        ...base["github wait-review"].slice(1),
      ],
      "usebeads claim": [usebeadsOk()],
      "usebeads renew": [
        usebeadsOk(),
        usebeadsOk(),
        usebeadsOk(),
        usebeadsOk(),
      ],
      "usebeads comment": [usebeadsOk()],
      "usebeads close": [usebeadsOk()],
    },
  });
  assert.deepEqual(await developWithBeads(beadInput), {
    kind: "handoff_requested",
    cycleId: "run-1",
    promotionId: "pull-request-7",
    ticketStatus: "complete",
  });
  assert.deepEqual(usebeadsMethods(bridge.requests), [
    "claim",
    "renew",
    "comment",
    "renew",
    "renew",
    "close",
  ]);
  assert.deepEqual(
    effectRequests(bridge.requests)
      .filter((request) => request.capability === "claude")
      .map((request) => request.scope.round),
    [1, 2],
  );
  const order = effectRequests(bridge.requests).map(
    (request) => `${request.capability}:${request.method}`,
  );
  const review = order.lastIndexOf("github:wait-review");
  const renew = order.indexOf("usebeads:renew", review);
  const merge = order.indexOf("github:merge", renew);
  assert.ok(review >= 0 && renew > review && merge > renew);
});

await test("UB-4 a recovery round that ends unanswered asks to close and blocks the bead", async () => {
  const base = failingRounds([checkFailed, ...effects()["github merge"]]);
  using bridge = fakeStepBridge({
    effects: {
      ...base,
      "github wait-review": [
        completed({
          number: 7,
          commit,
          score: 3,
          summary: "Fix the counter.",
          findings: [{ path: "src/counter.ts", line: 1, body: "Rename it." }],
        }),
        completed({
          number: 7,
          commit,
          score: 4,
          summary: "Risky.",
          findings: [],
        }),
      ],
      "github close-pr": [completed({ number: 7, closed: true })],
      "usebeads claim": [usebeadsOk()],
      "usebeads renew": [
        usebeadsOk(),
        usebeadsOk(),
        usebeadsOk(),
        usebeadsOk(),
      ],
      "usebeads comment": [usebeadsOk(), usebeadsOk()],
      "usebeads update": [usebeadsOk()],
    },
    decisions: [answered("3")],
  });
  assert.deepEqual(await developWithBeads(beadInput), {
    kind: "blocked",
    cycleId: "run-1",
    reason: "pull-request-closed: pull/7",
    evidenceId: "review",
  });
  assert.deepEqual(usebeadsMethods(bridge.requests), [
    "claim",
    "renew",
    "comment",
    "renew",
    "comment",
    "update",
  ]);
});

function closedRoundEffects(method: "comment" | "update") {
  const base = failingRounds([checkFailed, ...effects()["github merge"]]);
  return {
    ...base,
    "github wait-review": [
      completed({
        number: 7,
        commit,
        score: 3,
        summary: "Fix the counter.",
        findings: [{ path: "src/counter.ts", line: 1, body: "Rename it." }],
      }),
      completed({
        number: 7,
        commit,
        score: 4,
        summary: "Risky.",
        findings: [],
      }),
    ],
    "github close-pr": [completed({ number: 7, closed: true })],
    "usebeads claim": [usebeadsOk()],
    "usebeads renew": [usebeadsOk(), usebeadsOk(), usebeadsOk(), usebeadsOk()],
    "usebeads comment": [
      usebeadsOk(),
      method === "comment" ? usebeadsFailed() : usebeadsOk(),
    ],
    "usebeads update": [method === "update" ? usebeadsFailed() : usebeadsOk()],
  };
}

await test("UB-4 a closed recovery round reports a failed bead write-back", async () => {
  for (const method of ["comment", "update"] as const) {
    using bridge = fakeStepBridge({
      effects: closedRoundEffects(method),
      decisions: [answered("3")],
    });
    assert.deepEqual(
      await developWithBeads(beadInput),
      {
        kind: "blocked",
        cycleId: "run-1",
        reason:
          method === "comment" ? "bead-comment-failed" : "bead-block-failed",
        evidenceId: "bead",
      },
      method,
    );
    assert.deepEqual(
      usebeadsMethods(bridge.requests),
      ["claim", "renew", "comment", "renew", "comment", "update"],
      method,
    );
  }
});

await test("UB-4 a finish whose bead close fails reports a failed write-back", async () => {
  using bridge = fakeStepBridge({
    effects: {
      ...effects(),
      "usebeads claim": [usebeadsOk()],
      "usebeads renew": [usebeadsOk(), usebeadsOk()],
      "usebeads comment": [usebeadsOk()],
      "usebeads close": [usebeadsFailed()],
    },
  });
  assert.deepEqual(await developWithBeads(beadInput), {
    kind: "handoff_requested",
    cycleId: "run-1",
    promotionId: "pull-request-7",
    ticketStatus: "complete",
    issueUpdate: "failed",
  });
  assert.deepEqual(usebeadsMethods(bridge.requests), [
    "claim",
    "renew",
    "comment",
    "renew",
    "close",
  ]);
});

await test("UB-4 a partial finish whose bead release fails reports a failed write-back", async () => {
  using bridge = fakeStepBridge({
    effects: {
      ...partialEffects(7, ["Test."]),
      "usebeads claim": [usebeadsOk()],
      "usebeads renew": [usebeadsOk(), usebeadsOk()],
      "usebeads comment": [usebeadsOk(), usebeadsOk()],
      "usebeads release": [usebeadsFailed()],
    },
  });
  assert.deepEqual(await developWithBeads(beadInput), {
    kind: "handoff_requested",
    cycleId: "run-1",
    promotionId: "pull-request-7",
    ticketStatus: "partial",
    issueUpdate: "failed",
  });
  assert.deepEqual(usebeadsMethods(bridge.requests), [
    "claim",
    "renew",
    "comment",
    "renew",
    "comment",
    "release",
  ]);
});

await test("UB-4 a close that fails returns the close failure without bead calls", async () => {
  using bridge = fakeStepBridge({
    effects: { "github close-pr": [failure("github-call-failed")] },
  });
  const result = await closePullWithBeads({
    cycleId: "run-1",
    round: 4,
    pull: { number: 7, url: "pull/7", commit, target: "run-1" },
    feedback: {
      reason: "check-failed",
      output: "failed",
      remaining: [],
      limit: 4,
      conflicts: 0,
    },
    task: ticketInput(beadInput),
  });
  assert.deepEqual(result, {
    kind: "blocked",
    cycleId: "run-1",
    reason: "github-call-failed: pull/7",
    evidenceId: "merge",
  });
  assert.deepEqual(
    effectRequests(bridge.requests).map((request) => request.method),
    ["close-pr"],
  );
});

await test("UB-4 a merge retry that succeeds completes the bead", async () => {
  using bridge = fakeStepBridge({
    effects: {
      ...effects(),
      "github merge": [
        failure("github-network-failed"),
        completed({ number: 7, commit, merged: "merged" }),
      ],
      "usebeads claim": [usebeadsOk()],
      "usebeads renew": [usebeadsOk(), usebeadsOk(), usebeadsOk()],
      "usebeads comment": [usebeadsOk()],
      "usebeads close": [usebeadsOk()],
    },
  });
  assert.deepEqual(await developWithBeads(beadInput), {
    kind: "handoff_requested",
    cycleId: "run-1",
    promotionId: "pull-request-7",
    ticketStatus: "complete",
  });
  assert.deepEqual(usebeadsMethods(bridge.requests), [
    "claim",
    "renew",
    "comment",
    "renew",
    "renew",
    "close",
  ]);
});

await test("UB-4 a lost lease on a merge retry stops before further merges", async () => {
  using bridge = fakeStepBridge({
    effects: {
      ...effects(),
      "github merge": [failure("github-network-failed")],
      "usebeads claim": [usebeadsOk()],
      "usebeads renew": [usebeadsOk(), usebeadsOk(), usebeadsFailed()],
      "usebeads comment": [usebeadsOk()],
    },
  });
  assert.deepEqual(await developWithBeads(beadInput), {
    kind: "blocked",
    cycleId: "run-1",
    reason: "bead-lease-lost",
    evidenceId: "bead",
  });
  assert.deepEqual(usebeadsMethods(bridge.requests), [
    "claim",
    "renew",
    "comment",
    "renew",
    "renew",
  ]);
});

await test("UB-4 a non-network merge failure blocks the bead and stops", async () => {
  for (const merges of [
    [failure("github-forbidden")],
    [failure("github-network-failed"), failure("github-forbidden")],
  ]) {
    const renewals = merges.length + 1;
    using bridge = fakeStepBridge({
      effects: {
        ...effects(),
        "github merge": merges,
        "usebeads claim": [usebeadsOk()],
        "usebeads renew": Array.from({ length: renewals }, () => usebeadsOk()),
        "usebeads comment": [usebeadsOk(), usebeadsOk()],
        "usebeads update": [usebeadsOk()],
      },
    });
    await assert.rejects(() => developWithBeads(beadInput), /github-forbidden/);
    assert.deepEqual(usebeadsMethods(bridge.requests), [
      "claim",
      "renew",
      "comment",
      ...Array.from({ length: renewals - 1 }, () => "renew"),
      "comment",
      "update",
    ]);
  }
});
