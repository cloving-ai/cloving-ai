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
    // A tick with no question counts as answered, so the handoff can proceed.
    const answer =
      turn.question === null
        ? ""
        : await askQuestion({
            cycleId: input.cycleId,
            question: turn.question,
          });
    const ticket = answer === null ? null : await approvedTicket(input, turn);
    await writeState(
      {
        handled: Array.from(
          new Set(state.handled.concat(inbox.map((item) => item.id))),
        ),
        notes: turn.notes,
      },
      { question: turn.question, answer: answer, ticket: ticket },
    );
    if (ticket !== null) await handOffTicket({ ticket: ticket });
    const handoff = ticket === null ? "none" : `#${ticket}`;
    return ended(
      input,
      `Inbox: ${String(items.length)} new. Did: ${turn.did} Handoff: ${handoff}.`,
    );
  } catch (error) {
    return blocked(input, error);
  }
}
