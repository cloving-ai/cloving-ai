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
import { useBeadsFeed } from "../templates/develop/develop/usebeads-feed.ts";
import { ticketInput } from "../templates/develop/develop/report.ts";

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

function issuesFor(start: number, count: number) {
  return Array.from({ length: count }, (_, index) => ({
    number: start + index,
    title: `Issue ${String(start + index)}`,
    body: `## Dependencies\n\nNeeds #${String(1000 + start + index)}.`,
    url: `https://github.com/acme/demo/issues/${String(start + index)}`,
    createdAt: `2026-11-01T00:00:${String(index % 60).padStart(2, "0")}Z`,
  }));
}

function states(numbers: readonly number[]) {
  return {
    kind: "completed" as const,
    operationId: "states",
    receipt: null,
    result: JSON.stringify(
      numbers.map((number) => ({ number, state: "closed" })),
    ),
  };
}

function blockerNumbers(payload: string): readonly number[] {
  const parsed: unknown = JSON.parse(payload);
  if (typeof parsed !== "object" || parsed === null || !("numbers" in parsed))
    throw new Error("missing numbers");
  const numbers = parsed.numbers;
  if (
    !Array.isArray(numbers) ||
    !numbers.every((number): number is number => typeof number === "number")
  )
    throw new Error("invalid numbers");
  return numbers;
}

await test("UB-4 useBeadsFeed reads every issue page and blocker batch", async () => {
  const first = issuesFor(1000, 50);
  const second = issuesFor(1050, 10);
  const blockers = Array.from({ length: 60 }, (_, index) => 2000 + index);
  using bridge = fakeStepBridge({
    effects: {
      "github issues": [
        completed({ issues: first, cursor: 2 }),
        completed({ issues: second, cursor: null }),
      ],
      "usebeads ready": [completed({ data: { items: [] }, replayed: false })],
      "github issue-states": [
        states(blockers.slice(0, 50)),
        states(blockers.slice(50)),
      ],
    },
  });
  const selection = await useBeadsFeed("demo", "cloving-ai");
  assert.equal(selection.picks.length, 20);
  const calls = effectRequests(bridge.requests);
  assert.deepEqual(
    calls.map((request) => request.method),
    ["issues", "issues", "ready", "issue-states", "issue-states"],
  );
  const batches = calls
    .filter((request) => request.method === "issue-states")
    .map((request) => blockerNumbers(request.payload));
  assert.deepEqual(
    batches.map((batch) => batch.length),
    [50, 10],
  );
});

await test("UB-4 useBeadsFeed pages past the old forty-page cap and still reads blockers", async () => {
  const pages = Array.from({ length: 50 }, (_, index) =>
    completed({
      issues: issuesFor(1000 + index * 2, 2),
      cursor: index === 49 ? null : (index + 1) * 2,
    }),
  );
  const blockers = Array.from({ length: 100 }, (_, index) => 2000 + index);
  using bridge = fakeStepBridge({
    effects: {
      "github issues": pages,
      "usebeads ready": [completed({ data: { items: [] }, replayed: false })],
      "github issue-states": [
        states(blockers.slice(0, 50)),
        states(blockers.slice(50)),
      ],
    },
  });
  const selection = await useBeadsFeed("demo", "cloving-ai");
  assert.equal(selection.picks.length, 20);
  assert.deepEqual(selection.skipped, []);
  const calls = effectRequests(bridge.requests);
  assert.equal(
    calls.filter((request) => request.method === "issues").length,
    50,
  );
  const batches = calls
    .filter((request) => request.method === "issue-states")
    .map((request) => blockerNumbers(request.payload));
  assert.deepEqual(
    batches.map((batch) => batch.length),
    [50, 50],
  );
  assert.deepEqual(
    [...batches.flat()].sort((a, b) => a - b),
    blockers,
  );
});

