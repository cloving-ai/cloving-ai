import assert from "node:assert/strict";
import { test } from "node:test";
import { parseCsvLine, formatCsvLine } from "../src/csv.ts";

test("handles escaped quotes inside quoted fields", () => {
  assert.deepEqual(
    parseCsvLine('alpha,"he said ""hi"", friend",omega'),
    ["alpha", 'he said "hi", friend', "omega"],
  );
  assert.deepEqual(parseCsvLine('""""'), ['"']);
  assert.deepEqual(parseCsvLine('a,"",c'), ["a", "", "c"]);
});

test("round-trips formatted CSV lines", () => {
  const row = ["plain", 'a, "quoted" value', "last"];
  assert.deepEqual(parseCsvLine(formatCsvLine(row)), row);
});

test("throws on unclosed quote", () => {
  assert.throws(() => parseCsvLine('a,"unclosed,b'));
});
