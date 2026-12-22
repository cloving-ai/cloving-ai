import type { WatchNote } from "./watch-notes-view.ts";
import type { ShownSchedule, ShownSchedules } from "./schedule-render.ts";
import type { WatchLoop } from "./watch-loops.ts";
import type { CommandWaitView } from "../authority/command-wait-view.ts";
import type { CommandEffect } from "../command-settings.ts";
import type { CardForm } from "./watch-run-input.ts";
import type { CiRerunNotice } from "./github-ci-progress.ts";
import type { WorkerUsage, WorkerAttemptUsage } from "../worker-usage.ts";
import { priceText } from "./usage-render.ts";
import type { PrIdentity, PrObservation } from "./watch-pr-identity.ts";
import type { WorkflowRefusal } from "../workflow-refusals.ts";
import type { Fields } from "../protocol.ts";
import type { DailyNumbers } from "../report-days.ts";
import type { WaitingTurn } from "../turn-launch.ts";
import type { ShownWait } from "./command-waits.ts";
export interface WatchItem {
  readonly kind: string;
  readonly text: string;
  readonly costUsd?: number;
}

export interface WatchTurn {
  readonly attempts?: readonly WorkerAttemptUsage[];
  readonly wait?: WaitingTurn;
  readonly harness?: string;
  readonly estimatedCostUsd: number | null;
  readonly operationId: string;
  readonly usage: WorkerUsage;
  readonly key: string;
  readonly runId: string;
  readonly target: string;
  readonly branch: string;
  readonly worktree: string;
  readonly startedAt: string;
  readonly endedAt: string | null;
  readonly activeAt: string | null;
  readonly outcome: string;
  readonly costUsd: number | null;
  readonly activity: readonly WatchItem[];
  readonly commits: readonly string[];
  readonly files: readonly string[];
  readonly uncommitted: readonly string[];
  readonly summary: string;
}

export type DecisionReply = "approve" | "deny" | "answer";

export interface WatchDecision {
  readonly private?: true;
  readonly decisionId: string;
  readonly type: string;
  readonly prompt: string;
  readonly openedAt: string | null;
  readonly reference: string;
  readonly expectedRevision: number;
  readonly generation: number;
  readonly subjectDigest: string;
  readonly replies: readonly DecisionReply[];
  readonly approve: string;
  readonly deny: string;
  readonly answer: string;
}

export interface WatchEvent {
  readonly sequence: number;
  readonly recordedAt: string;
  readonly type: string;
}

export interface WatchPhase {
  readonly name: string;
  readonly state: string;
  readonly startedAt: string | null;
  readonly endedAt: string | null;
}

export interface WatchFeedback {
  readonly decisionId: string;
  readonly text: string;
}

export interface WatchPullRequest {
  readonly number: number;
  readonly url: string;
}

export interface WatchReview {
  readonly round: number;
  readonly commit: string;
  readonly score: number;
}

export interface WatchStep {
  readonly name: string;
  readonly startedAt: string | null;
}

export interface WatchCard {
  readonly paused?: true;
  readonly notesWaiting?: number;
  readonly scheduled?: { readonly slot: number };
  readonly manualFromLoop?: true;
  readonly commandWaits?: readonly CommandWaitView[];
  readonly spent?: number | null;
  readonly limit?: number | null;
  readonly awaitedRunId?: string | null;
  readonly parentRunId?: string | null;
  readonly chainId?: string;
  readonly childRunIds?: readonly string[];
  readonly continuedFrom?: string;
  readonly continuedBy?: string;
  readonly estimatedCostUsd: number | null;
  readonly runId: string;
  readonly title: string | null;
  readonly label?: string | null;
  readonly manualName?: true;
  readonly claudeCostUsd: number | null;
  readonly usage: WorkerUsage;
  readonly currentStep: WatchStep | null;
  readonly endedAt: string | null;
  readonly decisionWaiting: boolean;
  readonly round: number | null;
  readonly greptileScore: number | null;
  readonly pullRequestNumber: number | null;
  readonly completionMark: WatchCompletionMark | null;
  readonly pullRequestObservation: PrObservation | null;
}

export interface WatchCompletionMark {
  readonly text: string;
  readonly laterRunId: string | null;
}

export interface WatchColumn {
  readonly name: string;
  readonly cards: readonly WatchCard[];
}

export type WatchLamp = "stopped" | "needs-you" | "waiting" | "running";

export interface WatchToken {
  readonly runId: string;
  readonly title: string | null;
  readonly lamp: WatchLamp;
  readonly worker: string;
  readonly ticket: string | null;
  readonly pullRequestNumber: number | null;
  readonly startedAt: string | null;
  readonly manualName?: true | undefined;
}

