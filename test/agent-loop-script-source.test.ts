import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { item } from "../templates/agent-loop/agent-loop/scenarios.ts";
import { withFiles } from "./quality/files-fixture.ts";

type Script =
  | "agent-loop-inbox.mts"
  | "agent-loop-state-read.mts"
  | "agent-loop-state-write.mts";

await test("CLV-403 the agent-loop scripts in the template run from their own folder", () =>
  withFiles({}, async (directory) => {
    const inbox = join(directory, "inbox.json");
    const state = join(directory, "agent-loop-state.json");
    const call = (command: {
      readonly name: Script;
      readonly args: readonly string[];
      readonly payload?: string;
    }) =>
      spawnSync(
        process.execPath,
        [
          join("templates/agent-loop/agent-loop", command.name),
          ...command.args,
        ],
        { encoding: "utf8", input: command.payload ?? "" },
      );
    await writeFile(inbox, JSON.stringify([item("m1")]));
    const listed = call({
      name: "agent-loop-inbox.mts",
      args: [inbox, state],
    });
    assert.deepEqual(
      [listed.status, JSON.parse(listed.stdout)],
      [0, [item("m1")]],
    );
    const missing = call({ name: "agent-loop-state-read.mts", args: [state] });
    assert.deepEqual([missing.status, missing.stdout], [0, "{}\n"]);
    const saved = { handled: ["m1"], notes: "Saw m1." };
    const written = call({
      name: "agent-loop-state-write.mts",
      args: [state],
      payload: JSON.stringify(saved),
    });
    assert.deepEqual([written.status, written.stdout], [0, ""]);
    const read = call({ name: "agent-loop-state-read.mts", args: [state] });
    assert.deepEqual(JSON.parse(read.stdout), saved);
    const refused = call({
      name: "agent-loop-state-write.mts",
      args: [state],
      payload: "not json",
    });
    assert.deepEqual([refused.status, refused.stdout], [1, ""]);
    assert.equal(
      refused.stderr,
      'The state must be {"handled": ["<id>"], "notes": "<notes>"}.\n',
    );
  }));
