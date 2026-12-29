import assert from "node:assert/strict";
import { test } from "node:test";
import { fakeStepBridge } from "cloving/workflows/testing";
import { completed, effects } from "../templates/develop/develop/scenarios.ts";
import {
  checkFailed,
  failingRounds,
  failure,
} from "../templates/develop/develop/recovery-scenarios.ts";
import { developWithBeads } from "../templates/develop/develop/usebeads.ts";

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

function shortFailures() {
  return [
    failure("github-network-failed"),
    failure("github-network-failed"),
    failure("github-network-failed"),
    failure("github-network-failed"),
  ];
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

function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  assert.ok(item);
  return item;
}

const firstRoundBase = effects();
const interrupted = failure("claude-turn-interrupted");

const firstRoundStops = [
  {
    name: "report",
    effects: {
      "github prepare": firstRoundBase["github prepare"],
      "claude run-turn": [interrupted, interrupted],
      "usebeads claim": [usebeadsOk()],
      "usebeads comment": [usebeadsOk()],
      "usebeads update": [usebeadsOk()],
    },
    expected: {
      kind: "blocked",
      cycleId: "run-1",
      reason: "turn-interrupted",
      evidenceId: "implement",
    },
    methods: ["claim", "comment", "update"],
  },
  {
    name: "renew",
    effects: {
      ...firstRoundBase,
      "usebeads claim": [usebeadsOk()],
      "usebeads renew": [usebeadsFailed()],
    },
    expected: {
      kind: "blocked",
      cycleId: "run-1",
      reason: "bead-lease-lost",
      evidenceId: "bead",
    },
    methods: ["claim", "renew"],
  },
  {
    name: "open",
    effects: {
      ...firstRoundBase,
      "github open-pr": shortFailures(),
      "usebeads claim": [usebeadsOk()],
      "usebeads renew": [usebeadsOk()],
      "usebeads comment": [usebeadsOk()],
      "usebeads update": [usebeadsOk()],
    },
    expected: {
      kind: "blocked",
      cycleId: "run-1",
      reason: "github-network-failed",
      evidenceId: "pull-request",
    },
    methods: ["claim", "renew", "comment", "update"],
  },
  {
    name: "comment",
    effects: {
      ...firstRoundBase,
      "usebeads claim": [usebeadsOk()],
      "usebeads renew": [usebeadsOk()],
      "usebeads comment": [usebeadsFailed()],
    },
    expected: {
      kind: "blocked",
      cycleId: "run-1",
      reason: "bead-comment-failed",
      evidenceId: "bead",
    },
    methods: ["claim", "renew", "comment"],
  },
  {
    name: "merge",
    effects: {
      ...firstRoundBase,
      "github merge": shortFailures(),
      "usebeads claim": [usebeadsOk()],
      "usebeads renew": [
        usebeadsOk(),
        usebeadsOk(),
        usebeadsOk(),
        usebeadsOk(),
        usebeadsOk(),
      ],
      "usebeads comment": [usebeadsOk(), usebeadsOk()],
      "usebeads update": [usebeadsOk()],
    },
    expected: {
      kind: "blocked",
      cycleId: "run-1",
      reason: "github-network-failed: pull/7",
      evidenceId: "merge",
    },
    methods: [
      "claim",
      "renew",
      "comment",
      "renew",
      "renew",
      "renew",
      "renew",
      "comment",
      "update",
    ],
  },
];

const recoveryRoundBase = failingRounds([
  checkFailed,
  ...effects()["github merge"],
]);

const recoveryRoundStops = [
  {
    name: "report",
    effects: {
      ...recoveryRoundBase,
      "claude run-turn": [
        at(recoveryRoundBase["claude run-turn"], 0),
        interrupted,
        interrupted,
      ],
      "usebeads claim": [usebeadsOk()],
      "usebeads renew": [usebeadsOk(), usebeadsOk()],
      "usebeads comment": [usebeadsOk(), usebeadsOk()],
      "usebeads update": [usebeadsOk()],
    },
    expected: {
      kind: "blocked",
      cycleId: "run-1",
      reason: "turn-interrupted",
      evidenceId: "implement",
    },
    methods: ["claim", "renew", "comment", "renew", "comment", "update"],
  },
  {
    name: "renew",
    effects: {
      ...recoveryRoundBase,
      "usebeads claim": [usebeadsOk()],
      "usebeads renew": [usebeadsOk(), usebeadsOk(), usebeadsFailed()],
      "usebeads comment": [usebeadsOk()],
    },
    expected: {
      kind: "blocked",
      cycleId: "run-1",
      reason: "bead-lease-lost",
      evidenceId: "bead",
    },
    methods: ["claim", "renew", "comment", "renew", "renew"],
  },
  {
    name: "open",
    effects: {
      ...recoveryRoundBase,
      "github open-pr": [
        at(recoveryRoundBase["github open-pr"], 0),
        ...shortFailures(),
      ],
      "usebeads claim": [usebeadsOk()],
      "usebeads renew": [usebeadsOk(), usebeadsOk(), usebeadsOk()],
      "usebeads comment": [usebeadsOk(), usebeadsOk()],
      "usebeads update": [usebeadsOk()],
    },
    expected: {
      kind: "blocked",
      cycleId: "run-1",
      reason: "github-network-failed",
      evidenceId: "pull-request",
    },
    methods: [
      "claim",
      "renew",
      "comment",
      "renew",
      "renew",
      "comment",
      "update",
    ],
  },
  {
    name: "merge",
    effects: {
      ...recoveryRoundBase,
      "github merge": [checkFailed, ...shortFailures()],
      "usebeads claim": [usebeadsOk()],
      "usebeads renew": [
        usebeadsOk(),
        usebeadsOk(),
        usebeadsOk(),
        usebeadsOk(),
        usebeadsOk(),
        usebeadsOk(),
        usebeadsOk(),
      ],
      "usebeads comment": [usebeadsOk(), usebeadsOk()],
      "usebeads update": [usebeadsOk()],
    },
    expected: {
      kind: "blocked",
      cycleId: "run-1",
      reason: "github-network-failed: pull/7",
      evidenceId: "merge",
    },
    methods: [
      "claim",
      "renew",
      "comment",
      "renew",
      "renew",
      "renew",
      "renew",
      "renew",
      "renew",
      "comment",
      "update",
    ],
  },
];

