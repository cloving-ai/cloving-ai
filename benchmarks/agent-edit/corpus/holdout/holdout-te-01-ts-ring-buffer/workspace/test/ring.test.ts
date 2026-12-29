import assert from "node:assert/strict";
import { test } from "node:test";
import { RingBuffer } from "../src/ring.ts";

test("drain wraps around after overwrite and respects limit", () => {
  const rb = new RingBuffer<number>(3);
  rb.push(1);
  rb.push(2);
  rb.push(3);
  rb.push(4); // overwrites 1; buffer is [4, 2, 3] with head=1 -> logical [2, 3, 4]
  assert.deepEqual(rb.drain(2), [2, 3]);
  assert.equal(rb.size(), 1);
  assert.equal(rb.peek(), 4);
  rb.push(5);
  rb.push(6);
  assert.deepEqual(rb.drain(0), []);
  assert.equal(rb.size(), 3);
  assert.deepEqual(rb.drain(10), [4, 5, 6]);
  assert.equal(rb.size(), 0);
  assert.equal(rb.peek(), undefined);
});
