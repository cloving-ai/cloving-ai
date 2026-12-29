import assert from "node:assert/strict";
import { test } from "node:test";
import { formatRecord, parseRecord } from "../src/record.ts";

test("parseRecord strict mode rejects unknown keys for strings while non-strict and bytes allow them", () => {
  assert.deepEqual(parseRecord("id=1;name=Ada;extra=ok"), { id: "1", name: "Ada", extra: "ok" });
  assert.deepEqual(parseRecord("id=1;name=Ada;role=eng", true), { id: "1", name: "Ada", role: "eng" });
  assert.throws(() => parseRecord("id=1;unknown=bad", true), /Unknown key: unknown/);

  const rawBytes = new TextEncoder().encode("id=2;extra=yes");
  assert.deepEqual(parseRecord(rawBytes), { id: "2", extra: "yes" });
  assert.equal(formatRecord({ id: "1" }), "id=1");
});
