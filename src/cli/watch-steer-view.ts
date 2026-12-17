import { cardKey, type CardKeyEvent } from "./watch-card-view.ts";
import { noteRefusal, type NoteRefusal } from "../authority/notes.ts";
import { component, element, type Shown } from "./watch-element.ts";
import { loopTime } from "./watch-loops-view.ts";
import { watchHash } from "./watch-navigation.ts";
import type { WatchModel, WatchRun } from "./watch-render.ts";
import { loopText } from "./schedule-render.ts";

export interface SteerControls {
  readonly open: string | null;
  readonly note: string;
  readonly now: boolean;
  readonly busy: readonly string[];
  readonly messages: Readonly<Record<string, string>>;
  readonly onOpen: (runId: string) => void;
  readonly onClose: () => void;
  readonly onNote: (text: string) => void;
  readonly onNow: (choice: { readonly now: boolean }) => void;
  readonly onSend: (runId: string) => void;
}

export function steerable(state: string): boolean {
  return !["completed", "failed", "cancelled"].includes(state);
}

export function NoteMark(props: { readonly waiting: number }): Shown {
  const { waiting } = props;
  if (waiting === 0) return null;
  return element("span", {
    class: "note-mark",
    children: `${String(waiting)} ${waiting === 1 ? "note" : "notes"} waiting`,
  });
}

export function SteerFields(props: {
  readonly runId: string;
  readonly steering: SteerControls;
  readonly refusal?: NoteRefusal | undefined;
}): Shown {
  const { steering, refusal } = props;
  const busy = steering.busy.includes(props.runId);
  const off = refusal === undefined ? {} : { disabled: true };
  return [
    element("label", {
      children: [
        "Note for the run",
        element("textarea", {
          name: "note",
          rows: 3,
          value: steering.note,
          required: true,
          ...(busy ? { readOnly: true } : {}),
          ...off,
          onInput: (event: { currentTarget: { value: string } }) => {
            steering.onNote(event.currentTarget.value);
          },
        }),
      ],
    }),
    element("label", {
      children: [
        element("input", {
          type: "checkbox",
          name: "now",
          checked: steering.now,
          ...(busy ? { disabled: true } : off),
          onChange: (event: { currentTarget: { checked: boolean } }) => {
            steering.onNow({ now: event.currentTarget.checked });
          },
        }),
        " Send to the turn in work now",
      ],
    }),
  ];
}

export function SteerForm(props: {
  readonly runId: string;
  readonly steering: SteerControls;
}): Shown {
  const { runId, steering } = props;
  return element("form", {
    class: "steer-form",
    onKeyDown: (event: CardKeyEvent) => {
      cardKey(event, { onCancel: steering.onClose });
    },
    onSubmit: (event: Event) => {
      event.preventDefault();
      steering.onSend(runId);
    },
    children: [
      component(SteerFields, { runId, steering }),
      element("button", {
        type: "submit",
        ...(steering.busy.includes(runId) ? { disabled: true } : {}),
        children: "Send",
      }),
      element("button", {
        type: "button",
        onClick: steering.onClose,
        children: "Cancel",
      }),
    ],
  });
}

export function SteerMessage(props: {
  readonly runId: string;
  readonly steering: SteerControls;
}): Shown {
  const message = props.steering.messages[props.runId];
  if (message === undefined) return null;
  return element("p", {
    class: "steer-message",
    role: "status",
    children: message,
  });
}

export function SteerLoop(props: {
  readonly run: WatchRun;
  readonly loops: WatchModel["loops"];
}): Shown {
  const { run } = props;
  const loop = props.loops?.find((item) => item.workflowId === run.workflowId);
  const nextAt = loop?.nextAt ?? null;
  if (loopText(run) === "" || loop === undefined || nextAt === null)
    return null;
  const last = loop.lastRun?.runId ?? run.runId;
  return element("p", {
    class: "steer-loop",
    children: [
      `next run ${loopTime(nextAt)}`,
      last === run.runId
        ? null
        : [
            " · ",
            element("a", {
              href: watchHash({ workflowId: null, runId: last }),
              children: "last run",
            }),
          ],
    ],
  });
}

export function SteerBox(props: {
  readonly run: WatchRun;
  readonly steering: SteerControls;
  readonly loops?: WatchModel["loops"];
}): Shown {
  const { run, steering } = props;
  const { runId } = run;
  const refusal = noteRefusal(run.state);
  const off = refusal !== undefined || steering.busy.includes(runId);
  return element("section", {
    class: "steer-box",
    "aria-label": "Send a note to this run",
    children: [
      element("h3", { children: "Send a note to this run" }),
      element("p", {
        children:
          "The next turn of the run gets the note. Tick the option to give the note to the turn in work now.",
      }),
      element("p", {
        children: "You send the note as the operator, with the source steer.",
      }),
      refusal === undefined
        ? null
        : [
            element("p", {
              class: "steer-refusal",
              children: `${refusal.code}: ${refusal.detail}`,
            }),
            component(SteerLoop, { run, loops: props.loops }),
          ],
      element("form", {
        class: "steer-form",
        onKeyDown: (event: CardKeyEvent) => {
          cardKey(event, { onCancel: () => undefined });
        },
        onSubmit: (event: Event) => {
          event.preventDefault();
          steering.onSend(runId);
        },
        children: [
          component(SteerFields, { runId, steering, refusal }),
          element("button", {
            type: "submit",
            ...(off ? { disabled: true } : {}),
            children: "Send",
          }),
        ],
      }),
      component(SteerMessage, { runId, steering }),
    ],
  });
}

export function SteerAction(props: {
  readonly runId: string;
  readonly steering: SteerControls | undefined;
}): Shown {
  const { runId, steering } = props;
  if (steering === undefined) return null;
  return element("div", {
    class: "steer",
    children: [
      steering.open === runId
        ? component(SteerForm, { runId, steering })
        : element("button", {
            type: "button",
            class: "steer-open",
            onClick: () => {
              steering.onOpen(runId);
            },
            children: "Steer",
          }),
      component(SteerMessage, { runId, steering }),
    ],
  });
}

export const steerFunctions = [
  noteRefusal,
  steerable,
  NoteMark,
  SteerFields,
  SteerForm,
  SteerMessage,
  SteerLoop,
  SteerBox,
  SteerAction,
];
