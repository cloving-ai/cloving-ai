import assert from "node:assert/strict";
import { test } from "node:test";
import {
  inFlightTool,
  waitingOn,
  waitingSentence,
} from "../src/authority/status-effects.ts";
import { runView, type StatusInput } from "../src/authority/status.ts";
import type { CommandWaitView } from "../src/authority/command-wait-view.ts";
import type { WorkerActivity } from "../src/authority/status-input.ts";
import type { TranscriptEntry } from "../src/turn-transcript.ts";
import {
  continuation,
  effect,
  gate,
  input,
  sent,
  unknown,
} from "./authority-status-fixture.ts";

function reason(view: ReturnType<typeof runView>): readonly unknown[] {
  return [
    view.condition,
    view.reason.code,
    view.nextAction,
    view.humanInputCanHelp,
  ];
}

const recovering = effect({
  status: "recovering",
  reason: "outcome-unknown",
  attempts: 2,
});
const blocked = effect({
  operationId: '["cloving-operation",2,"run-1","work","effect",null,null]',
  status: "blocked",
  reason: "outcome-unknown",
  attempts: 3,
});
const pinBlocked = {
  ...sent,
  operationId: continuation,
  kind: "continue-run" as const,
  releasedSequence: null,
  outcomes: ["blocked"],
};

const cases: readonly (readonly [
  string,
  StatusInput,
  readonly [string, string, string | null, boolean],
])[] = [
  [
    "an effect with an unknown outcome that the service reconciles",
    input({ status: "running", observed: {}, effects: [recovering] }),
    ["uncertain-effect", "effect-recovering", "reconcile-effect", false],
  ],
  [
    "an effect at its recovery bound",
    input({ status: "running", observed: {}, effects: [recovering, blocked] }),
    ["uncertain-effect", "effect-blocked", "inspect-effect", true],
  ],
  [
    "an effect at its recovery bound, before a worker report and a silent period",
    input({
      status: "running",
      observed: { condition: "quota-wait", reason: "provider-quota" },
      silent: true,
      effects: [blocked],
    }),
    ["uncertain-effect", "effect-blocked", "inspect-effect", true],
  ],
  [
    "a dispatch with no known result, before an effect at its recovery bound",
    input({ status: "running", operations: [unknown], effects: [blocked] }),
    ["uncertain-effect", "delivery-outcome-unknown", "reconcile-effect", true],
  ],
  [
    "an effect that the service reconciles, before a continuation that the pin blocks",
    input({
      status: "running",
      operations: [pinBlocked],
      effects: [recovering],
    }),
    ["uncertain-effect", "effect-recovering", "reconcile-effect", false],
  ],
  [
    "a paused run with an effect at its recovery bound",
    input({ status: "paused", effects: [blocked] }),
    ["paused", "operator-pause", "resume", true],
  ],
  [
    "a run with effects in work and in a wait",
    input({
      status: "running",
      effects: [
        effect({}),
        effect({ status: "waiting", reason: "ready", leaseGeneration: null }),
        effect({ status: "completed" }),
      ],
    }),
    ["waiting-for-lease", "waiting-for-lease", null, false],
  ],
];

for (const [title, given, expected] of cases)
  await test(`CLV-049 status gives a structured reason for: ${title}`, () => {
    assert.deepEqual(reason(runView(given)), expected);
  });

await test("CLV-049 the detail text of an uncertain effect says what the service does and when a person must examine the effect", () => {
  const texts = [recovering, blocked].map(
    (given) =>
      runView(input({ status: "running", effects: [given] })).reason.detail,
  );
  assert.deepEqual(texts, [
    "A protected effect has no known result. The service reconciles it before a new send.",
    "A protected effect has no known result and its recovery bound is reached. A person must examine the effect.",
  ]);
});

const listed: readonly (readonly [string, string, string | null])[] = [
  ["operation-2", "waiting", "ready"],
  ["operation-3", "waiting", "resource"],
  ["operation-4", "waiting", "run-not-running"],
  ["operation-5", "cancelled", "ready"],
  ["operation-6", "refused", "budget-exhausted"],
];

