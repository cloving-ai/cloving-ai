import { after, test } from "node:test";
import assert from "node:assert/strict";
import {
  outcomesOf,
  settledMessages,
} from "../src/broker/actor/authority-reconciliation.ts";
import { strandingWatchdog } from "../src/broker/actor/authority-watchdog.ts";
import {
  counted,
  domainDatabase,
  letter,
  observed,
  outcome,
  type World,
} from "./authority-reconciliation-fixture.ts";
import { removeTemporaryDirectories } from "./authority-store-fixture.ts";

async function settled(
  world: World & { readonly runs?: Readonly<Record<string, string>> },
  messageIds: readonly string[],
): Promise<{
  readonly settled: readonly string[];
  readonly calls: readonly string[];
}> {
  const watch = observed(world);
  const database = await domainDatabase(world.runs ?? {});
  try {
    const found = await settledMessages(
      { ...watch.reconciler, database: counted(database, watch.connections) },
      messageIds,
    );
    return { settled: [...found].sort(), calls: watch.calls };
  } finally {
    await database.close();
  }
}

const failure = (effectId: string): string => `effect:${effectId}:failure`;
const success = (effectId: string): string => `effect:${effectId}:success`;

await test("CLV-338 a watched message is settled when its own status is completed or rejected, and stays a suspect while it is ready, claimed, unknown, dead or not stored", async () => {
  const { settled: found, calls } = await settled(
    {
      outcomes: {
        completed: outcome({ status: "completed" }),
        rejected: outcome({ status: "rejected" }),
        ready: outcome({ status: "ready" }),
        claimed: outcome({ status: "claimed" }),
        unknown: outcome({ status: "unknown" }),
        dead: outcome({ status: "dead" }),
      },
    },
    ["completed", "rejected", "ready", "claimed", "unknown", "dead", "absent"],
  );
  assert.deepEqual(found, ["completed", "rejected"]);
  assert.deepEqual(calls, ["outcomesFor"]);
});

await test("CLV-338 a delivery callback is settled by the status of its run in the run table, found from the effect ID of either callback key", async () => {
  const { settled: found } = await settled(
    {
      runs: { e1: "completed", e2: "cancelled", e3: "running", e4: "failed" },
      outcomes: {
        a: outcome({
          status: "dead",
          idempotencyKey: failure("e1"),
          effectId: "e1",
        }),
        b: outcome({
          status: "dead",
          idempotencyKey: success("e2"),
          effectId: "e2",
        }),
        c: outcome({
          status: "dead",
          idempotencyKey: failure("e3"),
          effectId: "e3",
        }),
        d: outcome({
          status: "claimed",
          idempotencyKey: failure("e4"),
          effectId: null,
        }),
        e: outcome({
          status: "dead",
          idempotencyKey: failure("e5"),
          effectId: "e5",
        }),
      },
    },
    ["a", "b", "c", "d", "e"],
  );
  assert.deepEqual(found, ["a", "b", "d"]);
});

await test("CLV-338 a dead failure callback whose delivery Cloving already settled is released by the watchdog, because the success callback won outside the suspects, also while the run is active", async () => {
  const watch = observed({
    outcomes: {
      failed: outcome({
        status: "dead",
        idempotencyKey: failure("e1"),
        effectId: "e1",
      }),
      "failed-2": outcome({
        status: "dead",
        idempotencyKey: failure("e2"),
        effectId: "e2",
      }),
    },
  });
  const database = await domainDatabase({ e1: "running", e2: "running" }, [
    "e1",
  ]);
  const watchdog = strandingWatchdog({ boundMilliseconds: 1_000 });
  for (const messageId of ["failed", "failed-2"])
    watchdog.observe({
      name: "solid_objects.dead_letter.created",
      messageId,
      attributes: { operation: "deliveryFailed" },
    });
  const lookups: (readonly string[])[] = [];
  try {
    const report = await watchdog.report((messageIds) => {
      lookups.push(messageIds);
      return settledMessages(
        { ...watch.reconciler, database: counted(database, watch.connections) },
        messageIds,
      );
    });
    assert.deepEqual(report, { kind: "dead-lettered", messageId: "failed-2" });
    assert.deepEqual(lookups, [["failed", "failed-2"]]);
    assert.deepEqual(watch.calls, ["outcomesFor"]);
  } finally {
    await database.close();
  }
});

await test("CLV-338 a dead callback whose redrive completed is settled, and one whose redrive is still pending stays a suspect", async () => {
  const { settled: found } = await settled(
    {
      runs: { e1: "running", e2: "running" },
      outcomes: {
        first: outcome({
          status: "dead",
          idempotencyKey: failure("e1"),
          effectId: "e1",
          retriedMessageId: "redrive-1",
        }),
        "redrive-1": outcome({
          status: "completed",
          idempotencyKey: "dead-letter:letter-1",
          deadLetterId: "letter-1",
        }),
        second: outcome({
          status: "dead",
          idempotencyKey: failure("e2"),
          effectId: "e2",
          retriedMessageId: "redrive-2",
        }),
        "redrive-2": outcome({
          status: "claimed",
          idempotencyKey: "dead-letter:letter-2",
          deadLetterId: "letter-2",
        }),
      },
    },
    ["first", "second"],
  );
  assert.deepEqual(found, ["first"]);
});

await test("CLV-338 a redriven callback message finds its effect through its dead letter and the original message, and is settled by the run of that effect", async () => {
  const { settled: found, calls } = await settled(
    {
      runs: { e1: "cancelled", e2: "running" },
      letters: [
        letter({ id: "letter-1", messageId: "original-1" }),
        letter({ id: "letter-2", messageId: "original-2" }),
      ],
      outcomes: {
        "original-1": outcome({
          status: "dead",
          idempotencyKey: failure("e1"),
          effectId: "e1",
          retriedMessageId: "redrive-1",
        }),
        "original-2": outcome({
          status: "dead",
          idempotencyKey: failure("e2"),
          effectId: "e2",
          retriedMessageId: "redrive-2",
        }),
        "redrive-1": outcome({
          status: "claimed",
          idempotencyKey: "dead-letter:letter-1",
          deadLetterId: "letter-1",
        }),
        "redrive-2": outcome({
          status: "claimed",
          idempotencyKey: "dead-letter:letter-2",
          deadLetterId: "letter-2",
        }),
        "redrive-3": outcome({
          status: "claimed",
          idempotencyKey: "dead-letter:letter-3",
          deadLetterId: "letter-3",
        }),
      },
    },
    ["redrive-1", "redrive-2", "redrive-3"],
  );
  assert.deepEqual(found, ["redrive-1"]);
  assert.deepEqual(calls, ["outcomesFor", "deadLetters.all", "outcomesFor"]);
});

await test("CLV-338 outcomes are read in batches of at most 1000 distinct message IDs", async () => {
  const watch = observed({});
  const ids = Array.from(
    { length: 2_001 },
    (_, index) => `m-${String(index % 2_000)}`,
  );
  assert.deepEqual(await outcomesOf(watch.reconciler, ids), {});
  assert.deepEqual(
    watch.batches.map((batch) => batch.length),
    [1_000, 1_000],
  );
  assert.deepEqual(await outcomesOf(watch.reconciler, []), {});
  assert.equal(watch.batches.length, 2);
});

after(removeTemporaryDirectories);
