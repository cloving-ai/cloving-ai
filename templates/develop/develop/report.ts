import {
  ticketStatus,
  type CycleOutcome,
  type ProtectedResult,
  type PullRequest,
  type TicketStatus,
} from "cloving/workflows";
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
  const issue = ticketIssue(input.input.ticket.text);
  const bead = ticketBead(input.input.ticket.text);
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
  const match = /^(?:[^\n]+\n\n)?GitHub issue: ([\w.-]+)\/([\w.-]+)#(\d+)/.exec(
    ticket,
  );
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
    /^(?:[^\n]+\n\n)?UseBeads bead: ([A-Za-z0-9][A-Za-z0-9_-]{0,127})\/([A-Za-z0-9._:-]{1,64})(?:\n|$)/.exec(
      ticket,
    );
  if (match === null) return null;
  const tracker = match[1] ?? "";
  const id = match[2] ?? "";
  if (!beadTrackerPattern.test(tracker) || !beadIdPattern.test(id)) return null;
  return { tracker, id };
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