await test("CLV-049 status gives the budget of the run and each operation with its state, reason, lease generation, attempts and limit", () => {
  const view = runView(
    input({
      status: "running",
      budget: { limit: 5, spent: 3 },
      effects: [
        effect({ operationId: "operation-1" }),
        ...listed.map(([operationId, status, reason]) =>
          effect({
            operationId,
            status,
            reason,
            leaseGeneration: null,
            attempts: 0,
          }),
        ),
      ],
    }),
  );
  assert.deepEqual(view.budget, { limit: 5, spent: 3 });
  assert.deepEqual(view.effects[0], {
    operationId: "operation-1",
    state: "running",
    reason: null,
    leaseGeneration: 1,
    attempts: 1,
    limit: 3,
  });
  assert.deepEqual(
    view.effects
      .slice(1)
      .map((shown) => [
        shown.operationId,
        shown.state,
        shown.reason,
        shown.leaseGeneration,
        shown.attempts,
        shown.limit,
      ]),
    [
      ["operation-2", "waiting", "capacity", null, 0, 3],
      ["operation-3", "waiting", "resource", null, 0, 3],
      ["operation-4", "waiting", "run-not-running", null, 0, 3],
      ["operation-5", "cancelled", "ready", null, 0, 3],
      ["operation-6", "refused", "budget-exhausted", null, 0, 3],
    ],
  );
  const plain = runView(input({ status: "queued" }));
  assert.deepEqual([plain.budget, plain.effects], [null, []]);
});

await test("CLV-049 the recovery of a run with an uncertain effect is the largest attempt count with its limit, and the evidence names each recorded event", () => {
  const view = runView(
    input({
      status: "running",
      observed: { attempt: 1, limit: 9, evidence: "attempt-log-1" },
      effects: [
        effect({ status: "running", attempts: 7, limit: 8 }),
        recovering,
        { ...blocked, attempts: 4, limit: 4 },
        effect({ status: "recovering", attempts: 3, limit: 6 }),
      ],
      effectEvidence: [11, 14],
    }),
  );
  assert.deepEqual(view.recovery, { attempts: 4, limit: 4 });
  assert.deepEqual(view.evidence, [
    "event:7",
    "attempt-log-1",
    "event:11",
    "event:14",
  ]);
  const certain = runView(
    input({
      status: "running",
      observed: { attempt: 1, limit: 9 },
      effects: [effect({ status: "running", attempts: 7, limit: 8 })],
    }),
  );
  assert.deepEqual(certain.recovery, { attempts: 1, limit: 9 });
});

function activity(argument: string | null): WorkerActivity {
  return {
    tool: argument === null ? null : "Bash",
    argument,
    startedAt: "2026-10-10T11:55:00.000Z",
    changedAt: "2026-10-10T11:59:00.000Z",
    active: false,
  };
}

function declaredWait(
  overrides: Partial<CommandWaitView> = {},
): CommandWaitView {
  return {
    name: "ci",
    command: "gh pr checks 12",
    state: "waiting",
    maximumWaitSeconds: 600,
    startedAt: "2026-10-10T11:58:00.000Z",
    deadline: "2026-10-10T12:08:00.000Z",
    nextCheckAt: null,
    checkCount: 1,
    remainingSeconds: 60,
    reason: null,
    ...overrides,
  };
}

function withWait(
  fields: Parameters<typeof input>[0],
  extra: {
    readonly workerActivity?: WorkerActivity;
    readonly commandWaits?: readonly CommandWaitView[];
  } = {},
): StatusInput {
  return {
    ...input(fields),
    workerActivity: extra.workerActivity ?? null,
    commandWaits: extra.commandWaits ?? [],
  };
}

await test("a run whose worker installs dependencies names the dependency install and its last event", () => {
  const view = runView(
    withWait(
      { status: "running" },
      { workerActivity: activity("npm ci --ignore-scripts") },
    ),
  );
  assert.equal(view.reason.code, "in-progress");
  assert.equal(view.waitingOn?.code, "dependency-install");
  assert.match(
    view.waitingOn.what,
    /dependency install \(npm ci --ignore-scripts\)/u,
  );
  assert.equal(view.waitingOn.lastEventAt, "2026-10-10T11:59:00.000Z");
});

await test("a run whose worker runs a check names the test or check", () => {
  const view = runView(
    withWait(
      { status: "running" },
      { workerActivity: activity("npm run check:quality") },
    ),
  );
  assert.equal(view.waitingOn?.code, "test-or-check");
  assert.match(view.waitingOn.what, /test or check/u);
});

