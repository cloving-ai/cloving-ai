import type { CycleOutcome, MergeResult, PullRequest } from "cloving/workflows";
import { mergeWhenGreen } from "cloving/workflows/steps/merge-when-green";
import { protectedEffect } from "cloving/workflows/steps/protected-effect";
import { acceptWork } from "./accept.ts";
import { retryPause, shortError } from "./recovery.ts";
import {
  beadFailed,
  beadOf,
  beforeMergeKey,
  blockedBead,
  type BeadRenew,
  type DevelopTask,
  type RoundResult,
} from "./report.ts";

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

export async function deliverBeadPull(request: {
  readonly input: DevelopTask;
  readonly round: number;
  readonly pull: PullRequest;
}): Promise<RoundResult | CycleOutcome> {
  const { input, round, pull } = request;
  const review = await acceptWork({
    target: pull.target,
    number: pull.number,
    commit: pull.commit,
  });
  if (!review.accepted)
    return {
      merged: false,
      reason: "review-changes",
      output: review.feedback,
      findings: review.findings,
    };
  const blocked = await renewBead({
    input,
    round,
    key: beforeMergeKey(0),
  });
  if (blocked !== null) return blocked;
  return await mergeWithBeads({ input, round, pull });
}

export async function mergeWithBeads(request: {
  readonly input: DevelopTask;
  readonly round: number;
  readonly pull: PullRequest;
}): Promise<RoundResult | CycleOutcome> {
  const { pull, round } = request;
  try {
    return await mergeWhenGreen({
      pull: pull,
      check: "beforeMerge",
      round: round,
    });
  } catch (error) {
    return await retryBeadMerge({
      input: request.input,
      pull,
      round,
      error,
    });
  }
}

export async function retryBeadMerge(request: {
  readonly input: DevelopTask;
  readonly round: number;
  readonly pull: PullRequest;
  readonly error: unknown;
}): Promise<RoundResult | CycleOutcome> {
  const { input, pull, round } = request;
  const failure = shortError(request.error);
  if (failure === null) throw request.error;
  let attempt: MergeResult | CycleOutcome | string = failure;
  for (let retry = 1; retry <= 3; retry += 1)
    if (typeof attempt === "string")
      attempt = await beadMergeAttempt({ input, pull, round, retry });
  if (typeof attempt !== "string") return attempt;
  return {
    kind: "blocked",
    cycleId: pull.target,
    reason: `${attempt}: ${pull.url}`,
    evidenceId: "merge",
  };
}

export async function beadMergeAttempt(request: {
  readonly input: DevelopTask;
  readonly pull: PullRequest;
  readonly round: number;
  readonly retry: number;
}): Promise<MergeResult | CycleOutcome | string> {
  await retryPause(request.retry);
  const blocked = await renewBead({
    input: request.input,
    round: request.round,
    key: beforeMergeKey(request.retry),
  });
  if (blocked !== null) return blocked;
  try {
    return await mergeWhenGreen({
      pull: request.pull,
      check: "beforeMerge",
      round: request.round,
      retry: request.retry,
    });
  } catch (error) {
    const failure = shortError(error);
    if (failure === null) throw error;
    return failure;
  }
}
