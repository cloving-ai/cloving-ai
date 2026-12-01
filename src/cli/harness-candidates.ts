import { open } from "node:fs/promises";
import type { HarnessEntry } from "./harness-probes.ts";

export type CandidateRole = "shim" | "binary" | "shell-function-or-alias";

export interface HarnessCandidate {
  readonly name: string;
  readonly kind: "file" | "shell";
  readonly path: string;
  readonly role: CandidateRole;
  readonly pick: string;
}

const roleLabels: Readonly<Record<CandidateRole, string>> = {
  shim: "shim",
  binary: "binary",
  "shell-function-or-alias": "shell function or alias",
};

const shellShebang = /^#!.*\b(?:ba|da|z)?sh\b/;
const execLine = /^\s*exec\s+/m;

export async function describeCandidate(
  entry: HarnessEntry,
): Promise<HarnessCandidate> {
  if (entry.kind === "shell")
    return {
      name: entry.name,
      kind: "shell",
      path: entry.path,
      role: "shell-function-or-alias",
      pick: `shell:${entry.name}`,
    };
  return {
    name: entry.name,
    kind: "file",
    path: entry.path,
    role: (await fileIsShim(entry.path)) ? "shim" : "binary",
    pick: entry.path,
  };
}

export function formatAmbiguousCandidates(
  candidates: readonly HarnessCandidate[],
): string {
  return candidates
    .map((candidate) => {
      const shown =
        candidate.kind === "shell" ? candidate.pick : candidate.path;
      return `  ${shown}  (${roleLabels[candidate.role]})`;
    })
    .join("\n");
}

export function preferredHarnessPick(
  candidates: readonly HarnessCandidate[],
): string | undefined {
  return (
    candidates.find((candidate) => candidate.role === "binary") ??
    candidates.find((candidate) => candidate.kind === "file") ??
    candidates[0]
  )?.pick;
}

const safeHarnessPick = /^[A-Za-z0-9_./-]+$/;

export function quoteHarnessPick(pick: string): string {
  if (pick.startsWith("<") && pick.endsWith(">")) return pick;
  if (safeHarnessPick.test(pick)) return pick;
  return `'${pick.replaceAll("'", "'\\''")}'`;
}

async function fileIsShim(path: string): Promise<boolean> {
  if (path.split("/").includes("cmux-cli-shims")) return true;
  const text = await readPrefix(path);
  if (text === null) return false;
  const shebang = text.slice(0, text.indexOf("\n") + 1 || text.length);
  return shellShebang.test(shebang) && execLine.test(text);
}

async function readPrefix(path: string): Promise<string | null> {
  try {
    const file = await open(path, "r");
    try {
      const buffer = Buffer.alloc(4096);
      const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
      return buffer.subarray(0, bytesRead).toString("utf8");
    } finally {
      await file.close();
    }
  } catch {
    return null;
  }
}
