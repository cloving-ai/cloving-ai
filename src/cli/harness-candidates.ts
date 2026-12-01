import { open } from "node:fs/promises";
import { unprobedReason, type HarnessEntry } from "./harness-probes.ts";

export type CandidateRole = "shim" | "binary" | "shell-function-or-alias";

export interface HarnessCandidate {
  readonly name: string;
  readonly kind: "file" | "shell";
  readonly path: string;
  readonly role: CandidateRole;
  readonly pick: string;
  readonly failure: string | null;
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
      failure: null,
    };
  return {
    name: entry.name,
    kind: "file",
    path: entry.path,
    role: (await fileIsShim(entry.path)) ? "shim" : "binary",
    pick: entry.path,
    failure: failureOf(entry),
  };
}

export function formatAmbiguousCandidates(
  candidates: readonly HarnessCandidate[],
): string {
  return candidates
    .map((candidate) => {
      const shown =
        candidate.kind === "shell" ? candidate.pick : candidate.path;
      const note =
        candidate.failure === null ? "" : `, failed: ${candidate.failure}`;
      return `  ${shown}  (${roleLabels[candidate.role]}${note})`;
    })
    .join("\n");
}

export function preferredHarnessPick(
  candidates: readonly HarnessCandidate[],
): string | undefined {
  const usable = candidates.filter((candidate) => candidate.failure === null);
  const pool = usable.length > 0 ? usable : candidates;
  return (
    pool.find((candidate) => candidate.role === "binary") ??
    pool.find((candidate) => candidate.kind === "file") ??
    pool[0]
  )?.pick;
}

function failureOf(entry: HarnessEntry): string | null {
  if (entry.working || entry.reason === unprobedReason) return null;
  return entry.reason ?? "unusable";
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
