import { waitForDecision } from "cloving/workflows/steps/wait-for-decision";

export interface HandoffRequest {
  readonly cycleId: string;
  readonly ticket: string;
  readonly did: string;
}

export async function askQuestion(request: {
  readonly cycleId: string;
  readonly question: string;
}): Promise<string | null> {
  const result = await waitForDecision({
    gateId: `agent-loop:${request.cycleId}:question`,
    kind: "question",
    prompt: request.question,
  });
  if (result.decision !== "answered" && result.decision !== "approved")
    return null;
  return result.answer?.trim() ?? "";
}

export async function askPerson(request: HandoffRequest): Promise<boolean> {
  const result = await waitForDecision({
    gateId: `agent-loop:${request.cycleId}:handoff`,
    kind: "approval",
    prompt: `Hand ticket #${request.ticket} to develop? The turn reports: ${request.did}`,
  });
  return result.decision === "approved";
}

export async function handOffAtOnce(request: HandoffRequest): Promise<boolean> {
  return await Promise.resolve(request.ticket !== "");
}