export interface WatchStation {
  readonly name: string;
  readonly lamp: WatchLamp | null;
  readonly tokens: readonly WatchToken[];
}

export type WatchReady =
  | { readonly count: number; readonly oldestAt: string | null }
  | { readonly failure: string };

export interface WatchWorkflow {
  readonly repository?: string;
  readonly schedule?: ShownSchedule;
  readonly ready?: WatchReady;
  readonly workflowId: string;
  readonly activeCount: number;
  readonly waitingCount: number;
  readonly latestAt: string | null;
  readonly columns: readonly WatchColumn[];
  readonly stations: readonly WatchStation[];
}

export interface WatchTile {
  readonly runId: string;
  readonly workflowId: string;
  readonly ticket: string | null;
  readonly pullRequestNumber: number | null;
  readonly title: string;
  readonly startedAt: string;
  readonly completedAt: string;
  readonly claudeCostUsd: number | null;
  readonly estimatedCostUsd: number | null;
  readonly demo: string | null;
}

export type WatchFinished =
  | "dismissed"
  | "ticket-closed"
  | "pull-request-merged"
  | "later-run-completed"
  | "retention-expired";

export interface WatchRun {
  readonly revision?: number;
  readonly repository?: string;
  readonly finished?: WatchFinished;
  readonly linked?: true;
  readonly demo?: string;
  readonly scheduled?: { readonly slot: number };
  readonly manualFromLoop?: true;
  readonly commandWaits?: readonly CommandWaitView[];
  readonly waitingOn?: ShownWait;
  readonly nextAction?: string | null;
  readonly nextActionAt?: string | null;
  readonly awaitedRunId?: string | null;
  readonly commandEffects?: readonly CommandEffect[];
  readonly ciReruns?: readonly CiRerunNotice[];
  readonly parentRunId?: string | null;
  readonly chainId?: string;
  readonly chain?: { readonly position: number; readonly limit: number };
  readonly spendLimitUsd?: number;
  readonly childRunIds?: readonly string[];
  readonly continuedFrom?: string;
  readonly continuedBy?: string;
  readonly continuedCostUsd?: number | null;
  readonly notes?: readonly WatchNote[];
  readonly mergeProof?: PrIdentity | null;
  readonly issueIdentity?: PrIdentity | null;
  readonly issueUpdate?: "failed";
  readonly ticketStatus?: "complete" | "partial";
  readonly promotionId?: string;
  readonly estimatedCostUsd: number | null;
  readonly ticketId: string | null;
  readonly title: string | null;
  readonly label?: string | null;
  readonly titleSource?: string | null;
  readonly labelSource?: string | null;
  readonly manualName?: true;
  readonly outcome: string | null;
  readonly latestAt: string | null;
  readonly claudeCostUsd: number | null;
  readonly usage: WorkerUsage;
  readonly currentStep: WatchStep;
  readonly round: number;
  readonly runId: string;
  readonly workflowId: string;
  readonly state: string;
  readonly code: string;
  readonly detail: string;
  readonly spent: number | null;
  readonly limit: number | null;
  readonly decisions: readonly WatchDecision[];
  readonly events: readonly WatchEvent[];
  readonly turns: readonly WatchTurn[];
  readonly phases: readonly WatchPhase[];
  readonly decision: string;
  readonly feedback: readonly WatchFeedback[];
  readonly pullRequest: WatchPullRequest | null;
  readonly reviews: readonly WatchReview[];
  readonly mergeCommit: string | null;
}

export interface WatchRepository {
  readonly name: string;
  readonly service: string;
  readonly today?: DailyNumbers;
}

export interface WatchModel {
  readonly globalQueue?: Fields;
  readonly repositories?: readonly WatchRepository[];
  readonly serviceVersion?: string;
  readonly restart?: Fields;
  readonly schedules?: ShownSchedules;
  readonly loops?: readonly WatchLoop[];
  readonly queue?: Fields;
  readonly queues?: readonly Fields[];
  readonly workflowRefusals?: readonly WorkflowRefusal[];
  readonly cardForms?: readonly CardForm[];
  readonly completed?: readonly WatchTile[];
  readonly workflows: readonly WatchWorkflow[];
  readonly updatedAt: string;
  readonly service: string;
  readonly runs: readonly WatchRun[];
  readonly today?: DailyNumbers;
}

export interface WatchTone {
  readonly tone: string;
  readonly icon: string;
  readonly label: string;
}

