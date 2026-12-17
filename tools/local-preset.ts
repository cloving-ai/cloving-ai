import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { record, type Fields } from "../src/protocol.ts";
import { projectRoot } from "./project-configuration.ts";

export async function applyLocalPreset(input: {
  readonly folder: string;
  readonly id: string;
}): Promise<void> {
  const root = join(input.folder, input.id);
  const feed = declaredFeed(await readFile(root + ".declaration.json", "utf8"));
  await writeChanged(root + ".ts", (text) => localWorkflow({ text, feed }));
  await writeChanged(root + ".declaration.json", localDeclaration);
  await writeChanged(join(root, "accept.ts"), localAccept);
  await writeChanged(join(root, "recovery.ts"), localRecovery);
  await writeChanged(join(root, "lessons.ts"), localLessons);
  await writeChanged(join(root, "scenarios.ts"), localSelection);
  await writeFile(join(input.folder, `${input.id}.test.ts`), localWorkflowTest);
}

async function writeChanged(
  path: string,
  change: (text: string) => string,
): Promise<void> {
  await writeFile(path, change(await readFile(path, "utf8")));
}

function swap(input: {
  readonly text: string;
  readonly from: string;
  readonly to: string;
}): string {
  if (!input.text.includes(input.from))
    throw new Error("local-preset-mismatch");
  return input.text.replace(input.from, input.to);
}

function declaredFeed(text: string): string {
  const parsed: unknown = JSON.parse(text);
  const workflow = record(record(parsed)?.["workflow"]);
  const feed = record(workflow?.["queue"])?.["feed"];
  if (typeof feed !== "string") throw new Error("local-preset-mismatch");
  return feed;
}

function localWorkflow(input: {
  readonly text: string;
  readonly feed: string;
}): string {
  const next = workflowEdits.reduce(
    (current, [from, to]) => swap({ text: current, from, to }),
    withoutFeed(input),
  );
  if ([input.feed, ...workflowMarkers].some((marker) => next.includes(marker)))
    throw new Error("local-preset-mismatch");
  return next;
}

const functionEnd = "\n}\n";

function withoutFeed(input: {
  readonly text: string;
  readonly feed: string;
}): string {
  const { text, feed } = input;
  const start = text.indexOf(`\nexport async function ${feed}() {\n`);
  const end = text.indexOf(functionEnd, start);
  if (start === -1 || end === -1) throw new Error("local-preset-mismatch");
  return text.slice(0, start) + text.slice(end + functionEnd.length);
}

const workflowEdits: readonly (readonly [string, string])[] = [
  [
    'import {\n  issuePayload,\n  mergedReady,\n  continuedCursor,\n  completedFeedText,\n} from "./develop/feed-read.ts";\n',
    "",
  ],
  [
    'import { readyIssuePageOf, blockerStatesOf } from "./develop/feed-results.ts";\n',
    "",
  ],
  [
    'import { protectedEffect } from "cloving/workflows/steps/protected-effect";\n',
    "",
  ],
  [
    'import {\n  blockerNumbersOf,\n  selected,\n  type BlockerState,\n  type ReadyIssue,\n} from "./develop/feed-selection.ts";\n',
    "",
  ],
  [
    'import { preparePull, labelTicket, blockTicket } from "./develop/pull.ts";\nimport { developRound } from "./develop/round.ts";\n',
    'import { localRound as developRound } from "./develop/local.ts";\n',
  ],
  [
    "const input = await preparePull(ticketInput(request));",
    "const input = promptInput(request);",
  ],
  ["  ticketInput,\n", "  promptInput,\n"],
  [
    '  const started = await labelTicket(input, { key: "start", round: 1 });\n  if (started !== null) return started;\n  let endingRound = 1;\n',
    "",
  ],
  ["        endingRound = round;\n", ""],
  [
    '  if (failure !== null || outcome?.kind === "blocked")\n    failure = await blockTicket(input, { round: endingRound, failure });\n',
    "",
  ],
];

const workflowMarkers = [
  "protectedEffect",
  "/feed-",
  "preparePull",
  "ticketInput",
  "blockTicket",
  "labelTicket",
  "endingRound",
];

function localDeclaration(text: string): string {
  const parsed: unknown = JSON.parse(text);
  const workflow = record(parsed);
  const body = record(workflow?.["workflow"]);
  const input = record(body?.["input"]);
  if (workflow === undefined || body === undefined || input === undefined)
    throw new Error("local-preset-mismatch");
  return (
    JSON.stringify(
      {
        ...workflow,
        workflow: {
          ...withoutQueue(body),
          capabilities: ["claude"],
          input: { ...input, fields: { prompt: { type: "string" } } },
        },
        methods: { claude: ["run-turn"] },
      },
      null,
      2,
    ) + "\n"
  );
}

