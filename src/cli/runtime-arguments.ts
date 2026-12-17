import { isRecordKey } from "../authority/commands.ts";
import { scheduleInvocation } from "./schedule-arguments.ts";
import { queueInvocation } from "./queue-arguments.ts";
import { continueInvocation } from "./continue-arguments.ts";
import { restartInvocation } from "./restart-arguments.ts";
import { renameInvocation } from "./rename-arguments.ts";
import {
  argumentRules,
  type DecisionCommand,
  type RunCommand,
  type RunSource,
  type RuntimeInvocation,
  type RuntimeRequest,
} from "./runtime-invocation.ts";

type Outcome = RuntimeInvocation | string;

interface Shape {
  readonly subject: "required" | "optional" | "none";
  readonly required: readonly string[];
  readonly allowed: (request: RuntimeRequest) => readonly string[];
  readonly build: (request: RuntimeRequest) => Outcome;
}

interface Range {
  readonly minimum: number;
  readonly maximum: number;
}

const wholeNumber = /^(?:0|[1-9][0-9]*)$/;
const invalid = Symbol("invalid");
const sequences = { minimum: 0, maximum: Number.MAX_SAFE_INTEGER };
const bindingOptions = ["expected-revision", "generation", "subject-digest"];
const mutationOptions = ["command-id", "json"];

const { identifier, decisionReference, sha256Digest, revisions } =
  argumentRules;

const shapes: ReadonlyMap<string, Shape> = new Map<string, Shape>([
  [
    "run",
    {
      subject: "required",
      required: [],
      allowed: () => ["prompt", "input", "ticket", "next", ...mutationOptions],
      build: run,
    },
  ],
  [
    "status",
    {
      subject: "optional",
      required: [],
      allowed: statusOptions,
      build: status,
    },
  ],
  [
    "questions",
    {
      subject: "optional",
      required: [],
      allowed: () => ["json"],
      build: questions,
    },
  ],
  ["answer", decisionShape("answer")],
  ["approve", decisionShape("approve")],
  ["deny", decisionShape("deny")],
  ["pause", runCommandShape("pause")],
  ["resume", runCommandShape("resume")],
  ["drop", runCommandShape("drop")],
  [
    "dismiss",
    {
      subject: "required",
      required: [],
      allowed: () => mutationOptions,
      build: dismiss,
    },
  ],
  [
    "steer",
    {
      subject: "required",
      required: ["text"],
      allowed: () => ["text", "now", "from", ...mutationOptions],
      build: steer,
    },
  ],
  [
    "rename",
    {
      subject: "required",
      required: [],
      allowed: () => ["title", "label", "clear", ...mutationOptions],
      build: renameInvocation,
    },
  ],
  [
    "events",
    {
      subject: "optional",
      required: [],
      allowed: eventOptions,
      build: events,
    },
  ],
  ["report", noSubjectShape(["since", "json"], report)],
  [
    "reload",
    noSubjectShape(["json"], (request) => ({
      kind: "reload",
      json: given(request, "json"),
    })),
  ],
  ["watch", noSubjectShape(["port", "workspace"], watch)],
]);

function noSubjectShape(
  allowed: readonly string[],
  build: Shape["build"],
): Shape {
  return { subject: "none", required: [], allowed: () => allowed, build };
}

type Parser = (request: RuntimeRequest) => Outcome;

const ownParsers = new Map<string, Parser>([
  ["schedule", scheduleInvocation],
  ["queue", queueInvocation],
  ["restart", restartInvocation],
]);

export function isRuntimeCommand(command: string): boolean {
  return ownParsers.has(command) || shapes.has(command);
}

export function runtimeInvocation(request: RuntimeRequest): Outcome {
  const shape = shapes.get(request.command);
  if (!isRuntimeCommand(request.command)) return "unknown-command";
  const names = request.options
    .map((option) => option.name)
    .filter((name) => name !== "set");
  if (new Set(names).size !== names.length) return "repeated-option";
  if (names.includes("help"))
    return { kind: "command-help", command: request.command };
  const parser = ownParsers.get(request.command);
  if (parser !== undefined) return parser(request);
  if (request.command === "run" && request.positionals[0] === "continue")
    return continueInvocation({
      ...request,
      positionals: request.positionals.slice(1),
    });
  if (shape === undefined) return "unknown-command";
  return shapeFailure(shape, request) ?? shape.build(request);
}

