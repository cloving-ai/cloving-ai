import assert from "node:assert/strict";
import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { DeliveryIntent } from "../src/broker/actor/delivery-intents.ts";
import { located, operationKey } from "../src/daemon/operation-journal.ts";
import {
  completedOutcome,
  intentOf,
  queuedHandler,
  testToken,
  withDocumentScene,
  withScene,
  type CallOptions,
  type Delivered,
  type FetchHandler,
  type Reply,
} from "./usebeads-methods-fixture.ts";

const stopped: Delivered = { kind: "stopped" };
const unsupported: Delivered = {
  kind: "failed",
  reason: "unsupported-effect",
};
type ReplyResult = Reply | Promise<Reply>;
function replyAt(replies: readonly ReplyResult[], index: number): ReplyResult {
  const reply = replies[Math.min(index, replies.length - 1)];
  if (reply === undefined) throw new Error("missing-reply");
  return reply;
}

await test("the usebeads worker joins concurrent deliveries for one operation", async () => {
  let start: () => void = () => undefined;
  let release: (reply: Reply) => void = () => undefined;
  const started = new Promise<void>((resolve) => {
    start = resolve;
  });
  const gate = new Promise<Reply>((resolve) => {
    release = resolve;
  });
  const handler: FetchHandler = () => {
    start();
    return gate;
  };
  await withScene(handler, async (scene) => {
    const call: CallOptions = {
      method: "create",
      payload: { title: "Concurrent", type: "task" },
      operationId: "op-active",
    };
    const first = scene.deliver(call);
    await started;
    const second = scene.deliver(call);
    assert.deepEqual(await scene.reconcile(call), {
      kind: "unknown",
      evidence: "usebeads-delivery-active",
    });
    release({ body: { id: "b-1" } });
    const left = completedOutcome(await first);
    const right = completedOutcome(await second);
    assert.deepEqual(left, right);
    assert.equal(scene.calls.length, 1);
    const retried = completedOutcome(await scene.retry(call));
    assert.equal(retried.worker, "usebeads");
    assert.equal(scene.calls.length, 1);
  });
});

await test("the usebeads worker stops pending reads and honours aborted callers", async () => {
  let start: () => void = () => undefined;
  const started = new Promise<void>((resolve) => {
    start = resolve;
  });
  let attempts = 0;
  const pendingReply = new Promise<Reply>(() => undefined);
  const replies: readonly ReplyResult[] = [
    pendingReply,
    { body: { ok: true } },
  ];
  const handler: FetchHandler = () => {
    const reply = replyAt(replies, attempts);
    attempts += 1;
    if (attempts === 1) start();
    return reply;
  };
  await withScene(handler, async (scene) => {
    const call: CallOptions = { method: "ready", operationId: "op-stop-read" };
    const pending = scene.deliver(call);
    await started;
    assert.deepEqual(await scene.stop(call), stopped);
    assert.deepEqual(await pending, stopped);
    assert.deepEqual(await scene.stop(call), stopped);
    const pre = await scene.deliver({
      method: "ready",
      operationId: "op-pre-aborted",
      signal: AbortSignal.abort(),
    });
    assert.deepEqual(pre, stopped);
    assert.equal(scene.calls.length, 1);
  });
});

