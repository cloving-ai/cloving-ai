import assert from "node:assert/strict";
import { test } from "node:test";
import { LruCache } from "../src/cache.ts";

test("LruCache respects TTL expiration and LRU order", () => {
  let t = 1_000;
  const cache = new LruCache<string, number>(2, { now: () => t });

  cache.set("a", 1, 500);
  cache.set("b", 2);
  assert.equal(cache.get("a"), 1);

  t = 1_499;
  assert.equal(cache.get("a"), 1);

  t = 1_500;
  assert.equal(cache.get("a"), undefined);
  assert.equal(cache.size(), 1);
  assert.equal(cache.get("b"), 2);

  cache.set("c", 3, 200);
  cache.set("d", 4);
  // "b" was accessed before "c", so "b" is LRU and gets evicted
  assert.equal(cache.get("b"), undefined);
  assert.equal(cache.get("c"), 3);
  assert.equal(cache.get("d"), 4);

  t = 1_701;
  assert.equal(cache.has("c"), false);
  assert.equal(cache.size(), 1);
});

test("LruCache rejects non-positive ttlMs", () => {
  const cache = new LruCache<string, number>(2, { now: () => 100 });
  assert.throws(() => cache.set("x", 1, 0), RangeError);
  assert.throws(() => cache.set("x", 1, -10), RangeError);
});
