import assert from "node:assert/strict";
import { lstat, mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { record, type Fields } from "../src/protocol.ts";
import type { Scene } from "./self-host-fixture.ts";
import { runCli } from "./service-fixture.ts";
import { candidateDeclaration } from "./workflow-candidate-fixtures.ts";

export const product = join(import.meta.dirname, "..");

export const brokenSource =
  'export async function broken() { "use workflow"; const value: number = "text"; return value; }';

export const brokenDeclaration = JSON.stringify({
  ...candidateDeclaration,
  workflow: { ...candidateDeclaration.workflow, workflowId: "broken" },
});

export async function operatorWorkflow(
  folder: string,
  workflow: { readonly name: string; readonly prompt: string },
): Promise<void> {
  await mkdir(folder, { recursive: true });
  await writeFile(
    join(folder, `${workflow.name}.ts`),
    `
import { waitForDecision } from "cloving/workflows/steps/wait-for-decision";
export async function ${workflow.name}Operator() {
  "use workflow";
  const decision = await waitForDecision({ gateId: "operator-answer", kind: "question", prompt: ${JSON.stringify(workflow.prompt)} });
  return { kind: decision.decision === "answered" ? "handoff_requested" : "blocked", reason: ${JSON.stringify(workflow.prompt)} };
}`,
  );
  await writeFile(
    join(folder, `${workflow.name}.declaration.json`),
    JSON.stringify({
      ...candidateDeclaration,
      workflow: { ...candidateDeclaration.workflow, workflowId: workflow.name },
    }),
  );
}

export async function tree(folder: string): Promise<readonly string[]> {
  const entries = await readdir(folder, { recursive: true });
  const shown = [];
  for (const entry of entries.sort()) {
    const status = await lstat(join(folder, entry));
    shown.push(`${entry} ${String(status.size)} ${String(status.mtimeMs)}`);
  }
  return shown;
}

export async function reloadReply(
  fixture: Scene,
  argumentsList: readonly string[],
): Promise<{ readonly stdout: string; readonly reply: Fields }> {
  const result = await runCli(["reload", ...argumentsList], {
    directory: fixture.repository,
    runtime: fixture.runtimeDirectory,
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return {
    stdout: result.stdout,
    reply: argumentsList.includes("--json")
      ? (record(JSON.parse(result.stdout)) ?? {})
      : {},
  };
}
