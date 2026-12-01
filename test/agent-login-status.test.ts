import assert from "node:assert/strict";
import { test } from "node:test";
import { rendered, statusJson } from "../src/cli/render.ts";
import { field, items, withHarness } from "./service-fixture.ts";
import { view } from "./service-views.ts";
import {
  reportTurn,
  scenarioTotal,
  workerScene,
} from "./worker-report-fixture.ts";

const login = { agent: "codex", how: "codex login" };

await test("G2 the status of a run keeps the login of a turn that failed for a missing login", () =>
  withHarness(async (harness) => {
    const scene = await workerScene(harness);
    await reportTurn(scene, {
      round: 1,
      outcome: "failed",
      result: JSON.stringify({
        harness: "codex",
        login,
        summary: "unexpected status 401 Unauthorized",
        usage: scenarioTotal,
      }),
    });
    const status = await view(harness, scene.runId);
    const [turn] = items(field(status, "workerTurns"));
    assert.deepEqual(field(turn, "login"), login);
    const json = statusJson({ kind: "run-status", run: status });
    assert.deepEqual(
      field(items(field(field(json, "run"), "workerTurns"))[0], "login"),
      login,
    );
    await scene.service.close();
  }));

await test("G2 a report with a malformed login leaves the turn without one", () =>
  withHarness(async (harness) => {
    const scene = await workerScene(harness);
    await reportTurn(scene, {
      round: 1,
      outcome: "failed",
      result: JSON.stringify({ login: { agent: 4 }, summary: "failed" }),
    });
    const status = await view(harness, scene.runId);
    const [turn] = items(field(status, "workerTurns"));
    assert.equal(field(turn, "login"), undefined);
    await scene.service.close();
  }));

await test("G2 status text prints a fix line under the report of a turn that needs a login", () => {
  const run = {
    runId: "run-1",
    workflowId: "develop",
    state: "failed",
    workerTurns: [
      {
        operationId: "op",
        harness: "codex",
        summary: "unexpected status 401 Unauthorized",
        login,
        usage: scenarioTotal,
        costUsd: null,
      },
    ],
  };
  const text = rendered({ kind: "run-status", run });
  assert.match(text, /Report: unexpected status 401 Unauthorized/);
  assert.match(
    text,
    /\n {2}Fix: log in to codex \(codex login\), then continue \(\S+ run continue run-1\)\n/,
  );
});

await test("G2 status text prints no fix line for a turn without a login", () => {
  const text = rendered({
    kind: "run-status",
    run: {
      runId: "run-1",
      workflowId: "develop",
      state: "failed",
      workerTurns: [
        { operationId: "op", summary: "failed", usage: scenarioTotal },
      ],
    },
  });
  assert.doesNotMatch(text, /Fix:/);
});
