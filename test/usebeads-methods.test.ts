import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { located } from "../src/daemon/operation-journal.ts";
import { methods } from "../src/daemon/usebeads-methods.ts";
import { checkWorkflowCandidate } from "../src/workflow-candidate.ts";
import {
  feedMethodReadOnly,
  isWorkflowDeclaration,
} from "../src/workflow-declaration.ts";
import { analyzeWorkflowCandidate } from "../tools/workflow-candidate-source.ts";
import { candidatePackageRoot } from "./candidate-package-fixture.ts";
import {
  claimReply,
  completedOutcome,
  conflictReply,
  failedOutcome,
  testToken,
  useBeadsUrl,
  withDocumentScene,
  withScene,
  type CallOptions,
  type Delivered,
  type FetchHandler,
  type Reply,
  type Scene,
  type SeenCall,
} from "./usebeads-methods-fixture.ts";
import { feedDeclaration, feedSource } from "./workflow-feed-fixture.ts";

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
    payload: {
      edges: [{ issue_id: "b-1", depends_on_id: "b-2", type: "blocks" }],
    },
  },
  { method: "claim", payload: { actor: "clover", x_lease_seconds: 7200 } },
  { method: "renew", payload: {} },
  { method: "release", payload: { force: true, expected_assignee: "clover" } },
  { method: "comment", payload: { text: "hello", actor: "clover" } },
  {
    method: "update",
    payload: {
      changes: { title: "Renamed" },
      expected_version: "4",
      revision: "r4",
    },
  },
  {
    method: "close",
    payload: { reason: "done", force: true, expected_version: "5" },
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
}
function assertEndpointBodies(calls: readonly SeenCall[]): void {
  const bodies: readonly (readonly [number, unknown])[] = [
    [2, { title: "New bead", type: "task" }],
    [
      3,
      {
        actor: "cloving",
        edges: [{ issue_id: "b-1", depends_on_id: "b-2", type: "blocks" }],
      },
    ],
    [4, { actor: "clover", x_lease_seconds: 7200 }],
    [5, { actor: "cloving", x_fencing_token: 7 }],
    [
      6,
      {
        actor: "cloving",
        force: true,
        expected_assignee: "clover",
        x_fencing_token: 7,
      },
    ],
    [7, { author: "clover", text: "hello" }],
    [
      8,
      {
        actor: "cloving",
        patch: { title: "Renamed" },
        expected_version: "4",
        x_fencing_token: 7,
      },
    ],
    [
      9,
      {
        actor: "cloving",
        reason: "done",
        force: true,
        expected_version: "5",
        x_fencing_token: 7,
      },
    ],
  ];
  for (const [index, body] of bodies)
    assert.deepEqual(calls[index]?.body, body);
  for (const call of calls)
    assert.equal(call.headers["x_fencing_token"], undefined);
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
    assertEndpointBodies(scene.calls);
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
    process.env["USEBEADS_API_KEY"] = "";
    const unconfigured = { kind: "failed", reason: "usebeads-unconfigured" };
    const bare = await scene.deliver({ method: "ready", operationId: "op-0" });
    assert.deepEqual(bare, unconfigured);
    assert.equal(scene.calls.length, 0);
    process.env["USEBEADS_TOKEN"] = testToken;
    delete process.env["USEBEADS_API_KEY"];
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
await test("the usebeads worker accepts a ready read without a target", async () => {
  await withScene(
    () => ({ body: { beads: [] } }),
    async (scene) => {
      const outcome = await scene.deliver({
        method: "ready",
        target: "",
        payload: { label: "x", limit: 2 },
        operationId: "op-ready-targetless",
      });
      completedOutcome(outcome);
      assert.equal(scene.calls.length, 1);
      assert.equal(
        scene.calls[0]?.url,
        `${useBeadsUrl}/t/demo/v0/beads/ready?label=x&limit=2`,
      );
    },
  );
});
await test("the usebeads worker clears a marker when abort lands after writing", async () => {
  const signal = new AbortController().signal;
  let marker = "";
  let triggered = false;
  let aborted = false;
  const any = AbortSignal.any.bind(AbortSignal);
  Object.defineProperty(signal, "aborted", {
    configurable: true,
    get() {
      if (!triggered && marker !== "" && existsSync(marker)) {
        triggered = true;
        queueMicrotask(() => {
          aborted = true;
        });
      }
      return aborted;
    },
  });
  AbortSignal.any = () => signal;
  try {
    await withScene(
      () => ({ body: { ok: true } }),
      async (scene) => {
        marker = join(
          located(join(scene.directory, "journal"), "op-marker-race").folder,
          "write.json",
        );
        const call = {
          method: "create",
          payload: { title: "Race" },
          operationId: "op-marker-race",
        };
        const outcome = await scene.deliver({ ...call, signal });
        assert.deepEqual(outcome, { kind: "stopped" });
        assert.equal(scene.calls.length, 0);
        assert.equal(existsSync(marker), false);
        assert.deepEqual(await scene.reconcile(call), { kind: "absent" });
      },
    );
  } finally {
    AbortSignal.any = any;
  }
});
await test("the usebeads worker stops a preflight write without a marker", async () => {
  let stop: (() => Promise<Delivered>) | undefined;
  let requested: Promise<Delivered> | undefined;
  const document = () => {
    requested = stop?.();
    return Promise.resolve("{}");
  };
  await withDocumentScene(() => ({ body: { ok: true } }), {
    document,
    body: async (scene) => {
      const call = {
        method: "create",
        payload: { title: "Stop preflight" },
        operationId: "op-stop-preflight",
      };
      stop = () => scene.stop(call);
      assert.deepEqual(await scene.deliver(call), { kind: "stopped" });
      assert.deepEqual(await requested, { kind: "stopped" });
      assert.equal(scene.calls.length, 0);
      const folder = located(
        join(scene.directory, "journal"),
        "op-stop-preflight",
      );
      assert.equal(existsSync(join(folder.folder, "write.json")), false);
    },
  });
});
export type { Delivered, FetchHandler, Reply };
