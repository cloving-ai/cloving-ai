import { isCommandId } from "../authority/commands.ts";
import {
  noteAuthor,
  noteAuthorLimit,
  noteLimit,
  noteRefusal,
  noteText,
} from "../authority/notes.ts";
import type { RunRecord } from "../broker/actor/authority-queries.ts";
import { operationDigest } from "../broker/operation-digest.ts";
import type { Fields, Reply } from "../protocol.ts";
import {
  committed,
  failed,
  invalidRequest,
  isIdentifier,
  publicReceipt,
  rejection,
  result,
  type ServiceContext,
} from "./replies.ts";

interface Identity {
  readonly runId: string;
  readonly commandId: string;
}

interface SteerRequest extends Identity {
  readonly note: string;
  readonly now: boolean;
  readonly from?: string;
}

function invalidNote(identity: Identity): Reply {
  return failed("invalid-note", {
    ...identity,
    detail: `A note has 1 to ${String(noteLimit)} characters after the spaces at its start and end are removed.`,
  });
}

function invalidAuthor(): Reply {
  return invalidRequest(
    `The name in from has 1 to ${String(noteAuthorLimit)} characters of plain text on one line after the spaces at its start and end are removed.`,
  );
}

function authorOf(request: Pick<SteerRequest, "from">): {
  readonly from?: string;
} {
  return request.from === undefined ? {} : { from: request.from };
}

async function replayedNote(
  context: ServiceContext,
  request: SteerRequest,
): Promise<Reply | undefined> {
  const { runId, commandId, note } = request;
  const existing = await context.authority.queries.receipt(commandId);
  if (existing === undefined) return undefined;
  const { command } = existing;
  if (
    command.kind !== "note-run" ||
    command.runId !== runId ||
    command.note !== note ||
    command.from !== request.from
  )
    return failed("conflicting-command", {
      commandId,
      detail: "The command ID is known with a different request.",
    });
  return result("run-noted", {
    runId,
    commandId,
    noteId: command.noteId,
    ...authorOf(request),
    replayed: true,
    receipt: publicReceipt(existing),
  });
}

function runRefusal(
  run: RunRecord | undefined,
  identity: Identity,
): Reply | undefined {
  if (run === undefined)
    return failed("unknown-run", {
      ...identity,
      detail: `No run has the ID ${identity.runId}.`,
    });
  const refusal = noteRefusal(run.status);
  if (refusal === undefined) return undefined;
  return failed(refusal.code, { ...identity, detail: refusal.detail });
}

async function delivery(
  context: ServiceContext,
  request: SteerRequest & { readonly noteId: string },
): Promise<Fields> {
  if (!request.now) return { delivery: "queued" };
  const steering = context.turnSteering;
  if (steering === undefined)
    return { delivery: "queued", reason: "no-open-turn" };
  return {
    ...(await steering.steer({
      runId: request.runId,
      noteId: request.noteId,
      text: request.note,
    })),
  };
}

async function notedReply(
  context: ServiceContext,
  noted: SteerRequest & {
    readonly noteId: string;
    readonly duplicate: boolean;
  },
): Promise<Reply> {
  const { runId, commandId, noteId, duplicate } = noted;
  const stored = await context.authority.queries.receipt(commandId);
  if (stored === undefined)
    return failed("authority-unavailable", { commandId, runId });
  return result("run-noted", {
    runId,
    commandId,
    noteId,
    ...authorOf(noted),
    ...(duplicate ? {} : await delivery(context, noted)),
    replayed: duplicate,
    receipt: publicReceipt(stored),
  });
}

function parsedSteer(
  parameters: Fields,
): { readonly request: SteerRequest } | { readonly refused: Reply } {
  const { runId, commandId } = parameters;
  const now = parameters["now"] ?? false;
  if (
    !isIdentifier(runId) ||
    !isCommandId(commandId) ||
    typeof now !== "boolean"
  )
    return { refused: invalidRequest("The steer request is not valid.") };
  const note = noteText(parameters["note"]);
  if (note === undefined) return { refused: invalidNote({ runId, commandId }) };
  const request = { runId, commandId, note, now };
  if (parameters["from"] === undefined) return { request };
  const from = noteAuthor(parameters["from"]);
  return from === undefined
    ? { refused: invalidAuthor() }
    : { request: { ...request, from } };
}

export async function steerRun(
  context: ServiceContext,
  parameters: Fields,
): Promise<Reply> {
  const parsed = parsedSteer(parameters);
  if ("refused" in parsed) return parsed.refused;
  const { request } = parsed;
  const { runId, commandId, note } = request;
  const replayed = await replayedNote(context, request);
  if (replayed !== undefined) return replayed;
  const refused = runRefusal(
    await context.authority.queries.run(runId),
    request,
  );
  if (refused !== undefined) return refused;
  const noteId = `note-${operationDigest(commandId).slice(0, 32)}`;
  const receipt = await context.gateway.execute({
    principal: "operator",
    command: {
      kind: "note-run",
      commandId,
      runId,
      noteId,
      note,
      source: "steer",
      ...authorOf(request),
    },
  });
  if (!committed(receipt)) return rejection(receipt, { commandId, runId });
  return notedReply(context, {
    ...request,
    noteId,
    duplicate: receipt.kind === "duplicate",
  });
}
