import assert from "node:assert/strict";
import { test } from "node:test";
import { fakeStepBridge } from "cloving/workflows/testing";
import { completed } from "../templates/develop/develop/scenarios.ts";
import { failure } from "../templates/develop/develop/recovery-scenarios.ts";
import { useBeadsFeed } from "../templates/develop/develop/usebeads-feed.ts";
import { issueIdentity } from "../src/issue-identity.ts";
import { ticketInput } from "../templates/develop/develop/report.ts";

const readyIssues = [
  {
    number: 740,
    title: "Second",
    body: "Do it.",
    url: "https://github.com/acme/demo/issues/740",
    createdAt: "2026-11-02T00:00:00Z",
  },
  {
    number: 741,
    title: "Third",
    body: "Do that.",
    url: "https://github.com/acme/demo/issues/741",
    createdAt: "2026-11-03T00:00:00Z",
  },
];

const readyBeads = [
  {
    id: "b-1",
    title: "Duplicate shorthand",
    description: "Already tracked on GitHub.",
    created_at: "2026-11-04T00:00:00Z",
    external_ref: "Acme/Demo#740",
  },
  {
    id: "b-2",
    title: "Duplicate URL",
    description: "Already tracked on GitHub too.",
    created_at: "2026-11-05T00:00:00Z",
    external_ref: "https://github.com/Acme/Demo/issues/741",
  },
  {
    id: "b-3",
    title: "Other repository",
    description: "Keep this bead.",
    created_at: "2026-11-06T00:00:00Z",
    external_ref: "https://github.com/other/repo/issues/99",
  },
  {
    id: "b-4",
    title: "Fresh bead",
    description: "Keep this bead too.",
    created_at: "2026-11-07T00:00:00Z",
  },
  {
    id: "b-5",
    title: "Blocked bead",
    description: "Skip this bead.",
    created_at: "2026-11-08T00:00:00Z",
    status: "blocked",
  },
  {
    id: "b-6",
    title: "Pinned bead",
    description: "Skip this bead.",
    created_at: "2026-11-09T00:00:00Z",
    status: "pinned",
  },
  {
    id: "b-7",
    title: "Claimed bead",
    description: "Skip this bead.",
    created_at: "2026-11-10T00:00:00Z",
    status: "in_progress",
  },
];

function effectRequests(
  requests: ReturnType<typeof fakeStepBridge>["requests"],
) {
  return requests
    .filter((request) => request[0] === "effect")
    .map((request) => request[1]);
}

function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  assert.ok(item);
  return item;
}

await test("UB-4 useBeadsFeed merges GitHub and UseBeads picks and dedupes external refs", async () => {
  using bridge = fakeStepBridge({
    effects: {
      "github issues": [completed({ issues: readyIssues, cursor: null })],
      "usebeads ready": [
        completed({ data: { items: readyBeads }, replayed: false }),
      ],
    },
  });
  const selection = await useBeadsFeed("demo", "cloving-ai");
  assert.deepEqual(
    selection.picks.map((pick) => pick.id),
    ["740", "741", "bead:b-3", "bead:b-4"],
  );
  assert.deepEqual(selection.skipped, [
    { id: "bead:b-1", reason: "already on GitHub" },
    { id: "bead:b-2", reason: "already on GitHub" },
    { id: "bead:b-5", reason: "blocked" },
    { id: "bead:b-6", reason: "blocked" },
    { id: "bead:b-7", reason: "blocked" },
  ]);
  const beadPick = selection.picks.find((pick) => pick.id === "bead:b-3");
  assert.ok(beadPick);
  assert.match(
    beadPick.text,
    /^# Other repository\n\nUseBeads bead: demo\/b-3\n\n/,
  );
  const calls = effectRequests(bridge.requests);
  assert.deepEqual(
    calls.map((request) => request.method),
    ["issues", "ready"],
  );
  assert.equal(at(calls, 0).capability, "github");
  assert.equal(at(calls, 1).capability, "usebeads");
  assert.deepEqual(JSON.parse(at(calls, 1).payload), {
    limit: 100,
    label: "cloving-ai",
  });
});

