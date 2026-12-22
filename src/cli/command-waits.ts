import { element, type Shown } from "./watch-element.ts";
import type { CommandWaitView } from "../authority/command-wait-view.ts";
import { record } from "../protocol.ts";
import { visible } from "./terminal-text.ts";

function waitTime(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

export function shownCommandWaits(value: unknown): readonly CommandWaitView[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry: unknown) => {
    const fields = record(entry);
    if (
      typeof fields?.["name"] !== "string" ||
      typeof fields["command"] !== "string" ||
      typeof fields["state"] !== "string" ||
      typeof fields["maximumWaitSeconds"] !== "number" ||
      typeof fields["remainingSeconds"] !== "number" ||
      typeof fields["checkCount"] !== "number"
    )
      return [];
    return [
      {
        name: fields["name"],
        command: fields["command"],
        state: fields["state"],
        maximumWaitSeconds: fields["maximumWaitSeconds"],
        remainingSeconds: fields["remainingSeconds"],
        checkCount: fields["checkCount"],
        startedAt: waitTime(fields["startedAt"]),
        deadline: waitTime(fields["deadline"]),
        nextCheckAt: waitTime(fields["nextCheckAt"]),
        reason: waitTime(fields["reason"]),
      },
    ];
  });
}

export interface ShownWait {
  readonly code: string;
  readonly what: string;
  readonly lastEvent: string | null;
  readonly lastEventAt: string | null;
  readonly deadline: string | null;
  readonly workerActive: boolean;
}

function waitingTime(value: unknown): string | null {
  const text = waitTime(value);
  return text === null ? null : visible(text);
}

export function shownWaitingOn(value: unknown): ShownWait | undefined {
  const fields = record(value);
  if (typeof fields?.["what"] !== "string") return undefined;
  const code = fields["code"];
  return {
    code: typeof code === "string" ? code : "in-progress",
    what: visible(fields["what"]),
    lastEvent: waitingTime(fields["lastEvent"]),
    lastEventAt: waitingTime(fields["lastEventAt"]),
    deadline: waitingTime(fields["deadline"]),
    workerActive: fields["workerActive"] === true,
  };
}

export function waitingOnHeadline(wait: ShownWait): string {
  return wait.workerActive ? `${wait.what} (worker active)` : wait.what;
}

export function waitingOnText(wait: ShownWait): string {
  const event =
    wait.lastEvent === null
      ? ""
      : ` · last event ${wait.lastEvent}${wait.lastEventAt === null ? "" : ` at ${wait.lastEventAt}`}`;
  const deadline = wait.deadline === null ? "" : ` · deadline ${wait.deadline}`;
  return `Waiting on ${waitingOnHeadline(wait)}${event}${deadline}`;
}

export function commandWaitText(wait: CommandWaitView): string {
  const reason = wait.reason === null ? "" : ` · ${wait.reason}`;
  return `Command wait ${wait.name} · ${wait.command} · ${wait.state} · ${String(wait.remainingSeconds)} s left · deadline ${wait.deadline ?? "none"} · next check ${wait.nextCheckAt ?? "none"} · checks ${String(wait.checkCount)}${reason}`;
}

export function CommandWaits(props: {
  readonly waits: readonly CommandWaitView[];
}): Shown {
  return props.waits.map((wait) =>
    element("p", {
      class: "meta command-wait",
      children: commandWaitText(wait),
    }),
  );
}

export function effectBudgetText(
  spent: number | null | undefined,
  limit: number | null | undefined,
): string {
  return spent == null || limit == null
    ? ""
    : `${String(spent)} of ${String(limit)} effect units`;
}

export function activeCommandWait(waits: readonly CommandWaitView[]): boolean {
  return waits.some((wait) => wait.state === "waiting");
}

export function shownReasonDetail(reason: unknown): string {
  const detail = record(reason)?.["detail"];
  return visible(typeof detail === "string" ? detail : "");
}

export function waitingOnLines(value: unknown): readonly string[] {
  const wait = shownWaitingOn(value);
  if (wait === undefined) return [];
  return [
    `Waiting on: ${waitingOnHeadline(wait)}`,
    ...(wait.lastEvent === null
      ? []
      : [
          `Last event: ${wait.lastEvent}${wait.lastEventAt === null ? "" : ` at ${wait.lastEventAt}`}`,
        ]),
    ...(wait.deadline === null ? [] : [`Wait deadline: ${wait.deadline}`]),
  ];
}
