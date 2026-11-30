import { usageOf, priceOf, resumeReasonField } from "../worker-usage.ts";
import { piAccountingOf } from "../pi-usage.ts";
import { recordedLaunch } from "../turn-launch.ts";
import type { TurnEnd } from "./claude-turn.ts";
import {
  located,
  readRecord,
  writeRecord,
  interrupted,
  replied,
  type Located,
  reportOf,
  type WorkerReport,
} from "./operation-journal.ts";
import type { WorkTree } from "./work-tree.ts";
import { piSessionHarness, turnHarness } from "../harness-defaults.ts";
import { selectedProfile, type WorkerProfiles } from "./worker-profile.ts";
import { recordedProcessDirectory } from "./worktree-processes.ts";
import { nativePiTurn, piRpcCommand } from "./pi-session.ts";
import { reservedPiRpcNotes } from "./pi-rpc-channel.ts";
import { piResumeSession } from "./pi-resume.ts";
import type { PiSession } from "./pi-session.ts";
import { resumeWorktree } from "./resume-worktree.ts";
import type {
  AdapterOutcome,
  DeliveryIntent,
  ProtectedIntent,
} from "../broker/actor/delivery-intents.ts";

export interface TurnResume {
  readonly startedAt: string;
  readonly turnStartCommit: string | null;
  readonly sessionId: string;
  readonly piSession?: PiSession;
  readonly ends: readonly TurnEnd[];
  readonly steerNotes: readonly string[];
}

export const resumePrompt =
  "This turn stopped because the Cloving daemon restarted. Continue the task from the point where it stopped. Run again each command or subagent that did not end. End with the result line that the task asks for.";

export function turnIntent(intent: DeliveryIntent): intent is ProtectedIntent {
  return (
    intent.capability === "claude" &&
    intent.method !== "run-turn:analyze-chats" &&
    (intent.method === "run-turn" ||
      /^run-turn:[A-Za-z0-9_-]{1,119}$/.test(intent.method ?? "")) &&
    intent.target !== undefined &&
    intent.payload !== undefined &&
    intent.leaseGeneration !== undefined
  );
}

export function resumableHarness(harness: unknown): boolean {
  return harness === "claude" || harness === "codex";
}

export function resumedCommand(request: {
  readonly worker: string | undefined;
  readonly command: readonly string[];
  readonly sessionId: string;
}): readonly string[] | undefined {
  const { worker = "claude", command, sessionId } = request;
  if (worker === "codex") return codexResume(command, sessionId);
  if (worker !== "claude") return undefined;
  const separator = command.indexOf("--");
  const boundary = separator < 0 ? command.length : separator;
  return [
    ...command.slice(0, boundary),
    "--resume",
    sessionId,
    ...command.slice(boundary),
  ];
}

function codexResume(
  command: readonly string[],
  sessionId: string,
): readonly string[] | undefined {
  const exec = command.indexOf("exec");
  if (exec < 0) return undefined;
  return [
    ...command.slice(0, exec + 1),
    "resume",
    sessionId,
    ...command.slice(exec + 1),
  ];
}

export function recordedField(value: unknown, name: string): unknown {
  if (typeof value !== "object" || value === null) return undefined;
  return Reflect.get(value, name);
}

export function recordedTexts(value: unknown, name: string): readonly string[] {
  const texts = recordedField(value, name);
  if (!Array.isArray(texts)) return [];
  return texts.filter((text): text is string => typeof text === "string");
}

export function processAlive(processId: unknown): boolean {
  if (typeof processId !== "number") return false;
  try {
    process.kill(processId, 0);
    return true;
  } catch (error) {
    return recordedField(error, "code") === "EPERM";
  }
}

