import assert from "node:assert/strict";
import { test } from "node:test";
import { fakeStepBridge } from "cloving/workflows/testing";
import { completed } from "../templates/develop/develop/scenarios.ts";
import { useBeadsFeed } from "../templates/develop/develop/recovery-scenarios.ts";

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
    external_ref: "acme/demo#740",
  },
  {
    id: "b-2",
    title: "Duplicate URL",
    description: "Already tracked on GitHub too.",
    created_at: "2026-11-05T00:00:00Z",
    external_ref: "https://github.com/acme/demo/issues/741",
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
    ["740", "741", "b-3", "b-4"],
  );
  assert.deepEqual(selection.skipped, [
    { id: "b-1", reason: "already on GitHub" },
    { id: "b-2", reason: "already on GitHub" },
    { id: "b-5", reason: "blocked" },
  ]);
  const beadPick = selection.picks.find((pick) => pick.id === "b-3");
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
    ["b-1", "b-2"],
  );
});
