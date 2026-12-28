import assert from "node:assert/strict";
import { test } from "node:test";
import {
  UseBeadsClient,
  type UseBeadsClientOptions,
} from "../src/usebeads/client.ts";
import * as errors from "../src/usebeads/errors.ts";
import { jitteredDelay, retryAfterMs } from "../src/usebeads/http.ts";
import {
  agent,
  base,
  classify,
  clientFor,
  type Fields,
  failureOf,
  header,
  headerValue,
  invalidClaim,
  json,
  leaseError,
  liveClaim,
  ok,
  problemReply,
  rateError,
  requestAt,
  requestHeader,
  requests,
  respond,
  thrown,
  token,
  writeKey,
} from "./usebeads-client-fixture.ts";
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
  const reply = (headers: Record<string, string>): Response =>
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
  respond([
    {
      status: 200,
      body: { id: "b-1", x_claim: liveClaim },
      headers: { "idempotency-replayed": "true" },
    },
  ]);
  const live = await clientFor().getIssue("b-1", { includeComments: true });
  assert.ok(requestAt(0)[1].endsWith("?include_comments=true"));
  const claim = live.claim;
  assert.ok(claim !== undefined);
  assert.equal(claim.state, "live");
  assert.equal(claim.verifiedPrincipal, "P");
  assert.equal(claim.assignee, "A");
  assert.equal(claim.leaseExpiresAt, "L");
  assert.equal(claim.heartbeatAt, "H");
  assert.equal(claim.fencingToken, 3);
  assert.equal(claim.reclaimable, false);
  assert.equal(live.replayed, true);
  respond([
    { status: 200, body: { issue: { id: "b-1", x_claim: liveClaim } } },
  ]);
  const nested = await clientFor().getIssue("b-1");
  assert.equal(nested.claim?.fencingToken, 3);
  respond([
    {
      status: 200,
      headers: { x_claim: JSON.stringify(liveClaim) },
      body: { id: "b-1" },
    },
  ]);
  assert.equal((await clientFor().getIssue("b-1")).claim, undefined);
  respond([{ status: 204 }]);
  const empty = await clientFor().heartbeatIssue("b-1");
  assert.equal(empty.claim, undefined);
  assert.equal(requests.at(-1)?.[1], "/t/demo/v0/beads/issues/b-1:heartbeat");
  assert.deepEqual(json(0), { actor: agent });
  respond([{ status: 200 }]);
  assert.equal((await clientFor().health()).data, undefined);
  assert.equal(requests.at(-1)?.[1], "/t/demo/healthz");
  respond([{ status: 200, body: "not json" }]);
  const badJson = await failureOf(clientFor().getIssue("b-1"));
  assert.equal(badJson.code, "invalid_response");
  assert.equal(badJson.status, 200);
  respond([
    { status: 200, body: { id: "b-1", x_claim: { state: "wat" } } },
    { status: 200, body: { id: "b-1", x_claim: {} } },
    { status: 200, body: { id: "b-1", x_claim: [] } },
    { status: 200, body: null },
  ]);
  for (let index = 0; index < 4; index += 1) {
    assert.equal((await clientFor().getIssue("b-1")).claim, undefined);
  }
});
await test("UseBeads client reports claim states and field types", async () => {
  respond([
    { status: 200, body: { id: "b-1", x_claim: invalidClaim } },
    { status: 200, body: { id: "b-1", x_claim: { state: "unleased" } } },
    { status: 200, body: { id: "b-1", x_claim: { state: "expired" } } },
    { status: 200, body: { id: "b-1", x_claim: { state: "none" } } },
    {
      status: 200,
      body: {
        id: "b-1",
        x_claim: { state: "live", fencing_token: Number.MAX_SAFE_INTEGER + 1 },
      },
    },
  ]);
  const invalid = (await clientFor().getIssue("b-1")).claim;
  assert.ok(invalid !== undefined);
  assert.equal(invalid.state, "live");
  assert.equal(invalid.verifiedPrincipal, undefined);
  assert.equal(invalid.assignee, undefined);
  assert.equal(invalid.leaseExpiresAt, undefined);
  assert.equal(invalid.heartbeatAt, undefined);
  assert.equal(invalid.fencingToken, undefined);
  assert.equal(invalid.reclaimable, undefined);
  assert.equal((await clientFor().getIssue("b-1")).claim?.state, "unleased");
  assert.equal((await clientFor().getIssue("b-1")).claim?.state, "expired");
  assert.equal((await clientFor().getIssue("b-1")).claim?.state, "none");
  assert.equal(
    (await clientFor().getIssue("b-1")).claim?.fencingToken,
    undefined,
  );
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
await test("UseBeads client builds issue routes and body fencing tokens", async () => {
  respond(Array.from({ length: 10 }, () => ok));
  const c = clientFor();
  await c.context({ include: "all" });
  await c.dependencies({ state: "open" });
  await c.createIssue({ title: "N", parent_id: "p", dependencies: ["d"] });
  await c.updateIssue("b-1", {
    changes: { title: "y" },
    revision: "r",
    expectedVersion: "2",
    fencingToken: 3,
  });
  await c.closeIssue("b-1", {
    reason: "d",
    force: true,
    expectedVersion: "4",
    fencingToken: 5,
  });
  await c.reopenIssue("b-1");
  await c.claimIssue("b-1", { actor: "A" });
  await c.claimIssue("b-1", { actor: "A", leaseSeconds: 30 });
  await c.claimNext({ actor: "A", filters: { status: "open", limit: 5 } });
  await c.heartbeatIssue("b-1");
  assert.equal(requests.length, 10);
  assert.equal(requestAt(0)[1], "/t/demo/v0/beads/context?include=all");
  assert.equal(json(2)["parent_id"], "p");
  assert.equal(requestAt(3)[1], "/t/demo/v0/beads/issues/b-1");
  assert.deepEqual(json(3), {
    actor: agent,
    patch: { title: "y" },
    expected_version: "2",
    x_fencing_token: 3,
  });
  assert.equal(headerValue(requestAt(3), "if-match"), '"r"');
  assert.deepEqual(json(4), {
    actor: agent,
    reason: "d",
    force: true,
    expected_version: "4",
    x_fencing_token: 5,
  });
  assert.deepEqual(json(5), { actor: agent });
  assert.equal(json(6)["x_lease_seconds"], 7200);
  assert.equal(json(7)["x_lease_seconds"], 30);
  assert.ok(requestAt(8)[1].endsWith("issues:claimNext?status=open"));
  assert.ok(!requestAt(8)[1].includes("limit"));
  assert.equal(json(8)["x_lease_seconds"], 7200);
  assert.deepEqual(json(9), { actor: agent });
  for (let index = 0; index < requests.length; index += 1)
    assert.equal(headerValue(requestAt(index), "x_fencing_token"), undefined);
});
await test("UseBeads client builds release, comment, reopen and dependency routes", async () => {
  respond(Array.from({ length: 6 }, () => ok));
  const c = clientFor();
  await c.releaseIssue("b-1", { actor: "A" });
  await c.releaseIssue("b-1", {
    actor: "A",
    fencingToken: 5,
    force: true,
    expectedAssignee: "B",
  });
  await c.commentIssue("b-1", { text: "hi", actor: "A" });
  await c.addDependency({
    edges: [{ issue_id: "b-1", depends_on_id: "b-2", type: "blocks" }],
  });
  await c.removeDependency({ issue_id: "b-1", depends_on_id: "b-2" });
  await c.reopenIssue("b-1", {
    actor: "R",
    reason: "again",
    expectedVersion: "6",
  });
  assert.equal(requests.length, 6);
  assert.deepEqual(json(0), { actor: "A" });
  assert.deepEqual(json(1), {
    actor: "A",
    force: true,
    expected_assignee: "B",
    x_fencing_token: 5,
  });
  assert.deepEqual(json(2), { author: "A", text: "hi" });
  assert.equal(requestAt(3)[1], "/t/demo/v0/beads/dependencies:add");
  assert.deepEqual(json(3), {
    actor: agent,
    edges: [{ issue_id: "b-1", depends_on_id: "b-2", type: "blocks" }],
  });
  assert.equal(requestAt(4)[1], "/t/demo/v0/beads/dependencies:remove");
  assert.deepEqual(json(4), {
    actor: agent,
    issue_id: "b-1",
    depends_on_id: "b-2",
  });
  assert.equal(requestAt(5)[1], "/t/demo/v0/beads/issues/b-1:reopen");
  assert.deepEqual(json(5), {
    actor: "R",
    reason: "again",
    expected_version: "6",
  });
  for (let index = 0; index < requests.length; index += 1)
    assert.equal(headerValue(requestAt(index), "x_fencing_token"), undefined);
});
