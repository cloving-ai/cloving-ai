import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parseInvocation } from "../src/cli/arguments.ts";
import { routingCommand } from "../src/cli/routing-command.ts";
import { captureTerminal, parseJsonRecord } from "./routing-cli-fixture.ts";

const healthyMetricsPayload = {
  escalationRate: { rolling50Rate: 0.05, rolling20Rate: 0.1 },
  regression: {
    passRateDeltaPp: 0,
    scopeViolations: 0,
    testIntegrityViolations: 0,
    unsafeWriteViolations: 0,
  },
  citationAccuracy: { verbatimUrlRate: 1, wrongUrlRate: 0 },
  latency: {
    warmMedianTtftMs: 900,
    warmP95TtftMs: 1800,
    timeoutFailOpenRate: 0.01,
  },
  omlxStability: {
    memoryGuardErrors10m: 0,
    streamTruncatedErrors10m: 0,
    batchingErrors10m: 0,
  },
  cost: {
    maxSingleEscalationUsd: 0.1,
    rollingFrontierSpendUsd: 0.2,
    alwaysFrontierBaselineUsd: 1.0,
  },
  privacy: { privacyBypassCount: 0, secretLeakCount: 0 },
};

function checkArgsWithTripwires(tripwiresPath: string): readonly string[] {
  return [
    "routing",
    "check",
    "--repo",
    "cloving-ai/cloving-ai",
    "--visibility",
    "public",
    "--worktree-reset",
    "--cost-usd",
    "0.08",
    "--text",
    "safe patch",
    "--tripwires",
    tripwiresPath,
    "--json",
  ];
}