await test("UB-4 useBeadsFeed stays within the shared GitHub read budget", async () => {
  const all = issuesFor(1000, 100).map((issue, index) =>
    index < 38
      ? { ...issue, body: heavyDependencies(index) }
      : { ...issue, body: "" },
  );
  const numbers = Array.from({ length: 1850 }, (_, index) => 10000 + index);
  const pages = Array.from({ length: 50 }, (_, index) =>
    completed({
      issues: all.slice(index * 2, index * 2 + 2),
      cursor: index === 49 ? null : (index + 1) * 2,
    }),
  );
  using bridge = fakeStepBridge({
    effects: {
      "github issues": pages,
      "usebeads ready": [completed({ data: { items: [] }, replayed: false })],
      "github issue-states": Array.from({ length: 37 }, (_, index) =>
        states(numbers.slice(index * 50, (index + 1) * 50)),
      ),
    },
  });
  const selection = await useBeadsFeed("demo", "cloving-ai");
  assert.equal(selection.picks.length, 20);
  const calls = effectRequests(bridge.requests);
  assert.equal(
    calls.filter((request) => request.method === "issues").length,
    50,
  );
  assert.equal(
    calls.filter((request) => request.method === "issue-states").length,
    37,
  );
  assert.equal(
    calls.filter((request) => request.capability === "github").length,
    87,
  );
  assert.equal(calls.length, 88);
});

function heavyDependencies(index: number): string {
  const start = 10000 + index * 50;
  const numbers = Array.from(
    { length: 50 },
    (_, offset) => `#${String(start + offset)}`,
  );
  return `## Dependencies\n\nNeeds ${numbers.join(", ")}.`;
}

await test("UB-4 ticket input reads CRLF bead tickets", () => {
  const cases = [
    [
      "UseBeads bead: demo/b-9\r\nGitHub issue: acme/demo#44 (open)\r\n\r\nDo it.",
      "b-9",
      44,
    ],
    ["# Title\r\n\r\nUseBeads bead: demo/b-10\r\n", "b-10", null],
    [
      "UseBeads bead: demo/b-11\r\n\r\nDo it.\r\n\r\nGitHub issue: acme/demo#45 (open)\r\n",
      "b-11",
      45,
    ],
    [
      "# Title\u2028GitHub issue: acme/demo#46 (open)\r\n\r\nUseBeads bead: demo/b-12\r\n",
      "b-12",
      null,
    ],
    [
      "UseBeads bead: demo/b-13\r\nGitHub issue: acme/demo\r\nGitHub issue: acme/demo#47 (open)\r\n",
      "b-13",
      null,
    ],
    [
      "UseBeads bead: demo/b-14\r\nGitHub issue: acme/demo#47 (open)\r\nGitHub issue: acme/demo#48 (open)\r\n",
      "b-14",
      null,
    ],
    [
      "UseBeads bead: demo/b-15\r\nGitHub issue: acme/demo#047 (open)\r\n",
      "b-15",
      null,
    ],
    [
      "UseBeads bead: demo/b-16\r\nGitHub issue: acme/demo#49 (open) extra\r\n",
      "b-16",
      null,
    ],
  ] as const;
  for (const [text, id, issueNumber] of cases) {
    const task = ticketInput({
      cycleId: "run-1",
      repository: "main-checkout",
      input: { ticket: { id: "t-4", text } },
    });
    assert.equal(task.bead?.tracker, "demo");
    assert.equal(task.bead.id, id);
    assert.equal(task.issue?.number ?? null, issueNumber);
  }
});

await test("UB-4 ticket input lowercases issue identity", () => {
  const lower = ticketInput({
    cycleId: "run-1",
    repository: "main-checkout",
    input: {
      ticket: {
        id: "t-4",
        text: "UseBeads bead: demo/b-17\r\nGitHub issue: Acme/Demo#50 (closed)\r\n",
      },
    },
  });
  assert.equal(lower.issue?.owner, "acme");
  assert.equal(lower.issue.repository, "demo");
  assert.equal(lower.issue.number, 50);
});

await test("UB-4 ticket input accepts an underscore owner", () => {
  const task = ticketInput({
    cycleId: "run-1",
    repository: "main-checkout",
    input: {
      ticket: {
        id: "t-4",
        text: "UseBeads bead: demo/b-18\r\nGitHub issue: jdoe_acme/demo#51 (open)\r\n",
      },
    },
  });
  assert.equal(task.issue?.owner, "jdoe_acme");
  assert.equal(task.issue.repository, "demo");
  assert.equal(task.issue.number, 51);
});
