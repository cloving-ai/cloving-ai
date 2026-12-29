import assert from "node:assert/strict";
import { test } from "node:test";
import { AuditLog } from "../src/audit.ts";
import { Dispatcher } from "../src/dispatcher.ts";
import { createEnvelope } from "../src/envelope.ts";

test("propagates correlationId through envelope, dispatcher, and audit log", () => {
  const audit = new AuditLog();
  const disp = new Dispatcher(audit);
  const seen: string[] = [];
  disp.on("order.created", (e) => seen.push(e.correlationId));

  const env = disp.publish("order.created", { id: 42 }, "corr-99");
  assert.equal(env.correlationId, "corr-99");
  assert.deepEqual(seen, ["corr-99"]);
  assert.equal(audit.entries.length, 1);
  assert.equal(audit.entries[0]?.correlationId, "corr-99");
  assert.equal(audit.entries[0]?.summary, '[corr-99] order.created:{"id":42}');
});

test("rejects blank correlationId", () => {
  assert.throws(() => createEnvelope("ping", {}, "   "));
});
