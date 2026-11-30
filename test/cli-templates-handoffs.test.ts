import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { cli } from "./cli-workflows-fixture.ts";
import { withFiles } from "./quality/files-fixture.ts";
import { record } from "../src/protocol.ts";
import {
  packagedEntry,
  repository,
  templates,
} from "./cli-templates-fixture.ts";

await test("CLV-316 templates copy with an id hands a self handoff to the copy and keeps a handoff to another workflow", () =>
  withFiles(repository, async (root) => {
    const folder = join(root, "repo/.cloving/workflows");
    for (const [name, id] of [
      ["review-checks", "weekly-checks"],
      ["patrol", "site-patrol"],
    ] as const)
      assert.equal(templates(root, ["copy", name, "--id", id]).status, 0);
    const declared = async (id: string) =>
      record(
        record(
          JSON.parse(
            await readFile(join(folder, `${id}.declaration.json`), "utf8"),
          ),
        )?.["workflow"],
      )?.["handoffs"];
    assert.deepEqual(await declared("weekly-checks"), ["weekly-checks"]);
    assert.deepEqual(await declared("site-patrol"), [
      "rescue-pr",
      "answer-review",
    ]);
    const tickets = join(folder, "weekly-checks/tickets.ts");
    assert.match(
      await readFile(tickets, "utf8"),
      /workflowId: "weekly-checks"/,
    );
    const scenarios = join(folder, "weekly-checks/scenarios.ts");
    assert.doesNotMatch(await readFile(scenarios, "utf8"), /"review-checks"/);
    const tested = cli(root, {
      args: ["test", "weekly-checks"],
      entry: packagedEntry,
    });
    assert.equal(tested.status, 0, tested.stdout + tested.stderr);
  }));

await test("CLV-317 templates copy with an id points the handoffs of a template to itself at the copy", () =>
  withFiles(repository, async (root) => {
    const folder = join(root, "repo/.cloving/workflows");
    const copies = [
      ["docs-drift", "site-docs", "tickets.ts"],
      ["triage-issue", "site-triage", "pass.ts"],
      ["patrol", "site-patrol", "rescue.ts"],
    ] as const;
    for (const [name, id] of copies)
      assert.equal(templates(root, ["copy", name, "--id", id]).status, 0);
    const handoffs = async (id: string) =>
      record(
        record(
          JSON.parse(
            await readFile(join(folder, `${id}.declaration.json`), "utf8"),
          ),
        )?.["workflow"],
      )?.["handoffs"];
    assert.deepEqual(await handoffs("site-docs"), ["site-docs"]);
    assert.deepEqual(await handoffs("site-triage"), ["site-triage"]);
    assert.deepEqual(await handoffs("site-patrol"), [
      "rescue-pr",
      "answer-review",
    ]);
    for (const [name, id, helper] of copies)
      assert.match(
        await readFile(join(folder, id, helper), "utf8"),
        name === "patrol"
          ? /workflowId: "rescue-pr"/
          : new RegExp(`workflowId: "${id}"`),
      );
    for (const id of ["site-docs", "site-triage"]) {
      const tested = cli(root, { args: ["test", id], entry: packagedEntry });
      assert.equal(tested.status, 0, tested.stdout + tested.stderr);
    }
  }));
