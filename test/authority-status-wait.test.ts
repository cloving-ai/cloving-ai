import assert from "node:assert/strict";
import { test } from "node:test";
import { runView, type StatusInput } from "../src/authority/status.ts";
import { inFlightTool } from "../src/authority/status-effects.ts";
import type { CommandWaitView } from "../src/authority/command-wait-view.ts";
import type { WorkerActivity } from "../src/authority/status-input.ts";
import type { TranscriptEntry } from "../src/turn-transcript.ts";
import { effect, input } from "./authority-status-fixture.ts";

function activity(argument: string | null): WorkerActivity {
  return {
    tool: argument === null ? null : "Bash",
    argument,
    startedAt: "2026-10-10T11:55:00.000Z",
    changedAt: "2026-10-10T11:59:00.000Z",
    active: false,
  };
}

function withWait(
  fields: Parameters<typeof input>[0],
  extra: {
    readonly workerActivity?: WorkerActivity;
    readonly commandWaits?: readonly CommandWaitView[];
  } = {},
): StatusInput {
  return {
    ...input(fields),
    workerActivity: extra.workerActivity ?? null,
    commandWaits: extra.commandWaits ?? [],
  };
}

function entry(fields: {
  readonly kind: "tool-call" | "tool-result";
  readonly callId: string;
  readonly summary: string;
  readonly attempt?: number;
}): TranscriptEntry {
  return {
    position: 1,
    attempt: fields.attempt ?? 1,
    kind: fields.kind,
    text: fields.kind === "tool-result" ? "ok" : "",
    tool: "Bash",
    callId: fields.callId,
    summary: fields.summary,
    error: false,
    omittedBytes: 0,
  };
}

await test("inFlightTool ignores an unanswered tool call from an earlier attempt", () => {
  const old = entry({
    kind: "tool-call",
    callId: "a",
    summary: "Bash: npm ci",
    attempt: 1,
  });
  const next = entry({
    kind: "tool-call",
    callId: "b",
    summary: "Bash: npm test",
    attempt: 2,
  });
  assert.deepEqual(inFlightTool([old, next]), {
    tool: "Bash",
    argument: "npm test",
  });
  assert.equal(inFlightTool([old], 2), null);
  assert.equal(inFlightTool([old, next], 3), null);
});

await test("a blocked merge effect is not reported as an in-flight merge wait", () => {
  const merge =
    '["cloving-operation",0,"run-1","merge","merge",null,"12:abc123"]';
  const view = runView(
    input({
      status: "running",
      effects: [
        effect({
          operationId: merge,
          status: "blocked",
          reason: "outcome-unknown",
        }),
      ],
    }),
  );
  assert.notEqual(view.waitingOn?.code, "merge-wait");
});

await test("a silent worker turn with no tool call reads naturally", () => {
  const view = runView(
    withWait(
      { status: "running", silent: true, observed: { reason: "in-progress" } },
      { workerActivity: { ...activity(null), active: true } },
    ),
  );
  assert.equal(view.waitingOn?.code, "worker-turn");
  assert.match(view.reason.detail, /^The worker turn is in progress\./u);
});
