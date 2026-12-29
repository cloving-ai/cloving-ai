import {
  ticketStatus,
  type CycleOutcome,
  type ProtectedResult,
  type PullRequest,
  type TicketStatus,
} from "cloving/workflows";
import { protectedEffect } from "cloving/workflows/steps/protected-effect";
import {
  developTurn,
  type DevelopLessons,
  type DevelopTurnInput,
} from "./turn.ts";

export interface DevelopInput {
  readonly cycleId: string;
  readonly repository: string;
  readonly input:
    | {
        readonly ticket: { readonly id: string; readonly text: string };
      }
    | { readonly prompt: string };
}

export function ticketInput(input: DevelopInput): DevelopTask {
  if (!("ticket" in input.input)) throw new Error("ticket-input-required");
  const bead = ticketBead(input.input.ticket.text);
  const issue = ticketIssue(input.input.ticket.text);
  if (bead === null)
    return {
      cycleId: input.cycleId,
      repository: input.repository,
      ticket: input.input.ticket.text,
      issue,
    };
  return {
    cycleId: input.cycleId,
    repository: input.repository,
    ticket: input.input.ticket.text,
    issue,
    bead,
  };
}

export function promptInput(input: DevelopInput): DevelopTask {
  if (!("prompt" in input.input)) throw new Error("prompt-input-required");
  return {
    cycleId: input.cycleId,
    repository: input.repository,
    ticket: input.input.prompt,
    issue: null,
  };
}

export interface TicketBead {
  readonly tracker: string;
  readonly id: string;
}

export interface DevelopTask {
  readonly cycleId: string;
  readonly repository: string;
  readonly ticket: string;
  readonly issue: {
    readonly owner: string;
    readonly repository: string;
    readonly number: number;
  } | null;
  readonly bead?: TicketBead | null;
  readonly lessons?: DevelopLessons;
}

function ticketIssue(ticket: string) {
  const match = /^GitHub issue: ([\w.-]+)\/([\w.-]+)#(\d+)/m.exec(ticket);
  if (match === null) return null;
  return {
    owner: match[1] ?? "",
    repository: match[2] ?? "",
    number: Number(match[3]),
  };
}

const beadTrackerPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const beadIdPattern = /^[A-Za-z0-9._:-]{1,64}$/;

export function ticketBead(ticket: string): TicketBead | null {
  const match =
    /^(?:[^\r\n]+\r?\n(?:\r?\n)?)?UseBeads bead: ([A-Za-z0-9][A-Za-z0-9_-]{0,127})\/([A-Za-z0-9._:-]{1,64})(?:\r?\n|$)/.exec(
      ticket,
    );
  if (match === null) return null;
  const tracker = match[1] ?? "";
  const id = match[2] ?? "";
  if (!beadTrackerPattern.test(tracker) || !beadIdPattern.test(id)) return null;
  return { tracker, id };
}

export function beadOf(task: DevelopTask): TicketBead | null {
  if (task.bead !== undefined) return task.bead;
  return ticketBead(task.ticket);
}

export interface DevelopReport {
  readonly summary: string;
  readonly status: TicketStatus;
  readonly commit: string | null;
  readonly commits: readonly string[];
  readonly clean: boolean;
}

export interface DevelopState {
  readonly input: DevelopTask;
  readonly round: number;
  readonly feedback: DevelopFeedback | null;
}

export async function developReport(
  state: DevelopState,
): Promise<DevelopReport | CycleOutcome> {
  const first = await developTurn(turnRequest(state, "initial"));
  if (!interrupted(first)) return reportOf(first);
  const second = await developTurn(turnRequest(state, "continuation"));
  if (!interrupted(second)) return reportOf(second);
  return {
    kind: "blocked",
    cycleId: state.input.cycleId,
    reason: "turn-interrupted",
    evidenceId: "implement",
  };
}

function turnRequest(
  state: DevelopState,
  attempt: "initial" | "continuation",
): DevelopTurnInput {
  return {
    cycleId: state.input.cycleId,
    repository: state.input.repository,
    ticket: state.input.ticket,
    round: state.round,
    attempt,
    feedback: state.feedback,
    lessons: state.input.lessons ?? null,
  };
}

function interrupted(result: ProtectedResult): boolean {
  return (
    result.kind !== "completed" && result.reason === "claude-turn-interrupted"
  );
}

export function reportOf(result: ProtectedResult): DevelopReport {
  if (result.kind !== "completed")
    throw new Error(result.reason ?? result.kind);
  const value: unknown = JSON.parse(result.result ?? "null");
  if (
    typeof value !== "object" ||
    value === null ||
    !("summary" in value) ||
    typeof value.summary !== "string"
  )
    throw new Error("invalid-development-report");
  const snapshot = commitSnapshot(value);
  return {
    summary: value.summary,
    commit: snapshot.commit,
    commits: snapshot.commits,
    clean: snapshot.clean,
    status: ticketStatus(
      value.summary,
      "ticketStatus" in value ? value.ticketStatus : undefined,
    ),
  };
}

function commitSnapshot(value: object) {
  return {
    commit:
      "commit" in value && typeof value.commit === "string"
        ? value.commit
        : null,
    commits:
      "commits" in value && Array.isArray(value.commits)
        ? value.commits.filter(
            (entry): entry is string => typeof entry === "string",
          )
        : [],
    clean:
      "uncommitted" in value &&
      Array.isArray(value.uncommitted) &&
      value.uncommitted.length === 0,
  };
}

