import { isTicketStatus } from "../ticket-status.ts";
import { operationScope } from "../operation-identity.ts";
import { isInstant } from "./instants.ts";
import {
  effectShapes,
  reportedOutcomes,
  type Fields,
  type Shape,
} from "./command-shapes.ts";
import { isNoteAuthor, isNoteId, isNoteText } from "./notes.ts";
import { isRunLabel, isRunTitle } from "../run-name.ts";
import { isBlockedReason, isPromotionId } from "../workflow-contracts.ts";
import {
  commandEvents,
  numberFields,
  textFields,
  type AuthorityCommand,
  type NumberField,
  type TextField,
} from "./transitions.ts";

const identifier = /^[A-Za-z0-9._:/-]{1,128}$/;
const digest = /^sha256:[0-9a-f]{64}$/;
const operation = /^[\x20-\x7e]{1,512}$/;

const revised: Shape = { required: ["expectedRevision"] };

const shapes: Readonly<Record<string, Shape>> = {
  "expire-command-wait": { required: ["waitName"] },
  "check-command-wait": { required: ["waitName", "inputDigest"] },
  "open-command-wait": {
    required: [
      "waitName",
      "target",
      "payload",
      "maximumWaitSeconds",
      "pollEverySeconds",
    ],
    consistent: (fields) =>
      Number(fields["pollEverySeconds"]) <=
      Number(fields["maximumWaitSeconds"]),
  },
  "record-schedule-skip": {
    required: ["workflowId", "slot"],
    validators: { slot: positive },
  },
  "admit-run": {
    required: ["workflow"],
    optional: [
      "parentRunId",
      "chainId",
      "submission",
      "input",
      "resolver",
      "effectLimit",
      "capabilities",
      "chainLimit",
      "spendLimitUsd",
      "continuedFrom",
      "reuseBefore",
      "continueRequest",
      "note",
    ],
    groups: [
      ["parentRunId", "chainId"],
      ["submission", "input", "resolver"],
      ["effectLimit", "capabilities"],
      ["continuedFrom", "reuseBefore", "continueRequest"],
    ],
    consistent: (fields) =>
      fields["note"] === undefined || fields["continuedFrom"] !== undefined,
  },
  "note-run": {
    required: ["noteId", "note", "source"],
    optional: ["from"],
    validators: {
      from: isNoteAuthor,
      source: (value) => value === "continue" || value === "steer",
    },
  },
  "rename-run": {
    required: [],
    optional: ["title", "label"],
    consistent: (fields) =>
      fields["label"] === undefined || fields["title"] !== undefined,
  },
  "mark-started": revised,
  "open-gate": {
    required: ["gateId", "expectedRevision"],
    optional: ["gateKind", "subject", "prompt", "expiresAt", "waitMode"],
    validators: { waitMode: (value) => value === "hook" },
    groups: [["gateKind", "subject", "prompt"]],
    consistent: (fields) =>
      (fields["expiresAt"] === undefined && fields["waitMode"] === undefined) ||
      fields["gateKind"] !== undefined,
  },
  "register-wait": { required: ["gateId"] },
  "decide-gate": {
    required: ["gateId", "decision", "expectedRevision"],
    optional: ["generation", "subject", "answer", "actor"],
    groups: [["generation", "subject"]],
    consistent: (fields) => {
      const typed = fields["generation"] !== undefined;
      if (typed && fields["decision"] === "denied") return true;
      return (
        (fields["answer"] !== undefined) ===
        (typed && fields["decision"] === "answered")
      );
    },
  },
  "expire-gate": { required: ["gateId"] },
  "pause-run": revised,
  "resume-run": revised,
  "complete-run": {
    required: ["expectedRevision"],
    optional: [
      "result",
      "outcome",
      "outcomeReason",
      "promotionId",
      "ticketStatus",
      "issueUpdate",
    ],
    validators: {
      outcome: (value) => value === "handoff_requested" || value === "blocked",
      outcomeReason: isBlockedReason,
      promotionId: isPromotionId,
      ticketStatus: isTicketStatus,
      issueUpdate: (value) => value === "failed",
    },
    consistent: (fields) =>
      (fields["outcomeReason"] === undefined ||
        fields["outcome"] !== undefined) &&
      (fields["promotionId"] === undefined ||
        fields["outcome"] === "handoff_requested") &&
      (fields["ticketStatus"] === undefined ||
        fields["outcome"] === "handoff_requested") &&
      (fields["issueUpdate"] === undefined ||
        fields["outcome"] === "handoff_requested"),
  },
  "fail-run": revised,
  "cancel-run": revised,
  "dismiss-run": { required: [] },
  "report-observation": {
    required: ["condition", "reason"],
    optional: [
      "evidence",
      "retryAt",
      "attempt",
      "limit",
      "operationId",
      "expectedObservation",
    ],
    groups: [["attempt", "limit"]],
  },
  "record-dispatch": { required: ["operationId", "receipt"] },
  ...effectShapes,
};

const outcomes = [...reportedOutcomes, "accepted", "not-started", "unknown"];

const conditions = [
  "working",
  "waiting-run",
  "quota-wait",
  "infrastructure-failure",
  "code-failure",
  "stopped",
];

