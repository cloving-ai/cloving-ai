import type { CycleOutcome, PullRequest } from "cloving/workflows";
import { protectedEffect } from "cloving/workflows/steps/protected-effect";
import { closed, type RecoveryRequest } from "./decision.ts";
import {
  completedFeedText,
  continuedCursor,
  issuePayload,
  mergedReady,
} from "./feed-read.ts";
import {
  blockerStatesOf,
  readyBeadsOf,
  readyIssuePageOf,
} from "./feed-results.ts";
import {
  blockerNumbersOf,
  mixedSelected,
  type BlockerState,
  type ReadyBead,
  type ReadyIssue,
} from "./feed-selection.ts";
import {
  blockTicket,
  finishPull,
  labelTicket,
  openPull,
  preparePull,
} from "./pull.ts";
import { recover } from "./recovery.ts";
import {
  developReport,
  endOf,
  ticketBead,
  ticketInput,
  type DevelopFailure,
  type DevelopFeedback,
  type DevelopInput,
  type DevelopReport,
  type DevelopTask,
  type RoundResult,
  type TicketBead,
} from "./report.ts";
import { deliverPull } from "./round.ts";

const useBeadsTrackerPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

function useBeadsReadyPayload(label?: string): {
  limit: number;
  label?: string;
} {
  return label !== undefined && label !== ""
    ? { limit: 100, label: label }
    : { limit: 100 };
}

function useBeadsResultText(result: {
  readonly kind: string;
  readonly result?: string | null;
  readonly reason?: string | null;
}): string {
  if (result.kind !== "completed")
    throw new Error(result.reason ?? "usebeads-call-failed");
  if (result.result === null || result.result === undefined)
    throw new Error("usebeads-call-failed");
  return result.result;
}

export async function useBeadsFeed(
  tracker: string,
  label?: string,
): Promise<{
  readonly picks: { id: string; text: string }[];
  readonly skipped: { id: string; reason: string }[];
}> {
  if (!useBeadsTrackerPattern.test(tracker))
    throw new Error("invalid-usebeads-tracker");
  let ready: readonly ReadyIssue[] = [];
  let cursor: number | null = 0;
  let remainingReads = 40;
  for (let round = 1; round <= 40; round += 1) {
    if (cursor !== null) {
      const result = await protectedEffect({
        scope: { phase: "feed", operation: "ready-issues", round },
        capability: "github",
        method: "issues",
        target: "issues",
        units: 1,
        payload: issuePayload(cursor),
      });
      remainingReads -= 1;
      const page = readyIssuePageOf(completedFeedText(result));
      ready = mergedReady(ready, page.issues);
      cursor = continuedCursor(cursor, {
        next: page.cursor,
        count: ready.length,
      });
    }
  }
  const beadResult = await protectedEffect({
    scope: { phase: "feed", operation: "usebeads-ready", round: 1 },
    capability: "usebeads",
    method: "ready",
    target: "issues",
    units: 1,
    payload: JSON.stringify(useBeadsReadyPayload(label)),
  });
  const beads: readonly ReadyBead[] = readyBeadsOf(
    useBeadsResultText(beadResult),
    tracker,
  );
  const numbers = blockerNumbersOf(ready, Math.max(0, remainingReads) * 50);
  let states: readonly BlockerState[] = [];
  for (let batch = 0; batch < 40; batch += 1) {
    const offset = batch * 50;
    if (offset < numbers.length) {
      const stateResult = await protectedEffect({
        scope: {
          phase: "feed",
          operation: "blocker-states",
          round: offset + 1,
        },
        capability: "github",
        method: "issue-states",
        target: "issues",
        units: 1,
        payload: JSON.stringify({
          numbers: numbers.slice(offset, offset + 50),
        }),
      });
      states = states.concat(blockerStatesOf(completedFeedText(stateResult)));
    }
  }
  return mixedSelected(ready, { beads, states, active: [] });
}

