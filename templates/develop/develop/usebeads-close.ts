import type { PullRequest } from "cloving/workflows";
import { protectedEffect } from "cloving/workflows/steps/protected-effect";
import { recover } from "./recovery.ts";
import {
  beadFailed,
  beadOf,
  recoveredFeedback,
  type BeadRoundResult,
  type DevelopFeedback,
  type DevelopReport,
  type DevelopTask,
  type RoundResult,
} from "./report.ts";

export async function closedRoundWithBeads(state: {
  readonly input: DevelopTask;
  readonly round: number;
  readonly feedback: DevelopFeedback | null;
  readonly report: DevelopReport;
  readonly pull: PullRequest;
  readonly result: RoundResult;
}): Promise<BeadRoundResult> {
  const { input, round, feedback, report, pull, result } = state;
  const recovered = await recover({
    state: { input, round, feedback },
    report,
    pull,
    result,
  });
  if (
    "kind" in recovered &&
    recovered.kind === "blocked" &&
    recovered.reason.startsWith("pull-request-closed")
  )
    return {
      pending: "closed",
      input,
      round,
      pull,
      outcome: recovered,
    };
  return recoveredFeedback(recovered, pull);
}

export async function useBeadsClosed(
  request:
    | {
        readonly input: DevelopTask;
        readonly round: number;
        readonly pull: PullRequest;
      }
    | {
        readonly input: DevelopTask;
        readonly round: number;
        readonly reason: string;
      },
): Promise<"completed" | "comment-failed" | "block-failed"> {
  const { input, round } = request;
  const bead = beadOf(input);
  if (bead === null) return "completed";
  const text =
    "reason" in request
      ? `Development blocked: ${request.reason}`
      : `Pull request closed without merge: ${request.pull.url}`;
  const comment = await protectedEffect({
    scope: { phase: "usebeads", operation: "closed-comment", round },
    capability: "usebeads",
    method: "comment",
    target: bead.id,
    units: 1,
    payload: JSON.stringify({ text }),
  });
  const blocked = await protectedEffect({
    scope: { phase: "usebeads", operation: "block", round },
    capability: "usebeads",
    method: "update",
    target: bead.id,
    units: 1,
    payload: JSON.stringify({ changes: { status: "blocked" } }),
  });
  if (beadFailed(comment)) return "comment-failed";
  return beadFailed(blocked) ? "block-failed" : "completed";
}
