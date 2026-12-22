import type { QueueControls } from "./watch-queue-card-view.ts";
import { QueueCard } from "./watch-queue-card-view.ts";
export type { QueueControls } from "./watch-queue-card-view.ts";
import type { SteerControls } from "./watch-steer-view.ts";
import type { RunCommandControls } from "./watch-run-command-view.ts";
import { RunNotes } from "./watch-notes-view.ts";
import { loopText } from "./schedule-render.ts";
import { CommandWaits, waitingOnText } from "./command-waits.ts";
import type { CardControls } from "./watch-card-view.ts";
import type { PhoneControls } from "./watch-phone-view.ts";
import {
  BackLink,
  BannerBack,
  Header,
  type BannerBackProps,
  RefusedWorkflows,
  type RepositoryQueueControls,
} from "./watch-header-view.ts";
export { clove, Header } from "./watch-header-view.ts";
import { Phases } from "./watch-run-parts.ts";
export { Phases, RunTotals } from "./watch-run-parts.ts";
import { component, element, type Shown } from "./watch-element.ts";
import {
  completedDetail,
  runTone,
  waitingDetail,
  type Copying,
  type WatchModel,
  type WatchRun,
  type WatchWorkflow,
} from "./watch-render.ts";
import {
  Board,
  HandoffLinks,
  type ColumnControls,
} from "./watch-board-view.ts";
import { watchLocation } from "./watch-navigation.ts";
import { Floor } from "./watch-floor-view.ts";
import { Shelf } from "./watch-shelf-view.ts";
import {
  NeedsYou,
  reasonText,
  type ContinueControls,
} from "./watch-needs-view.ts";
export type { ContinueControls } from "./watch-needs-view.ts";
import { Today } from "./watch-today-view.ts";
import type { LoopControls } from "./watch-loops-view.ts";
import type { ThemeControls, WatchWords } from "./watch-theme-view.ts";
import { RunDecisions, type DecisionControls } from "./watch-decision-view.ts";
import {
  TerminalPage,
  type TranscriptControls,
} from "./watch-transcript-view.ts";
import { RunTurns } from "./watch-run-tabs-view.ts";
import {
  RunFacts,
  RunHeadActions,
  RunIdentity,
  RunNotices,
  RunStatus,
  workingDetail,
} from "./watch-run-head-view.ts";
export { PullRequest, Review } from "./watch-turn.ts";
import type { RenameControls } from "./watch-rename-view.ts";

interface Timed {
  readonly run: WatchRun;
  readonly now: string;
}

export function BannerDetail(props: Timed): Shown {
  const { run, now } = props;
  const turn = run.turns.at(-1);
  if (run.state === "waiting_gate") return waitingDetail(run, now);
  if (run.state === "completed") return completedDetail(run);
  if (run.state !== "running" || turn?.outcome !== "in work")
    return run.state === "paused" ? reasonText(run) : run.detail;
  const detail = workingDetail(turn, now);
  const waiting = run.waitingOn;
  return waiting === undefined
    ? detail
    : [
        detail,
        element("span", {
          class: "waiting",
          children: ` · ${waitingOnText(waiting)}`,
        }),
      ];
}

export function Banner(
  props: Timed & {
    readonly back: BannerBackProps;
    readonly steering?: SteerControls | undefined;
    readonly controlling?: RunCommandControls | undefined;
    readonly renaming?: RenameControls | undefined;
  },
): Shown {
  const { run, now } = props;
  const { tone, icon } = runTone(run);
  return element("section", {
    class: `banner ${tone}`,
    children: [
      component(BannerBack, props.back),
      element("span", { class: "icon", children: icon }),
      element("div", {
        class: "banner-main",
        children: [
          component(RunIdentity, { run, renaming: props.renaming }),
          component(RunStatus, { run, now }),
          element("p", {
            class: "banner-detail",
            children: component(BannerDetail, { run, now }),
          }),
        ],
      }),
      component(RunHeadActions, {
        run,
        steering: props.steering,
        controlling: props.controlling,
        renaming: props.renaming,
      }),
    ],
  });
}

export function Run(
  props: Timed & {
    readonly copying: Copying;
    readonly deciding?: DecisionControls | undefined;
    readonly steering?: SteerControls | undefined;
    readonly controlling?: RunCommandControls | undefined;
    readonly renaming?: RenameControls | undefined;
    readonly transcripts?: TranscriptControls | undefined;
    readonly loops?: WatchModel["loops"];
    readonly turnId?: string | null | undefined;
    readonly back?: BannerBackProps | undefined;
  },
): Shown {
  const { run, now, copying } = props;
  const controls = {
    steering: props.steering,
    controlling: props.controlling,
    renaming: props.renaming,
  };
  return [
    component(Banner, {
      run,
      now,
      back: props.back ?? { workflowId: null },
      ...controls,
    }),
    component(RunNotices, {
      run,
      controlling: props.controlling,
      renaming: props.renaming,
    }),
    component(RunDecisions, { run, copying, now, deciding: props.deciding }),
    loopText(run) === ""
      ? null
      : element("p", { class: "meta", children: loopText(run) }),
    component(HandoffLinks, { run }),
    component(RunNotes, { notes: run.notes }),
    component(CommandWaits, { waits: run.commandWaits ?? [] }),
    component(RunFacts, { run }),
    component(Phases, { phases: run.phases, now }),
    component(RunTurns, {
      run,
      now,
      transcripts: props.transcripts,
      turnId: props.turnId ?? null,
      steering: props.steering,
      loops: props.loops,
    }),
  ];
}

