import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type * as Intents from "../broker/actor/delivery-intents.ts";
import { record } from "../protocol.ts";
import * as errors from "../usebeads/errors.ts";
import * as http from "../usebeads/http.ts";
import { resolveUseBeadsSettings } from "../usebeads/settings.ts";
import type { EffectDelivery } from "./delivery-router.ts";
import * as journal from "./operation-journal.ts";
type AdapterOutcome = Intents.AdapterOutcome;
type DeliveryIntent = Intents.DeliveryIntent;
type ProtectedIntent = Intents.ProtectedIntent;
export interface UseBeadsWorkerSettings {
  readonly repository: string;
  readonly journal: string;
  readonly document: (digest: string) => Promise<string | undefined>;
}
type Config = UseBeadsWorkerSettings;
type Fields = Readonly<Record<string, unknown>>;
type Method = "GET" | "POST" | "PATCH";
type BodyMaker = (fields: Fields, agent: string) => unknown;
type Route = readonly [Method, string, BodyMaker?];
type Connection = NonNullable<ReturnType<typeof connectionOf>>;
type OutcomePromise = Promise<AdapterOutcome>;
type Fencing = { intent: ProtectedIntent; fields: Fields };
type Claim = { intent: ProtectedIntent; token: number };
type Call = Fencing & {
  connection: Connection;
  fencingToken: number | undefined;
  signal: AbortSignal;
};
type Active = { stopping: AbortController; result: OutcomePromise };
type Attempt = { signal: AbortSignal; timeout: AbortSignal; attempt: number };
type Request = { intent: ProtectedIntent; signal: AbortSignal };
type Problem = errors.UseBeadsProblemError;
class InvalidPayload extends Error {}
class MissingClaimToken extends Error {}
const stopped: AdapterOutcome = { kind: "stopped" };
const worker = "usebeads";
const methodNames =
  "ready get create add-dependency claim renew release comment update close";
export const methods = new Set(methodNames.split(" "));
const reads = new Set(["ready", "get"]);
const fenced = new Set(["renew", "release", "update", "close"]);
const writes = new Set([...methods].slice(2));
const updateNames =
  "changes revision if_match fencing_token fencingToken x_fencing_token expected_version expectedVersion";
