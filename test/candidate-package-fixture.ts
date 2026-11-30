import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { record } from "../src/protocol.ts";
import {
  candidatePackageKey,
  sharedCandidatePackage,
} from "./candidate-package-cache.ts";
import { candidateProgram as installedProgram } from "../tools/workflow-candidate-program.ts";
import { createWorkflowCandidateAnalyzer } from "../tools/workflow-candidate-source.ts";
import { admitWorkflowCandidate as installedAdmission } from "../tools/admit-workflow.ts";
import { loadWorkflowFolders as installedFolders } from "../tools/workflow-folders.ts";
import { testMilliseconds } from "./test-timing.ts";

const product = join(import.meta.dirname, "..");
const childTimeout = testMilliseconds(30_000);
const files = ["package.json", "tsconfig.json", "tsconfig.build.json"];
const folders = ["src", "tools", "templates"];

function buildCandidatePackage(directory: string): void {
  for (const name of files)
    copyFileSync(join(product, name), join(directory, name));
  for (const name of folders)
    cpSync(join(product, name), join(directory, name), { recursive: true });
  symlinkSync(join(product, "node_modules"), join(directory, "node_modules"));
  execFileSync(
    process.execPath,
    [
      join(product, "node_modules/typescript/bin/tsc"),
      "--project",
      "tsconfig.build.json",
    ],
    {
      cwd: directory,
      timeout: childTimeout,
      encoding: "utf8",
      stdio: "pipe",
      env: { ...process.env, NODE_V8_COVERAGE: undefined },
    },
  );
  rmSync(join(directory, "dist/package.json"), { force: true });
}

async function candidatePackage(cache: string | undefined): Promise<string> {
  if (cache)
    return await sharedCandidatePackage({
      cache: realpathSync(cache),
      key: candidatePackageKey(product, {
        files,
        folders,
        runtime: JSON.stringify([
          process.version,
          product,
          readFileSync(
            join(product, "node_modules/typescript/package.json"),
            "utf8",
          ),
        ]),
      }),
      build: buildCandidatePackage,
      waitMilliseconds: childTimeout * 3,
    });
  const own = realpathSync(
    mkdtempSync(join(tmpdir(), "cloving-candidate-package-")),
  );
  process.once("exit", () => {
    rmSync(own, { recursive: true, force: true });
  });
  buildCandidatePackage(own);
  return own;
}

const directory = await candidatePackage(
  process.env["CLOVING_CANDIDATE_PACKAGES"],
);
export const candidatePackageRoot = directory;

export function privateCandidatePackage(): string {
  const own = realpathSync(
    mkdtempSync(join(tmpdir(), "cloving-candidate-package-")),
  );
  process.once("exit", () => {
    rmSync(own, { recursive: true, force: true });
  });
  cpSync(directory, own, {
    recursive: true,
    filter: (source) => source !== join(directory, "node_modules"),
  });
  symlinkSync(join(product, "node_modules"), join(own, "node_modules"));
  return own;
}

const installedAnalysis = createWorkflowCandidateAnalyzer({
  packageRoot: directory,
});

export function candidateProgram(source: string) {
  return installedProgram(source, { packageRoot: directory });
}

export function analyzeWorkflowCandidate(source: string) {
  return installedAnalysis(source);
}

export function candidateAnalyzer() {
  return createWorkflowCandidateAnalyzer({ packageRoot: directory });
}

export function admitWorkflowCandidate(
  input: Parameters<typeof installedAdmission>[0],
) {
  return installedAdmission(input, { packageRoot: directory });
}

export function loadWorkflowFolders(
  input: Parameters<typeof installedFolders>[0],
) {
  return installedFolders(input, { packageRoot: directory });
}

export function preparedProject(input: {
  readonly project: string;
  readonly repository: string;
  readonly home: string;
  readonly xdgConfigHome: string;
}) {
  const entry = pathToFileURL(join(directory, "tools/self-host-project.ts"));
  const output = execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { preparedProject } from ${JSON.stringify(entry.href)};
process.stdout.write(JSON.stringify(await preparedProject(${JSON.stringify({ ...input, product: directory })})));`,
    ],
    { cwd: directory, timeout: childTimeout, encoding: "utf8", stdio: "pipe" },
  );
  const parsed: unknown = JSON.parse(output);
  const result = record(parsed);
  if (!result) throw new Error("invalid-project-result");
  return result;
}