await test("CLI routing check integrates --tripwires and fails closed on malformed private texts", async () => {
  const folder = mkdtempSync(join(tmpdir(), "cloving-routing-check-tw-"));
  try {
    const okFile = join(folder, "ok.json");
    writeFileSync(okFile, JSON.stringify(healthyMetricsPayload));
    const inv = parseInvocation(checkArgsWithTripwires(okFile));
    assert.equal(inv.kind, "routing-check");
    const cap = captureTerminal();
    assert.equal(
      await routingCommand(inv, {
        environment: {
          CLOVING_ROUTING_MODE: "bounded-escalation",
          CLOVING_ROUTING_ALLOWLISTED_PUBLIC_REPOS: '["cloving-ai/cloving-ai"]',
        },
        repository: undefined,
        terminal: cap.terminal,
      }),
      0,
    );
    const result = parseJsonRecord(cap.stdout());
    assert.equal(result["decision"], "escalate-frontier");
    assert.equal(result["tripwiresEvaluated"], true);

    const badEnvCap = captureTerminal();
    assert.equal(
      await routingCommand(inv, {
        environment: {
          CLOVING_ROUTING_MODE: "bounded-escalation",
          CLOVING_ROUTING_ALLOWLISTED_PUBLIC_REPOS: '["cloving-ai/cloving-ai"]',
          CLOVING_PRIVATE_TEXTS: '["acme",]',
        },
        repository: undefined,
        terminal: badEnvCap.terminal,
      }),
      1,
    );
    assert.equal(
      parseJsonRecord(badEnvCap.stdout())["code"],
      "invalid-private-texts",
    );
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

await test("CLI routing check refuses partial tripwire payloads as tripwire-incomplete", async () => {
  const folder = mkdtempSync(join(tmpdir(), "cloving-routing-partial-tw-"));
  try {
    const partialFile = join(folder, "partial.json");
    writeFileSync(
      partialFile,
      JSON.stringify({
        escalationRate: { rolling20Rate: 0.1 },
        regression: { scopeViolations: 0 },
        cost: { alwaysFrontierBaselineUsd: 100 },
        privacy: { privacyBypassCount: 0 },
      }),
    );
    const partialInv = parseInvocation(checkArgsWithTripwires(partialFile));
    assert.equal(partialInv.kind, "routing-check");
    const partialCap = captureTerminal();
    assert.equal(
      await routingCommand(partialInv, {
        environment: {
          CLOVING_ROUTING_MODE: "bounded-escalation",
          CLOVING_ROUTING_ALLOWLISTED_PUBLIC_REPOS: '["cloving-ai/cloving-ai"]',
        },
        repository: undefined,
        terminal: partialCap.terminal,
      }),
      0,
    );
    const partialResult = parseJsonRecord(partialCap.stdout());
    assert.equal(partialResult["allowed"], false);
    assert.equal(partialResult["reason"], "tripwire-incomplete");
    assert.equal(partialResult["tripwiresEvaluated"], false);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

await test("CLI routing tripwires reports healthy metrics as ok and tripped or unknown with exit code 1", async () => {
  const folder = mkdtempSync(join(tmpdir(), "cloving-routing-trip-"));
  try {
    const okMetrics = join(folder, "ok.json");
    writeFileSync(okMetrics, JSON.stringify(healthyMetricsPayload));
    const okTrip = parseInvocation([
      "routing",
      "tripwires",
      "--input",
      okMetrics,
      "--json",
    ]);
    assert.equal(okTrip.kind, "routing-tripwires");
    const okCap = captureTerminal();
    assert.equal(
      await routingCommand(okTrip, {
        environment: {},
        repository: undefined,
        terminal: okCap.terminal,
      }),
      0,
    );
    assert.equal(parseJsonRecord(okCap.stdout())["status"], "ok");

    const trippedMetrics = join(folder, "tripped.json");
    writeFileSync(
      trippedMetrics,
      JSON.stringify({
        escalationRate: { rolling50Rate: 0.25 },
        privacy: { secretLeakCount: 1 },
      }),
    );
    const badTrip = parseInvocation([
      "routing",
      "tripwires",
      "--input",
      trippedMetrics,
    ]);
    assert.equal(badTrip.kind, "routing-tripwires");
    const badCap = captureTerminal();
    assert.equal(
      await routingCommand(badTrip, {
        environment: {},
        repository: undefined,
        terminal: badCap.terminal,
      }),
      1,
    );
    assert.match(badCap.stdout(), /TRIPPED\s+privacy-zero-tolerance/);
    assert.match(badCap.stdout(), /UNKNOWN\s+holdout-regression/);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

await test("CLI routing tripwires rejects malformed metrics and exits 1 on empty unknown input", async () => {
  const folder = mkdtempSync(join(tmpdir(), "cloving-routing-bad-"));
  try {
    const badMetrics = join(folder, "bad.json");
    writeFileSync(badMetrics, JSON.stringify("not-an-object"));
    for (const args of [
      ["routing", "tripwires", "--input", badMetrics, "--json"],
      ["routing", "tripwires", "--input", badMetrics],
    ]) {
      const inv = parseInvocation(args);
      assert.equal(inv.kind, "routing-tripwires");
      const cap = captureTerminal();
      assert.equal(
        await routingCommand(inv, {
          environment: {},
          repository: undefined,
          terminal: cap.terminal,
        }),
        1,
      );
      assert.match(cap.stdout() + cap.stderr(), /invalid-tripwire-metrics/);
    }
    const emptyMetrics = join(folder, "empty.json");
    writeFileSync(emptyMetrics, JSON.stringify({}));
    const emptyInv = parseInvocation([
      "routing",
      "tripwires",
      "--input",
      emptyMetrics,
      "--json",
    ]);
    assert.equal(emptyInv.kind, "routing-tripwires");
    const emptyCap = captureTerminal();
    assert.equal(
      await routingCommand(emptyInv, {
        environment: {},
        repository: undefined,
        terminal: emptyCap.terminal,
      }),
      1,
    );
    assert.equal(parseJsonRecord(emptyCap.stdout())["status"], "unknown");
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
