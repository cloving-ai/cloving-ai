import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { extname, join } from "node:path";

export interface FileInventory {
  readonly sources: readonly string[];
  readonly metadata: readonly string[];
  readonly generated: readonly string[];
}

const sourceExtensions = new Set([
  ".ts",
  ".mts",
  ".cts",
  ".tsx",
  ".js",
  ".mjs",
  ".cjs",
  ".jsx",
]);
const metadataNames = new Set([
  ".gitignore",
  ".npmrc",
  ".prettierignore",
  "LICENSE",
  ".github/dependabot.yml",
  ".github/workflows/ci.yml",
  ".github/workflows/codeql.yml",
  ".github/workflows/oracle-guard.yml",
  ".github/workflows/scorecard.yml",
  "assets/watch-fonts/barlow-latin-400-normal.woff2",
  "assets/watch-fonts/barlow-latin-500-normal.woff2",
  "assets/watch-fonts/barlow-latin-600-normal.woff2",
  "assets/watch-fonts/barlow-latin-700-normal.woff2",
  "assets/watch-fonts/barlow-semi-condensed-latin-700-normal.woff2",
  "assets/watch-fonts/fira-code-latin-400-normal.woff2",
  "assets/watch-fonts/fira-code-latin-500-normal.woff2",
  "assets/watch-fonts/heebo-latin-500-normal.woff2",
  "assets/watch-fonts/heebo-latin-700-normal.woff2",
  "assets/watch-fonts/heebo-latin-800-normal.woff2",
  "assets/watch-fonts/pixelify-sans-latin-400-normal.woff2",
  "assets/watch-fonts/pixelify-sans-latin-500-normal.woff2",
  "assets/watch-fonts/pixelify-sans-latin-600-normal.woff2",
  "assets/watch-fonts/pixelify-sans-latin-700-normal.woff2",
  "assets/watch-fonts/silkscreen-latin-700-normal.woff2",
  "assets/watch-fonts/space-grotesk-latin-400-normal.woff2",
  "assets/watch-fonts/space-grotesk-latin-500-normal.woff2",
  "assets/watch-fonts/space-grotesk-latin-600-normal.woff2",
  "assets/watch-fonts/space-grotesk-latin-700-normal.woff2",
  "themes/workshop/assets/bench.svg",
  "themes/workshop/assets/bricks.svg",
  "themes/workshop/assets/pennants.svg",
  "themes/workshop/assets/shoe.svg",
  "themes/workshop/assets/tiles.svg",
  "themes/workshop/assets/worker.svg",
]);

async function discover(directory: string, prefix = ""): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(prefix, entry.name);
    if (entry.isSymbolicLink()) throw new Error(`inventory-symlink: ${path}`);
    if (path === ".git") continue;
    if (entry.isDirectory() && path === "node_modules") continue;
    if (entry.isDirectory()) {
      files.push(...(await discover(join(directory, entry.name), path)));
      continue;
    }
    if (!entry.isFile())
      throw new Error(`unsupported-inventory-entry: ${path}`);
    files.push(path);
  }
  return files.sort();
}

async function checkGeneratedDigest(
  directory: string,
  output: { readonly file: string; readonly expected: string },
): Promise<void> {
  const digest = createHash("sha256")
    .update(await readFile(join(directory, output.file)))
    .digest("hex");
  if (digest !== output.expected)
    throw new Error(`generated-digest-mismatch: ${output.file}`);
}

export async function inspectInventory(
  directory: string,
  generated: Readonly<Record<string, string>>,
): Promise<FileInventory> {
  const sources: string[] = [];
  const metadata: string[] = [];
  const outputs: string[] = [];
  for (const file of await discover(directory)) {
    const expected = generated[file];
    if (expected !== undefined) {
      await checkGeneratedDigest(directory, { file, expected });
      outputs.push(file);
      continue;
    }
    if (sourceExtensions.has(extname(file))) {
      sources.push(file);
      continue;
    }
    if ([".json", ".md"].includes(extname(file)) || metadataNames.has(file)) {
      metadata.push(file);
      continue;
    }
    throw new Error(`unsupported-inventory-file: ${file}`);
  }
  for (const file of Object.keys(generated)) {
    if (!outputs.includes(file))
      throw new Error(`missing-generated-output: ${file}`);
  }
  if (sources.length === 0) throw new Error("empty-source-inventory");
  return { sources, metadata, generated: outputs };
}
