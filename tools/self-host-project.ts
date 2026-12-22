import { restartTrace } from "./restart-trace.ts";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import nodeModule from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import packageMetadata from "#package" with { type: "json" };
import { record } from "../src/protocol.ts";
import {
  isWorkflowDeclaration,
  queueFeed,
  type DeclaredWorkflow,
} from "../src/workflow-declaration.ts";
import type { WorkflowRefusal } from "../src/workflow-refusals.ts";
import { workflowManifests } from "./self-host-workflows.ts";
import {
  loadWorkflowFolders,
  type WorkflowFolderCandidate,
  type WorkflowListing,
} from "./workflow-folders.ts";
import { isWorkflowManifest } from "./workflow-manifest.ts";
import {
  workflowBuildKey,
  restoreWorkflowArtifacts,
  rememberWorkflowBuild,
} from "./self-host-build-cache.ts";
import { retainWorkflowBundle } from "./workflow-bundles.ts";
import {
  workflowBundleDependencies,
  workflowPackageRoot,
} from "./workflow-bundle-dependencies.ts";
import {
  chainLimitWithin,
  type WorkflowLimits,
} from "../src/workflow-limits.ts";

interface ProjectSettings {
  readonly product: string;
  readonly project: string;
  readonly repository: string;
  readonly home: string;
  readonly xdgConfigHome?: string | undefined;
  readonly userFolder?: string | undefined;
  readonly recordedProject?: string;
  readonly limits?: WorkflowLimits;
}

export interface RegisteredWorkflows {
  readonly workflows: readonly WorkflowListing[];
  readonly repository: string;
  readonly bundleDigest: string;
  readonly manifests: Readonly<Record<string, string>>;
  readonly declarations: readonly DeclaredWorkflow[];
  readonly workflowRefusals: readonly WorkflowRefusal[];
}

async function initializeProject(settings: ProjectSettings): Promise<void> {
  const { project, product } = settings;
  await rm(project, { recursive: true, force: true });
  await mkdir(join(project, "workflows"), { recursive: true, mode: 0o700 });
  await writeFile(
    join(project, "package.json"),
    '{"name":"cloving-self-host","private":true,"type":"module"}',
  );
  const modules = join(project, "node_modules");
  await mkdir(join(modules, "cloving"), { recursive: true });
  const dependencies = new Map(
    Object.keys(packageMetadata.dependencies).map(
      (name) => [name, join(product, "package.json")] as const,
    ),
  );
  const sdk = nodeModule.findPackageJSON(
    "workflow",
    join(product, "package.json"),
  );
  if (sdk === undefined)
    throw new Error("missing-runtime-dependency: workflow");
  dependencies.set("@workflow/core", sdk);
  for (const [name, from] of dependencies) {
    const location = nodeModule.findPackageJSON(name, from);
    if (location === undefined)
      throw new Error(`missing-runtime-dependency: ${name}`);
    await mkdir(dirname(join(modules, name)), { recursive: true });
    await symlink(dirname(location), join(modules, name));
  }
  await symlink(join(product, "src"), join(modules, "cloving", "src"));
  await writeFile(
    join(modules, "cloving", "package.json"),
    JSON.stringify({
      name: packageMetadata.name,
      version: packageMetadata.version,
      type: "module",
      exports: Object.fromEntries(
        Object.keys(packageMetadata.exports)
          .filter((subpath) => subpath.startsWith("./workflows"))
          .map((subpath) => [
            subpath,
            `./src/${subpath.slice("./workflows/".length) || "workflows"}${extname(import.meta.filename)}`,
          ]),
      ),
    }),
  );
}

async function compile(settings: ProjectSettings) {
  const { product, project } = settings;
  await rm(join(project, "artifacts"), { recursive: true, force: true });
  await new Promise<void>((settle, reject) => {
    const child = spawn(
      process.execPath,
      [
        join(
          product,
          `tools/compile-workflows${extname(import.meta.filename)}`,
        ),
        "workflows",
        "artifacts",
      ],
      { cwd: project, env: process.env, stdio: "ignore", timeout: 120000 },
    );
    child.once("error", reject);
    child.once("close", (code) => {
      if (code === 0) settle();
      else reject(new Error("The workflows did not compile."));
    });
  });
}

interface StagedCandidate {
  readonly candidate: WorkflowFolderCandidate;
  readonly file: string;
}

async function stageCandidates(
  project: string,
  candidates: readonly WorkflowFolderCandidate[],
): Promise<readonly StagedCandidate[]> {
  if (candidates.length === 0) return [];
  const directory = join(project, "workflows", "operators");
  await mkdir(directory, { mode: 0o700 });
  const staged: StagedCandidate[] = [];
  for (const candidate of candidates) {
    const name = createHash("sha256")
      .update(
        JSON.stringify([
          candidate.scope,
          candidate.baseName,
          candidate.source,
          candidate.declaration,
          Object.entries(candidate.helpers).sort(([left], [right]) =>
            left < right ? -1 : Number(left > right),
          ),
        ]),
      )
      .digest("hex");
    const root =
      Object.keys(candidate.helpers).length > 0
        ? join(directory, name)
        : directory;
    await mkdir(root, { recursive: true, mode: 0o700 });
    const file = join(root, `${name}.ts`);
    await writeFile(file, candidate.source);
    await writeFile(
      join(root, `${name}.declaration.json`),
      candidate.declaration,
    );
    for (const [path, source] of Object.entries(candidate.helpers)) {
      const destination = join(root, path);
      await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
      await writeFile(destination, source);
    }
    staged.push({ candidate, file });
  }
  return staged;
}

