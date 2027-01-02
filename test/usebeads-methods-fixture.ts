import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProtectedIntent } from "../src/broker/actor/delivery-intents.ts";
import type { EffectDelivery } from "../src/daemon/delivery-router.ts";
import { useBeadsWorker } from "../src/daemon/usebeads-methods.ts";

export const useBeadsUrl = "https://usebeads.test";
export const testToken = "usb_ak1_test_token";
export interface SeenCall {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
}

export interface Reply {
  readonly status?: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: unknown;
  readonly text?: string;
}
export interface CallOptions {
  readonly method: string;
  readonly payload?: unknown;
  readonly document?: string | null;
  readonly target?: string | undefined;
  readonly operationId?: string;
  readonly signal?: AbortSignal;
}
export interface Scene {
  readonly calls: readonly SeenCall[];
  readonly directory: string;
  readonly worker: ReturnType<typeof useBeadsWorker>;
  readonly deliver: (call: CallOptions) => Promise<Delivered>;
  readonly reconcile: (call: CallOptions) => Promise<Delivered>;
  readonly retry: (call: CallOptions) => Promise<Delivered>;
  readonly stop: (call: CallOptions) => Promise<Delivered>;
}
export interface SceneRequest {
  readonly body: (scene: Scene) => Promise<void>;
  readonly document?: (digest: string) => Promise<string | undefined>;
  readonly privateTexts?: readonly string[] | null;
}
type Action = "deliver" | "reconcile" | "retry" | "stop";
export type Delivered = Awaited<ReturnType<EffectDelivery["deliver"]>>;
export type FetchHandler = (
  call: SeenCall,
  signal: AbortSignal,
) => Reply | Promise<Reply>;
export function digestOf(value: string): string {
  return `sha256:${createHash("sha256").update(value).digest("hex")}`;
}
function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new Error("aborted");
}
function responseOf(reply: Reply): Response {
  const text =
    reply.text ?? (reply.body === undefined ? "" : JSON.stringify(reply.body));
  return new Response(text, {
    status: reply.status ?? 200,
    headers: { "content-type": "application/json", ...reply.headers },
  });
}
function sendFetch(
  handler: FetchHandler,
  request: { readonly call: SeenCall; readonly signal: AbortSignal },
): Promise<Response> {
  const { call, signal } = request;
  return new Promise<Response>((resolve, reject) => {
    const abort = () => {
      reject(abortReason(signal));
    };
    signal.addEventListener("abort", abort, { once: true });
    Promise.resolve()
      .then(() => handler(call, signal))
      .then(
        (reply) => {
          signal.removeEventListener("abort", abort);
          if (signal.aborted) {
            reject(abortReason(signal));
            return;
          }
          resolve(responseOf(reply));
        },
        (error: unknown) => {
          signal.removeEventListener("abort", abort);
          reject(error instanceof Error ? error : new Error("fetch-failed"));
        },
      );
  });
}
function requestOf(input: string, init?: RequestInit) {
  const method = init?.method ?? "GET";
  const headers = Object.fromEntries(new Headers(init?.headers).entries());
  const raw = typeof init?.body === "string" ? init.body : undefined;
  const call: SeenCall = {
    method,
    url: input,
    headers,
    body: raw === undefined ? undefined : JSON.parse(raw),
  };
  const signal = init?.signal ?? new AbortController().signal;
  return { call, signal };
}
function installFetch(handler: FetchHandler, calls: SeenCall[]): () => void {
  const original = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    if (typeof input !== "string")
      return Promise.reject(new TypeError("unexpected-url"));
    const { call, signal } = requestOf(input, init);
    if (signal.aborted) return Promise.reject(abortReason(signal));
    calls.push(call);
    return sendFetch(handler, { call, signal });
  };
  return () => void (globalThis.fetch = original);
}
export function intentOf(
  call: CallOptions,
  operationId: string,
): ProtectedIntent {
  return {
    kind: "protected-effect",
    purpose: "dispatch",
    workflow: "sha256:workflow",
    inputDigest: digestOf("input"),
    runId: "run-1",
    operationId,
    capability: "usebeads",
    method: call.method,
    target: call.target ?? "b-1",
    payload: digestOf(operationId),
    leaseGeneration: 1,
  };
}
export async function withScene(
  handler: FetchHandler,
  body: (scene: Scene) => Promise<void>,
): Promise<void> {
  return runScene(handler, { body });
}
export async function withDocumentScene(
  handler: FetchHandler,
  request: SceneRequest,
): Promise<void> {
  return runScene(handler, request);
}
async function runScene(
  handler: FetchHandler,
  request: SceneRequest,
): Promise<void> {
  const { body, document } = request;
  const directory = mkdtempSync(join(tmpdir(), "cloving-usebeads-methods-"));
  const calls: SeenCall[] = [];
  const documents = new Map<string, string>();
  const saved = { ...process.env };
  const restore = installFetch(handler, calls);
  process.env["USEBEADS_TOKEN"] = testToken;
  delete process.env["USEBEADS_API_KEY"];
  process.env["USEBEADS_TRACKER"] = "demo";
  process.env["USEBEADS_URL"] = useBeadsUrl;
  const worker = useBeadsWorker({
    repository: directory,
    journal: join(directory, "journal"),
    worktrees: join(directory, "worktrees"),
    ...(request.privateTexts === null
      ? {}
      : { privateTexts: request.privateTexts ?? ["private-text"] }),
    document: document ?? ((digest) => Promise.resolve(documents.get(digest))),
  });
  let sequence = 0;
  const dispatch = async (
    call: CallOptions,
    action: Action,
  ): Promise<Delivered> => {
    sequence += 1;
    const operationId = call.operationId ?? `operation-${String(sequence)}`;
    const intent = intentOf(call, operationId);
    if (call.document === null) documents.delete(intent.payload);
    else if (call.document !== undefined)
      documents.set(intent.payload, call.document);
    else documents.set(intent.payload, JSON.stringify(call.payload ?? {}));
    const signal = call.signal ?? new AbortController().signal;
    if (action === "deliver") return worker.deliver(intent, signal);
    if (action === "reconcile") return worker.reconcile(intent);
    if (action === "retry") return worker.retry(intent, signal);
    return worker.stop(intent);
  };
  try {
    await body({
      calls,
      directory,
      worker,
      deliver: (call) => dispatch(call, "deliver"),
      reconcile: (call) => dispatch(call, "reconcile"),
      retry: (call) => dispatch(call, "retry"),
      stop: (call) => dispatch(call, "stop"),
    });
  } finally {
    await worker.close();
    restore();
    process.env = saved;
    rmSync(directory, { recursive: true, force: true });
  }
}
export function claimReply(): Reply {
  return {
    body: {
      issue: {
        id: "b-1",
        x_claim: {
          state: "live",
          verified_principal: "cloving",
          assignee: "clover",
          fencing_token: 9,
        },
      },
      already_claimed: false,
      x_fencing_token: 7,
    },
  };
}
export function conflictReply(code: string, reason: string): Reply {
  return {
    status: 409,
    headers: { "content-type": "application/problem+json" },
    body: { code, reason },
  };
}
export function queuedHandler(
  steps: readonly (() => Reply | Promise<Reply>)[],
): FetchHandler {
  let index = 0;
  return () => {
    const step = steps[index];
    index += 1;
    if (step === undefined) throw new Error("unexpected-call");
    return step();
  };
}
export function completedOutcome(outcome: Delivered) {
  if ("kind" in outcome && outcome.kind === "completed") return outcome;
  throw new Error("expected completed outcome");
}
export function failedOutcome(outcome: Delivered) {
  if ("kind" in outcome && outcome.kind === "failed") return outcome;
  throw new Error("expected failed outcome");
}