await test("the usebeads worker reports stopped writes and clears them on close", async () => {
  let first: () => void = () => undefined;
  let second: () => void = () => undefined;
  const firstStarted = new Promise<void>((resolve) => {
    first = resolve;
  });
  const secondStarted = new Promise<void>((resolve) => {
    second = resolve;
  });
  let attempts = 0;
  const handler: FetchHandler = () => {
    attempts += 1;
    (attempts === 1 ? first : second)();
    return new Promise<Reply>(() => undefined);
  };
  await withScene(handler, async (scene) => {
    const call: CallOptions = {
      method: "create",
      payload: { title: "Stop write" },
      operationId: "op-stop-write",
    };
    const pending = scene.deliver(call);
    await firstStarted;
    assert.deepEqual(await scene.stop(call), {
      kind: "unknown",
      evidence: "usebeads-write-pending",
    });
    assert.deepEqual(await pending, {
      kind: "unknown",
      evidence: "usebeads-write-aborted",
    });
    const closed = scene.deliver({
      method: "create",
      payload: { title: "Close write" },
      operationId: "op-close-write",
    });
    await secondStarted;
    await scene.worker.close();
    assert.deepEqual(await closed, {
      kind: "unknown",
      evidence: "usebeads-write-aborted",
    });
    assert.deepEqual(
      await scene.reconcile({
        method: "create",
        payload: { title: "Close write" },
        operationId: "op-close-write",
      }),
      { kind: "unknown", evidence: "usebeads-write-pending" },
    );
    assert.equal(scene.calls.length, 2);
  });
});

await test("the usebeads worker keeps a pending write marker after a failed retry", async () => {
  const handler = queuedHandler([
    () => ({
      status: 409,
      headers: { "content-type": "application/problem+json" },
      body: { code: "version_conflict", reason: "version_conflict" },
    }),
  ]);
  await withScene(handler, async (scene) => {
    const operationId = "op-pending-marker";
    const folder = located(
      join(scene.directory, "journal"),
      operationId,
    ).folder;
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      join(folder, "write.json"),
      JSON.stringify({ method: "create", target: "b-1" }),
    );
    const outcome = await scene.deliver({
      method: "create",
      payload: { title: "Retry" },
      operationId,
    });
    assert.deepEqual(outcome, {
      kind: "unknown",
      evidence: "usebeads-write-pending",
    });
    assert.deepEqual(await scene.reconcile({ method: "create", operationId }), {
      kind: "unknown",
      evidence: "usebeads-write-pending",
    });
    assert.equal(scene.calls.length, 1);
  });
});

await test("the usebeads worker keeps a pending write when unconfigured", async () => {
  const handler = queuedHandler([() => ({ body: { ok: true } })]);
  await withScene(handler, async (scene) => {
    const operationId = "op-pending-unconfigured";
    const folder = located(
      join(scene.directory, "journal"),
      operationId,
    ).folder;
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      join(folder, "write.json"),
      JSON.stringify({ method: "create", target: "b-1" }),
    );
    delete process.env["USEBEADS_TOKEN"];
    const call: CallOptions = {
      method: "create",
      payload: { title: "Retry" },
      operationId,
    };
    assert.deepEqual(await scene.deliver(call), {
      kind: "unknown",
      evidence: "usebeads-write-pending",
    });
    assert.deepEqual(await scene.reconcile(call), {
      kind: "unknown",
      evidence: "usebeads-write-pending",
    });
    assert.equal(existsSync(join(folder, "result.json")), false);
    assert.equal(scene.calls.length, 0);
    process.env["USEBEADS_TOKEN"] = testToken;
    completedOutcome(await scene.deliver(call));
    assert.equal(scene.calls.length, 1);
  });
});

await test("the usebeads worker keeps completed results when stopped", async () => {
  await withScene(
    () => ({ body: { ok: true } }),
    async (scene) => {
      const call: CallOptions = {
        method: "get",
        target: "b-1",
        operationId: "op-stop-done",
      };
      completedOutcome(await scene.deliver(call));
      const halted = await scene.stop(call);
      assert.equal(completedOutcome(halted).kind, "completed");
      const pre = await scene.deliver({ ...call, signal: AbortSignal.abort() });
      assert.equal(completedOutcome(pre).kind, "completed");
      assert.equal(scene.calls.length, 1);
    },
  );
});

await test("the usebeads worker stops before writing when the signal aborts during preflight", async () => {
  const controller = new AbortController();
  const document = () => {
    controller.abort();
    return Promise.resolve("{}");
  };
  await withDocumentScene(() => ({ body: { ok: true } }), {
    document,
    body: async (scene) => {
      const outcome = await scene.deliver({
        method: "create",
        payload: { title: "Preflight" },
        operationId: "op-preflight",
        signal: controller.signal,
      });
      assert.deepEqual(outcome, stopped);
      assert.equal(scene.calls.length, 0);
      const folder = located(join(scene.directory, "journal"), "op-preflight");
      assert.equal(existsSync(join(folder.folder, "write.json")), false);
    },
  });
});

