import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  harnessDefinition,
  harnessProbeReason,
  harnessVersion,
  harnessVersionReason,
} from "../src/agent-harness-versions.ts";
import { piStream } from "../src/daemon/pi-stream.ts";
import { resultOf } from "./claude-worker-fixture.ts";
import { check, withDoctor } from "./doctor-fixture.ts";
import { initCli } from "./init-fixture.ts";
import { withHarnesses } from "./agent-harness-fixture.ts";
import { discoverHarnesses } from "../src/agent-harnesses.ts";
import { initFix } from "../src/cli/init-command.ts";

await test("omp names an unqualified release as unsupported, and anything else as no-version", () => {
  assert.equal(harnessVersionReason("omp/19.4.0\n", "omp"), null);
  assert.equal(
    harnessVersionReason("omp/20.0.0\n", "omp"),
    "unsupported-version",
  );
  assert.equal(
    harnessVersionReason("omp/17.9.0\n", "omp"),
    "unsupported-version",
  );
  assert.equal(harnessVersionReason("19.4.0\n", "omp"), "no-version");
  assert.equal(harnessVersionReason("omp v19.4.0\n", "omp"), "no-version");
  assert.equal(harnessVersionReason("", "omp"), "no-version");
});

await test("the version lines that macOS printed are accepted", () => {
  const omp = harnessDefinition("omp").versionPattern;
  assert.equal(harnessVersion("omp/19.4.1\n", omp), "omp/19.4.1");
  assert.equal(harnessVersionReason("omp/19.4.1\n", "omp"), null);
  const pi = harnessDefinition("pi").versionPattern;
  assert.equal(harnessVersion("1.7.0\n", pi), "1.7.0");
  assert.equal(harnessVersionReason("1.7.0\n", "pi"), null);
});

await test("a missing bun is named only for omp, from the launcher's own message", () => {
  const exited = { reason: "probe-exit" } as const;
  for (const stderr of [
    "/usr/bin/env: 'bun': No such file or directory\n",
    "env: bun: No such file or directory\n",
    "bash: bun: command not found\n",
    "sh: 1: bun: not found\n",
  ])
    assert.equal(
      harnessProbeReason({ ...exited, stderr }, "omp"),
      "bun-not-found",
      stderr,
    );
  for (const stderr of [
    "",
    "error: cannot read /home/me/bunker: No such file or directory\n",
    "omp: unknown option\n",
  ])
    assert.equal(
      harnessProbeReason({ ...exited, stderr }, "omp"),
      "probe-exit",
    );
  const missing = "/usr/bin/env: 'bun': No such file or directory\n";
  assert.equal(
    harnessProbeReason({ ...exited, stderr: missing }, "pi"),
    "probe-exit",
  );
  assert.equal(
    harnessProbeReason({ reason: "probe-timeout", stderr: missing }, "omp"),
    "probe-timeout",
  );
  assert.equal(
    harnessProbeReason({ reason: null, stderr: missing }, "omp"),
    null,
  );
});

function recordedTurn(name: string): readonly string[] {
  const events: unknown = JSON.parse(
    readFileSync(new URL(`./fixtures/pi-omp/${name}`, import.meta.url), "utf8"),
  );
  assert.ok(Array.isArray(events));
  return events.map((event) => JSON.stringify(event));
}

function recordedResult(name: string, protocol: "pi" | "omp") {
  const stream = piStream(undefined, protocol);
  for (const line of recordedTurn(name)) stream.line(line);
  return resultOf(stream.result(0));
}

await test("the recorded Pi 1.7.0 and omp 19.4.0 JSON turns settle as completed turns", () => {
  const pi = recordedResult("pi-1.7.0-json-turn.json", "pi");
  assert.equal(pi["is_error"], false);
  assert.equal(pi["result"], "hello from the fake provider");
  const omp = recordedResult("omp-19.4.0-json-turn.json", "omp");
  assert.equal(omp["is_error"], false);
  assert.equal(omp["result"], "hello from the fake provider");
  assert.equal(
    recordedResult("omp-19.4.0-json-turn.json", "pi")["is_error"],
    true,
  );
});

await test("init and doctor accept omp 19", () =>
  withDoctor(async (scene) => {
    const program = await scene.program("omp", 'console.log("omp/19.4.0")');
    const initialized = initCli(scene, { arguments: ["--harness", program] });
    assert.equal(initialized.status, 0, initialized.stderr);
    const selected = check(
      await scene.report({
        CLOVING_WORKER: "omp",
        CLOVING_OMP_COMMAND: JSON.stringify([program, "--mode", "json"]),
      }),
      "default-harness",
    );
    assert.equal(selected["result"], "ok", String(selected["detail"]));
  }));

await test("init and doctor name a missing bun and print its fix line", () =>
  withDoctor(async (scene) => {
    const program = await scene.program(
      "omp",
      `console.error("/usr/bin/env: 'bun': No such file or directory"); process.exit(127)`,
    );
    const initialized = initCli(scene, {
      arguments: ["--local", "--harness", program],
    });
    assert.notEqual(initialized.status, 0);
    assert.match(initialized.stderr, /^harness-unusable: bun-not-found$/m);
    assert.match(
      initialized.stderr,
      /^Install bun: https:\/\/bun\.com\/docs\/installation \(omp needs bun 1\.4\.4 or newer\), then rerun: .* init --local --harness /m,
    );
    const selected = check(
      await scene.report({
        CLOVING_WORKER: "omp",
        CLOVING_OMP_COMMAND: JSON.stringify([program, "--mode", "json"]),
      }),
      "default-harness",
    );
    assert.equal(selected["result"], "fail");
    assert.match(String(selected["detail"]), /probe bun-not-found;/);
    assert.match(
      String(selected["detail"]),
      /install bun: https:\/\/bun\.com\/docs\/installation, then rerun doctor$/,
    );
  }));

await test("a failing omp that does not name bun keeps probe-exit", () =>
  withDoctor(async (scene) => {
    const program = await scene.program(
      "omp",
      `console.error("omp: broken install"); process.exit(1)`,
    );
    const initialized = initCli(scene, {
      arguments: ["--local", "--harness", program],
    });
    assert.match(initialized.stderr, /^harness-unusable: probe-exit$/m);
    assert.doesNotMatch(initialized.stderr, /bun/);
  }));

await test("discovery keeps bun-not-found when the login shell retries the omp file", () =>
  withHarnesses(async (scene) => {
    await scene.file(
      "omp",
      `echo "/usr/bin/env: 'bun': No such file or directory" >&2; exit 127`,
    );
    const result = await discoverHarnesses(scene.options);
    assert.equal(result.shellReason, null);
    assert.equal(result.entries[0]?.name, "omp");
    assert.equal(result.entries[0].reason, "bun-not-found");
  }));

await test("the missing-bun fix line quotes a path with spaces", () => {
  const fix = initFix("harness-unusable: bun-not-found", {
    program: "npx cloving",
    harness: "/opt/My Tools/omp",
    path: "local",
  });
  assert.equal(
    fix,
    "Install bun: https://bun.com/docs/installation (omp needs bun 1.4.4 or newer), then rerun: npx cloving init --local --harness '/opt/My Tools/omp'",
  );
});
