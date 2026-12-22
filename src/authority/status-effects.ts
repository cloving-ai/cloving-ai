import { operationPhase } from "../operation-identity.ts";
import type { TranscriptEntry } from "../turn-transcript.ts";
import {
  assessed,
  type Assessment,
  type EffectSummary,
  type StatusInput,
} from "./status-input.ts";

export interface EffectView {
  readonly operationId: string;
  readonly state: string;
  readonly reason: string | null;
  readonly leaseGeneration: number | null;
  readonly attempts: number;
  readonly limit: number;
}

export interface Recovery {
  readonly attempts: number;
  readonly limit: number | null;
}

const blocked = assessed("uncertain-effect", {
  code: "effect-blocked",
  nextAction: "inspect-effect",
  humanInputCanHelp: true,
});

const recovering = assessed("uncertain-effect", {
  code: "effect-recovering",
  nextAction: "reconcile-effect",
  humanInputCanHelp: false,
});

export function uncertainEffect(
  effects: readonly EffectSummary[],
): Assessment | undefined {
  const statuses = effects.map((effect) => effect.status);
  if (statuses.includes("blocked")) return blocked;
  return statuses.includes("recovering") ? recovering : undefined;
}

const leaseCauses = ["ready", "resource"];

export function leaseWait(
  effects: readonly EffectSummary[],
): Assessment | undefined {
  const waiting = effects.find(
    (effect) =>
      effect.status === "waiting" && leaseCauses.includes(effect.reason ?? ""),
  );
  if (waiting === undefined) return undefined;
  return assessed("waiting-for-lease", {
    code: "waiting-for-lease",
    detail: `The next effect waits for a free effect lease since ${waiting.waitingSince ?? "an unknown time"}.`,
    nextAction: null,
    humanInputCanHelp: false,
  });
}

function shownReason(effect: EffectSummary): string | null {
  const ready = effect.status === "waiting" && effect.reason === "ready";
  return ready ? "capacity" : effect.reason;
}

export function effectViews(
  effects: readonly EffectSummary[],
): readonly EffectView[] {
  return effects.map((effect) => ({
    operationId: effect.operationId,
    state: effect.status,
    reason: shownReason(effect),
    leaseGeneration: effect.leaseGeneration,
    attempts: effect.attempts,
    limit: effect.limit,
  }));
}

const uncertainStatuses = ["recovering", "blocked"];

export function effectRecovery(
  effects: readonly EffectSummary[],
): Recovery | undefined {
  const [largest] = effects
    .filter((effect) => uncertainStatuses.includes(effect.status))
    .sort((left, right) => right.attempts - left.attempts);
  if (largest === undefined) return undefined;
  return { attempts: largest.attempts, limit: largest.limit };
}

export function effectEvidence(
  sequences: readonly number[],
): readonly string[] {
  return sequences.map((sequence) => `event:${String(sequence)}`);
}

export interface WaitingOn {
  readonly code: string;
  readonly what: string;
  readonly lastEvent: string | null;
  readonly lastEventAt: string | null;
  readonly deadline: string | null;
  readonly workerActive?: true;
}

export interface InFlightTool {
  readonly tool: string;
  readonly argument: string;
}

const installs =
  /^(?:npm (?:ci|install)|pnpm (?:i|install)|yarn install|bun install|bundle install)(?:\s|$)/u;
const checks =
  /^(?:npm|pnpm|yarn|bun) (?:test|run (?:test|check(?::[a-z-]+)?))(?:\s|$)/u;
const effectNames: Readonly<Record<string, string>> = {
  demo: "the demo wait",
  merge: "the merge wait",
  review: "the review wait",
  verify: "the check wait",
  "pull-request": "the pull request wait",
};
const argumentLimit = 120;

