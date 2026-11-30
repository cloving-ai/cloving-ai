import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { record, type Fields } from "../src/protocol.ts";
import {
  answeredOperator,
  operatorQuestion,
} from "./operator-restart-fixture.ts";
import {
  field,
  reached,
  scene,
  withoutChildren,
  type Scene,
} from "./self-host-fixture.ts";
import { call, runCli } from "./service-fixture.ts";
import { candidateDeclaration } from "./workflow-candidate-fixtures.ts";
import {
  brokenDeclaration,
  brokenSource,
  operatorWorkflow,
  reloadReply,
  tree,
} from "./self-host-reload-fixture.ts";

const standInTurn = `
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
for await (const chunk of process.stdin) void chunk;
writeFileSync(join(import.meta.dirname, "turn-started"), "");
while (!existsSync(join(import.meta.dirname, "release-turn"))) await delay(50);
const line = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
line({ type: "system", subtype: "init", session_id: "session-1" });
line({ type: "result", subtype: "success", is_error: false, result: "The turn is done.", total_cost_usd: 0.01, session_id: "session-1", num_turns: 1 });
`;

async function turnWorkflow(folder: string): Promise<void> {
  await mkdir(folder, { recursive: true });
  await writeFile(
    join(folder, "develop.ts"),
    `
import { protectedEffect } from "cloving/workflows/steps/protected-effect";
export async function developTurn(input: { cycleId: string }) {
  "use workflow";
  const turn = await protectedEffect({ scope: { phase: "develop", operation: "turn", round: 1 }, capability: "claude", method: "run-turn", target: input.cycleId, payload: "Do the stand-in turn.", units: 1 });
  return { kind: turn.kind === "completed" ? "handoff_requested" : "blocked", reason: "develop" };
}`,
  );
  await writeFile(
    join(folder, "develop.declaration.json"),
    JSON.stringify({
      ...candidateDeclaration,
      workflow: { ...candidateDeclaration.workflow, workflowId: "develop" },
    }),
  );
}

interface Started {
  readonly fixture: Scene;
  readonly folder: string;
}

function asked(
  fixture: Scene,
  request: { readonly operation: string; readonly parameters: Fields },
) {
  return call(fixture, request);
}

function submitted(fixture: Scene, workflowId: string) {
  return asked(fixture, {
    operation: "run",
    parameters: {
      workflowId,
      source: "declared",
      commandId: `${workflowId}-${String(Date.now())}`,
      submission: {},
    },
  });
}

async function state(fixture: Scene, runId: string): Promise<unknown> {
  const status = await asked(fixture, {
    operation: "status",
    parameters: { runId },
  });
  return field(status["run"], "state");
}

async function addedDuringTurn(started: Started, startDigest: unknown) {
  const { fixture, folder } = started;
  const turn = await submitted(fixture, "develop");
  assert.equal(turn["kind"], "run-admitted", JSON.stringify(turn));
  const turnRun = String(turn["runId"]);
  await reached(() =>
    Promise.resolve(
      existsSync(join(fixture.root, "turn-started")) ? true : undefined,
    ),
  );
  await operatorWorkflow(folder, { name: "triage", prompt: "triage" });
  const { reply } = await reloadReply(fixture, ["--json"]);
  assert.equal(reply["status"], "reloaded");
  assert.equal(reply["previousBundleDigest"], startDigest);
  assert.deepEqual(reply["workflows"], ["develop", "triage"]);
  assert.deepEqual(reply["workflowRefusals"], []);
  const triage = await submitted(fixture, "triage");
  assert.equal(triage["kind"], "run-admitted", JSON.stringify(triage));
  const triageRun = String(triage["runId"]);
  await operatorQuestion(fixture, triageRun);
  assert.notEqual(await state(fixture, turnRun), "completed");
  await writeFile(join(fixture.root, "release-turn"), "");
  await reached(async () =>
    (await state(fixture, turnRun)) === "completed" ? true : undefined,
  );
  return { triageRun, bundleDigest: reply["bundleDigest"] };
}

async function keptAfterFailure(started: Started, bundleDigest: unknown) {
  const { fixture, folder } = started;
  await writeFile(join(folder, "broken.ts"), brokenSource);
  await writeFile(join(folder, "broken.declaration.json"), brokenDeclaration);
  await writeFile(
    join(folder, "triage.ts"),
    brokenSource.replace("broken()", "triageOperator()"),
  );
  const result = await runCli(["reload", "--json"], {
    directory: fixture.repository,
    runtime: fixture.runtimeDirectory,
  });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  const reply = record(JSON.parse(result.stdout)) ?? {};
  assert.equal(reply["code"], "reload-failed");
  assert.equal(
    reply["detail"],
    "The reload gives new workflow refusals: project broken.ts: compile-failed; project triage.ts: compile-failed",
  );
  const status = await asked(fixture, { operation: "status", parameters: {} });
  assert.deepEqual(status["workflows"], ["develop", "triage"]);
  assert.equal(status["bundleDigest"], bundleDigest);
  assert.deepEqual(status["workflowRefusals"], []);
}

async function lastRemoved(started: Started) {
  const { fixture, folder } = started;
  for (const file of ["develop.ts", "develop.declaration.json"])
    await rm(join(folder, file));
  const { stdout } = await reloadReply(fixture, []);
  assert.match(stdout, /^Reload: reloaded$/m);
  const status = await asked(fixture, { operation: "status", parameters: {} });
  assert.deepEqual(status["workflows"], []);
  const removed = await submitted(fixture, "develop");
  assert.equal(removed["code"], "unknown-workflow", JSON.stringify(removed));
}

async function removedWhileWaiting(started: Started, triageRun: string) {
  const { fixture, folder } = started;
  for (const name of ["triage", "broken"])
    for (const file of [`${name}.ts`, `${name}.declaration.json`])
      await rm(join(folder, file));
  const { reply } = await reloadReply(fixture, ["--json"]);
  assert.equal(reply["status"], "reloaded");
  const refused = await submitted(fixture, "triage");
  assert.equal(refused["code"], "unknown-workflow", JSON.stringify(refused));
  await answeredOperator(fixture, { runId: triageRun, version: "triage" });
}

await test("CLV-252 cloving reload admits a new workflow while a run is in a stand-in turn, keeps a failed file out and removes a workflow", () =>
  withoutChildren(async () => {
    const fixture = await scene(standInTurn);
    const started = {
      fixture,
      folder: join(fixture.repository, ".cloving/workflows"),
    };
    await turnWorkflow(started.folder);
    const child = await fixture.start({
      XDG_CONFIG_HOME: join(fixture.root, "config"),
      CLOVING_SELF_UPDATE_SECONDS: undefined,
      CLOVING_NOTIFY_COMMAND: "[]",
    });
    let output = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      output += chunk.toString();
    });
    const project = join(fixture.directory, "project");
    const before = await tree(project);
    const startDigest = (
      await asked(fixture, { operation: "status", parameters: {} })
    )["bundleDigest"];
    const added = await addedDuringTurn(started, startDigest);
    await keptAfterFailure(started, added.bundleDigest);
    await removedWhileWaiting(started, added.triageRun);
    await lastRemoved(started);
    assert.deepEqual(await tree(project), before);
    assert.match(
      output,
      new RegExp(`Workflow reload: reloaded ${String(startDigest)} -> `),
    );
  }));
