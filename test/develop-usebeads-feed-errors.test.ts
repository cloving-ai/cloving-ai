import assert from "node:assert/strict";
import { test } from "node:test";
import { fakeStepBridge } from "cloving/workflows/testing";
import { completed } from "../templates/develop/develop/scenarios.ts";
import { useBeadsFeed } from "../templates/develop/develop/usebeads-feed.ts";

function effectRequests(
  requests: ReturnType<typeof fakeStepBridge>["requests"],
) {
  return requests
    .filter((request) => request[0] === "effect")
    .map((request) => request[1]);
}

await test("UB-4 useBeadsFeed reports a ready read with no result or reason", async () => {
  for (const result of [
    { kind: "failed" as const, operationId: "ready", reason: null },
    {
      kind: "completed" as const,
      operationId: "ready",
      receipt: null,
      result: null,
    },
  ]) {
    using bridge = fakeStepBridge({
      effects: {
        "github issues": [completed({ issues: [], cursor: null })],
        "usebeads ready": [result],
      },
    });
    await assert.rejects(() => useBeadsFeed("demo"), /usebeads-call-failed/);
    assert.deepEqual(
      effectRequests(bridge.requests).map((request) => request.method),
      ["issues", "ready"],
    );
  }
});
