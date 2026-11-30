import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import type { SubmissionContract } from "../src/submission.ts";
import { scene } from "./self-host-fixture.ts";
import {
  startOutput,
  workflowFile,
} from "./cli-start-declared-queue-fixture.ts";

await test("CLV-228 start needs no ticket commands when a queue interval has no declared target", async () => {
  const fixture = await scene();
  for (const command of [undefined, "[]"]) {
    const output = await startOutput(fixture, {
      environment: {
        CLOVING_QUEUE_SECONDS: "10",
        CLOVING_TICKET_COMMAND: command,
        CLOVING_NEXT_COMMAND: command,
      },
    });
    assert.match(output, /Cloving runs/);
    assert.doesNotMatch(output, /The daemon did not start/);
  }
});

await test("CLV-218 start prints the specific queue input refusal codes", async () => {
  const fixture = await scene();
  const folder = join(fixture.repository, ".cloving/workflows");
  await workflowFile(folder, { name: "missing", fields: {} });
  await workflowFile(folder, {
    name: "incomplete",
    fields: {
      ticket: { type: "ticket" },
      note: { type: "string" },
    },
  });
  const output = await startOutput(fixture);
  assert.match(output, /missing.ts: queue-needs-ticket-field/);
  assert.match(output, /incomplete.ts: queue-input-incomplete/);
});

await test("CLV-360 start admits project and user queue workflows", async () => {
  const fixture = await scene();
  const fields: SubmissionContract["fields"] = { ticket: { type: "ticket" } };
  await workflowFile(join(fixture.repository, ".cloving/workflows"), {
    name: "projectqueue",
    fields,
  });
  await workflowFile(join(fixture.root, "config/cloving/workflows"), {
    name: "userqueue",
    fields,
  });
  const output = await startOutput(fixture);
  assert.match(output, /Cloving runs/);
  assert.doesNotMatch(output, /The daemon did not start/);
});