export function inFlightTool(
  entries: readonly TranscriptEntry[],
  attempt: number | null = entries.at(-1)?.attempt ?? null,
): InFlightTool | null {
  const current = entries.filter(
    (entry) => attempt === null || entry.attempt === attempt,
  );
  const answered = new Set(
    current.flatMap((entry) =>
      entry.kind === "tool-result" && entry.callId !== null
        ? [entry.callId]
        : [],
    ),
  );
  const call = current.findLast(
    (entry) =>
      entry.kind === "tool-call" &&
      entry.removed !== true &&
      entry.callId !== null &&
      !answered.has(entry.callId),
  );
  if (call === undefined || call.tool === null) return null;
  return { tool: call.tool, argument: argumentLine(call) };
}

function argumentLine(entry: TranscriptEntry): string {
  const prefix = `${entry.tool ?? ""}: `;
  const summary = entry.summary.startsWith(prefix)
    ? entry.summary.slice(prefix.length)
    : entry.summary;
  const [line = ""] = summary.split("\n");
  return line.length > argumentLimit
    ? `${line.slice(0, argumentLimit)}…`
    : line;
}

export function waitingOn(input: StatusInput): WaitingOn | null {
  if (input.run.status === "waiting_gate") return gateWait(input);
  if (input.run.status !== "running") return null;
  const wait =
    commandWait(input) ??
    effectWait(input) ??
    noticeWait(input) ??
    workerWait(input);
  if (wait === null || !input.silent || input.workerActivity?.active !== true)
    return wait;
  return { ...wait, workerActive: true };
}

export function waitingSentence(wait: WaitingOn): string {
  let lead = `Waiting on ${wait.what}.`;
  if (wait.workerActive === true) {
    lead =
      wait.code === "worker-turn"
        ? "The worker turn is in progress."
        : `The worker is active with ${wait.what}.`;
  }
  const event =
    wait.lastEvent === null
      ? ""
      : ` Last event: ${wait.lastEvent}${wait.lastEventAt === null ? "" : ` at ${wait.lastEventAt}`}.`;
  const deadline = wait.deadline === null ? "" : ` Deadline: ${wait.deadline}.`;
  return `${lead}${event}${deadline}`;
}

export function waitingDetail(wait: WaitingOn): string {
  return waitingSentence(wait);
}

export function workingAssessment(
  input: StatusInput,
  detail: string | undefined,
): Assessment {
  const silent = input.silent
    ? { code: "no-recent-observation", nextAction: "reconcile-worker" as const }
    : {
        code: input.details?.observation?.reason ?? "in-progress",
        nextAction: null,
      };
  return assessed("working", {
    ...silent,
    humanInputCanHelp: false,
    ...(detail === undefined ? {} : { detail }),
  });
}

function commandWait(input: StatusInput): WaitingOn | null {
  const wait = input.commandWaits.find((item) => item.state === "waiting");
  if (wait === undefined) return null;
  return {
    code: "command-wait",
    what: `the declared command wait ${wait.name} (${wait.command})`,
    lastEvent: `command wait ${wait.name} started`,
    lastEventAt: wait.startedAt,
    deadline: wait.deadline,
  };
}

function effectWait(input: StatusInput): WaitingOn | null {
  const effect =
    input.effects.findLast((item) => item.status === "waiting") ??
    input.effects.findLast(namedEffect);
  if (effect === undefined) return null;
  const phase = operationPhase(effect.operationId) ?? "";
  const lease = leaseEffect(effect, phase);
  const named = lease
    ? "a free effect lease"
    : (effectNames[phase] ?? "an operation wait");
  const subject = operationKey(effect.operationId);
  return {
    code: lease ? "lease-wait" : `${phase}-wait`,
    what: subject === null ? named : `${named} (${subject})`,
    lastEvent: effectLastEvent(effect, phase),
    lastEventAt: effect.waitingSince,
    deadline: null,
  };
}

function leaseEffect(effect: EffectSummary, phase: string): boolean {
  if (phase === "" || !Object.hasOwn(effectNames, phase)) return true;
  if (effect.status !== "waiting") return false;
  return effect.reason === null || leaseCauses.includes(effect.reason);
}

