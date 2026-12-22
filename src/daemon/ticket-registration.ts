import { admitCompiled } from "../cli/validate.ts";
import {
  declaresQueue,
  isCommandWaits,
  workflowQueueRefusals,
  type DeclaredWorkflow,
} from "../workflow-declaration.ts";
import type {
  Resolution,
  ResolutionRequest,
  Resolver,
  WorkflowRegistration,
} from "../service/registry.ts";
import {
  mergedSkipTickets,
  ticketCommandText,
  ticketLimits,
  ticketText,
} from "./ticket-source.ts";
import { useBeadsTicketChoice } from "./usebeads-ticket-source.ts";
import { declaredInput } from "./declared-input.ts";
import { declaredManifest } from "../execution-pin.ts";
import { record } from "../protocol.ts";
import { hasTicketField, type SubmissionContract } from "../submission.ts";
import type { LocalCommands } from "../command-settings.ts";
import { issueIdentity } from "../issue-identity.ts";
import { ticketIdentifier } from "../queue-state.ts";
import { admitFeed, declaredFeed } from "./feed-registration.ts";
import {
  ticketDependencyWaits,
  TicketDependencyReadError,
} from "./ticket-dependency-waits.ts";

const defaultCapabilities = ["claude", "github"];

export type TicketRegistrations =
  | {
      readonly kind: "admitted";
      readonly registrations: readonly WorkflowRegistration[];
    }
  | { readonly kind: "rejected"; readonly detail: string };

function rejected(code: string, detail: string): Resolution {
  return { kind: "rejected", code, detail };
}

export interface TicketSource {
  readonly repository: string;
  readonly command: readonly string[] | undefined;
  readonly nextCommand?: readonly string[] | undefined;
  readonly githubCommand?: readonly string[] | undefined;
  readonly skipTickets?: readonly string[];
}

export interface TicketRegistration extends Omit<
  WorkflowRegistration,
  "manifest" | "availability" | "admission" | "feed"
> {
  readonly feedDefinition?: {
    readonly functionName: string;
    readonly effectLimit: number;
  };
  readonly functionName: string;
  readonly effectLimit: number;
  readonly capabilities?: readonly string[];
}

type UseBeadsChoice = ReturnType<typeof useBeadsTicketChoice>;

function resolved(ticketId: string, ticket: string): Resolution {
  return { kind: "resolved", input: { ticketId, ticket } };
}

async function ticket(
  source: TicketSource,
  call: {
    readonly request: ResolutionRequest;
    readonly useBeads: UseBeadsChoice;
  },
): Promise<Resolution> {
  const { request, useBeads } = call;
  const { command } = source;
  const ticketId = String(request.submission["ticket"]);
  if (ticketId === "next") return nextTicket(source, call);
  if (!ticketIdentifier.test(ticketId))
    return rejected(
      "invalid-ticket-id",
      "A ticket ID has letters, digits and the characters . _ : - only.",
    );
  if (useBeads.kind === "failed")
    return rejected("ticket-not-available", useBeads.detail);
  const native =
    useBeads.kind === "configured"
      ? await useBeads.source.read({ ticketId, signal: request.signal })
      : undefined;
  if (native !== undefined)
    return native.kind === "failed"
      ? rejected("ticket-not-available", native.detail)
      : resolved(ticketId, native.text);
  if (command === undefined)
    return rejected(
      "ticket-source-not-configured",
      "The daemon has no ticket command. Set CLOVING_TICKET_COMMAND.",
    );
  const read = await ticketText(command, { ticketId, signal: request.signal });
  if (read.kind === "failed")
    return rejected("ticket-not-available", read.detail);
  return resolved(ticketId, read.text);
}

