import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parseInvocation } from "../src/cli/arguments.ts";
import { routingCommand } from "../src/cli/routing-command.ts";
import { resolveEffectiveRoutingConfig } from "../src/cli/routing-settings.ts";
import { configuration, settingScope } from "../src/configuration-schema.ts";
import { resolveSettings } from "../src/project-settings.ts";
import { record } from "../src/protocol.ts";
import { withProject } from "./cli-fixture.ts";
import { captureTerminal, parseJsonRecord } from "./routing-cli-fixture.ts";

await test("routing and consultant settings are private-only and enforce hard schema bounds", () => {
  assert.equal(settingScope("routing.mode"), "private");
  assert.equal(settingScope("consultant.baseUrl"), "private");
  const parsed = configuration(
    {
      version: 1,
      routing: {
        mode: "bounded-escalation",
        allowlistedPublicRepos: ["cloving-ai/cloving-ai"],
        maxEscalationsPerTask: 1,
        maxEscalationCostUsd: 0.5,
      },
      consultant: {
        mode: "full_prefix_pack",
        baseUrl: "http://127.0.0.1:8000/v1",
        modelId: "Qwen4-35B-A3B-oQ4e-mtp",
        maxConcurrentRequests: 2,
        timeoutMs: 15000,
      },
    },
    "private",
  );
  assert.equal(parsed.routing?.mode, "bounded-escalation");
  assert.throws(
    () =>
      resolveSettings(
        {},
        {
          project: JSON.stringify({
            version: 1,
            routing: { mode: "bounded-escalation" },
          }),
          private: undefined,
        },
      ),
    /private-setting-in-project-file: routing/,
  );
  for (const invalid of [
    { routing: { maxEscalationsPerTask: 2 } },
    { routing: { maxEscalationCostUsd: 0.75 } },
    { consultant: { baseUrl: "https://api.example.com/v1" } },
    { consultant: { maxConcurrentRequests: 3 } },
  ])
    assert.throws(() => configuration({ version: 1, ...invalid }, "private"));
});

await test("resolveEffectiveRoutingConfig defaults to off and parses env overrides", () => {
  const defaults = resolveEffectiveRoutingConfig({ environment: {} });
  assert.equal(defaults.routing.mode, "off");
  assert.equal(defaults.consultant.mode, "off");
  assert.equal(defaults.consultant.maxConcurrentRequests, 2);

  const opted = resolveEffectiveRoutingConfig({
    environment: {
      CLOVING_ROUTING_MODE: "bounded-escalation",
      CLOVING_ROUTING_ALLOWLISTED_PUBLIC_REPOS: "Org/Repo,other/pub",
      CLOVING_CONSULTANT_MODE: "full_prefix_pack",
      CLOVING_CONSULTANT_MAX_CONCURRENCY: "9",
      CLOVING_PRIVATE_TEXTS: '["secret-marker"]',
    },
  });
  assert.equal(opted.routing.mode, "bounded-escalation");
  assert.deepEqual(opted.routing.allowlistedPublicRepos, [
    "org/repo",
    "other/pub",
  ]);
  assert.equal(opted.consultant.mode, "full_prefix_pack");
  assert.equal(opted.consultant.maxConcurrentRequests, 2);
  assert.deepEqual(opted.privateTexts, ["secret-marker"]);
});

