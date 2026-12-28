import { randomUUID } from "node:crypto";
import {
  actionBody,
  claimBody,
  configurationError,
  defaultMaxAttempts,
  defaultTimeoutMs,
  fencingHeaders,
  fetchResponse,
  integerOption,
  normalizeBaseUrl,
  querySuffix,
  responseError,
  successResult,
  updateHeaders,
  validAgent,
  validToken,
  validTracker,
  type UseBeadsQuery,
  type UseBeadsResult,
} from "./http.ts";
import { UseBeadsUnauthorizedError } from "./errors.ts";

export type { UseBeadsClaim, UseBeadsQuery, UseBeadsResult } from "./http.ts";

export { redactedToken, redactToken } from "./errors.ts";

export interface UseBeadsClientOptions {
  readonly token?: string | undefined;
  readonly tracker?: string | undefined;
  readonly agent?: string | undefined;
  readonly url?: string | undefined;
  readonly timeoutMs?: number | undefined;
  readonly maxAttempts?: number | undefined;
}

export interface GetIssueOptions {
  readonly includeComments?: boolean | undefined;
}

export interface UpdateIssueInput {
  readonly changes: Readonly<Record<string, unknown>>;
  readonly revision?: string | undefined;
  readonly expectedVersion?: number | undefined;
  readonly fencingToken?: number | undefined;
}

export interface IssueActionInput {
  readonly reason?: string | undefined;
  readonly force?: boolean | undefined;
  readonly expectedVersion?: number | undefined;
  readonly fencingToken?: number | undefined;
}

export interface ClaimInput {
  readonly actor: string;
  readonly leaseSeconds?: number | undefined;
}

export interface ClaimNextInput {
  readonly actor: string;
  readonly leaseSeconds?: number | undefined;
  readonly filters?: UseBeadsQuery | undefined;
}

export interface HeartbeatInput {
  readonly fencingToken?: number | undefined;
}

export interface ReleaseInput {
  readonly actor: string;
  readonly fencingToken?: number | undefined;
  readonly force?: boolean | undefined;
  readonly expectedAssignee?: string | undefined;
}

export interface CommentInput {
  readonly text: string;
  readonly actor: string;
}

interface RequestInput {
  readonly method: "GET" | "POST" | "PATCH";
  readonly path: string;
  readonly query?: UseBeadsQuery | undefined;
  readonly body?: unknown;
  readonly headers?: Readonly<Record<string, string>> | undefined;
}

export class UseBeadsClient {
  private readonly token: string;
  private readonly agent: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly maxAttempts: number;

  constructor(options: UseBeadsClientOptions) {
    const token = options.token;
    if (token === undefined)
      throw new UseBeadsUnauthorizedError({
        status: 401,
        code: "unauthorized",
        reason: "missing_token",
        detail: "UseBeads token is missing.",
      });
    if (!validToken(token))
      throw new UseBeadsUnauthorizedError({
        status: 401,
        code: "unauthorized",
        reason: "malformed_token",
        detail: "UseBeads token is malformed.",
      });
    this.token = token;
    const tracker = options.tracker;
    if (!validTracker(tracker))
      throw configurationError(
        "invalid_tracker",
        "UseBeads tracker must start with an alphanumeric character and contain only letters, digits, underscores or hyphens.",
      );
    const agent = options.agent;
    if (!validAgent(agent))
      throw configurationError(
        "invalid_agent",
        "UseBeads agent must be a non-empty single-line name.",
      );
    this.agent = agent;
    this.baseUrl = `${normalizeBaseUrl(options.url)}/t/${encodeURIComponent(tracker)}`;
    this.timeoutMs = integerOption({
      value: options.timeoutMs,
      fallback: defaultTimeoutMs,
      minimum: 1,
      name: "timeoutMs",
    });
    this.maxAttempts = integerOption({
      value: options.maxAttempts,
      fallback: defaultMaxAttempts,
      minimum: 1,
      name: "maxAttempts",
    });
  }

  async ready(query?: UseBeadsQuery): Promise<UseBeadsResult> {
    return this.request({ method: "GET", path: "/v0/beads/ready", query });
  }

  async readyCount(query?: UseBeadsQuery): Promise<UseBeadsResult> {
    return this.request({
      method: "GET",
      path: "/v0/beads/ready:count",
      query,
    });
  }

  async getIssue(
    issueId: string,
    options?: GetIssueOptions,
  ): Promise<UseBeadsResult> {
    const includeComments = options?.includeComments === true;
    return this.request({
      method: "GET",
      path: `/v0/beads/issues/${encodeURIComponent(issueId)}`,
      query: includeComments ? { include_comments: "true" } : undefined,
    });
  }

  async dependencies(query?: UseBeadsQuery): Promise<UseBeadsResult> {
    return this.request({
      method: "GET",
      path: "/v0/beads/dependencies",
      query,
    });
  }

  async health(): Promise<UseBeadsResult> {
    return this.request({ method: "GET", path: "/healthz" });
  }

  async context(query?: UseBeadsQuery): Promise<UseBeadsResult> {
    return this.request({ method: "GET", path: "/v0/beads/context", query });
  }

