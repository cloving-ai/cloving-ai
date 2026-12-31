import assert from "node:assert/strict";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { resolve, join } from "node:path";
import { fakeStepBridge, runScenario } from "../src/testing.ts";
import {
  continueRun,
  protectedEffect,
  waitForDecision,
  handoff,
  waitForRun,
} from "../src/workflows.ts";
import { withFiles } from "./quality/files-fixture.ts";

const effectModule = pathToFileURL(
  resolve("src/steps/protected-effect.ts"),
).href;
const source = `import { protectedEffect } from ${JSON.stringify(effectModule)};
export async function sample(input) {
  return await protectedEffect({
    scope: { phase: "work", operation: "turn", round: 1 },
    capability: "claude", method: "run-turn", target: "sample", payload: JSON.stringify(input), units: 1,
  });
}`;
const completed = {
  kind: "completed",
  operationId: "turn",
  receipt: null,
  result: "scenario-result",
} as const;

await test("CLV-224 fake handoffs share the effect budget and charge one unit", async () => {
  {
    using bridge = fakeStepBridge({ effectLimit: 0 });
    await assert.rejects(handoff({ workflowId: "other", input: {} }), {
      message: "budget-exhausted",
    });
    assert.equal(bridge.spent, 0);
  }
  {
    using bridge = fakeStepBridge({
      effectLimit: 2,
      effects: { handoff: [{ ...completed, result: "queued-run" }] },
      turn: completed,
    });
    assert.equal(
      await handoff({ workflowId: "other", input: {} }),
      "queued-run",
    );
    assert.equal(bridge.spent, 1);
    assert.equal(
      await handoff({ workflowId: "other", input: {} }),
      "target-run",
    );
    assert.equal(bridge.spent, 2);
    assert.deepEqual(
      await protectedEffect({
        scope: { phase: "work", operation: "turn", round: 1 },
        capability: "claude",
        method: "run-turn",
        target: "sample",
        payload: "",
        units: 1,
      }),
      { kind: "refused", reason: "budget-exhausted" },
    );
    await assert.rejects(handoff({ workflowId: "other", input: {} }), {
      message: "budget-exhausted",
    });
    assert.equal(bridge.spent, 2);
  }
});

await test("CLV-307 fake continuations record the request, share the effect budget and return a run ID", async () => {
  using bridge = fakeStepBridge({
    effectLimit: 2,
    effects: { continueRun: [{ ...completed, result: "next-run" }] },
  });
  assert.equal(
    await continueRun({ runId: "old-run", from: "merge/merge" }),
    "next-run",
  );
  assert.equal(await continueRun({ runId: "other-run" }), "continued-run");
  await assert.rejects(continueRun({ runId: "third-run" }), {
    message: "budget-exhausted",
  });
  assert.equal(bridge.spent, 2);
  assert.deepEqual(bridge.requests, [
    ["continueRun", { runId: "old-run", from: "merge/merge" }],
    ["continueRun", { runId: "other-run" }],
    ["continueRun", { runId: "third-run" }],
  ]);
});

await test("CLV-224 a portable scenario captures requests and returns fake step results", () =>
  withFiles({ "sample.mjs": source }, async (root) => {
    const result = await runScenario({
      workflow: pathToFileURL(join(root, "sample.mjs")).href,
      exportName: "sample",
      input: "test-payload",
      turn: completed,
    });
    assert.deepEqual(result.outcome, completed);
    assert.equal(result.requests.length, 1);
    assert.deepEqual(result.requests[0]?.[0], "effect");
  }));

await test("CLV-224 refused effects preserve the next queued scenario result", async () => {
  using bridge = fakeStepBridge({
    effects: { "claude run-turn": [completed] },
    effectLimit: 1,
  });
  const request = {
    scope: { phase: "work", operation: "turn", round: 1 },
    capability: "claude",
    method: "run-turn",
    target: "sample",
    payload: "",
    units: 2,
  };
  assert.deepEqual(await protectedEffect(request), {
    kind: "refused",
    reason: "budget-exhausted",
  });
  assert.equal(bridge.spent, 0);
  assert.deepEqual(await protectedEffect({ ...request, units: 1 }), completed);
  assert.equal(bridge.spent, 1);
});

await test("CLV-224 fake effect limits admit usebeads effects and refuse over budget", async () => {
  const ready = { ...completed, operationId: "beads-ready", result: "[]" };
  using bridge = fakeStepBridge({
    effectLimit: 1,
    effects: { "usebeads ready": [ready] },
  });
  const request = {
    scope: { phase: "feed", operation: "usebeads-ready", round: 1 },
    capability: "usebeads",
    method: "ready",
    target: "issues",
    payload: "{}",
    units: 1,
  };
  assert.deepEqual(await protectedEffect(request), ready);
  assert.equal(bridge.spent, 1);
  assert.deepEqual(await protectedEffect(request), {
    kind: "refused",
    reason: "budget-exhausted",
  });
  assert.equal(bridge.spent, 1);
});

