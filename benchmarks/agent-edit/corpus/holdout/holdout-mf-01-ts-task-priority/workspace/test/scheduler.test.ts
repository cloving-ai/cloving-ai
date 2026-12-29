import assert from "node:assert/strict";
import { test } from "node:test";
import { Scheduler } from "../src/scheduler.ts";

test("scheduler drains higher priority first and breaks ties by createdAt", () => {
  const s = new Scheduler();
  s.submit("low-1", { priority: 1, createdAt: 100 });
  s.submit("high-late", { priority: 5, createdAt: 200 });
  s.submit("high-early", { priority: 5, createdAt: 150 });
  s.submit("default-item", { createdAt: 50 });
  assert.deepEqual(s.drainIds(), ["high-early", "high-late", "low-1", "default-item"]);
});