  async createIssue(
    fields: Readonly<Record<string, unknown>>,
  ): Promise<UseBeadsResult> {
    return this.request({
      method: "POST",
      path: "/v0/beads/issues",
      body: fields,
    });
  }

  async updateIssue(
    issueId: string,
    input: UpdateIssueInput,
  ): Promise<UseBeadsResult> {
    const body: Record<string, unknown> = { ...input.changes };
    if (input.expectedVersion !== undefined)
      body["expected_version"] = input.expectedVersion;
    return this.request({
      method: "PATCH",
      path: `/v0/beads/issues/${encodeURIComponent(issueId)}`,
      body,
      headers: updateHeaders(input),
    });
  }

  async closeIssue(
    issueId: string,
    input: IssueActionInput = {},
  ): Promise<UseBeadsResult> {
    return this.request({
      method: "POST",
      path: `/v0/beads/issues/${encodeURIComponent(issueId)}:close`,
      body: actionBody(input),
      headers: fencingHeaders(input.fencingToken),
    });
  }

  async reopenIssue(
    issueId: string,
    input: IssueActionInput = {},
  ): Promise<UseBeadsResult> {
    return this.request({
      method: "POST",
      path: `/v0/beads/issues/${encodeURIComponent(issueId)}:reopen`,
      body: actionBody(input),
      headers: fencingHeaders(input.fencingToken),
    });
  }

  async claimIssue(
    issueId: string,
    input: ClaimInput,
  ): Promise<UseBeadsResult> {
    return this.request({
      method: "POST",
      path: `/v0/beads/issues/${encodeURIComponent(issueId)}:claim`,
      body: claimBody(input),
    });
  }

  async claimNext(input: ClaimNextInput): Promise<UseBeadsResult> {
    const suffix = querySuffix({ query: input.filters, omit: ["limit"] });
    return this.request({
      method: "POST",
      path: `/v0/beads/issues:claimNext${suffix}`,
      body: claimBody({ actor: input.actor, leaseSeconds: input.leaseSeconds }),
    });
  }

  async heartbeatIssue(
    issueId: string,
    input: HeartbeatInput = {},
  ): Promise<UseBeadsResult> {
    return this.request({
      method: "POST",
      path: `/v0/beads/issues/${encodeURIComponent(issueId)}:heartbeat`,
      body: {},
      headers: fencingHeaders(input.fencingToken),
    });
  }

  async releaseIssue(
    issueId: string,
    input: ReleaseInput,
  ): Promise<UseBeadsResult> {
    const body = {
      actor: input.actor,
      ...(input.force === undefined ? {} : { force: input.force }),
      ...(input.expectedAssignee === undefined
        ? {}
        : { expected_assignee: input.expectedAssignee }),
    };
    return this.request({
      method: "POST",
      path: `/v0/beads/issues/${encodeURIComponent(issueId)}:release`,
      body,
      headers: fencingHeaders(input.fencingToken),
    });
  }

  async commentIssue(
    issueId: string,
    input: CommentInput,
  ): Promise<UseBeadsResult> {
    return this.request({
      method: "POST",
      path: `/v0/beads/issues/${encodeURIComponent(issueId)}/comments`,
      body: { text: input.text, actor: input.actor },
    });
  }

  async addDependency(
    fields: Readonly<Record<string, unknown>>,
  ): Promise<UseBeadsResult> {
    return this.request({
      method: "POST",
      path: "/v0/beads/dependencies:add",
      body: fields,
    });
  }

  async removeDependency(
    fields: Readonly<Record<string, unknown>>,
  ): Promise<UseBeadsResult> {
    return this.request({
      method: "POST",
      path: "/v0/beads/dependencies:remove",
      body: fields,
    });
  }

  private requestHeaders(
    input: RequestInput,
    idempotencyKey: string | undefined,
  ): Headers {
    const headers = new Headers();
    headers.set("Authorization", `Bearer ${this.token}`);
    headers.set("X-Beads-Agent", this.agent);
    headers.set("Accept", "application/json");
    if (idempotencyKey !== undefined)
      headers.set("Idempotency-Key", idempotencyKey);
    if (input.body !== undefined)
      headers.set("Content-Type", "application/json");
    if (input.headers !== undefined)
      for (const [name, value] of Object.entries(input.headers))
        headers.set(name, value);
    return headers;
  }

  private async request(input: RequestInput): Promise<UseBeadsResult> {
    const idempotencyKey = input.method === "GET" ? undefined : randomUUID();
    const url = `${this.baseUrl}${input.path}${querySuffix({ query: input.query })}`;
    const headers = this.requestHeaders(input, idempotencyKey);
    const body =
      input.body === undefined ? undefined : JSON.stringify(input.body);
    const { response, text } = await fetchResponse({
      url,
      method: input.method,
      headers,
      body,
      timeoutMs: this.timeoutMs,
      maxAttempts: this.maxAttempts,
    });
    if (!response.ok)
      throw responseError({ response, text, token: this.token });
    return successResult({ response, text });
  }
}
