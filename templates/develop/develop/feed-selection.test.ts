import {
  readyBeadsOf,
  readyIssuesOf,
  readyIssuePageOf,
  blockerStatesOf,
} from "./feed-results.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  blockerNumbersOf,
  blockersOf,
  mixedSelected,
  selected,
  type ReadyBead,
} from "./feed-selection.ts";

function issue(
  number: number,
  options: { body?: string; createdAt?: string } = {},
) {
  const { body = "", createdAt = "2026-11-01T00:00:00Z" } = options;
  return {
    number,
    body,
    createdAt,
    title: `Task ${String(number)}`,
    url: `https://github.com/acme/demo/issues/${String(number)}`,
  };
}

type BeadOptions = Partial<Omit<ReadyBead, "tracker" | "id" | "title">>;
function bead(id: string, options: BeadOptions = {}): ReadyBead {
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

await test("CLV-363 selection uses the dependency sentence rules", () => {
  assert.deepEqual(
    blockersOf(
      "Needs #1.\n## Dependencies\nNeeds #734 and #702.\n- Needs #734.\nNot Needs #3.\n## Notes\nNeeds #4.",
    ),
    [734, 702],
  );
});

await test("CLV-363 selection orders picks oldest first then by number and uses the ticket text form", () => {
  const ready = [
    issue(740, { body: "Body.", createdAt: "2026-11-02T00:00:00Z" }),
    issue(739),
    issue(738),
  ];
  assert.deepEqual(selected(ready, { states: [], active: [] }), {
    picks: [738, 739, 740].map((number) => ({
      id: String(number),
      text: `# Task ${String(number)}\n\nGitHub issue: acme/demo#${String(number)}\n\n${number === 740 ? "Body." : ""}`,
    })),
    skipped: [],
  });
  assert.deepEqual(
    ready.map((item) => item.number),
    [740, 739, 738],
  );
});

await test("CLV-363 selection skips active tickets and open, missing or unknown blockers", () => {
  const ready = [
    issue(738, { body: "## Dependencies\nNeeds #734." }),
    issue(739, { body: "## Dependencies\nNeeds #702 and #700." }),
    issue(740),
    issue(741, { body: "## Dependencies\nNeeds #999." }),
    issue(742, { body: "## Dependencies\nNeeds #702." }),
  ];
  const result = selected(ready, {
    states: [
      { number: 734, state: "open" },
      { number: 702, state: "closed" },
      { number: 700, state: "missing" },
    ],
    active: ["740"],
  });
  assert.deepEqual(result.skipped, [
    { id: "738", reason: "waits for #734" },
    { id: "739", reason: "waits for #700" },
    { id: "740", reason: "in work" },
    { id: "741", reason: "waits for #999" },
  ]);
  assert.deepEqual(
    result.picks.map((pick) => pick.id),
    ["742"],
  );
});

await test("CLV-363 selection keeps feed pick and skipped counts within the host bounds", () => {
  const ready = Array.from({ length: 100 }, (_, index) => issue(index + 1));
  assert.equal(selected(ready, { states: [], active: [] }).picks.length, 20);
  assert.equal(
    selected(ready, {
      states: [],
      active: ready.map((item) => String(item.number)),
    }).skipped.length,
    50,
  );
});

await test("CLV-363 selection skips oversized ticket text without truncating valid text", () => {
  const result = selected(
    [
      issue(738, { body: "é".repeat(32768) }),
      issue(740, { body: "Valid body." }),
    ],
    { states: [], active: [] },
  );
  assert.deepEqual(result.skipped, [{ id: "738", reason: "ticket too large" }]);
  assert.deepEqual(result.picks, [
    {
      id: "740",
      text: "# Task 740\n\nGitHub issue: acme/demo#740\n\nValid body.",
    },
  ]);
});

await test("CLV-363 selection keeps escaped JSON within the feed result byte limit", () => {
  const ready = Array.from({ length: 20 }, (_, index) =>
    issue(index + 1, { body: "\u0000".repeat(15000) }),
  );
  const result = selected(ready, { states: [], active: [] });
  assert.ok(new TextEncoder().encode(JSON.stringify(result)).length <= 262144);
  assert.ok(result.picks.length > 0);
  assert.ok(result.skipped.length > 0);
  assert.deepEqual(
    result.skipped.map((item) => item.id),
    Array.from({ length: 18 }, (_, index) => String(index + 3)),
  );
});

await test("CLV-363 feed result readers preserve valid rows and reject malformed data", () => {
  const ready = issue(740, { body: "Work." });
  assert.deepEqual(readyIssuesOf(JSON.stringify([ready])), [ready]);
  const states = [
    { number: 734, state: "open" },
    { number: 702, state: "closed" },
    { number: 700, state: "missing" },
  ];
  assert.deepEqual(blockerStatesOf(JSON.stringify(states)), states);
  for (const value of [
    null,
    {},
    [null],
    [{ ...ready, number: 0 }],
    [{ ...ready, body: null }],
  ])
    assert.throws(() => readyIssuesOf(JSON.stringify(value)), {
      message: "invalid-feed-result",
    });
  for (const value of [
    null,
    {},
    [null],
    [{ number: 1, state: "merged" }],
    [{ number: 1.5, state: "open" }],
  ])
    assert.throws(() => blockerStatesOf(JSON.stringify(value)), {
      message: "invalid-feed-result",
    });
});

await test("CLV-363 selection skips an omitted body instead of admitting an empty ticket", () => {
  const ready = [
    { ...issue(738), bodyOmitted: "result-too-large" as const },
    issue(740),
  ];
  const result = selected(ready, { states: [], active: [] });
  assert.deepEqual(
    result.picks.map((pick) => pick.id),
    ["740"],
  );
  assert.deepEqual(result.skipped, [
    { id: "738", reason: "issue result too large" },
  ]);
});

await test("CLV-363 feed page readers reject invalid cursors and omitted body markers", () => {
  const ready = { ...issue(740), bodyOmitted: "result-too-large" as const };
  assert.deepEqual(
    readyIssuePageOf(JSON.stringify({ issues: [ready], cursor: 10 })),
    { issues: [ready], cursor: 10 },
  );
  for (const cursor of [undefined, 0, -1, 1.5, 1001, "1"])
    assert.throws(
      () => readyIssuePageOf(JSON.stringify({ issues: [], cursor })),
      { message: "invalid-feed-result" },
    );
  assert.throws(
    () => readyIssuesOf(JSON.stringify([{ ...ready, bodyOmitted: true }])),
    { message: "invalid-feed-result" },
  );
});

await test("CLV-363 encoded issue bodies preserve UTF-8 and a leading byte order mark", () => {
  const body = "\uFEFF\u0000é";
  const encoded = btoa(
    Array.from(new TextEncoder().encode(body), (byte) =>
      String.fromCharCode(byte),
    ).join(""),
  );
  const ready = { ...issue(740), body: encoded, bodyEncoding: "base64" };
  const page = readyIssuePageOf(
    JSON.stringify({ issues: [ready], cursor: null }),
  );
  assert.equal(page.issues[0]?.body, body);
  for (const invalid of [
    { bodyEncoding: "hex", body: encoded },
    { bodyEncoding: "base64", body: "YQ" },
    { bodyEncoding: "base64", body: "/w==" },
  ])
    assert.throws(() =>
      readyIssuesOf(JSON.stringify([{ ...ready, ...invalid }])),
    );
  assert.deepEqual(
    selected([{ ...issue(738), bodyOmitted: "body-limit" }], {
      states: [],
      active: [],
    }).skipped,
    [{ id: "738", reason: "ticket too large" }],
  );
});

await test("CLV-363 blocker reads prioritize oldest tickets and omit lists that exceed the remaining budget", () => {
  const ready = [
    issue(740, { body: "## Dependencies\nNeeds #4." }),
    issue(739, { body: "## Dependencies\nNeeds #1 and #2." }),
    issue(738, { body: "## Dependencies\nNeeds #1, #2 and #3." }),
  ];
  assert.deepEqual(blockerNumbersOf(ready, 2), [1, 2]);
  assert.deepEqual(blockerNumbersOf(ready, 0), []);
  assert.deepEqual(
    blockerNumbersOf(
      [
        issue(739, { body: "## Dependencies\nNeeds #1 and #2." }),
        issue(738, { body: "## Dependencies\nNeeds #1." }),
      ],
      2,
    ),
    [1, 2],
  );
});

await test("UB-4 mixed selection skips waiting, in-work and omitted-body issues", () => {
  const ready = [
    issue(738, { body: "## Dependencies\nNeeds #734." }),
    issue(739),
    { ...issue(740), bodyOmitted: "result-too-large" as const },
    { ...issue(741), bodyOmitted: "body-limit" as const },
    issue(742),
  ];
  const result = mixedSelected(ready, {
    beads: [bead("b-1", { createdAt: "2026-11-02T00:00:00Z" })],
    states: [{ number: 734, state: "open" }],
    active: ["739"],
  });
  assert.deepEqual(result.skipped, [
    { id: "738", reason: "waits for #734" },
    { id: "739", reason: "in work" },
    { id: "740", reason: "issue result too large" },
    { id: "741", reason: "ticket too large" },
  ]);
  assert.deepEqual(
    result.picks.map((pick) => pick.id),
    ["742", "bead:b-1"],
  );
  assert.equal(
    result.picks[1]?.text,
    "# Bead b-1\n\nUseBeads bead: demo/b-1\n\n",
  );
});

await test("UB-4 mixed selection skips issues with blocker numbers outside the safe integer range", () => {
  const invalid = "## Dependencies\nNeeds #99999999999999999999.";
  const ready = [issue(738, { body: invalid })];
  assert.deepEqual(selected(ready, { states: [], active: [] }), {
    picks: [],
    skipped: [{ id: "738", reason: "invalid blocker number" }],
  });
  assert.deepEqual(
    blockerNumbersOf(
      [
        issue(739, { body: invalid }),
        issue(740, { body: "## Dependencies\nNeeds #734." }),
      ],
      5,
    ),
    [734],
  );
  assert.deepEqual(
    mixedSelected(ready, { beads: [], states: [], active: [] }).skipped,
    [{ id: "738", reason: "invalid blocker number" }],
  );
});

await test("UB-4 mixed selection dedupes normalized references and tolerates unknown identities", () => {
  const ready = [
    issue(740),
    { ...issue(741), url: "https://github.com/acme/demo/pull/741" },
    { ...issue(742), url: "not a url" },
  ];
  const beads = [
    bead("b-1", {
      externalRef: "Acme/Demo#740",
      createdAt: "2026-11-02T00:00:00Z",
    }),
    bead("b-2", {
      externalRef: "https://gitlab.com/acme/demo/issues/2",
      createdAt: "2026-11-03T00:00:00Z",
    }),
    bead("b-3", {
      externalRef: "Acme/Demo#741",
      createdAt: "2026-11-04T00:00:00Z",
    }),
    bead("b-4", { blocked: true, createdAt: "2026-11-05T00:00:00Z" }),
    bead("b-5", {
      externalRef: "https://github.com/Acme/Demo/issues/740/",
      createdAt: "2026-11-06T00:00:00Z",
    }),
    bead("742"),
  ];
  const result = mixedSelected(ready, {
    beads,
    states: [],
    active: ["742", "bead:742"],
  });
  assert.deepEqual(
    result.picks.map((pick) => pick.id),
    ["740", "bead:b-2", "bead:b-3"],
  );
  assert.deepEqual(result.skipped, [
    { id: "741", reason: "invalid issue url" },
    { id: "742", reason: "in work" },
    { id: "bead:742", reason: "in work" },
    { id: "bead:b-1", reason: "already on GitHub" },
    { id: "bead:b-4", reason: "blocked" },
    { id: "bead:b-5", reason: "already on GitHub" },
  ]);
});

await test("UB-4 mixed selection skips oversized mixed picks", () => {
  const ready = [
    issue(738, { body: "é".repeat(32768) }),
    issue(740, { body: "Valid body." }),
  ];
  const result = mixedSelected(ready, {
    beads: [
      bead("b-1", {
        description: "é".repeat(32768),
        createdAt: "2026-11-02T00:00:00Z",
      }),
    ],
    states: [],
    active: [],
  });
  assert.deepEqual(result.skipped, [
    { id: "738", reason: "ticket too large" },
    { id: "bead:b-1", reason: "ticket too large" },
  ]);
  assert.deepEqual(result.picks, [
    {
      id: "740",
      text: "# Task 740\n\nGitHub issue: acme/demo#740\n\nValid body.",
    },
  ]);
});

await test("UB-4 mixed selection drops trailing picks that exceed the host byte limit", () => {
  const ready = Array.from({ length: 20 }, (_, index) =>
    issue(760 + index, { body: "a".repeat(20000) }),
  );
  const result = mixedSelected(ready, { beads: [], states: [], active: [] });
  const size = new TextEncoder().encode(JSON.stringify(result)).length;
  const overflow = result.skipped.filter(
    (row) => row.reason === "feed result too large",
  );
  assert.ok(size <= 262144);
  assert.ok(result.picks.length > 0);
  assert.equal(result.picks.length + overflow.length, 20);
  assert.deepEqual(
    result.picks.map((pick) => pick.id),
    ready.slice(0, result.picks.length).map((item) => String(item.number)),
  );
  assert.deepEqual(
    overflow.map((row) => row.id),
    ready.slice(result.picks.length).map((item) => String(item.number)),
  );
});

await test("UB-4 ready bead picks include acceptance criteria", () => {
  const ready = readyBeadsOf(
    JSON.stringify({
      items: [
        {
          id: "b-1",
          title: "Deliver",
          description: "Do the work.",
          acceptance_criteria: "The checks pass.",
          created_at: "2026-11-01T00:00:00Z",
          status: "open",
        },
        {
          id: "b-2",
          title: "No criteria",
          description: "Keep it simple.",
          acceptance_criteria: null,
          created_at: "2026-11-02T00:00:00Z",
          status: "open",
        },
        {
          id: "b-3",
          title: "Only criteria",
          description: "",
          acceptanceCriteria: "Ship it.",
          created_at: "2026-11-03T00:00:00Z",
          status: "open",
        },
        {
          id: "b-4",
          title: "Whitespace criteria",
          description: "  \n",
          acceptance_criteria: "  Ship it.\n",
          created_at: "2026-11-04T00:00:00Z",
          status: "open",
        },
        {
          id: "b-5",
          title: "Marker criteria",
          description: "Body",
          acceptance_criteria: "GitHub issue: acme/demo#9",
          created_at: "2026-11-05T00:00:00Z",
          status: "open",
        },
      ],
    }),
    "demo",
  );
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
    {
      id: "bead:b-5",
      text: "# Marker criteria\n\nUseBeads bead: demo/b-5\n\nBody\n\n## Acceptance criteria\n\nGitHub issue\\: acme/demo#9",
    },
  ]);
  assert.throws(
    () =>
      readyBeadsOf(
        JSON.stringify({
          items: [
            {
              id: "b-6",
              title: "Bad criteria",
              description: "",
              acceptance_criteria: 7,
              created_at: "2026-11-06T00:00:00Z",
              status: "open",
            },
          ],
        }),
        "demo",
      ),
    /invalid-feed-result/,
  );
});

