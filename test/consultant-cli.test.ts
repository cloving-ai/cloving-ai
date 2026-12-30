import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parseInvocation } from "../src/cli/arguments.ts";
import { consultCommand } from "../src/cli/consult-command.ts";
import { loadConsultantManifest } from "../src/consultant/packs.ts";
import { captureTerminal, parseJsonRecord } from "./routing-cli-fixture.ts";

await test("CLI consult lists packs in JSON and human formats", async () => {
  const packsInv = parseInvocation(["consult", "packs", "--json"]);
  assert.equal(packsInv.kind, "consult-packs");
  const packsCap = captureTerminal();
  assert.equal(
    await consultCommand(packsInv, {
      environment: {},
      repository: undefined,
      terminal: packsCap.terminal,
    }),
    0,
  );
  const packsList = parseJsonRecord(packsCap.stdout())["packs"];
  assert.ok(Array.isArray(packsList));
  assert.equal(packsList.length, 3);

  const humanPacksInv = parseInvocation(["consult", "packs"]);
  assert.equal(humanPacksInv.kind, "consult-packs");
  const humanPacksCap = captureTerminal();
  assert.equal(
    await consultCommand(humanPacksInv, {
      environment: {},
      repository: undefined,
      terminal: humanPacksCap.terminal,
    }),
    0,
  );
  assert.match(humanPacksCap.stdout(), /ruby-rails-v1/);
});

