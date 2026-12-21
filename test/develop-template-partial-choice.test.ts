import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runScenario } from "../src/testing.ts";
import { commit } from "./develop-template-flow-fixture.ts";
import type { DecisionResult, HandoffValue } from "../src/step-bridge.ts";

const partialChoiceWorkflow = fileURLToPath(
  new URL("../templates/develop/develop/partial-choice.ts", import.meta.url),
);
const partialTask = {
  cycleId: "run-1",
  repository: "main-checkout",
  ticket: "# Fix the counter\n\nGitHub issue: acme/demo#42 (open)",
  issue: { owner: "acme", repository: "demo", number: 42 },
};
const partialReport = {
  summary: "Remaining:\n- Recovery.\nTicket status: partial",
  status: { kind: "partial", remaining: ["Recovery."] },
  commit,
  commits: [`${commit} Implement the counter.`],
  clean: true,
};
const partialPull = {
  number: 7,
  url: "https://github.com/acme/demo/pull/7",
  commit,
  target: "main",
};
const denied: DecisionResult = { decision: "denied", answer: null };
type PartialRequest = Readonly<Record<string, HandoffValue>>;

async function runPartialChoice(
  request: PartialRequest,
  decision: DecisionResult = denied,
) {
  return await runScenario({
    workflow: partialChoiceWorkflow,
    exportName: "partialChoice",
    input: request,
    decisions: [decision],
  });
}

function blockedOutcome(reason: string) {
  return {
    kind: "blocked",
    cycleId: "run-1",
    reason,
    evidenceId: "partial:run-1:2",
  };
}

await test("CLV-388 a partial continuation keeps the previous round limit and conflict count", async () => {
  const result = await runPartialChoice(
    {
      input: partialTask,
      round: 3,
      report: partialReport,
      limit: 5,
      conflicts: 2,
    },
    { decision: "answered", answer: "Finish recovery." },
  );
  assert.deepEqual(result.outcome, {
    reason: "partial-work",
    output: "Finish recovery.",
    remaining: ["Recovery."],
    limit: 5,
    conflicts: 2,
  });
});

await test("CLV-388 a partial continuation defaults the round limit and conflict count", async () => {
  const result = await runPartialChoice(
    { input: partialTask, round: 2, report: partialReport },
    { decision: "answered", answer: "Finish recovery." },
  );
  assert.deepEqual(result.outcome, {
    reason: "partial-work",
    output: "Finish recovery.",
    remaining: ["Recovery."],
    limit: 4,
    conflicts: 0,
  });
});

await test("CLV-388 a partial continuation keeps an open pull request and explicit limits", async () => {
  const result = await runPartialChoice(
    {
      input: partialTask,
      round: 2,
      report: partialReport,
      pull: partialPull,
      limit: 6,
      conflicts: 3,
    },
    { decision: "answered", answer: "Finish recovery." },
  );
  assert.deepEqual(result.outcome, {
    reason: "partial-work",
    output: "Finish recovery.",
    remaining: ["Recovery."],
    limit: 6,
    conflicts: 3,
    pull: partialPull,
  });
});

await test("CLV-388 a partial continuation keeps an open pull request with default limits", async () => {
  const result = await runPartialChoice(
    {
      input: partialTask,
      round: 2,
      report: partialReport,
      pull: partialPull,
    },
    { decision: "answered", answer: "Finish recovery." },
  );
  assert.deepEqual(result.outcome, {
    reason: "partial-work",
    output: "Finish recovery.",
    remaining: ["Recovery."],
    limit: 4,
    conflicts: 0,
    pull: partialPull,
  });
});

await test("CLV-388 a complete report does not ask the partial question", async () => {
  const result = await runPartialChoice({
    input: partialTask,
    round: 2,
    report: {
      summary: "Implemented.\nTicket status: complete",
      status: { kind: "complete" },
      commit,
      commits: [`${commit} Implement the counter.`],
      clean: true,
    },
  });
  assert.equal(result.outcome, null);
  assert.deepEqual(result.requests, []);
});

await test("CLV-388 a denied partial question without a pull request asks to open one from the commit", async () => {
  const result = await runPartialChoice({
    input: partialTask,
    round: 2,
    report: partialReport,
  });
  assert.deepEqual(
    result.outcome,
    blockedOutcome(
      `partial-work: no pull request was opened for this run; last commit ${commit}; Fix: open a pull request from that commit, or run again with the remaining work.`,
    ),
  );
});

await test("CLV-388 a denied partial question asks for new commits when the pull request has the last commit", async () => {
  const result = await runPartialChoice({
    input: partialTask,
    round: 2,
    report: partialReport,
    pull: partialPull,
  });
  assert.deepEqual(
    result.outcome,
    blockedOutcome(
      `partial-work: pull request #7 is open; last commit ${commit}; Fix: push new commits to pull request #7, or run again with the remaining work.`,
    ),
  );
});

await test("CLV-388 a denied partial question asks to push a newer commit to the open pull request", async () => {
  const nextCommit = "b".repeat(40);
  const result = await runPartialChoice({
    input: partialTask,
    round: 2,
    report: {
      ...partialReport,
      commit: nextCommit,
      commits: [
        `${commit} Implement the counter.`,
        `${nextCommit} Add recovery.`,
      ],
    },
    pull: partialPull,
  });
  assert.deepEqual(
    result.outcome,
    blockedOutcome(
      `partial-work: pull request #7 is open; last commit ${nextCommit}; Fix: push that commit to pull request #7, or run again with the remaining work.`,
    ),
  );
});

await test("CLV-388 a denied partial question reports no commit when the report has no commit", async () => {
  const report = { ...partialReport, commit: null, commits: [] };
  const withoutPull = await runPartialChoice({
    input: partialTask,
    round: 2,
    report,
  });
  const withPull = await runPartialChoice({
    input: partialTask,
    round: 2,
    report,
    pull: partialPull,
  });
  assert.deepEqual(
    withoutPull.outcome,
    blockedOutcome(
      "partial-work: no pull request was opened for this run; no commit was made; Fix: run again with the remaining work.",
    ),
  );
  assert.deepEqual(
    withPull.outcome,
    blockedOutcome(
      "partial-work: pull request #7 is open; no commit was made; Fix: run again with the remaining work.",
    ),
  );
});

await test("CLV-388 a denied partial question reports no commit when the report lists no commits", async () => {
  const report = { ...partialReport, commits: [] };
  const withoutPull = await runPartialChoice({
    input: partialTask,
    round: 2,
    report,
  });
  const withPull = await runPartialChoice({
    input: partialTask,
    round: 2,
    report,
    pull: partialPull,
  });
  assert.deepEqual(
    withoutPull.outcome,
    blockedOutcome(
      "partial-work: no pull request was opened for this run; no commit was made; Fix: run again with the remaining work.",
    ),
  );
  assert.deepEqual(
    withPull.outcome,
    blockedOutcome(
      "partial-work: pull request #7 is open; no commit was made; Fix: run again with the remaining work.",
    ),
  );
});

await test("CLV-388 a denied partial question rejects an invalid report commit", async () => {
  await assert.rejects(
    runPartialChoice({
      input: partialTask,
      round: 2,
      report: {
        ...partialReport,
        commit: "not-a-commit",
        commits: ["not-a-commit"],
      },
    }),
    /invalid-report-commit/,
  );
});
