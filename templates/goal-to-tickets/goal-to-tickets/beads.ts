import { protectedEffect } from "cloving/workflows/steps/protected-effect";
import {
  effectResult,
  resultFields,
  type BeadTicket,
  type GoalInput,
  type Posted,
  type Ticket,
} from "./effects.ts";
import { beadRefs, draftBody, type Draft } from "./plan.ts";
import type { PlannedGoal } from "./turn.ts";

export const epicType = "epic";
export const taskType = "task";
export const blocksType = "blocks";

const beadIdPattern = /^[A-Za-z0-9](?:[A-Za-z0-9._:-]{0,62}[A-Za-z0-9])?$/;
const beadTitleBytes = 500;

function titleOf(text: string): string {
  const utf8 = new TextEncoder();
  let title = "";
  let bytes = 0;
  for (const character of text) {
    const size = utf8.encode(character).length;
    if (bytes + size > beadTitleBytes) break;
    title += character;
    bytes += size;
  }
  return title.trimEnd();
}

interface BeadRequest {
  readonly round: number;
  readonly target: string;
  readonly payload: Readonly<Record<string, unknown>>;
}

function createdId(text: string): string {
  const data = resultFields(text, "invalid-bead-result")["data"];
  if (typeof data !== "object" || data === null || Array.isArray(data))
    throw new Error("invalid-bead-result");
  const id = "id" in data ? data.id : undefined;
  if (typeof id !== "string" || !beadIdPattern.test(id))
    throw new Error("invalid-bead-result");
  return id;
}

export async function createBead(request: BeadRequest): Promise<string> {
  const { round, target, payload } = request;
  return createdId(
    effectResult(
      await protectedEffect({
        capability: "usebeads",
        method: "create",
        scope: { phase: "goal", operation: "post", round: round },
        target: target,
        units: 1,
        payload: JSON.stringify(payload),
      }),
    ),
  );
}

function blockersOf(
  draft: Draft,
  tickets: readonly Ticket[],
): readonly string[] {
  const ids = draft.blockers.flatMap((number) => {
    const ticket = tickets.find((posted) => posted.draft === number);
    if (ticket === undefined || ticket.kind !== "bead")
      throw new Error("invalid-bead-order");
    return [ticket.id];
  });
  return Array.from(new Set(ids.concat(beadRefs(draft)))).sort();
}

export async function fileEpic(input: GoalInput): Promise<string> {
  const goal = input.input.goal;
  return await createBead({
    round: 0,
    target: `${input.cycleId}:epic`,
    payload: {
      title: titleOf(goal.replace(/\s+/g, " ").trim()),
      description: goal,
      issue_type: epicType,
    },
  });
}

export async function fileDraft(request: {
  readonly input: GoalInput;
  readonly draft: Draft;
  readonly epic: string;
  readonly tickets: readonly Ticket[];
}): Promise<BeadTicket> {
  const { input, draft, epic, tickets } = request;
  const blockers = blockersOf(draft, tickets);
  const title = titleOf(draft.title);
  const body = draftBody(draft, tickets);
  const description =
    title === draft.title
      ? body
      : [draft.title, body].filter((part) => part !== "").join("\n\n");
  const id = await createBead({
    round: draft.number,
    target: `${input.cycleId}:draft-${String(draft.number)}`,
    payload: {
      title,
      description,
      issue_type: taskType,
      parent_id: epic,
      dependencies: blockers.map((target) => ({
        target_id: target,
        type: blocksType,
      })),
    },
  });
  return {
    kind: "bead",
    draft: draft.number,
    id: id,
    title: title,
    ready: blockers.length === 0 && !draft.outside,
  };
}

export async function filePlan(
  input: GoalInput,
  plan: PlannedGoal,
): Promise<Posted> {
  const epic = await fileEpic(input);
  let tickets: readonly Ticket[] = [];
  for (let index = 0; index < 12; index += 1) {
    const draft = plan.order.at(index);
    if (draft !== undefined)
      tickets = tickets.concat(
        await fileDraft({
          input: input,
          draft: draft,
          epic: epic,
          tickets: tickets,
        }),
      );
  }
  return { epic: epic, tickets: tickets };
}
