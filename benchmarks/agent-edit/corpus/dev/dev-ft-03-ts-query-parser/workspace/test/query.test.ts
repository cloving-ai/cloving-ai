import assert from "node:assert/strict";
import { test } from "node:test";
import { parseQuery } from "../src/query.ts";

test("parses leading question mark, plus spaces, empty flags, and repeated keys", () => {
  assert.deepEqual(
    parseQuery("?q=hello+world&tag=ts&tag=node&flag&&eq=a=b"),
    {
      q: "hello world",
      tag: ["ts", "node"],
      flag: "",
      eq: "a=b",
    },
  );
  assert.deepEqual(parseQuery("?"), {});
  assert.deepEqual(parseQuery("a=1&a=2&a=3"), { a: ["1", "2", "3"] });
});
