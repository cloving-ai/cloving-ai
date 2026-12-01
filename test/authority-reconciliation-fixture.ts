import assert from "node:assert/strict";
import { join } from "node:path";
import type {
  Database,
  DeadLetter,
  JsonObject,
  ReconciliationInstanceSummary,
  ReconciliationOutcome,
} from "solid-objects";
import { sqlite } from "solid-objects/database/sqlite";
import type { Reconciler } from "../src/broker/actor/authority-reconciliation.ts";
import { temporaryDirectory } from "./authority-store-fixture.ts";

export interface World {
  readonly outcomes?: Readonly<Record<string, ReconciliationOutcome>>;
  readonly letters?: readonly DeadLetter[];
  readonly instances?: Readonly<Record<string, ReconciliationInstanceSummary>>;
  readonly states?: Readonly<Record<string, JsonObject>> | Error;
}

export interface Observed {
  readonly reconciler: Reconciler;
  readonly calls: string[];
  readonly batches: (readonly string[])[];
  readonly connections: { open: number };
}

export function outcome(
  fields: Partial<ReconciliationOutcome>,
): ReconciliationOutcome {
  return {
    status: "completed",
    error: undefined,
    rejection: undefined,
    attempts: 1,
    retriedMessageId: null,
    deadLetterId: null,
    idempotencyKey: null,
    effectId: null,
    ...fields,
  };
}

export function letter(fields: {
  readonly id: string;
  readonly messageId: string;
}): DeadLetter {
  return {
    ...fields,
    actorType: "ClovingAuthority",
    actorId: "authority",
    operation: "deliveryFailed",
    deliveryMode: "internal",
    arguments: {},
    attempts: 3,
    error: { message: "failed" },
    createdAt: new Date(0),
    retriedMessageId: null,
  };
}

export function observed(world: World): Observed {
  const calls: string[] = [];
  const batches: (readonly string[])[] = [];
  const connections = { open: 0 };
  const outside = (name: string): void => {
    calls.push(name);
    assert.equal(connections.open, 0, `${name} inside a database connection`);
  };
  const reconciler: Reconciler = {
    broker: {},
    reconciliation: {
      outcomesFor: ({ messageIds }) => {
        outside("outcomesFor");
        batches.push(messageIds);
        const known = world.outcomes ?? {};
        return Promise.resolve(
          Object.fromEntries(
            messageIds.flatMap((id) => {
              const found = known[id];
              return found === undefined ? [] : [[id, found]];
            }),
          ),
        );
      },
      instancesFor: () => {
        outside("instancesFor");
        return Promise.resolve(world.instances ?? {});
      },
      statesFor: () => {
        outside("statesFor");
        const { states } = world;
        if (states instanceof Error) return Promise.reject(states);
        return Promise.resolve(states ?? {});
      },
    },
    deadLetters: {
      all: () => {
        outside("deadLetters.all");
        return Promise.resolve(world.letters ?? []);
      },
    },
  };
  return { reconciler, calls, batches, connections };
}

export async function domainDatabase(
  runs: Readonly<Record<string, string>>,
  delivered: readonly string[] = [],
): Promise<Database> {
  const database = sqlite({
    path: join(await temporaryDirectory(), "domain.sqlite"),
  });
  await database.connection(async (connection) => {
    await connection.run("CREATE TABLE runs (run_id TEXT, status TEXT)");
    await connection.run(
      "CREATE TABLE outbox (operation_id TEXT, run_id TEXT)",
    );
    await connection.run(
      "CREATE TABLE deliveries (effect_id TEXT, operation_id TEXT, outcome TEXT)",
    );
    await connection.run("CREATE TABLE events (sequence INTEGER)");
    for (const [effectId, status] of Object.entries(runs)) {
      await connection.run("INSERT INTO runs VALUES (?, ?)", [
        `run-${effectId}`,
        status,
      ]);
      await connection.run("INSERT INTO outbox VALUES (?, ?)", [
        `operation-${effectId}`,
        `run-${effectId}`,
      ]);
      await connection.run("INSERT INTO deliveries VALUES (?, ?, ?)", [
        effectId,
        `operation-${effectId}`,
        delivered.includes(effectId) ? "completed" : null,
      ]);
    }
  });
  return database;
}

export function counted(
  database: Database,
  connections: { open: number },
): Pick<Database, "connection"> {
  return {
    connection: async (callback) => {
      connections.open += 1;
      try {
        return await database.connection(callback);
      } finally {
        connections.open -= 1;
      }
    },
  };
}
