import { internalFeedPrefix } from "../queue-feed.ts";
import { commandWaitDisplay } from "./command-waits.ts";
import {
  dismissalOf,
  scheduleMetadata,
  scheduledMetadata,
  metadataOf,
  outcomeOf,
  submittedInput,
  ticketMetadataPage,
  workflowMetadata,
  type LoopMarks,
} from "./run-metadata.ts";
import {
  chainPlace,
  linksOf,
  type ChainPlace,
  type RunLinks,
} from "../authority/handoff-chain.ts";
import { terminal } from "../authority/transitions.ts";
import { isFinal } from "../authority/operations.ts";
import { loginOf, type AgentLogin } from "../agent-login.ts";
import {
  loginRequired,
  runView,
  unresolvedEffects,
  type OperationSummary,
  type RunView,
  type StatusInput,
  type WorkerActivity,
} from "../authority/status.ts";
import { turnActivity } from "./transcript-handler.ts";
import type {
  OperationRecord,
  OperationView,
  StoredState,
} from "../broker/actor/authority.ts";
import type { Fields, Reply } from "../protocol.ts";
import {
  failed,
  invalidRequest,
  isIdentifier,
  result,
  threadPoolField,
  effectLeaseField,
  wholeNumber,
  type ServiceContext,
} from "./replies.ts";
import { reportFields, type WorkerTotals } from "../worker-usage.ts";
import { usageTotals } from "./worker-totals.ts";
import { turnRecordsOf } from "./run-notes.ts";
import { commandFields } from "./command-effects.ts";
import { decidedOf, feedbackOf } from "./decision-handler.ts";
import { queueOverview } from "./active-tickets.ts";
import { queueRunStatuses } from "./queue-runs.ts";
import { workflowFields } from "./workflow-reload.ts";
import { restartFields } from "./restart-handler.ts";
import { pinnedSpendLimit } from "./run-spend.ts";

interface ListPage {
  readonly after: string;
  readonly limit: number;
  readonly active: boolean;
}

interface Snapshot {
  readonly now: string;
  readonly links: Readonly<Record<string, RunLinks>>;
  readonly state: StoredState;
  readonly operations: readonly OperationRecord[];
  readonly sequences: Readonly<Record<string, number>>;
  readonly times: Readonly<Record<string, string>>;
  readonly workflowIds: Readonly<Record<string, string>>;
}

export async function snapshot(context: ServiceContext): Promise<Snapshot> {
  const { authority } = context;
  const state = await authority.state();
  const sequences = await authority.queries.sequences();
  return {
    now: context.clock(),
    links: await authority.queries.runLinks(),
    state,
    operations: await authority.operations(),
    sequences: sequences.runs,
    times: sequences.times,
    workflowIds: await authority.queries.workflowIds(),
  };
}

function silent(
  context: ServiceContext,
  signs: readonly (string | undefined)[],
): boolean {
  const times = signs
    .filter((sign) => sign !== undefined)
    .map((sign) => Date.parse(sign));
  if (times.length === 0) return false;
  const elapsed = Date.parse(context.clock()) - Math.max(...times);
  return elapsed > context.livenessMilliseconds;
}

async function workerActivity(
  context: ServiceContext,
  turn: OperationView | undefined,
): Promise<WorkerActivity | undefined> {
  const reads = context.turnTranscript;
  if (reads === undefined || turn === undefined || isFinal(turn))
    return undefined;
  const activity = await turnActivity(reads, {
    operationId: turn.operationId,
    open: true,
  });
  if (activity === undefined) return undefined;
  const latest = activity.changedAt ?? activity.startedAt;
  return {
    ...activity,
    active: latest !== null && !silent(context, [latest]),
  };
}

function summaries(
  snapshot: Snapshot,
  runId: string,
): readonly OperationSummary[] {
  return snapshot.operations
    .filter((operation) => operation.runId === runId)
    .map((operation) => ({
      operationId: operation.operationId,
      kind: operation.kind,
      releasedSequence: operation.releasedSequence,
      outcomes: operation.deliveries.map((delivery) => delivery.outcome),
    }));
}

async function effectInput(
  context: ServiceContext,
  runId: string,
): Promise<
  Pick<StatusInput, "budget" | "effects" | "effectEvidence"> & {
    readonly commandOperations: readonly OperationView[];
    readonly workerTurn: OperationView | undefined;
  }
