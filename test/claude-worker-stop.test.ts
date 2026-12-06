import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
  alive,
  interruptedScene,
  priorProcess,
  field,
  intent,
  journalKey,
  record,
  resultOf,
  until,
  withScene,
} from "./claude-worker-fixture.ts";

const signal = new AbortController().signal;
const key = journalKey("operation-1");
const accepted = { receipt: key, worker: "claude" };

function identity(operationId: string): typeof accepted {
  return { receipt: journalKey(operationId), worker: "claude" };
}

await test("CLV-239 shutdown resumes the same session with one completed report", () =>
  withScene(async (scene) => {
    const worker = scene.worker("resume-once");
    await worker.deliver(intent(), signal);
    await until(
      () =>
        field(record(scene, "operation-1/attempt-1.json"), "sessionCostUsd") ===
        1.2,
    );
    await worker.close();
    assert.equal(
      field(record(scene, "operation-1/result.json"), "stoppedBy"),
      "daemon-shutdown",
    );
    assert.equal(scene.reports.length, 0);
    const next = scene.worker("resume-once");
    assert.deepEqual(await next.reconcile(intent(), signal), {
      kind: "accepted",
      ...accepted,
    });
    await until(() => scene.reports.length === 1);
    const [first, resumed] = scene.turns();
    assert.ok(first && resumed);
    assert.equal(resumed.directory, first.directory);
    assert.deepEqual(resumed.arguments.slice(-2), ["--resume", "session-1"]);
    assert.equal(
      resumed.prompt,
      "This turn stopped because the Cloving daemon restarted. Continue the task from the point where it stopped. Run again each command or subagent that did not end. End with the result line that the task asks for.",
    );
    assert.deepEqual(
      scene.reports.map((report) => report.outcome),
      ["completed"],
    );
    assert.equal(
      field(record(scene, "operation-1/attempt-2.json"), "resumedAfter"),
      "daemon-restart",
    );
  }));

await test("CLV-239 a graceful shutdown exit cannot settle an intermediate success result", () =>
  withScene(async (scene) => {
    const worker = scene.worker("resume-graceful");
    await worker.deliver(intent(), signal);
    await until(
      () =>
        field(record(scene, "operation-1/attempt-1.json"), "sessionCostUsd") ===
        1.2,
    );
    await worker.close();
    assert.equal(
      field(record(scene, "operation-1/result.json"), "stoppedBy"),
      "daemon-shutdown",
    );
    assert.equal(scene.reports.length, 0);
    assert.deepEqual(
      await scene.worker("resume-graceful").reconcile(intent(), signal),
      { kind: "accepted", ...accepted },
    );
    await until(() => scene.reports.length === 1);
    assert.deepEqual(scene.turns()[1]?.arguments.slice(-2), [
      "--resume",
      "session-1",
    ]);
    assert.equal(scene.reports[0]?.outcome, "completed");
  }));

await test("CLV-013 stop ends a turn in work, records and reports the outcome stopped, and a stop with no turn in work gives the reconcile result", () =>
  withScene(async (scene) => {
    const worker = scene.worker("hold");
    assert.deepEqual(await worker.stop(intent(), signal), { kind: "absent" });
    await worker.deliver(intent(), signal);
    await until(() => scene.turns().length === 1);
    const [turn] = scene.turns();
    assert.ok(turn);
    const stopped = { kind: "stopped", ...accepted };
    assert.deepEqual(await worker.stop(intent(), signal), stopped);
    assert.deepEqual(
      [
        alive(turn.processId),
        scene.reports.map((report) => [report.outcome, report.commandId]),
        field(record(scene, "operation-1/result.json"), "outcome"),
      ],
      [false, [["stopped", `claude-turn:${key}`]], "stopped"],
    );
    assert.deepEqual(await worker.stop(intent(), signal), stopped);
    assert.deepEqual(await worker.reconcile(intent(), signal), stopped);
    assert.deepEqual(await worker.deliver(intent(), signal), stopped);
    assert.equal(
      field(record(scene, "operation-1/result.json"), "stoppedBy"),
      undefined,
    );
    assert.deepEqual(
      await scene.worker("hold").reconcile(intent(), signal),
      stopped,
    );
    assert.equal(scene.turns().length, 1);
  }));

