import type { CycleOutcome } from "cloving/workflows";
import { readInbox, type AgentLoopInput } from "./agent-loop/inbox.ts";
import { readState, writeState } from "./agent-loop/state.ts";
import { runTurn, type TurnResult } from "./agent-loop/turn.ts";
import { askPerson as approveHandoff, askQuestion } from "./agent-loop/gate.ts";
import { handOffTicket } from "./agent-loop/handoff.ts";

function ended(input: AgentLoopInput, report: string): CycleOutcome {
  return {
    kind: "handoff_requested",
    cycleId: input.cycleId,
    promotionId: "agent-loop",
    report: report,
  };
}

function blocked(input: AgentLoopInput, error: unknown): CycleOutcome {
  return {
    kind: "blocked",
    cycleId: input.cycleId,
    evidenceId: "agent-loop",
    reason:
      error instanceof Error && /^[a-z][a-z0-9-]{0,127}$/.test(error.message)
        ? error.message
        : "agent-loop-failed",
  };
}

function notesOf(
  turn: TurnResult,
  decided: { readonly answer: string | null; readonly ticket: string | null },
): string {
  return [turn.notes]
    .concat(
      decided.answer === null || turn.question === null
        ? []
        : [`Question: ${turn.question}`, `Answer: ${decided.answer}`],
      decided.ticket === null ? [] : [`Handoff to develop: #${decided.ticket}`],
    )
    .join("\n");
}

function reportOf(tick: {
  readonly items: number;
  readonly turn: TurnResult;
  readonly ticket: string | null;
}): string {
  const handoff = tick.ticket === null ? "none" : `#${tick.ticket}`;
  return `Inbox: ${String(tick.items)} new. Did: ${tick.turn.did} Handoff: ${handoff}.`;
}

async function answerOf(
  input: AgentLoopInput,
  turn: TurnResult,
): Promise<string | null> {
  if (turn.question === null) return "";
  return await askQuestion({ cycleId: input.cycleId, question: turn.question });
}

async function approvedTicket(
  input: AgentLoopInput,
  turn: TurnResult,
): Promise<string | null> {
  if (turn.ticket === null) return null;
  const approved = await approveHandoff({
    cycleId: input.cycleId,
    ticket: turn.ticket,
    did: turn.did,
  });
  return approved ? turn.ticket : null;
}

export async function agentLoop(input: AgentLoopInput): Promise<CycleOutcome> {
  "use workflow";
  try {
    const inbox = await readInbox();
    if (inbox.length === 0) return ended(input, "Inbox: empty.");
    const state = await readState();
    const items = inbox.filter((item) => !state.handled.includes(item.id));
    if (items.length === 0) return ended(input, "Inbox: no new items.");
    const turn = await runTurn({ items: items, state: state });
    const answer = await answerOf(input, turn);
    const ticket = answer === null ? null : await approvedTicket(input, turn);
    await writeState({
      handled: Array.from(
        new Set(state.handled.concat(inbox.map((item) => item.id))),
      ),
      notes: notesOf(turn, { answer: answer, ticket: ticket }),
    });
    if (ticket !== null) await handOffTicket({ ticket: ticket });
    return ended(input, reportOf({ items: items.length, turn, ticket }));
  } catch (error) {
    return blocked(input, error);
  }
}
