import assert from "node:assert/strict";
import { test } from "node:test";
import { noteRefusal } from "../src/authority/notes.ts";
import { component } from "../src/cli/watch-element.ts";
import { loopTime } from "../src/cli/watch-loops-view.ts";
import type { WatchModel, WatchRun } from "../src/cli/watch-render.ts";
import type { SteerControls } from "../src/cli/watch-steer-view.ts";
import { Page } from "../src/cli/watch-view.ts";
import { played } from "./watch-browser.ts";
import { found, rendered } from "./watch-dom.ts";
import { steers } from "./watch-run-page-fixture.ts";
import {
  noCopy,
  sampleModel,
  sampleRun,
  sampleTurn,
  wantedTranscripts,
} from "./watch-sample.ts";
import { rule } from "./watch-style-fixture.ts";

const note = "Change only src/cli.ts.";
const about =
  "The next turn of the run gets the note. Tick the option to give the note to the turn in work now.";
const sender = "You send the note as the operator, with the source steer.";
const detail = "run=run-1";
const terminal = "run=run-1&turn=operation-1&view=terminal";

function runIn(state: string, changes: Partial<WatchRun> = {}): WatchRun {
  return sampleRun({
    runId: "run-1",
    state,
    decisions: [],
    turns: [
      sampleTurn({
        operationId: "operation-1",
        outcome: state === "running" ? "in work" : "completed",
      }),
    ],
    ...changes,
  });
}

function page(
  run: WatchRun,
  options: {
    readonly selected: string;
    readonly steering?: SteerControls;
    readonly loops?: WatchModel["loops"];
  },
) {
  const model = sampleModel([run]);
  return component(Page, {
    model: {
      ...model,
      ...(options.loops === undefined ? {} : { loops: options.loops }),
    },
    selected: options.selected,
    now: model.updatedAt,
    stale: false,
    copying: noCopy,
    transcripts: wantedTranscripts,
    ...(options.steering === undefined ? {} : { steering: options.steering }),
  });
}

function boxOf(tree: unknown): Readonly<Record<string, unknown>> {
  const boxes = found(tree, "section").filter(
    (section) => section["class"] === "steer-box",
  );
  assert.equal(boxes.length, 1);
  return boxes[0] ?? {};
}

function controlsOf(box: Readonly<Record<string, unknown>>) {
  return ["textarea", "input", "button"].map((name) =>
    found(box["children"], name).map((control) => control["disabled"] === true),
  );
}

function call(value: unknown, event: unknown): void {
  assert.ok(typeof value === "function");
  Reflect.apply(value, undefined, [event]);
}

await test("CLV-401 a run in work shows the labeled note box beside its transcript and in the full-screen view, with no click on Steer", () => {
  for (const selected of [detail, terminal]) {
    for (const state of ["running", "paused", "waiting_gate"]) {
      const box = boxOf(page(runIn(state), { selected, steering: steers([]) }));
      const html = rendered(box["children"]);
      assert.match(html, /<h3>Send a note to this run<\/h3>/);
      assert.ok(html.includes(about));
      assert.ok(html.includes(sender));
      assert.match(html, /Send to the turn in work now/);
      assert.doesNotMatch(html, /Cancel|steer-refusal/);
      assert.deepEqual(controlsOf(box), [[false], [false], [false]]);
    }
  }
  const html = rendered(
    page(runIn("running"), { selected: detail, steering: steers([]) }),
  );
  const panel = html.slice(html.indexOf('id="run-panel-transcript"'));
  assert.match(
    panel,
    /^[^>]*><div class="run-steering"><div class="run-transcripts"><section class="transcript/,
  );
  assert.ok(
    panel.indexOf('class="steer-box"') < panel.indexOf("run-panel-pull"),
  );
});

await test("CLV-401 a run with no agent turn has the note box, and a page with watch actions off has no note box", () => {
  const waiting = runIn("queued", { turns: [] });
  const shown = page(waiting, { selected: detail, steering: steers([]) });
  assert.deepEqual(controlsOf(boxOf(shown)), [[false], [false], [false]]);
  for (const selected of [detail, terminal])
    assert.doesNotMatch(
      rendered(page(runIn("running"), { selected })),
      /steer-box|run-steering/,
    );
});

await test("CLV-401 the note box of an ended or dropped run is off and shows the reason that the service gives", () => {
  assert.equal(noteRefusal("running"), undefined);
  for (const [state, code] of [
    ["completed", "run-not-active"],
    ["failed", "run-not-active"],
    ["cancelled", "run-cancelled"],
  ] as const) {
    const refusal = noteRefusal(state);
    assert.equal(refusal?.code, code);
    for (const selected of [detail, terminal]) {
      const box = boxOf(page(runIn(state), { selected, steering: steers([]) }));
      assert.deepEqual(controlsOf(box), [[true], [true], [true]]);
      assert.ok(
        rendered(box["children"]).includes(
          `<p class="steer-refusal">${code}: ${refusal.detail}</p>`,
        ),
      );
    }
  }
});

