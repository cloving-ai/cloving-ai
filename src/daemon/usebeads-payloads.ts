import { record } from "../protocol.ts";
import * as http from "../usebeads/http.ts";

export type Payload = Readonly<Record<string, unknown>>;
export type Call = {
  readonly connection: { readonly agent: string };
  readonly fencingToken: number | undefined;
};
export type BodyMaker = (fields: Payload, call: Call) => unknown;

export class InvalidPayload extends Error {}

const updateNames =
  "changes revision if_match fencing_token fencingToken x_fencing_token expected_version expectedVersion";
const updateKeys = new Set(updateNames.split(" "));
const leaseKeys = ["x_lease_seconds", "lease_seconds", "leaseSeconds"];

export function textValue(fields: Payload, name: string) {
  const value = fields[name];
  if (value !== undefined && typeof value !== "string")
    throw new InvalidPayload();
  return value;
}
export function firstText(fields: Payload, names: readonly string[]) {
  let found: string | undefined;
  for (const name of names) {
    const value = textValue(fields, name);
    if (found === undefined) found = value;
  }
  return found;
}
function versionOf(fields: Payload) {
  return firstText(fields, ["expected_version", "expectedVersion"]);
}
function integerFields(fields: Payload, names: readonly string[]) {
  let found: number | undefined;
  for (const name of names) {
    const value = fields[name];
    if (value === undefined) continue;
    if (typeof value !== "number" || !Number.isSafeInteger(value))
      throw new InvalidPayload();
    if (found === undefined) found = value;
  }
  return found;
}
function flag(fields: Payload, name: string) {
  const value = fields[name];
  if (value !== undefined && typeof value !== "boolean")
    throw new InvalidPayload();
  return value;
}
const baseAction = (fields: Payload, call: Call) => ({
  actor: textValue(fields, "actor") ?? call.connection.agent,
  fencingToken: call.fencingToken,
});

export const claimInput: BodyMaker = (fields, call) =>
  http.claimBody({
    actor: baseAction(fields, call).actor,
    leaseSeconds: integerFields(fields, leaseKeys),
  });
export const closeInput: BodyMaker = (fields, call) =>
  http.actionBody({
    ...baseAction(fields, call),
    reason: textValue(fields, "reason"),
    force: flag(fields, "force"),
    expectedVersion: versionOf(fields),
  });
export const renewInput: BodyMaker = (fields, call) =>
  http.actionBody(baseAction(fields, call));
export const dependencyInput: BodyMaker = (fields, call) => ({
  ...fields,
  actor: baseAction(fields, call).actor,
});
export const releaseInput: BodyMaker = (fields, call) =>
  http.actionBody({
    ...baseAction(fields, call),
    force: flag(fields, "force"),
    expectedAssignee: firstText(fields, [
      "expected_assignee",
      "expectedAssignee",
    ]),
  });
export function commentInput(fields: Payload, call: Call): unknown {
  const text = textValue(fields, "text");
  if (text === undefined) throw new InvalidPayload();
  return { author: baseAction(fields, call).actor, text };
}
export function updateInput(fields: Payload, call: Call): unknown {
  const changes =
    fields["changes"] === undefined ? {} : record(fields["changes"]);
  if (changes === undefined) throw new InvalidPayload();
  const patch: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(changes))
    if (!/fencing/i.test(name)) patch[name] = value;
  for (const [name, value] of Object.entries(fields))
    if (!updateKeys.has(name) && name !== "actor" && !/fencing/i.test(name))
      patch[name] = value;
  return http.updateBody({
    ...baseAction(fields, call),
    patch,
    expectedVersion: versionOf(fields),
  });
}