export function stopRecoveryPlan(request: {
  readonly started: unknown;
  readonly key: string;
}): "reconcile" | AdapterOutcome | undefined {
  const { started, key } = request;
  const harness = recordedField(started, "harness");
  if (
    !resumableHarness(harness) &&
    recordedLaunch(recordedField(started, "launch")) === undefined
  )
    return nativePiTurn(started)
      ? { kind: "unknown", evidence: `pi-prior-result-uncertain:${key}` }
      : "reconcile";
  return processAlive(recordedField(started, "processId"))
    ? { kind: "unknown", evidence: `claude-turn:${key}` }
    : undefined;
}

export async function uncertainProcess(started: unknown): Promise<boolean> {
  const processId = recordedField(started, "processId");
  if (typeof processId !== "number" || !processAlive(processId)) return false;
  return (
    !resumableHarness(recordedField(started, "harness")) ||
    (await recordedProcessDirectory(processId)) === undefined
  );
}

export function recordedTree(started: unknown): WorkTree | undefined {
  const path = recordedField(started, "worktree");
  const branch = recordedField(started, "branch");
  const startCommit = recordedField(started, "startCommit");
  return typeof path === "string" &&
    typeof branch === "string" &&
    typeof startCommit === "string"
    ? { path, branch, startCommit }
    : undefined;
}

export async function resumePlan(
  settings: WorkerProfiles & { readonly stopMilliseconds?: number },
  request: {
    readonly folder: string;
    readonly started: unknown;
    readonly intent: ProtectedIntent;
    readonly signal: AbortSignal;
  },
) {
  const { folder, started, intent, signal } = request;
  const tree = recordedTree(started);
  if (tree === undefined) return "claude-turn-interrupted";
  const piSession = await piResumeSession(request);
  if (typeof piSession === "string") return piSession;
  const locked = await resumeWorktree({
    ...settings,
    directory: tree.path,
    folder,
    signal,
  });
  if (locked !== null) return locked.reason;
  const resume = await readResume(folder, started);
  if (resume === undefined) return "claude-turn-interrupted";
  const profile = await selectedProfile(settings, intent);
  if (typeof profile === "string") return "claude-turn-interrupted";
  const harness = turnHarness(settings, profile);
  const refusal = resumeFailure(harness, {
    started,
    sessionId: resume.sessionId,
  });
  if (refusal !== undefined) return refusal;
  return {
    resume: { ...resume, ...(piSession === undefined ? {} : { piSession }) },
    tree,
    profile,
    harness,
  };
}

function resumeFailure(
  harness: ReturnType<typeof turnHarness>,
  request: { readonly started: unknown; readonly sessionId: string },
): string | undefined {
  if (recordedField(request.started, "harness") !== harness.worker)
    return "claude-turn-interrupted";
  if (harness.worker === "pi")
    return harness.output === "text" ||
      piRpcCommand(harness.command) === undefined
      ? "pi-native-resume-unsupported"
      : undefined;
  return resumedCommand({ ...harness, sessionId: request.sessionId }) ===
    undefined
    ? "claude-turn-interrupted"
    : undefined;
}

export function priorEnd(record: unknown): TurnEnd {
  const field = (name: string): unknown => recordedField(record, name);
  const sessionId = field("sessionId");
  const model = field("model");
  const retryKind = field("retryKind");
  const piAccounting = piAccountingOf(field("piAccounting"));
  return {
    ...(retryKind === "capacity" ||
    retryKind === "network" ||
    retryKind === null
      ? { retryKind }
      : {}),
    ...resumeReasonField(field("resumedAfter")),
    exitCode: null,
    result: {
      sessionId: typeof sessionId === "string" ? sessionId : null,
      model: typeof model === "string" ? model : null,
      text: "",
      failed: true,
      ...(piSessionHarness(field("harness"))
        ? {
            ...(piAccounting === undefined ? {} : { piAccounting }),
            pricingModel:
              typeof field("pricingModel") === "string"
                ? String(field("pricingModel"))
                : null,
          }
        : {}),
      costUsd: recordedSessionCost(record),
      turns: typeof field("turns") === "number" ? Number(field("turns")) : null,
      usage: usageOf(field("usage")),
    },
  };
}

