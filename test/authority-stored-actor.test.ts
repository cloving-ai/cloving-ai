import assert from "node:assert/strict";
import { after, test } from "node:test";
import {
  StateMigrationError,
  type ReconciliationInstanceSummary,
} from "solid-objects";
import { storedActorRefusal } from "../src/broker/actor/authority-reconciliation.ts";
import {
  counted,
  domainDatabase,
  observed,
  type World,
} from "./authority-reconciliation-fixture.ts";
import { removeTemporaryDirectories } from "./authority-store-fixture.ts";

async function refusal(
  world: World & { readonly code?: number | undefined },
  latest: number,
): Promise<{
  readonly refusal: unknown;
  readonly calls: readonly string[];
}> {
  const watch = observed(world);
  const database = await domainDatabase({});
  try {
    await database.connection((connection) =>
      connection.run("INSERT INTO events SELECT value FROM json_each(?)", [
        JSON.stringify(Array.from({ length: latest }, (_, index) => index + 1)),
      ]),
    );
    const refused = await storedActorRefusal({
      reconciler: watch.reconciler,
      database: counted(database, watch.connections),
      actorId: "authority",
      stateVersion: "code" in world ? world.code : 1,
    });
    return { refusal: refused, calls: watch.calls };
  } finally {
    await database.close();
  }
}

const summary = (stateVersion: number): ReconciliationInstanceSummary => ({
  stateVersion,
  revision: "1",
  status: "active",
});

await test("CLV-338 a stored actor with a newer state version is refused as incompatible from instancesFor, before its state is read", async () => {
  assert.deepEqual(
    await refusal(
      { instances: { authority: summary(2) }, states: new Error("not read") },
      0,
    ),
    {
      refusal: {
        kind: "refused",
        reason: "incompatible-state-version",
        detail: "stored state version 2 is newer than code version 1",
      },
      calls: ["instancesFor"],
    },
  );
});

await test("CLV-338 a stored actor with a compatible state version is compared by its sequence, and a state that cannot be migrated is refused as incompatible", async () => {
  const mismatch = {
    kind: "refused",
    reason: "projection-mismatch",
    detail: "actor-sequence",
  };
  const stored = { instances: { authority: summary(1) } };
  assert.deepEqual(
    await refusal({ ...stored, states: { authority: { sequence: 2 } } }, 2),
    { refusal: undefined, calls: ["instancesFor", "statesFor"] },
  );
  assert.deepEqual(
    (await refusal({ ...stored, states: { authority: { sequence: 1 } } }, 2))
      .refusal,
    mismatch,
  );
  assert.deepEqual(
    (await refusal({ ...stored, states: { authority: { sequence: 0 } } }, 2))
      .refusal,
    mismatch,
  );
  assert.deepEqual((await refusal({}, 0)).refusal, undefined);
  assert.deepEqual((await refusal({}, 1)).refusal, mismatch);
  assert.deepEqual(
    (
      await refusal(
        {
          ...stored,
          states: new StateMigrationError(
            "missing state migration from version 0",
          ),
        },
        0,
      )
    ).refusal,
    {
      kind: "refused",
      reason: "incompatible-state-version",
      detail: "missing state migration from version 0",
    },
  );
  await assert.rejects(
    refusal({ ...stored, states: new Error("disk I/O error") }, 0),
    /disk I\/O error/,
  );
});

await test("CLV-338 an actor class that declares no state version is checked as version 1", async () => {
  assert.deepEqual(
    (
      await refusal(
        { instances: { authority: summary(2) }, code: undefined },
        0,
      )
    ).refusal,
    {
      kind: "refused",
      reason: "incompatible-state-version",
      detail: "stored state version 2 is newer than code version 1",
    },
  );
  assert.deepEqual(
    await refusal(
      {
        instances: { authority: summary(1) },
        states: { authority: { sequence: 0 } },
        code: undefined,
      },
      0,
    ),
    { refusal: undefined, calls: ["instancesFor", "statesFor"] },
  );
});

after(removeTemporaryDirectories);
