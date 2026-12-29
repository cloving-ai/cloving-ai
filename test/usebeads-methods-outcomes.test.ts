import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { located } from "../src/daemon/operation-journal.ts";
import {
  claimReply,
  completedOutcome,
  failedOutcome,
  queuedHandler,
  withDocumentScene,
  withScene,
  type Reply,
  type Scene,
} from "./usebeads-methods-fixture.ts";

const problemCases: readonly {
  readonly status: number;
  readonly code: string;
  readonly reason: string;
  readonly expectedReason: string;
}[] = [
  {
    status: 401,
    code: "unauthorized",
    reason: "unauthorized",
    expectedReason: "usebeads-unauthorized",
  },
  {
    status: 403,
    code: "forbidden",
    reason: "forbidden",
    expectedReason: "usebeads-forbidden",
  },
  {
    status: 404,
    code: "not_found",
    reason: "not_found",
    expectedReason: "usebeads-not-found",
  },
  {
    status: 400,
    code: "invalid_configuration",
    reason: "bad_config",
    expectedReason: "usebeads-configuration-failed",
  },
  {
    status: 400,
    code: "invalid_title",
    reason: "invalid_title",
    expectedReason: "usebeads-invalid-input",
  },
  {
    status: 418,
    code: "teapot",
    reason: "teapot",
    expectedReason: "usebeads-failed",
  },
  {
    status: 409,
    code: "version_conflict",
    reason: "version_conflict",
    expectedReason: "usebeads-conflict",
  },
];

function problemReply(request: {
  readonly status: number;
  readonly code: string;
  readonly reason: string;
}): Reply {
  return {
    status: request.status,
    headers: { "content-type": "application/problem+json" },
    body: { code: request.code, reason: request.reason },
  };
}

function endpointHandler(call: { readonly url: string }): Reply {
  return call.url.endsWith(":claim") ? claimReply() : { body: { ok: true } };
}

await test("the usebeads worker maps HTTP problems to failed reasons", async () => {
  const steps = problemCases.map((item) => () => problemReply(item));
  await withScene(queuedHandler(steps), async (scene) => {
    for (const [index, item] of problemCases.entries()) {
      const outcome = await scene.deliver({
        method: "create",
        payload: { title: `problem-${String(index)}` },
        operationId: `op-problem-${String(index)}`,
      });
      const failed = failedOutcome(outcome);
      assert.equal(failed.reason, item.expectedReason);
      const pattern =
        item.code === "version_conflict" ? /^$/ : /usebeads-error/;
      assert.match(failed.result ?? "", pattern);
    }
    const first = { method: "create", operationId: "op-problem-0" };
    assert.equal(
      failedOutcome(await scene.retry(first)).reason,
      "usebeads-unauthorized",
    );
    assert.equal(
      failedOutcome(await scene.deliver(first)).reason,
      "usebeads-unauthorized",
    );
    assert.equal(scene.calls.length, problemCases.length);
  });
});

await test("the usebeads worker maps rate limits and unknown responses", async () => {
  const limited = (): Reply => ({
    status: 429,
    headers: { "retry-after": "0" },
    body: { code: "rate_limited", reason: "rate_limited" },
  });
  const steps = [
    limited,
    limited,
    limited,
    () =>
      problemReply({
        status: 408,
        code: "request_timeout",
        reason: "request_timeout",
      }),
    () =>
      problemReply({
        status: 400,
        code: "invalid_response",
        reason: "invalid_response",
      }),
    () => ({ text: "not-json" }),
  ];
  await withScene(queuedHandler(steps), async (scene) => {
    const rate = await scene.deliver({
      method: "create",
      payload: { title: "rate" },
      operationId: "op-rate",
    });
    const rateLimit = failedOutcome(rate);
    assert.equal(rateLimit.reason, "usebeads-rate-limited");
    assert.match(rateLimit.result ?? "", /usebeads-error \[429\] rate_limited/);
    assert.equal(scene.calls.length, 3);
    const unknownCases: readonly {
      readonly operationId: string;
      readonly evidence: string;
    }[] = [
      { operationId: "op-408", evidence: "usebeads-response-uncertain" },
      {
        operationId: "op-invalid-response",
        evidence: "usebeads-invalid-response",
      },
      {
        operationId: "op-text-response",
        evidence: "usebeads-invalid-response",
      },
    ];
    for (const item of unknownCases) {
      const outcome = await scene.deliver({
        method: "create",
        payload: { title: item.operationId },
        operationId: item.operationId,
      });
      assert.deepEqual(outcome, { kind: "unknown", evidence: item.evidence });
    }
  });
});