> {
  const { effects } = context.authority;
  const budget = await effects.budget(runId);
  const stored = await effects.operations(runId);
  return {
    commandOperations: stored.filter(
      (operation) => operation.capability === "command",
    ),
    workerTurn: stored.findLast(
      (operation) => operation.capability === "claude",
    ),
    budget: budget ? { limit: budget.limit, spent: budget.spent } : null,
    effects: await Promise.all(
      stored.map(async (operation) => ({
        operationId: operation.operationId,
        status: operation.status,
        reason: operation.waitCause ?? operation.reason,
        leaseGeneration: operation.leaseGeneration,
        attempts: operation.attempts,
        limit: operation.recoveryLimit,
        waitingSince: operation.waitingSince,
        ...(await treeFailureDetail(context, operation)),
      })),
    ),
    effectEvidence: await effects.evidence(runId),
  };
}

async function treeFailureDetail(
  context: ServiceContext,
  operation: OperationView,
): Promise<{ readonly detail?: string }> {
  if (operation.reason !== "work-tree-not-available") return {};
  if (operation.result === null) return {};
  const text = await context.authority.queries.document(operation.result);
  return text === undefined ? {} : { detail: text };
}

type ShownRun = RunView &
  RunLinks & {
    readonly loop: LoopMarks;
    readonly commandOperations: readonly OperationView[];
    readonly input: Fields | null;
    readonly workflowId: string;
    readonly latestAt: string | null;
    readonly unresolvedEffects: readonly string[];
    readonly feedback: readonly Fields[];
    readonly chain: ChainPlace;
    readonly login?: AgentLogin;
  };

async function loginFailure(
  context: ServiceContext,
  run: { readonly status: string; readonly turn: OperationView | undefined },
): Promise<Partial<Pick<ShownRun, "reason" | "login">>> {
  const { turn } = run;
  if (run.status !== "failed" || turn?.result == null) return {};
  const report = reportFields(
    await context.authority.queries.document(turn.result),
  );
  const login = loginOf(report["login"]);
  return login === undefined ? {} : { reason: loginRequired, login };
}

export async function viewOf(
  context: ServiceContext,
  scope: { readonly snapshot: Snapshot; readonly runId: string },
): Promise<ShownRun | undefined> {
  const { state, sequences, times } = scope.snapshot;
  const run = isIdentifier(scope.runId) ? state.runs[scope.runId] : undefined;
  if (run === undefined) return undefined;
  const details = state.details[run.runId];
  const workflowId = scope.snapshot.workflowIds[run.runId] ?? run.workflow;
  const effects = await effectInput(context, run.runId);
  const activity = await workerActivity(context, effects.workerTurn);
  const input = {
    ...effects,
    commandWaits: await commandWaitDisplay({
      authority: context.authority,
      runId: run.runId,
      waits: state.commandWaits,
      now: scope.snapshot.now,
    }),
    closure:
      run.status === "cancelled"
        ? await context.authority.effects.closure(run.runId)
        : null,
    run,
    details,
    gates: Object.values(state.gates)
      .filter((gate) => gate.runId === run.runId)
      .sort((left, right) => left.openedSequence - right.openedSequence),
    operations: summaries(scope.snapshot, run.runId),
    latestSequence: sequences[run.runId] ?? 0,
    silent: silent(context, [
      details?.observation?.recordedAt,
      times[run.runId],
    ]),
    workerActivity: activity,
  };
  return {
    ...runView(input),
    ...(await loginFailure(context, {
      status: run.status,
      turn: effects.workerTurn,
    })),
    loop: await scheduledMetadata(context, { runId: run.runId, workflowId }),
    commandOperations: effects.commandOperations,
    ...linksOf({ runId: run.runId, ...scope.snapshot.links[run.runId] }),
    chain: chainPlace(scope.snapshot.links, run.runId),
    input: await submittedInput(context, details?.submission),
    workflowId,
    latestAt: times[run.runId] ?? null,
    unresolvedEffects: unresolvedEffects(input),
    feedback: await feedbackOf(context, { state, runId: run.runId }),
  };
}

