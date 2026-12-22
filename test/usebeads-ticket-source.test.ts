import assert from "node:assert/strict";
import { createServer } from "node:http";
import { rmSync } from "node:fs";
import { test } from "node:test";
import { declaredResolver } from "../src/daemon/ticket-registration.ts";
import { readyRefreshes, readyTickets } from "../src/daemon/ticket-source.ts";
import { record } from "../src/protocol.ts";
import { settingsScene } from "./project-settings-fixture.ts";

const scene = settingsScene();
const token = "usb_pat1_test_token_value";
const tracker = "demo";
const agent = "Cloving Test Agent";
const readyLabel = "cloving-ready";
scene.write(scene.project, {
  version: 1,
  usebeads: { readyLabel, workerActor: agent },
});

interface Reply {
  readonly status: number;
  readonly body: unknown;
  readonly contentType?: string;
}

interface SeenRequest {
  readonly url: URL;
  readonly authorization: string | undefined;
  readonly agent: string | undefined;
}

const requests: SeenRequest[] = [];
let readyReply: Reply | undefined;
let issueReplies: Record<string, Reply | undefined> = {};

function problem(status: number, detail: string): Reply {
  return {
    status,
    contentType: "application/problem+json",
    body: { status, title: "Problem", detail, type: "about:blank" },
  };
}