await test("UB-4 first-round stops end the run with their reason", async () => {
  for (const scenario of firstRoundStops) {
    using bridge = fakeStepBridge({ effects: scenario.effects });
    assert.deepEqual(
      await developWithBeads(beadInput),
      scenario.expected,
      scenario.name,
    );
    assert.deepEqual(
      usebeadsMethods(bridge.requests),
      scenario.methods,
      scenario.name,
    );
  }
});

await test("UB-4 a generic blocked stop comments and marks the bead blocked", async () => {
  const scenario = at(firstRoundStops, 0);
  using bridge = fakeStepBridge({ effects: scenario.effects });
  assert.deepEqual(await developWithBeads(beadInput), scenario.expected);
  const calls = effectRequests(bridge.requests).filter(
    (request) => request.capability === "usebeads",
  );
  const comment = calls.find((request) => request.method === "comment");
  const update = calls.find((request) => request.method === "update");
  assert.deepEqual(JSON.parse(comment?.payload ?? "null"), {
    text: "Development blocked: turn-interrupted",
  });
  assert.deepEqual(JSON.parse(update?.payload ?? "null"), {
    changes: { status: "blocked" },
  });
});

await test("UB-4 recovery-round stops end the run with their reason", async () => {
  for (const scenario of recoveryRoundStops) {
    using bridge = fakeStepBridge({ effects: scenario.effects });
    assert.deepEqual(
      await developWithBeads(beadInput),
      scenario.expected,
      scenario.name,
    );
    assert.deepEqual(
      usebeadsMethods(bridge.requests),
      scenario.methods,
      scenario.name,
    );
  }
});

await test("UB-4 a failed bead write-back still blocks a linked GitHub issue", async () => {
  using bridge = fakeStepBridge({
    effects: {
      ...firstRoundBase,
      "github prepare": firstRoundBase["github prepare"],
      "claude run-turn": [interrupted, interrupted],
      "usebeads claim": [usebeadsOk()],
      "usebeads comment": [usebeadsFailed()],
      "usebeads update": [usebeadsOk()],
    },
  });
  const mixedInput = {
    ...beadInput,
    input: {
      ticket: {
        id: "b-1",
        text: "# Deliver\n\nUseBeads bead: demo/b-1\n\nGitHub issue: acme/demo#42 (open)\n\nDo it.",
      },
    },
  };
  assert.deepEqual(await developWithBeads(mixedInput), {
    kind: "blocked",
    cycleId: "run-1",
    reason: "bead-comment-failed",
    evidenceId: "bead",
  });
  const labels = effectRequests(bridge.requests).filter(
    (request) => request.capability === "github" && request.method === "label",
  );
  assert.equal(labels.length, 2);
  assert.deepEqual(JSON.parse(at(labels, 1).payload), {
    owner: "acme",
    repository: "demo",
    number: 42,
    add: ["cloving: blocked"],
    remove: ["cloving: in progress"],
  });
});

await test("UB-4 merge retries renew the bead lease before each attempt", async () => {
  const scenario = at(firstRoundStops, 4);
  using bridge = fakeStepBridge({ effects: scenario.effects });
  await developWithBeads(beadInput);
  const keys = effectRequests(bridge.requests)
    .filter(
      (request) =>
        request.capability === "usebeads" && request.method === "renew",
    )
    .map((request) => request.scope.key);
  assert.deepEqual(keys, [
    "before-open",
    "before-merge",
    "before-merge:retry-1",
    "before-merge:retry-2",
    "before-merge:retry-3",
  ]);
});
