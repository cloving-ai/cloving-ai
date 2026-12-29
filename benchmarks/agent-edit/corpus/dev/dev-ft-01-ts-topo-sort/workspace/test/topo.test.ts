import assert from "node:assert/strict";
import { test } from "node:test";
import { topoSort } from "../src/topo.ts";

test("breaks ties lexicographically across newly unlocked nodes", () => {
  const res = topoSort(
    ["c", "a", "b", "d"],
    [
      ["c", "a"],
      ["b", "d"],
    ],
  );
  // Initially ready: b, c -> pick b (unlocks d); ready: c, d -> pick c (unlocks a); ready: a, d -> pick a, then d
  assert.deepEqual(res, ["b", "c", "a", "d"]);
});

test("throws on cycles", () => {
  assert.throws(
    () =>
      topoSort(
        ["a", "b", "c"],
        [
          ["a", "b"],
          ["b", "c"],
          ["c", "a"],
        ],
      ),
    /Cycle detected/,
  );
});

test("handles isolated nodes deterministically", () => {
  assert.deepEqual(topoSort(["z", "m", "a"], []), ["a", "m", "z"]);
});
