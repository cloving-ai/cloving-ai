import assert from "node:assert/strict";
import { test } from "node:test";
import { EnterprisePricing, StandardPricing, TrialPricing } from "../src/pricing.ts";

test("only EnterprisePricing applies 15% volume discount above 100 units", () => {
  const std = new StandardPricing();
  const ent = new EnterprisePricing();
  const trial = new TrialPricing();

  assert.equal(std.calculateFee(200), 20000);
  assert.equal(trial.calculateFee(200), 10000);
  assert.equal(ent.calculateFee(100), 10000);
  assert.equal(ent.calculateFee(200), 17000);
  assert.equal(ent.calculateFee(101), 8585);
});
