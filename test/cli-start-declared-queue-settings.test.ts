import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { record } from "../src/protocol.ts";
import { setTimeout as delay } from "node:timers/promises";
import { testMilliseconds } from "./test-timing.ts";
import {
  cli,
  privateSettings,
  queueScene,
  startOutput,
  statusOf,
} from "./cli-start-declared-queue-fixture.ts";

await test("CLV-359 start starts a declared queue with no interval setting and admits the first ticket after the declared interval", async () => {
  const { fixture, environment } = await queueScene({
    queue: { everySeconds: 10 },
  });
  const output = await startOutput(fixture, {
    environment,
    inspect: async () => {
      const started = performance.now();
      const queue = record(statusOf(fixture)["queue"]);
      assert.equal(queue?.["workflowId"], "develop");
      assert.deepEqual(queue["settings"], {
        everySeconds: { value: 10, source: "declaration" },
        lanes: { value: 1, source: "default" },
        workingLanes: { value: 1, source: "default" },
      });
      const deadline = started + testMilliseconds(40_000);
      let runs: unknown = [];
      while (performance.now() < deadline) {
        runs = statusOf(fixture)["runs"];
        if (Array.isArray(runs) && runs.length > 0) break;
        await delay(200);
      }
      assert.equal(Array.isArray(runs) ? runs.length : 0, 1);
      assert.ok(performance.now() - started >= 5000);
    },
  });
  assert.match(output, /Cloving runs/);
});

await test("CLV-359 the start environment, the queue setting and the private queues setting come before the declaration", async () => {
  const { fixture, environment } = await queueScene({
    queue: {
      everySeconds: 300,
      lanes: 2,
    },
  });
  await mkdir(join(fixture.repository, ".cloving"), { recursive: true });
  await writeFile(
    join(fixture.repository, ".cloving/config.json"),
    JSON.stringify({ version: 1, queue: { everySeconds: 60 } }),
  );
  const shown = () => record(statusOf(fixture)["queue"])?.["settings"];
  await startOutput(fixture, {
    environment: { ...environment, CLOVING_QUEUE_LANES: "3" },
    inspect: () => {
      assert.deepEqual(shown(), {
        everySeconds: { value: 60, source: "queue setting" },
        lanes: { value: 3, source: "environment" },
        workingLanes: { value: 3, source: "default" },
      });
      const queue = cli(fixture, ["queue"]);
      assert.match(
        queue.stdout,
        /Queue settings: every 60 s \(queue setting\), 3 lanes \(environment\), 3 working lanes \(default\)/,
      );
    },
  });
  await privateSettings(fixture, {
    queues: { develop: { lanes: 4, everySeconds: 600, workingLanes: 2 } },
  });
  await startOutput(fixture, {
    environment: { ...environment, CLOVING_QUEUE_LANES: "3" },
    inspect: () => {
      assert.deepEqual(shown(), {
        everySeconds: { value: 600, source: "queues setting (private file)" },
        lanes: { value: 4, source: "queues setting (private file)" },
        workingLanes: { value: 2, source: "queues setting (private file)" },
      });
    },
  });
});

await test("CLV-359 the queues state off starts no declared queue and the status names the setting", async () => {
  const { fixture, environment } = await queueScene({ queue: true });
  await privateSettings(fixture, { queues: { develop: { state: "off" } } });
  const output = await startOutput(fixture, {
    environment,
    inspect: () => {
      const status = statusOf(fixture);
      assert.equal(record(status["queue"])?.["state"], "off");
      assert.deepEqual(status["queues"], [status["queue"]]);
      assert.deepEqual(status["queueOff"], {
        workflowId: "develop",
        source: "queues setting",
      });
      assert.match(
        cli(fixture, ["status"]).stdout,
        /Queue: off for develop \(queues setting\)/,
      );
      const queue = cli(fixture, ["queue"]);
      assert.match(queue.stdout + queue.stderr, /queues setting/);
    },
  });
  assert.match(output, /Cloving runs/);
});

await test("CLV-359 a declared queue without ticket commands or an interval setting starts no queue", async () => {
  const { fixture } = await queueScene({ queue: true });
  const output = await startOutput(fixture, {
    environment: {
      CLOVING_TICKET_COMMAND: undefined,
      CLOVING_NEXT_COMMAND: undefined,
    },
    inspect: () => {
      const status = statusOf(fixture);
      assert.equal(status["queue"], undefined);
      const queues = status["queues"];
      assert.ok(Array.isArray(queues));
      const queue = record(queues[0]);
      assert.equal(queue?.["state"], "off");
      assert.equal(record(queue["off"])?.["reason"], "no ticket command");
    },
  });
  assert.match(output, /Cloving runs/);
});

await test("CLV-359 queue file lanes and the start environment interval override the declaration", async () => {
  const { fixture, environment } = await queueScene({
    queue: { lanes: 2, everySeconds: 300 },
  });
  await writeFile(
    join(fixture.repository, ".cloving/config.json"),
    JSON.stringify({ version: 1, queue: { lanes: 5, everySeconds: 60 } }),
  );
  await startOutput(fixture, {
    environment: { ...environment, CLOVING_QUEUE_SECONDS: "30" },
    inspect: () => {
      assert.deepEqual(record(statusOf(fixture)["queue"])?.["settings"], {
        everySeconds: { value: 30, source: "environment" },
        lanes: { value: 5, source: "queue setting" },
        workingLanes: { value: 5, source: "default" },
      });
    },
  });
});
