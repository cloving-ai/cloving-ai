import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const readme = readFileSync(join(import.meta.dirname, "../README.md"), "utf8");

const handoffLoopHeading = "### Trusted-label loop to a handoff\n";

function handoffLoop(): string {
  const section = readme.split(handoffLoopHeading)[1]?.split("\n### ")[0];
  assert.ok(section, "the handoff loop section is missing");
  return section;
}

function fencedBlocks(text: string, language: string): readonly string[] {
  return Array.from(
    text.matchAll(new RegExp("```" + language + "\\n([\\s\\S]*?)\\n```", "g")),
    (match) => String(match[1]),
  );
}

await test("CLV-379 the handoff loop starts with npx cloving init and Daily development links to it", () => {
  const section = handoffLoop();
  const first = fencedBlocks(section, "sh")[0];
  assert.equal(first?.split("\n")[0], "npx cloving init");
  const daily = readme.split("## Daily development\n")[1]?.split("\n### ")[0];
  assert.ok(daily);
  assert.match(daily, /\(#trusted-label-loop-to-a-handoff\)/);
});

await test("CLV-379 the handoff loop puts the Cloving labels next to the loop labels", () => {
  const section = handoffLoop();
  for (const label of [
    "cloving: ready",
    "cloving: in progress",
    "cloving: blocked",
    "ready-to-implement",
    "cloving-working",
    "ready-to-verify",
  ])
    assert.match(section, new RegExp("^\\| `" + label + "` \\|", "m"), label);
});

await test("CLV-379 the handoff loop compares stock develop and the handoff loop on four points", () => {
  const section = handoffLoop();
  assert.match(section, /^\| Point \| Stock `develop` \| Handoff loop \|$/m);
  for (const point of [
    "When the pull request opens",
    "When full CI runs",
    "Who decides readiness",
    "What counts as finished",
  ])
    assert.match(section, new RegExp("^\\| " + point + " \\|", "m"), point);
  assert.match(section, /no `--draft`/);
  assert.match(
    section,
    /In the copy of `develop\/pull\.ts`, add `"draft": true` to the `open-pr` payload/,
  );
  assert.match(section, /`waitForCi`.*only inside the merge method/);
});

await test("CLV-379 the handoff copy ends at handoff_requested without a merge or an issue close", () => {
  const section = handoffLoop();
  const round = fencedBlocks(section, "ts").find((block) =>
    block.includes("export async function developRound"),
  );
  assert.ok(round, "the round.ts edit is missing");
  assert.match(round, /kind: "handoff_requested"/);
  assert.match(round, /waitForCommand\(\{\s*name: "pull-ci"/);
  for (const merge of ["mergeWhenGreen", "mergeByPerson", "finishPull"])
    assert.doesNotMatch(round, new RegExp(merge), merge);
  assert.match(section, /Cloving does not merge the pull request/);
  assert.match(section, /does not close the issue/);
  const declaration = fencedBlocks(section, "json")
    .map((block): unknown => JSON.parse(block))
    .find(
      (value): value is { workflow: Record<string, unknown> } =>
        typeof value === "object" && value !== null && "workflow" in value,
    );
  assert.ok(declaration, "the declaration edit is missing");
  assert.deepEqual(declaration.workflow["commands"], ["pull-ci"]);
  assert.deepEqual(declaration.workflow["commandWaits"], {
    "pull-ci": {
      command: "pull-ci",
      maximumWaitSeconds: 7200,
      pollEverySeconds: 60,
    },
  });
});

await test("CLV-379 the handoff loop pastes a three-lane queue setting", () => {
  const lanes = fencedBlocks(handoffLoop(), "json")
    .map((block): unknown => JSON.parse(block))
    .find(
      (value) =>
        typeof value === "object" && value !== null && "queues" in value,
    );
  assert.deepEqual(lanes, {
    queues: { develop: { lanes: 3, workingLanes: 3 } },
    tickets: { command: ["github-ticket"] },
  });
});

await test("CLV-379 each script sketch of the handoff loop is marked EXAMPLE ONLY", () => {
  const scripts = fencedBlocks(handoffLoop(), "sh").filter((block) =>
    block.startsWith("#!/bin/sh"),
  );
  assert.equal(scripts.length, 2);
  for (const script of scripts)
    assert.match(script, /^# EXAMPLE ONLY: not part of Cloving\./m);
  const section = handoffLoop();
  assert.doesNotMatch(section, /gh pr ready <number> --undo/);
  assert.match(
    section,
    /add `"draft": true` to the `open-pr` payload in the copy of `develop\/pull\.ts`/,
  );
});

await test("CLV-379 the CI wait reads every page and waits for each named check", () => {
  const script = fencedBlocks(handoffLoop(), "sh").find((block) =>
    block.includes("check-runs"),
  );
  assert.ok(script);
  assert.match(script, /runs=\$\(gh api --paginate /);
  assert.match(script, /\$ARGS\.positional/);
  assert.match(script, /\.\[0\]\.conclusion \/\/ "pending"/);
  assert.doesNotMatch(script, /\[\.check_runs\[\]\.conclusion\]/);
});

await test("CLV-379 the watcher keeps its receipts in a folder of the repository", () => {
  const script = fencedBlocks(handoffLoop(), "sh").find((block) =>
    block.includes("label-watcher"),
  );
  assert.ok(script);
  assert.match(script, /nameWithOwner/);
  assert.match(script, /label-watcher\/\$repository/);
});

await test("CLV-379 the handoff loop links to recovery and to the draft docs without repeating them", () => {
  const section = handoffLoop();
  assert.match(section, /\(#continue-a-stopped-run\)/);
  assert.match(section, /\(#daily-development\)/);
  assert.match(
    section,
    /https:\/\/github\.com\/cloving-ai\/cloving-ai\/issues\/891/,
  );
  assert.match(
    section,
    /https:\/\/www\.greptile\.com\/docs\/code-review\/developer-essentials#draft-prs/,
  );
  assert.doesNotMatch(section, /cloving run continue <run-id> --from/);
});

await test("CLV-379 the docs-only first run checks the diff, the anchor and package.json with no test suite", () => {
  const section = handoffLoop();
  assert.match(section, /gh pr diff <number>/);
  assert.match(section, /anchor/);
  assert.match(section, /package\.json/);
  assert.match(section, /no test suite/);
});
