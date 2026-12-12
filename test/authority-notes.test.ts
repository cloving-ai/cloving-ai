import assert from "node:assert/strict";
import { test } from "node:test";
import {
  isNoteAuthor,
  isNoteId,
  isNoteText,
  noteAuthor,
  noteAuthorLimit,
  noteLimit,
  noteText,
} from "../src/authority/notes.ts";
import { parseCommand } from "../src/authority/commands.ts";
import {
  admission,
  applied,
  rejection,
  started,
} from "./effect-pure-fixture.ts";

await test("CLV-326 a note has 1 to 4000 characters after trimming, counted as code points", () => {
  assert.equal(noteLimit, 4000);
  assert.equal(noteText("  Merge first.\n"), "Merge first.");
  assert.equal(noteText(" \t\n "), undefined);
  assert.equal(noteText(7), undefined);
  assert.equal(noteText("\u{1F600}".repeat(4000)), "\u{1F600}".repeat(4000));
  assert.equal(noteText("x".repeat(4001)), undefined);
  assert.equal(isNoteText("Merge first."), true);
  assert.equal(isNoteText(" Merge first."), false);
  assert.equal(isNoteId(`note-${"0".repeat(32)}`), true);
  assert.equal(isNoteId("note-1"), false);
  assert.equal(isNoteId(1), false);
});

await test("CLV-326 an admission carries a note only as a continuation, and note-run takes only the source continue or, since CLV-327, steer", () => {
  const admission = {
    kind: "admit-run",
    commandId: "c-1",
    runId: "run-2",
    workflow: "sha256:pin",
    note: "Merge first.",
  };
  const continued = {
    ...admission,
    continuedFrom: "run-1",
    reuseBefore: 3,
    continueRequest: `sha256:${"a".repeat(64)}`,
  };
  assert.equal(parseCommand(admission), null);
  assert.equal(parseCommand(continued)?.note, "Merge first.");
  assert.equal(parseCommand({ ...continued, note: " Merge first." }), null);
  const noted = {
    kind: "note-run",
    commandId: `note-${"0".repeat(32)}`,
    runId: "run-2",
    noteId: `note-${"0".repeat(32)}`,
    note: "Merge first.",
    source: "continue",
  };
  assert.equal(parseCommand(noted)?.kind, "note-run");
  assert.equal(parseCommand({ ...noted, source: "steer" })?.kind, "note-run");
  assert.equal(parseCommand({ ...noted, source: "other" }), null);
});

await test("CLV-401 a note author is 1 to 64 characters of plain text on one line after trimming", () => {
  assert.equal(noteAuthorLimit, 64);
  assert.equal(noteAuthor("  planner "), "planner");
  assert.equal(noteAuthor("Release agent 2"), "Release agent 2");
  assert.equal(noteAuthor("\u{1F600}".repeat(64)), "\u{1F600}".repeat(64));
  for (const refused of [
    "",
    "  ",
    7,
    null,
    undefined,
    "x".repeat(65),
    "plan\nner",
    "plan\tner",
    "plan\u001b[31mner",
    "plan\u2028ner",
    "plan\u202ener",
  ])
    assert.equal(noteAuthor(refused), undefined, JSON.stringify(refused));
  assert.equal(isNoteAuthor("planner"), true);
  assert.equal(isNoteAuthor(" planner"), false);
});

await test("CLV-401 note-run takes an optional from, records it on run.noted, and refuses a from that is not plain text", () => {
  const noteId = `note-${"2".repeat(32)}`;
  const noted = {
    kind: "note-run",
    commandId: noteId,
    runId: "run-1",
    noteId,
    note: "Change only src/cli.ts.",
    source: "steer",
  };
  assert.equal(parseCommand({ ...noted, from: "planner" })?.from, "planner");
  assert.equal(Object.hasOwn(parseCommand(noted) ?? {}, "from"), false);
  for (const from of ["", " planner", "plan\nner", "x".repeat(65), 7])
    assert.equal(parseCommand({ ...noted, from }), null, JSON.stringify(from));
  const payload = (command: Readonly<Record<string, unknown>>) =>
    applied([admission, started, command]).last.events[0]?.payload;
  assert.deepEqual(payload({ ...noted, from: "planner" }), {
    ...payload(noted),
    from: "planner",
  });
});

await test("CLV-327 the authority refuses a note for an ended or dropped run at the commit of the note", () => {
  const noteId = `note-${"1".repeat(32)}`;
  const note = {
    kind: "note-run",
    commandId: noteId,
    runId: "run-1",
    noteId,
    note: "Change only src/cli.ts.",
    source: "steer",
  };
  const ended = (kind: string) =>
    applied([
      admission,
      started,
      { kind, commandId: `c-${kind}`, runId: "run-1", expectedRevision: 2 },
    ]).state;
  assert.equal(
    applied([admission, started, note]).state.commands[noteId]?.sequence,
    3,
  );
  assert.equal(rejection(ended("complete-run"), note), "run-not-active");
  assert.equal(rejection(ended("fail-run"), note), "run-not-active");
  assert.equal(rejection(ended("cancel-run"), note), "run-cancelled");
});
