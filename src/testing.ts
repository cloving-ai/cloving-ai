import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { workflowTestLoader } from "../tools/workflow-test-loader.ts";
import { authorizeEffect, type EffectRequest } from "./effect-authorization.ts";
import { record } from "./protocol.ts";
import { runWaitCheckAt } from "./run-wait.ts";
import {
  scenarioResult,
  type ScenarioRequest,
  type ScenarioResult,
} from "./testing-requests.ts";
import {
  stepBridgeKey,
  type HandoffValue,
  type ProtectedResult,
  type GateResult,
  type DecisionResult,
  type RunWaitCheck,
  type RunWaitOutcome,
  type RunWaitProgress,
  type StepBridge,
  type CommandWaitRequest,
  type CommandWaitProgress,
} from "./step-bridge.ts";

interface RunWaitPending {
  readonly kind: "waiting";
}

export type RunWaitAnswer = RunWaitOutcome | RunWaitPending;

export interface StepScenario {
  readonly commandWaits?: Readonly<
    Record<string, readonly CommandWaitProgress[]>
  >;
  readonly turn?: ProtectedResult;
  readonly effects?: Readonly<Record<string, readonly ProtectedResult[]>>;
  readonly gate?: GateResult;
  readonly waits?: readonly RunWaitAnswer[];
  readonly decisions?: readonly DecisionResult[];
  readonly effectLimit?: number;
}

export interface WorkflowScenario extends StepScenario {
  readonly workflow: string;
  readonly exportName: string;
  readonly input: HandoffValue;
}

export type { ScenarioRequest, ScenarioResult } from "./testing-requests.ts";

export function fakeStepBridge(scenario: StepScenario) {
  const { bridge, requests, budget } = scenarioBridge(scenario);
  const key = Symbol.for(stepBridgeKey);
  const sleepKey = Symbol.for("WORKFLOW_SLEEP");
  const previous = Object.getOwnPropertyDescriptor(globalThis, key);
  const previousSleep = Object.getOwnPropertyDescriptor(globalThis, sleepKey);
  if (
    Reflect.get(globalThis, key) !== undefined ||
    Reflect.get(globalThis, sleepKey) !== undefined
  )
    throw new Error("workflow-testing-host-active");
  if (previous?.configurable === false || previousSleep?.configurable === false)
    throw new Error("workflow-testing-host-locked");
  Object.defineProperty(globalThis, key, { configurable: true, value: bridge });
  Object.defineProperty(globalThis, sleepKey, {
    configurable: true,
    value: (milliseconds: number | Date): Promise<void> => {
      requests.push([
        "sleep",
        milliseconds instanceof Date
          ? { until: milliseconds.toISOString() }
          : { seconds: milliseconds / 1000 },
      ]);
      return Promise.resolve();
    },
  });
  return {
    requests,
    get spent() {
      return budget.spent;
    },
    [Symbol.dispose]() {
      if (previous === undefined) Reflect.deleteProperty(globalThis, key);
      else Object.defineProperty(globalThis, key, previous);
      if (previousSleep === undefined)
        Reflect.deleteProperty(globalThis, sleepKey);
      else Object.defineProperty(globalThis, sleepKey, previousSleep);
    },
  };
}

function scenarioBridge(scenario: StepScenario) {
  const requests: ScenarioRequest[] = [];
  const decisions = [...(scenario.decisions ?? [])];
  const budget = { spent: 0 };
  const bridge: StepBridge = {
    ...scenarioEffects(scenario, { requests, budget }),
    ...scenarioCommandWaits(scenario, requests),
    ...scenarioRunWaits(scenario, requests),
    gate: (request) => {
      requests.push(["gate", request]);
      return Promise.resolve(
        scenario.gate ?? {
          kind: "unavailable",
          reason: "no-scenario-result",
        },
      );
    },
    waitForDecision: (request) => {
      requests.push(["waitForDecision", request]);
      const decision = decisions.shift();
      if (decision === undefined)
        return Promise.reject(new Error("no-scenario-result"));
      return Promise.resolve(decision);
    },
  };
  return { bridge, requests, budget };
}

