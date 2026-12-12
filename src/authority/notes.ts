export const noteLimit = 4000;
export const noteAuthorLimit = 64;

const noteIdentity = /^note-[0-9a-f]{32}$/;
const unprintable = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;

export function noteText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  const length = Array.from(text).length;
  return length >= 1 && length <= noteLimit ? text : undefined;
}

export function isNoteText(value: unknown): value is string {
  return noteText(value) === value;
}

export function noteAuthor(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const name = value.trim();
  const length = Array.from(name).length;
  if (length < 1 || length > noteAuthorLimit) return undefined;
  return unprintable.test(name) ? undefined : name;
}

export function isNoteAuthor(value: unknown): value is string {
  return noteAuthor(value) === value;
}

export function isNoteId(value: unknown): value is string {
  return typeof value === "string" && noteIdentity.test(value);
}

export interface NoteRefusal {
  readonly code: "run-cancelled" | "run-not-active";
  readonly detail: string;
}

export function noteRefusal(state: string): NoteRefusal | undefined {
  if (state === "cancelled")
    return {
      code: "run-cancelled",
      detail: "A person dropped the run. A dropped run takes no notes.",
    };
  if (state === "completed" || state === "failed")
    return {
      code: "run-not-active",
      detail: "The run ended. Only an active run takes a note.",
    };
  return undefined;
}
