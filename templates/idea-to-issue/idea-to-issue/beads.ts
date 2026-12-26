import { protectedEffect } from "cloving/workflows/steps/protected-effect";
import {
  effectResult,
  resultObject,
  type IdeaInput,
  type PostedBead,
} from "./effects.ts";
import { captureDraft } from "./review.ts";

export const beadActor = "cloving";

const beadIdPattern = /^[A-Za-z0-9._:-]{1,64}$/;
const titlePattern = /^#\s+(\S.*)$/;

export async function postBead(
  input: IdeaInput,
  expectedDigests: readonly string[],
): Promise<PostedBead> {
  const captured = await captureDraft(input, "capture-post");
  if (expectedDigests.length > 0 && !expectedDigests.includes(captured.digest))
    throw new Error("draft-changed");
  const raw = effectResult(
    await protectedEffect({
      capability: "usebeads",
      method: "create",
      scope: { phase: "idea", operation: "post", round: 1 },
      target: input.cycleId,
      units: 1,
      payload: JSON.stringify(beadFields(captured.text)),
    }),
  );
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw ?? "null");
  } catch {
    throw new Error("invalid-bead-result");
  }
  const data = resultObject(parsed) ? parsed["data"] : undefined;
  const id = resultObject(data) ? data["id"] : undefined;
  if (typeof id !== "string" || !beadIdPattern.test(id))
    throw new Error("invalid-bead-result");
  return { kind: "bead", id };
}

function beadFields(text: string): Record<string, unknown> {
  const lines = text.split(/\r?\n/);
  const heading = titlePattern.exec(lines[0] ?? "");
  if (heading === null) throw new Error("invalid-draft");
  const title = String(heading[1]).trim();
  const description = lines.slice(1).join("\n").trim();
  return {
    actor: beadActor,
    title,
    issue_type: "task",
    ...(description === "" ? {} : { description }),
  };
}
