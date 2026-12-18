import type { CycleOutcome } from "cloving/workflows";
import type { DevelopTask, DevelopReport, DevelopFeedback } from "./report.ts";
import { reviewPartial } from "./partial.ts";

type PartialChoice = {
  readonly input: DevelopTask;
  readonly round: number;
  readonly report: DevelopReport;
};

function blockedPartial(request: PartialChoice): CycleOutcome {
  const { input, round, report } = request;
  const next =
    report.commit === null
      ? "no commit was made; Fix: run again with the remaining work."
      : `last commit ${report.commit}; Fix: open a pull request from that commit, or run again with the remaining work.`;
  return {
    kind: "blocked",
    cycleId: input.cycleId,
    reason: `partial-work: no pull request was opened for this run; ${next}`,
    evidenceId: `partial:${input.cycleId}:${String(round)}`,
  };
}

export async function partialChoice(
  request: PartialChoice,
): Promise<CycleOutcome | DevelopFeedback | null> {
  const { input, round, report } = request;
  if (report.status.kind !== "partial") return null;
  const answer = await reviewPartial({
    cycleId: input.cycleId,
    round,
    remaining: report.status.remaining,
  });
  if (answer === null) return blockedPartial(request);
  return {
    reason: "partial-work",
    output: answer,
    remaining: report.status.remaining,
  };
}
