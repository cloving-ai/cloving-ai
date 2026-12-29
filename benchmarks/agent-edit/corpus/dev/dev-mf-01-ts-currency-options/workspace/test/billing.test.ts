import assert from "node:assert/strict";
import { test } from "node:test";
import { formatAmount } from "../src/currency.ts";
import { renderSummary } from "../src/summary.ts";

test("formatAmount supports options object and showCode", () => {
  assert.equal(formatAmount(1250, { currency: "USD" }), "$12.50");
  assert.equal(formatAmount(1250, { currency: "USD", showCode: true }), "$12.50 USD");
  assert.equal(formatAmount(-505, { currency: "EUR", showCode: true }), "-€5.05 EUR");
});

test("renderSummary includes currency code on total and clean symbols on lines", () => {
  const out = renderSummary(
    [
      { label: "Hosting", cents: 2500 },
      { label: "Support", cents: 1550 },
    ],
    "USD",
  );
  assert.equal(out, "Hosting: $25.00\nSupport: $15.50\nTOTAL: $40.50 USD");
});
