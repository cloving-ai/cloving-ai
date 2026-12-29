import assert from "node:assert/strict";
import { test } from "node:test";
import { computeTax, computeTaxableBase } from "../src/tax.ts";

test("computeTax applies half-up rounding and respects exempt flag", () => {
  assert.equal(computeTaxableBase(1000, 200), 800);
  // 100 * 0.085 = 8.5 -> half-up rounds to 9 (Math.floor would give 8)
  assert.equal(computeTax(100, 0, "GAMMA"), 9);
  // 200 * 0.0625 = 12.5 -> half-up rounds to 13
  assert.equal(computeTax(250, 50, "BETA"), 13);
  assert.equal(computeTax(1000, 0, "DELTA", true), 0);
  assert.equal(computeTax(100, 200, "DELTA"), 0);
});