export interface Copying {
  readonly command: string;
  readonly label: string;
  readonly onCopy: (command: string) => void;
}

export function counted(count: number, noun: string): string {
  return `${String(count)} ${noun}${count === 1 ? "" : "s"}`;
}

export function elapsed(from: string, to: string): string {
  const span = Math.round((Date.parse(to) - Date.parse(from)) / 1000);
  if (Number.isNaN(span)) return "";
  const seconds = Math.max(0, span);
  const minutes = Math.floor(seconds / 60);
  if (minutes === 0) return `${String(seconds)} s`;
  if (minutes < 60) return `${String(minutes)} min ${String(seconds % 60)} s`;
  return `${String(Math.floor(minutes / 60))} h ${String(minutes % 60)} min`;
}

export function clockTime(time: string): string {
  const moment = new Date(time);
  return Number.isNaN(moment.getTime()) ? "" : moment.toLocaleTimeString();
}

export function turnTime(turn: WatchTurn, now: string): string {
  if (turn.outcome === "in work") return elapsed(turn.startedAt, now);
  return turn.endedAt === null ? "" : elapsed(turn.startedAt, turn.endedAt);
}

export function toneOf(state: string): WatchTone {
  const tones: Readonly<Record<string, readonly [string, string, string]>> = {
    waiting_gate: ["attention", "!", "Needs your decision"],
    running: ["working", "●", "In work"],
    paused: ["attention", "Ⅱ", "Paused"],
    completed: ["good", "✓", "Completed"],
    failed: ["bad", "✕", "Failed"],
    cancelled: ["bad", "✕", "Dropped"],
  };
  const [tone, icon, label] = tones[state] ?? ["idle", "○", state];
  return { tone, icon, label };
}

export function runTone(run: WatchRun): WatchTone {
  if (run.state === "completed" && run.decision === "denied")
    return { tone: "idle", icon: "✕", label: "Denied" };
  return toneOf(run.state);
}

export function runName(run: WatchRun): string {
  return run.turns[0]?.target || run.runId.slice(0, 12);
}

export function waitingDetail(run: WatchRun, now: string): string {
  const opened = run.phases.find((phase) => phase.state === "active");
  const since = opened?.startedAt ?? null;
  const waited = since === null ? "" : ` for ${elapsed(since, now)}`;
  return `A decision waits for you${waited}. Examine the work, then approve or deny.`;
}

export function localOfferSuffix(promotionId: unknown): string {
  if (typeof promotionId !== "string") return "";
  if (!promotionId.startsWith("local-")) return "";
  return " This local run is complete. Run `cloving init --factory` to add review, a plan, and regular maintenance.";
}

export function completedDetail(run: WatchRun): string {
  const [first] = run.events;
  const last = run.events.at(-1);
  const cost = priceText(run.claudeCostUsd, run.estimatedCostUsd);
  const time =
    first === undefined || last === undefined
      ? ""
      : ` in ${elapsed(first.recordedAt, last.recordedAt)}`;
  const verdicts: Readonly<Record<string, string>> = {
    approved: "You approved the work. ",
    denied: "You denied the work. ",
  };
  const ticket =
    run.ticketStatus === undefined
      ? ""
      : ` Ticket status: ${run.ticketStatus}.`;
  const update =
    run.issueUpdate === "failed"
      ? " Issue status update failed; check the GitHub operation."
      : "";
  const promotion =
    run.promotionId === undefined ? "" : ` Promotion: ${run.promotionId}.`;
  return `${verdicts[run.decision] ?? ""}The run completed${time} · cost ${cost}.${promotion}${ticket}${update}${localOfferSuffix(run.promotionId)}`;
}

export function phaseTime(phase: WatchPhase, now: string): string {
  if (phase.startedAt === null) return "";
  if (phase.endedAt === null)
    return phase.state === "active" ? elapsed(phase.startedAt, now) : "";
  return phase.startedAt === phase.endedAt
    ? clockTime(phase.startedAt)
    : elapsed(phase.startedAt, phase.endedAt);
}

export function selectedRun(
  model: WatchModel,
  selected: string,
): WatchRun | undefined {
  if (selected === "") return model.runs[0];
  return model.runs.find((run) => run.runId === selected);
}

export function pageTitle(model: WatchModel, selected: string): string {
  const run = selectedRun(model, selected);
  if (run === undefined) return "Cloving";
  const waiting = model.runs.filter((item) => item.state === "waiting_gate");
  const count = waiting.length === 0 ? "" : `(${String(waiting.length)}) `;
  const { icon, label } = runTone(run);
  return `${count}${icon} ${label} · ${runName(run)} · Cloving`;
}
