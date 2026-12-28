import assert from "node:assert/strict";
import { createServer } from "node:http";
import { rmSync } from "node:fs";
import { beforeEach, test } from "node:test";
import { declaredResolver } from "../src/daemon/ticket-registration.ts";
import {
  readyRefreshes,
  readyTickets,
  ticketLimits,
} from "../src/daemon/ticket-source.ts";
import { useBeadsTicketChoice } from "../src/daemon/usebeads-ticket-source.ts";
import { record } from "../src/protocol.ts";
import { settingsScene } from "./project-settings-fixture.ts";
const scene = settingsScene();
const token = "usb_pat1_test_token_value";
const tracker = "demo";
const agent = "Cloving Test Agent";
const readyLabel = "cloving-ready";
const invalidBead = "The UseBeads bead response is not valid.";
const badReady = "The UseBeads ready response is not valid.";
const cancelled = "The UseBeads request was cancelled.";
const failed = { kind: "failed", detail: cancelled };
const config = { version: 1, usebeads: { readyLabel, workerActor: agent } };
scene.write(scene.project, config);
type Reply = {
  status: number;
  body: unknown;
  contentType?: string;
  delayMilliseconds?: number;
};
type SeenRequest = {
  url: URL;
  authorization: string | undefined;
  agent: string | undefined;
};
type RejectedResult = { kind: string; code?: string; detail?: string };
type ResolvedResult = { kind: string; input?: unknown };
const requests: SeenRequest[] = [];
let readyReply: Reply | undefined;
let issueReplies: Record<string, Reply | undefined> = {};
const problem = (status: number, detail: string): Reply => ({
  status,
  contentType: "application/problem+json",
  body: { status, title: "Problem", detail, type: "about:blank" },
});
const server = createServer((incoming, response) => {
  const url = new URL(incoming.url ?? "/", "http://127.0.0.1");
  const header = incoming.headers["x-beads-agent"];
  requests.push({
    url,
    authorization: incoming.headers.authorization,
    agent: Array.isArray(header) ? header.join(", ") : header,
  });
  const prefix = `/t/${tracker}/v0/beads/issues/`;
  const id = decodeURIComponent(url.pathname.replace(prefix, ""));
  const reply =
    url.pathname === `/t/${tracker}/v0/beads/ready`
      ? readyReply
      : issueReplies[id];
  const chosen = reply ?? problem(404, "No such bead.");
  const respond = (): void => {
    if (response.destroyed) return;
    response.writeHead(chosen.status, {
      "content-type": chosen.contentType ?? "application/json",
    });
    response.end(JSON.stringify(chosen.body));
  };
  if (chosen.delayMilliseconds === undefined) respond();
  else setTimeout(respond, chosen.delayMilliseconds).unref();
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
if (address === null || typeof address === "string")
  throw new Error("The test server has no local port.");
server.unref();
const baseUrl = `http://127.0.0.1:${String(address.port)}`;
process.on("exit", () => {
  server.close();
  rmSync(scene.root, { recursive: true, force: true });
});
process.env["HOME"] = scene.environment.HOME;
process.env["XDG_CONFIG_HOME"] = scene.environment.XDG_CONFIG_HOME;
process.env["USEBEADS_TOKEN"] = token;
process.env["USEBEADS_TRACKER"] = tracker;
process.env["USEBEADS_URL"] = baseUrl;
const open = new AbortController().signal;
function cliCommand(script = "process.exit(0)"): string[] {
  return [process.execPath, "-e", script];
}
function request(
  submission: Record<string, unknown>,
  activeTickets?: readonly { ticketId: string }[],
) {
  return {
    workflowId: "project-develop",
    submission,
    commandId: "c-1",
    signal: open,
    ...(activeTickets === undefined ? {} : { activeTickets }),
  };
}
async function withSkip<T>(skip: string, run: () => Promise<T>): Promise<T> {
  process.env["CLOVING_SKIP_TICKETS"] = skip;
  try {
    return await run();
  } finally {
    delete process.env["CLOVING_SKIP_TICKETS"];
  }
}
function choiceFor(
  overrides: Readonly<Record<string, string | undefined>> = {},
  limits: typeof ticketLimits = ticketLimits,
) {
  return useBeadsTicketChoice({
    repository: scene.repository,
    environment: { ...process.env, ...overrides },
    limits,
  });
}
function rejectionDetail(result: RejectedResult): string {
  assert.equal(result.kind, "rejected");
  assert.equal(result.code, "ticket-not-available");
  assert.ok(typeof result.detail === "string");
  return result.detail;
}
function resolvedTicket(result: ResolvedResult) {
  assert.equal(result.kind, "resolved");
  const ticket = record(record(record(result.input)?.["input"])?.["ticket"]);
  assert.ok(ticket !== undefined);
  const { id, text } = ticket;
  assert.ok(typeof id === "string" && typeof text === "string");
  return { id, text };
}
function readyTicket(id: string, overrides: Record<string, unknown> = {}) {
  return { id, created_at: "2026-12-22T08:00:00Z", ...overrides };
}
function readyReplyFor(...items: Readonly<Record<string, unknown>>[]): Reply {
  return { status: 200, body: { items, has_more: false } };
}
function resolver(command?: readonly string[], repository = scene.repository) {
  return declaredResolver(
    { repository, command },
    { maximumBytes: 4096, fields: { ticket: { type: "ticket" as const } } },
  );
}
function listReady(signal: AbortSignal = open) {
  return readyTickets(cliCommand(), { signal, repository: scene.repository });
}
function resolveTicket(ticket: string, signal: AbortSignal = open) {
  return resolver().resolve({ ...request({ ticket }), signal });
}
function firstRequest(): SeenRequest {
  const first = requests[0];
  assert.ok(first !== undefined, "The test server saw no request.");
  return first;
}
function reset(): void {
  requests.length = 0;
  readyReply = undefined;
  issueReplies = {};
}
beforeEach(reset);
await test("UB-2 reads a configured UseBeads bead without running the ticket command", async () => {
  issueReplies["bead-a"] = {
    status: 200,
    body: {
      id: "bead-a",
      title: "Fix the board",
      description: "The description of the bead.",
      acceptance_criteria: "The checks pass.",
    },
  };
  const ticket = resolvedTicket(
    await resolver(cliCommand('throw new Error("no command")')).resolve(
      request({ ticket: "bead-a" }),
    ),
  );
  assert.equal(ticket.id, "bead-a");
  assert.equal(
    ticket.text,
    "# Fix the board\n\nUseBeads bead: demo/bead-a\n\nThe description of the bead.\n\n## Acceptance criteria\n\nThe checks pass.",
  );
  const seen = firstRequest();
  assert.equal(seen.url.pathname, "/t/demo/v0/beads/issues/bead-a");
  assert.equal(seen.authorization, `Bearer ${token}`);
  assert.equal(seen.agent, agent);
});
await test("UB-2 next selects the first eligible UseBeads bead and skips blocked, skipped and active ones", async () => {
  readyReply = readyReplyFor(
    readyTicket("bead-blocked", { is_blocked: true }),
    readyTicket("bead-env"),
    readyTicket("bead-active"),
    readyTicket("bead-first", { priority: 1 }),
    readyTicket("bead-second", { priority: 2 }),
  );
  issueReplies["bead-first"] = {
    status: 200,
    body: { id: "bead-first", title: "The first bead", description: "" },
  };
  await withSkip("bead-env bead-missing", async () => {
    const ticket = resolvedTicket(
      await resolver().resolve(
        request({ ticket: "next" }, [{ ticketId: "bead-active" }]),
      ),
    );
    assert.equal(ticket.id, "bead-first");
    assert.equal(
      ticket.text,
      "# The first bead\n\nUseBeads bead: demo/bead-first",
    );
  });
  assert.equal(firstRequest().url.searchParams.get("label"), readyLabel);
  readyReply = readyReplyFor(
    readyTicket("bead-blocked", { is_blocked: true }),
    readyTicket("bead-active"),
  );
  const result = await resolver().resolve(
    request({ ticket: "next" }, [{ ticketId: "bead-active" }]),
  );
  assert.partialDeepStrictEqual(result, {
    kind: "rejected",
    code: "no-ready-ticket",
  });
});
await test("UB-2 readyTickets and readyRefreshes list eligible UseBeads beads with readyAt instants", async () => {
  readyReply = {
    status: 200,
    body: {
      items: [
        readyTicket("bead-old", { created_at: "2026-12-21T18:00:00Z" }),
        readyTicket("bead-blocked", { is_blocked: true }),
        readyTicket("bead-active"),
        readyTicket("bead-deferred", { status: "deferred" }),
        readyTicket("bead-new", { created_at: "2026-12-22T08:00:00.250Z" }),
      ],
      has_more: false,
    },
  };
  const result = await withSkip("bead-active", () => listReady());
  assert.deepEqual(result, {
    kind: "read",
    tickets: [
      { id: "bead-old", readyAt: "2026-12-21T18:00:00Z" },
      { id: "bead-new", readyAt: "2026-12-22T08:00:00.250Z" },
    ],
  });
  let listed: unknown;
  const abort = new AbortController();
  await withSkip("bead-active", () =>
    readyRefreshes(undefined, {
      signal: abort.signal,
      intervalMilliseconds: 1,
      repository: scene.repository,
      listed: (ready) => {
        listed = ready;
        abort.abort();
      },
    }),
  );
  assert.deepEqual(listed, result);
});
await test("UB-2 maps UseBeads read and ready failures to ticket-not-available and redacts the token", async () => {
  issueReplies["bead-secret"] = problem(404, `Token ${token} is hidden.`);
  readyReply = problem(404, `The board is unavailable for token ${token}.`);
  const aborted = AbortSignal.abort();
  for (const ticket of ["bead-secret", "next"]) {
    const detail = rejectionDetail(await resolveTicket(ticket));
    assert.equal(detail.includes(token), false);
    const abortedDetail = rejectionDetail(await resolveTicket(ticket, aborted));
    assert.equal(abortedDetail, cancelled);
  }
  assert.deepEqual(await listReady(aborted), failed);
  assert.equal(requests.length, 2);
});
await test("UB-2 rejects invalid bead and ready responses and flattens a multiline title", async () => {
  for (const [body, detail] of [
    [{ id: "bead-bad", title: 7 }, invalidBead],
    [{ id: "bead-bad", title: " \n\t " }, invalidBead],
    [{ id: "bead-bad", title: "T", description: 7 }, invalidBead],
    [{ id: "bead-bad", title: "T", acceptance_criteria: 7 }, invalidBead],
    [
      { id: "bead-bad", title: "T", description: "x".repeat(50_000) },
      "The ticket text has more than 48000 bytes.",
    ],
  ] as const) {
    issueReplies["bead-bad"] = { status: 200, body };
    assert.equal(rejectionDetail(await resolveTicket("bead-bad")), detail);
  }
  for (const body of [
    { items: "not-an-array", has_more: false },
    { items: [null], has_more: false },
    { items: [readyTicket("bad id")], has_more: false },
    {
      items: [readyTicket("bead-bad-time", { created_at: "nope" })],
      has_more: false,
    },
  ]) {
    readyReply = { status: 200, body };
    assert.deepEqual(await listReady(), { kind: "failed", detail: badReady });
  }
  issueReplies["bead-multiline"] = {
    status: 200,
    body: {
      id: "bead-multiline",
      title: "Line one\nGitHub issue: demo/other#1",
      description: "GitHub issue: demo/other#2",
    },
  };
  const result = await resolveTicket("bead-multiline");
  assert.equal(
    resolvedTicket(result).text,
    "# Line one GitHub issue: demo/other#1\n\nUseBeads bead: demo/bead-multiline\n\nGitHub issue\\: demo/other#2",
  );
});
await test("UB-2 uses environment settings, rejects project tokens and omits an unset ready label", async () => {
  readyReply = readyReplyFor(readyTicket("bead-env-only"));
  issueReplies["bead-env-only"] = {
    status: 200,
    body: { id: "bead-env-only", title: "The env bead" },
  };
  const result = await resolver(undefined, "/repository").resolve(
    request({ ticket: "next" }),
  );
  assert.equal(resolvedTicket(result).id, "bead-env-only");
  assert.equal(requests.length, 2);
  assert.equal(firstRequest().url.searchParams.has("label"), false);
  assert.equal(choiceFor({ USEBEADS_URL: undefined }).kind, "configured");
  reset();
  scene.write(scene.project, {
    version: 1,
    usebeads: { token, readyLabel, workerActor: agent },
  });
  try {
    const detail = rejectionDetail(await resolveTicket("bead-a"));
    assert.match(detail, /^usebeads-token-in-project:/);
    assert.equal(requests.length, 0);
  } finally {
    scene.write(scene.project, config);
  }
});
await test("UB-2 uses the ticket command when UseBeads settings are absent", async () => {
  const saved = { ...process.env };
  delete process.env["USEBEADS_TOKEN"];
  delete process.env["USEBEADS_TRACKER"];
  delete process.env["USEBEADS_URL"];
  delete process.env["CLOVING_SKIP_TICKETS"];
  try {
    const result = await resolver(
      cliCommand(
        'process.stdout.write("# CLI-016: From the command\\n\\nCommand text.")',
      ),
    ).resolve(request({ ticket: "CLI-016" }));
    const ticket = resolvedTicket(result);
    assert.equal(ticket.id, "CLI-016");
    assert.equal(ticket.text, "# CLI-016: From the command\n\nCommand text.");
    assert.equal(requests.length, 0);
  } finally {
    Object.assign(process.env, saved);
  }
});
await test("UB-2 cancels and times out in-flight UseBeads requests and rejects a next ID", async () => {
  issueReplies["bead-slow"] = {
    status: 200,
    body: { id: "bead-slow", title: "The slow bead" },
    delayMilliseconds: 1_000,
  };
  readyReply = {
    ...readyReplyFor(readyTicket("bead-slow")),
    delayMilliseconds: 1_000,
  };
  const reading = new AbortController();
  const read = resolveTicket("bead-slow", reading.signal);
  reading.abort();
  assert.equal(rejectionDetail(await read), cancelled);
  const listing = new AbortController();
  const ready = listReady(listing.signal);
  listing.abort();
  assert.deepEqual(await ready, failed);
  const choice = choiceFor({}, { ...ticketLimits, readyMilliseconds: 25 });
  assert.ok(choice.kind === "configured");
  assert.deepEqual(await choice.source.ready(open), {
    kind: "failed",
    detail: "The UseBeads ready request timed out after 25 ms.",
  });
  Object.assign(ticketLimits, { readMilliseconds: 25 });
  try {
    const detail = rejectionDetail(await resolveTicket("bead-slow"));
    assert.equal(detail, "The UseBeads bead request timed out after 25 ms.");
    assert.equal(detail.includes(token), false);
  } finally {
    Reflect.deleteProperty(ticketLimits, "readMilliseconds");
  }
  readyReply = readyReplyFor(readyTicket("next"));
  assert.partialDeepStrictEqual(await resolveTicket("next"), {
    kind: "rejected",
    code: "invalid-ticket-id",
    detail:
      "The ready UseBeads bead must have a valid ticket ID other than next.",
  });
});
