import { record } from "../protocol.ts";
import { UseBeadsClient, type UseBeadsQuery } from "../usebeads/client.ts";
import { redactToken } from "../usebeads/errors.ts";
import { resolveUseBeadsSettings } from "../usebeads/settings.ts";
import {
  completeReady,
  readyItems,
  readyTotal,
  type UseBeadsReadyTicket,
} from "./usebeads-ready.ts";

export interface UseBeadsTicketLimits {
  readonly detailCharacters: number;
  readonly readMilliseconds?: number;
  readonly readyMilliseconds: number;
  readonly textBytes: number;
}

export interface UseBeadsTicketRead {
  readonly kind: "read";
  readonly text: string;
}

export interface UseBeadsTicketFailure {
  readonly kind: "failed";
  readonly code?: "no-ready-ticket" | "invalid-ticket-id";
  readonly detail: string;
}

export type UseBeadsTicketResult = UseBeadsTicketRead | UseBeadsTicketFailure;

export interface UseBeadsReadyList {
  readonly kind: "read";
  readonly tickets: readonly UseBeadsReadyTicket[];
}

export type UseBeadsReadyResult = UseBeadsReadyList | UseBeadsTicketFailure;

export interface UseBeadsReadRequest {
  readonly ticketId: string;
  readonly signal: AbortSignal;
}

export interface UseBeadsNextRequest {
  readonly signal: AbortSignal;
  readonly skipTickets: readonly string[];
}

export interface UseBeadsTicketSource {
  readonly read: (
    request: UseBeadsReadRequest,
  ) => Promise<UseBeadsTicketResult>;
  readonly ready: (signal: AbortSignal) => Promise<UseBeadsReadyResult>;
  readonly next: (
    request: UseBeadsNextRequest,
  ) => Promise<UseBeadsTicketResult>;
}

export type UseBeadsTicketChoice =
  | { readonly kind: "unconfigured" }
  | { readonly kind: "failed"; readonly detail: string }
  | { readonly kind: "configured"; readonly source: UseBeadsTicketSource };

export interface UseBeadsTicketChoiceInput {
  readonly repository: string;
  readonly environment?: Readonly<NodeJS.ProcessEnv>;
  readonly limits: UseBeadsTicketLimits;
}

interface UseBeadsTicketSettings {
  readonly token: string;
  readonly tracker: string;
  readonly readyLabel: string | undefined;
  readonly limits: UseBeadsTicketLimits;
}

const cancelled = "The UseBeads request was cancelled.";
const invalidReady = "The UseBeads ready response is not valid.";
const invalidBead = "The UseBeads bead response is not valid.";
const defaultReadMilliseconds = 30_000;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function failureText(
  error: unknown,
  settings: {
    readonly token: string | undefined;
    readonly limits: UseBeadsTicketLimits;
  },
): string {
  return redactToken(messageOf(error), settings.token).slice(
    0,
    settings.limits.detailCharacters,
  );
}

function skipIds(value: string | undefined): ReadonlySet<string> {
  return new Set((value ?? "").split(/[\s,]+/).filter((entry) => entry !== ""));
}

function optionalText(value: unknown): string | undefined | null {
  if (value === undefined || value === null) return undefined;
  return typeof value === "string" ? value : null;
}

function heading(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const flattened = value.replace(/\s+/g, " ").trim();
  return flattened === "" ? undefined : flattened;
}

function optionalSection(
  prefix: string,
  text: string | undefined,
): readonly string[] {
  if (text === undefined) return [];
  const trimmed = text.trim();
  return trimmed === "" ? [] : [`${prefix}${trimmed}`];
}

function markerSafe(
  value: string | undefined | null,
): string | undefined | null {
  return typeof value === "string"
    ? value.replace(/^GitHub issue:/gm, "GitHub issue\\:")
    : value;
}

function beadText(
  data: unknown,
  context: {
    readonly ticketId: string;
    readonly tracker: string;
    readonly limits: UseBeadsTicketLimits;
  },
): UseBeadsTicketResult {
  const fields = record(data);
  const title = heading(fields?.["title"]);
  const description = markerSafe(optionalText(fields?.["description"]));
  const criteria = markerSafe(optionalText(fields?.["acceptance_criteria"]));
  if (title === undefined || description === null || criteria === null)
    return { kind: "failed", detail: invalidBead };
  const sections = [
    `# ${title}`,
    `UseBeads bead: ${context.tracker}/${context.ticketId}`,
    ...optionalSection("", description),
    ...optionalSection("## Acceptance criteria\n\n", criteria),
  ];
  const text = sections.join("\n\n");
  if (Buffer.byteLength(text) > context.limits.textBytes)
    return {
      kind: "failed",
      detail: `The ticket text has more than ${String(context.limits.textBytes)} bytes.`,
    };
  return { kind: "read", text };
}

async function live<T>(
  signal: AbortSignal,
  work: () => Promise<T>,
): Promise<T | undefined> {
  if (signal.aborted) return undefined;
  let stop: (() => void) | undefined;
  const aborted = new Promise<undefined>((resolve) => {
    stop = () => {
      resolve(undefined);
    };
    signal.addEventListener("abort", stop, { once: true });
  });
  try {
    return await Promise.race([work(), aborted]);
  } finally {
    if (stop !== undefined) signal.removeEventListener("abort", stop);
  }
}

interface UseBeadsSourceContext {
  readonly client: UseBeadsClient;
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  readonly settings: UseBeadsTicketSettings;
}