async function nextTicket(
  source: TicketSource,
  call: {
    readonly request: ResolutionRequest;
    readonly useBeads: UseBeadsChoice;
  },
): Promise<Resolution> {
  const { request, useBeads } = call;
  const skipTickets = mergedSkipTickets(
    request.activeTickets,
    source.skipTickets,
  );
  if (useBeads.kind === "failed")
    return rejected("ticket-not-available", useBeads.detail);
  if (useBeads.kind === "configured") {
    const selected = await useBeads.source.next({
      signal: request.signal,
      skipTickets,
    });
    return selected.kind === "failed"
      ? rejected(selected.code ?? "ticket-not-available", selected.detail)
      : ticket(source, {
          request: { ...request, submission: { ticket: selected.text } },
          useBeads,
        });
  }
  if (source.nextCommand === undefined)
    return rejected(
      "next-source-not-configured",
      "The daemon has no next-ticket command. Set CLOVING_NEXT_COMMAND.",
    );
  const selected = await ticketCommandText(source.nextCommand, {
    signal: request.signal,
    skipTickets,
  });
  if (selected.kind === "failed")
    return rejected("next-ticket-not-available", selected.detail);
  if (selected.text === "")
    return rejected(
      "no-ready-ticket",
      "The next-ticket command printed no ticket ID.",
    );
  if (!ticketIdentifier.test(selected.text) || selected.text === "next")
    return rejected(
      "invalid-ticket-id",
      "The next-ticket command must print one valid ticket ID other than next.",
    );
  return ticket(source, {
    request: { ...request, submission: { ticket: selected.text } },
    useBeads,
  });
}

function ticketResolver(source: TicketSource): Resolver {
  const waits = ticketDependencyWaits(source);
  return {
    id: "ticket-command",
    version: "1",
    skippedTickets: waits.skipped,
    resolve: (request) =>
      issueTicket({ source, waits }, request).catch((error: unknown) => {
        if (!(error instanceof TicketDependencyReadError)) throw error;
        return rejected(
          "ticket-not-available",
          "The ticket dependencies could not be read. Retry this command.",
        );
      }),
  };
}

async function issueTicket(
  context: {
    readonly source: TicketSource;
    readonly waits: ReturnType<typeof ticketDependencyWaits>;
  },
  request: ResolutionRequest,
): Promise<Resolution> {
  const { source, waits } = context;
  const useBeads = useBeadsTicketChoice({
    repository: source.repository,
    limits: ticketLimits,
  });
  const skipTickets =
    request.submission["ticket"] === "next" && useBeads.kind === "unconfigured"
      ? await waits.refresh(request.signal)
      : [];
  const resolution = await ticket(
    { ...source, skipTickets },
    { request, useBeads },
  );
  if (resolution.kind === "rejected") return resolution;
  const input = record(resolution.input) ?? {};
  const identity = issueIdentity(input["ticket"]);
  if (
    (request.activeTickets ?? []).some(
      (active) =>
        active["ticketId"] === input["ticketId"] ||
        (identity !== null &&
          JSON.stringify(issueIdentity(active["ticket"])) ===
            JSON.stringify(identity)),
    )
  )
    return rejected(
      "ticket-active",
      "An active run already works on this ticket.",
    );
  const dependencies =
    useBeads.kind === "configured"
      ? []
      : await waits.check({
          ticketId: String(input["ticketId"]),
          ticket: String(input["ticket"]),
          signal: request.signal,
        });
  if (dependencies.length > 0)
    return rejected(
      "ticket-dependency-open",
      `Ticket ${String(input["ticketId"])} needs open issues: ${dependencies.map((id) => `#${id}`).join(", ")}.`,
    );
  return {
    kind: "resolved",
    input,
  };
}

export function ticketRegistrationTable(
  source: TicketSource,
  declarations: readonly DeclaredWorkflow[] = [],
): readonly TicketRegistration[] {
  return declarations.map(({ input, queue, ...declaration }) => ({
    ...declaration,
    ...declaredFeed({
      ...declaration,
      input,
      ...(queue === undefined ? {} : { queue }),
    }),
    ...(queue === undefined ? {} : { queue: declaresQueue(queue) }),
    submission: input,
    resolver: declaredResolver(source, input),
  }));
}