await test("a run with no in-flight tool call says the worker turn is in progress", () => {
  const view = runView(
    withWait({ status: "running" }, { workerActivity: activity(null) }),
  );
  assert.equal(view.waitingOn?.code, "worker-turn");
  assert.equal(view.waitingOn.what, "the worker turn in progress");
  assert.equal(view.waitingOn.lastEventAt, "2026-10-10T11:55:00.000Z");
});

await test("a declared command wait in state waiting is the primary reason", () => {
  const view = runView(
    withWait(
      { status: "running" },
      {
        workerActivity: activity("npm test"),
        commandWaits: [declaredWait()],
      },
    ),
  );
  assert.equal(view.waitingOn?.code, "command-wait");
  assert.match(view.waitingOn.what, /declared command wait ci/u);
  assert.equal(view.waitingOn.deadline, "2026-10-10T12:08:00.000Z");
  assert.equal(view.waitingOn.lastEventAt, "2026-10-10T11:58:00.000Z");
});

await test("a silent run keeps no-recent-observation and says the worker is active", () => {
  const view = runView(
    withWait(
      { status: "running", silent: true, observed: { reason: "in-progress" } },
      { workerActivity: { ...activity("npm test"), active: true } },
    ),
  );
  assert.equal(view.reason.code, "no-recent-observation");
  assert.equal(view.waitingOn?.code, "test-or-check");
  assert.equal(view.waitingOn.workerActive, true);
  assert.match(view.reason.detail, /worker is active/u);
  assert.match(view.reason.detail, /2026-10-10T11:59:00\.000Z/u);
});

await test("an in-flight merge effect names the merge wait and its commit", () => {
  const merge =
    '["cloving-operation",0,"run-1","merge","merge",null,"12:abc123"]';
  const wait = waitingOn(
    withWait({
      status: "running",
      effects: [effect({ operationId: merge, status: "running" })],
    }),
  );
  assert.equal(wait?.code, "merge-wait");
  assert.match(wait.what, /merge wait \(12:abc123\)/u);
  assert.equal(wait.lastEvent, "the merge effect is in flight");
  assert.match(waitingSentence(wait), /Waiting on the merge wait/u);
});

await test("an open gate keeps its reason code and still shows the last event", () => {
  const view = runView(
    input({
      status: "waiting_gate",
      gates: [gate("question")],
      observed: { reason: "gate-open" },
    }),
  );
  assert.equal(view.reason.code, "design-question");
  assert.equal(view.nextAction, "answer");
  assert.equal(view.waitingOn?.code, "design-question");
  assert.equal(view.waitingOn.lastEvent, "gate-open");
  assert.equal(view.waitingOn.lastEventAt, "2026-10-10T12:00:00.000Z");
});

function entry(fields: {
  readonly kind: "tool-call" | "tool-result";
  readonly callId: string;
  readonly summary: string;
  readonly attempt?: number;
}): TranscriptEntry {
  return {
    position: 1,
    attempt: fields.attempt ?? 1,
    kind: fields.kind,
    text: fields.kind === "tool-result" ? "ok" : "",
    tool: "Bash",
    callId: fields.callId,
    summary: fields.summary,
    error: false,
    omittedBytes: 0,
  };
}

await test("inFlightTool ignores a tool call that already has a tool result", () => {
  const paired = [
    entry({ kind: "tool-call", callId: "a", summary: "Bash: npm ci" }),
    entry({ kind: "tool-result", callId: "a", summary: "ok" }),
  ];
  assert.equal(inFlightTool(paired), null);
  assert.deepEqual(
    inFlightTool([
      ...paired,
      entry({ kind: "tool-call", callId: "b", summary: "Bash: npm test" }),
    ]),
    { tool: "Bash", argument: "npm test" },
  );
});

await test("a tool call argument is cut to one short line", () => {
  const long = `Bash: npm run check:quality ${"x".repeat(200)}`;
  assert.deepEqual(
    inFlightTool([entry({ kind: "tool-call", callId: "a", summary: long })]),
    {
      tool: "Bash",
      argument: `npm run check:quality ${"x".repeat(98)}…`,
    },
  );
});
