import { protectedEffect } from "cloving/workflows/steps/protected-effect";
import {
  effectResult,
  resultObject,
  type IdeaInput,
  type PostedBead,
} from "./effects.ts";
import { captureDraft } from "./review.ts";

const beadIdPattern = /^[A-Za-z0-9](?:[A-Za-z0-9._:-]{0,62}[A-Za-z0-9])?$/;
const beadTitleBytes = 500;
const titlePattern = /^#\s+(\S.*)$/;

function titleOf(text: string): string {
  const utf8 = new TextEncoder();
  let title = "";
  let bytes = 0;
  for (const character of text) {
    const size = utf8.encode(character).length;
    if (bytes + size > beadTitleBytes) break;
    title += character;
    bytes += size;
  }
  return title.trimEnd();
}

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
  const fullTitle = String(heading[1]).trim();
  const title = titleOf(fullTitle);
  const body = lines.slice(1).join("\n").trim();
  const description =
    title === fullTitle
      ? body
      : [fullTitle, body].filter((part) => part !== "").join("\n\n");
  return {
    title,
    issue_type: "task",
    description,
  };
}