await test("CLV-013 stop ends a process that does not end at the first signal", () =>
  withScene(async (scene) => {
    const worker = scene.worker("ignore-term");
    await worker.deliver(intent(), signal);
    await until(() => scene.turns().length === 1);
    const [turn] = scene.turns();
    assert.ok(turn);
    assert.deepEqual(await worker.stop(intent(), signal), {
      kind: "stopped",
      ...accepted,
    });
    assert.equal(alive(turn.processId), false);
  }));

await test("CLV-239 shutdown preserves the stop and report behavior of other harnesses", () =>
  withScene(async (scene) => {
    const worker = scene.worker("hold", { worker: "gemini" });
    await worker.deliver(intent(), signal);
    await until(() => scene.turns().length === 1);
    await worker.close();
    assert.equal(scene.reports[0]?.outcome, "stopped");
    assert.equal(
      field(record(scene, "operation-1/result.json"), "stoppedBy"),
      undefined,
    );
    assert.equal(
      (
        await scene
          .worker("hold", { worker: "gemini" })
          .reconcile(intent(), signal)
      ).kind,
      "stopped",
    );
  }));

await test("CLV-239 close stops each turn in work and records shutdown without reporting", () =>
  withScene(async (scene) => {
    const worker = scene.worker("hold");
    const second = intent({ operationId: "operation-2", target: "ticket/two" });
    await worker.deliver(intent(), signal);
    await worker.deliver(second, signal);
    await until(() => scene.turns().length === 2);
    await worker.close();
    assert.deepEqual(
      scene.turns().map((turn) => alive(turn.processId)),
      [false, false],
    );
    assert.deepEqual(
      scene.reports.map((report) => report.outcome),
      [],
    );
    assert.deepEqual(await worker.reconcile(second, signal), {
      kind: "stopped",
      ...identity("operation-2"),
    });
    await worker.close();
  }));

await test("CLV-013 the abort signal of deliver stops a start in work: no process starts and no record stays", () =>
  withScene(async (scene) => {
    const stopping = new AbortController();
    const worker = scene.worker("complete", {
      document: (digest) => {
        stopping.abort();
        return Promise.resolve(`prompt of ${digest}`);
      },
    });
    assert.deepEqual(await worker.deliver(intent(), stopping.signal), {
      kind: "failed",
      reason: "claude-start-aborted",
    });
    await delay(50);
    assert.deepEqual([scene.turns(), existsSync(scene.journal)], [[], false]);
    assert.deepEqual(await worker.reconcile(intent(), signal), {
      kind: "absent",
    });
  }));

await test("CLV-013 the worker refuses an empty command and an effect intent with no arguments, and a recorded process of a different user is read as alive", () =>
  withScene(async (scene) => {
    assert.throws(() => scene.worker("complete", { command: [] }), {
      message: "invalid-claude-command",
    });
    const bare = {
      kind: "protected-effect" as const,
      runId: "run-1",
      operationId: "operation-1",
      workflow: "sha256:pin",
      inputDigest: intent().inputDigest,
      purpose: "dispatch" as const,
      capability: "claude",
      method: "run-turn",
    };
    const worker = scene.worker("complete");
    for (const partial of [
      bare,
      { ...bare, target: "ticket/one" },
      { ...bare, target: "ticket/one", payload: "sha256:prompt" },
    ])
      assert.deepEqual(await worker.deliver(partial, signal), {
        kind: "failed",
        reason: "unsupported-effect",
      });
    const folder = join(scene.journal, journalKey("operation-foreign"));
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      join(folder, "started.json"),
      JSON.stringify({ operationId: "operation-foreign", processId: 1 }),
    );
    assert.deepEqual(
      await worker.reconcile(
        intent({ operationId: "operation-foreign" }),
        signal,
      ),
      {
        kind: "unknown",
        evidence: `claude-turn:${journalKey("operation-foreign")}`,
      },
    );
    assert.deepEqual(scene.turns(), []);
  }));

