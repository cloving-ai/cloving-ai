export type Fields = Readonly<Record<string, unknown>>;

export interface Shape {
  readonly required: readonly string[];
  readonly optional?: readonly string[];
  readonly groups?: readonly (readonly string[])[];
  readonly consistent?: (fields: Fields) => boolean;
  readonly validators?: Readonly<Record<string, (value: unknown) => boolean>>;
}

export const reportedOutcomes = ["completed", "failed", "stopped"];

const effectTarget = (value: unknown): boolean =>
  typeof value === "string" &&
  (value === "" || /^[\x20-\x7e]{1,512}$/.test(value));

export const effectShapes: Readonly<Record<string, Shape>> = {
  "enter-operation-work": {
    required: ["operationId", "inputDigest", "leaseGeneration", "stageId"],
    consistent: (fields) => fields["commandId"] === fields["stageId"],
  },
  "leave-operation-work": {
    required: ["operationId", "inputDigest", "leaseGeneration", "stageId"],
  },
  "request-effect": {
    required: [
      "operationId",
      "capability",
      "method",
      "target",
      "payload",
      "inputDigest",
      "units",
      "recoveryLimit",
    ],
    optional: [
      "resource",
      "transport",
      "source",
      "sourceGeneration",
      "spendLimitUsd",
      "recordedCostUsd",
    ],
    groups: [
      ["source", "sourceGeneration"],
      ["spendLimitUsd", "recordedCostUsd"],
    ],
    validators: { target: effectTarget },
    consistent: (fields) =>
      fields["target"] !== "" ||
      (fields["capability"] === "usebeads" && fields["method"] === "ready"),
  },
  "grant-lease": {
    required: ["operationId", "leaseGeneration", "expiresAt", "capacity"],
    optional: ["queueLimit", "queueWorkingLimit"],
  },
  "expire-lease": { required: ["operationId", "leaseGeneration"] },
  "report-effect": {
    required: [
      "operationId",
      "inputDigest",
      "leaseGeneration",
      "worker",
      "outcome",
    ],
    optional: ["result", "reason", "evidence", "commandOutput"],
    consistent: (fields) =>
      reportedOutcomes.includes(String(fields["outcome"])) &&
      (fields["outcome"] === "failed" ||
        (fields["result"] !== undefined) ===
          (fields["outcome"] === "completed")) &&
      (fields["reason"] !== undefined) === (fields["outcome"] === "failed"),
  },
  "record-outcome": {
    required: ["operationId", "outcome"],
    optional: [
      "leaseGeneration",
      "receipt",
      "worker",
      "result",
      "reason",
      "evidence",
      "commandOutput",
    ],
  },
};
