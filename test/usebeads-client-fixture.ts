import assert from "node:assert/strict";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { record } from "../src/protocol.ts";
import {
  UseBeadsClient,
  type UseBeadsClientOptions,
} from "../src/usebeads/client.ts";
import * as errors from "../src/usebeads/errors.ts";

export const token = "usb_pat1_test_token_value";
export const agent = "Cloving Test Agent";
export const ok = { status: 200, body: { ok: true } };
export const header = { "content-type": "application/problem+json" };
export const requestHeader = { "x-request-id": "header-id" };
export const liveClaim = {
  state: "live",
  verified_principal: "P",
  assignee: "A",
  lease_expires_at: "L",
  heartbeat_at: "H",
  fencing_token: 3,
  reclaimable: false,
};
export const invalidClaim = {
  state: "live",
  verified_principal: 7,
  assignee: 5,
  lease_expires_at: 7,
  fencing_token: "x",
  reclaimable: "yes",
};
export const leaseError =
  "UseBeadsProblemError|undefined|invalid_lease_seconds|out_of_range";
export const rateError = "UseBeadsRateLimitError|429|rate_limited|undefined";
export const fix =
  "usebeads-token-in-project: remove usebeads.token from .cloving/config.json and set USEBEADS_TOKEN in the environment or move usebeads.token to private settings.";
export type Headers = Record<string, string>;
export type Req = [string, string, [IncomingHttpHeaders, string]];
export type Reply = { status: number; body?: unknown; headers?: Headers };
export type Fields = Readonly<Record<string, unknown>>;
export const requests: Req[] = [];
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
export function respond(replies: (Reply | undefined)[]): void {
  queued = [...replies];
  requests.length = 0;
}
export const base = { token, tracker: "demo", agent };
export function clientFor(options: UseBeadsClientOptions = {}): UseBeadsClient {
  return new UseBeadsClient({ ...base, url: baseUrl, ...options });
}
export const problemReply = (status: number, fields: Fields): Reply => ({
  status,
  body: { status, ...fields },
  headers: header,
});
export function headerValue(request: Req, name: string): string | undefined {
  const value = request[2][0][name];
  return typeof value === "string" ? value : undefined;
}
export function requestAt(index: number): Req {
  const request = requests[index];
  assert.ok(request !== undefined);
  return request;
}
export const writeKey = (request: Req) =>
  headerValue(request, "idempotency-key");
export function json(index: number): Record<string, unknown> {
  return record(JSON.parse(requestAt(index)[2][1])) ?? {};
}
export async function failureOf(
  promise: Promise<unknown>,
): Promise<errors.UseBeadsProblemError> {
  const error = await promise.catch((reason: unknown) => reason);
  assert.ok(error instanceof errors.UseBeadsProblemError);
  return error;
}
export function thrown(run: () => unknown): Error {
  let caught: unknown;
  try {
    run();
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof Error);
  return caught;
}
export function classify(e: errors.UseBeadsProblemError): string {
  return `${e.constructor.name}|${String(e.status)}|${e.code}|${String(e.reason)}`;
}
