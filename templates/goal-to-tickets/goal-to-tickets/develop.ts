import type { CycleOutcome } from "cloving/workflows";
import { handoff } from "cloving/workflows/steps/handoff";
import {
  failureReason,
  ticketKey,
  ticketRef,
  ticketsOutcome,
  type GoalInput,
  type Posted,
  type Ticket,
} from "./effects.ts";
import { labelReady } from "./queue.ts";

export const targetWorkflow = "develop";

async function labelFailedFirst(request: {
  readonly input: GoalInput;
  readonly first: Ticket;
}): Promise<boolean> {
  const { input, first } = request;
  if (first.kind !== "issue") return false;
  try {
    await labelReady({ input: input, ticket: first });
    return true;
  } catch {
    return false;
  }
}

export async function queueAfterFailure(request: {
  readonly input: GoalInput;
  readonly posted: Posted;
  readonly first: Ticket;
  readonly reason: string;
}): Promise<CycleOutcome> {
  const { input, posted, first, reason } = request;
  const ref = ticketRef(first);
  if (first.kind !== "issue")
    return Object.assign(
      ticketsOutcome(input, {
        posted: posted,
        next: `The handoff of ${ref} failed.`,
      }),
      { reason: reason },
    );
  if (await labelFailedFirst({ input: input, first: first }))
    return Object.assign(
      ticketsOutcome(input, {
        posted: posted,
        next: `The handoff of ${ref} failed, so ${ref} is in the queue.`,
      }),
      { reason: reason },
    );
  return Object.assign(
    ticketsOutcome(input, {
      posted: posted,
      next: `The handoff of ${ref} failed, and the ready label is not added.`,
    }),
    { reason: reason, issueUpdate: "failed" as const },
  );
}

export async function handoffFirst(
  input: GoalInput,
  posted: Posted,
): Promise<CycleOutcome> {
  const { tickets } = posted;
  const first = tickets.find((ticket) => ticket.ready);
  if (first === undefined)
    return ticketsOutcome(input, {
      posted: posted,
      next: "No ticket is ready.",
    });
  try {
    await handoff({
      workflowId: targetWorkflow,
      input: { ticket: ticketKey(first) },
    });
    return ticketsOutcome(input, {
      posted: posted,
      next: `Handed ${ticketRef(first)} to ${targetWorkflow}.`,
    });
  } catch (error) {
    return await queueAfterFailure({
      input: input,
      posted: posted,
      first: first,
      reason: failureReason(error),
    });
  }
}
