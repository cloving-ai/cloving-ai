import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { record } from "../src/protocol.ts";
import {
  UseBeadsClient,
  type UseBeadsClientOptions,
} from "../src/usebeads/client.ts";
import * as errors from "../src/usebeads/errors.ts";
import { jitteredDelay, retryAfterMs } from "../src/usebeads/http.ts";
import {
  resolveUseBeadsSettings,
  useBeadsStatus,
} from "../src/usebeads/settings.ts";
import { settingsScene } from "./project-settings-fixture.ts";
const token = "usb_pat1_test_token_value";
const agent = "Cloving Test Agent";
const ok = { status: 200, body: { ok: true } };
const header = { "content-type": "application/problem+json" };
const requestHeader = { "x-request-id": "header-id" };
const liveClaim =
  '{"state":"live","assignee":"A","lease_expires_at":"L","heartbeat_at":"H","fencing_token":3}';
const liveHeaders = { x_claim: liveClaim, "idempotency-replayed": "true" };
const invalidClaim =
  '{"state":"live","assignee":5,"lease_expires_at":7,"fencing_token":"x"}';
const leaseError =
  "UseBeadsProblemError|undefined|invalid_lease_seconds|out_of_range";
const rateError = "UseBeadsRateLimitError|429|rate_limited|undefined";
const fix =
  "usebeads-token-in-project: remove usebeads.token from .cloving/config.json and set USEBEADS_TOKEN in the environment or move usebeads.token to private settings.";
