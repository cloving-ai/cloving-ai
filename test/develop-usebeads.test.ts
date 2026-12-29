import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeWorkflowCandidate } from "../tools/workflow-candidate-source.ts";
import {
  candidatePackageRoot,
  loadWorkflowFolders,
} from "./candidate-package-fixture.ts";
import { folderInput } from "./workflow-folder-fixture.ts";
import { withFiles } from "./quality/files-fixture.ts";
import { developFiles } from "./develop-template-flow-fixture.ts";
import { record } from "../src/protocol.ts";
import { fakeStepBridge } from "cloving/workflows/testing";
import { develop } from "../templates/develop/develop.ts";
import {
  commit,
  completed,
  effects,
  input,
  partialEffects,
} from "../templates/develop/develop/scenarios.ts";
import {
  closePullWithBeads,
  developWithBeads,
} from "../templates/develop/develop/usebeads.ts";
import { ticketInput } from "../templates/develop/develop/report.ts";

const beadInput = {
  cycleId: "run-1",
  repository: "main-checkout",
  input: {
    ticket: {
      id: "b-1",
      text: "# Deliver\n\nUseBeads bead: demo/b-1\n\nDo it.",
    },
  },
};

function usebeadsOk() {
  return completed({});
}

function usebeadsFailed() {
  return {
    kind: "failed" as const,
    operationId: "usebeads-call",
    receipt: null,
    reason: "usebeads-failed",
  };
}

function effectRequests(
  requests: ReturnType<typeof fakeStepBridge>["requests"],
) {
  return requests
    .filter((request) => request[0] === "effect")
    .map((request) => request[1]);
}

function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  assert.ok(item);
  return item;
}

function parsedText(payload: string): string {
  const value: unknown = JSON.parse(payload);
  if (
    typeof value !== "object" ||
    value === null ||
    !("text" in value) ||
    typeof value.text !== "string"
  )
    throw new Error("expected-text");
  return value.text;
}

await test("UB-4 develops a bead: claims, renews, comments, and closes it after merge", async () => {
  using bridge = fakeStepBridge({
    effects: {
      ...effects(),
      "usebeads claim": [usebeadsOk()],
      "usebeads renew": [usebeadsOk(), usebeadsOk()],
      "usebeads comment": [usebeadsOk()],
      "usebeads close": [usebeadsOk()],
    },
  });
  assert.deepEqual(await developWithBeads(beadInput), {
    kind: "handoff_requested",
    cycleId: "run-1",
    promotionId: "pull-request-7",
    ticketStatus: "complete",
  });
  const beadCalls = effectRequests(bridge.requests).filter(
    (request) => request.capability === "usebeads",
  );
  assert.deepEqual(
    beadCalls.map((request) => request.method),
    ["claim", "renew", "comment", "renew", "close"],
  );
  assert.equal(
    beadCalls.every((request) => request.target === "b-1"),
    true,
  );
  assert.deepEqual(JSON.parse(at(beadCalls, 0).payload), {});
  assert.match(parsedText(at(beadCalls, 2).payload), /pull\/7/);
  assert.deepEqual(JSON.parse(at(beadCalls, 4).payload), { reason: "pull/7" });
  assert.equal(
    effectRequests(bridge.requests).some(
      (request) =>
        request.capability === "github" && request.method === "merge",
    ),
    true,
  );
});

await test("UB-4 a lost claim stops the run before any work with bead-claim-lost", async () => {
  using bridge = fakeStepBridge({
    effects: { "usebeads claim": [usebeadsFailed()] },
  });
  assert.deepEqual(await developWithBeads(beadInput), {
    kind: "blocked",
    cycleId: "run-1",
    reason: "bead-claim-lost",
    evidenceId: "bead",
  });
  assert.deepEqual(
    effectRequests(bridge.requests).map((request) => request.method),
    ["claim"],
  );
});

