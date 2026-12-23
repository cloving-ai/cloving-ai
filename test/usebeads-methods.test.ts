import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ProtectedIntent } from "../src/broker/actor/delivery-intents.ts";
import type { EffectDelivery } from "../src/daemon/delivery-router.ts";
import { methods, useBeadsWorker } from "../src/daemon/usebeads-methods.ts";
import { checkWorkflowCandidate } from "../src/workflow-candidate.ts";
import {
  feedMethodReadOnly,
  isWorkflowDeclaration,
} from "../src/workflow-declaration.ts";
import { analyzeWorkflowCandidate } from "../tools/workflow-candidate-source.ts";
import { candidatePackageRoot } from "./candidate-package-fixture.ts";
import { feedDeclaration, feedSource } from "./workflow-feed-fixture.ts";

const useBeadsUrl = "https://usebeads.test";
const testToken = "usb_ak1_test_token";
interface SeenCall {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
}

interface Reply {
  readonly status?: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: unknown;
}
interface CallOptions {
  readonly method: string;
  readonly payload?: unknown;
  readonly target?: string | undefined;
  readonly operationId?: string;
}
interface Scene {
  readonly calls: readonly SeenCall[];
  readonly deliver: (call: CallOptions) => Promise<Delivered>;
  readonly reconcile: (call: CallOptions) => Promise<Delivered>;
  readonly retry: (call: CallOptions) => Promise<Delivered>;
}
type Action = "deliver" | "reconcile" | "retry";
type Delivered = Awaited<ReturnType<EffectDelivery["deliver"]>>;
type FetchHandler = (call: SeenCall) => Reply;
function digestOf(value: string): string {
  return `sha256:${createHash("sha256").update(value).digest("hex")}`;
}
function installFetch(handler: FetchHandler, calls: SeenCall[]): () => void {
  const original = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    if (typeof input !== "string")
      return Promise.reject(new TypeError("unexpected-url"));
    const method = init?.method ?? "GET";
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    const raw = typeof init?.body === "string" ? init.body : undefined;
    const call: SeenCall = {
      method,
      url: input,
      headers,
      body: raw === undefined ? undefined : JSON.parse(raw),
    };
    calls.push(call);
    const reply = handler(call);
    const text = reply.body === undefined ? "" : JSON.stringify(reply.body);
    return Promise.resolve(
      new Response(text, {
        status: reply.status ?? 200,
        headers: { "content-type": "application/json", ...reply.headers },
      }),
    );
  };
  return () => void (globalThis.fetch = original);
}
function intentOf(call: CallOptions, operationId: string): ProtectedIntent {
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
async function withScene(
  handler: FetchHandler,
  body: (scene: Scene) => Promise<void>,
): Promise<void> {
  const directory = mkdtempSync(join(tmpdir(), "cloving-usebeads-methods-"));
  const calls: SeenCall[] = [];
  const documents = new Map<string, string>();
  const saved = { ...process.env };
  const restore = installFetch(handler, calls);
  process.env["USEBEADS_TOKEN"] = testToken;
  process.env["USEBEADS_TRACKER"] = "demo";
  process.env["USEBEADS_URL"] = useBeadsUrl;
  const worker = useBeadsWorker({
    repository: directory,
    journal: join(directory, "journal"),
    document: (digest) => Promise.resolve(documents.get(digest)),
  });
  const retry = worker.retry;
  if (retry === undefined) throw new Error("missing-retry");
  let sequence = 0;
  const dispatch = async (
    call: CallOptions,
    action: Action,
  ): Promise<Delivered> => {
    sequence += 1;
    const operationId = call.operationId ?? `operation-${String(sequence)}`;
    const intent = intentOf(call, operationId);
    documents.set(intent.payload, JSON.stringify(call.payload ?? {}));
    const signal = new AbortController().signal;
    if (action === "deliver") return worker.deliver(intent, signal);
    if (action === "reconcile") return worker.reconcile(intent, signal);
    return retry(intent, signal);
  };
  try {
    await body({
      calls,
      deliver: (call) => dispatch(call, "deliver"),
      reconcile: (call) => dispatch(call, "reconcile"),
      retry: (call) => dispatch(call, "retry"),
    });
  } finally {
    restore();
    process.env = saved;
    rmSync(directory, { recursive: true, force: true });
  }
}
function claimReply(): Reply {
  return {
    headers: {
      x_claim: '{"state":"live","assignee":"clover","fencing_token":7}',
    },
    body: { id: "b-1" },
  };
}
function conflictReply(code: string, reason: string): Reply {
  return {
    status: 409,
    headers: { "content-type": "application/problem+json" },
    body: { code, reason },
  };
}
async function failureReason(
  scene: Scene,
  [method, target, payload, operationId]: readonly [
    string,
    string | undefined,
    unknown,
    string,
  ],
): Promise<string> {
  return failedOutcome(
    await scene.deliver({ method, target, payload, operationId }),
  ).reason;
}
function completedOutcome(outcome: Delivered) {
  if ("kind" in outcome && outcome.kind === "completed") return outcome;
  throw new Error("expected completed outcome");
}
function failedOutcome(outcome: Delivered) {
  if ("kind" in outcome && outcome.kind === "failed") return outcome;
  throw new Error("expected failed outcome");
}
const declaration = {
  ...feedDeclaration,
  workflow: {
    ...feedDeclaration.workflow,
    capabilities: ["claude", "github", "command", "usebeads"],
    queue: { feed: "triageFeed", feedEffectLimit: 1 },
  },
  methods: { ...feedDeclaration.methods, usebeads: ["ready", "get"] },
};
const effect = (method: string): string =>
  `await protectedEffect({ scope: { phase: "feed", operation: "read", round: 1 }, capability: "usebeads", method: "${method}", target: "b-1", payload: "{}", units: 1 })`;
const check = (method: string): readonly string[] =>
  checkWorkflowCandidate({
    declaration,
    ...analyzeWorkflowCandidate(feedSource(effect(method)), {
      packageRoot: candidatePackageRoot,
      helpers: {},
    }),
  });

await test("the usebeads capability is declared and only read methods are allowed in a feed", () => {
  assert.equal(
    [...methods].join(" "),
    "ready get create add-dependency claim renew release comment update close",
  );
  assert.equal(
    isWorkflowDeclaration({
      workflowId: "triage",
      effectLimit: 1,
      capabilities: ["usebeads"],
      input: { maximumBytes: 4096, fields: { ticket: { type: "ticket" } } },
    }),
    true,
  );
  for (const method of methods)
    assert.equal(
      feedMethodReadOnly({ capability: "usebeads", method }),
      ["ready", "get"].includes(method),
    );
  assert.deepEqual(check("ready"), []);
  assert.ok(check("create").includes("feed-method-not-read-only"));
  assert.ok(check("claim").includes("feed-method-not-read-only"));
});
const endpointCalls: readonly CallOptions[] = [
  { method: "ready", payload: { label: "cloving-ai", limit: 5 } },
  { method: "get", target: "b-1", payload: { include_comments: true } },
  { method: "create", payload: { title: "New bead", type: "task" } },
  {
    method: "add-dependency",
    payload: { from: "b-1", to: "b-2", type: "blocks" },
  },
  { method: "claim", payload: { actor: "clover", x_lease_seconds: 7200 } },
  { method: "renew", payload: {} },
  { method: "release", payload: { force: true, expected_assignee: "clover" } },
  { method: "comment", payload: { text: "hello", actor: "clover" } },
  {
    method: "update",
    payload: {
      changes: { title: "Renamed" },
      expected_version: 4,
      revision: "r4",
    },
  },
  {
    method: "close",
    payload: { reason: "done", force: true, expected_version: 5 },
  },
];
function endpointHandler(call: SeenCall): Reply {
  return call.url.endsWith(":claim") ? claimReply() : { body: { ok: true } };
}
function assertEndpoints(calls: readonly SeenCall[]): void {
  assert.equal(calls.length, endpointCalls.length);
  assert.deepEqual(
    calls.map((call) => [call.method, call.url.replace(useBeadsUrl, "")]),
    [
      ["GET", "/t/demo/v0/beads/ready?label=cloving-ai&limit=5"],
      ["GET", "/t/demo/v0/beads/issues/b-1?include_comments=true"],
      ["POST", "/t/demo/v0/beads/issues"],
      ["POST", "/t/demo/v0/beads/dependencies:add"],
      ["POST", "/t/demo/v0/beads/issues/b-1:claim"],
      ["POST", "/t/demo/v0/beads/issues/b-1:heartbeat"],
      ["POST", "/t/demo/v0/beads/issues/b-1:release"],
      ["POST", "/t/demo/v0/beads/issues/b-1/comments"],
      ["PATCH", "/t/demo/v0/beads/issues/b-1"],
      ["POST", "/t/demo/v0/beads/issues/b-1:close"],
    ],
  );
  for (const call of calls) {
    assert.equal(call.headers["authorization"], `Bearer ${testToken}`);
    assert.equal(call.headers["x-beads-agent"], "cloving");
    assert.equal(call.headers["accept"], "application/json");
  }
  assert.equal(calls[0]?.headers["idempotency-key"], undefined);
  assert.equal(calls[1]?.headers["idempotency-key"], undefined);
  const keys = calls.slice(2).map((call) => call.headers["idempotency-key"]);
  for (const key of keys) assert.match(String(key), /^[0-9a-f]{32}$/);
  assert.equal(new Set(keys).size, keys.length);
  const bodies: readonly (readonly [number, unknown])[] = [
    [2, { title: "New bead", type: "task" }],
    [3, { from: "b-1", to: "b-2", type: "blocks" }],
    [4, { actor: "clover", x_lease_seconds: 7200 }],
    [5, {}],
    [6, { actor: "cloving", force: true, expected_assignee: "clover" }],
    [7, { text: "hello", actor: "clover" }],
    [8, { title: "Renamed", expected_version: 4 }],
    [9, { reason: "done", force: true, expected_version: 5 }],
  ];
  for (const [index, body] of bodies)
    assert.deepEqual(calls[index]?.body, body);
  for (const index of [5, 6, 8, 9])
    assert.equal(calls[index]?.headers["x_fencing_token"], "7");
  assert.equal(calls[8]?.headers["if-match"], '"r4"');
}
await test("the usebeads worker hits every v0 endpoint and fences writes", async () => {
  await withScene(endpointHandler, async (scene) => {
    for (const call of endpointCalls) {
      const completed = completedOutcome(await scene.deliver(call));
      assert.equal(completed.worker, "usebeads");
      assert.match(completed.receipt, /^[0-9a-f]{32}$/);
      assert.match(completed.result, /"replayed":false/);
    }
    assertEndpoints(scene.calls);
  });
});
await test("the usebeads worker keeps one idempotency key across retries", async () => {
  let writes = 0;
  await withScene(
    () => {
      writes += 1;
      if (writes === 1) throw new TypeError("network");
      return { body: { id: "b-1" } };
    },
    async (scene) => {
      const call = {
        method: "create",
        payload: { title: "Retry bead", type: "task" },
        operationId: "operation-retry",
      };
      const first = await scene.deliver(call);
      assert.deepEqual(first, {
        kind: "unknown",
        evidence: "usebeads-network",
      });
      assert.deepEqual(await scene.reconcile(call), {
        kind: "unknown",
        evidence: "usebeads-write-pending",
      });
      assert.equal(completedOutcome(await scene.retry(call)).kind, "completed");
      assert.equal(scene.calls.length, 2);
      assert.equal(
        scene.calls[0]?.headers["idempotency-key"],
        scene.calls[1]?.headers["idempotency-key"],
      );
    },
  );
});

function conflictHandler(call: SeenCall): Reply {
  if (call.url.includes("b-9:claim"))
    return conflictReply("already_claimed", "already_claimed");
  if (call.url.includes("b-1:claim")) return claimReply();
  if (call.url.includes("b-1:heartbeat"))
    return conflictReply("precondition_failed", "stale_claim");
  return { body: { ok: true } };
}

await test("the usebeads worker refuses unconfigured input and maps claim conflicts", async () => {
  await withScene(conflictHandler, async (scene) => {
    process.env["USEBEADS_TOKEN"] = "";
    const unconfigured = { kind: "failed", reason: "usebeads-unconfigured" };
    const bare = await scene.deliver({ method: "ready", operationId: "op-0" });
    assert.deepEqual(bare, unconfigured);
    assert.equal(scene.calls.length, 0);
    process.env["USEBEADS_TOKEN"] = testToken;
    assert.equal(
      await failureReason(scene, ["renew", "b-2", {}, "op-unclaimed"]),
      "usebeads-claim-token-missing",
    );
    assert.equal(scene.calls.length, 0);
    assert.equal(
      await failureReason(scene, ["comment", undefined, {}, "op-invalid"]),
      "invalid-payload",
    );
    assert.equal(scene.calls.length, 0);
    assert.equal(
      await failureReason(scene, ["claim", "b-9", { actor: "m" }, "op-x"]),
      "bead-claim-lost",
    );
    const claimed = await scene.deliver({
      method: "claim",
      target: "b-1",
      payload: { actor: "clover" },
      operationId: "operation-claimed",
    });
    assert.equal(completedOutcome(claimed).worker, "usebeads");
    assert.equal(
      await failureReason(scene, ["renew", "b-1", {}, "op-stale"]),
      "bead-claim-lost",
    );
  });
});
await test("the usebeads worker keeps uncertain writes unknown", async () => {
  await withScene(
    () => ({ status: 503, body: { code: "unavailable" } }),
    async (scene) => {
      const call = {
        method: "create",
        payload: { title: "Uncertain", type: "task" },
        operationId: "op-503",
      };
      assert.deepEqual(await scene.deliver(call), {
        kind: "unknown",
        evidence: "usebeads-response-uncertain",
      });
      assert.deepEqual(await scene.reconcile(call), {
        kind: "unknown",
        evidence: "usebeads-write-pending",
      });
    },
  );
});