await test("CLV-401 the note box of an ended loop run shows the next run of the loop and a link to its last run", () => {
  const nextAt = "2026-11-09T10:00:00.000Z";
  const loop = {
    workflowId: runIn("completed").workflowId,
    rule: "every hour",
    state: "active",
    nextAt,
    failuresInRow: 0,
    lastRun: {
      runId: "run-2",
      state: "completed",
      outcome: null,
      endedAt: null,
    },
  } as const;
  const shown = (run: WatchRun, loops: WatchModel["loops"]) =>
    rendered(
      boxOf(
        page(run, {
          selected: detail,
          steering: steers([]),
          ...(loops === undefined ? {} : { loops }),
        }),
      )["children"],
    );
  const scheduled = { scheduled: { slot: 3 } };
  const ended = runIn("completed", scheduled);
  const next = `next run ${loopTime(nextAt)}`;
  assert.ok(
    shown(ended, [loop]).includes(
      `<p class="steer-loop">${next} · <a href="#run=run-2">last run</a></p>`,
    ),
  );
  assert.ok(
    shown(ended, [
      { ...loop, lastRun: { ...loop.lastRun, runId: "run-1" } },
    ]).includes(`<p class="steer-loop">${next}</p>`),
  );
  for (const [run, loops] of [
    [runIn("completed"), [loop]],
    [runIn("running", scheduled), [loop]],
    [ended, undefined],
    [ended, [{ ...loop, workflowId: "other" }]],
    [ended, [{ ...loop, state: "paused", nextAt: null }]],
  ] as const)
    assert.doesNotMatch(shown(run, loops), /steer-loop/);
});

await test("CLV-401 the note box sends the note and the choice of its run, shows the reply, and stays with Escape", () => {
  const calls: string[] = [];
  const steering = steers(calls, {
    note,
    now: true,
    messages: { "run-1": "Sent." },
    onClose: () => calls.push("close"),
    onNote: (text) => calls.push(`note ${text}`),
    onNow: (choice) => calls.push(`now ${String(choice.now)}`),
    onSend: (runId) => calls.push(`send ${runId}`),
  });
  const shown = page(runIn("running"), { selected: detail, steering });
  const box = boxOf(shown)["children"];
  const [form] = found(box, "form");
  const [field] = found(box, "textarea");
  const [choice] = found(box, "input");
  assert.equal(field?.["value"], note);
  assert.equal(choice?.["checked"], true);
  call(field["onInput"], { currentTarget: { value: "Keep the tests." } });
  call(choice["onChange"], { currentTarget: { checked: false } });
  call(form?.["onKeyDown"], {
    key: "Escape",
    target: { localName: "textarea" },
    preventDefault: () => undefined,
  });
  call(form?.["onSubmit"], { preventDefault: () => calls.push("prevented") });
  assert.deepEqual(calls, [
    "note Keep the tests.",
    "now false",
    "prevented",
    "send run-1",
  ]);
  const message = '<p class="steer-message" role="status">Sent.</p>';
  assert.ok(rendered(box).includes(message));
  assert.equal(rendered(shown).split(message).length, 2);
  const busy = page(runIn("running"), {
    selected: detail,
    steering: { ...steering, busy: ["run-1"] },
  });
  assert.deepEqual(controlsOf(boxOf(busy)), [[false], [false], [true]]);
});

const noteScript = `
const model = JSON.parse(process.env.WATCH_MODEL);
const posts = [];
const plain = globalThis.fetch;
globalThis.fetch = (address, options) => {
  if (options?.method === "POST") posts.push([address, JSON.parse(options.body), options.headers["x-cloving-token"].length]);
  if (options?.method === "POST" && replies[0] === "offline") {
    replies.shift();
    return Promise.reject(new Error("offline"));
  }
  return plain(address, options);
};
const field = () => app.all("textarea")[0];
const words = () => "value" in field() ? field().value : field().getAttribute("value");
const choice = () => app.all("input").find((node) => node.getAttribute("type") === "checkbox");
const typed = (text) => { field().value = text; field().dispatch("input"); };
const shown = async (hash) => { location.hash = hash; replies.push(model); listeners.hashchange(); for (let turn = 0; turn < 5; turn++) await settled(); };
const sent = async (reply) => {
  replies.push(reply, model);
  app.all("form")[0].dispatch("submit", { preventDefault: () => undefined });
  for (let turn = 0; turn < 8; turn++) await settled();
  return [words(), app.all("p").find((node) => node.getAttribute("class") === "steer-message")?.inner ?? null];
};
await shown("#run=run-1");
typed("${note}");
`;