await test("UB-4 setup failure releases the claimed bead", async () => {
  for (const comment of [usebeadsOk(), usebeadsFailed()]) {
    using bridge = fakeStepBridge({
      effects: {
        "usebeads claim": [usebeadsOk()],
        "github prepare": [usebeadsFailed()],
        "usebeads comment": [comment],
        "usebeads release": [usebeadsOk()],
      },
    });
    await assert.rejects(() => developWithBeads(beadInput), /usebeads-failed/);
    assert.deepEqual(
      effectRequests(bridge.requests)
        .filter((request) => request.capability === "usebeads")
        .map((request) => request.method),
      ["claim", "comment", "release"],
    );
  }
});

await test("UB-4 an unmerged close reports a failed write-back", async () => {
  for (const method of ["comment", "update"] as const) {
    using bridge = fakeStepBridge({
      effects: {
        "github close-pr": [completed({ number: 7, closed: true })],
        "usebeads comment": [
          method === "comment" ? usebeadsFailed() : usebeadsOk(),
        ],
        "usebeads update": [
          method === "update" ? usebeadsFailed() : usebeadsOk(),
        ],
      },
    });
    const task = ticketInput(beadInput);
    const result = await closePullWithBeads({
      cycleId: "run-1",
      round: 4,
      pull: { number: 7, url: "pull/7", commit, target: "run-1" },
      feedback: {
        reason: "check-failed",
        output: "failed",
        remaining: [],
        limit: 4,
        conflicts: 0,
      },
      task,
    });
    assert.deepEqual(result, {
      kind: "blocked",
      cycleId: "run-1",
      reason:
        method === "comment" ? "bead-comment-failed" : "bead-block-failed",
      evidenceId: "bead",
    });
    assert.deepEqual(
      effectRequests(bridge.requests).map((request) => request.method),
      ["close-pr", "comment", "update"],
    );
  }
});

await test("UB-4 a lost lease before merge stops the run before merging", async () => {
  using bridge = fakeStepBridge({
    effects: {
      ...effects(),
      "usebeads claim": [usebeadsOk()],
      "usebeads renew": [usebeadsOk(), usebeadsFailed()],
      "usebeads comment": [usebeadsOk()],
    },
  });
  assert.deepEqual(await developWithBeads(beadInput), {
    kind: "blocked",
    cycleId: "run-1",
    reason: "bead-lease-lost",
    evidenceId: "bead",
  });
  const calls = effectRequests(bridge.requests);
  assert.deepEqual(
    calls
      .filter((request) => request.capability === "usebeads")
      .map((request) => request.method),
    ["claim", "renew", "comment", "renew"],
  );
  assert.equal(
    calls.some(
      (request) =>
        request.capability === "github" && request.method === "merge",
    ),
    false,
  );
});

await test("UB-4 partial work comments and releases the bead", async () => {
  using bridge = fakeStepBridge({
    effects: {
      ...partialEffects(7, ["Test."]),
      "usebeads claim": [usebeadsOk()],
      "usebeads renew": [usebeadsOk(), usebeadsOk()],
      "usebeads comment": [usebeadsOk(), usebeadsOk()],
      "usebeads release": [usebeadsOk()],
    },
  });
  assert.deepEqual(await developWithBeads(beadInput), {
    kind: "handoff_requested",
    cycleId: "run-1",
    promotionId: "pull-request-7",
    ticketStatus: "partial",
  });
  const beadCalls = effectRequests(bridge.requests).filter(
    (request) => request.capability === "usebeads",
  );
  assert.deepEqual(
    beadCalls.map((request) => request.method),
    ["claim", "renew", "comment", "renew", "comment", "release"],
  );
  assert.match(parsedText(at(beadCalls, 4).payload), /Partial work remains/);
  assert.equal(
    beadCalls.some((request) => request.method === "close"),
    false,
  );
});

