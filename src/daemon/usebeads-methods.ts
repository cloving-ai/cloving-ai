import { rm } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type * as Intents from "../broker/actor/delivery-intents.ts";
import { record } from "../protocol.ts";
import * as errors from "../usebeads/errors.ts";
import * as http from "../usebeads/http.ts";
import { resolveUseBeadsSettings as load } from "../usebeads/settings.ts";
import { issuePrivacy } from "./github-issue-privacy.ts";
import * as journal from "./operation-journal.ts";
import {
  type BodyMaker,
  claimInput,
  closeInput,
  commentInput,
  dependencyInput,
  firstText,
  InvalidPayload,
  releaseInput,
  renewInput,
  updateInput,
} from "./usebeads-payloads.ts";
type Outcome = Intents.AdapterOutcome;
type DeliveryIntent = Intents.DeliveryIntent;
type ProtectedIntent = Intents.ProtectedIntent;
type Config = {
  readonly repository: string;
  readonly journal: string;
  readonly worktrees: string;
  readonly privateTexts?: readonly string[] | undefined;
  readonly document: (digest: string) => Promise<string | undefined>;
};
type Fields = Readonly<Record<string, unknown>>;
type Method = "GET" | "POST" | "PATCH";
type Route = readonly [Method, string, BodyMaker?];
type Fencing = { intent: ProtectedIntent; fields: Fields };
type Call = Fencing & {
  connection: ReturnType<typeof connectionOf>;
  fencingToken: number | undefined;
  signal: AbortSignal;
};
type Active = { stopping: AbortController; result: Promise<Outcome> };
type Request = { intent: ProtectedIntent; signal: AbortSignal };
type Failure = { error: unknown; signal: AbortSignal; timeout: AbortSignal };
type Problem = errors.UseBeadsProblemError;
class MissingClaimToken extends Error {}
class Refused extends Error {}
class Unconfigured extends Error {}
const stopped: Outcome = { kind: "stopped" };
const missing: Outcome = { kind: "absent" };
const reads = new Set(["ready", "get"]);
const fenced = new Set(["renew", "release", "update", "close"]);
const routes: Readonly<Record<string, Route>> = {
  ready: ["GET", "ready"],
  get: ["GET", "issues/{target}"],
  create: ["POST", "issues", (fields) => fields],
  "add-dependency": ["POST", "dependencies:add", dependencyInput],
  claim: ["POST", "issues/{target}:claim", claimInput],
  renew: ["POST", "issues/{target}:heartbeat", renewInput],
  release: ["POST", "issues/{target}:release", releaseInput],
  comment: ["POST", "issues/{target}/comments", commentInput],
  update: ["PATCH", "issues/{target}", updateInput],
  close: ["POST", "issues/{target}:close", closeInput],
};
export const methods = new Set(Object.keys(routes));
const writes = new Set(Object.keys(routes).filter((m) => !reads.has(m)));
const failed = (reason: string): Outcome => ({ kind: "failed", reason });
const unknown = (evidence: string): Outcome => ({ kind: "unknown", evidence });
const writePending = unknown("usebeads-write-pending");
const writeAborted = unknown("usebeads-write-aborted");
const isAborted = (signal: AbortSignal) => signal.aborted;
const done = (o: Outcome) => o.kind === "completed" || o.kind === "failed";
const abortedOutcome = (intent: ProtectedIntent) =>
  writes.has(intent.method) ? writeAborted : stopped;