const draftScenario = `${noteScript}
choice().checked = true;
choice().dispatch("change");
await shown("#run=run-2");
const other = words();
typed("Keep the tests.");
await shown("#run=run-1");
const kept = words();
const refused = await sent({ error: { code: "invalid-note", detail: "No." } });
const lost = await sent({ error: { code: "outcome-unknown", detail: "Lost." } });
const offline = await sent("offline");
const broken = await sent(new Response("", { status: 503 }));
const recorded = await sent({ kind: "run-noted", runId: "run-1", replayed: true });
typed("${note}");
await sent({ kind: "run-noted", runId: "run-1", delivery: "now" });
const ids = posts.map(([, body]) => body.commandId);
await shown("#run=run-2");
console.log(JSON.stringify({ posts: posts.map(([address, { commandId, ...body }, size]) => [address, body, size]), resent: [new Set(ids.slice(0, 5)).size, typeof ids[0], ids[4] === ids[5]], other, kept, refused, lost, offline, broken, recorded, second: words() }));
`;

await test("CLV-401 the page script keeps a note for each run, sends the note of the shown run, clears the field only after the service records the note, and sends an equal note again with the same command ID", () => {
  const model = {
    ...sampleModel([
      runIn("running"),
      runIn("running", { runId: "run-2", title: "Second" }),
    ]),
    cardForms: [],
  };
  const result = played(model, draftScenario);
  const late =
    "The watch tool does not answer. Send again to send the same note.";
  const post = ["actions/steer", { runId: "run-1", note, now: true }, 64];
  assert.deepEqual(result, {
    posts: [
      post,
      post,
      post,
      post,
      post,
      ["actions/steer", { runId: "run-1", note, now: false }, 64],
    ],
    resent: [1, "string", false],
    other: "",
    kept: note,
    refused: [note, "invalid-note: No."],
    lost: [note, "outcome-unknown: Lost."],
    offline: [note, late],
    broken: [note, late],
    recorded: ["", "The note is recorded."],
    second: "Keep the tests.",
  });
});

await test("CLV-401 the page script keeps the text that a person types while the page sends a note, and sends that text with a new command ID", () => {
  const result = played(
    { ...sampleModel([runIn("running")]), cardForms: [] },
    `${noteScript}
let answer;
await sent(new Promise((resolve) => { answer = resolve; }));
typed("Keep the tests.");
answer({ kind: "run-noted", runId: "run-1", delivery: "now" });
for (let turn = 0; turn < 8; turn++) await settled();
const kept = words();
const [after] = await sent({ kind: "run-noted", runId: "run-1", delivery: "now" });
const ids = posts.map(([, body]) => body.commandId);
console.log(JSON.stringify({ notes: posts.map(([, body]) => body.note), ids: new Set(ids).size, kept, after }));
`,
  );
  assert.deepEqual(result, {
    notes: [note, "Keep the tests."],
    ids: 2,
    kept: "Keep the tests.",
    after: "",
  });
});

await test("CLV-401 Steer in the action bar of the run detail opens the Transcript tab with the note box", () => {
  const model = { ...sampleModel([runIn("running")]), cardForms: [] };
  const result = played(
    model,
    `
const model = JSON.parse(process.env.WATCH_MODEL);
const focused = [];
document.querySelector = (selector) => ({ focus: () => { focused.push(selector); } });
const tab = () => app.all("button").find((node) => node.getAttribute("aria-selected") === "true")?.inner;
const button = (text) => app.all("button").find((node) => node.inner === text);
location.hash = "#run=run-1";
replies.push(model);
await load();
button("Details").dispatch("click");
await settled();
const before = tab();
button("Steer").dispatch("click");
await settled();
console.log(JSON.stringify({ before, after: tab(), focused, forms: app.all("form").length, steer: button("Steer") !== undefined }));
`,
  );
  assert.deepEqual(result, {
    before: "Details",
    after: "Transcript",
    focused: [".steer-form textarea"],
    forms: 1,
    steer: true,
  });
});

await test("CLV-401 the note box is a column beside the transcript, and it goes under the transcript in a narrow window", () => {
  assert.match(
    rule(".run-steering"),
    /display: grid; grid-template-columns: minmax\(0, 1fr\) 300px;/,
  );
  assert.match(rule(".terminal-page > .steer-box"), /flex: 0 0 300px;/);
  assert.match(rule(".steer-box :disabled"), /opacity: 0\.5;/);
});
