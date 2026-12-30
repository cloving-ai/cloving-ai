export type FlagMap = Record<string, string | boolean>;

export function parseFlags(argv: readonly string[]): FlagMap {
  const flags: FlagMap = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token?.startsWith("--")) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith("--")) {
      flags[key] = true;
    } else {
      flags[key] = next;
      i += 1;
    }
  }
  return flags;
}

export function flagString(flags: FlagMap, key: string): string | null {
  const value = flags[key];
  return typeof value === "string" ? value : null;
}

function parseSingleTaskId(raw: string): string[] {
  const trimmed = raw.trim();
  if (trimmed.length === 0) throw new Error("Invalid --task: empty task ID");
  return [trimmed];
}

export function parseTaskIdsFlag(flags: FlagMap): string[] | null {
  if (flags["task"] === true) {
    throw new Error("Invalid --task: missing task ID value");
  }
  if (flags["tasks"] === true) {
    throw new Error("Invalid --tasks: missing task ID list");
  }
  const single = flagString(flags, "task");
  if (single !== null) return parseSingleTaskId(single);
  const list = flagString(flags, "tasks");
  if (list === null) return null;
  const parsed = list
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  if (parsed.length === 0) {
    throw new Error("Invalid --tasks: empty task ID list");
  }
  return parsed;
}

export function parsePositiveIntFlag(
  flags: FlagMap,
  spec: { readonly key: string; readonly fallback: number },
): number {
  const value = flags[spec.key];
  if (value === undefined) return spec.fallback;
  if (typeof value !== "string") {
    throw new Error(`Invalid --${spec.key}: expected positive integer >= 1`);
  }
  const trimmed = value.trim();
  const parsed = /^\d+$/.test(trimmed) ? Number(trimmed) : Number.NaN;
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error(
      `Invalid --${spec.key}: "${value}" (expected positive integer >= 1)`,
    );
  }
  return parsed;
}

function parseOptionalPositiveIntFlag(
  flags: FlagMap,
  key: string,
): number | null {
  if (flags[key] === undefined) return null;
  return parsePositiveIntFlag(flags, { key, fallback: 1 });
}

function parseIntFlag(
  flags: FlagMap,
  spec: { readonly key: string; readonly fallback: number },
): number {
  const value = flags[spec.key];
  if (value === undefined) return spec.fallback;
  if (typeof value !== "string") {
    throw new Error(`Invalid --${spec.key}: expected integer`);
  }
  const trimmed = value.trim();
  const parsed = /^-?\d+$/.test(trimmed) ? Number(trimmed) : Number.NaN;
  if (!Number.isSafeInteger(parsed)) {
    throw new Error(`Invalid --${spec.key}: "${value}" (expected integer)`);
  }
  return parsed;
}

function parseBoundedNumberFlag(
  flags: FlagMap,
  spec: {
    readonly key: string;
    readonly fallback: number;
    readonly min: number;
    readonly max: number;
    readonly exclusiveMin?: boolean;
  },
): number {
  const value = flags[spec.key];
  if (value === undefined) return spec.fallback;
  if (typeof value !== "string") {
    throw new Error(`Invalid --${spec.key}: expected finite number`);
  }
  const trimmed = value.trim();
  const parsed = trimmed.length > 0 ? Number(trimmed) : Number.NaN;
  const belowMin = spec.exclusiveMin ? parsed <= spec.min : parsed < spec.min;
  if (!Number.isFinite(parsed) || belowMin || parsed > spec.max) {
    throw new Error(
      `Invalid --${spec.key}: "${value}" (expected finite number in range [${String(spec.min)}, ${String(spec.max)}])`,
    );
  }
  return parsed;
}

export function parseRunNumericFlags(flags: FlagMap): {
  readonly seed: number;
  readonly temperature: number;
  readonly topP: number;
  readonly concurrency: number;
  readonly maxAttempts: number;
  readonly maxTurns: number | null;
  readonly maxTotalTokens: number;
  readonly wallTimeoutMs: number | null;
} {
  return {
    seed: parseIntFlag(flags, { key: "seed", fallback: 42 }),
    temperature: parseBoundedNumberFlag(flags, {
      key: "temperature",
      fallback: 0,
      min: 0,
      max: 2,
    }),
    topP: parseBoundedNumberFlag(flags, {
      key: "top-p",
      fallback: 1,
      min: 0,
      max: 1,
      exclusiveMin: true,
    }),
    concurrency: parsePositiveIntFlag(flags, {
      key: "concurrency",
      fallback: 2,
    }),
    maxAttempts: parsePositiveIntFlag(flags, {
      key: "max-attempts",
      fallback: 1,
    }),
    maxTurns: parseOptionalPositiveIntFlag(flags, "max-turns"),
    maxTotalTokens: parsePositiveIntFlag(flags, {
      key: "max-total-tokens",
      fallback: 200_000,
    }),
    wallTimeoutMs: parseOptionalPositiveIntFlag(flags, "wall-timeout-ms"),
  };
}
