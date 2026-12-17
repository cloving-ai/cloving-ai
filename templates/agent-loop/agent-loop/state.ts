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

export async function writeState(state: LoopState): Promise<void> {
  const result = await runCommand({
    scope: { phase: "agent-loop", operation: "state-write", round: 1 },
    name: "agent-loop-state-write",
    input: { handled: state.handled, notes: state.notes },
  });
  if (result.kind !== "completed")
    throw new Error(result.reason ?? result.kind);
}
