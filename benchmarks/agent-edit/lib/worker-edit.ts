import { constants } from "node:fs";
import { lstat, open, readFile, realpath } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { runTestCommand } from "./evaluator.ts";
import { isRecord } from "./json-decode.ts";
import type { SandboxState, StrategyStats } from "./types.ts";
import { listWorkspaceFiles } from "./workspace-bundle.ts";

const INVALID_EDIT_ERRORS = new Set([
  "invalid-worker-edit",
  "invalid-worker-edits",
  "invalid-worker-write",
  "invalid-worker-path",
  "outside-worker-edit-scope",
  "forbidden-git-path",
  "worker-edit-alias",
]);

export interface ToolDefinition {
  readonly type: "function";
  readonly function: {
    readonly name: string;
    readonly description: string;
    readonly parameters: Readonly<Record<string, unknown>>;
  };
}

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

const NOFOLLOW_WRITE_FLAGS =
  constants.O_WRONLY |
  constants.O_CREAT |
  constants.O_TRUNC |
  constants.O_NOFOLLOW;

async function writeFileNoFollow(
  absPath: string,
  content: string,
): Promise<void> {
  const handle = await open(absPath, NOFOLLOW_WRITE_FLAGS, 0o644);
  try {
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

function makeTool(
  name: string,
  spec: {
    readonly description: string;
    readonly properties: Readonly<Record<string, unknown>>;
    readonly required: readonly string[];
  },
): ToolDefinition {
  return {
    type: "function",
    function: {
      name,
      description: spec.description,
      parameters: {
        type: "object",
        properties: spec.properties,
        required: spec.required,
      },
    },
  };
}

function commonTools(): ToolDefinition[] {
  return [
    makeTool("list_files", {
      description: "List all files in the workspace.",
      properties: {},
      required: [],
    }),
    makeTool("read_file", {
      description: "Read a workspace file with 1-indexed line numbers.",
      properties: {
        path: { type: "string", description: "Workspace-relative file path." },
      },
      required: ["path"],
    }),
    makeTool("run_tests", {
      description: "Run the acceptance test suite in the workspace.",
      properties: {},
      required: [],
    }),
  ];
}

function editFileTool(): ToolDefinition {
  return makeTool("edit_file", {
    description:
      "Apply an exact substring search-and-replace edit to a file. Fails with ambiguous-worker-edit if old_string is not found or matches more than once unless replace_all is true.",
    properties: {
      path: { type: "string", description: "Workspace-relative file path." },
      old_string: {
        type: "string",
        description: "Exact existing text to replace.",
      },
      new_string: { type: "string", description: "Exact replacement text." },
      replace_all: {
        type: "boolean",
        description:
          "Replace all occurrences instead of requiring a unique match.",
      },
    },
    required: ["path", "old_string", "new_string"],
  });
}

function multiEditTool(): ToolDefinition {
  return makeTool("multi_edit", {
    description:
      "Apply an ordered list of exact search-and-replace edits atomically to a single file.",
    properties: {
      path: { type: "string", description: "Workspace-relative file path." },
      edits: {
        type: "array",
        items: {
          type: "object",
          properties: {
            old_string: { type: "string" },
            new_string: { type: "string" },
            replace_all: { type: "boolean" },
          },
          required: ["old_string", "new_string"],
        },
      },
    },
    required: ["path", "edits"],
  });
}

export function getToolDefinitions(mode: string): ToolDefinition[] {
  const base = commonTools();
  if (mode === "cloving-search-replace") {
    return [...base, editFileTool(), multiEditTool()];
  }
  return [
    ...base,
    makeTool("write_file", {
      description:
        "Overwrite an existing file with complete updated file contents.",
      properties: {
        path: { type: "string", description: "Workspace-relative file path." },
        content: {
          type: "string",
          description: "Complete new content for the file.",
        },
      },
      required: ["path", "content"],
    }),
  ];
}

export interface ExecuteToolOptions {
  readonly name: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly workspaceDir: string;
  readonly testCommand: string;
  readonly stats: StrategyStats;
  readonly isolatedHomeDir?: string | null;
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
  let current = await readFile(absPath, "utf8");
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
      await readFile(target.absPath, "utf8"),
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

async function dispatchTool(
  options: ExecuteToolOptions,
): Promise<{ readonly ok: boolean; readonly output: string }> {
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
    const numbered = (await readFile(absPath, "utf8"))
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
