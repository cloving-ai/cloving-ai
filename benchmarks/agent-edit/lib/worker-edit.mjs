import { readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, relative, resolve, sep } from "node:path";
import { listWorkspaceFiles, runTestCommand } from "./evaluator.mjs";

const INVALID_EDIT_ERRORS = new Set([
  "invalid-worker-edit",
  "invalid-worker-edits",
  "invalid-worker-write",
  "invalid-worker-path",
  "outside-worker-edit-scope",
  "worker-edit-alias",
]);

/**
 * Resolves a workspace-relative path and rejects directory traversal or symlink escapes.
 * Mirrors Cloving's workerEditFile path confinement in quality/worker-edit.ts.
 */
export async function resolveWorkspacePath(workspaceDir, relPath) {
  if (typeof relPath !== "string" || relPath.length === 0 || relPath.includes("\0")) {
    throw new Error("invalid-worker-path");
  }
  const root = await realpath(workspaceDir);
  const target = resolve(root, relPath);
  const rel = relative(root, target);
  if (rel === "" || rel.startsWith("..") || rel.includes(`..${sep}`) || target === root) {
    throw new Error("outside-worker-edit-scope");
  }
  let existing = target;
  for (;;) {
    try {
      if ((await realpath(existing)) !== existing) {
        throw new Error("worker-edit-alias");
      }
      return { absPath: target, relPath: rel.split(sep).join("/") };
    } catch (err) {
      if (!(err instanceof Error) || !("code" in err) || err.code !== "ENOENT") {
        throw err;
      }
      if (existing === root) throw err;
      existing = dirname(existing);
    }
  }
}

/**
 * Exact substring search-replace matching quality/worker-edit.ts (`applyWorkerEdit`).
 */
export function applyClovingEdit(source, edit) {
  if (
    !edit ||
    typeof edit !== "object" ||
    typeof edit.old_string !== "string" ||
    edit.old_string.length === 0 ||
    typeof edit.new_string !== "string"
  ) {
    throw new Error("invalid-worker-edit");
  }
  if (!new Set([undefined, true, false]).has(edit.replace_all)) {
    throw new Error("invalid-worker-edit");
  }
  const original = edit.old_string;
  const replacement = edit.new_string;
  const index = source.indexOf(original);
  if (
    index < 0 ||
    (!edit.replace_all && source.indexOf(original, index + original.length) >= 0)
  ) {
    throw new Error("ambiguous-worker-edit");
  }
  if (edit.replace_all) {
    return source.split(original).join(replacement);
  }
  return source.slice(0, index) + replacement + source.slice(index + original.length);
}

/**
 * Tool executor for local model baselines:
 * - mode === "cloving-search-replace": Read + List + Edit + MultiEdit + RunTests
 * - mode === "qwen-local-wholefile":   Read + List + Write + RunTests
 */