function shapeFailure(
  shape: Shape,
  request: RuntimeRequest,
): string | undefined {
  const names = request.options.map((option) => option.name);
  const allowed = shape.allowed(request);
  const count = request.positionals.length;
  if (names.some((name) => !allowed.includes(name))) return "unexpected-option";
  if (shape.subject === "required" && count === 0) return "missing-argument";
  if (count > (shape.subject === "none" ? 0 : 1)) return "unexpected-argument";
  if (shape.required.some((name) => !names.includes(name)))
    return "missing-option";
  return undefined;
}

function decisionShape(command: DecisionCommand): Shape {
  const required =
    command === "answer" ? [...bindingOptions, "text"] : bindingOptions;
  const optional = command === "deny" ? ["text"] : [];
  return {
    subject: "required",
    required,
    allowed: () => [...required, ...optional, ...mutationOptions],
    build: (request) => decision(command, request),
  };
}

function runCommandShape(command: RunCommand): Shape {
  return {
    subject: "required",
    required: ["expected-revision"],
    allowed: () => ["expected-revision", ...mutationOptions],
    build: (request) => runCommand(command, request),
  };
}

function statusOptions(request: RuntimeRequest): readonly string[] {
  return request.positionals.length === 0
    ? ["active", "limit", "after", "json"]
    : ["json"];
}

function eventOptions(request: RuntimeRequest): readonly string[] {
  return given(request, "follow")
    ? ["after", "follow", "json"]
    : ["after", "limit", "follow", "json"];
}

function given(request: RuntimeRequest, name: string): boolean {
  return request.options.some((option) => option.name === name);
}

function valueOf(request: RuntimeRequest, name: string): string | undefined {
  return request.options.find((option) => option.name === name)?.value;
}

function blank(value: string | undefined): boolean {
  return value?.trim() === "";
}

function matching(
  value: string | undefined,
  pattern: RegExp,
): string | null | typeof invalid {
  if (value === undefined) return null;
  return pattern.test(value) ? value : invalid;
}

function key(value: string | undefined): string | null | typeof invalid {
  if (value === undefined) return null;
  return isRecordKey(value) ? value : invalid;
}

function whole(
  value: string | undefined,
  range: Range,
): number | null | typeof invalid {
  if (value === undefined) return null;
  if (!wholeNumber.test(value)) return invalid;
  const number = Number(value);
  return number >= range.minimum && number <= range.maximum ? number : invalid;
}

function inputSource(request: RuntimeRequest): RunSource | string {
  const prompt = valueOf(request, "prompt");
  const input = valueOf(request, "input");
  const ticket = valueOf(request, "ticket");
  const next = given(request, "next");
  const sources = [prompt, input, ticket].filter(
    (value) => value !== undefined,
  );
  if (sources.length + Number(next) > 1) return "conflicting-input-sources";
  if (prompt !== undefined) return { kind: "prompt", text: prompt };
  if (input !== undefined) return { kind: "input", file: input };
  if (ticket !== undefined) return { kind: "ticket", id: ticket };
  if (next) return { kind: "ticket", id: "next" };
  return "missing-input-source";
}

function run(request: RuntimeRequest): Outcome {
  const source = inputSource(request);
  if (typeof source === "string") return source;
  if (blank(valueOf(request, "prompt"))) return "empty-prompt";
  const workflowId = matching(request.positionals[0], identifier);
  const commandId = key(valueOf(request, "command-id"));
  const unusable =
    typeof workflowId !== "string" ||
    key(valueOf(request, "ticket")) === invalid;
  if (unusable || commandId === invalid) return "invalid-option-value";
  const json = given(request, "json");
  return { kind: "run", workflowId, source, commandId, json };
}

