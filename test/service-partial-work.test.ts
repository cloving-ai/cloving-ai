import assert from "node:assert/strict";
import { test } from "node:test";
import {
  call,
  decide,
  digestOf,
  field,
  fields,
  items,
  waitingGate,
  withHarness,
} from "./service-fixture.ts";

await test("CLV-388 the partial-work question lists deny and records a bare deny as a stop", () =>
  withHarness(async (harness) => {
    const service = await harness.start();
    const waiting = await waitingGate(harness, {
      service,
      commandId: "c-1",
      kind: "question",
      gateId: "partial:run-1:1",
    });
    const listed = await call(harness, {
      operation: "questions",
      parameters: {},
    });
    const [decision] = items(field(listed, "decisions"));
    assert.deepEqual(
      [
        fields(decision)["gateId"],
        fields(decision)["type"],
        fields(decision)["allowed"],
      ],
      ["partial:run-1:1", "question", ["answer", "deny"]],
    );
    const result = await decide(harness, {
      command: "deny",
      reference: "Q1",
      subjectDigest: digestOf("question of c-1?"),
    });
    assert.deepEqual(field(result, "kind"), "decision-recorded");
    assert.deepEqual(
      [
        field(result, "decisionId"),
        field(result, "decision"),
        field(result, "continuation"),
      ],
      [waiting.decisionId, "denied", "admitted"],
    );
    await service.close();
  }));

await test("CLV-388 feedback text on a partial-work deny is ignored", () =>
  withHarness(async (harness) => {
    const service = await harness.start();
    const waiting = await waitingGate(harness, {
      service,
      commandId: "c-1",
      kind: "question",
      gateId: "partial:run-1:1",
    });
    const result = await decide(harness, {
      command: "deny",
      reference: "Q1",
      subjectDigest: digestOf("question of c-1?"),
      text: "Stop here.",
    });
    assert.equal(field(result, "decision"), "denied");
    const status = await call(harness, {
      operation: "status",
      parameters: { runId: waiting.runId },
    });
    assert.deepEqual(field(field(status, "run"), "feedback"), []);
    await service.close();
  }));

await test("CLV-388 a deny with feedback on a partial approval keeps its text and replays", () =>
  withHarness(async (harness) => {
    const service = await harness.start();
    const waiting = await waitingGate(harness, {
      service,
      commandId: "c-1",
      kind: "approval",
      gateId: "partial:run-1:1",
    });
    const request = {
      command: "deny",
      reference: waiting.decisionId,
      subjectDigest: digestOf("approval of c-1?"),
      text: "Stop here.",
    };
    const first = await decide(harness, request);
    assert.equal(field(first, "decision"), "denied");
    const status = await call(harness, {
      operation: "status",
      parameters: { runId: waiting.runId },
    });
    assert.deepEqual(field(field(status, "run"), "feedback"), [
      { decisionId: waiting.decisionId, text: "Stop here." },
    ]);
    const replay = await decide(harness, request);
    assert.deepEqual(
      [field(replay, "kind"), field(replay, "replayed")],
      ["decision-recorded", true],
    );
    await service.close();
  }));