const updateKeys = new Set(updateNames.split(" "));
const leaseKeys = ["x_lease_seconds", "lease_seconds", "leaseSeconds"];
const versionKeys = ["expected_version", "expectedVersion"];
const routes: Readonly<Record<string, Route>> = {
  ready: ["GET", "ready"],
  get: ["GET", "issues/{target}"],
  create: ["POST", "issues", (fields) => fields],
  "add-dependency": ["POST", "dependencies:add", (fields) => fields],
  claim: ["POST", "issues/{target}:claim", claimInput],
  renew: ["POST", "issues/{target}:heartbeat", () => ({})],
  release: ["POST", "issues/{target}:release", releaseInput],
  comment: ["POST", "issues/{target}/comments", commentInput],
  update: ["PATCH", "issues/{target}", updateInput],
  close: ["POST", "issues/{target}:close", closeInput],
};
const failed = (reason: string): AdapterOutcome => ({ kind: "failed", reason });
const unknown = (evidence: string): AdapterOutcome => ({
  kind: "unknown",
  evidence,
});
function completed(receipt: string, result: string): AdapterOutcome {
  return { kind: "completed", worker, receipt, result };
}
function own(intent: DeliveryIntent): intent is ProtectedIntent {
  return (
    intent.kind === "protected-effect" &&
    intent.capability === "usebeads" &&
    methods.has(String(intent.method)) &&
    Boolean(intent.target && intent.payload)
  );
}
function connectionOf(config: Config) {
  const r = resolveUseBeadsSettings({
    environment: process.env,
    repository: config.repository,
  });
  if (!r.token || !r.tracker) return undefined;
  const base = `${http.normalizeBaseUrl(r.url)}/t/${encodeURIComponent(r.tracker)}`;
  return { token: r.token, agent: r.workerActor ?? "cloving", base };
}
function textValue(fields: Fields, name: string) {
  const value = fields[name];
  if (value !== undefined && typeof value !== "string")
    throw new InvalidPayload();
  return value;
}
function integerFields(fields: Fields, names: readonly string[]) {
  for (const name of names) {
    const value = fields[name];
    if (value === undefined) continue;
    if (typeof value !== "number" || !Number.isSafeInteger(value))
      throw new InvalidPayload();
    return value;
  }
  return undefined;
}
function flag(fields: Fields, name: string) {
  const value = fields[name];
  if (value !== undefined && typeof value !== "boolean")
    throw new InvalidPayload();
  return value;
}
function queryOf(fields: Fields): http.UseBeadsQuery {
  const query: Record<string, string | number | boolean> = {};
  for (const [name, value] of Object.entries(fields))
    if (["string", "number", "boolean"].includes(typeof value))
      query[name] = String(value);
  return query;
}
function claimsFolder(config: Config, intent: ProtectedIntent): string {
  const key = journal.operationKey(`${intent.runId}:${intent.target}`);
  return join(config.journal, "claims", key);
}
async function fencingFor(config: Config, request: Fencing) {
  if (!fenced.has(request.intent.method)) return undefined;
  const folder = claimsFolder(config, request.intent);
  const stored = record(await journal.readRecord(folder, "claim.json"));
  const token = stored?.["fencingToken"];
  if (typeof token !== "number" || !Number.isSafeInteger(token))
    throw new MissingClaimToken();
  return token;
}
function claimTokenOf(result: http.UseBeadsResult): number {
  const data = record(result.data) ?? {};
  const nested = record(data["claim"]) ?? data;
  const value = result.claim?.fencingToken ?? nested["fencing_token"];
  if (typeof value !== "number" || !Number.isSafeInteger(value))
    throw new MissingClaimToken();
  return value;
}
async function rememberClaim(config: Config, claim: Claim) {
  await journal.writeRecord(claimsFolder(config, claim.intent), {
    name: "claim.json",
    value: { fencingToken: claim.token },
  });
}
function sendError(error: unknown, state: Attempt): Error | undefined {
  if (state.signal.aborted) return new Error("usebeads-aborted");
  if (error instanceof errors.UseBeadsProblemError) return error;
  if (!state.timeout.aborted) return http.networkError();
  if (state.attempt < http.defaultMaxAttempts) return undefined;
  return http.timeoutError(http.defaultTimeoutMs);
}
async function send(call: Call, spec: ReturnType<typeof requestOf>) {
  const { connection, signal } = call;
  for (let attempt = 1; ; attempt += 1) {
    const timeout = AbortSignal.timeout(http.defaultTimeoutMs);
    try {
      const response = await fetch(spec.url, {
        method: spec.method,
        headers: spec.headers,
        signal: AbortSignal.any([timeout, signal]),
        ...(spec.body === undefined ? {} : { body: spec.body }),
      });
      if (response.status === 429 && attempt < http.defaultMaxAttempts) {
        const waitMs = http.retryAfterMs(response);
        await response.text();
        await delay(http.jitteredDelay(waitMs), undefined, { signal });
        continue;
      }
      const text = await response.text();
      if (!response.ok)
        throw http.responseError({ response, text, token: connection.token });
      return http.successResult({ response, text });
    } catch (error) {
      const failure = sendError(error, { signal, timeout, attempt });
      if (failure === undefined) continue;
      throw failure;
    }
  }
}
function claimInput(fields: Fields, agent: string): unknown {
  return http.claimBody({
    actor: textValue(fields, "actor") ?? agent,
    leaseSeconds: integerFields(fields, leaseKeys),
  });
}
function releaseInput(fields: Fields, agent: string): Record<string, unknown> {
  const force = flag(fields, "force");
  const expected =
    textValue(fields, "expected_assignee") ??
    textValue(fields, "expectedAssignee");
  return {
    actor: textValue(fields, "actor") ?? agent,
    ...(force === undefined ? {} : { force }),
    ...(expected === undefined ? {} : { expected_assignee: expected }),
  };
}
function commentInput(fields: Fields, agent: string): unknown {
  const text = textValue(fields, "text");
  if (text === undefined) throw new InvalidPayload();
  return { text, actor: textValue(fields, "actor") ?? agent };
}
function updateInput(fields: Fields): Record<string, unknown> {
  const changes = record(fields["changes"]);
  const body: Record<string, unknown> = { ...(changes ?? {}) };
  for (const [name, value] of Object.entries(fields))
    if (!updateKeys.has(name)) body[name] = value;
  const expected = integerFields(fields, versionKeys);
  if (expected !== undefined) body["expected_version"] = expected;
  return body;
}
function closeInput(fields: Fields): unknown {
  return http.actionBody({
    reason: textValue(fields, "reason"),
    force: flag(fields, "force"),
    expectedVersion: integerFields(fields, versionKeys),
  });
}
function requestOf(call: Call) {
  const route = routes[call.intent.method];
  if (route === undefined) throw new Error("unsupported-effect");
  const [method, template, body] = route;
  const path = `/v0/beads/${template.replace("{target}", encodeURIComponent(call.intent.target))}`;
  let scoped: Readonly<Record<string, string>> = fenced.has(call.intent.method)
    ? http.fencingHeaders(call.fencingToken)
    : {};
  if (call.intent.method === "update")
    scoped = http.updateHeaders({
      revision:
        textValue(call.fields, "revision") ??
        textValue(call.fields, "if_match"),
      fencingToken: call.fencingToken,
    });
  const payload = body?.(call.fields, call.connection.agent);
  const headers: Record<string, string> = {
    Authorization: `Bearer ${call.connection.token}`,
    "X-Beads-Agent": call.connection.agent,
    Accept: "application/json",
    ...(reads.has(call.intent.method)
      ? {}
      : { "Idempotency-Key": journal.operationKey(call.intent.operationId) }),
    ...(payload === undefined ? {} : { "Content-Type": "application/json" }),
    ...scoped,
  };
  const query = reads.has(call.intent.method)
    ? queryOf(call.fields)
    : undefined;
  const base = `${call.connection.base}${path}`;
  return {
    method,
    url: `${base}${http.querySuffix({ query })}`,
    body: payload === undefined ? undefined : JSON.stringify(payload),
    headers,
  };
}
async function fieldsOf(config: Config, intent: ProtectedIntent) {
  const text = await config.document(intent.payload);
  if (text === undefined) throw new InvalidPayload();
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new InvalidPayload();
  }
  const fields = record(value);
  if (fields === undefined) throw new InvalidPayload();
  return fields;
}
function claimLost(error: errors.UseBeadsConflictError): boolean {
  const markers = [error.code, error.reason];
  return markers.includes("already_claimed") || markers.includes("stale_claim");
}
function problemReason(error: errors.UseBeadsProblemError): string {
  if (error.status === 401) return "usebeads-unauthorized";
  if (error.status === 403) return "usebeads-forbidden";
  if (error.status === 404) return "usebeads-not-found";
  if (error.status === 429) return "usebeads-rate-limited";
  if (error.code === "invalid_configuration")
    return "usebeads-configuration-failed";
  if (error.code.startsWith("invalid_")) return "usebeads-invalid-input";
  return "usebeads-failed";
}
function problemOutcome(error: Problem, result: string): AdapterOutcome {
  if (error.code === "invalid_response")
    return unknown("usebeads-invalid-response");
  if (error.status === 408 || (error.status ?? 0) >= 500)
    return unknown("usebeads-response-uncertain");
  if (error instanceof errors.UseBeadsConflictError)
    return failed(claimLost(error) ? "bead-claim-lost" : "usebeads-conflict");
  return { kind: "failed", reason: problemReason(error), result };
}
function failureOf(error: unknown): AdapterOutcome {
  if (error instanceof InvalidPayload) return failed("invalid-payload");
  if (error instanceof MissingClaimToken)
    return failed("usebeads-claim-token-missing");
  if (error instanceof errors.UseBeadsTimeoutError)
    return unknown("usebeads-timeout");
  if (error instanceof errors.UseBeadsNetworkError)
    return unknown("usebeads-network");
  const result = error instanceof Error ? error.message : "usebeads-failed";
  return error instanceof errors.UseBeadsProblemError
    ? problemOutcome(error, result)
    : { kind: "failed", reason: "usebeads-failed", result };
}
async function retained(folder: string, outcome: AdapterOutcome) {
  if (outcome.kind === "completed" || outcome.kind === "failed")
    await journal.writeRecord(folder, { name: "result.json", value: outcome });
  return outcome;
}
async function saved(folder: string): Promise<AdapterOutcome | undefined> {
  const stored = record(await journal.readRecord(folder, "result.json"));
  if (stored === undefined) return undefined;
  if (stored["kind"] === "failed") return failed(String(stored["reason"]));
  if (stored["kind"] === "completed")
    return completed(String(stored["receipt"]), String(stored["result"]));
  throw new Error("invalid-usebeads-journal");
}
async function submit(config: Config, request: Request): OutcomePromise {
  const { intent, signal } = request;
  const { folder } = journal.located(config.journal, intent.operationId);
  const known = await saved(folder);
  if (known !== undefined) return known;
  let responded = false;
  try {
    const fields = await fieldsOf(config, intent);
    const connection = connectionOf(config);
    if (connection === undefined)
      return await retained(folder, failed("usebeads-unconfigured"));
    const fencingToken = await fencingFor(config, { intent, fields });
    const call: Call = { intent, fields, connection, fencingToken, signal };
    const spec = requestOf(call);
    if (writes.has(intent.method))
      await journal.writeRecord(folder, {
        name: "write.json",
        value: { method: intent.method, target: intent.target },
      });
    const result = await send(call, spec);
    responded = true;
    if (intent.method === "claim")
      await rememberClaim(config, { intent, token: claimTokenOf(result) });
    const receipt = journal.operationKey(intent.operationId);
    return await retained(folder, completed(receipt, JSON.stringify(result)));
  } catch (error) {
    if (responded) return unknown("usebeads-completion-pending");
    if (signal.aborted)
      return writes.has(intent.method)
        ? unknown("usebeads-write-aborted")
        : stopped;
    const outcome = failureOf(error);
    return outcome.kind === "failed" ? retained(folder, outcome) : outcome;
  }
}
async function observed(
  config: Config,
  intent: ProtectedIntent,
): OutcomePromise {
  const { folder } = journal.located(config.journal, intent.operationId);
  const known = await saved(folder);
  if (known !== undefined) return known;
  const pending = record(await journal.readRecord(folder, "write.json"));
  if (pending === undefined) return { kind: "absent" };
  return unknown("usebeads-write-pending");
}
export function useBeadsWorker(config: Config): EffectDelivery {
  const active = new Map<string, Active>();
  const deliver = (intent: DeliveryIntent, signal: AbortSignal) => {
    if (!own(intent)) return Promise.resolve(failed("unsupported-effect"));
    if (signal.aborted) return Promise.resolve(stopped);
    const stopping = new AbortController();
    const result = submit(config, {
      intent,
      signal: AbortSignal.any([signal, stopping.signal]),
    }).finally(() => active.delete(intent.operationId));
    active.set(intent.operationId, { stopping, result });
    return result;
  };
  return {
    deliver,
    reconcile: (intent) => {
      if (!own(intent)) return Promise.resolve(failed("unsupported-effect"));
      return active.has(intent.operationId)
        ? Promise.resolve(unknown("usebeads-delivery-active"))
        : observed(config, intent);
    },
    retry: async (intent, signal) => {
      if (!own(intent)) return failed("unsupported-effect");
      const known = await observed(config, intent);
      return known.kind === "completed" || known.kind === "failed"
        ? known
        : deliver(intent, signal);
    },
    stop: async (intent) => {
      if (!own(intent)) return failed("unsupported-effect");
      const running = active.get(intent.operationId);
      running?.stopping.abort();
      await running?.result;
      const known = await observed(config, intent);
      return known.kind === "absent" ? stopped : known;
    },
  };
}