await test("CLI routing status and check evaluate bounded-escalation policy", async () => {
  const statusCap = captureTerminal();
  const statusInv = parseInvocation(["routing", "status", "--json"]);
  assert.equal(statusInv.kind, "routing-status");
  assert.equal(
    await routingCommand(statusInv, {
      environment: {},
      repository: undefined,
      terminal: statusCap.terminal,
    }),
    0,
  );
  const routingSection = record(parseJsonRecord(statusCap.stdout())["routing"]);
  assert.equal(routingSection?.["mode"], "off");

  const humanCap = captureTerminal();
  const humanInv = parseInvocation(["routing", "status"]);
  assert.equal(humanInv.kind, "routing-status");
  assert.equal(
    await routingCommand(humanInv, {
      environment: {},
      repository: undefined,
      terminal: humanCap.terminal,
    }),
    0,
  );
  assert.match(humanCap.stdout(), /routing\.mode = off/);

  const checkInv = parseInvocation([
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
    "--json",
  ]);
  assert.equal(checkInv.kind, "routing-check");
  const allowedCap = captureTerminal();
  assert.equal(
    await routingCommand(checkInv, {
      environment: {
        CLOVING_ROUTING_MODE: "bounded-escalation",
        CLOVING_ROUTING_ALLOWLISTED_PUBLIC_REPOS: '["cloving-ai/cloving-ai"]',
      },
      repository: undefined,
      terminal: allowedCap.terminal,
    }),
    0,
  );
  assert.equal(
    parseJsonRecord(allowedCap.stdout())["decision"],
    "escalate-frontier",
  );
});

await test("CLI routing check refuses secret leaks with exit code 1", async () => {
  const privateInv = parseInvocation([
    "routing",
    "check",
    "--repo",
    "cloving-ai/cloving-ai",
    "--visibility",
    "public",
    "--worktree-reset",
    "--text",
    "leak ghp_1234567890abcdefghijklmno",
  ]);
  assert.equal(privateInv.kind, "routing-check");
  const refusedCap = captureTerminal();
  assert.equal(
    await routingCommand(privateInv, {
      environment: {
        CLOVING_ROUTING_MODE: "bounded-escalation",
        CLOVING_ROUTING_ALLOWLISTED_PUBLIC_REPOS: '["cloving-ai/cloving-ai"]',
      },
      repository: undefined,
      terminal: refusedCap.terminal,
    }),
    1,
  );
  assert.match(refusedCap.stdout(), /privacy-refused/);
});

await test("CLI routing tripwires reports healthy metrics as ok", async () => {
  const folder = mkdtempSync(join(tmpdir(), "cloving-routing-ok-"));
  try {
    const okMetrics = join(folder, "ok.json");
    writeFileSync(
      okMetrics,
      JSON.stringify({
        escalationRate: { rolling50Rate: 0.05 },
        regression: { passRateDeltaPp: 0 },
        citationAccuracy: { verbatimUrlRate: 1, wrongUrlRate: 0 },
        latency: { warmMedianTtftMs: 900 },
        omlxStability: { memoryGuardErrors10m: 0 },
        cost: { maxSingleEscalationUsd: 0.1 },
        privacy: { secretLeakCount: 0 },
      }),
    );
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
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

await test("CLI routing tripwires reports tripped metrics with exit code 1", async () => {
  const folder = mkdtempSync(join(tmpdir(), "cloving-routing-trip-"));
  try {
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
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

await test("CLI routing tripwires reports invalid metrics errors in json and human modes", async () => {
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
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

await test("CLI routing argument validation and built-in help work cleanly", async () => {
  assert.equal(parseInvocation(["routing", "--help"]).kind, "routing-help");
  for (const bad of [
    ["routing"],
    ["routing", "unknown"],
    ["routing", "status", "extra"],
    ["routing", "status", "--repo", "a/b"],
    ["routing", "check", "extra"],
    ["routing", "check", "--input", "file.json"],
    ["routing", "check", "--visibility", "secret"],
    ["routing", "check", "--escalations-used", "-1"],
    ["routing", "check", "--cost-usd", "nope"],
    ["routing", "check", "--repo"],
    ["routing", "tripwires"],
    ["routing", "tripwires", "--input", "a.json", "extra"],
    ["routing", "tripwires", "--repo", "a/b"],
    ["routing", "--nope"],
  ])
    assert.equal(parseInvocation(bad).kind, "usage-error");

  await withProject({}, (cli) => {
    const consultHelp = cli(["consult", "--help"]);
    assert.equal(consultHelp.status, 0);
    assert.match(consultHelp.stdout, /cloving consult packs/);
    const routingHelp = cli(["routing", "--help"]);
    assert.equal(routingHelp.status, 0);
    assert.match(routingHelp.stdout, /cloving routing status/);
  });
});
