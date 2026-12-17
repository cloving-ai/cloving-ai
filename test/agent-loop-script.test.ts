import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fakeStepBridge } from "cloving/workflows/testing";
import { startCommand } from "../src/daemon/command-process.ts";
import { agentLoop } from "../templates/agent-loop/agent-loop.ts";
import {
  input,
  item,
  methods,
  payloads,
  tick,
} from "../templates/agent-loop/agent-loop/scenarios.ts";
import {
  inboxBytes,
  inboxLimit,
  inboxOutput,
  stateReadOutput,
  stateWriteOutput,
} from "../templates/agent-loop/agent-loop/loop-files.mts";
import { withFiles } from "./quality/files-fixture.ts";
import { configuredAgentLoopFiles } from "./agent-loop-template-fixture.ts";

type Script =
  | "agent-loop-inbox.mts"
  | "agent-loop-state-read.mts"
  | "agent-loop-state-write.mts";

interface Place {
  readonly root: string;
  readonly inbox: string;
  readonly state: string;
}

let runs = 0;

async function withCopy(inspect: (place: Place) => Promise<void>) {
  await withFiles(await configuredAgentLoopFiles({ act: "ask" }), (root) =>
    inspect({
      root,
      inbox: join(root, "inbox.json"),
      state: join(root, "agent-loop-state.json"),
    }),
  );
}

async function run(
  place: Place,
  command: {
    readonly script: Script;
    readonly args: readonly string[];
    readonly payload?: string;
  },
) {
  runs += 1;
  const folder = join(place.root, "commands", String(runs));
  await mkdir(folder, { recursive: true });
  const ended = await startCommand({
    command: [
      process.execPath,
      join(place.root, "repo/.cloving/workflows/agent-loop", command.script),
      ...command.args,
    ],
    directory: place.root,
    folder,
    payload: command.payload ?? "{}",
    runId: "run-1",
    operationId: "operation-1",
    seconds: 60,
  }).ended;
  return {
    status: ended.exitCode,
    stdout: ended.stdout,
    stderr: await readFile(join(folder, "command.stderr.log"), "utf8"),
  };
}

function reader(files: Readonly<Record<string, string>>) {
  return (file: string) => Promise.resolve(files[file] ?? null);
}

async function nextTick(place: Place) {
  const listed = await run(place, {
    script: "agent-loop-inbox.mts",
    args: [place.inbox, place.state],
  });
  const saved = await run(place, {
    script: "agent-loop-state-read.mts",
    args: [place.state],
  });
  const items: unknown = JSON.parse(listed.stdout);
  assert.ok(Array.isArray(items));
  using bridge = fakeStepBridge({
    effects: tick({ inbox: items, state: JSON.parse(saved.stdout) }),
  });
  await agentLoop(input);
  for (const payload of payloads(
    bridge.requests,
    "run:agent-loop-state-write",
  )) {
    const written = await run(place, {
      script: "agent-loop-state-write.mts",
      args: [place.state],
      payload: payload,
    });
    assert.equal(written.status, 0, written.stderr);
  }
  return {
    methods: methods(bridge.requests),
    prompts: payloads(bridge.requests, "run-turn"),
  };
}

await test("CLV-403 agent-loop-inbox prints only the inbox items whose id the state has not handled", () =>
  withCopy(async (place) => {
    await writeFile(place.inbox, JSON.stringify([item("m1"), item("m2")]));
    await writeFile(
      place.state,
      JSON.stringify({ handled: ["m1"], notes: "Saw m1." }),
    );
    const listed = await run(place, {
      script: "agent-loop-inbox.mts",
      args: [place.inbox, place.state],
    });
    assert.equal(listed.status, 0, listed.stderr);
    assert.deepEqual(JSON.parse(listed.stdout), [item("m2")]);
  }));

