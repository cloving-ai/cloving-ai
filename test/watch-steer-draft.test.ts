import assert from "node:assert/strict";
import { test } from "node:test";
import { played } from "./watch-browser.ts";
import { floorModel, floorRun } from "./watch-floor-fixture.ts";
import { runIn } from "./watch-run-page-fixture.ts";
import { sampleModel } from "./watch-sample.ts";

const note = "Change only src/cli.ts.";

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

await test("CLV-401 Esc in the Steer form of a card keeps the unsent note of the note box and its command ID", () => {
  const run = floorRun("run-1", {
    operation: "claude-turn",
    minutes: 5,
    workflowId: "develop-issue",
  });
  const result = played(
    { ...floorModel([run]), cardForms: [] },
    `${noteScript}
await sent("offline");
await shown("#workflow=develop-issue");
app.all("button").find((node) => node.inner === "Steer").dispatch("click");
await settled();
const card = words();
app.all("form")[0].dispatch("keydown", { key: "Escape", preventDefault: () => undefined });
await settled();
const closed = app.all("form").length;
await shown("#run=run-1");
const kept = words();
await sent({ kind: "run-noted", runId: "run-1", replayed: true });
const ids = posts.map(([, body]) => body.commandId);
console.log(JSON.stringify({ card, closed, kept, notes: posts.map(([, body]) => body.note), ids: new Set(ids).size }));
`,
  );
  assert.deepEqual(result, {
    card: note,
    closed: 0,
    kept: note,
    notes: [note, note],
    ids: 1,
  });
});

const fieldsScenario = `${noteScript}
const fields = () => [words(), field().getAttribute("readOnly"), choice().getAttribute("disabled")];
let answer;
let fresh;
const before = fields();
await sent(new Promise((resolve) => { answer = resolve; }));
const during = fields();
replies.splice(0, replies.length, new Promise((resolve) => { fresh = resolve; }));
answer(steerReply);
for (let turn = 0; turn < 8; turn++) await settled();
const answered = [requests.at(-1), ...fields()];
fresh(model);
for (let turn = 0; turn < 8; turn++) await settled();
console.log(JSON.stringify({ before, during, answered, after: fields() }));
`;

await test("CLV-401 the note box takes no change while the page sends a note, and it opens again when the reply arrives, before new run data arrives", () => {
  const model = { ...sampleModel([runIn("running")]), cardForms: [] };
  for (const [reply, left] of [
    [{ kind: "run-noted", runId: "run-1", delivery: "now" }, ""],
    [{ error: { code: "note-limit", detail: "No." } }, note],
  ] as const) {
    const result = played(
      model,
      `const steerReply = ${JSON.stringify(reply)};${fieldsScenario}`,
    );
    assert.deepEqual(result, {
      before: [note, null, null],
      during: [note, "true", "true"],
      answered: ["data.json", left, null, null],
      after: [left, null, null],
    });
  }
});
