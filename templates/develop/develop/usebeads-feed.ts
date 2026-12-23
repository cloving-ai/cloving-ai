import { protectedEffect } from "cloving/workflows/steps/protected-effect";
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

export type BeadFeed = {
  readonly picks: { id: string; text: string }[];
  readonly skipped: { id: string; reason: string }[];
};

export async function useBeadsFeed(
  tracker: string,
  label?: string,
): Promise<BeadFeed> {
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
        scope: { phase: "feed", operation: "blockers", round: offset + 1 },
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