function effectLastEvent(effect: EffectSummary, phase: string): string {
  return leaseEffect(effect, phase)
    ? `effect waiting: ${effect.reason ?? "unknown"}`
    : `the ${phase} effect is in flight`;
}

function namedEffect(effect: EffectSummary): boolean {
  if (effect.status !== "running") return false;
  const phase = operationPhase(effect.operationId);
  return phase !== null && Object.hasOwn(effectNames, phase);
}

function operationKey(operationId: string): string | null {
  try {
    const list: unknown = JSON.parse(operationId);
    if (!Array.isArray(list)) return null;
    const key = (list as readonly unknown[])[6];
    return typeof key === "string" ? key : null;
  } catch {
    return null;
  }
}

function noticeWait(input: StatusInput): WaitingOn | null {
  const observation = input.details?.observation ?? null;
  if (observation === null) return null;
  if (observation.condition === "waiting-run")
    return {
      code: "run-wait",
      what: `the run wait (${observation.evidence ?? "unknown run"})`,
      lastEvent: observation.reason,
      lastEventAt: observation.recordedAt,
      deadline: observation.retryAt,
    };
  if (observation.reason === "github-merge-queued")
    return {
      code: "merge-wait",
      what:
        observation.evidence === null
          ? "the merge queue"
          : `the merge queue (${observation.evidence})`,
      lastEvent: observation.reason,
      lastEventAt: observation.recordedAt,
      deadline: observation.retryAt,
    };
  return null;
}

function workerWait(input: StatusInput): WaitingOn | null {
  const activity = input.workerActivity;
  if (activity === undefined || activity === null) return null;
  const { tool } = activity;
  if (tool !== null && activity.argument !== null)
    return {
      code: tool === "Bash" ? toolCode(activity.argument) : "worker-tool",
      what:
        tool === "Bash"
          ? toolWhat(activity.argument)
          : `a worker tool call (${tool}: ${activity.argument})`,
      lastEvent: `worker tool call ${tool}: ${activity.argument}`,
      lastEventAt: activity.changedAt,
      deadline: null,
    };
  return {
    code: "worker-turn",
    what: "the worker turn in progress",
    lastEvent: "worker turn started",
    lastEventAt: activity.startedAt,
    deadline: null,
  };
}

function toolCode(argument: string): string {
  if (installs.test(argument)) return "dependency-install";
  if (checks.test(argument)) return "test-or-check";
  return "command";
}

function toolWhat(argument: string): string {
  const code = toolCode(argument);
  if (code === "dependency-install")
    return `a dependency install (${argument})`;
  if (code === "test-or-check") return `a test or check (${argument})`;
  return `a command (${argument})`;
}

function gateChoice(gate: StatusInput["gates"][number]): {
  readonly code: string;
  readonly what: string;
} {
  const names = {
    question: {
      code: "design-question",
      base: "an answer to a design question",
    },
    approval: { code: "policy-approval", base: "an approval decision" },
    untyped: { code: "gate-open", base: "an open gate" },
  } as const;
  const name = names[gate.kind];
  return {
    code: name.code,
    what: gate.subject === null ? name.base : `${name.base}: ${gate.subject}`,
  };
}

function gateWait(input: StatusInput): WaitingOn | null {
  const pending = input.gates.filter((gate) => gate.outcome === null);
  const gate =
    pending.find((item) => item.kind === "question") ??
    pending.find((item) => item.kind === "approval") ??
    pending.at(0);
  if (gate === undefined) return null;
  const observation = input.details?.observation ?? null;
  const choice = gateChoice(gate);
  return {
    code: choice.code,
    what: choice.what,
    lastEvent: observation?.reason ?? "gate-open",
    lastEventAt: observation?.recordedAt ?? null,
    deadline: gate.expiresAt,
  };
}