await test("CLV-224 fake bridges restore prior descriptors and refuse an active host", async () => {
  const key = Symbol.for("cloving.step-bridge/v1");
  Object.defineProperty(globalThis, key, {
    configurable: true,
    writable: true,
    value: undefined,
  });
  const previous = Object.getOwnPropertyDescriptor(globalThis, key);
  try {
    {
      using bridge = fakeStepBridge({});
      assert.throws(() => fakeStepBridge({}), {
        message: "workflow-testing-host-active",
      });
      await assert.rejects(
        waitForDecision({
          gateId: "gate",
          kind: "question",
          prompt: "test",
        }),
        { message: "no-scenario-result" },
      );
      assert.equal(
        await handoff({ workflowId: "other", input: {} }),
        "target-run",
      );
      assert.deepEqual(
        await waitForRun({ runId: "target-run", maximumWaitSeconds: 1 }),
        {
          kind: "unavailable",
          reason: "no-scenario-result",
          promotionId: null,
        },
      );
      assert.equal(bridge.requests.length, 3);
    }
    assert.deepEqual(
      Object.getOwnPropertyDescriptor(globalThis, key),
      previous,
    );
  } finally {
    Reflect.deleteProperty(globalThis, key);
  }
});

await test("CLV-224 fake effect queues do not mutate scenario data and report missing results", async () => {
  const effects = { "claude run-turn": [completed] };
  using bridge = fakeStepBridge({ effects });
  const request = {
    scope: { phase: "work", operation: "turn", round: 1 },
    capability: "claude",
    method: "run-turn",
    target: "test",
    payload: "test",
    units: 1,
  };
  assert.deepEqual(await protectedEffect(request), completed);
  assert.deepEqual(await protectedEffect(request), {
    kind: "unavailable",
    reason: "no-scenario-result",
  });
  assert.deepEqual(effects, { "claude run-turn": [completed] });
  assert.equal(bridge.spent, 0);
});

await test("CLV-224 scenario runners accept filesystem paths and reject absent results", () =>
  withFiles(
    { "empty.mjs": "export async function empty() {}" },
    async (root) => {
      await assert.rejects(
        runScenario({
          workflow: join(root, "empty.mjs"),
          exportName: "empty",
          input: null,
        }),
        { message: "invalid-workflow-scenario-result" },
      );
    },
  ));

await test("CLV-224 scenarios consume effect queues and apply the declared fake budget", () =>
  withFiles({ "sample.mjs": source }, async (root) => {
    const workflow = pathToFileURL(join(root, "sample.mjs")).href;
    const first = await runScenario({
      workflow,
      exportName: "sample",
      input: null,
      effects: { "claude run-turn": [completed] },
      effectLimit: 1,
    });
    assert.deepEqual(first.outcome, completed);
    assert.equal(first.spent, 1);
    const refused = await runScenario({
      workflow,
      exportName: "sample",
      input: null,
      turn: completed,
      effectLimit: 0,
    });
    assert.deepEqual(refused.outcome, {
      kind: "refused",
      reason: "budget-exhausted",
    });
    const missing = await runScenario({
      workflow,
      exportName: "sample",
      input: null,
      effects: {},
    });
    assert.deepEqual(missing.outcome, {
      kind: "unavailable",
      reason: "no-scenario-result",
    });
  }));

await test("CLV-224 scenario results are independent of import and workflow logging", () =>
  withFiles(
    {
      "logged.mjs": `console.log("import log");
process.stdout.write('{"outcome":"untrusted stdout"}');
export async function logged() {
  console.log("workflow log");
  process.stdout.write("x".repeat(2_000_000));
  console.error("workflow error log");
  process.stderr.write("y".repeat(2_000_000));
  return "logged result";
}`,
    },
    async (root) => {
      const result = await runScenario({
        workflow: join(root, "logged.mjs"),
        exportName: "logged",
        input: null,
      });
      assert.deepEqual(result, { outcome: "logged result", requests: [] });
    },
  ));

await test("CLV-224 scenarios support decisions, handoffs and run waits with one argument", () => {
  const helpers = pathToFileURL(resolve("src/workflows.ts")).href;
  return withFiles(
    {
      "steps.mjs": `import { waitForDecision, handoff, waitForRun } from ${JSON.stringify(helpers)};
export async function sample(input) {
  const decision = await waitForDecision({ gateId: input, kind: "approval", prompt: "review" });
  const run = await handoff({ workflowId: "other", input: {} });
  return { run, waited: await waitForRun({ runId: run, maximumWaitSeconds: 10 }), decision, argumentCount: arguments.length };
}`,
    },
    async (root) => {
      const result = await runScenario({
        workflow: pathToFileURL(join(root, "steps.mjs")).href,
        exportName: "sample",
        input: "gate",
        decisions: [{ decision: "approved", answer: null }],
        effects: { handoff: [{ ...completed, result: "run" }] },
        waits: [{ kind: "completed", reason: null, promotionId: null }],
      });
      assert.deepEqual(result.outcome, {
        run: "run",
        waited: { kind: "completed", reason: null, promotionId: null },
        decision: { decision: "approved", answer: null },
        argumentCount: 1,
      });
      assert.deepEqual(
        result.requests.map(([kind]) => kind),
        ["waitForDecision", "handoff", "waitForRun"],
      );
    },
  );
});

await test("CLV-224 overlapping scenarios isolate their bridges and always restore the host", () =>
  withFiles({ "sample.mjs": source }, async (root) => {
    const workflow = pathToFileURL(join(root, "sample.mjs")).href;
    const results = await Promise.all(
      ["first", "second"].map((result) =>
        runScenario({
          workflow,
          exportName: "sample",
          input: result,
          turn: { ...completed, result },
        }),
      ),
    );
    assert.deepEqual(
      results.map((result) => result.outcome),
      [
        { ...completed, result: "first" },
        { ...completed, result: "second" },
      ],
    );
    await assert.rejects(
      runScenario({ workflow, exportName: "missing", input: null }),
      /workflow-test-export-missing/,
    );
    assert.equal(
      Reflect.get(globalThis, Symbol.for("cloving.step-bridge/v1")),
      undefined,
    );
  }));