function failedFinish(outcome: CycleOutcome): CycleOutcome {
  if (outcome.kind !== "handoff_requested") return outcome;
  if (outcome.ticketStatus === undefined)
    return {
      kind: outcome.kind,
      cycleId: outcome.cycleId,
      promotionId: outcome.promotionId,
      issueUpdate: "failed",
    };
  return {
    kind: outcome.kind,
    cycleId: outcome.cycleId,
    promotionId: outcome.promotionId,
    ticketStatus: outcome.ticketStatus,
    issueUpdate: "failed",
  };
}

interface BeadFinishWork {
  readonly pending: "finish";
  readonly input: DevelopTask;
  readonly round: number;
  readonly report: DevelopReport;
  readonly pull: PullRequest;
  readonly outcome: CycleOutcome;
}

interface BeadClosedWork {
  readonly pending: "closed";
  readonly input: DevelopTask;
  readonly round: number;
  readonly pull: PullRequest;
  readonly outcome: CycleOutcome;
}

type BeadPending = BeadFinishWork | BeadClosedWork;
type BeadRoundResult = CycleOutcome | DevelopFeedback | BeadPending;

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
    result.kind === "blocked" &&
    result.reason.startsWith("pull-request-closed")
  ) {
    const closedBead = await useBeadsClosed({
      input: request.task,
      round: request.round,
      pull: request.pull,
    });
    if (closedBead !== "completed")
      return blockedBead(
        request.task,
        closedBead === "comment-failed"
          ? "bead-comment-failed"
          : "bead-block-failed",
      );
  }
  return result;
}

interface RoundState {
  readonly outcome: CycleOutcome | null;
  readonly feedback: DevelopFeedback | null;
  readonly pending: BeadPending | null;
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
      const first = await developFirstRoundWithBeads({
        input,
        feedback: null,
      });
      if ("pending" in first)
        state = {
          outcome: first.outcome,
          feedback: state.feedback,
          pending: first,
        };
      else if ("kind" in first)
        state = { outcome: first, feedback: state.feedback, pending: null };
      else state = { outcome: null, feedback: first, pending: null };
      for (let round = 2; round <= 6; round += 1) {
        if (state.outcome === null) {
          endingRound = round;
          const next = await developRecoveryRoundWithBeads({
            input,
            round,
            feedback: state.feedback,
          });
          if ("pending" in next)
            state = {
              outcome: next.outcome,
              feedback: state.feedback,
              pending: next,
            };
          else if ("kind" in next)
            state = { outcome: next, feedback: state.feedback, pending: null };
          else state = { outcome: null, feedback: next, pending: null };
        }
      }
      outcome =
        state.pending !== null && state.outcome !== null
          ? await completeBeadWork(state.pending)
          : state.outcome;
    }
  } catch (error) {
    failure = { error };
  }
  if (setup) {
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
  } else if (failure !== null || outcome?.kind === "blocked")
    failure = await blockTicket(input, { round: endingRound, failure });
  return endOf({ outcome, failure });
}

export function beadOf(task: DevelopTask): TicketBead | null {
  if (task.bead !== undefined) return task.bead;
  return ticketBead(task.ticket);
}

function blockedBead(task: DevelopTask, reason: string): CycleOutcome {
  return {
    kind: "blocked",
    cycleId: task.cycleId,
    reason,
    evidenceId: "bead",
  };
}

export async function renewBead(request: {
  readonly input: DevelopTask;
  readonly round: number;
  readonly key: string;
}): Promise<CycleOutcome | null> {
  const bead = beadOf(request.input);
  if (bead === null) return null;
  const result = await protectedEffect({
    scope: {
      phase: "usebeads",
      operation: "usebeads-renew",
      round: request.round,
      key: request.key,
    },
    capability: "usebeads",
    method: "renew",
    target: bead.id,
    payload: "{}",
    units: 1,
  });
  return result.kind === "completed"
    ? null
    : blockedBead(request.input, "bead-lease-lost");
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
    payload: JSON.stringify({ x_lease_seconds: 7200 }),
    units: 1,
  });
  return result.kind === "completed"
    ? null
    : blockedBead(task, "bead-claim-lost");
}

