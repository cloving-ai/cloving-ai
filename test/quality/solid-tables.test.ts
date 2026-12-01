import assert from "node:assert/strict";
import { test } from "node:test";
import { checkArchitecture } from "../../quality/architecture.ts";
import { checkedTree } from "./sender-fixture.ts";

async function checked(
  module: { readonly file: string; readonly role: string },
  source: string,
): Promise<string> {
  return await checkedTree(
    { [module.file]: { role: module.role, source } },
    (program, policy) => {
      try {
        checkArchitecture(program, policy);
        return "accepted";
      } catch (error) {
        return String(error);
      }
    },
  );
}

const broker = { file: "src/broker/lookup.ts", role: "broker" };

await test("CLV-338 the protected check rejects a query of a Solid Objects table in a module of src/, in a string or in any part of a template", async () => {
  for (const body of [
    'return "SELECT id FROM solid_messages WHERE id = ?";',
    "return 'SELECT state FROM solid_instances';",
    "return `SELECT id FROM solid_messages`;",
    "const table = 'x'; return `SELECT ${table} FROM solid_dead_letters WHERE id = ${table}`;",
    "const id = 'x'; return `SELECT ${id} FROM runs JOIN solid_effects ON ${id}`;",
    "const id = 'x'; return `SELECT * FROM runs WHERE ${id} IN (SELECT id FROM solid_messages)`;",
  ])
    assert.match(
      await checked(broker, `export function query(): string { ${body} }`),
      /solid-objects-table:[^]*src\/broker\/lookup\.ts/,
      body,
    );
  for (const module of [
    { file: "src/storage/lookup.ts", role: "storage" },
    { file: "src/relay/lookup.ts", role: "relay" },
    { file: "src/cli/lookup.ts", role: "cli" },
    { file: "src/lookup.ts", role: "pure" },
  ])
    assert.match(
      await checked(
        module,
        'export function query(): string { return "SELECT 1 FROM solid_messages"; }',
      ),
      /solid-objects-table:/,
      module.role,
    );
});

await test("CLV-338 the protected check accepts the table prefix setting, telemetry event names and queries of Cloving's own tables in src/, and a Solid Objects table in a test", async () => {
  for (const body of [
    'return "solid_";',
    'return "solid_objects.message.completed";',
    'return "solid_objects.dead_letter.created";',
    'return "SELECT d.effect_id FROM deliveries d JOIN runs r ON r.run_id = d.run_id";',
    'return "consolidated_messages";',
  ])
    assert.equal(
      await checked(broker, `export function query(): string { ${body} }`),
      "accepted",
      body,
    );
  assert.equal(
    await checked(
      { file: "test/lookup.test.ts", role: "test" },
      'export function query(): string { return "SELECT id FROM solid_messages"; }',
    ),
    "accepted",
  );
});