await test("CLI consult answers in-domain questions and degrades cleanly to snippets_only", async () => {
  const askInv = parseInvocation([
    "consult",
    "How does ActiveRecord strict_loading prevent N+1?",
    "--domain",
    "ruby-rails",
    "--mode",
    "snippets_only",
    "--max-snippets",
    "1",
    "--timeout-ms",
    "5000",
    "--model",
    "Qwen4-35B-A3B-oQ4e-mtp",
    "--json",
  ]);
  assert.equal(askInv.kind, "consult");
  const askCap = captureTerminal();
  assert.equal(
    await consultCommand(askInv, {
      environment: {},
      repository: undefined,
      terminal: askCap.terminal,
    }),
    0,
  );
  const answer = parseJsonRecord(askCap.stdout());
  assert.equal(answer["status"], "ok");
  assert.equal(answer["domain"], "ruby-rails");

  const degradedInv = parseInvocation([
    "consult",
    "How does ActiveRecord strict_loading prevent N+1?",
  ]);
  assert.equal(degradedInv.kind, "consult");
  const degradedCap = captureTerminal();
  assert.equal(
    await consultCommand(degradedInv, {
      environment: { CLOVING_CONSULTANT_MODE: "targeted_excerpts" },
      repository: undefined,
      terminal: degradedCap.terminal,
      fetchImpl: () => Promise.resolve(new Response("busy", { status: 503 })),
    }),
    0,
  );
  assert.match(degradedCap.stdout(), /^Sources: https:\/\//);
  assert.match(degradedCap.stdout(), /\[degraded: snippets_only/);
});

await test("CLI consult skips algorithmic queries and refuses privacy violations", async () => {
  const skipInv = parseInvocation([
    "consult",
    "Implement quicksort in place on integers",
  ]);
  assert.equal(skipInv.kind, "consult");
  const skipCap = captureTerminal();
  assert.equal(
    await consultCommand(skipInv, {
      environment: {},
      repository: undefined,
      terminal: skipCap.terminal,
    }),
    0,
  );
  assert.match(skipCap.stdout(), /skip-domain-gate/);

  const privacyInv = parseInvocation([
    "consult",
    "Check ghp_1234567890abcdefghijklmnop in Rails",
  ]);
  assert.equal(privacyInv.kind, "consult");
  const privacyCap = captureTerminal();
  assert.equal(
    await consultCommand(privacyInv, {
      environment: {},
      repository: undefined,
      terminal: privacyCap.terminal,
    }),
    1,
  );
  assert.match(privacyCap.stdout(), /refused_privacy/);
});

await test("CLI consult refuses non-loopback URLs and invalid argument combinations", async () => {
  const jsonInv = parseInvocation([
    "consult",
    "How does ActiveRecord strict_loading work?",
    "--base-url",
    "https://api.openai.com/v1",
    "--json",
  ]);
  assert.equal(jsonInv.kind, "consult");
  const jsonCap = captureTerminal();
  assert.equal(
    await consultCommand(jsonInv, {
      environment: {},
      repository: undefined,
      terminal: jsonCap.terminal,
    }),
    1,
  );
  assert.equal(
    parseJsonRecord(jsonCap.stdout())["code"],
    "non-loopback-consultant-url",
  );

  const humanInv = parseInvocation([
    "consult",
    "How does ActiveRecord strict_loading work?",
    "--base-url",
    "https://api.openai.com/v1",
  ]);
  assert.equal(humanInv.kind, "consult");
  const humanCap = captureTerminal();
  assert.equal(
    await consultCommand(humanInv, {
      environment: {},
      repository: undefined,
      terminal: humanCap.terminal,
    }),
    1,
  );
  assert.match(humanCap.stderr(), /non-loopback-consultant-url/);
});

await test("CLI consult rejects invalid and blank argument combinations", () => {
  assert.equal(parseInvocation(["consult", "--help"]).kind, "consult-help");
  for (const bad of [
    ["consult"],
    ["consult", "packs", "extra"],
    ["consult", "packs", "--domain", "rails"],
    ["consult", "q1", "q2"],
    ["consult", "q", "--mode", "bad"],
    ["consult", "q", "--max-snippets", "abc"],
    ["consult", "q", "--max-snippets", ""],
    ["consult", "q", "--max-snippets", "   "],
    ["consult", "q", "--max-snippets", "0"],
    ["consult", "q", "--max-snippets", "5"],
    ["consult", "q", "--timeout-ms", "abc"],
    ["consult", "q", "--timeout-ms", ""],
    ["consult", "q", "--timeout-ms", "   "],
    ["consult", "q", "--timeout-ms", "0"],
    ["consult", "q", "--domain"],
    ["consult", "--nope"],
  ])
    assert.equal(parseInvocation(bad).kind, "usage-error");
});

await test("CLI consult packs reports structured error when manifest or pack files are invalid", async () => {
  const emptyDir = mkdtempSync(join(tmpdir(), "cloving-missing-packs-"));
  try {
    const jsonPacks = parseInvocation(["consult", "packs", "--json"]);
    assert.equal(jsonPacks.kind, "consult-packs");
    const jsonCap = captureTerminal();
    assert.equal(
      await consultCommand(jsonPacks, {
        environment: {},
        repository: undefined,
        terminal: jsonCap.terminal,
        packsDirectory: emptyDir,
      }),
      1,
    );
    assert.equal(parseJsonRecord(jsonCap.stdout())["kind"], "error");

    const humanPacks = parseInvocation(["consult", "packs"]);
    assert.equal(humanPacks.kind, "consult-packs");
    const humanCap = captureTerminal();
    assert.equal(
      await consultCommand(humanPacks, {
        environment: {},
        repository: undefined,
        terminal: humanCap.terminal,
        packsDirectory: emptyDir,
      }),
      1,
    );
    assert.ok(humanCap.stderr().length > 0);

    const manifest = loadConsultantManifest();
    writeFileSync(join(emptyDir, "manifest.json"), JSON.stringify(manifest));
    const missingPackCap = captureTerminal();
    assert.equal(
      await consultCommand(jsonPacks, {
        environment: {},
        repository: undefined,
        terminal: missingPackCap.terminal,
        packsDirectory: emptyDir,
      }),
      1,
    );
    assert.equal(parseJsonRecord(missingPackCap.stdout())["kind"], "error");
  } finally {
    rmSync(emptyDir, { recursive: true, force: true });
  }
});

await test("CLI consult displays uncertaintyNotice on non-degraded version-sensitive answers", async () => {
  const versionSensitiveInv = parseInvocation([
    "consult",
    "How does ActiveRecord change_column_default work with disable_ddl_transaction?",
    "--mode",
    "snippets_only",
  ]);
  assert.equal(versionSensitiveInv.kind, "consult");
  const cap = captureTerminal();
  assert.equal(
    await consultCommand(versionSensitiveInv, {
      environment: {},
      repository: undefined,
      terminal: cap.terminal,
    }),
    0,
  );
  assert.match(
    cap.stdout(),
    /Notice: One or more cited entries are version-sensitive/,
  );
});