type Headers = Record<string, string>;
type Req = [string, string, [IncomingHttpHeaders, string]];
type Reply = { status: number; body?: unknown; headers?: Headers };
type Fields = Readonly<Record<string, unknown>>;
const requests: Req[] = [];
let queued: (Reply | undefined)[] = [];
const server: Server = createServer((request, response) => {
  let body = "";
  request.setEncoding("utf8");
  request.on("data", (chunk: string) => {
    body += chunk;
  });
  request.on("end", () => {
    requests.push([
      request.method ?? "",
      request.url ?? "",
      [request.headers, body],
    ]);
    const reply = queued.shift();
    if (reply === undefined) return;
    response.writeHead(reply.status, reply.headers);
    if (reply.headers?.["x-stall"] === "1") {
      response.flushHeaders();
      return;
    }
    const payload = reply.body;
    if (payload === undefined) {
      response.end();
      return;
    }
    response.end(
      typeof payload === "string" ? payload : JSON.stringify(payload),
    );
  });
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
server.unref();
const address = server.address();
assert.ok(address !== null && typeof address !== "string");
const baseUrl = `http://127.0.0.1:${String(address.port)}`;
function respond(replies: (Reply | undefined)[]): void {
  queued = [...replies];
  requests.length = 0;
}
const base = { token, tracker: "demo", agent };
function clientFor(options: UseBeadsClientOptions = {}): UseBeadsClient {
  return new UseBeadsClient({ ...base, url: baseUrl, ...options });
}
const problemReply = (status: number, fields: Fields): Reply => ({
  status,
  body: { status, ...fields },
  headers: header,
});
function headerValue(request: Req, name: string): string | undefined {
  const value = request[2][0][name];
  return typeof value === "string" ? value : undefined;
}
function requestAt(index: number): Req {
  const request = requests[index];
  assert.ok(request !== undefined);
  return request;
}
function writeKey(request: Req): string | undefined {
  return headerValue(request, "idempotency-key");
}
function json(index: number): Record<string, unknown> {
  return record(JSON.parse(requestAt(index)[2][1])) ?? {};
}
async function failureOf(
  promise: Promise<unknown>,
): Promise<errors.UseBeadsProblemError> {
  const error = await promise.catch((reason: unknown) => reason);
  assert.ok(error instanceof errors.UseBeadsProblemError);
  return error;
}
function thrown(run: () => unknown): Error {
  try {
    run();
  } catch (error) {
    assert.ok(error instanceof Error);
    return error;
  }
  assert.fail("expected throw");
}
function classify(e: errors.UseBeadsProblemError): string {
  return `${e.constructor.name}|${String(e.status)}|${e.code}|${String(e.reason)}`;
}
await test("UseBeads client sends headers, retries writes and honours Retry-After", async () => {
  respond([ok, { status: 200 }, { status: 200 }]);
  const result = await clientFor().ready({ status: "open", limit: 5 });
  await clientFor().commentIssue("b-1", { text: "one", actor: "A" });
  await clientFor().commentIssue("b-1", { text: "two", actor: "A" });
  assert.deepEqual(result.data, { ok: true });
  const read = requestAt(0);
  assert.equal(read[1], "/t/demo/v0/beads/ready?status=open&limit=5");
  assert.equal(headerValue(read, "authorization"), `Bearer ${token}`);
  assert.equal(headerValue(read, "x-beads-agent"), agent);
  assert.equal(headerValue(read, "idempotency-key"), undefined);
  assert.equal(headerValue(requestAt(1), "content-type"), "application/json");
  assert.ok(writeKey(requestAt(1)) !== undefined);
  assert.ok(writeKey(requestAt(1)) !== writeKey(requestAt(2)));
  respond([undefined, { status: 201, body: { id: "b" } }]);
  const client = clientFor({ timeoutMs: 200, maxAttempts: 2 });
  const created = await client.createIssue({ title: "New" });
  assert.equal(writeKey(requestAt(0)), writeKey(requestAt(1)));
  assert.deepEqual(created.data, { id: "b" });
  respond([{ status: 429, headers: { "retry-after": "0.01" } }, ok]);
  await client.commentIssue("b-1", { text: "x", actor: "A" });
  assert.equal(writeKey(requestAt(0)), writeKey(requestAt(1)));
  const reply = (headers: Headers): Response =>
    new Response(null, { status: 429, headers });
  assert.equal(retryAfterMs(reply({ "retry-after": "2" })), 2000);
  const fallback = { "retry-after": "bad", x_retry_after_seconds: "3" };
  assert.equal(retryAfterMs(reply(fallback)), 3000);
  const date = new Date(Date.now() + 100).toUTCString();
  assert.equal(typeof retryAfterMs(reply({ "retry-after": date })), "number");
  assert.ok(jitteredDelay(0) < 100 && jitteredDelay(undefined) < 1100);
  respond([]);
  const one = clientFor({ timeoutMs: 20, maxAttempts: 1 });
  const timeout = await failureOf(one.ready());
  const expected = [
    "UseBeadsTimeoutError|undefined|timeout|request_timeout",
    "UseBeadsNetworkError|undefined|network_error|fetch_failed",
  ];
  assert.equal(classify(timeout), expected[0]);
  respond([{ status: 201, headers: { "x-stall": "1" } }, ok]);
  const stallClient = clientFor({ timeoutMs: 30, maxAttempts: 2 });
  const stalled = await stallClient.createIssue({ title: "S" });
  assert.deepEqual(stalled.data, { ok: true });
  assert.equal(writeKey(requestAt(0)), writeKey(requestAt(1)));
  const offline = clientFor({ url: "http://127.0.0.1:1", maxAttempts: 1 });
  assert.equal(classify(await failureOf(offline.ready())), expected[1]);
});
await test("UseBeads client maps problem and rate-limit responses without leaking tokens", async () => {
  const cases: readonly (readonly [number, Fields, string])[] = [
    [401, { code: "unauthorized", detail: token }, "Unauthorized"],
    [403, { code: "board_frozen", reason: "frozen" }, "Forbidden"],
    [404, { code: "not_found" }, "NotFound"],
    [409, { code: "already_claimed", reason: "already_claimed" }, "Conflict"],
    [409, { code: "precondition_failed", reason: "stale_claim" }, "Conflict"],
  ];
  for (const [status, fields, name] of cases) {
    respond([problemReply(status, fields)]);
    const error = await failureOf(clientFor().ready());
    assert.equal(error.constructor.name, `UseBeads${name}Error`);
    assert.equal(error.status, status);
    assert.equal(error.code, fields["code"]);
    assert.equal(error.reason, fields["reason"]);
    assert.ok(!String(error).includes(token) && !error.message.includes(token));
  }
  respond([
    { status: 404, body: { code: "not_found" }, headers: requestHeader },
    { status: 400, body: { code: 7, detail: 5 } },
    { status: 500, body: `down ${token}` },
    { status: 200, body: "bad" },
  ]);
  const headerError = await failureOf(clientFor().ready());
  assert.equal(headerError.requestId, "header-id");
  for (const expected of [
    "UseBeadsProblemError|400|http_400|undefined",
    "UseBeadsProblemError|500|http_500|undefined",
    "UseBeadsProblemError|200|invalid_response|undefined",
  ]) {
    const error = await failureOf(clientFor().ready());
    assert.equal(classify(error), expected);
    assert.ok(!String(error).includes(token) && !error.message.includes(token));
  }
  const reply = problemReply(429, {
    code: "rate_limited",
    detail: `busy ${token}`,
  });
  reply.headers = { ...header, x_retry_after_seconds: "0.075" };
  respond([reply]);
  const error = await failureOf(clientFor({ maxAttempts: 1 }).ready());
  assert.equal(classify(error), rateError);
  assert.equal(error.detail, "busy [redacted]");
  assert.ok(error instanceof errors.UseBeadsRateLimitError);
  assert.equal(error.retryAfterMs, 75);
});
await test("UseBeads client parses claims and enforces token privacy", async () => {
  const claim = (raw: string) => ({ status: 200, headers: { x_claim: raw } });
  respond([{ status: 200, headers: liveHeaders }]);
  const live = await clientFor().getIssue("b-1", { includeComments: true });
  assert.ok(requestAt(0)[1].endsWith("?include_comments=true"));
  assert.equal(live.claim?.fencingToken, 3);
  assert.equal(live.replayed, true);
  respond([{ status: 204 }]);
  const empty = await clientFor().heartbeatIssue("b-1");
  assert.equal(empty.claim, undefined);
  assert.equal(requests.at(-1)?.[1], "/t/demo/v0/beads/issues/b-1:heartbeat");
  respond([{ status: 200 }]);
  assert.equal((await clientFor().health()).data, undefined);
  assert.equal(requests.at(-1)?.[1], "/t/demo/healthz");
  respond([{ status: 200, body: "not json" }]);
  const badJson = await failureOf(clientFor().getIssue("b-1"));
  assert.equal(badJson.code, "invalid_response");
  assert.equal(badJson.status, 200);
  respond([
    claim("not json"),
    claim("[]"),
    claim('{"state":"wat"}'),
    claim(invalidClaim),
  ]);
  for (let index = 0; index < 3; index += 1) {
    assert.equal((await clientFor().getIssue("b-1")).claim, undefined);
  }
  const invalid = (await clientFor().getIssue("b-1")).claim;
  assert.equal(invalid?.state, "live");
  assert.equal(invalid.fencingToken, undefined);
  const fixture = settingsScene();
  const { environment, repository } = fixture;
  try {
    const project = { version: 1, usebeads: { tracker: "p", token } };
    fixture.write(fixture.project, project);
    const error = thrown(() =>
      resolveUseBeadsSettings({ environment, repository }),
    );
    assert.equal(error.message, fix);
    const status = useBeadsStatus({
      token,
      tracker: "demo",
      url: "http://x",
      workerActor: "A",
      readyLabel: "r",
    });
    assert.ok(!status.includes(token) && status.includes("token=[redacted]"));
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});
await test("UseBeads client validates constructor options", async () => {
  for (const factory of [
    () => new UseBeadsClient({ tracker: "demo", agent }),
    () => new UseBeadsClient({ token: "bad", tracker: "demo", agent }),
  ]) {
    const error = thrown(factory);
    assert.ok(error instanceof errors.UseBeadsUnauthorizedError);
  }
  const bad: readonly Partial<UseBeadsClientOptions>[] = [
    { tracker: undefined },
    { tracker: "-bad" },
    { agent: undefined },
    { url: "not a url" },
    { url: "ftp://example.test" },
    { timeoutMs: 0 },
  ];
  for (const options of bad) {
    const error = thrown(() => new UseBeadsClient({ ...base, ...options }));
    assert.ok(error instanceof errors.UseBeadsProblemError);
    assert.ok(!error.message.includes(token));
  }
  for (const leaseSeconds of [0, 86401, 1.5]) {
    const error = await failureOf(
      clientFor().claimIssue("b-1", { actor: "A", leaseSeconds }),
    );
    assert.equal(classify(error), leaseError);
  }
});
await test("UseBeads client builds write routes and fencing headers", async () => {
  respond(Array.from({ length: 15 }, () => ok));
  const c = clientFor();
  await c.context({ include: "all" });
  await c.dependencies({ state: "open" });
  await c.createIssue({ title: "N", parent_id: "p", dependencies: ["d"] });
  await c.updateIssue("b-1", {
    changes: { title: "y" },
    revision: "r",
    expectedVersion: 2,
    fencingToken: 3,
  });
  await c.closeIssue("b-1", {
    reason: "d",
    force: true,
    expectedVersion: 4,
    fencingToken: 5,
  });
  await c.reopenIssue("b-1");
  await c.claimIssue("b-1", { actor: "A" });
  await c.claimIssue("b-1", { actor: "A", leaseSeconds: 30 });
  await c.claimNext({ actor: "A", filters: { status: "open", limit: 5 } });
  await c.heartbeatIssue("b-1");
  await c.releaseIssue("b-1", { actor: "A" });
  await c.releaseIssue("b-1", {
    actor: "A",
    fencingToken: 5,
    force: true,
    expectedAssignee: "B",
  });
  await c.commentIssue("b-1", { text: "hi", actor: "A" });
  await c.addDependency({ issue_id: "b-1", depends_on: "b-2" });
  await c.removeDependency({ issue_id: "b-1", depends_on: "b-2" });
  assert.equal(requests.length, 15);
  assert.equal(requestAt(0)[1], "/t/demo/v0/beads/context?include=all");
  assert.equal(json(2)["parent_id"], "p");
  assert.equal(requestAt(3)[1], "/t/demo/v0/beads/issues/b-1");
  assert.deepEqual(json(3), { title: "y", expected_version: 2 });
  assert.equal(headerValue(requestAt(3), "if-match"), '"r"');
  assert.equal(headerValue(requestAt(3), "x_fencing_token"), "3");
  assert.deepEqual(json(4), { reason: "d", force: true, expected_version: 4 });
  assert.equal(json(6)["x_lease_seconds"], 7200);
  assert.equal(json(7)["x_lease_seconds"], 30);
  assert.ok(requestAt(8)[1].endsWith("issues:claimNext?status=open"));
  assert.ok(!requestAt(8)[1].includes("limit"));
  assert.equal(json(8)["x_lease_seconds"], 7200);
  assert.equal(json(11)["expected_assignee"], "B");
  assert.equal(requestAt(13)[1], "/t/demo/v0/beads/dependencies:add");
  assert.equal(requestAt(14)[1], "/t/demo/v0/beads/dependencies:remove");
});
await test("UseBeads settings resolve precedence and discovery", () => {
  const { repository: repo, ...fixture } = settingsScene();
  try {
    const read = (env: Readonly<NodeJS.ProcessEnv> = fixture.environment) =>
      resolveUseBeadsSettings({ environment: env, repository: repo });
    const show = (env?: NodeJS.ProcessEnv) => JSON.stringify(read(env));
    const write = (path: string, usebeads: Record<string, string>) => {
      fixture.write(path, { version: 1, usebeads });
    };
    const beads = join(repo, ".beads/usebeads.json");
    mkdirSync(join(repo, ".beads"), { recursive: true });
    writeFileSync(beads, '{"tracker":"b"}');
    assert.equal(show(), '{"tracker":"b"}');
    write(fixture.project, { tracker: "p", url: "http://p" });
    assert.equal(show(), '{"tracker":"p","url":"http://p"}');
    write(fixture.privateFile, {
      token: "usb_pat1_p",
      tracker: "v",
      url: "https://v",
      workerActor: "V",
      readyLabel: "R",
    });
    const stored =
      '{"token":"usb_pat1_p","tracker":"v","url":"https://v","workerActor":"V","readyLabel":"R"}';
    assert.equal(show(), stored);
    const env: NodeJS.ProcessEnv = { ...fixture.environment };
    env["USEBEADS_API_KEY"] = "usb_pat1_a";
    env["USEBEADS_TRACKER"] = "e";
    env["USEBEADS_URL"] = "http://e";
    const fromKey =
      '{"token":"usb_pat1_a","tracker":"e","url":"http://e","workerActor":"V","readyLabel":"R"}';
    assert.equal(show(env), fromKey);
    env["USEBEADS_TOKEN"] = "usb_pat1_t";
    env["USEBEADS_TRACKER"] = "";
    env["USEBEADS_URL"] = "";
    const fromToken =
      '{"token":"usb_pat1_t","tracker":"v","url":"https://v","workerActor":"V","readyLabel":"R"}';
    assert.equal(show(env), fromToken);
    for (const path of [fixture.project, fixture.privateFile]) rmSync(path);
    for (const [contents, pattern] of [
      ["not json", /invalid-usebeads-json/],
      ["[]", /invalid-usebeads-json/],
      ['{"tracker":5}', /invalid-usebeads-tracker/],
      ['{"tracker":" "}', /invalid-usebeads-tracker/],
    ] as const) {
      writeFileSync(beads, contents);
      assert.throws(read, pattern);
    }
    writeFileSync(beads, "{}");
    const empty =
      "usebeads: token=missing tracker=unset url=default workerActor=unset readyLabel=unset";
    assert.equal(useBeadsStatus(read()), empty);
    rmSync(beads);
    assert.equal(show(), "{}");
    mkdirSync(beads);
    assert.throws(read, /unreadable-usebeads-file/);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});
