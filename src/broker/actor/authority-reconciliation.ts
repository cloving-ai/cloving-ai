import {
  StateMigrationError,
  type Database,
  type DeadLetterManager,
  type ReconciliationManager,
  type ReconciliationOutcome,
  type SolidObjectsRuntime,
} from "solid-objects";
import { terminal } from "../../authority/transitions.ts";
import {
  integer,
  latestSequence,
  text,
  type SqlConnection,
} from "../../storage/domain-rows.ts";
import type { Refusal } from "./authority-connection.ts";

export type MessageOutcomes = Readonly<Record<string, ReconciliationOutcome>>;

export interface Reconciler {
  readonly reconciliation: Pick<
    ReconciliationManager,
    "outcomesFor" | "instancesFor" | "statesFor"
  >;
  readonly deadLetters: Pick<DeadLetterManager, "all">;
  readonly broker: object;
}

interface Watch extends Reconciler {
  readonly database: Pick<Database, "connection">;
}

interface Delivery {
  readonly settled: boolean;
  readonly status: string;
}

const actorType = "ClovingAuthority";
const batchLimit = 1_000;
const callbackKey = /^effect:(.+):(success|failure)$/;
const finished: readonly string[] = ["completed", "rejected"];

export function reconcilerOf(
  runtime: Pick<SolidObjectsRuntime, "reconciliation" | "deadLetters">,
  broker: object,
): Reconciler {
  const { reconciliation, deadLetters } = runtime;
  return { reconciliation, deadLetters, broker };
}

export async function outcomesOf(
  reconciler: Reconciler,
  messageIds: readonly string[],
): Promise<MessageOutcomes> {
  const unique = [...new Set(messageIds)];
  const outcomes: Record<string, ReconciliationOutcome> = {};
  for (let start = 0; start < unique.length; start += batchLimit)
    Object.assign(
      outcomes,
      await reconciler.reconciliation.outcomesFor({
        messageIds: unique.slice(start, start + batchLimit),
        authorizationContext: reconciler.broker,
      }),
    );
  return outcomes;
}

export async function settledMessages(
  watch: Watch,
  messageIds: readonly string[],
): Promise<ReadonlySet<string>> {
  const outcomes = await outcomesOf(watch, messageIds);
  const retried = await outcomesOf(
    watch,
    Object.values(outcomes).flatMap((outcome) =>
      outcome.retriedMessageId === null ? [] : [outcome.retriedMessageId],
    ),
  );
  const callbacks = await callbacksOf(watch, outcomes);
  const deliveries = await watch.database.connection((connection) =>
    effectDeliveries(connection, [...new Set(callbacks.values())]),
  );
  return new Set(
    messageIds.filter((messageId) => {
      if (finishedOutcome(outcomes[messageId], retried)) return true;
      const effectId = callbacks.get(messageId);
      const delivery =
        effectId === undefined ? undefined : deliveries.get(effectId);
      if (delivery === undefined) return false;
      if (delivery.settled) return true;
      return terminal.some((candidate) => candidate === delivery.status);
    }),
  );
}

function finishedOutcome(
  outcome: ReconciliationOutcome | undefined,
  retried: MessageOutcomes,
): boolean {
  if (outcome === undefined) return false;
  if (finished.includes(outcome.status)) return true;
  const retry =
    outcome.retriedMessageId === null
      ? undefined
      : retried[outcome.retriedMessageId];
  return retry?.status === "completed";
}

function callbackOf(
  outcome: ReconciliationOutcome | undefined,
): string | undefined {
  const match = callbackKey.exec(outcome?.idempotencyKey ?? "");
  if (match === null) return undefined;
  const [, keyed = ""] = match;
  return outcome?.effectId ?? keyed;
}

async function callbacksOf(
  reconciler: Reconciler,
  outcomes: MessageOutcomes,
): Promise<ReadonlyMap<string, string>> {
  const callbacks = new Map<string, string>();
  const redriven = new Map<string, string>();
  for (const [messageId, outcome] of Object.entries(outcomes)) {
    const callback = callbackOf(outcome);
    if (callback !== undefined) callbacks.set(messageId, callback);
    else if (outcome.deadLetterId !== null)
      redriven.set(messageId, outcome.deadLetterId);
  }
  if (redriven.size === 0) return callbacks;
  const letters = await reconciler.deadLetters.all({
    authorizationContext: reconciler.broker,
  });
  const origins = new Map(
    [...redriven].flatMap(([messageId, letterId]) => {
      const letter = letters.find((item) => item.id === letterId);
      return letter === undefined ? [] : [[messageId, letter.messageId]];
    }),
  );
  const originOutcomes = await outcomesOf(reconciler, [...origins.values()]);
  for (const [messageId, origin] of origins) {
    const callback = callbackOf(originOutcomes[origin]);
    if (callback !== undefined) callbacks.set(messageId, callback);
  }
  return callbacks;
}

async function effectDeliveries(
  connection: SqlConnection,
  effectIds: readonly string[],
): Promise<ReadonlyMap<string, Delivery>> {
  if (effectIds.length === 0) return new Map();
  const rows = await connection.all(
    "SELECT d.effect_id, d.outcome IS NOT NULL AS settled, r.status FROM deliveries d JOIN outbox o ON o.operation_id = d.operation_id JOIN runs r ON r.run_id = o.run_id WHERE d.effect_id IN (SELECT value FROM json_each(?))",
    [JSON.stringify(effectIds)],
  );
  return new Map(
    rows.map((row) => [
      text(row, "effect_id"),
      { settled: integer(row, "settled") === 1, status: text(row, "status") },
    ]),
  );
}

const actorSequenceMismatch: Refusal = {
  kind: "refused",
  reason: "projection-mismatch",
  detail: "actor-sequence",
};

function incompatible(detail: string): Refusal {
  return { kind: "refused", reason: "incompatible-state-version", detail };
}

export async function storedActorRefusal(check: {
  readonly reconciler: Reconciler;
  readonly database: Pick<Database, "connection">;
  readonly actorId: string;
  readonly stateVersion: number | undefined;
}): Promise<Refusal | undefined> {
  const { reconciler, database, actorId } = check;
  const stateVersion = check.stateVersion ?? 1;
  const query = {
    actorType,
    actorIds: [actorId],
    authorizationContext: reconciler.broker,
  };
  const instances = await reconciler.reconciliation.instancesFor(query);
  const stored = instances[actorId]?.stateVersion ?? stateVersion;
  if (stored > stateVersion)
    return incompatible(
      `stored state version ${String(stored)} is newer than code version ${String(stateVersion)}`,
    );
  let states: Readonly<Record<string, unknown>>;
  try {
    states = await reconciler.reconciliation.statesFor(query);
  } catch (error) {
    if (error instanceof StateMigrationError)
      return incompatible(error.message);
    throw error;
  }
  const state = states[actorId];
  const sequence = state === undefined ? 0 : integer(state, "sequence");
  const latest = await database.connection(latestSequence);
  return sequence === latest ? undefined : actorSequenceMismatch;
}
