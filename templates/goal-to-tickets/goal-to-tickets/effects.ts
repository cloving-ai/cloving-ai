import type { CycleOutcome, ProtectedResult } from "cloving/workflows";

export interface GoalInput {
  readonly cycleId: string;
  readonly input: { readonly goal: string };
}

export interface IssueTicket {
  readonly kind: "issue";
  readonly draft: number;
  readonly number: number;
  readonly title: string;
  readonly ready: boolean;
}

export interface BeadTicket {
  readonly kind: "bead";
  readonly draft: number;
  readonly id: string;
  readonly title: string;
  readonly ready: boolean;
}

export type Ticket = IssueTicket | BeadTicket;

export interface Posted {
  readonly epic: string | null;
  readonly tickets: readonly Ticket[];
}

export const planFile = "cloving-goal-plan.md";
export const beadActor = "cloving";

export function ticketRef(ticket: Ticket): string {
  return ticket.kind === "issue"
    ? `#${String(ticket.number)}`
    : `#${ticket.id}`;
}

export function ticketKey(ticket: Ticket): string {
  return ticket.kind === "issue" ? String(ticket.number) : ticket.id;
}

export function issueNumber(ticket: Ticket): number {
  if (ticket.kind !== "issue") throw new Error("invalid-github-ticket");
  return ticket.number;
}

export function blocked(input: GoalInput, reason: string): CycleOutcome {
  return {
    kind: "blocked",
    cycleId: input.cycleId,
    evidenceId: "goal-to-tickets",
    reason: reason,
  };
}

export function failureReason(error: unknown): string {
  const fallback = "goal-to-tickets-failed";
  if (typeof error !== "object" || error === null) return fallback;
  const cause = "cause" in error ? error.cause : error;
  if (
    typeof cause !== "object" ||
    cause === null ||
    !("message" in cause) ||
    typeof cause.message !== "string"
  )
    return fallback;
  return /^[a-z][a-z0-9-]{0,127}$/.test(cause.message)
    ? cause.message
    : fallback;
}

export function effectResult(result: ProtectedResult): string {
  if (result.kind !== "completed")
    throw new Error(result.reason ?? result.kind);
  return result.result ?? "null";
}

export function resultFields(
  text: string,
  reason = "invalid-github-result",
): Readonly<Record<string, unknown>> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error(reason);
  }
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error(reason);
  return Object.fromEntries(Object.entries(value));
}

export function ticketsOutcome(
  input: GoalInput,
  request: { readonly posted: Posted; readonly next: string },
): CycleOutcome {
  const { posted, next } = request;
  const { tickets } = posted;
  if (posted.epic !== null)
    return {
      kind: "handoff_requested",
      cycleId: input.cycleId,
      promotionId: ["beads", posted.epic]
        .concat(tickets.map(ticketKey))
        .join("-"),
      report: [`Filed ${String(tickets.length)} beads under ${posted.epic}:`]
        .concat(
          tickets.map((ticket) => `${ticketKey(ticket)} ${ticket.title}`),
          [next],
        )
        .join("\n"),
    };
  return {
    kind: "handoff_requested",
    cycleId: input.cycleId,
    promotionId: ["issues"]
      .concat(tickets.map((ticket) => String(issueNumber(ticket))))
      .join("-"),
    report: [`Posted ${String(tickets.length)} tickets:`]
      .concat(
        tickets.map(
          (ticket) => `#${String(issueNumber(ticket))} ${ticket.title}`,
        ),
        [next],
      )
      .join("\n"),
  };
}