export async function useBeadsOpened(request: {
  readonly input: DevelopTask;
  readonly round: number;
  readonly pull: PullRequest;
}): Promise<CycleOutcome | null> {
  const { input, round, pull } = request;
  const bead = beadOf(input);
  if (bead === null || round !== 1) return null;
  const result = await protectedEffect({
    scope: { phase: "usebeads", operation: "usebeads-comment", round },
    capability: "usebeads",
    method: "comment",
    target: bead.id,
    payload: JSON.stringify({ text: `Pull request: ${pull.url}` }),
    units: 1,
  });
  return result.kind === "completed"
    ? null
    : blockedBead(input, "bead-comment-failed");
}

export async function closeBead(request: {
  readonly bead: TicketBead;
  readonly round: number;
  readonly pull: PullRequest;
}): Promise<"completed" | "failed"> {
  const closedBead = await protectedEffect({
    scope: {
      phase: "usebeads",
      operation: "usebeads-close",
      round: request.round,
    },
    capability: "usebeads",
    method: "close",
    target: request.bead.id,
    payload: JSON.stringify({ reason: request.pull.url }),
    units: 1,
  });
  return closedBead.kind === "completed" ? "completed" : "failed";
}

export async function releasePartialBead(request: {
  readonly bead: TicketBead;
  readonly round: number;
  readonly pull: PullRequest | null;
  readonly remaining: readonly string[];
}): Promise<"completed" | "failed"> {
  const { bead, round, pull } = request;
  const remaining = request.remaining.join(", ");
  const text =
    pull === null
      ? "Setup failed; releasing bead"
      : remaining === ""
        ? `Partial work remains: ${pull.url}`
        : `Partial work remains: ${pull.url}: ${remaining}`;
  const commented = await protectedEffect({
    scope: {
      phase: "usebeads",
      operation: "usebeads-partial-comment",
      round,
    },
    capability: "usebeads",
    method: "comment",
    target: bead.id,
    payload: JSON.stringify({ text }),
    units: 1,
  });
  if (commented.kind !== "completed") return "failed";
  const released = await protectedEffect({
    scope: { phase: "usebeads", operation: "usebeads-release", round },
    capability: "usebeads",
    method: "release",
    target: bead.id,
    payload: "{}",
    units: 1,
  });
  return released.kind === "completed" ? "completed" : "failed";
}

export async function useBeadsFinish(request: {
  readonly input: DevelopTask;
  readonly round: number;
  readonly report: DevelopReport;
  readonly pull: PullRequest;
}): Promise<"completed" | "failed"> {
  const { input, round, report, pull } = request;
  const bead = beadOf(input);
  if (bead === null) return "completed";
  if (report.status.kind !== "partial")
    return await closeBead({ bead, round, pull });
  return await releasePartialBead({
    bead,
    round,
    pull,
    remaining: report.status.remaining,
  });
}

export async function useBeadsClosed(request: {
  readonly input: DevelopTask;
  readonly round: number;
  readonly pull: PullRequest;
}): Promise<"completed" | "comment-failed" | "block-failed"> {
  const { input, round, pull } = request;
  const bead = beadOf(input);
  if (bead === null) return "completed";
  const commented = await protectedEffect({
    scope: {
      phase: "usebeads",
      operation: "usebeads-closed-comment",
      round,
    },
    capability: "usebeads",
    method: "comment",
    target: bead.id,
    payload: JSON.stringify({
      text: `Pull request closed without merge: ${pull.url}`,
    }),
    units: 1,
  });
  const blocked = await protectedEffect({
    scope: { phase: "usebeads", operation: "usebeads-block", round },
    capability: "usebeads",
    method: "update",
    target: bead.id,
    payload: JSON.stringify({ changes: { status: "blocked" } }),
    units: 1,
  });
  if (commented.kind !== "completed") return "comment-failed";
  return blocked.kind === "completed" ? "completed" : "block-failed";
}
