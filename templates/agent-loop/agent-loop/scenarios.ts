import type { ProtectedResult } from "cloving/workflows";
import type { ScenarioRequest } from "cloving/workflows/testing";

export const selection = { act: "ask" };
export const input = { cycleId: "agent-loop-1", input: {} };

export function completed(value: unknown) {
  return {
    kind: "completed" as const,
    operationId: "operation",
    receipt: null,
    result: JSON.stringify(value),
  };
}

export function failed(reason: string): ProtectedResult {
  return { kind: "failed" as const, operationId: "operation", reason };
}

export function item(id: string, text = `Message ${id}`) {
  return { id, text };
}

export function turn(fields: Record<string, unknown> = {}) {
  return completed({
    summary: JSON.stringify({
      did: "Read the messages.",
      ticket: null,
      question: null,
      notes: "Nothing open.",
      ...fields,
    }),
  });
}

export function tick(
  scenario: {
    readonly inbox?: readonly unknown[];
    readonly state?: unknown;
    readonly turn?: ProtectedResult;
  } = {},
) {
  return {
    "command run:agent-loop-inbox": [completed(scenario.inbox ?? [])],
    "command run:agent-loop-state-read": [completed(scenario.state ?? {})],
    "claude run-turn": [scenario.turn ?? turn()],
    "command run:agent-loop-state-write": [completed(null)],
  };
}

export function methods(requests: readonly ScenarioRequest[]) {
  return requests.map((request) =>
    request[0] === "effect" ? request[1].method : request[0],
  );
}

export function handoffs(requests: readonly ScenarioRequest[]) {
  return requests.flatMap((request) =>
    request[0] === "handoff" ? [request[1]] : [],
  );
}

export function payloads(
  requests: readonly ScenarioRequest[],
  method: string,
): readonly string[] {
  return requests.flatMap((request) =>
    request[0] === "effect" && request[1].method === method
      ? [request[1].payload]
      : [],
  );
}

export function approvals(decision: "approved" | "denied" | "expired") {
  return selection.act === "ask" ? [{ decision, answer: null }] : [];
}

export function handedWithoutPerson(ticket: string) {
  return selection.act === "ask"
    ? []
    : [{ workflowId: "develop", input: { ticket } }];
}

export function asked(): readonly string[] {
  return selection.act === "ask" ? ["waitForDecision"] : [];
}
