import assert from "node:assert/strict";
import { declaresQueue } from "../src/workflow-declaration.ts";
import { writeDeclaredWorkflow } from "./workflow-folder-fixture.ts";
import { issueQueue } from "../src/daemon/issue-queue.ts";
import type { WorkflowDeclaration } from "../src/workflow-declaration.ts";
import type { Fields } from "../src/protocol.ts";
import type { QueuePort } from "../src/queue-state.ts";
import type { Service } from "../src/service/service.ts";
import type { Resolver } from "../src/service/registry.ts";
import { fakeDestination } from "./effect-fixture.ts";
import {
  call,
  eventually,
  field,
  withHarness,
  type Harness,
} from "./service-fixture.ts";

interface SpendSettings {
  readonly limitUsd?: number | null;
  readonly issueResolver?: Resolver;
  readonly spendScope?: "all";
  readonly runSpendLimitUsd?: number;
  readonly lanes?: number;
  readonly reloadedLanes?: number;
}

function scopeOf(settings: SpendSettings): { readonly spendScope?: "all" } {
  return settings.spendScope === undefined
    ? {}
    : { spendScope: settings.spendScope };
}

function reloadOf(settings: SpendSettings): { readonly queue?: QueuePort } {
  const lanes = settings.reloadedLanes;
  if (lanes === undefined) return {};
  return {
    queue: {
      control: () => ({
        failedRunIds: [],
        drain: undefined,
        error: undefined,
        lanes,
      }),
      change: () => Promise.resolve({ kind: "changed" }),
    },
  };
}

export async function withQueueSpend(
  body: (
    scene: Awaited<ReturnType<typeof spendScene>> & {
      readonly messages: string[];
    },
  ) => Promise<void>,
  settings: SpendSettings = {},
): Promise<void> {
  await withHarness(async (harness) => {
    const scene = await spendScene(harness, settings);
    const messages: string[] = [];
    const original = process.stderr.write.bind(process.stderr);
    process.stderr.write = (line: string | Uint8Array) => {
      if (String(line).startsWith("Queue holding for spend limit")) {
        messages.push(String(line));
        return true;
      }
      return original(line);
    };
    try {
      await body({ ...scene, messages });
    } finally {
      await scene.stop();
      process.stderr.write = original;
    }
  });
}

async function spendScene(harness: Harness, settings: SpendSettings) {
  const { workflow } = await writeDeclaredWorkflow(harness.projectDirectory);
  const clock = { now: "2026-10-10T12:00:00.000Z" };
  const counts = { admissions: 0, clockReads: 0 };
  const resolution = { wait: Promise.resolve() };
  const options = {
    ...scopeOf(settings),
    ...reloadOf(settings),
    ...spendOptions(harness, {
      ...settings,
      clock,
      counts,
      resolution,
      workflow,
    }),
  };
  let service = await harness.start(options);
  let queue: ReturnType<typeof issueQueue> | undefined;
  const status = () =>
    call(harness, { operation: "status", parameters: { limit: 1 } });
  const startQueue = () => {
    queue = issueQueue({
      workflowId: workflow.workflowId,
      directory: harness.stateDirectory,
      repository: harness.projectDirectory,
      runtimeDirectory: harness.runtimeDirectory,
      limits: () => ({ lanes: 2, workingLanes: 2 }),
      intervalMilliseconds: 5,
    });
  };
  return {
    harness,
    clock,
    counts,
    resolution,
    registrations: options.workflows,
    status,
    startQueue,
    worker: () => service.worker,
    stop: async () => {
      await queue?.stop();
      await service.close();
    },
    restart: async (workflows = options.workflows) => {
      await queue?.stop();
      await service.close();
      service = await harness.start({ ...options, workflows });
      startQueue();
    },
    begin: async (name: string, workflowId = workflow.workflowId) =>
      begin(harness, { service, name, workflowId }),
    pendingTurn: (runId: string, round = 1) =>
      pendingTurn(service, { runId, round }),
    finish: (runId: string) => finish(harness, { service, runId }),
    turn: (runId: string, report: Fields) =>
      turn(service, { runId, report, round: 1 }),
  };
}

interface SpendState extends SpendSettings {
  readonly clock: { now: string };
  readonly counts: { admissions: number; clockReads: number };
  readonly resolution: { wait: Promise<void> };
  readonly workflow: WorkflowDeclaration;
}

function manualRegistrations(harness: Harness, state: SpendState) {
  return ["manual", "develop-issue"].map((workflowId) => ({
    ...harness.registration,
    workflowId,
    resolver: state.issueResolver ?? {
      ...harness.registration.resolver,
      id: "declared-input",
    },
    effectLimit: 20,
    ...(state.runSpendLimitUsd === undefined
      ? {}
      : { spendLimitUsd: state.runSpendLimitUsd }),
    manifest: {
      ...harness.registration.manifest,
      capabilities: ["claude"],
    },
  }));
}

