import type { CycleOutcome, PullRequest } from "cloving/workflows";
import type { DevelopTask, DevelopReport, DevelopFeedback } from "./report.ts";
import { reviewPartial } from "./partial.ts";

type PartialChoice = {
  readonly input: DevelopTask;
  readonly round: number;
  readonly report: DevelopReport;
  readonly pull?: PullRequest | undefined;
  readonly limit?: number | undefined;
  readonly conflicts?: number | undefined;
};

function blockedPartial(request: PartialChoice): CycleOutcome {
  const { input, round, report, pull } = request;
  const opened =
    pull === undefined
      ? "no pull request was opened for this run"
      : `pull request #${String(pull.number)} is open`;
  const commit = report.commit;
  if (commit !== null && !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit))
    throw new Error("invalid-report-commit");
  if (commit === null || report.commits.length === 0)
    return {
      kind: "blocked",
      cycleId: input.cycleId,
      reason: `partial-work: ${opened}; no commit was made; Fix: run again with the remaining work.`,
      evidenceId: `partial:${input.cycleId}:${String(round)}`,
    };
  const fix = pushFix(pull, commit);
  return {
    kind: "blocked",
    cycleId: input.cycleId,
    reason: `partial-work: ${opened}; last commit ${commit}; Fix: ${fix}, or run again with the remaining work.`,
    evidenceId: `partial:${input.cycleId}:${String(round)}`,
  };
}

function pushFix(pull: PullRequest | undefined, commit: string): string {
  if (pull === undefined) return "open a pull request from that commit";
  if (pull.commit === commit)
    return `push new commits to pull request #${String(pull.number)}`;
  return `push that commit to pull request #${String(pull.number)}`;
}

export async function partialChoice(
  request: PartialChoice,
): Promise<CycleOutcome | DevelopFeedback | null> {
  const { input, round, report, pull } = request;
  if (report.status.kind !== "partial") return null;
  const answer = await reviewPartial({
    cycleId: input.cycleId,
    round,
    remaining: report.status.remaining,
  });
  if (answer === null) return blockedPartial(request);
  if (pull === undefined)
    return {
      reason: "partial-work",
      output: answer,
      remaining: report.status.remaining,
      limit: request.limit ?? 4,
      conflicts: request.conflicts ?? 0,
    };
  return {
    reason: "partial-work",
    output: answer,
    remaining: report.status.remaining,
    limit: request.limit ?? 4,
    conflicts: request.conflicts ?? 0,
    pull,
  };
}
