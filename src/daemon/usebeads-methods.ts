import { join } from "node:path";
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
type Fencing = { readonly intent: ProtectedIntent; readonly fields: Fields };
type Claim = { readonly intent: ProtectedIntent; readonly token: number };
type Call = Fencing & {
  readonly connection: Connection;
  readonly fencingToken: number | undefined;
};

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
const fencingKeys = ["fencing_token", "fencingToken", "x_fencing_token"];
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

function failed(reason: string): AdapterOutcome {
  return { kind: "failed", reason };
}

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

function queryOf(fields: Fields) {
  const query: Record<string, string | number | boolean> = {};
  for (const [name, value] of Object.entries(fields))
    if (
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "boolean"
    )
      query[name] = value;
  return query;
}

function claimsFolder(config: Config, intent: ProtectedIntent): string {
  return join(
    config.journal,
    "claims",
    journal.operationKey(`${intent.runId}:${intent.target}`),
  );
}

async function fencingFor(config: Config, request: Fencing) {
  const given = integerFields(request.fields, fencingKeys);
  if (given !== undefined) return given;
  if (!fenced.has(request.intent.method)) return undefined;
  const stored = record(
    await journal.readRecord(
      claimsFolder(config, request.intent),
      "claim.json",
    ),
  );
  const token = stored?.["fencingToken"];
  if (typeof token !== "number" || !Number.isSafeInteger(token))
    throw new MissingClaimToken();
  return token;
}

function claimTokenOf(result: http.UseBeadsResult): number {
  const data = record(result.data) ?? {};
  const nested = record(data["claim"]) ?? data;
  const value =
    result.claim?.fencingToken ??
    nested["fencing_token"] ??
    nested["fencingToken"];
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

async function send(call: Call, spec: ReturnType<typeof requestOf>) {
  const { connection, intent } = call;
  const headers = new Headers({
    Authorization: `Bearer ${connection.token}`,
    "X-Beads-Agent": connection.agent,
    Accept: "application/json",
  });
  if (spec.method !== "GET")
    headers.set("Idempotency-Key", journal.operationKey(intent.operationId));
  if (spec.body !== undefined) headers.set("Content-Type", "application/json");
  if (spec.headers !== undefined)
    for (const [name, value] of Object.entries(spec.headers))
      headers.set(name, value);
  const { response, text } = await http.fetchResponse({
    url: `${connection.base}${spec.path}${http.querySuffix({ query: spec.query })}`,
    method: spec.method,
    headers,
    body: spec.body === undefined ? undefined : JSON.stringify(spec.body),
    timeoutMs: http.defaultTimeoutMs,
    maxAttempts: http.defaultMaxAttempts,
  });
  if (!response.ok)
    throw http.responseError({ response, text, token: connection.token });
  return http.successResult({ response, text });
}

function claimInput(fields: Fields, agent: string): unknown {
  return http.claimBody({
    actor: textValue(fields, "actor") ?? agent,
    leaseSeconds: integerFields(fields, leaseKeys),
  });
}

function releaseInput(fields: Fields, agent: string): Record<string, unknown> {
  const body: Record<string, unknown> = {
    actor: textValue(fields, "actor") ?? agent,
  };
  const force = flag(fields, "force");
  const expected =
    textValue(fields, "expected_assignee") ??
    textValue(fields, "expectedAssignee");
  if (force !== undefined) body["force"] = force;
  if (expected !== undefined) body["expected_assignee"] = expected;
  return body;
}

function commentInput(fields: Fields, agent: string): unknown {
  const text = textValue(fields, "text");
  if (text === undefined) throw new InvalidPayload();
  return { text, actor: textValue(fields, "actor") ?? agent };
}

function updateInput(fields: Fields): Record<string, unknown> {
  const changes = record(fields["changes"]);
  const body: Record<string, unknown> =
    changes === undefined ? {} : { ...changes };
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

function headersFor(call: Call) {
  if (call.intent.method === "update")
    return http.updateHeaders({
      revision:
        textValue(call.fields, "revision") ??
        textValue(call.fields, "if_match"),
      fencingToken: call.fencingToken,
    });
  return fenced.has(call.intent.method)
    ? http.fencingHeaders(call.fencingToken)
    : undefined;
}

function requestOf(call: Call) {
  const route = routes[call.intent.method];
  if (route === undefined) throw new Error("unsupported-effect");
  const [method, template, body] = route;
  const path = `/v0/beads/${template.replace("{target}", encodeURIComponent(call.intent.target))}`;
  return {
    method,
    path,
    query: reads.has(call.intent.method) ? queryOf(call.fields) : undefined,
    body: body?.(call.fields, call.connection.agent),
    headers: headersFor(call),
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

function failureOf(error: unknown): AdapterOutcome {
  if (error instanceof InvalidPayload) return failed("invalid-payload");
  if (error instanceof MissingClaimToken)
    return failed("usebeads-claim-token-missing");
  if (error instanceof errors.UseBeadsTimeoutError)
    return { kind: "unknown", evidence: "usebeads-timeout" };
  if (error instanceof errors.UseBeadsNetworkError)
    return { kind: "unknown", evidence: "usebeads-network" };
  const result = error instanceof Error ? error.message : "usebeads-failed";
  if (!(error instanceof errors.UseBeadsProblemError))
    return { kind: "failed", reason: "usebeads-failed", result };
  if (error instanceof errors.UseBeadsConflictError)
    return {
      kind: "failed",
      reason: claimLost(error) ? "bead-claim-lost" : "usebeads-conflict",
      result,
    };
  return { kind: "failed", reason: problemReason(error), result };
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

async function submit(config: Config, intent: ProtectedIntent): OutcomePromise {
  const { folder } = journal.located(config.journal, intent.operationId);
  const known = await saved(folder);
  if (known !== undefined) return known;
  try {
    const fields = await fieldsOf(config, intent);
    const connection = connectionOf(config);
    if (connection === undefined)
      return await retained(folder, failed("usebeads-unconfigured"));
    if (writes.has(intent.method))
      await journal.writeRecord(folder, {
        name: "write.json",
        value: { method: intent.method, target: intent.target },
      });
    const fencingToken = await fencingFor(config, { intent, fields });
    const call: Call = { intent, fields, connection, fencingToken };
    const result = await send(call, requestOf(call));
    if (intent.method === "claim")
      await rememberClaim(config, { intent, token: claimTokenOf(result) });
    const receipt = journal.operationKey(intent.operationId);
    return await retained(folder, completed(receipt, JSON.stringify(result)));
  } catch (error) {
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
  return { kind: "unknown", evidence: "usebeads-write-pending" };
}

export function useBeadsWorker(config: Config): EffectDelivery {
  const deliver = async (intent: DeliveryIntent, signal: AbortSignal) => {
    if (!own(intent)) return failed("unsupported-effect");
    if (signal.aborted) return stopped;
    return submit(config, intent);
  };
  const reconcile = (intent: DeliveryIntent) =>
    own(intent)
      ? observed(config, intent)
      : Promise.resolve(failed("unsupported-effect"));
  return {
    deliver,
    reconcile,
    retry: async (intent, signal) => {
      if (!own(intent)) return failed("unsupported-effect");
      const known = await observed(config, intent);
      return known.kind === "completed" || known.kind === "failed"
        ? known
        : deliver(intent, signal);
    },
    stop: async (intent) => {
      if (!own(intent)) return failed("unsupported-effect");
      const known = await observed(config, intent);
      return known.kind === "absent" ? stopped : known;
    },
  };
}
