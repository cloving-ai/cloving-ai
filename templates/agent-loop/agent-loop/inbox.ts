import type { ProtectedResult } from "cloving/workflows";
import { runCommand } from "cloving/workflows/steps/run-command";

export interface AgentLoopInput {
  readonly cycleId: string;
  readonly input: Readonly<Record<string, never>>;
}

export interface InboxItem {
  readonly id: string;
  readonly text: string;
}

export function fields(
  value: unknown,
  invalid: string,
): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error(invalid);
  return Object.fromEntries(Object.entries(value));
}

export function parsed(result: ProtectedResult, invalid: string): unknown {
  if (result.kind !== "completed")
    throw new Error(result.reason ?? result.kind);
  try {
    return JSON.parse(result.result ?? "");
  } catch {
    throw new Error(invalid);
  }
}

function inboxItem(value: unknown): InboxItem {
  const { id, text } = fields(value, "invalid-agent-loop-inbox");
  if (typeof id !== "string" || id.trim() === "" || typeof text !== "string")
    throw new Error("invalid-agent-loop-inbox");
  return { id, text };
}

export async function readInbox(): Promise<readonly InboxItem[]> {
  const input: Readonly<Record<string, never>> = {};
  const value = parsed(
    await runCommand({
      scope: { phase: "agent-loop", operation: "inbox", round: 1 },
      name: "agent-loop-inbox",
      input: input,
    }),
    "invalid-agent-loop-inbox",
  );
  if (!Array.isArray(value)) throw new Error("invalid-agent-loop-inbox");
  return value.map((item: unknown) => inboxItem(item));
}