function waitingAnswer(answer: RunWaitAnswer): answer is RunWaitPending {
  return answer.kind === "waiting";
}

interface WaitClock {
  readonly runId: string;
  readonly startedAt: number;
}

const unanswered: RunWaitOutcome = {
  kind: "unavailable",
  reason: "no-scenario-result",
  promotionId: null,
};

function waitClocks() {
  const clocks = new Map<string, number>();
  const key = (wait: WaitClock) => JSON.stringify([wait.runId, wait.startedAt]);
  return {
    opened: (runId: string): number => {
      let startedAt = 0;
      while (clocks.has(key({ runId, startedAt }))) startedAt += 1;
      return startedAt;
    },
    now: (wait: WaitClock): number => clocks.get(key(wait)) ?? wait.startedAt,
    advance: (wait: WaitClock, time: number): void => {
      clocks.set(key(wait), time);
    },
    end: (wait: WaitClock): void => {
      clocks.delete(key(wait));
    },
  };
}

function fakeWaiting(
  clocks: ReturnType<typeof waitClocks>,
  request: RunWaitCheck,
): Promise<RunWaitProgress> {
  const startedAt = request.startedAt ?? clocks.opened(request.runId);
  const wait = { runId: request.runId, startedAt };
  const deadline = startedAt + request.maximumWaitSeconds * 1000;
  const now = clocks.now(wait);
  if (now >= deadline) {
    clocks.end(wait);
    return Promise.reject(new Error("run-wait-timeout"));
  }
  const nextCheckAt = runWaitCheckAt({ startedAt, deadline, now });
  clocks.advance(wait, nextCheckAt);
  return Promise.resolve({ kind: "waiting", startedAt, deadline, nextCheckAt });
}

function scenarioRunWaits(
  scenario: StepScenario,
  requests: ScenarioRequest[],
): Pick<StepBridge, "checkRunWait"> {
  const waits = [...(scenario.waits ?? [])];
  const clocks = waitClocks();
  return {
    checkRunWait: (request) => {
      const startedAt = record(request)?.["startedAt"];
      if (startedAt === undefined) requests.push(["waitForRun", request]);
      const answer = waits.shift() ?? unanswered;
      if (waitingAnswer(answer)) return fakeWaiting(clocks, request);
      if (typeof startedAt === "number")
        clocks.end({ runId: request.runId, startedAt });
      return Promise.resolve({ kind: "completed", outcome: answer });
    },
  };
}

function scenarioCommandWaits(
  scenario: StepScenario,
  requests: ScenarioRequest[],
) {
  const waits = new Map(
    Object.entries(scenario.commandWaits ?? {}).map(([name, values]) => [
      name,
      [...values],
    ]),
  );
  return {
    openCommandWait: (
      request: CommandWaitRequest,
    ): Promise<CommandWaitProgress> => {
      requests.push(["waitForCommand", request]);
      if (!waits.get(request.name)?.length)
        return Promise.reject(new Error("no-scenario-result"));
      return Promise.resolve({
        kind: "pending",
        deadline: 0,
        nextCheckAt: 0,
      });
    },
    checkCommandWait: (request: {
      readonly name: string;
    }): Promise<CommandWaitProgress> => {
      const result = waits.get(request.name)?.shift();
      if (result === undefined)
        return Promise.reject(new Error("no-scenario-result"));
      return Promise.resolve(result);
    },
  };
}

function scenarioEffects(
  scenario: StepScenario,
  state: {
    readonly requests: ScenarioRequest[];
    readonly budget: { spent: number };
  },
): Pick<StepBridge, "effect" | "handoff" | "continueRun"> {
  const { requests, budget } = state;
  const effects = new Map(
    Object.entries(scenario.effects ?? {}).map(([key, values]) => [
      key,
      [...values],
    ]),
  );
  return {
    effect: (request) => {
      requests.push(["effect", request]);
      const refusal = spend(scenario, { budget, request });
      if (refusal !== undefined) return Promise.resolve(refusal);
      const result =
        scenario.effects === undefined
          ? scenario.turn
          : effects.get(request.capability + " " + request.method)?.shift();
      return Promise.resolve(
        result ?? { kind: "unavailable", reason: "no-scenario-result" },
      );
    },
    handoff: (request) => {
      requests.push(["handoff", request]);
      return chained({ scenario, budget, effects }, "handoff");
    },
    continueRun: (request) => {
      requests.push(["continueRun", request]);
      return chained({ scenario, budget, effects }, "continueRun");
    },
  };
}

