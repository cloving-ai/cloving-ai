import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { isRecordKey } from "../authority/commands.ts";
import { record, type Fields } from "../protocol.ts";
import { send } from "./client.ts";
import { commandJson, runCommandRequest } from "./command-requests.ts";
import { mcpToolCall } from "./mcp-tools.ts";
import type { RunCommand } from "./runtime-invocation.ts";
import {
  actionAllowed,
  actionBody,
  type WatchActions,
} from "./watch-actions.ts";

type RunAction = (
  actions: WatchActions,
  request: IncomingMessage,
) => Promise<string | null>;

type Operation = "continue-run" | "dismiss-run" | "steer-run";

const allowedNotes: Readonly<Record<Operation, (note: unknown) => boolean>> = {
  "continue-run": (note) => note === undefined || typeof note === "string",
  "dismiss-run": (note) => note === undefined,
  "steer-run": (note) => typeof note === "string",
};

function steerFields(body: Fields): Fields | null {
  const { runId, note, commandId } = body;
  const now = body["now"] ?? false;
  if (typeof now !== "boolean") return null;
  if (commandId === undefined) return { runId, note, now };
  return isRecordKey(commandId) ? { runId, note, now, commandId } : null;
}

function bodyFields(operation: Operation, body: Fields): Fields | null {
  const { runId, note } = body;
  if (!isRecordKey(runId) || !allowedNotes[operation](note)) return null;
  if (operation === "steer-run") return steerFields(body);
  return note === undefined ? { runId } : { runId, note };
}

function runAction(operation: Operation): RunAction {
  return async (actions, request) => {
    if (!actionAllowed(actions, request)) return null;
    const fields = bodyFields(
      operation,
      record(await actionBody(request)) ?? {},
    );
    if (fields === null) return null;
    const reply = await send(actions.runtimeDirectory, {
      operation,
      parameters: { commandId: randomUUID(), ...fields },
    });
    return JSON.stringify(
      reply.kind === "result" ? reply.result : { error: reply.error },
    );
  };
}

const decisionCommands = new Set(["answer", "approve", "deny"]);

function pageText(text: unknown): boolean {
  if (text === undefined) return true;
  if (typeof text !== "string") return false;
  const size = Array.from(text.trim()).length;
  return size >= 1 && size <= 4000;
}

const decisionAction: RunAction = async (actions, request) => {
  if (!actionAllowed(actions, request)) return null;
  const { command, ...values } = record(await actionBody(request)) ?? {};
  if (typeof command !== "string" || !decisionCommands.has(command))
    return null;
  if (!pageText(values["text"])) return null;
  const call = mcpToolCall({ name: `cloving_${command}`, arguments: values });
  if (call?.kind !== "mutation") return null;
  const reply = await send(actions.runtimeDirectory, call.request);
  return JSON.stringify(commandJson(reply, { commandId: call.commandId }));
};

function commandFields(body: Fields | undefined): Fields | null {
  if (body === undefined || Object.keys(body).length !== 3) return null;
  const { runId, expectedRevision, commandId } = body;
  if (!isRecordKey(runId) || !isRecordKey(commandId)) return null;
  if (!Number.isSafeInteger(expectedRevision)) return null;
  return Number(expectedRevision) >= 1
    ? { runId, expectedRevision, commandId }
    : null;
}

function commandAction(command: RunCommand): RunAction {
  return async (actions, request) => {
    if (!actionAllowed(actions, request)) return null;
    const fields = commandFields(record(await actionBody(request)));
    if (fields === null) return null;
    const reply = await send(
      actions.runtimeDirectory,
      runCommandRequest({
        command,
        runId: String(fields["runId"]),
        expectedRevision: Number(fields["expectedRevision"]),
        commandId: String(fields["commandId"]),
      }),
    );
    return JSON.stringify(
      reply.kind === "result" ? reply.result : { error: reply.error },
    );
  };
}

function renameFields(body: Fields): Fields | null {
  const { runId, commandId, title, label, clear } = body;
  if (!isRecordKey(runId) || !isRecordKey(commandId)) return null;
  if (clear === true)
    return title === undefined && label === undefined
      ? { runId, commandId, clear }
      : null;
  if (typeof title !== "string") return null;
  if (label === undefined) return { runId, commandId, title };
  return typeof label === "string" ? { runId, commandId, title, label } : null;
}

const renameAction: RunAction = async (actions, request) => {
  if (!actionAllowed(actions, request)) return null;
  const fields = renameFields(record(await actionBody(request)) ?? {});
  if (fields === null) return null;
  const reply = await send(actions.runtimeDirectory, {
    operation: "rename-run",
    parameters: fields,
  });
  return JSON.stringify(
    reply.kind === "result" ? reply.result : { error: reply.error },
  );
};

const runActions: Readonly<Record<string, RunAction>> = {
  "/actions/continue": runAction("continue-run"),
  "/actions/decision": decisionAction,
  "/actions/dismiss": runAction("dismiss-run"),
  "/actions/drop": commandAction("drop"),
  "/actions/pause": commandAction("pause"),
  "/actions/rename": renameAction,
  "/actions/resume": commandAction("resume"),
  "/actions/steer": runAction("steer-run"),
};

export function routedRunAction(path: string): RunAction | null {
  return Object.hasOwn(runActions, path) ? (runActions[path] ?? null) : null;
}
