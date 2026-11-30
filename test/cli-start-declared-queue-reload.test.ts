import assert from "node:assert/strict";
import { test } from "node:test";
import { record } from "../src/protocol.ts";
import {
  cli,
  privateSettings,
  queueScene,
  startOutput,
  statusOf,
} from "./cli-start-declared-queue-fixture.ts";

await test("CLV-373 a reload applies queue lanes and reports a restart for a new entry or state", async () => {
  const { fixture, environment } = await queueScene({
    queue: { everySeconds: 300 },
  });
  await startOutput(fixture, {
    environment,
    inspect: () => {
      const status = cli(fixture, ["status"]);
      assert.match(status.stdout, /Queue: running, 0 of 1 lanes busy/);
      assert.match(
        status.stdout,
        /Queue settings: every 300 s \(declaration\), 1 lanes \(default\), 1 working lanes \(default\)/,
      );
      const set = cli(fixture, [
        "config",
        "set",
        "queues",
        '{"develop":{"lanes":3}}',
        "--private",
      ]);
      assert.equal(set.status, 0, set.stdout + set.stderr);
      const reload = cli(fixture, ["reload", "--json"]);
      assert.equal(reload.status, 0, reload.stdout + reload.stderr);
      const applied = record(JSON.parse(reload.stdout));
      assert.deepEqual(
        [applied?.["reloadedFields"], applied?.["restartFields"]],
        [["queues"], ["queues"]],
      );
      const queue = record(statusOf(fixture)["queue"]);
      assert.equal(queue?.["lanes"], 3);
      assert.deepEqual(record(queue["settings"])?.["lanes"], {
        value: 3,
        source: "queues setting (private file)",
      });
      cli(fixture, [
        "config",
        "set",
        "queues",
        '{"develop":{"lanes":3,"state":"off"}}',
        "--private",
      ]);
      const stopped = record(
        JSON.parse(cli(fixture, ["reload", "--json"]).stdout),
      );
      assert.deepEqual(
        [stopped?.["reloadedFields"], stopped?.["restartFields"]],
        [[], ["queues"]],
      );
      assert.deepEqual(record(statusOf(fixture)["queue"])?.["settings"], {
        everySeconds: { value: 300, source: "declaration" },
        lanes: { value: 3, source: "queues setting (private file)" },
        workingLanes: { value: 3, source: "default" },
      });
    },
  });
});

await test("CLV-359 a restart-only ticket command change keeps the running queue limits", async () => {
  const { fixture, environment } = await queueScene({ queue: { lanes: 4 } });
  const command: unknown = JSON.parse(environment.CLOVING_TICKET_COMMAND);
  const nextCommand: unknown = JSON.parse(environment.CLOVING_NEXT_COMMAND);
  await privateSettings(fixture, {
    tickets: { command, nextCommand },
    queues: { develop: { workingLanes: 2 } },
  });
  await startOutput(fixture, {
    environment: {
      ...environment,
      CLOVING_TICKET_COMMAND: undefined,
      CLOVING_NEXT_COMMAND: undefined,
    },
    inspect: () => {
      const before = record(statusOf(fixture)["queue"])?.["settings"];
      const set = cli(fixture, [
        "config",
        "set",
        "tickets.nextCommand",
        "[]",
        "--private",
      ]);
      assert.equal(set.status, 0, set.stdout + set.stderr);
      const reload = cli(fixture, ["reload", "--json"]);
      assert.equal(reload.status, 0, reload.stdout + reload.stderr);
      const reply = record(JSON.parse(reload.stdout));
      assert.deepEqual(reply?.["restartFields"], ["tickets.nextCommand"]);
      assert.deepEqual(
        record(statusOf(fixture)["queue"])?.["settings"],
        before,
      );
    },
  });
});
