import type { CycleOutcome } from "cloving/workflows";
import { postedOutcome, type IdeaInput, type Posted } from "./effects.ts";

export async function leaveIssue(
  input: IdeaInput,
  posted: Posted,
): Promise<CycleOutcome> {
  return Promise.resolve(postedOutcome(input, posted));
}
