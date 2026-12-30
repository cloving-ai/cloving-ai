import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, extname, join, relative, sep } from "node:path";
import {
  decodeCorpusManifest,
  decodeSolutionBundle,
  decodeTaskDefinition,
  parseJsonText,
} from "./json-decode.ts";
import type {
  CorpusManifest,
  ManifestTaskEntry,
  TaskDefinition,
} from "./types.ts";

const IGNORED_DIRS = new Set([
  "__pycache__",
  ".pytest_cache",
  "node_modules",
  ".git",
]);
const IGNORED_EXTS = new Set([".pyc", ".pyo"]);

export function sha256Buffer(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

export function sha256String(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export async function listWorkspaceFiles(rootDir: string): Promise<string[]> {
  const results: string[] = [];
  async function walk(current: string): Promise<void> {
    const entries = await readdir(current, { withFileTypes: true });
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      if (entry.isDirectory() && !IGNORED_DIRS.has(entry.name)) {
        await walk(join(current, entry.name));
        continue;
      }
      if (!entry.isFile() || IGNORED_EXTS.has(extname(entry.name))) continue;
      const full = join(current, entry.name);
      results.push(relative(rootDir, full).split(sep).join("/"));
    }
  }
  await walk(rootDir);
  return results;
}

export async function hashWorkspace(
  rootDir: string,
): Promise<Record<string, string>> {
  const files = await listWorkspaceFiles(rootDir);
  const hashes: Record<string, string> = {};
  for (const rel of files) {
    hashes[rel] = sha256Buffer(await readFile(join(rootDir, rel)));
  }
  return hashes;
}

export function hashFileMap(
  files: Readonly<Record<string, string>>,
): Record<string, string> {
  const hashes: Record<string, string> = {};
  for (const key of Object.keys(files).sort()) {
    const content = files[key];
    if (content !== undefined) hashes[key] = sha256String(content);
  }
  return hashes;
}

export async function materializeFiles(
  targetDir: string,
  files: Readonly<Record<string, string>>,
): Promise<void> {
  for (const rel of Object.keys(files).sort()) {
    const content = files[rel];
    if (content === undefined) continue;
    const dest = join(targetDir, rel);
    await mkdir(dirname(dest), { recursive: true });
    await writeFile(dest, content, "utf8");
  }
}

export async function copyHashedWorkspace(
  sourceDir: string,
  target: { readonly dir: string; readonly files: readonly string[] },
): Promise<void> {
  for (const rel of target.files) {
    const dest = join(target.dir, rel);
    await mkdir(dirname(dest), { recursive: true });
    await writeFile(dest, await readFile(join(sourceDir, rel)));
  }
}

export async function loadCorpusManifest(
  benchRoot: string,
): Promise<CorpusManifest> {
  const raw = await readFile(join(benchRoot, "manifest.json"), "utf8");
  return decodeCorpusManifest(parseJsonText(raw));
}

export async function loadTaskDefinition(
  benchRoot: string,
  entry: ManifestTaskEntry,
): Promise<{ readonly raw: string; readonly task: TaskDefinition }> {
  const taskPath = join(benchRoot, entry.corpusDir, "task.json");
  const raw = await readFile(taskPath, "utf8");
  const actualSha = sha256String(raw);
  if (!entry.taskJsonSha256 || actualSha !== entry.taskJsonSha256) {
    throw new Error(
      `task-json-sha256-mismatch:${entry.id}:expected=${entry.taskJsonSha256 || "missing"}:actual=${actualSha}`,
    );
  }
  return { raw, task: decodeTaskDefinition(parseJsonText(raw)) };
}

export function solutionBundlePath(
  benchRoot: string,
  entry: Pick<ManifestTaskEntry, "id" | "split">,
): string {
  if (entry.split === "holdout") {
    return join(benchRoot, "holdout-solutions", `${entry.id}.json`);
  }
  return join(benchRoot, "solutions", "dev", `${entry.id}.json`);
}

export async function loadSolutionFiles(
  benchRoot: string,
  entry: Pick<ManifestTaskEntry, "id" | "split">,
): Promise<Readonly<Record<string, string>>> {
  const raw = await readFile(solutionBundlePath(benchRoot, entry), "utf8");
  return decodeSolutionBundle(parseJsonText(raw)).solutionFiles;
}
