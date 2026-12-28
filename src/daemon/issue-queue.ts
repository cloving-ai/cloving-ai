import { admission } from "./queue-submission.ts";
import { queueFeed } from "./queue-feed.ts";
import type { QueueSource } from "../queue-settings.ts";
import {
  queueStatus,
  runStatus,
  trackedRuns,
  spendNotice,
} from "./queue-status.ts";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { record, type Fields } from "../protocol.ts";
import { runIdentity } from "../service/submission-handler.ts";
import { queueFailureLimit, type QueuePort } from "../queue-state.ts";
import { readyRefreshes } from "./ticket-source.ts";
import { atGap, workInProgress } from "../work-gap.ts";
import { daemonWorkReads } from "../cli/work-reads.ts";
import { restartHold, startedQueue } from "./restart-marks.ts";
import { queueJournal, type QueueJournal } from "./queue-journal.ts";
import { updateHold } from "./queue-update-hold.ts";
import { clearContinuedFailures, handedOff } from "./queue-continuations.ts";
import { roomGate, type RoomGate } from "./queue-room-gate.ts";
import { holdRecord, type HoldRecord } from "./queue-holds.ts";
import { waitingRuns } from "./working-runs.ts";
import { hostSignals } from "./host-signals.ts";
import type { HostSignals, QueueLimits } from "../queue-room.ts";
import type { Permit } from "../cli/workspace-permit.ts";
import {
  queueControlPort,
  queueStopped,
  type QueueRuntime,
} from "./queue-control.ts";

export interface QueueSettings {
  readonly feed?: boolean;
  readonly runEnded?: () => Promise<void>;
  readonly directory: string;
  readonly runtimeDirectory: string;
  readonly repository: string;
  readonly queueDirectory?: string;
  readonly intervalMilliseconds: number;
  readonly intervalSource?: QueueSource;
  readonly limits?: () => QueueLimits;
  readonly writeLanes?: (lanes: number) => Promise<void>;
  readonly resetQueue?: boolean;
  readonly resumeQueue?: boolean;
  readonly readyCommand?: readonly string[];
  readonly workflowId: string;
  readonly signals?: () => Promise<HostSignals>;
  readonly permit?: () => Promise<Permit>;
}

function limitsOf(settings: QueueSettings): QueueLimits {
  return settings.limits?.() ?? { lanes: 1, workingLanes: 1 };
}

function terminal(run: Fields): boolean {
  return ["completed", "failed", "cancelled"].includes(String(run["state"]));
}

async function recover(
  settings: QueueSettings,
  pending: QueueJournal,
): Promise<void> {
  for (const commandId of pending.commands) {
    if (await runStatus(settings.runtimeDirectory, commandId)) continue;
    pending.commands.delete(commandId);
    await pending.save();
  }
}

function limited(pending: QueueJournal): boolean {
  return pending.failures.length >= queueFailureLimit;
}

function stopNotice(): (pending: QueueJournal) => boolean {
  let noticed = false;
  return (pending) => {
    const stopped = limited(pending);
    if (stopped && !noticed)
      process.stderr.write(
        `Queue stopped: 3 runs in a row ended without handoff: ${pending.failures.join(", ")}\n`,
      );
    noticed = stopped;
    return stopped;
  };
}

async function retired(
  pending: QueueJournal,
  ending: { readonly commandId: string; readonly run: Fields },
): Promise<void> {
  const { commandId, run } = ending;
  pending.commands.delete(commandId);
  if (handedOff(run)) pending.failures.length = 0;
  else pending.failures.push(runIdentity(commandId));
  await pending.save();
  if (handedOff(run) || limited(pending)) return;
  const outcome = record(run["outcome"]);
  process.stderr.write(
    `Queue run ended ${String(outcome?.["kind"] ?? run["state"])}${outcome?.["issueUpdate"] === "failed" ? "; issueUpdate: failed" : ""}: ${runIdentity(commandId)}; continuing\n`,
  );
}

async function completed(
  settings: QueueSettings,
  pending: QueueJournal,
): Promise<number> {
  let pendingRuns = 0;
  const endings: { readonly commandId: string; readonly run: Fields }[] = [];
  const tracked = [...pending.commands].filter(
    (commandId) => commandId !== pending.retryCommandId,
  );
  for (const { commandId, run } of await trackedRuns(
    settings.runtimeDirectory,
    tracked,
  )) {
    if (terminal(run)) endings.push({ commandId, run });
    else pendingRuns += 1;
  }
  endings.sort(
    (first, second) =>
      Number(
        first.run["terminalSequence"] ?? first.run["latestSequence"] ?? 0,
      ) -
      Number(
        second.run["terminalSequence"] ?? second.run["latestSequence"] ?? 0,
      ),
  );
  for (const ending of endings)
    if (!limited(pending)) {
      await retired(pending, ending);
      await settings.runEnded?.();
    }
  return pendingRuns;
}

async function drained(
  settings: QueueSettings,
  pending: QueueJournal,
): Promise<void> {
  const { drain } = pending;
  if (drain === undefined || drain.drainedAt !== null) return;
  if (
    drain.scope !== "workflow" &&
    !atGap(await workInProgress(daemonWorkReads(settings)))
  )
    return;
  if (drain.scope === "workflow" && (await queueStatus(settings)).busy > 0)
    return;
  if (pending.drain !== drain) return;
  pending.drain = { ...drain, drainedAt: Date.now() };
  await pending.save();
  process.stderr.write("Queue drained\n");
}

interface CycleChecks {
  readonly pending: QueueJournal;
  readonly stop: (pending: QueueJournal) => boolean;
  readonly notice: (status: { readonly holding: boolean }) => boolean;
  readonly update: (activeRuns?: number) => Promise<boolean>;
  readonly room: RoomGate;
}

