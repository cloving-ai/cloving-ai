import assert from "node:assert/strict";
import { test } from "node:test";
import { TokenBucket } from "../src/limiter.ts";

test("clamps refilled tokens to capacity", () => {
  const b = new TokenBucket(10, 5, 1000);
  assert.equal(b.consume(1000, 6), true);
  assert.equal(b.available(1000), 4);
  // 10 seconds later would add 50 tokens, must clamp to 10
  assert.equal(b.available(11000), 10);
});

test("ignores backwards clock jump without losing tokens", () => {
  const b = new TokenBucket(10, 2, 5000);
  assert.equal(b.consume(5000, 4), true);
  // Clock jumps backwards by 2 seconds
  assert.equal(b.available(3000), 6);
  // 1 second after original 5000 -> +2 tokens = 8
  assert.equal(b.available(6000), 8);
});

test("rejects non-positive cost", () => {
  const b = new TokenBucket(5, 1, 0);
  assert.throws(() => b.consume(0, 0), RangeError);
  assert.throws(() => b.consume(0, -2), RangeError);
});
