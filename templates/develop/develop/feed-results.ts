import type { ReadyBead, ReadyIssue, BlockerState } from "./feed-selection.ts";

function fields(value: unknown): Readonly<Record<string, unknown>> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error("invalid-feed-result");
  return Object.fromEntries(Object.entries(value));
}

function numberOf(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1)
    throw new Error("invalid-feed-result");
  return value;
}

function textOf(value: unknown): string {
  if (typeof value !== "string") throw new Error("invalid-feed-result");
  return value;
}

function rowsOf(text: string): readonly unknown[] {
  const value: unknown = JSON.parse(text);
  if (!Array.isArray(value)) throw new Error("invalid-feed-result");
  return value.map((row: unknown) => row);
}

export function readyIssuesOf(text: string): readonly ReadyIssue[] {
  return rowsOf(text).map((row) => {
    const issue = fields(row);
    return Object.assign(
      {
        number: numberOf(issue["number"]),
        url: textOf(issue["url"]),
        title: textOf(issue["title"]),
        body: bodyOf(issue),
        createdAt: textOf(issue["createdAt"]),
      },
      omittedBodyOf(issue["bodyOmitted"]),
    );
  });
}

export function blockerStatesOf(text: string): readonly BlockerState[] {
  return rowsOf(text).map((row) => {
    const issue = fields(row);
    const state = issue["state"];
    if (state !== "open" && state !== "closed" && state !== "missing")
      throw new Error("invalid-feed-result");
    return { number: numberOf(issue["number"]), state };
  });
}

function omittedBodyOf(value: unknown): {
  readonly bodyOmitted?: "result-too-large" | "body-limit";
} {
  if (value === undefined) return {};
  if (value !== "result-too-large" && value !== "body-limit")
    throw new Error("invalid-feed-result");
  return { bodyOmitted: value };
}

export function readyIssuePageOf(text: string) {
  const page = fields(JSON.parse(text));
  const cursor = page["cursor"];
  if (
    cursor !== null &&
    (typeof cursor !== "number" ||
      !Number.isSafeInteger(cursor) ||
      cursor < 1 ||
      cursor > 1000)
  )
    throw new Error("invalid-feed-result");
  return { issues: readyIssuesOf(JSON.stringify(page["issues"])), cursor };
}

function beadRowsOf(value: unknown): readonly unknown[] {
  if (Array.isArray(value)) return value.map((row: unknown) => row);
  const object = fields(value);
  if ("items" in object) return beadRowsOf(object["items"]);
  if ("data" in object) return beadRowsOf(object["data"]);
  throw new Error("invalid-feed-result");
}

function externalRefOf(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  return textOf(value);
}

function beadBlockedOf(bead: Readonly<Record<string, unknown>>): boolean {
  const status = bead["status"];
  if (status !== undefined && typeof status !== "string")
    throw new Error("invalid-feed-result");
  return (
    bead["is_blocked"] === true ||
    status === "in_progress" ||
    status === "blocked" ||
    status === "closed" ||
    status === "pinned" ||
    status === "deferred"
  );
}

const timestampBounds: readonly (readonly [number, number])[] = [
  [0, 9999],
  [1, 12],
  [1, 31],
  [0, 23],
  [0, 59],
  [0, 59],
  [0, 23],
  [0, 59],
];

function validTimestampParts(match: RegExpExecArray): boolean {
  const values: readonly (string | undefined)[] = match.slice(1);
  return values.every((raw, index) => {
    const range = timestampBounds.at(index);
    if (raw === undefined) return index >= 6;
    const value = Number(raw);
    return range !== undefined && value >= range[0] && value <= range[1];
  });
}

function timestampOf(value: unknown): string {
  const text = textOf(value);
  const match =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:Z|[+-](\d{2}):(\d{2}))$/.exec(
      text,
    );
  if (match === null || !validTimestampParts(match))
    throw new Error("invalid-feed-result");
  return text;
}

export function readyBeadsOf(
  text: string,
  tracker: string,
): readonly ReadyBead[] {
  return beadRowsOf(JSON.parse(text)).map((row) => {
    const bead = fields(row);
    const id = textOf(bead["id"]);
    if (!/^[A-Za-z0-9._:-]{1,64}$/.test(id))
      throw new Error("invalid-feed-result");
    const createdAt = timestampOf(bead["created_at"] ?? bead["createdAt"]);
    const description = bead["description"];
    const acceptanceCriteria =
      bead["acceptance_criteria"] ?? bead["acceptanceCriteria"];
    return {
      tracker,
      id,
      title: textOf(bead["title"]),
      description:
        description === undefined || description === null
          ? ""
          : textOf(description),
      acceptanceCriteria:
        acceptanceCriteria === undefined || acceptanceCriteria === null
          ? ""
          : textOf(acceptanceCriteria),
      createdAt,
      externalRef: externalRefOf(bead["external_ref"] ?? bead["externalRef"]),
      blocked: beadBlockedOf(bead),
    };
  });
}

function bodyOf(issue: Readonly<Record<string, unknown>>): string {
  const body = textOf(issue["body"]);
  if (issue["bodyEncoding"] === undefined) return body;
  if (issue["bodyEncoding"] !== "base64")
    throw new Error("invalid-feed-result");
  const decoded = atob(body);
  if (btoa(decoded) !== body) throw new Error("invalid-feed-result");
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
    Uint8Array.from(decoded, (character) => character.charCodeAt(0)),
  );
}
