export interface ToolDefinition {
  readonly type: "function";
  readonly function: {
    readonly name: string;
    readonly description: string;
    readonly parameters: Readonly<Record<string, unknown>>;
  };
}

const PATH_PROP = {
  type: "string",
  description: "Workspace-relative file path.",
};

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
      properties: { path: PATH_PROP },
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
      path: PATH_PROP,
      old_string: {
        type: "string",
        description: "Exact existing text to replace.",
      },
      new_string: {
        type: "string",
        description: "Exact replacement text.",
      },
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
      path: PATH_PROP,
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
        path: PATH_PROP,
        content: {
          type: "string",
          description: "Complete new content for the file.",
        },
      },
      required: ["path", "content"],
    }),
  ];
}
