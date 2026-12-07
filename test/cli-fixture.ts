import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { withFiles } from "./quality/files-fixture.ts";

export const workflowId = "workflow//./workflows/develop//develop";
export const helperStep =
  "step//cloving/workflows/steps/load-cycle@0.4.0//loadCycle";

const lock: unknown = JSON.parse(
  readFileSync(join(import.meta.dirname, "..", "package-lock.json"), "utf8"),
);

function lockedVersion(name: string): string {
  const entry: unknown = Reflect.get(
    Object(Reflect.get(Object(lock), "packages")),
    `node_modules/${name}`,
  );
  return String(Reflect.get(Object(entry), "version"));
}

function installedPackage(
  name: string,
  dependencies: Readonly<Record<string, string>> = {},
): string {
  return JSON.stringify({ name, version: lockedVersion(name), dependencies });
}

const compiled = Object.fromEntries(
  [
    "client.mjs",
    "flow.mjs",
    "flow.mjs.__wf_tmp.js.debug.json",
    "steps.mjs",
    "steps.mjs.debug.json",
  ].map((name) => [`project with spaces/artifacts/${name}`, name]),
);

export const projectFiles: Readonly<Record<string, string>> = {
  ...compiled,
  "project with spaces/artifacts/manifest.json": JSON.stringify({
    steps: {
      "node_modules/cloving/dist/src/steps/load-cycle.js": {
        loadCycle: { stepId: helperStep },
      },
    },
    workflows: { "workflows/develop.ts": { develop: { workflowId } } },
  }),
  "project with spaces/node_modules/workflow/package.json":
    installedPackage("workflow"),
  "project with spaces/node_modules/@workflow/world-local/package.json":
    installedPackage("@workflow/world-local"),
  "project with spaces/node_modules/@workflow/core/package.json":
    installedPackage("@workflow/core", {
      "@workflow/world-local": lockedVersion("@workflow/world-local"),
    }),
  "project with spaces/node_modules/@workflow/builders/package.json":
    installedPackage("@workflow/builders"),
  "project with spaces/package-lock.json": "{}",
  "project with spaces/prompts/implement.md": "Implement the change.\n",
  "project with spaces/cloving.workflow.json": JSON.stringify({
    schemaVersion: 1,
    name: "develop",
    workflowId,
    steps: [helperStep],
    capabilities: [],
    resources: ["prompts/implement.md"],
    artifacts: "artifacts",
  }),
};

export interface CliResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

export function parsed(
  result: Pick<CliResult, "stdout">,
): Readonly<Record<string, unknown>> {
  const value: unknown = JSON.parse(result.stdout);
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error(`not-an-object: ${result.stdout}`);
  return Object.fromEntries(Object.entries(value));
}

export async function withProject<Result>(
  files: Readonly<Record<string, string | null>>,
  inspect: (
    cli: (argumentsList: readonly string[]) => CliResult,
    directory: string,
  ) => Promise<Result> | Result,
): Promise<Result> {
  const entry = resolve("src/cli.ts");
  const merged = Object.fromEntries(
    Object.entries({ ...projectFiles, ...files }).filter(
      (entry): entry is [string, string] => entry[1] !== null,
    ),
  );
  return withFiles(merged, (root) => {
    const directory = resolve(root, "project with spaces");
    const cli = (argumentsList: readonly string[]): CliResult => {
      const result = spawnSync(process.execPath, [entry, ...argumentsList], {
        cwd: directory,
        encoding: "utf8",
        timeout: 15000,
      });
      return {
        status: result.status,
        stdout: result.stdout,
        stderr: result.stderr,
      };
    };
    return inspect(cli, directory);
  });
}