await test("the usebeads worker reports timeouts as unknown", async () => {
  const descriptor = Object.getOwnPropertyDescriptor(AbortSignal, "timeout");
  if (descriptor === undefined) throw new Error("missing-timeout");
  Object.defineProperty(AbortSignal, "timeout", {
    configurable: true,
    value: () => AbortSignal.abort(),
  });
  try {
    await withScene(
      () => ({ body: { ok: true } }),
      async (scene) => {
        const outcome = await scene.deliver({
          method: "create",
          payload: { title: "Timeout" },
          operationId: "op-timeout",
        });
        assert.deepEqual(outcome, {
          kind: "unknown",
          evidence: "usebeads-timeout",
        });
        assert.equal(scene.calls.length, 0);
      },
    );
  } finally {
    Object.defineProperty(AbortSignal, "timeout", descriptor);
  }
});

const claimTokenReplies: readonly ReplyResult[] = [
  { text: "null" },
  {
    body: {
      issue: {
        id: "b-5",
        x_claim: {
          state: "live",
          verified_principal: "cloving",
          assignee: "clover",
          fencing_token: 8,
        },
      },
    },
  },
];
await test("the usebeads worker records claim tokens from bodies and rejects tokenless claims", async () => {
  let claims = 0;
  const handler: FetchHandler = () => replyAt(claimTokenReplies, claims++);
  await withScene(handler, async (scene) => {
    const tokenless = await scene.deliver({
      method: "claim",
      target: "b-4",
      operationId: "op-claim-null",
    });
    assert.deepEqual(tokenless, {
      kind: "unknown",
      evidence: "usebeads-completion-pending",
    });
    const claimed = await scene.deliver({
      method: "claim",
      target: "b-5",
      operationId: "op-claim-nested",
    });
    completedOutcome(claimed);
    const renewed = await scene.deliver({
      method: "renew",
      target: "b-5",
      operationId: "op-renew-nested",
    });
    completedOutcome(renewed);
    assert.equal(scene.calls[2]?.headers["x_fencing_token"], undefined);
    assert.deepEqual(scene.calls[2]?.body, {
      actor: "cloving",
      x_fencing_token: 8,
    });
    const claimsFolder = join(
      scene.directory,
      "journal",
      "claims",
      operationKey("run-1:b-5"),
    );
    assert.equal(
      statSync(join(claimsFolder, "claim.json")).mode & 0o777,
      0o600,
    );
    const renewFolder = located(
      join(scene.directory, "journal"),
      "op-renew-nested",
    ).folder;
    assert.equal(statSync(join(renewFolder, "write.json")).mode & 0o777, 0o600);
    assert.equal(
      statSync(join(renewFolder, "result.json")).mode & 0o777,
      0o600,
    );
  });
});

await test("the usebeads worker refuses intents outside its capability scope", async () => {
  const base = intentOf({ method: "ready" }, "op-wrong");
  const bad: readonly DeliveryIntent[] = [
    { ...base, kind: "start-run" },
    { ...base, capability: "claude" },
    { ...base, method: "unknown" },
    { ...base, method: "get", target: "" },
    { ...base, payload: "" },
  ];
  await withScene(
    () => ({ body: { ok: true } }),
    async (scene) => {
      const retry = scene.worker.retry;
      const signal = new AbortController().signal;
      for (const intent of bad) {
        assert.deepEqual(
          await scene.worker.deliver(intent, signal),
          unsupported,
        );
        assert.deepEqual(await scene.worker.reconcile(intent), unsupported);
        assert.deepEqual(await retry(intent, signal), unsupported);
        assert.deepEqual(await scene.worker.stop(intent), unsupported);
      }
      assert.equal(scene.calls.length, 0);
    },
  );
});
