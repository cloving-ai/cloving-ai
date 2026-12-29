import { setTimeout as delay } from "node:timers/promises";
import { record } from "../protocol.ts";
import {
  problemError,
  UseBeadsNetworkError,
  UseBeadsProblemError,
  UseBeadsTimeoutError,
} from "./errors.ts";

export const defaultBaseUrl = "https://usebeads.com";
export const defaultTimeoutMs = 10_000;
export const defaultMaxAttempts = 3;
export const defaultLeaseSeconds = 7200;
const maximumLeaseSeconds = 86_400;
const retryJitterMs = 100;
const tokenPattern = /^usb_(?:ak1|pat1|oat1)_\S+$/;
const trackerPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

export type UseBeadsQuery = Readonly<
  Record<string, string | number | boolean | undefined>
>;

export interface UseBeadsClaim {
  readonly state: "live" | "none" | "unleased" | "expired";
  readonly verifiedPrincipal: string | undefined;
  readonly assignee: string | undefined;
  readonly leaseExpiresAt: string | undefined;
  readonly heartbeatAt: string | undefined;
  readonly fencingToken: number | undefined;
  readonly reclaimable: boolean | undefined;
}

export interface UseBeadsResult {
  readonly data: unknown;
  readonly claim: UseBeadsClaim | undefined;
  readonly replayed: boolean;
}

interface QueryInput {
  readonly query?: UseBeadsQuery | undefined;
  readonly omit?: readonly string[] | undefined;
}

interface SuccessInput {
  readonly response: Response;
  readonly text: string;
}

interface IssueActionBodyInput {
  readonly actor: string;
  readonly fencingToken?: number | undefined;
  readonly reason?: string | undefined;
  readonly force?: boolean | undefined;
  readonly expectedAssignee?: string | undefined;
  readonly expectedVersion?: string | undefined;
}

interface UpdateBodyInput {
  readonly actor: string;
  readonly patch: Readonly<Record<string, unknown>>;
  readonly fencingToken?: number | undefined;
  readonly expectedVersion?: string | undefined;
}

interface ClaimBodyInput {
  readonly actor: string;
  readonly leaseSeconds?: number | undefined;
}

export interface FetchRequestInput {
  readonly url: string;
  readonly method: string;
  readonly headers: Headers;
  readonly body: string | undefined;
  readonly timeoutMs: number;
  readonly maxAttempts: number;
}

export interface FetchOutcome {
  readonly response: Response;
  readonly text: string;
}

export function configurationError(
  reason: string,
  detail: string,
): UseBeadsProblemError {
  return new UseBeadsProblemError({
    code: "invalid_configuration",
    reason,
    detail,
  });
}

export function validToken(token: string | undefined): token is string {
  return token !== undefined && tokenPattern.test(token);
}

export function validTracker(tracker: string | undefined): tracker is string {
  return tracker !== undefined && trackerPattern.test(tracker);
}

export function validAgent(agent: string | undefined): agent is string {
  return agent !== undefined && /^\S(?:\S| \S)*$/.test(agent);
}

export function normalizeBaseUrl(url: string | undefined): string {
  let parsed: URL;
  try {
    parsed = new URL(url ?? defaultBaseUrl);
  } catch {
    throw configurationError("invalid_url", "UseBeads url must be a URL.");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:")
    throw configurationError(
      "invalid_url",
      "UseBeads url must use http or https.",
    );
  if (
    parsed.protocol === "http:" &&
    !/^(?:localhost|127\.0\.0\.1|\[::1\])$/.test(parsed.hostname)
  )
    throw configurationError(
      "insecure_url",
      "UseBeads url must use https unless it targets localhost.",
    );
  return parsed.href.replace(/\/+$/, "");
}

export function integerOption(input: {
  readonly value: number | undefined;
  readonly fallback: number;
  readonly minimum: number;
  readonly name: string;
}): number {
  const value = input.value ?? input.fallback;
  if (!Number.isInteger(value) || value < input.minimum)
    throw configurationError(
      `invalid_${input.name}`,
      `${input.name} must be an integer of at least ${String(input.minimum)}.`,
    );
  return value;
}

export function querySuffix(input: QueryInput): string {
  if (input.query === undefined) return "";
  const omit = input.omit ?? [];
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(input.query)) {
    if (value === undefined || omit.includes(name)) continue;
    params.append(name, String(value));
  }
  const text = params.toString();
  return text === "" ? "" : `?${text}`;
}