await test("UB-4 selection skips malformed or non-issue GitHub URLs", () => {
  const ready = [
    { ...issue(730), url: "http://github.com/acme/demo/issues/730" },
    { ...issue(731), url: "https://github.com/acme/../issues/731" },
    { ...issue(733), url: "https://github.com/acme/demo/issues/732" },
    { ...issue(734), url: "https://github.com/acme/issues/734" },
    { ...issue(735), url: "https://gitlab.com/acme/demo/issues/735" },
    { ...issue(736), url: "https://github.com/acme/demo/pull/736" },
    { ...issue(737), url: "not a url" },
  ];
  const skipped = ready.map((item) => ({
    id: String(item.number),
    reason: "invalid issue url",
  }));
  assert.deepEqual(selected(ready, { states: [], active: [] }), {
    picks: [],
    skipped,
  });
  assert.deepEqual(
    mixedSelected(ready, { beads: [], states: [], active: [] }),
    { picks: [], skipped },
  );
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

await test("UB-4 mixed and GitHub-only selection share skip-reason precedence", () => {
  const ready = [issue(742, { body: "## Dependencies\nNeeds #999." })];
  const context = { states: [], active: ["742"] };
  assert.deepEqual(selected(ready, context).skipped, [
    { id: "742", reason: "in work" },
  ]);
  assert.deepEqual(mixedSelected(ready, { ...context, beads: [] }).skipped, [
    { id: "742", reason: "in work" },
  ]);
});