function operatorDeclaration(
  staged: StagedCandidate & {
    readonly project: string;
    readonly limits: WorkflowLimits | undefined;
  },
  compiled: Parameters<typeof workflowManifests>[0],
): DeclaredWorkflow {
  const { candidate, project } = staged;
  const declaration = record(JSON.parse(candidate.declaration))?.["workflow"];
  const entries = Object.entries(compiled.workflows ?? {}).filter(
    ([file]) => resolve(project, file) === staged.file,
  );
  const functions = entries.flatMap(([, functions]) =>
    Object.values(functions),
  );
  if (!isWorkflowDeclaration(declaration))
    throw new Error("The admitted workflow declaration is invalid.");
  const feed = queueFeed(declaration);
  const workflow = functions.find(
    (entry) => !entry.workflowId.endsWith(`//${feed ?? ""}`),
  );
  if (
    functions.length !== (feed === undefined ? 1 : 2) ||
    workflow === undefined ||
    (feed !== undefined &&
      !functions.some((entry) => entry.workflowId.endsWith(`//${feed}`)))
  )
    throw new Error(
      "The admitted workflow is missing from the compiled bundle.",
    );
  return {
    ...declaration,
    ...chainLimitWithin(declaration, staged.limits),
    capabilities: [...new Set(declaration.capabilities)],
    functionName: workflow.workflowId.slice(
      workflow.workflowId.lastIndexOf("//") + 2,
    ),
  };
}

async function recordProject(settings: ProjectSettings): Promise<void> {
  const { project, recordedProject } = settings;
  if (recordedProject === undefined) return;
  for (const name of [
    "flow.mjs.__wf_tmp.js.debug.json",
    "steps.mjs.debug.json",
  ]) {
    const path = join(project, "artifacts", name);
    const text = await readFile(path, "utf8");
    await writeFile(
      path,
      text.replaceAll(`${project}/`, `${recordedProject}/`),
    );
  }
}

async function writeManifests(
  project: string,
  compiled: ReturnType<typeof workflowManifests>,
): Promise<Record<string, string>> {
  const manifests: Record<string, string> = {};
  for (const [functionName, manifest] of Object.entries(compiled)) {
    const path = join(project, `${manifest.name}.workflow.json`);
    await writeFile(path, JSON.stringify(manifest));
    Object.defineProperty(manifests, functionName, {
      value: path,
      enumerable: true,
    });
  }
  return manifests;
}

export async function preparedProject(
  settings: ProjectSettings,
): Promise<RegisteredWorkflows> {
  const prepared = await preparedBundle(settings);
  await rememberWorkflowBuild({
    project: settings.project,
    bundleDigest: prepared.bundleDigest,
  });
  const modules = join(
    dirname(settings.project),
    "workflow-bundles/node_modules",
  );
  await rm(modules, { force: true });
  await symlink(join(settings.project, "node_modules"), modules);
  return prepared;
}

async function preparedCompilation(
  settings: ProjectSettings,
  dependencies: string,
) {
  const { product, project } = settings;
  const key = await workflowBuildKey({
    product,
    project,
    dependencies,
    ...(settings.recordedProject === undefined
      ? {}
      : { recordedProject: settings.recordedProject }),
  });
  if (
    !(await restoreWorkflowArtifacts({
      project,
      repository: settings.repository,
      key,
    }))
  ) {
    restartTrace("compiler-start");
    await compile(settings);
    restartTrace("compiler-end");
  }
  const compiled: unknown = JSON.parse(
    await readFile(join(project, "artifacts/manifest.json"), "utf8"),
  );
  if (!isWorkflowManifest(compiled))
    throw new Error("The compiled workflow manifest is invalid.");
  await writeFile(join(project, "build-inputs.json"), JSON.stringify(key));
  return compiled;
}

export async function preparedBundle(
  settings: ProjectSettings,
): Promise<RegisteredWorkflows> {
  const { product, project } = settings;
  restartTrace("initialize-start");
  await initializeProject(settings);
  restartTrace("discovery-start");
  const folders = await loadWorkflowFolders(settings, {
    packageRoot: await workflowPackageRoot(product),
    cacheDirectory: join(dirname(project), "candidate-builds"),
  });
  restartTrace("discovery-end");
  const staged = await stageCandidates(project, folders.candidates);
  restartTrace("dependencies-start");
  const dependencies = await workflowBundleDependencies({
    product,
    packages: Object.keys(packageMetadata.dependencies),
  });
  restartTrace("dependencies-end");
  const compiled = await preparedCompilation(settings, dependencies);
  await recordProject(settings);
  const combined = staged.map((candidate) =>
    operatorDeclaration(
      { ...candidate, project, limits: settings.limits },
      compiled,
    ),
  );
  const manifests = await writeManifests(
    project,
    workflowManifests(compiled, combined),
  );
  await writeFile(join(project, "declarations.json"), JSON.stringify(combined));
  await writeFile(join(project, "dependencies.json"), dependencies);
  restartTrace("retain-start");
  const bundleDigest = await retainWorkflowBundle({
    project,
    repository: folders.repository,
    directory: join(dirname(project), "workflow-bundles"),
  });
  return {
    workflows: folders.workflows,
    repository: folders.repository,
    bundleDigest,
    manifests,
    declarations: combined,
    workflowRefusals: folders.refusals,
  };
}