await test("CLV-403 agent-loop-inbox prints [] without an inbox file and refuses an invalid inbox with one line on stderr", () =>
  withCopy(async (place) => {
    const missing = await run(place, {
      script: "agent-loop-inbox.mts",
      args: [place.inbox, place.state],
    });
    assert.deepEqual([missing.status, missing.stdout], [0, "[]\n"]);
    await writeFile(place.inbox, JSON.stringify({ id: "m1", text: "x" }));
    const refused = await run(place, {
      script: "agent-loop-inbox.mts",
      args: [place.inbox, place.state],
    });
    assert.deepEqual([refused.status, refused.stdout], [1, ""]);
    assert.equal(
      refused.stderr,
      `The file ${place.inbox} is not an agent-loop inbox. Give a JSON array of {"id": "<id>", "text": "<text>"} items.\n`,
    );
    for (const text of [
      "not json",
      JSON.stringify([{ id: "m1" }]),
      JSON.stringify([{ id: " ", text: "x" }]),
      JSON.stringify([{ id: 1, text: "x" }]),
      JSON.stringify(["m1"]),
    ]) {
      const output = await inboxOutput(
        ["/inbox.json", "/state.json"],
        reader({ "/inbox.json": text }),
      );
      assert.deepEqual([output.exitCode, output.stdout], [1, ""], text);
      assert.match(
        output.stderr,
        /^The file \/inbox\.json is not an agent-loop inbox\./,
      );
    }
  }));

await test("CLV-403 agent-loop-state-read prints the saved state, or {} without a state file", () =>
  withCopy(async (place) => {
    const missing = await run(place, {
      script: "agent-loop-state-read.mts",
      args: [place.state],
    });
    assert.deepEqual([missing.status, missing.stdout], [0, "{}\n"]);
    const state = { handled: ["m1", "m2"], notes: "Wait for #627." };
    await writeFile(place.state, JSON.stringify(state));
    const saved = await run(place, {
      script: "agent-loop-state-read.mts",
      args: [place.state],
    });
    assert.equal(saved.status, 0, saved.stderr);
    assert.deepEqual(JSON.parse(saved.stdout), state);
  }));

await test("CLV-403 agent-loop-state-write stores valid input that state-read returns unchanged, and invalid input leaves the file byte for byte", () =>
  withCopy(async (place) => {
    const state = { handled: ["m1"], notes: "Asked.\nAnswer: main" };
    const written = await run(place, {
      script: "agent-loop-state-write.mts",
      args: [place.state],
      payload: JSON.stringify(state),
    });
    assert.deepEqual([written.status, written.stdout], [0, ""]);
    const saved = await run(place, {
      script: "agent-loop-state-read.mts",
      args: [place.state],
    });
    assert.deepEqual(JSON.parse(saved.stdout), state);
    const before = await readFile(place.state);
    for (const payload of [
      "not json",
      JSON.stringify([]),
      JSON.stringify({ handled: ["m2"] }),
      JSON.stringify({ handled: [2], notes: "" }),
      JSON.stringify({ handled: "m2", notes: "" }),
      JSON.stringify({ handled: [], notes: 3 }),
    ]) {
      const refused = await run(place, {
        script: "agent-loop-state-write.mts",
        args: [place.state],
        payload: payload,
      });
      assert.deepEqual([refused.status, refused.stdout], [1, ""], payload);
      assert.equal(
        refused.stderr,
        'The state must be {"handled": ["<id>"], "notes": "<notes>"}.\n',
      );
      assert.deepEqual(await readFile(place.state), before);
    }
  }));

await test("CLV-403 agent-loop-inbox prints at most inboxLimit items per tick, well under the command output limit", async () => {
  const items = Array.from({ length: inboxLimit + 5 }, (_, index) =>
    item(`m${String(index)}`, "x".repeat(2000)),
  );
  const output = await inboxOutput(
    ["/inbox.json", "/state.json"],
    reader({
      "/inbox.json": JSON.stringify(items),
      "/state.json": JSON.stringify({ handled: ["m0"], notes: "" }),
    }),
  );
  assert.equal(output.exitCode, 0, output.stderr);
  assert.deepEqual(JSON.parse(output.stdout), items.slice(1, inboxLimit + 1));
  assert.ok(output.stdout.length < 1024 * 1024);
  assert.equal(inboxLimit, 20);
});

