import type { CycleOutcome } from "cloving/workflows";
import { handoff } from "cloving/workflows/steps/handoff";
import {
  failureReason,
  postedOutcome,
  type IdeaInput,
  type Posted,
} from "./effects.ts";
import { queueIssue } from "./queue.ts";

export const targetWorkflow = "develop";

export async function handoffIssue(
  input: IdeaInput,
  posted: Posted,
): Promise<CycleOutcome> {
  const outcome = postedOutcome(input, posted);
  const ticket = posted.kind === "issue" ? String(posted.number) : posted.id;
  try {
    await handoff({ workflowId: targetWorkflow, input: { ticket } });
    return outcome;
  } catch (error) {
    const reason = failureReason(error, "handoff-failed");
    if (posted.kind !== "issue") return Object.assign(outcome, { reason });
    try {
      await queueIssue(input, posted);
      return Object.assign(outcome, { reason });
    } catch {
      return Object.assign(outcome, { reason, issueUpdate: "failed" as const });
    }
  }
}
