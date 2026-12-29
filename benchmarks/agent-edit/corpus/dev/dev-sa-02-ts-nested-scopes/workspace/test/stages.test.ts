import assert from "node:assert/strict";
import { test } from "node:test";
import { createPipeline } from "../src/stages.ts";

test("primary increments by 1 while nested fallback doubles", () => {
  const pipe = createPipeline();
  assert.deepEqual(pipe.runPrimary([1, 2, 3]), [2, 3, 4]);
  assert.deepEqual(pipe.runFallback([1, 2, 3]), [2, 4, 6]);
});