function completed(receipt: string, result: string): Outcome {
  return { kind: "completed", worker: "usebeads", receipt, result };
}
function own(intent: DeliveryIntent): intent is ProtectedIntent {
  return (
    intent.kind === "protected-effect" &&
    intent.capability === "usebeads" &&
    methods.has(String(intent.method)) &&
    Boolean(intent.payload) &&
    (String(intent.method) === "ready" || Boolean(intent.target))
  );
}
function connectionOf(config: Config) {
  const r = load({ environment: process.env, repository: config.repository });
  if (!r.token || !r.tracker) throw new Unconfigured();
  const base = `${http.normalizeBaseUrl(r.url)}/t/${encodeURIComponent(r.tracker)}`;
  return { token: r.token, agent: r.workerActor ?? "cloving", base };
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
function sendFailure({ error, signal, timeout }: Failure): never {
  if (signal.aborted) throw new Error("usebeads-aborted", { cause: error });
  if (error instanceof errors.UseBeadsProblemError) throw error;
  if (timeout.aborted) throw http.timeoutError(http.defaultTimeoutMs);
  throw http.networkError();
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
      sendFailure({ error, signal, timeout });
    }
  }
}
function requestOf(call: Call) {
  const { fields, intent } = call;
  const route = routes[intent.method];
  if (route === undefined) throw new Error("unsupported-effect");
  const [method, template, body] = route;
  const path = `/v0/beads/${template.replace("{target}", encodeURIComponent(intent.target))}`;
  const revision = firstText(fields, ["revision", "if_match"]);
  const scoped = intent.method === "update" ? http.updateHeaders(revision) : {};
  const payload = body?.(fields, call);
  const headers: Record<string, string> = {
    Authorization: `Bearer ${call.connection.token}`,
    "X-Beads-Agent": call.connection.agent,
    Accept: "application/json",
    ...scoped,
  };
  if (!reads.has(intent.method))
    headers["Idempotency-Key"] = journal.operationKey(intent.operationId);
  if (payload !== undefined) headers["Content-Type"] = "application/json";
  const query = reads.has(intent.method) ? queryOf(fields) : undefined;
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
  if (intent.method === "create") checkCreate(config, fields);
  return fields;
}
function collectText(value: unknown, parts: string[]): void {
  if (typeof value === "string") parts.push(value);
  else if (Array.isArray(value)) {
    for (const item of value) collectText(item, parts);
  } else if (typeof value === "object" && value !== null) {
    parts.push(...Object.keys(value));
    for (const item of Object.values(value)) collectText(item, parts);
  } else if (typeof value === "number" || typeof value === "boolean")
    parts.push(String(value));
}
function checkCreate(config: Config, fields: Fields): void {
  const parts: string[] = [];
  collectText(fields, parts);
  try {
    issuePrivacy(parts.join("\n"), {
      settings: {
        repository: config.repository,
        worktrees: config.worktrees,
        privateTexts: config.privateTexts,
      },
    });
  } catch (error) {
    if (
      error instanceof Error &&
      ["private-path-in-change", "private-texts-not-set"].includes(
        error.message,
      )
    )
      throw new Refused(error.message);
    throw error;
  }
  const title = fields["title"];
  if (typeof title === "string" && Buffer.byteLength(title, "utf8") > 500)
    throw new Refused("usebeads-invalid-input");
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
function problemOutcome(error: Problem, result: string): Outcome {
  if (error.code === "invalid_response")
    return unknown("usebeads-invalid-response");
  if (error.status === 408 || (error.status ?? 0) >= 500)
    return unknown("usebeads-response-uncertain");
  if (error instanceof errors.UseBeadsConflictError)
    return failed(claimLost(error) ? "bead-claim-lost" : "usebeads-conflict");
  return { kind: "failed", reason: problemReason(error), result };
}
function failureOf(error: unknown): Outcome {
  if (error instanceof Unconfigured) return failed("usebeads-unconfigured");
  if (error instanceof InvalidPayload) return failed("invalid-payload");
  if (error instanceof Refused) return failed(error.message);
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
const savePrivate = async (folder: string, [name, value]: [string, unknown]) =>
  journal.writeRecord(folder, { name, value, permissions: "private" });
async function saveClaim(
  config: Config,
  details: { intent: ProtectedIntent; result: http.UseBeadsResult },
) {
  const { intent, result } = details;
  const token = http.fencingTokenFromData(result.data);
  if (token === undefined) throw new MissingClaimToken();
  await savePrivate(claimsFolder(config, intent), [
    "claim.json",
    { fencingToken: token },
  ]);
}
async function retained(folder: string, outcome: Outcome) {
  if (done(outcome)) await savePrivate(folder, ["result.json", outcome]);
  return outcome;
}
async function saved(folder: string): Promise<Outcome | undefined> {
  const stored = record(await journal.readRecord(folder, "result.json"));
  if (stored === undefined) return undefined;
  const result = stored["result"];
  const preserved = typeof result === "string" ? { result } : {};
  if (stored["kind"] === "failed" && typeof stored["reason"] === "string")
    return { kind: "failed", reason: stored["reason"], ...preserved };
  if (
    stored["kind"] === "completed" &&
    typeof stored["receipt"] === "string" &&
    typeof result === "string"
  )
    return completed(stored["receipt"], result);
  throw new Error("invalid-usebeads-journal");
}
type Mark = "fresh" | "plain";
async function markWrite(
  folder: string,
  request: Request,
): Promise<Outcome | Mark> {
  const { intent, signal } = request;
  if (!writes.has(intent.method)) return "plain";
  const prior = await journal.readRecord(folder, "write.json");
  if (prior !== undefined) return isAborted(signal) ? writePending : "plain";
  if (isAborted(signal)) return stopped;
  const marker = { method: intent.method, target: intent.target };
  await savePrivate(folder, ["write.json", marker]);
  if (!isAborted(signal)) return "fresh";
  await rm(join(folder, "write.json"), { force: true });
  return stopped;
}
async function releaseAborted(
  folder: string,
  { request, mark }: { request: Request; mark: Mark },
): Promise<Outcome> {
  if (mark === "plain" && writes.has(request.intent.method))
    return writePending;
  if (mark === "fresh") await rm(join(folder, "write.json"), { force: true });
  return stopped;
}
async function submit(config: Config, request: Request): Promise<Outcome> {
  const { intent, signal } = request;
  const { folder } = journal.located(config.journal, intent.operationId);
  const prior = await observed(config, intent);
  if (done(prior)) return prior;
  let responded = false;
  try {
    const fields = await fieldsOf(config, intent);
    const connection = connectionOf(config);
    const fencingToken = await fencingFor(config, { intent, fields });
    const call: Call = { intent, fields, connection, fencingToken, signal };
    const spec = requestOf(call);
    const written = await markWrite(folder, request);
    if (typeof written !== "string") return written;
    if (signal.aborted)
      return await releaseAborted(folder, { request, mark: written });
    const result = await send(call, spec);
    responded = true;
    if (intent.method === "claim") await saveClaim(config, { intent, result });
    const receipt = journal.operationKey(intent.operationId);
    return await retained(folder, completed(receipt, JSON.stringify(result)));
  } catch (error) {
    if (responded) return unknown("usebeads-completion-pending");
    if (signal.aborted) return abortedOutcome(intent);
    const outcome = failureOf(error);
    if (outcome.kind !== "failed") return outcome;
    return prior.kind === "unknown" ? writePending : retained(folder, outcome);
  }
}
async function observed(config: Config, intent: ProtectedIntent) {
  const { folder } = journal.located(config.journal, intent.operationId);
  const known = await saved(folder);
  if (known !== undefined) return known;
  const marker = await journal.readRecord(folder, "write.json");
  return marker === undefined ? missing : writePending;
}
async function stoppedWhenAbsent(config: Config, intent: ProtectedIntent) {
  const known = await observed(config, intent);
  return known.kind === "absent" ? stopped : known;
}
export function useBeadsWorker(config: Config) {
  const active = new Map<string, Active>();
  const deliver = (intent: DeliveryIntent, signal: AbortSignal) => {
    if (!own(intent)) return Promise.resolve(failed("unsupported-effect"));
    if (signal.aborted) return stoppedWhenAbsent(config, intent);
    const running = active.get(intent.operationId);
    if (running !== undefined) return running.result;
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
    reconcile: (intent: DeliveryIntent) => {
      if (!own(intent)) return Promise.resolve(failed("unsupported-effect"));
      if (!active.has(intent.operationId)) return observed(config, intent);
      return Promise.resolve(unknown("usebeads-delivery-active"));
    },
    retry: async (intent: DeliveryIntent, signal: AbortSignal) => {
      if (!own(intent)) return failed("unsupported-effect");
      const known = await observed(config, intent);
      if (done(known)) return known;
      return deliver(intent, signal);
    },
    stop: async (intent: DeliveryIntent) => {
      if (!own(intent)) return failed("unsupported-effect");
      active.get(intent.operationId)?.stopping.abort();
      await active.get(intent.operationId)?.result;
      return stoppedWhenAbsent(config, intent);
    },
    close: async () => {
      const entries = [...active.values()];
      for (const entry of entries) entry.stopping.abort();
      await Promise.allSettled(entries.map((entry) => entry.result));
    },
  };
}
