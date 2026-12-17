import assert from "node:assert/strict";
import { access, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import {
  check,
  githubReads,
  withDoctor,
  withDoctorWorkflow,
} from "./doctor-fixture.ts";
import { writeQueueWorkflow } from "./workflow-folder-fixture.ts";

await test("CLV-207 fake GitHub and harness probes make no other network call", () =>
  withDoctor(async (scene) => {
    const hook = join(scene.root, "network-guard.mjs");
    const marker = join(scene.root, "forbidden-network-attempts");
    await writeFile(
      hook,
      `
import { appendFileSync } from "node:fs";
import net from "node:net";
import tls from "node:tls";
import dgram from "node:dgram";
import dns from "node:dns";
import { syncBuiltinESMExports } from "node:module";
const forbidden = () => { appendFileSync(${JSON.stringify(marker)}, "attempt\\n"); throw new Error("doctor-network-call-forbidden"); };
net.Socket.prototype.connect = forbidden;
tls.connect = forbidden;
dgram.createSocket = forbidden;
dns.lookup = forbidden;
dns.resolve = forbidden;
globalThis.fetch = forbidden;
syncBuiltinESMExports();
`,
    );
    const output = await scene.report({
      NODE_OPTIONS: `--import=${pathToFileURL(hook).href}`,
    });
    assert.equal(check(output, "harnesses")["result"], "ok");
    assert.equal(check(output, "gh-login")["result"], "ok");
    assert.equal(check(output, "greptile-review")["result"], "ok");
    await assert.rejects(access(marker), { code: "ENOENT" });
    const calls = await githubReads(scene);
    assert.doesNotMatch(calls, /POST|PATCH|create|edit|merge/);
  }));

await test("CLV-228 a dormant queue makes the absent next command optional", () =>
  withDoctorWorkflow(async (scene) => {
    const output = await scene.report({ CLOVING_NEXT_COMMAND: undefined });
    assert.equal(check(output, "next-command")["required"], false);
    // CLV-385: the custom workflow is local-only, so the unused next command is skip.
    assert.equal(check(output, "next-command")["result"], "skip");
    assert.equal(check(output, "queue-interval")["required"], false);
    assert.equal(output.status, 0);
  }));

await test("CLV-207 a declared queue requires and fails an absent next command", () =>
  withDoctor(async (scene) => {
    await writeQueueWorkflow(join(scene.repository, ".cloving/workflows"));
    const output = await scene.report({ CLOVING_NEXT_COMMAND: undefined });
    assert.equal(check(output, "next-command")["required"], true);
    assert.equal(check(output, "next-command")["result"], "fail");
    assert.equal(check(output, "queue-interval")["required"], true);
    assert.equal(output.status, 1);
  }));

await test("CLV-387 doctor does not run a node wrapper from the service search path", () =>
  withDoctor(async (scene) => {
    const marker = join(scene.root, "service-node-probed");
    const write = `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(marker)}, "probed");`;
    await scene.program("node", write);
    await writeFile(join(scene.repository, "worker.mjs"), write);
    const selected = check(
      await scene.report({ CLOVING_CLAUDE_COMMAND: '["node","worker.mjs"]' }),
      "default-harness",
    );
    assert.equal(selected["result"], "ok");
    assert.match(String(selected["detail"]), /not run by doctor$/);
    await assert.rejects(access(marker), { code: "ENOENT" });
  }));

await test("CLV-373 the doctor requires a legacy interval and names the source for explicit queue configurations", () =>
  withDoctor(async (scene) => {
    const folder = join(scene.repository, ".cloving/workflows");
    const interval = async (environment: NodeJS.ProcessEnv) => {
      const found = check(await scene.report(environment), "queue-interval");
      return [found["result"], found["detail"]];
    };
    await writeQueueWorkflow(folder, { queue: { everySeconds: 300 } });
    assert.deepEqual(await interval({ CLOVING_QUEUE_SECONDS: undefined }), [
      "ok",
      "300 seconds from the declaration",
    ]);
    await writeQueueWorkflow(folder);
    assert.deepEqual(await interval({ CLOVING_QUEUE_SECONDS: undefined }), [
      "fail",
      "queue.everySeconds must be a whole number from 10 to 3600",
    ]);
    await writeQueueWorkflow(folder, { queue: {} });
    assert.deepEqual(await interval({ CLOVING_QUEUE_SECONDS: undefined }), [
      "ok",
      "120 seconds from the default",
    ]);
    assert.deepEqual(await interval({ CLOVING_QUEUE_SECONDS: "30" }), [
      "ok",
      "30 seconds from the environment",
    ]);
    assert.deepEqual(
      await interval({
        CLOVING_QUEUE_SECONDS: "30",
        CLOVING_QUEUES: '{"queued":{"everySeconds":600}}',
      }),
      ["ok", "600 seconds from the queues setting"],
    );
    assert.deepEqual(
      await interval({
        CLOVING_QUEUE_SECONDS: undefined,
        CLOVING_QUEUES: '{"queued":{"state":"off"}}',
      }),
      ["ok", "The queues setting turns off the queue of queued."],
    );
  }));
