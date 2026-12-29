import assert from "node:assert/strict";
import { test } from "node:test";
import { runSignupPipeline } from "../src/pipeline.ts";

test("propagates typed ErrorCode for each failure case", () => {
  const empty = runSignupPipeline({ email: "  ", age: 25 });
  assert.equal(empty.ok, false);
  if (!empty.ok) assert.equal(empty.code, "EMPTY_INPUT");

  const badEmail = runSignupPipeline({ email: "alice.example.com", age: 25 });
  assert.equal(badEmail.ok, false);
  if (!badEmail.ok) assert.equal(badEmail.code, "INVALID_EMAIL");

  const minor = runSignupPipeline({ email: "alice@example.com", age: 16 });
  assert.equal(minor.ok, false);
  if (!minor.ok) assert.equal(minor.code, "UNDERAGE");

  const good = runSignupPipeline({ email: " Alice@Example.com ", age: 21 });
  assert.deepEqual(good, { ok: true, value: { email: "alice@example.com", tier: "standard" } });
});