await test("UB-4 an unmerged close comments the URL and marks the bead blocked", async () => {
  using bridge = fakeStepBridge({
    effects: {
      "github close-pr": [completed({ number: 7, closed: true })],
      "usebeads comment": [usebeadsOk()],
      "usebeads update": [usebeadsOk()],
    },
  });
  const task = ticketInput(beadInput);
  const result = await closePullWithBeads({
    cycleId: "run-1",
    round: 4,
    pull: { number: 7, url: "pull/7", commit, target: "run-1" },
    feedback: {
      reason: "check-failed",
      output: "failed",
      remaining: [],
      limit: 4,
      conflicts: 0,
    },
    task,
  });
  assert.deepEqual(result, {
    kind: "blocked",
    cycleId: "run-1",
    reason: "pull-request-closed: pull/7",
    evidenceId: "merge",
  });
  const calls = effectRequests(bridge.requests);
  assert.deepEqual(
    calls.map((request) => request.method),
    ["close-pr", "comment", "update"],
  );
  assert.equal(
    parsedText(at(calls, 1).payload),
    "Pull request closed without merge: pull/7",
  );
  assert.deepEqual(JSON.parse(at(calls, 2).payload), {
    changes: { status: "blocked" },
  });
});

await test("UB-4 default develop workflow leaves GitHub tickets unchanged", async () => {
  using bridge = fakeStepBridge({ effects: effects(), effectLimit: 31 });
  assert.deepEqual(await develop(input), {
    kind: "handoff_requested",
    cycleId: input.cycleId,
    promotionId: "pull-request-7",
    ticketStatus: "complete",
  });
  assert.equal(
    effectRequests(bridge.requests).some(
      (request) => request.capability === "usebeads",
    ),
    false,
  );
});

const optInSource = `import type { CycleOutcome } from "cloving/workflows";
import type { DevelopInput } from "./develop/report.ts";
import { developWithBeads } from "./develop/usebeads.ts";
import { useBeadsFeed } from "./develop/usebeads-feed.ts";

export async function develop(request: DevelopInput): Promise<CycleOutcome> {
  "use workflow";
  return await developWithBeads(request);
}

export async function developFeed() {
  "use workflow";
  return await useBeadsFeed("demo", "cloving-ai");
}
`;

await test("UB-4 opt-in UseBeads wrappers pass folder admission", async () => {
  const template = fileURLToPath(
    new URL("../templates/develop", import.meta.url),
  );
  await withFiles(await developFiles(template), async (directory) => {
    const folder = join(directory, "repo/.cloving/workflows");
    const parsed: unknown = JSON.parse(
      await readFile(join(folder, "develop.declaration.json"), "utf8"),
    );
    const declaration = record(parsed);
    assert.ok(declaration);
    const workflow = record(declaration["workflow"]);
    const methods = record(declaration["methods"]);
    assert.ok(workflow && methods);
    await writeFile(join(folder, "develop.ts"), optInSource);
    await writeFile(
      join(folder, "develop.declaration.json"),
      JSON.stringify({
        ...declaration,
        workflow: {
          ...workflow,
          effectLimit: 118,
          capabilities: ["claude", "github", "usebeads"],
        },
        methods: {
          ...methods,
          usebeads: [
            "ready",
            "claim",
            "renew",
            "release",
            "comment",
            "update",
            "close",
          ],
        },
      }),
    );
    const loaded = await loadWorkflowFolders({
      ...folderInput(directory),
      limits: { effects: 118, chain: 5 },
    });
    assert.deepEqual([loaded.refusals, loaded.candidates.length], [[], 1]);
    const candidate = loaded.candidates[0];
    assert.ok(candidate);
    const { analysis } = analyzeWorkflowCandidate(candidate.source, {
      packageRoot: candidatePackageRoot,
      helpers: candidate.helpers,
    });
    assert.deepEqual(analysis.unsupportedForms, []);
    const work = analysis.workflows?.["develop"];
    assert.ok(work);
    assert.equal(work.knownCallCount, 118);
    assert.equal(work.knownUnitTotal, 118);
    assert.equal(
      await readFile(join(folder, "develop.ts"), "utf8"),
      optInSource,
    );
  });
});
