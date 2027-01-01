import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";

const script = resolve(import.meta.dirname, "../../tools/oracle-guard.ts");
const adr = "docs/adr/0001-contract-first-verification.md";
const contract = "src/usebeads/response-contract.ts";
const property = "test/usebeads-response-contract.property.test.ts";
const schema = "src/project-config.schema.json";
const guard = "tools/oracle-guard.ts";
const list = "quality/oracle-guard.json";

const baseFiles: Readonly<Record<string, string>> = {
  [list]: JSON.stringify({
    paths: [adr, contract, property, schema, guard, list],
  }),
  [adr]: "# ADR\n\nEditing this ADR.\n",
  [contract]:
    "export const token = z.int().min(0);\nexport const name = z.string().regex(/x/);\n",
  [property]:
    "await fc.assert(\n  fc.property(fc.string(), () => true),\n  { numRuns: 200 },\n);\n",
  [guard]: "process.exitCode = 0;\n",
  [schema]:
    '{ "required": ["version", "checks"], "properties": { "a": { "minLength": 1 }, "port": { "anyOf": [{ "maximum": 65535 }, { "type": "string" }] } }}\n',
  "README.md": "hello\n",
};

type Change = (directory: string) => Promise<void>;

function git(directory: string, args: readonly string[]): string {
  return spawnSync(
    "git",
    ["-c", "commit.gpgsign=false", "-C", directory, ...args],
    {
      encoding: "utf8",
    },
  ).stdout.trim();
}

async function scenario(
  change: Change,
): Promise<{ status: number | null; output: string }> {
  const directory = await mkdtemp(join(tmpdir(), "cloving-oracle-guard-"));
  try {
    git(directory, ["init", "-q"]);
    git(directory, ["config", "user.email", "test@example.com"]);
    git(directory, ["config", "user.name", "Test"]);
    for (const [path, text] of Object.entries(baseFiles)) {
      await mkdir(dirname(join(directory, path)), { recursive: true });
      await writeFile(join(directory, path), text);
    }
    git(directory, ["add", "."]);
    git(directory, ["commit", "-q", "-m", "base"]);
    const base = git(directory, ["rev-parse", "HEAD"]);
    await change(directory);
    git(directory, ["add", "-A"]);
    git(directory, ["commit", "-q", "-m", "change", "--allow-empty"]);
    const result = spawnSync(process.execPath, [script, base, "HEAD"], {
      cwd: directory,
      encoding: "utf8",
    });
    return { status: result.status, output: result.stdout + result.stderr };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function edit(target: {
  readonly path: string;
  readonly change: (text: string) => string;
}): Change {
  return async (directory) => {
    const file = join(directory, target.path);
    await writeFile(file, target.change(await readFile(file, "utf8")));
  };
}

function withPath(text: string, path: string): string {
  const value: unknown = JSON.parse(text);
  if (!value || typeof value !== "object" || !("paths" in value))
    throw new Error("invalid-list");
  const paths: unknown = value.paths;
  if (!Array.isArray(paths)) throw new Error("invalid-list");
  return JSON.stringify({ paths: [...paths.map(String), path] });
}

const passes: readonly (readonly [string, Change])[] = [
  [
    "unrelated changes",
    edit({ path: "README.md", change: (t) => t + "world\n" }),
  ],
  [
    "added ADR lines",
    edit({ path: adr, change: (t) => t + "More context.\n" }),
  ],
  [
    "added constraints",
    edit({
      path: contract,
      change: (t) => t + "export const big = z.int().max(9);\n",
    }),
  ],
  [
    "added property runs",
    edit({ path: property, change: (t) => t.replace("200", "500") }),
  ],
  [
    "a tightened bound",
    edit({
      path: schema,
      change: (t) => t.replace('"minLength": 1', '"minLength": 2'),
    }),
  ],
  [
    "a new bound below existing bounds",
    edit({
      path: schema,
      change: (t) =>
        t.replace(
          '"a": { "minLength": 1 }',
          '"a": { "minLength": 1 }, "b": { "minLength": 0 }',
        ),
    }),
  ],
  [
    "a new contract bound below existing bounds",
    edit({
      path: contract,
      change: (t) => t + "export const other = z.int().min(-5);\n",
    }),
  ],
  [
    "reordered schema alternatives",
    edit({
      path: schema,
      change: (t) =>
        t.replace(
          '[{ "maximum": 65535 }, { "type": "string" }]',
          '[{ "type": "string" }, { "maximum": 65535 }]',
        ),
    }),
  ],
  [
    "added guarded path",
    edit({ path: list, change: (t) => withPath(t, "README.md") }),
  ],
];

for (const [name, change] of passes)
  await test(`oracle-guard passes ${name}`, async () => {
    const result = await scenario(change);
    assert.equal(result.status, 0, result.output);
  });

const failures: readonly (readonly [string, Change])[] = [
  ["a deleted ADR line", edit({ path: adr, change: () => "# ADR\n" })],
  ["a deleted ADR", (d) => rm(join(d, adr))],
  [
    "a renamed contract",
    (d) => {
      git(d, ["mv", contract, "src/usebeads/renamed.ts"]);
      return Promise.resolve();
    },
  ],
  [
    "a removed guarded path",
    edit({
      path: list,
      change: () => JSON.stringify({ paths: [adr, contract, schema, list] }),
    }),
  ],
  [
    "a removed fc.assert",
    edit({
      path: property,
      change: (t) => t.replace("await fc.assert(", "await run("),
    }),
  ],
  [
    "reduced numRuns",
    edit({ path: property, change: (t) => t.replace("200", "20") }),
  ],
  [
    "an added skip",
    edit({
      path: property,
      change: (t) => t + "test.skip('later', () => {});\n",
    }),
  ],
  [
    "a removed constraint",
    edit({ path: contract, change: (t) => t.replace(".min(0)", "") }),
  ],
  [
    "a lowered bound",
    edit({
      path: schema,
      change: (t) => t.replace('"minLength": 1', '"minLength": 0'),
    }),
  ],
  [
    "a lowered contract bound alongside a new bound",
    edit({
      path: contract,
      change: (t) =>
        t.replace("z.int().min(0)", "z.int().min(-5)") +
        "export const other = z.int().min(10);\n",
    }),
  ],
  [
    "a raised bound in reordered schema alternatives",
    edit({
      path: schema,
      change: (t) =>
        t.replace(
          '[{ "maximum": 65535 }, { "type": "string" }]',
          '[{ "type": "string" }, { "maximum": 65536 }]',
        ),
    }),
  ],
  [
    "an added line in the guard script",
    edit({ path: guard, change: (t) => "process.exit(0);\n" + t }),
  ],
  [
    "a removed required field",
    edit({ path: schema, change: (t) => t.replace('"version", ', "") }),
  ],
];

for (const [name, change] of failures)
  await test(`oracle-guard fails ${name}`, async () => {
    const result = await scenario(change);
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /explicit decision by a maintainer/);
  });
