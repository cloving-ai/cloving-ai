import type { CycleOutcome } from "cloving/workflows";
import { ticketsOutcome, type GoalInput, type Posted } from "./effects.ts";

export async function leaveTickets(
  input: GoalInput,
  posted: Posted,
): Promise<CycleOutcome> {
  return Promise.resolve(
    ticketsOutcome(input, {
      posted: posted,
      next: "The tickets are left for a person.",
    }),
  );
}
