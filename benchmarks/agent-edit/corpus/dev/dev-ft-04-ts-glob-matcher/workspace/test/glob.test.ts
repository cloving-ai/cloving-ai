import assert from "node:assert/strict";
import { test } from "node:test";
import { matchGlob } from "../src/glob.ts";

test("single star does not cross slash and dots are literal", () => {
  assert.equal(matchGlob("src/*.ts", "src/app.ts"), true);
  assert.equal(matchGlob("src/*.ts", "src/sub/app.ts"), false);
  assert.equal(matchGlob("src/app.ts", "src/appXts"), false);
});

test("double star matches zero or more nested segments", () => {
  assert.equal(matchGlob("src/**/*.test.ts", "src/app.test.ts"), true);
  assert.equal(matchGlob("src/**/*.test.ts", "src/a/b/app.test.ts"), true);
  assert.equal(matchGlob("docs/**", "docs/a/b/c.md"), true);
  assert.equal(matchGlob("a/?/c", "a/b/c"), true);
  assert.equal(matchGlob("a/?/c", "a///c"), false);
});
