import assert from "node:assert/strict";
import { test } from "node:test";
import {
  completedOutcome,
  withDocumentScene,
} from "./usebeads-methods-fixture.ts";

const noHttp = () => {
  throw new Error("unexpected-http");
};

await test("usebeads create scans payload text before dispatching", async () => {
  const cases = [
    {
      payload: {
        title: "Safe",
        type: "task",
        metadata: { notes: "internal-marker" },
      },
      privateText: "internal-marker",
    },
    {
      payload: { title: "Email alice@example.com", type: "task" },
      privateText: "alice@example.com",
    },
    {
      payload: { title: "Safe", description: "Path /opt/private" },
      privateText: "/opt/private",
    },
    {
      payload: { title: "Safe", description: "Token ghp_…" },
      privateText: "ghp_",
    },
    {
      payload: { title: "Safe", "internal-marker": "value" },
      privateText: "internal-marker",
    },
    {
      payload: { title: "Safe", type: "task", metadata: { account: 20261231 } },
      privateText: "20261231",
    },
    {
      payload: { title: "Safe", labels: ["internal-marker"] },
      privateText: "internal-marker",
    },
    {
      payload: { title: "Safe", description: "Token usb_pat1_…" },
      privateText: "usb_pat1_",
    },
  ];
  await withDocumentScene(noHttp, {
    privateTexts: ["internal-marker", "20261231"],
    body: async (scene) => {
      for (const [index, item] of cases.entries()) {
        const outcome = await scene.deliver({
          method: "create",
          payload: item.payload,
          operationId: `privacy-${String(index)}`,
        });
        assert.deepEqual(outcome, {
          kind: "failed",
          reason: "private-path-in-change",
        });
        assert.equal(JSON.stringify(outcome).includes(item.privateText), false);
      }
      assert.equal(scene.calls.length, 0);
    },
  });
});

await test("usebeads create requires configured private texts", async () => {
  const examples: readonly (readonly string[] | null)[] = [[], ["", " "], null];
  for (const privateTexts of examples) {
    await withDocumentScene(noHttp, {
      privateTexts,
      body: async (scene) => {
        const outcome = await scene.deliver({
          method: "create",
          payload: { title: "Safe bead", type: "task" },
        });
        assert.deepEqual(outcome, {
          kind: "failed",
          reason: "private-texts-not-set",
        });
        assert.equal(scene.calls.length, 0);
      },
    });
  }
});

await test("usebeads create rejects titles over 500 UTF-8 bytes", async () => {
  const title = "é".repeat(251);
  assert.ok(Buffer.byteLength(title, "utf8") > 500);
  await withDocumentScene(noHttp, {
    body: async (scene) => {
      const outcome = await scene.deliver({
        method: "create",
        payload: { title, type: "task" },
      });
      assert.deepEqual(outcome, {
        kind: "failed",
        reason: "usebeads-invalid-input",
      });
      assert.equal(scene.calls.length, 0);
    },
  });
});

await test("usebeads create rejects a 501-byte ASCII title", async () => {
  const title = "x".repeat(501);
  await withDocumentScene(noHttp, {
    body: async (scene) => {
      const outcome = await scene.deliver({
        method: "create",
        payload: { title, type: "task" },
      });
      assert.deepEqual(outcome, {
        kind: "failed",
        reason: "usebeads-invalid-input",
      });
      assert.equal(scene.calls.length, 0);
    },
  });
});

await test("usebeads create accepts a title at the 500-byte limit", async () => {
  const title = "é".repeat(250);
  assert.equal(Buffer.byteLength(title, "utf8"), 500);
  await withDocumentScene(() => ({ body: { ok: true } }), {
    body: async (scene) => {
      const outcome = await scene.deliver({
        method: "create",
        payload: { title, type: "task" },
      });
      const rounded = completedOutcome(outcome);
      assert.equal(rounded.worker, "usebeads");
      assert.equal(scene.calls.length, 1);
      assert.deepEqual(scene.calls[0]?.body, { title, type: "task" });
    },
  });
});

await test("usebeads create accepts foreign issue references without a GitHub repository identity", async () => {
  const payload = {
    title: "Safe",
    type: "task",
    description: "See other/repo#1",
  };
  await withDocumentScene(() => ({ body: { ok: true } }), {
    body: async (scene) => {
      const outcome = await scene.deliver({ method: "create", payload });
      completedOutcome(outcome);
      assert.deepEqual(scene.calls[0]?.body, payload);
    },
  });
});