await test("the usebeads worker maps document failures that are not protocol errors", async () => {
  const documentFailure: unknown = "usebeads-document-string";
  const steps: readonly (() => Promise<string | undefined>)[] = [
    () => {
      throw documentFailure;
    },
    () => Promise.reject(new Error("document-boom")),
  ];
  let index = 0;
  const document = () => {
    const step = steps[index];
    index += 1;
    return step === undefined ? Promise.resolve("{}") : step();
  };
  await withDocumentScene(endpointHandler, {
    document,
    body: async (scene) => {
      const first = await scene.deliver({
        method: "ready",
        operationId: "op-doc-string",
      });
      assert.deepEqual(first, {
        kind: "failed",
        reason: "usebeads-failed",
        result: "usebeads-failed",
      });
      const second = await scene.deliver({
        method: "ready",
        operationId: "op-doc-error",
      });
      assert.deepEqual(second, {
        kind: "failed",
        reason: "usebeads-failed",
        result: "document-boom",
      });
      completedOutcome(
        await scene.deliver({ method: "ready", operationId: "op-doc-ok" }),
      );
      assert.equal(scene.calls.length, 1);
    },
  });
});

function seedResult(
  scene: Scene,
  [operationId, value]: readonly [string, unknown],
) {
  const folder = located(join(scene.directory, "journal"), operationId).folder;
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "result.json"), JSON.stringify(value));
}
await test("the usebeads worker restores stored outcomes and rejects invalid shapes", async () => {
  await withScene(endpointHandler, async (scene) => {
    const failed = {
      kind: "failed",
      reason: "bead-claim-lost",
      result: "stored",
    } as const;
    seedResult(scene, ["op-saved-failed", failed]);
    for (const action of ["deliver", "reconcile", "retry", "stop"] as const)
      assert.deepEqual(
        await scene[action]({
          method: "ready",
          operationId: "op-saved-failed",
        }),
        failed,
      );
    seedResult(scene, [
      "op-saved-bare",
      { kind: "failed", reason: "usebeads-conflict" },
    ]);
    assert.deepEqual(
      await scene.deliver({ method: "ready", operationId: "op-saved-bare" }),
      { kind: "failed", reason: "usebeads-conflict" },
    );
    const stored = {
      kind: "completed",
      worker: "usebeads",
      receipt: "receipt-1",
      result: '{"ok":true}',
    };
    seedResult(scene, [
      "op-saved-done",
      { kind: "completed", receipt: "receipt-1", result: '{"ok":true}' },
    ]);
    for (const action of ["deliver", "reconcile", "retry", "stop"] as const)
      assert.deepEqual(
        await scene[action]({ method: "ready", operationId: "op-saved-done" }),
        stored,
      );
    const malformed: readonly [string, unknown][] = [
      ["op-bad-reason", { kind: "failed", reason: 4 }],
      ["op-bad-receipt", { kind: "completed", receipt: 4, result: "x" }],
      ["op-bad-result", { kind: "completed", receipt: "r", result: 4 }],
      ["op-bad-kind", { kind: "missing" }],
    ];
    for (const [operationId, value] of malformed) {
      seedResult(scene, [operationId, value]);
      await assert.rejects(
        scene.reconcile({ method: "ready", operationId }),
        /invalid-usebeads-journal/,
      );
    }
    assert.equal(scene.calls.length, 0);
  });
});

await test("the usebeads worker rejects malformed operation journals", async () => {
  await withScene(endpointHandler, async (scene) => {
    const folder = located(
      join(scene.directory, "journal"),
      "op-bad-journal",
    ).folder;
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      join(folder, "result.json"),
      JSON.stringify({ kind: "stopped" }),
    );
    await assert.rejects(
      scene.reconcile({ method: "ready", operationId: "op-bad-journal" }),
      /invalid-usebeads-journal/,
    );
    await assert.rejects(
      scene.deliver({ method: "ready", operationId: "op-bad-journal" }),
      /invalid-usebeads-journal/,
    );
    await assert.rejects(
      scene.retry({ method: "ready", operationId: "op-bad-journal" }),
      /invalid-usebeads-journal/,
    );
    await assert.rejects(
      scene.stop({ method: "ready", operationId: "op-bad-journal" }),
      /invalid-usebeads-journal/,
    );
    assert.equal(scene.calls.length, 0);
  });
});