function recordedSessionCost(record: unknown): number | null {
  const fields = typeof record === "object" && record !== null ? record : {};
  const name = Object.hasOwn(fields, "sessionCostUsd")
    ? "sessionCostUsd"
    : "costUsd";
  return priceOf(Reflect.get(fields, name));
}

function unlaunched(started: unknown): boolean {
  return (
    recordedField(started, "phase") === "starting" &&
    recordedField(started, "resumedAfter") === "steer"
  );
}

function resumeHeader(started: unknown) {
  if (recordedField(started, "phase") === "waiting") return undefined;
  const attempt = recordedField(started, "attempt");
  const startedAt = recordedField(started, "startedAt");
  const head = recordedField(started, "turnStartCommit");
  if (
    typeof attempt !== "number" ||
    !Number.isSafeInteger(attempt) ||
    attempt < 1 ||
    attempt > 8 ||
    typeof startedAt !== "string"
  )
    return undefined;
  return {
    attempt: unlaunched(started) ? attempt - 1 : attempt,
    startedAt,
    turnStartCommit: typeof head === "string" ? head : null,
  };
}

function recordedSession(records: readonly unknown[]): unknown {
  const last = records.at(-1);
  const sessionId = recordedField(last, "sessionId");
  if (sessionId !== null || recordedField(last, "resumedAfter") === undefined)
    return sessionId;
  return recordedSession(records.slice(0, -1));
}

export async function readResume(
  folder: string,
  started: unknown,
): Promise<TurnResume | undefined> {
  const header = resumeHeader(started);
  if (header === undefined) return undefined;
  const records: unknown[] = [];
  for (let number = 1; number <= header.attempt; number += 1)
    records.push(await readRecord(folder, `attempt-${String(number)}.json`));
  const sessionId = recordedSession(records);
  if (
    typeof sessionId !== "string" ||
    sessionId === "" ||
    records.filter(
      (record) => recordedField(record, "resumedAfter") === "daemon-restart",
    ).length >= 2
  )
    return undefined;
  return {
    sessionId,
    ends: records.map(priorEnd),
    startedAt: header.startedAt,
    turnStartCommit: header.turnStartCommit,
    steerNotes: [
      ...new Set([
        ...recordedTexts(started, "steerNotes"),
        ...(await reservedPiRpcNotes(started, folder)),
      ]),
    ],
  };
}

export async function recordedHarness(
  journal: string,
  operationId: string,
): Promise<string | undefined> {
  const { folder } = located(journal, operationId);
  const started = await readRecord(folder, "started.json").catch(
    () => undefined,
  );
  const harness = recordedField(started, "harness");
  return typeof harness === "string" ? harness : undefined;
}

export async function interruptedReply(
  place: Located,
  reason: string,
): Promise<AdapterOutcome> {
  const ending = interrupted(reason);
  await writeRecord(place.folder, { name: "result.json", value: ending });
  return replied({ receipt: place.key, worker: "claude" }, ending);
}

export async function recoverTurn(
  operation: {
    readonly intent: ProtectedIntent;
    readonly journal: string;
    readonly report: (report: WorkerReport) => Promise<unknown>;
    readonly signal: AbortSignal;
  },
  reconcile: () => Promise<AdapterOutcome>,
): Promise<void> {
  const { intent, journal, report } = operation;
  const result = await reconcile();
  if (operation.signal.aborted) return;
  if (
    result.kind === "completed" ||
    result.kind === "failed" ||
    result.kind === "stopped"
  )
    await report(
      reportOf(
        {
          intent,
          worker: "claude",
          commandId: `claude-turn:${located(journal, intent.operationId).key}`,
        },
        {
          ...result,
          outcome: result.kind,
          endedAt: new Date().toISOString(),
        },
      ),
    );
}