export function declaredResolver(
  source: TicketSource,
  contract: SubmissionContract,
): Resolver {
  const tickets = hasTicketField(contract) ? ticketResolver(source) : undefined;
  return {
    id: "declared-input",
    version: "1",
    ...(tickets?.skippedTickets === undefined
      ? {}
      : { skippedTickets: tickets.skippedTickets }),
    resolve: async (request) => {
      const resolution =
        request.source !== "feed" &&
        tickets !== undefined &&
        Object.hasOwn(request.submission, "ticket")
          ? await tickets.resolve(request)
          : undefined;
      if (resolution?.kind === "rejected") return resolution;
      const ticket =
        resolution === undefined ? undefined : (record(resolution.input) ?? {});
      const input =
        ticket === undefined
          ? request.submission
          : {
              ...request.submission,
              ticket: { id: ticket["ticketId"], text: ticket["ticket"] },
            };
      return {
        kind: "resolved",
        input: declaredInput(source.repository, {
          commandId: request.commandId,
          submission: input,
        }),
      };
    },
  };
}

export async function ticketRegistrations(
  manifests: Readonly<Record<string, string | undefined>>,
  options: {
    readonly table: readonly TicketRegistration[];
    readonly bundleDigest?: string;
    readonly commands?: LocalCommands;
  },
): Promise<TicketRegistrations> {
  const refusal = registrationRefusal(options.table, options.commands ?? {});
  if (refusal !== undefined) return { kind: "rejected", detail: refusal };
  const registrations: WorkflowRegistration[] = [];
  for (const row of options.table) {
    const {
      functionName,
      capabilities = defaultCapabilities,
      feedDefinition,
      ...registration
    } = row;
    Reflect.deleteProperty(registration, "feed");
    const manifest = manifests[functionName];
    if (manifest === undefined)
      return {
        kind: "rejected",
        detail: `Missing manifest for workflow function ${functionName}.`,
      };
    const admission = await admitCompiled(manifest, {
      file: manifest,
      capabilities,
    });
    if (admission.kind === "rejected")
      return {
        kind: "rejected",
        detail: `${admission.error.code}: ${admission.error.detail}`,
      };
    const feed = await admitFeed(manifests, {
      ...row,
      feedDefinition,
      capabilities,
      bundleDigest: options.bundleDigest,
    });
    if (feed.kind === "rejected") return feed;
    registrations.push({
      ...registration,
      ...(feed.feed === undefined ? {} : { feed: feed.feed }),
      manifest: declaredManifest(admission.manifest, {
        ...row,
        bundleDigest: options.bundleDigest,
      }),
      availability: "available",
    });
  }
  return { kind: "admitted", registrations };
}

function registrationRefusal(
  table: readonly TicketRegistration[],
  commands: LocalCommands,
): string | undefined {
  const queueRefusal = queueRegistrationRefusal(table);
  if (queueRefusal !== undefined) return queueRefusal;
  const ids = new Set<string>();
  for (const row of table) {
    if (ids.has(row.workflowId))
      return `duplicate-workflow-id: ${row.workflowId}`;
    ids.add(row.workflowId);
  }
  for (const row of table) {
    const unknown = row.handoffs?.find((target) => !ids.has(target));
    if (unknown !== undefined)
      return `unknown-handoff-target: ${row.workflowId} -> ${unknown}`;
  }
  for (const row of table) {
    const refusal = commandRegistrationRefusal(row, commands);
    if (refusal !== undefined) return refusal;
  }
  return undefined;
}

function commandRegistrationRefusal(
  row: TicketRegistration,
  commands: LocalCommands,
): string | undefined {
  if (
    Object.hasOwn(row, "commandWaits") &&
    !isCommandWaits(row.commandWaits, {
      capabilities: row.capabilities ?? defaultCapabilities,
      commands: row.commands ?? [],
    })
  )
    return `invalid-command-waits: ${row.workflowId}`;
  const unknown = row.commands?.find((name) => !Object.hasOwn(commands, name));
  return unknown === undefined
    ? undefined
    : `command-unknown: ${row.workflowId} -> ${unknown}`;
}

function queueRegistrationRefusal(
  table: readonly TicketRegistration[],
): string | undefined {
  const queued = table.filter((row) => row.queue === true);
  for (const row of queued) {
    const codes = workflowQueueRefusals({ queue: true, input: row.submission });
    if (codes.length > 0) return `${codes.join(", ")}: ${row.workflowId}`;
  }
  return undefined;
}
