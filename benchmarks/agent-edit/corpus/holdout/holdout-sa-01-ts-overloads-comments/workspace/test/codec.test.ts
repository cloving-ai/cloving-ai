import assert from "node:assert/strict";
import { test } from "node:test";
import { encode, encodeLegacy } from "../src/codec.ts";

test("encode supports uppercase option on string overload only", () => {
  assert.equal(encode("hi"), "6869");
  assert.equal(encode("hi", true), "6869");
  assert.equal(encode("café", true), "636166C3A9");
  assert.equal(encode("café", false), "636166c3a9");
  assert.equal(encode([0xde, 0xad]), "dead");
  assert.equal(encodeLegacy("café"), "636166c3a9");
});