function spendOptions(harness: Harness, state: SpendState) {
  const { clock, counts, workflow } = state;
  const destination = fakeDestination({ lostReplies: 0 });
  const registration = {
    ...harness.registration,
    workflowId: workflow.workflowId,
    queue: state.reloadedLanes !== undefined || declaresQueue(workflow.queue),
    admission: state.lanes ?? 2,
    effectLimit: 20,
    manifest: {
      ...harness.registration.manifest,
      capabilities: ["claude"],
    },
    submission: {
      maximumBytes: 4096,
      fields: {
        ticket: { type: "ticket" as const, optional: true },
        prompt: { type: "string" as const, optional: true },
      },
    },
    resolver: {
      ...harness.registration.resolver,
      resolve: async () => {
        counts.admissions += 1;
        await state.resolution.wait;
        return {
          kind: "resolved" as const,
          input: { ticketId: String(counts.admissions) },
        };
      },
    },
  };
  return {
    workflows: [
      registration,
      {
        ...registration,
        workflowId: "queued",
        manifest: { ...registration.manifest, queue: true },
      },
      ...manualRegistrations(harness, state),
    ],
    delivery: destination.delivery,
    effects: { leaseMilliseconds: 4 * 3_600_000 },
    clock: () => {
      counts.clockReads += 1;
      return clock.now;
    },
    ...(state.limitUsd === null
      ? {}
      : { queueDailySpendLimitUsd: state.limitUsd ?? 20 }),
  };
}

async function finish(
  harness: Harness,
  run: { readonly service: Service; readonly runId: string },
): Promise<void> {
  const { service, runId } = run;
  const shown = await call(harness, {
    operation: "status",
    parameters: { runId },
  });
  assert.equal(
    (
      await service.worker.submit({
        kind: "complete-run",
        commandId: `${runId}-finish`,
        runId,
        expectedRevision: field(shown["run"], "revision"),
        outcome: "handoff_requested",
      })
    ).kind,
    "accepted",
  );
}

async function begin(
  harness: Harness,
  run: {
    readonly service: Service;
    readonly name: string;
    readonly workflowId: string;
  },
): Promise<string> {
  const { service, name, workflowId } = run;
  const result = await call(harness, {
    operation: "run",
    parameters: {
      workflowId,
      source: "prompt",
      submission: { prompt: name },
      commandId: name,
    },
  });
  assert.equal(result["kind"], "run-admitted", JSON.stringify(result));
  const runId = String(result["runId"]);
  await eventually(async () => {
    const events = await call(harness, {
      operation: "events",
      parameters: { runId, after: 0, limit: 100 },
    });
    return JSON.stringify(events).includes("step.dispatched")
      ? true
      : undefined;
  });
  assert.equal(
    (
      await service.worker.started({
        runId,
        commandId: `${name}-started`,
        expectedRevision: 1,
      })
    ).kind,
    "accepted",
  );
  return runId;
}

async function turn(
  service: Service,
  given: {
    readonly runId: string;
    readonly report: Fields;
    readonly round: number;
  },
): Promise<void> {
  const report = await pendingTurn(service, given);
  await report(given.report);
}

export function turnRequest(runId: string, round: number) {
  return {
    runId,
    commandId: `${runId}-turn-${String(round)}`,
    scope: { phase: "work", operation: "turn", round },
    capability: "claude",
    method: "run-turn",
    target: "workspace/main",
    payload: "Work",
    units: 1,
  };
}

async function pendingTurn(
  service: Service,
  given: { readonly runId: string; readonly round: number },
) {
  const { runId, round } = given;
  const request = turnRequest(runId, round);
  const reply = await service.worker.requestEffect(request);
  assert.ok(reply.operation);
  const operationId = reply.operation.operationId;
  const operation = await eventually(async () => {
    const observed = await service.worker.requestEffect(request);
    return observed.operation?.status === "running"
      ? observed.operation
      : undefined;
  });
  return async (report: Fields) => {
    const settled = await service.worker.reportEffect({
      runId,
      commandId: `${runId}-report-${String(round)}`,
      operationId,
      inputDigest: operation.inputDigest,
      leaseGeneration: Number(operation.leaseGeneration),
      worker: String(operation.worker),
      outcome: "completed",
      result: JSON.stringify(report),
    });
    assert.equal(
      settled.disposition?.disposition,
      "applied",
      JSON.stringify(settled),
    );
  };
}