function summary(view: ShownRun): Fields {
  return {
    runId: view.runId,
    ...view.loop,
    ...linksOf(view),
    input: view.input,
    workflowId: view.workflowId,
    state: view.state,
    condition: view.condition,
    awaitedRunId: view.awaitedRunId,
    revision: view.revision,
    latestSequence: view.latestSequence,
    latestAt: view.latestAt,
    pendingDecisions: view.pendingDecisions,
    commandWaits: view.commandWaits,
    nextAction: view.nextAction,
    nextActionAt: view.nextActionAt,
    ...(view.login === undefined ? {} : { login: view.login }),
    ...(view.waitingOn === undefined ? {} : { waitingOn: view.waitingOn }),
  };
}

function full(view: ShownRun & WorkerTotals): Fields {
  return {
    ...summary(view),
    reason: view.reason,
    evidence: view.evidence,
    lastConfirmedObservation: view.lastConfirmedObservation,
    recovery: view.recovery,
    claudeCostUsd: view.claudeCostUsd,
    ...(view.continuedCostUsd === undefined
      ? {}
      : { continuedCostUsd: view.continuedCostUsd }),
    estimatedCostUsd: view.estimatedCostUsd,
    usage: view.usage,
    workerTurns: view.workerTurns,
    budget: view.budget,
    chain: view.chain,
    effects: view.effects,
    humanInputCanHelp: view.humanInputCanHelp,
    feedback: view.feedback,
  };
}

async function listed(
  context: ServiceContext,
  page: ListPage & { readonly snapshot: Snapshot },
): Promise<Reply> {
  const identifiers = Object.entries(page.snapshot.state.runs)
    .filter(
      ([runId]) =>
        !(page.snapshot.workflowIds[runId] ?? "").startsWith(
          internalFeedPrefix,
        ),
    )
    .filter(([, run]) => !page.active || !terminal.includes(run.status))
    .map(([runId]) => runId)
    .sort()
    .filter((runId) => runId > page.after);
  const shown = identifiers.slice(0, page.limit);
  const views = [];
  for (const runId of shown)
    views.push(await viewOf(context, { snapshot: page.snapshot, runId }));
  const runs = views.filter((view) => view !== undefined).map(summary);
  return result("run-list", {
    ...(await restartFields(context)),
    ...(await queueOverview(context)),
    ...(await scheduleMetadata(context)),
    ...workflowFields(context),
    runs,
    next: identifiers.length > shown.length ? (shown.at(-1) ?? null) : null,
    worldReports: context.worldReports?.() ?? [],
    ...threadPoolField(context),
    ...effectLeaseField(context),
  });
}

function listParameters(parameters: Fields): ListPage | undefined {
  const after: unknown = parameters["after"] ?? "";
  const limit: unknown = parameters["limit"] ?? 50;
  const active: unknown = parameters["active"] ?? false;
  if (typeof after !== "string" || !wholeNumber(limit, 1) || limit > 500)
    return undefined;
  if (typeof active !== "boolean") return undefined;
  return { after, limit, active };
}

export async function status(
  context: ServiceContext,
  parameters: Fields,
): Promise<Reply> {
  if (parameters["metadata"] === "workflows")
    return workflowMetadata(context, parameters["runIds"]);
  if (parameters["runIds"] !== undefined)
    return queueRunStatuses(context, parameters["runIds"]);
  const { runId } = parameters;
  const page = listParameters(parameters);
  if (page === undefined)
    return invalidRequest("The status request is not valid.");
  if (parameters["metadata"] === "tickets")
    return ticketMetadataPage(context, page);
  const current = await snapshot(context);
  if (runId === undefined)
    return listed(context, { snapshot: current, ...page });
  const named = typeof runId === "string" ? runId : "";
  const view = await viewOf(context, { snapshot: current, runId: named });
  if (view === undefined)
    return failed("unknown-run", { detail: `No run has the ID ${named}.` });
  const totals = await usageTotals(context, view);
  return result("run-status", {
    run: {
      ...full({ ...view, ...totals }),
      spendLimitUsd: (await pinnedSpendLimit(context, view.runId)) ?? null,
      ...(await turnRecordsOf(context, { ...view, totals })),
      ...(await commandFields(context, view.commandOperations)),
      outcome: await outcomeOf(context, view),
      ...(await dismissalOf(context, view.runId)),
      decisions: await decidedOf(context, {
        state: current.state,
        runId: view.runId,
      }),
      ...(await metadataOf(context, {
        ...view,
        digest: current.state.details[view.runId]?.input,
      })),
    },
  });
}
