import { record } from "../protocol.ts";

export interface TripwireMetrics {
  readonly escalationRate?: {
    readonly rolling50Rate?: number;
    readonly rolling20Rate?: number;
  };
  readonly regression?: {
    readonly passRateDeltaPp?: number;
    readonly scopeViolations?: number;
    readonly testIntegrityViolations?: number;
    readonly unsafeWriteViolations?: number;
  };
  readonly citationAccuracy?: {
    readonly verbatimUrlRate?: number;
    readonly wrongUrlRate?: number;
  };
  readonly latency?: {
    readonly warmMedianTtftMs?: number;
    readonly warmP95TtftMs?: number;
    readonly timeoutFailOpenRate?: number;
  };
  readonly omlxStability?: {
    readonly memoryGuardErrors10m?: number;
    readonly streamTruncatedErrors10m?: number;
    readonly batchingErrors10m?: number;
  };
  readonly cost?: {
    readonly maxSingleEscalationUsd?: number;
    readonly rollingFrontierSpendUsd?: number;
    readonly alwaysFrontierBaselineUsd?: number;
  };
  readonly privacy?: {
    readonly privacyBypassCount?: number;
    readonly secretLeakCount?: number;
  };
}

const knownMetricSections: ReadonlySet<string> = new Set([
  "escalationRate",
  "regression",
  "citationAccuracy",
  "latency",
  "omlxStability",
  "cost",
  "privacy",
]);

export function checkedMetricNumber(
  value: unknown,
  spec: { readonly label: string; readonly sign: "non-negative" | "signed" },
): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value))
    throw new Error(`invalid-tripwire-metrics: ${spec.label}`);
  if (spec.sign === "non-negative" && value < 0)
    throw new Error(`invalid-tripwire-metrics: negative value ${spec.label}`);
  return value;
}

function pickSection<K extends string>(
  root: Readonly<Record<string, unknown>>,
  spec: {
    readonly section: string;
    readonly keys: readonly K[];
    readonly signedKeys?: readonly K[];
  },
): Partial<Record<K, number>> | undefined {
  const rawSection = root[spec.section];
  if (rawSection === undefined) return undefined;
  const section = record(rawSection);
  if (section === undefined)
    throw new Error(`invalid-tripwire-metrics: ${spec.section}`);
  const allowedKeys = new Set<string>(spec.keys);
  for (const key of Object.keys(section)) {
    if (!allowedKeys.has(key))
      throw new Error(
        `invalid-tripwire-metrics: unknown key ${spec.section}.${key}`,
      );
  }
  const signed = new Set<string>(spec.signedKeys ?? []);
  const picked: Partial<Record<K, number>> = {};
  for (const key of spec.keys) {
    const value = checkedMetricNumber(section[key], {
      label: `${spec.section}.${key}`,
      sign: signed.has(key) ? "signed" : "non-negative",
    });
    if (value !== undefined) picked[key] = value;
  }
  return picked;
}

function parseRootRecord(raw: unknown): Readonly<Record<string, unknown>> {
  const root = record(raw);
  if (root === undefined) throw new Error("invalid-tripwire-metrics: root");
  for (const key of Object.keys(root)) {
    if (!knownMetricSections.has(key))
      throw new Error(`invalid-tripwire-metrics: unknown section ${key}`);
  }
  return root;
}

export function parseTripwireMetrics(raw: unknown): TripwireMetrics {
  const root = parseRootRecord(raw);
  const escalationRate = pickSection(root, {
    section: "escalationRate",
    keys: ["rolling50Rate", "rolling20Rate"],
  });
  const regression = pickSection(root, {
    section: "regression",
    keys: [
      "passRateDeltaPp",
      "scopeViolations",
      "testIntegrityViolations",
      "unsafeWriteViolations",
    ],
    signedKeys: ["passRateDeltaPp"],
  });
  const citationAccuracy = pickSection(root, {
    section: "citationAccuracy",
    keys: ["verbatimUrlRate", "wrongUrlRate"],
  });
  const latency = pickSection(root, {
    section: "latency",
    keys: ["warmMedianTtftMs", "warmP95TtftMs", "timeoutFailOpenRate"],
  });
  const omlxStability = pickSection(root, {
    section: "omlxStability",
    keys: [
      "memoryGuardErrors10m",
      "streamTruncatedErrors10m",
      "batchingErrors10m",
    ],
  });
  const cost = pickSection(root, {
    section: "cost",
    keys: [
      "maxSingleEscalationUsd",
      "rollingFrontierSpendUsd",
      "alwaysFrontierBaselineUsd",
    ],
  });
  const privacy = pickSection(root, {
    section: "privacy",
    keys: ["privacyBypassCount", "secretLeakCount"],
  });
  return {
    ...(escalationRate === undefined ? {} : { escalationRate }),
    ...(regression === undefined ? {} : { regression }),
    ...(citationAccuracy === undefined ? {} : { citationAccuracy }),
    ...(latency === undefined ? {} : { latency }),
    ...(omlxStability === undefined ? {} : { omlxStability }),
    ...(cost === undefined ? {} : { cost }),
    ...(privacy === undefined ? {} : { privacy }),
  };
}