await test("CLV-403 agent-loop-inbox keeps its output within inboxBytes and refuses an item that alone is larger", async () => {
  const items = Array.from({ length: inboxLimit }, (_, index) =>
    item(`m${String(index)}`, "x".repeat(60 * 1024)),
  );
  const output = await inboxOutput(
    ["/inbox.json", "/state.json"],
    reader({ "/inbox.json": JSON.stringify(items) }),
  );
  assert.equal(output.exitCode, 0, output.stderr);
  assert.deepEqual(JSON.parse(output.stdout), items.slice(0, 8));
  assert.ok(output.stdout.length <= inboxBytes + 1);
  assert.equal(inboxBytes, 512 * 1024);
  assert.deepEqual(
    await inboxOutput(
      ["/inbox.json", "/state.json"],
      reader({
        "/inbox.json": JSON.stringify([item("big", "x".repeat(inboxBytes))]),
      }),
    ),
    {
      stdout: "",
      stderr: `The inbox item "big" is larger than ${String(inboxBytes)} bytes of JSON.\n`,
      exitCode: 1,
    },
  );
});

await test("CLV-403 a saved state of {} reads as an empty state, as the workflow reads it", async () => {
  const saved = reader({
    "/inbox.json": JSON.stringify([item("m1")]),
    "/state.json": "{}",
  });
  assert.deepEqual(await stateReadOutput(["/state.json"], saved), {
    stdout: '{"handled":[],"notes":""}\n',
    stderr: "",
    exitCode: 0,
  });
  assert.deepEqual(
    JSON.parse(
      (await inboxOutput(["/inbox.json", "/state.json"], saved)).stdout,
    ),
    [item("m1")],
  );
});

await test("CLV-403 the scripts refuse bad arguments and an invalid saved state with code 1", async () => {
  const inboxUsage =
    "Give the absolute paths of the inbox file and the state file as the only two arguments.\n";
  const stateUsage =
    "Give the absolute path of the state file as the only argument.\n";
  for (const args of [
    [],
    ["/inbox.json"],
    ["inbox.json", "/state.json"],
    ["/inbox.json", "state.json"],
    ["/inbox.json", "/state.json", "/other.json"],
  ])
    assert.deepEqual(await inboxOutput(args, reader({})), {
      stdout: "",
      stderr: inboxUsage,
      exitCode: 1,
    });
  for (const args of [[], ["state.json"], ["/state.json", "/other.json"]]) {
    assert.deepEqual(await stateReadOutput(args, reader({})), {
      stdout: "",
      stderr: stateUsage,
      exitCode: 1,
    });
    assert.deepEqual(
      await stateWriteOutput({
        commandArguments: args,
        input: "{}",
        write: () => Promise.resolve(),
      }),
      { stdout: "", stderr: stateUsage, exitCode: 1 },
    );
  }
  const corrupt = reader({ "/inbox.json": "[]", "/state.json": "[]" });
  const stateRefusal =
    'The file /state.json is not an agent-loop state. The state must be {"handled": ["<id>"], "notes": "<notes>"}.\n';
  assert.equal(
    (await stateReadOutput(["/state.json"], corrupt)).stderr,
    stateRefusal,
  );
  assert.equal(
    (await inboxOutput(["/inbox.json", "/state.json"], corrupt)).stderr,
    stateRefusal,
  );
});

await test("CLV-403 a copied agent-loop configured with the three scripts handles an inbox item in one tick and does not see it on the next tick", () =>
  withCopy(async (place) => {
    const work = [
      "run:agent-loop-inbox",
      "run:agent-loop-state-read",
      "run-turn",
      "run:agent-loop-state-write",
    ];
    await writeFile(
      place.inbox,
      JSON.stringify([item("m1", "Look at the flaky watch test.")]),
    );
    const first = await nextTick(place);
    assert.deepEqual(first.methods, work);
    assert.match(first.prompts.join(""), /Look at the flaky watch test\./);
    assert.deepEqual(JSON.parse(await readFile(place.state, "utf8")), {
      handled: ["m1"],
      notes: "Nothing open.",
    });
    assert.deepEqual((await nextTick(place)).methods, ["run:agent-loop-inbox"]);
    await writeFile(
      place.inbox,
      JSON.stringify([
        item("m1", "Look at the flaky watch test."),
        item("m2", "Check the release notes."),
      ]),
    );
    const third = await nextTick(place);
    assert.deepEqual(third.methods, work);
    assert.match(third.prompts.join(""), /Check the release notes\./);
    assert.doesNotMatch(third.prompts.join(""), /flaky watch test/);
    assert.deepEqual(JSON.parse(await readFile(place.state, "utf8")), {
      handled: ["m1", "m2"],
      notes: "Nothing open.",
    });
  }));