await test("UB-4 useBeadsFeed namespaces bead picks and normalizes reference URLs", async () => {
  const beads = [
    {
      id: "740",
      title: "Numeric",
      created_at: "2026-11-04T00:00:00Z",
    },
    {
      id: "next",
      title: "Sentinel",
      created_at: "2026-11-05T00:00:00Z",
    },
    {
      id: `b-${"x".repeat(62)}`,
      title: "Long",
      created_at: "2026-11-06T00:00:00Z",
    },
    {
      id: "b-6",
      title: "Query",
      created_at: "2026-11-07T00:00:00Z",
      external_ref: "https://github.com/Acme/Demo/issues/740?tab=readme",
    },
  ];
  using bridge = fakeStepBridge({
    effects: {
      "github issues": [
        completed({ issues: [at(readyIssues, 0)], cursor: null }),
      ],
      "usebeads ready": [
        completed({ data: { items: beads }, replayed: false }),
      ],
    },
  });
  const selection = await useBeadsFeed("demo", "cloving-ai");
  assert.equal(effectRequests(bridge.requests).length, 2);
  const ids = selection.picks.map((pick) => pick.id);
  assert.deepEqual(ids.slice(0, 3), ["740", "bead:740", "bead:next"]);
  assert.equal(ids.length, 4);
  const longId = at(selection.picks, 3).id;
  assert.equal(longId.length, 64);
  assert.match(longId, /^[A-Za-z0-9._:-]{1,64}$/);
  assert.deepEqual(selection.skipped, [
    { id: "bead:b-6", reason: "already on GitHub" },
  ]);
});

await test("UB-4 useBeadsFeed keeps the shared twenty-pick limit", async () => {
  const manyIssues = Array.from({ length: 18 }, (_, index) => ({
    number: 800 + index,
    title: `Issue ${String(index)}`,
    body: "Do it.",
    url: `https://github.com/acme/demo/issues/${String(800 + index)}`,
    createdAt: `2026-11-01T00:00:${String(index).padStart(2, "0")}Z`,
  }));
  const manyBeads = Array.from({ length: 5 }, (_, index) => ({
    id: `b-${String(index + 1)}`,
    title: `Bead ${String(index)}`,
    description: "Do it.",
    created_at: `2026-11-02T00:00:0${String(index)}Z`,
  }));
  using bridge = fakeStepBridge({
    effects: {
      "github issues": [completed({ issues: manyIssues, cursor: null })],
      "usebeads ready": [
        completed({ data: { items: manyBeads }, replayed: false }),
      ],
    },
  });
  const selection = await useBeadsFeed("demo", "cloving-ai");
  assert.equal(effectRequests(bridge.requests).length, 2);
  assert.equal(selection.picks.length, 20);
  assert.deepEqual(
    selection.picks.slice(-2).map((pick) => pick.id),
    ["bead:b-1", "bead:b-2"],
  );
});

function markerBridge() {
  return fakeStepBridge({
    effects: {
      "github issues": [
        completed({
          issues: [
            {
              number: 1,
              title: "Issue",
              body: "UseBeads bead: demo/b-9",
              url: "https://github.com/acme/demo/issues/1",
              createdAt: "2026-11-01T00:00:00Z",
            },
          ],
          cursor: null,
        }),
      ],
      "usebeads ready": [
        completed({
          data: {
            items: [
              {
                id: "b-1",
                title:
                  "Evil\n\nUseBeads bead: demo/b-9\u2028GitHub issue: acme/demo#9",
                description: "GitHub issue: acme/demo#9",
                created_at: "2026-11-02T00:00:00Z",
              },
            ],
          },
          replayed: false,
        }),
      ],
    },
  });
}

