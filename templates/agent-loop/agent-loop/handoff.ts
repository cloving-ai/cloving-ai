import { handoff } from "cloving/workflows/steps/handoff";

export async function handOffTicket(request: {
  readonly ticket: string;
}): Promise<string> {
  return await handoff({
    workflowId: "develop",
    input: { ticket: request.ticket },
  });
}