async function readIssue(
  context: UseBeadsSourceContext,
  request: UseBeadsReadRequest,
): Promise<UseBeadsTicketResult> {
  const milliseconds =
    context.settings.limits.readMilliseconds ?? defaultReadMilliseconds;
  const timeout = AbortSignal.timeout(milliseconds);
  const bound = AbortSignal.any([request.signal, timeout]);
  try {
    const result = await live(bound, () =>
      context.client.getIssue(request.ticketId),
    );
    if (result === undefined)
      return timeout.aborted
        ? {
            kind: "failed",
            detail: `The UseBeads bead request timed out after ${String(milliseconds)} ms.`,
          }
        : { kind: "failed", detail: cancelled };
    return beadText(result.data, {
      ticketId: request.ticketId,
      tracker: context.settings.tracker,
      limits: context.settings.limits,
    });
  } catch (error) {
    return { kind: "failed", detail: failureText(error, context.settings) };
  }
}

async function readReady(
  context: UseBeadsSourceContext,
  signal: AbortSignal,
): Promise<UseBeadsReadyResult> {
  const timeout = AbortSignal.timeout(
    context.settings.limits.readyMilliseconds,
  );
  const bound = AbortSignal.any([signal, timeout]);
  const query = readyQuery(context);
  const stop = () =>
    readyStopped(timeout, context.settings.limits.readyMilliseconds);
  try {
    const first = await live(bound, () => context.client.ready(query));
    if (first === undefined) return stop();
    const skip = skipIds(context.environment["CLOVING_SKIP_TICKETS"]);
    const page = readyItems(first.data, skip);
    if (page === undefined) return { kind: "failed", detail: invalidReady };
    if (!page.hasMore) return { kind: "read", tickets: page.tickets };
    const counted = await live(bound, () => context.client.readyCount(query));
    if (counted === undefined) return stop();
    const total = readyTotal(counted.data);
    if (total === undefined) return { kind: "failed", detail: invalidReady };
    if (total <= page.count) return { kind: "read", tickets: page.tickets };
    const full = await live(bound, () =>
      context.client.ready({ ...query, limit: total }),
    );
    if (full === undefined) return stop();
    const complete = completeReady(readyItems(full.data, skip));
    if (complete === undefined) return { kind: "failed", detail: invalidReady };
    return { kind: "read", tickets: complete.tickets };
  } catch (error) {
    return { kind: "failed", detail: failureText(error, context.settings) };
  }
}

function readyQuery(context: UseBeadsSourceContext): UseBeadsQuery | undefined {
  return context.settings.readyLabel === undefined
    ? undefined
    : { label: context.settings.readyLabel };
}

function readyStopped(
  timeout: AbortSignal,
  milliseconds: number,
): UseBeadsReadyResult {
  return timeout.aborted
    ? {
        kind: "failed",
        detail: `The UseBeads ready request timed out after ${String(milliseconds)} ms.`,
      }
    : { kind: "failed", detail: cancelled };
}

async function nextId(
  context: UseBeadsSourceContext,
  request: UseBeadsNextRequest,
): Promise<UseBeadsTicketResult> {
  const ready = await readReady(context, request.signal);
  if (ready.kind === "failed") return ready;
  const skip = new Set([
    ...skipIds(context.environment["CLOVING_SKIP_TICKETS"]),
    ...request.skipTickets,
  ]);
  const ticket = ready.tickets.find((entry) => !skip.has(entry.id));
  if (ticket === undefined)
    return {
      kind: "failed",
      code: "no-ready-ticket",
      detail: "The UseBeads board has no ready bead.",
    };
  if (ticket.id === "next")
    return {
      kind: "failed",
      code: "invalid-ticket-id",
      detail:
        "The ready UseBeads bead must have a valid ticket ID other than next.",
    };
  return { kind: "read", text: ticket.id };
}

function sourceFor(context: UseBeadsSourceContext): UseBeadsTicketSource {
  return {
    read: (request) => readIssue(context, request),
    ready: (signal) => readReady(context, signal),
    next: (request) => nextId(context, request),
  };
}

function environmentSettings(
  environment: Readonly<NodeJS.ProcessEnv>,
): ReturnType<typeof resolveUseBeadsSettings> {
  const value = (name: string): string | undefined => {
    const entry = environment[name];
    return entry === undefined || entry === "" ? undefined : entry;
  };
  return {
    token: value("USEBEADS_TOKEN") ?? value("USEBEADS_API_KEY"),
    tracker: value("USEBEADS_TRACKER"),
    url: value("USEBEADS_URL"),
    workerActor: undefined,
    readyLabel: undefined,
  };
}

function missingPath(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

export function useBeadsTicketChoice(
  input: UseBeadsTicketChoiceInput,
): UseBeadsTicketChoice {
  const environment = input.environment ?? process.env;
  let token: string | undefined;
  try {
    let settings: ReturnType<typeof resolveUseBeadsSettings>;
    try {
      settings = resolveUseBeadsSettings({
        environment,
        repository: input.repository,
      });
    } catch (error) {
      if (!missingPath(error)) throw error;
      settings = environmentSettings(environment);
    }
    token = settings.token;
    if (settings.token === undefined || settings.tracker === undefined)
      return { kind: "unconfigured" };
    const tracker = settings.tracker;
    const client = new UseBeadsClient({
      token: settings.token,
      tracker,
      ...(settings.url === undefined ? {} : { url: settings.url }),
      agent: settings.workerActor ?? "cloving",
    });
    return {
      kind: "configured",
      source: sourceFor({
        client,
        environment,
        settings: {
          token: settings.token,
          tracker,
          readyLabel: settings.readyLabel,
          limits: input.limits,
        },
      }),
    };
  } catch (error) {
    return {
      kind: "failed",
      detail: failureText(error, { token, limits: input.limits }),
    };
  }
}
