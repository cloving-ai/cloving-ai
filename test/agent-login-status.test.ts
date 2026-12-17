import assert from "node:assert/strict";
import { test } from "node:test";
import type { WorldRun } from "../src/authority/reconciliation.ts";
import { rendered, runOverview, statusJson } from "../src/cli/render.ts";
import { reconcileWorld } from "../src/host/world-reconciliation.ts";
import type { HostPorts } from "../src/service/service.ts";
import { effectScene, type Scene } from "./service-effect-fixture.ts";
import {
  call,
  field,
  fields,
  items,
  withHarness,
  type Harness,
} from "./service-fixture.ts";
import { view } from "./service-views.ts";
import { writeDeclaredWorkflow } from "./workflow-folder-fixture.ts";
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

const agents: Readonly<Record<string, string>> = {
  claude: "claude auth login",
  codex: "codex login",
  "cursor-agent": "cursor-agent login",
  gemini:
    "start gemini once and choose Sign in with Google, or set GEMINI_API_KEY",
  grok: "grok login",
  pi: "pi auth login <provider>",
  omp: "start omp and use /login, or set a provider API key variable such as ANTHROPIC_API_KEY",
};

function fixOf(text: string): string | undefined {
  return /^ *Fix: (.*)$/m.exec(text)?.[1];
}

function listText(run: Readonly<Record<string, unknown>>): string {
  return rendered({ kind: "run-list", workflows: ["develop"], runs: [run] });
}

const failedRun = {
  runId: "run-1",
  workflowId: "develop",
  state: "failed",
  condition: "failed",
  revision: 3,
  latestAt: "2026-12-02T15:00:32.941Z",
};

await test("G2 the status list prints the fix line of the run detail under a failed run whose turn needs a login", () => {
  for (const [agent, how] of Object.entries(agents)) {
    const turnLogin = { agent, how, cause: "Not signed in." };
    const list = listText({ ...failedRun, login: turnLogin });
    const detail = rendered({
      kind: "run-status",
      run: {
        ...failedRun,
        workerTurns: [{ operationId: "op", login: turnLogin }],
      },
    });
    assert.match(
      list,
      /\n {2}run-1 {2}develop {2}failed {2}revision 3 {2}latest at \S+\n {4}Fix: log in to /,
      agent,
    );
    assert.ok(fixOf(list)?.startsWith(`log in to ${agent} (`), agent);
    assert.equal(fixOf(list), fixOf(detail), agent);
    assert.doesNotMatch(list, /Cause:/, agent);
  }
});

await test("G2 the status list prints no fix line under runs without a login", () => {
  for (const state of ["failed", "running", "waiting_gate", "completed"])
    assert.doesNotMatch(listText({ ...failedRun, state }), /Fix:/, state);
});

async function failedScene(harness: Harness, result: string) {
  const captured: HostPorts[] = [];
  const declaration = await writeDeclaredWorkflow(harness.projectDirectory);
  const scene: Scene = await effectScene(harness, {
    effectLimit: 20,
    workflowId: declaration.workflow.workflowId,
    capabilities: ["claude", "fake-harness"],
    host: (ports) => {
      captured.push(ports);
      return Promise.resolve({
        close: () => Promise.resolve(),
        reports: () => [],
      });
    },
  });
  await reportTurn(scene, { round: 1, outcome: "failed", result });
  const [ports] = captured;
  assert.ok(ports);
  const world: WorldRun[] = [
    { runId: scene.runId, receipt: "wrun-1", status: "failed" },
  ];
  await reconcileWorld({
    state: ports.state,
    submit: ports.submit,
    runs: () => Promise.resolve(world),
    outcome: () => Promise.resolve({ kind: "waiting_for_decision" }),
  });
  return scene;
}

async function listedRun(harness: Harness, runId: string) {
  const list = await call(harness, { operation: "status", parameters: {} });
  const run = items(field(list, "runs")).find(
    (entry) => field(entry, "runId") === runId,
  );
  return { list, run: fields(run) };
}

const grokLogin = {
  agent: "grok",
  how: "grok login",
  cause: "Error: Not signed in.",
};

await test("G2 a run that failed for a missing login has the reason agent-login-required and its list entry carries the login", () =>
  withHarness(async (harness) => {
    const scene = await failedScene(
      harness,
      JSON.stringify({ harness: "grok", login: grokLogin, summary: "x" }),
    );
    const status = fields(await view(harness, scene.runId));
    assert.equal(status["state"], "failed");
    assert.deepEqual(status["reason"], {
      code: "agent-login-required",
      detail: "The agent of the worker turn is not logged in.",
    });
    const json = statusJson({ kind: "run-status", run: status });
    assert.equal(
      field(field(field(json, "run"), "reason"), "code"),
      "agent-login-required",
    );
    const text = rendered({ kind: "run-status", run: status });
    assert.match(
      text,
      /\nReason: agent-login-required: The agent of the worker turn is not logged in\.\n/,
    );
    assert.doesNotMatch(text, /world-run-failed/);
    const { list, run } = await listedRun(harness, scene.runId);
    assert.deepEqual(run["login"], grokLogin);
    for (const name of ["runId", "workflowId", "state", "condition"])
      assert.equal(run[name], status[name], name);
    const listed = rendered(runOverview(fields(list)));
    assert.equal(fixOf(listed), fixOf(text));
    assert.match(String(fixOf(listed)), /^log in to grok \(grok login\)/);
    await scene.service.close();
  }));

await test("G2 a run that failed for another cause keeps world-run-failed and its list entry has no login", () =>
  withHarness(async (harness) => {
    const scene = await failedScene(
      harness,
      JSON.stringify({ harness: "codex", summary: "something else broke" }),
    );
    const status = fields(await view(harness, scene.runId));
    assert.equal(field(status["reason"], "code"), "world-run-failed");
    const { list, run } = await listedRun(harness, scene.runId);
    assert.equal(Object.hasOwn(run, "login"), false);
    assert.doesNotMatch(rendered(runOverview(fields(list))), /Fix:/);
    await scene.service.close();
  }));

await test("G2 a running run whose turn needs a login keeps its reason and its list entry has no login", () =>
  withHarness(async (harness) => {
    const scene = await workerScene(harness);
    await reportTurn(scene, {
      round: 1,
      outcome: "failed",
      result: JSON.stringify({ login, summary: "failed" }),
    });
    const status = fields(await view(harness, scene.runId));
    assert.equal(status["state"], "running");
    assert.equal(field(status["reason"], "code"), "in-progress");
    const { run } = await listedRun(harness, scene.runId);
    assert.equal(Object.hasOwn(run, "login"), false);
    await scene.service.close();
  }));
