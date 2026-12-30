import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { runTestCommand } from "./evaluator.ts";
import { isRecord } from "./json-decode.ts";
import type {
  DirectoryIdentity,
  SandboxState,
  StrategyStats,
} from "./types.ts";
import {
  assertDirectoryIdentity,
  listWorkspaceFiles,
} from "./workspace-bundle.ts";
export { getToolDefinitions, type ToolDefinition } from "./worker-tools.ts";

const INVALID_EDIT_ERRORS = new Set([
  "invalid-worker-edit",
  "invalid-worker-edits",
  "invalid-worker-write",
  "invalid-worker-path",
  "outside-worker-edit-scope",
  "forbidden-git-path",
  "hardlink-not-allowed",
  "worker-edit-alias",
]);

function isEnoent(err: unknown): boolean {
  return err instanceof Error && "code" in err && err.code === "ENOENT";
}

async function verifyNoSymlinkEscape(
  target: string,
  root: string,
): Promise<void> {
  let current = root;
  let lastExisting = root;
  for (const seg of relative(root, target).split(sep).filter(Boolean)) {
    current = join(current, seg);
    try {
      if ((await lstat(current)).isSymbolicLink()) {
        throw new Error("worker-edit-alias");
      }
      lastExisting = current;
    } catch (err: unknown) {
      if (isEnoent(err)) break;
      throw err;
    }
  }
  if (
    lastExisting !== root &&
    (await realpath(lastExisting)) !== lastExisting
  ) {
    throw new Error("worker-edit-alias");
  }
}

const NOFOLLOW_READ_FLAGS =
  constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
const NOFOLLOW_WRITE_FLAGS =
  constants.O_WRONLY |
  constants.O_CREAT |
  constants.O_NOFOLLOW |
  constants.O_NONBLOCK;

async function readFileNoFollow(absPath: string): Promise<string> {
  const handle = await open(absPath, NOFOLLOW_READ_FLAGS);
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new Error("worker-edit-alias");
    if (info.nlink > 1) throw new Error("hardlink-not-allowed");
    return await handle.readFile("utf8");
  } finally {
    await handle.close();
  }
}

async function assertSafeBeforeWrite(absPath: string): Promise<void> {
  let preInfo: Awaited<ReturnType<typeof lstat>>;
  try {
    preInfo = await lstat(absPath);
  } catch (err: unknown) {
    if (isEnoent(err)) return;
    throw err;
  }
  if (preInfo.isSymbolicLink() || !preInfo.isFile()) {
    throw new Error("worker-edit-alias");
  }
  if (preInfo.nlink > 1) throw new Error("hardlink-not-allowed");
}

async function writeFileNoFollow(
  absPath: string,
  content: string,
): Promise<void> {
  await assertSafeBeforeWrite(absPath);
  const handle = await open(absPath, NOFOLLOW_WRITE_FLAGS, 0o644);
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new Error("worker-edit-alias");
    if (info.nlink > 1) throw new Error("hardlink-not-allowed");
    await handle.truncate(0);
    await handle.writeFile(content, "utf8");
  } finally {
    await handle.close();
  }
}

export async function resolveWorkspacePath(
  workspaceDir: string,
  relPath: unknown,
): Promise<{ readonly absPath: string; readonly relPath: string }> {
  if (
    typeof relPath !== "string" ||
    relPath.length === 0 ||
    relPath.includes("\0")
  ) {
    throw new Error("invalid-worker-path");
  }
  const root = await realpath(workspaceDir);
  const target = resolve(root, relPath);
  const rel = relative(root, target);
  if (
    rel === "" ||
    rel.startsWith("..") ||
    rel.includes(`..${sep}`) ||
    target === root
  ) {
    throw new Error("outside-worker-edit-scope");
  }
  const normalizedSegments = rel.split(sep).filter(Boolean);
  if (normalizedSegments.includes(".git")) {
    throw new Error("forbidden-git-path");
  }
  await verifyNoSymlinkEscape(target, root);
  return { absPath: target, relPath: normalizedSegments.join("/") };
}

function parseEditFields(edit: unknown): {
  readonly original: string;
  readonly replacement: string;
  readonly replaceAll: boolean;
} {
  if (!isRecord(edit)) throw new Error("invalid-worker-edit");
  const original = edit["old_string"];
  const replacement = edit["new_string"];
  const replaceAll = edit["replace_all"];
  if (
    typeof original !== "string" ||
    original.length === 0 ||
    typeof replacement !== "string"
  ) {
    throw new Error("invalid-worker-edit");
  }
  if (replaceAll !== undefined && typeof replaceAll !== "boolean") {
    throw new Error("invalid-worker-edit");
  }
  return { original, replacement, replaceAll: Boolean(replaceAll) };
}

export function applyClovingEdit(source: string, edit: unknown): string {
  const { original, replacement, replaceAll } = parseEditFields(edit);
  const index = source.indexOf(original);
  if (
    index < 0 ||
    (!replaceAll && source.indexOf(original, index + original.length) >= 0)
  ) {
    throw new Error("ambiguous-worker-edit");
  }
  if (replaceAll) return source.split(original).join(replacement);
  return (
    source.slice(0, index) + replacement + source.slice(index + original.length)
  );
}