async function admissible(
  settings: QueueSettings,
  checks: CycleChecks,
): Promise<boolean> {
  const { pending, stop } = checks;
  await clearContinuedFailures(settings.runtimeDirectory, pending);
  const pendingRuns = stop(pending) ? 0 : await completed(settings, pending);
  if (stop(pending) && pending.drain === undefined) return checks.room.clear();
  await drained(settings, pending);
  const status = await queueStatus(settings);
  if (stop(pending) || pending.drain !== undefined) return checks.room.clear();
  const spend = checks.notice(status);
  const updating = await checks.update(status.busy);
  const { lanes } = limitsOf(settings);
  const full =
    Math.max(pendingRuns, status.busy) >= lanes || status.busy < pendingRuns;
  return full || updating || spend
    ? checks.room.clear()
    : checks.room.open(status.busy);
}

async function cycle(
  settings: QueueSettings,
  run: {
    readonly signal: AbortSignal;
    readonly pending: QueueJournal;
    readonly room: RoomGate;
    readonly runtime: QueueRuntime;
    readonly feed?: Awaited<ReturnType<typeof queueFeed>>;
  },
): Promise<void> {
  const { signal, pending, room } = run;
  const selfUpdate = updateHold(settings.directory, pending);
  const restart = restartHold(settings.directory);
  const update = async (activeRuns = 0) => {
    const restarting = await restart();
    return (await selfUpdate(activeRuns)) || restarting;
  };
  const notice = spendNotice();
  const stop = stopNotice();
  const holding = async (activeRuns = 0) => {
    const updating = await update(activeRuns);
    const spend = notice(await queueStatus(settings));
    return updating || spend;
  };
  await recover(settings, pending);
  const stopped = (): boolean => signal.aborted;
  const checks = { pending, stop, notice, update, room };
  while (!stopped()) {
    run.runtime.nextCheckAt = new Date(
      Date.now() + settings.intervalMilliseconds,
    ).toISOString();
    await delay(settings.intervalMilliseconds, undefined, { signal }).catch(
      () => undefined,
    );
    if (stopped()) return;
    try {
      if (run.feed !== undefined) {
        await run.feed.next({
          pending,
          available: async () =>
            !stopped() && (await admissible(settings, checks)),
          release: room.release,
        });
        continue;
      }
      if (!(await admissible(settings, checks))) continue;
      if (stopped()) return;
      await admission(settings, { pending, holding, signal });
    } finally {
      room.release();
    }
  }
}

function queueRoom(
  settings: QueueSettings,
  parts: { readonly runtime: QueueRuntime; readonly holds: HoldRecord },
): RoomGate {
  return roomGate(
    {
      limits: () => limitsOf(settings),
      signals: settings.signals ?? hostSignals(),
      waiting: () => waitingRuns(settings),
      repositoryBusy: async () => (await queueStatus(settings)).repositoryBusy,
      repositoryWorking: async () => {
        const status = await queueStatus(settings);
        return status.repositoryWorking ?? status.repositoryBusy;
      },
      ...(settings.permit === undefined ? {} : { permit: settings.permit }),
    },
    async (hold) => {
      parts.runtime.hold = hold;
      await parts.holds.note(hold);
    },
  );
}

async function loadedQueue(settings: QueueSettings, runtime: QueueRuntime) {
  const directory = settings.queueDirectory ?? settings.directory;
  const pending = await queueJournal(directory);
  const holds = await holdRecord(directory);
  await startedQueue(settings, pending);
  await rm(join(directory, "queue-submission"), { force: true });
  runtime.pending = pending;
  runtime.holds = holds;
  return { pending, holds };
}

async function runningQueue(
  settings: QueueSettings,
  parts: Awaited<ReturnType<typeof loadedQueue>> & {
    readonly runtime: QueueRuntime;
  },
) {
  const { pending, holds, runtime } = parts;
  const feed =
    settings.feed === true
      ? await queueFeed(settings, (status) => {
          runtime.feed = status;
        })
      : undefined;
  return Promise.all([
    cycle(
      { ...settings, ...(feed === undefined ? {} : { runEnded: feed.reset }) },
      {
        signal: runtime.stopping.signal,
        runtime,
        pending,
        room: queueRoom(settings, { runtime, holds }),
        ...(feed === undefined ? {} : { feed }),
      },
    ).finally(holds.close),
    readyRefreshes(settings.readyCommand, {
      signal: runtime.stopping.signal,
      intervalMilliseconds: settings.intervalMilliseconds,
      repository: settings.repository,
      listed: (ready) => {
        runtime.ready = ready;
      },
    }),
  ]);
}

export function issueQueue(settings: QueueSettings): {
  readonly stop: () => Promise<void>;
  readonly port: QueuePort;
  readonly ready: Promise<void>;
} {
  const runtime: QueueRuntime = {
    pending: undefined,
    error: undefined,
    stopping: new AbortController(),
    limits: () => limitsOf(settings),
    ...(settings.writeLanes === undefined
      ? {}
      : { writeLanes: settings.writeLanes }),
    interval: {
      value: settings.intervalMilliseconds / 1000,
      source: settings.intervalSource ?? "default",
    },
  };
  const loaded = loadedQueue(settings, runtime);
  const running = loaded
    .then((parts) => runningQueue(settings, { ...parts, runtime }))
    .catch((error: unknown) => queueStopped(runtime, error));
  return {
    stop: async () => {
      runtime.stopping.abort();
      await running;
    },
    port: queueControlPort(runtime),
    ready: loaded.then(
      () => undefined,
      () => undefined,
    ),
  };
}
