import type { CycleOutcome } from "cloving/workflows";
import { protectedEffect } from "cloving/workflows/steps/protected-effect";
import {
  effectResult,
  ticketRef,
  ticketsOutcome,
  type GoalInput,
  type IssueTicket,
  type Posted,
  type Ticket,
} from "./effects.ts";

export const readyLabel = "cloving: ready";

export function numbersText(tickets: readonly Ticket[]): string {
  if (tickets.length === 0) return "none";
  return tickets.map(ticketRef).join(", ");
}

export async function labelReady(request: {
  readonly input: GoalInput;
  readonly ticket: IssueTicket;
}): Promise<void> {
  const { input, ticket } = request;
  effectResult(
    await protectedEffect({
      capability: "github",
      method: "label",
      scope: { phase: "goal", operation: "queue", round: ticket.draft },
      target: input.cycleId,
      units: 1,
      payload: JSON.stringify({
        number: ticket.number,
        add: [readyLabel],
        remove: [],
      }),
    }),
  );
}

function issueTicket(ticket: Ticket): IssueTicket {
  if (ticket.kind !== "issue") throw new Error("queue-needs-github-issues");
  return ticket;
}

export async function queueReady(
  input: GoalInput,
  posted: Posted,
): Promise<CycleOutcome> {
  const { tickets } = posted;
  for (let index = 0; index < 12; index += 1) {
    const ticket = tickets.at(index);
    if (ticket !== undefined)
      await labelReady({ input: input, ticket: issueTicket(ticket) });
  }
  const waiting = tickets.filter((ticket) => !ticket.ready);
  return ticketsOutcome(input, {
    posted: posted,
    next: `Put in the queue: ${numbersText(tickets)}. Waiting for a blocker: ${numbersText(waiting)}.`,
  });
}