function status(request: RuntimeRequest): Outcome {
  const runId = key(request.positionals[0]);
  const limit = whole(valueOf(request, "limit"), { minimum: 1, maximum: 500 });
  const after = matching(valueOf(request, "after"), identifier);
  if (runId === invalid || limit === invalid || after === invalid)
    return "invalid-option-value";
  const active = given(request, "active");
  const json = given(request, "json");
  return { kind: "status", runId, limit, after, active, json };
}

function watch(request: RuntimeRequest): Outcome {
  const port = whole(valueOf(request, "port"), { minimum: 0, maximum: 65535 });
  if (port === invalid) return "invalid-option-value";
  return {
    kind: "watch",
    port,
    json: false,
    ...(given(request, "workspace") ? { workspace: true } : {}),
  };
}

function questions(request: RuntimeRequest): Outcome {
  const runId = key(request.positionals[0]);
  if (runId === invalid) return "invalid-option-value";
  return { kind: "questions", runId, json: given(request, "json") };
}

function decision(command: DecisionCommand, request: RuntimeRequest): Outcome {
  const answer = valueOf(request, "text");
  if (blank(answer)) return "empty-prompt";
  const reference = matching(request.positionals[0], decisionReference);
  const expectedRevision = whole(
    valueOf(request, "expected-revision"),
    revisions,
  );
  const generation = whole(valueOf(request, "generation"), revisions);
  const subjectDigest = matching(
    valueOf(request, "subject-digest"),
    sha256Digest,
  );
  const commandId = key(valueOf(request, "command-id"));
  if (
    typeof reference !== "string" ||
    typeof expectedRevision !== "number" ||
    typeof generation !== "number" ||
    typeof subjectDigest !== "string" ||
    commandId === invalid
  )
    return "invalid-option-value";
  const subject = { command, reference, text: answer ?? null };
  const binding = { expectedRevision, generation, subjectDigest };
  const json = given(request, "json");
  return { kind: "decision", ...subject, ...binding, commandId, json };
}

function dismiss(request: RuntimeRequest): Outcome {
  const runId = key(request.positionals[0]);
  const commandId = key(valueOf(request, "command-id"));
  if (typeof runId !== "string" || commandId === invalid)
    return "invalid-option-value";
  return { kind: "dismiss", runId, commandId, json: given(request, "json") };
}

function steer(request: RuntimeRequest): Outcome {
  const runId = key(request.positionals[0]);
  const commandId = key(valueOf(request, "command-id"));
  if (typeof runId !== "string" || commandId === invalid)
    return "invalid-option-value";
  const from = valueOf(request, "from");
  return {
    kind: "steer",
    runId,
    text: valueOf(request, "text") ?? "",
    now: given(request, "now"),
    ...(from === undefined ? {} : { from }),
    commandId,
    json: given(request, "json"),
  };
}

function runCommand(command: RunCommand, request: RuntimeRequest): Outcome {
  const runId = key(request.positionals[0]);
  const expectedRevision = whole(
    valueOf(request, "expected-revision"),
    revisions,
  );
  const commandId = key(valueOf(request, "command-id"));
  if (
    typeof runId !== "string" ||
    typeof expectedRevision !== "number" ||
    commandId === invalid
  )
    return "invalid-option-value";
  const json = given(request, "json");
  return {
    kind: "run-command",
    command,
    runId,
    expectedRevision,
    commandId,
    json,
  };
}

function events(request: RuntimeRequest): Outcome {
  const runId = key(request.positionals[0]);
  const after = whole(valueOf(request, "after"), sequences);
  const limit = whole(valueOf(request, "limit"), { minimum: 1, maximum: 1000 });
  if (runId === invalid || after === invalid || limit === invalid)
    return "invalid-option-value";
  const follow = given(request, "follow");
  const json = given(request, "json");
  return { kind: "events", runId, after: after ?? 0, limit, follow, json };
}

function report(request: RuntimeRequest): Outcome {
  const since = whole(valueOf(request, "since"), { minimum: 1, maximum: 168 });
  if (since === invalid) return "invalid-option-value";
  return { kind: "report", since: since ?? 24, json: given(request, "json") };
}
