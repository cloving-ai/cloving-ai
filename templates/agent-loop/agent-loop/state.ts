import { runCommand } from "cloving/workflows/steps/run-command";
import { fields, parsed } from "./inbox.ts";

export interface LoopState {
  readonly handled: readonly string[];
  readonly notes: string;
}

export function stateOf(value: unknown): LoopState {
  const { handled = [], notes = "" } = fields(
    value,
    "invalid-agent-loop-state",
  );
  if (
    !Array.isArray(handled) ||
    !handled.every((id: unknown) => typeof id === "string") ||
    typeof notes !== "string"
  )
    throw new Error("invalid-agent-loop-state");
  return { handled: handled.map((id: unknown) => String(id)), notes };
}

export async function readState(): Promise<LoopState> {
  const input: Readonly<Record<string, never>> = {};
  return stateOf(
    parsed(
      await runCommand({
        scope: { phase: "agent-loop", operation: "state-read", round: 1 },
        name: "agent-loop-state-read",
        input: input,
      }),
      "invalid-agent-loop-state",
    ),
  );
}

/** What this tick decided, added under the turn's notes. */
export interface TickDecision {
  readonly question: string | null;
  readonly answer: string | null;
  readonly ticket: string | null;
}

export async function writeState(
  state: LoopState,
  decided: TickDecision,
): Promise<void> {
  const notes = [state.notes]
    .concat(
      decided.answer === null || decided.question === null
        ? []
        : [`Question: ${decided.question}`, `Answer: ${decided.answer}`],
      decided.ticket === null ? [] : [`Handoff to develop: #${decided.ticket}`],
    )
    .join("\n");
  const result = await runCommand({
    scope: { phase: "agent-loop", operation: "state-write", round: 1 },
    name: "agent-loop-state-write",
    input: { handled: state.handled, notes: notes },
  });
  if (result.kind !== "completed")
    throw new Error(result.reason ?? result.kind);
}
