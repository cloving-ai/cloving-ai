import assert from "node:assert/strict";
import { test } from "node:test";
import { fakeStepBridge } from "cloving/workflows/testing";
import { completed } from "../templates/develop/develop/scenarios.ts";
import { useBeadsFeed } from "../templates/develop/develop/usebeads-feed.ts";
import { readyBeadsOf } from "../templates/develop/develop/feed-results.ts";
import {
  mixedSelected,
  selected,
  type ReadyBead,
} from "../templates/develop/develop/feed-selection.ts";

function effectRequests(
  requests: ReturnType<typeof fakeStepBridge>["requests"],
) {
  return requests
    .filter((request) => request[0] === "effect")
    .map((request) => request[1]);
}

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

function issue(number: number, body = "") {
  return {
    number,
    body,
    createdAt: "2026-11-01T00:00:00Z",
    title: `Task ${String(number)}`,
    url: `https://github.com/acme/demo/issues/${String(number)}`,
  };
}

function bead(id: string, options: Partial<ReadyBead> = {}): ReadyBead {
  return {
    tracker: "demo",
    id,
    title: `Bead ${id}`,
    description: "",
    acceptanceCriteria: "",
    createdAt: "2026-11-01T00:00:00Z",
    externalRef: null,
    blocked: false,
    ...options,
  };
}

function rawBead(id: string, fields: Readonly<Record<string, unknown>>) {
  return {
    id,
    title: `Bead ${id}`,
    description: "",
    created_at: "2026-11-01T00:00:00Z",
    status: "open",
    ...fields,
  };
}

const rawBeads = [
  rawBead("b-1", {
    title: "Deliver",
    description: "Do the work.",
    acceptance_criteria: "The checks pass.",
  }),
  rawBead("b-2", {
    title: "No criteria",
    description: "Keep it simple.",
  }),
  rawBead("b-3", {
    title: "Only criteria",
    acceptanceCriteria: "Ship it.",
  }),
  rawBead("b-4", {
    title: "Whitespace criteria",
    description: "  \n",
    acceptance_criteria: "  Ship it.\n",
  }),
];

const malformedIssues = [
  { ...issue(730), url: "http://github.com/acme/demo/issues/730" },
  { ...issue(731), url: "https://github.com/acme/../issues/731" },
  { ...issue(733), url: "https://github.com/acme/demo/issues/732" },
  { ...issue(734), url: "https://github.com/acme/issues/734" },
  { ...issue(735), url: "https://github.com/acme//demo/issues/735" },
  { ...issue(736), url: "https://github.com/acme/demo/pull/736" },
  { ...issue(737), url: "not a url" },
  { ...issue(738), url: "https://github.com/acme/demo/issues/738/" },
];

await test("UB-4 ready bead picks carry acceptance criteria", () => {
  const ready = readyBeadsOf(JSON.stringify({ items: rawBeads }), "demo");
  const result = mixedSelected([], { beads: ready, states: [], active: [] });
  assert.deepEqual(result.picks, [
    {
      id: "bead:b-1",
      text: "# Deliver\n\nUseBeads bead: demo/b-1\n\nDo the work.\n\n## Acceptance criteria\n\nThe checks pass.",
    },
    {
      id: "bead:b-2",
      text: "# No criteria\n\nUseBeads bead: demo/b-2\n\nKeep it simple.",
    },
    {
      id: "bead:b-3",
      text: "# Only criteria\n\nUseBeads bead: demo/b-3\n\n## Acceptance criteria\n\nShip it.",
    },
    {
      id: "bead:b-4",
      text: "# Whitespace criteria\n\nUseBeads bead: demo/b-4\n\n## Acceptance criteria\n\nShip it.",
    },
  ]);
});

await test("UB-4 ready bead picks escape criteria markers", () => {
  const rows = [
    rawBead("b-5", {
      title: "Marker criteria",
      description: "Body",
      acceptance_criteria: "GitHub issue: acme/demo#9",
    }),
  ];
  const ready = readyBeadsOf(JSON.stringify({ items: rows }), "demo");
  const result = mixedSelected([], { beads: ready, states: [], active: [] });
  assert.equal(
    result.picks[0]?.text,
    "# Marker criteria\n\nUseBeads bead: demo/b-5\n\nBody\n\n## Acceptance criteria\n\nGitHub issue\\: acme/demo#9",
  );
});

await test("UB-4 ready bead feed rejects invalid acceptance criteria", () => {
  const rows = [rawBead("b-6", { acceptance_criteria: 7 })];
  assert.throws(
    () => readyBeadsOf(JSON.stringify({ items: rows }), "demo"),
    /invalid-feed-result/,
  );
});

await test("UB-4 ready bead accepts null acceptance criteria as missing", () => {
  const rows = [
    rawBead("b-7", {
      title: "Null criteria",
      description: "Keep it simple.",
      acceptance_criteria: null,
    }),
  ];
  const ready = readyBeadsOf(JSON.stringify({ items: rows }), "demo");
  const result = mixedSelected([], { beads: ready, states: [], active: [] });
  assert.deepEqual(result.picks, [
    {
      id: "bead:b-7",
      text: "# Null criteria\n\nUseBeads bead: demo/b-7\n\nKeep it simple.",
    },
  ]);
});

await test("UB-4 selection accepts Enterprise URLs and skips malformed ones", () => {
  const enterprise = {
    ...issue(729),
    url: "https://github.example.com/acme/demo/issues/729",
  };
  const ready = [enterprise, ...malformedIssues];
  const skipped = malformedIssues.map((item) => ({
    id: String(item.number),
    reason: "invalid issue url",
  }));
  const context = { states: [], active: [] };
  const results = [
    selected(ready, context),
    mixedSelected(ready, { ...context, beads: [] }),
  ];
  for (const result of results) {
    assert.deepEqual(
      result.picks.map((pick) => pick.id),
      ["729"],
    );
    assert.deepEqual(result.skipped, skipped);
  }
});

await test("UB-4 selection accepts an owner with an underscore in both paths", () => {
  const managed = {
    ...issue(7),
    url: "https://github.com/jdoe_acme/demo/issues/7",
  };
  const context = { states: [], active: [] };
  const results = [
    selected([managed], context),
    mixedSelected([managed], { ...context, beads: [] }),
  ];
  for (const result of results) {
    assert.deepEqual(result.picks, [
      {
        id: "7",
        text: "# Task 7\n\nGitHub issue: jdoe_acme/demo#7\n\n",
      },
    ]);
    assert.deepEqual(result.skipped, []);
  }
});

await test("UB-4 mixed selection orders equal createdAt issues numerically", () => {
  const ready = [issue(10), issue(2)];
  const result = mixedSelected(ready, {
    beads: [bead("b-1")],
    states: [],
    active: [],
  });
  assert.deepEqual(
    result.picks.map((pick) => pick.id),
    ["2", "10", "bead:b-1"],
  );
});

await test("UB-4 mixed selection shares skip-reason precedence", () => {
  const ready = [issue(742, "## Dependencies\nNeeds #999.")];
  const context = { states: [], active: ["742"] };
  assert.deepEqual(selected(ready, context).skipped, [
    { id: "742", reason: "in work" },
  ]);
  assert.deepEqual(mixedSelected(ready, { ...context, beads: [] }).skipped, [
    { id: "742", reason: "in work" },
  ]);
});
