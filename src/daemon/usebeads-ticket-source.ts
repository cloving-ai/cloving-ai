import { isInstant } from "../authority/instants.ts";
import { record } from "../protocol.ts";
import { ticketIdentifier } from "../queue-state.ts";
import { UseBeadsClient } from "../usebeads/client.ts";
import { redactToken } from "../usebeads/errors.ts";
import { resolveUseBeadsSettings } from "../usebeads/settings.ts";

export interface UseBeadsTicketLimits {
  readonly detailCharacters: number;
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

export interface UseBeadsReadyTicket {
  readonly id: string;
  readonly readyAt: string;
}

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

const skipStatuses = new Set([
  "in_progress",
  "blocked",
  "closed",
  "pinned",
  "deferred",
]);
const cancelled = "The UseBeads request was cancelled.";
const invalidReady = "The UseBeads ready response is not valid.";
const invalidBead = "The UseBeads bead response is not valid.";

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

function instant(value: unknown): string | undefined {
  return isInstant(value) ? value : undefined;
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

function closedForReady(
  fields: Readonly<Record<string, unknown>>,
  skip: ReadonlySet<string>,
): boolean {
  const id = fields["id"];
  const status = fields["status"];
  return (
    (typeof id === "string" && skip.has(id)) ||
    fields["is_blocked"] === true ||
    (typeof status === "string" && skipStatuses.has(status))
  );
}

function readyItem(
  item: unknown,
  skip: ReadonlySet<string>,
): UseBeadsReadyTicket | undefined | null {
  const fields = record(item);
  if (fields === undefined) return null;
  const id = fields["id"];
  const readyAt = instant(fields["created_at"]);
  if (
    typeof id !== "string" ||
    !ticketIdentifier.test(id) ||
    readyAt === undefined
  )
    return null;
  if (closedForReady(fields, skip)) return undefined;
  return { id, readyAt };
}

function readyItems(
  data: unknown,
  skip: ReadonlySet<string>,
): readonly UseBeadsReadyTicket[] | undefined {
  const items = record(data)?.["items"];
  if (!Array.isArray(items)) return undefined;
  const tickets: UseBeadsReadyTicket[] = [];
  for (const item of items) {
    const ticket = readyItem(item, skip);
    if (ticket === null) return undefined;
    if (ticket !== undefined) tickets.push(ticket);
  }
  return tickets;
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
  try {
    const result = await live(request.signal, () =>
      context.client.getIssue(request.ticketId),
    );
    if (result === undefined) return { kind: "failed", detail: cancelled };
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
  if (signal.aborted) return { kind: "failed", detail: cancelled };
  const timeout = AbortSignal.timeout(
    context.settings.limits.readyMilliseconds,
  );
  const bound = AbortSignal.any([signal, timeout]);
  try {
    const result = await live(bound, () =>
      context.client.ready(
        context.settings.readyLabel === undefined
          ? undefined
          : { label: context.settings.readyLabel },
      ),
    );
    if (result === undefined)
      return {
        kind: "failed",
        detail: timeout.aborted
          ? `The UseBeads ready request timed out after ${String(context.settings.limits.readyMilliseconds)} ms.`
          : cancelled,
      };
    const tickets = readyItems(
      result.data,
      skipIds(context.environment["CLOVING_SKIP_TICKETS"]),
    );
    if (tickets === undefined) return { kind: "failed", detail: invalidReady };
    return { kind: "read", tickets };
  } catch (error) {
    return { kind: "failed", detail: failureText(error, context.settings) };
  }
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