await test("CLV-013 a result line with no line end is read, a line that is no JSON text is ignored, and a work tree that git cannot read gives unknown status", () =>
  withScene(async (scene) => {
    const results: Readonly<Record<string, unknown>>[] = [];
    for (const [index, mode] of ["unterminated", "wreck"].entries()) {
      const operationId = `operation-${mode}`;
      await scene.worker(mode).deliver(intent({ operationId }), signal);
      await until(() => scene.reports.length === index + 1);
      results.push(resultOf(scene.reports[index]?.result));
    }
    const [unterminated, wrecked] = results;
    assert.deepEqual(
      [
        unterminated?.["summary"],
        scene.reports.map((report) => report.outcome),
      ],
      ["no line end", ["completed", "completed"]],
    );
    assert.deepEqual(
      ["branch", "commits", "files", "uncommitted"].map(
        (name) => wrecked?.[name],
      ),
      ["cloving/ticket-one", [], [], null],
    );
    const next = intent({ operationId: "operation-after" });
    const unavailable = await scene.worker("complete").deliver(next, signal);
    assert.equal(Reflect.get(unavailable, "kind"), "failed");
    assert.match(
      String(Reflect.get(unavailable, "reason")),
      /^work-tree-not-available: .+ Git cannot write to this repository's \.git folder, so Cloving cannot make a work tree\. .+`cloving doctor`\.$/,
    );
  }));

await test("CLV-240 a live turn of a prior daemon is terminated before its session resumes", () =>
  withScene(async (scene) => {
    const directory = await interruptedScene(scene);
    const prior = await priorProcess(scene, { directory });
    const started = record(scene, "operation-1/started.json");
    assert.ok(typeof started === "object" && started !== null);
    writeFileSync(
      join(scene.journal, key, "started.json"),
      JSON.stringify({ ...started, processId: prior.processId }),
    );
    try {
      assert.deepEqual(
        await scene.worker("crash-once").reconcile(intent(), signal),
        { kind: "accepted", ...accepted },
      );
      assert.equal(prior.terminated(), true);
      assert.equal(alive(prior.processId ?? 0), false);
      await until(() => scene.reports.length === 1);
      assert.equal(scene.turns().length, 2);
      assert.equal(scene.reports[0]?.outcome, "completed");
    } finally {
      await prior.close();
    }
  }));

await test("CLV-240 a prior turn that ignores SIGTERM is killed after the configured grace", () =>
  withScene(async (scene) => {
    const directory = await interruptedScene(scene);
    const prior = await priorProcess(scene, { directory, ignoreTerm: true });
    const started = record(scene, "operation-1/started.json");
    assert.ok(typeof started === "object" && started !== null);
    writeFileSync(
      join(scene.journal, key, "started.json"),
      JSON.stringify({ ...started, processId: prior.processId }),
    );
    try {
      const beginning = performance.now();
      assert.equal(
        (
          await scene
            .worker("crash-once", { stopMilliseconds: 50 })
            .reconcile(intent(), signal)
        ).kind,
        "accepted",
      );
      assert.ok(performance.now() - beginning >= 50);
      assert.equal(prior.terminated(), true);
      assert.equal(alive(prior.processId ?? 0), false);
      assert.deepEqual(
        field(record(scene, "operation-1/resume-processes.json"), "processIds"),
        [prior.processId],
      );
      await until(() => scene.reports.length === 1);
    } finally {
      await prior.close();
    }
  }));

await test("CLV-240 a reused PID outside the work tree resumes without a signal", () =>
  withScene(async (scene) => {
    const directory = await interruptedScene(scene);
    mkdirSync(directory + "-other");
    const outside = await priorProcess(scene, {
      directory: directory + "-other",
    });
    const started = record(scene, "operation-1/started.json");
    assert.ok(typeof started === "object" && started !== null);
    writeFileSync(
      join(scene.journal, key, "started.json"),
      JSON.stringify({ ...started, processId: outside.processId }),
    );
    try {
      assert.equal(
        (await scene.worker("crash-once").reconcile(intent(), signal)).kind,
        "accepted",
      );
      await until(() => scene.reports.length === 1);
      assert.equal(alive(outside.processId ?? 0), true);
      assert.equal(outside.terminated(), false);
      assert.deepEqual(
        field(record(scene, "operation-1/resume-processes.json"), "processIds"),
        [],
      );
    } finally {
      await outside.close();
    }
  }));

await test("CLV-240 an unreadable live PID remains unknown without a signal", () =>
  withScene(async (scene) => {
    await interruptedScene(scene);
    const started = record(scene, "operation-1/started.json");
    assert.ok(typeof started === "object" && started !== null);
    writeFileSync(
      join(scene.journal, key, "started.json"),
      JSON.stringify({ ...started, processId: 1 }),
    );
    assert.deepEqual(
      await scene.worker("crash-once").reconcile(intent(), signal),
      { kind: "unknown", evidence: `claude-turn:${key}` },
    );
    assert.equal(scene.turns().length, 1);
    assert.equal(record(scene, "operation-1/resume-processes.json"), undefined);
  }));
