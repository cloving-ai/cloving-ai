import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  BaseBuilder,
  type WorkflowConfig,
  type WorkflowManifest,
} from "@workflow/builders";
import { serializeManifest } from "./workflow-manifest.ts";

const [sourceDirectory, outputDirectory] = process.argv.slice(2);
if (!sourceDirectory || !outputDirectory) {
  throw new Error(
    "Usage: npm run build:workflows -- SOURCE_DIRECTORY OUTPUT_DIRECTORY",
  );
}

const output = resolve(outputDirectory);

const requireShim =
  'import { createRequire as __clovingRequire } from "node:module";\nvar require = __clovingRequire(import.meta.url);\n';

// @workflow/builders 5.2.2 added a protected method to BaseBuilder, which
// pushed a WorkflowBuilder subclass past the max-type-callables limit. This
// class reuses the BaseBuilder prototype at runtime instead of extending it,
// so it declares only the build steps it calls.
class WorkflowBuilder {
  async getInputFiles(): Promise<string[]> {
    const inherited: unknown = Object.getOwnPropertyDescriptor(
      BaseBuilder.prototype,
      "getInputFiles",
    )?.value;
    if (typeof inherited !== "function") {
      throw new Error("BaseBuilder has no getInputFiles method");
    }
    const discovered: unknown = await inherited.call(this);
    if (
      !Array.isArray(discovered) ||
      !discovered.every((item) => typeof item === "string")
    ) {
      throw new Error("The workflow build returned no input files");
    }
    return discovered.toSorted();
  }
  declare createCombinedBundle: (options: {
    inputFiles: string[];
    stepsOutfile: string;
    flowOutfile: string;
    format?: "cjs" | "esm";
  }) => Promise<{ manifest: WorkflowManifest }>;
  declare createClientLibrary: () => Promise<void>;

  constructor(config: WorkflowConfig) {
    const builder: unknown = Reflect.construct(
      BaseBuilder,
      [config],
      new.target,
    );
    if (typeof builder !== "object" || builder === null) {
      throw new Error("BaseBuilder did not return an object");
    }
    Object.assign(this, builder);
  }

  async build(): Promise<void> {
    const inputFiles = await this.getInputFiles();
    await mkdir(output, { recursive: true });
    const result = await this.createCombinedBundle({
      inputFiles,
      stepsOutfile: resolve(output, "steps.mjs"),
      flowOutfile: resolve(output, "flow.mjs"),
      format: "esm",
    });
    await writeFile(
      resolve(output, "manifest.json"),
      serializeManifest(result.manifest),
    );
    await this.createClientLibrary();
    const client = resolve(output, "client.mjs");
    await writeFile(client, requireShim + (await readFile(client, "utf8")));
  }
}

Object.setPrototypeOf(WorkflowBuilder.prototype, BaseBuilder.prototype);

await new WorkflowBuilder({
  buildTarget: "standalone",
  workingDir: process.cwd(),
  dirs: [resolve(sourceDirectory)],
  stepsBundlePath: resolve(output, "steps.mjs"),
  workflowsBundlePath: resolve(output, "flow.mjs"),
  webhookBundlePath: resolve(output, "webhook.mjs"),
  clientBundlePath: resolve(output, "client.mjs"),
  sourcemap: false,
}).build();