export function parseCommand(value: unknown): AuthorityCommand | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const fields = Object.fromEntries(
    Object.entries(value).filter(([, item]) => item !== undefined),
  );
  const { kind, commandId, runId } = fields;
  if (!knownKind(kind) || !isCommandId(commandId) || !isRecordKey(runId))
    return null;
  if (!completeFields(kind, fields)) return null;
  return {
    kind,
    commandId,
    runId,
    ...numbers(fields),
    ...texts(fields),
  };
}

function knownKind(kind: unknown): kind is string {
  return typeof kind === "string" && Object.hasOwn(commandEvents, kind);
}

function completeFields(kind: string, fields: Fields): boolean {
  const shape = shapes[kind] ?? revised;
  const optional = shape.optional ?? [];
  const allowed = [
    "kind",
    "commandId",
    "runId",
    ...shape.required,
    ...optional,
  ];
  const present = optional.filter((key) => fields[key] !== undefined);
  return (
    Object.keys(fields).every((key) => allowed.includes(key)) &&
    [...shape.required, ...present].every((key) =>
      (shape.validators?.[key] ?? validators[key] ?? isIdentifier)(fields[key]),
    ) &&
    (shape.groups ?? []).every((group) => complete(group, fields)) &&
    (shape.consistent?.(fields) ?? true)
  );
}

function complete(group: readonly string[], fields: Fields): boolean {
  const present = group.filter((key) => fields[key] !== undefined).length;
  return present === 0 || present === group.length;
}

function numbers(fields: Fields): Partial<Record<NumberField, number>> {
  const result: Partial<Record<NumberField, number>> = {};
  for (const name of numberFields) {
    const value = fields[name];
    if (typeof value === "number") result[name] = value;
  }
  return result;
}

function texts(fields: Fields): Partial<Record<TextField, string>> {
  const result: Partial<Record<TextField, string>> = {};
  for (const name of textFields) {
    const value = fields[name];
    if (typeof value === "string") result[name] = value;
  }
  return result;
}

function usd(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function whole(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export const recoveryBound = 10;

function positive(value: unknown): boolean {
  return whole(value) && value > 0;
}

function atMost(value: unknown, limit: number): boolean {
  return whole(value) && value <= limit;
}

function printable(value: unknown): boolean {
  return typeof value === "string" && operation.test(value);
}

function isDigest(value: unknown): boolean {
  return typeof value === "string" && digest.test(value);
}

function parsedList(text: string): readonly unknown[] | null {
  try {
    const value: unknown = JSON.parse(text);
    return Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

export function isCapabilityList(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const list = parsedList(value);
  return (
    list !== null &&
    list.length <= 64 &&
    list.every(isIdentifier) &&
    list.every(
      (item, index) => index === 0 || String(list[index - 1]) < item,
    ) &&
    JSON.stringify(list) === value
  );
}

const validators: Readonly<Record<string, (value: unknown) => boolean>> = {
  commandOutput: (value) => typeof value === "string",
  waitName: (value) =>
    typeof value === "string" && /^[A-Za-z0-9-]{1,64}$/.test(value),
  maximumWaitSeconds: (value) =>
    whole(value) && value >= 60 && value <= 2_592_000,
  pollEverySeconds: (value) => whole(value) && value >= 60 && value <= 86_400,
  expectedRevision: positive,
  expectedObservation: whole,
  generation: positive,
  attempt: positive,
  limit: positive,
  operationId: printable,
  gateKind: (value) => value === "question" || value === "approval",
  subject: isDigest,
  effectLimit: whole,
  chainLimit: (value) => whole(value) && value >= 2 && value <= 50,
  spendLimitUsd: (value) => usd(value) && value > 0,
  recordedCostUsd: usd,
  reuseBefore: positive,
  continuedFrom: isRecordKey,
  continueRequest: isDigest,
  note: isNoteText,
  noteId: isNoteId,
  title: isRunTitle,
  label: isRunLabel,
  units: whole,
  recoveryLimit: (value) => positive(value) && atMost(value, recoveryBound),
  leaseGeneration: positive,
  sourceGeneration: positive,
  capacity: positive,
  queueLimit: positive,
  queueWorkingLimit: (value) => positive(value) && atMost(value, 16),
  capabilities: isCapabilityList,
  target: printable,
  transport: printable,
  source: printable,
  payload: isDigest,
  inputDigest: isDigest,
  stageId: isCommandId,
  result: isDigest,
  resource: isRecordKey,
  outcome: (value) => typeof value === "string" && outcomes.includes(value),
  condition: (value) => typeof value === "string" && conditions.includes(value),
  expiresAt: isInstant,
  retryAt: isInstant,
  actor: isDeviceActor,
};

export function isDeviceActor(value: unknown): value is string {
  return (
    typeof value === "string" && /^device:[A-Za-z0-9_-]{1,64}$/.test(value)
  );
}

export function isIdentifier(value: unknown): value is string {
  return typeof value === "string" && identifier.test(value);
}

const plainRecord: Readonly<Record<string, unknown>> = {};

export function isRecordKey(value: unknown): value is string {
  return isIdentifier(value) && !(value in plainRecord);
}

const operationPrefixes = ["handoff:", "continue:"];

export function isCommandId(value: unknown): value is string {
  if (isRecordKey(value)) return true;
  if (typeof value !== "string") return false;
  const prefix = operationPrefixes.find((name) => value.startsWith(name));
  if (prefix === undefined) return false;
  const operationId = value.slice(prefix.length);
  return printable(operationId) && operationScope(operationId) !== null;
}
