import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { doctorCodes } from "../src/doctor-report.ts";
import { record } from "../src/protocol.ts";
import type { TemplateScript } from "../tools/template-files.ts";
import { packedDevelopTurn } from "./packed-develop-template-turn.ts";
import { packedDevelopFlow } from "./packed-develop-template-flow.ts";

export const packedTemplateSources = [
  "templates/develop/develop.test.ts",
  "templates/develop/develop.ts",
  "templates/develop/develop/accept.ts",
  "templates/develop/develop/conflict.ts",
  "templates/develop/develop/decision-tests.ts",
  "templates/develop/develop/decision.ts",
  "templates/develop/develop/demo-tests.ts",
  "templates/develop/develop/demo.ts",
  "templates/develop/develop/feed-page-tests.ts",
  "templates/develop/develop/feed-read.ts",
  "templates/develop/develop/feed-results.ts",
  "templates/develop/develop/feed-selection.test.ts",
  "templates/develop/develop/feed-selection.ts",
  "templates/develop/develop/feed-tests.ts",
  "templates/develop/develop/flow-tests.ts",
  "templates/develop/develop/interruption-tests.ts",
  "templates/develop/develop/lessons-tests.ts",
  "templates/develop/develop/lessons.ts",
  "templates/develop/develop/local.ts",
  "templates/develop/develop/next-ticket.mts",
  "templates/develop/develop/option-tests.ts",
  "templates/develop/develop/panel-tests.ts",
  "templates/develop/develop/panel.ts",
  "templates/develop/develop/partial-choice.ts",
  "templates/develop/develop/partial.ts",
  "templates/develop/develop/pull.ts",
  "templates/develop/develop/queue-partial.ts",
  "templates/develop/develop/ready-tickets.mts",
  "templates/develop/develop/recovery-option-tests.ts",
  "templates/develop/develop/recovery-scenarios.ts",
  "templates/develop/develop/recovery-tests.ts",
  "templates/develop/develop/recovery.ts",
  "templates/develop/develop/red-green.ts",
  "templates/develop/develop/refusal-tests.ts",
  "templates/develop/develop/report.ts",
  "templates/develop/develop/round.ts",
  "templates/develop/develop/scenarios.ts",
  "templates/develop/develop/ticket-queue.mts",
  "templates/develop/develop/turn.ts",
  "templates/develop/develop/usebeads-close.ts",
  "templates/develop/develop/usebeads-deliver.ts",
  "templates/develop/develop/usebeads-feed.ts",
  "templates/develop/develop/usebeads.ts",
];

export interface TemplateOption {
  readonly id: string;
  readonly label: string;
  readonly summary: string;
  readonly change: string;
  readonly requires: Readonly<Record<string, readonly string[]>>;
  readonly needs: readonly string[];
}

export interface TemplatePoint {
  readonly id: string;
  readonly question: string;
  readonly options: readonly TemplateOption[];
}

export interface TemplateManifest {
  readonly version: 1;
  readonly name: string;
  readonly summary: string;
  readonly points: readonly TemplatePoint[];
  readonly scripts: readonly TemplateScript[];
}

function text(value: unknown): string {
  assert.equal(typeof value, "string");
  assert.ok(typeof value === "string" && value.trim().length > 0);
  return value;
}

function strings(value: unknown): string[] {
  assert.ok(Array.isArray(value));
  const result = value.map(text);
  assert.equal(new Set(result).size, result.length);
  return result;
}

function option(value: unknown): TemplateOption {
  const fields = record(value);
  assert.ok(fields);
  assert.deepEqual(Object.keys(fields).sort(), [
    "change",
    "id",
    "label",
    "needs",
    "requires",
    "summary",
  ]);
  const requires = record(fields["requires"]);
  assert.ok(requires);
  return {
    id: text(fields["id"]),
    label: text(fields["label"]),
    summary: text(fields["summary"]),
    change: text(fields["change"]),
    requires: Object.fromEntries(
      Object.entries(requires).map(([point, choices]) => [
        point,
        strings(choices),
      ]),
    ),
    needs: strings(fields["needs"]),
  };
}

