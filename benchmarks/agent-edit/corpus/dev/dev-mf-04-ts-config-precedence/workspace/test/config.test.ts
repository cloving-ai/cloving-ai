import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveConfig } from "../src/resolver.ts";

test("precedence env > project > defaults while ignoring undefined", () => {
  const cfg = resolveConfig(
    { timeoutMs: 8000, logLevel: "warn", retries: undefined },
    { APP_TIMEOUT_MS: "12000", APP_LOG_LEVEL: "debug" },
  );
  assert.deepEqual(cfg, { timeoutMs: 12000, logLevel: "debug", retries: 2 });
});

test("falls back to project and defaults when env absent", () => {
  const cfg = resolveConfig({ retries: 4 }, {});
  assert.deepEqual(cfg, { timeoutMs: 5000, logLevel: "info", retries: 4 });
});

test("ignores invalid numeric env timeout", () => {
  const cfg = resolveConfig({ timeoutMs: 9000 }, { APP_TIMEOUT_MS: "not-a-number" });
  assert.equal(cfg.timeoutMs, 9000);
});
