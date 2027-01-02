import { createHash } from "node:crypto";
import {
  chmod,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import {
  decodeCorpusManifest,
  decodeSolutionBundle,
  decodeTaskDefinition,
  parseJsonText,
} from "./json-decode.ts";
import type {
  CorpusManifest,
  DirectoryIdentity,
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

export async function captureDirectoryIdentity(
  dirPath: string,
): Promise<DirectoryIdentity> {
  const linkStat = await lstat(dirPath);
  if (linkStat.isSymbolicLink() || !linkStat.isDirectory()) {
    throw new Error(`invalid-root-directory:${dirPath}`);
  }
  const real = await realpath(dirPath);
  const info = await stat(real);
  if (!info.isDirectory()) {
    throw new Error(`invalid-root-directory:${dirPath}`);
  }
  return { realpath: real, dev: info.dev, ino: info.ino };
}

export async function assertDirectoryIdentity(
  dirPath: string,
  expected: DirectoryIdentity,
): Promise<void> {
  let linkStat: Awaited<ReturnType<typeof lstat>>;
  try {
    linkStat = await lstat(dirPath);
  } catch (err: unknown) {
    throw new Error(`workspace-root-swapped:missing:${dirPath}`, {
      cause: err,
    });
  }
  if (linkStat.isSymbolicLink() || !linkStat.isDirectory()) {
    throw new Error(`workspace-root-swapped:symlink:${dirPath}`);
  }
  const real = await realpath(dirPath);
  if (real !== expected.realpath) {
    throw new Error(`workspace-root-swapped:realpath:${dirPath}`);
  }
  const info = await stat(real);
  if (
    !info.isDirectory() ||
    info.dev !== expected.dev ||
    info.ino !== expected.ino
  ) {
    throw new Error(`workspace-root-swapped:inode:${dirPath}`);
  }
}

export async function restoreWorkspacePermissions(
  rootDir: string,
): Promise<void> {
  async function walk(current: string): Promise<void> {
    let linkInfo: Awaited<ReturnType<typeof lstat>>;
    try {
      linkInfo = await lstat(current);
    } catch {
      return;
    }
    if (linkInfo.isSymbolicLink()) return;
    if (linkInfo.isDirectory()) {
      await chmod(current, 0o700).catch(() => undefined);
      let names: string[];
      try {
        names = await readdir(current);
      } catch {
        return;
      }
      for (const name of names) {
        await walk(join(current, name));
      }
      return;
    }
    if (linkInfo.isFile() && linkInfo.nlink === 1) {
      await chmod(current, 0o600).catch(() => undefined);
    }
  }
  await walk(rootDir);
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
    const full = join(rootDir, rel);
    const info = await lstat(full);
    if (info.isSymbolicLink() || !info.isFile()) {
      throw new Error(`invalid-workspace-file:${rel}`);
    }
    if (info.nlink > 1) {
      throw new Error(`hardlink-not-allowed:${rel}`);
    }
    hashes[rel] = sha256Buffer(await readFile(full));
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

export interface HoldoutIsolationCheck {
  readonly ok: boolean;
  readonly reason?: string;
  readonly checkedFiles?: number;
  readonly solutionFilesChecked?: number;
}

type SolutionHashLoadResult =
  | { readonly ok: true; readonly hashes: Record<string, string> }
  | { readonly ok: false; readonly reason: string };

async function loadRequiredSolutionHashes(
  bundlePath: string,
): Promise<SolutionHashLoadResult> {
  try {
    const raw = await readFile(bundlePath, "utf8");
    const hashes = hashFileMap(
      decodeSolutionBundle(parseJsonText(raw)).solutionFiles,
    );
    if (Object.keys(hashes).length === 0) {
      return { ok: false, reason: `holdout-solution-empty:${bundlePath}` };
    }
    return { ok: true, hashes };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, reason: `holdout-solution-unreadable:${msg}` };
  }
}

function findMatchedSolutionHash(
  solHashes: Readonly<Record<string, string>>,
  wsHashes: Readonly<Record<string, string>>,
): string | null {
  const wsPathByHash = new Map<string, string>();
  for (const [wsPath, wsHash] of Object.entries(wsHashes)) {
    wsPathByHash.set(wsHash, wsPath);
  }
  for (const [solPath, solHash] of Object.entries(solHashes)) {
    const matchedWsPath = wsPathByHash.get(solHash);
    if (matchedWsPath !== undefined) {
      return `holdout-solution-hash-present-in-base-workspace:${solPath}->${matchedWsPath}`;
    }
  }
  return null;
}

export async function verifyHoldoutIsolation(options: {
  readonly workDir: string;
  readonly holdoutSolutionsDir: string;
  readonly taskId: string;
}): Promise<HoldoutIsolationCheck> {
  const realWork = await realpath(options.workDir);
  let realHoldout: string;
  try {
    realHoldout = await realpath(options.holdoutSolutionsDir);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, reason: `holdout-solutions-dir-unreadable:${msg}` };
  }
  const relCheck = relative(realHoldout, realWork);
  if (
    relCheck === "" ||
    (!relCheck.startsWith("..") && !relCheck.startsWith(sep))
  ) {
    return { ok: false, reason: "workspace-inside-holdout-solutions" };
  }
  const wsFiles = await listWorkspaceFiles(options.workDir);
  for (const file of wsFiles) {
    if (file.includes("holdout-solutions")) {
      return { ok: false, reason: `holdout-path-leaked:${file}` };
    }
  }
  const bundlePath = resolve(realHoldout, `${options.taskId}.json`);
  const loaded = await loadRequiredSolutionHashes(bundlePath);
  if (!loaded.ok) {
    return { ok: false, reason: loaded.reason, checkedFiles: wsFiles.length };
  }
  const wsHashes = await hashWorkspace(options.workDir);
  const hashCollision = findMatchedSolutionHash(loaded.hashes, wsHashes);
  if (hashCollision !== null) {
    return { ok: false, reason: hashCollision, checkedFiles: wsFiles.length };
  }
  return {
    ok: true,
    checkedFiles: wsFiles.length,
    solutionFilesChecked: Object.keys(loaded.hashes).length,
  };
}