function scripts(value: unknown): readonly TemplateScript[] {
  if (value === undefined) return [];
  assert.ok(Array.isArray(value));
  return value.map((item) => {
    const fields = record(item);
    assert.ok(fields);
    assert.deepEqual(Object.keys(fields).sort(), ["file", "setting"]);
    return { file: text(fields["file"]), setting: text(fields["setting"]) };
  });
}

function point(value: unknown): TemplatePoint {
  const fields = record(value);
  assert.ok(fields);
  assert.deepEqual(Object.keys(fields).sort(), ["id", "options", "question"]);
  const options: unknown = fields["options"];
  assert.ok(Array.isArray(options) && options.length > 0);
  const parsed = options.map(option);
  assert.equal(new Set(parsed.map((choice) => choice.id)).size, parsed.length);
  return {
    id: text(fields["id"]),
    question: text(fields["question"]),
    options: parsed,
  };
}

export function manifest(value: unknown): TemplateManifest {
  const fields = record(value);
  assert.ok(fields);
  assert.deepEqual(
    Object.keys(fields)
      .filter((key) => key !== "scripts")
      .sort(),
    ["name", "points", "summary", "version"],
  );
  assert.equal(fields["version"], 1);
  const points: unknown = fields["points"];
  assert.ok(Array.isArray(points) && points.length > 0);
  const parsed = points.map(point);
  assert.equal(new Set(parsed.map((item) => item.id)).size, parsed.length);
  const result = {
    version: 1 as const,
    name: text(fields["name"]),
    summary: text(fields["summary"]),
    points: parsed,
    scripts: scripts(fields["scripts"]),
  };
  references(result);
  return result;
}

function references(document: TemplateManifest): void {
  const known = new Map(
    document.points.map((item) => [
      item.id,
      item.options.map((choice) => choice.id),
    ]),
  );
  for (const item of document.points) {
    for (const choice of item.options) {
      assert.ok(
        choice.needs.every((code) =>
          doctorCodes.some((known) => known === code),
        ),
      );
      for (const [required, alternatives] of Object.entries(choice.requires)) {
        assert.notEqual(required, item.id);
        assert.ok(alternatives.length > 0);
        assert.ok(
          alternatives.every((id) => known.get(required)?.includes(id)),
        );
      }
    }
  }
}

export async function developManifest(): Promise<TemplateManifest> {
  const document: unknown = JSON.parse(
    await readFile(
      new URL("../templates/develop/template.json", import.meta.url),
      "utf8",
    ),
  );
  return manifest(document);
}

export async function packedDevelopTemplate(
  packageRoot: string,
): Promise<void> {
  const document: unknown = JSON.parse(
    await readFile(
      join(packageRoot, "templates/develop/template.json"),
      "utf8",
    ),
  );
  assert.deepEqual(manifest(document), await developManifest());
  assert.match(
    await readFile(join(packageRoot, "templates/develop/README.md"), "utf8"),
    /default workflow/,
  );
  await packedDevelopTurn(packageRoot);
  await packedDevelopFlow(packageRoot);
}

export function configurationErrors(
  document: TemplateManifest,
  selected: Readonly<Record<string, string>>,
): string[] {
  const errors: string[] = [];
  for (const item of document.points) {
    const choice = item.options.find(
      (choice) => choice.id === selected[item.id],
    );
    assert.ok(choice, `Unknown or missing choice for ${item.id}`);
    for (const [required, alternatives] of Object.entries(choice.requires)) {
      if (!alternatives.some((id) => id === selected[required]))
        errors.push(
          `${item.id}.${choice.id} requires ${required}: ${alternatives.join(" or ")}`,
        );
    }
  }
  return errors;
}

export { automatic, reviewed } from "./develop-template-options-fixture.ts";