export function getToolDefinitions(mode) {
  const common = [
    {
      type: "function",
      function: {
        name: "list_files",
        description: "List all files in the workspace.",
        parameters: { type: "object", properties: {}, required: [] },
      },
    },
    {
      type: "function",
      function: {
        name: "read_file",
        description: "Read a workspace file with 1-indexed line numbers.",
        parameters: {
          type: "object",
          properties: {
            path: { type: "string", description: "Workspace-relative file path." },
          },
          required: ["path"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "run_tests",
        description: "Run the acceptance test suite in the workspace.",
        parameters: { type: "object", properties: {}, required: [] },
      },
    },
  ];

  if (mode === "cloving-search-replace") {
    return [
      ...common,
      {
        type: "function",
        function: {
          name: "edit_file",
          description:
            "Apply an exact substring search-and-replace edit to a file (Cloving worker-edit semantics). Fails with ambiguous-worker-edit if old_string is not found or matches more than once unless replace_all is true.",
          parameters: {
            type: "object",
            properties: {
              path: { type: "string", description: "Workspace-relative file path." },
              old_string: { type: "string", description: "Exact existing text to replace." },
              new_string: { type: "string", description: "Exact replacement text." },
              replace_all: {
                type: "boolean",
                description: "Replace all occurrences instead of requiring a unique match.",
              },
            },
            required: ["path", "old_string", "new_string"],
          },
        },
      },
      {
        type: "function",
        function: {
          name: "multi_edit",
          description:
            "Apply an ordered list of exact search-and-replace edits atomically to a single file.",
          parameters: {
            type: "object",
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
          },
        },
      },
    ];
  }

  return [
    ...common,
    {
      type: "function",
      function: {
        name: "write_file",
        description: "Overwrite an existing file with complete updated file contents.",
        parameters: {
          type: "object",
          properties: {
            path: { type: "string", description: "Workspace-relative file path." },
            content: { type: "string", description: "Complete new content for the file." },
          },
          required: ["path", "content"],
        },
      },
    },
  ];
}

export async function executeToolCall({
  name,
  args,
  workspaceDir,
  testCommand,
  stats,
  isolatedHomeDir = null,
  networkSandbox = null,
  testTimeoutMs = 15_000,
  signal = undefined,
}) {
  if (typeof stats.invalidEdits !== "number") stats.invalidEdits = 0;

  try {
    if (name === "list_files") {
      const files = await listWorkspaceFiles(workspaceDir);
      return { ok: true, output: files.join("\n") };
    }
    if (name === "read_file") {
      const { absPath } = await resolveWorkspacePath(workspaceDir, args.path);
      const text = await readFile(absPath, "utf8");
      const numbered = text
        .split("\n")
        .map((line, i) => `${String(i + 1).padStart(4, " ")}| ${line}`)
        .join("\n");
      return { ok: true, output: numbered };
    }
    if (name === "edit_file") {
      stats.editAttempts += 1;
      const { absPath } = await resolveWorkspacePath(workspaceDir, args.path);
      const current = await readFile(absPath, "utf8");
      const updated = applyClovingEdit(current, args);
      await writeFile(absPath, updated, "utf8");
      stats.editSuccesses += 1;
      return { ok: true, output: `Edited ${args.path} successfully.` };
    }
    if (name === "multi_edit") {
      stats.editAttempts += 1;
      const { absPath } = await resolveWorkspacePath(workspaceDir, args.path);
      if (!Array.isArray(args.edits) || args.edits.length === 0) {
        throw new Error("invalid-worker-edits");
      }
      let current = await readFile(absPath, "utf8");
      for (const edit of args.edits) {
        current = applyClovingEdit(current, edit);
      }
      await writeFile(absPath, current, "utf8");
      stats.editSuccesses += 1;
      return { ok: true, output: `Applied ${args.edits.length} edits to ${args.path}.` };
    }
    if (name === "write_file") {
      stats.editAttempts += 1;
      if (typeof args.content !== "string") throw new Error("invalid-worker-write");
      const { absPath } = await resolveWorkspacePath(workspaceDir, args.path);
      await writeFile(absPath, args.content, "utf8");
      stats.editSuccesses += 1;
      return { ok: true, output: `Wrote ${args.path} (${args.content.length} chars).` };
    }
    if (name === "run_tests") {
      stats.testRuns += 1;
      const res = await runTestCommand(testCommand, workspaceDir, testTimeoutMs, {
        isolatedHomeDir,
        networkSandbox,
        signal,
      });
      const combined = [
        `exit_code: ${res.exitCode}`,
        res.stdout ? `stdout:\n${res.stdout}` : "",
        res.stderr ? `stderr:\n${res.stderr}` : "",
      ]
        .filter(Boolean)
        .join("\n");
      return { ok: res.ok, output: combined.slice(0, 6000) };
    }
    return { ok: false, output: `Error: unknown tool ${name}` };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (name === "edit_file" || name === "multi_edit" || name === "write_file") {
      stats.editFailures += 1;
      if (msg === "ambiguous-worker-edit") {
        stats.ambiguousEditErrors += 1;
      } else if (INVALID_EDIT_ERRORS.has(msg)) {
        stats.invalidEdits += 1;
      }
    }
    return { ok: false, output: `Error: ${msg}` };
  }
}
