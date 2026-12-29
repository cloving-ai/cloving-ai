import type {
  CycleOutcome,
  MergeRequest,
  MergeResult,
  PullRequest,
} from "cloving/workflows";
import { mergeWhenGreen } from "cloving/workflows/steps/merge-when-green";
import { acceptWork } from "./accept.ts";
import { developReport } from "./report.ts";
import {
  type DevelopState,
  type DevelopFeedback,
  type RoundResult,
} from "./report.ts";
import { openPull, finishPull } from "./pull.ts";
import { recover, retryMerge } from "./recovery.ts";

export async function developRound(
  state: DevelopState,
): Promise<CycleOutcome | DevelopFeedback> {
  const { input, round } = state;
  const report = await developReport(state);
  if ("kind" in report) return report;
  const pull = await openPull({ input, round });
  if ("kind" in pull) return pull;
  const result = await deliverPull({ round, pull });
  if ("kind" in result) return result;
  return result.merged
    ? await finishPull({ input, round, report, pull })
    : recoveredFeedback(await recover({ state, report, pull, result }), pull);
}

function recoveredFeedback(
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

export async function acceptPull(request: {
  readonly round: number;
  readonly pull: PullRequest;
}): Promise<RoundResult | CycleOutcome> {
  const { pull } = request;
  const review = await acceptWork({
    target: pull.target,
    number: pull.number,
    commit: pull.commit,
  });
  if (review.accepted) return { merged: true, reason: null, output: "" };
  return {
    merged: false,
    reason: "review-changes",
    output: review.feedback,
    findings: review.findings,
  };
}

export async function mergeOnce(
  request: MergeRequest,
): Promise<MergeResult | CycleOutcome> {
  const round = request.round ?? 1;
  return request.retry === undefined
    ? await mergeWhenGreen({
        pull: request.pull,
        check: request.check,
        round: round,
      })
    : await mergeWhenGreen({
        pull: request.pull,
        check: request.check,
        round: round,
        retry: request.retry,
      });
}

export async function deliverPull(request: {
  readonly round: number;
  readonly pull: PullRequest;
}): Promise<RoundResult | CycleOutcome> {
  const round = request.round;
  const pull = request.pull;
  const accepted = await acceptPull(request);
  if ("kind" in accepted || !accepted.merged) return accepted;
  try {
    return await mergeOnce({
      pull: pull,
      check: "beforeMerge",
      round: round,
    });
  } catch (error) {
    return await retryMerge({ pull: pull, round: round, error });
  }
}
