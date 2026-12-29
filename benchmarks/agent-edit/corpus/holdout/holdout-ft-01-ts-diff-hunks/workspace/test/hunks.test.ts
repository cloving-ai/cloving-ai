import assert from "node:assert/strict";
import { test } from "node:test";
import { groupHunks } from "../src/hunks.ts";

test("clamps bounds and merges overlapping or touching context windows", () => {
  // line 2 ctx 2 -> [1, 4]; line 7 ctx 2 -> [5, 9] (adjacent to 4, must merge -> [1, 9])
  // line 20 ctx 2 -> [18, 22] clamped to 21 -> [18, 21]
  assert.deepEqual(groupHunks([2, 7, 20], 21, 2), [
    { start: 1, end: 9 },
    { start: 18, end: 21 },
  ]);
});

test("handles unsorted duplicates and empty input", () => {
  assert.deepEqual(groupHunks([], 10, 1), []);
  assert.deepEqual(groupHunks([5, 5, 2], 10, 1), [
    { start: 1, end: 6 },
  ]);
});
