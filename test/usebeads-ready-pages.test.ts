import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { beforeEach, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { readyTickets, ticketLimits } from "../src/daemon/ticket-source.ts";
import { useBeadsTicketChoice } from "../src/daemon/usebeads-ticket-source.ts";
import { settingsScene } from "./project-settings-fixture.ts";

const scene = settingsScene();
const token = "usb_pat1_test_token_value";
const tracker = "demo";
const readyLabel = "cloving-ready";
const badReady = "The UseBeads ready response is not valid.";
const cancelled = "The UseBeads request was cancelled.";
scene.write(scene.project, {
  version: 1,
  usebeads: { readyLabel, workerActor: "Cloving Test Agent" },
});
const requests: string[] = [];
interface Reply {
  readonly body?: unknown;
  readonly status?: number;
  readonly pending?: boolean;
}
let replies: Reply[] = [];
function urlOf(input: string | URL | Request): string {
  if (typeof input === "string") return input;
  return input instanceof URL ? input.href : input.url;
}
globalThis.fetch = (input) => {
  const url = urlOf(input);
  const reply = replies.shift();
  assert.ok(reply !== undefined, `Unexpected request ${url}`);
  requests.push(url);
  if (reply.pending === true) return new Promise<Response>(() => undefined);
  const text = reply.body === undefined ? "" : JSON.stringify(reply.body);
  return Promise.resolve(
    new Response(text, {
      status: reply.status ?? 200,
      headers: { "content-type": "application/json" },
    }),
  );
};
process.on("exit", () => {
  rmSync(scene.root, { recursive: true, force: true });
});
process.env["HOME"] = scene.environment.HOME;
process.env["XDG_CONFIG_HOME"] = scene.environment.XDG_CONFIG_HOME;
process.env["USEBEADS_TOKEN"] = token;
process.env["USEBEADS_TRACKER"] = tracker;
process.env["USEBEADS_URL"] = "https://usebeads.test";
function readyTicket(id: string): Record<string, unknown> {
  return { id, created_at: "2026-12-22T08:00:00Z" };
}
function moreReady(ids: readonly string[]): Reply {
  return { body: { items: ids.map(readyTicket), has_more: true } };
}
function finalReady(ids: readonly string[]): Reply {
  return { body: { items: ids.map(readyTicket), has_more: false } };
}
function listReady() {
  return readyTickets(undefined, {
    signal: new AbortController().signal,
    repository: scene.repository,
  });
}
function configuredSource(milliseconds: number) {
  const choice = useBeadsTicketChoice({
    repository: scene.repository,
    environment: process.env,
    limits: { ...ticketLimits, readyMilliseconds: milliseconds },
  });
  assert.ok(choice.kind === "configured");
  return choice.source;
}
function failure(status: number, body: unknown): Reply {
  return { status, body };
}
beforeEach(() => {
  requests.length = 0;
  replies = [];
});
await test("UB-2 reads every ready bead through the ready count when a page has more items", async () => {
  replies = [
    moreReady(["bead-one"]),
    { body: { total: 2 } },
    finalReady(["bead-one", "bead-two"]),
  ];
  assert.deepEqual(await listReady(), {
    kind: "read",
    tickets: [
      { id: "bead-one", readyAt: "2026-12-22T08:00:00Z" },
      { id: "bead-two", readyAt: "2026-12-22T08:00:00Z" },
    ],
  });
  assert.deepEqual(requests, [
    `https://usebeads.test/t/demo/v0/beads/ready?label=${readyLabel}`,
    `https://usebeads.test/t/demo/v0/beads/ready:count?label=${readyLabel}`,
    `https://usebeads.test/t/demo/v0/beads/ready?label=${readyLabel}&limit=2`,
  ]);
});
await test("UB-2 stops at the first ready page when the board count has no more beads", async () => {
  replies = [moreReady(["bead-one"]), { body: { total: 1 } }];
  assert.deepEqual(await listReady(), {
    kind: "read",
    tickets: [{ id: "bead-one", readyAt: "2026-12-22T08:00:00Z" }],
  });
  assert.equal(requests.length, 2);
});
await test("UB-2 rejects ready responses with an invalid has_more or count", async () => {
  replies = [{ body: { items: [], has_more: "no" } }];
  assert.deepEqual(await listReady(), { kind: "failed", detail: badReady });
  for (const counted of [{ total: "2" }, {}, { total: -1 }]) {
    replies = [moreReady(["bead-one"]), { body: counted }];
    assert.deepEqual(await listReady(), { kind: "failed", detail: badReady });
  }
});
await test("UB-2 rejects a refetch that is invalid or still reports more beads", async () => {
  replies = [
    moreReady(["bead-one"]),
    { body: { total: 2 } },
    { body: { items: [readyTicket("bead-one")], has_more: "no" } },
  ];
  assert.deepEqual(await listReady(), { kind: "failed", detail: badReady });
  replies = [
    moreReady(["bead-one"]),
    { body: { total: 2 } },
    moreReady(["bead-one", "bead-two"]),
  ];
  assert.deepEqual(await listReady(), { kind: "failed", detail: badReady });
});
await test("UB-2 reports count and refetch failures with the token redacted", async () => {
  replies = [
    moreReady(["bead-one"]),
    failure(503, { code: "unavailable", detail: `Try ${token} again` }),
  ];
  const redacted = "usebeads-error [503] unavailable: Try [redacted] again";
  assert.deepEqual(await listReady(), { kind: "failed", detail: redacted });
  replies = [
    moreReady(["bead-one"]),
    { body: { total: 2 } },
    failure(500, { code: "boom", detail: `Try ${token} again` }),
  ];
  assert.deepEqual(await listReady(), {
    kind: "failed",
    detail: "usebeads-error [500] boom: Try [redacted] again",
  });
});
await test("UB-2 stops a pending count or refetch on cancel or timeout", async () => {
  const cancelling = new AbortController();
  replies = [moreReady(["bead-one"]), { pending: true }];
  const stopped = configuredSource(1_000).ready(cancelling.signal);
  await delay(10);
  cancelling.abort();
  assert.deepEqual(await stopped, { kind: "failed", detail: cancelled });
  replies = [
    moreReady(["bead-one"]),
    { body: { total: 2 } },
    { pending: true },
  ];
  const keepAlive = setInterval(() => undefined, 10);
  try {
    assert.deepEqual(
      await configuredSource(25).ready(new AbortController().signal),
      {
        kind: "failed",
        detail: "The UseBeads ready request timed out after 25 ms.",
      },
    );
  } finally {
    clearInterval(keepAlive);
  }
});
