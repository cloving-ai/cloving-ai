import { record } from "../protocol.ts";

export const redactedToken = "[redacted]";

export function redactToken(text: string, token: string | undefined): string {
  const exact =
    token === undefined || token === ""
      ? text
      : text.replaceAll(token, redactedToken);
  return exact.replace(/usb_(?:ak1|pat1|oat1)_[^\s"'`,;()<>]+/g, redactedToken);
}

function redactOptional(
  text: string | undefined,
  token: string | undefined,
): string | undefined {
  if (text === undefined) return undefined;
  return redactToken(text, token);
}

export interface ProblemDetails {
  readonly status?: number | undefined;
  readonly code: string;
  readonly detail?: string | undefined;
  readonly reason?: string | undefined;
  readonly requestId?: string | undefined;
  readonly token?: string | undefined;
}

interface ProblemMessage {
  readonly status: number | undefined;
  readonly code: string;
  readonly detail: string | undefined;
  readonly reason: string | undefined;
}

function problemMessage(input: ProblemMessage): string {
  const reason = input.reason === undefined ? "" : ` (${input.reason})`;
  const detail = input.detail === undefined ? "" : `: ${input.detail}`;
  const status = input.status === undefined ? "network" : String(input.status);
  return `usebeads-error [${status}] ${input.code}${reason}${detail}`;
}

export class UseBeadsProblemError extends Error {
  readonly status: number | undefined;
  readonly code: string;
  readonly detail: string | undefined;
  readonly reason: string | undefined;
  readonly requestId: string | undefined;

  constructor(details: ProblemDetails) {
    const code = redactToken(details.code, details.token);
    const reason = redactOptional(details.reason, details.token);
    const detail = redactOptional(details.detail, details.token);
    const requestId = redactOptional(details.requestId, details.token);
    super(
      problemMessage({
        status: details.status,
        code,
        reason,
        detail,
      }),
    );
    this.status = details.status;
    this.code = code;
    this.detail = detail;
    this.reason = reason;
    this.requestId = requestId;
  }
}

export class UseBeadsUnauthorizedError extends UseBeadsProblemError {}

export class UseBeadsForbiddenError extends UseBeadsProblemError {}

export class UseBeadsNotFoundError extends UseBeadsProblemError {}

export class UseBeadsConflictError extends UseBeadsProblemError {}

export class UseBeadsTimeoutError extends UseBeadsProblemError {}

export class UseBeadsNetworkError extends UseBeadsProblemError {}

interface RateLimitProblemDetails extends ProblemDetails {
  readonly retryAfterMs?: number | undefined;
}

export class UseBeadsRateLimitError extends UseBeadsProblemError {
  readonly retryAfterMs: number | undefined;

  constructor(details: RateLimitProblemDetails) {
    super(details);
    this.retryAfterMs = details.retryAfterMs;
  }
}

export interface ProblemResponseInput {
  readonly status: number;
  readonly text: string;
  readonly token: string | undefined;
  readonly requestId?: string | undefined;
  readonly retryAfterMs?: number | undefined;
}

function stringField(
  fields: Readonly<Record<string, unknown>>,
  name: string,
): string | undefined {
  const value = fields[name];
  return typeof value === "string" ? value : undefined;
}

function parseProblemDetails(input: ProblemResponseInput): ProblemDetails {
  let value: unknown;
  try {
    value = JSON.parse(input.text);
  } catch {
    value = undefined;
  }
  const fields = record(value);
  const code = fields === undefined ? undefined : stringField(fields, "code");
  const detail =
    fields === undefined ? undefined : stringField(fields, "detail");
  const reason =
    fields === undefined ? undefined : stringField(fields, "reason");
  const requestId =
    (fields === undefined ? undefined : stringField(fields, "request_id")) ??
    input.requestId;
  return {
    status: input.status,
    code: code ?? `http_${String(input.status)}`,
    detail,
    reason,
    requestId,
    token: input.token,
  };
}

export function problemError(
  input: ProblemResponseInput,
): UseBeadsProblemError {
  const details = parseProblemDetails(input);
  if (input.status === 401) return new UseBeadsUnauthorizedError(details);
  if (input.status === 403) return new UseBeadsForbiddenError(details);
  if (input.status === 404) return new UseBeadsNotFoundError(details);
  if (input.status === 409) return new UseBeadsConflictError(details);
  if (input.status === 429)
    return new UseBeadsRateLimitError({
      ...details,
      retryAfterMs: input.retryAfterMs,
    });
  return new UseBeadsProblemError(details);
}
