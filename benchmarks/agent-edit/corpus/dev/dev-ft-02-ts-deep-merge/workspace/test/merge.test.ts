import assert from "node:assert/strict";
import { test } from "node:test";
import { deepMerge } from "../src/merge.ts";

test("does not mutate target or source and clones arrays", () => {
  const base = { nested: { a: 1 }, tags: ["x"] };
  const patch = { nested: { b: 2 }, tags: ["y", "z"] };
  const merged = deepMerge(base, patch);

  assert.deepEqual(merged, { nested: { a: 1, b: 2 }, tags: ["y", "z"] });
  assert.deepEqual(base, { nested: { a: 1 }, tags: ["x"] });
  (merged["tags"] as string[]).push("mutated");
  assert.deepEqual(patch.tags, ["y", "z"]);
});

test("blocks prototype pollution keys", () => {
  const malicious = JSON.parse('{"__proto__":{"polluted":true},"safe":1}') as Record<string, unknown>;
  const merged = deepMerge({}, malicious);
  assert.equal(({} as Record<string, unknown>)["polluted"], undefined);
  assert.equal(Object.hasOwn(merged, "__proto__"), false);
  assert.equal(merged["safe"], 1);
});
