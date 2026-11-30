import assert from "node:assert/strict";
import { test } from "node:test";
import { refusedStart as refused } from "./cli-start-fixture.ts";

await test("CLV-309 queue lanes require a queue and a whole number from one to sixteen", async () => {
  for (const value of ["0", "17", "2.5", "", "NaN", "1e0", "-1"])
    assert.match(
      await refused({ CLOVING_QUEUE_LANES: value }),
      /invalid-queue-lanes/,
    );
  assert.match(
    await refused({
      CLOVING_QUEUE_LANES: "2",
      CLOVING_QUEUE_SECONDS: undefined,
    }),
    /queue-lanes-needs-queue/,
  );
  assert.match(
    await refused({ CLOVING_QUEUE_MAX_LOAD_PER_CORE: "5" }),
    /The daemon did not start: invalid-queue-max-load-per-core/,
  );
});

await test("CLV-322 an effect reserve outside 0 to 8 stops the start", async () => {
  for (const value of ["9", "-1"])
    assert.match(
      await refused({ CLOVING_EFFECT_RESERVED: value }),
      /The daemon did not start: invalid-effect-settings/,
    );
});

await test("CLV-084 start refuses a queue interval outside its whole second bounds", async () => {
  for (const value of ["5", "3601", "10.5", "", "NaN", "1e2"])
    assert.match(
      await refused({ CLOVING_QUEUE_SECONDS: value }),
      /The daemon did not start: invalid-queue-seconds/,
    );
});