const chainedRuns = { handoff: "target-run", continueRun: "continued-run" };

function chained(
  state: {
    readonly scenario: StepScenario;
    readonly budget: { spent: number };
    readonly effects: ReadonlyMap<string, ProtectedResult[]>;
  },
  name: keyof typeof chainedRuns,
): Promise<ProtectedResult> {
  const refusal = spend(state.scenario, {
    budget: state.budget,
    request: { capability: "handoff", units: 1 },
  });
  if (refusal !== undefined) return Promise.resolve(refusal);
  return Promise.resolve(
    state.effects.get(name)?.shift() ?? {
      kind: "completed",
      operationId: name,
      receipt: null,
      result: chainedRuns[name],
    },
  );
}

function spend(
  scenario: StepScenario,
  effect: {
    readonly budget: { spent: number };
    readonly request: EffectRequest;
  },
): ProtectedResult | undefined {
  const { budget, request } = effect;
  if (scenario.effectLimit === undefined) return undefined;
  const allowed = authorizeEffect(
    { capabilities: ["claude", "github", "command", "usebeads", "handoff"] },
    {
      budget: { limit: scenario.effectLimit, spent: budget.spent },
      request,
    },
  );
  if (allowed.kind === "rejected")
    return { kind: "refused", reason: allowed.reason };
  budget.spent = allowed.spent;
  return undefined;
}

function scenarioScript(scenario: WorkflowScenario): string {
  const workflow = scenario.workflow.startsWith("file:")
    ? scenario.workflow
    : pathToFileURL(resolve(scenario.workflow)).href;
  return `import { writeFile } from "node:fs/promises";
import { fakeStepBridge } from ${JSON.stringify(import.meta.url)};
import * as workflows from ${JSON.stringify(workflow)};
const given = ${JSON.stringify(scenario)};
const workflow = workflows[given.exportName];
if (typeof workflow !== "function") throw new Error("workflow-test-export-missing");
using bridge = fakeStepBridge(given);
const outcome = await workflow(given.input);
await writeFile(process.argv[2], JSON.stringify({ outcome, requests: bridge.requests,
  ...(given.effectLimit === undefined ? {} : { spent: bridge.spent }) }));`;
}

export async function runScenario(
  scenario: WorkflowScenario,
): Promise<ScenarioResult> {
  const temporary = await mkdtemp(join(tmpdir(), "cloving-scenario-"));
  try {
    const script = join(temporary, "scenario.mjs");
    const resultFile = join(temporary, "result.json");
    await writeFile(script, scenarioScript(scenario));
    await executeScenario(script, resultFile);
    const value: unknown = JSON.parse(await readFile(resultFile, "utf8"));
    if (!scenarioResult(value))
      throw new Error("invalid-workflow-scenario-result");
    return value;
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

function executeScenario(script: string, resultFile: string): Promise<void> {
  return new Promise((settle, reject) => {
    const child = spawn(
      process.execPath,
      [
        "--experimental-strip-types",
        "--import",
        workflowTestLoader(),
        script,
        resultFile,
      ],
      {
        env: { ...process.env, NODE_TEST_CONTEXT: undefined },
        stdio: ["ignore", "ignore", "pipe"],
      },
    );
    let diagnostics = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (text: string) => {
      diagnostics = (diagnostics + text).slice(-65536);
    });
    child.once("error", reject);
    child.once("close", (code, signal) => {
      if (code === 0) settle();
      else
        reject(
          new Error(
            `workflow-scenario-failed: ${String(code ?? signal)}\n${diagnostics}`,
          ),
        );
    });
  });
}
