export const commit = "a".repeat(40);
export const selection = {
  input: "ticket",
  select: "queue",
  verify: "none",
  accept: "greptile",
  merge: "green",
  partial: "queue",
  recovery: "person",
  lessons: "file",
  demo: "none",
};
export const input = {
  cycleId: "run-1",
  repository: "main-checkout",
  input: {
    ticket: {
      id: "42",
      text: "# Fix the counter\n\nGitHub issue: acme/demo#42 (open)",
    },
  },
};

type JsonValue =
  | null
  | boolean
  | number
  | string
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

export function completed(
  result: { readonly [key: string]: JsonValue } | null,
) {
  return {
    kind: "completed" as const,
    operationId: "operation",
    receipt: null,
    result: JSON.stringify(result),
  };
}

export function effects() {
  return {
    "github prepare": [completed({ lessons: { text: "", bytes: 0 } })],
    "github label": [completed({}), completed({})],
    "claude run-turn": [
      completed({ summary: "Implemented.\nTicket status: complete" }),
    ],
    "github open-pr": [completed({ number: 7, url: "pull/7", commit })],
    "github wait-review": [
      completed({ number: 7, commit, score: 5, summary: "Good", findings: [] }),
    ],
    "github merge": [completed({ number: 7, commit, merged: "merged" })],
    "github close-issue": [completed({ number: 42 })],
  };
}

export const repairVerdicts = [
  "false-red",
  "red-not-assertion",
  "skipped-test",
  "green-failed",
];

export function verificationEffects(verdicts: readonly string[]) {
  const scenario = effects();
  return {
    ...scenario,
    "claude run-turn": verdicts.map(() =>
      completed({ summary: "Implemented.\nTicket status: complete" }),
    ),
    "github open-pr": verdicts.map(() =>
      completed({ number: 7, url: "pull/7", commit }),
    ),
    "command run:red-green": verdicts.map((verdict) =>
      completed({ verdict, output: `${verdict}\nFull test output.` }),
    ),
    "claude run-turn:review": [
      completed({ summary: "Reviewed.", reviewVerdict: "accept" }),
    ],
  };
}

export function partialEffects(
  pullRequest: number,
  remaining: readonly string[],
) {
  return {
    ...effects(),
    "claude run-turn": [
      completed({
        summary: `Remaining:\n${remaining.map((item) => `- ${item}`).join("\n")}\nTicket status: partial`,
      }),
    ],
    "github open-pr": [
      completed({
        number: pullRequest,
        url: `pull/${String(pullRequest)}`,
        commit,
      }),
    ],
    "github wait-review": [
      completed({
        number: pullRequest,
        commit,
        score: 5,
        summary: "Good",
        findings: [],
      }),
    ],
    "github merge": [
      completed({ number: pullRequest, commit, merged: "merged" }),
    ],
    "github partial-issue": [completed({ ticketStatus: "partial" })],
  };
}

type EffectResult =
  | ReturnType<typeof completed>
  | {
      readonly kind: "failed";
      readonly operationId: string;
      readonly reason: string;
    };

type RequestLike = readonly unknown[];

type QuestionLike = {
  readonly kind: string;
  readonly gateId: string;
  readonly prompt: string;
};

export function editable(): Record<
  keyof ReturnType<typeof effects>,
  EffectResult[]
> {
  return effects();
}

export function failure(reason: string) {
  return { kind: "failed" as const, operationId: "failed", reason };
}

type RequestRecord = { readonly [key: string]: unknown };

function isRecord(value: unknown): value is RequestRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isQuestion(value: unknown): value is QuestionLike {
  return (
    isRecord(value) &&
    typeof value["kind"] === "string" &&
    typeof value["gateId"] === "string" &&
    typeof value["prompt"] === "string"
  );
}

export function calls(requests: readonly RequestLike[]): string[] {
  return requests.map((request) => {
    if (request[0] === "effect") {
      const effect = request[1];
      return isRecord(effect) && typeof effect["method"] === "string"
        ? effect["method"]
        : "effect";
    }
    if (request[0] === "sleep") {
      const sleep = request[1];
      return isRecord(sleep) && typeof sleep["seconds"] === "number"
        ? `sleep ${String(sleep["seconds"])}`
        : "sleep";
    }
    return String(request[0]);
  });
}

export function failingRounds(merges: readonly ReturnType<typeof completed>[]) {
  const scenario = effects();
  const rounds = merges.length;
  return {
    ...scenario,
    "claude run-turn": Array.from(
      { length: rounds },
      () => scenario["claude run-turn"][0] ?? completed(null),
    ),
    "github open-pr": Array.from(
      { length: rounds },
      () => scenario["github open-pr"][0] ?? completed(null),
    ),
    "github wait-review": Array.from(
      { length: rounds },
      () => scenario["github wait-review"][0] ?? completed(null),
    ),
    "github merge": merges,
  };
}

export const checkFailed = completed({
  reason: "check-failed",
  output: "Check output.\n",
});

export function answered(answer: string) {
  return { decision: "answered" as const, answer };
}

export function questions(requests: readonly RequestLike[]): QuestionLike[] {
  return requests.flatMap((request) =>
    request[0] === "waitForDecision" && isQuestion(request[1])
      ? [request[1]]
      : [],
  );
}

export const conflictOutput = [
  "Auto-merging src/counter.ts",
  "CONFLICT (content): Merge conflict in src/counter.ts",
  "CONFLICT (modify/delete): src/old.ts deleted in origin/main and modified in HEAD.",
  "Automatic merge failed; fix conflicts and then commit the result.",
  "src/counter.ts",
  "src/old.ts",
].join("\n");

export const conflict = completed({
  reason: "merge-conflict",
  output: conflictOutput,
});

export function retried<Value>(value: Value) {
  return [
    failure("git-call-failed"),
    failure("git-network-failed"),
    failure("github-network-failed"),
    value,
  ];
}