export interface ExecuteToolOptions {
  readonly name: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly workspaceDir: string;
  readonly testCommand: string;
  readonly stats: StrategyStats;
  readonly isolatedHomeDir?: string | null;
  readonly workDirIdentity?: DirectoryIdentity | null;
  readonly isolatedHomeIdentity?: DirectoryIdentity | null;
  readonly networkSandbox?: SandboxState | null;
  readonly testTimeoutMs?: number;
  readonly signal?: AbortSignal | undefined;
}

function isEditTool(name: string): boolean {
  return name === "edit_file" || name === "multi_edit" || name === "write_file";
}

async function applyMultiEdit(
  absPath: string,
  edits: unknown,
): Promise<number> {
  if (!Array.isArray(edits) || edits.length === 0) {
    throw new Error("invalid-worker-edits");
  }
  let current = await readFileNoFollow(absPath);
  for (const edit of edits) current = applyClovingEdit(current, edit);
  await writeFileNoFollow(absPath, current);
  return edits.length;
}

async function runEditTool(
  options: ExecuteToolOptions,
): Promise<{ readonly ok: boolean; readonly output: string }> {
  options.stats.editAttempts += 1;
  const target = await resolveWorkspacePath(
    options.workspaceDir,
    options.args["path"],
  );
  if (options.name === "edit_file") {
    const updated = applyClovingEdit(
      await readFileNoFollow(target.absPath),
      options.args,
    );
    await writeFileNoFollow(target.absPath, updated);
    options.stats.editSuccesses += 1;
    return { ok: true, output: `Edited ${target.relPath} successfully.` };
  }
  if (options.name === "multi_edit") {
    const count = await applyMultiEdit(target.absPath, options.args["edits"]);
    options.stats.editSuccesses += 1;
    return {
      ok: true,
      output: `Applied ${String(count)} edits to ${target.relPath}.`,
    };
  }
  const content = options.args["content"];
  if (typeof content !== "string") throw new Error("invalid-worker-write");
  await writeFileNoFollow(target.absPath, content);
  options.stats.editSuccesses += 1;
  return {
    ok: true,
    output: `Wrote ${target.relPath} (${String(content.length)} chars).`,
  };
}

async function runTestsTool(
  options: ExecuteToolOptions,
): Promise<{ readonly ok: boolean; readonly output: string }> {
  options.stats.testRuns += 1;
  const res = await runTestCommand(options.testCommand, {
    cwd: options.workspaceDir,
    timeoutMs: options.testTimeoutMs ?? 15_000,
    isolatedHomeDir: options.isolatedHomeDir ?? null,
    workDirIdentity: options.workDirIdentity ?? null,
    isolatedHomeIdentity: options.isolatedHomeIdentity ?? null,
    networkSandbox: options.networkSandbox ?? null,
    signal: options.signal,
  });
  const combined = [
    `exit_code: ${String(res.exitCode)}`,
    res.stdout ? `stdout:\n${res.stdout}` : "",
    res.stderr ? `stderr:\n${res.stderr}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  return { ok: res.ok, output: combined.slice(0, 6000) };
}

async function assertToolRootsUnchanged(
  options: ExecuteToolOptions,
): Promise<void> {
  if (options.workDirIdentity) {
    await assertDirectoryIdentity(
      options.workspaceDir,
      options.workDirIdentity,
    );
  }
  if (options.isolatedHomeIdentity && options.isolatedHomeDir) {
    await assertDirectoryIdentity(
      options.isolatedHomeDir,
      options.isolatedHomeIdentity,
    );
  }
}

async function dispatchTool(
  options: ExecuteToolOptions,
): Promise<{ readonly ok: boolean; readonly output: string }> {
  await assertToolRootsUnchanged(options);
  if (options.name === "list_files") {
    return {
      ok: true,
      output: (await listWorkspaceFiles(options.workspaceDir)).join("\n"),
    };
  }
  if (options.name === "read_file") {
    const { absPath } = await resolveWorkspacePath(
      options.workspaceDir,
      options.args["path"],
    );
    const numbered = (await readFileNoFollow(absPath))
      .split("\n")
      .map((line, index) => `${String(index + 1).padStart(4, " ")}| ${line}`)
      .join("\n");
    return { ok: true, output: numbered };
  }
  if (isEditTool(options.name)) return runEditTool(options);
  if (options.name === "run_tests") return runTestsTool(options);
  return { ok: false, output: `Error: unknown tool ${options.name}` };
}

function recordEditFailure(stats: StrategyStats, msg: string): void {
  stats.editFailures += 1;
  if (msg === "ambiguous-worker-edit") stats.ambiguousEditErrors += 1;
  else if (INVALID_EDIT_ERRORS.has(msg)) stats.invalidEdits += 1;
}

export async function executeToolCall(
  options: ExecuteToolOptions,
): Promise<{ readonly ok: boolean; readonly output: string }> {
  try {
    return await dispatchTool(options);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (isEditTool(options.name)) recordEditFailure(options.stats, msg);
    return { ok: false, output: `Error: ${msg}` };
  }
}