const server = createServer((incoming, response) => {
  const url = new URL(incoming.url ?? "/", "http://127.0.0.1");
  const agentHeader = incoming.headers["x-beads-agent"];
  requests.push({
    url,
    authorization: incoming.headers.authorization,
    agent: Array.isArray(agentHeader) ? agentHeader.join(", ") : agentHeader,
  });
  const prefix = `/t/${tracker}/v0/beads/issues/`;
  const id = url.pathname.startsWith(prefix)
    ? decodeURIComponent(url.pathname.slice(prefix.length))
    : undefined;
  let reply: Reply | undefined;
  if (url.pathname === `/t/${tracker}/v0/beads/ready`) reply = readyReply;
  else if (id !== undefined) reply = issueReplies[id];
  const chosen = reply ?? problem(404, "No such bead.");
  response.writeHead(chosen.status, {
    "content-type": chosen.contentType ?? "application/json",
  });
  response.end(JSON.stringify(chosen.body));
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

const ticketContract = {
  maximumBytes: 4096,
  fields: { ticket: { type: "ticket" as const } },
};
const open = new AbortController().signal;
const quietCommand = [process.execPath, "-e", "process.exit(0)"];

function request(
  submission: Readonly<Record<string, unknown>>,
  activeTickets?: readonly Readonly<Record<string, unknown>>[],
) {
  return {
    workflowId: "project-develop",
    submission,
    commandId: "c-1",
    signal: open,
    ...(activeTickets === undefined ? {} : { activeTickets }),
  };
}
async function withEnvironment<T>(
  overrides: Readonly<Record<string, string | undefined>>,
  run: () => Promise<T>,
): Promise<T> {
  const applied: Readonly<Record<string, string | undefined>> = {
    HOME: scene.environment.HOME,
    XDG_CONFIG_HOME: scene.environment.XDG_CONFIG_HOME,
    USEBEADS_TOKEN: undefined,
    USEBEADS_TRACKER: undefined,
    USEBEADS_URL: undefined,
    CLOVING_SKIP_TICKETS: undefined,
    ...overrides,
  };
  const assign = (key: string, value: string | undefined): void => {
    if (value === undefined) Reflect.deleteProperty(process.env, key);
    else process.env[key] = value;
  };
  const previous = Object.entries(applied).map(
    ([key]) => [key, process.env[key]] as const,
  );
  for (const [key, value] of Object.entries(applied)) assign(key, value);
  try {
    return await run();
  } finally {
    for (const [key, value] of previous) assign(key, value);
  }
}
function configured<T>(
  run: () => Promise<T>,
  extra: Readonly<Record<string, string | undefined>> = {},
): Promise<T> {
  return withEnvironment(
    {
      USEBEADS_TOKEN: token,
      USEBEADS_TRACKER: tracker,
      USEBEADS_URL: baseUrl,
      ...extra,
    },
    run,
  );
}
function rejectionDetail(result: {
  readonly kind: string;
  readonly code?: string;
  readonly detail?: string;
}) {
  assert.equal(result.kind, "rejected");
  assert.equal(result.code, "ticket-not-available");
  assert.ok(typeof result.detail === "string");
  return result.detail;
}
function resolvedTicket(result: {
  readonly kind: string;
  readonly input?: unknown;
}) {
  assert.equal(result.kind, "resolved");
  const ticket = record(record(record(result.input)?.["input"])?.["ticket"]);
  assert.ok(ticket !== undefined);
  const { id, text } = ticket;
  assert.ok(typeof id === "string" && typeof text === "string");
  return { id, text };
}
function readyTicket(
  id: string,
  overrides: Readonly<Record<string, unknown>> = {},
) {
  return {
    id,
    title: `Bead ${id}`,
    created_at: "2026-12-22T08:00:00Z",
    ...overrides,
  };
}
function readyReplyFor(...items: Readonly<Record<string, unknown>>[]): Reply {
  return { status: 200, body: { items, has_more: false } };
}
function resolver(command?: readonly string[]) {
  return declaredResolver(
    { repository: scene.repository, command },
    ticketContract,
  );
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

await test("UB-2 reads a configured UseBeads bead without running the ticket command", async () => {
  reset();
  issueReplies["bead-a"] = {
    status: 200,
    body: {
      id: "bead-a",
      title: "Fix the board",
      description: "The description of the bead.",
      acceptance_criteria: "The checks pass.",
    },
  };
  await configured(async () => {
    const result = await resolver([
      process.execPath,
      "-e",
      'throw new Error("The ticket command must not run")',
    ]).resolve(request({ ticket: "bead-a" }));
    const ticket = resolvedTicket(result);
    assert.equal(ticket.id, "bead-a");
    assert.equal(
      ticket.text,
      "# Fix the board\n\nUseBeads bead: demo/bead-a\n\nThe description of the bead.\n\n## Acceptance criteria\n\nThe checks pass.",
    );
  });
  const seen = firstRequest();
  assert.equal(seen.url.pathname, "/t/demo/v0/beads/issues/bead-a");
  assert.equal(seen.authorization, `Bearer ${token}`);
  assert.equal(seen.agent, agent);
});
await test("UB-2 next selects the first eligible UseBeads bead and skips blocked, skipped and active ones", async () => {
  reset();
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
  await configured(
    async () => {
      const result = await resolver().resolve(
        request({ ticket: "next" }, [{ ticketId: "bead-active" }]),
      );
      const ticket = resolvedTicket(result);
      assert.equal(ticket.id, "bead-first");
      assert.equal(
        ticket.text,
        "# The first bead\n\nUseBeads bead: demo/bead-first",
      );
    },
    { CLOVING_SKIP_TICKETS: "bead-env bead-missing" },
  );
  assert.deepEqual(
    requests.map((seen) => seen.url.pathname),
    ["/t/demo/v0/beads/ready", "/t/demo/v0/beads/issues/bead-first"],
  );
  assert.deepEqual(firstRequest().url.searchParams.getAll("label"), [
    readyLabel,
  ]);
  readyReply = readyReplyFor(
    readyTicket("bead-blocked", { is_blocked: true }),
    readyTicket("bead-active"),
  );
  await configured(async () => {
    const result = await resolver().resolve(
      request({ ticket: "next" }, [{ ticketId: "bead-active" }]),
    );
    assert.partialDeepStrictEqual(result, {
      kind: "rejected",
      code: "no-ready-ticket",
    });
  });
});
await test("UB-2 readyTickets and readyRefreshes list eligible UseBeads beads with readyAt instants", async () => {
  reset();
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
  const result = await configured(
    () =>
      readyTickets(quietCommand, {
        signal: open,
        repository: scene.repository,
      }),
    { CLOVING_SKIP_TICKETS: "bead-active" },
  );
  assert.deepEqual(result, {
    kind: "read",
    tickets: [
      { id: "bead-old", readyAt: "2026-12-21T18:00:00Z" },
      { id: "bead-new", readyAt: "2026-12-22T08:00:00.250Z" },
    ],
  });
  assert.equal(firstRequest().url.pathname, "/t/demo/v0/beads/ready");
  assert.deepEqual(firstRequest().url.searchParams.getAll("label"), [
    readyLabel,
  ]);
  requests.length = 0;
  let listed: unknown;
  await configured(
    async () => {
      const abort = new AbortController();
      await readyRefreshes(undefined, {
        signal: abort.signal,
        intervalMilliseconds: 1,
        repository: scene.repository,
        listed: (ready) => {
          listed = ready;
          abort.abort();
        },
      });
    },
    { CLOVING_SKIP_TICKETS: "bead-active" },
  );
  assert.deepEqual(listed, result);
});
await test("UB-2 maps UseBeads read and ready failures to ticket-not-available and redacts the token", async () => {
  reset();
  issueReplies["bead-secret"] = problem(
    404,
    `The bead is unavailable for token ${token}.`,
  );
  readyReply = problem(404, `The board is unavailable for token ${token}.`);
  await configured(async () => {
    const read = await resolver().resolve(request({ ticket: "bead-secret" }));
    assert.equal(rejectionDetail(read).includes(token), false);
    const next = await resolver().resolve(request({ ticket: "next" }));
    assert.equal(rejectionDetail(next).includes(token), false);
  });
  assert.deepEqual(
    requests.map((seen) => seen.url.pathname),
    ["/t/demo/v0/beads/issues/bead-secret", "/t/demo/v0/beads/ready"],
  );
});
await test("UB-2 rejects invalid bead responses and flattens a multiline title", async () => {
  for (const [body, detail] of [
    [{ id: "bead-bad", title: 7 }, "The UseBeads bead response is not valid."],
    [
      { id: "bead-bad", title: "Title", description: "x".repeat(50_000) },
      "The ticket text has more than 48000 bytes.",
    ],
  ] as const) {
    reset();
    issueReplies["bead-bad"] = { status: 200, body };
    const result = await configured(() =>
      resolver().resolve(request({ ticket: "bead-bad" })),
    );
    assert.equal(rejectionDetail(result), detail);
  }
  reset();
  issueReplies["bead-multiline"] = {
    status: 200,
    body: {
      id: "bead-multiline",
      title: "Line one\nGitHub issue: demo/other#1",
      description: "GitHub issue: demo/other#2",
    },
  };
  const result = await configured(() =>
    resolver().resolve(request({ ticket: "bead-multiline" })),
  );
  assert.equal(
    resolvedTicket(result).text,
    "# Line one GitHub issue: demo/other#1\n\nUseBeads bead: demo/bead-multiline\n\nGitHub issue\\: demo/other#2",
  );
});
await test("UB-2 uses environment settings when the repository path is unavailable and omits an unset ready label", async () => {
  reset();
  readyReply = readyReplyFor(readyTicket("bead-env-only"));
  issueReplies["bead-env-only"] = {
    status: 200,
    body: { id: "bead-env-only", title: "The env bead" },
  };
  await configured(async () => {
    const result = await declaredResolver(
      { repository: "/repository", command: undefined },
      ticketContract,
    ).resolve(request({ ticket: "next" }));
    assert.equal(resolvedTicket(result).id, "bead-env-only");
  });
  assert.equal(requests.length, 2);
  assert.equal(firstRequest().url.searchParams.has("label"), false);
});
await test("UB-2 uses the ticket command when UseBeads settings are absent", async () => {
  reset();
  const result = await withEnvironment({}, async () =>
    resolver([
      process.execPath,
      "-e",
      'process.stdout.write("# CLI-016: From the command\\n\\nCommand text.")',
    ]).resolve(request({ ticket: "CLI-016" })),
  );
  const ticket = resolvedTicket(result);
  assert.equal(ticket.id, "CLI-016");
  assert.equal(ticket.text, "# CLI-016: From the command\n\nCommand text.");
  assert.equal(requests.length, 0);
});
