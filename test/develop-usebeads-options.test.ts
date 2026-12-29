import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { fakeStepBridge } from "cloving/workflows/testing";
import { runScenario } from "../src/testing.ts";
import {
  completed,
  effects,
  verificationEffects,
} from "../templates/develop/develop/scenarios.ts";
import { failure } from "../templates/develop/develop/recovery-scenarios.ts";
import { developWithBeads } from "../templates/develop/develop/usebeads.ts";
import {
  automatic,
  configuredDevelopFiles,
} from "./develop-template-options-fixture.ts";
import { withFiles } from "./quality/files-fixture.ts";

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

const mixedInput = {
  cycleId: "run-1",
  repository: "main-checkout",
  input: {
    ticket: {
      id: "b-1",
      text: "# Deliver\n\nUseBeads bead: demo/b-1\n\nGitHub issue: acme/demo#42 (open)\n\nDo it.",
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

await test("UB-4 wrapper carries red-green verification and person merge options", async () => {
  const template = fileURLToPath(
    new URL("../templates/develop", import.meta.url),
  );
  const selected = { ...automatic, verify: "red-green", merge: "person" };
  await withFiles(
    await configuredDevelopFiles(template, selected),
    async (directory) => {
      const result = await runScenario({
        workflow: join(
          directory,
          "repo/.cloving/workflows/develop/usebeads.ts",
        ),
        exportName: "developWithBeads",
        input: beadInput,
        effects: {
          ...verificationEffects(["accepted"]),
          "usebeads claim": [usebeadsOk()],
          "usebeads renew": [usebeadsOk(), usebeadsOk()],
          "usebeads comment": [usebeadsOk()],
          "usebeads close": [usebeadsOk()],
        },
        decisions: [{ decision: "approved", answer: null }],
      });
      assert.deepEqual(result.outcome, {
        kind: "handoff_requested",
        cycleId: "run-1",
        promotionId: "pull-request-7",
        ticketStatus: "complete",
      });
      const effectCalls = result.requests.filter(
        (request) => request[0] === "effect",
      );
      assert.equal(
        effectCalls.some((request) => request[1].method === "run:red-green"),
        true,
      );
      assert.equal(
        result.requests.some((request) => request[0] === "waitForDecision"),
        true,
      );
    },
  );
});

await test("UB-4 a failed bead write-back and label failure aggregate errors", async () => {
  using bridge = fakeStepBridge({
    effects: {
      ...effects(),
      "claude run-turn": [
        failure("claude-turn-interrupted"),
        failure("claude-turn-interrupted"),
      ],
      "github label": [completed({}), failure("github-denied")],
      "usebeads claim": [usebeadsOk()],
      "usebeads comment": [usebeadsFailed()],
      "usebeads update": [usebeadsOk()],
    },
  });
  await assert.rejects(developWithBeads(mixedInput), (error: unknown) => {
    assert.ok(error instanceof AggregateError);
    assert.equal(error.message, "bead-and-label-failed");
    assert.equal(error.errors.length, 2);
    assert.deepEqual(
      error.errors.map((item: unknown) =>
        item instanceof Error ? item.message : String(item),
      ),
      ["bead-comment-failed", "github-denied"],
    );
    return true;
  });
  assert.equal(bridge.requests.length > 0, true);
});

await test("UB-4 a pre-existing failure with a failed bead write-back and successful label is not aggregated", async () => {
  using bridge = fakeStepBridge({
    effects: {
      ...effects(),
      "github open-pr": [completed({})],
      "usebeads claim": [usebeadsOk()],
      "usebeads renew": [usebeadsOk()],
      "usebeads comment": [usebeadsFailed()],
    },
  });
  await assert.rejects(developWithBeads(mixedInput), (error: unknown) => {
    assert.equal(error instanceof AggregateError, false);
    assert.ok(error instanceof Error);
    assert.equal(error.message, "invalid-pull-request");
    return true;
  });
  assert.equal(
    bridge.requests.some(
      (request) => request[0] === "effect" && request[1].method === "label",
    ),
    true,
  );
  assert.equal(bridge.requests.length > 0, true);
});