export interface PageProps {
  readonly cards?: CardControls;
  readonly model: WatchModel | null;
  readonly observationNow?: string | undefined;
  readonly selected: string;
  readonly now: string;
  readonly stale: boolean;
  readonly copying: Copying;
  readonly columns?: ColumnControls;
  readonly phone?: PhoneControls | undefined;
  readonly queue?: QueueControls | undefined;
  readonly repositoryQueue?: RepositoryQueueControls | undefined;
  readonly continuing?: ContinueControls | undefined;
  readonly deciding?: DecisionControls | undefined;
  readonly loops?: LoopControls | undefined;
  readonly steering?: SteerControls | undefined;
  readonly controlling?: RunCommandControls | undefined;
  readonly renaming?: RenameControls | undefined;
  readonly theme?: ThemeControls | undefined;
  readonly transcripts?: TranscriptControls | undefined;
}

export function Page(props: PageProps): Shown {
  const { model, selected, now, stale, copying, theme } = props;
  const words = theme?.shown.theme?.words;
  const head = component(Header, { model, stale, theme });
  const text = (tone: string, children: Shown): Shown =>
    element("p", { class: tone, children });
  const waits = "The page waits for the first data of the watch tool.";
  if (model === null) return [head, text("meta", waits)];
  const lost =
    "The Cloving service does not answer. The page shows the last known records.";
  const down = model.service === "up" ? null : text("down", lost);
  const location = watchLocation(selected);
  if (location.view === "terminal")
    return component(TerminalPage, { ...props, model, location });
  if (location.runId !== null) {
    const run = model.runs.find((item) => item.runId === location.runId);
    const back = {
      workflowId: location.workflowId,
      repository: location.repository,
    };
    return [
      component(Header, {
        model,
        stale,
        repositoryQueue: props.repositoryQueue,
        theme,
      }),
      down,
      component(RefusedWorkflows, { model }),
      run === undefined
        ? [
            component(BackLink, back),
            text("meta", "This run is not available."),
          ]
        : component(Run, {
            key: run.runId,
            run,
            now,
            copying,
            deciding: props.deciding,
            steering: props.steering,
            controlling: props.controlling,
            renaming: props.renaming,
            transcripts: props.transcripts,
            loops: model.loops,
            turnId: location.turnId,
            back: { ...back, words },
          }),
    ];
  }
  const workflow = model.workflows.find(
    (item) =>
      item.workflowId === location.workflowId &&
      (location.repository === undefined ||
        item.repository === location.repository),
  );
  if (workflow === undefined)
    return component(FloorPage, { ...props, model, down });
  return component(BoardPage, { ...props, model, workflow, down });
}

export function FloorPage(
  props: PageProps & { readonly model: WatchModel; readonly down: Shown },
): Shown {
  const { model, down, now, stale, theme, controlling } = props;
  const words = theme?.shown.theme?.words;
  return element("div", {
    class: "floor-page",
    children: [
      component(Header, {
        model,
        stale,
        phone: props.phone,
        repositoryQueue: props.repositoryQueue,
        theme,
        now,
      }),
      down,
      model.schedules !== undefined && "status" in model.schedules
        ? element("p", { class: "meta", children: "Schedules: unavailable" })
        : null,
      element("div", {
        class: "floor-layout",
        children: [
          element("div", {
            class: "floor-main",
            children: [
              component(Floor, {
                model,
                now,
                words,
                controlling,
                renaming: props.renaming,
                looping: props.loops,
                queuing: props.queue,
              }),
              component(NeedsYou, {
                runs: model.runs,
                now,
                words,
                continuing: props.continuing,
                deciding: props.deciding,
                controlling,
              }),
            ],
          }),
          element("aside", {
            class: "side-panels",
            children: [
              component(Today, { model, words, controls: props.queue }),
              component(RefusedWorkflows, { model }),
            ],
          }),
        ],
      }),
      component(Shelf, { model, words }),
    ],
  });
}

export function BoardPage(
  props: PageProps & {
    readonly model: WatchModel;
    readonly workflow: WatchWorkflow;
    readonly down: Shown;
  },
): Shown {
  const { model, workflow, down, now, stale, theme } = props;
  const words = theme?.shown.theme?.words;
  return element("div", {
    class: "board-page",
    children: [
      component(Header, {
        model,
        stale,
        phone: props.phone,
        repositoryQueue: props.repositoryQueue,
        theme,
        now,
      }),
      down,
      model.schedules !== undefined && "status" in model.schedules
        ? element("p", { class: "meta", children: "Schedules: unavailable" })
        : null,
      component(RefusedWorkflows, { model }),
      component(BackLink, { workflowId: null }),
      component(BoardQueue, {
        model,
        workflowId: workflow.workflowId,
        controls: props.queue,
        words,
      }),
      element("div", {
        class: "workspace",
        children: component(Board, {
          workflow,
          now,
          observationNow: props.observationNow,
          controls: props.columns,
          steering: props.steering,
          controlling: props.controlling,
          renaming: props.renaming,
          cardForm: model.cardForms?.find(
            (form) => form.workflowId === workflow.workflowId,
          ),
          cards: props.cards,
          words,
        }),
      }),
    ],
  });
}

export function BoardQueue(props: {
  readonly model: WatchModel;
  readonly workflowId: string;
  readonly controls?: QueueControls | undefined;
  readonly words?: WatchWords | undefined;
}): Shown {
  const queue = props.model.queues?.find(
    (item) => item["workflowId"] === props.workflowId,
  );
  const ready = props.model.workflows.find(
    (item) => item.workflowId === props.workflowId,
  )?.ready;
  return queue === undefined
    ? element("p", { class: "meta", children: "No queue configured" })
    : component(QueueCard, {
        queue: { ...queue, ready: ready ?? queue["ready"] },
        controls: props.controls,
        words: props.words,
        now: props.model.updatedAt,
      });
}