export interface RoundResult {
  readonly merged: boolean;
  readonly reason: string | null;
  readonly output: string;
  readonly findings?: number;
}

export interface DevelopFailure {
  readonly error: unknown;
}

export function endOf(state: {
  readonly outcome: CycleOutcome | null;
  readonly failure: DevelopFailure | null;
}): CycleOutcome {
  if (state.failure !== null) throw state.failure.error;
  if (state.outcome === null) throw new Error("development-round-limit");
  return state.outcome;
}

export interface DevelopFeedback {
  readonly reason: string;
  readonly output: string;
  readonly remaining: readonly string[];
  readonly limit?: number;
  readonly conflicts?: number;
  readonly pull?: PullRequest;
}

export const waitReasons = [
  "ci-pending",
  "check-not-configured",
  "merge-queue-removed",
  "merge-queue-timeout",
];

export function repair(input: {
  readonly cycleId: string;
  readonly round: number;
  readonly report: DevelopReport;
  readonly result: { readonly reason: string | null; readonly output: string };
  readonly limit?: number;
}): DevelopFeedback | CycleOutcome {
  const { cycleId, round, report, result } = input;
  const reason = result.reason ?? "merge-failed";
  const needsAnswer = reason === "review-changes" || reason === "not-approved";
  if (
    round >= (input.limit ?? 4) ||
    waitReasons.includes(reason) ||
    (needsAnswer && result.output.trim() === "")
  )
    return {
      kind: "blocked",
      cycleId,
      reason,
      evidenceId: reason === "review-changes" ? "review" : "merge",
    };
  return {
    reason,
    output: result.output,
    remaining: report.status.kind === "partial" ? report.status.remaining : [],
  };
}

export function blockedBead(task: DevelopTask, reason: string): CycleOutcome {
  return {
    kind: "blocked",
    cycleId: task.cycleId,
    reason,
    evidenceId: "bead",
  };
}

export function failedFinish(outcome: CycleOutcome): CycleOutcome {
  if (outcome.kind !== "handoff_requested") return outcome;
  if (outcome.ticketStatus === undefined)
    return {
      kind: outcome.kind,
      cycleId: outcome.cycleId,
      promotionId: outcome.promotionId,
      issueUpdate: "failed",
    };
  return {
    kind: outcome.kind,
    cycleId: outcome.cycleId,
    promotionId: outcome.promotionId,
    ticketStatus: outcome.ticketStatus,
    issueUpdate: "failed",
  };
}

export interface BeadFinishWork {
  readonly pending: "finish";
  readonly input: DevelopTask;
  readonly round: number;
  readonly report: DevelopReport;
  readonly pull: PullRequest;
  readonly outcome: CycleOutcome;
}

export interface BeadClosedWork {
  readonly pending: "closed";
  readonly input: DevelopTask;
  readonly round: number;
  readonly pull: PullRequest;
  readonly outcome: CycleOutcome;
}

export type BeadPending = BeadFinishWork | BeadClosedWork;
export type BeadRoundResult = CycleOutcome | DevelopFeedback | BeadPending;

export function recoveredFeedback(
  recovered: CycleOutcome | DevelopFeedback,
  pull: PullRequest,
): CycleOutcome | DevelopFeedback {
  if ("kind" in recovered) return recovered;
  return {
    reason: recovered.reason,
    output: recovered.output,
    remaining: recovered.remaining,
    limit: recovered.limit ?? 4,
    conflicts: recovered.conflicts ?? 0,
    pull,
  };
}

export interface RoundState {
  readonly outcome: CycleOutcome | null;
  readonly feedback: DevelopFeedback | null;
  readonly pending: BeadPending | null;
}

export type BeadStep = { readonly input: DevelopTask; readonly round: number };
export type BeadPull = BeadStep & { readonly pull: PullRequest };
export type BeadFinish = BeadPull & { readonly report: DevelopReport };
export type BeadRenew = BeadStep & { readonly key: string };

export function beforeMergeKey(retry: number): string {
  return retry === 0 ? "before-merge" : `before-merge:retry-${String(retry)}`;
}

export async function renewBead(
  request: BeadRenew,
): Promise<CycleOutcome | null> {
  const { input, round, key } = request;
  const bead = beadOf(input);
  if (bead === null) return null;
  const result = await protectedEffect({
    scope: { phase: "usebeads", operation: "renew", round, key },
    capability: "usebeads",
    method: "renew",
    target: bead.id,
    units: 1,
    payload: "{}",
  });
  return beadFailed(result) ? blockedBead(input, "bead-lease-lost") : null;
}
export type BeadRelease = {
  readonly bead: TicketBead;
  readonly round: number;
  readonly pull: PullRequest | null;
  readonly remaining: readonly string[];
};

export interface BeadSetupStop {
  readonly started: CycleOutcome | null;
  readonly failure: DevelopFailure | null;
}

export interface BeadRoundsEnd {
  readonly input: DevelopTask;
  readonly round: number;
  readonly outcome: CycleOutcome | null;
  readonly failure: DevelopFailure | null;
  readonly closedPull: PullRequest | null;
}

export function beadFailed(result: { readonly kind: string }): boolean {
  return result.kind !== "completed";
}

export function appliedRound(
  state: RoundState,
  result: BeadRoundResult,
): RoundState {
  if ("pending" in result)
    return {
      outcome: result.outcome,
      feedback: state.feedback,
      pending: result,
    };
  if ("kind" in result)
    return { outcome: result, feedback: state.feedback, pending: null };
  return { outcome: null, feedback: result, pending: null };
}