function withoutQueue(body: Fields): Fields {
  return Object.fromEntries(
    Object.entries(body).filter(([key]) => key !== "queue"),
  );
}

function localAccept(text: string): string {
  return swap({
    text: swap({
      text,
      from: 'import { reviewByAgent } from "cloving/workflows/steps/review-by-agent";',
      to: 'import { reviewByPerson } from "cloving/workflows/steps/review-by-person";',
    }),
    from: `  return await reviewByAgent({
    subject: subject,
    reviewer: { kind: "greptile" },
  });`,
    to: "  return await reviewByPerson({ subject });",
  });
}

function localRecovery(text: string): string {
  return swap({
    text,
    from: 'export const recovery = "person" as "person" | "stop";',
    to: 'export const recovery = "stop" as "person" | "stop";',
  });
}

function localLessons(text: string): string {
  return swap({
    text,
    from: 'export const lessons = "file" as LessonsMode;',
    to: 'export const lessons = "none" as LessonsMode;',
  });
}

function localSelection(text: string): string {
  return swap({
    text,
    from: `export const selection = {
  input: "ticket",
  select: "queue",
  verify: "none",
  accept: "greptile",
  merge: "green",
  partial: "queue",
  recovery: "person",
  lessons: "file",
  demo: "none",
};`,
    to: `export const selection = {
  input: "task-text",
  select: "person",
  verify: "none",
  accept: "person",
  merge: "local",
  partial: "person",
  recovery: "stop",
  lessons: "none",
  demo: "none",
};`,
  });
}

const localWorkflowTest = `import assert from "node:assert/strict";
import { test } from "node:test";
import { fakeStepBridge } from "cloving/workflows/testing";
import { develop } from "./develop.ts";

const commit = "a".repeat(40);
const task = {
  cycleId: "run-1",
  repository: "main-checkout",
  input: { prompt: "Add a test for the date parser" },
};

await test("a ticket input stops before an effect", async () => {
  using bridge = fakeStepBridge({});
  await assert.rejects(
    develop({
      cycleId: "run-1",
      repository: "main-checkout",
      input: { ticket: { id: "42", text: "Fix the counter" } },
    }),
    { message: "prompt-input-required" },
  );
  assert.deepEqual(bridge.requests, []);
});

await test("an approved local change hands off without GitHub", async () => {
  using bridge = fakeStepBridge({
    effects: {
      "claude run-turn": [
        {
          kind: "completed",
          operationId: "operation",
          receipt: null,
          result: JSON.stringify({
            summary: "Implemented.\\nTicket status: complete",
            commit,
            uncommitted: [],
          }),
        },
      ],
    },
    decisions: [{ decision: "approved", answer: null }],
  });
  assert.deepEqual(await develop(task), {
    kind: "handoff_requested",
    cycleId: "run-1",
    promotionId: \`local-\${commit}\`,
    ticketStatus: "complete",
  });
  assert.deepEqual(
    bridge.requests.flatMap((request) =>
      request[0] === "effect"
        ? [request[1].capability + " " + request[1].method]
        : [],
    ),
    ["claude run-turn"],
  );
});
`;

export async function developWorkflowState(
  repository: string,
): Promise<"absent" | "local" | "other"> {
  const folder = join(await projectRoot(repository), ".cloving", "workflows");
  const names = await readdir(folder).catch(() => []);
  if (
    !names.some((name) =>
      /^develop(\.(ts|test\.ts|declaration\.json))?$/.test(name),
    )
  )
    return "absent";
  return (await localDevelop(folder)) ? "local" : "other";
}

async function localDevelop(folder: string): Promise<boolean> {
  const declaration = await readFile(
    join(folder, "develop.declaration.json"),
    "utf8",
  ).catch(() => "");
  const scenarios = await readFile(
    join(folder, "develop", "scenarios.ts"),
    "utf8",
  ).catch(() => "");
  let parsed: unknown;
  try {
    parsed = JSON.parse(declaration);
  } catch {
    return false;
  }
  const workflow = record(record(parsed)?.["workflow"]);
  const fields = record(record(workflow?.["input"])?.["fields"]);
  return (
    workflow !== undefined &&
    workflow["queue"] === undefined &&
    record(fields?.["prompt"]) !== undefined &&
    /input\s*:\s*["']task-text["']/.test(scenarios) &&
    /merge\s*:\s*["']local["']/.test(scenarios)
  );
}
