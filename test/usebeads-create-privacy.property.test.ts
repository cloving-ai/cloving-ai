import assert from "node:assert/strict";
import { test } from "node:test";
import * as fc from "fast-check";
import {
  completedOutcome,
  withDocumentScene,
} from "./usebeads-methods-fixture.ts";

const options = { seed: 20261231 };
const noHttp = () => {
  throw new Error("unexpected-http");
};

type Layer =
  | { readonly kind: "array" }
  | { readonly kind: "object"; readonly key: string };
type Scalar = string | number | boolean;
type WrappedValue =
  Scalar | readonly WrappedValue[] | { readonly [key: string]: WrappedValue };

const layer = fc.oneof(
  fc.constant<Layer>({ kind: "array" }),
  fc
    .constantFrom("meta", "notes", "data", "items", "info")
    .map((key): Layer => ({ kind: "object", key })),
);
const nesting = fc.array(layer, { maxLength: 3 });
const markers = fc.constantFrom(
  { value: "internal-marker", privateText: "internal-marker" },
  { value: 20261231, privateText: "20261231" },
  { value: true, privateText: "true" },
  { value: false, privateText: "false" },
);
const titleUnits = fc.constantFrom("a", "é", "€", "😀", " ", "-");
const titlePrefixes = fc.array(titleUnits, { maxLength: 30 });
const acceptedTargets = fc.oneof(
  fc.constantFrom(499, 500),
  fc.integer({ min: 480, max: 500 }),
);
const rejectedTargets = fc.oneof(
  fc.constantFrom(501, 502),
  fc.integer({ min: 501, max: 520 }),
);

function wrap(
  value: { readonly [key: string]: Scalar },
  layers: readonly Layer[],
): WrappedValue {
  let wrapped: WrappedValue = value;
  for (const current of [...layers].reverse())
    wrapped = current.kind === "array" ? [wrapped] : { [current.key]: wrapped };
  return wrapped;
}

function titleOfBytes(target: number, pieces: readonly string[]): string {
  const lead = pieces.join("");
  return lead + "a".repeat(target - Buffer.byteLength(lead, "utf8"));
}

await test("usebeads create scans generated nested payload values", async () => {
  await withDocumentScene(noHttp, {
    privateTexts: ["internal-marker", "20261231", "true", "false"],
    body: async (scene) => {
      let operations = 0;
      await fc.assert(
        fc.property(markers, nesting, async (marker, layers) => {
          operations += 1;
          const outcome = await scene.deliver({
            method: "create",
            payload: {
              title: "Safe",
              type: "task",
              metadata: { inner: wrap({ value: marker.value }, layers) },
            },
            operationId: `nested-value-${String(operations)}`,
          });
          assert.deepEqual(outcome, {
            kind: "failed",
            reason: "private-path-in-change",
          });
          assert.equal(
            JSON.stringify(outcome).includes(marker.privateText),
            false,
          );
        }),
        options,
      );
      assert.equal(operations, 100);
      assert.equal(scene.calls.length, 0);
    },
  });
});

await test("usebeads create scans generated nested payload keys", async () => {
  await withDocumentScene(noHttp, {
    privateTexts: ["internal-marker"],
    body: async (scene) => {
      let operations = 0;
      await fc.assert(
        fc.property(nesting, async (layers) => {
          operations += 1;
          const outcome = await scene.deliver({
            method: "create",
            payload: {
              title: "Safe",
              type: "task",
              metadata: wrap({ "internal-marker": "value" }, layers),
            },
            operationId: `nested-key-${String(operations)}`,
          });
          assert.deepEqual(outcome, {
            kind: "failed",
            reason: "private-path-in-change",
          });
        }),
        options,
      );
      assert.equal(operations, 100);
      assert.equal(scene.calls.length, 0);
    },
  });
});

await test("usebeads create accepts generated titles up to 500 UTF-8 bytes", async () => {
  await withDocumentScene(() => ({ body: { ok: true } }), {
    body: async (scene) => {
      let operations = 0;
      let accepted = 0;
      await fc.assert(
        fc.property(acceptedTargets, titlePrefixes, async (target, prefix) => {
          const title = titleOfBytes(target, prefix);
          assert.equal(Buffer.byteLength(title, "utf8"), target);
          operations += 1;
          const outcome = await scene.deliver({
            method: "create",
            payload: { title, type: "task" },
            operationId: `accepted-title-${String(operations)}`,
          });
          const completed = completedOutcome(outcome);
          assert.equal(completed.worker, "usebeads");
          assert.deepEqual(scene.calls[accepted]?.body, {
            title,
            type: "task",
          });
          accepted += 1;
        }),
        options,
      );
      assert.equal(operations, 100);
      assert.equal(accepted, 100);
      assert.equal(scene.calls.length, accepted);
    },
  });
});

await test("usebeads create rejects generated titles over 500 UTF-8 bytes", async () => {
  await withDocumentScene(() => ({ body: { ok: true } }), {
    body: async (scene) => {
      let operations = 0;
      await fc.assert(
        fc.property(rejectedTargets, titlePrefixes, async (target, prefix) => {
          const title = titleOfBytes(target, prefix);
          assert.equal(Buffer.byteLength(title, "utf8"), target);
          assert.ok(target > 500);
          operations += 1;
          const outcome = await scene.deliver({
            method: "create",
            payload: { title, type: "task" },
            operationId: `rejected-title-${String(operations)}`,
          });
          assert.deepEqual(outcome, {
            kind: "failed",
            reason: "usebeads-invalid-input",
          });
        }),
        options,
      );
      assert.equal(operations, 100);
      assert.equal(scene.calls.length, 0);
    },
  });
});

await test("usebeads create property runner awaits async predicates", async () => {
  await assert.rejects(
    fc.assert(
      fc.property(fc.constant(1), async () => {
        await Promise.resolve();
        assert.fail("async-predicate-assertion-failed");
      }),
      options,
    ),
  );
});
