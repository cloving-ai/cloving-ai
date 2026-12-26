import type { CycleOutcome, PullRequest } from "cloving/workflows";
import { protectedEffect } from "cloving/workflows/steps/protected-effect";
import { closed, type RecoveryRequest } from "./decision.ts";
import {
  blockTicket,
  finishPull,
  labelTicket,
  openPull,
  preparePull,
} from "./pull.ts";
import { recover } from "./recovery.ts";
import {
  appliedRound,
  beadFailed,
  beadOf,
  blockedBead,
  developReport,
  endOf,
  failedFinish,
  recoveredFeedback,
  ticketInput,
  type BeadFinish,
  type BeadPending,
  type BeadPull,
  type BeadRelease,
  type BeadRoundResult,
  type BeadRoundsEnd,
  type BeadRenew,
  type BeadSetupStop,
  type DevelopFailure,
  type DevelopFeedback,
  type DevelopInput,
  type DevelopReport,
  type DevelopTask,
  type RoundResult,
  type RoundState,
} from "./report.ts";
import { deliverPull } from "./round.ts";

async function closedRoundWithBeads(state: {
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

async function developFirstRoundWithBeads(state: {
  readonly input: DevelopTask;
  readonly feedback: DevelopFeedback | null;
}): Promise<BeadRoundResult> {
  const { input, feedback } = state;
  const round = 1;
  const report = await developReport({ input, round, feedback });
  if ("kind" in report) return report;
  const beforeOpen = await renewBead({ input, round, key: "before-open" });
  if (beforeOpen !== null) return beforeOpen;
  const pull = await openPull({ input, round });
  if ("kind" in pull) return pull;
  const opened = await useBeadsOpened({ input, round, pull });
  if (opened !== null) return opened;
  const beforeMerge = await renewBead({ input, round, key: "before-merge" });
  if (beforeMerge !== null) return beforeMerge;
  const result = await deliverPull({ round, pull });
  if ("kind" in result) return result;
  return result.merged
    ? {
        pending: "finish",
        input,
        round,
        report,
        pull,
        outcome: await finishPull({ input, round, report, pull }),
      }
    : await closedRoundWithBeads({
        input,
        round,
        feedback,
        report,
        pull,
        result,
      });
}

async function developRecoveryRoundWithBeads(state: {
  readonly input: DevelopTask;
  readonly round: number;
  readonly feedback: DevelopFeedback | null;
}): Promise<BeadRoundResult> {
  const { input, round, feedback } = state;
  const report = await developReport({ input, round, feedback });
  if ("kind" in report) return report;
  const beforeOpen = await renewBead({ input, round, key: "before-open" });
  if (beforeOpen !== null) return beforeOpen;
  const pull = await openPull({ input, round });
  if ("kind" in pull) return pull;
  const beforeMerge = await renewBead({ input, round, key: "before-merge" });
  if (beforeMerge !== null) return beforeMerge;
  const result = await deliverPull({ round, pull });
  if ("kind" in result) return result;
  return result.merged
    ? {
        pending: "finish",
        input,
        round,
        report,
        pull,
        outcome: await finishPull({ input, round, report, pull }),
      }
    : await closedRoundWithBeads({
        input,
        round,
        feedback,
        report,
        pull,
        result,
      });
}

export async function closePullWithBeads(
  request: RecoveryRequest & { readonly task: DevelopTask },
): Promise<CycleOutcome> {
  const result = await closed(request);
  if (
    result.kind !== "blocked" ||
    !result.reason.startsWith("pull-request-closed")
  )
    return result;
  const closedBead = await useBeadsClosed({
    input: request.task,
    round: request.round,
    pull: request.pull,
  });
  if (closedBead === "completed") return result;
  return blockedBead(
    request.task,
    closedBead === "comment-failed"
      ? "bead-comment-failed"
      : "bead-block-failed",
  );
}

async function completeBeadWork(work: BeadPending): Promise<CycleOutcome> {
  if (work.pending === "finish") {
    const bead = await useBeadsFinish({
      input: work.input,
      round: work.round,
      report: work.report,
      pull: work.pull,
    });
    return bead === "completed" ? work.outcome : failedFinish(work.outcome);
  }
  const closedBead = await useBeadsClosed({
    input: work.input,
    round: work.round,
    pull: work.pull,
  });
  if (closedBead !== "completed")
    return blockedBead(
      work.input,
      closedBead === "comment-failed"
        ? "bead-comment-failed"
        : "bead-block-failed",
    );
  return work.outcome;
}

async function runBeadRounds(
  input: DevelopTask,
  initial: RoundState,
): Promise<{ readonly state: RoundState; readonly endingRound: number }> {
  const first = await developFirstRoundWithBeads({ input, feedback: null });
  let state = appliedRound(initial, first);
  let endingRound = 1;
  for (let round = 2; round <= 6; round += 1) {
    if (state.outcome === null) {
      endingRound = round;
      const next = await developRecoveryRoundWithBeads({
        input,
        round,
        feedback: state.feedback,
      });
      state = appliedRound(state, next);
    }
  }
  return { state, endingRound };
}

async function stopSetup(
  task: DevelopTask,
  stop: BeadSetupStop,
): Promise<CycleOutcome> {
  const { started, failure } = stop;
  const bead = beadOf(task);
  if (bead !== null)
    await releasePartialBead({
      bead,
      round: 1,
      pull: null,
      remaining: [],
    });
  if (started !== null) return started;
  if (failure !== null) throw failure.error;
  return blockedBead(task, "bead-claim-lost");
}

async function finishRounds(request: BeadRoundsEnd): Promise<CycleOutcome> {
  const { input, round, outcome, failure } = request;
  let end = failure;
  if (end !== null || outcome?.kind === "blocked")
    end = await blockTicket(input, { round, failure: end });
  return endOf({ outcome, failure: end });
}

export async function developWithBeads(
  request: DevelopInput,
): Promise<CycleOutcome> {
  const task = ticketInput(request);
  const stopped = await useBeadsStart(task);
  if (stopped !== null) return stopped;
  let input = task;
  let started: CycleOutcome | null = null;
  let setup = true;
  let endingRound = 1;
  let outcome: CycleOutcome | null = null;
  let state: RoundState = { outcome: null, feedback: null, pending: null };
  let failure: DevelopFailure | null = null;
  try {
    input = await preparePull(task);
    started = await labelTicket(input, { key: "start", round: 1 });
    if (started === null) {
      setup = false;
      const rounds = await runBeadRounds(input, state);
      state = rounds.state;
      endingRound = rounds.endingRound;
      outcome =
        state.pending !== null && state.outcome !== null
          ? await completeBeadWork(state.pending)
          : state.outcome;
    }
  } catch (error) {
    failure = { error };
  }
  return setup
    ? await stopSetup(task, { started, failure })
    : await finishRounds({ input, round: endingRound, outcome, failure });
}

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

export async function useBeadsStart(
  task: DevelopTask,
): Promise<CycleOutcome | null> {
  const bead = beadOf(task);
  if (bead === null) return null;
  const result = await protectedEffect({
    scope: { phase: "usebeads", operation: "usebeads-claim", round: 1 },
    capability: "usebeads",
    method: "claim",
    target: bead.id,
    units: 1,
    payload: JSON.stringify({ x_lease_seconds: 7200 }),
  });
  return beadFailed(result) ? blockedBead(task, "bead-claim-lost") : null;
}

export async function useBeadsOpened(
  request: BeadPull,
): Promise<CycleOutcome | null> {
  const { input, round, pull } = request;
  const bead = beadOf(input);
  if (bead === null || round !== 1) return null;
  const result = await protectedEffect({
    scope: { phase: "usebeads", operation: "comment", round },
    capability: "usebeads",
    method: "comment",
    target: bead.id,
    units: 1,
    payload: JSON.stringify({ text: `Pull request: ${pull.url}` }),
  });
  return beadFailed(result) ? blockedBead(input, "bead-comment-failed") : null;
}

export async function releasePartialBead(
  request: BeadRelease,
): Promise<"completed" | "comment-failed" | "release-failed"> {
  const { bead, round, pull, remaining } = request;
  const rest = remaining.join(", ");
  const suffix = rest === "" ? "" : `; ${rest}`;
  let text = "Setup failed; releasing bead";
  if (pull !== null) text = `Partial work remains: ${pull.url}${suffix}`;
  const comment = await protectedEffect({
    scope: { phase: "usebeads", operation: "partial-comment", round },
    capability: "usebeads",
    method: "comment",
    target: bead.id,
    units: 1,
    payload: JSON.stringify({ text }),
  });
  const released = await protectedEffect({
    scope: { phase: "usebeads", operation: "release", round },
    capability: "usebeads",
    method: "release",
    target: bead.id,
    units: 1,
    payload: "{}",
  });
  if (beadFailed(released)) return "release-failed";
  return beadFailed(comment) ? "comment-failed" : "completed";
}

export async function useBeadsFinish(
  request: BeadFinish,
): Promise<"completed" | "comment-failed" | "release-failed" | "block-failed"> {
  const { input, round, report, pull } = request;
  const bead = beadOf(input);
  if (bead === null) return "completed";
  if (report.status.kind === "partial")
    return await releasePartialBead({
      bead,
      round,
      pull,
      remaining: report.status.remaining,
    });
  const result = await protectedEffect({
    scope: { phase: "usebeads", operation: "close", round },
    capability: "usebeads",
    method: "close",
    target: bead.id,
    units: 1,
    payload: JSON.stringify({ reason: pull.url }),
  });
  return beadFailed(result) ? "block-failed" : "completed";
}

export async function useBeadsClosed(
  request: BeadPull,
): Promise<"completed" | "comment-failed" | "block-failed"> {
  const { input, round, pull } = request;
  const bead = beadOf(input);
  if (bead === null) return "completed";
  const comment = await protectedEffect({
    scope: { phase: "usebeads", operation: "closed-comment", round },
    capability: "usebeads",
    method: "comment",
    target: bead.id,
    units: 1,
    payload: JSON.stringify({
      text: `Pull request closed without merge: ${pull.url}`,
    }),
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