function stringOrUndefined(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function parseClaim(value: unknown): UseBeadsClaim | undefined {
  const fields = record(value);
  if (fields === undefined) return undefined;
  const state = fields["state"];
  if (
    state !== "live" &&
    state !== "none" &&
    state !== "unleased" &&
    state !== "expired"
  )
    return undefined;
  const fencingToken = fields["fencing_token"];
  const reclaimable = fields["reclaimable"];
  return {
    state,
    verifiedPrincipal: stringOrUndefined(fields["verified_principal"]),
    assignee: stringOrUndefined(fields["assignee"]),
    leaseExpiresAt: stringOrUndefined(fields["lease_expires_at"]),
    heartbeatAt: stringOrUndefined(fields["heartbeat_at"]),
    fencingToken:
      typeof fencingToken === "number" && Number.isSafeInteger(fencingToken)
        ? fencingToken
        : undefined,
    reclaimable: typeof reclaimable === "boolean" ? reclaimable : undefined,
  };
}

function claimFromData(data: unknown): UseBeadsClaim | undefined {
  const fields = record(data);
  if (fields === undefined) return undefined;
  const direct = parseClaim(fields["x_claim"]);
  if (direct !== undefined) return direct;
  const issue = record(fields["issue"]);
  return issue === undefined ? undefined : parseClaim(issue["x_claim"]);
}

export function fencingTokenFromData(data: unknown): number | undefined {
  const value = record(data)?.["x_fencing_token"];
  if (typeof value === "number" && Number.isSafeInteger(value)) return value;
  return claimFromData(data)?.fencingToken;
}

export function successResult(input: SuccessInput): UseBeadsResult {
  let data: unknown;
  if (input.text.trim() !== "") {
    try {
      data = JSON.parse(input.text);
    } catch {
      throw new UseBeadsProblemError({
        status: input.response.status,
        code: "invalid_response",
        detail: "UseBeads response body is not valid JSON.",
      });
    }
  }
  return {
    data,
    claim: claimFromData(data),
    replayed:
      input.response.headers.get("idempotency-replayed")?.toLowerCase() ===
      "true",
  };
}

function parseRetryAfter(value: string, now: number): number | undefined {
  const trimmed = value.trim();
  const seconds = Number(trimmed);
  if (trimmed !== "" && Number.isFinite(seconds) && seconds >= 0)
    return Math.ceil(seconds * 1000);
  const parsed = Date.parse(trimmed);
  if (!Number.isFinite(parsed)) return undefined;
  return Math.max(0, parsed - now);
}

export function retryAfterMs(response: Response): number | undefined {
  const retryAfter = response.headers.get("retry-after") ?? undefined;
  const primary =
    retryAfter === undefined
      ? undefined
      : parseRetryAfter(retryAfter, Date.now());
  if (primary !== undefined) return primary;
  const seconds = response.headers.get("x_retry_after_seconds") ?? undefined;
  return seconds === undefined
    ? undefined
    : parseRetryAfter(seconds, Date.now());
}

export function jitteredDelay(retryAfter: number | undefined): number {
  const base = retryAfter ?? 1000;
  return base + Math.floor(Math.random() * retryJitterMs);
}

export function timeoutError(timeoutMs: number): UseBeadsTimeoutError {
  return new UseBeadsTimeoutError({
    code: "timeout",
    reason: "request_timeout",
    detail: `UseBeads request timed out after ${String(timeoutMs)} ms.`,
  });
}

export function networkError(): UseBeadsNetworkError {
  return new UseBeadsNetworkError({
    code: "network_error",
    reason: "fetch_failed",
    detail: "UseBeads request failed before a response arrived.",
  });
}

export function updateHeaders(
  revision: string | undefined,
): Readonly<Record<string, string>> {
  return revision === undefined ? {} : { "If-Match": `"${revision}"` };
}

function fencingTokenField(
  fencingToken: number | undefined,
): Record<string, unknown> {
  return fencingToken === undefined ? {} : { x_fencing_token: fencingToken };
}

export function actionBody(
  input: IssueActionBodyInput,
): Record<string, unknown> {
  return {
    actor: input.actor,
    ...(input.reason === undefined ? {} : { reason: input.reason }),
    ...(input.force === undefined ? {} : { force: input.force }),
    ...(input.expectedAssignee === undefined
      ? {}
      : { expected_assignee: input.expectedAssignee }),
    ...(input.expectedVersion === undefined
      ? {}
      : { expected_version: input.expectedVersion }),
    ...fencingTokenField(input.fencingToken),
  };
}

export function updateBody(input: UpdateBodyInput): Record<string, unknown> {
  return {
    actor: input.actor,
    patch: input.patch,
    ...(input.expectedVersion === undefined
      ? {}
      : { expected_version: input.expectedVersion }),
    ...fencingTokenField(input.fencingToken),
  };
}

export function claimBody(input: ClaimBodyInput): Record<string, unknown> {
  const leaseSeconds = input.leaseSeconds ?? defaultLeaseSeconds;
  if (
    !Number.isInteger(leaseSeconds) ||
    leaseSeconds < 1 ||
    leaseSeconds > maximumLeaseSeconds
  )
    throw new UseBeadsProblemError({
      code: "invalid_lease_seconds",
      reason: "out_of_range",
      detail: "x_lease_seconds must be an integer from 1 to 86400.",
    });
  return { actor: input.actor, x_lease_seconds: leaseSeconds };
}

export function responseError(input: {
  readonly response: Response;
  readonly text: string;
  readonly token: string;
}): UseBeadsProblemError {
  return problemError({
    status: input.response.status,
    text: input.text,
    token: input.token,
    requestId: input.response.headers.get("x-request-id") ?? undefined,
    retryAfterMs: retryAfterMs(input.response),
  });
}

export async function fetchResponse(
  input: FetchRequestInput,
): Promise<FetchOutcome> {
  let attempt = 0;
  for (;;) {
    attempt += 1;
    const signal = AbortSignal.timeout(input.timeoutMs);
    try {
      const response = await fetch(input.url, {
        method: input.method,
        headers: input.headers,
        signal,
        ...(input.body === undefined ? {} : { body: input.body }),
      });
      if (response.status === 429 && attempt < input.maxAttempts) {
        const waitMs = retryAfterMs(response);
        await response.text();
        await delay(jitteredDelay(waitMs));
        continue;
      }
      return { response, text: await response.text() };
    } catch {
      const timedOut = signal.aborted;
      if (timedOut && attempt < input.maxAttempts) continue;
      if (timedOut) throw timeoutError(input.timeoutMs);
      throw networkError();
    }
  }
}
