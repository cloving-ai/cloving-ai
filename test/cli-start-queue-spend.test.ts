import assert from "node:assert/strict";
import { test } from "node:test";
import { refusedStart as refused } from "./cli-start-fixture.ts";

await test("CLV-241 daily spend limit must be positive and finite and needs a queue", async () => {
  for (const value of ["0", "-1", "text", "Infinity", "1e999", "", "NaN"])
    assert.match(
      await refused({ CLOVING_QUEUE_DAILY_SPEND_USD: value }),
      /invalid-queue-spend-limit/,
    );
  assert.match(
    await refused({
      CLOVING_QUEUE_DAILY_SPEND_USD: "20",
      CLOVING_QUEUE_SECONDS: undefined,
    }),
    /queue-spend-limit-needs-queue/,
  );
});

await test("CLV-286 start refuses a ready-ticket command without a queue interval", async () => {
  assert.match(
    await refused({
      CLOVING_READY_COMMAND: '["true"]',
      CLOVING_QUEUE_SECONDS: undefined,
    }),
    /The daemon did not start: ready-command-needs-queue/,
  );
});