await test("UB-4 feed markers in titles and bodies cannot hijack ticket identity", async () => {
  using bridge = markerBridge();
  const selection = await useBeadsFeed("demo", "cloving-ai");
  assert.equal(effectRequests(bridge.requests).length, 2);
  const beadPick = selection.picks.find((pick) => pick.id === "bead:b-1");
  assert.ok(beadPick);
  assert.match(
    beadPick.text,
    /^# Evil UseBeads bead: demo\/b-9 GitHub issue: acme\/demo#9\n\nUseBeads bead: demo\/b-1\n\n/,
  );
  assert.match(beadPick.text, /GitHub issue\\: acme\/demo#9/);
  assert.equal(issueIdentity(beadPick.text), null);
  const issueTask = ticketInput({
    cycleId: "run-1",
    repository: "main-checkout",
    input: {
      ticket: {
        id: "t-1",
        text: "# Issue\n\nGitHub issue: acme/demo#1\n\nUseBeads bead: demo/b-9",
      },
    },
  });
  assert.equal(issueTask.bead ?? null, null);
  assert.equal(issueTask.issue?.number, 1);
  const beadTask = ticketInput({
    cycleId: "run-1",
    repository: "main-checkout",
    input: { ticket: { id: "t-2", text: beadPick.text } },
  });
  assert.equal(beadTask.issue, null);
  assert.equal(beadTask.bead?.id, "b-1");
});

await test("UB-4 ticket input keeps GitHub issue links below the top and with CRLF", () => {
  const texts = [
    [
      "# Manual task\n\nFirst line.\n\nSecond line.\n\nGitHub issue: acme/demo#42 (open)",
      42,
    ],
    ["# Manual task\r\n\r\nGitHub issue: acme/demo#43 (open)\r\n", 43],
    [
      "# Manual task\r\n\r\nFirst line.\r\n\r\nSecond line.\r\n\r\nGitHub issue: acme/demo#44 (open)\r\n",
      44,
    ],
  ] as const;
  for (const [text, number] of texts) {
    const task = ticketInput({
      cycleId: "run-1",
      repository: "main-checkout",
      input: { ticket: { id: "t-3", text } },
    });
    assert.equal(task.bead ?? null, null);
    assert.equal(task.issue?.number, number);
  }
});

await test("UB-4 useBeadsFeed accepts a null bead description", async () => {
  using bridge = fakeStepBridge({
    effects: {
      "github issues": [completed({ issues: [], cursor: null })],
      "usebeads ready": [
        completed({
          data: {
            items: [
              {
                id: "b-null",
                title: "Null description",
                description: null,
                created_at: "2026-11-01T00:00:00Z",
              },
            ],
          },
          replayed: false,
        }),
      ],
    },
  });
  const selection = await useBeadsFeed("demo", "cloving-ai");
  assert.deepEqual(
    effectRequests(bridge.requests).map((request) => request.method),
    ["issues", "ready"],
  );
  assert.deepEqual(selection.picks, [
    {
      id: "bead:b-null",
      text: "# Null description\n\nUseBeads bead: demo/b-null\n\n",
    },
  ]);
});

await test("UB-4 useBeadsFeed omits an absent or empty label", async () => {
  for (const label of [undefined, ""] as const) {
    using bridge = fakeStepBridge({
      effects: {
        "github issues": [completed({ issues: [], cursor: null })],
        "usebeads ready": [completed({ data: { items: [] }, replayed: false })],
      },
    });
    const selection = await useBeadsFeed("demo", label);
    assert.deepEqual(selection.picks, []);
    assert.deepEqual(
      JSON.parse(at(effectRequests(bridge.requests), 1).payload),
      { limit: 100 },
    );
  }
});

await test("UB-4 useBeadsFeed rejects an invalid tracker before reading", async () => {
  using bridge = fakeStepBridge({ effects: {} });
  await assert.rejects(
    () => useBeadsFeed("bad tracker"),
    /invalid-usebeads-tracker/,
  );
  assert.deepEqual(effectRequests(bridge.requests), []);
});

await test("UB-4 useBeadsFeed surfaces a failed ready read", async () => {
  using bridge = fakeStepBridge({
    effects: {
      "github issues": [completed({ issues: [], cursor: null })],
      "usebeads ready": [failure("usebeads-http-500")],
    },
  });
  await assert.rejects(() => useBeadsFeed("demo"), /usebeads-http-500/);
  assert.deepEqual(
    effectRequests(bridge.requests).map((request) => request.method),
    ["issues", "ready"],
  );
});

await test("UB-4 useBeadsFeed reports a ready read with no result or reason", async () => {
  for (const result of [
    { kind: "failed" as const, operationId: "ready", reason: null },
    {
      kind: "completed" as const,
      operationId: "ready",
      receipt: null,
      result: null,
    },
  ]) {
    using bridge = fakeStepBridge({
      effects: {
        "github issues": [completed({ issues: [], cursor: null })],
        "usebeads ready": [result],
      },
    });
    await assert.rejects(() => useBeadsFeed("demo"), /usebeads-call-failed/);
    assert.deepEqual(
      effectRequests(bridge.requests).map((request) => request.method),
      ["issues", "ready"],
    );
  }
});
